"""Detect explicit notebook edits, bound per-chat consent."""

from __future__ import annotations

import re

from .ai_review import before_append, plain_addition
from .core import Problem, need


# Recognize a request on the latest user message only. A quoted example,
# attachment or older turn cannot opt the user into extra model calls.
DELEGATE = re.compile(
    r"(?:创建|新建|启动|开启|启用|开|安排|派出|分派|分配|委派|召集|调用|使用|用|让|找|叫|派|请|建|拉起|起)"
    r"\s*(?:出|一下|上)?\s*(?P<zh>[0-9一二两三四五六七八九十几多]+)?\s*(?:个|名|位)?\s*"
    r"(?:(?:临时|独立|只读|不同|并行|专门|AI)的?\s*){0,3}"
    r"(?:(?:负责|擅长|用于)[^，。！？,.\n]{1,16}的)?(?:子代理|子智能体|(?:子\s*|sub[ -]?)agents?(?![a-z]))"
    r"|\b(?:spawn|create|start|launch|use|ask|have|delegate to|spin up)\s+"
    r"(?:(?P<en>[0-9]+|a|an|one|two|three|four|five|several|multiple)\s+)?"
    r"(?:(?:new|temporary|independent|parallel|read-only)\s+){0,3}sub[ -]?agents?\b",
    re.IGNORECASE,
)


def delegation_request(query):
    """Return the requested number of temporary workers and the remaining edit request."""
    if not re.search(r"子代理|子智能体|agent", query, re.I):
        return 0, query
    task = re.sub(r'「[^」]*」|“[^”]*”|"[^"]*"|`[^`]*`', " ", query)
    task = " ".join(task.replace("\n", "，").split())
    match = DELEGATE.search(task)
    if not match:
        return 0, query
    # Only imperative clauses opt in. In particular, 用 in 禁用/停用 and
    # mentions in questions about the feature must not start a paid run.
    lead = re.split(r"[\n，。！？；：,;:!?]", task[:match.start()])[-1].strip()
    if not re.fullmatch(
        r"(?:请|麻烦|你|帮我|帮忙|替我|给我|我想|我希望|让|现在|这次|本次|先|再|并|同时|直接|试着|尝试|去|来|"
        r"可以|能|为我|那就|就|please|can you|could you|i want you to|also|then| ){0,10}",
        lead, re.I,
    ) or re.match(
        r"\s*(?:吗|么|的|[?？]|了(?:吗|没)|功能|有什么|有哪些|是否|是怎么|会不会|会更|怎么|为什么|好处)",
        task[match.end():],
    ):
        return 0, query
    raw = (match["zh"] or match["en"] or "").lower()
    if not raw:
        count = 2 if re.search(r"分工|分别|并行|sub[ -]?agents\b", task, re.I) else 1
    elif raw in ("1", "一", "one", "a", "an"):
        count = 1
    elif raw in ("2", "二", "两", "几", "多", "two", "multiple", "several"):
        count = 2
    elif raw in ("3", "三", "three"):
        count = 3
    else:
        raise Problem("每轮可以创建 1 至 3 个临时子代理，请调整数量", 422)
    # Creating a worker is not a request to create a notebook page.
    return count, DELEGATE.sub(" ", task).strip()


def unreferenced(db, pid, inserted_ids):
    anchors = db.execute(
        "SELECT bid FROM discussion WHERE pid=? UNION ALL SELECT bid FROM anchors WHERE pid=?", (pid, pid)
    )
    need(not any(r[0] in inserted_ids for r in anchors), "区块已有评论，已保留原内容", 409)


