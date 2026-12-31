import assert from 'node:assert/strict'
import { hostSource } from './host-source.mjs'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync, utimesSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  ShortcutRegistry, checkShortcutPreconditions, normalizeIntentKey, fingerprintApp,
  DEFAULT_REGISTRY_TTL_MS, REGISTRY_FILE, OVERRIDES_FILE,
} from '../runtime/shortcut-registry.js'
import { SHORTCUT_PACKS } from '../runtime/shortcut-packs.js'
import {
  parseLnk, scanLaunchShortcuts, LaunchShortcutIndex, AUMID_APPS, LAUNCH_SHORTCUT, markLaunchShortcut,
} from '../runtime/launch-shortcuts.js'
import {
  parseActionCommand, isActionIRSyntax, toIR, fromIR, irToStep, compileShortcutStep, summarizeIR,
} from '../runtime/action-ir.js'
import { local, validate } from '../commands.js'
import { cost } from '../cost.js'
import { AppShortcutCache } from '../app-shortcuts.js'
import { Engine, isBuiltinCommand } from '../engine.js'

const chrome = { exe: 'chrome.exe', exePath: 'C:\\Program Files\\Google\\Chrome\\chrome.exe', title: 'New Tab - Google Chrome' }
const notepad = { exe: 'notepad.exe', exePath: 'C:\\Windows\\System32\\notepad.exe', title: '无标题 - 记事本' }

function tempDir(prefix = 'opensky-p1-') {
  return mkdtempSync(join(tmpdir(), prefix))
}

function utf16z(text) {
  return Buffer.from(`${text}\0`, 'utf16le')
}

// Build a small but valid Shell Link buffer with LinkInfo (LocalBasePath +
// CommonPathSuffix) and optional StringData (name + arguments).
function makeLnk({ base = 'C:\\Program Files\\WeChat\\', suffix = 'WeChat.exe', name = '', args = '', relativePath = '' } = {}) {
  const headerSize = 0x1c
  const baseBuf = Buffer.from(`${base}\0`, 'latin1')
  const suffixBuf = Buffer.from(`${suffix}\0`, 'latin1')
  const localBaseOffset = headerSize
  const commonSuffixOffset = localBaseOffset + baseBuf.length
  const linkInfoSize = commonSuffixOffset + suffixBuf.length
  const linkInfo = Buffer.alloc(linkInfoSize)
  linkInfo.writeUInt32LE(linkInfoSize, 0)
  linkInfo.writeUInt32LE(headerSize, 4)
  linkInfo.writeUInt32LE(0x01, 8) // VolumeIDAndLocalBasePath
  linkInfo.writeUInt32LE(localBaseOffset, 16)
  linkInfo.writeUInt32LE(commonSuffixOffset, 24)
  baseBuf.copy(linkInfo, localBaseOffset)
  suffixBuf.copy(linkInfo, commonSuffixOffset)

  let flags = 0x02 | 0x04 | 0x08 | 0x20 // LinkInfo + Name + RelativePath + Arguments
  let strings = Buffer.alloc(0)
  const addString = (s) => {
    const b = utf16z(s)
    const len = Buffer.alloc(2)
    len.writeUInt16LE(s.length + 1, 0) // Shell Link StringData count includes the NUL
    strings = Buffer.concat([strings, len, b])
  }
  addString(name)
  addString(relativePath)
  addString(args)

  const header = Buffer.alloc(0x4c)
  header.writeUInt32LE(0x4c, 0)
  header.writeUInt32LE(flags, 0x14)
  return Buffer.concat([header, linkInfo, strings])
}

test('Phase 1 contract: shortcut packs cover every app category with unique intents', () => {
  const expected = ['browser', 'editor', 'explorer', 'notepad', 'word', 'excel', 'powerpoint', 'terminal', 'chat', 'system', 'generic']
  for (const cat of expected) {
    const pack = SHORTCUT_PACKS[cat]
    assert.ok(Array.isArray(pack) && pack.length >= 5, `${cat} pack exists`)
    const seen = new Set()
    for (const row of pack) {
      const key = normalizeIntentKey(row.intent)
      assert.ok(key && !seen.has(key), `${cat}: duplicate intent ${row.intent}`)
      seen.add(key)
      assert.ok(row.chords.length >= 1 && row.label && row.aliases.length >= 1)
    }
  }
})

