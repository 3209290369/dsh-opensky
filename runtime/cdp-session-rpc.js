// BrowserCDP session RPC helpers: CDP command dispatch, evaluation and connection cleanup.

export const cdpSessionRpcMethods = {
  async cdp(method, params = {}, timeoutMs = 3000) {
    if (!this.conn || this.conn.closed) throw Error('BrowserCDP is not attached')
    return this.conn.send(method, params, timeoutMs)
  },

  async rawEvaluate(expression, { timeoutMs = 2500 } = {}) {
    const out = await this.cdp('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    }, timeoutMs)
    if (out?.exceptionDetails) {
      const desc = out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'page evaluation failed'
      throw Error(desc)
    }
    return out?.result?.value
  },

  async evaluate(expression, opts) {
    if (!this.conn || this.conn.closed) throw Error('BrowserCDP is not attached')
    return this.rawEvaluate(expression, opts)
  },

  closeConnection() {
    if (this.conn) { try { this.conn.close() } catch {} }
    this.conn = null
    this.attached = null
    this.obs = null
  },
}
