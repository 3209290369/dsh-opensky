// App-family classification and human-readable shortcut card description.
import { PROFILES } from './shortcut-profiles.js'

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
