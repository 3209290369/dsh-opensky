// LiveRunner hints facade: browser/UIA hints, screen settle, takeover detection and shortcut scan.
import { liveHintBrowserMethods } from './live-hints-browser.js'
import { liveHintControlMethods } from './live-hints-controls.js'
import { liveHintSettleMethods } from './live-hints-settle.js'
import { liveHintTakeoverMethods } from './live-hints-takeover.js'
import { liveHintShortcutMethods } from './live-hints-shortcuts.js'

export const liveHintMethods = {
  ...liveHintBrowserMethods,
  ...liveHintControlMethods,
  ...liveHintSettleMethods,
  ...liveHintTakeoverMethods,
  ...liveHintShortcutMethods,
}
