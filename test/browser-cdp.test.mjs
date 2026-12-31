import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { readFileSync } from 'node:fs'
import { BrowserCDP, matchPageTarget, browserTitleHint, isBrowserChromeChord, buildKeyDef, openWebSocket, normalizeDomShortcutCandidates } from '../browser-cdp.js'
import { validate } from '../commands.js'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { LiveRunner } from '../live.js'

const fgChrome = {
  hwnd: '123', title: '豆包 - Google Chrome', process: 'Chrome_WidgetWin_1', pid: 42,
  rect: [0, 0, 1200, 900], dpi: 96,
}

function makeFakeCdp({ elements, text = '你好 世界', password = false, focus = null, shortcuts = [] } = {}) {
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
          page = { ok: true, visibility: 'visible', title: '豆包', url: 'https://www.doubao.com/chat/', viewport: { width: 1000, height: 800, dpr: 1, scrollX: 0, scrollY: 0 }, elements: list, shortcuts, text, interactiveCount: list.length }
          value = page
        } else if (expr.includes('visibilityState') && expr.includes('location.href')) {
          value = { vis: 'visible', title: '豆包', href: 'https://www.doubao.com/chat/' }
        } else if (expr.includes('getBoundingClientRect') && expr.includes('data-dsh-ref')) {
          value = { x: 101, y: 202, w: 40, h: 20, inView: true }
        } else if (expr.includes('innerWidth') && expr.includes('devicePixelRatio')) {
          value = { width: 1000, height: 800, dpr: 1 }
        } else if (expr.includes('window.screenX')) {
          value = { sx: 0, sy: 0, ow: 1200, oh: 900 }
        } else if (expr.includes('focusedByClass')) {
          value = focus
        } else if (expr.includes('document.body')) {
          value = text
        } else if (expr.includes('window.addEventListener') && expr.includes('__dshOpenskyKeyGuard')) {
          const id = /const id = "([^"]+)"/.exec(expr)?.[1]
          value = password ? { sensitive: true } : { sensitive: false, guardId: id }
        } else if (expr.includes('const store = window.__dshOpenskyKeyGuard')) {
          value = { blocked: null }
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
  assert.equal(browser.supportsShortcut('ctrl+='), false, 'browser zoom-in stays on the OS lane')
  assert.equal(browser.supportsShortcut('ctrl+-'), false, 'browser zoom-out stays on the OS lane')
  assert.equal(browser.supportsShortcut('ctrl+shift+='), false, 'browser zoom-in (+) stays on the OS lane')
  for (const chord of [
    'alt+f', 'alt+e', 'alt+v', 'alt+space', 'alt+shift+tab', 'alt+home',
    'ctrl+pageup', 'ctrl+pagedown', 'ctrl+shift+pageup', 'ctrl+shift+pagedown', 'ctrl+f4', 'ctrl+shift+escape',
    'f1', 'f3', 'f7', 'f10',
  ]) {
    assert.equal(browser.supportsShortcut(chord), false, `${chord} is a browser/window shortcut and must stay on the OS lane`)
  }
  assert.equal(browser.supportsShortcut('ctrl+c'), true, 'in-page copy still uses CDP')
  assert.equal(browser.supportsShortcut('ctrl+v'), true, 'in-page paste still uses CDP')
  assert.equal(isBrowserChromeChord('primary+t'), true)
  assert.equal(isBrowserChromeChord('primary+='), true)
  assert.equal(isBrowserChromeChord('primary+-'), true)
  assert.equal(isBrowserChromeChord('primary+shift+='), true)
  assert.deepEqual(buildKeyDef('ctrl+a'), { key: 'a', code: 'KeyA', vk: 65, text: 'a', modifiers: 2 })
})

test('browser-cdp: DOM shortcut hints normalize aria-keyshortcuts and title suffixes safely', () => {
  const out = normalizeDomShortcutCandidates([
    { name: '保存', role: 'button', aria: 'Control+Shift+S Meta+S' },
    { name: '搜索', role: 'button', hint: 'Ctrl+K' },
    { name: '帮助', role: 'button', hint: '?' },
    { name: '地址栏', role: 'textbox', aria: 'Control + L' },
    { name: '重复', role: 'button', hint: 'Ctrl+K' },
    { name: '坏组合', role: 'button', aria: 'Ctrl++A' },
    { name: '单键', role: 'button', aria: 'S' },
    { name: '方向', role: 'button', aria: 'ArrowUp' },
    { name: '刷新', role: 'button', aria: 'F5' },
  ])
  assert.deepEqual(out, [
    { keys: 'Ctrl+Shift+S', use: '保存', role: 'button', source: 'dom' },
    { keys: 'Meta+S', use: '保存', role: 'button', source: 'dom' },
    { keys: 'Ctrl+K', use: '搜索', role: 'button', source: 'dom' },
    { keys: 'Ctrl+L', use: '地址栏', role: 'textbox', source: 'dom' },
    { keys: 'F5', use: '刷新', role: 'button', source: 'dom' },
  ])
})

test('browser-cdp: shortcutCandidates returns the latest observation DOM hints only for the matching foreground', async () => {
  const fake = makeFakeCdp({
    shortcuts: [
      { name: '保存', role: 'button', aria: 'Control+Shift+S', hint: '' },
      { name: '搜索', role: 'button', aria: '', hint: 'Ctrl+K' },
    ],
  })
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  assert.deepEqual(browser.shortcutCandidates(fgChrome), [], 'no observation yet')
  await browser.observe(fgChrome, { observationId: 'obs_dom_sc' })
  assert.deepEqual(browser.shortcutCandidates(fgChrome), [
    { keys: 'Ctrl+Shift+S', use: '保存', role: 'button', source: 'dom' },
    { keys: 'Ctrl+K', use: '搜索', role: 'button', source: 'dom' },
  ])
  assert.deepEqual(browser.shortcutCandidates({ hwnd: '999', title: '其他 - Google Chrome' }), [], 'other foreground never reads this DOM observation')
})