test('Phase 1 registry: layered resolution user > builtin > dynamic, ambiguity and literal chords', () => {
  const dir = tempDir()
  const registry = new ShortcutRegistry({ dataDir: dir })
  // Builtin semantic resolution.
  const hit = registry.resolve(chrome, 'address bar')
  assert.equal(hit.intent, 'address-bar')
  assert.equal(hit.chord, 'ctrl+l')
  assert.deepEqual(hit.alternatives, ['alt+d'])
  assert.equal(hit.source, 'builtin')
  assert.equal(registry.resolve(chrome, '保存').chord, 'ctrl+s')
  assert.equal(registry.resolve(chrome, 'ctrl+s').literal, true)
  assert.equal(registry.resolve(chrome, 'f5').literal, true)
  assert.equal(registry.resolve(chrome, 'enter').literal, true)
  assert.equal(registry.resolve(chrome, 'save').intent, 'save')
  assert.equal(registry.resolve(notepad, 'save').chord, 'ctrl+s')
  assert.equal(registry.resolve(notepad, 'address bar'), null)

  // User override replaces the builtin intent and persists.
  registry.setOverride(chrome, 'address bar', 'Ctrl + Shift + L')
  assert.equal(registry.resolve(chrome, 'address bar').chord, 'ctrl+shift+l')
  assert.equal(registry.resolve(chrome, '地址栏').source, 'user')
  const reloaded = new ShortcutRegistry({ dataDir: dir })
  assert.equal(reloaded.resolve(chrome, 'address bar').chord, 'ctrl+shift+l')
  assert.equal(reloaded.forgetOverride(chrome, 'address bar'), true)
  assert.equal(reloaded.resolve(chrome, 'address bar').chord, 'ctrl+l')
  assert.equal(new ShortcutRegistry({ dataDir: dir }).resolve(chrome, 'address bar').chord, 'ctrl+l')

  // Global override applies to other apps; app-specific override wins for same intent.
  reloaded.setOverride('global', '发票', 'ctrl+alt+i')
  assert.equal(reloaded.resolve(notepad, '发票').chord, 'ctrl+alt+i')
  assert.equal(reloaded.resolve(notepad, '发票').appKey, '*')
  reloaded.setOverride(notepad, '发票', 'ctrl+alt+n')
  assert.equal(reloaded.resolve(notepad, '发票').chord, 'ctrl+alt+n')
  assert.equal(reloaded.resolve(chrome, '发票').chord, 'ctrl+alt+i')

  // Ambiguous aliases return candidates instead of guessing.
  reloaded.setOverride(chrome, 'alpha action', 'ctrl+1', { aliases: ['执行这个'] })
  reloaded.setOverride(chrome, 'beta action', 'ctrl+2', { aliases: ['执行这个'] })
  const amb = reloaded.resolve(chrome, '执行这个')
  assert.equal(amb.ambiguous, true)
  assert.equal(amb.candidates.length, 2)
  assert.deepEqual(amb.candidates.map((c) => c.chord), ['ctrl+1', 'ctrl+2'])
  assert.equal(reloaded.resolve(chrome, 'no such intent'), null)

  // Persistence files are separate from the session cache file.
  assert.ok(REGISTRY_FILE && OVERRIDES_FILE)
  assert.throws(() => reloaded.setOverride(chrome, 'bad', 'not a chord'), /Invalid shortcut chord/)
  assert.equal(reloaded.setOverride('*', 'bad2', 'ctrl+alt+q').focus, 'any')
  rmSync(dir, { recursive: true, force: true })
})

test('Phase 1 registry: dynamic scan persistence, TTL and app fingerprint invalidation', () => {
  const dir = tempDir()
  let now = 1_000_000
  const reg = new ShortcutRegistry({ dataDir: dir, now: () => now, ttlMs: 1000 })
  reg.mergeDynamic(chrome, [
    { keys: 'Ctrl+Q', use: 'quit without prompt' },
    { keys: 'Ctrl+E', use: 'center line' },
  ], { scannedAt: now })
  const fresh = reg.dynamicFor(chrome)
  assert.equal(fresh.fresh, true)
  assert.equal(fresh.dynamic.length, 2)
  assert.equal(reg.resolve(chrome, 'quit without prompt').chord, 'ctrl+q')

  // TTL expiry hides stale dynamic rows without deleting overrides.
  now += 1001
  assert.equal(reg.dynamicFor(chrome).fresh, false)
  assert.equal(reg.resolve(chrome, 'quit without prompt'), null)
  reg.setOverride(chrome, '发票', 'ctrl+alt+i')
  const restarted = new ShortcutRegistry({ dataDir: dir, now: () => now + 50, ttlMs: 1000 })
  assert.equal(restarted.dynamicFor(chrome).fresh, false)
  assert.equal(restarted.resolve(chrome, '发票').chord, 'ctrl+alt+i')

  // Fingerprint changes when the executable file, version, locale or window class changes.
  const exe = join(dir, 'chrome.exe')
  writeFileSync(exe, 'v1')
  const app = { ...chrome, exePath: exe }
  const reg2 = new ShortcutRegistry({ dataDir: dir, now: () => 2_000_000, ttlMs: 10_000 })
  const fp1 = fingerprintApp(app, { fsImpl: { statSync: (p) => ({ size: 2, mtimeMs: 1 }) } })
  const fp2 = fingerprintApp({ ...app, version: '2' }, { fsImpl: { statSync: (p) => ({ size: 2, mtimeMs: 1 }) } })
  const fp3 = fingerprintApp({ ...app, locale: 'zh-CN' }, { fsImpl: { statSync: (p) => ({ size: 2, mtimeMs: 1 }) } })
  const fp4 = fingerprintApp({ ...app, windowClass: 'Chrome_WidgetWin_2' }, { fsImpl: { statSync: (p) => ({ size: 2, mtimeMs: 1 }) } })
  assert.notEqual(fp1.signature, fp2.signature)
  assert.notEqual(fp1.signature, fp3.signature)
  assert.notEqual(fp1.signature, fp4.signature)

  reg2.mergeDynamic(app, [{ keys: 'Ctrl+Q', use: 'quit' }], { scannedAt: 2_000_000 })
  assert.equal(reg2.dynamicFor(app).fresh, true)
  // Change the on-disk executable size/mtime: registry invalidates on next read.
  writeFileSync(exe, 'version two, different size')
  const later = new Date(Date.now() + 5000)
  utimesSync(exe, later, later)
  assert.equal(reg2.dynamicFor(app).fresh, false)
  assert.equal(reg2.resolve(app, 'quit'), null)
  assert.equal(reg2.resolve(app, 'address bar').source, 'builtin')

  // Version/locale change also invalidates the stored scan for the same appKey.
  reg2.mergeDynamic(app, [{ keys: 'Ctrl+Q', use: 'quit' }], { scannedAt: 2_000_000 })
  const v2 = { ...app, version: '99' }
  assert.equal(reg2.dynamicFor(v2).fresh, false)
  rmSync(dir, { recursive: true, force: true })
})

