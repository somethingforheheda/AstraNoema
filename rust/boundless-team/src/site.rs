//! Workspaces share an origin, never a catalog, vault or SQLite connection.
use crate::{common::*, scope::Catalog};
use fernet::Fernet;
use std::{
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
};
pub const FILES_SQL:&str="
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS versions (rev INTEGER PRIMARY KEY AUTOINCREMENT, edited INTEGER NOT NULL,label TEXT NOT NULL, content BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS receipts(request_id TEXT PRIMARY KEY, rev INTEGER NOT NULL, fingerprint TEXT NOT NULL,result BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, media TEXT NOT NULL, created INTEGER NOT NULL, size INTEGER NOT NULL,path TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS completed(fingerprint TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id));";

// Connections are per workspace, never checked out twice, and may only
// reenter the idle list after a committed or rolled-back transaction.
type Idle = Arc<Mutex<Vec<Db>>>;
pub struct Lease {
    pool: Idle,
    limit: usize,
    db: Option<Db>,
}
impl std::ops::Deref for Lease {
    type Target = Db;
    fn deref(&self) -> &Db {
        self.db.as_ref().expect("active database lease")
    }
}
impl std::ops::DerefMut for Lease {
    fn deref_mut(&mut self) -> &mut Db {
        self.db.as_mut().expect("active database lease")
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if std::thread::panicking() {
            return;
        }
        if let Some(db) = self.db.take().filter(|d| d.is_autocommit()) {
            if let Ok(mut idle) = self.pool.lock() {
                if idle.len() < self.limit {
                    idle.push(db)
                }
            }
        }
    }
}

pub struct Site {
    pub root: PathBuf,
    pub id: String,
    pub catalog: Mutex<Option<Arc<Catalog>>>,
    primary: Option<Arc<Site>>,
    // Keep WAL open without ever sharing an active transaction between requests.
    _anchor: Mutex<Db>,
    identity: (u64, u64),
    idle: Idle,
}
fn new_db(path: &Path, sql: &str) -> Result<Db> {
    need(!path.is_symlink())?;
    if !path.exists() {
        fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(path)?;
    }
    let db = connect(path)?;
    db.execute_batch(sql)?;
    Ok(db)
}
pub fn mkdir(p: &Path) -> Result<()> {
    need(!p.is_symlink())?;
    if !p.exists() {
        fs::DirBuilder::new()
            .mode(0o700)
            .recursive(true)
            .create(p)?;
    }
    need(p.is_dir() && !p.is_symlink())
}
impl Site {
    pub fn open(root: PathBuf, id: String, new: bool) -> Result<Self> {
        if new {
            mkdir(&root)?;
        }
        need(
            root.is_dir()
                && !root.is_symlink()
                && !["BACKUP", "notebook.sqlite3", "web-access.sqlite3"]
                    .iter()
                    .any(|x| root.join(x).exists()),
        )?;
        let files = root.join("files");
        let file = root.join("team.sqlite3");
        let vault = root.join("vault.key");
        need(
            !vault.is_symlink()
                && !files.is_symlink()
                && !files.join("notebook.sqlite3").is_symlink(),
        )?;
        let db = if new {
            mkdir(&files)?;
            for dir in ["images", "videos", "files", "uploads", "backups"] {
                mkdir(&files.join(dir))?;
            }
            new_db(&files.join("notebook.sqlite3"), FILES_SQL)?;
            new_db(&file, include_str!("schema.sql"))?
        } else {
            let index = files.join("notebook.sqlite3").symlink_metadata()?;
            need(index.is_file() && index.len() > 0)?;
            let db = connect(&file)?;
            // Only upgrade a known workspace. The AI worker no longer runs DDL.
            need(found(&db, "SELECT 1 FROM meta WHERE k='access'", [])?)?;
            db.execute_batch(include_str!("schema.sql"))?;
            db
        };
        // Additive, also for existing workspaces. No page or publish grants are rewritten.
        db.execute_batch(include_str!("general_access.sql"))?;
        if !found(&db, "SELECT 1 FROM pragma_table_info('discussion') WHERE name='deleted'", [])? {
            db.execute_batch("ALTER TABLE discussion ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0")?;
        }
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS page_updates (
                pid TEXT NOT NULL, rev INTEGER NOT NULL, base INTEGER NOT NULL, epoch INTEGER NOT NULL,
                wire TEXT NOT NULL, PRIMARY KEY(pid,rev)
            );
            CREATE TRIGGER IF NOT EXISTS drop_page_updates AFTER DELETE ON pages
            BEGIN DELETE FROM page_updates WHERE pid=OLD.id; END;
            CREATE TABLE IF NOT EXISTS ai_chat_consent (
                user TEXT NOT NULL, chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                revision TEXT NOT NULL, PRIMARY KEY(user,chat)
            );
            CREATE TABLE IF NOT EXISTS ai_chat_offers (
                plan TEXT PRIMARY KEY REFERENCES plans(id) ON DELETE CASCADE
            );",
        )?;
        if id.is_empty() {
            db.execute_batch(include_str!("site_registry.sql"))?;
            db.execute_batch(crate::site_verification::SCHEMA)?;
        }
        let info = file.symlink_metadata()?;
        let site = Self {
            root,
            id,
            catalog: Mutex::new(None),
            primary: None,
            _anchor: Mutex::new(db),
            identity: (info.dev(), info.ino()),
            idle: Idle::default(),
        };
        let db = site.db()?;
        for q in [
            "SELECT secret FROM providers LIMIT 1",
            "SELECT data FROM chats LIMIT 1",
            "SELECT data FROM ai_rooms LIMIT 1",
            "SELECT data FROM ai_room_posts LIMIT 1",
            "SELECT data FROM ai_bot_profiles LIMIT 1",
            "SELECT url FROM links LIMIT 1",
            "SELECT url FROM web_links LIMIT 1",
            "SELECT data FROM plans LIMIT 1",
            "SELECT data FROM ai_undo LIMIT 1",
            "SELECT data FROM mcp_actions LIMIT 1",
        ] {
            if let Some(b) = maybe::<Vec<u8>>(&db, q, [])? {
                site.decrypt(&b)?;
            }
        }
        Ok(site)
    }
    fn current(&self) -> bool {
        self.root
            .join("team.sqlite3")
            .symlink_metadata()
            .is_ok_and(|info| info.is_file() && (info.dev(), info.ino()) == self.identity)
    }
    pub fn db(&self) -> Result<Lease> {
        let path = self.root.join("team.sqlite3");
        // Never serve an old handle following workspace deletion/replacement.
        ensure(self.current(), 404, "工作空间不存在")?;
        let open = self.idle.lock().map_err(|_| internal())?.pop();
        let db = if let Some(conn) = open {
            conn
        } else {
            let conn = connect(&path)?;
            conn.execute_batch("PRAGMA cache_size=-1024;")?;
            conn
        };
        Ok(Lease {
            pool: self.idle.clone(),
            limit: if self.id.is_empty() { 5 } else { 1 },
            db: Some(db),
        })
    }
    // Enforce bans even during child cleanup or when reading pre-upgrade
    // grants. Unbanning an account must not reactivate its old shares.
    pub fn check_issuer(&self, db: &Db, creator: &str, created: i64) -> Result<()> {
        let primary;
        let registry = if let Some(site) = &self.primary {
            primary = site.db()?;
            &*primary
        } else {
            need(self.id.is_empty())?;
            db
        };
        ensure(
            !found(registry, "SELECT 1 FROM site_bans WHERE user_id=?1
                UNION ALL SELECT 1 FROM site_session_floors WHERE user_id=?1 AND stamp>=?2
                UNION ALL SELECT 1 FROM site_accounts WHERE user_id=?1 AND disabled<>0",
                params![creator, created])?,
            410,
            "链接或邀请已失效",
        )
    }
    fn verify_databases(&self) -> Result<()> {
        for path in ["team.sqlite3", "files/notebook.sqlite3"] {
            let db = connect(&self.root.join(path))?;
            need(scalar::<String>(&db, "PRAGMA integrity_check", [])? == "ok")?;
            need(!found(&db, "PRAGMA foreign_key_check", [])?)?;
        }
        Ok(())
    }

    fn cipher(&self, create: bool) -> Result<Fernet> {
        if let Ok(key) = std::env::var("BOUNDLESS_VAULT_KEY") {
            return Fernet::new(&key).ok_or_else(internal);
        }
        let p = self.root.join("vault.key");
        need(!p.is_symlink())?;
        if !p.exists() && create {
            // Creation always runs under the same BEGIN IMMEDIATE lock as Python.
            let mut out = fs::OpenOptions::new()
                .create_new(true)
                .mode(0o600)
                .write(true)
                .open(&p)?;
            out.write_all(Fernet::generate_key().as_bytes())?;
            out.sync_all()?;
            fs::File::open(&self.root)?.sync_all()?;
        }
        Fernet::new(&fs::read_to_string(p)?).ok_or_else(internal)
    }
    pub fn seal(&self, value: &J) -> Result<Vec<u8>> {
        Ok(self
            .cipher(true)?
            .encrypt(&serde_json::to_vec(value)?)
            .into_bytes())
    }
    pub fn decrypt(&self, b: &[u8]) -> Result<J> {
        let token = std::str::from_utf8(b).map_err(|_| internal())?;
        Ok(serde_json::from_slice(
            &self.cipher(false)?.decrypt(token).map_err(|_| internal())?,
        )?)
    }
}

