"""Small durable job queue. Background runs are read-only and publish private drafts."""

import asyncio
import re
import sqlite3
from contextlib import nullcontext
from datetime import datetime, timedelta
from threading import Lock
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from server import SQLiteFile

from . import shared_agents
from .access import Scope, account
from .agents import Proposal, run_agent
from .chat_trace import RETENTION, expire
from .core import FULL, Problem, audit, digest, dump, ident, load, need, now, text, uid
from .portraits import RECIPE
from .providers import gateway, reasoning_effort
from .social import notify
from .usage import require_site_access

AVATARS = {"classic", "glasses", "cap", "earphones", "beret", "spark"}
SECONDARY_READY_KEY = "automation_secondary_ready"
RECEIPT_PREFIX = "agent-save:"
LEGACY_RECEIPT_PREFIX = "schedule:"
LEGACY_BACKLOG_JOB_INFO = "升级前副空间积压任务已暂停，未自动执行。核对后请手动重新运行"
RESTART_QUEUED_JOB_INFO = "服务重启前待执行任务已暂停，未自动重放。核对后请手动运行"
RESTART_SKIPPED_SCHEDULE_INFO = "服务重启时该计划周期已过期，已自动跳过至下次计划时间"
_POLL_INIT_LOCK = Lock()


def _site_active(site):
    if getattr(site, "_deleted", False):
        return False
    manager = getattr(site, "manager", None)
    if manager is not None and hasattr(manager, "is_active"):
        return manager.is_active(site)
    path = getattr(site, "path", None)
    return bool(path and path.is_file())


# A poll never needs notebook contents, provider credentials, or a full Site
# for an idle child. Query the committed queue state on every pass so changes
# from a separate web process are visible even when they only exist in WAL.
_PENDING = """
SELECT NOT EXISTS(SELECT 1 FROM meta WHERE k=?1)
    OR EXISTS(SELECT 1 FROM jobs WHERE status='queued')
    OR EXISTS(SELECT 1 FROM agents
              WHERE json_extract(settings,'$.trigger')='schedule'
                AND json_extract(settings,'$.enabled')
                AND NOT COALESCE(json_extract(settings,'$.needsReview'),0)
                AND json_extract(settings,'$.next')<=?2)
"""
_BOOT = _PENDING + """
    OR EXISTS(SELECT 1 FROM jobs WHERE status='running')
    OR EXISTS(SELECT 1 FROM agent_runs WHERE status='running' AND started<=?2)
    OR EXISTS(SELECT 1 FROM ai_attempts WHERE status='running' AND started<=?2)
"""
_POLL = _PENDING + " OR EXISTS(SELECT 1 FROM ai_attempts WHERE started<?3)"


def _workspace_ids(site):
    wid = getattr(site, "workspace_id", "")
    manager = getattr(site, "manager", None)
    return [wid] if wid or manager is None else ["", *manager.workspace_ids()]


def _candidate(site, wid, stamp, *, boot=False, timeout=0):
    if wid == getattr(site, "workspace_id", ""):
        return site
    folder = site.root / "workspaces" / wid
    need(ident(wid) and not folder.parent.is_symlink() and not folder.is_symlink(), "工作空间不存在", 404)
    # Reuse the team's non-creating, inode-checked handle. query_only avoids
    # taking a writer lock while SQLite manages its own transient WAL files.
    file = SQLiteFile(folder / "team.sqlite3", create=False)
    with file.connect(timeout=timeout, isolation_level=None) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        args = (SECONDARY_READY_KEY, stamp) if boot else (SECONDARY_READY_KEY, stamp, stamp - RETENTION)
        try:
            if not db.execute(_BOOT if boot else _POLL, args).fetchone()[0]:
                return None
        except sqlite3.OperationalError as error:
            # Older schemas may still need the ordinary Site migration.
            if getattr(error, "sqlite_errorcode", None) != sqlite3.SQLITE_ERROR:
                raise
    # The probe grants no rights. Resolve and recheck membership, configuration
    # and queued state inside the regular transaction before doing any work.
    return site.manager.resolve(wid)


