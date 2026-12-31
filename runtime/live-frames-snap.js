// LiveRunner capture helpers: snapshot references, attachment storage, frame capture and failure invalidation.
import { setTimeout as delay } from 'node:timers/promises'
import { appendDiag } from './diagnostics.js'
import { captureAdvice } from './capture.js'
import { jpegBase64 } from './live-contract.js'
import { liveFrameCaptureMethods } from './live-frames-capture.js'
import { dropAllWindowSnaps } from './window-objects.js'

export const liveFrameSnapMethods = {
  diag(entry) { appendDiag(this.logFile, entry) },

  async snapRef() {
    const img = await this.driver.snap({ maxEdge: this.snapMaxEdge, quality: this.snapQuality, monitor: this.monitor || 'auto' })
    const refs = await this.attachments.saveImages([{ data: img.jpeg, mediaType: 'image/jpeg' }])
    if (!refs?.[0]) throw Error('Snapshots are not available in this session.')
    try { if (this.fastStream) this.imageData.set(refs[0], img.jpegBase64 || jpegBase64(img.jpeg)) } catch {}
    return refs[0]
  },

  // A failed post-action snapshot means the screen is no longer bound to the
  // last observation: drop every stale observation/control/browser hint so old
  // coordinates, ids and tokens cannot pass validation against a prior frame.
  invalidateSnapForFailure() {
    try {
      const guard = this.engine?.guard
      if (guard) {
        try { guard.observation = null } catch {}
        try { guard.numbers = null } catch {}
        try { guard.numbered = null } catch {}
        try { guard.ocr = null } catch {}
        dropAllWindowSnaps(guard)
      }
      try { this.browser?.invalidate?.() } catch {}
      this.currentObsId = null
      this.latestZoom = null
      this.lastSnap = null
    } catch {}
  },

  // Take the fresh live screenshot. With Set-of-Mark enabled the host draws
  // numbered badges on the foreground controls and returns their exact screen
  // rects; the same items are adopted by Guard so click-by-id, click-by-label
  // and the text list all refer to the same observation.
  async annotatedSnap(options = {}) {
    try {
      options.signal?.throwIfAborted()
      const frame = await this.captureFrame(options)
      options.signal?.throwIfAborted()
      return frame
    } catch (error) {
      this.invalidateSnapForFailure()
      throw error
    }
  },

  async saveFrame(jpeg, signal, preEncodedBase64 = null) {
    // A transient storage failure needs the same bytes, not another UIA scan.
    let refs
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        refs = await this.attachments.saveImages([{ data: jpeg, mediaType: 'image/jpeg' }])
      } catch (error) {
        if (attempt || !/timeout|temporar|busy|EAGAIN/i.test(error.message)) throw Object.assign(new Error(captureAdvice.storage, { cause: error }), { code: 'SNAP_STORAGE' })
      }
      signal?.throwIfAborted()
      if (refs?.[0]) break
      if (!attempt) {
        this.diag({ type: 'attachment-retry' })
        await delay(80, undefined, { signal })
      }
    }
    if (!refs?.[0]) throw Object.assign(new Error(captureAdvice.storage), { code: 'SNAP_STORAGE' })
    const ref = refs[0]
    try { if (this.fastStream) this.imageData.set(ref, preEncodedBase64 || jpegBase64(jpeg)) } catch {}
    return ref
  },

  ...liveFrameCaptureMethods,
}
