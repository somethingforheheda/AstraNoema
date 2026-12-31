export type Dict<T = unknown> = Record<string, T>

export interface MediaRef {
  asset?: string
  url?: string
  name?: string
  mime?: string
  size?: number
  width?: number
  height?: number
  ratio?: number
  poster?: string
}

export interface UploadMarker {
  id: string
  name: string
  size: number
}

export interface UploadPlacementEntry {
  kind: string
  marker: UploadMarker
}

export interface UploadResult {
  kind: string
  media: MediaRef
}

export interface UploadReceipt extends MediaRef {
  asset: string
  name: string
  mime: string
  size: number
}

export interface FileDestinationTarget {
  db: string
  page: string
  col: string
  rows: readonly string[]
}

export interface FileDestination {
  db: Database
  p: Page
  c: Column
  rows: Page[]
  owner: Page | undefined
}

export interface StoreConfig {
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

export interface VersionEntry {
  rev: number
  edited: number
  label?: string
}

export interface NotebookHead {
  rev: number
  edited?: number
  label?: string
  doc: NotebookDoc | null
}

export interface CommitResult {
  rev?: number
  conflict?: boolean
}

export interface StorageDirtyHint {
  changedPages?: Record<string, Page | null>
  changedDbs?: Record<string, Database | null>
  prevPages?: Record<string, Page | null>
  prevDbs?: Record<string, Database | null>
}

export interface WorkspaceDelta {
  home?: string | null
  name?: string
  favorites?: string[]
  pages?: Record<string, Page | null>
  dbs?: Record<string, Database | null>
  page_order?: string[]
}

export interface DraftPayload {
  base: number
  doc: NotebookDoc
  label?: string
}

export interface DraftEntry extends DraftPayload {
  tab: string
  time: number
  private: boolean
}

export interface MergeResult<T extends NotebookDoc = NotebookDoc> {
  doc: T
  conflicts: string[]
}

export interface TableMergeSpan {
  top: number
  left: number
  bottom: number
  right: number
}

export interface CellColorSpec {
  fg?: string
  bg?: string
}

export interface FilterRule {
  col?: string
  op?: string
  value?: unknown
  valueEnd?: unknown
  quick?: boolean
  logic?: string
  filters?: FilterRule[]
  color?: string
  [key: string]: unknown
}

export interface SortRule {
  col: string
  desc?: boolean
}

import type {ColumnLevel} from './page-layout.js'

export interface Block {
  id: string
  type: string
  html?: string
  depth?: number
  checked?: boolean
  closed?: boolean
  emoji?: string
  color?: string
  bg?: boolean
  noWrap?: boolean
  first?: boolean
  hideTitle?: boolean
  aiSpec?: { kind: string; prompt: string }
  agentId?: string
  language?: string
  page?: string
  db?: string
  linked?: boolean
  views?: View[]
  url?: string
  name?: string
  caption?: string
  alt?: string
  href?: string
  align?: string
  width?: number
  media?: MediaRef
  upload?: UploadMarker
  mediaCaption?: boolean
  header?: boolean
  cells?: string[][]
  merges?: TableMergeSpan[]
  cellColors?: Record<string, CellColorSpec>
  widths?: number[]
  columns?: string | Block[][]
  side?: number
  columnRatio?: number
  columnCount?: number
  columnWidths?: number[]
  columnPath?: ColumnLevel[]
  kind?: string
  tone?: string
  height?: number
  trash?: number
}

// Layout and neighbouring identities recorded before moving a block to trash.
export interface RemovedSlot extends Pick<Block, 'id' | 'depth' | 'columns' | 'side' | 'columnRatio' | 'columnWidths' | 'columnPath'> {
  parent?: string
  prev?: string
  next?: string
}

export interface ColumnOption {
  name: string
  color: string
}

export interface Column {
  id: string
  type: string
  name: string
  width?: number
  glyph?: string
  description?: string
  style?: string
  max?: number
  color?: string
  dateFormat?: string
  hideOnPage?: boolean
  options?: ColumnOption[]
  format?: string
  formula?: string
  target?: string
  reverse?: string
  mirror?: string
  rel?: string
  relation?: string
  prop?: string
  agg?: string
  aggregation?: string
  prefix?: string
  single?: boolean
}

export interface View {
  id: string
  name: string
  layout: string
  glyph?: string
  description?: string
  peek?: string
  preview?: string
  fit?: boolean
  rowNumbers?: boolean
  wrapAll?: boolean
  lines?: boolean
  compact?: boolean
  sunday?: boolean
  showPageIcon?: boolean
  hideEmpty?: boolean
  collapsed?: string[]
  chartSort?: string
  filters?: FilterRule[]
  sorts?: SortRule[]
  colors?: FilterRule[]
  hidden?: string[]
  columnOrder?: string[]
  widths?: Record<string, number>
  wrap?: Record<string, boolean>
  calc?: Record<string, string>
  group?: string
  subGroup?: string
  date?: string
  start?: string
  end?: string
  cover?: string
  cardSize?: string
  cardRatio?: string
  focusX?: number
  focusY?: number
  presentation?: boolean
  showToolbar?: boolean
  showTabs?: boolean
  showNew?: boolean
  showCardAdd?: boolean
  showEdit?: boolean
  frozen?: number
  freeze?: string
  subitems?: string | boolean
  showRules?: boolean
  logic?: string
  chart?: string
  chartValue?: string
  chartAgg?: string
  order?: string[]
}

export interface Database {
  id: string
  page: string
  title: string
  description?: string
  columns: Column[]
  order: string[]
  seq: number
  templates: string[]
  default?: string
  trash?: number
  removed?: { block: Block; index: number; rows: string[]; slot?: RemovedSlot }
  locked?: boolean
  subitems?: boolean
}

export interface PageCover extends MediaRef {
  preset?: number
}

export interface PageComment {
  id: string
  block?: string | null
  quote?: string
  text: string
  time: number
  resolved?: boolean
}

// A property is keyed by its column ID. Narrow values using the column type,
// including values read from an older backup or a user-defined formula.
export type PageProps = Record<string, unknown>

export interface Page {
  id: string
  title: string
  parent: string | null
  blocks: Block[]
  props: PageProps
  icon?: string
  cover?: PageCover | null
  coverMode?: 'fit' | 'fill'
  position?: number
  full?: boolean
  small?: boolean
  font?: string
  database?: boolean
  locked?: boolean
  template?: boolean
  notionLayout?: boolean
  showcase?: boolean
  primaryProperties?: string[]
  cardFocusX?: number
  cardFocusY?: number
  db?: string
  num?: number
  trash?: number
  removedAt?: number
  removedSlot?: RemovedSlot
  created: number
  updated: number
  comments?: PageComment[]
}

export interface NotebookDoc {
  schema: number
  name: string
  home: string | null
  favorites: string[]
  pages: Record<string, Page>
  dbs: Record<string, Database>
  [key: string]: unknown
}

export interface FilePickerAcceptType {
  description?: string
  accept: Record<string, string[]>
}

export interface SaveFilePickerOptions {
  suggestedName?: string
  excludeAcceptAllOption?: boolean
  types?: FilePickerAcceptType[]
}

export interface FileSystemWritableFileStreamLike {
  write(data: Blob | BufferSource | string): Promise<void>
  close(): Promise<void>
}

export interface FileSystemFileHandleLike {
  createWritable(): Promise<FileSystemWritableFileStreamLike>
}

declare global {
  interface Window {
    boundlessPath?: string
    boundlessActor?: string
    boundlessPref?: string
    boundlessName?: (id: string) => string
    showSaveFilePicker?: (opts?: SaveFilePickerOptions) => Promise<FileSystemFileHandleLike>
  }
  var boundlessPath: string | undefined
  var boundlessActor: string | undefined
  var boundlessPref: string | undefined
  var boundlessName: ((id: string) => string) | undefined
  var boundlessPerson: ((id: string) => {name:string,email?:string} | undefined) | undefined
}

// Document changes go through change/undo/replaceWorkspace or a validated
// sync response. The live document may be ahead of its confirmed baseline.
export interface DocumentState {
  doc: NotebookDoc | null
  base: NotebookDoc | null
  editSerial: number
}

export interface TeamPerson {
  id: string
  name: string
  disabled?: boolean
  kind?: string
  [key: string]: unknown
}

export interface TeamUserRef {
  id: string
  name?: string
  [key: string]: unknown
}

export interface TeamWorkspaceRef {
  id: string
  name?: string
  [key: string]: unknown
}

export interface TeamImportCopyHandle {
  doc: NotebookDoc
  save(): Promise<unknown>
}

export interface TeamEditInfo {
  name?: string
  stamp?: number
  [key: string]: unknown
}

export interface TeamBlockMenuGroups {
  collaboration?: unknown[]
  ai?: unknown[]
}

export interface TeamSlashCommand {
  id: string
  icon: string
  zh: string
  en: string
  aliases: string
  group: string
  shortcut?: string
  run?: (onInserted: () => void) => void
}

export interface TeamSidebarView {
  list?: HTMLElement
  inbox?: unknown
  tabs?: unknown
  footer?: unknown
}

export interface TeamDatabaseTools {
  automation?: () => unknown
  columns?: Column[]
  fill?: (col: Column) => unknown
  [key: string]: unknown
}

export interface TeamSessionInfo {
  registryAccessFloor?: number
  pageLocks?: Record<string, boolean>
  roles: Record<string, number>
  dbRoles: Record<string, number>
  readOnly: Record<string, string[]>
  aiBlocked: Record<string, boolean>
  canCreate: boolean
  upload?: boolean
  public?: boolean
  schemaLocked: Record<string, boolean>
  areas: Record<string, string>
  owners: Record<string, boolean>
  records: Record<string, boolean>
  rules?: Record<string, unknown>
  sidebar?: Record<string, unknown>
  people?: TeamPerson[]
  user: TeamUserRef
  workspace?: TeamWorkspaceRef
  [key: string]: unknown
}

export interface TeamAIExtension {
  inChatPage: () => boolean
  chatPage: (id: string, active?: boolean) => unknown
  leaveChatPage: () => unknown
  contextChanged?: () => unknown
  availableSource: (page: Page) => boolean
  chat: (...args: unknown[]) => Promise<unknown>
  multi: (page: Page, blocks: Block[]) => unknown
  decoration: (page: Page, block: Block) => unknown
  pageItems: (page: Page) => unknown
  databaseItems?: (ctx: unknown) => unknown
  databaseTools?: (ctx: unknown) => TeamDatabaseTools
  formula: (...args: unknown[]) => unknown
  columnItems: (ctx: unknown, col: Column) => unknown
  [key: string]: unknown
}

export type DeferredHit = {at:number; length:number; count:number; detail:string; block:string}
export interface TeamSearchIndex {
  incoming: (pageId: string) => Page[] | undefined
  cancel?: () => void
  find: (query: string, ranked?: boolean) => Promise<Map<string, number>|null> | undefined
}

// The team bridge is attached at bootstrap. Permissions always come from
// the active projection, never from the last rendered controls.
export interface TeamSession {
  preferAccount?: (id:string,hash:string,resume:()=>void)=>boolean
  previewTypst?(panel: HTMLElement, session: { source: string; signal: AbortSignal; live: () => boolean }): Promise<void>
  bodyPending?: (id: string) => boolean
  requestPage?: (id: string) => void
  matchPages?: (query:string, eligible:readonly Page[]) => Promise<Map<string,DeferredHit>|'unavailable'|null> | undefined
  independentBodyPending?: (id: string) => boolean
  cancelPageSearch?: () => void
  waitForPages?: (ids?: readonly string[]) => Promise<boolean> | undefined
  importScope?: () => Promise<import('./import-receipt.js').ReceiptScope|undefined> | undefined
  readonly public: boolean
  readonly ended?: boolean
  readonly paused?: boolean
  readonly admin?: boolean
  readonly access: number
  readonly info: TeamSessionInfo
  readonly aiEnabled?: boolean
  readCalendarFeed?(url: string, signal: AbortSignal): Promise<string>
  readonly ai: TeamAIExtension
  readonly searchIndex?: TeamSearchIndex
  cachedFile?(id: string): Promise<{ blob: Blob; signal: AbortSignal } | null>
  readonly commentReveals?: Set<Block>
  canNew(parent?: Page | null): boolean
  role(page?: Page | null): number
  canEdit(page: Page): boolean
  prepareImportCopy(doc: NotebookDoc): TeamImportCopyHandle
  importCopy(doc: NotebookDoc): Promise<unknown>
  ready(requested?: unknown): unknown
  connected(): Promise<boolean>
  change(...args: unknown[]): unknown
  uploaded(id: string, result: UploadResult, stamp: number, changed: boolean): void
  canUndo(redo: boolean): boolean
  hasRejectedEdit?(id: string): boolean
  recoverRejectedEdit?(id: string): boolean
  undo(redo?: boolean, keyboard?: boolean): void
  flush(): Promise<void>
  initialize(): Promise<void>
  history(page?: Page | null): Promise<unknown> | unknown
  logout(): Promise<void> | void
  comments(page: Page, block?: Block | null, quote?: string): unknown
  commentCount(page: Page, block: Block): number
  repaintQuotes?(): void
  configureDB(ctx: unknown): void
  columnLocked(ctx: unknown, col: Column): boolean
  pinViewItem(page: Page, block: Block, view: View): unknown
  emptyChoices(page: Page): unknown[]
  pageItems(page: Page, full?: boolean): unknown
  accountItems(): unknown
  blockItems(...args: unknown[]): TeamBlockMenuGroups | null | undefined
  mentionItems(...args: unknown[]): Node[]
  selectionMenu(...args: unknown[]): unknown
  restrictedMenu(page: Page, target: unknown, footer?: unknown): boolean
  canReplayRecords(page: Page, redo: boolean): boolean
  lastEdit(page: Page): Promise<TeamEditInfo | null | undefined>
  blockLastEdit(page: Page, block: Block): Promise<TeamEditInfo | null | undefined>
  workspaceMenu(target: unknown): unknown
  workspaceButton(...args: unknown[]): unknown
  workspaceLogo(...args: unknown[]): unknown
  profileButton(...args: unknown[]): unknown
  customizeSidebar(...args: unknown[]): unknown
  createWorkspace(...args: unknown[]): unknown
  openInbox(...args: unknown[]): unknown
  settings(...args: unknown[]): unknown
  saveCollections?(rules: import('./collection-schema.js').CollectionRule[], version: number): Promise<boolean>
  sidebar(...args: unknown[]): TeamSidebarView | null | undefined
  bar(...args: unknown[]): unknown[]
  barScope(...args: unknown[]): unknown
  paint(...args: unknown[]): unknown
  paintMath(...args: unknown[]): unknown
  personPicker(...args: unknown[]): unknown
  slash(...args: unknown[]): TeamSlashCommand[]
  onKey(...args: unknown[]): unknown
  onText(...args: unknown[]): unknown
  visit(...args: unknown[]): unknown
  warmPage(...args: unknown[]): unknown
}

export interface SessionState<Store> {
  store: Store | null
  team?: TeamSession
}

// Only the persistence and sync layers advance the acknowledged revision.
export interface SyncState {
  rev: number
  status: string
  error?: string
  disconnected?: boolean
}

export interface CellCursor {
  block: string
  p: string
  c: string
  anchor?: { p: string; c: string }
}

export interface DragState {
  type: string
  id?: string
  page?: string
  db?: string
  row?: string
  block?: string
  view?: string | View
  col?: Column
  owner?: object
  source?: HTMLElement
  o?: ColumnOption
}

export interface BlockSelectionState {
  page: string
  ids: string[]
}

export interface LiveDatabaseContext {
  db: Database
  p?: Page
  b?: Block
  v: View
  cols: Column[]
  rows: Page[]
  root?: HTMLElement
  open?: (page: Page, opts?: { focus?: boolean }) => unknown
  search?: string
  [key: string]: unknown
}

// Page-local controls must be released together on navigation, replacement
// and loss of page access. They are never persisted with the document.
export interface EditorState {
  pageId: string | null
  peekId: string | null
  peekMode: string
  peekFrom: string | null
  expanded: Block | null
  uploads?: number
  hoverTimer?: ReturnType<typeof setTimeout>
  render: (...args: unknown[]) => unknown
  navigate: (...args: unknown[]) => unknown
  openRow: (...args: unknown[]) => unknown
  newPage: (parent?: Page | null, database?: boolean, kind?: string, title?: string) => Page | undefined
  search: (...args: unknown[]) => unknown
  emoji: (...args: unknown[]) => unknown
  media: (...args: unknown[]) => unknown
  export: (...args: unknown[]) => unknown
  query: Record<string, string>
  rows: Map<string, Set<string>>
  cell: CellCursor | null
  drag: DragState | null
  month: Record<string, Date>
  limits: Record<string, number>
  showFilters: Map<string, boolean>
  collapsed: Set<string>
  pageLocked: boolean
  context?: Function
  recordBodyChanged?: (page: Page, structural?: boolean) => void
  coverView?: (page: Page, mini?: boolean) => HTMLElement | null
  comments?: (page: Page, block?: Block | null, quote?: string) => unknown
  focusBlock?: (...args: unknown[]) => unknown
  removeBlock?: (...args: unknown[]) => unknown
  importDrop?: (files: Iterable<File>) => Promise<unknown>
  importFiles?: (...args: unknown[]) => unknown
  importKind?: (...args: unknown[]) => unknown
  exportCSV?: (...args: unknown[]) => unknown
  exportReadable?: (...args: unknown[]) => unknown
  copyMarkdown?: (...args: unknown[]) => unknown
  canMergeCSV?: (...args: unknown[]) => boolean
  mergeCSV?: (...args: unknown[]) => unknown
  addRow?: (...args: unknown[]) => unknown
  aiTools?: (...args: unknown[]) => unknown
  applySorts?: (...args: unknown[]) => unknown
  blockMenu?: (...args: unknown[]) => unknown
  blockSelection?: () => BlockSelectionState | null | undefined
  clearContexts?: (keep?: string | null, resetForms?: boolean) => void
  closePeek?: (...args: unknown[]) => unknown
  commit?: (...args: unknown[]) => unknown
  configureView?: (db: Database, layout: string, name?: string) => View
  convert?: (...args: unknown[]) => unknown
  convertBlocks?: (...args: unknown[]) => unknown
  database?: (...args: unknown[]) => unknown
  duplicateBlock?: (...args: unknown[]) => unknown
  expandDB?: (...args: unknown[]) => unknown
  extendBlocks?: (...args: unknown[]) => unknown
  filters?: (...args: unknown[]) => unknown
  groups?: (...args: unknown[]) => unknown
  jumpTo?: (...args: unknown[]) => unknown
  mobilePageActions?: (...args: unknown[]) => unknown
  moveBlocks?: (...args: unknown[]) => unknown
  pageMenu?: (...args: unknown[]) => unknown
  parentPicker?: (...args: unknown[]) => unknown
  pasteGrid?: (...args: unknown[]) => unknown
  pickPage?: (...args: unknown[]) => unknown
  properties?: (...args: unknown[]) => unknown
  redrawRows?: (...args: unknown[]) => unknown
  releaseBlocks?: (...args: unknown[]) => unknown
  rowProperties?: (...args: unknown[]) => unknown
  selectBlocks?: (...args: unknown[]) => unknown
  setEditingCell?: (...args: unknown[]) => unknown
  shortcuts?: (...args: unknown[]) => unknown
  stepCell?: (...args: unknown[]) => unknown
  tableController?: (...args: unknown[]) => unknown
  templates?: (...args: unknown[]) => unknown
  turnBlocksType?: (...args: unknown[]) => unknown
}

export type AppState<Store> = DocumentState & SessionState<Store> & SyncState & EditorState
