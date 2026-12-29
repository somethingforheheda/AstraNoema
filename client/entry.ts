import { base, workspaceBase, isPublicPath, config, expire, clearExpiredLogin, isLoginScreen } from './net'
import { startTeamCache, watchTabSession, workspaceLogin } from './cache-session'
import { homeVisit, siteHome } from './site-route'
import { startSkin } from '../public/skin.js'
import './team.css'
import './agent.css'
import './portrait.css'

declare const __BOUNDLESS_EDITOR_PARTS__: string[]

// Plain text from /mode.json only. Do not show unverified cached text while
// waiting for permissions, or mount any interactive controls on this preview.
function showFirstPage(first: { title: string; icon: string; lines: string[][]; full: boolean }) {
  const root = document.getElementById('boot')
  if (!root || !first.title) return
  const part = (cls: string, text = '') => {
    const el = document.createElement('div')
    el.className = cls
    el.textContent = text
    el.dir = 'auto'
    return el
  }
  try {
    const prefs = JSON.parse(localStorage.getItem(window.boundlessPref!) || '{}')
    const appearance = JSON.parse(localStorage.getItem('boundless-appearance') || '{}')
    const theme = appearance.theme ?? prefs.theme
    if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme
    if (theme === 'system') document.documentElement.dataset.theme =
      matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    if (prefs.collapsed) root.style.setProperty('--sidebar', '0px')
    else if (Number.isFinite(prefs.sidebar)) root.style.setProperty('--sidebar', Math.max(180,Math.min(500,prefs.sidebar)) + 'px')
  } catch { /* optional local preferences */ }
  const page = part('doc' + (first.icon ? ' with-icon' : '') + (first.full ? ' full' : ''))
  const body = part('page-content')
  const head = part('page-header')
  if (first.icon) head.append(part('page-emoji', first.icon))
  head.append(part('doc-options'), part('page-title', first.title))
  body.append(head)
  for (const [kind, text] of first.lines)
    body.append(part('bl-opening-line' + (['h1','h2','h3'].includes(kind) ? ' heading' : ''), text))
  page.append(body)
  root.classList.add('bl-opening')
  root.setAttribute('aria-busy', 'true')
  root.replaceChildren(page, part('bl-opening-state', '正在同步…'))
  const clear = () => {
    root.replaceChildren()
    root.classList.remove('bl-opening')
    root.removeAttribute('aria-busy')
    root.style.removeProperty('--sidebar')
    removeEventListener('hashchange', clear)
    removeEventListener('bl:end', clear)
    observer.disconnect()
  }
  const observer = new MutationObserver(() => { if (root.hidden) clear() })
  observer.observe(root,{attributes:true,attributeFilter:['hidden']})
  addEventListener('hashchange', clear)
  addEventListener('bl:end', clear)
}

