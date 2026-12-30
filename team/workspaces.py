"""Resolve workspaces that the Rust supervisor has registered."""

from __future__ import annotations

import sqlite3
from threading import Lock

from .core import Problem, Site, ident, need


class WorkspaceManager:
    def __init__(self, primary: Site, make_live):
        self.primary = primary
        self.make_live = make_live
        self.lock = Lock()
        self.sites: dict[str, Site] = {}
        primary.manager = self
        primary.primary = primary
        primary.workspace_id = ""

    def _sync_runtime_attrs(self, child: Site):
        p = self.primary
        if hasattr(p, "model_slots"):
            child.model_slots = p.model_slots
        if hasattr(p, "trigger"):
            child.trigger = p.trigger
        if hasattr(p, "mock"):
            child.mock = p.mock

    def _wire(self, child: Site, wid: str):
        p = self.primary
        child.workspace_id = wid
        child.primary = p
        child.manager = self
        child.limits = p.limits
        child.live = self.make_live(child)
        self._sync_runtime_attrs(child)
        return child

    def _evict_locked(self, wid):
        child = self.sites.pop(wid, None)
        if child is not None:
            child._deleted = True
            child.catalog = None

    def _registered_locked(self, wid):
        with self.primary.db() as db:
            return db.execute("SELECT 1 FROM workspaces WHERE id=?", (wid,)).fetchone() is not None

    def resolve(self, wid: str) -> Site:
        if not wid:
            return self.primary
        need(ident(wid), "工作空间不存在", 404)
        with self.lock:
            # Rust can detach a workspace independently of this process.
            cached = self.sites.get(wid)
            if not self._registered_locked(wid) or (cached is not None and not cached.storage_current()):
                self._evict_locked(wid)
                raise Problem("工作空间不存在", 404)
            if cached is not None:
                self._sync_runtime_attrs(cached)
                return cached
            folder = self.primary.root / "workspaces" / wid
            need(folder.is_dir() and not folder.is_symlink(), "工作空间不存在", 404)
            try:
                child = Site(
                    folder,
                    origin=self.primary.origin,
                    lab=self.primary.lab,
                    master_key=self.primary._master_key,
                )
            except (FileNotFoundError, NotADirectoryError):
                raise Problem("工作空间不存在", 404) from None
            except (OSError, sqlite3.Error):
                need(self._registered_locked(wid) and (folder / "team.sqlite3").is_file()
                     and (folder / "files/notebook.sqlite3").is_file(), "工作空间不存在", 404)
                raise
            need(self._registered_locked(wid) and child.storage_current(), "工作空间不存在", 404)
            self._wire(child, wid)
            self.sites[wid] = child
            return child

    def loaded(self) -> list[Site]:
        with self.lock:
            return [self.sites[wid] for wid in self._ids_locked() if wid in self.sites]

    def _ids_locked(self):
        with self.primary.db() as db:
            rows = db.execute("SELECT id FROM workspaces ORDER BY created ASC, id ASC").fetchall()
        ids = [row["id"] for row in rows if ident(row["id"])]
        for wid, child in list(self.sites.items()):
            if wid not in ids or not child.storage_current():
                self._evict_locked(wid)
        return ids

    def workspace_ids(self) -> list[str]:
        """Return active secondary workspace ids in stable creation order."""
        with self.lock:
            return self._ids_locked()

    def is_active(self, site: Site) -> bool:
        """Confirm that the registered workspace still owns this handle."""
        if site is self.primary:
            return site.storage_current()
        wid = site.workspace_id
        with self.lock:
            if self.sites.get(wid) is not site:
                return False
            try:
                if self._registered_locked(wid) and site.storage_current():
                    return True
            except (OSError, sqlite3.Error, Problem):
                # Fail closed on a transient registry error without evicting a live site.
                return False
            self._evict_locked(wid)
            return False

    def all_sites(self) -> list[Site]:
        """Return [primary, *active_secondaries] safely, skipping deleted or unreadable workspaces."""
        result: list[Site] = [self.primary]
        for wid in self.workspace_ids():
            try:
                child = self.resolve(wid)
            except (Problem, OSError, sqlite3.Error):
                continue
            if self.is_active(child):
                result.append(child)
        return result
