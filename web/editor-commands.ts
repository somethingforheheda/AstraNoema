// Slash command catalog, popup menu, @mention menu and IME-safe command keyboard controller.
// Standalone leaf module with an explicit typed host interface and zero reverse dependencies.

export type BlockTypeSpec = readonly string[]

export interface SlashChoice {
  id: string
  icon: string
  zh: string
  en: string
  aliases: string
  group: string
  shortcut?: string
  run?: (onInserted: () => void) => void
}

export interface SlashGroupResult {
  group: string
  rows: SlashChoice[]
}

export interface CommandBlock {
  id: string
  type: string
  html?: string
  depth?: number
  columns?: string | readonly unknown[]
  side?: number
  columnRatio?: number
  aiSpec?: unknown
  agentId?: string
}

export interface CommandPage<B extends CommandBlock = CommandBlock> {
  id: string
  title?: string
  blocks: B[]
  locked?: boolean
  database?: boolean
}

export interface ColumnPlacementResult {
  kind: 'columns' | 'tree' | 'block'
  at: number
}

export interface InsertKindOptions {
  replace?: boolean
  below?: boolean
  onInserted?: () => void
  source?: { type: string; html?: string }
  chart?: 'bar' | 'column' | 'line' | 'donut'
}

export interface MentionPersonTarget {
  id: string
  name: string
  run?: never
}

export interface MentionActionTarget {
  id?: undefined
  name?: string
  run: () => void
}

export type MentionTarget = MentionPersonTarget | MentionActionTarget

export interface SlashInputEventLike {
  type: string
  data?: string | null
  inputType?: string
}

export interface PopoverBox extends HTMLElement {
  reposition?: () => void
}

export interface PopoverOptions {
  sheet?: boolean
  cls?: string
  width?: number
  focus?: HTMLElement | null
  arrows?: boolean
  vertical?: boolean
  minVertical?: number
  anchorRect?: () => DOMRect | undefined
  close?: (reason?: string) => void
}

