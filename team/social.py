"""Deliver task results to the owner's inbox."""

from .core import load, now, uid

NOTIFY_KEYS = {
    "mention": "mentions",
    "assigned": "mentions",
    "reply": "replies",
    "comment": "comments",
    "suggestion": "comments",
    "accepted": "comments",
    "rejected": "comments",
    "edited": "edits",
    "reminder": "reminders",
    "request": "requests",
    "shared": "requests",
    "agent": "agents",
}
DEFAULT_NOTIFY_PREFS = {
    "mentions": True,
    "replies": True,
    "comments": True,
    "edits": True,
    "reminders": True,
    "requests": True,
    "agents": True,
}


def notify(db, pid, sender, recipients, kind, cid=None, msg="", due=0, chat=None):
    pref_key = NOTIFY_KEYS.get(kind)
    for other in set(recipients):
        if kind == "edited":
            prior = db.execute(
                "SELECT id FROM inbox WHERE user=? AND sender=? AND pid=? AND kind='edited' AND seen=0 AND archived=0 AND created>?",
                (other, sender, pid, now() - 300000),
            ).fetchone()
            if prior:
                db.execute("UPDATE inbox SET created=? WHERE id=?", (now(), prior[0]))
                continue
        if not other or other == sender and kind != "reminder":
            continue
        row = db.execute(
            "SELECT prefs FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'", (other,)
        ).fetchone()
        if not row:
            continue
        if pref_key:
            uprefs = load(row[0]) if row[0] else {}
            nprefs = uprefs.get("notify") if isinstance(uprefs, dict) else None
            if isinstance(nprefs, dict) and nprefs.get(pref_key) is False:
                continue
        notice = uid()
        db.execute(
            "INSERT INTO inbox(id,user,pid,cid,sender,kind,created,due,msg) VALUES(?,?,?,?,?,?,?,?,?)",
            (notice, other, pid, cid, sender, kind, now(), due, msg),
        )
        if chat:
            db.execute("INSERT INTO job_notices VALUES(?,?)", (notice, chat))
