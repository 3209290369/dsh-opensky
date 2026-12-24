// App-level security policy for dsh-opensky.
// Hard blocks (always on): password/secure fields are never typed into, and
// UAC/lock/logon/secure desktops are never operated automatically. The host UI
// (DeepSeek Harness itself) is also protected so the model cannot click its own
// approval/chat controls; `open` is still allowed there so a task can switch to
// the target application.
// Optional config: allowedApps, denyApps, appPolicies (readonly | ask | auto).
import { programs, appName } from './commands.js'
import { isOpenPath } from './cost.js'

export const APP_MODES = ['readonly', 'ask', 'auto']
// Actions that do not change the target application. A readonly app policy
// permits only these. (move/scroll/click/type/press/... are all mutating.)
export const OBSERVE_ACTIONS = new Set(['wait', 'waitFor', 'ocr', 'label', 'box', 'line', 'zoom', 'zoomTo', 'copy_region', 'get_state'])

const SECURE_EXES = new Set([
  'consent.exe', 'logonui.exe', 'lockapp.exe', 'winlogon.exe',
  'credentialui.exe', 'authui.exe', 'securityhealthui.exe',
])
const HOST_EXES = new Set(['deepseek harness.exe', 'deepseek-harness.exe', 'dsh.exe', 'dsh-desktop.exe'])
const HOST_STEMS = new Set(['deepseek harness', 'deepseek-harness', 'dsh', 'dsh-desktop'])
// Candidate browser targets used only when the system default browser cannot
// be resolved. URL opens match the real default browser when known; when it is
// unknown, denyApps fails closed while specific-browser allowlists stay strict.
const URL_BROWSERS = [
  'browser', 'chrome', 'chrome.exe', 'edge', 'msedge', 'msedge.exe',
  'firefox', 'firefox.exe', 'chromium', 'chromium.exe', 'brave', 'brave.exe',
  'opera', 'opera.exe', 'vivaldi', 'vivaldi.exe', 'arc', 'arc.exe',
]

// Exact labels whose raw Name is safe to echo for a sensitive field.
const KNOWN_PASSWORD_LABEL = /^(?:password|passwd|pwd|密码|密碼|口令|passcode|pin|text input)$/i
// Broader detection for editable fields whose visible label/placeholder still
// names a password (e.g. "请输入密码", "Confirm password", "Password input").
// A password field switched to "show password" can report IsPassword=false,
// so relying only on the exact label used to miss it.
const PASSWORD_LABEL = /password|passwd|\bpwd\b|passcode|\bpin\b|密码|密碼|口令|验证码|校验码|动态码|安全码|\botp\b|\bcvv\b|\bcvc\b|one[- ]?time|(?:verification|security)[- ]?code|card\s*number|credit\s*card|银行卡|信用卡|卡号/i
const PASSWORD_AID = /pass(?:word|wd|code)|\bpwd\b|密码|密碼|otp|onetime|one[- ]?time|verification|securitycode|cvv|cvc|cardnum|cardnumber|creditcard|验证码/i

export const SENSITIVE_FIELD_MESSAGE =
  'SensitiveFieldRefused: password / sensitive fields cannot be typed into automatically. Clicking to focus is allowed, but ask the user to enter the secret manually.'

function strList(value) {
  const list = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(/[,\n]/) : [])
  return list.map((v) => String(v ?? '').trim()).filter(Boolean)
}

function strMap(value) {
  const out = Object.create(null)
  if (!value || typeof value !== 'object') return out
  for (const [rawKey, rawMode] of Object.entries(value)) {
    const key = String(rawKey ?? '').trim()
    const mode = String(rawMode ?? '').trim().toLowerCase()
    if (key && APP_MODES.includes(mode)) out[key] = mode
  }
  return out
}

const normalizedPolicies = new WeakSet()
const wildcardCache = new Map()
const patternTokenCache = new Map()
const CACHE_LIMIT = 256

// Accept { security: {...}, allowedApps, denyApps, appPolicies } or an already
// normalized policy object. Nested security overrides top-level keys.
export function normalizeSecurityConfig(raw = {}) {
  if (raw && typeof raw === 'object' && normalizedPolicies.has(raw)) return raw
  const base = raw && typeof raw === 'object' ? raw : {}
  const nested = base.security && typeof base.security === 'object' && !Array.isArray(base.security)
    ? base.security
    : {}
  const merged = { ...base, ...nested }
  const appPolicies = { ...strMap(base.appPolicies), ...strMap(nested.appPolicies) }
  const policy = {
    allowedApps: strList(merged.allowedApps),
    denyApps: strList(merged.denyApps),
    appPolicies,
  }
  normalizedPolicies.add(policy)
  return policy
}

