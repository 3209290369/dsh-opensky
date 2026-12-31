// Runtime helpers: video directory, overlay marks, execution lock, abort check, browser lane and pixel mapping.
import { homedir } from 'node:os'
import { join } from 'node:path'

export const engineRuntimeMethods = {
  videosDir() {
    return join(process.env.USERPROFILE || homedir(), 'Videos')
  },

  // Screen-pixel marks for the overlay, matching Opensky overlay.js coordinates.
  // The 0-1000 grid maps to the current observation surface (captured monitor
  // or foreground-window crop), falling back to driver bounds locally.
  markPx(step) {
    const b = this.guard.view ? this.guard.view() : this.guard.bounds
    const toPx = (v) => Math.round((v / 1000) * b.width) + b.x
    const toPy = (v) => Math.round((v / 1000) * b.height) + b.y
    if (step.action === 'label') return { action: 'label', x: toPx(step.x ?? 500), y: toPy(step.y ?? 400), text: step.text }
    return {
      action: step.action,
      x: toPx(step.x ?? 0), y: toPy(step.y ?? 0),
      w: Math.round(((step.w ?? 0) / 1000) * b.width),
      h: Math.round(((step.h ?? 0) / 1000) * b.height),
      ...(step.text ? { text: step.text } : {}),
    }
  },

  // Serialize every desktop batch so two tool calls never interleave input.
  exclusive(fn) {
    const run = this.lock.then(fn, fn)
    this.lock = run.catch(() => {})
    return run
  },

  check() {
    this.signal?.throwIfAborted?.()
  },

  // Optional Chromium CDP lane. It only attaches when the foreground window is
  // a Chromium page matching a target exposed by an already-running debugging
  // port; otherwise every caller transparently falls back to UIA + screenshot.
  async browserAttached(fg = null, { fresh = false } = {}) {
    if (!this.browser || this.browser.enabled === false) return null
    try {
      const app = fg || await this.driver.foreground()
      return await this.browser.attachForForeground(app, { fresh })
    } catch {
      return null
    }
  },

  browserScreenObsId(strict, roundObs) {
    return strict && roundObs?.id ? roundObs.id : null
  },

  browserObsMatches(obs, screenObsId) {
    if (!obs) return false
    if (!screenObsId) return true
    return !!obs.screenObsId && obs.screenObsId === screenObsId
  },

  toPx(step) {
    const point = this.guard.pointerPx ?? this.guard.toPx
    return point.call(this.guard, step.x ?? 0, step.y ?? 0)
  },
}
