// WindowsDriver base window, state, focus and UIA scan methods.
import { setTimeout as delay } from 'node:timers/promises'

export const driverWindowBaseMethods = {
  async cursor() {
    return this.call('cursor')
  },

  async foreground() {
    return this.call('foreground')
  },

  // Top-level root window handle under a screen coordinate, ignoring
  // click-through overlays/cloaked/minimized windows. Used before OS pointer
  // actions to verify the actual target window instead of trusting a window
  // rectangle.
  async windowAt(x, y) {
    const nx = Number(x), ny = Number(y)
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) throw Error('windowAt requires finite screen coordinates')
    return this.call('windowat', { x: Math.round(nx), y: Math.round(ny) })
  },

  // One-shot lightweight state for batch reflection: optional in-memory mark,
  // foreground/focus, and optionally a fresh UIA scan (skipped when the caller
  // reuses the observation from the latest screenshot).
  async state({ verifyForeground = false, mark = false, uia = true, skipFocus = false, maxItems = 64, maxNodes = 320, markRect = null } = {}) {
    const r = markRect
    const mr = Array.isArray(r) ? r : (r && typeof r === 'object' ? [r.x, r.y, r.width, r.height] : null)
    return this.call('state', { ...(verifyForeground ? { verifyForeground } : {}), mark, uia, ...(skipFocus ? { skipFocus } : {}), maxItems, maxNodes, ...(mr ? { markRect: mr.map((n) => Math.round(Number(n) || 0)) } : {}) }, 20000)
  },

  // Validate a target window by HWND / PID / title. Returns
  // {exists, visible, iconic, foreground, hwnd, pid, title, process, exe, exePath, rect, dpi}.
  async window(target = {}) {
    const spec = (target && typeof target === 'object') ? target : { hwnd: target }
    const payload = {}
    if (spec.hwnd != null && String(spec.hwnd).trim() !== '') payload.hwnd = String(spec.hwnd).trim()
    if (spec.pid != null && Number(spec.pid) > 0) payload.pid = Math.trunc(Number(spec.pid))
    if (spec.title != null && String(spec.title).trim() !== '') payload.title = String(spec.title).trim()
    if (!payload.hwnd && !payload.pid && !payload.title) {
      return { exists: false, visible: false, iconic: false, foreground: false, hwnd: '0', title: '', pid: 0, process: '', exe: '', exePath: '', rect: [0, 0, 0, 0], dpi: 0, reason: 'empty-target' }
    }
    return this.call('window', payload, 5000)
  },

  // Visible top-level windows (native helper and PowerShell fallback). Returns
  // {foreground, count, shown, truncated, windows:[{hwnd,title,exe,rect,iconic,...}]}.
  async windows({ text = '', limit = 40 } = {}) {
    const payload = { limit: Math.max(1, Math.min(80, Math.trunc(Number(limit) || 40))) }
    if (String(text || '').trim()) payload.text = String(text).trim()
    return this.call('listwindows', payload, 5000)
  },

  // Control an existing window by HWND: activate/minimize/maximize/restore/move/close.
  async windowControl(hwnd, op, rect = null) {
    const payload = { hwnd: String(hwnd ?? '').trim(), op: String(op || '').trim().toLowerCase() }
    if (payload.op === 'move') {
      const r = Array.isArray(rect) ? rect : (rect && typeof rect === 'object' ? [rect.x, rect.y, rect.w ?? rect.width, rect.h ?? rect.height] : null)
      if (!r) throw Error('windowControl: move requires [x,y,w,h]')
      payload.rect = r.map((n) => Math.round(Number(n)))
    }
    return this.call('windowctl', payload, 5000)
  },

  // After launching an app/URL, wait until a different window (or a new title)
  // comes to the foreground, up to timeoutMs. Returns the new foreground or null.
  async waitForForegroundChange(prev, timeoutMs = 5000, check = null) {
    const until = performance.now() + timeoutMs
    while (performance.now() < until) {
      check?.()
      let fg = null
      try { fg = await this.foreground() } catch {}
      if (fg && fg.hwnd && (!prev || String(fg.hwnd) !== String(prev.hwnd) || fg.title !== prev.title)) return fg
      check?.()
      const left = until - performance.now()
      if (left <= 0) break
      await delay(Math.min(120, left))
    }
    return null
  },

  async focus() {
    return this.call('focus')
  },

  async uia({ maxItems = 48, maxNodes = 400, hwnd } = {}) {
    const out = await this.call('uia', { maxItems, maxNodes, ...(hwnd ? { hwnd: String(hwnd) } : {}) })
    return Array.isArray(out?.items) ? out.items : out?.items ? [out.items] : []
  },
}
