// Numeric-only phase timing helpers shared by snapshots, guarded calls and act receipts.
const round1 = (n) => Math.round(n * 10) / 10
const putNum = (target, key, value) => {
  if (typeof value === 'number' && Number.isFinite(value)) target[key] = round1(value)
}

export function snapshotPerf(t0, tPrev, tAcq, tGate, saveMs, tSaved, tBound, tEnd, hostTimings) {
  const perf = {
    totalMs: round1(tEnd - t0),
    prevMs: round1(tPrev - t0),
    acquireMs: round1(tAcq - tPrev),
    gateMs: round1(tGate - tAcq),
    saveMs: round1(saveMs),
    bindMs: round1(tBound - tSaved),
    ctlMs: round1(tEnd - tBound),
  }
  const h = hostTimings && typeof hostTimings === 'object' ? hostTimings : {}
  putNum(perf, 'hostPrepMs', h.prep)
  putNum(perf, 'hostCaptureMs', h.capture ?? h.start)
  putNum(perf, 'hostUiaMs', h.uia)
  putNum(perf, 'hostHashMs', h.hash)
  putNum(perf, 'hostRenderMs', h.render)
  return perf
}

export function createCallTimer() {
  const start = performance.now()
  let last = start
  const out = {}
  const lap = (key) => {
    const now = performance.now()
    out[key] = round1(now - last)
    last = now
  }
  return {
    lap,
    finish() {
      out.callMs = round1(performance.now() - start)
      for (const key of ['stepsMs', 'zoomMs', 'settleMs', 'refreshMs']) out[key] ??= 0
      return out
    },
  }
}