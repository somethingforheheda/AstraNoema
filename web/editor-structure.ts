// Block-tree structural operations, column placement, block/database/chart insertion,
// block context menu, and drag-and-drop column split.
// Standalone leaf helper with explicit typed host callbacks and zero reverse imports.

import type {Block, Column, Database, MediaRef, Page, View} from './types.js'
import type {ChildContent, ColumnPlacementResult, InsertKindOptions, PopoverBox, RectLike} from './editor-commands.js'
import {commandQuery} from './editor-commands.js'
import {S,copyAccess, change, changeSinglePage, title, pageURL, canEditStructure, canArrangeDatabase, viewOwner, afterPageSave, editablePageTarget} from './state.js'
import {newPage, block, blockTrees, normalizeColumnGroups, ancestors, trashed, blockSubtreeEnd, extractTrees, duplicateTrees, newView, createDB, col, layouts, sourceBlock, sameBlockSlot, dayKey, uid, clone, safeURL} from './model.js'
import {$$, div, span, append, icon, input, label, item, line, note, pop, submenu, closeFlyout, pos, modal, modalHead, closeModal, promptText, copyText, toast, L, pref, preferences, stop, prettyTime, dismiss} from './ui.js'
import {clearSlot,inheritSlot,slotOf,MAX_LEVELS,nestedSlots,levelOf,removeLevel} from './page-layout.js'
import {plain, colorList, editorMark, restoreEditorMark} from './rich.js'
import {widgetSettings} from './page-widgets.js'
import {simpleData} from './simple.js'
import {canArrangeBlocks, canDetachColumns, canEditBlockTree, canRemoveBlockTree, requiresOriginal, changeBlockAttributes, isPatchableParagraphType, canPatchParagraph, paragraphNodes, moveParagraphNodes} from './blocks.js'
import {pickBlockMedia, insertMedia} from './media.js'
import {touchMove, markEdge} from './motion.js'

export type BlockTypeTuple = readonly [string, string, string, string, string]
export type ChartKind = 'bar' | 'column' | 'line' | 'donut'
export type CaretTarget = number | 'start' | 'end' | 'all'
export type PopTarget = Element | RectLike | Touch

export interface EditorPage extends Page {
  columnLayout?: boolean
}

export interface BlockMenuSelection {
  text?: string
}

export interface BlockMenuOptions {
  selection?: BlockMenuSelection | null
  format?: ChildContent[]
  close?: (reason?: string) => void
}

export interface PlaceBlocksOptions {
  replace?: boolean
  below?: boolean
  onInserted?: () => void
}

export interface PutBlockOptions extends PlaceBlocksOptions {
  source?: {type: string; html?: string}
  label?: string
  followText?: boolean
  select?: boolean
}

export interface InsertBlockOptions extends InsertKindOptions {
  url?: string
  media?: MediaRef
  label?: string
  followText?: boolean
  select?: boolean
}

export interface ConfigureViewOptions {
  chart?: ChartKind | string
}

export interface EditorStructureHost {
  readonly blockTypes: Readonly<Record<string, BlockTypeTuple>>
  readonly richTypes: readonly string[]
  readonly mediaTypes: readonly string[]
  byId(p: EditorPage, id: string | undefined): Block | undefined
  element(p: EditorPage, b: Block | string | null | undefined): HTMLElement | null
  subtree(p: EditorPage, b: Block): Block[]
  blockEditable(p: EditorPage, b: Block): boolean
  focusBlock(p: EditorPage, b: Block | string | null | undefined, at?: CaretTarget): void
  removeBlock(p: EditorPage, b: Block): void
  duplicateLeaf?(p: EditorPage, b: Block, copy: () => Block | undefined): void
  openSlashMenu(p: EditorPage, b: Block, anchor: HTMLElement): void
  openComments(p: EditorPage, b?: Block | null, quote?: string): unknown
}

export interface EditorStructureController {
  canInsertAt(p: EditorPage, b: Block, source?: {type: string; html?: string}): boolean
  duplicateBlock(p: EditorPage, b: Block): void
  moveBlocks(p: EditorPage, roots: readonly Block[]): void
  moveBlock(p: EditorPage, b: Block): void
  turnIntoPage(p: EditorPage, b: Block): void
  asType(p: EditorPage, b: Block, type: string): void
  turnBlocksType(p: EditorPage, items: readonly Block[], type: string): void
  typeActions(p: EditorPage, b: Block): HTMLElement[]
  convert(p: EditorPage, b: Block, target: PopTarget, close?: (reason?: string) => void): void
  convertBlocks(p: EditorPage, items: readonly Block[], target: PopTarget): void
  blockMenu(p: EditorPage, b: Block, target: PopTarget, options?: BlockMenuOptions): void
  putBlock(p: EditorPage, b: Block, next: Block, opts?: PutBlockOptions): Block | undefined
  newDatabase(p: EditorPage, b: Block, type: string, opts?: InsertBlockOptions): void
  linkDatabase(p: EditorPage, b: Block, opts?: InsertBlockOptions): void
  insertKind(p: EditorPage, b: Block, type: string, opts?: InsertBlockOptions): void
  dragBlock(p: EditorPage, b: Block, el: HTMLElement, grip?: HTMLElement | null): void
}

const isElement = (v: unknown): v is HTMLElement => v instanceof HTMLElement
const isChartKind = (v: unknown): v is ChartKind => v === 'bar' || v === 'column' || v === 'line' || v === 'donut'

export function blockColumnGroup(b: Block | undefined): string | undefined {
  return typeof b?.columns === 'string' && b.columns ? b.columns : undefined
}

