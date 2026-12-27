"""Account-scoped instruction text. Display and interchange metadata never grant tools."""

import re
from dataclasses import dataclass

from .chat_trace import Attempt
from .core import dump, ident, load, need, now, text, uid

PLACEMENTS = {"page": True, "chat": True, "meeting": False}
METADATA = {"description": 1024, "skillName": 64, "license": 1024, "compatibility": 500}
SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
UNAVAILABLE = "该技能已停用或取消分享"


def visible(db, user, key=None):
    # The author's role matters too. A guest may keep private skills only.
    sql = """SELECT s.*,a.name AS author FROM skills s JOIN users a ON a.id=s.user
             WHERE a.disabled=0 AND (s.user=? OR (
               ? AND a.kind IN ('owner','admin','member')
               AND json_type(s.options,'$.members')='array'
               AND EXISTS (SELECT 1 FROM json_each(s.options,'$.members') WHERE value=?)))"""
    args = (user.id, user.member, user.id)
    if key is None:
        return db.execute(sql + " ORDER BY s.edited DESC,s.rowid DESC", args)
    return db.execute(sql + " AND s.id=?", (*args, key))


def items(db, user):
    for row in visible(db, user):
        stored = load(row["options"], {})
        owner = row["user"] == user.id
        options = {k: stored.get(k, default) for k, default in PLACEMENTS.items()}
        options.update({k: stored[k] for k in METADATA if k in stored})
        yield {
            "id": row["id"],
            "name": row["name"],
            "prompt": row["prompt"],
            "options": options,
            "owner": owner,
            "author": row["author"],
            "members": stored.get("members", []) if owner else [],
        }


def _options(incoming, previous):
    need(
        isinstance(incoming, dict) and incoming.keys() <= PLACEMENTS.keys() | METADATA.keys(),
        "技能只支持显示位置和文本信息",
        422,
    )
    options = {}
    for k, default in PLACEMENTS.items():
        value = incoming.get(k, previous.get(k, default))
        need(isinstance(value, bool), "请选择技能显示位置", 422)
        options[k] = value
    # Editors predating these fields omit them. An explicit empty string clears one.
    for k, limit in METADATA.items():
        value = text(incoming.get(k, previous.get(k, "")), limit, True)
        if value == "":
            continue
        if k == "skillName":
            need(SLUG.fullmatch(value), "技能标识请用小写英文字母、数字和单个连接符分隔", 422)
        if value.strip():
            options[k] = value
    return options


def save(db, user, data):
    key = data.get("id")
    old = None
    if key not in (None, ""):
        need(ident(key), "技能编号无效", 422)
        old = db.execute(
            "SELECT options,edited FROM skills WHERE id=? AND user=?", (key, user.id)
        ).fetchone()
        need(old, "只能修改自己创建的技能")
    need(data.keys() <= {"action", "id", "name", "prompt", "members", "options"}, "技能字段无效", 422)
    options = _options(data.get("options", {}), load(old["options"], {}) if old else {})
    members = data.get("members", [])
    need(isinstance(members, list) and all(ident(k) for k in members), "请选择有效成员", 422)
    need(not members or user.member)
    options["members"] = list(dict.fromkeys(members))
    if options["members"]:
        eligible = db.execute(
            """SELECT COUNT(*) FROM users WHERE disabled=0 AND kind IN ('owner','admin','member')
               AND id IN (SELECT value FROM json_each(?))""",
            (dump(options["members"]),),
        ).fetchone()[0]
        need(eligible == len(options["members"]), "只能分享给当前工作空间的可用成员")
    fields = (text(data.get("name"), 70), text(data.get("prompt"), 6000), dump(options))
    if old:
        db.execute(
            "UPDATE skills SET name=?,prompt=?,options=?,edited=? WHERE id=? AND user=?",
            (*fields, max(now(), (old["edited"] or 0) + 1), key, user.id),
        )
    else:
        db.execute(
            "INSERT INTO skills(id,user,name,prompt,options,edited) VALUES(?,?,?,?,?,?)",
            (uid(), user.id, *fields, now()),
        )


def delete(db, user, key):
    need(ident(key), "技能编号无效", 422)
    deleted = db.execute("DELETE FROM skills WHERE id=? AND user=?", (key, user.id))
    need(deleted.rowcount == 1, "只能删除自己创建的技能")


@dataclass(frozen=True)
class SkillUse:
    """Recheck the exact shared instruction in the existing per-call quota transaction."""

    key: str
    author: str
    edited: int
    attempt: Attempt | None

    def require_running(self, db, user):
        if self.attempt:
            self.attempt.require_running(db, user)
        row = visible(db, user, self.key).fetchone()
        need(row and row["user"] == self.author, UNAVAILABLE)
        need(row["edited"] == self.edited, "技能已更新，请重新选择", 409)


def prepare(db, user, key, attempt):
    need(ident(key), "技能编号无效", 422)
    row = visible(db, user, key).fetchone()
    need(row, UNAVAILABLE)
    return row["prompt"], SkillUse(key, row["user"], row["edited"], attempt)
