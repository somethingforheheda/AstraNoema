import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { resolve, dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const TASKS_TS = existsSync(resolve(__dirname, '../../client/tasks.ts'))
  ? resolve(__dirname, '../../client/tasks.ts')
  : resolve(process.cwd(), 'client/tasks.ts')

function loadTasksModule(stubs = {}) {
  const source = readFileSync(TASKS_TS, 'utf8')
  const stripped = stripTypeScriptTypes(source)
  const withoutImports = stripped
    .replace(/^\s*import\b[\s\S]*?from\s+['"][^'"]+['"]\s*;?/gm, '')
    .replace(/\bexport\s+(async\s+)?function\s+/g, '$1function ')

  const makeEl = (tag, attrs, ...children) => {
    const props = typeof attrs === 'string' ? { class: attrs } : attrs && typeof attrs === 'object' ? { ...attrs } : {}
    const kids = []
    const el = {
      tag,
      props,
      children: kids,
      value: props.value ?? '',
      checked: !!props.checked,
      hidden: !!props.hidden,
      disabled: !!props.disabled,
      open: false,
      isConnected: true,
      textContent: '',
      classList: {
        items: new Set(String(props.class || '').split(/\s+/).filter(Boolean)),
        add(...names) {
          names.forEach((n) => this.items.add(n))
        },
      },
      attributes: {},
      setAttribute(k, v) {
        this.attributes[k] = String(v)
      },
      append(...nodes) {
        for (const n of nodes.flat()) {
          if (n !== null && n !== undefined && n !== false) kids.push(n)
        }
      },
      replaceChildren(...nodes) {
        kids.length = 0
        this.append(...nodes)
      },
      querySelector(sel) {
        if (sel === 'input') return el.tag === 'input' ? el : kids.find((c) => c?.tag === 'input') || el._input || null
        if (sel === 'button') return kids.find((c) => c?.tag === 'button') || null
        return null
      },
      closest() {
        return {}
      },
      focus() {},
      scrollIntoView() {},
      click() {
        if (typeof props.onclick === 'function') return props.onclick(el)
      },
    }
    if (typeof attrs === 'string' && children.length === 1 && typeof children[0] === 'string') {
      el.textContent = children[0]
    }
    el.append(...children)
    return el
  }

  let uidCounter = 0
  const toasts = []
  const boxes = []
  const aiCalls = []

  const env = {
    formatLocalDateTimeInput: (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16) : ''),
    parseLocalDateTime: (s) => Date.parse(s),
    validScheduleTime: (ms) => Number.isFinite(ms) && ms > 0,
    readableSource: () => true,
    S: {
      team: {
        ended: false,
        info: {
          user: { id: 'u1' },
          people: [],
          aiBlocked: {},
          dbRoles: { db1: 5 },
        },
        role: () => 5,
        canEdit: () => true,
        refreshSidebar: () => {},
      },
      doc: {
        pages: { p1: { id: 'p1', title: '首页', blocks: [] } },
        dbs: { db1: { id: 'db1', title: '任务库', page: 'p1' } },
      },
      pageId: 'p1',
      peekId: '',
    },
    title: (p) => p?.title || '未命名',
    change: () => {},
    block: () => ({}),
    uid: () => 'uid_' + ++uidCounter,
    h: makeEl,
    div: (cls, ...children) => makeEl('div', cls, ...children),
    span: (cls, ...children) => makeEl('span', cls, ...children),
    grow: () => makeEl('div', 'grow'),
    field: (label, node) => makeEl('label', 'field', label, node),
    input: (val, placeholder) => makeEl('input', { value: val, placeholder }),
    toast: (msg) => {
      toasts.push(msg)
      return msg
    },
    line: () => makeEl('hr', 'line'),
    modal: () => {},
    modalHead: (t) => makeEl('div', 'head', t),
    closeModal: () => {},
    confirmAction: () => {},
    prettyTime: (ts) => `T(${ts})`,
    parseMarkdown: () => [],
    ai: async (action, payload, signal) => {
      aiCalls.push({ action, payload: structuredClone(payload), signal })
      if (stubs.ai) return await stubs.ai(action, payload, signal)
      return { id: 'agent_created', agents: [{ id: 'agent_created', ...payload }], jobs: [], runs: [] }
    },
    base: '',
    headers: () => ({}),
    receive: async (r) => r,
    checkAiWrite: async () => {},
    row: (...children) => makeEl('div', 'row', ...children),
    stack: (...children) => makeEl('div', 'stack', ...children),
    button: (label, onclick) => makeEl('button', { onclick }, label),
    action: (label, onclick) => makeEl('button', { class: 'action', onclick }, label),
    sub: (...children) => makeEl('div', 'sub', ...children),
    flex: (...children) => makeEl('div', 'flex', ...children),
    badge: (label) => makeEl('span', 'badge', label),
    quiet: (label, onclick) => makeEl('button', { class: 'quiet', onclick }, label),
    box: (title, body, footer) => {
      const entry = { title, body, footer }
      boxes.push(entry)
      return entry
    },
    check: (label, checked, onchange) => {
      const inp = makeEl('input', { type: 'checkbox', checked })
      const wrap = makeEl('label', 'check', inp, label)
      wrap._input = inp
      wrap.onchange = onchange
      return wrap
    },
    chooser: (options, initial, onchange) => {
      const el = makeEl('select', { value: initial })
      el.options = options
      el.onchange = onchange
      return el
    },
    clean: async () => {},
    elText: (val, placeholder) => makeEl('textarea', { value: val, placeholder }),
    sourceChooser: () => {},
    chatPage: () => {},
    appearance: (initial) => ({ value: () => initial || 'classic', set: () => {}, node: makeEl('div', 'look') }),
    face: () => makeEl('div', 'face'),
    profiles: [],
    openAgentPortraitEditor: () => {},
    cfg: { agents: [] },
    settings: async () => {},
    picker: () => makeEl('div', 'picker'),
    active: () => ({ provider: 'prov1', model: 'quill' }),
    stream: async () => {},
    skills: () => [],
    effortPicker: () => makeEl('div', 'effort'),
    requestAnimationFrame: (fn) => fn(),
    ...stubs.env,
  }

  const factory = new Function(
    ...Object.keys(env),
    `${withoutImports}\nreturn { scheduleState, jobStatusLabel, agents, agentEditor };`,
  )
  const mod = factory(...Object.values(env))
  return { mod, toasts, boxes, aiCalls }
}

