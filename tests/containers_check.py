"""Validate both Team images with a private Compose project and an empty volume.

Build the two targets first. Only a new project/volume is created and removed.
No production workspace, host filesystem mount or provider credential is used.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import pty
import re
import secrets
import select
import socket
import subprocess
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def initialize(command, env, password):
    """Exercise the interactive, no-echo entrypoint using a separate terminal."""
    master, child = pty.openpty()
    proc = subprocess.Popen(command, env=env, stdin=child, stdout=child, stderr=child)
    os.close(child)
    pending = b""
    transcript = b""
    prompts = [("账号 ", "labowner"), ("显示名称 ", "Test Owner"),
               ("密码（至少 12 个字符） ", password), ("确认密码 ", password)]
    deadline = time.monotonic() + 80
    try:
        while time.monotonic() < deadline:
            if select.select([master], [], [], 0.4)[0]:
                try:
                    data = os.read(master, 4096)
                except OSError:
                    break
                if not data:
                    break
                transcript += data
                pending += data
                if prompts and prompts[0][0].encode() in pending:
                    _, value = prompts.pop(0)
                    os.write(master, (value + "\n").encode())
                    pending = b""
            elif proc.poll() is not None:
                break
        assert password.encode() not in transcript, "credential echoed to terminal"
        if proc.wait(timeout=5) or prompts:
            raise AssertionError(transcript.decode(errors="replace")[-650:])
    finally:
        os.close(master)
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def check(team, ai):
    assert all(re.fullmatch(r"[a-zA-Z0-9./_:-]+", img) for img in (team, ai))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    name = "bnt-test-" + secrets.token_hex(8)
    password = "Local-a1-" + secrets.token_hex(16)
    origin = f"http://127.0.0.1:{port}"
    env = {k: v for k, v in os.environ.items() if not k.startswith(("COMPOSE_", "BOUNDLESS_", "INK_"))}
    env["BOUNDLESS_TEAM_PORT"] = str(port)
    assert not subprocess.check_output(["docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=" + name], env=env)
    assert not subprocess.check_output(["docker", "volume", "ls", "-q", "--filter", "name=" + name], env=env)
    cookie = ""

    def request(path, action=None, status=200, **kwargs):
        nonlocal cookie
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=12)
        try:
            headers = {"Origin": origin, "X-Boundless": "1", "Cookie": cookie}
            if action:
                headers["Content-Type"] = "application/json"
                conn.request("POST", path, json.dumps({"action": action, **kwargs}), headers)
            else:
                conn.request("GET", path, headers=headers)
            res = conn.getresponse()
            assert res.status == status, (path, action, res.status)
            if res.getheader("set-cookie"):
                cookie = res.getheader("set-cookie").split(";")[0]
            return json.loads(res.read())
        finally:
            conn.close()

    with tempfile.TemporaryDirectory(prefix="boundless-container-") as tmp:
        override = Path(tmp) / "test.json"
        command = ["docker", "compose", "-p", name, "--env-file", os.devnull,
                   "-f", str(ROOT / "compose.team.yaml"), "-f", str(override)]
        def compose(*args, ok=True, timeout=90):
            res = subprocess.run([*command, *args], env=env, capture_output=True, timeout=timeout)
            assert (res.returncode == 0) == ok, (args, res.returncode, res.stderr.decode(errors="replace")[-440:])
            return res.stdout.decode()

        def switch(image, target):
            env["BOUNDLESS_TEAM_TARGET"] = target
            override.write_text(json.dumps({"services": {"team": {
                "image": image, "restart": "no",
                "healthcheck": {"interval": "2s", "timeout": "7s", "retries": 10, "start_period": "2s"},
            }}}))
            cfg = json.loads(compose("config", "--format", "json"))
            service = cfg["services"]["team"]
            assert service["image"] == image and service["pull_policy"] == "never"
            assert cfg["volumes"]["team-data"]["name"] == name + "_team-data"
            assert service["read_only"] and service["ports"][0]["host_ip"] == "127.0.0.1"
            assert service["volumes"][0]["type"] == "volume" and len(service["volumes"]) == 1

        def up():
            compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "65", "team")
            compose("exec", "-T", "team", "team-container", "health")
            assert compose("exec", "-T", "team", "id", "-u").strip() == "65532"
            mode = request("/mode.json")
            assert mode["team"] and mode["lab"] is False
            if cookie:
                assert mode["authenticated"] and mode["actor"]["kind"] == "owner"
            else:
                assert mode["ready"] and not mode["claim"]
            assert compose("port", "team", str(port)).strip() == f"127.0.0.1:{port}"

        switch(team, "team")
        try:
            compose("run", "--rm", "--no-deps", "-T", "team", "serve", ok=False)
            initialize(command + ["run", "--rm", "--no-deps", "team", "init"], env, password)
            compose("run", "--rm", "--no-deps", "-T", "team", "init", ok=False)
            up()
            compose("exec", "-T", "team", "sh", "-ec", "! command -v python && ! command -v python3")
            compose("run", "--rm", "--no-deps", "-T", "team", "serve", ok=False)
            request("/api/team", "login", username="labowner", password=password)
            state = request("/api/team", "sync")
            pid = state["doc"]["home"]
            page = state["doc"]["pages"][pid]
            page["title"] = "Isolated container continuity"
            request("/api/team", "commit", versions=state["versions"], since=state["rev"],
                    access=state["access"], delta={"pages": {pid: page}})
            rev = request("/api/team", "sync")["rev"]
            assert "未启用" in request("/api/ai", "settings", status=503)["error"]
            print("PASS bootstrap, owner login, native edit, volume exclusion and disabled AI", flush=True)
            for target, image in (("team-ai", ai), ("team", team)):
                compose("stop", "team")
                switch(image, target)
                up()
                current = request("/api/team", "sync")
                assert current["user"]["id"] == state["user"]["id"]
                assert current["rev"] == rev and current["doc"]["pages"][pid]["title"] == page["title"]
                if target == "team-ai":
                    assert request("/api/ai", "settings")["providers"] == []
                else:
                    request("/api/ai", "settings", status=503)
                print("PASS", target, "health, owner session, same revision and edited title", flush=True)
        finally:
            compose("down", "--volumes", "--timeout", "35")
        assert not subprocess.check_output(["docker", "volume", "ls", "-q", "--filter", "name=" + name], env=env)
        print("PASS disposable Compose project and volume removed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--team", required=True)
    parser.add_argument("--ai", required=True)
    args = parser.parse_args()
    check(args.team, args.ai)
