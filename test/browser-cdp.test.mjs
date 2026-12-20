import test from 'node:test'
import assert from 'node:assert/strict'
import { BrowserCDP, matchPageTarget, browserTitleHint, isBrowserChromeChord, buildKeyDef } from '../browser-cdp.js'
import { validate } from '../commands.js'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { LiveRunner } from '../live.js'

const fgChrome = {
  hwnd: '123', title: '豆包 - Google Chrome', process: 'Chrome_WidgetWin_1', pid: 42,
  rect: [0, 0, 1200, 900], dpi: 96,
}

function makeFakeCdp({ elements, text = '你好 世界', password = false } = {}) {
  const methods = []
  let page = null
  const socket = {
    onmessage: null, onclose: null, onerror: null, closed: false,
    send(raw) {
      const msg = JSON.parse(raw)
      methods.push({ method: msg.method, params: msg.params })
      const reply = (result) => queueMicrotask(() => {
        if (!socket.closed) socket.onmessage?.({ data: JSON.stringify({ id: msg.id, result }) })
      })
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params?.expression || '')
        let value
        const pm = /const prefix = "([^"]+)"/.exec(expr)
        if (pm) {
          const prefix = pm[1]
          const list = elements || [
            { ref: prefix + '1', role: 'button', name: '发送', focused: false, sensitive: false, inView: true, x: 100, y: 200 },
            { ref: prefix + '2', role: 'textbox', name: '输入框', focused: false, sensitive: false, inView: true, x: 50, y: 60 },
          ]
          page = { ok: true, title: '豆包', url: 'https://www.doubao.com/chat/', viewport: { width: 1000, height: 800, dpr: 1, scrollX: 0, scrollY: 0 }, elements: list, text, interactiveCount: list.length }
          value = page
        } else if (expr.includes('getBoundingClientRect') && expr.includes('data-dsh-ref')) {
          value = { x: 101, y: 202, w: 40, h: 20, inView: true }
        } else if (expr.includes('innerWidth') && expr.includes('devicePixelRatio')) {
          value = { width: 1000, height: 800, dpr: 1 }
        } else if (expr.includes('window.screenX')) {
          value = { sx: 0, sy: 0, ow: 1200, oh: 900 }
        } else if (expr.includes('document.body')) {
          value = text
        } else if (expr.includes('document.activeElement')) {
          value = password ? { sensitive: true } : { ok: true }
        } else if (expr.includes('const type = (el.type')) {
          value = password ? { sensitive: true } : { ok: true, editable: true, cleared: true, active: true }
        } else if (expr.includes('el.scrollIntoView')) {
          value = password ? { sensitive: true } : { ok: true, editable: true, cleared: true }
        } else if (expr.includes('el.isConnected')) {
          value = password ? { sensitive: true } : { ok: true }
        } else {
          value = { ok: true }
        }
        reply({ result: { type: 'object', value } })
      } else {
        reply({})
      }
    },
    close() { socket.closed = true; socket.onclose?.() },
  }
  const openSocket = async () => socket
  const fetchImpl = async () => ({
    ok: true,
    async json() {
      return [{ id: 'page-1', type: 'page', title: '豆包', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/page-1' }]
    },
  })
  return { socket, methods, openSocket, fetchImpl }
}

test('browser-cdp: target matching only follows the foreground Chromium window title', () => {
  assert.equal(browserTitleHint('豆包 - Google Chrome'), true)
  assert.equal(browserTitleHint('豆包 - Microsoft Edge'), true)
  assert.equal(browserTitleHint('记事本 - 无标题'), false)
  const targets = [
    { id: 'a', type: 'page', title: '豆包', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://a' },
    { id: 'b', type: 'page', title: '豆包 - 历史记录', url: 'https://www.doubao.com/history', webSocketDebuggerUrl: 'ws://b' },
    { id: 'c', type: 'page', title: '其他页面', url: 'https://example.com', webSocketDebuggerUrl: 'ws://c' },
  ]
  assert.equal(matchPageTarget(targets, '豆包 - Google Chrome')?.id, 'a')
  assert.equal(matchPageTarget(targets, '豆包 - 历史记录 - Google Chrome')?.id, 'b')
  assert.equal(matchPageTarget(targets, '豆包 - Microsoft Edge')?.id, 'a')
  assert.equal(matchPageTarget(targets, '完全无关的窗口'), null)
  assert.equal(matchPageTarget(targets.slice(2), '豆包 - Google Chrome'), null)
})

test('browser-cdp: page-level shortcuts use CDP, browser chrome shortcuts stay on the OS lane', () => {
  const browser = new BrowserCDP({ disabled: false, openSocket: async () => { throw Error('unused') } })
  assert.equal(browser.supportsShortcut('enter'), true)
  assert.equal(browser.supportsShortcut('ctrl+a'), true)
  assert.equal(browser.supportsShortcut('escape'), true)
  assert.equal(browser.supportsShortcut('ctrl+l'), false)
  assert.equal(browser.supportsShortcut('primary+l'), false)
  assert.equal(browser.supportsShortcut('ctrl+t'), false)
  assert.equal(browser.supportsShortcut('alt+left'), false)
  assert.equal(browser.supportsShortcut('f5'), false)
  assert.equal(browser.supportsShortcut('win+r'), false)
  assert.equal(isBrowserChromeChord('primary+t'), true)
  assert.deepEqual(buildKeyDef('ctrl+a'), { key: 'a', code: 'KeyA', vk: 65, text: 'a', modifiers: 2 })
})

test('browser-cdp: observe binds DOM refs to the screenshot observation, clicks via CDP, stale refs fail closed', async () => {
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({
    disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {},
  })
  const page = await browser.observe(fgChrome, { observationId: 'obs_1' })
  assert.equal(page.ok, true)
  assert.equal(page.elements.length, 2)
  assert.equal(page.elements[0].ref, 'b1_1')
  assert.equal(browser.current(fgChrome).screenObsId, 'obs_1')
  assert.equal(browser.findRefByText('发送')?.ref, 'b1_1')
  assert.equal(browser.findRefByText('不存在的按钮'), null)

  await browser.clickRef('b1_1', { screenObsId: 'obs_1' })
  const mouse = fake.methods.filter((m) => m.method === 'Input.dispatchMouseEvent')
  assert.deepEqual(mouse.map((m) => m.params.type), ['mouseMoved', 'mousePressed', 'mouseReleased'])
  assert.equal(mouse[1].params.x, 101)
  assert.equal(mouse[1].params.y, 202)

  const before = fake.methods.length
  await assert.rejects(() => browser.clickRef('b1_1', { screenObsId: 'obs_OLD' }), /StaleObservation/)
  assert.equal(fake.methods.length, before, 'stale observation must not dispatch any input')

  // A new observation removes old refs; using an old ref must fail closed.
  const page2 = await browser.observe(fgChrome, { observationId: 'obs_2' })
  assert.equal(page2.elements[0].ref, 'b2_1')
  await assert.rejects(() => browser.clickRef('b1_1', { screenObsId: 'obs_2' }), /StaleObservation/)
  const afterStale = fake.methods.filter((m) => m.method === 'Input.dispatchMouseEvent').length
  assert.equal(afterStale, 3, 'old DOM ref after re-observe must not dispatch mouse events')

  assert.equal(await browser.hasText('你好'), true)
  assert.equal(await browser.hasText('不存在'), false)
})

test('browser-cdp: typing into a password field is refused before any CDP input is sent', async () => {
  const fake = makeFakeCdp({ password: true })
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  const page = await browser.observe(fgChrome, { observationId: 'obs_pw' })
  const ref = page.elements[0].ref
  await assert.rejects(() => browser.typeRef(ref, 'secret', { screenObsId: 'obs_pw' }), /Refused: password field/)
  assert.equal(fake.methods.some((m) => m.method === 'Input.insertText'), false)
})

test('commands: browser_ref is validated and rejected on unsupported actions', () => {
  assert.doesNotThrow(() => validate([{ action: 'click', browser_ref: 'b1_3', effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'type', browser_ref: 'b1_3', text: 'hi', effect: 'none' }]))
  assert.throws(() => validate([{ action: 'scroll', browser_ref: 'b1_3', dy: 300, effect: 'none' }]), /browser_ref/)
  assert.throws(() => validate([{ action: 'click', browser_ref: 'bad ref!', effect: 'none' }]), /browser_ref/)
  assert.throws(() => validate([{ action: 'click', browser_ref: 'b1_3', id: 2, effect: 'none' }]), /not both/)
})

test('live: Browser DOM hint is added to the prompt and bound to the same screenshot observation', async () => {
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  const runner = new LiveRunner({
    llm: {}, route: { provider: 'p', model: 'm' }, attachments: {},
    engine: { guard: null }, driver: { foreground: async () => fgChrome }, browser,
  })
  const hint = await runner.browserHint('obs_live_7', fgChrome)
  assert.match(hint, /^Browser DOM \(CDP, DOM-first/)
  assert.match(hint, /b1_1:button "发送"/)
  assert.match(hint, /b1_2:textbox "输入框"\[输入框\]/)
  assert.equal(browser.current(fgChrome).screenObsId, 'obs_live_7')
})

test('engine: click by label prefers the live Browser DOM lane over UIA/mouse when a CDP page is attached', async () => {
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  const calls = []
  const fg = { ...fgChrome, hwnd: '123', title: '豆包 - Google Chrome' }
  const driver = {
    slow: false,
    async foreground() { return fg },
    async focus() { return { hwnd: fg.hwnd, field: null } },
    async uia() { return [] },
    async move(x, y) { calls.push(['move', x, y]) },
    async click(o) { calls.push(['click', o]) },
    async press(c, o) { calls.push(['press', c, o]) },
    async type(t) { calls.push(['type', t]) },
    async activity() { return { idle: 999999 } },
    async snap() { return { jpeg: Buffer.from('jpg') } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1200, height: 900 }, review: 'never', settle: 0, platform: 'win32' })
  guard.dataDir = 'C:/Temp/dsh-opensky-test'
  const engine = new Engine({ driver, guard, platform: 'win32', dataDir: guard.dataDir, browser, overlay: () => true })
  await browser.observe(fg, { observationId: null })
  const out = await engine.runSteps([{ action: 'click', text: '发送', effect: 'none' }], { skipReview: true, verify: false })
  assert.match(out.result, /Browser DOM clicked "发送"/)
  assert.equal(calls.some((c) => c[0] === 'click' || c[0] === 'move'), false, 'CDP click must not use the OS mouse')
  assert.equal(fake.methods.filter((m) => m.method === 'Input.dispatchMouseEvent' && m.params.type === 'mousePressed').length, 1)
})