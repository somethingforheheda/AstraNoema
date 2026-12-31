import { S, exportAll, page, editing, canManagePage, showHistory } from '../public/state.js'
import { workspaceName } from '../public/model.js'
import { animateUI, motionPreference } from '../public/motion.js'
import { skinPicker } from '../public/skin.js'
import {
  type Child,
  L,
  append,
  btn,
  closeModal,
  confirmAction,
  copyText,
  dismiss,
  div,
  fail,
  field,
  h,
  ib,
  icon,
  input,
  isModal,
  item,
  label,
  line,
  modal,
  pageIcon,
  pop,
  pos,
  pref,
  preferences,
  prettyTime,
  span,
  toast,
  toggle,
} from '../public/ui.js'
import { config, send, workspaceBase, type WorkspaceSummary } from './net'
import {
  action,
  avatar,
  badge,
  box,
  button,
  chooser,
  clean,
  dialogRead,
  flex,
  kinds,
  labels,
  quiet,
  row,
  stack,
  sub,
  watchSession,
  type TabPanel,
  type TabRefresh,
} from './widgets'
import { invite, memberPanel, share } from './members'
import { aiSettingsPanel, loadAiState } from './ai-config'
import { customizeSidebar, sidebarOverview } from './sidebar'
import { inbox, refresh as refreshSocial } from './social'
import { workspaceGlyph } from './features'
import './settings.css'

export type SettingsTab =
  | '账号'
  | '偏好'
  | '存储与缓存'
  | '通知'
  | '设备'
  | '通用'
  | '成员'
  | '团队与群组'
  | '侧边栏'
  | '导入'
  | 'AI 与模型'
  | 'MCP'
  | '公共页面'
  | '站点管理'
  | '活动'

export type SettingsOptions = {
  aiTab?: string
  pendingName?: string
}

type NavEntry = {
  id: SettingsTab
  group: '账号' | '工作空间' | '功能' | '管理员'
  title: string
  titleEn?: string
  subtitle: string
  subtitleEn: string
  glyph?: string
  isProfile?: boolean
  keywords: string
  visible?: () => boolean
}

let lastSettingsTab: SettingsTab = '偏好'

function groupTitle(group: NavEntry['group']) {
  if (group === '账号') return L('账号', 'Account')
  if (group === '工作空间') return L('工作空间', 'Workspace')
  if (group === '功能') return L('功能', 'Features')
  return L('管理员', 'Admin')
}

function aiSubTabLabel(name: string) {
  if (name === '模型服务') return L('模型服务', 'Models')
  if (name === 'AI 群聊') return L('AI 群聊', 'AI group chat')
  if (name === '技能') return L('技能', 'Skills')
  if (name === '个人指令') return L('个人指令', 'Instructions')
  if (name === '代理与任务') return L('代理与任务', 'Agents & tasks')
  return name
}

function setSection(heading: string, ...children: Child[]) {
  return div('bl-set-section', div('bl-set-section-title', heading), ...children)
}

function setRow(heading: string, desc: string, control: Child) {
  return div(
    'bl-set-row',
    div('bl-set-row-copy', div('bl-set-row-title', heading), desc ? div('bl-set-row-desc', desc) : null),
    div('bl-set-row-control', control),
  )
}

function normalizeTab(raw?: string): { tab: SettingsTab; aiTab?: string } {
  if (!raw) return { tab: lastSettingsTab }
  if (['模型服务', '技能', '个人指令', '代理与任务', 'AI 群聊'].includes(raw)) {
    return { tab: 'AI 与模型', aiTab: raw }
  }
  const map: Record<string, SettingsTab> = {
    账号: '账号',
    偏好: '偏好',
    存储与缓存: '存储与缓存',
    通知: '通知',
    设备: '设备',
    通用: '通用',
    成员: '成员',
    团队与群组: '团队与群组',
    侧边栏: '侧边栏',
    导入: '导入',
    'AI 与模型': 'AI 与模型',
    MCP: 'MCP',
    公共页面: '公共页面',
    站点管理: '站点管理',
    活动: '活动',
  }
  return { tab: map[raw] || '偏好' }
}

function preferencesPanel(refresh: TabRefresh, isAlive: () => boolean): TabPanel {
  const theme = chooser(
    [
      ['system', L('使用系统设置', 'System'), { icon: 'monitor' }],
      ['light', L('浅色', 'Light'), { icon: 'sun' }],
      ['dark', L('深色', 'Dark'), { icon: 'moon' }],
    ],
    pref.theme || 'dark',
    (mode: string) => {
      pref.theme = mode
      preferences()
    },
    L('外观主题', 'Theme'),
  )
  const lang = chooser(
    [
      ['zh', '简体中文', { icon: 'language' }],
      ['en', 'English', { icon: 'language' }],
    ],
    pref.lang || 'zh',
    (next: string) => {
      pref.lang = next
      preferences()
      S.render()
      if (isAlive()) void refresh()
    },
    L('界面语言', 'Language'),
  )
  const mkSwitch = (labelText: string, active: boolean, onToggle: (on: boolean) => void) => {
    const sw = toggle('', active, onToggle)
    sw.setAttribute('aria-label', labelText)
    return sw
  }
  const highContrast = mkSwitch(L('高对比度', 'High contrast'), !!pref.highContrast, (on: boolean) => {
    pref.highContrast = on
    preferences()
  })
  const reduce = mkSwitch(L('减少动态效果', 'Reduce motion'), !!pref.reduceMotion, (on: boolean) => {
    pref.reduceMotion = on
    preferences()
    motionPreference(on)
  })
  const enterNewline = mkSwitch(
    L('使用 Enter 键开始新的一行', 'Use Enter to start a new line'),
    !!pref.enterNewline,
    (on: boolean) => {
      pref.enterNewline = on
      preferences()
    },
  )
  const defaultFull = mkSwitch(L('新页面默认全宽', 'Full width by default'), !!pref.defaultFull, (on: boolean) => {
    pref.defaultFull = on
    preferences()
  })
  const defaultSmall = mkSwitch(
    L('新页面默认小号文本', 'Small text by default'),
    !!pref.defaultSmall,
    (on: boolean) => {
      pref.defaultSmall = on
      preferences()
    },
  )
  const weekMonday = mkSwitch(
    L('每周开始于周一', 'Start week on Monday'),
    (pref.weekStart ?? 1) === 1,
    (on: boolean) => {
      pref.weekStart = on ? 1 : 0
      preferences()
      S.render()
    },
  )
  return {
    content: [
      setSection(
        L('外观', 'Appearance'),
        setRow(
          L('外观主题', 'Theme'),
          L(
            '在此设备上选择星念笔记的外观，切换工作空间时自动保持一致。',
            'Choose how AstraNoema looks on this device. Applies across workspaces.',
          ),
          theme,
        ),
        skinPicker(pref.lang === 'en'),
        setRow(
          L('高对比度', 'High contrast'),
          L(
            '提高文字与边框对比度，以提升弱光或强光环境下的清晰度。',
            'Increase text and border contrast for better legibility in dim or bright light.',
          ),
          highContrast,
        ),
        setRow(
          L('减少动态效果', 'Reduce motion'),
          L(
            '关闭面板滑动、弹层和重排过渡动画。',
            'Turn off panel slides, popovers, and layout transition animations.',
          ),
          reduce,
        ),
      ),
      setSection(
        L('输入与编辑器', 'Input & editor'),
        setRow(
          L('使用 Enter 键开始新的一行', 'Use Enter to start a new line'),
          L(
            '适用于 AI 对话与页面评论。开启后按 ⌘ / Ctrl + Enter 发送。',
            'Applies to AI chat and page comments. Press ⌘ / Ctrl + Enter to send when enabled.',
          ),
          enterNewline,
        ),
        setRow(
          L('新页面默认全宽', 'Full width by default'),
          L('新建普通笔记页面时自动启用宽屏排版。', 'Use full-width layout automatically for new note pages.'),
          defaultFull,
        ),
        setRow(
          L('新页面默认小号文本', 'Small text by default'),
          L(
            '新建普通笔记页面时默认使用更紧凑的小号字体。',
            'Use compact small text by default for new note pages.',
          ),
          defaultSmall,
        ),
      ),
      setSection(
        L('语言与时间', 'Language & time'),
        setRow(
          L('界面语言', 'Language'),
          L('选择编辑器基础界面的显示语言。', 'Choose the display language for the interface.'),
          lang,
        ),
        setRow(
          L('每周开始于周一', 'Start week on Monday'),
          L(
            '影响数据库日历视图与日期选择器中的每周起始日。',
            'Sets the first day of the week in calendar views and date pickers.',
          ),
          weekMonday,
        ),
        setRow(
          L('键盘快捷键', 'Keyboard shortcuts'),
          L(
            '查看搜索、排版、侧边栏和数据库常用快捷键（设置快捷键：⌘ / Ctrl + ,）。',
            'View shortcuts for search, formatting, sidebar, and databases (Settings: ⌘ / Ctrl + ,).',
          ),
          button(
            L('查看快捷键', 'View shortcuts'),
            () => {
              closeModal()
              S.shortcuts()
            },
            'btn border',
          ),
        ),
      ),
    ],
  }
}

