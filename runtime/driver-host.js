// WindowsDriver host process facade: lifecycle, cancellation and RPC method groups.
import { driverHostProcessMethods } from './driver-host-process.js'
import { driverHostCancelMethods } from './driver-host-cancel.js'
import { driverHostRpcMethods } from './driver-host-rpc.js'

export const driverHostMethods = {
  ...driverHostProcessMethods,
  ...driverHostCancelMethods,
  ...driverHostRpcMethods,
}
