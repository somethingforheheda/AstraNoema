"""Synthetic Team search. No model requests leave the disposable worker."""

import hashlib
import json

import notebook_api as api
from conftest import commit, post, request
from team import retrieval, semantic


def fixture():
    doc = api.new_doc()
    for pid, body in (("plants", "阳台植物浇水以盆土表层干燥为准，雨天减少频次。"),
                      ("music", "音乐节的第一场排练在周六。"),
                      ("private", "花盆什么时候该补水，不能随笔记发出的其他内容。")):
        doc["pages"][pid] = dict(id=pid, title="记录", blocks=[dict(id=pid + "1", html=body)])
    return doc


def test_quantized_model_is_local_and_can_match_without_common_bigrams():
    data = semantic.MODEL.read_bytes()
    assert len(data) < 5 * 1024 * 1024 and hashlib.sha256(data).hexdigest() == semantic.CHECKSUM
    assert b"MIT License" in data[:2048] and len(semantic.vocabulary()) > 16000
    question = "花盆什么时候该补水"
    doc = fixture()
    statement = doc["pages"]["plants"]["blocks"][0]["html"]
    assert not set(retrieval.tokens(question)).intersection(retrieval.tokens(statement))
    hits = retrieval.excerpts(doc, ["music", "plants"], question)
    assert hits == [dict(page="plants", block="plants1", number=1, text=statement, title="记录")]
    assert not retrieval.excerpts(doc, ["music"], question)
    assert not retrieval.excerpts(doc, ["plants", "music"], "月球探测器何时返航")
    assert not retrieval.excerpts(doc, ["plants"], "", limit=3)


def test_local_vocabulary_only_skips_impossible_lengths_and_preserves_ties():
    words = semantic._Vocabulary({
        "星": (-1, 1), "念": (-1, 2), "笔记": (-2, 4),
        "念笔记": (-3, 8), "星念笔记": (-4, 16), "日记": (-1, 32),
        "中国天文笔记": (-3, 64),
    })
    assert tuple(semantic._tokens("中国天文笔记", words)) == (64,)
    assert tuple(semantic._tokens("星念笔记", words)) == (16,)
    assert tuple(semantic._tokens("念笔记", words)) == (8,)
    assert tuple(semantic._tokens("笔记", words)) == (4,)
    assert tuple(semantic._tokens("星甲念笔记", words)) == (8, 1)
    assert tuple(semantic._tokens("星·日记", words)) == (1, 32)
    assert tuple(semantic._tokens("星星星念笔记", words)) == (16, 1, 1)
    assert tuple(semantic._tokens("甲乙", words)) == ()
    assert tuple(semantic._tokens("星念", words)) == (2, 1)
    assert not semantic._Vocabulary({"笔记": (-2, 4)}).widths


def test_exact_chinese_single_character_normalization_and_codes():
    doc = fixture()
    doc["pages"]["music"]["blocks"] += [
        dict(id="a", html="项目 ＡＢ－１２ 在一号楼。"),
        dict(id="b", html="项目 AB-123 在二号楼。"),
    ]
    assert [x["block"] for x in retrieval.excerpts(doc, ["music"], "ab-12")] == ["a"]
    assert [x["block"] for x in retrieval.excerpts(doc, ["music"], "节")] == ["music1"]
    assert not retrieval.excerpts(doc, ["music"], "AB-13 项目在什么地方")
    assert not retrieval.excerpts(doc, ["music"], "项目", limit=0)
    assert len(retrieval.excerpts(doc, ["music"], "项目", limit=1)) == 1


def test_stale_model_falls_back_to_scope_checked_keyword_search(monkeypatch, tmp_path):
    doc = fixture()
    semantic.vocabulary.cache_clear()
    try:
        with monkeypatch.context() as patch:
            patch.setattr(semantic, "MODEL", tmp_path / "not-installed")
            assert not semantic.vocabulary()
            semantic.vocabulary.cache_clear()
            semantic.MODEL.write_bytes(b"damaged dictionary")
            assert not semantic.vocabulary()
            assert [x["block"] for x in retrieval.excerpts(doc, ["music"], "音乐节")] == ["music1"]
            assert not retrieval.excerpts(doc, ["plants"], "花盆什么时候该补水")
    finally:
        semantic.vocabulary.cache_clear()


def test_fusion_deduplicates_blocks_and_never_reloads_unselected_text():
    doc = fixture()
    match = "从旧仓库找到了一张蓝玻璃邮票。"
    selected = dict(id="music", title="手记", blocks=[
        dict(id="piece", html="背景" * 424 + match + "日历" * 480 + match),
        dict(id="same", html=match),
        dict(id="again", html=match),
    ])
    result = retrieval.excerpts(doc, [], "蓝玻璃邮票", rows=iter([selected]))
    assert {r["block"] for r in result} == {"piece", "same"}
    assert [r["number"] for r in result] == [1, 2]
    assert all(r["page"] == "music" and "蓝玻璃邮票" in r["text"] for r in result)
    selected["blocks"] = [dict(id="title", html="未选入的正文")]
    assert retrieval.excerpts(doc, [], "手记", rows=[selected]) == [
        dict(page="music", block="", title="手记", text="手记", number=1)
    ]
    assert retrieval._merge(["a", "b"], ["c", "b"], set(), 3)[0] == "b"


def test_semantic_search_in_chat_cites_only_selected_block_and_rechecks_policy(models):
    _, c, site, _ = models
    snapshot = post(c, "sync")
    pid = snapshot["doc"]["home"]
    p = snapshot["doc"]["pages"][pid]
    evidence = api.make_block("text", "阳台植物浇水以盆土表层干燥为准，雨天减少频次。")
    p["blocks"] = [api.make_block("text", "这行单独记了虚构的手写信。"), evidence]
    hidden = api.make_page("另一页", markdown="花盆什么时候该补水？这是另外一个房间的说明。")
    commit(c, snapshot, {pid: p, hidden["id"]: hidden})
    args = dict(search=True, pages=[pid], prompt="花盆什么时候该补水")
    answer = request(c, "generate", **args)[-1]["finished"]
    assert answer["citations"] == [dict(page=pid, block=evidence["id"], number=1)]
    calls = site.test_model_requests() if hasattr(site, "test_model_requests") else [r[3] for r in site.mock.calls]
    payload = json.dumps(json.loads(calls[-1]), ensure_ascii=False)
    assert "盆土表层" in payload and "虚构的手写信" not in payload and "另外一个房间" not in payload
    request(c, "generate", 422, search=True, pages=[pid], prompt="火星探测器计划去哪里")
    post(c, "ai-policy", page=pid, deny=True)
    request(c, "generate", 403, **args)


def test_codes_can_be_split_across_blocks_or_present_only_in_a_title():
    doc = fixture()
    rows = [
        dict(id="triage", title="故障处置", blocks=[
            dict(id="a", html="S1 暂停服务，五分钟内通知值班工程师。"),
            dict(id="b", html="S2 局部故障，半小时内通知服务负责人。"),
            dict(id="other", html="S20 的服务通知也在这里。"),
        ]),
        dict(id="audit", title="Q4 故障恢复月报", blocks=[
            dict(id="c", html="本季度集群故障次数已经下降至两次。"),
            dict(id="unrelated", html="周末安排团建。"),
        ]),
    ]
    hits = retrieval.excerpts(doc, [], "Ｓ１ 和 S2 分别多久通知？", rows=iter(rows))
    assert {h["block"] for h in hits} == {"a", "b"}
    hits = retrieval.excerpts(doc, [], "Q4 集群故障降到几次", rows=iter(rows))
    assert [(h["page"], h["block"]) for h in hits] == [("audit", "c")]
    assert not retrieval.excerpts(doc, [], "S3 故障发生后多久通知？", rows=iter(rows))


def test_title_match_keeps_authorized_bodies_separate_and_beats_an_incidental_mention():
    doc = fixture()
    rows = [
        dict(id="ref", title="目录", blocks=[dict(id="link", html="费用政策请看《差旅手册》。")]),
        dict(id="east", title="差旅手册", blocks=[dict(id="e", html="东区仅限二等座。")]),
        dict(id="west", title="差旅手册", blocks=[dict(id="w", html="西区可报销卧铺。")]),
        dict(id="old", title="历次版本", blocks=[]),
        dict(id="new", title="历次版本", blocks=[]),
    ]
    hits = retrieval.excerpts(doc, [], "差旅手册", rows=iter(rows), limit=2)
    assert {h["block"] for h in hits} == {"e", "w"}
    assert [h["page"] for h in retrieval.excerpts(doc, [], "历次版本", rows=iter(rows))] == ["old", "new"]
    assert {h["block"] for h in retrieval.excerpts(doc, [], "差旅手册", rows=rows[1:2])} == {"e"}
    leave = [dict(id="leave", title="产假与育儿假政策", blocks=[
        dict(id="application", html="正式员工按当地法定天数享受带薪休假，提前 30 天提交申请。")])]
    assert retrieval.excerpts(doc, [], "生娃休假规定", rows=leave)[0]["block"] == "application"


def test_nearby_topics_and_overlapping_bigrams_do_not_establish_the_answer():
    doc = fixture()
    rows = [
        dict(id="air", title="周末空调", blocks=[
            dict(id="sat", html="写字楼物业在双休日默认关闭中央空调，周末加班须周五 16 点前申请。")]),
        dict(id="invoice", title="对公开票规范", blocks=[
            dict(id="tax", html="供应商开具的增值税专用发票必须核对税号并附验收签收单。")]),
    ]
    assert not retrieval.excerpts(doc, [], "写字楼年度消防疏散演习在哪天举行？", rows=rows)
    assert not retrieval.excerpts(doc, [], "海外短信验证码供应商主备切换阈值是多少？", rows=rows)
    assert retrieval.excerpts(doc, [], "供应商", rows=rows)[0]["block"] == "tax"


