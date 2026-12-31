// Guard pointer token resolution and pointer point derivation.
import { staleObsError } from './guard-helpers.js'

export const guardPointerTokenMethods = {
  // Resolve an element token from the observation the model was shown. Tokens
  // are bound to one obs id, so a token from an older screenshot fails closed.
  resolveToken(token, obs = this.observation) {
    const t = String(token ?? '').trim()
    if (!t) throw Error('Unknown element token.')
    if (!obs) throw staleObsError('no active observation')
    // Fail closed even when a caller invokes resolveToken directly (workflow
    // replay / helper paths), not only through verifyObservation().
    if (obs.expiresAt == null || !Number.isFinite(Number(obs.expiresAt))) {
      throw staleObsError(`observation ${obs.id || ''} has no valid expiry — use a token from the latest screenshot`)
    }
    if (this.now() > Number(obs.expiresAt)) {
      throw staleObsError(`observation ${obs.id || ''} expired — use a token from the latest screenshot`)
    }
    const item = (obs.items || []).find((it) => it.token === t)
    if (!item) throw staleObsError(`unknown or expired element token "${t.slice(0, 40)}" — use a {token} from the latest Named controls list`)
    return item
  },

  pointerPointsForStep(step) {
    if (!step || !['click', 'double_click', 'right_click', 'drag', 'scroll', 'move'].includes(step.action)) return []
    const num = (v) => v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v))
    const hasXY = (x, y) => num(x) && num(y)
    const points = []
    if (step.action === 'drag') {
      if (hasXY(step.x, step.y)) points.push([Number(step.x), Number(step.y)])
      if (hasXY(step.w, step.h)) points.push([Number(step.w), Number(step.h)])
    } else if (step.action === 'scroll') {
      // Mirrors the engine: an explicit x,y anchors the wheel there; otherwise
      // the anchor is the centre of the current capture surface.
      points.push(hasXY(step.x, step.y) ? [Number(step.x), Number(step.y)] : [500, 500])
    } else if (hasXY(step.x, step.y)) {
      points.push([Number(step.x), Number(step.y)])
    }
    return points
  },
}
