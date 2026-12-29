"""Measure block-level recall using only synthetic local notes. Run with Python 3."""

import json
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from team.retrieval import excerpts

# Each row has an exact query, an evidence statement and two reformulations.
SAMPLES = """
离职交接|同事离职交接时，账号和资料移交给组内指定的接班人。|员工辞职后，账户由谁接管？|人走了，登录名要交给下一个同事吗
入职引导|新员工的入职引导安排在周一，第一天领取工牌。|新人报到后先做什么|刚加入公司什么时候拿门禁卡
出差报销|出差报销要提交行程单及发票，月底前走财务流程。|去外地办事垫的钱怎样报账|差旅费用需要留什么票据
周会纪要|销售周会纪要交给值班人整理，散会前逐项核对结论。|谁负责每周例会的记录|碰头会结束后由谁记下讨论结果
待办清单|上周的待办清单里还有三项任务没有完成，均转入下周。|还有多少事情没做完|遗留工作挪到哪一周
产品上线|产品上线计划由研发牵头，发布窗口定为周五下午。|新版本什么时候可以发版|哪个团队负责投产
故障复盘|线上故障复盘由当班工程师负责，在周三回顾事故原因。|服务出问题后谁组织检讨|系统宕机后哪天分析根因
测试环境|测试环境部署在内网，验收通过后才允许切换正式站。|预发布跑在哪里|什么时候允许从试运行切到生产
预算上限|印刷的预算上限为两千元，超出后需另行审批。|印刷经费最多能花多少|印材料花超了谁来批准
合同续签|供应商合同续签前，需要重新确认交货日期和付款条件。|供货商的协议续约要确认哪些事项|延长合作之前先核对什么条款
用户反馈|用户反馈主要集中在搜索速度慢以及附件预览失败。|客户抱怨查找太卡吗|使用者对文件查看有什么意见
项目延期|设计项目延期两周，最终交付日顺延至五月。|设计稿要晚多久才能交活|美工的最后期限推迟到几月
库存盘点|仓库每月底做一次库存盘点，实物数量以扫码记录为准。|多久清点一次存货|库房里的货怎么核对数量
退款条件|申请退款需要出示订单截图，退回的金额原路返还。|退钱有哪些要求|取消购买后款项打到哪里
会员到期|会员到期前一周发送提醒，可在个人设置里关闭自动续费。|订阅快结束会通知我吗|怎么取消下次自动扣款
备份恢复|误删笔记可从回收站找回，备份恢复前先确认版本。|不小心删掉的文档怎么还原|还原存档之前要检查哪一版
协作权限|协作权限分为查看和编辑两类，访客默认只读。|来宾能修改共享内容吗|外部成员可以改动页面吗
离线编辑|地铁断网期间的离线编辑会保存在本机，恢复网络后同步。|没有网还能写东西吗|重新联网后本地改动去了哪里
页面目录|长文的页面目录会列出各级标题，点选后跳到原段落。|超长文章怎么快速跳转章节|侧边大纲按什么层级排列
批量导入|批量导入时中断，可以重选原压缩包继续上传未完成的附件。|一次性迁移文件失败后如何续传|上次没传完的 ZIP 要重来吗
列车改签|列车改签窗口在候车大厅东侧，车票变更当天办理。|想换火车班次去哪个柜台|乘车时间临时调整要去哪里
行李寄存|行李寄存处设在车站北出口，最晚取件时间为晚上九点。|旅行箱可以暂放在哪里|寄放的包最迟几点拿走
住宿预订|住宿预订需提前三天，前台凭确认邮件安排入住。|酒店要提前多久订房|到旅馆登记时给工作人员看什么
机场接送|机场接送的司机举橙色牌子，在到达层三号门会合。|去哪里找接机师傅|航班落地后怎么认出接我的人
骑行路线|周末骑行路线沿河岸展开，起点为市民公园的西门。|自行车周六从哪里出发|单车沿着哪条路走
展馆开放|展馆开放时间为九点到五点，逢周二闭馆。|博物馆什么时候开门|看展哪天休息
咖啡研磨|手冲咖啡研磨粗细接近海盐，粉水比例一比十五。|冲豆子要磨多细|每份咖啡粉配多少水
面包发酵|烤箱旁的面包发酵记录写着，面团体积增至两倍再整形。|做吐司时面要醒到多大|揉好的面什么时候可以塑形
植物浇水|阳台植物浇水以盆土表层干燥为准，雨天减少频次。|花盆什么时候该补水|下雨时还要不要给绿植灌水
读书笔记|读书笔记按照章节记录摘抄和感想，每月整理一次。|看书时划下的句子如何归类|多久梳理一次阅读心得
课程作业|课程作业通过教学平台提交，周日晚上截止。|课后练习在哪里上交|功课最晚何时交
论文引用|论文引用需要列出作者、年份和原文页码。|学术文章怎么标注参考文献|借用别人的研究要注明哪些出处信息
摄影器材|摄影器材清单里有广角镜头、三脚架和备用电池。|外出拍照要带哪些设备|拍摄装备有没有支架
音频剪辑|音频剪辑完成后，先处理杂音，再调整各段音量。|录音怎么降噪|声音片段剪完接下来做什么
团队招聘|团队招聘流程包括简历筛选、两轮面试和入职确认。|招人需要面谈几次|组里挑候选人的步骤是什么
仓库分支|代码仓库分支合并前，至少需要另一位开发者审核修改。|提交代码前要几个人评审|程序改动并入主线需要谁看过
""".strip().splitlines()
ABSENT = """
冰岛北部的极光在哪里看
花生牛奶怎么做
南极洲的气候如何
明朝哪位画家擅长山水
望远镜怎么校准
本周的网球赛比分是多少
出租房的押金怎么退
东京地铁首班车几点发车
谁来负责修理坏掉的空调
租赁协议提前退租的条件
我用哪个型号的无线耳机
怎么修改路由器的密码
篮球队的教练叫什么
音乐节哪天开票
申请护照需要哪些材料
儿童画比赛的报名截止日期
英语口语考试口试形式
图书馆的借书证在哪里办
葡萄酒存放温度是多少
下次看牙预约在什么时候
""".strip().splitlines()


