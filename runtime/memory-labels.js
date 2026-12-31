// Layered memory labels: text clipping, goal constraint extraction and compact step labels.
export const MEMORY_IMAGE_WEIGHT = 2000

export function clipText(value, max = 160) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (s.length <= max) return s
  return s.slice(0, Math.max(1, max - 1)) + '…'
}

export function extractGoalConstraints(goal) {
  const out = []
  const seen = new Set()
  const re = /(不许|不要|不能|不得|不可以|禁止|别再|别删|别点|别发|别改|别弄|务必|必须|只能|只需|记得|记住|保留|保持|别忘|一定要|切勿|勿|严禁)/
  for (const raw of String(goal ?? '').split(/[\n\r，,。！？!?；;]+/)) {
    const clause = raw.replace(/\s+/g, ' ').trim()
    if (!clause || clause.length > 160 || !re.test(clause)) continue
    if (seen.has(clause)) continue
    seen.add(clause)
    out.push(clause)
    if (out.length >= 10) break
  }
  return out
}

// Memory summaries are kept on disk and replayed to the model later; record
// only the shape of typed/setValue input, never the raw characters.
export function compactStepLabel(s) {
  if (!s || typeof s !== 'object') return '?'
  const a = s.action || '?'
  if (a === 'click') {
    if (s.token) return `click ${s.token}`
    if (s.browser_ref) return `click ${s.browser_ref}`
    if (s.id != null) return `click #${s.id}`
    if (s.text && s.x == null && s.y == null) return `click "${clipText(s.text, 36)}"`
    return `click (${s.x ?? '-'},${s.y ?? '-'})`
  }
  if (a === 'double_click' || a === 'right_click') {
    if (s.token) return `${a} ${s.token}`
    if (s.id != null) return `${a} #${s.id}`
    return `${a} (${s.x ?? '-'},${s.y ?? '-'})`
  }
  if (a === 'type') return `type ${String(s.text ?? '').length} chars`
  if (a === 'setValue') return `setValue #${s.id ?? '?'} ${String(s.text ?? '').length} chars`
  if (a === 'press') return `press ${s.text}${s.repeat ? ` x${s.repeat}` : ''}`
  if (a === 'scroll') return `scroll ${s.dy ?? ''}`.trim()
  if (a === 'wait') return `wait ${s.seconds ?? 0.4}s`
  if (a === 'waitFor') {
    const e = s.expect || {}
    return `waitFor ${e.text || e.title || (e.change ? 'change' : e.stable ? 'stable' : e.role) || 'condition'}`
  }
  if (a === 'open') return `open ${clipText(s.text, 48)}`
  if (a === 'ocr') return 'ocr'
  if (a === 'zoom') return `zoom (${s.x ?? '-'},${s.y ?? '-'})`
  if (a === 'zoomTo') return `zoomTo ${s.text ? clipText(s.text, 40) : s.id != null ? `#${s.id}` : '?'}`
  if (a === 'get_state') return 'get_state'
  return a
}