const NOTIFY_DEFAULTS = {
  mentions: true,
  replies: true,
  comments: true,
  edits: true,
  reminders: true,
  requests: true,
  agents: true,
}

// A reopened settings panel can attach to an in-flight save on the same session.
// Its switch follows the acknowledgement without resubmitting the update.
type PendingSwitch = { value: boolean; done: Promise<boolean> }
const notificationSaves = new WeakMap<typeof S.team, Map<string, PendingSwitch>>()

function notificationsPanel(refresh: TabRefresh, isAlive: () => boolean): TabPanel {
  const t = S.team
  const actor = t.info.user.id
  const workspace = t.info.workspace?.id
  const sameAccount = watchSession(t)
  const pending = notificationSaves.get(t) ?? new Map<string, PendingSwitch>()
  notificationSaves.set(t, pending)
  const switchRow = (key: keyof typeof NOTIFY_DEFAULTS, heading: string, desc: string) => {
    const id = JSON.stringify([workspace, actor, key])
    const saved = () => (t.info.notifyPrefs?.[key] ?? NOTIFY_DEFAULTS[key]) !== false
    const saving = pending.get(id)
    const follow = (job: PendingSwitch) => {
      control.disabled = true
      void job.done.then(value => {
        if (!isAlive() || !sameAccount()) return
        control.disabled = false
        control.setAttribute('aria-checked', String(value))
        control.querySelector('.switch')?.classList.toggle('on', value)
      })
    }
    const control = toggle('', saving?.value ?? saved(), (next: boolean) => {
      if (!isAlive() || !sameAccount() || !control.isConnected || pending.has(id)) return
      const done = send<{ notifyPrefs: Record<string, boolean> }>('notify-prefs', { prefs: { [key]: next } })
        .then(res => {
          const accepted = res.notifyPrefs[key] ?? next
          if (sameAccount()) {
            // A different switch may have been acknowledged in the meantime.
            t.info.notifyPrefs = { ...t.info.notifyPrefs, [key]: accepted }
            if (isAlive()) toast(L(heading + (accepted ? '已开启' : '已关闭'), heading + (accepted ? ' enabled' : ' disabled')))
          }
          return accepted
        })
        .catch(e => {
          if (sameAccount()) fail(e)
          return saved()
        })
        .finally(() => pending.delete(id))
      const job = { value: next, done }
      pending.set(id, job)
      follow(job)
    })
    if (saving) follow(saving)
    control.setAttribute('aria-label', heading)
    return setRow(heading, desc, control)
  }

  return {
    content: [
      setSection(
        L('协作与讨论', 'Collaboration & discussions'),
        switchRow(
          'mentions',
          L('提及与任务分配', 'Mentions & assignments'),
          L(
            '有人在页面或评论中 @ 提及你，或将任务分配给你时收到收件箱通知',
            'Get inbox notifications when someone @mentions you or assigns a task to you',
          ),
        ),
        switchRow(
          'replies',
          L('评论回复', 'Comment replies'),
          L(
            '有人回复你参与的讨论串或评论时收到通知',
            'Get notified when someone replies to your comment or thread',
          ),
        ),
        switchRow(
          'comments',
          L('页面评论与建议', 'Page comments & suggestions'),
          L(
            '你关注的页面收到新评论或修改建议时收到通知',
            'Get notified of new comments or suggestions on pages you follow',
          ),
        ),
      ),
      setSection(
        L('页面与日程', 'Pages & schedule'),
        switchRow(
          'edits',
          L('关注的页面更新', 'Followed page updates'),
          L(
            '设为「全部动态」关注的页面发生内容变更时收到通知',
            'Get notified when pages followed for all updates are edited',
          ),
        ),
        switchRow(
          'reminders',
          L('日程与页面提醒', 'Schedule & page reminders'),
          L('到期提醒自动推送到你的收件箱中', 'Deliver due reminders directly to your inbox'),
        ),
      ),
      setSection(
        L('权限与自动化', 'Access & automation'),
        switchRow(
          'requests',
          L('权限与空间申请', 'Access & teamspace requests'),
          L(
            '有人申请访问你的页面或申请加入团队空间时收到通知',
            'Get notified when someone requests page access or to join a teamspace',
          ),
        ),
        switchRow(
          'agents',
          L('AI 代理与自动化', 'AI agents & automations'),
          L(
            '定时代理运行完成或需要你处理时收到通知',
            'Get notified when a scheduled agent finishes or needs your input',
          ),
        ),
      ),
      setSection(
        L('收件箱管理', 'Inbox management'),
        setRow(
          L('批量清理已读通知', 'Clear read notifications'),
          L(
            '将当前所有已读动态移入已归档，保持收件箱整洁',
            'Move all read updates to archive to keep your inbox tidy',
          ),
          row(
            quiet(
              L('打开收件箱', 'Open inbox'),
              () => {
                closeModal()
                void inbox()
              },
            ),
            action(
              L('归档所有已读', 'Archive all read'),
              async () => {
                await send('inbox', { archiveRead: true })
                await refreshSocial()
                toast(L('已归档所有已读通知', 'Archived all read notifications'))
                if (isAlive()) void refresh(false)
              },
            ),
          ),
        ),
      ),
    ],
  }
}

