"""Behavioral contract shared by the native HTTP service and the ASGI app."""

import re
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from conftest import PW, add, connect, post, public


DEFAULTS = dict(storageBytes=500 << 20, fileBytes=100 << 20, workspaceLimit=3)


def action(client, op, actor="", expected=200, **body):
    response = client.post("/api/site", json=dict(action=op, **body), headers={"X-Actor": actor} if actor else {})
    assert response.status_code == expected, (op, response.status_code)
    return response.json()


def mode(client, path=""):
    response = client.get(path + "/mode.json")
    assert response.status_code == 200
    return response.json()


def policy(admin, registration):
    actor = mode(admin)["actor"]["id"]
    action(admin, "admin-settings", actor, registration=registration)
    return actor


def challenge(client):
    question = action(client, "challenge")
    assert question["image"].startswith("data:image/png;base64,")
    assert "answer" not in question
    return dict(challengeId=question["challengeId"], answer=str(sum(map(int, re.findall(r"\d+", question["alternative"])))))


def signup(client, login):
    result = action(client, "register", username=login, password=PW, **challenge(client))
    assert result["ok"] is True
    assert re.fullmatch(r"/w/[a-z0-9]+/", result["redirect"])
    return result["redirect"][:-1]


def test_default_policy_and_single_use_questions(server):
    app, admin, primary = server
    guest = connect(app)
    assert mode(guest)["registration"] == "invite"
    assert not mode(guest).get("siteAdmin")
    action(guest, "challenge", expected=403)
    assert mode(admin)["siteAdmin"]
    owner = policy(admin, "open")
    action(admin, "challenge", expected=409)
    status = action(admin, "admin-overview", owner)
    assert status["defaults"] == DEFAULTS
    assert status["stats"]["users"] == 1
    question = challenge(guest)
    for answer in ("wrong", question["answer"]):
        action(guest, "register", expected=422, username="new", password=PW,
               challengeId=question["challengeId"], answer=answer)
    old_question = challenge(guest)
    policy(admin, "closed")
    action(guest, "register", expected=403, username="new", password=PW, **old_question)
    code = post(admin, "invite", kind="member")["code"]
    post(guest, "join", 403, username="new", password=PW, invite=code)
    policy(admin, "invite")
    post(guest, "join", username="new", password=PW, invite=code)
    with primary.db() as db:
        assert not db.execute("SELECT 1 FROM site_accounts").fetchone()
        assert not db.execute("SELECT 1 FROM workspaces").fetchone()


def test_self_registration_creates_an_isolated_owner_not_a_site_member(server):
    app, admin, primary = server
    original = post(admin, "sync")
    owner = policy(admin, "open")
    first, second = connect(app), connect(app)
    homes = [signup(first, "alpha.signup"), signup(second, "beta.signup")]
    ids = []
    for i, client in enumerate((first, second)):
        home = homes[i]
        root, child = mode(client), mode(client, home)
        assert "actor" not in root and root["siteHome"] == home + "/"
        assert not child.get("siteAdmin") and child["maxFile"] == 100 << 20
        user = child["actor"]
        ids.append(user["id"])
        assert user["kind"] == "owner" and root["siteActor"]["id"] == user["id"]
        data = post(client, "sync", path=home)
        assert [w["url"] for w in data["workspaces"]] == [home + "/"]
        assert not set(data["doc"]["pages"]).intersection(original["doc"]["pages"])
        assert [u["id"] for u in data["people"]] == [user["id"]]
        action(client, "admin-overview", user["id"], 403)
        post(client, "me", 401)
        post(client, "sync", 401, homes[1 - i])
        post(admin, "sync", 401, home)
        # Neither workspaces nor personal credentials are copied to the owner's site.
        with primary.manager.resolve(home[3:]).db() as db:
            assert db.execute("SELECT count(*) FROM users").fetchone()[0] == 1
            assert not db.execute("SELECT 1 FROM users WHERE verifier IS NOT NULL OR salt IS NOT NULL").fetchone()
            for table in ("providers", "chats", "apikeys", "mcp_grants"):
                assert not db.execute(f"SELECT 1 FROM {table}").fetchone()
    assert len(set(ids + [owner])) == 3
    assert post(admin, "sync")["doc"] == original["doc"]
    assert [p["id"] for p in post(admin, "members")["people"]] == [owner]
    with primary.db() as db:
        assert db.execute("SELECT count(*) FROM users").fetchone()[0] == 1
    report = action(admin, "admin-overview", owner)
    assert report["stats"]["users"] == report["stats"]["active"] == report["stats"]["workspaces"] == 3
    assert not any(k in str(report) for k in ("verifier", "salt", "password", "欢迎使用星念笔记", "欢迎使用星念", "欢迎使用无界笔记"))


