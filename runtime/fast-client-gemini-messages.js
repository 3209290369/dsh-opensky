// Google Gemini message conversion and function schema sanitization.
export function sanitizeGeminiSchema(value) {
  if (Array.isArray(value)) return value.map(sanitizeGeminiSchema)
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    // Gemini function declarations accept a subset of JSON Schema; these
    // keywords are rejected by the native API.
    if (k === 'additionalProperties' || k === '$schema' || k === 'default') continue
    out[k] = sanitizeGeminiSchema(v)
  }
  return out
}

/** Build Gemini generateContent `contents` from the live runner's DSH-style messages. */
export function toGeminiContents(messages, imageData, toolSignatures = null) {
  let system = ''
  const contents = []
  const toolNames = new Map()
  let pendingToolParts = []
  const flushTools = () => {
    if (!pendingToolParts.length) return
    contents.push({ role: 'user', parts: pendingToolParts })
    pendingToolParts = []
  }
  for (const m of messages ?? []) {
    const blocks = Array.isArray(m.content) ? m.content : []
    if (m.role !== 'tool') flushTools()
    if (m.role === 'system') {
      const t = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
      if (t) system += (system ? '\n' : '') + t
    } else if (m.role === 'user') {
      const parts = []
      for (const b of blocks) {
        if (b.type === 'text' && b.text) parts.push({ text: b.text })
        else if (b.type === 'image') {
          const data = b.attachment ? imageData?.get?.(b.attachment) : null
          if (data) parts.push({ inlineData: { mimeType: 'image/jpeg', data } })
          else parts.push({ text: '[screenshot unavailable]' })
        }
      }
      if (parts.length) contents.push({ role: 'user', parts })
    } else if (m.role === 'assistant') {
      const parts = []
      const text = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n')
      if (text) parts.push({ text })
      for (const b of blocks.filter((b) => b.type === 'tool-call')) {
        if (b.id && b.name) toolNames.set(b.id, b.name)
        let args = b.arguments
        if (typeof args === 'string') {
          try { args = JSON.parse(args) } catch { args = {} }
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) args = {}
        const part = { functionCall: { name: b.name, args } }
        // Gemini 3 thinking models require the thoughtSignature from the model's
        // functionCall part to be sent back on the next turn; dropping it makes
        // multi-step tool loops fail with HTTP 400.
        const sig = b.id ? toolSignatures?.get?.(b.id) : null
        if (sig) part.thoughtSignature = sig
        parts.push(part)
      }
      if (parts.length) contents.push({ role: 'model', parts })
    } else if (m.role === 'tool') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
      const name = toolNames.get(m.toolCallId) || 'desktop'
      pendingToolParts.push({ functionResponse: { name, response: { result: text } } })
      const images = blocks.filter((b) => b.type === 'image')
      let imageLabelAdded = false
      for (const b of images) {
        const data = b.attachment ? imageData?.get?.(b.attachment) : null
        if (!imageLabelAdded) {
          pendingToolParts.push({ text: images.length > 1 ? 'Screenshots taken right after those actions:' : 'Screenshot taken right after those actions:' })
          imageLabelAdded = true
        }
        if (data) pendingToolParts.push({ inlineData: { mimeType: 'image/jpeg', data } })
        else pendingToolParts.push({ text: '[screenshot unavailable]' })
      }
    }
  }
  flushTools()
  return { system, contents }
}