# Only the latest request may cause a write. A retry is restricted to a failed
# edit of the SAME attached page; a successful or pending plan is never replayed.
RETRY = re.compile(
    r"^(?:那你?|请|你|麻烦你|好的?)?[，, ]*(?:再试(?:试|一次)?|重试|继续(?:执行)?|直接(?:执行|操作|加|写|改|上手改|动手改?)|按刚才的(?:方案|排版)?(?:改|做)|照刚才的做|按你说的(?:来|做)|就这么做|try again|go ahead|do it)(?:啊|吧|呢|呀|嘛|了)?[。！!？? ]*$",
    re.IGNORECASE,
)
DISCUSS = re.compile(
    r"(?:不要|不用|无需|别|禁止|请勿|暂不|先不|不想|不必|不需要|不许|从未|没有让你).{0,15}(?:加|写|改|添|删|执行|保存|操作|放|编辑)|(?:只|仅)(?:想|要|需|用)?(?:回答|解释|讨论|分析|建议|预览|看|总结)|(?:怎么|如何|为啥|为什么|教我|告诉我|如果|是否|能否|能不能|可以吗|请问|假如|刚才已经|刚刚已经|你已经|上次|我已经|我已|分析一下|你觉得|有什么建议|能给我建议)|[?？]|\b(?:don't|do not|how|can you explain|without editing|suggestions?|why|explain)\b",
    re.IGNORECASE,
)
OBJECT = r"(?:上|点|些|句|行|段|文字|内容|文本|字|[“「『\"]|[一二两三四五六七八九十0-9几]+(?:个|句|行|段|条|点|些|字|下))"
APPEND = re.compile(
    r"(?:页尾|末尾|结尾|最后(?:面|边)?|最下方|底部|后面|下方|在(?:当前|本|此|这(?:个)?)页(?:面)?(?:里|上)?).{0,18}(?:添|加|补|写|放|插入)"
    r"|(?:追加|新增|添加|补充|放到|写到|放在|写入|加到|加在).{0,25}(?:页尾|最后|末尾|结尾|底部|页面后面)"
    r"|(?:^|再|请|帮我|替我|给我|直接|随便|随意|你|要)(?:追加|添加|加|补|添|新增)"
    + OBJECT
    + r"|(?:我(?:让|叫|要)你|你直接)(?:来|给我)?加(?:啊|吧|呀|上|$)"
    r"|\b(?:append|add|insert)\b.{0,32}\b(?:line|paragraph|sentence|at the end|to the end)\b",
    re.IGNORECASE,
)
EDIT = re.compile(
    r"(?:帮我|给我|请你?|直接|替我|^|把|将).{0,30}(?:改成|改为|改写|改一下|改下|改一改|改改|上手改|动手改|修改|改掉|更正|编辑|润色|更新|替换|重新排版|美化|写入|插入|追加|加上|添加|创建|新建|新增|移到|重写|(?:做|画|绘制|制作|生成|整理成).{0,10}(?:图表|条形图|柱状图|柱形图|折线图|环形图|饼图|数据库))|\b(?:edit|update|replace|rewrite|create|reformat|plot|chart)\b",
    re.IGNORECASE,
)
OTHER = re.compile(
    r"新建|创建|数据库|图表|条形图|柱状图|柱形图|折线图|环形图|饼图|标签|新页|标题|开头|顶部|第一行|首行|前面|替换|删除|移除|改为|改成|修改|表格|属性|记录|分栏|排版|美化|子页|链接|翻译|加密|加班|加油|加速|参加|附件|\b(?:table|database|chart|create|title|beginning|above|replace|delete)\b",
    re.IGNORECASE,
)


# Wording only narrows the permissible tools or retries a missing proposal.
# Every conversational turn reaches the same agent, including unclassified requests.
STYLE = re.compile(
    r"美化|[重再]新?排版|排版|分栏|重排|布局|配色|版式|视觉|设计.{0,5}(?:页面|这页|本页)|"
    r"美观|规整|好看|漂亮|精致|整齐|整洁|清爽|排得|排的|"
    r"\b(?:style|redesign|reformat|restyle|layout|beautiful|tidy|neater|polished|look better)\b",
    re.IGNORECASE,
)
STYLE_REQUEST = re.compile(
    r"帮我|替我|给我|麻烦|请|把|将|让|弄|做|变|改|调|整理|动手|上手|安排|美化|排版|分栏|重排|优化|直接|来点|一点|点儿|一下|些吧|重做|"
    r"\b(?:make|tidy|polish|restyle|format|redesign|reformat|improve)\b",
    re.IGNORECASE,
)
STYLE_ADVICE = re.compile(
    r"(?:不要|不用|禁止|别|无需|先不|不想|暂不).{0,6}(?:动手|操作|执行|排版|美化|动页面|改(?:页面|这页|布局|排版|动|$))|"
    r"只(?:想|是|要|需)?(?:看|讨论|说|问|分析|解释|建议)|只读|怎么|如何|建议|讲解|教我|告诉我|你觉得|为什么|假设|如果|评价|评估|"
    r"\b(?:why|how|advice|suggest|explain|do not|don't)\b",
    re.IGNORECASE,
)
MIXED = re.compile(
    r"(?:改写|重写|替换|修改|优化|删除|精简|填充|补充|润色).{0,5}(?:文字|正文|文案|内容|标题)|"
    r"添加|追加|插入|新建|加一(?:句|行|段|条)|\b(?:add|delete|write|rewrite|insert|append)\b",
    re.IGNORECASE,
)