def test_long_selection_does_not_exhaust_the_last_pages_semantic_window(monkeypatch):
    doc = fixture()
    monkeypatch.setattr(retrieval, "_VECTOR_CHARS", 300)
    padding = "本节仅记录日常办公楼层保洁巡检排班与绿植浇水频次登记事项。" * 14
    rows = [
        dict(id="a", title="日常巡检", blocks=[dict(id="pad", html=padding)]),
        dict(id="z", title="夜间网约车核销", blocks=[
            dict(id="z1", html="晚间 22 点至次日凌晨 5 点因航班延误产生的网约车费用，凭电子行程单据实报销，无须额外审批。")]),
    ]
    hits = retrieval.excerpts(doc, [], "半夜飞机晚点打滴滴回家需要找领导特批吗？", rows=iter(rows))
    assert hits and hits[0]["block"] == "z1"


def test_title_code_reaches_the_model_with_body_and_excludes_unrelated_data(models):
    _, c, site, _ = models
    snapshot = post(c, "sync")
    pid = snapshot["doc"]["home"]
    p = snapshot["doc"]["pages"][pid]
    p["title"] = "Q4 集群月报"
    item = api.make_block("text", "本季度线上故障次数从 13 次下降至两次。")
    p["blocks"] = [item, api.make_block("text", "本地收藏的邮票。")]
    commit(c, snapshot, {pid: p})
    answer = request(c, "generate", search=True, pages=[pid], prompt="Q4 线上故障减少了几次")[-1]["finished"]
    assert answer["citations"] == [dict(page=pid, block=item["id"], number=1)]
    calls = site.test_model_requests() if hasattr(site, "test_model_requests") else [r[3] for r in site.mock.calls]
    payload = json.dumps(json.loads(calls[-1]), ensure_ascii=False)
    assert "Q4 集群月报" in payload and "下降至两次" in payload and "本地收藏的邮票" not in payload


def test_short_question_can_match_a_title_and_a_later_authorized_block():
    doc = fixture()
    page = dict(id="floor", title="实木地板防潮保养与划痕修补", blocks=[
        dict(id="first", html="实木地板怕干裂，保持室内湿度适宜。"),
        dict(id="care", html="日常拖地务必拧干拖布，轻微划痕可以用同色蜡笔填平。"),
    ])
    hits = retrieval.excerpts(doc, [], "地板划了咋修补", rows=[page])
    assert "care" in {hit["block"] for hit in hits[:5]}
    travel = dict(id="travel", title="日本旅行签证材料清单", blocks=[
        dict(id="intro", html="在职人员提交在职证明。"),
        dict(id="account", html="财力证明须提交近六个月银行活期流水。"),
    ])
    assert retrieval.excerpts(doc, [], "日本签证流水多少", rows=[travel])[0]["block"] == "account"
    doc["pages"]["travel"] = travel
    selected = dict(travel, blocks=[dict(id="allowed", html="图片要求是白底免冠证件照。")])
    assert not retrieval.excerpts(doc, ["travel"], "银行流水覆盖多少个月？", rows=[selected])


def test_exact_topic_retains_the_rule_after_an_intro_and_not_just_a_cross_reference():
    rows = [
        dict(id="manual", title="出差流程", blocks=[
            dict(id="intro", html="适用于各地办事处员工。"),
            dict(id="rule", html="每周二提交审批，单次超过 2000 元须申请复核。"),
        ]),
        dict(id="link", title="指南", blocks=[dict(id="ref", html="请查看出差流程。")]),
    ]
    hits = retrieval.excerpts(fixture(), [], "出差流程", rows=iter(rows), limit=2)
    assert [h["block"] for h in hits] == ["intro", "rule"]
    # Never follow the title back into an unprojected page.
    selected = [dict(rows[0], blocks=rows[0]["blocks"][:1])]
    assert [h["block"] for h in retrieval.excerpts(fixture(), [], "出差流程", rows=selected)] == ["intro"]


def test_distinct_rows_after_vector_budget_can_still_match_by_meaning(monkeypatch):
    monkeypatch.setattr(retrieval, "_VECTOR_CHARS", 1)
    rule = dict(id="taxi", html="夜间十点之后搭乘网约车返家可凭电子行程单据实报销，无需提前走特批流程。")
    intro = dict(id="intro", html="本周例会调整至周四上午，请各组代表准时参会。")
    for n in (0, 4):
        padding = [dict(id=f"filler-{j}", html=f"第{j}天，日常巡检会议已安排至下午，参会人下班前完成签到。" * 14)
                   for j in range(n)]
        rows = [dict(id="notice", title="通知汇总", blocks=[intro, *padding, rule])]
        hits = retrieval.excerpts(fixture(), [], "半夜打滴滴回家要找领导审批吗？", rows=iter(rows))
        assert hits and hits[0]["block"] == "taxi"
        assert not retrieval.excerpts(fixture(), [], "杭州苏州之间的列车票多少钱？", rows=iter(rows))


def _page(pid, title, *values):
    return {
        "id": pid,
        "title": title,
        "blocks": [{"id": f"{pid}_{n}", "html": text} for n, text in enumerate(values, 1)],
    }


def _blocks(rows, question, limit=12):
    # The caller's projection is the only source of truth, even for metadata.
    hits = retrieval.excerpts({"dbs": {}}, (), question, limit=limit, rows=iter(rows))
    return [hit["block"] for hit in hits]


def test_numbered_event_date_must_be_attached_to_the_requested_action():
    q = "文件 WB-113 的装订时间"
    good = _page("p", "记录", "文件编号为 WB-113，已于今年春季装订并送交审阅。")
    wrong = _page("z", "记录", "文件编号为 WB-1113，于去年秋天装订。")
    assert _blocks([wrong, good], q) == ["p_1"]
    assert _blocks([good], "WB-113 的装订日期") == ["p_1"]
    for text in ("装订于2026年4月。", "预计下周一装订。", "4月6日完成装订。", "装订定在周四。", "3月装订。"):
        assert _blocks([_page("a", "WB-113", text)], q) == ["a_1"]
    for text in ("装订并送交审阅。", "周四审阅，等待装订。", "明天再讨论装订。", "上周审阅。装订要加封条。",
                 "WB-114 周二装订。", "请确认装订费用，周三再议。", "今年夏天装运，计划重新装订。"):
        assert not _blocks([_page("a", "WB-113", text)], q)
    assert not _blocks([wrong], q)
    assert not _blocks([good], "文件 WB-113 的装订地点")
    assert not _blocks([good], "文件 WB-113 的装订价格")
    assert not _blocks([good], "2025 年文件 WB-113 的装订日期")
    assert not _blocks([good], q + "，排除送交审阅")
    assert not _blocks([_page("b", "记录", "WB-113 等待确认，WB-114 周二装订。")], q)


def test_calendar_scope_combines_visible_title_and_paragraph_without_crossing_dates():
    pages = [
        _page("a", "蓝桥 2025 年第一季度会议", "2月5日安排宣讲。", "3月22日校对名单。"),
        _page("b", "蓝桥 2026 年第一季度会议", "2月5日安排宣讲。", "3月23日校对名单。", "嘉宾名单未确认。"),
        _page("d", "蓝桥 2026 年第二季度会议", "4月8日举行彩排。", "5月1日正式提交名单。"),
    ]
    assert _blocks(pages, "蓝桥 2026 年 2 月 5 日安排") == ["b_1"]
    assert _blocks(pages, "蓝桥 2026 年第一季度会议谁校对名单？")[0] == "b_2"
    assert set(_blocks(pages, "蓝桥 2026年2月12日至4月10日有哪些安排")) == {"b_2", "d_1"}
    assert not _blocks(pages, "蓝桥 2026年第四季度名单")
    assert not _blocks(pages, "蓝桥 2026年2月6日安排")


def test_calendar_query_keeps_the_activity_when_an_optional_suffix_is_missing():
    entries = [
        _page("a", "楼层工作记录", "东区的周末清洁已完成。", "前台周末维修安排已确定。"),
        _page("b", "其他记录", "东区的周一清洁还没完成。"),
    ]
    for suffix in ("安排", "计划", "记录"):
        assert _blocks(entries, f"周末有哪些清洁{suffix}？") == ["a_1"]
    assert not _blocks(entries, "周末有哪些供暖安排？")


def test_polarity_applies_to_the_asked_action_and_not_to_a_yes_no_question():
    pages = [
        _page("a", "柚子计划", "装箱已经完成。", "班车尚未完成预订。", "出行名单已完成。", "灯具检修还没做完。"),
        _page("b", "白梨计划", "采购清单未完成。"),
    ]
    assert set(_blocks(pages, "柚子计划还有哪些没做完的？")) == {"a_2", "a_4"}
    assert set(_blocks(pages, "柚子计划已完成的事项")) == {"a_1", "a_3"}
    assert set(_blocks(pages, "排除白梨计划，哪些任务未完成？")) == {"a_2", "a_4"}
    assert _blocks(pages, "柚子计划班车已经完成预订了吗？")[0] == "a_2"
    rules = [_page("c", "场地规则", "茶室禁止饮食，允许拍照。", "露台可饮食，禁止拍摄。")]
    assert _blocks(rules, "哪些地方可以拍摄？") == ["c_1"]
    assert _blocks(rules, "哪些地方不允许拍照？") == ["c_2"]


