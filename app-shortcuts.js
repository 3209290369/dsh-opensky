// Per-app shortcut knowledge cards with a short-lived session cache.
// The first time an app is seen, classify it from its window title / class /
// process and build a COMPLETE shortcut card for that app family. The card is
// cached in memory + a temp JSON file (tagged with this DSH pid) and injected
// into every live round so the inner model uses the app's full keyboard
// vocabulary instead of guessing clicks. The cache is cleared 5 minutes after
// the last live session stops and immediately when DSH exits (stale files from
// dead pids are discarded on startup).
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export const SHORTCUT_CACHE_TTL_MS = 5 * 60 * 1000
export const MAX_DYNAMIC_SHORTCUTS = 80
const DYNAMIC_SCAN_RETRY_MS = 60 * 1000

const K = (keys, use) => `${keys}=${use}`
const card = (label, keys) => ({ label, keys })

// Resident shortcut reference: embedded permanently in liveInstructions (system
// prompt) so the most-used keys are always in context, independent of the
// per-app cards and their short-lived cache.
export const RESIDENT_SHORTCUTS = [
  'Chat/IM: Enter=send (never click 发送/Send), Shift+Enter=newline, Esc=stop/close, Ctrl+F=search, Ctrl+A/C/V/X/Z=edit, Ctrl+V pastes images, Win+Shift+S=screenshot, Win+V=clipboard history',
  'Editing: Ctrl+A select all, Ctrl+C/V/X copy/paste/cut, Ctrl+Z/Y undo/redo, Ctrl+S save, Ctrl+F find, Shift+arrows select, Ctrl+Backspace delete word, Home/End line start/end, Ctrl+Home/End doc start/end',
  'Browser: Ctrl+L/Alt+D/F6 address bar, Ctrl+T new tab, Ctrl+W close tab, Ctrl+Shift+T reopen, Ctrl+Tab/Shift+Tab switch tab, Ctrl+1…9 tab N, F5/Ctrl+R reload, Ctrl+Shift+R hard reload, Esc stop, Alt+Left/Right back/forward, Ctrl+F/F3 find, Ctrl+D bookmark, Ctrl+P print, Ctrl+Shift+I devtools, F11 fullscreen',
  'Windows: Win=Start menu (type app name then Enter), Win+R=Run, Win+E=Explorer, Win+I=Settings, Win+D=desktop, Win+Tab=Task View, Win+Left/Right/Up/Down=snap, Win+X=Quick Link, Win+P=project, Alt+Tab/Alt+Shift+Tab switch windows, Alt+F4 close window, Ctrl+Shift+Esc=Task Manager',
  'Dialogs & fields: Enter=confirm/default button, Esc=cancel/close, Tab/Shift+Tab=next/previous field, Space=toggle checkbox, Alt+letter=accelerator, type a path or file name then Enter',
  'Explorer: Win+E, Ctrl+L address bar, Alt+Up parent folder, Alt+Left/Right back/forward, F2 rename, Ctrl+Shift+N new folder, F5 refresh, F3/Ctrl+F search, Ctrl+C/V/X/A/Z, Delete/Shift+Delete, Enter open',
  'Office/editors: Ctrl+B/I/U format, Ctrl+E/L/R/J align, Ctrl+S/F12 save, Ctrl+P print, Ctrl+H replace, F2 rename symbol/cell, Ctrl+1 format cells (Excel), Alt+Enter newline in cell, Ctrl+P quick open (VS Code), Ctrl+Shift+P command palette, Ctrl+` terminal, Ctrl+/ comment',
]
const CHAT = card('chat / IM', [
  K('Enter', 'send message (NEVER click 发送/Send)'),
  K('Shift+Enter', 'newline inside the message'),
  K('Ctrl+Enter / Alt+S', 'also sends in some apps (only if Enter is newline there)'),
  K('Esc', 'stop generating / close popup / cancel search / leave fullscreen'),
  K('Ctrl+A', 'select all text in the input'),
  K('Ctrl+C / Ctrl+V / Ctrl+X', 'copy / paste (Ctrl+V also pastes images & files) / cut'),
  K('Ctrl+Z / Ctrl+Y', 'undo / redo in the input'),
  K('Ctrl+Backspace / Ctrl+Delete', 'delete previous / next word'),
  K('Ctrl+Left / Ctrl+Right', 'move caret by word; add Shift to select'),
  K('Home / End', 'start / end of line; Ctrl+Home/End start/end of message'),
  K('Ctrl+F', 'search inside the conversation'),
  K('Ctrl+N', 'new chat / conversation (typical)'),
  K('Ctrl+Shift+N', 'new group chat / new window in some IM apps'),
  K('Ctrl+Tab / Ctrl+Shift+Tab', 'next / previous chat tab (some IM apps)'),
  K('Ctrl+W', 'close current chat tab/window'),
  K('Ctrl+L / Ctrl+T / F5', 'web chat in a browser: address bar / new tab / reload'),
  K('Up', 'in some IM apps edits your last message'),
  K('Win+Shift+S', 'screenshot to clipboard'),
  K('Win+V', 'clipboard history'),
  K('Alt+F4', 'close the chat window'),
])