function collectText(node) {
  if (node == null || node === false) return []
  if (typeof node === 'string' || typeof node === 'number') return [String(node)]
  if (Array.isArray(node)) return node.flatMap(collectText)
  const out = []
  if (node.textContent) out.push(node.textContent)
  if (Array.isArray(node.children)) out.push(...node.children.flatMap(collectText))
  return out
}

function findButtons(node, label) {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap((n) => findButtons(n, label))
  const hits = []
  if (node.tag === 'button' && collectText(node).join('').includes(label)) hits.push(node)
  if (Array.isArray(node.children)) hits.push(...node.children.flatMap((c) => findButtons(c, label)))
  return hits
}

test('scheduleState and jobStatusLabel render legacy backlog paused/needsReview states clearly', () => {
  const { mod } = loadTasksModule()
  assert.equal(mod.scheduleState({ enabled: false, needsReview: true }), '待核对 · 旧积压已暂停（未自动运行）')
  assert.equal(mod.scheduleState({ enabled: false }), '已暂停')
  assert.equal(mod.jobStatusLabel('paused'), '待核对')
  assert.equal(mod.jobStatusLabel('queued'), '排队中')
  assert.equal(mod.jobStatusLabel('running'), '执行中')
  assert.equal(mod.jobStatusLabel('done'), '已完成')
  assert.equal(mod.jobStatusLabel('failed'), '未完成')
  assert.equal(mod.jobStatusLabel('unknown'), '未完成')
})

test('agents() panel surfaces backlog notice, review CTA, paused job detail, and review banner in editor', () => {
  const { mod, boxes } = loadTasksModule()
  const view = mod.agents(
    {
      agents: [
        {
          id: 'a_routine',
          owner: true,
          routine: true,
          name: '旧副空间日报',
          instruction: '汇总',
          trigger: 'schedule',
          interval: 1440,
          next: Date.now() - 60000,
          enabled: false,
          needsReview: true,
          pages: ['p1'],
          dbs: [],
          version: 'v2',
        },
        {
          id: 'a_change',
          owner: true,
          routine: false,
          name: '旧变更代理',
          instruction: '检查变化',
          trigger: 'change',
          enabled: false,
          needsReview: true,
          fixed: true,
          allowEdits: false,
          pages: ['p1'],
          dbs: [],
          avatar: 'classic',
          version: 'v3',
        },
      ],
      jobs: [
        {
          id: 'j_old',
          agent: 'a_routine',
          name: '旧副空间日报',
          created: 1700000000000,
          status: 'paused',
          info: '升级前副空间积压任务已暂停，未自动执行；核对后请手动重新运行',
        },
      ],
      runs: [],
    },
    async () => {},
  )

  const text = collectText(view.content).join('\n')
  assert.match(text, /检测到升级前或重启前遗留的自动任务积压/)
  assert.match(text, /待核对 · 旧积压已暂停（未自动运行）/)
  assert.match(text, /升级前副空间积压任务已暂停，未自动执行/)

  const reviewButtons = findButtons(view.content, '核对并启用')
  assert.equal(reviewButtons.length, 2)
  const jobReviewButtons = findButtons(view.content, '去核对')
  assert.equal(jobReviewButtons.length, 1)

  // Clicking review button opens agentEditor with the legacy review warning banner.
  reviewButtons[0].click()
  assert.equal(boxes.length, 1)
  const editorText = collectText(boxes[0].body).join('\n')
  assert.match(editorText, /此任务创建于副空间后台调度启用前，已自动暂停且未消耗模型额度/)
})

