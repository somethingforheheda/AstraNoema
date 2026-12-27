import { S, title, viewOwner } from '../public/state.js'
import { pages, trashed } from '../public/model.js'
import { markSectionToggle, renderSidebar } from '../public/navigation.js'
import { closeModal, fail, icon, isModal, L, pref, preferences, stop, toast } from '../public/ui.js'
import { Issue, send, type Page, type Space } from './net'
import { type MovePreviewResponse } from './member-data'
import { action, badge, box as modalBox, clean, flex, labels, quiet, row, sub, watchSession } from './widgets'

export type MoveSpaceCheck = {
  page: Page | undefined
  space: Space | undefined
  canCreate: boolean
  isPublic: boolean
  isEnded: boolean
  isOwner: boolean
  pageRole: number
  isTrashed: boolean
  currentArea: string | undefined
}

export function canMovePageToSpace(input: MoveSpaceCheck): boolean {
  const { page, space } = input
  if (!page || !space) return false
  if (input.isPublic || input.isEnded || !input.canCreate) return false
  if (space.kind !== 'space' || space.role < 4) return false
  if (page.parent || page.db || input.isTrashed) return false
  if (!input.isOwner || input.pageRole < 5) return false
  if (input.currentArea === space.id) return false
  return true
}

export function countSubpages(allPages: readonly Page[], rootId: string): number {
  const byParent = new Map<string, string[]>()
  for (const page of allPages) {
    if (!page.parent || page.db) continue
    const kids = byParent.get(page.parent)
    if (kids) kids.push(page.id)
    else byParent.set(page.parent, [page.id])
  }
  const seen = new Set<string>([rootId])
  // A Set iterator visits newly appended children once, including deep trees.
  for (const parent of seen) {
    for (const child of byParent.get(parent) ?? []) seen.add(child)
  }
  return seen.size - 1
}

let activeDropBox: HTMLElement | null = null
let dragEndBound = false
let moveSerial = 0
let pendingPreview: AbortController | null = null

function clearDropHighlight(target?: HTMLElement | null) {
  const box = target ?? activeDropBox
  if (box) box.classList.remove('drop-over')
  if (!target || box === activeDropBox) activeDropBox = null
}

function setDropHighlight(box: HTMLElement) {
  if (activeDropBox && activeDropBox !== box) {
    activeDropBox.classList.remove('drop-over')
  }
  activeDropBox = box
  box.classList.add('drop-over')
}

function ensureDragEndCleanup() {
  if (dragEndBound || typeof document === 'undefined') return
  dragEndBound = true
  document.addEventListener('dragend', () => clearDropHighlight(), true)
}

function isInsidePageRow(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.side-page') !== null
}

const liveSpace = (id: string) => S.team?.info.spaces.find((item) => item.id === id)
const pageArea = (id: string) => S.team.pageArea?.(id) ?? S.team.info.areas[id]

function canDropLive(page: Page | undefined, space: Space | undefined): boolean {
  if (!page || !space || !S.team || !S.doc) return false
  return canMovePageToSpace({
    page,
    space,
    canCreate: S.team.info.canCreate,
    isPublic: S.team.public,
    isEnded: S.team.ended,
    isOwner: Boolean(S.team.info.owners[page.id]),
    pageRole: S.team.role(page),
    isTrashed: trashed(S.doc, page),
    currentArea: pageArea(page.id),
  })
}

function draggedEligiblePage(space: Space): { page: Page; target: Space } | null {
  if (S.drag?.type !== 'page' || !S.doc || !S.team) return null
  const page = S.doc.pages[S.drag.id]
  const target = liveSpace(space.id)
  if (!page || !target || !canDropLive(page, target)) return null
  return { page, target }
}

function isTopDialog(dialog: HTMLDivElement | null): boolean {
  return (
    dialog !== null &&
    dialog.isConnected &&
    document.querySelector('#dialog > .dim:last-child .modal') === dialog
  )
}

function closeIfTop(dialog: HTMLDivElement | null) {
  if (isTopDialog(dialog)) closeModal()
}

function setDialogBusy(dialog: HTMLDivElement | null, busy: boolean) {
  if (!dialog) return
  for (const part of dialog.querySelectorAll<HTMLElement>('.modal-body, .modal-foot')) {
    part.inert = busy
  }
  if (busy) dialog.setAttribute('aria-busy', 'true')
  else dialog.removeAttribute('aria-busy')
}

