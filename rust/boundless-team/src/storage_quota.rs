//! Team attachment metering. The tables and owner lock are shared with
//! team/storage_quota.py. Count each asset once per content store, including
//! history, and charge only bytes received for incomplete uploads.
use crate::{common::*, site::Site};
use rusqlite::OpenFlags;
use std::{fs, io::ErrorKind, os::unix::fs::MetadataExt};

#[path = "storage_audit.rs"]
mod audit;
pub use audit::audit_storage;

const OWNER: &str = "SELECT id FROM users WHERE kind='owner' ORDER BY rowid LIMIT 1";
const COUNTERS: &str = "
CREATE TABLE quota_parts (uploader TEXT, fp TEXT, PRIMARY KEY(uploader,fp));
CREATE TABLE quota_total (bytes INTEGER NOT NULL);
INSERT INTO quota_total SELECT COALESCE(SUM(size),0) FROM assets;
CREATE TRIGGER quota_INSERT AFTER INSERT ON assets
    BEGIN UPDATE quota_total SET bytes=bytes+NEW.size; END;
CREATE TRIGGER quota_DELETE AFTER DELETE ON assets
    BEGIN UPDATE quota_total SET bytes=bytes-OLD.size; END;
CREATE TRIGGER quota_UPDATE AFTER UPDATE OF size ON assets
    BEGIN UPDATE quota_total SET bytes=bytes+NEW.size-OLD.size; END;";

