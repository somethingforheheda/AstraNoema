import { S, attachTeam } from '../public/state.js'
import { team } from './team'
import { config, isPublicPath } from './net'
import { prepareAssetWorker, stopReads } from './asset-bridge'
import { setMediaPreloadGate, onMediaIdle } from '../public/media-preload.js'

attachTeam(team)
// Prevent a first-frame metadata request before the account's network preference is known.
if (prepareAssetWorker(!isPublicPath && !config.public && !!config.actor &&
    ['owner', 'admin', 'member'].includes(config.actor.kind))) {
  setMediaPreloadGate(() => false)
  onMediaIdle(id => stopReads(undefined, id))
}
if (!isPublicPath)
  window.addEventListener('hashchange', async () => {
    if (location.hash.startsWith('#join=')) {
      await team.flush()
      if (S.status === 'saved') location.reload()
    }
  })
