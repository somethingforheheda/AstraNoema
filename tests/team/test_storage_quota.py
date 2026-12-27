"""Identical ASGI/native HTTP cases on disposable workspaces and attachments."""
import base64
import hashlib
import os
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from conftest import add, post, public
from test_remote_mcp import Remote, pages

from server import PART
from team.storage_quota import _limits, file_limit, usage


def owner_id(site):
    with site.db() as db:
        return db.execute("SELECT id FROM users WHERE kind='owner'").fetchone()[0]


def quota(site, storage, single=0, owner=None):
    owner = owner or owner_id(site)
    with site.db(True) as db:
        db.execute("CREATE TABLE IF NOT EXISTS site_quotas(user_id TEXT PRIMARY KEY, "
                   "storage_bytes INTEGER,file_bytes INTEGER,workspace_limit INTEGER)")
        db.execute("INSERT OR REPLACE INTO site_quotas(user_id,storage_bytes,file_bytes,workspace_limit) "
                   "VALUES(?,?,?,3)", (owner, storage, single))


def totals(site, owner=None):
    owner = owner or owner_id(site)
    with site.db() as db:
        return usage(site, db, owner)


def parts(data, tail):
    fp = hashlib.sha256(hashlib.sha256(data).digest() + hashlib.sha256(tail).digest()).hexdigest()
    return "/api/uploads/" + fp


def put(c, url, piece, total, start=0):
    return c.put(url, content=piece, headers={
        "Content-Range": f"bytes {start}-{start + len(piece) - 1}/{total}",
        "Content-Type": "video/mp4",
    })


def test_old_owner_and_account_defaults():
    with sqlite3.connect(":memory:") as db:
        assert _limits(db, "original") == (0, 0)
        db.executescript("""
        CREATE TABLE site_accounts(user_id TEXT PRIMARY KEY,home_workspace TEXT);
        CREATE TABLE site_settings(id INTEGER PRIMARY KEY,storage_bytes INTEGER,file_bytes INTEGER);
        CREATE TABLE site_quotas(user_id TEXT PRIMARY KEY,storage_bytes INTEGER,file_bytes INTEGER);
        INSERT INTO site_accounts VALUES('original',''),('registered','first');
        """)
        assert _limits(db, "registered") == (500 << 20, 100 << 20)
        db.execute("INSERT INTO site_settings VALUES(1,12,8)")
        assert _limits(db, "original") == _limits(db, "legacy") == (0, 0)
        assert _limits(db, "registered") == (12, 8)
        db.execute("INSERT INTO site_quotas VALUES('registered',0,4)")
        assert _limits(db, "registered") == (0, 4)


def test_single_file_limits_dedupe_and_lowering_preserve_existing(server):
    _, c, site = server
    quota(site, 8, 5)
    assert file_limit(site) == 5
    url = "/api/assets"
    assert c.post(url, content=b"123456").status_code == 413
    a = c.post(url, content=b"12345").json()["id"]
    assert c.post(url, content=b"6789").status_code == 413
    assert c.post(url, content=b"678").status_code == 200
    assert c.post(url, content=b"12345").json()["id"] == a
    assert totals(site) == (8, 0)
    quota(site, 1, 1)
    assert file_limit(site) == 1
    assert c.post(url, content=b"x").status_code == 413
    assert c.get(url + "/" + a).content == b"12345"
    assert totals(site) == (8, 0)
    with site.store.connect() as db:
        assert db.execute("SELECT COUNT(*),SUM(size) FROM assets").fetchone() == (2, 8)


def test_quota_follows_owner_across_workspaces_and_public_uploads(server):
    app, c, site = server
    member = add(app, c, "another")
    member_id = post(member, "sync")["user"]["id"]
    other = post(member, "workspace-create", name="Another owner")["url"]
    ws = post(c, "workspace-create", name="Same owner")["url"]
    pid = post(c, "sync")["doc"]["home"]
    anon, path, _ = public(app, c, pid, uploads=True)
    quota(site, 6)
    quota(site, 3, owner=member_id)
    assert c.post(ws + "api/assets", content=b"abc").status_code == 200
    assert member.post("/api/assets", content=b"abc").status_code == 200
    assert anon.post(path + "/api/assets", content=b"x").status_code == 413
    assert member.post(other + "api/assets", content=b"xyz").status_code == 200
    assert totals(site) == (6, 0)
    assert totals(site, member_id) == (3, 0)
    post(c, "workspace-delete", path=ws.rstrip("/"), confirm="Same owner")
    assert anon.post(path + "/api/assets", content=b"123").status_code == 200
    assert totals(site) == (6, 0)
    assert totals(site, member_id) == (3, 0)


