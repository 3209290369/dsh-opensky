// Shortcut intent syntax helpers: chord detection and shortcut control subcommands.
import { normalizeShortcut, chordOnly } from '../commands.js'

const NAMED_KEY = /^(?:enter|tab|escape|space|backspace|delete|insert|home|end|left|right|up|down|pageup|pagedown|printscreen|prtsc|capslock|numlock|scrolllock|pause|menu|meta|win|ctrl|alt|shift|f(?:[1-9]|1[0-9]|2[0-4]))$/i

export function looksLikeChord(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return false
  const norm = normalizeShortcut(text)
  if (!norm || !chordOnly.test(norm)) return false
  if (text.includes('+')) return true
  return text.length === 1 || NAMED_KEY.test(text)
}

export function parseShortcutControl(rest) {
  const body = String(rest || '').trim()
  if (!body || /^(?:list|ls|列出|列表)$/i.test(body)) return { op: 'shortcut-control', control: 'list' }
  const resolve = /^(?:resolve|find|lookup|查询|查找|解析)\s+([\s\S]+)$/i.exec(body)
  if (resolve) return { op: 'shortcut-control', control: 'resolve', query: resolve[1].trim() }
  const forget = /^(?:forget|remove|delete|忘记|删除)\s+([\s\S]+)$/i.exec(body)
  if (forget) {
    let arg = forget[1].trim()
    let scope = 'app'
    const scopeMatch = /^(?:global|全局)\s+([\s\S]+)$/i.exec(arg)
    if (scopeMatch) { scope = 'global'; arg = scopeMatch[1].trim() }
    return { op: 'shortcut-control', control: 'forget', scope, intent: arg }
  }
  const learn = /^(?:learn|set|学习|教会|教)\s+([\s\S]+)$/i.exec(body)
  if (learn) {
    let arg = learn[1].trim()
    let scope = 'app'
    let focus = 'any'
    const scopeMatch = /^(?:global|全局)\s+([\s\S]+)$/i.exec(arg)
    if (scopeMatch) { scope = 'global'; arg = scopeMatch[1].trim() }
    arg = arg.replace(/\s+--(?:not-text|notext)\b/gi, (m) => { focus = 'not-text'; return '' })
    arg = arg.replace(/\s+--(?:not-password|nopassword)\b/gi, (m) => { focus = 'not-password'; return '' })
    arg = arg.trim()
    // Find the earliest trailing segment that normalizes to a valid chord;
    // this allows multi-word intents ("save as") and spaced chords ("ctrl + s").
    const tokens = arg.split(/\s+/).filter(Boolean)
    let intent = arg
    let rawChord = ''
    let chord = ''
    let valid = false
    for (let i = 1; i < tokens.length; i++) {
      const candidateRaw = tokens.slice(i).join(' ')
      const candidate = normalizeShortcut(candidateRaw)
      if (candidate && chordOnly.test(candidate)) {
        intent = tokens.slice(0, i).join(' ')
        rawChord = candidateRaw
        chord = candidate
        valid = true
        break
      }
    }
    if (!valid) {
      const m = /^(.+?)\s+(\S+)$/.exec(arg)
      if (m) { intent = m[1].trim(); rawChord = m[2].trim(); chord = normalizeShortcut(rawChord) }
      else { intent = arg; rawChord = ''; chord = '' }
    }
    return { op: 'shortcut-control', control: 'learn', scope, focus, intent, chord, rawChord, ...(valid ? {} : { invalid: true }) }
  }
  return { op: 'shortcut-control', control: 'unknown', body }
}
