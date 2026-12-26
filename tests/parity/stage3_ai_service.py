"""Stage 3 Parity Suite: AI Service Boundaries, Per-User Isolation, Page AI Policy & Write Guards."""

from __future__ import annotations

import asyncio
import copy
import json
from collections.abc import Callable
from typing import Any

from websockets.asyncio.client import connect as ws_connect

from .client import TeamClient, make_page, uid


def run_stage3(
    base_url: str,
    ctx: dict[str, Any],
    record: Callable[[str, str, Callable[[], dict[str, Any] | None]], None],
) -> None:
    owner: TeamClient = ctx["owner"]
    member: TeamClient = ctx["member"]

    # S3-01: AI settings & custom skill strict per-user isolation + token/anonymous rejection
    def s3_01():
        # Anonymous client rejected 401
        anon = owner.clone_anonymous()
        try:
            anon.ai("settings", expected=401)
        finally:
            anon.close()

        # API key rejected on /api/ai (must require browser session, never bearer PAT!)
        _, tok_res = owner.team("api-create", expected=200, name="ai-deny-check", write=True)
        tok = tok_res["token"]
        tid = next(k["id"] for k in tok_res["keys"] if k["name"] == "ai-deny-check")
        try:
            owner.ai("settings", expected=(401, 403), bearer=tok)
        finally:
            owner.team("api-delete", expected=200, id=tid)

        # Owner creates private skill -> Member must NOT see it!
        _, s_owner = owner.ai("skill", expected=200, name="Owner Secret Skill", prompt="Summarize privately")
        owner_skills = [s["name"] for s in s_owner.get("skills", [])]
        assert "Owner Secret Skill" in owner_skills

        _, s_mem = member.ai("settings", expected=200)
        mem_skills = [s["name"] for s in s_mem.get("skills", [])]
        assert "Owner Secret Skill" not in mem_skills

        # Clean up skill
        skill_id = next(s["id"] for s in s_owner["skills"] if s["name"] == "Owner Secret Skill")
        owner.ai("delete-skill", expected=200, id=skill_id)
        return {"owner_skill_isolated": True}

    record("S3-01", "AI endpoint auth boundaries & per-user skill/settings isolation", s3_01)

    # S3-02: Page-level ai-policy deny flag + live collaborator block-conflict guard on aiWrite commit!
    def s3_02():
        st = owner.sync()
        p = make_page("AI Guarded Page", text="Sensitive content")
        _, st = owner.commit(st, pages={p["id"]: p}, expected=200)
        pid = p["id"]
        bid = p["blocks"][0]["id"]

        # Initially allowed
        owner.ai("check-ai-write", expected=200, pages=[pid])

        # Owner sets ai-policy deny=True -> sync marks aiBlocked[pid]=True & check-ai-write fails 403
        owner.team("ai-policy", expected=200, page=pid, deny=True)
        st2 = owner.sync()
        assert st2.get("aiBlocked", {}).get(pid) is True
        owner.ai("check-ai-write", expected=403, pages=[pid])

        # Unblock -> check-ai-write succeeds again!
        owner.team("ai-policy", expected=200, page=pid, deny=False)
        st3 = owner.sync()
        assert not st3.get("aiBlocked", {}).get(pid)
        owner.ai("check-ai-write", expected=200, pages=[pid])

        # Live collaborator active-block guard: grant member access, focus member WS cursor on block 0,
        # verify owner's aiWrite=True commit touching block 0 is blocked with 409 BUSY!
        st_m = member.sync()
        owner.team("grant", expected=200, page=pid, target=st_m["user"]["id"], role=4)
        st_o_live = owner.sync()
        mid = st_m["user"]["id"]

        async def _check_live_guard():
            async with ws_connect(
                member.ws_url(),
                origin=member.origin,
                additional_headers={"Cookie": member.cookie_header()},
                proxy=None,
            ) as ws_m:
                await ws_m.send(json.dumps({"user": mid, "page": pid, "block": bid, "start": 0, "end": 4}))
                # Wait briefly for presence frame acknowledgment
                await asyncio.wait_for(ws_m.recv(), timeout=2.0)
                pmut = copy.deepcopy(st_o_live["doc"]["pages"][pid])
                pmut["blocks"][0]["html"] = "AI edit colliding with live cursor"
                owner.commit(st_o_live, pages={pid: pmut}, expected=409, extra={"aiWrite": True})

        asyncio.run(_check_live_guard())

        # Once collaborator disconnects, the same aiWrite commit succeeds!
        pmut2 = copy.deepcopy(st_o_live["doc"]["pages"][pid])
        pmut2["blocks"][0]["html"] = "AI edit after peer left"
        owner.commit(st_o_live, pages={pid: pmut2}, expected=200, extra={"aiWrite": True})
        return {"ai_policy_enforced": True, "live_block_conflict_409": True, "page_id": pid}

    record("S3-02", "Page ai-policy blocking across sync, check-ai-write & aiWrite guard", s3_02)

    # S3-03: Review receipt & proposal contract checks (unknown runId / unauthorized approve)
    def s3_03():
        _, rev_check = owner.ai("review-result", expected=200, runId=uid(12))
        assert rev_check == {"applied": False}
        # Approving a non-existent proposal ID must fail cleanly (404/409/422), never 500!
        code, _ = owner.ai("approve", expected=(400, 403, 404, 409, 422), id=uid(12))
        # Member cannot check-ai-write on Owner's private page
        owner_home = ctx["home_pid"]
        member.ai("check-ai-write", expected=403, pages=[owner_home])
        return {"unknown_approve_status": code, "cross_user_ai_write_blocked": True}

    record("S3-03", "AI review-result idempotency & cross-user proposal/write isolation", s3_03)

    # S3-04: AI Providers (secret redaction + 409 lock), Custom Agents CRUD & strict per-user isolation
    def s3_04():
        owner = ctx["owner"]
        member = ctx["member"]
        st_o = owner.sync()
        page_id = next(iter(st_o["doc"]["pages"]))

        # Owner creates an AI provider -> secret must NEVER leak back in settings response
        raw_secret = "test-" + uid(24)
        _, prov_res = owner.ai(
            "provider",
            expected=200,
            name="Parity Mock Provider",
            base="https://api.example.invalid/v1",
            secret=raw_secret,
            models=["parity-model-v1"],
        )
        assert raw_secret not in json.dumps(prov_res), "API key secret leaked in provider response!"
        prov = next(p for p in prov_res["providers"] if p["name"] == "Parity Mock Provider")
        prov_id = prov["id"]

        # Stale version optimistic lock on provider update -> 409
        owner.ai(
            "provider",
            expected=409,
            id=prov_id,
            version=1,
            name="Stale Update",
            base="https://api.example.invalid/v1",
            models=["parity-model-v1"],
        )

        # Owner creates a manual custom agent scoped to page_id
        _, ag_res = owner.ai(
            "agent-save",
            expected=200,
            name="Parity Research Agent",
            instruction="Summarize selected notes accurately.",
            pages=[page_id],
            dbs=[],
            trigger="manual",
        )
        ag_list = ag_res.get("agents") or owner.ai("agents", expected=200)[1].get("agents", [])
        ag = next(a for a in ag_list if a["name"] == "Parity Research Agent")
        ag_id = ag["id"]

        # Strict per-user isolation: member sees ZERO of owner's providers or private agents, and cannot delete them
        _, m_settings = member.ai("settings", expected=200)
        assert all(p["id"] != prov_id for p in m_settings.get("providers", []))
        _, m_agents = member.ai("agents", expected=200)
        assert all(a["id"] != ag_id for a in m_agents.get("agents", []))
        member.ai("agent-delete", expected=403, id=ag_id)

        # Cleanup by owner
        owner.ai("agent-delete", expected=200, id=ag_id)
        owner.ai("delete-provider", expected=200, id=prov_id)
        _, o_after = owner.ai("settings", expected=200)
        assert all(p["id"] != prov_id for p in o_after.get("providers", []))
        return {"provider_id": prov_id, "agent_id": ag_id, "secret_redacted_and_isolated": True}

    record("S3-04", "AI providers (secret redaction & 409 lock), custom agents & per-user isolation", s3_04)
