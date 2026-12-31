// Guard batch transition detection: dialog recognition and mid-batch transition probe.
import { setTimeout as delay } from 'node:timers/promises'
import { CHANGED_PIXELS, DIALOG_OK, DIALOG_CANCEL, DIALOG_WORDS, foregroundOf } from './guard-helpers.js'

const DIALOG_BUTTON_RE = /^(?:保存|不保存|放弃|丢弃|取消|确定|关闭|是|否|ok|yes|no|cancel|save|don['’]?t save|discard|close)(?:\s*[\(（][^)）]*[\)）])?$/i

function controlPositionKey(c) {
  return `${String(c.role ?? '').toLowerCase()}|${String(c.name ?? '').trim().toLowerCase()}|${Math.round(Number(c.x) || 0)}|${Math.round(Number(c.y) || 0)}`
}

function matchesDialogLabel(names, labels) {
  return labels.some((label) => names.some((name) => name === label || name.startsWith(`${label}(`) || name.startsWith(`${label}（`)))
}

export const guardBatchDialogMethods = {
  dialogOf(before, after) {
    const beforeKeys = new Set(before.controls.map((c) => `${c.role}|${c.name}`))
    const added = after.controls.filter((c) => !beforeKeys.has(`${c.role}|${c.name}`))
    const addedNames = added.map((c) => c.name).filter(Boolean)
    const beforePositions = new Set(before.controls.map(controlPositionKey))
    const buttons = []
    for (const c of after.controls) {
      if (String(c.role ?? '').toLowerCase() !== 'button' || beforePositions.has(controlPositionKey(c))) continue
      if (!DIALOG_BUTTON_RE.test(String(c.name || '').trim())) continue
      const x = Math.round(Number(c.x)), y = Math.round(Number(c.y))
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      const name = String(c.name).trim()
      if (!buttons.some((b) => b.name === name)) buttons.push({ name, x, y })
      if (buttons.length >= 4) break
    }
    const buttonNames = buttons.map((b) => b.name.toLowerCase())
    const native = after.fg.process === '#32770' && (before.fg.process !== '#32770' || String(before.fg.hwnd ?? '') !== String(after.fg.hwnd ?? ''))
    const hasOk = matchesDialogLabel(buttonNames, DIALOG_OK)
    const hasCancel = matchesDialogLabel(buttonNames, DIALOG_CANCEL)
    const pair = hasOk && hasCancel
    const strong = added.some((c) =>
      (['window', 'dialog', 'alert', 'pane', 'custom'].includes(c.role) && DIALOG_WORDS.test(c.name)) ||
      (DIALOG_WORDS.test(c.name) && pair))
    const appeared = native || strong || (pair && added.length >= 2 && added.some((c) => c.role === 'window' || c.role === 'dialog'))
    const prompt = added
      .filter((c) => ['text', 'document'].includes(String(c.role ?? '').toLowerCase()) && c.name &&
        !DIALOG_BUTTON_RE.test(String(c.name).trim()) && (/[?？]/.test(c.name) || DIALOG_WORDS.test(c.name)))
      .map((c) => String(c.name).replace(/\s+/g, ' ').trim().slice(0, 90))[0] || ''
    const hintParts = []
    if (prompt) hintParts.push(`Prompt: "${prompt}".`)
    if (buttons.length) hintParts.push(`Buttons (grid x,y): ${buttons.map((b) => `${b.name} (${b.x},${b.y})`).join(', ')}. Prefer clicking the matching button by exact text (for example text "不保存") or by its blue numbered id in the fresh screenshot; use the grid coordinates only as a fallback (discard a scratch tab -> 不保存; keep edits -> 保存; unsure -> 取消); do not ignore the dialog or click elsewhere.`)
    return { appeared, native, title: after.fg.title, added: addedNames.slice(0, 6), prompt, buttons, hint: hintParts.join(' ') }
  },

  // Lightweight mid-batch probe: did the previous action change the window or
  // screen enough that the next coordinate/token action would be blind?
  async probeTransition(before, { delayMs = 60, check = () => {} } = {}) {
    if (!before) return null
    if (delayMs > 0) await delay(delayMs)
    check()
    let fg = null
    try { fg = await this.driver.foreground() } catch {}
    if (fg) {
      const cls = String(fg.process ?? '')
      if (cls === '#32770' && before.fg.process !== '#32770') {
        return { transition: 'BlockedByDialog', foreground: foregroundOf(fg), detail: 'native dialog appeared' }
      }
      if (String(fg.hwnd ?? '') !== String(before.fg.hwnd ?? '') || cls !== before.fg.process) {
        return { transition: 'WindowChanged', foreground: foregroundOf(fg), detail: 'foreground window changed' }
      }
      // Same HWND but a new title means the page/document navigated in place.
      // Later coordinate actions in this batch were aimed at the old layout.
      if (String(fg.title ?? '') !== String(before.fg.title ?? '')) {
        return { transition: 'WindowChanged', foreground: foregroundOf(fg), detail: 'window title changed in place' }
      }
    }
    if (before.mark && typeof this.driver.diffMark === 'function') {
      try {
        const d = await this.driver.diffMark()
        if (d && (d.mismatch || (d.changed ?? 0) >= CHANGED_PIXELS)) {
          return {
            transition: 'Changed',
            diff: { changed: d.changed, total: d.total, ratio: d.total ? d.changed / d.total : 0 },
            detail: 'screen changed after the previous action',
          }
        }
      } catch {}
    }
    return null
  },
}