export interface RectLike {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export type ChildContent = Node | string | null | undefined | boolean | readonly ChildContent[]

export interface EditorCommandsHost<
  B extends CommandBlock = CommandBlock,
  P extends CommandPage<B> = CommandPage<B>,
> {
  readonly blockTypes: Readonly<Record<string, BlockTypeSpec>>
  readonly mediaTypes: readonly string[]
  readonly extraPrefixes?: Readonly<Record<string, readonly string[]>>
  isDatabaseCommand(type: string): boolean
  isStructureCommand(type: string): boolean
  canEditStructure(p: P): boolean
  blockEditable(p: P, b: B): boolean
  columnPlacement(blocks: readonly B[], b: B): ColumnPlacementResult | null
  resolveChartType(query: string): 'bar' | 'column' | 'line' | 'donut'
  insertKind(p: P, b: B, type: string, opts?: InsertKindOptions): void
  getSlashExtras(p: P, b: B, fromTyping: boolean): SlashChoice[]
  getMentionPages(p: P, queryLower: string): P[]
  getMentionItems(p: P, queryLower: string, onSelect: (who: MentionTarget) => void): ChildContent[]
  title(p: P): string
  locationFor(p: P): string
  pageIcon(p: P): Node | string
  plain(html: string | undefined): string
  offsetOf(el: HTMLElement): number
  saveRange(): Range | null
  restoreRange(range: Range): void
  wrapRange(
    el: HTMLElement,
    range: Range,
    tag: string,
    attrs: Readonly<Record<string, string>>,
    text: string,
  ): void
  isComposingInput(target?: EventTarget | null): boolean
  stop(e: Event): void
  L(zh: string, en?: string): string
  h(
    tag: string,
    props?: Readonly<Record<string, string | null | undefined>>,
    ...kids: ChildContent[]
  ): HTMLElement
  div(cls: string, ...kids: ChildContent[]): HTMLElement
  span(cls: string, ...kids: ChildContent[]): HTMLElement
  grow(): HTMLElement
  icon(name: string, size?: number): HTMLElement
  input(
    value: string,
    placeholder: string,
    onChange: ((value: string) => void) | null,
    opts?: Readonly<Record<string, string>>,
  ): HTMLInputElement
  label(text: string): HTMLElement
  btn(
    name: string | null,
    text: ChildContent,
    fn: ((e: MouseEvent, node: HTMLElement) => void) | null,
    cls?: string,
  ): HTMLButtonElement
  item(
    name: Node | string,
    text: string,
    fn: (e: MouseEvent, node: HTMLElement) => void,
    after?: ChildContent,
    extra?: string,
  ): HTMLButtonElement
  pop(target: Element | RectLike, children: ChildContent, opts?: PopoverOptions): PopoverBox
  hasPop(): boolean
  dismiss(reason?: string): void
  pos(target: Element | Range): RectLike
  querySelector<T extends Element = HTMLElement>(selector: string, root?: ParentNode): T | null
  querySelectorAll<T extends Element = HTMLElement>(selector: string, root?: ParentNode): T[]
}

export interface EditorCommandsController<
  B extends CommandBlock = CommandBlock,
  P extends CommandPage<B> = CommandPage<B>,
> {
  slashChoices(
    filter: string,
    extras?: readonly SlashChoice[],
    allowStructure?: boolean,
    recent?: readonly string[],
  ): SlashGroupResult[]
  slashMenu(p: P, b: B, target: HTMLElement, filter?: string, fromTyping?: boolean): void
  mention(p: P, b: B, el: HTMLElement, match: RegExpMatchArray): void
  commandKeys(e: KeyboardEvent, el: HTMLElement): boolean
  markLiteralSlash(p: P, b: B): void
  isLiteralSlash(e: SlashInputEventLike, p: P, b: B, text: string): boolean
  isOpenFor(el: HTMLElement): boolean
  dismissIfFor(el: HTMLElement): void
}

interface ActiveCommandMenu {
  el: HTMLElement
  box: PopoverBox
  keyboard?: (e: KeyboardEvent) => boolean
  update?: (value: string) => void
}

const SLASH_SHORTCUTS: Readonly<Record<string, string>> = {
  h1: '#',
  h2: '##',
  h3: '###',
  todo: '[]',
  bullet: '-',
  number: '1.',
  toggle: '>',
  quote: '"',
  callout: '!',
  divider: '---',
  code: '```',
}

const SLASH_NAMES: Readonly<Record<string, string>> = {
  h1: '标题 1',
  h2: '标题 2',
  h3: '标题 3',
  page: '页面',
}

const SLASH_GROUPS: Readonly<Record<string, readonly [string, string]>> = {
  suggestions: ['建议', 'Suggestions'],
  basic: ['基本区块', 'Basic blocks'],
  database: ['数据库', 'Databases'],
  media: ['媒体', 'Media'],
  advanced: ['高级区块', 'Advanced blocks'],
  ai: ['AI', 'AI'],
}

// Fold just the characters used by command names. Editor content stays untouched.
const COMMAND_CHARS: Readonly<Record<string, string>> = {
  標: '标', 題: '题', 級: '级', 碼: '码', 辦: '办', 無: '无', 摺: '折', 疊: '叠', 註: '注', 簡: '简', 單: '单',
  數: '数', 據: '据', 庫: '库', 資: '资', 關: '关', 聯: '联', 圖: '图', 條: '条', 線: '线', 環: '环', 餅: '饼',
  狀: '状', 長: '长', 橫: '横', 圓: '圆', 視: '视', 頻: '频', 訊: '讯', 書: '书', 籤: '签', 簽: '签', 網: '网',
  連: '连', 結: '结', 鏈: '链', 錄: '录', 兩: '两', 欄: '栏', 頁: '页', 時: '时', 間: '间', 畫: '画', 曆: '历',
  會: '会', 議: '议', 總: '总', 寫: '写', 區: '区', 塊: '块', 員: '员', 記: '记', 內: '内', 學: '学', 話: '话',
}

// Prefix-only readings let a slash menu stay open while the word is typed.
// Keys refer to existing choices, including any permitted team-only actions.
const BASE_COMMAND_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  text: ['wenben', 'wb', 'duanluo', 'dl', 'plainparagraph'],
  h1: ['biaoti1', 'bt1', 'yijibiaoti', 'yjbt', 'dabiaoti'],
  h2: ['biaoti2', 'bt2', 'erjibiaoti', 'ejbt', 'zhongbiaoti'],
  h3: ['biaoti3', 'bt3', 'sanjibiaoti', 'sjbt', 'xiaobiaoti'],
  page: ['yemian', 'ym', 'ziyemian', 'zym'],
  todo: ['daibanliebiao', 'db', 'renwu', 'todolist'],
  bullet: ['wuxuliebiao', 'wxlb'],
  number: ['youxuliebiao', 'yxlb'],
  toggle: ['zhedieliebiao', 'zd'],
  quote: ['yinyong', 'yy'],
  callout: ['biaozhu', 'bz'],
  divider: ['fengexian', 'fgx'],
  table: ['biaoge', 'bg', 'jiandanbiaoge', 'jdbg'],
  database: ['资料库', 'shujuku', 'sjk', 'ziliaoku', 'zlk'],
  linked: ['guanlianshujuku', 'gl', 'linkeddatabase'],
  board: ['kanban', 'kb'],
  gallery: ['hualang', 'hl'],
  list: ['liebiao', 'lb'],
  calendar: ['rili', 'rl'],
  timeline: ['shijianxian', 'sjx'],
  form: ['biaodan', 'bd'],
  chart: ['tubiao', 'tb'],
  image: ['tupian', 'tp'],
  video: ['影片', '视讯', 'shipin', 'sp', 'yingpian'],
  audio: ['音讯', 'yinpin', 'yp'],
  file: ['wenjian', 'wj', 'fujian'],
  bookmark: ['shuqian', 'sq', 'wangyeshuqian'],
  code: ['程式码', 'daima', 'dm', 'chengshima'],
  link: ['连结', 'lianjie', 'lj'],
  toc: ['mulu', 'ml'],
  columns: ['fenlan', 'fl', 'lianglan', 'll'],
  columns3: ['fenlan', 'fl', 'sanlan', 'sl'],
  date: ['riqi', 'rq', 'jintian', 'jt'],
  equation: ['gongshi', 'gs', 'hangneigongshi'],
  ai: ['xiezuo', 'xz'],
  summarize: ['zongjie', 'zj', 'zhaiyao', 'zy'],
  meeting: ['huiyi', 'hy', 'suji'],
  todos: ['tiqudaiban'],
  block: ['zidingyi'],
  agent: ['daili', 'zhushou'],
  build: ['jianku'],
}

