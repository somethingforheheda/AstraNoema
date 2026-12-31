// Keep declarations scoped to actual browser modules. Generated JS is
// bundled at runtime. A typo in an import must still fail the client build.
declare module '*/public/media-preload.js' {
  export function onMediaIdle(handler: (id: string) => void): void
  export function setMediaPreloadGate(allowed: () => boolean): void
}
declare module '*/public/state.js' {
  export function canEditStructure(page?: Page | null): boolean
  export function sessionOwner(): () => boolean
  export function viewOwner(): () => boolean
  type Page = import('./net').Page
  type Block = import('./net').Block
  type Notebook = import('./net').Notebook
  type TypingMarks = import('./sync-history').TypingMarks
  type SelectionTarget = { from: TypingMarks['before']; to: TypingMarks['after'] }
  type DatabaseUpdate = {
    type: 'db'
    db: string
    kind?: string
    rows?: Page[]
    colId?: string
    blockId?: string
    viewId?: string
    width?: number
    delta?: boolean
    multiDelta?: boolean
  }
  export type Refresh = boolean | string | DatabaseUpdate | null
  export type NavigationOptions = {
    history?: boolean
    replace?: boolean
    fromRecents?: boolean
    focus?: boolean
    focusPage?: boolean
    block?: string | null
    expanded?: string | null
  }
  type Drag =
    | { type: 'page'; id: string }
    | { type: 'block'; page: string; id: string }
    | { type: 'dbrow'; db: string; row: string }
    | { type: 'dbcol'; block: string; col: import('../public/model.js').ModelColumn; view: string; owner: object; source: HTMLElement }
    | { type: 'view'; id: string; view: import('../public/model.js').ModelView }
    | { type: 'tag-order'; o: { name: string; color?: string } }
  type Placement = {
    replace?: boolean
    below?: boolean
    onInserted?: () => void
    source?: { type: string; html?: string }
    label?: string
    followText?: boolean
    select?: boolean
  }
  // Keep the client-facing session in sync with the actual Team adapter.
  // The import is type-only and does not eagerly load editor or AI chunks.
  type Team = typeof import('./team').team
  type SessionAI = Readonly<Pick<Team['ai'],
    | 'chat' | 'chatPage' | 'inChatPage' | 'historyChat' | 'agentEditor' | 'agentChat'
    | 'agents' | 'voice' | 'meeting' | 'embed' | 'build'
  >>
  type Access = import('./sync-contract').Access
  type State = import('./net').State
  type Permission = keyof Access | 'canCreate' | 'public' | 'share' | 'upload'
  type ReadonlyPermissions<T> = { readonly [K in keyof T]: Readonly<T[K]> }
  type SessionInfo = Omit<State, Permission | 'user' | 'workspace'> & ReadonlyPermissions<Pick<State, Permission>> & {
    readonly user: Readonly<Omit<State['user'], 'portrait'>> & Pick<State['user'], 'portrait'>
    workspace?: Readonly<import('./net').WorkspaceSummary>
    sidebar?: import('./sidebar-layout').Layout
  }
  export interface TeamSession extends Readonly<Pick<Team,
    | 'admin' | 'public' | 'aiEnabled' | 'logout' | 'access' | 'ended' | 'role' | 'canEdit' | 'canNew' | 'currentIdentity'
    | 'createPageInSpace' | 'pageArea' | 'bodyPending'
    | 'refresh' | 'saveCacheMeta' | 'flush' | 'undo' | 'signal' | 'updated' | 'resetUI' | 'refreshPlanAccess'
    | 'paint' | 'repaintQuotes' | 'commentReveals' | 'countCurrent' | 'socialEvent'
    | 'columnLocked' | 'settings' | 'refreshSidebar' | 'stopFollowing' | 'cachedFile'
  >> {
    readonly info: SessionInfo
    readonly ai: SessionAI
    readonly versions: { readonly [K in keyof Team['versions']]: Readonly<Team['versions'][K]> }
    nextMeeting?: string
  }
  export interface ClientState {
    doc: Notebook
    base: Notebook
    editSerial: number
    rev: number
    pageId: string | null
    peekId: string | null
    disconnected?: boolean
    status: 'opening' | 'saving' | 'saved' | 'offline' | 'conflict'
    team: TeamSession
    store: import('../public/storage.js').NotebookStore
    uploads?: number
    cell: { block: string; p: string; c: string; anchor?: { p: string; c: string } } | null
    rows: Map<string, Set<string>>
    drag: Drag | null
    render(mode?: Exclude<Refresh, null>, target?: string | null | SelectionTarget, prior?: Page): void
    navigate(page: Page | null | undefined, options?: NavigationOptions): void
    newPage(parent?: Page | null, database?: boolean, kind?: string, title?: string): Page | undefined
    pickPage(title: string, pick: (page: Page) => void, allow?: (page: Page) => boolean, root?: false): void
    pickPage(title: string, pick: (page: Page | null) => void, allow: ((page: Page) => boolean) | undefined, root: true): void
    closePeek(): void
    shortcuts(): void
    templates(page?: Page | null): void
    jumpTo(page: Page, id: string, reveal?: WeakSet<Block>): void
    releaseBlocks(silent?: boolean | Event): void
    blockSelection?(): import('./page-context').BlockPick | null
    selectBlocks(page: Page, first: Block | undefined, last?: Block, ids?: Iterable<string> | null): void
    blockMenu(page: Page, block: Block, target: HTMLElement, options?: {
      selection?: { text?: string } | null
      format?: Node[]
      close?: (reason: string) => void
    }): void
    putBlock(page: Page, block: Block, next: Block, options?: Placement): Block | undefined
    emojiPicker(target: HTMLElement, apply: (value: string) => void, removable?: boolean): void
    addRow(page: Page, block: Block): void
    rowProperties(page: Page, database: import('../public/model.js').ModelDatabase): HTMLElement
    export(page: Page): void
    exportReadable(): Promise<void>
    copyMarkdown(page: Page): Promise<void>
    importDrop?(files: FileList | readonly File[]): Promise<void>
    importKind?(kind: string): Promise<void>
    importFiles(page?: Page): void
  }
  type Owned = 'doc' | 'base' | 'editSerial' | 'rev' | 'pageId' | 'peekId' | 'disconnected' | 'status' | 'team' | 'store'
  export const S: Omit<ClientState, Owned> & Readonly<Pick<ClientState, Owned>>
  export function attachTeam(team: TeamSession): void
  export const syncOwner: {
    useStore(store: ClientState['store']): void
    install(doc: Notebook): void
    setBase(doc: Notebook): void
    acknowledge(revision: number): void
    noteEdit(): void
    setStatus(value: ClientState['status']): void
    setOffline(value: boolean): void
  }
  export function resetPageView(closePeek?: boolean): void
  export function editing(): Page | undefined
  export function page(): Page | undefined
  export function locationFor(p: {id: string}, params?: Record<string, string>): string
  export function pageURL(p: {id: string}, params?: Record<string, string>): string
  export function title(p?: {title?: string} | null): string
  export function canManagePage(p?: Page | null): boolean
  export function canArrangeDatabase(id?: string, source?: Page | null): boolean
  export function afterPageSave(id: string, applied: (page: Page) => boolean, show: (page: Page) => void): void
  export function change(label: string, fn: () => void, refresh?: Refresh, page?: Page | null,
    group?: string, scope?: import('./sync-history').EditScope, marks?: TypingMarks): void
  export function undo(redo?: boolean, keyboard?: boolean): void
  export function exportAll(doc?: Notebook): Promise<void>
  export function showHistory(): Promise<void>
  export function historySelection(marks: TypingMarks | undefined, redo: boolean): SelectionTarget | undefined
  export function continuedInput(last: TypingMarks | undefined, marks: TypingMarks | undefined, inTime: boolean): boolean
}
declare module '*/public/storage.js' {
  export function collectMedia(doc: unknown): Map<string, { asset: string; name?: string; mime?: string }[]>
  type Notebook = import('./net').Notebook
  export class NotebookStore {
    private: boolean
    tab: string
    config: {
      app?: string
      mode?: string
      maxFile?: number
      maxDocument?: number
      partBytes?: number
      delta?: boolean
      version?: string
      authenticated?: boolean
      team?: boolean
      upload?: boolean
    }
  }
  export function workspaceDelta(previous: Notebook, next: Notebook): import('./sync-contract').Changes
  // The team client also merges single-page projections during reconciliation.
  export function mergeChanges<T extends object>(base: T, mine: T, theirs: T): {doc: T; conflicts: string[]}
}
// The editor is imported for its side effects. It exposes no public bindings.
declare module '*/public/app.js' {
  export {}
}

