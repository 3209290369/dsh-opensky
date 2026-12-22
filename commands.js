// Ported from Opensky 0.9.2 app/commands.js (MIT), adapted for Windows / DSH.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { shortcut, CURSOR_TARGET, markCursorTarget } from './shortcuts.js'
import { effects } from './cost.js'

export const folders = ['desktop', 'downloads', 'documents', 'pictures', 'videos']
export const windowsApps = ['edge', 'word', 'excel', 'vscode', 'whatsapp', 'teams', 'doubao']
export const programs = {
  doubao: ['豆包', 'Doubao.exe'],
  calendar: ['Calendar', 'outlookcal:', 'olk.exe', 'HxOutlook.exe', 'OUTLOOK.EXE', 'Calendar.exe'],
  mail: ['Mail', 'mailto:', 'olk.exe', 'HxOutlook.exe', 'OUTLOOK.EXE'],
  calculator: ['Calculator', 'calc.exe', 'CalculatorApp.exe', 'Calculator.exe'],
  'resume notepad': ['Notepad', 'notepad.exe'],
  notes: ['Notepad', 'notepad.exe'],
  files: ['File Explorer', 'explorer.exe'],
  browser: ['Default browser', 'https://www.google.com', 'chrome.exe', 'msedge.exe', 'firefox.exe', 'chromium.exe', 'brave.exe', 'opera.exe', 'vivaldi.exe', 'arc.exe'],
  settings: ['System Settings', 'ms-settings:', 'SystemSettings.exe'],
  music: ['Music', 'spotify:', 'Microsoft.Media.Player.exe', 'wmplayer.exe'],
  camera: ['Camera', 'microsoft.windows.camera:', 'WindowsCamera.exe'],
  spotify: ['Spotify', 'spotify:'],
  chrome: ['Google Chrome', 'chrome.exe'],
  edge: ['Microsoft Edge', 'msedge.exe'],
  word: ['Microsoft Word', 'WINWORD.EXE'],
  excel: ['Microsoft Excel', 'EXCEL.EXE'],
  vscode: ['Visual Studio Code', 'Code.exe'],
  whatsapp: ['WhatsApp', 'WhatsApp.exe'],
  teams: ['Microsoft Teams', 'ms-teams.exe', 'Teams.exe'],
  slack: ['Slack', 'slack:'],
  textedit: ['Notepad', 'notepad.exe'],
  notepad: ['Notepad', 'notepad.exe'],
}
const appNames = [...new Set([...Object.keys(programs), ...folders, ...windowsApps])]
// Names models often use for the same programs.
const aliases = {
  'notepad.exe': 'notepad', 'calc.exe': 'calculator', calc: 'calculator', '返回记事本': 'resume notepad',
  '記事本': 'notepad', '計算機': 'calculator', '計算器': 'calculator', '返回記事本': 'resume notepad',
  safari: 'browser', 'web browser': 'browser', 'default browser': 'browser',
  'google chrome': 'chrome', 'microsoft edge': 'edge', 'microsoft word': 'word',
  'microsoft excel': 'excel', 'microsoft teams': 'teams', 'visual studio code': 'vscode',
  'vs code': 'vscode', finder: 'files', 'file explorer': 'files',
  'system settings': 'settings', 'system preferences': 'settings',
  'photo booth': 'camera', 'apple music': 'music',
  // Common localized names so policy allow/deny/read-only rules match the
  // executable instead of depending on the (untrusted) window title.
  '记事本': 'notepad', '计算器': 'calculator', '资源管理器': 'files',
  '文件资源管理器': 'files', '设置': 'settings', '浏览器': 'browser',
  '谷歌浏览器': 'chrome', '微软浏览器': 'edge', '相机': 'camera', '音乐': 'music',
}
// "Chrome", "Google Chrome.app" and "Safari" mean listed programs.
export function appName(text) {
  const name = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.app$/, '')
  if (name === '豆包' || name === 'doubao app' || name === '豆包桌面端') return 'doubao'
  return Object.hasOwn(aliases, name) ? aliases[name] : name
}
// Every desktop driver accepts these chords: optional modifiers
// (primary/ctrl/alt/shift/meta/win) then one key — letters, digits, punctuation,
// function keys F1–F24, and the named navigation/editing keys below — or a single
// modifier on its own (e.g. "meta" opens the Start menu).
const keyPattern =
  "(?:f(?:[1-9]|1[0-9]|2[0-4])|insert|printscreen|prtsc|capslock|numlock|scrolllock|pause|menu|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown|[a-z0-9,./=\\[\\]\\-;'`\\\\])"