const DEFAULT_SUGGESTIONS: readonly string[] = [
  'meeting',
  'bookmark',
  'h2',
  'page',
  'todo',
  'table',
  'bullet',
]

export function commandTerm(text: string): string {
  return text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '')
}

export function commandQuery(text: string): string {
  return commandTerm(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u3400-\u9fff]/g, (ch) => COMMAND_CHARS[ch] || ch)
}

export function bindCommandSearch(
  field: HTMLInputElement,
  update: (text: string) => void,
  keyboard: (e: KeyboardEvent) => boolean,
): void {
  field.addEventListener('input', (e: Event) => {
    if (!('isComposing' in e && e.isComposing)) update(field.value)
  })
  field.addEventListener('compositionend', () => update(field.value))
  // A false return means the editor did not handle the key. An onkeydown
  // property would also cancel native typing, editing and clipboard shortcuts.
  field.addEventListener('keydown', (e: KeyboardEvent) => {
    keyboard(e)
  })
}

// The accepting key can still be held when focus enters a new block or
// dialog. Ignore only its auto-repeat. Release on keyup, focus loss or
// a new press if the platform missed keyup during a focus transition.
export function guardSlashAccept(
  key: string,
  isComposingInput: (target?: EventTarget | null) => boolean,
  stopEvent: (e: Event) => void,
  win: Window = window,
): void {
  const clear = (): void => {
    win.removeEventListener('keydown', guard, true)
    win.removeEventListener('keyup', release, true)
    win.removeEventListener('blur', clear)
  }
  const release = (e: KeyboardEvent): void => {
    if (e.key === key) clear()
  }
  const guard = (e: KeyboardEvent): void => {
    if (e.key !== key) return
    if (!e.repeat) {
      clear()
      return
    }
    if (!e.isComposing && e.keyCode !== 229 && !isComposingInput(e.target)) stopEvent(e)
  }
  win.addEventListener('keydown', guard, true)
  win.addEventListener('keyup', release, true)
  win.addEventListener('blur', clear)
}

