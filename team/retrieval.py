"""Rank only the projected page fragments the caller has explicitly provided."""

import heapq
import math
import re
import unicodedata
from collections import Counter
from functools import lru_cache
from itertools import pairwise

import notebook_api as api

from . import semantic
from .retrieval_query import Complement, EvidencePair, Query


def normalized(s):
    return unicodedata.normalize("NFKC", s).casefold()


def tokens(s):
    for word in re.findall(r"[a-z0-9_]+|[\u3400-\u9fff]+|[^\W\d_a-z\u3400-\u9fff]+", normalized(s)):
        if "\u3400" <= word[0] <= "\u9fff":
            if len(word) == 1:
                yield word
            else:
                for i in range(len(word) - 1):
                    yield word[i : i + 2]
        else:
            yield word


# Discard question scaffolding for the keyword channel only. Short literal
# queries keep their original form, including dates and single characters.
_SCAFFOLD = re.compile(
    r"麻烦|请问|告诉我|能否|可以|有没有|是否|什么时候|哪一天|有什么|怎么|怎样|如何|为何|什么|"
    r"哪里|几时|哪些|哪个|哪位|何时|多少|多久|几点|谁来|负责|需要|应该|关于|帮我|"
    r"(?<![a-z])(?:what|where|when|are|the|is|can|which|how|and|who|why|do)(?![a-z])"
)
_COMMON = frozenset({
    "有没有", "可以", "还有", "一些", "没有", "需要", "办法", "哪里", "一个", "什么",
    "然后", "日期", "时间", "已经", "记录", "情况", "方法", "相关", "东西",
})
_CODE = re.compile(r"(?<![a-z0-9])[a-z]+[-_]?\d[a-z0-9_-]*(?![a-z0-9])")


# Common short forms and alternate terms. Each group is a single extra
# keyword, never an instruction to include a page or to expand its scope.
_EQUIVALENTS = """
笔记 文档 note notes
工作区 工作空间 workspace
权限 授权 访问范围
共享 分享 协作
访客 来宾 访客用户 外部成员 外部用户 guest
只读 仅查看 只能看
编辑 修改 改动
收藏 星标 加星
数据库 数据表 database
记录 条目
页面目录 大纲 章节导航 toc
检索 查找 搜索
卡顿 太卡 缓慢 迟缓 延迟
附件 附加文件 附件文件
批量 批处理 一次性
导入 迁入 迁移 import
导出 另存 export
压缩包 压缩文件 zip
上传 上载
续传 继续上传 断点续传
备份 备份文件 存档 backup
还原 恢复 找回
删除 删掉 删去 移除
离线 断网 没有网 无网 没网 断线 offline
联网 恢复网络 重连 网络恢复
本机 本地 本地端
回收站 废纸篓 垃圾箱
图片 图像 照片
账号 帐号 账户 帐户 登录名 account
口令 密码 password
通知 提醒 告知
项目 工程 project
任务 待办 待处理 待做 todo
遗留 未完成 没有完成 没做完
完成 做完 办完
负责人 经办人 责任人 对接人 owner
周期 工期 所需时间 耗时
进度 进展 完成度
截止日 最后期限 截止日期 截止时间 ddl deadline
推迟 延期 顺延 延后 延迟
交付 交稿 交活
周会 周例会 每周例会
会议 例会 碰头会 开会 周会
会议记录 纪要 会议纪要
方案 计划 策划
复盘 回顾 总结 检讨
问题 故障 异常 事故
宕机 不可用 故障 停机
根因 原因 缘由
上线 发布 发版 投产 上线部署
回退 回滚 撤回
预发布 测试环境 预生产
正式站 正式环境 生产环境
研发 开发 技术团队
程序 代码 源码
分支 branch
合并 并入 merge
审核 评审 批准 审批
客户 用户 使用者 顾客
意见 反馈 建议 抱怨 投诉
招聘 招人 招聘人员
面试 面谈 面试轮次
员工 职员 同事
入职 报到 到岗 入司
新人 新员工 新同事
工牌 门禁卡 员工卡
辞职 离职 离岗 辞呈
交接 移交 接手 接管
合同 协议 合约
供应商 供货商 供方
续签 续约
差旅 出差 公务旅行
海外 国外 境外
外派 驻外 驻场 驻点
休假 放假 假期
加班 延时工作
半夜 夜间 深夜 晚间 凌晨
晚点 延误 误点
打车 出租车 网约车 叫车
周末 双休日 礼拜六 礼拜天 周六 周日
身份验证 认证 登录验证
报销 报账 报帐
票据 发票 单据
预算 经费 支出上限
费用 花费 开销
存货 库存
仓库 库房
清点 盘点
退款 退钱 退费
订阅 会员
自动续费 自动扣款
订单 订单号 单号
快递 物流 包裹
行程 旅程 路线
起点 出发点 出发地
终点 目的地
列车 火车 铁路
机场接送 接机 送机
航班 飞机 班机
车站 车站大厅 站台
酒店 饭店 旅馆 住宿 宾馆
订房 预订 预定
寄存 寄放 暂放
行李 旅行箱 拉杆箱
自行车 单车 骑行
博物馆 展馆 看展
开放时间 营业时间 开门时间
关门 闭馆 打烊
吐司 面包
发酵 醒面
冲煮 手冲
绿植 植物 花草
阅读 读书 看书
摘抄 摘录 摘要
心得 感想 感悟
功课 作业 课后练习
提交 上交 呈交
论文 学术文章 文献
引用 参考文献 引文 出处 来源
作者 撰稿人
摄影 拍摄 拍照
进食 用餐 吃饭 吃东西 饮食
修补 修复 维修 修理
流程 步骤 程序
确认 核对 核实
合作 协作 配合
条件 条款
生效 奏效 起效
设备 器材 装备
录音 音频
降噪 杂音 噪声 噪音
""".strip().splitlines()