test('browser-cdp: OBSERVE_JS collects visible aria-keyshortcuts and title chord hints', async () => {
  const makeEl = (tag, attrs, { hidden = false, text = '' } = {}) => ({
    tagName: tag, type: '', isContentEditable: false, value: '', innerText: text, textContent: text,
    getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
    setAttribute() {}, removeAttribute() {},
    getBoundingClientRect() {
      return hidden ? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } : { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 }
    },
  })
  const saveEl = makeEl('BUTTON', { 'aria-label': '保存', 'aria-keyshortcuts': 'Control+Shift+S' }, { text: '保存' })
  const searchEl = makeEl('BUTTON', { title: '搜索 (Ctrl+K)' }, { text: '搜索' })
  const hiddenEl = makeEl('BUTTON', { 'aria-label': '隐藏', 'aria-keyshortcuts': 'Ctrl+H' }, { hidden: true })
  const plainEl = makeEl('BUTTON', { 'aria-label': '普通按钮' }, { text: '普通按钮' })
  const doc = {
    activeElement: null, title: 'Test', body: { innerText: 'ok' }, getElementById() { return null },
    querySelector() { return null },
    querySelectorAll(sel) {
      if (String(sel) === '[data-dsh-ref]' || !String(sel).includes('aria-keyshortcuts')) return []
      return [saveEl, searchEl, hiddenEl, plainEl]
    },
  }
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await browser.observe(fgChrome, { observationId: 'obs_dom_js' })
  const observeExpr = fake.methods.filter((m) => m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('aria-keyshortcuts') && String(m.params?.expression || '').includes('const prefix')).pop()?.params.expression
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    `return ${expr}`,
  )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.com/' })
  const page = run(observeExpr)
  assert.deepEqual(page.shortcuts, [
    { name: '保存', role: 'button', aria: 'Control+Shift+S', hint: '' },
    { name: '搜索', role: 'button', aria: '', hint: 'Ctrl+K' },
  ])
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
  const button = { ref: 'b9_1', role: 'button', tag: 'button', name: '搜索' }
  const field = { ref: 'b9_2', role: 'textbox', tag: 'input', type: 'text', name: '搜索' }
  const savedObs = browser.obs
  browser.obs = { refs: new Map([[button.ref, button], [field.ref, field]]), page: { elements: [button, field] } }
  assert.equal(browser.findRefByText('搜索')?.ref, 'b9_1', 'click-by-text prefers buttons')
  assert.equal(browser.findRefByText('搜索', { editableOnly: true })?.ref, 'b9_2', 'replay typing must resolve the editable field, not a same-named button')
  browser.obs = savedObs
  const cachedPage = await browser.observe(fgChrome, { fresh: false })
  assert.equal(cachedPage.obsId, page.obsId, 'cached observe result keeps the same observation id')

  await browser.clickRef('b1_1', { screenObsId: 'obs_1' })
  const mouse = fake.methods.filter((m) => m.method === 'Input.dispatchMouseEvent')
  assert.deepEqual(mouse.map((m) => m.params.type), ['mouseMoved', 'mousePressed', 'mouseReleased'])
  assert.equal(mouse[1].params.x, 101)
  assert.equal(mouse[1].params.y, 202)

  const beforeDouble = fake.methods.length
  await browser.clickRef('b1_1', { count: 2, screenObsId: 'obs_1' })
  const dbl = fake.methods.slice(beforeDouble).filter((m) => m.method === 'Input.dispatchMouseEvent')
  assert.deepEqual(dbl.map((m) => m.params.type), ['mouseMoved', 'mousePressed', 'mouseReleased', 'mousePressed', 'mouseReleased'])
  assert.deepEqual(dbl.filter((m) => m.params.type === 'mousePressed').map((m) => m.params.clickCount), [1, 2])

  const before = fake.methods.length
  await assert.rejects(() => browser.clickRef('b1_1', { screenObsId: 'obs_OLD' }), /StaleObservation/)
  assert.equal(fake.methods.length, before, 'stale observation must not dispatch any input')

  const mouseBeforeStale = fake.methods.filter((m) => m.method === 'Input.dispatchMouseEvent').length
  // A new observation removes old refs; using an old ref must fail closed.
  const page2 = await browser.observe(fgChrome, { observationId: 'obs_2' })
  assert.equal(page2.elements[0].ref, 'b2_1')
  await assert.rejects(() => browser.clickRef('b1_1', { screenObsId: 'obs_2' }), /StaleObservation/)
  const afterStale = fake.methods.filter((m) => m.method === 'Input.dispatchMouseEvent').length
  assert.equal(afterStale, mouseBeforeStale, 'old DOM ref after re-observe must not dispatch mouse events')

  const page3 = await browser.observe(fgChrome, { fresh: false, observationId: 'obs_3' })
  assert.notEqual(page3.obsId, page2.obsId, 'a new screenshot observation must force a fresh DOM observation')
  assert.equal(browser.current(fgChrome).screenObsId, 'obs_3')
  assert.equal(page3.elements[0].ref, 'b3_1')
  await assert.rejects(() => browser.clickRef('b2_1', { screenObsId: 'obs_3' }), /StaleObservation/)

  assert.equal(await browser.hasText('你好'), true)
  assert.equal(await browser.hasText('不存在'), false)
})

test('browser-cdp: failed page text read is not mistaken for text disappearance', async () => {
  const browser = Object.create(BrowserCDP.prototype)
  browser.pageText = async () => { throw Error('CDP timeout: Runtime.evaluate') }
  await assert.rejects(() => browser.hasText('重要提示', { state: 'disappear' }), /CDP timeout/)
  await assert.rejects(() => browser.hasText('重要提示', { state: 'appear' }), /CDP timeout/)
})

test('browser-cdp: switching to another same-title Chrome window re-attaches to that window target', async () => {
  const fgA = { ...fgChrome, hwnd: '101', rect: [0, 0, 1200, 900] }
  const fgB = { ...fgChrome, hwnd: '202', rect: [2000, 0, 1200, 900] }
  const pages = [
    { id: 'page-a', type: 'page', title: '豆包', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://a' },
    { id: 'page-b', type: 'page', title: '豆包', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://b' },
  ]
  const opened = []
  const openSocket = async (url) => {
    opened.push(url)
    const socket = {
      onmessage: null, onclose: null, onerror: null, closed: false,
      send(raw) {
        const msg = JSON.parse(raw)
        let value = { ok: true }
        if (msg.method === 'Runtime.evaluate') {
          const expr = String(msg.params?.expression || '')
          if (expr.includes('window.screenX')) value = url === 'ws://a' ? { sx: 0, sy: 0, ow: 1200, oh: 900 } : { sx: 2000, sy: 0, ow: 1200, oh: 900 }
        }
        queueMicrotask(() => {
          if (!socket.closed) socket.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { result: { type: 'object', value } } }) })
        })
      },
      close() { socket.closed = true; socket.onclose?.() },
    }
    return socket
  }
  const browser = new BrowserCDP({
    disabled: false, now: () => 100000,
    fetchImpl: async () => ({ ok: true, async json() { return pages } }),
    openSocket, log: () => {},
  })
  const attA = await browser.attachForForeground(fgA)
  assert.equal(attA.id, 'page-a')
  const attB = await browser.attachForForeground(fgB)
  assert.equal(attB.id, 'page-b')
  assert.equal(String(attB.hwnd), '202')
  assert.deepEqual(opened, ['ws://a', 'ws://b'])
})

test('browser-cdp: same-title tabs prefer the visible one', async () => {
  const fg = { ...fgChrome, hwnd: '101', rect: [0, 0, 1200, 900] }
  const pages = [
    { id: 'page-hidden', type: 'page', title: '豆包', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://hidden' },
    { id: 'page-visible', type: 'page', title: '豆包', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://visible' },
  ]
  const opened = []
  const openSocket = async (url) => {
    opened.push(url)
    const socket = {
      onmessage: null, onclose: null, onerror: null, closed: false,
      send(raw) {
        const msg = JSON.parse(raw)
        queueMicrotask(() => {
          if (socket.closed) return
          const vis = url === 'ws://hidden' ? 'hidden' : 'visible'
          socket.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { result: { type: 'object', value: { sx: 0, sy: 0, ow: 1200, oh: 900, vis } } } }) })
        })
      },
      close() { socket.closed = true; socket.onclose?.() },
    }
    return socket
  }
  const browser = new BrowserCDP({
    disabled: false, now: () => 100000,
    fetchImpl: async () => ({ ok: true, async json() { return pages } }),
    openSocket, log: () => {},
  })
  const att = await browser.attachForForeground(fg)
  assert.equal(att.id, 'page-visible')
  assert.deepEqual(opened, ['ws://hidden', 'ws://visible'])
})

test('browser-cdp: a single title-substring candidate that is hidden is rejected', async () => {
  const fg = { ...fgChrome, hwnd: '101', rect: [0, 0, 1200, 900] }
  const pages = [
    { id: 'page-hidden', type: 'page', title: '豆包', url: 'https://www.doubao.com/', webSocketDebuggerUrl: 'ws://hidden' },
  ]
  let opened = 0
  const browser = new BrowserCDP({
    disabled: false, now: () => 100000,
    fetchImpl: async () => ({ ok: true, async json() { return pages } }),
    openSocket: async () => {
      opened++
      return {
        onmessage: null, onclose: null, onerror: null, closed: false,
        send(raw) {
          const msg = JSON.parse(raw)
          queueMicrotask(() => {
            if (this.closed) return
            this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { result: { type: 'object', value: { sx: 0, sy: 0, ow: 1200, oh: 900, vis: 'hidden' } } } }) })
          })
        },
        close() { this.closed = true; this.onclose?.() },
      }
    },
    log: () => {},
  })
  assert.equal(await browser.attachForForeground(fg), null)
  assert.equal(opened, 1)
  assert.equal(browser.active, false)
})