const modPattern = '(?:primary|ctrl|alt|shift|meta|win)'
const chordPattern = `(?:(?:${modPattern}\\s*\\+\\s*){0,4}${keyPattern}|${modPattern})`
const chordOnly = new RegExp('^' + chordPattern + '$', 'i')
// Models and people spell the same keys many ways. Map every alias onto a
// canonical chord the drivers and chordPattern already accept.
const aliasKeys = {
  control: 'ctrl', ctl: 'ctrl', cmd: 'primary', command: 'primary', win: 'meta', windows: 'meta',
  super: 'meta', os: 'meta', gui: 'meta', option: 'alt', opt: 'alt', return: 'enter',
  cr: 'enter', esc: 'escape', del: 'delete', bs: 'backspace', spacebar: 'space',
  'space bar': 'space', arrowup: 'up', arrow_up: 'up', 'arrow up': 'up', arrowdown: 'down',
  arrow_down: 'down', 'arrow down': 'down', arrowleft: 'left', arrow_left: 'left',
  'arrow left': 'left', arrowright: 'right', arrow_right: 'right', 'arrow right': 'right',
  pgup: 'pageup', page_up: 'pageup', 'page up': 'pageup', prior: 'pageup', pgdn: 'pagedown',
  page_down: 'pagedown', 'page down': 'pagedown', next: 'pagedown', equal: '=', equals: '=', plus: '=',
  minus: '-', dash: '-', hyphen: '-', comma: ',', period: '.', dot: '.', slash: '/',
  '>': 'shift+.', greaterthan: 'shift+.', 'greater than': 'shift+.', '<': 'shift+,', lessthan: 'shift+,', 'less than': 'shift+,',
  forwardslash: '/', bracketleft: '[', leftbracket: '[', bracketright: ']', rightbracket: ']',
  ins: 'insert', prtsc: 'printscreen', prtscn: 'printscreen', 'print screen': 'printscreen',
  caps: 'capslock', 'caps lock': 'capslock', 'num lock': 'numlock', brk: 'pause', break: 'pause',
  'scroll lock': 'scrolllock', apps: 'menu', contextmenu: 'menu',
  'windows key': 'meta', 'win key': 'meta', 'start key': 'meta', start: 'meta', superkey: 'meta',
}
// A shortcut like "win+r" means the Windows key (meta); "meta" alone is a valid press.
// Empty components stay in the result so chordOnly and the drivers reject
// "+delete", "ctrl++a" and "ctrl+enter+" instead of dropping them.
const modifierNames = new Set(['primary', 'ctrl', 'alt', 'shift', 'meta'])
export function normalizeShortcut(value) {
  const base = value.toLowerCase().replace(/\s+/g, ' ').trim().replace(/\s*\+\s*/g, '+')
  // "ctrl++" / "ctrl+shift++" is common shortcut notation for the plus key;
  // turn the trailing "++" into an explicit "plus" token instead of rejecting it.
  const chord = base.endsWith('++') ? `${base.slice(0, -1)}plus` : base
  const out = []
  for (const rawPart of chord.split('+')) {
    const expanded = Object.hasOwn(aliasKeys, rawPart) ? aliasKeys[rawPart] : rawPart
    for (const part of expanded.split('+')) {
      // `<` / `>` expand to Shift+, / Shift+. and command/control can map to
      // different modifier names for the same physical key — collapse an
      // already-present modifier family (primary == ctrl) instead of sending
      // the same key twice (e.g. "ctrl+primary+a" -> "ctrl+a").
      const modFamily = (p) => (p === 'primary' ? 'ctrl' : p)
      if (modifierNames.has(part) && out.some((p) => modifierNames.has(p) && modFamily(p) === modFamily(part))) continue
      out.push(part)
    }
  }
  return out.join('+')
}

// Workflows also accept these prefixes but their values are case-sensitive.
export function withoutCommandPrefix(input) {
  return input
    .replace(/^(?:hey,?\s+)?open\s*sky,?\s+/i, '')
    .replace(/^(?:please,?\s+)?(?:can|could)\s+you\s+/i, '')
    .replace(/^please,?\s+/i, '')
}
function spoken(input) {
  const text = input.trim().toLowerCase().replace(/[.!?]+$/, '').trim().replace(/\s+/g, ' ')
  return withoutCommandPrefix(text).replace(/,? please$/, '')
}
export const chineseCommands = (language = 'auto') => ['auto', 'zh', 'zh-Hans', 'zh-Hant'].includes(language)
const arrows = { 左: 'left', 右: 'right', 上: 'up', 下: 'down' }

