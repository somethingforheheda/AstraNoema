"""A local account created during rollback should keep its workspace list after another upgrade."""

from __future__ import annotations

import argparse
import json
import secrets
import sys
import tempfile
from contextlib import ExitStack
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent))
from site_upgrade import CURRENT, check, create, join, port_number, request, running


def scenario(legacy, legacy_bin, current_bin, folder):
    port = port_number()
    origin = f"http://127.0.0.1:{port}"
    admin_pw, member_pw = secrets.token_urlsafe(18), secrets.token_urlsafe(18)
    with ExitStack() as stack:

        def client():
            return stack.enter_context(
                httpx.Client(
                    base_url=origin,
                    timeout=20,
                    trust_env=False,
                    headers={"Origin": origin, "X-Boundless": "1"},
                )
            )

        def signin(where, username, password):
            user = client()
            request(user, "login", where, username=username, password=password)
            return user

        def entries(user, where):
            info = request(user, "me", where)
            check(info["user"]["id"] == member_id, "unexpected local account")
            return {item["url"].rstrip("/") for item in info["workspaces"]}

        with running(legacy, legacy_bin, folder, port):
            request(client(), "setup", username="admin", password=admin_pw)
        with running(CURRENT, current_bin, folder, port):
            admin = signin("", "admin", admin_pw)
            shared = create(admin, "Team after upgrade")
        with running(legacy, legacy_bin, folder, port):
            admin = signin("", "admin", admin_pw)
            local = client()
            member_id = join(admin, local, "local.member", member_pw, shared)
            private = create(local, "Member home", shared)
            other = signin(private, "local.member", member_pw)
            urls = {shared, private}
            check(entries(local, shared) == entries(other, private) == urls, "rollback setup mismatch")
        with running(CURRENT, current_bin, folder, port):
            shared_login = signin(shared, "local.member", member_pw)
            private_login = signin(private, "local.member", member_pw)
            seen_from_shared = entries(shared_login, shared)
            seen_from_private = entries(private_login, private)
            print(
                json.dumps(
                    {
                        "legacy": "native" if legacy_bin else "python",
                        "current": "native" if current_bin else "python",
                        "rollbackCounts": [2, 2],
                        "afterCounts": [len(seen_from_shared), len(seen_from_private)],
                    }
                ),
                flush=True,
            )
            check(seen_from_shared == seen_from_private == urls, "workspace list changed after re-upgrade")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--legacy-root", type=Path, required=True)
    parser.add_argument("--legacy-bin", type=Path)
    parser.add_argument("--current-bin", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="boundless-membership-") as tmp:
        scenario(
            args.legacy_root.resolve(),
            args.legacy_bin.resolve() if args.legacy_bin else None,
            args.current_bin.resolve() if args.current_bin else None,
            Path(tmp).resolve(),
        )
