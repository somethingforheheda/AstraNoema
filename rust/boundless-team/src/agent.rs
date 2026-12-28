//! The built-in agent submits *proposals*, never per-user credentials or
//! approval decisions. Resolve sealed mutations using the same transaction
//! validation, concurrency guard and undo engine as native tools.
use crate::{
    agent_guard as guard, agent_history as history,
    common::*,
    live::Hub,
    markdown,
    projection::project_page,
    review::{self, TTL},
    scope::Scope,
};

pub(crate) fn appended(ops: &J) -> J {
    let mut ids = vec![];
    for op in ops.items() {
        if op["tool"] != "append_markdown" || op["arguments"]["after_block_id"].yes() {
            return json!([]);
        }
        if op["blocks"].yes() {
            ids.extend_from_slice(op["blocks"].items())
        } else {
            ids.push(op["block"].clone())
        }
    }
    J::Array(ids)
}

fn split_possible(s: &Scope, d: &J) -> Result<bool> {
    if !d["independent"].yes() || d["ops"].items().len() < 2 {
        return Ok(false);
    }
    let did = d["ops"][0]["arguments"]["database_id"].s();
    if !s.cat.dbs.contains_key(did) {
        return Ok(false);
    }
    let delta = &d["message"]["delta"];
    let db = &delta["dbs"][did];
    let mut rows = HashSet::new();
    for op in d["ops"].items() {
        let rid = op["record"].s();
        if op["tool"] != "create_record"
            || op["arguments"]["database_id"] != did
            || op["arguments"]["parent_record_id"].yes()
            || !rows.insert(rid)
            || s.cat.pages.contains_key(rid)
            || delta["pages"][rid]["db"] != did
        {
            return Ok(false);
        }
    }
    let original = crate::projection::project_db(s, raw(s.db, "dbs", did)?)?;
    Ok(delta["dbs"].entries().len() == 1
        && original["columns"] == db["columns"]
        && !db["columns"]
            .items()
            .iter()
            .any(|c| c["type"] == "relation")
        && delta["pages"]
            .entries()
            .keys()
            .all(|p| rows.contains(p.as_str()) || db["page"] == *p))
}
fn choose(s: &Scope, d: &mut J, selected: &J) -> Result<HashSet<String>> {
    if selected.is_null() {
        return Ok(HashSet::new());
    }
    let chosen = string_set(selected);
    ensure(
        !chosen.is_empty() && chosen.len() == selected.items().len() && split_possible(s, d)?,
        422,
        "没有可单独执行的记录",
    )?;
    let mut omitted = d["ops"]
        .items()
        .iter()
        .map(|op| op["record"].s().to_owned())
        .collect::<HashSet<_>>();
    for key in chosen {
        ensure(ident(key) && omitted.remove(key), 422, "记录不属于本次计划")?;
    }
    let did = d["ops"][0]["arguments"]["database_id"].s().to_owned();
    let delta = &mut d["message"]["delta"];
    for id in &omitted {
        delta["pages"].drop_key(id);
    }
    let table = &mut delta["dbs"][did];
    table["order"]
        .list_mut()?
        .retain(|id| !omitted.contains(id.s()));
    table["seq"] = (table["seq"].n() - omitted.len() as i64).into();
    Ok(omitted)
}

fn commit(hub: &Hub, s: &Scope, id: &str, d: &J, action: &str) -> Result<(i64, i64)> {
    let rev = review::apply(
        hub,
        s,
        id,
        &d["message"],
        &appended(&d["ops"]),
        review::Channel::Agent,
    )?;
    audit(s.db, &s.u.id, action, id)?;
    let created: i64 = scalar(
        s.db,
        "SELECT created FROM ai_undo WHERE id=? AND user=?",
        params![id, s.u.id],
    )?;
    Ok((rev, created + TTL))
}

