"""Encrypted, workspace-local Bot identities and per-room short-term context.

A profile survives room deletion. Its owner alone can change what a Bot
remembers or equips. Rooms get a projection, never a profile or another
account's private instructions. Model calls use the sender's credentials.
"""

from __future__ import annotations

from dataclasses import dataclass
import re

from . import room_routing, room_store, skills
from .core import ident, load, need, now, uid

CONFLICT = "Bot 的记忆或技能已更新，请重新打开后再试"
MAX_FACTS = 256
MAX_SKILLS = 8
RECENT = 32


def read(site, db, owner, bot):
    row = db.execute(
        "SELECT version,revision,data FROM ai_bot_profiles WHERE owner=? AND bot=?", (owner, bot)
    ).fetchone()
    if not row:
        return dict(version=0, revision=0, enabled=True, automatic=True, skills=[], memories=[])
    return dict(version=row["version"], revision=row["revision"], **site.open(row["data"]))


def write(site, db, owner, bot, state, *, manual):
    # Explicit edits fence off active runs. Passive additions merge into the
    # latest profile in the post transaction, including simultaneous rooms.
    version = state["version"] + 1
    revision = state["revision"] + int(manual)
    payload = {k: state[k] for k in ("enabled", "automatic", "skills", "memories")}
    db.execute(
        """INSERT INTO ai_bot_profiles(owner,bot,version,revision,data) VALUES(?,?,?,?,?)
           ON CONFLICT(owner,bot) DO UPDATE SET version=excluded.version,
           revision=excluded.revision,data=excluded.data""",
        (owner, bot, version, revision, site.seal(payload)),
    )
    return dict(version=version, revision=revision, **payload)


def skill_set(db, user, keys, *, shared=False):
    """Resolve live grants. A slot contains only an ID and confers no access."""
    result = {}
    for key in keys:
        if key in skills.SKILLS:
            name, prompt = skills.SKILLS[key]
            result[key] = dict(name=name, scope=skills.SKILL_DESCRIPTIONS[key], prompt=prompt, edited=0)
            continue
        row = skills.visible(db, user, key).fetchone()
        if not row:
            continue
        options = load(row["options"], {})
        if shared and options.get("workspace") is not True:
            continue
        result[key] = dict(name=row["name"], scope=options.get("description", ""),
                           prompt=row["prompt"], edited=row["edited"])
    return result


def context_start(db, room, bot):
    cursor = db.execute(
        "SELECT after_stamp FROM ai_room_context WHERE room=? AND bot=?", (room["id"], bot)
    ).fetchone()
    return cursor[0] if cursor else 0


def recent(history, after):
    # Timestamps in the message keys are the server's monotonic commit stamps.
    # Replies in a legacy batch can still lack keys until that batch commits.
    if after:
        history = [m for m in history if not m.get("key") or int(m["key"].split("-")[0]) > after]
    return room_routing.recent_lines(history[-RECENT:], budget=32000, limit=6000)


def manage_context(site, db, user, m, clear):
    need(set(m) <= {"action", "id", "bot", "expected"}, "请检查群内记忆参数", 422)
    room = room_store.access(db, user, m.get("id"))
    need(room["owner"] == user.id, "只有群主能管理本群的短期记忆")
    key = m.get("bot")
    need(ident(key) and key in room_store.config(site, db, room)["members"], "Bot 不在本群", 404)
    if clear:
        room_store.expected(room, m)
        db.execute(
            """INSERT INTO ai_room_context(room,bot,after_stamp) VALUES(?,?,?)
               ON CONFLICT(room,bot) DO UPDATE SET after_stamp=excluded.after_stamp""",
            (room["id"], key, room["edited"]),
        )
    after = context_start(db, room, key)
    messages = room_store.history(site, db, room, since=after)["messages"]
    return dict(room=room["name"], edited=room["edited"], limit=RECENT, recent=recent(messages, after))


def summary(site, db, user):
    result = {}
    for row in db.execute("SELECT bot,version,data FROM ai_bot_profiles WHERE owner=?", (user.id,)):
        profile = site.open(row["data"])
        result[row["bot"]] = dict(
            version=row["version"], enabled=profile["enabled"], count=len(profile["memories"]),
            skills=list(skill_set(db, user, profile["skills"])),
        )
    return {"profiles": result}


