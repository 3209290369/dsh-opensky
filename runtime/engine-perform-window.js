// Native window enumeration (list_windows) and window control (window_control):
// activate / minimize / maximize / restore / move / close by title/app or HWND.
import { setTimeout as delay } from 'node:timers/promises'
import { appName } from './command-catalog.js'
import { approveWindowTarget } from './guard-window-approval.js'
import { isHostApp } from './policy-identity.js'
import {
  registerWindow, syncWindowRef, dropWindowSnap, removeWindowObject,
} from './window-objects.js'

const WINDOW_OPS = new Set(['activate', 'minimize', 'maximize', 'restore', 'move', 'close'])
const CURRENT_TARGET = /^(?:current|foreground|active|current window|foreground window|active window|window|当前|当前窗口|前台|前台窗口|这个窗口)$/i

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
const clip = (s, n = 60) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}

function windowNeedles(query) {
  const raw = String(query ?? '').trim().replace(/(?:\s+window|\s*窗口)$/i, '').trim()
  const alias = appName(raw)
  return [...new Set([raw, alias].map(norm).flatMap((v) => {
    const stem = v.replace(/\.exe$/, '')
    return [v, stem]
  }).filter(Boolean))]
}

export function rankWindowCandidates(windows, query) {
  const needles = windowNeedles(query)
  if (!needles.length || !Array.isArray(windows)) return []
  const scored = []
  for (let index = 0; index < windows.length; index++) {
    const w = windows[index]
    if (!w || typeof w !== 'object') continue
    const title = norm(w.title)
    const exe = norm(w.exe)
    const exeStem = exe.replace(/\.exe$/, '')
    const proc = norm(w.process)
    let score = 0
    if (needles.includes(title)) score += 100
    else if (needles.some((n) => title.includes(n))) score += 65
    if (needles.includes(exe) || needles.includes(exeStem)) score += 95
    else if (needles.some((n) => exe.includes(n) || (exeStem && n.includes(exeStem)))) score += 60
    if (needles.some((n) => proc.includes(n))) score += 40
    if (!score) continue
    if (!w.iconic) score += 5
    if (w.foreground) score += 3
    scored.push({ w, score, index })
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.map((entry) => entry.w)
}

function parseWindowRect(raw) {
  const nums = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' ? [raw.x, raw.y, raw.w ?? raw.width, raw.h ?? raw.height] : null)
  if (!nums || nums.length !== 4) return null
  const vals = nums.map(Number)
  if (!vals.every(Number.isFinite)) return null
  if (vals[2] < 1 || vals[2] > 10000 || vals[3] < 1 || vals[3] > 10000) return null
  if (Math.abs(vals[0]) > 30000 || Math.abs(vals[1]) > 30000) return null
  return vals.map((n) => Math.round(n))
}

async function windowByHwnd(driver, rawHwnd, purpose = 'window_control') {
  const hwnd = String(rawHwnd ?? '').trim()
  if (!/^\d+$/.test(hwnd) || hwnd === '0') {
    throw Error(`${purpose}: invalid hwnd "${clip(hwnd, 24)}"; use list_windows to get a valid hwnd`)
  }
  const info = await driver.window({ hwnd })
  if (!info || info.exists === false) {
    throw Error(`${purpose}: no window with hwnd ${hwnd} (it may have closed). Use list_windows for current windows.`)
  }
  return info
}

export async function resolveWindowTarget(driver, step) {
  const rawHwnd = step.hwnd != null ? String(step.hwnd).trim() : ''
  if (rawHwnd) return windowByHwnd(driver, rawHwnd)
  const query = String(step.text ?? '').trim()
  if (!query) {
    throw Error('window_control: provide the target window via "text" (title or app name, e.g. "记事本") or "hwnd"; use list_windows to see visible windows')
  }
  if (CURRENT_TARGET.test(query)) {
    const fg = await driver.foreground()
    const hwnd = String(fg?.hwnd ?? '').trim()
    if (!hwnd || hwnd === '0') throw Error('window_control: no foreground window is available to control')
    return windowByHwnd(driver, hwnd)
  }
  const data = await driver.windows({ limit: 80 })
  const all = Array.isArray(data?.windows) ? data.windows : []
  const picked = rankWindowCandidates(all, query)[0]
  if (!picked) {
    const sample = all.slice(0, 8).map((w) => `"${clip(w.title, 40)}" [${w.exe || w.process || '?'}] hwnd=${w.hwnd}`).join('; ')
    throw Error(`window_control: no visible window matches "${clip(query, 40)}".${sample ? ` Visible windows: ${sample}${all.length > 8 ? '; …' : ''}` : ' Use list_windows to inspect.'}`)
  }
  return picked
}

export const engineWindowHandlers = {
  async list_windows(step, check, _ctx, _target, driver) {
    check?.()
    const filter = String(step.text ?? '').trim()
    const data = await driver.windows({ limit: 80 })
    const all = Array.isArray(data?.windows) ? data.windows : []
    if (this.guard) for (const w of all) registerWindow(this.guard, w)
    let list = all
    if (filter) {
      const needles = windowNeedles(filter)
      list = all.filter((w) => needles.some((n) =>
        norm(w.title).includes(n) || norm(w.exe).includes(n) || norm(w.process).includes(n)))
    }
    if (!list.length) {
      if (!filter) return 'No visible top-level windows reported.'
      const sample = all.slice(0, 8).map((w) => `"${clip(w.title, 40)}"`).join(', ')
      return `No visible window matches "${clip(filter, 40)}".${sample ? ` Visible windows include: ${sample}${all.length > 8 ? ', …' : ''}.` : ''}`
    }
    const lines = list.map((w) => {
      const flags = [w.foreground ? 'foreground' : '', w.iconic ? 'minimized' : ''].filter(Boolean).join(', ')
      const rect = Array.isArray(w.rect) ? w.rect.join(',') : ''
      return `- "${clip(w.title, 80)}" [${w.exe || w.process || 'unknown'}] hwnd=${w.hwnd} pid=${w.pid} rect=${rect}${flags ? ` (${flags})` : ''}`
    })
    const count = Number(data?.count)
    const more = Number.isFinite(count) && count > list.length
      ? `\n(${count} visible; showing ${list.length}. Narrow with text or target an hwnd.)`
      : ''
    return `Visible windows${filter ? ` matching "${clip(filter, 40)}"` : ''} (${list.length}):\n${lines.join('\n')}${more}`
  },

  async window_control(step, check, _ctx, _target, driver) {
    check?.()
    const op = String(step.op || '').trim().toLowerCase()
    if (!WINDOW_OPS.has(op)) {
      throw Error(`window_control: "op" must be one of ${[...WINDOW_OPS].join(', ')}`)
    }
    let rect = null
    if (op === 'move') {
      rect = parseWindowRect(step.rect)
      if (!rect) {
        throw Error('window_control: move requires "rect": {"x":100,"y":100,"w":800,"h":600} (or [x,y,w,h]) in screen pixels, not the 0–1000 screenshot grid')
      }
    }
    const info = await resolveWindowTarget(driver, step)
    if (info.visible === false) {
      throw Error(`window_control: window "${clip(info.title, 60)}" (hwnd ${info.hwnd}) is hidden; only visible windows can be controlled`)
    }
    const refState = syncWindowRef(this.guard, info)
    if (refState.stale) {
      const err = Error(`WindowRefStale: window hwnd ${info.hwnd} now belongs to pid ${refState.newPid} (was pid ${refState.oldPid}); the handle was reused. Nothing was executed; call list_windows or take a fresh screenshot before targeting it.`)
      err.code = 'WINDOW_TARGET_STALE'
      throw err
    }
    // Policy is evaluated against the TARGET window, not the current foreground
    // (activating another app from DSH must work; closing the host stays blocked).
    let fg = null
    try { fg = await driver.foreground() } catch {}
    const targetApp = {
      ...info,
      ...(fg ? { secureDesktop: fg.secureDesktop, desktopName: fg.desktopName, defaultBrowser: fg.defaultBrowser } : {}),
    }
    if (typeof this.guard?.policyFor === 'function') {
      const decision = this.guard.policyFor(targetApp, { ...step, action: 'window_control_target' })
      if (decision && decision.allowed === false) {
        const err = Error(decision.message || `AppPolicyBlocked: window control of "${clip(targetApp.title || targetApp.exe || 'window', 60)}" is blocked.`)
        err.code = decision.code || 'APP_POLICY_BLOCKED'
        throw err
      }
      if (decision && decision.ask === true) {
        await approveWindowTarget(this.guard, step, targetApp, decision)
        check?.()
      }
    } else if (isHostApp(targetApp)) {
      throw Error('SensitiveWindowBlocked: refusing to control a DeepSeek Harness host window.')
    }
    check?.()
    if (this.guard) this.guard.approvedWindow = null
    const res = await driver.windowControl(info.hwnd, op, rect)
    const hwnd = String(info.hwnd)
    if (this.guard) {
      dropWindowSnap(this.guard, hwnd)
      if (op === 'close' && res?.ok) removeWindowObject(this.guard, hwnd)
      else if (!(op === 'close' && res?.exists === false)) {
        registerWindow(this.guard, { ...info, ...res, hwnd, title: res?.title ?? info.title, pid: info.pid ?? res?.pid })
      }
    }
    const title = clip(info.title || info.exe || 'window', 64)
    if (op === 'activate') {
      return res?.ok
        ? `Activated window "${title}" (hwnd ${hwnd}).`
        : `Could not bring "${title}" (hwnd ${hwnd}) to the foreground (${res?.reason || 'focus refused'}). It may be on another virtual desktop or blocked by Windows.`
    }
    if (op === 'minimize') {
      return res?.ok
        ? `Minimized window "${title}" (hwnd ${hwnd}).`
        : `Sent minimize to "${title}" (hwnd ${hwnd}) but it is still not minimized (${res?.reason || 'no change'}).`
    }
    if (op === 'maximize') {
      return res?.ok
        ? `Maximized window "${title}" (hwnd ${hwnd}).`
        : `Could not maximize "${title}" (hwnd ${hwnd}) (${res?.reason || 'no change'}).`
    }
    if (op === 'restore') {
      return res?.ok
        ? `Restored window "${title}" (hwnd ${hwnd}).`
        : `Could not restore "${title}" (hwnd ${hwnd}) (${res?.reason || 'no change'}).`
    }
    if (op === 'move') {
      const resulting = Array.isArray(res?.rect) ? res.rect.join(',') : '?'
      if (res?.ok) return `Moved window "${title}" (hwnd ${hwnd}) to ${rect.join(',')} (rect=${resulting}).`
      return `Tried to move "${title}" (hwnd ${hwnd}) to ${rect.join(',')}; resulting rect=${resulting} (${res?.reason || 'size constrained'}).`
    }
    if (op === 'close') {
      if (!res?.ok) return `Could not send close to "${title}" (hwnd ${hwnd}) (${res?.reason || 'failed'}).`
      // Windows can take a few hundred ms to tear a window down (Calculator
      // often outlives the first check): poll briefly instead of misreporting
      // a closing app as "still open".
      let after = null
      const deadline = Date.now() + 900
      do {
        await delay(after ? 120 : 180)
        try { after = await driver.window({ hwnd }) } catch { after = null }
        if (after && after.exists === false) return `Closed window "${title}" (hwnd ${hwnd}).`
      } while (Date.now() < deadline)
      return `Sent close to window "${title}" (hwnd ${hwnd}); it is still open — inspect for a save/confirm dialog or close it again after handling it.`
    }
    return `window_control: ${op} "${title}" (hwnd ${hwnd})`
  },
}