async function boot() {
  startSkin()
  watchTabSession()
  window.boundlessPath = base
  const [fragment, params] = location.hash.split('?')
  const page = fragment.match(/^#\/([\w-]+)$/)?.[1]
  const fromShare = !isPublicPath && page && new URLSearchParams(params).get('from') === 'share'
  const query = page && (isPublicPath || fromShare) ? '?' + new URLSearchParams({ page }) : ''
  const firstRoute = location.hash
  const open = !isPublicPath && !fromShare && (page || (!fragment || fragment === '#/' ? '~home' : ''))
  const loginScope = workspaceLogin(isPublicPath ? '' : workspaceBase.slice(3))
  const res = await fetch(base + '/mode.json' + query, {
    cache: 'no-store', headers: open ? { 'X-Boundless-Open': open } : {},
  })
  const cfg = await res.json()
  const first = cfg.opening
  delete cfg.opening
  if (!res.ok) {
    if (workspaceBase && !isPublicPath && res.status === 404 && cfg.error === '工作空间不存在')
      return expire('工作空间不存在或已删除', false, 'primary')
    return expire(cfg.error, res.status === 401)
  }
  if (!isPublicPath && !cfg.actor && !cfg.siteActor && !isLoginScreen(cfg)) return expire('无法确认登录状态，请重试', false)
  if (page && !isPublicPath && !fromShare && typeof cfg.guestCode === 'string' && /^[\w-]{1,120}$/.test(cfg.guestCode)) {
    if (!cfg.actor && !cfg.siteActor) await clearExpiredLogin()
    if (location.hash === firstRoute) location.replace(workspaceBase + '/s/' + cfg.guestCode + '/' + firstRoute)
    else location.reload()
    return
  }
  if (isPublicPath && cfg.accountPage) {
    location.replace((workspaceBase || '') + '/' + (page === cfg.accountPage ? location.hash : '#/' + cfg.accountPage))
    return
  }
  // Once a primary invitation has been accepted, "/" is a real destination
  // in the workspace switcher. Do not bounce that member back to siteHome.
  if (!base && !cfg.actor && cfg.siteActor && homeVisit(firstRoute) && siteHome(cfg.siteHome)) {
    if (location.hash === firstRoute) location.replace(cfg.siteHome)
    else location.reload()
    return
  }
  Object.assign(config, cfg)
  window.boundlessActor = cfg.actor?.id
  window.boundlessPref = 'boundless-view-' + (workspaceBase ? workspaceBase.slice(3) + '-' : '') + (cfg.actor?.id ?? 'start')
  if (!isPublicPath && cfg.actor && !cfg.public) {
    if (open && first && (open === '~home' || open === first.id) && location.hash === firstRoute)
      showFirstPage(first)
    const started = await startTeamCache(cfg.actor.id, (deleted) => {
      if (deleted) return expire('当前工作空间已不可用', false, 'primary')
      // A logout from a different workspace may still leave this login valid.
      void fetch(base + '/mode.json', { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(live => {
          if (live?.actor?.id !== cfg.actor.id) expire('当前账号已退出或已切换', false, 'reset')
          else expire('登录状态已更新，请重新打开工作区', false, 'retry')
        })
        .catch(() => expire('需要重新验证当前账号', false))
    }, loginScope)
    if (started === false) return
  }
  if (!isPublicPath && (cfg.actor || cfg.siteActor) && location.hash.startsWith('#join=')) {
    const { accept } = await import('./login')
    return accept(cfg)
  }
  if (!cfg.actor) {
    if (!isPublicPath && !cfg.siteActor) await clearExpiredLogin()
    const { login, sharedPageAccess, workspaceAccess } = await import('./login')
    if (!isPublicPath && cfg.siteActor) {
      const home = siteHome(cfg.siteHome) ? cfg.siteHome : '/'
      // A primary account may still have a separate, pre-registry login
      // in the destination workspace. Never assume the two are the same.
      const local = workspaceBase && !cfg.siteHome && cfg.ready && !cfg.claim ? () => login(cfg) : undefined
      if (page) return sharedPageAccess(page, cfg.siteActor, { home, local })
      if (workspaceBase && home !== workspaceBase + '/' && homeVisit(firstRoute) && !cfg.claim && cfg.ready)
        return workspaceAccess(cfg.siteActor, { home, local })
    }
    return login(cfg)
  }
  if (!isPublicPath && location.hash === '#register') history.replaceState(null, '', workspaceBase + '/')
  if (fromShare) {
    if (!cfg.pageAccess) {
      const { sharedPageAccess } = await import('./login')
      const actor = cfg.siteActor?.id === cfg.actor.id ? cfg.siteActor : cfg.actor
      return sharedPageAccess(page, actor, { home: siteHome(cfg.siteHome) ? cfg.siteHome : '/', kind: cfg.actor.kind })
    }
    history.replaceState(null, '', (workspaceBase || '') + '/#/' + page)
  }
  if (!isPublicPath && !workspaceBase && location.hash.startsWith('#oauth=')) {
    const { consent } = await import('./connections')
    return consent(cfg.actor, location.hash.slice(7))
  }
  // Start independent module requests together only after authentication.
  const editorParts = __BOUNDLESS_EDITOR_PARTS__
  for (const href of editorParts) {
    const preload = document.createElement('link')
    preload.rel = 'modulepreload'
    preload.href = href
    document.head.append(preload)
  }
  await import('./workspace')
}
boot().catch(() => expire('暂时无法连接星念笔记，请检查服务后重试。', false))