function generalPanel(refresh: TabRefresh, isAlive: () => boolean): TabPanel {
  const t = S.team
  const ws: WorkspaceSummary = t.info.workspace || {
    id: '',
    name: workspaceName(S.doc),
    icon: '',
    isPrimary: true,
    members: t.info.people?.length || 1,
    url: '/',
  }
  const canEdit = !!t.admin
  const nameInput = input(ws.name || workspaceName(S.doc), L('工作空间名称', 'Workspace name'), null, {
    maxlength: 65,
    readOnly: !canEdit,
  })
  const initialName = nameInput.value
  const active = watchSession(t)
  const syncWorkspaceMeta = async (updated?: { name?: string; icon?: string }) => {
    if (!active()) return false
    const me = await t.currentIdentity('workspace')
    if (!me || !active()) return false
    // Other settings may have changed while this metadata read was in flight.
    if (me.workspace) t.info.workspace = me.workspace
    if (me.workspaces) t.info.workspaces = me.workspaces
    const nextName = me.workspace?.name ?? updated?.name
    if (nextName) {
      S.doc.name = nextName
      if (S.base) S.base.name = nextName
    }
    await t.refresh()
    if (!active()) return false
    S.render('nav')
    return true
  }
  const saveName = action(
    L('保存', 'Save'),
    async () => {
      const submitted = nameInput.value
      const cleanName = submitted.trim()
      if (!cleanName) throw Error(L('请输入工作空间名称', 'Please enter a workspace name'))
      await clean()
      if (!isAlive() || !t.admin) return
      const updated = await send<{ name?: string }>('workspace-update', { name: cleanName })
      if (!await syncWorkspaceMeta(updated)) return
      toast(L('已更新工作空间名称', 'Workspace name updated'))
      if (isAlive() && nameInput.value === submitted) await refresh(true)
    },
  )
  const iconControls = canEdit
    ? [
        workspaceGlyph(ws),
        button(
          L('选择图标', 'Choose icon'),
          (el) =>
            S.emojiPicker(el, async (emoji: string) => {
              if (!isAlive()) return
              try {
                await clean()
                if (!isAlive() || !t.admin) return
                const updated = await send<{ icon?: string }>('workspace-update', { icon: emoji })
                if (!await syncWorkspaceMeta(updated)) return
                toast(L('已更新工作空间图标', 'Workspace icon updated'))
                if (isAlive() && nameInput.value === initialName) await refresh(true)
              } catch (e) {
                fail(e)
              }
            }),
          'btn border',
          'smile',
        ),
        ws.icon
          ? quiet(
              L('恢复默认', 'Reset default'),
              async () => {
                if (!isAlive()) return
                await clean()
                if (!isAlive() || !t.admin) return
                const updated = await send<{ icon?: string }>('workspace-update', { icon: '' })
                if (!await syncWorkspaceMeta(updated)) return
                toast(L('已恢复默认图标', 'Default icon restored'))
                if (isAlive() && nameInput.value === initialName) await refresh(true)
              },
            )
          : null,
      ]
    : [workspaceGlyph(ws), badge(L('仅管理员可修改', 'Admins only'))]

  const nodes: Child[] = [
    setSection(
      L('工作空间设置', 'Workspace settings'),
      setRow(
        L('工作空间名称', 'Workspace name'),
        canEdit
          ? L(
              '最多 65 个字符，会同步显示在侧边栏和工作空间切换菜单中。',
              'Up to 65 characters. Shown in the sidebar and workspace switcher.',
            )
          : L('仅工作空间管理员可更改名称。', 'Only workspace admins can change the name.'),
        canEdit ? [nameInput, saveName] : span('bl-sub', ws.name),
      ),
      setRow(
        L('图标', 'Icon'),
        L(
          '选择一个表情符号作为工作空间图标，显示在侧边栏左上角和切换列表中。',
          'Pick an emoji as your workspace icon. Shown at the top-left of the sidebar and in the switcher.',
        ),
        iconControls,
      ),
      setRow(
        L('工作空间类型', 'Workspace type'),
        ws.isPrimary
          ? L(
              '默认团队工作区 · 通过 HTTPS 实时同步到服务器。',
              'Default team workspace · Synced to the server over HTTPS in real time.',
            )
          : L(
              '独立工作空间 · 拥有独立的页面、数据库、成员和公开链接。',
              'Standalone workspace · Separate pages, databases, members, and public links.',
            ),
        badge(ws.isPrimary ? L('默认工作空间', 'Default workspace') : L('独立工作空间', 'Standalone workspace')),
      ),
    ),
    setSection(
      L('导出与版本', 'Export & versions'),
      setRow(
        L('导出 Markdown 与附件', 'Export Markdown & media'),
        L(
          '将当前工作空间中你有权查看的页面和媒体打包为可读 Markdown 压缩包。',
          'Download accessible pages and attachments as a readable Markdown archive.',
        ),
        button(L('导出 Markdown', 'Export Markdown'), () => S.exportReadable(), 'btn border', 'archive'),
      ),
      setRow(
        L('导出完整备份', 'Export full backup'),
        L(
          '导出完整工作区结构与附件副本，便于本地归档或迁移。',
          'Export the full workspace structure and media for local backup or migration.',
        ),
        button(L('导出备份', 'Export backup'), () => exportAll().catch(fail), 'btn border', 'download'),
      ),
      canManagePage(editing())
        ? setRow(
            L('当前页面的版本历史', 'Current page version history'),
            L(
              '查看当前页面的已保存版本，恢复前可先预览内容。',
              'Browse saved versions of the current page and preview before restoring.',
            ),
            button(
              L('打开版本记录', 'Open version history'),
              () => {
                closeModal()
                void showHistory()
              },
              'btn border',
              'history',
            ),
          )
        : null,
    ),
  ]

  if (!ws.isPrimary && t.info.user.kind === 'owner') {
    nodes.push(
      setSection(
        L('危险操作', 'Danger zone'),
        div(
          'bl-set-danger',
          setRow(
            L('删除此工作空间', 'Delete this workspace'),
            L(
              '永久删除「' + ws.name + '」中的所有页面、数据库、附件与成员数据，此操作不可撤销。',
              'Permanently delete all pages, databases, attachments, and member data in "' + ws.name + '". This cannot be undone.',
            ),
            button(
              L('删除工作空间', 'Delete workspace'),
              () => deleteWorkspaceDialog(ws),
              'btn danger',
              'trash',
            ),
          ),
        ),
      ),
    )
  }

  return { content: nodes }
}