def measure():
    doc = {"pages": {}, "dbs": {}}
    expected = {}
    for index, row in enumerate(SAMPLES):
        topic, evidence, reform_a, reform_b = row.split("|")
        pid = "p%02d" % index
        bid = "b%02d" % index
        doc["pages"][pid] = {
            "id": pid,
            "title": f"记录 {index + 1}",
            "blocks": [{"id": "intro" + pid, "html": "下一页有其他事项。"}, {"id": bid, "html": evidence}],
        }
        expected[topic] = [(pid, bid), reform_a, reform_b]

    costs = []
    def search(q):
        start = time.monotonic()
        hits = excerpts(doc, set(doc["pages"]), q, limit=5)
        costs.append((time.monotonic() - start) * 1000)
        for hit in hits:
            blocks = doc["pages"][hit["page"]]["blocks"]
            assert next(b["html"] for b in blocks if b["id"] == hit["block"]) == hit["text"]
        return [(h["page"], h["block"]) for h in hits]

    metrics = {}
    for group, questions in (
        ("exact", [(topic, value[0]) for topic, value in expected.items()]),
        ("rephrased", [(q, loc) for loc, a, b in expected.values() for q in [a, b]]),
    ):
        positions = []
        missed = []
        for q, correct in questions:
            hits = search(q)
            positions.append(1 + hits.index(correct) if correct in hits else 0)
            if not positions[-1]:
                missed.append(q)
        metrics[group] = {"total": len(questions), "top1": positions.count(1),
                          "top5": len(questions) - positions.count(0), "missed": missed}
    extras = [q for q in ABSENT if search(q)]
    metrics["absent"] = {"total": len(ABSENT), "false_hits": len(extras), "examples": extras}
    metrics["p50_ms"] = round(statistics.median(costs), 3)
    metrics["p95_ms"] = round(sorted(costs)[int(len(costs) * 0.95)], 3)
    return metrics


