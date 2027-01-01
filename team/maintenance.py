"""Verified offline workspace backups. No command writes to the input directory."""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import sqlite3
import tempfile
import zlib
from pathlib import Path

from cryptography.fernet import Fernet

import media_store

from .core import Problem, dump, ident, load, need, now
from .schema import cell, validate, validate_db, validate_page
from .workspace import assets


@contextlib.contextmanager
def source(path):
    need(path.is_file() and not path.is_symlink(), "找不到有效的源数据库", 422)
    with contextlib.closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        need(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "源数据库未通过完整性检查", 422)
        yield db


@contextlib.contextmanager
def staging(src, out):
    need(src.is_dir() and not src.is_symlink(), "请选择原数据目录", 422)
    need(
        not out.exists()
        and not out.is_symlink()
        and out.parent.is_dir()
        and not out.resolve().is_relative_to(src.resolve()),
        "目标需为原目录外的新路径",
        422,
    )
    with tempfile.TemporaryDirectory(dir=out.parent, prefix=".boundless-") as temp:
        dst = Path(temp) / "workspace"
        dst.mkdir(mode=0o700)
        yield dst
        need(not out.exists() and not out.is_symlink(), "目标已存在，请指定新目录", 409)
        os.rename(dst, out)
        media_store.sync_dir(out.parent)


def validate_document(doc):
    validate(doc)
    need(
        doc.get("schema") == 1 and isinstance(doc.get("pages"), dict) and isinstance(doc.get("dbs"), dict),
        "工作区格式无效",
        422,
    )
    pages, dbs = doc["pages"], doc["dbs"]
    for key, d in dbs.items():
        need(ident(key) and d.get("id") == key and d.get("page") in pages, "数据库缺少源页面", 422)
        validate_db(d)
        need(
            all(k in pages and pages[k].get("db") == key for k in d["order"] + d["templates"]),
            "数据库记录缺失",
            422,
        )
    for key, p in pages.items():
        need(ident(key) and p.get("id") == key, "页面标识无效", 422)
        validate_page(p)
        seen = set()
        current = key
        while current:
            need(current in pages and current not in seen and len(seen) < 128, "父页面缺失或循环引用", 422)
            seen.add(current)
            current = pages[current].get("parent")
        if p.get("db"):
            d = dbs.get(p["db"])
            need(d, "记录所属数据库缺失", 422)
            for col in d["columns"]:
                cell(col, p["props"].get(col["id"]))
    return dict(
        pages=len(pages),
        databases=len(dbs),
        records=sum(bool(p.get("db")) for p in pages.values()),
        blocks=sum(len(p["blocks"]) for p in pages.values()),
    )


