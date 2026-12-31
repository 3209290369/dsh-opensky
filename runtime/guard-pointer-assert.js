// Guard pointer target assertion for non-strict local commands and workflow replay.
import { staleObsError } from './guard-helpers.js'

export const guardPointerAssertMethods = {
  // Non-strict local commands / workflow replay: apply the same target-window
  // policy to pointer actions and item-bound UIA actions even when there is no
  // bound observation/rect to verify. Mocks/legacy hosts without windowAt keep
  // the historical behavior.
  async assertPointerTargets(step) {
    if (!step || step.browserRef || step.browser_ref) return
    const points = this.pointerPointsForStep(step)
    const canHit = typeof this.driver?.windowAt === 'function'
    const cache = new Map()
    let fgLoaded = false
    let fgHwnd = null
    const foregroundHwnd = async () => {
      if (!fgLoaded) {
        fgLoaded = true
        try { fgHwnd = (await this.driver?.foreground?.())?.hwnd ?? null } catch { fgHwnd = null }
      }
      return fgHwnd
    }
    if (points.length && canHit) {
      const view = this.view()
      const validView = view && [view.x, view.y, view.width, view.height].every(Number.isFinite) && view.width > 0 && view.height > 0
      const fg = await foregroundHwnd()
      for (const [gx, gy] of points) {
        const p = this.pointerPx(gx, gy)
        if (validView && (p.x < view.x || p.x >= view.x + view.width || p.y < view.y || p.y >= view.y + view.height)) {
          throw staleObsError(`the ${step.action} target (${p.x},${p.y}) is outside the current captured screen region. Take a fresh screenshot before acting`)
        }
        let hit = null
        try { hit = await this.driver.windowAt(p.x, p.y) } catch { hit = null }
        const hitHwnd = String(hit?.hwnd ?? hit ?? '').trim()
        await this.checkTargetWindowPolicy(hitHwnd, step, fg, cache)
      }
    }
    const owner = String(step.item?.target?.window ?? '').trim()
    if (owner && owner !== '0' && owner !== 'NaN' && typeof this.driver?.window === 'function') {
      const fg = await foregroundHwnd()
      if (!fg || String(fg) !== owner) await this.checkTargetWindowPolicy(owner, step, fg, cache)
    }
  },
}