def test_code_slots_and_missing_facts_are_checked_even_without_the_model(monkeypatch):
    rows = [
        _page("a", "仓库 RFID-12", "前台管理现有 12 件雨具。", "仓库楼层设计图交给王娜。", "入口有 2 台屏幕。"),
        _page("b", "仓库 RFID-13", "前台管理现有 12 件雨具。", "仓库楼层设计图交给王燕。", "入口有 2 台屏幕。"),
        _page("c", "管理公告", "RFID-12 借用公告。", "RFID-13 借用公告。", "RFID-130 楼层图交给管理员。"),
    ]
    for _ in range(2):
        assert set(_blocks(rows, "RFID-12 和 RFID-13 仓库楼层设计图分别给谁？", 2)) == {"a_2", "b_2"}
        assert _blocks(rows, "RFID-12前台还有多少件雨具？") == ["a_1"]
        assert not _blocks(rows, "RFID-12 的打印机费用多少钱？")
        assert not _blocks(rows, "RFID-12 有多少个电池？")
        assert not _blocks(rows, "RFID-12 的电池在哪里换？")
        assert not _blocks(rows, "《借用手续》的作者是谁？")
        monkeypatch.setattr(semantic, "vocabulary", dict)


def _snapshot(version, *paragraphs):
    page = _page("sv1" + "a" * 32 + f"xyz{version}", f"青松观察笔记 · v{version}")
    page["blocks"] = [
        {"id": "sclink" + "0" * 64, "type": "text", "html": "青松观察笔记 · 书签标记"},
        {"id": "scmeta" + "1" * 64, "type": "callout", "html": f"v{version} · 2026-12-01T00:00:00Z · 123456"},
        {"id": "scpara" + "2" * 64, "type": "h1", "html": "青松观察笔记"},
        *[{"id": "scpara" + str(i) * 64, "type": "text", "html": text} for i, text in enumerate(paragraphs, 3)],
    ]
    return page


def test_source_paragraph_and_personal_annotation_never_inherit_each_others_provenance():
    old = _snapshot(1, "春天针叶呈暗绿色。", "五月份可见红色幼果。")
    new = _snapshot(2, "青松冬季覆盖薄雪。", "今年三月针叶呈浅绿色。")
    para = new["blocks"][-1]
    notes = _page("sn1" + "a" * 32 + "xyz", "青松观察笔记 · 批注")
    notes["blocks"] = [
        {"id": "sclog" + "e" * 64, "type": "callout", "html": "点击段落链接可查看对应版本的原文。"},
        {
            "id": "sccite" + "f" * 64,
            "type": "text",
            "html": f'<a href="#/{new["id"]}?block={para["id"]}">青松观察笔记 · v2</a> · 第 2 段',
        },
        {"id": "copy", "type": "quote", "html": para["html"]},
        {"id": "comment", "type": "text", "html": "个人判断是温度升高。"},
    ]
    pages = [old, new, notes]
    query = "v2 原文针叶什么颜色"
    hits = retrieval.excerpts({"dbs": {}}, (), query, rows=iter(pages))
    assert hits == [
        {"page": new["id"], "title": new["title"], "text": para["html"], "block": para["id"], "number": 1}
    ]
    assert retrieval.materials(hits, query) == {
        "片段": [{"title": new["title"], "text": para["html"], "number": 1}]
    }
    assert _blocks(pages, "我的批注") == ["comment"]
    assert _blocks(pages, "青松观察笔记的批注") == ["comment"]
    assert _blocks(pages, "v2 什么时候抓取") == [new["blocks"][1]["id"]]
    assert not _blocks([dict(new, blocks=[para])], "v2 采集时间")
    assert not _blocks([notes], query)
    assert not _blocks([new], "v2 真菌种类有哪些")
    assert _blocks([dict(new, blocks=new["blocks"][2:3])], "青松观察笔记") == [new["blocks"][2]["id"]]
    unrelated = _page("plain", "无出处的记录", para["html"])
    plain = retrieval.excerpts({"dbs": {}}, (), "针叶", rows=[unrelated])
    assert retrieval.materials(plain, "针叶") == {"片段": [{"text": para["html"], "number": 1}]}


def test_source_selection_in_chat_omits_headers_and_rejects_another_version(models):
    _, c, site, _ = models
    snapshot = post(c, "sync")
    source = _snapshot(2, "青松冬季覆盖薄雪。", "今年三月针叶呈浅绿色。")
    page = {**api.make_page(source["title"]), **source, "locked": True}
    pid = page["id"]
    commit(c, snapshot, {pid: page})
    args = {"search": True, "pages": [pid]}
    answer = request(c, "generate", prompt="v2 原文针叶什么颜色", **args)[-1]["finished"]
    assert answer["citations"] == [{"page": pid, "block": page["blocks"][-1]["id"], "number": 1}]
    calls = site.test_model_requests() if hasattr(site, "test_model_requests") else [r[3] for r in site.mock.calls]
    payload = json.dumps(json.loads(calls[-1]), ensure_ascii=False)
    assert page["title"] in payload and "浅绿色" in payload
    assert "书签标记" not in payload and "冬季覆盖薄雪" not in payload and "2026-12-01" not in payload
    request(c, "generate", 422, prompt="v3 原文针叶什么颜色", **args)


def test_split_corrections_outweigh_an_old_combined_statement_and_keep_their_own_citations():
    old = _page(
        "a",
        "绣川剧社 · 旧版演出手册",
        "绣川剧社年度演出的进场口为西门，集合地点为云棚。",
        "年度演出的进场口和集合地点按原计划沿用。",
    )
    new = _page("b", "绣川剧社 · 调整通知", "进场口改为东门。", "后勤备餐数量不变。", "集合地点调整到银杏林。")
    unrelated = _page("c", "碧潮剧社 · 最新演出手册", "进场口为北门。", "集合地点调整到樱花园。")
    query = "绣川剧社演出最终的进场口和集合地点分别在哪？"
    for pages in ([old, new, unrelated], [unrelated, new, old]):
        hits = retrieval.excerpts({"dbs": {}}, (), query, limit=2, rows=iter(pages))
        assert {x["block"] for x in hits} == {"b_1", "b_3"}
        assert all(h["page"] == "b" for h in hits)
        material = retrieval.materials(hits, query)["片段"]
        assert {m["text"] for m in material} == {"进场口改为东门。", "集合地点调整到银杏林。"}
        assert all(m["title"] == new["title"] for m in material)
    visible = {**new, "blocks": new["blocks"][:1]}
    assert _blocks([visible], query) == ["b_1"]


def test_dates_under_review_are_hints_but_explicit_date_lookups_stay_strict():
    pages = [
        _page("a", "望江自行车赛旧日程", "望江自行车赛报名截止日期是 2026 年 4 月 6 日。"),
        _page("b", "望江自行车赛更正公告", "考虑场地维护，报名截止时间调整为 4 月 12 日。"),
        _page("c", "望江马拉松更正公告", "报名截止时间调整为 4 月 7 日。"),
    ]
    assert _blocks(pages, "望江自行车赛报名截止日期是否仍为 2026 年 4 月 6 日？现在改到哪天？") == ["b_1", "a_1"]
    assert _blocks(pages, "望江自行车赛 4月6日的报名截止时间") == ["a_1"]
    assert not _blocks(pages, "望江自行车赛 4月21日的报名截止时间")
    assert not _blocks(pages[1:], "望江自行车赛 4月6日的报名截止时间")


def test_single_code_can_support_following_facts_or_an_explicit_denial_but_never_other_entities():
    stock = _page(
        "a",
        "南区耗材清单",
        "MK-19 标记纸的默认产地为海港。",
        "替补厂家的地址是新丰街 31 号。",
        "批发价未公示，运输费用另询。",
        "MK-20 另有约定。",
        "替补厂家批发价是每包 2 元。",
    )
    other = _page("b", "化验记录", "MK-19 的样品需以清水稀释。", "化验费用由值班人员垫付。")
    prompt = "MK-19 的替补厂家批发价是多少？"
    assert _blocks([stock, other], prompt) == ["a_3", "a_2"]
    assert _blocks([stock, other], "MK-20 的替补厂家批发价是多少？") == ["a_5"]
    assert not _blocks([{**stock, "blocks": stock["blocks"][1:]}], prompt)
    assert not _blocks([other], prompt)
    assert not _blocks([stock], "MK-19 的发电机多少钱？")


def test_identifier_context_stops_at_headings_ambiguous_codes_and_page_boundaries():
    rows = [
        _page("a", "收费说明", "WT-22 是大教室。", "其他教室", "票价为每人 40 元。"),
        _page("b", "团体票", "WT-22 和 WT-23 均可使用。", "票价为每人 20 元。"),
        _page("c", "收费说明", "票价为每人 10 元。"),
    ]
    rows[0]["blocks"][1]["type"] = "h2"
    assert not _blocks(rows, "WT-22 的票价是多少？")
    price = _page("d", "单人票", "WT-21 大厅。", "票价是每人 30 元。", "WT-22 展厅。", "票价是每人 30 元。")
    assert _blocks([price], "WT-22 的票价？") == ["d_4"]
    assert set(_blocks([price], "WT-22 和 WT-21 的票价分别是多少？", 2)) == {"d_2", "d_4"}


