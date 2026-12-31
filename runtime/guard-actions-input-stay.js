// Guard input-continuity stay check: verify foreground and focused field between typing chunks.
import { SENSITIVE_FIELD_MESSAGE } from '../policy.js'

// Called between typing chunks; stops if the window or focused field changed.
export async function stays(prefetched = null) {
  if (!this.focusBefore) return
  const before = this.focusBefore
  const beforeText = before?.hwnd == null ? '' : String(before.hwnd).trim()
  if (!beforeText) {
    const err = Error('SensitiveFieldRefused: Could not verify the target window while typing. Stopped typing to protect sensitive input.')
    err.code = 'SENSITIVE_FIELD_REFUSED'
    throw err
  }
  const fg = prefetched?.fg ?? await this.driver.foreground()
  const fgText = fg?.hwnd == null ? '' : String(fg.hwnd).trim()
  if (!fgText) {
    const err = Error('SensitiveFieldRefused: Could not verify the target window while typing. Stopped typing to protect sensitive input.')
    err.code = 'SENSITIVE_FIELD_REFUSED'
    throw err
  }
  if (fgText !== beforeText) throw Error('Paused · The target changed. Ask again.')
  let probed = null
  if (prefetched && 'focus' in prefetched) probed = prefetched.focus
  else if (typeof this.driver.focus === 'function') {
    try { probed = await this.driver.focus() } catch {}
  } else return
  if (!probed) {
    const err = Error('SensitiveFieldRefused: Could not verify the focused field while typing. Stopped typing to protect sensitive input.')
    err.code = 'SENSITIVE_FIELD_REFUSED'
    throw err
  }
  const current = this.sanitizeFocus(probed)
  const currentText = current?.hwnd == null ? '' : String(current.hwnd).trim()
  if (!currentText) {
    const err = Error('SensitiveFieldRefused: Could not verify the target window while typing. Stopped typing to protect sensitive input.')
    err.code = 'SENSITIVE_FIELD_REFUSED'
    throw err
  }
  if (currentText !== beforeText) {
    throw Error('Paused · The target changed. Ask again.')
  }
  if (current.field?.sensitive || current.field?.isPassword) {
    const err = Error(SENSITIVE_FIELD_MESSAGE)
    err.code = 'SENSITIVE_FIELD_REFUSED'
    throw err
  }
  if (!this.sameFocusField(before.field, current.field)) {
    throw Error('Paused · The focused field changed while typing. Check the field and retry.')
  }
  this.focusBefore = current
}