def test_chunk_total_retry_partial_reservation_cancel_and_completion(server):
    app, c, site = server
    peer = add(app, c, "peer")
    chunk, tail = b"a" * PART, b"end"
    total = PART + len(tail)
    url = parts(chunk, tail)
    quota(site, total, total - 1)
    assert put(c, url, chunk, total).status_code == 413
    assert totals(site) == (0, 0)
    quota(site, total, total)
    assert put(c, url, chunk, total).json() == {"offset": PART}
    assert put(c, url, chunk, total).status_code == 409
    assert totals(site) == (0, PART)
    assert c.post("/api/assets", content=b"abcd").status_code == 413
    assert peer.delete(url).status_code == 200
    assert c.get(url).json() == {"offset": PART}
    assert c.delete(url).json() == c.delete(url).json() == {"offset": 0}
    assert c.get(url).json() == {"offset": 0}
    assert totals(site) == (0, 0)
    assert put(c, url, chunk, total).status_code == 200
    result = put(c, url, tail, total, PART).json()
    assert result["id"] == hashlib.sha256(chunk + tail).hexdigest()
    assert put(c, url, tail, total, PART).json() == result
    assert c.delete(url).status_code == 200
    assert c.get(url).json() == result
    assert totals(site) == (total, 0)
    assert c.get("/api/assets/" + result["id"], headers={"Range": "bytes=-3"}).content == tail


def test_chunk_corruption_and_expiry_release_only_temporary_bytes(server):
    _, c, site = server
    chunk, tail = b"b" * PART, b"x"
    total = PART + 1
    url = parts(chunk, tail)
    quota(site, total)
    assert put(c, url, chunk, total).status_code == 200
    assert put(c, url, b"z", total, PART).status_code == 422
    assert totals(site) == (0, 0)
    assert put(c, url, chunk, total).status_code == 200
    path = site.store.parts / owner_id(site) / (url.rsplit("/", 1)[1] + ".part")
    then = time.time() - 8 * 86400
    os.utime(path, (then, then))
    assert c.post("/api/assets", content=b"new").status_code == 200
    assert not path.exists()
    assert totals(site) == (3, 0)


def test_mcp_obeys_same_owner_quota_and_permissions(server):
    app, c, site = server
    page, hidden = pages(c)
    remote = Remote(app, c, {"rights": ["read", "upload"], "pages": [page]})
    args = {"mime": "text/plain", "base64": base64.b64encode(b"asset").decode()}
    quota(site, 8, 4)
    assert remote.tool("upload_attachment", failed=True, page_id=hidden, **args)["status"] == 403
    assert remote.tool("upload_attachment", failed=True, page_id=page, **args)["status"] == 413
    quota(site, 5, 5)
    asset = remote.tool("upload_attachment", page_id=page, **args)
    assert c.post("/api/assets", content=b"asset").json()["id"] == asset["asset_id"]
    assert c.post("/api/assets", content=b"x").status_code == 413
    assert totals(site) == (5, 0)


def test_concurrent_last_bytes_across_two_owned_stores(server):
    _, c, site = server
    ws = post(c, "workspace-create", name="Shared quota")["url"]
    for i in range(4):
        quota(site, 5 * (i + 1))
        gate = Barrier(2)

        def upload(prefix, data):
            gate.wait(timeout=5)
            return c.post(prefix + "api/assets", content=data).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            left = pool.submit(upload, "/", f"base{i}".encode())
            right = pool.submit(upload, ws, f"next{i}".encode())
            assert sorted([left.result(), right.result()]) == [200, 413]
        assert totals(site) == (5 * (i + 1), 0)