async function openMoveToSpacePreview(pageId: string, spaceId: string) {
  pendingPreview?.abort()
  const controller = new AbortController()
  pendingPreview = controller
  const serial = ++moveSerial
  const team = S.team
  const active = watchSession(team)
  const sameView = viewOwner()
  const isCurrent = () => serial === moveSerial && active() && sameView() && !controller.signal.aborted
  // Bind the gesture to the original location and access revision. A preview
  // computed after a concurrent move can be valid for a different source.
  const source = pageArea(pageId), access = team.access
  const unchanged = () => team.access === access && pageArea(pageId) === source &&
    canDropLive(S.doc.pages[pageId], liveSpace(spaceId))
  const changed = () => toast(L('页面位置或权限已变化，请重新拖动。', 'Location or access changed. Drag the page again.'))

  try {
    await clean()
    if (!isCurrent() || isModal()) return
    if (!unchanged()) return changed()

    const preview = await send<MovePreviewResponse>(
      'move-preview',
      { page: pageId, space: spaceId },
      undefined,
      controller.signal,
    )
    if (!isCurrent() || isModal()) return
    if (preview.access !== access || !unchanged()) return changed()

    const page = S.doc.pages[pageId]
    const target = liveSpace(spaceId)
    if (!page || !target) return

    const subpages = countSubpages(pages(S.doc, false), page.id)
    const targetName = target.name
    let dialog: HTMLDivElement | null = null
    const canConfirm = () => {
      if (!isCurrent() || !isTopDialog(dialog)) return false
      if (unchanged()) return true
      closeIfTop(dialog)
      changed()
      return false
    }

    dialog = modalBox(
      L('移动页面前核对权限', 'Review access changes before moving'),
      [
        row(
          flex(
            L(
              '将「' + title(page) + '」移至「' + targetName + '」',
              'Move "' + title(page) + '" to "' + targetName + '"',
            ),
          ),
          subpages > 0
            ? badge(
                L(
                  '含 ' + subpages + ' 个子页',
                  subpages + (subpages === 1 ? ' subpage' : ' subpages'),
                ),
              )
            : null,
        ),
        sub(
          L(
            '下面是当前页面的变化。继承权限的子页会随之更新。',
            'Changes for this page are shown below. Inheriting subpages update accordingly.',
          ),
        ),
        ...preview.changes.map((entry) =>
          row(
            flex(entry.name),
            badge(labels[entry.old] ?? String(entry.old)),
            icon('arrow', 15),
            badge(labels[entry.role] ?? String(entry.role)),
          ),
        ),
        preview.changes.length
          ? null
          : sub(L('其他成员的访问权限保持不变。', 'Access for other members remains unchanged.')),
      ],
      [
        quiet(
          L('取消', 'Cancel'),
          () => closeIfTop(dialog),
        ),
        action(
          L('移动页面', 'Move page'),
          async () => {
            if (!canConfirm()) return
            setDialogBusy(dialog, true)
            try {
              await clean()
              if (!canConfirm()) return
              await send('move-space', { page: pageId, space: spaceId, access: preview.access })
              if (!active()) return
              await team.refresh()
              if (!isCurrent() || !isTopDialog(dialog)) return
              closeIfTop(dialog)
              const sectionKey = 'team-' + spaceId
              if (pref.sections[sectionKey]) {
                markSectionToggle('space', spaceId, true)
                pref.sections[sectionKey] = false
                preferences()
                renderSidebar()
              }
              toast(L('已移至「' + targetName + '」', 'Moved to "' + targetName + '"'))
            } catch (error) {
              if (!isCurrent() || !isTopDialog(dialog)) return
              if (error instanceof Issue && error.status === 409) closeIfTop(dialog)
              throw error
            } finally {
              setDialogBusy(dialog, false)
            }
          },
        ),
      ],
    )
  } catch (error) {
    if (isCurrent() && !isModal()) fail(error)
  } finally {
    if (pendingPreview === controller) pendingPreview = null
  }
}

export function bindTeamSpaceDrop(box: HTMLElement, space: Space): void {
  ensureDragEndCleanup()
  box.addEventListener('dragenter', (e: DragEvent) => {
    if (isInsidePageRow(e.target) || !draggedEligiblePage(space)) {
      clearDropHighlight(box)
      return
    }
    stop(e)
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    setDropHighlight(box)
  })
  box.addEventListener('dragover', (e: DragEvent) => {
    if (isInsidePageRow(e.target) || !draggedEligiblePage(space)) {
      clearDropHighlight(box)
      return
    }
    stop(e)
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    setDropHighlight(box)
  })
  box.addEventListener('dragleave', (e: DragEvent) => {
    const next = e.relatedTarget
    if (next instanceof Node && box.contains(next) && !isInsidePageRow(next)) return
    clearDropHighlight(box)
  })
  box.addEventListener('drop', (e: DragEvent) => {
    clearDropHighlight(box)
    if (isInsidePageRow(e.target)) return
    const match = draggedEligiblePage(space)
    if (!match) return
    stop(e)
    S.drag = null
    void openMoveToSpacePreview(match.page.id, match.target.id)
  })
}