const BROWSER = card('web browser', [
  K('Ctrl+L / Alt+D / F6', 'focus address bar → type URL or search → Enter'),
  K('Ctrl+T', 'new tab'),
  K('Ctrl+W', 'close current tab'),
  K('Ctrl+Shift+T', 'reopen last closed tab'),
  K('Ctrl+Tab / Ctrl+Shift+Tab', 'next / previous tab'),
  K('Ctrl+1…Ctrl+9', 'switch to tab 1–9; Ctrl+9 = last tab'),
  K('Ctrl+N / Ctrl+Shift+N', 'new window / incognito window'),
  K('Ctrl+Shift+W', 'close the window'),
  K('F5 / Ctrl+R', 'reload page'),
  K('Ctrl+Shift+R', 'hard reload (ignore cache)'),
  K('Esc', 'stop loading / close find bar / close dialog'),
  K('Alt+Left / Alt+Right', 'back / forward (Backspace also back in Chrome)'),
  K('Ctrl+F', 'find on page; F3 / Shift+F3 next / previous match'),
  K('Ctrl+D', 'bookmark this page'),
  K('Ctrl+H / Ctrl+J', 'history / downloads'),
  K('Ctrl+P', 'print'),
  K('Ctrl+S', 'save page'),
  K('Ctrl+U', 'view page source'),
  K('Ctrl+Plus / Ctrl+Minus / Ctrl+0', 'zoom in / out / reset zoom'),
  K('F11', 'fullscreen toggle'),
  K('Ctrl+Shift+Delete', 'clear browsing data'),
  K('Ctrl+Shift+I / Ctrl+Shift+C / Ctrl+Shift+J', 'devtools / inspect element / console'),
  K('Space / Shift+Space', 'scroll down / up one screen; Home/End top/bottom'),
  K('Tab / Shift+Tab / Enter', 'move through page controls / activate link or button'),
  K('Alt+Home', 'open the home page'),
])

const EXPLORER = card('File Explorer / file dialog', [
  K('Win+E', 'open File Explorer'),
  K('Ctrl+L / Alt+D', 'focus address bar → type path → Enter'),
  K('Alt+Up', 'go to parent folder'),
  K('Alt+Left / Alt+Right', 'back / forward'),
  K('Enter', 'open selected item / confirm (in a file dialog: type name then Enter saves/opens)'),
  K('Backspace', 'go back'),
  K('Esc', 'cancel dialog / close suggestions'),
  K('F2', 'rename selected item'),
  K('Ctrl+Shift+N', 'new folder'),
  K('Ctrl+N / Ctrl+W', 'new window / close window'),
  K('F5', 'refresh'),
  K('F3 / Ctrl+F', 'search in folder / file dialog'),
  K('F6 / Tab', 'cycle between sidebar, file list and fields'),
  K('Ctrl+C / Ctrl+V / Ctrl+X', 'copy / paste / cut files'),
  K('Ctrl+Z / Ctrl+Y', 'undo / redo file operation'),
  K('Ctrl+A', 'select all items'),
  K('Ctrl+click / Shift+click', 'add / range select items'),
  K('Delete / Shift+Delete', 'move to Recycle Bin / delete permanently'),
  K('Home / End', 'first / last item'),
  K('Alt+F4', 'close window'),
  K('Win+Shift+S', 'snip a region to clipboard'),
])

const WORD = card('Word / WPS 文字', [
  K('Ctrl+N / Ctrl+O', 'new / open document'),
  K('Ctrl+S / Ctrl+Shift+S / F12', 'save / save as / save as'),
  K('Ctrl+P', 'print'),
  K('Ctrl+W / Alt+F4', 'close document / quit'),
  K('Ctrl+A / Ctrl+C / Ctrl+V / Ctrl+X', 'select all / copy / paste / cut'),
  K('Ctrl+Z / Ctrl+Y', 'undo / redo'),
  K('Ctrl+F / Ctrl+H', 'find / replace; Esc closes the panel'),
  K('Ctrl+B / Ctrl+I / Ctrl+U', 'bold / italic / underline'),
  K('Ctrl+E / Ctrl+L / Ctrl+R / Ctrl+J', 'center / left / right / justify paragraph'),
  K('Ctrl+Shift+> / Ctrl+Shift+<', 'grow / shrink font size'),
  K('Ctrl+1 / Ctrl+2 / Ctrl+5', 'single / double / 1.5 line spacing'),
  K('Ctrl+Enter', 'page break'),
  K('Ctrl+Home / Ctrl+End', 'start / end of document'),
  K('Home / End / Ctrl+Left / Ctrl+Right', 'line and word navigation; hold Shift to select'),
  K('Shift+Up/Down/Left/Right', 'extend selection'),
  K('Tab / Enter', 'next field / confirm in dialogs'),
  K('F7', 'spell check'),
  K('Alt+F4', 'close window'),
])

