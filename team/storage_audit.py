"""Manual, read-only attachment audit for a verified account.

One independent content store per owned workspace. Use the quota ledger and
the same persisted page / version reference indexes as downloads. No blob
contents, page bodies or user-supplied file names enter this report.
"""

import sqlite3
import stat
from contextlib import closing

import media_store

from .core import need
from .storage_quota import _index, _limits, _measure, _stores

# Keep in sync with storage_audit.rs. Tags are current=1, trash=2, history=4.
# The newest version records the current page as well. Count that edge only
# once, requiring both indexes to agree. Any broken edge (8) takes precedence.
_EDGES = """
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
"""


def _references(primary, db, folder):
    def read(source):
        if source.execute("PRAGMA user_version").fetchone()[0] != 0:
            return None
        return {key: (mask, shared) for key, mask, shared in source.execute(_EDGES)}

    if folder.parent == primary.root:
        return read(db)
    path = folder.parent / "team.sqlite3"
    if path.is_symlink() or not path.is_file():
        return None
    with closing(sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True, timeout=3)) as child:
        child.execute("PRAGMA trusted_schema=OFF")
        return read(child)


def _present(folder, key, relative, size):
    try:
        info = media_store.location(folder, key, relative).lstat()
        return stat.S_ISREG(info.st_mode) and info.st_size == size
    except (ValueError, TypeError, OSError):
        return False


def _breakdown(primary, db, folder, index, used):
    counts = [0] * 8
    within = 0
    try:
        refs = _references(primary, db, folder)
    except sqlite3.Error:
        refs = None
    if refs is None or index.execute("PRAGMA user_version").fetchone()[0] != 0:
        counts[0] = used
        return counts, 0, True

    incomplete = False
    for key, size, path in index.execute("SELECT id,size,path FROM assets"):
        need(isinstance(size, int) and size >= 0, "附件计量不可用", 503)
        mask, shared = refs.pop(key, (None, False))
        if mask == 0:
            incomplete = True
        if not _present(folder, key, path, size):
            mask = 0
            incomplete = True
        counts[mask or 0] += size
        if mask in (1, 2, 4) and shared:
            within += size
    if sum(counts) != used:
        # Never repair, reprice or ignore an inconsistent quota counter here.
        return [used] + [0] * 7, 0, True
    return counts, within, incomplete or bool(refs)


def audit_storage(primary, db, owner):
    """Return only account totals. Neither file nor workspace IDs are exposed."""
    totals = [0] * 8
    within = partial = workspaces = incomplete = 0
    for _, folder in _stores(primary, db, owner):
        with closing(_index(folder)) as index:
            index.execute("PRAGMA query_only=ON")
            index.execute("BEGIN")
            used, pending = _measure(folder, index, sweep=False)
            counts, shared, uncertain = _breakdown(primary, db, folder, index, used)
        workspaces += 1
        partial += pending
        within += shared
        incomplete += int(uncertain)
        for mask, value in enumerate(counts):
            totals[mask] += value

    return {
        "workspaces": workspaces,
        "storageBytes": _limits(db, owner)[0],
        "usedBytes": sum(totals),
        "partialBytes": partial,
        "currentBytes": totals[1] + totals[3] + totals[5] + totals[7],
        "trashBytes": totals[2] + totals[6],
        "historyBytes": totals[4],
        "unverifiedBytes": totals[0],
        "incompleteWorkspaces": incomplete,
        "shared": {
            "sameCategoryBytes": within,
            "currentTrashBytes": totals[3],
            "currentHistoryBytes": totals[5],
            "trashHistoryBytes": totals[6],
            "allBytes": totals[7],
        },
    }
