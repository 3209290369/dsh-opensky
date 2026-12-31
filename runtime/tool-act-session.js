// Per-conversation opensky_act session cache: keeps observation, UIA diff and task-window state across calls.
import { createActStack } from './tool-act-stack.js'
import { resetTaskWindows } from './live-task-window.js'

export const ACT_SESSION_TTL_MS = 120000
export const ACT_IDLE_REBASE_MS = 4000
const seqOf = (host) => Number.isFinite(host?.desktopSeq) ? host.desktopSeq : 0

export function resetTakeoverState(guard) {
  if (!guard) return
  guard.lastOwnAt = null
  guard.lastTakeoverCheckAt = null
  guard.ownCursor = null
  guard.ownCursorAt = 0
}

export function createActSessions({ host, buildStack = createActStack, now = () => performance.now() }) {
  const sessions = new Map()
  function teardown(session) {
    clearTimeout(session.timer)
    session.timer = null
    try { session.browserLane?.close() } catch {}
  }
  function drop(owner, session) {
    if (!session) return
    if (owner != null && sessions.get(owner) === session) sessions.delete(owner)
    teardown(session)
  }
  function schedule(owner, session) {
    clearTimeout(session.timer)
    if (owner == null || sessions.get(owner) !== session) return
    session.timer = setTimeout(() => drop(owner, session), ACT_SESSION_TTL_MS)
    session.timer.unref?.()
  }
  function update(session, { config, exec, signal }) {
    session.engine.signal = signal
    session.engine.mode = config.mode
    session.engine.typeMode = config.typeMode
    session.guard.approve = host.makeApprover(exec)
    session.guard.review = config.review
    session.guard.settle = config.settle
  }
  function acquire({ owner, drv, bounds, config, exec, signal, attachments }) {
    const prev = owner != null ? sessions.get(owner) : null
    if (prev) clearTimeout(prev.timer)
    let session = prev
    const reusable = !!session && session.driver === drv && session.dataDir === config.dataDir &&
      session.seq === seqOf(host) && !drv?.cancelled
    if (session && !reusable) {
      if (owner != null) sessions.delete(owner)
      teardown(session)
      session = null
    }
    if (!session) {
      const stack = buildStack({ host, config, exec, signal, drv, bounds, attachments })
      session = { owner, driver: drv, dataDir: config.dataDir, seq: seqOf(host), ephemeral: owner == null, timer: null, lastDoneAt: 0, ...stack }
      resetTaskWindows(session.runner)
      if (owner != null) sessions.set(owner, session)
    } else {
      // A fresh user prompt after a pause shouldn't inherit the previous call's
      // lastOwnAt: the click/keypress that sent the prompt would look like a takeover.
      if (now() - session.lastDoneAt > ACT_IDLE_REBASE_MS) resetTakeoverState(session.guard)
      update(session, { config, exec, signal })
    }
    return session
  }
  function finish(session) {
    if (!session) return
    session.lastDoneAt = now()
    if (session.ephemeral) return teardown(session)
    session.seq = seqOf(host)
    if (session.owner != null) schedule(session.owner, session)
  }
  function disposeAll() {
    for (const session of sessions.values()) teardown(session)
    sessions.clear()
  }
  host.onDispose?.(disposeAll)
  return { acquire, finish, drop, disposeAll }
}