"""Tool schemas and pure in-memory projections for AI proposals and CLI clients.

Only the Rust server commits notebook changes.
"""
import copy
import datetime as dt
import html
from html.parser import HTMLParser
import json
import math
import re
import time
from urllib.parse import urlsplit
import uuid

READS = {'workspace_info', 'list_pages', 'search_notes', 'get_page', 'list_databases', 'query_database'}
GUARDED = {'update_page', 'edit_block', 'remove_block', 'replace_text', 'update_record','update_table',
           'trash_page', 'restore_page', 'batch', 'add_property','create_view','update_view','reorder_blocks','format_page','link_database','set_widget'}
TEXT_BLOCKS = {'text', 'h1', 'h2', 'h3', 'todo', 'bullet', 'number', 'toggle', 'quote', 'callout', 'code'}
TYPES = ('text', 'number', 'select', 'multi', 'status', 'date', 'check', 'url', 'email',
         'phone', 'file', 'relation', 'created', 'updated', 'id', 'formula', 'rollup')
READ_ONLY = {'formula', 'rollup', 'created', 'updated', 'id'}
RESERVED = {'__proto__', 'prototype', 'constructor'}
COLORS = ['green', 'blue', 'purple', 'yellow', 'orange', 'pink', 'gray', 'red', 'brown']
S = {'type': 'string'}
B = {'type': 'boolean'}
I = {'type': 'integer', 'minimum': 0}
O = {'type': 'object'}
IDENT = {**S, 'minLength': 1, 'maxLength': 120}
PAGE = {'page_id': IDENT}
DB = {'database_id': IDENT}
BLOCK = {**PAGE, 'block_id': IDENT}
PAGE_INFO = {'title': S, 'icon': {**S, 'maxLength': 24}, 'parent_id': {**S, 'description': 'Empty for root.'}}
PAGINATION = {'offset': I, 'limit': {**I, 'minimum': 1, 'maximum': 200}}
COLUMN = {'type': 'object', 'required': ['name', 'type'], 'additionalProperties': False, 'properties': {
    'name': {**S, 'minLength': 1}, 'type': {**S, 'enum': list(TYPES)}, 'options': {'type': 'array', 'items': S},
    'option_colors': {'type':'array','items':{**S,'enum':COLORS},'maxItems':500,
                      'description':'One color for each distinct option, in order. Select, multi and status only.'},
    'target': {**S, 'description': 'Database ID for a relation.'},
    'formula': {**S, 'maxLength':2000, 'description':'Formula expression, evaluated by the web app.'},
    'relation': {**S,'description':'For rollup, relation column name or ID in this database.'},
    'property': {**S,'description':'For rollup, target column name or ID in the related database.'},
    'aggregation':{**S,'enum':['all','uniqueValues','count','empty','filled','unique','percent','percentEmpty',
                              'checked','unchecked','percentChecked','sum','avg','median','min','max','range','earliest','latest']}}}
NO_VALUE={'checked','unchecked','empty','notEmpty','thisWeek','thisMonth','lastMonth','last7','next7'}
def closed_object(fields, required=()):
    return dict(type="object", properties=fields, required=list(required), additionalProperties=False)


CONVERT = ["text", "h1", "h2", "h3", "bullet", "number", "quote", "callout"]
FORMAT_COLORS = ["default", *COLORS]
IDS = dict(type="array", items=IDENT, minItems=1, maxItems=500)
PERCENT = {**I, "maximum": 100}
STYLE = closed_object({
    "block_id": IDENT, "type": {**S, "enum": CONVERT},
    "color": {**S, "enum": FORMAT_COLORS}, "background": B,
    "emoji": {**S, "minLength": 1, "maxLength": 12}, "closed": B,
    "width": {**PERCENT, "minimum": 12, "description": "Image or video width in percent."},
    "align": {**S, "enum": ["left", "center", "right"]},
    "href": {**S, "maxLength": 2048, "description": "HTTPS link on an image. Empty clears."},
    "hide_title": B,
}, ["block_id"])
GROUP = closed_object({
    "left": IDS, "right": IDS,
    "lanes": dict(type="array", minItems=2, maxItems=6, items=IDS,
                  description="Ordered columns, each a list of contiguous block IDs. Keep outline children with their parent."),
    "widths": dict(type="array", minItems=2, maxItems=6, items={**I, "minimum": 1, "maximum": 10000},
                   description="Relative weights, one per lane, for example [38,42,20]."),
    "nested": {**B, "description": "Nest inside one existing lane. Define the outer group first. Three levels maximum."},
})
FORMAT_FIELDS = {
    **PAGE, "full": B, "small": B,
    "showcase": {**B, "description": "Use spacious template styling. Combine presentation with show_toolbar and show_tabs for a compact interactive gallery."},
    "primary_properties": {**IDS, "minItems": 0, "description": "Record only. Show these properties first and fold the others. Empty restores the default."},
    "font": {**S, "enum": ["default","serif","mono","kai","fangsong","rounded","hand","xingkai","weibei"]},
    "cover_block_id": {**IDENT, "description": "Copy an image block from this page as cover. Its body block stays intact."},
    "cover_preset": {**I, "maximum": 11}, "clear_cover": B, "cover_position": PERCENT,
    "cover_mode": {**S, "enum": ["auto","fit","fill"], "description": "Page image only. fit shows the complete image without upscaling, fill crops the banner, auto follows the page layout. Gallery previews are independent."},
    "card_focus_x": PERCENT, "card_focus_y": PERCENT, "clear_card_focus": B,
    "blocks": dict(type="array", items=STYLE, minItems=1, maxItems=500),
    "columns": dict(type="array", items=GROUP, maxItems=100,
                    description="Replace column layout, in document order. Omit to preserve, [] clears. Use lanes or left/right."),
}
WIDGET_FIELDS = {
    **PAGE, "block_id": {**IDENT, "description":"Omit to append. Supply an existing widget ID to replace its settings."},
    "kind": {**S, "enum": ["clock", "calendar", "embed"]},
    "url": {**S, "minLength": 1, "maxLength": 2048, "description":"Public HTTPS page, required for embed only. Loads after viewer consent."},
    "tone": {**S, "enum": ["cream", "sage", "rose", "auto"]},
    "height": {**I, "minimum": 120, "maximum": 1200},
    "caption": {**S, "maxLength": 160},
}
DISPLAY_KEYS = {
    "card_size": "cardSize", "card_ratio": "cardRatio", "fit": "fit",
    "show_page_icon": "showPageIcon", "focus_x": "focusX", "focus_y": "focusY",
    "presentation": "presentation", "show_toolbar": "showToolbar", "show_tabs": "showTabs",
    "show_new": "showNew", "show_card_add": "showCardAdd", "show_edit": "showEdit",
}
VIEW_OPTIONS={
    **{k: B for k in DISPLAY_KEYS},
    'hide_title': B,
    'card_size': {**S, 'enum': ['small','medium','large']},
    'card_ratio': {**S, 'maxLength': 9, 'description':'auto (legacy), original, or W:H such as 16:9, 4:3, 1:1.'},
    'focus_x': PERCENT, 'focus_y': PERCENT,
    'preview': {**IDENT, 'description':'none, content, cover, or a file property name/ID.'},
    'name':{**S,'minLength':1},
    'layout':{**S,'enum':['table','board','list','gallery','calendar','timeline','chart','form']},
    'group_by':{**S,'description':'Property name or ID, empty string clears grouping.'},
    'date_column':{**S,'description':'Date property for timeline or calendar.'},
    'hidden':{'type':'array','items':IDENT,'description':'Hidden property names or IDs. The title stays visible.'},
    'column_order': {**IDS, 'minItems':0, 'description':'Property names or IDs. Remaining columns follow in schema order.'},
    'column_widths': dict(type='array', maxItems=500, items=closed_object(
        {'property':IDENT,'width':{**I,'minimum':60,'maximum':1200}}, ['property','width'])),
    'peek':{**S,'enum':['side','center','full']},
    'wrap_all':B,
    'subitems':{**S,'enum':['nested','flat','parents','children']},
    'logic':{**S,'enum':['and','or']},
    'filters':{'type':'array','maxItems':100,'items':{
        'type':'object','required':['property','op'],'additionalProperties':False,'properties':{
            'property':IDENT,'op':{**S,'enum':['eq','neq','contains','excludes','starts','ends','gt','gte','lt','lte']+sorted(NO_VALUE)},
            'value':{**S,'description':'Text, number as text, date in YYYY-MM-DD, today, tomorrow, yesterday or related page ID.'}}}},
    'sorts':{'type':'array','maxItems':50,'items':{
        'type':'object','required':['property'],'additionalProperties':False,'properties':{'property':IDENT,'desc':B}}},
    'chart':{**S,'enum':['bar','column','line','donut']},
    'chart_value':{**S,'description':'Numeric property to sum. Empty string counts rows.'}
}
# A visual-only request can style an existing view without receiving its schema or records.
STYLE["properties"]["display"] = closed_object({
    **{k: VIEW_OPTIONS[k] for k in DISPLAY_KEYS},
    "view_id": IDENT, "preview": {**S,"enum":["none","cover","content"]},
})
RECORD_FIELDS = {'title': S, 'properties': {**O, 'description': 'Map column names or IDs to values. Use arrays for multi or relation, boolean for check, YYYY-MM-DD for date.'},
                 'parent_record_id':{**S,'description':'Optional parent record ID in the same database. Empty string moves a sub-item to the top level.'}}
