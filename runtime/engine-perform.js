// Single-step execution coordinator (Engine.aimPoint / Engine.perform).
// Action handlers live in engine-perform-pointer/input/media.js.
import { enginePointerHandlers } from './engine-perform-pointer.js'
import { engineInputHandlers } from './engine-perform-input.js'
import { engineMediaHandlers } from './engine-perform-media.js'
import { engineWindowHandlers } from './engine-perform-window.js'

const actionHandlers = Object.assign(Object.create(null), enginePointerHandlers, engineInputHandlers, engineMediaHandlers, engineWindowHandlers)

export const enginePerformMethods = {
  // Zero-cost click assist: reuse the UIA list that controlsHint already
  // captured at the end of the previous round to snap a raw x,y click to the
  // control's exact centre. Never performs a UIA round-trip on the hot path: if
  // no cached list exists (first round / after an earlier action in this batch)
  // the click just uses the given coordinates.
  async aimPoint(step) {
    let p = { x: undefined, y: undefined }
    if (step.x != null && step.y != null) p = this.toPx(step)
    if (step.item || step.x == null || typeof this.guard.hit !== 'function') return p
    try {
      const obs = this.guard.observation
      const cacheOk = obs && Array.isArray(obs.items) && obs.items.length &&
        typeof this.guard.now === 'function' && Math.abs(this.guard.now() - obs.at) < 15000
      if (!cacheOk) return p
      const it = this.guard.hit(step.x, step.y)
      if (it && typeof it.x === 'number' && typeof it.y === 'number') return this.toPx(it)
    } catch {}
    return p
  },

  async perform(step, check = () => this.check(), ctx = {}) {
    const { driver } = this
    const target = ctx.targetHwnd ?? step.item?.target?.window ?? this.guard.observation?.window ?? null
    const handler = actionHandlers[step.action]
    if (!handler) throw Error('Unsupported action')
    const result = await handler.call(this, step, check, ctx, target, driver)
    // Opening Notepad can press Ctrl+N itself to reach a blank tab. That own
    // input resets the system idle counter, so refresh the guard baseline or
    // the next takeover check mistakes it for the user and pauses the task.
    if (step.action === 'open' && typeof this.guard?.ownInput === 'function') await this.guard.ownInput()
    return result
  },
}