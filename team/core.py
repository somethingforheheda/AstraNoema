"""Workspace handles for the private AI worker. Rust owns schema creation and upgrades."""

from __future__ import annotations

import contextlib
import hashlib
import stat
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from threading import Lock

from cryptography.fernet import Fernet


class SQLiteFile:
    """Bind all connections to the original file, including after a lock wait."""
    def __init__(self, path):
        self.path = path.absolute()
        self.identity = self.path.lstat()
        if not stat.S_ISREG(self.identity.st_mode):
            raise OSError('Expected a regular database file')
        # Never let a late read or write create a new database.
        self.uri = self.path.as_uri() + '?mode=rw'

    def current(self):
        try:
            return os.path.samestat(self.identity, self.path.lstat())
        except OSError:
            return False

    def check(self):
        if not self.current():
            raise FileNotFoundError('Database removed or replaced')

    @contextlib.contextmanager
    def connect(self, **options):
        self.check()
        with contextlib.closing(sqlite3.connect(self.uri, uri=True, **options)) as db:
            self.check()
            yield db





VIEW, COMMENT, CONTENT, EDIT, FULL = range(1, 6)
KEY = re.compile(r"^[a-zA-Z0-9_-]{1,120}$")
RESERVED = {"__proto__", "constructor", "prototype"}


def ident(value):
    return isinstance(value, str) and KEY.fullmatch(value) is not None and value not in RESERVED


def uid():
    return secrets.token_hex(12)


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def now():
    return time.time_ns() // 1_000_000