def test_site_identity_distinguishes_self_on_invitations_without_listing_other_accounts(server):
    app, admin, _ = server
    policy(admin, "open")
    first, second = connect(app), connect(app)
    mine, theirs = signup(first, "personal.alpha"), signup(second, "personal.beta")
    post(first, "me", path=mine, name="同名样例")
    post(second, "me", path=theirs, name="同名样例")
    for client, destination, username in [
        (first, theirs, "personal.alpha"),
        (second, mine, "personal.beta"),
        (admin, mine, "owner"),
    ]:
        cfg = mode(client, destination)
        assert "actor" not in cfg
        assert cfg["siteActor"]["username"] == username
        assert set(cfg["siteActor"]) == {"username", "name", "id"}
        assert "siteActor" not in mode(connect(app), destination)


def test_competing_signups_and_workspace_limit_are_transactional(server):
    app, admin, primary = server
    owner = policy(admin, "open")
    clients = [connect(app), connect(app)]
    questions = list(map(challenge, clients))
    gate = Barrier(2)

    def compete(i):
        gate.wait(10)
        return clients[i].post("/api/site", json=dict(action="register", username=["same", "Same"][i],
                                                       password=PW, **questions[i]))

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(compete, [0, 1]))
    assert sorted(r.status_code for r in results) == [200, 409]
    i = next(i for i, res in enumerate(results) if res.status_code == 200)
    winner = clients[i]
    home = results[i].json()["redirect"][:-1]
    assert len(list((primary.root / "workspaces").iterdir())) == 1
    account = mode(winner)["siteActor"]["id"]
    second = post(winner, "workspace-create", path=home, name="Next")["url"][:-1]
    other = clients[1 - i]
    post(other, "login", username="same", password=PW)

    def more(pair):
        c, space = pair
        gate.wait(10)
        return c.post(space + "/api/team", json=dict(action="workspace-create", name="Extra"))

    with ThreadPoolExecutor(max_workers=2) as pool:
        attempted = list(pool.map(more, [(winner, home), (other, second)]))
    assert sorted(r.status_code for r in attempted) == [200, 422]
    assert len(list((primary.root / "workspaces").iterdir())) == 3
    with primary.db() as db:
        assert db.execute("SELECT COUNT(*) FROM workspaces WHERE owner=?", (account,)).fetchone()[0] == 3
    action(admin, "admin-quota", owner, user=account, quota=dict(DEFAULTS, workspaceLimit=4))
    post(winner, "workspace-create", path=home, name="One more")
    action(admin, "admin-quota", owner, user=account, quota=None)
    post(winner, "workspace-create", 422, home, name="Cannot fit")
    assert len(post(winner, "sync", path=home)["workspaces"]) == 4


