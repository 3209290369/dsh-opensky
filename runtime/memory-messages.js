// Layered memory messages: fits working rounds and deterministic summaries into the context budget.
import { MEMORY_IMAGE_WEIGHT } from './memory-labels.js'

export function prepareMemoryMessages(history, messages, memory, currentRound = 1) {
    if (!history.memoryEnabled || !memory || !memory.systemMessage || !memory.initialMessage) return
    const groups = memory.groups || []
    let selected = groups.slice(-history.workingMemoryRounds)
    const weightOf = () => {
      const omitted = memory.initialOmitted === true ||
        groups.length >= history.workingMemoryRounds || groups.length > selected.length
      // Once the initial screenshot is dropped, only the goal line stays in the
      // initial message, so weigh the trimmed text instead of the full first-frame hints.
      const baseLen = omitted && memory.goalText ? memory.goalText.length : memory.baseUserText.length
      let weight = baseLen + memory.summary.length + (omitted ? 0 : MEMORY_IMAGE_WEIGHT)
      for (const g of selected) weight += history.memoryMessageWeight(g.messages)
      return weight
    }
    const olderOf = () => {
      const rounds = new Set(selected.map(g => g.round))
      return memory.records.filter(r => !rounds.has(r.round))
    }

    let contextWeight = weightOf()
    let overLimit = contextWeight > history.memoryMaxChars
    while (contextWeight > history.memoryMaxChars && selected.length > 1) {
      selected.shift()
      contextWeight = weightOf()
    }
    let olderRecords = olderOf()
    const completed = currentRound - 1
    const periodic = completed > 0 && completed % history.memorySummaryEvery === 0
    const olderAdvanced = olderRecords.length > 0 && olderRecords.at(-1).round > memory.summaryAtRound
    let source = null
    if (olderRecords.length && (olderAdvanced || periodic || overLimit)) source = olderRecords
    else if (periodic && memory.records.length) source = memory.records
    else if (overLimit && memory.records.length) source = memory.records
    if (source) history.applyMemorySummary(memory, source, { selected, currentRound, olderRecords, overLimit, periodic })
    else if (memory.summary && olderRecords.length) {
      // Older rounds already summarized earlier still moved out of the working
      // window: refresh the footer list so the summary names them correctly.
      const prevOlder = (memory.summaryOlderRounds || []).join(',')
      const nowOlder = olderRecords.map((r) => r.round).join(',')
      if (prevOlder !== nowOlder) {
        history.applyMemorySummary(memory, memory.summaryRecords, { selected, currentRound, olderRecords, overLimit, periodic })
      }
    }

    // The new summary may have pushed the context over budget: trim more old
    // working rounds and fold the newly dropped rounds into the summary.
    contextWeight = weightOf()
    let trimmedAfterSummary = false
    while (contextWeight > history.memoryMaxChars && selected.length > 1) {
      selected.shift()
      trimmedAfterSummary = true
      contextWeight = weightOf()
    }
    if (trimmedAfterSummary) {
      olderRecords = olderOf()
      if (olderRecords.length && (!memory.summary || olderRecords.at(-1).round > memory.summaryAtRound)) {
        history.applyMemorySummary(memory, olderRecords, { selected, currentRound, olderRecords, overLimit: true, periodic })
      } else if (memory.summary) {
        // The summary itself pushed the context over budget, so the working
        // window shrank again without a new summarized record. Refresh the
        // footer count so "Last N round(s) stay verbatim" matches selection.
        memory.summary = history.buildMemorySummary(memory, memory.summaryRecords, {
          workingRounds: selected.length,
          currentRound,
          olderRounds: olderRecords.map((r) => r.round),
        })
        memory.summaryOlderRounds = olderRecords.map((r) => r.round)
      }
    }
    const omittedInitial = memory.initialOmitted === true ||
      groups.length >= history.workingMemoryRounds || groups.length > selected.length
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
