//! Trace external roots into a deleted block run, including inaccessible
//! references. Internal cycles alone do not keep an orphaned subtree alive.
use crate::{common::*, scope::Scope};
#[derive(Clone, Hash, Eq, PartialEq)]
pub enum Node {
    Root,
    Dead,
    Page(String),
    Db(String),
}
pub struct Graph {
    pub pages: HashSet<String>,
    pub dbs: HashSet<String>,
    tree: HashMap<String, (String, String, bool)>,
    tables: HashMap<String, J>,
    edges: HashMap<Node, HashSet<Node>>,
}
impl Graph {
    pub fn new(pages: HashSet<String>, dbs: HashSet<String>) -> Self {
        Self {
            pages,
            dbs,
            tree: HashMap::new(),
            tables: HashMap::new(),
            edges: HashMap::new(),
        }
    }
    pub fn page(&mut self, id: &str, p: &J) {
        self.tree.insert(
            id.to_owned(),
            (p["parent"].s().into(), p["db"].s().into(), p["trash"].yes()),
        );
    }
    pub fn table(&mut self, id: &str, d: J) {
        self.tables.insert(id.to_owned(), d);
    }
    fn owner(&self, pid: &str) -> Node {
        let mut p = pid;
        for _ in 0..=140 {
            let Some((parent, did, trash)) = self.tree.get(p) else {
                return Node::Root;
            };
            if *trash {
                return Node::Dead;
            }
            if self.pages.contains(p) {
                return Node::Page(p.into());
            }
            if self.dbs.contains(did) {
                return Node::Db(did.clone());
            }
            p = parent;
        }
        Node::Dead
    }
    fn database(&self, did: &str) -> Node {
        if self.dbs.contains(did) {
            return Node::Db(did.into());
        }
        self.tables
            .get(did)
            .map(|d| self.owner(d["page"].s()))
            .unwrap_or(Node::Root)
    }
    fn edge(&mut self, src: &Node, dst: Node) {
        if !matches!(dst, Node::Dead | Node::Root) && !matches!(src, Node::Dead) && src != &dst {
            self.edges.entry(src.clone()).or_default().insert(dst);
        }
    }
    pub fn pin(&mut self, id: &str) {
        self.edge(&Node::Root, self.owner(id));
    }
    fn links(&mut self, src: &Node, value: &J) {
        static RE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r##"(?:#/|data-ref\s*=\s*["'])([A-Za-z0-9_-]+)"##).unwrap()
        });
        for m in RE.captures_iter(value.s()) {
            self.edge(src, self.owner(&m[1]));
        }
        for v in value.items() {
            self.links(src, v);
        }
    }
    pub fn scan(&mut self, pid: &str, p: &J) {
        let src = self.owner(pid);
        if src == Node::Dead {
            return;
        }
        for b in p["blocks"].items() {
            if b["page"].yes() {
                self.edge(&src, self.owner(b["page"].s()));
            }
            if b["db"].yes() {
                self.edge(&src, self.database(b["db"].s()));
            }
            for k in ["html", "cells", "url", "href"] {
                self.links(&src, &b[k]);
            }
        }
        if let Some(d) = self.tables.get(p["db"].s()) {
            let keys = d["columns"]
                .items()
                .iter()
                .map(|c| (c["id"].s().to_owned(), c["type"] == "relation"))
                .collect::<Vec<_>>();
            for (k, relation) in keys {
                let v = &p["props"][k];
                if relation {
                    for target in map_strings(v) {
                        self.edge(&src, self.owner(target));
                    }
                } else {
                    self.links(&src, v);
                }
            }
        }
    }
    pub fn live(mut self) -> HashSet<Node> {
        // An externally referenced nested database needs its host to survive.
        for did in &self.dbs {
            if let Some(d) = self.tables.get(did) {
                let src = Node::Db(did.clone());
                let dst = self.owner(d["page"].s());
                if !matches!(dst, Node::Root | Node::Dead) && src != dst {
                    self.edges.entry(src).or_default().insert(dst);
                }
            }
        }
        for (did, d) in &self.tables {
            if d["trash"].yes() {
                continue;
            }
            let src = self.database(did);
            if src == Node::Dead {
                continue;
            }
            for c in d["columns"].items() {
                if c["type"] == "relation" && c["target"].yes() {
                    let dst = self.database(c["target"].s());
                    if !matches!(dst, Node::Root | Node::Dead) && src != dst {
                        self.edges.entry(src.clone()).or_default().insert(dst);
                    }
                }
            }
        }
        let mut live = HashSet::new();
        let mut stack = vec![Node::Root];
        while let Some(src) = stack.pop() {
            for dst in self.edges.remove(&src).unwrap_or_default() {
                if live.insert(dst.clone()) {
                    stack.push(dst);
                }
            }
        }
        live
    }
}
pub fn preserve(s: &Scope, before: &J, pending: &mut J) -> Result<bool> {
    let pages = &pending["pages"];
    let dbs = &pending["dbs"];
    if !pages
        .entries()
        .values()
        .chain(dbs.entries().values())
        .any(|p| p.is_null() || p["trash"].yes())
    {
        return Ok(false);
    }
    let mut graph = Graph::new(HashSet::new(), HashSet::new());
    let mut removed = HashMap::new();
    // A second commit may remove the last visible view or row link long
    // after the source block went away. Check all live external references.
    for (did, item) in dbs.entries() {
        if item["trash"].yes()
            && s.cat.dbs.contains_key(did)
            && !raw(s.db, "dbs", did)?["trash"].yes()
        {
            graph.dbs.insert(did.clone());
        }
    }
    for (pid, old) in before.entries() {
        let p = &pages[pid];
        if p.is_null() || p["trash"].yes() {
            continue;
        }
        let ids = p["blocks"]
            .items()
            .iter()
            .map(|b| b["id"].s())
            .collect::<HashSet<_>>();
        let left = p["blocks"]
            .items()
            .iter()
            .filter(|b| b["type"] == "page")
            .map(|b| b["page"].s())
            .collect::<HashSet<_>>();
        for b in old["blocks"].items() {
            if ids.contains(b["id"].s()) || b["linked"].yes() {
                continue;
            }
            let id = b["page"].s();
            if b["type"] == "page" && pages[id]["trash"].yes() {
                graph.pages.insert(id.to_owned());
                if !left.contains(id) {
                    removed.insert(id, pid);
                }
            }
        }
    }
    // Reject deletion of a host or a permanent purge when keeping a live
    // database would otherwise require changing its permission owner.
    let hosts = pages
        .entries()
        .iter()
        .filter_map(|(key, p)| {
            let old = s.cat.pages.get(key)?;
            (!graph.pages.contains(key)
                && (p.is_null()
                    || (p["trash"].yes() && !old.trash && !graph.dbs.contains(p["db"].s()))))
            .then_some(key.as_str())
        })
        .collect::<HashSet<_>>();
    let mut protected_hosts = dbs
        .entries()
        .iter()
        .filter(|(_, d)| d.is_null())
        .map(|(k, _)| k.clone())
        .collect::<HashSet<_>>();
    if !hosts.is_empty() {
        for (did, table) in &s.cat.dbs {
            let mut pid = table.page.as_str();
            for _ in 0..=140 {
                if hosts.contains(pid) {
                    protected_hosts.insert(did.clone());
                    break;
                }
                let Some(row) = s.cat.pages.get(pid) else {
                    break;
                };
                pid = &row.parent;
            }
        }
    }
    graph.dbs.extend(protected_hosts.iter().cloned());
    if graph.pages.is_empty() && graph.dbs.is_empty() {
        return Ok(false);
    }
    for (k, row) in s.cat.pages.iter() {
        graph
            .tree
            .insert(k.clone(), (row.parent.clone(), row.dbid.clone(), row.trash));
    }
    for (k, p) in pages.entries() {
        if p.is_null() {
            // Keep the path from a purged descendant to its table for
            // incoming references. Outgoing edges are skipped below.
            if let Some((_, _, trash)) = graph.tree.get_mut(k) {
                *trash = false;
            }
        } else if !graph.pages.contains(k) && !graph.dbs.contains(p["db"].s()) {
            graph.page(k, p);
        }
    }
    for k in s.cat.dbs.keys() {
        graph.table(k, raw(s.db, "dbs", k)?);
    }
    for (k, d) in dbs.entries() {
        if d.is_null() {
            if let Some(prior) = graph.tables.get_mut(k) {
                prior.drop_key("columns");
            }
        } else if !graph.dbs.contains(k) {
            graph.table(k, d.clone());
        }
    }
    for r in all(s.db, "SELECT prefs FROM users WHERE disabled=0", [])? {
        let p = parse(r["prefs"].s())?;
        graph.pin(p["home"].s());
        for id in map_strings(&p["favorites"]) {
            graph.pin(id);
        }
    }
    for r in all(s.db,"SELECT pid FROM access_links WHERE expires>? UNION SELECT a.pid FROM acl a WHERE a.role>0 AND (a.subject='members' OR EXISTS (SELECT 1 FROM users u WHERE u.id=a.subject AND u.disabled=0 AND u.kind!='anonymous') OR EXISTS (SELECT 1 FROM spaces s WHERE s.id=a.subject)) UNION SELECT pid FROM invites WHERE expires>?",[now(),now()])?{graph.pin(r["pid"].s());}
    let mut st = s.db.prepare_cached("SELECT id,data FROM pages")?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let id: String = r.get(0)?;
        if let Some(p) = pages.get(&id) {
            if p.is_null() {
                continue;
            }
            if !graph.pages.contains(&id) && !graph.dbs.contains(p["db"].s()) {
                graph.scan(&id, p);
                continue;
            }
        }
        graph.scan(&id, &parse(&r.get::<_, String>(1)?)?);
    }
    for (id, p) in pages.entries() {
        if !s.cat.pages.contains_key(id) {
            graph.scan(id, p);
        }
    }
    let mut detached = false;
    for node in graph.live() {
        match node {
            Node::Page(k) => {
                let p = &mut pending["pages"][&k];
                p.drop_key("trash");
                p.drop_key("removedAt");
                p.drop_key("removedSlot");
                if removed
                    .get(k.as_str())
                    .is_some_and(|id| p["parent"] == id.as_str() && s.area(id) == "mine")
                    && !p["db"].yes()
                    && s.u.member()
                    && s.role(&k) == FULL
                {
                    p["parent"] = J::Null;
                    detached = true;
                }
            }
            Node::Db(k) => {
                ensure(
                    !protected_hosts.contains(&k),
                    409,
                    "数据库仍被引用，请先移除相关引用再删除",
                )?;
                let d = &mut pending["dbs"][&k];
                let stamp = d["trash"].clone();
                d.drop_key("trash");
                d.drop_key("removed");
                for p in pending["pages"].map_mut()?.values_mut() {
                    if p["db"] == k && p["trash"] == stamp {
                        p.drop_key("trash");
                    }
                }
            }
            _ => (),
        }
    }
    Ok(detached)
}