declare module '*/public/database.js' {
  type Page = import('./net').Page
  type Block = import('./net').Block
  type RefreshHint = {
    type?: 'db'
    db?: string
    kind?: string
    rows?: Page[]
    colId?: string
    delta?: boolean
    multiDelta?: boolean
  }
  export function setupDB(): void
  export function renderDatabase(page: Page, block: Block, expanded?: boolean): HTMLElement
  export function refreshDatabase(id: string, hint?: RefreshHint | null): void
  export function refreshRecordExcerpts(page: Page): void
}

declare module '*/public/formula.js' {
  export const functionNames: string[]
  export type FormulaRunner = (
    read: (name: string, recordId?: string) => unknown,
    id?: string,
    budget?: { left: number },
  ) => unknown
  export function compileFormula(source: string): FormulaRunner
}

declare module '*/public/model.js' {
  type Notebook = import('./net').Notebook
  type Page = import('./net').Page
  type Block = import('./net').Block
  type Person = import('./net').Person
  type Pages = Pick<Notebook, 'pages'>
  type TableDocument = Pick<Notebook, 'pages' | 'dbs'>
  type DateRange = { start: string; end?: string }
  type ParsedCell = string | number | boolean | string[] | DateRange
  type QueryOptions = { search?: string; token?: number; isCancelled?: () => boolean; bypassCache?: boolean }
  export type ModelColumn = {
    id: string
    name: string
    type: string
    target?: string
    options?: { name: string; color?: string }[]
  }
  export type ModelView = {
    id?: string
    name?: string
    layout: string
    filters?: readonly object[]
    sorts?: readonly { col: string; desc?: boolean }[]
    hidden?: readonly string[]
    date?: string
    group?: string
    chart?: string
    chartValue?: string
    cardRatio?: string
    fit?: boolean
    presentation?: boolean
  }
  export type ModelDatabase = { id: string; page: string; columns: ModelColumn[]; order: string[] }
  export const types: Record<string, [string, string, string]>
  export const layouts: Record<string, [string, string]>
  export const colors: string[]
  export const readOnly: string[]
  export function uid(): string
  export function dayKey(date?: Date | number | string | null): string
  export function clone<T>(value: T): T
  export function same(a: unknown, b: unknown): boolean
  export function empty(value: unknown): boolean
  export function validateDoc(input: unknown): Notebook
  export const productName: string
  export function workspaceName(doc: Pick<Notebook, 'name'> | null, primary?: boolean): string
  export function newPage(title?: string, parent?: string | null, extra?: Partial<Page>): Page
  export function block(type?: string, text?: string, options?: Partial<Block>): Block
  export function blockSubtreeEnd(blocks: readonly Block[], start: number): number
  export function sameBlockSlot(a: Block | undefined | null, b: Block | undefined | null): boolean
  export function normalizeColumnGroups(blocks: Block[], ratios?: Map<string, number>): void
  export function visibleLabel(html: string): string
  export function ancestors(doc: Pages | undefined | null, id: string | null | undefined): Page[]
  export function activeDatabase(doc: Notebook | null | undefined, id: string | undefined): ModelDatabase | undefined
  export function trashed(doc: Pages | undefined | null, page: Page | undefined | null): boolean
  export function pages(doc: Pages, withRows?: boolean): Page[]
  export function pageSearchText(doc: TableDocument, page: Page): string
  export function query(doc: TableDocument, db: ModelDatabase, view: ModelView, search?: string, options?: QueryOptions): Page[]
  export function visibleCols(db: ModelDatabase, view: ModelView): ModelColumn[]
  export function sourceBlock(doc: Pages, db: ModelDatabase): (Block & { views?: ModelView[] }) | undefined
  export function column(db: ModelDatabase | undefined | null, id?: string): ModelColumn | undefined
  export function parseCell(doc: TableDocument, column: ModelColumn, raw: unknown, options?: { add?: boolean; people?: Person[] | null }): ParsedCell
  export function setCell(doc: TableDocument, page: Page, column: ModelColumn | undefined, value: unknown): void
  export function cell(doc: TableDocument, page: Page, column?: ModelColumn): unknown
  export function display(doc: TableDocument, page: Page, column?: ModelColumn): string
  export function invalidateDB(db: ModelDatabase | undefined | null, doc?: TableDocument | null): void
}

