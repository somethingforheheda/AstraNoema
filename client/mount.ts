import { S, attachTeam } from '../public/state.js'
import { team } from './team'
import { isPublicPath } from './net'

attachTeam(team)
if (!isPublicPath)
  window.addEventListener('hashchange', async () => {
    if (location.hash.startsWith('#join=')) {
      await team.flush()
      if (S.status === 'saved') location.reload()
    }
  })
