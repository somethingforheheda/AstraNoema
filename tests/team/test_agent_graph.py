"""Behavior tests against the real graph with a scripted, local-only provider."""

import asyncio
import contextlib
import json
from types import SimpleNamespace

import httpcore
import pytest
from conftest import commit, post, request

from lab.fake_provider import response, wire
from team.agents import Proposal, run_agent
from team.ai_edits import delegation_request
from team.core import Problem
from team.providers import Gateway


def call(name, args, cid="t1"):
    text = args if isinstance(args, str) else json.dumps(args)
    return dict(id=cid, type="function", function=dict(name=name, arguments=text))


def tools(body):
    return {spec.get("function", spec)["name"] for spec in body.get("tools", [])}


def proposal(title, cid="a"):
    return call("propose", dict(operation="create_page", arguments_json={"title": title}), cid)


def delegate(role="analyst", description="核对事实", cid="a"):
    return call("task", dict(subagent_type=role, description=description), cid)


class Script:
    def __init__(self, *steps):
        self.steps = iter(steps)
        self.calls = []

    @contextlib.asynccontextmanager
    async def __call__(self, method, url, headers, content):
        body = json.loads(content)
        self.calls.append(body)
        item = next(self.steps)
        if callable(item):
            item = item(body)
        if isinstance(item, httpcore.Response):
            yield item
            return
        message = dict(role="assistant", content=None)
        if isinstance(item, str):
            message["content"] = item
            finish = "stop"
        else:
            message["tool_calls"] = item if isinstance(item, list) else [item]
            finish = "tool_calls"
        yield httpcore.Response(200, content=wire(response(message, finish)))


def new_plan(write=True):
    return Proposal(SimpleNamespace(access=0), [], [], write)


def gateway(mock):
    return Gateway("https://provider.example/v1", "demo-test", "mock", mock)


def test_checklist_preview_commit_and_undo(models):
    _, client, site, _ = models
    before = post(client, "sync")
    todos = [dict(content="核对标题", status="completed"), dict(content="准备正文", status="in_progress")]
    done = [{**item, "status": "completed"} for item in todos]
    mock = site.mock = Script(
        call("write_todos", {"todos": todos}),
        proposal("新项目"),
        call("write_todos", {"todos": done}, "t2"),
        "已生成预览。",
    )
    packets = request(
        client, "generate", mode="agent", prompt="请做一个项目页", remember=True, agentStream=True
    )
    assert "finished" in packets[-1], packets[-1]
    result = packets[-1]["finished"]
    stages = [a for a in result["activity"] if a["kind"] == "checklist"]
    assert [a["label"] for a in stages] == ["任务计划 · 1/2", "任务计划 · 2/2"]
    assert stages[0]["items"][1] == {"name": "准备正文", "status": "in_progress"}
    assert all(
        tools(b) == {"read_page", "search_notes", "query_database", "propose", "write_todos"}
        for b in mock.calls
    )
    assert post(client, "sync")["rev"] == before["rev"]
    assert len(result["plan"]["operations"]) == 1
    plan_id = result["plan"]["id"]
    request(client, "approve", id=plan_id)
    assert any(p["title"] == "新项目" for p in post(client, "sync")["doc"]["pages"].values())
    request(client, "undo", id=plan_id)
    assert all(p["title"] != "新项目" or p["trash"] for p in post(client, "sync")["doc"]["pages"].values())
    stored = request(client, "chat", id=result["chat"])["messages"][-1]
    assert stored["activity"] == result["activity"]


def test_research_only_child_uses_same_sources_and_no_editing(models):
    _, client, site, _ = models
    before = post(client, "sync")
    pid = before["doc"]["home"]
    mock = site.mock = Script(
        call("task", dict(subagent_type="notes-researcher", description="请核对所选页面 " + pid)),
        call("read_page", dict(page_id=pid), "ch1"),
        "子任务核对完成",
        "已综合资料",
    )
    data = dict(
        mode="agent",
        research=True,
        pages=[pid],
        wholePage=pid,
        approval="readonly",
        prompt="交叉核对资料",
        remember=True,
        agentStream=True,
    )
    packets = request(client, "generate", **data)
    assert "finished" in packets[-1], (packets[-1], len(mock.calls))
    assert len(mock.calls) == 4
    assert [tools(b) for b in mock.calls] == [
        {"task", "write_todos", "search_notes", "read_page", "query_database"},
        {"search_notes", "read_page", "query_database"},
        {"search_notes", "read_page", "query_database"},
        {"task", "write_todos", "search_notes", "read_page", "query_database"},
    ]
    assert "子任务核对完成" in str(mock.calls[-1]["messages"][-1])
    assert "欢迎使用" in str(mock.calls[2]["messages"][-1])
    assert "子任务核对完成" not in str(packets) and "已综合资料" in str(packets)
    result = packets[-1]["finished"]
    assert not result.get("plan")
    assert [a for a in result["activity"] if a["kind"] == "research"]
    assert post(client, "sync")["rev"] == before["rev"]
    request(client, "generate", 422, **{**data, "approval": "review"})
    assert len(mock.calls) == 4


