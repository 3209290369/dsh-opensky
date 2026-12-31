// WindowsDriver capture methods facade: marks/diffs, snapshots/recording, frames and clipboard.
import { driverCaptureMarkMethods } from './driver-capture-mark.js'
import { driverCaptureSnapMethods } from './driver-capture-snap.js'
import { driverCaptureFramesMethods } from './driver-capture-frames.js'

export const driverCaptureMethods = {
  ...driverCaptureMarkMethods,
  ...driverCaptureSnapMethods,
  ...driverCaptureFramesMethods,
}
