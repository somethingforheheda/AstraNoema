"""Run disposable HTTP upgrade, restart, rollback and re-upgrade acceptance.

Use the project Python environment. --legacy-root must be a separate pre-registry
source checkout. Pass a built team executable for either side to test native
deployments. The command always creates its own data directory on loopback.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import secrets
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack, closing, contextmanager
from pathlib import Path

import httpx

CURRENT = Path(__file__).resolve().parents[2]
FREE = {"storageBytes": 0, "fileBytes": 0, "workspaceLimit": 0}
CAP = {"storageBytes": 500 << 20, "fileBytes": 100 << 20, "workspaceLimit": 3}


def check(ok, label):
    if not ok:
        raise AssertionError(label)


def port_number():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@contextmanager
def running(root, native, directory, port):
    data = directory / "team"
    cmd = [str(native), "--root", str(root), "--lab"] if native else [sys.executable, "-B", "-m", "team"]
    env = {
        "HOME": str(directory),
        "TMPDIR": str(directory),
        "PATH": os.defpath,
        "PYTHONNOUSERSITE": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    proc = subprocess.Popen(
        [*cmd, "--data", str(data), "--port", str(port)],
        cwd=root,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.monotonic() + 20
        while True:
            if proc.poll() is not None:
                raise RuntimeError(f"team failed to start ({proc.returncode})")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                    break
            except OSError:
                if time.monotonic() > deadline:
                    raise TimeoutError("team did not become ready") from None
                time.sleep(0.04)
        yield
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
                raise RuntimeError("team did not shut down cleanly") from None


def request(client, op, where="", *, site=False, actor="", **body):
    path = "/api/site" if site else where + "/api/team"
    reply = client.post(path, json={"action": op, **body}, headers={"X-Actor": actor} if actor else {})
    check(reply.status_code == 200, f"{op} returned HTTP {reply.status_code}")
    return reply.json()


def mode(client, where=""):
    reply = client.get(where + "/mode.json")
    check(reply.status_code == 200, "mode unavailable")
    return reply.json()


def create(client, name, where=""):
    return request(client, "workspace-create", where, name=name)["url"].rstrip("/")


def join(owner, client, username, password, where="", ticket=None):
    invitation = ticket or request(owner, "invite", where, kind="member", role=2)["code"]
    request(client, "join", where, username=username, password=password, invite=invitation)
    return request(client, "me", where)["user"]["id"]


def publish(client, where, title):
    history = request(client, "sync", where)
    pid = history["doc"]["home"]
    page = history["doc"]["pages"][pid]
    blob = ("Generated attachment " + title + "\n").encode() * 23
    reply = client.post(
        where + "/api/assets", content=blob, headers={"Content-Type": "application/octet-stream"}
    )
    check(reply.status_code == 200, f"upload returned {reply.status_code}")
    key = reply.json()["id"]
    check(hashlib.sha256(blob).hexdigest() == key, "uploaded file hash changed")
    page["title"] = title
    page["blocks"].append(
        {
            "id": secrets.token_hex(12),
            "type": "file",
            "depth": 0,
            "html": "",
            "media": {"asset": key, "mime": "application/octet-stream", "name": "sample.bin"},
        }
    )
    request(
        client,
        "commit",
        where,
        versions=history["versions"],
        access=history["access"],
        since=history["rev"],
        delta={"pages": {pid: page}},
    )
    return pid, key, blob


def read_page(client, where, title, items, role):
    s = request(client, "sync", where)
    pid = items[0][0]
    page = s["doc"]["pages"].get(pid, {})
    check(page.get("title") == title, "page title changed: " + title)
    check(s["roles"][pid] == role, "role changed: " + title)
    ids = {b.get("media", {}).get("asset") for b in page["blocks"]}
    for _, key, blob in items:
        check(key in ids, "attachment reference missing: " + title)
        res = client.get(where + "/api/assets/" + key)
        check(res.status_code == 200 and res.content == blob, "attachment bytes changed: " + title)
        part = client.get(where + "/api/assets/" + key, headers={"Range": "bytes=2-10"})
        check(part.status_code == 206 and part.content == blob[2:11], "partial attachment changed: " + title)


def account(client, where, subject, kind, spaces):
    profile = request(client, "me", where)
    check(
        profile["user"]["id"] == subject and profile["user"]["kind"] == kind, "identity or local role changed"
    )
    check(
        {space["url"].rstrip("/") for space in profile["workspaces"]} == set(spaces),
        "workspace switcher changed for " + kind + " (" + str(len(profile["workspaces"])) + " entries)",
    )


def check_sqlite(data, expect_registry):
    databases = [data / "team.sqlite3", *sorted((data / "workspaces").glob("*/team.sqlite3"))]
    for path in databases:
        for db_file in (path, path.parent / "files/notebook.sqlite3"):
            with closing(sqlite3.connect(db_file.as_uri() + "?mode=ro", uri=True)) as db:
                check(db.execute("PRAGMA quick_check").fetchone()[0] == "ok", "database quick check failed")
                check(db.execute("PRAGMA foreign_key_check").fetchone() is None, "foreign keys changed")
                registry = db.execute(
                    "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='site_accounts'"
                ).fetchone()[0]
                check(
                    bool(registry) == (expect_registry and db_file == data / "team.sqlite3"),
                    "unexpected registry scope",
                )
    return len(databases)


def scenario(legacy, legacy_bin, current_bin, folder):
    port = port_number()
    origin = f"http://127.0.0.1:{port}"
    data = folder / "team"
    roles = ("admin", "member", "local", "resident", "fresh", "later")
    passwords = {user: secrets.token_urlsafe(18) for user in roles}
    names = {
        "admin": "team.owner",
        "member": "same.name",
        "local": "same.name",
        "resident": "independent",
        "fresh": "independent",
        "later": "later.user",
    }
    with ExitStack() as stack:

        def browser():
            return stack.enter_context(
                httpx.Client(
                    base_url=origin,
                    timeout=20,
                    follow_redirects=False,
                    trust_env=False,
                    headers={"Origin": origin, "X-Boundless": "1"},
                )
            )

        def login(role, where=""):
            client = browser()
            request(client, "login", where, username=names[role], password=passwords[role])
            return client

        print("Creating legacy data", flush=True)
        with running(legacy, legacy_bin, folder, port):
            owner, member, local, resident = [browser() for _ in range(4)]
            request(owner, "setup", username=names["admin"], password=passwords["admin"])
            check("registration" not in mode(owner), "legacy build already has a registry")
            owner_id = request(owner, "me")["user"]["id"]
            member_id = join(owner, member, names["member"], passwords["member"])
            shared = create(owner, "Shared")
            personal = create(member, "Member owned")
            local_id = join(owner, local, names["local"], passwords["local"], shared)
            resident_id = join(owner, resident, names["resident"], passwords["resident"], shared)
            check(len({owner_id, member_id, local_id, resident_id}) == 4, "legacy identities not distinct")
            archive = create(resident, "Local archive", shared)
            archive_client = login("resident", archive)
            root_files = [publish(owner, "", "Legacy root")]
            shared_files = [publish(owner, shared, "Legacy shared")]
            personal_files = [publish(member, personal, "Legacy member")]
            archive_files = [publish(archive_client, archive, "Legacy archive")]
            request(owner, "grant", page=root_files[0][0], target=member_id, role=4)
            for who, level in ((local_id, 1), (resident_id, 2)):
                request(owner, "grant", shared, page=shared_files[0][0], target=who, role=level)
            pending = request(owner, "invite", kind="member", role=2)["code"]

            def legacy_checks(people, title):
                admin, member, local, resident, arch = people
                account(admin, "", owner_id, "owner", ["", shared])
                account(admin, shared, owner_id, "owner", ["", shared])
                account(member, "", member_id, "member", ["", personal])
                account(member, personal, member_id, "owner", ["", personal])
                account(local, shared, local_id, "member", [shared])
                account(resident, shared, resident_id, "member", [shared, archive])
                account(arch, archive, resident_id, "owner", [shared, archive])
                read_page(admin, "", title, root_files, 5)
                read_page(member, "", title, root_files, 4)
                read_page(admin, shared, "Legacy shared", shared_files, 5)
                read_page(local, shared, "Legacy shared", shared_files, 1)
                read_page(resident, shared, "Legacy shared", shared_files, 2)
                read_page(member, personal, "Legacy member", personal_files, 5)
                read_page(arch, archive, "Legacy archive", archive_files, 5)

            def fresh_legacy():
                return (
                    login("admin"),
                    login("member"),
                    login("local", shared),
                    login("resident", shared),
                    login("resident", archive),
                )

            retained = (owner, member, local, resident, archive_client)
            legacy_checks(retained, "Legacy root")
        check(check_sqlite(data, False) == 4, "legacy workspace count")
        print("Legacy memberships and bytes verified", flush=True)

        def check_policy(admin, policy, extra=()):
            check(mode(admin)["registration"] == policy, "registration policy not retained")
            report = request(admin, "admin-overview", site=True, actor=owner_id)
            rows = {r["id"]: r for r in report["users"]}
            check(set(rows) == {owner_id, member_id, *extra}, "legacy directory mismatch")
            check(rows[owner_id]["quota"] == rows[member_id]["quota"] == FREE, "legacy quota changed")
            check(report["defaults"] == CAP, "unexpected registration defaults")
            check(
                rows[owner_id]["usedBytes"] == sum(len(b) for _, _, b in root_files + shared_files),
                "owner meter",
            )
            check(rows[member_id]["usedBytes"] == len(personal_files[0][2]), "member meter")
            return rows

        print("Applying upgrade", flush=True)
        with running(CURRENT, current_bin, folder, port):
            legacy_checks(retained, "Legacy root")
            current = fresh_legacy()
            legacy_checks(current, "Legacy root")
            admin = current[0]
            check_policy(admin, "invite")
            delayed = browser()
            delayed_id = join(admin, delayed, names["later"], passwords["later"], ticket=pending)
            check(request(delayed, "me")["user"]["kind"] == "member", "pending invite did not carry over")
            request(admin, "admin-settings", site=True, actor=owner_id, registration="open")
            root_files.append(publish(admin, "", "Upgraded root"))
            fresh = browser()
            challenge = request(fresh, "challenge", site=True)
            response = request(
                fresh,
                "register",
                site=True,
                username=names["fresh"],
                password=passwords["fresh"],
                challengeId=challenge["challengeId"],
                answer=str(sum(map(int, re.findall(r"[0-9]+", challenge["alternative"])))),
            )
            home = response["redirect"].rstrip("/")
            fresh_id = request(fresh, "me", home)["user"]["id"]
            check(fresh_id != resident_id, "local name matched a new global identity")
            account(fresh, home, fresh_id, "owner", [home])
            fresh_files = [publish(fresh, home, "New private")]
            legacy_checks(fresh_legacy(), "Upgraded root")
            rows = check_policy(admin, "open", [delayed_id, fresh_id])
            check(rows[fresh_id]["quota"] == CAP and rows[delayed_id]["quota"] == FREE, "quota assignment")
        check(check_sqlite(data, True) == 5, "first upgrade workspace count")

        def check_new(title):
            people = fresh_legacy()
            legacy_checks(people, title)
            check_policy(people[0], "open", [delayed_id, fresh_id])
            current = login("fresh")
            check(mode(current)["siteHome"] == home + "/", "new home changed")
            account(current, home, fresh_id, "owner", [home])
            read_page(current, home, "New private", fresh_files, 5)
            check(request(login("later"), "me")["user"]["id"] == delayed_id, "delayed join identity changed")

        print("Restarting upgraded service", flush=True)
        with running(CURRENT, current_bin, folder, port):
            check_new("Upgraded root")
        check(check_sqlite(data, True) == 5, "repeated upgrade changed workspace count")
        print("Running previous release with the upgraded database", flush=True)
        with running(legacy, legacy_bin, folder, port):
            people = fresh_legacy()
            legacy_checks(people, "Upgraded root")
            root_files.append(publish(people[0], "", "Rollback edit"))
            legacy_checks(people, "Rollback edit")
        check(check_sqlite(data, True) == 5, "rollback changed workspace count")
        print("Reapplying current release", flush=True)
        with running(CURRENT, current_bin, folder, port):
            check_new("Rollback edit")
        check(check_sqlite(data, True) == 5, "final workspace count")
        print(
            json.dumps(
                {
                    "legacy": "native" if legacy_bin else "python",
                    "current": "native" if current_bin else "python",
                    "workspaces": 5,
                    "distinctAccounts": 6,
                    "oldAndNewFiles": 7,
                    "checkedDatabases": 10,
                    "status": "passed",
                }
            ),
            flush=True,
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--legacy-root", type=Path, required=True)
    parser.add_argument("--legacy-bin", type=Path)
    parser.add_argument("--current-bin", type=Path)
    args = parser.parse_args()
    old = args.legacy_root.resolve()
    check(old != CURRENT and (old / "team/__main__.py").is_file(), "provide a separate legacy checkout")
    with tempfile.TemporaryDirectory(prefix="boundless-upgrade-") as tmp:
        scenario(
            old,
            args.legacy_bin.resolve() if args.legacy_bin else None,
            args.current_bin.resolve() if args.current_bin else None,
            Path(tmp).resolve(),
        )


if __name__ == "__main__":
    main()
