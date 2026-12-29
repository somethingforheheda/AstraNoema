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


if __name__ == "__main__":
    print(json.dumps(measure(), ensure_ascii=False, indent=2))