pub struct Registry {
    pub primary: Arc<Site>,
    children: Mutex<HashMap<String, Arc<Site>>>,
}
impl Registry {
    pub fn new(p: Site) -> Self {
        Self {
            primary: Arc::new(p),
            children: Mutex::default(),
        }
    }
    // The scheduler may inspect a registered workspace before its first web
    // request. Prepare its schema without keeping every workspace open.
    pub fn prepare_children(&self, verify: bool) -> Result<usize> {
        let children = all(&*self.primary.db()?, "SELECT id FROM workspaces", [])?;
        if verify {
            self.primary.verify_databases()?;
        }
        for row in &children {
            let id = row["id"].s();
            let child = self.resolve(id)?;
            if verify {
                child.verify_databases()?;
            }
            self.remove(id)?;
        }
        Ok(children.len() + 1)
    }

    pub fn resolve(&self, w: &str) -> Result<Arc<Site>> {
        if w.is_empty() {
            return Ok(self.primary.clone());
        }
        let missing = || err(404, "工作空间不存在");
        if !ident(w) {
            return Err(missing());
        }
        let mut map = self.children.lock().map_err(|_| internal())?;
        if let Some(s) = map.get(w) {
            if s.current() {
                return Ok(s.clone());
            }
            map.remove(w);
            return Err(missing());
        }
        let base = self.primary.root.join("workspaces");
        let path = base.join(w);
        if !found(
            &*self.primary.db()?,
            "SELECT 1 FROM workspaces WHERE id=?",
            [w],
        )? || base.is_symlink()
            || !path.is_dir()
            || path.is_symlink()
        {
            return Err(missing());
        }
        let database = path.join("team.sqlite3");
        if !database.is_file() || database.is_symlink() {
            return Err(missing());
        }
        let mut child = Site::open(path, w.to_owned(), false).map_err(|e| {
            if database.is_file() {
                e
            } else {
                missing()
            }
        })?;
        child.primary = Some(self.primary.clone());
        let child = Arc::new(child);
        map.insert(w.to_string(), child.clone());
        Ok(child)
    }
    pub fn remove(&self, w: &str) -> Result<()> {
        self.children.lock().map_err(|_| internal())?.remove(w);
        Ok(())
    }
}

