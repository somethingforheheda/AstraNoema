-- Site identities are separate from workspace members. A private workspace has
-- its own users and document database. Only explicit invitations create other memberships.
CREATE TABLE IF NOT EXISTS site_settings (
    id INTEGER PRIMARY KEY CHECK(id=1),
    registration TEXT NOT NULL DEFAULT 'invite' CHECK(registration IN ('closed','invite','open')),
    storage_bytes INTEGER NOT NULL DEFAULT 524288000,
    file_bytes INTEGER NOT NULL DEFAULT 104857600,
    workspace_limit INTEGER NOT NULL DEFAULT 3);
INSERT OR IGNORE INTO site_settings(id) VALUES(1);
CREATE TABLE IF NOT EXISTS site_accounts (
    user_id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    salt BLOB NOT NULL, verifier BLOB NOT NULL, scheme TEXT NOT NULL,
    home_workspace TEXT NOT NULL, created INTEGER NOT NULL, disabled INTEGER NOT NULL DEFAULT 0);
-- Independently invited child accounts remain local sign-ins. Their names
-- need not be unique across workspaces. Only the ID is a site-wide key.
CREATE TABLE IF NOT EXISTS site_local_accounts (
    user_id TEXT PRIMARY KEY, username TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS site_bans (user_id TEXT PRIMARY KEY, stamp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS site_quotas (
    user_id TEXT PRIMARY KEY, storage_bytes INTEGER NOT NULL, file_bytes INTEGER NOT NULL,
    workspace_limit INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS site_memberships (
    user_id TEXT NOT NULL, workspace TEXT NOT NULL, PRIMARY KEY(user_id,workspace));
CREATE INDEX IF NOT EXISTS site_memberships_workspace ON site_memberships(workspace);
CREATE INDEX IF NOT EXISTS workspaces_owner ON workspaces(owner);
CREATE INDEX IF NOT EXISTS site_accounts_registered ON site_accounts(created,user_id);
CREATE INDEX IF NOT EXISTS site_sessions_expire ON sessions(expires);

-- The ban survives workspace-local cookies. Unblocking never restores an old session.
CREATE TABLE IF NOT EXISTS site_session_floors (user_id TEXT PRIMARY KEY, stamp INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS site_ban_sessions AFTER INSERT ON site_bans BEGIN
    INSERT INTO site_session_floors(user_id,stamp) VALUES(NEW.user_id,NEW.stamp)
    ON CONFLICT(user_id) DO UPDATE SET stamp=MAX(stamp,excluded.stamp);
END;
-- Pre-registry workspaces may have independently invited members. Recheck them
-- for legacy identities only. Newly created spaces always have an owner index.
CREATE TABLE IF NOT EXISTS site_legacy_workspaces (workspace TEXT PRIMARY KEY);
INSERT OR IGNORE INTO site_legacy_workspaces(workspace)
    SELECT w.id FROM workspaces w WHERE NOT EXISTS
    (SELECT 1 FROM site_memberships m WHERE m.workspace=w.id AND m.user_id=w.owner);
