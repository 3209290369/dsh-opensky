// Password / sensitive-field detection, safe display names and password-safe keys.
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
