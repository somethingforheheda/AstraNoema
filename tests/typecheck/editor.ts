import type { Assert, Closed, Equal, Known, ReadOnlyKeys } from './check'
import type { S, activatePage, setPeek } from '../../web/state.js'
import type { AppState, TeamSession } from '../../web/types.js'
import type { readZip, writeZip } from '../../web/archive.js'
import type { parseCSV } from '../../web/transfer.js'
import type { normalizeRect } from '../../web/db-interact.js'
import type { queryDatabase } from '../../web/db-query.js'
import type { toLogicalScrollTop } from '../../web/db-virtual.js'

type Protected = 'doc' | 'base' | 'editSerial' | 'rev' | 'pageId' | 'peekId' |
  'peekFrom' | 'status' | 'store' | 'team' | 'disconnected' | 'error'
export type EditorBoundary = [
  Assert<Closed<AppState<never>>>,
  Assert<Closed<TeamSession>>,
  Assert<ReadOnlyKeys<typeof S, Protected>>,
  Assert<Equal<Parameters<typeof activatePage>[0], string | null>>,
  Assert<Equal<Parameters<typeof setPeek>[0], string | null>>,
  Assert<Equal<Parameters<typeof readZip>[0], Blob>>,
  Assert<Known<Awaited<ReturnType<typeof readZip>>[number]>>,
  Assert<Equal<Awaited<ReturnType<typeof writeZip>>, Blob>>,
  Assert<Equal<ReturnType<typeof parseCSV>['rows'], string[][]>>,
  Assert<Known<Parameters<typeof queryDatabase>[0]>>,
  Assert<Known<ReturnType<typeof normalizeRect>>>,
  Assert<Equal<ReturnType<typeof toLogicalScrollTop>, number>>
]
