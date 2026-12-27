"""Scoped file grants and resumable uploads. Blobs use the existing content store."""

import re
import threading

from anyio import CancelScope
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse, Response, StreamingResponse

from server import MAX_FILE, PART, Store

from . import storage_quota
from .access import Scope
from .core import digest, need, now
from .workspace import can_download


class Uploads(Store):
    def partial_info(self, key):
        found = super().partial_info(key)
        if found.get("id") and not self.allowed(found["id"]):
            path = self.parts / (key + ".part")
            return {"offset": path.stat().st_size if path.is_file() else 0}
        return found


def uploader(site, user, connection=None):
    store = Uploads.__new__(Uploads)
    store.__dict__.update(site.store.__dict__)
    store.parts = site.store.parts / (
        digest(user + "|" + connection) if connection else user
    )
    need(not store.parts.is_symlink(), "上传目录无效", 400)

    def allowed(asset):
        from .access import account

        with site.db() as db:
            recent = db.execute(
                "SELECT stamp FROM media WHERE user=? AND asset=?", (user, asset)
            ).fetchone()
            if not recent:
                return False
            if connection:
                from dataclasses import replace
                from .connections import pat_policy
                from .tool_policy import Projection, asset_allowed

                actor = replace(account(db, user), sid=connection)
                return asset_allowed(Projection(Scope(db, actor), pat_policy(db, actor)), asset)
            if recent[0] > now() - 86400000:
                return True
            actor = account(db, user)
            return not actor.public and can_download(Scope(db, actor), asset)

    store.allowed = allowed
    return store


ASSET_ID_RE = re.compile(r"[a-f0-9]{64}")
RANGE_RE = re.compile(r"bytes=([0-9]*)-([0-9]*)", re.IGNORECASE | re.ASCII)
U64_MAX = (1 << 64) - 1
ASSET_CACHE_CONTROL = "private, no-cache, must-revalidate"
ASSET_CACHE_VARY = "Cookie, X-Boundless-Asset-Cache"


def _header_values(headers, name):
    if hasattr(headers, "getlist"):
        return headers.getlist(name)
    value = headers.get(name)
    return [] if value is None else [value]


def _cache_eligible(s):
    return (
        not s.u.public
        and not s.u.share
        and s.link is None
        and not s.u.sid.startswith("api:")
        and s.u.kind in ("owner", "admin", "member")
    )


def _asset_cache_opt_in(headers):
    values = [v.strip() for v in _header_values(headers, "x-boundless-asset-cache")]
    return bool(values) and all(v == "1" for v in values)


def _cache_headers(site, s, etag, opt_in):
    headers = {}
    if etag:
        headers["ETag"] = etag
    if opt_in:
        headers["Cache-Control"] = ASSET_CACHE_CONTROL
        headers["Vary"] = ASSET_CACHE_VARY
        headers["X-Boundless-Cache-Scope"] = digest(
            f"bn-asset-v1\n{site.workspace_id or ''}\n{s.u.id}"
        )
        headers["X-Boundless-Access"] = str(s.access)
    else:
        headers["Cache-Control"] = "no-store"
    return headers


def _if_none_match(values, etag):
    if not values or not etag:
        return False
    for raw in values:
        i, n = 0, len(raw)
        while i < n:
            while i < n and raw[i] in " \t,":
                i += 1
            if i >= n:
                break
            if raw[i] == "*":
                i += 1
                while i < n and raw[i] in " \t":
                    i += 1
                if i == n or raw[i] == ",":
                    return True
                while i < n and raw[i] != ",":
                    i += 1
                continue
            if raw.startswith("W/", i):
                i += 2
            if i >= n or raw[i] != '"':
                while i < n and raw[i] != ",":
                    i += 1
                continue
            end = raw.find('"', i + 1)
            if end < 0:
                break
            opaque = raw[i : end + 1]
            i = end + 1
            while i < n and raw[i] in " \t":
                i += 1
            if i == n or raw[i] == ",":
                if opaque == etag:
                    return True
            else:
                while i < n and raw[i] != ",":
                    i += 1
    return False


def _if_range_matches(values, etag):
    if not values:
        return True
    if len(values) != 1 or not etag:
        return False
    return values[0].strip() == etag


def _parse_range(raw, size):
    m = RANGE_RE.fullmatch(raw.strip())
    if not m or not any(m.groups()):
        return None
    first, last = m.groups()
    if len(first) > 64 or len(last) > 64:
        return None
    if first:
        start = int(first)
        if start > U64_MAX or start >= size:
            return None
        if last:
            end = int(last)
            if end > U64_MAX or end < start:
                return None
            end = min(size - 1, end)
        else:
            end = size - 1
    else:
        suffix = int(last)
        if suffix <= 0 or suffix > U64_MAX:
            return None
        start = max(0, size - suffix)
        end = size - 1
    return (start, end) if 0 <= start <= end < size else None


class _AssetStream(StreamingResponse):
    """Close the store's range iterator even if the peer leaves between sends."""

    def __init__(self, segments, *, headers, status_code):
        self._segments = iter(segments)
        self._lock = threading.Lock()
        super().__init__(self._chunks(), headers=headers, status_code=status_code)

    def _chunks(self):
        while True:
            # Starlette advances the generator on a worker thread. A cancelled
            # task may race that thread, so never close during a read.
            with self._lock:
                chunk = next(self._segments, None)
            if chunk is None:
                break
            yield chunk

    def _close(self):
        with self._lock:
            close = getattr(self._segments, "close", None)
            if close is not None:
                close()
            self._segments = iter(())

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            with CancelScope(shield=True):
                await run_in_threadpool(self._close)