export const chartTypeNames: Readonly<Record<ChartKind, readonly [string, string]>> = {
  bar: ['条形图', 'Horizontal bar'],
  column: ['柱状图', 'Vertical bar'],
  line: ['折线图', 'Line chart'],
  donut: ['环形图', 'Donut chart'],
}

// Search and insertion share the same chart aliases.
export const chartTerms: Readonly<Record<ChartKind, readonly string[]>> = {
  bar: ['条形图', '长条图', '横条图', 'tiaoxingtu', 'changtiaotu', 'hengtiaotu', 'barchart', 'horizontalbar'],
  column: ['柱状图', 'zhuzhuangtu', 'zzt', 'columnchart', 'verticalbar'],
  line: ['折线图', '曲线图', 'zhexiantu', 'quxiantu', 'zxt', 'linechart'],
  donut: ['环形图', '饼图', '圆饼图', 'huanxingtu', 'bingtu', 'yuanbingtu', 'hxt', 'donutchart', 'piechart'],
}

export function chartTypeForQuery(q: unknown = ''): ChartKind {
  const raw = String(q || '').normalize('NFKC').toLowerCase().trim()
  const s = commandQuery(raw)
  if(s.length >= 2 && !'chart'.startsWith(s)){
    for(const kind of Object.keys(chartTerms) as ChartKind[]){
      if(chartTerms[kind].some(term => term.startsWith(s)))return kind
    }
  }
  if(s.includes('折线') || s.includes('曲线') || /\bline\b/.test(raw))return 'line'
  if(s.includes('环形') || s.includes('饼') || /\b(donut|pie)\b/.test(raw))return 'donut'
  if(s.includes('条形') || s.includes('横') || /\bbar\b/.test(raw))return 'bar'
  return 'column'
}

export function chartCategoryColumn(): Column {
  return col('select', L('分类', 'Category'), undefined, {
    options: [
      {name: L('分类 A', 'Category A'), color: 'blue'},
      {name: L('分类 B', 'Category B'), color: 'green'},
      {name: L('分类 C', 'Category C'), color: 'orange'},
    ],
  })
}

export function configureView(db: Database, layout: string, name?: string, opts: ConfigureViewOptions = {}): View {
  const layoutName = Object.hasOwn(layouts, layout) ? layouts[layout as keyof typeof layouts] : undefined
  const v: View = newView(layout, name || (layoutName ? L(...layoutName) : layout))
  if(['board', 'chart'].includes(layout)){
    let group = db.columns.find(c => c.type === 'status') || db.columns.find(c => ['select', 'multi', 'check', 'relation'].includes(c.type))
    if(!group){
      const created: Column = layout === 'chart' ? chartCategoryColumn() : col('status', L('状态', 'Status'))
      group = created
      db.columns.push(created)
    }
    v.group = group.id
    if(layout === 'board')v.hidden = [group.id]
  }
  if(layout === 'chart'){
    v.chart = isChartKind(opts?.chart) ? opts.chart : 'column'
    const measure = db.columns.find(c => ['number', 'formula', 'rollup'].includes(c.type))
    if(measure)v.chartValue = measure.id
  }
  if(['calendar', 'timeline'].includes(layout)){
    let date = db.columns.find(c => c.type === 'date')
    if(!date){
      const created: Column = col('date', L('日期', 'Date'))
      date = created
      db.columns.push(created)
    }
    v.date = date.id
  }
  return v
}

export function databaseCommand(type: string): boolean {
  return type === 'database' || Object.hasOwn(layouts, type) && type !== 'table'
}

export function structureCommand(type: string): boolean {
  return databaseCommand(type) || ['linked', 'link', 'page'].includes(type)
}

// Grids occupy contiguous top-level runs. The menu and the edit use the
// same boundary. A null result keeps ordinary paragraph replacement rules.
export function columnPlacement(blocks: readonly Block[], b: Block, index: number = blocks.indexOf(b)): ColumnPlacementResult | null {
  if(index < 0 || blocks[index] !== b)return null
  let at = index + 1
  if(b.columns){
    while(at < blocks.length && blocks[at].columns === b.columns)at++
    return {kind: 'columns', at}
  }
  while(at < blocks.length && !blocks[at].columns && (blocks[at].depth || 0) > 0)at++
  if(b.depth || at > index + 1)return {kind: 'tree', at}
  if(b.type === 'toggle' || b.aiSpec || b.agentId)return {kind: 'block', at}
  return null
}

// A new sibling follows the entire subtree. A bookmark or a database
// can have no HTML at all and still contain data.
export function placeBlocks(blocks: Block[], b: Block, items: Block[], opts: PlaceBlocksOptions = {}): boolean {
  const index = blocks.indexOf(b)
  if(index < 0 || !items.length)return false
  const grid = items.length > 1 && items[0].columns && items.every(node => node.columns === items[0].columns)
  const placement = grid && columnPlacement(blocks, b, index)
  if(placement){
    if(opts.replace)b.html = ''
    for(const node of items)node.depth = 0
    blocks.splice(placement.at, 0, ...items)
    opts.onInserted?.()
    return true
  }
  const depth = b.depth || 0
  const after = blockSubtreeEnd(blocks, index)
  const replace = opts.replace || (!opts.below && b.type === 'text' && after === index + 1 && !plain(b.html))
  for(const node of items){
    node.depth = depth
    if(b.columns && !node.columns){
      inheritSlot(node,b)
    }
  }
  if(replace && items[0].type !== 'page')items[0].id = b.id
  blocks.splice(replace ? index : after, replace ? 1 : 0, ...items)
  opts.onInserted?.()
  return true
}

