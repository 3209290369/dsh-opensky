// Fresh Notepad startup helper: dismiss stale missing-file alerts and open a blank tab.
import { setTimeout as delay } from 'node:timers/promises'

const ALERT_TEXT = /(?:系统找不到指定的路径|找不到.*文件|The system cannot find the (?:path|file)|cannot find the (?:file|path))/i
const OK_BUTTON = /^(确定|OK)$/i
const BLANK_TITLE = /(?:^|[\s-])(无标题|Untitled)(?:\s|-|$)/i
const roleOf = (it) => String(it?.role || '').toLowerCase()
const isNotepad = (win) => /notepad/i.test(String(win?.exe || win?.process || ''))
const sameWindow = (a, b) => !!a?.hwnd && String(a.hwnd) === String(b?.hwnd) &&
  (a.pid == null || b?.pid == null || Number(a.pid) === Number(b.pid))

const missingAlertButton = (items) => {
  const text = (items || []).filter((it) => roleOf(it) === 'text').map((it) => String(it?.name || '')).join(' ')
  if (!ALERT_TEXT.test(text)) return null
  return (items || []).find((it) => roleOf(it) === 'button' && OK_BUTTON.test(String(it?.name || '').trim()) && it.invoke === true && it.iid) || null
}
const hasDialogButtons = (items) => (items || []).some((it) =>
  roleOf(it) === 'button' && /^(确定|OK|取消|Cancel|保存|Save|不保存|Don't save)$/i.test(String(it?.name || '').trim()))
const readUia = async (driver, hwnd, maxItems = 48) => {
  try { return await driver.uia({ hwnd, maxItems, maxNodes: 320 }) || [] } catch { return [] }
}

export async function prepareNotepadBlank(driver, focused, check) {
  if (!focused?.hwnd || !isNotepad(focused) || typeof driver?.uia !== 'function' ||
    typeof driver?.invoke !== 'function' || typeof driver?.press !== 'function' || typeof driver?.foreground !== 'function') {
    return { attempted: false }
  }
  let fg = focused
  let dismissed = 0
  let items = []
  let quiet = 0
  for (let i = 0; i < 10; i++) {
    check?.()
    try { fg = await driver.foreground() || fg } catch {}
    if (!sameWindow(fg, focused)) return { attempted: true, blank: false, dismissed, fg }
    if (BLANK_TITLE.test(String(fg.title || ''))) return { attempted: true, blank: true, dismissed, fg }
    items = await readUia(driver, fg.hwnd)
    const ok = missingAlertButton(items)
    if (ok) {
      quiet = 0
      const done = await driver.invoke(String(ok.iid), { targetHwnd: String(fg.hwnd) })
      if (done !== true) return { attempted: true, blank: false, dismissed, fg }
      dismissed++
      await delay(140)
      continue
    }
    if (hasDialogButtons(items)) return { attempted: true, blank: false, dismissed, fg }
    quiet++
    if (quiet >= 2) break
    await delay(quiet === 1 && i === 0 ? 200 : 100)
  }
  check?.()
  try { await driver.press('ctrl+n') } catch { return { attempted: true, blank: false, dismissed, fg } }
  for (let i = 0; i < 6; i++) {
    await delay(80)
    try { fg = await driver.foreground() || fg } catch {}
    if (!sameWindow(fg, focused)) return { attempted: true, blank: false, dismissed, fg }
    if (BLANK_TITLE.test(String(fg.title || ''))) return { attempted: true, blank: true, dismissed, fg }
  }
  return { attempted: true, blank: false, dismissed, fg }
}

export function notepadFreshMessage(prep) {
  const cleared = prep?.dismissed ? `Auto-dismissed ${prep.dismissed} stale path alert(s); restored old tabs may stay in the tab bar, untouched — keep the new blank tab active. ` : ''
  return `Opened Notepad with a fresh blank tab. ${cleared}If the task asks to save: do typing and Save As in ONE opensky_act call (6 steps): 1) {"action":"type","text":"<ALL lines>","effect":"none"} (send ALL lines in ONE type action); 2) {"action":"press","text":"ctrl+shift+s","effect":"none"}; 3) {"action":"waitFor","expect":{"title":"另存为"},"intervalMs":80,"timeoutMs":2500,"effect":"none"} (on an English system use "Save As"); 4) {"action":"press","text":"ctrl+a","effect":"none"}; 5) {"action":"type","text":"<full path>","effect":"none"}; 6) {"action":"press","text":"enter","effect":"none"}. The waitFor re-binds this same batch to the Save As dialog: do not split it into two rounds and do not add wait or get_state. If waitFor times out, continue from the fresh screenshot. If Windows asks to replace an existing file, click 是(Y)/Yes, then report done directly without any read tool, PowerShell, or extra get_state verification. If the task does not ask to save, just type your lines and continue with the task.`
}

export const notepadFallbackMessage = 'Opened Notepad. A startup path alert or restored tab may still be present: dismiss a path alert by invoking its 确定/OK button (or click its blue id), then press ctrl+n once for a blank tab and inspect the fresh frame before typing; never type into, undo, save or close a restored document.'