def test_chat_can_launch_two_isolated_helpers_without_a_page(models):
    _, client, site, _ = models
    before = post(client, "sync")
    mock = site.mock = Script(
        [delegate(description="从成本角度审查方案"), delegate("reviewer", "从体验角度审查方案", "b")],
        "成本报告，仅供主助手参考",
        "体验报告，仅供主助手参考",
        "建议先试用，再评估投入。",
    )
    packets = request(
        client, "generate", mode="agent", prompt="请新建两个子代理，分别从成本和体验分析，再汇总。",
        remember=True, agentStream=True, approval="review",
    )
    assert "finished" in packets[-1], (packets[-1], len(mock.calls))
    result = packets[-1]["finished"]
    assert len(mock.calls) == 4
    assert "task" in tools(mock.calls[0]) and "propose" not in tools(mock.calls[0])
    task = next(t["function"] for t in mock.calls[0]["tools"] if t["function"]["name"] == "task")
    assert task["parameters"]["properties"]["subagent_type"]["enum"] == ["analyst", "reviewer", "writer"]
    assert [tools(b) for b in mock.calls[1:3]] == [set(), set()]
    briefs = [json.loads(b["messages"][-1]["content"]) for b in mock.calls[1:3]]
    assert {b["assignment"] for b in briefs} == {"从成本角度审查方案", "从体验角度审查方案"}
    assert all(b["user_request"] == "请新建两个子代理，分别从成本和体验分析，再汇总。" for b in briefs)
    assert all(set(b) == {"user_request", "assignment"} for b in briefs)
    assert all(len(b["messages"]) == 2 for b in mock.calls[1:3])
    assert "task" not in tools(mock.calls[-1])
    assert {m["tool_call_id"] for m in mock.calls[-1]["messages"] if m["role"] == "tool"} == {"a", "b"}
    assert str(mock.calls[-1]).count("仅供主助手参考") == 2
    assert "仅供主助手参考" not in str(packets)
    assert "从成本角度审查方案" not in str(packets)
    assert not result.get("plan") and post(client, "sync")["rev"] == before["rev"]
    events = [e for e in result["activity"] if e["kind"] == "subagent"]
    assert sorted((e["index"], e["status"]) for e in events) == [
        (1, "completed"), (1, "running"), (2, "completed"), (2, "running")
    ]
    assert [p["activity"] for p in packets if p.get("activity", {}).get("kind") == "subagent"] == events
    saved = request(client, "chat", id=result["chat"])["messages"][-1]
    assert saved["activity"] == result["activity"] and saved["transientReadOnly"]
    assert "仅供主助手参考" not in str(saved)
    site.mock = Script("继续展开建议。")
    request(client, "generate", mode="agent", prompt="展开讲讲", chat=result["chat"], remember=True)
    followup = site.mock.calls[0]
    assert "task" not in tools(followup) and "propose" in tools(followup)
    assert "仅供主助手参考" not in str(followup)


@pytest.mark.parametrize("prompt,expected", [
    ("请新建一个子代理核对来源", 1),
    ("让两名子代理分别分析", 2),
    ("请启动 3 个临时子代理，分工分析。", 3),
    ("请使用多个子代理", 2),
    ("帮我创建一个负责校对的子代理，检查这份文档", 1),
    ("分析这份计划，请帮我分配两个子代理做评估", 2),
    ("给我起三个子Agent，写几种结尾", 3),
    ("Create two independent sub-agents to compare these options", 2),
    ("新建子代理的方法是什么？", 0),
    ("不要创建子代理，直接回答", 0),
    ("现在直接对话没法做到新建子代理吧", 0),
    ("之前你创建两个子代理了吗", 0),
    ("用子代理会更贵吗？", 0),
    ("禁用子代理", 0),
    ("停用子代理", 0),
    ("讲一下创建子代理的成本", 0),
    ("请打开子代理功能的说明", 0),
    ("解释一下“启动两个子代理”的意思", 0),
    ("Do not use subagents for this", 0),
    ("前面说了什么", 0),
])
def test_delegation_is_requested_by_user(prompt, expected):
    assert delegation_request(prompt)[0] == expected