pub fn propose(hub: &Hub, s: &Scope, r: &J, mut body: J) -> Result<(J, bool)> {
    let mut d = body["draft"].take();
    let id = uid();
    guard::check(s, &mut d, Some(r))?;
    d["message"]["label"] = "AI · 确认修改".into();
    d["independent"] = split_possible(s, &d)?.into();
    if !guard::rememberable(s, &d)? {
        d["rememberPage"] = J::Null
    }
    if !guard::chat_target(s, r, &d)? {
        d["chatTarget"] = J::Null;
    }
    let stamp = now();
    let mut card = json!({"id":id,"expires":stamp+TTL,"independent":d["independent"],"audience":d["audience"],"approval":body["approval"]});
    if r["remember"].yes() {
        card["rememberPage"] = d["rememberPage"].clone();
        card["chatTarget"] = d["chatTarget"].clone();
    }
    if r["approval"] == "review" && r["chatGrant"].yes() && !guard::chat_consent(s, r)? {
        card["chatRevoked"] = true.into();
    }
    if body["reviewReason"].yes() {
        card["reviewReason"] = body["reviewReason"].clone()
    }
    s.db.execute("DELETE FROM plans WHERE created<?", [stamp - TTL])?;
    let decision = body["decision"].s();
    let auto = guard::automatic(s, r, &d, decision)?;
    if auto {
        if r["runId"].yes() {
            need(ident(r["runId"].s()))?;
            ensure(
                s.db.execute(
                    "INSERT INTO receipts VALUES(?,?,?,'{}') ON CONFLICT(uid,request) DO NOTHING",
                    params![s.u.id, format!("ai:{}", r["runId"].s()), id],
                )? == 1,
                409,
                "任务已完成，未重复写入",
            )?;
        }
        let page = matches!(decision, "page" | "chat");
        d["message"]["label"] = if page {
            "AI · 本次对话内编辑"
        } else {
            "AI · 已审核并新增"
        }
        .into();
        let (rev, deadline) = commit(
            hub,
            s,
            &id,
            &d,
            if page {
                "ai-session-edit"
            } else {
                "ai-review-add"
            },
        )?;
        card.merge(json!({"status":"已执行","automatic":true,"undoUntil":deadline,"revision":rev}));
        if decision == "chat" {
            card["usedChatConsent"] = true.into()
        } else if page {
            card["usedPageConsent"] = true.into()
        }
    } else {
        if decision != "ask" {
            card["reviewReason"] = "请核对当前修改和共享范围".into()
        }
        review::preview(
            hub,
            s,
            &id,
            &d["message"],
            &appended(&d["ops"]),
            review::Channel::Agent,
        )?;
        s.db.execute(
            "INSERT INTO plans VALUES(?,?,?,?)",
            params![id, s.u.id, stamp, s.site.seal(&d)?],
        )?;
        if d["chatTarget"].yes() {
            s.db.execute("INSERT INTO ai_chat_offers(plan) VALUES(?)", [&id])?;
        }
    }
    Ok((history::finish(s, r, &mut body, card, &d)?, auto))
}

fn approve(hub: &Hub, s: &Scope, id: &str, m: &J) -> Result<J> {
    let blob = maybe::<Vec<u8>>(
        s.db,
        "SELECT data FROM plans WHERE id=? AND user=? AND created>?",
        params![id, s.u.id, now() - TTL],
    )?
    .ok_or_else(|| err(409, "这个计划已处理或已过期"))?;
    // A concurrent revocation can withdraw the offer before the approval
    // arrives. Read it before deleting the plan (which cascades to the offer).
    let can_grant = !m["rememberChat"].is_null()
        && found(s.db, "SELECT 1 FROM ai_chat_offers WHERE plan=?", [id])?;
    need(
        s.db.execute(
            "DELETE FROM plans WHERE id=? AND user=?",
            params![id, s.u.id],
        )? == 1,
    )?;
    if m["action"] == "discard" {
        history::change(s, id, "已放弃", 0, &HashSet::new())?;
        return Ok(json!({}));
    }
    let mut d = s.site.decrypt(&blob)?;
    guard::check(s, &mut d, None)?;
    ensure(
        m["shared"] == true || d["audience"] == "private",
        409,
        "请确认目标页面的共享范围",
    )?;
    let remember = m["rememberPage"] == true;
    let chat = m["rememberChat"].s();
    if !m["rememberChat"].is_null() {
        need(s.u.member())?;
        let target = d["chatTarget"].s();
        ensure(
            !remember
                && ident(chat)
                && ident(target)
                && s.can_write(target)
                && s.ai_ok(target)
                && found(
                    s.db,
                    "SELECT 1 FROM plan_chat p JOIN chats c ON c.id=p.chat AND c.user=p.user
                 WHERE p.id=? AND p.user=? AND p.chat=?",
                    params![id, s.u.id, chat],
                )?,
            409,
            "只能在当前对话记住授权",
        )?;
    }
    let mut remembered = J::Null;
    if remember {
        ensure(s.u.member(), 403, "只能确认当前可编辑页的修改")?;
        ensure(guard::rememberable(s, &d)?, 409, "本次修改不能记住授权")?;
        let chat=maybe::<String>(s.db,"SELECT p.chat FROM plan_chat p JOIN chats c ON p.chat=c.id AND p.user=c.user WHERE p.id=? AND p.user=?",params![id,s.u.id])?
            .ok_or_else(||err(409,"只能在当前会话记住授权"))?;
        s.db.execute(
            "INSERT OR REPLACE INTO ai_page_consent VALUES(?,?,?,?,?)",
            params![
                s.u.id,
                chat,
                d["rememberPage"].s(),
                s.cat.epoch,
                d["audience"].s()
            ],
        )?;
        remembered = d["rememberPage"].clone();
    }
    let omitted = choose(s, &mut d, &m["selected"])?;
    let (rev, deadline) = commit(hub, s, id, &d, "ai-approve")?;
    let grant = if !can_grant {
        None
    } else {
        s.db.execute(
            "INSERT OR REPLACE INTO ai_chat_consent(user,chat,revision) VALUES(?,?,?)",
            params![s.u.id, chat, id],
        )?;
        Some(id)
    };
    history::change(s, id, "已执行", deadline, &omitted)?;
    Ok(json!({"rev":rev,"undoUntil":deadline,"rememberPage":remembered,"chatGrant":grant}))
}

