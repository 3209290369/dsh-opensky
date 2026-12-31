// Security policy modes, action classes and config normalization.
export const APP_MODES = ['readonly', 'ask', 'auto']
// Actions that do not change the target application. A readonly app policy
// permits only these. (move/scroll/click/type/press/... are all mutating.)
export const OBSERVE_ACTIONS = new Set(['wait', 'waitFor', 'ocr', 'label', 'box', 'line', 'zoom', 'zoomTo', 'copy_region', 'get_state', 'list_windows'])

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
