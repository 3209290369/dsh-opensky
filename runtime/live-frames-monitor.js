// LiveRunner monitor helpers: screenshot caption with monitor and capture bounds.
export const liveFrameMonitorMethods = {
  formatMonitorLine(m, capture = null) {
    if (!m || typeof m !== 'object') return ''
    const isAll = m.mode === 'all' || Number(m.index) === 0
    const label = isAll
      ? 'all monitors (virtual desktop)'
      : `monitor ${m.index ?? '?'}${m.count ? `/${m.count}` : ''}${m.name ? ` ${m.name}` : ''}${m.primary ? ' (primary)' : ''}`
    const monW = Number(m.width), monH = Number(m.height)
    const monSize = Number.isFinite(monW) && monW > 0
      ? `${Math.round(monW)}x${Math.round(monH)} at (${Math.round(Number(m.left) || 0)},${Math.round(Number(m.top) || 0)})`
      : ''
    const cw = Number(capture?.w), ch = Number(capture?.h)
    const hasCap = Number.isFinite(cw) && cw > 0 && Number.isFinite(ch) && ch > 0
    const cropNote = capture?.mode === 'window' ? ' (cropped to the foreground window)' : ''
    const capSize = hasCap
      ? `captured region ${Math.round(cw)}x${Math.round(ch)} at (${Math.round(Number(capture.x) || 0)},${Math.round(Number(capture.y) || 0)})${cropNote}`
      : ''
    const sizes = [monSize, capSize].filter(Boolean).join('; ')
    return `Screenshot: ${label}${sizes ? ` — ${sizes}` : ''}. The 0–1000 grid applies ONLY to this captured region.`
  },
}