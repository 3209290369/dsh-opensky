// Host detection and secure-desktop / protected-process checks over app identity details.
import { details } from './policy-identity-match.js'

const SECURE_EXES = new Set([
  'consent.exe', 'logonui.exe', 'lockapp.exe', 'winlogon.exe',
  'credentialui.exe', 'authui.exe', 'securityhealthui.exe',
])
const HOST_EXES = new Set(['deepseek harness.exe', 'deepseek-harness.exe', 'dsh.exe', 'dsh-desktop.exe'])
const HOST_STEMS = new Set(['deepseek harness', 'deepseek-harness', 'dsh', 'dsh-desktop'])

export function secureWindowReason(app) {
  if (!app || typeof app !== 'object') return ''
  const d = details(app)
  if (d.secureDesktop) {
    return 'the active desktop is a secure desktop (UAC / lock / logon screen)'
  }
  if (d.desktopName && d.desktopName.toLowerCase() !== 'default') {
    return `the active input desktop is "${d.desktopName}" (UAC / lock / logon screen)`
  }
  if (SECURE_EXES.has(d.exeLower)) return `protected system process "${d.exe}"`
  if (/\.exe$/i.test(d.processLower) && SECURE_EXES.has(d.processLower)) {
    return `protected system process "${d.process}"`
  }
  return ''
}

export function isHostApp(app) {
  if (!app || typeof app !== 'object') return false
  const d = details(app)
  if (HOST_EXES.has(d.exeLower) || HOST_STEMS.has(d.exeLower.replace(/\.exe$/, ''))) return true
  if (d.exePath) {
    const path = d.exePath.toLowerCase().replace(/\\/g, '/')
    if (/(^|\/)deepseek harness(\.exe)?$/.test(path) || /(^|\/)dsh(\.exe)?$/.test(path)) return true
  }
  // Title matching is only a fallback for legacy foreground data with no exe
  // identity at all. A normal app whose window title happens to mention
  // "DeepSeek Harness" (a note, a browser tab, etc.) must not be locked out.
  if (!d.exe && !d.exePath && /\bdeepseek\s+harness\b/i.test(d.title)) return true
  return false
}