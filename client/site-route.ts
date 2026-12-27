export type Registration = 'closed' | 'invite' | 'open'
export type SiteActor = Readonly<{ id: string; name: string; username?: string }>

// Only an explicit site root or a canonical workspace URL is a home. Do not
// forward a public credential, an invitation or an OAuth request to it.
export function siteHome(value: unknown): value is string {
  return typeof value === 'string' && /^\/w\/[\w-]{1,120}\/$/.test(value)
}

export function homeVisit(hash: string) {
  return hash === '' || hash === '#/' || hash === '#register'
}

export function inviteTarget(value: unknown, workspace: string): value is string {
  if (typeof value !== 'string') return false
  const root = workspace ? '/w/' + workspace + '/' : '/'
  return value === root || (value.startsWith(root) && /^#\/[\w-]{1,120}$/.test(value.slice(root.length)))
}
