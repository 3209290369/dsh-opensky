// Batch execution loop for Engine.runSteps (observation binding, stale checks,
// target policy, perform/verify and batch reflection).
import { setTimeout as delay } from 'node:timers/promises'
import { engineStaticMethods } from './engine-core.js'
import { rebindAfterWaitFor } from './engine-wait-rebind.js'
import { backgroundTypePossible } from './engine-perform-type-background.js'
import { browserTitleHint } from './cdp-core.js'
import { recordTypedInput } from './engine-perform-type-os.js'
import { foregroundOf, sigOfControls } from './guard-helpers.js'

export const engineStepMethods = {
  async runSteps(steps, { skipReview = false, honorReview = false, verify = true, reflect = false, deferReflect = false, check = () => this.check(), observationId = null, requireObservation = false, taskWindow = null } = {}) {
    const beforeReview = this.guard.review
    const taskTarget = taskWindow?.hwnd ? { hwnd: String(taskWindow.hwnd) } : null
    this.lastActionAt = null
    if (skipReview) this.guard.review = 'never'
    try {
    const lines = []
    const notes = []
    const marks = []
    const overlayMarks = []
    const trace = []
    const strict = requireObservation === true || observationId != null
    const useBatchReflect = reflect === true && !verify && !skipReview
    const deferAfterUia = useBatchReflect && deferReflect === true
    let roundObs = null
    let aborted = null
    let mutated = false
    let interfaceChanged = false
    let batch = null
    let batchFocusPending = false
    let deferredTypeStep = null
    let deferredTypeTarget = null
    let batchRan = false
    let batchStopped = null
    let outcomePause = null
    const executedMutating = []
    // Stale-observation messages must not claim "Nothing was executed" when
    // an earlier step in this same batch already ran (e.g. step 1 clicked, then
    // step 2 used an expired browser_ref / token / id).
    const staleSuffix = () => (lines.length > 0 || mutated
      ? ' Earlier steps in this batch already executed — inspect the fresh screenshot and do not repeat them.'
      : ' Nothing was executed for this call.')
    const isRecoverableHostBlock = (e) => e?.code === 'SENSITIVE_WINDOW_BLOCKED' && e?.recoverable === true
    const blockedNote = (e, i) => {
      const remaining = steps.length - i
      const extra = isRecoverableHostBlock(e)
        ? ' Use open alone to switch to the target application; do not click or type in the host UI.'
        : ''
      return `${e.message} Stopped before step ${i + 1}; ${remaining} action(s) were skipped.${staleSuffix()}${extra}`
    }
    this.guard.lastCrop = null
    this.guard.lastZoom = null
    let justTyped = false
    let stableAtEnd = false

    // Observation binding: one live batch is authorized against exactly one
    // observation (id + element tokens + window identity + TTL). If it is stale
    // before step 1, nothing runs and the next fresh screenshot is returned.
    if (strict) {
      roundObs = this.guard.observation
      try {
        await this.guard.verifyObservation(roundObs, { id: observationId || roundObs?.id || null, check })
      } catch (e) {
        if (e?.code === 'STALE_OBSERVATION') {
          return {
            result: 'Nothing executed',
            notes: [`${e.message} Nothing was executed for this call. Look at the fresh screenshot and use its new observation_id.`],
            marks: [],
            stale: true,
          }
        }
        throw e
      }
    }

    for (let i = 0; i < steps.length; i++) {
        const step = steps[i]
        check()
        if (step.action === 'wait') {
          // Honour "seconds" (0–15 s). Waiting 400 ms made the model re-check
          // chat replies in several extra 3–5 s rounds instead of one wait.
          const rawSecs = step.seconds
          const secsNum = typeof rawSecs === 'number' ? rawSecs : (typeof rawSecs === 'string' && rawSecs.trim() !== '' ? Number(rawSecs) : NaN)
          const secs = Number.isFinite(secsNum) ? Math.max(0, Math.min(15, secsNum)) : 0.4
          const until = performance.now() + secs * 1000
          for (;;) {
            check()
            const left = until - performance.now()
            if (left <= 0) break
            await delay(Math.min(200, left))
          }
          lines.push(step.seconds !== undefined && secs > 0 ? `Waited ${secs}s` : 'Waited')
          continue
        }
        if (step.action === 'waitFor') {
          const outcome = await this.waitFor(step, check)
          lines.push(outcome.message)
          if (!outcome.ok) {
            aborted = 'wait-timeout'
            notes.push('waitFor timed out — remaining actions were skipped.')
            break
          }
          stableAtEnd = i === steps.length - 1 && step.expect?.stable === true
          // A waitFor that succeeds means the UI may now match a new state
          // that was not in the bound screenshot (text appeared, a region
          // changed, etc.). Never let later pointer actions in this batch
          // reuse coordinates/tokens from the pre-wait frame.
          interfaceChanged = true
          // Title waitFor matched a new foreground window: if it is a standard
          // dialog (#32770) of the same process, re-bind the batch so following
          // keyboard steps (Ctrl+A → path → Enter in Save As) can run here.
          if (strict && typeof step.expect?.title === 'string' && step.expect.title.trim()) {
            const rebound = await rebindAfterWaitFor(this, roundObs, taskTarget, step.expect, check)
            if (rebound?.obs) {
              roundObs = rebound.obs
              notes.push(rebound.note)
            }
          }
          continue
        }
        if (step.action === 'zoom' || step.action === 'zoomTo') {
          if (strict && interfaceChanged) {
            const remaining = steps.length - i
            notes.push(`StaleObservation: the interface already changed earlier in this batch, so old screenshot coordinates/regions cannot be reused for another pointer or region action. Stopped before step ${i + 1}; ${remaining} action(s) were skipped.${staleSuffix()} Use the fresh screenshot.`)
            aborted = 'stale'
            break
          }
          lines.push(step.action === 'zoom'
            ? await this.zoomRegion(step, check)
            : await this.zoomToRegion(step, check, strict ? roundObs : null))
          continue
        }
        if (step.action === 'get_state') {
          let cdpFocus = null, cdpWindow = null
          if (this.browser && this.browser.enabled !== false && typeof this.browser.activeFocus === 'function') {
            try {
              // Use the live foreground window (not an older round's app) so a
              // DOM focus value can never come from a different window than the
              // Window line reported by stateInfo.
              const fg = await this.driver.foreground()
              if (fg && await this.browserAttached(fg)) {
                cdpWindow = fg
                cdpFocus = await this.browser.activeFocus()
              }
            } catch {}
          }
          const state = await this.guard.stateInfo({ cdpFocus, cdpWindow })
          lines.push(state.text)
          if (strict && state.needsFrame) {
            aborted = 'stale'
            notes.push(`StaleObservation: state changed during inspection. ${steps.length - i - 1} remaining action(s) skipped. Inspect the new frame.`)
            break
          }
          continue
        }
        if (['label', 'box', 'line'].includes(step.action)) {
          marks.push({
            action: step.action, x: step.x, y: step.y,
            ...(step.w != null ? { w: step.w, h: step.h } : {}),
            ...(step.text ? { text: step.text } : {}),
          })
          overlayMarks.push(this.markPx(step))
          // Opensky keeps marks up for 7 seconds (mark() + clearMarks).
          try { this.overlay(overlayMarks, 7000) } catch {}
          if (step.text) lines.push(`${step.action}: ${step.text}`)
          continue
        }
        let current = step
        if (current.browser_ref && !current.browserRef) current = { ...current, browserRef: current.browser_ref }
        // Browser DOM ref (CDP lane): validate it against the DOM observation
        // that belongs to the same screenshot observation shown to the model.
        // Old refs fail closed as StaleObservation; nothing is clicked.
        if (current.browserRef) {
          if (!this.browser) throw Error('Invalid browser_ref: the Browser CDP lane, which is unavailable in this session.')
          if (!['click', 'double_click', 'right_click', 'type'].includes(current.action)) {
            throw Error('browser_ref is only valid for click, double_click, right_click or type')
          }
          const screenObsId = this.browserScreenObsId(strict, roundObs)
          let fg = null
          try {
            fg = strict ? (roundObs?.app || await this.driver.foreground()) : await this.driver.foreground()
            const att = await this.browserAttached(fg)
            if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP. Use the fresh screenshot / Browser DOM list.')
            const obs = this.browser.current?.(fg)
            if (!this.browserObsMatches(obs, screenObsId)) {
              throw Error('StaleObservation: the Browser DOM list is from an older screenshot. Use the fresh Browser DOM list.')
            }
            const { item } = this.browser.resolveRef(current.browserRef, { screenObsId })
            current = {
              ...current,
              item: current.item || {
                name: item.name, role: item.role, source: 'cdp',
                ...(item.sensitive === true ? { sensitive: true } : {}),
                ...(fg?.hwnd != null ? { target: { window: fg.hwnd } } : {}),
              },
              browserName: item.name,
              browserRole: item.role,
            }
          } catch (e) {
            if (strict && (e?.code === 'STALE_OBSERVATION' || /^StaleObservation/.test(e?.message || ''))) {
              notes.push(`${e.message}${staleSuffix()} Look at the fresh screenshot and its new Observation ID / Browser DOM list.`)
              aborted = 'stale'
              break
            }
            throw e
          }
        }
        // Element-token click: resolve against the observation the model was
        // shown. The token encodes that observation, so old tokens fail closed.
        const rawToken = typeof current.token === 'string' ? current.token.trim() : ''
        if (rawToken) {
          if (current.action !== 'click') throw Error('token is only supported for click actions')
          const obsForToken = strict ? roundObs : this.guard.observation
          try {
            const item = this.guard.resolveToken(rawToken, obsForToken)
            current = {
              action: 'click',
              x: item.x,
              y: item.y,
              text: current.text || item.name,
              effect: current.effect || 'none',
              item,
              token: rawToken,
              ...(current.window ? { window: current.window } : {}),
            }
          } catch (e) {
            if (strict && (e?.code === 'STALE_OBSERVATION' || /^StaleObservation/.test(e?.message || ''))) {
              notes.push(`${e.message}${staleSuffix()} Look at the fresh screenshot and use its new observation_id.`)
              aborted = 'stale'
              break
            }
            throw e
          }
        }
        // Numbered Set-of-Mark click: resolve the id from the bound observation.
        // Any newer observation makes old ids fail closed.
        if (current.id != null && ['click', 'double_click', 'right_click', 'setValue'].includes(current.action)) {
          let item
          try {
            item = this.guard.resolveId(current.id, strict ? roundObs : this.guard.observation)
          } catch (e) {
            if (strict) {
              notes.push(`${e.message}${staleSuffix()} Look at the fresh screenshot and use its new observation_id or element token.`)
              aborted = 'stale'
              break
            }
            throw e
          }
          current = current.action === 'setValue'
            ? { ...current, item, ...(item.token ? { token: item.token } : {}) }
            : {
                ...current,
                x: item.x, y: item.y, item,
                ...(item.token ? { token: item.token } : {}),
                ...(current.text ? {} : { text: item.name }),
                ...(current.action === 'click' ? { number: current.id } : {}),
              }
        }
        // Keyboard-first: typing then clicking Send/发送/搜索 in one batch becomes Enter.
        if (current.action === 'click' && justTyped && current.text && engineStaticMethods.isSendLike(current.text)) {
          notes.push(`Used Enter instead of clicking "${String(current.text).slice(0, 40)}"`)
          current = { action: 'press', text: 'enter', effect: current.effect || 'send', ...(current.window ? { window: current.window } : {}) }
        }
        // "click <label>" inside a workflow/numbered click carries an item.
        // Only resolve a label when no explicit grid coordinates were supplied;
        // a coordinate click may also carry descriptive text, and that text
        // must never override the user's/model's exact x,y target (or abort it
        // as "missing" when UIA cannot see the label).
        if (!current.item && current.text && (current.x == null && current.y == null) && ['click', 'double_click', 'right_click'].includes(current.action)) {
          let item = null
          let browserItem = null
          let browserLookupMissed = false
          let browserAttachedHere = false
          let browserError = null
          // Web pages: DOM-first. If the foreground page has a live CDP lane
          // observed for this exact screenshot, resolve the label to a DOM
          // element and click it through CDP (no OS pointer movement).
          if (this.browser && current.x == null && current.y == null) {
            try {
              const fg = strict ? (roundObs?.app || await this.driver.foreground()) : await this.driver.foreground()
              const att = await this.browserAttached(fg)
              if (att) {
                browserAttachedHere = true
                let bobs = typeof this.browser.current === 'function' ? this.browser.current(fg) : null
                if (!bobs && !strict) bobs = await this.browser.observe(fg, { observationId: null })
                const screenObsId = this.browserScreenObsId(strict, roundObs)
                if (this.browserObsMatches(bobs, screenObsId)) {
                  browserLookupMissed = true
                  const browserRole = String(current.browserRole || current.browser_role || '').trim()
                  const hit = this.browser.findRefByText?.(current.text, { role: browserRole })
                  if (hit) {
                    browserLookupMissed = false
                    browserItem = hit
                    current = {
                      ...current,
                      browserRef: hit.ref,
                      browserName: hit.name,
                      browserRole: hit.role,
                      item: {
                        name: hit.name, role: hit.role, source: 'cdp',
                        ...(hit.sensitive === true ? { sensitive: true } : {}),
                        ...(fg?.hwnd != null ? { target: { window: fg.hwnd } } : {}),
                      },
                    }
                  }
                }
              }
            } catch (e) { browserError = e }
          }
          if (!browserItem && (current.browserOnly || current.browser_only) && (browserLookupMissed || browserAttachedHere || browserError)) {
            // A recorded browser DOM click must not silently fall back to a
            // same-named UIA/OCR control (e.g. browser chrome) when the live
            // page is attached but the DOM lookup failed or could not be checked.
            const label = String(current.text).slice(0, 60)
            if (browserError) {
              throw Error(`Browser element "${label}" could not be checked through CDP: ${browserError?.message || browserError}`)
            }
            if (browserLookupMissed) {
              throw Error(`Browser element "${label}" was not found in the current page.`)
            }
            throw Error(`Browser element "${label}" could not be resolved in the current page observation.`)
          }
          if (!browserItem) {
            if (strict) {
              // Resolve names only against the bound observation (and its cached
              // OCR). Never rescan here: a rescan would create a new observation
              // and defeat the binding.
              item = this.guard.findLabel(current.text, roundObs)
              if (!item) {
                const earlierRan = lines.length > 0 || mutated
                const remaining = steps.length - i
                notes.push(`No control named "${String(current.text).slice(0, 60)}" in the current observation. Stopped before step ${i + 1}; ${remaining} action(s) were skipped.${earlierRan ? ' Earlier steps in this batch already executed — inspect the fresh screenshot and do not repeat them.' : ' Nothing was executed.'} Use the fresh screenshot and its new observation_id.`)
                aborted = 'missing'
                break
              }
            } else {
              await this.guard.map({ fresh: true })
              // UIA-only lookup first; cached OCR is not trusted until a forced
              // refresh below succeeds for the current window.
              item = this.guard.findLabel(current.text, undefined, { allowOcr: false })
              if (!item && typeof this.guard.refreshItems === 'function') {
                try {
                  await this.guard.refreshItems({ force: true })
                  item = this.guard.findLabel(current.text, undefined, { allowOcr: false })
                } catch {}
              }
              // No UIA match: fall back to OCR text on screen (canvas/non-UIA apps).
              if (!item && typeof this.guard.refreshOcr === 'function') {
                try {
                  const previousOcr = this.guard.ocr
                  const refreshed = await this.guard.refreshOcr({ force: true })
                  const freshOcr = refreshed || this.guard.ocr
                  const obsWindow = this.guard.observation?.window
                  // Require a positive window match. A missing observation
                  // window cannot prove a freshly OCR'd window is the same one.
                  const sameWindow = !!obsWindow && !!freshOcr?.window && String(obsWindow) === String(freshOcr.window)
                  // A failed forced capture may leave the old OCR cache in place;
                  // never click coordinates from that stale capture.
                  if (freshOcr && freshOcr !== previousOcr && sameWindow) {
                    item = this.guard.findLabel(current.text, { items: [], window: freshOcr.window, title: freshOcr.title })
                  }
                } catch {}
              }
              if (!item) {
                this.guard.observation = null
                throw Error(`No control named "${String(current.text).slice(0, 60)}" in the active window. Use pixel x,y or an exact name from the Controls list.`)
              }
            }
            current = { ...current, action: current.action, x: item.x, y: item.y, text: current.text, effect: current.effect || 'none', item, ...(rawToken ? { token: rawToken } : {}), ...(current.window ? { window: current.window } : {}) }
          }
        }
        if (current.action === 'click' && justTyped) {
          let label = current.item?.name || ''
          if (!label && current.x != null && typeof this.guard.hit === 'function') {
            if (strict) {
              try {
                // hit() takes the same 0–1000 grid coordinates as step.x/y.
                label = this.guard.hit(current.x, current.y, roundObs)?.name || ''
              } catch {}
            } else if (typeof this.guard.map === 'function') {
              try {
                await this.guard.map({ fresh: true })
                label = this.guard.hit(current.x, current.y)?.name || ''
              } catch {}
            }
          }
          if (engineStaticMethods.isSendLike(label)) {
            notes.push(`Used Enter instead of clicking "${String(label).slice(0, 40)}"`)
            current = { action: 'press', text: 'enter', effect: current.effect || 'send', ...(current.window ? { window: current.window } : {}) }
          }
        }

        // Re-validate the bound observation before every keyboard/pointer action
        // (TTL, current observation, foreground hwnd/pid/title/bounds/class/DPI).
        // Also stop a blind second pointer action after an earlier action has
        // already changed the UI in this same batch.
        if (strict && ['click', 'double_click', 'right_click', 'drag', 'scroll', 'move', 'copy_region', 'type', 'press', 'setValue'].includes(current.action)) {
          try {
            await this.guard.verifyObservation(roundObs, { id: roundObs.id, check, allowTitleChange: mutated, step: current })
          } catch (e) {
            if (e?.code === 'STALE_OBSERVATION') {
              const remaining = steps.length - i
              notes.push(`${e.message} Stopped before step ${i + 1}; ${remaining} action(s) were skipped.${staleSuffix()} Use the fresh screenshot.`)
              aborted = 'stale'
              break
            }
            if (e?.code === 'APP_POLICY_BLOCKED' || isRecoverableHostBlock(e)) {
              notes.push(blockedNote(e, i))
              aborted = 'blocked'
              break
            }
            throw e
          }
          const pointerAction = ['click', 'double_click', 'right_click', 'drag', 'scroll', 'move'].includes(current.action) &&
            !(current.action === 'scroll' && current.x == null && current.y == null)
          const regionAction = current.action === 'copy_region'
          if (interfaceChanged && (pointerAction || regionAction)) {
            const remaining = steps.length - i
            notes.push(`StaleObservation: the interface already changed earlier in this batch, so old screenshot coordinates/tokens/regions cannot be reused for another pointer or region action. Stopped before step ${i + 1}; ${remaining} action(s) were skipped.${staleSuffix()} Use the fresh screenshot.`)
            aborted = 'stale'
            break
          }
        }

        // Explicit window binding: the step names its target window (HWND/PID/
        // title). Verify it still exists, is visible and is foreground before
        // any approval/input; stale coordinates must never hit another window.
        let windowTarget = null
        const effectiveWindow = current.window || (taskTarget && engineStaticMethods.windowActions().includes(current.action) ? taskTarget : null)
        if (effectiveWindow) {
          try {
            windowTarget = await this.verifyWindowTarget({ ...current, window: effectiveWindow }, { check })
          } catch (e) {
            if (e?.code === 'WINDOW_TARGET_STALE') {
              const remaining = steps.length - i
              notes.push(`${e.message} Stopped before step ${i + 1}; ${remaining} action(s) were skipped.${staleSuffix()}`)
              aborted = 'stale'
              break
            }
            throw e
          }
        }

        // Non-strict local commands and workflow replay do not run the bound
        // observation verifier above, but pointer/background UIA targets still
        // must pass target-window policy before guard.before()/perform().
        if (!strict && ['click', 'double_click', 'right_click', 'drag', 'scroll', 'move', 'setValue'].includes(current.action) && typeof this.guard.assertPointerTargets === 'function') {
          try {
            await this.guard.assertPointerTargets(current)
          } catch (e) {
            if (e?.code === 'APP_POLICY_BLOCKED' || e?.code === 'STALE_OBSERVATION') {
              const remaining = steps.length - i
              notes.push(`${e.message} Stopped before step ${i + 1}; ${remaining} action(s) were skipped.${staleSuffix()}`)
              aborted = e.code === 'STALE_OBSERVATION' ? 'stale' : 'blocked'
              break
            }
            throw e
          }
        }

        const browserTyped = current.action === 'type' &&
          (current.browserRef || current.browser_ref || current.browserText || current.browser_text)
        if (useBatchReflect && !batch && this.isMutating(current)) {
          try {
            // guard.before() immediately re-probes focus for keyboard steps; skip
            // the duplicate focus probe in this before-state and backfill it from
            // guard.before()'s fresh result so reflection keeps exact focus data.
            const reuseGuardFocus = ['type', 'press'].includes(current.action) && !browserTyped
            batch = await this.guard.captureBatchState({ mark: true, full: false, skipFocus: reuseGuardFocus, check })
            batchFocusPending = reuseGuardFocus
            if (batch && typeof this.guard.batchTargetRect === 'function') {
              batch.targetRect = this.guard.batchTargetRect(steps)
            }
          } catch {
            batch = null
          }
        }
        let deferPressFocus = false
        if (current.action === 'press') {
          let browserShortcutPress = false
          const hold = Number(current.hold ?? 0)
          if (this.browser && this.browser.enabled !== false && !(hold > 0) &&
              typeof this.browser.supportsShortcut === 'function') {
            try { browserShortcutPress = this.browser.supportsShortcut(current.text) === true } catch { browserShortcutPress = true }
          }
          deferPressFocus = !browserShortcutPress
        }
        let deferTypeFocus = false
        if (current.action === 'type' && !browserTyped) {
          const text = current.text == null ? '' : String(current.text)
          const appTitle = String(roundObs?.app?.title ?? this.guard.observation?.app?.title ?? '')
          const browserTypeLane = this.browser && this.browser.enabled !== false &&
            typeof this.browser.typeActive === 'function' && browserTitleHint(appTitle)
          deferTypeFocus = text !== '' && !browserTypeLane && !backgroundTypePossible(this, this.driver, text)
        }

        let before
        if (skipReview) {
          const pre = typeof this.guard.assertAllowed === 'function'
            ? await this.guard.assertAllowed(current, { check })
            : null
          // `ask` from appPolicies still asks on the fast path. Local commands
          // additionally honor the caller's explicit review mode: if that mode
          // would require approval for this step, run guard.before (with the
          // mode temporarily restored) instead of silently skipping review.
          let needsApproval = !!pre?.ask
          if (
            honorReview && !needsApproval && beforeReview !== 'never' && pre?.fg &&
            typeof this.guard.approvalDecision === 'function'
          ) {
            let kind = null
            if (typeof this.guard.kindFor === 'function') {
              try { ({ kind } = this.guard.kindFor(current, pre.fg)) } catch {}
            }
            needsApproval = this.guard.approvalDecision(current, { kind, policy: pre, review: beforeReview }).ask === true
          }
          if (needsApproval) {
            const savedReview = this.guard.review
            this.guard.review = beforeReview
            try { before = await this.guard.before(current, { check, light: true, verify: false, allowTitleChange: mutated }) }
            finally { this.guard.review = savedReview }
          } else {
            before = { frame: null, item: current.item || null, kind: null, app: pre?.fg || null }
          }
        } else {
          try {
            before = await this.guard.before(current, { check, light: !verify, verify, allowTitleChange: mutated, deferKeyboardFocus: deferPressFocus || deferTypeFocus })
          } catch (e) {
            if (isRecoverableHostBlock(e)) {
              notes.push(blockedNote(e, i))
              aborted = 'blocked'
              break
            }
            throw e
          }
        }
        check()
        if (batch && batchFocusPending && before?.focus && typeof this.guard.focusOf === 'function') {
          batch.focus = this.guard.focusOf(before.focus)
          batchFocusPending = false
        }
        let resolvedTarget = windowTarget
        if (windowTarget) {
          try {
            await this.assertWindowForeground(windowTarget, { check })
          } catch (e) {
            if (e?.code === 'WINDOW_TARGET_STALE') {
              const remaining = steps.length - i
              notes.push(`${e.message} Stopped before step ${i + 1}; ${remaining} action(s) were skipped.${staleSuffix()}`)
              aborted = 'stale'
              break
            }
            throw e
          }
        }
        const targetHwnd = resolvedTarget?.hwnd || current.item?.target?.window || roundObs?.window || this.guard.observation?.window || null
        const actedAt = performance.now()
        this._lastTraceItem = null
        this.actionStarted = true
        this._finalStayDeferred = false
        let result
        try {
          result = await this.perform(current, check, {
            targetHwnd,
            explicitWindow: !!resolvedTarget,
            observationId: strict ? (roundObs?.id || null) : null,
            obsWindow: roundObs?.window || this.guard.observation?.window || null,
            deferFinalStay: useBatchReflect && !!batch && current.action === 'type' && i === steps.length - 1,
          })
        } catch (e) {
          // A DOM ref/element or target window that disappeared during the step
          // is a stale observation: stop the batch cleanly so the live loop
          // returns a fresh screenshot instead of crashing the session.
          if (e?.code === 'WINDOW_TARGET_STALE' || /^WindowTarget(?:Lost|Changed):/.test(String(e?.message || ''))) {
            const remaining = steps.length - i
            notes.push(`${e.message} Stopped before step ${i + 1}; ${remaining} action(s) were skipped.${staleSuffix()}`)
            aborted = 'stale'
            break
          }
          if (e?.code === 'STALE_OBSERVATION' || /^StaleObservation/.test(String(e?.message || ''))) {
            const remaining = steps.length - i
            notes.push(`${e.message} Stopped before step ${i + 1}; ${remaining} action(s) were skipped.${staleSuffix()} Use the fresh screenshot and its new Observation ID / Browser DOM list.`)
            aborted = 'stale'
            break
          }
          if (e?.code === 'APP_POLICY_BLOCKED' || isRecoverableHostBlock(e)) {
            notes.push(blockedNote(e, i))
            aborted = 'blocked'
            break
          }
          throw e
        }
        if (this._finalStayDeferred) {
          deferredTypeStep = current
          deferredTypeTarget = targetHwnd
        }
        if (batch && batchFocusPending && this.guard.focusBefore && typeof this.guard.focusOf === 'function') {
          batch.focus = this.guard.focusOf(this.guard.focusBefore)
          batchFocusPending = false
        }
        // Browser/CDP typing (including browserRef/browserText/typeActive) must keep
        // a following Send click on the browser lane instead of turning it into
        // an OS Enter that would land on whatever has native focus. Only real
        // OS keyboard typing qualifies; background setValue never focuses the
        // edited field either.
        justTyped = current.action === 'type' && this._lastTypeBrowser !== true
        const mutatingActions = ['click', 'double_click', 'right_click', 'drag', 'press', 'open', 'scroll', 'type', 'setValue', 'window_control']
        const mutatedThisStep = this.isMutating(current)
        if (mutatingActions.includes(current.action)) mutated = true
        // Any mutating input action can change the layout: clicks/press can open
        // menus or dialogs, and typing/setValue can trigger search suggestions,
        // autocomplete popups or dynamic form changes. Follow-up pointer actions
        // must therefore use a fresh screenshot. (A send-like click right after
        // typing was already converted to Enter above and is not a pointer action.)
        if (['click', 'double_click', 'right_click', 'drag', 'press', 'open', 'scroll', 'type', 'setValue', 'window_control'].includes(current.action)) interfaceChanged = true
        if (useBatchReflect && batch && mutatedThisStep) {
          batchRan = true
          executedMutating.push(current)
        }
        // UI may have changed: never reuse the cached control list after these.
        // Typing into a field does not change the control tree, so keep the UIA
        // cache across type (refreshItems still expires it after TREE_TTL).
        if (['click', 'double_click', 'right_click', 'drag', 'press', 'open', 'scroll', 'setValue', 'window_control'].includes(current.action)) {
          this.guard.observation = null
        }
        // Screen text may change after any input (typed text, drag, new page, ...).
        if (['click', 'double_click', 'right_click', 'drag', 'press', 'open', 'scroll', 'type', 'setValue', 'window_control'].includes(current.action)) {
          this.guard.ocr = null
        }
        if (result) lines.push(result)
        // Recording support: keep a compact record of each executed step plus
        // its resolved control (name/role/automationId) for the live recorder.
        try {
          let traceItem = current.item || before?.item || this._lastTraceItem || null
          if (!traceItem && ['click', 'double_click', 'right_click'].includes(current.action) && current.text) {
            traceItem = this.guard.findLabel(current.text) || null
          }
          const { item: _omitItem, ...plainStep } = current
          const beforeTitle = String(before?.app?.title ?? this.guard.observation?.title ?? '').replace(/\s+/g, ' ').trim()
          const beforeHwnd = before?.app?.hwnd ?? before?.app?.window ?? null
          const beforeWindowId = beforeHwnd == null ? '' : String(beforeHwnd).trim()
          // Per-step focused control metadata (never raw sensitive labels/ids)
          // lets workflow recording persist a selector for type steps that ran
          // against the already-focused edit field.
          let focusMeta = null
          if (current.action === 'type') {
            const rawFocus = this.guard.focusBefore?.field
            const safeFocus = rawFocus && typeof rawFocus === 'object'
              ? (this.guard.sanitizeFocus?.({ field: rawFocus })?.field || rawFocus)
              : null
            if (safeFocus) {
              const fSensitive = safeFocus.sensitive === true || safeFocus.isPassword === true
              focusMeta = {
                name: fSensitive ? 'Password field' : String(safeFocus.name || '').slice(0, 96),
                role: String(safeFocus.role || '').slice(0, 32),
                sensitive: fSensitive,
                isPassword: safeFocus.isPassword === true,
              }
              const aid = String(safeFocus.automationId || safeFocus.automation_id || '').trim()
              if (aid && !fSensitive) focusMeta.automationId = aid.slice(0, 96)
            }
          }
          trace.push({
            action: current.action,
            step: plainStep,
            item: traceItem ? { ...traceItem } : null,
            result: typeof result === 'string' ? result.slice(0, 300) : '',
            mutated: mutatedThisStep,
            ...(focusMeta ? { focus: focusMeta } : {}),
            ...(beforeTitle ? { windowTitle: beforeTitle.slice(0, 120) } : {}),
            ...(beforeWindowId ? { windowId: beforeWindowId.slice(0, 32) } : {}),
          })
        } catch {}
        if (skipReview || !verify) {
          // Local commands / live fast path take no per-step verification
          // screenshot: the next round's fresh screenshot shows the outcome.
          this.guard.lastFrame = null
        } else {
          const outcome = await this.guard.after(current, before, {
            more: i < steps.length - 1,
            actedAt,
            check,
          })
          if (outcome.message) notes.push(outcome.message)
          if (outcome.pause) outcomePause = outcome
          if (outcome.stop) {
            aborted = 'verification'
            notes.push(`Remaining ${Math.max(0, steps.length - i - 1)} action(s) were skipped.`)
            break
          }
        }
        // Blind-combo execution guard: if this action may open a menu/dialog/new
        // page and a later step still targets old screenshot coordinates/tokens,
        // verify the UI did not change before running that later pointer action.
        if (useBatchReflect && batch && this.isTransitionTrigger(current) && this.hasLaterSpatial(steps, i)) {
          const probe = await this.guard.probeTransition(batch, { delayMs: 65, check })
          if (probe?.transition) {
            const remaining = steps.length - i - 1
            const message = `${probe.transition}: ${probe.detail || 'UI changed after the previous action'}. Stopped the batch before the next coordinate action; inspect the fresh screenshot before continuing.`
            batchStopped = {
              classification: probe.transition,
              action: 'InspectFreshScreen',
              pause: false,
              stop: true,
              message,
              evidence: {
                transition: probe.transition,
                detail: probe.detail,
                ...(probe.diff ? { pixel: probe.diff } : {}),
                ...(probe.foreground ? { foreground: probe.foreground } : {}),
              },
            }
            notes.push(message)
            if (remaining > 0) notes.push(`Remaining ${remaining} action(s) were skipped.`)
            break
          }
        }
      }

    let reflection = null
    let pendingReflect = null
    this.lastActionAt = performance.now()
    if (useBatchReflect && batch && batchRan && !aborted && !batchStopped && !outcomePause) {
      let afterState = null
      try {
        afterState = await this.guard.captureBatchState({
          mark: false, full: true, skipUia: deferAfterUia, includeRawFocus: this._finalStayDeferred === true, check,
        })
      } catch (e) {
        if (/You took control|Paused/i.test(String(e?.message || ''))) throw e
      }
      if (this._finalStayDeferred) {
        this._finalStayDeferred = false
        if (afterState?.rawFocus) await this.guard.stays({ fg: afterState.fg, focus: afterState.rawFocus })
        else await this.guard.stays()
        if (deferredTypeStep) {
          recordTypedInput(this, deferredTypeStep, deferredTypeTarget, this.guard.focusBefore?.field)
          deferredTypeStep = null
        }
      }
      if (afterState) {
        if (deferAfterUia) {
          pendingReflect = { before: batch, after: afterState, steps: executedMutating.slice(), targetRect: batch.targetRect || null }
        } else try {
          const reflected = await this.guard.reflectBatch(batch, afterState, executedMutating, {
            more: false,
            targetRect: batch.targetRect || null,
          })
          reflection = reflected.reflection
          if (reflected.message) notes.push(reflected.message)
        } catch (e) {
          if (/You took control|Paused/i.test(String(e?.message || ''))) throw e
        }
      }
    }
    if (this._finalStayDeferred) {
      this._finalStayDeferred = false
      await this.guard.stays()
      if (deferredTypeStep) recordTypedInput(this, deferredTypeStep, deferredTypeTarget, this.guard.focusBefore?.field)
    }
    if (!reflection && batchStopped) {
      reflection = {
        beforeObsId: batch?.obsId || null,
        afterObsId: null,
        classification: batchStopped.classification,
        changed: batchStopped.classification !== 'NoVisibleChange',
        action: batchStopped.action,
        pause: false,
        stop: true,
        message: batchStopped.message,
        batchStopped: true,
        evidence: batchStopped.evidence || {},
      }
    }
    if (!reflection && outcomePause) {
      reflection = {
        beforeObsId: batch?.obsId || null,
        afterObsId: null,
        classification: outcomePause.classification || 'NoVisibleChange',
        changed: outcomePause.changed === true,
        action: 'PauseForHuman',
        pause: true,
        stop: true,
        message: outcomePause.message,
        batchStopped: false,
      }
    }
    check()
    const summary = lines.length ? lines.join('; ') : aborted ? 'Nothing executed' : 'Done'
    const result = {
      result: summary,
      notes,
      marks,
      trace,
      ...(this.guard.lastZoom ? { zoom: this.guard.lastZoom } : {}),
      ...(mutated ? { mutated: true } : {}),
      ...(stableAtEnd ? { stableAtEnd: true } : {}),
      ...(aborted ? { interrupted: aborted } : {}),
      ...(aborted === 'stale' ? { stale: true } : {}),
      ...(reflection ? { reflection } : {}),
    }
    if (pendingReflect) result.pendingReflect = pendingReflect
    return result
    } finally {
      this.guard.review = beforeReview
    }
  }
}

