import type { WorkspaceSummary } from './net'
import type { AssetLease, AssetRepository } from './asset-contract'
import { scopeHash } from './asset-policy'

// Only a fresh, complete membership projection may retire another workspace.
// The store contains hashed partitions, never a directory of accounts.
export async function retireMissingSpaces(
  repo: AssetRepository,
  memberships: readonly WorkspaceSummary[],
  actor: string,
  workspace: string,
  access: number,
  member: boolean,
  current: () => boolean,
  cancel: (lease: AssetLease) => void,
) {
  if (!current() || !memberships.some((w) => w.id === workspace)) return
  const scopes = await repo.partitions()
  if (!scopes.length || !current()) return
  const local = await scopeHash(workspace, actor)
  const valid = new Set(
    await Promise.all(
      memberships
        .filter((w) => (w.id === workspace ? member : !w.kind || ['owner', 'admin', 'member'].includes(w.kind)))
        .map((w) => scopeHash(w.id, actor)),
    ),
  )
  for (const { lease, created } of scopes) {
    if (!current()) return
    if (valid.has(lease.scope)) continue
    // An older tab may predate a newly joined workspace. Only the server's
    // epoch can supersede a local lease created in this document's lifetime.
    if (lease.scope === local ? lease.access > access : created >= performance.timeOrigin) continue
    await repo.clear(lease.scope, current, lease)
    if (current()) cancel(lease)
  }
}