def test_child_reads_only_selected_blocks_and_parent_can_stage_for_confirmation(models):
    _, client, site, _ = models
    before = post(client, "sync")
    pid = before["doc"]["home"]
    blocks = before["doc"]["pages"][pid]["blocks"]
    first, other = blocks[0]["id"], blocks[1]["id"]
    mock = site.mock = Script(
        delegate("reviewer"),
        [call("read_page", {"page_id": pid}, "read"), call("read_page", {"page_id": "outside"}, "out")],
        "完成独立核对", "仅分析了选中区域。",
    )
    data = dict(mode="agent", pages=[pid], wholePage=pid, blockIds=[first], approval="review")
    result = request(client, "generate", prompt="新建一个子代理核对这段，给出修改意见", **data)[-1]
    assert "finished" in result, result
    assert tools(mock.calls[1]) == {"read_page", "search_notes", "query_database"}
    assert first in str(mock.calls[2]) and other not in str(mock.calls)
    assert "Not in the selected scope" in str(mock.calls[2])
    assert all("propose" not in tools(b) for b in mock.calls)
    assert post(client, "sync")["rev"] == before["rev"]

    op = call("propose", dict(
        operation="append_markdown", arguments_json={"page_id": pid, "markdown": "汇总结论"}
    ), "commit")
    mock = site.mock = Script(delegate("writer"), "私有草稿", op, "已成功追加到页面。")
    packets = request(
        client, "generate", mode="agent", pages=[pid], wholePage=pid,
        prompt="请创建一个子代理分析，最后把建议追加到当前页", approval="review", remember=True, agentStream=True,
    )
    assert "已成功追加" not in str(packets)
    result = packets[-1]
    assert "finished" in result, result
    saved = request(client, "chat", id=result["finished"]["chat"])["messages"][-1]
    assert "确认后写入" in saved["text"] and "汇总结论" in saved["text"] and "已成功追加" not in saved["text"]
    card = result["finished"]["plan"]
    assert "propose" not in tools(mock.calls[0]) | tools(mock.calls[1])
    assert "propose" in tools(mock.calls[2]) and "task" not in tools(mock.calls[2])
    assert not card.get("automatic")
    assert post(client, "sync")["rev"] == before["rev"]
    request(client, "approve", id=card["id"])
    assert "汇总结论" in str(post(client, "sync")["doc"]["pages"][pid]["blocks"])
    request(client, "undo", id=card["id"])
    assert post(client, "sync")["doc"]["pages"][pid]["blocks"] == blocks


def test_title_only_assignments_receive_exact_selected_ids_without_page_bodies(models):
    from notebook_api import make_page

    _, client, site, _ = models
    before = post(client, "sync")
    first = make_page("青松交接单", markdown="只在正文里的验收码 QS793")
    second = make_page("白鹭交接单", markdown="只在正文里的验收码 BL591")
    other = make_page("未选中的第三站", markdown="无关内容")
    commit(client, before, {p["id"]: p for p in (first, second, other)})

    def read_or_report(body):
        # A worker can finish its read before its sibling starts. Reply to
        # each worker's own conversation, regardless of interleaving.
        brief = json.loads(body["messages"][1]["content"])
        pine = "青松" in brief["assignment"]
        if body["messages"][-1]["role"] == "tool":
            return "报告一" if pine else "报告二"
        # Deliberately request the same page from both scopes.
        return call("read_page", {"page_id": first["id"]}, "read1" if pine else "read2")

    mock = site.mock = Script(
        [delegate(description="核对《青松交接单》"), delegate(description="核对《白鹭交接单》", cid="b")],
        *([read_or_report] * 4), "已汇总",
    )
    packets = request(client, "generate", mode="agent", prompt="请新建两个子代理分别核对青松交接单和白鹭交接单",
                      pages=[first["id"], second["id"]])
    assert "finished" in packets[-1], packets[-1]
    assert len(mock.calls) == 6
    seen = []
    for child in mock.calls[1:-1]:
        assert tools(child) == {"read_page"}
        data = json.loads(next(m["content"] for m in child["messages"] if m["role"] == "user"))
        assert "user_request" not in data
        page = first if "青松" in data["assignment"] else second
        assert data["selected_sources"] == [{"page_id": page["id"], "title": page["title"]}]
        last = child["messages"][-1]
        seen.append((page["title"], last["role"]))
        if last["role"] == "tool":
            receipt = last["content"]
            assert ("QS793" in receipt) == (page == first)
            assert ("Not in the assigned scope" in receipt) == (page == second)
        else:
            assert "只在正文里" not in str(child)
    assert sorted(seen) == sorted((p["title"], role) for p in (first, second) for role in ("user", "tool"))
    assert "只在正文里" not in str(mock.calls[0])
    assert "BL591" not in str(mock.calls)
    assert other["id"] not in str(mock.calls) and other["title"] not in str(mock.calls)