def test_disable_and_restore_do_not_revive_sessions_or_notes_from_other_spaces(server):
    app, admin, _ = server
    owner = policy(admin, "open")
    u, peer = connect(app), connect(app)
    home = signup(u, "student")
    account = mode(u)["siteActor"]["id"]
    post(peer, "login", username="student", password=PW)
    pages = post(u, "sync", path=home)["doc"]["pages"]
    sessions = post(u, "members", path=home)["sessions"]
    assert len(sessions) == 2 and sum(s["current"] for s in sessions) == 1
    post(u, "revoke-session", path=home, id=next(s["id"] for s in sessions if not s["current"]))
    post(peer, "me", 401, home)
    action(admin, "admin-ban", owner, user=account, banned=True)
    post(u, "me", 401, home)
    post(peer, "login", 401, username="student", password=PW)
    action(admin, "admin-ban", owner, user=account, banned=False)
    post(u, "me", 401, home)
    assert post(peer, "login", username="student", password=PW)["redirect"] == home + "/"
    assert post(peer, "sync", path=home)["doc"]["pages"] == pages


def test_new_password_follows_account_and_home_cannot_become_orphaned(server):
    app, admin, _ = server
    policy(admin, "open")
    u, peer = connect(app), connect(app)
    home = signup(u, "owner.two")
    info = post(u, "me", path=home)
    post(u, "workspace-delete", 409, home, confirm=info["workspace"]["name"])
    second = post(u, "workspace-create", path=home, name="Another")["url"][:-1]
    post(peer, "login", username="owner.two", password=PW)
    post(u, "password", path=second, old=PW, password=PW + "-updated")
    post(peer, "sync", 401, home)
    post(u, "workspace-delete", path=home, confirm=info["workspace"]["name"])
    assert mode(u)["siteHome"] == second + "/"
    post(u, "logout", path=second)
    post(peer, "login", 401, username="owner.two", password=PW)
    result = post(peer, "login", username="owner.two", password=PW + "-updated")
    assert result["redirect"] == second + "/"


def test_public_share_does_not_register_or_join_and_activation_requires_invitation(server):
    app, admin, primary = server
    owner = policy(admin, "open")
    pid = next(iter(post(admin, "sync")["doc"]["pages"]))
    guest, path, snapshot = public(app, admin, pid)
    cfg = mode(guest, path)
    assert cfg["registration"] == "open" and cfg["public"] and not snapshot["canCreate"]
    assert not any(k in cfg for k in ("siteActor", "siteHome", "siteAdmin"))
    u = connect(app)
    home = signup(u, "guest.two")
    actor = mode(u)["siteActor"]["id"]
    action(u, "accept", actor, 410, workspace="", invite="closed")
    post(u, "sync", 401)
    policy(admin, "closed")
    invite = post(admin, "invite", kind="guest", page=pid, role=1)["code"]
    result = action(u, "accept", actor, workspace="", invite=invite)
    assert result["redirect"] == "/#/" + pid
    action(u, "accept", actor, 410, workspace="", invite=invite)
    shared = post(u, "sync")
    assert shared["user"]["kind"] == "guest" and list(shared["doc"]["pages"]) == [pid]
    assert shared["user"]["id"] == actor
    assert mode(u, home)["actor"]["kind"] == "owner"
    assert mode(u)["actor"]["id"] != owner
    with primary.db() as db:
        assert db.execute("SELECT verifier FROM users WHERE id=?", (actor,)).fetchone()[0] is None


def test_site_identity_can_accept_invite_to_child_and_never_joins_by_name(server):
    app, admin, _ = server
    policy(admin, "open")
    high = post(admin, "workspace-create", name="Shared")["id"]
    path = "/w/" + high
    old = connect(app)
    code = post(admin, "invite", path=path, kind="member")["code"]
    post(old, "join", path=path, invite=code, username="shared.name", password=PW)
    new = connect(app)
    home = signup(new, "shared.name")
    actor = mode(new)["siteActor"]["id"]
    post(new, "sync", 401, path)
    fresh = post(admin, "invite", path=path, kind="member")["code"]
    action(new, "accept", actor, 409, workspace=high, invite=fresh)
    assert [w["url"] for w in post(new, "sync", path=home)["workspaces"]] == [home + "/"]
    other = connect(app)
    signup(other, "different")
    uid = mode(other)["siteActor"]["id"]
    action(other, "accept", uid, workspace=high, invite=fresh)
    assert post(other, "sync", path=path)["user"]["id"] == uid
    assert post(old, "sync", path=path)["user"]["id"] not in (actor, uid)


