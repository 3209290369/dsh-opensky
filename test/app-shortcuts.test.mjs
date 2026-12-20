import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppShortcutCache, classifyApp, describeShortcutCard } from '../app-shortcuts.js'
import { LiveRunner } from '../live.js'

test('classifyApp uses exe/exePath when the window title is empty', () => {
  assert.equal(classifyApp({ title: '', process: '', exe: 'msedge.exe' }), 'browser')
  assert.equal(classifyApp({ title: '', process: '', exe: 'explorer.exe' }), 'explorer')
  assert.equal(classifyApp({ title: '', process: '', exePath: 'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE' }), 'word')
  assert.equal(classifyApp({ title: 'PowerPoint', process: '', exe: 'POWERPNT.EXE' }), 'powerpoint')
  // "password" must not be classified as Word just because it contains "word".
  assert.equal(classifyApp({ title: 'Password Manager', process: 'AppWindow', exe: 'keeper.exe' }), 'generic')
  // Ordinary words containing "tim"/"excel" must not hijack the shortcut card.
  assert.equal(classifyApp({ title: 'Time & Language - Settings', process: 'ApplicationFrameWindow', exe: 'SystemSettings.exe' }), 'system')
  assert.equal(classifyApp({ title: 'Time - Wikipedia - Google Chrome', process: 'Chrome_WidgetWin_1', exe: 'chrome.exe' }), 'browser')
  assert.equal(classifyApp({ title: 'Excellent Notes', process: 'AppWindow', exe: 'notes.exe' }), 'generic')
  // Real chat/Excel executables still classify as before.
  assert.equal(classifyApp({ title: 'TIM', process: 'TXGuiFoundation', exe: 'TIM.exe' }), 'chat')
  assert.equal(classifyApp({ title: 'Book1 - Excel', process: 'XLMAIN', exe: 'EXCEL.EXE' }), 'excel')
  assert.equal(classifyApp({ title: '', process: 'CASCADIA_HOSTING_WINDOW_CLASS', exePath: 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal\\WindowsTerminal.exe' }), 'terminal')
})

test('classifyApp prioritizes known executables over chat words in document or folder titles', () => {
  assert.equal(classifyApp({ title: '豆包方案.docx - Word', process: 'OpusApp', exe: 'WINWORD.EXE' }), 'word')
  assert.equal(classifyApp({ title: '豆包笔记 - 记事本', process: 'Notepad', exe: 'notepad.exe' }), 'notepad')
  assert.equal(classifyApp({ title: '豆包素材', process: 'CabinetWClass', exe: 'explorer.exe' }), 'explorer')
  assert.equal(classifyApp({ title: '豆包日志 - Windows Terminal', process: 'CASCADIA_HOSTING_WINDOW_CLASS', exe: 'WindowsTerminal.exe' }), 'terminal')
  assert.equal(classifyApp({ title: '豆包脚本 - Visual Studio Code', process: 'Chrome_WidgetWin_1', exe: 'Code.exe' }), 'editor')
})

test('shortcut cache persists for the same pid only and dispose clears entries, file and exit listener', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shortcut-cache-'))
  const before = process.listenerCount('exit')
  const cache = new AppShortcutCache({ dataDir: dir })
  const card = cache.get({ title: '豆包', process: 'Chrome_WidgetWin_1', exe: 'Doubao.exe' })
  assert.equal(card.category, 'chat')
  const file = join(dir, 'app-shortcuts.cache.json')
  assert.equal(existsSync(file), true)
  // Another cache instance (different pid simulation is not possible with real
  // process.pid, but a fresh owner with the same pid loads the persisted card).
  const samePid = new AppShortcutCache({ dataDir: dir })
  assert.equal(samePid.get({ title: '豆包', process: 'Chrome_WidgetWin_1', exe: 'Doubao.exe' }).hits, 2)
  samePid.dispose()
  cache.dispose()
  assert.equal(existsSync(file), false)
  assert.equal(cache.entries.size, 0)
  assert.equal(process.listenerCount('exit'), before)
})

test('shortcut cache clears itself 5 minutes (configured ttl) after the last run stops', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shortcut-cache-ttl-'))
  const cache = new AppShortcutCache({ dataDir: dir, ttlMs: 40 })
  cache.runStarted()
  cache.get({ title: '记事本', process: 'Notepad', exe: 'notepad.exe' })
  cache.runEnded()
  assert.equal(cache.entries.size, 1)
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(cache.entries.size, 0)
  assert.equal(cache.lastClearReason, '5min-after-session-stop')
  assert.equal(existsSync(join(dir, 'app-shortcuts.cache.json')), false)
  cache.dispose()
})

test('describeShortcutCard keeps a stable key across window title changes', () => {
  const a = describeShortcutCard({ title: '文档1 - 记事本', process: 'Notepad', exe: 'notepad.exe' })
  const b = describeShortcutCard({ title: '购物清单 - 记事本', process: 'Notepad', exe: 'notepad.exe' })
  assert.equal(a.appKey, b.appKey)
})

test('dynamic UIA shortcuts merge into the card, dedupe against base and persist across title changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shortcut-cache-dyn-'))
  const cache = new AppShortcutCache({ dataDir: dir })
  const app = { title: '记事本', process: 'Notepad', exe: 'notepad.exe' }
  const base = cache.get(app)
  assert.equal(base.dynamic.length, 0)
  const req = cache.beginDynamicScan(app)
  assert.ok(req)
  assert.equal(cache.beginDynamicScan(app), null, 'in-flight scan must not start twice')
  const merged = cache.mergeDynamic(app, [
    { keys: 'Ctrl+Q', use: 'quit without prompt', role: 'menuitem' },
    { keys: 'Control+Shift+S', use: 'duplicate of static Ctrl+Shift+S', role: 'menuitem' },
    { keys: 'Alt+F4', use: 'duplicate of static Alt+F4', role: 'menuitem' },
    { keys: 'Ctrl+Q', use: 'duplicate dynamic', role: 'menuitem' },
    { keys: 'Alt+', use: 'dangling modifier', role: 'menuitem' },
    { keys: 'Ctrl+Shift+', use: 'dangling shift chord', role: 'menuitem' },
    { keys: 'Ctrl+Alt', use: 'modifier-only chord', role: 'menuitem' },
    { keys: 'Ctrl+Ctrl+N', use: 'duplicate modifier', role: 'menuitem' },
    { keys: 'Ctrl+X; rm', use: 'invalid key with delimiter', role: 'menuitem' },
    { keys: 'not a chord', use: 'invalid key', role: 'menuitem' },
    { keys: '', use: 'empty key', role: 'menuitem' },
    { keys: 'shift+ctrl+e', use: 'normalized modifiers', role: 'menuitem' },
    { keys: 'Ctrl+E', use: 'center line', role: 'menuitem' },
  ])
  assert.deepEqual(merged.dynamic.map((d) => d.keys), ['Ctrl+Q', 'Ctrl+Shift+E', 'Ctrl+E'])
  assert.match(merged.text, /Live UIA shortcuts: Ctrl\+Q=quit without prompt; Ctrl\+Shift\+E=normalized modifiers; Ctrl\+E=center line$/)
  assert.ok(merged.dynamicScannedAt > 0)
  assert.equal(cache.beginDynamicScan(app), null, 'scanned entry is not rescanned')
  // Switching tabs/documents changes the title but keeps the scanned shortcuts
  // and must not rewrite the cache file on every live round.
  const cacheFile = join(dir, 'app-shortcuts.cache.json')
  const beforeTitleChange = readFileSync(cacheFile, 'utf8')
  const again = cache.get({ title: '*新文件 - 记事本', process: 'Notepad', exe: 'notepad.exe' })
  assert.equal(readFileSync(cacheFile, 'utf8'), beforeTitleChange, 'title refresh is memory-only')
  assert.equal(again.category, 'notepad')
  assert.equal(again.dynamic.length, 3)
  assert.match(again.text, /Live UIA shortcuts: Ctrl\+Q=quit without prompt; Ctrl\+Shift\+E=normalized modifiers; Ctrl\+E=center line$/)
  // Persisted cache (same pid) keeps the dynamic shortcuts and the scanned mark.
  const reloaded = new AppShortcutCache({ dataDir: dir })
  const loaded = reloaded.get(app)
  assert.equal(loaded.dynamic.length, 3)
  assert.equal(reloaded.beginDynamicScan(app), null)
  reloaded.dispose()
  cache.dispose()
})

