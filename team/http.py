"""Private AI worker routes. The Rust listener owns all public endpoints."""

import collections
import json
import os
import time
from urllib.parse import urlsplit

from starlette.applications import Starlette
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

import notebook_api as notes

from . import site_registry
from .access import identify
from .core import Problem, digest, need
from .workspaces import WorkspaceManager


def workspace_id(request):
    return request.path_params.get("ws", "")


def resolve_site(request):
    primary = request.app.state.site
    ws = workspace_id(request)
    if not ws:
        return primary
    manager = getattr(primary, "manager", None)
    need(manager is not None, "工作空间不存在", 404)
    return manager.resolve(ws)


def cookie(site, link):
    return ("__Secure-" if site.secure else "") + "bl_" + digest(site.origin + "|" + link)[:18]


def _private_actor(site, db, r):
    ws = workspace_id(r)
    token = r.cookies.get(cookie(site.primary, ""))
    if not ws:
        u = identify(db, token)
        site_registry.enabled(db, u.id)
        return u
    local_token = r.cookies.get(cookie(site, f"w:{ws}"))
    return site_registry.child_actor(site, db, token, local_token)


def who(db, r):
    user = _private_actor(resolve_site(r), db, r)
    actor = r.headers.get("X-Actor")
    if actor:
        need(actor == user.id, "登录账号已切换，请重新加载", 401)
    return user


def check(site, r, change=False):
    need(r.headers.get("host") == urlsplit(site.origin).netloc, "站点地址不匹配")
    origin = r.headers.get("origin")
    need(not origin or origin == site.origin, "仅允许同源操作")
    if change:
        need(origin == site.origin and "authorization" not in r.headers)
        need(r.headers.get("X-Boundless") == "1")
        need(r.headers.get("sec-fetch-site") not in ("cross-site", "same-site"))


class Limits:
    def __init__(self):
        self.log = {}

    def rate(self, key, max_n, window=60):
        stamp = time.monotonic()
        q = self.log.setdefault(key, collections.deque())
        while q and stamp - q[0] > window:
            q.popleft()
        need(len(q) < max_n, "操作过于频繁，请稍后重试", 429)
        q.append(stamp)
        if len(self.log) > 4096:
            self.log = {k: q for k, q in self.log.items() if q and stamp - q[-1] < window}


async def payload(request, cap):
    need(request.headers.get("content-type", "").split(";")[0] == "application/json", "请使用 JSON", 400)
    data = bytearray()
    async for part in request.stream():
        need(len(data) + len(part) <= cap, "请求过大", 413)
        data.extend(part)
    value = json.loads(data)
    need(isinstance(value, dict), "请求格式错误", 400)
    return value


def worker_routes(site, live_factory):
    from .ai import install

    site.limits = Limits()
    site.live = live_factory(site)
    WorkspaceManager(site, live_factory)
    paths = []
    lifespan = install(site, paths)
    app = Starlette(routes=paths, lifespan=lifespan)
    app.state.site = site

    async def protect(request, call_next):
        try:
            check(site, request)
            res = await call_next(request)
        except Problem as e:
            res = JSONResponse(dict(error=str(e), message=str(e), **e.details), status_code=e.status)
        except notes.APIError as e:
            res = JSONResponse(dict(error=str(e), message=str(e)), status_code=e.status)
        except (ValueError, IndexError, TypeError, KeyError, AttributeError, RecursionError):
            if os.environ.get("BOUNDLESS_DEBUG") == "1":
                raise
            res = JSONResponse({"error": "数据格式不正确"}, 400)
        res.headers.setdefault("Cache-Control", "no-store")
        res.headers.update(
            {
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "X-Frame-Options": "DENY",
                "Cross-Origin-Resource-Policy": "same-origin",
                "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' "
                + site.origin.replace("http", "ws", 1)
                + "; img-src 'self' blob: data: https:; media-src 'self' blob: https:; frame-src https:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
            }
        )
        return res

    app.add_middleware(BaseHTTPMiddleware, dispatch=protect)
    return app
