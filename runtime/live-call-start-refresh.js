// Post-action snapshot refresh: OCR cache policy, annotated snap, browser hints and fail-closed invalidation.
export async function refreshCallSnapshot(host, steps, guard, ocrBefore, settled, signal, { light = false, beforeDiff = false, beforeTarget = null, settle = null } = {}) {
  let ref = null, snapError = null, controls = '', browser = '', obsId = null, monInfo = null, hint = null, markDiff = null
  // Browser DOM observation needs only the foreground handle: start it before
  // the native snapshot so both round-trips overlap; bind refs to the snapshot
  // observation id once the snapshot succeeds.
  const canHint = !light && !signal?.aborted && host.browser && host.browser.enabled !== false &&
    typeof host.browser.observe === 'function' && typeof host.formatBrowserHint === 'function'
  if (canHint) hint = (async () => {
    const fg = await Promise.resolve(host.driver?.foreground?.()).catch(() => null)
    if (!fg) return null
    const page = await host.browser.observe(fg, { fresh: true, freshAttach: false, observationId: null }).catch(() => null)
    return page ? { text: host.formatBrowserHint(page, 1200), token: page.obsId || null, fg } : null
  })().catch(() => null)
  try {
    // Keep the OCR cache only when the last OCR step actually produced a fresh
    // guard.ocr and no post-action settle wait or screen change followed it.
    let lastOcrIndex = -1
    for (let k = steps.length - 1; k >= 0; k--) if (steps[k]?.action === 'ocr') { lastOcrIndex = k; break }
    const ocrSafeAfter = lastOcrIndex >= 0 && steps.slice(lastOcrIndex + 1).every((s) => ['label', 'box', 'line', 'get_state', 'list_windows', 'zoom', 'zoomTo'].includes(s.action))
    const ranOcr = ocrSafeAfter && !settled && !!(guard?.ocr && guard.ocr !== ocrBefore)
    const snapArgs = { keepOcr: ranOcr, signal, ...(light ? { light: true } : {}), ...(beforeDiff && !light ? { beforeDiff: true, beforeTarget } : {}) }
    const snap = settle?.run ? await settle.run(host, snapArgs) : await host.annotatedSnap(snapArgs)
    signal.throwIfAborted()
    ref = snap.ref; controls = snap.controls; obsId = snap.obsId || null; monInfo = snap.monitor || null; markDiff = snap.beforeDiff || null
    if (!light) {
      if (!hint) browser = await host.browserHint(obsId, snap.fg)
      else {
        const prep = await hint
        const same = prep && snap.fg && String(prep.fg?.hwnd ?? '') === String(snap.fg.hwnd ?? '') &&
          String(prep.fg?.title ?? '') === String(snap.fg.title ?? '')
        if (same && host.browser.bindScreenObservation?.(obsId || null, prep.token || null)) browser = prep.text || ''
        else {
          if (prep) host.browser?.invalidate?.()
          browser = await host.browserHint(obsId, snap.fg)
        }
      }
    }
  } catch (error) {
    snapError = error
    // Fail closed: no new frame means no valid observation, controls, browser refs or monitor state from the previous frame.
    host.invalidateSnapForFailure()
    controls = ''; obsId = null; monInfo = null; browser = ''; markDiff = null
  }
  return { ref, snapError, controls, browser, obsId, monInfo, ...(markDiff ? { markDiff } : {}) }
}