def _pattern(term):
    return r"(?<![a-z0-9_])" + re.escape(term) + r"(?![a-z0-9_])" if term.isascii() else re.escape(term)


_GROUPS = tuple(re.compile("|".join(_pattern(term) for term in row.split())) for row in _EQUIVALENTS)


# Imported source snapshots and annotation notebooks use ordinary blocks.
# Their generated labels must not displace the paragraph they describe or
# cause a lookup through a link. Only the caller's projection is available.
_SOURCE_PAGE = re.compile(r"(sv1|sn1)[a-f0-9]{32}[a-z0-9]+")
_SOURCE_TEXT = re.compile(r"sc(?:para|meta)[a-f0-9]{64}")
_SOURCE_LABEL = re.compile(r"sc(?:link|meta|log|cite)[a-f0-9]{64}")
_SOURCE_INFO = re.compile(r"(?:抓取|采集|剪藏|摘录)(?:时间|日期)|(?:何时|什么时候|哪天)(?:抓取|采集|剪藏)|版本号|元数据|captured|metadata")


def _fields(doc, p, role, include_info=False, notes_only=False):
    source = bool(role)
    redundant_title = source and any(
        b["id"].startswith("scpara") and b.get("html") and b.get("type") != "h1"
        for b in p["blocks"]
    )
    for index, block in enumerate(p["blocks"]):
        if notes_only and role == "sn1" and block.get("type") == "quote":
            continue
        if role == "sv1" and include_info and not block["id"].startswith("scmeta"):
            continue
        if source and _SOURCE_LABEL.fullmatch(block["id"]) and not (include_info and role == "sv1"):
            continue
        if block.get("html"):
            text = api.text_of(block["html"])
            if redundant_title and block.get("type") == "h1" and text == p["title"].rsplit(" · v", 1)[0]:
                continue
            yield block["id"], text, index
    if p.get("db") in doc["dbs"]:
        props = api.record_props(doc["dbs"][p["db"]], p)
        yield "", " ".join(f"{k} {v}" for k, v in props.items() if v and not isinstance(v, dict)), -1


def _similarity(query, text):
    # A single average of a very long paragraph obscures brief evidence.
    # Each semantic window stays wholly within one source block.
    best = 0.0
    for start in range(0, len(text), 160):
        best = max(best, semantic.similarity(query, text[start:start + 216]))
        if start + 216 >= len(text):
            break
    if len(text) > 216:
        # A short fact can disappear in the average of a long block.
        for sentence in dict.fromkeys(re.split(r"[。！？；\n]+", text)):
            if 15 <= len(sentence) <= 120:
                best = max(best, semantic.similarity(query, sentence))
    return best