def _ensure_secondary_baseline(site, db, stamp=None):
    """Idempotently quarantine pre-upgrade secondary workspace backlog before any polling or execution."""
    if not getattr(site, "workspace_id", ""):
        return None
    if db.execute("SELECT 1 FROM meta WHERE k=?", (SECONDARY_READY_KEY,)).fetchone():
        return None
    stamp = now() if stamp is None else stamp
    affected_agents = {
        r[0]
        for r in db.execute(
            "SELECT DISTINCT agent FROM jobs WHERE status IN ('queued','running')"
        )
    }
    paused_jobs = db.execute(
        "UPDATE jobs SET status='paused',done=?,info=? WHERE status IN ('queued','running')",
        (stamp, LEGACY_BACKLOG_JOB_INFO),
    ).rowcount
    paused_agents = 0
    for r in db.execute("SELECT id,settings,updated FROM agents"):
        try:
            cfg = load(r["settings"])
        except (ValueError, TypeError):
            continue
        if not isinstance(cfg, dict) or cfg.get("trigger", "manual") == "manual":
            continue
        was_enabled = bool(cfg.get("enabled"))
        had_backlog = r["id"] in affected_agents
        if not was_enabled and not had_backlog:
            continue
        cfg["enabled"] = False
        cfg["needsReview"] = True
        cfg["pausedReason"] = "legacy_secondary"
        cfg["version"] = uid()
        db.execute(
            "UPDATE agents SET settings=?,updated=? WHERE id=?",
            (dump(cfg), max(stamp, r["updated"] + 1), r["id"]),
        )
        paused_agents += 1
    db.execute("INSERT OR REPLACE INTO meta VALUES(?,?)", (SECONDARY_READY_KEY, str(stamp)))
    if paused_jobs or paused_agents:
        db.execute(
            "INSERT INTO log(user,action,target,stamp) VALUES(?,?,?,?)",
            ("system", "secondary-backlog-quarantine", f"agents:{paused_agents},jobs:{paused_jobs}", stamp),
        )
    return {"pausedAgents": paused_agents, "pausedJobs": paused_jobs}


def valid_avatar(value):
    return isinstance(value, str) and (value == "dawn" or value in AVATARS or bool(RECIPE.fullmatch(value)))


def schedule_zone(name):
    need(
        isinstance(name, str) and len(name) <= 96 and not name.startswith(("/", ".")) and ".." not in name,
        "无效的时区",
        422,
    )
    try:
        return ZoneInfo(name)
    except (ValueError, ZoneInfoNotFoundError):
        raise Problem("暂不支持所选时区", 422) from None