const EXCEL = card('Excel / WPS 表格', [
  K('Ctrl+S / F12', 'save / save as'),
  K('Ctrl+A / Ctrl+C / Ctrl+V / Ctrl+X', 'select all / copy / paste / cut'),
  K('Ctrl+Z / Ctrl+Y', 'undo / redo'),
  K('Ctrl+F / Ctrl+H', 'find / replace'),
  K('F2', 'edit the active cell'),
  K('Enter / Tab', 'confirm and move down / move right; Shift+Enter/Tab reverse'),
  K('Alt+Enter', 'new line inside the same cell'),
  K('Ctrl+1', 'format cells dialog'),
  K('Ctrl+Shift+$ / % / #', 'currency / percent / date format'),
  K('Ctrl+Arrow', 'jump to edge of data; add Shift to select the range'),
  K('Ctrl+Space / Shift+Space', 'select entire column / row'),
  K('Ctrl+Home / Ctrl+End', 'go to A1 / last used cell'),
  K('Ctrl+PageUp / Ctrl+PageDown', 'previous / next worksheet'),
  K('Alt+=', 'autosum'),
  K('Ctrl+D / Ctrl+R', 'fill down / fill right'),
  K('Ctrl+;', 'insert today’s date'),
  K('F4', 'toggle absolute/relative references in a formula'),
  K('Ctrl+`', 'show formulas'),
  K('Esc', 'cancel edit / close dialog'),
  K('Ctrl+N / Ctrl+O / Ctrl+P / Ctrl+W', 'new / open / print / close workbook'),
  K('Alt+F4', 'quit'),
])

const POWERPOINT = card('PowerPoint / WPS 演示', [
  K('F5 / Shift+F5', 'start slideshow from beginning / current slide'),
  K('Esc', 'exit slideshow / close dialog'),
  K('Ctrl+M', 'new slide'),
  K('Ctrl+D', 'duplicate selected slide/object'),
  K('Ctrl+S / F12', 'save / save as'),
  K('Ctrl+C / Ctrl+V / Ctrl+X', 'copy / paste / cut'),
  K('Ctrl+Z / Ctrl+Y', 'undo / redo'),
  K('Ctrl+A', 'select all objects'),
  K('Ctrl+F / Ctrl+H', 'find / replace'),
  K('Ctrl+B / Ctrl+I / Ctrl+U', 'bold / italic / underline'),
  K('PageDown / PageUp / Arrow', 'next / previous slide in slideshow'),
  K('Alt+F4', 'quit'),
])

const NOTEPAD = card('Notepad / 写字板', [
  K('Ctrl+N / Ctrl+W', 'new tab / close tab'),
  K('Ctrl+O / Ctrl+S / Ctrl+Shift+S', 'open / save / save as'),
  K('Ctrl+P', 'print'),
  K('Ctrl+A / Ctrl+C / Ctrl+V / Ctrl+X', 'select all / copy / paste / cut'),
  K('Ctrl+Z / Ctrl+Y', 'undo / redo'),
  K('Ctrl+F / F3 / Ctrl+H', 'find / find next / replace'),
  K('Ctrl+G', 'go to line'),
  K('Ctrl+Plus / Ctrl+Minus / Ctrl+0', 'zoom in / out / restore default zoom'),
  K('Ctrl+Backspace / Ctrl+Delete', 'delete previous / next word'),
  K('Home / End / Ctrl+Home / Ctrl+End', 'line / document start and end'),
  K('Shift+Arrow / Shift+Home / Shift+End', 'select text'),
  K('F5', 'insert current time/date (classic Notepad)'),
  K('Alt+F4', 'close window'),
])