def _merge(lexical, vectors, exact, limit):
    # Reciprocal rank fusion, k=60. Scores from different channels do not
    # share units. Use the block plus its window offset as the evidence key.
    ranks = {}
    for ordered in (lexical, vectors):
        for rank, key in enumerate(ordered, 1):
            ranks[key] = ranks.get(key, 0.0) + 1.0 / (60 + rank)
    # Stable ties retain the lexical order, including the caller's page order.
    return heapq.nlargest(limit, ranks, key=lambda k: (k in exact, ranks[k]))


# Keep the evidence atom small. A nearby paragraph or title may disambiguate
# the subject, but only the matched, authorized paragraph becomes a citation.
def _sections(doc, page, role, include_info=False, notes_only=False):
    batch, size = [], 0
    for block, body, index in _fields(doc, page, role, include_info, notes_only):
        for pos in range(0, len(body), 850):
            value = body[pos:pos + 930]
            if batch and (len(batch) >= 6 or size + len(value) > 300):
                yield batch
                batch, size = [], 0
            if value.strip():
                batch.append((block, pos, value, index))
                size += len(value)
            if pos + 930 >= len(body):
                break
    if batch:
        yield batch


# Very common function words carry little evidence about the topic.
_PARTICLES = frozenset(
    "的嘛了呢吗和就里我有怎样办也会还去哪在做要到什么跟过用得不能很从下把来多少几后是前再一次这个时候们"
)
_FOCUS = re.compile(
    r"是不是|能不能|要不要|有没有|可不可以|啥时候|为啥|咋|找谁|叫我|还要|一下|自己|东西|有啥|这次|请问|时候|什么|多少|哪里|[是谁能呢吗的了还后把才给怎样吧呀啥]"
)
_VECTOR_CHARS = 1_000_000
_LATIN = re.compile(r"(?<![a-z0-9_])[a-z]{3,}(?![a-z0-9_])")


class _CodeScope:
    """Keep a short subject only while the current projected section is unambiguous."""

    def __init__(self, wanted, title, page, source):
        self.wanted = wanted
        self.version = source and all(re.fullmatch(r"v\d+", code) for code in wanted)
        self.headings = {b["id"] for b in page["blocks"] if b.get("type") in ("h1", "h2", "h3")}
        present = set(_CODE.findall(title))
        self.active = wanted.intersection(present) if self.version or len(present) == 1 else set()
        self.distance = None

    def advance(self, block, pos, value):
        if self.version:
            return self.active, False
        present = set(_CODE.findall(value))
        if present:
            found = self.wanted.intersection(present)
            self.active = found if len(present) == 1 else set()
            self.distance = 0
            return found, True
        if self.distance is not None and pos == 0:
            self.distance += 1
            if block in self.headings or self.distance >= 6:
                self.active = set()
        return self.active, False


def _supported_window(important, body_chars, paired, strength, focused, aliases, matches, clue):
    """A weak vector vote requires an independent clue in the cited block."""
    common = len(important & body_chars)
    if aliases and (matches >= 2 or common >= 2 or clue and len(important) <= 6):
        return True
    if strength >= 0.45 and len(important & paired) >= 2:
        return True
    return strength >= 0.39 and common >= 2 and (focused >= 0.38 or common >= 3)


