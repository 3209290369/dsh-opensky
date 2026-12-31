// RoundHistory: layered live memory state with working rounds, summary records and context preparation.
import { MEMORY_IMAGE_WEIGHT, extractGoalConstraints } from './memory-labels.js'
import { buildMemorySummary, mergeMemoryRecords, applyMemorySummary } from './memory-summary.js'
import { recordMemoryRound } from './memory-round.js'
import { prepareMemoryMessages } from './memory-messages.js'

function intMemoryOption(value, envName, fallback, min, max) {
  const raw = value ?? (process.env[envName] !== undefined ? process.env[envName] : fallback)
  const n = parseInt(raw, 10)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

export class RoundHistory {
  constructor({ memory, workingMemoryRounds, memorySummaryEvery, memoryMaxChars }, diag) {
    this.diag = diag
    // Layered live memory: last N rounds stay verbatim; older rounds fold into
    // a deterministic summary (no extra model call). Cleared when run ends.
    this.memoryEnabled = memory !== false && process.env.DSH_OPENSKY_MEMORY !== '0'
    this.workingMemoryRounds = intMemoryOption(workingMemoryRounds, 'DSH_OPENSKY_MEMORY_WINDOW', 4, 2, 8)
    this.memorySummaryEvery = intMemoryOption(memorySummaryEvery, 'DSH_OPENSKY_MEMORY_EVERY', 6, 2, 20)
    this.memoryMaxChars = intMemoryOption(memoryMaxChars, 'DSH_OPENSKY_MEMORY_MAX_CHARS', 24000, 1500, 200000)
  }

  createMemory(goal, first) {
    const fg = first?.fg || null
    const win = {
      title: fg?.title || '',
      app: fg?.exe || fg?.name || fg?.process || '',
    }
    return {
      goal: String(goal ?? ''),
      constraints: extractGoalConstraints(goal),
      records: [],
      groups: [],
      summary: '',
      // Cumulative records that have ever been folded into the summary, so a
      // later rebuild can never drop a milestone that was summarized earlier.
      summaryRecords: [],
      summaryOlderRounds: [],
      summaryAtRound: 0,
      summarizeCount: 0,
      startedAt: Date.now(),
      lastWindow: { ...win },
      lastObsId: first?.obsId || null,
      initialRef: first?.ref || null,
      initialObsId: first?.obsId || null,
      systemMessage: null,
      initialMessage: null,
      initialOmitted: false,
      baseUserText: '',
    }
  }

  memoryMessageWeight(messages) {
    let weight = 0
    for (const m of messages || []) {
      for (const b of m?.content || []) {
        if (b?.type === 'text') weight += String(b.text || '').length
        else if (b?.type === 'tool-call') weight += String(b.arguments ?? '').length
        else if (b?.type === 'image') weight += MEMORY_IMAGE_WEIGHT
      }
    }
    return weight
  }

  recordMemoryRound(memory, payload) {
    return recordMemoryRound(memory, payload)
  }

  buildMemorySummary(memory, records, { workingRounds = this.workingMemoryRounds, currentRound = 0, olderRounds = [] } = {}) {
    return buildMemorySummary(memory, records, { workingRounds, currentRound, olderRounds })
  }

  mergeMemoryRecords(memory, source) {
    return mergeMemoryRecords(memory, source)
  }

  applyMemorySummary(memory, source, options = {}) {
    return applyMemorySummary(this, memory, source, options)
  }

  prepareMemoryMessages(messages, memory, currentRound = 1) {
    return prepareMemoryMessages(this, messages, memory, currentRound)
  }
}
