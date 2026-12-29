"""Question constraints evaluated only on the current, already projected text.

Dates and identifiers are literal selectors. A lookup for an *uncompleted*
task is a filter, but "has the task been completed?" can be answered either way.
No predicate below reads a page by ID or retains a query across requests.
"""

import re
from typing import NamedTuple

_EXCLUDE = re.compile(
    r"(?:^|[\s,;。!?])(?:请)?(?:排除|忽略|不包括|不含|不要(?:看|查)?|别查|不看|不是)"
    r"\s*([^,;。!?]{1,28}?)(?=,|;|。|而是|$)|除了?([^,;。!?]{1,24}?)(?:以外|之外)"
)
_QUOTES = re.compile(r"[《“「『\x22]([^》”」』\x22\n]{2,100})[》”」』\x22]")
_DIGITS = "零一二三四五六七八九"
_NUM = r"(?:\d{1,2}|[一二三四五六七八九十]{1,3})"
_YMD = re.compile(r"(?<!\d)([12]\d{3})[./-](\d{1,2})[./-](\d{1,2})(?!\d)")
_YQ = re.compile(r"([12]\d{3})\s*-?(?=q[1-4])")
_YEAR = re.compile(r"(?<!\d)([12]\d{3})\s*年")
_MONTH = re.compile(rf"(?<!\d)({_NUM})\s*月")
_DAY = re.compile(rf"(?<!\d)({_NUM})\s*[日号]")
_QUARTER = re.compile(r"([一二三四1-4])\s*季度|(?<![a-z])q([1-4])(?![a-z0-9-])")
_WEEK = re.compile(r"(?:星期|礼拜|周)([一二三四五六日天末])|(?<![天个\d])工作日|平日")
_WEEKDAYS = {c: {i} for i, c in enumerate("一二三四五六日", 1)}
_WEEKDAYS.update({"天": {7}, "末": {6, 7}, None: {1, 2, 3, 4, 5}})
_ORDINAL = re.compile(rf"第\s*({_NUM})\s*([期届章集场批轮卷版])")
_VERSION = re.compile(r"(?<![a-z0-9.-])v?(\d{1,3}(?:\.\d{1,3}){1,3})(?![\d.%℃])")
_RANGE = re.compile(r"\s*(?:至|到|[-~—])\s*第?\s*")
_CALENDAR = (_YEAR, _MONTH, _DAY, _QUARTER, _WEEK, _ORDINAL, _VERSION)

# Do not broaden a request to a namesake with another date. An exact title
# fragment can anchor the entity even if the matching period is absent.
_SEPARATOR = re.compile(r"还有|这个|那个|关于|只看|请问|是不是|能不能|[我查问谁了的是有吗需要用还和与哪或中里]")
_TOPIC = re.compile(r"[\u3400-\u9fff]{3,}")
_SELECT = re.compile(r"哪些|哪[一个项家门处位条几]|列出|筛出|找出|只要|所有|有哪些|有几项")
_YES_NO = re.compile(r"是不是|是否|要不要|能不能|可不可以|[吗么]\s*$")
# A proposed date inside a confirmation question is supporting evidence,
# not necessarily the date of the correction being requested.
_UPDATE = re.compile(
    r"最终|最后|最新|现行|目前|现在|如今|变化|变更|新定|修订|更正|调整后|改后|新方案|定型|定版|延期|改期|更新后|改到|改成|改为|改至"
)
_DISPUTED = re.compile(r"还是|还按|仍然|仍是|仍为|照旧|不变吗|是不是|是否|吗[?，,。]")
_AMENDMENT = re.compile(
    r"修订|更正|调整|变更|决议|评审纪要|复核结果|定型|定版|敲定|换成|改为|改至|改到|改用|改由|改成|改在|修正|勘误|定稿|最终|确认稿|终稿|替换|取代|延期|延至|新规|补充通知|新版|不再|作废"
)
# A shortened Chinese project name must end at a real boundary. The same
# first two characters in a different event, place or product are not an alias.
_ABBREVIATION = re.compile(
    r"(?:$|[^\u3400-\u9fff]|项目|工程|模组|产品|计划|版本|方案|系列|评审|复核|修订|纪要|周报|更正|变更|定型|定版|调整|更新|公告|通知)"
)
_SUPERSEDED = re.compile(r"旧版|旧稿|原版|初稿|草案|草稿|原定|原计划|暂定|此前|作废|废止")
_ALTERNATE = re.compile(r"备选|替补|候补|(?<!设)备用|备援|替代|第二家|第二位")
_UNAVAILABLE = re.compile(
    r"(?:尚未|未|不|没有|暂无|无)(?:向.{1,8})?(?:公布|公开|公示|披露|记录|登记|记载|确认|提供|提及|说明|确定|标明|收录|发布|签订|采购|到货|设立|设点)"
    r"|待定|暂无数据|无从查证|保密"
)
_SUBJECT = re.compile(r"[\u3400-\u9fff]{2,}")
_POLARITY = (
    ("optional", r"无需|无须|不需要|不必|不用|(?<!避)免(?!费)"),
    ("forbid", r"禁止|严禁|不允许|不准|不可(?:以)?|不能|不得|不支持|不提供"),
    (
        "pending",
        r"(?:还)?没(?:有)?(?=完成|做完|交付|处理|提交|办完|确认)|还没(?:有)?|尚未|没有|未(?!来)|待(?=完成|处理|确认|提交|审批)",
    ),
    ("done", r"已经|已"),
    ("permit", r"允许|可以|支持|提供|可(?=携|用|带|自由|拍|进)"),
    ("required", r"必须|需要|务必"),
)
_RULE = re.compile("|".join(f"(?P<{name}>{s})" for name, s in _POLARITY))
_CLAUSE = re.compile(r"[,;。!?、]|但(?:是)?|不过")
_UNIT = r"[\d一二三四五六七八九十百千万两半]"
_COST = re.compile(r"多少钱|多少(?:万?元|块钱)|费用多少|收费标准|经费.{0,8}多少|预算.{0,8}多少|价格多少")
_PRICE = re.compile(
    rf"{_UNIT}\s*(?:万?元|块钱?|万|人民币)|[¥$￥]|免费|免收|实报实销|按实|据实|额度|费用|收费|价格|预算|报价|标价|单价|票价|售价|总价|金额"
)
_COUNTER = r"[个台节份件本场套张次位名人条项枚组种只辆家杯瓶支]"
_COUNT = re.compile(
    rf"(?:(?:还剩|剩下|剩余|总共|一共|共有|数量|数目).{{0,6}}|有(?=(?:多少|几){_COUNTER}))(?:多少|几)({_COUNTER})?"
)
_QUANTITY = re.compile(rf"{_UNIT}\s*{_COUNTER}?(?:[，,。.；;\s]|$)|没有|无剩余|全部|已用完")
_DATE_VALUE = rf"{_UNIT}\s*(?:[月日时点号年天周]|:\d)|(?:周|星期|礼拜)[一二三四五六末天日]|[上下]午|晚[上间]|当日|当天|每[日周月年]|次日|提前|之前|之后|截止|完成后|时段"
_DURATION_VALUE = rf"{_UNIT}\s*(?:个)?(?:毫秒|秒|分钟|小时|天|日|工作日|自然日|月|周|年)|每日|每周|每月|提前|当天|期间|时间|即时|立即"
_SIGNALS = (
    (
        r"几点|几时|哪天|哪一[天日]|几号|什么时候|何时|日期|截止日",
        _DATE_VALUE,
    ),
    (
        r"多久|几(?:个)?(?:秒|分钟|小时|天|月|周|年)|多少(?:秒|分钟|小时|天|个月|月|周|年)",
        _DURATION_VALUE,
    ),
    (r"哪里|在哪|何处|哪儿|地点|地址", r"地点|地址|位置|位于|场所"),
    (r"标注|注明|出处|原始来源", r"作者|页码|出处|来源|原文|引用|引文"),
    (
        r"谁|哪位|负责人|联系人|哪个团队",
        r"负责|联系|交给|交由|由.{1,15}(?:组织|处理|决定|主管|统一|确认|团队|组|经理)|经办|主管|当班|轮值|值班|组长|专人|牵头",
    ),
    (r"怎么|咋|如何", r"可以|可用|务必|请|需要|应当|保持|一旦|立即|须|首先|然后|之后|接着|处理"),
    (r"要(?:给.{1,10})?看什么|出示|带什么|交什么|所需材料", r"材料|证明|凭|出示|携带|提交|带上|提供"),
)
_SIGNALS = ((_COST, _PRICE),) + tuple((re.compile(q), re.compile(v)) for q, v in _SIGNALS)
# A specific requested attribute can distinguish a relevant answer from a
# page about the right topic. Avoid treating question scaffolding as a noun.
_OBJECT = re.compile(
    r"(?:的|哪些)([\u3400-\u9fff]{2,10}?)(?:在哪.{0,5}|[有需]要求吗|多少钱|是多少|必须.{0,8}|怎么.{0,8}|$)$"
)
_GENERIC = re.compile(
    r"^(?:格式|模型|状态|结果|时候|要求|问题|原因|内容|条件|事项|文件|名字|时间|步骤|流程|作用|办法|任务|方式|协议|信息|设备|事情|情况|安排|计划|时间表|活动|日期)$"
    r"|[几谁么吗了在能是否怎什哪何先从问后]"
)


