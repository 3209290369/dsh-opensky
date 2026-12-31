// CDP WebSocket handshake helpers: upgrade request and response validation.
import { createHash } from 'node:crypto'

export function buildUpgradeRequest(u, key) {
  const path = (u.pathname || '/') + (u.search || '')
  return (
    `GET ${path} HTTP/1.1\r\n` +
    `Host: ${u.host}\r\n` +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Key: ${key}\r\n` +
    'Sec-WebSocket-Version: 13\r\n\r\n'
  )
}

export function parseUpgradeResponse(head, key) {
  const status = head.split('\r\n')[0]
  if (!/^HTTP\/1\.1 101\b/i.test(status)) {
    return { error: 'CDP WebSocket upgrade failed: ' + status }
  }
  // RFC 6455: verify Sec-WebSocket-Accept so a stray local HTTP server
  // cannot be mistaken for the DevTools WebSocket endpoint.
  let accept = ''
  for (const line of head.split('\r\n').slice(1)) {
    const colon = line.indexOf(':')
    if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === 'sec-websocket-accept') {
      accept = line.slice(colon + 1).trim()
      break
    }
  }
  const expectedAccept = createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64')
  if (accept !== expectedAccept) {
    return { error: 'CDP WebSocket upgrade failed: invalid Sec-WebSocket-Accept' }
  }
  return { ok: true }
}