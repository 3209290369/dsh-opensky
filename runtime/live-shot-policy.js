// Top-level live screenshot policy: auto returns post-action frames, none omits
// full screenshots from the next model request, always reattaches a read-only frame.
export const MAX_AUTO_OMIT_STREAK = 3

export function normalizeScreenshotMode(raw) {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return value === 'none' || value === 'always' ? value : 'auto'
}

// Aggressive automatic keyframe: skip identical post-action screenshots for the
// same window across a short streak, then restore one image. The first omission
// still requires a shown frame; later ones continue only after an automatic
// 'unchanged' omission (never after an explicit screenshot:"none"). Errors,
// pauses, stale observations, window switches, zoom frames and changed frames
// always restore the screenshot.
export function nextAutoOmitStreak(prevSnap, nextSnap, res) {
  if (!prevSnap || !nextSnap) return 0
  const continuing = prevSnap.imageOmitted === true && prevSnap.imageOmittedReason === 'unchanged'
  if (!continuing && (!prevSnap.shown || prevSnap.imageOmitted)) return 0
  const initial = Number.isInteger(prevSnap.omittedStreak) && prevSnap.omittedStreak > 0 ? prevSnap.omittedStreak : 1
  const streak = continuing ? initial : 0
  if (continuing && streak >= MAX_AUTO_OMIT_STREAK) return 0
  if (!prevSnap.ref || prevSnap.ref !== nextSnap.ref || nextSnap.repeatImage !== true) return 0
  if ((prevSnap.fg?.hwnd ?? null) !== (nextSnap.fg?.hwnd ?? null)) return 0
  if ((prevSnap.fg?.title ?? '') !== (nextSnap.fg?.title ?? '')) return 0
  if (res?.stale || res?.interrupted || res?.reflection?.pause) return 0
  return streak + 1
}

export function autoOmitUnchanged(prevSnap, nextSnap, res) {
  return nextAutoOmitStreak(prevSnap, nextSnap, res) > 0
}