function baseName(p) {
  return String(p || '').trim().split(/[\\/]/).pop() || ''
}

function details(app) {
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
function matchToken(pattern, value) {
  if (!pattern || !value) return false
  if (pattern.includes('*') || pattern.includes('?')) return wildcardRegExp(pattern).test(value)
  return String(value).toLowerCase() === pattern.toLowerCase()
}

function programAliases(alias) {
  return Object.hasOwn(programs, alias) && Array.isArray(programs[alias]) ? programs[alias] : []
}

// Expand a configured pattern through the built-in friendly alias table
// (e.g. "豆包" -> doubao -> Doubao.exe), so friendly names still work without
// trusting whatever text happens to be in the foreground window title.
function patternTokens(patternRaw) {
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

export function isSensitiveControl(obj) {
  if (!obj || typeof obj !== 'object') return false
  if (obj.isPassword === true || obj.sensitive === true) return true
  const role = String(obj.role || '').toLowerCase()
  if (/password|securetext|axsecure/.test(role)) return true
  // A whole document/editor node can be named after its file or page title
  // ("password.txt", "How to reset password - Chrome"). Only input-like roles
  // use the visible-label heuristic; real password documents still report
  // IsPassword/sensitive directly.
  if ((role === 'edit' || role === 'textbox' || role === 'combobox' || role === 'custom') &&
      (PASSWORD_LABEL.test(String(obj.name || '').trim()) || PASSWORD_AID.test(String(obj.automationId || '')))) {
    return true
  }
  return false
}

// Broader check for the focused-field metadata recorded in a workflow
// observation (name/label/placeholder/automationId + DOM type). Kept here next
// to isSensitiveControl so the two sensitive-field rules stay in sync.
export function isSensitiveFocusField(field) {
  if (!field || typeof field !== 'object') return false
  if (field.sensitive === true || field.isPassword === true) return true
  const role = String(field.role || '').toLowerCase()
  const type = String(field.type || field.inputType || '').toLowerCase()
  if (role === 'password' || type === 'password' || /securetext|axsecure/.test(role)) return true
  const label = `${field.name || ''} ${field.label || ''} ${field.placeholder || ''}`.replace(/\s+/g, ' ')
  const aid = String(field.automationId || field.automation_id || '')
  return PASSWORD_LABEL.test(label) || PASSWORD_LABEL.test(aid) || PASSWORD_AID.test(aid)
}

// Never echo a sensitive field's raw UIA Name (it could hold a typed value in a
// custom control). Keep a known label word when it is safe, otherwise use a
// generic placeholder. Always append the "input blocked" marker.
export function safeControlName(obj) {
  const raw = String(obj?.name ?? '').replace(/\s+/g, ' ').trim()
  if (!isSensitiveControl(obj)) return raw.slice(0, 96)
  const base = raw.replace(/\s*\[(?:password field|sensitive)[^\]]*\]\s*$/i, '').trim()
  const shown = KNOWN_PASSWORD_LABEL.test(base) ? base : 'Password field'
  return `${shown} [password field - input blocked]`.slice(0, 96)
}

export function normalizeChord(text) {
  return String(text || '').toLowerCase().replace(/\s+/g, '').replace(/^primary(?=\+)/, 'ctrl')
}

// If the focused control is a password field, only harmless navigation keys
// are allowed; text entry, paste and submit keys are refused.
const SAFE_PASSWORD_KEYS = new Set([
  'escape', 'tab', 'shift+tab', 'left', 'right', 'up', 'down',
  'home', 'end', 'pageup', 'pagedown', 'alt+tab', 'meta+tab', 'win+tab',
])
export function isSafePasswordKey(text) {
  return SAFE_PASSWORD_KEYS.has(normalizeChord(text))
}

function block(code, message, extra = {}) {
  return { allowed: false, code, message, ask: false, mode: 'blocked', ...extra }
}

function openTargets(step, defaultBrowser = '') {
  const raw = String(step?.text ?? '').trim()
  if (!raw) return []
  const isUrl = /^https?:\/\//i.test(raw)
  const alias = appName(raw)
  const mapped = programAliases(alias)
  // A URL's last path segment is not the application that will open it. Match
  // URL opens against the generic browser alias plus the real default browser
  // when the host knows it; never infer a browser from the URL text itself.
  const browserTokens = []
  const browserExe = baseName(String(defaultBrowser || '').trim())
  if (browserExe) {
    browserTokens.push(browserExe)
    browserTokens.push(/\.exe$/i.test(browserExe) ? browserExe.replace(/\.exe$/i, '') : `${browserExe}.exe`)
  }
  const values = isUrl ? [raw, 'browser', ...browserTokens] : [raw, alias, baseName(raw), ...mapped]
  const out = []
  for (const v of values) {
    const s = String(v || '').trim()
    if (!s) continue
    out.push(s)
    // Let allowedApps/denyApps entries like "cmd.exe" match `open cmd" too.
    if (!/\.exe$/i.test(s) && !/[\\/]/.test(s) && !/^https?:\/\//i.test(s)) out.push(`${s}.exe`)
  }
  return [...new Set(out)]
}

function evaluateOpen(policy, step, currentApp) {
  const raw = String(step?.text ?? '').trim()
  if (!raw) return block('APP_POLICY_BLOCKED', 'AppPolicyBlocked: open requires a target application or URL.')
  const isUrl = /^https?:\/\//i.test(raw)
  const defaultBrowser = String(currentApp?.defaultBrowser ?? '').trim()
  const targets = openTargets(step, defaultBrowser)
  const targetMatches = (pat) => patternTokens(pat).some((token) => targets.some((v) => matchToken(token, v)))
  // When the system default browser could not be detected, fail closed for URL
  // opens that deny any URL-capable browser. Specific-browser allowlists stay
  // strict because `targets` only contains the generic `browser` token.
  const unknownBrowserDenied = isUrl && !defaultBrowser
  const denied = policy.denyApps.find((pat) => targetMatches(pat) || (
    unknownBrowserDenied && patternTokens(pat).some((token) => URL_BROWSERS.some((v) => matchToken(token, v)))
  ))
  if (denied) {
    return block('APP_POLICY_BLOCKED', `AppPolicyBlocked: open target "${raw.slice(0, 80)}" is blocked by denyApps ("${denied}").`)
  }
  if (policy.allowedApps.length) {
    const allowed = policy.allowedApps.some((pat) => targetMatches(pat))
    if (!allowed) {
      return block('APP_POLICY_BLOCKED', `AppPolicyBlocked: open target "${raw.slice(0, 80)}" is not in allowedApps (${policy.allowedApps.join(', ')}).`)
    }
  }
  const ask = isOpenPath(raw)
  return {
    allowed: true, ask, mode: ask ? 'ask' : 'auto', host: isHostApp(currentApp), app: appDisplayName(currentApp), target: raw,
  }
}

export function modeForApp(policy, app) {
  for (const [pattern, mode] of Object.entries(policy.appPolicies || {})) {
    if (matchesApp(pattern, app)) return mode
  }
  return 'auto'
}

// Evaluate one step against the foreground app and optional policy. Returns
// { allowed, code?, message?, ask, mode, ... }. Never throws.
export function evaluatePolicy(policyRaw, app, step = {}) {
  const policy = normalizeSecurityConfig(policyRaw || {})
  const action = String(step?.action || '')
  const observeOnly = OBSERVE_ACTIONS.has(action)
  const appNameShown = appDisplayName(app)

  const secure = secureWindowReason(app)
  if (secure) {
    return block('SENSITIVE_WINDOW_BLOCKED', `SensitiveWindowBlocked: ${secure}. Automated input is blocked on UAC, lock/logon and secure desktops.`)
  }

  if (isHostApp(app)) {
    if (action === 'open') return evaluateOpen(policy, step, app)
    if (observeOnly) return { allowed: true, ask: false, mode: 'auto', host: true, app: appNameShown }
    return block(
      'SENSITIVE_WINDOW_BLOCKED',
      `SensitiveWindowBlocked: "${appNameShown}" is DeepSeek Harness itself. Interacting with the host UI is blocked to protect its approval/chat controls; use open to switch to another application.`,
      { recoverable: true },
    )
  }

  if (action === 'open') return evaluateOpen(policy, step, app)

  if (policy.denyApps.some((pat) => matchesApp(pat, app))) {
    return block('APP_POLICY_BLOCKED', `AppPolicyBlocked: "${appNameShown}" is listed in denyApps.`)
  }
  if (policy.allowedApps.length && !policy.allowedApps.some((pat) => matchesApp(pat, app))) {
    return block('APP_POLICY_BLOCKED', `AppPolicyBlocked: "${appNameShown}" is not in allowedApps (${policy.allowedApps.join(', ')}).`)
  }

  const mode = modeForApp(policy, app)
  if (mode === 'readonly' && !observeOnly) {
    return block(
      'APP_READONLY',
      `AppPolicyBlocked: "${appNameShown}" is configured read-only; only observe actions (${[...OBSERVE_ACTIONS].join(', ')}) are allowed.`,
    )
  }
  return {
    allowed: true,
    ask: mode === 'ask' && !observeOnly,
    mode,
    host: false,
    app: appNameShown,
  }
}