fn remove_line(hub: &Hub, s: &Scope, key: &str, m: &J) -> Result<J> {
    const STALE: &str = "新增的这一行已被修改或移除，已保留当前内容";
    let pid = m["page"].s();
    ensure(
        ident(key) && ident(pid) && m["revision"].is_i64() && m["confirmed"] == true,
        422,
        "请核对本次要移除的内容",
    )?;
    guard::writable(s)?;
    need(s.u.member() && s.can_write(pid) && s.ai_ok(pid))?;
    let card = history::card(s, key)?;
    ensure(
        card["status"] == "已执行" && (1..=now()).contains(&card["undoUntil"].n()),
        409,
        "这条记录已变化，请重新打开会话",
    )?;
    let ops = &card["operations"];
    let ids = appended(ops);
    let op = &ops[0];
    let bid = op["block"].s();
    need(
        ops.items().len() == 1
            && ids.items().len() == 1
            && ids[0] == bid
            && m["block"] == bid
            && op["target"] == pid,
    )?;
    let md = op["arguments"]["markdown"].s();
    need(md.chars().count() <= 2000 && md.lines().count() == 1)?;
    let mut expected = markdown::blocks(md)?;
    need(expected.len() == 1 && expected[0]["type"] == "text" && !expected[0]["depth"].yes())?;
    expected[0]["id"] = bid.into();
    ensure(
        s.cat.page_rev(pid) == m["revision"].as_i64(),
        409,
        "页面有新改动，请重新核对这一行",
    )?;
    let mut p = project_page(s, raw(s.db, "pages", pid)?)?;
    need(
        !["trash", "db", "database", "locked"]
            .iter()
            .any(|k| p[*k].yes()),
    )?;
    let list = p["blocks"].list_mut()?;
    let at = list
        .iter()
        .position(|b| b["id"] == bid)
        .ok_or_else(|| err(409, STALE))?;
    ensure(
        list[at] == expected[0] && list.get(at + 1).is_none_or(|b| !b["depth"].yes()),
        409,
        STALE,
    )?;
    review::unreferenced(s, pid, &HashSet::from([bid]))?;
    list.remove(at);
    if list.is_empty() {
        list.push(markdown::block("text", ""))
    }
    let delta = json!({"pages":{pid:p}});
    ensure(
        card["audience"] == review::exposure(s, &delta)?,
        409,
        "共享范围已变化，请在原页面核对",
    )?;
    crate::live::guard(hub, s, &delta)?;
    let msg = json!({"delta":delta,"versions":{"pages":{pid:m["revision"]},"dbs":{}},"label":"移除 AI 追加的一行"});
    let rev = crate::store::save(s, &msg, true)?.rev;
    audit(s.db, &s.u.id, "ai-remove-line", key)?;
    history::change(s, key, "已撤销", 0, &HashSet::new())?;
    Ok(json!({"rev":rev}))
}

pub fn resolve(hub: &Hub, s: &Scope, m: &J) -> Result<J> {
    let id = m["id"].s();
    ensure(ident(id), 422, "请指定提案")?;
    match m["action"].s() {
        "approve" | "discard" => approve(hub, s, id, m),
        "remove-saved-line" => remove_line(hub, s, id, m),
        "undo" => {
            let rev = review::undo(hub, s, id, review::Channel::Agent)?;
            history::change(s, id, "已撤销", 0, &HashSet::new())?;
            Ok(json!({"rev":rev}))
        }
        _ => Err(invalid()),
    }
}
