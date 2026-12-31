// Live call argument parsing, fresh numeric monitor checks and monitor normalization.
import { parseArgs } from '../live-round.js'
import { normalizeMonitorArg } from './live-contract.js'
import { normalizeScreenshotMode } from './live-shot-policy.js'

export async function resolveCallMonitor(host, rawArgs) {
  const args = parseArgs(rawArgs)
  const requestedObsId = typeof args?.observation_id === 'string' ? args.observation_id.trim() : ''
  const screenshot = normalizeScreenshotMode(args?.screenshot)
  let knownCount = (host.knownMonitorCount > 0 ? host.knownMonitorCount : null) ?? host.lastSnap?.monitorCount ?? null
  const rawMonitor = args?.monitor
  const rawNumeric = rawMonitor != null && (typeof rawMonitor === 'string' || typeof rawMonitor === 'number') && /^(?:display)?[1-9]\d{0,2}$/i.test(String(rawMonitor).trim())
  // Numeric monitor specs are checked against a fresh host monitor count
  // (not a cached count from before a display hot-unplug or helper
  // restart). A recent run-loop refresh is reused to avoid a duplicate RPC.
  if (rawNumeric && typeof host.driver?.info === 'function') {
    const at = Number(host.knownMonitorCountAt) || 0
    if (!(host.knownMonitorCount > 0) || Date.now() - at > 1000) {
      let count = 0
      try {
        const info = await host.driver.info({ fresh: true })
        count = Array.isArray(info?.monitors) ? info.monitors.length : 0
      } catch { count = 0 }
      if (count > 0) {
        host.knownMonitorCount = count
        host.knownMonitorCountAt = Date.now()
        knownCount = count
      }
    } else {
      knownCount = host.knownMonitorCount
    }
  }
  const monitorArg = normalizeMonitorArg(rawMonitor, knownCount)
  const prevMonitor = host.monitor || 'auto'
  const monitorChanged = monitorArg != null && monitorArg.toLowerCase() !== String(prevMonitor).toLowerCase()
  if (monitorArg != null) host.monitor = monitorArg
  return { requestedObsId, knownCount, monitorArg, monitorChanged, screenshot }
}