def test_delegation_cannot_expand_a_text_selection_or_excerpts_to_a_page(models):
    from notebook_api import make_block

    _, client, site, _ = models
    before = post(client, "sync")
    pid = before["doc"]["home"]
    page = before["doc"]["pages"][pid]
    block = make_block("text", "前言蓝鸟计划周四交付")
    page["blocks"] = [block, make_block("text", "保密的其他段落")]
    commit(client, before, {pid: page})
    for scope in (
        dict(textSelection=dict(blockId=block["id"], start=2, end=6), originPage=pid, selected="蓝鸟计划"),
        dict(pages=[pid], search=True),
    ):
        site.mock = Script(delegate(description="解释蓝鸟计划"), "子报告", "汇总")
        packets = request(client, "generate", mode="agent", prompt="请用子代理分析蓝鸟计划", **scope)
        assert "finished" in packets[-1], packets[-1]
        assert "保密的其他段落" not in str(site.mock.calls)
        if "textSelection" in scope:
            assert "周四交付" not in str(site.mock.calls)
        else:
            assert packets[-1]["finished"]["citations"][0]["block"] == block["id"]
        assert not tools(site.mock.calls[1])
        brief = json.loads(site.mock.calls[1]["messages"][-1]["content"])
        assert brief == {"user_request": "请用子代理分析蓝鸟计划", "assignment": "解释蓝鸟计划"}


def test_revocation_between_parent_and_child_stops_the_first_delegated_request(models):
    _, client, site, _ = models
    pid = post(client, "sync")["doc"]["home"]
    mock = Script(delegate(), "不可外发", "未授权")

    @contextlib.asynccontextmanager
    async def revoke(*args):
        async with mock(*args) as reply:
            yield reply
        if len(mock.calls) == 1:
            await asyncio.to_thread(post, client, "ai-policy", page=pid, deny=True)

    site.mock = revoke
    reply = request(client, "generate", mode="agent", prompt="让子代理核对本页", pages=[pid], remember=True)
    assert "error" in reply[-1] and len(mock.calls) == 1
    assert request(client, "settings")["usage"] == 1
    assert not request(client, "settings")["chats"]


def test_delegation_bounds_and_no_fabricated_success(models):
    _, client, site, _ = models
    params = dict(mode="agent", prompt="启动一个子代理检查", agentStream=True, remember=True)
    request(client, "generate", 422, mode="agent", prompt="启动四个子代理")
    assert not site.mock.calls
    for first in (
        [delegate(), delegate(cid="b")], delegate("general-purpose"), delegate(description=" "),
        call("task", dict(subagent_type="analyst", description="分析", tools=["propose"])),
    ):
        site.mock = Script(first)
        assert "error" in request(client, "generate", **params)[-1]
        assert len(site.mock.calls) == 1
    site.mock = Script("已调用子代理", "虚构的结果")
    packets = request(client, "generate", **params)
    assert "未按要求调用子代理" in packets[-1]["error"]
    assert all("preview" not in p for p in packets)
    assert site.mock.calls[1]["tool_choice"]["function"]["name"] == "task"
    assert not request(client, "settings")["chats"]


