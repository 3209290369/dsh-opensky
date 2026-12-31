// Only retry observation, never any input that preceded it.
export function captureFailure(error) {
  const message = String(error?.message || '')
  if (/Invalid monitor/i.test(message)) return 'monitor'
  if (/desktop helper (?:is not running|timed out|exited|stopped)|restarting helper/i.test(message)) return 'driver'
  if (/secure desktop|access denied|permission denied|unsupported desktop/i.test(message)) return 'permission'
  if (error?.code === 'SNAP_STORAGE') return 'storage'
  return 'capture'
}

export const captureAdvice = {
  driver: '桌面驱动已断开。请重新发起任务，先核对当前画面，避免重复执行已完成的操作。',
  storage: '截图无法保存。请检查 DSH 附件服务和磁盘空间，再核对当前画面。',
  permission: '当前桌面不允许截图。请手动回到正常桌面后再试。',
}

export function probeCaptureResult(host, img, startedAt) {
  const ms = Math.round((performance.now() - startedAt) * 10) / 10
  const t = img.timings && typeof img.timings === 'object' ? img.timings : {}
  host?.diag?.({ type: 'snapshot-probe', ms, perf: { totalMs: ms, acquireMs: ms, hostPrepMs: t.prep, hostCaptureMs: t.capture, hostSettleMs: t.settle, hostUiaMs: t.uia, hostRenderMs: t.render } })
  return {
    ref: null, controls: '', obsId: null, fg: img.foreground || null, monitor: img.monitor || null,
    capture: img.capture || null, beforeDiff: null, settleDiff: img.settleDiff || null, pending: true, probe: true,
  }
}

export async function acquireFrame(driver, request, plain, previous, signal, diag) {
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted()
    try {
      const img = await driver.snap(attempt ? plain : request)
      signal?.throwIfAborted()
      if (img?.jpeg?.length || img?.settleProbe === true || (img?.unchanged === true && (previous?.ref || previous?.pending) && !attempt && request.reuse)) return img
      throw Error('Snapshot contains no image data.')
    } catch (error) {
      signal?.throwIfAborted()
      const category = captureFailure(error)
      if (category !== 'capture' || attempt) throw error
      diag({ type: 'snapshot-retry', category })
    }
  }
}