const EDITOR = card('code editor (VS Code / Cursor)', [
  K('Ctrl+Shift+P / F1', 'command palette'),
  K('Ctrl+P', 'quick open file'),
  K('Ctrl+S / Ctrl+Shift+S', 'save / save as'),
  K('Ctrl+Z / Ctrl+Y', 'undo / redo'),
  K('Ctrl+C / Ctrl+V / Ctrl+X / Ctrl+A', 'copy / paste / cut / select all'),
  K('Ctrl+F', 'find in file'),
  K('Ctrl+H', 'replace in file'),
  K('F3 / Shift+F3', 'next / previous match'),
  K('Ctrl+D / Ctrl+Shift+L', 'add next occurrence / select all occurrences'),
  K('Ctrl+G', 'go to line'),
  K('Alt+Up / Alt+Down', 'move line up / down'),
  K('Shift+Alt+Up / Shift+Alt+Down', 'copy line up / down'),
  K('Ctrl+Shift+K', 'delete line'),
  K('Ctrl+/', 'toggle line comment'),
  K('Shift+Alt+A', 'toggle block comment'),
  K('F2', 'rename symbol'),
  K('F12 / Alt+F12', 'go to definition / peek definition'),
  K('Ctrl+`', 'toggle integrated terminal'),
  K('Ctrl+B', 'toggle sidebar'),
  K('Ctrl+Shift+E', 'focus Explorer'),
  K('Ctrl+Shift+F', 'search across files'),
  K('Ctrl+Tab / Ctrl+Shift+Tab', 'next / previous editor tab'),
  K('Ctrl+W / Ctrl+Shift+T', 'close tab / reopen closed tab'),
  K('Ctrl+Shift+N / Ctrl+Shift+W', 'new window / close window'),
  K('Alt+Left / Alt+Right', 'navigate back / forward'),
  K('F5 / Shift+F5', 'start / stop debugging'),
  K('Alt+F4', 'quit'),
])

const TERMINAL = card('terminal (Windows Terminal / PowerShell / cmd / bash)', [
  K('Ctrl+Shift+T / Ctrl+Shift+W', 'new tab / close tab'),
  K('Ctrl+Tab / Ctrl+Shift+Tab', 'next / previous tab'),
  K('Ctrl+Shift+N', 'new window (Windows Terminal)'),
  K('Ctrl+Shift+C / Ctrl+Shift+V', 'copy / paste in Windows Terminal'),
  K('Ctrl+C', 'interrupt running command'),
  K('Ctrl+D', 'end input / exit shell'),
  K('Ctrl+L', 'clear the screen'),
  K('Ctrl+R', 'search command history (bash/PowerShell)'),
  K('Tab / Shift+Tab', 'complete path or command'),
  K('Up / Down', 'previous / next command in history'),
  K('Ctrl+A / Ctrl+E', 'start / end of command line'),
  K('Ctrl+U / Ctrl+K', 'delete before / after cursor'),
  K('Ctrl+W', 'delete previous word'),
  K('Ctrl+Left / Ctrl+Right', 'move by word'),
  K('Home / End', 'start / end of line'),
  K('Esc', 'cancel current input (vim) / close popup'),
  K('Alt+F4', 'close terminal window'),
])

const SYSTEM = card('Windows settings / system tools', [
  K('Win', 'Start menu → type app name → Enter'),
  K('Win+I', 'open Windows Settings'),
  K('Win+R', 'Run dialog → type exe / ms-settings: / URL → Enter'),
  K('Win+X', 'Quick Link menu (Device Manager, Terminal, Settings, Shutdown…)'),
  K('Ctrl+Shift+Esc', 'Task Manager'),
  K('Ctrl+F', 'search settings / current page'),
  K('Alt+Left / Alt+Right', 'back / forward'),
  K('Tab / Shift+Tab', 'next / previous field or button'),
  K('Space', 'toggle checkbox / switch'),
  K('Enter', 'confirm default button'),
  K('Esc', 'cancel dialog / close menu'),
  K('Ctrl+A / Ctrl+C / Ctrl+V / Ctrl+X / Ctrl+Z', 'select all / copy / paste / cut / undo'),
  K('Win+D', 'show desktop'),
  K('Alt+Tab / Alt+Shift+Tab', 'switch windows'),
  K('Alt+F4', 'close window'),
])

