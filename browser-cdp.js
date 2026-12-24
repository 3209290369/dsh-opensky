// Optional Chromium DevTools Protocol (CDP) browser lane for dsh-opensky.
//
// The lane is strictly opt-in: it only attaches when the user already started
// Chrome/Edge with a remote-debugging port (default 127.0.0.1:9222). It never
// launches a browser and never opens, closes or switches tabs. It only attaches
// to the page target whose title matches the foreground browser window, so an
// existing tab is never hijacked while the user is working in another window.
//
// All browser actions are DOM-first and go through the page's CDP session
// (Runtime.evaluate + Input.dispatchMouseEvent/dispatchKeyEvent/insertText),
// which does not move the real OS pointer or steal keyboard focus. If the page
// is a canvas/WebGL app, has no useful DOM, or no debugging port is available,
// callers fall back to the existing UIA + screenshot lane transparently.
import net from 'node:net'
import tls from 'node:tls'
import { createHash, randomBytes } from 'node:crypto'
import { normalizeShortcut } from './commands.js'
import { isSafePasswordKey } from './policy.js'

const DEFAULT_ENDPOINT = 'http://127.0.0.1:9222'
const TITLE_RE = /\b(google chrome|microsoft edge|chromium|brave)\b/i
const REF_RE = /^[A-Za-z0-9_]+$/
const MAX_WS_HEADER = 64 * 1024
const MAX_WS_MESSAGE = 64 * 1024 * 1024
export const BROWSER_SCROLL_LIMIT = 3000

function normText(value) {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function browserTitleHint(title) {
  return TITLE_RE.test(String(title ?? ''))
}

// Pick the page target that corresponds to the foreground browser window title.
// Targets not matching the foreground title are deliberately ignored.
export function matchPageTarget(targets, foregroundTitle) {
  const fg = normText(foregroundTitle)
  if (!fg || !Array.isArray(targets)) return null
  const pages = targets.filter((t) =>
    t && t.type === 'page' && t.webSocketDebuggerUrl &&
    !/^devtools:|^chrome-extension:|^chrome:\/\//i.test(String(t.url || '')))
  const matches = pages.filter((t) => {
    const title = normText(t.title)
    return title.length >= 2 && fg.includes(title)
  })
  if (!matches.length) return null
  matches.sort((a, b) => String(b.title).length - String(a.title).length)
  return matches[0]
}

// ---- minimal WebSocket support (global WebSocket when present, RFC6455 fallback) ----

function wrapNativeWebSocket(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let ws
    try { ws = new globalThis.WebSocket(url) } catch (e) { reject(e); return }
    let settled = false
    let timer = null
    const settleReject = (err) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(err)
    }
    const facade = {
      send: (text) => ws.send(text),
      close: () => { try { ws.close() } catch {} },
      onmessage: null,
      onclose: null,
      onerror: null,
    }
    timer = setTimeout(() => {
      try { ws.close() } catch {}
      settleReject(Error('CDP WebSocket open timeout'))
    }, timeoutMs)
    ws.onopen = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(facade)
    }
    ws.onmessage = (ev) => {
      let data = ev?.data
      if (typeof data !== 'string') {
        // Native WebSocket may deliver a Blob (browser/undici); Blob.text() is
        // async, so convert first and forward after it resolves.
        if (data && typeof data.text === 'function') {
          data.text().then((text) => facade.onmessage?.({ data: String(text) })).catch(() => {})
          return
        }
        try { data = Buffer.from(data).toString('utf8') } catch { data = String(data) }
      }
      facade.onmessage?.({ data })
    }
    ws.onerror = (ev) => {
      const msg = ev?.message || ev?.error?.message || 'CDP WebSocket error'
      if (!settled) settleReject(Error(msg))
      else if (ws.readyState === 1) facade.onerror?.(Error(msg))
    }
    ws.onclose = () => {
      if (!settled) settleReject(Error('CDP WebSocket closed before open'))
      else facade.onclose?.()
    }
  })
}

function buildWsFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8')
  const len = data.length
  let header
  if (len < 126) {
    header = Buffer.alloc(2)
    header[1] = 0x80 | len
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[1] = 0x80 | 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[1] = 0x80 | 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  header[0] = 0x80 | (opcode & 0x0f)
  const mask = randomBytes(4)
  const masked = Buffer.allocUnsafe(len)
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3]
  return Buffer.concat([header, mask, masked])
}

function tinyWebSocket(rawUrl, timeoutMs) {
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
      const path = (u.pathname || '/') + (u.search || '')
      const req =
        `GET ${path} HTTP/1.1\r\n` +
        `Host: ${u.host}\r\n` +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${key}\r\n` +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      socket.write(req)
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
        const status = head.split('\r\n')[0]
        if (!/^HTTP\/1\.1 101\b/i.test(status)) {
          clearTimeout(timer)
          fail(Error('CDP WebSocket upgrade failed: ' + status))
          try { socket.destroy() } catch {}
          return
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
          clearTimeout(timer)
          fail(Error('CDP WebSocket upgrade failed: invalid Sec-WebSocket-Accept'))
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

export async function openWebSocket(wsUrl, timeoutMs = 1800) {
  if (typeof globalThis.WebSocket === 'function') return wrapNativeWebSocket(wsUrl, timeoutMs)
  return tinyWebSocket(wsUrl, timeoutMs)
}

class CDPConnection {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.closed = false
    socket.onmessage = (ev) => {
      let msg
      try { msg = JSON.parse(String(ev?.data ?? '')) } catch { return }
      if (msg.id != null && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) p.reject(Error(msg.error.message || JSON.stringify(msg.error)))
        else p.resolve(msg.result ?? {})
      }
    }
    socket.onclose = () => this.failAll(Error('CDP connection closed'))
    socket.onerror = (err) => { /* close handler reports it */ }
  }

  failAll(err) {
    if (this.closed) return
    this.closed = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  send(method, params = {}, timeoutMs = 3000) {
    if (this.closed) return Promise.reject(Error('CDP connection is closed'))
    const id = this.nextId++
    const payload = JSON.stringify({ id, method, params })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(Error(`CDP timeout: ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try { this.socket.send(payload) } catch (e) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(e)
      }
    })
  }

  close() {
    this.failAll(Error('CDP connection closed'))
    try { this.socket.close() } catch {}
  }
}

// ---- in-page DOM helpers (all run inside the active tab) ----