export function local(input, language, platform = process.platform) {
  const typed = /^type ([\s\S]+)$/i.exec(input.trimStart())
  if (typed && typed[1].trim()) return { action: 'type', text: typed[1] }
  const label = /^label ([\s\S]+)$/i.exec(input.trim())
  if (label) return { action: 'label', text: label[1], x: 500, y: 400 }
  if (chineseCommands(language)) {
    if (/^(?:打开|打開|开启|開啟) *(?:Google +)?Chrome[。！.!]?$/i.test(input.trim()))
      return { action: 'open', text: 'chrome' }
    const app = /^(?:打开|打開|开启|開啟) *(记事本|記事本|计算器|計算器|計算機|notepad(?:\.exe)?|calc(?:\.exe)?|calculator)[。！.!]?$/i.exec(input.trim())
    if (app) return { action: 'open', text: appName(app[1]) }
    if (/^(?:返回|切回|回到) *(?:原来的|原來的)?(?:记事本|記事本)[。！.!]?$/.test(input.trim()))
      return { action: 'open', text: 'resume notepad' }
    const arrow = /^按下?(?:向)?([左右上下])[键鍵][。！.!]?$/.exec(input.trim())
    if (arrow) return { action: 'press', text: arrows[arrow[1]] }
  }
  const text = spoken(input)
  if (text === 'resume notepad') return { action: 'open', text }
  // "Open up Safari", "open the calculator app" and "open my pictures folder".
  const open = /^open (?:up )?(?:(?:my|the) )?([a-z ]+?(?:\.exe)?)(?: (app|folder))?$/.exec(text)
  if (open) {
    const name = appName(open[1])
    const kind = open[2]
    if (
      (kind !== 'app' && folders.includes(name)) ||
      (kind !== 'folder' && (Object.hasOwn(programs, name) || (platform === 'win32' && windowsApps.includes(name))))
    )
      return { action: 'open', text: name }
  }
  const step = shortcut(text, platform)
  if (step) return step
  // Keep punctuation keys (press primary+.) intact and accept key aliases.
  const key = /^press ([\s\S]+)$/i
  const spaced = input.trim().replace(/\s+/g, ' ')
  for (const candidate of [input.trim(), withoutCommandPrefix(spaced), text]) {
    const chord = key.exec(candidate)
    if (!chord) continue
    const press = normalizeShortcut(chord[1])
    if (chordOnly.test(press)) return { action: 'press', text: press }
  }
  // Plain local "click" deliberately targets whatever is under the user's
  // current pointer; mark it internally so model-supplied targetless clicks can
  // still be rejected by validate().
  if (text === 'click') return markCursorTarget({ action: 'click' })
  const record = /^record (\d+)(?: seconds?)?$/.exec(text)
  if (record) return { action: 'record', seconds: +record[1] }
  return quickCommand(input, language)
}

// Only exact, single navigation commands can bypass the model path.
export function navigation(step) {
  return (
    step?.action === 'scroll' ||
    step?.action === 'open' ||
    (step?.action === 'press' &&
      /^(?:primary\+[0-9tfl=-]|ctrl\+(?:shift\+)?tab|pageup|pagedown|left|right|up|down)$/.test(step.text))
  )
}

// Resolve a short follow-up only after a successful local scroll. Never infer
// clicks, target coordinates, or a direction from a model's previous actions.
export class LocalCommands {
  constructor(now = () => performance.now()) {
    this.now = now
    this.previous = null
  }
  reset() {
    this.previous = null
  }
  match(input, language) {
    const step = this.peek(input, language)
    this.reset()
    return step
  }
  // The same answer, without using up the follow-up.
  peek(input, language = 'auto') {
    const { previous } = this
    if (
      previous &&
      this.now() - previous.at < 15000 &&
      (/^(?:a little more|a bit more|scroll a little more)$/.test(spoken(input)) ||
        (chineseCommands(language) && /^(?:再滚动一点|再滾動一點|再捲動一點)[。！？.!?]?$/.test(input.trim())))
    )
      return { action: 'scroll', dy: previous.direction * 200 }
    return local(input, language)
  }
  completed(step) {
    if (step.action === 'scroll' && step.dy) this.previous = { at: this.now(), direction: Math.sign(step.dy) }
  }
}