SPEC = {
    'workspace_info': ('Read the current revision, name and counts.', {}, []),
    'list_pages': ('List pages, optionally filtering by parent or including rows and trashed pages.',
                   {'parent_id': S, 'include_rows': B, 'trash': B, **PAGINATION}, []),
    'search_notes': ('Find text in page titles, blocks, table cells, filenames and properties. Returns IDs and excerpts.',
                     {'query': S, 'include_rows': B, **PAGINATION}, ['query']),
    'get_page': ('Read a page by ID, including Markdown, typed blocks with stable IDs and record properties.',
                 {**PAGE, 'format': {**S, 'enum': ['both', 'markdown', 'blocks']}, **PAGINATION}, ['page_id']),
    'list_databases': ('List database IDs, property schemas, and view IDs. Set include_settings to return the full source view definitions.',
                       {'page_id': IDENT,'include_settings':B, **PAGINATION}, []),
    'query_database': ('Read records in source order. Match exact property values and/or search text. Formula definitions are in list_databases.',
                       {**DB, 'where': O, 'query': S, **PAGINATION}, ['database_id']),
    'create_page': ('Create a note with optional Markdown, parent and icon.', {**PAGE_INFO, 'markdown': S,
                   'under_toggle_id': {**IDENT,'description':'Insert the new subpage as the first child of this parent page toggle.'}}, ['title']),
    'update_page': ('Rename, change the icon, or move a page. Omitting a field preserves its value.', {**PAGE, **PAGE_INFO}, ['page_id']),
    'append_markdown': ('Append Markdown or insert it after a specific block. Does not replace the current page. Returns block_ids and the first block_id for batch references.',
                        {**PAGE, 'markdown': S, 'after_block_id': IDENT}, ['page_id', 'markdown']),
    'edit_block': ('Update one text block, heading or task. text is plain text. Set checked to toggle a task.',
                   {**BLOCK, 'text': S, 'checked': B, 'type': {**S, 'enum': sorted(TEXT_BLOCKS)}}, ['page_id','block_id']),
    'reorder_blocks': ('Reorder existing top-level blocks without changing their contents. Supply every block ID once. Nested groups move with their parent.',
                       {**PAGE,'block_ids':{'type':'array','items':IDENT,'minItems':1}},['page_id','block_ids']),
    'update_table': ('Edit existing simple table cells by zero-based row and column. Append rows as arrays of plain text.',
                     {**BLOCK, 'cells':{'type':'array','items':{'type':'object','properties':{
                         'row':I,'column':I,'text':S},'required':['row','column','text'],'additionalProperties':False}},
                      'append_rows':{'type':'array','items':{'type':'array','items':S}},
                      'merges':{'type':'array','maxItems':5000,'description':'Replace merged ranges. Zero-based inclusive. Keep only the top-left cell filled. Use [] to unmerge all.',
                                'items':{'type':'object','required':['top','left','bottom','right'],'additionalProperties':False,
                                         'properties':{'top':I,'left':I,'bottom':I,'right':I}}},
                      'header':B,'first_column':B}, ['page_id','block_id']),
    'replace_text': ('Replace an exact, unique text fragment in a text block. Existing formatting is preserved. Use all=true for multiple matches.',
                     {**PAGE, 'block_id': IDENT, 'old': {**S, 'minLength': 1}, 'new': S, 'all': B}, ['page_id','old','new']),
    'remove_block': ('Remove a block (including a linked view) and its nested contents. Only unreferenced owned subpages and databases go to Trash. Use trash_page for a page itself.',
                     BLOCK, ['page_id','block_id']),
    'trash_page': ('Move a page or row to Trash. Descendants are hidden. No permanent deletion.', PAGE, ['page_id']),
    'restore_page': ('Restore a page or row from Trash, including any trashed ancestors.', PAGE, ['page_id']),
    'create_database': ('Create an inline database on a page, or a full database at root when page_id is omitted.',
                        {'page_id': IDENT, 'title': S, 'title_column': S, 'columns': {'type':'array','items':COLUMN}}, ['title']),
    'add_property': ('Add a column to an unlocked database.', {**DB, 'column': COLUMN}, ['database_id','column']),
    'format_page': ('Style a page without rewriting text. Set cover, full width, fonts, block styles, image placement and weighted nested columns. Read get_page for block IDs first.', FORMAT_FIELDS, ['page_id']),
    'set_widget': ('Insert or reconfigure a native clock, calendar or click-to-load sandboxed web embed.', WIDGET_FIELDS, ['page_id','kind']),
    'link_database': ('Append an independent filtered view of an existing authorized database to page_id. Records remain in the source.',
                      {**PAGE, **DB, **VIEW_OPTIONS}, ['page_id','database_id','name','layout']),
    'create_view': ('Add a view to a source database or pass page_id and block_id together for a linked block. Properties accept names or IDs. Does not copy rows.',
                    {**DB,**BLOCK,**VIEW_OPTIONS},['database_id','name','layout']),
    'update_view': ('Configure a database view. For linked views supply page_id and block_id together. Omitted fields are preserved. Supplied filters, sorts and hidden lists replace their prior lists.',
                    {**DB,**BLOCK,'view_id':IDENT,**VIEW_OPTIONS},['database_id','view_id']),
    'create_record': ('Add a row to a database, optionally with a Markdown body.',
                      {**DB, **RECORD_FIELDS, 'markdown': S}, ['database_id','title']),
    'update_record': ('Edit only supplied properties of a database page. Null clears a property.',
                      {**PAGE, **RECORD_FIELDS}, ['page_id']),
    'attach_asset': ('Attach a previously uploaded asset as a block or to a Files property. No filesystem access.',
                     {**PAGE,'asset_id':IDENT,'filename':S,'caption':S,'property':S}, ['page_id','asset_id','filename']),
    'batch': ('Commit mutations in one revision or cancel all. Each operation is {tool,arguments}. A value {"$from":"0.id"} refers to a field of an earlier result.',
              {'operations': {'type':'array','minItems':1,'maxItems':200,'items':{
                  'type':'object','additionalProperties':False,'required':['tool','arguments'],
                  'properties':{'tool':S,'arguments':O}}}}, ['operations'])
}


def tools(read_only=False):
    result = []
    for name, (description, props, required) in SPEC.items():
        read = name in READS
        if read_only and not read:
            continue
        props = dict(props)
        required = list(required)
        if not read:
            props.update(if_revision={**I, 'description':'Read the current revision first. Outdated writes return a conflict.'},
                         dry_run={**B, 'description':'Preview without saving.'},
                         request_id={**S,'minLength':1,'maxLength':128,'description':'Optional idempotency key for safe retries.'})
            if name in GUARDED:
                required.append('if_revision')
        result.append({'name': name, 'description': description, 'inputSchema': {
            'type': 'object', 'additionalProperties':False, 'properties': props, 'required': required},
            'annotations': {'readOnlyHint': read, 'destructiveHint':name in GUARDED, 'openWorldHint':False,
                            'idempotentHint':read}})
    return result


TOOL_MAP = {tool['name']: tool for tool in tools()}


def openapi():
    paths={}
    for entry in tools():
        path='/api/v1/tools/'+entry['name']
        paths[path]={'post':{
            'operationId':entry['name'],'description':entry['description'],
            'parameters':[{'name':'X-Boundless','in':'header','required':True,
                           'schema':{'type':'string','enum':['1'],'default':'1'}}],
            'requestBody':{'required':True,'content':{'application/json':{'schema':entry['inputSchema']}}},
            'responses':{'200':{'description':'Workspace revision and result','content':{'application/json':{'schema':O}}},
                         '409':{'description':'Revision or idempotency conflict'},
                         '422':{'description':'Incorrect arguments'},
                         '423':{'description':'Page or database is locked'}}}}
    return {'openapi':'3.1.0','info':{'title':'AstraNoema (loopback)','version':'1.4.0'},
            'servers':[{'url':'http://127.0.0.1:29664'}],'paths':paths}


class APIError(Exception):
    def __init__(self, message, status=422, code='invalid_arguments', **details):
        super().__init__(message)
        self.status = status
        self.payload = {'error':code, 'message':message, **details}


def require(condition, message, status=422, code='invalid_arguments', **details):
    if not condition:
        raise APIError(message, status, code, **details)


def check_schema(data, schema, key='arguments'):
    kind = schema['type']
    expected = {'string':str, 'boolean':bool, 'integer':int, 'object':dict, 'array':list}[kind]
    require(type(data) is expected, key+' must be '+kind)
    if 'enum' in schema:
        require(data in schema['enum'], key+' must be one of '+', '.join(schema['enum']))
    if kind == 'object':
        props = schema.get('properties', {})
        for name in schema.get('required', []):
            require(name in data, key+'.'+name+' is required')
        for name, value in data.items():
            require(name not in RESERVED, 'Reserved property name')
            if schema.get('additionalProperties') is False:
                require(name in props, 'Unknown field '+key+'.'+name)
            if name in props:
                check_schema(value, props[name], key+'.'+name)
    elif kind=='array':
        require(schema.get('minItems', 0) <= len(data) <= schema.get('maxItems', 100000), key+' has invalid size')
        for i, entry in enumerate(data):
            check_schema(entry,schema['items'],key+'['+str(i)+']')
    elif kind=='integer':
        require(schema.get('minimum',0) <= data <= schema.get('maximum', 2**53-1), key+' is out of range')
    elif kind=='string':
        require(schema.get('minLength',0) <= len(data) <= schema.get('maxLength', 32000000), key+' has invalid length')


def new_id():
    return uuid.uuid4().hex


def timestamp():
    return int(time.time()*1000)


def escape(text):
    return html.escape(text, quote=True).replace('\r\n','\n').replace('\n','<br>')


