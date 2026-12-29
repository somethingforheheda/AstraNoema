"""Question constraints evaluated only on the current, already projected text.

Dates and identifiers are literal selectors. A lookup for an *uncompleted*
task is a filter, but "has the task been completed?" can be answered either way.
No predicate below reads a page by ID or retains a query across requests.
"""

import re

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
_ALTERNATE = re.compile(r"备选|替补|候补|备用|备援|替代|第二家|第二位")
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

    def possible(self, name, value):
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
        return self.object[0] in pair and (len(self.object) < 4 or bool(set(self.object[-2:]).intersection(pair)))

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


# One exact, explicitly named intermediate subject may connect two projected
# paragraphs. A destination still has to supply the requested kind of fact.
_LINK_REQUEST = re.compile(r"谁|哪[家本位个张名]|编号|代号|工单|书目|负责人|协调人|承办方|主持人|主讲人|归还")
_REFERENCE = re.compile(
    r"(?:人|方|单位|团队|公司|供应商|姓名|名称|代号)\s*(?:是|为|:)\s*([\u3400-\u9fff]{2,12})(?=$|[\s,。;.!])"
    r"|由([\u3400-\u9fff]{2,8}?)(?=担任|负责|主讲|主持|出任|牵头|承办|供应)"
    r"|《([^》\n]{2,60})》"
)
_LINK_FIELDS = (
    (r"怎么联系|如何联系|联系方式|分机|电话|邮箱|邮件", r"@[a-z0-9.-]+|(?:电话|手机|分机|联系).{0,10}\d{3,}"),
    (
        r"哪里|哪[个间栋层]|在哪|地址|地点|房间|工位|窗口|归还",
        r"\d+\s*[楼室层号]|工位|办公室|柜台|窗口|地址|位于|常驻|归还",
    ),
    (r"任职|就职|哪个公司|哪家单位|所属机构", r"任职|就职|供职|所属机构|工作单位"),
    (r"代表作|作品|著作|写过", r"《[^》]+》|代表作|著作"),
    (r"作者|谁写|谁著", r"著者|作者|撰写|创作|所著|执笔"),
    (r"费用|价格|报价|预算|多少钱", _PRICE.pattern),
    (r"工期|多久|多长时间|几天|多少天", _DURATION_VALUE),
    (r"几号|哪天|日期|什么时间|何时", _DATE_VALUE),
)
_LINK_FIELDS = tuple((re.compile(ask), re.compile(answer)) for ask, answer in _LINK_FIELDS)


class EvidencePair:
    """Bounded, request-local join. No page lookup, no second read, no recursion."""

    @classmethod
    def start(cls, intent, code):
        if intent.selecting or intent.revision or not _LINK_REQUEST.search(intent.text):
            return None
        fields = [answer for ask, answer in _LINK_FIELDS if ask.search(intent.text)]
        topic = re.sub(r"^(?:麻烦|请问|帮我|我想|查一下|关于)+", "", intent.text)
        subject = re.split(r"的|是|由|要|哪|何|怎么|如何|什么|编号|代号|应该|谁|[\s,;。!?]", topic, maxsplit=1)[0]
        if not fields or len(subject) > 24 or not _TOPIC.fullmatch(subject):
            return None
        role = re.search(r"([\u3400-\u9fff]{2})[人方](?=的|是|在|叫|[,。]|$)", intent.text)
        return cls(code, fields, subject, role[1] if role else "")

    def __init__(self, code, fields, subject, role):
        self.code = code
        self.fields = fields
        # Action aliases apply only after an exact recipient. Keep original
        # names, reference identifiers and the quoted text untouched.
        self.collect = len(subject) >= 5 and subject.endswith(("领用", "领取"))
        self.subject = subject[:-2] if self.collect else subject
        self.role = role
        self.remaining = 300_000
        self.seeds = []
        self.targets = []
        self.overflow = False

    def names(self, value):
        terms = {v for row in _REFERENCE.findall(value) for v in row if v}
        terms.update(c for c in self.code.findall(value) if not re.fullmatch(r"q[1-4]|v\d+", c))
        return terms

    def observe(self, key, title, name, excerpt, value):
        if self.overflow:
            return
        self.remaining -= len(value)
        if self.remaining < 0 or len(self.seeds) + len(self.targets) >= 256:
            self.overflow = True
            return
        subject = self.subject
        same = (
            subject in name
            or subject in value
            or any(subject[:pos] in name and subject[pos:] in value for pos in range(3, len(subject) - 1))
        )
        if same:
            if self.collect and not any(subject + verb in value for verb in ("领取", "领用")):
                return
            if self.role and self.role not in name and self.role not in value:
                return
            names = self.names(value)
            if len(names) == 1 and not _UNAVAILABLE.search(value):
                self.seeds.append((names.pop(), key, title, excerpt))
        elif any(f.search(value) for f in self.fields):
            self.targets.append((key, title, name, excerpt, value))

    def match(self):
        if self.overflow or len(self.seeds) != 1:
            return None
        term, seed, title, excerpt = self.seeds[0]
        if any(f.search(excerpt) for f in self.fields):
            return None
        token = re.compile(
            r"(?:^|[\s,;。:《])" + re.escape(term) + r"(?=$|[\s,.。;:》的在于由为]|常驻|任职|就职|供职)"
        )
        targets = [
            (key, label, text)
            for key, label, name, text, value in self.targets
            if key[0] != seed[0] and (name == term or token.search(value))
        ]
        if len(targets) != 1:
            return None
        return [(seed, title, excerpt), targets[0]]
