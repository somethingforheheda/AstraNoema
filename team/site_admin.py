"""Site policy and account metering. No notebook content is part of this API."""

from __future__ import annotations

from . import storage_audit, storage_quota
from .core import Actor, audit, ident, need, now, text

# The ID, not a matching username, links a registered user with a primary invitation.
# A local workspace disable is distinct from a global ban.
_DIRECTORY = """
WITH ids(id) AS (
    SELECT user_id FROM site_accounts UNION SELECT id FROM users WHERE kind!='anonymous'
), directory AS (
    SELECT i.id, COALESCE(a.username,u.username) AS username, COALESCE(a.name,u.name) AS name,
           COALESCE(a.created,u.created,0) AS created, COALESCE(u.kind='owner',0) AS admin,
           COALESCE(a.home_workspace<>'',0) AS registered,
           (b.user_id IS NOT NULL OR COALESCE(a.home_workspace<>'' AND a.disabled<>0,0)) AS banned
    FROM ids i LEFT JOIN users u ON u.id=i.id
    LEFT JOIN site_accounts a ON a.user_id=i.id LEFT JOIN site_bans b ON b.user_id=i.id
)
"""
_MATCH = "(?1='' OR instr(lower(d.username),lower(?1))>0 OR instr(lower(d.name),lower(?1))>0)"
_STATS = (
    _DIRECTORY
    + f"""
SELECT COUNT(*) AS users, COALESCE(SUM(banned),0) AS banned, COALESCE(SUM({_MATCH}),0) AS total,
       (SELECT COUNT(*)+1 FROM workspaces) AS workspaces FROM directory d
"""
)
_PAGE = (
    _DIRECTORY
    + f"""
SELECT d.*, q.storage_bytes, q.file_bytes, q.workspace_limit,
       (SELECT COUNT(*) FROM workspaces w WHERE w.owner=d.id)
       + (d.id=(SELECT id FROM users WHERE kind='owner' ORDER BY rowid LIMIT 1)) AS owned
FROM directory d LEFT JOIN site_quotas q ON q.user_id=d.id
WHERE {_MATCH} ORDER BY d.created DESC, d.id LIMIT ?2 OFFSET ?3
"""
)
_FIELDS = {
    "admin-overview": {"action", "offset", "limit", "query"},
    "admin-settings": {"action", "registration", "defaults"},
    "admin-quota": {"action", "user", "quota"},
    "admin-storage-audit": {"action", "user"},
    "admin-ban": {"action", "user", "banned"},
}


def _number(value, maximum, minimum=0):
    need(type(value) is int and minimum <= value <= maximum, "数值超出范围", 422)
    return value


def _parse_quota(value):
    need(
        isinstance(value, dict) and set(value) == {"storageBytes", "fileBytes", "workspaceLimit"},
        "请完整填写配额",
        422,
    )
    return (
        _number(value["storageBytes"], 1 << 50),
        _number(value["fileBytes"], 1 << 50),
        _number(value["workspaceLimit"], 100_000),
    )


def _quota(row):
    return {
        "storageBytes": row["storage_bytes"],
        "fileBytes": row["file_bytes"],
        "workspaceLimit": row["workspace_limit"],
    }


def _overview(primary, db, m):
    offset = _number(m.get("offset", 0), 2**53 - 1)
    limit = _number(m.get("limit", 25), 100, 1)
    query = text(m.get("query", ""), 128, True).strip()
    need(not any(0xD800 <= ord(c) <= 0xDFFF for c in query), "搜索内容无效", 422)
    policy = db.execute(
        "SELECT registration,storage_bytes,file_bytes,workspace_limit FROM site_settings WHERE id=1"
    ).fetchone()
    need(policy, "站点设置不可用", 503)
    defaults = _quota(policy)
    counts = db.execute(_STATS, (query,)).fetchone()
    # Include all stores, even when their original owner is only known in a secondary workspace.
    usage = storage_quota.usage_all(primary, db)
    stats = {
        "users": counts["users"],
        "banned": counts["banned"],
        "active": counts["users"] - counts["banned"],
        "workspaces": counts["workspaces"],
        "usedBytes": sum(v[0] for v in usage.values()),
        "partialBytes": sum(v[1] for v in usage.values()),
    }
    users = []
    for row in db.execute(_PAGE, (query, limit, offset)):
        used, partial = usage.get(row["id"], (0, 0))
        custom = row["storage_bytes"] is not None
        quota = defaults if row["registered"] else {"storageBytes": 0, "fileBytes": 0, "workspaceLimit": 0}
        users.append(
            {
                "id": row["id"],
                "username": row["username"],
                "name": row["name"],
                "created": row["created"],
                "siteAdmin": bool(row["admin"]),
                "registered": bool(row["registered"]),
                "banned": bool(row["banned"]),
                "workspaces": row["owned"],
                "usedBytes": used,
                "partialBytes": partial,
                "quota": _quota(row) if custom else quota,
                "customQuota": custom,
            }
        )
    return {
        "registration": policy["registration"],
        "defaults": defaults,
        "stats": stats,
        "total": counts["total"],
        "offset": offset,
        "limit": limit,
        "users": users,
    }


