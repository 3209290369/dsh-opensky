// Pure expectation parsing and small geometry/monitor helpers for waitFor.
export function parseWaitExpectation(step) {
  const exp = step.expect && typeof step.expect === 'object' ? step.expect : {}
  const timeoutMs = Math.max(50, Math.min(20000, Number(step.timeoutMs ?? exp.timeoutMs ?? 3000) || 3000))
  const intervalMs = Math.max(50, Math.min(1000, Number(step.intervalMs ?? exp.intervalMs ?? 180) || 180))
  const state = exp.state === 'disappear' ? 'disappear' : 'appear'
  const wantChange = exp.change === true
  const wantStable = exp.stable === true
  const wantedText = typeof exp.text === 'string' ? exp.text.trim() : ''
  const wantedRole = typeof exp.role === 'string' ? exp.role.trim().toLowerCase() : ''
  const wantedTitle = typeof exp.title === 'string' ? exp.title.trim() : ''
  // OCR lines only carry role "ocr-text" (no control type), so a role-filtered
  // expectation such as {text, role:"button", ocr:true} must still accept an
  // OCR hit instead of timing out on the role mismatch.
  const roleMatches = (it) => {
    if (!wantedRole || !it) return true
    const role = String(it.role || '').toLowerCase()
    if (role === wantedRole) return true
    return exp.ocr === true && (role === 'ocr-text' || it.source === 'ocr')
  }
  const desc = []
  if (wantedText) desc.push(`${wantedRole ? wantedRole + ' ' : ''}"${wantedText}" ${state}`)
  if (wantedTitle) desc.push(`title contains "${wantedTitle}"`)
  if (wantChange) desc.push('screen changes')
  if (wantStable) desc.push('screen becomes stable')
  const label = desc.join(' and ') || 'condition'
  const regionReady = wantChange && [step.x, step.y, step.w, step.h]
    .every((v) => v != null && v !== '' && Number.isFinite(Number(v)))
  return { exp, timeoutMs, intervalMs, state, wantChange, wantStable, wantedText, wantedRole, wantedTitle, roleMatches, label, regionReady }
}

export function snapMonitor(guard) {
  // Snap the same monitor as the active screenshot surface. The host
  // default with no monitor argument is the primary monitor, which would
  // watch the wrong screen on a secondary monitor.
  const mon = guard?.surfaceMeta?.monitor
  if (mon && typeof mon === 'object') {
    if (mon.mode === 'all' || Number(mon.index) === 0) return 'all'
    if (Number(mon.index) > 0) return String(Number(mon.index))
  }
  return 'auto'
}

export function regionAbs(guard, step, regionReady) {
  if (!regionReady) return null
  try {
    const v = guard.view()
    const r = guard.regionPx({ ...step, action: 'box' })
    if (!r) return null
    const width = Math.round(Number(r.w))
    const height = Math.round(Number(r.h))
    if (!(width > 0 && height > 0)) return null
    return {
      x: Math.round(Number(v.x) + Number(r.x)),
      y: Math.round(Number(v.y) + Number(r.y)),
      width, height,
    }
  } catch {
    return null
  }
}

export function matchesRegionCapture(shot, req) {
  const cap = shot?.capture
  if (!cap || typeof cap !== 'object' || !req) return false
  return Number(cap.x) === req.x && Number(cap.y) === req.y &&
    Number(cap.w) === req.width && Number(cap.h) === req.height
}

export function jpegBytes(jpeg) {
  return Buffer.isBuffer(jpeg) ? jpeg : Buffer.from(jpeg)
}