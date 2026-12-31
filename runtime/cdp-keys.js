// CDP keyboard/shortcut helpers: chord-to-key-definition mapping, browser-chrome
// shortcut classification and DOM shortcut-hint normalization.
import { normalizeShortcut, chordOnly } from '../commands.js'

export function buildKeyDef(chord) {
  const parts = normalizeShortcut(chord).split('+')
  // Keep empty components: filtering them would silently turn malformed
  // chords like "ctrl++a" or "+delete" into valid ctrl+a / delete shortcuts.
  if (!parts.length || parts.some((p) => !p)) return null
  let modifiers = 0
  const mods = new Set()
  for (const p of parts.slice(0, -1)) {
    if (p === 'ctrl' || p === 'primary') { modifiers |= 2; mods.add('ctrl') }
    else if (p === 'alt') { modifiers |= 1; mods.add('alt') }
    else if (p === 'shift') { modifiers |= 8; mods.add('shift') }
    else if (p === 'meta' || p === 'win') { modifiers |= 4; mods.add('meta') }
    else return null
  }
  const key = parts[parts.length - 1]
  const named = {
    enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r', raw: true },
    tab: { key: 'Tab', code: 'Tab', vk: 9, raw: true },
    escape: { key: 'Escape', code: 'Escape', vk: 27, raw: true },
    backspace: { key: 'Backspace', code: 'Backspace', vk: 8, raw: true },
    delete: { key: 'Delete', code: 'Delete', vk: 46, raw: true },
    space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
    left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37, raw: true },
    up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38, raw: true },
    right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39, raw: true },
    down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40, raw: true },
    home: { key: 'Home', code: 'Home', vk: 36, raw: true },
    end: { key: 'End', code: 'End', vk: 35, raw: true },
    pageup: { key: 'PageUp', code: 'PageUp', vk: 33, raw: true },
    pagedown: { key: 'PageDown', code: 'PageDown', vk: 34, raw: true },
  }
  let def = named[key]
  if (!def) {
    if (/^[a-z]$/.test(key)) {
      const upper = mods.has('shift')
      def = { key: upper ? key.toUpperCase() : key, code: 'Key' + key.toUpperCase(), vk: key.toUpperCase().charCodeAt(0), text: upper ? key.toUpperCase() : key }
    } else if (/^[0-9]$/.test(key)) {
      const shifted = ')!@#$%^&*('['0123456789'.indexOf(key)]
      const up = mods.has('shift')
      def = { key: up ? shifted : key, code: 'Digit' + key, vk: key.charCodeAt(0), text: up ? shifted : key }
    } else if (key === ',') { const up = mods.has('shift'); def = { key: up ? '<' : ',', code: 'Comma', vk: 188, text: up ? '<' : ',' } }
    else if (key === '.') { const up = mods.has('shift'); def = { key: up ? '>' : '.', code: 'Period', vk: 190, text: up ? '>' : '.' } }
    else if (key === '/') { const up = mods.has('shift'); def = { key: up ? '?' : '/', code: 'Slash', vk: 191, text: up ? '?' : '/' } }
    else if (key === '-') { const up = mods.has('shift'); def = { key: up ? '_' : '-', code: 'Minus', vk: 189, text: up ? '_' : '-' } }
    else if (key === '=') { const up = mods.has('shift'); def = { key: up ? '+' : '=', code: 'Equal', vk: 187, text: up ? '+' : '=' } }
    else return null
  }
  return { ...def, modifiers }
}

// Browser chrome shortcuts must be handled by the OS keyboard lane, not the page.
export function isBrowserChromeChord(chord) {
  const s = normalizeShortcut(chord).replace(/(^|\+)primary(?=\+|$)/g, '$1ctrl')
  // Window-level keys: CDP only reaches the page renderer, so these must stay
  // on the OS keyboard lane or Chrome/Edge/Firefox will never see them.
  if (/^(?:win|meta)\+/.test(s)) return true
  if (/^alt\+(?:f4|f|e|v|space|tab|left|right|home|d|shift\+tab)$/.test(s)) return true
  // Browser chrome shortcuts: Ctrl+(Shift+)PageUp/PageDown switch or move tabs.
  if (/^ctrl\+(?:l|t|w|n|shift\+t|shift\+w|shift\+n|r|shift\+r|tab|shift\+tab|f|k|d|h|j|p|s|u|g|o|0|shift\+o|shift\+b|shift\+s|shift\+p|shift\+i|shift\+k|shift\+m|shift\+delete|1|2|3|4|5|6|7|8|9|shift\+c|shift\+j|f4|(?:shift\+)?pageup|(?:shift\+)?pagedown|shift\+escape)$/.test(s)) return true
  if (/^ctrl\+(?:shift\+)?[+=-]$/.test(s)) return true
  if (/^(?:f1|f3|f5|f6|f7|f10|f11|f12)$/.test(s)) return true
  return false
}

// Convert DOM shortcut hints (aria-keyshortcuts and title "Save (Ctrl+S)"
// suffixes) into bounded registry candidates. Only explicit chords with a
// modifier (or F-keys) are accepted; single-letter hints are never executed.
export function normalizeDomShortcutCandidates(list = []) {
  const out = []
  const seen = new Set()
  const format = (chord) => {
    const parts = chord.split('+')
    if (parts.length < 2) return chord.toUpperCase()
    const mods = new Set(parts.slice(0, -1))
    const key = parts[parts.length - 1]
    const counts = []
    const names = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', win: 'Win', meta: 'Meta' }
    for (const m of ['ctrl', 'alt', 'shift', 'win', 'meta']) {
      if (mods.has(m)) counts.push(names[m])
    }
    if (mods.has('primary') && !mods.has('ctrl')) counts.unshift('Ctrl')
    const finalKey = /^[a-z]$/.test(key) ? key.toUpperCase() : key
    return [...counts, finalKey].join('+')
  }
  for (const item of Array.isArray(list) ? list : []) {
    const use = String(item?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 72)
    if (!use) continue
    const role = String(item?.role ?? 'dom').replace(/\s+/g, ' ').trim().slice(0, 24) || 'dom'
    const rawTokens = []
    const aria = String(item?.aria ?? '').trim()
    if (aria) {
      const compact = aria.replace(/\s*\+\s*/g, '+')
      for (const tok of compact.split(/\s+/)) if (tok) rawTokens.push(tok)
    }
    const hint = String(item?.hint ?? '').trim()
    if (hint) rawTokens.push(hint)
    for (const raw of rawTokens) {
      const chord = normalizeShortcut(raw).replace(/(^|\+)primary(?=\+|$)/g, '$1ctrl')
      if (!chord || !chordOnly.test(chord)) continue
      if (!chord.includes('+') && !/^f(?:[1-9]|1[0-9]|2[0-4])$/.test(chord)) continue
      if (seen.has(chord)) continue
      seen.add(chord)
      out.push({ keys: format(chord), use, role, source: 'dom' })
      if (out.length >= 80) return out
    }
  }
  return out
}
