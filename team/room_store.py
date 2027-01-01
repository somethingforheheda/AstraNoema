"""Workspace membership and append-only encrypted exchanges for optional AI rooms."""

import re
from contextlib import nullcontext

from . import site_registry
from .core import Problem, ident, need, now, uid

PREFIX = "room-"
STALE = "群聊已更新，请刷新后重试"
MISSING = "找不到此群聊，可能已被移除"
MAX_PEOPLE = 50

# Owner + explicitly invited users only. A pending invitation never grants
# history access, even when the recipient already knows the room URL.
VISIBLE = """
    SELECT r.id,r.name,r.owner,r.edited,r.revision,u.name AS host,
           CASE WHEN r.owner=?1 THEN 'owner' WHEN m.joined=1 THEN 'member' ELSE 'invited' END AS role
    FROM ai_rooms r JOIN users u ON u.id=r.owner
    JOIN ai_prefs p ON p.user=r.owner
    LEFT JOIN ai_room_members m ON m.room=r.id AND m.user=?1
    WHERE (r.owner=?1 OR m.user IS NOT NULL)
      AND u.kind IN ('owner','admin','member') AND u.disabled=0
      AND json_type(p.data,'$.botRooms')='true'
"""


def is_room(key):
    return isinstance(key, str) and key.startswith(PREFIX)


def active_hosts(db, rows):
    # A site-wide suspension can precede propagation to a child workspace.
    checked = {}
    with db.site.primary.db() if db.site.workspace_id else nullcontext(db) as registry:
        for row in rows:
            owner = row["owner"]
            if owner not in checked:
                try:
                    site_registry.enabled(registry, owner)
                except Problem:
                    checked[owner] = False
                else:
                    checked[owner] = True
            if checked[owner]:
                yield dict(row)


def rooms(db, u):
    # Use the per-user indexes even when the workspace has many private rooms.
    listed = VISIBLE + """ AND r.id IN (
        SELECT id FROM ai_rooms WHERE owner=?1
        UNION ALL SELECT room FROM ai_room_members WHERE user=?1
    ) ORDER BY r.edited DESC"""
    return list(active_hosts(db, db.execute(listed, (u.id,))))


def previews(site, db, rooms, known):
    """Opt-in inbox snippets. Never attach discussion text to settings or invitations."""
    need(isinstance(known, dict), "请检查群列表版本", 422)
    result = {}
    active = (r for r in rooms if r["role"] != "invited")
    for index, room in enumerate(active):
        if index >= 40:
            break
        key = room["id"]
        if known.get(key) == room["edited"]:
            continue
        last = db.execute(
            "SELECT stamp,data FROM ai_room_posts WHERE room=? ORDER BY stamp DESC LIMIT 1", (key,)
        ).fetchone()
        if last:
            msg = site.open(last["data"])[-1]
            result[key] = dict(stamp=last["stamp"], name=msg["name"], user=msg.get("user"),
                               text=" ".join(msg["text"][:120].split()))
    return result


def access(db, u, key, *, invite=False):
    need(ident(key) and is_room(key), MISSING, 404)
    rows = db.execute(VISIBLE + " AND r.id=?2", (u.id, key))
    room = next(active_hosts(db, rows), None)
    need(room and (invite or room["role"] != "invited"), MISSING, 404)
    return room


def expected(room, m, *, allow_posts=False):
    version = m.get("expected")
    oldest = room["revision"] if allow_posts else room["edited"]
    need(type(version) is int and oldest <= version <= room["edited"], STALE, 409)


def participants(db, room):
    people = [dict(id=room["owner"], name=room["host"], pending=False)]
    for r in db.execute(
        """SELECT u.id,u.name,m.joined FROM ai_room_members m JOIN users u ON u.id=m.user
           WHERE m.room=? AND u.disabled=0 AND u.kind IN ('owner','admin','member')
           AND (m.joined=1 OR ?) ORDER BY m.rowid""",
        (room["id"], room["role"] == "owner"),
    ):
        people.append(dict(id=r["id"], name=r["name"], pending=not r["joined"]))
    return people


