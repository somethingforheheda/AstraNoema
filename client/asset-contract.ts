/** Shared contract. Byte intervals are [start,end) throughout; HTTP Range ends are inclusive only at the network edge. */
export const PART_SIZE = 512 * 1024
export const ASSET_KINDS = ['image', 'audio', 'video', 'file'] as const
export type AssetKind = (typeof ASSET_KINDS)[number]
export type AssetLease = { scope: string; access: number; generation: string }
// A foreground operation records the confirmed document revision and checks
// its local owner again inside queued write transactions.
export type AssetSource = { revision: number; current: () => boolean }
export type AssetFile = { id: string; etag: string; size: number; kind: AssetKind }
export type AssetCatalogEntry = {
  file: AssetFile
  stored: number
  pages: string[]
  /** Page membership witness for omitted oversize files, stored on one pin per page. */
  skippedByPage?: [string, string[]][]
}
// Captured by a stream on its first lookup. Manual removal only retires writes,
// without invalidating the lease or interrupting authorized network playback.
export type Piece = { writeRevision?: number } & (
  | { hit: true; bytes: Uint8Array<ArrayBuffer> } // continuous from requested start, <= end
  | { hit: false; end: number } // gap up to next cached byte or requested end
)
export type AssetUsage = { total: number; files: number; pinned: number; byKind: Record<AssetKind, number> }

export interface AssetRepository {
  /** Only the verified foreground sign-in path may activate a scope. Smaller epochs cannot supersede a newer one. */
  activate(scope: string, access: number, current?: () => boolean, registryAccessFloor?: number): Promise<AssetLease>
  /** Returns null once retired, never implicitly activates. */
  current(scope: string): Promise<AssetLease | null>
  partitions(): Promise<{ lease: AssetLease; created: number }[]>
  /** Retire one partition (all if no scope), rejecting any later writes with its old lease. */
  clear(scope?: string, current?: () => boolean, expected?: AssetLease): Promise<void>
  /** Remember the latest confirmed attachment sources across tabs in this lease. */
  observe(lease: AssetLease, source: AssetSource): Promise<boolean>
  /** Drop an individual file, its pin refs and all its chunks. Also fence a pending first download. */
  remove(lease: AssetLease, id: string, source?: AssetSource): Promise<void>
  /** Only evict files observed by this source scan. Preserve concurrent downloads. */
  retain(
    lease: AssetLease,
    ids: readonly string[],
    observed?: readonly string[],
    source?: AssetSource,
  ): Promise<void>
  /** Only queued streams need a fence before a byte slot is available. */
  writeRevision?(lease: AssetLease): Promise<number | null>
  /** Read one contiguous hit or gap up to PART_SIZE. Set updateLRU to false to avoid all writes. */
  read(lease: AssetLease, file: AssetFile, start: number, end: number, updateLRU?: boolean): Promise<Piece>
  /** Cover [start,start+bytes.length). LRU per scope, refuse a write (false) if over quota or stale. */
  put(
    lease: AssetLease,
    file: AssetFile,
    start: number,
    bytes: Uint8Array,
    budget: number,
    writeRevision?: number,
    source?: AssetSource,
  ): Promise<boolean>
  /** Metadata hint only. The foreground must still verify the current version online. */
  completed(lease: AssetLease, id: string): Promise<boolean>
  /** Compose a fully cached, verified generic file. Never follows the lease into a new generation. */
  download(lease: AssetLease, file: AssetFile, updateLRU?: boolean): Promise<Blob | null>
  /** Metadata only, including distinct page references for each file version. */
  catalog(lease: AssetLease): Promise<AssetCatalogEntry[]>
  usage(lease: AssetLease): Promise<AssetUsage>
  /** Trim to budget if possible. Do not evict pinned files. Returns total remaining bytes. */
  trim(lease: AssetLease, budget: number): Promise<number>
  /** Replace a page's pin set atomically. Only complete files may be pinned. Empty files list unpins that page. */
  pin(
    lease: AssetLease,
    page: string,
    files: readonly AssetFile[],
    source?: AssetSource,
    skippedIds?: readonly string[],
  ): Promise<boolean>
  close(): void
}
// client/asset-db.ts exports createAssetRepository(): AssetRepository.
// No settings in this DB. On unavailable IDB/quota failures, throw a DOMException or return false from put;
// callers default to no cache. A stale lease must never yield bytes, mutate or evict the current partition.