def test_implicit_reference_matches_exactly_one_authorized_fact_even_in_reverse_input_order():
    assigned = _page("owner", "白塔露天剧场本周交接", "本周演出协调人是蒋琴。")
    office = _page("desk", "楼内工位表", "蒋琴常驻二号楼 406 室。", "蒋琴妍常驻六号楼 503 室。")
    ambiguous = _page("other", "新楼工位", "蒋琴常驻三号楼 507 室。")
    question = "白塔露天剧场本周的协调人是谁，在哪个房间可以找到她？"
    for order in ([assigned, office], [office, assigned]):
        assert _blocks(order, question, 2) == ["owner_1", "desk_1"]
    assert "desk_1" not in _blocks([office, ambiguous, assigned], question)
    assert "desk_1" not in _blocks([office, assigned], question.replace("剧场", "影院"))
    selected = {**office, "blocks": office["blocks"][1:]}
    doc = {"pages": {"desk": office}, "dbs": {}}
    hits = retrieval.excerpts(doc, ["desk"], question, rows=iter([assigned, selected]))
    assert not any(h["page"] == "desk" for h in hits)


def test_exact_bridge_uses_only_projected_titles_and_excludes_confusable_identifiers():
    doc = {"dbs": {}}
    note = _page("booking", "松石画展项目组", "本展的承办方为山海艺廊。")
    destination = _page("gallery", "山海艺廊", "联系邮箱是 hello@example.invalid。", "内部排班未选入。")
    question = "松石画展承办方的邮箱是什么？"
    hits = retrieval.excerpts(doc, (), question, rows=[note, destination])
    assert [h["block"] for h in hits[:2]] == ["booking_1", "gallery_1"]
    material = retrieval.materials(hits, question)["片段"]
    assert material[1] == {"title": "山海艺廊", "number": 2, "text": "联系邮箱是 hello@example.invalid。"}
    assert "排班" not in str(material)
    order = _page("order", "竹园走廊维修", "维修派单编号为 YH-70。")
    schedule = _page("schedule", "施工周期登记", "YH-70 预计工期四天。", "YH-700 预计七个工作日。")
    query = "竹园走廊维修要几天，查一下对应工单"
    assert _blocks([schedule, order], query, 2) == ["order_1", "schedule_1"]
    assert "schedule_2" not in _blocks([order, {**schedule, "blocks": schedule["blocks"][1:]}], query)


def test_cross_page_search_in_chat_never_reuses_previously_authorized_contacts(models):
    _, client, site, _ = models
    state = post(client, "sync")
    pid = state["doc"]["home"]
    page = state["doc"]["pages"][pid]
    page["title"] = "松石画展项目组"
    page["blocks"] = [api.make_block("text", "本展的承办方为山海艺廊。")]
    gallery = api.make_page("山海艺廊")
    gallery["blocks"] = [
        api.make_block("text", "联系邮箱是 hello@example.invalid。"),
        api.make_block("text", "日常照明时间分为冬季和夏季。"),
    ]
    commit(client, state, {pid: page, gallery["id"]: gallery})
    question = "松石画展承办方的邮箱是什么？"

    def ask(pages):
        response = request(client, "generate", prompt=question, pages=pages, search=True)[-1]["finished"]
        calls = (
            site.test_model_requests() if hasattr(site, "test_model_requests") else [r[3] for r in site.mock.calls]
        )
        return response["citations"], json.dumps(json.loads(calls[-1]), ensure_ascii=False)

    both = [gallery["id"], pid]
    refs, data = ask(both)
    assert [(x["page"], x["block"]) for x in refs] == [
        (pid, page["blocks"][0]["id"]),
        (gallery["id"], gallery["blocks"][0]["id"]),
    ]
    assert "hello@example.invalid" in data and "日常照明" not in data
    refs, data = ask([pid])
    assert [x["page"] for x in refs] == [pid] and "hello@example.invalid" not in data
    post(client, "ai-policy", page=gallery["id"], deny=True)
    request(client, "generate", 403, prompt=question, pages=both, search=True)


def test_revised_attachments_under_a_short_project_name_do_not_mix_similar_products():
    old = _page("a", "白帆站台早期设计书", "白帆站台的检票口和候车点分别是北侧和一楼。")
    changed = _page("b", "白帆项目 · 复核纪要", "值班安排保持不变。", "候车点改到二楼。", "检票口调整为南侧。")
    other = _page("c", "白帆航站楼 · 复核纪要", "白帆航站楼候车点调整到三楼，检票口改到东侧。")
    request = "白帆站台最新的检票口和候车点分别在哪？"
    for rows in ([old, changed, other], [other, changed, old]):
        assert set(_blocks(rows, request, 2)) == {"b_2", "b_3"}
        assert "c_1" not in _blocks(rows, request)
    assert _blocks([old, other], request) == ["a_1"]
    assert set(_blocks([changed, other], request, 2)) == {"b_2", "b_3"}
    exact = _page("d", "白帆站台变更通知", "候车点改到长廊，检票口调整为西侧。")
    assert _blocks([old, other, changed, exact], request, 1) == ["d_1"]


def test_final_specs_are_not_suppressed_by_a_more_literal_title_on_the_draft():
    pages = [
        _page("a", "晨露调光灯 · 草案", "晨露调光灯亮度为 300 流明，显色指数为 90。"),
        _page("b", "晨露模组 定型结论", "亮度 500 流明。", "显色指数为 96。"),
        _page("c", "晚霞模组 定型结论", "亮度 700 流明，显色指数为 97。"),
    ]
    assert set(_blocks(pages, "晨露调光灯最终亮度和显色指数是多少？", 2)) == {"b_1", "b_2"}


def test_asking_for_two_properties_of_a_code_does_not_prefer_incidental_meeting_decisions():
    rows = [
        _page("a", "材料台账", "NH-113 需冷藏。", "储存温度为 5℃。", "保质期为 28 天。"),
        _page("b", "后勤评审决议", "NH-113 的温度计采购和安装工作顺延。"),
    ]
    for order in (rows, rows[::-1]):
        assert set(_blocks(order, "NH-113 储存温度和保质期是多少？", 2)) == {"a_2", "a_3"}


def test_collection_reference_keeps_the_recipient_and_asset_identifier_exact():
    source = _page("a", "小河队借出单", "小河队领取的照明设备编号是 EX-71。")
    dest = _page("b", "设备归还位置", "EX-71 应归还到北柜。", "EX-710 应归还到南柜。")
    prompt = "小河队领用的设备应该去哪里归还？"
    assert _blocks([dest, source], prompt, 2) == ["a_1", "b_1"]
    assert "b_1" not in _blocks([dest, source], prompt.replace("小河队", "小荷队"))


def test_an_identifier_selects_the_assignment_and_the_requested_role_selects_the_contact():
    order = _page("a", "交接单", "SF-72 的经办人是季云，接待人为宋露。")
    desk = _page("b", "季云 · 联系卡", "办公分机为 3036。", "邮寄地址为园区三号楼。")
    other = _page("c", "接待处", "宋露 分机 9968。", "季云冬 分机 3078。")
    question = "工单 SF-72 的经办人办公分机是多少？"
    for rows in ([order, desk, other], [other, desk, order]):
        hits = retrieval.excerpts({"dbs": {}}, (), question, 2, rows=iter(rows))
        assert [h["block"] for h in hits] == ["a_1", "b_1"]
        material = retrieval.materials(hits, question)["片段"]
        assert material[1] == {"title": desk["title"], "text": "办公分机为 3036。", "number": 2}
    assert "b_1" not in _blocks([order, desk], question.replace("SF-72", "SF-7"))
    assert "b_1" not in _blocks([order, desk], question.replace("经办人", "接待人"))
    assert "b_1" not in _blocks([order, desk], question.replace("分机", "邮箱"))
    assert "b_1" not in _blocks([order, desk], "只看选中这段，" + question)
    assert "b_1" not in _blocks([order, desk], question, 1)


def test_split_labels_retain_the_actual_locators_with_no_gap_heading_or_lane_crossing():
    seed = _page("a", "海棠社外联", "协调人：", "应夏")
    roster = _page("b", "联系表", "应夏", "分机 8102。")
    roster["blocks"][0]["type"] = "h2"
    q = "海棠社的协调人的分机是多少？"
    assert _blocks([roster, seed], q, 4) == ["a_1", "a_2", "b_1", "b_2"]
    assert "b_2" not in _blocks([roster, seed], q, 2)
    for gap in ({"type": "h2", "html": "另一个人"}, {"type": "file", "html": ""}):
        rows = [roster["blocks"][0], dict(id="gap", **gap), roster["blocks"][1]]
        assert "b_2" not in _blocks([seed, {**roster, "blocks": rows}], q)
    for side, b in enumerate(roster["blocks"]):
        b.update(columns="outer", side=0, columnPath=[{"id": "inner", "side": side}])
    assert "b_2" not in _blocks([seed, roster], q)
    # The unfiltered backing document must never supply the missing name.
    doc = {"pages": {"b": roster}, "dbs": {}}
    hits = retrieval.excerpts(doc, ["b"], q, rows=iter([seed, {**roster, "blocks": roster["blocks"][1:]}]))
    assert not any(h["page"] == "b" for h in hits)


