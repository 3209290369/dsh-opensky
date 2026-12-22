// Own all sources of cancellation for one live run. The first reason wins.
// A late timer or RPC from this run must never cancel the next desktop owner.
export class LiveSession {
  #controller = new AbortController()
  #listeners = []
  #deadlineTimer
  #watchTimer
  #probing = false
  #closed = false
  #cancelPending

  constructor({ signal, externalStop, maxSeconds, cancelPending, detectInput }) {
    this.started = performance.now()
    this.deadline = this.started + maxSeconds * 1000
    this.#cancelPending = cancelPending
    this.#listen(signal, () => this.stop('cancelled'))
    this.#listen(externalStop, () => this.stop(externalStop.reason?.message || 'Paused · You took control'))
    if (this.signal.aborted) return
    this.#deadlineTimer = setTimeout(() => this.stop('timeout'), Math.ceil(maxSeconds * 1000))
    this.#deadlineTimer.unref?.()
    this.#watchTimer = setInterval(async () => {
      if (this.#closed || this.signal.aborted || this.#probing) return
      this.#probing = true
      try {
        if (await detectInput()) this.stop('Paused · You took control')
      } catch {
        // Activity sampling is best effort. HUD and external abort stay active.
      } finally { this.#probing = false }
    }, 120)
    this.#watchTimer.unref?.()
  }

  get signal() { return this.#controller.signal }
  get reason() { return this.signal.reason?.message }

  #listen(source, handler) {
    if (!source || this.signal.aborted) return
    if (source.aborted) return handler()
    source.addEventListener('abort', handler, { once: true })
    this.#listeners.push(() => source.removeEventListener('abort', handler))
  }

  stop(reason) {
    if (this.#closed || this.signal.aborted) return
    this.#controller.abort(new Error(reason))
    try { this.#cancelPending(reason) } catch {}
  }

  check() {
    if (performance.now() >= this.deadline) this.stop('timeout')
    this.signal.throwIfAborted()
  }

  // Some model adapters ignore their signal. Only race read-only model work,
  // never an in-flight desktop mutation or its cleanup.
  async readModel(read) {
    this.check()
    let rejectStop
    const stopped = new Promise((_, reject) => { rejectStop = reject })
    const abort = () => rejectStop(this.signal.reason)
    this.signal.addEventListener('abort', abort, { once: true })
    try {
      const value = await Promise.race([stopped, read(this.signal)])
      this.check()
      return value
    } finally {
      this.signal.removeEventListener('abort', abort)
    }
  }

  close() {
    this.#closed = true
    clearInterval(this.#watchTimer)
    clearTimeout(this.#deadlineTimer)
    for (const off of this.#listeners.splice(0)) off()
  }
}

export function mayRestoreDesktop(out, helperStop, signal) {
  if (helperStop || signal.aborted || !out) return false
  return ['done', 'max-rounds', 'error'].includes(out.reason) && !/took control/i.test(out.error || '')
}

// A queued cancellation must not abort the driver of the current owner.
// Once granted, the owner is responsible for aborting and cleaning up.
export function desktopQueue() {
  let tail = Promise.resolve()
  return function withDesktopLock(task, signal) {
    if (signal?.aborted) return Promise.resolve(false)
    let cancelled = false
    let notify
    const onAbort = () => { cancelled = true; notify(false) }
    const start = async () => {
      signal?.removeEventListener('abort', onAbort)
      if (cancelled || signal?.aborted) return false
      await task()
      return true
    }
    const result = tail.then(start)
    tail = result.catch(() => {})
    if (!signal) return result
    const aborted = new Promise(resolve => { notify = resolve })
    signal.addEventListener('abort', onAbort, { once: true })
    return Promise.race([result, aborted])
  }
}
