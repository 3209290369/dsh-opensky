// Execution engine for dsh-opensky: runs validated step batches through the
// Opensky-style guard and Windows driver; also serves the local fast path.
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { LocalCommands, programs, validate } from './commands.js'
import { workflow, isWorkflow } from './workflows.js'
import { showOverlay } from './ui.js'
import { normalizeLabel } from './guard.js'

const appLabels = {
  edge: 'Microsoft Edge', word: 'Word', excel: 'Excel', vscode: 'VS Code',
  whatsapp: 'WhatsApp', teams: 'Teams', doubao: '豆包',
}
const cap = (s) => s[0].toUpperCase() + s.slice(1)

export class Engine {
  constructor({ driver, guard, signal, platform = 'win32', dataDir, overlay = showOverlay, mode = 'local', browser = null }) {
    this.driver = driver
    this.guard = guard
    this.signal = signal
    this.platform = platform
    this.dataDir = dataDir
    this.overlay = overlay
    this.browser = browser || null
    const m = String(mode || 'local').trim().toLowerCase()
    this.mode = m === 'borrow' || m === 'low-disruption' ? 'borrow' : 'local'
    this.local = new LocalCommands(guard.now ?? (() => performance.now()))
    this.lock = Promise.resolve()
  }

  // Borrow mode: physical input briefly takes the target window and cursor,
  // then the helper restores the user's foreground window and cursor unless
  // the step opened a menu/dialog/new window. UIA InvokePattern/ValuePattern
  // paths stay background and do not call this.
  async withBorrow(targetHwnd, fn) {
    if (this.mode !== 'borrow' || typeof this.driver?.borrowBegin !== 'function') return fn()
    let state = null
    try {
      state = await this.driver.borrowBegin(targetHwnd ?? null)
    } catch (e) {
      throw Error('Low-disruption mode could not borrow the foreground window: ' + String(e?.message || e))
    }
    if (state && state.ok === false) {
      throw Error(`Low-disruption mode could not activate the target window (foreground=${state.foreground ?? 'unknown'}). Nothing was clicked or typed; close the covering window or set DSH_OPENSKY_MODE=local.`)
    }
    try {
      return await fn()
    } finally {
      try { await this.driver.borrowEnd?.() } catch {}
    }
  }

  videosDir() {
    return join(process.env.USERPROFILE || homedir(), 'Videos')
  }

  // Screen-pixel marks for the overlay, matching Opensky overlay.js coordinates.
  markPx(step) {
    const toPx = (v) => Math.round((v / 1000) * this.guard.bounds.width) + this.guard.bounds.x
    const toPy = (v) => Math.round((v / 1000) * this.guard.bounds.height) + this.guard.bounds.y
    if (step.action === 'label') return { action: 'label', x: toPx(step.x ?? 500), y: toPy(step.y ?? 400), text: step.text }
    return {
      action: step.action,
      x: toPx(step.x ?? 0), y: toPy(step.y ?? 0),
      w: Math.round(((step.w ?? 0) / 1000) * this.guard.bounds.width),
      h: Math.round(((step.h ?? 0) / 1000) * this.guard.bounds.height),
      ...(step.text ? { text: step.text } : {}),
    }
  }

  // Serialize every desktop batch so two tool calls never interleave input.
  exclusive(fn) {
    const run = this.lock.then(fn, fn)
    this.lock = run.catch(() => {})
    return run
  }

  check() {
    this.signal?.throwIfAborted?.()
  }

  // Optional Chromium CDP lane. It only attaches when the foreground window is
  // a Chromium page matching a target exposed by an already-running debugging
  // port; otherwise every caller transparently falls back to UIA + screenshot.
  async browserAttached(fg = null, { fresh = false } = {}) {
    if (!this.browser || this.browser.enabled === false) return null
    try {
      const app = fg || await this.driver.foreground()
      return await this.browser.attachForForeground(app, { fresh })
    } catch {
      return null
    }
  }

  browserScreenObsId(strict, roundObs) {
    return strict && roundObs?.id ? roundObs.id : null
  }

  browserObsMatches(obs, screenObsId) {
    if (!obs) return false
    if (!screenObsId) return true
    return !obs.screenObsId || obs.screenObsId === screenObsId
  }

  toPx(step) {
    return this.guard.toPx(step.x ?? 0, step.y ?? 0)
  }

