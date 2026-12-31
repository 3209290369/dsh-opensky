// WindowsDriver snapshot, crop, zoom and recording methods.

export const driverCaptureSnapMethods = {
  // Live-mode snapshot: in-memory downscaled JPEG (no disk write).
  // monitor: "auto" (foreground window's monitor), "primary", "all" (virtual
  // desktop) or a 1-based monitor index; null keeps the host default (primary).
  // numbers:true asks for numbered Set-of-Mark badges and items alongside the JPEG.
  async snap({ maxEdge = 1024, quality = 68, numbers = false, crop = null, rect = null, prevItems = null, reuse = null, reuseSample = false, monitor = null, beforeDiff = false, beforeTarget = null, settleCheck = false, usePrefetch = false, deferUnstable = false } = {}) {
    const payload = { maxEdge, quality, timings: true }
    if (numbers) payload.numbers = true
    if (crop) payload.crop = crop
    if (reuseSample) payload.reuseSample = true
    if (settleCheck) payload.settleCheck = true; if (usePrefetch) payload.usePrefetch = true; if (deferUnstable) payload.deferUnstable = true
    if (beforeDiff) {
      payload.beforeDiff = true
      const t = Array.isArray(beforeTarget) ? beforeTarget : (beforeTarget && typeof beforeTarget === 'object'
        ? [beforeTarget.x ?? beforeTarget.left ?? 0, beforeTarget.y ?? beforeTarget.top ?? 0, beforeTarget.width ?? beforeTarget.w ?? 0, beforeTarget.height ?? beforeTarget.h ?? 0]
        : null)
      if (t && t.length >= 4) payload.beforeTarget = t.slice(0, 4).map((n) => Math.round(Number(n) || 0))
    }
    if (rect && typeof rect === 'object') {
      payload.rect = [rect.x ?? rect.left ?? 0, rect.y ?? rect.top ?? 0, rect.width ?? rect.w ?? 0, rect.height ?? rect.h ?? 0]
        .map((n) => Math.round(Number(n) || 0))
    }
    if (monitor != null && String(monitor).trim() !== '') payload.monitor = String(monitor).trim()
    if (Array.isArray(prevItems) && prevItems.length) {
      payload.prevItems = prevItems.slice(0, 60).map((it) => ({
        id: it.id, name: it.name, role: it.role,
        x: it.x, y: it.y, w: it.w, h: it.h,
        focused: it.focused === true,
        invoke: it.invoke === true,
        settable: it.settable === true,
        sensitive: it.sensitive === true,
        isPassword: it.isPassword === true,
        ...(it.automationId ? { automationId: it.automationId } : {}),
        ...(it.iid ? { iid: it.iid } : {}),
        ...(it.source ? { source: it.source } : {}),
      }))
    }
    if (reuse && typeof reuse === 'object') payload.reuse = reuse
    const out = await this.call('snap', payload, 20000)
    return {
      jpeg: out.jpeg ? Buffer.from(out.jpeg, 'base64') : null,
      ...(typeof out.jpeg === 'string' && out.jpeg ? { jpegBase64: out.jpeg } : {}),
      unchanged: out.unchanged === true, settleProbe: out.settleProbe === true,
      bytes: out.bytes,
      ...(Array.isArray(out.items) ? { items: out.items } : {}),
      ...(out.itemsSig ? { itemsSig: out.itemsSig } : {}),
      ...(out.visualHash ? { visualHash: out.visualHash } : {}),
      ...(out.pixelHash ? { pixelHash: out.pixelHash } : {}),
      ...(out.capture ? { capture: out.capture } : {}),
      ...(out.screen ? { screen: out.screen } : {}),
      ...(out.monitor ? { monitor: out.monitor } : {}),
      ...(Array.isArray(out.monitors) ? { monitors: out.monitors } : {}),
      ...(out.virtualScreen ? { virtualScreen: out.virtualScreen } : {}),
      ...(out.scaled ? { scaledWidth: out.scaled.width, scaledHeight: out.scaled.height } : {}),
      ...(out.foreground ? { foreground: out.foreground } : {}),
      ...(out.beforeDiff && typeof out.beforeDiff === 'object' && !Array.isArray(out.beforeDiff) ? { beforeDiff: out.beforeDiff } : {}),
      ...(out.settleDiff && typeof out.settleDiff === 'object' && !Array.isArray(out.settleDiff) ? { settleDiff: out.settleDiff } : {}),
      ...(out.timings && typeof out.timings === 'object' ? { timings: out.timings } : {}),
    }
  },

  async crop(png, rectPx, out) {
    return this.call('crop', { png, out, x: rectPx.x, y: rectPx.y, w: rectPx.w, h: rectPx.h })
  },

  // Enlarged JPEG of one screen rectangle (absolute desktop physical pixels, any monitor),
  // returned in memory so the live loop can show small text/controls up close.
  async zoom({ rect, maxEdge = 1024, quality = 88 } = {}) {
    const r = rect || {}
    const out = await this.call('zoom', {
      rect: [Math.round(r.x || 0), Math.round(r.y || 0), Math.round(r.w || 0), Math.round(r.h || 0)],
      maxEdge, quality,
    }, 20000)
    return {
      jpeg: Buffer.from(out.jpeg, 'base64'),
      bytes: out.bytes,
      width: out.width,
      height: out.height,
    }
  },

  // Silent screen recording to an animated GIF. Blocks for `seconds`.
  async record({ seconds, out, fps = 4, maxEdge = 1024 }) {
    return this.call('record', { seconds, out, fps, maxEdge }, Math.max(30000, seconds * 1000 + 20000))
  },
}
