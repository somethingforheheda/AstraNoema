//! Realtime notifications never contain note bodies. Re-authorize on page
//! changes and before every presence delivery, including the idle heartbeat.
use crate::{
    auth::{who, Actor},
    common::*,
    http::{blocking, App},
    scope::Scope,
    site::Route,
};
use axum::extract::ws::{CloseFrame, Message, WebSocket};
use std::collections::BTreeSet;
use tokio::sync::broadcast;
use tokio::time::{timeout, Duration as Delay, Instant};
#[derive(Clone)]
struct Notice {
    ws: Option<String>,
    page: Option<String>,
    event: &'static str,
}
#[derive(Clone)]
struct Peer {
    id: String,
    ws: String,
    actor: Actor,
    page: String,
    row: String,
    pos: J,
}
pub struct Hub {
    peers: Mutex<HashMap<String, Peer>>,
    sender: broadcast::Sender<Notice>,
}
impl Hub {
    pub fn new() -> Self {
        Self {
            peers: Mutex::default(),
            sender: broadcast::channel(512).0,
        }
    }
    pub fn broadcast(&self, ws: Option<&str>, event: &'static str) {
        let _ = self.sender.send(Notice {
            ws: ws.map(str::to_string),
            event,
            page: None,
        });
    }
    fn presence(&self, peer: &Peer) {
        if !peer.page.is_empty() {
            let _ = self.sender.send(Notice {
                ws: Some(peer.ws.clone()),
                page: Some(peer.page.clone()),
                event: "presence",
            });
        }
    }
    fn visible(&self, viewer: &Peer, db: Option<&Db>) -> Result<Vec<J>> {
        let mut peers = vec![];
        if viewer.page.is_empty() {
            return Ok(peers);
        }
        let here = self
            .peers
            .lock()
            .map_err(|_| internal())?
            .values()
            .filter(|p| viewer.page == p.page && p.ws == viewer.ws)
            .cloned()
            .collect::<Vec<_>>();
        for mut p in here {
            if let Some(d) = db {
                let Ok(current) = crate::auth::account(d, &p.actor.id) else {
                    continue;
                };
                p.actor.name = current.name;
                p.actor.portrait = current.portrait;
            }
            let mut info = if viewer.actor.public() && !p.actor.public() {
                let id = short(
                    &digest(format!("{}|{}", viewer.actor.share, p.actor.id)),
                    24,
                );
                json!({"id":id,"name":format!("协作者·{}",&id[..3]),"portrait":"collaborator"})
            } else {
                if viewer.actor.public() && viewer.actor.share != p.actor.share {
                    continue;
                }
                json!({"id":p.actor.id,"name":p.actor.name,"portrait":p.actor.portrait})
            };
            info.merge(p.pos.clone());
            peers.push(info);
        }
        Ok(peers)
    }
    // These fields go only to the private AI worker for block conflicts.
    pub fn editing(&self, ws: &str) -> Result<Vec<J>> {
        let peers = self.peers.lock().map_err(|_| internal())?;
        Ok(peers
            .values()
            .filter(|p| p.ws == ws && !p.page.is_empty())
            .map(|p| json!({"user":p.actor.id,"page":p.page,"pos":p.pos,"editing_row":p.row}))
            .collect())
    }
    fn put(&self, p: &Peer) -> Result<()> {
        let mut peers = self.peers.lock().map_err(|_| internal())?;
        need(peers.contains_key(&p.id) || peers.len() < CONNECTION_LIMIT)?;
        peers.insert(p.id.clone(), p.clone());
        Ok(())
    }
}
struct Joined {
    app: Arc<App>,
    id: String,
}
impl Drop for Joined {
    fn drop(&mut self) {
        if let Ok(mut peers) = self.app.live.peers.lock() {
            if let Some(p) = peers.remove(&self.id) {
                self.app.live.presence(&p);
            }
        }
    }
}
// One physical socket can carry several browser tabs. A tab has its own
// peer ID, page, cursor, editing row and lifetime. It never chooses a server
// peer ID. Unpooled clients, including public visitors, retain the old wire.
const CHANNEL_LIMIT: usize = 16;
pub const CONNECTION_LIMIT: usize = 120;

pub fn sharing_enabled() -> bool {
    std::env::var("BOUNDLESS_SHARED_LIVE").as_deref() != Ok("0")
}

