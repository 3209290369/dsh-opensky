// BrowserCDP action facade: ref lookup, geometry/click, typing and active-focus probe.
import { cdpRefMethods } from './cdp-actions-refs.js'
import { cdpClickMethods } from './cdp-actions-click.js'
import { cdpActionTypeMethods } from './cdp-actions-type.js'
import { cdpFocusMethods } from './cdp-actions-focus.js'

export const cdpActionMethods = {
  ...cdpRefMethods,
  ...cdpClickMethods,
  ...cdpActionTypeMethods,
  ...cdpFocusMethods,
}
