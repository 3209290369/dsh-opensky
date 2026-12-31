// BrowserCDP scroll methods: wheel dispatch with verified scroll offset polling.
import { BROWSER_SCROLL_LIMIT } from './cdp-core.js'

export const cdpScrollMethods = {
  async _scrollOffset() {
    try {
      const v = await this.rawEvaluate(`(() => {
        const doc = document;
        const se = doc.scrollingElement || doc.documentElement || doc.body;
        let y = Number((typeof scrollY === 'number' ? scrollY : (se && se.scrollTop)) || 0) || 0;
        try {
          const cx = typeof innerWidth === 'number' ? innerWidth / 2 : 0;
          const cy = typeof innerHeight === 'number' ? innerHeight / 2 : 0;
          const start = typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(cx, cy) : null;
          let node = start;
          let depth = 0;
          // Sum every scrollable ancestor, not only the innermost one: when an
          // inner list reaches its edge the browser chains the wheel to an outer
          // scroller/page. Tracking only the first ancestor would read 0 there
          // and report a no-op even though the page actually scrolled.
          while (node && depth++ < 24) {
            if (node !== se && node !== doc.documentElement && node !== doc.body) {
              const cs = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null;
              const oy = String((cs && cs.overflowY) || '');
              if (/(auto|scroll|overlay)/.test(oy) && Number(node.scrollHeight) > Number(node.clientHeight) + 1) {
                y += Number(node.scrollTop) || 0;
              }
            }
            node = node.parentElement || null;
          }
        } catch (e) {}
        return Math.round(y);
      })()`, { timeoutMs: 1500 })
      const n = (v == null || typeof v === 'boolean' || (typeof v === 'string' && v.trim() === '')) ? NaN : Number(v)
      return Number.isFinite(n) ? n : null
    } catch {
      return null
    }
  },

  async scrollBy(dy) {
    this.scrollUnverified = false
    const vp = await this._viewport()
    const amount = Math.max(-BROWSER_SCROLL_LIMIT, Math.min(BROWSER_SCROLL_LIMIT, Number(dy) || 0))
    const before = await this._scrollOffset()
    // Without a baseline offset we cannot tell what the wheel changed. Do not
    // dispatch through CDP at all: null tells the engine to use the native
    // wheel lane once instead of reporting an unverified distance.
    if (before == null) return null
    try {
      await this.cdp('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x: Math.round(vp.width / 2), y: Math.round(vp.height / 2),
        deltaX: 0, deltaY: amount, modifiers: 0,
      })
    } catch (e) {
      // The wheel event may already have reached the page before a CDP
      // timeout/close. Mark it ambiguous so the engine never re-sends the same
      // scroll through the OS wheel lane.
      const err = e instanceof Error ? e : Error(String(e))
      err.ambiguousInput = true
      throw err
    }
    // Wheel scrolling may animate (Chrome's default smooth scroll can take
    // 100-300 ms), so a single 20 ms read reports 0 or a partial distance.
    // Poll until the expected delta is reached, or the offset stays unchanged
    // for a few samples / the bounded deadline expires.
    const expected = Math.round(amount)
    const started = Date.now()
    let last = null
    let stable = 0
    for (let i = 0; i < 24; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      const cur = await this._scrollOffset()
      if (cur == null) {
        const err = Error('Browser scroll offset could not be verified after dispatching the wheel event.')
        err.ambiguousInput = true
        throw err
      }
      if (expected !== 0
        && cur !== before
        && Math.sign(cur - before) === Math.sign(expected)
        && Math.abs(cur - before) >= Math.abs(expected)) {
        last = cur
        break
      }
      if (last != null && cur === last) {
        stable++
        if (stable >= 3) break
      } else {
        stable = 0
      }
      last = cur
      if (Date.now() - started >= 420) break
    }
    if (last == null) {
      const err = Error('Browser scroll offset could not be verified after dispatching the wheel event.')
      err.ambiguousInput = true
      throw err
    }
    const delta = Math.round(last - before)
    // A readable native offset that never moved after the wheel event is not
    // proof of a no-op: pages with custom wheel handlers / virtualized scrollers
    // may scroll without changing scrollTop/scrollY. Let the caller report it as
    // unverified (check the screenshot before retrying) instead of claiming the
    // scroll definitely had no effect, and never dispatch a second native wheel.
    if (delta === 0) this.scrollUnverified = true
    return delta
  },
}
