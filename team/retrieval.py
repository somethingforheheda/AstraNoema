"""Rank only the projected page fragments the caller has explicitly provided."""

import heapq
import math
import re
import unicodedata
from collections import Counter
from functools import lru_cache

import notebook_api as api

from . import semantic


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
_COMMON = frozenset("有没有 可以 还有 一些 没有 需要 办法 哪里 一个 什么 然后 日期 时间 已经 记录 情况 方法 相关 东西".split())
_CODE = re.compile(r"(?<![a-z0-9])[a-z]+[-_]?\d[a-z0-9_-]*(?![a-z0-9])")


# Common short forms and alternate terms. Each group is a single extra
# keyword, never an instruction to include a page or to expand its scope.
_EQUIVALENTS = """
笔记 文档 note notes
工作区 工作空间 workspace
权限 授权 访问范围
共享 分享 协作
访客 来宾 访客用户 guest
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
负责人 经办人 责任人 对接人 owner
周期 工期 所需时间 耗时
进度 进展 完成度
截止日 最后期限 截止日期 截止时间 ddl deadline
推迟 延期 顺延 延后 延迟
交付 交稿 交活
周会 周例会 每周例会
会议 例会 碰头会 开会
会议记录 纪要 会议纪要
方案 计划 策划
复盘 回顾 总结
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
引用 参考文献 引文
作者 撰稿人
摄影 拍摄 拍照
设备 器材 装备
录音 音频
降噪 杂音 噪声 噪音
""".strip().splitlines()


def _pattern(term):
    return r"(?<![a-z0-9_])" + re.escape(term) + r"(?![a-z0-9_])" if term.isascii() else re.escape(term)


_GROUPS = tuple(re.compile("|".join(_pattern(term) for term in row.split())) for row in _EQUIVALENTS)


def _fields(doc, p):
    for block in p["blocks"]:
        if block.get("html"):
            yield block["id"], api.text_of(block["html"])
    if p.get("db") in doc["dbs"]:
        props = api.record_props(doc["dbs"][p["db"]], p)
        yield "", " ".join(f"{k} {v}" for k, v in props.items() if v and not isinstance(v, dict))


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
def _sections(doc, page):
    batch, size = [], 0
    for block, body in _fields(doc, page):
        for pos in range(0, len(body), 850):
            value = body[pos:pos + 930]
            if batch and (len(batch) >= 6 or size + len(value) > 300):
                yield batch
                batch, size = [], 0
            if value.strip():
                batch.append((block, pos, value))
                size += len(value)
            if pos + 930 >= len(body):
                break
    if batch:
        yield batch


# Very common function words carry little evidence about the topic.
_PARTICLES = frozenset("的嘛了呢吗和就里我有怎样办也会还去哪在做要到什么跟过用得不能很从下把来多少几后是前再一次这个时候们")
_VECTOR_CHARS = 1_000_000
_LATIN = re.compile(r"(?<![a-z0-9_])[a-z]{3,}(?![a-z0-9_])")


def excerpts(doc, ids, question, limit=12, *, rows=None):
    """Search a bounded selection, with lexical fallback on missing local data."""
    phrase = normalized(question[:300]).strip().strip("。!！?？")
    if not phrase or limit <= 0:
        return []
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
    title_hits, opening_hits, support = set(), set(), {}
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

    def consider(source, block, pos, excerpt, strength, first, opening):
        nonlocal total
        pid, title, name, title_codes, title_score, title_words = source
        value = normalized(excerpt)
        heading = pos < 0
        found = codes.intersection(_CODE.findall(value)) if codes else set()
        if codes and not (found or title_codes):
            return False
        total += 1
        key = pid, block, pos
        score = similarity(value, opening)
        words = Counter(t for t in tokens(value) if t in query)
        literal = phrase in value
        matches = [(g, word) for g, word in groups if g.search(value)]
        aliases = {g for g, word in matches if word not in value}
        overlap = len(words)
        title_match = opening and not heading and len(phrase) >= 3 and phrase == name
        # An exact code in the title also qualifies relevant paragraphs.
        # Independent alternatives (e.g. P0 and P1) may occur in separate blocks.
        if codes:
            if not found and not (words or first):
                return False
            words.update(found or title_codes)
            lexical_hit = True
        else:
            strong = literal or len(chars.intersection("".join(words))) >= 4 or len(matches) >= 2 or any(
                w.isascii() and len(w) >= 3 for w in words
            )
            required = (.27 if len(groups) == 1 else .38) if aliases else .45
            lexical_hit = strong or bool(words or aliases) and (len(query) <= 2 or score >= required)
            if long_query and not literal:
                if terms and len(terms.intersection(tokens(value + " " + name))) * 2 < len(terms):
                    return False
                reinforcement = min(.12, len(aliases) * .06)
                if embedding and strength + reinforcement < minimum and not (
                    len(aliases) >= 2 or overlap >= 5 and not heading or score >= .70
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
        if lexical_hit:
            words.update(aliases)
            lexical[key] = words
            df.update(words.keys())
        if literal or title_match:
            exact.add(key)
        if score >= (.28 if key in lexical else .49):
            vectors[key] = score + .6 * strength
        if key in lexical or key in vectors:
            support[key] = strength
            candidates[key] = dict(page=pid, block=block, title=title, text=excerpt)
            return True
        return False

    for page in rows:
        pid, title = page["id"], page["title"][:500]
        name = normalized(title)
        title_codes = codes.intersection(_CODE.findall(name)) if codes else set()
        title_score = similarity(name, True) if title else 0
        title_words = set(tokens(name)).intersection(query) if name and len(chars) >= 3 else set()
        source = pid, title, name, title_codes, title_score, title_words
        first, body = True, False
        for section in _sections(doc, page):
            strength = 0
            if long_query and embedding:
                context = name[:90] + " " + " ".join(normalized(v) for _, _, v in section)
                strength = context_strength(context, first)
            opening = first
            for block, pos, excerpt in section:
                body |= consider(source, block, pos, excerpt, strength, first, opening)
                first = False
        if title and not body and (first or phrase in name):
            consider(source, "", -1, title, context_strength(name, True), True, True)

    def score(key):
        scale = 1 + len(candidates[key]["text"]) / 1200
        weight = sum(
            (v * 2.2 / (v + scale)) * math.log(1 + (total + .5) / (df[k] + .5))
            for k, v in lexical[key].items()
        )
        return key in opening_hits, key in title_hits, key in exact, weight * (1 + support[key])

    budget = max(36, limit * 5)
    text_order = heapq.nlargest(budget, (k for k in lexical if not exact or k in exact), key=score)
    vector_order = heapq.nlargest(budget, (k for k in vectors if not exact or k in exact), key=vectors.get)
    chosen = []
    seen = set()
    occupied = set()
    ordered = _merge(text_order, vector_order, exact, budget)
    # Give each namesake page one slot before adjoining paragraphs.
    ordered.sort(key=lambda k: (k in opening_hits, k in title_hits), reverse=True)
    for key in ordered:
        hit = candidates[key]
        loc = hit["page"], hit["block"]
        signature = hit["page"], normalized(hit["text"] or hit["title"]).strip()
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
    for hit in hits:
        part = {"number": hit["number"], "text": hit["text"] or hit["title"]}
        name = normalized(hit["title"])
        if name and hit["title"] != part["text"] and (phrase in name or codes.intersection(_CODE.findall(name))):
            part["title"] = hit["title"]
        parts.append(part)
    return {"片段": parts}
