// Type-only bridge to the public/db-query.js bundle produced by ops/engine-build.ts.
import type * as Engine from '../engine/query.js'
import type {FilterRule, View} from './types.js'
export {
  QuerySession, TableIndex, UNARY_FILTERS, isEmptyValue, stringifyValue,
  extractDayRange, clockPart, formattedDate, numberLabel, localDayKey, shiftDaysKey, invalidateDatabaseIndex,
} from '../engine/query.js'

// Queries return the original objects from doc.pages. Pin callbacks to the
// same document so a caller cannot request richer rows than the input holds.
// Inferred object literals can have known keys but no string index signature.
type Item<T, Base> = T extends Record<string, infer Value extends Base> ? Value : Base
type Row<D extends Engine.WorkspaceDoc> = Item<D['pages'], Engine.DatabaseRecord>
type Schema<D extends Engine.WorkspaceDoc> = Item<D['dbs'], Engine.DatabaseSchema>
type Column<D extends Engine.WorkspaceDoc> = Schema<D>['columns'][number]
type Evaluator<D extends Engine.WorkspaceDoc> = {
  cell: (doc: D, row: Row<D>, column: Column<D>) => unknown
  display: (doc: D, row: Row<D>, column: Column<D>) => string
  trashed?: (doc: D, row: Row<D> | undefined) => boolean
  canViewRecord?: (recordId: string) => boolean
  mayMatchFormulaText?: (db: Schema<D>, colId: string, query: string) => boolean
}
export function queryDatabase<D extends Engine.WorkspaceDoc>(
  doc: D, db: Schema<NoInfer<D>>, view: Engine.DatabaseView | View,
  evaluator: Evaluator<NoInfer<D>>, options?: Engine.QueryOptions,
): Row<D>[]
export function invalidateRecordIndex<D extends Engine.WorkspaceDoc>(
  doc: D, db: Schema<NoInfer<D>> | undefined, recordId: string, columnIds?: readonly string[],
  evaluator?: Evaluator<NoInfer<D>>, exactCols?: boolean,
): void

// Grouping only partitions the supplied rows, including when the column is
// absent and the engine returns the input array as a single unnamed group.
type Bucket<R> = {key: string; rows: R[]}
export function groupRows<D extends Engine.WorkspaceDoc, R extends Row<D>>(
  doc: D, rows: R[], column: Column<NoInfer<D>> | null | undefined,
  evaluator: Evaluator<NoInfer<D>>, showEmpty?: boolean,
): [string, R[]][]
export function groupRowsNested<D extends Engine.WorkspaceDoc, R extends Row<D>>(
  doc: D, rows: R[], primary: Column<NoInfer<D>> | null | undefined,
  secondary: Column<NoInfer<D>> | null | undefined, evaluator: Evaluator<NoInfer<D>>, showEmpty?: boolean,
): (Bucket<R> & {subGroups?: Bucket<R>[]})[]

type Index = Engine.TableIndex & {
  aggregateColumn<D extends Engine.WorkspaceDoc>(
    doc: D, rows: readonly Row<NoInfer<D>>[], column: Column<NoInfer<D>>,
    mode: string, evaluator: Evaluator<NoInfer<D>>,
  ): unknown
}
export function getTableIndex(db: Engine.DatabaseSchema): Index
export function aggregateValues(values: readonly unknown[], mode?: string): unknown

// The editor passes draft rules too. Matching reads only the predicate fields,
// and filtering may rebuild groups with fewer children.
type Predicate = Readonly<Pick<FilterRule, 'col' | 'op' | 'value' | 'valueEnd' | 'color'>>
export function activeFilterNodes<R extends Predicate & {filters?: undefined}>(rules: readonly R[]): R[]
export function activeFilterNodes(rules: readonly Engine.FilterNode[] | undefined): Engine.FilterNode[]
export function activeFilterNodes(rules?: readonly FilterRule[]): FilterRule[]
export function evaluateFilterMatch(
  raw: unknown, column: Engine.DatabaseColumn | undefined,
  rule: Predicate,
  days?: Parameters<typeof Engine.evaluateFilterMatch>[3],
): boolean