fn limits(db: &Db, owner: &str) -> Result<(u64, u64)> {
    if !found(
        db,
        "SELECT 1 FROM sqlite_master WHERE name='site_quotas'",
        [],
    )? {
        return Ok((0, 0));
    }
    if let Some(pair) = db
        .query_row(
            "SELECT storage_bytes,file_bytes FROM site_quotas WHERE user_id=?",
            [owner],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
    {
        return Ok(pair);
    }
    if !found(
        db,
        "SELECT 1 FROM site_accounts WHERE user_id=?1 AND home_workspace<>''
         UNION ALL SELECT 1 FROM site_local_accounts WHERE user_id=?1",
        [owner],
    )? {
        return Ok((0, 0));
    }
    Ok(db
        .query_row(
            "SELECT storage_bytes,file_bytes FROM site_settings WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or((500 << 20, 100 << 20)))
}

fn owner(db: &Db, wid: &str) -> Result<String> {
    let id = if wid.is_empty() {
        maybe(db, OWNER, [])?
    } else {
        maybe(db, "SELECT owner FROM workspaces WHERE id=?", [wid])?
    };
    id.filter(|v: &String| !v.is_empty())
        .ok_or_else(|| err(404, "工作空间不存在"))
}

/// Owner cap for the authenticated upload hint. Zero means unbounded.
pub fn file_limit(primary: &Site, site: &Site) -> Result<u64> {
    tx(&mut *primary.db()?, false, |db| {
        Ok(limits(db, &owner(db, &site.id)?)?.1)
    })
}

fn stores(root: &Path, db: &Db, owner: Option<&str>) -> Result<Vec<(String, PathBuf)>> {
    let mut folders = vec![];
    if let Some(first) = maybe::<String>(db, OWNER, [])? {
        if owner.is_none_or(|id| id == first) {
            folders.push((first, root.join("files")));
        }
    }
    let base = root.join("workspaces");
    let rows = if let Some(id) = owner {
        all(db, "SELECT owner,id FROM workspaces WHERE owner=?", [id])?
    } else {
        all(db, "SELECT owner,id FROM workspaces", [])?
    };
    for row in rows {
        let wid = row["id"].s();
        need(ident(wid) && !base.is_symlink() && !base.join(wid).is_symlink())?;
        folders.push((row["owner"].s().to_owned(), base.join(wid).join("files")));
    }
    Ok(folders)
}

fn index(folder: &Path) -> Result<Db> {
    let path = folder.join("notebook.sqlite3");
    ensure(
        !folder.is_symlink()
            && !folder.join("uploads").is_symlink()
            && !path.is_symlink()
            && path.is_file(),
        503,
        "附件存储不可用",
    )?;
    connect(&path)
}

fn indexed(db: &Db) -> Result<bool> {
    found(
        db,
        "SELECT 1 FROM sqlite_master WHERE name='quota_parts'",
        [],
    )
}

// A shallow inventory on upgrade. Never open or traverse published blobs.
fn legacy_parts(folder: &Path) -> Result<Vec<(String, String)>> {
    let mut parts = Vec::new();
    for user in fs::read_dir(folder.join("uploads"))? {
        let user = user?;
        let name = user.file_name();
        let Some(name) = name.to_str().filter(|v| ident(v)) else {
            continue;
        };
        if !user.file_type()?.is_dir() {
            continue;
        }
        for part in fs::read_dir(user.path())? {
            let part = part?;
            let file = part.file_name();
            let Some(fp) = file
                .to_str()
                .and_then(|v| v.strip_suffix(".part"))
                .filter(|v| hex64(v))
            else {
                continue;
            };
            if part.file_type()?.is_file() {
                parts.push((name.to_string(), fp.to_string()));
            }
        }
    }
    Ok(parts)
}

fn prepare(folder: &Path, db: &mut Db) -> Result<()> {
    if !indexed(db)? {
        tx(db, true, |db| {
            db.execute_batch(COUNTERS)?;
            for (user, fp) in legacy_parts(folder)? {
                db.execute("INSERT INTO quota_parts VALUES(?,?)", [user, fp])?;
            }
            Ok(())
        })?;
    }
    Ok(())
}

fn measure(folder: &Path, db: &Db, current: Option<&Path>, sweep: bool) -> Result<(u64, u64)> {
    let (used, pending) = if indexed(db)? {
        let mut stmt = db.prepare("SELECT uploader,fp FROM quota_parts")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        (scalar(db, "SELECT bytes FROM quota_total", [])?, rows)
    } else {
        (
            scalar(db, "SELECT COALESCE(SUM(size),0) FROM assets", [])?,
            legacy_parts(folder)?,
        )
    };
    let mut partial = 0u64;
    for (user, fp) in pending {
        need(ident(&user) && hex64(&fp))?;
        let dir = folder.join("uploads").join(&user);
        need(!dir.is_symlink())?;
        let path = dir.join(format!("{fp}.part"));
        if Some(path.as_path()) == current {
            continue; // total replaces these bytes, it is not added to them
        }
        match fs::symlink_metadata(&path) {
            Ok(info) => {
                ensure(info.is_file(), 400, "上传目录无效")?;
                if sweep
                    && info
                        .modified()?
                        .elapsed()
                        .is_ok_and(|d| d.as_secs() > 7 * 86400)
                {
                    fs::remove_file(path)?;
                } else {
                    // A crash between the hard-link commit and unlink may
                    // leave two names for the same already charged blob.
                    if info.nlink() == 1
                        || !found(db, "SELECT 1 FROM completed WHERE fingerprint=?", [&fp])?
                    {
                        partial = partial.saturating_add(info.len());
                    }
                    continue;
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
        if sweep {
            db.execute(
                "DELETE FROM quota_parts WHERE uploader=? AND fp=?",
                [user, fp],
            )?;
        }
    }
    Ok((used, partial))
}

/// Read-only admin view in one registry pass. Never acquire the owner lock
/// while reading team metadata for the dashboard.
pub fn usage_all(root: &Path, db: &Db) -> Result<HashMap<String, (u64, u64)>> {
    let mut result = HashMap::new();
    for (owner, folder) in stores(root, db, None)? {
        let (u, p) = measure(&folder, &index(&folder)?, None, false)?;
        let entry = result.entry(owner).or_insert((0u64, 0u64));
        entry.0 = entry.0.saturating_add(u);
        entry.1 = entry.1.saturating_add(p);
    }
    Ok(result)
}

pub struct Quota {
    db: Db,
    folder: PathBuf,
    storage: u64,
    single: u64,
    stores: Vec<PathBuf>,
}

/// BEGIN IMMEDIATE on a separate empty SQLite file is the cross-process
/// mutex. Hold it only during local disk work, never while receiving bytes
/// or acquiring a team writer. MCP may already hold that writer.
pub fn locked<T>(primary: &Site, site: &Site, work: impl FnOnce(&Quota) -> Result<T>) -> Result<T> {
    let account = owner(&*primary.db()?, &site.id)?;
    let uploads = primary.root.join("files/uploads");
    need(!primary.root.join("files").is_symlink() && !uploads.is_symlink())?;
    let lock = uploads
        .canonicalize()?
        .join(format!(".quota-{}.sqlite3", digest(&account)));
    let mut guard = Db::open_with_flags(
        lock,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    guard.busy_timeout(Duration::from_secs(10))?;
    tx(&mut guard, true, |_| {
        let mut db = primary.db()?;
        let (storage, single, stores) = tx(&mut db, false, |db| {
            ensure(owner(db, &site.id)? == account, 409, "工作空间已变更")?;
            let (storage, single) = limits(db, &account)?;
            let stores = if storage == 0 {
                vec![]
            } else {
                stores(&primary.root, db, Some(&account))?
                    .into_iter()
                    .map(|(_, path)| path)
                    .collect()
            };
            Ok((storage, single, stores))
        })?;
        drop(db);
        let folder = site.root.join("files");
        let mut db = index(&folder)?;
        prepare(&folder, &mut db)?;
        work(&Quota {
            db,
            folder,
            storage,
            single,
            stores,
        })
    })
}

impl Quota {
    fn check(&self, total: u64, path: Option<&Path>, data: Option<&[u8]>) -> Result<()> {
        ensure(
            self.single == 0 || total <= self.single,
            413,
            "单个附件超过此工作空间的大小上限",
        )?;
        if self.storage == 0 {
            if path.is_some_and(|p| !p.exists()) {
                measure(&self.folder, &self.db, path, true)?;
            }
            return Ok(());
        }
        let mut used = 0u64;
        for folder in &self.stores {
            let (u, p) = if folder == &self.folder {
                measure(folder, &self.db, path, true)?
            } else {
                let mut db = index(folder)?;
                prepare(folder, &mut db)?;
                measure(folder, &db, path, true)?
            };
            used = used.saturating_add(u).saturating_add(p);
        }
        if used.saturating_add(total) > self.storage {
            // Only full, verified input can prove a duplicate. A fingerprint
            // alone must not grant another uploader access to a stored file.
            let duplicate = if let Some(data) = data {
                found(
                    &self.db,
                    "SELECT 1 FROM assets WHERE id=? AND size=?",
                    params![digest(data), total],
                )?
            } else {
                false
            };
            ensure(duplicate, 413, "工作空间所有者的附件存储配额不足")?;
        }
        Ok(())
    }
    pub fn single(&self, bytes: &[u8]) -> Result<()> {
        self.check(bytes.len() as u64, None, Some(bytes))
    }
    fn key<'a>(&self, path: &'a Path) -> Result<[&'a str; 2]> {
        let dir = path.parent().ok_or_else(invalid)?;
        let user = dir
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(invalid)?;
        let fp = path
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or_else(invalid)?;
        need(
            ident(user)
                && hex64(fp)
                && dir.parent() == Some(&self.folder.join("uploads"))
                && path.extension().is_some_and(|v| v == "part")
                && !dir.is_symlink()
                && !path.is_symlink(),
        )?;
        Ok([user, fp])
    }
    pub fn partial<T>(
        &self,
        path: &Path,
        total: u64,
        bytes: &[u8],
        write: impl FnOnce() -> Result<T>,
    ) -> Result<T> {
        let key = self.key(path)?;
        let whole = (bytes.len() as u64 == total && !path.try_exists()?).then_some(bytes);
        self.check(total, Some(path), whole)?;
        // Commit the path before appending, so a crash cannot hide any bytes.
        self.db
            .execute("INSERT OR IGNORE INTO quota_parts VALUES(?,?)", key)?;
        let result = write();
        if !path.try_exists()? {
            self.db
                .execute("DELETE FROM quota_parts WHERE uploader=? AND fp=?", key)?;
        }
        result
    }
    pub fn cancel(&self, path: &Path) -> Result<J> {
        let key = self.key(path)?;
        match fs::remove_file(path) {
            Ok(()) => (),
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
        self.db
            .execute("DELETE FROM quota_parts WHERE uploader=? AND fp=?", key)?;
        Ok(json!({"offset":0}))
    }
}