def _refine(
    ordered, candidates, scores, *, intent, core, query, groups, chars, density, embedding, codes, effective
):
    """Rerank only the bounded RRF shortlist, never the whole document again.

    A matching page heading is context. The answer cue (date, amount, person,
    etc.) must come from the cited window. Separate the raw question vector
    from a second view with common question scaffolding removed.
    """
    focused = _FOCUS.sub(" ", core)
    important = set("".join(semantic.CJK.findall(focused))) - _PARTICLES
    denom = max(1, len(important))
    target = semantic.encode(focused) if embedding else None
    long_query = len(chars) >= 10
    ranked = []
    anchors = {}
    amended = set()
    abbreviated = set()
    proposed = set()
    subject_name = ""
    if intent.revision and not codes:
        titles = {normalized(candidates[k]["title"]) for k in ordered}
        subject_name = intent.topic(focused, titles)
    for rank, key in enumerate(ordered, 1):
        item = candidates[key]
        value, name = normalized(item["text"]), normalized(item["title"])
        single_code = len(codes) == 1 and not set(_CODE.findall(value)).difference(codes)
        if not intent.possible(name, value, single_code=single_code):
            continue
        dense, title_sim, context, matches, aliases, lexical, fused = scores[key]
        new = intent.amended(name, value)
        subject = 0
        if intent.revision:
            if codes:
                subject = 1
            else:
                for n in range(len(subject_name), 1, -1):
                    if subject_name[:n] in name or subject_name[:n] in value:
                        subject = n
                        break
            if new and subject:
                amended.add(key)
                if (
                    not codes
                    and subject < len(subject_name)
                    and intent.abbreviation(name, subject_name[:subject])
                    and (intent.evidence(value) or query.intersection(tokens(value)))
                ):
                    abbreviated.add(key)
        # A long missing object in a dense question is not answered by a
        # familiar introductory phrase. Count aliases as supporting spans.
        if (
            density >= 10
            and not subject
            and not codes
            and not intent.status
            and " " not in intent.text
            and "," not in intent.text
            and dense < 0.75
        ):
            pair = name + " " + value
            visible = pair + " " + " ".join(term for g, term in groups if g.search(pair))
            gaps = "".join(
                a if a in chars and b in chars and a + b not in visible else " " for a, b in pairwise(core)
            )
            if max(map(len, gaps.split()), default=0) >= 6:
                continue

        body_chars = set(value)
        paired = set("".join(w for w in tokens(value) if w in query and len(w) > 1))
        heading = set("".join(w for w in tokens(name) if w in query and len(w) > 1))
        cue = intent.evidence(value)
        focused_sim = semantic.similarity(target, value) if target and len(value) <= 216 else 0.0
        if (
            not lexical
            and not long_query
            and not codes
            and dense < 0.49
            and not _supported_window(important, body_chars, paired, dense, focused_sim, aliases, matches, cue)
        ):
            continue
        # Give content more credit than a repeated topic in the heading.
        pairs = (len(important & paired) + 0.6 * len((important - paired) & heading)) / denom
        coverage = (len(important & body_chars) + 0.7 * len((important - body_chars).intersection(name))) / denom
        compound = any(len(term) >= 3 and term not in value and g.search(value) for g, term in groups)
        evidence = 0.56 * dense + 0.28 * focused_sim + 1.15 * context + 0.18 * title_sim
        lexical_score = 0.30 * pairs + 0.35 * coverage + (0.025 if long_query else 0.13) * min(3, matches)
        score = evidence + lexical_score + 0.28 * cue + 0.29 * compound + 0.03 * fused + 0.065 / rank
        if codes and intent.denied(value):
            score += 0.36
        if subject:
            anchors[key] = subject
            score += (0.4 + 0.1 * min(len(paired), 4)) * new - 0.32 * intent.old(name, value)
            date_clue = intent.date_clue(value)
            if date_clue == 2:
                proposed.add(key)
            if date_clue:
                score += 0.32
        ranked.append((score, key))

    # Keep the base evidence as well as a later correction. A similar
    # title with only a partial subject must not outrank a named entity.
    threshold = max(anchors.values(), default=0)
    relevant = {k for k, size in anchors.items() if size >= threshold}
    if intent.revision and relevant:
        # A full-name draft cannot veto an update under a shorter project
        # title. Prefer exact amendments when they are already available.
        if threshold < len(subject_name) and abbreviated:
            relevant = abbreviated
        elif not amended.intersection(relevant):
            relevant.update(abbreviated)
        ranked = [(score, k) for score, k in ranked if k in relevant]
    if not ranked:
        return []
    # A second fact on the same page can have few shared terms. Keep it,
    # while pruning weak matches on unrelated pages. Exact code alternatives
    # and date ranges can legitimately refer to more than one window.
    ranked.sort(key=lambda pair: pair[0], reverse=True)
    best, (pid, _, _) = ranked[0]
    amended.intersection_update(relevant)
    proposed.intersection_update(relevant)
    selected = [
        key
        for score, key in ranked
        if intent.status
        or intent.period
        or key in amended
        or key in proposed
        or score >= best * (0.50 if key[0] == pid or codes or key in relevant else 0.76)
    ]
    if amended and intent.revision:
        # Split corrections can each score below a superseded all-in-one
        # answer. Reserve distinct attributes and one supporting old date.
        front = []
        covered = set()
        for key in selected:
            if key not in amended:
                continue
            evidence_text = normalized(candidates[key]["text"])
            clues = query.intersection(tokens(evidence_text))
            clues.update(pattern for pattern in intent.signals if pattern.search(evidence_text))
            if (not front or clues - covered) and len(front) < 3:
                front.append(key)
                covered.update(clues)
        prior = next((k for k in selected if k in proposed and k not in front), None)
        if prior:
            front.insert(1, prior)
        selected = front + [k for k in selected if k not in front]
    if len(codes) > 1:
        # Allocate one slot per code before filling in nearby details.
        seen = set()
        leaders = []
        for _, key in ranked:
            covered = effective[key]
            if covered - seen:
                leaders.append(key)
                seen.update(covered)
        return leaders + [k for k in selected if k not in leaders]
    return selected