# A full-body replacement needs an explicit target in this turn. Attachments,
# page content and previous replies never grant the operation.
PAGE_BODY = r"(?:整(?:个|张)?|这(?:个|一|整)?|当前|本|此|全|左[侧边]的?)页(?:面)?|(?:整篇|整个|这篇|当前)(?:文档|笔记)|本页正文"


def rewrite_request(query, title):
    task = re.sub(
        r'“[^”]{1,2000}”|「[^」]{1,2000}」|"[^"\n]{1,2000}"|\x60[^\x60]{1,2000}\x60', "“文本”", query.strip()
    )
    if (
        DISCUSS.search(task)
        or STYLE.search(task)
        or re.search(
            r"风格|样式|字体|颜色|图标|标题|改名|数据库|子页面?|保持原文|保留原文|只读|不动|不要|别改|无需|仅看|暂不|先不|"
            r"之前|刚才|刚刚|上次|一直让|示例指令|解释|举例|不想|禁止|只(?:需|要)?(?:看|聊|说)|"
            r"\b(?:style|layout|rename|database|title|preview only|do not|don't)\b",
            task,
            re.IGNORECASE,
        )
    ):
        return ""
    target = PAGE_BODY
    if title and 2 <= len(title) <= 120:
        target += r"|[《「]?" + re.escape(title) + r"[》」]?"
    page = rf"(?:{target})(?:的?(?:全部内容|所有内容|内容|正文))?"
    partial = r"(?:的|中|里|上|下|内)?(?:第|首|末|某|最后|这|那|前|后|选中|开头|结尾|一段|一行|一个|部分)"
    if not re.search(
        rf"{page}\s*(?:整个|全部|全|都|重新|彻底)?\s*(?:改成|改为|改写成|重写为|改造成|换成|替换成|替换为|变成|重写|改写|重做)"
        rf"|(?:重写|改写|重做|重新写)\s*{page}(?!面|{partial})"
        r"|\b(?:rewrite|replace|turn|convert|transform)\s+(?:(?:the|this|current|whole|entire)\s+)+(?:page|note|document)\b",
        task,
        re.IGNORECASE,
    ):
        return ""
    if re.search(
        r"清单|待办|勾选|(?:bug|缺陷|问题)\s*列表|\b(?:checklist|to-do list|bug list)\b", task, re.IGNORECASE
    ):
        return "checklist"
    return "body"


def edit_kind(query):
    # Quoted copy can contain questions. A question outside it still isn't a grant.
    task = re.sub(r'“[^”]{1,2000}”|「[^」]{1,2000}」|"[^"\n]{1,2000}"', "“文本”", query.strip())
    if "代理" in task or "智能体" in task or "agent" in task.lower():
        task = DELEGATE.sub(" ", " ".join(task.split()))
    if STYLE.search(task):
        if STYLE_ADVICE.search(task):
            return ""
        if STYLE_REQUEST.search(task) and not MIXED.search(task):
            return "layout"
    if not task or DISCUSS.search(task):
        return ""
    if re.search(
        r"(?:第一行|首行|最开头|页面顶部)(?:前面?|之前|上面)?(?:随便|随意|帮我|再)?(?:添加|插入|加|新增)",
        task,
    ) and not re.search(r"后面|下方|下面|另外|同时|并且", task):
        return "prepend"
    if not OTHER.search(task) and APPEND.search(task):
        return "append"
    if EDIT.search(task):
        return "edit"
    return ""


