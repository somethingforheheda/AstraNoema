import type { AssetUsage } from './asset-contract'
export type AssetSettings = {
  enabled: boolean
  /** Bytes, desired upper limit. Actual space is selected from the browser quota. */
  limit: number
  preload: 'auto' | 'wifi' | 'manual'
}
/** pinned and skipped count distinct attachments. bytes counts only pinned data. */
export type SavedPage = { id: string; title: string; bytes: number; pinned: number; skipped: number }
export type CachePanelState = {
  available: boolean
  settings: AssetSettings
  budget: number
  usage: AssetUsage
  network: 'wifi' | 'other' | 'unknown'
  pages: SavedPage[]
  current?: { id: string; title: string; unavailable?: string }
}
export interface CacheSettingsControl {
  offline(): boolean
  read(): Promise<CachePanelState>
  configure(settings: AssetSettings): Promise<void>
  clear(): Promise<void>
  save(page: string, signal: AbortSignal, progress: (received: number, total: number) => void): Promise<void>
  remove(page: string): Promise<void>
}
// client/cache-panel.ts exports async function cachePanel(control: CacheSettingsControl, live:()=>boolean):Promise<HTMLElement>
