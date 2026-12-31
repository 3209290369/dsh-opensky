// Guard pointer checks binding an action to the current captured region and observation window.
import { staleObsError } from './guard-helpers.js'

export const guardPointerObservationMethods = {
  // Validate that an observation is still safe to act on: it is the current
  // observation (not replaced), within TTL, and the foreground window identity
  // (hwnd/pid/title/bounds/class/DPI) has not changed. Throws STALE_OBSERVATION.
  // Pointer actions must land inside the current captured region and on a
  // verified target window. Explicit monitor/all captures can include windows
  // outside the foreground app, and always-on-top windows can cover part of
  // the foreground window; rectangle containment alone would let a click hit
  // the wrong app while policy only checked the foreground app.
  async assertPointerWithinObservation(step, obs) {
    if (!step || !obs || !Array.isArray(obs.rect) || step.browserRef || step.browser_ref) return
    if (!['click', 'double_click', 'right_click', 'drag', 'scroll', 'move', 'setValue'].includes(step.action)) return
    const rect = obs.rect.map(Number)
    const hasRect = rect.length >= 4 && rect.slice(0, 4).every(Number.isFinite) && rect[2] > 0 && rect[3] > 0
    const points = this.pointerPointsForStep(step)
    const view = this.view()
    const right = view.x + view.width
    const bottom = view.y + view.height
    const canHitTest = typeof this.driver?.windowAt === 'function'
    const cache = new Map()
    for (const [gx, gy] of points) {
      const p = this.pointerPx(gx, gy)
      // Windows RECT right/bottom are exclusive; never accept the boundary
      // pixel itself, which belongs to the area outside the capture.
      if (p.x < view.x || p.x >= right || p.y < view.y || p.y >= bottom) {
        throw staleObsError(
          `the ${step.action} target (${p.x},${p.y}) is outside the current captured screen region. Take a fresh screenshot before acting`,
        )
      }
      if (!canHitTest) {
        // Legacy/mocked host without hit-testing: stay conservative and only
        // allow actions inside the observed foreground window.
        if (!hasRect || p.x < rect[0] || p.x >= rect[0] + rect[2] || p.y < rect[1] || p.y >= rect[1] + rect[3]) {
          throw staleObsError(
            `the ${step.action} target (${p.x},${p.y}) is outside the observed foreground window "${String(obs.title || '').slice(0, 60)}". Use monitor "auto" or bring the target window to the foreground before acting`,
          )
        }
        continue
      }
      let hit = null
      try { hit = await this.driver.windowAt(p.x, p.y) } catch { hit = null }
      const hitHwnd = String(hit?.hwnd ?? hit ?? '').trim()
      await this.checkTargetWindowPolicy(hitHwnd, step, obs.window, cache)
    }
    // Background UIA actions (setValue and item-bound clicks) act on
    // item.target.window even when the pointer is not on that window; validate
    // the item's owning window against its own policy too.
    const owner = String(step.item?.target?.window ?? '').trim()
    if (owner && owner !== '0' && owner !== 'NaN') {
      await this.checkTargetWindowPolicy(owner, step, obs.window, cache)
    }
  },
}