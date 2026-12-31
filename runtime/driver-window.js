// WindowsDriver window methods facade: base window/state probes, shortcut scans,
// UIA pattern actions and borrow protocol.
import { driverWindowBaseMethods } from './driver-window-base.js'
import { driverShortcutMethods } from './driver-shortcuts.js'
import { driverUiaActionMethods } from './driver-uia-actions.js'
import { driverBorrowMethods } from './driver-borrow.js'

export const driverWindowMethods = {
  ...driverWindowBaseMethods,
  ...driverShortcutMethods,
  ...driverUiaActionMethods,
  ...driverBorrowMethods,
}
