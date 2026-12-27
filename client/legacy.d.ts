// Keep declarations scoped to actual browser modules. Generated JS is
// bundled at runtime. A typo in an import must still fail the client build.
declare module '*public/state.js' {
  type Data = import('./net').Data
  type Page = import('./net').Page
  type Notebook = import('./net').Notebook
  export const S: Data & {
    doc: Notebook
    base: Notebook
    editSerial: number
    rev: number
    pageId: string
    peekId: string | null
    disconnected?: boolean
    status: string
    render: (what?: unknown, target?: unknown) => void
  }
  export function resetPageView(closePeek?: boolean): void
  export function editing(): Page | undefined
  export function page(): Page | undefined
  export function locationFor(p: {id: string}, params?: Data): string
  export function pageURL(p: {id: string}, params?: Data): string
  export function title(p?: {title?: string} | null): string
  export function canManagePage(p?: Page): boolean
  export function change(label: string, fn: () => unknown, refresh?: unknown, page?: Page | null,
    group?: string, scope?: 'workspace' | 'page' | {create: string}, marks?: Data): unknown
  export function undo(redo?: boolean, keyboard?: boolean): void
  export function exportAll(doc?: Notebook): Promise<void>
  export function showHistory(): Promise<void>
  export function historySelection(marks: Data | undefined, redo: boolean): {from: Data; to: Data} | undefined
  export function continuedInput(last: Data | undefined, marks: Data | undefined, inTime: boolean): boolean
}
declare module '*public/storage.js' {
  type Data = import('./net').Data
  export class NotebookStore {
    private: boolean
    tab: string
    config: Data
  }
  export function workspaceDelta(previous: Data, next: Data): import('./sync-contract').Changes
  export function mergeChanges<T extends Data>(base: T, mine: T, theirs: T): {doc: T; conflicts: string[]}
}
declare module '*public/app.js'
declare module '*public/database.js'
declare module '*public/formula.js'
declare module '*public/model.js'
declare module '*public/motion.js'
declare module '*public/navigation.js'
declare module '*public/rich.js'
declare module '*public/ui.js'
declare module '*public/uploads.js'
declare module '*public/view-filters.js'
declare module '*/math.js' {
  export function renderFormula(value: string): string
}
interface Window {
  boundlessPath: string
  boundlessActor?: string
  boundlessPref: string
  boundlessName: (id: string) => string
}
declare module '*.css'
