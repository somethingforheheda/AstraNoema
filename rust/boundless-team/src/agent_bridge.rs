//! A run is a short-lived handle to one authenticated HTTP request. Neither
//! actor nor workspace identity comes from generated text or from the worker.
//! The lease expires with the response stream and is consumed before writing.
use crate::{
    agent, auth,
    common::*,
    http::{self, App},
    scope::Scope,
    site::Route,
};
use hyper::body::{Body as HttpBody, Frame, Incoming};
use std::{
    pin::Pin,
    task::{Context, Poll},
};

#[derive(Default)]
pub struct Runs(Mutex<HashMap<String, Arc<Run>>>);

struct Run {
    route: Route,
    headers: HeaderMap,
    actor: (String, String),
    request: J,
}

pub struct Lease {
    runs: Arc<Runs>,
    pub key: String,
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut live) = self.runs.0.lock() {
            live.remove(&self.key);
        }
    }
}

impl Runs {
    pub fn bind(
        self: &Arc<Self>,
        route: &Route,
        headers: &HeaderMap,
        actor: (String, String),
        mut body: J,
    ) -> Result<Lease> {
        // Do not retain prompts from other calls, model keys, base64 uploads or arbitrary headers.
        let mut request = json!({});
        for k in [
            "pages",
            "explicitPages",
            "dbs",
            "wholePage",
            "originPage",
            "blockIds",
            "explicitDbs",
            "layoutOnly",
            "readonly",
            "agent",
            "approval",
            "chat",
            "chatGrant",
            "remember",
            "runId",
            "prompt",
            "research",
            "search",
            "mode",
        ] {
            if let Some(v) = body.get_mut(k) {
                request[k] = v.take();
            }
        }
        for k in ["images", "skill", "selected"] {
            request[k] = body[k].yes().into();
        }
        // The normal validation in the worker still reports malformed client input.
        ensure(dump(&request).len() <= 1 << 20, 413, "所选来源过多")?;
        let mut h = HeaderMap::new();
        for k in ["cookie", "x-actor"] {
            for v in headers.get_all(k) {
                h.append(k, v.clone());
            }
        }
        let mut runs = self.0.lock().map_err(|_| internal())?;
        ensure(runs.len() < 128, 429, "请等待正在生成的回复完成")?;
        let key = token(24);
        runs.insert(
            key.clone(),
            Arc::new(Run {
                route: route.clone(),
                headers: h,
                actor,
                request,
            }),
        );
        Ok(Lease {
            runs: self.clone(),
            key,
        })
    }

    pub fn verify(&self, key: &str, ws: &str) -> Result<()> {
        let runs = self.0.lock().map_err(|_| internal())?;
        need(runs.get(key).is_some_and(|v| v.route.ws == ws))
    }

    pub fn revoke_workspace(&self, ws: &str) -> usize {
        if ws.is_empty() {
            return 0;
        }
        let Ok(mut runs) = self.0.lock() else {
            return 0;
        };
        let before = runs.len();
        runs.retain(|_, v| v.route.ws != ws);
        before - runs.len()
    }

    fn lookup(&self, key: &str, ws: &str) -> Result<Arc<Run>> {
        let runs = self.0.lock().map_err(|_| internal())?;
        runs.get(key)
            .filter(|v| v.route.ws == ws)
            .cloned()
            .ok_or_else(denied)
    }

    fn take(&self, key: &str, ws: &str) -> Result<Arc<Run>> {
        let mut runs = self.0.lock().map_err(|_| internal())?;
        need(runs.get(key).is_some_and(|v| v.route.ws == ws))?;
        runs.remove(key).ok_or_else(denied)
    }
}

struct Watched {
    body: Incoming,
    _lease: Lease,
}
impl HttpBody for Watched {
    type Data = hyper::body::Bytes;
    type Error = hyper::Error;
    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<std::result::Result<Frame<Self::Data>, Self::Error>>> {
        Pin::new(&mut self.body).poll_frame(cx)
    }
}
pub fn watch(body: Incoming, lease: Option<Lease>) -> Body {
    match lease {
        Some(_lease) => Body::new(Watched { body, _lease }),
        None => Body::new(body),
    }
}

pub fn manual(action: &str) -> bool {
    matches!(action, "approve" | "discard" | "undo" | "remove-saved-line")
}