const GENERIC = card('Windows app (generic)', [
  K('Win', 'Start menu → type app name → Enter'),
  K('Win+R', 'Run dialog → type exe or URL → Enter'),
  K('Win+S / Win+Q', 'Windows Search'),
  K('Win+E', 'File Explorer'),
  K('Win+I', 'Settings'),
  K('Win+D / Win+M', 'show desktop / minimize all'),
  K('Win+Shift+M', 'restore minimized windows'),
  K('Win+Tab', 'Task View (virtual desktops)'),
  K('Win+Left/Right/Up/Down', 'snap or maximize/minimize the active window'),
  K('Win+Shift+Left/Right', 'move window to previous/next monitor'),
  K('Win+Ctrl+D / Win+Ctrl+Left/Right / Win+Ctrl+F4', 'new / switch / close virtual desktop'),
  K('Win+Shift+S', 'snip screenshot to clipboard'),
  K('Win+V', 'clipboard history'),
  K('Win+P', 'projection mode'),
  K('Win+X', 'Quick Link menu'),
  K('Alt+Tab / Alt+Shift+Tab', 'next / previous window'),
  K('Alt+F4', 'close active window'),
  K('Ctrl+Shift+Esc', 'Task Manager'),
  K('Ctrl+Alt+Delete', 'security screen'),
  K('Enter', 'confirm default button / open selected item'),
  K('Esc', 'cancel / close dialog or menu'),
  K('Tab / Shift+Tab', 'next / previous field or control'),
  K('Space', 'toggle checkbox / press focused button'),
  K('Ctrl+A / Ctrl+C / Ctrl+V / Ctrl+X', 'select all / copy / paste / cut'),
  K('Ctrl+Z / Ctrl+Y', 'undo / redo'),
  K('Ctrl+S / Ctrl+F / Ctrl+P', 'save / find / print'),
  K('Home / End / Ctrl+Home / Ctrl+End', 'start / end of line or page'),
  K('PageUp / PageDown', 'scroll one screen up / down'),
  K('F2 / F5', 'rename selected item / refresh'),
  K('Backspace / Delete', 'delete text or selected item'),
])

const PROFILES = {
  chat: CHAT,
  browser: BROWSER,
  explorer: EXPLORER,
  word: WORD,
  excel: EXCEL,
  powerpoint: POWERPOINT,
  notepad: NOTEPAD,
  editor: EDITOR,
  terminal: TERMINAL,
  system: SYSTEM,
  generic: GENERIC,
}

function haystack(app) {
  return `${app?.title || ''} ${app?.process || ''} ${app?.exe || ''} ${app?.exePath || ''} ${app?.id || ''} ${app?.name || ''}`.toLowerCase()
}

// Classify the foreground window into one shortcut profile. Order matters:
// Electron chat apps can share the Chrome widget class, so chat wins first.
export function classifyApp(app) {
  const h = haystack(app)
  const has = (re) => re.test(h)
  // A real browser executable wins over words in the window/tab title. A
  // Chrome page titled "微信网页版" or "QQ邮箱" must still use the browser
  // shortcut card (Ctrl+L/Ctrl+T...), not the chat card (Enter=send).
  const exeBase = String(app?.exe || app?.exePath || app?.path || '').trim().split(/[\\/]/).pop().toLowerCase()
  if (/^(?:chrome|msedge|firefox|brave|opera|chromium|iexplore|360se|qqbrowser|sogouexplorer)\.exe$/.test(exeBase)) return 'browser'
  // Known executables beat words in the window title: editing a Word/Notepad
  // document or opening a folder whose name contains "豆包/微信/Excel" must not
  // hijack that app's shortcut card. Title-only matching stays below for
  // generic wrapper processes that expose no useful exe name.
  if (/^(?:winword|excel|powerpnt|notepad|explorer)\.exe$/.test(exeBase)) {
    return exeBase.startsWith('winword') ? 'word'
      : exeBase.startsWith('excel') ? 'excel'
        : exeBase.startsWith('powerpnt') ? 'powerpoint'
          : exeBase.startsWith('notepad') ? 'notepad' : 'explorer'
  }
  if (/^(?:powershell|pwsh|cmd|windowsterminal|wt)\.exe$/.test(exeBase)) return 'terminal'
  if (/^(?:code|code - insiders|cursor|sublime_text|trae|pycharm64|idea64|webstorm64|notepad\+\+)\.exe$/.test(exeBase)) return 'editor'
  // Word boundaries prevent ordinary titles such as "Time & Language" or
  // "Excellent Notes" from matching "tim" / "excel" and receiving the wrong
  // resident shortcut card.
  if (has(/豆包|doubao|\bwechat\b|微信|weixin|\bqq\b|\btim\b|\btelegram\b|\bwhatsapp\b|\bfeishu\b|飞书|\blark\b|\bdingtalk\b|钉钉|\bslack\b|\bdiscord\b|\bwecom\b|\bwxwork\b|企业微信/)) return 'chat'
  if (has(/\bpowershell\b|\bpwsh\b|cmd\.exe|命令提示符|windows terminal|windowsterminal|终端|\bterminal\b|\bbash\b|\bwsl\b|git bash/)) return 'terminal'
  if (has(/\bvisual studio code\b|\bvs code\b|\bvscode\b|\bsublime\b|\bcursor\b|\btrae\b|\bpycharm\b|\bwebstorm\b|idea64|notepad\+\+/)) return 'editor'
  if (has(/chrome|msedge|microsoft edge|\bedge\b|firefox|brave|opera|浏览器|browser/)) return 'browser'
  if (has(/资源管理器|explorer|此电脑|回收站|file explorer|打开|另存为|save as|open file|选择文件/)) return 'explorer'
  if (has(/记事本|notepad|写字板|wordpad/)) return 'notepad'
  if (has(/\bexcel\b|工作簿|wps表格|\.xlsx?\b/)) return 'excel'
  if (has(/\bpowerpoint\b|powerpnt|\bppt\b|演示文稿|wps演示|\.pptx?\b/)) return 'powerpoint'
  if (has(/\bwinword\b|\bword\b|microsoft word|\bwps\b|\.docx?\b/)) return 'word'
  if (has(/设置|settings|控制面板|control panel|task manager|任务管理器/)) return 'system'
  return 'generic'
}

