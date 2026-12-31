// WindowsDriver capture helpers: markScreen, diffMark and diffMarkPair.

export const driverCaptureMarkMethods = {
  // Grab a desktop rectangle (absolute physical pixels) into the helper's memory.
  // before:true also saves it as the batch before-mark used by diffMarkPair.
  async markScreen({ rect = null, monitor = null, before = false } = {}) {
    const payload = {}
    if (rect && typeof rect === 'object') {
      payload.rect = [rect.x ?? rect.left ?? 0, rect.y ?? rect.top ?? 0, rect.width ?? rect.w ?? 0, rect.height ?? rect.h ?? 0].map((n) => Math.round(Number(n) || 0))
    } else if (monitor != null) payload.monitor = monitor
    if (before === true) payload.before = true
    return this.call('mark', payload, 15000)
  },

  async diffMark(rect) {
    const out = await this.call('diffmark', rect ? { rect: [rect.x, rect.y, rect.w, rect.h] } : {}, 15000)
    if (out?.nomark) return undefined
    const total = out.total ?? 1
    const changed = out.changed ?? 1
    return { mismatch: !!out.mismatch, changed, total, ratio: total ? changed / total : 1 }
  },

  // Whole view + target-region diff in a single host round-trip (one capture).
  async diffMarkPair(rect) {
    const out = await this.call('diffmark2', rect ? { rect: [rect.x, rect.y, rect.w, rect.h] } : {}, 15000)
    if (out?.nomark) return undefined
    const total = out.total ?? 1
    const changed = out.changed ?? 1
    const t = out.target || {}
    const tt = t.total ?? 1
    const tc = t.changed ?? 1
    return {
      mismatch: !!out.mismatch, changed, total, ratio: total ? changed / total : 1,
      target: { mismatch: !!t.mismatch, changed: tc, total: tt, ratio: tt ? tc / tt : 1 },
    }
  },
}
