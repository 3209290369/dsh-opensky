// CDP WebSocket transport: native global WebSocket adapter.
export function wrapNativeWebSocket(url, timeoutMs) {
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
