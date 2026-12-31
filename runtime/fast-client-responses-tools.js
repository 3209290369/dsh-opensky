// OpenAI Responses tool-call block state (identity binding, indices and closure).
import { validToolIndex } from './fast-client-transport.js'

export function createResponsesToolState() {
  const toolBlocks = new Map() // identity key → { index, id, name, argsLen, closed }
  const openTools = new Set() // tool blocks not yet closed by output_item.done
  const usedToolIndices = new Set()
  let toolCount = 0
  const allocToolIndex = (outputIndex) => {
    const output = validToolIndex(outputIndex)
    let index = output != null ? 2 + output : null
    if (index == null || usedToolIndices.has(index)) {
      index = 2 + toolCount
      while (usedToolIndices.has(index)) index++
    }
    usedToolIndices.add(index)
    toolCount++
    return index
  }
  // Responses events normally carry output_index, but some gateways omit it on
  // arguments.delta/done or output_item.done. Bind every identity the gateway
  // gives us (output_index / item.id / call_id) to the same tool block, and
  // fall back to the currently open tool when an event has no identity at all.
  // Never key by a bare `undefined`, which would merge parallel tool calls into
  // one block and concatenate their arguments.
  const ensureTool = function* ({ outputIndex, itemId = '', callId = '', name = '', fresh = false, finish = false } = {}) {
    const keys = []
    const output = validToolIndex(outputIndex)
    if (output != null) keys.push(`o:${output}`)
    if (itemId) keys.push(`i:${itemId}`)
    if (callId) keys.push(`c:${callId}`)
    let tb = null
    for (const key of keys) {
      if (toolBlocks.has(key)) { tb = toolBlocks.get(key); break }
    }
    if (!tb && !fresh) {
      // Only unambiguous late metadata / keyless delta may attach to the
      // single still-open tool. With several open tools, guessing would mix
      // parallel calls' arguments; fail closed instead.
      if (openTools.size > 1) {
        throw new Error(`Responses stream event is missing tool identity while ${openTools.size} tool calls are open`)
      }
      if (openTools.size === 1) tb = openTools.values().next().value
    }
    if (!tb) {
      tb = { index: allocToolIndex(outputIndex), id: callId || '', name: name || '', argsLen: 0, closed: false }
      yield { type: 'block-start', index: tb.index, blockType: 'tool-call', id: tb.id || undefined, name: tb.name || undefined }
    }
    for (const key of keys) {
      if (!toolBlocks.has(key)) toolBlocks.set(key, tb)
    }
    if (!tb.closed) openTools.add(tb)
    let identityChanged = false
    if (!tb.id && callId) { tb.id = callId; identityChanged = true }
    if (!tb.name && name) { tb.name = name; identityChanged = true }
    // Some gateways skip response.output_item.added and only reveal the
    // call_id/name in a later arguments.done / output_item.done event. Emit
    // a metadata-only delta so the consumer can patch the already-started
    // tool-call block instead of keeping an empty id/name.
    if (identityChanged) {
      yield { type: 'tool-call-delta', index: tb.index, id: tb.id || undefined, name: tb.name || undefined, argumentsDelta: '' }
    }
    if (finish) {
      tb.closed = true
      openTools.delete(tb)
    }
    return tb
  }

  return { toolBlocks, ensureTool }
}
