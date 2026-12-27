import asyncio
import inspect
import threading
from types import SimpleNamespace

import pytest
from starlette.requests import ClientDisconnect, Request

import server
from team import files
from team.core import Actor


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "outcome", ["send_error", "disconnect", "complete", "cancel_read"]
)
async def test_asset_stream_closes_on_return(tmp_path, monkeypatch, outcome):
    path = tmp_path / "asset"
    path.write_bytes(b"_abcdef_")
    monkeypatch.setattr(files, "can_download", lambda *_: True)
    monkeypatch.setattr(server, "CHUNK", 2)
    scope = {
        "type": "http",
        "method": "GET",
        "asgi": {"spec_version": "2.3" if outcome == "disconnect" else "2.4"},
        "headers": [(b"range", b"bytes=1-6"), (b"x-boundless-asset-cache", b"1")],
    }
    sent = asyncio.Event()
    body = bytearray()

    async def receive():
        await sent.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        if message["type"] == "http.response.start":
            assert message["status"] == 206
            return
        body.extend(message["body"])
        if outcome == "send_error":
            raise BrokenPipeError
        if outcome == "disconnect":
            sent.set()
            await asyncio.Event().wait()  # Hold the first write until ASGI cancels it.

    # Hold both objects past the response so garbage collection cannot mask a leak.
    with path.open("rb") as handle:
        store = server.Store.__new__(server.Store)
        source = SimpleNamespace(open=lambda mode: handle)
        store._entry = lambda _: ("video/webm", 8, source)

        def segments(*args):
            store.reader = server.Store.segments(store, *args)
            return store.reader

        store.segments = segments
        site = SimpleNamespace(store=store, workspace_id="")
        member = SimpleNamespace(u=Actor("a", "A", "member"), link=None, access=1)
        response = files.download(site, member, "a" * 64, Request(scope))
        async with asyncio.timeout(5):
            if outcome == "cancel_read":
                loop = asyncio.get_running_loop()
                reading, release = asyncio.Event(), threading.Event()
                read = handle.read

                def blocked_read(size):
                    loop.call_soon_threadsafe(reading.set)
                    assert release.wait(5)
                    return read(size)

                monkeypatch.setattr(handle, "read", blocked_read)
                task = asyncio.create_task(response(scope, receive, send))
                try:
                    await reading.wait()
                    task.cancel()
                    loop.call_soon(release.set)
                    with pytest.raises(asyncio.CancelledError):
                        await task
                finally:
                    release.set()
            elif outcome == "send_error":
                with pytest.raises(ClientDisconnect):
                    await response(scope, receive, send)
            else:
                await response(scope, receive, send)
        expected = {"complete": b"abcdef", "cancel_read": b""}
        assert body == expected.get(outcome, b"ab")
        assert handle.closed
        assert inspect.getgeneratorstate(store.reader) == inspect.GEN_CLOSED
