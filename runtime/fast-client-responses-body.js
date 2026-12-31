// OpenAI Responses request body builder (messages, screenshots and tool schema).
export function buildResponsesBody({ model, reasoningEffort, messages, tools, imageData }) {
  let instructions = ''
  const input = []
  const dataUrl = (b) => {
    const data = imageData?.get?.(b.attachment)
    return data ? `data:image/jpeg;base64,${data}` : null
  }
  // Keep all function_call_output items of one assistant turn before any
  // user screenshot message (same protocol ordering rule as chat completions).
  let pendingToolImages = []
  const flushToolImages = () => {
    if (!pendingToolImages.length) return
    const content = [{
      type: 'input_text',
      text: pendingToolImages.length > 1 ? 'Screenshots taken right after those actions:' : 'Screenshot taken right after those actions:',
    }]
    for (const item of pendingToolImages) {
      if (item && item.unavailable) content.push({ type: 'input_text', text: '[screenshot unavailable]' })
      else content.push({ type: 'input_image', image_url: item })
    }
    pendingToolImages = []
    input.push({ role: 'user', content })
  }
  for (const m of messages ?? []) {
    const blocks = Array.isArray(m.content) ? m.content : []
    if (m.role !== 'tool') flushToolImages()
    if (m.role === 'system') {
      const t = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
      instructions += (instructions ? '\n' : '') + t
    } else if (m.role === 'user') {
      const content = []
      for (const b of blocks) {
        if (b.type === 'text' && b.text) content.push({ type: 'input_text', text: b.text })
        else if (b.type === 'image') {
          const u = dataUrl(b)
          content.push(u ? { type: 'input_image', image_url: u } : { type: 'input_text', text: '[screenshot unavailable]' })
        }
      }
      if (content.length) input.push({ role: 'user', content })
    } else if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n')
      if (text) input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
      for (const b of blocks.filter((b) => b.type === 'tool-call')) {
        input.push({ type: 'function_call', call_id: b.id, name: b.name, arguments: typeof b.arguments === 'string' ? b.arguments : JSON.stringify(b.arguments ?? {}) })
      }
    } else if (m.role === 'tool') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
      input.push({ type: 'function_call_output', call_id: m.toolCallId, output: text })
      for (const b of blocks.filter((b) => b.type === 'image')) {
        const u = dataUrl(b)
        pendingToolImages.push(u || { unavailable: true })
      }
    }
  }
  flushToolImages()
  const body = { model: model, stream: true, store: false, instructions, input }
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }))
    body.tool_choice = 'auto'
  }
  const effort = reasoningEffort
  if (effort && effort !== 'off') body.reasoning = { effort }
  return body
}