function deleteWorkspaceDialog(ws: WorkspaceSummary) {
  let dialogClosed = false
  let dlg: HTMLElement | null = null
  const confirmInput = input(
    '',
    L('请输入「' + ws.name + '」以确认删除', 'Type "' + ws.name + '" to confirm'),
  )
  const submit = action(
    L('永久删除', 'Delete permanently'),
    async () => {
      if (confirmInput.value.trim() !== ws.name.trim()) {
        throw Error(L('输入的工作空间名称不匹配', 'Workspace name does not match'))
      }
      const res = await send<{ redirect?: string }>('workspace-delete', { confirm: confirmInput.value.trim() })
      if (!dialogClosed && dlg?.isConnected) closeModal()
      toast(L('工作空间已删除', 'Workspace deleted'))
      location.href = res.redirect || '/'
    },
    'trash',
  )
  submit.className = 'btn danger'
  dlg = box(
    L('删除工作空间「' + ws.name + '」', 'Delete workspace "' + ws.name + '"'),
    [
      sub(
        L(
          '将永久删除此工作空间的页面、数据库、附件和历史记录。本机在此空间的未同步修改也会清除。请先保存需要的内容。其他工作空间不受影响。',
          'This permanently deletes the pages, databases, attachments, history and unsynced edits in this workspace. Save what you need first. Other workspaces are unaffected.',
        ),
      ),
      field(L('输入工作空间名称确认', 'Type workspace name to confirm'), confirmInput),
    ],
    [
      quiet(
        L('取消', 'Cancel'),
        () => {
          if (!dialogClosed && dlg?.isConnected && isModal()) void openSettings('通用')
        },
      ),
      submit,
    ],
    460,
    false,
    () => {
      dialogClosed = true
    },
  )
}

function sidebarPanel(): TabPanel {
  const overview = sidebarOverview()
  const tabNames = overview.names.join(L('、', ', '))
  return {
    content: [
      setSection(
        L('侧边栏布局', 'Sidebar layout'),
        setRow(
          L('自定义标签页与版块', 'Customize tabs & sections'),
          L(
            '在左侧栏中调整顶部标签页、快捷方式、分组顺序及排序筛选方式。',
            'Adjust top tabs, shortcuts, section order, and sorting/filtering in the left sidebar.',
          ),
          action(
            L('进入自定义模式', 'Customize sidebar'),
            () => {
              closeModal()
              customizeSidebar()
            },
            'settings',
          ),
        ),
        setRow(
          L('当前配置概览', 'Current layout'),
          L(
            '已启用 ' + overview.tabs + ' 个标签页：' + tabNames + '。',
            overview.tabs + (overview.tabs === 1 ? ' tab enabled: ' : ' tabs enabled: ') + tabNames + '.',
          ),
          badge(
            L(
              overview.sections + ' 个版块',
              overview.sections + (overview.sections === 1 ? ' section' : ' sections'),
            ),
          ),
        ),
      ),
    ],
  }
}

function importPanel(): TabPanel {
  const runKind = (kind: string) => {
    closeModal()
    if (S.importKind) void S.importKind(kind)
    else S.importFiles(page())
  }
  const dropzone = h(
    'button',
    {
      type: 'button',
      class: 'import-dropzone',
      onclick: () => runKind('any'),
      ondragenter: (e: DragEvent) => {
        e.preventDefault()
        dropzone.classList.add('drag-over')
      },
      ondragover: (e: DragEvent) => {
        e.preventDefault()
        dropzone.classList.add('drag-over')
      },
      ondragleave: (e: DragEvent) => {
        if (e.target === dropzone) dropzone.classList.remove('drag-over')
      },
      ondrop: (e: DragEvent) => {
        e.preventDefault()
        dropzone.classList.remove('drag-over')
        const files = e.dataTransfer?.files
        if (files?.length) {
          closeModal()
          if (S.importDrop) void S.importDrop(files)
          else S.importFiles(page())
        }
      },
    },
    div(
      'import-dropzone-title',
      icon('upload', 18),
      span('', L('拖拽文件到此处直接导入，或点击选择文件', 'Drop files here to import, or click to choose')),
    ),
    div(
      'meta',
      L(
        '支持文章、表格、.ics 日历、Notion .zip 与 .ink 备份',
        'Articles, tables, .ics calendars, Notion .zip and .ink backups',
      ),
    ),
  )
  return {
    content: [
      setSection(L('快速导入', 'Quick import'), dropzone),
      setSection(
        L('按格式导入到当前工作空间', 'Import by format into this workspace'),
        div(
          'bl-set-cards',
          h(
            'button',
            { type: 'button', class: 'bl-set-card', onclick: () => runKind('source') },
            icon('book', 20),
            h('strong', '', L('网页剪藏与读书摘录', 'Web clips and highlights')),
            h(
              'span',
              '',
              L(
                '粘贴正文、导入 HTML 或书摘，保留原网址、版本、段落引用和个人批注。',
                'Paste text or import HTML and reading highlights with sources, versions and personal notes.',
              ),
            ),
          ),
          h(
            'button',
            { type: 'button', class: 'bl-set-card', onclick: () => runKind('calendar') },
            icon('calendar', 20),
            h('strong', '', L('只读日历同步', 'Read-only calendar sync')),
            h('span', '', L('从 .ics 文件创建或更新独立的私有日历。', 'Create or update a private calendar from an .ics file.')),
          ),
          h(
            'button',
            { type: 'button', class: 'bl-set-card', onclick: () => runKind('zip') },
            icon('archive', 20),
            h('strong', '', L('Notion 导出包 (.zip)', 'Notion export (.zip)')),
            h(
              'span',
              '',
              L(
                '导入 Markdown & CSV 格式的 Notion ZIP，自动还原层级、数据库和图片。',
                'Import Notion Markdown & CSV ZIP exports, preserving hierarchy, databases, and images.',
              ),
            ),
          ),
          h(
            'button',
            { type: 'button', class: 'bl-set-card', onclick: () => runKind('folder') },
            icon('folder', 20),
            h('strong', '', L('已解压的文件夹', 'Unzipped folder')),
            h(
              'span',
              '',
              L(
                '直接导入本地整理好的 Markdown 文件夹，按目录还原页面树结构。',
                'Import a local Markdown folder and restore the page tree from directories.',
              ),
            ),
          ),
          h(
            'button',
            { type: 'button', class: 'bl-set-card', onclick: () => runKind('md') },
            icon('page', 20),
            h('strong', '', L('Markdown 或纯文本', 'Markdown or plain text')),
            h(
              'span',
              '',
              L(
                '支持一次选择多个 .md / .txt 文件，每个文件创建一个独立页面。',
                'Select multiple .md / .txt files at once to create a page for each.',
              ),
            ),
          ),
          h(
            'button',
            { type: 'button', class: 'bl-set-card', onclick: () => runKind('csv') },
            icon('table', 20),
            h('strong', '', L('CSV / TSV 表格', 'CSV / TSV table')),
            h(
              'span',
              '',
              L(
                '自动推断列类型，直接导入为一个全新的数据库页面。',
                'Infer column types automatically and import as a new database page.',
              ),
            ),
          ),
        ),
        setRow(
          L('恢复 .ink 工作区备份', 'Restore .ink workspace backup'),
          L(
            '将备份中的页面与数据库作为副本导入个人空间，原有笔记保持不变。',
            'Import backed-up pages and databases as copies in your private space without altering existing notes.',
          ),
          button(L('选择 .ink 文件', 'Choose .ink file'), () => runKind('ink'), 'btn border', 'archive'),
        ),
      ),
    ],
  }
}

type PublicLink = {
  page: string
  title: string
  code: string
  general: boolean
  role: number
  expires: number
  live: boolean
  children: boolean
  records: boolean
  ownerName: string
  canManage: boolean
}
type PublicLinks = { links: PublicLink[]; access: number }