test('Phase 1 preconditions: password/text focus, IME, app mismatch, dangerous chords', () => {
  const base = { intent: 'save', chord: 'ctrl+s', source: 'builtin' }
  assert.deepEqual(checkShortcutPreconditions(base, {}), { ok: true })

  const pass = { role: 'Password', editable: true, isPassword: true }
  assert.equal(checkShortcutPreconditions({ ...base, chord: 'ctrl+a' }, { field: pass }).code, 'PASSWORD_FIELD')
  assert.equal(checkShortcutPreconditions({ ...base, chord: 'a' }, { field: { editable: true } }).code, 'FOCUS_TEXT')
  assert.equal(checkShortcutPreconditions({ ...base, chord: 'ctrl+v' }, { field: { editable: true } }).code, 'FOCUS_TEXT')
  assert.equal(checkShortcutPreconditions(base, { field: { editable: true } }).ok, true)
  assert.equal(checkShortcutPreconditions({ ...base, intent: 'find', chord: 'ctrl+f' }, { field: { editable: true } }).ok, true)
  assert.equal(checkShortcutPreconditions({ ...base, chord: 'ctrl+s' }, { imeComposing: true }).code, 'IME_COMPOSING')
  assert.equal(checkShortcutPreconditions({ ...base, focus: 'not-text', chord: 'delete' }, { field: { editable: true } }).code, 'FOCUS_TEXT')
  assert.equal(checkShortcutPreconditions({ ...base, focus: 'not-password', chord: 'escape' }, { field: pass }).code, 'PASSWORD_FIELD')
  assert.equal(
    checkShortcutPreconditions({ ...base, category: 'browser', appKey: 'browser:chrome.exe' }, { app: notepad }).code,
    'APP_MISMATCH',
  )
  assert.equal(
    checkShortcutPreconditions({ ...base, category: 'generic', appKey: 'generic:unknown' }, { app: notepad }).ok,
    true,
  )
  assert.equal(checkShortcutPreconditions({ ...base, chord: 'meta+r', source: 'user' }, {}).code, 'DANGEROUS_CHORD')
  assert.equal(checkShortcutPreconditions({ ...base, chord: 'meta+r', source: 'builtin' }, {}).warning, 'DANGEROUS_CHORD')
  assert.equal(checkShortcutPreconditions({ ...base, chord: 'meta+r', source: 'user' }, { confirmDangerous: true }).ok, true)
  assert.equal(checkShortcutPreconditions({ chord: 'not valid' }, {}).code, 'INVALID_CHORD')
  assert.equal(checkShortcutPreconditions(null, {}).code, 'NO_RECORD')
})