def _number(token):
    if token.isdigit():
        return int(token)
    if "十" in token:
        hi, _, lo = token.partition("十")
        return max(1, _DIGITS.find(hi)) * 10 + max(0, _DIGITS.find(lo))
    return _DIGITS.find(token)


def _slots(value):
    """Canonical values for exact dates, ranges and ordinal labels."""
    slots = {}
    source = _YQ.sub(r"\1年", _YMD.sub(r"\1年\2月\3日", value))
    for pattern in _CALENDAR:
        prev, end = None, 0
        for match in pattern.finditer(source):
            if pattern is _WEEK:
                days = _WEEKDAYS[match[1]]
                slots.setdefault("weekday", set()).update(days)
                if prev is not None and _RANGE.fullmatch(source[end : match.start()]):
                    slots["weekday"].update(range(prev, min(days)))
                prev, end = max(days), match.end()
                continue
            if pattern is _VERSION:
                slots.setdefault("version", set()).add(match[1])
                continue
            unit = match[2] if pattern is _ORDINAL else pattern
            number = _number(match[1] or match[2])
            values = slots.setdefault(unit, set())
            values.add(number)
            if prev is not None and _RANGE.fullmatch(source[end : match.start()]) and 0 < number - prev < 100:
                values.update(range(prev, number))
            prev, end = number, match.end()
    if _MONTH not in slots:
        slots.pop(_DAY, None)
    else:
        slots.setdefault(_QUARTER, set()).update((m - 1) // 3 + 1 for m in slots[_MONTH])
    return slots


_DATE = re.compile(rf"(?:(?<!\d)([12]\d{{3}})\s*年\s*)?({_NUM})\s*月(?:\s*({_NUM})\s*[日号])?")


def _date_range(text):
    """An interval is not the product of independent month/day alternatives."""
    source = _YMD.sub(r"\1年\2月\3日", text)
    dates = list(_DATE.finditer(source))
    if len(dates) != 2 or not _RANGE.fullmatch(source[dates[0].end() : dates[1].start()]):
        return None
    start, end = dates
    year = int(start[1] or end[1] or 0)
    return (
        (year, _number(start[2]), _number(start[3]) if start[3] else 1),
        (int(end[1] or year), _number(end[2]), _number(end[3]) if end[3] else 31),
        bool(start[3] or end[3]),
    )


def _within(period, value):
    low, high, need_day = period
    source = _YMD.sub(r"\1年\2月\3日", value)
    year = _YEAR.search(source)
    for match in _DATE.finditer(source):
        if need_day and not match[3]:
            continue
        y = int(match[1] or (year[1] if year else 0)) if low[0] else 0
        day = _number(match[3]) if match[3] else 1
        if low <= (y, _number(match[2]), day) <= high:
            return True
    return False


def _status(phrase, groups):
    if _YES_NO.search(phrase) or not (_SELECT.search(phrase) or re.search(r"(?:未|已|禁止|无需).{1,8}的", phrase)):
        return None
    found = list(_RULE.finditer(phrase))
    if len(found) != 1:
        return None
    only = found[0]
    # In a location question 可以 can describe a way to find someone.
    if only.lastgroup == "permit" and re.search(r"哪里|在哪|何处", phrase[: only.start()]):
        return None
    action = re.sub(r"^(?:提前|再次|进行|需要)", "", phrase[only.end() :])
    action = re.split(r"[\s的了有,;。]", action, maxsplit=1)[0]
    alternatives = [g for g in groups if g.match(action)]
    return only.lastgroup, action[:2] if len(action) >= 2 else "", alternatives


# "装订时间" may be expressed by a date adjacent to the verb, without
# repeating the field label. Keep the date attached to that verb, never a
# different activity, page heading, or a neighbouring paragraph.
_MOMENT = (
    rf"(?:{_NUM}\s*[月日号点时]|[12]\d{{3}}\s*年|[上本下]周[一二三四五六日天末]?|(?:星期|周)[一二三四五六日天末]"
    r"|[昨今明后]天|[去今明]年|[春夏秋冬][季天])"
)
_BEFORE_ACTION = re.compile(_MOMENT + r"\s*(?:正式|开始|进行|完成)?\s*$")
_AFTER_ACTION = re.compile(r"^\s*(?:于|定在|定于|安排在|改到|推迟到|为|:)\s*" + _MOMENT)


def _dated_action(label, value):
    if len(label) < 4 or not label.endswith(("时间", "日期")):
        return False
    for match in re.finditer(re.escape(label[:-2]), value):
        if _BEFORE_ACTION.search(value[:match.start()]) or _AFTER_ACTION.match(value[match.end():]):
            return True
    return False


class Query:
    def __init__(self, phrase, groups):
        stripped = _EXCLUDE.sub(" ", phrase).strip(" ,;")
        self.text = stripped or phrase
        self.excluded = (
            [v.strip() for pair in _EXCLUDE.findall(phrase) for v in pair if v.strip()] if stripped else []
        )
        self.quotes = _QUOTES.findall(self.text)
        self.slots = _slots(self.text)
        self.revision = bool(_UPDATE.search(self.text))
        self.alternate = bool(_ALTERNATE.search(self.text))
        self.contested = {}
        if self.revision and (_DISPUTED.search(self.text) or _YES_NO.search(self.text)):
            for field in (_YEAR, _MONTH, _DAY, _QUARTER, "weekday"):
                if field in self.slots:
                    self.contested[field] = self.slots.pop(field)
        # Space-separated keyword lists can ask for several facts, not
        # every block has to repeat every field of the request.
        self.keywords = len([p for p in self.text.split() if _TOPIC.search(p)]) >= 3
        self.period = _date_range(self.text) if _MONTH in self.slots else None
        if self.period:
            for key in (_YEAR, _MONTH, _DAY, _QUARTER):
                self.slots.pop(key, None)
        # Two independent questions need not refer to the same period.
        if (
            self.slots
            and not self.excluded
            and "," in self.text
            and any(
                not _slots(part) and re.search(r"谁|怎么|什么|多少|几[天地时]|多久|哪", part)
                for part in self.text.split(",")
            )
        ):
            self.slots = {}
        self.status = _status(self.text, groups)
        self.signals = [pattern for q, pattern in _SIGNALS if q.search(self.text)]
        self.selecting = bool(self.excluded or self.period or self.slots or self.quotes or self.status)
        self.money = "," not in self.text and _COST.search(self.text)
        self.clock = "," not in self.text and re.search(r"几点|几时", self.text)
        self.quantity = (
            _COUNT.search(self.text) if not self.status and not self.money and "," not in self.text else None
        )
        self.object = ""
        if not self.status and "," not in self.text and (match := _OBJECT.search(self.text)):
            part = re.split(r"的|哪些", match[1])[-1]
            if self.revision:
                part = _UPDATE.sub("", part)
            # In “有哪些清洁安排”, the activity is required, the word 安排 is optional.
            if len(part) >= 4:
                part = re.sub(r"(?:安排|计划|事项|情况|信息|记录|要求|条件|总共|合计)$", "", part)
            if 2 <= len(part) <= 6 and not _GENERIC.search(part) and not re.search("时候|[和与及]|分别", part):
                self.object = part
        self.aliases = [g for g in groups if self.object and g.search(self.object)]
        self.mentions = set()
        self.alternatives = (
            re.findall(r"[\u3400-\u9fff]{2,5}(?=、|以及)", self.text) if "分别" in self.text else []
        )
        self.topics = []
        if self.selecting:
            stripped = self.text
            for pattern in _CALENDAR:
                stripped = pattern.sub(" ", stripped)
            self.topics = _TOPIC.findall(_SEPARATOR.sub(" ", stripped))

    def add_title(self, title):
        if len(title) >= 3 and title in self.text:
            self.mentions.add(title)
        self.mentions.update(part for part in self.topics if part in title)

    def possible(self, name, value, *, single_code=False):
        """Require support for the named object, question or unit on the shortlist."""
        pair = name + " " + value
        if self.alternatives and not self.revision and not any(part[-2:] in pair for part in self.alternatives):
            return False
        if self.mentions and not any(part in pair for part in self.mentions):
            return False
        if self.clock and not re.search(
            r"[0-9一二三四五六七八九十]\s*(?:[点时]|:\d)|早上|上午|下午|晚上|深夜|午间|凌晨|营业时间", value
        ):
            return False
        if self.money and not _PRICE.search(value) and not self.denied(value):
            return False
        if self.quantity and not self.denied(value):
            unit = self.quantity[1]
            if unit and unit not in value and not re.search(r"没有|无剩余|全部|已用完", value):
                return False
            countable = re.sub(r"[a-z][a-z0-9_-]*", "", value)
            if not _QUANTITY.search(countable) and not (unit and re.search(_UNIT + r"\s*" + unit, countable)):
                return False
        if not self.object or any(g.search(pair) for g in self.aliases):
            return True
        if self.object[0] in pair and (len(self.object) < 4 or set(self.object[-2:]).intersection(pair)):
            return True
        return single_code and _dated_action(self.object, value)

    def accepts(self, name, value, nearby=""):
        """Resolve hard selectors before scoring so other periods cannot crowd out a match."""
        pair = name + " " + value
        if any(term in pair for term in self.excluded) or any(term not in pair for term in self.quotes):
            return False
        if self.keywords and nearby:
            pair += " " + nearby
        if self.period and not _within(self.period, pair):
            return False
        if self.slots:
            slots = _slots(pair)
            if any(not wanted.intersection(slots.get(k, ())) for k, wanted in self.slots.items()):
                return False
        if self.status:
            status, target, alternatives = self.status
            return any(
                any(m.lastgroup == status for m in _RULE.finditer(clause))
                and (not target or target in clause or any(g.search(clause) for g in alternatives))
                for clause in _CLAUSE.split(value)
            )
        return True

    def topic(self, focused, titles):
        """Prefer the first named subject over a shared attribute or question preface."""
        corpus = " ".join(titles)
        fallback = ""
        for part in _SUBJECT.findall(_UPDATE.sub(" ", focused)):
            for pos in range(len(part) - 1):
                if part[pos : pos + 2] not in corpus:
                    continue
                end = pos + 2
                while end < len(part) and part[pos : end + 1] in corpus:
                    end += 1
                if end - pos >= 3:
                    return part[pos : min(end, pos + 4)]
                if not fallback:
                    fallback = part[pos:end]
                    # Keep enough of an explicit name to distinguish an
                    # abbreviated project title from a longer namesake.
                    if not pos and len(part) >= 4 and any(self.abbreviation(t, fallback) for t in titles):
                        return part[:4]
        return fallback

    @staticmethod
    def abbreviation(title, prefix):
        pos = title.find(prefix)
        if pos < 0 or (pos and _SUBJECT.fullmatch(title[pos - 1 : pos + 1])):
            return False
        return bool(_ABBREVIATION.match(title, pos + len(prefix)))

    def amended(self, name, value):
        return bool(self.revision and (_AMENDMENT.search(name) or _AMENDMENT.search(value)))

    def old(self, name, value):
        return bool(self.revision and (_SUPERSEDED.search(name) or _SUPERSEDED.search(value)))

    def date_clue(self, value):
        if not self.contested:
            return 0
        actual = _slots(value)
        common = self.contested.keys() & actual.keys()
        if not common:
            return 0
        # Distinguish the proposed date (2) from a different decision (1).
        return 2 if all(actual[k] & self.contested[k] for k in common) else 1

    def denied(self, value):
        return bool(_UNAVAILABLE.search(value))

    def right_entity(self, value):
        return bool(not self.alternate or _ALTERNATE.search(value) or self.denied(value))

    def evidence(self, body):
        return any(pattern.search(body) for pattern in self.signals)


# One explicitly named subject may connect already projected paragraphs.
# Do not carry a name into a different column, heading or unrelated sentence.
_LINK_REQUEST = re.compile(r"谁|哪[家本位个张名]|编号|代号|工单|书目|归还")
_LINK_ROLE = re.compile(
    r"(?:负责|联系|联络|经办|对接|办理|申请|协调|主持|主讲|接待|值班|领队|发起|管理|审核|审批|签收|收件|登记)人"
    r"|(?:承办|主办|签约|委托|供货|合作|执行|施工)(?:方|单位)|供应商|供货商|项目经理|讲师|导师|嘉宾|教练"
)
_LIMITED = re.compile(r"选中|选区|仅(?:看|限)|只(?:看|在)|(?:本|该|这|当前)[页段块]|原文|批注|手记")
_UNASSIGNED = re.compile(r"(?:未|不|待|暂无|没有)(?:指定|安排|分配|决定|定下)|离职|不再|作废|并非|不是|前任|曾任|原任")
_INDIRECT = re.compile(r"关联|对应|领用|领取|归还|借用|借出|名下|负责|承办|主持|主讲|推荐")
_REFERENCE = re.compile(
    r"(?:人|方|单位|团队|公司|供应商|姓名|名称|代号)\s*(?:是|为|:)\s*([\u3400-\u9fff]{2,12})(?=$|[\s,。;.!])"
    r"|由([\u3400-\u9fff]{2,8}?)(?=担任|负责|主讲|主持|出任|牵头|承办|供应)"
    r"|《([^》\n]{2,60})》"
)
_PHONE = r"(?:电话|手机|分机|座机|联系).{0,10}\d{3,}"
_EMAIL = r"@[a-z0-9.-]+"
_LINK_FIELDS = (
    (r"怎么联系|如何联系|联系方式", _EMAIL + "|" + _PHONE),
    (r"分机", r"分机.{0,8}\d{3,}"),
    (r"电话|手机|座机", _PHONE),
    (r"邮箱|邮件|信箱", _EMAIL),
    (
        r"哪里|哪[间栋层]|在哪|地址|地点|房间|工位|办公室|窗口|归还",
        (
            r"\d+\s*[楼室层]|(?:工位|办公室|柜台|窗口|地址|地点|座位)\s*(?:是|为|在|:|\d)"
            r"|位于|常驻|归还(?:到|至|于|在|\s)|(?:在|到|至|于)[\u3400-\u9fff0-9]{1,12}(?:楼|室|厅|柜台|窗口|归还)"
        ),
    ),
    (r"任职|就职|哪个公司|哪家单位|所属机构", r"任职|就职|供职|所属机构|工作单位"),
    (r"代表作|作品|著作|写过", r"《[^》]+》|代表作|著作"),
    (r"作者|谁写|谁著", r"著者|作者|撰写|创作|所著|执笔"),
    (r"费用|价格|报价|预算|多少钱", _PRICE.pattern),
    (r"工期|多久|多长时间|几天|多少天", _DURATION_VALUE),
    (r"几号|哪天|日期|什么时间|何时|几点", _DATE_VALUE),
)
_LINK_FIELDS = tuple((re.compile(ask), re.compile(answer)) for ask, answer in _LINK_FIELDS)
_FIELD_START = re.compile(
    r"^(?:其|该|办公|联系|个人|预计|应当|应|每.)?"
    r"(?:电话|手机|分机|座机|邮箱|邮件|信箱|地址|地点|房间|工位|办公室|柜台|窗口|位于|常驻|归还"
    r"|任职|就职|供职|所属|工作单位|作者|著作|代表作|报价|费用|价格|单价|预算|工期|日期|时间|[\d¥￥])"
)
_END = re.compile(r"[。;!?\n]")
_DIRECTORY = re.compile(r"通讯|联络|联系|电话|分机|邮箱|名册|名录|工位|窗口|位置|地址|办公|座位")
_ENTITY_LABEL = re.compile(r"^(?:姓名|编号|名称|工单|设备编号|登记人|联系人)\s*:\s*")
_CARD_NAME = re.compile(r"(?:姓名|联系人|登记人)\s*:\s*[\u3400-\u9fff]{2,6}。?")
_CARD_FIELD = re.compile(
    r"(?:(?:工作|联系|办公|个人)?(?:电话|手机号?|分机|座机|邮箱|地址|地点|工位|房间)|办公室|工作单位|所属机构)"
    r"\s*(?:[:是为]|\s)\s*[^,;。!?\n]{1,64}。?"
)
_FIELD_LABEL = re.compile(r"^([\u3400-\u9fff]{2,10}?)(?:是|为|:|\s)")
_BOUNDARY = re.compile(r"$|[\s,.。;:》·的在于由为]|常驻|任职|就职|供职|联系|电话|分机|手机|邮箱|地址|位于|工位|报价|价目")


class _Fragment(NamedTuple):
    key: tuple
    title: str
    text: str


def _subject_at_boundary(text, subject):
    pos = text.find(subject)
    if pos <= 0:
        return pos == 0
    before = text[pos - 1]
    return not "\u3400" <= before <= "\u9fff" or before in "在为于的由"


class EvidencePair:
    """One bounded join on an exact identity. Never fetch, infer or traverse other pages."""

    revised = False

    @classmethod
    def start(cls, intent, code):
        if intent.selecting or intent.alternate or _LIMITED.search(intent.text):
            return None
        role = _LINK_ROLE.search(intent.text)
        revised = intent.revision or bool(role and _CURRENT.search(intent.text))
        if revised and (not role or _FORMER.search(intent.text) or len(set(_LINK_ROLE.findall(intent.text))) != 1):
            return None
        if not role and not _LINK_REQUEST.search(intent.text):
            return None
        fields = [answer for ask, answer in _LINK_FIELDS if ask.search(intent.text)]
        if not fields:
            return None
        codes = set(code.findall(intent.text))
        if codes:
            if len(codes) != 1 or (not role and not _INDIRECT.search(intent.text)):
                return None
            subject = codes.pop()
            if re.fullmatch(r"q[1-4]|v\d+", subject):
                return None
        elif revised:
            topic = _CHANGE_PREFIX.sub("", intent.text[:role.start()])
            topic = re.sub(r"^(?:麻烦|请问|帮我|我想|查一下|问一下|关于)+", "", topic)
            subject = _CHANGE_SUFFIX.sub("", topic.strip()).strip()
            if len(subject) > 24 or not _TOPIC.fullmatch(subject):
                return None
        else:
            topic = re.sub(r"^(?:麻烦|请问|帮我|我想|查一下|问一下|关于)+", "", intent.text)
            subject = re.split(r"的|是|由|要|哪|何|怎么|如何|什么|编号|代号|应该|谁|[\s,;。!?]", topic, maxsplit=1)[0]
            if role:
                subject = re.sub(re.escape(role[0]) + r"(?:在|叫|去)?$", "", subject)
            subject = re.sub(r"(?:推荐|指定|分配|选择)$", "", subject)
            if len(subject) > 24 or not _TOPIC.fullmatch(subject):
                return None
        return (_RevisionPair if revised else cls)(code, fields, subject, role[0] if role else "", intent.text)

    def __init__(self, code, fields, subject, role, question=""):
        self.code = code
        self.fields = fields
        self.question = question
        self.collect = len(subject) >= 5 and subject.endswith(("领用", "领取"))
        self.subject = subject[:-2] if self.collect else subject
        self.identifier = bool(code.fullmatch(self.subject))
        self.role = role
        if role:
            self.label = re.compile(
                re.escape(role)
                + r"(?:\s*(?:是|为|:|叫|由)\s*|\s+)([\u3400-\u9fff]{2,12}?)(?:担任|出任|兼任)?(?=$|[\s,。;.!])"
            )
            verb = re.sub(r"(?:人|方|单位)$", "", role)
            self.assignment = re.compile(r"由([\u3400-\u9fff]{2,8}?)(?:担任|出任|兼任)?" + re.escape(verb))
        self.remaining = 300_000
        self.blocks_left = 16_384
        self.seeds = []
        self.targets = []
        self.previous = None
        self.overflow = False
        self.complete = False
        self.phone_lines = {}

    def names(self, value):
        if self.role:
            return set(self.label.findall(value)) | set(self.assignment.findall(value))
        terms = {v for row in _REFERENCE.findall(value) for v in row if v}
        terms.update(c for c in self.code.findall(value) if c != self.subject and not re.fullmatch(r"q[1-4]|v\d+", c))
        return terms

    @staticmethod
    def identifies(value, term):
        # Keep actual names and identifiers out of the global regexp cache.
        pos = value.find(term)
        while pos >= 0:
            left = not pos or value[pos - 1].isspace() or value[pos - 1] in ",;。:《"
            if left and _BOUNDARY.match(value, pos + len(term)):
                return True
            pos = value.find(term, pos + 1)
        return False

    def _subject(self, name, value):
        subject = self.subject
        if self.identifier:
            return (
                subject in value and subject in self.code.findall(value)
                or subject in name and subject in self.code.findall(name)
            )
        if self.collect:
            return any(subject + verb in value for verb in ("领取", "领用"))
        return (
            _subject_at_boundary(name, subject)
            or _subject_at_boundary(value, subject)
            or any(
                _subject_at_boundary(name, subject[:pos]) and subject[pos:] in value
                for pos in range(3, len(subject) - 1)
            )
        )

    def _adjacent(self, current, value, blocks, index):
        previous = self.previous
        self.previous = None
        if current.key[2] == 0 and len(value) <= 60:
            label = value.strip()
            if (
                len(label) <= 16 or _ENTITY_LABEL.match(label) or label.rstrip(":") == self.subject
                or self.role and label.endswith((self.role, self.role + ":"))
            ):
                self.previous = current, label, current.key, 0
        if previous and index > 0 and current.key[2] == 0:
            row, text, last, count = previous
            before, now = blocks[index - 1], blocks[index]
            if (
                last == (current.key[0], before["id"], 0)
                and now.get("type") not in ("h1", "h2", "h3")
                and all(before.get(k) == now.get(k) for k in ("columns", "side", "columnPath"))
            ):
                # Carry an explicit identity across a short, contiguous run of
                # labelled card fields. Only requested fields become evidence.
                if count < 4 and len(value) <= 80 and _CARD_NAME.fullmatch(text) and _CARD_FIELD.fullmatch(value.strip()):
                    self.previous = row, text, current.key, count + 1
                elif count:
                    return None, ""
                return row, text
        return None, ""

    def observe(self, key, title, name, excerpt, value, blocks=(), index=-1):
        if self.overflow:
            return
        self.remaining -= len(value)
        self.blocks_left -= 1
        if self.remaining < 0 or self.blocks_left < 0:
            self.overflow = True
            return
        current = _Fragment(key, title, excerpt)
        previous, prior = self._adjacent(current, value, blocks, index)

        if not self._associate(current, name, value, previous, prior):
            fields = {f for f in self.fields if f.search(value)}
            if fields:
                heading = bool(previous) and blocks[index - 1].get("type") in ("h1", "h2", "h3")
                self.targets.append((current, name, value, fields, previous, prior, heading))
        self.overflow = self.overflow or len(self.seeds) + len(self.targets) >= 256

    def _associate(self, current, name, value, previous, prior):
        same = self._subject(name, value)
        joined = value
        evidence = [current]
        if prior and (
            not same and prior.rstrip(":") == self.subject
            or self.role and prior.endswith((self.role, self.role + ":")) and _SUBJECT.fullmatch(value.strip(" 。"))
        ):
            joined = prior + " " + value
            evidence = [previous, current]
            same = self._subject(name, joined)
        if same:
            if self.role and self.role not in joined and self.role[:2] not in joined:
                return True
            names = self.names(joined)
            if not names or _UNAVAILABLE.search(joined) or _UNASSIGNED.search(joined):
                return True
            if len(names) > 1 or self.identifier and self.role and set(self.code.findall(joined)) - {self.subject}:
                self.overflow = True
                return True
            self.seeds.append((names.pop(), evidence, joined))
        return same

    def _attribute(self, value):
        label = _FIELD_LABEL.match(value)
        return _FIELD_START.match(value) or label and label[1] in self.question

    def _local_fields(self, value, term, fields):
        # Keep "name, phone, email" together. Stop on a new subject.
        supported = set()
        for sentence in _END.split(value):
            active = False
            for clause in sentence.split(","):
                clause = clause.strip()
                if self.identifies(clause, term):
                    rest = clause.partition(term)[2].lstrip(" 》:")
                    active = not rest.startswith("的") or self._attribute(rest[1:])
                elif not active or not self._attribute(clause):
                    active = False
                if active:
                    supported.update(f for f in fields if f.search(clause))
        return supported

    def match(self):
        if self.overflow or len(self.seeds) != 1:
            return None
        term, seed, source = self.seeds[0]
        requested = {f for f in self.fields if not f.search(source)}
        if not requested:
            return None
        targets = {}
        titled, destinations = set(), {}
        for row, name, value, fields, previous, prior, heading in self.targets:
            same_page = row.key[0] == seed[0].key[0]
            if (same_page and not self.revised) or _UNASSIGNED.search(value) or _UNAVAILABLE.search(value):
                continue
            target = [row]
            if self.identifies(value, term):
                fields = self._local_fields(value, term, fields)
            else:
                if not self._attribute(value):
                    continue
                if _ENTITY_LABEL.sub("", prior).strip(" :。") == term:
                    target = [previous, row]
                elif same_page or heading or not self.identifies(name, term):
                    continue
            for field in requested.intersection(fields):
                if field in targets:
                    # A single named record may provide a mobile and a desk
                    # number, but two records (or two of one kind) conflict.
                    if field.pattern == _PHONE and self.phone_lines.get(targets[field][-1].key) == row.key:
                        targets[field].append(row)
                        continue
                    return None
                targets[field] = target
                destinations[row.key[0]] = name
                if name == term:
                    titled.add(row.key[0])
        if not targets:
            return None
        # A name alone does not join unrelated project notes. Require
        # complementary directories or one uniquely titled record.
        if len(destinations) > 1 and not self.code.fullmatch(term) and (
            len(titled) > 1 or any(name != term and not _DIRECTORY.search(name) for name in destinations.values())
        ):
            return None
        self.complete = targets.keys() == requested
        return list(dict.fromkeys(seed + [row for field in self.fields for row in targets.get(field, ())]))

    def rerank(self, ordered, limit):
        """Keep evidence atomic. A matching field alone cannot identify its owner."""
        if self.overflow:
            return [], ordered
        if not self.seeds:
            if not self.role:
                return [], ordered
            # A contact field without an assignment or the requested role
            # cannot on its own answer a question about a specific project.
            detached = {
                row.key for row, name, value, *_ in self.targets
                if self.role not in name and self.role not in value and self._attribute(value)
            }
            return [], [key for key in ordered if key not in detached]
        pair = self.match()
        if not pair or len(pair) > limit:
            # A generic field can also win a lexical vote. Do not surface
            # someone else's number when the heading was absent or ambiguous.
            origins = {rows[0].key[0] for _, rows, _ in self.seeds}
            other = {row.key for row, *_ in self.targets if row.key[0] not in origins}
            seed = self.seeds[0][1] if pair else []
            return seed, [key for key in ordered if key not in other]
        if self.complete:
            pages = {row.key[0] for row in pair}
            ordered = [key for key in ordered if key[0] in pages]
        return pair, ordered


# Temporal signals only qualify an explicit subject + role assignment.
# Never infer chronology from page order, dates on contact cards or a score.
_NOW = r"(?:现任|新任|现行|最新|目前|现在|当前|如今|最终|(?:调整|修订|变更|更正|更新)后)"
_CURRENT = re.compile(_NOW)
_SWITCH = r"(?:改|换|调整|变更|更换|更正|修订|更新)(?:成|为|由)"
_FORMER = re.compile(r"初始|最初|旧任|前任|曾任|原任|原先|原来|(?:调整|修订|变更|更正|更新)前|旧(?:安排|方案|排班|通讯录)")
_WITHDRAWN = re.compile(r"撤回|撤销|取消|无效|失效|作废|废止|卸任|离任|辞任|尚未|未定|暂缓|待确认|[未不]生效")
_REVOCATION = re.compile(
    rf"(?:上述|本次|该|这次|此次|以上|前述)(?:任命|变更|通知|调整|安排|决定|修订).{{0,10}}?(?:{_WITHDRAWN.pattern})"
)
_PROPOSED = re.compile(r"拟(?:任|由|将|把)|建议|候选|待核实|计划|是否|[?？]|[不未](?:将|把|应|得)|暂定|不宜|禁止|考虑|拒绝")
_NOTICE_PREFIX = re.compile(r"[0-9.年月日/\s-]*(?:补充|备注|更正|说明|更新)?")
_STAFF_NOTICE = re.compile(r"的?(?:补充(?:公告|说明|通知)|(?:人事|任命|任免)(?:变更|调整)?(?:通知|公告|通告))")
_CHANGE_TITLE = re.compile(r"变更|修订|调整|更正|更新|定稿|决议")
_CHANGE_PREFIX = re.compile(rf"^(?:请问|关于|按|根据|在)?\s*{_NOW}(?:方案|安排|通知|规定)?(?:的|中|里)?[\s,:]*")
_CHANGE_SUFFIX = re.compile(rf"的?{_NOW}?的?$")
_CHANGE_LEAD = re.compile(rf"(?:^|[\s:·。]|将|把|关于|{_NOW})$")
_CHANGE_INTRO = re.compile(rf"^(?:的|{_NOW}|已|现|[\s:])+")
_CHANGE_END = re.compile(rf"{_SWITCH}\s*:?$")
_NAME = r"([\u3400-\u9fff]{2,12}?)"


class _RevisionPair(EvidencePair):
    """A declared change and its unambiguous, currently visible contact card."""

    revised = True

    def __init__(self, code, fields, subject, role, question):
        super().__init__(code, fields, subject, role, question)
        self.withdrawn = False
        self.revoked_pages = set()
        self.replaced = {}
        self.pending = None
        self.cards = {}
        self.appointment = re.compile(
            re.escape(role) + rf"\s*(?:(?:从|由){_NAME})?(?:已|现|{_NOW})?"
            + rf"(?:({_SWITCH})\s*:?|是|为|:|叫|由|\s)\s*{_NAME}(?:担任|出任|兼任)?"
        )
        verb = re.sub(r"(?:人|方|单位)$", "", role)
        self.delegation = re.compile(r"(改?由)" + _NAME + r"(?:担任|出任|兼任)?" + re.escape(verb) + r"人?")

    def _statement(self, clause):
        value = _CHANGE_INTRO.sub("", clause).strip(" .")
        if match := self.appointment.fullmatch(value):
            old, verb, current = match.groups()
            return current, old, bool(verb)
        if match := self.delegation.fullmatch(value):
            return match[2], None, match[1] == "改由"
        return None, None, False

    def _about(self, title, clause):
        prefix, found, suffix = clause.partition(self.subject)
        if self.identifier:
            codes = set(self.code.findall(clause))
            if (codes or set(self.code.findall(title))) != {self.subject}:
                return None
        elif found:
            if not _CHANGE_LEAD.search(prefix) and not _WITHDRAWN.search(prefix):
                return None
        else:
            lead, hit, rest = title.partition(self.subject)
            rest = rest.removeprefix("的")
            if not hit or not _CHANGE_LEAD.search(lead) or (
                rest and not _ABBREVIATION.match(rest) and not rest.startswith(self.role) and not _CURRENT.match(rest)
            ):
                return None
        return suffix if found else clause

    def names(self, value):
        return {person for part in _CLAUSE.split(value) if (statement := self._about(self.subject, part))
                and (person := self._statement(statement)[0])}

    def _attribute(self, value):
        # Every recognised card label must also participate in uniqueness.
        return _CARD_FIELD.fullmatch(value.strip()) or super()._attribute(value)

    def _local_fields(self, value, term, fields):
        # A punctuation separator can stand for a line break within a single
        # labelled record. Do not let a second identity supply its fields.
        if _ENTITY_LABEL.match(value):
            parts = [part.strip() for part in re.split(r"[,;/]", value)]
            if len(parts) > 1 and _CARD_NAME.fullmatch(parts[0]):
                if not all(_CARD_FIELD.fullmatch(part) for part in parts[1:]):
                    return set()
                value = ",".join(parts)
        return super()._local_fields(value, term, fields)

    def _card(self, row, name, value):
        # Two explicit records cannot be made unique just because one happens
        # to contain the requested field. Count identities, not contact fields.
        label = _CARD_NAME.match(value)
        if label and value[label.end():].lstrip()[:1] in ("", ",", ";", "/"):
            term, identity = _ENTITY_LABEL.sub("", label[0]).strip(" 。"), row.key
        elif _CARD_FIELD.fullmatch(value) and _SUBJECT.fullmatch(name):
            term, identity = name, None
        else:
            return
        if _SUPERSEDED.search(name) or _FORMER.search(name):
            return
        old_page, old_label = self.cards.get(term, (row.key[0], None))
        if old_page != row.key[0] or old_label and identity and old_label != identity:
            self.cards[term] = (None, None)
        else:
            self.cards[term] = (old_page, identity or old_label)
        self.overflow |= len(self.cards) >= 256

    def _associate(self, current, name, value, previous, prior):
        # A dated correction may precede the original entry in a log. A
        # separate notice must identify the subject, even if it omits the role.
        if _REVOCATION.search(value):
            for part in _CLAUSE.split(value):
                notice = _REVOCATION.search(part)
                if not notice:
                    continue
                if self.identifier:
                    mentioned = set(self.code.findall(part)) or set(self.code.findall(name))
                    relevant = mentioned == {self.subject}
                    if mentioned and self.subject not in mentioned:
                        continue
                else:
                    prefix = part[:notice.start()].rstrip(" 的:")
                    # Joint minutes can explicitly name a different entity
                    # of the same kind. Bare or ambiguous notices still veto
                    # the page, regardless of which entry was seen first.
                    if (len(self.subject) >= 4 and len(prefix) >= 4 and self.subject not in prefix
                            and prefix not in self.subject and prefix.endswith(self.subject[-2:])
                            and not prefix.startswith(("该", "本", "此", "原", "上述", "前述", "相关", "以上"))
                            and _SUBJECT.fullmatch(prefix)):
                        continue
                    lead, found, rest = name.partition(self.subject)
                    relevant = (
                        prefix.endswith(self.subject) and _CHANGE_LEAD.search(prefix[:-len(self.subject)])
                        or found and _CHANGE_LEAD.search(lead) and _NOTICE_PREFIX.fullmatch(prefix)
                        and (_ABBREVIATION.match(rest) or _STAFF_NOTICE.fullmatch(rest))
                    )
                self.revoked_pages.add(current.key[0])
                if relevant:
                    self.withdrawn = True
        evidence = [current]
        if self.pending:
            rows, prefix = self.pending
            self.pending = None
            if previous == rows[-1] and _SUBJECT.fullmatch(value.strip(" 。")):
                value = prefix + " " + value
                evidence = rows + evidence
            else:
                self.withdrawn = True
        elif prior and prior.rstrip(": ") == self.subject:
            value = prior + " " + value
            evidence = [previous, current]
        if self.subject not in name and self.subject not in value:
            self._card(current, name, value.strip())
            return False

        if self.subject in name and self.role in name and _WITHDRAWN.search(name + " " + value):
            self.withdrawn = True
        scoped = follow = False
        for clause in re.split(r"[,;。!?]", value):
            clause = clause.strip()
            contextual = follow and clause.startswith(("现改由", "改由"))
            follow = False
            if self.role not in clause and ("由" not in clause or self.role[:2] not in clause):
                continue
            statement = clause if contextual else self._about(name, clause)
            if not statement:
                continue
            scoped = follow = True
            context = name + " " + clause
            if (_WITHDRAWN.search(context) or _UNAVAILABLE.search(clause) or _UNASSIGNED.search(clause)
                    or _REVOCATION.search(value)):
                self.withdrawn = True
                continue
            proposal = name + " " + value
            if self.subject.endswith("计划"):
                proposal = proposal.replace(self.subject, " ")
            if (_SUPERSEDED.search(context) or _FORMER.search(context) or _ALTERNATE.search(context)
                    or _PROPOSED.search(proposal)):
                continue
            if statement.rstrip(": ").endswith(self.role) or _CHANGE_END.search(statement):
                self.pending = evidence, value
                continue
            person, old, changed = self._statement(statement)
            if not (changed or _CURRENT.search(context) or _CHANGE_TITLE.search(name)
                    or _CURRENT.fullmatch(value.partition(",")[0].strip())):
                continue
            if not person:
                if self.role in clause:
                    self.withdrawn = True
                continue
            if old and changed and self.replaced.setdefault(old, person) != person:
                self.withdrawn = True
            self.seeds.append((person, evidence, value))
        if not scoped:
            self._card(current, name, value.strip())
        return scoped

    def _exact_number(self):
        # A direct line and an extension both match the phone signal. Prefer
        # an explicit label only inside the very same identified card.
        phone = next((field for field in self.fields if field.pattern == _PHONE), None)
        kinds = set(re.findall(r"电话|手机|座机", self.question))
        if not phone or len(kinds) != 1:
            return
        wanted = kinds.pop()
        cards = {}
        for row, _, value, fields, previous, prior, _ in self.targets:
            if (
                previous and phone in fields and _CARD_NAME.fullmatch(prior) and _CARD_FIELD.fullmatch(value)
                and (label := re.match(r"^(?:工作|联系|办公|个人)?(电话|手机|座机|分机)", value))
            ):
                cards.setdefault(previous.key, []).append((label[1], fields, row.key))
        for entries in cards.values():
            labels = [kind for kind, _, _ in entries]
            if wanted == "电话" and "电话" not in labels:
                lines = [key for kind, _, key in entries if kind in ("手机", "座机")]
                if len(lines) == 2 and set(labels) >= {"手机", "座机"}:
                    self.phone_lines[lines[0]] = lines[1]
                    for kind, fields, _ in entries:
                        if kind == "分机":
                            fields.discard(phone)
                continue
            for kind, fields, _ in entries:
                if kind != wanted:
                    fields.discard(phone)

    def rerank(self, ordered, limit):
        # Only an explicit "from X to Y" retires another current assignment.
        # A withdrawal, two unresolved changes or a partial label fail closed.
        if any(rows[0].key[0] in self.revoked_pages for _, rows, _ in self.seeds):
            self.withdrawn = True
        self.seeds = [seed for seed in self.seeds if seed[0] not in self.replaced]
        if self.replaced:
            # Accept only a single directed line of succession. Distinct
            # branches and cycles do not define a trustworthy latest holder.
            predecessors = {new: old for old, new in self.replaced.items()}
            cursor = self.seeds[0][0] if len(self.seeds) == 1 else None
            while cursor in predecessors:
                cursor = predecessors.pop(cursor)
            if predecessors or len(set(self.replaced.values())) != len(self.replaced):
                self.withdrawn = True
        detached = {row.key for row, *_ in self.targets}
        if self.pending or self.withdrawn or self.overflow or len(self.seeds) != 1:
            return [], [key for key in ordered if key not in detached]
        person, seed, _ = self.seeds[0]
        self.targets = [
            target for target in self.targets
            if not any(pattern.search(target[1] + " " + target[2]) for pattern in
                       (_FORMER, _SUPERSEDED, _WITHDRAWN, _ALTERNATE))
            and not (not self.identifies(target[2], person) and _ENTITY_LABEL.match(target[5]) and
                     _ENTITY_LABEL.sub("", target[5]).strip(" :。") != person)
        ]
        self._exact_number()
        pair = None if self.cards.get(person) == (None, None) else self.match()
        if pair and len(pair) <= limit:
            return pair, []
        return (seed if len(seed) <= limit else []), []


# A second vote needs an explicit subject AND a requested property. Candidate
# keys are always locators in the caller's single pass, never a lookup request.
_LINK = re.compile(r"""<a\b[^<>]{0,512}\shref=["']#/([A-Za-z0-9_-]+)(?:\?block=([A-Za-z0-9_-]+))?["']""")
_RELATION = re.compile(r"采用|使用|用的|选[定用购]|指定|配备|购[买入]|采购|订购|预订|预约|参[见照考]|提到|引用|依据|按照|目的地|教[材具]|型号|批号|要求")
_TAGGED = re.compile(r"[\u3400-\u9fff]{2,16}[-_][a-z]+[-_]?\d[a-z0-9_-]*")
_BINDING = re.compile(r"(?:^.{1,28}?(?:是|为|:)|采用|使用|选[定用购]|配备|指定|是|为|:|" + _INDIRECT.pattern + r")\s*("
                      + _TAGGED.pattern + r"|[\u3400-\u9fff]{3,16})[。.]?$")
_REQUIRED = re.compile(r"(?:需要|必须|务必)[\u3400-\u9fff]{0,5}?(?:哪些|哪几[种类项份个])([\u3400-\u9fff]{2,8})$")
_MANDATORY = re.compile(r"^(?:必[备带交填需]|所需|必须|需要|务必|应当)(?:准备|携带|带|提交|出示|提供)?的?")
_OPTIONAL = re.compile(r"无需|无须|不必|不需|可选|选填|非必")
_TOPIC_OBJECT = re.compile(r"^([\u3400-\u9fff]{7,28})的")
_DOC_KIND = re.compile(r"(?:管理|使用|技术|票务|安全|通行|入场|住宿|操作)?(?:规定|规则|参数|指南|手册|说明|须知|指引|办法|时刻表)$")
_DESTINATION = re.compile(r"[\u3400-\u9fffa-z0-9_-]{3,22}")
_ASPECT = re.compile(r"计划|已经|准备|即将|将|已")
_UNIT_NAME = r"(?:工作组|小组|部门|团队|班组|单位|组|机构|公司|班级)"
_MEMBERSHIP = re.compile(r"(?:(?:所在|所属)的?" + _UNIT_NAME + r"|属于|加入|隶属于?)(?:是|为|:)?")
_ROLE_PATH = re.compile(r"的?(?:(?:所在|所属)?的?(" + _UNIT_NAME + r")的?)?(?:所|正在)?"
                        r"(使用|采用|借用|租用|参考|领用|选用|配备)的?([\u3400-\u9fff]{4,29})$")
_DUTY = re.compile(r"^([\u3400-\u9fff]{2,8}?)(?:必须|须|需|应当)(?=\S)")
_LABEL = re.compile(r"^([\u3400-\u9fff]{2,12}?)(?:\s*(?:是|为|:|在|不超过|不少于|需要|应当)\s*|\s+|(?=\d))(\S.{0,120})")
_TIME_ACTION = re.compile(r"^([\u3400-\u9fff]{2,8}?(?:后|时))(?:需要|应当|先|必须|请)")
_GENERIC_LABEL = re.compile(r"^(?:是的|计划|资料|情况|型号|编号|名称|项目|内容|信息|详情|活动|说明|记录|时间|要求|条件|位置)$")
_UNCERTAIN = re.compile(
    r"参考用|仅供参考|已取消|已撤销|无关|以往|此前|未定|待核实|不清楚|未知|过期|原方案|旧(?:工程|计划|项目)|暂未|尚未|错误|示例"
    r"|不(?:能|可|得|应|用|采用|建议)|是否|[?？]|禁止|撤回|过时|取消|避免|没有|未(?:采用|使用|指定)"
)


class Complement:
    """An exact page reference, identifier or named object can reserve a second result."""

    @classmethod
    def start(cls, intent, code, groups=()):
        q = intent.text
        if intent.alternate or _LIMITED.search(q) or len(q) < 8:
            return None
        values = set(code.findall(q))
        if len(values) > 1 or any(re.fullmatch(r"q[1-4]|v\d+", value) for value in values):
            return None
        prefix = re.sub(r"^(?:麻烦|请问|请|帮我|查一下|关于|哪个.{1,6}是给)+", "", q)
        chain = None
        if role := _LINK_ROLE.search(prefix):
            path = _ROLE_PATH.fullmatch(prefix, role.end())
            topic = prefix[:role.start()]
            revised = _CURRENT.search(topic)
            source = next(iter(values), _CHANGE_SUFFIX.sub("", _CHANGE_PREFIX.sub("", topic)).strip())
            if (not path or intent.selecting or _FORMER.search(q) or intent.revision and not revised
                    or not values and not _TOPIC.fullmatch(source)):
                return None
            request = re.split(r"是|有哪|多少|怎么|在哪|什么|如何|哪[些几]", path[3], 1)[0]
            if len(request) < 4 or not path[1] and _FIELD_START.match(request):
                return None
            owner = (_RevisionPair if revised else EvidencePair)(code, (), source, role[0], q)
            chain = (owner, path[2], request, bool(path[1]))
        elif intent.revision:
            return None
        stem = _TOPIC_OBJECT.match(prefix) if not values else None
        if not (chain or stem or _RELATION.search(q) or values and _INDIRECT.search(q) or re.search("分别|[和与及,]", q)):
            return None
        # Only a request for a mandatory list can defer its status check to
        # the destination. A date, quoted subject or exclusion still binds.
        required = _REQUIRED.search(q) if values else None
        if required and _OPTIONAL.search(q):
            return None
        scoped = values and intent.slots and not intent.status and all(len(v) == 1 for v in intent.slots.values())
        mandatory = required and intent.status and intent.status[0] == "required" and not intent.slots
        if intent.selecting and (not (scoped or mandatory) or intent.period or intent.quotes or intent.excluded):
            return None
        return cls(intent, code, values.pop() if values else "", prefix, groups, required[1] if required else "", stem[1] if stem else "", chain)

    def __init__(self, intent, code, identifier, prefix, groups, required, stem, chain):
        self.q, self.code, self.identifier, self.prefix = intent.text, code, identifier, prefix
        self.slots = intent.slots
        self.chain = chain
        self.origin = None
        self.stem = stem
        self.required = required
        self.relation = _RELATION.search(self.q) or identifier and _INDIRECT.search(self.q)
        self.groups = groups
        self.rows = []
        self.left = 300_000
        self.unbound = set()
        self.target = None
        self.titles = {}

    def page(self, name):
        self.topic = self.subject(name, "")
        self.probes = self._terms(self.topic) if self.topic else ()
        if 2 <= len(name) <= 32:
            # A namesake with no matching field still makes a name ambiguous.
            self.left -= 16 + len(name)
            if self.left < 0:
                self.rows = None
                return
            self.titles[name] = self.titles.get(name, 0) + 1

    def observe(self, key, title, name, text, value, html):
        topic_in_text = self.identifier in value if self.identifier else value.startswith(self.prefix[:3])
        # A later subject may name this page, a code in the text or the
        # block itself. Check every admissible form before discarding it.
        if self.chain:
            owner, _, request, _ = self.chain
            kind = request.partition("的")[0] if "的" in request else request[:2]
            if owner.revised:
                owner.observe(key, title, name, text, value)
            if not (owner.role in value or kind in value or kind in name or _MEMBERSHIP.search(value)):
                return
        elif (
            not topic_in_text
            and not (self.stem and self.stem[:3] in value)
            and not (self.topic and any(pair in value for pair in self.probes))
            and not self.attribute(value, "")
            and not (self.topic and self.attribute(value, self.topic))
            and not (name and value.startswith(name) and self.attribute(value, name))
        ):
            code = self.code.match(value) or ("-" in value[:18] or "_" in value[:18]) and _TAGGED.match(value)
            if not code or not self.attribute(value, code[0]):
                return
        self.left -= len(value) + len(name)
        if (self.left < 0 or len(self.rows) >= 255 or key[2] or len(html) > 8192
                or "#/" in html and len(html) > 930):
            self.rows = None
            return
        refs = _LINK.findall(html) if "#/" in html else []
        if self.chain and "#/" in html and len(refs) != html.count("#/"):
            self.rows = None
            return
        self.rows.append((_Fragment(key, title, text), name, value, refs))

    def subject(self, name, value):
        if self.identifier:
            return self.identifier if self.identifier in self.code.findall(name + " " + value) else ""
        best = ""
        if 4 <= len(name) <= 24 and name in self.q and not _GENERIC_LABEL.fullmatch(name):
            best = name
        for part in (name, value):
            length = 0
            for x, y in zip(self.prefix[:24], part):
                if x != y or not "\u3400" <= x <= "\u9fff":
                    break
                length += 1
            for n in range(length, max(2, len(best)), -1):
                rest = self.prefix[n:]
                if not rest or rest[0] in "的所在和与及, " or _RELATION.match(rest):
                    best = part[:n]
                    break
        return best

    def attribute(self, text, term):
        if text.startswith(term):
            text = text[len(term):].lstrip(" 的:")
        text = text.removeprefix("每日")
        if self.required:
            label = _LABEL.match(text) if _MANDATORY.match(text) else None
            if label and _MANDATORY.sub("", label[1]) == self.required and not _OPTIONAL.search(text):
                return self.required
            return ""
        # Every accepted label begins with a query pair or uses an alias.
        if not self.groups and text[:2] not in self.q:
            return ""
        if match := _LABEL.match(text):
            label = match[1]
            if _GENERIC_LABEL.fullmatch(label):
                return ""
            if label in self.q or len(label) == 4 and label[:2] in self.q and label[2:] in self.q:
                return label
            for group, replacement in self.groups:
                if group.search(label) and (alternative := group.sub(replacement, label)) in self.q:
                    return alternative
            if len(label) >= 4 and label[:-2] in self.q and (
                label.endswith("要求") and _YES_NO.search(self.q)
                or label.endswith(("地址", "位置", "地点")) and re.search("哪里|何处|在哪", self.q)
            ):
                return label[:-2]
        if (action := _TIME_ACTION.match(text)) and action[1] in self.q:
            return action[1]
        return ""

    def _terms(self, subject):
        question = self.q.replace(subject, " ")
        if self.identifier:
            question = _INDIRECT.sub(" ", self.q.partition(subject)[2] or question)
            if self.slots:
                for pattern in (_YMD, *_CALENDAR):
                    question = pattern.sub(" ", question)
        question = re.sub(r"采用|使用|指定|参考|购买|引用|要求|什么|哪种|哪个|多少|分别|(?<=[\u3400-\u9fff])(?<!的)型号", " ", question)
        return tuple(pair for i in range(len(question) - 1) if (pair := question[i:i + 2]).isalnum())

    def _supported(self, subject, value):
        # A page can describe several objects. A shared verb alone cannot
        # assign an unrelated product, reference number or destination.
        if subject[-2:] in value and subject not in value and not value.startswith(("本", "该", "这")):
            return False
        if self.identifier and (verb := _INDIRECT.search(value)) and verb[0] not in self.q:
            return False
        return any(pair in value for pair in self._terms(subject))

    @staticmethod
    def _fields(request, destination):
        # The named object's suffix delimits the requested field, even
        # when there is no second 的. Competing boundaries remain ambiguous.
        for n in range(2, min(len(destination), len(request) - 1, 9)):
            field = request[n:].removeprefix("的")
            if len(field) >= 2 and "的" not in field and destination.endswith(request[:n]):
                yield field

    def references(self, name, lead):
        if len(name) >= (2 if self.chain else 3) and name in lead:
            return True
        core = _DOC_KIND.sub("", name)
        if self.chain:
            return core in lead and any(self._fields(self.chain[2], core))
        return self.stem and len(core) >= 4 and core.endswith(self.stem[-2:]) and core in lead

    def _role_chain(self, safe):
        # Only one path is admissible: assignment -> [membership] ->
        # explicit use of a named object -> its requested property.
        owner, verb, request, via_group = self.chain
        if owner.revised:
            assignment, _ = owner.rerank([], 1)
            if not assignment:
                return []
        term, path, field = owner.subject, [], None
        pin = None
        for hop in range(4):
            if not pin and self.titles.get(term, 0) > 1:
                return []
            options = []
            for row, name, value, refs in safe:
                # A link narrows the next hop within the projection. It is
                # never permission to fetch a page or to follow a namesake.
                if pin and (row.key[0] != pin[0] or pin[1] and row.key[1] != pin[1]):
                    continue
                if not hop and owner.revised:
                    if row == assignment[0]:
                        options.append((row, owner.seeds[0][0], None, refs))
                    continue
                if value.startswith(term):
                    tail = value[len(term):].lstrip(" 的:")
                elif name == term or field and _DOC_KIND.sub("", name) == term:
                    tail = value
                else:
                    continue
                tail = tail.strip(" 。")
                if field:
                    duty = _DUTY.match(tail)
                    label = self.attribute(tail, "")
                    if label == field or duty and field in (duty[1] + word for word in ("要求", "规定", "规则", "须知")):
                        options.append((row, "", None, refs))
                elif not hop:
                    if tail.startswith((owner.role, "由")):
                        options.extend((row, person, None, refs) for person in owner.names(tail))
                else:
                    group = _MEMBERSHIP.match(tail)
                    if hop == 1 and via_group and not group:
                        continue
                    rest = tail[group.end():].lstrip() if group else tail
                    if rest.startswith(verb):
                        destination = rest[len(verb):].lstrip("的为是: ")
                        if _DESTINATION.fullmatch(destination) and "或" not in destination:
                            options.extend((row, destination, label, refs) for label in self._fields(request, destination))
                    elif hop == 1 and group and _TOPIC.fullmatch(rest):
                        options.append((row, rest, None, refs))
            if len(options) != 1 or any(old.key[0] == options[0][0].key[0] for old in path):
                return []
            row, term, field, refs = options[0]
            if refs and (len(refs) != 1 or not term):
                return []
            pin = refs[0] if refs else None
            path.append(row)
            if not hop:
                self.origin = row.key
            if not term:
                return path
        return []

    def _clause_links(self, safe):
        # The clause must repeat the complete subject and action. Only the
        # inserted object name can vary, and it must end in the queried noun.
        stem = self.stem
        for row, _, value, refs in safe:
            if refs or stem[:3] not in value:
                continue
            for part in _CLAUSE.split(value):
                part = part.strip()
                if not part.startswith(stem[:3]) or not part.endswith(stem[-2:]):
                    continue
                # Do not strip an aspect marker from a name. It may appear
                # only between a repeated subject and the same predicate.
                for mark in _ASPECT.finditer(part, 3, len(stem)):
                    i = mark.start()
                    if part.startswith(stem[:i]) and part.startswith(stem[i:i+2], mark.end()):
                        part = part[:i] + part[mark.end():]
                        break
                at = next((i for i, (a, b) in enumerate(zip(stem, part)) if a != b), len(stem))
                term = part[at:]
                noun = stem[at:].removeprefix("的")
                if (at >= 5 and 2 <= len(noun) <= 6 and len(term) >= len(noun) + 2
                        and term.endswith(noun) and _DESTINATION.fullmatch(term) and "或" not in term):
                    yield row, "", "", term

    def match(self):
        if not self.rows:
            return []
        safe = [row for row in self.rows if not any(
            rule.search(row[1] + " " + row[2]) for rule in (_UNAVAILABLE, _UNASSIGNED, _UNCERTAIN, _SUPERSEDED, _ALTERNATE)
        )]
        if self.chain:
            return self._role_chain(safe)
        if self.stem:
            # Reject an unrelated object's field only when a generic final
            # pair is all it shares. Preserve a directly named subject even
            # after a question preamble or a category prefix in the title.
            for row, name, value, _ in self.rows:
                if (name.find(self.stem[-2:]) > 0 and self.stem[-3:] not in name + value
                        and self.stem[:3] not in name + value and self.attribute(value, "")):
                    self.unbound.add(row.key)
            if clauses := list(self._clause_links(safe)):
                return self._resolve(safe, clauses, True)
        subjects = [(self.subject(name, value), row, value, refs) for row, name, value, refs in safe]
        subject = min(
            (item[0] for item in subjects if item[0]),
            key=lambda term: (self.q.find(term), -len(term)),
            default="",
        )
        if self.relation:
            self.unbound.update(
                row.key for topic, row, value, _ in subjects if (not topic or topic != subject) and self.attribute(value, "")
            )
        if not subject:
            return []
        direct, links = {}, []
        for topic, row, value, refs in subjects:
            if topic != subject:
                continue
            clauses = [part.strip() for part in _CLAUSE.split(value) if part.strip()]
            if len(clauses) > 1 and self.identifier and not refs:
                # Do not assemble the identifier and the relation from
                # different sentences, or disregard a second assignment.
                scoped = [part for part in clauses if subject in self.code.findall(part)]
                if not scoped:
                    continue
                if len(scoped) > 1 or "、" in value or any(
                    self.code.search(part) or _AMENDMENT.search(part) or "或" in part
                    for part in clauses if part != scoped[0]
                ):
                    return []
                clauses, value = scoped, scoped[0]
            if self.slots and not self._scope(row, value, True):
                continue
            if prop := self.attribute(value, subject):
                direct.setdefault(prop, []).append(row)
            if len(clauses) != 1:
                continue
            if not self._supported(subject, value):
                continue
            if refs:
                if len(refs) == 1:
                    links.append((row, *refs[0], ""))
                continue
            if not self.relation:
                continue
            codes = set(self.code.findall(value)) - {self.identifier}
            books = re.findall(r"《([^》]{2,32})》", value)
            target = _BINDING.search(value)
            if codes or books:
                if len(codes) + len(books) == 1:
                    term = (codes or books).pop()
                    if target and _TAGGED.fullmatch(target[1]) and target[1].endswith(term):
                        term = target[1]
                    elif _TAGGED.search(value):
                        continue
                    links.append((row, "", "", term))
            elif target and target[1] != subject:
                links.append((row, "", "", target[1]))
        if len(direct) >= 2 and all(len(entries) == 1 for entries in direct.values()):
            rows = [direct[label][0] for label in sorted(direct, key=lambda field: self.q.find(field))]
            if len({r.key[0] for r in rows}) > 1:
                return rows
        return self._resolve(safe, links)

    def _scope(self, row, value, required):
        # The dated/numbered assignment must prove every selector. The
        # linked specification can be undated but cannot contradict it.
        actual = _slots(row.title + " " + value)
        return (not actual and not required) or all(actual.get(key) == wanted for key, wanted in self.slots.items())

    def _resolve(self, safe, links, named=False):
        if len(links) != 1:
            return []
        source, pid, bid, term = links[0]
        self.target = source.key[0], pid, term
        token = self.code.search(term) if not named else None
        title = term
        if named:
            names = [name for name in self.titles if name == term or name.startswith(term) and _DOC_KIND.fullmatch(name[len(term):])]
            if len(names) != 1:
                return []
            title = names[0]
        if term and not token and self.titles.get(title) != 1:
            return []
        fields = {}
        for row, name, value, _ in safe:
            if row.key[0] == source.key[0]:
                continue
            if pid:
                if row.key[0] != pid or bid and row.key[1] != bid:
                    continue
            elif token:
                if set(self.code.findall(name + " " + value)) != {token[0]}:
                    continue
                if (tag := _TAGGED.match(name)) and tag[0] != term:
                    continue
                if term != token[0] and not (name.startswith(term) or value.startswith(term)):
                    continue
            elif name != title:
                continue
            if self.slots and not self._scope(row, value, False):
                continue
            for clause in _CLAUSE.split(value) if named else (value,):
                label = self.attribute(clause.strip(), term)
                if not label:
                    break
                if label in fields:
                    return []
                fields[label] = row
        return [source, *dict.fromkeys(fields[label] for label in sorted(fields, key=self.q.find))] if fields else []

    def detached(self, key, name):
        if key in self.unbound:
            return True
        if not self.target or self.target[0] == key[0]:
            return False
        _, pid, term = self.target
        if pid:
            return key[0] == pid
        return term == name or term in self.code.findall(name) or self.stem and _DOC_KIND.sub("", name) == term
