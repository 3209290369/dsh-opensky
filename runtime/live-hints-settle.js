// Screen settle sampling for LiveRunner before the next observation snapshot.
import { setTimeout as delay } from 'node:timers/promises'
import { toleranceSettle, settleWindowStart, deferToleranceSettle } from './live-settle-diff.js'
export const liveHintSettleMethods = {
  // ---- screen stabilisation + user takeover ("barge-in") ----------------
  // Live mode skips per-step verification; this keeps the next screenshot from
  // catching a menu fade, page load or other post-action animation mid-flight.
  async waitScreenSettled({ skip = false, signal, startedAt = null, deferFinal = false } = {}) {
    this._settleSampleReuse = false
    // Wait >=150 ms already settled; live.settleMs is the minimum delay
    // (default 90, clamped 0-2000); DSH_OPENSKY_LIVE_SETTLE overrides it; 0 disables.
    const raw = process.env.DSH_OPENSKY_LIVE_SETTLE
    let minMs = this.liveSettleMs ?? 90
    if (raw !== undefined && Number.isFinite(Number(raw))) minMs = Math.max(0, Math.min(2000, Number(raw)))
    if (skip || minMs === 0) return
    const maxMs = Math.max(minMs + 250, 480)
    const t0 = performance.now()
    // live.settleMs is a minimum wait, not exact-hash mode; keep the env override
    // and drivers without tolerance methods on the legacy minimum-delay path.
    const canTolerance = typeof this.driver?.markScreen === 'function' && typeof this.driver?.diffMark === 'function' &&
      typeof this.driver?.foreground === 'function'
    const earlySample = typeof this.driver?.settleSample === 'function' && raw === undefined && (this.liveSettleMs == null || canTolerance)
    if (!earlySample) await delay(minMs, undefined, { signal })
    if (typeof this.driver?.snap !== 'function') return
    const monitor = this.monitor || 'auto'
    // Sample the snapshot's auto-crop rect; tolerance settling is the default whenever supported.
    const sampleCrop = this.som && typeof this.driver.settleSample === 'function' ? (this.snapCrop || 'auto') : null
    if (earlySample && canTolerance) {
      const tol = { monitor, sampleCrop, t0: settleWindowStart(t0, startedAt), minMs, maxMs, signal, delay }
      if (deferFinal && sampleCrop) {
        const pending = await deferToleranceSettle(this.driver, tol)
        if (pending) return pending
      } else {
        const verdict = await toleranceSettle(this.driver, tol)
        if (verdict === 'stable' || verdict === 'timeout') return
      }
    }
    let prev = null
    let lightweight = typeof this.driver.settleSample === 'function'
    let stableSample = false
    while (performance.now() - t0 < maxMs) {
      signal?.throwIfAborted()
      const sampleStart = performance.now()
      let sample
      if (lightweight) {
        try { sample = await this.driver.settleSample(monitor, sampleCrop ?? undefined) } catch {
          signal?.throwIfAborted()
          lightweight = false
          prev = null
        }
      }
      if (!lightweight) {
        try {
          const img = await this.driver.snap({ maxEdge: 400, quality: 28, monitor })
          if (img?.jpeg) sample = Buffer.from(img.jpeg)
        } catch { signal?.throwIfAborted() }
      }
      if (!sample || (lightweight ? prev === sample : prev && sample.equals(prev))) {
        stableSample = lightweight && !!sample && prev === sample
        break
      }
      prev = sample
      const remaining = maxMs - (performance.now() - t0)
      if (remaining <= 0) break
      const next = Math.max(t0 + minMs, sampleStart + 55)
      const pause = Math.min(next - performance.now(), remaining)
      if (pause > 0) await delay(pause, undefined, { signal })
    }
    this._settleSampleReuse = stableSample
  },
}