def test_grant_from_invite_form_does_not_replace_a_concurrent_member_update(server):
    app, admin, _ = server
    peer = add(app, admin, "collaborator")
    member = mode(peer)["actor"]["id"]
    page = next(iter(post(admin, "sync")["doc"]["pages"]))
    post(admin, "grant", page=page, target=member, role=4)
    post(admin, "grant", 409, page=page, target=member, role=1, onlyIfAbsent=True)
    assert post(peer, "sync")["roles"][page] == 4
    post(admin, "grant", page=page, target=member, role=1)
    assert post(peer, "sync")["roles"][page] == 1

def test_stale_membership_changes_do_not_override_concurrent_permissions(server):
    app, admin, _ = server
    user = add(app, admin, "member")
    member = mode(user)["actor"]["id"]
    space = post(admin, "space", name="Scoped space", visibility="open", role=1)["id"]
    args = dict(id=space, user=member)
    post(admin, "membership", **args, role=4)
    before_join = post(user, "sync")
    post(user, "join-space", id=space)
    after_join = post(user, "sync")
    assert next(s for s in after_join["spaces"] if s["id"] == space)["role"] == 4
    assert after_join["access"] == before_join["access"]
    post(admin, "membership", 409, **args, role=1, expectedRole=0)
    post(admin, "membership", 409, **args, role=0, expectedRole=2)
    post(admin, "membership", 422, **args, role=1, expectedRole="4")
    assert next(s for s in post(user, "me")["spaces"] if s["id"] == space)["role"] == 4
    post(admin, "membership", **args, role=2, expectedRole=4)
    assert next(s for s in post(user, "me")["spaces"] if s["id"] == space)["role"] == 2

def test_management_checks_session_switch_before_authorization(server):
    app, admin, _ = server
    owner = policy(admin, "open")
    account = connect(app)
    signup(account, "different.name")
    actor = mode(account)["siteActor"]["id"]
    action(admin, "admin-overview", expected=403)
    for current, former in [(admin, actor), (account, owner)]:
        data = action(current, "admin-overview", former, 401)
        assert "账号已切换" in data["error"]
    action(account, "admin-overview", actor, 403)
    action(admin, "admin-overview", owner)


def test_neon_accept_copies_only_portable_profile_and_keeps_notification_choices(server):
    import base64
    from team.portraits import RGB_BYTES

    app, admin, _ = server
    peer = add(app, admin, "profile.member")
    ident = mode(peer)["actor"]["id"]
    photo = post(peer, "portrait-save", previous="", portrait="photo",
                 pixels=base64.b64encode(bytes([42]) * RGB_BYTES).decode())["portrait"]
    post(peer, "notify-prefs", prefs={"mentions": False, "replies": False})
    post(peer, "sidebar-save", version=0, tabs=[dict(id="private", name="Mine", sections=[], shortcuts=[])])
    ws = post(admin, "workspace-create", name="Shared")["id"]
    path = "/w/" + ws
    invite = post(admin, "invite", path=path, kind="member")["code"]
    action(peer, "accept", ident, workspace=ws, invite=invite)
    profile = post(peer, "me", path=path)
    assert profile["user"]["portrait"] == photo
    image = dict(user=ident, portrait=photo)
    assert post(peer, "portrait-photo", path=path, **image) == post(peer, "portrait-photo", **image)
    assert not post(peer, "sync", path=path)["sidebar"]
    assert not profile["notifyPrefs"]["mentions"] and not profile["notifyPrefs"]["replies"]
    post(peer, "notify-prefs", path=path, prefs={"comments": False})
    prefs = post(peer, "me")["notifyPrefs"]
    assert not any(prefs[key] for key in ("mentions", "replies", "comments"))


