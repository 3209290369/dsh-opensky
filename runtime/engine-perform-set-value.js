// Background ValuePattern setValue handler.
import { isSensitiveControl } from '../policy.js'

export const engineSetValueHandlers = {
  async setValue(step, check, ctx, target, driver) {
    // Background ValuePattern edit: fills a UIA edit control without
    // focusing the window or sending keyboard input. Falls back with a
    // clear message when the control/app does not support it.
    const item = step.item || (step.id != null && typeof this.guard.resolveId === 'function'
      ? this.guard.resolveId(step.id)
      : null)
    if (!item) throw Error('setValue needs a numbered control id of an editable field from the latest screenshot.')
    const name = String(item.name || 'control').slice(0, 40)
    if (item.sensitive || item.isPassword || isSensitiveControl(item)) {
      const err = Error(`SensitiveFieldRefused: Refusing to set the password or sensitive field "${name}". Ask the user to enter it.`)
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
    if (!item.settable || !item.iid || typeof driver.setValue !== 'function') {
      throw Error(`Control "${name}" does not support background setValue. Click its id or coordinates and use type instead.`)
    }
    const value = step.text == null ? '' : String(step.text)
    const ok = await driver.setValue(item.iid, value, {
      borrow: this.mode === 'borrow',
      targetHwnd: item.target?.window || target,
    })
    await this.guard.ownInput()
    if (ok === null) return `Set value of "${name}" requested (still processing — check the next screenshot)`
    if (!ok) throw Error(`Background setValue did not work for "${name}". Click it and use type instead.`)
    this.guard.noteLastInput({
      kind: 'setValue', name: item.name || 'control', role: item.role || 'edit',
      x: item.x, y: item.y, window: item.target?.window || target,
      automationId: item.automationId || item.automation_id || '',
      sensitive: item.sensitive === true, isPassword: item.isPassword === true,
    })
    return `Set value of "${name}" (background ValuePattern)`
  },
}