def test_legacy_store_migrates_bytes_without_touching_existing_files(server):
    from io import BytesIO

    _, c, site = server
    # Seed the old format before the first metered write, including an
    # interrupted transfer that has no entry in the new parts table.
    original = b"historic"
    asset = site.store.add_asset(BytesIO(original), len(original), "text/plain")
    data, tail = b"d" * PART, b"ok"
    url = parts(data, tail)
    piece = site.store.parts / owner_id(site) / (url.rsplit("/", 1)[1] + ".part")
    piece.parent.mkdir(exist_ok=True)
    piece.write_bytes(data)
    limit = len(original) + PART + len(tail)
    quota(site, limit)
    assert totals(site) == (len(original), PART)
    assert c.post("/api/assets", content=b"123").status_code == 413
    assert put(c, url, tail, PART + len(tail), PART).status_code == 200
    assert not piece.exists()
    assert totals(site) == (limit, 0)
    assert b"".join(site.store.segments(asset, 0, len(original) - 1)) == original


def test_owner_default_and_override_are_independent_from_uploader(server):
    app, c, site = server
    user = add(app, c, "workspace_author")
    who = post(user, "sync")["user"]["id"]
    ws = post(user, "workspace-create", name="Sole owner")
    path = ws["url"] + "api/assets"
    quota(site, 0)
    with site.db(True) as db:
        db.execute("CREATE TABLE IF NOT EXISTS site_accounts(user_id TEXT PRIMARY KEY, username TEXT, "
                   "name TEXT,salt BLOB,verifier BLOB,scheme TEXT,home_workspace TEXT,created INTEGER)")
        db.execute("CREATE TABLE IF NOT EXISTS site_settings(id INTEGER PRIMARY KEY, storage_bytes INTEGER, "
                   "file_bytes INTEGER)")
        db.execute("INSERT INTO site_accounts(user_id,username,name,salt,verifier,scheme,home_workspace,created) "
                   "SELECT id,username,name,salt,verifier,scheme,?,COALESCE(created,0) FROM users WHERE id=? "
                   "ON CONFLICT(user_id) DO UPDATE SET home_workspace=excluded.home_workspace", (ws["id"], who))
        db.execute("INSERT INTO site_settings(id,storage_bytes,file_bytes) VALUES(1,8,5) "
                   "ON CONFLICT(id) DO UPDATE SET storage_bytes=8,file_bytes=5")
    assert user.post(path, content=b"123456").status_code == 413
    assert user.post(path, content=b"12345").status_code == 200
    assert user.post(path, content=b"6789").status_code == 413
    assert user.post("/api/assets", content=b"abcdef").status_code == 200
    quota(site, 0, 0, who)
    assert user.post(path, content=b"123456").status_code == 200
    assert totals(site, who) == (11, 0)
    assert totals(site) == (6, 0)


def test_two_uploaders_same_fingerprint_cancel_and_revoke_independently(server):
    app, owner, site = server
    pid = post(owner, "sync")["doc"]["home"]
    guest = add(app, owner, "contributor", "guest", pid, 4)
    guest_id = post(guest, "sync")["user"]["id"]
    chunk, tail = b"f" * PART, b"tail"
    total = PART + len(tail)
    url = parts(chunk, tail)
    quota(site, total - 1)
    assert put(owner, url, chunk, total).status_code == 413
    quota(site, total * 2)
    assert put(owner, url, chunk, total).status_code == 200
    assert put(guest, url, chunk, total).status_code == 200
    assert totals(site) == (0, PART * 2)
    assert owner.delete(url).status_code == 200
    assert guest.get(url).json() == {"offset": PART}
    assert totals(site) == (0, PART)
    post(owner, "grant", page=pid, target=guest_id, role=0)
    assert guest.delete(url).status_code == 403
    assert put(guest, url, tail, total, PART).status_code == 403
    assert totals(site) == (0, PART)
    post(owner, "grant", page=pid, target=guest_id, role=4)
    quota(site, total - 1)
    assert put(guest, url, tail, total, PART).status_code == 413
    assert guest.get(url).json() == {"offset": PART}
    quota(site, total)
    assert put(guest, url, tail, total, PART).status_code == 200
    assert totals(site) == (total, 0)