#[derive(Clone)]
pub struct Config {
    pub origin: String,
    pub host: String,
    pub web: u16,
    pub cli: Option<u16>,
    pub secure: bool,
    pub remote_mcp: bool,
    pub lab: bool,
    pub max_file: u64,
    pub base: PathBuf,
    pub socket: Option<PathBuf>,
}
#[derive(Clone, Default)]
pub struct Route {
    pub ws: String,
    pub link: String,
    pub path: String,
}
impl Route {
    pub fn parse(path: &str) -> Result<Self> {
        let mut r = Self::default();
        let mut p = path;
        for (prefix, k) in [("/w/", &mut r.ws), ("/s/", &mut r.link)] {
            if let Some(t) = p.strip_prefix(prefix) {
                let n = t.find('/').unwrap_or(t.len());
                if !ident(&t[..n]) {
                    return Err(missing());
                }
                *k = t[..n].to_string();
                p = &t[n..];
            }
        }
        r.path = p.to_owned();
        Ok(r)
    }
    pub fn primary(&self) -> bool {
        self.ws.is_empty() && self.link.is_empty()
    }
    pub fn prefix(&self) -> String {
        let mut p = String::new();
        if !self.ws.is_empty() {
            p += &format!("/w/{}", self.ws)
        }
        if !self.link.is_empty() {
            p += &format!("/s/{}", self.link)
        }
        p
    }
    pub fn scope(&self) -> String {
        if self.ws.is_empty() {
            self.link.clone()
        } else if self.link.is_empty() {
            format!("w:{}", self.ws)
        } else {
            format!("w:{}:{}", self.ws, self.link)
        }
    }
}
pub fn cookie_id(cfg: &Config, scope: &str) -> String {
    format!(
        "{}bl_{}",
        if cfg.secure { "__Secure-" } else { "" },
        &digest(format!("{}|{scope}", cfg.origin))[..18]
    )
}
pub fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .flat_map(|s| s.split(';'))
        .filter_map(|s| s.trim().split_once('='))
        .filter(|(k, _)| k.trim() == name)
        .map(|(_, v)| v.trim().trim_matches('"'))
        .next_back()
        .unwrap_or("")
}
pub fn set_session(
    res: &mut Response,
    cfg: &Config,
    r: &Route,
    (value, ttl): (String, i64),
) -> Result<()> {
    add_header(
        res,
        "set-cookie",
        &format!(
            "{}={}; Path={}/; HttpOnly; SameSite=Lax; Max-Age={}{}",
            cookie_id(cfg, &r.scope()),
            value,
            r.prefix(),
            ttl / 1000,
            if cfg.secure { "; Secure" } else { "" }
        ),
    )
}