test('empty scan falls back to the base card; failed scans back off before retrying', () => {
  let now = 1000
  const cache = new AppShortcutCache({ now: () => now })
  const app = { title: '记事本', process: 'Notepad', exe: 'notepad.exe' }
  const firstReq = cache.beginDynamicScan(app)
  assert.ok(firstReq)
  cache.endDynamicScan(firstReq.key, { failed: true })
  assert.equal(cache.beginDynamicScan(app), null, 'recent failure must back off')
  now += 61_000
  const secondReq = cache.beginDynamicScan(app)
  assert.ok(secondReq)
  const merged = cache.mergeDynamic(app, [])
  assert.equal(merged.dynamic.length, 0)
  assert.equal(merged.text, merged.baseText)
  assert.equal(merged.text.includes('Live UIA shortcuts'), false)
  assert.equal(cache.beginDynamicScan(app), null)
  cache.dispose()
  assert.equal(cache.mergeDynamic(app, [{ keys: 'Ctrl+Q', use: 'after dispose' }]), null)
  assert.equal(cache.entries.size, 0)
})

test('late shortcut scan after cache clear/expiry is dropped and does not resurrect the entry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shortcut-cache-clear-race-'))
  const cache = new AppShortcutCache({ dataDir: dir })
  const app = { title: '记事本', process: 'Notepad', exe: 'notepad.exe' }
  cache.get(app)
  const req = cache.beginDynamicScan(app)
  assert.ok(req)
  cache.clear('5min-after-session-stop')
  assert.equal(cache.entries.size, 0)
  assert.equal(cache.mergeDynamic(app, [{ keys: 'Ctrl+Q', use: 'quit' }], req), null)
  assert.equal(cache.entries.size, 0, 'expired cache must not be recreated by an in-flight scan')
  assert.equal(existsSync(join(dir, 'app-shortcuts.cache.json')), false)
  cache.dispose()
})