// ---- multilingual quick phrases (scroll up/down, open calculator/browser) ----
// Ported from Opensky app/languages.js quickCommand.
let phraseBook
try {
  phraseBook = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./phrases.json', import.meta.url)), 'utf8'))
} catch {
  phraseBook = {}
}
function normalizePhrase(text) {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/[\u064B-\u0652\u0640]/gu, '')
    .replace(/\s+/gu, ' ')
    .trimEnd()
    .replace(/[。.!！?？؟۔।።]+$/u, '')
    .trim()
}
const phraseMap = new Map()
for (const row of Object.values(phraseBook)) {
  for (const command of ['up', 'down', 'calculator', 'browser']) {
    if (!row?.[command]) continue
    for (const text of [row[command]].flat()) {
      const key = normalizePhrase(text)
      if (key && !phraseMap.has(key)) phraseMap.set(key, command)
    }
  }
}
export function quickCommand(text) {
  const hit = phraseMap.get(normalizePhrase(text))
  if (!hit) return undefined
  if (hit === 'up' || hit === 'down') return { action: 'scroll', dy: hit === 'up' ? -600 : 600 }
  return { action: 'open', text: hit }
}

export const actions = [
  'open', 'move', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'press', 'type', 'setValue',
  'label', 'box', 'line', 'copy_region', 'zoom', 'zoomTo', 'get_state', 'record', 'wait', 'waitFor', 'ocr',
]
export const maxSteps = 8
const number = { type: 'number', minimum: 0, maximum: 1000 }
export const tool = {
  type: 'function',
  name: 'desktop',
  description: `Perform 1–${maxSteps} ordered actions per call, including waits. All positions and dimensions use 0 to 1000 on each axis. Inspect the new screen before the next batch. For small text/controls, read-only actions "zoom" (x,y,w,h region) and "zoomTo" (text = control name or id = numbered control; magnifies that control with padding) return an enlarged crop; "get_state" returns the foreground window, live focus (CDP/UIA with source and confidence) and a compact actionable-control summary. Read-only zoom/zoomTo/get_state never change the screen or the bound observation_id.`,
  parameters: {
    type: 'object',
    required: ['steps'],
    properties: {
      observation_id: { type: 'string', description: 'Optional live Observation ID binding this call to a specific screenshot/observation.' },
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: maxSteps,
        items: {
          type: 'object',
          required: ['action', 'effect'],
          properties: {
            action: { type: 'string', enum: actions },
            x: { ...number, description: 'click/move/drag start: position x. zoom: region left edge (0–1000); if w/h are omitted, x,y is the CENTER of a default 420x320 zoom box.' },
            y: { ...number, description: 'click/move/drag start: position y. zoom: region top edge (0–1000); if w/h are omitted, x,y is the CENTER of a default 420x320 zoom box.' },
            w: { ...number, description: 'box/line/copy_region/zoom: region width on the 0–1000 grid (zoom requires > 0 unless using the x,y center shortcut). drag: END x coordinate (not width).' },
            h: { ...number, description: 'box/line/copy_region/zoom: region height on the 0–1000 grid (zoom requires > 0 unless using the x,y center shortcut). drag: END y coordinate (not height).' },
            id: { type: 'integer', minimum: 1, maximum: 60, description: 'click/double_click/right_click: numbered control id from the latest screenshot or Numbered controls line; setValue: numbered id of an editable field (background ValuePattern fill); zoomTo: numbered control id to magnify (read-only)' },
            token: { type: 'string', description: 'click: element token {eN_M} from the latest Named controls list; bound to one observation and rejected when stale.' },
            browser_ref: { type: 'string', description: 'Browser DOM element ref like b1_3 from the latest "Browser DOM (CDP)" line. Only when the foreground Chromium page has a CDP lane; click/double_click/right_click/type. Bound to the latest screenshot and rejected when stale.' },
            window: {
              type: 'object',
              description: 'Optional target-window binding for this step: verify this window still exists, is visible and is the foreground window before acting (HWND + PID + title + rect). Give {"hwnd":"123"} or {"pid":123,"title":"豆包"}; a plain string/number is also accepted (numeric = hwnd, other = title substring). If the window closed, was hidden, or another window took foreground, the batch stops with WindowTargetLost / WindowTargetChanged and nothing is clicked.',
              properties: {
                hwnd: { type: 'string', description: 'Window handle (HWND) from the latest screenshot/tool result' },
                pid: { type: 'integer', description: 'Process id of the target window' },
                title: { type: 'string', description: 'Window title or substring (case-insensitive)' },
              },
              additionalProperties: false,
            },
            expect: {
              type: 'object',
              description: 'waitFor: condition to wait for',
              properties: {
                text: { type: 'string', description: 'UI Automation control name to wait for' },
                role: { type: 'string', description: 'optional control role, e.g. button/edit' },
                state: { type: 'string', enum: ['appear', 'disappear'], description: 'text condition (default appear)' },
                title: { type: 'string', description: 'foreground window title substring' },
                change: { type: 'boolean', description: 'true: wait until the screen/region visibly changes' },
                stable: { type: 'boolean', description: 'true: wait until two consecutive frames are identical' },
                ocr: { type: 'boolean', description: 'allow OCR fallback for text when UIA is sparse' },
              },
            },
            timeoutMs: { type: 'number', description: 'waitFor timeout 50–20000 ms (default 3000)' },
            intervalMs: { type: 'number', description: 'waitFor poll interval 50–1000 ms (default 180)' },
            text: {
              type: 'string',
              description:
                'Literal typing, label, shortcut or app name: ' + appNames.join(', ') + '; zoomTo: exact/partial control name to magnify (read-only)',
            },
            dy: { type: 'integer', description: 'Scroll amount. Positive down.' },
            seconds: { type: 'number', description: 'record: recording length 1–15 s. wait: how long to wait 0–15 s (default 0.4)' },
            repeat: { type: 'integer', description: 'press: repeat count 1–20' },
            hold: { type: 'integer', description: 'press: hold each key down for this many ms (0–2000)' },
            effect: {
              type: 'string',
              enum: effects,
              description:
                'What this step itself causes. pay: buys, books or orders. delete: removes anything. send: sends, posts, publishes or shares. move: moves or renames files. run: runs a command. agree: accepts terms, installs or grants access. Otherwise none. dsh-opensky asks the person first.',
            },
          },
        },
      },
    },
  },
}