struct Channels {
    app: Arc<App>,
    route: Route,
    headers: HeaderMap,
    actor: Actor,
    pooled: bool,
    tabs: HashMap<String, (Peer, Joined)>,
}

impl Channels {
    fn join(&mut self, channel: &str) -> Result<()> {
        need(self.tabs.len() < CHANNEL_LIMIT)?;
        let peer = Peer {
            id: uid(),
            ws: self.route.ws.clone(),
            actor: self.actor.clone(),
            page: String::new(),
            row: String::new(),
            pos: json!({}),
        };
        let lease = Joined {
            app: self.app.clone(),
            id: peer.id.clone(),
        };
        self.app.live.put(&peer)?;
        self.tabs.insert(channel.to_owned(), (peer, lease));
        Ok(())
    }

    // Reauthorize the connection and its page set in one database snapshot.
    // No cached membership or page grant is used to issue a presence packet.
    async fn check(&mut self, only: Option<&str>) -> Result<bool> {
        let requested: Vec<_> = self
            .tabs
            .iter()
            .filter(|(id, _)| only.is_none_or(|key| key == id.as_str()))
            .map(|(id, (p, _))| (id.clone(), p.page.clone(), p.row.clone()))
            .collect();
        let (app, route, headers) = (self.app.clone(), self.route.clone(), self.headers.clone());
        let (actor, grants) = blocking(move || {
            let site = app.reg.resolve(&route.ws)?;
            tx(&mut *site.db()?, false, |db| {
                let actor = who(&app.cfg, &app.reg, &route, &headers, db)?;
                let scope = Scope::new(&site, db, actor.clone())?;
                let grants = requested
                    .iter()
                    .map(|(channel, page, row)| {
                        (
                            channel.clone(),
                            page.is_empty() || scope.role(page) > 0,
                            !row.is_empty()
                                && scope.role(row) > 0
                                && scope.cat.pages.get(row).is_some_and(|p| !p.dbid.is_empty()),
                        )
                    })
                    .collect::<Vec<_>>();
                Ok((actor, grants))
            })
        })
        .await?;
        need(actor.id == self.actor.id && actor.public() == self.actor.public())?;
        self.actor = actor;
        let mut all_allowed = true;
        for (channel, page, row) in grants {
            let (p, _) = self.tabs.get_mut(&channel).ok_or_else(internal)?;
            p.actor = self.actor.clone();
            if !page {
                self.app.live.presence(p);
                p.page.clear();
                p.pos = json!({});
                all_allowed = false;
            }
            if !page || !row {
                p.row.clear();
            }
            self.app.live.put(p)?;
        }
        Ok(all_allowed)
    }

    async fn signal(&mut self, message: &J) -> Result<()> {
        need(message["user"] == self.actor.id)?;
        let channel = if self.pooled {
            let id = message["channel"].s();
            need(ident(id) && id.len() <= 64)?;
            if message["leave"] == true {
                self.tabs.remove(id);
                return Ok(());
            }
            if !self.tabs.contains_key(id) {
                self.join(id)?;
            }
            id
        } else {
            ""
        };
        let (p, _) = self.tabs.get_mut(channel).ok_or_else(internal)?;
        let target = message["page"].s();
        need(!message["page"].yes() || ident(target))?;
        let row = if !target.is_empty() && ident(message["row"].s()) {
            message["row"].s()
        } else {
            ""
        };
        let changed = target != p.page || row != p.row;
        if target != p.page {
            self.app.live.presence(p);
        }
        p.page = target.to_owned();
        p.row = row.to_owned();
        p.pos = json!({});
        if ident(message["block"].s()) {
            p.pos["block"] = message["block"].clone();
        }
        for k in ["start", "end"] {
            if message[k].as_u64().is_some_and(|v| v < 5_000_000) {
                p.pos[k] = message[k].clone();
            }
        }
        if changed {
            self.check(Some(channel)).await?;
        } else {
            self.app.live.put(p)?;
        }
        self.app.live.presence(&self.tabs[channel].0);
        Ok(())
    }