test('browser-cdp: ambiguous same-title candidates fail closed without foreground geometry', async () => {
  const fg = { ...fgChrome, hwnd: '101' }
  delete fg.rect
  const pages = [
    { id: 'page-a', type: 'page', title: '豆包', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://a' },
    { id: 'page-b', type: 'page', title: '豆包', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://b' },
  ]
  const browser = new BrowserCDP({
    disabled: false, now: () => 100000,
    fetchImpl: async () => ({ ok: true, async json() { return pages } }),
    openSocket: async () => ({
      onmessage: null, onclose: null, onerror: null, closed: false,
      send(raw) {
        const msg = JSON.parse(raw)
        queueMicrotask(() => {
          if (!this.closed) {
            this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { result: { type: 'object', value: { sx: 0, sy: 0, ow: 1200, oh: 900, vis: 'visible' } } } }) })
          }
        })
      },
      close() { this.closed = true; this.onclose?.() },
    }),
    log: () => {},
  })
  assert.equal(await browser.attachForForeground(fg), null)
})

test('browser-cdp: a failed fresh disambiguation drops the previous attachment instead of reusing it', async () => {
  const fg = { ...fgChrome, hwnd: '101', rect: [0, 0, 1200, 900] }
  const pageA = { id: 'page-a', type: 'page', title: '豆包', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://a' }
  const pageB = { id: 'page-b', type: 'page', title: '豆包', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://b' }
  let pages = [pageA]
  let closedCount = 0
  const openSocket = async (url) => {
    const socket = {
      url, onmessage: null, onclose: null, onerror: null, closed: false,
      send(raw) {
        const msg = JSON.parse(raw)
        queueMicrotask(() => {
          if (socket.closed) return
          socket.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { result: { type: 'object', value: { sx: 5000, sy: 5000, ow: 1200, oh: 900, vis: 'visible' } } } }) })
        })
      },
      close() { if (!socket.closed) closedCount += 1; socket.closed = true; socket.onclose?.() },
    }
    return socket
  }
  const browser = new BrowserCDP({
    disabled: false, now: () => 100000,
    fetchImpl: async () => ({ ok: true, async json() { return pages } }),
    openSocket, log: () => {},
  })
  const first = await browser.attachForForeground(fg)
  assert.equal(first.id, 'page-a')
  pages = [pageA, pageB]
  assert.equal(await browser.attachForForeground(fg, { fresh: true }), null)
  assert.equal(browser.active, false, 'rejected disambiguation must not leave an active attachment')
  assert.equal(browser.conn, null, 'rejected candidate socket must be closed')
  assert.equal(closedCount >= 1, true)
  assert.equal(await browser.attachForForeground(fg), null, 'next call must not reuse the stale page-a attachment')
})

test('browser-cdp: an unbound DOM observation cannot be reused for a later screenshot observation', async () => {
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  const page = await browser.observe(fgChrome, { observationId: null })
  const before = fake.methods.length
  await assert.rejects(() => browser.clickRef(page.elements[0].ref, { screenObsId: 'obs_new' }), /StaleObservation/)
  await assert.rejects(() => browser.typeRef(page.elements[0].ref, 'hi', { screenObsId: 'obs_new' }), /StaleObservation/)
  assert.equal(fake.methods.length, before, 'unbound ref must not dispatch CDP input for another observation')
})

test('browser-cdp: typing into a password field is refused before any CDP input is sent', async () => {
  const fake = makeFakeCdp({ password: true })
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  const page = await browser.observe(fgChrome, { observationId: 'obs_pw' })
  const ref = page.elements[0].ref
  let refusal = null
  try { await browser.typeRef(ref, 'secret', { screenObsId: 'obs_pw' }) } catch (e) { refusal = e }
  assert.ok(refusal, 'password field typing must be refused')
  assert.equal(refusal.code, 'SENSITIVE_FIELD_REFUSED')
  assert.match(refusal.message, /^SensitiveFieldRefused: password field/)
  assert.equal(fake.methods.some((m) => m.method === 'Input.insertText'), false)
})

test('browser-cdp: non-navigation pressShortcut keys cannot bypass the active sensitive-field guard', async () => {
  const fake = makeFakeCdp({ password: true })
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await browser.observe(fgChrome, { observationId: 'obs_pw' })
  const pressRefusal = await browser.pressShortcut('shift+a').then(() => null, (e) => e)
  assert.ok(pressRefusal, 'printable key into password box must be refused')
  assert.equal(pressRefusal.code, 'SENSITIVE_FIELD_REFUSED')
  assert.match(pressRefusal.message, /^SensitiveFieldRefused: /)
  await assert.rejects(() => browser.pressShortcut('space'), /Refused: password field/, 'space is text input too')
  await assert.rejects(() => browser.pressShortcut('enter'), /Refused: password field/, 'Enter submit key must be refused')
  await assert.rejects(() => browser.pressShortcut('ctrl+a'), /Refused: password field/, 'editing shortcuts must be refused')
  assert.equal(fake.methods.some((m) => m.method === 'Input.dispatchKeyEvent'), false, 'no key may reach the page before refusal')
  await browser.pressShortcut('tab')
  assert.equal(fake.methods.filter((m) => m.method === 'Input.dispatchKeyEvent').length >= 2, true, 'harmless navigation keys stay usable in a password field')

  const failing = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await failing.observe(fgChrome, { observationId: 'obs_fail' })
  failing.rawEvaluate = async () => { throw Error('CDP evaluate timeout') }
  await assert.rejects(() => failing.pressShortcut('a'), /could not verify the active page field/, 'failed sensitive probe must fail closed')
  await assert.rejects(() => failing.pressShortcut('enter'), /could not verify the active page field/, 'failed probe also fails closed for submit keys')
})

test('browser-cdp: repeated pressShortcut re-checks the active field before each key press', async () => {
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await browser.observe(fgChrome, { observationId: 'obs_repeat' })
  let probes = 0
  browser.rawEvaluate = async (expr) => {
    if (expr.includes('window.addEventListener')) {
      probes++
      const id = /const id = "([^"]+)"/.exec(expr)?.[1]
      return { sensitive: probes > 1, guardId: id }
    }
    return { blocked: null }
  }
  const refusal = await browser.pressShortcut('a', { repeat: 2 }).then(() => null, (e) => e)
  assert.ok(refusal, 'focus moving into a password field between repeats must refuse the second key')
  assert.match(refusal.message, /password field is protected/)
  assert.equal(probes, 2, 'the active element must be probed before every repeated press')
  assert.equal(fake.methods.filter((m) => m.method === 'Input.dispatchKeyEvent').length, 2, 'only the first press may dispatch keyDown/keyUp')
})

test('browser-cdp: missing page key guard state after dispatch is treated as ambiguous', async () => {
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await browser.observe(fgChrome, { observationId: 'obs_guard_gone' })
  let statusExpr = ''
  browser.rawEvaluate = async (expr) => {
    if (expr.includes('window.addEventListener')) {
      const id = /const id = "([^"]+)"/.exec(expr)?.[1]
      return { sensitive: false, guardId: id }
    }
    if (expr.includes('const store = window.__dshOpenskyKeyGuard')) {
      statusExpr = expr
      return null
    }
    return { ok: true }
  }
  const err = await browser.pressShortcut('a').then(() => null, (e) => e)
  assert.ok(err, 'missing guard state must not be reported as a verified key press')
  assert.equal(err.ambiguousInput, true)
  assert.match(err.message, /Could not verify the page key guard/)
  assert.match(statusExpr, /if \(!st \|\| typeof st !== 'object'\) return null/)
  assert.equal(new Function('window', `return ${statusExpr}`)({}), null, 'a missing guard record must not look like a clean unblocked status')
})