// Normalize a step's optional "window" target into {hwnd?, pid?, title?}.
// Accepts {hwnd,pid,title}, a numeric hwnd (number/string) or a title string.
export function normalizeWindowTarget(value, at = 'window') {
  const fail = (msg) => { throw Error(`Invalid window at ${at}: ${msg}`) }
  // Windows HWND must fit a signed 64-bit integer (the host parses it with Int64.Parse).
  const MAX_HWND = 9223372036854775807n
  const validHwnd = (raw) => {
    const s = String(raw).trim()
    if (!/^[1-9]\d*$/.test(s)) return null
    try {
      const n = BigInt(s)
      if (n <= 0n || n > MAX_HWND) return null
    } catch { return null }
    return s
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) fail('hwnd must be a positive integer')
    const h = validHwnd(value)
    if (!h) fail('hwnd is out of range')
    return { hwnd: h }
  }
  if (typeof value === 'string') {
    const t = value.trim()
    if (!t) fail('expected a non-empty title, hwnd or {hwnd,pid,title} object')
    if (/^\d+$/.test(t)) {
      const h = validHwnd(t)
      if (!h) fail('hwnd must be a positive 64-bit integer without leading zeros')
      return { hwnd: h }
    }
    if (t.length > 200) fail('title is too long')
    return { title: t }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected {hwnd,pid,title}, a hwnd or a window title')
  const out = {}
  if (value.hwnd !== undefined && value.hwnd !== null && String(value.hwnd).trim() !== '') {
    const h = validHwnd(value.hwnd)
    if (!h) fail('hwnd must be a positive 64-bit integer without leading zeros')
    out.hwnd = h
  }
  if (value.pid !== undefined && value.pid !== null) {
    const rawPid = value.pid
    const pid = typeof rawPid === 'number'
      ? rawPid
      : (typeof rawPid === 'string' && /^[1-9]\d*$/.test(rawPid.trim()) ? Number(rawPid) : NaN)
    if (!Number.isInteger(pid) || pid <= 0 || pid > 2147483647) fail('pid must be a positive integer')
    out.pid = pid
  }
  if (value.title !== undefined && value.title !== null) {
    if (typeof value.title !== 'string') fail('title must be a string')
    const t = value.title.trim()
    if (!t) fail('title must not be empty')
    if (t.length > 200) fail('title is too long')
    out.title = t
  }
  if (!out.hwnd && !out.pid && !out.title) fail('provide at least one of hwnd, pid or title')
  return out
}

