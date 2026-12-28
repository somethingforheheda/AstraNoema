//! In-flight request isolation and terminal errors during workspace removal.

use super::*;
use crate::dispatch;
use hyper::body::Body as HttpBody;
use std::pin::Pin;
use tokio::sync::oneshot;

struct TempDir(PathBuf);
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn make_app(socket: PathBuf) -> (TempDir, Arc<App>, HeaderMap) {
    let root = std::env::temp_dir().join(format!("bl-delete-{}", uid()));
    let base = root.join("base");
    let data = root.join("data");
    std::fs::create_dir_all(base.join("team/static")).unwrap();
    std::fs::create_dir_all(base.join("public")).unwrap();
    std::fs::write(
        base.join("team/static/chunks.json"),
        r#"{"files":["bl-00000001.js"],"preload":[]}"#,
    )
    .unwrap();
    for rel in [
        "team/static/bl-00000001.js",
        "team/static/team.css",
        "team/static/team.js",
        "team/static/math.js",
        "public/index.html",
        "public/base.css",
        "public/editor.css",
        "public/database.css",
        "public/motion.css",
        "public/boundless.svg",
        "public/font-licenses.txt",
        "public/favicon.ico",
        "public/apple-touch-icon.png",
    ] {
        let content = if rel == "public/index.html" {
            "<html><head></head><body><script src=\"./app.js\"></script></body></html>"
        } else {
            ""
        };
        std::fs::write(base.join(rel), content).unwrap();
    }
    let site = Site::open(data, String::new(), true).unwrap();
    let token = {
        let db = site.db().unwrap();
        db.execute(
            "INSERT INTO users(id,username,name,kind,salt,verifier,scheme,disabled,prefs) VALUES('owner','owner','Owner','owner',X'01',X'02','scrypt-17',0,'{}')",
            [],
        )
        .unwrap();
        auth::issue(&db, "owner", &HeaderMap::new(), false, "")
            .unwrap()
            .0
    };
    let cfg = Config {
        origin: "http://127.0.0.1:29664".into(),
        host: "127.0.0.1:29664".into(),
        web: 29664,
        cli: None,
        secure: false,
        remote_mcp: false,
        lab: true,
        max_file: 0,
        base,
        socket: Some(socket),
    };
    let mut headers = HeaderMap::new();
    headers.insert(
        header::COOKIE,
        format!("{}={token}", cookie_id(&cfg, "")).parse().unwrap(),
    );
    headers.insert(header::CONTENT_TYPE, "application/json".parse().unwrap());
    let app = App::init(cfg, site).unwrap();
    (TempDir(root), app, headers)
}

async fn create_ws(app: &App, headers: &HeaderMap, name: &str) -> String {
    let resp = dispatch::api(
        app,
        &Route::parse("/api/team").unwrap(),
        headers,
        json!({"action":"workspace-create","name":name}),
    )
    .unwrap();
    let bytes = http::bytes(resp.into_body(), 1 << 20).await.unwrap();
    parse(std::str::from_utf8(&bytes).unwrap()).unwrap()["id"]
        .s()
        .to_owned()
}

fn http_chunk(s: &str) -> Vec<u8> {
    format!("{:x}\r\n{s}\r\n", s.len()).into_bytes()
}

async fn next_data_chunk(body: &mut Body) -> Option<String> {
    loop {
        let frame = std::future::poll_fn(|cx| Pin::new(&mut *body).poll_frame(cx)).await?;
        let frame = frame.expect("stream frame must not error");
        if let Ok(data) = frame.into_data() {
            if !data.is_empty() {
                return Some(String::from_utf8(data.to_vec()).unwrap());
            }
        }
    }
}

async fn call_event(app: Arc<App>, envelope: J, payload: Option<&[u8]>) -> J {
    let (mut client, server) = UnixStream::pair().unwrap();
    let srv = tokio::spawn(async move { event(app, server).await });
    let mut line = serde_json::to_vec(&envelope).unwrap();
    line.push(b'\n');
    client.write_all(&line).await.unwrap();
    if let Some(bytes) = payload {
        client.write_all(bytes).await.unwrap();
    }
    let mut reply = String::new();
    let mut reader = BufReader::new(&mut client);
    reader.read_line(&mut reply).await.unwrap();
    srv.await.unwrap().unwrap();
    parse(&reply).unwrap()
}

