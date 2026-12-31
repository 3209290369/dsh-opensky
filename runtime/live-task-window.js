// Live task-window binding: once open succeeds, guard subsequent actions and
// screenshots against windows this task did not open. A foreign foreground
// pauses the run instead of touching existing windows.
import { setTimeout as delay } from 'node:timers/promises'
import { resolveWindowTarget } from './engine-perform-window.js'
import {
  resetWindowObjects, clearWindowObjects, dropAllWindowSnaps,
  removeWindowObject, registerWindow,
} from './window-objects.js'

const READ_ONLY = ['get_state', 'list_windows', 'wait', 'waitFor', 'zoom', 'zoomTo']
const clip = (s, n = 48) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t }
const snapGuard = (runner) => runner.engine?.guard || null
const dropSnaps = (runner) => dropAllWindowSnaps(snapGuard(runner))

export function resetTaskWindows(runner) {
  runner.taskWindows = new Map()
  runner.taskWindowsClosed = false
  resetWindowObjects(snapGuard(runner))
}

export function clearTaskWindows(runner) {
  runner.taskWindows = null
  runner.taskWindowsClosed = false
  clearWindowObjects(snapGuard(runner))
}

export function rememberOpenedTaskWindow(runner, win) {
  const hwnd = win?.hwnd != null ? String(win.hwnd).trim() : ''
  if (!hwnd || hwnd === '0') return
  if (!runner.taskWindows) runner.taskWindows = new Map()
  runner.taskWindowsClosed = false
  runner.taskWindows.set(hwnd, { hwnd, title: clip(win.title, 80), pid: win.pid ?? null })
  registerWindow(snapGuard(runner), win)
}

export function bindOpenedTaskWindow(runner, steps, engine = runner.engine) {
  if (!steps.some(s => s.action === 'open')) return null
  const opened = engine?.lastOpenedWindow
  if (engine) engine.lastOpenedWindow = null
  if (!opened) return null
  rememberOpenedTaskWindow(runner, opened)
  return opened
}

export function describeTaskWindows(map) {
  if (!map || !map.size) return 'none'
  return [...map.values()].map(w => `hwnd ${w.hwnd}${w.title ? ` "${w.title}"` : ''}`).join(', ')
}

function describeForeground(fg) {
  const hwnd = fg?.hwnd != null ? String(fg.hwnd) : 'unknown'
  const title = clip(fg?.title)
  return `hwnd ${hwnd}${title ? ` "${title}"` : ''}`
}

const FOREGROUND_PROBE_TRIES = 3
const FOREGROUND_PROBE_DELAY_MS = 30

const foregroundHwnd = (fg) => (fg?.hwnd != null ? String(fg.hwnd).trim() : '')

// A rejected or empty foreground probe says nothing about which window is in
// front, so it must never be reported as a foreign window taking over. Retry
// briefly and tell the caller the probe is unknown instead.
async function probeForeground(runner) {
  let error = null
  for (let i = 0; i < FOREGROUND_PROBE_TRIES; i++) {
    try {
      const fg = await runner.driver?.foreground?.()
      if (foregroundHwnd(fg)) return { fg, hwnd: foregroundHwnd(fg), error: null }
    } catch (e) { error = e }
    if (i + 1 < FOREGROUND_PROBE_TRIES) await delay(FOREGROUND_PROBE_DELAY_MS)
  }
  return { fg: null, hwnd: '', error }
}

async function pruneTaskWindows(runner) {
  const map = runner.taskWindows
  for (const hwnd of [...map.keys()]) {
    const entry = map.get(hwnd)
    try {
      const info = typeof runner.driver?.window === 'function' ? await runner.driver.window({ hwnd }) : null
      const reused = info?.pid != null && entry?.pid != null && Number(info.pid) !== Number(entry.pid)
      if (info && (info.exists === false || reused)) {
        map.delete(hwnd)
        removeWindowObject(snapGuard(runner), hwnd)
      }
    } catch {}
  }
  if (!map.size) {
    runner.taskWindowsClosed = true
    dropSnaps(runner)
    return false
  }
  return true
}

const TASK_DIALOG_CLASSES = new Set(['#32770'])
const isTaskDialog = (map, fg) => {
  const cls = String(fg?.process || fg?.className || '').trim()
  if (!TASK_DIALOG_CLASSES.has(cls) || fg?.pid == null) return false
  for (const entry of map?.values?.() || []) {
    if (entry?.pid != null && Number(entry.pid) === Number(fg.pid)) return true
  }
  return false
}

