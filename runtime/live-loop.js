// LiveRunner main loop: streams model replies, plans/dispatches desktop calls, feeds
// fresh screenshots back and records optional workflow drafts. Installed on
// LiveRunner.prototype by live.js (non-enumerable, matching the original class).
import { randomUUID } from 'node:crypto'
import { statSync, writeFileSync } from 'node:fs'
import { buildId } from './diagnostics.js'
import { captureFailure, captureAdvice } from './capture.js'
import { LiveSession } from './session.js'
import { planRound } from '../live-round.js'
import { WorkflowRecorder } from '../workflows.js'
import { liveInstructions, normalizeMonitorArg } from './live-contract.js'
import { buildInitialUserText, summarizeRoundResults } from './live-loop-format.js'
import { normalizeLiveArgs, buildLiveRunNotes, finalizeLiveRecording, shouldHandoffLive } from './live-loop-finalize.js'
import { resolveMonitorCount, dispatchLiveRound, appendRoundResults } from './live-loop-round.js'
import { resetTaskWindows, clearTaskWindows } from './live-task-window.js'

export const liveLoopMethods = {
  /**
   * Run the live loop until the model answers with plain text, the time/round
   * budget runs out, the user takes control, or an action fails.
   */
  async run(goal, { signal, externalStop, maxSeconds = 120, maxRounds = 20, record = false, workflowName = null } = {}) {
    const normalized = normalizeLiveArgs(goal, { maxSeconds, maxRounds, record, workflowName })
    const { text, recordRequested } = normalized
    maxSeconds = normalized.maxSeconds
    maxRounds = normalized.maxRounds
    let recorder = null
    if (recordRequested) {
      recorder = new WorkflowRecorder({ goal: text, name: workflowName })
      this.diag({ type: 'record-start', workflowName: recorder.explicitName || null })
    }

    const { provider, model, reasoningEffort } = this.route
    try { this.engine?.guard?.resetReflection?.() } catch {}
    // A live run is one task: start with empty layered memory and clear it when
    // the run ends (or the session switches / runner is reused).
    this.memory = null
    this.currentObsId = null
    resetTaskWindows(this)
    const live = new LiveSession({
      signal, externalStop, maxSeconds,
      cancelPending: reason => this.driver?.cancelPending?.(reason),
      detectInput: () => this.tookOver(),
    })
    const { started } = live
    const log = []
    let say = ''
    let reason = 'done'
    let error = ''
    const stats = { frames: 0, reused: 0, requestImages: 0, tokens: 0, usageRounds: 0 }
    this.runStats = stats
    let rounds = 0, captureFailures = 0, awaitingFirstFrame = true
    let consecutiveInvalid = 0
    let lastImage = null

    if (this.logFile) {
      try { if (statSync(this.logFile).size > 1_500_000) writeFileSync(this.logFile, '') } catch {}
    }
    this.diag({ type: 'run-start', build: buildId, goalLength: text.length, maxSeconds, maxRounds, transport: this.transport, routeSource: this.routeSource, route: { provider, model, reasoningEffort } })

    const messages = [
      { id: randomUUID(), role: 'system', content: [{ type: 'text', text: liveInstructions }] },
    ]
    try { this.shortcutCache?.runStarted?.() } catch {}

    try {
      // Already cancelled before the first snapshot: do not touch foreground,
      // capture a screenshot or start background scans.
      if (live.signal.aborted) throw Error(live.reason || 'cancelled')
      const first = await this.annotatedSnap({ signal: live.signal })
      live.check()
      awaitingFirstFrame = false
      this.initialFrame = this.lastSnap?.key
      const firstRef = first.ref
      lastImage = firstRef
      if (this.lastSnap) this.lastSnap.shown = true
      if (first.obsId) this.currentObsId = first.obsId
      const firstBrowser = await this.browserHint(first.obsId, first.fg)
      live.check()
      await this.takeBaseline()
      live.check()
      const firstMon = this.formatMonitorLine(first.monitor, first.capture)
      const initialApp = first.fg || this.engine?.guard?.observation?.app
      const initialCard = this.shortcutCardFor(initialApp)
      const baseUserText = buildInitialUserText({
        text, monitorLine: firstMon, shortcutCard: initialCard, obsId: first.obsId,
        controls: first.controls, browser: firstBrowser, som: this.som,
      })
      this.initialText = baseUserText
      this.goalText = `Goal: ${text}`
      const userMessage = {
        id: randomUUID(),
        role: 'user',
        content: [
          { type: 'text', text: baseUserText },
          { type: 'image', attachment: firstRef },
        ],
        source: { kind: 'user' },
      }
      messages.push(userMessage)
      const memory = this.history.memoryEnabled ? this.history.createMemory(text, first) : null
      if (memory) {
        memory.systemMessage = messages[0]
        memory.initialMessage = userMessage
        memory.baseUserText = baseUserText
        memory.goalText = this.goalText
        this.memory = memory
      }
      // Start the one bounded shortcut scan after the initial snapshot is
      // ready, so it runs while the first model response is streaming.
      this.scheduleShortcutScan(first.fg || initialApp, live.signal)

      for (let round = 1; round <= maxRounds; round++) {
        live.check()
        rounds = round
        const roundStart = performance.now()
        // Fold rounds outside the working window into the deterministic summary
        // and render only system + goal/summary + recent rounds for the model.
        if (memory) this.history.prepareMemoryMessages(messages, memory, round)

        // ---- 1. stream one model response to completion; nothing is executed
        // until the whole stream has been consumed and every call validated
        this.turnObsId = this.currentObsId || null
        this.onProgress?.({ type: 'waiting', round })
        const reply = await live.readModel(modelSignal => this.requestReply(messages, round, modelSignal))
        if (reply.kind === 'aborted') { reason = 'cancelled'; break }
        const { text: roundText, reasoning: reasoningText, firstMs: ttfcMs, calls } = reply
        if (reply.tokens) { stats.tokens += reply.tokens; stats.usageRounds++ }
        if (reasoningText || roundText) {
          this.onProgress?.({ type: 'thinking', round, reasoning: reasoningText.slice(-600), text: roundText.slice(-400) })
        }
        this.diag({
          type: 'round-model',
          round,
          ms: Math.round(performance.now() - roundStart),
          ttfcMs, tokens: reply.tokens,
          ...(reply.inputTokens !== undefined ? { inputTokens: reply.inputTokens } : {}),
          ...(reply.outputTokens !== undefined ? { outputTokens: reply.outputTokens } : {}),
          images: this.lastRequestImages,
          transport: this.transport,
          finish: reply.kind,
          reasoningLen: reasoningText.length,
          textLen: roundText.length,
        })

        if (!calls.length) {
          say = roundText
          reason = 'done'
          log.push({ round, say, actions: [] })
          this.onProgress?.({ type: 'round', round, say, calls: [] })
          break
        }

        // Refresh physical display count before planning the complete turn.
        const monitorCount = await resolveMonitorCount(this, calls)
        live.check()
        const plan = planRound(calls, round, value => normalizeMonitorArg(value, monitorCount), { allowOpenBatch: true })
        const callBlocks = plan.calls
        consecutiveInvalid = plan.error ? consecutiveInvalid + 1 : 0
        if (consecutiveInvalid > 3) throw Error(`Invalid tool call: ${plan.error}`)

        const dispatched = await dispatchLiveRound(this, plan, round, live, lastImage)
        const { results, stop, failure, actionStart, callPerf } = dispatched
        lastImage = dispatched.lastImage
        // ---- 4. append assistant turn + tool results, then loop with fresh screens
        const { actions, roundMessages } = appendRoundResults({
          runner: this, messages, roundText, results, callBlocks, recorder, provider, model,
        })
        if (memory) this.history.recordMemoryRound(memory, { round, roundText, results, groupMessages: roundMessages })
        log.push({ round, say: roundText, actions })
        this.diag({
          type: 'round-actions',
          round,
          ms: Math.round(performance.now() - actionStart),
          ...(callPerf ? { perf: callPerf } : {}),
          actions: actions.map(a => a.steps),
          results: summarizeRoundResults(results),
        })
        this.onProgress?.({ type: 'round', round, say: roundText, calls: actions })
        if (live.signal.aborted) { reason = live.reason; break }
        if (failure) {
          reason = /took control|no visible effect|no visible progress|TaskWindowChanged|TaskWindowsClosed|ForegroundUnverified/i.test(failure) ? 'paused' : 'error'
          error = failure
          lastImage = null
          break
        }
        const failedFrame = results.find(r => r.out?.snapError)?.out?.snapError
        if (failedFrame) {
          const category = captureFailure(failedFrame)
          this.diag({ type: 'frame-failed', category, round })
          if (captureAdvice[category]) {
            reason = 'paused'
            error = captureAdvice[category]
            lastImage = null
            break
          }
          captureFailures++
        } else if (results.some(r => r.out?.ref)) captureFailures = 0
        if (captureFailures >= 2) {
          reason = 'paused'
          error = 'Paused · Cannot refresh the screen twice. Check the desktop and attachment service before retrying.'
          lastImage = null
          break
        }
        if (stop === 'pause') {
          const reflection = results.find(r => r.out?.res?.reflection?.pause).out.res.reflection
          reason = 'paused'
          error = reflection.message || 'Paused · No visible progress after 3 consecutive actions. Human help needed.'
          this.diag({ type: 'reflection-pause', round, message: error, reflection })
          break
        }
        if (shouldHandoffLive(plan, results, stop)) {
          say = ''
          reason = 'handoff'
          break
        }
        if (round === maxRounds) { reason = 'max-rounds'; break }
      }
    } catch (err) {
      if (live.signal.aborted) reason = live.reason || 'cancelled'
      else if (awaitingFirstFrame && captureAdvice[captureFailure(err)]) {
        const category = captureFailure(err)
        this.diag({ type: 'frame-failed', category, round: 0 })
        reason = 'paused'
        error = captureAdvice[category]
      } else { reason = 'error'; error = err?.message || String(err) }
    } finally {
      live.close()
      try { this.shortcutCache?.runEnded?.() } catch {}
      // Task finished/aborted: layered memory belongs to this run only.
      this.diag({ type: 'memory-clear', rounds, summaries: this.memory?.summarizeCount || 0 })
      this.memory = null
      this.currentObsId = null
      clearTaskWindows(this)
      this.baseline = null
      this.turnObsId = null
      this.initialFrame = null
      this.initialText = this.goalText = null
      this.imageData = new Map()
      this.latestZoom = null
      this._hadOmittedImage = false
      this.lastSnap = null
      try {
        if (this.screenBounds && this.engine?.guard) this.engine.guard.bounds = { ...this.screenBounds }
        if (this.engine?.guard?.clearSurface) this.engine.guard.clearSurface()
        this.monitor = 'auto'
      } catch {}
    }

    if (live.signal.aborted && reason === 'done') reason = live.reason || 'cancelled'
    const notes = buildLiveRunNotes({ reason, error, maxSeconds, maxRounds })
    const workflowDraft = await finalizeLiveRecording({
      recorder, recordRequested, notes,
      resolveDataDir: () => this.dataDir || this.engine?.guard?.dataDir || this.engine?.dataDir || null,
      diag: entry => this.diag(entry),
    })

    this.runStats = null
    this.diag({ type: 'run-end', ...stats, reason, error, rounds, elapsedMs: Math.round(performance.now() - started) })
    return {
      say, reason, error, notes, rounds, log, lastImage, stats,
      elapsedMs: Math.round(performance.now() - started),
      ...(workflowDraft ? { workflowDraft } : {}),
    }
  }
}
