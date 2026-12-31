// WindowsDriver keyboard/mouse/OCR input methods.
import { setTimeout as delay } from 'node:timers/promises'
import { virtualKeys } from './driver-launch.js'

export const driverInputMethods = {
  // Windows built-in OCR of a screen rectangle (absolute desktop pixels).
  // Returns physical-pixel line boxes {lines:[{text,x,y,w,h}], screen:{...}} or null.
  async ocr({ maxEdge = 1024, rect = null } = {}) {
    try {
      const r = rect && typeof rect === 'object'
        ? { rect: [Math.round(rect.x ?? rect.left ?? 0), Math.round(rect.y ?? rect.top ?? 0), Math.round(rect.width ?? rect.w ?? 0), Math.round(rect.height ?? rect.h ?? 0)] }
        : {}
      const out = await this.call('ocr', { maxEdge, ...r }, 15000)
      if (!out || !Array.isArray(out.lines)) return null
      return out
    } catch {
      return null
    }
  },

  async move(x, y) {
    await this.call('move', { x: Math.round(x), y: Math.round(y) })
  },

  async click({ x, y, button = 'left', count = 1 }) {
    await this.call('click', {
      ...(x != null && y != null ? { x: Math.round(x), y: Math.round(y) } : {}),
      right: button === 'right',
      count,
    })
  },

  async scroll(dy, at) {
    await this.call('scroll', {
      dy: Math.round(dy),
      ...(at && at.x != null && at.y != null ? { x: Math.round(at.x), y: Math.round(at.y) } : {}),
    })
  },

  async press(chord, { repeat = 1, hold = 0 } = {}) {
    const vks = virtualKeys(chord)
    const reps = Math.max(1, Math.trunc(Number(repeat) || 1))
    const holdMs = Math.max(0, Number(hold) || 0)
    // Host KeyChordEx is synchronous. The native helper now uses 2 ms per key
    // down, holdMs, 2 ms per key up and 10 ms between repeats; the PowerShell
    // fallback still uses the older 8/8/50 ms delays. Keep the RPC timeout on
    // the conservative fallback budget so a valid repeat=20 / hold=2000 chord
    // is never killed while a key is still held down.
    const expectedMs = reps * (vks.length * 16 + holdMs) + Math.max(0, reps - 1) * 50
    const timeoutMs = Math.max(30000, Math.ceil(expectedMs) + 5000)
    await this.call('press', { vks, repeat: reps, hold: holdMs }, timeoutMs)
  },

  // Press at one point, glide with the primary button held, release at the other.
  async drag(from, to) {
    await this.call('drag', {
      x1: Math.round(from.x), y1: Math.round(from.y),
      x2: Math.round(to.x), y2: Math.round(to.y),
    })
  },

  // { cursor: {x,y}, idle } — idle is ms since the last user mouse/keyboard input.
  async activity() {
    return this.call('activity')
  },

  async settleSample(monitor, crop = null) {
    const sample = await this.call('settleSample', { monitor, ...(crop ? { crop: String(crop) } : {}) })
    if (typeof sample !== 'string' || !sample) throw Error('Missing settle sample')
    return sample
  },

  // Native-only combined baseline: capture the same sample rect once, publish
  // it as the pixel mark, and return the sample string for rect/hwnd parsing.
  async markSample(monitor, crop = null) {
    const sample = await this.call('markSample', { monitor, ...(crop ? { crop: String(crop) } : {}) })
    if (typeof sample !== 'string' || !sample) throw Error('Missing mark sample')
    return sample
  },

  // Native-only: scan numbered UIA items while the caller would otherwise wait.
  async prefetchUia({ monitor = null, crop = null } = {}) {
    return this.call('prefetchUia', {
      ...(monitor ? { monitor: String(monitor) } : {}),
      ...(crop ? { crop: String(crop) } : {}),
    })
  },

  async activate(hwnd) {
    try {
      return await this.call('activate', { hwnd: String(hwnd) })
    } catch {
      return false
    }
  },

  async type(text) {
    const value = text == null ? '' : String(text)
    if (!value) return
    // Send in bounded chunks so a huge string never overflows the helper pipe
    // line. Never cut a UTF-16 surrogate pair across chunk boundaries.
    for (let i = 0; i < value.length;) {
      let end = Math.min(i + 4000, value.length)
      if (end < value.length) {
        const code = value.charCodeAt(end - 1)
        if (code >= 0xd800 && code <= 0xdbff) end -= 1
      }
      if (end <= i) end = Math.min(i + 4002, value.length)
      await this.call('type', { text: value.slice(i, end) }, 60000)
      i = end
    }
  },

  async pause(ms) {
    await delay(ms)
  },
}
