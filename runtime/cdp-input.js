// BrowserCDP input facade: shortcut dispatch, wheel scrolling and page text probes.
import { cdpShortcutMethods } from './cdp-input-shortcut.js'
import { cdpScrollMethods } from './cdp-input-scroll.js'
import { cdpPageMethods } from './cdp-input-page.js'

export const cdpInputMethods = {
  ...cdpShortcutMethods,
  ...cdpScrollMethods,
  ...cdpPageMethods,
}
