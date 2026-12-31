// Clipboard, screen recording and OCR action handlers for Engine.perform().
import { existsSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'

export const engineMediaHandlers = {
  async copy_region(step, check, ctx, target, driver) {
    const frame = await this.guard.freshFrame()
    const a = this.toPx(step)
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
    const b = this.guard.toPx(num(step.x) + num(step.w), num(step.y) + num(step.h))
    const rect = {
      x: a.x - frame.left, y: a.y - frame.top,
      w: Math.max(1, b.x - a.x), h: Math.max(1, b.y - a.y),
    }
    await driver.clipboardImage(frame, rect)
    // Keep a crop file so the model (and the user) also gets the region as an image.
    try {
      const cropsDir = join(this.dataDir || this.guard.dataDir, 'crops')
      mkdirSync(cropsDir, { recursive: true })
      const cropPath = join(cropsDir, `crop-${Date.now()}.png`)
      if (typeof driver.crop === 'function') {
        await driver.crop(frame.png, rect, cropPath)
        this.guard.lastCrop = cropPath
      }
    } catch {}
    return 'Screenshot copied to clipboard (image only; to check document text use ocr or zoom, not copy_region)'
  },

  async record(step, check, ctx, target, driver) {
    const dir = this.videosDir()
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const out = join(dir, `Opensky-${Date.now()}.gif`)
    const rawRecSecs = step.seconds ?? 3
    const recSecsNum = typeof rawRecSecs === 'number' ? rawRecSecs : (typeof rawRecSecs === 'string' && rawRecSecs.trim() !== '' ? Number(rawRecSecs) : NaN)
    const recSecs = Number.isFinite(recSecsNum) ? Math.max(0.5, Math.min(60, recSecsNum)) : 3
    const info = await driver.record({ seconds: recSecs, out })
    return 'Saved ' + basename(out) + (info?.info ? ` (${info.info})` : '')
  },

  async ocr(step, check, ctx, target, driver) {
    // Any explicit OCR action supersedes the old screen-text cache: even
    // early returns (browser DOM text, disabled, unavailable, failed OCR)
    // must not leave previous-frame lines looking freshly cached.
    try { this.guard.ocr = null } catch {}
    // Web pages: DOM text is free and instant compared with Windows OCR.
    if (this.browser && this.browser.enabled !== false) {
      try {
        const fg = await this.driver.foreground()
        const att = await this.browserAttached(fg)
        if (att) {
          const obs = this.browser.current?.(fg)
          const text = String(obs?.page?.text || '')
          const pageText = text || (typeof this.browser.pageText === 'function' ? await this.browser.pageText(1800) : '')
          if (pageText) {
            return `Browser page text (DOM via CDP, no OCR needed; use browser_ref from the Browser DOM line or click by text): ${String(pageText).slice(0, 1800)}`
          }
        }
      } catch {}
    }
    if (process.env.DSH_OPENSKY_OCR === '0') return 'Screen OCR is disabled (DSH_OPENSKY_OCR=0).'
    if (typeof driver.ocr !== 'function' || typeof this.guard.refreshOcr !== 'function') {
      return 'Screen OCR is not available.'
    }
    const ocr = await this.guard.refreshOcr({ force: true })
    const lines = ocr?.lines || []
    if (!lines.length) return 'Screen OCR found no text.'
    const parts = []
    const seen = new Set()
    for (const ln of lines) {
      const nm = String(ln.name || '').replace(/\s+/g, ' ').trim()
      if (!nm || nm.length > 48) continue
      const key = `${nm.toLowerCase()}@${Math.round(ln.x / 25)},${Math.round(ln.y / 25)}`
      if (seen.has(key)) continue
      seen.add(key)
      parts.push(`${nm} (${ln.x},${ln.y})`)
      if (parts.length >= 28) break
    }
    return `OCR screen text (exact text + 0–1000 grid centre; click accepts the text or its x,y): ${parts.join('; ')}`
  },
}
