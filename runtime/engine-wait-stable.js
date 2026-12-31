// Screen-stability sampling for Engine.waitFor.
import { snapMonitor, jpegBytes } from './engine-wait-expect.js'

export function createWaitStable(engine) {
  return {
    engine,
    stablePrev: null,
    stableMonitor: null,
    sampleLight: typeof engine.driver?.settleSample === 'function',
  }
}

export async function pollWaitStable(engine, stable, guard, check) {
  // Stability is a timing hint only. Always require two consecutive
  // successful samples from the same method and monitor.
  check()
  const monitor = snapMonitor(guard)
  let sample = null
  if (stable.sampleLight) {
    try {
      sample = await engine.driver.settleSample(monitor)
      if (typeof sample !== 'string' || !sample.length) sample = null
    } catch {}
    if (sample === null) {
      stable.sampleLight = false
      stable.stablePrev = null
    }
  }
  check()
  if (!stable.sampleLight && typeof engine.driver?.snap === 'function') {
    try {
      const shot = await engine.driver.snap({ maxEdge: 360, quality: 25, monitor })
      if (shot?.jpeg?.length) sample = jpegBytes(shot.jpeg)
    } catch {}
  }
  check()
  const same = sample !== null && stable.stablePrev !== null && stable.stableMonitor === monitor &&
    (stable.sampleLight ? sample === stable.stablePrev : sample.equals(stable.stablePrev))
  stable.stablePrev = sample
  stable.stableMonitor = monitor
  return {
    same,
    details: [sample === null ? 'snapshot unavailable' : same ? 'screen stable' : 'screen still changing'],
  }
}