"""Multi-workspace registry and isolated Site lifecycle management."""

from __future__ import annotations

import asyncio
import secrets
import shutil
import sqlite3
from contextlib import contextmanager
from threading import Lock

from server import SQLiteFile

from . import site_registry

from .core import (
    Actor, Problem, Site, access_changed, audit, dump, ident, load, meta, need, now, registry_access_floor, text,
    workspace_display_name,
)
from .workspace import seed


def portable_preferences(raw):
    prefs = load(raw) if raw else {}
    return {k: prefs[k] for k in ("portrait", "notify") if k in prefs}


def _meta_opt(db, key, default=""):
    row = db.execute("SELECT v FROM meta WHERE k=?", (key,)).fetchone()
    return row[0] if row and row[0] is not None else default


def _workspace_meta(db):
    name = workspace_display_name(db, _meta_opt(db, "name"))
    icon = _meta_opt(db, "icon", "")
    members = db.execute(
        "SELECT COUNT(*) FROM users WHERE disabled=0 AND kind!='anonymous'"
    ).fetchone()[0]
    return name, icon, int(members)


def _find_user_row(db, uid_val):
    # A username alone does not prove cross-workspace identity.
    return db.execute(
        "SELECT * FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'",
        (uid_val,),
    ).fetchone()


def _visible(db, user, current):
    # An older release can admit a local member to an already indexed space
    # during rollback. That local ID may later own additional workspaces.
    # Owners already get the current space from the owner index, so the extra
    # candidate can point to the original membership. Always verify it by ID.
    if current and db.execute(
        """SELECT 1 FROM workspaces WHERE id=?2 AND owner=?1
           AND NOT EXISTS (SELECT 1 FROM users WHERE id=?1)
           AND NOT EXISTS (SELECT 1 FROM site_accounts WHERE user_id=?1)
           AND NOT EXISTS (SELECT 1 FROM site_memberships m JOIN workspaces w ON w.id=m.workspace
                           WHERE m.user_id=?1 AND w.owner<>?1)""", (user, current),
    ).fetchone():
        base = db.site.root / "workspaces"
        need(not base.is_symlink())
        # Legacy directories already participate in VISIBLE. Never open them twice.
        candidates = ("SELECT id FROM workspaces WHERE owner<>? "
                      "AND id NOT IN (SELECT workspace FROM site_legacy_workspaces) ORDER BY created,id")
        for (wid,) in db.execute(candidates, (user,)):
            folder = base / wid
            if not ident(wid) or folder.is_symlink():
                continue
            # Do not load unrelated Sites or open their vaults and content.
            try:
                source = SQLiteFile(folder / "team.sqlite3", create=False)
                with source.connect(timeout=0.25) as probe:
                    probe.execute("PRAGMA query_only=ON")
                    probe.execute("PRAGMA trusted_schema=OFF")
                    if probe.execute("SELECT 1 FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'", (user,)).fetchone():
                        current = wid
                        break
            except (OSError, sqlite3.Error):
                continue
    return db.execute(site_registry.VISIBLE, (user, current)).fetchall()


