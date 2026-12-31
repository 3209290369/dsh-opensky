// Layered memory summaries: deterministic progress/failure summary rendering and merge/apply helpers.
import { clipText } from './memory-labels.js'

const MEMORY_SUMMARY_MAX_CHARS = 2800
const MEMORY_SUMMARY_BULLETS = 20
const MEMORY_FAILURE_BULLETS = 6

export function buildMemorySummary(memory, records, { workingRounds = 4, currentRound = 0, olderRounds = [] } = {}) {
    const title = `[LIVE MEMORY SUMMARY — deterministic template, no extra model call; updated at round ${currentRound}]`
    // The complete goal already precedes this summary; never repeat a clipped copy.
    const constraintLines = memory.constraints.length
      ? memory.constraints.map((c) => `- ${clipText(c, 160)}`)
      : ['- (none explicitly stated)']
    const headerLines = [title, 'Constraints from the user (never violate; if unsure, ask):']

    const progressLines = []
    const recent = records.slice(-MEMORY_SUMMARY_BULLETS)
    if (recent.length) {
      for (const r of recent) {
        const acts = r.calls.map((c) => (c.steps.length ? c.steps.join(' -> ') : 'desktop')).join(' | ') || 'desktop'
        const outcomes = r.calls.map((c) => c.result).filter(Boolean).join(' | ') || r.assistantText
        progressLines.push(`- R${r.round}: ${clipText(acts, 120)}${outcomes ? ` => ${clipText(outcomes, 130)}` : ''}`)
      }
    } else progressLines.push('- (no completed rounds yet)')

    const failureSeen = new Set()
    const failureLines = []
    for (const r of records) {
      const bad = r.calls.filter((c) => c.failed)
      if (!bad.length) continue
      const text = bad.map((c) => {
        const keyNote = (c.notes || []).find((n) => /NoVisibleChange|StaleObservation|Invalid|Nothing executed|timed out/i.test(n))
        return `${c.steps.join(' -> ') || 'desktop'} => ${clipText(keyNote || c.result || c.outcome, 130)}`
      }).join(' | ')
      const key = clipText(text, 170)
      if (failureSeen.has(key)) continue
      failureSeen.add(key)
      failureLines.push(`- R${r.round}: ${key}`)
    }
    const failures = failureLines.length ? failureLines.slice(-MEMORY_FAILURE_BULLETS) : ['- (none yet)']

    // Tail is authoritative for the next action; never truncate it away.
    const cur = memory.records.at(-1)
    const lastCall = cur?.calls?.at(-1)
    const lastText = lastCall
      ? `${lastCall.steps.join(' -> ') || 'desktop'} => ${clipText(lastCall.result || lastCall.outcome, 110)}`
      : ''
    const olderLabels = olderRounds.length > 5 && olderRounds.every((n, i) => n === olderRounds[0] + i)
      ? `R${olderRounds[0]}–R${olderRounds.at(-1)}` : olderRounds.map(n => `R${n}`).join(', ')
    const tailLines = [
      `Current state: window "${clipText(cur?.windowTitle || memory.lastWindow?.title || '(unknown)', 80)}" app=${cur?.windowApp || memory.lastWindow?.app || '?'}; latest observation ${memory.lastObsId || '(none)'}${lastText ? `; last round R${cur.round}: ${lastText}` : ''}`,
      'Pending: continue toward the Goal. Treat the newest screenshot + Observation ID as ground truth; do not redo listed milestones unless the user asks.',
      olderRounds.length
        ? `Older rounds compressed here: ${olderLabels}. Last ${workingRounds} round(s) stay verbatim below; earlier screenshots are omitted from context.`
        : 'Recent rounds stay verbatim below; earlier screenshots are omitted from context after the working window fills.',
    ]

    const render = (constraints, progress, failure) => [
      ...headerLines, ...constraints,
      'Progress / milestones:', ...progress,
      'Failed / inconclusive actions (do not repeat blindly; switch approach):', ...failure,
      ...tailLines,
    ].join('\n')

    let text = render(constraintLines, progressLines, failures)
    if (text.length <= MEMORY_SUMMARY_MAX_CHARS) return text
    // Too long: drop oldest progress/failure bullets first (keep the newest),
    // then shorten constraint bullets, and finally clip the head as a last resort.
    let progress = progressLines.slice()
    let failuresOut = failures.slice()
    while (text.length > MEMORY_SUMMARY_MAX_CHARS && progress.length > 1) {
      progress.shift()
      text = render(constraintLines, progress, failuresOut)
    }
    while (text.length > MEMORY_SUMMARY_MAX_CHARS && failuresOut.length > 1) {
      failuresOut.shift()
      text = render(constraintLines, progress, failuresOut)
    }
    for (let cap = 120; text.length > MEMORY_SUMMARY_MAX_CHARS && cap >= 40; cap -= 20) {
      const shorter = constraintLines.map((c) => (c.startsWith('- (') ? c : `- ${clipText(c.replace(/^- /, ''), cap)}`))
      text = render(shorter, progress, failuresOut)
    }
    if (text.length > MEMORY_SUMMARY_MAX_CHARS) {
      const tailText = tailLines.join('\n')
      const marker = '…[memory summary truncated]\n'
      const room = Math.max(0, MEMORY_SUMMARY_MAX_CHARS - tailText.length - marker.length - 1)
      const body = text.slice(0, Math.max(0, text.length - tailText.length - 1))
      text = `${body.slice(0, room).trimEnd()}\n${marker}${tailText}`
    }
    return text
  }

export function mergeMemoryRecords(memory, source) {
    const byRound = new Map()
    for (const r of memory.summaryRecords || []) byRound.set(r.round, r)
    for (const r of source || []) byRound.set(r.round, r)
    return [...byRound.values()].sort((a, b) => a.round - b.round)
  }

export function applyMemorySummary(history, memory, source, { selected = [], currentRound = 0, olderRecords = [], overLimit = false, periodic = false } = {}) {
    const merged = history.mergeMemoryRecords(memory, source)
    if (!merged.length) return
    memory.summary = history.buildMemorySummary(memory, merged, {
      workingRounds: selected.length,
      currentRound,
      olderRounds: olderRecords.map((r) => r.round),
    })
    memory.summaryRecords = merged
    memory.summaryOlderRounds = olderRecords.map((r) => r.round)
    memory.summaryAtRound = merged.at(-1)?.round || 0
    memory.summarizeCount += 1
    history.diag({
      type: 'memory-summary',
      round: currentRound,
      summarizedThrough: memory.summaryAtRound,
      workingRounds: selected.map((g) => g.round),
      olderRounds: olderRecords.map((r) => r.round),
      chars: memory.summary.length,
      overLimit,
      periodic,
    })
  }