test('browser-cdp: ref typing does not select or clear when focus fails', async () => {
  let value = '123'
  let selects = 0
  let clears = 0
  let inputs = 0
  const body = { tagName: 'BODY' }
  const el = {
    tagName: 'INPUT', type: 'number', isConnected: true, isContentEditable: false,
    disabled: false, readOnly: false,
    get value() { return value },
    set value(v) { clears++; value = v },
    getAttribute() { return null },
    getBoundingClientRect() { return { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 } },
    scrollIntoView() {},
    focus() {}, // focus is rejected; document.activeElement stays BODY
    select() { selects++; throw Error('select rejected') },
    dispatchEvent() { inputs++ },
  }
  const doc = {
    activeElement: body, body, title: 'Test',
    querySelector(sel) { return String(sel).includes('data-dsh-ref') ? el : null },
    getElementById() { return null },
  }
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'getSelection', 'Event', 'HTMLInputElement', 'HTMLTextAreaElement',
    `return ${expr}`,
  )(
    doc,
    () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    () => ({ removeAllRanges() {}, addRange() {} }),
    class { constructor(type, opts) { this.type = type; this.opts = opts } },
    undefined,
    undefined,
  )
  const browser = Object.create(BrowserCDP.prototype)
  browser.resolveRef = () => ({})
  browser.rawEvaluate = async (expr) => run(expr)
  await assert.rejects(() => browser.typeRef('b1_1', '42'), /could not be focused/)
  assert.equal(value, '123', 'failed focus must not clear the field value')
  assert.equal(selects, 0, 'failed focus must not call select()')
  assert.equal(clears, 0, 'failed focus must not write the value')
  assert.equal(inputs, 0, 'failed focus must not fire input events')
})

test('engine: a browser sensitive press refusal is never retried on the OS keyboard lane', async () => {
  const fake = makeFakeCdp({ password: true })
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  const fg = { ...fgChrome }
  let osPress = 0
  const driver = {
    slow: false,
    async foreground() { return fg },
    async focus() { return { hwnd: fg.hwnd, field: null } },
    async uia() { return [] },
    async activity() { return { idle: 999999 } },
    async press() { osPress++ },
    async move() {},
    async click() {},
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1200, height: 900 }, review: 'never', settle: 0, platform: 'win32' })
  const engine = new Engine({ driver, guard, platform: 'win32', dataDir: 'C:/Temp/dsh-opensky-test', browser, overlay: () => true })
  await browser.observe(fg, { observationId: null })
  await assert.rejects(
    () => engine.runSteps([{ action: 'press', text: 'shift+a', effect: 'none' }], { skipReview: true, verify: false }),
    /Refused: password field/,
  )
  assert.equal(osPress, 0, 'the OS keyboard fallback must not receive the refused character')
})

test('browser-cdp: text-type sensitive fields (OTP / shown password) are detected in observe, focus and active typing', async () => {
  const attrs = { 'aria-label': '验证码', placeholder: '请输入验证码', name: 'otp', autocomplete: 'one-time-code', role: '' }
  const el = {
    tagName: 'INPUT', type: 'text', isConnected: true, isContentEditable: false, value: '123456',
    getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
    setAttribute(n, v) { attrs[n] = String(v) },
    removeAttribute(n) { delete attrs[n] },
    getBoundingClientRect() { return { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 } },
    scrollIntoView() {}, focus() {}, select() {},
  }
  const doc = {
    querySelector(sel) { return String(sel).includes('data-dsh-ref') ? el : null },
    querySelectorAll(sel) { return String(sel) === '[data-dsh-ref]' ? [] : [el] },
    getElementById() { return null }, activeElement: el, title: 'Test', body: { innerText: 'ok' },
  }
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    `return ${expr}`,
  )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.com/' })

  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await browser.observe(fgChrome, { observationId: 'obs_otp' })
  const observeExpr = fake.methods.filter((m) => m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('data-dsh-ref') && String(m.params?.expression || '').includes('const prefix')).pop()?.params.expression
  const page = run(observeExpr)
  assert.equal(page.elements[0].sensitive, true, 'text input labelled as OTP must be marked sensitive')
  assert.equal(page.elements[0].value, '', 'sensitive value must be cleared in DOM observation')
  assert.equal(page.elements[0].name, '[password field]', 'sensitive label must not leak')

  await browser.typeRef('b1_1', 'x', { screenObsId: 'obs_otp' }).catch(() => {})
  const focusExpr = fake.methods.filter((m) => m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('data-dsh-ref') && String(m.params?.expression || '').includes('querySelector')).pop()?.params.expression
  assert.equal(run(focusExpr).sensitive, true, 'ref typing must refuse a sensitive text field before modifying it')
  assert.equal(el.value, '123456', 'sensitive field value must not be modified by the refusal')

  await browser.typeActive('654321')
  const activeExpr = fake.methods.filter((m) => m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('document.activeElement')).pop()?.params.expression
  assert.equal(run(activeExpr).sensitive, true, 'active typing must refuse a sensitive text field')
})

test('browser-cdp: active password input inside an open shadow root is detected for typing and shortcuts', async () => {
  const attrs = { role: '', name: 'user_password', 'aria-label': 'Password' }
  const inner = {
    tagName: 'INPUT', type: 'password', isConnected: true, isContentEditable: false, value: 'old', className: '',
    getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
    getRootNode() { return shadowRoot },
  }
  const shadowRoot = { activeElement: inner, getElementById() { return null } }
  const host = { tagName: 'MY-LOGIN', shadowRoot }
  const doc = {
    activeElement: host, body: {}, documentElement: {}, title: 'Test',
    getElementById() { return null },
  }
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    `return ${expr}`,
  )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.com/' })
  const browser = Object.create(BrowserCDP.prototype)
  browser.rawEvaluate = async (expr) => run(expr)
  const dispatched = []
  browser.cdp = async (method, params) => { dispatched.push({ method, params }) }
  await assert.rejects(
    () => browser.typeActive('hunter2'),
    (e) => e?.code === 'SENSITIVE_FIELD_REFUSED',
    'typeActive must follow shadowRoot.activeElement and refuse password input',
  )
  assert.deepEqual(dispatched, [], 'no Input.insertText may be dispatched')
  await assert.rejects(
    () => browser.pressShortcut('enter'),
    (e) => e?.code === 'SENSITIVE_FIELD_REFUSED',
    'pressShortcut must probe the deep active element and refuse password submit',
  )
  assert.deepEqual(dispatched, [], 'no key events may be dispatched')
  const focus = await browser.activeFocus()
  assert.equal(focus.sensitive, true)
  assert.equal(focus.label, '')
})

test('browser-cdp: external label text and user_pw-style names mark text inputs sensitive', () => {
  const makeRun = (attrs, labels, byId = {}) => {
    const el = {
      tagName: 'INPUT', type: 'text', id: attrs.id || '', isConnected: true, isContentEditable: false, value: 'x',
      labels,
      getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
      setAttribute(n, v) { attrs[n] = String(v) },
      removeAttribute(n) { delete attrs[n] },
      getBoundingClientRect() { return { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 } },
      scrollIntoView() {}, focus() {}, select() {},
    }
    const doc = {
      querySelector(sel) { return String(sel).includes('data-dsh-ref') ? el : null },
      querySelectorAll(sel) { return String(sel) === '[data-dsh-ref]' ? [] : [el] },
      getElementById(id) { return byId[id] || null }, activeElement: el, title: 'Test', body: { innerText: 'ok' },
    }
    return (expr) => new Function(
      'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
      `return ${expr}`,
    )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.com/' })
  }
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  return (async () => {
    await browser.observe(fgChrome, { observationId: 'obs_label' })
    const observeExpr = fake.methods.filter((m) => m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('data-dsh-ref') && String(m.params?.expression || '').includes('const prefix')).pop()?.params.expression
    const byLabel = makeRun({ id: 'field-x' }, [{ innerText: '密码' }])(observeExpr)
    assert.equal(byLabel.elements[0].sensitive, true, 'text input named by an external 密码 label must be sensitive')
    assert.equal(byLabel.elements[0].value, '', 'its value must be cleared')
    const byAria = makeRun({ 'aria-describedby': 'hint' }, null, { hint: { textContent: '请输入验证码' } })(observeExpr)
    assert.equal(byAria.elements[0].sensitive, true, 'aria-describedby text must be considered')
    const byName = makeRun({ name: 'user_pw' }, null)(observeExpr)
    assert.equal(byName.elements[0].sensitive, true, 'user_pw field name must be sensitive')
    const normal = makeRun({ name: 'username', placeholder: '昵称' }, null)(observeExpr)
    assert.equal(normal.elements[0].sensitive, false, 'ordinary nickname input stays editable')
    const card = makeRun({ name: 'card', placeholder: 'Card number' }, null)(observeExpr)
    assert.equal(card.elements[0].sensitive, true, 'card-number inputs must be treated as sensitive even without autocomplete hints')
    const cnCard = makeRun({ 'aria-label': '请填写银行卡号' }, null)(observeExpr)
    assert.equal(cnCard.elements[0].sensitive, true, 'Chinese card-number labels must be treated as sensitive')
  })()
})