declare module '*/public/motion.js' {
  type Target = Element | null | undefined
  type Bounds = Pick<DOMRectReadOnly, 'top' | 'left' | 'height' | 'width'>
  type SurfaceFrame = { offset: number; transformOrigin: string; transform: string; borderRadius?: string }
  export function animateUI(
    el: Target, frames: Keyframe[] | PropertyIndexedKeyframes, duration?: number, curve?: string, done?: () => void,
  ): Animation | undefined
  export function moving(): boolean
  export function flashCopied(el: Target, duration?: number): void
  export function motionPreference(value?: boolean): void
  export function reveal(el: Target, x?: number, y?: number, duration?: number): void
  export const surfaceEase: string
  export function surfaceFrames(from: Bounds, to: Bounds): SurfaceFrame[]
  export function surfaceFrames(from: Bounds, to: Bounds, outerFrom: Bounds, outerTo: Bounds): SurfaceFrame[]
}

declare module '*/public/navigation.js' {
  type Page = import('./net').Page
  type SidebarRow = HTMLElement | SidebarRow[]
  type SearchOptions = {
    title?: string
    kind?: string
    library?: boolean
    root?: boolean
    allow?: (page: Page) => boolean
    pick?: (page: Page | null) => void
  }
  export function renderSidebar(): void
  export function renderBar(): void
  export function sidebarClosed(value: boolean, instant?: boolean): void
  export function sidebarStructureKey(): string
  export function markSectionToggle(kind: 'section' | 'space', key: string, opened: boolean): void
  export function appendSidebarPages(
    box: HTMLElement, items: readonly Page[], key: string, renderOne: (page: Page, one?: boolean) => SidebarRow,
    afterChunk?: (host: HTMLElement) => void, tree?: boolean,
  ): void
  export function search(initial?: string, options?: SearchOptions): void
}

