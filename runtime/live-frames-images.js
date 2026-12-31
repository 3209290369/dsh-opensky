// LiveRunner image helpers: trim old screenshot attachments from the request copy.
export const liveFrameImageMethods = {
  // Trim only the request copy. Omitted screenshots drop every full frame except
  // the latest requested zoom; otherwise keep the full grid reference alongside it.
  pruneOldImages(messages) {
    const omitFull = this.lastSnap?.imageOmitted === true
    const full = omitFull ? null : this.lastSnap?.ref
    // With the default two-frame budget, compare the last two observations,
    // not the last two distinct images (which can be many actions apart).
    const limit = this._hadOmittedImage ? 1 : (this.keepImages === 2 && this.lastSnap?.repeatImage ? 1 : this.keepImages)
    const kept = new Set()
    const zoom = this.latestZoom
    if (full) kept.add(full)
    if (zoom) kept.add(zoom)
    const seen = new Set()
    for (let i = messages.length - 1; i >= 0; i--) {
      const content = messages[i]?.content
      if (!Array.isArray(content)) continue
      for (let j = content.length - 1; j >= 0; j--) {
        const block = content[j]
        if (block?.type !== 'image') continue
        const ref = block.attachment
        const drop = omitFull
          ? (zoom ? ref !== zoom : true) || seen.has(ref) || (this.fastStream && !this.imageData.has(ref))
          : !full || seen.has(ref) || (this.fastStream && !this.imageData.has(ref)) || (!kept.has(ref) && kept.size >= limit)
        if (drop) {
          content.splice(j, 1)
          continue
        }
        seen.add(ref)
        kept.add(ref)
      }
    }
    if (full && !seen.has(full)) {
      const target = messages.findLast(m => m.role === 'tool') || messages.find(m => m.role === 'user')
      target?.content.push({ type: 'text', text: `Current full screenshot. Observation ID: ${this.currentObsId || 'unavailable'}.` },
        { type: 'image', attachment: full })
    }
    for (const ref of this.imageData.keys()) {
      if (!kept.has(ref) && ref !== this.lastSnap?.ref) this.imageData.delete(ref)
    }
    if (full && !omitFull) this._hadOmittedImage = false
  },
}