test('browser-cdp: typeRef clears inputs whose select() is unsupported without relying on select', async () => {
  const attrs = { 'aria-label': '数量', role: '' }
  let selected = 0
  const el = {
    tagName: 'INPUT', type: 'number', isConnected: true, isContentEditable: false, value: '42',
    getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
    setAttribute(n, v) { attrs[n] = String(v) },
    getBoundingClientRect() { return { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 } },
    scrollIntoView() {}, focus() {},
    select() { selected++; throw Error('InvalidStateError') },
    dispatchEvent() { return true },
  }
  const doc = {
    querySelector(sel) { return String(sel).includes('data-dsh-ref') ? el : null },
    querySelectorAll() { return [] }, getElementById() { return null },
    activeElement: el, title: 'Test', body: { innerText: 'ok' },
  }
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    `return ${expr}`,
  )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.com/' })
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await browser.observe(fgChrome, { observationId: 'obs_num' })
  await browser.typeRef('b1_1', '', { screenObsId: 'obs_num' })
  const focusExpr = fake.methods.filter((m) => m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('data-dsh-ref') && String(m.params?.expression || '').includes('querySelector')).pop()?.params.expression
  const res = run(focusExpr)
  assert.equal(res.ok, true)
  assert.equal(res.inserted, true)
  assert.equal(el.value, '', 'empty typeRef must clear the value without select()')
  assert.equal(selected, 0)
})

test('browser-cdp: typeRef rejects non-text inputs such as checkbox without mutating them', async () => {
  const attrs = { 'aria-label': '同意', role: '' }
  let focused = 0
  let dispatched = 0
  const el = {
    tagName: 'INPUT', type: 'checkbox', isConnected: true, isContentEditable: false, value: 'on',
    getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
    setAttribute(n, v) { attrs[n] = String(v) },
    getBoundingClientRect() { return { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 } },
    scrollIntoView() {}, focus() { focused++ }, select() {},
    dispatchEvent() { dispatched++; return true },
  }
  const doc = {
    querySelector(sel) { return String(sel).includes('data-dsh-ref') ? el : null },
    querySelectorAll() { return [] }, getElementById() { return null },
    activeElement: el, title: 'Test', body: { innerText: 'ok' },
  }
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    `return ${expr}`,
  )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.com/' })
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await browser.observe(fgChrome, { observationId: 'obs_checkbox' })
  await browser.typeRef('b1_1', 'x', { screenObsId: 'obs_checkbox' }).catch(() => {})
  const focusExpr = fake.methods.filter((m) => m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('data-dsh-ref') && String(m.params?.expression || '').includes('querySelector')).pop()?.params.expression
  const res = run(focusExpr)
  assert.equal(res.ok, true)
  assert.equal(res.editable, false, 'checkbox must not be treated as an editable text field')
  assert.equal(el.value, 'on', 'refusing a checkbox must not clear its value')
  assert.equal(focused, 0, 'refusing a checkbox must not move focus')
  assert.equal(dispatched, 0, 'refusing a checkbox must not fire an input event')
})

test('browser-cdp: clear-value fallback writes through the native value setter for framework-controlled inputs', () => {
  const src = [readFileSync(new URL('../browser-cdp.js', import.meta.url), 'utf8'), readFileSync(new URL('../runtime/cdp-actions.js', import.meta.url), 'utf8'), readFileSync(new URL('../runtime/cdp-actions-click.js', import.meta.url), 'utf8'), readFileSync(new URL('../runtime/cdp-dom-scripts.js', import.meta.url), 'utf8')].join('\n')
  assert.match(src, /Object\.getOwnPropertyDescriptor\(proto, 'value'\)/)
  assert.match(src, /desc\.set\.call\(el, value\)/)
  assert.match(src, /typeof HTMLInputElement !== 'undefined'/)
})

test('browser-cdp: activeFocus returns DOM focus details and compiles inside the page', async () => {
  const focus = { tag: 'div', type: '', role: '', editable: true, sensitive: false, label: '输入消息', className: 'tiptap ProseMirror ProseMirror-focused', contentEditable: true, focusedByClass: true }
  const fake = makeFakeCdp({ focus })
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await browser.observe(fgChrome, { observationId: 'obs_focus' })
  const got = await browser.activeFocus()
  assert.deepEqual(got, focus)
  const evalCall = fake.methods.filter((m) => m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('focusedByClass')).pop()
  assert.ok(evalCall, 'activeFocus must evaluate a DOM expression')
  assert.doesNotThrow(() => new Function('document', `return ${evalCall.params.expression}`))
})

test('engine: get_state prefers CDP activeFocus for the Focus line when a page is attached', async () => {
  const focus = { tag: 'div', type: '', role: '', editable: true, sensitive: false, label: '输入消息', className: 'tiptap ProseMirror ProseMirror-focused', contentEditable: true, focusedByClass: true }
  const fake = makeFakeCdp({ focus })
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  const fg = { ...fgChrome, hwnd: '123', title: '豆包 - Google Chrome' }
  const driver = {
    slow: false,
    async foreground() { return fg },
    async focus() { return { hwnd: fg.hwnd, field: { name: fg.title, role: 'document', className: 'Chrome_RenderWidgetHostHWND', editable: false, containerOnly: true, rect: [0, 0, 1000, 900] } } },
    async uia() { return [] },
    async activity() { return { idle: 999999 } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1200, height: 900 }, review: 'never', settle: 0, platform: 'win32' })
  guard.dataDir = 'C:/Temp/dsh-opensky-test'
  const engine = new Engine({ driver, guard, platform: 'win32', dataDir: guard.dataDir, browser, overlay: () => true })
  await browser.observe(fg, { observationId: null })
  const out = await engine.runSteps([{ action: 'get_state', effect: 'none' }], { skipReview: true, verify: false })
  assert.match(out.result, /Focus: contenteditable "输入消息".*\[source=cdp, confidence=high\]/)
  assert.doesNotMatch(out.result, /UIA only returned the document container/)
})