# Confusable topics, dates, codes and opposite rules. Evidence IDs are the
# one-letter page ID followed by its one-based paragraph index.
CONTRAST_ROWS = """
a|望川工作室 · 2025 年第四季度|2025 年 11 月 13 日，插画集校样验收由蒋婷负责。|冬季讲座场地预算上限 4300 元，林工负责预订。|插画集本季度已完成装订。|周六南门可取纸质纪念册。
b|望川工作室 · 2026 年第一季度|2026 年 2 月 7 日，插画集校样验收由祝安负责。|冬季讲座场地预算上限 5000 元，齐安负责预订。|插画集尚未完成装订。|本季度增加线上答疑。
c|澄江工作室 · 2026 年第一季度|2 月 7 日的插画集校样验收由徐寻负责。|冬季讲座场地预算上限 3100 元，徐寻负责预订。|插画集已完成装订。|北门可取电子纪念册。
d|望川工作室 · 2026 年第二季度|5 月 20 日，插画集校样验收交给范青。|场地预算上限调整为 6100 元。|插画集装订已完成，开始派送。|纸质纪念册不再寄出。
e|山林手作课报名说明|印染课需要提前预约，门票免费。|篆刻课无需预约，门票每人 10 元。|剪纸课需要预约，凭借阅证入场。|陶艺课暂不开放预约。
f|新桥手作课报名说明|印染课免预约，直接到服务台登记。|篆刻课必须预约，门票免费。|剪纸课已结束，禁止入场。|木刻课开放预约，每周三上线。
g|松木空间 · 工作日安排|四楼 A 区允许饮食，禁止拍摄。|四楼 B 区禁止饮食，允许拍摄。|四楼 C 区允许饮食及拍摄。|五楼展厅提供投影仪，不提供音箱。
h|松木空间 · 周末安排|四楼 A 区禁止饮食，允许拍摄。|四楼 B 区允许饮食，禁止录像。|四楼 C 区不允许拍摄。|五楼展厅不提供投影仪，但提供音箱。
i|排班与认领|整理画册已完成。|整理账单未完成。|活动复盘已完成。|布置展台尚未完成。
j|设备检修 · MC-02|领用前先做外观检查。|更换电池请联系唐工。|拆卸工具置于 2 号抽屉。|归还前要清理外壳。
k|设备检修 · MC-03|领用前擦掉灰尘。|工具放在 3 号抽屉。|更换电池请联系罗工。|归还前要登记日期。
l|工单归档|MC-02 工单已经关闭。|MC-03 工单待跟进。|MC-032 工单作废。|本周工单一共 13 件。
m|木工课时间表|榫卯讲座每周六上午十点开始。|木雕实践每周日下午两点开始。|工作台使用完要擦除木屑。|木工教室在青榆路七号楼二层。
n|活动交通|榫卯讲座安排免费班车，青榆路口签到。|周末户外实践乘公交到山顶公园。|木雕实践的讲义可在社团主页下载。
o|手工书摊值班表|早班在八点半到台，大门九点打开。|晚班在二十点锁门，二十点半清点余货。|给下一班留两套零钱。|遇到下雨就挪到连廊。
p|手工书摊商品介绍|手工装订入门套装每套 80 元。|老会员每周末享八折。|买赠的邮票单独包装。
q|读书分享会 · 第一场|发言人蒋婷介绍《星空下的船》创作过程。|原作插图由魏玥绘制。|现场速记由路嘉负责。
r|读书分享会 · 第二场|发言人林晗介绍《旧港口》创作过程。|现场速记由郁桐负责。|《旧港口》的插图由范青绘制。
s|星云相册 · 桌面端 2.1|导出仅支持 PNG 格式。|撤销快捷键为 Ctrl+Z。|背景默认为暖灰色。
t|星云相册 · 桌面端 2.2|导出支持 SVG 和 PNG 格式。|背景默认为蓝黑色。|快捷键恢复到默认值后需要重启。
u|星云相册 · 手机版 2.2|导出只支持 JPEG 格式。|相册内可调背景颜色。|手势撤销要用双指轻点画布。
v|短片创作 · 素材交接|字幕文件交给后期团队统一润色。|剪辑完成后导出预览文件，交由社团负责人确认。|终稿由影像组上传到社团主页。
w|住宿须知 · 青桥旅舍|办理入住须出示预订成功的邮件。|房卡丢失在前台补办，费用为 20 元。|寄存的旅行箱在离店当天六点前取走。
x|个人园艺笔记|换盆后先放到阴凉处缓苗，七天后再逐渐见光。|浇水时沿盆沿缓慢灌入，避免打湿叶心。|新栽的栀子花不宜在正午暴晒。
""".strip().splitlines()
CONTRAST_QUERIES = """
date|望川工作室 2026 年第一季度谁负责插画集校样验收？|b1
date|2025 年第四季度望川的讲座场地经费最多花多少？|a2
date|澄江工作室 2026 年第一季度讲座场地预算多少？|c2
date|望川工作室 2026 年第二季度谁接手了校样验收？|d1
date|望川 2025-11-13 的插画集验收经手人|a1
date|2026 年 2 月 7 日望川工作室谁检查校样？|b1
date|2026Q1 澄江工作室的场地费用上限|c2
date|2026 年一季度望川讲座场地由谁预订？|b2
time|木工课周日什么时候开课？|m2
time|周六的榫卯讲座都啥时候开始？|m1
time|周末松木空间五楼有投影仪吗？|h4
time|工作日松木空间五楼有音箱吗？|g4
literal|《旧港口》的插图是谁画的？|r3
literal|“星空下的船”这场分享会是谁在发言？|q1
literal|第二场读书分享会谁做速记？|r2
literal|第一场分享会的速记负责人|q3
codes|MC-02 换电池该联系谁？|j2
codes|mc-03 的工具在哪个抽屉？|k2
codes|MC-03 工单的状态|l2
codes|MC-02 与 MC-03 换电池分别找谁？|j2,k3
codes|排除 MC-02，MC-03 更换电池联系人是谁？|k3
codes|星云相册桌面端 2.1 能导出哪些格式？|s1
codes|手机版 2.2 星云相册导出格式|u1
codes|星云相册桌面 2.2 默认背景色|t2
negation|山林手作课哪些课不需要预约？|e2
negation|新桥手作课哪一门不用提前约？|f1
negation|松木空间工作日四楼哪一区不能吃东西？|g2
negation|松木空间周末四楼哪些区禁止拍摄？|h2,h3
negation|松木空间平日四楼哪些区不允许拍照？|g1
negation|排班与认领中哪些任务未完成？|i2,i4
negation|排班与认领里已完成的事有几项？|i1,i3
negation|2026 年第一季度哪个工作室还没完成插画集装订？|b3
negation|山林的篆刻课不用预约吗？|e2
negative_scope|我只看工作日，不含周末，松木空间五楼有投影仪吗？|g4
negative_scope|不是山林，我想问新桥的篆刻课用预约吗？|f2
negative_scope|不要手机版，星云相册桌面端 2.2 的导出格式|t1
colloquial|青桥旅舍前台登记录入时要给他们看什么？|w1
colloquial|住青桥时把开门的卡弄没了，重新办要多少钱？|w2
colloquial|青桥旅舍寄放的箱子最晚几点拿？|w3
colloquial|给花换个盆以后隔几天才能晒太阳？|x1
colloquial|要怎么给这盆花补水才不会弄湿中间的叶子？|x2
colloquial|拍完短片，谁负责把最终成片发到社团网站？|v3
colloquial|短片的字幕由哪个组修改？|v1
colloquial|手工书摊晚上几点打烊？|o2
colloquial|手工书摊下雨天摆哪里？|o4
colloquial|手工书摊买一份装订工具包花多少钱？|p1
absent|望川工作室 2027 年第一季度的讲座场地预算是多少？|
absent|澄江工作室 2025 年第四季度谁验收插画集？|
absent|2026 年 8 月 7 日望川的校样验收人是谁？|
absent|2026 年第三季度的插画集装订完成了吗？|
absent|MC-04 的工具放在哪儿？|
absent|MC-03 更换电池的保修费用是多少钱？|
absent|星云相册桌面 3.8 怎么导出 PNG？|
absent|“星空中的歌”分享会谁来做速记？|
absent|青桥旅舍行李寄存的超时收费标准？|
absent|山林手作课的茶艺课门票多少钱？|
absent|新桥手作课的篆刻课有哪些材料必须自带？|
absent|木工课周三的课程几点开始？|
absent|手工书摊活动报名截止日期是哪一天？|
absent|松木空间周末五楼的消防通道在哪？|
absent|望川工作室哪个季度有纸质纪念册的电子发票？|
absent|给栀子花换盆时铁铲的规格有要求吗？|
absent|插画集装订用什么牌子的胶水？|
absent|短片创作过程中的背景音乐由哪个乐团演奏？|
absent|读书分享会第三场负责速记的是谁？|
absent|MC-02 更换工具后还剩几节电池？|
""".strip().splitlines()