def test_http_competes_with_an_independent_store_writer(server):
    """The native adapter runs HTTP in another process while Python owns the other store."""
    from team.core import Problem
    from team.storage_quota import single, usage_all

    _, c, site = server
    child = post(c, "workspace-create", name="Other store")["url"]
    who = owner_id(site)
    for i in range(4):
        quota(site, 5 * (i + 1))
        gate = Barrier(2)

        def local():
            gate.wait(timeout=5)
            try:
                single(site, site.store, f"disk{i}".encode(), "text/plain")
                return 200
            except Problem as exc:
                return exc.status

        with ThreadPoolExecutor(max_workers=1) as pool:
            writer = pool.submit(local)
            gate.wait(timeout=5)
            other = c.post(child + "api/assets", content=f"wire{i}".encode())
            assert sorted([writer.result(), other.status_code]) == [200, 413]
        with site.db() as db:
            assert usage_all(site, db) == {who: (5 * (i + 1), 0)}


def test_public_revocation_while_waiting_on_owner_lock_prevents_publication(server):
    from team.storage_quota import _locked

    app, owner, site = server
    pid = post(owner, "sync")["doc"]["home"]
    visitor, prefix, _ = public(app, owner, pid, uploads=True)
    quota(site, 50)
    with ThreadPoolExecutor(max_workers=1) as pool:
        with _locked(site, None):
            incoming = pool.submit(visitor.post, prefix + "/api/assets", content=b"queued")
            # Both implementations charge the anonymous network budget after
            # reading the body but before waiting for the storage writer.
            deadline = time.monotonic() + 4
            while True:
                with site.db() as db:
                    if db.execute("SELECT 1 FROM public_usage WHERE size=6").fetchone():
                        break
                assert time.monotonic() < deadline and not incoming.done()
                time.sleep(0.01)
            post(owner, "link", page=pid, role=0)
        assert incoming.result(timeout=5).status_code in (401, 403, 410)
    assert totals(site) == (0, 0)
    with site.store.connect() as db:
        assert not db.execute("SELECT 1 FROM assets").fetchone()


def test_mcp_upload_can_resume_in_browser_without_charging_duplicate_bytes(server):
    from test_tool_policy import connect

    app, c, site = server
    peer = add(app, c, "separate")
    page, other = pages(c)
    separate = connect(app, c, ("read", "upload"), pages=[other])
    remote = Remote(app, c, {"rights": ["read", "upload"], "pages": [page]})
    first, tail = b"k" * PART, b"."
    size = PART + 1
    quota(site, size)
    result = remote.tool("upload_attachment", page_id=page, mime="video/mp4",
                         base64=base64.b64encode(first + tail).decode())
    path = parts(first, tail)
    assert c.get(path).json() == {"id": result["asset_id"], "offset": size}
    assert peer.get(path).json() == {"offset": 0}
    assert separate.client.get(path).json() == {"offset": 0}
    assert totals(site) == (size, 0)


def test_single_part_proves_duplicate_by_content(server):
    _, c, site = server
    data = b"same"
    quota(site, len(data))
    asset = c.post("/api/assets", content=data).json()["id"]
    fp = hashlib.sha256(hashlib.sha256(data).digest()).hexdigest()
    url = "/api/uploads/" + fp
    assert put(c, url, b"diff", len(data)).status_code == 413
    assert put(c, url, data, len(data)).json() == {"id": asset, "offset": len(data)}
    assert totals(site) == (len(data), 0)


def test_personal_connection_receipt_stays_with_its_upload_grant(server):
    from test_tool_policy import connect

    app, c, site = server
    page, other = pages(c)
    a = connect(app, c, ("read", "upload"), pages=[page])
    b = connect(app, c, ("read", "upload"), pages=[other])
    data = b"approved"
    quota(site, len(data))
    fp = hashlib.sha256(hashlib.sha256(data).digest()).hexdigest()
    url = "/api/uploads/" + fp
    receipt = put(a.client, url, data, len(data)).json()
    assert receipt["id"] == hashlib.sha256(data).hexdigest()
    assert a.client.get(url).json() == receipt
    assert b.client.get(url).json() == {"offset": 0}
    assert totals(site) == (len(data), 0)