export function slashAnchor(el: Node): DOMRect | undefined {
  const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()
  if (!text?.textContent) return undefined
  // Anchor the menu to the slash, not to the width of a full paragraph.
  const range = document.createRange()
  range.setStart(text, 0)
  range.setEnd(text, 1)
  const rect = range.getBoundingClientRect()
  if (rect.height) return rect
  return undefined
}

export function createEditorCommands<
  B extends CommandBlock = CommandBlock,
  P extends CommandPage<B> = CommandPage<B>,
>(host: EditorCommandsHost<B, P>): EditorCommandsController<B, P> {
  const builtins: SlashChoice[] = Object.entries(host.blockTypes).map(([id, spec]) => {
    const [iconName = '', zh = '', en = '', hint = '', other = ''] = spec
    const group =
      host.isDatabaseCommand(id) || id === 'linked'
        ? 'database'
        : host.mediaTypes.includes(id) || ['bookmark','clock','month','embed'].includes(id)
          ? 'media'
          : ['toc', 'columns', 'columns3', 'columns4', 'columns5', 'columns6', 'date', 'link', 'code'].includes(id)
            ? 'advanced'
            : 'basic'
    return {
      id,
      icon: id === 'page' ? 'page' : iconName,
      zh: SLASH_NAMES[id] || zh,
      en,
      aliases: [zh, hint, other].join(' '),
      group,
      shortcut: SLASH_SHORTCUTS[id],
    }
  })

  const commandPrefixes: Record<string, readonly string[]> = { ...BASE_COMMAND_PREFIXES }
  if (host.extraPrefixes) {
    for (const [id, terms] of Object.entries(host.extraPrefixes)) {
      commandPrefixes[id] = [...(commandPrefixes[id] ?? []), ...terms]
    }
  }

  let slash: ActiveCommandMenu | null = null
  const recentCommands: string[] = [] // Only command names, scoped to this tab.
  // Undo can replace the page and block objects. Remember only their IDs.
  const literalSlashes = new Set<string>()
  const slashKey = (p: P, b: B): string => p.id + '\0' + b.id

  function markLiteralSlash(p: P, b: B): void {
    const key = slashKey(p, b)
    literalSlashes.delete(key)
    if (literalSlashes.size >= 512) {
      const oldest = literalSlashes.values().next().value
      if (oldest !== undefined) literalSlashes.delete(oldest)
    }
    literalSlashes.add(key)
  }

  function isLiteralSlash(e: SlashInputEventLike, p: P, b: B, text: string): boolean {
    if (!literalSlashes.size) return false
    const key = slashKey(p, b)
    if (!literalSlashes.has(key)) return false
    // Backspacing a query to "/" retains the literal. Replacing the whole
    // selection with a fresh slash starts another command.
    const fresh =
      text.length === 1 &&
      e.data === text &&
      (e.type === 'compositionend' || Boolean(e.inputType?.startsWith('insert')))
    if (/^[/／]/.test(text) && !fresh) return true
    literalSlashes.delete(key)
    return false
  }

  function rememberCommand(id: string): void {
    const at = recentCommands.indexOf(id)
    if (at >= 0) recentCommands.splice(at, 1)
    recentCommands.unshift(id)
    recentCommands.length = Math.min(recentCommands.length, 4)
  }

  function slashChoices(
    filter: string,
    extras: readonly SlashChoice[] = [],
    allowStructure = true,
    recent: readonly string[] = [],
  ): SlashGroupResult[] {
    const choices = [...builtins, ...extras].filter(
      (c) => allowStructure || !host.isStructureCommand(c.id),
    )
    const q = commandQuery(filter)
    if (q) {
      const rank = (c: SlashChoice): number => {
        if (q === 'ai') return c.group === 'ai' ? (c.id === 'ai' ? 0 : 1) : 4
        const names = [c.id, c.zh, c.en, c.shortcut || ''].map(commandTerm)
        if (names.includes(q)) return 0
        if (names.some((name) => name.startsWith(q))) return 1
        if (names.some((name) => name.includes(q))) return 2
        // Spaces separate independent aliases. Never match the end of one
        // alias plus the beginning of the next (e.g. "donut pie" matching "tp").
        if (c.aliases.split(/\s+/).some((word) => commandTerm(word).includes(q))) return 3
        return commandPrefixes[c.id]?.some((word) => word.startsWith(q)) ? 3 : 4
      }
      const rows = choices
        .map((c) => ({ c, rank: rank(c) }))
        .filter((row) => row.rank < 4)
        .sort((a, b) => a.rank - b.rank)
        .map((row) => row.c)
      return rows.length ? [{ group: 'matches', rows }] : []
    }
    const lookup = new Map<string, SlashChoice>(choices.map((c) => [c.id, c]))
    const suggested: SlashChoice[] = []
    for (const id of new Set([...recent, ...DEFAULT_SUGGESTIONS])) {
      const c = lookup.get(id)
      if (c) suggested.push(c)
      if (suggested.length === 4) break
    }
    return Object.keys(SLASH_GROUPS)
      .map((group) => ({
        group,
        rows: group === 'suggestions' ? suggested : choices.filter((c) => c.group === group),
      }))
      .filter((g) => g.rows.length > 0)
  }

  function slashMenu(p: P, b: B, target: HTMLElement, filter = '', fromTyping = false): void {
    if (fromTyping && slash?.el === target && slash.update && slash.box.isConnected) {
      slash.update(filter)
      return
    }
    const lookup = fromTyping
      ? null
      : host.input('', host.L('输入以搜索', 'Type to search'), null, { autocomplete: 'off' })
    const field: HTMLElement = lookup || target
    const extras = host.getSlashExtras(p, b, fromTyping)
    const choices = (value: string): SlashGroupResult[] =>
      slashChoices(value, extras, host.canEditStructure(p), recentCommands)
    const list = host.h('div', {
      id: 'block-choices',
      class: 'slash-items',
      role: 'listbox',
      'aria-label': host.L('插入区块', 'Insert block'),
    })
    const close = (): void => {
      host.dismiss('escape')
      if (fromTyping && target.isConnected) target.focus({ preventScroll: true })
    }
    const footer = host.btn(
      null,
      [host.span('', host.L('关闭菜单', 'Close menu')), host.grow(), host.span('slash-key', 'esc')],
      close,
      'slash-close',
    )
    let box: PopoverBox | null = null
    let query = filter
    let buttons: HTMLButtonElement[] = []
    let active: HTMLButtonElement | null = null
    const fade = (): void => {
      list.classList.toggle('has-more', list.scrollTop + list.clientHeight + 1 < list.scrollHeight)
    }
    const sizeWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(fade) : null
    list.onscroll = fade

    function activate(node: HTMLButtonElement | null, scroll = false): void {
      if (!node || node === active) return
      active?.classList.remove('current')
      active?.setAttribute('aria-selected', 'false')
      active = node
      active.classList.add('current')
      active.setAttribute('aria-selected', 'true')
      field.setAttribute('aria-activedescendant', active.id)
      if (scroll) active.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }

    // A command belongs to one block. Retiring menus can outlive that block,
    // and pressing a navigation key can leave the query before the next input.
    const live = (): boolean => Boolean(box && box === document.querySelector('#pop > .slash-menu'))
    const leftQuery = (): boolean =>
      fromTyping &&
      document.activeElement === target &&
      (!getSelection()?.isCollapsed || host.offsetOf(target) !== (target.textContent || '').length)

    function checkSelection(): void {
      if (live() && !host.isComposingInput(target) && leftQuery()) host.dismiss()
    }

    function checkFocus(e: FocusEvent): void {
      const focusNode = e.target instanceof Node ? e.target : null
      if (live() && (!focusNode || (!target.contains(focusNode) && !box?.contains(focusNode)))) {
        host.dismiss()
      }
    }

    function execute(c: SlashChoice, chosen: HTMLElement): void {
      if (!live() || !list.contains(chosen) || host.isComposingInput(field)) return
      host.dismiss()
      if (!target.isConnected || !host.blockEditable(p, b) || leftQuery()) return
      const currentText = target.textContent || ''
      if (fromTyping && (!/^[/／]/.test(currentText) || currentText.slice(1) !== query)) return
      if (fromTyping) markLiteralSlash(p, b)
      // A picker can be cancelled or its source can become stale. Only a
      // successful insertion should displace one of the four recent choices.
      const onInserted = (): void => {
        if (fromTyping) literalSlashes.delete(slashKey(p, b))
        rememberCommand(c.id)
      }
      if (c.run) {
        c.run(onInserted)
        return
      }
      const opts: InsertKindOptions = {
        replace: fromTyping,
        below: !fromTyping && Boolean(host.plain(b.html)),
        onInserted,
      }
      if (fromTyping) opts.source = { type: b.type, html: b.html }
      if (c.id === 'chart') opts.chart = host.resolveChartType(query)
      host.insertKind(p, b, c.id, opts)
    }

    function populate(groups: readonly SlashGroupResult[]): void {
      const nodes = document.createDocumentFragment()
      // Slash commands add an independent grid. State the
      // destination before the user chooses a layout inside a tree or grid.
      const destination = groups.some((g) =>
        g.rows.some((c) => /^columns[3-6]?$/.test(c.id)),
      )
        ? host.columnPlacement(p.blocks, b)
        : null
      const locationHint = !destination
        ? ''
        : destination.kind === 'columns'
          ? host.L('在当前分栏下方', 'Below these columns')
          : destination.kind === 'tree'
            ? host.L('在整组内容下方', 'Below this group')
            : host.L('在当前块下方', 'Below this block')
      buttons = []
      active = null
      field.removeAttribute('aria-activedescendant')
      for (const { group, rows } of groups) {
        const pair = SLASH_GROUPS[group]
        const groupTitle = group === 'matches' || !pair ? '' : host.L(pair[0], pair[1])
        const section = host.h('div', {
          class: 'slash-group',
          role: 'group',
          'data-group': group,
          'aria-label': groupTitle || null,
        })
        if (groupTitle) section.append(host.label(groupTitle))
        for (const c of rows) {
          const name =
            c.id === 'meeting' && group === 'suggestions'
              ? host.L('速记员', 'Meeting notes')
              : host.L(c.zh, c.en)
          const glyph = host.icon(c.icon, 18)
          glyph.classList.add('block-type-icon')
          const where =
            locationHint && (/^columns[3-6]?$/.test(c.id))
              ? host.span('slash-location truncate', locationHint)
              : null
          const suffix = where || (c.shortcut ? host.span('slash-key', c.shortcut) : null)
          const choice = host.item(glyph, name, (_e, node) => execute(c, node), suffix, 'slash-item keep')
          choice.dataset.command = c.id
          choice.id = 'block-choice-' + buttons.length
          if (where) {
            where.id = choice.id + '-destination'
            choice.setAttribute('aria-describedby', where.id)
          }
          choice.setAttribute('role', 'option')
          choice.setAttribute('aria-selected', 'false')
          choice.tabIndex = -1
          buttons.push(choice)
          section.append(choice)
        }
        nodes.append(section)
      }
      if (!buttons.length) {
        nodes.append(host.div('slash-empty', host.L('没有匹配的区块', 'No matching blocks')))
      }
      list.replaceChildren(nodes)
      list.scrollTop = 0
      activate(buttons[0] ?? null)
    }

    function hint(): void {
      if (fromTyping && !query && /^[/／]$/.test(target.textContent || '')) {
        target.dataset.slashHint = host.L('输入以搜索', 'Type to search')
      } else {
        delete target.dataset.slashHint
      }
    }

    function update(value: string): void {
      if (value === query) {
        hint()
        return
      }
      query = value
      const groups = choices(value)
      if (!groups.length && fromTyping) {
        host.dismiss()
        return
      }
      hint()
      populate(groups)
      box?.reposition?.()
      fade()
    }

    function keyboard(e: KeyboardEvent): boolean {
      if (!live() || e.isComposing || e.keyCode === 229 || host.isComposingInput(field)) return false
      if (leftQuery()) {
        host.dismiss()
        return false
      }
      if (e.key === 'Escape') {
        host.stop(e)
        close()
        return true
      }
      if (!buttons.length) return false
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        host.stop(e)
        const currentIdx = active ? buttons.indexOf(active) : -1
        const next = (currentIdx + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
        activate(buttons[next] ?? null, true)
      } else if (e.key === 'Enter' || (e.key === 'Tab' && fromTyping && !e.shiftKey)) {
        host.stop(e)
        // An IME commit or the key that opened the menu can still repeat.
        if (!e.repeat && active) {
          guardSlashAccept(e.key, host.isComposingInput, host.stop)
          active.click()
        }
      } else {
        return false
      }
      return true
    }

    const initial = choices(query)
    if (!initial.length && fromTyping) {
      host.dismiss()
      return
    }
    const nodes: HTMLElement[] = []
    if (lookup) {
      nodes.push(host.div('slash-search', host.icon('search', 17), lookup))
      bindCommandSearch(lookup, update, keyboard)
    }
    nodes.push(list, footer)
    list.onpointermove = (e: PointerEvent): void => {
      if (e.pointerType !== 'touch' && e.target instanceof Element) {
        activate(e.target.closest<HTMLButtonElement>('.slash-item'))
      }
    }
    // Keep the original range and input focus when a mouse chooses a row.
    for (const el of [list, footer]) {
      el.onmousedown = (e: MouseEvent): void => {
        if (e.target instanceof Element && e.target.closest('button')) e.preventDefault()
      }
    }
    populate(initial)
    box = host.pop(target, nodes, {
      sheet: !fromTyping,
      cls: 'slash-menu',
      width: 326,
      focus: lookup,
      arrows: false,
      vertical: true,
      minVertical: fromTyping ? 126 : 170,
      anchorRect: fromTyping ? () => slashAnchor(target) : undefined,
      close: (reason?: string) => {
        if (reason === 'escape' && (fromTyping || /^[/／]/.test(host.plain(b.html)))) {
          markLiteralSlash(p, b)
        }
        document.removeEventListener('focusin', checkFocus, true)
        document.removeEventListener('selectionchange', checkSelection)
        sizeWatch?.disconnect()
        delete target.dataset.slashHint
        field.removeAttribute('aria-activedescendant')
        field.removeAttribute('aria-controls')
        if (slash?.box === box) slash = null
      },
    })
    document.addEventListener('focusin', checkFocus, true)
    if (fromTyping) document.addEventListener('selectionchange', checkSelection)
    sizeWatch?.observe(list)
    fade()
    box.setAttribute('aria-label', host.L('插入区块', 'Insert block'))
    field.setAttribute('aria-controls', list.id)
    const currentActive = (): HTMLButtonElement | null => active
    const selected = currentActive()
    if (selected) field.setAttribute('aria-activedescendant', selected.id)
    hint()
    if (fromTyping) slash = { el: target, box, keyboard, update }
  }

  function mention(p: P, _b: B, el: HTMLElement, match: RegExpMatchArray): void {
    const q = (match[1] || '').toLowerCase()
    const targets = host.getMentionPages(p, q).slice(0, 16)
    let range: Range | null = null
    const extra = host.getMentionItems(p, q, (who) => {
      if (!range || !el.isConnected || !range.startContainer.isConnected) return
      el.focus()
      if (who.id) {
        host.wrapRange(
          el,
          range,
          'span',
          { 'data-person': who.id, class: 'bl-user-mention', contenteditable: 'false' },
          '@' + who.name,
        )
        document.execCommand('insertText', false, ' ')
      } else {
        host.restoreRange(range)
        document.execCommand('delete')
        if (typeof who.run === 'function') who.run()
      }
    })
    if (!targets.length && !extra.length) {
      host.dismiss()
      return
    }
    range = host.saveRange()
    if (!range || range.startContainer.nodeType !== 3 || range.startOffset < match[0].length) return
    range.setStart(range.startContainer, range.startOffset - match[0].length)
    const activeRange = range
    const list = targets.map((dest) =>
      host.item(host.pageIcon(dest), host.title(dest), () => {
        el.focus()
        host.wrapRange(
          el,
          activeRange,
          'a',
          { href: host.locationFor(dest), 'data-ref': dest.id, class: 'mention' },
          host.title(dest),
        )
        document.execCommand('insertText', false, ' ')
      }),
    )
    const box = host.pop(
      host.pos(activeRange),
      [extra, targets.length ? host.label(host.L('提及页面', 'Mention a page')) : null, list],
      {
        width: 310,
        close: () => {
          if (slash?.box === box) slash = null
        },
        arrows: false,
      },
    )
    host.querySelector('.item', box)?.classList.add('current')
    slash = { el, box }
  }

  function commandKeys(e: KeyboardEvent, el: HTMLElement): boolean {
    if (!slash || slash.el !== el || !host.hasPop()) return false
    if (e.isComposing || e.keyCode === 229 || host.isComposingInput(el) || host.isComposingInput(e.target)) {
      return false
    }
    if (slash.keyboard) return slash.keyboard(e)
    const items = host.querySelectorAll<HTMLElement>('.item', slash.box)
    const chosen = host.querySelector<HTMLElement>('.current', slash.box) || items[0] || null
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      host.stop(e)
      const i = chosen ? items.indexOf(chosen) : -1
      chosen?.classList.remove('current')
      const next = items.length
        ? items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]
        : undefined
      next?.classList.add('current')
      next?.scrollIntoView({ block: 'nearest' })
    } else if ((e.key === 'Enter' || e.key === 'Tab') && chosen) {
      host.stop(e)
      chosen.click()
    } else if (e.key === 'Escape') {
      host.stop(e)
      host.dismiss('escape')
    } else {
      return false
    }
    return true
  }

  function isOpenFor(el: HTMLElement): boolean {
    return slash?.el === el
  }

  function dismissIfFor(el: HTMLElement): void {
    if (slash?.el === el) host.dismiss()
  }

  return {
    slashChoices,
    slashMenu,
    mention,
    commandKeys,
    markLiteralSlash,
    isLiteralSlash,
    isOpenFor,
    dismissIfFor,
  }
}
