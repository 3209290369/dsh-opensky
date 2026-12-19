// Ported from Opensky 0.9.2 app/commands.js (MIT), adapted for Windows / DSH.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { shortcut } from './shortcuts.js'
import { effects } from './cost.js'

export const folders = ['desktop', 'downloads', 'documents', 'pictures', 'videos']
export const windowsApps = ['edge', 'word', 'excel', 'vscode', 'whatsapp', 'teams', 'doubao']
export const programs = {
  doubao: ['豆包', 'Doubao.exe'],
  calendar: ['Calendar', 'outlookcal:'],
  mail: ['Mail', 'mailto:'],
  calculator: ['Calculator', 'calc.exe'],
  notes: ['Notes', 'notepad.exe'],
  files: ['Finder', 'explorer.exe'],
  browser: ['Safari', 'https://www.google.com'],
  settings: ['System Settings', 'ms-settings:'],
  music: ['Music', 'spotify:'],
  camera: ['Photo Booth', 'microsoft.windows.camera:'],
  spotify: ['Spotify', 'spotify:'],
  chrome: ['Google Chrome', 'chrome.exe'],
  slack: ['Slack', 'slack:'],
  textedit: ['TextEdit', 'notepad.exe'],
  notepad: ['TextEdit', 'notepad.exe'],
}
const appNames = [...new Set([...Object.keys(programs), ...folders, ...windowsApps])]
// Names models often use for the same programs.
const aliases = {
  safari: 'browser', 'web browser': 'browser', 'default browser': 'browser',
  'google chrome': 'chrome', 'microsoft edge': 'edge', 'microsoft word': 'word',
  'microsoft excel': 'excel', 'microsoft teams': 'teams', 'visual studio code': 'vscode',
  'vs code': 'vscode', finder: 'files', 'file explorer': 'files',
  'system settings': 'settings', 'system preferences': 'settings',
  'photo booth': 'camera', 'apple music': 'music',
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
  page_down: 'pagedown', 'page down': 'pagedown', next: 'pagedown', equal: '=', equals: '=',
  minus: '-', dash: '-', hyphen: '-', comma: ',', period: '.', dot: '.', slash: '/',
  forwardslash: '/', bracketleft: '[', leftbracket: '[', bracketright: ']', rightbracket: ']',
  ins: 'insert', prtsc: 'printscreen', prtscn: 'printscreen', 'print screen': 'printscreen',
  caps: 'capslock', 'caps lock': 'capslock', 'num lock': 'numlock', brk: 'pause', break: 'pause',
  'scroll lock': 'scrolllock', apps: 'menu', contextmenu: 'menu',
  'windows key': 'meta', 'win key': 'meta', 'start key': 'meta', start: 'meta', superkey: 'meta',
}
// A shortcut like "win+r" means the Windows key (meta); "meta" alone is a valid press.
// Empty components stay in the result so chordOnly and the drivers reject
// "+delete", "ctrl++a" and "ctrl+enter+" instead of dropping them.
export function normalizeShortcut(value) {
  return value
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*\+\s*/g, '+')
    .split('+')
    .map((part) => (Object.hasOwn(aliasKeys, part) ? aliasKeys[part] : part))
    .join('+')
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
    const arrow = /^按下?(?:向)?([左右上下])[键鍵][。！.!]?$/.exec(input.trim())
    if (arrow) return { action: 'press', text: arrows[arrow[1]] }
  }
  const text = spoken(input)
  // "Open up Safari", "open the calculator app" and "open my pictures folder".
  const open = /^open (?:up )?(?:(?:my|the) )?([a-z ]+?)(?: (app|folder))?$/.exec(text)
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
  if (text === 'click') return { action: 'click' }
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
  'open', 'move', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'press', 'type',
  'label', 'box', 'line', 'copy_region', 'record', 'wait', 'ocr',
]
export const maxSteps = 8
const number = { type: 'number', minimum: 0, maximum: 1000 }
export const tool = {
  type: 'function',
  name: 'desktop',
  description: `Perform 1–${maxSteps} ordered actions per call, including waits. All positions and dimensions use 0 to 1000 on each axis. Inspect the new screen before the next batch.`,
  parameters: {
    type: 'object',
    required: ['steps'],
    properties: {
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: maxSteps,
        items: {
          type: 'object',
          required: ['action', 'effect'],
          properties: {
            action: { type: 'string', enum: actions },
            x: number, y: number, w: number, h: number,
            text: {
              type: 'string',
              description:
                'Literal typing, label, shortcut or app name: ' + appNames.join(', '),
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

// Validation mirrors Opensky validate(): whole batch is checked before the first step runs.
export function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps) throw Error(`Expected 1–${maxSteps} actions`)
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    const at = `step ${i + 1}${s?.action ? ` (${s.action})` : ''}`
    if (!s || !actions.includes(s.action)) throw Error(`Unsupported action at step ${i + 1}: "${s?.action}"`)
    const { action: a, x, y, w, h } = s
    if (typeof s.text === 'number') s.text = String(s.text)
    if (s.text !== undefined && (typeof s.text !== 'string' || s.text.length > 5000))
      throw Error(`Invalid text at ${at}: "text" must be a string`)
    if (['open', 'type', 'press', 'label'].includes(a) && (typeof s.text !== 'string' || !s.text.trim()))
      throw Error(`Invalid text at ${at}: this action needs a non-empty "text" string`)
    if (a === 'type' && s.text.length > 5000) throw Error(`Invalid text at ${at}: too long`)
    if (a === 'open') {
      const raw = s.text.trim()
      if (/^https?:\/\//i.test(raw)) { s.text = raw }
      else if (/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(raw)) { s.text = raw }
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
    if (s.repeat !== undefined && (a !== 'press' || !Number.isInteger(s.repeat) || s.repeat < 1 || s.repeat > 20))
      throw Error('Invalid repeat')
    if (s.hold !== undefined && (a !== 'press' || !Number.isFinite(s.hold) || s.hold < 0 || s.hold > 2000))
      throw Error('Invalid hold')
    if (a === 'drag' && (![w, h].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000)))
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
  return steps
}

export { appNames, chordOnly }