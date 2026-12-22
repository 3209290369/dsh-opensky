import { appendFileSync } from 'node:fs'

export const buildId = 'focus10'

// Disk logs are diagnostic counters, not a transcript of the user's desktop.
// Keep free-form text, model arguments, window titles and URLs in memory only.
const fields = [
  'type', 'category', 'tokens', 'build', 'round', 'rounds', 'maxRounds', 'maxSeconds', 'elapsedMs', 'ms', 'ttfcMs',
  'transport', 'routeSource', 'finish', 'reasoningLen', 'textLen', 'goalLength',
  'frames', 'requestImages', 'usageRounds', 'sameBytes', 'reused', 'capture', 'monitor', 'edge', 'bytes', 'items', 'dynamic', 'scanned',
  'expanded', 'truncated', 'summaries', 'steps', 'attempt', 'draft',
]
const reasons = new Set(['done', 'paused', 'timeout', 'max-rounds', 'error', 'cancelled'])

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
  try { appendFileSync(file, JSON.stringify(row) + '\n') } catch {}
}
