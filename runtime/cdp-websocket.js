// CDP WebSocket transport facade: opens a native or RFC6455 fallback socket and exports the connection wrapper.
import { wrapNativeWebSocket } from './cdp-websocket-native.js'
import { tinyWebSocket } from './cdp-websocket-tiny.js'
import { CDPConnection } from './cdp-websocket-connection.js'

export { CDPConnection }

export async function openWebSocket(wsUrl, timeoutMs = 1800) {
  if (typeof globalThis.WebSocket === 'function') return wrapNativeWebSocket(wsUrl, timeoutMs)
  return tinyWebSocket(wsUrl, timeoutMs)
}