    async fn packet(&mut self, pending: &mut BTreeSet<&'static str>, presence: bool) -> Result<J> {
        let mut body = json!({});
        if presence {
            let allowed = self.check(None).await?;
            if !allowed {
                pending.clear();
                pending.insert("sync");
            }
            let mut pages = HashMap::new();
            for (p, _) in self.tabs.values() {
                if (self.pooled && p.page.is_empty()) || pages.contains_key(&p.page) {
                    continue;
                }
                let visible = if pending.contains("portraits") {
                    let app = self.app.clone();
                    let viewer = p.clone();
                    blocking(move || {
                        tx(&mut *app.reg.resolve(&viewer.ws)?.db()?, false, |db| {
                            app.live.visible(&viewer, Some(db))
                        })
                    })
                    .await?
                } else {
                    self.app.live.visible(p, None)?
                };
                pages.insert(p.page.clone(), visible);
            }
            if self.pooled {
                // Serialize each distinct page only once. The worker forwards
                // just the requesting tab's channel and current page.
                let channels = self
                    .tabs
                    .iter()
                    .filter(|(_, (p, _))| !p.page.is_empty())
                    .map(|(id, (p, _))| (id.as_str(), p.page.as_str()))
                    .collect::<HashMap<_, _>>();
                body = json!({"channels":channels,"peers":pages});
            } else if allowed {
                let p = &self.tabs[""].0;
                body = json!({"page":p.page,"presence":pages.get(&p.page)});
            }
        }
        body["events"] = json!(pending);
        Ok(body)
    }
}

async fn write_packet(socket: &mut WebSocket, value: J) -> Result<()> {
    timeout(
        Delay::from_secs(8),
        socket.send(Message::Text(dump(&value).into())),
    )
    .await
    .map_err(|_| internal())?
    .map_err(|_| internal())
}