// Validation mirrors Opensky validate(): whole batch is checked before the first step runs.
export function validate(steps, { allowInternalItem = false } = {}) {
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps) throw Error(`Expected 1–${maxSteps} actions`)
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    const at = `step ${i + 1}${s?.action ? ` (${s.action})` : ''}`
    if (!s || !actions.includes(s.action)) throw Error(`Unsupported action at step ${i + 1}: "${s?.action}"`)
    if (s.item !== undefined && !allowInternalItem)
      throw Error(`Invalid item at ${at}: internal control data is not accepted from tool input`)
    const { action: a, x, y, w, h } = s
    if (typeof s.text === 'number') s.text = String(s.text)
    if (s.text !== undefined && (typeof s.text !== 'string' || s.text.length > 5000))
      throw Error(`Invalid text at ${at}: "text" must be a string`)
    // `type` with browser_text targets a DOM field; empty text means "clear
    // the field" (the CDP typeRef path selects all and presses Backspace).
    const browserFieldType = a === 'type' && (
      typeof s.browser_text === 'string' || typeof s.browserText === 'string' ||
      typeof s.browser_ref === 'string' || typeof s.browserRef === 'string'
    )
    if (['open', 'type', 'press', 'label'].includes(a)
      && (typeof s.text !== 'string' || (!browserFieldType && !s.text.trim())))
      throw Error(`Invalid text at ${at}: this action needs a non-empty "text" string`)
    if (a === 'setValue' && typeof s.text !== 'string')
      throw Error(`Invalid text at ${at}: setValue needs a "text" string (empty clears the field)`)
    if (a === 'type' && s.text.length > 5000) throw Error(`Invalid text at ${at}: too long`)
    if (a === 'open') {
      const raw = s.text.trim()
      if (/^https?:\/\//i.test(raw)) {
        // The URL is opened through `cmd /c start "" "<url>"`; quotes or
        // control characters could break out of the quoting.
        if (/[\u0000-\u001f\u007f"]/.test(raw)) throw Error('Invalid URL: quotes and control characters are not allowed')
        s.text = raw
      }
      else if (/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(raw)) {
        // Non-executable paths are opened through `cmd /c start "" "<path>"`;
        // quotes or control characters could break out of the quoting.
        if (/[\u0000-\u001f\u007f"]/.test(raw)) throw Error('Invalid path: quotes and control characters are not allowed')
        s.text = raw
      }
      else {
        const name = appName(raw)
        if (!appNames.includes(name))
          throw Error(`Unsupported app: "${raw}". Use one of: ${appNames.join(', ')} — or an http(s) URL.`)
        s.text = name
      }
    }
    if (a === 'press') {
      s.text = normalizeShortcut(s.text)
      if (!chordOnly.test(s.text))
        throw Error('Unsupported shortcut: "' + s.text + '" — use e.g. "primary+a", "ctrl+l", "win+r", "alt+f4", "f5", "enter", or a single modifier "win"/"meta"')
    }
    if (s.effect !== undefined && !effects.includes(s.effect)) throw Error('Unsupported effect')
    if (a === 'scroll' && (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000)) throw Error('Invalid scroll amount')
    if (a === 'record' && (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 15)) throw Error('Record 1–15 seconds')
    if (a === 'wait' && s.seconds !== undefined && (!Number.isFinite(s.seconds) || s.seconds < 0 || s.seconds > 15))
      throw Error('Wait 0–15 seconds')
    if (s.id !== undefined) {
      if (!['click', 'double_click', 'right_click', 'setValue', 'zoomTo'].includes(a))
        throw Error(`Invalid id at ${at}: "id" is only valid for click, double_click, right_click, setValue or zoomTo`)
      if (!Number.isInteger(s.id) || s.id < 1 || s.id > 60)
        throw Error(`Invalid control id at ${at}: expected an integer 1–60`)
    }
    if (a === 'setValue' && s.id === undefined && !(allowInternalItem && s.item && typeof s.item === 'object'))
      throw Error(`Invalid id at ${at}: setValue needs the numbered "id" of an editable field`)
    if (s.token !== undefined) {
      if (a !== 'click') throw Error(`Invalid token at ${at}: "token" is only valid for click`)
      if (typeof s.token !== 'string' || !s.token.trim() || s.token.trim().length > 80)
        throw Error(`Invalid element token at ${at}: expected a non-empty token from the latest Named controls list`)
      s.token = s.token.trim()
    }
    const rawBref = s.browser_ref !== undefined ? s.browser_ref : s.browserRef
    if (rawBref !== undefined) {
      if (!['click', 'double_click', 'right_click', 'type'].includes(a))
        throw Error(`Invalid browser_ref at ${at}: "browser_ref" is only valid for click, double_click, right_click or type`)
      if (typeof rawBref !== 'string' || !/^b[A-Za-z0-9_]{1,39}$/.test(rawBref.trim()))
        throw Error(`Invalid browser_ref at ${at}: expected a ref like b1_3 from the latest Browser DOM list`)
      if (s.id !== undefined || s.token !== undefined)
        throw Error(`Invalid browser_ref at ${at}: use either "browser_ref" or "id"/"token", not both`)
      if (s.browser_text !== undefined || s.browserText !== undefined)
        throw Error(`Invalid browser_ref at ${at}: use either "browser_ref" or "browser_text", not both`)
      s.browser_ref = rawBref.trim()
      if (s.browserRef !== undefined) s.browserRef = s.browser_ref
    }
    if (s.browser_text !== undefined || s.browserText !== undefined) {
      const bt = s.browser_text !== undefined ? s.browser_text : s.browserText
      if (a !== 'type')
        throw Error(`Invalid browser_text at ${at}: "browser_text" is only valid for type`)
      if (typeof bt !== 'string' || !bt.trim() || bt.trim().length > 120)
        throw Error(`Invalid browser_text at ${at}: expected a non-empty field label from the latest Browser DOM list`)
    }
    if (['click', 'double_click', 'right_click'].includes(a) && s[CURSOR_TARGET] !== true) {
      const hasPoint = x != null || y != null
      const hasText = typeof s.text === 'string' && s.text.trim().length > 0
      const hasId = s.id !== undefined
      const hasToken = s.token !== undefined
      const hasRef = s.browser_ref !== undefined
      if (!hasPoint && !hasText && !hasId && !hasToken && !hasRef)
        throw Error(`Invalid ${a} at ${at}: provide x,y or text or id or token or browser_ref`)
    }
    if (s.window !== undefined) {
      if (a === 'open') throw Error(`Invalid window at ${at}: "open" launches a new window, so it cannot target an existing one`)
      const bindable = ['click', 'double_click', 'right_click', 'drag', 'move', 'scroll', 'press', 'type', 'setValue', 'copy_region']
      if (!bindable.includes(a)) {
        throw Error(`Invalid window at ${at}: "window" binding is only supported on input/read-region actions (${bindable.join(', ')}); "${a}" does not act on the bound window`)
      }
      s.window = normalizeWindowTarget(s.window, at)
    }
    if (a === 'waitFor') {
      const exp = s.expect
      if (!exp || typeof exp !== 'object' || Array.isArray(exp))
        throw Error(`Invalid expect at ${at}: waitFor needs an "expect" object`)
      const hasText = typeof exp.text === 'string' && exp.text.trim().length > 0
      const hasTitle = typeof exp.title === 'string' && exp.title.trim().length > 0
      const hasChange = exp.change === true
      const hasStable = exp.stable === true
      if (exp.change !== undefined && typeof exp.change !== 'boolean') throw Error(`Invalid expect.change at ${at}`)
      if (exp.stable !== undefined && typeof exp.stable !== 'boolean') throw Error(`Invalid expect.stable at ${at}`)
      if (exp.ocr !== undefined && typeof exp.ocr !== 'boolean') throw Error(`Invalid expect.ocr at ${at}`)
      if (exp.role !== undefined && (typeof exp.role !== 'string' || !exp.role.trim()))
        throw Error(`Invalid expect.role at ${at}`)
      if (exp.state !== undefined && !['appear', 'disappear'].includes(exp.state))
        throw Error(`Invalid expect.state at ${at}: use "appear" or "disappear"`)
      if (exp.text !== undefined && (typeof exp.text !== 'string' || exp.text.length > 500))
        throw Error(`Invalid expect.text at ${at}`)
      if (exp.title !== undefined && (typeof exp.title !== 'string' || exp.title.length > 500))
        throw Error(`Invalid expect.title at ${at}`)
      if (!hasText && !hasTitle && !hasChange && !hasStable)
        throw Error(`Invalid expect at ${at}: provide at least one of text, title, change:true, stable:true`)
      if (hasChange) {
        const region = [x, y, w, h]
        const supplied = region.filter((v) => v !== undefined && v !== null).length
        if (supplied > 0) {
          if (supplied !== 4 || !region.every((n) => typeof n === 'number' && Number.isFinite(n)))
            throw Error(`Invalid waitFor region at ${at}: provide numeric x, y, w and h together`)
          if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1000 || y + h > 1000)
            throw Error(`Invalid waitFor region at ${at}: x,y,w,h must be a positive region inside the 0–1000 grid`)
        }
      }
      const timeoutMs = s.timeoutMs ?? exp.timeoutMs
      if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 50 || timeoutMs > 20000))
        throw Error('waitFor timeoutMs must be 50–20000 ms')
      const intervalMs = s.intervalMs ?? exp.intervalMs
      if (intervalMs !== undefined && (!Number.isFinite(intervalMs) || intervalMs < 50 || intervalMs > 1000))
        throw Error('waitFor intervalMs must be 50–1000 ms')
    }
    if (a === 'zoom') {
      let zx = x, zy = y, zw = w, zh = h
      const hasPoint = Number.isFinite(zx) && Number.isFinite(zy)
      if (zw == null && zh == null) {
        if (!hasPoint) throw Error(`Invalid zoom at ${at}: provide a region x,y,w,h or a center point x,y`)
        zw = 420; zh = 320
        zx = Math.max(0, Math.min(1000 - zw, zx - zw / 2))
        zy = Math.max(0, Math.min(1000 - zh, zy - zh / 2))
      } else {
        if (zx == null) zx = 0
        if (zy == null) zy = 0
      }
      if (![zx, zy].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
        throw Error(`Invalid zoom position at ${at}`)
      if (![zw, zh].every((n) => Number.isFinite(n) && n > 0) || zx + zw > 1000 || zy + zh > 1000)
        throw Error(`Invalid zoom region at ${at}: x,y,w,h must fit inside the 0–1000 grid`)
      s.x = Math.round(zx); s.y = Math.round(zy); s.w = Math.round(zw); s.h = Math.round(zh)
      // Rounding .5 upwards can push the rounded region one grid unit past 1000.
      if (s.x + s.w > 1000) s.w = 1000 - s.x
      if (s.y + s.h > 1000) s.h = 1000 - s.y
      if (s.w <= 0 || s.h <= 0) throw Error(`Invalid zoom region at ${at}: region is too small`)
    }
    if (a === 'zoomTo') {
      const hasLabel = typeof s.text === 'string' && s.text.trim().length > 0
      const hasId = Number.isInteger(s.id) && s.id >= 1 && s.id <= 60
      if (!hasLabel && !hasId) throw Error(`Invalid zoomTo at ${at}: provide "text" (control name) or "id" (numbered control)`)
    }
    if (a === 'get_state') { /* read-only: generic field validation still applies below */ }
    if (s.repeat !== undefined && (a !== 'press' || !Number.isInteger(s.repeat) || s.repeat < 1 || s.repeat > 20))
      throw Error('Invalid repeat')
    if (s.hold !== undefined && (a !== 'press' || !Number.isFinite(s.hold) || s.hold < 0 || s.hold > 2000))
      throw Error('Invalid hold')
    if (a === 'drag' && ((!Number.isFinite(x) || !Number.isFinite(y)) || (!Number.isFinite(w) || !Number.isFinite(h) || w < 0 || w > 1000 || h < 0 || h > 1000)))
      throw Error('Invalid drag target')
    if (['move', 'label', 'line', 'box', 'copy_region'].includes(a) || x != null || y != null) {
      if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000)) throw Error('Invalid position')
    }
    if (
      ['box', 'line', 'copy_region'].includes(a) &&
      (![w, h].every((n) => Number.isFinite(n) && n > 0) || x + w > 1000 || y + h > 1000)
    )
      throw Error('Invalid region')
  }
  const zooms = steps.filter((s) => s.action === 'zoom' || s.action === 'zoomTo').length
  if (zooms > 1) throw Error('Use at most one zoom/zoomTo action per batch')
  return steps
}

export { appNames, chordOnly }