class WorkspaceManager:
    def __init__(self, primary: Site, make_live):
        self.primary = primary
        self.make_live = make_live
        self.lock = Lock()
        self.sites: dict[str, Site] = {}
        self._deleting: set[str] = set()
        primary.manager = self
        primary.primary = primary
        primary.workspace_id = ""
        site_registry.initialize(primary)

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
        child.hashing = p.hashing
        child.uploads = p.uploads
        child.read_lanes = p.read_lanes
        child.write_lane = asyncio.Lock()
        self._sync_runtime_attrs(child)
        return child

    def _evict_locked(self, wid):
        child = self.sites.pop(wid, None)
        if child is not None:
            child._deleted = True
            child.catalog = None

    def _registered_locked(self, wid):
        if wid in self._deleting:
            return False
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
                    create=False,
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
        ids = [row["id"] for row in rows if ident(row["id"]) and row["id"] not in self._deleting]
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

    def current_info(self, site: Site, db=None) -> dict:
        if db is not None:
            name, icon, members = _workspace_meta(db)
        else:
            with site.db() as rdb:
                name, icon, members = _workspace_meta(rdb)
        wid = site.workspace_id
        return {
            "id": wid,
            "name": name,
            "icon": icon,
            "isPrimary": not wid,
            "members": members,
            "url": f"/w/{wid}/" if wid else "/",
        }

    def list_for(self, site: Site, u: Actor, db=None) -> list[dict]:
        if u.public:
            return []
        items: list[dict] = []
        current_wid = site.workspace_id

        def read_primary(pdb):
            p_user = _find_user_row(pdb, u.id)
            if p_user:
                pname, picon, pmembers = _workspace_meta(pdb)
                items.append(
                    {
                        "id": "",
                        "name": pname,
                        "icon": picon,
                        "kind": p_user["kind"],
                        "members": pmembers,
                        "isPrimary": True,
                        "current": current_wid == "",
                        "url": "/",
                    }
                )
            return _visible(pdb, u.id, current_wid)

        if site is self.primary and db is not None:
            rows = read_primary(db)
        else:
            with self.primary.db() as pdb:
                rows = read_primary(pdb)

        for row in rows:
            wid = row["id"]
            if wid == current_wid and db is not None:
                c_user = _find_user_row(db, u.id)
                if not c_user:
                    continue
                cname, cicon, cmembers = _workspace_meta(db)
            else:
                try:
                    child = self.resolve(wid)
                except Problem:
                    continue
                with child.db() as cdb:
                    c_user = _find_user_row(cdb, u.id)
                    if not c_user:
                        continue
                    cname, cicon, cmembers = _workspace_meta(cdb)
            items.append(
                {
                    "id": wid,
                    "name": cname or row["name"],
                    "icon": cicon or row["icon"] or "",
                    "kind": c_user["kind"],
                    "members": cmembers,
                    "isPrimary": False,
                    "current": current_wid == wid,
                    "url": f"/w/{wid}/",
                }
            )
        return items

    @contextmanager
    def pending_home(self):
        # Cleanup is scoped to a directory reserved by this request. Never
        # follow a link or delete a colliding workspace on setup failure.
        base = self.primary.root / "workspaces"
        base.mkdir(parents=True, exist_ok=True, mode=0o700)
        need(base.is_dir() and not base.is_symlink())
        wid = secrets.token_hex(6)
        folder = base / wid
        folder.mkdir(mode=0o700)
        try:
            yield wid, folder
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)
            raise

    def initialize_home(self, folder, owner, creator, name, icon="", portrait=None):
        child = Site(folder, origin=self.primary.origin, lab=self.primary.lab, master_key=self.primary._master_key)
        portable = portable_preferences(creator["prefs"])
        with child.db(True) as db:
            db.execute(
                "INSERT INTO users(id,username,name,kind,salt,verifier,scheme,disabled,prefs,created) "
                "VALUES(?,?,?,'owner',?,?,?,0,?,?)",
                (owner.id, creator["username"], owner.name, creator["salt"], creator["verifier"],
                 creator["scheme"], dump(portable), now()),
            )
            if portrait:
                db.execute(
                    "INSERT OR REPLACE INTO portrait_images(user,version,png) VALUES(?,?,?)",
                    (owner.id, portrait["version"], portrait["png"]),
                )
            db.execute(
                "INSERT OR REPLACE INTO meta VALUES('name',?),('icon',?),('automation_secondary_ready',?)",
                (name, icon, str(now())),
            )
            seed(db, owner)

    @staticmethod
    def publish_home(db, wid, owner, name, icon=""):
        # Check the owner's limit again *inside* the registry transaction.
        site_registry.allow_next(db, owner.id)
        db.execute("INSERT INTO workspaces(id,name,icon,owner,created) VALUES(?,?,?,?,?)",
                   (wid, name, icon, owner.id, now()))
        site_registry.index(db, owner.id, wid)
        audit(db, owner, "workspace-create", wid)

    def create(self, site: Site, db, u: Actor, name: str, icon: str = "") -> dict:
        need(not u.public and u.member, "仅工作区成员可以新建工作空间", 403)
        clean_name = text(name, 65).strip()
        clean_icon = text(icon or "", 16, blank=True).strip()
        need(not any(c in clean_name for c in "\n\r"), "工作空间名称格式无效", 422)

        creator = db.execute(
            "SELECT * FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'",
            (u.id,),
        ).fetchone()
        need(creator, "无法识别当前账号", 401)
        portrait = db.execute(
            "SELECT version,png FROM portrait_images WHERE user=?",
            (u.id,),
        ).fetchone()

        with self.primary.db() as registry:
            site_registry.allow_next(registry, u.id)
        owner = Actor(u.id, creator["name"], "owner", portrait=u.portrait)
        with self.pending_home() as (wid, folder):
            self.initialize_home(folder, owner, creator, clean_name, clean_icon, portrait)
            if site is self.primary:
                self.publish_home(db, wid, owner, clean_name, clean_icon)
            else:
                with self.primary.db(True) as pdb:
                    self.publish_home(pdb, wid, owner, clean_name, clean_icon)

        return {
            "id": wid,
            "name": clean_name,
            "icon": clean_icon,
            "url": f"/w/{wid}/",
        }

    def sync_user_account(
        self,
        source_site: Site,
        source_db,
        u: Actor,
        *,
        name=None,
        creds=None,
        notify_prefs=None,
        portrait_sync: bool = False,
    ):
        if u.public:
            return
        src_row = source_db.execute("SELECT prefs FROM users WHERE id=?", (u.id,)).fetchone()
        if not src_row:
            return
        src_prefs = load(src_row["prefs"]) if src_row["prefs"] else {}
        src_portrait = src_prefs.get("portrait", "") if portrait_sync else None
        src_photo = None
        if portrait_sync and src_portrait and str(src_portrait).startswith("photo:"):
            src_photo = source_db.execute(
                "SELECT version, png FROM portrait_images WHERE user=?", (u.id,)
            ).fetchone()

        def targets_for(pdb):
            if name is not None:
                pdb.execute("UPDATE site_accounts SET name=? WHERE user_id=?", (name, u.id))
            return _visible(pdb, u.id, source_site.workspace_id)

        if source_site is self.primary:
            ws_rows = targets_for(source_db)
        else:
            with self.primary.db(name is not None) as pdb:
                ws_rows = targets_for(pdb)

        targets: list[Site] = []
        if source_site is not self.primary:
            targets.append(self.primary)
        for row in ws_rows:
            wid = row["id"]
            if wid == source_site.workspace_id:
                continue
            try:
                targets.append(self.resolve(wid))
            except Problem:
                continue

        synced: list[tuple[Site, str]] = []
        for target in targets:
            with target.db(True) as tdb:
                t_user = _find_user_row(tdb, u.id)
                if not t_user:
                    continue
                tid = t_user["id"]
                if name is not None:
                    tdb.execute("UPDATE users SET name=? WHERE id=?", (name, tid))
                    access_changed(tdb)
                if creds is not None:
                    tdb.execute(
                        "UPDATE users SET salt=?,verifier=?,scheme=? WHERE id=?",
                        (*creds, tid),
                    )
                    tdb.execute("DELETE FROM sessions WHERE user=?", (tid,))
                if notify_prefs is not None or portrait_sync:
                    tprefs = load(t_user["prefs"]) if t_user["prefs"] else {}
                    if notify_prefs is not None:
                        tprefs["notify"] = dict(notify_prefs)
                    if portrait_sync:
                        if src_portrait:
                            tprefs["portrait"] = src_portrait
                        else:
                            tprefs.pop("portrait", None)
                        if src_photo:
                            tdb.execute(
                                "INSERT OR REPLACE INTO portrait_images(user,version,png) VALUES(?,?,?)",
                                (tid, src_photo["version"], src_photo["png"]),
                            )
                        else:
                            tdb.execute("DELETE FROM portrait_images WHERE user=?", (tid,))
                    tdb.execute("UPDATE users SET prefs=? WHERE id=?", (dump(tprefs), tid))
                synced.append((target, tid))
        return synced

    @staticmethod
    def _bump_registry_access(pdb):
        before = int(meta(pdb, "access"))
        start = registry_access_floor(pdb, before)
        access_changed(pdb)
        # Never bridge a real ACL change or a restore: the span must
        # end at the exact pre-change epoch to be extended.
        pdb.execute(
            "INSERT OR REPLACE INTO meta(k,v) VALUES('registry_access_span',?)",
            (f"{start}:{before + 1}",),
        )

    def sync_name(self, site: Site, new_name: str):
        if not site.workspace_id:
            return
        with self.primary.db(True) as pdb:
            updated = pdb.execute("UPDATE workspaces SET name=? WHERE id=?", (new_name, site.workspace_id))
            if updated.rowcount == 1:
                self._bump_registry_access(pdb)

    def update(self, site: Site, db, u: Actor, name=None, icon=None) -> dict:
        need(not u.public and u.admin, "仅管理员可修改工作空间设置", 403)
        cur_name = _meta_opt(db, "name", "星念笔记 · AstraNoema")
        cur_icon = _meta_opt(db, "icon", "")
        next_name = cur_name if name is None else text(name, 65).strip()
        need(not any(c in next_name for c in "\n\r"), "工作空间名称格式无效", 422)
        next_icon = cur_icon if icon is None else text(icon, 16, blank=True).strip()
        db.execute("INSERT OR REPLACE INTO meta VALUES('name',?)", (next_name,))
        db.execute("INSERT OR REPLACE INTO meta VALUES('icon',?)", (next_icon,))
        access_changed(db)
        audit(db, u, "workspace-update", site.workspace_id or "default")
        if site.workspace_id:
            with self.primary.db(True) as pdb:
                updated = pdb.execute(
                    "UPDATE workspaces SET name=?, icon=? WHERE id=?",
                    (next_name, next_icon, site.workspace_id),
                )
                if updated.rowcount == 1:
                    self._bump_registry_access(pdb)
        return {
            "id": site.workspace_id,
            "name": next_name,
            "icon": next_icon,
        }

    def prepare_delete(self, site: Site, db, u: Actor, confirm_name: str):
        wid = site.workspace_id
        need(bool(wid), "默认工作空间不可删除", 400)
        need(not u.public and u.kind == "owner", "仅工作空间所有者可删除工作空间", 403)
        cur_name = _meta_opt(db, "name", "").strip()
        need(
            isinstance(confirm_name, str) and confirm_name.strip() == cur_name,
            "输入的工作空间名称不匹配",
            422,
        )
        folder = (self.primary.root / "workspaces" / wid).resolve()
        parent = (self.primary.root / "workspaces").resolve()
        need(folder.parent == parent and not folder.is_symlink(), "无效的工作空间路径", 400)
        return wid, folder

    def finalize_delete(self, u: Actor, wid: str, folder) -> dict:
        # Commit retire + registry removal before evicting the live Site so a rejected
        # delete (e.g. 409 when retaining the last personal workspace) never orphans
        # active WebSocket peers or invalidates concurrent handles.
        with self.primary.db(True) as pdb:
            site_registry.retire(pdb, u.id, wid)
            deleted = pdb.execute("DELETE FROM workspaces WHERE id=? AND owner=?", (wid, u.id))
            need(deleted.rowcount == 1, "工作空间不存在", 404)
            self._bump_registry_access(pdb)
            # Paired with the same non-ACL bump in the Rust registry.
            pdb.execute(
                "INSERT INTO meta(k,v) VALUES('registry_removals','1') "
                "ON CONFLICT(k) DO UPDATE SET v=CAST(v AS INTEGER)+1"
            )
            audit(pdb, u, "workspace-delete", wid)
        with self.lock:
            self._deleting.add(wid)
            self._evict_locked(wid)
        try:
            shutil.rmtree(folder, ignore_errors=True)
        finally:
            with self.lock:
                self.sites.pop(wid, None)
                self._deleting.discard(wid)
        return {"ok": True, "redirect": "/"}

    def delete(self, site: Site, db, u: Actor, confirm_name: str) -> dict:
        wid, folder = self.prepare_delete(site, db, u, confirm_name)
        return self.finalize_delete(u, wid, folder)