export function createEditorStructure(host: EditorStructureHost): EditorStructureController {
  // Link and bookmark pickers can finish after their original block changed.
  function canInsertAt(p: EditorPage, b: Block, source?: {type: string; html?: string}): boolean {
    return host.blockEditable(p, b) && (!source || b.type === source.type && b.html === source.html)
  }

  function duplicateBlock(p: EditorPage, b: Block): void {
    const doc = S.doc
    if(!doc || !host.blockEditable(p, b) || !canEditBlockTree(p, [b]))return
    const tree = host.subtree(p, b)
    const start = p.blocks.indexOf(tree[0]), last = start + tree.length - 1
    // A copied page or source table can create more than one document.
    const createsExternal = tree.some(x => x.type === 'page' || x.type === 'database')
    let copy: Block | undefined
    const added: Block[] = []
    const duplicate = () => {
      const copies = duplicateTrees(doc, p, tree, L(' 副本', ' copy'), copyAccess())
      added.push(...copies)
      copy = copies[0]
      return copy
    }
    if(tree.length === 1 && host.duplicateLeaf){
      host.duplicateLeaf(p, b, duplicate)
    }else{
      const contiguous = start >= 0 && tree.every((x, i) => x === p.blocks[start + i])
      const paint = !createsExternal && contiguous && !tree.some(x => x.columns) && tree.every(canPatchParagraph)
        ? paragraphNodes(p, last + 1, 0, added)
        : undefined
      if(createsExternal)change(title(p), duplicate, true, p)
      else changeRows(p, paint, duplicate)
    }
    if(copy)host.focusBlock(p, copy)
  }

  // Team database hosts are immutable. Subpage placement can also change
  // inherited access, so the whole subtree must be eligible before moving it.
  function canRelocate(p: EditorPage, blocks: readonly Block[]): boolean {
    const {doc,team} = S
    if(!doc || doc.pages[p.id] !== p || trashed(doc,p) || !canDetachColumns(p,blocks))return false
    for(const node of blocks){
      if(node.type === 'database' && !node.linked && node.db){
        if(team){
          toast(L('内嵌数据库需保留在原页面。可在目标页面添加关联视图。', 'Keep the inline database here and add a linked view on the destination page.'))
          return false
        }
        if(doc.dbs[node.db]?.page !== p.id)return false
      }
      if(node.type !== 'page' || !node.page)continue
      const child = doc.pages[node.page]
      if(!child || child.parent !== p.id || child.locked || child.trash || team && (team.role(child) < 5 || !team.canEdit(child))){
        toast(L('请确认子页面仍在此处、未锁定，且你有完全访问权限。', 'Check that the subpage still belongs here, is unlocked and you have full access.'))
        return false
      }
    }
    return true
  }

  function moveBlocks(p: EditorPage, roots: readonly Block[]): void {
    const list = roots.filter(b => host.blockEditable(p, b))
    if(!list.length || list.length !== roots.length || !canEditBlockTree(p, list))return
    const run: Block[] = blockTrees(p.blocks, list)
    if(requiresOriginal(run) || !canRelocate(p, run))return
    const ownsView = viewOwner()
    const canMoveTo = (dest: EditorPage | null | undefined, batch: readonly Block[]): boolean => {
      const doc = S.doc
      return Boolean(
        dest && doc && doc.pages[dest.id] === dest && !dest.locked && !dest.database && !trashed(doc,dest) && dest.id !== p.id &&
        (!S.team || S.team.canEdit(dest)) && (canEditStructure(dest) || !batch.some(x => structureCommand(x.type))) && !ancestors(doc, dest.id).some((x: Page) =>
          batch.some(y => y.type === 'page' && y.page === x.id || y.type === 'database' && !y.linked && y.db === x.db)),
      )
    }
    S.pickPage?.(L('移动到', 'Move to'), (dest: EditorPage) => {
      if(!ownsView())return
      const liveRun: Block[] = blockTrees(p.blocks, list)
      if(!list.every(b => host.blockEditable(p, b)) || !canEditBlockTree(p, list) ||
          liveRun.length !== run.length || run.some((node,index) => node !== liveRun[index]) || !canMoveTo(dest, liveRun)){
        toast(L('区块或目标页面已变化，请重新选择。','The blocks or destination changed. Select them again.'))
        return
      }
      if(requiresOriginal(liveRun) || !canRelocate(p, liveRun))return
      S.releaseBlocks?.()
      change(title(dest), () => {
        const doc = S.doc
        if(!doc)return
        extractTrees(p, liveRun, dest)
        for(const x of liveRun){
          if(x.type === 'page' && x.page && doc.pages[x.page]?.parent === p.id)doc.pages[x.page].parent = dest.id
          if(x.type === 'database' && !x.linked && x.db){
            const db = doc.dbs[x.db]
            if(db?.page === p.id){
              for(const id of [...db.order, ...db.templates])if(doc.pages[id]?.parent === db.page)doc.pages[id].parent = dest.id
              db.page = dest.id
            }
          }
        }
        for(const b of liveRun)dest.blocks.push(b)
        p.updated = Date.now()
      }, true, dest)
      const moved = new Set(liveRun.map(node => node.id))
      afterPageSave(dest.id, page => page.blocks.filter(node => moved.has(node.id)).length === moved.size, page =>
        toast(L('已移动到「', 'Moved to “') + title(page) + L('」', '”'), L('打开', 'Open'), () => S.navigate(page)))
    }, (dest: EditorPage) => canMoveTo(dest, run))
  }

  function moveBlock(p: EditorPage, b: Block): void {
    moveBlocks(p, [b])
  }

  function turnIntoPage(p: EditorPage, b: Block): void {
    if(!host.blockEditable(p, b) || !host.richTypes.includes(b.type) || !canEditStructure(p))return
    if(S.team && !S.team.canNew(p))return
    const run = host.subtree(p, b)
    if(!canEditBlockTree(p, [b]) || requiresOriginal(run) || !canRelocate(p, run))return
    const baseDepth = b.depth || 0
    const child: EditorPage = newPage(plain(b.html).trim(), p.id)
    if(pref.defaultFull)child.full = true
    if(pref.defaultSmall)child.small = true
    const nested = run.slice(1)
    change(L('转换为子页面', 'Turn into page'), () => {
      const doc = S.doc
      if(!doc)return
      doc.pages[child.id] = child
      if(nested.length){
        child.blocks = nested.map((x: Block): Block => {
          const copy: Block = {...x, depth: Math.max(0, (x.depth || 0) - baseDepth - 1)}
          clearSlot(copy)
          if(copy.type === 'page' && copy.page && doc.pages[copy.page]?.parent === p.id)doc.pages[copy.page].parent = child.id
          if(copy.type === 'database' && !copy.linked && copy.db && doc.dbs[copy.db]?.page === p.id){
            const db = doc.dbs[copy.db]
            for(const id of [...db.order, ...db.templates])if(doc.pages[id]?.parent === db.page)doc.pages[id].parent = child.id
            db.page = child.id
          }
          return copy
        })
      }
      const linkBlock: Block = block('page', '', {page: child.id, depth: baseDepth, ...slotOf(b)})
      p.blocks.splice(p.blocks.indexOf(b), run.length, linkBlock)
      if(!pref.open.includes(p.id)){pref.open.push(p.id); preferences()}
    }, true, p)
    afterPageSave(child.id, page => page.parent === p.id, page =>
      toast(L('已转换为子页面', 'Turned into page'), L('打开', 'Open'), () => S.navigate(page, {focus: true})))
  }

  function changeRows(p: EditorPage, paint: (() => boolean) | undefined, apply: () => void) {
    if(!paint)return change(title(p), apply, true, p, '', 'page')
    let applied = false
    const mutate = () => { apply(); applied = true }
    if(p.db || p.notionLayout)changeSinglePage(p, mutate)
    else change(title(p), mutate, false, p, '', 'page')
    if(applied && S.doc?.pages[p.id] === p){
      S.releaseBlocks?.()
      if(!paint())S.render()
    }
  }

  function asType(p: EditorPage, b: Block, type: string): void {
    if(!host.richTypes.includes(type) || b.type === type || !host.blockEditable(p, b))return
    turnBlocksType(p, [b], type)
    host.focusBlock(p, b)
  }

  function turnBlocksType(p: EditorPage, items: readonly Block[], type: string): void {
    if(!host.richTypes.includes(type))return
    const targets = items.filter(b => host.blockEditable(p, b) && host.richTypes.includes(b.type) && b.type !== type)
    if(!targets.length)return
    const start = p.blocks.indexOf(targets[0])
    const contiguous = start >= 0 && targets.every((b, i) => p.blocks[start + i] === b)
    const paint = contiguous && isPatchableParagraphType(type) ? paragraphNodes(p, start, targets.length, targets) : undefined
    changeRows(p, paint, () => {
      for(const b of targets){
        b.type = type
        delete b.closed
        if(type === 'todo')b.checked = false
        else delete b.checked
        if(type === 'callout')b.emoji = b.emoji || '💡'
      }
    })
  }

  // Popovers outlive a peer's page reorder. Resolve the intended tree again
  // before acting, and reject stale selections, changed descendants or roles.
  function bindBlockAction(p: EditorPage, b: Block) {
    const ownsView = viewOwner()
    const snapshot = JSON.stringify(host.subtree(p, b))
    return (apply: (page: EditorPage, block: Block) => void) => {
      const doc = S.doc, live = doc?.pages[p.id], target = live && host.byId(live, b.id)
      if(!ownsView() || !doc || !live || !target || trashed(doc, live) ||
          !host.blockEditable(live, target) || !host.element(live, target)?.isConnected ||
          JSON.stringify(host.subtree(live, target)) !== snapshot) {
        toast(L('区块或权限已变化，请重新选择。', 'The block or its permissions changed. Select it again.'))
        return false
      }
      apply(live, target)
      return true
    }
  }

  function typeActions(p: EditorPage, b: Block, act = bindBlockAction(p,b)): HTMLElement[] {
    return [
      ...host.richTypes.map(type => {
        const [ic, zh, en] = host.blockTypes[type]
        return item(ic, L(zh, en), () => act((page, block) => asType(page, block, type)), b.type === type ? icon('check', 16) : null)
      }),
      ...(canEditStructure(p) ? [line(), item('addPage', L('子页面', 'Page'), () => act(turnIntoPage), '⌘ ⌥ 9')] : []),
    ]
  }

  function convert(p: EditorPage, b: Block, target: PopTarget, close?: (reason?: string) => void): void {
    pop(target, [label(L('转换为', 'Turn into')), typeActions(p, b)], {width: 228, close})
  }

  function convertBlocks(p: EditorPage, items: readonly Block[], target: PopTarget): void {
    const rich = items.filter(b => host.richTypes.includes(b.type))
    if(!rich.length)return
    const uniform = rich.every(b => b.type === rich[0].type) ? rich[0].type : ''
    pop(target, [label(L('批量转换为', 'Turn into')), ...host.richTypes.map(type => {
      const [ic, zh, en] = host.blockTypes[type]
      return item(ic, L(zh, en), () => turnBlocksType(p, items, type), uniform === type ? icon('check', 16) : null)
    })], {width: 218, above: true, sheet: true})
  }

  function blockMenu(p: EditorPage, b: Block, target: PopTarget, options: BlockMenuOptions = {}): void {
    const editable = host.blockEditable(p, b)
    const editTree = editable && canEditBlockTree(p, [b])
    const act = bindBlockAction(p,b)
    const text = plain(b.html || '') || (b.cells || []).flat().map(plain).join(' ')
    const quoted = options.selection
    const mark = editable && host.richTypes.includes(b.type) && editorMark(host.element(p,b)?.querySelector('.rich') || null)
    const team = S.team?.blockItems(p, b, quoted)
    const kind = host.blockTypes[b.type]
    const presentation: HTMLElement[] = editable && host.richTypes.includes(b.type) ? [
      submenu('refresh', L('转换为', 'Turn into'), () => typeActions(p, b, act)),
      submenu('palette', L('区块颜色', 'Block color'), () => colorList((c: string, bg: boolean) => act((page,block) => {
        const applied = changeBlockAttributes(page, [block], {color: c, bg: !!c && bg})
        if(applied && mark && mark.bid === b.id && p === page && b === block &&
           (document.activeElement === target || document.activeElement === document.body))
          restoreEditorMark(mark)
      }), {fg: b.bg ? '' : b.color || '', bg: b.bg ? b.color || '' : ''}), {mobileSheet: true}),
    ] : []
    if(editTree && b.columns && !b.depth && nestedSlots(b).length < MAX_LEVELS-1){
      presentation.push(submenu('panel',L('嵌套分栏','Nest columns'),()=>[2,3,4,5,6].map(count=>
        item('panel',L(count+' 栏',count+' columns'),()=>act((page,block)=>nestColumns(page,block,count)))),{mobileSheet:true}))
    }
    const docWidth = editable ? (host.element(p, b)?.closest('.doc')?.clientWidth ?? 0) : 0
    const compact = matchMedia('(max-width:680px), (hover:none), (pointer:coarse)').matches || docWidth > 0 && docWidth <= 600
    const editingActions: HTMLElement[] = []
    if(editable && compact){
      editingActions.push(item('plus', L('添加内容块', 'Add a block'), () => {
        const grip = host.element(p, b)?.querySelector<HTMLElement>(':scope > .block-handle > .grip')
        if(grip?.isConnected && host.blockEditable(p, b))host.openSlashMenu(p, b, grip)
      }))
    }
    editingActions.push(item('link', L('复制区块链接', 'Copy block link'), () => copyText(pageURL(p, {block: b.id}))))
    if(editTree){
      editingActions.push(
        item('duplicate', L('创建副本', 'Duplicate'), () => act(duplicateBlock)),
        item('corner', L('移动到', 'Move to'), () => act(moveBlock)),
      )
    }
    if(editable && canRemoveBlockTree(p,[b]))
      editingActions.push(item('trash', L('删除区块', 'Delete block'), () => act(host.removeBlock), null, 'danger'))
    const collaboration: HTMLElement[] = team?.collaboration ? team.collaboration.filter(isElement) : [item('comment', L('添加评论', 'Comment'), () => host.openComments(p, b, quoted?.text))]
    const ai: HTMLElement[] = (team?.ai ?? []).filter(isElement)
    const extra: HTMLElement[] = [
      ...(options.format ?? []),
      !p.database ? item('checkSquare', L('选择内容块', 'Select block'), () => S.selectBlocks?.(p, b)) : null,
      S.store?.private ? item('id', L('复制内容块 ID', 'Copy block ID'), () => copyText(b.id)) : null,
      editable && b.columns ? item('text', L('取消分栏', 'Remove columns'), () => act((p,b) => {
        const depth=nestedSlots(b).length
        const group=levelOf(b,depth)?.id
        if(!group || !host.blockEditable(p,b))return
        const targets=p.blocks.filter(x=>x.columns===b.columns&&levelOf(x,depth)?.id===group)
        if(!canArrangeBlocks(p,targets))return toast(L('请保留受保护区块所在的分栏','Keep the columns containing protected blocks.'))
        change(title(p), () => {for(const x of targets)removeLevel(x,depth)},true,p,'','page')
      })) : null,
    ].filter(isElement)
    const groups: HTMLElement[][] = [presentation, editingActions, collaboration, ai].filter(items => items.length > 0)
    const actions: HTMLElement[] = [...groups.flat(), ...extra]
    const body: HTMLElement = div('block-menu-actions')
    const searchBox: HTMLInputElement = input('', L('搜索区块操作…', 'Search block actions…'), draw, {autocomplete: 'off'})
    const meta: HTMLElement = div('block-menu-meta')
    const activity: HTMLElement = span('block-menu-date')
    const locale = L('zh-CN', 'en-US')
    const chars = [...text.replace(/\s/g, '')].length
    const words = Intl.Segmenter ? [...new Intl.Segmenter(locale, {granularity: 'word'}).segment(text)].filter(x => x.isWordLike).length :
      text.trim().split(/\s+/).filter(Boolean).length
    if(chars)meta.append(span('', L(words + ' 个词 · ' + chars + ' 个字符', words + ' words · ' + chars + ' characters')))
    if(S.team?.blockLastEdit && S.team.role(p) === 5 && !S.team.public){
      const edit: HTMLElement = div('block-menu-edit', span('', L('区块上次编辑', 'Block last edited')), activity)
      edit.hidden = true
      meta.prepend(edit)
      void S.team.blockLastEdit(p, b).then(info => {
        if(!info || !activity.closest('#pop'))return
        activity.textContent = [info.name, prettyTime(info.stamp, true)].filter(Boolean).join(' · ')
        edit.hidden = false
        menu?.reposition?.()
      })
    }
    let menu: PopoverBox | undefined
    function draw(): void {
      closeFlyout(false, true)
      body.replaceChildren()
      actions.forEach(node => node.classList.remove('current'))
      const q = searchBox.value.trim().toLocaleLowerCase(locale)
      if(q){
        const matches = actions.filter(node => (node.textContent || '').toLocaleLowerCase(locale).includes(q))
        append(body, matches.length ? matches : note(L('没有找到操作', 'No matching actions')))
        matches[0]?.classList.add('current')
      }else{
        groups.forEach((items, i) => append(body, i ? line() : null, items))
        if(extra.length)append(body, line(), submenu('more', L('更多区块选项', 'More block options'), () => extra))
      }
      menu?.reposition?.()
    }
    draw()
    menu = pop(target, [
      div('block-menu-head', kind ? icon(kind[0], 15) : icon('paragraph', 15), span('', kind ? L(kind[1], kind[2]) : L('区块操作', 'Block actions'))),
      div('page-menu-search', icon('search', 15), searchBox),
      body,
      meta,
    ], {width: 278, align: 'right', sheet: true, cls: 'block-menu', focus: innerWidth > 680 ? searchBox : null, close: options.close})
    menu?.setAttribute('aria-label', L('区块操作', 'Block actions'))
  }

  function putBlock(p: EditorPage, b: Block, next: Block, opts: PutBlockOptions = {}): Block | undefined {
    if(structureCommand(next.type) && !canEditStructure(p))return
    if(!canInsertAt(p, b, opts.source)){
      toast(L('请重新选择插入位置', 'Choose an insertion point again'))
      return
    }
    const tail: Block | null = opts.followText ? block() : null
    const index = p.blocks.indexOf(b)
    const after = index >= 0 ? blockSubtreeEnd(p.blocks, index) : -1
    const replace = index >= 0 && Boolean(opts.replace || (!opts.below && b.type === 'text' && after === index + 1 && !plain(b.html)))
    const at = replace ? index : after
    const remove = replace ? 1 : 0
    const extra: Block | null = !tail && !host.richTypes.includes(next.type) && index >= 0 && at + remove === p.blocks.length ? block() : null
    const inserted = tail ? [next, tail] : extra ? [next, extra] : [next]
    const paint = index >= 0 && !b.columns && !next.columns && !opts.label
      ? paragraphNodes(p, at, remove, inserted)
      : undefined
    let applied = false
    const mutate = () => {
      if(!placeBlocks(p.blocks, b, tail ? [next, tail] : [next], opts))return
      if(!host.richTypes.includes(next.type) && p.blocks.at(-1) === next)p.blocks.push(extra || block())
      applied = true
    }
    if(paint){
      changeSinglePage(p, mutate)
      if(applied && S.doc?.pages[p.id] === p){
        S.releaseBlocks?.()
        if(!paint())S.render()
      }
    }else{
      change(opts.label || title(p), mutate, true, p, '', 'page')
    }
    host.focusBlock(p, tail || next, opts.select ? 'all' : 'end')
    return next
  }

  function newDatabase(p: EditorPage, b: Block, type: string, opts: InsertBlockOptions = {}): void {
    const layout = type === 'database' ? 'table' : type
    let next: Block | undefined
    change(title(p), () => {
      const doc = S.doc
      if(!doc)return
      const columns: Column[] = layout === 'chart'
        ? [col('title', L('名称', 'Name')), chartCategoryColumn(), col('number', L('数值', 'Value'))]
        : [col('title', L('名称', 'Name')), col('multi', L('标签', 'Tags'))]
      if(layout === 'board')columns.splice(1, 0, col('status', L('状态', 'Status')))
      next = createDB(doc, p, '', columns)
      const db = next?.db ? doc.dbs[next.db] : undefined
      if(next && db){
        if(layout === 'chart'){
          const kind: ChartKind = isChartKind(opts.chart) ? opts.chart : 'column'
          next.views = [configureView(db, 'chart', L(...chartTypeNames[kind]), {chart: kind}), newView('table', L('数据表', 'Table'))]
        }else{
          next.views = [configureView(db, layout)]
        }
        placeBlocks(p.blocks, b, [next], opts)
        if(p.blocks.at(-1) === next)p.blocks.push(block())
      }
    }, true, p)
    if(next)host.focusBlock(p, next)
  }

  function linkDatabase(p: EditorPage, b: Block, opts: InsertBlockOptions = {}): void {
    const doc = S.doc
    if(!doc || !canEditStructure(p) || !canInsertAt(p,b,opts.source))return
    const ownsView = viewOwner()
    const available = (db: Database) => {
      const current = S.doc, source = current?.pages[db.page]
      return !!current && !!source && !db.trash && !trashed(current,source) && canArrangeDatabase(db.id,source)
    }
    const dbs = Object.values(doc.dbs).filter(available)
    modal([
      modalHead(L('选择数据源', 'Select a data source')),
      div('modal-body', dbs.length ? dbs.map(db => item('table', db.title || title(doc.pages[db.page]), () => {
        if(!ownsView())return
        const liveDoc = S.doc, current = liveDoc?.dbs[db.id]
        if(!liveDoc || !current || !available(current) || !canEditStructure(p) || !canInsertAt(p,b,opts.source)){
          toast(L('插入位置或数据源权限已变化，请重新选择', 'The insertion point or source access changed. Choose again.'))
          return
        }
        closeModal()
        const view: View = clone(sourceBlock(liveDoc,current)?.views?.[0] || newView())
        view.id = uid()
        putBlock(p, b, block('database', '', {db: current.id, linked: true, views: [view]}), opts)
      }, title(doc.pages[db.page]))) : note(L('暂无可关联的数据源，请先新建数据库或取得编辑权限。', 'No available sources. Create a database or request edit access.'))),
    ], {width: 470})
  }

  function nestColumns(p:EditorPage,b:Block,count:number):void{
    if(!host.blockEditable(p,b)||!b.columns||b.depth||nestedSlots(b).length>=MAX_LEVELS-1||!canEditBlockTree(p,[b]))return
    const run=host.subtree(p,b)
    const path=nestedSlots(b),id=uid(),widths=Array<number>(count).fill(1)
    const created=Array.from({length:count-1},(_,i)=>
      block('text','',{...slotOf(b),columnPath:[...path,{id,side:i+1,widths}]}))
    change(title(p),()=>{
      for(const row of run)row.columnPath=[...path,{id,side:0,widths}]
      p.blocks.splice(p.blocks.indexOf(b)+run.length,0,...created)
    },true,p,'','page')
    host.focusBlock(p,created[0])
  }

  function insertKind(p: EditorPage, b: Block, type: string, opts: InsertBlockOptions = {}): void {
    dismiss()
    if(!host.blockEditable(p, b) || structureCommand(type) && !canEditStructure(p))return
    if(databaseCommand(type)){newDatabase(p, b, type, opts); return}
    if(type === 'linked'){linkDatabase(p, b, opts); return}
    if(type === 'link'){
      S.pickPage?.(L('链接到页面', 'Link to page'), (target: EditorPage) => putBlock(p, b, block('link', '', {page: target.id}), opts), (dest: EditorPage) => dest.id !== p.id)
      return
    }
    if(type === 'page'){
      if(S.team && !S.team.canNew(p))return
      const child: EditorPage = newPage('', p.id)
      if(pref.defaultFull)child.full = true
      if(pref.defaultSmall)child.small = true
      change(title(p), () => {
        const doc = S.doc
        if(!doc)return
        doc.pages[child.id] = child
        placeBlocks(p.blocks, b, [block('page', '', {page: child.id})], opts)
        if(!pref.open.includes(p.id)){pref.open.push(p.id); preferences()}
      }, false, p)
      S.navigate(child, {focus: true})
      return
    }
    if(/^columns[3-6]?$/.test(type)){
      const count = Number(type.slice(7)) || 2
      const group = uid()
      const created: Block[] = Array.from({length: count}, (_, side) => block('text', '', {columns: group, side}))
      change(title(p), () => {
        placeBlocks(p.blocks, b, created, opts)
      }, true, p, '', 'page')
      host.focusBlock(p, created[0])
      return
    }
    if(type==='clock'||type==='month'||type==='embed'){
      const kind=type==='month'?'calendar':type
      if(kind==='embed'){
        const current=editablePageTarget(p)
        const source=opts.source||{type:b.type,html:b.html}
        widgetSettings({kind},options=>{
          const page=current(),target=page&&host.byId(page,b.id)
          if(!page||!target||!canInsertAt(page,target,source)){
            toast(L('插入位置或权限已变化，未保存。输入内容仍在此处。','The insertion point or access changed. Your draft is still here.'))
            return false
          }
          const node=putBlock(page,target,block('widget','',options),opts)
          return !!node&&page.blocks.includes(node)
        })
      }else putBlock(p,b,block('widget','',{kind,tone:'cream'}),opts)
      return
    }
    if(type === 'bookmark' && !opts.url){
      promptText(L('添加网页书签', 'Add web bookmark'), '', (value: string) => {
        const url = safeURL(value)
        if(url)putBlock(p, b, block('bookmark', '', {url, name: new URL(url).hostname}), opts)
      }, 'https://')
      return
    }
    const next: Block = type === 'date'
      ? block('text', dayKey())
      : block(type, '', type === 'table' ? simpleData() : type === 'callout' ? {emoji: '💡'} : type === 'bookmark' && opts.url ? {url: opts.url, name: new URL(opts.url).hostname} : opts.media ? {media: opts.media} : {})
    putBlock(p, b, next, {...opts, followText: type === 'divider' || type === 'toc'})
    if(host.mediaTypes.includes(type) && !opts.media){
      queueMicrotask(() => {
        const el = host.element(p, next)
        if(!el)return
        pickBlockMedia(el, p, next)
      })
    }
  }

  function dragBlock(p: EditorPage, b: Block, el: HTMLElement, grip?: HTMLElement | null): void {
    if(grip){
      grip.draggable = true
      const begin = () => {
        dismiss()
        return S.drag = {type: 'block', page: p.id, id: b.id, source: el, owner: b}
      }
      const clearSource = () => {if(S.drag?.source === el)S.drag = null}
      touchMove(grip, el, 'block', begin, clearSource, '.block[data-bid]', (t: Touch) => blockMenu(p, b, t))
      grip.ondragstart = (e: DragEvent) => {
        e.stopPropagation()
        const drag = begin()
        const controller = new AbortController(), {signal} = controller
        const blocksRoot = el.closest('.blocks')
        const finish = () => {
          controller.abort()
          el.classList.remove('drag-source')
          blocksRoot?.classList.remove('bl-dragging')
          if(S.drag && S.drag !== drag)return
          clearSource()
          $$('.drop-before,.drop-after,.drop-left,.drop-right').forEach(mark => markEdge(mark))
        }
        grip.addEventListener('dragend', finish, {signal})
        window.addEventListener('blur', finish, {signal})
        window.addEventListener('bl:end', finish, {signal})
        window.addEventListener('keydown', ev => {if(ev.key === 'Escape')finish()}, {capture: true, signal})
        document.addEventListener('visibilitychange', () => {if(document.hidden)finish()}, {signal})
        if(e.dataTransfer){
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', plain(b.html) || b.type)
          e.dataTransfer.setDragImage(el, 12, 10)
        }
        requestAnimationFrame(() => {
          if(S.drag === drag && el.isConnected){
            el.classList.add('drag-source')
            blocksRoot?.classList.add('bl-dragging')
          }
        })
      }
    }
    if(p.database)return
    const clear = () => markEdge(el)
    const edge = (e: DragEvent, file: boolean) => {
      const r = pos(el)
      // Touch drops are vertical. Native drags can also create a column.
      if(!file && e.dataTransfer && !b.columns && !b.depth && b.type !== 'database'){
        if(e.clientX < r.left + 26)return 'left'
        if(e.clientX > r.right - 30)return 'right'
      }
      return e.clientY < r.top + r.height / 2 ? 'before' : 'after'
    }
    el.ondragover = (e: DragEvent) => {
      const dt = e.dataTransfer
      if(!dt)return
      const file = dt.types.includes('Files')
      if(!file && (S.drag?.type !== 'block' || S.drag.page !== p.id || S.drag.id === b.id))return
      stop(e)
      markEdge(el, edge(e, file))
      dt.dropEffect = file ? 'copy' : 'move'
    }
    el.ondragleave = (e: DragEvent) => {if(!(e.relatedTarget instanceof Node) || !el.contains(e.relatedTarget))clear()}
    el.ondrop = (e: DragEvent) => {
      const destination = edge(e, !!e.dataTransfer?.files.length)
      const before = destination === 'before'
      const side = destination === 'left' || destination === 'right' ? destination : ''
      clear()
      if(e.dataTransfer?.files.length){
        stop(e)
        insertMedia(p, p.blocks.indexOf(b), [...e.dataTransfer.files], {before})
        return
      }
      if(S.drag?.type !== 'block' || p.id !== S.drag.page)return
      stop(e)
      const drag = S.drag, source = host.byId(p, drag.id)
      S.drag = null
      if(!el.isConnected || !drag.source?.isConnected || drag.source.closest('[data-doc]') !== el.closest('[data-doc]') ||
         !source || source !== drag.owner || !host.blockEditable(p, b) || !host.blockEditable(p, source))return
      const items = host.subtree(p, source)
      if(items.includes(b))return
      if(!canArrangeBlocks(p,items) || (side && !canEditBlockTree(p,[b])) ||
         ((side || !sameBlockSlot(source,b)) && !canDetachColumns(p,items))){
        toast(L('此操作会改变受保护的区块，已保留原位置', 'This would change protected blocks. Kept the original position.'))
        return
      }
      const shift = (b.depth || 0) - (source.depth || 0)
      if(items.some(x => (x.depth || 0) + shift > 8)){
        toast(L('此处缩进过深，已保留原位置', 'Too deeply nested. Blocks left in place.'))
        return
      }
      const sourceIdx = p.blocks.indexOf(source)
      const destRun = host.subtree(p, b)
      const destIdx = p.blocks.indexOf(b)
      const afterDest = before ? b : p.blocks[destIdx + destRun.length]
      const canLocal = !side && !blockColumnGroup(b) && !items.some(blockColumnGroup) &&
        b.type !== 'toggle' && !items.some(x => x.type === 'toggle')
      const paint = canLocal ? moveParagraphNodes(p, sourceIdx, items, afterDest) : undefined
      changeRows(p, paint, () => {
        const ratios = new Map<string, number>()
        for(const x of p.blocks){
          const colGroup = blockColumnGroup(x)
          if(colGroup && typeof x.columnRatio === 'number' && Number.isFinite(x.columnRatio) && !ratios.has(colGroup))ratios.set(colGroup, x.columnRatio)
        }
        p.blocks.splice(p.blocks.indexOf(source), items.length)
        const targetRun = host.subtree(p, b)
        const group = side ? uid() : blockColumnGroup(b)
        if(side){
          for(const t of targetRun){t.columns = group; t.side = side === 'left' ? 1 : 0}
        }
        for(const x of items){
          x.depth = (x.depth || 0) + shift
          clearSlot(x)
          if(side){x.columns = group; x.side = 1 - (b.side ?? 0)}
          else if(group)inheritSlot(x,b)
        }
        const targetIdx = p.blocks.indexOf(b)
        const insertAt = side
          ? (side === 'right' ? targetIdx + targetRun.length : targetIdx)
          : (before ? targetIdx : targetIdx + targetRun.length)
        p.blocks = p.blocks.slice(0, insertAt).concat(items, p.blocks.slice(insertAt))
        normalizeColumnGroups(p.blocks, ratios)
      })
    }
  }

  return {
    canInsertAt,
    duplicateBlock,
    moveBlocks,
    moveBlock,
    turnIntoPage,
    asType,
    turnBlocksType,
    typeActions,
    convert,
    convertBlocks,
    blockMenu,
    putBlock,
    newDatabase,
    linkDatabase,
    insertKind,
    dragBlock,
  }
}
