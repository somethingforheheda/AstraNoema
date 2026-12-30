"""Independent fixture checks for persisted attachment usage and owner locks."""
from __future__ import annotations

import re
import sqlite3
import stat
import time
from contextlib import closing, contextmanager

from team.core import Problem, digest, ident, need

_PART = re.compile(r"[a-f0-9]{64}\.part")
_MAX_AGE = 7 * 86400
_OWNER = "SELECT id FROM users WHERE kind='owner' ORDER BY rowid LIMIT 1"


def _limits(db, owner):
    # The account schema is additive. Original installations and the original
    # administrator have no implicit caps, including on an old team database.
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='site_quotas'").fetchone():
        return 0, 0
    override = db.execute(
        "SELECT storage_bytes,file_bytes FROM site_quotas WHERE user_id=?", (owner,)
    ).fetchone()
    if override:
        return tuple(override)
    if not db.execute(
        "SELECT 1 FROM site_accounts WHERE user_id=? AND home_workspace<>''", (owner,)
    ).fetchone():
        return 0, 0
    defaults = db.execute("SELECT storage_bytes,file_bytes FROM site_settings WHERE id=1").fetchone()
    return tuple(defaults) if defaults else (500 << 20, 100 << 20)


def _owner(db, wid):
    row = (db.execute("SELECT owner FROM workspaces WHERE id=?", (wid,)) if wid
           else db.execute(_OWNER)).fetchone()
    need(row and row[0], "工作空间不存在", 404)
    return row[0]


def file_limit(site) -> int:
    """Owner cap for the authenticated upload hint. Zero means unbounded."""
    with site.primary.db() as db:
        return _limits(db, _owner(db, site.workspace_id))[1]


def _stores(primary, db, owner=None):
    first = db.execute(_OWNER).fetchone()
    if first and (owner is None or owner == first[0]):
        yield first[0], primary.root / "files"
    base = primary.root / "workspaces"
    rows = (db.execute("SELECT owner,id FROM workspaces WHERE owner=?", (owner,))
            if owner is not None else db.execute("SELECT owner,id FROM workspaces"))
    for account, wid in rows:
        need(ident(wid) and not base.is_symlink() and not (base / wid).is_symlink())
        yield account, base / wid / "files"


def _index(folder):
    path = folder / "notebook.sqlite3"
    need(not folder.is_symlink() and not path.is_symlink() and path.is_file()
         and not (folder / "uploads").is_symlink(), "附件存储不可用", 503)
    return sqlite3.connect(path.absolute().as_uri() + "?mode=rw", uri=True, timeout=10)


def _legacy_parts(folder):
    # One shallow inventory when upgrading an existing store. Never walk blobs.
    for user in (folder / "uploads").iterdir():
        if ident(user.name) and not user.is_symlink() and user.is_dir():
            for part in user.iterdir():
                if _PART.fullmatch(part.name) and not part.is_symlink() and part.is_file():
                    yield user.name, part.stem


def _indexed(db):
    return db.execute("SELECT 1 FROM sqlite_master WHERE name='quota_parts'").fetchone()


def _measure(folder, db, current=None, *, sweep=False):
    if _indexed(db):
        used = db.execute("SELECT bytes FROM quota_total").fetchone()[0]
        pending = db.execute("SELECT uploader,fp FROM quota_parts").fetchall()
    else:
        used = db.execute("SELECT COALESCE(SUM(size),0) FROM assets").fetchone()[0]
        pending = _legacy_parts(folder)
    partial = 0
    stale = []
    for uploader, fp in pending:
        need(ident(uploader) and _PART.fullmatch(fp + ".part"))
        path = folder / "uploads" / uploader / (fp + ".part")
        need(not path.parent.is_symlink())
        if path == current:
            continue  # the whole file replaces these bytes in this check
        try:
            info = path.lstat()
            need(stat.S_ISREG(info.st_mode), "上传目录无效", 400)
            if sweep and time.time() - info.st_mtime > _MAX_AGE:
                path.unlink()
                stale.append((uploader, fp))
            elif info.st_nlink == 1 or not db.execute(
                "SELECT 1 FROM completed WHERE fingerprint=?", (fp,)
            ).fetchone():
                # A crash after hard-link + commit can leave two names for one blob.
                partial += info.st_size
        except FileNotFoundError:
            stale.append((uploader, fp))
    if sweep and stale:
        with db:
            db.executemany("DELETE FROM quota_parts WHERE uploader=? AND fp=?", stale)
    return used, partial


def usage_all(primary, db, owner=None):
    """One registry pass for the admin view, grouped by immutable owner ID."""
    totals = {}
    for account, folder in _stores(primary, db, owner):
        with closing(_index(folder)) as index:
            count, temp = _measure(folder, index)
        used, partial = totals.get(account, (0, 0))
        totals[account] = used + count, partial + temp
    return totals


def usage(primary, db, owner):
    return usage_all(primary, db, owner).get(owner, (0, 0))


@contextmanager
def _locked(site, validate):
    primary = site.primary
    with primary.db() as db:
        owner = _owner(db, site.workspace_id)
    # A dedicated, empty SQLite file provides a crash-safe cross-process lock.
    # Do not lock team.sqlite3: MCP may already own its write transaction.
    folder = primary.root / "files" / "uploads"
    lock = folder / (".quota-" + digest(owner) + ".sqlite3")
    need(not folder.parent.is_symlink() and not folder.is_symlink() and not lock.is_symlink())
    with closing(sqlite3.connect(lock, timeout=10)) as guard:
        try:
            guard.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError as exc:
            raise Problem("工作区正在更新，请稍后重试", 503) from exc
        yield
