// Abort relay for direct model streams whose adapter may ignore signal.
/**
 * Relay an external model stream through an abort race. This keeps the relay's
 * own cleanup prompt even when an adapter ignores `signal` and its async
 * generator is suspended on an unresolved await. The underlying iterator's
 * return() is called without awaiting; a non-compliant generator cannot be
 * force-interrupted inside JavaScript, but it no longer holds this relay open.
 */
export async function* abortableRelay(stream, signal) {
  const iterator = stream?.[Symbol.asyncIterator]
    ? stream[Symbol.asyncIterator]()
    : stream?.[Symbol.iterator]?.()
  if (!iterator || typeof iterator.next !== 'function') throw Error('The model stream is not iterable.')
  let rejectAbort = null
  const abortPending = new Promise((_, reject) => { rejectAbort = reject })
  abortPending.catch(() => {})
  const onAbort = () => {
    try { rejectAbort?.(signal?.reason ?? Error('aborted')) } catch {}
  }
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  let completed = false
  try {
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? Error('aborted')
      const pending = Promise.resolve(iterator.next())
      pending.catch(() => {})
      const step = signal ? await Promise.race([pending, abortPending]) : await pending
      if (signal?.aborted) throw signal.reason ?? Error('aborted')
      if (step?.done) { completed = true; return }
      yield step?.value
    }
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort)
    if (!completed) {
      try {
        const result = iterator.return?.()
        if (result && typeof result.catch === 'function') result.catch(() => {})
      } catch {}
    }
  }
}
