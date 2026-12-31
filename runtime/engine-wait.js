// Condition-based waitFor polling for Engine (UIA/title/screen-diff/OCR).
import { setTimeout as delay } from 'node:timers/promises'
import { parseWaitExpectation } from './engine-wait-expect.js'
import { prepareWaitChange, pollWaitChange } from './engine-wait-change.js'
import { createWaitStable, pollWaitStable } from './engine-wait-stable.js'
import { createWaitText } from './engine-wait-text.js'

export const engineWaitMethods = {
  // Condition-based wait: poll UIA/title/screen-diff and return as soon as the
  // condition holds, instead of sleeping for a fixed number of seconds.
  async waitFor(step, check = () => this.check()) {
    const {
      exp, timeoutMs, intervalMs, state, wantChange, wantStable,
      wantedText, wantedTitle, roleMatches, label, regionReady,
    } = parseWaitExpectation(step)
    const started = performance.now()
    const deadline = started + timeoutMs

    const change = wantChange ? await prepareWaitChange(this, step, regionReady, check) : null
    const stable = createWaitStable(this)
    const text = createWaitText(this, { exp, wantedText, roleMatches, state })
    let lastDetail = ''

    const poll = async () => {
      check()
      const details = []
      let ok = true

      if (wantChange) {
        const result = await pollWaitChange(this, step, regionReady, check, change)
        details.push(...result.details)
        if (!result.changed) ok = false
      }

      if (wantStable) {
        const result = await pollWaitStable(this, stable, this.guard, check)
        details.push(...result.details)
        if (!result.same) ok = false
      }

      if (wantedTitle) {
        try {
          const fg = await this.driver.foreground()
          // Window titles are compared with collapsed whitespace because the
          // workflow recorder derives title expectations from normalized titles
          // (multiple spaces / line breaks in real window titles must not cause
          // a recorded title waitFor to time out).
          const normTitle = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase()
          const hit = normTitle(fg?.title).includes(normTitle(wantedTitle))
          if (!hit) ok = false
          details.push(hit ? 'title matched' : `title="${String(fg?.title || '').slice(0, 60)}"`)
        } catch { ok = false }
      }

      if (wantedText) {
        const result = await text.poll()
        details.push(...result.details)
        if (!result.textOk) ok = false
      }

      lastDetail = details.join('; ')
      return { ok, details: lastDetail }
    }

    for (;;) {
      const result = await poll()
      check()
      if (result.ok) {
        const ms = Math.round(performance.now() - started)
        return { ok: true, ms, message: `waitFor satisfied after ${ms}ms (${label})${lastDetail ? `: ${lastDetail}` : ''}` }
      }
      const left = deadline - performance.now()
      if (left <= 0) break
      // Wait in short slices so cancellation does not sit for up to intervalMs
      // (1 s) before the next poll's check() notice.
      const nextPollAt = Math.min(deadline, performance.now() + intervalMs)
      for (;;) {
        check()
        const remain = nextPollAt - performance.now()
        if (remain <= 0) break
        await delay(Math.min(50, remain))
      }
    }
    const ms = Math.round(performance.now() - started)
    return {
      ok: false,
      ms,
      message: `waitFor timed out after ${ms}ms (${label})${lastDetail ? `; last state: ${lastDetail}` : ''}`,
    }
  }
}