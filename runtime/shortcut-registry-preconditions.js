// Shortcut precondition checks: chord validity, IME, app and focus safety, dangerous chords.
import { classifyApp } from '../app-shortcuts.js'
import { cleanChord } from './shortcut-registry-schema.js'

export function checkShortcutPreconditions(record, context = {}) {
  if (!record || typeof record !== 'object') return { ok: false, code: 'NO_RECORD', reason: 'no shortcut record' }
  const chord = cleanChord(record.chord || (Array.isArray(record.chords) ? record.chords[0] : ''))
  if (!chord) return { ok: false, code: 'INVALID_CHORD', reason: 'invalid shortcut chord' }

  if (context.imeComposing === true || context.ime === true) {
    return { ok: false, code: 'IME_COMPOSING', reason: 'IME composition in progress; finish composing text first' }
  }

  const app = context.app || null
  if (app && record.category && record.category !== 'generic' && record.appKey && !String(record.appKey).startsWith('*')) {
    const liveCategory = classifyApp(app)
    if (liveCategory !== 'generic' && liveCategory !== record.category) {
      return {
        ok: false,
        code: 'APP_MISMATCH',
        reason: `shortcut belongs to ${record.category}, foreground app is ${liveCategory}`,
      }
    }
  }

  const field = context.field || context.focus || null
  if (field && typeof field === 'object') {
    const role = String(field.role || field.controlType || '').toLowerCase()
    const editable = field.editable === true || field.isEditable === true || /edit|document|text|search|combobox|memo|input|contenteditable/.test(role)
    const secret = field.isPassword === true || field.sensitive === true || /password|密码/.test(role) || /password|密码/.test(String(field.name || ''))
    const parts = chord.split('+')
    const key = parts[parts.length - 1]
    const hasModifier = parts.length > 1
    const safeFunctionKey = /^f(?:[1-9]|1[0-9]|2[0-4])$/.test(key) || key === 'escape' && !hasModifier
    const mutatingMulti = hasModifier && (
      (['a', 'c', 'v', 'x', 'z', 'y', 'backspace', 'delete'].includes(key) && parts.some((p) => ['ctrl', 'meta', 'alt'].includes(p)))
      || (['enter'].includes(key))
      || (['backspace', 'delete'].includes(key) && parts.includes('shift'))
    )
    const mutatingSingle = !hasModifier && !safeFunctionKey

    if (secret && (mutatingMulti || mutatingSingle)) {
      return { ok: false, code: 'PASSWORD_FIELD', reason: `shortcut ${chord} would edit text in a password field` }
    }
    if (record.focus === 'not-text' && editable) {
      return { ok: false, code: 'FOCUS_TEXT', reason: `shortcut ${chord} targets a non-text context, but a text field has focus` }
    }
    if (record.focus === 'not-password' && secret) {
      return { ok: false, code: 'PASSWORD_FIELD', reason: `shortcut ${chord} targets a non-password context, but a password field has focus` }
    }
    if (editable && (mutatingSingle || mutatingMulti)) {
      return { ok: false, code: 'FOCUS_TEXT', reason: `shortcut ${chord} would mutate text while a text field has focus` }
    }
  }

  const dangerous = record.dangerous === true || ['meta+r', 'ctrl+alt+delete'].includes(chord)
  if (dangerous && context.confirmDangerous !== true && record.source !== 'builtin') {
    return { ok: false, code: 'DANGEROUS_CHORD', reason: `shortcut ${chord} requires explicit confirmation` }
  }
  // Curated packs also carry system-level risky chords only as explicit intents;
  // still surface a stable warning so callers can decide (e.g. `run` approval).
  if (dangerous) return { ok: true, warning: 'DANGEROUS_CHORD' }
  return { ok: true }
}