#[tokio::test]
async fn workspace_delete_revokes_runs_blocks_rpc_and_preserves_streaming_error_tail() {
    let sock_dir = PrivateDir::new().unwrap();
    let sock_path = sock_dir.socket();
    let listener = UnixListener::bind(&sock_path).unwrap();
    let (_tmp, app, headers) = make_app(sock_path);

    let ws_a = create_ws(&app, &headers, "Alpha").await;
    let ws_b = create_ws(&app, &headers, "Beta").await;
    let sid = {
        let db = app.reg.primary.db().unwrap();
        auth::who(
            &app.cfg,
            &app.reg,
            &Route::parse("/").unwrap(),
            &headers,
            &db,
        )
        .unwrap()
        .sid
    };

    // Hold unrelated live leases on the primary workspace and a sibling secondary workspace.
    let lease_primary = app
        .runs
        .bind(
            &Route::parse("/api/ai").unwrap(),
            &headers,
            ("owner".into(), sid.clone()),
            json!({"mode":"chat"}),
        )
        .unwrap();
    let lease_b = app
        .runs
        .bind(
            &Route::parse(&format!("/w/{ws_b}/api/ai")).unwrap(),
            &headers,
            ("owner".into(), sid),
            json!({"mode":"chat"}),
        )
        .unwrap();

    let (key_tx, key_rx) = oneshot::channel::<String>();
    let (release_tx, release_rx) = oneshot::channel::<()>();

    // Simulated AI worker: captures x-boundless-run, streams an initial NDJSON packet,
    // waits until workspace deletion happens, then writes the revocation error tail packet.
    let worker_task = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut reader = BufReader::new(&mut stream);
        let mut run_key = String::new();
        let mut content_len = 0usize;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            if line == "\r\n" {
                break;
            }
            let lower = line.to_ascii_lowercase();
            if let Some(v) = lower.strip_prefix("x-boundless-run:") {
                let offset = line.len() - v.len();
                run_key = line[offset..].trim().to_owned();
            } else if let Some(v) = lower.strip_prefix("content-length:") {
                content_len = v.trim().parse().unwrap();
            }
        }
        let mut body_buf = vec![0u8; content_len];
        reader.read_exact(&mut body_buf).await.unwrap();
        key_tx.send(run_key).unwrap();

        let head = b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
        stream.write_all(head).await.unwrap();
        stream
            .write_all(&http_chunk("{\"text\":\"partial\"}\n"))
            .await
            .unwrap();
        stream.flush().await.unwrap();

        release_rx.await.unwrap();
        stream
            .write_all(&http_chunk("{\"error\":\"工作空间不存在\"}\n"))
            .await
            .unwrap();
        stream.write_all(b"0\r\n\r\n").await.unwrap();
        stream.flush().await.unwrap();
    });

    let route_a = Route::parse(&format!("/w/{ws_a}/api/ai")).unwrap();
    let req_body = Body::from(dump(
        &json!({"action":"generate","mode":"chat","prompt":"hi"}),
    ));
    let resp = forward(app.clone(), route_a, headers.clone(), req_body)
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let mut resp_body = resp.into_body();
    let key_a = key_rx.await.unwrap();
    assert!(!key_a.is_empty());

    // Receive first streamed chunk before workspace deletion.
    let first_chunk = next_data_chunk(&mut resp_body).await.unwrap();
    assert_eq!(first_chunk, "{\"text\":\"partial\"}\n");
    app.runs.verify(&key_a, &ws_a).unwrap();

    // A rejected delete (wrong confirmation) must NOT revoke the in-flight run.
    let del_route = Route::parse(&format!("/w/{ws_a}/api/team")).unwrap();
    let bad_del = dispatch::api(
        &app,
        &del_route,
        &headers,
        json!({"action":"workspace-delete","confirm":"WrongName"}),
    );
    assert_eq!(bad_del.unwrap_err().0, 422);
    app.runs.verify(&key_a, &ws_a).unwrap();

    // Real workspace deletion must revoke ws_a runs without touching primary or ws_b.
    let del_resp = dispatch::api(
        &app,
        &del_route,
        &headers,
        json!({"action":"workspace-delete","confirm":"Alpha"}),
    )
    .unwrap();
    assert_eq!(del_resp.status(), StatusCode::OK);
    assert!(!app.reg.primary.root.join("workspaces").join(&ws_a).exists());

    assert_eq!(app.runs.verify(&key_a, &ws_a).unwrap_err().0, 403);
    app.runs.verify(&lease_primary.key, "").unwrap();
    app.runs.verify(&lease_b.key, &ws_b).unwrap();

    // Both direct agent_bridge calls and live-socket RPCs for ws_a fail immediately
    // with structured error receipts rather than hanging or dropping the receipt.
    assert!(agent_bridge::model_access(
        app.clone(),
        json!({"op":"model-access","ws":ws_a,"run":key_a}),
    )
    .await
    .is_err());
    assert_eq!(
        agent_bridge::propose(app.clone(), &key_a, &ws_a, b"{}".to_vec())
            .await
            .unwrap_err()
            .0,
        403
    );
    let rpc_model = call_event(
        app.clone(),
        json!({"op":"model-access","ws":ws_a,"run":key_a}),
        None,
    )
    .await;
    assert_eq!(rpc_model["status"], 404);
    assert!(rpc_model["error"].is_string());

    // Even with a max-sized proposal envelope and no body sent, a revoked run is rejected
    // immediately before allocating or reading the payload, with a structured JSON receipt.
    let rpc_propose = call_event(
        app.clone(),
        json!({"op":"propose","ws":ws_a,"run":key_a,"size":64u64 << 20}),
        None,
    )
    .await;
    assert_eq!(rpc_propose["status"], 403);
    assert_eq!(rpc_propose["error"], DENY);

    // Sibling workspace ws_b continues to pass model-access without disruption.
    let rpc_b = call_event(
        app.clone(),
        json!({"op":"model-access","ws":ws_b,"run":lease_b.key}),
        None,
    )
    .await;
    assert_eq!(rpc_b["status"], 200);

    // Unblock the worker so it emits the revocation error tail packet; Watched must
    // forward it intact to the client and drop the already-revoked lease cleanly.
    release_tx.send(()).unwrap();
    let tail_chunk = next_data_chunk(&mut resp_body).await.unwrap();
    assert_eq!(tail_chunk, "{\"error\":\"工作空间不存在\"}\n");
    assert!(next_data_chunk(&mut resp_body).await.is_none());
    drop(resp_body);
    worker_task.await.unwrap();

    // After the stream and Watched lease drop, unrelated leases remain intact.
    app.runs.verify(&lease_primary.key, "").unwrap();
    app.runs.verify(&lease_b.key, &ws_b).unwrap();

    // Even while ws_b is still registered on disk, revoking its Runs permits alone
    // immediately rejects model-access and propose for ws_b while keeping primary live.
    assert_eq!(app.runs.revoke_workspace(&ws_b), 1);
    let rpc_b_revoked = call_event(
        app.clone(),
        json!({"op":"model-access","ws":ws_b,"run":lease_b.key}),
        None,
    )
    .await;
    assert_eq!(rpc_b_revoked["status"], 403);
    let rpc_primary = call_event(
        app.clone(),
        json!({"op":"model-access","ws":"","run":lease_primary.key}),
        None,
    )
    .await;
    assert_eq!(rpc_primary["status"], 200);
}

