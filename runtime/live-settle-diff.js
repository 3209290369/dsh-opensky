// Pixel-tolerant settle loop for active windows whose caret, spinner or
// streaming text keeps the strict screen hash changing every sample.
import { setTimeout as delay } from 'node:timers/promises'
const MIN_CHANGED = 400
const CHANGE_SHARE = 0.0015
const FRAME_GAP_MS = 30

export function parseSettleSample(sample) {
  const m = /^(-?\d+):\{X=(-?\d+),Y=(-?\d+),Width=(\d+),Height=(\d+)\}:[0-9a-f]+$/.exec(String(sample ?? ''))
  if (!m) return null
  const width = Number(m[4])
  const height = Number(m[5])
  if (!(width > 0 && height > 0)) return null
  return { hwnd: m[1], rect: { x: Number(m[2]), y: Number(m[3]), width, height } }
}

function fgKey(fg) {
  const r = fg?.rect
  const rect = Array.isArray(r) ? r.join(',') : (r && typeof r === 'object' ? [r.x, r.y, r.width ?? r.w, r.height ?? r.h].join(',') : '')
  return `${fg?.hwnd ?? ''}|${rect}`
}

function limitFor(total) {
  return Math.max(MIN_CHANGED, Math.floor(total * CHANGE_SHARE))
}

export function settleDiffUnstable(diff) {
  return !!(diff && diff.mismatch !== true && diff.total > 0 && diff.changed > limitFor(diff.total))
}

async function finalizePending(host, snap, signal) {
  if (!snap?.pending || snap.ref) return snap
  const cur = host.lastSnap
  if (!cur?.pending || !cur.jpeg || typeof host.saveFrame !== 'function') return snap
  const ref = await host.saveFrame(cur.jpeg, signal)
  cur.ref = ref; cur.pending = false
  snap.ref = ref; snap.pending = false
  return snap
}

export const SETTLE_BACKDATE_MAX_MS = 20

// Credit only the short post-action bookkeeping (after-state focus probe etc.)
// that already elapsed after the last input, capped so a long tail can never
// collapse the observation window after the baseline capture.
export function settleWindowStart(now, startedAt, maxBackdate = SETTLE_BACKDATE_MAX_MS) {
  if (!Number.isFinite(startedAt)) return now
  const credit = Math.min(Math.max(now - startedAt, 0), maxBackdate)
  return now - credit
}

function toleranceMode(driver) {
  if (typeof driver?.settleSample !== 'function' || typeof driver?.foreground !== 'function' ||
    typeof driver?.diffMark !== 'function') return null
  const combinedMark = driver?.hostKind === 'rust' && typeof driver?.markSample === 'function'
  if (!combinedMark && typeof driver?.markScreen !== 'function') return null
  return { combinedMark }
}

async function takeToleranceBaseline(driver, { monitor, sampleCrop, signal, combinedMark }) {
  let sample = null
  let parsed = null
  let marked = false
  if (combinedMark) {
    try { sample = await driver.markSample(monitor, sampleCrop ?? undefined) } catch { signal?.throwIfAborted() }
    parsed = parseSettleSample(sample)
    marked = !!parsed
  }
  if (!parsed) {
    try { sample = await driver.settleSample(monitor, sampleCrop ?? undefined) } catch { signal?.throwIfAborted(); return null }
    parsed = parseSettleSample(sample)
  }
  if (!parsed) return null
  let fg
  try { fg = await driver.foreground() } catch { signal?.throwIfAborted(); return null }
  if (String(fg?.hwnd ?? '') !== parsed.hwnd) return null
  if (!marked) {
    try { if (!(await driver.markScreen({ rect: parsed.rect }))) return null } catch { signal?.throwIfAborted(); return null }
  }
  return { rect: parsed.rect, fg: fgKey(fg) }
}