// A field can be sensitive even when its type is not "password": a "show
// password" toggle switches type to text, and OTP / card verification inputs
// use type=text with hints like "验证码" or autocomplete="one-time-code".
// Keep this check consistent across observe, ref focus/type, and get_state.
const DOM_SENSITIVE_HELPER = String.raw`
  const deepActiveElement = () => {
    let el = document.activeElement;
    for (let depth = 0; el && el.shadowRoot && el.shadowRoot.activeElement && depth < 16; depth++) {
      const inner = el.shadowRoot.activeElement;
      if (inner === el) break;
      el = inner;
    }
    return el;
  };
  const domTextEntry = (el) => {
    if (!el) return false;
    const tag = String(el.tagName || '').toLowerCase();
    const type = String(el.type || '').toLowerCase();
    const role = String((el.getAttribute && el.getAttribute('role')) || '').toLowerCase();
    const ceAttr = el.getAttribute ? el.getAttribute('contenteditable') : null;
    const ce = el.isContentEditable === true || (ceAttr !== null && ceAttr !== undefined && /^(?:|true|plaintext-only)$/i.test(String(ceAttr).trim()));
    if (ce || tag === 'textarea' || role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'password') return true;
    return tag === 'input' && !['button','submit','reset','checkbox','radio','range','file','image','hidden','color'].includes(type);
  };
  const domFieldSensitive = (el) => {
    // Only editable text entries can be sensitive fields. A button/link whose
    // id/title mentions "password" (e.g. a "show password" toggle) must stay a
    // normal clickable/activatable control, not be hidden as a password box.
    if (!domTextEntry(el)) return false;
    const type = String(el.type || '').toLowerCase();
    const role = String((el.getAttribute && el.getAttribute('role')) || '').toLowerCase();
    const ac = String((el.getAttribute && el.getAttribute('autocomplete')) || '').toLowerCase();
    const attr = (n) => String((el.getAttribute && el.getAttribute(n)) || '');
    // A field can be named by an external <label for>, aria-labelledby or
    // aria-describedby instead of its own attributes/placeholder. Collect that
    // visible text too so "show password" text inputs / OTP boxes with a
    // separate "密码" label are still recognised as sensitive before typing.
    let nearby = '';
    try {
      if (el.labels && el.labels.length) {
        nearby += ' ' + Array.from(el.labels).map((l) => (l && (l.innerText || l.textContent)) || '').join(' ');
      }
      const byIds = (attr('aria-labelledby') + ' ' + attr('aria-describedby')).split(/\s+/).filter(Boolean);
      let root = null;
      try { root = el.getRootNode ? el.getRootNode() : null; } catch (e) {}
      for (const id of byIds) {
        const n = (root && typeof root.getElementById === 'function' ? root.getElementById(id) : null) || document.getElementById(id);
        if (n) nearby += ' ' + (n.innerText || n.textContent || '');
      }
    } catch (e) {}
    const hint = [attr('aria-label'), attr('placeholder'), attr('name'), attr('title'), typeof el.id === 'string' ? el.id : '', nearby].filter(Boolean).join(' ');
    if (type === 'password' || /password|securetext|axsecure/.test(role)) return true;
    if (/password|one-time-code|cc-number|cc-csc/.test(ac)) return true;
    return /(?:password|passwd|pwd|passcode|pin(?![a-z0-9_])|pw(?![a-z0-9_])|otp)(?![a-z])|密码|密碼|口令|验证码|校验码|动态码|安全码|cvv|cvc|one[- ]?time|(?:verification|security)[- ]?code|card\s*number|credit\s*card|debit\s*card|银行卡|信用卡|卡号/i.test(hint);
  };
`

// In-page editing helpers shared by typeActive() and typeRef(). All mutation
// and the final focus/sensitivity checks run in the same page task.
// - domInsertSelectionText() preserves the current caret/selection for
//   typeActive(), refuses non-text input types when execCommand cannot insert,
//   and enforces maxlength on its manual fallback.
// - domReplaceEditable() implements typeRef()'s replace semantics after
//   validating non-text input types without mutating the field.
const DOM_EDIT_HELPER = String.raw`
  const domInputType = (el) => String((el && el.type) || 'text').toLowerCase();
  const domIsTextField = (el) => {
    const tag = String((el && el.tagName) || '').toLowerCase();
    if (tag === 'textarea') return true;
    if (tag !== 'input') return false;
    return ['text', 'search', 'email', 'url', 'tel', 'password'].includes(domInputType(el));
  };
  const domSetNativeValue = (el, value) => {
    const tag = String((el && el.tagName) || '').toLowerCase();
    let proto = null;
    try {
      if (tag === 'textarea') proto = typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement.prototype : null;
      else if (tag === 'input') proto = typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null;
    } catch (e) {}
    let done = false;
    try {
      const desc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) { desc.set.call(el, value); done = true; }
    } catch (e) {}
    if (!done) {
      try { el.value = value; done = true; } catch (e) { return false; }
    }
    return true;
  };
  const domEmitInput = (el, data) => {
    try { el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: data })); }
    catch (e) {
      try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (e2) {}
    }
  };
  const domMaxLength = (el) => {
    let n = Number(el && el.maxLength);
    return Number.isFinite(n) && n >= 0 ? n : -1;
  };
  const domInsertContent = (el, wanted) => {
    try {
      const sel = typeof getSelection === 'function' ? getSelection() : null;
      if (!sel) return false;
      let range = sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null;
      let inside = false;
      try {
        inside = !!(range && typeof el.contains === 'function' &&
          el.contains(range.startContainer) && el.contains(range.endContainer));
      } catch (e) {}
      if (!inside) {
        range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
      }
      range.deleteContents();
      const node = document.createTextNode(wanted);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      domEmitInput(el, wanted);
      return true;
    } catch (e) { return false; }
  };
  const domInsertSelectionText = (el, wanted) => {
    const tag = String((el && el.tagName) || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
      // Number/date/time inputs expose no selectionStart; never guess and
      // overwrite them with a raw value assignment (invalid text clears them).
      if (!domIsTextField(el) || typeof el.selectionStart !== 'number') return false;
      const before = String(el.value == null ? '' : el.value);
      const start = Math.max(0, Math.min(before.length, el.selectionStart));
      const rawEnd = typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
      const end = Math.max(start, Math.min(before.length, rawEnd));
      let data = String(wanted);
      const max = domMaxLength(el);
      if (max >= 0) {
        const room = max - (before.length - (end - start));
        if (room <= 0) return true;
        if (data.length > room) data = data.slice(0, room);
      }
      const next = before.slice(0, start) + data + before.slice(end);
      if (!domSetNativeValue(el, next)) return false;
      const pos = start + data.length;
      try { el.setSelectionRange(pos, pos); } catch (e) {}
      domEmitInput(el, data);
      return true;
    }
    if (el && el.isContentEditable) return domInsertContent(el, wanted);
    return false;
  };
  const domReplaceEditable = (el, wanted) => {
    const tag = String((el && el.tagName) || '').toLowerCase();
    const text = String(wanted == null ? '' : wanted);
    if (tag === 'input' || tag === 'textarea') {
      if (!domIsTextField(el) && text) {
        // Validate non-text controls on a detached probe before touching the
        // real field, so an invalid value cannot wipe the existing number/date.
        let valid = false;
        try {
          if (typeof document.createElement === 'function') {
            const probe = document.createElement('input');
            probe.type = domInputType(el);
            probe.value = text;
            valid = String(probe.value) === text;
          }
        } catch (e) { valid = false; }
        if (!valid) return false;
      }
      let final = text;
      const max = domMaxLength(el);
      if (domIsTextField(el) && max >= 0 && final.length > max) final = final.slice(0, max);
      if (!domSetNativeValue(el, final)) return false;
      const pos = String(el.value == null ? '' : el.value).length;
      try { el.setSelectionRange(pos, pos); } catch (e) {}
      domEmitInput(el, final);
      return true;
    }
    if (el && el.isContentEditable) {
      try {
        if (typeof document.execCommand === 'function') {
          const range = document.createRange();
          range.selectNodeContents(el);
          const sel = typeof getSelection === 'function' ? getSelection() : null;
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
            const cmd = text ? 'insertText' : 'delete';
            if (document.execCommand(cmd, false, text)) return true;
          }
        }
      } catch (e) {}
      try {
        while (el.firstChild) el.removeChild(el.firstChild);
        if (text) el.appendChild(document.createTextNode(text));
        const sel = typeof getSelection === 'function' ? getSelection() : null;
        if (sel && typeof document.createRange === 'function') {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        domEmitInput(el, text);
        return true;
      } catch (e) { return false; }
    }
    return false;
  };
`

