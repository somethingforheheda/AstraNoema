import type { Assert, Closed, Equal, Known, ReadOnlyKeys } from './check'
import type { S, ClientState, TeamSession, Refresh, syncOwner } from '../../public/state.js'
import type { team } from '../../client/team'
import type { Data, Issue, Notebook, State, config } from '../../client/net'
import type { Commit, Cursor, FullSnapshot, Increment } from '../../client/sync-contract'
import type { update } from '../../client/ai-settings-state'

type Protected = 'doc' | 'base' | 'editSerial' | 'rev' | 'pageId' | 'peekId' |
  'status' | 'store' | 'team' | 'disconnected'
type Info = typeof S.team.info
type Owned = Parameters<typeof update>

export type ClientBoundary = [
  Assert<Equal<Data[string], unknown>>,
  Assert<Equal<Notebook['pages'][string]['props'][string], unknown>>,
  Assert<Equal<Notebook['pages'][string]['blocks'][number]['db'], string | undefined>>,
  Assert<Equal<Parameters<typeof team.configureDB>[0]['db']['id'], string>>,
  Assert<Equal<Parameters<typeof team.selectionMenu>[0]['el'], HTMLElement>>,
  Assert<Closed<ClientState>>,
  Assert<Closed<TeamSession>>,
  Assert<Closed<Info>>,
  Assert<Closed<typeof S.team.ai>>,
  Assert<typeof team extends TeamSession ? true : false>,
  Assert<ReadOnlyKeys<typeof S, Protected>>,
  Assert<ReadOnlyKeys<Info, 'roles' | 'dbRoles' | 'aiBlocked' | 'owners' | 'readOnly'>>,
  Assert<Equal<Info['roles'][string], number>>,
  Assert<Closed<State['rules'][string]>>,
  Assert<Equal<Info['rules'][string]['columns'][string]['grants'][string], number>>,
  Assert<Equal<typeof S.pageId, string | null>>,
  Assert<Equal<Parameters<typeof syncOwner.install>, [Notebook]>>,
  Assert<Equal<ReturnType<typeof S.team.canEdit>, boolean>>,
  Assert<Closed<typeof config>>,
  Assert<Equal<Issue['data'][string], unknown>>,
  Assert<Closed<Cursor>>,
  Assert<Closed<Commit['delta']>>,
  Assert<Equal<FullSnapshot['full'], true>>,
  Assert<Equal<Increment['full'], false>>,
  Assert<Known<Awaited<ReturnType<typeof S.team.currentIdentity>>>>,
  Assert<Equal<{type:'db'; db:string; rows:number[]} extends Refresh ? true : false, false>>,
  Assert<Equal<['edit-chat', {id:string; pinned:string}] extends Owned ? true : false, false>>,
  Assert<Equal<['delete-skill', {name:string}] extends Owned ? true : false, false>>
]
