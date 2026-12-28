// Skins are a preference of this browser. A separate key prevents ordinary
// saves in an older tab from restoring its previous skin over another tab's.
const key = 'boundless-skin'
const palettes = [
  ['pine', '雾松', 'Pine'],
  ['paper', '宣纸', 'Rice paper'],
  ['ocean', '晴海', 'Ocean'],
  ['iris', '星野', 'Starlight'],
  ['apricot', '杏暮', 'Apricot'],
  ['graphite', '石墨', 'Graphite'],
] as const
type Skin = typeof palettes[number][0] | ''
let started = false
let nextPicker = 0

function selected(value: string | null | undefined): Skin {
  return palettes.find(([id]) => id === value)?.[0] ?? ''
}

function paint(skin: Skin) {
  const root = document.documentElement
  if (skin) root.dataset.skin = skin
  else delete root.dataset.skin
  for (const panel of document.querySelectorAll<HTMLElement>('.skin-chooser')) {
    syncPicker(panel, skin)
  }
}

function restoreSkin() {
  try {
    paint(selected(localStorage.getItem(key)))
  } catch { /* Ignore blocked storage, keep the in-memory choice. */ }
}

export function startSkin() {
  if (started) return
  started = true
  restoreSkin()
  // The team shell can be visible before the editor reads its preferences.
  // Use only global appearance here, never another workspace's document state.
  const root = document.documentElement
  if (root.dataset.skin) {
    try {
      const pref = JSON.parse(localStorage.getItem('boundless-appearance') || '{}')
      if (pref?.theme === 'light' || pref?.theme === 'dark') root.dataset.theme = pref.theme
      if (pref?.theme === 'system') root.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
      if (pref?.highContrast === true) root.dataset.contrast = 'high'
    } catch { /* The normal editor initialization still applies. */ }
  }
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) restoreSkin()
  })
  window.addEventListener('pageshow', event => { if (event.persisted) restoreSkin() })
}

function chooseSkin(skin: Skin) {
  paint(skin)
  try {
    if (skin) localStorage.setItem(key, skin)
    else localStorage.removeItem(key)
  } catch { /* The choice still works in this document. */ }
}

function syncPicker(panel: HTMLElement, skin: Skin) {
  for (const input of panel.querySelectorAll<HTMLInputElement>('input[type=radio]')) {
    input.checked = input.value === skin
  }
  const reset = panel.querySelector<HTMLButtonElement>('.skin-reset')!
  const english = panel.lang === 'en'
  reset.textContent = skin ? (english ? 'Reset to default' : '恢复默认') : (english ? 'Default' : '默认')
  reset.setAttribute('aria-disabled', String(!skin))
}

// Share one accessible chooser between Team preferences and the local menu.
// Palette swatches use the same CSS properties as the document itself.
export function skinPicker(english: boolean): HTMLElement {
  const panel = document.createElement('div')
  panel.className = 'skin-chooser'
  panel.lang = english ? 'en' : 'zh-CN'
  const title = document.createElement('div')
  title.className = 'skin-heading'
  const name = 'skin-choice-' + ++nextPicker
  const heading = document.createElement('span')
  heading.id = name
  heading.textContent = english ? 'Page skin' : '页面皮肤'
  const reset = document.createElement('button')
  reset.type = 'button'
  reset.className = 'skin-reset'
  reset.addEventListener('click', () => {
    if (reset.getAttribute('aria-disabled') !== 'true') chooseSkin('')
  })
  title.append(heading, reset)
  const list = document.createElement('div')
  list.className = 'skin-options'
  list.setAttribute('role', 'radiogroup')
  list.setAttribute('aria-labelledby', name)
  for (const [id, zh, en] of palettes) {
    const label = document.createElement('label')
    label.className = 'skin-choice'
    const radio = document.createElement('input')
    radio.type = 'radio'
    radio.name = name
    radio.value = id
    radio.addEventListener('change', () => { if (radio.checked) chooseSkin(id) })
    const sample = document.createElement('span')
    sample.className = 'skin-swatch'
    sample.dataset.palette = id
    sample.setAttribute('aria-hidden', 'true')
    const text = document.createElement('span')
    text.className = 'skin-name'
    text.textContent = english ? en : zh
    label.append(radio, sample, text)
    list.append(label)
  }
  panel.append(title, list)
  syncPicker(panel, selected(document.documentElement.dataset.skin))
  return panel
}
