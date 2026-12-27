//! Keep the reviewed plan, encrypted conversation turn and native change in
//! the same workspace transaction. A failed commit must publish none of them.
use crate::{common::*, review, scope::Scope};

fn linked(s: &Scope, id: &str) -> Result<Option<(String, J)>> {
    let row: Option<(String, Vec<u8>)> =
        s.db.query_row(
            "SELECT c.id,c.data FROM chats c JOIN plan_chat p ON c.id=p.chat AND p.user=c.user
        WHERE p.id=? AND c.user=?",
            params![id, s.u.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    row.map(|(k, bytes)| Ok((k, s.site.decrypt(&bytes)?)))
        .transpose()
}

pub fn card(s: &Scope, id: &str) -> Result<J> {
    if let Some((_, messages)) = linked(s, id)? {
        for msg in messages.items().iter().rev() {
            if msg["plan"]["id"] == id {
                return Ok(msg["plan"].clone());
            }
        }
    }
    Err(err(409, "这条记录已变化，请重新打开会话"))
}

pub fn change(
    s: &Scope,
    id: &str,
    status: &str,
    until: i64,
    omitted: &HashSet<String>,
) -> Result<()> {
    let state = match status {
        "已放弃" => "discarded",
        "已执行" => "applied",
        "已撤销" => "undone",
        _ => return Err(internal()),
    };
    s.db.execute(
        "UPDATE agent_runs SET status=? WHERE runner=? AND plan=?",
        params![state, s.u.id, id],
    )?;
    if let Some((chat, mut messages)) = linked(s, id)? {
        for item in messages.list_mut()? {
            if item["plan"]["id"] != id {
                continue;
            }
            let plan = &mut item["plan"];
            plan["status"] = status.into();
            plan["undoUntil"] = until.into();
            if !omitted.is_empty() {
                plan["operations"]
                    .list_mut()?
                    .retain(|op| !omitted.contains(op["record"].s()));
                plan["targets"]
                    .list_mut()?
                    .retain(|p| !omitted.contains(p["id"].s()));
            }
            s.db.execute(
                "UPDATE chats SET data=? WHERE id=? AND user=?",
                params![s.site.seal(&messages)?, chat, s.u.id],
            )?;
            break;
        }
    }
    Ok(())
}

pub fn targets(s: &Scope, delta: &J) -> J {
    J::Array(delta["pages"].entries().iter().map(|(k,v)|
        json!({"id":k,"title":v["title"],"new":review::revision(s,"pages",k).is_none()})
    ).collect())
}

fn conversation(s: &Scope, r: &J, body: &mut J, card: &J, d: &J) -> Result<String> {
    let a = &body["attempt"];
    let key = a["chat"].s().to_owned();
    let id = a["id"].s();
    ensure(ident(&key)&&ident(id)&&found(s.db,
        "SELECT 1 FROM ai_attempts WHERE id=? AND user=? AND chat=? AND mode='agent' AND status='running'",
        params![id,s.u.id,key])?,409,"对话已关闭或执行已结束")?;
    let existing = r["chat"].yes();
    let mut turns = if existing {
        need(key == r["chat"].s())?;
        let bytes = maybe::<Vec<u8>>(
            s.db,
            "SELECT data FROM chats WHERE id=? AND user=?",
            params![key, s.u.id],
        )?
        .ok_or_else(denied)?;
        s.site.decrypt(&bytes)?
    } else {
        json!([])
    };
    let q = if r["prompt"].yes() {
        r["prompt"].s()
    } else {
        "AI 编辑"
    };
    let ops = &d["ops"];
    let mut reply = body["reply"].take();
    need(
        reply.is_object()
            && reply["role"] == "assistant"
            && reply["text"].is_string()
            && reply["mode"] == "agent",
    )?;
    let mut saved = card.clone();
    saved["operations"] = ops.clone();
    saved["targets"] = targets(s, &d["message"]["delta"]);
    reply["plan"] = saved;
    let turns_list = turns.list_mut()?;
    turns_list.push(json!({"role":"user","text":q}));
    turns_list.push(reply);
    let sealed = s.site.seal(&turns)?;
    if existing {
        s.db.execute(
            "UPDATE chats SET data=?,edited=? WHERE id=? AND user=?",
            params![sealed, now(), key, s.u.id],
        )?;
    } else {
        ensure(
            s.db.execute(
                "INSERT INTO chats VALUES(?,?,?,0,?,?) ON CONFLICT(id) DO NOTHING",
                params![key, s.u.id, short(q, 52), sealed, now()],
            )? == 1,
            409,
            "此对话已有保存的回复，请从对话历史打开",
        )?;
    }
    s.db.execute(
        "INSERT INTO plan_chat VALUES(?,?,?)",
        params![card["id"].s(), s.u.id, key],
    )?;
    let summary = &body["attempt"]["summary"];
    need(summary.is_object() && dump(summary).len() <= 16384)?;
    s.db.execute(
        "UPDATE ai_attempts SET status='done',summary=? WHERE id=? AND user=?",
        params![dump(summary), body["attempt"]["id"].s(), s.u.id],
    )?;
    Ok(key)
}

pub fn finish(s: &Scope, r: &J, body: &mut J, card: J, d: &J) -> Result<J> {
    let chat = if r["remember"].yes() {
        Some(conversation(s, r, body, &card, d)?)
    } else {
        None
    };
    if r["agent"].yes() {
        let status = if card["automatic"].yes() {
            "applied"
        } else {
            "pending"
        };
        need(s.db.execute("UPDATE agent_runs SET status=?,done=?,chat=?,plan=? WHERE id=? AND agent=? AND runner=? AND status='running'",
            params![status,now(),chat,card["id"].s(),body["agentRun"].s(),r["agent"].s(),s.u.id])?==1)?;
    }
    let mut ack = json!({"card":card});
    if let Some(key) = chat {
        ack["chat"] = key.into()
    }
    Ok(ack)
}
