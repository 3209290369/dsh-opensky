// App identity matching (exe/path only): alias expansion, pattern caches and wildcard tokens.
import { programs, appName } from '../commands.js'

// Candidate browser targets used only when the system default browser cannot
// be resolved. URL opens match the real default browser when known; when it is
// unknown, denyApps fails closed while specific-browser allowlists stay strict.
export const URL_BROWSERS = [
  'browser', 'chrome', 'chrome.exe', 'edge', 'msedge', 'msedge.exe',
  'firefox', 'firefox.exe', 'chromium', 'chromium.exe', 'brave', 'brave.exe',
  'opera', 'opera.exe', 'vivaldi', 'vivaldi.exe', 'arc', 'arc.exe',
]

const wildcardCache = new Map()
const patternTokenCache = new Map()
const CACHE_LIMIT = 256

export function baseName(p) {
  return String(p || '').trim().split(/[\\/]/).pop() || ''
}

// Normalized identity fields shared by allowlist matching and host/secure checks.
export function details(app) {
  const a = app && typeof app === 'object' ? app : {}
  const exePath = String(a.exePath || a.path || '').trim()
  let exe = String(a.exe || '').trim()
  const procRaw = String(a.process || '').trim()
  // Production host puts the real exe in `exe` and the window class in
  // `process`. Tests / older hosts may only provide an exe-like `process`.
  if (!exe && /\.exe$/i.test(procRaw)) exe = procRaw
  if (!exe) exe = baseName(exePath)
  exe = baseName(exe)
  return {
    exe,
    exeLower: exe.toLowerCase(),
    exePath,
    process: procRaw,
    processLower: procRaw.toLowerCase(),
    title: String(a.title || '').trim(),
    desktopName: String(a.desktopName || a.desktop || '').trim(),
    secureDesktop: a.secureDesktop === true,
    pid: a.pid ?? null,
  }
}

function wildcardRegExp(pattern) {
  const key = String(pattern)
  const cached = wildcardCache.get(key)
  if (cached) return cached
  const escaped = key.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  const re = new RegExp(`^${escaped}$`, 'i')
  if (wildcardCache.size >= CACHE_LIMIT) wildcardCache.clear()
  wildcardCache.set(key, re)
  return re
}

// Exact token/wildcard match against a security-relevant identity field.
// Plain patterns never use substring matching: a window title or path that
// merely contains an allowed name must not satisfy an allowlist.
export function matchToken(pattern, value) {
  if (!pattern || !value) return false
  if (pattern.includes('*') || pattern.includes('?')) return wildcardRegExp(pattern).test(value)
  return String(value).toLowerCase() === pattern.toLowerCase()
}

export function programAliases(alias) {
  return Object.hasOwn(programs, alias) && Array.isArray(programs[alias]) ? programs[alias] : []
}

// Expand a configured pattern through the built-in friendly alias table
// (e.g. "豆包" -> doubao -> Doubao.exe), so friendly names still work without
// trusting whatever text happens to be in the foreground window title.
export function patternTokens(patternRaw) {
  const pattern = String(patternRaw || '').trim()
  if (!pattern) return []
  const cached = patternTokenCache.get(pattern)
  if (cached) return cached
  const out = new Set([pattern])
  const alias = appName(pattern)
  if (alias) out.add(alias)
  for (const value of programAliases(alias)) {
    const s = String(value || '').trim()
    if (!s) continue
    out.add(s)
    // Let an alias/pattern entry like "notepad" match "notepad.exe" too.
    if (!/\.exe$/i.test(s) && !/[\\/:]/.test(s)) out.add(`${s}.exe`)
  }
  const tokens = [...out]
  if (patternTokenCache.size >= CACHE_LIMIT) patternTokenCache.clear()
  patternTokenCache.set(pattern, tokens)
  return tokens
}

export function appDisplayName(app) {
  const d = details(app)
  return d.exe || d.process || d.title || 'unknown app'
}

export function matchesApp(patternRaw, app) {
  const tokens = patternTokens(patternRaw)
  if (!tokens.length) return false
  const d = details(app)
  const stem = d.exeLower.replace(/\.exe$/, '')
  // Only executable identity takes part in security decisions. Title and
  // window class (`d.process`) are app-chosen labels that can be spoofed, so
  // they are intentionally excluded and cannot satisfy allowedApps or change
  // appPolicies/denyApps matching.
  const values = [d.exeLower, stem, d.exePath].filter(Boolean)
  return tokens.some((token) => values.some((v) => matchToken(token, v)))
}