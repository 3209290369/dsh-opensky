// WindowsDriver frame capture/pruning, JPEG encoding, pixel compare and clipboard methods.
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'

export const driverCaptureFramesMethods = {
  async captureFrame({ rect = null, monitor = null } = {}) {
    const file = join(this.framesDir, `frame-${Date.now()}-${this.frameSeq++}.png`)
    const payload = { file }
    if (rect && typeof rect === 'object') {
      payload.rect = [rect.x ?? rect.left ?? 0, rect.y ?? rect.top ?? 0, rect.width ?? rect.w ?? 0, rect.height ?? rect.h ?? 0].map((n) => Math.round(Number(n) || 0))
    } else if (monitor != null) payload.monitor = monitor
    const out = await this.call('capture', payload, 30000)
    this.pruneFrames()
    return { png: file, left: out.left, top: out.top, width: out.width, height: out.height, at: performance.now() }
  },

  pruneFrames() {
    try {
      // Frame names are frame-<timestamp>-<seq>.png/.jpg. Group both extensions
      // under one frame base so a frame is kept or deleted as a unit, and sort
      // by the numeric (timestamp, seq) tuple (seq is not zero-padded).
      const frameRe = /^frame-(\d+)-(\d+)\.(?:png|jpg)$/i
      const order = (f) => {
        const m = frameRe.exec(f)
        return m ? [Number(m[1]), Number(m[2])] : [0, 0]
      }
      const baseOf = (f) => {
        const m = frameRe.exec(f)
        return m ? `frame-${m[1]}-${m[2]}` : basename(f).replace(/\.(?:png|jpg)$/i, '')
      }
      const files = readdirSync(this.framesDir)
        .filter((f) => f.startsWith('frame-') && /\.(?:png|jpg)$/i.test(f))
      const groups = new Map()
      for (const f of files) {
        const base = baseOf(f)
        if (!groups.has(base)) groups.set(base, { base, order: order(f) })
      }
      const sorted = [...groups.values()].sort((a, b) => (b.order[0] - a.order[0]) || (b.order[1] - a.order[1]))
      const keptBases = new Set(sorted.slice(0, 40).map((g) => g.base))
      for (const old of files) {
        if (keptBases.has(baseOf(old))) continue
        rmSync(join(this.framesDir, old), { force: true })
      }
      // Drop cache entries whose PNG or converted JPEG no longer exists.
      for (const [png, jpg] of [...this.jpegCache]) {
        if (!existsSync(png) || !existsSync(jpg)) this.jpegCache.delete(png)
      }
    } catch {}
  },

  // Model-facing screenshot: JPEG, long edge at most 1440, quality 78 (same as Opensky).
  async jpegFor(png) {
    const cached = this.jpegCache.get(png)
    if (cached) {
      if (existsSync(cached)) return cached
      this.jpegCache.delete(png)
    }
    const out = png.replace(/\.png$/i, '.jpg')
    await this.call('jpeg', { png, out, maxEdge: 1440, quality: 78 })
    this.jpegCache.set(png, out)
    return out
  },

  // Pixel diff. rect is in frame pixels: {x,y,w,h}; omit to compare the whole frame.
  async compare(aPng, bPng, rect) {
    if (!aPng || !bPng || aPng === bPng) return { changed: 0, total: 1, ratio: 0, mismatch: false }
    const args = { a: aPng, b: bPng }
    if (rect) args.rect = [rect.x, rect.y, rect.w, rect.h]
    const out = await this.call('compare', args, 30000)
    const ratio = out.total > 0 ? out.changed / out.total : 0
    return { changed: out.changed, total: out.total, ratio, mismatch: !!out.mismatch }
  },

  async clipboardImage(frame, rectPx) {
    await this.call('clipboard', { png: frame.png, x: rectPx.x, y: rectPx.y, w: rectPx.w, h: rectPx.h })
  },
}
