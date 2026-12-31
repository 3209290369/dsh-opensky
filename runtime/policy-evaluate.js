// Step-level policy evaluation for app allow/deny lists, modes, URLs and open targets.
import { appName } from '../commands.js'
import { isOpenPath } from '../cost.js'
import { OBSERVE_ACTIONS, normalizeSecurityConfig } from './policy-config.js'
import {
  URL_BROWSERS, appDisplayName, baseName, isHostApp, matchToken, matchesApp,
  patternTokens, programAliases, secureWindowReason,
} from './policy-identity.js'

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

  // Window controls are evaluated against their TARGET window in the engine
  // handler (synthetic action window_control_target): activating Notepad while
  // DSH is foreground must work, while closing DSH itself is still blocked.
  if (action === 'window_control') {
    return { allowed: true, ask: false, mode: 'auto', host: isHostApp(app), app: appNameShown }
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
