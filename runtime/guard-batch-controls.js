// Guard batch state capture: control normalization, focus normalization and before/after state snapshots.
import { isSensitiveControl, safeControlName } from '../policy.js'
import { REFLECT_WINDOW_MS, foregroundOf, sigOfControls } from './guard-helpers.js'

export const guardBatchControlMethods = {
  controlsFromRaw(rawItems) {
    const v = this.view()
    const out = []
    for (const it of Array.isArray(rawItems) ? rawItems : []) {
      const w0 = Math.max(1, Number(it.w) || 0)
      const h0 = Math.max(1, Number(it.h) || 0)
      const c = this.toStep((Number(it.x) || 0) + w0 / 2, (Number(it.y) || 0) + h0 / 2)
      if (c.clamped) continue
      const name = safeControlName({
        name: String(it.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 96),
        role: it.role, automationId: it.automationId,
        sensitive: it.sensitive === true, isPassword: it.isPassword === true,
      })
      const role = String(it.role ?? '').toLowerCase().slice(0, 24)
      if (!name && !role) continue
      out.push({
        name, role, x: c.x, y: c.y,
        w: Math.round((w0 / Math.max(1, v.width)) * 1000),
        h: Math.round((h0 / Math.max(1, v.height)) * 1000),
        focused: it.focused === true,
      })
      if (out.length >= 80) break
    }
    return out
  },

  controlsFromGrid(items) {
    return (Array.isArray(items) ? items : []).slice(0, 80).map((it) => ({
      name: safeControlName({
        name: String(it.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 96),
        role: it.role, automationId: it.automationId,
        sensitive: it.sensitive === true, isPassword: it.isPassword === true,
      }),
      role: String(it.role ?? '').toLowerCase().slice(0, 24),
      x: Number(it.x) || 0,
      y: Number(it.y) || 0,
      w: Number(it.w) || 0,
      h: Number(it.h) || 0,
      focused: it.focused === true,
    }))
  },

  focusOf(focus) {
    const field = focus?.field || null
    const safe = field && isSensitiveControl(field) ? safeControlName(field) : String(field?.name ?? '')
    return {
      id: field?.id ? String(field.id) : '',
      name: safe,
      rect: Array.isArray(field?.rect) ? field.rect.map((n) => Math.round(Number(n) || 0)) : null,
    }
  },

  // One side of a batch's before/after observation. Never replaces the bound
  // observation / element tokens: token binding and reflection are independent.
  // full:false reuses the latest UIA items from the screenshot shown to the
  // model (saves a UIA scan before the first action); full:true rescans after.
  async captureBatchState({ mark = false, full = true, skipFocus = false, skipUia = false, includeRawFocus = false, check = () => {} } = {}) {
    check()
    const now = this.now()
    const view = this.view()
    const viewRect = { x: view.x, y: view.y, width: view.width, height: view.height }
    const reuseObs = !full && this.observation?.itemsScanned && Array.isArray(this.observation.items) &&
      this.now() - this.observation.itemsAt < REFLECT_WINDOW_MS
    const scanUia = !reuseObs && !skipUia
    let fg = null
    let focus = null
    let raw = null
    let markInfo = null
    let usedState = false
    if (typeof this.driver?.state === 'function') {
      try {
        const st = await this.driver.state({ mark, uia: scanUia, skipFocus, maxItems: 64, maxNodes: 320, markRect: viewRect })
        usedState = true
        fg = st?.foreground || null
        focus = st?.focus || null
        if (scanUia && Array.isArray(st?.items)) raw = st.items
        if (st?.mark) {
          markInfo = {
            left: Number(st.mark.left) || 0,
            top: Number(st.mark.top) || 0,
            width: Number(st.mark.width) || view.width,
            height: Number(st.mark.height) || view.height,
          }
        }
      } catch {
        usedState = false
      }
    }
    if (!usedState) {
      try { fg = await this.driver.foreground() } catch {}
      if (!skipFocus) {
        try { focus = typeof this.driver.focus === 'function' ? await this.driver.focus() : null } catch {}
      }
      if (scanUia) {
        try { raw = await this.driver.uia({ maxItems: 64, maxNodes: 320, ...(fg?.hwnd ? { hwnd: fg.hwnd } : {}) }) } catch { raw = [] }
      }
      if (mark && typeof this.driver.markScreen === 'function') {
        try {
          const m = await this.driver.markScreen({ rect: viewRect, before: true })
          if (m) {
            markInfo = {
              left: Number(m.left) || 0,
              top: Number(m.top) || 0,
              width: Number(m.width) || view.width,
              height: Number(m.height) || view.height,
            }
          }
        } catch {}
      }
    }
    if (!fg) {
      try { fg = await this.driver.foreground() } catch {}
    }
    const controls = reuseObs
      ? this.controlsFromGrid(this.observation.items)
      : this.controlsFromRaw(raw || [])
    return {
      obsId: `reflect_${++this.reflectSeq}_${Math.floor(now)}`,
      at: now,
      fg: foregroundOf(fg),
      focus: this.focusOf(focus),
      ...(includeRawFocus ? { rawFocus: focus } : {}),
      controls,
      uiaHash: sigOfControls(controls),
      uiaCount: controls.length,
      mark: markInfo,
    }
  },
}
