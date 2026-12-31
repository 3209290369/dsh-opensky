// Wait briefly for a Save As dialog after a batch ends with Ctrl+Shift+S so
// the post-action snapshot captures the dialog instead of the pre-dialog frame.
import { setTimeout as delay } from 'node:timers/promises'

const SAVE_TITLE = /^(?:另存为|Save As|Save a Copy|另存副本)(?:\s|$)/i

export async function waitForSaveAsDialog(host, signal, maxMs = 1200) {
  const driver = host?.driver
  if (typeof driver?.foreground !== 'function') return false
  const deadline = performance.now() + maxMs
  for (;;) {
    signal?.throwIfAborted()
    let fg = null
    try { fg = await driver.foreground() } catch {}
    if (fg && (String(fg.process ?? '') === '#32770' || String(fg.className ?? '') === '#32770' || SAVE_TITLE.test(String(fg.title || '').trim()))) return true
    if (performance.now() >= deadline) return false
    await delay(60, undefined, { signal })
  }
}