fn run_transaction(
    app: &App,
    route: &Route,
    headers: &HeaderMap,
    actor: &(String, String),
    f: impl FnOnce(&Scope) -> Result<(J, bool)>,
) -> Result<J> {
    let site = app.reg.resolve(&route.ws)?;
    let mut db = site.db()?;
    let (result, changed) = tx(&mut db, true, |db| {
        let u = auth::who(&app.cfg, &app.reg, route, headers, db)?;
        need(!u.public() && !u.sid.starts_with("api:") && u.id == actor.0 && u.sid == actor.1)?;
        f(&Scope::new(&site, db, u)?)
    })?;
    if changed {
        app.live.broadcast(Some(&route.ws), "sync");
    }
    Ok(result)
}

pub async fn resolve(
    app: Arc<App>,
    route: Route,
    headers: HeaderMap,
    actor: (String, String),
    m: J,
) -> Result<Response> {
    let permit = http::db_lane(&app, true).await?;
    http::blocking(move || {
        let _permit = permit;
        let answer = run_transaction(&app, &route, &headers, &actor, |s| {
            Ok((agent::resolve(&app.live, s, &m)?, m["action"] != "discard"))
        })?;
        Ok(response(200, answer))
    })
    .await
}

// Check every model call after waiting for a model slot. Use the identity
// captured by the HTTP server or the owner of a live scheduled job. The
// worker never supplies an account ID, session, page list or role here.
pub(super) fn job_access(site: &crate::site::Site, db: &Db, req: &J) -> Result<(String, i64)> {
    let job = req["job"].s();
    need(ident(job) && !req["run"].yes())?;
    let row = all(
        db,
        "SELECT a.user,a.settings,a.updated,j.created FROM jobs j JOIN agents a ON a.id=j.agent
         WHERE j.id=? AND j.status='running'",
        [job],
    )?
    .pop()
    .ok_or_else(|| err(409, "任务已停止"))?;
    let owner = auth::account(db, row["user"].s())?;
    need(owner.member())?;
    let settings = parse(row["settings"].s())?;
    ensure(
        row["updated"] == req["version"]
            && settings["enabled"] == true
            && !settings["needsReview"].yes()
            && opt(&settings, "trigger", "manual") != "manual",
        409,
        "自动任务已调整或停用",
    )?;
    let s = Scope::new(site, db, owner)?;
    ensure(
        req["access"] == s.cat.epoch,
        409,
        "权限已变化，请重新核对来源",
    )?;
    // Do not let unrelated settings such as a display mode change the grant.
    let pages = &settings["pages"];
    let dbs = &settings["dbs"];
    ensure(
        !pages.items().is_empty() || !dbs.items().is_empty(),
        403,
        "所选来源已不可用于 AI，请重新选择",
    )?;
    ensure(
        map_strings(pages).all(|p| s.ai_ok(p) && s.role(p) == FULL)
            && map_strings(dbs).all(|did| {
                s.db_role(did) == FULL && s.cat.dbs.get(did).is_some_and(|d| s.ai_ok(&d.page))
            }),
        403,
        "所选来源已不可用于 AI，请重新选择",
    )?;
    Ok((s.u.id, row["created"].n()))
}

pub async fn model_access(app: Arc<App>, req: J) -> Result<()> {
    let permit = http::db_lane(&app, false).await?;
    http::blocking(move || {
        let _permit = permit;
        let ws = req["ws"].s();
        let site = app.reg.resolve(ws)?;
        let mut db = site.db()?;
        tx(&mut db, false, |db| {
            if req["job"].yes() {
                let (owner, created) = job_access(&site, db, &req)?;
                let check = |primary: &Db| {
                    crate::site_identity::enabled(primary, &owner)?;
                    ensure(
                        !found(
                            primary,
                            "SELECT 1 FROM site_session_floors WHERE user_id=? AND stamp>=?",
                            params![owner, created],
                        )?,
                        409,
                        "任务已停止",
                    )
                };
                return if site.id.is_empty() {
                    check(db)
                } else {
                    tx(&mut *app.reg.primary.db()?, false, check)
                };
            }
            let key = req["run"].s();
            let run = app.runs.lookup(key, ws)?;
            let u = auth::who(&app.cfg, &app.reg, &run.route, &run.headers, db)?;
            need(
                !u.public()
                    && !u.sid.starts_with("api:")
                    && u.id == run.actor.0
                    && u.sid == run.actor.1,
            )?;
            let scope = Scope::new(&site, db, u)?;
            let scoped = ["chat", "originPage", "wholePage", "pages", "dbs"]
                .iter()
                .any(|k| run.request[*k].yes());
            if scoped || !req["access"].is_null() {
                ensure(
                    req["access"] == scope.cat.epoch,
                    409,
                    "权限已变化，请重新核对来源",
                )?;
            }
            crate::agent_guard::sources(&scope, &run.request)?;
            crate::agent_guard::run_agent_access(&scope, &run.request)?;
            app.runs.verify(key, ws)
        })
    })
    .await
}

