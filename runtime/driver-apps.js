// WindowsDriver app methods facade: verified opening and program launch routing.
import { driverVerifyMethods } from './driver-apps-verify.js'
import { driverOpenMethods } from './driver-apps-open.js'

export const driverAppMethods = {
  ...driverVerifyMethods,
  ...driverOpenMethods,
}
