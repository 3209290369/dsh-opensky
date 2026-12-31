// Guard observation items: UIA scan/cache, observation installation, snapshot metadata and read-only scans.
import { mapControls, sameSurface } from './observation.js'
import { TREE_TTL } from './guard-helpers.js'

// UIA items only (no screenshot / frame capture). A scan is reused across
// rounds while the same window stays in front and the list is younger than
// TREE_TTL (e.g. after typing, when the control tree did not change); any
// click/press/open clears observation and forces a fresh scan next time.
//
// Every observation gets a fresh id and fresh element tokens. In live mode
// newObservation:true is used once per returned screenshot, so an id/token
// from an older round can never be replayed against a newer screen.
export async function refreshItems({ force = false, newObservation = false, snapshot = null } = {}) {
  const fg = await this.driver.foreground()
  const prev = this.observation
  const currentView = this.view()
  const sameRect = (a, b) => (
    Array.isArray(a) && Array.isArray(b) && a.length >= 4 && b.length >= 4 &&
    a.slice(0, 4).every((v, i) => Number(v) === Number(b[i]))
  )
  // Item coordinates are captured on the 0-1000 grid of the view at scan
  // time. Reusing them after the window moved/resized (or the captured
  // surface changed) would map every click/type target to the wrong pixel.
  // Missing rect/DPI must fail closed instead of reusing old grid coordinates.
  const validRect = (a) => (
    Array.isArray(a) && a.length >= 4 &&
    a.slice(0, 4).every((v) => v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v)))
  )
  const sameWindowRect = validRect(prev?.rect) && validRect(fg?.rect) && sameRect(prev.rect, fg.rect)
  const sameView = sameSurface(prev?.screen, currentView)
  const sameDpi = prev?.dpi != null && fg?.dpi != null &&
    Number.isFinite(Number(prev.dpi)) && Number.isFinite(Number(fg.dpi)) &&
    Number(prev.dpi) === Number(fg.dpi)
  const sameTree = !!(
    prev?.itemsScanned && Array.isArray(prev.items) &&
    prev.window != null && fg?.hwnd != null &&
    String(prev.window) === String(fg.hwnd) && prev.title === fg.title &&
    prev.pid === (fg.pid ?? null) && prev.process === (fg.process ?? null) &&
    sameWindowRect && sameView && sameDpi &&
    this.now() - prev.itemsAt < TREE_TTL
  )
  if (!force && !newObservation && sameTree) {
    prev.app = fg
    return prev
  }
  let items
  let itemsAt
  let reused = false
  if (!force && newObservation && sameTree) {
    // The UIA tree is recent and belongs to the same window: reuse it, but
    // mint a new observation id + tokens so the old round cannot be replayed.
    items = prev.items.map(({ token, obsId, ...rest }) => ({ ...rest }))
    itemsAt = prev.itemsAt
    reused = true
  } else {
    // Bind the scan to the window whose geometry was just measured: scanning
    // the unnamed foreground would return another window's controls if focus
    // changes between foreground() and uia(), producing clickable controls
    // on the wrong grid/window.
    const raw = await this.driver.uia({ maxItems: 40, maxNodes: 300, ...(fg?.hwnd ? { hwnd: fg.hwnd } : {}) })
    items = mapControls(raw, fg, currentView)
    itemsAt = this.now()
  }
  return this.installObservation({ fg, items, itemsAt, reused, prev, snapshot })
}

export function installObservation({ fg, items, itemsAt, reused = false, prev = null, snapshot = null, at = this.now() }) {
  this.obsSeq += 1
  const id = `obs_${this.obsSeq}_${Math.floor(at)}`
  const tokened = items.map((it, idx) => ({
    ...it,
    id: (typeof it.id === 'number' || (typeof it.id === 'string' && /^[1-9]\d*$/.test(it.id.trim()))) && Number.isInteger(Number(it.id)) && Number(it.id) > 0 ? Number(it.id) : idx + 1,
    token: `e${this.obsSeq}_${idx + 1}`,
    obsId: id,
  }))
  const obs = {
    id,
    seq: this.obsSeq,
    frame: reused ? (prev?.frame ?? null) : null,
    snapshot: snapshot || (reused ? (prev?.snapshot ?? null) : null),
    items: tokened,
    window: fg?.hwnd ?? null,
    pid: fg?.pid ?? null,
    process: fg?.process ?? null,
    rect: Array.isArray(fg?.rect) ? fg?.rect.slice() : null,
    dpi: fg?.dpi ?? null,
    screen: this.view(),
    title: fg?.title ?? '',
    app: fg || null,
    at,
    itemsAt,
    itemsScanned: true,
    expiresAt: at + this.obsTtl,
  }
  this.numbered = null
  this.observation = obs
  return obs
}

// Attach metadata about the live screenshot that this observation backs
// (dimensions/physical screen/bytes). Binding dims are informational but are
// compared in tests and diagnostics; they never trigger a second capture.
export function attachSnapshot(obsId, meta) {
  const obs = this.observation
  if (!obs || (obsId && obs.id !== obsId) || !meta) return obs
  obs.snapshot = { ...(obs.snapshot || {}), ...meta }
  return obs
}

// Read-only UIA probe used by waitFor/wait conditions: returns mapped items
// without replacing the current observation (so a polling wait never breaks
// observation binding). Does not touch observation id/tokens/seq.
export async function scanItems() {
  const fg = await this.driver.foreground()
  const raw = await this.driver.uia({ maxItems: 40, maxNodes: 300, ...(fg?.hwnd ? { hwnd: fg.hwnd } : {}) })
  const items = mapControls(raw, fg, this.view())
  return { items, window: fg.hwnd, title: fg.title, app: fg, at: this.now(), itemsAt: this.now(), itemsScanned: true }
}
