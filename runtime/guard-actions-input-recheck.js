// Guard input-continuity recheck: re-probe focus immediately before the first keystroke.
import { isSafePasswordKey } from '../policy.js'

export async function recheckBeforeInput(step, { before = this.focusBefore, borrowed = false, targetHwnd = null, allowMissingBefore = false } = {}) {
  const action = step?.action === 'press' ? 'pressing a key' : 'typing'
  if (typeof this.driver?.focus !== 'function') {
    this.focusDeferred = false; this.focusDeferredHwnd = null
    return before || null
  }
  let probed = null
  try { probed = await this.driver.focus() } catch {}
  if (!probed) {
    const err = Error(`SensitiveFieldRefused: Could not verify the focused field before ${action}. Nothing was sent; take a fresh screenshot and retry.`)
    err.code = 'SENSITIVE_FIELD_REFUSED'
    throw err
  }
  const current = this.sanitizeFocus(probed)
  this.assertSensitiveInput(step, current)
  const deferred = allowMissingBefore && !(before?.hwnd != null && String(before.hwnd).trim())
  const deferredHwnd = this.focusDeferredHwnd == null ? '' : String(this.focusDeferredHwnd).trim()
  const beforeText = deferred ? deferredHwnd : (before?.hwnd == null ? '' : String(before.hwnd).trim())
  const currentText = current?.hwnd == null ? '' : String(current.hwnd).trim()
  if (!currentText || !beforeText) {
    const err = Error(`SensitiveFieldRefused: Could not verify the target window before ${action}. Nothing was sent; take a fresh screenshot and retry.`)
    err.code = 'SENSITIVE_FIELD_REFUSED'
    throw err
  }
  const target = targetHwnd == null ? '' : String(targetHwnd).trim()
  const windowChanged = beforeText !== currentText
  if (borrowed && target && currentText !== target) throw Error('Paused · The target changed. Ask again.')
  if (windowChanged) {
    if (!borrowed || !target || currentText !== target) throw Error('Paused · The target changed. Ask again.')
  } else {
    const safeKey = step?.action === 'press' && isSafePasswordKey(step.text || '')
    if (!safeKey && !deferred && !this.sameFocusField(before.field, current.field)) {
      throw Error(`Paused · The focused field changed before ${action}. Check the field and retry.`)
    }
  }
  this.focusBefore = current
  this.focusDeferred = false; this.focusDeferredHwnd = null
  return current
}