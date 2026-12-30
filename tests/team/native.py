"""Native loopback transport for isolated HTTP and WebSocket contracts."""
from __future__ import annotations

import contextlib
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
from types import SimpleNamespace

from lab.team_process import fixture_site as Site  # noqa: F401
from team.workspaces import WorkspaceManager
from starlette.websockets import WebSocketDisconnect
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect

ROOT = Path(__file__).resolve().parents[2]
EXE = Path(os.environ.get("BOUNDLESS_TEAM_BIN", ROOT / "rust/target/release/boundless-team")).resolve()
SERVERS = {}
CLIENTS = []
TEST_OUTPUTS = contextlib.ExitStack()
ORIGIN = "http://testserver"


def listen_port():
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        return server.getsockname()[1]


def app_for(site):
    # Only test metadata. HTTP, WS, setup and schema upgrades always run in Rust.
    if not hasattr(site, "mock"):
        from lab.fake_provider import Fake
        site.mock = Fake()
    site.limits = None
    WorkspaceManager(site, lambda _: None)
    return SimpleNamespace(state=SimpleNamespace(site=site))


def start(app):
    root = app.state.site.root
    if root not in SERVERS:
        port = listen_port()
        env = os.environ.copy()
        mode = env.get("BOUNDLESS_TEST_AI", "fixture")
        extra = [] if mode == "0" else ["--ai-python", sys.executable]
        if mode == "fixture":
            import worker_fixture
            marker = Path(TEST_OUTPUTS.enter_context(tempfile.TemporaryDirectory())) / "launch"
            env["ASTRANOEMA_TEST_LAUNCH"] = str(marker)
            extra.extend(["--worker-launcher", worker_fixture.__file__])
        if mode == "1":
            directory = Path(TEST_OUTPUTS.enter_context(tempfile.TemporaryDirectory(prefix="mock-requests-")))
            env["BOUNDLESS_TEST_PROVIDER_DIR"] = str(directory)
            app.state.site.test_stream_checkpoint = directory / "stream-checkpoint"
            app.state.site.test_model_requests = lambda: [
                p.read_bytes() for p in sorted(directory.iterdir()) if p.is_file()
            ]
        proc = subprocess.Popen(
            [
                str(EXE),
                "--root",
                str(ROOT),
                "--lab",
                "--port",
                str(port),
                "--origin",
                ORIGIN,
                "--data",
                str(root),
                *extra,
            ],
            cwd=ROOT,
            env=env,
            stdout=subprocess.DEVNULL,
        )
        SERVERS[root] = (port, proc)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                raise RuntimeError("Rust team process exited before startup")
            if mode == "fixture":
                if not marker.exists():
                    time.sleep(0.01)
                    continue
                worker_fixture.serve(app.state.site, marker, TEST_OUTPUTS)
                mode = "started"
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                time.sleep(0.015)
        else:
            raise RuntimeError("Rust team startup timeout")
    return SERVERS[root][0]


class Wire:
    def __init__(self, ws):
        self.ws = ws

    def send_json(self, value):
        self.ws.send(json.dumps(value, ensure_ascii=False))

    def receive_json(self):
        try:
            return json.loads(self.ws.recv(timeout=5))
        except ConnectionClosed as exc:
            raise WebSocketDisconnect(4403) from exc


class TestClient(httpx.Client):
    __test__ = False

    def __init__(self, app, base_url=ORIGIN, headers=None, **kwargs):
        assert base_url == ORIGIN
        self.port = start(app)
        super().__init__(
            base_url=f"http://127.0.0.1:{self.port}",
            headers={"Host": "testserver", **(headers or {})},
            follow_redirects=kwargs.get("follow_redirects", True),
            timeout=30,
            trust_env=False,
            event_hooks={"response": [self.check_service]},
        )
        CLIENTS.append(self)

    @staticmethod
    def check_service(response):
        assert response.headers.get("x-boundless-engine") == "rust"

    @contextlib.contextmanager
    def websocket_connect(self, url, headers=None, **kwargs):
        cookie = self.build_request("GET", url).headers.get("cookie", "")
        addr = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        try:
            with connect(
                "ws://testserver" + url,
                sock=addr,
                proxy=None,
                origin=(headers or {}).get("origin", ORIGIN),
                additional_headers={"Cookie": cookie},
                close_timeout=1,
            ) as ws:
                yield Wire(ws)
        except InvalidStatus as exc:
            raise WebSocketDisconnect(4403) from exc
        finally:
            addr.close()


def clean():
    for client in CLIENTS:
        client.close()
    CLIENTS.clear()
    for _, proc in SERVERS.values():
        proc.terminate()
        try:
            proc.wait(timeout=6)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
    SERVERS.clear()
    TEST_OUTPUTS.close()