def test_complementary_attributes_keep_distinct_sources_and_refuse_duplicate_assignments(monkeypatch):
    seed = _page("a", "石湖印染体验课", "联系人为赵林。")
    phone = _page("b", "通讯表", "赵林，电话 18000001123。")
    room = _page("c", "座位表", "赵林，工位为西厅 32 号。")
    another = _page("d", "其他通讯表", "赵林，电话 18000002234。")
    q = "石湖印染体验课联系人是谁，电话和工位分别是什么？"
    for model in (True, False):
        if not model:
            monkeypatch.setattr(semantic, "encode", lambda *_: None)
        for rows in ([seed, room, phone], [phone, room, seed]):
            assert _blocks(rows, q, 3) == ["a_1", "b_1", "c_1"]
        result = _blocks([seed, phone, room, another], q)
        assert "b_1" not in result and "d_1" not in result
        denied = _page("a", seed["title"], "联系人尚未指定，备选人是赵林。")
        assert "b_1" not in _blocks([denied, phone], q)


def test_code_flow_does_not_reuse_missing_or_ambiguous_evidence():
    source = _page("a", "登记表", "PL-30 领取的物品编号为 SC-206。")
    target = _page("b", "归还地点", "SC-206", "归还至湖边柜台。", "SC-2067 归还至二号柜。")
    query = "PL-30 领用的物品去哪里归还？"
    assert _blocks([target, source], query, 3) == ["a_1", "b_1", "b_2"]
    assert "b_2" not in _blocks([target, source], "只在原文中查看" + query)
    snapshot = {**target, "id": "sv1" + "8" * 48}
    assert "b_2" not in _blocks([snapshot, source], query)
    assert "b_2" not in _blocks([source], query)
    ambiguous = _page("a", "登记表", "PL-30 领用的物品编号为 SC-206、SC-207。")
    assert "b_2" not in _blocks([target, ambiguous], query)
    common = _page("x", "其他记录", *[f"EE-{i} 归还至西门。" for i in range(256)])
    assert "b_2" not in _blocks([target, source, common], query)


def test_a_project_location_is_not_its_owners_address_and_people_in_different_clauses_are_separate():
    seed = _page("a", "外联任务", "QF-53 的负责人是安岚。")
    desk = _page("b", "安岚", "办公室在五楼 515 室。")
    question = "QF-53 的负责人在哪里办公？"
    assert _blocks([seed, desk], question, 2) == ["a_1", "b_1"]
    assert "b_1" not in _blocks([seed, desk], "项目编号 QF-53 的地址在哪？")
    stale = _page("a", "外联任务", "QF-53 的前任负责人是安岚。")
    assert "b_1" not in _blocks([stale, desk], question)
    for text in ("安岚正在外地，刘谦的办公室在 523 室。", "安岚的同事刘谦常驻 523 室。"):
        assert "b_1" not in _blocks([seed, _page("b", "办公室", text)], question)
    other = _page("b", "安岚", "刘谦", "办公室位于 523 室。")
    other["blocks"][0]["type"] = "h2"
    assert "b_2" not in _blocks([seed, other], question)
    duplicate = _page("c", "安岚", "电话 13900001234。")
    assert _blocks([seed, desk, duplicate], "QF-53 的负责人的电话和办公室在哪？") == ["a_1"]


def test_numbered_chat_search_limits_evidence_to_the_current_selection(models):
    _, client, site, _ = models
    owner = api.make_page("受理信息", markdown="ZB-103 的申请人是蒋陆。")
    contact = api.make_page("蒋陆", markdown="联系邮箱 jiang@example.invalid。")
    commit(client, post(client, "sync"), {p["id"]: p for p in (owner, contact)})
    args = {"search": True, "prompt": "ZB-103 的申请人是谁，邮箱是什么？"}

    def ask(pages):
        reply = request(client, "generate", pages=pages, **args)[-1]["finished"]
        calls = site.test_model_requests() if hasattr(site, "test_model_requests") else [r[3] for r in site.mock.calls]
        return [x["page"] for x in reply["citations"]], json.dumps(json.loads(calls[-1]), ensure_ascii=False)

    both = [owner["id"], contact["id"]]
    pages, data = ask(both)
    assert pages == both and "jiang@example.invalid" in data
    pages, data = ask([owner["id"]])
    assert pages == [owner["id"]] and "jiang@example.invalid" not in data
    post(client, "ai-policy", page=contact["id"], deny=True)
    request(client, "generate", status=403, pages=both, **args)


def test_named_assignment_suffix_and_multiple_card_fields_use_one_explicit_name():
    card = _page("b", "活动中心职员信息", "姓名：游安宁", "电话：18000000031", "邮箱：an@example.invalid", "办公地点：上河楼 219 室")
    question = "工单 CM-418 的负责人是谁，电话和办公地点是什么？"
    for suffix in ("担任", "出任", "兼任"):
        source = _page("a", "制作安排", f"CM-418 负责人由游安宁{suffix}。")
        assert _blocks([source, card], question, 5) == ["a_1", "b_1", "b_2", "b_4"]
        assert _blocks([card, source], "CM-418 的负责人办公地点在哪？", 3) == ["a_1", "b_1", "b_4"]


def test_card_scope_stops_on_a_new_record_unrelated_block_heading_or_column():
    source = _page("a", "制作安排", "CM-418 负责人是游安宁。")
    card = _page("b", "活动中心", "姓名：游安宁", "分机：8901", "办公地点：上河楼 219 室")
    q = "CM-418 的负责人办公地点在哪？"
    assert _blocks([source, card], q, 3) == ["a_1", "b_1", "b_3"]
    for boundary in ({"html": "姓名：顾宁"}, {"html": "会议记录"}, {"html": "", "type": "file"},
                     {"html": "电话：13800000555", "type": "h2"}):
        rows = card["blocks"][:2] + [dict(id="gap", **boundary), card["blocks"][2]]
        assert "b_3" not in _blocks([source, {**card, "blocks": rows}], q)
    assert "b_3" not in _blocks([source, {**card, "blocks": card["blocks"][1:]}], q)
    card["blocks"][2].update(columns="outer", side=1)
    assert "b_3" not in _blocks([source, card], q)


def test_current_role_links_only_the_new_holder_and_the_selected_contact_fields(monkeypatch):
    initial = _page("a", "原定排班", "松岳画社由傅冬协调。")
    change = _page("b", "分工通知", "现行方案将松岳画社协调人改为柯竹。")
    former = _page("c", "个人通联", "傅冬，分机 3106。")
    current = _page("d", "名录", "姓名：柯竹", "电话：6210", "邮箱：ke@example.invalid", "工位：三层 312 室")
    similar = _page("e", "名录", "柯竹青，电话 3094。")
    pages = [initial, change, former, current, similar]
    q = "松岳画社最新协调人的联系电话和工位是什么？"
    for local in (True, False):
        if not local:
            monkeypatch.setattr(semantic, "encode", lambda *_: None)
        for ordered in (pages, pages[::-1]):
            assert _blocks(ordered, q, 4) == ["b_1", "d_1", "d_2", "d_4"]
            assert _blocks(ordered, q, 2) == ["b_1"]
            assert _blocks(ordered, "松岳画社的现任协调人的邮箱是什么？") == ["b_1", "d_1", "d_3"]


def test_revision_precedence_must_be_explicit_and_not_be_withdrawn():
    old = _page("prev", "通告", "山麓巡检队现行负责人为纪空。")
    new = _page("cur", "记录", "山麓巡检队负责人从纪空变更为姚立。")
    phone = _page("card", "通讯表", "姓名：纪空，电话：3662。", "姓名：姚立，电话：5382。")
    q = "调整后，山麓巡检队负责人的电话是多少？"
    for rows in ([old, phone, new], [new, phone, old]):
        assert _blocks(rows, q) == ["cur_1", "card_2"]
        for veto in ("山麓巡检队现行负责人为宋紫。", "撤销山麓巡检队负责人任命。", "山麓巡检队负责人调整暂不生效。"):
            reject = _page("x", "决定", veto)
            for pages in ([*rows, reject], [reject, *rows]):
                assert not any(b.startswith("card_") for b in _blocks(pages, q))
    for notice in (
        _page("p", "通告", "计划将山麓巡检队负责人改为姚立。"),
        _page("p", "通告", "山麓巡检队负责人改为姚立。上述任命已撤回。"),
        _page("p", "通告", "山麓巡检队负责人改为姚立。", "本次变更已取消。"),
        _page("p", "旧版", "山麓巡检队负责人由姚立担任。"),
        _page("p", "最新排班", "山麓巡检队负责人为姚立、纪空。"),
    ):
        assert not any(b.startswith("card_") for b in _blocks([phone, notice], q))


def test_current_contact_requires_exact_role_identifier_and_one_unambiguous_card():
    note = _page("r", "受理单", "JG-219 经办人改为苗康，接待人是杨前。")
    card = _page("m", "苗康", "办公分机 2718。")
    other = _page("o", "杨前", "办公分机 6112。")
    q = "JG-219 现行经办人的分机是多少？"
    assert _blocks([other, note, card], q) == ["r_1", "m_1"]
    for ask in (q.replace("219", "21"), q.replace("经办人", "审批人"), "只看选中段，" + q):
        assert "m_1" not in _blocks([note, card], ask)
    for ambiguous in (
        [card, _page("z", "苗康", "邮箱：other@example.invalid")],
        [_page("m", "通讯表", "姓名：苗康", "分机：2718", "姓名：苗康", "邮箱：m@example.invalid")],
        [_page("m", "苗康", "姓名：杨前", "办公分机 6112。")],
        [_page("m", "通讯表", "姓名：苗康 / 姓名：杨前 / 分机：6112。")],
        [_page("m", "旧版通讯录", "苗康，分机 9837。")],
    ):
        assert _blocks([note, *ambiguous], q) == ["r_1"]
    conflict = _page("x", "变更", "JG-219 和 JG-218 的经办人改为苗康。")
    assert "m_1" not in _blocks([conflict, card], q)


