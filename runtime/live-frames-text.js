// LiveRunner text helpers facade: combine image, control-line and monitor method groups.
import { liveFrameImageMethods } from './live-frames-images.js'
import { liveFrameControlMethods } from './live-frames-controls.js'
import { liveFrameMonitorMethods } from './live-frames-monitor.js'

export const liveFrameTextMethods = {
  ...liveFrameImageMethods,
  ...liveFrameControlMethods,
  ...liveFrameMonitorMethods,
}