def next_schedule(cfg, stamp):
    interval = cfg["interval"]
    when = cfg["next"]
    if not cfg.get("timeZone") or interval not in (1440, 10080):
        step = interval * 60000
        return when + ((stamp - when) // step + 1) * step
    zone = schedule_zone(cfg["timeZone"])
    # A spring-forward gap may normalize 02:30 to 03:30 for one occurrence.
    # Calculate later dates from the requested wall time, not that shifted run.
    first = datetime.fromtimestamp(cfg.get("scheduleAnchor", when) / 1000, zone)
    today = datetime.fromtimestamp(stamp / 1000, zone)
    days = interval // 1440
    delta = max(0, (today.date() - first.date()).days // days)
    next_at = first + timedelta(days=days * delta)
    while int(next_at.timestamp() * 1000) <= stamp or (cfg.get("weekdays") and next_at.weekday() > 4):
        next_at += timedelta(days=days)
    return int(next_at.timestamp() * 1000)


def available(db, u, key):
    return shared_agents.authorize(db, u, key)


def list_agents(db, u):
    if not u.member:
        return []
    out = []
    scope = None
    for r in db.execute("""SELECT a.* FROM agents a JOIN users u ON a.user=u.id
                          WHERE u.disabled=0 AND u.kind IN ('member','admin','owner') ORDER BY a.updated DESC"""):
        cfg = load(r["settings"])
        if r["user"] == u.id:
            out.append(dict(id=r["id"], owner=True, subject="agent:" + r["id"], name=r["name"], **cfg))
        elif u.id in cfg.get("members", []):
            scope = scope or Scope(db, u)
            out.append(
                dict(
                    id=r["id"],
                    owner=False,
                    name=r["name"],
                    description=cfg.get("description", ""),
                    instruction=cfg["instruction"],
                    avatar=cfg.get("avatar", "classic"),
                    **shared_agents.policy(scope, r, cfg),
                )
            )
    return out


def enqueue(db, key, stamp, *, coalesce=False):
    if db.execute(
        "SELECT 1 FROM jobs WHERE agent=? AND status IN ('queued','running')", (key,)
    ).fetchone():
        return coalesce
    recent = db.execute(
        "SELECT COUNT(*) FROM jobs WHERE agent=? AND created>? AND status!='paused'",
        (key, stamp - 3600000),
    ).fetchone()[0]
    if recent >= 16:
        return False
    db.execute("INSERT INTO jobs VALUES(?,?,?,'queued','',NULL)", (uid(), key, stamp))
    return True


def manage(site, s, cmd, m):
    db, u = s.db, s.u
    need(u.member)
    _ensure_secondary_baseline(site, db)
    key = m.get("id") or uid()
    request = None
    if cmd == "agent-save" and not m.get("id") and "requestId" in m:
        need(ident(m["requestId"]), "无效的任务创建标识", 422)
        req_id = m["requestId"]
        request = RECEIPT_PREFIX + req_id
        legacy_request = LEGACY_RECEIPT_PREFIX + req_id
        fingerprint = digest(dump(dict(sorted(m.items()))))
        receipt = db.execute(
            "SELECT fingerprint,result FROM receipts WHERE uid=? AND request IN (?,?)",
            (u.id, request, legacy_request),
        ).fetchone()
        if receipt:
            need(receipt["fingerprint"] == fingerprint, "创建标识已用于其他任务，请重新打开任务列表", 409)
            key = load(receipt["result"])["id"]
            need(
                db.execute("SELECT 1 FROM agents WHERE user=? AND id=?", (u.id, key)).fetchone(),
                "该任务已删除，请重新创建",
                409,
            )
            # Return the live list and original id. Never overwrite a later edit or pause.
            cmd = "agents"
    if m.get("id"):
        r, old = available(db, u, key)
        need(r["user"] == u.id)
        if cmd == "agent-save":
            # A pickup changes next without changing version. A pause changes enabled.
            for field, setting in (
                ("expectedVersion", "version"),
                ("expectedNext", "next"),
                ("expectedEnabled", "enabled"),
            ):
                if field in m:
                    current = old.get(setting)
                    need(
                        type(m[field]) is type(current) and m[field] == current,
                        "任务已更新，请刷新后重新编辑",
                        409,
                    )
    if cmd in ("agent-run", "agent-delete", "agent-pause"):
        need(m.get("id"), "请指定代理", 422)
    if cmd == "agent-pause":
        need(m.get("id") and old["trigger"] != "manual")
        old["enabled"] = False
        db.execute(
            "UPDATE agents SET settings=?,updated=? WHERE id=? AND user=?",
            (dump(old), max(now(), r["updated"] + 1), key, u.id),
        )
        db.execute(
            "UPDATE jobs SET status='failed',info='任务已暂停',done=? WHERE agent=? AND status='queued'",
            (now(), key),
        )
    if cmd == "agent-save":
        name = text(m["name"], 60)
        avatar = m.get("avatar", old.get("avatar", "classic") if m.get("id") else "classic")
        need(valid_avatar(avatar), "请选择有效头像", 422)
        pages = m.get("pages", [])
        dbs = m.get("dbs", [])
        need(isinstance(pages, list) and isinstance(dbs, list) and len(pages) <= 25 and len(dbs) <= 4)
        need(all(ident(pid) and s.role(pid) for pid in pages) and all(ident(i) and s.db_role(i) for i in dbs))
        pages, dbs = list(dict.fromkeys(pages)), list(dict.fromkeys(dbs))
        trigger = m.get("trigger", "manual")
        need(trigger in ("manual", "comment", "record", "change", "schedule", "mention", "meeting"))
        events = m.get("events", [])
        need(
            isinstance(events, list)
            and all(e in ("comment", "mention", "change", "record", "meeting") for e in events),
            "不支持该触发事件",
            422,
        )
        events = list(dict.fromkeys(e for e in events if e != trigger))
        need(not events or (trigger != "manual" and not m.get("routine")), "请为事件选择自动运行方式", 422)
        if trigger != "manual":
            need(pages or dbs, "自动任务需明确指定来源", 422)
            need(
                all(s.role(pid) == FULL for pid in pages) and all(s.db_role(i) == FULL for i in dbs),
                "自动运行仅适用于你有完全访问权限的来源",
            )
        if "record" in [trigger, *events]:
            need(dbs, "请指定一个数据库", 422)
        if {trigger, *events} & {"comment", "mention", "meeting"}:
            need(pages, "请指定一个页面", 422)
        enabled = bool(m.get("enabled", False))
        interval = m.get("interval", 1440)
        need(type(interval) == int and 60 <= interval <= 525600)
        schedule = m.get("next") or now() + interval * 60000
        need(type(schedule) == int and 0 < schedule < 253402300799000)
        members = m.get("members", [])
        need(
            isinstance(members, list) and len(members) <= 500 and all(ident(i) and i != u.id for i in members)
        )
        if members:
            active = {
                r[0]
                for r in db.execute(
                    "SELECT id FROM users WHERE disabled=0 AND kind IN ('owner','admin','member')"
                )
            }
            need(set(members) <= active, "请选择有效的工作区成员")
        members = list(dict.fromkeys(members))
        fixed = m.get("fixed", bool(members and (pages or dbs)))
        need(type(fixed) is bool, "请确认代理的访问范围", 422)
        editors = m.get("editors", [] if fixed else members)
        need(
            isinstance(editors, list) and len(editors) <= len(members) and all(i in members for i in editors),
            "可编辑成员必须在共享名单中",
            422,
        )
        if fixed:
            need(pages or dbs, "请先为代理指定来源", 422)
            need(
                all(s.role(pid) == FULL and s.ai_ok(pid) for pid in pages)
                and all(s.db_role(did) == FULL and s.ai_ok(s.dbs[did]["page"]) for did in dbs),
                "固定来源需有完全访问权限且允许 AI 读取",
            )
        allow_edits = m.get("allowEdits", not fixed) is True
        daily = m.get("dailyLimit", 30)
        need(type(daily) == int and 1 <= daily <= 10000, "自动任务上限应为 1 至 10000 次", 422)
        cfg = dict(
            avatar=avatar,
            version=uid(),
            fixed=fixed,
            allowEdits=allow_edits,
            editors=list(dict.fromkeys(editors)) if allow_edits else [],
            events=events,
            dailyLimit=daily,
            instruction=text(m.get("instruction"), 6000),
            trigger=trigger,
            enabled=enabled,
            interval=interval,
            pages=pages,
            dbs=dbs,
            next=schedule,
            provider=m.get("provider"),
            model=m.get("model"),
            members=members,
            description=text(m.get("description", ""), 500, True),
            access=s.access,
        )
        if m.get("routine") is True:
            need(trigger == "schedule" and not members, "定时任务只能由你本人管理", 422)
            cfg["routine"] = True
        if m.get("reasoningEffort") not in (None, "auto"):
            effort = reasoning_effort(text(cfg["model"], 256), m["reasoningEffort"])
            if effort:
                cfg["reasoningEffort"] = effort
        if trigger == "schedule" and m.get("timeZone"):
            tz = schedule_zone(m["timeZone"])
            cfg["timeZone"] = tz.key
            if m.get("weekdays") is True:
                need(interval == 1440, "工作日只能按天重复", 422)
                cfg["weekdays"] = True
                if datetime.fromtimestamp(schedule / 1000, tz).weekday() > 4:
                    cfg["next"] = next_schedule(cfg, schedule)
        if trigger == "schedule" and m.get("id") and old["trigger"] == "schedule":
            # An editor opened before pickup must not replay a consumed slot.
            if enabled and schedule <= old.get("lastScheduled", 0):
                raise Problem("该执行时间已处理，请刷新后重新设置", 409)
            if (
                "scheduleAnchor" in old
                and cfg["next"] == old["next"]
                and interval == old["interval"]
                and cfg.get("timeZone") == old.get("timeZone")
            ):
                cfg["scheduleAnchor"] = old["scheduleAnchor"]
            if "lastScheduled" in old:
                cfg["lastScheduled"] = old["lastScheduled"]
        if enabled and trigger != "manual":
            need(
                all(s.ai_ok(pid) for pid in pages) and all(s.ai_ok(s.dbs[did]["page"]) for did in dbs),
                "来源禁止发送给模型",
            )
            need(cfg["provider"] and cfg["model"], "自动任务必须选择供应商和模型", 422)
            gateway(site, db, u, cfg, "agent")
            cfg["provider_ver"] = db.execute(
                "SELECT updated FROM providers WHERE user=? AND id=?", (u.id, cfg["provider"])
            ).fetchone()[0]
        # Never spend the new model budget on a queued job created under a prior policy.
        if m.get("id"):
            db.execute(
                "UPDATE jobs SET status='failed',info='配置已变更，请重新运行',done=? WHERE agent=? AND status='queued'",
                (now(), key),
            )
        db.execute(
            "INSERT OR REPLACE INTO agents VALUES(?,?,?,?,?)",
            (key, u.id, name, dump(cfg), max(now(), r["updated"] + 1) if m.get("id") else now()),
        )
        if request:
            task_receipts = getattr(getattr(site, "live", None), "task_receipts", None)
            with task_receipts(db) if task_receipts else nullcontext():
                db.execute("INSERT INTO receipts VALUES(?,?,?,?)", (u.id, request, fingerprint, dump({"id": key})))
                db.execute(
                    "DELETE FROM receipts WHERE uid=? AND (request LIKE ? OR request LIKE ?) AND rowid NOT IN "
                    "(SELECT rowid FROM receipts WHERE uid=? AND (request LIKE ? OR request LIKE ?) ORDER BY rowid DESC LIMIT 512)",
                    (
                        u.id,
                        RECEIPT_PREFIX + "%",
                        LEGACY_RECEIPT_PREFIX + "%",
                        u.id,
                        RECEIPT_PREFIX + "%",
                        LEGACY_RECEIPT_PREFIX + "%",
                    ),
                )
    if cmd == "agent-delete":
        db.execute("DELETE FROM agents WHERE user=? AND id=?", (u.id, key))
        db.execute("DELETE FROM jobs WHERE agent=?", (key,))
        db.execute("DELETE FROM agent_runs WHERE agent=?", (key,))
    if cmd == "agent-run":
        need(old.get("enabled") and old["trigger"] != "manual", "请先开启自动任务", 422)
        need(enqueue(db, key, now()), "任务正在进行或本小时运行次数过多", 429)
    if cmd != "agents":
        audit(db, u, cmd, key)
    jobs = []
    for r in db.execute(
        """SELECT j.*,a.name FROM jobs j JOIN agents a ON j.agent=a.id
                             WHERE a.user=? ORDER BY created DESC LIMIT 60""",
        (u.id,),
    ):
        jobs.append(dict(r))
    return {"agents": list_agents(db, u), "jobs": jobs, "runs": shared_agents.recent(db, u), "id": key}


def _eligible_job(db, user, created):
    try:
        require_site_access(db, user, created=created)
    except Problem as error:
        if error.status not in (401, 409):
            raise
        return False
    return True


def fire(db, u, cmd, m):
    # Never let a public visitor, a guest or a different account spend the owner's credits.
    if not u.member:
        return
    target_site = getattr(db, "site", None)
    if target_site is not None:
        _ensure_secondary_baseline(target_site, db)
    delta = m.get("delta", {})
    for row in db.execute("SELECT * FROM agents WHERE user=?", (u.id,)):
        cfg = load(row["settings"])
        if not cfg["enabled"] or cfg.get("needsReview"):
            continue
        events = {cfg["trigger"], *cfg.get("events", [])}
        pids = set(cfg["pages"])
        body_text = m.get("body", "")
        mention_hit = bool(
            "mention" in events
            and row["name"]
            and re.search(
                r"(?:^|[^\w\u4e00-\u9fff])[@＠]" + re.escape(row["name"]) + r"(?=$|[\s,.;:!?，。；：！？、)\]】>])",
                body_text,
            )
        )
        matches = (
            cmd == "comment"
            and m.get("page") in pids
            and ("comment" in events or mention_hit)
        )
        if cmd == "commit":
            if "meeting" in events and m.get("meeting") in pids:
                matches = True
            if "change" in events and set(delta.get("dbs", {})).intersection(cfg["dbs"]):
                matches = True
            for pid, p in delta.get("pages", {}).items():
                if not p:
                    continue
                new = not m.get("versions", {}).get("pages", {}).get(pid)
                if p.get("db") in cfg["dbs"] and (new and "record" in events or "change" in events):
                    matches = True
                if pid in pids and "change" in events:
                    matches = True
        if matches:
            stamp = now()
            if _eligible_job(db, u.id, stamp):
                enqueue(db, row["id"], stamp)


def recover_site(site, boot_stamp=None):
    """Recover a single workspace on process startup without replaying interrupted, queued, or stale due runs."""
    if not _site_active(site):
        return {"interrupted": 0, "pausedQueued": 0, "skippedSchedules": 0}
    stamp = now() if boot_stamp is None else boot_stamp
    with site.db(True) as db:
        _ensure_secondary_baseline(site, db, stamp)
        db.execute(
            "UPDATE agent_runs SET status='interrupted',done=? WHERE status='running' AND started<=?",
            (stamp, stamp),
        )
        db.execute(
            "UPDATE ai_attempts SET status='interrupted' WHERE status='running' AND started<=?",
            (stamp,),
        )
        interrupted = db.execute(
            "UPDATE jobs SET status='failed',done=?,info='上次运行被中断，未自动重试' "
            "WHERE status='running' AND COALESCE(created,0)<=?",
            (stamp, stamp),
        ).rowcount
        paused_queued = db.execute(
            "UPDATE jobs SET status='paused',done=?,info=? WHERE status='queued' AND created<=?",
            (stamp, RESTART_QUEUED_JOB_INFO, stamp),
        ).rowcount
        skipped_schedules = 0
        for r in db.execute(
            """SELECT a.id,a.settings FROM agents a JOIN users u ON u.id=a.user
               WHERE u.disabled=0 AND u.kind IN ('owner','admin','member')"""
        ):
            try:
                cfg = load(r["settings"])
                if (
                    isinstance(cfg, dict)
                    and cfg.get("trigger") == "schedule"
                    and cfg.get("enabled")
                    and not cfg.get("needsReview")
                    and isinstance(cfg.get("next"), int)
                    and cfg["next"] <= stamp
                ):
                    cfg["lastScheduled"] = max(cfg.get("lastScheduled", 0), cfg["next"])
                    if cfg.get("timeZone") and cfg["interval"] in (1440, 10080):
                        cfg.setdefault("scheduleAnchor", cfg["next"])
                    cfg["next"] = next_schedule(cfg, stamp)
                    db.execute("UPDATE agents SET settings=? WHERE id=?", (dump(cfg), r["id"]))
                    db.execute(
                        "INSERT INTO jobs VALUES(?,?,?,'paused',?,?)",
                        (uid(), r["id"], stamp, RESTART_SKIPPED_SCHEDULE_INFO, stamp),
                    )
                    skipped_schedules += 1
            except (Problem, KeyError, TypeError, ValueError):
                continue
    return {
        "interrupted": interrupted,
        "pausedQueued": paused_queued,
        "skippedSchedules": skipped_schedules,
    }


def _recover_workspace(site, wid, stamp, *, timeout):
    target = _candidate(site, wid, stamp, boot=True, timeout=timeout)
    if target is None:
        return {"interrupted": 0, "pausedQueued": 0, "skippedSchedules": 0}
    return recover_site(target, stamp)


def recover(site, boot_stamp=None):
    """Retain the startup boundary when a busy workspace needs a later retry."""
    stamp = now() if boot_stamp is None else boot_stamp
    results, pending = {}, {}
    for wid in _workspace_ids(site):
        try:
            results[wid] = _recover_workspace(site, wid, stamp, timeout=10)
        except (Problem, OSError, sqlite3.Error):
            pending[wid] = stamp
    site._pending_recovery = pending
    return results


def _retry_recovery(site, wid):
    pending = getattr(site, "_pending_recovery", {})
    if wid in pending:
        with _poll_lock_for(site):
            if wid in pending:
                _recover_workspace(site, wid, pending[wid], timeout=0)
                del pending[wid]


def _poll_lock_for(site):
    lock = getattr(site, "_poll_lock", None)
    if lock is None:
        with _POLL_INIT_LOCK:
            lock = getattr(site, "_poll_lock", None)
            if lock is None:
                lock = Lock()
                site._poll_lock = lock
    return lock


def _poll_order(site, keys):
    if len(keys) <= 1:
        return keys
    lock = _poll_lock_for(site)
    with lock:
        cursor = getattr(site, "_poll_cursor", None)
        prev_keys = getattr(site, "_poll_keys", ())
        if cursor is None:
            start = 0
        elif cursor in keys:
            start = (keys.index(cursor) + 1) % len(keys)
        else:
            start = 0
            if cursor in prev_keys:
                pos = prev_keys.index(cursor)
                for offset in range(1, len(prev_keys)):
                    cand = prev_keys[(pos + offset) % len(prev_keys)]
                    if cand in keys:
                        start = keys.index(cand)
                        break
        site._poll_keys = tuple(keys)
    return keys[start:] + keys[:start]


def _advance_cursor(site, wid, keys):
    lock = _poll_lock_for(site)
    with lock:
        site._poll_cursor = wid
        site._poll_keys = tuple(keys)


def _pickup_one(site):
    if not _site_active(site):
        return None
    wid = getattr(site, "workspace_id", "")
    with site.db(True) as db:
        stamp = now()
        _ensure_secondary_baseline(site, db, stamp)
        if stamp >= getattr(site, "next_diagnostics_cleanup", 0):
            expire(db, stamp)
            site.next_diagnostics_cleanup = stamp + 3600000
        db.execute(
            """UPDATE jobs SET status='failed',done=?,info='代理不存在或所有者已失去权限'
               WHERE status='queued' AND agent NOT IN (
                   SELECT a.id FROM agents a JOIN users u ON u.id=a.user
                   WHERE u.disabled=0 AND u.kind IN ('owner','admin','member')
               )""",
            (stamp,),
        )
        active_agents = {}
        for r in db.execute(
            """SELECT a.* FROM agents a JOIN users u ON u.id=a.user
               WHERE u.disabled=0 AND u.kind IN ('owner','admin','member')"""
        ):
            try:
                cfg = load(r["settings"])
                if not isinstance(cfg, dict):
                    continue
                active_agents[r["id"]] = (r, cfg)
                if (
                    cfg.get("trigger") == "schedule"
                    and cfg.get("enabled")
                    and not cfg.get("needsReview")
                    and isinstance(cfg.get("next"), int)
                    and cfg["next"] <= stamp
                ):
                    if cfg["next"] <= cfg.get("lastScheduled", 0) or not _eligible_job(db, r["user"], cfg["next"]):
                        if cfg.get("timeZone") and cfg["interval"] in (1440, 10080):
                            cfg.setdefault("scheduleAnchor", cfg["next"])
                        cfg["next"] = next_schedule(cfg, stamp)
                        db.execute("UPDATE agents SET settings=? WHERE id=?", (dump(cfg), r["id"]))
                        continue
                    # Keep an existing job coalesced, but leave a rate-limited time due.
                    if not enqueue(db, r["id"], stamp, coalesce=True):
                        continue
                    cfg["lastScheduled"] = cfg["next"]
                    if cfg.get("timeZone") and cfg["interval"] in (1440, 10080):
                        cfg.setdefault("scheduleAnchor", cfg["next"])
                    cfg["next"] = next_schedule(cfg, stamp)
                    db.execute("UPDATE agents SET settings=? WHERE id=?", (dump(cfg), r["id"]))
            except (Problem, KeyError, TypeError, ValueError):
                continue
        for row in db.execute(
            """SELECT j.id,j.agent,j.created,a.user,a.updated FROM jobs j
               JOIN agents a ON a.id=j.agent
               JOIN users u ON u.id=a.user
               WHERE j.status='queued' AND u.disabled=0 AND u.kind IN ('owner','admin','member')
               ORDER BY j.created, j.rowid"""
        ):
            entry = active_agents.get(row["agent"])
            if not entry:
                continue
            _, cfg = entry
            if not _eligible_job(db, row["user"], row["created"] or 0):
                db.execute(
                    "UPDATE jobs SET status='failed',done=?,info='账号状态已变化，任务已停止' WHERE id=?",
                    (stamp, row["id"]),
                )
                continue
            if not cfg.get("enabled") or cfg.get("needsReview") or cfg.get("trigger") == "manual":
                db.execute(
                    "UPDATE jobs SET status='failed',done=?,info='任务已暂停，未自动执行' WHERE id=?",
                    (stamp, row["id"]),
                )
                continue
            db.execute("UPDATE jobs SET status='running' WHERE id=?", (row["id"],))
            job = dict(row)
            job["workspace_id"] = wid
            return job
        return None


def pickup(site):
    if getattr(site, "workspace_id", "") or getattr(site, "manager", None) is None:
        _retry_recovery(site, getattr(site, "workspace_id", ""))
        return _pickup_one(site)
    keys = _workspace_ids(site)
    ordered = _poll_order(site, keys)
    for wid in ordered:
        try:
            _retry_recovery(site, wid)
            target = _candidate(site, wid, now())
            if target is None:
                continue
            job = _pickup_one(target)
        except (Problem, OSError, sqlite3.Error):
            continue
        if job:
            _advance_cursor(site, wid, keys)
            return job
    _advance_cursor(site, ordered[-1], keys)
    return None


def _resolve_job_site(site, job):
    wid = job.get("workspace_id", "") if isinstance(job, dict) else ""
    current_wid = getattr(site, "workspace_id", "")
    if not wid or wid == current_wid:
        return site if _site_active(site) else None
    manager = getattr(site, "manager", None)
    if manager is None:
        return None
    try:
        target = manager.resolve(wid)
    except (Problem, OSError, sqlite3.Error):
        return None
    return target if _site_active(target) else None


async def work(site, job):
    target = _resolve_job_site(site, job)
    if target is None:
        return
    try:
        if not _site_active(target):
            return
        slots = getattr(target, "model_slots", None) or getattr(site, "model_slots", None)
        # Model slots can queue for minutes. Check ownership, the live job and
        # its source policy after waiting. Never hold a DB transaction over I/O.
        async with slots if slots is not None else nullcontext():
            if not _site_active(target):
                return
            with target.db() as db:
                pending = db.execute(
                    "SELECT created FROM jobs WHERE id=? AND agent=? AND status='running'",
                    (job["id"], job["agent"]),
                ).fetchone()
                if not pending:
                    return
                created = pending[0] or 0
                require_site_access(db, job["user"], created=created)
                u = account(db, job["user"])
                need(u.member)
                row, cfg = available(db, u, job["agent"])
                need(row["user"] == u.id, "任务归属已变化，请重新运行")
                need(row["updated"] == job["updated"], "任务配置已变化，请重新运行")
                need(cfg.get("enabled") and not cfg.get("needsReview"), "任务已暂停，请核对后重新运行")
                s = Scope(db, u)
                binding = shared_agents.bind(s, row, cfg, automatic=True)
                gw = gateway(
                    target, db, u, cfg, "agent",
                    automatic=row, agent_binding=binding, job=job["id"],
                )
                prov = db.execute(
                    "SELECT updated FROM providers WHERE user=? AND id=?", (u.id, cfg["provider"])
                ).fetchone()
                need(prov and cfg["provider_ver"] == prov[0], "模型设置已修改，请重新保存自动任务")
                focus = cfg["pages"][0] if cfg.get("routine") and len(cfg["pages"]) == 1 else None
                plan = Proposal(s, cfg["pages"], cfg["dbs"], False, whole=focus)
                plan.attach_agent(binding)
                # Content edited by public visitors must not automatically authorize an external request.
                for group in plan.versions.values():
                    for rev in group.values():
                        if db.execute(
                            "SELECT 1 FROM events e JOIN users u ON u.id=e.uid WHERE e.rev=? AND u.kind='anonymous'",
                            (rev,),
                        ).fetchone():
                            raise Problem("来源有匿名编辑，请先手动核对")
            answer = await run_agent(gw, plan, cfg["instruction"])
        if not _site_active(target):
            return
        with target.db(True) as db:
            require_site_access(db, job["user"], created=created)
            u = account(db, job["user"])
            need(u.member)
            latest, check = available(db, u, row["id"])
            need(
                latest["user"] == u.id
                and check.get("enabled")
                and not check.get("needsReview")
                and latest["updated"] == row["updated"],
                "运行期间设置已经变化",
            )
            s = Scope(db, u)
            shared_agents.recheck(s, binding)
            need(plan.access == s.access, "来源权限已变化，请重新运行")
            key = uid()
            db_pages = [s.dbs[d]["page"] for d in cfg["dbs"] if d in s.dbs]
            messages = [
                {"role": "user", "text": cfg["instruction"]},
                {
                    "role": "assistant",
                    "text": answer,
                    "sources": list(dict.fromkeys(plan.read)),
                    "historySources": list(dict.fromkeys([*cfg["pages"], *db_pages])),
                    "agent": row["id"],
                    "agentVersion": binding["version"],
                    "readonly": True,
                },
            ]
            db.execute(
                "INSERT INTO chats VALUES(?,?,?,0,?,?)",
                (key, u.id, row["name"], target.seal(messages), now()),
            )
            need(
                db.execute(
                    "UPDATE jobs SET status='done',done=?,info=? WHERE id=? AND agent=? AND status='running'",
                    (now(), key, job["id"], job["agent"]),
                ).rowcount == 1,
                "任务已停止",
            )
            pid = cfg["pages"][0] if cfg["pages"] else (db_pages[0] if db_pages else "")
            if pid:
                notify(db, pid, "", [u.id], "agent", msg=row["name"] + " · 运行结果已保存到对话", chat=key)
    except Exception as e:
        if not _site_active(target):
            return
        try:
            with target.db(True) as db:
                db.execute(
                    "UPDATE jobs SET status='failed',done=?,info=? WHERE id=? AND status='running'",
                    (now(), str(e) if isinstance(e, Problem) else "执行失败，请检查模型和权限", job["id"]),
                )
        except Problem as exc:
            if exc.status != 404:
                raise
            return
        except (OSError, sqlite3.Error):
            return
    if _site_active(target) and getattr(target, "live", None):
        target.live.broadcast("discussion")


async def queue(site, *, recovered=False):
    if not recovered:
        await asyncio.to_thread(recover, site)
    while True:
        try:
            job = await asyncio.to_thread(pickup, site)
            if job:
                await work(site, job)
            else:
                await asyncio.sleep(4)
        except asyncio.CancelledError:
            raise
        except Exception:
            await asyncio.sleep(4)
