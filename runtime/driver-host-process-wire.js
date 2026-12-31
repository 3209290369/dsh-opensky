// WindowsDriver host child-process wiring: spawn errors, stderr capture, JSON-lines dispatch and exit cleanup.
import { createInterface } from 'node:readline'
import { StringDecoder } from 'node:string_decoder'

export function wireHostProcess(driver, child) {
  // A spawn failure (powershell missing / permission denied) emits 'error' on
  // the ChildProcess. Without this listener Node would crash the whole DSH
  // process; treat it like a dead host so start() rejects and can be retried.
  child.on('error', (err) => {
    if (driver.child !== child) return
    driver.abortHost(`desktop helper error: ${err?.message || err}`)
  })
  // Never let an EPIPE/EPIPE-like stdin error surface as an uncaught exception;
  // treat it like a dead host so the next call cold-starts a new helper.
  child.stdin?.on('error', (err) => {
    if (driver.child !== child) return
    driver.abortHost(`desktop helper stdin error: ${err?.message || err}`)
  })
  const stderrDecoder = new StringDecoder('utf8')
  child.stderr.on('data', (chunk) => {
    const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk)
    driver.stderr = (driver.stderr + text).slice(-4000)
  })
  const rl = createInterface({ input: child.stdout })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return
    let message
    try {
      message = JSON.parse(trimmed)
    } catch {
      return
    }
    const waiter = driver.pending.get(message.id)
    if (!waiter) return
    driver.pending.delete(message.id)
    if (message.ok) waiter.resolve(message.result)
    else waiter.reject(Error(message.error || 'desktop helper failed'))
  })
  child.on('exit', (code) => {
    // A stale child that was already replaced (stop()/abortHost() followed by
    // a cold start) must never fail waiters that belong to the new helper.
    if (driver.child !== child) return
    driver.child = null
    const reason = `desktop helper exited (${code}) ${driver.stderr.trim().slice(-400)}`
    // A crash or external kill leaves the host unusable; ensureDriver() must
    // cold-start a new helper instead of reusing a dead handle.
    driver.cancelled = true
    driver.cancelReason = reason
    const waiters = [...driver.pending.values()]
    driver.pending.clear()
    for (const waiter of waiters) {
      try { waiter.reject(Error(reason)) } catch {}
    }
  })
}