def wants_writeback(task):
    """A draft or editing advice is distinct from an explicit notebook change."""
    if DISCUSS.search(task) or re.search(r"不要|不用|禁止|无需|别写|不写|只读|只给", task):
        return False
    return bool(re.search(
        r"写回|写入|追加到|写到|插入到|放到|保存到|(?:创建|新建|修改|更新|改写|替换|重写)"
        r".{0,12}(?:页|笔记|文档|数据库|区块)|\b(?:append|write back|save (?:to|as))\b",
        task, re.I,
    ))


def request_kind(query, prior, thread, pid):
    if not RETRY.fullmatch(query.strip()):
        return edit_kind(query)
    for i in range(len(prior) // 2, max(0, len(prior) // 2 - 3), -1):
        msg = prior[2 * i - 1]
        if i not in thread.turns or msg.get("plan") or msg.get("readonly") or msg.get("sources") != [pid]:
            break
        earlier = thread.turns[i][0]
        if not RETRY.fullmatch(earlier.strip()):
            return edit_kind(earlier)
    return ""


def rememberable(plan, delta):
    """Only the current note can receive a single non-destructive text operation."""
    return text_target(plan, delta, plan.whole)


def text_target(plan, delta, pid):
    if (
        not pid
        or plan.layout_only
        or len(plan.operations) != 1
        or set(delta.get("pages", {})) != {pid}
        or delta.get("dbs")
    ):
        return None
    op = plan.operations[0]
    if op.get("target") != pid or op["tool"] not in ("append_markdown", "edit_block", "replace_text"):
        return None
    original, changed = plan.original["pages"][pid], delta["pages"][pid]
    if original.get("db") or original.get("database") or original.get("locked") or original.get("trash"):
        return None
    if op["tool"] == "append_markdown":
        if op["arguments"].get("after_block_id") or not plain_addition(original, changed):
            return None
    else:
        args = op["arguments"]
        if (
            not (args.get("text") or args.get("new") or "").strip()
            or args.get("all")
            or op.get("matches", 1) != 1
        ):
            return None
        blocks, newer = original["blocks"], changed["blocks"]
        if len(blocks) != len(newer):
            return None
        edits = [(a, b) for a, b in zip(blocks, newer) if a != b]
        if len(edits) != 1:
            return None
        a, b = edits[0]
        if (
            a["type"] not in ("text", "h1", "h2", "h3", "quote", "todo", "bullet", "number", "callout")
            or a | {"html": b.get("html")} != b
        ):
            return None
        if "<a " in a.get("html", "").lower() or "<a " in b.get("html", "").lower():
            return None
    return pid


def chat_consent(s, chat):
    if not chat or not s.u.member:
        return None
    row = s.db.execute(
        """SELECT a.revision FROM ai_chat_consent a JOIN chats c ON c.user=a.user AND c.id=a.chat
           WHERE a.user=? AND a.chat=?""", (s.u.id, chat)
    ).fetchone()
    return row[0] if row else None


CHILD_CONTENT = frozenset({
    "text", "h1", "h2", "h3", "bullet", "number", "todo", "quote",
    "divider", "code", "callout", "toggle", "table",
})
MANUAL_ONLY = re.compile(
    r"不要|不用|无需|不需要|不允许|不能|不可|不想|不许|不再|别(?:再|帮我|给我|替我|直接|新|创|建|生|增|加|写|改)|"
    r"请勿|禁止|暂不|先不|不(?:新建|创建|新增|添加|修改|写入|执行|保存)|仅供|只读|预览|"
    r"删除|移除|清空|批量|逐一|覆盖|改权限|取消分享|"
    r"\b(?:no|not|never|without|don['’]t|skip|preview|delete|remove|overwrite|replace all)\b",
    re.I,
)


def chat_target(plan, delta):
    """A conversation grant can follow an explicit page, never a whole subtree."""
    if plan.layout_only or len(plan.operations) != 1 or delta.get("dbs"):
        return None
    op = plan.operations[0]
    target = op.get("target")
    if op["tool"] != "create_page":
        return text_target(plan, delta, target)
    parent = op["arguments"].get("parent_id")
    if not parent or target in plan.original["pages"] or set(delta.get("pages", {})) != {parent, target}:
        return None
    original = plan.original["pages"][parent]
    linked, child = delta["pages"][parent], delta["pages"][target]
    if (
        not linked or not child or child.get("parent") != parent
        or any(original.get(k) for k in ("db", "database", "locked", "trash"))
        or any(child.get(k) for k in ("db", "database", "locked", "trash", "template"))
        or any(block.get("type") not in CHILD_CONTENT for block in child["blocks"])
        or not linked["blocks"] or linked["blocks"][:-1] != before_append(original)
        or linked["blocks"][-1].get("type") != "page" or linked["blocks"][-1].get("page") != target
    ):
        return None
    return parent


def allow_chat_edit(s, plan, card, request):
    """Recheck the live grant, explicit sources and intent on each new request."""
    pid = card.get("chatTarget")
    revision = request.get("chatGrant")
    if (not pid or not revision or not request.get("remember") or not request.get("runId")
            or not s.can_write(pid) or not s.ai_ok(pid)
            or revision != chat_consent(s, request.get("chat"))
            or pid not in request.get("pages", [])
            or (pid != request.get("wholePage") and pid not in request.get("explicitPages", []))
            or any(request.get(k) for k in ("selected", "skill", "agent", "images", "search", "blockIds", "research"))
            or any(step.get("kind") == "correction" for step in plan.log)):
        return False
    # A quoted title or a quoted example instruction is not the command.
    text = re.sub(r'“[^”]{1,2000}”|「[^」]{1,2000}」|"[^"\n]{1,2000}"', "“文本”", request.get("prompt", "").strip())
    if not text or RETRY.fullmatch(text) or DISCUSS.search(text) or MANUAL_ONLY.search(text):
        return False
    op = plan.operations[0]
    if re.search(r"https?:|://|mailto:|\]\(|www\.|<|data:", str(op["arguments"]), re.I):
        return False
    if op["tool"] == "create_page":
        return bool(re.search(
            r"(?:创建|新建|增加|新增|建立|添加|加|建|生成).{0,28}(?:页|文档|笔记)|"
            r"\b(?:create|add|make|write)\b.{0,40}\b(?:subpage|page|note)\b", text, re.I
        ))
    kind = edit_kind(text)
    if op["tool"] == "append_markdown":
        return kind == "append" or (kind == "edit" and bool(re.search(r"追加|写入|添|加|补|append", text, re.I)))
    return kind == "edit"


def permissions(s, chat):
    if not chat or not s.u.member:
        return {}
    return {
        r["pid"]: r["audience"]
        for r in s.db.execute(
            """SELECT pid,audience FROM ai_page_consent WHERE user=? AND chat=? AND access=?""",
            (s.u.id, chat, s.access),
        )
        if s.can_write(r["pid"]) and s.ai_ok(r["pid"])
    }


def allow_reuse(s, plan, card, request):
    """Recognition and memory are never authority on their own."""
    pid = card.get("rememberPage")
    chat = request.get("chat")
    if not pid or not chat or not request.get("remember") or not request.get("runId"):
        return False
    if (
        pid not in request.get("pages", [])
        or request.get("wholePage") != pid
        or request.get("images")
        or request.get("agent")
        or request.get("skill")
        or request.get("selected")
        or request.get("research")
        or request.get("layoutOnly")
        or request.get("originPage") not in (None, pid)
    ):
        return False
    query = request.get("prompt", "")
    kind = edit_kind(query)
    if (
        kind not in ("append", "edit")
        or RETRY.fullmatch(query.strip())
        or re.search(
            r"删除|移除|清空|全部|批量|每一|所有|逐一|覆盖|分享|权限|公开|delete|remove|overwrite|replace all",
            query,
            re.IGNORECASE,
        )
    ):
        return False
    op = plan.operations[0]
    if kind == "append" and op["tool"] != "append_markdown":
        return False
    if (
        kind != "append"
        and op["tool"] == "append_markdown"
        and not re.search(r"追加|写入|添|加|补|append", query, re.IGNORECASE)
    ):
        return False
    if any(step["kind"] == "correction" for step in plan.log):
        return False
    if (
        re.search(r"https?:|://|mailto:|\]\(|www\.|<|data:", str(op["arguments"]), re.IGNORECASE)
        or len(str(op["arguments"])) > 5000
    ):
        return False
    return permissions(s, chat).get(pid) == card["audience"]
