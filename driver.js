// Windows desktop driver for dsh-opensky: wraps the native sidecar / PowerShell
// host with JSON-lines RPC. Implementation lives in runtime/driver-*.js; this
// file keeps the public exports and constructor.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BORROW_CLEANUP_GRACE_MS, nativeHostBin } from './runtime/driver-launch.js'
import { driverHostMethods } from './runtime/driver-host.js'
import { driverWindowMethods } from './runtime/driver-window.js'
import { driverInputMethods } from './runtime/driver-input.js'
import { driverCaptureMethods } from './runtime/driver-capture.js'
import { driverAppMethods } from './runtime/driver-apps.js'

export { resolveHostLaunch, virtualKeys } from './runtime/driver-launch.js'
export { delay }

export class WindowsDriver {
  constructor({
    dataDir,
    slow = false,
    platform = process.platform,
    spawnImpl = spawn,
    host = process.env.DSH_OPENSKY_HOST || 'auto',
    nativeBin = process.env.DSH_OPENSKY_NATIVE_BIN || nativeHostBin,
  } = {}) {
    this.dataDir = dataDir
    this.spawnImpl = spawnImpl
    this.framesDir = join(dataDir, 'frames')
    this.slow = slow
    this.platform = platform
    this.hostRequested = host
    this.nativeBin = nativeBin
    this.hostKind = null
    this.child = null
    this.nextId = 1
    this.pending = new Map()
    this.rpcTrace = []
    this.stderr = ''
    this.frameSeq = 0
    this.infoCache = null
    this.jpegCache = new Map()
    this.cancelled = false
    this.cancelReason = null
    this.suppressBorrow = false
    this.borrowed = false
    this.borrowPending = false
    this.inlineBorrowPending = 0
    this.cancelPendingActive = false
    this.pendingCancelReason = null
    this.borrowAbortTimer = null
    this.borrowCleanupGraceMs = BORROW_CLEANUP_GRACE_MS
    this.shortcutScan = null
  }
}

for (const group of [
  driverHostMethods,
  driverWindowMethods,
  driverInputMethods,
  driverCaptureMethods,
  driverAppMethods,
]) {
  for (const [name, fn] of Object.entries(group)) {
    Object.defineProperty(WindowsDriver.prototype, name, { value: fn, writable: true, configurable: true })
  }
}
