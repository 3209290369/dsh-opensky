// BrowserCDP typing methods: atomic ref replacement and active-element insertion.
import { REF_RE } from './cdp-core.js'
import { DOM_SENSITIVE_HELPER, DOM_EDIT_HELPER, refInputExpression, sensitiveFieldError } from './cdp-dom-scripts.js'

export const cdpActionTypeMethods = {
  async typeRef(ref, text, { screenObsId = null } = {}) {
    if (!REF_RE.test(ref)) throw Error('StaleObservation: invalid browser ref')
    this.resolveRef(ref, { screenObsId })
    const value = text == null ? '' : String(text)
    let res
    try {
      // Focus, final sensitivity checks, replace/clear and insertion all run
      // inside one Runtime.evaluate task. A page timer or focus handler cannot
      // move focus to a password field between a check and a separate
      // Input.insertText / Backspace CDP command.
      res = await this.rawEvaluate(refInputExpression(ref, value))
    } catch (e) {
      // Focus/clear and insertion were one page task; if evaluate timed out or
      // the connection dropped, the text may already be in the page. Never let
      // a caller blindly retype through another lane.
      const err = e instanceof Error ? e : Error(String(e))
      err.ambiguousInput = true
      throw err
    }
    if (!res || res.missing) throw Error(`StaleObservation: browser ref "${ref}" no longer exists in the page (the UI changed).`)
    if (res.sensitive) throw sensitiveFieldError('password field is protected. Ask the user to type it.')
    if (res.readonly) throw Error(`Browser ref "${ref}" is read-only.`)
    if (res.editable === false) throw Error(`Browser ref "${ref}" is not an editable text field.`)
    if (res.active === false) throw Error(`Browser ref "${ref}" could not be focused (it may be hidden, covered or detached); nothing was typed.`)
    if (res.insertFailed) throw Error(`Browser ref "${ref}" could not be edited; nothing was typed.`)
    return true
  },

  // Type into the page's active editable element without moving the OS pointer.
  // Returns false when focus is not in an editable field (caller falls back to
  // the OS keyboard lane).
  async typeActive(text) {
    const value = text == null ? '' : String(text)
    let res
    try {
      res = await this.rawEvaluate(`(() => {
      ${DOM_SENSITIVE_HELPER}
      ${DOM_EDIT_HELPER}
      const el = deepActiveElement();
      if (!el) return { ok: false };
      if (domFieldSensitive(el)) return { sensitive: true };
      if (el.disabled || el.readOnly) return { ok: false };
      const tag = String(el.tagName || '').toLowerCase();
      const type = String(el.type || '').toLowerCase();
      const editable = !!(el.isContentEditable || tag === 'textarea' || (tag === 'input' && !['button','submit','reset','checkbox','radio','range','file','image','color','hidden'].includes(type)) || el.getAttribute('role') === 'textbox');
      if (!editable) return { ok: false };
      // Preserve the user's current caret/selection: the element is already
      // active, so typing must replace the selected range or insert at the
      // caret exactly like OS typing would. Do not jump to the end.
      try { el.focus({ preventScroll: true }); } catch (e) {}
      // focus() can run page handlers that move focus elsewhere (e.g. to a
      // password field). Re-check the actual active element after focusing.
      const active = deepActiveElement();
      if (active && active !== el && domFieldSensitive(active)) return { sensitive: true };
      if (!el.isConnected || active !== el) return { ok: false, focusMoved: true };
      if (domFieldSensitive(el)) return { sensitive: true };
      if (el.disabled || el.readOnly) return { ok: false };
      const wanted = ${JSON.stringify(value)};
      if (!wanted) return { ok: true, inserted: true };
      // Final focus/sensitivity checks and insertion run in the same page task,
      // so a page timer or focus handler cannot move focus to another field
      // between a check and a separate CDP Input.insertText command.
      const before = tag === 'input' || tag === 'textarea' ? String(el.value ?? '') : null;
      let inserted = false;
      try {
        if (typeof document.execCommand === 'function') {
          inserted = document.execCommand('insertText', false, wanted) === true;
        }
      } catch (e) { inserted = false; }
      if (!inserted && before !== null && String(el.value ?? '') !== before) inserted = true;
      if (!inserted) inserted = domInsertSelectionText(el, wanted);
      if (!inserted) return { ok: false, insertFailed: true };
      return { ok: true, inserted: true };
    })()`)
    } catch (e) {
      const err = e instanceof Error ? e : Error(String(e))
      // The check and edit are one evaluate. If it timed out or the connection
      // dropped, the text may already be in the page; never fall back to OS
      // typing and duplicate it.
      err.ambiguousInput = true
      throw err
    }
    if (res?.sensitive) throw sensitiveFieldError('password field is protected. Ask the user to type it.')
    if (res?.focusMoved) throw Error('Refused: focus moved to another element while focusing the browser input; nothing was typed.')
    if (res?.insertFailed) throw Error('Refused: the browser input could not be edited; nothing was typed.')
    return !!res?.ok
  },
}