def change_membership(db, u, action, m):
    room = access(db, u, m.get("id"), invite=True)
    key = room["id"]
    need(room["role"] != "owner", "群主可在群设置中删除群聊")
    if action == "room-join":
        need(room["role"] == "invited", "你已加入此群聊", 409)
        db.execute("UPDATE ai_room_members SET joined=1 WHERE room=? AND user=?", (key, u.id))
        db.execute("UPDATE ai_rooms SET revision=edited+1,edited=edited+1 WHERE id=?", (key,))
    else:
        # Also used to decline an outstanding invitation. Revocation advances
        # the revision via a trigger, including on removal from the workspace.
        db.execute("DELETE FROM ai_room_members WHERE room=? AND user=?", (key, u.id))
    return {"ok": True}


def save(site, db, u, m, room, name, config):
    people = m.get("humans", [])
    need(isinstance(people, list) and len(people) <= MAX_PEOPLE
         and all(ident(x) and x != u.id for x in people) and len(set(people)) == len(people),
         "请选择最多 50 位不同的工作区成员", 422)
    if people:
        active = {r[0] for r in db.execute(
            "SELECT id FROM users WHERE disabled=0 AND kind IN ('owner','admin','member')"
        )}
        need(set(people) <= active, "请选择有效的工作区成员", 422)
    if room:
        key = room["id"]
        prior = {r[0] for r in db.execute("SELECT user FROM ai_room_members WHERE room=?", (key,))}
        extra = set(people) - prior
        expected(room, m, allow_posts=not extra)
        if extra and db.execute("SELECT 1 FROM ai_room_posts WHERE room=? LIMIT 1", (key,)).fetchone():
            need(m.get("shareHistory") is True, "请先确认向新成员开放已有群消息", 422)
        removed = prior - set(people)
        db.executemany("DELETE FROM ai_room_members WHERE room=? AND user=?", [(key, x) for x in removed])
        stamp = max(now(), room["edited"] + len(removed) + 1)
        db.execute("UPDATE ai_rooms SET name=?,edited=?,revision=?,data=? WHERE id=? AND owner=?",
                   (name, stamp, stamp, site.seal(config), key, u.id))
    else:
        need(db.execute("SELECT count(*) FROM ai_rooms WHERE owner=?", (u.id,)).fetchone()[0] < 100,
             "最多创建 100 个群聊", 422)
        key, prior, stamp = PREFIX + uid(), set(), now()
        db.execute("INSERT INTO ai_rooms(id,owner,name,edited,revision,data) VALUES(?,?,?,?,?,?)",
                   (key, u.id, name, stamp, stamp, site.seal(config)))
    db.executemany("INSERT INTO ai_room_members(room,user) VALUES(?,?)",
                   [(key, x) for x in people if x not in prior])
    return dict(id=key, edited=stamp)


def config(site, db, room):
    return site.open(db.execute("SELECT data FROM ai_rooms WHERE id=?", (room["id"],)).fetchone()[0])


def history(site, db, room, *, since=0, before=None):
    """Page by committed posts, including legacy exchanges stored as a single batch."""
    top = room["edited"] + 1
    if before is None:
        before = top
    need(type(since) is int and type(before) is int and 0 <= since < before <= top, STALE, 409)
    batches = []
    count = size = 0
    page = {}
    for row in db.execute(
        "SELECT stamp,data FROM ai_room_posts WHERE room=? AND stamp>? AND stamp<? ORDER BY stamp DESC",
        (room["id"], since, before),
    ):
        if count >= 60 or size >= 200000:
            page["before"] = before
            break
        messages = identify(site.open(row["data"]), row["stamp"])
        count += len(messages)
        size += len(row["data"])
        batches.append(messages)
        before = row["stamp"]
    page["messages"] = [m for batch in reversed(batches) for m in batch]
    return page


