// Guard get_state helpers: window fingerprint matching, focus provenance lines and last-input fallback.
import { isSensitiveControl } from '../policy.js'

// Compare the foreground window fingerprints reported by the host. A missing
// rect on either side is accepted; any present rect must match exactly.
export function matchesWindow(a, b) {
  return a?.hwnd != null && b?.hwnd != null &&
    ['hwnd', 'pid', 'process', 'className', 'title', 'dpi'].every(k => String(a[k] ?? '') === String(b[k] ?? '')) &&
    ((!a.rect && !b.rect) || (Array.isArray(a.rect) && Array.isArray(b.rect) &&
      a.rect.length === b.rect.length && a.rect.every((v, i) => v === b.rect[i])))
}

// Pick the single Focus: line for get_state and report whether the live focus
// is editable or sensitive so the last-input fallback and sparse-UIA hint can
// be suppressed consistently.
export function describeFocus({ field, app = {}, cdpFocus = null, toStep } = {}) {
  const rawRole = String(field?.role || '').toLowerCase()
  const rawName = String(field?.name || '').trim()
  const rawClass = String(field?.className || '')
  const klassEditable = /Edit|RichEdit|ProseMirror|tiptap|CodeMirror|monaco|Scintilla|contenteditable/i.test(rawClass)
  const isEditable = field?.editable === true || rawRole === 'edit' || rawRole === 'combobox' ||
    ((rawRole === 'document' || rawRole === 'group' || rawRole === 'custom' || rawRole === 'pane') && klassEditable)
  const containerRole = ['document', 'pane', 'group', 'custom', 'window', 'application'].includes(rawRole)
  const titleMatch = rawName && app.title && rawName.toLowerCase() === String(app.title).trim().toLowerCase()
  const containerOnly = !!field && (
    field.containerOnly === true ||
    (containerRole && !isEditable && (!rawName || titleMatch))
  )
  const cdp = cdpFocus && typeof cdpFocus === 'object' ? cdpFocus : null
  const cdpEditable = cdp ? cdp.editable === true : false
  const cdpSensitive = cdp ? (cdp.sensitive === true || isSensitiveControl({ name: cdp.label || '', role: cdp.role || '' })) : false
  let liveEditable = false
  let line
  if (cdp) {
    const cdpNameRaw = String(cdp.label || '').replace(/\s+/g, ' ').trim()
    const cdpName = cdpSensitive ? 'Password field [password field - input blocked]' : (cdpNameRaw || '(unnamed)')
    const cdpKind = cdpEditable
      ? (cdp.contentEditable ? 'contenteditable'
        : (['input', 'textarea'].includes(String(cdp.tag || '').toLowerCase()) ? String(cdp.tag)
          : (cdp.role || cdp.tag || 'element')))
      : String(cdp.role || cdp.tag || 'element')
    const cls = String(cdp.className || '').replace(/\s+/g, ' ').trim().slice(0, 80)
    const clsNote = cls ? ` [class=${cls}]` : ''
    const fnote = cdp.focusedByClass ? ' (focused class)' : ''
    liveEditable = cdpEditable && !cdpSensitive
    line = `Focus: ${cdpSensitive ? '[SENSITIVE] ' : ''}${cdpKind} "${cdpName.slice(0, 80)}"${clsNote}${fnote} (${cdpEditable ? 'editable' : 'not editable'}) [source=cdp, confidence=high]${cdpSensitive ? ' — input blocked; ask the user to type it' : ''}`
  } else if (field && !containerOnly && (field.name || field.role || field.sensitive || field.isPassword)) {
    let at = ''
    const r = field.rect
    if (Array.isArray(r) && r.length >= 4 && r[2] > 0 && r[3] > 0) {
      const c = toStep(r[0] + r[2] / 2, r[1] + r[3] / 2)
      if (!c.clamped) at = ` (${Math.round(c.x)},${Math.round(c.y)})`
    }
    const sensitive = field.sensitive || field.isPassword
    const name = String(field.name || '').trim() || (sensitive ? '(sensitive field)' : '(unnamed)')
    const cls = rawClass.replace(/\s+/g, ' ').trim().slice(0, 80)
    const clsNote = cls ? ` [class=${cls}]` : ''
    liveEditable = isEditable && !sensitive
    const conf = isEditable ? 'high' : 'medium'
    line = `Focus: ${sensitive ? '[SENSITIVE] ' : ''}${field.role || 'control'} "${name.slice(0, 80)}"${at}${clsNote}${isEditable && !sensitive ? ' (editable)' : ''}${sensitive ? ' — input blocked; ask the user to type it' : ''} [source=uia, confidence=${conf}]`
  } else if (field && containerOnly) {
    line = `Focus: none detected (UIA only returned the document container${rawName ? ` "${rawName.slice(0, 80)}"` : ''} — app is likely Electron/Chromium; try CDP / zoomTo / ocr) [source=uia, confidence=low]`
  } else {
    line = 'Focus: no focused editable/text control detected [source=none, confidence=low]'
  }
  const liveSensitive = cdp ? cdpSensitive : !!(field && !containerOnly && (field.sensitive || field.isPassword))
  return { line, liveEditable, liveSensitive }
}

// Recent-action fallback, only when there is no live editable or sensitive
// focus in the same foreground window.
export function formatLastInputLine({ lastInput, now, appHwnd, liveEditable, liveSensitive } = {}) {
  const li = lastInput
  const liFresh = !!li && now - li.at >= 0 && now - li.at <= 10000 &&
    (!li.window || appHwnd == null || String(li.window) === String(appHwnd))
  if (!liFresh || liveEditable || liveSensitive) return null
  const age = ((now - li.at) / 1000).toFixed(1)
  const pos = li.x != null && li.y != null ? ` (${li.x},${li.y})` : ''
  return `Last input target: ${li.role ? `${li.role} ` : ''}"${li.name || '(unnamed)'}"${pos} — from recent ${li.kind} ${age}s ago (not live focus; derived from last action) [source=last-action, confidence=low]`
}