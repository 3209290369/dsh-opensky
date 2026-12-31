// Workflow recording focus gate: reject typing into sensitive focus fields and derive a selector from a focused edit control.
import { isSensitiveControl, isSensitiveFocusField } from '../policy.js'

export function focusFieldSensitive(obs) {
  const field = obs?.focus?.field || obs?.focus || null
  return isSensitiveFocusField(field)
}

export function selectorFromFocusField(field) {
  if (!field || typeof field !== 'object' || focusFieldSensitive({ focus: { field } })) return null
  const sec = { name: field.name, role: field.role, automationId: field.automationId || field.automation_id || '' }
  if (isSensitiveControl(sec)) return null
  const name = String(field.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 96)
  if (!name) return null
  const sel = { name }
  const role = String(field.role ?? '').trim().toLowerCase()
  if (role) sel.role = role.slice(0, 24)
  const aid = String(field.automationId || field.automation_id || '').trim()
  if (aid) sel.automationId = aid.slice(0, 96)
  return sel
}