// Classic (plain step list) workflow replay.
import { setTimeout as delay } from 'node:timers/promises'
import { waitInterruptible } from './workflow-replay-helpers.js'

export async function replay(steps, { guard, runStep, signal, check }) {
  let expectedWindow
  const abort = () => signal?.throwIfAborted?.()
  const sameWindow = (obs) => {
    if (expectedWindow == null) return
    // Window handles come from different layers (UIA target vs foreground
    // snapshot) and may be number vs string; compare as strings and fail closed
    // when the live window identity is missing.
    if (obs?.window == null || String(obs.window) !== String(expectedWindow)) throw Error('The active window changed.')
  }
  for (const step of steps) {
    abort()
    await check?.()
    if (step.action === 'wait') {
      await waitInterruptible(step, { signal, check })
      continue
    }
    const waiting = step.action === 'wait for'
    const named = step.action === 'click' && step.text
    if (waiting || step.action === 'expect') {
      const until = performance.now() + 4000
      for (;;) {
        abort()
        const obs = await guard.map({ fresh: true })
        sameWindow(obs)
        const item = guard.findLabel(step.text)
        if (item) {
          expectedWindow ??= item.target.window
          break
        }
        if (!waiting || performance.now() >= until)
          throw Error('Expected one matching control in the active window.')
        await delay(150)
      }
      continue
    }
    if (named) {
      const obs = await guard.map({ fresh: true })
      sameWindow(obs)
      const item = guard.findLabel(step.text)
      if (!item) throw Error('Expected one matching control in the active window.')
      expectedWindow = item.target.window
      await runStep({ action: 'click', x: item.x, y: item.y, effect: 'none', item, text: step.text })
      continue
    }
    // Classic workflows can contain "open <app>": like rich replay, opening an
    // app replaces the foreground window, so the previous window expectation
    // must be cleared instead of rejecting the next click as a window change.
    if (step.action === 'open') {
      await runStep(step)
      expectedWindow = undefined
      continue
    }
    if (expectedWindow) {
      const obs = await guard.map({ fresh: true })
      sameWindow(obs)
    }
    await runStep(step)
  }
  abort()
  return guard.unverified ? 'No visible change. Workflow paused.' : 'Workflow complete'
}