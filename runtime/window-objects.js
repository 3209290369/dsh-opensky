// Per-window object identity and cached frame snapshots for live tasks.
// Identity is hwnd + pid + title + rect; a reused hwnd with another pid is stale.
const MAX_SNAPS = 6

function keyOf(win) {
  const hwnd = String(win?.hwnd ?? '').trim()
  return /^[1-9]\d*$/.test(hwnd) ? hwnd : ''
}

function clipTitle(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 100)
}

function rectOf(win) {
  const r = win?.rect
  if (!Array.isArray(r) || r.length < 4) return null
  const nums = r.slice(0, 4).map(Number)
  return nums.every(Number.isFinite) ? nums : null
}

function numOrNull(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function sameRect(a, b) {
  if (!a || !b) return true
  return a.every((v, i) => Math.abs(v - b[i]) <= 2)
}

function sameTitle(a, b) {
  return clipTitle(a) === clipTitle(b)
}

function objectsOf(guard) {
  if (!guard.windowObjects) guard.windowObjects = new Map()
  return guard.windowObjects
}

function snapsOf(guard) {
  if (!guard.windowSnaps) guard.windowSnaps = new Map()
  return guard.windowSnaps
}

function updateEntry(guard, win, prev) {
  const hwnd = keyOf(win)
  if (!hwnd) return null
  const rect = rectOf(win) ?? prev?.rect ?? null
  const entry = {
    hwnd,
    pid: numOrNull(win?.pid) ?? prev?.pid ?? null,
    title: clipTitle(win?.title ?? prev?.title ?? ''),
    exe: String(win?.exe ?? prev?.exe ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
    process: String(win?.process ?? prev?.process ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
    rect,
    iconic: win?.iconic === true,
    foreground: win?.foreground === true,
    dpi: numOrNull(win?.dpi) ?? prev?.dpi ?? null,
    firstSeenAt: prev?.firstSeenAt ?? Date.now(),
    lastSeenAt: Date.now(),
  }
  objectsOf(guard).set(hwnd, entry)
  return entry
}

export function resetWindowObjects(guard) {
  if (guard) guard.windowObjects = new Map()
}

export function clearWindowObjects(guard) {
  if (guard) guard.windowObjects = null
}

export function dropWindowSnap(guard, hwnd) {
  const key = String(hwnd ?? '').trim()
  if (key) guard?.windowSnaps?.delete(key)
}

export function dropAllWindowSnaps(guard) {
  guard?.windowSnaps?.clear?.()
}

export function removeWindowObject(guard, hwnd) {
  const key = String(hwnd ?? '').trim()
  if (!guard || !key) return
  guard.windowObjects?.delete(key)
  dropWindowSnap(guard, key)
}

// Accept a fresh window row from list_windows / open; a pid change means the
// old handle was reused, so old identity and cache are discarded.
export function registerWindow(guard, win) {
  if (!guard) return null
  const hwnd = keyOf(win)
  if (!hwnd) return null
  const prev = guard.windowObjects?.get(hwnd) || null
  if (prev && prev.pid != null && numOrNull(win?.pid) != null && Number(prev.pid) !== Number(win.pid)) {
    dropWindowSnap(guard, hwnd)
    guard.windowObjects.delete(hwnd)
    return updateEntry(guard, win, null)
  }
  if (prev) {
    const titleChanged = win?.title != null && !sameTitle(prev.title, win.title)
    const rectChanged = !!(win?.rect != null && rectOf(win) && prev.rect && !sameRect(prev.rect, rectOf(win)))
    if (titleChanged || rectChanged) dropWindowSnap(guard, hwnd)
  }
  return updateEntry(guard, win, prev)
}

// Validate a live window row against the remembered object. Returns stale on
// pid reuse; title/rect changes keep identity but invalidate the cached frame.
export function syncWindowRef(guard, info) {
  const hwnd = keyOf(info)
  if (!guard || !hwnd) return { ok: true, known: false, changed: false }
  const prev = guard.windowObjects?.get(hwnd) || null
  if (!prev) {
    updateEntry(guard, info, null)
    return { ok: true, known: false, changed: false }
  }
  const pid = numOrNull(info?.pid)
  if (prev.pid != null && pid != null && Number(prev.pid) !== pid) {
    removeWindowObject(guard, hwnd)
    return { ok: false, stale: true, reason: 'pid-changed', oldPid: prev.pid, newPid: pid }
  }
  const titleChanged = info?.title != null && !sameTitle(prev.title, info.title)
  const rectChanged = !!(prev.rect && rectOf(info) && !sameRect(prev.rect, rectOf(info)))
  if (titleChanged || rectChanged) dropWindowSnap(guard, hwnd)
  updateEntry(guard, info, prev)
  return { ok: true, known: true, changed: titleChanged || rectChanged, titleChanged, rectChanged }
}

export function windowSnapPrev(guard, fg, fallback) {
  const hwnd = keyOf(fg)
  if (!guard || !hwnd) return fallback
  const entry = guard.windowSnaps?.get?.(hwnd)
  if (!entry?.snap?.ref) return fallback
  const staleFallback = fallback?.ref && fallback.ref === entry.snap.ref ? null : fallback
  const cached = entry.snap.fg || {}
  const cachedPid = numOrNull(cached.pid)
  const livePid = numOrNull(fg?.pid)
  if (cachedPid != null && livePid != null && cachedPid !== livePid) {
    dropWindowSnap(guard, hwnd)
    return staleFallback
  }
  const cachedRect = rectOf(cached)
  const liveRect = rectOf(fg)
  const titleChanged = fg?.title != null && !sameTitle(cached.title, fg.title)
  if (titleChanged || (cachedRect && liveRect && !sameRect(cachedRect, liveRect))) {
    dropWindowSnap(guard, hwnd)
    return staleFallback
  }
  return entry.snap
}

export function cachedWindowControls(guard, hwnd, itemsSig, hadOcr = false) {
  const key = String(hwnd ?? '').trim()
  const entry = guard?.windowSnaps?.get?.(key)
  if (!entry || !itemsSig || hadOcr || entry.hadOcr || entry.itemsSig !== itemsSig) return ''
  return entry.controls || ''
}

export async function pickWindowSnapPrev(guard, driver, monitor, fallback) {
  if (monitor == null && guard?.windowSnaps?.size > 1 && typeof driver?.foreground === 'function') {
    try {
      const fgHint = await driver.foreground()
      return windowSnapPrev(guard, fgHint, fallback)
    } catch {}
  }
  return fallback
}

export function rememberCaptureSnap(guard, fg, { snap, controls = '', obsId = null } = {}) {
  if (!guard || !fg?.hwnd || !snap?.ref) return
  rememberWindowSnap(guard, fg.hwnd, { snap, controls, itemsSig: snap.itemsSig, hadOcr: !!guard.ocr, obsId })
}

export function rememberWindowSnap(guard, hwnd, { snap, controls = '', itemsSig = '', hadOcr = false, obsId = null } = {}) {
  const key = String(hwnd ?? '').trim()
  if (!guard || !key || !snap?.ref) return
  const map = snapsOf(guard)
  map.delete(key)
  map.set(key, {
    snap,
    controls: String(controls || ''),
    itemsSig: String(itemsSig || ''),
    hadOcr: !!hadOcr,
    obsId: obsId ?? null,
    at: Date.now(),
  })
  while (map.size > MAX_SNAPS) map.delete(map.keys().next().value)
}