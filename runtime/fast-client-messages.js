// DSH-to-OpenAI chat message shaping with deferred tool screenshot attachment.
/** Build an OpenAI chat-completions message list from the live runner's DSH-style messages. */
export function toOpenAIMessages(messages, imageData) {
  const out = []
  // Screenshots from tool results are re-attached as one user message AFTER
  // all tool messages of the same assistant turn. Inserting a user message
  // between two `tool` messages would violate the OpenAI tool-call protocol
  // when the model emits several desktop calls in one round.
  let pendingToolImages = []
  const flushToolImages = () => {
    if (!pendingToolImages.length) return
    const parts = [{ type: 'text', text: pendingToolImages.length > 1 ? 'Screenshots taken right after those actions:' : 'Screenshot taken right after those actions:' }]
    for (const item of pendingToolImages) {
      if (item && item.unavailable) parts.push({ type: 'text', text: '[screenshot unavailable]' })
      else parts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${item}` } })
    }
    pendingToolImages = []
    out.push({ role: 'user', content: parts })
  }
  for (const m of messages ?? []) {
    const blocks = Array.isArray(m.content) ? m.content : []
    if (m.role !== 'tool') flushToolImages()
    if (m.role === 'system') {
      out.push({ role: 'system', content: blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n') })
    } else if (m.role === 'user') {
      const parts = []
      for (const b of blocks) {
        if (b.type === 'text' && b.text) parts.push({ type: 'text', text: b.text })
        else if (b.type === 'image') {
          const data = b.attachment ? imageData?.get?.(b.attachment) : null
          if (data) parts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${data}` } })
          else parts.push({ type: 'text', text: '[screenshot unavailable]' })
        }
      }
      out.push(parts.length === 1 && parts[0].type === 'text' ? { role: 'user', content: parts[0].text } : { role: 'user', content: parts })
    } else if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n')
      const calls = blocks.filter((b) => b.type === 'tool-call').map((b) => ({
        id: b.id,
        type: 'function',
        function: { name: b.name, arguments: typeof b.arguments === 'string' ? b.arguments : JSON.stringify(b.arguments ?? {}) },
      }))
      const msg = { role: 'assistant', content: text || (calls.length ? null : '') }
      if (calls.length) msg.tool_calls = calls
      out.push(msg)
    } else if (m.role === 'tool') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: text })
      // OpenAI-compatible gateways do not take images inside a tool message:
      // collect the fresh screenshots and attach them once after the tool group.
      const images = blocks.filter((b) => b.type === 'image')
      for (const b of images) {
        const data = b.attachment ? imageData?.get?.(b.attachment) : null
        pendingToolImages.push(data || { unavailable: true })
      }
    }
  }
  flushToolImages()
  return out
}