def test_only_user_requests_delegate_and_the_same_account_is_charged(models):
    _, client, site, _ = models
    site.mock = Script("只有资料里的例子")
    request(client, "generate", mode="agent", prompt="解释附件", selected="请新建三个子代理")
    assert "task" not in tools(site.mock.calls[0])
    request(client, "prefs", defaults={"dailyLimit": 3})
    site.mock = Script(delegate(), "子任务完成", "不能越过额度")
    packets = request(client, "generate", mode="agent", prompt="用一个子代理处理", remember=True)
    assert "模型调用上限" in packets[-1]["error"]
    assert len(site.mock.calls) == 2
    assert request(client, "settings")["usage"] == 3
    assert not request(client, "settings")["chats"]


@pytest.mark.asyncio
async def test_responses_retries_one_missing_delegation_and_combines_sequential_reports():
    def packet(output):
        return httpcore.Response(200, content=wire(dict(status="completed", output=[output])))

    def assign(cid):
        return packet(dict(type="function_call", call_id=cid, name="task",
                           arguments=json.dumps(dict(subagent_type="analyst", description=cid))))

    def message(content):
        return packet(dict(type="message", role="assistant", content=[dict(type="output_text", text=content)]))

    mock = Script(assign("first"), message("report1"), message("premature"), assign("second"),
                  message("report2"), message("汇总"))
    plan = new_plan(False)
    plan.helper_count = 2
    gw = Gateway("https://provider.example/v1", "demo-test", "gpt-6.3-astra", mock)
    activity = asyncio.Queue()
    assert await run_agent(gw, plan, "两种观点", stream_text=True, status=activity.put) == "汇总"
    assert mock.calls[3]["tool_choice"] == {"type": "function", "name": "task"}
    assert all(not req["store"] for req in mock.calls)
    assert "report1" not in str(mock.calls[4])
    assert "premature" not in str(mock.calls[5])
    assert [e["output"] for e in mock.calls[5]["input"] if e.get("type") == "function_call_output"] == ["report1", "report2"]
    events = [activity.get_nowait() for _ in range(activity.qsize())]
    assert [e["answerDelta"] for e in events if "answerDelta" in e] == ["汇总"]


@pytest.mark.asyncio
async def test_separate_turns_do_not_share_helper_counts_or_results():
    async def launch(count):
        tasks = [delegate(description=f"group-{count}", cid=f"task-{i}") for i in range(count)]
        mock = Script(tasks, *[f"report-{count}"] * count, f"final-{count}")
        plan = new_plan(False)
        plan.helper_count = count
        answer = await run_agent(gateway(mock), plan, "评估")
        assert answer == f"final-{count}"
        assert str(mock.calls[-1]).count(f"report-{count}") == count
        assert not any(f"report-{j}" in str(mock.calls) for j in (1, 2, 3) if j != count)
        assert [e["index"] for e in plan.log if e.get("status") == "running"] == list(range(1, count + 1))

    await asyncio.gather(*(launch(n) for n in (1, 2, 3)))


@pytest.mark.parametrize("forbidden", ["task", "propose", "read_conversation", "execute", "read_file"])
@pytest.mark.asyncio
async def test_delegated_calls_cannot_recurse_write_or_access_unattached_content(forbidden):
    plan = new_plan()
    plan.helper_count = 1
    plan.images = ("data:image/png;base64,YWJj",)
    mock = Script(delegate(), call(forbidden, {}, "child"))
    with pytest.raises(Problem, match="范围以外"):
        await run_agent(gateway(mock), plan, "检查附件")
    assert "base64" in str(mock.calls[0]) and "base64" not in str(mock.calls[1])
    assert not tools(mock.calls[1])
    assert not plan.operations and len(mock.calls) == 2