declare module '*/public/history.js' {
  type Block = import('./net').Block
  export function displayPlain(html?: string | null): string
  export function historyPreview(): HTMLElement
  export function historyBody(blocks: readonly Block[], textOf: (b: Block) => string, line: (b: Block, text: string) => unknown):
    { content: DocumentFragment; text: string[] }
}
declare module '*/public/rich.js' {
  type Block = import('./net').Block
  export function plain(html?: string | null): string
  export function isBlankStarterPage(page: import('./net').Page): boolean
  export function cleanHTML(html?: string | null): string
  export function inlineMarkdown(source: string): string
  export function parseMarkdown(source: string, mode?: 'markdown' | 'paste' | 'lines'): Block[]
  export function fillRich<T extends HTMLElement>(el: T, html: string): T
  export function editorText(el: Element): string
  export function offsetOf(el: Element): number
  export function pointOffset(root: Node, node: Node, offset: number): number
  export function textPoint(root: Node, offset: number): [Node, number]
  export function editorMark(el: Element): {page: string; bid: string; peek: boolean; anchor: number; focus: number; anchorRight: boolean; focusRight: boolean} | undefined
  export function restoreEditorMark(mark: NonNullable<ReturnType<typeof editorMark>>): void
  export function rememberFieldCaret(): (() => void) | undefined
  export function caret(el: HTMLElement | null | undefined, offset?: 'all' | 'end' | number): void
  export function restoreRange(range?: Range | null): boolean
  export function wrapRange(
    el: HTMLElement, range: Range | null, tag: keyof HTMLElementTagNameMap,
    attrs?: { class?: string; href?: string; 'data-mark'?: string; 'data-bl-equation'?: string; contenteditable?: string },
    text?: string,
  ): void
}

