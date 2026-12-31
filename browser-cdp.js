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
// Implementation lives in runtime/cdp-*.js; this file keeps the public exports,
// constructor and active getter.
import { DEFAULT_ENDPOINT } from './runtime/cdp-core.js'
import { openWebSocket } from './runtime/cdp-websocket.js'
import { cdpSessionMethods } from './runtime/cdp-session.js'
import { cdpActionMethods } from './runtime/cdp-actions.js'
import { cdpInputMethods } from './runtime/cdp-input.js'

export { DEFAULT_ENDPOINT, BROWSER_SCROLL_LIMIT, browserTitleHint, matchPageTarget } from './runtime/cdp-core.js'
export { buildKeyDef, isBrowserChromeChord, normalizeDomShortcutCandidates } from './runtime/cdp-keys.js'
export { openWebSocket }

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
    this.obsEpoch = 0
    this.pages = []
    this.pagesAt = -Infinity
    this.unavailableUntil = 0
    this.lastUnavailable = ''
    this.connecting = null
    this.connectingKey = ''
    this.closed = false
  }

  get active() {
    return !!(this.enabled && this.conn && !this.conn.closed && this.attached)
  }
}

for (const group of [
  cdpSessionMethods,
  cdpActionMethods,
  cdpInputMethods,
]) {
  for (const [name, fn] of Object.entries(group)) {
    Object.defineProperty(BrowserCDP.prototype, name, { value: fn, writable: true, configurable: true })
  }
}