function refInputExpression(ref, value) {
  return `(() => {
    ${DOM_SENSITIVE_HELPER}
    ${DOM_EDIT_HELPER}
    const wanted = ${JSON.stringify(value == null ? '' : String(value))};
    const el = document.querySelector('[data-dsh-ref="${ref}"]');
    if (!el || !el.isConnected) return { missing: true };
    if (domFieldSensitive(el)) return { sensitive: true };
    if (el.disabled || el.readOnly) return { readonly: true };
    const tag = String(el.tagName || '').toLowerCase();
    const type = (el.type || '').toLowerCase();
    const editable = !!(el.isContentEditable || tag === 'textarea' ||
      (tag === 'input' && !['button','submit','reset','checkbox','radio','range','file','image','color','hidden'].includes(type)) ||
      (el.getAttribute && el.getAttribute('role') === 'textbox'));
    if (!editable) return { ok: true, editable: false };
    try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch (e) {}
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    const active = deepActiveElement();
    if (active && active !== el && domFieldSensitive(active)) return { sensitive: true };
    if (!el.isConnected) return { missing: true };
    if (active !== el) return { ok: true, editable: true, active: false };
    if (domFieldSensitive(el)) return { sensitive: true };
    if (el.disabled || el.readOnly) return { readonly: true };
    if (!domReplaceEditable(el, wanted)) {
      return { ok: true, editable: true, active: true, insertFailed: true };
    }
    return { ok: true, editable: true, active: true, inserted: true };
  })()`
}

function shortcutGuardExpression(id) {
  return `(() => {
    ${DOM_SENSITIVE_HELPER}
    const el = deepActiveElement();
    if (el && domFieldSensitive(el)) return { sensitive: true };
    const id = ${JSON.stringify(id)};
    try {
      let store = window.__dshOpenskyKeyGuard;
      if (!store || typeof store !== 'object') {
        window.__dshOpenskyKeyGuard = {};
        store = window.__dshOpenskyKeyGuard;
      }
      if (store.current && typeof store.current.remove === 'function') {
        try { store.current.remove(); } catch (e) {}
      }
      const approved = el;
      const state = { blocked: null, timer: null, handler: null, remove: null };
      state.handler = (ev) => {
        try {
          const active = deepActiveElement();
          if (active && domFieldSensitive(active)) state.blocked = 'sensitive';
          else if (active !== approved) state.blocked = 'moved';
          if (state.blocked) {
            try { ev.preventDefault(); } catch (e) {}
            try { ev.stopImmediatePropagation(); } catch (e) {}
          }
        } catch (e) {}
      };
      window.addEventListener('keydown', state.handler, true);
      state.timer = setTimeout(() => { try { state.remove(); } catch (e) {} }, 5000);
      state.remove = () => {
        try { clearTimeout(state.timer); } catch (e) {}
        try { window.removeEventListener('keydown', state.handler, true); } catch (e) {}
      };
      store[id] = state;
      store.current = state;
      return { sensitive: false, guardId: id };
    } catch (e) {
      return { sensitive: false };
    }
  })()`
}

function shortcutGuardStatusExpression(id) {
  return `(() => {
    const store = window.__dshOpenskyKeyGuard;
    const st = store && typeof store === 'object' ? store[${JSON.stringify(id)}] : null;
    if (!st || typeof st !== 'object') return null;
    const blocked = st.blocked ? st.blocked : null;
    try { if (st && typeof st.remove === 'function') st.remove(); } catch (e) {}
    try {
      if (store) {
        delete store[${JSON.stringify(id)}];
        if (store.current === st) store.current = null;
      }
    } catch (e) {}
    return { blocked: blocked };
  })()`
}

function sensitiveFieldError(detail) {
  const err = Error(`SensitiveFieldRefused: ${detail}`)
  err.code = 'SENSITIVE_FIELD_REFUSED'
  return err
}

const OBSERVE_JS = (prefix, maxElements) => `(() => {
  const prefix = ${JSON.stringify(prefix)};
  const max = ${Number(maxElements) || 24};
  for (const old of document.querySelectorAll('[data-dsh-ref]')) old.removeAttribute('data-dsh-ref');
  const clean = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
${DOM_SENSITIVE_HELPER}
  const visible = (el) => {
    let r;
    try { r = el.getBoundingClientRect(); } catch (e) { return null; }
    if (!r || r.width < 4 || r.height < 4) return null;
    const cs = getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return null;
    return r;
  };
  const inView = (r) => r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  const labelText = (el) => {
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria;
    try {
      if (el.labels && el.labels.length) {
        const byLabel = clean(Array.from(el.labels).map((l) => (l && (l.innerText || l.textContent)) || '').join(' '));
        if (byLabel) return byLabel;
      }
    } catch (e) {}
    const by = clean(el.getAttribute('aria-labelledby'));
    if (by) {
      const parts = by.split(/\\s+/).map((id) => { const n = document.getElementById(id); return n ? clean(n.innerText || n.textContent) : ''; }).filter(Boolean);
      if (parts.length) return parts.join(' ');
    }
    const txt = clean(el.innerText || el.textContent || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '');
    if (txt) return txt;
    return clean(el.getAttribute('name') || el.id || '');
  };
  const roleOf = (el) => {
    const explicit = clean(el.getAttribute('role')).toLowerCase();
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const t = (el.type || 'text').toLowerCase();
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return tag;
  };
  const sel = 'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="textbox"],[role="searchbox"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="radio"],[role="combobox"],[contenteditable=""],[contenteditable="true"],[onclick],[tabindex]:not([tabindex="-1"])';
  const raw = [];
  const offscreen = [];
  const seen = new Set();
  for (const el of Array.from(document.querySelectorAll(sel))) {
    if (seen.has(el)) continue;
    seen.add(el);
    const r = visible(el);
    if (!r) continue;
    const role = roleOf(el);
    const tag = el.tagName.toLowerCase();
    const type = (el.type || '').toLowerCase();
    const sensitive = domFieldSensitive(el);
    const name = sensitive ? '[password field]' : labelText(el);
    if (!name) continue;
    const disabled = !!(el.disabled || el.getAttribute('aria-disabled') === 'true');
    if (disabled) continue;
    const item = { el, r, role, tag, type, sensitive, name: name.slice(0, 80) };
    if (inView(r)) {
      raw.push(item);
      if (raw.length >= 240) break;
    } else if (offscreen.length < 240) {
      offscreen.push(item);
    }
  }
  if (raw.length < 240 && offscreen.length) raw.push(...offscreen.slice(0, 240 - raw.length));
  const elements = [];
  let n = 0;
  for (const item of raw) {
    if (elements.length >= max) break;
    n += 1;
    const ref = prefix + n;
    try { item.el.setAttribute('data-dsh-ref', ref); } catch (e) { continue; }
    elements.push({
      ref,
      role: item.role,
      tag: item.tag,
      name: item.name,
      sensitive: item.sensitive,
      focused: document.activeElement === item.el,
      inView: inView(item.r),
      value: item.sensitive ? '' : clean(item.el.value || '').slice(0, 60),
      x: Math.round(item.r.left + item.r.width / 2),
      y: Math.round(item.r.top + item.r.height / 2),
    });
    if (n >= 60) break;
  }
  const bodyText = clean(document.body ? (document.body.innerText || document.body.textContent || '') : '').slice(0, 2400);
  return {
    ok: true, title: document.title, url: location.href,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1, scrollX: Math.round(scrollX), scrollY: Math.round(scrollY) },
    elements, text: bodyText, interactiveCount: raw.length,
  };
})()`