def test_split_revision_uses_only_visible_adjacent_anchors_and_preserves_titles():
    note = _page("r", "榆林苗圃的最新安排", "签收人：", "孟葵")
    card = _page("m", "孟葵", "办公电话：7781。")
    q = "榆林苗圃现行签收人的电话？"
    hits = retrieval.excerpts({"dbs": {}}, (), q, 3, rows=iter([card, note]))
    assert [h["block"] for h in hits] == ["r_1", "r_2", "m_1"]
    evidence = retrieval.materials(hits, q)["片段"]
    assert evidence[0]["title"] == note["title"] and evidence[2]["title"] == card["title"]
    assert "m_1" not in _blocks([note, card], q, 2)
    for extra in ({"type": "h2"}, {"columns": "pair", "side": 1}):
        broken = {**note, "blocks": [note["blocks"][0], {**note["blocks"][1], **extra}]}
        assert "m_1" not in _blocks([broken, card], q)
    doc = {"pages": {"r": note, "m": card}, "dbs": {}}
    selected = {**note, "blocks": note["blocks"][:1]}
    hits = retrieval.excerpts(doc, ["r", "m"], q, rows=iter([selected, card]))
    assert not any(h["page"] == "m" for h in hits)


def test_chat_current_role_never_keeps_a_contact_after_authorization_changes(models):
    _, client, site, _ = models
    old = api.make_page("初始排班", markdown="紫荆温室负责人是辛凡。")
    owner = api.make_page("通知", markdown="紫荆温室改由高昊负责。")
    contact = api.make_page("高昊", markdown="邮箱：hao@example.invalid。")
    other = api.make_page("辛凡", markdown="邮箱：old@example.invalid。")
    pages = {p["id"]: p for p in (other, old, contact, owner)}
    commit(client, post(client, "sync"), pages)
    args = {"search": True, "prompt": "紫荆温室最新负责人的邮箱是什么？"}

    def ask(ids):
        answer = request(client, "generate", pages=ids, **args)[-1]["finished"]
        calls = site.test_model_requests() if hasattr(site, "test_model_requests") else [r[3] for r in site.mock.calls]
        return [c["page"] for c in answer["citations"]], json.dumps(json.loads(calls[-1]), ensure_ascii=False)

    selected, text = ask(list(pages))
    assert selected == [owner["id"], contact["id"]]
    assert "hao@example.invalid" in text and "old@example.invalid" not in text
    selected, text = ask([owner["id"], other["id"], old["id"]])
    assert selected == [owner["id"]] and "example.invalid" not in text
    post(client, "ai-policy", page=contact["id"], deny=True)
    request(client, "generate", status=403, pages=list(pages), **args)
    post(client, "ai-policy", page=contact["id"], deny=False)
    assert ask(list(pages))[0] == [owner["id"], contact["id"]]


def test_current_assignment_checks_all_visible_withdrawals_in_either_page_order():
    q = "南桥画社现任负责人的电话是多少？"
    changed = "南桥画社负责人由程北改为甘云。"
    card = _page("d", "通讯表", "姓名：甘云", "办公电话：8612")
    appointment = _page("n", "调整公告", changed)
    for pages in (
        [_page("n", "调整公告", changed, "6 月 8 日补充：上述任命已撤回。")],
        [_page("n", "调整公告", "上述任命已撤回。", changed)],
        [appointment, _page("x", "补充通知", "南桥画社本次任命已撤回。")],
        [appointment, _page("x", "南桥画社补充公告", "本次任命已撤销。")],
        [appointment, _page("x", "南桥画社补充公告", "6 月 8 日补充：该任命已撤回。")],
    ):
        for rows in ([*pages, card], [card, *reversed(pages)]):
            assert not any(block.startswith("d_") for block in _blocks(rows, q))
    unrelated = _page("x", "北湾画社补充公告", "北湾画社本次任命已撤销。")
    similar = _page("y", "南桥画社分馆", "南桥画社分馆本次任命已撤销。")
    assert _blocks([appointment, unrelated, similar, card], q) == ["n_1", "d_1", "d_2"]
    change = _page("n", "通知", "TG-25 经办人改为甘云。")
    q = "TG-25 最新经办人的电话？"
    assert "d_2" in _blocks([change, card, _page("x", "补充", "TG-251 本次任命已撤销。")], q)
    assert "d_2" not in _blocks([change, card, _page("x", "补充", "TG-25 本次任命已撤销。")], q)


def test_a_withdrawal_names_its_own_topic_in_a_shared_log_or_personnel_title():
    q = "墨云书社现任负责人的电话是多少？"
    entry = "墨云书社负责人由云和改为桑原。"
    card = _page("d", "通讯表", "姓名：桑原", "办公电话：8250")
    for order in ((entry, "晴湾书社本次任命已撤回。"), ("晴湾书社本次任命已撤回。", entry)):
        meeting = _page("m", "联合纪要", *order)
        assert "d_2" in _blocks([meeting, card], q)
    for title in ("墨云书社人事通知", "墨云书社的任免通知", "墨云书社人事公告"):
        announcement = _page("m", title, "2026年2月3日补充：本次任命已撤回。")
        changed = _page("x", "调整", entry)
        for rows in ([changed, announcement, card], [card, announcement, changed]):
            assert "d_2" not in _blocks(rows, q)
    for text in ("该任命尚未生效。", "备注：上述任命已撤销。", "墨云书社本次任命已撤回。", "上述书社本次任命已撤销。"):
        assert "d_2" not in _blocks([_page("m", "联合纪要", entry, text), card], q)
    similar = _page("m", "墨云书社分社人事通知", "该任命已撤销。")
    assert "d_2" in _blocks([_page("x", "调整", entry), similar, card], q)


def test_plan_in_a_proper_name_is_distinct_from_a_proposal():
    q = "青帆计划现任负责人的电话是多少？"
    card = _page("d", "通讯表", "姓名：桑原", "办公电话：8250")
    change = "青帆计划负责人由云和改为桑原。"
    for title in ("通知", "青帆计划通知"):
        assert "d_2" in _blocks([_page("n", title, change), card], q)
    for title, text in (("人员建议", change), ("通知", "青帆计划负责人计划改为桑原。"),
                        ("拟任", change), ("通知", "青帆计划负责人改为桑原。待核实。")):
        assert "d_2" not in _blocks([_page("n", title, text), card], q)


def test_generic_phone_can_cite_two_distinct_lines_from_one_unambiguous_card():
    q = "南桥画社现任负责人的电话是多少？"
    change = _page("n", "调整公告", "南桥画社负责人由程北改为甘云。")
    mobile, desk = "工作手机：6601", "办公座机：7702"
    for entries in ([mobile, desk], [desk, mobile]):
        card = _page("d", "通讯表", "姓名：甘云", *entries)
        assert _blocks([change, card], q) == ["n_1", "d_1", "d_2", "d_3"]
        assert _blocks([card, change], q, 3) == ["n_1"]
        for label, line in (("手机", mobile), ("座机", desk)):
            assert _blocks([card, change], q.replace("电话", label)) == [
                "n_1", "d_1", "d_" + str(entries.index(line) + 2),
            ]
    first = _page("d", "通讯表", "姓名：甘云", mobile)
    second = _page("e", "联络簿", "姓名：甘云", desk)
    assert _blocks([change, first, second], q) == ["n_1"]
    assert _blocks([change, _page("d", "通讯表", "姓名：甘云", mobile, "手机：9300", desk)], q) == ["n_1"]
    assert _blocks([change, _page("d", "通讯表", "姓名：甘云", desk, "姓名：白浩", mobile)], q) == [
        "n_1", "d_1", "d_2",
    ]


def test_chat_withdrawal_discards_directory_evidence_before_the_model_call(models):
    _, client, site, _ = models
    notice = api.make_page("变更", markdown="松鸣文社协调人改为石莹。")
    card = api.make_page("通讯表", markdown="姓名：石莹\n\n工作手机：4410\n\n办公座机：5510")
    revoked = api.make_page("松鸣文社补充公告", markdown="2026年2月8日补充：本次任命已撤回。")
    pages = {p["id"]: p for p in (notice, card, revoked)}
    commit(client, post(client, "sync"), pages)

    def calls():
        return site.test_model_requests() if hasattr(site, "test_model_requests") else [r[3] for r in site.mock.calls]

    base = [notice["id"], card["id"]]
    args = {"search": True, "prompt": "松鸣文社现任协调人的电话？"}
    event = request(client, "generate", pages=base, **args)[-1]["finished"]
    body = json.dumps(json.loads(calls()[-1]), ensure_ascii=False)
    assert {c["page"] for c in event["citations"]} == set(base)
    assert "4410" in body and "5510" in body
    before = len(calls())
    for ids in ([revoked["id"], *base], [*base, revoked["id"]]):
        request(client, "generate", pages=ids, status=422, **args)
        assert len(calls()) == before