def download(site, s, key, request):
    need(can_download(s, key), "附件不存在或没有访问权限", 404)
    try:
        entry = site.store.asset(key)
    except OSError:
        entry = None
    need(entry and entry[1] > 0, "附件不存在", 404)
    mime, size = entry
    eligible = _cache_eligible(s)
    etag = f'"bn-{key}"' if eligible and ASSET_ID_RE.fullmatch(key) else None
    opt_in = bool(etag) and _asset_cache_opt_in(request.headers)
    cache_headers = _cache_headers(site, s, etag, opt_in)
    if (
        etag
        and request.method in ("GET", "HEAD")
        and _if_none_match(_header_values(request.headers, "if-none-match"), etag)
    ):
        return Response(status_code=304, headers=cache_headers)
    start, end = 0, size - 1
    status = 200
    headers = {"Accept-Ranges": "bytes", "Content-Type": mime, **cache_headers}
    if mime == "application/octet-stream":
        headers["Content-Disposition"] = "attachment"
    ranges = _header_values(request.headers, "range")
    if ranges and _if_range_matches(_header_values(request.headers, "if-range"), etag):
        parsed = _parse_range(ranges[0], size) if len(ranges) == 1 else None
        if parsed is None:
            return Response(
                status_code=416,
                headers={
                    "Content-Range": f"bytes */{size}",
                    "Cache-Control": "no-store",
                },
            )
        start, end = parsed
        status = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    headers["Content-Length"] = str(end - start + 1)
    if request.method == "HEAD":
        return Response(headers=headers, status_code=status)
    return _AssetStream(
        site.store.segments(key, start, end), headers=headers, status_code=status
    )


def _checked(db, request, actor, who):
    user = who(db, request)
    need(user.id == actor.id and user.share == actor.share and Scope(db, user).can_upload())
    if user.sid.startswith("api:"):
        from .connections import pat_policy

        need(user.sid.startswith("api:1:") and "upload" in pat_policy(db, user)["rights"])
    return user


def reserve_upload(site, request, actor, who, size):
    # Charge anonymous network traffic independently of storage and deduplication.
    with site.db(True) as db:
        user = _checked(db, request, actor, who)
        stamp = now()
        db.execute("DELETE FROM public_usage WHERE stamp<=?", (stamp - 86400000,))
        used = db.execute(
            "SELECT COALESCE(SUM(size),0) FROM public_usage WHERE link=?", (user.share,)
        ).fetchone()[0]
        need(used + size <= 512 << 20, "此公开链接近 24 小时的附件容量已用完", 429)
        db.execute("INSERT INTO public_usage VALUES(?,?,?)", (user.share, size, stamp))


async def upload(request, site, actor, who, part):
    with site.db() as db:
        s = Scope(db, actor)
        need(s.can_upload())
        if actor.sid.startswith("api:"):
            need(actor.sid.startswith("api:1:"))
    store = uploader(
        site, actor.id, actor.sid if actor.sid.startswith("api:") else None
    )

    def validate():
        # A session or grant can expire while waiting for the owner lock.
        with site.db() as db:
            _checked(db, request, actor, who)

    if part:
        need(re.fullmatch("[a-f0-9]{64}", part))
        if request.method in ("GET", "HEAD"):
            return JSONResponse(await run_in_threadpool(store.partial_info, part))
        if request.method == "DELETE":
            async with site.uploads:
                return JSONResponse(await run_in_threadpool(storage_quota.cancel, site, store, part, validate))
        m = re.fullmatch(
            r"bytes (\d+)-(\d+)/(\d+)", request.headers.get("Content-Range", "")
        )
        need(m and request.method == "PUT", "上传范围无效", 400)
        start, end, total = map(int, m.groups())
        size = end + 1 - start
        need(
            0 < size <= PART
            and total >= end + 1
            and start % PART == 0
            and size == min(PART, total - start),
            "分片范围无效",
            400,
        )
    else:
        total = size = int(request.headers.get("Content-Length", "0"))
        need(request.method == "POST" and size > 0, "缺少文件长度", 400)
    need(not MAX_FILE or total <= MAX_FILE, "文件大小超过部署设定", 413)
    if actor.public:
        need(total <= 128 << 20, "匿名上传单文件最多 128 MB", 413)
        with site.db() as db:
            sent = db.execute(
                "SELECT COALESCE(SUM(size),0) FROM public_usage WHERE link=? AND stamp>?",
                (actor.share, now() - 86400000),
            ).fetchone()[0]
            need(sent + size <= 512 << 20, "此公开链接近 24 小时的附件容量已用完", 429)
    mime = request.headers.get("Content-Type", "").split(";")[0]
    need(size <= PART, "请使用分片上传", 413)
    data = bytearray()
    async for chunk in request.stream():
        need(len(data) + len(chunk) <= size, "数据长度超出范围", 400)
        data.extend(chunk)
    need(len(data) == size, "数据不完整", 400)
    async with site.uploads:
        if actor.public:
            await run_in_threadpool(reserve_upload, site, request, actor, who, size)
        if part:
            result = await run_in_threadpool(
                storage_quota.partial, site, store, part, start, total, data, mime, validate
            )
        else:
            result = {"id": await run_in_threadpool(storage_quota.single, site, store, data, mime, validate)}
        if asset := result.get("id"):
            with site.db(True) as db:
                user = _checked(db, request, actor, who)
                if user.sid.startswith("api:"):
                    from .connections import pat_policy
                    from .tool_policy import note_upload

                    policy = pat_policy(db, user)
                    need("upload" in policy["rights"])
                    note_upload(Scope(db, user), policy, asset)
                db.execute(
                    "INSERT OR REPLACE INTO media VALUES(?,?,?)",
                    (asset, user.id, now()),
                )
    return JSONResponse(result)