  // A click on a send/submit/search style button right after typing in the
  // same batch is almost always just "send the message"; the keyboard does
  // the same thing faster and without pixel aiming, so perform Enter instead.
  static isSendLike(label) {
    const cleaned = String(label ?? '')
      .replace(/[\s\u00a0]+/g, '')
      .replace(/[（(][^）)]*[)）]/g, '')
      .toLowerCase()
    return /^(发送|發送|发送消息|send|sendmessage|sendnow|submit|提交|搜索|search|查询|reply|回复|发布|post|share|分享)$/.test(cleaned)
  }

  // Condition-based wait: poll UIA/title/screen-diff and return as soon as the
  // condition holds, instead of sleeping for a fixed number of seconds.
  async waitFor(step, check = () => this.check()) {
    const exp = step.expect && typeof step.expect === 'object' ? step.expect : {}
    const timeoutMs = Math.max(50, Math.min(20000, Number(step.timeoutMs ?? exp.timeoutMs ?? 3000) || 3000))
    const intervalMs = Math.max(50, Math.min(1000, Number(step.intervalMs ?? exp.intervalMs ?? 180) || 180))
    const started = performance.now()
    const deadline = started + timeoutMs
    const state = exp.state === 'disappear' ? 'disappear' : 'appear'
    const wantChange = exp.change === true
    const wantStable = exp.stable === true
    const wantedText = typeof exp.text === 'string' ? exp.text.trim() : ''
    const wantedRole = typeof exp.role === 'string' ? exp.role.trim().toLowerCase() : ''
    const wantedTitle = typeof exp.title === 'string' ? exp.title.trim() : ''
    const desc = []
    if (wantedText) desc.push(`${wantedRole ? wantedRole + ' ' : ''}"${wantedText}" ${state}`)
    if (wantedTitle) desc.push(`title contains "${wantedTitle}"`)
    if (wantChange) desc.push('screen changes')
    if (wantStable) desc.push('screen becomes stable')
    const label = desc.join(' and ') || 'condition'

    let mark = null
    if (wantChange && typeof this.driver?.markScreen === 'function') {
      try { mark = await this.driver.markScreen() } catch {}
    }
    let stablePrev = null
    let ocrAt = -Infinity
    let lastDetail = ''

    const poll = async () => {
      check()
      const details = []
      let ok = true

      if (wantChange) {
        let changed = false
        if (mark && typeof this.driver?.diffMark === 'function') {
          try {
            const region = step.x != null && step.w != null && step.h != null
              ? this.guard.regionPx({ ...step, action: 'box' }, mark)
              : undefined
            const d = await this.driver.diffMark(region)
            changed = !!(d && (d.mismatch || d.changed >= 12))
            details.push(changed ? 'screen changed' : 'no change yet')
          } catch { details.push('diff unavailable') }
        } else {
          details.push('diff unavailable')
        }
        if (!changed) ok = false
      }

      if (wantStable) {
        let same = false
        if (typeof this.driver?.snap === 'function') {
          try {
            const shot = await this.driver.snap({ maxEdge: 360, quality: 25 })
            const buf = Buffer.from(shot.jpeg)
            if (stablePrev && stablePrev.equals(buf)) same = true
            stablePrev = buf
            details.push(same ? 'screen stable' : 'screen still changing')
          } catch { details.push('snapshot unavailable') }
        } else {
          details.push('snapshot unavailable')
        }
        if (!same) ok = false
      }

      if (wantedTitle) {
        try {
          const fg = await this.driver.foreground()
          const hit = String(fg?.title || '').toLowerCase().includes(wantedTitle.toLowerCase())
          if (!hit) ok = false
          details.push(hit ? 'title matched' : `title="${String(fg?.title || '').slice(0, 60)}"`)
        } catch { ok = false }
      }

      if (wantedText) {
        let item = null
        let probe = null
        let browserChecked = false
        if (this.browser && typeof this.browser.hasText === 'function') {
          try {
            const fg = await this.driver.foreground()
            const att = await this.browserAttached(fg)
            if (att) {
              const presentDom = await this.browser.hasText(wantedText, { state })
              browserChecked = true
              if (!presentDom) ok = false
              details.push(presentDom
                ? (state === 'disappear' ? `DOM text "${wantedText}" disappeared` : `DOM text found "${wantedText}"`)
                : `DOM text "${wantedText}" ${state === 'disappear' ? 'still present' : 'not present'}`)
            }
          } catch {}
        }
        if (!browserChecked) {
          try {
            if (typeof this.guard.scanItems === 'function') {
              // Read-only probe: never replaces the bound observation / its tokens
              // while waitFor is polling.
              probe = await this.guard.scanItems()
              item = this.guard.findLabel(wantedText, probe)
            } else if (typeof this.guard.refreshItems === 'function') {
              await this.guard.refreshItems({ force: true })
              item = this.guard.findLabel(wantedText)
            }
          } catch {}
          if (item && wantedRole && String(item.role || '').toLowerCase() !== wantedRole) item = null
          if (!item && exp.ocr === true && typeof this.guard.refreshOcr === 'function') {
            const nowMs = performance.now()
            if (nowMs - ocrAt >= 900) {
              ocrAt = nowMs
              try {
                await this.guard.refreshOcr({ force: true })
                item = this.guard.findLabel(wantedText, probe || undefined)
              } catch {}
              if (item && wantedRole && String(item.role || '').toLowerCase() !== wantedRole) item = null
            }
          }
          const present = !!item
          const matched = state === 'disappear' ? !present : present
          if (!matched) ok = false
          details.push(present ? `found "${wantedText}"` : `"${wantedText}" not present`)
        }
      }

      lastDetail = details.join('; ')
      return { ok, details: lastDetail }
    }

    for (;;) {
      const result = await poll()
      if (result.ok) {
        const ms = Math.round(performance.now() - started)
        return { ok: true, ms, message: `waitFor satisfied after ${ms}ms (${label})${lastDetail ? `: ${lastDetail}` : ''}` }
      }
      const left = deadline - performance.now()
      if (left <= 0) break
      await delay(Math.min(intervalMs, left))
    }
    const ms = Math.round(performance.now() - started)
    return {
      ok: false,
      ms,
      message: `waitFor timed out after ${ms}ms (${label})${lastDetail ? `; last state: ${lastDetail}` : ''}`,
    }
  }

  isMutating(step) {
    return !!step && !['wait', 'waitFor', 'ocr', 'label', 'box', 'line', 'move', 'copy_region', 'record'].includes(step.action)
  }

  // A coordinate/token pointer action that relies on the screenshot from the
  // start of the batch. Used to stop blind combo clicks after a UI transition.
  isSpatialPointer(step) {
    if (!step) return false
    if (!['click', 'double_click', 'right_click', 'drag', 'scroll'].includes(step.action)) return false
    if (step.action === 'scroll' && step.x == null && step.y == null) return false
    if (step.item && step.action === 'click') return false // exact control object re-resolved from an observation
    return step.x != null || step.y != null || step.id != null || step.token != null || step.browserRef != null || step.browser_ref != null || !!step.item
  }

  isTransitionTrigger(step) {
    return !!step && ['click', 'double_click', 'right_click', 'press', 'open'].includes(step.action)
  }

  hasLaterSpatial(steps, index) {
    for (let j = index + 1; j < steps.length; j++) {
      if (this.isSpatialPointer(steps[j])) return true
    }
    return false
  }

  // Read-only zoom: crop a 0–1000 grid region from a fresh screen capture and
  // return an enlarged in-memory JPEG. LiveRunner attaches it to the tool
  // result so the model can read small text/dense controls without guessing.
  async zoomRegion(step, check = () => this.check()) {
    check()
    if (typeof this.driver?.zoom !== 'function') return 'Zoom is not available in this host.'
    const bounds = this.guard?.bounds || { x: 0, y: 0, width: 1, height: 1 }
    const a = this.guard.toPx(step.x ?? 0, step.y ?? 0)
    const b = this.guard.toPx((step.x ?? 0) + (step.w ?? 0), (step.y ?? 0) + (step.h ?? 0))
    const rect = {
      x: Math.round(a.x - (bounds.x || 0)),
      y: Math.round(a.y - (bounds.y || 0)),
      w: Math.max(1, Math.round(b.x - a.x)),
      h: Math.max(1, Math.round(b.y - a.y)),
    }
    try {
      const img = await this.driver.zoom({ rect, maxEdge: 1024, quality: 88 })
      const jpeg = Buffer.isBuffer(img?.jpeg) ? img.jpeg : Buffer.from(img?.jpeg || '')
      if (!jpeg.length) return 'Zoom failed: empty image.'
      this.guard.lastZoom = {
        jpeg,
        bytes: jpeg.length,
        width: img.width || rect.w,
        height: img.height || rect.h,
        rect,
        grid: { x: step.x, y: step.y, w: step.w, h: step.h },
      }
      return `Zoomed region x=${step.x} y=${step.y} w=${step.w} h=${step.h} (enlarged ${img.width || rect.w}x${img.height || rect.h} image attached before the fresh full screenshot; coordinates stay on the full-screen 0–1000 grid).`
    } catch (e) {
      return `Zoom failed: ${e?.message || e}`
    }
  }

  async runSteps(steps, { skipReview = false, verify = true, reflect = false, check = () => this.check(), observationId = null, requireObservation = false } = {}) {
    const beforeReview = this.guard.review
    if (skipReview) this.guard.review = 'never'
    const lines = []
    const notes = []
    const marks = []
    const overlayMarks = []
    const strict = requireObservation === true || observationId != null
    const useBatchReflect = reflect === true && !verify && !skipReview
    let roundObs = null
    let aborted = null
    let mutated = false
    let batch = null
    let batchRan = false
    let batchStopped = null
    let outcomePause = null
    const executedMutating = []
    this.guard.lastCrop = null
    this.guard.lastZoom = null
    let justTyped = false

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

    try {
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]
        check()
        if (step.action === 'wait') {
          // Honour "seconds" (0–15 s). Waiting 400 ms made the model re-check
          // chat replies in several extra 3–5 s rounds instead of one wait.
          const secs = Number.isFinite(step.seconds) ? Math.max(0, Math.min(15, step.seconds)) : 0.4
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
            notes.push('waitFor timed out — remaining actions were skipped.')
            break
          }
          continue
        }
        if (step.action === 'zoom') {
          lines.push(await this.zoomRegion(step, check))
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
          if (!this.browser) throw Error('Browser DOM lane is not available in this session.')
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
                ...(fg?.hwnd != null ? { target: { window: fg.hwnd } } : {}),
              },
              browserName: item.name,
              browserRole: item.role,
            }
          } catch (e) {
            if (strict && (e?.code === 'STALE_OBSERVATION' || /^StaleObservation/.test(e?.message || ''))) {
              notes.push(`${e.message} Nothing was executed for this call. Look at the fresh screenshot and its new Observation ID / Browser DOM list.`)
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
            }
          } catch (e) {
            if (strict && (e?.code === 'STALE_OBSERVATION' || /^StaleObservation/.test(e?.message || ''))) {
              notes.push(`${e.message} Nothing was executed for this call. Look at the fresh screenshot and use its new observation_id.`)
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
              notes.push(`${e.message} Nothing was executed for this call. Look at the fresh screenshot and use its new observation_id or element token.`)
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
        if (current.action === 'click' && justTyped && current.text && Engine.isSendLike(current.text)) {
          notes.push(`Used Enter instead of clicking "${String(current.text).slice(0, 40)}"`)
          current = { action: 'press', text: 'enter', effect: current.effect || 'send' }
        }
        // "click <label>" inside a workflow/numbered click carries an item.
        if (!current.item && current.text && current.action === 'click') {
          let item = null
          let browserItem = null
          // Web pages: DOM-first. If the foreground page has a live CDP lane
          // observed for this exact screenshot, resolve the label to a DOM
          // element and click it through CDP (no OS pointer movement).
          if (this.browser && current.x == null && current.y == null) {
            try {
              const fg = strict ? (roundObs?.app || await this.driver.foreground()) : await this.driver.foreground()
              const att = await this.browserAttached(fg)
              if (att) {
                let bobs = typeof this.browser.current === 'function' ? this.browser.current(fg) : null
                if (!bobs && !strict) bobs = await this.browser.observe(fg, { observationId: null })
                const screenObsId = this.browserScreenObsId(strict, roundObs)
                if (this.browserObsMatches(bobs, screenObsId)) {
                  const hit = this.browser.findRefByText?.(current.text)
                  if (hit) {
                    browserItem = hit
                    current = {
                      ...current,
                      browserRef: hit.ref,
                      browserName: hit.name,
                      browserRole: hit.role,
                      item: {
                        name: hit.name, role: hit.role, source: 'cdp',
                        ...(fg?.hwnd != null ? { target: { window: fg.hwnd } } : {}),
                      },
                    }
                  }
                }
              }
            } catch {}
          }
          if (!browserItem) {
            if (strict) {
              // Resolve names only against the bound observation (and its cached
              // OCR). Never rescan here: a rescan would create a new observation
              // and defeat the binding.
              item = this.guard.findLabel(current.text, roundObs)
              if (!item) {
                notes.push(`No control named "${String(current.text).slice(0, 60)}" in the current observation. Nothing was executed; use the fresh screenshot and its new observation_id.`)
                aborted = 'missing'
                break
              }
            } else {
              await this.guard.map({ fresh: true })
              item = this.guard.findLabel(current.text)
              if (!item && typeof this.guard.refreshItems === 'function') {
                try {
                  await this.guard.refreshItems({ force: true })
                  item = this.guard.findLabel(current.text)
                } catch {}
              }
              // No UIA match: fall back to OCR text on screen (canvas/non-UIA apps).
              if (!item && typeof this.guard.refreshOcr === 'function') {
                try {
                  await this.guard.refreshOcr({ force: true })
                  item = this.guard.findLabel(current.text)
                } catch {}
              }
              if (!item) {
                this.guard.observation = null
                throw Error(`No control named "${String(current.text).slice(0, 60)}" in the active window. Use pixel x,y or an exact name from the Controls list.`)
              }
            }
            current = { action: 'click', x: item.x, y: item.y, text: current.text, effect: current.effect || 'none', item, ...(rawToken ? { token: rawToken } : {}) }
          }
        }
        if (current.action === 'click' && justTyped) {
          let label = current.item?.name || ''
          if (!label && current.x != null && typeof this.guard.hit === 'function') {
            if (strict) {
              try {
                const p = this.toPx(current)
                label = this.guard.hit(p.x, p.y, roundObs)?.name || ''
              } catch {}
            } else if (typeof this.guard.map === 'function') {
              try {
                await this.guard.map({ fresh: true })
                const p = this.toPx(current)
                label = this.guard.hit(p.x, p.y)?.name || ''
              } catch {}
            }
          }
          if (Engine.isSendLike(label)) {
            notes.push(`Used Enter instead of clicking "${String(label).slice(0, 40)}"`)
            current = { action: 'press', text: 'enter', effect: current.effect || 'send' }
          }
        }

        // Re-validate the bound observation before every keyboard/pointer action
        // (TTL, current observation, foreground hwnd/pid/title/bounds/class/DPI).
        // Also stop a blind second pointer action after an earlier action has
        // already changed the UI in this same batch.
        if (strict && ['click', 'double_click', 'right_click', 'drag', 'scroll', 'type', 'press', 'setValue'].includes(current.action)) {
          try {
            await this.guard.verifyObservation(roundObs, { id: roundObs.id, check })
          } catch (e) {
            if (e?.code === 'STALE_OBSERVATION') {
              const remaining = steps.length - i
              notes.push(`${e.message} Stopped before step ${i + 1}; ${remaining} action(s) were skipped. Use the fresh screenshot.`)
              aborted = 'stale'
              break
            }
            throw e
          }
          const pointerAction = ['click', 'double_click', 'right_click', 'drag', 'scroll'].includes(current.action) &&
            !(current.action === 'scroll' && current.x == null && current.y == null)
          if (mutated && pointerAction) {
            const remaining = steps.length - i
            notes.push(`StaleObservation: the interface already changed earlier in this batch, so old screenshot coordinates/tokens cannot be reused for another pointer action. Stopped before step ${i + 1}; ${remaining} action(s) were skipped. Use the fresh screenshot.`)
            aborted = 'stale'
            break
          }
        }

        if (useBatchReflect && !batch && this.isMutating(current)) {
          try {
            batch = await this.guard.captureBatchState({ mark: true, full: false, check })
            batch.targetRect = typeof this.guard.batchTargetRect === 'function'
              ? this.guard.batchTargetRect(steps)
              : null
          } catch {
            batch = null
          }
        }

        let before
        if (skipReview) {
          const pre = typeof this.guard.assertAllowed === 'function'
            ? await this.guard.assertAllowed(current, { check })
            : null
          // `ask` from appPolicies still asks even on the local fast path; other
          // local commands stay zero-prompt.
          if (pre?.ask) before = await this.guard.before(current, { check, light: true })
          else before = { frame: null, item: current.item || null, kind: null, app: pre?.fg || null }
        } else {
          before = await this.guard.before(current, { check, light: !verify })
        }
        check()
        const actedAt = performance.now()
        let result
        try {
          result = await this.perform(current, check, {
            targetHwnd: current.item?.target?.window || this.guard.observation?.window || null,
            observationId: strict ? (roundObs?.id || null) : null,
          })
        } catch (e) {
          // A DOM ref/element that disappeared during the step is a stale
          // observation: stop the batch cleanly so the live loop returns a fresh
          // screenshot + fresh Browser DOM list instead of crashing the session.
          if (e?.code === 'STALE_OBSERVATION' || /^StaleObservation/.test(String(e?.message || ''))) {
            const remaining = steps.length - i
            notes.push(`${e.message} Stopped before step ${i + 1}; ${remaining} action(s) were skipped. Use the fresh screenshot and its new Observation ID / Browser DOM list.`)
            aborted = 'stale'
            break
          }
          throw e
        }
        justTyped = current.action === 'type' || current.action === 'setValue'
        const mutatingActions = ['click', 'double_click', 'right_click', 'drag', 'press', 'open', 'scroll', 'type', 'setValue']
        const mutatedThisStep = this.isMutating(current)
        if (mutatingActions.includes(current.action)) mutated = true
        if (useBatchReflect && batch && mutatedThisStep) {
          batchRan = true
          executedMutating.push(current)
        }
        // UI may have changed: never reuse the cached control list after these.
        // Typing into a field does not change the control tree, so keep the UIA
        // cache across type (refreshItems still expires it after TREE_TTL).
        if (['click', 'double_click', 'right_click', 'press', 'open', 'scroll', 'setValue'].includes(current.action)) {
          this.guard.observation = null
        }
        // Screen text may change after any input (typed text, new page, ...).
        if (['click', 'double_click', 'right_click', 'press', 'open', 'scroll', 'type', 'setValue'].includes(current.action)) {
          this.guard.ocr = null
        }
        if (result) lines.push(result)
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
    } finally {
      this.guard.review = beforeReview
    }

    let reflection = null
    if (useBatchReflect && batch && batchRan && !aborted && !batchStopped && !outcomePause) {
      try {
        const afterState = await this.guard.captureBatchState({ mark: false, full: true, check })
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
    return {
      result: summary,
      notes,
      marks,
      ...(this.guard.lastZoom ? { zoom: this.guard.lastZoom } : {}),
      ...(aborted === 'stale' ? { stale: true } : {}),
      ...(reflection ? { reflection } : {}),
    }
  }

  // Zero-cost click assist: reuse the UIA list that controlsHint already
// captured at the end of the previous round to snap a raw x,y click to the
// control's exact centre. Never performs a UIA round-trip on the hot path: if
// no cached list exists (first round / after an earlier action in this batch)
// the click just uses the given coordinates.
  async aimPoint(step) {
    let p = { x: undefined, y: undefined }
    if (step.x != null && step.y != null) p = this.toPx(step)
    if (step.item || step.x == null || typeof this.guard.hit !== 'function') return p
    try {
      const obs = this.guard.observation
      const cacheOk = obs && Array.isArray(obs.items) && obs.items.length &&
        typeof this.guard.now === 'function' && Math.abs(this.guard.now() - obs.at) < 15000
      if (!cacheOk) return p
      const it = this.guard.hit(step.x, step.y)
      if (it && typeof it.x === 'number' && typeof it.y === 'number') return this.guard.toPx(it.x, it.y)
    } catch {}
    return p
  }

  async perform(step, check = () => this.check(), ctx = {}) {
    const { driver } = this
    const target = ctx.targetHwnd ?? step.item?.target?.window ?? this.guard.observation?.window ?? null
    switch (step.action) {
      case 'open': {
        // Apps take 1–3 s to show their window (豆包 ~1–2 s); wait for the new
        // foreground window before returning so the next screenshot is useful and
        // the post-action pixel check sees the change.
        let prev = null
        try { prev = await driver.foreground() } catch {}
        await driver.openProgram(step.text)
        if (typeof driver.waitForForegroundChange === 'function') {
          await driver.waitForForegroundChange(prev, 5000)
          await delay(250)
        } else {
          await delay(220)
        }
        const label = /^https?:\/\//i.test(step.text)
          ? step.text
          : /^[a-zA-Z]:[\\/]/.test(step.text)
            ? basename(step.text)
            : programs[step.text]?.[0] || appLabels[step.text] || cap(step.text)
        return 'Opened ' + label
      }
      case 'move': {
        const p = this.toPx(step)
        await this.withBorrow(target, () => driver.move(p.x, p.y))
        await this.guard.ownInput()
        return 'Moved the pointer'
      }
      case 'click': {
        const bref = step.browserRef || step.browser_ref || null
        if (bref && this.browser) {
          const att = await this.browserAttached()
          if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
          await this.browser.clickRef(bref, { button: 'left', count: 1, screenObsId: ctx.observationId || null })
          const name = String(step.browserName || step.text || bref).slice(0, 40)
          return step.number != null ? `Clicked ${step.number}` : `Browser DOM clicked "${name}"`
        }
        // Prefer UI Automation InvokePattern for buttons/links/tabs: it fires the
        // control directly (no cursor travel, no hit-test drift). Only for a
        // single left button click on a control with a live handle; anything
        // that fails falls back to a normal mouse click transparently.
        if (process.env.DSH_OPENSKY_INVOKE !== '0' && typeof driver.invoke === 'function') {
          let item = step.item || null
          if (!item && step.x != null) {
            const obs = this.guard.observation
            if (obs?.items?.length && this.guard.now() - obs.at < 15000) {
              item = typeof this.guard.hitInvokable === 'function'
                ? this.guard.hitInvokable(step.x, step.y)
                : this.guard.hit(step.x, step.y)
            }
          }
          if (item?.invoke && item.iid) {
            const ok = await driver.invoke(item.iid, {
              borrow: this.mode === 'borrow',
              targetHwnd: item.target?.window || target,
            })
            if (ok === true || ok === null) {
              await this.guard.ownInput()
              const name = String(item.name).slice(0, 40)
              if (ok === null) return `Invoked "${name}" (still processing — check the next screenshot)`
              return step.number != null ? `Clicked ${step.number} (invoked "${name}")` : `Invoked "${name}"`
            }
          }
        }
        const p = await this.aimPoint(step)
        await this.withBorrow(target, async () => {
          if (this.guard.slow && p.x != null) await driver.move(p.x, p.y)
          await driver.click({ ...p, button: 'left', count: 1 })
        })
        await this.guard.ownInput()
        return step.number != null ? 'Clicked ' + step.number : (step.text ? 'Clicked ' + step.text : 'Clicked')
      }
      case 'double_click': {
        const bref = step.browserRef || step.browser_ref || null
        if (bref && this.browser) {
          const att = await this.browserAttached()
          if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
          await this.browser.clickRef(bref, { button: 'left', count: 2, screenObsId: ctx.observationId || null })
          return `Browser DOM double-clicked "${String(step.browserName || step.text || bref).slice(0, 40)}"`
        }
        const p = await this.aimPoint(step)
        await this.withBorrow(target, () => driver.click({ ...p, button: 'left', count: 2 }))
        await this.guard.ownInput()
        return 'Double-clicked'
      }
      case 'right_click': {
        const bref = step.browserRef || step.browser_ref || null
        if (bref && this.browser) {
          const att = await this.browserAttached()
          if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
          await this.browser.clickRef(bref, { button: 'right', count: 1, screenObsId: ctx.observationId || null })
          return `Browser DOM right-clicked "${String(step.browserName || step.text || bref).slice(0, 40)}"`
        }
        const p = await this.aimPoint(step)
        await this.withBorrow(target, () => driver.click({ ...p, button: 'right', count: 1 }))
        await this.guard.ownInput()
        return 'Right-clicked'
      }
      case 'drag': {
        const from = this.toPx(step)
        const to = this.guard.toPx(step.w ?? 0, step.h ?? 0)
        await this.withBorrow(target, () => driver.drag(from, to))
        await this.guard.ownInput()
        return 'Dragged'
      }
      case 'scroll': {
        // Web pages: wheel the DOM page directly through CDP (no OS pointer).
        if (this.browser && this.browser.enabled !== false) {
          try {
            const att = await this.browserAttached()
            if (att) {
              await this.browser.scrollBy(step.dy)
              return 'Browser DOM scrolled ' + (step.dy < 0 ? 'up ' : 'down ') + Math.abs(step.dy)
            }
          } catch {}
        }
        // Scroll under the requested grid point (not wherever the pointer was
        // left). Otherwise the wheel can land on the sidebar / history list and
        // scroll past conversations instead of the current page.
        const at = step.x != null && step.y != null ? this.toPx(step) : undefined
        await this.withBorrow(target, () => driver.scroll(step.dy, at))
        await this.guard.ownInput()
        return 'Scrolled ' + (step.dy < 0 ? 'up ' : 'down ') + Math.abs(step.dy)
      }
      case 'press': {
        const repeat = step.repeat ?? 1
        const hold = step.hold ?? 0
        // Page-level shortcuts go straight to the browser DOM session. Browser
        // chrome keys (ctrl+l, ctrl+t, alt+left, f5, win+…) stay on the OS lane.
        if (this.browser && this.browser.enabled !== false && !(hold > 0) && typeof this.browser.supportsShortcut === 'function' && this.browser.supportsShortcut(step.text)) {
          try {
            const att = await this.browserAttached()
            if (att && await this.browser.pressShortcut(step.text, { repeat })) {
              return 'Pressed ' + step.text + (repeat > 1 ? ' ×' + repeat : '') + ' (browser page)'
            }
          } catch {}
        }
        await this.withBorrow(target, () => driver.press(step.text, { repeat, hold }))
        await this.guard.ownInput()
        return 'Pressed ' + step.text + (repeat > 1 ? ' ×' + repeat : '')
      }
      case 'type': {
        const bref = step.browserRef || step.browser_ref || null
        if (bref && this.browser) {
          const att = await this.browserAttached()
          if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
          await this.browser.typeRef(bref, step.text, { screenObsId: ctx.observationId || null })
          return `Typed ${step.text.length} characters into browser field`
        }
        if (this.browser && this.browser.enabled !== false) {
          let att = null
          try { att = await this.browserAttached() } catch {}
          if (att) {
            try {
              const typed = await this.browser.typeActive?.(step.text)
              if (typed) return `Typed ${step.text.length} characters (browser page)`
            } catch (e) {
              if (/^(?:Refused|StaleObservation|SensitiveFieldRefused)/.test(String(e?.message || ''))) throw e
            }
          }
        }
        let field = this.guard.focusBefore?.field
        if (!field && typeof driver.focus === 'function') {
          try { field = (await driver.focus())?.field } catch {}
        }
        if (field?.sensitive) {
          const err = Error('SensitiveFieldRefused: Refusing to type into a password or sensitive field. Ask the user to enter it.')
          err.code = 'SENSITIVE_FIELD_REFUSED'
          throw err
        }
        const text = step.text
        await this.withBorrow(target, async () => {
          for (let i = 0; i < text.length; i += 40) {
            check()
            await driver.type(text.slice(i, i + 40))
            await this.guard.ownInput()
            await this.guard.stays()
          }
        })
        return 'Typed ' + text.length + ' characters'
      }
      case 'setValue': {
        // Background ValuePattern edit: fills a UIA edit control without
        // focusing the window or sending keyboard input. Falls back with a
        // clear message when the control/app does not support it.
        const item = step.item || (step.id != null && typeof this.guard.resolveId === 'function'
          ? this.guard.resolveId(step.id)
          : null)
        if (!item) throw Error('setValue needs a numbered control id of an editable field from the latest screenshot.')
        const name = String(item.name || 'control').slice(0, 40)
        if (item.sensitive) {
          const err = Error(`SensitiveFieldRefused: Refusing to set the password or sensitive field "${name}". Ask the user to enter it.`)
          err.code = 'SENSITIVE_FIELD_REFUSED'
          throw err
        }
        if (!item.settable || !item.iid || typeof driver.setValue !== 'function') {
          throw Error(`Control "${name}" does not support background setValue. Click its id or coordinates and use type instead.`)
        }
        const ok = await driver.setValue(item.iid, step.text, {
          borrow: this.mode === 'borrow',
          targetHwnd: item.target?.window || target,
        })
        await this.guard.ownInput()
        if (ok === null) return `Set value of "${name}" requested (still processing — check the next screenshot)`
        if (!ok) throw Error(`Background setValue did not work for "${name}". Click it and use type instead.`)
        return `Set value of "${name}" (background ValuePattern)`
      }
      case 'copy_region': {
        const frame = await this.guard.freshFrame()
        const a = this.toPx(step)
        const b = this.guard.toPx((step.x ?? 0) + (step.w ?? 0), (step.y ?? 0) + (step.h ?? 0))
        const rect = {
          x: a.x - frame.left, y: a.y - frame.top,
          w: Math.max(1, b.x - a.x), h: Math.max(1, b.y - a.y),
        }
        await driver.clipboardImage(frame, rect)
        // Keep a crop file so the model (and the user) also gets the region as an image.
        try {
          const cropsDir = join(this.dataDir || this.guard.dataDir, 'crops')
          mkdirSync(cropsDir, { recursive: true })
          const cropPath = join(cropsDir, `crop-${Date.now()}.png`)
          if (typeof driver.crop === 'function') {
            await driver.crop(frame.png, rect, cropPath)
            this.guard.lastCrop = cropPath
          }
        } catch {}
        return 'Screenshot copied'
      }
      case 'record': {
        const dir = this.videosDir()
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
        const out = join(dir, `Opensky-${Date.now()}.gif`)
        const info = await driver.record({ seconds: step.seconds ?? 3, out })
        return 'Saved ' + basename(out) + (info?.info ? ` (${info.info})` : '')
      }
      case 'ocr': {
        // Web pages: DOM text is free and instant compared with Windows OCR.
        if (this.browser && this.browser.enabled !== false) {
          try {
            const fg = await this.driver.foreground()
            const att = await this.browserAttached(fg)
            if (att) {
              const obs = this.browser.current?.(fg)
              const text = String(obs?.page?.text || '')
              const pageText = text || (typeof this.browser.pageText === 'function' ? await this.browser.pageText(1800) : '')
              if (pageText) {
                return `Browser page text (DOM via CDP, no OCR needed; use browser_ref from the Browser DOM line or click by text): ${String(pageText).slice(0, 1800)}`
              }
            }
          } catch {}
        }
        if (process.env.DSH_OPENSKY_OCR === '0') return 'Screen OCR is disabled (DSH_OPENSKY_OCR=0).'
        if (typeof driver.ocr !== 'function' || typeof this.guard.refreshOcr !== 'function') {
          return 'Screen OCR is not available.'
        }
        const ocr = await this.guard.refreshOcr({ force: true })
        const lines = ocr?.lines || []
        if (!lines.length) return 'Screen OCR found no text.'
        const parts = []
        const seen = new Set()
        for (const ln of lines) {
          const nm = String(ln.name || '').replace(/\s+/g, ' ').trim()
          if (!nm || nm.length > 48) continue
          const key = `${nm.toLowerCase()}@${Math.round(ln.x / 25)},${Math.round(ln.y / 25)}`
          if (seen.has(key)) continue
          seen.add(key)
          parts.push(`${nm} (${ln.x},${ln.y})`)
          if (parts.length >= 28) break
        }
        return `OCR screen text (exact text + 0–1000 grid centre; click accepts the text or its x,y): ${parts.join('; ')}`
      }
      default:
        throw Error('Unsupported action')
    }
  }

  // ---- fast local path ----
  async runCommand(text, { language = 'auto', check = () => this.check() } = {}) {
    const input = String(text ?? '').trim()
    if (!input) return { matched: false, result: 'Empty command.' }
    if (/^(?:show numbers|显示编号|顯示編號)[。.!！]?$/i.test(input)) {
      const items = await this.guard.showNumbers()
      if (!items.length) return { matched: true, result: 'No named controls in the active window.' }
      // Opensky overlay: numbered badges at each control for 20 seconds.
      try {
        const b = this.guard.bounds
        const points = items.map((it) => ({
          x: Math.round(b.x + (it.x / 1000) * b.width),
          y: Math.round(b.y + (it.y / 1000) * b.height),
          n: it.number,
        }))
        this.overlay([{ action: 'numbers', points }], 20000)
      } catch {}
      const list = items
        .map((it) => `${it.number}. ${it.name} (${it.role}, ${it.x},${it.y})`)
        .join('\n')
      return { matched: true, result: `Numbered controls in the active window (say "click N"):\n${list}` }
    }
    const numbered = /^(?:click|点击|點擊)\s*(\d{1,2})[。.!！]?$/i.exec(input)
    if (numbered) {
      const step = this.guard.numberStep(Number(numbered[1]))
      validate([step])
      const out = await this.runSteps([step], { check })
      return { matched: true, ...out }
    }
    if (isWorkflow(input)) {
      const out = await workflow(input, {
        directory: this.guard.dataDir || this.dataDir,
        voice: false,
        guard: this.guard,
        signal: this.signal,
        check,
        runStep: async (step) => {
          const out = await this.runSteps([step], { check, skipReview: false })
          return out
        },
      })
      return { matched: true, result: String(out), notes: [], marks: [] }
    }
    const step = this.local.match(input, language)
    if (!step) return { matched: false }
    validate([step])
    const out = await this.runSteps([step], { skipReview: true, check })
    this.local.completed(step)
    return { matched: true, ...out }
  }
}