test('Phase 1 launch shortcuts: minimal .lnk parsing, malformed input and scanning', () => {
  const parsed = parseLnk(makeLnk({ name: '微信', args: '--open' }))
  assert.equal(parsed.valid, true)
  assert.equal(parsed.name, '微信')
  assert.equal(parsed.target, 'C:\\Program Files\\WeChat\\WeChat.exe')
  assert.equal(parsed.args, '--open')
  // ANSI LinkInfo paths from a Chinese Windows code page (GBK bytes 微信).
  const gbk = parseLnk(makeLnk({ base: 'D:\\\u00ce\u00a2\u00d0\u00c5\\Weixin\\', suffix: 'Weixin.exe' }))
  assert.equal(gbk.target, 'D:\\微信\\Weixin\\Weixin.exe')
  assert.equal(parseLnk(Buffer.from('not a lnk')), null)
  assert.equal(parseLnk(Buffer.alloc(0)), null)
  assert.equal(parseLnk(makeLnk().subarray(0, 0x30)), null)
  const badLinkInfo = makeLnk()
  badLinkInfo.writeUInt32LE(0xffff, 0x4c)
  assert.equal(parseLnk(badLinkInfo), null)

  const root = tempDir('opensky-launch-')
  const tools = join(root, 'Tools')
  mkdirSync(tools, { recursive: true })
  writeFileSync(join(root, '微信.lnk'), makeLnk({ base: 'C:\\Program Files\\WeChat\\', suffix: 'WeChat.exe', name: '微信' }))
  writeFileSync(join(tools, 'Calculator.lnk'), makeLnk({ base: 'C:\\Windows\\System32\\', suffix: 'calc.exe', name: '计算器' }))
  writeFileSync(join(root, 'notes.txt'), 'ignore me')
  const scanned = scanLaunchShortcuts({ roots: [root] })
  assert.equal(scanned.length, 2)
  assert.deepEqual(scanned.map((s) => s.name).sort(), ['Calculator', '微信'].sort())
  const calc = scanned.find((s) => s.name === 'Calculator')
  assert.equal(calc.linkName, '计算器')
  const wx = scanned.find((s) => s.name === '微信')
  assert.equal(wx.target, 'C:\\Program Files\\WeChat\\WeChat.exe')
  assert.equal(wx.kind, 'lnk')
  assert.equal(wx.targetExe, 'WeChat.exe')

  const index = new LaunchShortcutIndex({ roots: [root], aumidApps: AUMID_APPS })
  assert.equal(index.resolve('微信').path, join(root, '微信.lnk'))
  assert.equal(index.resolve('计算器').path, join(root, 'Tools', 'Calculator.lnk'))
  assert.equal(index.resolve('wechat').target, 'C:\\Program Files\\WeChat\\WeChat.exe')
  assert.equal(index.resolve('WeChat.exe').target, 'C:\\Program Files\\WeChat\\WeChat.exe')
  const notepadHit = index.resolve('记事本')
  assert.equal(notepadHit.kind, 'shell')
  assert.match(notepadHit.target, /^shell:AppsFolder\\Microsoft\.WindowsNotepad_/)
  assert.equal(index.resolve('Microsoft Edge').target, 'shell:AppsFolder\\MSEdge')
  assert.equal(index.resolve('does-not-exist'), null)
  assert.equal(index.list().length, 2)
  index.invalidate()
  assert.equal(index.resolve('微信').kind, 'lnk')
  rmSync(root, { recursive: true, force: true })
})

test('Phase 1 launcher open safety: marker is non-enumerable and exempts only trusted shortcuts', () => {
  const lnk = 'C:\\Users\\Public\\Desktop\\微信.lnk'
  const plain = { action: 'open', text: lnk }
  const trusted = markLaunchShortcut({ action: 'open', text: lnk }, { kind: 'lnk', name: '微信' })
  assert.equal(cost(plain), 'run')
  assert.equal(cost(trusted), null)
  assert.equal(JSON.stringify(trusted), JSON.stringify(plain))
  assert.equal(trusted[LAUNCH_SHORTCUT], true)

  const shell = markLaunchShortcut({ action: 'open', text: 'shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' })
  const shellSteps = [shell]
  validate(shellSteps)
  assert.equal(cost(shell), null)
  assert.throws(() => validate([{ action: 'open', text: 'shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' }]), /Unsupported app/)
  assert.throws(() => validate([markLaunchShortcut({ action: 'open', text: 'shell:AppsFolder\\evil&calc' })]), /Unsupported app/)
})

test('Phase 1 Action IR: lossless legacy round-trip and compile helpers', () => {
  const steps = [
    ...['scroll down', 'open chrome', 'press ctrl+a', 'type hello', 'record 3', 'screenshot'].map((text) => local(text, 'en')),
    { action: 'click', x: 120, y: 340 },
    { action: 'click', id: 3, effect: 'none' },
    { action: 'wait', seconds: 1.5 },
    { action: 'waitFor', expect: { text: 'Saved', timeoutMs: 2000 } },
    { action: 'setValue', id: 2, text: 'hello' },
    { action: 'double_click', text: '保存', window: { title: '记事本' } },
  ]
  for (const step of steps) {
    assert.ok(step, 'local step exists')
    const ir = toIR(step)
    assert.ok(ir && typeof ir.op === 'string')
    assert.deepEqual(fromIR(ir), step)
  }
  assert.equal(toIR(null), null)
  assert.equal(fromIR(null), null)
  assert.deepEqual(compileShortcutStep({ chord: 'ctrl+s' }), { action: 'press', text: 'ctrl+s' })
  assert.equal(compileShortcutStep({}), null)

  const marked = markLaunchShortcut({ action: 'open', text: 'C:\\Tools\\app.lnk' }, { kind: 'lnk', name: 'App' })
  const ir = toIR(marked)
  assert.equal(ir.launch, true)
  const back = fromIR(ir)
  assert.equal(back.action, 'open')
  assert.equal(back.text, 'C:\\Tools\\app.lnk')
  assert.equal(back[LAUNCH_SHORTCUT], true)
  assert.equal(JSON.stringify(back), JSON.stringify({ action: 'open', text: 'C:\\Tools\\app.lnk' }))
})