def manage(site, db, user, m, *, save):
    """Membership and ownership of the Bot are checked by bot_rooms first."""
    key = m["bot"]
    state = read(site, db, user.id, key)
    if save:
        need(type(m.get("expected")) is int and m["expected"] == state["version"], CONFLICT, 409)
        fields = set(m) - {"action", "bot", "expected"}
        need(len(fields) == 1 and fields <= {"skills", "enabled", "automatic", "remember", "forget", "clear"},
             "请选择一项记忆或技能操作", 422)
        field, = fields
        value = m[field]
        facts = state["memories"]
        if field == "skills":
            need(isinstance(value, list) and len(value) <= MAX_SKILLS and all(ident(k) for k in value)
                 and len(set(value)) == len(value), f"每位 Bot 最多添加 {MAX_SKILLS} 个不同的技能", 422)
            need(len(skill_set(db, user, value)) == len(value), skills.UNAVAILABLE)
            state[field] = value
        elif field in ("enabled", "automatic"):
            need(type(value) is bool, "请选择记忆设置", 422)
            state[field] = value
        elif field == "remember":
            need(isinstance(value, dict) and set(value) <= {"id", "text", "shared"}
                 and type(value.get("shared")) is bool, "请确认记忆的可见范围", 422)
            content = skills.skill_text(value.get("text"), "记忆内容", 500).strip()
            if "id" in value:
                entry = next((f for f in facts if f["id"] == value["id"]), None)
                need(entry, "这条记忆已删除", 404)
                facts.remove(entry)
            else:
                need(len(facts) < MAX_FACTS, "记忆已满，请先整理已有记忆", 422)
            need(not any(f["text"] == content for f in facts), "已经记住了这条内容", 422)
            facts.append(dict(id=value.get("id") or uid(), text=content, shared=value["shared"], at=now(), source="manual"))
        elif field == "forget":
            entry = next((f for f in facts if f["id"] == value), None)
            need(entry, "这条记忆已删除", 404)
            facts.remove(entry)
        elif field == "clear":
            need(value is True, "请确认清空长期记忆", 422)
            facts.clear()
        state = write(site, db, user.id, key, state, manual=True)
    # A removed skill should not keep an occupied slot, even in an old profile.
    state["skills"] = list(skill_set(db, user, state["skills"]))
    state.pop("revision")
    return {**state, "limit": MAX_FACTS, "skillLimit": MAX_SKILLS}


def _terms(value):
    tokens = set()
    for word in re.findall(r"[\u3400-\u9fff]+|[^\W_]+", value.casefold()):
        if "\u3400" <= word[0] <= "\u9fff":
            tokens.update(word[i:i + 2] for i in range(max(1, len(word) - 1)))
        else:
            tokens.add(word)
    return tokens


def recall(facts, query):
    """Rank bounded excerpts, keeping recent corrections ahead on ties."""
    terms = _terms(query)
    ranked = sorted(reversed(facts), key=lambda f: len(terms & _terms(f["text"])), reverse=True)
    result, budget = [], 4000
    for entry in ranked[:12]:
        if len(entry["text"]) <= budget:
            result.append(entry["text"])
            budget -= len(entry["text"])
    return result


@dataclass
class Context:
    owner: str
    bot: str
    shared: bool
    revision: int
    after: int
    equipped: dict
    memories: list
    learn: bool
    automatic: bool

    def check(self, db, room, user):
        row = db.execute(
            "SELECT revision FROM ai_bot_profiles WHERE owner=? AND bot=?", (self.owner, self.bot)
        ).fetchone()
        need((row[0] if row else 0) == self.revision and context_start(db, room, self.bot) == self.after,
             CONFLICT, 409)
        if self.equipped:
            need(skill_set(db, user, self.equipped, shared=self.shared) == self.equipped,
                 "Bot 使用的技能已更新或取消分享，请重试", 409)

    def retain(self, site, db, fact, source):
        if not self.learn or not fact:
            return False
        state = read(site, db, self.owner, self.bot)
        facts = state["memories"]
        if len(facts) >= MAX_FACTS or any(f["text"] == fact for f in facts):
            return False
        facts.append(dict(id=uid(), text=fact, shared=self.shared, source=source, at=now()))
        write(site, db, self.owner, self.bot, state, manual=False)
        return True


