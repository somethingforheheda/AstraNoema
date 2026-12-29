//! Manual account audit. Use the quota ledger and persisted references, never
//! read a file's contents or project a name/path to the caller.
use super::{index, limits, measure, stores};
use crate::{common::*, files::location, site::Site};
use rusqlite::OpenFlags;

// Shared contract with team/storage_audit.py. The current page also has a
// version row, so require agreement and only count older rows as history.
// Categories are bit flags (1 current, 2 trashed, 4 history). A dangling
// reference invalidates the attribution of that file (8 -> unverified).
const EDGES: &str = "
WITH RECURSIVE placement(id,trashed,depth) AS (
    SELECT id,trash,0 FROM pages WHERE parent IS NULL OR parent=''
    UNION ALL
    SELECT p.id,p.trash OR parent.trashed,parent.depth+1
    FROM placement parent JOIN pages p ON p.parent=parent.id WHERE parent.depth<140
), edges AS (
    SELECT r.asset,r.pid,
        CASE WHEN live.id IS NULL OR live.trashed IS NULL OR h.rev IS NULL THEN 8
             WHEN live.trashed THEN 2 ELSE 1 END AS category
    FROM refs r LEFT JOIN pages p ON p.id=r.pid
    LEFT JOIN placement live ON live.id=r.pid
    LEFT JOIN version_refs h ON h.pid=r.pid AND h.asset=r.asset AND h.rev=p.rev
    UNION ALL
    SELECT h.asset,h.pid,
        CASE WHEN live.id IS NULL OR p.rev IS NULL OR h.rev IS NULL OR h.rev>p.rev
               OR typeof(v.data)!='blob' OR length(v.data)=0 THEN 8
             WHEN h.rev<p.rev THEN 4
             WHEN r.pid IS NULL THEN 8 ELSE 0 END
    FROM version_refs h LEFT JOIN pages p ON p.id=h.pid
    LEFT JOIN placement live ON live.id=h.pid
    LEFT JOIN versions v ON v.kind='pages' AND v.id=h.pid AND v.rev=h.rev
    LEFT JOIN refs r ON r.pid=h.pid AND r.asset=h.asset
)
SELECT asset,CASE WHEN MAX(category)=8 THEN 0
                  ELSE MAX(category=1)+2*MAX(category=2)+4*MAX(category=4) END,
       COALESCE(MIN(pid)<>MAX(pid),0)
FROM edges GROUP BY asset
";

type References = HashMap<String, (usize, bool)>;

fn references(primary: &Site, db: &Db, folder: &Path) -> Result<References> {
    fn read(source: &Db) -> Result<References> {
        need(scalar::<i64>(source, "PRAGMA user_version", [])? == 0)?;
        let mut stmt = source.prepare(EDGES)?;
        let refs = stmt
            .query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(refs)
    }
    let root = folder.parent().ok_or_else(invalid)?;
    if root == primary.root {
        return read(db);
    }
    // SQLite NOFOLLOW checks ancestors too (e.g. /var on macOS). Resolve
    // only the trusted data root. Keep every component below it, including
    // workspaces/<id>, subject to NOFOLLOW at the moment SQLite opens it.
    need(!primary.root.is_symlink() && !root.is_symlink())?;
    let child_path = root.strip_prefix(&primary.root).map_err(|_| invalid())?;
    let file = primary
        .root
        .canonicalize()?
        .join(child_path)
        .join("team.sqlite3");
    need(!file.is_symlink() && file.is_file())?;
    let child = Db::open_with_flags(
        file,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NOFOLLOW
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    child.busy_timeout(Duration::from_secs(3))?;
    child.execute_batch("PRAGMA trusted_schema=OFF")?;
    read(&child)
}

#[derive(Default)]
struct Breakdown {
    bytes: [u64; 8],
    within: u64,
    incomplete: bool,
}

impl Breakdown {
    fn unknown(used: u64) -> Self {
        let mut bytes = [0; 8];
        bytes[0] = used;
        Self {
            bytes,
            within: 0,
            incomplete: true,
        }
    }
}

fn breakdown(primary: &Site, db: &Db, folder: &Path, index: &Db, used: u64) -> Result<Breakdown> {
    if scalar::<i64>(index, "PRAGMA user_version", [])? != 0 {
        return Ok(Breakdown::unknown(used));
    }
    let Ok(mut refs) = references(primary, db, folder) else {
        return Ok(Breakdown::unknown(used));
    };
    let mut out = Breakdown::default();
    let mut stmt = index.prepare("SELECT id,size,path FROM assets")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let key: String = row.get(0)?;
        let size: u64 = row.get(1)?;
        let path: String = row.get(2)?;
        let reference = refs.remove(&key);
        out.incomplete |= matches!(reference, Some((0, _)));
        let (mut mask, shared) = reference.unwrap_or((0, false));
        let present = location(folder, &key, &path)
            .ok()
            .and_then(|v| v.symlink_metadata().ok())
            .is_some_and(|info| info.is_file() && info.len() == size);
        if !present {
            mask = 0;
            out.incomplete = true;
        }
        out.bytes[mask] = out.bytes[mask].saturating_add(size);
        if matches!(mask, 1 | 2 | 4) && shared {
            out.within = out.within.saturating_add(size);
        }
    }
    if out.bytes.iter().copied().try_fold(0u64, u64::checked_add) != Some(used) {
        // Preserve the existing quota even on an inconsistent index.
        return Ok(Breakdown::unknown(used));
    }
    out.incomplete |= !refs.is_empty();
    Ok(out)
}

/// No owner lock, quota preparation or cleanup on a read.
pub fn audit_storage(primary: &Site, db: &Db, owner: &str) -> Result<J> {
    let workspaces = stores(&primary.root, db, Some(owner))?;
    let mut totals = [0u64; 8];
    let mut within = 0u64;
    let mut partial = 0u64;
    let mut incomplete = 0;
    for (_, folder) in &workspaces {
        let mut index = index(folder)?;
        index.execute_batch("PRAGMA query_only=ON")?;
        let (parts, pending) = tx(&mut index, false, |assets| {
            let (used, pending) = measure(folder, assets, None, false)?;
            Ok((breakdown(primary, db, folder, assets, used)?, pending))
        })?;
        partial = partial.saturating_add(pending);
        within = within.saturating_add(parts.within);
        incomplete += usize::from(parts.incomplete);
        for (bucket, bytes) in totals.iter_mut().zip(parts.bytes) {
            *bucket = bucket.saturating_add(bytes);
        }
    }
    let used = totals
        .iter()
        .copied()
        .try_fold(0u64, u64::checked_add)
        .ok_or_else(internal)?;
    Ok(json!({
        "workspaces":workspaces.len(),
        "storageBytes":limits(db,owner)?.0,
        "usedBytes":used,
        "partialBytes":partial,
        "currentBytes":totals[1]+totals[3]+totals[5]+totals[7],
        "trashBytes":totals[2]+totals[6],
        "historyBytes":totals[4],
        "unverifiedBytes":totals[0],
        "incompleteWorkspaces":incomplete,
        "shared":{
            "sameCategoryBytes":within,
            "currentTrashBytes":totals[3],
            "currentHistoryBytes":totals[5],
            "trashHistoryBytes":totals[6],
            "allBytes":totals[7]
        }
    }))
}