function buildKeyDef(chord) {
  const parts = normalizeShortcut(chord).split('+')
  // Keep empty components: filtering them would silently turn malformed
  // chords like "ctrl++a" or "+delete" into valid ctrl+a / delete shortcuts.
  if (!parts.length || parts.some((p) => !p)) return null
  let modifiers = 0
  const mods = new Set()
  for (const p of parts.slice(0, -1)) {
    if (p === 'ctrl' || p === 'primary') { modifiers |= 2; mods.add('ctrl') }
    else if (p === 'alt') { modifiers |= 1; mods.add('alt') }
    else if (p === 'shift') { modifiers |= 8; mods.add('shift') }
    else if (p === 'meta' || p === 'win') { modifiers |= 4; mods.add('meta') }
    else return null
  }
  const key = parts[parts.length - 1]
  const named = {
    enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r', raw: true },
    tab: { key: 'Tab', code: 'Tab', vk: 9, raw: true },
    escape: { key: 'Escape', code: 'Escape', vk: 27, raw: true },
    backspace: { key: 'Backspace', code: 'Backspace', vk: 8, raw: true },
    delete: { key: 'Delete', code: 'Delete', vk: 46, raw: true },
    space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
    left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37, raw: true },
    up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38, raw: true },
    right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39, raw: true },
    down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40, raw: true },
    home: { key: 'Home', code: 'Home', vk: 36, raw: true },
    end: { key: 'End', code: 'End', vk: 35, raw: true },
    pageup: { key: 'PageUp', code: 'PageUp', vk: 33, raw: true },
    pagedown: { key: 'PageDown', code: 'PageDown', vk: 34, raw: true },
  }
  let def = named[key]
  if (!def) {
    if (/^[a-z]$/.test(key)) {
      const upper = mods.has('shift')
      def = { key: upper ? key.toUpperCase() : key, code: 'Key' + key.toUpperCase(), vk: key.toUpperCase().charCodeAt(0), text: upper ? key.toUpperCase() : key }
    } else if (/^[0-9]$/.test(key)) {
      const shifted = ')!@#$%^&*('['0123456789'.indexOf(key)]
      const up = mods.has('shift')
      def = { key: up ? shifted : key, code: 'Digit' + key, vk: key.charCodeAt(0), text: up ? shifted : key }
    } else if (key === ',') { const up = mods.has('shift'); def = { key: up ? '<' : ',', code: 'Comma', vk: 188, text: up ? '<' : ',' } }
    else if (key === '.') { const up = mods.has('shift'); def = { key: up ? '>' : '.', code: 'Period', vk: 190, text: up ? '>' : '.' } }
    else if (key === '/') { const up = mods.has('shift'); def = { key: up ? '?' : '/', code: 'Slash', vk: 191, text: up ? '?' : '/' } }
    else if (key === '-') { const up = mods.has('shift'); def = { key: up ? '_' : '-', code: 'Minus', vk: 189, text: up ? '_' : '-' } }
    else if (key === '=') { const up = mods.has('shift'); def = { key: up ? '+' : '=', code: 'Equal', vk: 187, text: up ? '+' : '=' } }
    else return null
  }
  return { ...def, modifiers }
}

// Browser chrome shortcuts must be handled by the OS keyboard lane, not the page.
function isBrowserChromeChord(chord) {
  const s = normalizeShortcut(chord).replace(/(^|\+)primary(?=\+|$)/g, '$1ctrl')
  // Window-level keys: CDP only reaches the page renderer, so these must stay
  // on the OS keyboard lane or Chrome/Edge/Firefox will never see them.
  if (/^(?:win|meta)\+/.test(s)) return true
  if (/^alt\+(?:f4|f|e|v|space|tab|left|right|home|d|shift\+tab)$/.test(s)) return true
  // Browser chrome shortcuts: Ctrl+(Shift+)PageUp/PageDown switch or move tabs.
  if (/^ctrl\+(?:l|t|w|n|shift\+t|shift\+w|shift\+n|r|shift\+r|tab|shift\+tab|f|k|d|h|j|p|s|u|g|o|0|shift\+o|shift\+b|shift\+s|shift\+p|shift\+i|shift\+k|shift\+m|shift\+delete|1|2|3|4|5|6|7|8|9|shift\+c|shift\+j|f4|(?:shift\+)?pageup|(?:shift\+)?pagedown|shift\+escape)$/.test(s)) return true
  if (/^ctrl\+(?:shift\+)?[+=-]$/.test(s)) return true
  if (/^(?:f1|f3|f5|f6|f7|f10|f11|f12)$/.test(s)) return true
  return false
}

export class BrowserCDP {
  constructor({
    endpoint = process.env.DSH_OPENSKY_CDP_URL || DEFAULT_ENDPOINT,
    now = () => performance.now(),
    obsTtl = 8000,
    maxElements = 24,
    fetchImpl = globalThis.fetch?.bind(globalThis),
    openSocket = openWebSocket,
    log = null,
    disabled = process.env.DSH_OPENSKY_CDP === '0',
  } = {}) {
    this.enabled = !disabled
    this.endpoint = String(endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '')
    if (!/^https?:\/\//i.test(this.endpoint)) this.endpoint = 'http://' + this.endpoint
    this.now = now
    this.obsTtl = obsTtl
    this.maxElements = maxElements
    this.fetchImpl = fetchImpl
    this.openSocket = openSocket
    this.log = log
    this.conn = null
    this.attached = null
    this.obs = null
    this.obsSeq = 0
    this.pages = []
    this.pagesAt = -Infinity
    this.unavailableUntil = 0
    this.lastUnavailable = ''
    this.connecting = null
    this.connectingKey = ''
    this.closed = false
  }

  diag(entry) {
    if (typeof this.log === 'function') { try { this.log(entry) } catch {} }
  }

  get active() {
    return !!(this.enabled && this.conn && !this.conn.closed && this.attached)
  }

  async listPages({ fresh = false, timeoutMs = 700 } = {}) {
    if (!fresh && this.now() - this.pagesAt < 900) return this.pages
    if (typeof this.fetchImpl !== 'function') throw Error('fetch is unavailable')
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await this.fetchImpl(this.endpoint + '/json/list', { signal: ctrl.signal })
      if (!res?.ok) throw Error(`CDP /json/list HTTP ${res?.status ?? 'error'}`)
      const data = await res.json()
      this.pages = (Array.isArray(data) ? data : []).filter((t) =>
        t && t.type === 'page' && t.webSocketDebuggerUrl && t.id && t.title)
      this.pagesAt = this.now()
      return this.pages
    } finally {
      clearTimeout(timer)
    }
  }

