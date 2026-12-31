// Guard post-action comparisons: window/focus equality, verification scope and action signature.
import { sameRect, windowSignature } from './guard-helpers.js'

export const guardActionCompareMethods = {
  // Compare the reviewed foreground window with the window active after the
  // approval panel closes. Same HWND alone is insufficient because Windows can
  // reuse a handle after the reviewed window was closed; verify process,
  // class, title, executable, bounds and DPI too. Optional fields missing from
  // both legacy responses compare equal, while one-sided changes fail closed.
  sameApprovedWindow(a, b) {
    if (!a || !b) return false
    const text = (v) => (v == null ? '' : String(v))
    const hwnd = text(a.hwnd).trim()
    if (!hwnd || hwnd !== text(b.hwnd).trim()) return false
    for (const key of ['pid', 'process', 'className', 'title', 'exe', 'exePath']) {
      if (text(a[key]) !== text(b[key])) return false
    }
    if (text(a.dpi) !== text(b.dpi)) return false
    if (Array.isArray(a.rect) || Array.isArray(b.rect)) {
      if (!Array.isArray(a.rect) || !Array.isArray(b.rect) || !sameRect(a.rect, b.rect)) return false
    }
    return true
  },

  // Compare the focused control across UIA probes without relying on a short
  // label alone. Runtime/native ids are authoritative when both probes have one;
  // otherwise fall back to role + geometry (or role + name for legacy hosts).
  sameFocusField(a, b) {
    if (!a || !b) return !a && !b
    const idOf = (field) => {
      for (const key of ['id', 'nativeHwnd', 'automationId']) {
        const value = field[key]
        const text = value == null ? '' : String(value).trim()
        if (text && text !== '0') return `${key}:${text}`
      }
      return ''
    }
    const ai = idOf(a)
    const bi = idOf(b)
    if (ai && bi) return ai === bi
    const rectOf = (field) => {
      if (!Array.isArray(field.rect) || field.rect.length < 4) return ''
      const nums = field.rect.slice(0, 4).map(Number)
      return nums.every(Number.isFinite) ? nums.join(',') : ''
    }
    const ar = rectOf(a)
    const br = rectOf(b)
    if (ar && br) return String(a.role || '') === String(b.role || '') && ar === br
    return String(a.role || '') === String(b.role || '') && String(a.name || '') === String(b.name || '')
  },

  // Should this step visibly change the screen?
  // copy_region only copies pixels to the clipboard; it is not expected to
  // alter the screen (treating it as verifiable made classic "screenshot"
  // workflows finish with a false "No visible change" pause).
  shouldVerify(step) {
    return ['click', 'double_click', 'right_click', 'drag', 'scroll', 'press', 'type', 'setValue', 'open'].includes(step.action)
  },

  signature(step, hwnd) {
    return [
      step.action,
      step.id ?? '',
      step.text ? step.text.slice(0, 80) : '',
      step.dy ?? '',
      step.x != null ? Math.round(step.x / 10) : '',
      step.y != null ? Math.round(step.y / 10) : '',
      step.w != null ? Math.round(step.w / 10) : '',
      step.h != null ? Math.round(step.h / 10) : '',
      step.repeat ?? '',
      step.hold ?? '',
      (step.browserRef ?? step.browser_ref) != null ? `ref:${step.browserRef ?? step.browser_ref}` : '',
      step.browserText != null || step.browser_text != null ? `btext:${String(step.browserText ?? step.browser_text).slice(0, 80).toLowerCase()}` : '',
      step.window != null ? `win:${windowSignature(step.window)}` : '',
      hwnd || '',
    ].join('|')
  },
}