def _code_span(value):
    size = max((len(run) for run in re.findall(r'`+', value)), default=0) + 1
    fence = '`' * size
    padded = value.startswith('`') or value.endswith('`') or (
        value.startswith(' ') and value.endswith(' ') and value.strip()
    )
    pad = ' ' if padded else ''
    return fence + pad + value + pad + fence


class TextExtractor(HTMLParser):
    def __init__(self, markdown=False):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.markdown = markdown
        self.urls = []
        self.code_start = None
        self.markers = {'strong':'**','b':'**','i':'*','em':'*','s':'~~','del':'~~','strike':'~~'}

    def handle_data(self, data):
        self.parts.append(data)

    def handle_starttag(self, tag, attrs):
        if tag=='br':
            self.parts.append('\n')
        elif self.markdown:
            if tag == 'code':
                self.code_start = len(self.parts)
            elif tag=='a':
                self.urls.append(dict(attrs).get('href',''))
                self.parts.append('[')
            elif tag in self.markers:
                self.parts.append(self.markers[tag])

    def handle_endtag(self, tag):
        if self.markdown:
            if tag == 'code' and self.code_start is not None:
                value = ''.join(self.parts[self.code_start:])
                self.parts[self.code_start:] = [_code_span(value)]
                self.code_start = None
            elif tag=='a' and self.urls:
                self.parts.append(']('+self.urls.pop()+')')
            elif tag in self.markers:
                self.parts.append(self.markers[tag])


def text_of(value, markdown=False):
    if not value:
        return ''
    parser=TextExtractor(markdown)
    parser.feed(value)
    parser.close()
    return ''.join(parser.parts)


def _protect_code(text):
    # Pair equal-width backtick runs before interpreting other markup.
    text = text.replace('\0', '�')
    runs = list(re.finditer(r'`+', text))
    next_run = {}
    close = {}
    for i in reversed(range(len(runs))):
        size = len(runs[i][0])
        if size in next_run:
            close[i] = next_run[size]
        next_run[size] = i
    parts, codes = [], []
    start = 0
    for i, run in enumerate(runs):
        if run.start() < start or i not in close:
            continue
        end = runs[close[i]]
        value = text[run.end():end.start()]
        if value.startswith(' ') and value.endswith(' ') and value.strip():
            value = value[1:-1]
        parts.extend([text[start:run.start()], '\0'])
        codes.append('<code>' + escape(value) + '</code>')
        start = end.end()
    return ''.join(parts) + text[start:], iter(codes)


def inline(text):
    # Keep the proposal preview aligned with the Rust Markdown converter.
    text, codes = _protect_code(text)
    markers = re.compile(r'\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*|\[([^\]]+)\]\((https?://[^\s)<>\x00]+)\)')
    result = []
    end = 0
    for match in markers.finditer(text):
        result.append(escape(text[end:match.start()]))
        if match[4]:
            result.append('<a href="'+escape(match[5])+'" target="_blank" rel="noopener noreferrer">'+escape(match[4])+'</a>')
        else:
            for i, tag in enumerate(('strong', 's', 'em'), 1):
                if match[i] is not None:
                    result.append('<'+tag+'>'+escape(match[i])+'</'+tag+'>')
                    break
        end = match.end()
    result.append(escape(text[end:]))
    return re.sub('\0', lambda _: next(codes), ''.join(result))


def _table_cells(line):
    row = line.strip().removeprefix('|')
    cells, parts = [], []
    pos = 0
    for token in re.finditer(r'\\(?:[\\|]|<br\s*/?>)|<br\s*/?>|\|', row, re.I):
        parts.append(row[pos:token.start()])
        if token[0] == '|':
            cells.append(inline(''.join(parts).strip(' \t')))
            parts.clear()
        else:
            parts.append(token[0][1:] if token[0].startswith('\\') else '\n')
        pos = token.end()
    if pos < len(row) or parts or not cells:
        cells.append(inline((''.join(parts) + row[pos:]).strip(' \t')))
    return cells


def _table_markdown(value):
    return re.sub(r'[\\|]|<br\s*/?>', r'\\\g<0>', text_of(value, True), flags=re.I).replace('\n', '<br>')


def make_block(kind='text', content='', **fields):
    return {'id':new_id(), 'type':kind, 'html':content, **fields}


_MD_TABLE_SEP = re.compile(r'^\s*\|[ :|\-]+\|\s*$')
_MD_TASK = re.compile(r'^(?:[-*+] )?\[([ xX])\](?!\()\s*')
_MD_HEADING = re.compile(r'^(#{1,6})\s+')
_MD_NUMBERED = re.compile(r'^\d+[.)]\s+')
_MD_DIVIDER = re.compile(r'^(?:-{3,}|\*{3,}|_{3,})\s*$')
_MD_IMAGE_LINE = re.compile(r'''^!\[[^\]\n]*\]\((?:[^\s()\n]|\([^\s()\n]*\))+(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)\s*$''')


def _md_lines(markdown):
    normalized = markdown.replace('\r\n', '\n').replace('\r', '\n')
    if not normalized:
        return []
    if normalized.endswith('\n'):
        normalized = normalized[:-1]
    return normalized.split('\n')


def _fence_open(line):
    if not line or line[0] not in ('`', '~'):
        return None
    ch = line[0]
    count = len(line) - len(line.lstrip(ch))
    if count < 3:
        return None
    info = line[count:]
    if ch == '`' and '`' in info:
        return None
    return ch, count, info.strip()


def _is_fence_close(raw, ch, count):
    trimmed = raw.strip()
    return len(trimmed) >= count and all(c == ch for c in trimmed)


def _trim_paragraph_break(line):
    if line.endswith('  '):
        return line.rstrip(' ')
    if line.endswith('\\'):
        slashes = len(line) - len(line.rstrip('\\'))
        if slashes % 2 == 1:
            return line[:-1]
    return line


