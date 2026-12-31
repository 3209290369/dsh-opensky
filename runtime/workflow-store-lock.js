// Cross-process lock for workflows.json read-modify-write cycles.
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'

// Cross-process lock for workflows.json read-modify-write cycles. Atomic
// rename in save() prevents partial files, but two DSH processes could still
// lose each other's updates without this lock.
const WORKFLOW_LOCK_WAIT_MS = 5000
const WORKFLOW_LOCK_STALE_MS = 30000
const workflowSleepCell = new Int32Array(new SharedArrayBuffer(4))
const sleepSync = (ms) => { try { Atomics.wait(workflowSleepCell, 0, 0, ms) } catch {} }

function reapStaleWorkflowLock(lock) {
  // Serialize stale-lock removal through a short-lived reaper lock and re-check
  // freshness after taking it. Without this, two processes that both stat the
  // old lock can each unlink it: the first creates a fresh lock and the second
  // then deletes that fresh lock by path, admitting a third writer concurrently.
  const reap = lock + '.reap'
  let fd
  try {
    fd = fs.openSync(reap, 'wx', 0o600)
    try { fs.writeSync(fd, String(process.pid)) } finally { fs.closeSync(fd) }
  } catch (e) {
    if (e?.code === 'EEXIST') {
      try {
        const st = fs.statSync(reap)
        if (Date.now() - st.mtimeMs > WORKFLOW_LOCK_STALE_MS) { try { fs.unlinkSync(reap) } catch {} }
      } catch {}
    }
    return false
  }
  try {
    const st = fs.statSync(lock)
    if (Date.now() - st.mtimeMs > WORKFLOW_LOCK_STALE_MS) {
      try { fs.unlinkSync(lock); return true } catch { return false }
    }
    return false
  } catch {
    return false
  } finally {
    try { fs.unlinkSync(reap) } catch {}
  }
}

function tryAcquireWorkflowLock(file) {
  const lock = file + '.lock'
  try {
    const fd = fs.openSync(lock, 'wx', 0o600)
    const token = `${process.pid} ${Date.now()} ${randomUUID()}`
    try { fs.writeSync(fd, token) } finally { fs.closeSync(fd) }
    return () => {
      try {
        // Only release the lock we created. If a stale-lock cleanup removed
        // ours and another process acquired a fresh one, deleting it here
        // would let a third writer in concurrently.
        if (fs.readFileSync(lock, 'utf8') !== token) return
      } catch { return }
      try { fs.unlinkSync(lock) } catch {}
    }
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e
  }
  try {
    const st = fs.statSync(lock)
    if (Date.now() - st.mtimeMs > WORKFLOW_LOCK_STALE_MS) reapStaleWorkflowLock(lock)
  } catch {
    // Lock disappeared or is inaccessible: let the caller re-check its deadline
    // and retry without busy-looping.
  }
  return null
}

// Synchronous variant kept for the exported draft/management compatibility API.
// Runtime paths use withWorkflowLock() so waiting never blocks the event loop.
export function acquireWorkflowLock(file) {
  const deadline = Date.now() + WORKFLOW_LOCK_WAIT_MS
  for (;;) {
    const release = tryAcquireWorkflowLock(file)
    if (release) return release
    if (Date.now() >= deadline) throw Error('workflows.json is being updated by another process; try again.')
    sleepSync(20)
  }
}

async function acquireWorkflowLockAsync(file) {
  const deadline = Date.now() + WORKFLOW_LOCK_WAIT_MS
  for (;;) {
    const release = tryAcquireWorkflowLock(file)
    if (release) return release
    if (Date.now() >= deadline) throw Error('workflows.json is being updated by another process; try again.')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

export function withWorkflowLockSync(file, fn) {
  const release = acquireWorkflowLock(file)
  try { return fn() } finally { release() }
}

export async function withWorkflowLock(file, fn) {
  const release = await acquireWorkflowLockAsync(file)
  try { return await fn() } finally { release() }
}
