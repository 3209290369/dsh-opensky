// LiveRunner control-line helpers: compact UIA control listing and cached OCR hint.
import { isSensitiveControl, safeControlName } from '../policy.js'

export const liveFrameControlMethods = {
  // Format UIA/OCR items onto the compact controls line. Numbered items keep
  // the id drawn on the screenshot; items without an id get sequential ids.
  formatControls(items, limit = 30, maxChars = 1100) {
    if (!Array.isArray(items) || !items.length) return ''
    const seen = new Set()
    // Reserve every explicit positive id before filling gaps, matching
    // Guard.adoptSnapshot() so the printed #N cannot collide with/swallow an
    // id that appears later in the item list.
    const reservedIds = new Set()
    const parsedIds = new Array(items.length)
    for (let i = 0; i < items.length; i++) {
      const rawId = items[i]?.id
      const idNum = typeof rawId === 'number'
        ? rawId
        : (typeof rawId === 'string' && /^[1-9]\d*$/.test(rawId) ? Number(rawId) : NaN)
      const raw = Number.isInteger(idNum) && idNum > 0 ? idNum : null
      parsedIds[i] = raw
      if (raw != null) reservedIds.add(raw)
    }
    const usedIds = new Set()
    const out = []
    let focusLine = ''
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const rawName = String(it?.name ?? '').replace(/\s+/g, ' ').trim()
      const role = String(it?.role ?? '').toLowerCase()
      // Enforce sensitive-field redaction here too: items can come from older
      // host helpers or tests that omit the isPassword/sensitive flag, and raw
      // control names must never reach the model or the focus hint.
      const secObj = {
        name: rawName, role,
        automationId: it?.automationId || '',
        sensitive: it?.sensitive === true,
        isPassword: it?.isPassword === true,
      }
      const sensitive = isSensitiveControl(secObj)
      const name = sensitive ? safeControlName(secObj) : rawName
      if (!name || name.length > 48) continue
      const w = Number(it.w) || 0
      const h = Number(it.h) || 0
      if (w < 3 || h < 3 || w * h > 800000) continue
      const x = Math.round(Number(it.x) || 0)
      const y = Math.round(Number(it.y) || 0)
      const editable = role === 'edit' || role === 'document' || role === 'combobox'
      const settable = it?.settable === true
      const focused = it?.focused === true
      if (focused && editable && !focusLine) {
        focusLine = sensitive
          ? `FOCUS: "${name}" is a password/sensitive field — never type into it; ask the user to enter it.`
          : `FOCUS: text input "${name}" is already focused — type directly without clicking it.`
      }
      const key = `${name.toLowerCase()}@${Math.round(x / 15)},${Math.round(y / 15)}`
      if (seen.has(key)) continue
      seen.add(key)
      const idNum2 = parsedIds[i]
      let id = idNum2 != null && !usedIds.has(idNum2) ? idNum2 : null
      if (id == null) {
        id = 1
        while (reservedIds.has(id) || usedIds.has(id)) id++
      }
      usedIds.add(id)
      const token = typeof it?.token === 'string' && it.token ? ` {${it.token}}` : ''
      const tag = sensitive
        ? (focused ? ' ·已聚焦' : '') + '[密码框·禁止自动输入]'
        : editable
          ? (focused ? ' ·已聚焦' : '') + '[输入框]' + (settable ? '·可setValue' : '')
          : (focused ? ' ·已聚焦' : '')
      out.push(`#${id} ${name}${tag} (${x},${y})${role && role !== 'text' ? ` [${role}]` : ''}${token}`)
      if (out.length >= limit) break
    }
    let text = out.join('; ')
    if (text.length > maxChars) text = text.slice(0, maxChars - 1) + '…'
    if (focusLine) text = (text ? text + ' | ' : '') + focusLine
    return text
  },

  withOcrHint(text, itemsLength, guard) {
    // OCR text (only if an explicit ocr action ran recently — never triggered
    // automatically, because a full-screen OCR pass costs ~1.5 s and would
    // slow every normal round). Shown when the window exposes few named UIA
    // controls, and always returned in the ocr action's own result.
    const cachedOcr = itemsLength < 6 && typeof guard?.ocrHint === 'function' ? guard.ocrHint() : null
    if (!cachedOcr) return text
    try {
      const names = []
      const seenOcr = new Set()
      for (const ln of cachedOcr.lines.slice(0, 40)) {
        const nm = String(ln?.name ?? '').replace(/\s+/g, ' ').trim()
        if (!nm) continue
        if (nm.length > 32) continue
        const key = `${nm.toLowerCase()}@${Math.round(ln.x / 25)},${Math.round(ln.y / 25)}`
        if (seenOcr.has(key)) continue
        seenOcr.add(key)
        names.push(`${nm} (${Math.round(ln.x)},${Math.round(ln.y)})`)
        if (names.length >= 16) break
      }
      if (names.length) {
        let ocrText = names.join('; ')
        if (ocrText.length > 520) ocrText = ocrText.slice(0, 519) + '…'
        return (text ? text + ' || ' : '') + `OCR text (click accepts this text or its x,y): ${ocrText}`
      }
    } catch {}
    return text
  },
}