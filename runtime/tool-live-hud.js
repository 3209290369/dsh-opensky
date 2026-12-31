// opensky_live HUD/takeover lifecycle helpers.
import { TakeoverHelper, applyProgress } from '../takeover.js'

export async function startLiveHud({ host, runner, config, stopCtrl, setHud, setOffStop, onHelperStop }) {
  const hud = new TakeoverHelper({
    dataDir: config.dataDir,
    enabled: config.hud.enabled,
    escStops: config.hud.escStops,
  })
  setHud(hud)
  const ui = { thought: '', action: '', round: 0 }
  runner.onProgress = (ev) => {
    try {
      const patch = applyProgress(ui, ev)
      if (patch) hud.update(patch)
    } catch {}
  }
  const offStop = hud.onStop((info) => {
    onHelperStop(info)
    const reason = info?.reason || 'Paused · You took control'
    try { stopCtrl.abort(new Error(reason)) } catch {}
    try { hud.update({ phase: 'paused', action: '已暂停', message: reason, active: false }, true) } catch {}
  })
  setOffStop(offStop)
  // Start the HUD only after the global desktop lock is acquired, so
  // two conversations calling opensky_live never spawn competing HUDs.
  try { host.activeTakeover?.stop() } catch {}
  host.activeTakeover = hud
  await hud.start()
  return hud
}

export async function collectTakeoverResolution({ hud, config, signal, helperStop, out }) {
  if (!(helperStop?.takeover && config.hud.messageWaitMs > 0)) return null
  const resolution = await hud.waitForResolution(config.hud.messageWaitMs, signal)
  const extra = []
  const resolutionText = String(resolution?.text ?? '').trim()
  if (resolution?.action === 'message' && resolutionText) {
    extra.push(`User message during takeover: ${resolutionText.slice(0, 2000)}`)
  } else if (resolution?.action === 'resume') {
    extra.push('User ended takeover and kept control.')
  }
  if (extra.length) out.notes = [...(out.notes || []), ...extra]
  return resolution
}

export function failLiveHud(hud, runError) {
  try {
    hud.finishAndStop({
      phase: 'error',
      message: String(runError?.message || runError).slice(0, 200),
      action: '出错',
      holdMs: 1200,
    })
  } catch {}
}

export function finishLiveHud({ hud, out, helperStop, resolution }) {
  const finalPhase = (out.reason === 'done' || out.reason === 'handoff') ? 'done' : (out.error && !helperStop) ? 'error' : 'paused'
  const finalMsg = resolution?.action === 'message'
    ? '已收到你的消息'
    : resolution?.action === 'resume'
      ? '已结束接管，由你继续操作'
      : out.reason === 'handoff'
        ? '最后动作已完成，结果已交回答题'
        : ((out.notes && out.notes[0]) || out.reason || '')
  hud.finishAndStop({
    phase: finalPhase,
    message: finalMsg,
    action: finalPhase === 'done' ? '完成' : '已停止',
    elapsedMs: out.elapsedMs,
    holdMs: helperStop?.takeover ? 1800 : 1200,
  })
}

export function disposeLiveHud({ host, hud, offStop }) {
  try { offStop?.() } catch {}
  if (hud && host.activeTakeover === hud) host.activeTakeover = null
  if (hud?.started && !hud.finished) {
    try { hud.finishAndStop({ phase: 'paused', message: '已停止', holdMs: 600 }) } catch {}
  }
}