def contrast():
    """Evaluate first evidence and completeness, including multi-paragraph answers."""
    pages = {}
    for row in CONTRAST_ROWS:
        pid, title, *parts = row.split("|")
        blocks = [{"id": pid + str(i), "html": text} for i, text in enumerate(parts, 1)]
        pages[pid] = {"id": pid, "title": title, "blocks": blocks}

    doc = {"pages": pages, "dbs": {}}
    present = {"total": 0, "top1": 0, "top5": 0, "complete5": 0, "missed": []}
    absent = {"total": 0, "false_hits": 0, "examples": []}
    costs = []
    for row in CONTRAST_QUERIES:
        category, query, targets = row.split("|")
        start = time.monotonic()
        hits = excerpts(doc, set(pages), query)
        costs.append((time.monotonic() - start) * 1000)
        for hit in hits:
            blocks = pages[hit["page"]]["blocks"]
            assert next(b["html"] for b in blocks if b["id"] == hit["block"]) == hit["text"]
        if category == "absent":
            assert not targets
            absent["total"] += 1
            if hits:
                absent["false_hits"] += 1
                absent["examples"].append(query)
            continue
        expected = set(targets.split(","))
        found = [hit["block"] for hit in hits[:5]]
        present["total"] += 1
        present["top1"] += bool(found and found[0] in expected)
        present["top5"] += bool(expected.intersection(found))
        present["complete5"] += expected.issubset(found)
        if not expected.issubset(found):
            present["missed"].append(
                {"category": category, "query": query, "missing": sorted(expected.difference(found))}
            )
    return {
        "present": present,
        "absent": absent,
        "p50_ms": round(statistics.median(costs), 3),
        "p95_ms": round(sorted(costs)[int(len(costs) * 0.95)], 3),
    }


if __name__ == "__main__":
    print(json.dumps({**measure(), "contrast": contrast()}, ensure_ascii=False, indent=2))
