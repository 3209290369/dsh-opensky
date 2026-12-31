// Bind a fresh capture snapshot to the guard, clearing stale observation caches on mismatch or abort.
function matchesCapture(fg, obs) {
  if (!fg) return true
  if (fg.hwnd != null && obs.window != null && String(fg.hwnd) !== String(obs.window)) return false
  for (const key of ['pid', 'process', 'title', 'dpi']) {
    if (fg[key] != null && obs[key] != null && String(fg[key]) !== String(obs[key])) return false
  }
  return !fg.rect || !obs.rect || (fg.rect.length === obs.rect.length &&
    fg.rect.every((v, i) => Number(v) === Number(obs.rect[i])))
}

// The host can report zero controls. That is a valid observation, not a
// reason to issue a second UIA query after the foreground may have changed.
export async function bindCapture(guard, rows, fg, meta, signal) {
  if (!guard) return null
  const previous = guard.observation
  const clear = () => {
    guard.observation = null
    guard.numbered = null
    guard.numbers = null
  }
  clear()
  let obs
  if (Array.isArray(rows) && guard.adoptSnapshot) {
    try { obs = guard.adoptSnapshot(rows, fg) } catch { clear() }
  }
  if (!obs && guard.refreshItems) {
    signal?.throwIfAborted()
    try { obs = await guard.refreshItems({ newObservation: true, force: true }) } catch { clear() }
  }
  signal?.throwIfAborted()
  if (!obs?.id || obs === previous || !matchesCapture(fg, obs)) {
    clear()
    return null
  }
  guard.attachSnapshot?.(obs.id, meta)
  return obs
}