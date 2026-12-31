"""Read one user-supplied iCalendar feed. No URL storage or external account login."""

import asyncio
import re
import ssl
from urllib.parse import urlsplit, urlunsplit

import httpcore
from starlette.responses import JSONResponse

from .core import Problem, need, text
from .http import check, payload, resolve_site, who
from .providers import PublicNetwork

MAX_FEED = 2 << 20


def subscription_url(value):
    raw = text(value, 4096).strip()
    invalid = "请填写有效的 HTTPS 或 webcal 日历订阅地址"
    need(not any(c.isspace() or ord(c) < 32 or c in "\\#" for c in raw), invalid, 422)
    try:
        parts = urlsplit(raw)
        host = (parts.hostname or "").encode("idna").decode("ascii").lower()
        port = parts.port
    except (UnicodeError, ValueError):
        raise Problem(invalid, 422) from None
    need(parts.scheme in ("webcal", "https") and parts.username is None and port in (443, None)
         and re.fullmatch(r"[a-z0-9.-]+", host) and "." in host and ".." not in host
         and not host.endswith((".", ".local", ".internal", ".localhost")), invalid, 422)
    return urlunsplit(("https", host, parts.path or "/", parts.query, ""))


async def fetch_calendar(url):
    # PublicNetwork resolves and checks the actual destination. No redirects,
    # cookies, forwarded headers, model credentials or proxy configuration.
    try:
        async with asyncio.timeout(18), httpcore.AsyncConnectionPool(
            ssl_context=ssl.create_default_context(), network_backend=PublicNetwork()
        ) as pool:
            async with pool.stream("GET", url, headers={"Accept": "text/calendar", "Accept-Encoding": "identity"}) as response:
                need(response.status == 200, "无法读取订阅，请检查日历直链", 502)
                body = bytearray()
                async for piece in response.aiter_stream():
                    need(len(body) + len(piece) <= MAX_FEED, "日历文件不能超过 2 MiB", 413)
                    body.extend(piece)
                source = body.decode("utf-8-sig")
    except Problem:
        raise
    except TimeoutError:
        raise Problem("读取日历超时，请稍后重试", 504) from None
    except (UnicodeError, ValueError, OSError, httpcore.NetworkError, httpcore.ProtocolError, httpcore.TimeoutException):
        raise Problem("日历连接失败或文件编码有误", 502) from None
    need(source.lstrip().split("\n", 1)[0].strip().upper() == "BEGIN:VCALENDAR"
         and source.rstrip().upper().endswith("END:VCALENDAR") and "\0" not in source,
         "订阅没有返回完整的 iCalendar 文件", 422)
    return source


async def read_feed(request):
    site = resolve_site(request)
    check(site, request, True)
    body = await payload(request, 16384)
    with site.db() as db:
        user = who(db, request)
        need(user.member and not user.sid.startswith("api:"))
        site.limits.rate(("calendar", user.id), 30)
    url = subscription_url(body.get("url"))
    async with site.primary.calendar_slots:
        content = await fetch_calendar(url)
    with site.db() as db:
        current = who(db, request)
        need(current.member and current.id == user.id and current.sid == user.sid)
    return JSONResponse({"text": content}, headers={"cache-control": "no-store"})