def test_revised_phone_matches_one_exact_label_inside_one_named_card():
    update = _page("r", "人事通知", "桂树读书会的主持人改为江羽。")
    q = "桂树读书会现任主持人的电话是多少？"
    for order in (["分机：8812", "电话：6739"], ["电话：6739", "分机：8812"]):
        card = _page("card", "通讯表", "姓名：江羽", *order)
        line = "card_" + str(2 + order.index("电话：6739"))
        ext = "card_" + str(2 + order.index("分机：8812"))
        assert _blocks([update, card], q) == ["r_1", "card_1", line]
        assert _blocks([card, update], q.replace("电话", "分机")) == ["r_1", "card_1", ext]
        assert _blocks([card, update], q.replace("电话", "电话和分机")) == ["r_1", "card_1", ext, line]
    duplicate = _page("card", "通讯表", "姓名：江羽", "分机：8812", "电话：6739", "电话：6219")
    assert _blocks([update, duplicate], q) == ["r_1"]
    labeled = _page("card", "通讯表", "姓名：江羽", "办公分机：2185", "工作电话：6819")
    assert _blocks([update, labeled], q) == ["r_1", "card_1", "card_3"]
    competing = _page("card", "通讯表", "姓名：江羽", "工作电话：3946", "办公电话：6819")
    for lines in (competing["blocks"], [competing["blocks"][0], *reversed(competing["blocks"][1:])]):
        assert _blocks([update, {**competing, "blocks": lines}], q) == ["r_1"]
    split = _page("other", "通讯表", "姓名：江羽", "分机：8812")
    assert _blocks([update, card, split], q) == ["r_1"]


def test_related_material_needs_the_asked_object_and_an_unambiguous_property():
    q = "青溪花园使用的填料渗透系数是多少？"
    source = _page("a", "青溪花园", "填料采用海浪砂。")
    material = _page("b", "海浪砂", "渗透系数为 0.36。")
    other = _page("c", "海浪砂岩", "渗透系数为 0.81。")
    for rows in ([source, material, other], [other, material, source]):
        hits = retrieval.excerpts({"dbs": {}}, (), q, limit=5, rows=iter(rows))
        assert [h["block"] for h in hits] == ["a_1", "b_1"]
        assert retrieval.materials(hits, q)["片段"][1]["title"] == "海浪砂"
    for unrelated in ("填料不能使用海浪砂。", "地基采用海浪砂。", "填料采用红土，地基采用海浪砂。"):
        assert "b_1" not in _blocks([_page("a", source["title"], unrelated), material], q)
    twin = _page("c", "海浪砂", "渗透系数为 0.83。")
    assert not set(_blocks([source, material, twin], q)).intersection({"b_1", "c_1"})


def test_model_number_can_connect_two_distinct_properties_in_a_projected_stream(monkeypatch):
    source = _page("a", "石堤养护队", "选用水泵型号为 GQ-72。")
    power = _page("b", "机械手册", "GQ-72 额定功率为 200 瓦。", "GQ-720 额定功率为 800 瓦。")
    cycle = _page("c", "维修台账", "GQ-72 保养周期为六个月。")
    q = "石堤养护队使用的水泵型号、额定功率和保养周期分别是什么？"
    for enabled in (True, False):
        if not enabled:
            monkeypatch.setattr(semantic, "encode", lambda *_: None)
        for rows in ([source, cycle, power], [power, cycle, source]):
            assert set(_blocks(rows, q, 3)) == {"a_1", "b_1", "c_1"}
        assert not {"b_1", "c_1"}.intersection(_blocks([source], q))


def test_explicit_paragraph_reference_does_not_broaden_partial_selection_or_follow_a_namesake():
    q = "竹苑学校参考的安全手册规定的集合地点在哪里？"
    source = _page("a", "竹苑学校", '参考<a href="#/b?block=b_2" class="mention" data-ref="b">安全手册</a>。')
    target = _page("b", "安全手册", "集合地点为长廊。", "集合地点为东侧操场。")
    twin = _page("c", "安全手册", "集合地点为停车场。")
    assert _blocks([target, source, twin], q, 2) == ["a_1", "b_2"]
    doc = {"pages": {"b": target}, "dbs": {}}
    partial = {**target, "blocks": target["blocks"][:1]}
    hits = retrieval.excerpts(doc, ["b"], q, rows=iter([source, partial, twin]))
    assert all(hit["page"] == "a" for hit in hits)
    assert "c_1" not in _blocks([source, twin], q)


def test_two_pages_on_the_same_subject_can_each_supply_a_distinct_attribute():
    pages = [
        _page("a", "榕树艺术节购票", "儿童票价为 46 元。"),
        _page("b", "榕树艺术节参观须知", "寄存地点在二层。"),
        _page("c", "榕树艺术街参观须知", "寄存地点在五层。"),
    ]
    q = "榕树艺术节的儿童票价和寄存地点分别是什么？"
    assert _blocks(pages, q, 2) == ["a_1", "b_1"]
    assert _blocks(pages[::-1], q, 2) == ["a_1", "b_1"]


def test_cross_reference_requires_the_asked_object_and_a_current_statement():
    q = "山谷工厂指定的加热器额定功率是多少？"
    manual = _page("b", "BB-49", "额定功率为 34 瓦。")
    for text in ('除湿设备说明见<a href="#/b">除湿器手册</a>。', "已经撤回加热器型号 BB-49。"):
        assert "b_1" not in _blocks([_page("a", "山谷工厂", text), manual], q)
    wrong = _page("a", "山谷工厂", "山谷工厂指定的除湿器型号为 BB-49。")
    assert "b_1" not in _blocks([wrong, manual], q.replace("额定", "型号和额定"))
    source = _page("a", "山谷工厂", "加热器使用 BB-49。")
    for value in ("BB-48 的额定功率为 65 瓦。", "另一套设备的额定功率为 65 瓦。", "额定功率没有记录。"):
        assert "b_1" not in _blocks([source, _page("b", manual["title"], value)], q)


def test_projected_stream_filters_noise_before_budgeting_but_retains_late_conflicts(monkeypatch):
    monkeypatch.setattr(semantic, "encode", lambda *_: None)
    q = "山谷工厂采用的加热器额定功率是多少？"
    source = _page("a", "山谷工厂", "加热器采用火山炉。")
    manual = _page("b", "火山炉", "额定功率为 34 瓦。")
    bulk = _page("d", "公告", *["明天采用新的工作流程。", "架子高度是多少？", "访客登记簿。"] * 360)
    for rows in ([source, bulk, manual], [manual, bulk, source]):
        assert _blocks(rows, q, 2) == ["a_1", "b_1"]
    combined = {**source, "blocks": bulk["blocks"] + source["blocks"]}
    assert _blocks([manual, combined], q, 2) == ["a_1", "b_1"]
    for other in (
        _page("c", "火山炉", "额定功率为 82 瓦。"),
        _page("c", "火山炉", "使用说明另附。"),
        _page("c", "山谷工厂", "加热器采用棕榈炉。"),
    ):
        assert "b_1" not in _blocks([manual, source, bulk, other], q, 2)
    # More matches than the budget can prove. Defer to ordinary ranking,
    # instead of trusting the first entries and missing a late conflict.
    dense = _page("d", "新机型", *[f"额定功率为 {i} 瓦。" for i in range(275)])
    rows = [source, manual, dense, _page("c", "火山炉", "额定功率为 42 瓦。")]
    result = _blocks(rows, q, 2)
    monkeypatch.setattr(retrieval.Complement, "start", lambda *_: None)
    assert result == _blocks(rows, q, 2)


def test_material_search_in_chat_only_uses_a_projected_reference_and_rechecks_revocation(models):
    _, client, site, _ = models
    state = post(client, "sync")
    pid = state["doc"]["home"]
    page = state["doc"]["pages"][pid]
    page["title"] = "小岛课堂"
    manual = api.make_page("入场须知")
    target = api.make_block("text", "集合地点为西侧回廊。")
    manual["blocks"] = [api.make_block("text", "集合地点为私人书房。"), target]
    link = f'<a href="#/{manual["id"]}?block={target["id"]}">入场须知</a>'
    page["blocks"] = [api.make_block("text", "详细要求请参考" + link + "。")]
    commit(client, state, {pid: page, manual["id"]: manual})
    args = {"prompt": "小岛课堂参考的入场须知规定的集合地点在哪里？", "search": True}
    both = [manual["id"], pid]
    result = request(client, "generate", pages=both, **args)[-1]["finished"]
    assert [h["block"] for h in result["citations"]] == [page["blocks"][0]["id"], target["id"]]

    def model_requests():
        return site.test_model_requests() if hasattr(site, "test_model_requests") else [r[3] for r in site.mock.calls]

    calls = model_requests()
    payload = json.dumps(json.loads(calls[-1]), ensure_ascii=False)
    assert "西侧回廊" in payload and "私人书房" not in payload
    request(client, "generate", 422, pages=[pid], **args)
    post(client, "ai-policy", page=manual["id"], deny=True)
    request(client, "generate", 403, pages=both, **args)
    assert model_requests() == calls


def test_indirect_code_uses_the_whole_component_identifier_in_either_page_order():
    q = "施工单 HX-318 对应阀门的最大流量是多少？"
    task = _page("a", "水渠施工", "HX-318 对应阀门为南线-Q6。")
    parts = _page("b", "阀门说明", "北线-Q6 最大流量为 35。", "南线-Q6 最大流量为 26。")
    other = _page("c", "西线-Q6", "最大流量为 75。")
    for rows in ([task, other, parts], [parts, other, task]):
        assert _blocks(rows, q) == ["a_1", "b_2"]
    assert "c_1" not in _blocks([task, other], q)
    for value in ("HX-3180 对应阀门为南线-Q6。", "HX-318 对应水管为南线-Q6。", "HX-318 对应阀门不是南线-Q6。"):
        assert "b_2" not in _blocks([_page("a", "水渠施工", value), parts], q)


