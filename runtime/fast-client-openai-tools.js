// OpenAI chat completions tool-call indexing state for gateways that omit delta tool indexes.
import { validToolIndex } from './fast-client-transport.js'

export function createOpenAIToolState() {
  const toolIndexById = new Map()
  const usedToolIndices = new Set()
  let currentToolIndex = null
  const allocToolIndex = () => {
    let i = 0
    while (usedToolIndices.has(i)) i++
    usedToolIndices.add(i)
    return i
  }
  // Some OpenAI-compatible gateways omit tool_calls[].index on follow-up
  // deltas (or on the first delta). Track call identities so parallel tool
  // calls do not all collapse onto index 0 and concatenate their arguments.
  const resolveToolCall = (tc) => {
    const callId = tc.id || ''
    const explicitIndex = validToolIndex(tc.index)
    let index
    if (explicitIndex != null) {
      index = explicitIndex
      usedToolIndices.add(index)
      if (callId) toolIndexById.set(callId, index)
      currentToolIndex = index
    } else if (callId) {
      if (toolIndexById.has(callId)) index = toolIndexById.get(callId)
      else {
        index = allocToolIndex()
        toolIndexById.set(callId, index)
      }
      currentToolIndex = index
    } else if (currentToolIndex != null) {
      index = currentToolIndex
    } else {
      index = allocToolIndex()
      currentToolIndex = index
    }
    return {
      type: 'tool',
      index,
      id: callId,
      name: tc.function?.name || '',
      argumentsDelta: typeof tc.function?.arguments === 'string' ? tc.function.arguments : '',
    }
  }
  return { toolIndexById, usedToolIndices, resolveToolCall }
}