"""Black-box HTTP & WebSocket client for Boundless Team contract parity testing.

Speaks ONLY the public wire protocol (no imports from team/* or rust/* internals),
so the exact same suite validates Python Team Edition and Rust Team Edition equally.
"""

from __future__ import annotations

import hashlib
import secrets
import time
from typing import Any, Self
from urllib.parse import urlsplit

import httpx


def uid(n: int = 12) -> str:
    return secrets.token_hex(n)[:n]


def make_block(btype: str = "text", html: str = "", **extra: Any) -> dict[str, Any]:
    return {"id": uid(12), "type": btype, "html": html, **extra}


def make_page(
    title: str = "Untitled", parent: str | None = None, text: str = "", **extra: Any
) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    return {
        "id": uid(12),
        "parent": parent,
        "title": title,
        "created": now_ms,
        "updated": now_ms,
        "icon": "",
        "blocks": [make_block("text", text)],
        "props": {},
        **extra,
    }


class TeamClient:
    """Isolated browser-like client with its own cookie jar and CSRF/Origin headers."""

    def __init__(self, base_url: str, *, origin: str | None = None, timeout: float = 30.0):
        self.base_url = base_url.rstrip("/")
        parts = urlsplit(self.base_url)
        self.origin = origin or f"{parts.scheme}://{parts.netloc}"
        self.actor_id: str | None = None
        self.http = httpx.Client(
            base_url=self.base_url,
            timeout=timeout,
            trust_env=False,
            follow_redirects=False,
        )

    def close(self) -> None:
        self.http.close()

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def clone_anonymous(self) -> TeamClient:
        return TeamClient(self.base_url, origin=self.origin)

    def _headers(
        self,
        *,
        origin: str | None = ...,
        x_boundless: bool = True,
        actor: str | None = ...,
        bearer: str | None = None,
        extra: dict[str, str] | None = None,
    ) -> dict[str, str]:
        h: dict[str, str] = {}
        if origin is ...:
            if not bearer:
                h["Origin"] = self.origin
        elif origin is not None:
            h["Origin"] = origin
        if x_boundless:
            h["X-Boundless"] = "1"
        if actor is ...:
            if self.actor_id and not bearer:
                h["X-Actor"] = self.actor_id
        elif actor is not None:
            h["X-Actor"] = actor
        if bearer:
            h["Authorization"] = f"Bearer {bearer}"
        if extra:
            h.update(extra)
        return h

    def mode(self, prefix: str = "", *, page: str | None = None) -> httpx.Response:
        params = {"page": page} if page else None
        return self.http.get(f"{prefix}/mode.json", params=params)

    def team(
        self,
        action: str,
        *,
        prefix: str = "",
        expected: int | tuple[int, ...] | None = 200,
        origin: str | None = ...,
        x_boundless: bool = True,
        actor: str | None = ...,
        **payload: Any,
    ) -> tuple[int, dict[str, Any]]:
        body = {"action": action, **payload}
        res = self.http.post(
            f"{prefix}/api/team",
            json=body,
            headers=self._headers(origin=origin, x_boundless=x_boundless, actor=actor),
        )
        data = (
            res.json()
            if res.headers.get("content-type", "").startswith("application/json")
            else {"raw": res.text}
        )
        if expected is not None:
            ok = (res.status_code == expected) if isinstance(expected, int) else (res.status_code in expected)
            if not ok:
                raise AssertionError(
                    f"POST {prefix}/api/team action={action} expected {expected}, got {res.status_code}: {data}"
                )
        return res.status_code, data

    def ai(
        self,
        action: str,
        *,
        prefix: str = "",
        expected: int | tuple[int, ...] | None = 200,
        bearer: str | None = None,
        **payload: Any,
    ) -> tuple[int, dict[str, Any]]:
        body = {"action": action, **payload}
        res = self.http.post(
            f"{prefix}/api/ai",
            json=body,
            headers=self._headers(bearer=bearer),
        )
        data = (
            res.json()
            if res.headers.get("content-type", "").startswith("application/json")
            else {"raw": res.text}
        )
        if expected is not None:
            ok = (res.status_code == expected) if isinstance(expected, int) else (res.status_code in expected)
            if not ok:
                raise AssertionError(
                    f"POST {prefix}/api/ai action={action} expected {expected}, got {res.status_code}: {data}"
                )
        return res.status_code, data

    def sync(
        self, *, prefix: str = "", since: int = 0, access: int = 0, expected: int = 200
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        if since:
            payload["since"] = since
            payload["access"] = access
        _, data = self.team("sync", prefix=prefix, expected=expected, **payload)
        if expected == 200 and data.get("full") and not prefix and "user" in data:
            self.actor_id = data["user"]["id"]
        return data

    def commit(
        self,
        state: dict[str, Any],
        pages: dict[str, Any] | None = None,
        dbs: dict[str, Any] | None = None,
        *,
        prefix: str = "",
        expected: int = 200,
        request_id: str | None = None,
        label: str = "parity-edit",
        extra: dict[str, Any] | None = None,
    ) -> tuple[int, dict[str, Any]]:
        delta: dict[str, Any] = {}
        versions: dict[str, dict[str, int]] = {"pages": {}, "dbs": {}}
        if pages:
            delta["pages"] = pages
            for pid in pages:
                v = state.get("versions", {}).get("pages", {}).get(pid)
                if v:
                    versions["pages"][pid] = v
        if dbs:
            delta["dbs"] = dbs
            for did in dbs:
                v = state.get("versions", {}).get("dbs", {}).get(did)
                if v:
                    versions["dbs"][did] = v
        payload: dict[str, Any] = {
            "since": state.get("rev", 0),
            "access": state.get("access", 0),
            "versions": versions,
            "delta": delta,
            "request": request_id or uid(16),
            "label": label,
        }
        if extra:
            payload.update(extra)
        return self.team("commit", prefix=prefix, expected=expected, **payload)

    def upload_direct(
        self, content: bytes, mime: str = "application/octet-stream", prefix: str = ""
    ) -> tuple[int, dict[str, Any]]:
        h = self._headers(extra={"Content-Type": mime, "Content-Length": str(len(content))})
        res = self.http.post(f"{prefix}/api/assets", content=content, headers=h)
        return res.status_code, res.json() if res.headers.get("content-type", "").startswith(
            "application/json"
        ) else {"raw": res.text}

    def upload_chunked(
        self, content: bytes, part_bytes: int, mime: str = "application/octet-stream", prefix: str = ""
    ) -> dict[str, Any]:
        # Match web/storage.ts SHA-256 of concatenated chunk SHA-256 hashes
        hashes = bytearray()
        for start in range(0, len(content), part_bytes):
            hashes.extend(hashlib.sha256(content[start : start + part_bytes]).digest())
        key = hashlib.sha256(hashes).hexdigest()
        res0 = self.http.get(f"{prefix}/api/uploads/{key}", headers=self._headers())
        assert res0.status_code == 200, (res0.status_code, res0.text)
        info = res0.json()
        if "id" in info:
            return info
        offset = int(info.get("offset", 0))
        while offset < len(content):
            chunk = content[offset : offset + part_bytes]
            end = offset + len(chunk) - 1
            h = self._headers(
                extra={
                    "Content-Type": mime,
                    "Content-Range": f"bytes {offset}-{end}/{len(content)}",
                }
            )
            res = self.http.put(f"{prefix}/api/uploads/{key}", content=chunk, headers=h)
            assert res.status_code == 200, (res.status_code, res.text)
            info = res.json()
            if "id" in info:
                return info
            offset = int(info["offset"])
        raise AssertionError("Chunked upload finished without returning asset id")

    def download_asset(
        self, asset_id: str, *, byte_range: str | None = None, prefix: str = ""
    ) -> httpx.Response:
        h: dict[str, str] = {}
        if byte_range:
            h["Range"] = byte_range
        return self.http.get(f"{prefix}/api/assets/{asset_id}", headers=h)

    def cookie_header(self) -> str:
        return "; ".join(f"{k}={v}" for k, v in self.http.cookies.items())

    def ws_url(self, prefix: str = "") -> str:
        ws_base = self.base_url.replace("https://", "wss://", 1).replace("http://", "ws://", 1)
        return f"{ws_base}{prefix}/live"