pub async fn propose(app: Arc<App>, key: &str, ws: &str, bytes: Vec<u8>) -> Result<J> {
    let payload: J =
        http::blocking(move || serde_json::from_slice(&bytes).map_err(|_| invalid())).await?;
    let permit = http::db_lane(&app, true).await?;
    // The response stream may have closed while receiving the proposal
    // or waiting behind another writer. Only consume a still-live lease.
    let run = app.runs.take(key, ws)?;
    http::blocking(move || {
        let _permit = permit;
        run_transaction(&app, &run.route, &run.headers, &run.actor, |s| {
            agent::propose(&app.live, s, &run.request, payload)
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start_ws(runs: &Arc<Runs>, ws: &str) -> Lease {
        let path = if ws.is_empty() {
            "/api/ai".to_string()
        } else {
            format!("/w/{ws}/api/ai")
        };
        let route = Route::parse(&path).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("x-ignored", "untrusted".parse().unwrap());
        runs.bind(
            &route,
            &headers,
            ("actor".into(), "session".into()),
            json!({"mode":"agent","pages":["bound"],"images":["bytes"],"other":"ignored"}),
        )
        .unwrap()
    }

    fn start(runs: &Arc<Runs>) -> Lease {
        start_ws(runs, "one")
    }

    #[test]
    fn proposals_are_scoped_single_use_and_drop_with_the_stream() {
        let runs = Arc::new(Runs::default());
        let first = start(&runs);
        let cancelled = start(&runs);
        let key = cancelled.key.clone();
        runs.verify(&key, "one").unwrap();
        assert!(runs.lookup(&key, "two").is_err());
        assert!(runs.lookup(&key, "one").is_ok());
        drop(cancelled);
        assert!(runs.take(&key, "one").is_err());
        assert!(runs.lookup(&key, "one").is_err());
        assert!(runs.take(&first.key, "two").is_err());
        let run = runs.take(&first.key, "one").unwrap();
        assert_eq!(run.request["pages"], json!(["bound"]));
        assert_eq!(run.request["images"], true);
        assert!(run.request.get("other").is_none());
        assert!(!run.headers.contains_key("x-ignored"));
        assert!(runs.take(&first.key, "one").is_err());
    }

    #[test]
    fn revoke_workspace_only_clears_target_frees_capacity_and_drop_is_idempotent() {
        let runs = Arc::new(Runs::default());
        let primary = start_ws(&runs, "");
        let other = start_ws(&runs, "two");
        let mut doomed: Vec<Lease> = (0..126).map(|_| start_ws(&runs, "one")).collect();
        assert_eq!(runs.0.lock().unwrap().len(), 128);
        let route_primary = Route::parse("/api/ai").unwrap();
        assert_eq!(
            runs.bind(
                &route_primary,
                &HeaderMap::new(),
                ("actor".into(), "session".into()),
                json!({"mode":"chat"})
            )
            .err()
            .map(|e| e.0),
            Some(429)
        );
        // Primary workspace must never be bulk-revoked.
        assert_eq!(runs.revoke_workspace(""), 0);
        assert_eq!(runs.0.lock().unwrap().len(), 128);
        runs.verify(&primary.key, "").unwrap();

        // Revoking "one" immediately removes all its permits and releases capacity.
        assert_eq!(runs.revoke_workspace("one"), 126);
        assert_eq!(runs.0.lock().unwrap().len(), 2);
        for lease in &doomed {
            assert_eq!(runs.verify(&lease.key, "one").unwrap_err().0, 403);
            assert_eq!(runs.lookup(&lease.key, "one").err().map(|e| e.0), Some(403));
            assert_eq!(runs.take(&lease.key, "one").err().map(|e| e.0), Some(403));
        }
        // Primary and unrelated secondary workspaces remain completely unaffected.
        runs.verify(&primary.key, "").unwrap();
        assert!(runs.lookup(&primary.key, "").is_ok());
        runs.verify(&other.key, "two").unwrap();
        assert!(runs.lookup(&other.key, "two").is_ok());

        // Freed capacity is immediately reusable even before the revoked leases drop.
        let replacement = start_ws(&runs, "two");
        assert_eq!(runs.0.lock().unwrap().len(), 3);
        runs.verify(&replacement.key, "two").unwrap();

        // Dropping already-revoked leases is idempotent and does not disturb live permits.
        doomed.clear();
        assert_eq!(runs.revoke_workspace("one"), 0);
        assert_eq!(runs.0.lock().unwrap().len(), 3);
        runs.verify(&primary.key, "").unwrap();
        runs.verify(&other.key, "two").unwrap();
        runs.verify(&replacement.key, "two").unwrap();
    }
}