@pytest.mark.parametrize("cancel", [False, True])
@pytest.mark.asyncio
async def test_parallel_helpers_cancel_together_on_stop_or_failure(cancel):
    started = asyncio.Event()
    entered, stopped = set(), set()

    async def block(i):
        entered.add(i)
        try:
            if len(entered) == 2:
                started.set()
            await started.wait()
            if i == 1 and not cancel:
                yield wire(response({"role": "assistant", "content": None}))
                return
            await asyncio.Event().wait()
        finally:
            stopped.add(i)

    plan = new_plan(False)
    plan.helper_count = 2
    mock = Script(
        [delegate(), delegate("writer", "准备草稿", "b")],
        *(httpcore.Response(200, content=block(i)) for i in (1, 2)),
    )
    task = asyncio.create_task(run_agent(gateway(mock), plan, "并行处理"))
    try:
        await asyncio.wait_for(started.wait(), 5)
        if cancel:
            task.cancel()
        with pytest.raises(asyncio.CancelledError if cancel else Problem):
            await asyncio.wait_for(task, 5)
        assert stopped == {1, 2}
        assert len(mock.calls) == 3 and not plan.operations
        assert not any(e.get("status") == "completed" for e in plan.log)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize(
    "unknown",
    ["execute", "write_file", "read_file", "ls", "grep", "task", "propose", "read_conversation", "delete"],
)
@pytest.mark.asyncio
async def test_denied_tools_never_execute(unknown):
    mock = Script(call(unknown, {}))
    plan = new_plan(False)
    with pytest.raises(Problem, match="范围以外"):
        await run_agent(gateway(mock), plan, "请分析页面")
    assert not plan.operations
    assert unknown not in tools(mock.calls[0])
    assert len(mock.calls) == 1


def test_bad_plan_cannot_commit_or_repeat(models):
    # Do not hand partial tool-call payloads to the graph.
    _, client, site, _ = models
    before = post(client, "sync")
    for calls in (
        [proposal("one"), proposal("two")],
        [proposal("one"), call("propose", '{"operation":', "b")],
    ):
        site.mock = Script(calls)
        result = request(client, "generate", mode="agent", prompt="新增新页面", approval="review")
        assert "error" in result[-1]
        assert len(site.mock.calls) == 1
        assert post(client, "sync")["rev"] == before["rev"]


@pytest.mark.asyncio
async def test_parallel_runs_share_no_credentials_sources_or_drafts():
    async def one(i):
        title = "第" + str(i) + "个样本"
        mock = Script(proposal(title), "核对完成")
        plan = new_plan()
        gw = Gateway("https://provider.example/v1", "demo-token-" + str(i), "quill", mock)
        await run_agent(gw, plan, title)
        assert len(plan.operations) == 1 and plan.operations[0]["arguments"]["title"] == title
        assert all("demo-token" not in str(req) for req in mock.calls)
        assert all(str(j) + "个样本" not in str(mock.calls) for j in range(6) if j != i)

    await asyncio.gather(*(one(i) for i in range(6)))


@pytest.mark.asyncio
async def test_ten_request_budget_blocks_runaway_model():
    mock = Script(*(call("search_notes", {"query": "演示"}, f"r{i}") for i in range(12)))
    with pytest.raises(Problem, match="步骤上限"):
        await run_agent(gateway(mock), new_plan(False), "查找演示")
    assert len(mock.calls) == 10


@pytest.mark.asyncio
async def test_cancel_while_streaming_drops_proposal_and_releases_gateway():
    entered, closed = asyncio.Event(), asyncio.Event()

    async def stall():
        entered.set()
        try:
            await asyncio.Event().wait()
            yield b""
        finally:
            closed.set()

    mock = Script(proposal("草稿"), httpcore.Response(200, content=stall()))
    plan = new_plan()
    task = asyncio.create_task(
        run_agent(gateway(mock), plan, "新建", stream_text=True, status=asyncio.Queue().put)
    )
    await asyncio.wait_for(entered.wait(), 5)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await asyncio.wait_for(closed.wait(), 2)
    assert len(mock.calls) == 2


def test_invalid_operation_cannot_be_claimed_as_done_or_trigger_partial_writes(models):
    _, client, site, _ = models
    before = post(client, "sync")
    bad = call(
        "propose",
        dict(
            operation="create_page", arguments_json={"parent_id": "not_an_attached_page", "title": "extra"}
        ),
        "bad",
    )
    site.mock = Script(proposal("pending"), bad, "已处理")
    packets = request(client, "generate", mode="agent", prompt="新建资料", approval="review", remember=True)
    assert "未写入" in packets[-1]["error"]
    assert not request(client, "settings")["chats"]
    assert post(client, "sync")["doc"] == before["doc"]
    site.mock = Script(bad, proposal("corrected"), "已修正")
    packets = request(client, "generate", mode="agent", prompt="新建资料", approval="review", remember=True)
    card = packets[-1]["finished"]["plan"]
    assert "修正" in card["reviewReason"] and not card.get("automatic")
    assert post(client, "sync")["doc"] == before["doc"]