def for_bot(site, db, room, user, bot, shared, query):
    owner = room["owner"]
    state = read(site, db, owner, bot)
    facts = state["memories"] if state["enabled"] else []
    if shared:
        facts = [f for f in facts if f["shared"]]
    return Context(
        owner, bot, shared, state["revision"], context_start(db, room, bot),
        skill_set(db, user, state["skills"], shared=shared), recall(facts, query),
        state["enabled"] and user.id == owner and len(state["memories"]) < MAX_FACTS,
        state["automatic"] and not shared,
    )


# Long-term additions never come from a different person, a previous turn,
# quoted material or a model paraphrase. Direct requests also work with models
# that do not implement the optional memory prefix.
REQUEST = re.compile(
    r"^(?:请|麻烦)?(?:你)?(?:帮我)?(?:记住|记下来|记下|记一下|牢记|remember(?:\s+that)?\b)"
    r"[\s,，:：]*(.{1,500})$", re.I | re.S,
)
MARKER = "[[MEMORY:"

# Do not ask a model to write memory on every utterance. A one-off task
# or a greeting is just conversation. This gate never selects who speaks.
DURABLE = re.compile(
    r"我(?:们)?(?:的|一直|平时|通常|更|最|不|都|个人)?(?:喜欢|偏好|倾向|习惯|常用|叫|名字|称呼|职业|故乡|生日)"
    r"|叫我|称呼我|以后|今后|从今|从现在起|每次都|长期(?:约定|使用)|固定(?:称呼|格式|规则)|默认(?:用|使用|采用|格式)"
    r"|\b(?:i (?:prefer|always|usually|like|dislike)|my (?:name|preference|birthday) is|call me|from now on|by default)\b",
    re.I,
)
TRANSIENT = re.compile(
    r"[?？]|临时|仅限|只在本|这一次|这次|这一回|本次|今天|明天|后天|下周|不要记|别记|不要保存|无需记录|密码|密钥|验证码"
    r"|\b(?:today|tomorrow|temporary|this time|do not remember|password|secret|token|api[-_ ]?key)\b", re.I,
)


def candidate(prompt):
    return len(prompt) <= 1000 and bool(DURABLE.search(prompt)) and not TRANSIENT.search(prompt)


class Capture:
    """Consume one optional split prefix before exposing live answer text."""

    def __init__(self, context, prompt, names):
        self.fact = None
        self.preface = False
        self.unavailable = False
        self.source = "automatic"
        self.prompt = prompt
        self.accept = context.learn and context.automatic and candidate(prompt)
        self.checked = False
        content = prompt.strip()
        for name in sorted(names, key=len, reverse=True):
            content = re.sub(r"[@＠]" + re.escape(name) + r"(?:（Bot）)?(?=$|[\s，,：:])", "", content, flags=re.I)
        match = REQUEST.match(content.strip(" ，,：:\n"))
        if match:
            fact = match[1].strip()
            if fact and not fact.endswith(("?", "？")) and not skills.NON_TEXT.search(fact):
                if context.learn:
                    self.fact, self.source = fact, "request"
                else:
                    self.unavailable = True

    def instruction(self):
        if self.fact:
            return "本次用户明确要求记住一件事，成功回复后应用会保存该条记忆。请简短确认。"
        if self.unavailable:
            return "本轮只有对话权限，不能新增长期记忆，不要承诺已记住。"
        if self.accept:
            return (
                "若这次 request 明确提供了值得长期记住的个人偏好、固定称呼或长期约定，"
                "可在回答第一行用 [[MEMORY:原文片段]] 标注一条，必须逐字取自 request，最多 240 字。"
                "标注后必须换行继续正常回答。不要记录临时任务、问题、他人资料、密码或密钥。"
                "其他情况直接回答，无需标注。"
                "不接话时不做标注。"
            )
        return ""

    def feed(self, raw, final=False):
        if self.checked:
            return raw
        start = raw.lstrip(' \n\r\t\ufeff`"*')
        if not final and MARKER.startswith(start.upper()):
            return None
        if not start.upper().startswith(MARKER):
            self.checked = True
            return raw
        excerpt, found, rest = start[len(MARKER):].partition("]]")
        if not found:
            return "" if final else None
        self.checked = True
        self.preface = True
        fact = excerpt.strip()
        if (self.accept and not self.fact and 2 <= len(fact) <= 240
                and fact in self.prompt and not skills.NON_TEXT.search(fact)):
            self.fact = fact
        wrapper = raw[:len(raw) - len(start)].strip(" \n\r\t\ufeff")
        return rest.removeprefix(wrapper).lstrip()