export function describeShortcutCard(app) {
  const category = classifyApp(app)
  const profile = PROFILES[category] || PROFILES.generic
  const title = String(app?.title || '').trim().split(/\s[-—–]\s/)[0].slice(0, 28)
  const appName = title || String(app?.process || app?.id || '').trim().slice(0, 28) || category
  const text = `${appName} (${category}): ${profile.keys.join('; ')}`
  // Key on category + a stable app identity, never the window title. Prefer
  // the real executable: Electron apps (Doubao/WeChat/Feishu…) and browsers
  // often share one window class such as Chrome_WidgetWin_1, so keying only
  // on `process` would leak one app's dynamically scanned shortcuts into the
  // card of a completely different app.
  const exeFromPath = String(app?.exePath || app?.path || '').trim().split(/[\\/]/).pop() || ''
  const identity = String(app?.exe || exeFromPath || app?.id || app?.process || appName || 'unknown')
  const proc = identity.replace(/[^a-z0-9\u4e00-\u9fff]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'unknown'
  return {
    appKey: `${category}:${proc}`,
    appName,
    category,
    keys: profile.keys,
    text,
  }
}

const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Win', 'Meta']
const SCANNED_KEY_RE = /^(?:f(?:[1-9]|1[0-9]|2[0-4])|delete|enter|escape|tab|space|backspace|home|end|pageup|pagedown|left|right|up|down|insert|printscreen|capslock|numlock|scrolllock|pause|menu|plus|minus|[a-z0-9,./=\[\]\-;'`\\<>])$/i
const NAMED_KEYS = {
  delete: 'Delete', enter: 'Enter', escape: 'Escape', tab: 'Tab', space: 'Space',
  backspace: 'Backspace', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown',
  left: 'Left', right: 'Right', up: 'Up', down: 'Down', insert: 'Insert',
  printscreen: 'PrintScreen', capslock: 'CapsLock', numlock: 'NumLock', scrolllock: 'ScrollLock',
  pause: 'Pause', menu: 'Menu', plus: 'Plus', minus: 'Minus',
}

function cleanScannedKeys(raw) {
  let s = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\s*\+\s*/g, '+')
    .replace(/\b(?:control|ctrl)\b/gi, 'Ctrl')
    .replace(/\bwindows\b/gi, 'Win')
    .replace(/\bwin\b/gi, 'Win')
    .replace(/\balt\b/gi, 'Alt')
    .replace(/\bshift\b/gi, 'Shift')
    .replace(/\bmeta\b/gi, 'Meta')
    .trim()
  // "Ctrl++" is a common accelerator spelling for the plus key.
  if (s.endsWith('++')) s = `${s.slice(0, -1)}plus`
  if (!s || s.length > 36) return ''
  if (/[;\r\n]/.test(s)) return ''
  const parts = s.split('+')
  if (parts.some((p) => !p)) return ''
  if (parts.length === 1) {
    const only = parts[0]
    if (/^F(?:[1-9]|1[0-9]|2[0-4])$/i.test(only)) return only.toUpperCase()
    return ''
  }
  const mods = parts.slice(0, -1)
  const key = parts[parts.length - 1]
  if (!mods.every((m) => MODIFIERS.includes(m))) return ''
  if (new Set(mods).size !== mods.length) return ''
  if (MODIFIERS.includes(key)) return ''
  if (!SCANNED_KEY_RE.test(key)) return ''
  const orderedMods = MODIFIERS.filter((m) => mods.includes(m))
  const finalKey = /^[a-z]$/i.test(key)
    ? key.toUpperCase()
    : (/^f(?:[1-9]|1[0-9]|2[0-4])$/i.test(key) ? key.toUpperCase() : (NAMED_KEYS[key.toLowerCase()] ?? key))
  return [...orderedMods, finalKey].join('+')
}

function cleanScannedUse(raw) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').replace(/;/g, ',').trim()
  return s.length > 72 ? s.slice(0, 72) : s
}

function keyIdentity(keys) {
  const parts = String(keys ?? '').toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean)
    .map((p) => (p === 'control' ? 'ctrl' : p === 'windows' ? 'win' : p))
  const order = { ctrl: 0, alt: 1, shift: 2, win: 3, meta: 4 }
  const mods = parts.filter((p) => Object.hasOwn(order, p)).sort((a, b) => order[a] - order[b])
  const rest = parts.filter((p) => !Object.hasOwn(order, p))
  return [...mods, ...rest].join('+')
}

