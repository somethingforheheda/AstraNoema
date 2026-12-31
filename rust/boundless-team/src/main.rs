#![forbid(unsafe_code)]
//! AstraNoema server for personal and shared workspaces.
mod admin;
mod agent;
mod agent_bridge;
mod agent_guard;
mod agent_history;
#[cfg(test)]
mod agent_tests;
mod auth;
#[cfg(test)]
mod column_guard_tests;
mod common;
mod dispatch;
mod files;
mod grants;
mod http;
mod live;
mod markdown;
mod mcp;
mod merge;
mod oauth;
mod overlay;
mod page_search;
mod preferences;
mod projection;
mod reach;
mod refs;
mod review;
mod rich;
mod schema;
mod scope;
mod sharing;
mod site;
mod site_accounts;
mod site_admin;
mod site_identity;
mod site_verification;
mod social;
mod storage_quota;
mod store;
mod tool_api;
mod tool_db;
mod tool_design;
mod tool_scope;
mod tool_write;
mod worker;
mod workspaces;
mod y_document;

use common::*;
use site::{Config, Site};
use tokio::{
    net::TcpListener,
    signal::unix::{signal, SignalKind},
};
#[cfg(target_env = "musl")]
#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;
fn main() {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(10)
        .enable_all()
        .build()
        .expect("runtime");
    if let Err(Problem(code, _)) = rt.block_on(run()) {
        eprintln!("AstraNoema startup or service failure ({code}). Check arguments, paths, assets, worker status and database.");
        std::process::exit(1);
    }
}
async fn run() -> Result<()> {
    let mut args = std::env::args().skip(1).peekable();
    if args.peek().is_some_and(|arg| arg == "--verify-copy") {
        args.next();
        let copy = PathBuf::from(args.next().ok_or_else(invalid)?);
        need(args.next().is_none())?;
        let registry = site::Registry::new(Site::open(copy, String::new(), false)?);
        let total = registry.prepare_children(true)?;
        println!("AstraNoema: verified {total} workspaces");
        return Ok(());
    }
    let mut web = 29664u16;
    let mut cli = None;
    let mut origin = String::new();
    let mut data = PathBuf::from(".team-data");
    let mut base = std::env::current_dir()?;
    let mut lab = false;
    let mut container_web = false;
    let mut python = None;
    let mut launcher = None;
    while let Some(key) = args.next() {
        if key == "--lab" {
            lab = true;
            continue;
        }
        if key == "--container-web" {
            container_web = true;
            continue;
        }
        let value = args.next().ok_or_else(invalid)?;
        match key.as_str() {
            "--ai-python" => python = Some(PathBuf::from(value)),
            "--worker-launcher" => launcher = Some(PathBuf::from(value)),
            "--port" | "--web-port" => web = value.parse().map_err(|_| invalid())?,
            "--cli-port" => cli = Some(value.parse::<u16>().map_err(|_| invalid())?),
            "--origin" => origin = value.trim_end_matches('/').to_ascii_lowercase(),
            "--data" => data = PathBuf::from(value),
            "--root" => base = PathBuf::from(value),
            _ => return Err(invalid()),
        }
    }
    need(web >= 1024 && cli.is_none_or(|p| p >= 1024 && p != web))?;
    let local = format!("http://127.0.0.1:{web}");
    if origin.is_empty() {
        origin = local.clone();
    }
    let secure = origin.starts_with("https://");
    let parsed = origin.parse::<axum::http::Uri>().map_err(|_| invalid())?;
    let host = parsed.authority().ok_or_else(invalid)?.as_str().to_string();
    if secure {
        need(
            !lab && cli.is_some()
                && origin == format!("https://{host}")
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".:-".contains(&b))
                && host.split(':').next().is_some_and(|s| {
                    s.split('.').all(|v| {
                        !v.is_empty() && v.len() <= 63 && !v.starts_with('-') && !v.ends_with('-')
                    })
                }),
        )?;
    } else {
        need(origin == local || lab && origin == "http://testserver")?;
    }
    need(!container_web || !lab)?;
    let service = match python {
        Some(python) => Some(worker::Worker {
            python,
            launcher,
            dir: worker::PrivateDir::new()?,
        }),
        None => None,
    };
    let socket = service.as_ref().map(|svc| svc.dir.socket());
    let base = base.canonicalize()?;
    let cfg = Config {
        origin,
        host,
        secure,
        web,
        cli,
        remote_mcp: std::env::var("BOUNDLESS_REMOTE_MCP").as_deref() != Ok("0"),
        lab,
        base,
        max_file: std::env::var("INK_MAX_FILE_BYTES")
            .map_or(Ok(0), |s| s.parse().map_err(|_| invalid()))?,
        socket,
    };
    // A container port is reachable from the bridge even when the published
    // host port is loopback. Never bootstrap a workspace on this socket.
    let existing_only = secure || container_web;
    // Initialize only an absent or empty directory. A missing database in a
    // populated volume must never be replaced by a fresh workspace.
    let initialize = !existing_only
        && (!data.try_exists()? || std::fs::read_dir(&data)?.next().is_none());
    let site = Site::open(data, String::new(), initialize)?;
    if existing_only {
        let db = site.db()?;
        need(
            found(
                &db,
                "SELECT 1 FROM users WHERE kind='owner' AND disabled=0 AND verifier IS NOT NULL",
                [],
            )?,
        )?;
    }
    let app = http::App::init(cfg, site)?;
    site_accounts::recover_local_accounts(&app.reg)?;
    if service.is_some() {
        app.reg.prepare_children(false)?;
    }
    let stop = tokio_util::sync::CancellationToken::new();
    let web_bind = if container_web {
        "0.0.0.0"
    } else {
        "127.0.0.1"
    };
    let web = TcpListener::bind((web_bind, app.cfg.web)).await?;
    let cli = match app.cfg.cli {
        Some(p) => Some(TcpListener::bind(("127.0.0.1", p)).await?),
        None => None,
    };
    let mut term = signal(SignalKind::terminate())?;
    let mut int = signal(SignalKind::interrupt())?;
    let handle = if let Some(worker) = service {
        Some(worker.start(app.clone(), stop.clone()).await?)
    } else {
        None
    };
    let mut tasks = tokio::task::JoinSet::new();
    for (listen, cli) in [(Some(web), false), (cli, true)] {
        if let Some(listener) = listen {
            let shutdown = stop.clone();
            let routes = http::routes(app.clone(), cli);
            tasks.spawn(async move {
                axum::serve(listener, routes)
                    .with_graceful_shutdown(shutdown.cancelled_owned())
                    .await
            });
        }
    }
    println!("AstraNoema · Rust · ready");
    tokio::select! {_=term.recv()=>(),_=int.recv()=>(),_=tasks.join_next()=>return Err(internal())}
    stop.cancel();
    let _ = tokio::time::timeout(Duration::from_secs(15), async {
        while tasks.join_next().await.is_some() {}
    })
    .await;
    if let Some(t) = handle {
        let _ = t.await;
    }
    Ok(())
}