def _settings(db, m):
    need("registration" in m or "defaults" in m, "请指定要修改的站点设置", 422)
    mode = m.get("registration")
    if "registration" in m:
        need(mode in ("closed", "invite", "open"), "注册方式无效", 422)
    defaults = _parse_quota(m["defaults"]) if "defaults" in m else (None, None, None)
    changed = db.execute(
        "UPDATE site_settings SET registration=COALESCE(?,registration), "
        "storage_bytes=COALESCE(?,storage_bytes),file_bytes=COALESCE(?,file_bytes), "
        "workspace_limit=COALESCE(?,workspace_limit) WHERE id=1",
        (mode, *defaults),
    )
    need(changed.rowcount == 1, "站点设置不可用", 503)


def _update_quota(db, target, m):
    need("quota" in m, "请指定账号配额", 422)
    if m["quota"] is None:
        db.execute("DELETE FROM site_quotas WHERE user_id=?", (target,))
    else:
        db.execute(
            "INSERT INTO site_quotas(user_id,storage_bytes,file_bytes,workspace_limit) VALUES(?,?,?,?) "
            "ON CONFLICT(user_id) DO UPDATE SET storage_bytes=excluded.storage_bytes,"
            "file_bytes=excluded.file_bytes,workspace_limit=excluded.workspace_limit",
            (target, *_parse_quota(m["quota"])),
        )


def _ban(db, target, banned):
    need(type(banned) is bool, "请选择账号状态", 422)
    need(
        not db.execute("SELECT 1 FROM users WHERE id=? AND kind='owner'", (target,)).fetchone(),
        "不能封禁站点管理员",
    )
    if banned:
        db.execute("INSERT OR IGNORE INTO site_bans(user_id,stamp) VALUES(?,?)", (target, now()))
        for table in ("sessions", "oauth_codes", "oauth_tokens", "mcp_grants", "apikeys"):
            db.execute(f"DELETE FROM {table} WHERE user=?", (target,))
    else:
        db.execute("DELETE FROM site_bans WHERE user_id=?", (target,))
    db.execute(
        "UPDATE site_accounts SET disabled=? WHERE user_id=? AND home_workspace<>''", (int(banned), target)
    )


def handle(primary, db, u, m) -> dict:
    """The caller opens the primary transaction and authenticates the browser."""
    need(
        primary.primary is primary
        and not primary.workspace_id
        and getattr(db, "site", None) is primary
        and db.in_transaction
        and isinstance(u, Actor)
        and u.kind == "owner"
        and not u.share
        and u.sid
        and not u.sid.startswith("api:")
    )
    need(
        db.execute(
            "SELECT 1 FROM users u JOIN sessions s ON s.user=u.id "
            "WHERE u.id=? AND u.kind='owner' AND u.disabled=0 AND s.sid=? AND s.expires>? AND s.share='' "
            "AND NOT EXISTS (SELECT 1 FROM site_bans WHERE user_id=u.id) "
            "AND NOT EXISTS (SELECT 1 FROM site_accounts WHERE user_id=u.id AND disabled<>0)",
            (u.id, u.sid, now()),
        ).fetchone()
    )
    action = m.get("action") if isinstance(m, dict) else None
    need(isinstance(action, str) and action in _FIELDS and set(m) <= _FIELDS[action], "站点请求无效", 422)
    if action == "admin-overview":
        return _overview(primary, db, m)
    target = ""
    if action == "admin-settings":
        _settings(db, m)
    else:
        target = m.get("user")
        need(ident(target), "账号无效", 422)
        need(
            db.execute(
                "SELECT 1 FROM users WHERE id=?1 AND kind!='anonymous' UNION ALL "
                "SELECT 1 FROM site_accounts WHERE user_id=?1 LIMIT 1",
                (target,),
            ).fetchone(),
            "账号不存在",
            404,
        )
        if action == "admin-storage-audit":
            return storage_audit.audit_storage(primary, db, target)
        if action == "admin-quota":
            _update_quota(db, target, m)
        else:
            _ban(db, target, m.get("banned"))
            if not m["banned"]:
                action = "admin-unban"
    audit(db, u, action, target)
    return {"ok": True}
