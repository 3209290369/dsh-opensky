// Facade combining live frame capture and text-formatting method groups.
import { liveFrameTextMethods } from './live-frames-text.js'
import { liveFrameSnapMethods } from './live-frames-snap.js'

export const liveFrameMethods = { ...liveFrameTextMethods, ...liveFrameSnapMethods }
