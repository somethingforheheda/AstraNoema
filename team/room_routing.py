"""Group context and explicit mentions adapted from OpenMausBot's room routing.

Adapted from server/decider/room-routing.ts at f85029a. Copyright 2026
Supamaus Software Private Limited and OpenMausBot contributors. Apache-2.0,
see NOTICE.openmausbot. Each Bot now uses its own role and may stay silent.
"""

from __future__ import annotations

import asyncio
import re

from .core import need

SILENT = "[[SILENT]]"
RESERVED = {"全体", "所有人", "全员", "大家", "everyone", "all", "全体成员", "我"}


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


def mentions(prompt, members):
    """Interpret text-only requests from older clients. A reply never wakes another Bot."""
    names = sorted(members, key=lambda b: len(b["name"]), reverse=True)
    targets = []
    for marker in re.finditer(r"(?<![a-zA-Z0-9_])@|＠", prompt):
        for bot in names:
            if re.match(re.escape(bot["name"]) + r"(?=$|[\W_])", prompt[marker.end():], re.I):
                if bot["id"] not in targets:
                    targets.append(bot["id"])
                break
    if not targets and prompt.lstrip().startswith(("@", "＠")):
        need(False, "未找到点名的 Bot，请从群成员中选择", 422)
    return targets


def recipients(target, ids):
    """The composer sends the visible addressees in message order."""
    targets = target if isinstance(target, list) else [target]
    need(1 <= len(targets) <= len(ids)
         and all(isinstance(key, str) and key in ids for key in targets)
         and len(set(targets)) == len(targets), "请重新选择群内成员", 422)
    return targets


def silence_prefix(answer):
    """Buffer a split control word, including when wrapped in Markdown."""
    value = answer.lstrip(' \n\r\t\ufeff`"*').upper()
    return SILENT.startswith(value) or value.startswith(SILENT)


async def voluntary_replies(ids, respond):
    """Each Bot decides independently. Present live replies in first-word order.

    A slow or silent participant cannot block a faster one. Only one preview
    is visible at a time. Per-response length and roster limits bound memory.
    """
    ready = asyncio.Queue()
    streams = {key: asyncio.Queue() for key in ids}

    async def read(key):
        started = False
        try:
            async for part in respond(key):
                if not started:
                    ready.put_nowait(key)
                    started = True
                streams[key].put_nowait(part)
        except Exception as exc:
            streams[key].put_nowait(exc)
        finally:
            if not started:
                ready.put_nowait(key)
            streams[key].put_nowait(None)

    jobs = [asyncio.create_task(read(key)) for key in ids]
    try:
        failure = None
        for _ in jobs:
            key = await ready.get()
            while True:
                part = await streams[key].get()
                if isinstance(part, Exception):
                    if failure is None:
                        failure = part
                    yield key, part
                    break
                yield key, part
                if part is None:
                    break
        if failure is not None:
            raise failure
    finally:
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
