// Shortcut registry schema constants and intent/chord/use text cleaners.
import { normalizeShortcut, chordOnly } from '../commands.js'

export const REGISTRY_VERSION = 1
export const DEFAULT_REGISTRY_TTL_MS = 14 * 24 * 60 * 60 * 1000
export const REGISTRY_FILE = 'shortcut-registry.json'
export const OVERRIDES_FILE = 'shortcut-overrides.json'
export const MAX_ENTRIES_PER_APP = 120

export function normalizeIntentKey(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/[-_/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[。.!！?？,，;；:：]+$/g, '')
    .trim()
}

export function cleanIntentDisplay(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, ' ')
  return /^[A-Za-z0-9 _./+-]+$/.test(s) ? s.toLowerCase() : s
}

export function cleanChord(raw) {
  const norm = normalizeShortcut(String(raw ?? ''))
  if (!norm || norm.length > 36 || !chordOnly.test(norm)) return ''
  return norm
}

export function cleanScannedChord(raw) {
  const norm = normalizeShortcut(String(raw ?? ''))
  if (!norm || norm.length > 36) return ''
  return norm
}

export function cleanUse(raw) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (!s || s.length > 72 || /[;\r\n]/.test(s)) return ''
  return s
}