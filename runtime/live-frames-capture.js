// LiveRunner fresh frame capture: snapshot request, observation binding and lastSnap update.
import { acquireFrame, probeCaptureResult } from './capture.js'
import { bindCapture } from './observation.js'
import { gateTaskFrame } from './live-task-window.js'
import {
  pickWindowSnapPrev, rememberCaptureSnap, syncWindowRef,
} from './window-objects.js'
import { uiaControlsFor } from './uia-diff.js'
import {
  applyGuardSurface, buildCaptureRequest, buildFrameMeta, buildLastSnap,
  normalizeCaptureRect, sameFrameBytes,
} from './live-frames-capture-state.js'
import { snapshotPerf } from './perf-trace.js'

export const liveFrameCaptureMethods = {
  async captureFrame({ monitor = null, keepOcr = false, signal, light = false, beforeDiff = false, beforeTarget = null, settleCheck = false, usePrefetch = false, deferUnstable = false, settleUnstable = null, settleDeadline = null } = {}) {
    const t0 = performance.now(); const guard = this.engine?.guard
    // A fresh frame invalidates earlier OCR text; only an in-call `ocr` result may carry over.
    if (guard && !keepOcr) {
      try { guard.ocr = null } catch {}
    }
    const prev = this.lastSnap?.pending ? this.lastSnap : await pickWindowSnapPrev(guard, this.driver, monitor, this.lastSnap); const tPrev = performance.now()
    // Consume the settle sample once: only this post-settle snapshot may crop
    // from the host's last sampled frame; a failed snap retries without it.
    const reuseSample = this._settleSampleReuse === true
    this._settleSampleReuse = false
    const { opts, request } = buildCaptureRequest({
      monitor,
      fallbackMonitor: this.monitor,
      snapMaxEdge: this.snapMaxEdge,
      snapQuality: this.snapQuality,
      som: light ? false : this.som,
      canSnap: typeof this.driver?.snap === 'function',
      snapCrop: this.snapCrop,
      prev,
      reuseSample,
      beforeDiff,
      beforeTarget,
      settleCheck, deferUnstable, usePrefetch,
    })
    const img = await acquireFrame(this.driver, request, opts, prev, signal, event => this.diag(event)); const tAcq = performance.now(); if (img?.settleProbe === true) return probeCaptureResult(this, img, t0)
    const reused = img.unchanged === true && !!(prev?.ref || prev?.pending)
    if (!reused && !img.jpeg?.length) throw Error('Snapshot contains no image data.')
    const frameGate = await gateTaskFrame(this, img.foreground || (reused ? prev?.fg : null)); const tGate = performance.now()
    if (!frameGate.ok) throw Error(frameGate.message)
    const sameBytes = sameFrameBytes(img, prev, reused)
    const tSave = performance.now()
    const deferSave = !reused && deferUnstable && typeof settleUnstable === 'function' && settleUnstable(img.settleDiff) &&
      (typeof settleDeadline !== 'number' || performance.now() + 30 < settleDeadline)
    const ref = reused ? (prev?.pending ? await this.saveFrame(prev.jpeg, signal) : prev.ref)
      : sameBytes ? prev.ref : deferSave ? null : await this.saveFrame(img.jpeg, signal, img.jpegBase64 || null)
    const saveMs = performance.now() - tSave; const tSaved = performance.now()
    const capture = normalizeCaptureRect(img, reused, prev)
    applyGuardSurface({ guard, img, capture, reused, prev, screenBounds: this.screenBounds })
    const meta = buildFrameMeta({ img, capture, reused, prev, snapMaxEdge: this.snapMaxEdge })
    let controls = ''
    let obsId = null
    let fg = null
    let observedItems = null
    if (guard) {
      try { fg = img.foreground || (reused ? prev?.fg : null) || (typeof this.driver?.foreground === 'function' ? await this.driver.foreground() : null) } catch {}
      if (fg?.dpi != null) meta.dpi = fg.dpi
      if (fg?.hwnd) syncWindowRef(guard, fg)
    }
    signal?.throwIfAborted()
    const obs = await bindCapture(guard, light ? [] : img.items, fg, meta, signal); const tBound = performance.now()
    if (obs) {
      obsId = obs.id
      observedItems = obs.items || []
      if (this.uiaHints && !light) controls = uiaControlsFor(this, guard, fg, observedItems)
    } else if (!light && !guard?.refreshItems && !guard?.adoptSnapshot) {
      controls = await this.controlsHint(30, 1100).catch(() => '')
    }
    const tEnd = performance.now(); const currentItems = observedItems ?? (!guard && Array.isArray(img.items) ? img.items : [])
    const lastItems = currentItems.map((it) => ({ id: it.id, name: it.name, role: it.role, x: it.x, y: it.y, w: it.w, h: it.h }))
    const fullItems = currentItems
    // A fresh frame without monitor metadata must not inherit the previous frame's monitor.
    const monInfo = img.monitor || (reused ? prev?.monitor : null) || null
    const monCount = Array.isArray(img.monitors) ? img.monitors.length : (reused ? (prev?.monitorCount ?? null) : null)
    // Keep a private JPEG copy: callers may reuse/mutate their buffer after the snapshot returns.
    this.lastSnap = buildLastSnap({
      img, prev, ref, meta, fg, capture, reused, sameBytes,
      items: lastItems, fullItems, monitor: monInfo, monitorCount: monCount,
    })
    if (!ref) this.lastSnap.pending = true
    if (!light) rememberCaptureSnap(guard, fg, { snap: this.lastSnap, controls, obsId })
    if (this.runStats) this.runStats[reused || sameBytes ? 'reused' : 'frames']++
    const perf = snapshotPerf(t0, tPrev, tAcq, tGate, saveMs, tSaved, tBound, tEnd, img.timings); this.lastSnapPerf = perf
    if (Array.isArray(this.snapTrace)) this.snapTrace.push(perf)
    this.diag({ type: 'snapshot', reused: reused || sameBytes, sameBytes, capture: capture?.mode || 'full', monitor: monInfo?.index ?? null, edge: this.snapMaxEdge, bytes: meta.bytes || null, items: lastItems.length, perf })
    return { ref, controls, obsId, fg, monitor: this.lastSnap.monitor, capture, beforeDiff: img.beforeDiff || null, settleDiff: img.settleDiff || null, pending: !ref }
  }
}