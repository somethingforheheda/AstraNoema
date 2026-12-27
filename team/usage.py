"""Recheck access before each request and count calls that run a model."""

from contextlib import nullcontext

from . import shared_agents, site_registry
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


def require_site_access(db, user, *, sid="", created=None):
    """Revalidate an existing browser session or a job at the point of use."""
    site = getattr(db, "site", None)
    child = bool(getattr(site, "workspace_id", ""))
    with site.primary.db() if child else nullcontext(db) as registry:
        # Offline tools may open a standalone Site without initializing a registry.
        # The application always initializes one before installing its manager.
        configured = getattr(site, "manager", None) is not None or registry.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='site_bans'"
        ).fetchone()
        if configured:
            site_registry.enabled(registry, user)
        if sid:
            local = db.execute(
                "SELECT issued FROM sessions WHERE sid=? AND user=? AND expires>? AND share=''",
                (sid, user, now()),
            ).fetchone()
            if local:
                if not child:
                    return
                created = local[0] or 0
            else:
                person = child and configured and site_registry.identity_by_sid(registry, sid)
                need(person and person["id"] == user, "请重新登录", 401)
                return
        if configured and created is not None:
            # A short ban followed by unban cannot revive an already queued
            # model request, a pending job or an independent child login.
            expired = registry.execute(
                "SELECT 1 FROM site_session_floors WHERE user_id=? AND stamp>=?", (user, created)
            ).fetchone()
            need(not expired, "请重新登录" if sid else "任务已停止", 401 if sid else 409)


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
            created = None
            if automatic:
                pending = job and data.execute(
                    "SELECT created FROM jobs WHERE id=? AND agent=? AND status='running'",
                    (job, automatic["id"]),
                ).fetchone()
                need(pending, "任务已停止", 409)
                created = pending[0] or 0
            require_site_access(data, actor.id, sid=actor.sid, created=created)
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
