"""Rank only the projected page fragments the caller has explicitly provided."""

import heapq
import math
import re
import unicodedata
from collections import Counter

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


def excerpts(doc, ids, question, limit=12, *, rows=None):
    """Search a bounded selection, with lexical fallback on missing local data."""
    phrase = normalized(question[:300]).strip().strip("。!！?？")
    if not phrase or limit <= 0:
        return []
    raw = set(list(tokens(phrase))[:100])
    if not raw:
        return []
    query = set(tokens(_SCAFFOLD.sub(" ", phrase))) or raw
    groups = [(g, found[0]) for g in _GROUPS if (found := g.search(phrase))]
    # Keep the more specific expression, e.g. 预发布 rather than 发布.
    groups = [(g, term) for g, term in groups if not any(term != t and term in t for _, t in groups)]
    if len(raw) > 2:
        query = {word for word in query if word not in _COMMON} or query
    codes = set(_CODE.findall(phrase))
    use_vector = not codes and sum(len(s) for s in semantic.CJK.findall(phrase)) >= 3
    embedding = semantic.encode(phrase) if use_vector else None
    remaining = 1_000_000 if embedding else 0
    df = Counter()
    candidates, lexical, vectors, exact = {}, {}, {}, set()
    total = 0
    if rows is None:
        rows = (doc["pages"][pid] for pid in sorted(ids))

    def consider(pid, block, pos, title, excerpt, heading=False):
        nonlocal remaining, total
        value = normalized(excerpt)
        if not value.strip() or codes and not codes.issubset(_CODE.findall(value)):
            return
        total += 1
        key = pid, block, pos
        score = 0.0
        if remaining > 0 and not heading and semantic.CJK.search(value):
            score = _similarity(embedding, value)
            remaining -= len(value)
        words = Counter(t for t in tokens(value) if t in query)
        literal = phrase in value
        overlap = len(words)
        aliases = {g for g, word in groups if (other := g.search(value)) and word != other[0]}
        # Multiple channels can corroborate a weak match. A lone generic
        # bigram or one weakly related sentence is insufficient evidence.
        strong = literal or overlap >= 2 or len(aliases) >= 2 or any(len(w) >= 3 for w in words)
        required = (.27 if len(groups) == 1 else .38) if aliases else .45
        if strong or (words or aliases) and (len(query) <= 2 or score >= required):
            words.update(aliases)
            lexical[key] = words
            df.update(words.keys())
        if literal:
            exact.add(key)
        if score >= (.28 if key in lexical else .49):
            vectors[key] = score
        if key in lexical or key in vectors:
            candidates[key] = dict(page=pid, block=block, title=title, text=excerpt)

    for page in rows:
        pid, title = page["id"], page["title"][:500]
        if title:
            consider(pid, "", -1, title, title, True)
        for block, body in _fields(doc, page):
            for pos in range(0, len(body), 850):
                consider(pid, block, pos, title, body[pos:pos + 930])
                if pos + 930 >= len(body):
                    break

    def score(key):
        scale = 1 + len(candidates[key]["text"]) / 1200
        weight = sum(
            (v * 2.2 / (v + scale)) * math.log(1 + (total + .5) / (df[k] + .5))
            for k, v in lexical[key].items()
        )
        return key in exact, weight * (1.35 if key[2] < 0 else 1)

    budget = max(36, limit * 5)
    if any(key[2] >= 0 for key in exact):
        # A precise literal passage is stronger evidence than a thematic
        # neighbour. Avoid including incidental blocks in the model prompt.
        text_order = heapq.nlargest(budget, (k for k in lexical if k in exact), key=score)
        vector_order = sorted((k for k in text_order if k in vectors), key=vectors.get, reverse=True)
    else:
        text_order = heapq.nlargest(budget, lexical, key=score)
        vector_order = heapq.nlargest(budget, vectors, key=vectors.get)
    chosen = []
    seen = set()
    occupied = set()
    for key in _merge(text_order, vector_order, exact, budget):
        hit = candidates[key]
        loc = hit["page"], hit["block"]
        signature = normalized(hit["text"] or hit["title"]).strip()
        if signature in seen or loc in occupied:
            continue
        hit["number"] = len(chosen) + 1
        chosen.append(hit)
        seen.add(signature)
        occupied.add(loc)
        if len(chosen) == limit:
            break
    return chosen
