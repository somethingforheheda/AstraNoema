import type { AssetSettings, CachePanelState } from './cache-panel-contract'
import { isRecord } from './values'

const MiB = 1024 * 1024
export const defaultLimit = 2048 * MiB
export const settingsKey = (scope: string) => 'bn-media-pref:' + scope
export const defaultSettings = (): AssetSettings => ({ enabled: true, limit: defaultLimit, preload: 'auto' })

export function validSettings(value: unknown): value is AssetSettings {
  return (
    isRecord(value) &&
    typeof value.enabled === 'boolean' &&
    typeof value.limit === 'number' &&
    [256, 512, 1024, 2048, 5120, 10240].includes(value.limit / MiB) &&
    (value.preload === 'auto' || value.preload === 'wifi' || value.preload === 'manual')
  )
}

export function readSettings(scope: string) {
  try {
    const raw = localStorage.getItem(settingsKey(scope))
    if (raw === null) return defaultSettings()
    const parsed: unknown = JSON.parse(raw)
    if (validSettings(parsed)) return parsed
  } catch {
    /* no persistent state */
  }
  return { ...defaultSettings(), enabled: false }
}

// Leave space for the document store, draft journal, and other origin data.
// estimated usage already includes our own store: count it only once.
export function storageBudget(limit: number, bytes: number, estimate?: StorageEstimate): number {
  if (
    !estimate ||
    typeof estimate.quota !== 'number' ||
    !Number.isFinite(estimate.quota) ||
    typeof estimate.usage !== 'number' ||
    !Number.isFinite(estimate.usage)
  )
    return Math.min(limit, 256 * MiB)
  const quota = Math.max(0, estimate.quota)
  const other = Math.max(0, estimate.usage - bytes)
  const reserve = Math.min(128 * MiB, Math.ceil(quota / 5))
  return Math.max(0, Math.floor(Math.min(limit, quota - other - reserve)))
}

type Link = { type?: string; saveData?: boolean }
function connection(): Link | undefined {
  return (navigator as Navigator & { connection?: Link }).connection
}
export function network(link = connection()): CachePanelState['network'] {
  if (!link?.type || link.type === 'unknown') return 'unknown'
  return link.type === 'wifi' ? 'wifi' : 'other'
}
export function mayPreload(policy: AssetSettings['preload'], link = connection()) {
  // effectiveType indicates throughput, not the physical connection.
  return !link?.saveData && (policy === 'auto' || (policy === 'wifi' && network(link) === 'wifi'))
}
export async function scopeHash(workspace: string, actor: string) {
  const bytes = new TextEncoder().encode('bn-asset-v1\n' + workspace + '\n' + actor)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
