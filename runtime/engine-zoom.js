// Read-only zoom/preview and zoomTo helpers for Engine.
import { isHostApp } from './policy-identity.js'
import { zoomRectForWindow, zoomWindowTitle } from './zoom-target.js'

export const engineZoomMethods = {
  // Read-only zoom: crop a 0–1000 grid region from a fresh screen capture and
  // return an enlarged in-memory JPEG. Also previews another visible window
  // (step.hwnd, optional window-local 0–1000 region) or an explicit screen-pixel
  // rect without changing the current observation or grid.
  async zoomRegion(step, check = () => this.check()) {
    check()
    if (typeof this.driver?.zoom !== 'function') return 'Zoom is not available in this host.'
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
    let rect
    let scope = 'grid'
    let info = null
    if (step.rect) {
      rect = { ...step.rect }
      scope = 'rect'
    } else if (step.hwnd) {
      scope = 'window'
      try {
        info = typeof this.driver?.window === 'function' ? await this.driver.window({ hwnd: String(step.hwnd) }) : null
      } catch (e) {
        return `Zoom failed: ${e?.message || e}`
      }
      if (!info || info.exists === false) return `Zoom failed: window hwnd ${step.hwnd} was not found; use list_windows for current windows.`
      if (isHostApp(info)) return 'Zoom failed: SensitiveWindowBlocked — refusing to capture a DeepSeek Harness host window.'
      if (typeof this.guard?.policyFor === 'function') {
        try { this.guard.policyFor(info, step) } catch (e) { return `Zoom failed: ${e?.message || e}` }
      }
      if (info.visible === false || info.iconic === true) {
        return `Zoom failed: window "${zoomWindowTitle(info)}" (hwnd ${step.hwnd}) is minimized or hidden; activate it before previewing.`
      }
      rect = zoomRectForWindow(info, step)
      if (!rect) return `Zoom failed: window "${zoomWindowTitle(info)}" (hwnd ${step.hwnd}) has no usable screen rectangle.`
    } else {
      const zx = num(step.x), zy = num(step.y), zw = num(step.w), zh = num(step.h)
      const a = this.guard.toPx(zx, zy)
      const b = this.guard.toPx(zx + zw, zy + zh)
      // zoom takes absolute desktop physical pixels (works on every monitor).
      rect = {
        x: Math.round(a.x),
        y: Math.round(a.y),
        w: Math.max(1, Math.round(b.x - a.x)),
        h: Math.max(1, Math.round(b.y - a.y)),
      }
    }
    try {
      const img = await this.driver.zoom({ rect, maxEdge: 1024, quality: 88 })
      const jpeg = Buffer.isBuffer(img?.jpeg) ? img.jpeg : Buffer.from(img?.jpeg || '')
      if (!jpeg.length) return 'Zoom failed: empty image.'
      const grid = step.x != null ? { x: step.x, y: step.y, w: step.w, h: step.h } : null
      this.guard.lastZoom = {
        jpeg,
        bytes: jpeg.length,
        width: img.width || rect.w,
        height: img.height || rect.h,
        rect,
        ...(grid && scope !== 'rect' ? { grid } : {}),
        ...(scope === 'window' ? { hwnd: String(step.hwnd), window: zoomWindowTitle(info) } : {}),
        ...(step.label ? { label: step.label } : {}),
      }
      const size = `${img.width || rect.w}x${img.height || rect.h}`
      if (scope === 'rect') {
        return `Captured screen region x=${rect.x} y=${rect.y} w=${rect.w} h=${rect.h} (enlarged ${size} pixels; read-only preview; coordinates stay on the current screenshot's 0–1000 grid, not the crop; the observation is unchanged).`
      }
      if (scope === 'window') {
        const sub = grid ? ` region x=${grid.x} y=${grid.y} w=${grid.w} h=${grid.h}` : ' whole window'
        return `Window preview "${zoomWindowTitle(info)}" (hwnd ${step.hwnd})${sub} (enlarged ${size} pixels; read-only preview; coordinates stay on the current screenshot's 0–1000 grid, not the crop; the observation is unchanged).`
      }
      const what = step.label ? `Zoomed control "${String(step.label).slice(0, 60)}" region` : 'Zoomed region'
      return `${what} x=${step.x} y=${step.y} w=${step.w} h=${step.h} (enlarged ${size} pixels; coordinates stay on the current screenshot's 0–1000 grid, not the zoom crop).`
    } catch (e) {
      return `Zoom failed: ${e?.message || e}`
    }
  },

  // Read-only zoomTo: resolve a control (by numbered id or name) in the bound
  // observation and magnify a padded region around its exact centre.
  async zoomToRegion(step, check = () => this.check(), obs = null) {
    check()
    let item = null
    if (step.id != null) {
      try {
        item = this.guard.resolveId(step.id, obs || undefined)
      } catch (e) {
        return `Zoom failed: ${e?.message || e}`
      }
    } else {
      const label = String(step.text || '').trim()
      if (!label) return 'Zoom failed: zoomTo needs a control name (text) or id.'
      item = this.guard.findLabel(label, obs || undefined)
      if (!item && !obs) {
        try {
          const scan = await this.guard.scanItems()
          item = this.guard.findLabel(label, scan)
        } catch {}
      }
      if (!item) return `Zoom failed: no control matching "${label.slice(0, 60)}" in the current observation.`
    }
    const iw = Number(item.w), ih = Number(item.h)
    const gw = Number.isFinite(iw) && iw > 0 ? iw : 60
    const gh = Number.isFinite(ih) && ih > 0 ? ih : 30
    const w = Math.round(Math.max(180, Math.min(800, gw + Math.max(90, gw * 0.9))))
    const h = Math.round(Math.max(120, Math.min(600, gh + Math.max(70, gh * 1.2))))
    const x = Math.round(Math.max(0, Math.min(1000 - w, (Number(item.x) || 0) - w / 2)))
    const y = Math.round(Math.max(0, Math.min(1000 - h, (Number(item.y) || 0) - h / 2)))
    return this.zoomRegion({ ...step, hwnd: undefined, rect: undefined, x, y, w, h, label: item.name || 'control' }, check)
  }
}