pub async fn session(mut socket: WebSocket, app: Arc<App>, r: Route, h: HeaderMap, actor: Actor) {
    let mut rx = app.live.sender.subscribe();
    let mut views = Channels {
        app,
        route: r,
        headers: h,
        actor,
        pooled: false,
        tabs: HashMap::new(),
    };
    let mut pending = BTreeSet::new();
    let mut due = Instant::now() + Delay::from_secs(15);
    let mut next_check = due;
    let mut rate = std::collections::VecDeque::new();
    let mut first = true;
    let run: Result<()> = async {
        views.join("")?;
        loop {
            tokio::select! {
                biased;
                _ = tokio::time::sleep_until(due.min(next_check)) => {
                    if Instant::now() >= next_check { pending.insert("ping"); }
                    let presence = ["presence", "ping", "portraits"].iter().any(|e|pending.contains(e));
                    let packet = views.packet(&mut pending,presence).await?;
                    if presence { next_check = Instant::now() + Delay::from_secs(15); }
                    write_packet(&mut socket,packet).await?;
                    pending.clear();
                    due=Instant::now()+Delay::from_secs(15);
                },
                msg = socket.recv() => {
                    let Some(Ok(msg)) = msg else { return Ok(()) };
                    let text = match msg {
                        Message::Text(t)=>t,
                        Message::Close(_)=>return Ok(()),
                        Message::Ping(_)|Message::Pong(_)=>continue,
                        _=>return Err(invalid()),
                    };
                    need(text.chars().count()<1800)?;
                    let m=parse(&text)?;
                    let stamp=Instant::now();
                    while rate.front().is_some_and(|v|stamp.duration_since(*v)>Delay::from_secs(5)){rate.pop_front();}
                    need(rate.len()<300)?;
                    rate.push_back(stamp);
                    if first && m["pool"]==1 {
                        need(!views.actor.public() && views.route.link.is_empty() &&
                            m["user"]==views.actor.id && m["workspace"]==views.route.ws)?;
                        if !sharing_enabled() {
                            write_packet(&mut socket,json!({"pool":0})).await?;
                            return Ok(());
                        }
                        views.check(None).await?;
                        views.tabs.clear();
                        views.pooled=true;
                        write_packet(&mut socket,json!({"pool":1})).await?;
                    } else {
                        views.signal(&m).await?;
                    }
                    first=false;
                },
                ack=rx.recv()=>{
                    let event=match ack {
                        Ok(ev) if ev.ws.as_ref().is_none_or(|w|w==&views.route.ws) &&
                            ev.page.as_ref().is_none_or(|page|views.tabs.values().any(|(p,_)|page==&p.page))=>ev.event,
                        Ok(_)=>continue,
                        Err(broadcast::error::RecvError::Lagged(_))=>"sync",
                        Err(_)=>return Ok(()),
                    };
                    if pending.is_empty(){ due=Instant::now()+Delay::from_millis(if event=="presence"{16}else{4}); }
                    pending.insert(event);
                }
            }
        }
    }.await;
    if run.is_err() {
        let _ = socket
            .send(Message::Close(Some(CloseFrame {
                code: 4403,
                reason: "".into(),
            })))
            .await;
    }
}
fn changed(a: &J, b: &J) -> HashSet<String> {
    let left = a["blocks"]
        .items()
        .iter()
        .map(|x| (x["id"].s(), x))
        .collect::<indexmap::IndexMap<_, _>>();
    let right = b["blocks"]
        .items()
        .iter()
        .map(|x| (x["id"].s(), x))
        .collect::<indexmap::IndexMap<_, _>>();
    let mut keys = left
        .keys()
        .chain(right.keys())
        .filter(|k| left.get(**k) != right.get(**k))
        .map(|k| k.to_string())
        .collect::<HashSet<_>>();
    let a_ids = left.keys().filter(|k| right.contains_key(**k));
    let b_ids = right.keys().filter(|k| left.contains_key(**k));
    for (i, j) in a_ids.zip(b_ids) {
        if i != j {
            keys.insert(i.to_string());
        }
    }
    if a["title"] != b["title"] {
        keys.insert("_title".into());
    }
    keys
}
const STALE: &str = "目标内容已被修改，请刷新后重新预览。";
const BUSY: &str = "协作者正在编辑同一区块或记录，请稍后重新检查。";
pub fn rebase(s: &Scope, m: &mut J) -> Result<()> {
    use crate::projection::project_page;
    let mut fixes = vec![];
    for (pid, edit) in m["delta"]["pages"].entries() {
        let Some(page_rev) = s.cat.page_rev(pid) else {
            continue;
        };
        let Some(version) = m["versions"]["pages"].get(pid) else {
            continue;
        };
        if *version == page_rev {
            continue;
        }
        ensure(edit.yes() && s.can_write(pid) && s.ai_ok(pid), 409, STALE)?;
        let base = project_page(
            s,
            crate::store::historical(s.db, "pages", pid, version.n(), 64 << 20)?,
        )?;
        let live = project_page(s, raw(s.db, "pages", pid)?)?;
        for other in [&live, edit] {
            ensure(
                changed_keys(&base, other)
                    .into_iter()
                    .all(|k| matches!(k, "blocks" | "updated")),
                409,
                STALE,
            )?;
        }
        let same = |p: &J| {
            p["blocks"]
                .items()
                .iter()
                .map(|b| &b["id"])
                .eq(base["blocks"].items().iter().map(|b| &b["id"]))
        };
        ensure(same(&live) || same(edit), 409, STALE)?;
        let ours = changed(&base, edit);
        ensure(
            !ours.is_empty() && ours.is_disjoint(&changed(&base, &live)),
            409,
            STALE,
        )?;
        fixes.push((
            pid.clone(),
            crate::rich::merge(&base, edit, &live)?,
            page_rev,
        ));
    }
    for (pid, p, rev) in fixes {
        m["delta"]["pages"][&pid] = p;
        m["versions"]["pages"][&pid] = rev.into();
    }
    Ok(())
}
pub fn guard(hub: &Hub, s: &Scope, delta: &J) -> Result<()> {
    let pages = &delta["pages"];
    let dbs = &delta["dbs"];
    for peer in hub.editing(&s.site.id)? {
        if peer["user"] == s.u.id {
            continue;
        }
        let row = peer["editing_row"].s();
        let pid = peer["page"].s();
        let bid = peer["pos"]["block"].s();
        for id in [row, pid] {
            if id.is_empty() || id == pid && id != row && bid.is_empty() {
                continue;
            }
            let Some(r) = s.cat.pages.get(id) else {
                continue;
            };
            if id == row {
                ensure(pages.get(id).is_none(), 409, BUSY)?;
            }
            if !r.dbid.is_empty() {
                if let Some(d) = dbs.get(&r.dbid) {
                    ensure(
                        d.yes()
                            && !d["trash"].yes()
                            && raw(s.db, "dbs", &r.dbid)?["columns"] == d["columns"],
                        409,
                        BUSY,
                    )?;
                }
            }
        }
        if !bid.is_empty() && s.cat.pages.contains_key(pid) {
            if let Some(new) = pages.get(pid) {
                let old = crate::projection::project_page(s, raw(s.db, "pages", pid)?)?;
                ensure(
                    new.yes() && !new["trash"].yes() && !changed(&old, new).contains(bid),
                    409,
                    BUSY,
                )?;
            }
        }
    }
    Ok(())
}
