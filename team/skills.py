"""Account-scoped instruction text. Display and interchange metadata never grant tools."""

import re
from dataclasses import dataclass

from .chat_trace import Attempt
from .core import dump, ident, load, need, now, uid

SKILLS = {
    "improve": ("提升写作", "改善行文、清晰度和节奏，保留原意、事实和原语言。只输出修改后的正文。"),
    "proof": ("校对", "只纠正错字、重复字、标点和语法，保持原格式与语气。只输出校对后的正文。"),
    "explain": ("解释", "用简单语言解释这段内容，标明不确定之处。"),
    "format": ("重新格式化", "把内容组织成易读的 Markdown，小标题和列表。"),
    "shorten": ("缩短", "保留关键信息，精简语言，只输出改写结果。"),
    "longer": ("扩写", "扩充内容，保持原意，不添加未经证实的事实。"),
    "translate": ("翻译", "翻译为用户指定的语言，保留格式与专有名词。"),
    "summary": ("总结", "概括重点和结论，保留具体数字，不虚构细节。"),
    "todos": ("提取待办", "提取明确行动项，用 Markdown 复选框列出，只在有依据时附负责人和时间。"),
    "continue": ("续写", "承接已有内容继续写作，只输出新增部分。"),
    "tone": ("调整语气", "按要求调整语气，保留原意。只输出改写结果。"),
    "formula": (
        "生成公式",
        '生成一条 Notion 风格公式，仅用提供的属性、函数。属性写为 prop("名称")。只返回公式，不加代码围栏。',
    ),
    "fill": ("自动填充", "只返回指定单元格的值，遵守给出的选项约束。"),
    "meeting": ("会议纪要", "从转录稿提取讨论要点、决策、争议和下一步。对未提及的负责人或日期不要猜测。"),
}

SKILL_DESCRIPTIONS = {
    "improve": "润色措辞和句子节奏，让原文更清晰流畅。",
    "proof": "检查错别字、重复字、标点和语法，保留原文格式。",
    "explain": "用通俗的语言说明选中内容，指出不确定的地方。",
    "format": "用 Markdown 标题和列表整理段落层次。",
    "shorten": "压缩篇幅，保留关键信息。",
    "longer": "围绕原意补充细节，扩展段落。",
    "translate": "按指定语言翻译，保留格式和专有名词。",
    "summary": "概括重点与结论，保留关键数字。",
    "todos": "从材料中提取待办事项、负责人和时间。",
    "continue": "接着已有的内容往下写，返回新增部分。",
    "tone": "根据要求调整文字语气。",
    "formula": "根据给定的属性和函数生成一条公式。",
    "fill": "按单元格的选项和约束生成填充值。",
    "meeting": "从转录稿中整理讨论要点、决策、争议和后续行动。",
}

PLACEMENTS = {"page": True, "chat": True, "meeting": False}
METADATA = {"description": 1024, "skillName": 64, "license": 1024, "compatibility": 500}
SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
NON_TEXT = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]")
UNAVAILABLE = "该技能已停用或取消分享"


def skill_text(value, label, limit, *, optional=False):
    need(isinstance(value, str) and (optional or value.strip()), f"请填写{label}，内容必须是非空文本", 422)
    need(len(value) <= limit, f"{label}不能超过 {limit} 个字符", 422)
    need(not NON_TEXT.search(value), f"{label}含有无效文本字符", 422)
    return value


def display_name(value):
    name = skill_text(value, "技能名称", 70)
    need("\r" not in name and "\n" not in name, "技能名称仅支持单行文本", 422)
    return name


def visible(db, user, key=None):
    # The author's role matters too. A guest may keep private skills only.
    sql = """SELECT s.*,a.name AS author FROM skills s JOIN users a ON a.id=s.user
             WHERE a.disabled=0 AND (s.user=? OR (
               ? AND a.kind IN ('owner','admin','member')
               AND (json_type(s.options,'$.workspace')='true' OR
                  (json_type(s.options,'$.members')='array' AND
                   EXISTS (SELECT 1 FROM json_each(s.options,'$.members') WHERE value=?)))))"""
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
            "workspace": stored.get("workspace") is True,
            "edited": row["edited"],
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
        value = skill_text(incoming.get(k, previous.get(k, "")), k, limit, optional=True)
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
    need(data.keys() <= {"action", "id", "name", "prompt", "members", "options", "workspace", "expected"},
         "技能字段无效", 422)
    if "expected" in data:
        need(old and type(data["expected"]) is int and old["edited"] == data["expected"], "技能已更新，请刷新后再编辑", 409)
    previous = load(old["options"], {}) if old else {}
    options = _options(data.get("options", {}), previous)
    # Visibility is a deliberate editor choice, never SKILL.md metadata.
    # Older clients without the field cannot publish a private draft by accident.
    workspace = data.get("workspace", previous.get("workspace", False))
    need(type(workspace) is bool, "请选择技能的可见范围", 422)
    need(not workspace or user.member, "只有工作区成员能公开技能")
    options["workspace"] = workspace
    members = data.get("members", [])
    need(isinstance(members, list) and all(ident(k) for k in members), "请选择有效成员", 422)
    need(not members or user.member)
    need(not members or not workspace, "请选择一种共享范围", 422)
    options["members"] = list(dict.fromkeys(members))
    if options["members"]:
        eligible = db.execute(
            """SELECT COUNT(*) FROM users WHERE disabled=0 AND kind IN ('owner','admin','member')
               AND id IN (SELECT value FROM json_each(?))""",
            (dump(options["members"]),),
        ).fetchone()[0]
        need(eligible == len(options["members"]), "只能分享给当前工作空间的可用成员")
    fields = (display_name(data.get("name")), skill_text(data.get("prompt"), "技能指令", 6000), dump(options))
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