// Defer the final stability verdict to the numbered snapshot: capture the
// baseline mark, wait the minimum settle interval, and return a runner that
// checks settleDiff on the snapshot capture. Unstable snapshots advance the
// mark host-side so the next retry compares frame-to-frame without another
// GDI capture; mismatches fall back to the blocking tolerance loop.
export async function deferToleranceSettle(driver, { monitor, sampleCrop, t0, minMs, maxMs, signal, delay: wait }) {
  if (!sampleCrop) return null
  const mode = toleranceMode(driver)
  if (!mode) return null
  const baseline = await takeToleranceBaseline(driver, { monitor, sampleCrop, signal, combinedMark: mode.combinedMark })
  if (!baseline) return null
  let prefetched = false
  if (driver.hostKind === 'rust' && typeof driver.prefetchUia === 'function') {
    try {
      await driver.prefetchUia({ monitor, crop: sampleCrop })
      prefetched = true
    } catch { signal?.throwIfAborted() }
  }
  const left = maxMs - (performance.now() - t0)
  if (left <= 0) return null
  const pause = Math.min(t0 + minMs - performance.now(), left)
  if (pause > 0) await wait(pause, undefined, { signal })
  const state = { t0, minMs, maxMs, baseline, prefetched }
  state.run = (host, args) => snapshotWithSettle(host, args, state, args?.signal ?? signal)
  return state
}

async function snapshotWithSettle(host, args, state, signal) {
  let fallback = false
  while (true) {
    signal?.throwIfAborted()
    const usePrefetch = state.prefetched === true
    state.prefetched = false
    const deferUnstable = state.t0 + state.maxMs - performance.now() > 120
    const snap = fallback
      ? await host.annotatedSnap(args)
      : await host.annotatedSnap({ ...args, settleCheck: true, deferUnstable, settleUnstable: settleDiffUnstable, settleDeadline: state.t0 + state.maxMs, ...(usePrefetch ? { usePrefetch: true } : {}) })
    signal?.throwIfAborted()
    if (fallback) return snap
    const diff = snap?.settleDiff
    const sameFg = fgKey(snap?.fg) === state.baseline.fg
    if (sameFg && diff && diff.mismatch !== true && diff.total > 0) {
      if (!snap?.probe && diff.changed <= limitFor(diff.total)) return finalizePending(host, snap, signal)
      const left = state.maxMs - (performance.now() - state.t0)
      if (left <= 0) return snap?.probe ? await host.annotatedSnap(args) : finalizePending(host, snap, signal)
      await delay(Math.min(FRAME_GAP_MS, left), undefined, { signal })
      continue
    }
    // Foreground changed or the host cannot compare against the settle mark:
    // keep the original blocking settle semantics, then take one plain frame.
    await host.waitScreenSettled({ signal })
    fallback = true
  }
}

export async function toleranceSettle(driver, { monitor, sampleCrop, t0, minMs, maxMs, signal, delay }) {
  const mode = toleranceMode(driver)
  if (!mode) return 'unsupported'
  const takeBaseline = () => takeToleranceBaseline(driver, { monitor, sampleCrop, signal, combinedMark: mode.combinedMark })
  let baseline = await takeBaseline()
  if (!baseline) return 'unsupported'
  let atMin = true
  while (true) {
    signal?.throwIfAborted()
    const left = maxMs - (performance.now() - t0)
    if (left <= 0) return 'timeout'
    const target = atMin ? t0 + minMs : performance.now() + FRAME_GAP_MS
    atMin = false
    const pause = Math.min(target - performance.now(), left)
    if (pause > 0) await delay(pause, undefined, { signal })
    if (maxMs - (performance.now() - t0) <= 0) return 'timeout'
    let now
    try { now = await driver.foreground() } catch { signal?.throwIfAborted(); return 'unsupported' }
    if (fgKey(now) !== baseline.fg) {
      baseline = await takeBaseline()
      if (!baseline) return 'unsupported'
      continue
    }
    let diff
    try { diff = await driver.diffMark() } catch { signal?.throwIfAborted(); return 'unsupported' }
    if (!diff || diff.mismatch || !(diff.total > 0)) return 'unsupported'
    if (diff.changed <= limitFor(diff.total)) return 'stable'
    if (maxMs - (performance.now() - t0) <= 0) return 'timeout'
    try { if (!(await driver.markScreen({ rect: baseline.rect }))) return 'unsupported' } catch { signal?.throwIfAborted(); return 'unsupported' }
  }
}