def test_numbered_mandatory_list_checks_status_at_the_destination_only():
    q = "集训 YL-33 使用的清单需要准备哪些证件？"
    plan = _page("a", "集训安排", "YL-33 使用报到清单。")
    guide = _page("b", "报到清单", "必备证件：学员证、训练证。")
    assert _blocks([guide, plan], q) == ["a_1", "b_1"]
    for text in ("证件：学生证。", "可选证件：学生证。", "必备证件：无需出示。", "必备材料：笔和纸。"):
        assert "b_1" not in _blocks([plan, _page("b", guide["title"], text)], q)
    for prefix in ("只看选区", "排除报到清单，", "明年3月", "只看原文", "《复训计划》"):
        assert "b_1" not in _blocks([plan, guide], prefix + q)
    assert not _blocks([guide], q)
    assert "b_1" not in _blocks([plan, guide], q, 1)


def test_clause_bound_named_object_matches_one_qualified_title_and_multiple_properties():
    q = "墨竹影社租用场馆的开门时间和票价分别是多少？"
    record = _page("a", "项目周记", "本周整理道具，墨竹影社计划租用松柏3号场馆，另行通知。")
    venue = _page("b", "松柏3号场馆管理规定", "开门时间为九时，票价30元。")
    other = _page("c", "松柏31号场馆管理规定", "开门时间为七时，票价60元。")
    for rows in ([record, venue, other], [other, venue, record]):
        hits = retrieval.excerpts({"dbs": {}}, (), q, limit=2, rows=iter(rows))
        assert [x["block"] for x in hits] == ["a_1", "b_1"]
        assert retrieval.materials(hits, q)["片段"][1]["title"] == venue["title"]
    for text in ("墨竹影社组织活动，其他社团租用松柏3号场馆。", "墨竹影社租用松柏3号场馆，已取消。"):
        assert "b_1" not in _blocks([_page("a", record["title"], text), venue], q)
    twin = _page("d", "松柏3号场馆", "票价为 70 元。")
    assert not {"b_1", "d_1"}.intersection(_blocks([record, venue, twin], q))
    assert "c_1" not in _blocks([record, other], q)


def test_role_path_requires_each_visible_edge_and_the_exact_requested_property():
    q = "石桥项目负责人所在组使用车间的入场要求是什么？"
    pages = [
        _page("a", "会议记录", "石桥项目负责人由林峰担任。"),
        _page("b", "分配记录", "林峰属于蓝星组。"),
        _page("c", "蓝星组", "使用北区车间。"),
        _page("d", "周知", "北区车间入场须穿防静电服。"),
    ]
    doc = {"dbs": {}, "pages": {p["id"]: p for p in pages}}
    for rows in (pages, pages[::-1]):
        assert _blocks(rows, q, 4) == ["a_1", "b_1", "c_1", "d_1"]
        assert set(_blocks(rows, q, 3)) <= {"a_1"}
    for i in range(len(pages)):
        view = pages[:i] + pages[i+1:]
        hits = retrieval.excerpts(doc, list(doc["pages"]), q, rows=iter(view))
        assert all(x["page"] == "a" for x in hits)
    assert set(_blocks(pages, q.replace("入场要求", "入场时间"))) <= {"a_1"}
    for conflict in (_page("e", "人员", "林峰属于绿树组。"), _page("e", "蓝星组", "使用南区车间。")):
        assert set(_blocks([*pages, conflict], q)) <= {"a_1"}


def test_facility_property_does_not_fall_back_to_the_assignees_own_contact_details():
    q = "蔷薇画展负责人的团队使用展厅的联系电话是什么？"
    staff = _page("a", "工作周报", "蔷薇画展负责人是王申。")
    team = _page("b", "分组表", "王申所在组使用春季展厅。")
    hall = _page("c", "春季展厅", "联系电话为 100-200。")
    private = _page("d", "王申", "联系电话为 800-900。")
    assert _blocks([private, hall, team, staff], q) == ["a_1", "b_1", "c_1"]
    for text in ("王申使用春季展厅。", "王申所在组不使用春季展厅。", "王申明所在组使用春季展厅。"):
        assert set(_blocks([staff, _page("b", "分组表", text), hall, private], q)) <= {"a_1"}
    assert set(_blocks([staff, team, private], q)) <= {"a_1"}


def test_preamble_does_not_turn_a_named_subject_into_an_unbound_property():
    for title in ("松香剧场", "松香剧场参观说明", "松香剧场管理规定", "北岸松香剧场"):
        page = _page("a", title, "开放时间为九点。")
        assert _blocks([page], "我想了解松香剧场的开放时间是什么？") == ["a_1"]
    hotels = [_page("a", "柏树酒店", "入住时间为九点。"), _page("b", "梅花酒店住宿指南", "入住时间为下午。")]
    assert not _blocks(hotels, "麦田旅行团入住酒店的入住时间是什么？")


def test_named_destination_allows_a_particle_between_the_action_and_noun():
    q = "青鸟号列车停靠的站台的发车时间和载重量是多少？"
    source = _page("a", "行程", "青鸟号列车停靠朝露站台。")
    target = _page("b", "朝露站台", "发车时间为五点。", "载重量为二十吨。")
    twin = _page("c", "玉珠站台", "载重量为九十吨。")
    for rows in ([source, target, twin], [twin, target, source]):
        for question in (q, q.replace("停靠的", "停靠")):
            assert _blocks(rows, question) == ["a_1", "b_1", "b_2"]
    for text in ("青鸟号列车经过朝露站台。", "青鸟号列车停靠朝露站台，已取消。"):
        assert set(_blocks([_page("a", "行程", text), target], q)) <= {"a_1"}


def test_role_chain_pins_the_next_projected_page_and_optional_block():
    q = "流水工程负责人所在小组使用的船坞的预约电话是多少？"
    assignment = _page("a", "任命记录", "流水工程负责人由王妍担任。")
    team = _page("b", "成员列表", "王妍属于蓝海组。")
    target = _page("d", "船山船坞", "预约电话为 000-123。", "预约电话为 000-456。")
    other = _page("e", "船山船坞", "预约电话为 000-789。")
    source = _page("c", "使用记录", '蓝海组使用 <a href="#/d?block=d_2">船山船坞</a>。')
    rows = [assignment, team, source, target, other]
    for view in (rows, rows[::-1]):
        assert _blocks(view, q, 4) == ["a_1", "b_1", "c_1", "d_2"]
        assert set(_blocks(view, q, 3)) <= {"a_1"}
    doc = {"dbs": {}, "pages": {p["id"]: p for p in rows}}
    partial = {**target, "blocks": target["blocks"][:1]}
    for view in (rows[:3] + [other], rows[:3] + [partial], rows[:3] + [partial, other]):
        hits = retrieval.excerpts(doc, list(doc["pages"]), q, rows=iter(view))
        assert all(hit["page"] == "a" for hit in hits)
    direct = _page("c", "使用记录", '蓝海组使用 <a href="#/d">船山船坞</a>。')
    assert _blocks([assignment, team, direct, partial, other], q) == ["a_1", "b_1", "c_1", "d_1"]
    assert set(_blocks([assignment, team, direct, target], q)) <= {"a_1"}


def test_single_number_selectors_bind_the_same_clause_with_no_date_or_attribute_substitution():
    q = "9月20日派工单 HR-65 对应的水泵最大流量是多少？"
    assignment = "9月20日派工单 HR-65 对应水泵为东区-M8"
    source = _page("a", "派工表", assignment + "，其余工作另行通知。")
    reference = _page("b", "水泵规格", "东区-M8 最大流量为 75。")
    for rows in ([reference, source], [source, reference]):
        assert _blocks(rows, q, 2) == ["a_1", "b_1"]
        assert set(_blocks(rows, q, 1)) <= {"a_1"}
    for value in (
        assignment.replace("水泵", "阀门"), assignment.replace("20日", "21日"),
        assignment.replace("对应", "暂缓，其他班组对应"), assignment + "，改为西区-M9。",
        "9月20日准备完毕。" + assignment.replace("20日", "21日"),
    ):
        assert "b_1" not in _blocks([_page("a", "派工表", value), reference], q)
    for prefix in ("9月21日", "第八批"):
        assert "b_1" not in _blocks([source, {**reference, "title": prefix + "水泵规格"}], q)
    for prefix in ("仅限选区", "只看批注", "排除水泵规格，"):
        assert "b_1" not in _blocks([source, reference], prefix + q)


def test_current_holder_can_lead_to_a_named_facility_only_after_an_explicit_revision():
    q = "按最新安排，东岭学社负责人所在团队所借用的实验室开放时段是什么？"
    change = "东岭学社负责人由石源改由周倩担任。"
    pages = [
        _page("a", "会议记录", change), _page("b", "成员分组", "周倩属于绿藤组。"),
        _page("c", "绿藤组", "借用清河实验室。"), _page("d", "清河实验室", "开放时段为下午。"),
        _page("x", "石源", "开放时段为上午。"),
    ]
    for rows in (pages, pages[::-1]):
        assert _blocks(rows, q, 4) == ["a_1", "b_1", "c_1", "d_1"]
        assert set(_blocks(rows, q, 3)) <= {"a_1"}
    for source in (
        _page("a", "会议记录", "东岭学社负责人由周倩担任。"),
        _page("a", "会议记录", change, "上述任命已撤回。"),
        _page("a", "会议记录", change, change.replace("周倩", "韩野")),
    ):
        assert set(_blocks([source, *pages[1:]], q)) <= {"a_1"}
    for i in range(4):
        assert set(_blocks(pages[:i] + pages[i + 1:], q)) <= {"a_1"}