test('engine: get_state does not attach stale CDP focus from an older window than the current foreground', async () => {
  const focus = { tag: 'div', editable: true, sensitive: false, label: '旧页面输入框', className: 'ProseMirror', contentEditable: true }
  const fake = makeFakeCdp({ focus })
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  const oldFg = { ...fgChrome, hwnd: '123', title: '豆包 - Google Chrome' }
  const newFg = { hwnd: '555', title: '记事本', process: 'Notepad', exe: 'notepad.exe', pid: 77, rect: [0, 0, 800, 600], dpi: 96 }
  const driver = {
    slow: false,
    async foreground() { return newFg },
    async focus() { return { hwnd: newFg.hwnd, field: { name: '', role: 'edit', className: '', editable: true, rect: [10, 10, 100, 30] } } },
    async uia() { return [] },
    async activity() { return { idle: 999999 } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 800, height: 600 }, review: 'never', settle: 0, platform: 'win32' })
  guard.dataDir = 'C:/Temp/dsh-opensky-test'
  guard.observation = { id: 'obs_old', window: oldFg.hwnd, title: oldFg.title, app: oldFg, items: [] }
  const engine = new Engine({ driver, guard, platform: 'win32', dataDir: guard.dataDir, browser, overlay: () => true })
  await browser.observe(oldFg, { observationId: 'obs_old' })
  const out = await engine.runSteps([{ action: 'get_state', effect: 'none' }], { skipReview: true, verify: false })
  assert.match(out.result, /Window: "记事本"/)
  assert.match(out.result, /\[source=uia, confidence=high\]/)
  assert.doesNotMatch(out.result, /旧页面输入框|source=cdp/)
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

test('browser-cdp: live browser hints reuse the verified page attachment while re-reading DOM each snapshot', async () => {
  const fake = makeFakeCdp()
  let fetches = 0
  const fetchImpl = async (...args) => { fetches++; return fake.fetchImpl(...args) }
  const browser = new BrowserCDP({ disabled: false, fetchImpl, openSocket: fake.openSocket, log: () => {} })
  const runner = new LiveRunner({
    llm: {}, route: { provider: 'p', model: 'm' }, attachments: {},
    engine: { guard: null }, driver: { foreground: async () => fgChrome }, browser,
  })
  const domObserves = () => fake.methods.filter((m) =>
    m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('const prefix = "b')).length
  const first = await runner.browserHint('obs_reuse_1', fgChrome)
  assert.match(first, /^Browser DOM \(CDP, DOM-first/)
  assert.equal(fetches, 1)
  assert.equal(domObserves(), 1)
  const before = fake.methods.length
  const second = await runner.browserHint('obs_reuse_2', fgChrome)
  assert.match(second, /^Browser DOM \(CDP, DOM-first/)
  assert.equal(fetches, 1, 'repeated live hints must not re-list CDP targets when the verified attachment is still visible')
  assert.equal(domObserves(), 2, 'each live hint still runs a fresh DOM observation')
  assert.equal(fake.methods.length - before, 1, 'a reused live hint needs only the single DOM observation round-trip')
  assert.equal(browser.current(fgChrome).screenObsId, 'obs_reuse_2')
})

test('browser-cdp: a reused attachment whose fresh scan reports a hidden or different page falls back to a full fresh attach', async () => {
  const browser = new BrowserCDP({ disabled: false, log: () => {} })
  const att = {
    id: 'page-1', title: '豆包', pageTitle: '豆包', url: 'https://www.doubao.com/chat/',
    wsUrl: 'ws://127.0.0.1:9222/devtools/page/page-1', hwnd: fgChrome.hwnd, fgTitle: fgChrome.title,
    fg: fgChrome, at: 1,
  }
  browser.conn = { closed: false }
  browser.attached = att
  const attachCalls = []
  browser.attachForForeground = async (fg, opts) => {
    attachCalls.push(opts)
    browser.conn = { closed: false }
    browser.attached = att
    return att
  }
  let scans = 0
  browser.rawEvaluate = async () => {
    scans++
    if (scans === 1) return { ok: true, visibility: 'hidden', title: '豆包', url: att.url, elements: [] }
    return { ok: true, visibility: 'visible', title: '新页面', url: 'https://example.com/', elements: [] }
  }
  // Fresh attach validates the new visible page itself; the first tentative
  // scan is discarded because it reported a hidden page.
  const page = await browser.observe(fgChrome, { fresh: true, freshAttach: false, observationId: 'obs_fb' })
  assert.equal(scans, 2)
  assert.equal(attachCalls.length, 1)
  assert.equal(attachCalls[0].fresh, true)
  assert.equal(page.title, '新页面')
  assert.equal(browser.current(fgChrome).screenObsId, 'obs_fb')
})

test('browser-cdp: invalidate drops a late observation and bindScreenObservation requires the matching token', async () => {
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  const original = browser.rawEvaluate.bind(browser)
  let enteredResolve; let release
  const entered = new Promise((r) => { enteredResolve = r })
  const gate = new Promise((r) => { release = r })
  browser.rawEvaluate = async (expr, opts) => {
    if (String(expr).includes('const prefix = "b')) { enteredResolve(); await gate }
    return original(expr, opts)
  }
  const pending = browser.observe(fgChrome, { fresh: true, observationId: null })
  await entered
  browser.invalidate()
  release()
  assert.equal(await pending, null, 'a scan invalidated mid-flight must not install a new observation')
  assert.equal(browser.current(fgChrome), null)
  browser.rawEvaluate = original
  const live = await browser.observe(fgChrome, { fresh: true, observationId: null })
  assert.ok(live?.obsId)
  assert.equal(browser.bindScreenObservation('obs_x', 'wrong-token'), false)
  assert.equal(browser.bindScreenObservation('obs_x', live.obsId), true)
  assert.equal(browser.current(fgChrome).screenObsId, 'obs_x')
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

test('browser-cdp: close during a pending WebSocket attach closes the late socket instead of leaking it', async () => {
  const fake = makeFakeCdp()
  let enteredResolve
  let release
  const entered = new Promise((resolve) => { enteredResolve = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  const browser = new BrowserCDP({
    disabled: false,
    fetchImpl: fake.fetchImpl,
    openSocket: async () => {
      enteredResolve()
      await gate
      return fake.socket
    },
    log: () => {},
  })
  const pending = browser.attachForForeground(fgChrome)
  await entered
  browser.close()
  release()
  assert.equal(await pending, null)
  assert.equal(fake.socket.closed, true, 'late socket must be closed after browser.close()')
  assert.equal(browser.conn, null)
  assert.equal(browser.attached, null)
})

test('openWebSocket rejects promptly when a native WebSocket closes before opening', async () => {
  const prev = globalThis.WebSocket
  class ClosingSocket {
    constructor() {
      this.readyState = 0
      setTimeout(() => { this.readyState = 3; this.onclose?.({}) }, 5)
    }
    close() {}
    send() {}
  }
  globalThis.WebSocket = ClosingSocket
  try {
    const opened = openWebSocket('ws://127.0.0.1:1/devtools/page/x', 5000)
    const verdict = await Promise.race([
      opened.then(() => 'resolved', (e) => `rejected:${e.message}`),
      new Promise((r) => setTimeout(() => r('hung'), 300)),
    ])
    assert.match(verdict, /^rejected:.*closed before open/)
  } finally {
    globalThis.WebSocket = prev
  }
})

test('openWebSocket rejects promptly when the raw fallback socket closes before the upgrade', async () => {
  const prev = globalThis.WebSocket
  globalThis.WebSocket = undefined
  const server = net.createServer((socket) => { socket.destroy() })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const opened = openWebSocket(`ws://127.0.0.1:${port}/devtools/page/x`, 5000)
    const verdict = await Promise.race([
      opened.then(() => 'resolved', (e) => `rejected:${e.message}`),
      new Promise((r) => setTimeout(() => r('hung'), 500)),
    ])
    assert.match(verdict, /^rejected:/)
  } finally {
    globalThis.WebSocket = prev
    await new Promise((resolve) => server.close(resolve))
  }
})

test('openWebSocket rejects a 101 upgrade with an invalid Sec-WebSocket-Accept', async () => {
  const prev = globalThis.WebSocket
  globalThis.WebSocket = undefined
  const server = net.createServer((socket) => {
    socket.once('data', () => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: wrong-accept\r\n\r\n')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const opened = openWebSocket(`ws://127.0.0.1:${port}/devtools/page/x`, 2000)
    await assert.rejects(opened, /invalid Sec-WebSocket-Accept/)
  } finally {
    globalThis.WebSocket = prev
    await new Promise((resolve) => server.close(resolve))
  }
})

test('openWebSocket rejects oversized control frames instead of buffering or echoing them', async () => {
  const prev = globalThis.WebSocket
  globalThis.WebSocket = undefined
  const { createHash } = await import('node:crypto')
  const server = net.createServer((socket) => {
    socket.once('data', (chunk) => {
      const m = /Sec-WebSocket-Key:\s*([^\r\n]+)/i.exec(String(chunk))
      const key = m ? m[1].trim() : ''
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      )
      // Valid handshake, then an RFC-invalid 130-byte ping control frame.
      setTimeout(() => {
        const frame = Buffer.alloc(4 + 130)
        frame[0] = 0x89 // FIN + ping
        frame[1] = 126
        frame.writeUInt16BE(130, 2)
        try { socket.write(frame) } catch {}
      }, 20)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const facade = await openWebSocket(`ws://127.0.0.1:${port}/devtools/page/x`, 2000)
    const err = await new Promise((resolve) => {
      facade.onerror = (e) => resolve(e)
      facade.onclose = () => resolve(null)
      setTimeout(() => resolve(null), 500)
    })
    assert.ok(err, 'oversized control frame must surface a protocol error')
    assert.match(err.message, /control frame/i)
  } finally {
    globalThis.WebSocket = prev
    await new Promise((resolve) => server.close(resolve))
  }
})

test('openWebSocket reassembles a single frame split across TCP chunks before parsing', async () => {
  const prev = globalThis.WebSocket
  globalThis.WebSocket = undefined
  const { createHash } = await import('node:crypto')
  const payload = JSON.stringify({ id: 1, result: { ok: 'x'.repeat(320) } })
  const body = Buffer.from(payload)
  const header = Buffer.from([0x81, 126, body.length >> 8, body.length & 0xff])
  const frame = Buffer.concat([header, body])
  const server = net.createServer((socket) => {
    socket.once('data', (chunk) => {
      const m = /Sec-WebSocket-Key:\s*([^\r\n]+)/i.exec(String(chunk))
      const key = m ? m[1].trim() : ''
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      )
      setTimeout(() => {
        try {
          socket.write(frame.subarray(0, 10))
          setTimeout(() => { try { socket.write(frame.subarray(10)) } catch {} }, 40)
        } catch {}
      }, 20)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const facade = await openWebSocket(`ws://127.0.0.1:${port}/devtools/page/x`, 2000)
    const messages = []
    const errors = []
    await new Promise((resolve) => {
      let timer = null
      facade.onmessage = (ev) => {
        messages.push(ev.data)
        clearTimeout(timer)
        timer = setTimeout(resolve, 60)
      }
      facade.onerror = (e) => { errors.push(e); resolve() }
      setTimeout(resolve, 600)
    })
    assert.equal(errors.length, 0, 'a valid frame split across TCP chunks must not surface an error')
    assert.deepEqual(messages, [payload], 'the complete payload must be delivered once')
    facade.close()
  } finally {
    globalThis.WebSocket = prev
    await new Promise((resolve) => server.close(resolve))
  }
})

test('openWebSocket fails closed on masked frames and invalid continuation sequences', async () => {
  const prev = globalThis.WebSocket
  globalThis.WebSocket = undefined
  const { createHash } = await import('node:crypto')
  const serveFrames = (buildFrames) => net.createServer((socket) => {
    socket.once('data', (chunk) => {
      const m = /Sec-WebSocket-Key:\s*([^\r\n]+)/i.exec(String(chunk))
      const key = m ? m[1].trim() : ''
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      )
      setTimeout(() => { try { socket.write(buildFrames()) } catch {} }, 20)
    })
  })
  const expectProtocolError = async (buildFrames, pattern) => {
    const server = serveFrames(buildFrames)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    try {
      const facade = await openWebSocket(`ws://127.0.0.1:${port}/devtools/page/x`, 2000)
      const err = await new Promise((resolve) => {
        facade.onerror = (e) => resolve(e)
        facade.onclose = () => resolve(null)
        setTimeout(() => resolve(null), 500)
      })
      assert.ok(err, 'invalid frame must surface a protocol error')
      assert.match(err.message, pattern)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  }
  try {
    // Server frames must be unmasked (RFC 6455 section 5.1).
    await expectProtocolError(
      () => Buffer.from([0x81, 0x82, 0x01, 0x02, 0x03, 0x04, 0x28, 0x55]),
      /Masked CDP WebSocket frame/,
    )
    // Continuation without an open fragmented message.
    await expectProtocolError(
      () => Buffer.from([0x80, 0x02, 0x7b, 0x7d]),
      /Unexpected CDP WebSocket continuation frame/,
    )
    // A new data frame while a fragmented message is still open.
    await expectProtocolError(
      () => Buffer.concat([Buffer.from([0x01, 0x02, 0x7b, 0x22]), Buffer.from([0x81, 0x01, 0x7d])]),
      /data frame while fragmented/,
    )

    // Normal fragmented text messages still assemble correctly.
    const server = serveFrames(() => Buffer.concat([
      Buffer.from([0x01, 0x02, 0x7b, 0x22]), Buffer.from([0x80, 0x01, 0x7d]),
    ]))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    try {
      const facade = await openWebSocket(`ws://127.0.0.1:${port}/devtools/page/x`, 2000)
      const data = await new Promise((resolve) => {
        facade.onmessage = (ev) => resolve(ev.data)
        setTimeout(() => resolve(null), 500)
      })
      assert.equal(data, '{"}')
      facade.close()
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  } finally {
    globalThis.WebSocket = prev
  }
})

test('browser-cdp: a failed fresh observation invalidates the old DOM snapshot', async () => {
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({
    disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {},
  })
  const first = await browser.observe(fgChrome, { fresh: true, observationId: 'obs_1' })
  assert.ok(first?.elements?.length)
  assert.ok(browser.current(fgChrome))
  browser.rawEvaluate = async () => ({ ok: false })
  const second = await browser.observe(fgChrome, { fresh: true, observationId: 'obs_2' })
  assert.equal(second, null)
  assert.equal(browser.current(fgChrome), null, 'old DOM refs must not survive a failed re-observation')
  assert.equal(await browser.ensureObserved(fgChrome), null)
  assert.equal(browser.findRefByText('发送'), null)
})

test('browser-cdp: same-title foreground switch invalidates cached DOM and shifted keys keep their real text', async () => {
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({
    disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {},
  })
  await browser.observe(fgChrome, { observationId: 'obs_1' })
  assert.ok(browser.current(fgChrome))
  assert.equal(browser.current({ ...fgChrome, hwnd: 'other-chrome-window' }), null)
  assert.equal(buildKeyDef('shift+a').text, 'A')
  assert.equal(buildKeyDef('shift+1').text, '!')
  assert.equal(buildKeyDef('shift+1').key, '!')
  assert.equal(buildKeyDef('shift+1').code, 'Digit1')
  assert.equal(buildKeyDef('shift+/').key, '?')
  assert.equal(buildKeyDef('ctrl+shift+1').key, '!')
  await browser.pressShortcut('ctrl+a')
  await browser.pressShortcut('shift+a')
  await browser.pressShortcut('enter')
  const keys = fake.methods.filter((m) => m.method === 'Input.dispatchKeyEvent').map((m) => m.params)
  assert.equal(keys[0].type, 'rawKeyDown', 'ctrl shortcut must not generate a stray character')
  assert.equal(keys[0].text, undefined)
  assert.equal(keys[2].type, 'keyDown')
  assert.equal(keys[2].text, 'A')
  assert.equal(keys[4].type, 'keyDown')
  assert.equal(keys[4].text, '\r', 'Enter keeps its newline character for forms and editable fields')
})

test('browser-cdp: programmatic scrolling is instant so smooth-scroll pages cannot shift click coordinates mid-animation', () => {
  const src = [readFileSync(new URL('../browser-cdp.js', import.meta.url), 'utf8'), readFileSync(new URL('../runtime/cdp-actions.js', import.meta.url), 'utf8'), readFileSync(new URL('../runtime/cdp-actions-click.js', import.meta.url), 'utf8'), readFileSync(new URL('../runtime/cdp-dom-scripts.js', import.meta.url), 'utf8')].join('\n')
  const scrolls = src.match(/scrollIntoView\(\{[^}]*\}\)/g) || []
  assert.ok(scrolls.length >= 2)
  for (const call of scrolls) assert.match(call, /behavior:\s*'instant'/, `scrollIntoView must bypass CSS smooth scroll: ${call}`)
})

test('browser-cdp: ref clicks scroll partially visible elements and aim at the visible intersection centre', () => {
  const src = [readFileSync(new URL('../browser-cdp.js', import.meta.url), 'utf8'), readFileSync(new URL('../runtime/cdp-actions.js', import.meta.url), 'utf8'), readFileSync(new URL('../runtime/cdp-actions-click.js', import.meta.url), 'utf8'), readFileSync(new URL('../runtime/cdp-dom-scripts.js', import.meta.url), 'utf8')].join('\n')
  assert.match(src, /r\.left < 0 \|\| r\.top < 0 \|\| r\.right > innerWidth \|\| r\.bottom > innerHeight/)
  assert.match(src, /const vx0 = Math\.max\(0, r\.left\), vy0 = Math\.max\(0, r\.top\)/)
  assert.match(src, /x: \(vx0 \+ vx1\) \/ 2, y: \(vy0 \+ vy1\) \/ 2/)
})

test('browser-cdp: password-word buttons stay normal controls instead of sensitive fields', async () => {
  const attrs = { id: 'toggle-password', 'aria-label': '显示密码', title: 'Show password' }
  const el = {
    tagName: 'BUTTON', type: 'button', id: 'toggle-password', isContentEditable: false, value: '', innerText: '显示密码',
    getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
    setAttribute(n, v) { attrs[n] = String(v) }, removeAttribute(n) { delete attrs[n] },
    getBoundingClientRect() { return { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 } },
  }
  const doc = {
    querySelector() { return null },
    querySelectorAll(sel) { return String(sel) === '[data-dsh-ref]' ? [] : [el] },
    getElementById() { return null }, activeElement: el, title: 'Login', body: { innerText: 'Show password' },
  }
  const win = {
    addEventListener() {},
    removeEventListener() {},
  }
  const run = (expr) => new Function(
    'window', 'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    'setTimeout', 'clearTimeout',
    `return ${expr}`,
  )(win, doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.com/' }, setTimeout, clearTimeout)
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await browser.observe(fgChrome, { observationId: 'obs_btn' })
  const observeExpr = fake.methods.filter((m) => m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('const prefix')).pop()?.params.expression
  const page = run(observeExpr)
  assert.equal(page.elements[0].sensitive, false, 'a button mentioning password is not a password field')
  assert.equal(page.elements[0].name, '显示密码', 'button label must not be replaced with [password field]')

  const probe = new BrowserCDP({ disabled: false })
  probe.rawEvaluate = async (expr) => run(expr)
  probe.cdp = async () => ({})
  await probe.pressShortcut('enter')
  assert.equal(await probe.typeActive('x'), false, 'active button is not an editable field')
})

test('browser-cdp: malformed shortcut chords with empty components are rejected', () => {
  const browser = new BrowserCDP({ disabled: false })
  assert.equal(browser.supportsShortcut('ctrl+a'), true)
  for (const bad of ['ctrl++a', '+delete', 'ctrl+enter+', 'ctrl+++a']) {
    assert.equal(browser.supportsShortcut(bad), false, `malformed chord must be rejected: ${bad}`)
  }
})

test('browser-cdp: hasText searches past the 60000-character page text truncation', async () => {
  const browser = new BrowserCDP({ disabled: false })
  const long = 'a'.repeat(70000) + ' needle ' + 'b'.repeat(10)
  browser.pageText = async (max) => String(long).slice(0, max)
  assert.equal(await browser.hasText('needle'), true, 'text past char 60000 must still be found')
  assert.equal(await browser.hasText('needle', { state: 'disappear' }), false, 'present text past the cutoff must not look disappeared')
})

test('browser-cdp: long DOM observations keep in-view controls before the 240-element cap', async () => {
  const makeButton = (name, top) => {
    const attrs = {}
    return {
      tagName: 'BUTTON', type: 'button', id: '', disabled: false, isContentEditable: false, innerText: name,
      getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
      setAttribute(n, v) { attrs[n] = String(v) }, removeAttribute(n) { delete attrs[n] },
      getBoundingClientRect() { return { left: 10, top, right: 110, bottom: top + 30, width: 100, height: 30 } },
    }
  }
  const buttons = []
  for (let i = 0; i < 245; i++) buttons.push(makeButton(`Offscreen ${i}`, 2000))
  buttons.push(makeButton('Visible 245', 100))
  buttons.push(makeButton('Visible 246', 140))
  const doc = {
    querySelector() { return null },
    querySelectorAll(sel) { return String(sel) === '[data-dsh-ref]' ? [] : buttons },
    getElementById() { return null }, activeElement: null, title: 'Long page', body: { innerText: 'Long page' },
  }
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    `return ${expr}`,
  )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 1200, { href: 'https://example.com/long' })
  const fake = makeFakeCdp()
  const browser = new BrowserCDP({ disabled: false, fetchImpl: fake.fetchImpl, openSocket: fake.openSocket, log: () => {} })
  await browser.observe(fgChrome, { observationId: 'obs_long' })
  const observeExpr = fake.methods.filter((m) => m.method === 'Runtime.evaluate' && String(m.params?.expression || '').includes('const prefix')).pop()?.params.expression
  const page = run(observeExpr)
  assert.equal(page.elements[0].name, 'Visible 245')
  assert.equal(page.elements[1].name, 'Visible 246')
  assert.equal(page.elements[0].inView, true)
  assert.equal(page.elements.some((e) => !e.inView), true)
  assert.equal(page.elements.length, 24)
  assert.equal(page.interactiveCount, 240)
})

test('browser-cdp: scrollBy clamps the wheel delta and returns the effective amount', async () => {
  const browser = new BrowserCDP({ disabled: false })
  browser._viewport = async () => ({ width: 1000, height: 800 })
  const deltas = []
  let offset = 0
  browser.rawEvaluate = async () => offset
  browser.cdp = async (method, params) => {
    if (method === 'Input.dispatchMouseEvent') {
      deltas.push(params.deltaY)
      offset = Math.max(0, Math.min(3000, offset + params.deltaY))
    }
    return {}
  }
  assert.equal(await browser.scrollBy(20000), 3000)
  assert.equal(await browser.scrollBy(-99999), -3000)
  assert.deepEqual(deltas, [3000, -3000])
})

test('browser-cdp: scrollBy reports the real distance moved, not the requested delta', async () => {
  const browser = new BrowserCDP({ disabled: false })
  browser._viewport = async () => ({ width: 1000, height: 800 })
  let offset = 500
  const max = 1200
  const deltas = []
  browser.rawEvaluate = async (expr) => {
    assert.match(expr, /scrollY/)
    return offset
  }
  browser.cdp = async (method, params) => {
    if (method === 'Input.dispatchMouseEvent') {
      deltas.push(params.deltaY)
      offset = Math.max(0, Math.min(max, offset + params.deltaY))
    }
    return {}
  }
  assert.equal(await browser.scrollBy(1000), 700, '500 -> 1200 only moved 700px')
  assert.equal(await browser.scrollBy(1000), 0, 'already at the bottom: no movement')
  assert.equal(await browser.scrollBy(-500), -500)
  assert.equal(offset, 700)
  assert.deepEqual(deltas, [1000, 1000, -500])
})

test('browser-cdp: scrollBy waits for smooth scrolling to settle before reporting distance', async () => {
  const browser = new BrowserCDP({ disabled: false })
  browser._viewport = async () => ({ width: 1000, height: 800 })
  let offset = 0
  let target = 0
  let moving = false
  browser.rawEvaluate = async () => {
    if (moving && offset !== target) {
      const step = Math.min(300, Math.abs(target - offset))
      offset += Math.sign(target - offset) * step
    }
    return offset
  }
  browser.cdp = async (method, params) => {
    if (method === 'Input.dispatchMouseEvent') {
      moving = true
      target = Math.min(2000, offset + params.deltaY)
    }
    return {}
  }
  assert.equal(await browser.scrollBy(1000), 1000, 'animation must be followed until the full delta is applied')
  assert.equal(offset, 1000)
})

test('browser-cdp: scrollBy does not dispatch when the starting offset is unreadable', async () => {
  const browser = new BrowserCDP({ disabled: false })
  browser._viewport = async () => ({ width: 1000, height: 800 })
  let dispatched = false
  browser.rawEvaluate = async () => null
  browser.cdp = async () => { dispatched = true; return {} }
  assert.equal(await browser.scrollBy(500), null, 'null asks the engine to use the native wheel lane')
  assert.equal(dispatched, false, 'no wheel event may be sent without a verified baseline')
})

test('browser-cdp: scrollBy rejects as ambiguous when the post-dispatch offset cannot be read', async () => {
  const browser = new BrowserCDP({ disabled: false })
  browser._viewport = async () => ({ width: 1000, height: 800 })
  let reads = 0
  let dispatched = 0
  browser.rawEvaluate = async () => {
    reads++
    return reads === 1 ? 0 : null
  }
  browser.cdp = async () => { dispatched++; return {} }
  await assert.rejects(() => browser.scrollBy(500), (e) => e?.ambiguousInput === true)
  assert.equal(dispatched, 1, 'wheel is dispatched at most once and never retried through the OS lane')
})