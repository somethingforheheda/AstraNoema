"""Recheck access before each request and count calls that run a model."""

from . import shared_agents
from .access import DAY, Scope, account
from .core import load, meta, need, now


def count(db, user, agent=None):
    sql = "SELECT COUNT(*) FROM model_usage WHERE user=? AND stamp>?"
    params = [user, now() - DAY]
    if agent:
        sql += " AND agent=?"
        params.append(agent)
    return db.execute(sql, params).fetchone()[0]


def has_sources(request):
    return any(request.get(key) for key in ("chat", "originPage", "wholePage", "pages", "dbs"))


def guard(
    site,
    db,
    actor,
    provider,
    category,
    *,
    automatic=None,
    version=None,
    check_access=False,
    agent_binding=None,
    run=None,
    job=None,
    attempt=None,
    edit_plan=False,
):
    epoch = meta(db, "access")

    def reserve():
        need(not getattr(site, "_deleted", False), "工作空间不存在", 404)
        is_active = getattr(getattr(site, "manager", None), "is_active", None)
        if is_active:
            need(is_active(site), "工作空间不存在", 404)
        # Never wait for the native supervisor while holding a writer lock.
        # Recheck the access epoch again alongside quota reservation below.
        authorize = getattr(getattr(site, "live", None), "authorize_model", None)
        if authorize and category in ("agent", "chat", "writing"):
            authorize(
                run=run, job=job, version=automatic["updated"] if automatic else None,
                access=int(epoch) if check_access else None,
            )
        with site.db(True) as data:
            # Registry deletion is committed in the primary database. The
            # child can still be open after waiting for the supervisor/lock.
            if getattr(site, "workspace_id", "") and is_active:
                need(is_active(site), "工作空间不存在", 404)
            active = account(data, actor.id)
            if attempt:
                attempt.require_running(data, active)
            if actor.sid:
                live_session = bool(
                    data.execute(
                        "SELECT 1 FROM sessions WHERE sid=? AND user=? AND expires>?",
                        (actor.sid, actor.id, now()),
                    ).fetchone()
                )
                if not live_session and getattr(site, "workspace_id", "") and getattr(site, "primary", None) is not None:
                    with site.primary.db() as pdata:
                        live_session = bool(
                            pdata.execute(
                                """SELECT 1 FROM sessions s JOIN users u ON u.id=s.user
                                   WHERE s.sid=? AND s.user=? AND s.expires>? AND s.share=''
                                   AND u.disabled=0 AND u.kind!='anonymous'""",
                                (actor.sid, actor.id, now()),
                            ).fetchone()
                        )
                need(live_session, "请重新登录", 401)
            if check_access:
                need(epoch == meta(data, "access"), "权限已变化，请重新核对来源", 409)
            if agent_binding:
                # Account, agent grant, provider, and budget all share this transaction.
                shared_agents.recheck(Scope(data, active), agent_binding, write=edit_plan)
            if provider:
                record = data.execute(
                    "SELECT updated FROM providers WHERE id=? AND user=?", (provider, actor.id)
                ).fetchone()
                need(record and record[0] == version, "模型配置已改变，请重新确认", 409)
            if category == "models":
                # Listing models uses the credential but never consumes a generation.
                return
            row = data.execute("SELECT data FROM ai_prefs WHERE user=?", (actor.id,)).fetchone()
            prefs = load(row[0]) if row else {}
            if edit_plan:
                need(
                    (active.member or not actor.member) and prefs.get("approval") != "readonly",
                    "编辑权限已变化，请重新发送",
                    409,
                )
            limit = prefs.get("dailyLimit")
            if limit:
                need(count(data, actor.id) < limit, "已达到个人设置的 24 小时模型调用上限", 429)
            task = ""
            if automatic:
                task = automatic["id"]
                need(
                    job
                    and data.execute(
                        "SELECT 1 FROM jobs WHERE id=? AND agent=? AND status='running'",
                        (job, task),
                    ).fetchone(),
                    "任务已停止",
                    409,
                )
                saved = data.execute(
                    "SELECT updated,settings FROM agents WHERE id=? AND user=?", (task, actor.id)
                ).fetchone()
                need(
                    active.member and saved and saved["updated"] == automatic["updated"],
                    "自动任务已调整或停用",
                )
                cfg = load(saved["settings"])
                need(cfg["enabled"] and not cfg.get("needsReview") and cfg["trigger"] != "manual", "自动任务已暂停")
                need(
                    count(data, actor.id, task) < cfg.get("dailyLimit", 30),
                    "此自动任务已达到 24 小时调用上限",
                    429,
                )
            data.execute("INSERT INTO model_usage VALUES(?,?,?,?)", (actor.id, task, category, now()))
            data.execute("DELETE FROM model_usage WHERE stamp<?", (now() - 2 * DAY,))

    return reserve