  // Attach to the page target matching the foreground browser window. Returns
  // null (and remembers a short negative cache) when CDP is unavailable or the
  // foreground window is not a Chromium page we can match safely.
  async attachForForeground(fg, { fresh = false } = {}) {
    if (!this.enabled || this.closed) return null
    if (!fg || !browserTitleHint(fg.title)) return null
    if (this.conn?.closed) this.closeConnection()
    if (this.conn && this.attached && !fresh) {
      const sameHwnd = String(this.attached.hwnd) === String(fg.hwnd)
      // A cached attachment must still be the visible page in this window.
      // Two tabs can share the same title (and hence the same window title);
      // reusing by hwnd/title alone would send clicks to a background tab.
      const stillVisible = async () => {
        try {
          const st = await this.rawEvaluate('({ vis: document.visibilityState, title: document.title, href: location.href })', { timeoutMs: 1200 })
          if (!st || typeof st !== 'object' || st.vis !== 'visible') return false
          if (typeof st.title !== 'string' || st.title !== String(this.attached.pageTitle || this.attached.title || '')) return false
          if (this.attached.url && (typeof st.href !== 'string' || st.href !== String(this.attached.url))) return false
          return true
        } catch {
          return false
        }
      }
      if (sameHwnd) {
        if (this.attached.fgTitle === fg.title) {
          if (await stillVisible()) return this.attached
        } else {
          const still = matchPageTarget([{
            type: 'page', id: this.attached.id, title: this.attached.pageTitle || this.attached.title,
            webSocketDebuggerUrl: this.attached.wsUrl, url: this.attached.url,
          }], fg.title)
          // Only reuse with a title match when it is still the SAME foreground
          // window (hwnd equal as strings) and the page is still the visible one.
          if (still && this.now() - this.attached.at < 6000 && await stillVisible()) {
            this.attached.hwnd = fg.hwnd
            this.attached.fgTitle = fg.title
            this.attached.fg = fg
            return this.attached
          }
        }
        // Cached page was hidden/replaced or its socket is stale: reconnect and
        // let the normal target matching / visibility disambiguation run.
        this.closeConnection()
      }
    }
    if (!this.conn && this.now() < this.unavailableUntil) return null
    const key = `${fg.hwnd ?? ''}|${fg.title ?? ''}|${Array.isArray(fg.rect) ? fg.rect.join(',') : ''}`
    if (this.connecting) {
      // A concurrent attach for the same foreground can share the in-flight
      // work. A different window must never receive the first window's result.
      if (this.connectingKey === key) return this.connecting
      try { await this.connecting } catch {}
      if (this.closed) return null
      return this.attachForForeground(fg, { fresh })
    }
    const task = (async () => {
      let pages
      try {
        const staleAttach = this.attached && this.attached.fgTitle !== fg.title
        pages = await this.listPages({ fresh: fresh || !!staleAttach })
      } catch (e) {
        this.unavailableUntil = this.now() + 5000
        this.lastUnavailable = e?.message || String(e)
        return null
      }
      if (this.closed) return null
      let candidates = []
      const seen = new Set()
      for (const p of pages) {
        const m = matchPageTarget([p], fg.title)
        if (m && !seen.has(m.id)) { seen.add(m.id); candidates.push(m) }
      }
      if (!candidates.length) {
        this.unavailableUntil = this.now() + 1500
        this.lastUnavailable = 'no page target matches the foreground window title'
        return null
      }
      candidates.sort((a, b) => String(b.title).length - String(a.title).length)
      for (const target of candidates) {
        if (this.closed) return null
        try {
          if (this.conn && (this.attached?.id !== target.id || this.attached?.wsUrl !== target.webSocketDebuggerUrl)) {
            this.closeConnection()
          }
          if (!this.conn) {
            const socket = await this.openSocket(target.webSocketDebuggerUrl, 1800)
            if (this.closed) {
              try { socket.close?.() } catch {}
              return null
            }
            this.conn = new CDPConnection(socket)
          }
          // Always confirm this target is the visible foreground page. A
          // single title-substring match can still be a background tab; and
          // several tabs/windows can share a title (e.g. two 豆包 tabs in one
          // Chrome window). If it cannot be disambiguated, fail closed instead
          // of attaching to an arbitrary or hidden tab.
          let geo = null
          try {
            geo = await this.rawEvaluate('({ sx: window.screenX, sy: window.screenY, ow: window.outerWidth, oh: window.outerHeight, ix: window.screenLeft, iy: window.screenTop, vis: document.visibilityState })')
          } catch {}
          if (!geo || typeof geo !== 'object' || geo.vis === 'hidden' || geo.vis === 'prerender') { this.closeConnection(); continue }
          if (candidates.length > 1) {
            // A visible tab alone is not enough to tell two same-title browser
            // windows apart: without the foreground window geometry we cannot
            // know which one the user is looking at, so stay unattached
            // instead of acting on the first arbitrary tab.
            if (!Array.isArray(fg.rect)) { this.closeConnection(); continue }
            if (!(geo.ow > 80 && geo.oh > 80)) { this.closeConnection(); continue }
            const sx = fg.rect[2] / geo.ow
            const sy = fg.rect[3] / geo.oh
            const dx = Math.abs((geo.sx ?? geo.ix ?? 0) * sx - fg.rect[0])
            const dy = Math.abs((geo.sy ?? geo.iy ?? 0) * sy - fg.rect[1])
            if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx > 120 || dy > 120) {
              // Drop this rejected socket AND any previous attachment: leaving
              // the old conn/attached alive would let the next non-fresh call
              // reuse a target that this fresh disambiguation just rejected.
              this.closeConnection()
              continue // wrong browser window/tab; try the next same-title target
            }
          }
          if (this.closed) {
            this.closeConnection()
            return null
          }
          this.attached = {
            id: target.id, title: target.title, pageTitle: target.title, url: target.url,
            wsUrl: target.webSocketDebuggerUrl, hwnd: fg.hwnd, pid: fg.pid ?? null,
            fgTitle: fg.title, fg, at: this.now(),
          }
          this.unavailableUntil = 0
          this.lastUnavailable = ''
          this.diag({ type: 'cdp-attach', title: target.title, url: target.url })
          return this.attached
        } catch (e) {
          this.closeConnection()
          this.lastUnavailable = e?.message || String(e)
        }
      }
      this.unavailableUntil = this.now() + 3000
      return null
    })()
    this.connecting = task
    this.connectingKey = key
    const clear = () => {
      if (this.connecting === task) {
        this.connecting = null
        this.connectingKey = ''
      }
    }
    task.then(clear, clear)
    return task
  }

  async cdp(method, params = {}, timeoutMs = 3000) {
    if (!this.conn || this.conn.closed) throw Error('BrowserCDP is not attached')
    return this.conn.send(method, params, timeoutMs)
  }

  async rawEvaluate(expression, { timeoutMs = 2500 } = {}) {
    const out = await this.cdp('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    }, timeoutMs)
    if (out?.exceptionDetails) {
      const desc = out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'page evaluation failed'
      throw Error(desc)
    }
    return out?.result?.value
  }

  async evaluate(expression, opts) {
    if (!this.conn || this.conn.closed) throw Error('BrowserCDP is not attached')
    return this.rawEvaluate(expression, opts)
  }

  closeConnection() {
    if (this.conn) { try { this.conn.close() } catch {} }
    this.conn = null
    this.attached = null
    this.obs = null
  }

  invalidate() {
    this.obs = null
  }

  async observe(fg, { fresh = true, observationId = null } = {}) {
    // A fresh observation request supersedes the previous DOM snapshot
    // immediately. If attach/scan fails midway, old refs must not survive and
    // be silently reused by ensureObserved()/findRefByText() on this new screen.
    if (fresh) this.obs = null
    const att = await this.attachForForeground(fg, { fresh })
    if (!att) return null
    if (!fresh && this.obs && this.now() - this.obs.at < this.obsTtl && this.obs.targetId === att.id &&
        (!observationId || this.obs.screenObsId === observationId)) {
      return { ...this.obs.page, obsId: this.obs.id }
    }
    this.obsSeq += 1
    const scan = `${this.obsSeq}_`
    const prefix = `b${scan}`
    let page
    try {
      page = await this.rawEvaluate(OBSERVE_JS(prefix, this.maxElements), { timeoutMs: 2800 })
    } catch (e) {
      this.diag({ type: 'cdp-observe-error', error: e?.message || String(e) })
      this.closeConnection()
      this.unavailableUntil = this.now() + 2000
      return null
    }
    if (!page || !page.ok) return null
    const refs = new Map()
    for (const el of page.elements || []) refs.set(el.ref, el)
    this.obs = {
      id: `cdp_${this.obsSeq}_${Math.floor(this.now())}`,
      at: this.now(),
      prefix,
      targetId: att.id,
      url: page.url || att.url,
      title: page.title || att.title,
      page,
      refs,
      fgTitle: fg.title,
      screenObsId: observationId || null,
      screenObsAt: observationId ? this.now() : null,
    }
    this.diag({
      type: 'cdp-observe', title: page.title, url: page.url,
      elements: (page.elements || []).length, textLen: (page.text || '').length,
    })
    return { ...page, obsId: this.obs.id }
  }

  // Current saved DOM observation; optionally refresh it by observing first.
  current(fg) {
    if (!this.obs) return null
    if (this.now() - this.obs.at > this.obsTtl) { this.obs = null; return null }
    if (fg && this.attached) {
      if (fg.hwnd != null && this.attached.hwnd != null && String(fg.hwnd) !== String(this.attached.hwnd)) return null
      if (fg.title !== this.attached.fgTitle) return null
    }
    return this.obs
  }

  async ensureObserved(fg) {
    let obs = this.current(fg)
    if (!obs) await this.observe(fg, { fresh: true })
    return this.current(fg)
  }

  resolveRef(ref, { screenObsId = null } = {}) {
    const r = String(ref ?? '').trim()
    if (!r || !REF_RE.test(r)) throw Error(`StaleObservation: invalid browser ref "${r.slice(0, 30)}"`)
    const obs = this.current()
    if (!obs) throw Error('StaleObservation: no active browser observation. Use a ref from the latest Browser DOM list.')
    if (screenObsId && obs.screenObsId !== screenObsId) {
      throw Error(`StaleObservation: browser ref "${r}" belongs to observation ${obs.screenObsId || 'unknown'}, not ${screenObsId}.`)
    }
    const item = obs.refs.get(r)
    if (!item) throw Error(`StaleObservation: browser ref "${r}" is not in the latest Browser DOM list.`)
    return { obs, item }
  }

  findRefByText(text, { role = '', editableOnly = false } = {}) {
    const obs = this.current()
    if (!obs) return null
    const wanted = normText(text)
    if (!wanted) return null
    const wantRole = normText(role)
    const items = (obs.page?.elements || []).filter((it) => {
      if (wantRole && normText(it.role) !== wantRole) return false
      if (!editableOnly) return true
      // Replaying a recorded browser text field must never resolve to a button
      // or link that merely shares the same label.
      const tag = String(it.tag || '').toLowerCase()
      const type = String(it.type || '').toLowerCase()
      if (it.role === 'textbox' || it.role === 'searchbox') return tag !== 'select'
      return (tag === 'textarea' || (tag === 'input' &&
        !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'file', 'image', 'color', 'hidden'].includes(type))) && it.role !== 'combobox'
    })
    const exact = items.filter((it) => normText(it.name) === wanted)
    const pool = exact.length ? exact : items.filter((it) => normText(it.name).includes(wanted))
    if (!pool.length) return null
    pool.sort((a, b) => {
      const ar = a.role === 'button' || a.role === 'link' ? 0 : 1
      const br = b.role === 'button' || b.role === 'link' ? 0 : 1
      return ar - br
    })
    return pool[0]
  }

  async _refRect(ref) {
    if (!REF_RE.test(ref)) throw Error('StaleObservation: invalid browser ref')
    const expr = `(() => {
      const el = document.querySelector('[data-dsh-ref="${ref}"]');
      if (!el || !el.isConnected) return { missing: true };
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return { disabled: true };
      let r = el.getBoundingClientRect();
      // Scroll whenever any part is outside the viewport (not only when fully
      // off-screen): a half-visible target's centre can sit behind a sticky
      // header or outside the page, so clicking the clamped edge point misses.
      if (r.width < 2 || r.height < 2 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) {
        try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (e) {}
        r = el.getBoundingClientRect();
      }
      const vx0 = Math.max(0, r.left), vy0 = Math.max(0, r.top);
      const vx1 = Math.min(innerWidth, r.right), vy1 = Math.min(innerHeight, r.bottom);
      const inView = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && vx1 > vx0 && vy1 > vy0;
      // Aim at the centre of the element's visible intersection: for an element
      // larger than the viewport this is guaranteed clickable, unlike its raw
      // geometric centre, which may lie off-screen.
      return { x: (vx0 + vx1) / 2, y: (vy0 + vy1) / 2, w: r.width, h: r.height, inView };
    })()`
    const r = await this.rawEvaluate(expr)
    if (!r || r.missing) throw Error(`StaleObservation: browser ref "${ref}" no longer exists in the page (the UI changed).`)
    if (r.disabled) throw Error(`Browser ref "${ref}" is disabled.`)
    if (!(r.w >= 2 && r.h >= 2) || !r.inView) {
      throw Error(`StaleObservation: browser ref "${ref}" is not visible in the viewport.`)
    }
    const vp = await this._viewport()
    const x = Math.max(1, Math.min(vp.width - 1, r.x))
    const y = Math.max(1, Math.min(vp.height - 1, r.y))
    return { x, y }
  }

  async _viewport() {
    const vp = await this.rawEvaluate('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1 })')
    return { width: Number(vp?.width) || 1280, height: Number(vp?.height) || 720, dpr: Number(vp?.dpr) || 1 }
  }

  async clickRef(ref, { button = 'left', count = 1, screenObsId = null } = {}) {
    this.resolveRef(ref, { screenObsId })
    const { x, y } = await this._refRect(ref)
    const bt = button === 'right' ? 'right' : button === 'middle' ? 'middle' : 'left'
    const buttons = bt === 'right' ? 2 : bt === 'middle' ? 4 : 1
    const clickCount = Math.max(1, Math.min(3, Number(count) || 1))
    const markAmbiguous = (e) => {
      const err = e instanceof Error ? e : Error(String(e))
      err.ambiguousInput = true
      return err
    }
    await this.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    for (let i = 1; i <= clickCount; i++) {
      try {
        await this.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: bt, buttons, clickCount: i })
        await this.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: bt, buttons: 0, clickCount: i })
      } catch (e) {
        // mousePressed may already have reached the page (or a prior click in
        // this double/triple sequence completed) before the timeout/disconnect.
        // Callers must inspect the screen instead of blindly clicking again.
        throw markAmbiguous(e)
      }
    }
    return { x, y }
  }

  async clickByText(text, { button = 'left', count = 1, role = '', screenObsId = null } = {}) {
    const item = this.findRefByText(text, { role })
    if (!item) return null
    await this.clickRef(item.ref, { button, count, screenObsId })
    return item
  }

  async typeRef(ref, text, { screenObsId = null } = {}) {
    if (!REF_RE.test(ref)) throw Error('StaleObservation: invalid browser ref')
    this.resolveRef(ref, { screenObsId })
    const value = text == null ? '' : String(text)
    let res
    try {
      // Focus, final sensitivity checks, replace/clear and insertion all run
      // inside one Runtime.evaluate task. A page timer or focus handler cannot
      // move focus to a password field between a check and a separate
      // Input.insertText / Backspace CDP command.
      res = await this.rawEvaluate(refInputExpression(ref, value))
    } catch (e) {
      // Focus/clear and insertion were one page task; if evaluate timed out or
      // the connection dropped, the text may already be in the page. Never let
      // a caller blindly retype through another lane.
      const err = e instanceof Error ? e : Error(String(e))
      err.ambiguousInput = true
      throw err
    }
    if (!res || res.missing) throw Error(`StaleObservation: browser ref "${ref}" no longer exists in the page (the UI changed).`)
    if (res.sensitive) throw sensitiveFieldError('password field is protected. Ask the user to type it.')
    if (res.readonly) throw Error(`Browser ref "${ref}" is read-only.`)
    if (res.editable === false) throw Error(`Browser ref "${ref}" is not an editable text field.`)
    if (res.active === false) throw Error(`Browser ref "${ref}" could not be focused (it may be hidden, covered or detached); nothing was typed.`)
    if (res.insertFailed) throw Error(`Browser ref "${ref}" could not be edited; nothing was typed.`)
    return true
  }

  // Type into the page's active editable element without moving the OS pointer.
  // Returns false when focus is not in an editable field (caller falls back to
  // the OS keyboard lane).
  async typeActive(text) {
    const value = text == null ? '' : String(text)
    let res
    try {
      res = await this.rawEvaluate(`(() => {
      ${DOM_SENSITIVE_HELPER}
      ${DOM_EDIT_HELPER}
      const el = deepActiveElement();
      if (!el) return { ok: false };
      if (domFieldSensitive(el)) return { sensitive: true };
      if (el.disabled || el.readOnly) return { ok: false };
      const tag = String(el.tagName || '').toLowerCase();
      const type = String(el.type || '').toLowerCase();
      const editable = !!(el.isContentEditable || tag === 'textarea' || (tag === 'input' && !['button','submit','reset','checkbox','radio','range','file','image','color','hidden'].includes(type)) || el.getAttribute('role') === 'textbox');
      if (!editable) return { ok: false };
      // Preserve the user's current caret/selection: the element is already
      // active, so typing must replace the selected range or insert at the
      // caret exactly like OS typing would. Do not jump to the end.
      try { el.focus({ preventScroll: true }); } catch (e) {}
      // focus() can run page handlers that move focus elsewhere (e.g. to a
      // password field). Re-check the actual active element after focusing.
      const active = deepActiveElement();
      if (active && active !== el && domFieldSensitive(active)) return { sensitive: true };
      if (!el.isConnected || active !== el) return { ok: false, focusMoved: true };
      if (domFieldSensitive(el)) return { sensitive: true };
      if (el.disabled || el.readOnly) return { ok: false };
      const wanted = ${JSON.stringify(value)};
      if (!wanted) return { ok: true, inserted: true };
      // Final focus/sensitivity checks and insertion run in the same page task,
      // so a page timer or focus handler cannot move focus to another field
      // between a check and a separate CDP Input.insertText command.
      const before = tag === 'input' || tag === 'textarea' ? String(el.value ?? '') : null;
      let inserted = false;
      try {
        if (typeof document.execCommand === 'function') {
          inserted = document.execCommand('insertText', false, wanted) === true;
        }
      } catch (e) { inserted = false; }
      if (!inserted && before !== null && String(el.value ?? '') !== before) inserted = true;
      if (!inserted) inserted = domInsertSelectionText(el, wanted);
      if (!inserted) return { ok: false, insertFailed: true };
      return { ok: true, inserted: true };
    })()`)
    } catch (e) {
      const err = e instanceof Error ? e : Error(String(e))
      // The check and edit are one evaluate. If it timed out or the connection
      // dropped, the text may already be in the page; never fall back to OS
      // typing and duplicate it.
      err.ambiguousInput = true
      throw err
    }
    if (res?.sensitive) throw sensitiveFieldError('password field is protected. Ask the user to type it.')
    if (res?.focusMoved) throw Error('Refused: focus moved to another element while focusing the browser input; nothing was typed.')
    if (res?.insertFailed) throw Error('Refused: the browser input could not be edited; nothing was typed.')
    return !!res?.ok
  }

  // Read-only DOM focus probe for get_state. Returns null when focus is only on
  // body/html or the query fails; never returns password field labels.
  async activeFocus({ timeoutMs = 1500 } = {}) {
    try {
      const res = await this.rawEvaluate(`(() => {
        ${DOM_SENSITIVE_HELPER}
        const clean = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
        const el = deepActiveElement();
        if (!el || el === document.body || el === document.documentElement) return null;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.type || '').toLowerCase();
        const role = String(el.getAttribute('role') || '');
        const editable = !!(el.isContentEditable || tag === 'textarea' || (tag === 'input' && !['button','submit','reset','checkbox','radio','range','file','image','color','hidden'].includes(type)) || role === 'textbox');
        const sensitive = domFieldSensitive(el);
        let cls = '';
        try { cls = clean(typeof el.className === 'string' ? el.className : ((el.getAttribute && el.getAttribute('class')) || '')); } catch (e) {}
        const rawLabel = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || el.getAttribute('title') || el.getAttribute('name') || (typeof el.id === 'string' ? el.id : '') || '';
        return {
          tag, type, role: clean(role), editable, sensitive,
          label: sensitive ? '' : clean(rawLabel).slice(0, 80),
          className: cls.slice(0, 120),
          contentEditable: !!el.isContentEditable,
          focusedByClass: cls.toLowerCase().includes('focus'),
        };
      })()`, { timeoutMs })
      if (!res || typeof res !== 'object') return null
      return res
    } catch { return null }
  }

  supportsShortcut(chord) {
    if (isBrowserChromeChord(chord)) return false
    return !!buildKeyDef(chord)
  }

  async pressShortcut(chord, { repeat = 1 } = {}) {
    if (isBrowserChromeChord(chord)) return false
    const def = buildKeyDef(chord)
    if (!def) return false
    const times = Math.max(1, Math.min(20, Number(repeat) || 1))
    // Ctrl/Alt/Meta chords are shortcuts, not text: rawKeyDown avoids producing
    // a stray character event. Shift-only and plain printable keys still need
    // keyDown + the shifted text so the page receives the right character.
    // Named keys that carry explicit text (Enter -> "\r") keep it so forms and
    // editable fields still see the submit/newline character.
    const hasCommandMod = (def.modifiers & (2 | 1 | 4)) !== 0
    const isShortcut = hasCommandMod || (def.raw && !def.text)
    const sendText = !!def.text && (!hasCommandMod || !!def.raw)
    // Guard the active DOM element for every key that is not on the password-
    // field safe list (text, paste/select/cut chords, Enter submit, Backspace).
    // OS UIA focus is not reliable inside Chromium, so page-level shortcuts
    // must follow the same rule as the OS lane: only harmless navigation keys
    // (Escape, Tab, arrows, Home/End, PageUp/PageDown) may reach a password box.
    const chordNorm = normalizeShortcut(chord)
    const needsFieldProbe = !isSafePasswordKey(chordNorm)
    let guardId = null
    try {
      for (let i = 0; i < times; i++) {
        // Re-check the active element before every repeated key press and, on
        // real pages, install a capturing keydown guard in the same page task.
        // The guard re-checks the active element at actual keydown dispatch
        // time and blocks the event if focus moved to a sensitive/other field
        // between the CDP probe and Input.dispatchKeyEvent.
        if (needsFieldProbe) {
          const id = randomBytes(6).toString('hex')
          let probe
          try {
            probe = await this.rawEvaluate(shortcutGuardExpression(id))
          } catch {
            throw sensitiveFieldError('could not verify the active page field before sending this key. Ask the user to type it.')
          }
          if (!probe || typeof probe !== 'object') {
            throw sensitiveFieldError('could not verify the active page field before sending this key. Ask the user to type it.')
          }
          if (probe.sensitive) {
            throw sensitiveFieldError('password field is protected. Ask the user to type it.')
          }
          if (probe.guardId !== id) {
            throw sensitiveFieldError('could not install the page key guard before sending this key. Ask the user to type it.')
          }
          guardId = id
        }
        const base = {
          modifiers: def.modifiers,
          key: def.key,
          code: def.code,
          windowsVirtualKeyCode: def.vk,
          nativeVirtualKeyCode: def.vk,
        }
        await this.cdp('Input.dispatchKeyEvent', {
          type: isShortcut ? 'rawKeyDown' : 'keyDown',
          ...base,
          ...(sendText ? { text: def.text } : {}),
        })
        await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
        if (guardId) {
          const id = guardId
          let status = null
          try { status = await this.rawEvaluate(shortcutGuardStatusExpression(id)) } catch {}
          guardId = null
          // Without a readable guard status we cannot tell whether page focus
          // moved to a sensitive field at dispatch time. Treat the dispatch as
          // ambiguous so the caller never retries it through the OS lane.
          if (!status || typeof status !== 'object' || Array.isArray(status) || !Object.hasOwn(status, 'blocked')) {
            const err = Error('Could not verify the page key guard after sending the key; check whether the key took effect before retrying.')
            err.ambiguousInput = true
            throw err
          }
          if (status.blocked === 'sensitive') {
            throw sensitiveFieldError('password field is protected. Ask the user to type it.')
          }
          if (status.blocked) {
            throw Error('Refused: the active page field changed before sending the key; check the field and retry.')
          }
        }
      }
    } catch (e) {
      if (guardId) {
        try { await this.rawEvaluate(shortcutGuardStatusExpression(guardId)) } catch {}
        guardId = null
      }
      // The first keyDown may already have reached the page before the CDP
      // call failed/timed out. Mark it so the engine never falls back to the
      // OS keyboard lane and fires the same key/shortcut a second time.
      const err = e instanceof Error ? e : Error(String(e))
      err.ambiguousInput = true
      throw err
    }
    return true
  }

  async _scrollOffset() {
    try {
      const v = await this.rawEvaluate(`(() => {
        const doc = document;
        const se = doc.scrollingElement || doc.documentElement || doc.body;
        let y = Number((typeof scrollY === 'number' ? scrollY : (se && se.scrollTop)) || 0) || 0;
        try {
          const cx = typeof innerWidth === 'number' ? innerWidth / 2 : 0;
          const cy = typeof innerHeight === 'number' ? innerHeight / 2 : 0;
          const start = typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(cx, cy) : null;
          let node = start;
          let depth = 0;
          // Sum every scrollable ancestor, not only the innermost one: when an
          // inner list reaches its edge the browser chains the wheel to an outer
          // scroller/page. Tracking only the first ancestor would read 0 there
          // and report a no-op even though the page actually scrolled.
          while (node && depth++ < 24) {
            if (node !== se && node !== doc.documentElement && node !== doc.body) {
              const cs = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null;
              const oy = String((cs && cs.overflowY) || '');
              if (/(auto|scroll|overlay)/.test(oy) && Number(node.scrollHeight) > Number(node.clientHeight) + 1) {
                y += Number(node.scrollTop) || 0;
              }
            }
            node = node.parentElement || null;
          }
        } catch (e) {}
        return Math.round(y);
      })()`, { timeoutMs: 1500 })
      const n = (v == null || typeof v === 'boolean' || (typeof v === 'string' && v.trim() === '')) ? NaN : Number(v)
      return Number.isFinite(n) ? n : null
    } catch {
      return null
    }
  }

  async scrollBy(dy) {
    this.scrollUnverified = false
    const vp = await this._viewport()
    const amount = Math.max(-BROWSER_SCROLL_LIMIT, Math.min(BROWSER_SCROLL_LIMIT, Number(dy) || 0))
    const before = await this._scrollOffset()
    // Without a baseline offset we cannot tell what the wheel changed. Do not
    // dispatch through CDP at all: null tells the engine to use the native
    // wheel lane once instead of reporting an unverified distance.
    if (before == null) return null
    try {
      await this.cdp('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x: Math.round(vp.width / 2), y: Math.round(vp.height / 2),
        deltaX: 0, deltaY: amount, modifiers: 0,
      })
    } catch (e) {
      // The wheel event may already have reached the page before a CDP
      // timeout/close. Mark it ambiguous so the engine never re-sends the same
      // scroll through the OS wheel lane.
      const err = e instanceof Error ? e : Error(String(e))
      err.ambiguousInput = true
      throw err
    }
    // Wheel scrolling may animate (Chrome's default smooth scroll can take
    // 100-300 ms), so a single 20 ms read reports 0 or a partial distance.
    // Poll until the expected delta is reached, or the offset stays unchanged
    // for a few samples / the bounded deadline expires.
    const expected = Math.round(amount)
    const started = Date.now()
    let last = null
    let stable = 0
    for (let i = 0; i < 24; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      const cur = await this._scrollOffset()
      if (cur == null) {
        const err = Error('Browser scroll offset could not be verified after dispatching the wheel event.')
        err.ambiguousInput = true
        throw err
      }
      if (expected !== 0
        && cur !== before
        && Math.sign(cur - before) === Math.sign(expected)
        && Math.abs(cur - before) >= Math.abs(expected)) {
        last = cur
        break
      }
      if (last != null && cur === last) {
        stable++
        if (stable >= 3) break
      } else {
        stable = 0
      }
      last = cur
      if (Date.now() - started >= 420) break
    }
    if (last == null) {
      const err = Error('Browser scroll offset could not be verified after dispatching the wheel event.')
      err.ambiguousInput = true
      throw err
    }
    const delta = Math.round(last - before)
    // A readable native offset that never moved after the wheel event is not
    // proof of a no-op: pages with custom wheel handlers / virtualized scrollers
    // may scroll without changing scrollTop/scrollY. Let the caller report it as
    // unverified (check the screenshot before retrying) instead of claiming the
    // scroll definitely had no effect, and never dispatch a second native wheel.
    if (delta === 0) this.scrollUnverified = true
    return delta
  }

  async pageText(maxChars = 3000) {
    const txt = await this.rawEvaluate(`(() => {
      const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
      return clean(document.body ? (document.body.innerText || document.body.textContent || '') : '');
    })()`)
    return String(txt || '').slice(0, maxChars)
  }

  async pageInfo() {
    return await this.rawEvaluate('({ title: document.title, url: location.href, w: innerWidth, h: innerHeight })')
  }

  async hasText(text, { state = 'appear' } = {}) {
    const wanted = normText(text)
    if (!wanted) return false
    // Let CDP/read failures propagate: returning false here would make
    // state=disappear look like "text is gone" when the page could not be read
    // at all. The caller treats a throw as "DOM unknown" and falls back safely.
    // Inspect the full page text rather than the 60k display truncation: long
    // pages otherwise turn state=appear into a false timeout and state=disappear
    // into a false success when the target text lies past the cutoff.
    const txt = normText(await this.pageText(Infinity))
    const present = txt.includes(wanted)
    return state === 'disappear' ? !present : present
  }

  close() {
    this.closed = true
    this.closeConnection()
  }
}

export { DEFAULT_ENDPOINT, buildKeyDef, isBrowserChromeChord }