"""Run AstraNoema with disposable notes and a simulated AI provider on loopback."""

import argparse
import json
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

import httpx

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from lab.team_process import running


def sample(origin, guided, measure):
    def call(client, action, *, endpoint="team", **body):
        response = client.post("/api/" + endpoint, json={"action": action, **body})
        response.raise_for_status()
        return response.json()

    options = dict(base_url=origin, headers={"Origin": origin, "X-Boundless": "1"}, trust_env=False, timeout=45)
    with httpx.Client(**options) as owner, httpx.Client(**options) as member:
        call(owner, "setup", username="sample", name="林夏", password="boundless-sample")
        code = call(owner, "invite", kind="member")["code"]
        call(member, "join", username="chen", name="陈晨", password="boundless-sample", invite=code)
        script = "import {exampleWorkspace} from './public/seed.js';console.log(JSON.stringify(exampleWorkspace()))"
        doc = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script], cwd=root))
        if measure:
            from notebook_api import make_page
            while len(doc["pages"]) < 1000:
                extra = make_page("示例 " + str(len(doc["pages"])), "jot", markdown="仅用于本机测量。" * 60)
                doc["pages"][extra["id"]] = extra
        state = call(owner, "sync")
        delta = {key: doc[key] for key in ("pages", "dbs", "favorites")}
        delta["home"] = "library"
        call(owner, "commit", since=state["rev"], versions=state["versions"], access=state["access"], delta=delta)
        if guided:
            call(owner, "grant", page="jot", target=call(member, "me")["user"]["id"], role=4)
            defaults = {kind: {"model": "quill-plus"} for kind in ("chat", "writing", "agent")}
            defaults["audio"] = {"model": "quill-audio"}
            for client in [owner, member]:
                call(client, "provider", endpoint="ai", name="示例写作组", base="https://studio.example/v1",
                     secret="demo-writing", models=["quill", "quill-plus", "quill-audio", "gpt-6.3-astra"],
                     defaults=defaults)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=29665)
    parser.add_argument("--guided", action="store_true", help="Configure the fake provider and share one page")
    parser.add_argument("--measure", action="store_true", help="Load a thousand sample pages")
    parser.add_argument("--rust", default=os.environ.get("BOUNDLESS_TEAM_BIN"))
    args = parser.parse_args()

    def finish(*_):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, finish)
    signal.signal(signal.SIGINT, finish)
    with tempfile.TemporaryDirectory(prefix="astranoema-demo-") as tmp:
        with running(tmp, args.port, binary=args.rust, mock=True) as process:
            origin = f"http://127.0.0.1:{args.port}"
            sample(origin, args.guided, args.measure)
            print("AstraNoema QA ready at " + origin, flush=True)
            raise SystemExit(process.wait())


if __name__ == "__main__":
    main()