def _copy_workspace(src, dst, restore, vault):
    """Produce an independent offline data copy, preserving the original vault separately."""
    with (
        source(src / "team.sqlite3") as old,
        contextlib.closing(sqlite3.connect(dst / "team.sqlite3")) as db,
    ):
        old.backup(db)
        db.execute("PRAGMA foreign_keys=ON")
        need(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "备份完整性检查失败", 422)
        # In-flight capabilities are not portable between instances.
        for name in (
            "sessions",
            "invites",
            "plans",
            "plan_chat",
            "ai_undo",
            "apikeys",
            "links",
            "receipts",
        ):
            db.execute("DELETE FROM " + name)
        # Optional on older installations. Explicitly remove orphaned offers
        # too, so copies made before cascading was enabled can be restored.
        for name in (
            "ai_chat_offers", "ai_page_consent", "ai_chat_consent", "web_links",
            "oauth_clients", "oauth_codes", "oauth_requests", "oauth_tokens",
            "mcp_grants", "mcp_actions", "mcp_uploads",
        ):
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone():
                db.execute("DELETE FROM " + name)
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_runs'").fetchone():
            db.execute(
                """UPDATE agent_runs SET status='interrupted',done=?,plan=NULL
                   WHERE status IN ('pending','running')""",
                (now(),),
            )
        for entry, data in db.execute("SELECT id,settings FROM agents").fetchall():
            cfg = load(data)
            cfg["enabled"] = False
            db.execute("UPDATE agents SET settings=? WHERE id=?", (dump(cfg), entry))
        db.execute(
            "UPDATE jobs SET status='failed',info='备份中未完成，恢复后需要手动重试' WHERE status IN ('queued','running')"
        )
        db.execute("UPDATE meta SET v=CAST(v AS INTEGER)+1 WHERE k='access'")
        need(db.execute("PRAGMA foreign_key_check").fetchone() is None, "备份外键检查失败", 422)
        db.commit()
        doc = dict(schema=1)
        for kind in ("pages", "dbs"):
            doc[kind] = {key: load(value) for key, value in db.execute("SELECT id,data FROM " + kind)}
        summary = validate_document(doc)
        media = set(assets(doc))
        for (value,) in db.execute("SELECT data FROM versions WHERE data IS NOT NULL"):
            media.update(assets(load(zlib.decompress(value))))
        encrypted = [("providers", "secret"), ("chats", "data")]
        for table in ("ai_rooms", "ai_room_posts", "ai_bot_profiles"):
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
                encrypted.append((table, "data"))
        protected = any(db.execute("SELECT 1 FROM " + table + " LIMIT 1").fetchone() for table, _ in encrypted)
        protected = protected or (src / "vault.key").is_file() or (src / "VAULT_REQUIRED").is_file()
        if protected and not restore:
            (dst / "VAULT_REQUIRED").touch(mode=0o600)
        if restore and protected:
            need(
                vault and vault.is_file() and not vault.is_symlink(),
                "请用 --vault 单独指定原 vault.key 的安全副本",
                422,
            )
            key = vault.read_bytes()
            box = Fernet(key)
            for table, col in encrypted:
                for (raw,) in db.execute("SELECT " + col + " FROM " + table):
                    box.decrypt(raw)
            with os.fdopen(
                os.open(dst / "vault.key", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb"
            ) as file:
                file.write(key)
                file.flush()
                os.fsync(file.fileno())
    files = dst / "files"
    files.mkdir(mode=0o700)
    summary.update(media_store.snapshot(src / "files/notebook.sqlite3", files / "notebook.sqlite3"))
    with source(files / "notebook.sqlite3") as store:
        keys = {r[0] for r in store.execute("SELECT id FROM assets")}
        need(media <= keys, "工作区历史中有附件缺失", 422)
    if not restore:
        (dst / "BACKUP").write_text(
            "AstraNoema offline copy. Restore into a new directory before use.\n"
        )
    return summary | dict(verified=True, vault_required=protected)



def copy_site(src, out, *, restore=False, vault=None):
    """Publish the entire registry atomically. Each workspace may have its own key."""
    with staging(src, out) as dst:
        root_key = vault
        if vault and vault.is_dir():
            root_key = vault / "vault.key"
        result = _copy_workspace(src, dst, restore, root_key)
        with source(dst / "team.sqlite3") as db:
            children = [row[0] for row in db.execute("SELECT id FROM workspaces ORDER BY id")]
        if children:
            need(not (src / "workspaces").is_symlink(), "工作空间目录无效", 422)
            (dst / "workspaces").mkdir(mode=0o700)
        for wid in children:
            need(ident(wid), "工作空间标识无效", 422)
            child = src / "workspaces" / wid
            need(child.is_dir() and not child.is_symlink(), "缺少子工作空间", 422)
            target = dst / "workspaces" / wid
            target.mkdir(mode=0o700)
            child_key = vault / "workspaces" / wid / "vault.key" if vault and vault.is_dir() else vault
            summary = _copy_workspace(child, target, restore, child_key)
            for key in ("pages", "databases", "records", "blocks", "files", "bytes"):
                result[key] += summary[key]
            result["vault_required"] |= summary["vault_required"]
        return result | {"workspaces": 1 + len(children)}


def main():
    parser = argparse.ArgumentParser(description="星念笔记 · 离线备份与恢复")
    commands = parser.add_subparsers(dest="cmd", required=True)
    for name in ("backup", "restore"):
        command = commands.add_parser(name)
        command.add_argument("src", type=Path)
        command.add_argument("out", type=Path)
        if name == "restore":
            command.add_argument("--vault", type=Path, help="单个密钥文件或按工作区原目录结构保管的密钥目录")
    args = parser.parse_args()
    try:
        summary = copy_site(args.src, args.out, restore=args.cmd == "restore", vault=getattr(args, "vault", None))
    except (Problem, ValueError, sqlite3.Error, OSError) as e:
        parser.exit(1, "操作未完成，目标未发布。" + str(e) + "\n")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