// Finish a deferred live batch reflection from the settled numbered snapshot's
// fresh observation controls instead of paying a separate UIA scan right after
// the action. Falls back to a state scan when the snapshot failed.
export async function finishDeferredReflection(guard, res, pixelDiff = null) {
  const pending = res?.pendingReflect
  if (!pending) return res
  delete res.pendingReflect
  const before = pixelDiff && typeof pixelDiff === 'object' ? { ...pending.before, precomputedPixelDiff: pixelDiff } : pending.before
  let after = pending.after
  const obs = guard?.observation
  if (Array.isArray(obs?.items) && obs.itemsScanned) {
    const controls = guard.controlsFromGrid(obs.items)
    after = { ...after, fg: foregroundOf(obs.app), controls, uiaHash: sigOfControls(controls), uiaCount: controls.length }
  } else {
    try {
      const fresh = await guard.captureBatchState({ full: true, skipFocus: true })
      after = { ...after, fg: fresh.fg, controls: fresh.controls, uiaHash: fresh.uiaHash, uiaCount: fresh.uiaCount }
    } catch {}
  }
  try {
    const reflected = await guard.reflectBatch(before, after, pending.steps, { more: false, targetRect: pending.targetRect || null })
    if (reflected.reflection) res.reflection = reflected.reflection
    if (reflected.message) res.notes = [...(res.notes || []), reflected.message]
  } catch (e) {
    if (/You took control|Paused/i.test(String(e?.message || ''))) throw e
  }
  return res
}
