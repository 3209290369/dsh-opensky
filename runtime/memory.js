// ---- Layered memory (working window + deterministic episodic summary) ----
// Recent rounds stay verbatim in the model context; older rounds are folded
// into a compact text summary built from action records. No extra model call.
const MEMORY_IMAGE_WEIGHT = 2000
const MEMORY_SUMMARY_MAX_CHARS = 2800
const MEMORY_SUMMARY_BULLETS = 20
const MEMORY_FAILURE_BULLETS = 6

function intMemoryOption(value, envName, fallback, min, max) {
  const raw = value ?? (process.env[envName] !== undefined ? process.env[envName] : fallback)
  const n = parseInt(raw, 10)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

function clipText(value, max = 160) {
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

  // ---- layered memory -----------------------------------------------------
  // The runner owns one memory object per run(): short-term working rounds stay
  // verbatim (their screenshots/results), older rounds are folded into a
  // structured deterministic summary (goal, constraints, milestones, failures,
  // current window/observation, pending). It is cleared in run's finally block.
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

  recordMemoryRound(memory, { round, roundText = '', results = [], groupMessages = [] }) {
    if (!memory) return
    const calls = []
    let windowTitle = memory.lastWindow?.title || ''
    let windowApp = memory.lastWindow?.app || ''
    let obsId = memory.lastObsId || null
    for (const r of results) {
      const b = r.block || {}
      const out = r.out || {}
      const res = out.res || {}
      const steps = Array.isArray(b.steps) ? b.steps.map(compactStepLabel) : []
      if (r.skipped) {
        calls.push({ steps, result: r.skipped, outcome: 'Skipped', failed: true, obsId: null })
        continue
      }
      if (r.error) {
        calls.push({ steps, result: `Invalid: ${clipText(r.error, 140)}`, outcome: 'Invalid', failed: true, obsId: null })
        continue
      }
      // A failed or unbound new frame invalidates the old identity. Only
      // explicitly read-only calls can carry the existing observation forward.
      if (out.snapError || out.ref || out.frameKey) {
        const fg = out.snapError ? null : out.fg
        windowTitle = fg?.title || ''
        windowApp = fg?.exe || fg?.name || fg?.process || ''
        obsId = out.snapError ? null : out.obsId || null
      } else if (out.obsId) obsId = out.obsId
      const notes = (res.notes || []).filter(Boolean).map((n) => String(n))
      const refl = res.reflection || null
      const result = String(res.result || '')
      const joined = [result, ...notes].join(' ')
      let outcome = refl?.classification || ''
      if (!outcome) {
        if (/StaleObservation/i.test(joined)) outcome = 'StaleObservation'
        else if (/NoVisibleChange|No visible change|SwitchStrategy/i.test(joined)) outcome = 'NoVisibleChange'
        else if (/Nothing executed/i.test(joined)) outcome = 'NothingExecuted'
        else if (/No control named|Unknown control id/i.test(joined)) outcome = 'ControlNotFound'
        else outcome = 'Changed'
      }
      const failed = /Invalid|StaleObservation|NoVisibleChange|No visible change|Nothing executed|No control named|Unknown control id|failed|timed out/i.test(joined) ||
        ['NoVisibleChange', 'BlockedByDialog', 'SwitchStrategy', 'PauseForHuman', 'InspectFreshScreen'].includes(outcome) ||
        refl?.pause === true
      calls.push({
        steps,
        result: clipText(result, 170),
        outcome,
        failed,
        obsId: out.obsId || null,
        notes: notes.slice(0, 4).map((n) => clipText(n, 170)),
        reflection: refl ? { classification: refl.classification || '', action: refl.action || '' } : null,
      })
    }
    memory.lastWindow = { title: windowTitle, app: windowApp }
    memory.lastObsId = obsId
    memory.records.push({
      round,
      at: Date.now(),
      assistantText: clipText(roundText, 220),
      calls,
      windowTitle,
      windowApp,
      obsId,
    })
    if (Array.isArray(groupMessages) && groupMessages.length) memory.groups.push({ round, messages: groupMessages })
  }

  buildMemorySummary(memory, records, { workingRounds = this.workingMemoryRounds, currentRound = 0, olderRounds = [] } = {}) {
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

  mergeMemoryRecords(memory, source) {
    const byRound = new Map()
    for (const r of memory.summaryRecords || []) byRound.set(r.round, r)
    for (const r of source || []) byRound.set(r.round, r)
    return [...byRound.values()].sort((a, b) => a.round - b.round)
  }

  applyMemorySummary(memory, source, { selected = [], currentRound = 0, olderRecords = [], overLimit = false, periodic = false } = {}) {
    const merged = this.mergeMemoryRecords(memory, source)
    if (!merged.length) return
    memory.summary = this.buildMemorySummary(memory, merged, {
      workingRounds: selected.length,
      currentRound,
      olderRounds: olderRecords.map((r) => r.round),
    })
    memory.summaryRecords = merged
    memory.summaryOlderRounds = olderRecords.map((r) => r.round)
    memory.summaryAtRound = merged.at(-1)?.round || 0
    memory.summarizeCount += 1
    this.diag({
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

  prepareMemoryMessages(messages, memory, currentRound = 1) {
    if (!this.memoryEnabled || !memory || !memory.systemMessage || !memory.initialMessage) return
    const groups = memory.groups || []
    let selected = groups.slice(-this.workingMemoryRounds)
    const weightOf = () => {
      const omitted = memory.initialOmitted === true ||
        groups.length >= this.workingMemoryRounds || groups.length > selected.length
      // Once the initial screenshot is dropped, only the goal line stays in the
      // initial message, so weigh the trimmed text instead of the full first-frame hints.
      const baseLen = omitted && memory.goalText ? memory.goalText.length : memory.baseUserText.length
      let weight = baseLen + memory.summary.length + (omitted ? 0 : MEMORY_IMAGE_WEIGHT)
      for (const g of selected) weight += this.memoryMessageWeight(g.messages)
      return weight
    }
    const olderOf = () => {
      const rounds = new Set(selected.map(g => g.round))
      return memory.records.filter(r => !rounds.has(r.round))
    }

    let contextWeight = weightOf()
    let overLimit = contextWeight > this.memoryMaxChars
    while (contextWeight > this.memoryMaxChars && selected.length > 1) {
      selected.shift()
      contextWeight = weightOf()
    }
    let olderRecords = olderOf()
    const completed = currentRound - 1
    const periodic = completed > 0 && completed % this.memorySummaryEvery === 0
    const olderAdvanced = olderRecords.length > 0 && olderRecords.at(-1).round > memory.summaryAtRound
    let source = null
    if (olderRecords.length && (olderAdvanced || periodic || overLimit)) source = olderRecords
    else if (periodic && memory.records.length) source = memory.records
    else if (overLimit && memory.records.length) source = memory.records
    if (source) this.applyMemorySummary(memory, source, { selected, currentRound, olderRecords, overLimit, periodic })
    else if (memory.summary && olderRecords.length) {
      // Older rounds already summarized earlier still moved out of the working
      // window: refresh the footer list so the summary names them correctly.
      const prevOlder = (memory.summaryOlderRounds || []).join(',')
      const nowOlder = olderRecords.map((r) => r.round).join(',')
      if (prevOlder !== nowOlder) {
        this.applyMemorySummary(memory, memory.summaryRecords, { selected, currentRound, olderRecords, overLimit, periodic })
      }
    }

    // The new summary may have pushed the context over budget: trim more old
    // working rounds and fold the newly dropped rounds into the summary.
    contextWeight = weightOf()
    let trimmedAfterSummary = false
    while (contextWeight > this.memoryMaxChars && selected.length > 1) {
      selected.shift()
      trimmedAfterSummary = true
      contextWeight = weightOf()
    }
    if (trimmedAfterSummary) {
      olderRecords = olderOf()
      if (olderRecords.length && (!memory.summary || olderRecords.at(-1).round > memory.summaryAtRound)) {
        this.applyMemorySummary(memory, olderRecords, { selected, currentRound, olderRecords, overLimit: true, periodic })
      } else if (memory.summary) {
        // The summary itself pushed the context over budget, so the working
        // window shrank again without a new summarized record. Refresh the
        // footer count so "Last N round(s) stay verbatim" matches selection.
        memory.summary = this.buildMemorySummary(memory, memory.summaryRecords, {
          workingRounds: selected.length,
          currentRound,
          olderRounds: olderRecords.map((r) => r.round),
        })
        memory.summaryOlderRounds = olderRecords.map((r) => r.round)
      }
    }
    const omittedInitial = memory.initialOmitted === true ||
      groups.length >= this.workingMemoryRounds || groups.length > selected.length
    if (omittedInitial) memory.initialOmitted = true
    // Keep the base goal + summary in the initial user message (no mid-stream
    // system/user role injection that some providers reject). Once the initial
    // screenshot is gone, its controls/app-card/DOM hints describe a stale frame
    // and stay out of context too; the goal line remains.
    const baseText = omittedInitial && memory.goalText ? memory.goalText : memory.baseUserText
    const text = memory.summary ? `${baseText}\n\n---\n${memory.summary}` : baseText
    const content = [{ type: 'text', text }]
    if (!omittedInitial && memory.initialRef) content.push({ type: 'image', attachment: memory.initialRef })
    memory.initialMessage.content = content
    const rendered = [memory.systemMessage, memory.initialMessage]
    for (const g of selected) rendered.push(...g.messages)
    messages.splice(0, messages.length, ...rendered)
    // Records retain milestones; complete tool arguments and frame references
    // outside the maximum working window can never be selected again. Budget
    // trimming may shrink `selected` below `workingMemoryRounds`; keep only the
    // groups that were actually selected so dropped rounds stay dropped.
    if (groups.length > selected.length) groups.splice(0, groups.length - selected.length)
  }
}
