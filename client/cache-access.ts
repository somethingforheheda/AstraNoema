// Only a fresh primary snapshot may attest that every intervening access
// change was limited to the workspace directory. This is a retention rule,
// never an access cursor for sync, a write, or an attachment request.
type VerifiedInfo = {
  public?: boolean
  workspace?: {id: string}
  registryAccessFloor?: number
}

export function registryFloor(info: VerifiedInfo): number | undefined {
  return info.public === false && info.workspace?.id === '' ? info.registryAccessFloor : undefined
}

export function sameCacheAccess(saved: number, access: number, floor?: number): boolean {
  if (!Number.isSafeInteger(saved) || !Number.isSafeInteger(access) || saved < 0) return false
  return saved === access ||
    (floor !== undefined && Number.isSafeInteger(floor) && floor > 0 && floor <= saved && saved < access)
}