function publicPagesPanel(data: PublicLinks, refresh: TabRefresh, isAlive: () => boolean): TabPanel {
  const team = S.team, active = watchSession(team)
  const items = data?.links || []
  const liveCount = items.filter((x) => x.live).length
  const nodes: Child[] = [
    row(
      flex(
        sub(
          liveCount
            ? L(
                '当前有 ' +
                  liveCount +
                  ' 个有效的共享链接' +
                  (items.length > liveCount ? '，' + (items.length - liveCount) + ' 个已过期。' : '。'),
                liveCount +
                  (liveCount === 1 ? ' public link active' : ' public links active') +
                  (items.length > liveCount ? ', ' + (items.length - liveCount) + ' expired.' : '.'),
              )
            : L(
                '当前工作空间还没有已发布到网络的公共页面。',
                'No pages in this workspace are published to the web yet.',
              ),
        ),
      ),
      badge(L(liveCount + ' 个在线', liveCount + ' live')),
    ),
  ]

  if (!items.length) {
    nodes.push(
      div(
        'bl-tip',
        div('bl-section', L('尚未发布任何页面', 'No published pages yet')),
        sub(
          L(
            '在「共享」中设置通用访问权限，或在「发布」中生成单独的公开链接。',
            'Choose general access in Share, or create a separate public link under Publish.',
          ),
        ),
      ),
    )
    return { content: nodes }
  }

  for (const item of items) {
    const p = S.doc.pages[item.page]
    const url = location.origin + workspaceBase + (item.general ? '/#/' + item.page : '/s/' + item.code + '/')
    const stopLabel = item.general ? L('关闭链接访问', 'Turn off link access') : L('停止公开', 'Unpublish')
    const expiresText = !item.live
      ? L('已过期', 'Expired')
      : item.expires < 253402300799000
        ? L('截止 ', 'Expires ') + prettyTime(item.expires, true)
        : L('长期有效', 'Never expires')
    const scopeNotes = [
      item.general ? L('通用访问', 'General access') : L('发布', 'Publish'),
      labels[item.role] || L('可查看', 'Can view'),
      expiresText,
      item.children ? L('含子页', 'Subpages') : '',
      item.records ? L('含记录', 'Records') : '',
    ]
      .filter(Boolean)
      .join(' · ')

    nodes.push(
      div(
        'bl-pub-row' + (item.live ? '' : ' is-expired'),
        div(
          'bl-pub-meta',
          div('bl-pub-title', p ? pageIcon(p, 16) : icon('page', 16), span('truncate', item.title)),
          sub((item.ownerName ? item.ownerName + ' · ' : '') + scopeNotes),
        ),
        div(
          'bl-pub-actions',
          item.live ? button(L('复制链接', 'Copy link'), () => copyText(url), 'btn small border', 'link') : null,
          p
            ? quiet(
                L('打开', 'Open'),
                () => {
                  closeModal()
                  S.navigate(p)
                },
              )
            : null,
          p && item.canManage
            ? quiet(
                L('设置', 'Settings'),
                () => {
                  void share(p, '', item.general ? '共享' : '发布')
                },
              )
            : null,
          item.live && item.canManage
            ? button(
                stopLabel,
                () =>
                  confirmAction(
                    item.general ? L('关闭「' + item.title + '」的链接访问？', 'Turn off link access for “' + item.title + '”?') : L('停止公开「' + item.title + '」？', 'Unpublish "' + item.title + '"?'),
                    L(
                      '此链接将停止对游客开放。其他共享和发布设置继续生效。',
                      'Guest access through this link will stop. Other sharing and publishing settings are unchanged.',
                    ),
                    async () => {
                      if (!isAlive() || !active()) return
                      if (item.general) await send('web-link', { page: item.page, role: 0, access: data.access })
                      else await send('link', { page: item.page, role: 0 })
                      if (!active()) return
                      await team.refresh()
                      if (!active()) return
                      toast(item.general ? L('已关闭链接访问', 'Link access turned off') : L('已停止公开', 'Unpublished'))
                      if (isAlive()) await refresh(true)
                    },
                    stopLabel,
                    true,
                  ),
                'btn small danger',
              )
            : null,
        ),
      ),
    )
  }

  return { content: nodes }
}

export function createWorkspaceDialog() {
  const owner = S.team
  const active = watchSession(owner)
  let chosenIcon = ''
  let dialogClosed = false
  let dlg: HTMLElement | null = null
  const name = input('', L('例如：产品研发、个人知识库', 'e.g., Product Engineering, Personal Wiki'), null, {
    maxlength: 65,
  })
  const glyphWrap = div('bl-row')
  const drawGlyph = () => {
    glyphWrap.replaceChildren(
      ...[
        workspaceGlyph({ icon: chosenIcon }),
        button(
          chosenIcon ? L('更换图标', 'Change icon') : L('选择图标', 'Choose icon'),
          (el) =>
            S.emojiPicker(el, (emoji: string) => {
              if (dialogClosed || !dlg?.isConnected) return
              chosenIcon = emoji
              drawGlyph()
            }),
          'btn border',
          'smile',
        ),
        chosenIcon
          ? quiet(
              L('清除', 'Clear'),
              () => {
                chosenIcon = ''
                drawGlyph()
              },
            )
          : null,
      ].filter(node => node !== null),
    )
  }
  drawGlyph()

  const create = action(
    L('创建工作空间', 'Create workspace'),
    async () => {
      const cleanName = name.value.trim()
      if (!cleanName) throw Error(L('请填写工作空间名称', 'Please enter a workspace name'))
      await clean()
      if (dialogClosed || !dlg?.isConnected || !active()) return
      const res = await send<Pick<WorkspaceSummary, 'name' | 'url'>>('workspace-create', { name: cleanName, icon: chosenIcon })
      if (!active()) return
      if (dialogClosed || !dlg?.isConnected) {
        toast(L('已创建工作空间，可在侧边栏切换', 'Workspace created. Switch from the sidebar.'))
        void owner.currentIdentity('workspace').then((me) => {
          if (active() && me?.workspaces) owner.info.workspaces = me.workspaces
        }).catch(() => {})
        return
      }
      closeModal()
      toast(L('正在进入「' + res.name + '」…', 'Opening "' + res.name + '"…'))
      location.href = res.url
    },
    'plus',
  )

  name.onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      create.click()
    }
  }

  dlg = box(
    L('新建工作空间', 'New workspace'),
    [
      sub(
        L(
          '新工作空间拥有完全独立的页面、数据库、成员与公开链接，你可以随时从左上角工作空间菜单一键切换。',
          'A new workspace has completely separate pages, databases, members, and public links. Switch anytime from the top-left workspace menu.',
        ),
      ),
      field(L('图标（可选）', 'Icon (optional)'), glyphWrap),
      field(L('工作空间名称', 'Workspace name'), name),
    ],
    [
      quiet(
        L('取消', 'Cancel'),
        () => closeModal(),
      ),
      create,
    ],
    460,
    false,
    () => {
      dialogClosed = true
    },
  )
  name.focus()
}