declare module '*/public/skin.js' {
  export const startSkin: typeof import('../web/skin.ts').startSkin
  export const skinPicker: typeof import('../web/skin.ts').skinPicker
}
declare module '*/public/ui.js' {
  type Page = import('./net').Page
  type Child = Node | string | number | boolean | null | undefined | readonly Child[]
  type Icon = string | Node
  type Action = (event: MouseEvent, button: HTMLButtonElement) => void
  type Events = {
    [K in keyof HTMLElementEventMap as `on${K}`]?: (event: HTMLElementEventMap[K]) => void
  }
  type Style = {
    [K in keyof CSSStyleDeclaration as K extends string ? CSSStyleDeclaration[K] extends string ? K : never : never]?: string | number
  } & {
    '--avatar'?: string
    '--face-color'?: string
    '--face-size'?: string
    '--peer'?: string
    '--swatch'?: string
  }
  type Props<T extends HTMLElement> = Events & {
    id?: string
    class?: string
    role?: string
    style?: Style
    dataset?: { draftId?: string; style?: string }
    ref?: (node: T) => void
    name?: string
    title?: string
    value?: string | number
    placeholder?: string
    rows?: number
    cols?: number
    type?: string
    autocomplete?: string
    autocapitalize?: string
    spellcheck?: boolean | string
    contenteditable?: boolean | string
    inputmode?: string
    tabindex?: string | number
    multiple?: boolean
    readOnly?: boolean
    checked?: boolean
    selected?: boolean
    hidden?: boolean
    disabled?: boolean
    draggable?: boolean
    autofocus?: boolean
    open?: boolean
    href?: string
    target?: string
    rel?: string
    download?: string
    src?: string
    alt?: string
    loading?: string
    decoding?: string
    width?: string | number
    height?: string | number
    min?: string | number
    max?: string | number
    step?: string | number
    dir?: 'ltr' | 'rtl' | 'auto'
    required?: boolean | ''
    maxLength?: number
    minlength?: number
    maxlength?: number
    accept?: string
    controls?: boolean
    preload?: string
    'aria-label'?: string | null
    'aria-hidden'?: boolean | string
    'aria-live'?: string
    'aria-selected'?: boolean | string
    'aria-autocomplete'?: string
    'aria-multiline'?: boolean | string
    'aria-pressed'?: boolean | string
    'data-pane'?: string
    'data-section'?: string
    'data-sort-key'?: string
    'data-placeholder'?: string
    'data-tip'?: string | null
    'data-space'?: string
    'data-approval-group'?: string
    'data-approval-badge'?: string
    'data-approval-mode'?: string
    'data-trusted-warning'?: string
    'data-approval-note'?: string
    'data-approval-option'?: string
  }
  type Bounds = Pick<DOMRectReadOnly, 'top' | 'left' | 'bottom' | 'right' | 'width' | 'height'>
  type Anchor = Element | Range | MouseEvent | Touch | Bounds
  type DialogOptions = {
    cls?: string
    width?: number
    title?: string
    focus?: HTMLElement | false | null
    select?: boolean
    arrows?: boolean
    active?: boolean
    stack?: boolean
    strict?: boolean
    close?: () => void
    busyContent?: HTMLElement
  }
  type PopOptions = {
    cls?: string
    width?: number
    focus?: HTMLElement | boolean | null
    select?: boolean
    arrows?: boolean
    active?: boolean
    sheet?: boolean
    role?: string
    align?: 'left' | 'center' | 'right'
    above?: boolean
    vertical?: boolean
    minVertical?: number
    close?: (reason: string) => void
    anchorRect?: () => Bounds | null
  }
  type ChoiceValue = string | number
  type ChoiceMeta = {
    avatar?: string | (() => Node)
    tone?: string
    color?: string
    icon?: string
    menuOnly?: boolean
    group?: string
    keywords?: string
    description?: string
    placeholder?: boolean
  }
  type Option = ChoiceValue | readonly [ChoiceValue, string?, ChoiceMeta?]
  type Picker = HTMLButtonElement & {
    selectedIndex: number
    readonly options: readonly { index: number; value: string; text: string; meta: ChoiceMeta }[]
  }
  export const pref: {
    lang: string
    theme: string
    recent: string[]
    sidebarTab?: string
    defaultFull: boolean
    defaultSmall: boolean
    sections: Record<string, boolean>
    views: Record<string, string>
    weekStart: number
    reduceMotion?: boolean
    highContrast?: boolean
    enterNewline?: boolean
    aiAgentStream?: boolean
    aiFloat?: boolean
    aiFloatHeight?: number
    aiFloatWidth?: number
  }
  export function preferences(): void
  export function L(zh: string, en?: string): string
  export function $<T extends Element = HTMLElement>(selector: string, root?: ParentNode): T | null
  export function $$<T extends Element = HTMLElement>(selector: string, root?: ParentNode): T[]
  export function h<K extends keyof HTMLElementTagNameMap>(
    tag: K, props?: string | Props<HTMLElementTagNameMap[K]> | null, ...children: Child[]
  ): HTMLElementTagNameMap[K]
  export function append<T extends ParentNode>(node: T, ...children: Child[]): T
  export function div(cls?: string | Props<HTMLDivElement>, ...children: Child[]): HTMLDivElement
  export function span(cls?: string | Props<HTMLSpanElement>, ...children: Child[]): HTMLSpanElement
  export function grow(): HTMLSpanElement
  export function line(): HTMLDivElement
  export function label(text?: Child, ...children: Child[]): HTMLDivElement
  export function note(text?: Child): HTMLDivElement
  export function icon(name: string, size?: number): SVGSVGElement
  export function icon<T extends Node>(name: T, size?: number): T
  export function pageIcon(page?: Page | null, size?: number): HTMLSpanElement | SVGSVGElement
  export function btn(icon: Icon | null, text?: Child, run?: Action | null, cls?: string, tooltip?: string, size?: number): HTMLButtonElement
  export function ib(icon: Icon, title: string, run?: Action | null, cls?: string, size?: number): HTMLButtonElement
  export function item(icon: Icon | null, text: Child, run?: Action | null, after?: Child, extra?: string): HTMLButtonElement
  export function toggle(text: Child, active: boolean, change: (value: boolean) => void, icon?: Icon | null): HTMLButtonElement
  export function input(
    value?: string | number | null, placeholder?: string, change?: ((value: string, event: Event) => void) | null,
    opts?: Props<HTMLInputElement>,
  ): HTMLInputElement
  export function select(
    options: readonly Option[], value: ChoiceValue | undefined | null, change?: (value: string) => void,
    cls?: string, config?: { label?: string; empty?: string; search?: string },
  ): Picker
  export function field(title: Child, control?: Child): HTMLLabelElement
  export function pos(target?: Anchor | null): Bounds
  export function stop(event: Event): void
  export function pop(target: Anchor | null, children: Child, opts?: PopOptions): HTMLDivElement & { reposition(): void }
  export function dismiss(reason?: string): void
  export function hasPop(): boolean
  export function isModal(): boolean
  export function submenu(icon: Icon, text: Child, children: () => Child, opts?: { mobileSheet?: boolean }): HTMLButtonElement
  export function modal(children: Child, opts?: DialogOptions): HTMLDivElement
  export function modalHead(title: Child): HTMLDivElement
  export function closeModal(replacing?: boolean | Event): void
  export function confirmAction(title: string, body: Child, run: () => void, ok?: string, danger?: boolean, cancel?: () => void): void
  export function promptText(title: string, initial: string, save: (value: string) => void, placeholder?: string, multiline?: boolean): void
  export function toast(text: string, action?: string | null, run?: (() => void) | null, duration?: number): void
  export function fail(error: unknown): void
  export function download(blob: Blob | string, name: string): void
  export function pickFiles(accept?: string, multiple?: boolean, directory?: boolean): Promise<File[]>
  export function copyText(text: string): Promise<void>
  export function prettyTime(stamp: number, clock?: boolean): string
  export function sizeText(bytes: number): string
  export function isComposingInput(target?: EventTarget | null): boolean
}

declare module '*/public/uploads.js' {
  type Page = import('./net').Page
  type Block = import('./net').Block
  type Result = { kind: string; media: { asset?: string; url?: string; name?: string } }
  export function applyUploads(
    doc: { pages: Record<string, Page | null> } | null | undefined,
    results: ReadonlyMap<string, Result> | null | undefined,
  ): {p: Page; b: Block}[]
}

declare module '*/public/view-filters.js' {
  type Database = import('../public/model.js').ModelDatabase
  type View = import('../public/model.js').ModelView
  type FilterContext = { db: Database; p: {id: string}; b: {id: string}; v: View; configLocked?: boolean }
  export function attachFilters(ctx: FilterContext, user: string): void
  export function filteredView(ctx: FilterContext): View
}
declare module '*/math.js' {
  export function renderFormula(value: string): string
}
interface Window {
  boundlessPath: string
  boundlessActor?: string
  boundlessPref: string
  boundlessName: (id: string) => string
  boundlessPerson?: (id: string) => {name: string; email?: string} | undefined
}
declare module '*.css'
declare module '*/public/search-rank.js' {
  export function phraseWeight(text: string, term: string, first: number): number
}
