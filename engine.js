// Execution engine for dsh-opensky: runs validated step batches through the
// Opensky-style guard and Windows driver; also serves the local fast path.
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { local, LocalCommands, programs, validate } from './commands.js'
import { workflow, isWorkflow } from './workflows.js'
import { showOverlay } from './ui.js'
import { isSensitiveControl, isSafePasswordKey } from './policy.js'
import { NUMBERS_TTL } from './guard.js'
import { BROWSER_SCROLL_LIMIT } from './browser-cdp.js'

const SHOW_NUMBERS_RE = /^(?:show numbers|显示编号|顯示編號)[。.!！]?$/i
export const CLICK_NUMBER_RE = /^(?:click|点击|點擊)\s*(\d{1,2})[。.!！]?$/i

// Cheap, side-effect-free check used before cold-starting the desktop helper:
// anything not recognized here is guaranteed to return matched:false from
// Engine.runCommand without touching the driver, unless the plugin carries a
// LocalCommands from the previous scroll (follow-ups like "a little more" are
// recognized through prior.local.peek() in index.js).
export function isBuiltinCommand(text, { language = 'auto' } = {}) {
  const input = String(text ?? '').trim()
  if (!input) return false
  if (SHOW_NUMBERS_RE.test(input)) return true
  if (CLICK_NUMBER_RE.test(input)) return true
  if (isWorkflow(input)) return true
  return Boolean(local(String(text), language))
}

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
    this._lastTypeBrowser = false
    // Set once any step reaches perform(); callers use it to tell a pre-action
    // rejection (approval denied, stale/unknown target) apart from a failure
    // after input may already have reached the desktop.
    this.actionStarted = false
  }

  // Borrow mode: physical input briefly takes the target window and cursor,
  // then the helper restores the user's foreground window and cursor unless
  // the step opened a menu/dialog/new window. UIA InvokePattern/ValuePattern
  // paths stay background and do not call this.
  async withBorrow(targetHwnd, fn) {
    if (this.mode !== 'borrow' || typeof this.driver?.borrowBegin !== 'function') {
      return fn({ borrowed: false, targetHwnd })
    }
    let state = null
    try {
      state = await this.driver.borrowBegin(targetHwnd ?? null)
    } catch (e) {
      // Cancellation can reject borrow_begin after the helper already borrowed
      // the foreground/cursor. Restore it when the caller's signal is aborted;
      // ordinary activation failures (ok:false) never enter this catch.
      if (this.signal?.aborted) {
        try { await this.driver.borrowEnd?.() } catch {}
      }
      throw Error('Low-disruption mode could not borrow the foreground window: ' + String(e?.message || e))
    }
    if (state && state.ok === false) {
      throw Error(`Low-disruption mode could not activate the target window (foreground=${state.foreground ?? 'unknown'}). Nothing was clicked or typed; close the covering window or set DSH_OPENSKY_MODE=local.`)
    }
    try {
      return await fn({ borrowed: true, state, targetHwnd })
    } finally {
      try { await this.driver.borrowEnd?.() } catch {}
    }
  }

  videosDir() {
    return join(process.env.USERPROFILE || homedir(), 'Videos')
  }

  // Screen-pixel marks for the overlay, matching Opensky overlay.js coordinates.
  // The 0-1000 grid maps to the current observation surface (captured monitor
  // or foreground-window crop), falling back to driver bounds locally.
  markPx(step) {
    const b = this.guard.view ? this.guard.view() : this.guard.bounds
    const toPx = (v) => Math.round((v / 1000) * b.width) + b.x
    const toPy = (v) => Math.round((v / 1000) * b.height) + b.y
    if (step.action === 'label') return { action: 'label', x: toPx(step.x ?? 500), y: toPy(step.y ?? 400), text: step.text }
    return {
      action: step.action,
      x: toPx(step.x ?? 0), y: toPy(step.y ?? 0),
      w: Math.round(((step.w ?? 0) / 1000) * b.width),
      h: Math.round(((step.h ?? 0) / 1000) * b.height),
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
    return !!obs.screenObsId && obs.screenObsId === screenObsId
  }

  toPx(step) {
    const point = this.guard.pointerPx ?? this.guard.toPx
    return point.call(this.guard, step.x ?? 0, step.y ?? 0)
  }

  // Steps whose physical/keyboard effect depends on the foreground window.
  // A step can pin its target with step.window = {hwnd?, pid?, title?}; before
  // acting we verify that window still exists, is visible and is foreground.
  static windowActions() {
    return ['click', 'double_click', 'right_click', 'drag', 'move', 'scroll', 'press', 'type', 'setValue', 'copy_region']
  }

  windowTargetError(message) {
    const err = Error(message)
    err.code = 'WINDOW_TARGET_STALE'
    return err
  }

  async verifyWindowTarget(step, { check = () => this.check(), requireForeground = true } = {}) {
    const spec = step?.window
    if (!spec || typeof spec !== 'object') return null
    check()
    const label = [
      spec.hwnd ? `hwnd ${spec.hwnd}` : '',
      spec.pid ? `pid ${spec.pid}` : '',
      spec.title ? `title "${String(spec.title).slice(0, 60)}"` : '',
    ].filter(Boolean).join(', ') || '(unspecified)'
    let info = null
    if (typeof this.driver?.window === 'function') {
      try { info = await this.driver.window(spec) } catch (e) {
        throw this.windowTargetError(`WindowTargetLost: target window ${label} could not be queried (${e?.message || e}). Nothing was executed; take a fresh screenshot and retry.`)
      }
    } else {
      // Minimal/fake drivers: compare against the foreground window identity.
      let fg = null
      try { fg = await this.driver.foreground() } catch {}
      if (!fg || fg.hwnd == null) info = { exists: false, reason: 'not-found' }
      else {
        const okH = !spec.hwnd || String(fg.hwnd) === String(spec.hwnd)
        const okP = !spec.pid || Number(fg.pid) === Number(spec.pid)
        const okT = !spec.title || String(fg.title || '').toLowerCase().includes(String(spec.title).toLowerCase())
        info = okH && okP && okT
          ? { ...fg, exists: true, visible: true, foreground: true }
          : { ...fg, exists: false, reason: 'identity-mismatch' }
      }
    }
    if (!info || info.exists === false) {
      const reason = info?.reason ? ` (${info.reason})` : ''
      throw this.windowTargetError(`WindowTargetLost: target window ${label} no longer exists${reason}. Nothing was executed; take a fresh screenshot and check the window.`)
    }
    if (info.visible === false || info.iconic === true) {
      const why = info.iconic === true ? 'is minimized' : 'exists but is not visible (hidden)'
      throw this.windowTargetError(`WindowTargetLost: target window ${label}${info.title ? ` ("${String(info.title).slice(0, 60)}")` : ''} ${why}. Nothing was executed; restore the window and take a fresh screenshot.`)
    }
    if (requireForeground && info.foreground !== true) {
      throw this.windowTargetError(`WindowTargetChanged: target window ${label}${info.title ? ` ("${String(info.title).slice(0, 60)}")` : ''} is visible but no longer the foreground window. Nothing was executed; another window took focus — use the fresh screenshot and target the current foreground window.`)
    }
    return info
  }

  async assertWindowForeground(info, { check = () => this.check() } = {}) {
    if (!info?.hwnd) return info
    check()
    let fg = null
    try { fg = await this.driver.foreground() } catch {}
    if (!fg || String(fg.hwnd) !== String(info.hwnd)) {
      const now = fg ? `now ${fg.hwnd ?? 'none'}${fg.title ? ` "${String(fg.title).slice(0, 50)}"` : ''}` : 'foreground unavailable'
      throw this.windowTargetError(`WindowTargetChanged: target window hwnd ${info.hwnd}${info.title ? ` ("${String(info.title).slice(0, 60)}")` : ''} lost foreground right before the action (${now}). Nothing was executed.`)
    }
    return fg
  }

  // A click on a real "send message" button right after typing in the same batch
  // is almost always just "send the message"; Enter does the same thing faster
  // without pixel aiming. Broader labels such as 发布/分享/提交/搜索 or Reply can
  // live next to multiline editors where Enter inserts a newline (or does
  // nothing) instead of clicking the button, so those keep their pointer click.
  static isSendLike(label) {
    const cleaned = String(label ?? '')
      .replace(/[\s\u00a0]+/g, '')
      .replace(/[（(][^）)]*[)）]/g, '')
      .toLowerCase()
    return /^(发送|發送|发送消息|發送訊息|send|sendmessage|sendnow)$/.test(cleaned)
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
    // OCR lines only carry role "ocr-text" (no control type), so a role-filtered
    // expectation such as {text, role:"button", ocr:true} must still accept an
    // OCR hit instead of timing out on the role mismatch.
    const roleMatches = (it) => {
      if (!wantedRole || !it) return true
      const role = String(it.role || '').toLowerCase()
      if (role === wantedRole) return true
      return exp.ocr === true && (role === 'ocr-text' || it.source === 'ocr')
    }
    const desc = []
    if (wantedText) desc.push(`${wantedRole ? wantedRole + ' ' : ''}"${wantedText}" ${state}`)
    if (wantedTitle) desc.push(`title contains "${wantedTitle}"`)
    if (wantChange) desc.push('screen changes')
    if (wantStable) desc.push('screen becomes stable')
    const label = desc.join(' and ') || 'condition'

    const snapMonitor = () => {
      // Snap the same monitor as the active screenshot surface. The host
      // default with no monitor argument is the primary monitor, which would
      // watch the wrong screen on a secondary monitor.
      const mon = this.guard?.surfaceMeta?.monitor
      if (mon && typeof mon === 'object') {
        if (mon.mode === 'all' || Number(mon.index) === 0) return 'all'
        if (Number(mon.index) > 0) return String(Number(mon.index))
      }
      return 'auto'
    }
    const regionReady = wantChange && [step.x, step.y, step.w, step.h]
      .every((v) => v != null && v !== '' && Number.isFinite(Number(v)))
    const regionAbs = () => {
      if (!regionReady) return null
      try {
        const v = this.guard.view()
        const r = this.guard.regionPx({ ...step, action: 'box' })
        if (!r) return null
        const width = Math.round(Number(r.w))
        const height = Math.round(Number(r.h))
        if (!(width > 0 && height > 0)) return null
        return {
          x: Math.round(Number(v.x) + Number(r.x)),
          y: Math.round(Number(v.y) + Number(r.y)),
          width, height,
        }
      } catch {
        return null
      }
    }
    const matchesRegionCapture = (shot, req) => {
      const cap = shot?.capture
      if (!cap || typeof cap !== 'object' || !req) return false
      return Number(cap.x) === req.x && Number(cap.y) === req.y &&
        Number(cap.w) === req.width && Number(cap.h) === req.height
    }
    const jpegBytes = (jpeg) => Buffer.isBuffer(jpeg) ? jpeg : Buffer.from(jpeg)
    let mark = null
    let changeBase = null
    let changeBaseRect = null
    let changeRegionError = null
    if (wantChange) {
      check()
      if (typeof this.driver?.markScreen === 'function') {
        try {
          // Mark the same monitor/window view used by the 0-1000 grid.
          const v = this.guard.view()
          mark = await this.driver.markScreen({ rect: { x: v.x, y: v.y, width: v.width, height: v.height } })
        } catch {}
      }
      check()
      // Snapshot baseline for the fallback path when markScreen/diffMark is
      // missing or fails transiently. Captured before polling so a change that
      // happens on the first poll is still detected reliably. A region-scoped
      // wait must crop to that region; comparing a full-screen frame would let
      // unrelated pixels (clock, cursor, another window) satisfy the wait.
      if (typeof this.driver?.snap === 'function') {
        try {
          if (regionReady) {
            const rect = regionAbs()
            if (!rect) {
              changeRegionError = 'region diff unavailable'
            } else {
              const shot = await this.driver.snap({ maxEdge: 360, quality: 25, monitor: snapMonitor(), rect })
              if (shot?.jpeg?.length && matchesRegionCapture(shot, rect)) {
                changeBase = jpegBytes(shot.jpeg)
                changeBaseRect = rect
              } else {
                changeRegionError = 'region snapshot unavailable'
              }
            }
          } else {
            const shot = await this.driver.snap({ maxEdge: 360, quality: 25, monitor: snapMonitor() })
            if (shot?.jpeg?.length) changeBase = jpegBytes(shot.jpeg)
          }
        } catch {
          if (regionReady) changeRegionError = 'region snapshot unavailable'
        }
      } else if (regionReady) {
        changeRegionError = 'region snapshot unavailable'
      }
    }
    let stablePrev = null, stableMonitor = null
    let sampleLight = typeof this.driver?.settleSample === 'function'
    let ocrAt = -Infinity
    let lastDetail = ''

    const poll = async () => {
      check()
      const details = []
      let ok = true

      if (wantChange) {
        let changed = false
        let markUnavailable = !mark || typeof this.driver?.diffMark !== 'function'
        if (!markUnavailable) {
          try {
            const region = regionReady
              ? this.guard.regionPx({ ...step, action: 'box' }, mark)
              : undefined
            if (regionReady && (!region || !(Number(region.w) > 0) || !(Number(region.h) > 0))) {
              // A requested region that clamps away must never turn into a
              // whole-screen diff (which would let unrelated pixels satisfy it).
              markUnavailable = true
              details.push('region diff unavailable')
            } else {
              const d = await this.driver.diffMark(region)
              if (!d || (!d.mismatch && !Number.isFinite(d.changed))) throw Error('Missing baseline')
              changed = !!d.mismatch || d.changed >= 12
              details.push(changed ? 'screen changed' : 'no change yet')
            }
          } catch {
            markUnavailable = true
            details.push('diff unavailable')
          }
        } else {
          details.push('diff unavailable')
        }
        check()
        // Fallback when mark/diff is unavailable: compare a small poll snapshot
        // against the pre-wait baseline so one transient capture failure does
        // not doom the whole change wait. Region waits only trust a snapshot
        // whose returned capture rect matches the requested region.
        if (!changed && markUnavailable && typeof this.driver?.snap === 'function') {
          if (regionReady) {
            if (changeBase && changeBaseRect) {
              try {
                const shot = await this.driver.snap({ maxEdge: 360, quality: 25, monitor: snapMonitor(), rect: changeBaseRect })
                if (!shot?.jpeg?.length || !matchesRegionCapture(shot, changeBaseRect)) {
                  details.push('region snapshot unavailable')
                } else {
                  const buf = jpegBytes(shot.jpeg)
                  changed = buf.length !== changeBase.length || !buf.equals(changeBase)
                  details.push(changed ? 'screen changed' : 'no change yet')
                }
              } catch { details.push('region snapshot unavailable') }
            } else {
              details.push(changeRegionError || 'region diff unavailable')
            }
          } else if (changeBase) {
            try {
              const shot = await this.driver.snap({ maxEdge: 360, quality: 25, monitor: snapMonitor() })
              if (!shot?.jpeg?.length) throw Error('Empty change sample')
              const buf = jpegBytes(shot.jpeg)
              changed = buf.length !== changeBase.length || !buf.equals(changeBase)
              details.push(changed ? 'screen changed' : 'no change yet')
            } catch { details.push('snapshot unavailable') }
          }
        }
        if (!changed) ok = false
      }

      if (wantStable) {
        // Stability is a timing hint only. Always require two consecutive
        // successful samples from the same method and monitor.
        check()
        const monitor = snapMonitor()
        let sample = null
        if (sampleLight) {
          try {
            sample = await this.driver.settleSample(monitor)
            if (typeof sample !== 'string' || !sample.length) sample = null
          } catch {}
          if (sample === null) {
            sampleLight = false
            stablePrev = null
          }
        }
        check()
        if (!sampleLight && typeof this.driver?.snap === 'function') {
          try {
            const shot = await this.driver.snap({ maxEdge: 360, quality: 25, monitor })
            if (shot?.jpeg?.length) sample = jpegBytes(shot.jpeg)
          } catch {}
        }
        check()
        const same = sample !== null && stablePrev !== null && stableMonitor === monitor &&
          (sampleLight ? sample === stablePrev : sample.equals(stablePrev))
        stablePrev = sample
        stableMonitor = monitor
        details.push(sample === null ? 'snapshot unavailable' : same ? 'screen stable' : 'screen still changing')
        if (!same) ok = false
      }

      if (wantedTitle) {
        try {
          const fg = await this.driver.foreground()
          // Window titles are compared with collapsed whitespace because the
          // workflow recorder derives title expectations from normalized titles
          // (multiple spaces / line breaks in real window titles must not cause
          // a recorded title waitFor to time out).
          const normTitle = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase()
          const hit = normTitle(fg?.title).includes(normTitle(wantedTitle))
          if (!hit) ok = false
          details.push(hit ? 'title matched' : `title="${String(fg?.title || '').slice(0, 60)}"`)
        } catch { ok = false }
      }

      if (wantedText) {
        let item = null
        let probe = null
        let browserChecked = false
        let browserUnknown = false
        let domMatched = false
        let textOk = true
        let ocrChecked = false
        let uiaChecked = false
        if (this.browser && typeof this.browser.hasText === 'function') {
          let attachedHere = false
          try {
            const fg = await this.driver.foreground()
            const att = await this.browserAttached(fg)
            if (att) {
              attachedHere = true
              // hasText already applies state: true = condition satisfied in DOM.
              domMatched = await this.browser.hasText(wantedText, { state })
              browserChecked = true
              if (!domMatched) textOk = false
              details.push(domMatched
                ? (state === 'disappear' ? `DOM text "${wantedText}" disappeared` : `DOM text found "${wantedText}"`)
                : `DOM text "${wantedText}" ${state === 'disappear' ? 'still present' : 'not present'}`)
            }
          } catch {
            // The page was attached but its DOM could not be read. For
            // disappear this is unknown, not proof that the text vanished.
            if (attachedHere) browserUnknown = true
          }
        }
        // For state=appear only a DOM hit is decisive; a DOM miss may live in
        // browser chrome/toolbar, so try UIA/OCR. For state=disappear only a
        // DOM miss is decisive (still present -> fail); a DOM disappearance must
        // still be confirmed absent from UIA/OCR before declaring success.
        const needFallback = !browserChecked || (state === 'disappear' ? domMatched : !domMatched)
        if (needFallback) {
          try {
            if (typeof this.guard.scanItems === 'function') {
              // Read-only probe: never replaces the bound observation / its tokens
              // while waitFor is polling.
              probe = await this.guard.scanItems()
              uiaChecked = true
              item = this.guard.findLabel(wantedText, probe, { allowOcr: false })
            } else if (typeof this.guard.refreshItems === 'function') {
              await this.guard.refreshItems({ force: true })
              uiaChecked = true
              item = this.guard.findLabel(wantedText, undefined, { allowOcr: false })
            }
          } catch {}
          // For state=disappear, a label that is still on screen under another
          // role proves the text did not go away; fail closed instead of
          // reporting the disappearance just because the role filter missed.
          if (!roleMatches(item)) item = state === 'disappear' && item ? item : null
          if (!item && exp.ocr === true && typeof this.guard.refreshOcr === 'function') {
            const nowMs = performance.now()
            if (nowMs - ocrAt >= 900) {
              ocrAt = nowMs
              try {
                const previousOcr = this.guard.ocr
                const refreshed = await this.guard.refreshOcr({ force: true })
                const freshOcr = refreshed || this.guard.ocr
                // Only use OCR captured by this forced refresh. If the capture
                // failed and left the previous cache in place, its lines may
                // belong to another window and must not satisfy waitFor. A new
                // window is fine: refreshOcr captured the current foreground,
                // and comparing to the old bound observation would block the
                // OCR fallback whenever a just-opened dialog has a new hwnd.
                if (freshOcr && freshOcr !== previousOcr) {
                  ocrChecked = true
                  // Search the refreshed OCR lines only. Passing the UIA probe
                  // back here would just return the same wrong-role UIA control
                  // again and discard the OCR result.
                  item = this.guard.findLabel(wantedText, { items: [], window: freshOcr.window, title: freshOcr.title })
                }
              } catch {}
              if (!roleMatches(item)) item = state === 'disappear' && item ? item : null
            }
          }
          const present = !!item
          // For state=disappear, OCR is throttled to once per ~900 ms. A poll
          // that skipped OCR (or whose OCR refresh failed) only knows that UIA
          // did not find the label; it must not report the text as gone while
          // the previous OCR result still showed it.
          const ocrUnknown = state === 'disappear' && exp.ocr === true && !ocrChecked
          // A failed/throwing UIA scan proves nothing: for state=disappear it
          // must fail closed instead of treating "no item found" as "text gone".
          const uiaUnknown = state === 'disappear' && !uiaChecked
          // Same for a browser page whose DOM text read failed while attached.
          const domUnknown = state === 'disappear' && browserUnknown
          // A successful DOM read that still sees the text is direct evidence
          // it has NOT disappeared. Without this, a DOM-present poll skipped
          // the UIA/OCR fallback (`present` stayed false) and incorrectly
          // reported the disappear condition as satisfied.
          const domStillPresent = state === 'disappear' && browserChecked && !domMatched
          // For appear, a DOM match alone is already proof the text appeared.
          // A DOM miss may live in browser chrome/toolbar, so fall back to UIA/OCR.
          // For disappear, a DOM miss is decisive (still present -> fail); a DOM
          // disappearance must still be confirmed absent from UIA/OCR.
          const matched = state === 'disappear'
            ? (!present && !ocrUnknown && !uiaUnknown && !domUnknown && !domStillPresent)
            : (domMatched || present)
          textOk = matched
          if (!(state === 'appear' && domMatched)) details.push(present ? `found "${wantedText}"` : `"${wantedText}" not present`)
        }
        if (!textOk) ok = false
      }

      lastDetail = details.join('; ')
      return { ok, details: lastDetail }
    }

    for (;;) {
      const result = await poll()
      check()
      if (result.ok) {
        const ms = Math.round(performance.now() - started)
        return { ok: true, ms, message: `waitFor satisfied after ${ms}ms (${label})${lastDetail ? `: ${lastDetail}` : ''}` }
      }
      const left = deadline - performance.now()
      if (left <= 0) break
      // Wait in short slices so cancellation does not sit for up to intervalMs
      // (1 s) before the next poll's check() notice.
      const nextPollAt = Math.min(deadline, performance.now() + intervalMs)
      for (;;) {
        check()
        const remain = nextPollAt - performance.now()
        if (remain <= 0) break
        await delay(Math.min(50, remain))
      }
    }
    const ms = Math.round(performance.now() - started)
    return {
      ok: false,
      ms,
      message: `waitFor timed out after ${ms}ms (${label})${lastDetail ? `; last state: ${lastDetail}` : ''}`,
    }
  }

  isMutating(step) {
    return !!step && !['wait', 'waitFor', 'ocr', 'zoom', 'zoomTo', 'get_state', 'label', 'box', 'line', 'move', 'copy_region', 'record'].includes(step.action)
  }

  // A coordinate/token pointer action that relies on the screenshot from the
  // start of the batch. Used to stop blind combo clicks after a UI transition.
  isSpatialPointer(step) {
    if (!step) return false
    if (!['click', 'double_click', 'right_click', 'drag', 'scroll', 'move'].includes(step.action)) return false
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
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
    const zx = num(step.x), zy = num(step.y), zw = num(step.w), zh = num(step.h)
    const a = this.guard.toPx(zx, zy)
    const b = this.guard.toPx(zx + zw, zy + zh)
    // zoom takes absolute desktop physical pixels (works on every monitor).
    const rect = {
      x: Math.round(a.x),
      y: Math.round(a.y),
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
        ...(step.label ? { label: step.label } : {}),
      }
      const what = step.label ? `Zoomed control "${String(step.label).slice(0, 60)}" region` : 'Zoomed region'
      return `${what} x=${step.x} y=${step.y} w=${step.w} h=${step.h} (enlarged ${img.width || rect.w}x${img.height || rect.h} pixels; coordinates stay on the current screenshot's 0–1000 grid, not the zoom crop).`
    } catch (e) {
      return `Zoom failed: ${e?.message || e}`
    }
  }

  // Read-only zoomTo: resolve a control (by numbered id or name) in the bound
  // observation and magnify a padded region around its exact centre.
  async zoomToRegion(step, check = () => this.check(), obs = null) {
    check()
    let item = null
    if (step.id != null) {
      try {
        item = this.guard.resolveId(step.id, obs || undefined)
      } catch (e) {
        return `Zoom failed: ${e?.message || e}`
      }
    } else {
      const label = String(step.text || '').trim()
      if (!label) return 'Zoom failed: zoomTo needs a control name (text) or id.'
      item = this.guard.findLabel(label, obs || undefined)
      if (!item && !obs) {
        try {
          const scan = await this.guard.scanItems()
          item = this.guard.findLabel(label, scan)
        } catch {}
      }
      if (!item) return `Zoom failed: no control matching "${label.slice(0, 60)}" in the current observation.`
    }
    const iw = Number(item.w), ih = Number(item.h)
    const gw = Number.isFinite(iw) && iw > 0 ? iw : 60
    const gh = Number.isFinite(ih) && ih > 0 ? ih : 30
    const w = Math.round(Math.max(180, Math.min(800, gw + Math.max(90, gw * 0.9))))
    const h = Math.round(Math.max(120, Math.min(600, gh + Math.max(70, gh * 1.2))))
    const x = Math.round(Math.max(0, Math.min(1000 - w, (Number(item.x) || 0) - w / 2)))
    const y = Math.round(Math.max(0, Math.min(1000 - h, (Number(item.y) || 0) - h / 2)))
    return this.zoomRegion({ ...step, x, y, w, h, label: item.name || 'control' }, check)
  }

  async runSteps(steps, { skipReview = false, honorReview = false, verify = true, reflect = false, check = () => this.check(), observationId = null, requireObservation = false } = {}) {
    const beforeReview = this.guard.review
    if (skipReview) this.guard.review = 'never'
    try {
    const lines = []
    const notes = []
    const marks = []
    const overlayMarks = []
    const trace = []
    const strict = requireObservation === true || observationId != null
    const useBatchReflect = reflect === true && !verify && !skipReview
    let roundObs = null
    let aborted = null
    let mutated = false
    let interfaceChanged = false
    let batch = null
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
        if (current.action === 'click' && justTyped && current.text && Engine.isSendLike(current.text)) {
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
          if (Engine.isSendLike(label)) {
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
        if (current.window && Engine.windowActions().includes(current.action)) {
          try {
            windowTarget = await this.verifyWindowTarget(current, { check })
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
            before = await this.guard.before(current, { check, light: !verify, verify, allowTitleChange: mutated })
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
        let result
        try {
          result = await this.perform(current, check, {
            targetHwnd,
            explicitWindow: !!resolvedTarget,
            observationId: strict ? (roundObs?.id || null) : null,
            obsWindow: roundObs?.window || this.guard.observation?.window || null,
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
        // Browser/CDP typing (including browserRef/browserText/typeActive) must keep
        // a following Send click on the browser lane instead of turning it into
        // an OS Enter that would land on whatever has native focus. Only real
        // OS keyboard typing qualifies; background setValue never focuses the
        // edited field either.
        justTyped = current.action === 'type' && this._lastTypeBrowser !== true
        const mutatingActions = ['click', 'double_click', 'right_click', 'drag', 'press', 'open', 'scroll', 'type', 'setValue']
        const mutatedThisStep = this.isMutating(current)
        if (mutatingActions.includes(current.action)) mutated = true
        // Any mutating input action can change the layout: clicks/press can open
        // menus or dialogs, and typing/setValue can trigger search suggestions,
        // autocomplete popups or dynamic form changes. Follow-up pointer actions
        // must therefore use a fresh screenshot. (A send-like click right after
        // typing was already converted to Enter above and is not a pointer action.)
        if (['click', 'double_click', 'right_click', 'drag', 'press', 'open', 'scroll', 'type', 'setValue'].includes(current.action)) interfaceChanged = true
        if (useBatchReflect && batch && mutatedThisStep) {
          batchRan = true
          executedMutating.push(current)
        }
        // UI may have changed: never reuse the cached control list after these.
        // Typing into a field does not change the control tree, so keep the UIA
        // cache across type (refreshItems still expires it after TREE_TTL).
        if (['click', 'double_click', 'right_click', 'drag', 'press', 'open', 'scroll', 'setValue'].includes(current.action)) {
          this.guard.observation = null
        }
        // Screen text may change after any input (typed text, drag, new page, ...).
        if (['click', 'double_click', 'right_click', 'drag', 'press', 'open', 'scroll', 'type', 'setValue'].includes(current.action)) {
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
      trace,
      ...(this.guard.lastZoom ? { zoom: this.guard.lastZoom } : {}),
      ...(mutated ? { mutated: true } : {}),
      ...(stableAtEnd ? { stableAtEnd: true } : {}),
      ...(aborted ? { interrupted: aborted } : {}),
      ...(aborted === 'stale' ? { stale: true } : {}),
      ...(reflection ? { reflection } : {}),
    }
    } finally {
      this.guard.review = beforeReview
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
      if (it && typeof it.x === 'number' && typeof it.y === 'number') return this.toPx(it)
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
        if ((programs[step.text]?.[1] === 'notepad.exe' || step.text === 'calculator') && driver.openVerified) {
          const focused = await driver.openVerified(step.text, prev, check)
          if (focused?.existingEditor) return 'Existing Notepad window focused. New document unconfirmed; inspect the tab and verify it is blank before new input.'
          if (step.text === 'calculator') return 'Calculator focused. Check display before input.'
          if (step.text === 'resume notepad') return 'Notepad focused. Verify document before appending.'
          return 'Opened Notepad; verify the new frame and document before typing.'
        }
        await driver.openProgram(step.text)
        if (typeof driver.waitForForegroundChange === 'function') {
          await driver.waitForForegroundChange(prev, 5000, check)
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
              const candidate = typeof this.guard.hitInvokable === 'function'
                ? this.guard.hitInvokable(step.x, step.y)
                : this.guard.hit(step.x, step.y)
              // A coordinate click may only use UIA Invoke for a control whose
              // owning window is the observed foreground window. A control
              // from another window (e.g. an explicit multi-monitor scan)
              // must go through the real pointer lane, whose hit-test/policy
              // was already verified.
              const obsWindow = ctx?.obsWindow ?? target ?? null
              if (candidate && (candidate.target?.window == null || obsWindow == null || String(candidate.target.window) === String(obsWindow))) {
                item = candidate
              }
            }
          }
          if (item?.invoke && item.iid) {
            let ok = false
            try {
              ok = await driver.invoke(item.iid, {
                borrow: this.mode === 'borrow',
                targetHwnd: item.target?.window || target,
              })
            } catch (e) {
              // A stale handle / removed pattern definitely performed no action,
              // so fall back to the normal mouse click as documented. Do NOT
              // fall back after ambiguous failures (RPC timeout / driver closed):
              // UIA Invoke may already have fired and a second click could
              // duplicate a send/payment.
              // .NET's GetCurrentPattern throws "Element does not support the requested
              // pattern." when InvokePattern is absent, so treat that as a definite no-op too.
              const definiteNoop = /that control handle is stale|no InvokePattern|does not support (?:the )?requested pattern|does not support|unsupported pattern|no longer exists|not available|element.*gone/i
                .test(String(e?.message || ''))
              if (!definiteNoop) throw e
              ok = false
            }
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
        {
          let tap = step.item || null
          if (!tap && step.x != null && typeof this.guard.hit === 'function') {
            try {
              const obs = this.guard.observation
              if (obs && this.guard.now() - obs.at < 15000) tap = this.guard.hit(step.x, step.y)
            } catch {}
          }
          if (tap && (/^(?:edit|document|combobox|textbox)$/i.test(String(tap.role || '')) || tap.settable)) {
            this.guard.noteLastInput({
              kind: 'click', name: tap.name || step.text || 'input', role: tap.role || 'input',
              x: step.x, y: step.y, window: tap.target?.window || target,
              automationId: tap.automationId || tap.automation_id || '',
              sensitive: tap.sensitive === true, isPassword: tap.isPassword === true,
            })
          }
        }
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
        const nx = Number(step.x), ny = Number(step.y), nw = Number(step.w), nh = Number(step.h)
        if (![nx, ny, nw, nh].every(Number.isFinite)) throw Error('drag requires numeric x, y, w, h')
        const clamp = (v) => Math.max(0, Math.min(1000, v))
        const from = this.toPx({ x: clamp(nx), y: clamp(ny) })
        const to = this.toPx({ x: clamp(nw), y: clamp(nh) })
        await this.withBorrow(target, () => driver.drag(from, to))
        await this.guard.ownInput()
        return 'Dragged'
      }
      case 'scroll': {
        const rawDy = Number(step.dy)
        const dy = Number.isFinite(rawDy) ? Math.max(-20000, Math.min(20000, Math.trunc(rawDy))) : 0
        if (!dy) return 'Scrolled 0'
        // Web pages: wheel the DOM page directly through CDP (no OS pointer).
        // An explicit grid point (x/y) asks to scroll under that element/sidebar,
        // which CDP's viewport-center wheel cannot honour — use the native lane.
        if (this.browser && this.browser.enabled !== false && step.x == null && step.y == null) {
          try {
            const att = await this.browserAttached()
            if (att) {
              const scrolled = await this.browser.scrollBy(dy)
              // null means the offset could not be read before dispatching
              // anything: fall through to the native wheel lane instead of
              // claiming the requested distance. Post-dispatch failures throw
              // ambiguousInput above so the wheel event is never sent twice.
              if (Number.isFinite(scrolled)) {
                const actual = Math.max(-BROWSER_SCROLL_LIMIT, Math.min(BROWSER_SCROLL_LIMIT, Math.trunc(scrolled)))
                if (actual === 0) {
                  if (this.browser.scrollUnverified === true) {
                    return 'Browser scroll was dispatched, but native scroll offset did not change (0; page edge, non-scrollable page, or a custom wheel handler). Check the next screenshot before retrying; do not assume it had no effect.'
                  }
                  return 'Browser DOM scroll had no effect (0; page may be at its top/bottom edge or not scrollable)'
                }
                return 'Browser DOM scrolled ' + (actual < 0 ? 'up ' : 'down ') + Math.abs(actual)
              }
            }
          } catch (e) {
            // Never re-send the same scroll through the OS wheel after an
            // ambiguous CDP dispatch: the page may already have scrolled.
            if (e?.ambiguousInput) throw e
          }
        }
        // Anchor the wheel at the requested grid point, or at the centre of the
        // current target surface when none was given. This also applies in
        // local mode: without coordinates the OS wheel is delivered to whatever
        // window happens to be under the user's pointer.
        const at = step.x != null && step.y != null
          ? this.toPx(step)
          : this.toPx({ x: 500, y: 500 })
        await this.withBorrow(target, () => driver.scroll(dy, at))
        await this.guard.ownInput()
        return 'Scrolled ' + (dy < 0 ? 'up ' : 'down ') + Math.abs(dy)
      }
      case 'press': {
        const repeatNum = Number(step.repeat ?? 1)
        const repeat = Number.isFinite(repeatNum) ? Math.max(1, Math.min(20, Math.trunc(repeatNum))) : 1
        const holdNum = Number(step.hold ?? 0)
        const hold = Number.isFinite(holdNum) ? Math.max(0, holdNum) : 0
        // Page-level shortcuts go straight to the browser DOM session. Browser
        // chrome keys (ctrl+l, ctrl+t, alt+left, f5, win+…) stay on the OS lane.
        if (this.browser && this.browser.enabled !== false && !(hold > 0) && typeof this.browser.supportsShortcut === 'function' && this.browser.supportsShortcut(step.text)) {
          try {
            const att = await this.browserAttached()
            if (att && await this.browser.pressShortcut(step.text, { repeat })) {
              return 'Pressed ' + step.text + (repeat > 1 ? ' ×' + repeat : '') + ' (browser page)'
            }
          } catch (e) {
            // Never fall back to the OS keyboard after a sensitive-field refusal,
            // a failed DOM safety probe, or an ambiguous CDP dispatch (the key
            // may already have reached the page): the native lane would deliver
            // the same character/shortcut a second time.
            if (e?.code === 'SENSITIVE_FIELD_REFUSED' || e?.ambiguousInput ||
                /^(?:Refused|SensitiveFieldRefused|StaleObservation)/.test(String(e?.message || ''))) throw e
          }
        }
        // OS keyboard fallback: never press blind if the host has a focus
        // probe API and every attempt failed/returned null. A successful probe
        // with `field: null` (e.g. canvas/browser page) is still valid.
        const canProbePressFocus = typeof driver.focus === 'function'
        let pressFocus = this.guard.focusBefore || null
        if (canProbePressFocus && !pressFocus) {
          try {
            const probed = await driver.focus()
            if (probed) pressFocus = this.guard.sanitizeFocus?.(probed) || probed
          } catch {}
        }
        if (canProbePressFocus && !pressFocus) {
          const err = Error('SensitiveFieldRefused: Could not verify the focused field before pressing a key. Nothing was pressed; take a fresh screenshot and retry.')
          err.code = 'SENSITIVE_FIELD_REFUSED'
          throw err
        }
        if (pressFocus) {
          pressFocus = this.guard.sanitizeFocus?.(pressFocus) || pressFocus
          this.guard.assertSensitiveInput?.(step, pressFocus)
          const field = pressFocus?.field
          if ((field?.sensitive || field?.isPassword) && !isSafePasswordKey(step.text)) {
            const err = Error('SensitiveFieldRefused: Refusing to send this key into a password or sensitive field. Ask the user to press it or type it.')
            err.code = 'SENSITIVE_FIELD_REFUSED'
            throw err
          }
          this.guard.focusBefore = pressFocus
        }
        await this.withBorrow(target, async ({ borrowed = false } = {}) => {
          // Re-probe after markScreen/peekFrame and borrowBegin, immediately
          // before the first key leaves. guard.before()'s cached focus may be
          // stale if focus moved while the before-frame was captured.
          if (typeof this.guard.recheckBeforeInput === 'function') {
            await this.guard.recheckBeforeInput(step, { borrowed, targetHwnd: target })
          }
          await driver.press(step.text, { repeat, hold })
        })
        await this.guard.ownInput()
        return 'Pressed ' + step.text + (repeat > 1 ? ' ×' + repeat : '')
      }
      case 'type': {
        this._lastTypeBrowser = false
        const bref = step.browserRef || step.browser_ref || null
        const btext = (step.browser_text !== undefined ? step.browser_text : step.browserText) || null
        const text = step.text == null ? '' : String(step.text)
        if (!bref && btext) {
          // Workflow replay targets a recorded DOM field by its label instead
          // of a one-off ref: resolve it freshly in the current page and type
          // through CDP (select-all + insertText) like the original ref did.
          // Fail closed when the field/page is gone: falling back to whatever
          // has focus could type into the wrong field (or an OS password box).
          if (!this.browser || this.browser.enabled === false) {
            throw Error(`Browser field "${String(btext).slice(0, 60)}" is unavailable: the Browser CDP lane is disabled.`)
          }
          const fg = await driver.foreground()
          const att = await this.browserAttached(fg)
          if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
          if (typeof this.browser.ensureObserved === 'function') await this.browser.ensureObserved(fg)
          const hit = this.browser.findRefByText?.(btext, { role: step.browserRole || '', editableOnly: true })
          if (!hit?.ref) {
            throw Error(`Browser field "${String(btext).slice(0, 60)}" was not found in the current page.`)
          }
          await this.browser.typeRef(hit.ref, text)
          this._lastTraceItem = {
            name: String(hit.name || btext).slice(0, 96),
            role: String(hit.role || 'textbox').slice(0, 24),
            source: 'cdp',
            ...(hit.sensitive === true ? { sensitive: true } : {}),
            ...((hit.isPassword === true || String(hit.type || '').toLowerCase() === 'password') ? { isPassword: true } : {}),
          }
          this.guard.noteLastInput({ kind: 'type', name: hit.name || btext, role: hit.role || 'browser', window: target })
          this._lastTypeBrowser = true
          return `Typed ${text.length} characters into browser field "${hit.name || btext}"`
        }
        if (bref && this.browser) {
          const att = await this.browserAttached()
          if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
          await this.browser.typeRef(bref, text, { screenObsId: ctx.observationId || null })
          let refItem = null
          try { refItem = this.browser.resolveRef?.(bref, { screenObsId: ctx.observationId || null })?.item || null } catch {}
          const refName = refItem?.name || step.browserName || ''
          if (refName) {
            this._lastTraceItem = {
              name: String(refName).slice(0, 96),
              role: String(refItem?.role || step.browserRole || 'textbox').slice(0, 24),
              source: 'cdp',
              ...(refItem?.sensitive === true ? { sensitive: true } : {}),
              ...((refItem?.isPassword === true || String(refItem?.type || '').toLowerCase() === 'password') ? { isPassword: true } : {}),
            }
          }
          this.guard.noteLastInput({ kind: 'type', name: step.browserName || refName || 'browser field', role: 'browser', window: target })
          this._lastTypeBrowser = true
          return `Typed ${text.length} characters into browser field`
        }
        let usedBrowserLane = false
        if (this.browser && this.browser.enabled !== false) {
          let att = null
          try { att = await this.browserAttached() } catch {}
          if (att) {
            usedBrowserLane = true
            try {
              const typed = await this.browser.typeActive?.(text)
              if (typed) {
                let bf = null
                try { bf = await this.browser.activeFocus?.() } catch {}
                this.guard.noteLastInput({
                  kind: 'type',
                  name: bf?.label || 'browser active input',
                  role: bf?.role || bf?.tag || 'dom',
                  window: target,
                  automationId: bf?.id || bf?.automationId || '',
                  sensitive: bf?.sensitive === true,
                  isPassword: bf?.isPassword === true || String(bf?.type || bf?.inputType || '').toLowerCase() === 'password',
                })
                this._lastTypeBrowser = true
                return `Typed ${text.length} characters (browser page)`
              }
            } catch (e) {
              if (/^(?:Refused|StaleObservation|SensitiveFieldRefused)/.test(String(e?.message || '')) || e?.ambiguousInput) throw e
            }
          }
        }
        // Besides "typeActive returned false", never rely on guard.focusBefore
        // after a browser-lane attempt: browser-targeted input cleared it, and
        // an OS fallback must probe the current focus (and catch password fields)
        // instead of using a field cached from an earlier action.
        let field = usedBrowserLane ? null : this.guard.focusBefore?.field
        const canProbeFocus = typeof driver.focus === 'function'
        // A prior successful focus probe with no focused field is a valid
        // result; a missing driver.focus API is a legacy host. Only when the
        // probe API exists and every attempt failed must we fail closed.
        let focusProbeOk = !usedBrowserLane && this.guard.focusBefore != null
        if (!field && canProbeFocus && !focusProbeOk) {
          try {
            const probed = await driver.focus()
            if (probed) {
              focusProbeOk = true
              const sanitized = this.guard.sanitizeFocus?.(probed) || probed
              // Persist the recovered probe so guard.stays() can still stop
              // chunked typing if the foreground window changes mid-input.
              this.guard.focusBefore = sanitized
              field = sanitized.field
            }
          } catch {}
        }
        if (canProbeFocus && !field && !focusProbeOk) {
          const err = Error('SensitiveFieldRefused: Could not verify the focused field before typing. Nothing was typed; take a fresh screenshot and retry.')
          err.code = 'SENSITIVE_FIELD_REFUSED'
          throw err
        }
        const safeFocus = field ? this.guard.sanitizeFocus?.({ field })?.field || field : field
        if (safeFocus?.sensitive || safeFocus?.isPassword) {
          const err = Error('SensitiveFieldRefused: Refusing to type into a password or sensitive field. Ask the user to enter it.')
          err.code = 'SENSITIVE_FIELD_REFUSED'
          throw err
        }
        await this.withBorrow(target, async ({ borrowed = false } = {}) => {
          let firstChunk = true
          for (let i = 0; i < text.length;) {
            check()
            if (firstChunk) {
              firstChunk = false
              // guard.before() ran before markScreen/peekFrame and before the
              // borrow switch. Verify the focused field again right before
              // the first chunk so a late focus change to a password/OTP box
              // cannot receive even the first 40 characters.
              if (typeof this.guard.recheckBeforeInput === 'function') {
                await this.guard.recheckBeforeInput(step, { borrowed, targetHwnd: target })
              }
            }
            let end = Math.min(i + 40, text.length)
            // Never cut a UTF-16 surrogate pair (emoji / rare CJK) between two
            // driver.type calls: a lone half becomes a replacement character.
            if (end < text.length) {
              const code = text.charCodeAt(end - 1)
              if (code >= 0xd800 && code <= 0xdbff) end -= 1
            }
            if (end <= i) end = Math.min(i + 2, text.length)
            await driver.type(text.slice(i, end))
            i = end
            await this.guard.ownInput()
            await this.guard.stays()
          }
        })
        {
          // Re-probes inside withBorrow()/stays() replace guard.focusBefore with
          // the focus that actually received the input. Record that final focus,
          // not the pre-borrow snapshot; a final `field: null` must not fall back
          // to the old field's name/coordinates.
          const finalFocus = this.guard.focusBefore && typeof this.guard.focusBefore === 'object'
            ? this.guard.focusBefore
            : null
          const finalField = finalFocus ? finalFocus.field : field
          const finalSafeFocus = finalField
            ? (this.guard.sanitizeFocus?.({ field: finalField })?.field || finalField)
            : null
          let lx = step.x, ly = step.y
          const fr = finalField?.rect
          if (Array.isArray(fr) && fr.length >= 4 && fr[2] > 0 && fr[3] > 0) {
            const c = this.guard.toStep(fr[0] + fr[2] / 2, fr[1] + fr[3] / 2)
            if (!c.clamped) { lx = c.x; ly = c.y }
          }
          let liName = String(finalField?.name || step.item?.name || '').trim()
          const fgTitle = String(this.guard.observation?.title || '').trim()
          if (!liName || (String(finalField?.role || '') === 'document' && fgTitle && liName === fgTitle)) liName = 'focused input'
          this.guard.noteLastInput({
            kind: 'type', name: liName, role: finalField?.role || 'input',
            x: lx, y: ly, window: finalFocus?.hwnd || target,
            automationId: finalField?.automationId || finalField?.automation_id || '',
            sensitive: finalSafeFocus?.sensitive === true || finalField?.sensitive === true,
            isPassword: finalSafeFocus?.isPassword === true || finalField?.isPassword === true,
          })
        }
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
        if (item.sensitive || item.isPassword || isSensitiveControl(item)) {
          const err = Error(`SensitiveFieldRefused: Refusing to set the password or sensitive field "${name}". Ask the user to enter it.`)
          err.code = 'SENSITIVE_FIELD_REFUSED'
          throw err
        }
        if (!item.settable || !item.iid || typeof driver.setValue !== 'function') {
          throw Error(`Control "${name}" does not support background setValue. Click its id or coordinates and use type instead.`)
        }
        const value = step.text == null ? '' : String(step.text)
        const ok = await driver.setValue(item.iid, value, {
          borrow: this.mode === 'borrow',
          targetHwnd: item.target?.window || target,
        })
        await this.guard.ownInput()
        if (ok === null) return `Set value of "${name}" requested (still processing — check the next screenshot)`
        if (!ok) throw Error(`Background setValue did not work for "${name}". Click it and use type instead.`)
        this.guard.noteLastInput({
          kind: 'setValue', name: item.name || 'control', role: item.role || 'edit',
          x: item.x, y: item.y, window: item.target?.window || target,
          automationId: item.automationId || item.automation_id || '',
          sensitive: item.sensitive === true, isPassword: item.isPassword === true,
        })
        return `Set value of "${name}" (background ValuePattern)`
      }
      case 'copy_region': {
        const frame = await this.guard.freshFrame()
        const a = this.toPx(step)
        const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
        const b = this.guard.toPx(num(step.x) + num(step.w), num(step.y) + num(step.h))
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
        const rawRecSecs = step.seconds ?? 3
        const recSecsNum = typeof rawRecSecs === 'number' ? rawRecSecs : (typeof rawRecSecs === 'string' && rawRecSecs.trim() !== '' ? Number(rawRecSecs) : NaN)
        const recSecs = Number.isFinite(recSecsNum) ? Math.max(0.5, Math.min(60, recSecsNum)) : 3
        const info = await driver.record({ seconds: recSecs, out })
        return 'Saved ' + basename(out) + (info?.info ? ` (${info.info})` : '')
      }
      case 'ocr': {
        // Any explicit OCR action supersedes the old screen-text cache: even
        // early returns (browser DOM text, disabled, unavailable, failed OCR)
        // must not leave previous-frame lines looking freshly cached.
        try { this.guard.ocr = null } catch {}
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
    if (SHOW_NUMBERS_RE.test(input)) {
      const items = await this.guard.showNumbers()
      if (!items.length) return { matched: true, result: 'No named controls in the active window.' }
      // Opensky overlay: numbered badges at each control for 20 seconds.
      try {
        const b = this.guard.view ? this.guard.view() : this.guard.bounds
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
    const numbered = CLICK_NUMBER_RE.exec(input)
    if (numbered) {
      const step = this.guard.numberStep(Number(numbered[1]))
      // Number coordinates belong to the window that was active during
      // "show numbers". If the person switched windows (or the old window moved /
      // retitled) during the 20 s number TTL, fail closed instead of clicking
      // stale coordinates in whatever app is now in front.
      if (this.guard.observation && typeof this.guard.verifyObservation === 'function') {
        try {
          // Numbered controls live for NUMBERS_TTL (20 s), not the shorter
          // default observation TTL; the window/rect/DPI/title checks below
          // still apply in full.
          await this.guard.verifyObservation(this.guard.observation, { check, ttlMs: NUMBERS_TTL })
        } catch (e) {
          this.guard.numbers = null
          throw Error(`The screen changed. Say "show numbers" again. (${e?.message || 'window mismatch'})`)
        }
      }
      // numberStep() is built internally from the numbered observation and
      // carries the resolved item; model tool input still rejects `item`.
      validate([step], { allowInternalItem: true })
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
        runStep: async (step, opts = {}) => {
          // Rich replay bypasses live JSON validation; validate every stored
          // step (text/coord/chord bounds) before it reaches the engine. The
          // item is resolved internally by replay, not supplied by the model.
          validate([step], { allowInternalItem: true })
          const out = await this.runSteps([step], { check, skipReview: false, ...opts })
          return out
        },
      })
      return { matched: true, result: String(out), notes: [], marks: [] }
    }
    // Keep trailing whitespace in the payload of a literal type command.
    const step = this.local.match(String(text), language)
    if (!step) return { matched: false }
    validate([step])
    // Keep the local fast path, but honor an explicitly configured review mode
    // (matters/all/hand) whenever it requires approval for this step. The
    // default review='never' path stays unchanged and zero-prompt.
    const out = await this.runSteps([step], { skipReview: true, honorReview: true, check })
    this.local.completed(step)
    return { matched: true, ...out }
  }
}
