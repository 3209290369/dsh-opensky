// Hedge candidate runtime: per-candidate abort signals, opened stream registry and helpers.
export function createHedgeRuntime(options) {
  const source = options.signal
  const makeSignal = () => {
    const ac = new AbortController()
    let onAbort = null
    if (source) {
      if (source.aborted) ac.abort(source.reason)
      else {
        onAbort = () => ac.abort(source.reason)
        source.addEventListener('abort', onAbort, { once: true })
      }
    }
    return {
      ac,
      cleanup() {
        if (!onAbort) return
        try { source.removeEventListener('abort', onAbort) } catch {}
        onAbort = null
      },
    }
  }
  const opened = []
  let rejectSourceAbort = null
  const sourceAbort = new Promise((_, reject) => { rejectSourceAbort = reject })
  sourceAbort.catch(() => {})
  const onSourceAbort = () => {
    try { rejectSourceAbort?.(source?.reason ?? Error('aborted')) } catch {}
  }
  if (source) {
    if (source.aborted) onSourceAbort()
    else source.addEventListener('abort', onSourceAbort, { once: true })
  }
  const wait = (pending) => source ? Promise.race([pending, sourceAbort]) : pending
  const detachSourceAbort = () => {
    try { source?.removeEventListener?.('abort', onSourceAbort) } catch {}
  }
  const open = (cand, kind) => {
    const { ac, cleanup } = makeSignal()
    let it
    try {
      const o = { ...options, provider: cand.provider, model: cand.model, signal: ac.signal }
      if (cand.reasoningEffort !== undefined) o.reasoningEffort = cand.reasoningEffort
      it = cand.client.stream(o)[Symbol.asyncIterator]()
    } catch (e) {
      // The stream never opened, so this entry will not be in `opened` when
      // the generator's finally block runs. Detach the source abort listener
      // here or it leaks until the caller's signal aborts.
      try { ac.abort(e) } catch {}
      cleanup()
      throw e
    }
    const entry = { ac, cleanup, it, kind, name: `${cand.provider}/${cand.model}`, provider: cand.provider, model: cand.model, closed: false }
    opened.push(entry)
    return entry
  }
  const advance = (entry) => {
    const p = entry.it.next().then(
      (r) => ({ entry, value: r.done ? null : r.value, done: !!r.done, error: null }),
      (error) => ({ entry, value: null, done: true, error }),
    )
    // Avoid unhandled rejections if the other stream wins and this promise is abandoned.
    p.catch(() => {})
    return p
  }
  const close = (entry) => {
    if (!entry || entry.closed) return
    entry.closed = true
    try { entry.ac.abort() } catch {}
    try { entry.cleanup?.() } catch {}
    try { const r = entry.it.return?.(); r?.catch?.(() => {}) } catch {}
  }
  const throwIfAborted = () => {
    if (source?.aborted) throw source.reason ?? new Error('aborted')
  }

  return {
    open,
    advance,
    close,
    wait,
    throwIfAborted,
    finish() {
      detachSourceAbort()
      for (const e of opened) close(e)
    },
  }
}
