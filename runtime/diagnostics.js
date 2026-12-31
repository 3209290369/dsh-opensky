import { appendFileSync } from 'node:fs'

export const buildId = 'focus266'

// Disk logs are diagnostic counters, not a transcript of the user's desktop.
// Keep free-form text, model arguments, window titles and URLs in memory only.
const fields = [
  'type', 'category', 'tokens', 'inputTokens', 'outputTokens', 'images', 'build', 'round', 'rounds', 'maxRounds', 'maxSeconds', 'elapsedMs', 'ms', 'ttfcMs',
  'transport', 'routeSource', 'finish', 'reasoningLen', 'textLen', 'goalLength',
  'frames', 'requestImages', 'usageRounds', 'sameBytes', 'reused', 'capture', 'monitor', 'edge', 'bytes', 'items', 'dynamic', 'scanned',
  'expanded', 'truncated', 'summaries', 'steps', 'batches', 'attempt', 'draft',
]
const reasons = new Set(['done', 'handoff', 'paused', 'timeout', 'max-rounds', 'error', 'cancelled'])
const perfKey = /^[A-Za-z][A-Za-z0-9_-]{0,24}$/
const round1 = (n) => Math.round(n * 10) / 10

// Perf breakdowns are numeric only and depth-limited: no titles, text,
// arguments, URLs or arbitrary nested payloads can leak into live.log.
function sanitizePerf(value, depth = 0) {
  const out = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [key, raw] of Object.entries(value)) {
    if (!perfKey.test(key)) continue
    if (typeof raw === 'number' && Number.isFinite(raw)) { out[key] = round1(raw); continue }
    if (depth < 2 && raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const sub = sanitizePerf(raw, depth + 1)
      if (Object.keys(sub).length) out[key] = sub
    }
  }
  return out
}

export function appendDiag(file, event) {
  if (!file) return
  const row = { t: new Date().toISOString() }
  for (const key of fields) {
    if (['string', 'boolean', 'number'].includes(typeof event[key])) row[key] = event[key]
  }
  if (event.reason) row.reason = reasons.has(event.reason) ? event.reason : 'paused'
  if (event.error) row.failed = true
  if (event.actions) row.actions = event.actions
  if (event.results) {
    row.results = event.results.map(r => ({
      status: r.status,
      ...(r.reflection ? { classification: r.reflection.classification, pause: r.reflection.pause } : {}),
      ...(r.readOnly ? { readOnly: true } : {}),
    }))
  }
  if (event.perf && typeof event.perf === 'object') {
    const perf = sanitizePerf(event.perf)
    if (Object.keys(perf).length) row.perf = perf
  }
  try { appendFileSync(file, JSON.stringify(row) + '\n') } catch {}
}
