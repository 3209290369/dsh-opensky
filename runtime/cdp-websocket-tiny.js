// CDP WebSocket transport: RFC6455 raw-socket fallback client.
import net from 'node:net'
import tls from 'node:tls'
import { randomBytes } from 'node:crypto'
import { buildWsFrame } from './cdp-websocket-wire.js'
import { buildUpgradeRequest, parseUpgradeResponse } from './cdp-websocket-handshake.js'

const MAX_WS_HEADER = 64 * 1024
const MAX_WS_MESSAGE = 64 * 1024 * 1024

export function tinyWebSocket(rawUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(rawUrl)
    const secure = u.protocol === 'wss:'
    const port = Number(u.port || (secure ? 443 : 80))
    const host = u.hostname
    const key = randomBytes(16).toString('base64')
    let socket
    try {
      socket = secure
        ? tls.connect({ host, port, servername: host })
        : net.connect({ host, port })
    } catch (e) { reject(e); return }

    const facade = {
      send: (text) => {
        if (socket.destroyed) throw Error('CDP WebSocket is closed')
        socket.write(buildWsFrame(0x1, text))
      },
      close: () => { try { socket.destroy() } catch {} },
      onmessage: null,
      onclose: null,
      onerror: null,
    }
    let buffer = Buffer.alloc(0)
    let fragChunks = []
    let fragOpcode = 0
    let fragBytes = 0
    let upgraded = false
    let settled = false
    const fail = (err) => {
      if (!settled) { settled = true; reject(err) }
      else facade.onerror?.(err)
    }
    const timer = setTimeout(() => {
      try { socket.destroy() } catch {}
      fail(Error('CDP WebSocket open timeout'))
    }, timeoutMs)
    const protocolError = (message) => {
      clearTimeout(timer)
      fail(Error(message))
      try { socket.destroy() } catch {}
    }

    const parseFrames = () => {
      for (;;) {
        if (buffer.length < 2) return
        const b0 = buffer[0], b1 = buffer[1]
        const fin = (b0 & 0x80) !== 0
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        // RFC 6455: servers must never mask frames sent to a client.
        if (masked) {
          protocolError('Masked CDP WebSocket frame')
          return
        }
        let len = b1 & 0x7f
        let off = 2
        if (len === 126) {
          if (buffer.length < 4) return
          len = buffer.readUInt16BE(2); off = 4
        } else if (len === 127) {
          if (buffer.length < 10) return
          const big = buffer.readBigUInt64BE(2)
          if (big > BigInt(MAX_WS_MESSAGE)) { protocolError('CDP WebSocket message too large'); return }
          len = Number(big); off = 10
        }
        if (opcode >= 0x8) {
          // RFC 6455: control frames must be unfragmented, carry <= 125 bytes,
          // and only opcodes 0x8/0x9/0xA are defined. Reject instead of
          // buffering/echoing oversized pings or close/pong payloads.
          if (opcode > 0xa || !fin || len > 125) {
            protocolError('Invalid CDP WebSocket control frame')
            return
          }
        } else if (opcode === 0x0 || opcode === 0x1 || opcode === 0x2) {
          // RFC 6455: continuations need an open fragmented message, and a new
          // data frame cannot start while another fragmented message is open.
          if (opcode === 0x0 && !fragOpcode) {
            protocolError('Unexpected CDP WebSocket continuation frame')
            return
          }
          if (opcode !== 0x0 && fragOpcode) {
            protocolError('Invalid CDP WebSocket frame: data frame while fragmented')
            return
          }
          const base = opcode === 0x0 ? fragBytes : 0
          if (len > MAX_WS_MESSAGE || base + len > MAX_WS_MESSAGE) {
            protocolError('CDP WebSocket message too large')
            return
          }
        } else {
          protocolError('Invalid CDP WebSocket opcode')
          return
        }
        if (buffer.length < off + len) return
        const payload = Buffer.from(buffer.subarray(off, off + len))
        buffer = buffer.subarray(off + len)
        if (opcode === 0x8) { // close
          try { socket.end(buildWsFrame(0x8, Buffer.alloc(0))) } catch {}
          socket.destroy()
          return
        }
        if (opcode === 0x9) { // ping
          try { socket.write(buildWsFrame(0xa, payload)) } catch {}
          continue
        }
        if (opcode === 0x1 || opcode === 0x2) {
          if (fin) {
            if (opcode === 0x1) facade.onmessage?.({ data: payload.toString('utf8') })
          } else {
            fragOpcode = opcode
            fragChunks = [payload]
            fragBytes = payload.length
          }
          continue
        }
        if (opcode === 0x0) {
          fragChunks.push(payload)
          fragBytes += payload.length
          if (fin) {
            const full = Buffer.concat(fragChunks)
            const op = fragOpcode
            fragChunks = []
            fragOpcode = 0
            fragBytes = 0
            if (op === 0x1) facade.onmessage?.({ data: full.toString('utf8') })
          }
        }
      }
    }

    const onConnect = () => {
      socket.write(buildUpgradeRequest(u, key))
    }
    if (secure) socket.on('secureConnect', onConnect)
    else socket.on('connect', onConnect)
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (!upgraded) {
        const end = buffer.indexOf('\r\n\r\n')
        if (end < 0) {
          if (buffer.length > MAX_WS_HEADER) protocolError('CDP WebSocket upgrade header too large')
          return
        }
        if (end > MAX_WS_HEADER) { protocolError('CDP WebSocket upgrade header too large'); return }
        const head = buffer.subarray(0, end).toString('latin1')
        buffer = buffer.subarray(end + 4)
        const parsed = parseUpgradeResponse(head, key)
        if (parsed.error) {
          clearTimeout(timer)
          fail(Error(parsed.error))
          try { socket.destroy() } catch {}
          return
        }
        upgraded = true
        clearTimeout(timer)
        if (!settled) { settled = true; resolve(facade) }
      }
      parseFrames()
    })
    socket.on('error', (err) => { clearTimeout(timer); fail(err) })
    socket.on('close', () => {
      clearTimeout(timer)
      if (!settled) fail(Error('CDP WebSocket closed before open'))
      else facade.onclose?.()
    })
  })
}