async fn request(app: &App, route: &Route, h: &HeaderMap, msg: J) -> J {
    let res = dispatch::api(app, route, h, msg).unwrap();
    let bytes = http::bytes(res.into_body(), 1 << 20).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn primary_sync_distinguishes_registry_removals() {
    let (_tmp, app, owner) = make_app(PathBuf::new());
    let site = &app.reg.primary;
    crate::store::seed(&site.db().unwrap(), "owner").unwrap();
    let wid = create_ws(&app, &owner, "Alpha").await;
    let child = Route::parse(&format!("/w/{wid}/api/team")).unwrap();
    let root = Route::parse("/api/team").unwrap();
    let sync = || json!({"action":"sync"});
    let delta = |s: &J| json!({"action":"sync","since":s["rev"],"access":s["access"]});
    let before = request(&app, &root, &owner, sync()).await;
    assert!(before.get("registryAccessFloor").is_none());
    let secondary = request(&app, &child, &owner, sync()).await;
    assert!(secondary.get("registryAccessFloor").is_none());
    dispatch::api(
        &app,
        &child,
        &owner,
        json!({"action":"workspace-delete","confirm":"Alpha"}),
    )
    .unwrap();
    let after = request(&app, &root, &owner, delta(&before)).await;
    assert_eq!(after["full"], true);
    assert_eq!(after["rev"], before["rev"]);
    assert_eq!(after["access"], before["access"].n() + 1);
    assert_eq!(after["registryAccessFloor"], before["access"]);
    let idle = request(&app, &root, &owner, delta(&after)).await;
    assert_eq!(idle["full"], false);
    assert_eq!(idle["registryAccessFloor"], before["access"]);
    assert_eq!(idle["doc"]["pages"], json!({}));

    // A real grant advances access alone. A public session must not learn the interval.
    let pid = &after["doc"]["home"];
    request(
        &app,
        &root,
        &owner,
        json!({"action":"link","page":pid,"role":1}),
    )
    .await;
    let grant = request(&app, &root, &owner, delta(&after)).await;
    assert_eq!(grant["full"], true);
    assert!(grant["access"].n() > after["access"].n());
    assert!(grant.get("registryAccessFloor").is_none());
    let info = request(&app, &root, &owner, json!({"action":"sharing","page":pid})).await;
    let link = Route::parse(&format!("/s/{}/api/team", info["public"]["code"].s())).unwrap();
    let mut visitor = HeaderMap::new();
    let db = site.db().unwrap();
    let (token, _) = auth::visit(&app.cfg, site, &link, &visitor, &db)
        .unwrap()
        .unwrap();
    let cookie = format!("{}={token}", cookie_id(&app.cfg, &link.scope()));
    visitor.insert(header::COOKIE, cookie.parse().unwrap());
    let public = request(&app, &link, &visitor, sync()).await;
    assert_eq!(public["public"], true);
    assert!(public.get("registryAccessFloor").is_none());
    let update = request(&app, &link, &visitor, delta(&public)).await;
    assert!(update.get("registryAccessFloor").is_none());

    db.execute("UPDATE meta SET v='1.0' WHERE k='registry_access_span'", [])
        .unwrap();
    let corrupt = request(&app, &root, &owner, delta(&grant)).await;
    assert_eq!(corrupt["access"], grant["access"]);
    assert!(corrupt.get("registryAccessFloor").is_none());
}

#[tokio::test]
async fn primary_sync_preserves_span_across_secondary_renames_and_truncates_on_acl() {
    let (_tmp, app, owner) = make_app(PathBuf::new());
    let site = &app.reg.primary;
    crate::store::seed(&site.db().unwrap(), "owner").unwrap();
    let wid_a = create_ws(&app, &owner, "Alpha").await;
    let wid_b = create_ws(&app, &owner, "Beta").await;
    let route_a = Route::parse(&format!("/w/{wid_a}/api/team")).unwrap();
    let route_b = Route::parse(&format!("/w/{wid_b}/api/team")).unwrap();
    let root = Route::parse("/api/team").unwrap();
    let sync = || json!({"action":"sync"});
    let delta = |s: &J| json!({"action":"sync","since":s["rev"],"access":s["access"]});

    let before = request(&app, &root, &owner, sync()).await;
    assert!(before.get("registryAccessFloor").is_none());

    // Consecutive pure-directory ops: delete -> create -> workspace-update -> commit sync_name -> delete
    request(
        &app,
        &route_a,
        &owner,
        json!({"action":"workspace-delete","confirm":"Alpha"}),
    )
    .await;
    let wid_c = create_ws(&app, &owner, "Gamma").await;
    let route_c = Route::parse(&format!("/w/{wid_c}/api/team")).unwrap();
    request(
        &app,
        &route_c,
        &owner,
        json!({"action":"workspace-update","name":"GammaRenamed","icon":"📁"}),
    )
    .await;
    let child_sync = request(&app, &route_c, &owner, sync()).await;
    request(
        &app,
        &route_c,
        &owner,
        json!({
            "action": "commit",
            "request": "rename-sync-name-1",
            "since": child_sync["rev"],
            "access": child_sync["access"],
            "versions": child_sync["versions"],
            "delta": {"name": "GammaCommitted"}
        }),
    )
    .await;
    request(
        &app,
        &route_c,
        &owner,
        json!({"action":"workspace-delete","confirm":"GammaCommitted"}),
    )
    .await;

    let after_dir = request(&app, &root, &owner, delta(&before)).await;
    assert_eq!(after_dir["full"], true);
    assert_eq!(after_dir["access"], before["access"].n() + 4);
    assert_eq!(after_dir["registryAccessFloor"], before["access"]);

    // Real ACL change followed by secondary workspace rename MUST truncate the span
    let pid = &after_dir["doc"]["home"];
    request(
        &app,
        &root,
        &owner,
        json!({"action":"link","page":pid,"role":1}),
    )
    .await;
    let after_acl = request(&app, &root, &owner, delta(&after_dir)).await;
    assert!(after_acl.get("registryAccessFloor").is_none());
    request(
        &app,
        &route_b,
        &owner,
        json!({"action":"workspace-update","name":"BetaRenamed"}),
    )
    .await;
    let after_mixed = request(&app, &root, &owner, delta(&after_dir)).await;
    assert_eq!(after_mixed["full"], true);
    assert_eq!(after_mixed["access"], after_acl["access"].n() + 1);
    assert_eq!(after_mixed["registryAccessFloor"], after_acl["access"]);
}

#[tokio::test]
async fn site_ban_rechecks_worker_jobs_in_private_workspaces() -> Result<()> {
    let (_tmp, app, admin) = make_app(PathBuf::new());
    let mut member = admin.clone();
    {
        let db = app.reg.primary.db()?;
        db.execute(
            "INSERT INTO users(id,username,name,kind) VALUES('member','member','Member','member')",
            [],
        )?;
        let value = auth::issue(&db, "member", &member, false, "")?.0;
        member.insert(
            header::COOKIE,
            format!("{}={value}", cookie_id(&app.cfg, ""))
                .parse()
                .unwrap(),
        );
    }
    let ws = create_ws(&app, &member, "Private").await;
    let child = app.reg.resolve(&ws)?;
    let db = child.db()?;
    let page = scalar::<String>(&db, "SELECT id FROM pages LIMIT 1", [])?;
    let cfg = json!({"enabled":true,"trigger":"schedule","pages":[page],"dbs":[]});
    db.execute(
        "INSERT INTO agents VALUES('task','member','Task',?,11)",
        [dump(&cfg)],
    )?;
    db.execute(
        "INSERT INTO jobs VALUES('queued','task',1,'running','',NULL)",
        [],
    )?;
    let request = json!({"ws":ws,"job":"queued","version":11,
        "access":scalar::<i64>(&db,"SELECT CAST(v AS INTEGER) FROM meta WHERE k='access'",[])?});
    agent_bridge::model_access(app.clone(), request.clone()).await?;
    let toggle = |value: bool| -> Result<()> {
        let mut primary = app.reg.primary.db()?;
        tx(&mut primary, true, |d| {
            let owner = auth::who(&app.cfg, &app.reg, &Route::default(), &admin, d)?;
            crate::site_admin::handle(
                &app.reg.primary,
                d,
                &owner,
                &json!({"action":"admin-ban","user":"member","banned":value}),
            )?;
            Ok(())
        })
    };
    toggle(true)?;
    assert_eq!(
        agent_bridge::model_access(app.clone(), request.clone())
            .await
            .unwrap_err()
            .0,
        401
    );
    toggle(false)?;
    assert_eq!(
        agent_bridge::model_access(app.clone(), request.clone())
            .await
            .unwrap_err()
            .0,
        409
    );
    let cut = scalar::<i64>(
        &*app.reg.primary.db()?,
        "SELECT stamp FROM site_session_floors WHERE user_id='member'",
        [],
    )?;
    db.execute(
        "INSERT INTO jobs VALUES('new_job','task',?,'running','',NULL)",
        [cut + 1],
    )?;
    let mut next = request;
    next["job"] = "new_job".into();
    agent_bridge::model_access(app, next).await?;
    Ok(())
}
