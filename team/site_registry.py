"""Read the site identities and membership state maintained by Rust."""

from .access import identify, identify_federated
from .core import Actor, Problem, digest, need, now


def enabled(db, user):
    need(not db.execute(
        "SELECT 1 FROM site_bans WHERE user_id=?1 UNION ALL "
        "SELECT 1 FROM site_accounts WHERE user_id=?1 AND disabled!=0", (user,)
    ).fetchone(), "账号不可用", 401)


def identity(db, token):
    return identity_by_sid(db, digest(token)) if token else None


def identity_by_sid(db, sid):
    return db.execute(
        """SELECT s.user AS id,s.sid,COALESCE(a.username,u.username) AS username,
           COALESCE(a.name,u.name) AS name,a.home_workspace AS home,
           u.kind='owner' AND u.disabled=0 AS siteAdmin
           FROM sessions s LEFT JOIN site_accounts a ON a.user_id=s.user
           LEFT JOIN users u ON u.id=s.user
           WHERE s.sid=? AND s.expires>? AND s.share=''
           AND (a.disabled=0 OR (a.user_id IS NULL AND u.disabled=0 AND u.kind!='anonymous'))
           AND NOT EXISTS(SELECT 1 FROM site_bans WHERE user_id=s.user)""",
        (sid, now()),
    ).fetchone()


def child_actor(site, db, root_token, local_token):
    with site.primary.db() as main:
        person = identity(main, root_token)
        if local_token and not (person and person["home"]):
            try:
                u = identify(db, local_token)
            except Problem as error:
                if error.status != 401:
                    raise
            else:
                enabled(main, u.id)
                cut = main.execute("SELECT stamp FROM site_session_floors WHERE user_id=?", (u.id,)).fetchone()
                if cut:
                    need(db.execute("SELECT 1 FROM sessions WHERE sid=? AND issued>?", (u.sid, cut[0])).fetchone(),
                         "请重新登录", 401)
                return u
    need(person, "请先登录", 401)
    return identify_federated(db, Actor(person["id"], person["name"], "member", person["sid"]))