def append(site, db, room, messages, since):
    """Serialize appends inside the caller's write transaction, never over model I/O."""
    key = room["id"]
    stamp = max(now(), room["edited"] + 1)
    identify(messages, stamp)
    db.execute("INSERT INTO ai_room_posts(room,stamp,data) VALUES(?,?,?)", (key, stamp, site.seal(messages)))
    db.execute("UPDATE ai_rooms SET edited=? WHERE id=?", (stamp, key))
    saved = dict(id=key, edited=stamp, messages=messages)
    if since < room["edited"]:
        # Return intervening exchanges in the same response. A network failure
        # on a second read must not turn a successful send into a retry.
        saved["intervening"] = history(site, db, room, since=since)
    return saved


def identify(messages, stamp):
    """Rows predating per-message delivery may contain a question and several answers."""
    for index, msg in enumerate(messages):
        msg["key"] = f"{stamp}-{index}"
    return messages


def reference(site, db, room, key):
    match = isinstance(key, str) and re.fullmatch(r"([0-9]{1,16})-([0-9]{1,2})", key)
    need(match, "引用消息无效", 422)
    stamp, index = map(int, match.groups())
    row = db.execute("SELECT data FROM ai_room_posts WHERE room=? AND stamp=?", (room["id"], stamp)).fetchone()
    need(row, "引用的消息已不存在", 404)
    items = site.open(row[0])
    need(index < len(items), "引用的消息已不存在", 404)
    source = items[index]
    return dict(key=key, name=source["name"], text=source["text"][:500], bot=source.get("bot"))


def receipt(db, room, u, nonce):
    need(ident(nonce) and 8 <= len(nonce) <= 64, "请检查消息编号", 422)
    row = db.execute(
        """SELECT s.*,p.data FROM ai_room_sends s JOIN ai_room_posts p
           ON p.room=s.room AND p.stamp=s.stamp WHERE s.room=? AND s.user=? AND s.nonce=?""",
        (room["id"], u.id, nonce),
    ).fetchone()
    need(not row or row["revision"] == room["revision"], STALE, 409)
    return row


def deliver(site, db, room, u, m, msg):
    """Durable human delivery without a model lease. A lost ack is safe to retry."""
    expected(room, m, allow_posts=True)
    nonce = m["nonce"]
    prior = receipt(db, room, u, nonce)
    if prior:
        original, = site.open(prior["data"])
        need(all(original.get(k) == msg.get(k) for k in ("text", "quote", "target")),
             "这一消息编号已经使用", 409)
        result = dict(id=room["id"], messages=[original], edited=prior["stamp"],
                      attempts=prior["attempts"], answered=bool(prior["answered"]))
        if m["expected"] < prior["stamp"]:
            result["intervening"] = history(site, db, room, since=m["expected"], before=prior["stamp"])
        return result
    saved = append(site, db, room, [dict(msg, nonce=nonce)], m["expected"])
    db.execute(
        "INSERT INTO ai_room_sends(room,user,nonce,stamp,revision) VALUES(?,?,?,?,?)",
        (room["id"], u.id, nonce, saved["edited"], room["revision"]),
    )
    return dict(**saved, attempts=0, answered=False)


def claim(db, room, u, nonce, attempt):
    need(type(attempt) is int and 1 <= attempt <= 2**31, "无效的回复序号", 422)
    row = db.execute(
        """UPDATE ai_room_sends SET attempts=? WHERE room=? AND user=? AND nonce=?
           AND revision=? AND attempts=? AND answered=0""",
        (attempt, room["id"], u.id, nonce, room["revision"], attempt - 1),
    )
    need(row.rowcount, "这条消息已经请求过回复，请检查最新群消息", 409)


def mark_answered(db, room, u, nonce):
    db.execute("UPDATE ai_room_sends SET answered=1 WHERE room=? AND user=? AND nonce=?",
               (room["id"], u.id, nonce))


def answer(site, db, room, u, nonce, msg, since):
    mark_answered(db, room, u, nonce)
    return append(site, db, room, [msg], since)