def dump(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def load(raw, default=None):
    return json.loads(raw) if raw else default


class Problem(Exception):
    def __init__(self, msg="无权访问或内容已移除", status=403, **details):
        self.status = status
        self.details = details
        super().__init__(msg)


def need(condition, msg="无权访问或内容已移除", status=403, **more):
    if not condition:
        raise Problem(msg, status, **more)


def text(value, limit=256, blank=False):
    need(
        isinstance(value, str) and len(value) <= limit and (blank or value.strip()) and "\0" not in value,
        "请检查输入的内容和长度",
        422,
    )
    return value


def level(v, high=FULL):
    need(type(v) == int and 0 <= v <= high, "权限级别无效", 422)
    return v


@dataclass(frozen=True)
class Actor:
    id: str
    name: str
    kind: str
    sid: str = ""
    share: str = ""
    portrait: str = ""

    @property
    def public(self):
        return self.kind == "anonymous"

    @property
    def member(self):
        return self.kind in ("owner", "admin", "member")

    @property
    def admin(self):
        return self.kind in ("owner", "admin")

    def info(self):
        data = dict(id=self.id, name=self.name, kind=self.kind)
        if self.portrait:
            data["portrait"] = self.portrait
        return data


def audit(db, u, action, target):
    db.execute("INSERT INTO log(user,action,target,stamp) VALUES(?,?,?,?)", (u.id, action, target, now()))


def meta(db, k):
    return db.execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()[0]


def current(db):
    return db.execute("SELECT COALESCE(MAX(rev),0) FROM events").fetchone()[0]


class Connection(sqlite3.Connection):
    """Per-transaction handle. Never shares a SQLite connection across worker threads."""


class Site:
    def __init__(self, folder: Path, *, origin: str, lab=False, master_key=None):
        self.origin = origin
        self.secure = origin.startswith("https://")
        self.lab = lab
        self._master_key = master_key
        self.workspace_id = ""
        self.primary = self
        self.manager = None
        self.root = folder
        self.catalog = None
        self.catalog_lock = Lock()
        self._deleted = False
        need(folder.is_dir(), "工作空间不存在", 404)
        need(
            not folder.is_symlink()
            and not (folder / "BACKUP").exists()
            and not (folder / "notebook.sqlite3").exists()
            and not (folder / "web-access.sqlite3").exists(),
            "请指定独立的工作区目录",
            400,
        )
        self.path = folder / "team.sqlite3"
        need(
            not self.path.is_symlink()
            and not (folder / "files").is_symlink()
            and not (folder / "files" / "notebook.sqlite3").is_symlink(),
            "工作区数据必须保存在独立目录中",
            400,
        )
        self.file = SQLiteFile(self.path)
        self.attachments = SQLiteFile(folder / "files" / "notebook.sqlite3")
        with self.db() as db:
            need(db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'").fetchone(),
                 "工作空间不存在", 404)
        # The local key is separate from the SQLite database. Deployments may supply a managed secret.
        self.room_runs = {}
        self.room_listeners = {}
        self.key_lock = Lock()
        self.keyfile = folder / "vault.key"
        need(not self.keyfile.is_symlink())
        if not master_key and self.keyfile.exists():
            master_key = self.keyfile.read_bytes()
        self._box = Fernet(master_key) if master_key else None
        with self.db() as db:
            for name, col in [
                ("providers", "secret"),
                ("chats", "data"),
                ("ai_rooms", "data"),
                ("ai_room_posts", "data"),
                ("ai_bot_profiles", "data"),
                ("links", "url"),
                ("web_links", "url"),
                ("plans", "data"),
                ("ai_undo", "data"),
                ("mcp_actions", "data"),
            ]:
                row = db.execute("SELECT " + col + " FROM " + name + " LIMIT 1").fetchone()
                if row:
                    need(self._box, "需要原密钥才能打开现有工作区数据", 400)
                    self._box.decrypt(row[0])

    @property
    def box(self):
        # A blank installation needs no secret until its first encrypted write.
        with self.key_lock:
            need(not self._deleted, "工作空间不存在", 404)
            if self._box is None:
                if self.workspace_id:
                    need(self.manager.is_active(self), "工作空间不存在", 404)
                # The Rust server may have created the workspace key after
                # the AI worker started. First writes hold BEGIN IMMEDIATE
                # in both processes. Never replace an existing vault key.
                try:
                    fd = os.open(self.keyfile, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                except FileExistsError:
                    need(self.keyfile.is_file() and not self.keyfile.is_symlink())
                    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
                    with os.fdopen(os.open(self.keyfile, flags), "rb") as src:
                        key = src.read(45)
                    need(len(key) == 44, "工作区密钥不可用", 503)
                else:
                    with os.fdopen(fd, "wb") as out:
                        key = Fernet.generate_key()
                        out.write(key)
                        out.flush()
                        os.fsync(out.fileno())
                    if os.name == "posix":
                        directory = os.open(self.root, os.O_RDONLY)
                        try:
                            os.fsync(directory)
                        finally:
                            os.close(directory)
                self._box = Fernet(key)
            return self._box

    def storage_current(self):
        return (
            not self._deleted
            and not self.root.is_symlink()
            and self.file.current()
            and not self.attachments.path.parent.is_symlink()
            and self.attachments.current()
        )

    @contextmanager
    def db(self, write=False):
        need(not self._deleted, "工作空间不存在", 404)
        try:
            with self.file.connect(timeout=10, isolation_level=None, factory=Connection) as db:
                db.site = self
                db.pending = None
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA foreign_keys=ON")
                restrict = getattr(getattr(self, "live", None), "restrict_writes", None)
                if restrict:
                    restrict(db)
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                if write:
                    # Another process may remove the file while we wait for the lock.
                    self.file.check()
                    need(not self._deleted, "工作空间不存在", 404)
                yield db
                need(not self._deleted, "工作空间不存在", 404)
                if write or db.total_changes:
                    self.file.check()
                # A registry deletion may commit before unlinking the directory.
                if self.workspace_id and db.total_changes:
                    need(self.manager.is_active(self), "工作空间不存在", 404)
                db.commit()
                if db.pending is not None and db.pending[0] == db.total_changes:
                    with self.catalog_lock:
                        if self.catalog is None or self.catalog[0] < db.pending[1][0]:
                            self.catalog = db.pending[1]
        except (OSError, sqlite3.Error):
            need(not self._deleted and self.file.current(), "工作空间不存在", 404)
            raise

    def seal(self, value):
        return self.box.encrypt(dump(value).encode())

    def open(self, value):
        return load(self.box.decrypt(value))
