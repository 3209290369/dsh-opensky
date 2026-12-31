// Action IR command parser for new local syntax; returns null for legacy paths and never throws on user text.
import { local, withoutCommandPrefix } from '../commands.js'
import { parseShortcutControl, looksLikeChord } from './action-ir-shortcuts.js'

// Parse text into an IR object. Returns null when the input should stay on the
// legacy local/model path. Never throws for arbitrary user text.
export function parseActionCommand(text, { language = 'auto', registry = null, launchIndex = null, platform = process.platform } = {}) {
  const input = String(text ?? '').trim()
  if (!input) return null
  const cleaned = withoutCommandPrefix(input).trim()

  const shortcut = /^(?:shortcut|shortcuts|快捷方式|快捷鍵)(?:\s+([\s\S]+))?$/i.exec(cleaned)
  if (shortcut) {
    if (!registry) return null
    return parseShortcutControl(shortcut[1] || '')
  }

  const find = /^(?:find\s+text|find|查找)\s+([\s\S]+)$/i.exec(cleaned)
  if (find) return { op: 'find', query: find[1].trim() }

  const swap = /^(?:switch|切换到|切换|切到)\s+(?:(?:to|到)\s+)?([\s\S]+)$/i.exec(cleaned)
  if (swap) return { op: 'switch', query: swap[1].trim() }

  const wait = /^(?:wait|等待|等)\s+(\d+(?:\.\d+)?)\s*(ms|毫秒|s|sec|secs|秒)?$/i.exec(cleaned)
  if (wait) {
    const value = Number(wait[1])
    if (!Number.isFinite(value)) return null
    const unit = String(wait[2] || '').toLowerCase()
    let ms
    if (unit === 'ms' || unit === '毫秒') ms = value
    else if (unit) ms = value * 1000
    else ms = value >= 50 ? value : value * 1000
    const rounded = Math.round(ms)
    if (!Number.isFinite(rounded) || rounded <= 0) return { op: 'wait', ms: 0, seconds: 0, invalid: true }
    return { op: 'wait', ms: rounded, seconds: rounded / 1000 }
  }

  const click = /^(?:click|点击|點擊)\s+([\s\S]+)$/i.exec(cleaned)
  if (click) {
    const target = click[1].trim()
    if (!target) return null
    // Legacy "click N" is handled by runCommand before the IR; keep the parser
    // from claiming bare numeric targets even when called directly.
    if (/^\d+$/.test(target)) return null
    if (local(input, language, platform)) return null
    return { op: 'click', target }
  }

  const press = /^(?:press|按下|按)\s+([\s\S]+)$/i.exec(cleaned)
  if (press) {
    const raw = press[1].trim()
    if (!raw || !registry) return null
    if (looksLikeChord(raw)) return null // legacy local() handles real chords
    return { op: 'press', intent: raw }
  }

  const open = /^(?:open|打开|打開|启动|啟動|运行|運行)\s+([\s\S]+)$/i.exec(cleaned)
  if (open && launchIndex) {
    if (local(input, language, platform)) return null
    let target = open[1].trim().replace(/^["']|["']$/g, '')
    target = target.replace(/^(?:the|my)\s+/i, '').replace(/\s+(?:app|应用|應用)$/i, '').trim()
    if (!target || /^[a-z]:[\\/]|^\\\\|^https?:\/\//i.test(target)) return null
    const hit = launchIndex.resolve(target)
    if (!hit) return null
    return { op: 'open', launch: hit }
  }

  return null
}

export function isActionIRSyntax(text, options = {}) {
  return Boolean(parseActionCommand(text, options))
}
