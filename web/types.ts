export type Dict<T = any> = Record<string, T>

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

export interface Block {
  id: string
  type: string
  html?: string
  depth?: number
  checked?: boolean
  closed?: boolean
  emoji?: string
  color?: string
  language?: string
  page?: string
  db?: string
  linked?: boolean
  views?: View[]
  url?: string
  name?: string
  caption?: string
  media?: MediaRef
  header?: boolean
  cells?: string[][]
  merges?: Dict
  widths?: number[]
  columns?: Block[][]
  columnWidths?: number[]
  [key: string]: any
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
  options?: ColumnOption[]
  format?: string
  formula?: string
  target?: string
  reverse?: string
  relation?: string
  prop?: string
  agg?: string
  prefix?: string
  [key: string]: any
}

export interface View {
  id: string
  name: string
  layout: string
  filters?: any[]
  sorts?: any[]
  hidden?: string[]
  widths?: Record<string, number>
  wrap?: Record<string, boolean>
  calc?: Record<string, string>
  group?: string
  date?: string
  start?: string
  end?: string
  cover?: string
  cardSize?: string
  frozen?: number
  order?: string[]
  [key: string]: any
}

export interface Database {
  id: string
  page: string
  title: string
  columns: Column[]
  order: string[]
  seq: number
  templates: string[]
  trash?: number
  removed?: { block: Block; index: number; rows: string[] }
  locked?: boolean
  subitems?: boolean
  [key: string]: any
}

export interface Page {
  id: string
  title: string
  parent: string | null
  blocks: Block[]
  props: Dict
  icon?: string
  cover?: any
  full?: boolean
  small?: boolean
  font?: string
  database?: boolean
  locked?: boolean
  template?: boolean
  db?: string
  num?: number
  trash?: number
  removedAt?: number
  created: number
  updated: number
  comments?: any[]
  [key: string]: any
}

export interface NotebookDoc {
  schema: number
  name: string
  home: string | null
  favorites: string[]
  pages: Record<string, Page>
  dbs: Record<string, Database>
  [key: string]: any
}

declare global {
  interface Window {
    boundlessPath?: string
    boundlessActor?: string
    boundlessPref?: string
    boundlessName?: (id: string) => string
    showSaveFilePicker?: (opts?: any) => Promise<any>
  }
}

// Document changes go through change/undo/replaceWorkspace or a validated
// sync response. The live document may be ahead of its confirmed baseline.
export interface DocumentState {
  doc: NotebookDoc | null
  base: NotebookDoc | null
  editSerial: number
}

// The team bridge is attached at bootstrap. Permissions always come from
// the active projection, never from the last rendered controls.
export interface TeamSession {
  readonly public: boolean
  readonly ended?: boolean
  readonly access: number
  readonly info: {
    roles: Record<string, number>
    dbRoles: Record<string, number>
    readOnly: Record<string, string[]>
    aiBlocked: Record<string, boolean>
    canCreate: boolean
    [key: string]: any
  }
  canNew(parent?: Page | null): boolean
  role(page?: Page | null): number
  canEdit(page: Page): boolean
  prepareImportCopy(doc: NotebookDoc): { doc: NotebookDoc; save(): Promise<unknown> }
  importCopy(doc: NotebookDoc): Promise<unknown>
  [extension: string]: any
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

// Page-local controls must be released together on navigation, replacement
// and loss of page access. They are never persisted with the document.
export interface EditorState {
  pageId: string | null
  peekId: string | null
  peekMode: string
  peekFrom: string | null
  expanded: Block | null
  render: (...args: any[]) => any
  navigate: (...args: any[]) => any
  openRow: (...args: any[]) => any
  newPage: (...args: any[]) => any
  search: (...args: any[]) => any
  emoji: (...args: any[]) => any
  media: (...args: any[]) => any
  export: (...args: any[]) => any
  query: Record<string, any>
  rows: Map<string, any>
  cell: any
  drag: any
  month: Record<string, any>
  limits: Record<string, any>
  showFilters: Map<string, any>
  collapsed: Set<string>
  pageLocked: boolean
}

export interface AppState<Store> extends DocumentState, SessionState<Store>, SyncState, EditorState {
  [key: string]: any
}