def test_primary_account_password_from_joined_and_owned_workspaces(server):
    app, admin, site = server
    member = add(app, admin, "shareduser")
    uid = post(member, "me")["user"]["id"]
    shared = post(admin, "workspace-create", name="Invited")["id"]
    invited = "/w/" + shared
    invite = post(admin, "invite", path=invited, kind="member")["code"]
    action(member, "accept", uid, workspace=shared, invite=invite)
    personal = post(member, "workspace-create", name="Owned")["url"][:-1]
    password = PW
    for origin in (invited, personal):
        previous = connect(app)
        post(previous, "login", username="shareduser", password=password)
        post(member, "password", path=origin, old=password, password=password + "-new")
        password += "-new"
        for path in ("", invited, personal):
            assert post(member, "sync", path=path)["user"]["id"] == uid
        post(previous, "sync", 401)
    with site.manager.resolve(shared).db() as db:
        assert db.execute("SELECT verifier FROM users WHERE id=?", (uid,)).fetchone()[0] is None
    post(connect(app), "login", username="shareduser", password=password)


def test_workspace_local_registration_is_metered_without_attaching_by_username(server):
    app, admin, _ = server
    owner = mode(admin)["actor"]["id"]
    quota = dict(storageBytes=1 << 20, fileBytes=2048, workspaceLimit=1)
    action(admin, "admin-settings", owner, registration="invite", defaults=quota)
    primary = add(app, admin, "alex")
    prefix = post(admin, "workspace-create", name="Team")["url"][:-1]
    code = post(admin, "invite", path=prefix, kind="member")["code"]
    member = connect(app)
    post(member, "join", path=prefix, invite=code, username="alex", name="Alex Local", password=PW)
    uid = post(member, "me", path=prefix)["user"]["id"]
    report = action(admin, "admin-overview", owner, query="alex")
    assert report["total"] == 2
    local = next(x for x in report["users"] if x["id"] == uid)
    assert local["name"] == "Alex Local" and local["quota"] == quota
    own = post(member, "workspace-create", path=prefix, name="Own")["url"][:-1]
    post(member, "workspace-create", 422, path=prefix, name="Too many")
    post(member, "login", path=own, username="alex", password=PW)
    assert mode(member, own)["maxFile"] == 2048
    action(admin, "admin-storage-audit", owner, user=uid)
    action(admin, "admin-quota", owner, user=uid, quota=DEFAULTS)
    action(admin, "admin-ban", owner, user=uid, banned=True)
    for path in (prefix, own):
        post(member, "sync", 401, path=path)
    assert post(primary, "sync")["user"]["id"] != uid


def test_site_ban_revokes_published_and_general_shares_and_invitations_across_workspaces(server):
    from test_workspaces import _enable_general

    app, admin, site = server
    owner = mode(admin)["actor"]["id"]
    author = add(app, admin, "author")
    uid = post(author, "me")["user"]["id"]
    prefix = post(author, "workspace-create", name="Child")["url"][:-1]
    paths = []
    for path in ("", prefix):
        pid = post(author, "sync", path=path)["doc"]["home"]
        post(author, "link", path=path, page=pid, role=4)
        _enable_general(author, pid, path=path)
        post(author, "invite", path=path, page=pid, kind="guest")
        paths.append(path + "/s/" + post(author, "sharing", page=pid, path=path)["public"]["code"])
    guest = connect(app)
    for path in paths:
        assert guest.get(path + "/").status_code == 200
    post(admin, "disable", user=uid, disabled=False)
    assert post(author, "me")["user"]["id"] == uid
    for path in paths:
        assert guest.get(path + "/").status_code == 200
    action(admin, "admin-ban", owner, user=uid, banned=True)
    for workspace in (site, site.manager.resolve(prefix[3:])):
        with workspace.db() as db:
            for table in ("invites", "links", "web_links"):
                assert not db.execute("SELECT 1 FROM " + table + " WHERE creator=?", (uid,)).fetchone()
            assert not db.execute("SELECT 1 FROM sessions WHERE share<>''").fetchone()
    action(admin, "admin-ban", owner, user=uid, banned=False)
    for path in paths:
        assert guest.get(path + "/").status_code == 410