function fixture() {
  const root = tempDir('opensky-ir-')
  writeFileSync(join(root, '微信.lnk'), makeLnk({ base: 'C:\\Program Files\\WeChat\\', suffix: 'WeChat.exe', name: '微信' }))
  const registry = new ShortcutRegistry({ dataDir: root })
  const launchIndex = new LaunchShortcutIndex({ roots: [root], aumidApps: AUMID_APPS })
  return { root, registry, launchIndex }
}

test('Phase 1 Action IR: syntax table, boundaries and builtin-command recognition', () => {
  const { root, registry, launchIndex } = fixture()
  const cases = [
    ['shortcut list', { op: 'shortcut-control', control: 'list' }],
    ['shortcuts', { op: 'shortcut-control', control: 'list' }],
    ['shortcut resolve save', { op: 'shortcut-control', control: 'resolve', query: 'save' }],
    ['shortcut find address bar', { op: 'shortcut-control', control: 'resolve', query: 'address bar' }],
    ['shortcut learn save ctrl+shift+s', { op: 'shortcut-control', control: 'learn', scope: 'app', intent: 'save', chord: 'ctrl+shift+s', focus: 'any' }],
    ['shortcut learn global 发票 ctrl+alt+i', { op: 'shortcut-control', control: 'learn', scope: 'global', intent: '发票', chord: 'ctrl+alt+i', focus: 'any' }],
    ['shortcut learn save as ctrl+shift+s --not-text', { op: 'shortcut-control', control: 'learn', scope: 'app', intent: 'save as', chord: 'ctrl+shift+s', focus: 'not-text' }],
    ['shortcut learn save ctrl + shift + s', { op: 'shortcut-control', control: 'learn', intent: 'save', chord: 'ctrl+shift+s' }],
    ['shortcut learn save bad chord', { op: 'shortcut-control', control: 'learn', invalid: true }],
    ['shortcut forget save', { op: 'shortcut-control', control: 'forget', scope: 'app', intent: 'save' }],
    ['shortcut forget global 发票', { op: 'shortcut-control', control: 'forget', scope: 'global', intent: '发票' }],
    ['press save', { op: 'press', intent: 'save' }],
    ['please press 保存', { op: 'press', intent: '保存' }],
    ['click 保存', { op: 'click', target: '保存' }],
    ['find 保存', { op: 'find', query: '保存' }],
    ['switch 微信', { op: 'switch', query: '微信' }],
    ['switch to Chrome', { op: 'switch', query: 'Chrome' }],
    ['wait 500', { op: 'wait', ms: 500, seconds: 0.5 }],
    ['wait 2s', { op: 'wait', ms: 2000, seconds: 2 }],
    ['wait 2', { op: 'wait', ms: 2000, seconds: 2 }],
    ['wait 250ms', { op: 'wait', ms: 250, seconds: 0.25 }],
    ['please wait 1s', { op: 'wait', ms: 1000, seconds: 1 }],
  ]
  for (const [text, expected] of cases) {
    const got = parseActionCommand(text, { language: 'en', registry, launchIndex })
    assert.ok(got, `parsed: ${text}`)
    for (const [k, v] of Object.entries(expected)) assert.deepEqual(got[k], v, `${text}: ${k}`)
    if (expected.invalid) assert.equal(got.invalid, true)
  }

  // Legacy/raw chord commands must stay on the existing local()/number path.
  for (const text of ['press ctrl+s', 'press enter', 'press f5', 'open chrome', 'open notepad', 'scroll down', 'screenshot', 'type hello']) {
    assert.equal(parseActionCommand(text, { language: 'en', registry, launchIndex }), null, `legacy stays local: ${text}`)
    assert.ok(local(text, 'en'), `local owns: ${text}`)
  }
  assert.equal(parseActionCommand('click 3', { language: 'en', registry, launchIndex }), null)
  assert.equal(local('click 3', 'en'), undefined)
  assert.equal(isBuiltinCommand('click 3', { language: 'en' }), true)
  assert.equal(parseActionCommand('run workflow demo', { language: 'en', registry, launchIndex }), null)
  assert.equal(isBuiltinCommand('run workflow demo', { language: 'en' }), true)
  assert.equal(parseActionCommand('press save', { language: 'en' }), null)
  assert.equal(parseActionCommand('shortcut list', { language: 'en' }), null)
  assert.equal(parseActionCommand('find', { language: 'en', registry }), null)
  assert.equal(parseActionCommand('wait 0', { language: 'en', registry }).invalid, true)
  assert.equal(parseActionCommand('wait soon', { language: 'en', registry }), null)
  assert.equal(parseActionCommand('open wechat', { language: 'en', registry }), null)

  const openLaunch = parseActionCommand('open 微信', { language: 'en', registry, launchIndex })
  assert.equal(openLaunch.op, 'open')
  assert.equal(openLaunch.launch.kind, 'lnk')
  assert.equal(openLaunch.launch.name, '微信')
  assert.equal(openLaunch.launch.path, join(root, '微信.lnk'))
  assert.equal(parseActionCommand('open "C:\\Tools\\app.lnk"', { language: 'en', registry, launchIndex }), null)

  assert.equal(isActionIRSyntax('press save', { language: 'en', registry }), true)
  assert.equal(isActionIRSyntax('press save', { language: 'en' }), false)
  assert.equal(isActionIRSyntax('shortcut list', { language: 'en', registry }), true)
  assert.equal(isActionIRSyntax('open 微信', { language: 'en', registry, launchIndex }), true)
  assert.equal(isActionIRSyntax('open 微信', { language: 'en', registry }), false)

  // isBuiltinCommand keeps old behavior and recognizes only new valid syntax.
  assert.equal(isBuiltinCommand('press ctrl+s', { language: 'en' }), true)
  assert.equal(isBuiltinCommand('open notepad', { language: 'en' }), true)
  assert.equal(isBuiltinCommand('press save', { language: 'en' }), false)
  assert.equal(isBuiltinCommand('press save', { language: 'en', registry }), true)
  assert.equal(isBuiltinCommand('shortcut list', { language: 'en', registry }), true)
  assert.equal(isBuiltinCommand('shortcut list', { language: 'en' }), false)
  assert.equal(isBuiltinCommand('find 保存', { language: 'en' }), true)
  assert.equal(isBuiltinCommand('wait 2s', { language: 'en' }), true)
  assert.equal(isBuiltinCommand('wait soon', { language: 'en' }), false)
  assert.equal(isBuiltinCommand('switch 微信', { language: 'en' }), true)
  assert.equal(isBuiltinCommand('open 微信', { language: 'en', registry, launchIndex }), true)
  assert.equal(isBuiltinCommand('open 微信', { language: 'en', registry }), false)

  // IR -> legacy step compilation.
  assert.deepEqual(irToStep(parseActionCommand('wait 500', { language: 'en' })), { action: 'wait', seconds: 0.5 })
  assert.deepEqual(irToStep(parseActionCommand('click 保存', { language: 'en' })), { action: 'click', text: '保存' })
  const openStep = irToStep(openLaunch)
  assert.equal(openStep.action, 'open')
  assert.equal(openStep.text, join(root, '微信.lnk'))
  assert.equal(openStep[LAUNCH_SHORTCUT], true)
  validate([openStep])
  assert.equal(irToStep({ op: 'press', chord: 'ctrl+s' }).text, 'ctrl+s')
  assert.equal(irToStep({ op: 'wait', ms: 0, seconds: 0 }), null)
  assert.equal(irToStep({ op: 'shortcut-control' }), null)
  assert.equal(irToStep({ op: 'find', query: 'x' }), null)
  assert.equal(irToStep({ op: 'switch', query: 'x' }), null)
  assert.match(summarizeIR(openLaunch), /open 微信/)
  assert.match(summarizeIR(parseActionCommand('press save', { language: 'en', registry })), /press intent save/)
  rmSync(root, { recursive: true, force: true })
})

