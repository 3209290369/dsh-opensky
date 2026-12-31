// LiveRunner model request builder: prunes stale frames/zoom context and streams one
// desktop-tool reply through the DSH llm service or the direct fast client. Installed on
// LiveRunner.prototype by live.js (non-enumerable, matching the original class).
import { readReply } from '../live-round.js'
import { desktopDeclaration } from './live-contract.js'

export const liveReplyMethods = {
  requestReply(messages, round, signal) {
    const { provider, model, reasoningEffort } = this.route
    // Only the current frame can supply actionable control IDs. Keep the
    // actual action result and zoom context from earlier tool responses.
    const copy = messages.map(m => Array.isArray(m.content)
      ? { ...m, content: m.content.filter(block => !this.zoomBlocks.has(block) || block.attachment === this.latestZoom).map(block => {
          const detail = this.frameDetails.get(block)
          if (detail && detail.frame !== this.lastSnap?.key) return { ...block, text: detail.summary }
          if (detail?.zoom && detail.zoom !== this.latestZoom) return { ...block, text: detail.withoutZoom }
          return { ...block }
        }) } : { ...m })
    this.pruneOldImages(copy)
    let images = 0
    for (const m of copy) if (Array.isArray(m.content)) {
      for (const b of m.content) if (b.type === 'image') images++
    }
    this.lastRequestImages = images
    if (this.runStats) this.runStats.requestImages += images
    // Do not keep showing the model obsolete controls/DOM references as part
    // of the goal. Preserve the goal verbatim, including its constraints.
    const user = copy.find(m => m.role === 'user')
    if (this.initialText && user?.content?.[0]?.text?.startsWith(this.initialText) &&
        (this.initialFrame !== this.lastSnap?.key || !user.content.some(b => b.type === 'image'))) {
      user.content[0].text = this.goalText + user.content[0].text.slice(this.initialText.length)
    }
    const options = {
      provider, model, ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      messages: copy, tools: [desktopDeclaration], signal,
    }
    const stream = this.fastStream
      ? this.fastStream({ ...options, imageData: this.imageData })
      : this.llm.stream(options)
    return readReply(stream, {
      signal,
      onPreview: (reasoning, text) => this.onProgress?.({
        type: 'thinking', round, reasoning: reasoning.slice(-600), text: text.slice(-400),
      }),
    })
  }
}
