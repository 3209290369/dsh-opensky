// Engine pointer handlers: pointer move, drag and browser/native wheel scrolling.
import { BROWSER_SCROLL_LIMIT } from '../browser-cdp.js'

export const engineMotionHandlers = {
  async move(step, check, ctx, target, driver) {
    const p = this.toPx(step)
    await this.withBorrow(target, () => driver.move(p.x, p.y))
    await this.guard.ownInput()
    return 'Moved the pointer'
  },

  async drag(step, check, ctx, target, driver) {
    const nx = Number(step.x), ny = Number(step.y), nw = Number(step.w), nh = Number(step.h)
    if (![nx, ny, nw, nh].every(Number.isFinite)) throw Error('drag requires numeric x, y, w, h')
    const clamp = (v) => Math.max(0, Math.min(1000, v))
    const from = this.toPx({ x: clamp(nx), y: clamp(ny) })
    const to = this.toPx({ x: clamp(nw), y: clamp(nh) })
    await this.withBorrow(target, () => driver.drag(from, to))
    await this.guard.ownInput()
    return 'Dragged'
  },

  async scroll(step, check, ctx, target, driver) {
    const rawDy = Number(step.dy)
    const dy = Number.isFinite(rawDy) ? Math.max(-20000, Math.min(20000, Math.trunc(rawDy))) : 0
    if (!dy) return 'Scrolled 0'
    // Web pages: wheel the DOM page directly through CDP (no OS pointer).
    // An explicit grid point (x/y) asks to scroll under that element/sidebar,
    // which CDP's viewport-center wheel cannot honour — use the native lane.
    if (this.browser && this.browser.enabled !== false && step.x == null && step.y == null) {
      try {
        const att = await this.browserAttached()
        if (att) {
          const scrolled = await this.browser.scrollBy(dy)
          // null means the offset could not be read before dispatching
          // anything: fall through to the native wheel lane instead of
          // claiming the requested distance. Post-dispatch failures throw
          // ambiguousInput above so the wheel event is never sent twice.
          if (Number.isFinite(scrolled)) {
            const actual = Math.max(-BROWSER_SCROLL_LIMIT, Math.min(BROWSER_SCROLL_LIMIT, Math.trunc(scrolled)))
            if (actual === 0) {
              if (this.browser.scrollUnverified === true) {
                return 'Browser scroll was dispatched, but native scroll offset did not change (0; page edge, non-scrollable page, or a custom wheel handler). Check the next screenshot before retrying; do not assume it had no effect.'
              }
              return 'Browser DOM scroll had no effect (0; page may be at its top/bottom edge or not scrollable)'
            }
            return 'Browser DOM scrolled ' + (actual < 0 ? 'up ' : 'down ') + Math.abs(actual)
          }
        }
      } catch (e) {
        // Never re-send the same scroll through the OS wheel after an
        // ambiguous CDP dispatch: the page may already have scrolled.
        if (e?.ambiguousInput) throw e
      }
    }
    // Anchor the wheel at the requested grid point, or at the centre of the
    // current target surface when none was given. This also applies in
    // local mode: without coordinates the OS wheel is delivered to whatever
    // window happens to be under the user's pointer.
    const at = step.x != null && step.y != null
      ? this.toPx(step)
      : this.toPx({ x: 500, y: 500 })
    await this.withBorrow(target, () => driver.scroll(dy, at))
    await this.guard.ownInput()
    return 'Scrolled ' + (dy < 0 ? 'up ' : 'down ') + Math.abs(dy)
  },
}