def excerpts(doc, ids, question, limit=12, *, rows=None):
    """Search a bounded selection, with lexical fallback on missing local data."""
    phrase = normalized(question[:300]).strip().strip("。!！?？")
    constraints = Query(phrase, _GROUPS)
    phrase = constraints.text
    include_info = bool(_SOURCE_INFO.search(phrase))
    if include_info:
        topic = _SCAFFOLD.sub(" ", _SOURCE_INFO.sub(" ", _CODE.sub(" ", phrase)))
        topic_tokens = {w for w in tokens(topic) if len(w) > 1}
    notes_only = bool(re.search(r"批注|我的(?:想法|感想|手记)|personal notes?", phrase))
    source_only = include_info or ("原文" in phrase and not notes_only)
    if not phrase or limit <= 0:
        return []
    compact = re.sub(r"[\s·]+", "", phrase)
    raw = set(list(tokens(phrase))[:100])
    if not raw:
        return []
    core = _SCAFFOLD.sub(" ", phrase)
    query = set(tokens(core)) or raw
    groups = [(g, found[0]) for g in _GROUPS if (found := g.search(phrase))]
    groups = [(g, term) for g, term in groups if not any(term != t and term in t for _, t in groups)]
    if len(raw) > 2:
        query = {word for word in query if word not in _COMMON} or query
    codes = set(_CODE.findall(phrase))
    if codes:
        request = re.sub(r"分别|原文|请问|内容|相关|详细|详情|各自", " ", _FOCUS.sub(" ", _CODE.sub(" ", core)))
        aspects = {token for token in tokens(request) if len(token) > 1 and token not in _COMMON}
    link = None if source_only or notes_only or limit < 2 else EvidencePair.start(constraints, _CODE)
    extra_facts = None if source_only or notes_only or limit < 2 else Complement.start(constraints, _CODE, groups)
    if extra_facts and extra_facts.chain:
        # The requested field belongs to the facility, not to the person.
        link = None
    effective = {}
    terms = set(_LATIN.findall(core)) - {term for _, term in groups}
    chars = set("".join(semantic.CJK.findall(core))) - _PARTICLES
    long_query = len(chars) >= 10
    # Dense, specific questions require stronger support than colloquial
    # restatements with many function words. Never infer the missing subject
    # from the name of a tool, common date, or an incidental 3-character word.
    density = len(chars) - 2 * len(_PARTICLES.intersection(core))
    minimum = (.35 + .01 * min(18, max(0, density))) * min(1, len(chars) / 14)
    use_vector = not codes and sum(len(s) for s in semantic.CJK.findall(phrase)) >= 3
    embedding = semantic.encode(phrase) if use_vector else None
    remaining = _VECTOR_CHARS if embedding else 0
    df = Counter()
    candidates, lexical, vectors, exact = {}, {}, {}, set()
    title_hits, opening_hits = set(), set()
    details = {}
    total = 0
    if rows is None:
        rows = (doc["pages"][pid] for pid in sorted(ids))

    @lru_cache(maxsize=512)
    def similarity(value, reserve=False):
        nonlocal remaining
        if not embedding or not semantic.CJK.search(value):
            return 0.0
        if remaining <= 0:
            # Protect each page's opening section. Elsewhere use cheaper
            # character averages instead of dropping every late paragraph.
            if reserve:
                return semantic.similarity(embedding, value[:216])
            return max(semantic.similarity(embedding, value[offset:offset + 240], characters=True)
                       for offset in range(0, len(value), 216) if offset == 0 or offset + 24 < len(value))
        remaining -= len(value)
        return _similarity(embedding, value)

    def context_strength(context, reserve):
        if not long_query or not embedding:
            return 0
        # Corroborate a long question across nearby sentences, including
        # paraphrases. Overlapping pairs in one common word are one clue.
        matched = {w for w in query.intersection(tokens(context)) if len(w) > 1}
        pairs = len(chars.intersection("".join(matched))) / len(chars)
        covered = len(chars.intersection(context)) / len(chars)
        return .50 * similarity(context[:240], reserve) + .30 * covered + .20 * pairs

    def consider(source, block, pos, excerpt, strength, first, opening, nearby="", index=-1):
        nonlocal total
        pid, title, name, title_codes, title_score, title_words, same_title, role = source
        value = normalized(excerpt)
        heading = pos < 0
        key = pid, block, pos
        if link and block and not role and not link.overflow:
            # A requested identifier constrains the assignment, not a contact
            # card. Observe the already projected fragment before the code gate.
            link.observe(key, title, name, excerpt, value, page["blocks"], index)
        if extra_facts and extra_facts.rows is not None and block and not role:
            extra_facts.observe(key, title, name, excerpt, value, page["blocks"][index].get("html", ""))
        if codes:
            qualified, direct = scope.advance(block, pos, value)
            if not qualified:
                return False
        if constraints.selecting and not constraints.accepts(name, value, nearby):
            return False
        total += 1
        score = similarity(value, opening)
        words = Counter(t for t in tokens(value) if t in query)
        literal = phrase in value
        matches = [(g, word) for g, word in groups if g.search(value)]
        aliases = {g for g, word in matches if word not in value}
        overlap = len(words)
        title_match = opening and not heading and same_title
        metadata = include_info and role == "sv1" and block.startswith("scmeta") and _SOURCE_LABEL.fullmatch(block)
        # An exact code in the title also qualifies relevant paragraphs.
        # Independent alternatives (e.g. P0 and P1) may occur in separate blocks.
        selected = constraints.selecting and (
            constraints.status or constraints.quotes or (constraints.period and title_words) or
            (words and title_words and (not long_query or strength >= minimum))
        )
        if (
            constraints.revision
            and (title_codes or title_words or len(words) >= 2)
            and (constraints.date_clue(value) or constraints.amended(name, value) and (words or constraints.evidence(value)))
        ):
            selected = True
        if codes:
            if not (metadata or title_match or literal or first and not aspects):
                # A code alone identifies a subject, not every property asked about it.
                clue = aspects.intersection(tokens(value)) or matches
                direct_choice = direct and (not aspects or len(codes) > 1 and len(qualified) == 1)
                if not (clue or direct_choice):
                    return False
                if not constraints.right_entity(name + " " + value):
                    return False
            effective[key] = frozenset(qualified)
            words.update(qualified)
            lexical_hit = True
        else:
            strong = literal or len(chars.intersection("".join(words))) >= 4 or len(matches) >= 2 or any(
                w.isascii() and len(w) >= 3 for w in words
            )
            required = (.27 if len(groups) == 1 else .38) if aliases else .45
            lexical_hit = strong or bool(words or aliases) and (len(query) <= 2 or score >= required)
            if long_query and not literal and not selected and not title_match:
                if terms and len(terms.intersection(tokens(value + " " + name))) * 2 < len(terms):
                    return False
                reinforcement = min(.12, len(aliases) * .06)
                if embedding and strength + reinforcement < minimum and not (
                    len(aliases) >= 2 or (aliases and density <= 5 and constraints.evidence(value))
                    or (overlap >= 5 and not heading) or score >= .70
                ):
                    return False
            elif not embedding and not strong and overlap >= 2:
                lexical_hit = True
        if title_match:
            title_hits.add(key)
            if first:
                opening_hits.add(key)
            lexical_hit = True
        if not heading and not codes and not long_query:
            # A compact question often has its subject in the page name and
            # its predicate in a later paragraph. Rank the combined clues.
            extra = set(words).difference(title_words)
            topical = (title_words and (score >= .32 or extra)) or (title_score >= .54 and words)
            if topical and (words or title_score >= .54 and chars.intersection(value)):
                words.update(title_words)
                lexical_hit = True
                score += .40 * title_score
        if long_query and not codes and not literal and not title_match and len(words) == 1 and not aliases:
            # A single common pair is not an independent lexical vote.
            lexical_hit = False
        if metadata:
            if topic_tokens and not topic_tokens.intersection(tokens(name)):
                return False
            lexical_hit = True
            exact.add(key)
        if selected or (
            long_query and len(title_words) >= 2 and score >= .35 and strength >= minimum and constraints.evidence(value)
        ):
            lexical_hit = True
            words.update(title_words)
        if lexical_hit:
            words.update(aliases)
            lexical[key] = words
            df.update(words.keys())
        if literal or title_match:
            exact.add(key)
        threshold = .28 if lexical_hit else .49
        if not lexical_hit and not long_query:
            threshold = .22 if aliases else .39
        if embedding and (score >= threshold or (aliases and long_query and density <= 5 and constraints.evidence(value))):
            vectors[key] = score + .6 * strength
        if key in lexical or key in vectors:
            details[key] = (score, title_score, strength, len(matches), len(aliases), lexical_hit, lexical_hit and key in vectors)
            candidates[key] = {"page": pid, "block": block, "title": title, "text": excerpt}
            return True
        return False

    for page in rows:
        pid, title = page["id"], page["title"][:500]
        match = _SOURCE_PAGE.fullmatch(pid)
        role = match[1] if match else ""
        if (role == "sn1" and source_only) or (role == "sv1" and notes_only):
            continue
        name = normalized(title)
        if extra_facts and extra_facts.rows is not None and not role:
            extra_facts.page(name)
        if constraints.selecting:
            constraints.add_title(name)
        title_codes = codes.intersection(_CODE.findall(name)) if codes else set()
        if codes:
            scope = _CodeScope(codes, name, page, role == "sv1")
        title_score = similarity(name, True) if title else 0
        title_words = set(tokens(name)).intersection(query) if name and len(chars) >= 3 else set()
        canonical = re.sub(r"[\s·]+", "", name) if name else ""
        same_title = len(phrase) >= 3 and (
            compact == canonical or role == "sv1" and re.sub(r"v\d+$", "", canonical) == compact
        )
        if role == "sn1" and notes_only:
            same_title |= compact in ("批注", "我的批注", "个人批注") or compact.replace("的批注", "批注") == canonical
        source = pid, title, name, title_codes, title_score, title_words, same_title, role
        first, body = True, False
        for section in _sections(doc, page, role, include_info, notes_only):
            strength = 0
            context = ""
            if long_query and embedding:
                context = name[:90] + " " + " ".join(normalized(v) for _, _, v, _ in section)
                strength = context_strength(context, first)
            opening = first
            for block, pos, excerpt, index in section:
                body |= consider(source, block, pos, excerpt, strength, first, opening, context, index)
                first = False
        if title and not body and (first or phrase in name) and not (include_info and role == "sv1"):
            consider(source, "", -1, title, context_strength(name, True), True, True)

    def score(key):
        scale = 1 + len(candidates[key]["text"]) / 1200
        weight = sum(
            (v * 2.2 / (v + scale)) * math.log(1 + (total + .5) / (df[k] + .5))
            for k, v in lexical[key].items()
        )
        return key in opening_hits, key in title_hits, key in exact, weight * (1 + details[key][2])

    budget = max(36, limit * 5)
    text_order = heapq.nlargest(budget, (k for k in lexical if not exact or k in exact), key=score)
    vector_order = heapq.nlargest(budget, (k for k in vectors if not exact or k in exact), key=vectors.get)
    chosen = []
    seen = set()
    occupied = set()
    ordered = _merge(text_order, vector_order, exact, budget)
    if not exact and ordered and (embedding or codes or constraints.selecting or constraints.revision):
        ordered = _refine(
            ordered, candidates, details, intent=constraints, core=core, query=query,
            groups=groups, chars=chars, density=density, embedding=embedding, codes=codes, effective=effective,
        )
    if link and not exact:
        pair, ordered = link.rerank(ordered, limit)
    else:
        pair = []
    if not pair and not exact and extra_facts and not (link and link.overflow):
        related = extra_facts.match()
        if extra_facts.chain:
            ordered = [key for key in ordered if key == extra_facts.origin]
        if 1 < len(related) <= limit:
            # A fully attributed answer supersedes field-only semantic
            # neighbours, including a similarly named manual or model number.
            pair = related
            ordered = [key for key in ordered if key[0] == related[0].key[0]]
        elif extra_facts.unbound or extra_facts.target:
            ordered = [key for key in ordered if not extra_facts.detached(key, normalized(candidates[key]["title"]))]
    if pair:
        # Keep all required locators. Budget optional windows per document
        # only after a verified join, leaving the ordinary RRF fallback intact.
        pinned = {}
        counts = Counter()
        for key, label, text in pair:
            candidates[key] = {"page": key[0], "block": key[1], "title": label, "text": text}
            pinned[key] = None
            counts[key[0]] += 1
        for key in ordered:
            if key in pinned or counts[key[0]] >= 3:
                continue
            pinned[key] = None
            counts[key[0]] += 1
        ordered = list(pinned)
    # Give each namesake page one slot before adjoining paragraphs.
    ordered.sort(key=lambda k: (k in opening_hits, k in title_hits), reverse=True)
    for key in ordered:
        hit = candidates[key]
        loc = hit["page"], hit["block"]
        signature = hit["page"], normalized(hit["text"] or hit["title"]).strip(), effective.get(key)
        if signature in seen or loc in occupied:
            continue
        hit["number"] = len(chosen) + 1
        chosen.append(hit)
        seen.add(signature)
        occupied.add(loc)
        if len(chosen) == limit:
            break
    return chosen


