// Guard batch signatures and geometry: mutating-step signature, target bounding rect and pixel diff.
import { CHANGED_PIXELS, hashText, windowSignature } from './guard-helpers.js'

export const guardBatchSignatureMethods = {
  batchSignature(steps) {
    const mutating = (Array.isArray(steps) ? steps : []).filter((s) =>
      !['wait', 'waitFor', 'ocr', 'label', 'box', 'line', 'zoom', 'zoomTo', 'get_state', 'move'].includes(s?.action))
    if (!mutating.length) return ''
    const rows = mutating.map((s) => [
      s.action,
      s.text != null ? String(s.text).slice(0, 80).toLowerCase() : '',
      s.dy != null ? String(s.dy) : '',
      s.seconds != null ? String(s.seconds) : '',
      s.x != null ? Math.round(Number(s.x)) : '',
      s.y != null ? Math.round(Number(s.y)) : '',
      s.w != null ? Math.round(Number(s.w)) : '',
      s.h != null ? Math.round(Number(s.h)) : '',
      s.repeat != null ? String(s.repeat) : '',
      s.hold != null ? String(s.hold) : '',
      s.id != null ? `id:${s.id}` : '',
      s.token != null ? `tok:${s.token}` : '',
      (s.browserRef ?? s.browser_ref) != null ? `ref:${s.browserRef ?? s.browser_ref}` : '',
      s.browserText != null || s.browser_text != null ? `btext:${String(s.browserText ?? s.browser_text).slice(0, 80).toLowerCase()}` : '',
      s.browserRole != null || s.browser_role != null ? `brole:${String(s.browserRole ?? s.browser_role).slice(0, 24).toLowerCase()}` : '',
      s.window != null ? `win:${windowSignature(s.window)}` : '',
    ].join('|'))
    return hashText(rows.join('\n'))
  },

  // Bounding rect (in pixels relative to the current capture surface, i.e. the
// same origin as markScreen/diffMark) of the batch's spatial targets.
  // Returns null for whole-screen actions (type/press/no target/large union).
  batchTargetRect(steps) {
    let box = null
    const v = this.view()
    const frame = { left: v.x, top: v.y, width: v.width, height: v.height }
    for (const s of Array.isArray(steps) ? steps : []) {
      if (!s || ['type', 'press', 'wait', 'waitFor', 'ocr', 'zoom', 'zoomTo', 'get_state', 'label', 'box', 'line', 'open', 'record'].includes(s.action)) continue
      const r = this.regionPx(s, frame)
      if (!r || r.w <= 0 || r.h <= 0) continue
      if (!box) box = { ...r }
      else {
        const x1 = Math.min(box.x, r.x)
        const y1 = Math.min(box.y, r.y)
        const x2 = Math.max(box.x + box.w, r.x + r.w)
        const y2 = Math.max(box.y + box.h, r.y + r.h)
        box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
      }
    }
    if (!box) return null
    const area = Math.max(1, v.width * v.height)
    return (box.w * box.h) / area <= 0.7 ? box : null
  },

  async diffBatchState(before, targetRect) {
    let whole = null
    let target = null
    if (before?.mark && typeof this.driver.diffMark === 'function') {
      const hasTarget = !!(targetRect && targetRect.w > 0 && targetRect.h > 0)
      const pre = before?.precomputedPixelDiff
      let paired = false
      if (pre && typeof pre === 'object' && pre.nomark !== true) {
        whole = pre
        target = hasTarget ? (pre.target || null) : null
        paired = true
      }
      // One host round-trip captures the screen once and diffs the whole view
      // (plus optional target) against the saved batch before-mark, so deferred
      // reflection keeps the pre-action baseline even after settle marks.
      if (!paired && typeof this.driver.diffMarkPair === 'function') {
        try {
          const pair = await this.driver.diffMarkPair(hasTarget ? targetRect : null)
          paired = true
          if (pair) { whole = pair; target = hasTarget ? (pair.target || null) : null }
        } catch {}
      }
      if (!paired) {
        try { whole = await this.driver.diffMark() } catch {}
        if (hasTarget) {
          try { target = await this.driver.diffMark(targetRect) } catch {}
        }
      }
    }
    const total = whole?.total ?? 1
    const changed = whole?.changed ?? 0
    const mismatch = whole?.mismatch === true
    return {
      changed,
      total,
      ratio: total > 0 ? changed / total : 0,
      // No markScreen/diffMark result: pixel evidence is unavailable, not "no change".
      pixelAvailable: !!whole,
      pixelChanged: !!whole && (mismatch || changed >= CHANGED_PIXELS),
      targetChanged: target ? (target.mismatch || (target.changed ?? 0) >= CHANGED_PIXELS) : null,
      targetRect: targetRect || null,
    }
  },
}
