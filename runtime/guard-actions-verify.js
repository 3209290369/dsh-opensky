// Guard post-action verification: screen diff after the action and structured outcome classification.
import { setTimeout as delay } from 'node:timers/promises'
import { CHANGED_PIXELS } from './guard-helpers.js'
import { guardActionOutcomeMethods } from './guard-actions-outcome.js'
import {
  clearObservationCache,
  focusChangedMidAction,
  strayedOutcome,
  verifyRegionRect,
  windowChangedAfter,
} from './guard-actions-verify-helpers.js'

export const guardActionVerifyMethods = {
  /**
   * Re-read the screen after a step that should change it.
   * Returns { changed, status, message, stop }.
   *   status: 'changed' | 'nochange' | 'repeat' | 'strayed' | 'skipped'
   */
  async after(step, before, { more = false, actedAt = this.now(), check = () => {} } = {}) {
    if (!this.shouldVerify(step)) return { changed: false, status: 'skipped', message: '', stop: false }
    if (before?.mark && typeof this.driver.diffMark === 'function') {
      return this.afterMark(step, before, { more, actedAt, check })
    }
    const wait = Math.max(0, this.settle - (this.now() - actedAt))
    if (wait > 0) await delay(wait)
    check()
    const afterFrame = await this.freshFrame()
    const fg = await this.driver.foreground()
    clearObservationCache(this)

    if (focusChangedMidAction(this, step, fg)) return strayedOutcome(this, step, before)
    this.focusBefore = null

    const rect = verifyRegionRect(this, step, before, afterFrame, before.frame)
    const a = afterFrame
    const b = before.frame
    if (!b) return { changed: false, status: 'skipped', message: '', stop: false }
    const diff = await this.driver.compare(b.png, a.png, rect)
    const windowChanged = windowChangedAfter(before, fg)
    return this.outcome(step, before, diff.mismatch || windowChanged || diff.changed >= CHANGED_PIXELS, more, { windowChanged })
  },

  // Fast verification path: poll an in-memory screen diff after the action and stop as
  // soon as a visible change appears (or the settle window ends). No PNG files involved.
  async afterMark(step, before, { more = false, actedAt = this.now(), check = () => {} } = {}) {
    const m = before.mark
    const v = this.view()
    const frameLike = { left: m.left ?? v.x, top: m.top ?? v.y, width: m.width ?? v.width, height: m.height ?? v.height }
    const rect = verifyRegionRect(this, step, before, frameLike, frameLike)
    const deadline = actedAt + this.settle
    const first = Math.min(45, Math.max(0, deadline - this.now()))
    if (first > 0) await delay(first)
    let changed = false
    let lost = false
    let cost = 120
    for (;;) {
      check()
      const t0 = this.now()
      const d = await this.driver.diffMark(rect || undefined)
      cost = this.now() - t0
      if (!d) { lost = true; break } // helper restarted / no mark: report via fallback below
      if (d.mismatch || d.changed >= CHANGED_PIXELS) { changed = true; break }
      if (this.now() >= deadline || this.now() + cost > deadline) break
      await delay(Math.min(75, Math.max(0, deadline - cost - this.now())))
    }
    const fg = await this.driver.foreground()
    clearObservationCache(this)
    if (focusChangedMidAction(this, step, fg)) return strayedOutcome(this, step, before)
    if (lost) {
      // before() only returns a mark when the in-memory mark path succeeded
      // (frame stays null), so there is no before frame to fall back to here.
      // The action already executed, so mark it unverified instead of claiming
      // success or diffing against a missing frame.
      this.focusBefore = null
      this.unverified = true
      return { changed: false, status: 'skipped', message: '', stop: false }
    }
    this.focusBefore = null
    const windowChanged = windowChangedAfter(before, fg)
    return this.outcome(step, before, changed || windowChanged, more, { windowChanged })
  },

  ...guardActionOutcomeMethods,
}