test('agentEditor attaches stable requestId for change and manual creations, not edits', async () => {
  // 1. trigger='change' creation sends requestId and reuses it on 500 retry, blocking mutated retry.
  let failOnce = true
  const { mod, boxes, aiCalls, toasts } = loadTasksModule({
    ai: async (_action, payload) => {
      if (failOnce) {
        failOnce = false
        const err = new Error('temporary 500')
        err.status = 500
        throw err
      }
      return { id: 'ag_change', agents: [{ id: 'ag_change', ...payload }], jobs: [], runs: [] }
    },
  })

  mod.agentEditor({
    name: '变更代理',
    instruction: '总结改动',
    trigger: 'change',
    pages: ['p1'],
    enabled: true,
    provider: 'prov1',
    model: 'quill',
  })
  const submitBtn = findButtons(boxes[0].footer, '保存代理')[0]
  assert.ok(submitBtn)

  await assert.rejects(() => submitBtn.click(), /temporary 500/)
  assert.equal(aiCalls.length, 1)
  const firstReqId = aiCalls[0].payload.requestId
  assert.ok(firstReqId && firstReqId.startsWith('uid_'))
  assert.equal(aiCalls[0].payload.trigger, 'change')

  // Retry with identical payload reuses the exact same requestId and succeeds.
  await submitBtn.click()
  assert.equal(aiCalls.length, 2)
  assert.equal(aiCalls[1].payload.requestId, firstReqId)
  assert.equal(toasts.length, 0)

  // 1b. After a 500 error on trigger='change', mutating payload before retry is blocked locally by uncertainCreation.
  const c2 = loadTasksModule({
    ai: async () => {
      const err = new Error('network 502')
      err.status = 502
      throw err
    },
  })
  c2.mod.agentEditor({
    name: '原名称',
    instruction: '原指令',
    trigger: 'change',
    pages: ['p1'],
    enabled: true,
    provider: 'prov1',
    model: 'quill',
  })
  const submit2 = findButtons(c2.boxes[0].footer, '保存代理')[0]
  await assert.rejects(() => submit2.click(), /network 502/)
  assert.equal(c2.aiCalls.length, 1)
  // Mutate the name input node inside the form pair before retrying.
  const findInput = (node) => {
    if (!node || typeof node !== 'object') return null
    if (Array.isArray(node)) return node.map(findInput).find(Boolean) || null
    if (node.tag === 'input' && node.value === '原名称') return node
    return Array.isArray(node.children) ? node.children.map(findInput).find(Boolean) || null : null
  }
  const nameInput = findInput(c2.boxes[0].body)
  assert.ok(nameInput)
  nameInput.value = '改名后重试'
  await submit2.click()
  assert.equal(c2.aiCalls.length, 1)
  assert.match(c2.toasts[0], /上次保存结果未确认/)

  // 2. trigger='manual' creation also sends requestId.
  const m = loadTasksModule()
  m.mod.agentEditor({ name: '手动代理', instruction: '回答问题', trigger: 'manual' })
  const manualSubmit = findButtons(m.boxes[0].footer, '保存代理')[0]
  await manualSubmit.click()
  assert.equal(m.aiCalls.length, 1)
  assert.equal(m.aiCalls[0].payload.trigger, 'manual')
  assert.ok(m.aiCalls[0].payload.requestId)

  // 3. Editing an existing agent omits requestId and sends optimistic expectedVersion.
  const e = loadTasksModule()
  e.mod.agentEditor({
    id: 'existing_1',
    version: 'ver_1',
    next: 1800000000000,
    enabled: false,
    name: '已有代理',
    instruction: '原指令',
    trigger: 'change',
    pages: ['p1'],
    provider: 'prov1',
    model: 'quill',
  })
  const editSubmit = findButtons(e.boxes[0].footer, '保存代理')[0]
  await editSubmit.click()
  assert.equal(e.aiCalls.length, 1)
  assert.equal(e.aiCalls[0].payload.requestId, undefined)
  assert.equal(e.aiCalls[0].payload.expectedVersion, 'ver_1')
})