test('Phase 1 AppShortcutCache: registry semantic card, dynamic hydration after clear and override refresh', () => {
  const dir = tempDir('opensky-cache-reg-')
  const registry = new ShortcutRegistry({ dataDir: dir })
  const cache = new AppShortcutCache({ dataDir: dir, registry })
  const card = cache.get(chrome)
  assert.match(card.text, /\(browser\):/)
  assert.match(card.text, /Shortcut intents: address-bar=ctrl\+l;/)
  assert.equal(cache.needsDynamicScan(chrome), true)

  const req = cache.beginDynamicScan(chrome)
  assert.ok(req)
  const merged = cache.mergeDynamic(chrome, [
    { keys: 'Ctrl+Q', use: 'quit without prompt' },
    { keys: 'Ctrl+Shift+E', use: 'normalized modifiers' },
  ], req)
  assert.match(merged.text, /Shortcut intents: .* \| Live UIA shortcuts: Ctrl\+Q=quit without prompt; Ctrl\+Shift\+E=normalized modifiers$/)
  assert.equal(cache.beginDynamicScan(chrome), null)

  // Registry persists the scan; clearing the session cache must not delete it,
  // and a fresh cache in the same process rehydrates it without rescanning.
  cache.clear('test-clear')
  const registry2 = new ShortcutRegistry({ dataDir: dir })
  const cache2 = new AppShortcutCache({ dataDir: dir, registry: registry2 })
  const again = cache2.get(chrome)
  assert.match(again.text, /Live UIA shortcuts: Ctrl\+Q=quit without prompt; Ctrl\+Shift\+E=normalized modifiers$/)
  assert.equal(cache2.needsDynamicScan(chrome), false)
  assert.equal(cache2.beginDynamicScan(chrome), null)

  // A user override updates the card on the next get() without clearing the cache.
  registry2.setOverride(chrome, 'address bar', 'ctrl+shift+l')
  const updated = cache2.get(chrome)
  assert.match(updated.text, /Shortcut intents: address bar=ctrl\+shift\+l;/)
  assert.doesNotMatch(updated.text, /address bar=ctrl\+l/)

  cache2.dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('Phase 1 Engine: local command fast paths for IR and shortcut controls', async () => {
  const { root, registry, launchIndex } = fixture()
  const calls = []
  const overlays = []
  let fg = chrome
  let focusField = { role: 'Edit', editable: true, name: 'Message' }
  let activateSwitchesFg = true
  const showItems = [
    { number: 1, name: '保存文档', role: 'button', x: 100, y: 200 },
    { number: 2, name: '取消', role: 'button', x: 300, y: 400 },
  ]
  const driver = {
    foreground: async () => fg,
    focus: async () => ({ hwnd: '1', field: focusField }),
    window: async ({ title }) => title.includes('微信') ? { exists: true, hwnd: '321', title: '微信' } : { exists: false, hwnd: '0' },
    activate: async (hwnd) => {
      calls.push(['activate', hwnd])
      if (activateSwitchesFg && hwnd === '321') fg = { hwnd: '321', title: '微信', exe: 'WeChat.exe' }
      return true
    },
  }
  const guard = {
    dataDir: root,
    now: () => Date.now(),
    observation: { app: chrome },
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    showNumbers: async () => showItems,
  }
  const engine = new Engine({
    driver, guard, dataDir: root, overlay: (marks) => overlays.push(marks),
    shortcutRegistry: registry, launchIndex, platform: 'win32',
  })
  engine.runSteps = async (steps, opts) => {
    calls.push(['steps', steps, opts])
    return { result: `ran ${steps[0].action}`, notes: [], marks: [] }
  }

  // Semantic press resolves through the registry and records success stats.
  const pressed = await engine.runCommand('press save', { language: 'en' })
  assert.equal(pressed.matched, true)
  assert.equal(calls.at(-1)[0], 'steps')
  assert.deepEqual(calls.at(-1)[1], [{ action: 'press', text: 'ctrl+s' }])
  assert.ok(pressed.notes.some((n) => n.includes('shortcut save -> ctrl+s (builtin)')))
  const stat = registry.entriesFor(chrome).find((r) => r.intent === 'save').stats
  assert.equal(stat.ok, 1)
  assert.equal(stat.fail, 0)

  // Unknown intent is left for the model path (matched:false).
  const unknown = await engine.runCommand('press no-such-intent', { language: 'en' })
  assert.equal(unknown.matched, false)

  // Ambiguous intent returns candidates and never dispatches keys.
  registry.setOverride(chrome, 'alpha action', 'ctrl+1', { aliases: ['执行这个'] })
  registry.setOverride(chrome, 'beta action', 'ctrl+2', { aliases: ['执行这个'] })
  const beforeAmb = calls.length
  const amb = await engine.runCommand('press 执行这个', { language: 'en' })
  assert.equal(amb.matched, true)
  assert.match(amb.result, /Ambiguous shortcut/)
  assert.match(amb.result, /alpha action = ctrl\+1/)
  assert.equal(calls.length, beforeAmb)

  // Password field blocks mutating shortcuts before any key is sent.
  focusField = { role: 'Password', editable: true, isPassword: true }
  const beforeBlocked = calls.length
  await assert.rejects(() => engine.runCommand('press select all', { language: 'en' }), /blocked: .*password field/i)
  assert.equal(calls.length, beforeBlocked)
  focusField = { role: 'Edit', editable: true, name: 'Message' }

  // find filters numbered controls and draws the numbered overlay for hits.
  const found = await engine.runCommand('find 保存', { language: 'en' })
  assert.equal(found.matched, true)
  assert.match(found.result, /1\. 保存文档/)
  assert.doesNotMatch(found.result, /2\. 取消/)
  assert.equal(overlays.at(-1)[0].points.length, 1)
  assert.equal(overlays.at(-1)[0].points[0].n, 1)
  const foundNone = await engine.runCommand('find 不存在', { language: 'en' })
  assert.match(foundNone.result, /No control matching/)

  // switch validates window, activates it and verifies foreground.
  const beforeSwitch = calls.length
  const sw = await engine.runCommand('switch 微信', { language: 'en' })
  assert.equal(sw.matched, true)
  assert.match(sw.result, /Switched to 微信/)
  assert.deepEqual(calls.slice(beforeSwitch), [['activate', '321']])
  await assert.rejects(() => engine.runCommand('switch 不存在', { language: 'en' }), /Window not found/)
  const oldFg = driver.foreground
  activateSwitchesFg = false
  fg = { hwnd: '999', title: 'Other' }
  await assert.rejects(() => engine.runCommand('switch 微信', { language: 'en' }), /Could not verify foreground/)
  activateSwitchesFg = true
  fg = chrome
  driver.foreground = oldFg

  // click by name and wait compile to validated legacy steps.
  const clicked = await engine.runCommand('click 保存', { language: 'en' })
  assert.equal(clicked.matched, true)
  assert.deepEqual(calls.at(-1)[1], [{ action: 'click', text: '保存' }])
  const waited = await engine.runCommand('wait 500', { language: 'en' })
  assert.equal(waited.matched, true)
  assert.deepEqual(calls.at(-1)[1], [{ action: 'wait', seconds: 0.5 }])

  // Launcher .lnk open fallback gets the trusted marker and avoids run approval.
  const opened = await engine.runCommand('open 微信', { language: 'en' })
  assert.equal(opened.matched, true)
  const openStep = calls.at(-1)[1][0]
  assert.equal(openStep.action, 'open')
  assert.equal(openStep.text, join(root, '微信.lnk'))
  assert.equal(openStep[LAUNCH_SHORTCUT], true)
  assert.equal(cost(openStep), null)

  // Shortcut management commands work without touching the driver.
  const list = await engine.runCommand('shortcut list', { language: 'en' })
  assert.match(list.result, /Shortcut intents for New Tab/)
  assert.match(list.result, /address-bar = ctrl\+l \/ alt\+d \[builtin\]/)
  const resolved = await engine.runCommand('shortcut resolve address bar', { language: 'en' })
  assert.match(resolved.result, /address-bar = ctrl\+l/)
  const learned = await engine.runCommand('shortcut learn global 发票 ctrl+alt+i', { language: 'en' })
  assert.match(learned.result, /Learned shortcut "发票" = ctrl\+alt\+i for global/)
  assert.equal(registry.resolve(notepad, '发票').chord, 'ctrl+alt+i')
  const learnedApp = await engine.runCommand('shortcut learn zoom reset ctrl+shift+0 --not-text', { language: 'en' })
  assert.match(learnedApp.result, /for New Tab \(not-text\)/)
  await assert.rejects(() => engine.runCommand('press zoom reset', { language: 'en' }), /blocked: .*non-text/i)
  const forgot = await engine.runCommand('shortcut forget zoom reset', { language: 'en' })
  assert.match(forgot.result, /Forgot shortcut "zoom reset"/)

  rmSync(root, { recursive: true, force: true })
})

test('Phase 1 sources: registry and cache preserve uia/msaa/dom provenance and canonical fallback', () => {
  const dir = tempDir()
  const registry = new ShortcutRegistry({ dataDir: dir })
  const cache = new AppShortcutCache({ dataDir: dir, registry })
  const req = cache.beginDynamicScan(chrome)
  assert.ok(req)
  cache.mergeDynamic(chrome, [
    { keys: 'Ctrl+Q', use: 'quit relay', source: 'uia' },
    { keys: 'Ctrl+E', use: 'center line', source: 'msaa' },
    { keys: 'Ctrl+K', use: 'page search', source: 'dom' },
    { keys: 'Ctrl+Shift+U', use: 'unknown source', source: 'weird' },
  ], req)
  const expected = [
    ['Ctrl+Q', 'uia'], ['Ctrl+E', 'msaa'], ['Ctrl+K', 'dom'], ['Ctrl+Shift+U', 'uia'],
  ]
  const entry = cache.get(chrome)
  assert.deepEqual(entry.dynamic.map((d) => [d.keys, d.source]), expected)
  assert.deepEqual(registry.dynamicFor(chrome).dynamic.map((d) => [d.keys, d.source]), expected)
  for (const [intent, source] of [['quit relay', 'uia'], ['center line', 'msaa'], ['page search', 'dom']]) {
    assert.equal(registry.entriesFor(chrome).find((r) => r.intent === intent)?.source, source)
    assert.equal(registry.resolve(chrome, intent)?.source, source)
  }
  // A reloaded session cache must not collapse non-UIA sources back to 'uia'.
  const reloaded = new AppShortcutCache({ dataDir: dir, registry })
  assert.deepEqual(reloaded.get(chrome).dynamic.map((d) => [d.keys, d.source]), expected)
  reloaded.dispose()
  cache.dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('Phase 1 sources: win-host wires the bounded MSAA scan into both shortcut entry points', () => {
  const src = hostSource()
  assert.match(src, /Add-Type -AssemblyName Accessibility/)
  assert.match(src, /AccessibleObjectFromWindow/)
  assert.match(src, /ScanMsaaShortcuts\(long hwnd, int maxNodes, int maxItems, int maxMs\)/)
  assert.match(src, /function Shortcut-Scan/)
  assert.match(src, /return \(Shortcut-Scan \$maxNodes \$maxItems \$maxMs \$hwnd\)/)
  assert.match(src, /Shortcut-Scan \(\[int\]\$spec\.maxNodes\)/)
  assert.equal(src.includes('return (Uia-MenuShortcuts'), false)
  assert.equal(src.includes('$res = Uia-MenuShortcuts'), false)
})