test('dynamic shortcuts dedupe chords whose key itself is "=" (Excel Alt+=)', () => {
  const cache = new AppShortcutCache()
  const app = { title: '工作簿1 - Excel', process: 'XLMAIN', exe: 'EXCEL.EXE' }
  cache.get(app)
  const req = cache.beginDynamicScan(app)
  const merged = cache.mergeDynamic(app, [
    { keys: 'Alt+=', use: 'dynamic autosum duplicate' },
    { keys: 'Ctrl+Alt+V', use: 'paste special' },
  ], req)
  assert.equal(merged.dynamic.some((d) => d.keys === 'Alt+='), false, 'base Alt+= must be deduped')
  assert.ok(merged.dynamic.some((d) => d.keys === 'Ctrl+Alt+V'))
  cache.dispose()
})

test('dynamic shortcut scanner accepts lowercase win and rejects non-key names', () => {
  const cache = new AppShortcutCache()
  const app = { title: 'Demo', process: 'demo.exe', exe: 'demo.exe' }
  const req = cache.beginDynamicScan(app)
  const merged = cache.mergeDynamic(app, [
    { keys: 'win+alt+z', use: 'unique windows chord' },
    { keys: 'ctrl++', use: 'zoom in' },
    { keys: 'ctrl+hello', use: 'not a real key' },
    { keys: 'ctrl+shift+tab', use: 'previous tab' },
  ], req)
  assert.deepEqual(merged.dynamic.map((d) => d.keys), ['Alt+Win+Z', 'Ctrl+Plus', 'Ctrl+Shift+Tab'])
  cache.dispose()
})

test('classifyApp keeps real browsers as browser even when the tab title mentions a chat app', () => {
  assert.equal(classifyApp({ title: '豆包 - Google Chrome', process: 'Chrome_WidgetWin_1', exe: 'chrome.exe' }), 'browser')
  assert.equal(classifyApp({ title: '微信网页版 - Microsoft Edge', process: 'Chrome_WidgetWin_1', exe: 'msedge.exe' }), 'browser')
  assert.equal(classifyApp({ title: '豆包', process: 'Chrome_WidgetWin_1', exe: 'Doubao.exe' }), 'chat')
})

test('apps sharing an Electron window class keep separate shortcut cards', () => {
  const doubao = { title: '豆包', process: 'Chrome_WidgetWin_1', exe: 'doubao.exe' }
  const wechat = { title: '微信', process: 'Chrome_WidgetWin_1', exe: 'weixin.exe' }
  assert.notEqual(describeShortcutCard(doubao).appKey, describeShortcutCard(wechat).appKey)
  const cache = new AppShortcutCache()
  const req = cache.beginDynamicScan(doubao)
  cache.mergeDynamic(doubao, [{ keys: 'Ctrl+Alt+V', use: '豆包专属快捷键' }], req)
  const other = cache.get(wechat)
  assert.equal(other.dynamic.length, 0, 'dynamic shortcuts from Doubao must not leak into WeChat')
  assert.equal(cache.needsDynamicScan(wechat), true)
  cache.dispose()
})

test('a disposed cache never resurrects entries or the cache file from late calls', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shortcut-cache-disposed-'))
  const cache = new AppShortcutCache({ dataDir: dir })
  const app = { title: '记事本', process: 'Notepad', exe: 'notepad.exe' }
  cache.get(app)
  const file = join(dir, 'app-shortcuts.cache.json')
  assert.equal(existsSync(file), true)
  cache.dispose()
  assert.equal(existsSync(file), false)
  const card = cache.get(app)
  assert.match(card.text, /记事本/)
  assert.equal(cache.beginDynamicScan(app), null)
  assert.equal(cache.needsDynamicScan(app), false)
  assert.equal(cache.entries.size, 0)
  assert.equal(existsSync(file), false, 'disposed cache must stay deleted')
})

