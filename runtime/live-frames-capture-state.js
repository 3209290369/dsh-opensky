// Live frame capture helpers: request building, crop normalization, guard surface binding, metadata and lastSnap composition.
const num = (v) => (v == null || typeof v === 'boolean' || (typeof v === 'string' && v.trim() === '') ? NaN : Number(v))

// Merge this snapshot's monitor preference (trimmed, falling back to the runner
// default) with the Set-of-Mark crop and previous-frame reuse hints.
export function buildCaptureRequest({
  monitor, fallbackMonitor, snapMaxEdge, snapQuality, som, canSnap, snapCrop, prev, reuseSample,
  beforeDiff, beforeTarget, settleCheck, usePrefetch, deferUnstable,
}) {
  const monPref = monitor != null && String(monitor).trim() ? String(monitor).trim() : (fallbackMonitor || 'auto')
  const opts = { maxEdge: snapMaxEdge, quality: snapQuality, monitor: monPref }
  let request = opts
  if (som && canSnap) {
    request = { ...opts, numbers: true, crop: snapCrop }
    if (reuseSample) request.reuseSample = true
    if (settleCheck) request.settleCheck = true
    if (deferUnstable) request.deferUnstable = true
    if (usePrefetch) request.usePrefetch = true
    if (beforeDiff) {
      request.beforeDiff = true
      if (beforeTarget && beforeTarget.w > 0 && beforeTarget.h > 0) {
        request.beforeTarget = [beforeTarget.x, beforeTarget.y, beforeTarget.w, beforeTarget.h].map((n) => Math.round(Number(n) || 0))
      }
    }
    if (prev?.fullItems?.length || prev?.items?.length) request.prevItems = (prev?.fullItems?.length ? prev.fullItems : prev.items)
    if ((prev?.ref || prev?.pending) && prev?.capture && prev?.visualHash && prev?.pixelHash && prev?.itemsSig) {
      request.reuse = {
        hwnd: String(prev.fg?.hwnd ?? ''),
        title: String(prev.fg?.title ?? ''),
        capture: prev.capture,
        visualHash: prev.visualHash,
        pixelHash: prev.pixelHash,
        itemsSig: prev.itemsSig,
        maxEdge: snapMaxEdge,
        quality: snapQuality,
        ...(prev.monitor?.index != null ? { monitorIndex: prev.monitor.index } : {}),
      }
    }
  }
  return { opts, request }
}

// Exact JPEG equality saves attachment I/O only. It must never authorize
// carrying forward window, geometry, monitor or UIA state.
export function sameFrameBytes(img, prev, reused) {
  return !reused && !!prev?.ref && Buffer.isBuffer(prev.jpeg) &&
    img.jpeg instanceof Uint8Array && prev.jpeg.equals(img.jpeg)
}

// Normalize the host's capture rect. Reused captures may fall back to the
// previous crop; a fresh frame without a valid rect uses the monitor fallback.
export function normalizeCaptureRect(img, reused, prev) {
  const capX = num(img.capture?.x), capY = num(img.capture?.y), capW = num(img.capture?.w), capH = num(img.capture?.h)
  return img.capture && [capX, capY, capW, capH].every(Number.isFinite) && capW > 0 && capH > 0
    ? { x: capX, y: capY, w: capW, h: capH, ...(img.capture.mode ? { mode: String(img.capture.mode) } : {}) }
    : (reused && prev?.capture ? { ...prev.capture } : null)
}

// Bind the active 0-1000 grid to the capture rect, or fall back to the full
// monitor/desktop rect for a fresh frame without a window-crop rectangle.
export function applyGuardSurface({ guard, img, capture, reused, prev, screenBounds }) {
  if (guard && capture) {
    guard.bounds = { x: capture.x, y: capture.y, width: capture.w, height: capture.h }
    if (typeof guard.setSurface === 'function') {
      guard.setSurface({ x: capture.x, y: capture.y, width: capture.w, height: capture.h }, { monitor: img.monitor || (reused ? prev?.monitor : null) || null })
    }
  } else if (guard && !reused) {
    const sc = img.screen || {}
    const sx = num(sc.x ?? sc.left), sy = num(sc.y ?? sc.top)
    const swScreen = num(sc.width), shScreen = num(sc.height)
    const full = [sx, sy, swScreen, shScreen].every(Number.isFinite) && swScreen > 0 && shScreen > 0
      ? { x: sx, y: sy, width: swScreen, height: shScreen }
      : (screenBounds ? { ...screenBounds } : null)
    if (full) {
      guard.bounds = full
      if (typeof guard.setSurface === 'function') guard.setSurface(full, { monitor: img.monitor || null })
    } else if (typeof guard.clearSurface === 'function') {
      guard.clearSurface()
    }
  }
}

// Build the frame metadata; reused captures keep prior scaled dimensions and
// only refresh DPI from the current foreground sample when available.
export function buildFrameMeta({ img, capture, reused, prev, snapMaxEdge }) {
  const screen = img.screen || {}
  const sw = capture ? capture.w : (img.width ?? screen.width ?? null)
  const sh = capture ? capture.h : (img.height ?? screen.height ?? null)
  const scale = sw && sh && Math.max(sw, sh) > snapMaxEdge ? snapMaxEdge / Math.max(sw, sh) : 1
  if (reused && prev?.meta) {
    return { ...prev.meta, dpi: img.foreground?.dpi ?? prev.meta.dpi ?? null }
  }
  return {
    width: sw,
    height: sh,
    scaledWidth: img.scaledWidth ?? (sw ? Math.max(2, Math.round(sw * scale)) : null),
    scaledHeight: img.scaledHeight ?? (sh ? Math.max(2, Math.round(sh * scale)) : null),
    screenWidth: img.width ?? screen.width ?? sw,
    screenHeight: img.height ?? screen.height ?? sh,
    dpi: img.foreground?.dpi ?? null,
    bytes: img.jpeg?.length ?? img.bytes ?? null,
  }
}

// Compose the lastSnap record, keeping a private JPEG copy for later sameBytes
// comparisons and never inheriting monitor state on a fresh frame.
export function buildLastSnap({
  img, prev, ref, meta, fg, capture, reused, sameBytes, items, fullItems, monitor, monitorCount,
}) {
  const frameJpeg = reused || sameBytes
    ? prev.jpeg
    : img.jpeg instanceof Uint8Array ? Buffer.from(img.jpeg) : null
  return {
    key: Symbol(), ref, meta, fg, capture, repeatImage: reused || sameBytes,
    jpeg: frameJpeg,
    monitor: monitor ? { ...monitor, ...(monitorCount ? { count: monitorCount } : {}) } : null,
    monitorCount,
    visualHash: img.visualHash || (reused ? prev?.visualHash || null : null),
    pixelHash: img.pixelHash || (reused ? prev?.pixelHash || null : null),
    itemsSig: img.itemsSig || (reused ? prev?.itemsSig || null : null),
    items,
    fullItems,
  }
}