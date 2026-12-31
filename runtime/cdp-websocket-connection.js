// CDP JSON-RPC connection wrapper over an opened WebSocket facade.
export class CDPConnection {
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