def materials(hits, question):
    """Preserve context for a title match without disclosing unrelated titles."""
    phrase = normalized(question[:300]).strip().strip("。!！?？")
    codes = set(_CODE.findall(phrase))
    parts = []
    intent = Query(phrase, _GROUPS)
    words = set(tokens(phrase))
    link = EvidencePair.start(intent, _CODE)
    reference = None
    context = Complement.start(intent, _CODE) if len(hits) > 1 else None
    lead = normalized(hits[0]["text"]) if context else ""
    lead_codes = set(_CODE.findall(lead))
    if link and len(hits) >= 2:
        source = hits[0]["page"]
        width = 3 if link.revised else 2
        anchor = " ".join(normalized(hit["text"]) for hit in hits[:width] if hit["page"] == source)
        names = link.names(anchor)
        if len(names) == 1:
            reference = names.pop()
    for hit in hits:
        part = {"number": hit["number"], "text": hit["text"] or hit["title"]}
        name = normalized(hit["title"])
        if context and context.chain and parts:
            lead = normalized(parts[-1]["text"])
            lead_codes = set(_CODE.findall(lead))
        if name and hit["title"] != part["text"] and (
            phrase in name or codes.intersection(_CODE.findall(name)) or
            reference and link.revised and hit["page"] == source or
            reference and hit["page"] != source and link.identifies(name, reference) or
            context and lead and hit["number"] > 1 and (context.references(name, lead) or lead_codes.intersection(_CODE.findall(name))) or
            len(name) >= 3 and name in phrase or
            (intent.slots or intent.period or intent.revision) and len(words.intersection(tokens(name))) >= 2 or
            _SOURCE_PAGE.fullmatch(hit["page"]) and hit["block"] and
            (hit["page"].startswith("sn1") or _SOURCE_TEXT.fullmatch(hit["block"]))
        ):
            part["title"] = hit["title"]
        parts.append(part)
    return {"片段": parts}