export function workspaceSwitcherMenu(target: HTMLElement, above = true) {
  const t = S.team
  const ws: WorkspaceSummary = t.info.workspace || {
    id: '',
    name: workspaceName(S.doc),
    icon: '',
    isPrimary: true,
    members: t.info.people?.length || 1,
    url: '/',
  }
  const workspaces: WorkspaceSummary[] = t.info.workspaces?.length ? t.info.workspaces : [{ ...ws, current: true }]
  const roleLabel = kinds[t.info.user.kind] || L('成员', 'Member')
  const r = pos(target)

  const nodes: Child[] = [
    div(
      'bl-ws-pop-head',
      workspaceGlyph(ws),
      div(
        'bl-ws-pop-meta',
        div('bl-ws-pop-name truncate', ws.name || workspaceName(S.doc)),
        div(
          'bl-ws-pop-sub truncate',
          L(
            roleLabel + ' · ' + ws.members + ' 位成员',
            roleLabel + ' · ' + ws.members + (ws.members === 1 ? ' member' : ' members'),
          ),
        ),
      ),
    ),
    div(
      'bl-ws-pop-quick',
      btn('settings', L('设置', 'Settings'), () => { dismiss(); void openSettings() }, 'btn border', '', 14),
      t.admin ? btn('plus', L('邀请成员', 'Invite members'), () => { dismiss(); invite() }, 'btn border', '', 14) : null,
    ),
    line(),
    label(L(t.info.user.name + ' 的工作空间', t.info.user.name + "'s workspaces")),
    ...workspaces.map((w) => {
      const btnNode = btn(
        null,
        [
          workspaceGlyph(w, true),
          span('truncate', w.name),
          w.current ? span('bl-ws-check', icon('check', 15)) : null,
        ],
        async () => {
          dismiss()
          if (w.current) return
          try {
            await clean()
            location.href = w.url
          } catch (e) {
            fail(e)
          }
        },
        'item bl-ws-item',
      )
      return btnNode
    }),
    t.info.canCreate ? item('plus', L('新建工作空间', 'New workspace'), () => createWorkspaceDialog()) : null,
    line(),
    item(avatar(t.info.user), t.info.user.name + L(' · 账号与通知', ' · Account & notifications'), () => {
      dismiss()
      void openSettings('账号')
    }),
    item('external', L('退出登录', 'Sign out'), () => t.logout()),
  ]

  pop(r, nodes, { width: 286, above, sheet: true })
}

