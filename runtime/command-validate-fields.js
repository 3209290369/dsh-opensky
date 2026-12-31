// Generic step field validation: action, text, open/press, effect, id/token, browser refs, click target and window binding.
import { CURSOR_TARGET } from '../shortcuts.js'
import { effects, isOpenPath } from '../cost.js'
import { LAUNCH_SHORTCUT } from './launch-shortcuts.js'
import { appName, appNames } from './command-catalog.js'
import { normalizeShortcut, chordOnly, isArithmeticLiteral } from './command-keys.js'
import { actions } from './command-schema.js'
import { normalizeWindowTarget } from './command-window.js'; import { validateWindowStep } from './command-validate-window.js'; import { normalizeZoomTarget } from './zoom-target.js'

export function validateBaseFields(s, at, stepNumber, { allowInternalItem = false } = {}) {
  if (!s || !actions.includes(s.action)) throw Error(`Unsupported action at step ${stepNumber}: "${s?.action}"`)
  if (s.item !== undefined && !allowInternalItem)
    throw Error(`Invalid item at ${at}: internal control data is not accepted from tool input`)
  let { action: a, x, y, w, h } = s
  if (typeof s.text === 'number') s.text = String(s.text)
  if (s.text !== undefined) {
    if (typeof s.text !== 'string') throw Error(`Invalid text at ${at}: "text" must be a string`)
    if (s.text.length > 5000) throw Error(`Invalid text at ${at}: "text" is too long`)
  }
  // `type` with browser_text targets a DOM field; empty text means "clear
  // the field" (the CDP typeRef path selects all and presses Backspace).
  const browserFieldType = a === 'type' && (
    typeof s.browser_text === 'string' || typeof s.browserText === 'string' ||
    typeof s.browser_ref === 'string' || typeof s.browserRef === 'string'
  )
  if (a === 'press' && (typeof s.text !== 'string' || !s.text.trim()))
    throw Error(`Invalid text at ${at}: press needs "text" set to a shortcut key or chord, e.g. "enter", "ctrl+a", "ctrl+l" or "alt+f4"`)
  if (['open', 'type', 'label'].includes(a)
    && (typeof s.text !== 'string' || (!browserFieldType && !s.text.trim())))
    throw Error(`Invalid text at ${at}: this action needs a non-empty "text" string`)
  if (a === 'setValue' && typeof s.text !== 'string')
    throw Error(`Invalid text at ${at}: setValue needs a "text" string (empty clears the field)`)
  if (a === 'open') {
    const raw = s.text.trim()
    if (/^https?:\/\//i.test(raw)) {
      // The URL is opened through `cmd /c start "" "<url>"`; quotes or
      // control characters could break out of the quoting.
      if (/[\u0000-\u001f\u007f"]/.test(raw)) throw Error('Invalid URL: quotes and control characters are not allowed')
      s.text = raw
    }
    else if (isOpenPath(raw)) {
      // Non-executable paths are opened through `cmd /c start "" "<path>"`;
      // quotes or control characters could break out of the quoting.
      if (/[\u0000-\u001f\u007f"]/.test(raw)) throw Error('Invalid path: quotes and control characters are not allowed')
      s.text = raw
    }
    else if (s[LAUNCH_SHORTCUT] && /^shell:AppsFolder\\[A-Za-z0-9_.!\-]+$/.test(raw)) {
      // Trusted AUMID from the launcher-shortcut index (never model JSON).
      s.text = raw
    }
    else {
      const name = appName(raw)
      if (!appNames.includes(name))
        throw Error(`Unsupported app: "${raw}". Use one of: ${appNames.join(', ')} — or an http(s) URL.`)
      s.text = name
    }
  }
  if (a === 'press') {
    const raw = s.text.trim(), norm = normalizeShortcut(raw)
    if (chordOnly.test(norm)) s.text = norm; else if (isArithmeticLiteral(raw)) { s.action = a = 'type'; s.text = raw.replace(/\s+/g, ''); delete s.repeat; delete s.hold }
    else throw Error('Unsupported shortcut: "' + norm + '" — press takes ONE key/chord such as "enter", "ctrl+a" or "alt+f4"; use "type" for text or expressions like "238*47+156"')
  }
  if (s.effect !== undefined && !effects.includes(s.effect)) throw Error('Unsupported effect')
  if (a === 'scroll' && (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000)) throw Error('Invalid scroll amount')
  if (a === 'record' && (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 15)) throw Error('Record 1–15 seconds')
  if (a === 'list_windows' || a === 'window_control') validateWindowStep(s, at, a); if (a === 'zoom') normalizeZoomTarget(s, at)
  if (a === 'wait' && s.seconds !== undefined && (!Number.isFinite(s.seconds) || s.seconds < 0 || s.seconds > 15))
    throw Error('Wait 0–15 seconds')
  if (s.id !== undefined) {
    if (!['click', 'double_click', 'right_click', 'setValue', 'zoomTo'].includes(a))
      throw Error(`Invalid id at ${at}: "id" is only valid for click, double_click, right_click, setValue or zoomTo`)
    if (!Number.isInteger(s.id) || s.id < 1 || s.id > 60)
      throw Error(`Invalid control id at ${at}: expected an integer 1–60`)
  }
  if (a === 'setValue' && s.id === undefined && !(allowInternalItem && s.item && typeof s.item === 'object'))
    throw Error(`Invalid id at ${at}: setValue needs the numbered "id" of an editable field`)
  if (s.token !== undefined) {
    if (a !== 'click') throw Error(`Invalid token at ${at}: "token" is only valid for click`)
    if (typeof s.token !== 'string' || !s.token.trim() || s.token.trim().length > 80)
      throw Error(`Invalid element token at ${at}: expected a non-empty token from the latest Named controls list`)
    s.token = s.token.trim()
  }
  const rawBref = s.browser_ref !== undefined ? s.browser_ref : s.browserRef
  if (rawBref !== undefined) {
    if (!['click', 'double_click', 'right_click', 'type'].includes(a))
      throw Error(`Invalid browser_ref at ${at}: "browser_ref" is only valid for click, double_click, right_click or type`)
    if (typeof rawBref !== 'string' || !/^b[A-Za-z0-9_]{1,39}$/.test(rawBref.trim()))
      throw Error(`Invalid browser_ref at ${at}: expected a ref like b1_3 from the latest Browser DOM list`)
    if (s.id !== undefined || s.token !== undefined)
      throw Error(`Invalid browser_ref at ${at}: use either "browser_ref" or "id"/"token", not both`)
    if (s.browser_text !== undefined || s.browserText !== undefined)
      throw Error(`Invalid browser_ref at ${at}: use either "browser_ref" or "browser_text", not both`)
    s.browser_ref = rawBref.trim()
    if (s.browserRef !== undefined) s.browserRef = s.browser_ref
  }
  if (s.browser_text !== undefined || s.browserText !== undefined) {
    const bt = s.browser_text !== undefined ? s.browser_text : s.browserText
    if (a !== 'type')
      throw Error(`Invalid browser_text at ${at}: "browser_text" is only valid for type`)
    if (typeof bt !== 'string' || !bt.trim() || bt.trim().length > 120)
      throw Error(`Invalid browser_text at ${at}: expected a non-empty field label from the latest Browser DOM list`)
  }
  if (['click', 'double_click', 'right_click'].includes(a) && s[CURSOR_TARGET] !== true) {
    const hasPoint = x != null || y != null
    const hasText = typeof s.text === 'string' && s.text.trim().length > 0
    const hasId = s.id !== undefined
    const hasToken = s.token !== undefined
    const hasRef = s.browser_ref !== undefined
    if (!hasPoint && !hasText && !hasId && !hasToken && !hasRef)
      throw Error(`Invalid ${a} at ${at}: provide x,y or text or id or token or browser_ref`)
  }
  if (s.window !== undefined) {
    if (a === 'open') throw Error(`Invalid window at ${at}: "open" launches a new window, so it cannot target an existing one`)
    const bindable = ['click', 'double_click', 'right_click', 'drag', 'move', 'scroll', 'press', 'type', 'setValue', 'copy_region']
    if (!bindable.includes(a))
      throw Error(`Invalid window at ${at}: "window" binding is only supported on input/read-region actions (${bindable.join(', ')}); "${a}" does not act on the bound window`)
    s.window = normalizeWindowTarget(s.window, at)
  }
}
