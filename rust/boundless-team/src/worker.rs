//! The Rust process is the only HTTP listener. AI runs as a supervised
//! subprocess in a private directory, with a second socket for invalidations
//! and one-shot native proposal submission. No request forwarding
//! outside the explicit three POST routes, no retry of a generation or edit.
use crate::{
    agent_bridge, auth,
    common::*,
    http::{self, App},
    site::*,
};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use std::{
    os::unix::fs::{DirBuilderExt, FileTypeExt, PermissionsExt},
    process::Stdio,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    process::{Child, Command},
    time::{sleep, timeout},
};
use tokio_util::sync::CancellationToken;
pub struct PrivateDir {
    root: PathBuf,
}
impl PrivateDir {
    pub fn new() -> Result<Self> {
        let mut tmp = std::env::temp_dir();
        if tmp.as_os_str().len() > 54 {
            tmp = PathBuf::from("/tmp");
        }
        let root = tmp.join(format!("bl-team-{}", uid()));
        std::fs::DirBuilder::new().mode(0o700).create(&root)?;
        Ok(Self { root })
    }
    pub fn socket(&self) -> PathBuf {
        self.root.join("ai.sock")
    }
}
impl Drop for PrivateDir {
    fn drop(&mut self) {
        for name in ["ai.sock", "live.sock"] {
            let _ = std::fs::remove_file(self.root.join(name));
        }
        let _ = std::fs::remove_dir(&self.root);
    }
}
pub struct Worker {
    pub python: PathBuf,
    pub launcher: Option<PathBuf>,
    pub dir: PrivateDir,
}
fn down() -> Problem {
    err(503, "AI 服务正在重新连接，请稍后再试")
}
async fn event(app: Arc<App>, mut stream: UnixStream) -> Result<()> {
    let mut line = String::new();
    let mut reader = BufReader::new(&mut stream);
    timeout(
        Duration::from_secs(2),
        (&mut reader).take(2049).read_line(&mut line),
    )
    .await
    .map_err(|_| down())??;
    need(line.len() <= 2048 && line.ends_with('\n'))?;
    let v = parse(&line)?;
    let ws = v["ws"].as_str().ok_or_else(invalid)?;
    need(ws.is_empty() || ident(ws))?;
    let reply = match v["op"].s() {
        "propose" => {
            // Reserve memory independently of the database writer. A slow
            // upload must not delay human commits or presence events.
            let _slot = http::permit(&app.proposals).await?;
            let key = v["run"].s();
            if let Err(Problem(status, problem)) = app.runs.verify(key, ws) {
                json!({"status":status,"error":problem["message"]})
            } else {
                let size = v["size"]
                    .as_u64()
                    .filter(|n| (1..=64 << 20).contains(n))
                    .ok_or_else(invalid)?;
                // Never accept a notebook change from the network-facing router.
                // The supervisor has already authenticated this single-use run.
                let mut bytes = vec![0; size as usize];
                timeout(Duration::from_secs(10), reader.read_exact(&mut bytes))
                    .await
                    .map_err(|_| down())??;
                match agent_bridge::propose(app.clone(), key, ws, bytes).await {
                    Ok(result) => json!({"status":200,"result":result}),
                    Err(Problem(status, problem)) => {
                        json!({"status":status,"error":problem["message"]})
                    }
                }
            }
        }
        "model-access" => match agent_bridge::model_access(app.clone(), v).await {
            Ok(()) => json!({"status":200}),
            Err(Problem(status, problem)) => json!({"status":status,"error":problem["message"]}),
        },
        "peers" => json!(app.live.editing(ws)?),
        "sync" => {
            app.live.broadcast(Some(ws), "sync");
            J::Bool(true)
        }
        "discussion" => {
            app.live.broadcast(Some(ws), "discussion");
            J::Bool(true)
        }
        _ => return Err(denied()),
    };
    let mut msg = serde_json::to_vec(&reply)?;
    msg.push(b'\n');
    timeout(Duration::from_secs(2), stream.write_all(&msg))
        .await
        .map_err(|_| down())??;
    Ok(())
}
async fn events(app: Arc<App>, listener: UnixListener, stop: CancellationToken) {
    loop {
        tokio::select! {
        _=stop.cancelled()=>break,
        incoming=listener.accept()=>match incoming{
        Ok((s,_))=>{
        let a=app.clone();
        tokio::spawn(async move{let _=event(a,s).await;});
        },
        Err(_)=>sleep(Duration::from_millis(100)).await
        }
        }
    }
}
impl Worker {
    async fn launch(&self, app: &App) -> Result<Child> {
        let path = self.dir.socket();
        if let Ok(st) = path.symlink_metadata() {
            need(st.file_type().is_socket())?;
            std::fs::remove_file(&path)?;
        }
        let mut command = Command::new(&self.python);
        if let Some(script) = &self.launcher {
            command.args(["-BIs", "-u"]).arg(script).arg("--ai-worker");
        } else {
            command.args(["-B", "-m", "team.worker"]);
        }
        command
            .current_dir(&app.cfg.base)
            .arg("--origin")
            .arg(&app.cfg.origin)
            .arg("--data")
            .arg(&app.reg.primary.root)
            .arg("--socket")
            .arg(&path)
            .arg("--events")
            .arg(self.dir.root.join("live.sock"))
            .env("LANGSMITH_TRACING", "false")
            .env("LANGCHAIN_TRACING", "false")
            .env("LANGCHAIN_TRACING_V2", "false")
            .stdin(Stdio::piped())
            .kill_on_drop(true);
        if app.cfg.lab {
            command.arg("--mock");
        }
        let mut child = command.spawn()?;
        for _ in 0..200 {
            if child.try_wait()?.is_some() {
                return Err(down());
            }
            if path.exists() && UnixStream::connect(&path).await.is_ok() {
                return Ok(child);
            }
            sleep(Duration::from_millis(50)).await;
        }
        Err(down())
    }
    pub async fn start(
        self,
        app: Arc<App>,
        stop: CancellationToken,
    ) -> Result<tokio::task::JoinHandle<()>> {
        let path = self.dir.root.join("live.sock");
        let listener = UnixListener::bind(&path)?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        tokio::spawn(events(app.clone(), listener, stop.clone()));
        let mut child = self.launch(&app).await?;
        Ok(tokio::spawn(async move {
            loop {
                // Child::wait closes its owned stdin. Keep our side of the
                // lifetime pipe open until the supervisor actually stops.
                let lifetime = child.stdin.take();
                tokio::select! {
                _=stop.cancelled()=>{
                drop(lifetime);
                if timeout(Duration::from_secs(14),child.wait()).await.is_err(){let _=child.kill().await;}
                break;
                },
                _=child.wait()=>eprintln!("AI worker exited. Restarting without replaying pending operations.")
                }
                let mut pause = 1;
                loop {
                    tokio::select! {_=stop.cancelled()=>return,_=sleep(Duration::from_secs(pause))=>()}
                    match self.launch(&app).await {
                        Ok(c) => {
                            child = c;
                            break;
                        }
                        Err(_) => pause = (pause * 2).min(30),
                    }
                }
            }
        }))
    }
}
pub async fn forward(
    app: Arc<App>,
    route: Route,
    headers: HeaderMap,
    body: Body,
) -> Result<Response> {
    need(
        route.link.is_empty()
            && matches!(
                route.path.as_str(),
                "/api/ai" | "/api/extract" | "/api/transcribe" | "/api/calendar"
            )
            && !headers.contains_key("authorization"),
    )?;
    let Some(path) = app.cfg.socket.clone() else {
        if route.path == "/api/calendar" {
            return Err(err(503, "此服务器未启用日历订阅，请改用日历文件"));
        }
        return Err(err(503, "此服务器未启用 AI 服务"));
    };
    let a = app.clone();
    let r = route.clone();
    let h = headers.clone();
    let lane = http::db_lane(&app, false).await?;
    let actor = http::blocking(move || {
        let _lane = lane;
        let site = a.reg.resolve(&r.ws)?;
        tx(&mut *site.db()?, false, |d| {
            let actor = auth::who(&a.cfg, &a.reg, &r, &h, d)?;
            need(!actor.public() && !actor.sid.starts_with("api:"))?;
            Ok((actor.id, actor.sid))
        })
    })
    .await?;
    let cap = match route.path.as_str() {
        "/api/calendar" => {
            http::require_json(&headers)?;
            16 << 10
        }
        "/api/extract" => 15 << 20,
        "/api/transcribe" => 25 << 20,
        _ => {
            http::require_json(&headers)?;
            26 << 20
        }
    };
    let bytes = http::bytes(body, cap).await?;
    let mut lease = None;
    if route.path == "/api/ai" {
        let request: J = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        if agent_bridge::manual(request["action"].s()) {
            return agent_bridge::resolve(app, route, headers, actor, request).await;
        }
        if request["action"] == "generate" {
            lease = Some(app.runs.bind(&route, &headers, actor, request)?);
        }
    }
    let mut req = axum::http::Request::builder()
        .method("POST")
        .uri(format!("{}{}", route.prefix(), route.path))
        .header(header::HOST, &app.cfg.host)
        .header(header::ORIGIN, &app.cfg.origin)
        .header("x-boundless", "1")
        .header(header::CONTENT_LENGTH, bytes.len())
        .header("connection", "close");
    for key in ["content-type", "x-document-type", "x-actor"] {
        if let Some(v) = headers.get(key) {
            req = req.header(key, v);
        }
    }
    if let Some(permit) = &lease {
        req = req.header("x-boundless-run", permit.key.as_str());
    }
    let mut cookies = vec![];
    for scope in [route.scope(), String::new()] {
        let name = cookie_id(&app.cfg, &scope);
        let val = cookie(&headers, &name);
        if !val.is_empty() && val.len() <= 128 && ident(val) {
            cookies.push(format!("{name}={val}"));
        }
        if route.ws.is_empty() {
            break;
        }
    }
    req = req.header(header::COOKIE, cookies.join("; "));
    let req = req.body(Body::from(bytes)).map_err(|_| invalid())?;
    let channel = timeout(Duration::from_secs(3), UnixStream::connect(&path))
        .await
        .map_err(|_| down())?
        .map_err(|_| down())?;
    let (mut sender, conn) = http1::handshake::<_, Body>(TokioIo::new(channel))
        .await
        .map_err(|_| down())?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    let result = timeout(Duration::from_secs(240), sender.send_request(req))
        .await
        .map_err(|_| err(504, "等待 AI 服务超时"))?
        .map_err(|_| down())?;
    let mut out = Response::builder().status(result.status());
    for key in [
        "content-type",
        "x-accel-buffering",
        "x-boundless-chat-id",
        "retry-after",
    ] {
        if let Some(value) = result.headers().get(key) {
            out = out.header(key, value);
        }
    }
    if result.status() == StatusCode::INTERNAL_SERVER_ERROR {
        return Err(err(502, "AI 任务处理失败，请检查对话记录"));
    }
    // Hyper's response body provides downstream backpressure and cancellation.
    out.body(agent_bridge::watch(result.into_body(), lease))
        .map_err(|_| internal())
}

#[cfg(test)]
#[path = "worker_tests.rs"]
mod tests;