export function openSettings(initialTab?: string, options: SettingsOptions = {}) {
  const t = S.team
  if (!t || t.public) return Promise.resolve()
  const active = watchSession(t)
  const resolved = normalizeTab(initialTab)
  let currentTab: SettingsTab = resolved.tab
  let currentAiTab: string = options.aiTab || resolved.aiTab || '模型服务'
  let revision = 0
  let closed = false
  let loadingTimer: ReturnType<typeof setTimeout> | undefined
  const clearLoading = () => {
    if (loadingTimer !== undefined) {
      clearTimeout(loadingTimer)
      loadingTimer = undefined
    }
  }

  const infoRead = dialogRead(() => send('members'))
  const connectionsRead = dialogRead(() => send('mcp-connections'))
  const activityRead = dialogRead(() => send('activity'))
  const publicLinksRead = dialogRead(() => send<PublicLinks>('public-links'))
  const aiConfigRead = dialogRead(() => loadAiState('config'))
  const aiAgentRead = dialogRead(() => loadAiState('agents'))

  const cacheMember = () => !t.public && !t.ended && !t.info.user.disabled &&
    ['owner', 'admin', 'member'].includes(t.info.user.kind)
  const siteAdmin = () => !workspaceBase && !t.public && !t.ended && !t.info.user.disabled &&
    config.siteAdmin === true && config.actor?.id === t.info.user.id
  const allEntries: NavEntry[] = [
    {
      id: '账号',
      group: '账号',
      title: t.info.user.name,
      subtitle: '管理头像、显示名称、密码和登录状态',
      subtitleEn: 'Manage your avatar, display name, password, and sign-in status',
      isProfile: true,
      keywords: '账号 个人资料 头像 名字 名称 密码 退出登录 account profile avatar password logout sign out',
    },
    {
      id: '偏好',
      group: '账号',
      title: '偏好',
      titleEn: 'Preferences',
      subtitle: '选择你心仪的外观、动效和界面语言',
      subtitleEn: 'Choose your preferred appearance, motion, and display language',
      glyph: 'palette',
      keywords: '偏好 外观 主题 皮肤 雾松 宣纸 晴海 星野 杏暮 石墨 深色 浅色 暗黑 系统 语言 英文 中文 动效 动画 快捷键 preferences appearance theme skin dark light language motion contrast shortcuts',
    },
    {
      id: '存储与缓存',
      group: '账号',
      title: '存储与缓存',
      titleEn: 'Storage & cache',
      subtitle: '查看账号附件用量，管理当前工作空间的本机缓存',
      subtitleEn: 'Review account storage and manage this workspace’s local cache',
      glyph: 'database',
      keywords: '存储 缓存 附件 空间 容量 清理 预加载 固定 图片 音频 视频 storage cache attachments preload Wi-Fi pin',
      visible: cacheMember,
    },
    {
      id: '通知',
      group: '账号',
      title: '通知',
      titleEn: 'Notifications',
      subtitle: '自定义收件箱提醒类型、提及通知与代理动态',
      subtitleEn: 'Customize inbox alert types, mention notifications, and agent updates',
      glyph: 'inbox',
      keywords: '通知 收件箱 提及 评论 回复 提醒 代理 归档 notifications inbox mention reminder reply archive',
    },
    {
      id: '设备',
      group: '账号',
      title: '设备',
      titleEn: 'Devices',
      subtitle: '查看并管理当前已登录的浏览器会话',
      subtitleEn: 'View and manage active browser sessions signed in to your account',
      glyph: 'monitor',
      keywords: '设备 会话 登录 注销 sessions devices sign out',
    },
    {
      id: '通用',
      group: '工作空间',
      title: '通用',
      titleEn: 'General',
      subtitle: '管理工作空间名称、图标、导出备份与版本记录',
      subtitleEn: 'Manage workspace name, icon, exports, backups, and version history',
      glyph: 'settings',
      keywords: '通用 工作空间 名称 图标 导出 备份 markdown 版本 删除 general workspace name icon export backup history delete',
    },
    {
      id: '成员',
      group: '工作空间',
      title: '成员',
      titleEn: 'Members',
      subtitle: '管理工作空间人员、身份权限与有效邀请',
      subtitleEn: 'Manage workspace people, roles, access, and active invites',
      glyph: 'people',
      keywords: '成员 人员 邀请 管理员 访客 停用 members people invite role admin guest',
    },
    {
      id: '团队与群组',
      group: '工作空间',
      title: '团队与群组',
      titleEn: 'Teamspaces & groups',
      subtitle: '创建和管理团队协作空间与成员群组',
      subtitleEn: 'Create and manage collaborative teamspaces and member groups',
      glyph: 'home',
      keywords: '团队空间 团队 群组 协作区 申请 teamspace teamspaces group groups spaces',
      visible: () => !!t.info.canCreate,
    },
    {
      id: '侧边栏',
      group: '工作空间',
      title: '侧边栏',
      titleEn: 'Sidebar',
      subtitle: '自定义侧边栏标签页、快捷方式与版块顺序',
      subtitleEn: 'Customize sidebar tabs, shortcuts, and section order',
      glyph: 'panel',
      keywords: '侧边栏 自定义 导航 标签页 快捷方式 sidebar customize navigation tabs sections',
    },
    {
      id: '导入',
      visible: () => !!t.info.canCreate,
      group: '工作空间',
      title: '导入',
      titleEn: 'Import',
      subtitle: '将 Markdown、CSV、Notion 压缩包或备份导入工作空间',
      subtitleEn: 'Import Markdown, CSV, Notion exports, or backups into this workspace',
      glyph: 'upload',
      keywords: '导入 notion markdown csv zip 备份 import backup folder',
    },
    {
      id: 'AI 与模型',
      group: '功能',
      title: 'AI 与模型',
      titleEn: 'AI & models',
      subtitle: '配置模型服务商、默认模型、技能、个人指令与自动代理',
      subtitleEn: 'Configure model providers, default models, skills, instructions, and agents',
      glyph: 'bulb',
      keywords: 'ai 模型 供应商 api key 技能 个人指令 代理 任务 语音 提示词 群聊 Bot models providers skills instructions agents routines',
    },
    {
      id: 'MCP',
      group: '功能',
      title: 'MCP 与连接',
      titleEn: 'MCP & connections',
      subtitle: '接入 AI 客户端，管理权限和操作记录',
      subtitleEn: 'Connect AI clients and manage access and activity',
      glyph: 'server',
      keywords: 'mcp 连接 令牌 token oauth codex claude cursor vscode api connections',
      visible: () => !!t.info.canCreate && (!workspaceBase ||
        !!t.info.workspaces?.some(w => w.isPrimary && w.kind !== 'guest')),
    },
    {
      id: '公共页面',
      group: '功能',
      title: '公共页面',
      titleEn: 'Public pages',
      subtitle: '集中查看和管理已发布到网络的页面链接',
      subtitleEn: 'View and manage all pages published to the web in one place',
      glyph: 'globe',
      keywords: '公共页面 公开 分享 发布 链接 网站 public pages links publish share',
    },
    {
      id: '站点管理',
      group: '管理员',
      title: '站点管理',
      titleEn: 'Site administration',
      subtitle: '管理注册方式、账号状态和存储配额',
      subtitleEn: 'Manage registration, account status and storage quotas',
      glyph: 'shield',
      keywords: '站长 网站 注册 邀请 管理员 用户 封禁 解封 存储 配额 容量 附件 site registration accounts ban storage quota',
      visible: siteAdmin,
    },
    {
      id: '活动',
      group: '管理员',
      title: '活动日志',
      titleEn: 'Activity log',
      subtitle: '查看工作空间近期成员、权限与分享操作记录',
      subtitleEn: 'Review recent member, permission, and sharing activity in this workspace',
      glyph: 'history',
      keywords: '活动 日志 审计 管理员 activity audit log admin',
      visible: () => !!t.admin,
    },
  ]
  const entries = allEntries.filter((entry) => !entry.visible || entry.visible())
  const entryTitle = (e: NavEntry) => (e.isProfile ? e.title : L(e.title, e.titleEn))
  const entrySubtitle = (e: NavEntry) => L(e.subtitle, e.subtitleEn)

  if (!entries.some((e) => e.id === currentTab)) currentTab = '偏好'

  const searchLabel = () => L('搜索设置', 'Search settings')
  const closeLabel = () => L('关闭', 'Close')
  const searchInput = input('', searchLabel(), () => { if (isAlive()) drawNav() }, { 'aria-label': searchLabel() })
  const navGroups = div('bl-settings-groups')
  const nav = div(
    'bl-settings-nav',
    div('bl-settings-search', icon('search', 15), searchInput),
    navGroups,
  )

  const headingEl = h('h2', '', '')
  const subtitleEl = h('p', '', '')
  const headCopy = div('bl-settings-head-copy', headingEl, subtitleEl)
  const closeBtn = ib('x', closeLabel(), closeModal)
  const head = div('bl-settings-head', headCopy, closeBtn)
  const inner = div('bl-settings-inner')
  const body = div('bl-settings-body', inner)
  const foot = div('bl-settings-foot')
  foot.hidden = true
  const main = div('bl-settings-main', head, body, foot)

  const dialog = modal([nav, main], {
    title: L('设置', 'Settings'),
    cls: 'bl-modal bl-settings-modal',
    busyContent: body,
    focus: false,
    close: () => {
      closed = true
      clearLoading()
    },
  })
  const isAlive = () => !closed && dialog.isConnected && active()

  function drawNav() {
    for (const e of entries) if (e.isProfile) e.title = t.info.user.name
    const q = searchInput.value.trim().toLowerCase()
    const visible = q
      ? entries.filter(
          (e) =>
            entryTitle(e).toLowerCase().includes(q) ||
            entrySubtitle(e).toLowerCase().includes(q) ||
            e.title.toLowerCase().includes(q) ||
            e.subtitle.toLowerCase().includes(q) ||
            (e.titleEn && e.titleEn.toLowerCase().includes(q)) ||
            e.subtitleEn.toLowerCase().includes(q) ||
            e.keywords.toLowerCase().includes(q),
        )
      : entries
    navGroups.replaceChildren()
    if (!visible.length) {
      navGroups.append(div('bl-settings-nav-empty', L('未找到匹配设置', 'No matching settings')))
      return
    }
    const order: NavEntry['group'][] = ['账号', '工作空间', '功能', '管理员']
    for (const group of order) {
      const groupItems = visible.filter((e) => e.group === group)
      if (!groupItems.length) continue
      const groupEl = div('bl-settings-group', div('bl-settings-group-label', groupTitle(group)))
      for (const entry of groupItems) {
        const active = entry.id === currentTab
        const b = btn(
          entry.isProfile ? avatar(t.info.user) : entry.glyph || null,
          span('truncate', entryTitle(entry)),
          () => {
            if (isAlive() && currentTab !== entry.id) void show(entry.id)
          },
          'btn bl-settings-nav-btn' + (active ? ' active' : ''),
          '',
          16,
        )
        b.setAttribute('aria-current', active ? 'page' : 'false')
        groupEl.append(b)
      }
      navGroups.append(groupEl)
    }
  }

  async function renderTab(tab: SettingsTab, refresh: TabRefresh, fresh: boolean, isAlive: () => boolean): Promise<TabPanel> {
    if (tab === '站点管理') {
      const live = () => isAlive() && siteAdmin()
      if (!live()) return { content: null }
      const { sitePanel } = await import('./site-admin')
      return { content: live() ? await sitePanel(live) : null }
    }
    if (tab === '偏好') return preferencesPanel(refresh, isAlive)
    if (tab === '存储与缓存') {
      if (!cacheMember()) return { content: sub(L('当前账号不可用', 'Unavailable for this account')) }
      const [{ cachePanel }, { storageControls }, { storageAuditPanel }] = await Promise.all([
        import('./cache-panel'), import('./asset-client'), import('./storage-audit'),
      ])
      const live = () => isAlive() && cacheMember()
      if (!live()) return { content: null }
      const cache = await cachePanel(storageControls(), live)
      if (!live() || config.siteActor?.id !== t.info.user.id) return { content: live() ? cache : null }
      return { content: [storageAuditPanel({ live }), setSection(L('本机缓存', 'Local cache'), cache)] }
    }
    if (tab === '团队与群组') {
      const [{ teamspaceSettings }, info] = await Promise.all([import('./teamspace-settings'), infoRead(fresh)])
      return { content: isAlive() ? teamspaceSettings(info, () => refresh(true), isAlive) : null }
    }
    if (tab === '通知') return notificationsPanel(refresh, isAlive)
    if (tab === '通用') return generalPanel(refresh, isAlive)
    if (tab === '侧边栏') return sidebarPanel()
    if (tab === '导入') return importPanel()
    if (tab === '公共页面') return publicPagesPanel(await publicLinksRead(fresh), refresh, isAlive)
    if (tab === '账号') return memberPanel('账号', {}, {}, options.pendingName, () => refresh(true))
    if (tab === 'MCP') {
      if (workspaceBase) {
        return {
          content: [
            setSection(
              L('MCP 与外部客户端连接', 'MCP & external clients'),
              div(
                'bl-tip',
                div(
                  'bl-section',
                  L('MCP 连接目前绑定在默认工作空间', 'MCP connections are currently tied to the default workspace'),
                ),
                sub(
                  L(
                    '独立工作空间的 OAuth 授权与个人 API 令牌暂未开放。请切换回默认工作空间连接 AI 客户端。',
                    'OAuth authorization and personal API tokens are not yet available in standalone workspaces. Switch to the default workspace to connect an AI client.',
                  ),
                ),
                row(
                  button(
                    L('前往默认工作空间配置 MCP', 'Go to default workspace for MCP'),
                    async () => {
                      await clean()
                      location.href = '/'
                    },
                    'btn primary',
                    'external',
                  ),
                ),
              ),
            ),
          ],
        }
      }
      const { connections } = await import('./connections')
      const connData = await connectionsRead(fresh)
      if (!isAlive()) return { content: [] }
      const content = stack()
      const refreshConn = async () => {
        if (!isAlive()) return
        if (t.admin) void activityRead(true).catch(() => {})
        await refresh(true)
      }
      const reloadMcp = async (trigger?: unknown) => {
        if (!isModal() || !active()) return
        if (trigger instanceof HTMLElement && !trigger.isConnected) return
        await openSettings('MCP')
      }
      connections(content, connData, reloadMcp, refreshConn)
      return { content }
    }
    if (tab === '活动') return memberPanel('活动', {}, await activityRead(fresh), undefined, () => refresh(true))
    if (tab === 'AI 与模型') {
      if (config.aiEnabled === false) return { content: sub(L(
        '此站点未启用 AI。管理员可以在原工作区启用 AI 进程，已有笔记和协作不受影响。',
        'AI is disabled on this site. An administrator can enable the AI worker for this workspace.',
      )) }
      const subTabs = ['模型服务', '技能', '个人指令']
      if (t.info.canCreate) subTabs.push('代理与任务', 'AI 群聊')
      if (!subTabs.includes(currentAiTab)) currentAiTab = subTabs[0]
      const bar = div(
        'bl-set-subtabs',
        subTabs.map((name) => {
          const b = btn(
            null,
            aiSubTabLabel(name),
            () => {
              if (isAlive() && currentAiTab !== name) {
                currentAiTab = name
                void show('AI 与模型')
              }
            },
            'btn' + (currentAiTab === name ? ' active' : ''),
          )
          b.setAttribute('aria-pressed', String(currentAiTab === name))
          return b
        }),
      )
      const panel: TabPanel = await aiSettingsPanel(currentAiTab, refresh, fresh, aiConfigRead, aiAgentRead)
      return { content: [bar, panel.content], footer: panel.footer }
    }
    return memberPanel(tab, await infoRead(fresh), {}, undefined, () => refresh(true))
  }

  let renderedTab: SettingsTab | null = null
  async function show(tab: SettingsTab, fresh = false) {
    if (!isAlive()) return
    const switching = renderedTab !== null && renderedTab !== tab
    currentTab = tab
    lastSettingsTab = tab
    const current = ++revision
    const isCurrent = () => isAlive() && revision === current
    // A slow tab may finish after a later one. Keep its old controls inert
    // until the active panel replaces them, without disabling navigation.
    inner.inert = true
    clearLoading()
    const entry = entries.find((e) => e.id === tab) || entries[0]
    const searchText = searchLabel()
    searchInput.placeholder = searchText
    searchInput.setAttribute('aria-label', searchText)
    const closeText = closeLabel()
    closeBtn.setAttribute('aria-label', closeText)
    closeBtn.dataset.tip = closeText
    const titleText = entryTitle(entry)
    headingEl.textContent = entry.isProfile ? L('账号与个人资料', 'Account & profile') : titleText
    subtitleEl.textContent = entrySubtitle(entry)
    if (switching) animateUI(headCopy, [{ opacity: 0.5, translate: '0 3px' }, { opacity: 1, translate: '0 0' }], 150)
    dialog.setAttribute('aria-label', L('设置 · ', 'Settings · ') + titleText)
    drawNav()
    foot.hidden = true
    foot.replaceChildren()
    body.scrollTop = 0

    const refresh: TabRefresh = async (force = false) => {
      if (isCurrent()) await show(tab, force)
    }

    loadingTimer = setTimeout(() => {
      if (isCurrent()) {
        loadingTimer = undefined
        inner.replaceChildren(sub(L('正在加载…', 'Loading…')))
      }
    }, 120)

    try {
      const panel = await renderTab(tab, refresh, fresh, isCurrent)
      if (!isCurrent()) return
      clearLoading()
      inner.inert = false
      inner.replaceChildren()
      append(inner, panel.content)
      if (switching) animateUI(inner, [{ opacity: 0.48, translate: '0 6px' }, { opacity: 1, translate: '0 0' }], 175)
      renderedTab = tab
      if (panel.footer) {
        append(foot, panel.footer)
        foot.hidden = !foot.childElementCount
      }
    } catch (e) {
      if (!isCurrent()) return
      clearLoading()
      inner.inert = false
      inner.replaceChildren(
        div(
          'bl-tip',
          sub((e instanceof Error && e.message) || L('加载失败，请重试', 'Failed to load. Please try again.')),
          quiet(
            L('重试', 'Retry'),
            () => {
              if (isCurrent()) void show(tab, true)
            },
          ),
        ),
      )
    }
  }

  // Prefetch common tabs in background
  void infoRead().catch(() => {})
  if (!workspaceBase && entries.some((e) => e.id === 'MCP')) void connectionsRead().catch(() => {})
  if (entries.some((e) => e.id === '活动')) void activityRead().catch(() => {})
  if (config.aiEnabled !== false) void aiConfigRead().catch(() => {})
  void publicLinksRead().catch(() => {})

  return show(currentTab)
}