test('scheduleShortcutScan releases its in-flight reservation when the driver returns null', async () => {
  const cache = new AppShortcutCache()
  const app = { title: '记事本', process: 'Notepad', exe: 'notepad.exe' }
  const runner = {
    driver: { async shortcuts() { return null } },
    shortcutCache: cache,
    diag() {},
  }
  LiveRunner.prototype.scheduleShortcutScan.call(runner, app, null)
  assert.equal(cache.scanning.size, 1, 'scan issued')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(cache.scanning.size, 0, 'null result must not leave the app stuck as scanning')
  assert.ok(cache.beginDynamicScan(app), 'a later round can retry the scan')
  cache.dispose()
})

test('dynamic shortcut merge keeps named lock/menu keys accepted by win-host and rejects single non-F keys', () => {
  const cache = new AppShortcutCache()
  const app = { title: '记事本', process: 'Notepad', exe: 'notepad.exe' }
  const req = cache.beginDynamicScan(app)
  assert.ok(req)
  const entry = cache.mergeDynamic(app, [
    { keys: 'Ctrl+CapsLock', use: 'toggle caps lock' },
    { keys: 'Shift+Menu', use: 'context menu' },
    { keys: 'Ctrl+NumLock', use: 'number lock' },
    { keys: 'Alt+ScrollLock', use: 'scroll lock' },
    { keys: 'Ctrl+Pause', use: 'pause output' },
    { keys: 'Menu', use: 'bare menu key' },
    { keys: 'CapsLock', use: 'bare caps key' },
  ], req)
  const keys = entry.dynamic.map((d) => d.keys)
  assert.deepEqual(keys, ['Ctrl+CapsLock', 'Shift+Menu', 'Ctrl+NumLock', 'Alt+ScrollLock', 'Ctrl+Pause'])
  assert.match(entry.text, /Ctrl\+CapsLock/)
  assert.match(entry.text, /Shift\+Menu/)
  cache.dispose()
})

test('shortcut cards do not mislabel Ctrl+Shift+J as a screenshot key', () => {
  const chat = describeShortcutCard({ title: '豆包', process: 'Chrome_WidgetWin_1', exe: 'Doubao.exe' })
  assert.match(chat.text, /Win\+Shift\+S=screenshot to clipboard/)
  assert.doesNotMatch(chat.text, /Ctrl\+Shift\+J/)
  const browser = describeShortcutCard({ title: 'Example - Google Chrome', process: 'Chrome_WidgetWin_1', exe: 'chrome.exe' })
  assert.match(browser.text, /Ctrl\+Shift\+J.*console/)
})

test('loading the shortcut cache prunes expired entries and removes an empty cache file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shortcut-cache-expired-load-'))
  const file = join(dir, 'app-shortcuts.cache.json')
  let now = 1000
  const writer = new AppShortcutCache({ dataDir: dir, ttlMs: 500, now: () => now })
  const appA = { title: '记事本', process: 'Notepad', exe: 'notepad.exe' }
  const appB = { title: '计算器', process: 'ApplicationFrameWindow', exe: 'CalculatorApp.exe' }
  writer.get(appA)
  now = 1700
  writer.get(appB)
  now = 1800
  const loader = new AppShortcutCache({ dataDir: dir, ttlMs: 500, now: () => now })
  assert.equal(loader.entries.size, 1, 'only the still-fresh entry is loaded')
  assert.equal(loader.needsDynamicScan(appA), true)
  assert.equal(loader.needsDynamicScan(appB), true)
  const persisted = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(persisted.entries.length, 1, 'expired entry is pruned from disk immediately')
  loader.dispose()
  writer.dispose()
  assert.equal(existsSync(file), false)

  const dir2 = mkdtempSync(join(tmpdir(), 'shortcut-cache-all-expired-'))
  const file2 = join(dir2, 'app-shortcuts.cache.json')
  let t = 1000
  const writer2 = new AppShortcutCache({ dataDir: dir2, ttlMs: 500, now: () => t })
  writer2.get(appA)
  t = 2000
  const loader2 = new AppShortcutCache({ dataDir: dir2, ttlMs: 500, now: () => t })
  assert.equal(loader2.entries.size, 0)
  assert.equal(existsSync(file2), false, 'cache file is removed when no entries remain')
  loader2.dispose()
  writer2.dispose()
})