function taskWindowMatches(map, fg) {
  const hwnd = fg?.hwnd != null ? String(fg.hwnd).trim() : ''
  if (hwnd && map?.has(hwnd)) {
    const entry = map.get(hwnd)
    if (entry?.pid != null && fg?.pid != null && Number(entry.pid) !== Number(fg.pid)) {
      map.delete(hwnd)
      return false
    }
    return true
  }
  // Standard modal dialogs (Save As / Open) run in the task app's process with
  // class #32770; allow them without opening the door to other app windows.
  return isTaskDialog(map, fg)
}

function taskClosedError() {
  return 'Paused · TaskWindowsClosed: all windows opened by this task are closed. Do not operate other windows; report the result and stop.'
}

async function checkWindowControlTargets(runner, steps) {
  if (!runner.taskWindows?.size) return null
  for (const step of steps) {
    if (step.action !== 'window_control') continue
    let info = null
    try { info = await resolveWindowTarget(runner.driver, step) } catch { continue }
    const target = info?.hwnd != null ? String(info.hwnd).trim() : ''
    const entry = target ? runner.taskWindows.get(target) : null
    const reused = !!entry && entry.pid != null && info?.pid != null && Number(entry.pid) !== Number(info.pid)
    if (reused) {
      runner.taskWindows.delete(target)
      removeWindowObject(snapGuard(runner), target)
    }
    if (!target || !entry || reused) {
      dropSnaps(runner)
      const message = reused
        ? `Paused · TaskWindowChanged: window_control target hwnd ${target} now belongs to pid ${info.pid} (was pid ${entry.pid}); the task window handle was reused. Nothing was executed; open that app again in a new task.`
        : `Paused · TaskWindowChanged: window_control target ${target ? `hwnd ${target}` : 'unknown'}${info?.title ? ` "${clip(info.title)}"` : ''} is not a window opened by this task (${describeTaskWindows(runner.taskWindows)}). Nothing was executed; control only task windows or open that app in a new task.`
      return { ok: false, message }
    }
  }
  return null
}

export async function prepareTaskCall(runner, steps) {
  // An explicit open may start from the host window even while windows this
  // task opened earlier still exist or were all closed; it joins the task
  // window set instead of replacing it.
  if (steps.some(s => s.action === 'open')) return { ok: true }
  const allReadOnly = steps.every(s => READ_ONLY.includes(s.action))
  if (runner.taskWindowsClosed) return allReadOnly ? { ok: true, readonlyOnly: true } : { ok: false, message: taskClosedError() }
  if (!runner.taskWindows?.size) return { ok: true }
  const blockedTarget = await checkWindowControlTargets(runner, steps)
  if (blockedTarget) return blockedTarget
  const probed = await probeForeground(runner)
  if (!probed.hwnd) {
    const detail = probed.error ? ` (${clip(String(probed.error?.message || probed.error), 120)})` : ''
    return {
      ok: false,
      transient: true,
      message: `StaleObservation: the foreground window could not be verified${detail}. Nothing was executed; task windows are unchanged. Look at the fresh screenshot and retry.`,
    }
  }
  const { fg, hwnd } = probed
  if (taskWindowMatches(runner.taskWindows, fg)) return { ok: true, taskWindow: { hwnd } }
  dropSnaps(runner)
  const alive = await pruneTaskWindows(runner)
  if (!alive) return allReadOnly ? { ok: true, readonlyOnly: true } : { ok: false, message: taskClosedError() }
  const allTaskControls = steps.length > 0 && steps.every(s => s.action === 'window_control')
  if (allTaskControls) return { ok: true, taskWindow: null }
  return {
    ok: false,
    message: `Paused · TaskWindowChanged: foreground ${describeForeground(fg)} is not a window opened by this task (${describeTaskWindows(runner.taskWindows)}). Nothing was executed; switch back to a task window or stop and report.`,
  }
}

export async function gateTaskFrame(runner, fg) {
  if (runner.taskWindowsClosed) return { ok: true, closed: true }
  if (!runner.taskWindows?.size) return { ok: true }
  let current = fg
  if (!foregroundHwnd(current)) {
    current = (await probeForeground(runner)).fg
    if (!foregroundHwnd(current)) {
      // Same rule as prepareTaskCall: an unverifiable foreground is not proof
      // that another window took over, so keep the task windows and snaps.
      return {
        ok: false,
        message: `Paused · ForegroundUnverified: refused to capture because the foreground window could not be verified (${describeTaskWindows(runner.taskWindows)}). Task windows are unchanged; retry.`,
      }
    }
  }
  if (taskWindowMatches(runner.taskWindows, current)) return { ok: true }
  dropSnaps(runner)
  const alive = await pruneTaskWindows(runner)
  if (!alive) return { ok: true, closed: true }
  return {
    ok: false,
    message: `Paused · TaskWindowChanged: refused to capture ${describeForeground(current)} because it is not a window opened by this task (${describeTaskWindows(runner.taskWindows)}).`,
  }
}