function baseKeyIdentities(keys) {
  const out = new Set()
  for (const line of Array.isArray(keys) ? keys : []) {
    const raw = String(line)
    // K('Alt+=', use) renders as "Alt+==autosum": the first '=' is part of
    // the chord, not the keys/description delimiter.
    const eq = raw.indexOf('==')
    const left = eq >= 0 ? `${raw.slice(0, eq)}=` : raw.split('=')[0]
    for (const chord of left.split(' / ')) {
      const id = keyIdentity(chord)
      if (id) out.add(id)
    }
  }
  return out
}

export class AppShortcutCache {
  constructor({ dataDir = null, ttlMs = SHORTCUT_CACHE_TTL_MS, now = () => Date.now() } = {}) {
    this.dataDir = dataDir
    this.file = dataDir ? join(dataDir, 'app-shortcuts.cache.json') : null
    this.ttlMs = ttlMs
    this.now = now
    this.entries = new Map()
    this.activeRuns = 0
    this.timer = null
    this.scanning = new Set()
    this.scanFailures = new Map()
    this.scanEpoch = 0
    this.disposed = false
    this.ownerPid = process.pid
    this.load()
    this.onExit = () => this.clear('dsh-exit')
    try { process.once('exit', this.onExit) } catch {}
  }

  load() {
    if (!this.file) return
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'))
      if (data?.pid !== this.ownerPid || !data.entries) {
        this.removeFile() // cache from a previous DSH process: discard on startup
        return
      }
      const profileVersion = PROFILES_Version
      if (data.version !== profileVersion) {
        this.removeFile()
        return
      }
      let dropped = false
      for (const e of data.entries) {
        if (!e?.appKey || !e?.text) { dropped = true; continue }
        if (this.now() - (e.lastUsedAt || 0) > this.ttlMs) { dropped = true; continue }
        if (!e.baseText) e.baseText = String(e.text).split(' | Live UIA shortcuts: ')[0]
        if (!Array.isArray(e.dynamic)) e.dynamic = []
        else {
          const seen = baseKeyIdentities(e.keys)
          const cleanDyn = []
          for (const d of e.dynamic) {
            const keys = cleanScannedKeys(d?.keys)
            const use = cleanScannedUse(d?.use)
            if (!keys || !use) continue
            const id = keyIdentity(keys)
            if (!id || seen.has(id)) continue
            seen.add(id)
            cleanDyn.push({ keys, use, ...(d?.role ? { role: String(d.role).slice(0, 24) } : {}), source: 'uia' })
            if (cleanDyn.length >= MAX_DYNAMIC_SHORTCUTS) break
          }
          e.dynamic = cleanDyn
        }
        e.text = this.composeText(e)
        this.entries.set(e.appKey, e)
      }
      // Expired/invalid entries must not linger in the on-disk cache after a
      // reload: prune them immediately and remove the file when none remain.
      if (dropped) {
        if (this.entries.size) this.persist()
        else this.removeFile()
      }
    } catch {
      this.removeFile()
    }
  }

  persist() {
    if (!this.file || this.disposed) return
    try {
      writeFileSync(this.file, JSON.stringify({ pid: this.ownerPid, version: PROFILES_Version, savedAt: this.now(), entries: [...this.entries.values()] }))
    } catch {}
  }

  removeFile() {
    if (!this.file) return
    try { rmSync(this.file, { force: true }) } catch {}
  }

  composeText(entry) {
    const base = entry?.baseText ?? entry?.text ?? ''
    const dyn = Array.isArray(entry?.dynamic) ? entry.dynamic : []
    if (!dyn.length) return base
    return `${base} | Live UIA shortcuts: ${dyn.map((d) => K(d.keys, d.use)).join('; ')}`
  }

  // Build (first time) or reuse (cached for this session) the app's card.
  // Title changes keep the cached entry and any dynamically scanned shortcuts.
  get(app) {
    const info = describeShortcutCard(app)
    // A disposed cache (profile reload / DSH exit) is terminal: never
    // recreate entries or write the cache file from a late live callback.
    if (this.disposed) return { ...info, baseText: info.text, dynamic: [], dynamicScannedAt: 0, createdAt: 0, lastUsedAt: 0, hits: 0, text: info.text }
    const at = this.now()
    let entry = this.entries.get(info.appKey)
    let created = false
    if (!entry || entry.category !== info.category) {
      entry = { ...info, baseText: info.text, dynamic: [], dynamicScannedAt: 0, createdAt: at, lastUsedAt: at, hits: 0 }
      entry.text = this.composeText(entry)
      this.entries.set(info.appKey, entry)
      created = true
    } else if (entry.baseText !== info.text || entry.appName !== info.appName) {
      // Title changes (browser tabs, document names) refresh the in-memory label
      // but must not rewrite the cache file on every live round.
      entry.appName = info.appName
      entry.keys = info.keys
      entry.baseText = info.text
      entry.text = this.composeText(entry)
    }
    entry.lastUsedAt = at
    entry.hits = (entry.hits || 0) + 1
    if (created) this.persist()
    return entry
  }

  // True until a scan attempt has produced a result for this cached app entry.
  needsDynamicScan(app) {
    if (this.disposed) return false
    const info = describeShortcutCard(app)
    const entry = this.entries.get(info.appKey)
    return !entry || !entry.dynamicScannedAt
  }

  // Reserve the one in-flight scan for an app. Returns null when already
  // scanned, already scanning, backing off, or the cache is disposed.
  beginDynamicScan(app) {
    if (this.disposed) return null
    const info = describeShortcutCard(app)
    if (this.scanning.has(info.appKey)) return null
    const entry = this.entries.get(info.appKey)
    if (entry?.dynamicScannedAt) return null
    const failedAt = this.scanFailures.get(info.appKey) || 0
    if (failedAt && this.now() - failedAt < DYNAMIC_SCAN_RETRY_MS) return null
    this.scanning.add(info.appKey)
    return { key: info.appKey, app, epoch: this.scanEpoch }
  }

  endDynamicScan(key, { failed = true, epoch = null } = {}) {
    if (epoch != null && epoch !== this.scanEpoch) return
    this.scanning.delete(key)
    if (failed) this.scanFailures.set(key, this.now())
  }

  // Merge bounded UIA scan results into the app card: static profile first,
  // then scanned accelerators de-duplicated by normalized chord. Scanned data
  // is persisted in the same temporary cache and cleared with it. A late scan
  // that finishes after clear()/dispose() (or a newer scan reservation) is
  // dropped instead of resurrecting an expired entry or unlocking the new scan.
  mergeDynamic(app, shortcuts = [], scan = null) {
    if (this.disposed) return null
    const info = describeShortcutCard(app)
    if (scan?.epoch != null && scan.epoch !== this.scanEpoch) return null
    if (!this.scanning.has(info.appKey)) return null
    const entry = this.get(app)
    const at = this.now()
    const seen = baseKeyIdentities(entry.keys)
    const merged = []
    for (const existing of Array.isArray(entry.dynamic) ? entry.dynamic : []) {
      const id = keyIdentity(existing?.keys)
      if (!id || seen.has(id)) continue
      seen.add(id)
      merged.push(existing)
    }
    for (const s of Array.isArray(shortcuts) ? shortcuts : []) {
      if (merged.length >= MAX_DYNAMIC_SHORTCUTS) break
      const keys = cleanScannedKeys(s?.keys)
      const use = cleanScannedUse(s?.use)
      if (!keys || !use) continue
      const id = keyIdentity(keys)
      if (!id || seen.has(id)) continue
      seen.add(id)
      merged.push({ keys, use, ...(s?.role ? { role: String(s.role).slice(0, 24) } : {}), source: 'uia' })
    }
    entry.dynamic = merged
    entry.dynamicScannedAt = at
    entry.text = this.composeText(entry)
    entry.lastUsedAt = at
    this.scanning.delete(info.appKey)
    this.scanFailures.delete(info.appKey)
    this.persist()
    return entry
  }

  runStarted() {
    if (this.disposed) return
    this.activeRuns++
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
  }

  runEnded() {
    if (this.disposed) return
    this.activeRuns = Math.max(0, this.activeRuns - 1)
    if (this.activeRuns > 0) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.clear('5min-after-session-stop'), this.ttlMs)
    this.timer.unref?.()
  }

  clear(reason = 'clear') {
    this.scanEpoch += 1
    this.lastClearReason = reason
    this.lastClearedAt = this.now()
    this.entries.clear()
    this.scanning.clear()
    this.scanFailures.clear()
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    this.removeFile()
  }

  dispose() {
    this.disposed = true
    this.clear('dsh-exit')
    try { process.removeListener('exit', this.onExit) } catch {}
  }
}

// Bump when shortcut cards change so an in-session stale cache is rebuilt.
const PROFILES_Version = '6'