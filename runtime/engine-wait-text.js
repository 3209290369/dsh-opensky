// DOM/UIA/OCR text matching for Engine.waitFor.
export function createWaitText(engine, { exp, wantedText, roleMatches, state }) {
  let ocrAt = -Infinity
  return {
    async poll() {
      const details = []
      let item = null
      let probe = null
      let browserChecked = false
      let browserUnknown = false
      let domMatched = false
      let textOk = true
      let ocrChecked = false
      let uiaChecked = false
      if (engine.browser && typeof engine.browser.hasText === 'function') {
        let attachedHere = false
        try {
          const fg = await engine.driver.foreground()
          const att = await engine.browserAttached(fg)
          if (att) {
            attachedHere = true
            // hasText already applies state: true = condition satisfied in DOM.
            domMatched = await engine.browser.hasText(wantedText, { state })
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
          if (typeof engine.guard.scanItems === 'function') {
            // Read-only probe: never replaces the bound observation / its tokens
            // while waitFor is polling.
            probe = await engine.guard.scanItems()
            uiaChecked = true
            item = engine.guard.findLabel(wantedText, probe, { allowOcr: false })
          } else if (typeof engine.guard.refreshItems === 'function') {
            await engine.guard.refreshItems({ force: true })
            uiaChecked = true
            item = engine.guard.findLabel(wantedText, undefined, { allowOcr: false })
          }
        } catch {}
        // For state=disappear, a label that is still on screen under another
        // role proves the text did not go away; fail closed instead of
        // reporting the disappearance just because the role filter missed.
        if (!roleMatches(item)) item = state === 'disappear' && item ? item : null
        if (!item && exp.ocr === true && typeof engine.guard.refreshOcr === 'function') {
          const nowMs = performance.now()
          if (nowMs - ocrAt >= 900) {
            ocrAt = nowMs
            try {
              const previousOcr = engine.guard.ocr
              const refreshed = await engine.guard.refreshOcr({ force: true })
              const freshOcr = refreshed || engine.guard.ocr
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
                item = engine.guard.findLabel(wantedText, { items: [], window: freshOcr.window, title: freshOcr.title })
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
      return { textOk, details }
    },
  }
}