def markdown_blocks(markdown):
    lines = _md_lines(markdown)
    blocks = []
    para_lines = []
    para_depth = 0

    def flush_paragraph():
        nonlocal para_depth
        if not para_lines:
            return
        last = len(para_lines) - 1
        parts = [
            inline(_trim_paragraph_break(text) if idx < last else text)
            for idx, text in enumerate(para_lines)
        ]
        blocks.append(make_block('text', '<br>'.join(parts), depth=para_depth))
        para_lines.clear()
        para_depth = 0

    i = 0
    while i < len(lines):
        original = lines[i].expandtabs(2)
        line = original.lstrip()
        depth = min(8, (len(original) - len(line)) // 2)
        i += 1
        if not line:
            flush_paragraph()
            continue
        fence = _fence_open(line)
        if fence is not None:
            flush_paragraph()
            ch, count, info = fence
            body = []
            while i < len(lines) and not _is_fence_close(lines[i], ch, count):
                body.append(lines[i])
                i += 1
            if i < len(lines):
                i += 1
            blocks.append(make_block('code', escape('\n'.join(body)), language=info or 'Plain text', depth=depth))
            continue
        if line.startswith('|') and i < len(lines) and _MD_TABLE_SEP.fullmatch(lines[i]) and '-' in lines[i]:
            flush_paragraph()
            rows = [line]
            i += 1
            while i < len(lines) and lines[i].lstrip().startswith('|'):
                rows.append(lines[i])
                i += 1
            cells = [_table_cells(x) for x in rows]
            size = max(map(len, cells))
            for vals in cells:
                vals.extend([''] * (size - len(vals)))
            blocks.append(make_block('table', cells=cells, widths=[160] * size, header=True, first=False))
            continue
        task = _MD_TASK.match(line)
        heading = _MD_HEADING.match(line)
        numbered = _MD_NUMBERED.match(line)
        kind = None
        content = line
        extra = {}
        if task:
            kind = 'todo'
            extra['checked'] = task[1].lower() == 'x'
            content = line[task.end():]
        elif heading:
            kind = 'h' + str(min(3, len(heading[1])))
            content = line[heading.end():]
        elif numbered:
            kind = 'number'
            content = line[numbered.end():]
        elif line[:2] in ('- ', '* ', '+ '):
            kind = 'bullet'
            content = line[2:]
        elif line.startswith('>'):
            kind = 'quote'
            content = line[1:].lstrip()
        elif _MD_DIVIDER.fullmatch(line):
            kind = 'divider'
            content = ''
        if kind is not None:
            flush_paragraph()
            blocks.append(make_block(kind, inline(content), depth=depth, **extra))
            continue
        if _MD_IMAGE_LINE.fullmatch(line):
            flush_paragraph()
            blocks.append(make_block('text', inline(line.rstrip()), depth=depth))
            continue
        if para_lines and para_depth != depth:
            flush_paragraph()
        if not para_lines:
            para_depth = depth
        para_lines.append(line)
    flush_paragraph()
    return blocks


def make_page(title='',parent=None,icon='',markdown='',**extra):
    now=timestamp()
    return dict(id=new_id(), parent=parent, title=title, icon=icon, created=now, updated=now,
                blocks=markdown_blocks(markdown) or [make_block()], props={}, **extra)


def new_doc():
    return dict(schema=1,name='星念笔记 · AstraNoema',home=None,pages={},dbs={},favorites=[])


def page_hidden(doc,page):
    seen=set()
    while page:
        if page.get('trash') or page['id'] in seen:
            return True
        seen.add(page['id'])
        page=doc['pages'].get(page.get('parent'))
    return False


def page_meta(page):
    out={k:page.get(k) for k in ('id','title','icon','created','updated')}
    out.update(parent_id=page.get('parent'), database_id=page.get('db'), trashed=bool(page.get('trash')),
               locked=bool(page.get('locked')), path='#/'+page['id'])
    return out


def get_page(doc,pid,write=False,include_trash=False):
    p=doc['pages'].get(pid)
    require(p and (include_trash or not page_hidden(doc,p)), 'Page not found',404,'not_found')
    if write:
        require(not p.get('locked'), 'Page is locked',423,'locked')
        if p.get('db'):
            db=doc['dbs'].get(p['db'])
            require(db and not doc['pages'][db['page']].get('locked'),'Database page is locked',423,'locked')
    return p


def get_db(doc,did,structure=False):
    db=doc['dbs'].get(did)
    require(db and not db.get('trash') and db.get('page') in doc['pages']
            and not page_hidden(doc,doc['pages'][db['page']]),'Database not found',404,'not_found')
    if structure:
        require(not db.get('locked') and not doc['pages'][db['page']].get('locked'),'Database is locked',423,'locked')
    return db


def get_col(db,key):
    matches=[c for c in db['columns'] if c['id']==key] or [c for c in db['columns'] if c['name']==key]
    require(len(matches)==1,'Unknown or ambiguous property '+key)
    return matches[0]


def record_props(db,p):
    values={}
    for c in db['columns']:
        kind=c['type']
        if kind=='title':
            value=p['title']
        elif kind in ('created','updated'):
            value=p[kind]
        elif kind=='id':
            value=(c.get('prefix','')+'-' if c.get('prefix') else '')+str(p.get('num',''))
        elif kind in ('rollup','formula'):
            continue
        else:
            value=p.get('props',{}).get(c['id'],False if kind=='check' else None)
        values[c['name']]=value
    return values


def block_meta(doc,b):
    out={'id':b['id'],'type':b['type'],'text':text_of(b.get('html'))}
    for name in ('checked','depth','columns','side','language','caption','media','alt','emoji','url','name','page','db','linked','closed','columnWidths','columnPath','columnRatio','columnCount',
                 'color','bg','width','align','href','hideTitle','kind','tone','height'):
        if name in b:
            out[name]=b[name]
    if b['type']=='table':
        out['cells']=[[text_of(v) for v in r] for r in b['cells']]
        out.update(merges=b.get('merges',[]),header=bool(b.get('header')),first_column=bool(b.get('first')))
    if b['type']=='database' and b.get('db') in doc['dbs']:
        out.update(database_id=b['db'],title=doc['dbs'][b['db']]['title'],
                   views=[{k:v[k] for k in ('id','name','layout','preview',*DISPLAY_KEYS.values()) if k in v}
                          for v in b.get('views',[])])
    if b['type'] in ('page','link'):
        out['text']=doc['pages'].get(b.get('page'),{}).get('title','')
    return out


def block_md(doc,b):
    kind=b['type']
    text=text_of(b.get('html'),True)
    prefix={'h1':'# ','h2':'## ','h3':'### ','quote':'> ','bullet':'- ','number':'1. ',
            'callout':'> '+b.get('emoji','💡')+' ','toggle':'- ','divider':'---',
            'todo':'- [x] ' if b.get('checked') else '- [ ] '}.get(kind,'')
    if kind=='code':
        body=text_of(b.get('html'))
        language=b.get('language','')
        char='~' if '`' in language else '`'
        count=max((len(s.strip()) for s in body.split('\n') if not s.strip().strip(char)),default=0)
        fence=char*max(3,count+1)
        return fence+language+'\n'+body+'\n'+fence
    if kind=='table':
        data=['| '+' | '.join(_table_markdown(x) for x in cells)+' |' for cells in b['cells']]
        data.insert(1,'| '+' | '.join(['---']*len(b['cells'][0]))+' |')
        return '\n'.join(data)
    if kind in ('page','link'):
        return '['+doc['pages'].get(b['page'],{}).get('title','')+'](#/'+b['page']+')'
    if kind=='database':
        return '[Database: '+doc['dbs'].get(b['db'],{}).get('title','')+'](boundless:database/'+b['db']+')'
    if kind=='widget':
        return '[Widget: '+b.get('kind','')+'] '+b.get('caption','')
    if kind=='bookmark':
        return '['+b.get('name','')+']('+b.get('url','')+')'
    if b.get('media'):
        m=b['media']
        return ('!' if kind=='image' else '')+'['+(b.get('caption') or m.get('name',''))+']('+(m.get('url') or '/api/assets/'+m.get('asset',''))+')'
    return '  '*min(8,b.get('depth',0))+prefix+text


def document_text(doc,p):
    fields=[p['title']]
    for b in p['blocks']:
        fields.extend([block_md(doc,b),b.get('caption',''),(b.get('media') or {}).get('name','')])
    if p.get('db') in doc['dbs']:
        fields.append(json.dumps(record_props(doc['dbs'][p['db']],p),ensure_ascii=False))
    return '\n'.join(x for x in fields if x)


def slice_results(items,args):
    offset=args.get('offset',0)
    end=offset+args.get('limit',50)
    return {'results':items[offset:end], 'total':len(items), 'next_offset':end if len(items)>end else None}

def read_note(doc,name,args):
    if name=='workspace_info':
        return {'name':'星念笔记 · AstraNoema' if doc['name'] in ('墨页','无界笔记','星念 · AstraNoema') else doc['name'],'homepage':doc.get('home'),
                'page_count':sum(not p.get('db') and not page_hidden(doc,p) for p in doc['pages'].values()),
                'record_count':sum(bool(p.get('db')) and not p.get('template') and not page_hidden(doc,p) for p in doc['pages'].values()),
                'database_count':sum(not d.get('trash') and not page_hidden(doc,doc['pages'].get(d.get('page'))) for d in doc['dbs'].values())}
    if name=='get_page':
        p=get_page(doc,args['page_id'])
        result=page_meta(p)
        result.update(full=bool(p.get('full')),small=bool(p.get('small')),font=p.get('font','default'),
                      has_cover=bool(p.get('cover')),cover_position=p.get('position',50))
        if 'coverMode' in p:
            result['cover_mode']=p['coverMode']
        if 'showcase' in p:
            result['showcase']=p['showcase']
        if 'primaryProperties' in p:
            result['primary_properties']=p['primaryProperties']
        for axis in ('X','Y'):
            if 'cardFocus'+axis in p:
                result['card_focus_'+axis.lower()]=p['cardFocus'+axis]
        if p.get('db') in doc['dbs']:
            result['properties']=record_props(doc['dbs'][p['db']],p)
        opts={'limit':200,**args}
        blocks=slice_results(p['blocks'],opts)
        result.update(total_blocks=blocks['total'],next_offset=blocks['next_offset'])
        if args.get('format')!='markdown':
            result['blocks']=[block_meta(doc,b) for b in blocks['results']]
        if args.get('format')!='blocks':
            parts=[]
            previous_text=False
            for b in blocks['results']:
                # Adjacent paragraphs need a separator when Markdown is written back.
                if previous_text and b['type']=='text':
                    parts.append('')
                parts.append(block_md(doc,b))
                previous_text=b['type']=='text'
            result['markdown']='\n'.join(parts)
        return result
    if name in ('list_pages','search_notes'):
        query=args.get('query','').strip().casefold()
        results=[]
        for p in doc['pages'].values():
            if p.get('template') or p.get('db') and not args.get('include_rows',name=='search_notes'):
                continue
            if args.get('trash',False):
                if not p.get('trash'):
                    continue
            elif page_hidden(doc,p):
                continue
            if 'parent_id' in args and (p.get('parent') or '')!=args['parent_id']:
                continue
            meta=page_meta(p)
            if query:
                text=document_text(doc,p)
                at=text.casefold().find(query)
                if at<0:
                    continue
                meta['excerpt']=text[max(0,at-48):at+len(query)+100]
            results.append(meta)
        results.sort(key=lambda r:(query not in r['title'].casefold(),-r['updated']))
        return slice_results(results,args)
    if name=='list_databases':
        out=[]
        for db in doc['dbs'].values():
            p=doc['pages'].get(db['page'])
            if not p or db.get('trash') or page_hidden(doc,p) or ('page_id' in args and p['id']!=args['page_id']):
                continue
            views=[v if args.get('include_settings') else {k:v[k] for k in ('id','name','layout')}
                   for b in p['blocks'] if b.get('db')==db['id'] and not b.get('linked') for v in b.get('views',[])]
            out.append({'id':db['id'],'title':db['title'],'page_id':p['id'],'columns':db['columns'],'views':views,
                        'locked':bool(db.get('locked')),'subitems':bool(db.get('subitems')),
                        'rows':sum(not page_hidden(doc,doc['pages'].get(i)) for i in db['order'])})
        return slice_results(out,args)
    if name=='query_database':
        db=get_db(doc,args['database_id'])
        filters=[(get_col(db,k),v) for k,v in args.get('where',{}).items()]
        require(all(c['type'] not in ('formula','rollup') for c,_ in filters),'Computed columns are evaluated in the browser')
        query=args.get('query','').strip().casefold()
        results=[]
        for pid in db['order']:
            p=doc['pages'].get(pid)
            if not p or page_hidden(doc,p) or p.get('template'):
                continue
            props=record_props(db,p)
            if any((v not in props[c['name']] if isinstance(props[c['name']],list) and not isinstance(v,list)
                    else props[c['name']]!=v) for c,v in filters):
                continue
            if query and query not in document_text(doc,p).casefold():
                continue
            results.append({**page_meta(p),'properties':props})
        return slice_results(results,args)
    raise APIError('Unknown read operation',404,'unknown_tool')


def build_col(doc,db,definition):
    name=definition['name'].strip()
    require(name and name not in RESERVED and not any(c['name']==name for c in db['columns']),'Property name already used or empty')
    t=definition['type']
    col={'id':new_id(),'name':name,'type':t,'width':{'text':210,'url':245,'date':180,'check':110}.get(t,150),'options':[]}
    if t=='relation':
        target=get_db(doc,definition.get('target'))
        col['target']=target['id']
    if t=='formula':
        expr=definition.get('formula','').strip()
        require(expr,'A formula column needs a formula expression')
        col['formula']=expr
    if t=='rollup':
        rel=get_col(db,definition.get('relation',''))
        require(rel['type']=='relation','The rollup needs a relation property')
        dest=get_db(doc,rel.get('target'))
        prop=get_col(dest,definition.get('property',''))
        col.update(rel=rel['id'],prop=prop['id'],aggregation=definition.get('aggregation','count'))
    if t in ('select','multi','status'):
        choices=definition.get('options') or (['未开始','进行中','已完成'] if t=='status' else [])
        for i,x in enumerate(dict.fromkeys(choices)):
            if x:
                col['options'].append({'name':x,'color':(['gray','blue','green']+COLORS)[i%3] if t=='status' else COLORS[i%len(COLORS)]})
    if 'option_colors' in definition:
        palette=definition['option_colors']
        require(t in ('select','multi','status') and len(palette)==len(col['options']),
                'Supply one color per distinct option')
        for option,color in zip(col['options'],palette):
            option['color']=color
    db['columns'].append(col)
    return col


def parse_value(doc,db,c,value):
    t=c['type']
    require(t not in READ_ONLY,'Property '+c['name']+' is read-only')
    if value is None:
        return None
    if t=='number':
        require(type(value) in (float,int) and abs(value)<1e308,'Expected a finite number')
    elif t=='check':
        require(type(value) is bool,'Expected true or false')
    elif t=='date':
        if type(value) is dict:
            require(set(value)=={'start','end'},'Use a date string or {start,end}')
            parts=[value['start'],value['end']]
        else:
            parts=[value]
        for s in parts:
            require(isinstance(s,str) and re.fullmatch(r'\d{4}-\d\d-\d\d(?:T\d\d:\d\d)?',s),'Use YYYY-MM-DD or YYYY-MM-DDTHH:mm')
            try:
                dt.datetime.fromisoformat(s)
            except ValueError as exc:
                raise APIError('Invalid date') from exc
        require(len(parts)==1 or parts[0]<=parts[1],'End date must not precede start')
    elif t in ('select','status','multi'):
        choices=value if t=='multi' else [value]
        require(isinstance(choices,list) and all(isinstance(s,str) and s for s in choices),'Invalid option(s) for '+c['name'])
        for s in choices:
            if not any(x['name']==s for x in c['options']):
                require(not db.get('locked'),'Cannot add options to a locked database',423,'locked')
                c['options'].append({'name':s,'color':COLORS[len(c['options'])%len(COLORS)]})
        if t=='multi':
            value=list(dict.fromkeys(choices))
    elif t=='relation':
        require(isinstance(value,list) and all(isinstance(i,str) for i in value),'Use an array of page IDs for a relation')
        value=list(dict.fromkeys(value))
        require(not c.get('single') or len(value)<=1,'Only one related page is allowed')
        for pid in value:
            require(get_page(doc,pid).get('db')==c.get('target'),'Related record belongs to the wrong database')
    elif t=='file':
        require(value==[],'Use attach_asset for files')
    else:
        require(isinstance(value,str),'Expected text for '+c['name'])
        if t=='url' and value:
            require(urlsplit(value).scheme in ('https','http') and urlsplit(value).netloc,'Use an HTTP(S) URL')
    return value


def write_props(doc,db,p,props):
    for key,raw in props.items():
        c=get_col(db,key)
        v=parse_value(doc,db,c,raw)
        if c['type']=='title':
            p['title']=v or ''
            continue
        if c['type']=='relation' and c.get('mirror'):
            other_key=c['mirror']
            for pid in set(p['props'].get(c['id'],[])+(v or [])):
                if pid not in doc['pages']:
                    continue
                other=doc['pages'][pid]
                require(not other.get('locked'),'Related page is locked',423,'locked')
                previous=other['props'].get(other_key,[])
                related=[i for i in previous if i!=p['id']]
                if pid in (v or []):
                    related.append(p['id'])
                other['props'][other_key]=related
                other['updated']=timestamp()
        if v is None or v==[] or v=='':
            p['props'].pop(c['id'],None)
        else:
            p['props'][c['id']]=v


def find_block(p,bid):
    for i,b in enumerate(p['blocks']):
        if b['id']==bid:
            return i,b
    raise APIError('Block not found',404,'not_found')


_COLUMN_SLOT = ('columns','side','columnRatio','columnCount','columnWidths','columnPath')


def same_block_lane(a,b):
    """Match the editor's sameLane. Widths are presentation, not lane identity."""
    if not a.get('columns') and not b.get('columns'):
        return True
    if (not isinstance(a.get('columns'),str) or a['columns']!=b.get('columns')
            or a.get('side',0)!=b.get('side',0)):
        return False
    left,right=a.get('columnPath',[]),b.get('columnPath',[])
    return (isinstance(left,list) and isinstance(right,list) and len(left)==len(right)<3
            and all(isinstance(x,dict) and isinstance(y,dict) and x.get('id') and x['id']==y.get('id')
                    and x.get('side')==y.get('side') for x,y in zip(left,right)))


def block_subtree_end(entries,index,end=None):
    root=entries[index]
    if end is None:
        end=index+1
    while (end<len(entries) and entries[end].get('depth',0)>root.get('depth',0)
           and same_block_lane(root,entries[end])):
        end+=1
    return end


def inherit_block_slot(block,anchor):
    if anchor.get('columns'):
        for key in _COLUMN_SLOT:
            if key in anchor:
                block[key]=copy.deepcopy(anchor[key])


def add_blocks(page,blocks,after=None):
    entries=page['blocks']
    if after:
        pos,anchor=find_block(page,after)
        index=block_subtree_end(entries,pos)
        for block in blocks:
            depth=anchor.get('depth',0)+block.get('depth',0)
            require(depth<=8,'Indentation exceeds 8 levels')
            if depth:
                block['depth']=depth
            inherit_block_slot(block,anchor)
    else:
        index=len(entries)
        # Only an otherwise empty page has a replaceable insertion point.
        # Trailing blank blocks on a populated page belong to the author.
        if (index==1 and entries[0]['type']=='text' and not entries[0].get('html')
                and not entries[0].get('depth') and set(entries[0]) <= {'id','type','html','depth'}):
            entries.pop()
            index=0
    entries[index:index]=blocks
    page['updated']=timestamp()


def compact_columns(blocks,removed):
    """Compact just the lanes whose content was removed, promoting surviving nested lanes."""
    def path(b):
        if not isinstance(b.get('columns'),str):return []
        return [dict(id=b['columns'],side=b.get('side',0),widths=b.get('columnWidths')),*b.get('columnPath',[])]
    affected={slot['id']:set() for b in removed for slot in path(b)}
    if not affected:return
    for b in blocks:
        for slot in path(b):
            if slot['id'] in affected:affected[slot['id']].add(slot['side'])
    sides={k:sorted(values) for k,values in affected.items()}
    for b in blocks:
        levels=path(b)
        if not any(s['id'] in sides for s in levels):continue
        kept=[]
        for slot in levels:
            active=sides.get(slot['id'])
            if active is None:
                kept.append(slot)
                continue
            if len(active)<2:continue
            updated=dict(slot,side=active.index(slot['side']))
            if slot.get('widths'):
                w=slot['widths']
                updated['widths']=[w[i] if i<len(w) else 1 for i in active]
            kept.append(updated)
        if not kept or kept[0]['id']!=b['columns']:
            for k in _COLUMN_SLOT:b.pop(k,None)
        if kept:
            first=kept[0]
            b.update(columns=first['id'],side=first['side'])
            if first.get('widths'):b['columnWidths']=first['widths']
            if 'columnCount' in b and first['id'] in sides:b['columnCount']=len(sides[first['id']])
            if len(kept)>1:b['columnPath']=kept[1:]
            else:b.pop('columnPath',None)


def move_page(doc,p,pid):
    require(not p.get('db'),'A record belongs to its database')
    if pid:
        parent=get_page(doc,pid,write=True)
        require(not parent.get('database'),'Use create_record for a database')
        check=parent
        while check:
            require(check['id']!=p['id'],'A page cannot be its own ancestor')
            check=doc['pages'].get(check.get('parent'))
    old=doc['pages'].get(p.get('parent'))
    if old:
        require(not old.get('locked'),'Parent page is locked',423,'locked')
        removed=[b for b in old['blocks'] if b['type']=='page' and b.get('page')==p['id']]
        old['blocks']=[b for b in old['blocks'] if not (b['type']=='page' and b.get('page')==p['id'])] or [make_block()]
        compact_columns(old['blocks'],removed)
        old['updated']=timestamp()
    if pid:
        add_blocks(parent,[make_block('page',page=p['id'])])
    p['parent']=pid or None


def replace_text(p,a):
    matches=[]
    for b in p['blocks']:
        if b['type'] not in TEXT_BLOCKS or ('block_id' in a and b['id']!=a['block_id']):
            continue
        pieces=re.split(r'(<[^>]*>)',b['html'])
        count=0
        for i in range(0,len(pieces),2):
            raw=html.unescape(pieces[i])
            if a['old'] in raw:
                count+=raw.count(a['old'])
                pieces[i]=escape(raw.replace(a['old'],a['new']))
        if count:
            matches.append((b,count,''.join(pieces)))
    count=sum(item[1] for item in matches)
    require(count,'Exact text not found inside a single formatting span',404,'not_found')
    require(count==1 or a.get('all'),'Multiple matches. Specify block_id or all=true.',409,'ambiguous_match',count=count)
    for b,_,content in matches:
        b['html']=content
    return {'replacements':count,'block_ids':[b['id'] for b,_,_ in matches]}


def resolve_refs(value,results):
    if isinstance(value,list):
        return [resolve_refs(x,results) for x in value]
    if not isinstance(value,dict):
        return value
    if set(value)=={'$from'}:
        key=value['$from']
        require(isinstance(key,str) and re.fullmatch(r'\d{1,3}\.(id|database_id|block_id|page_id|view_id)',key),
                'Use $from in the form 0.id or 0.database_id')
        index,field=key.split('.')
        require(int(index)<len(results) and results[int(index)].get(field),'Unknown result reference '+key)
        return results[int(index)][field]
    return {k:resolve_refs(v,results) for k,v in value.items()}


def valid_ratio(value):
    if value in ('auto','original'):
        return True
    if not re.fullmatch(r'[1-9][0-9]{0,3}:[1-9][0-9]{0,3}',value):
        return False
    w,h=map(int,value.split(':'))
    return h <= 4*w and w <= 5*h


def design_url(value):
    # No HTML, credentials, relative paths or local endpoints. The service never fetches this URL.
    match=re.fullmatch(r"https://([A-Za-z0-9.-]+)(?::443)?(?:[/?#][^\s\\\x00-\x1f\x7f]*)?",value)
    if not match:
        return False
    labels=match[1].lower().split('.')
    return (len(labels)>1 and labels[-1] not in ('localhost','local','internal','lan','home')
            and labels[-1].isalpha() and all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',x) for x in labels))


def set_widget(doc,args):
    page=get_page(doc,args['page_id'],write=True)
    require(not page.get('database'),'Widgets belong in page bodies')
    is_embed=args['kind']=='embed'
    require(('url' in args)==is_embed and (not is_embed or design_url(args['url'])),'Only embeds take a public HTTPS URL')
    if 'block_id' in args:
        _,b=find_block(page,args['block_id'])
        require(b['type']=='widget','Select an existing widget')
    else:
        b=make_block('widget')
        add_blocks(page,[b])
    for k in ('kind','url','tone','height','caption'):
        b.pop(k,None)
        if k in args:
            b[k]=args[k]
    page['updated']=timestamp()
    return {'page_id':page['id'],'block_id':b['id'],'kind':b['kind']}


def apply_columns(items,groups):
    """Keep flat stable block IDs. Nesting is a path below the legacy outer column slot."""
    ids=[b['id'] for b in items]
    positions={bid:i for i,bid in enumerate(ids)}
    paths={}
    for g in groups:
        if 'lanes' in g:
            require('left' not in g and 'right' not in g,'Choose lanes or left/right')
            lanes=g['lanes']
        else:
            require('left' in g and 'right' in g,'Supply lanes or left/right')
            lanes=[g['left'],g['right']]
        weights=g.get('widths',[1]*len(lanes))
        require(len(weights)==len(lanes) and 20*min(weights)>=sum(weights),'Supply one weight per column (minimum 5%)')
        chosen=[bid for lane in lanes for bid in lane]
        first=positions.get(chosen[0],-1)
        end=first+len(chosen)
        require(first>=0 and ids[first:end]==chosen,'Columns must be contiguous in document order')
        require(end==len(items) or not items[end].get('depth'),'Keep indentation groups together')
        parent=paths.get(chosen[0],())
        require(bool(parent)==g.get('nested',False) and len(parent)<3 and
                all(paths.get(key,())==parent for key in chosen),'Use disjoint groups or nest inside one lane, up to three levels')
        gid=new_id()
        for side,lane in enumerate(lanes):
            require(not items[positions[lane[0]]].get('depth'),'Keep descendants in their parent column')
            path=parent+({'id':gid,'side':side,'widths':weights},)
            for bid in lane:
                paths[bid]=path
    for b in items:
        for key in ('columns','side','columnRatio','columnCount','columnWidths','columnPath'):
            b.pop(key,None)
        path=paths.get(b['id'])
        if path:
            slot=path[0]
            b.update(columns=slot['id'],side=slot['side'],columnWidths=slot['widths'])
            if len(path)>1:
                b['columnPath']=list(path[1:])


def format_page(doc,args,*,image_source=None):
    page=get_page(doc,args['page_id'],write=True)
    require((FORMAT_FIELDS.keys()-{'page_id'}).intersection(args),'Supply layout changes')
    require(not page.get('database') or not ('columns' in args or 'blocks' in args),'Choose a note for block formatting')
    if 'primary_properties' in args:
        require(page.get('db'),'Choose a database record for property layout')
        db=get_db(doc,page['db'])
        keys=[get_col(db,key)['id'] for key in args['primary_properties']]
        require('title' not in keys and len(keys)==len(set(keys)),'Choose distinct non-title properties')
        if keys:
            page['primaryProperties']=keys
        else:
            page.pop('primaryProperties',None)
    for name in ('full','small','font','showcase'):
        if name in args:
            page[name]=args[name]
    clear=args.get('clear_cover',False)
    require(sum([clear,'cover_block_id' in args,'cover_preset' in args])<=1,'Choose one cover source')
    if clear:
        page.pop('cover',None)
        page.pop('position',None)
    if clear or 'cover_preset' in args:
        page.pop('coverMode',None)
    if 'cover_block_id' in args:
        _,image=find_block(page if image_source is None else image_source,args['cover_block_id'])
        require(image['type']=='image' and image.get('media') and not image.get('upload'),'Select a saved image from this page')
        page.update(cover=copy.deepcopy(image['media']),position=50)
    if 'cover_preset' in args:
        page.update(cover={'preset':args['cover_preset']},position=50)
    if 'cover_mode' in args:
        if args['cover_mode']=='auto':
            page.pop('coverMode',None)
        else:
            require(isinstance(page.get('cover'),dict) and 'preset' not in page['cover']
                    and (page['cover'].get('asset') or page['cover'].get('url')),'Choose an image cover first')
            page['coverMode']=args['cover_mode']
    if 'cover_position' in args:
        require(page.get('cover'),'Set a cover first')
        page['position']=args['cover_position']
    for axis in ('X','Y'):
        key='card_focus_'+axis.lower()
        if args.get('clear_card_focus'):
            require(key not in args,'Choose focus or clear')
            page.pop('cardFocus'+axis,None)
        elif key in args:
            page['cardFocus'+axis]=args[key]
    blocks={b['id']:b for b in page['blocks']}
    seen=set()
    for style in args.get('blocks',[]):
        bid=style['block_id']
        require(bid in blocks and bid not in seen and len(style)>1,'Unknown, repeated or empty block style')
        seen.add(bid)
        b=blocks[bid]
        if 'type' in style and style['type']!=b['type']:
            require(b['type'] in CONVERT and not any(b.get(k) for k in ('aiSpec','agentId','mediaCaption')),
                    'Preserve special block types')
            b['type']=style['type']
        if 'color' in style or 'background' in style:
            require(b['type'] in TEXT_BLOCKS or b['type'] in ('page','link'),'Block does not support colors')
            if style.get('color')=='default':
                require(not style.get('background'),'Specify a background color')
                b.pop('color',None)
                b.pop('bg',None)
            else:
                color=style.get('color',b.get('color'))
                require(color in COLORS,'Specify a color')
                b.update(color=color,bg=style.get('background',False))
        if 'display' in style:
            patch=style['display']
            require(b['type']=='database' and patch.keys()-{'view_id'},'Choose a database view to style')
            view=next((v for v in b['views'] if 'view_id' not in patch or v['id']==patch['view_id']),None)
            require(view,'View not found')
            apply_display(view,patch)
        for key,types in [('emoji',('callout',)),('closed',('toggle',)),('align',('image','video')),
                          ('width',('image','video')),('href',('image',)),('hide_title',('database',))]:
            if key in style:
                require(b['type'] in types,'Unsupported '+key+' for this block')
                require(key!='href' or not style[key] or design_url(style[key]),'Use a public HTTPS image link')
                b['hideTitle' if key=='hide_title' else key]=style[key]
    if 'columns' in args:
        apply_columns(page['blocks'],args['columns'])
    page['updated']=timestamp()
    return {'id':page['id'],'page_id':page['id'],'styled_blocks':len(seen)}


def apply_display(view,patch):
    if 'card_ratio' in patch:
        require(valid_ratio(patch['card_ratio']),'Card ratio must be auto, original or W:H between 1:4 and 5:1')
    for field,key in DISPLAY_KEYS.items():
        if field in patch:
            view[key]=patch[field]
    if patch.get('preview') in ('none','cover','content'):
        view['preview']=patch['preview']


def configure_view(doc,a,create,link=False):
    db=get_db(doc,a['database_id'],structure=True)
    if link or 'page_id' in a or 'block_id' in a:
        require('page_id' in a and (link or 'block_id' in a),'Supply both page_id and block_id for a linked view')
        require('subitems' not in a,'Only the source database can change subitems')
        page=get_page(doc,a['page_id'],write=True)
        require(not page.get('database'),'Choose a note for a linked view')
        if link:
            source=make_block('database',db=db['id'],linked=True,views=[])
            add_blocks(page,[source])
        else:
            _,source=find_block(page,a['block_id'])
            require(source.get('linked') and source.get('db')==db['id'] and source['type']=='database','Expected a linked view of this database')
    else:
        page=doc['pages'][db['page']]
        source=next((b for b in page['blocks'] if b.get('db')==db['id'] and not b.get('linked')),None)
        require(source,'Source database view not found',404,'not_found')
    views=source['views']
    if create:
        v=dict(id=new_id(),name='',layout='table',filters=[],sorts=[],hidden=[],widths={},wrap={},calc={})
        views.append(v)
    else:
        v=next((view for view in views if view['id']==a['view_id']),None)
        require(v,'Source view not found',404,'not_found')
        require(set(VIEW_OPTIONS).intersection(a),'No view changes supplied')
    if 'name' in a:
        title=a['name'].strip()
        require(title and not any(other is not v and other['name']==title for other in views),'View name is empty or in use')
        v['name']=title
    for key in ('layout','peek','logic','chart'):
        if key in a:
            v[key]=a[key]
    if 'hide_title' in a:
        source['hideTitle']=a['hide_title']
    apply_display(v,a)
    if 'preview' in a and a['preview'] not in ('none','cover','content'):
        col=get_col(db,a['preview'])
        require(col['type']=='file','Preview must be a file property')
        v['preview']=col['id']
    if 'subitems' in a:
        db['subitems']=True
        v['subitems']=a['subitems']
    if 'wrap_all' in a:
        v.update(wrapAll=a['wrap_all'],wrap={})
    previous_group = v.get('group')
    if not previous_group or previous_group == v.get('subGroup'):
        v.pop('subGroup', None)
    if 'group_by' in a:
        prop=a['group_by']
        if prop:
            col=get_col(db,prop)
            require(col['type']!='file','Cannot group by files')
            v['group']=col['id']
        else:
            v.pop('group',None)
    if v['layout'] in ('board','chart') and not v.get('group') and 'group_by' not in a:
        group=next((c for c in db['columns'] if c['type'] in ('status','select','multi','check','person')),None)
        if not group and v['layout']=='chart' and db['columns']:
            group=db['columns'][0]
        if group:
            v['group']=group['id']
    if not v.get('group') or v.get('group') == v.get('subGroup'):
        v.pop('subGroup', None)
    if previous_group != v.get('group'):
        v.pop('collapsed', None)
    if 'date_column' in a:
        col=get_col(db,a['date_column'])
        require(col['type']=='date','Expected a date property')
        v['date']=col['id']
    if v['layout'] in ('calendar','timeline') and not v.get('date'):
        date=next((c for c in db['columns'] if c['type']=='date'),None)
        require(date,'Calendar and timeline need a date property')
        v['date']=date['id']
    if 'chart_value' in a:
        value=a['chart_value']
        if value:
            col=get_col(db,value)
            require(col['type'] in ('number','rollup','formula'),'Expected a numeric property')
            v['chartValue']=col['id']
        else:
            v.pop('chartValue',None)
    if 'hidden' in a:
        hidden=[get_col(db,key)['id'] for key in a['hidden']]
        require('title' not in hidden,'Cannot hide the title column')
        v['hidden']=list(dict.fromkeys(hidden))
    if 'column_order' in a:
        order=[get_col(db,key)['id'] for key in a['column_order']]
        require(len(order)==len(set(order)),'Duplicate property in column order')
        v['columnOrder']=order
    if 'column_widths' in a:
        seen=set()
        for item in a['column_widths']:
            col_id=get_col(db,item['property'])['id']
            require(col_id not in seen,'Duplicate property in column widths')
            seen.add(col_id)
            v.setdefault('widths',{})[col_id]=item['width']
    if 'sorts' in a:
        v['sorts']=[dict(col=get_col(db,rule['property'])['id'],desc=rule.get('desc',False)) for rule in a['sorts']]
    if 'filters' in a:
        filters=[]
        for rule in a['filters']:
            col=get_col(db,rule['property'])
            kind,op,value=col['type'],rule['op'],rule.get('value','')
            require(op in NO_VALUE or value,'Expected a filter value')
            if op in ('checked','unchecked'):
                require(kind=='check','Select a checkbox for checked/unchecked')
            if op in ('thisWeek','thisMonth','lastMonth','last7','next7'):
                require(kind in ('date','created','updated'),'Select a date property for relative dates')
            if op not in NO_VALUE:
                if kind=='number':
                    try:
                        require(math.isfinite(float(value)),'Expected a finite filter value')
                    except ValueError as exc:
                        raise APIError('Use a number formatted as text for numeric filters') from exc
                if kind=='relation':
                    require(get_page(doc,value).get('db')==col.get('target'),'Expected a related page ID')
                if kind in ('date','created','updated') and value not in ('today','yesterday','tomorrow'):
                    parse_value(doc,db,{'type':'date','name':'date'},value)
                    value=value[:10]
            filters.append(dict(col=col['id'],op=op,value=value if op not in NO_VALUE else ''))
        v['filters']=filters
    page['updated']=timestamp()
    return {'database_id':db['id'],'page_id':page['id'],'block_id':source['id'],'view_id':v['id'],
            'path':'#/'+page['id']+'?block='+source['id']+'&view='+v['id'],'view':copy.deepcopy(v)}


def parent_record(doc,db,p,parent_id):
    require(not db.get('locked'),'Database is locked',423,'locked')
    if not parent_id:
        p['parent']=db['page']
        return
    parent=get_page(doc,parent_id,write=True)
    require(parent.get('db')==db['id'] and not parent.get('template'),'Parent must be a row in the same database')
    cursor=parent
    visited=set()
    while cursor:
        require(cursor['id']!=p['id'] and cursor['id'] not in visited,'Circular record hierarchy')
        visited.add(cursor['id'])
        cursor=doc['pages'].get(cursor.get('parent'))
    p['parent']=parent_id
    db['subitems']=True


def reorder_blocks(p,ids):
    original=p['blocks']
    by_id={b['id']:b for b in original}
    require(len(ids)==len(by_id)==len(original) and set(ids)==set(by_id),'Supply each block ID exactly once')
    positions={key:i for i,key in enumerate(ids)}
    for previous,b in zip(original,original[1:]):
        grouped=b.get('depth',0)>0 or b.get('columns') and b.get('columns')==previous.get('columns')
        if grouped:
            require(positions[b['id']]==positions[previous['id']]+1,
                    'Keep indented and side-by-side groups together in their original order')
    p['blocks']=[by_id[bid] for bid in ids]


def referenced_nodes(pages,dbs,candidate_pages,candidate_dbs,pins=()):
    """Find live paths into a deletion set. Exclude links inside the removed block run."""
    if not candidate_pages and not candidate_dbs:
        return set()
    edges={}
    def owner(pid):
        seen=set()
        while isinstance(pid,str) and pid in pages and pid not in seen:
            seen.add(pid)
            p=pages[pid]
            if p.get('trash'):return False
            if pid in candidate_pages:return ('page',pid)
            if p.get('db') in candidate_dbs:return ('database',p['db'])
            pid=p.get('parent')
        return None

    def ref(src,dst):
        if dst and src!=dst and src is not False:
            edges.setdefault(src,set()).add(dst)

    def database(key):
        if not isinstance(key,str):return None
        if key in candidate_dbs:return ('database',key)
        return owner(dbs.get(key,{}).get('page'))

    def links(src,value):
        if isinstance(value,str):
            for m in re.finditer(r"""(?:#/|data-ref\s*=\s*["'])([a-zA-Z0-9_-]+)""",value):
                ref(src,owner(m[1]))
        elif isinstance(value,list):
            for part in value:links(src,part)

    # A retained inner database still needs its owning page or record.
    for did in candidate_dbs:
        ref(('database',did),owner(dbs.get(did,{}).get('page')))
    for pid in pins:ref(None,owner(pid))
    for pid,p in pages.items():
        source=owner(pid)
        if source is False:continue
        for b in p['blocks']:
            if b.get('page'):ref(source,owner(b['page']))
            if b.get('db'):ref(source,database(b['db']))
            for k in ('html','cells','url','href'):links(source,b.get(k))
        if p.get('db'):
            for col in dbs.get(p['db'],{}).get('columns',[]):
                v=p['props'].get(col['id'])
                if col.get('type')=='relation' and isinstance(v,list):
                    for target in v:
                        if isinstance(target,str):ref(source,owner(target))
                else:links(source,v)
    for did,d in dbs.items():
        if d.get('trash'):continue
        for c in d['columns']:
            if c['type']=='relation' and c.get('target'):ref(database(did),database(c['target']))
    live=set()
    pending=[None]
    while pending:
        for dst in edges.get(pending.pop(),()):
            if dst not in live:
                live.add(dst)
                pending.append(dst)
    return live


def remove_tree(doc,p,index,stamp,keep_parent=False):
    entries=p['blocks']
    root=entries[index]
    require(root['type'] not in ('page','database') or root['type']=='database' and root.get('linked'),
            'Cannot remove a page or source database block')
    end=block_subtree_end(entries,index)
    run=entries[index:end]
    del entries[index:end]
    compact_columns(entries,run)
    if not entries:entries.append(make_block())
    pages,dbs=doc['pages'],doc['dbs']
    children={b['page'] for b in run if b['type']=='page' and not b.get('linked') and pages.get(b['page'],{}).get('parent')==p['id']}
    sources={b['db']:b for b in run if b['type']=='database' and not b.get('linked') and dbs.get(b['db'],{}).get('page')==p['id']}
    kept=referenced_nodes(pages,dbs,children,sources,[doc.get('home'),*doc.get('favorites',[])])
    remaining={b['page'] for b in entries if b['type']=='page' and b.get('page')}
    for key in children:
        if ('page',key) in kept:
            if not keep_parent and key not in remaining and not pages[key].get('trash'):
                get_page(doc,key,write=True)['parent']=None
        elif not pages[key].get('trash'):
            get_page(doc,key,write=True).update(trash=stamp,removedAt=index)
    for key,source in sources.items():
        if ('database',key) in kept:continue
        d=get_db(doc,key,structure=True)
        rows=[k for k in d['order']+d['templates'] if k in pages and not pages[k].get('trash')]
        d.update(trash=stamp,removed=dict(block=source,index=index,rows=rows))
        for k in rows:pages[k]['trash']=stamp
    return {'removed_block_id':root['id'],'removed_blocks':len(run)}


def write_note(doc,name,a,store):
    if name=='batch':
        results=[]
        for i,operation in enumerate(a['operations']):
            tool=operation['tool']
            require(tool in SPEC and tool not in READS and tool!='batch','Invalid batch operation '+tool)
            _,fields,required=SPEC[tool]
            try:
                args=resolve_refs(operation['arguments'],results)
                check_schema(args,{'type':'object','properties':fields,'required':required,'additionalProperties':False})
                results.append(write_note(doc,tool,args,store))
            except APIError as exc:
                exc.payload['failed_index']=i
                raise
        return {'results':results}
    now=timestamp()
    if name=='create_page':
        p=make_page(title=a['title'],icon=a.get('icon',''),markdown=a.get('markdown',''))
        doc['pages'][p['id']]=p
        if a.get('parent_id'):
            move_page(doc,p,a['parent_id'])
        if 'under_toggle_id' in a:
            require(a.get('parent_id'),'Select a parent page for the toggle')
            parent=doc['pages'][a['parent_id']]
            i,toggle=find_block(parent,a['under_toggle_id'])
            require(toggle['type']=='toggle' and toggle.get('depth',0)<8,'Select a toggle with room for a child')
            link=parent['blocks'].pop()
            require(link['type']=='page' and link.get('page')==p['id'],'Missing new page block')
            link['depth']=toggle.get('depth',0)+1
            inherit_block_slot(link,toggle)
            parent['blocks'].insert(i+1,link)
        if not doc.get('home'):
            doc['home']=p['id']
        return page_meta(p)
    if name=='create_database':
        if a.get('page_id'):
            p=get_page(doc,a['page_id'],write=True)
            require(not p.get('database'),'Select a note for an inline database')
        else:
            p=make_page(a['title'],database=True,full=True)
            doc['pages'][p['id']]=p
            if not doc.get('home'):
                doc['home']=p['id']
        db=dict(id=new_id(),page=p['id'],title=a['title'],order=[],seq=0,templates=[],columns=[
            dict(id='title',type='title',name=a.get('title_column') or '名称',width=280,options=[])])
        doc['dbs'][db['id']]=db
        for c in a.get('columns',[]):
            build_col(doc,db,c)
        view=dict(id=new_id(),name='表格',layout='table',filters=[],sorts=[],hidden=[],widths={},wrap={},calc={})
        b=make_block('database',db=db['id'],views=[view])
        add_blocks(p,[b])
        return {'database_id':db['id'],'page_id':p['id'],'block_id':b['id'],'view_id':view['id'],'columns':db['columns']}
    if name in ('create_view','update_view','link_database'):
        return configure_view(doc,a,name!='update_view',link=name=='link_database')
    if name=='format_page':
        return format_page(doc,a)
    if name=='set_widget':
        return set_widget(doc,a)
    if name=='add_property':
        db=get_db(doc,a['database_id'],structure=True)
        c=build_col(doc,db,a['column'])
        doc['pages'][db['page']]['updated']=now
        return {'database_id':db['id'],'column':c}
    if name=='create_record':
        db=get_db(doc,a['database_id'])
        parent=get_page(doc,db['page'],write=True)
        db['seq']+=1
        p=make_page(a['title'],parent=parent['id'],markdown=a.get('markdown',''),db=db['id'],num=db['seq'])
        doc['pages'][p['id']]=p
        db['order'].append(p['id'])
        if 'parent_record_id' in a:
            parent_record(doc,db,p,a['parent_record_id'])
        for c in db['columns']:
            if c['type']=='status' and c['options']:
                p['props'][c['id']]=c['options'][0]['name']
        write_props(doc,db,p,a.get('properties',{}))
        parent['updated']=now
        return {**page_meta(p),'properties':record_props(db,p)}
    p=get_page(doc,a['page_id'],write=True,include_trash=name=='restore_page')
    result={}
    if name=='update_page':
        require(set(PAGE_INFO).intersection(a),'Specify title, icon, or parent_id')
        if 'title' in a:
            p['title']=a['title']
            if p.get('database'):
                db=get_db(doc,p['blocks'][0]['db'],structure=True)
                db['title']=a['title']
        if 'icon' in a:
            p['icon']=a['icon']
        if 'parent_id' in a:
            move_page(doc,p,a['parent_id'])
    elif name=='trash_page':
        p['trash']=now
    elif name=='restore_page':
        require(not doc['dbs'].get(p.get('db'),{}).get('trash'),'Restore the database from Trash in the web app first.')
        parent=p
        while parent:
            if parent.get('trash'):
                require(not parent.get('locked'),'Ancestor is locked',423,'locked')
                parent.pop('trash')
            parent=doc['pages'].get(parent.get('parent'))
    elif name=='update_record':
        db=get_db(doc,p.get('db'))
        require('title' in a or a.get('properties') or 'parent_record_id' in a,'Specify title, properties or parent_record_id')
        if 'parent_record_id' in a:
            parent_record(doc,db,p,a['parent_record_id'])
        if 'title' in a:
            p['title']=a['title']
        write_props(doc,db,p,a.get('properties',{}))
        result['properties']=record_props(db,p)
    elif name=='append_markdown':
        require(not p.get('database'),'Use create_record for a database')
        blocks=markdown_blocks(a['markdown'])
        require(blocks,'Markdown is empty')
        add_blocks(p,blocks,a.get('after_block_id'))
        result['block_ids']=[b['id'] for b in blocks]
        result['block_id']=blocks[0]['id']
    elif name=='reorder_blocks':
        reorder_blocks(p,a['block_ids'])
        result['block_ids']=a['block_ids']
    elif name=='update_table':
        _,b=find_block(p,a['block_id'])
        require(b['type']=='table','The target must be a simple table, not a database')
        require(a.get('cells') or a.get('append_rows') or 'header' in a or 'first_column' in a or 'merges' in a,'No cell changes')
        cells=b['cells']
        size=len(cells[0])
        for entry in a.get('cells',[]):
            x,y=entry['column'],entry['row']
            require(x<size and y<len(cells),'Cell is outside the table')
            cells[y][x]=escape(entry['text'])
        for line in a.get('append_rows',[]):
            require(len(line)<=size,'Row has more values than columns')
            cells.append([escape(text) for text in line]+['']*(size-len(line)))
        if 'header' in a:
            b['header']=a['header']
        if 'first_column' in a:
            b['first']=a['first_column']
        if 'merges' in a or b.get('merges'):
            taken=set()
            for rect in a.get('merges',b.get('merges',[])):
                top,left,bottom,right=(rect[k] for k in ('top','left','bottom','right'))
                require(top<=bottom<len(cells) and left<=right<size and (top,left)!=(bottom,right),'Invalid merged range')
                for y in range(top,bottom+1):
                    for x in range(left,right+1):
                        require((y,x) not in taken,'Merged ranges overlap')
                        require((y,x)==(top,left) or not text_of(cells[y][x]),'Clear covered cells explicitly, or unmerge first.')
                        taken.add((y,x))
            if 'merges' in a:
                b['merges']=a['merges']
        result.update(rows=len(cells),columns=size,block_id=b['id'])
    elif name in ('edit_block','remove_block'):
        i,b=find_block(p,a['block_id'])
        if name=='edit_block':
            require(b['type'] in TEXT_BLOCKS,'Only textual blocks can be edited with edit_block')
            require(any(k in a for k in ('type','text','checked')),'Specify text, type or checked')
            if 'type' in a:
                b['type']=a['type']
            if 'text' in a:
                b['html']=escape(a['text'])
            if 'checked' in a:
                require(b['type']=='todo','Only a task can be checked')
                b['checked']=a['checked']
            result['block']=block_meta(doc,b)
        else:
            keep_parent=getattr(store,'keep_child_parent',None)
            result=remove_tree(doc,p,i,now,keep_parent and keep_parent(p['id']))
    elif name=='replace_text':
        result=replace_text(p,a)
    elif name=='attach_asset':
        key=a['asset_id']
        require(re.fullmatch('[a-f0-9]{64}',key),'Invalid asset ID')
        meta=store.asset(key)
        require(meta,'Upload asset first',404,'not_found')
        mime,size=meta
        filename=a['filename'].split('/')[-1].split('\\')[-1]
        require(filename and len(filename)<=255,'Invalid filename')
        m={'asset':key,'name':filename,'mime':mime,'size':size}
        if a.get('property'):
            c=get_col(get_db(doc,p.get('db')),a['property'])
            require(c['type']=='file','Property must be Files & media')
            p['props'].setdefault(c['id'],[]).append(m)
        else:
            require(not p.get('database'),'Attach files to a record, not a database')
            kind=mime.split('/')[0]
            b=make_block(kind if kind in ('image','video','audio') else 'file',media=m,caption=a.get('caption',''))
            add_blocks(p,[b])
            result['block_id']=b['id']
    else:
        raise APIError('Unknown operation',404,'unknown_tool')
    p['updated']=now
    return {**page_meta(p),**result}
