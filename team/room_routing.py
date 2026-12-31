"""OpenMausBot room routing and speaking rounds, adapted for the notebook worker.

Ported from server/decider/room-routing.ts and server/room-round-turns.ts
at f85029a. Copyright 2026 Supamaus Software Private Limited and OpenMausBot
contributors. Apache-2.0, see NOTICE.openmausbot. Changes include local
model decisions, explicit user addressing, a leader and a shared turn budget.
"""

from __future__ import annotations

import json
import re

from .core import need

EVERYONE = "__everyone__"
MIN_PROBABILITY = 0.6
MAX_TURNS_PER_MEMBER = 5
MAX_REQUESTS = 10
ALL_NAMES = {"全体", "所有人", "全员", "大家", "everyone", "all", "全体成员"}


def clip(value, limit):
    value = " ".join(value.split())
    return value if len(value) <= limit else value[:limit - 1] + "…"


def recent_lines(history, budget=6000, limit=500):
    kept = []
    for msg in reversed(history):
        line = clip(msg["text"], limit)
        if not line:
            continue
        size = len(line) + len(msg["name"])
        if size > budget:
            break
        kept.append({"from": clip(msg["name"], 80), "kind": "bot" if msg.get("bot") else "human", "text": line})
        budget -= size
    return kept[::-1]


def routing_request(room, members, history, prompt, author, humans):
    options = {}
    for bot in members:
        name = clip(bot["name"], 80)
        description = clip(bot["description"], 400)
        options[bot["id"]] = f"{name} bot." + (" " + description if description else "")
    options[EVERYONE] = "Several members are needed, for example when everyone is asked for their own part."
    recent = recent_lines(history)
    state = {
        "room": clip(room, 80),
        "humans_in_room": [clip(name, 80) for name in humans],
        "bots_in_room": [clip(m["name"], 80) for m in members],
        **({"recent_messages": recent} if recent else {}),
        "new_message": {"from": clip(author, 80), "text": prompt.strip()[:8000]},
    }
    return {"state": state, "options": options}


def decide(raw, ids, lead):
    """Invalid or uncertain decisions can only select the configured coordinator."""
    try:
        choice = json.loads(re.sub(r"^```(?:json)?\s*|\s*```$", "", raw.strip(), flags=re.I))
        who, probability = choice["choice"], choice["pTop"]
        if type(probability) in (int, float) and MIN_PROBABILITY <= probability <= 1:
            if who == EVERYONE:
                return ids, "everyone"
            if who in ids:
                return [who], "member"
    except (KeyError, TypeError, ValueError, RecursionError):
        pass
    return [lead], "fallback"


def mentions(prompt, members):
    """Only address from the start of a human's message. A reply never launches more bots."""
    names = {m["name"].casefold(): m["id"] for m in members}
    names.update(dict.fromkeys(ALL_NAMES, EVERYONE))
    text = prompt.lstrip()
    targets = []
    while text.startswith(("@", "＠")):
        for name in sorted(names, key=len, reverse=True):
            match = re.match(re.escape(name) + r"(?=$|[\s,，。:：、!！?？@＠])", text[1:], re.I)
            if match:
                key = names[name]
                if key not in targets:
                    targets.append(key)
                text = text[match.end() + 1:].lstrip(" ,，、\t\n")
                break
        else:
            need(False, "未找到点名的 Bot，请在名字后加空格，或从群成员中选择", 422)
    return [m["id"] for m in members] if EVERYONE in targets else targets


def turn_request(prompt, turn, turns):
    """Highlight one unambiguous ordered list of per-round instructions."""
    if not turn or turns == 1:
        return ""
    labels = list(re.finditer(
        r"(?:^|[，,、;；。.!！？?\n])\s*(?:第\s*([1-5一二三四五])\s*轮|round\s+([1-5])\b)\s*[:：]?\s*",
        prompt, re.I,
    ))
    numbers = [(m[1] or m[2]).translate(str.maketrans("一二三四五", "12345")) for m in labels]
    if numbers != [str(i) for i in range(1, turns + 1)]:
        return ""
    end = labels[turn].start() if turn < turns else len(prompt)
    return prompt[labels[turn - 1].end():end].strip()


def round_passes(speakers, turns):
    need(type(turns) is int and 1 <= turns <= MAX_TURNS_PER_MEMBER, "每位 Bot 可发言 1 至 5 轮", 422)
    for index in range(1, turns + 1):
        for key in speakers:
            yield index, key
