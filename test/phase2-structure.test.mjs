import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { REQUIRED_PATHS } from '../runtime/manifest.js'
import * as fastClient from '../fast-client.js'
import * as workflows from '../workflows.js'
import * as ui from '../ui.js'
import * as shortcuts from '../shortcuts.js'

const root = new URL('../', import.meta.url)

test('phase2 split modules are declared in the install manifest', () => {
  const required = [
    'runtime/fast-client-config.js', 'runtime/fast-client-transport.js',
    'runtime/fast-client-gemini.js', 'runtime/stream-hedge.js', 'runtime/workflow-replay.js',
    'runtime/cdp-dom-scripts.js', 'runtime/plugin-config.js',
    'scripts/host/shortcuts.ps1', 'scripts/host/capture.ps1',
    'scripts/host/windows.ps1', 'scripts/host/rpc.ps1',
  ]
  for (const rel of required) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
})

test('phase2 host loader sources the orchestration modules in order', () => {
  const host = readFileSync(new URL('scripts/win-host.ps1', root), 'utf8')
  assert.match(host, /foreach \(\$hostModule in @\('shortcuts', 'capture', 'windows', 'rpc'\)\)/)
  assert.doesNotMatch(host, /while \(\$true\) \{/, 'main loop should live in host/rpc.ps1')
  const rpc = readFileSync(new URL('scripts/host/rpc.ps1', root), 'utf8')
  const shortcuts = readFileSync(new URL('scripts/host/shortcuts.ps1', root), 'utf8')
  assert.match(rpc, /while \(\$true\) \{/)
  assert.match(shortcuts, /function Shortcut-Scan/)
})

test('phase2 JS shell keeps its public exports while moving implementations', () => {
  for (const name of [
    'FastOpenAIClient', 'GoogleGenerativeAIClient', 'ResponsesClient', 'createFastClient',
    'hedgedStream', 'abortableRelay', 'toOpenAIMessages', 'toGeminiContents', 'sseData',
  ]) assert.equal(typeof fastClient[name], 'function', `fast-client should export ${name}`)
  for (const name of ['workflow', 'WorkflowRecorder', 'saveWorkflowDraft', 'acquireWorkflowLock', 'compile']) {
    assert.equal(typeof workflows[name], 'function', `workflows should export ${name}`)
  }
  const fast = readFileSync(new URL('fast-client.js', root), 'utf8')
  const workflowDispatchSrc = readFileSync(new URL('runtime/workflow-dispatch.js', root), 'utf8')
  const cdpSrc = readFileSync(new URL('browser-cdp.js', root), 'utf8')
  const cdpDomUseSrc = [
    readFileSync(new URL('runtime/cdp-actions.js', root), 'utf8'),
    readFileSync(new URL('runtime/cdp-actions-type.js', root), 'utf8'),
    readFileSync(new URL('runtime/cdp-actions-focus.js', root), 'utf8'),
    readFileSync(new URL('runtime/cdp-input.js', root), 'utf8'),
    readFileSync(new URL('runtime/cdp-input-shortcut.js', root), 'utf8'),
  ].join('\n')
  const indexSrc = readFileSync(new URL('index.js', root), 'utf8')
  assert.doesNotMatch(fast, /class GoogleGenerativeAIClient/)
  assert.match(workflowDispatchSrc, /from '\.\/workflow-replay\.js'/)
  assert.doesNotMatch(cdpSrc, /const DOM_EDIT_HELPER =/)
  assert.match(cdpDomUseSrc, /from '\.\/cdp-dom-scripts\.js'/)
  assert.doesNotMatch(indexSrc, /export function readConfig/)
  assert.match(indexSrc, /from '\.\/runtime\/plugin-config\.js'/)
})

test('phase6 guard split keeps guard.js a slim facade with module-backed methods', async () => {
  const guardSrc = readFileSync(new URL('guard.js', root), 'utf8')
  const modules = [
    'runtime/guard-helpers.js', 'runtime/guard-observation.js', 'runtime/guard-pointer.js',
    'runtime/guard-batch.js', 'runtime/guard-policy.js', 'runtime/guard-actions.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(guardSrc.split(/\r?\n/).length < 300, 'guard.js should stay a small facade')
  assert.match(guardSrc, /export \{ NUMBERS_TTL, normalizeLabel \} from '\.\/runtime\/guard-helpers\.js'/)
  assert.doesNotMatch(guardSrc, /async stateInfo\(/)
  assert.doesNotMatch(guardSrc, /async before\(/)
  const { Guard } = await import('../guard.js')
  for (const name of ['stateInfo', 'resolveToken', 'showNumbers', 'policyFor', 'before', 'after']) {
    assert.equal(typeof Guard.prototype[name], 'function', `Guard should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Guard.prototype, name), false,
      `${name} should stay a non-enumerable prototype method`)
  }
})

test('phase6 workflows split keeps workflows.js a slim facade over runtime modules', () => {
  const workflowSrc = readFileSync(new URL('workflows.js', root), 'utf8')
  const modules = [
    'runtime/workflow-compile.js', 'runtime/workflow-recorder.js', 'runtime/workflow-store.js',
    'runtime/workflow-commands.js', 'runtime/workflow-dispatch.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(workflowSrc.split(/\r?\n/).length < 25, 'workflows.js should stay a slim facade')
  assert.match(workflowSrc, /export \{ compile \} from '\.\/runtime\/workflow-compile\.js'/)
  assert.match(workflowSrc, /export \{ WorkflowRecorder \} from '\.\/runtime\/workflow-recorder\.js'/)
  assert.match(workflowSrc, /from '\.\/runtime\/workflow-store\.js'/)
  assert.match(workflowSrc, /from '\.\/runtime\/workflow-dispatch\.js'/)
  assert.doesNotMatch(workflowSrc, /class WorkflowRecorder/)
  assert.doesNotMatch(workflowSrc, /function tryAcquireWorkflowLock/)
  assert.doesNotMatch(workflowSrc, /export function compile/)
  assert.doesNotMatch(workflowSrc, /export async function workflow/)
  for (const name of ['workflow', 'compile', 'WorkflowRecorder', 'saveWorkflowDraft', 'acquireWorkflowLock']) {
    assert.equal(typeof workflows[name], 'function', `workflows should export ${name}`)
  }
})

test('phase6 workflow command split separates management handlers and dispatch', async (t) => {
  const commands = await import('../runtime/workflow-commands.js')
  const dispatchSrc = readFileSync(new URL('runtime/workflow-dispatch.js', root), 'utf8')
  for (const name of [
    'request', 'managesWorkflows', 'isWorkflow', 'listWorkflows',
    'renameWorkflow', 'editWorkflowInput', 'saveWorkflow', 'deleteWorkflow',
  ]) {
    assert.equal(typeof commands[name], 'function', `workflow-commands should export ${name}`)
  }
  assert.match(dispatchSrc, /from '\.\/workflow-commands\.js'/)
  assert.match(dispatchSrc, /from '\.\/workflow-replay\.js'/)
  assert.doesNotMatch(dispatchSrc, /function listWorkflows/)
  assert.doesNotMatch(dispatchSrc, /function saveWorkflow/)
  assert.equal(commands.managesWorkflows('save workflow demo'), true)
  assert.equal(commands.managesWorkflows('run workflow demo'), false)
  assert.equal(commands.isWorkflow('run workflow demo'), true)
  assert.equal(commands.isWorkflow('click 10 10'), false)
  assert.equal(commands.listWorkflows({}), 'No saved workflows')
  assert.equal(
    commands.listWorkflows({ 'b-flow': { steps: [] }, 'a-flow': { steps: [], draft: true } }),
    'a-flow (draft), b-flow',
  )
  const dir = mkdtempSync(join(tmpdir(), 'opensky-workflow-focus95-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(await workflows.workflow('list workflows', { directory: dir }), 'No saved workflows')
  assert.equal(await workflows.workflow('save workflow demo-flow ["wait"]', { directory: dir }), 'Saved demo-flow')
  assert.equal(await workflows.workflow('list workflows', { directory: dir }), 'demo-flow')
  assert.equal(await workflows.workflow('delete workflow demo-flow', { directory: dir }), 'Deleted demo-flow')
})

test('phase6 driver split keeps driver.js a slim facade over runtime modules', async () => {
  const driverSrc = readFileSync(new URL('driver.js', root), 'utf8')
  const modules = [
    'runtime/driver-launch.js', 'runtime/driver-host.js', 'runtime/driver-window.js',
    'runtime/driver-input.js', 'runtime/driver-capture.js', 'runtime/driver-apps.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(driverSrc.split(/\r?\n/).length < 120, 'driver.js should stay a small facade')
  assert.match(driverSrc, /export \{ resolveHostLaunch, virtualKeys \} from '\.\/runtime\/driver-launch\.js'/)
  assert.match(driverSrc, /Object\.defineProperty\(WindowsDriver\.prototype/)
  assert.doesNotMatch(driverSrc, /async start\(/)
  assert.doesNotMatch(driverSrc, /async openProgram\(/)
  assert.doesNotMatch(driverSrc, /function folderPath\(/)
  const { WindowsDriver, resolveHostLaunch, virtualKeys } = await import('../driver.js')
  for (const name of ['start', 'stop', 'call', 'info', 'state', 'window', 'uia', 'shortcuts', 'invoke', 'setValue', 'ocr', 'click', 'press', 'snap', 'openProgram']) {
    assert.equal(typeof WindowsDriver.prototype[name], 'function', `WindowsDriver should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(WindowsDriver.prototype, name), false,
      `${name} should stay a non-enumerable prototype method`)
  }
  assert.equal(resolveHostLaunch({ host: 'rust', nativeBin: 'C:\\fake\\openskyd.exe', platform: 'win32', exists: () => true }).kind, 'rust')
  assert.deepEqual(virtualKeys('ctrl+a'), [0x11, 0x41])
})

test('phase6 engine split keeps engine.js a slim facade over runtime modules', async () => {
  const engineSrc = readFileSync(new URL('engine.js', root), 'utf8')
  const modules = [
    'runtime/engine-core.js', 'runtime/engine-wait.js', 'runtime/engine-zoom.js',
    'runtime/engine-wait-expect.js', 'runtime/engine-wait-change.js',
    'runtime/engine-wait-stable.js', 'runtime/engine-wait-text.js',
    'runtime/engine-steps.js', 'runtime/engine-perform.js', 'runtime/engine-commands.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(engineSrc.split(/\r?\n/).length < 100, 'engine.js should stay a small facade')
  assert.match(engineSrc, /export \{ CLICK_NUMBER_RE, isBuiltinCommand \} from '\.\/runtime\/engine-commands\.js'/)
  assert.match(engineSrc, /Object\.defineProperty\(Engine\.prototype/)
  assert.match(engineSrc, /Object\.defineProperty\(Engine, name/)
  assert.doesNotMatch(engineSrc, /async runSteps\(/)
  assert.doesNotMatch(engineSrc, /async perform\(/)
  assert.doesNotMatch(engineSrc, /async waitFor\(/)
  assert.doesNotMatch(engineSrc, /function isBuiltinCommand/)
  const { Engine, isBuiltinCommand, CLICK_NUMBER_RE } = await import('../engine.js')
  for (const name of ['withBorrow', 'browserAttached', 'verifyWindowTarget', 'waitFor', 'zoomRegion', 'zoomToRegion', 'runSteps', 'perform', 'runCommand', 'runActionIR', 'runShortcutControl']) {
    assert.equal(typeof Engine.prototype[name], 'function', `Engine should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Engine.prototype, name), false,
      `${name} should stay a non-enumerable prototype method`)
  }
  for (const name of ['isSendLike', 'windowActions']) {
    assert.equal(typeof Engine[name], 'function', `Engine should keep static ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Engine, name), false,
      `static ${name} should stay non-enumerable`)
  }
  assert.equal(isBuiltinCommand('click 3', { language: 'en' }), true)
  assert.equal(CLICK_NUMBER_RE.exec('click 12')?.[1], '12')
})

test('phase6 live split keeps live.js a slim facade over runtime modules', async () => {
  const liveSrc = readFileSync(new URL('live.js', root), 'utf8')
  const modules = [
    'runtime/live-contract.js', 'runtime/live-frames.js', 'runtime/live-hints.js',
    'runtime/live-call.js', 'runtime/live-reply.js', 'runtime/live-loop.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(liveSrc.split(/\r?\n/).length < 130, 'live.js should stay a small facade')
  assert.match(liveSrc, /from '\.\/runtime\/live-contract\.js'/)
  assert.match(liveSrc, /export \{ compactStepLabel, extractGoalConstraints \} from '\.\/runtime\/memory\.js'/)
  assert.match(liveSrc, /Object\.defineProperty\(LiveRunner\.prototype/)
  assert.doesNotMatch(liveSrc, /async captureFrame\(/)
  assert.doesNotMatch(liveSrc, /async run\(/)
  assert.doesNotMatch(liveSrc, /function normalizeMonitorArg/)
  assert.doesNotMatch(liveSrc, /const desktopParameters =/)
  const live = await import('../live.js')
  for (const name of ['desktopParameters', 'desktopDeclaration', 'liveInstructions']) {
    assert.ok(live[name], `live.js should export ${name}`)
  }
  for (const name of ['normalizeMonitorArg', 'formatStepResults', 'compactStepLabel', 'extractGoalConstraints']) {
    assert.equal(typeof live[name], 'function', `live.js should export ${name}`)
  }
  for (const name of [
    'diag', 'snapRef', 'pruneOldImages', 'formatControls', 'withOcrHint', 'formatMonitorLine',
    'invalidateSnapForFailure', 'annotatedSnap', 'saveFrame', 'captureFrame', 'formatBrowserHint',
    'browserHint', 'controlsHint', 'waitScreenSettled', 'takeBaseline', 'tookOver', 'shortcutCardFor',
    'domShortcutCandidates', 'scheduleShortcutScan', 'observationSnapshot', 'startCall', 'recoverCall',
    'requestReply', 'run',
  ]) {
    assert.equal(typeof live.LiveRunner.prototype[name], 'function', `LiveRunner should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(live.LiveRunner.prototype, name), false,
      `${name} should stay a non-enumerable prototype method`)
  }
  assert.equal(live.normalizeMonitorArg(' primary '), 'primary')
  const runner = new live.LiveRunner({
    llm: { stream: () => [] }, route: { provider: 'x', model: 'y' },
    attachments: { saveImages: async () => [] }, engine: {}, driver: {},
  })
  assert.equal(runner.monitor, 'auto')
  assert.equal(runner.snapMaxEdge, 900)
})

test('phase6 browser-cdp split keeps browser-cdp.js a slim facade over runtime modules', async () => {
  const cdpSrc = readFileSync(new URL('browser-cdp.js', root), 'utf8')
  const modules = [
    'runtime/cdp-core.js', 'runtime/cdp-websocket.js', 'runtime/cdp-keys.js',
    'runtime/cdp-session.js', 'runtime/cdp-actions.js', 'runtime/cdp-input.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(cdpSrc.split(/\r?\n/).length < 120, 'browser-cdp.js should stay a small facade')
  assert.match(cdpSrc, /from '\.\/runtime\/cdp-session\.js'/)
  assert.match(cdpSrc, /from '\.\/runtime\/cdp-actions\.js'/)
  assert.match(cdpSrc, /from '\.\/runtime\/cdp-input\.js'/)
  assert.match(cdpSrc, /Object\.defineProperty\(BrowserCDP\.prototype/)
  assert.doesNotMatch(cdpSrc, /async attachForForeground\(/)
  assert.doesNotMatch(cdpSrc, /async pressShortcut\(/)
  assert.doesNotMatch(cdpSrc, /class CDPConnection/)
  const cdp = await import('../browser-cdp.js')
  for (const name of ['BrowserCDP', 'matchPageTarget', 'browserTitleHint', 'buildKeyDef', 'isBrowserChromeChord', 'normalizeDomShortcutCandidates', 'openWebSocket']) {
    assert.equal(typeof cdp[name], 'function', `browser-cdp should export ${name}`)
  }
  assert.equal(cdp.DEFAULT_ENDPOINT, 'http://127.0.0.1:9222')
  assert.equal(cdp.BROWSER_SCROLL_LIMIT, 3000)
  for (const name of [
    'diag', 'listPages', 'attachForForeground', 'cdp', 'rawEvaluate', 'evaluate', 'closeConnection',
    'invalidate', 'observe', 'current', 'shortcutCandidates', 'ensureObserved', 'resolveRef', 'findRefByText',
    '_refRect', '_viewport', 'clickRef', 'clickByText', 'typeRef', 'typeActive', 'activeFocus',
    'supportsShortcut', 'pressShortcut', '_scrollOffset', 'scrollBy', 'pageText', 'pageInfo', 'hasText', 'close',
  ]) {
    assert.equal(typeof cdp.BrowserCDP.prototype[name], 'function', `BrowserCDP should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(cdp.BrowserCDP.prototype, name), false,
      `${name} should stay a non-enumerable prototype method`)
  }
  const activeDesc = Object.getOwnPropertyDescriptor(cdp.BrowserCDP.prototype, 'active')
  assert.equal(typeof activeDesc?.get, 'function', 'BrowserCDP should keep the active getter')
  assert.equal(activeDesc.enumerable, false)
  assert.equal(cdp.buildKeyDef('ctrl+a').modifiers, 2)
  assert.equal(cdp.normalizeDomShortcutCandidates([{ name: 'Save', role: 'button', hint: 'Ctrl+S' }])[0].keys, 'Ctrl+S')
  const browser = new cdp.BrowserCDP({ disabled: true })
  assert.equal(browser.enabled, false)
  assert.equal(browser.active, false)
})

test('phase6 index split keeps index.js a slim registration facade over plugin modules', async () => {
  const indexSrc = readFileSync(new URL('index.js', root), 'utf8')
  const modules = [
    'runtime/plugin-contracts.js', 'runtime/plugin-host.js', 'runtime/tool-command.js',
    'runtime/live-transport.js', 'runtime/tool-live.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(indexSrc.split(/\r?\n/).length < 80, 'index.js should stay a small registration facade')
  assert.match(indexSrc, /from '\.\/runtime\/plugin-host\.js'/)
  assert.match(indexSrc, /from '\.\/runtime\/tool-act\.js'/)
  assert.match(indexSrc, /from '\.\/runtime\/tool-command\.js'/)
  assert.match(indexSrc, /from '\.\/runtime\/tool-live\.js'/)
  assert.doesNotMatch(indexSrc, /async function ensureDriver/)
  assert.doesNotMatch(indexSrc, /const liveOutput =/)
  assert.doesNotMatch(indexSrc, /withDesktopLock\(async \(\) =>/)

  const plugin = await import('../index.js')
  assert.equal(plugin.name, 'dsh-opensky')
  assert.deepEqual(plugin.inject, ['systemPrompt', 'tools'])
  for (const key of ['apply', 'registerPlugin', 'readConfig', 'stepLabel', 'resolveLiveRoute', 'assertImageModel']) {
    assert.equal(typeof plugin[key], 'function', `index should export ${key}`)
  }
  assert.ok(plugin.effects !== undefined, 'index should re-export effects')

  const prev = process.env.DSH_OPENSKY_PREWARM
  process.env.DSH_OPENSKY_PREWARM = '0'
  const tools = new Map()
  let promptSection = null
  let effectFactory = null
  try {
    plugin.registerPlugin({
      tools: { register: (def) => tools.set(def.name, def) },
      systemPrompt: { section: (section) => { promptSection = section } },
      effect: (fn) => { effectFactory = fn },
    }, { Driver: class {} })
  } finally {
    if (prev === undefined) delete process.env.DSH_OPENSKY_PREWARM
    else process.env.DSH_OPENSKY_PREWARM = prev
  }
  assert.deepEqual([...tools.keys()].sort(), ['opensky_act', 'opensky_command', 'opensky_live'])
  assert.equal(tools.get('opensky_command').parameters.required[0], 'command')
  assert.equal(tools.get('opensky_live').parameters.required[0], 'goal')
  assert.equal(tools.get('opensky_act').parameters.required[0], 'steps')
  assert.equal(typeof tools.get('opensky_command').execute, 'function')
  assert.equal(typeof tools.get('opensky_live').execute, 'function')
  assert.equal(typeof tools.get('opensky_act').execute, 'function')
  assert.equal(typeof tools.get('opensky_live').projectContent, 'function')
  assert.equal(typeof tools.get('opensky_act').projectContent, 'function')
  assert.equal(typeof tools.get('opensky_live').output.render, 'function')
  assert.equal(typeof tools.get('opensky_act').output.render, 'function')
  assert.equal(promptSection.name, 'dsh-opensky')
  assert.equal(promptSection.order, 55)
  assert.match(promptSection.text, /opensky_act/)
  assert.match(promptSection.text, /opensky_live/)
  assert.equal(typeof effectFactory, 'function')
  const dispose = effectFactory()
  assert.equal(typeof dispose, 'function')
  dispose()
})

test('phase6 app-shortcuts split keeps app-shortcuts.js a slim facade over runtime modules', async () => {
  const appSrc = readFileSync(new URL('app-shortcuts.js', root), 'utf8')
  const modules = [
    'runtime/shortcut-profiles.js', 'runtime/shortcut-classify.js', 'runtime/shortcut-normalize.js',
    'runtime/shortcut-cache-core.js', 'runtime/shortcut-cache-dynamic.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(appSrc.split(/\r?\n/).length < 80, 'app-shortcuts.js should stay a small facade')
  assert.match(appSrc, /from '\.\/runtime\/shortcut-cache-core\.js'/)
  assert.match(appSrc, /from '\.\/runtime\/shortcut-cache-dynamic\.js'/)
  assert.match(appSrc, /from '\.\/runtime\/shortcut-profiles\.js'/)
  assert.match(appSrc, /Object\.defineProperty\(AppShortcutCache\.prototype/)
  assert.doesNotMatch(appSrc, /const CHAT = card/)
  assert.doesNotMatch(appSrc, /^  load\(\) \{/m)

  const appShortcuts = await import('../app-shortcuts.js')
  for (const name of ['AppShortcutCache', 'classifyApp', 'describeShortcutCard']) {
    assert.equal(typeof appShortcuts[name], 'function', `app-shortcuts should export ${name}`)
  }
  assert.equal(appShortcuts.SHORTCUT_CACHE_TTL_MS, 5 * 60 * 1000)
  assert.equal(appShortcuts.MAX_DYNAMIC_SHORTCUTS, 80)
  assert.equal(appShortcuts.RESIDENT_SHORTCUTS.length, 7)
  for (const name of [
    'load', 'persist', 'removeFile', 'composeText', 'applyRegistry', 'get', 'needsDynamicScan',
    'beginDynamicScan', 'endDynamicScan', 'mergeDynamic', 'runStarted', 'runEnded', 'clear', 'dispose',
  ]) {
    assert.equal(typeof appShortcuts.AppShortcutCache.prototype[name], 'function', `AppShortcutCache should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(appShortcuts.AppShortcutCache.prototype, name), false,
      `${name} should stay a non-enumerable prototype method`)
  }
  assert.equal(appShortcuts.classifyApp({ title: '微信 - 聊天' }), 'chat')
  assert.equal(appShortcuts.classifyApp({ title: '文档', exe: 'msedge.exe' }), 'browser')
  const card = appShortcuts.describeShortcutCard({ title: '微信 - 聊天', exe: 'WeChat.exe' })
  assert.equal(card.category, 'chat')
  assert.match(card.appKey, /^chat:/)
  const cache = new appShortcuts.AppShortcutCache({ now: () => 1000 })
  const entry = cache.get({ title: '微信 - 聊天', exe: 'WeChat.exe' })
  assert.equal(entry.category, 'chat')
  assert.equal(entry.dynamicScannedAt, 0)
  cache.runStarted()
  assert.equal(cache.activeRuns, 1)
  cache.runEnded()
  assert.equal(cache.activeRuns, 0)
  assert.ok(cache.timer, 'runEnded should schedule the session-stop clear timer')
  cache.dispose()
  assert.equal(cache.disposed, true)
})

test('phase6 commands split keeps commands.js a slim facade over runtime command modules', async () => {
  const commandsSrc = readFileSync(new URL('commands.js', root), 'utf8')
  const modules = [
    'runtime/command-catalog.js', 'runtime/command-keys.js', 'runtime/command-phrases.js',
    'runtime/command-local.js', 'runtime/command-schema.js', 'runtime/command-window.js',
    'runtime/command-validate.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(commandsSrc.split(/\r?\n/).length < 40, 'commands.js should stay a slim facade')
  assert.match(commandsSrc, /from '\.\/runtime\/command-catalog\.js'/)
  assert.match(commandsSrc, /from '\.\/runtime\/command-local\.js'/)
  assert.match(commandsSrc, /from '\.\/runtime\/command-validate\.js'/)
  assert.doesNotMatch(commandsSrc, /const phraseMap =/)
  assert.doesNotMatch(commandsSrc, /export function validate\(/)
  assert.doesNotMatch(commandsSrc, /export class LocalCommands/)

  const commands = await import('../commands.js')
  for (const name of [
    'folders', 'windowsApps', 'programs', 'appNames', 'actions', 'maxSteps', 'tool',
  ]) {
    assert.ok(commands[name] !== undefined, `commands should export ${name}`)
  }
  assert.equal(commands.folders.includes('desktop'), true)
  assert.equal(commands.windowsApps.includes('edge'), true)
  assert.equal(commands.appNames.includes('calculator'), true)
  assert.equal(commands.appName('Google Chrome'), 'chrome')
  assert.equal(commands.appName('豆包桌面端'), 'doubao')
  assert.equal(commands.normalizeShortcut('Ctrl + Primary + A'), 'ctrl+a')
  assert.equal(commands.withoutCommandPrefix('Please open Chrome'), 'open Chrome')
  assert.equal(commands.chineseCommands('zh'), true)
  assert.equal(commands.chineseCommands('en'), false)
  assert.equal(commands.chordOnly.test('win+r'), true)
  assert.equal(commands.chordOnly.test('ctrl+enter+'), false)
  assert.deepEqual(commands.quickCommand('scroll up'), { action: 'scroll', dy: -600 })
  assert.deepEqual(commands.local('press ctrl+a'), { action: 'press', text: 'ctrl+a' })
  assert.deepEqual(commands.local('press ctrl+z repeat 4'), { action: 'press', text: 'ctrl+z', repeat: 4 })
  assert.deepEqual(commands.local('press shift+down x5'), { action: 'press', text: 'shift+down', repeat: 5 })
  assert.deepEqual(commands.local('press backspace 3'), { action: 'press', text: 'backspace', repeat: 3 })
  assert.equal(commands.local('press ctrl+z repeat 21'), undefined)
  assert.equal(commands.local('press ctrl+z x0'), undefined)
  assert.deepEqual(commands.local('scroll down'), { action: 'scroll', dy: 600 })
  assert.deepEqual(commands.local('type hello world'), { action: 'type', text: 'hello world' })
  assert.equal(commands.local('click').action, 'click')
  assert.equal(commands.navigation({ action: 'press', text: 'pageup' }), true)
  assert.equal(commands.navigation({ action: 'press', text: 'ctrl+a' }), false)
  const localCommands = new commands.LocalCommands(() => 1000)
  localCommands.completed({ action: 'scroll', dy: -200 })
  assert.deepEqual(localCommands.match('a little more'), { action: 'scroll', dy: -200 })
  assert.equal(localCommands.peek('a little more'), undefined)
  assert.equal(commands.actions.includes('get_state'), true)
  assert.equal(commands.maxSteps, 8)
  assert.equal(commands.tool.name, 'desktop')
  assert.equal(commands.tool.parameters.properties.steps.maxItems, 8)
  assert.deepEqual(commands.normalizeWindowTarget(123), { hwnd: '123' })
  assert.throws(() => commands.normalizeWindowTarget(0), /hwnd must be a positive integer/)
  const validated = commands.validate([{ action: 'press', text: 'ctrl+l', effect: 'none' }])
  assert.equal(validated[0].text, 'ctrl+l')
  assert.throws(() => commands.validate([{ action: 'nope', effect: 'none' }]), /Unsupported action/)
})

test('phase6 fast-client split keeps fast-client.js a slim facade over protocol modules', async () => {
  const fastSrc = readFileSync(new URL('fast-client.js', root), 'utf8')
  const modules = [
    'runtime/fast-client-openai.js', 'runtime/fast-client-responses.js', 'runtime/fast-client-factory.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(fastSrc.split(/\r?\n/).length < 60, 'fast-client.js should stay a slim facade')
  assert.match(fastSrc, /export \{ FastOpenAIClient \} from '\.\/runtime\/fast-client-openai\.js'/)
  assert.match(fastSrc, /export \{ ResponsesClient \} from '\.\/runtime\/fast-client-responses\.js'/)
  assert.match(fastSrc, /export \{ createFastClient \} from '\.\/runtime\/fast-client-factory\.js'/)
  assert.doesNotMatch(fastSrc, /export class FastOpenAIClient/)
  assert.doesNotMatch(fastSrc, /export class ResponsesClient/)
  assert.doesNotMatch(fastSrc, /export async function createFastClient/)

  const fc = await import('../fast-client.js')
  for (const name of [
    'FastOpenAIClient', 'ResponsesClient', 'GoogleGenerativeAIClient', 'createFastClient',
    'hedgedStream', 'abortableRelay', 'toOpenAIMessages', 'toGeminiContents', 'sseData',
  ]) {
    assert.equal(typeof fc[name], 'function', `fast-client should export ${name}`)
  }
  const openai = new fc.FastOpenAIClient({ baseURL: 'http://127.0.0.1:1/', apiKey: 'k', model: 'm', reasoningEffort: 'high' })
  assert.deepEqual(openai.bodyFor({ messages: [], tools: [] }), {
    model: 'm', messages: [], stream: true, stream_options: { include_usage: true }, reasoning_effort: 'high',
  })
  const responses = new fc.ResponsesClient({ baseURL: 'http://127.0.0.1:1/', apiKey: 'k', model: 'm' })
  const body = responses.bodyFor({ messages: [], tools: [] })
  assert.equal(body.model, 'm')
  assert.equal(body.stream, true)
  assert.equal(body.store, false)
  assert.deepEqual(body.input, [])
  assert.equal(await fc.createFastClient({
    ctx: null, provider: 'p', model: 'm', config: { api: 'other', baseURL: 'http://127.0.0.1:1' },
  }), null)
})

test('phase6 takeover split keeps takeover.js a slim facade over runtime takeover modules', async () => {
  const takeoverSrc = readFileSync(new URL('takeover.js', root), 'utf8')
  const modules = [
    'runtime/takeover-ipc.js', 'runtime/takeover-progress.js', 'runtime/takeover-helper-core.js',
    'runtime/takeover-helper-state.js', 'runtime/takeover-helper-poll.js',
    'runtime/takeover-helper-start.js', 'runtime/takeover-selftest.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  const coreSrc = readFileSync(new URL('runtime/takeover-helper-core.js', root), 'utf8')
  assert.ok(coreSrc.split(/\r?\n/).length < 15, 'takeover-helper-core should stay a slim method-group merge facade')
  assert.match(coreSrc, /from '\.\/takeover-helper-state\.js'/)
  assert.match(coreSrc, /from '\.\/takeover-helper-poll\.js'/)
  assert.doesNotMatch(coreSrc, /pollStop\(/)
  assert.doesNotMatch(coreSrc, /finishAndStop\(/)
  assert.ok(takeoverSrc.split(/\r?\n/).length < 100, 'takeover.js should stay a slim facade')
  assert.match(takeoverSrc, /export \{ DEFAULT_MESSAGE_WAIT_MS, DEFAULT_HOTKEY, takeoverPaths \} from '\.\/runtime\/takeover-ipc\.js'/)
  assert.match(takeoverSrc, /export \{ applyProgress \} from '\.\/runtime\/takeover-progress\.js'/)
  assert.match(takeoverSrc, /export \{ takeoverSelftest \} from '\.\/runtime\/takeover-selftest\.js'/)
  assert.match(takeoverSrc, /Object\.defineProperty\(TakeoverHelper\.prototype/)
  assert.doesNotMatch(takeoverSrc, /async start\(/)
  assert.doesNotMatch(takeoverSrc, /export function applyProgress/)
  assert.doesNotMatch(takeoverSrc, /export function takeoverSelftest/)
  assert.doesNotMatch(takeoverSrc, /const activeHelpers =/)

  const takeover = await import('../takeover.js')
  assert.equal(takeover.DEFAULT_MESSAGE_WAIT_MS, 6000)
  assert.equal(takeover.DEFAULT_HOTKEY, 'Ctrl+Alt+Shift+F12')
  assert.equal(typeof takeover.takeoverPaths, 'function')
  assert.equal(typeof takeover.applyProgress, 'function')
  assert.equal(typeof takeover.takeoverSelftest, 'function')
  assert.equal(typeof takeover.TakeoverHelper, 'function')
  assert.match(takeover.takeoverPaths('C:/tmp', 'r1').state.replace(/\\/g, '/'), /\/takeover-r1-state\.json$/)
  for (const name of [
    '_cleanupFiles', '_writeState', 'start', 'begin', 'update', 'onStop', 'pollStop',
    'wasTakeoverStop', 'readResolution', 'waitForResolution', 'finishAndStop', 'stop',
  ]) {
    assert.equal(typeof takeover.TakeoverHelper.prototype[name], 'function', `TakeoverHelper should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(takeover.TakeoverHelper.prototype, name), false,
      `${name} should stay a non-enumerable prototype method`)
  }
  const ui = { round: 0, thought: '', action: '' }
  assert.deepEqual(takeover.applyProgress(ui, { type: 'waiting', round: 2 }), {
    phase: 'thinking', round: 2, thought: '可随时点击暂停或接管', action: '等待模型响应…',
  })
  assert.equal(takeover.applyProgress(ui, { type: 'waiting', round: 2 }), null)
  assert.equal(takeover.applyProgress(ui, { type: 'call-start', round: 2, steps: ['click', 'type'] }).action, '点击 → 输入')
  assert.equal(takeover.applyProgress(ui, { type: 'round', round: 3, calls: [] }).phase, 'done')
  const helper = new takeover.TakeoverHelper({ dataDir: null, platform: 'win32' })
  assert.equal(helper.enabled, false)
  assert.equal(await helper.start(), false)
  assert.equal(helper.pollStop(), null)
  assert.equal(helper.wasTakeoverStop(), false)
  assert.equal(helper.readResolution(), null)
  helper.stop()
})

test('phase6 policy split keeps policy.js a slim facade over runtime policy modules', async () => {
  const policySrc = readFileSync(new URL('policy.js', root), 'utf8')
  const modules = [
    'runtime/policy-config.js', 'runtime/policy-sensitive.js',
    'runtime/policy-identity.js', 'runtime/policy-identity-match.js', 'runtime/policy-identity-guard.js',
    'runtime/policy-evaluate.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(policySrc.split(/\r?\n/).length < 40, 'policy.js should stay a slim facade')
  assert.match(policySrc, /export \{ APP_MODES, OBSERVE_ACTIONS, normalizeSecurityConfig \} from '\.\/runtime\/policy-config\.js'/)
  assert.match(policySrc, /from '\.\/runtime\/policy-identity\.js'/)
  assert.match(policySrc, /from '\.\/runtime\/policy-sensitive\.js'/)
  assert.match(policySrc, /export \{ modeForApp, evaluatePolicy \} from '\.\/runtime\/policy-evaluate\.js'/)
  assert.doesNotMatch(policySrc, /export function normalizeSecurityConfig/)
  assert.doesNotMatch(policySrc, /export function isSensitiveControl/)
  assert.doesNotMatch(policySrc, /export function evaluatePolicy/)

  const policy = await import('../policy.js')
  assert.deepEqual(policy.APP_MODES, ['readonly', 'ask', 'auto'])
  assert.equal(policy.OBSERVE_ACTIONS.has('get_state'), true)
  assert.match(policy.SENSITIVE_FIELD_MESSAGE, /SensitiveFieldRefused/)
  const normalized = policy.normalizeSecurityConfig({
    allowedApps: ['a'], security: { denyApps: 'b,c', appPolicies: { chrome: 'readonly' } },
  })
  assert.deepEqual(normalized.allowedApps, ['a'])
  assert.deepEqual(normalized.denyApps, ['b', 'c'])
  assert.equal(normalized.appPolicies.chrome, 'readonly')
  assert.equal(policy.normalizeSecurityConfig(normalized), normalized)
  assert.equal(policy.appDisplayName({ exe: 'C:\\Apps\\Chrome.exe' }), 'Chrome.exe')
  assert.equal(policy.matchesApp('chrome', { exe: 'chrome.exe' }), true)
  assert.equal(policy.matchesApp('chrome', { title: 'chrome' }), false)
  assert.match(policy.secureWindowReason({ exe: 'consent.exe' }), /protected system process/)
  assert.equal(policy.isHostApp({ exe: 'DeepSeek Harness.exe' }), true)
  assert.equal(policy.isSensitiveControl({ role: 'edit', name: '请输入密码' }), true)
  assert.equal(policy.isSensitiveFocusField({ type: 'password' }), true)
  assert.equal(policy.safeControlName({ role: 'edit', name: '密码' }), '密码 [password field - input blocked]')
  assert.equal(policy.normalizeChord('Primary + Shift + Tab'), 'ctrl+shift+tab')
  assert.equal(policy.isSafePasswordKey('Shift+Tab'), true)
  assert.equal(policy.isSafePasswordKey('enter'), false)
  assert.equal(policy.modeForApp({ appPolicies: { chrome: 'readonly' } }, { exe: 'chrome.exe' }), 'readonly')
  assert.equal(policy.evaluatePolicy({ denyApps: ['chrome'] }, { exe: 'chrome.exe' }, { action: 'click' }).code, 'APP_POLICY_BLOCKED')
  assert.equal(policy.evaluatePolicy({ appPolicies: { chrome: 'readonly' } }, { exe: 'chrome.exe' }, { action: 'get_state' }).allowed, true)
  assert.equal(policy.evaluatePolicy({ appPolicies: { chrome: 'readonly' } }, { exe: 'chrome.exe' }, { action: 'click' }).code, 'APP_READONLY')
})

test('phase6 live-round split keeps live-round.js a slim facade over runtime round modules', async () => {
  const roundSrc = readFileSync(new URL('live-round.js', root), 'utf8')
  const modules = [
    'runtime/live-round-read.js', 'runtime/live-round-plan.js',
    'runtime/live-round-dispatch.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(roundSrc.split(/\r?\n/).length < 20, 'live-round.js should stay a slim facade')
  assert.match(roundSrc, /export \{ readReply \} from '\.\/runtime\/live-round-read\.js'/)
  assert.match(roundSrc, /export \{ parseArgs, planRound \} from '\.\/runtime\/live-round-plan\.js'/)
  assert.match(roundSrc, /export \{ stopAfter, dispatchRound \} from '\.\/runtime\/live-round-dispatch\.js'/)
  assert.doesNotMatch(roundSrc, /export async function readReply/)
  assert.doesNotMatch(roundSrc, /export function planRound/)
  assert.doesNotMatch(roundSrc, /export async function dispatchRound/)

  const round = await import('../live-round.js')
  for (const name of ['readReply', 'parseArgs', 'planRound', 'stopAfter', 'dispatchRound']) {
    assert.equal(typeof round[name], 'function', `live-round should export ${name}`)
  }
  assert.deepEqual(round.parseArgs('{"steps":[]}'), { steps: [] })
  assert.deepEqual(round.parseArgs({ steps: [] }), { steps: [] }, 'prebuilt opensky_act argument objects use the same parser')
  assert.equal(round.parseArgs({}), null)
  assert.equal(round.parseArgs(null), null)
  assert.equal(round.parseArgs('{"steps":1}'), null)
  assert.equal(round.parseArgs('not json'), null)

  const stream = (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Done' }
    yield { type: 'finish', reason: { kind: 'completed' } }
  })()
  const reply = await round.readReply(stream, {})
  assert.equal(reply.kind, 'completed')
  assert.equal(reply.text, 'Done')
  assert.deepEqual(reply.calls, [])

  const id = JSON.stringify({ steps: [{ action: 'click', x: 50, y: 50, effect: 'none' }] })
  const planned = round.planRound([
    { id: 'c1', index: 0, name: 'desktop', args: id },
  ], 1, () => {})
  assert.equal(planned.calls[0].id, 'c1')
  assert.equal(planned.calls[0].steps[0].action, 'click')
  const invalid = round.planRound([
    { id: 'c1', index: 0, name: 'other', args: id },
    { id: 'c2', index: 1, name: 'desktop', args: id },
  ], 1, () => {})
  assert.match(invalid.error, /unknown tool/)
  assert.equal(invalid.calls.length, 2)
  assert.equal(invalid.calls.every(call => call.steps === undefined && call.error), true)

  assert.equal(round.stopAfter({ res: { reflection: { pause: true } } }), 'pause')
  assert.equal(round.stopAfter({ res: { stale: true } }), 'replan')
  assert.equal(round.stopAfter({ res: {} }), null)
  let dispatchedCount = 0
  const dispatched = await round.dispatchRound(
    { calls: [{}, {}, {}] },
    { check() {}, signal: {} },
    async () => ({ res: {}, mark: ++dispatchedCount }),
    async () => ({ res: {} }),
  )
  assert.equal(dispatchedCount, 3)
  assert.equal(dispatched.results.length, 3)
  assert.equal(dispatched.stop, null)
})

test('phase6 setup split keeps setup.js a slim CLI over runtime setup modules', async (t) => {
  const setupSrc = readFileSync(new URL('setup.js', root), 'utf8')
  const modules = [
    'runtime/setup-profile.js', 'runtime/setup-verify.js', 'runtime/setup-manifest.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(setupSrc.split(/\r?\n/).length < 110, 'setup.js should stay a slim CLI entry')
  assert.match(setupSrc, /from '\.\/runtime\/manifest\.js'/)
  assert.match(setupSrc, /from '\.\/runtime\/setup-profile\.js'/)
  assert.match(setupSrc, /from '\.\/runtime\/setup-verify\.js'/)
  assert.match(setupSrc, /from '\.\/runtime\/setup-manifest\.js'/)
  assert.doesNotMatch(setupSrc, /function findProfileDir/)
  assert.doesNotMatch(setupSrc, /function verifyInstalled/)
  assert.doesNotMatch(setupSrc, /function commitManifest/)
  assert.doesNotMatch(setupSrc, /mkdtempSync/)

  const profile = await import('../runtime/setup-profile.js')
  const verify = await import('../runtime/setup-verify.js')
  const manifestMod = await import('../runtime/setup-manifest.js')
  for (const name of ['parseJson', 'isProfileDir', 'findProfileDir', 'loadProfileConfig']) {
    assert.equal(typeof profile[name], 'function', `setup-profile should export ${name}`)
  }
  for (const name of ['assertRequiredFiles', 'probeDesktopDriver', 'verifyInstalled']) {
    assert.equal(typeof verify[name], 'function', `setup-verify should export ${name}`)
  }
  assert.equal(typeof manifestMod.commitManifest, 'function')
  assert.deepEqual(profile.parseJson('\uFEFF{"a":1}'), { a: 1 })

  const dir = mkdtempSync(join(tmpdir(), 'opensky-setup-focus93-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const profileDir = join(dir, 'profile')
  mkdirSync(profileDir)
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [] } } }))
  assert.equal(profile.isProfileDir(profileDir), true)
  assert.equal(profile.isProfileDir(join(dir, 'missing')), false)
  const prevProfile = process.env.DSH_PROFILE_DIR
  process.env.DSH_PROFILE_DIR = profileDir
  try { assert.equal(profile.findProfileDir(), profileDir) } finally {
    if (prevProfile === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = prevProfile
  }
  const loaded = profile.loadProfileConfig(join(profileDir, 'package.json'))
  assert.deepEqual(loaded.config.dsh.profile.bundles, [])
  assert.match(loaded.before, /bundles/)
  assert.throws(() => profile.loadProfileConfig(join(dir, 'nope.json')), /找不到 DSH profile/)
  const badProfile = join(dir, 'bad-profile.json')
  writeFileSync(badProfile, '{"dsh":{}}')
  assert.throws(() => profile.loadProfileConfig(badProfile), /不支持此 DSH 配置格式/)

  writeFileSync(join(dir, 'a.txt'), 'a')
  verify.assertRequiredFiles(dir, ['a.txt'])
  assert.throws(() => verify.assertRequiredFiles(dir, ['a.txt', 'missing.txt']), /安装文件不完整/)

  let stopped = false
  let scratchSeen = ''
  class FakeDriver {
    constructor(options) { scratchSeen = options.dataDir; assert.ok(existsSync(scratchSeen)) }
    async start() {}
    async bounds() { return { width: 1280, height: 720 } }
    stop() { stopped = true }
  }
  const driverLogs = []
  await verify.probeDesktopDriver(FakeDriver, (line) => driverLogs.push(line))
  assert.equal(stopped, true)
  assert.equal(existsSync(scratchSeen), false)
  assert.match(driverLogs[0], /1280 × 720/)
  let failedStopped = false
  let failedScratch = ''
  class BadDriver {
    constructor(options) { failedScratch = options.dataDir }
    async start() {}
    async bounds() { return { width: 0, height: 0 } }
    stop() { failedStopped = true }
  }
  await assert.rejects(() => verify.probeDesktopDriver(BadDriver, () => {}), /无法获取桌面大小/)
  assert.equal(failedStopped, true)
  assert.equal(existsSync(failedScratch), false)

  const here = join(dir, 'here')
  const vendor = join(dir, 'vendor')
  mkdirSync(join(here, 'sub'), { recursive: true })
  mkdirSync(join(vendor, 'sub'), { recursive: true })
  writeFileSync(join(here, 'package.json'), JSON.stringify({ version: '2.1.3' }))
  writeFileSync(join(vendor, 'package.json'), JSON.stringify({ version: '2.1.3' }))
  writeFileSync(join(here, 'a.txt'), 'alpha')
  writeFileSync(join(vendor, 'a.txt'), 'alpha')
  writeFileSync(join(here, 'sub', 'b.txt'), 'beta')
  writeFileSync(join(vendor, 'sub', 'b.txt'), 'beta')
  const verifiedLogs = []
  verify.verifyInstalled({
    here, vendor, files: ['package.json', 'a.txt'], dirs: ['sub'], version: '2.1.3',
    log: (line) => verifiedLogs.push(line),
  })
  assert.match(verifiedLogs[0], /本机自检通过/)
  writeFileSync(join(vendor, 'package.json'), JSON.stringify({ version: '2.1.2' }))
  assert.throws(() => verify.verifyInstalled({
    here, vendor, files: ['package.json', 'a.txt'], dirs: ['sub'], version: '2.1.3', log() {},
  }), /已安装的 2\.1\.2/)
  writeFileSync(join(vendor, 'package.json'), JSON.stringify({ version: '2.1.3' }))
  writeFileSync(join(vendor, 'sub', 'b.txt'), 'changed')
  assert.throws(() => verify.verifyInstalled({
    here, vendor, files: ['package.json', 'a.txt'], dirs: ['sub'], version: '2.1.3', log() {},
  }), /安装文件与当前包不一致/)

  const installRoot = join(dir, 'install-root')
  const lockDir = join(installRoot, '.dsh-opensky-install')
  mkdirSync(lockDir, { recursive: true })
  const manifestPath = join(installRoot, 'package.json')
  const beforeText = '{"dsh":{"profile":{"bundles":[]}}}\n'
  const afterText = JSON.stringify({ dsh: { profile: { bundles: ['dsh-opensky'] } } }, null, 2) + '\n'
  writeFileSync(manifestPath, beforeText)
  manifestMod.commitManifest({ root: installRoot, manifest: manifestPath, before: beforeText, after: afterText })
  assert.equal(readFileSync(manifestPath, 'utf8'), afterText)
  assert.equal(readdirSync(lockDir).length, 0)
  assert.throws(
    () => manifestMod.commitManifest({ root: installRoot, manifest: manifestPath, before: 'stale', after: afterText }),
    /配置正在变更，请重试/,
  )
})

test('phase6 cost split keeps cost.js a slim facade over runtime cost modules', async () => {
  const costSrc = readFileSync(new URL('cost.js', root), 'utf8')
  const modules = [
    'runtime/cost-patterns.js', 'runtime/cost-keys.js', 'runtime/cost-evaluate.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(costSrc.split(/\r?\n/).length < 20, 'cost.js should stay a slim facade')
  assert.match(costSrc, /export \{ effects, named \} from '\.\/runtime\/cost-patterns\.js'/)
  assert.match(costSrc, /export \{ isOpenPath \} from '\.\/runtime\/cost-keys\.js'/)
  assert.match(costSrc, /export \{ cost, needsHand \} from '\.\/runtime\/cost-evaluate\.js'/)
  assert.doesNotMatch(costSrc, /export function named/)
  assert.doesNotMatch(costSrc, /export function cost/)
  assert.doesNotMatch(costSrc, /const latin =/)

  const cost = await import('../cost.js')
  assert.equal(typeof cost.cost, 'function')
  assert.equal(typeof cost.needsHand, 'function')
  assert.equal(typeof cost.named, 'function')
  assert.equal(typeof cost.isOpenPath, 'function')
  assert.deepEqual(cost.effects, ['none', 'pay', 'delete', 'run', 'send', 'move', 'agree'])
  assert.equal(cost.named('Pay now'), 'pay')
  assert.equal(cost.named('Delete'), 'delete')
  assert.equal(cost.named('Bookmarks'), null)
  assert.equal(cost.named('支付'), 'pay')
  assert.equal(cost.isOpenPath('C:\\temp\\a.txt'), true)
  assert.equal(cost.isOpenPath('https://example.com'), false)
  assert.equal(cost.cost({ action: 'click', effect: 'none' }, { item: { name: 'Delete' } }), 'delete')
  assert.equal(cost.cost({ action: 'click', effect: 'none' }, { item: {} }), 'unknown')
  assert.equal(cost.cost({ action: 'open', text: 'C:\\temp\\a.exe' }), 'run')
  assert.equal(cost.cost({ action: 'press', text: 'Enter' }, { app: { id: 'WindowsTerminal.exe' } }), 'run')
  assert.equal(cost.cost({ action: 'press', text: 'shift+enter' }, { app: { id: 'notepad.exe' } }), null)
  assert.equal(cost.needsHand({ action: 'click' }, 'pay', { name: 'Pay' }), true)
  assert.equal(cost.needsHand({ action: 'click' }, 'send', { name: 'Send' }), false)
  assert.equal(cost.needsHand({ action: 'click' }, 'send', null), true)
})

test('phase6 ui split keeps ui.js a slim facade over visual process modules', async () => {
  const uiSrc = readFileSync(new URL('ui.js', root), 'utf8')
  const modules = [
    'runtime/ui-powershell.js', 'runtime/ui-overlay.js', 'runtime/ui-approval.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(uiSrc.split(/\r?\n/).length < 12, 'ui.js should stay a slim facade')
  assert.match(uiSrc, /export \{ powershellPath \} from '\.\/runtime\/ui-powershell\.js'/)
  assert.match(uiSrc, /export \{ showOverlay, overlaySelftest \} from '\.\/runtime\/ui-overlay\.js'/)
  assert.match(uiSrc, /export \{ askPanel, approvalSelftest \} from '\.\/runtime\/ui-approval\.js'/)
  assert.doesNotMatch(uiSrc, /function askPanel/)
  assert.doesNotMatch(uiSrc, /function showOverlay/)
  assert.doesNotMatch(uiSrc, /function runSelftest/)
  for (const name of ['powershellPath', 'showOverlay', 'overlaySelftest', 'askPanel', 'approvalSelftest']) {
    assert.equal(typeof ui[name], 'function', `ui should export ${name}`)
  }
  const processMod = await import('../runtime/ui-powershell.js')
  const args = processMod.psArgs('overlay.ps1', 'e30=')
  assert.equal(args[args.indexOf('-File') + 1], join(fileURLToPath(root), 'scripts', 'overlay.ps1'))
  assert.equal(processMod.powershellPath().toLowerCase().endsWith('powershell.exe'), true)
  assert.equal(ui.showOverlay([], 5000), false)
  assert.equal(await ui.askPanel({ title: 'cancelled' }, { aborted: true }), 'cancelled')
})

test('phase6 shortcuts split keeps shortcuts.js a slim facade over phrase and parse modules', async () => {
  const shortcutsSrc = readFileSync(new URL('shortcuts.js', root), 'utf8')
  const modules = ['runtime/shortcut-phrases.js', 'runtime/shortcut-parse.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(shortcutsSrc.split(/\r?\n/).length < 8, 'shortcuts.js should stay a slim facade')
  assert.match(shortcutsSrc, /export \{ CURSOR_TARGET, markCursorTarget, shortcut \} from '\.\/runtime\/shortcut-parse\.js'/)
  assert.doesNotMatch(shortcutsSrc, /const keys =/)
  assert.doesNotMatch(shortcutsSrc, /function shortcut/)
  for (const name of ['CURSOR_TARGET', 'markCursorTarget', 'shortcut']) {
    assert.ok(name === 'CURSOR_TARGET' ? typeof shortcuts[name] === 'symbol' : typeof shortcuts[name] === 'function',
      `shortcuts should export ${name}`)
  }
  const phrases = await import('../runtime/shortcut-phrases.js')
  assert.equal(phrases.keys['new tab'], 'primary+t')
  assert.equal(phrases.navigation['go back'][1], 'alt+left')
  assert.deepEqual(shortcuts.shortcut('go back', 'darwin'), { action: 'press', text: 'primary+[' })
  assert.deepEqual(shortcuts.shortcut('go back', 'win32'), { action: 'press', text: 'alt+left' })
  assert.deepEqual(shortcuts.shortcut('go to next tab'), { action: 'press', text: 'ctrl+tab' })
  assert.deepEqual(shortcuts.shortcut('tab 3'), { action: 'press', text: 'primary+3' })
  assert.deepEqual(shortcuts.shortcut('press left arrow'), { action: 'press', text: 'left' })
  assert.deepEqual(shortcuts.shortcut('scroll down more'), { action: 'scroll', dy: 600 })
  assert.deepEqual(shortcuts.shortcut('scroll up a bit'), { action: 'scroll', dy: -200 })
  assert.deepEqual(shortcuts.shortcut('scroll down 240'), { action: 'scroll', dy: 240 })
  const rightClick = shortcuts.shortcut('right-click')
  assert.equal(rightClick.action, 'right_click')
  assert.equal(rightClick[shortcuts.CURSOR_TARGET], true)
  assert.equal(Object.prototype.propertyIsEnumerable.call(rightClick, shortcuts.CURSOR_TARGET), false)
  assert.deepEqual(shortcuts.shortcut('screenshot'), { action: 'copy_region', x: 0, y: 0, w: 1000, h: 1000 })
  assert.equal(shortcuts.shortcut('click the moon'), undefined)
})

test('phase6 engine perform split groups action handlers and keeps the dispatcher slim', async () => {
  const src = readFileSync(new URL('runtime/engine-perform.js', root), 'utf8')
  const modules = [
    'runtime/engine-perform-pointer.js', 'runtime/engine-perform-input.js',
    'runtime/engine-perform-media.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 60, 'engine-perform.js should stay a slim dispatcher')
  assert.match(src, /from '\.\/engine-perform-pointer\.js'/)
  assert.match(src, /from '\.\/engine-perform-input\.js'/)
  assert.match(src, /from '\.\/engine-perform-media\.js'/)
  assert.doesNotMatch(src, /case 'click':/)
  assert.doesNotMatch(src, /case 'type':/)
  assert.doesNotMatch(src, /case 'ocr':/)
  const pointer = await import('../runtime/engine-perform-pointer.js')
  const input = await import('../runtime/engine-perform-input.js')
  const media = await import('../runtime/engine-perform-media.js')
  assert.deepEqual(Object.keys(pointer.enginePointerHandlers).sort(), ['click', 'double_click', 'drag', 'move', 'open', 'right_click', 'scroll'])
  assert.deepEqual(Object.keys(input.engineInputHandlers).sort(), ['press', 'setValue', 'type'])
  assert.deepEqual(Object.keys(media.engineMediaHandlers).sort(), ['copy_region', 'ocr', 'record'])
  for (const group of [pointer.enginePointerHandlers, input.engineInputHandlers, media.engineMediaHandlers]) {
    for (const [name, fn] of Object.entries(group)) assert.equal(typeof fn, 'function', `${name} should be a function`)
  }
  const { Engine } = await import('../engine.js')
  for (const name of ['aimPoint', 'perform']) {
    assert.equal(typeof Engine.prototype[name], 'function', `Engine should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Engine.prototype, name), false)
  }
  const engine = new Engine({ driver: {}, guard: { observation: null } })
  await assert.rejects(() => engine.perform({ action: 'no-such-action' }), /Unsupported action/)
  await assert.rejects(() => engine.perform({ action: 'toString' }), /Unsupported action/)
  await assert.rejects(() => engine.perform({ action: 'setValue' }), /setValue needs a numbered control id/)
})

test('phase6 workflow replay split separates helpers and classic replay from rich replay', async () => {
  const src = readFileSync(new URL('runtime/workflow-replay.js', root), 'utf8')
  const modules = [
    'runtime/workflow-replay-helpers.js', 'runtime/workflow-replay-basic.js',
    'runtime/workflow-replay-window.js', 'runtime/workflow-replay-target.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.match(src, /from '\.\/workflow-replay-helpers\.js'/)
  assert.match(src, /from '\.\/workflow-replay-window\.js'/)
  assert.match(src, /from '\.\/workflow-replay-target\.js'/)
  assert.match(src, /export \{ replay \} from '\.\/workflow-replay-basic\.js'/)
  assert.doesNotMatch(src, /function waitInterruptible/)
  assert.doesNotMatch(src, /function findRichItem/)
  assert.doesNotMatch(src, /export async function replay\(steps/)
  assert.doesNotMatch(src, /let expectedWindow/)
  assert.doesNotMatch(src, /const titleMatches =|const sameWindowSafe =|const ensureRecordedWindow =/)
  assert.doesNotMatch(src, /const runWait =|const resolveClickTarget =|const verifyResolvedTargetWindow =/)
  const replayMod = await import('../runtime/workflow-replay.js')
  const helpers = await import('../runtime/workflow-replay-helpers.js')
  const basic = await import('../runtime/workflow-replay-basic.js')
  for (const name of ['replay', 'replayRich']) {
    assert.equal(typeof replayMod[name], 'function', `workflow-replay should export ${name}`)
  }
  for (const name of ['norm', 'waitInterruptible', 'waitFailed', 'findRichItem']) {
    assert.equal(typeof helpers[name], 'function', `workflow-replay-helpers should export ${name}`)
  }
  assert.equal(typeof basic.replay, 'function')
  assert.equal(helpers.norm('  Send   Message '), 'send message')
  assert.equal(helpers.waitFailed({ result: 'waitFor timed out after 3000ms' }), true)
  assert.equal(helpers.waitFailed({ result: 'waitFor satisfied; screen text said waitFor timed out' }), false)
  assert.equal(helpers.waitFailed({ ok: false }), true)
  const ac = new AbortController()
  ac.abort(Error('stop'))
  await assert.rejects(() => helpers.waitInterruptible({ seconds: 1 }, { signal: ac.signal }), /stop/)
  const guard = {
    observation: null,
    async map() {
      return { items: [
        { name: '发送消息', role: 'button', x: 10, y: 20, w: 80, h: 30 },
        { name: '发送消息', role: 'button', invoke: true, x: 30, y: 40, w: 20, h: 20 },
      ] }
    },
  }
  const found = await helpers.findRichItem(guard, { name: '发送消息', role: 'button' })
  assert.equal(found.x, 30)
  assert.equal(found.invoke, true)
  assert.equal(await helpers.findRichItem(null, { name: 'x' }), null)
  const seen = []
  const outcome = await basic.replay(
    [{ action: 'wait', seconds: 0 }, { action: 'open', text: 'notepad' }],
    { guard: { unverified: false }, runStep: async (step) => seen.push(step), check: async () => {} },
  )
  assert.equal(outcome, 'Workflow complete')
  assert.deepEqual(seen, [{ action: 'open', text: 'notepad' }])
})

test('phase6 guard actions split keeps guard-actions a slim facade over before and after groups', async () => {
  const src = readFileSync(new URL('runtime/guard-actions.js', root), 'utf8')
  const modules = ['runtime/guard-actions-before.js', 'runtime/guard-actions-after.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 10, 'guard-actions.js should stay a slim facade')
  assert.match(src, /from '\.\/guard-actions-before\.js'/)
  assert.match(src, /from '\.\/guard-actions-after\.js'/)
  assert.match(src, /export const guardActionMethods = \{ \.\.\.guardActionBeforeMethods, \.\.\.guardActionAfterMethods \}/)
  assert.doesNotMatch(src, /async before\(/)
  assert.doesNotMatch(src, /async after\(/)
  const before = await import('../runtime/guard-actions-before.js')
  const after = await import('../runtime/guard-actions-after.js')
  const combined = await import('../runtime/guard-actions.js')
  assert.deepEqual(Object.keys(before.guardActionBeforeMethods).sort(), ['before', 'recheckBeforeInput', 'stays'])
  assert.deepEqual(Object.keys(after.guardActionAfterMethods).sort(), ['after', 'afterMark', 'outcome', 'sameApprovedWindow', 'sameFocusField', 'shouldVerify', 'signature'])
  assert.deepEqual(
    Object.keys(combined.guardActionMethods).sort(),
    ['after', 'afterMark', 'before', 'outcome', 'recheckBeforeInput', 'sameApprovedWindow', 'sameFocusField', 'shouldVerify', 'signature', 'stays'],
  )
  const methods = combined.guardActionMethods
  assert.equal(methods.shouldVerify({ action: 'click' }), true)
  assert.equal(methods.shouldVerify({ action: 'copy_region' }), false)
  assert.equal(methods.sameApprovedWindow({ hwnd: 1, pid: 2, rect: [0, 0, 10, 10] }, { hwnd: '1', pid: 2, rect: [0, 0, 10, 10] }), true)
  assert.equal(methods.sameApprovedWindow({ hwnd: 1, pid: 2, rect: [0, 0, 10, 10] }, { hwnd: 1, pid: 3, rect: [0, 0, 10, 10] }), false)
  assert.equal(methods.sameFocusField({ automationId: 'edit1', role: 'edit' }, { automationId: 'edit1', role: 'button' }), true)
  assert.equal(methods.sameFocusField({ role: 'edit', name: 'A' }, { role: 'edit', name: 'B' }), false)
  assert.match(methods.signature({ action: 'click', x: 11, y: 29 }, 7), /^click\|\|\|\|1\|3\|/)
  const { Guard } = await import('../guard.js')
  for (const name of Object.keys(methods)) {
    assert.equal(typeof Guard.prototype[name], 'function', `Guard should install ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Guard.prototype, name), false)
  }
})

test('phase6 shortcut registry split keeps facade exports and class layering intact', async () => {
  const src = readFileSync(new URL('runtime/shortcut-registry.js', root), 'utf8')
  const modules = [
    'runtime/shortcut-registry-shared.js', 'runtime/shortcut-registry-core.js',
    'runtime/shortcut-registry-overrides.js', 'runtime/shortcut-registry-entries.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 20, 'shortcut-registry.js should stay a slim facade')
  assert.match(src, /from '\.\/shortcut-registry-entries\.js'/)
  assert.match(src, /from '\.\/shortcut-registry-shared\.js'/)
  assert.match(src, /export class ShortcutRegistry extends ShortcutRegistryEntries \{\}/)
  assert.doesNotMatch(src, /class ShortcutRegistryCore/)
  const registryMod = await import('../runtime/shortcut-registry.js')
  const shared = await import('../runtime/shortcut-registry-shared.js')
  const core = await import('../runtime/shortcut-registry-core.js')
  const overrides = await import('../runtime/shortcut-registry-overrides.js')
  const entries = await import('../runtime/shortcut-registry-entries.js')
  for (const name of ['REGISTRY_VERSION', 'DEFAULT_REGISTRY_TTL_MS', 'REGISTRY_FILE', 'OVERRIDES_FILE', 'MAX_ENTRIES_PER_APP']) {
    assert.equal(registryMod[name], shared[name], `facade should re-export shared ${name}`)
  }
  for (const name of ['normalizeIntentKey', 'fingerprintApp', 'checkShortcutPreconditions']) {
    assert.equal(registryMod[name], shared[name], `facade should re-export shared ${name}`)
  }
  assert.equal(registryMod.SHORTCUT_PACKS, (await import('../runtime/shortcut-packs.js')).SHORTCUT_PACKS)
  assert.ok(core.ShortcutRegistryCore.prototype instanceof Object)
  assert.equal(Object.getPrototypeOf(overrides.ShortcutRegistryOverrides), core.ShortcutRegistryCore)
  assert.equal(Object.getPrototypeOf(entries.ShortcutRegistryEntries), overrides.ShortcutRegistryOverrides)
  assert.equal(Object.getPrototypeOf(registryMod.ShortcutRegistry), entries.ShortcutRegistryEntries)
  for (const name of ['load', 'mergeDynamic', 'getApp', 'dynamicFor', 'persistCache']) {
    assert.equal(typeof core.ShortcutRegistryCore.prototype[name], 'function', `core should keep ${name}`)
  }
  for (const name of ['overrideKey', 'setOverride', 'forgetOverride', 'overridesFor', 'statsFor']) {
    assert.equal(typeof overrides.ShortcutRegistryOverrides.prototype[name], 'function', `overrides should keep ${name}`)
  }
  for (const name of ['entriesFor', 'resolve', 'composeSemanticHint']) {
    assert.equal(typeof entries.ShortcutRegistryEntries.prototype[name], 'function', `entries should keep ${name}`)
  }
  const reg = new registryMod.ShortcutRegistry()
  assert.equal(reg.overrideKey('global'), '*')
  assert.equal(reg.resolve({ process: 'notepad.exe', title: 'x', hwnd: 1 }, '保存').chord, 'ctrl+s')
  assert.equal(reg.resolve({ process: 'notepad.exe', title: 'x', hwnd: 1 }, 'ctrl+shift+escape').literal, true)
  assert.equal(shared.normalizeIntentKey(' Address_Bar。 '), 'address bar')
})

test('phase6 guard batch split keeps guard-batch a slim facade over numbers/state/reflect groups', async () => {
  const src = readFileSync(new URL('runtime/guard-batch.js', root), 'utf8')
  const modules = [
    'runtime/guard-batch-numbers.js', 'runtime/guard-batch-state.js', 'runtime/guard-batch-reflect.js',
    'runtime/guard-batch-streak.js', 'runtime/guard-batch-evidence.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 10, 'guard-batch.js should stay a slim facade')
  assert.match(src, /from '\.\/guard-batch-numbers\.js'/)
  assert.match(src, /from '\.\/guard-batch-state\.js'/)
  assert.match(src, /from '\.\/guard-batch-reflect\.js'/)
  assert.match(src, /export const guardBatchMethods = \{ \.\.\.guardBatchNumberMethods, \.\.\.guardBatchStateMethods, \.\.\.guardBatchReflectMethods \}/)
  assert.doesNotMatch(src, /async showNumbers\(/)
  assert.doesNotMatch(src, /async reflectBatch\(/)
  const reflectFacadeSrc = readFileSync(new URL('runtime/guard-batch-reflect.js', root), 'utf8')
  assert.match(reflectFacadeSrc, /from '\.\/guard-batch-evidence\.js'/)
  assert.match(reflectFacadeSrc, /from '\.\/guard-batch-streak\.js'/)
  assert.match(reflectFacadeSrc, /\.\.\.guardBatchStreakMethods/)
  assert.doesNotMatch(reflectFacadeSrc, /^  noteProgress\(sig/m)
  assert.doesNotMatch(reflectFacadeSrc, /^  recordNoChange\(sig/m)
  const numbers = await import('../runtime/guard-batch-numbers.js')
  const state = await import('../runtime/guard-batch-state.js')
  const reflect = await import('../runtime/guard-batch-reflect.js')
  const combined = await import('../runtime/guard-batch.js')
  assert.deepEqual(Object.keys(numbers.guardBatchNumberMethods).sort(), ['numberStep', 'showNumbers'])
  assert.deepEqual(Object.keys(state.guardBatchStateMethods).sort(), [
    'batchSignature', 'batchTargetRect', 'captureBatchState', 'controlsFromGrid', 'controlsFromRaw',
    'dialogOf', 'diffBatchState', 'focusOf', 'probeTransition',
  ])
  assert.deepEqual(Object.keys(reflect.guardBatchReflectMethods).sort(), ['noteProgress', 'recordNoChange', 'reflectBatch'])
  const methods = combined.guardBatchMethods
  assert.deepEqual(Object.keys(methods).sort(), [
    'batchSignature', 'batchTargetRect', 'captureBatchState', 'controlsFromGrid', 'controlsFromRaw',
    'dialogOf', 'diffBatchState', 'focusOf', 'noteProgress', 'numberStep', 'probeTransition',
    'recordNoChange', 'reflectBatch', 'showNumbers',
  ])
  const numCtx = { now: () => 1000, observation: { id: 'obs1' }, numbers: { at: 1000, obsId: 'obs1', items: [{ number: 1, x: 5, y: 6 }] } }
  assert.deepEqual(methods.numberStep.call(numCtx, 1), { action: 'click', x: 5, y: 6, effect: 'none', number: 1, item: numCtx.numbers.items[0] })
  assert.throws(() => methods.numberStep.call({ ...numCtx, observation: { id: 'obs2' } }, 1), /The screen changed/)
  assert.throws(() => methods.numberStep.call(numCtx, 2), /No control has that number/)
  assert.equal(methods.batchSignature.call({}, [{ action: 'wait', seconds: 1 }]), '')
  assert.equal(methods.batchSignature.call({}, [{ action: 'click', x: 1, y: 2 }, { action: 'type', text: 'Hi' }]),
    methods.batchSignature.call({}, [{ action: 'click', x: 1, y: 2 }, { action: 'type', text: 'Hi' }]))
  assert.notEqual(methods.batchSignature.call({}, [{ action: 'type', text: 'Hi' }]), methods.batchSignature.call({}, [{ action: 'type', text: 'Bye' }]))
  const before = { controls: [], fg: { process: 'app', hwnd: 1, title: 'A' } }
  const same = { controls: [], fg: { process: 'app', hwnd: 1, title: 'A' } }
  assert.equal(methods.dialogOf(before, same).appeared, false)
  const dialog = methods.dialogOf(before, { controls: [{ role: 'dialog', name: 'Warning' }, { role: 'button', name: 'OK' }, { role: 'button', name: 'Cancel' }], fg: { process: '#32770', hwnd: 2, title: 'Warning' } })
  assert.equal(dialog.appeared, true)
  assert.equal(dialog.native, true)
  assert.deepEqual(methods.focusOf({ field: { name: 'Text', id: 'e1', rect: [1.2, 2.8, 3, 4] } }), { id: 'e1', name: 'Text', rect: [1, 3, 3, 4] })
  const { Guard } = await import('../guard.js')
  for (const name of Object.keys(methods)) {
    assert.equal(typeof Guard.prototype[name], 'function', `Guard should install ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Guard.prototype, name), false)
  }
})

test('phase6 guard pointer split keeps guard-pointer a slim facade over target and lookup groups', async () => {
  const src = readFileSync(new URL('runtime/guard-pointer.js', root), 'utf8')
  const modules = ['runtime/guard-pointer-target.js', 'runtime/guard-pointer-lookup.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 10, 'guard-pointer.js should stay a slim facade')
  assert.match(src, /from '\.\/guard-pointer-target\.js'/)
  assert.match(src, /from '\.\/guard-pointer-lookup\.js'/)
  assert.match(src, /export const guardPointerMethods = \{ \.\.\.guardPointerTargetMethods, \.\.\.guardPointerLookupMethods \}/)
  assert.doesNotMatch(src, /resolveToken\(/)
  assert.doesNotMatch(src, /refreshOcr\(/)
  const target = await import('../runtime/guard-pointer-target.js')
  const lookup = await import('../runtime/guard-pointer-lookup.js')
  const combined = await import('../runtime/guard-pointer.js')
  assert.deepEqual(Object.keys(target.guardPointerTargetMethods).sort(), [
    'assertPointerTargets', 'assertPointerWithinObservation', 'checkTargetWindowPolicy',
    'pointerPointsForStep', 'resolveToken', 'verifyObservation',
  ])
  assert.deepEqual(Object.keys(lookup.guardPointerLookupMethods).sort(), [
    'adoptSnapshot', 'findLabel', 'hit', 'hitInvokable', 'ocrHint', 'refreshOcr', 'resolveId',
  ])
  const methods = combined.guardPointerMethods
  assert.equal(Object.keys(methods).length, 13)
  const tokenCtx = { now: () => 1000, observation: { id: 'o1', expiresAt: 2000, items: [{ token: 't1', name: 'OK' }] } }
  assert.equal(methods.resolveToken.call(tokenCtx, ' t1 ').name, 'OK')
  assert.throws(() => methods.resolveToken.call({ ...tokenCtx, now: () => 3000 }, 't1'), /expired/)
  assert.throws(() => methods.resolveToken.call(tokenCtx, 'nope'), /Unknown element token|unknown or expired/)
  assert.deepEqual(methods.pointerPointsForStep({ action: 'scroll' }), [[500, 500]])
  assert.deepEqual(methods.pointerPointsForStep({ action: 'drag', x: 10, y: 20, w: 30, h: 40 }), [[10, 20], [30, 40]])
  assert.deepEqual(methods.pointerPointsForStep({ action: 'type', text: 'x' }), [])
  const items = [
    { id: 1, token: 'a', name: '发送', x: 0, y: 0, w: 100, h: 40, invoke: false },
    { id: 2, token: 'b', name: '发送', x: 0, y: 0, w: 60, h: 30, invoke: true, iid: 'i2' },
  ]
  const hitCtx = {
    now: () => 1000,
    observation: { id: 'o1', expiresAt: 5000, window: 7, title: 'App', items },
    numbered: { id: 'o1', items },
    ocr: { at: 900, window: 7, title: 'App', screenKey: '0,0,100,100', lines: [{ name: 'OCR Btn', x: 50, y: 50, w: 20, h: 10 }] },
    view: () => ({ x: 0, y: 0, width: 100, height: 100 }),
  }
  assert.equal(methods.hit.call(hitCtx, 1, 1).id, 2)
  assert.equal(methods.hitInvokable.call(hitCtx, 1, 1).id, 2)
  assert.equal(methods.findLabel.call(hitCtx, '发送').id, 2)
  assert.equal(methods.findLabel.call(hitCtx, 'OCR Btn').name, 'OCR Btn')
  assert.equal(methods.resolveId.call(hitCtx, 2).name, '发送')
  assert.equal(methods.ocrHint.call(hitCtx).window, 7)
  const { Guard } = await import('../guard.js')
  for (const name of Object.keys(methods)) {
    assert.equal(typeof Guard.prototype[name], 'function', `Guard should install ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Guard.prototype, name), false)
  }
})

test('phase6 live frames split keeps live-frames a slim facade over capture and text groups', async () => {
  const src = readFileSync(new URL('runtime/live-frames.js', root), 'utf8')
  const modules = ['runtime/live-frames-text.js', 'runtime/live-frames-snap.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 10, 'live-frames.js should stay a slim facade')
  assert.match(src, /from '\.\/live-frames-text\.js'/)
  assert.match(src, /from '\.\/live-frames-snap\.js'/)
  assert.match(src, /export const liveFrameMethods = \{ \.\.\.liveFrameTextMethods, \.\.\.liveFrameSnapMethods \}/)
  assert.doesNotMatch(src, /async captureFrame\(/)
  assert.doesNotMatch(src, /formatControls\(/)
  const text = await import('../runtime/live-frames-text.js')
  const snap = await import('../runtime/live-frames-snap.js')
  const combined = await import('../runtime/live-frames.js')
  assert.deepEqual(Object.keys(text.liveFrameTextMethods).sort(), [
    'formatControls', 'formatMonitorLine', 'pruneOldImages', 'withOcrHint',
  ])
  assert.deepEqual(Object.keys(snap.liveFrameSnapMethods).sort(), [
    'annotatedSnap', 'captureFrame', 'diag', 'invalidateSnapForFailure', 'saveFrame', 'snapRef',
  ])
  const methods = combined.liveFrameMethods
  assert.deepEqual(Object.keys(methods).sort(), [
    'annotatedSnap', 'captureFrame', 'diag', 'formatControls', 'formatMonitorLine',
    'invalidateSnapForFailure', 'pruneOldImages', 'saveFrame', 'snapRef', 'withOcrHint',
  ])
  const controls = text.liveFrameTextMethods.formatControls([
    { id: 2, name: '发送', role: 'button', x: 10, y: 20, w: 60, h: 30 },
    { id: 1, name: '输入内容', role: 'edit', x: 5, y: 80, w: 120, h: 30, focused: true, settable: true },
  ])
  assert.match(controls, /^#2 发送 \(10,20\)/)
  assert.match(controls, /FOCUS: text input "输入内容" is already focused/)
  assert.equal(text.liveFrameTextMethods.withOcrHint('A', 10, null), 'A')
  const line = text.liveFrameTextMethods.formatMonitorLine(
    { index: 2, count: 2, width: 1920, height: 1080, left: 0, top: 0, primary: true },
    { x: 0, y: 0, w: 900, h: 700, mode: 'window' },
  )
  assert.match(line, /Screenshot: monitor 2\/2 \(primary\) — 1920x1080 at \(0,0\); captured region 900x700 at \(0,0\) \(cropped to the foreground window\)\./)
  const guard = { observation: { id: 'o1' }, numbers: {}, numbered: {}, ocr: {} }
  let invalidated = 0
  const runner = { engine: { guard }, browser: { invalidate: () => { invalidated++ } }, currentObsId: 'o1', latestZoom: 'z', lastSnap: { ref: 'r' } }
  methods.invalidateSnapForFailure.call(runner)
  assert.equal(guard.observation, null)
  assert.equal(guard.numbers, null)
  assert.equal(guard.numbered, null)
  assert.equal(guard.ocr, null)
  assert.equal(invalidated, 1)
  assert.equal(runner.currentObsId, null)
  assert.equal(runner.latestZoom, null)
  assert.equal(runner.lastSnap, null)
  const { LiveRunner } = await import('../live.js')
  for (const name of Object.keys(methods)) {
    assert.equal(typeof LiveRunner.prototype[name], 'function', `LiveRunner should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(LiveRunner.prototype, name), false)
  }
})

test('phase6 cdp websocket split keeps native, tiny fallback and connection modules behind one facade', async () => {
  const src = readFileSync(new URL('runtime/cdp-websocket.js', root), 'utf8')
  const modules = ['runtime/cdp-websocket-native.js', 'runtime/cdp-websocket-tiny.js', 'runtime/cdp-websocket-connection.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 16, 'cdp-websocket.js should stay a slim facade')
  assert.match(src, /from '\.\/cdp-websocket-native\.js'/)
  assert.match(src, /from '\.\/cdp-websocket-tiny\.js'/)
  assert.match(src, /from '\.\/cdp-websocket-connection\.js'/)
  assert.match(src, /export \{ CDPConnection \}/)
  assert.doesNotMatch(src, /class CDPConnection/)
  assert.doesNotMatch(src, /function wrapNativeWebSocket/)
  assert.doesNotMatch(src, /function tinyWebSocket/)
  const native = await import('../runtime/cdp-websocket-native.js')
  const tiny = await import('../runtime/cdp-websocket-tiny.js')
  const connection = await import('../runtime/cdp-websocket-connection.js')
  const facade = await import('../runtime/cdp-websocket.js')
  assert.equal(typeof native.wrapNativeWebSocket, 'function')
  assert.equal(typeof tiny.tinyWebSocket, 'function')
  assert.equal(typeof connection.CDPConnection, 'function')
  assert.equal(facade.CDPConnection, connection.CDPConnection)
  assert.equal(typeof facade.openWebSocket, 'function')
  const tinySrc = readFileSync(new URL('runtime/cdp-websocket-tiny.js', root), 'utf8')
  for (const pattern of [/MAX_WS_HEADER = 64 \* 1024/, /MAX_WS_MESSAGE = 64 \* 1024 \* 1024/, /fragBytes/]) {
    assert.match(tinySrc, pattern)
  }
  const socket = { sent: [], closed: false, send(payload) { this.sent.push(JSON.parse(payload)) }, close() { this.closed = true } }
  const conn = new connection.CDPConnection(socket)
  const reply = conn.send('Runtime.evaluate', { expression: '1' })
  assert.equal(socket.sent.length, 1)
  assert.equal(socket.sent[0].method, 'Runtime.evaluate')
  socket.onmessage({ data: JSON.stringify({ id: socket.sent[0].id, result: { value: 1 } }) })
  assert.deepEqual(await reply, { value: 1 })
  conn.close()
  assert.equal(conn.closed, true)
  assert.equal(socket.closed, true)
  await assert.rejects(() => conn.send('Runtime.evaluate'), /closed/)
  for (const name of ['failAll', 'send', 'close']) {
    assert.equal(typeof connection.CDPConnection.prototype[name], 'function')
    assert.equal(Object.prototype.propertyIsEnumerable.call(connection.CDPConnection.prototype, name), false)
  }
})

test('phase6 cdp session split keeps attach, rpc and observation cache groups behind one facade', async () => {
  const src = readFileSync(new URL('runtime/cdp-session.js', root), 'utf8')
  const modules = ['runtime/cdp-session-attach.js', 'runtime/cdp-session-rpc.js', 'runtime/cdp-session-observe.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 12, 'cdp-session.js should stay a slim facade')
  assert.match(src, /from '\.\/cdp-session-attach\.js'/)
  assert.match(src, /from '\.\/cdp-session-rpc\.js'/)
  assert.match(src, /from '\.\/cdp-session-observe\.js'/)
  assert.match(src, /export const cdpSessionMethods = \{ \.\.\.cdpSessionAttachMethods, \.\.\.cdpSessionRpcMethods, \.\.\.cdpSessionObserveMethods \}/)
  assert.doesNotMatch(src, /async attachForForeground\(/)
  assert.doesNotMatch(src, /async observe\(/)
  const attach = await import('../runtime/cdp-session-attach.js')
  const rpc = await import('../runtime/cdp-session-rpc.js')
  const observe = await import('../runtime/cdp-session-observe.js')
  const combined = await import('../runtime/cdp-session.js')
  assert.deepEqual(Object.keys(attach.cdpSessionAttachMethods).sort(), ['attachForForeground', 'diag', 'listPages'])
  assert.deepEqual(Object.keys(rpc.cdpSessionRpcMethods).sort(), ['cdp', 'closeConnection', 'evaluate', 'rawEvaluate'])
  assert.deepEqual(Object.keys(observe.cdpSessionObserveMethods).sort(), [
    'bindScreenObservation', 'close', 'current', 'ensureObserved', 'invalidate', 'observe', 'shortcutCandidates',
  ])
  const methods = combined.cdpSessionMethods
  assert.equal(Object.keys(methods).length, 14)
  const logs = []
  attach.cdpSessionAttachMethods.diag.call({ log: (e) => logs.push(e) }, { type: 'x' })
  assert.deepEqual(logs, [{ type: 'x' }])
  let closed = 0
  const connCtx = { conn: { closed: false, close: () => { closed++ } }, attached: { id: 'p1' }, obs: { id: 'o1' } }
  rpc.cdpSessionRpcMethods.closeConnection.call(connCtx)
  assert.equal(closed, 1)
  assert.equal(connCtx.conn, null)
  assert.equal(connCtx.attached, null)
  assert.equal(connCtx.obs, null)
  await assert.rejects(() => rpc.cdpSessionRpcMethods.cdp.call({ conn: null }, 'Runtime.evaluate'), /not attached/)
  const sent = []
  const reply = await rpc.cdpSessionRpcMethods.cdp.call({
    conn: { closed: false, send: (method, params, timeoutMs) => { sent.push([method, params, timeoutMs]); return Promise.resolve({ result: { value: 7 } }) } },
  }, 'Runtime.evaluate', { expression: '2+5' }, 1234)
  assert.deepEqual(sent, [['Runtime.evaluate', { expression: '2+5' }, 1234]])
  assert.deepEqual(reply, { result: { value: 7 } })
  await assert.rejects(() => rpc.cdpSessionRpcMethods.evaluate.call({ conn: null }, '1+1'), /not attached/)
  const obs = { id: 'o1', at: 900, targetId: 'p1', page: { ok: true, shortcuts: [] } }
  const ctx = { now: () => 1000, obsTtl: 5000, obs, attached: { hwnd: 7, fgTitle: 'App' }, current: observe.cdpSessionObserveMethods.current }
  assert.equal(observe.cdpSessionObserveMethods.current.call(ctx, { hwnd: 7, title: 'App' }), obs)
  assert.equal(observe.cdpSessionObserveMethods.current.call(ctx, { hwnd: 8, title: 'App' }), null)
  assert.deepEqual(observe.cdpSessionObserveMethods.shortcutCandidates.call(ctx), [])
  observe.cdpSessionObserveMethods.invalidate.call(ctx)
  assert.equal(ctx.obs, null)
  const closing = { closed: false, closeConnection() { this.connClosed = true } }
  observe.cdpSessionObserveMethods.close.call(closing)
  assert.equal(closing.closed, true)
  assert.equal(closing.connClosed, true)
  const { BrowserCDP } = await import('../browser-cdp.js')
  for (const name of Object.keys(methods)) {
    assert.equal(typeof BrowserCDP.prototype[name], 'function', `BrowserCDP should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(BrowserCDP.prototype, name), false)
  }
})

test('phase6 guard actions after split keeps comparison and verification groups behind one facade', async () => {
  const src = readFileSync(new URL('runtime/guard-actions-after.js', root), 'utf8')
  const modules = ['runtime/guard-actions-compare.js', 'runtime/guard-actions-verify.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 10, 'guard-actions-after.js should stay a slim facade')
  assert.match(src, /from '\.\/guard-actions-compare\.js'/)
  assert.match(src, /from '\.\/guard-actions-verify\.js'/)
  assert.match(src, /export const guardActionAfterMethods = \{ \.\.\.guardActionCompareMethods, \.\.\.guardActionVerifyMethods \}/)
  assert.doesNotMatch(src, /sameApprovedWindow\(/)
  assert.doesNotMatch(src, /async after\(/)
  const compare = await import('../runtime/guard-actions-compare.js')
  const verify = await import('../runtime/guard-actions-verify.js')
  const combined = await import('../runtime/guard-actions-after.js')
  assert.deepEqual(Object.keys(compare.guardActionCompareMethods).sort(), [
    'sameApprovedWindow', 'sameFocusField', 'shouldVerify', 'signature',
  ])
  assert.deepEqual(Object.keys(verify.guardActionVerifyMethods).sort(), ['after', 'afterMark', 'outcome'])
  const methods = combined.guardActionAfterMethods
  assert.equal(Object.keys(methods).length, 7)
  const c = compare.guardActionCompareMethods
  const win = { hwnd: '7', pid: 1, process: 'app.exe', className: 'Chrome', title: 'App', exe: 'app.exe', exePath: 'C:/app.exe', dpi: 96, rect: [0, 0, 100, 100] }
  assert.equal(c.sameApprovedWindow(win, { ...win }), true)
  assert.equal(c.sameApprovedWindow(win, { ...win, hwnd: '8' }), false)
  assert.equal(c.sameApprovedWindow(win, { ...win, title: 'Other' }), false)
  assert.equal(c.sameFocusField({ id: 'e1', name: 'A' }, { id: 'e1', name: 'B' }), true)
  assert.equal(c.sameFocusField({ id: 'e1' }, { id: 'e2' }), false)
  assert.equal(c.sameFocusField({ role: 'edit', rect: [1, 2, 3, 4] }, { role: 'edit', rect: [1, 2, 3, 4] }), true)
  assert.equal(c.shouldVerify({ action: 'click' }), true)
  assert.equal(c.shouldVerify({ action: 'copy_region' }), false)
  assert.match(c.signature({ action: 'click', x: 10, y: 20, text: 'Hello' }, 7), /^click\|\|Hello\|/)
  const progress = []
  const outcomeCtx = {
    ...methods,
    noteProgress: (s) => progress.push(s),
    recordNoChange: () => ({ sameCount: 1, streak: 1 }),
  }
  const changed = methods.outcome.call(outcomeCtx, { action: 'click' }, { app: { hwnd: 7 } }, true, false)
  assert.equal(changed.status, 'changed')
  assert.equal(changed.classification, 'Changed')
  assert.equal(progress.length, 1)
  assert.equal(outcomeCtx.unverified, false)
  const winChanged = methods.outcome.call(outcomeCtx, { action: 'click' }, { app: { hwnd: 7 } }, true, false, { windowChanged: true })
  assert.equal(winChanged.classification, 'WindowChanged')
  assert.equal(winChanged.action, 'InspectNewWindow')
  const noChange = methods.outcome.call(outcomeCtx, { action: 'click' }, { app: { hwnd: 7 } }, false, true)
  assert.equal(noChange.status, 'nochange')
  assert.equal(noChange.action, 'ObserveAgain')
  const repeat = methods.outcome.call({ ...outcomeCtx, recordNoChange: () => ({ sameCount: 2, streak: 2 }) }, { action: 'click' }, { app: { hwnd: 7 } }, false, false)
  assert.equal(repeat.status, 'repeat')
  assert.equal(repeat.action, 'SwitchStrategy')
  const paused = methods.outcome.call({ ...outcomeCtx, recordNoChange: () => ({ sameCount: 3, streak: 3 }) }, { action: 'click' }, { app: { hwnd: 7 } }, false, false)
  assert.equal(paused.action, 'PauseForHuman')
  assert.equal(paused.stop, true)
  const { Guard } = await import('../guard.js')
  for (const name of Object.keys(methods)) {
    assert.equal(typeof Guard.prototype[name], 'function', `Guard should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Guard.prototype, name), false)
  }
})

test('phase6 guard batch state split keeps control, signature and dialog groups behind one facade', async () => {
  const src = readFileSync(new URL('runtime/guard-batch-state.js', root), 'utf8')
  const modules = ['runtime/guard-batch-controls.js', 'runtime/guard-batch-signatures.js', 'runtime/guard-batch-dialog.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 12, 'guard-batch-state.js should stay a slim facade')
  assert.match(src, /from '\.\/guard-batch-controls\.js'/)
  assert.match(src, /from '\.\/guard-batch-signatures\.js'/)
  assert.match(src, /from '\.\/guard-batch-dialog\.js'/)
  assert.match(src, /export const guardBatchStateMethods = \{ \.\.\.guardBatchControlMethods, \.\.\.guardBatchSignatureMethods, \.\.\.guardBatchDialogMethods \}/)
  assert.doesNotMatch(src, /captureBatchState\(/)
  assert.doesNotMatch(src, /batchSignature\(/)
  const controls = await import('../runtime/guard-batch-controls.js')
  const signatures = await import('../runtime/guard-batch-signatures.js')
  const dialog = await import('../runtime/guard-batch-dialog.js')
  const combined = await import('../runtime/guard-batch-state.js')
  assert.deepEqual(Object.keys(controls.guardBatchControlMethods).sort(), [
    'captureBatchState', 'controlsFromGrid', 'controlsFromRaw', 'focusOf',
  ])
  assert.deepEqual(Object.keys(signatures.guardBatchSignatureMethods).sort(), [
    'batchSignature', 'batchTargetRect', 'diffBatchState',
  ])
  assert.deepEqual(Object.keys(dialog.guardBatchDialogMethods).sort(), ['dialogOf', 'probeTransition'])
  const methods = combined.guardBatchStateMethods
  assert.equal(Object.keys(methods).length, 9)
  assert.deepEqual(methods.focusOf.call({}, { field: { name: 'Text', id: 'e1', rect: [1.2, 2.8, 3, 4] } }), { id: 'e1', name: 'Text', rect: [1, 3, 3, 4] })
  const grid = methods.controlsFromGrid.call({}, [{ name: ' OK ', role: 'BUTTON', x: '5', y: 6, w: 10, h: 20, focused: true }])
  assert.deepEqual(grid, [{ name: 'OK', role: 'button', x: 5, y: 6, w: 10, h: 20, focused: true }])
  assert.equal(methods.batchSignature.call({}, [{ action: 'wait', seconds: 1 }]), '')
  assert.equal(methods.batchTargetRect.call({ view: () => ({ x: 0, y: 0, width: 100, height: 100 }), regionPx: () => null }, [{ action: 'click' }]), null)
  assert.equal(await methods.probeTransition.call({}, null), null)
  const before = { controls: [], fg: { process: 'app', hwnd: 1, title: 'A' } }
  const same = { controls: [], fg: { process: 'app', hwnd: 1, title: 'A' } }
  assert.equal(methods.dialogOf(before, same).appeared, false)
  const dlg = methods.dialogOf(before, { controls: [{ role: 'dialog', name: 'Warning' }, { role: 'button', name: 'OK' }, { role: 'button', name: 'Cancel' }], fg: { process: '#32770', hwnd: 2, title: 'Warning' } })
  assert.equal(dlg.appeared, true)
  assert.equal(dlg.native, true)
  const { Guard } = await import('../guard.js')
  for (const name of Object.keys(methods)) {
    assert.equal(typeof Guard.prototype[name], 'function', `Guard should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Guard.prototype, name), false)
  }
})

test('phase6 guard pointer target split keeps token, policy and verify groups behind one facade', async () => {
  const src = readFileSync(new URL('runtime/guard-pointer-target.js', root), 'utf8')
  const modules = [
    'runtime/guard-pointer-token.js', 'runtime/guard-pointer-policy.js',
    'runtime/guard-pointer-window.js', 'runtime/guard-pointer-assert.js', 'runtime/guard-pointer-observation.js',
    'runtime/guard-pointer-verify.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 12, 'guard-pointer-target.js should stay a slim facade')
  assert.match(src, /from '\.\/guard-pointer-token\.js'/)
  assert.match(src, /from '\.\/guard-pointer-policy\.js'/)
  assert.match(src, /from '\.\/guard-pointer-verify\.js'/)
  assert.match(src, /export const guardPointerTargetMethods = \{ \.\.\.guardPointerTokenMethods, \.\.\.guardPointerPolicyMethods, \.\.\.guardPointerVerifyMethods \}/)
  assert.doesNotMatch(src, /resolveToken\(/)
  assert.doesNotMatch(src, /async verifyObservation\(/)
  const token = await import('../runtime/guard-pointer-token.js')
  const policy = await import('../runtime/guard-pointer-policy.js')
  const verify = await import('../runtime/guard-pointer-verify.js')
  const combined = await import('../runtime/guard-pointer-target.js')
  assert.deepEqual(Object.keys(token.guardPointerTokenMethods).sort(), ['pointerPointsForStep', 'resolveToken'])
  assert.deepEqual(Object.keys(policy.guardPointerPolicyMethods).sort(), [
    'assertPointerTargets', 'assertPointerWithinObservation', 'checkTargetWindowPolicy',
  ])
  assert.deepEqual(Object.keys(verify.guardPointerVerifyMethods), ['verifyObservation'])
  const methods = combined.guardPointerTargetMethods
  assert.equal(Object.keys(methods).length, 6)
  const tokenCtx = { now: () => 1000, observation: { id: 'o1', expiresAt: 2000, items: [{ token: 't1', name: 'OK' }] } }
  assert.equal(methods.resolveToken.call(tokenCtx, 't1').name, 'OK')
  assert.throws(() => methods.resolveToken.call({ ...tokenCtx, now: () => 3000 }, 't1'), /expired/)
  assert.throws(() => methods.resolveToken.call(tokenCtx, 'nope'), /unknown or expired/)
  assert.deepEqual(methods.pointerPointsForStep.call({}, { action: 'scroll' }), [[500, 500]])
  assert.deepEqual(methods.pointerPointsForStep.call({}, { action: 'drag', x: 1, y: 2, w: 3, h: 4 }), [[1, 2], [3, 4]])
  const fg = { hwnd: 7, pid: 2, process: 'app', title: 'App', rect: [0, 0, 100, 100], dpi: 96 }
  const obs = { id: 'o1', at: 1000, expiresAt: 5000, window: 7, pid: 2, process: 'app', title: 'App', rect: [0, 0, 100, 100], dpi: 96 }
  const verifyCtx = { now: () => 1200, obsTtl: 5000, observation: obs, view: () => ({ x: 0, y: 0, width: 100, height: 100 }), driver: { foreground: async () => fg } }
  assert.equal((await methods.verifyObservation.call(verifyCtx, obs)).ok, true)
  await assert.rejects(() => methods.verifyObservation.call({ ...verifyCtx, driver: { foreground: async () => ({ ...fg, title: 'Other' }) } }, obs), /window title changed/)
  await assert.rejects(() => methods.verifyObservation.call({ ...verifyCtx, now: () => 9999 }, obs), /expired/)
  const policyCtx = { policyFor: () => ({ ask: true }), driver: { window: async () => ({ hwnd: 9, title: 'Secret' }) }, now: () => 1 }
  await assert.rejects(() => methods.checkTargetWindowPolicy.call(policyCtx, 9, { action: 'click' }, 7), (e) => e.code === 'APP_POLICY_BLOCKED')
  const okPolicyCtx = { ...policyCtx, policyFor: () => ({ allow: true }) }
  await methods.checkTargetWindowPolicy.call(okPolicyCtx, 9, { action: 'click' }, 7)
  const { Guard } = await import('../guard.js')
  for (const name of Object.keys(methods)) {
    assert.equal(typeof Guard.prototype[name], 'function', `Guard should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Guard.prototype, name), false)
  }
})

test('phase6 guard actions before split keeps preflight and input-continuity groups behind one facade', async () => {
  const src = readFileSync(new URL('runtime/guard-actions-before.js', root), 'utf8')
  const preflightSrc = readFileSync(new URL('runtime/guard-actions-preflight.js', root), 'utf8')
  const inputSrc = readFileSync(new URL('runtime/guard-actions-input.js', root), 'utf8')
  const modules = [
    'runtime/guard-actions-preflight.js', 'runtime/guard-actions-input.js',
    'runtime/guard-actions-input-recheck.js', 'runtime/guard-actions-input-stay.js',
    'runtime/guard-actions-preflight-approval.js', 'runtime/guard-actions-preflight-recheck.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.match(preflightSrc, /from '\.\/guard-actions-preflight-approval\.js'/)
  assert.match(preflightSrc, /from '\.\/guard-actions-preflight-recheck\.js'/)
  assert.ok(inputSrc.split(/\r?\n/).length < 12, 'guard-actions-input.js should only compose methods')
  assert.match(inputSrc, /from '\.\/guard-actions-input-recheck\.js'/)
  assert.match(inputSrc, /from '\.\/guard-actions-input-stay\.js'/)
  assert.doesNotMatch(inputSrc, /async recheckBeforeInput\(/)
  assert.doesNotMatch(inputSrc, /async stays\(/)
  assert.ok(src.split(/\r?\n/).length < 10, 'guard-actions-before.js should stay a slim facade')
  assert.match(src, /from '\.\/guard-actions-preflight\.js'/)
  assert.match(src, /from '\.\/guard-actions-input\.js'/)
  assert.match(src, /export const guardActionBeforeMethods = \{ \.\.\.guardActionPreflightMethods, \.\.\.guardActionInputMethods \}/)
  assert.doesNotMatch(src, /async before\(/)
  assert.doesNotMatch(src, /async stays\(/)
  const preflight = await import('../runtime/guard-actions-preflight.js')
  const input = await import('../runtime/guard-actions-input.js')
  const combined = await import('../runtime/guard-actions-before.js')
  assert.deepEqual(Object.keys(preflight.guardActionPreflightMethods), ['before'])
  assert.deepEqual(Object.keys(input.guardActionInputMethods).sort(), ['recheckBeforeInput', 'stays'])
  const methods = combined.guardActionBeforeMethods
  assert.deepEqual(Object.keys(methods), ['before', 'recheckBeforeInput', 'stays'])
  const beforeCtx = {
    review: 'never', now: () => 1000, focusBefore: 'stale',
    checkTakeover: async () => {}, policyFor: () => ({ mode: 'auto', ask: false }),
    approve: async () => 'allowed', view: () => ({ x: 0, y: 0, width: 100, height: 100 }),
    driver: { foreground: async () => ({ hwnd: 1, title: 'App' }) },
  }
  const result = await methods.before.call(beforeCtx, { action: 'click', x: 5, y: 5 }, { light: true })
  assert.equal(result.frame, null)
  assert.equal(result.app.title, 'App')
  assert.equal(beforeCtx.focusBefore, null)
  await assert.rejects(
    () => methods.recheckBeforeInput.call({ driver: { focus: async () => null } }, { action: 'type' }),
    (e) => e.code === 'SENSITIVE_FIELD_REFUSED',
  )
  await methods.stays.call({ focusBefore: null })
  await assert.rejects(
    () => methods.stays.call({ focusBefore: { hwnd: 1 }, driver: { foreground: async () => ({ hwnd: 2 }) } }),
    /target changed/,
  )
  const { Guard } = await import('../guard.js')
  for (const name of Object.keys(methods)) {
    assert.equal(typeof Guard.prototype[name], 'function', `Guard should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Guard.prototype, name), false)
  }
})

test('phase6 tool-live split keeps result shaping and HUD lifecycle helpers outside the orchestrator', async () => {
  const src = readFileSync(new URL('runtime/tool-live.js', root), 'utf8')
  for (const rel of ['runtime/tool-live-result.js', 'runtime/tool-live-hud.js']) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 270, 'tool-live.js should keep only orchestration')
  assert.match(src, /from '\.\/tool-live-result\.js'/)
  assert.match(src, /from '\.\/tool-live-hud\.js'/)
  assert.doesNotMatch(src, /new TakeoverHelper/)
  assert.doesNotMatch(src, /applyProgress/)
  const result = await import('../runtime/tool-live-result.js')
  const hudHelpers = await import('../runtime/tool-live-hud.js')
  const cancelled = result.cancelledLiveValue()
  assert.equal(cancelled.reason, 'cancelled')
  assert.equal(cancelled.image, 'not-attached: no screenshot')
  assert.equal(result.cancelledLiveOutcome().lastImage, null)
  const out = { say: '', reason: 'done', rounds: 2, elapsedMs: 10, notes: [], log: [], error: 'boom', workflowDraft: { name: 'w' } }
  const noImage = result.buildLiveResult({ goal: 'g' }, out, { render: () => [{ text: 'unused' }] })
  assert.equal(noImage.content, null)
  assert.equal(noImage.value.image, 'not-attached: no screenshot')
  assert.equal(noImage.value.error, 'boom')
  assert.deepEqual(noImage.value.workflowDraft, { name: 'w' })
  const withImage = result.buildLiveResult({ goal: 'g' }, { ...out, lastImage: { id: 'img' } }, { render: () => [{ text: 'rendered' }] })
  assert.equal(withImage.value.image, 'attached')
  assert.deepEqual(withImage.content, [{ type: 'text', text: 'rendered' }, { type: 'image', attachment: { id: 'img' } }])
  const projections = new WeakMap()
  const exec = {}
  projections.set(exec, { content: withImage.content })
  assert.deepEqual(result.takeLiveProjection(projections, exec, { isError: false }), withImage.content)
  assert.equal(result.takeLiveProjection(projections, exec, { isError: false }), undefined)
  const resolutionOut = { notes: ['first'] }
  const resolution = await hudHelpers.collectTakeoverResolution({
    hud: { waitForResolution: async () => ({ action: 'message', text: ' hi ' }) },
    config: { hud: { messageWaitMs: 100 } },
    signal: new AbortController().signal,
    helperStop: { takeover: true },
    out: resolutionOut,
  })
  assert.equal(resolution.action, 'message')
  assert.deepEqual(resolutionOut.notes, ['first', 'User message during takeover: hi'])
  assert.equal(await hudHelpers.collectTakeoverResolution({ config: { hud: { messageWaitMs: 0 } }, helperStop: { takeover: true }, out: {} }), null)
  const calls = []
  hudHelpers.finishLiveHud({ hud: { finishAndStop: (o) => calls.push(o) }, out: { reason: 'done', elapsedMs: 5, notes: [] }, helperStop: null, resolution: null })
  assert.equal(calls[0].phase, 'done')
  assert.equal(calls[0].action, '完成')
  const fakeHud = { started: true, finished: false, finishAndStop: (o) => { calls.push(o); fakeHud.finished = true } }
  const host = { activeTakeover: fakeHud }
  let offCalled = false
  hudHelpers.disposeLiveHud({ host, hud: fakeHud, offStop: () => { offCalled = true } })
  assert.equal(offCalled, true)
  assert.equal(host.activeTakeover, null)
  assert.equal(calls[1].phase, 'paused')
  hudHelpers.finishLiveHud({ hud: { finishAndStop: (o) => calls.push(o) }, out: { reason: 'handoff', elapsedMs: 5, notes: ['handoff note'] }, helperStop: null, resolution: null })
  assert.equal(calls[2].phase, 'done')
  assert.equal(calls[2].action, '完成')
  assert.match(calls[2].message, /最后动作已完成/)
})

test('phase6 live frames snap split keeps captureFrame in its own method module behind the snap group', async () => {
  const src = readFileSync(new URL('runtime/live-frames-snap.js', root), 'utf8')
  const capRel = 'runtime/live-frames-capture.js'
  const stateRel = 'runtime/live-frames-capture-state.js'
  assert.ok(REQUIRED_PATHS.includes(capRel), `manifest should require ${capRel}`)
  assert.ok(REQUIRED_PATHS.includes(stateRel), `manifest should require ${stateRel}`)
  assert.ok(existsSync(fileURLToPath(new URL(capRel, root))), `${capRel} should exist`)
  assert.ok(existsSync(fileURLToPath(new URL(stateRel, root))), `${stateRel} should exist`)
  assert.ok(src.split(/\r?\n/).length < 95, 'live-frames-snap.js should stay focused on snapshot helpers')
  assert.match(src, /from '\.\/live-frames-capture\.js'/)
  assert.match(src, /\.\.\.liveFrameCaptureMethods/)
  assert.doesNotMatch(src, /async captureFrame\(/)
  const cap = await import('../runtime/live-frames-capture.js')
  const snap = await import('../runtime/live-frames-snap.js')
  assert.deepEqual(Object.keys(cap.liveFrameCaptureMethods), ['captureFrame'])
  assert.deepEqual(Object.keys(snap.liveFrameSnapMethods), [
    'diag', 'snapRef', 'invalidateSnapForFailure', 'annotatedSnap', 'saveFrame', 'captureFrame',
  ])
  assert.equal(typeof cap.liveFrameCaptureMethods.captureFrame, 'function')
  const capSrc = readFileSync(new URL(capRel, root), 'utf8')
  assert.match(capSrc, /import \{ acquireFrame, probeCaptureResult \} from '\.\/capture\.js'/)
  assert.match(capSrc, /import \{ bindCapture \} from '\.\/observation\.js'/)
  assert.match(capSrc, /from '\.\/live-frames-capture-state\.js'/)
  assert.doesNotMatch(capSrc, /liveFrameSnapMethods/)
})

test('phase6 shortcut registry entries split delegates entry building and phrase resolution', async () => {
  const src = readFileSync(new URL('runtime/shortcut-registry-entries.js', root), 'utf8')
  const modules = ['runtime/shortcut-registry-build.js', 'runtime/shortcut-registry-resolve.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 75, 'shortcut-registry-entries.js should stay focused on class glue and hints')
  assert.match(src, /from '\.\/shortcut-registry-build\.js'/)
  assert.match(src, /from '\.\/shortcut-registry-resolve\.js'/)
  assert.match(src, /entriesFor\(app\) \{\s*return buildRegistryEntries\(this, app\)\s*\}/)
  assert.match(src, /resolve\(app, query\) \{\s*return resolveShortcut\(this, app, query\)\s*\}/)
  assert.doesNotMatch(src, /curatedPack\(/)
  assert.doesNotMatch(src, /function duplicatesByChord/)
  const build = await import('../runtime/shortcut-registry-build.js')
  const resolve = await import('../runtime/shortcut-registry-resolve.js')
  assert.equal(typeof build.buildRegistryEntries, 'function')
  assert.equal(typeof resolve.resolveShortcut, 'function')
  assert.equal(typeof resolve.duplicatesByChord, 'function')
  const literal = resolve.resolveShortcut({}, {}, 'Ctrl+S')
  assert.equal(literal.literal, true)
  assert.equal(literal.chord, 'ctrl+s')
  const entries = [
    { intent: 'Save', label: '保存', chords: ['Ctrl+S'], aliases: ['save'], source: 'builtin', focus: 'any', verify: 'diff', confidence: 0.7, category: 'editor', appKey: 'editor' },
    { intent: 'Find', label: '查找', chords: ['Ctrl+F'], aliases: ['find'], source: 'builtin', focus: 'any', verify: 'diff', confidence: 0.7, category: 'editor', appKey: 'editor' },
  ]
  const found = resolve.resolveShortcut({ entriesFor: () => entries }, {}, 'save')
  assert.equal(found.intent, 'Save')
  assert.equal(found.chord, 'Ctrl+S')
  const dup = resolve.duplicatesByChord([
    { intent: 'A', chords: ['Ctrl+K'] },
    { intent: 'A', chords: ['Ctrl+K'] },
    { intent: 'B', chords: ['Ctrl+K'] },
  ])
  assert.deepEqual(dup.map((x) => x.intent), ['A', 'B'])
  const fakeRegistry = {
    fingerprint: () => ({ appKey: 'k', category: 'general' }),
    overridesFor: () => [],
    dynamicFor: () => ({ fresh: false, dynamic: [] }),
    statsFor: () => ({}),
  }
  const built = build.buildRegistryEntries(fakeRegistry, {})
  assert.ok(Array.isArray(built))
  assert.ok(built.every((rec) => rec.source === 'builtin' && rec.appKey === 'k'))
})

test('phase6 cdp websocket tiny split extracts frame encoding and handshake validation', async () => {
  const src = readFileSync(new URL('runtime/cdp-websocket-tiny.js', root), 'utf8')
  const modules = ['runtime/cdp-websocket-wire.js', 'runtime/cdp-websocket-handshake.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 190, 'cdp-websocket-tiny.js should stay focused on connection parsing')
  assert.match(src, /from '\.\/cdp-websocket-wire\.js'/)
  assert.match(src, /from '\.\/cdp-websocket-handshake\.js'/)
  assert.doesNotMatch(src, /function buildWsFrame/)
  assert.doesNotMatch(src, /createHash/)
  const wire = await import('../runtime/cdp-websocket-wire.js')
  const handshake = await import('../runtime/cdp-websocket-handshake.js')
  const decode = (frame) => {
    const masked = (frame[1] & 0x80) !== 0
    if (!masked) throw Error('client frame must be masked')
    const len = frame[1] & 0x7f
    const mask = frame.subarray(2, 6)
    const payload = frame.subarray(6, 6 + len)
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
    return payload.toString('utf8')
  }
  const short = wire.buildWsFrame(0x1, 'hi')
  assert.equal(short[0], 0x81)
  assert.equal(short.length, 6 + 2)
  assert.equal(decode(short), 'hi')
  const medium = wire.buildWsFrame(0x1, 'x'.repeat(126))
  assert.equal(medium[1] & 0x7f, 126)
  assert.equal(medium.length, 8 + 126)
  const req = handshake.buildUpgradeRequest(new URL('ws://127.0.0.1:9222/devtools/page/A?x=1'), 'KEY')
  assert.match(req, /^GET \/devtools\/page\/A\?x=1 HTTP\/1\.1\r\n/)
  assert.match(req, /Sec-WebSocket-Key: KEY\r\n/)
  const { createHash } = await import('node:crypto')
  const accept = createHash('sha1').update('KEY258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  assert.deepEqual(handshake.parseUpgradeResponse(`HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: ${accept}`, 'KEY'), { ok: true })
  assert.match(handshake.parseUpgradeResponse('HTTP/1.1 200 OK', 'KEY').error, /upgrade failed: HTTP\/1\.1 200 OK/)
  assert.match(handshake.parseUpgradeResponse('HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: bad', 'KEY').error, /invalid Sec-WebSocket-Accept/)
})

test('phase6 guard actions verify split extracts outcome classification behind the verify group', async () => {
  const src = readFileSync(new URL('runtime/guard-actions-verify.js', root), 'utf8')
  const rel = 'runtime/guard-actions-outcome.js'
  const helperRel = 'runtime/guard-actions-verify-helpers.js'
  for (const path of [rel, helperRel]) {
    assert.ok(REQUIRED_PATHS.includes(path), `manifest should require ${path}`)
    assert.ok(existsSync(fileURLToPath(new URL(path, root))), `${path} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 100, 'guard-actions-verify.js should stay focused on after/afterMark orchestration')
  assert.match(src, /from '\.\/guard-actions-outcome\.js'/)
  assert.match(src, /from '\.\/guard-actions-verify-helpers\.js'/)
  assert.match(src, /\.\.\.guardActionOutcomeMethods/)
  assert.doesNotMatch(src, /outcome\(step, before, changed, more/)
  assert.doesNotMatch(src, /fx - before\.frame\.left|fx - frameLike\.left/)
  assert.doesNotMatch(src, /WindowChanged: The target changed mid-action/)
  const helper = await import('../runtime/guard-actions-verify-helpers.js')
  assert.deepEqual(Object.keys(helper).sort(), [
    'clearObservationCache', 'focusChangedMidAction', 'strayedOutcome', 'verifyRegionRect', 'windowChangedAfter',
  ])
  const verify = await import('../runtime/guard-actions-verify.js')
  const outcome = await import('../runtime/guard-actions-outcome.js')
  assert.deepEqual(Object.keys(outcome.guardActionOutcomeMethods), ['outcome'])
  assert.deepEqual(Object.keys(verify.guardActionVerifyMethods), ['after', 'afterMark', 'outcome'])
  const methods = outcome.guardActionOutcomeMethods
  const baseCtx = () => ({
    unverified: true,
    progress: [],
    signature: () => 'sig',
    noteProgress(sig) { this.progress.push(sig) },
    recordNoChange: () => ({ sameCount: 1, streak: 1 }),
  })
  const changedCtx = baseCtx()
  const changed = methods.outcome.call(changedCtx, { action: 'click' }, { app: { hwnd: 1 } }, true, false, { windowChanged: false })
  assert.equal(changed.classification, 'Changed')
  assert.equal(changed.action, 'Continue')
  assert.equal(changedCtx.unverified, false)
  assert.deepEqual(changedCtx.progress, ['sig'])
  const windowRes = methods.outcome.call(baseCtx(), { action: 'click' }, { app: { hwnd: 1 } }, true, false, { windowChanged: true })
  assert.equal(windowRes.classification, 'WindowChanged')
  assert.equal(windowRes.action, 'InspectNewWindow')
  assert.equal(windowRes.stop, false)
  const noChangeCtx = baseCtx()
  const noChange = methods.outcome.call(noChangeCtx, { action: 'click' }, { app: { hwnd: 1 } }, false, false)
  assert.equal(noChange.status, 'nochange')
  assert.equal(noChange.action, 'ObserveAgain')
  assert.equal(noChangeCtx.unverified, true)
  const repeatCtx = { ...baseCtx(), recordNoChange: () => ({ sameCount: 2, streak: 2 }) }
  const repeat = methods.outcome.call(repeatCtx, { action: 'click' }, { app: { hwnd: 1 } }, false, true)
  assert.equal(repeat.action, 'SwitchStrategy')
  assert.equal(repeat.stop, true)
  const pauseCtx = { ...baseCtx(), recordNoChange: () => ({ sameCount: 3, streak: 3 }) }
  const pause = methods.outcome.call(pauseCtx, { action: 'click' }, { app: { hwnd: 1 } }, false, false)
  assert.equal(pause.action, 'PauseForHuman')
  assert.equal(pause.pause, true)
  assert.equal(pause.stop, true)
})

test('phase6 cdp session attach split extracts page listing and cached attachment reuse', async () => {
  const src = readFileSync(new URL('runtime/cdp-session-attach.js', root), 'utf8')
  const modules = ['runtime/cdp-session-pages.js', 'runtime/cdp-session-reuse.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 135, 'cdp-session-attach.js should stay focused on target attach')
  assert.match(src, /from '\.\/cdp-session-pages\.js'/)
  assert.match(src, /from '\.\/cdp-session-reuse\.js'/)
  assert.match(src, /\.\.\.cdpSessionPageMethods/)
  assert.doesNotMatch(src, /async listPages\(/)
  assert.doesNotMatch(src, /const stillVisible = async/)
  const pages = await import('../runtime/cdp-session-pages.js')
  const reuse = await import('../runtime/cdp-session-reuse.js')
  const attach = await import('../runtime/cdp-session-attach.js')
  assert.deepEqual(Object.keys(pages.cdpSessionPageMethods).sort(), ['diag', 'listPages'])
  assert.deepEqual(Object.keys(attach.cdpSessionAttachMethods), ['diag', 'listPages', 'attachForForeground'])
  assert.equal(typeof reuse.reuseAttachedForeground, 'function')
  const logs = []
  pages.cdpSessionPageMethods.diag.call({ log: (e) => logs.push(e) }, { type: 'cdp-attach' })
  assert.deepEqual(logs, [{ type: 'cdp-attach' }])
  const attached = { hwnd: 1, fgTitle: 'Title - Chrome', title: 'Page', pageTitle: 'Page', url: 'https://x' }
  const visible = await reuse.reuseAttachedForeground({
    attached,
    rawEvaluate: async () => ({ vis: 'visible', title: 'Page', href: 'https://x' }),
    closeConnection() { throw Error('should not close') },
    now: () => 1000,
  }, { hwnd: 1, title: 'Title - Chrome' })
  assert.equal(visible, attached)
  let closed = 0
  const hidden = await reuse.reuseAttachedForeground({
    attached,
    rawEvaluate: async () => ({ vis: 'hidden', title: 'Page', href: 'https://x' }),
    closeConnection() { closed++ },
    now: () => 1000,
  }, { hwnd: 1, title: 'Title - Chrome' })
  assert.equal(hidden, null)
  assert.equal(closed, 1)
})

test('phase6 guard-pointer-lookup split separates OCR cache from element lookups while keeping method order', async () => {
  const src = readFileSync(new URL('runtime/guard-pointer-lookup.js', root), 'utf8')
  const modules = ['runtime/guard-pointer-ocr.js', 'runtime/guard-pointer-elements.js']
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 20, 'guard-pointer-lookup.js should stay a small group facade')
  assert.match(src, /from '\.\/guard-pointer-ocr\.js'/)
  assert.match(src, /from '\.\/guard-pointer-elements\.js'/)
  assert.doesNotMatch(src, /this\.driver/)
  const ocr = await import('../runtime/guard-pointer-ocr.js')
  const elements = await import('../runtime/guard-pointer-elements.js')
  const lookup = await import('../runtime/guard-pointer-lookup.js')
  assert.deepEqual(Object.keys(ocr).sort(), ['ocrHint', 'refreshOcr'])
  assert.deepEqual(Object.keys(elements).sort(), ['adoptSnapshot', 'findLabel', 'hit', 'hitInvokable', 'resolveId'])
  assert.deepEqual(Object.keys(lookup.guardPointerLookupMethods), [
    'refreshOcr', 'adoptSnapshot', 'resolveId', 'ocrHint', 'hit', 'hitInvokable', 'findLabel',
  ])
  const ctx = {
    now: () => 1000,
    observation: { id: 'o1', expiresAt: 5000, window: 7, title: 'App', items: [{ id: 2, token: 'b', name: '发送', x: 0, y: 0, w: 60, h: 30, invoke: true }] },
    ocr: { at: 900, window: 7, title: 'App', screenKey: '0,0,100,100', lines: [{ name: 'OCR Btn', x: 50, y: 50, w: 20, h: 10 }] },
    view: () => ({ x: 0, y: 0, width: 100, height: 100 }),
  }
  assert.equal(lookup.guardPointerLookupMethods.ocrHint.call(ctx).window, 7)
  assert.equal(lookup.guardPointerLookupMethods.hit.call(ctx, 1, 1).id, 2)
  assert.equal(lookup.guardPointerLookupMethods.findLabel.call(ctx, '发送').id, 2)
  assert.equal(lookup.guardPointerLookupMethods.findLabel.call(ctx, 'OCR Btn').name, 'OCR Btn')
  assert.equal(lookup.guardPointerLookupMethods.resolveId.call(ctx, 2).name, '发送')
})

test('phase6 guard-observation split separates capture, items and state summary while keeping method order', async () => {
  const src = readFileSync(new URL('runtime/guard-observation.js', root), 'utf8')
  const modules = [
    'runtime/guard-observation-capture.js', 'runtime/guard-observation-items.js', 'runtime/guard-observation-state.js',
    'runtime/guard-observation-state-format.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 25, 'guard-observation.js should stay a slim method-group facade')
  assert.match(src, /from '\.\/guard-observation-capture\.js'/)
  assert.match(src, /from '\.\/guard-observation-items\.js'/)
  assert.match(src, /from '\.\/guard-observation-state\.js'/)
  const stateSrc = readFileSync(new URL('runtime/guard-observation-state.js', root), 'utf8')
  assert.match(stateSrc, /from '\.\/guard-observation-state-format\.js'/)
  assert.doesNotMatch(src, /async stateInfo\(/)
  assert.doesNotMatch(src, /async refreshItems\(/)
  const capture = await import('../runtime/guard-observation-capture.js')
  const items = await import('../runtime/guard-observation-items.js')
  const state = await import('../runtime/guard-observation-state.js')
  const observation = await import('../runtime/guard-observation.js')
  assert.deepEqual(Object.keys(capture).sort(), ['freshFrame', 'map', 'peekFrame', 'regionPx'])
  assert.deepEqual(Object.keys(items).sort(), ['attachSnapshot', 'installObservation', 'refreshItems', 'scanItems'])
  assert.deepEqual(Object.keys(state), ['stateInfo'])
  assert.deepEqual(Object.keys(observation.guardObservationMethods), [
    'regionPx', 'freshFrame', 'peekFrame', 'map', 'refreshItems', 'installObservation', 'attachSnapshot', 'scanItems', 'stateInfo',
  ])
  const view = { x: 0, y: 0, width: 100, height: 100 }
  assert.deepEqual(capture.regionPx.call({ view: () => view, toPx: (x, y) => ({ x, y }) }, { action: 'scroll' }),
    { x: 0, y: 25, w: 100, h: 50 })
  const ctx = { obsSeq: 0, obsTtl: 5000, numbered: null, observation: null, view: () => view }
  const obs = items.installObservation.call(ctx, { fg: { hwnd: 7, title: 'App' }, items: [{ name: 'OK' }], itemsAt: 900, at: 1000 })
  assert.equal(obs.id, 'obs_1_1000')
  assert.equal(obs.items[0].token, 'e1_1')
  assert.equal(ctx.observation, obs)
})

test('phase6 workflow-recorder split extracts item matching, expectation and action normalization helpers', async () => {
  const src = readFileSync(new URL('runtime/workflow-recorder.js', root), 'utf8')
  const focusSrc = readFileSync(new URL('runtime/workflow-record-focus.js', root), 'utf8')
  const modules = [
    'runtime/workflow-record-match.js', 'runtime/workflow-record-expect.js', 'runtime/workflow-record-step.js',
    'runtime/workflow-record-focus.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 120, 'workflow-recorder.js should keep the recorder class and call orchestration only')
  assert.match(src, /from '\.\/workflow-record-match\.js'/)
  assert.match(src, /from '\.\/workflow-record-expect\.js'/)
  assert.match(src, /from '\.\/workflow-record-step\.js'/)
  assert.match(src, /from '\.\/workflow-record-focus\.js'/)
  assert.match(focusSrc, /isSensitiveFocusField/)
  assert.match(focusSrc, /isSensitiveControl/)
  assert.doesNotMatch(src, /function focusFieldSensitive\(/)
  assert.doesNotMatch(src, /function selectorFromFocusField\(/)
  assert.doesNotMatch(src, /function findRecordItem\(/)
  assert.doesNotMatch(src, /function deriveExpect\(/)
  const match = await import('../runtime/workflow-record-match.js')
  const expect = await import('../runtime/workflow-record-expect.js')
  const step = await import('../runtime/workflow-record-step.js')
  const focus = await import('../runtime/workflow-record-focus.js')
  const recorder = await import('../runtime/workflow-recorder.js')
  assert.deepEqual(Object.keys(match).sort(), [
    'CLICK_ACTIONS', 'findRecordItem', 'meaningfulName', 'obsItems', 'selectorFromItem', 'sensitiveItem',
  ])
  assert.deepEqual(Object.keys(expect), ['deriveExpect', 'finalizeRecordExpectations'])
  assert.deepEqual(Object.keys(step), ['applyRecordedAction'])
  assert.deepEqual(Object.keys(focus).sort(), ['focusFieldSensitive', 'selectorFromFocusField'])
  assert.deepEqual(Object.keys(recorder).sort(), ['MAX_RECORDED_STEPS', 'WorkflowRecorder'])
  assert.equal(recorder.MAX_RECORDED_STEPS, 120)
  const rec = new recorder.WorkflowRecorder({ goal: 'split click' })
  rec.addCall({ trace: [{ action: 'click', step: { action: 'click', x: 10, y: 20 } }] })
  const draft = rec.build()
  assert.equal(draft.steps.length, 1)
  assert.deepEqual(draft.steps[0].coords, { x: 10, y: 20 })
  assert.deepEqual(draft.steps[0].expect, { stable: true })
})
test('phase6 memory split separates labels, summary, round, messages and RoundHistory facade', async () => {
  const src = readFileSync(new URL('runtime/memory.js', root), 'utf8')
  const modules = [
    'runtime/memory-labels.js', 'runtime/memory-summary.js', 'runtime/memory-round.js',
    'runtime/memory-messages.js', 'runtime/memory-history.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 10, 'memory.js should be a tiny re-export facade')
  assert.match(src, /export \{ extractGoalConstraints, compactStepLabel \} from '\.\/memory-labels\.js'/)
  assert.match(src, /export \{ RoundHistory \} from '\.\/memory-history\.js'/)
  const historySrc = readFileSync(new URL('runtime/memory-history.js', root), 'utf8')
  assert.ok(historySrc.split(/\r?\n/).length < 120, 'memory-history.js should keep RoundHistory wiring only')
  assert.match(historySrc, /from '\.\/memory-summary\.js'/)
  assert.match(historySrc, /from '\.\/memory-round\.js'/)
  assert.match(historySrc, /from '\.\/memory-messages\.js'/)
  assert.doesNotMatch(historySrc, /const title = /)
  const labels = await import('../runtime/memory-labels.js')
  const summary = await import('../runtime/memory-summary.js')
  const round = await import('../runtime/memory-round.js')
  const messages = await import('../runtime/memory-messages.js')
  const history = await import('../runtime/memory-history.js')
  const facade = await import('../runtime/memory.js')
  assert.deepEqual(Object.keys(labels).sort(), [
    'MEMORY_IMAGE_WEIGHT', 'clipText', 'compactStepLabel', 'extractGoalConstraints',
  ])
  assert.deepEqual(Object.keys(summary).sort(), [
    'applyMemorySummary', 'buildMemorySummary', 'mergeMemoryRecords',
  ])
  assert.deepEqual(Object.keys(round), ['recordMemoryRound'])
  assert.deepEqual(Object.keys(messages), ['prepareMemoryMessages'])
  assert.deepEqual(Object.keys(history), ['RoundHistory'])
  assert.deepEqual(Object.keys(facade).sort(), ['RoundHistory', 'compactStepLabel', 'extractGoalConstraints'])
  assert.equal(labels.MEMORY_IMAGE_WEIGHT, 2000)
  assert.equal(facade.compactStepLabel({ action: 'type', text: 'secret' }), 'type 6 chars')
  const rh = new facade.RoundHistory({ memory: true }, () => {})
  assert.deepEqual(Object.getOwnPropertyNames(facade.RoundHistory.prototype).sort(), [
    'applyMemorySummary', 'buildMemorySummary', 'constructor', 'createMemory',
    'memoryMessageWeight', 'mergeMemoryRecords', 'prepareMemoryMessages', 'recordMemoryRound',
  ])
  const memory = rh.createMemory('goal text', true)
  assert.match(memory.goal, /goal text/)
  assert.ok(Array.isArray(memory.constraints))
})

test('phase6 plugin-config split keeps a slim facade over settings, routing, model, labels and abort modules', async () => {
  const src = readFileSync(new URL('runtime/plugin-config.js', root), 'utf8')
  const modules = [
    'runtime/plugin-config-settings.js', 'runtime/plugin-live-route.js', 'runtime/plugin-live-model.js',
    'runtime/plugin-step-labels.js', 'runtime/plugin-abort.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 12, 'plugin-config.js should be a small re-export facade')
  assert.match(src, /from '\.\/plugin-config-settings\.js'/)
  assert.match(src, /from '\.\/plugin-live-route\.js'/)
  assert.match(src, /from '\.\/plugin-live-model\.js'/)
  assert.match(src, /from '\.\/plugin-step-labels\.js'/)
  assert.match(src, /from '\.\/plugin-abort\.js'/)
  const settingsSrc = readFileSync(new URL('runtime/plugin-config-settings.js', root), 'utf8')
  const routeSrc = readFileSync(new URL('runtime/plugin-live-route.js', root), 'utf8')
  const modelSrc = readFileSync(new URL('runtime/plugin-live-model.js', root), 'utf8')
  const labelsSrc = readFileSync(new URL('runtime/plugin-step-labels.js', root), 'utf8')
  const abortSrc = readFileSync(new URL('runtime/plugin-abort.js', root), 'utf8')
  assert.ok(settingsSrc.split(/\r?\n/).length < 100, 'plugin-config-settings.js should stay focused on settings')
  assert.ok(routeSrc.split(/\r?\n/).length < 130, 'plugin-live-route.js should stay focused on routing')
  assert.ok(modelSrc.split(/\r?\n/).length < 80, 'plugin-live-model.js should stay focused on model checks')
  assert.ok(labelsSrc.split(/\r?\n/).length < 50, 'plugin-step-labels.js should stay focused on labels')
  assert.ok(abortSrc.split(/\r?\n/).length < 40, 'plugin-abort.js should stay focused on abort binding')
  assert.match(settingsSrc, /from '\.\.\/policy\.js'/)
  assert.match(settingsSrc, /from '\.\.\/takeover\.js'/)
  assert.match(labelsSrc, /from '\.\.\/cost\.js'/)
  assert.doesNotMatch(routeSrc, /function loadSettings/)
  assert.doesNotMatch(modelSrc, /function loadSettings/)
  const settings = await import('../runtime/plugin-config-settings.js')
  const route = await import('../runtime/plugin-live-route.js')
  const model = await import('../runtime/plugin-live-model.js')
  const labels = await import('../runtime/plugin-step-labels.js')
  const abort = await import('../runtime/plugin-abort.js')
  const facade = await import('../runtime/plugin-config.js')
  assert.deepEqual(Object.keys(settings).sort(), ['readConfig', 'readLiveConfig'])
  assert.deepEqual(Object.keys(route).sort(), [
    'DEFAULT_SLOW_LIVE_ROUTES', 'resolveHedgeRoutes', 'resolveLiveRoute', 'resolveLiveTransport',
  ])
  assert.deepEqual(Object.keys(model).sort(), [
    'assertImageModel', 'getAttachmentStore', 'liveReasoningEffort', 'modelSupportsImage',
  ])
  assert.deepEqual(Object.keys(labels).sort(), ['describeProposalZh', 'stepLabel'])
  assert.deepEqual(Object.keys(abort), ['bindDriverAbort'])
  assert.deepEqual(Object.keys(facade).sort(), [
    'DEFAULT_SLOW_LIVE_ROUTES', 'assertImageModel', 'bindDriverAbort', 'describeProposalZh',
    'getAttachmentStore', 'liveReasoningEffort', 'modelSupportsImage', 'readConfig', 'readLiveConfig',
    'resolveHedgeRoutes', 'resolveLiveRoute', 'resolveLiveTransport', 'stepLabel',
  ])
  assert.deepEqual(route.DEFAULT_SLOW_LIVE_ROUTES, [])
  assert.equal(route.DEFAULT_SLOW_LIVE_ROUTES, facade.DEFAULT_SLOW_LIVE_ROUTES)
  assert.deepEqual(facade.resolveHedgeRoutes({
    cfg: { live: { fallback: { provider: 'c', model: 'm' } } },
    routeSource: 'session', primaryProvider: 'x', primaryModel: 'y',
  }), [])
  assert.equal(facade.modelSupportsImage({ inputModalities: ['image'] }), true)
  assert.equal(facade.modelSupportsImage({ input: ['text'] }), false)
  assert.equal(facade.stepLabel({ action: 'type', text: 'secret' }), '输入 6 个字符')
  assert.equal(facade.stepLabel({ action: 'setValue', text: 'secret', x: 10, y: 20 }), '填入 6 个字符 @ (10, 20)')
  const reasons = []
  const ctrl = new AbortController()
  const off = facade.bindDriverAbort(ctrl.signal, () => ({ cancelPending(reason) { reasons.push(reason) } }))
  ctrl.abort(new Error('stop'))
  off()
  assert.deepEqual(reasons, ['stop'])
})

test('phase6 driver-window split separates base window/state, shortcut scan, UIA actions and borrow protocol', async () => {
  const src = readFileSync(new URL('runtime/driver-window.js', root), 'utf8')
  const modules = [
    'runtime/driver-window-base.js', 'runtime/driver-shortcuts.js',
    'runtime/driver-uia-actions.js', 'runtime/driver-borrow.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 25, 'driver-window.js should be a small method-group facade')
  assert.match(src, /from '\.\/driver-window-base\.js'/)
  assert.match(src, /from '\.\/driver-shortcuts\.js'/)
  assert.match(src, /from '\.\/driver-uia-actions\.js'/)
  assert.match(src, /from '\.\/driver-borrow\.js'/)
  const baseSrc = readFileSync(new URL('runtime/driver-window-base.js', root), 'utf8')
  const shortcutSrc = readFileSync(new URL('runtime/driver-shortcuts.js', root), 'utf8')
  const uiaSrc = readFileSync(new URL('runtime/driver-uia-actions.js', root), 'utf8')
  const borrowSrc = readFileSync(new URL('runtime/driver-borrow.js', root), 'utf8')
  assert.ok(baseSrc.split(/\r?\n/).length < 100, 'driver-window-base.js should stay focused on probes')
  assert.ok(shortcutSrc.split(/\r?\n/).length < 120, 'driver-shortcuts.js should stay focused on shortcut scan')
  assert.ok(uiaSrc.split(/\r?\n/).length < 90, 'driver-uia-actions.js should stay focused on UIA actions')
  assert.ok(borrowSrc.split(/\r?\n/).length < 90, 'driver-borrow.js should stay focused on borrow protocol')
  assert.match(baseSrc, /from 'node:timers\/promises'/)
  assert.match(shortcutSrc, /from 'node:string_decoder'/)
  assert.match(shortcutSrc, /from '\.\/driver-launch\.js'/)
  assert.doesNotMatch(baseSrc, /resolveHostLaunch/)
  assert.doesNotMatch(uiaSrc, /StringDecoder/)
  const base = await import('../runtime/driver-window-base.js')
  const scan = await import('../runtime/driver-shortcuts.js')
  const uia = await import('../runtime/driver-uia-actions.js')
  const borrow = await import('../runtime/driver-borrow.js')
  const facade = await import('../runtime/driver-window.js')
  assert.deepEqual(Object.keys(base.driverWindowBaseMethods), [
    'cursor', 'foreground', 'windowAt', 'state', 'window', 'windows', 'windowControl',
    'waitForForegroundChange', 'focus', 'uia',
  ])
  assert.deepEqual(Object.keys(scan.driverShortcutMethods), ['shortcuts'])
  assert.deepEqual(Object.keys(uia.driverUiaActionMethods), ['invoke', 'setValue'])
  assert.deepEqual(Object.keys(borrow.driverBorrowMethods), [
    'borrowBegin', 'borrowEnd', 'borrowRelease', 'borrowReset',
  ])
  assert.deepEqual(Object.keys(facade.driverWindowMethods), [
    'cursor', 'foreground', 'windowAt', 'state', 'window', 'windows', 'windowControl',
    'waitForForegroundChange', 'focus', 'uia',
    'shortcuts', 'invoke', 'setValue', 'borrowBegin', 'borrowEnd', 'borrowRelease', 'borrowReset',
  ])
  const empty = await base.driverWindowBaseMethods.window.call({}, {})
  assert.equal(empty.exists, false)
  assert.equal(empty.reason, 'empty-target')
  const fg = await base.driverWindowBaseMethods.waitForForegroundChange.call(
    { foreground: async () => ({ hwnd: '2', title: 'New' }) },
    { hwnd: '1', title: 'Old' }, 1000,
  )
  assert.deepEqual(fg, { hwnd: '2', title: 'New' })
  const invoked = []
  const ctx = { inlineBorrowPending: 0, call: async (method, payload) => { invoked.push([method, payload]); return true } }
  assert.equal(await uia.driverUiaActionMethods.invoke.call(ctx, 'el-1', { targetHwnd: '7' }), true)
  assert.equal(ctx.inlineBorrowPending, 0)
  assert.deepEqual(invoked, [['invoke', { iid: 'el-1', targetHwnd: '7' }]])
})

test('phase6 engine-commands split separates builtin recognition, context probes, shortcut control, Action IR and local path', async () => {
  const src = readFileSync(new URL('runtime/engine-commands.js', root), 'utf8')
  const modules = [
    'runtime/engine-command-builtin.js', 'runtime/engine-command-context.js',
    'runtime/engine-shortcut-control.js', 'runtime/engine-action-ir.js', 'runtime/engine-command-local.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 25, 'engine-commands.js should be a small facade')
  assert.match(src, /from '\.\/engine-command-builtin\.js'/)
  assert.match(src, /from '\.\/engine-command-context\.js'/)
  assert.match(src, /from '\.\/engine-shortcut-control\.js'/)
  assert.match(src, /from '\.\/engine-action-ir\.js'/)
  assert.match(src, /from '\.\/engine-command-local\.js'/)
  const builtinSrc = readFileSync(new URL('runtime/engine-command-builtin.js', root), 'utf8')
  const contextSrc = readFileSync(new URL('runtime/engine-command-context.js', root), 'utf8')
  const shortcutSrc = readFileSync(new URL('runtime/engine-shortcut-control.js', root), 'utf8')
  const actionSrc = readFileSync(new URL('runtime/engine-action-ir.js', root), 'utf8')
  const localSrc = readFileSync(new URL('runtime/engine-command-local.js', root), 'utf8')
  assert.ok(builtinSrc.split(/\r?\n/).length < 40, 'builtin module should stay focused on recognition')
  assert.ok(contextSrc.split(/\r?\n/).length < 50, 'context module should stay focused on probes')
  assert.ok(shortcutSrc.split(/\r?\n/).length < 90, 'shortcut control module should stay focused on registry commands')
  assert.ok(actionSrc.split(/\r?\n/).length < 120, 'Action IR module should stay focused on dispatch')
  assert.ok(localSrc.split(/\r?\n/).length < 120, 'local command module should stay focused on fast path')
  assert.match(builtinSrc, /from '\.\.\/commands\.js'/)
  assert.match(builtinSrc, /from '\.\/action-ir\.js'/)
  assert.match(actionSrc, /from 'node:timers\/promises'/)
  assert.match(actionSrc, /from '\.\.\/commands\.js'/)
  assert.match(actionSrc, /from '\.\/shortcut-registry\.js'/)
  assert.match(localSrc, /from '\.\.\/guard\.js'/)
  assert.match(localSrc, /from '\.\/engine-command-builtin\.js'/)
  const builtin = await import('../runtime/engine-command-builtin.js')
  const context = await import('../runtime/engine-command-context.js')
  const shortcut = await import('../runtime/engine-shortcut-control.js')
  const action = await import('../runtime/engine-action-ir.js')
  const local = await import('../runtime/engine-command-local.js')
  const facade = await import('../runtime/engine-commands.js')
  assert.deepEqual(Object.keys(builtin).sort(), ['CLICK_NUMBER_RE', 'SHOW_NUMBERS_RE', 'isBuiltinCommand'])
  assert.deepEqual(Object.keys(context), ['engineCommandContextMethods'])
  assert.deepEqual(Object.keys(shortcut), ['engineShortcutControlMethods'])
  assert.deepEqual(Object.keys(action), ['engineActionIrMethods'])
  assert.deepEqual(Object.keys(local), ['engineLocalCommandMethods'])
  assert.deepEqual(Object.keys(facade).sort(), ['CLICK_NUMBER_RE', 'engineCommandMethods', 'isBuiltinCommand'])
  assert.deepEqual(Object.keys(facade.engineCommandMethods), [
    'currentApp', 'currentFocusField', 'runShortcutControl', 'runActionIR', 'runCommand',
  ])
  assert.equal(facade.isBuiltinCommand('show numbers'), true)
  assert.equal(facade.isBuiltinCommand('显示编号'), true)
  assert.equal(facade.isBuiltinCommand('click 3'), true)
  assert.equal(facade.isBuiltinCommand(''), false)
  assert.equal(facade.CLICK_NUMBER_RE.exec('点击 12')[1], '12')
  assert.equal(facade.CLICK_NUMBER_RE.exec('click 100'), null)
  const ctx = {
    driver: {
      foreground: async () => ({ exe: 'notepad.exe' }),
      focus: async () => ({ field: { id: 'field-1' } }),
    },
  }
  assert.deepEqual(await facade.engineCommandMethods.currentApp.call(ctx), { exe: 'notepad.exe' })
  assert.deepEqual(await facade.engineCommandMethods.currentFocusField.call(ctx), { id: 'field-1' })
  assert.deepEqual(await facade.engineCommandMethods.runCommand.call({}, '   '), {
    matched: false, result: 'Empty command.',
  })
})

test('phase6 fast-client-gemini split separates message conversion, SSE events, DSH stream adapter and client facade', async () => {
  const src = readFileSync(new URL('runtime/fast-client-gemini.js', root), 'utf8')
  const modules = [
    'runtime/fast-client-gemini-messages.js', 'runtime/fast-client-gemini-events.js',
    'runtime/fast-client-gemini-stream.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 70, 'fast-client-gemini.js should keep the client facade only')
  assert.match(src, /from '\.\/fast-client-gemini-messages\.js'/)
  assert.match(src, /from '\.\/fast-client-gemini-events\.js'/)
  assert.match(src, /from '\.\/fast-client-gemini-stream\.js'/)
  assert.match(src, /export \{ toGeminiContents \} from '\.\/fast-client-gemini-messages\.js'/)
  const messagesSrc = readFileSync(new URL('runtime/fast-client-gemini-messages.js', root), 'utf8')
  const eventsSrc = readFileSync(new URL('runtime/fast-client-gemini-events.js', root), 'utf8')
  const streamSrc = readFileSync(new URL('runtime/fast-client-gemini-stream.js', root), 'utf8')
  assert.ok(messagesSrc.split(/\r?\n/).length < 110, 'messages module should stay focused on conversion')
  assert.ok(eventsSrc.split(/\r?\n/).length < 100, 'events module should stay focused on SSE events')
  assert.ok(streamSrc.split(/\r?\n/).length < 110, 'stream module should stay focused on DSH chunks')
  assert.match(eventsSrc, /from 'node:http'/)
  assert.match(eventsSrc, /from '\.\/fast-client-transport\.js'/)
  assert.doesNotMatch(eventsSrc, /const GEMINI_FINISH_KINDS/)
  assert.match(streamSrc, /const GEMINI_FINISH_KINDS/)
  assert.doesNotMatch(streamSrc, /from 'node:http'/)
  const messages = await import('../runtime/fast-client-gemini-messages.js')
  const events = await import('../runtime/fast-client-gemini-events.js')
  const stream = await import('../runtime/fast-client-gemini-stream.js')
  const facade = await import('../runtime/fast-client-gemini.js')
  assert.deepEqual(Object.keys(messages).sort(), ['sanitizeGeminiSchema', 'toGeminiContents'])
  assert.deepEqual(Object.keys(events), ['streamGeminiEvents'])
  assert.deepEqual(Object.keys(stream), ['streamGeminiChunks'])
  assert.deepEqual(Object.keys(facade).sort(), ['GoogleGenerativeAIClient', 'toGeminiContents'])
  for (const name of ['preconnect', 'bodyFor', 'events', 'stream']) {
    assert.equal(typeof facade.GoogleGenerativeAIClient.prototype[name], 'function', `client should keep ${name}`)
  }
  const sigs = new Map([['call-1', 'sig-1']])
  const converted = facade.toGeminiContents([
    { role: 'system', content: [{ type: 'text', text: 'sys' }] },
    { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { role: 'assistant', content: [{ type: 'tool-call', id: 'call-1', name: 'desktop', arguments: '{"a":1}' }] },
    { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: 'ok' }] },
  ], new Map(), sigs)
  assert.equal(converted.system, 'sys')
  assert.equal(converted.contents.length, 3)
  assert.equal(converted.contents[1].parts[0].functionCall.args.a, 1)
  assert.equal(converted.contents[1].parts[0].thoughtSignature, 'sig-1')
  const client = new facade.GoogleGenerativeAIClient({
    baseURL: 'http://127.0.0.1:1/v1beta/', apiKey: 'k', model: 'models/gemini-x', reasoningEffort: 'low',
  })
  assert.equal(client.baseURL, 'http://127.0.0.1:1/v1beta')
  const body = client.bodyFor({
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    tools: [{ name: 'desktop', description: 'd', parameters: { type: 'object', additionalProperties: false } }],
    imageData: new Map(),
  })
  assert.deepEqual(body.tools[0].functionDeclarations[0].parameters, { type: 'object' })
})

test('phase6 launch-shortcuts split separates common metadata, .lnk parser, scanner and lookup index', async () => {
  const src = readFileSync(new URL('runtime/launch-shortcuts.js', root), 'utf8')
  const modules = [
    'runtime/launch-shortcut-common.js', 'runtime/launch-shortcut-lnk.js',
    'runtime/launch-shortcut-scan.js', 'runtime/launch-shortcut-index.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 15, 'launch-shortcuts.js should be a tiny re-export facade')
  assert.match(src, /from '\.\/launch-shortcut-common\.js'/)
  assert.match(src, /from '\.\/launch-shortcut-lnk\.js'/)
  assert.match(src, /from '\.\/launch-shortcut-scan\.js'/)
  assert.match(src, /from '\.\/launch-shortcut-index\.js'/)
  const commonSrc = readFileSync(new URL('runtime/launch-shortcut-common.js', root), 'utf8')
  const lnkSrc = readFileSync(new URL('runtime/launch-shortcut-lnk.js', root), 'utf8')
  const scanSrc = readFileSync(new URL('runtime/launch-shortcut-scan.js', root), 'utf8')
  const indexSrc = readFileSync(new URL('runtime/launch-shortcut-index.js', root), 'utf8')
  assert.ok(commonSrc.split(/\r?\n/).length < 50, 'common module should stay focused on metadata/name matching')
  assert.ok(lnkSrc.split(/\r?\n/).length < 120, 'lnk parser module should stay focused on Shell Link parsing')
  assert.ok(scanSrc.split(/\r?\n/).length < 100, 'scan module should stay focused on roots and filesystem scanning')
  assert.ok(indexSrc.split(/\r?\n/).length < 90, 'index module should stay focused on lookup index state')
  assert.match(scanSrc, /from 'node:fs'/)
  assert.match(scanSrc, /from '\.\/launch-shortcut-common\.js'/)
  assert.match(scanSrc, /from '\.\/launch-shortcut-lnk\.js'/)
  assert.match(indexSrc, /from 'node:path'/)
  assert.match(indexSrc, /from '\.\/launch-shortcut-scan\.js'/)
  assert.doesNotMatch(lnkSrc, /node:fs/)
  assert.doesNotMatch(commonSrc, /parseLnk/)
  const common = await import('../runtime/launch-shortcut-common.js')
  const lnk = await import('../runtime/launch-shortcut-lnk.js')
  const scan = await import('../runtime/launch-shortcut-scan.js')
  const index = await import('../runtime/launch-shortcut-index.js')
  const facade = await import('../runtime/launch-shortcuts.js')
  assert.deepEqual(Object.keys(common).sort(), [
    'AUMID_APPS', 'LAUNCH_SHORTCUT', 'markLaunchShortcut', 'normalizeLookupName',
  ])
  assert.deepEqual(Object.keys(lnk), ['parseLnk'])
  assert.deepEqual(Object.keys(scan), ['scanLaunchShortcuts'])
  assert.deepEqual(Object.keys(index), ['LaunchShortcutIndex'])
  assert.deepEqual(Object.keys(facade).sort(), [
    'AUMID_APPS', 'LAUNCH_SHORTCUT', 'LaunchShortcutIndex', 'markLaunchShortcut',
    'normalizeLookupName', 'parseLnk', 'scanLaunchShortcuts',
  ])
  assert.equal(facade.normalizeLookupName('  Microsoft_Edge.APP'), 'microsoft edge')
  assert.ok(facade.AUMID_APPS.some((app) => app.aumid === 'MSEdge'))
  const step = { action: 'open', text: 'calc' }
  assert.equal(facade.markLaunchShortcut(step, { kind: 'shell' }), step)
  assert.equal(step[facade.LAUNCH_SHORTCUT], true)
  assert.equal(step.launchShortcut.kind, 'shell')
  assert.equal(Object.keys(step).includes('launchShortcut'), false)
  assert.equal(facade.parseLnk(Buffer.alloc(0)), null)
  const lookup = new facade.LaunchShortcutIndex({ roots: [], env: {} })
  const edge = lookup.resolve('Microsoft Edge')
  assert.equal(edge.kind, 'shell')
  assert.match(edge.target, /MSEdge/)
  assert.deepEqual(lookup.list(), [])
})

test('phase6 fast-client-responses split separates request body, tool state, HTTP wire and client stream', async () => {
  const mainSrc = readFileSync(new URL('runtime/fast-client-responses.js', root), 'utf8')
  const modules = [
    'runtime/fast-client-responses-body.js', 'runtime/fast-client-responses-tools.js',
    'runtime/fast-client-responses-wire.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(mainSrc.split(/\r?\n/).length < 150, 'ResponsesClient module should stay focused on the event loop')
  assert.match(mainSrc, /from '\.\/fast-client-responses-body\.js'/)
  assert.match(mainSrc, /from '\.\/fast-client-responses-tools\.js'/)
  assert.match(mainSrc, /from '\.\/fast-client-responses-wire\.js'/)
  assert.doesNotMatch(mainSrc, /node:http/)
  const bodySrc = readFileSync(new URL('runtime/fast-client-responses-body.js', root), 'utf8')
  const toolsSrc = readFileSync(new URL('runtime/fast-client-responses-tools.js', root), 'utf8')
  const wireSrc = readFileSync(new URL('runtime/fast-client-responses-wire.js', root), 'utf8')
  assert.ok(bodySrc.split(/\r?\n/).length < 80, 'body builder should stay focused on request mapping')
  assert.ok(toolsSrc.split(/\r?\n/).length < 90, 'tool state should stay focused on identity binding and closure')
  assert.ok(wireSrc.split(/\r?\n/).length < 50, 'wire module should stay focused on HTTP open and gateway errors')
  assert.doesNotMatch(bodySrc, /from 'node:/)
  assert.match(toolsSrc, /from '\.\/fast-client-transport\.js'/)
  assert.match(toolsSrc, /validToolIndex/)
  assert.match(wireSrc, /from 'node:http'/)
  assert.match(wireSrc, /from 'node:https'/)
  assert.match(wireSrc, /agentFor/)
  const body = await import('../runtime/fast-client-responses-body.js')
  const tools = await import('../runtime/fast-client-responses-tools.js')
  const wire = await import('../runtime/fast-client-responses-wire.js')
  const main = await import('../runtime/fast-client-responses.js')
  assert.deepEqual(Object.keys(body), ['buildResponsesBody'])
  assert.deepEqual(Object.keys(tools), ['createResponsesToolState'])
  assert.deepEqual(Object.keys(wire), ['openResponsesStream'])
  assert.deepEqual(Object.keys(main), ['ResponsesClient'])
  const payload = body.buildResponsesBody({
    model: 'gpt-test',
    reasoningEffort: 'low',
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'sys rules' }] },
      { role: 'user', content: [{ type: 'text', text: 'hello' }, { type: 'image', attachment: 'a1' }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'call_1', name: 'desktop', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'ok' }, { type: 'image', attachment: 'missing' }] },
    ],
    tools: [{ name: 'desktop', description: 'act', parameters: { type: 'object' } }],
    imageData: new Map([['a1', 'QUJD']]),
  })
  assert.equal(payload.model, 'gpt-test')
  assert.equal(payload.stream, true)
  assert.equal(payload.store, false)
  assert.equal(payload.instructions, 'sys rules')
  assert.equal(payload.input[0].role, 'user')
  assert.deepEqual(payload.input[0].content.map((c) => c.type), ['input_text', 'input_image'])
  assert.equal(payload.input[0].content[1].image_url, 'data:image/jpeg;base64,QUJD')
  assert.equal(payload.input[1].type, 'function_call')
  assert.deepEqual(payload.input[2], { type: 'function_call_output', call_id: 'call_1', output: 'ok' })
  assert.deepEqual(payload.input[3].content.map((c) => c.text ?? c.image_url), ['Screenshot taken right after those actions:', '[screenshot unavailable]'])
  assert.deepEqual(payload.reasoning, { effort: 'low' })
  assert.equal(payload.tool_choice, 'auto')
  assert.equal(payload.tools[0].type, 'function')
  const noEffort = body.buildResponsesBody({ model: 'm', reasoningEffort: 'off', messages: [], tools: [], imageData: null })
  assert.equal('reasoning' in noEffort, false)
  assert.equal('tools' in noEffort, false)
  const state = tools.createResponsesToolState()
  const started = [...state.ensureTool({ outputIndex: 0, itemId: 'item_0', callId: 'call_a', name: 'desktop', fresh: true })]
  assert.equal(started.length, 1)
  assert.equal(started[0].type, 'block-start')
  assert.equal(started[0].blockType, 'tool-call')
  assert.equal(started[0].index, 2)
  assert.equal(state.toolBlocks.size, 3)
  assert.equal(new Set(state.toolBlocks.values()).size, 1)
  assert.deepEqual([...state.ensureTool({ itemId: 'item_0', finish: true })], [])
  const parallel = tools.createResponsesToolState()
  assert.equal([...parallel.ensureTool({ outputIndex: 0, fresh: true })].length, 1)
  assert.equal([...parallel.ensureTool({ outputIndex: 1, fresh: true })].length, 1)
  assert.throws(() => [...parallel.ensureTool({})], /missing tool identity/)
  assert.equal(typeof wire.openResponsesStream, 'function')
  assert.equal(typeof main.ResponsesClient.prototype.stream, 'function')
})

test('phase6 driver-host split separates process lifecycle, cancellation and RPC method groups', async () => {
  const src = readFileSync(new URL('runtime/driver-host.js', root), 'utf8')
  const modules = [
    'runtime/driver-host-process.js', 'runtime/driver-host-cancel.js', 'runtime/driver-host-rpc.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 15, 'driver-host.js should be a tiny method-group facade')
  assert.match(src, /from '\.\/driver-host-process\.js'/)
  assert.match(src, /from '\.\/driver-host-cancel\.js'/)
  assert.match(src, /from '\.\/driver-host-rpc\.js'/)
  assert.doesNotMatch(src, /node:fs/)
  const processSrc = readFileSync(new URL('runtime/driver-host-process.js', root), 'utf8')
  const wireSrc = readFileSync(new URL('runtime/driver-host-process-wire.js', root), 'utf8')
  const cancelSrc = readFileSync(new URL('runtime/driver-host-cancel.js', root), 'utf8')
  const rpcSrc = readFileSync(new URL('runtime/driver-host-rpc.js', root), 'utf8')
  assert.ok(processSrc.split(/\r?\n/).length < 160, 'process group should stay focused on lifecycle and launch')
  assert.ok(cancelSrc.split(/\r?\n/).length < 100, 'cancel group should stay focused on abort and pending RPCs')
  assert.ok(rpcSrc.split(/\r?\n/).length < 70, 'RPC group should stay focused on call/info/capabilities/bounds')
  assert.match(processSrc, /from 'node:fs'/)
  assert.match(processSrc, /from '\.\/driver-host-process-wire\.js'/)
  assert.match(processSrc, /from '\.\/driver-launch\.js'/)
  assert.match(wireSrc, /from 'node:readline'/)
  assert.match(wireSrc, /from 'node:string_decoder'/)
  assert.doesNotMatch(cancelSrc, /^import /m)
  assert.doesNotMatch(rpcSrc, /^import /m)
  const process = await import('../runtime/driver-host-process.js')
  const cancel = await import('../runtime/driver-host-cancel.js')
  const rpc = await import('../runtime/driver-host-rpc.js')
  const host = await import('../runtime/driver-host.js')
  assert.deepEqual(Object.keys(process), ['driverHostProcessMethods'])
  assert.deepEqual(Object.keys(cancel), ['driverHostCancelMethods'])
  assert.deepEqual(Object.keys(rpc), ['driverHostRpcMethods'])
  assert.deepEqual(Object.keys(host), ['driverHostMethods'])
  assert.deepEqual(Object.keys(process.driverHostProcessMethods), [
    'clearBorrowAbortTimer', 'cancelShortcutScan', 'start', 'stop',
  ])
  assert.deepEqual(Object.keys(cancel.driverHostCancelMethods), ['abortHost', 'cancelPending'])
  assert.deepEqual(Object.keys(rpc.driverHostRpcMethods), ['call', 'info', 'capabilities', 'bounds'])
  assert.deepEqual(Object.keys(host.driverHostMethods), [
    'clearBorrowAbortTimer', 'cancelShortcutScan', 'start', 'stop',
    'abortHost', 'cancelPending', 'call', 'info', 'capabilities', 'bounds',
  ])
  const methods = host.driverHostMethods
  const timer = setTimeout(() => {}, 10000)
  const timerCtx = { borrowAbortTimer: timer, clearBorrowAbortTimer: methods.clearBorrowAbortTimer }
  timerCtx.clearBorrowAbortTimer()
  assert.equal(timerCtx.borrowAbortTimer, null)
  let killed = false
  let finished = false
  const scanCtx = {
    shortcutScan: { child: { kill() { killed = true } }, finish(v) { finished = v === null } },
    cancelShortcutScan: methods.cancelShortcutScan,
  }
  scanCtx.cancelShortcutScan()
  assert.equal(scanCtx.shortcutScan, null)
  assert.equal(killed, true)
  assert.equal(finished, true)
  let aborted = ''
  let rejected = ''
  const cancelCtx = {
    pending: new Map([[1, { action: 'info', borrowCleanup: false, reject: (e) => { rejected = e.message } }]]),
    borrowed: false, borrowPending: false, inlineBorrowPending: 0, suppressBorrow: false,
    cancelShortcutScan() {},
    abortHost(msg) { aborted = msg },
    cancelPending: methods.cancelPending,
  }
  cancelCtx.cancelPending('Paused')
  assert.equal(aborted, 'Paused')
  assert.equal(rejected, 'Paused')
  assert.equal(cancelCtx.pending.size, 0)
  assert.equal(cancelCtx.suppressBorrow, true)
  await assert.rejects(methods.call.call({ cancelled: true, cancelReason: 'helper dead' }, 'info'), /helper dead/)
  await assert.rejects(methods.call.call({ cancelled: false, cancelPendingActive: true, pendingCancelReason: 'Cancelled' }, 'info'), /Cancelled/)
  await assert.rejects(methods.call.call({ cancelled: false, cancelPendingActive: false, child: null }, 'info'), /not running/)
  let infoCalls = 0
  const infoCtx = {
    cancelled: false, infoCache: null,
    async call(action) { infoCalls += 1; assert.equal(action, 'info'); return { screen: { left: 1, top: 2, width: 30, height: 40 } } },
    info: methods.info,
  }
  const first = await infoCtx.info()
  const cached = await infoCtx.info()
  assert.equal(first, cached)
  assert.equal(infoCalls, 1)
  await infoCtx.info({ fresh: true })
  assert.equal(infoCalls, 2)
  const bounds = await rpc.driverHostRpcMethods.bounds.call({ info: async () => ({ screen: { left: 1, top: 2, width: 30, height: 40 } }) })
  assert.deepEqual(bounds, { x: 1, y: 2, width: 30, height: 40 })
})

test('phase6 stream-hedge split separates abort relay, candidate runtime and hedged stream', async () => {
  const mainSrc = readFileSync(new URL('runtime/stream-hedge.js', root), 'utf8')
  const modules = [
    'runtime/stream-hedge-runtime.js', 'runtime/stream-abort-relay.js',
    'runtime/stream-hedge-candidates.js', 'runtime/stream-hedge-race.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  const runtimeSrc = readFileSync(new URL('runtime/stream-hedge-runtime.js', root), 'utf8')
  const relaySrc = readFileSync(new URL('runtime/stream-abort-relay.js', root), 'utf8')
  const candidateSrc = readFileSync(new URL('runtime/stream-hedge-candidates.js', root), 'utf8')
  const raceSrc = readFileSync(new URL('runtime/stream-hedge-race.js', root), 'utf8')
  assert.ok(mainSrc.split(/\r?\n/).length < 100, 'stream-hedge.js should stay focused on hedge orchestration')
  assert.ok(runtimeSrc.split(/\r?\n/).length < 100, 'hedge runtime should stay focused on candidate lifecycle helpers')
  assert.ok(relaySrc.split(/\r?\n/).length < 60, 'abort relay should stay focused on abortable forwarding')
  assert.ok(candidateSrc.split(/\r?\n/).length < 60, 'hedge candidates should stay focused on candidate route opening')
  assert.ok(raceSrc.split(/\r?\n/).length < 70, 'hedge race should stay focused on first-chunk racing')
  assert.match(mainSrc, /import \{ createHedgeRuntime \} from '\.\/stream-hedge-runtime\.js'/)
  assert.match(mainSrc, /import \{ hedgeCandidates, createHedgeOpener \} from '\.\/stream-hedge-candidates\.js'/)
  assert.match(mainSrc, /import \{ raceHedgeLegs \} from '\.\/stream-hedge-race\.js'/)
  assert.match(mainSrc, /export \{ abortableRelay \} from '\.\/stream-abort-relay\.js'/)
  assert.doesNotMatch(mainSrc, /const makeSignal = /)
  assert.doesNotMatch(runtimeSrc, /^import /m)
  assert.doesNotMatch(relaySrc, /^import /m)
  assert.doesNotMatch(candidateSrc, /^import /m)
  assert.doesNotMatch(raceSrc, /^import /m)
  assert.match(mainSrc, /yield\* raceHedgeLegs/)
  assert.doesNotMatch(mainSrc, /const NEVER = new Promise/)
  assert.match(raceSrc, /const NEVER = new Promise/)
  assert.doesNotMatch(raceSrc, /hedgedStream|createHedgeRuntime/)
  assert.doesNotMatch(candidateSrc, /hedgedStream|createHedgeRuntime|const NEVER/)
  assert.match(runtimeSrc, /finish\(\) \{/)
  assert.doesNotMatch(relaySrc, /hedgedStream/)
  const runtimeMod = await import('../runtime/stream-hedge-runtime.js')
  const relayMod = await import('../runtime/stream-abort-relay.js')
  const candidateMod = await import('../runtime/stream-hedge-candidates.js')
  const raceMod = await import('../runtime/stream-hedge-race.js')
  const main = await import('../runtime/stream-hedge.js')
  const facade = await import('../fast-client.js')
  assert.deepEqual(Object.keys(runtimeMod), ['createHedgeRuntime'])
  assert.deepEqual(Object.keys(relayMod), ['abortableRelay'])
  assert.deepEqual(Object.keys(candidateMod), ['createHedgeOpener', 'hedgeCandidates'])
  assert.deepEqual(Object.keys(raceMod), ['raceHedgeLegs'])
  assert.deepEqual(Object.keys(main).sort(), ['abortableRelay', 'hedgedStream'])
  assert.equal(facade.abortableRelay, relayMod.abortableRelay)
  assert.equal(facade.hedgedStream, main.hedgedStream)
  const values = []
  async function* source() { yield 'x'; yield 'y' }
  for await (const value of relayMod.abortableRelay(source(), null)) values.push(value)
  assert.deepEqual(values, ['x', 'y'])
  await assert.rejects(async () => {
    for await (const _ of relayMod.abortableRelay({}, null)) {}
  }, /not iterable/)
  const options = { messages: [], signal: undefined }
  const runtime = runtimeMod.createHedgeRuntime(options)
  let aborted = false
  let returned = false
  const client = {
    stream(o) {
      assert.equal(o.provider, 'p')
      assert.equal(o.model, 'm')
      assert.ok(o.signal)
      return (async function* () {
        try { yield 'a'; yield 'b' } finally { returned = true }
      })()
    },
  }
  const entry = runtime.open({ client, provider: 'p', model: 'm' }, 'primary')
  assert.equal(entry.name, 'p/m')
  assert.equal(entry.kind, 'primary')
  let pending = runtime.advance(entry)
  assert.equal((await pending).value, 'a')
  pending = runtime.advance(entry)
  assert.equal((await pending).value, 'b')
  pending = runtime.advance(entry)
  assert.equal((await pending).done, true)
  const originalAbort = entry.ac.abort.bind(entry.ac)
  entry.ac.abort = (...args) => { aborted = true; return originalAbort(...args) }
  runtime.close(entry)
  assert.equal(entry.closed, true)
  assert.equal(aborted, true)
  assert.equal(returned, true)
  runtime.close(entry)
  const ac = new AbortController()
  const abortedRuntime = runtimeMod.createHedgeRuntime({ signal: ac.signal })
  abortedRuntime.throwIfAborted()
  ac.abort(new Error('stopped'))
  assert.throws(() => abortedRuntime.throwIfAborted(), /stopped/)
  abortedRuntime.finish()
  assert.equal(runtime.finish(), undefined)
})

test('phase6 engine-perform-input split separates press, type and setValue handlers', async () => {
  const src = readFileSync(new URL('runtime/engine-perform-input.js', root), 'utf8')
  const modules = [
    'runtime/engine-perform-press.js', 'runtime/engine-perform-type.js', 'runtime/engine-perform-set-value.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 15, 'engine-perform-input.js should be a tiny handler facade')
  assert.match(src, /from '\.\/engine-perform-press\.js'/)
  assert.match(src, /from '\.\/engine-perform-type\.js'/)
  assert.match(src, /from '\.\/engine-perform-set-value\.js'/)
  const pressSrc = readFileSync(new URL('runtime/engine-perform-press.js', root), 'utf8')
  const typeSrc = readFileSync(new URL('runtime/engine-perform-type.js', root), 'utf8')
  const setSrc = readFileSync(new URL('runtime/engine-perform-set-value.js', root), 'utf8')
  assert.ok(pressSrc.split(/\r?\n/).length < 80, 'press handler should stay focused on keyboard press')
  assert.ok(typeSrc.split(/\r?\n/).length < 35, 'type handler should stay a small lane dispatcher')
  assert.ok(setSrc.split(/\r?\n/).length < 50, 'setValue handler should stay focused on ValuePattern')
  assert.match(pressSrc, /isSafePasswordKey/)
  assert.doesNotMatch(pressSrc, /isSensitiveControl/)
  assert.match(typeSrc, /from '\.\/engine-perform-type-browser\.js'/)
  assert.match(typeSrc, /from '\.\/engine-perform-type-focus\.js'/)
  assert.match(typeSrc, /from '\.\/engine-perform-type-os\.js'/)
  for (const leaf of ['engine-perform-type-browser.js', 'engine-perform-type-focus.js', 'engine-perform-type-os.js']) {
    assert.doesNotMatch(readFileSync(new URL(`runtime/${leaf}`, root), 'utf8'), /^import /m)
  }
  assert.match(setSrc, /isSensitiveControl/)
  assert.doesNotMatch(setSrc, /isSafePasswordKey/)
  const press = await import('../runtime/engine-perform-press.js')
  const type = await import('../runtime/engine-perform-type.js')
  const setValue = await import('../runtime/engine-perform-set-value.js')
  const input = await import('../runtime/engine-perform-input.js')
  assert.deepEqual(Object.keys(press), ['enginePressHandlers'])
  assert.deepEqual(Object.keys(type), ['engineTypeHandlers'])
  assert.deepEqual(Object.keys(setValue), ['engineSetValueHandlers'])
  assert.deepEqual(Object.keys(input), ['engineInputHandlers'])
  assert.deepEqual(Object.keys(press.enginePressHandlers), ['press'])
  assert.deepEqual(Object.keys(type.engineTypeHandlers), ['type'])
  assert.deepEqual(Object.keys(setValue.engineSetValueHandlers), ['setValue'])
  assert.deepEqual(Object.keys(input.engineInputHandlers), ['press', 'type', 'setValue'])
  assert.equal(input.engineInputHandlers.press, press.enginePressHandlers.press)
  assert.equal(input.engineInputHandlers.type, type.engineTypeHandlers.type)
  assert.equal(input.engineInputHandlers.setValue, setValue.engineSetValueHandlers.setValue)
  const browserCtx = {
    browser: { enabled: true, supportsShortcut: () => true, pressShortcut: async () => true },
    browserAttached: async () => true,
  }
  const pressed = await press.enginePressHandlers.press.call(browserCtx, { text: 'Ctrl+L' }, () => {}, {}, 'w1', {})
  assert.equal(pressed, 'Pressed Ctrl+L (browser page)')
  await assert.rejects(() => type.engineTypeHandlers.type.call(
    { browser: null, _lastTypeBrowser: false },
    { browser_text: 'search', text: 'q' }, () => {}, {}, 'w1', {},
  ), /Browser CDP lane is disabled/)
  const item = { iid: 'i1', name: 'Name', role: 'edit', settable: true, target: { window: 'w2' } }
  const notes = []
  const calls = []
  const guard = {
    resolveId: (id) => (id === 7 ? item : null),
    ownInput: async () => {},
    noteLastInput: (note) => notes.push(note),
  }
  const driver = {
    setValue: async (iid, value, opts) => { calls.push({ iid, value, opts }); return true },
  }
  const setCtx = { mode: 'borrow', guard }
  await assert.rejects(() => setValue.engineSetValueHandlers.setValue.call(setCtx, {}, () => {}, {}, 'w1', driver), /needs a numbered control id/)
  const sensitive = { ...item, sensitive: true }
  await assert.rejects(() => setValue.engineSetValueHandlers.setValue.call(setCtx, { item: sensitive, text: 'x' }, () => {}, {}, 'w1', driver), /Refusing to set the password or sensitive field/)
  const result = await setValue.engineSetValueHandlers.setValue.call(setCtx, { id: 7, text: 'hello' }, () => {}, {}, 'w1', driver)
  assert.match(result, /\(background ValuePattern\)/)
  assert.deepEqual(calls, [{ iid: 'i1', value: 'hello', opts: { borrow: true, targetHwnd: 'w2' } }])
  assert.equal(notes[0].kind, 'setValue')
  assert.equal(notes[0].name, 'Name')
})

test('phase6 live-hints split separates browser, controls, settle, takeover and shortcut helpers', async () => {
  const src = readFileSync(new URL('runtime/live-hints.js', root), 'utf8')
  const modules = {
    'runtime/live-hints-browser.js': 'liveHintBrowserMethods',
    'runtime/live-hints-controls.js': 'liveHintControlMethods',
    'runtime/live-hints-settle.js': 'liveHintSettleMethods',
    'runtime/live-hints-takeover.js': 'liveHintTakeoverMethods',
    'runtime/live-hints-shortcuts.js': 'liveHintShortcutMethods',
  }
  const limits = { 'runtime/live-hints-browser.js': 60, 'runtime/live-hints-controls.js': 60, 'runtime/live-hints-settle.js': 75, 'runtime/live-hints-takeover.js': 30, 'runtime/live-hints-shortcuts.js': 95 }
  for (const rel of Object.keys(modules)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
    const text = readFileSync(new URL(rel, root), 'utf8')
    assert.ok(text.split(/\r?\n/).length < limits[rel], `${rel} should stay focused`)
  }
  assert.ok(src.split(/\r?\n/).length < 20, 'live-hints.js should be a small facade')
  assert.match(src, /from '\.\/live-hints-browser\.js'/)
  assert.match(src, /from '\.\/live-hints-controls\.js'/)
  assert.match(src, /from '\.\/live-hints-settle\.js'/)
  assert.match(src, /from '\.\/live-hints-takeover\.js'/)
  assert.match(src, /from '\.\/live-hints-shortcuts\.js'/)
  const settleSrc = readFileSync(new URL('runtime/live-hints-settle.js', root), 'utf8')
  assert.match(settleSrc, /from 'node:timers\/promises'/)
  for (const rel of Object.keys(modules)) {
    if (rel !== 'runtime/live-hints-settle.js') assert.doesNotMatch(readFileSync(new URL(rel, root), 'utf8'), /^import /m)
  }
  const browser = await import('../runtime/live-hints-browser.js')
  const controls = await import('../runtime/live-hints-controls.js')
  const settle = await import('../runtime/live-hints-settle.js')
  const takeover = await import('../runtime/live-hints-takeover.js')
  const shortcuts = await import('../runtime/live-hints-shortcuts.js')
  const input = await import('../runtime/live-hints.js')
  assert.deepEqual(Object.keys(browser.liveHintBrowserMethods), ['formatBrowserHint', 'browserHint'])
  assert.deepEqual(Object.keys(controls.liveHintControlMethods), ['controlsHint'])
  assert.deepEqual(Object.keys(settle.liveHintSettleMethods), ['waitScreenSettled'])
  assert.deepEqual(Object.keys(takeover.liveHintTakeoverMethods), ['takeBaseline', 'tookOver'])
  assert.deepEqual(Object.keys(shortcuts.liveHintShortcutMethods), ['shortcutCardFor', 'domShortcutCandidates', 'scheduleShortcutScan'])
  assert.deepEqual(Object.keys(input.liveHintMethods), [
    'formatBrowserHint', 'browserHint', 'controlsHint', 'waitScreenSettled', 'takeBaseline', 'tookOver',
    'shortcutCardFor', 'domShortcutCandidates', 'scheduleShortcutScan',
  ])
  const hint = browser.liveHintBrowserMethods.formatBrowserHint.call({}, {
    title: 'Example', url: 'https://example.test', text: 'hello  world',
    elements: [
      { ref: 'e1', name: 'Search', role: 'textbox', focused: true },
      { ref: 'e1', name: 'Duplicate', role: 'button' },
      { ref: 'e2', name: 'Password', role: 'password' },
    ],
  })
  assert.match(hint, /Browser DOM \(CDP, DOM-first/)
  assert.match(hint, /e1:textbox "Search"\[输入框\]·已聚焦/)
  assert.match(hint, /e2:password "Password"\[密码框·禁止自动输入\]/)
  assert.doesNotMatch(hint, /Duplicate/)
  assert.equal(browser.liveHintBrowserMethods.formatBrowserHint.call({}, null), '')
  assert.equal(await browser.liveHintBrowserMethods.browserHint.call({ browser: { enabled: false } }), '')
  assert.equal(await controls.liveHintControlMethods.controlsHint.call({ uiaHints: false }), '')
  const controlsCtx = {
    uiaHints: true,
    driver: {},
    formatControls: (items, limit, maxChars) => `controls:${items.length}:${limit}:${maxChars}`,
    withOcrHint: (text, count) => `${text}:ocr${count}`,
    engine: { guard: { bounds: { x: 0, y: 0, width: 1000, height: 1000 }, refreshItems: async () => ({ items: [{ name: 'OK' }] }) } },
  }
  assert.equal(await controls.liveHintControlMethods.controlsHint.call(controlsCtx, 5, 300), 'controls:1:5:300:ocr1')
  const settleCtx = { _settleSampleReuse: true }
  await settle.liveHintSettleMethods.waitScreenSettled.call(settleCtx, { skip: true })
  assert.equal(settleCtx._settleSampleReuse, false)
  const baselineCtx = {
    driver: { activity: async () => ({ idle: 500 }) },
    baseline: null,
    busy: false,
  }
  await takeover.liveHintTakeoverMethods.takeBaseline.call(baselineCtx)
  assert.equal(baselineCtx.baseline.idle, 500)
  const idleNow = performance.now()
  baselineCtx.baseline = { at: idleNow - 100, idle: 100 }
  assert.equal(await takeover.liveHintTakeoverMethods.tookOver.call(baselineCtx), false)
  baselineCtx.baseline = { at: idleNow - 2000, idle: 0 }
  baselineCtx.driver = { activity: async () => ({ idle: 0 }) }
  assert.equal(await takeover.liveHintTakeoverMethods.tookOver.call(baselineCtx), true)
  const cardCtx = {
    shortcutCache: { get: () => ({ text: 'Ctrl+S 保存' }) },
    browser: { enabled: false },
  }
  assert.equal(shortcuts.liveHintShortcutMethods.shortcutCardFor.call(cardCtx, 'app'), 'Ctrl+S 保存')
  assert.deepEqual(shortcuts.liveHintShortcutMethods.domShortcutCandidates.call(cardCtx, { hwnd: '1' }), [])
  const notRun = { shortcutCache: { beginDynamicScan: () => { throw Error('should not scan') } } }
  assert.doesNotThrow(() => shortcuts.liveHintShortcutMethods.scheduleShortcutScan.call(notRun, { hwnd: '1' }))
})

test('phase6 live-call split separates observation snapshot, guarded call and stale recovery', async () => {
  const src = readFileSync(new URL('runtime/live-call.js', root), 'utf8')
  const modules = [
    'runtime/live-call-snapshot.js', 'runtime/live-call-start.js',
    'runtime/live-call-start-monitor.js', 'runtime/live-call-start-batch.js', 'runtime/live-call-start-refresh.js',
    'runtime/live-task-window.js', 'runtime/live-call-recover.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(src.split(/\r?\n/).length < 15, 'live-call.js should be a small facade')
  assert.match(src, /from '\.\/live-call-snapshot\.js'/)
  assert.match(src, /from '\.\/live-call-start\.js'/)
  assert.match(src, /from '\.\/live-call-recover\.js'/)
  const snapshotSrc = readFileSync(new URL('runtime/live-call-snapshot.js', root), 'utf8')
  const startSrc = readFileSync(new URL('runtime/live-call-start.js', root), 'utf8')
  const monitorSrc = readFileSync(new URL('runtime/live-call-start-monitor.js', root), 'utf8')
  const batchSrc = readFileSync(new URL('runtime/live-call-start-batch.js', root), 'utf8')
  const refreshSrc = readFileSync(new URL('runtime/live-call-start-refresh.js', root), 'utf8')
  const recoverSrc = readFileSync(new URL('runtime/live-call-recover.js', root), 'utf8')
  assert.ok(snapshotSrc.split(/\r?\n/).length < 65, 'snapshot module should stay focused on redacted snapshots')
  assert.ok(startSrc.split(/\r?\n/).length < 55, 'start module should stay a thin guarded call facade')
  assert.ok(monitorSrc.split(/\r?\n/).length < 45, 'monitor resolver should stay focused on arg/monitor parsing')
  assert.ok(batchSrc.split(/\r?\n/).length < 85, 'guarded batch should stay focused on call execution')
  assert.ok(refreshSrc.split(/\r?\n/).length < 50, 'snapshot refresh should stay focused on post-call snapshot policy')
  assert.ok(recoverSrc.split(/\r?\n/).length < 40, 'recover module should stay focused on stale recovery')
  assert.match(snapshotSrc, /isSensitiveControl, safeControlName/)
  assert.match(startSrc, /from '\.\/live-call-start-monitor\.js'/)
  assert.match(startSrc, /from '\.\/live-call-start-batch\.js'/)
  assert.match(startSrc, /runGuardedCall/)
  assert.doesNotMatch(startSrc, /parseArgs|normalizeMonitorArg|annotatedSnap/)
  assert.match(monitorSrc, /parseArgs/)
  assert.match(monitorSrc, /normalizeMonitorArg/)
  assert.match(batchSrc, /from '\.\/live-call-start-refresh\.js'/)
  assert.match(refreshSrc, /annotatedSnap/)
  assert.match(refreshSrc, /invalidateSnapForFailure/)
  assert.doesNotMatch(refreshSrc, /^import /m)
  assert.doesNotMatch(recoverSrc, /^import /m)
  const snapshot = await import('../runtime/live-call-snapshot.js')
  const start = await import('../runtime/live-call-start.js')
  const recover = await import('../runtime/live-call-recover.js')
  const input = await import('../runtime/live-call.js')
  assert.deepEqual(Object.keys(snapshot.liveCallSnapshotMethods), ['observationSnapshot'])
  assert.deepEqual(Object.keys(start.liveCallStartMethods), ['startCall'])
  assert.deepEqual(Object.keys(recover.liveCallRecoverMethods), ['recoverCall'])
  assert.deepEqual(Object.keys(input.liveCallMethods), ['observationSnapshot', 'startCall', 'recoverCall'])
  assert.equal(input.liveCallMethods.observationSnapshot, snapshot.liveCallSnapshotMethods.observationSnapshot)
  assert.equal(input.liveCallMethods.startCall, start.liveCallStartMethods.startCall)
  assert.equal(input.liveCallMethods.recoverCall, recover.liveCallRecoverMethods.recoverCall)
  assert.equal(snapshot.liveCallSnapshotMethods.observationSnapshot.call({ engine: {} }), null)
  const snap = snapshot.liveCallSnapshotMethods.observationSnapshot.call({
    engine: {
      guard: {
        observation: {
          id: 'obs-1', window: 'w1', title: 'Doc',
          items: [
            { id: 1, token: 't1', name: 'OK', role: 'button', automationId: 'ok', x: 1, y: 2, w: 3, h: 4 },
            { id: 2, token: 't2', name: 'SecretPass', role: 'edit', automationId: 'sec', sensitive: true, isPassword: true, x: 5, y: 6, w: 7, h: 8 },
          ],
        },
        focusBefore: { field: { name: 'SecretPass', role: 'edit', automationId: 'sec', isPassword: true } },
      },
    },
  })
  assert.equal(snap.id, 'obs-1')
  assert.equal(snap.items[0].automationId, 'ok')
  assert.equal(snap.items[1].sensitive, true)
  assert.equal(snap.items[1].automationId, undefined)
  assert.notEqual(snap.items[1].name, 'SecretPass')
  assert.notEqual(snap.focus.field.name, 'SecretPass')
  assert.equal(snap.focus.field.isPassword, true)
  const ac = new AbortController()
  const seen = {}
  const startCtx = {
    busy: false, baseline: null, turnObsId: 'obs-1', currentObsId: 'obs-1', monitor: 'auto', stepVerify: false,
    knownMonitorCount: 1, lastSnap: { key: 'frame-1', monitorCount: 1 },
    observationSnapshot: () => ({ id: 'obs-1' }),
    engine: {
      guard: { observation: { id: 'obs-1' } },
      exclusive: async (fn) => fn(),
      runSteps: async (steps, opts) => { seen.steps = steps; seen.opts = opts; return { result: 'done', mutated: true } },
    },
    driver: {},
    waitScreenSettled: async (opts) => { seen.settle = opts },
    annotatedSnap: async () => ({ ref: 'att-2', controls: 'ctrls', obsId: 'obs-2', fg: null, monitor: { index: 1 } }),
    browserHint: async () => 'dom hint',
    shortcutCardFor: () => 'shortcut card',
    saveFrame: async () => 'zoom-ref',
    takeBaseline: async () => {},
    scheduleShortcutScan: () => {},
    diag: () => {},
  }
  const steps = [{ action: 'click', x: 10, y: 20 }]
  const call = start.liveCallStartMethods.startCall.call(startCtx, { args: '{}', id: 'b1' }, steps, ac.signal)
  assert.equal(call.done, false)
  assert.ok(call.promise instanceof Promise)
  const out = await call.promise
  assert.equal(out.res.result, 'done')
  assert.equal(out.frameKey, 'frame-1')
  assert.equal(out.ref, 'att-2')
  assert.equal(out.controls, 'ctrls')
  assert.equal(out.browser, 'dom hint')
  assert.equal(out.appCard, 'shortcut card')
  assert.equal(out.readOnly, undefined)
  assert.equal(call.done, true)
  assert.equal(startCtx.busy, false)
  assert.equal(startCtx.currentObsId, 'obs-2')
  assert.equal(seen.steps, steps)
  assert.equal(seen.opts.requireObservation, true)
  assert.equal(seen.opts.observationId, 'obs-1')
  assert.equal(seen.settle.skip, false)
  assert.equal(seen.settle.deferFinal, true)
  const recoverCtx = {
    currentObsId: null, lastSnap: { key: 'frame-2' }, engine: {},
    waitScreenSettled: async () => {},
    annotatedSnap: async () => ({ ref: 'att-9', obsId: 'obs-9', fg: null, controls: 'fresh controls' }),
    shortcutCardFor: () => 'fresh card',
    browserHint: async () => 'fresh browser',
    invalidateSnapForFailure: () => { throw Error('should not invalidate on success') },
  }
  let checks = 0
  const stale = await recover.liveCallRecoverMethods.recoverCall.call(recoverCtx, 'StaleObservation: old id', {
    signal: ac.signal, check: () => { checks++ },
  })
  assert.equal(recoverCtx.currentObsId, 'obs-9')
  assert.equal(stale.frameKey, 'frame-2')
  assert.equal(stale.ref, 'att-9')
  assert.equal(stale.appCard, 'fresh card')
  assert.equal(stale.browser, 'fresh browser')
  assert.equal(stale.res.stale, true, 'a stale recovery marks the round result stale for diagnostics')
  assert.match(stale.res.notes.join('\n'), /fresh screenshot and Observation ID obs-9/)
  assert.equal(checks, 2)
  const unexecuted = await recover.liveCallRecoverMethods.recoverCall.call(
    recoverCtx,
    'StaleObservation: the foreground window could not be verified. Nothing was executed; task windows are unchanged. Look at the fresh screenshot and retry.',
    { signal: ac.signal, check: () => { checks++ } },
  )
  assert.equal(unexecuted.res.stale, true)
  assert.match(unexecuted.res.notes.join('\n'), /before any action ran; the desktop is unchanged/)
  assert.doesNotMatch(unexecuted.res.notes.join('\n'), /earlier steps in the same call may already have executed/)
  assert.equal(checks, 4)
  const nonStale = await recover.liveCallRecoverMethods.recoverCall.call({}, 'Unsupported action', {})
  assert.equal(nonStale.res.stale, undefined)
  assert.match(nonStale.res.notes.join('\n'), /Nothing was executed for this call/)
  assert.equal(nonStale.res.result, 'Unsupported action')
})

test('phase6 cdp-input split separates shortcut, scroll and page query methods', async () => {
  const src = readFileSync(new URL('runtime/cdp-input.js', root), 'utf8')
  const modules = {
    'runtime/cdp-input-shortcut.js': ['cdpShortcutMethods', 120],
    'runtime/cdp-input-scroll.js': ['cdpScrollMethods', 120],
    'runtime/cdp-input-page.js': ['cdpPageMethods', 40],
  }
  for (const rel of Object.keys(modules)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
    const lines = readFileSync(new URL(rel, root), 'utf8').split(/\r?\n/).length
    assert.ok(lines < modules[rel][1], `${rel} should stay focused`)
  }
  assert.ok(src.split(/\r?\n/).length < 15, 'cdp-input.js should be a small facade')
  assert.match(src, /from '\.\/cdp-input-shortcut\.js'/)
  assert.match(src, /from '\.\/cdp-input-scroll\.js'/)
  assert.match(src, /from '\.\/cdp-input-page\.js'/)
  const shortcutSrc = readFileSync(new URL('runtime/cdp-input-shortcut.js', root), 'utf8')
  const scrollSrc = readFileSync(new URL('runtime/cdp-input-scroll.js', root), 'utf8')
  const pageSrc = readFileSync(new URL('runtime/cdp-input-page.js', root), 'utf8')
  for (const token of ['node:crypto', '../commands.js', '../policy.js', './cdp-keys.js', './cdp-dom-scripts.js']) assert.ok(shortcutSrc.includes(token), `shortcut module should import ${token}`)
  assert.match(scrollSrc, /BROWSER_SCROLL_LIMIT/)
  assert.match(pageSrc, /normText/)
  const shortcut = await import('../runtime/cdp-input-shortcut.js')
  const scroll = await import('../runtime/cdp-input-scroll.js')
  const page = await import('../runtime/cdp-input-page.js')
  const input = await import('../runtime/cdp-input.js')
  assert.deepEqual(Object.keys(shortcut.cdpShortcutMethods), ['supportsShortcut', 'pressShortcut'])
  assert.deepEqual(Object.keys(scroll.cdpScrollMethods), ['_scrollOffset', 'scrollBy'])
  assert.deepEqual(Object.keys(page.cdpPageMethods), ['pageText', 'pageInfo', 'hasText'])
  assert.deepEqual(Object.keys(input.cdpInputMethods), [
    'supportsShortcut', 'pressShortcut', '_scrollOffset', 'scrollBy', 'pageText', 'pageInfo', 'hasText',
  ])
  assert.equal(input.cdpInputMethods.supportsShortcut, shortcut.cdpShortcutMethods.supportsShortcut)
  assert.equal(input.cdpInputMethods.pressShortcut, shortcut.cdpShortcutMethods.pressShortcut)
  assert.equal(input.cdpInputMethods._scrollOffset, scroll.cdpScrollMethods._scrollOffset)
  assert.equal(input.cdpInputMethods.scrollBy, scroll.cdpScrollMethods.scrollBy)
  assert.equal(input.cdpInputMethods.pageText, page.cdpPageMethods.pageText)
  assert.equal(input.cdpInputMethods.pageInfo, page.cdpPageMethods.pageInfo)
  assert.equal(input.cdpInputMethods.hasText, page.cdpPageMethods.hasText)
  assert.equal(shortcut.cdpShortcutMethods.supportsShortcut.call({}, 'Ctrl+A'), true)
  assert.equal(shortcut.cdpShortcutMethods.supportsShortcut.call({}, 'Ctrl+L'), false)
  assert.equal(await shortcut.cdpShortcutMethods.pressShortcut.call({}, 'Ctrl+L'), false)
  assert.equal(await shortcut.cdpShortcutMethods.pressShortcut.call({}, 'no-such-key'), false)
  const scrollCtx = {
    scrollUnverified: false,
    _viewport: async () => ({ width: 100, height: 100 }),
    _scrollOffset: async () => null,
    cdp: async () => { throw Error('scrollBy must not dispatch without a baseline offset') },
  }
  assert.equal(await scroll.cdpScrollMethods.scrollBy.call(scrollCtx, 120), null)
  assert.equal(scrollCtx.scrollUnverified, false)
  const pageCtx = {
    rawEvaluate: async (expr) => (String(expr).includes('innerText') ? 'abcdefghij' : { title: 'T', url: 'https://x', w: 10, h: 20 }),
  }
  assert.equal(await page.cdpPageMethods.pageText.call(pageCtx, 4), 'abcd')
  assert.deepEqual(await page.cdpPageMethods.pageInfo.call(pageCtx), { title: 'T', url: 'https://x', w: 10, h: 20 })
  assert.equal(await page.cdpPageMethods.hasText.call({ pageText: async () => 'Hello World' }, 'world'), true)
  assert.equal(await page.cdpPageMethods.hasText.call({ pageText: async () => 'Hello World' }, 'missing', { state: 'disappear' }), true)
  assert.equal(await page.cdpPageMethods.hasText.call({ pageText: async () => 'Hello World' }, ''), false)
})

test('phase6 cdp-actions split separates refs, click geometry, typing and focus probe', async () => {
  const src = readFileSync(new URL('runtime/cdp-actions.js', root), 'utf8')
  const modules = {
    'runtime/cdp-actions-refs.js': ['cdpRefMethods', 60],
    'runtime/cdp-actions-click.js': ['cdpClickMethods', 90],
    'runtime/cdp-actions-type.js': ['cdpActionTypeMethods', 105],
    'runtime/cdp-actions-focus.js': ['cdpFocusMethods', 45],
  }
  for (const rel of Object.keys(modules)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
    const lines = readFileSync(new URL(rel, root), 'utf8').split(/\r?\n/).length
    assert.ok(lines < modules[rel][1], `${rel} should stay focused`)
  }
  assert.ok(src.split(/\r?\n/).length < 20, 'cdp-actions.js should be a small facade')
  assert.match(src, /from '\.\/cdp-actions-refs\.js'/)
  assert.match(src, /from '\.\/cdp-actions-click\.js'/)
  assert.match(src, /from '\.\/cdp-actions-type\.js'/)
  assert.match(src, /from '\.\/cdp-actions-focus\.js'/)
  const refsSrc = readFileSync(new URL('runtime/cdp-actions-refs.js', root), 'utf8')
  const clickSrc = readFileSync(new URL('runtime/cdp-actions-click.js', root), 'utf8')
  const typeSrc = readFileSync(new URL('runtime/cdp-actions-type.js', root), 'utf8')
  const focusSrc = readFileSync(new URL('runtime/cdp-actions-focus.js', root), 'utf8')
  assert.match(refsSrc, /REF_RE, normText/)
  assert.match(clickSrc, /REF_RE/)
  for (const token of ['DOM_SENSITIVE_HELPER', 'DOM_EDIT_HELPER', 'refInputExpression', 'sensitiveFieldError']) assert.ok(typeSrc.includes(token), `type module should import ${token}`)
  assert.match(focusSrc, /DOM_SENSITIVE_HELPER/)
  assert.doesNotMatch(focusSrc, /DOM_EDIT_HELPER|refInputExpression/)
  const refs = await import('../runtime/cdp-actions-refs.js')
  const click = await import('../runtime/cdp-actions-click.js')
  const type = await import('../runtime/cdp-actions-type.js')
  const focus = await import('../runtime/cdp-actions-focus.js')
  const actions = await import('../runtime/cdp-actions.js')
  assert.deepEqual(Object.keys(refs.cdpRefMethods), ['resolveRef', 'findRefByText'])
  assert.deepEqual(Object.keys(click.cdpClickMethods), ['_refRect', '_viewport', 'clickRef', 'clickByText'])
  assert.deepEqual(Object.keys(type.cdpActionTypeMethods), ['typeRef', 'typeActive'])
  assert.deepEqual(Object.keys(focus.cdpFocusMethods), ['activeFocus'])
  assert.deepEqual(Object.keys(actions.cdpActionMethods), [
    'resolveRef', 'findRefByText', '_refRect', '_viewport', 'clickRef', 'clickByText', 'typeRef', 'typeActive', 'activeFocus',
  ])
  assert.equal(actions.cdpActionMethods.resolveRef, refs.cdpRefMethods.resolveRef)
  assert.equal(actions.cdpActionMethods.clickRef, click.cdpClickMethods.clickRef)
  assert.equal(actions.cdpActionMethods.typeActive, type.cdpActionTypeMethods.typeActive)
  assert.equal(actions.cdpActionMethods.activeFocus, focus.cdpFocusMethods.activeFocus)
  assert.throws(() => refs.cdpRefMethods.resolveRef.call({}, ''), /StaleObservation: invalid browser ref/)
  assert.throws(() => refs.cdpRefMethods.resolveRef.call({ current: () => ({ refs: new Map() }) }, 'b1_1'), /not in the latest Browser DOM list/)
  const lookup = refs.cdpRefMethods.findRefByText.call({
    current: () => ({
      page: {
        elements: [
          { ref: 'b1_1', role: 'button', name: 'Search', tag: 'button' },
          { ref: 'b1_2', role: 'textbox', name: 'Search', tag: 'input', type: 'text' },
        ],
      },
    }),
  }, 'Search', { editableOnly: true })
  assert.equal(lookup.ref, 'b1_2')
  assert.equal(await click.cdpClickMethods.clickByText.call({ findRefByText: () => null }, 'missing'), null)
  assert.deepEqual(await click.cdpClickMethods._viewport.call({
    rawEvaluate: async () => ({ width: 0, height: 0, dpr: 0 }),
  }), { width: 1280, height: 720, dpr: 1 })
  await assert.rejects(() => type.cdpActionTypeMethods.typeRef.call({}, 'bad ref', 'x'), /StaleObservation: invalid browser ref/)
  assert.equal(await type.cdpActionTypeMethods.typeActive.call({ rawEvaluate: async () => ({ ok: true }) }, 'hi'), true)
  await assert.rejects(() => type.cdpActionTypeMethods.typeActive.call({ rawEvaluate: async () => ({ sensitive: true }) }, 'x'), /password field is protected/)
  await assert.rejects(() => type.cdpActionTypeMethods.typeActive.call({
    rawEvaluate: async () => { throw Error('disconnected') },
  }, 'x'), (e) => e.ambiguousInput === true)
  const probe = { tag: 'input', editable: true, sensitive: false, label: 'Name' }
  assert.deepEqual(await focus.cdpFocusMethods.activeFocus.call({ rawEvaluate: async () => probe }), probe)
  assert.equal(await focus.cdpFocusMethods.activeFocus.call({ rawEvaluate: async () => { throw Error('closed') } }), null)
})

test('phase6 driver-apps split separates catalog, paths, launch routing and foreground verification', async () => {
  const src = readFileSync(new URL('runtime/driver-apps.js', root), 'utf8')
  const modules = {
    'runtime/driver-apps-catalog.js': ['winApps', 'SHELL_FOLDERS', 30],
    'runtime/driver-apps-paths.js': ['folderPath', 'doubaoPath', 50],
    'runtime/driver-apps-open.js': ['driverOpenMethods', 120],
    'runtime/driver-apps-verify.js': ['driverVerifyMethods', 65],
  }
  for (const rel of Object.keys(modules)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
    const lines = readFileSync(new URL(rel, root), 'utf8').split(/\r?\n/).length
    assert.ok(lines < modules[rel][modules[rel].length - 1], `${rel} should stay focused`)
  }
  assert.ok(src.split(/\r?\n/).length < 20, 'driver-apps.js should be a small facade')
  assert.match(src, /from '\.\/driver-apps-verify\.js'/)
  assert.match(src, /from '\.\/driver-apps-open\.js'/)
  assert.doesNotMatch(src, /function folderPath|function spawnDetached|async openVerified|async openProgram/)
  const catalog = await import('../runtime/driver-apps-catalog.js')
  const paths = await import('../runtime/driver-apps-paths.js')
  const open = await import('../runtime/driver-apps-open.js')
  const verify = await import('../runtime/driver-apps-verify.js')
  const apps = await import('../runtime/driver-apps.js')
  assert.equal(typeof catalog.winApps.edge.start, 'string')
  assert.equal(catalog.winApps.doubao.user, 'Programs/Doubao/Doubao.exe')
  assert.equal(catalog.SHELL_FOLDERS.documents, 'shell:Personal')
  assert.equal(paths.folderPath(''), '')
  assert.equal(paths.folderPath('no-such-folder'), '')
  const doubao = paths.doubaoPath()
  assert.ok(doubao === null || (typeof doubao === 'string' && /doubao/i.test(doubao)))
  assert.deepEqual(Object.keys(open.driverOpenMethods), ['openProgram'])
  assert.deepEqual(Object.keys(verify.driverVerifyMethods), ['openVerified'])
  assert.deepEqual(Object.keys(apps.driverAppMethods), ['openVerified', 'openProgram'])
  assert.equal(apps.driverAppMethods.openVerified, verify.driverVerifyMethods.openVerified)
  assert.equal(apps.driverAppMethods.openProgram, open.driverOpenMethods.openProgram)
  await assert.rejects(() => open.driverOpenMethods.openProgram.call({
    spawnImpl: () => { throw Error('spawn should not run') },
  }, 'definitely-not-a-program'), /Unsupported app/)
  await assert.rejects(() => open.driverOpenMethods.openProgram.call({
    spawnImpl: () => { throw Error('spawn should not run') },
  }, 'https://example.test/?q="quoted"'), /Refusing to open a URL/)
  await assert.rejects(() => verify.driverVerifyMethods.openVerified.call({
    call: async (method, args) => (args.includeForeground ? { handles: [], foreground: { secureDesktop: true } } : { handles: [] }),
    openProgram: async () => {},
  }, 'calculator', null), /protected desktop/)
})

test('phase6 tool-live orchestration split separates pre-lock preparation, desktop stack and borrow cleanup', async () => {
  const src = readFileSync(new URL('runtime/tool-live.js', root), 'utf8')
  const modules = {
    'runtime/tool-live-prepare.js': 100,
    'runtime/tool-live-stack.js': 85,
    'runtime/tool-live-borrow.js': 30,
  }
  for (const rel of Object.keys(modules)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
    const lines = readFileSync(new URL(rel, root), 'utf8').split(/\r?\n/).length
    assert.ok(lines < modules[rel], `${rel} should stay focused`)
  }
  assert.ok(src.split(/\r?\n/).length < 140, 'tool-live.js should stay a compact orchestrator')
  for (const mod of ['tool-live-prepare', 'tool-live-stack', 'tool-live-borrow']) {
    assert.match(src, new RegExp(`from '\\./${mod}\\.js'`))
  }
  assert.doesNotMatch(src, /new Guard\(|new BrowserCDP\(|new Engine\(|new LiveRunner\(|mayRestoreDesktop\(/)
  const prepare = await import('../runtime/tool-live-prepare.js')
  const stackMod = await import('../runtime/tool-live-stack.js')
  const borrow = await import('../runtime/tool-live-borrow.js')
  await assert.rejects(() => prepare.prepareLiveCall({ ctx: {}, exec: {}, args: {} }), /goal is required/)
  const aborted = new AbortController()
  aborted.abort(Error('stop'))
  assert.deepEqual(await prepare.prepareLiveCall({
    ctx: { get: () => { throw Error('must not resolve when already cancelled') } },
    exec: { signal: aborted.signal },
    args: { goal: 'open notepad' },
  }), { cancelled: true })
  const dir = mkdtempSync(join(tmpdir(), 'opensky-tool-live-stack-'))
  try {
    const stack = stackMod.createLiveStack({
      host: {
        makeApprover: () => () => true,
        getShortcutRegistry: () => ({}),
        getLaunchIndex: () => ({}),
        getShortcutCache: () => null,
      },
      config: {
        dataDir: dir, review: 'never', settle: 0, security: {}, mode: 'safe',
        browser: { enabled: false, cdpUrl: '', maxElements: 10 },
      },
      exec: {}, signal: new AbortController().signal, drv: {}, bounds: { x: 0, y: 0, width: 100, height: 100 },
      llm: { stream: async () => {} }, attachments: {}, liveProvider: 'p', liveModel: 'm', effort: 0,
      liveCfg: { live: { observationTtlMs: 15000 } }, fastStream: null, client: null, transport: 'dsh', routeSource: 'session',
    })
    assert.deepEqual(Object.keys(stack), ['browserLane', 'engine', 'runner'])
    assert.equal(typeof stack.browserLane.close, 'function')
    assert.equal(typeof stack.engine.runSteps, 'function')
    assert.equal(typeof stack.runner.run, 'function')
    assert.equal(stack.engine.guard.obsTtl, 15000, 'live.observationTtlMs configures the live guard observation TTL')
    stack.browserLane.close()
    const actStackMod = await import('../runtime/tool-act-stack.js')
    const actStack = actStackMod.createActStack({
      host: {
        makeApprover: () => () => true,
        getShortcutRegistry: () => ({}),
        getLaunchIndex: () => ({}),
        getShortcutCache: () => null,
      },
      config: {
        dataDir: dir, review: 'never', settle: 0, security: {}, mode: 'safe',
        live: { observationTtlMs: 12000 },
        browser: { enabled: false, cdpUrl: '', maxElements: 10 },
      },
      exec: {}, signal: new AbortController().signal, drv: {}, bounds: { x: 0, y: 0, width: 100, height: 100 }, attachments: {},
    })
    assert.equal(actStack.guard.obsTtl, 12000, 'live.observationTtlMs configures the act guard observation TTL')
    actStack.browserLane.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
  const calls = []
  const drv = {
    cancelled: false,
    borrowRelease: async () => { calls.push('release') },
    borrowReset: async () => { calls.push('reset') },
  }
  await borrow.cleanupLiveBorrow({
    config: { mode: 'borrow' }, out: { reason: 'done' }, helperStop: null,
    signal: new AbortController().signal, drv,
  })
  await borrow.cleanupLiveBorrow({
    config: { mode: 'borrow' }, out: { reason: 'done' }, helperStop: { takeover: true },
    signal: new AbortController().signal, drv,
  })
  await borrow.cleanupLiveBorrow({
    config: { mode: 'safe' }, out: { reason: 'done' }, helperStop: null,
    signal: new AbortController().signal, drv,
  })
  assert.deepEqual(calls, ['release', 'reset'])
})

test('phase6 fast-client-openai split separates request body, tool indexing, HTTP wire and client stream', async () => {
  const mainSrc = readFileSync(new URL('runtime/fast-client-openai.js', root), 'utf8')
  const modules = [
    'runtime/fast-client-openai-body.js', 'runtime/fast-client-openai-tools.js',
    'runtime/fast-client-openai-wire.js', 'runtime/fast-client-openai-events.js',
    'runtime/fast-client-openai-stream.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(mainSrc.split(/\r?\n/).length < 170, 'FastOpenAIClient module should stay focused on the event loop')
  assert.match(mainSrc, /from '\.\/fast-client-openai-body\.js'/)
  assert.match(mainSrc, /from '\.\/fast-client-openai-events\.js'/)
  assert.match(mainSrc, /from '\.\/fast-client-openai-stream\.js'/)
  assert.doesNotMatch(mainSrc, /node:http|toOpenAIMessages|validToolIndex|createOpenAIToolState|openChatStream|sseJson|FINISH_KINDS/)
  const bodySrc = readFileSync(new URL('runtime/fast-client-openai-body.js', root), 'utf8')
  const toolsSrc = readFileSync(new URL('runtime/fast-client-openai-tools.js', root), 'utf8')
  const wireSrc = readFileSync(new URL('runtime/fast-client-openai-wire.js', root), 'utf8')
  assert.ok(bodySrc.split(/\r?\n/).length < 30, 'body builder should stay focused on request mapping')
  assert.ok(toolsSrc.split(/\r?\n/).length < 60, 'tool state should stay focused on delta index binding')
  assert.ok(wireSrc.split(/\r?\n/).length < 45, 'wire module should stay focused on HTTP open and gateway errors')
  assert.doesNotMatch(bodySrc, /from 'node:/)
  assert.match(bodySrc, /toOpenAIMessages/)
  assert.match(toolsSrc, /from '\.\/fast-client-transport\.js'/)
  assert.match(toolsSrc, /validToolIndex/)
  assert.match(wireSrc, /from 'node:http'/)
  assert.match(wireSrc, /from 'node:https'/)
  assert.match(wireSrc, /agentFor/)
  const body = await import('../runtime/fast-client-openai-body.js')
  const tools = await import('../runtime/fast-client-openai-tools.js')
  const wire = await import('../runtime/fast-client-openai-wire.js')
  const main = await import('../runtime/fast-client-openai.js')
  assert.deepEqual(Object.keys(body), ['buildOpenAIBody'])
  assert.deepEqual(Object.keys(tools), ['createOpenAIToolState'])
  assert.deepEqual(Object.keys(wire), ['openChatStream'])
  assert.deepEqual(Object.keys(main), ['FastOpenAIClient'])
  const payload = body.buildOpenAIBody({
    model: 'm-test',
    reasoningEffort: 'low',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    tools: [{ name: 'desktop', description: 'act', parameters: { type: 'object' } }],
    imageData: null,
  })
  assert.equal(payload.model, 'm-test')
  assert.equal(payload.stream, true)
  assert.deepEqual(payload.stream_options, { include_usage: true })
  assert.equal(payload.messages[0].role, 'user')
  assert.equal(payload.tool_choice, 'auto')
  assert.equal(payload.tools[0].type, 'function')
  assert.equal(payload.tools[0].function.name, 'desktop')
  assert.equal(payload.reasoning_effort, 'low')
  const noExtras = body.buildOpenAIBody({ model: 'm', reasoningEffort: 'off', messages: [], tools: [], imageData: null })
  assert.equal('tools' in noExtras, false)
  assert.equal('reasoning_effort' in noExtras, false)
  const state = tools.createOpenAIToolState()
  const first = state.resolveToolCall({ index: 1, id: 'call_a', function: { name: 'desktop', arguments: '{"x":' } })
  assert.deepEqual(first, { type: 'tool', index: 1, id: 'call_a', name: 'desktop', argumentsDelta: '{"x":' })
  const second = state.resolveToolCall({ id: 'call_b', function: { name: 'desktop', arguments: '{}' } })
  assert.equal(second.index, 0, 'a second identified call must not collapse onto index 1')
  const third = state.resolveToolCall({ function: { arguments: 'more' } })
  assert.equal(third.index, 0, 'keyless delta follows the current tool index')
  const retryA = state.resolveToolCall({ id: 'call_a', function: {} })
  assert.equal(retryA.index, 1, 'known call id keeps its original index')
  const invalid = tools.createOpenAIToolState()
  assert.equal(invalid.resolveToolCall({ index: -1, function: { name: 'x', arguments: '' } }).index, 0)
  assert.equal(invalid.resolveToolCall({ id: 'next', function: { name: 'y', arguments: '' } }).index, 1)
  assert.equal(typeof wire.openChatStream, 'function')
  const { FastOpenAIClient } = main
  const client = new FastOpenAIClient({ baseURL: 'http://127.0.0.1:1/', apiKey: 'k', model: 'm', reasoningEffort: 'high' })
  assert.equal(client.baseURL, 'http://127.0.0.1:1')
  assert.equal(client.bodyFor({ messages: [], tools: [] }).reasoning_effort, 'high')
  assert.equal(typeof FastOpenAIClient.prototype.events, 'function')
  assert.equal(typeof FastOpenAIClient.prototype.stream, 'function')
})

test('phase6 fast-client-config split separates patch parsing, route credentials and message shaping', async () => {
  const src = readFileSync(new URL('runtime/fast-client-config.js', root), 'utf8')
  const modules = {
    'runtime/fast-client-patch.js': 95,
    'runtime/fast-client-credentials.js': 85,
    'runtime/fast-client-messages.js': 75,
  }
  for (const rel of Object.keys(modules)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
    const lines = readFileSync(new URL(rel, root), 'utf8').split(/\r?\n/).length
    assert.ok(lines < modules[rel], `${rel} should stay focused`)
  }
  assert.ok(src.split(/\r?\n/).length < 10, 'fast-client-config.js should be a re-export facade')
  assert.match(src, /export \{ parseProviderFromPatch \} from '\.\/fast-client-patch\.js'/)
  assert.match(src, /export \{ profileDirs, findProviderConfig, readCredentialMap, resolveApiKey \} from '\.\/fast-client-credentials\.js'/)
  assert.match(src, /export \{ toOpenAIMessages \} from '\.\/fast-client-messages\.js'/)
  assert.doesNotMatch(src, /function |const agents|agentFor|node:fs|node:http/)
  const patchSrc = readFileSync(new URL('runtime/fast-client-patch.js', root), 'utf8')
  const credSrc = readFileSync(new URL('runtime/fast-client-credentials.js', root), 'utf8')
  const msgSrc = readFileSync(new URL('runtime/fast-client-messages.js', root), 'utf8')
  assert.doesNotMatch(patchSrc, /from 'node:/)
  assert.match(patchSrc, /export function stripQuotes/)
  assert.match(credSrc, /from '\.\/fast-client-patch\.js'/)
  assert.match(credSrc, /node:fs/)
  assert.doesNotMatch(msgSrc, /from 'node:/)
  const defs = await import('../runtime/fast-client-config.js')
  assert.deepEqual(Object.keys(defs).sort(), [
    'findProviderConfig', 'parseProviderFromPatch', 'profileDirs', 'readCredentialMap', 'resolveApiKey', 'toOpenAIMessages',
  ])
  const patch = await import('../runtime/fast-client-patch.js')
  assert.deepEqual(Object.keys(patch).sort(), ['parseProviderFromPatch', 'stripQuotes'])
  assert.equal(patch.stripQuotes(' # comment'), '')
  assert.equal(patch.stripQuotes('plain # trailing'), 'plain')
  assert.equal(patch.stripQuotes('"quoted \\"value\\"" # note'), 'quoted "value"')
  assert.equal(patch.stripQuotes("'it''s'"), "it's")
  assert.deepEqual(patch.parseProviderFromPatch([
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      p:',
    '        apiKeyEnv: P_KEY',
    '        api: openai-completions',
    '        baseURL: https://p.test/v1',
  ].join('\n'), 'p'), {
    provider: 'p', apiKeyEnv: 'P_KEY', api: 'openai-completions', baseURL: 'https://p.test/v1',
  })
  const credentials = await import('../runtime/fast-client-credentials.js')
  const dir = mkdtempSync(join(tmpdir(), 'opensky-cred-'))
  try {
    mkdirSync(join(dir, '.dsh'))
    writeFileSync(join(dir, '.dsh', '.credentials.yaml'), 'HOME_KEY: "home-token" # note\nREMOVED: # empty\n')
    assert.deepEqual(credentials.readCredentialMap(dir), { HOME_KEY: 'home-token', REMOVED: '' })
    const ctx = { get: (name) => name === 'credentials' ? { resolve: async () => ({ value: ' ctx-token ' }) } : null }
    assert.equal(await credentials.resolveApiKey(ctx, 'REF', { env: {} }), 'ctx-token')
    assert.equal(await credentials.resolveApiKey(null, 'ENV_KEY', { env: { ENV_KEY: ' env-token ' } }), 'env-token')
    assert.equal(await credentials.resolveApiKey(null, '', { env: {} }), undefined)
  } finally { rmSync(dir, { recursive: true, force: true }) }
  assert.deepEqual(credentials.findProviderConfig('p', {
    dirs: [], env: { DSH_OPENSKY_BASE_URL: 'http://127.0.0.1:9/v1', DSH_OPENSKY_API_KEY_ENV: 'P_KEY' },
  }), { provider: 'p', api: 'openai-completions', baseURL: 'http://127.0.0.1:9/v1', apiKeyEnv: 'P_KEY' })
  const messages = await import('../runtime/fast-client-messages.js')
  assert.deepEqual(Object.keys(messages), ['toOpenAIMessages'])
  const shaped = messages.toOpenAIMessages([
    { role: 'user', content: [{ type: 'text', text: 'go' }] },
    { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'desktop', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }, { type: 'image', attachment: 'missing' }] },
  ], new Map())
  assert.deepEqual(shaped.map((m) => m.role), ['user', 'assistant', 'tool', 'user'])
  assert.equal(shaped[0].content, 'go')
  assert.equal(shaped[1].tool_calls[0].id, 'c1')
  assert.deepEqual(shaped[3].content[1], { type: 'text', text: '[screenshot unavailable]' })
})

test('phase6 action-ir split separates step mapping, shortcut syntax, command parsing and rendering', async () => {
  const src = readFileSync(new URL('runtime/action-ir.js', root), 'utf8')
  const modules = {
    'runtime/action-ir-steps.js': 70,
    'runtime/action-ir-shortcuts.js': 75,
    'runtime/action-ir-parse.js': 85,
    'runtime/action-ir-render.js': 50,
  }
  for (const rel of Object.keys(modules)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
    const lines = readFileSync(new URL(rel, root), 'utf8').split(/\r?\n/).length
    assert.ok(lines < modules[rel], `${rel} should stay focused`)
  }
  assert.ok(src.split(/\r?\n/).length < 12, 'action-ir.js should be a re-export facade')
  assert.match(src, /export \{ ACTION_IR_VERSION, IR_OPS, toIR, fromIR, compileShortcutStep \} from '\.\/action-ir-steps\.js'/)
  assert.match(src, /export \{ looksLikeChord \} from '\.\/action-ir-shortcuts\.js'/)
  assert.match(src, /export \{ parseActionCommand, isActionIRSyntax \} from '\.\/action-ir-parse\.js'/)
  assert.match(src, /export \{ irToStep, summarizeIR \} from '\.\/action-ir-render\.js'/)
  assert.doesNotMatch(src, /import |function |const /)
  const stepsSrc = readFileSync(new URL('runtime/action-ir-steps.js', root), 'utf8')
  const shortcutsSrc = readFileSync(new URL('runtime/action-ir-shortcuts.js', root), 'utf8')
  const parseSrc = readFileSync(new URL('runtime/action-ir-parse.js', root), 'utf8')
  const renderSrc = readFileSync(new URL('runtime/action-ir-render.js', root), 'utf8')
  assert.match(stepsSrc, /from '\.\/launch-shortcuts\.js'/)
  assert.match(stepsSrc, /LAUNCH_SHORTCUT/)
  assert.match(shortcutsSrc, /from '\.\.\/commands\.js'/)
  assert.match(shortcutsSrc, /normalizeShortcut/)
  assert.match(shortcutsSrc, /export function parseShortcutControl/)
  assert.match(parseSrc, /withoutCommandPrefix/)
  assert.match(parseSrc, /from '\.\/action-ir-shortcuts\.js'/)
  assert.doesNotMatch(parseSrc, /from '\.\.\/commands\.js'[\s\S]*normalizeShortcut/)
  assert.match(renderSrc, /from '\.\/action-ir-steps\.js'/)
  const facade = await import('../runtime/action-ir.js')
  assert.deepEqual(Object.keys(facade).sort(), [
    'ACTION_IR_VERSION', 'IR_OPS', 'compileShortcutStep', 'fromIR', 'irToStep',
    'isActionIRSyntax', 'looksLikeChord', 'parseActionCommand', 'summarizeIR', 'toIR',
  ])
  const steps = await import('../runtime/action-ir-steps.js')
  const shortcuts = await import('../runtime/action-ir-shortcuts.js')
  const parse = await import('../runtime/action-ir-parse.js')
  const render = await import('../runtime/action-ir-render.js')
  assert.deepEqual(Object.keys(steps).sort(), ['ACTION_IR_VERSION', 'IR_OPS', 'compileShortcutStep', 'fromIR', 'toIR'])
  assert.deepEqual(Object.keys(shortcuts).sort(), ['looksLikeChord', 'parseShortcutControl'])
  assert.deepEqual(Object.keys(parse).sort(), ['isActionIRSyntax', 'parseActionCommand'])
  assert.deepEqual(Object.keys(render).sort(), ['irToStep', 'summarizeIR'])
  assert.equal(steps.ACTION_IR_VERSION, 1)
  assert.equal(steps.IR_OPS.includes('doubleClick'), true)
  assert.deepEqual(steps.toIR({ action: 'double_click', x: 2 }), { op: 'doubleClick', x: 2 })
  assert.deepEqual(steps.fromIR({ op: 'doubleClick', x: 2 }), { action: 'double_click', x: 2 })
  assert.equal(steps.toIR(null), null)
  assert.equal(steps.fromIR({ nope: 1 }), null)
  const launched = steps.fromIR({
    op: 'open', launch: true, launchMeta: { kind: 'shell', name: 'Edge', path: '', target: 'MSEdge' }, text: 'x',
  })
  assert.equal(launched.launchShortcut.name, 'Edge')
  assert.equal(shortcuts.looksLikeChord('ctrl+s'), true)
  assert.equal(shortcuts.looksLikeChord('enter'), true)
  assert.equal(shortcuts.looksLikeChord('save'), false)
  assert.deepEqual(shortcuts.parseShortcutControl('list'), { op: 'shortcut-control', control: 'list' })
  assert.deepEqual(shortcuts.parseShortcutControl('resolve save as'), {
    op: 'shortcut-control', control: 'resolve', query: 'save as',
  })
  const learned = shortcuts.parseShortcutControl('learn global save as ctrl+shift+s --not-text')
  assert.equal(learned.scope, 'global')
  assert.equal(learned.focus, 'not-text')
  assert.equal(learned.intent, 'save as')
  assert.ok(learned.chord)
  assert.deepEqual(shortcuts.parseShortcutControl('mystery'), { op: 'shortcut-control', control: 'unknown', body: 'mystery' })
  assert.equal(parse.parseActionCommand(''), null)
  assert.equal(parse.parseActionCommand(null), null)
  assert.deepEqual(parse.parseActionCommand('find text login'), { op: 'find', query: 'login' })
  assert.deepEqual(parse.parseActionCommand('switch to Edge'), { op: 'switch', query: 'Edge' })
  assert.deepEqual(parse.parseActionCommand('wait 2s'), { op: 'wait', ms: 2000, seconds: 2 })
  assert.deepEqual(parse.parseActionCommand('wait 0s'), { op: 'wait', ms: 0, seconds: 0, invalid: true })
  assert.equal(parse.parseActionCommand('click 12'), null)
  assert.equal(parse.parseActionCommand('shortcut list'), null)
  assert.deepEqual(parse.parseActionCommand('shortcut list', { registry: {} }), { op: 'shortcut-control', control: 'list' })
  assert.equal(parse.parseActionCommand('open C:\\Windows'), null)
  assert.equal(parse.isActionIRSyntax('find login'), true)
  assert.equal(parse.isActionIRSyntax('what is this'), false)
  assert.deepEqual(render.irToStep({ op: 'wait', seconds: 2 }), { action: 'wait', seconds: 2 })
  assert.equal(render.irToStep({ op: 'wait', seconds: 0 }), null)
  assert.equal(render.irToStep({ op: 'shortcut-control', control: 'list' }), null)
  assert.deepEqual(render.irToStep({ op: 'click', target: '保存' }), { action: 'click', text: '保存' })
  assert.equal(render.irToStep({ op: 'press', intent: 'save' }), null)
  assert.deepEqual(render.irToStep({ op: 'press', chord: 'ctrl+s' }), { action: 'press', text: 'ctrl+s' })
  const openStep = render.irToStep({ op: 'open', launch: { kind: 'shell', name: 'Edge', target: 'MSEdge' } })
  assert.equal(openStep.action, 'open')
  assert.equal(openStep.text, 'MSEdge')
  assert.equal(openStep.launchShortcut.name, 'Edge')
  assert.equal(render.summarizeIR({ op: 'shortcut-control', control: 'learn', intent: 'save' }), 'shortcut learn save')
  assert.equal(render.summarizeIR({ op: 'wait', ms: 500 }), 'wait 500ms')
  assert.equal(render.summarizeIR({ op: 'click', target: 'OK' }), 'click OK')
  assert.equal(render.summarizeIR(null), '')
})

test('phase6 engine-perform-pointer split separates open, click and motion handlers behind ordered facade', async () => {
  const src = readFileSync(new URL('runtime/engine-perform-pointer.js', root), 'utf8')
  const modules = {
    'runtime/engine-perform-open.js': 50,
    'runtime/engine-perform-click.js': 130,
    'runtime/engine-perform-motion.js': 80,
  }
  for (const rel of Object.keys(modules)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
    const lines = readFileSync(new URL(rel, root), 'utf8').split(/\r?\n/).length
    assert.ok(lines < modules[rel], `${rel} should stay focused`)
  }
  assert.ok(src.split(/\r?\n/).length < 25, 'engine-perform-pointer.js should be a small ordered facade')
  for (const mod of ['engine-perform-open', 'engine-perform-click', 'engine-perform-motion']) {
    assert.match(src, new RegExp(`from '\\./${mod}\\.js'`))
  }
  assert.doesNotMatch(src, /async open\(|async click\(|async scroll\(/)
  const openSrc = readFileSync(new URL('runtime/engine-perform-open.js', root), 'utf8')
  const clickSrc = readFileSync(new URL('runtime/engine-perform-click.js', root), 'utf8')
  const motionSrc = readFileSync(new URL('runtime/engine-perform-motion.js', root), 'utf8')
  assert.match(openSrc, /from '\.\.\/commands\.js'/)
  assert.match(openSrc, /node:timers\/promises/)
  assert.doesNotMatch(openSrc, /BROWSER_SCROLL_LIMIT/)
  assert.match(clickSrc, /hitInvokable/)
  assert.doesNotMatch(clickSrc, /from 'node:|from '\.\.\/commands/)
  assert.match(motionSrc, /BROWSER_SCROLL_LIMIT/)
  assert.doesNotMatch(motionSrc, /from 'node:timers/)
  const { enginePointerHandlers } = await import('../runtime/engine-perform-pointer.js')
  const pointer = await import('../runtime/engine-perform-pointer.js')
  const open = await import('../runtime/engine-perform-open.js')
  const click = await import('../runtime/engine-perform-click.js')
  const motion = await import('../runtime/engine-perform-motion.js')
  assert.deepEqual(Object.keys(open), ['engineOpenHandlers'])
  assert.deepEqual(Object.keys(click), ['engineClickHandlers'])
  assert.deepEqual(Object.keys(motion), ['engineMotionHandlers'])
  assert.deepEqual(Object.keys(open.engineOpenHandlers), ['open'])
  assert.deepEqual(Object.keys(click.engineClickHandlers), ['click', 'double_click', 'right_click'])
  assert.deepEqual(Object.keys(motion.engineMotionHandlers), ['move', 'drag', 'scroll'])
  assert.deepEqual(Object.keys(pointer.enginePointerHandlers), ['open', 'move', 'click', 'double_click', 'right_click', 'drag', 'scroll'])
  assert.equal(enginePointerHandlers.open, open.engineOpenHandlers.open)
  assert.equal(enginePointerHandlers.move, motion.engineMotionHandlers.move)
  assert.equal(enginePointerHandlers.scroll, motion.engineMotionHandlers.scroll)
  const invoked = []
  const clickCtx = {
    guard: {
      observation: { items: [{}], at: Date.now() },
      now: () => Date.now(),
      hitInvokable: () => ({ invoke: true, iid: 'i1', name: 'Save', target: { window: '42' } }),
      ownInput: async () => { invoked.push('own') },
    },
    mode: 'safe',
  }
  const uiaDriver = { invoke: async (...args) => { invoked.push(args); return true } }
  const uiaResult = await click.engineClickHandlers.click.call(clickCtx, { x: 10, y: 20 }, null, { obsWindow: '42' }, '42', uiaDriver)
  assert.equal(uiaResult, 'Invoked "Save"')
  assert.equal(invoked[0][0], 'i1')
  assert.equal(invoked[0][1].targetHwnd, '42')
  const motionCalls = []
  const motionCtx = {
    toPx: (p) => ({ x: p.x, y: p.y }),
    withBorrow: async (target, fn) => fn(),
    guard: { ownInput: async () => {} },
  }
  assert.equal(await motion.engineMotionHandlers.move.call(motionCtx, { x: 10, y: 20 }, null, {}, {}, {
    move: async (x, y) => motionCalls.push([x, y]),
  }), 'Moved the pointer')
  assert.deepEqual(motionCalls, [[10, 20]])
  motionCalls.length = 0
  await motion.engineMotionHandlers.drag.call(motionCtx, { x: -5, y: 1200, w: 500, h: 0 }, null, {}, {}, {
    drag: async (from, to) => motionCalls.push([from, to]),
  })
  assert.deepEqual(motionCalls, [[{ x: 0, y: 1000 }, { x: 500, y: 0 }]])
  await assert.rejects(() => motion.engineMotionHandlers.drag.call(motionCtx, { x: 1, y: 2, w: 'x', h: 4 }, null, {}, {}, {}), /numeric x, y, w, h/)
  assert.equal(await motion.engineMotionHandlers.scroll.call(motionCtx, { dy: 0 }, null, {}, {}, {}), 'Scrolled 0')
  const openCalls = []
  const openResult = await open.engineOpenHandlers.open.call({}, { text: 'calculator' }, null, {}, {}, {
    foreground: async () => ({ hwnd: '1' }),
    openVerified: async (...args) => { openCalls.push(args); return { existingEditor: false } },
    openProgram: async () => { throw Error('should not fall back') },
  })
  assert.equal(openResult, 'Calculator focused. NEXT desktop call MUST be ONE batch containing both [{"action":"type","text":"238*47+156","effect":"none"},{"action":"press","text":"enter","effect":"none"}] (replace text with the actual expression); do not split type and enter into separate rounds.')
  assert.equal(openCalls[0][0], 'calculator')
  assert.equal(typeof pointer.enginePointerHandlers.click, 'function')
})

test('phase6 plugin-host split separates approval, shortcut artifacts and pending snapshots', async () => {
  const src = readFileSync(new URL('runtime/plugin-host.js', root), 'utf8')
  const modules = {
    'runtime/plugin-approval.js': 70,
    'runtime/plugin-shortcuts.js': 50,
    'runtime/plugin-pending.js': 30,
  }
  for (const rel of Object.keys(modules)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
    const lines = readFileSync(new URL(rel, root), 'utf8').split(/\r?\n/).length
    assert.ok(lines < modules[rel], `${rel} should stay focused`)
  }
  assert.ok(src.split(/\r?\n/).length < 135, 'plugin-host.js should keep only host state and lifecycle')
  for (const mod of ['plugin-approval', 'plugin-shortcuts', 'plugin-pending']) {
    assert.match(src, new RegExp(`from '\\./${mod}\\.js'`))
  }
  assert.doesNotMatch(src, /askPanel|new AppShortcutCache|new ShortcutRegistry|new Map\(|new LaunchShortcutIndex/)
  assert.match(src, /function makeApprover\(exec\) \{\s*return createApprover\(ctx, exec\)\s*\}/)
  assert.match(src, /shortcuts\.dispose\(\)/)
  const approvalSrc = readFileSync(new URL('runtime/plugin-approval.js', root), 'utf8')
  const shortcutsSrc = readFileSync(new URL('runtime/plugin-shortcuts.js', root), 'utf8')
  const pendingSrc = readFileSync(new URL('runtime/plugin-pending.js', root), 'utf8')
  assert.match(approvalSrc, /DSH_OPENSKY_APPROVAL/)
  assert.match(approvalSrc, /from '\.\.\/ui\.js'/)
  assert.match(approvalSrc, /describeProposalZh/)
  assert.match(shortcutsSrc, /from '\.\.\/app-shortcuts\.js'/)
  assert.match(shortcutsSrc, /LaunchShortcutIndex/)
  assert.match(shortcutsSrc, /function dispose\(\)/)
  assert.doesNotMatch(pendingSrc, /from 'node:|from '/)
  const hostMod = await import('../runtime/plugin-host.js')
  const approval = await import('../runtime/plugin-approval.js')
  const shortcutMod = await import('../runtime/plugin-shortcuts.js')
  const pendingMod = await import('../runtime/plugin-pending.js')
  assert.deepEqual(Object.keys(hostMod), ['createPluginHost'])
  assert.deepEqual(Object.keys(approval), ['createApprover'])
  assert.deepEqual(Object.keys(shortcutMod), ['createShortcutHost'])
  assert.deepEqual(Object.keys(pendingMod), ['createPendingStore'])
  const store = pendingMod.createPendingStore()
  const timer = setTimeout(() => {}, 60000)
  store.setPending('owner-1', { timer })
  assert.equal(store.getPending('owner-1').timer, timer)
  store.clearPending('owner-1')
  assert.equal(store.getPending('owner-1'), undefined)
  store.clearPending(null)
  store.setPending('a', { timer: setTimeout(() => {}, 60000) })
  store.setPending('b', { timer: setTimeout(() => {}, 60000) })
  store.clearAllPending()
  assert.equal(store.getPending('a'), undefined)
  assert.equal(store.getPending('b'), undefined)
  const shortcutHost = shortcutMod.createShortcutHost()
  const dir = mkdtempSync(join(tmpdir(), 'opensky-shortcut-host-'))
  try {
    const registry = shortcutHost.getShortcutRegistry(dir)
    const cache = shortcutHost.getShortcutCache(dir)
    assert.ok(registry && cache)
    assert.equal(shortcutHost.getShortcutRegistry(dir), registry)
    assert.equal(shortcutHost.getShortcutCache(dir), cache)
    assert.equal(shortcutHost.getLaunchIndex(), shortcutHost.getLaunchIndex())
  } finally {
    shortcutHost.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
  const prevApproval = process.env.DSH_OPENSKY_APPROVAL
  process.env.DSH_OPENSKY_APPROVAL = 'dsh'
  try {
    let captured = null
    const approve = approval.createApprover({
      get: () => ({ request: async (req) => { captured = req; return 'allowed-once' } }),
    }, { agent: {}, name: 'opensky_command', callId: 'call-1', signal: new AbortController().signal })
    const decision = await approve({
      step: { action: 'click', text: 'OK', x: 10, y: 20, effect: 'none' },
      kind: 'action', item: { name: 'OK' }, app: { title: 'Demo', process: 'demo.exe' },
    })
    assert.equal(decision, 'allowed')
    assert.equal(captured.callId, 'call-1')
    assert.equal(captured.toolName, 'opensky_command')
    assert.match(captured.reason, /OK/)
    const unavailable = approval.createApprover({ get: () => null }, { agent: {}, name: 't', callId: 'c', signal: new AbortController().signal })
    assert.equal(await unavailable({ step: { action: 'click', effect: 'none' } }), 'unavailable')
  } finally {
    if (prevApproval === undefined) delete process.env.DSH_OPENSKY_APPROVAL
    else process.env.DSH_OPENSKY_APPROVAL = prevApproval
  }
  const stops = []
  class FakeDriver {
    constructor(opts) { this.opts = opts; this.cancelled = false }
    async start() { stops.push('start') }
    async bounds() { return { x: 0, y: 0, width: 100, height: 100 } }
    async call() {}
    stop() { stops.push('stop') }
    async foreground() { return null }
    async move() {}
    async click() {}
    async scroll() {}
  }
  const { createPluginHost } = hostMod
  const host = createPluginHost({ get: () => null }, { Driver: FakeDriver })
  assert.equal(host.isDisposed(), false)
  assert.equal(typeof host.withDesktopLock, 'function')
  assert.equal(typeof host.makeApprover, 'function')
  const first = await host.ensureDriver()
  const second = await host.ensureDriver()
  assert.equal(first.driver, second.driver)
  assert.equal(first.driver.opts.dataDir, second.driver.opts.dataDir)
  const pendingTimer = setTimeout(() => {}, 60000)
  host.setPending('conv-1', { timer: pendingTimer })
  assert.equal(host.getPending('conv-1').timer, pendingTimer)
  host.dispose()
  assert.equal(host.isDisposed(), true)
  assert.equal(host.getPending('conv-1'), undefined)
  assert.equal(stops.filter((x) => x === 'stop').length, 1)
  await assert.rejects(() => host.ensureDriver(), /disposed/)
})

test('phase6 command-validate split separates base fields, waitFor, zoom and numeric ranges', async () => {
  const mainSrc = readFileSync(new URL('runtime/command-validate.js', root), 'utf8')
  const fieldsSrc = readFileSync(new URL('runtime/command-validate-fields.js', root), 'utf8')
  const waitSrc = readFileSync(new URL('runtime/command-validate-wait.js', root), 'utf8')
  const zoomSrc = readFileSync(new URL('runtime/command-validate-zoom.js', root), 'utf8')
  const rangesSrc = readFileSync(new URL('runtime/command-validate-ranges.js', root), 'utf8')
  const windowSrc = readFileSync(new URL('runtime/command-validate-window.js', root), 'utf8')
  const modules = [
    'runtime/command-validate.js', 'runtime/command-validate-fields.js',
    'runtime/command-validate-window.js', 'runtime/command-validate-wait.js',
    'runtime/command-validate-zoom.js', 'runtime/command-validate-ranges.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(mainSrc.split(/\r?\n/).length < 40, 'command-validate.js should stay a slim orchestrator')
  assert.ok(fieldsSrc.split(/\r?\n/).length <= 120, 'fields helper should stay focused')
  assert.ok(windowSrc.split(/\r?\n/).length <= 70, 'window helper should stay focused')
  assert.ok(waitSrc.split(/\r?\n/).length <= 45, 'waitFor helper should stay focused')
  assert.ok(zoomSrc.split(/\r?\n/).length <= 35, 'zoom helper should stay focused')
  assert.ok(rangesSrc.split(/\r?\n/).length <= 25, 'range helper should stay focused')
  assert.match(mainSrc, /from '\.\/command-validate-fields\.js'/)
  assert.match(mainSrc, /from '\.\/command-validate-wait\.js'/)
  assert.match(mainSrc, /from '\.\/command-validate-zoom\.js'/)
  assert.match(mainSrc, /from '\.\/command-validate-ranges\.js'/)
  const callOrder = ['validateBaseFields', 'validateWaitFor', 'validateZoom', 'validateZoomTo', 'validateStepRanges']
    .map((name) => mainSrc.indexOf(name + '('))
  assert.ok(callOrder.every((i) => i > 0), 'orchestrator should delegate to every helper')
  assert.deepEqual([...callOrder].sort((a, b) => a - b), callOrder)
  assert.doesNotMatch(mainSrc, /isOpenPath|normalizeShortcut|normalizeWindowTarget|timeoutMs|zoomTo at/)
  assert.doesNotMatch(fieldsSrc, /waitFor|zoom at|Invalid repeat|Invalid region/)
  assert.match(fieldsSrc, /from '\.\/command-validate-window\.js'/)
  assert.match(fieldsSrc, /validateWindowStep\(s, at, a\)/)
  assert.match(windowSrc, /Invalid op at/)
  assert.match(windowSrc, /Invalid rect at/)
  assert.doesNotMatch(waitSrc, /from 'node:|from '/)
  assert.doesNotMatch(zoomSrc, /from 'node:|from '/)
  assert.doesNotMatch(rangesSrc, /from 'node:|from '/)
  assert.match(fieldsSrc, /from '\.\.\/shortcuts\.js'/)
  assert.match(fieldsSrc, /normalizeWindowTarget\(s\.window, at\)/)
  assert.match(fieldsSrc, /Unsupported action at step \$\{stepNumber\}/)
  assert.match(waitSrc, /validateWaitFor\(s, at\)/)
  assert.match(zoomSrc, /validateZoom\(s, at, x, y, w, h\)/)
  assert.match(rangesSrc, /validateStepRanges\(s, a, x, y, w, h\)/)

  const mainMod = await import('../runtime/command-validate.js')
  const fieldsMod = await import('../runtime/command-validate-fields.js')
  const waitMod = await import('../runtime/command-validate-wait.js')
  const zoomMod = await import('../runtime/command-validate-zoom.js')
  const rangesMod = await import('../runtime/command-validate-ranges.js')
  assert.deepEqual(Object.keys(mainMod), ['validate'])
  assert.deepEqual(Object.keys(fieldsMod), ['validateBaseFields'])
  assert.deepEqual(Object.keys(waitMod), ['validateWaitFor'])
  assert.deepEqual(Object.keys(zoomMod), ['validateZoom', 'validateZoomTo'])
  assert.deepEqual(Object.keys(rangesMod), ['validateStepRanges'])
  const { validate } = mainMod

  const batch = [{ action: 'click', x: 10, y: 20 }, { action: 'type', text: 'hello' }]
  assert.equal(validate(batch), batch)
  assert.throws(() => validate({ action: 'click' }), /Expected 1–8 actions/)
  assert.throws(() => validate([{ action: 'click', x: 1, y: 1 }, { action: 'nope' }]), /Unsupported action at step 2: "nope"/)
  assert.throws(() => validate([{ action: 'click', x: 1, y: 1, item: {} }]), /internal control data/)
  assert.equal(validate([{ action: 'click', x: 1, y: 1, item: {} }], { allowInternalItem: true }).length, 1)

  const openUrl = validate([{ action: 'open', text: '  https://example.com/a?x=1  ' }])
  assert.equal(openUrl[0].text, 'https://example.com/a?x=1')
  assert.throws(() => validate([{ action: 'open', text: 'https://bad"url' }]), /Invalid URL/)
  assert.equal(validate([{ action: 'open', text: 'notepad' }])[0].text, 'notepad')
  assert.throws(() => validate([{ action: 'open', text: 'no-such-app-xyz' }]), /Unsupported app/)
  const pressed = validate([{ action: 'press', text: 'Ctrl + L', window: 'Notepad' }])
  assert.equal(pressed[0].text, 'ctrl+l')
  assert.deepEqual(pressed[0].window, { title: 'Notepad' })
  assert.throws(() => validate([{ action: 'press', text: 'bogus+' }]), /Unsupported shortcut/)
  const arith = validate([
    { action: 'press', text: '+' },
    { action: 'press', text: '*' },
    { action: 'press', text: ' /8 ' },
    { action: 'press', text: '238 * 47 + 156' },
  ])
  assert.deepEqual(arith.map(s => [s.action, s.text]), [
    ['type', '+'], ['type', '*'], ['type', '/8'], ['type', '238*47+156'],
  ])
  assert.equal(validate([{ action: 'press', text: '/' }])[0].action, 'press')
  assert.equal(validate([{ action: 'press', text: '2' }])[0].action, 'press')
  assert.equal(validate([{ action: 'press', text: '=' }])[0].action, 'press')
  assert.equal(validate([{ action: 'type', text: 42 }])[0].text, '42')
  assert.throws(() => validate([{ action: 'type', text: '   ' }]), /needs a non-empty "text"/)
  assert.equal(validate([{ action: 'type', text: '', browser_text: 'name' }])[0].text, '')
  assert.throws(() => validate([{ action: 'setValue', text: 'x' }]), /setValue needs the numbered "id"/)
  assert.equal(validate([{ action: 'setValue', id: 3, text: '' }])[0].id, 3)
  assert.throws(() => validate([{ action: 'click', id: 61 }]), /expected an integer 1–60/)
  assert.throws(() => validate([{ action: 'click', token: ' ' }]), /Invalid element token/)
  const tokenStep = validate([{ action: 'click', token: '  t1  ' }])[0]
  assert.equal(tokenStep.token, 't1')
  const refStep = validate([{ action: 'click', browser_ref: ' b1_2 ', browserRef: 'b2_3' }])[0]
  assert.equal(refStep.browser_ref, 'b1_2')
  assert.equal(refStep.browserRef, 'b1_2')
  assert.throws(() => validate([{ action: 'click', browser_ref: 'b1_2', id: 2 }]), /not both/)
  assert.throws(() => validate([{ action: 'click', browser_ref: 'b1_2', browser_text: 'field' }]), /not both/)
  assert.throws(() => validate([{ action: 'click', browser_text: 'field' }]), /only valid for type/)
  assert.throws(() => validate([{ action: 'click' }]), /provide x,y or text or id or token or browser_ref/)
  assert.throws(() => validate([{ action: 'open', text: 'notepad', window: 'x' }]), /cannot target an existing one/)
  assert.throws(() => validate([{ action: 'wait', seconds: 1, window: 'x' }]), /binding is only supported/)
  assert.throws(() => validate([{ action: 'click', x: 1, y: 1, effect: 'bad' }]), /Unsupported effect/)
  assert.throws(() => validate([{ action: 'scroll', dy: 3001 }]), /Invalid scroll amount/)
  assert.throws(() => validate([{ action: 'record', seconds: 16 }]), /Record 1–15 seconds/)
  assert.throws(() => validate([{ action: 'wait', seconds: 16 }]), /Wait 0–15 seconds/)

  const waitStep = validate([{ action: 'waitFor', expect: { text: 'ok' }, timeoutMs: 50, intervalMs: 1000 }])[0]
  assert.equal(waitStep.expect.text, 'ok')
  assert.throws(() => validate([{ action: 'waitFor', expect: {} }]), /provide at least one of text/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { change: true }, x: 1, y: 2, w: 3 }]), /provide numeric x, y, w and h together/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { change: true }, x: 950, y: 0, w: 100, h: 10 }]), /inside the 0–1000 grid/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { text: 'a' }, timeoutMs: 20001 }]), /timeoutMs must be 50–20000/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { text: 'a' }, intervalMs: 49 }]), /intervalMs must be 50–1000/)

  const zoomPoint = validate([{ action: 'zoom', x: 500, y: 500 }])[0]
  assert.deepEqual({ x: zoomPoint.x, y: zoomPoint.y, w: zoomPoint.w, h: zoomPoint.h }, { x: 290, y: 340, w: 420, h: 320 })
  assert.throws(() => validate([{ action: 'zoom' }]), /provide a region x,y,w,h or a center point x,y/)
  assert.throws(() => validate([{ action: 'zoom', x: 950, y: 0, w: 100, h: 10 }]), /must fit inside the 0–1000 grid/)
  assert.equal(validate([{ action: 'zoomTo', id: 4 }])[0].id, 4)
  assert.throws(() => validate([{ action: 'zoomTo' }]), /provide "text" \(control name\) or "id"/)
  assert.throws(() => validate([{ action: 'zoom', x: 10, y: 10 }, { action: 'zoomTo', text: 'Save' }]), /at most one zoom\/zoomTo/)

  assert.throws(() => validate([{ action: 'press', text: 'a', repeat: 21 }]), /Invalid repeat/)
  assert.throws(() => validate([{ action: 'press', text: 'a', hold: 3000 }]), /Invalid hold/)
  assert.throws(() => validate([{ action: 'drag', x: 1, y: 2 }]), /Invalid drag target/)
  assert.throws(() => validate([{ action: 'move', x: 1001, y: 2 }]), /Invalid position/)
  assert.throws(() => validate([{ action: 'box', x: 950, y: 950, w: 100, h: 100 }]), /Invalid region/)
  assert.deepEqual(validate([{ action: 'drag', x: 1, y: 2, w: 3, h: 4 }])[0], { action: 'drag', x: 1, y: 2, w: 3, h: 4 })
  assert.deepEqual(validate([{ action: 'move', x: 100, y: 200 }])[0], { action: 'move', x: 100, y: 200 })
})

test('phase6 engine-core split separates borrow, runtime, window target and step predicates', async () => {
  const mainSrc = readFileSync(new URL('runtime/engine-core.js', root), 'utf8')
  const borrowSrc = readFileSync(new URL('runtime/engine-core-borrow.js', root), 'utf8')
  const runtimeSrc = readFileSync(new URL('runtime/engine-core-runtime.js', root), 'utf8')
  const windowSrc = readFileSync(new URL('runtime/engine-core-window.js', root), 'utf8')
  const stepsSrc = readFileSync(new URL('runtime/engine-core-steps.js', root), 'utf8')
  const modules = [
    'runtime/engine-core.js', 'runtime/engine-core-borrow.js', 'runtime/engine-core-runtime.js',
    'runtime/engine-core-window.js', 'runtime/engine-core-steps.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  for (const [name, src, max] of [
    ['engine-core.js', mainSrc, 20], ['engine-core-borrow.js', borrowSrc, 35],
    ['engine-core-runtime.js', runtimeSrc, 70], ['engine-core-window.js', windowSrc, 65],
    ['engine-core-steps.js', stepsSrc, 55],
  ]) assert.ok(src.split(/\r?\n/).length <= max, `${name} should stay focused (<= ${max} lines)`)
  assert.match(mainSrc, /from '\.\/engine-core-borrow\.js'/)
  assert.match(mainSrc, /from '\.\/engine-core-runtime\.js'/)
  assert.match(mainSrc, /from '\.\/engine-core-window\.js'/)
  assert.match(mainSrc, /from '\.\/engine-core-steps\.js'/)
  assert.match(mainSrc, /export \{ engineStaticMethods \} from '\.\/engine-core-steps\.js'/)
  const spreadOrder = ['engineBorrowMethods', 'engineRuntimeMethods', 'engineWindowMethods', 'engineStepPredicates']
    .map((name) => mainSrc.indexOf('...' + name))
  assert.ok(spreadOrder.every((i) => i > 0), 'facade should spread all four groups')
  assert.deepEqual([...spreadOrder].sort((a, b) => a - b), spreadOrder)
  assert.doesNotMatch(mainSrc, /from 'node:|async withBorrow|verifyWindowTarget\(|isSendLike\(/)
  assert.doesNotMatch(borrowSrc, /from 'node:|from '/)
  assert.match(runtimeSrc, /from 'node:os'/)
  assert.match(runtimeSrc, /from 'node:path'/)
  assert.doesNotMatch(windowSrc, /from 'node:|from '/)
  assert.doesNotMatch(stepsSrc, /from 'node:|from '/)
  assert.match(borrowSrc, /export const engineBorrowMethods/)
  assert.match(runtimeSrc, /export const engineRuntimeMethods/)
  assert.match(windowSrc, /export const engineWindowMethods/)
  assert.match(stepsSrc, /export const engineStepPredicates/)
  assert.match(stepsSrc, /export const engineStaticMethods/)

  const core = await import('../runtime/engine-core.js')
  const borrowMod = await import('../runtime/engine-core-borrow.js')
  const runtimeMod = await import('../runtime/engine-core-runtime.js')
  const windowMod = await import('../runtime/engine-core-window.js')
  const stepsMod = await import('../runtime/engine-core-steps.js')
  const { Engine } = await import('../engine.js')
  assert.deepEqual(Object.keys(core).sort(), ['engineCoreMethods', 'engineStaticMethods'])
  assert.deepEqual(Object.keys(borrowMod), ['engineBorrowMethods'])
  assert.deepEqual(Object.keys(runtimeMod), ['engineRuntimeMethods'])
  assert.deepEqual(Object.keys(windowMod), ['engineWindowMethods'])
  assert.deepEqual(Object.keys(stepsMod).sort(), ['engineStaticMethods', 'engineStepPredicates'])
  const methodNames = Object.keys(core.engineCoreMethods)
  assert.deepEqual(methodNames, [
    'withBorrow', 'videosDir', 'markPx', 'exclusive', 'check', 'browserAttached',
    'browserScreenObsId', 'browserObsMatches', 'toPx', 'windowTargetError',
    'verifyWindowTarget', 'assertWindowForeground', 'isMutating', 'isSpatialPointer',
    'isTransitionTrigger', 'hasLaterSpatial',
  ])
  assert.deepEqual(Object.keys(core.engineStaticMethods), ['windowActions', 'isSendLike'])
  assert.equal(core.engineCoreMethods.withBorrow, borrowMod.engineBorrowMethods.withBorrow)
  assert.equal(core.engineCoreMethods.markPx, runtimeMod.engineRuntimeMethods.markPx)
  assert.equal(core.engineCoreMethods.verifyWindowTarget, windowMod.engineWindowMethods.verifyWindowTarget)
  assert.equal(core.engineCoreMethods.hasLaterSpatial, stepsMod.engineStepPredicates.hasLaterSpatial)
  assert.equal(core.engineStaticMethods.isSendLike, stepsMod.engineStaticMethods.isSendLike)
  for (const name of methodNames) {
    assert.equal(typeof Engine.prototype[name], 'function', `Engine should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Engine.prototype, name), false)
  }
  for (const name of ['windowActions', 'isSendLike']) {
    assert.equal(typeof Engine[name], 'function', `Engine should keep static ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Engine, name), false)
  }

  const calls = []
  const borrowCtx = {
    mode: 'borrow',
    driver: {
      async borrowBegin(hwnd) { calls.push('begin:' + hwnd); return { ok: true, hwnd } },
      async borrowEnd() { calls.push('end') },
    },
  }
  let borrowedArg = null
  const borrowed = await core.engineCoreMethods.withBorrow.call(borrowCtx, 7, async (arg) => { borrowedArg = arg; return 'done' })
  assert.equal(borrowed, 'done')
  assert.deepEqual(calls, ['begin:7', 'end'])
  assert.equal(borrowedArg.borrowed, true)
  assert.equal(borrowedArg.targetHwnd, 7)
  let localArg = null
  const localBorrow = await core.engineCoreMethods.withBorrow.call({ mode: 'local' }, 9, async (arg) => { localArg = arg; return 'local' })
  assert.equal(localBorrow, 'local')
  assert.deepEqual(localArg, { borrowed: false, targetHwnd: 9 })
  const blockedCalls = []
  await assert.rejects(
    () => core.engineCoreMethods.withBorrow.call({
      mode: 'borrow',
      driver: { async borrowBegin() { return { ok: false, foreground: '100' } }, async borrowEnd() { blockedCalls.push('end') } },
    }, 1, async () => {}),
    /could not activate the target window \(foreground=100\)/,
  )
  assert.deepEqual(blockedCalls, [])
  const abortCalls = []
  await assert.rejects(
    () => core.engineCoreMethods.withBorrow.call({
      mode: 'borrow',
      signal: { aborted: true },
      driver: { async borrowBegin() { throw Error('cancelled') }, async borrowEnd() { abortCalls.push('end') } },
    }, 1, async () => {}),
    /could not borrow the foreground window: cancelled/,
  )
  assert.deepEqual(abortCalls, ['end'])

  const oldProfile = process.env.USERPROFILE
  process.env.USERPROFILE = 'C:\\Temp\\OpenSkyUser'
  try {
    assert.equal(core.engineCoreMethods.videosDir.call({}), join('C:\\Temp\\OpenSkyUser', 'Videos'))
  } finally {
    if (oldProfile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = oldProfile
  }
  const markCtx = { guard: { view: () => ({ x: 100, y: 50, width: 1000, height: 500 }) } }
  assert.deepEqual(
    core.engineCoreMethods.markPx.call(markCtx, { action: 'click', x: 250, y: 500, w: 100, h: 200, text: 'hi' }),
    { action: 'click', x: 350, y: 300, w: 100, h: 100, text: 'hi' },
  )
  assert.deepEqual(
    core.engineCoreMethods.markPx.call(markCtx, { action: 'label', text: 'note' }),
    { action: 'label', x: 600, y: 250, text: 'note' },
  )
  const events = []
  const lockCtx = { lock: Promise.resolve() }
  const firstRun = core.engineCoreMethods.exclusive.call(lockCtx, async () => {
    events.push('a1')
    await new Promise((resolve) => setTimeout(resolve, 5))
    events.push('a2')
    return 'a'
  })
  const secondRun = core.engineCoreMethods.exclusive.call(lockCtx, async () => { events.push('b1'); return 'b' })
  assert.deepEqual(await Promise.all([firstRun, secondRun]), ['a', 'b'])
  assert.deepEqual(events, ['a1', 'a2', 'b1'])
  core.engineCoreMethods.check.call({})
  const aborted = new AbortController()
  aborted.abort()
  assert.throws(() => core.engineCoreMethods.check.call({ signal: aborted.signal }))

  let attachedArgs = null
  const browserCtx = {
    browser: { enabled: true, async attachForForeground(app, opts) { attachedArgs = { app, opts }; return { id: 'tab-1' } } },
    driver: { async foreground() { return { title: 'Edge' } } },
  }
  assert.deepEqual(await core.engineCoreMethods.browserAttached.call(browserCtx, null, { fresh: true }), { id: 'tab-1' })
  assert.deepEqual(attachedArgs, { app: { title: 'Edge' }, opts: { fresh: true } })
  assert.equal(await core.engineCoreMethods.browserAttached.call({ browser: { enabled: false } }), null)
  assert.equal(await core.engineCoreMethods.browserAttached.call({
    browser: { enabled: true, async attachForForeground() { throw Error('no port') } },
    driver: { async foreground() { return null } },
  }), null)
  assert.equal(core.engineCoreMethods.browserScreenObsId(true, { id: 'obs-1' }), 'obs-1')
  assert.equal(core.engineCoreMethods.browserScreenObsId(false, { id: 'obs-1' }), null)
  assert.equal(core.engineCoreMethods.browserObsMatches({ screenObsId: 'obs-1' }, 'obs-1'), true)
  assert.equal(core.engineCoreMethods.browserObsMatches({ screenObsId: 'obs-2' }, 'obs-1'), false)
  assert.equal(core.engineCoreMethods.browserObsMatches({}, null), true)
  assert.equal(core.engineCoreMethods.browserObsMatches(null, null), false)
  const guard = {
    pointerPx(x, y) { return [this.tag, x, y] },
    tag: 'pointer',
    toPx(x, y) { return [this.tag, x, y] },
  }
  assert.deepEqual(core.engineCoreMethods.toPx.call({ guard }, { x: 10, y: 20 }), ['pointer', 10, 20])
  assert.deepEqual(core.engineCoreMethods.toPx.call({ guard: { tag: 'fallback', toPx(x, y) { return [this.tag, x, y] } } }, {}), ['fallback', 0, 0])

  const err = core.engineCoreMethods.windowTargetError('lost')
  assert.equal(err.message, 'lost')
  assert.equal(err.code, 'WINDOW_TARGET_STALE')
  const makeTarget = (driver) => {
    const target = Object.create(Engine.prototype)
    target.driver = driver
    target.signal = new AbortController().signal
    return target
  }
  assert.equal(await makeTarget({}).verifyWindowTarget({ action: 'click' }), null)
  const okInfo = { exists: true, visible: true, foreground: true, hwnd: '100', title: 'Demo' }
  const okTarget = makeTarget({
    async window(spec) { return spec.hwnd === '100' ? okInfo : { exists: false } },
    async foreground() { return okInfo },
  })
  assert.equal(await okTarget.verifyWindowTarget({ window: { hwnd: '100' } }), okInfo)
  await assert.rejects(
    () => okTarget.verifyWindowTarget({ window: { hwnd: '200' } }),
    (e) => e.code === 'WINDOW_TARGET_STALE' && /no longer exists/.test(e.message),
  )
  await assert.rejects(
    () => okTarget.verifyWindowTarget({ window: { hwnd: '100' } }, { check: () => { throw Error('aborted-before-check') } }),
    /aborted-before-check/,
  )
  const hiddenTarget = makeTarget({ async window() { return { exists: true, visible: false, foreground: true } } })
  await assert.rejects(() => hiddenTarget.verifyWindowTarget({ window: { title: 'Demo' } }), /not visible \(hidden\)/)
  const iconicTarget = makeTarget({ async window() { return { exists: true, visible: true, iconic: true, foreground: true } } })
  await assert.rejects(() => iconicTarget.verifyWindowTarget({ window: { pid: 4 } }), /is minimized/)
  const backgroundTarget = makeTarget({ async window() { return { exists: true, visible: true, foreground: false, hwnd: '100' } } })
  await assert.rejects(() => backgroundTarget.verifyWindowTarget({ window: { hwnd: '100' } }), /no longer the foreground window/)
  assert.equal((await backgroundTarget.verifyWindowTarget({ window: { hwnd: '100' } }, { requireForeground: false })).foreground, false)
  const queryFailTarget = makeTarget({ async window() { throw Error('rpc down') } })
  await assert.rejects(() => queryFailTarget.verifyWindowTarget({ window: { hwnd: '100' } }), /could not be queried \(rpc down\)/)
  const fallbackTarget = makeTarget({ async foreground() { return { hwnd: '100', pid: 5, title: 'Demo Window' } } })
  assert.equal((await fallbackTarget.verifyWindowTarget({ window: { hwnd: '100', pid: 5, title: 'demo' } })).exists, true)
  await assert.rejects(() => fallbackTarget.verifyWindowTarget({ window: { hwnd: '101' } }), /identity-mismatch/)
  const noForegroundTarget = makeTarget({ async foreground() { return null } })
  await assert.rejects(() => noForegroundTarget.verifyWindowTarget({ window: { hwnd: '100' } }), /not-found/)
  const noHwnd = { title: 'no hwnd' }
  assert.equal(await okTarget.assertWindowForeground(noHwnd), noHwnd)
  assert.equal(core.engineCoreMethods.assertWindowForeground.length, 1)
  assert.equal((await okTarget.assertWindowForeground({ hwnd: '100', title: 'Demo' })).hwnd, '100')
  const changedFgTarget = makeTarget({ async foreground() { return { hwnd: '200', title: 'Other' } } })
  await assert.rejects(
    () => changedFgTarget.assertWindowForeground({ hwnd: '100', title: 'Demo' }),
    (e) => e.code === 'WINDOW_TARGET_STALE' && /lost foreground right before the action/.test(e.message),
  )

  assert.equal(core.engineCoreMethods.isMutating({ action: 'click' }), true)
  assert.equal(core.engineCoreMethods.isMutating({ action: 'waitFor' }), false)
  assert.equal(core.engineCoreMethods.isMutating(null), false)
  assert.equal(core.engineCoreMethods.isSpatialPointer({ action: 'click', x: 1 }), true)
  assert.equal(core.engineCoreMethods.isSpatialPointer({ action: 'click', item: {} }), false)
  assert.equal(core.engineCoreMethods.isSpatialPointer({ action: 'scroll', dy: 10 }), false)
  assert.equal(core.engineCoreMethods.isSpatialPointer({ action: 'scroll', x: 1, dy: 10 }), true)
  assert.equal(core.engineCoreMethods.isSpatialPointer({ action: 'press', text: 'a' }), false)
  assert.equal(core.engineCoreMethods.isTransitionTrigger({ action: 'open' }), true)
  assert.equal(core.engineCoreMethods.isTransitionTrigger({ action: 'type' }), false)
  assert.equal(core.engineCoreMethods.hasLaterSpatial([{ action: 'click', x: 1 }, { action: 'move', x: 2 }], 0), true)
  assert.equal(core.engineCoreMethods.hasLaterSpatial([{ action: 'click', x: 1 }, { action: 'press', text: 'a' }], 0), false)
  assert.deepEqual(core.engineStaticMethods.windowActions(), ['click', 'double_click', 'right_click', 'drag', 'move', 'scroll', 'press', 'type', 'setValue', 'copy_region'])
  for (const label of ['发送', '發送', '发送消息', '發送訊息', 'Send', 'Send Message', 'send now', '发送（回车）']) {
    assert.equal(core.engineStaticMethods.isSendLike(label), true, `${label} should be send-like`)
  }
  for (const label of ['发布', '分享', '提交', '搜索', 'Reply', '', null]) {
    assert.equal(core.engineStaticMethods.isSendLike(label), false, `${label} should not be send-like`)
  }
})

test('phase6 workflow-store split separates locking, atomic files and draft persistence behind a facade', async () => {
  const mainSrc = readFileSync(new URL('runtime/workflow-store.js', root), 'utf8')
  const lockSrc = readFileSync(new URL('runtime/workflow-store-lock.js', root), 'utf8')
  const fileSrc = readFileSync(new URL('runtime/workflow-store-file.js', root), 'utf8')
  const draftSrc = readFileSync(new URL('runtime/workflow-store-draft.js', root), 'utf8')
  const modules = [
    'runtime/workflow-store.js', 'runtime/workflow-store-lock.js',
    'runtime/workflow-store-file.js', 'runtime/workflow-store-draft.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  for (const [name, src, max] of [
    ['workflow-store.js', mainSrc, 10], ['workflow-store-lock.js', lockSrc, 105],
    ['workflow-store-file.js', fileSrc, 25], ['workflow-store-draft.js', draftSrc, 90],
  ]) assert.ok(src.split(/\r?\n/).length <= max, `${name} should stay focused (<= ${max} lines)`)
  assert.match(mainSrc, /export \{ acquireWorkflowLock, withWorkflowLock \} from '\.\/workflow-store-lock\.js'/)
  assert.match(mainSrc, /export \{ save, load \} from '\.\/workflow-store-file\.js'/)
  assert.match(mainSrc, /export \{ saveWorkflowDraft, saveWorkflowDraftAsync \} from '\.\/workflow-store-draft\.js'/)
  assert.doesNotMatch(mainSrc, /from 'node:|function save|function load|function acquireWorkflowLock/)
  assert.match(lockSrc, /from 'node:fs'/)
  assert.match(lockSrc, /from 'node:crypto'/)
  assert.match(lockSrc, /export function acquireWorkflowLock\(file\)/)
  assert.match(lockSrc, /export async function withWorkflowLock\(file, fn\)/)
  assert.match(lockSrc, /export function withWorkflowLockSync\(file, fn\)/)
  assert.match(lockSrc, /reapStaleWorkflowLock/)
  assert.doesNotMatch(lockSrc, /workflow-compile|workflow-recorder|workflow-store-(file|draft)/)
  assert.match(fileSrc, /from 'node:fs'/)
  assert.match(fileSrc, /from 'node:crypto'/)
  assert.match(fileSrc, /from '\.\/workflow-compile\.js'/)
  assert.match(fileSrc, /export function save\(file, workflows\)/)
  assert.match(fileSrc, /export function load\(file\)/)
  assert.doesNotMatch(fileSrc, /workflow-recorder|workflow-store-(lock|draft)|acquireWorkflowLock|draftSlug/)
  assert.match(draftSrc, /from 'node:fs'/)
  assert.match(draftSrc, /from 'node:path'/)
  assert.match(draftSrc, /from '\.\/workflow-store-file\.js'/)
  assert.match(draftSrc, /from '\.\/workflow-store-lock\.js'/)
  assert.match(draftSrc, /from '\.\/workflow-compile\.js'/)
  assert.match(draftSrc, /from '\.\/workflow-recorder\.js'/)
  assert.match(draftSrc, /export function saveWorkflowDraft\(directory, record\)/)
  assert.match(draftSrc, /export async function saveWorkflowDraftAsync\(directory, record\)/)
  assert.doesNotMatch(draftSrc, /function acquireWorkflowLock|function tryAcquireWorkflowLock|function save\(file/)

  const store = await import('../runtime/workflow-store.js')
  const lockMod = await import('../runtime/workflow-store-lock.js')
  const fileMod = await import('../runtime/workflow-store-file.js')
  const draftMod = await import('../runtime/workflow-store-draft.js')
  assert.deepEqual(Object.keys(store), [
    'acquireWorkflowLock', 'load', 'save', 'saveWorkflowDraft', 'saveWorkflowDraftAsync', 'withWorkflowLock',
  ])
  assert.deepEqual(Object.keys(lockMod), ['acquireWorkflowLock', 'withWorkflowLock', 'withWorkflowLockSync'])
  assert.deepEqual(Object.keys(fileMod), ['load', 'save'])
  assert.deepEqual(Object.keys(draftMod), ['saveWorkflowDraft', 'saveWorkflowDraftAsync'])
  assert.equal(store.acquireWorkflowLock, lockMod.acquireWorkflowLock)
  assert.equal(store.withWorkflowLock, lockMod.withWorkflowLock)
  assert.equal(store.save, fileMod.save)
  assert.equal(store.load, fileMod.load)
  assert.equal(store.saveWorkflowDraft, draftMod.saveWorkflowDraft)
  assert.equal(store.saveWorkflowDraftAsync, draftMod.saveWorkflowDraftAsync)

  const dir = mkdtempSync(join(tmpdir(), 'opensky-wfstore-'))
  try {
    assert.deepEqual(fileMod.load(join(dir, 'missing.json')), {})
    const file = join(dir, 'workflows.json')
    fileMod.save(file, { alpha: { version: 2, steps: [{ action: 'wait', seconds: 1 }] } })
    assert.equal(fileMod.load(file).alpha.version, 2)
    assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith('workflows.json.')), [])
    writeFileSync(file, '[]')
    assert.throws(() => fileMod.load(file), /Check the saved workflows\./)
    writeFileSync(file, '{not json')
    assert.throws(() => fileMod.load(file), /Check the workflow JSON\./)

    const lockFile = join(dir, 'locked.json')
    const release = store.acquireWorkflowLock(lockFile)
    assert.equal(existsSync(lockFile + '.lock'), true)
    assert.equal(existsSync(lockFile + '.lock.reap'), false)
    release()
    assert.equal(existsSync(lockFile + '.lock'), false)
    const syncValue = lockMod.withWorkflowLockSync(lockFile, () => {
      assert.equal(existsSync(lockFile + '.lock'), true)
      return 'sync-ok'
    })
    assert.equal(syncValue, 'sync-ok')
    assert.equal(existsSync(lockFile + '.lock'), false)
    const asyncValue = await store.withWorkflowLock(lockFile, async () => {
      assert.equal(existsSync(lockFile + '.lock'), true)
      await Promise.resolve()
      return 'async-ok'
    })
    assert.equal(asyncValue, 'async-ok')
    assert.equal(existsSync(lockFile + '.lock'), false)

    const draftFile = join(dir, 'drafts', 'workflows.json')
    const first = store.saveWorkflowDraft(join(dir, 'drafts'), {
      name: 'Test Flow', goal: 'Search flights', windowTitle: 'Browser',
      steps: [{ action: 'type', text: 'hi', field: 'query' }, { action: 'wait', seconds: 1 }],
    })
    assert.equal(first.name, 'test-flow')
    assert.equal(first.draft, false)
    assert.equal(first.version, 2)
    assert.equal(first.fields[0], 'query')
    assert.equal(first.goal, 'Search flights')
    assert.equal(first.windowTitle, 'Browser')
    assert.equal(first.steps.length, 2)
    const second = store.saveWorkflowDraft(join(dir, 'drafts'), {
      name: 'Test Flow', goal: 'Again', steps: [{ action: 'wait', seconds: 1 }],
    })
    assert.equal(second.name, 'test-flow-2')
    assert.equal(second.draft, true)
    const autoNamed = store.saveWorkflowDraft(join(dir, 'drafts'), {
      goal: 'Open Settings Page Now', steps: [{ action: 'wait', seconds: 1 }],
    })
    assert.equal(autoNamed.name, 'draft-open-settings-page-now')
    assert.equal(autoNamed.draft, true)
    const asyncSaved = await store.saveWorkflowDraftAsync(join(dir, 'drafts'), {
      name: 'Test Flow', goal: 'Async', steps: [{ action: 'wait', seconds: 1 }],
    })
    assert.equal(asyncSaved.name, 'test-flow-3')
    assert.deepEqual(Object.keys(fileMod.load(draftFile)).sort(), ['draft-open-settings-page-now', 'test-flow', 'test-flow-2', 'test-flow-3'])
    assert.throws(() => store.saveWorkflowDraft(join(dir, 'drafts'), { goal: 'x', steps: [] }), /Check the workflow draft\./)
    assert.throws(() => store.saveWorkflowDraft(join(dir, 'drafts'), []), /Check the workflow draft\./)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('phase6 shortcut-registry-core split separates constructor, storage methods and dynamic merge methods', async () => {
  const mainSrc = readFileSync(new URL('runtime/shortcut-registry-core.js', root), 'utf8')
  const storageSrc = readFileSync(new URL('runtime/shortcut-registry-core-storage.js', root), 'utf8')
  const dynamicSrc = readFileSync(new URL('runtime/shortcut-registry-core-dynamic.js', root), 'utf8')
  const modules = [
    'runtime/shortcut-registry-core.js', 'runtime/shortcut-registry-core-storage.js',
    'runtime/shortcut-registry-core-dynamic.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  for (const [name, src, max] of [
    ['shortcut-registry-core.js', mainSrc, 40], ['shortcut-registry-core-storage.js', storageSrc, 80],
    ['shortcut-registry-core-dynamic.js', dynamicSrc, 100],
  ]) assert.ok(src.split(/\r?\n/).length <= max, `${name} should stay focused (<= ${max} lines)`)
  assert.match(mainSrc, /from '\.\/shortcut-registry-core-storage\.js'/)
  assert.match(mainSrc, /from '\.\/shortcut-registry-core-dynamic\.js'/)
  assert.match(mainSrc, /export class ShortcutRegistryCore/)
  assert.match(mainSrc, /for \(const group of \[shortcutRegistryStorageMethods, shortcutRegistryDynamicMethods\]\)/)
  assert.match(mainSrc, /Object\.defineProperty\(ShortcutRegistryCore\.prototype, name/)
  assert.doesNotMatch(mainSrc, /existsSync|readFileSync|rmSync|fingerprintApp\(|cleanScannedChord|MAX_DYNAMIC_SHORTCUTS|prune\(\) \{|mergeDynamic\(/)
  assert.match(storageSrc, /from 'node:fs'/)
  assert.match(storageSrc, /from '\.\/shortcut-registry-shared\.js'/)
  assert.match(storageSrc, /export const shortcutRegistryStorageMethods = \{/)
  assert.doesNotMatch(storageSrc, /from 'node:path'|from '\.\.\/app-shortcuts|fingerprintApp|cleanScannedChord|mergeDynamic|class ShortcutRegistryCore/)
  assert.match(dynamicSrc, /from '\.\.\/app-shortcuts\.js'/)
  assert.match(dynamicSrc, /from '\.\/shortcut-registry-shared\.js'/)
  assert.match(dynamicSrc, /export const shortcutRegistryDynamicMethods = \{/)
  assert.doesNotMatch(dynamicSrc, /from 'node:fs'|from 'node:path'|existsSync|rmSync|writeJsonFile|persistCache\(\) \{|load\(\) \{|class ShortcutRegistryCore/)

  const core = await import('../runtime/shortcut-registry-core.js')
  const storage = await import('../runtime/shortcut-registry-core-storage.js')
  const dynamic = await import('../runtime/shortcut-registry-core-dynamic.js')
  const { ShortcutRegistry } = await import('../runtime/shortcut-registry.js')
  assert.deepEqual(Object.keys(core), ['ShortcutRegistryCore'])
  assert.deepEqual(Object.keys(storage), ['shortcutRegistryStorageMethods'])
  assert.deepEqual(Object.keys(dynamic), ['shortcutRegistryDynamicMethods'])
  const storageNames = Object.keys(storage.shortcutRegistryStorageMethods)
  const dynamicNames = Object.keys(dynamic.shortcutRegistryDynamicMethods)
  assert.deepEqual(storageNames, ['load', 'prune', 'persistCache', 'persistOverrides', 'flush', 'clearCache'])
  assert.deepEqual(dynamicNames, ['fingerprint', 'getApp', 'appEntry', 'dynamicFor', 'mergeDynamic'])
  const proto = core.ShortcutRegistryCore.prototype
  assert.deepEqual(Object.getOwnPropertyNames(proto).filter((name) => name !== 'constructor'), [...storageNames, ...dynamicNames])
  for (const [name, fn] of Object.entries({ ...storage.shortcutRegistryStorageMethods, ...dynamic.shortcutRegistryDynamicMethods })) {
    const desc = Object.getOwnPropertyDescriptor(proto, name)
    assert.equal(desc.value, fn, `${name} should be installed from its group`)
    assert.deepEqual({ writable: desc.writable, enumerable: desc.enumerable, configurable: desc.configurable }, { writable: true, enumerable: false, configurable: true })
  }
  assert.equal(Object.keys(proto).length, 0)
  assert.equal(ShortcutRegistry.prototype instanceof core.ShortcutRegistryCore, true)

  const dir = mkdtempSync(join(tmpdir(), 'opensky-shcore-'))
  try {
    let now = 1000
    const reg = new core.ShortcutRegistryCore({ dataDir: dir, now: () => now, ttlMs: 100 })
    assert.equal(reg.data.version, 1)
    assert.deepEqual(reg.data.apps, {})
    assert.equal(reg.overrides.version, 1)
    assert.deepEqual(reg.overrides.overrides, {})
    assert.equal(reg.file, join(dir, 'shortcut-registry.json'))
    assert.equal(reg.overridesFile, join(dir, 'shortcut-overrides.json'))
    const app = { exe: 'notepad.exe', exePath: join(dir, 'missing.exe'), title: 'Notepad' }
    const merged = reg.mergeDynamic(app, [
      { keys: 'Ctrl+Q', use: 'quit', role: 'button', source: 'uia' },
      { keys: 'Ctrl+Q', use: 'duplicate' },
      { keys: '', use: 'bad keys' },
      { keys: 'Ctrl+W', use: 'close' },
      { keys: 'Ctrl+E', use: 'extra' },
    ], { scannedAt: now, max: 2 })
    assert.equal(merged.length, 2)
    assert.equal(merged[0].keys, 'Ctrl+Q')
    assert.equal(merged[0].role, 'button')
    assert.equal(merged[0].source, 'uia')
    assert.equal(merged[1].use, 'close')
    const dyn = reg.dynamicFor(app)
    assert.equal(dyn.fresh, true)
    assert.equal(dyn.dynamic.length, 2)
    dyn.dynamic.push({ keys: 'x', use: 'mutated copy' })
    assert.equal(reg.dynamicFor(app).dynamic.length, 2)
    assert.equal(existsSync(reg.file), true)
    now = 1101
    assert.equal(reg.dynamicFor(app).fresh, false)
    assert.deepEqual(reg.dynamicFor(app).dynamic, [])
    assert.equal(reg.getApp(app).appKey, dyn.appKey)
    const persisted = JSON.parse(readFileSync(reg.file, 'utf8'))
    assert.equal(persisted.version, 1)
    assert.equal(persisted.savedAt, 1000)
    assert.equal(persisted.apps[dyn.appKey].dynamicScannedAt, 1000)

    now = 5000
    const fpCtx = { statSync: () => ({ size: 2, mtimeMs: 1 }) }
    const reg2 = new core.ShortcutRegistryCore({ dataDir: dir, now: () => now, ttlMs: 1000, fsImpl: fpCtx })
    reg2.mergeDynamic(app, [{ keys: 'Ctrl+Q', use: 'quit' }], { scannedAt: now })
    assert.equal(reg2.dynamicFor(app).fresh, true)
    assert.equal(reg2.persistCache(), true)
    assert.equal(reg2.data.savedAt, 5000)
    assert.equal(reg2.flush(), reg2)
    assert.equal(reg2.overrides.savedAt, 5000)
    assert.equal(existsSync(reg2.overridesFile), true)
    writeFileSync(reg2.overridesFile, JSON.stringify({ version: 1, savedAt: 5000, overrides: { '*': { save: 'ctrl+alt+s' } } }))
    const reloaded = new core.ShortcutRegistryCore({ dataDir: dir, now: () => now, ttlMs: 1000, fsImpl: fpCtx })
    assert.deepEqual(reloaded.overrides.overrides, { '*': { save: 'ctrl+alt+s' } })
    const oldSignature = reloaded.getApp(app).signature
    const fpCtx2 = { statSync: () => ({ size: 99, mtimeMs: 2 }) }
    const reg3 = new core.ShortcutRegistryCore({ dataDir: dir, now: () => now, ttlMs: 1000, fsImpl: fpCtx2 })
    assert.notEqual(reg3.getApp(app).signature, oldSignature)
    assert.deepEqual(reg3.data.apps[reg3.getApp(app).appKey].dynamic, [])
    writeFileSync(reloaded.file, '{not json')
    const broken = new core.ShortcutRegistryCore({ dataDir: dir, now: () => now, ttlMs: 1000 })
    assert.deepEqual(broken.data.apps, {})
    writeFileSync(reloaded.file, JSON.stringify({ version: 99, apps: {} }))
    assert.deepEqual(new core.ShortcutRegistryCore({ dataDir: dir }).data.apps, {})
    reloaded.overrides.savedAt = 77
    reloaded.data.apps.keep = { dynamic: [] }
    assert.equal(reloaded.clearCache(), reloaded)
    assert.deepEqual(reloaded.data.apps, {})
    assert.equal(existsSync(reloaded.file), false)
    assert.equal(reloaded.overrides.savedAt, 77)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('phase6 workflow-compile split separates shape helpers, step compiler, input parsing and binding', async () => {
  const mainSrc = readFileSync(new URL('runtime/workflow-compile.js', root), 'utf8')
  const shapeSrc = readFileSync(new URL('runtime/workflow-compile-shape.js', root), 'utf8')
  const stepsSrc = readFileSync(new URL('runtime/workflow-compile-steps.js', root), 'utf8')
  const inputsSrc = readFileSync(new URL('runtime/workflow-compile-inputs.js', root), 'utf8')
  const bindSrc = readFileSync(new URL('runtime/workflow-compile-bind.js', root), 'utf8')
  const modules = [
    'runtime/workflow-compile.js', 'runtime/workflow-compile-shape.js',
    'runtime/workflow-compile-steps.js', 'runtime/workflow-compile-inputs.js',
    'runtime/workflow-compile-bind.js',
  ]
  for (const rel of modules) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  for (const [name, src, max] of [
    ['workflow-compile.js', mainSrc, 8], ['workflow-compile-shape.js', shapeSrc, 30],
    ['workflow-compile-steps.js', stepsSrc, 35], ['workflow-compile-inputs.js', inputsSrc, 65],
    ['workflow-compile-bind.js', bindSrc, 90],
  ]) assert.ok(src.split(/\r?\n/).length <= max, `${name} should stay focused (<= ${max} lines)`)
  assert.match(mainSrc, /export \{ parseJson, norm, isRich, normName, validName, fieldsOf \} from '\.\/workflow-compile-shape\.js'/)
  assert.match(mainSrc, /export \{ compile \} from '\.\/workflow-compile-steps\.js'/)
  assert.match(mainSrc, /export \{ bind, bindRich \} from '\.\/workflow-compile-bind\.js'/)
  assert.doesNotMatch(mainSrc, /parseInputs|from 'node:|function compile|function bind|function bindRich/)
  assert.doesNotMatch(shapeSrc, /from 'node:|from '|function compile|function bind/)
  assert.match(shapeSrc, /export function parseJson\(text\)/)
  assert.match(shapeSrc, /export const fieldsOf = \(steps\) =>/)
  assert.match(stepsSrc, /from '\.\.\/commands\.js'/)
  assert.match(stepsSrc, /export function compile\(lines\)/)
  assert.doesNotMatch(stepsSrc, /function parseNamedInputs|function parseInputs|function bind|function bindRich|from '\.\/workflow-compile/)
  assert.match(inputsSrc, /from '\.\/workflow-compile-shape\.js'/)
  assert.match(inputsSrc, /function parseNamedInputs\(fields, text\)/)
  assert.match(inputsSrc, /export function parseInputs\(fields, argument, single\)/)
  assert.doesNotMatch(inputsSrc, /from '\.\.\/shortcuts|from '\.\.\/commands|function bind\(|function bindRich\(|function compile\(/)
  assert.match(bindSrc, /from '\.\.\/shortcuts\.js'/)
  assert.match(bindSrc, /from '\.\/workflow-compile-shape\.js'/)
  assert.match(bindSrc, /from '\.\/workflow-compile-inputs\.js'/)
  assert.match(bindSrc, /export function bind\(\{ steps, fields \}, argument, single\)/)
  assert.match(bindSrc, /export function bindRich\(record, argument, single\)/)
  assert.doesNotMatch(bindSrc, /from '\.\.\/commands|parseJson\(|parseNamedInputs|function compile\(/)

  const compileMod = await import('../runtime/workflow-compile.js')
  const shape = await import('../runtime/workflow-compile-shape.js')
  const stepsMod = await import('../runtime/workflow-compile-steps.js')
  const inputsMod = await import('../runtime/workflow-compile-inputs.js')
  const bindMod = await import('../runtime/workflow-compile-bind.js')
  assert.deepEqual(Object.keys(compileMod), ['bind', 'bindRich', 'compile', 'fieldsOf', 'isRich', 'norm', 'normName', 'parseJson', 'validName'])
  assert.deepEqual(Object.keys(shape), ['fieldsOf', 'isRich', 'norm', 'normName', 'parseJson', 'validName'])
  assert.deepEqual(Object.keys(stepsMod), ['compile'])
  assert.deepEqual(Object.keys(inputsMod), ['parseInputs'])
  assert.deepEqual(Object.keys(bindMod), ['bind', 'bindRich'])
  assert.equal(compileMod.parseJson, shape.parseJson)
  assert.equal(compileMod.fieldsOf, shape.fieldsOf)
  assert.equal(compileMod.compile, stepsMod.compile)
  assert.equal(compileMod.bind, bindMod.bind)
  assert.equal(compileMod.bindRich, bindMod.bindRich)

  assert.deepEqual(shape.parseJson('{"a":1}'), { a: 1 })
  assert.throws(() => shape.parseJson('{bad'), /Check the workflow JSON\./)
  assert.equal(shape.norm('  Hello   World  '), 'hello world')
  assert.equal(shape.normName('  My Flow '), 'my-flow')
  assert.equal(shape.validName('my-flow'), true)
  assert.equal(shape.validName('1bad'), false)
  assert.equal(shape.validName('a'.repeat(49)), false)
  assert.equal(shape.isRich({ steps: [] }), true)
  assert.equal(shape.isRich([]), false)
  assert.deepEqual(shape.fieldsOf([
    { field: 'query' }, { field: 'query' }, { field: 'Bad-Name' }, { field: 'lang' }, {}, { field: 5 },
  ]), ['query', 'lang'])

  assert.deepEqual(stepsMod.compile(['wait']), { steps: [{ action: 'wait' }], fields: [] })
  assert.deepEqual(stepsMod.compile(['click 10 20']), { steps: [{ action: 'click', text: '10 20' }], fields: [] })
  const compiled = stepsMod.compile(['click {{query}}', 'type {{lang}}'])
  assert.deepEqual(compiled.fields, ['query', 'lang'])
  assert.deepEqual(compiled.steps[0], { action: 'click', text: '{{query}}', field: 'query' })
  assert.deepEqual(compiled.steps[1], { action: 'type', text: '{{lang}}', field: 'lang' })
  assert.equal(stepsMod.compile(['wait for {{label}}']).steps[0].field, 'label')
  assert.equal(stepsMod.compile(['expect {{target}}']).steps[0].field, 'target')
  assert.throws(() => stepsMod.compile([]), /Expected 1–8 workflow steps\./)
  assert.throws(() => stepsMod.compile(['wait', 'wait', 'wait', 'wait', 'wait', 'wait', 'wait', 'wait', 'wait']), /Expected 1–8 workflow steps\./)
  assert.throws(() => stepsMod.compile([42]), /Expected a local command\./)
  assert.throws(() => stepsMod.compile(['click ' + 'x'.repeat(5001)]), /Expected a local command\./)
  assert.throws(() => stepsMod.compile(['definitely-not-a-command']), /Unknown workflow step\./)
  assert.throws(() => stepsMod.compile(['type hello {world}']), /Use a separate input such as type \{\{query\}\}\./)

  const boundNamed = bindMod.bind(compiled, undefined, 'query=Search, lang=zh')
  assert.deepEqual(boundNamed, [
    { action: 'click', text: 'Search' },
    { action: 'type', text: 'zh' },
  ])
  const boundJson = bindMod.bind(compiled, '{"query":"Search","lang":"zh"}', undefined)
  assert.deepEqual(boundJson, boundNamed)
  assert.throws(() => bindMod.bind(compiled, undefined, undefined), /Expected inputs · query, lang/)
  assert.throws(() => bindMod.bind(compiled, undefined, 'query=Search'), /Expected inputs · query, lang/)
  const single = stepsMod.compile(['type {{query}}'])
  assert.equal(bindMod.bind(single, undefined, 'query=hello, note=1')[0].text, 'hello, note=1')
  assert.equal(bindMod.bind(single, undefined, 'a=b')[0].text, 'a=b')
  assert.throws(() => bindMod.bind(single, undefined, 'query='), /Expected inputs · query/)
  assert.throws(() => bindMod.bind(single, '{"query":5}', undefined), /Expected inputs · query/)
  assert.throws(() => bindMod.bind(single, '{"query":"   "}', undefined), /Expected inputs · query/)
  assert.throws(() => bindMod.bind(single, '{"query":"' + 'x'.repeat(5001) + '"}', undefined), /Expected inputs · query/)
  const noInputs = stepsMod.compile(['wait'])
  assert.deepEqual(bindMod.bind(noInputs, undefined, undefined), [{ action: 'wait' }])
  assert.throws(() => bindMod.bind(noInputs, '{"extra":"x"}', undefined), /This workflow takes no inputs\./)
  assert.throws(() => bindMod.bind(noInputs, '[]', undefined), /This workflow takes no inputs\./)
  const cursorStep = { action: 'click', text: '{{go}}', field: 'go' }
  shortcuts.markCursorTarget(cursorStep)
  const cursorBound = bindMod.bind({ steps: [cursorStep], fields: ['go'] }, undefined, 'run')
  assert.equal(cursorBound[0][shortcuts.CURSOR_TARGET], true)

  const richRecord = {
    steps: [
      { action: 'type', text: 'dogs', field: 'query' },
      { action: 'waitFor', expect: { text: 'dogs found' } },
      { action: 'waitFor', expect: { title: 'dogs - App' } },
      { action: 'waitFor', expect: { text: 'unrelated' } },
    ],
  }
  const richBound = bindMod.bindRich(richRecord, undefined, 'cats')
  assert.equal(richBound[0].text, 'cats')
  assert.equal(Object.hasOwn(richBound[0], 'field'), false)
  assert.deepEqual(richBound[1].expect, { stable: true })
  assert.deepEqual(richBound[2].expect, { stable: true })
  assert.deepEqual(richBound[3].expect, { text: 'unrelated' })
  assert.equal(richRecord.steps[0].text, 'dogs')
  const charRecord = {
    steps: [
      { action: 'type', text: 'a', field: 'q' },
      { action: 'waitFor', expect: { text: '搜索 a' } },
      { action: 'waitFor', expect: { text: 'data' } },
    ],
  }
  const charBound = bindMod.bindRich(charRecord, undefined, 'b')
  assert.equal(charBound[0].text, 'b')
  assert.deepEqual(charBound[1].expect, { stable: true })
  assert.deepEqual(charBound[2].expect, { text: 'data' })
  const richWithOwnExpect = {
    steps: [
      { action: 'type', text: 'dogs', field: 'query', expect: { text: 'dogs' } },
    ],
  }
  assert.deepEqual(bindMod.bindRich(richWithOwnExpect, undefined, 'cats')[0].expect, { stable: true })
  assert.throws(() => bindMod.bindRich({ steps: [{ action: 'type', text: 'x' }] }, '{"x":1}', undefined), /This workflow takes no inputs\./)
  assert.deepEqual(bindMod.bindRich({ steps: [{ action: 'type', text: 'x' }] }, undefined, undefined).map((s) => s.text), ['x'])
})

test('phase6 driver-capture split separates marks/diffs, snapshots/recording and frames/clipboard', async () => {
  const facadeSrc = readFileSync(new URL('runtime/driver-capture.js', root), 'utf8')
  const rels = ['runtime/driver-capture-mark.js', 'runtime/driver-capture-snap.js', 'runtime/driver-capture-frames.js']
  for (const rel of rels) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  const markSrc = readFileSync(new URL('runtime/driver-capture-mark.js', root), 'utf8')
  const snapSrc = readFileSync(new URL('runtime/driver-capture-snap.js', root), 'utf8')
  const framesSrc = readFileSync(new URL('runtime/driver-capture-frames.js', root), 'utf8')
  assert.ok(facadeSrc.split(/\r?\n/).length < 20, 'driver-capture.js should stay a small method-group facade')
  assert.ok(markSrc.split(/\r?\n/).length < 45, 'driver-capture-mark.js should stay focused on mark/diff')
  assert.ok(snapSrc.split(/\r?\n/).length < 90, 'driver-capture-snap.js should stay focused on snap/zoom/record')
  assert.ok(framesSrc.split(/\r?\n/).length < 90, 'driver-capture-frames.js should stay focused on frame files')
  assert.match(facadeSrc, /from '\.\/driver-capture-mark\.js'/)
  assert.match(facadeSrc, /from '\.\/driver-capture-snap\.js'/)
  assert.match(facadeSrc, /from '\.\/driver-capture-frames\.js'/)
  assert.doesNotMatch(facadeSrc, /async markScreen\(|async snap\(|async captureFrame\(|function pruneFrames\(/)
  assert.doesNotMatch(markSrc, /from 'node:|from '\.\.\//)
  assert.doesNotMatch(snapSrc, /from 'node:|from '\.\.\//)
  assert.match(framesSrc, /from 'node:fs'/)
  assert.match(framesSrc, /from 'node:path'/)
  assert.doesNotMatch(framesSrc, /from '\.\.\//)
  assert.doesNotMatch(framesSrc, /this\.call\('snap'|this\.call\('mark'|this\.call\('zoom'/)

  const facade = await import('../runtime/driver-capture.js')
  const mark = await import('../runtime/driver-capture-mark.js')
  const snap = await import('../runtime/driver-capture-snap.js')
  const frames = await import('../runtime/driver-capture-frames.js')
  assert.deepEqual(Object.keys(mark.driverCaptureMarkMethods), ['markScreen', 'diffMark', 'diffMarkPair'])
  assert.deepEqual(Object.keys(snap.driverCaptureSnapMethods), ['snap', 'crop', 'zoom', 'record'])
  assert.deepEqual(Object.keys(frames.driverCaptureFramesMethods), ['captureFrame', 'pruneFrames', 'jpegFor', 'compare', 'clipboardImage'])
  const methodNames = [
    'markScreen', 'diffMark', 'diffMarkPair', 'snap', 'crop', 'zoom', 'record',
    'captureFrame', 'pruneFrames', 'jpegFor', 'compare', 'clipboardImage',
  ]
  assert.deepEqual(Object.keys(facade.driverCaptureMethods), methodNames)
  assert.equal(facade.driverCaptureMethods.markScreen, mark.driverCaptureMarkMethods.markScreen)
  assert.equal(facade.driverCaptureMethods.snap, snap.driverCaptureSnapMethods.snap)
  assert.equal(facade.driverCaptureMethods.captureFrame, frames.driverCaptureFramesMethods.captureFrame)

  const dir = mkdtempSync(join(tmpdir(), 'opensky-driver-capture-'))
  try {
    const framesDir = join(dir, 'frames')
    mkdirSync(framesDir, { recursive: true })
    const calls = []
    const ctx = {
      framesDir, frameSeq: 0, jpegCache: new Map(),
      pruneFrames: frames.driverCaptureFramesMethods.pruneFrames,
      async call(method, payload, timeout) {
        calls.push({ method, payload, timeout })
        if (method === 'mark') return { ok: true }
        if (method === 'diffmark') return payload.rect ? { changed: 1, total: 4, mismatch: false } : { nomark: true }
        if (method === 'diffmark2') return payload.rect
          ? { changed: 2, total: 4, mismatch: true, target: { changed: 1, total: 2, mismatch: false } }
          : { nomark: true }
        if (method === 'snap') return {
          jpeg: Buffer.from('hi').toString('base64'), unchanged: true, bytes: 2, settleProbe: payload.deferUnstable === true,
          items: [{ id: 1 }], itemsSig: 'sig', visualHash: 'v', pixelHash: 'p', capture: 'dxgi',
          screen: { w: 100, h: 100 }, monitor: 1, monitors: [{ index: 1 }], virtualScreen: { w: 200, h: 100 },
          scaled: { width: 640, height: 480 }, foreground: { title: 'App' },
          ...(payload.beforeDiff ? { beforeDiff: { mismatch: false, changed: 1, total: 2, target: { mismatch: false, changed: 1, total: 1 } } } : {}),
          ...(payload.settleCheck ? { settleDiff: { mismatch: false, changed: 2, total: 8 } } : {}),
        }
        if (method === 'crop') return { cropped: true }
        if (method === 'zoom') return { jpeg: Buffer.from('zoom').toString('base64'), bytes: 4, width: 20, height: 10 }
        if (method === 'record') return { gif: 'out.gif' }
        if (method === 'capture') return { left: 1, top: 2, width: 3, height: 4 }
        if (method === 'jpeg') { writeFileSync(payload.out, 'j'); return { bytes: 5 } }
        if (method === 'compare') return { changed: 3, total: 10, mismatch: true }
        if (method === 'clipboard') return { ok: true }
        throw Error('unexpected call ' + method)
      },
    }
    const call = (name, ...args) => facade.driverCaptureMethods[name].call(ctx, ...args)

    await call('markScreen', { rect: { left: 1.4, top: 2.6, w: 3.2, h: 4.8 } })
    await call('markScreen', { monitor: 2 })
    await call('markScreen', { rect: { x: 1, y: 2, width: 3, height: 4 }, before: true })
    assert.deepEqual(calls.slice(0, 3).map((c) => [c.method, c.payload, c.timeout]), [
      ['mark', { rect: [1, 3, 3, 5] }, 15000],
      ['mark', { monitor: 2 }, 15000],
      ['mark', { rect: [1, 2, 3, 4], before: true }, 15000],
    ])
    assert.deepEqual(await call('diffMark', { x: 1, y: 2, w: 3, h: 4 }), { mismatch: false, changed: 1, total: 4, ratio: 0.25 })
    assert.equal(await call('diffMark', null), undefined)
    assert.deepEqual(await call('diffMarkPair', { x: 1, y: 2, w: 3, h: 4 }), {
      mismatch: true, changed: 2, total: 4, ratio: 0.5,
      target: { mismatch: false, changed: 1, total: 2, ratio: 0.5 },
    })
    assert.equal(await call('diffMarkPair', null), undefined)

    const prevItems = Array.from({ length: 61 }, (_, i) => ({
      id: i, name: 'n' + i, role: 'button', x: 1, y: 2, w: 3, h: 4,
      focused: i === 0, invoke: i === 0, settable: false, sensitive: 0, isPassword: true,
      automationId: i === 0 ? 'auto' : '', iid: i === 0 ? 'iid1' : '', source: i === 0 ? 'uia' : '',
    }))
    const snapped = await call('snap', {
      maxEdge: 800, quality: 60, numbers: true, crop: { x: 1 }, reuseSample: true,
      rect: { x: 1.2, y: 2.5, width: 3, height: 4 }, monitor: ' 2 ', prevItems,
      reuse: { sig: 'abc' },
    })
    const snapCall = calls.at(-1)
    assert.equal(snapCall.method, 'snap')
    assert.equal(snapCall.timeout, 20000)
    assert.deepEqual(snapCall.payload, {
      maxEdge: 800, quality: 60, numbers: true, crop: { x: 1 }, reuseSample: true, timings: true,
      rect: [1, 3, 3, 4], monitor: '2', reuse: { sig: 'abc' },
      prevItems: prevItems.slice(0, 60).map((it, i) => ({
        id: it.id, name: it.name, role: it.role, x: 1, y: 2, w: 3, h: 4,
        focused: i === 0, invoke: i === 0, settable: false, sensitive: false, isPassword: true,
        ...(i === 0 ? { automationId: 'auto', iid: 'iid1', source: 'uia' } : {}),
      })),
    })
    assert.equal(snapped.jpeg.toString(), 'hi')
    assert.equal(snapped.jpegBase64, Buffer.from('hi').toString('base64'))
    assert.equal(snapped.unchanged, true)
    assert.equal(snapped.bytes, 2)
    assert.deepEqual(snapped.items, [{ id: 1 }])
    assert.equal(snapped.itemsSig, 'sig')
    assert.equal(snapped.visualHash, 'v')
    assert.equal(snapped.pixelHash, 'p')
    assert.equal(snapped.capture, 'dxgi')
    assert.deepEqual(snapped.screen, { w: 100, h: 100 })
    assert.equal(snapped.monitor, 1)
    assert.deepEqual(snapped.monitors, [{ index: 1 }])
    assert.deepEqual(snapped.virtualScreen, { w: 200, h: 100 })
    assert.equal(snapped.scaledWidth, 640)
    assert.equal(snapped.scaledHeight, 480)
    assert.deepEqual(snapped.foreground, { title: 'App' })
    const withBefore = await call('snap', {
      maxEdge: 800, quality: 60, numbers: true, beforeDiff: true, beforeTarget: { x: 1.4, y: 2.6, w: 3.2, h: 4.8 },
    })
    assert.deepEqual(calls.at(-1).payload, {
      maxEdge: 800, quality: 60, timings: true, numbers: true,
      beforeDiff: true, beforeTarget: [1, 3, 3, 5],
    })
    assert.deepEqual(withBefore.beforeDiff, { mismatch: false, changed: 1, total: 2, target: { mismatch: false, changed: 1, total: 1 } })
    const withSettle = await call('snap', { maxEdge: 800, quality: 60, numbers: true, settleCheck: true })
    assert.deepEqual(calls.at(-1).payload, {
      maxEdge: 800, quality: 60, timings: true, numbers: true, settleCheck: true,
    })
    assert.deepEqual(withSettle.settleDiff, { mismatch: false, changed: 2, total: 8 })
    await call('snap', { maxEdge: 800, quality: 60, numbers: true, settleCheck: true, usePrefetch: true })
    assert.deepEqual(calls.at(-1).payload, {
      maxEdge: 800, quality: 60, timings: true, numbers: true, settleCheck: true, usePrefetch: true,
    })
    assert.equal(withSettle.settleProbe, false)
    const withProbe = await call('snap', { maxEdge: 800, quality: 60, numbers: true, settleCheck: true, deferUnstable: true })
    assert.deepEqual(calls.at(-1).payload, {
      maxEdge: 800, quality: 60, timings: true, numbers: true, settleCheck: true, deferUnstable: true,
    })
    assert.equal(withProbe.settleProbe, true)

    assert.deepEqual(await call('crop', 'in.png', { x: 1, y: 2, w: 3, h: 4 }, 'out.png'), { cropped: true })
    assert.deepEqual(calls.at(-1).payload, { png: 'in.png', out: 'out.png', x: 1, y: 2, w: 3, h: 4 })
    const zoomed = await call('zoom', { rect: { x: 1.2, y: 2.5, w: 3.4, h: 4.6 }, maxEdge: 900, quality: 80 })
    assert.equal(calls.at(-1).timeout, 20000)
    assert.deepEqual(calls.at(-1).payload, { rect: [1, 3, 3, 5], maxEdge: 900, quality: 80 })
    assert.equal(zoomed.jpeg.toString(), 'zoom')
    assert.deepEqual({ bytes: zoomed.bytes, width: zoomed.width, height: zoomed.height }, { bytes: 4, width: 20, height: 10 })
    assert.deepEqual(await call('record', { seconds: 12, out: 'out.gif' }), { gif: 'out.gif' })
    assert.deepEqual(calls.at(-1).payload, { seconds: 12, out: 'out.gif', fps: 4, maxEdge: 1024 })
    assert.equal(calls.at(-1).timeout, 32000)

    const frame = await call('captureFrame', { rect: { x: 0.4, y: 1.6, w: 10, h: 20 } })
    assert.equal(calls.at(-1).method, 'capture')
    assert.equal(calls.at(-1).timeout, 30000)
    assert.match(calls.at(-1).payload.file, /frame-\d+-0\.png$/)
    assert.deepEqual(calls.at(-1).payload.rect, [0, 2, 10, 20])
    assert.equal(frame.png, calls.at(-1).payload.file)
    assert.deepEqual({ left: frame.left, top: frame.top, width: frame.width, height: frame.height }, { left: 1, top: 2, width: 3, height: 4 })
    assert.equal(typeof frame.at, 'number')
    assert.equal(ctx.frameSeq, 1)
    await call('captureFrame', { monitor: 2 })
    assert.deepEqual(calls.at(-1).payload.monitor, 2)

    for (let i = 0; i < 41; i++) writeFileSync(join(framesDir, `frame-100-${i}.png`), 'p')
    await call('pruneFrames')
    assert.equal(readdirSync(framesDir).filter((f) => f.startsWith('frame-100-')).length, 40)

    writeFileSync(frame.png, 'p')
    calls.length = 0
    assert.equal(await call('jpegFor', frame.png), frame.png.replace(/\.png$/, '.jpg'))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'jpeg')
    assert.equal(calls[0].payload.maxEdge, 1440)
    assert.equal(calls[0].payload.quality, 78)
    assert.equal(await call('jpegFor', frame.png), frame.png.replace(/\.png$/, '.jpg'))
    assert.equal(calls.length, 1)
    const jpgOut = frame.png.replace(/\.png$/, '.jpg')
    rmSync(frame.png)
    rmSync(jpgOut)
    assert.equal(await call('jpegFor', frame.png), jpgOut)
    assert.equal(calls.length, 2)

    assert.deepEqual(await call('compare', 'a.png', 'a.png'), { changed: 0, total: 1, ratio: 0, mismatch: false })
    assert.deepEqual(await call('compare', 'a.png', 'b.png', { x: 1, y: 2, w: 3, h: 4 }), { changed: 3, total: 10, ratio: 0.3, mismatch: true })
    assert.deepEqual(calls.at(-1).payload, { a: 'a.png', b: 'b.png', rect: [1, 2, 3, 4] })
    assert.equal(calls.at(-1).timeout, 30000)
    await call('clipboardImage', { png: 'frame.png' }, { x: 1, y: 2, w: 3, h: 4 })
    assert.deepEqual(calls.at(-1).payload, { png: 'frame.png', x: 1, y: 2, w: 3, h: 4 })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('phase6 engine-perform-type split separates browser lanes, focus checks and OS typing', async () => {
  const facadeSrc = readFileSync(new URL('runtime/engine-perform-type.js', root), 'utf8')
  const browserSrc = readFileSync(new URL('runtime/engine-perform-type-browser.js', root), 'utf8')
  const focusSrc = readFileSync(new URL('runtime/engine-perform-type-focus.js', root), 'utf8')
  const osSrc = readFileSync(new URL('runtime/engine-perform-type-os.js', root), 'utf8')
  const rels = {
    'runtime/engine-perform-type-browser.js': 90,
    'runtime/engine-perform-type-focus.js': 50,
    'runtime/engine-perform-type-os.js': 70,
  }
  for (const [rel, limit] of Object.entries(rels)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
    assert.ok(readFileSync(new URL(rel, root), 'utf8').split(/\r?\n/).length < limit, `${rel} should stay focused`)
  }
  assert.ok(facadeSrc.split(/\r?\n/).length < 35, 'engine-perform-type.js should stay a small lane dispatcher')
  assert.match(facadeSrc, /from '\.\/engine-perform-type-browser\.js'/)
  assert.match(facadeSrc, /from '\.\/engine-perform-type-focus\.js'/)
  assert.match(facadeSrc, /from '\.\/engine-perform-type-os\.js'/)
  assert.doesNotMatch(facadeSrc, /Browser CDP lane is disabled|charCodeAt|withBorrow\(target|finalFocus/)
  for (const src of [browserSrc, focusSrc, osSrc]) assert.doesNotMatch(src, /^import /m)
  assert.match(browserSrc, /Browser CDP lane is disabled/)
  assert.doesNotMatch(browserSrc, /SENSITIVE_FIELD_REFUSED|charCodeAt|withBorrow/)
  assert.match(focusSrc, /SENSITIVE_FIELD_REFUSED/)
  assert.doesNotMatch(focusSrc, /charCodeAt|withBorrow|noteLastInput\(/)
  assert.match(osSrc, /charCodeAt\(end - 1\)/)
  assert.match(osSrc, /noteLastInput\(/)
  assert.doesNotMatch(osSrc, /Browser CDP lane is disabled|SENSITIVE_FIELD_REFUSED/)

  const facade = await import('../runtime/engine-perform-type.js')
  const browser = await import('../runtime/engine-perform-type-browser.js')
  const focus = await import('../runtime/engine-perform-type-focus.js')
  const os = await import('../runtime/engine-perform-type-os.js')
  const input = await import('../runtime/engine-perform-input.js')
  assert.deepEqual(Object.keys(facade), ['engineTypeHandlers'])
  assert.deepEqual(Object.keys(facade.engineTypeHandlers), ['type'])
  assert.equal(input.engineInputHandlers.type, facade.engineTypeHandlers.type)
  assert.deepEqual(Object.keys(browser), ['tryTypeActiveBrowser', 'typeBrowserByRef', 'typeBrowserByText'])
  assert.deepEqual(Object.keys(focus), ['verifyTypeFocus'])
  assert.deepEqual(Object.keys(os), ['recordTypedInput', 'typeTextChunks'])

  const textCalls = []
  const hostText = {
    browser: {
      enabled: true,
      findRefByText(text, opts) { textCalls.push(['find', text, opts]); return { ref: 'r1', name: 'Search', role: 'edit' } },
      async typeRef(ref, text) { textCalls.push(['typeRef', ref, text]) },
    },
    browserAttached: async (fg) => { textCalls.push(['attached', fg]); return true },
    guard: { noteLastInput: (note) => textCalls.push(['note', note]) },
  }
  const typedText = await browser.typeBrowserByText(
    hostText, { browserRole: 'edit' }, 'w1', { foreground: async () => ({ hwnd: 'fg1' }) }, 'search box', 'hello',
  )
  assert.equal(typedText, 'Typed 5 characters into browser field "Search"')
  assert.equal(hostText._lastTypeBrowser, true)
  assert.deepEqual(hostText._lastTraceItem, { name: 'Search', role: 'edit', source: 'cdp' })
  assert.deepEqual(textCalls, [
    ['attached', { hwnd: 'fg1' }],
    ['find', 'search box', { role: 'edit', editableOnly: true }],
    ['typeRef', 'r1', 'hello'],
    ['note', { kind: 'type', name: 'Search', role: 'edit', window: 'w1' }],
  ])
  await assert.rejects(
    () => browser.typeBrowserByText({ browser: null }, {}, 'w1', {}, 'search', 'x'),
    /Browser CDP lane is disabled/,
  )
  await assert.rejects(
    () => browser.typeBrowserByText(
      { browser: { enabled: true, findRefByText: () => null }, browserAttached: async () => true, guard: {} },
      {}, 'w1', { foreground: async () => ({}) }, 'search', 'x',
    ),
    /was not found in the current page/,
  )

  const refCalls = []
  const hostRef = {
    browser: {
      async typeRef(...args) { refCalls.push(['typeRef', ...args]) },
      resolveRef(ref, opts) { refCalls.push(['resolve', ref, opts]); return { item: { name: 'PIN', role: 'edit', isPassword: true } } },
    },
    browserAttached: async () => true,
    guard: { noteLastInput: (note) => refCalls.push(['note', note]) },
  }
  assert.equal(
    await browser.typeBrowserByRef(hostRef, { browserName: '' }, { observationId: 'obs7' }, 'w2', 'r2', '1234'),
    'Typed 4 characters into browser field',
  )
  assert.equal(hostRef._lastTypeBrowser, true)
  assert.deepEqual(hostRef._lastTraceItem, { name: 'PIN', role: 'edit', source: 'cdp', isPassword: true })
  assert.deepEqual(refCalls, [
    ['typeRef', 'r2', '1234', { screenObsId: 'obs7' }],
    ['resolve', 'r2', { screenObsId: 'obs7' }],
    ['note', { kind: 'type', name: 'PIN', role: 'browser', window: 'w2' }],
  ])

  const activeNotes = []
  const hostActive = {
    browser: {
      enabled: true,
      async typeActive() { return false },
    },
    browserAttached: async () => true,
    guard: { noteLastInput: (note) => activeNotes.push(note) },
  }
  assert.deepEqual(await browser.tryTypeActiveBrowser(hostActive, 'w3', 'abc'), { usedBrowserLane: true, result: null })
  assert.equal(hostActive._lastTypeBrowser, undefined)
  hostActive.browser.typeActive = async () => true
  hostActive.browser.activeFocus = async () => ({ label: 'Field', role: 'edit', id: 'x1', sensitive: true, type: 'password' })
  assert.deepEqual(await browser.tryTypeActiveBrowser(hostActive, 'w3', 'abc'), { usedBrowserLane: true, result: 'Typed 3 characters (browser page)' })
  assert.equal(hostActive._lastTypeBrowser, true)
  assert.deepEqual(activeNotes, [{
    kind: 'type', name: 'Field', role: 'edit', window: 'w3',
    automationId: 'x1', sensitive: true, isPassword: true,
  }])

  const probeFail = await focus.verifyTypeFocus({ guard: { focusBefore: null } }, { focus: async () => null }, false)
    .catch((err) => err)
  assert.equal(probeFail.code, 'SENSITIVE_FIELD_REFUSED')
  assert.match(probeFail.message, /Could not verify the focused field before typing/)
  const sensitiveFail = await focus.verifyTypeFocus(
    { guard: { focusBefore: { field: { name: 'Password', role: 'edit', sensitive: true } } } }, {}, false,
  ).catch((err) => err)
  assert.equal(sensitiveFail.code, 'SENSITIVE_FIELD_REFUSED')
  assert.match(sensitiveFail.message, /Refusing to type into a password or sensitive field/)
  const recoveredHost = { guard: { focusBefore: null, sanitizeFocus: (x) => x } }
  const recovered = await focus.verifyTypeFocus(recoveredHost, {
    focus: async () => ({ hwnd: 'p1', field: { name: 'Box', role: 'edit' } }),
  }, false)
  assert.deepEqual(recovered, { name: 'Box', role: 'edit' })
  assert.deepEqual(recoveredHost.guard.focusBefore, { hwnd: 'p1', field: { name: 'Box', role: 'edit' } })

  const recordNotes = []
  os.recordTypedInput({
    guard: {
      focusBefore: { hwnd: 'w9', field: { name: 'Final', role: 'edit', rect: [10, 20, 100, 50], automationId: 'aid' } },
      observation: { title: 'Doc' },
      sanitizeFocus: (x) => x,
      toStep: (x, y) => ({ x: x / 10, y: y / 10, clamped: false }),
      noteLastInput: (note) => recordNotes.push(note),
    },
  }, { x: 1, y: 2 }, 'w1', { name: 'Init', role: 'edit' })
  assert.deepEqual(recordNotes, [{
    kind: 'type', name: 'Final', role: 'edit', x: 6, y: 4.5, window: 'w9',
    automationId: 'aid', sensitive: false, isPassword: false,
  }])
  os.recordTypedInput({
    guard: {
      focusBefore: { hwnd: 'w8', field: { name: 'Doc', role: 'document' } },
      observation: { title: 'Doc' },
      sanitizeFocus: (x) => x,
      toStep: () => ({ x: 0, y: 0, clamped: false }),
      noteLastInput: (note) => recordNotes.push(note),
    },
  }, {}, 'w1', { name: 'Init', role: 'edit' })
  assert.equal(recordNotes[1].name, 'focused input')

  const typedChunks = []
  let rechecks = 0
  const hostOs = {
    browser: null,
    guard: {
      focusBefore: { field: { name: 'Box', role: 'edit' } },
      sanitizeFocus: (x) => x,
      recheckBeforeInput: async () => { rechecks++ },
      ownInput: async () => {},
      stays: async () => {},
      toStep: () => ({ x: 1, y: 2, clamped: false }),
      noteLastInput: () => {},
    },
    async withBorrow(target, fn) { return fn({ borrowed: true }) },
  }
  const longText = 'a'.repeat(39) + '\u{1F600}' + 'b'.repeat(45)
  const typed = await facade.engineTypeHandlers.type.call(
    hostOs, { text: longText }, () => {}, {}, 'w1', { type: async (chunk) => { typedChunks.push(chunk) } },
  )
  assert.equal(typed, 'Typed 86 characters')
  assert.equal(rechecks, 1)
  assert.equal(typedChunks.join(''), longText)
  assert.deepEqual(typedChunks.map((chunk) => chunk.length), [39, 40, 7])
})

test('phase6 live-call-start split keeps monitor, refresh and batch boundaries explicit', async () => {
  const limits = {
    'runtime/live-call-start.js': 55,
    'runtime/live-call-start-monitor.js': 45,
    'runtime/live-call-start-batch.js': 85,
    'runtime/live-call-start-refresh.js': 50,
  }
  for (const [rel, max] of Object.entries(limits)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    const file = fileURLToPath(new URL(rel, root))
    assert.ok(existsSync(file), `${rel} should exist`)
    assert.ok(readFileSync(file, 'utf8').split(/\r?\n/).length < max, `${rel} should stay under ${max} lines`)
  }
  const monitor = await import('../runtime/live-call-start-monitor.js')
  const refresh = await import('../runtime/live-call-start-refresh.js')
  const batch = await import('../runtime/live-call-start-batch.js')
  assert.deepEqual(Object.keys(monitor), ['resolveCallMonitor'])
  assert.deepEqual(Object.keys(refresh), ['refreshCallSnapshot'])
  assert.deepEqual(Object.keys(batch), ['runGuardedCall'])

  let infoCalls = 0
  const monitorHost = {
    monitor: 'auto', knownMonitorCount: 0, knownMonitorCountAt: 0, lastSnap: {},
    driver: {
      async info(opts) {
        infoCalls++
        assert.equal(opts.fresh, true)
        return { monitors: [{ index: 1 }, { index: 2 }] }
      },
    },
  }
  assert.deepEqual(
    await monitor.resolveCallMonitor(monitorHost, JSON.stringify({ steps: [], monitor: '2' })),
    { requestedObsId: '', knownCount: 2, monitorArg: '2', monitorChanged: true, screenshot: 'auto' },
  )
  assert.equal(infoCalls, 1)
  assert.equal(monitorHost.monitor, '2')
  assert.equal(monitorHost.knownMonitorCount, 2)
  assert.deepEqual(
    await monitor.resolveCallMonitor({ monitor: 'auto', knownMonitorCount: 1, lastSnap: {} }, JSON.stringify({ steps: [], observation_id: ' obs-9 ' })),
    { requestedObsId: 'obs-9', knownCount: 1, monitorArg: null, monitorChanged: false, screenshot: 'auto' },
  )
  assert.equal((await monitor.resolveCallMonitor({ monitor: 'auto', knownMonitorCount: 1, lastSnap: {} }, JSON.stringify({ steps: [], screenshot: 'none' }))).screenshot, 'none')
  assert.equal((await monitor.resolveCallMonitor({ monitor: 'auto', knownMonitorCount: 1, lastSnap: {} }, JSON.stringify({ steps: [], screenshot: 'always' }))).screenshot, 'always')
  assert.equal((await monitor.resolveCallMonitor({ monitor: 'auto', knownMonitorCount: 1, lastSnap: {} }, JSON.stringify({ steps: [], screenshot: 'bogus' }))).screenshot, 'auto')
  assert.equal((await monitor.resolveCallMonitor({ monitor: 'auto', knownMonitorCount: 1, lastSnap: {} }, { steps: [], screenshot: 'always' })).screenshot, 'always')
  assert.deepEqual(
    await monitor.resolveCallMonitor({ monitor: 'auto', knownMonitorCount: 2, knownMonitorCountAt: Date.now(), lastSnap: {} }, { steps: [], monitor: '2', screenshot: 'none' }),
    { requestedObsId: '', knownCount: 2, monitorArg: '2', monitorChanged: true, screenshot: 'none' },
  )

  const seen = []
  const refreshHost = {
    async annotatedSnap(opts) {
      seen.push(['snap', opts.keepOcr])
      return { ref: 'att-1', controls: 'ctrls', obsId: 'obs-2', fg: { name: 'App' }, monitor: { index: 1 } }
    },
    async browserHint(obsId, fg) {
      seen.push(['hint', obsId, fg?.name])
      return 'browser hint'
    },
    invalidateSnapForFailure() { seen.push(['invalidate']) },
  }
  const ac = new AbortController()
  const freshOcr = { lines: ['fresh'] }
  const refreshed = await refresh.refreshCallSnapshot(refreshHost, [{ action: 'ocr' }], { ocr: freshOcr }, null, false, ac.signal)
  assert.deepEqual(refreshed, {
    ref: 'att-1', snapError: null, controls: 'ctrls', browser: 'browser hint', obsId: 'obs-2', monInfo: { index: 1 },
  })
  assert.deepEqual(seen, [['snap', true], ['hint', 'obs-2', 'App']])
  seen.length = 0
  await refresh.refreshCallSnapshot(refreshHost, [{ action: 'ocr' }, { action: 'click' }], { ocr: freshOcr }, null, false, ac.signal)
  assert.deepEqual(seen, [['snap', false], ['hint', 'obs-2', 'App']])

  let invalidations = 0
  const failed = await refresh.refreshCallSnapshot({
    async annotatedSnap() { throw Error('snap down') },
    async browserHint() { throw Error('should not run') },
    invalidateSnapForFailure() { invalidations++ },
  }, [], {}, null, false, ac.signal)
  assert.equal(failed.snapError.message, 'snap down')
  assert.equal(failed.ref, null)
  assert.equal(failed.controls, '')
  assert.equal(failed.browser, '')
  assert.equal(failed.obsId, null)
  assert.equal(failed.monInfo, null)
  assert.equal(invalidations, 1)

  const batchResult = await batch.runGuardedCall({
    currentObsId: 'obs-cur',
    lastSnap: { key: 'frame-1', monitor: { index: 1 }, capture: 'dxgi' },
    engine: {
      guard: { observation: { id: 'obs-guard' } },
      async exclusive(fn) { return fn() },
      async runSteps() { return { result: 'done', mutated: true } },
    },
    observationSnapshot() { return { id: 'after-obs' } },
  }, [{ action: 'get_state' }], ac.signal, { boundObsId: null, beforeObs: { id: 'before-obs' }, monitorChanged: false, knownCount: 1 }, {})
  assert.equal(batchResult.readOnly, true)
  assert.equal(batchResult.keptObsId, 'obs-cur')
  assert.equal(batchResult.afterObs.id, 'after-obs')
  assert.equal(batchResult.res.result, 'done')
})

test('phase6 plugin-contracts split separates instructions, command and live contracts', async () => {
  const limits = {
    'runtime/plugin-contracts.js': 15,
    'runtime/plugin-contracts-instructions.js': 20,
    'runtime/plugin-contracts-act.js': 50,
    'runtime/plugin-contracts-act-instructions.js': 15,
    'runtime/plugin-contracts-command.js': 65,
    'runtime/plugin-contracts-live-output.js': 110,
    'runtime/plugin-contracts-live-meta.js': 30,
  }
  for (const [rel, max] of Object.entries(limits)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    const file = fileURLToPath(new URL(rel, root))
    assert.ok(existsSync(file), `${rel} should exist`)
    assert.ok(readFileSync(file, 'utf8').split(/\r?\n/).length < max, `${rel} should stay under ${max} lines`)
  }
  const facadeSrc = readFileSync(new URL('runtime/plugin-contracts.js', root), 'utf8')
  assert.match(facadeSrc, /from '\.\/plugin-contracts-instructions\.js'/)
  assert.match(facadeSrc, /from '\.\/plugin-contracts-command\.js'/)
  assert.match(facadeSrc, /from '\.\/plugin-contracts-act\.js'/)
  assert.match(facadeSrc, /from '\.\/plugin-contracts-live-output\.js'/)
  assert.match(facadeSrc, /from '\.\/plugin-contracts-live-meta\.js'/)
  assert.doesNotMatch(facadeSrc, /schema:|parameters:/)
  const instructionsSrc = readFileSync(new URL('runtime/plugin-contracts-instructions.js', root), 'utf8')
  assert.match(instructionsSrc, /import \{ maxSteps \} from '\.\.\/commands\.js'/)
  assert.match(instructionsSrc, /每次最多 \$\{maxSteps\} 步/)
  for (const rel of ['runtime/plugin-contracts-command.js', 'runtime/plugin-contracts-live-output.js', 'runtime/plugin-contracts-live-meta.js']) {
    assert.doesNotMatch(readFileSync(new URL(rel, root), 'utf8'), /^import /m, `${rel} should stay data/render-only`)
  }

  const contracts = await import('../runtime/plugin-contracts.js')
  const instructions = await import('../runtime/plugin-contracts-instructions.js')
  const actMeta = await import('../runtime/plugin-contracts-act.js')
  const command = await import('../runtime/plugin-contracts-command.js')
  const liveOutput = await import('../runtime/plugin-contracts-live-output.js')
  const liveMeta = await import('../runtime/plugin-contracts-live-meta.js')
  assert.deepEqual(Object.keys(instructions), ['instructions'])
  assert.deepEqual(Object.keys(actMeta), ['actOutput', 'actToolMeta'])
  assert.deepEqual(Object.keys(command), ['commandOutput', 'commandToolMeta'])
  assert.deepEqual(Object.keys(liveOutput), ['liveOutput'])
  assert.deepEqual(Object.keys(liveMeta), ['liveToolMeta'])
  assert.deepEqual(Object.keys(contracts), ['actOutput', 'actToolMeta', 'commandOutput', 'commandToolMeta', 'instructions', 'liveOutput', 'liveToolMeta'])
  assert.equal(contracts.instructions, instructions.instructions)
  assert.equal(contracts.actOutput, actMeta.actOutput)
  assert.equal(contracts.actToolMeta, actMeta.actToolMeta)
  assert.equal(contracts.commandOutput, command.commandOutput)
  assert.equal(contracts.commandToolMeta, command.commandToolMeta)
  assert.equal(contracts.liveOutput, liveOutput.liveOutput)
  assert.equal(contracts.liveToolMeta, liveMeta.liveToolMeta)

  assert.match(contracts.instructions, /每次最多 \d+ 步/)
  assert.equal(actMeta.actToolMeta.name, 'opensky_act')
  assert.deepEqual(actMeta.actToolMeta.parameters.required, ['steps'])
  assert.equal(actMeta.actOutput.render({}, { ok: true, result: 'done', image: 'attached', elapsedMs: 1 })[0].text, 'done')
  assert.equal(command.commandToolMeta.name, 'opensky_command')
  assert.deepEqual(command.commandToolMeta.parameters.required, ['command'])
  const commandText = command.commandOutput.render({}, { matched: false, result: 'x', notes: ['n'], marks: [] })
  assert.equal(commandText[0].text, 'x\nn\nNot a built-in Opensky command. Use opensky_live with the user goal, or "show numbers".')
  assert.equal(liveMeta.liveToolMeta.name, 'opensky_live')
  assert.deepEqual(liveMeta.liveToolMeta.parameters.required, ['goal'])
  const liveText = liveOutput.liveOutput.render({}, {
    say: 'ok', reason: 'timeout', rounds: 2,
    notes: ['Paused · Time limit reached', 'other'],
    log: [{ round: 1, actions: [{ result: 'clicked' }] }],
    elapsedMs: 1500,
    stats: { frames: 1, reused: 2, requestImages: 3, tokens: 42, usageRounds: 1 },
    image: 'attached',
  })[0].text
  assert.equal(liveText, 'ok\n达到时间上限，操作已停止。\nother\n操作记录：\n- 第 1 轮：clicked\n共 2 轮，用时 1.5 秒。\n新画面 1 张，复用 2 次，模型请求累计带图 3 张（含历史图和放大图）。\n模型回报 42 tokens（覆盖 1/2 轮）。\n已附最后一张截图。')
})

test('phase6 shortcut-packs split separates common helpers and category packs behind one facade', async () => {
  const limits = {
    'runtime/shortcut-packs.js': 35,
    'runtime/shortcut-packs-common.js': 30,
    'runtime/shortcut-packs-apps.js': 105,
    'runtime/shortcut-packs-office.js': 50,
    'runtime/shortcut-packs-generic.js': 25,
  }
  for (const [rel, max] of Object.entries(limits)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    const file = fileURLToPath(new URL(rel, root))
    assert.ok(existsSync(file), `${rel} should exist`)
    assert.ok(readFileSync(file, 'utf8').split(/\r?\n/).length < max, `${rel} should stay under ${max} lines`)
  }
  const facadeSrc = readFileSync(new URL('runtime/shortcut-packs.js', root), 'utf8')
  assert.match(facadeSrc, /from '\.\/shortcut-packs-apps\.js'/)
  assert.match(facadeSrc, /from '\.\/shortcut-packs-office\.js'/)
  assert.match(facadeSrc, /from '\.\/shortcut-packs-generic\.js'/)
  assert.doesNotMatch(facadeSrc, /\['save'/)
  assert.doesNotMatch(readFileSync(new URL('runtime/shortcut-packs-common.js', root), 'utf8'), /^import /m)
  for (const rel of ['runtime/shortcut-packs-apps.js', 'runtime/shortcut-packs-office.js', 'runtime/shortcut-packs-generic.js']) {
    assert.match(readFileSync(new URL(rel, root), 'utf8'), /from '\.\/shortcut-packs-common\.js'/)
  }

  const facade = await import('../runtime/shortcut-packs.js')
  const common = await import('../runtime/shortcut-packs-common.js')
  const apps = await import('../runtime/shortcut-packs-apps.js')
  const office = await import('../runtime/shortcut-packs-office.js')
  const generic = await import('../runtime/shortcut-packs-generic.js')
  assert.deepEqual(Object.keys(common), ['commonEdit', 'pack'])
  assert.deepEqual(Object.keys(apps), ['appShortcutPacks'])
  assert.deepEqual(Object.keys(office), ['officeShortcutPacks'])
  assert.deepEqual(Object.keys(generic), ['genericShortcutPack'])
  assert.deepEqual(Object.keys(facade), ['SHORTCUT_PACKS', 'curatedPack'])
  assert.deepEqual(Object.keys(facade.SHORTCUT_PACKS), ['browser', 'editor', 'explorer', 'notepad', 'word', 'excel', 'powerpoint', 'terminal', 'chat', 'system', 'generic'])
  assert.equal(facade.SHORTCUT_PACKS.browser, apps.appShortcutPacks.browser)
  assert.equal(facade.SHORTCUT_PACKS.editor, apps.appShortcutPacks.editor)
  assert.equal(facade.SHORTCUT_PACKS.explorer, apps.appShortcutPacks.explorer)
  assert.equal(facade.SHORTCUT_PACKS.notepad, apps.appShortcutPacks.notepad)
  assert.equal(facade.SHORTCUT_PACKS.word, office.officeShortcutPacks.word)
  assert.equal(facade.SHORTCUT_PACKS.excel, office.officeShortcutPacks.excel)
  assert.equal(facade.SHORTCUT_PACKS.powerpoint, office.officeShortcutPacks.powerpoint)
  assert.equal(facade.SHORTCUT_PACKS.terminal, apps.appShortcutPacks.terminal)
  assert.equal(facade.SHORTCUT_PACKS.chat, apps.appShortcutPacks.chat)
  assert.equal(facade.SHORTCUT_PACKS.system, apps.appShortcutPacks.system)
  assert.equal(facade.SHORTCUT_PACKS.generic, generic.genericShortcutPack)
  assert.equal(facade.curatedPack('browser'), facade.SHORTCUT_PACKS.browser)
  assert.equal(facade.curatedPack('unknown'), facade.SHORTCUT_PACKS.generic)

  const rows = common.pack([
    ['x', 'X', ['x'], 'ctrl+x'],
    ['y', 'Y', ['y'], ['ctrl+y'], { focus: 'not-text', dangerous: true }],
  ])
  assert.deepEqual(rows[0], { intent: 'x', label: 'X', aliases: ['x'], chords: ['ctrl+x'], focus: 'any', verify: 'diff' })
  assert.deepEqual(rows[1], { intent: 'y', label: 'Y', aliases: ['y'], chords: ['ctrl+y'], focus: 'not-text', verify: 'diff', dangerous: true })
  assert.ok(apps.appShortcutPacks.browser.some((row) => row.intent === 'save' && row.chords.includes('ctrl+s')))
  assert.ok(office.officeShortcutPacks.excel.some((row) => row.intent === 'autosum'))
  assert.ok(generic.genericShortcutPack.some((row) => row.intent === 'close' && row.chords.includes('alt+f4')))
})

test('phase6 live-frames-text split separates images, controls/OCR and monitor helpers behind one facade', async () => {
  const limits = {
    'runtime/live-frames-text.js': 15,
    'runtime/live-frames-images.js': 45,
    'runtime/live-frames-controls.js': 115,
    'runtime/live-frames-monitor.js': 30,
  }
  for (const [rel, max] of Object.entries(limits)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    const file = fileURLToPath(new URL(rel, root))
    assert.ok(existsSync(file), `${rel} should exist`)
    assert.ok(readFileSync(file, 'utf8').split(/\r?\n/).length < max, `${rel} should stay under ${max} lines`)
  }
  const facadeSrc = readFileSync(new URL('runtime/live-frames-text.js', root), 'utf8')
  assert.match(facadeSrc, /from '\.\/live-frames-images\.js'/)
  assert.match(facadeSrc, /from '\.\/live-frames-controls\.js'/)
  assert.match(facadeSrc, /from '\.\/live-frames-monitor\.js'/)
  assert.doesNotMatch(facadeSrc, /pruneOldImages\(|formatControls\(|withOcrHint\(|formatMonitorLine\(/)
  assert.doesNotMatch(facadeSrc, /policy\.js/)
  assert.match(readFileSync(new URL('runtime/live-frames-controls.js', root), 'utf8'), /from '\.\.\/policy\.js'/)
  assert.doesNotMatch(readFileSync(new URL('runtime/live-frames-images.js', root), 'utf8'), /^import /m)
  assert.doesNotMatch(readFileSync(new URL('runtime/live-frames-monitor.js', root), 'utf8'), /^import /m)

  const facade = await import('../runtime/live-frames-text.js')
  const images = await import('../runtime/live-frames-images.js')
  const controls = await import('../runtime/live-frames-controls.js')
  const monitor = await import('../runtime/live-frames-monitor.js')
  assert.deepEqual(Object.keys(facade), ['liveFrameTextMethods'])
  assert.deepEqual(Object.keys(images), ['liveFrameImageMethods'])
  assert.deepEqual(Object.keys(controls), ['liveFrameControlMethods'])
  assert.deepEqual(Object.keys(monitor), ['liveFrameMonitorMethods'])
  assert.deepEqual(Object.keys(facade.liveFrameTextMethods), ['pruneOldImages', 'formatControls', 'withOcrHint', 'formatMonitorLine'])
  assert.equal(facade.liveFrameTextMethods.pruneOldImages, images.liveFrameImageMethods.pruneOldImages)
  assert.equal(facade.liveFrameTextMethods.formatControls, controls.liveFrameControlMethods.formatControls)
  assert.equal(facade.liveFrameTextMethods.withOcrHint, controls.liveFrameControlMethods.withOcrHint)
  assert.equal(facade.liveFrameTextMethods.formatMonitorLine, monitor.liveFrameMonitorMethods.formatMonitorLine)

  assert.equal(controls.liveFrameControlMethods.formatControls([]), '')
  const sensitive = controls.liveFrameControlMethods.formatControls([
    { id: 3, name: '输入密码', role: 'edit', isPassword: true, x: 10, y: 20, w: 100, h: 30, focused: true },
  ])
  assert.match(sensitive, /^#3 Password field \[password field - input blocked\] ·已聚焦\[密码框·禁止自动输入\] \(10,20\) \[edit\] \| FOCUS: /)
  assert.doesNotMatch(sensitive, /输入密码/)
  assert.match(sensitive, /is a password\/sensitive field/)
  const ocr = controls.liveFrameControlMethods.withOcrHint('UIA', 2, {
    ocrHint: () => ({ lines: [{ name: '按钮', x: 10, y: 20 }, { name: '按钮', x: 11, y: 21 }, { name: '标题', x: 40, y: 50 }] }),
  })
  assert.equal(ocr, 'UIA || OCR text (click accepts this text or its x,y): 按钮 (10,20); 标题 (40,50)')
  assert.equal(monitor.liveFrameMonitorMethods.formatMonitorLine(null), '')
  assert.match(monitor.liveFrameMonitorMethods.formatMonitorLine({ mode: 'all', index: 0 }), /^Screenshot: all monitors \(virtual desktop\)\./)

  const messages = [{ role: 'tool', content: [{ type: 'image', attachment: 'old' }, { type: 'image', attachment: 'r' }] }]
  const ctx = { keepImages: 2, lastSnap: { ref: 'r' }, latestZoom: 'z', imageData: new Map([['old', 1], ['r', 2], ['z', 3]]), currentObsId: 'o1', fastStream: false }
  images.liveFrameImageMethods.pruneOldImages.call(ctx, messages)
  assert.equal(messages[0].content.length, 1)
  assert.equal(messages[0].content[0].attachment, 'r')
  assert.deepEqual([...ctx.imageData.keys()], ['r', 'z'])
})

test('phase6 shortcut-registry-shared split separates schema, storage and preconditions behind pure re-exports', async () => {
  const limits = {
    'runtime/shortcut-registry-shared.js': 15,
    'runtime/shortcut-registry-schema.js': 50,
    'runtime/shortcut-registry-storage.js': 65,
    'runtime/shortcut-registry-preconditions.js': 75,
  }
  for (const [rel, max] of Object.entries(limits)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    const file = fileURLToPath(new URL(rel, root))
    assert.ok(existsSync(file), `${rel} should exist`)
    assert.ok(readFileSync(file, 'utf8').split(/\r?\n/).length < max, `${rel} should stay under ${max} lines`)
  }
  const facadeSrc = readFileSync(new URL('runtime/shortcut-registry-shared.js', root), 'utf8')
  assert.match(facadeSrc, /from '\.\/shortcut-registry-schema\.js'/)
  assert.match(facadeSrc, /from '\.\/shortcut-registry-storage\.js'/)
  assert.match(facadeSrc, /from '\.\/shortcut-registry-preconditions\.js'/)
  assert.doesNotMatch(facadeSrc, /function |createHash|classifyApp|normalizeShortcut/)
  const schemaSrc = readFileSync(new URL('runtime/shortcut-registry-schema.js', root), 'utf8')
  const storageSrc = readFileSync(new URL('runtime/shortcut-registry-storage.js', root), 'utf8')
  const preSrc = readFileSync(new URL('runtime/shortcut-registry-preconditions.js', root), 'utf8')
  assert.match(schemaSrc, /from '\.\.\/commands\.js'/)
  assert.match(storageSrc, /from '\.\/shortcut-registry-schema\.js'/)
  assert.match(preSrc, /from '\.\.\/app-shortcuts\.js'/)
  assert.match(preSrc, /from '\.\/shortcut-registry-schema\.js'/)
  assert.doesNotMatch(preSrc, /createHash|mkdirSync|fingerprintApp/)
  assert.doesNotMatch(storageSrc, /classifyApp|checkShortcutPreconditions/)

  const facade = await import('../runtime/shortcut-registry-shared.js')
  const schema = await import('../runtime/shortcut-registry-schema.js')
  const storage = await import('../runtime/shortcut-registry-storage.js')
  const pre = await import('../runtime/shortcut-registry-preconditions.js')
  assert.deepEqual(Object.keys(schema).sort(), [
    'DEFAULT_REGISTRY_TTL_MS', 'MAX_ENTRIES_PER_APP', 'OVERRIDES_FILE', 'REGISTRY_FILE', 'REGISTRY_VERSION',
    'cleanChord', 'cleanIntentDisplay', 'cleanScannedChord', 'cleanUse', 'normalizeIntentKey',
  ])
  assert.deepEqual(Object.keys(storage).sort(), ['emptyData', 'emptyOverrides', 'fingerprintApp', 'writeJsonFile'])
  assert.deepEqual(Object.keys(pre), ['checkShortcutPreconditions'])
  assert.deepEqual(Object.keys(facade).sort(), [
    'DEFAULT_REGISTRY_TTL_MS', 'MAX_ENTRIES_PER_APP', 'OVERRIDES_FILE', 'REGISTRY_FILE', 'REGISTRY_VERSION',
    'checkShortcutPreconditions', 'cleanChord', 'cleanIntentDisplay', 'cleanScannedChord', 'cleanUse',
    'emptyData', 'emptyOverrides', 'fingerprintApp', 'normalizeIntentKey', 'writeJsonFile',
  ])
  for (const name of Object.keys(schema)) assert.equal(facade[name], schema[name], `facade should re-export schema ${name}`)
  for (const name of Object.keys(storage)) assert.equal(facade[name], storage[name], `facade should re-export storage ${name}`)
  assert.equal(facade.checkShortcutPreconditions, pre.checkShortcutPreconditions)

  assert.equal(schema.normalizeIntentKey(' Address_Bar。 '), 'address bar')
  assert.equal(schema.cleanIntentDisplay('Save As'), 'save as')
  assert.equal(schema.cleanIntentDisplay('保存'), '保存')
  assert.equal(schema.cleanChord(' Ctrl+S '), 'ctrl+s')
  assert.equal(schema.cleanChord('not valid'), '')
  assert.equal(schema.cleanScannedChord('Ctrl+Shift+Esc'), 'ctrl+shift+escape')
  assert.equal(schema.cleanUse(' 保存 文件 '), '保存 文件')
  assert.deepEqual(storage.emptyData(), { version: 1, savedAt: 0, apps: {} })
  assert.deepEqual(storage.emptyOverrides(), { version: 1, savedAt: 0, overrides: {} })
  const fp = storage.fingerprintApp(
    { process: 'notepad.exe', title: '笔记', exePath: 'C:\\nope.exe', version: '1' },
    { now: () => 123, fsImpl: { statSync: () => ({ size: 2, mtimeMs: 3.6 }) } },
  )
  assert.equal(fp.appKey, 'notepad:nope-exe')
  assert.equal(fp.fileSig, '2:4')
  assert.equal(fp.at, 123)
  assert.equal(fp.signature.length, 40)
  assert.deepEqual(
    pre.checkShortcutPreconditions({ intent: 'save', chord: 'ctrl+s', source: 'user' }, {}),
    { ok: true },
  )
  assert.equal(pre.checkShortcutPreconditions({ chord: 'ctrl+a' }, { field: { isPassword: true } }).code, 'PASSWORD_FIELD')
  assert.equal(pre.checkShortcutPreconditions({ chord: 'a' }, { field: { editable: true } }).code, 'FOCUS_TEXT')
  assert.equal(pre.checkShortcutPreconditions({ chord: 'meta+r', source: 'user' }, {}).code, 'DANGEROUS_CHORD')
  assert.equal(pre.checkShortcutPreconditions({ chord: 'meta+r', source: 'builtin' }, {}).warning, 'DANGEROUS_CHORD')
})

test('phase6 shortcut-cache-dynamic split separates entry/scan, merge and lifecycle behind one facade', async () => {
  const limits = {
    'runtime/shortcut-cache-dynamic.js': 15,
    'runtime/shortcut-cache-dynamic-entry.js': 85,
    'runtime/shortcut-cache-dynamic-merge.js': 60,
    'runtime/shortcut-cache-dynamic-lifecycle.js': 45,
  }
  for (const [rel, max] of Object.entries(limits)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    const file = fileURLToPath(new URL(rel, root))
    assert.ok(existsSync(file), `${rel} should exist`)
    assert.ok(readFileSync(file, 'utf8').split(/\r?\n/).length < max, `${rel} should stay under ${max} lines`)
  }
  const facadeSrc = readFileSync(new URL('runtime/shortcut-cache-dynamic.js', root), 'utf8')
  assert.match(facadeSrc, /from '\.\/shortcut-cache-dynamic-entry\.js'/)
  assert.match(facadeSrc, /from '\.\/shortcut-cache-dynamic-merge\.js'/)
  assert.match(facadeSrc, /from '\.\/shortcut-cache-dynamic-lifecycle\.js'/)
  assert.doesNotMatch(facadeSrc, /\b(get|mergeDynamic|runStarted|clear|dispose)\(/)
  const entrySrc = readFileSync(new URL('runtime/shortcut-cache-dynamic-entry.js', root), 'utf8')
  const mergeSrc = readFileSync(new URL('runtime/shortcut-cache-dynamic-merge.js', root), 'utf8')
  const lifeSrc = readFileSync(new URL('runtime/shortcut-cache-dynamic-lifecycle.js', root), 'utf8')
  assert.match(entrySrc, /from '\.\/shortcut-classify\.js'/)
  assert.doesNotMatch(entrySrc, /shortcut-normalize|MAX_DYNAMIC_SHORTCUTS|mergeDynamic\(/)
  assert.match(mergeSrc, /from '\.\/shortcut-normalize\.js'/)
  assert.match(mergeSrc, /from '\.\/shortcut-profiles\.js'/)
  assert.doesNotMatch(mergeSrc, /DYNAMIC_SCAN_RETRY_MS|beginDynamicScan\(/)
  assert.doesNotMatch(lifeSrc, /^import /m)

  const facade = await import('../runtime/shortcut-cache-dynamic.js')
  const entry = await import('../runtime/shortcut-cache-dynamic-entry.js')
  const merge = await import('../runtime/shortcut-cache-dynamic-merge.js')
  const life = await import('../runtime/shortcut-cache-dynamic-lifecycle.js')
  assert.deepEqual(Object.keys(facade), ['shortcutCacheDynamicMethods'])
  assert.deepEqual(Object.keys(entry), ['shortcutCacheDynamicEntryMethods'])
  assert.deepEqual(Object.keys(merge), ['shortcutCacheDynamicMergeMethods'])
  assert.deepEqual(Object.keys(life), ['shortcutCacheDynamicLifecycleMethods'])
  assert.deepEqual(Object.keys(entry.shortcutCacheDynamicEntryMethods), ['get', 'needsDynamicScan', 'beginDynamicScan', 'endDynamicScan'])
  assert.deepEqual(Object.keys(merge.shortcutCacheDynamicMergeMethods), ['mergeDynamic'])
  assert.deepEqual(Object.keys(life.shortcutCacheDynamicLifecycleMethods), ['runStarted', 'runEnded', 'clear', 'dispose'])
  assert.deepEqual(Object.keys(facade.shortcutCacheDynamicMethods), [
    'get', 'needsDynamicScan', 'beginDynamicScan', 'endDynamicScan', 'mergeDynamic',
    'runStarted', 'runEnded', 'clear', 'dispose',
  ])
  for (const name of Object.keys(entry.shortcutCacheDynamicEntryMethods)) assert.equal(facade.shortcutCacheDynamicMethods[name], entry.shortcutCacheDynamicEntryMethods[name])
  assert.equal(facade.shortcutCacheDynamicMethods.mergeDynamic, merge.shortcutCacheDynamicMergeMethods.mergeDynamic)
  for (const name of Object.keys(life.shortcutCacheDynamicLifecycleMethods)) assert.equal(facade.shortcutCacheDynamicMethods[name], life.shortcutCacheDynamicLifecycleMethods[name])

  const { AppShortcutCache } = await import('../app-shortcuts.js')
  const cache = new AppShortcutCache({ now: () => 1000 })
  const app = { title: '微信 - 聊天', exe: 'WeChat.exe' }
  const card = cache.get(app)
  assert.equal(card.category, 'chat')
  assert.equal(cache.needsDynamicScan(app), true)
  const req = cache.beginDynamicScan(app)
  assert.ok(req)
  assert.equal(cache.beginDynamicScan(app), null)
  const merged = cache.mergeDynamic(app, [{ keys: 'Ctrl+Q', use: '退出' }, { keys: 'Ctrl+Q', use: '重复' }], req)
  assert.equal(merged.dynamic.length, 1)
  assert.equal(merged.dynamic[0].keys, 'Ctrl+Q')
  assert.equal(cache.needsDynamicScan(app), false)
  cache.runStarted()
  assert.equal(cache.activeRuns, 1)
  cache.runEnded()
  assert.equal(cache.activeRuns, 0)
  assert.ok(cache.timer)
  cache.dispose()
  assert.equal(cache.disposed, true)
  assert.equal(cache.timer, null)
})

test('phase6 driver-host-process split moves child wiring into a focused helper module', async () => {
  const limits = { 'runtime/driver-host-process.js': 105, 'runtime/driver-host-process-wire.js': 65 }
  for (const [rel, max] of Object.entries(limits)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    const file = fileURLToPath(new URL(rel, root))
    assert.ok(existsSync(file), `${rel} should exist`)
    assert.ok(readFileSync(file, 'utf8').split(/\r?\n/).length < max, `${rel} should stay under ${max} lines`)
  }
  const processSrc = readFileSync(new URL('runtime/driver-host-process.js', root), 'utf8')
  const wireSrc = readFileSync(new URL('runtime/driver-host-process-wire.js', root), 'utf8')
  assert.match(processSrc, /from 'node:fs'/)
  assert.match(processSrc, /from '\.\/driver-launch\.js'/)
  assert.match(processSrc, /from '\.\/driver-host-process-wire\.js'/)
  assert.doesNotMatch(processSrc, /node:readline|node:string_decoder|child\.on\('error'|createInterface\(/)
  assert.match(wireSrc, /from 'node:readline'/)
  assert.match(wireSrc, /from 'node:string_decoder'/)
  assert.doesNotMatch(wireSrc, /resolveHostLaunch|mkdirSync|spawnImpl/)

  const processMod = await import('../runtime/driver-host-process.js')
  const wireMod = await import('../runtime/driver-host-process-wire.js')
  assert.deepEqual(Object.keys(processMod), ['driverHostProcessMethods'])
  assert.deepEqual(Object.keys(wireMod), ['wireHostProcess'])
  assert.deepEqual(Object.keys(processMod.driverHostProcessMethods), ['clearBorrowAbortTimer', 'cancelShortcutScan', 'start', 'stop'])

  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  const child = new EventEmitter()
  child.stdin = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdout = new PassThrough()
  const aborted = []
  const driver = {
    child, pending: new Map(), stderr: '', cancelled: false, cancelReason: null,
    abortHost(msg) { aborted.push(msg) },
  }
  wireMod.wireHostProcess(driver, child)
  const resolved = []
  const rejected = []
  driver.pending.set(1, { resolve: (v) => resolved.push(v), reject: (e) => rejected.push(e.message) })
  driver.pending.set(2, { resolve: () => {}, reject: (e) => rejected.push(e.message) })
  child.stdout.write('not json\n')
  child.stdout.write('{"id":1,"ok":true,"result":{"x":1}}\n')
  child.stdout.write('{"id":2,"ok":false,"error":"bad rpc"}\n')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(resolved, [{ x: 1 }])
  assert.deepEqual(rejected, ['bad rpc'])
  child.stderr.emit('data', Buffer.from('warn\n'))
  assert.equal(driver.stderr, 'warn\n')
  child.emit('error', Error('spawn failed'))
  assert.deepEqual(aborted, ['desktop helper error: spawn failed'])
  child.stdin.emit('error', Error('EPIPE'))
  assert.deepEqual(aborted, ['desktop helper error: spawn failed', 'desktop helper stdin error: EPIPE'])
  driver.pending.set(3, { resolve: () => {}, reject: (e) => rejected.push(e.message) })
  child.emit('exit', 2)
  assert.equal(driver.child, null)
  assert.equal(driver.cancelled, true)
  assert.match(driver.cancelReason, /^desktop helper exited \(2\) warn$/)
  assert.deepEqual(rejected, ['bad rpc', 'desktop helper exited (2) warn'])
  child.emit('exit', 9)
  assert.match(driver.cancelReason, /^desktop helper exited \(2\) warn$/)
})

test('phase6 fast-client-openai stream split moves SSE events and DSH chunk shaping into dedicated modules', async () => {
  const limits = {
    'runtime/fast-client-openai.js': 50,
    'runtime/fast-client-openai-events.js': 50,
    'runtime/fast-client-openai-stream.js': 85,
  }
  for (const [rel, max] of Object.entries(limits)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    const file = fileURLToPath(new URL(rel, root))
    assert.ok(existsSync(file), `${rel} should exist`)
    assert.ok(readFileSync(file, 'utf8').split(/\r?\n/).length < max, `${rel} should stay under ${max} lines`)
  }
  const mainSrc = readFileSync(new URL('runtime/fast-client-openai.js', root), 'utf8')
  const eventsSrc = readFileSync(new URL('runtime/fast-client-openai-events.js', root), 'utf8')
  const streamSrc = readFileSync(new URL('runtime/fast-client-openai-stream.js', root), 'utf8')
  assert.match(mainSrc, /yield\* streamOpenAIEvents\(this, payload\)/)
  assert.match(mainSrc, /yield\* streamOpenAIChunks\(this, payload\)/)
  assert.match(mainSrc, /from '\.\/fast-client-transport\.js'/)
  assert.doesNotMatch(mainSrc, /sseJson|openChatStream|createOpenAIToolState|FINISH_KINDS|retryWithDsh/)
  assert.match(eventsSrc, /from '\.\/fast-client-transport\.js'/)
  assert.match(eventsSrc, /from '\.\/fast-client-openai-tools\.js'/)
  assert.match(eventsSrc, /from '\.\/fast-client-openai-wire\.js'/)
  assert.match(eventsSrc, /export async function\* streamOpenAIEvents\(client,/)
  assert.doesNotMatch(eventsSrc, /FINISH_KINDS|block-start|tool-call-delta|retryWithDsh|from 'node:/)
  assert.match(streamSrc, /const FINISH_KINDS/)
  assert.match(streamSrc, /client\.events\(\{ messages, tools, signal, imageData \}\)/)
  assert.match(streamSrc, /export async function\* streamOpenAIChunks\(client,/)
  assert.doesNotMatch(streamSrc, /from 'node:|sseJson|openChatStream|createOpenAIToolState|bodyFor/)

  const main = await import('../runtime/fast-client-openai.js')
  const events = await import('../runtime/fast-client-openai-events.js')
  const stream = await import('../runtime/fast-client-openai-stream.js')
  assert.deepEqual(Object.keys(main), ['FastOpenAIClient'])
  assert.deepEqual(Object.keys(events), ['streamOpenAIEvents'])
  assert.deepEqual(Object.keys(stream), ['streamOpenAIChunks'])

  const runChunks = async (script, signal) => {
    const fake = {
      reasoningEffort: 'low',
      async *events() { for (const ev of script) yield ev },
    }
    const chunks = []
    const seen = { first: 0, error: null }
    try {
      for await (const chunk of stream.streamOpenAIChunks(fake, {
        reasoningEffort: 'high', messages: [], tools: [], signal, onFirstChunk: () => { seen.first += 1 },
      })) chunks.push(chunk)
    } catch (err) { seen.error = err }
    return { chunks, seen, reasoningEffort: fake.reasoningEffort }
  }

  const full = await runChunks([
    { type: 'reasoning', text: 'think' },
    { type: 'text', text: 'hi' },
    { type: 'usage', usage: { total_tokens: 2 } },
    { type: 'tool', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{}' },
    { type: 'finish', finishReason: 'stop' },
    { type: 'done' },
  ])
  assert.equal(full.seen.error, null)
  assert.equal(full.reasoningEffort, 'high')
  assert.equal(full.seen.first, 3)
  assert.deepEqual(full.chunks.map((c) => c.type), [
    'block-start', 'reasoning-delta', 'block-start', 'text-delta', 'usage',
    'block-start', 'tool-call-delta', 'finish',
  ])
  assert.equal(full.chunks[0].blockType, 'reasoning')
  assert.equal(full.chunks[2].blockType, 'text')
  assert.equal(full.chunks[5].index, 2)
  assert.equal(full.chunks[5].blockType, 'tool-call')
  assert.deepEqual(full.chunks[7].reason, { kind: 'tool-calls' })

  const unknown = await runChunks([
    { type: 'text', text: 'x' },
    { type: 'finish', finishReason: 'weird_reason' },
    { type: 'done' },
  ])
  assert.equal(unknown.seen.error, null)
  assert.deepEqual(unknown.chunks.at(-1), {
    type: 'finish',
    reason: { kind: 'error', failure: { message: 'Gateway stopped with finish_reason weird_reason' } },
  })

  const empty = await runChunks([{ type: 'done' }])
  assert.match(empty.seen.error.message, /ended without any content or finish reason/)
  assert.equal(empty.seen.error.retryWithDsh, true)

  const truncated = await runChunks([{ type: 'text', text: 'partial' }])
  assert.match(truncated.seen.error.message, /ended before finish_reason or \[DONE\]/)
  assert.equal(truncated.seen.error.retryWithDsh, false)

  const controller = new AbortController()
  controller.abort()
  const aborted = await runChunks([{ type: 'text', text: 'x' }, { type: 'finish', finishReason: 'stop' }], controller.signal)
  assert.equal(aborted.seen.error.name, 'AbortError')
  assert.equal(aborted.seen.error.retryWithDsh, false)

  const client = new main.FastOpenAIClient({ baseURL: 'http://127.0.0.1:1/', apiKey: 'k', model: 'm' })
  let overridden = 0
  client.events = async function* () {
    overridden += 1
    yield { type: 'text', text: 'hi' }
    yield { type: 'finish', finishReason: 'stop' }
  }
  const chunks = []
  for await (const chunk of client.stream({ messages: [], tools: [] })) chunks.push(chunk)
  assert.equal(overridden, 1)
  assert.deepEqual(chunks.map((c) => c.type), ['block-start', 'text-delta', 'finish'])
  assert.deepEqual(chunks[2].reason, { kind: 'stop' })
})

test('phase6 policy-identity split separates app pattern matching from host and secure-desktop guards', async () => {
  const limits = {
    'runtime/policy-identity.js': 12,
    'runtime/policy-identity-match.js': 120,
    'runtime/policy-identity-guard.js': 50,
  }
  for (const [rel, max] of Object.entries(limits)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    const file = fileURLToPath(new URL(rel, root))
    assert.ok(existsSync(file), `${rel} should exist`)
    assert.ok(readFileSync(file, 'utf8').split(/\r?\n/).length < max, `${rel} should stay under ${max} lines`)
  }
  const facadeSrc = readFileSync(new URL('runtime/policy-identity.js', root), 'utf8')
  const matchSrc = readFileSync(new URL('runtime/policy-identity-match.js', root), 'utf8')
  const guardSrc = readFileSync(new URL('runtime/policy-identity-guard.js', root), 'utf8')
  assert.match(facadeSrc, /from '\.\/policy-identity-match\.js'/)
  assert.match(facadeSrc, /from '\.\/policy-identity-guard\.js'/)
  assert.doesNotMatch(facadeSrc, /function |new Set|new Map|RegExp|from '\.\.\/commands\.js'/)
  assert.match(matchSrc, /from '\.\.\/commands\.js'/)
  assert.match(matchSrc, /export function details\(/)
  assert.match(matchSrc, /wildcardCache|patternTokenCache/)
  assert.doesNotMatch(matchSrc, /SECURE_EXES|HOST_EXES|secureWindowReason|isHostApp|policy-identity-guard/)
  assert.match(guardSrc, /from '\.\/policy-identity-match\.js'/)
  assert.match(guardSrc, /const SECURE_EXES/)
  assert.match(guardSrc, /const HOST_EXES/)
  assert.doesNotMatch(guardSrc, /wildcardCache|patternTokenCache|programAliases|matchesApp|from '\.\.\/commands\.js'/)

  const facade = await import('../runtime/policy-identity.js')
  const match = await import('../runtime/policy-identity-match.js')
  const guard = await import('../runtime/policy-identity-guard.js')
  assert.deepEqual(Object.keys(facade).sort(), [
    'URL_BROWSERS', 'appDisplayName', 'baseName', 'isHostApp', 'matchToken', 'matchesApp', 'patternTokens', 'programAliases', 'secureWindowReason',
  ])
  assert.deepEqual(Object.keys(match).sort(), [
    'URL_BROWSERS', 'appDisplayName', 'baseName', 'details', 'matchToken', 'matchesApp', 'patternTokens', 'programAliases',
  ])
  assert.deepEqual(Object.keys(guard).sort(), ['isHostApp', 'secureWindowReason'])
  for (const name of ['URL_BROWSERS', 'baseName', 'matchToken', 'programAliases', 'patternTokens', 'appDisplayName', 'matchesApp']) {
    assert.equal(facade[name], match[name])
  }
  assert.equal(facade.secureWindowReason, guard.secureWindowReason)
  assert.equal(facade.isHostApp, guard.isHostApp)

  assert.equal(facade.matchesApp('*.exe', { exe: 'chrome.exe' }), true)
  assert.equal(facade.matchesApp('chrome', { exe: 'chrome.exe' }), true)
  assert.equal(facade.matchesApp('chrome', { exe: 'wechat.exe', title: 'chrome' }), false)
  assert.equal(facade.matchesApp('豆包', { exe: 'Doubao.exe' }), true)
  assert.equal(facade.matchesApp('', { exe: 'chrome.exe' }), false)
  assert.ok(facade.patternTokens('notepad').includes('notepad.exe'))
  assert.deepEqual(facade.programAliases('没有这个alias'), [])
  assert.equal(facade.baseName('C:\\Apps\\Chrome.exe'), 'Chrome.exe')
  assert.equal(facade.appDisplayName({ exePath: 'C:\\Apps\\notepad.exe' }), 'notepad.exe')
  assert.equal(facade.URL_BROWSERS.length, 18)

  assert.match(facade.secureWindowReason({ exe: 'consent.exe' }), /protected system process "consent\.exe"/)
  assert.match(facade.secureWindowReason({ exe: 'app.exe', process: 'LogonUI.exe' }), /protected system process "LogonUI\.exe"/)
  assert.match(facade.secureWindowReason({ exe: 'app.exe', secureDesktop: true }), /secure desktop/)
  assert.match(facade.secureWindowReason({ exe: 'app.exe', desktop: 'Winlogon' }), /active input desktop is "Winlogon"/)
  assert.equal(facade.secureWindowReason({ exe: 'app.exe', desktopName: 'Default' }), '')
  assert.equal(facade.isHostApp({ exe: 'DeepSeek Harness.exe' }), true)
  assert.equal(facade.isHostApp({ exePath: 'C:\\DeepSeek Harness\\DeepSeek Harness.exe' }), true)
  assert.equal(facade.isHostApp({ title: 'DeepSeek Harness' }), true)
  assert.equal(facade.isHostApp({ exe: 'app.exe', title: 'DeepSeek Harness notes' }), false)
})

test('phase6 guard-pointer-policy split separates target-window policy, pointer assertions and observation bounds', async () => {
  const limits = {
    'runtime/guard-pointer-policy.js': 15,
    'runtime/guard-pointer-window.js': 62,
    'runtime/guard-pointer-assert.js': 52,
    'runtime/guard-pointer-observation.js': 64,
  }
  for (const [rel, max] of Object.entries(limits)) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    const file = fileURLToPath(new URL(rel, root))
    assert.ok(existsSync(file), `${rel} should exist`)
    assert.ok(readFileSync(file, 'utf8').split(/\r?\n/).length < max, `${rel} should stay under ${max} lines`)
  }
  const facadeSrc = readFileSync(new URL('runtime/guard-pointer-policy.js', root), 'utf8')
  const windowSrc = readFileSync(new URL('runtime/guard-pointer-window.js', root), 'utf8')
  const assertSrc = readFileSync(new URL('runtime/guard-pointer-assert.js', root), 'utf8')
  const obsSrc = readFileSync(new URL('runtime/guard-pointer-observation.js', root), 'utf8')
  assert.match(facadeSrc, /from '\.\/guard-pointer-window\.js'/)
  assert.match(facadeSrc, /from '\.\/guard-pointer-assert\.js'/)
  assert.match(facadeSrc, /from '\.\/guard-pointer-observation\.js'/)
  assert.doesNotMatch(facadeSrc, /staleObsError|async checkTargetWindowPolicy|async assertPointerTargets|async assertPointerWithinObservation/)
  assert.match(windowSrc, /from '\.\/guard-helpers\.js'/)
  assert.match(windowSrc, /export const guardPointerWindowMethods = \{/)
  assert.match(windowSrc, /async checkTargetWindowPolicy\(/)
  assert.doesNotMatch(windowSrc, /assertPointerTargets|assertPointerWithinObservation|pointerPointsForStep|windowAt/)
  assert.match(assertSrc, /from '\.\/guard-helpers\.js'/)
  assert.match(assertSrc, /export const guardPointerAssertMethods = \{/)
  assert.match(assertSrc, /async assertPointerTargets\(/)
  assert.doesNotMatch(assertSrc, /async checkTargetWindowPolicy\(|async assertPointerWithinObservation\(|guard-pointer-window/)
  assert.match(obsSrc, /from '\.\/guard-helpers\.js'/)
  assert.match(obsSrc, /export const guardPointerObservationMethods = \{/)
  assert.match(obsSrc, /async assertPointerWithinObservation\(/)
  assert.doesNotMatch(obsSrc, /async checkTargetWindowPolicy\(|async assertPointerTargets\(|guard-pointer-window/)

  const facade = await import('../runtime/guard-pointer-policy.js')
  const windowMod = await import('../runtime/guard-pointer-window.js')
  const assertMod = await import('../runtime/guard-pointer-assert.js')
  const obsMod = await import('../runtime/guard-pointer-observation.js')
  assert.deepEqual(Object.keys(facade), ['guardPointerPolicyMethods'])
  assert.deepEqual(Object.keys(windowMod), ['guardPointerWindowMethods'])
  assert.deepEqual(Object.keys(assertMod), ['guardPointerAssertMethods'])
  assert.deepEqual(Object.keys(obsMod), ['guardPointerObservationMethods'])
  const methods = facade.guardPointerPolicyMethods
  assert.deepEqual(Object.keys(methods), ['checkTargetWindowPolicy', 'assertPointerTargets', 'assertPointerWithinObservation'])
  assert.equal(methods.checkTargetWindowPolicy, windowMod.guardPointerWindowMethods.checkTargetWindowPolicy)
  assert.equal(methods.assertPointerTargets, assertMod.guardPointerAssertMethods.assertPointerTargets)
  assert.equal(methods.assertPointerWithinObservation, obsMod.guardPointerObservationMethods.assertPointerWithinObservation)

  const view = { x: 0, y: 0, width: 100, height: 100 }
  const makeCtx = (over = {}) => ({
    ...methods,
    view: () => view,
    pointerPointsForStep: (s) => s.action === 'drag' ? [[s.x, s.y], [s.w, s.h]] : s.action === 'scroll' ? [[500, 500]] : s.x != null ? [[s.x, s.y]] : [],
    pointerPx: (gx, gy) => ({ x: Math.floor(gx / 10), y: Math.floor(gy / 10) }),
    policyFor: () => ({ allow: true }),
    driver: {
      foreground: async () => ({ hwnd: 7 }),
      window: async ({ hwnd }) => ({ hwnd: Number(hwnd), title: 'Other' }),
    },
    ...over,
  })

  await assert.rejects(
    () => methods.checkTargetWindowPolicy.call(makeCtx(), '0', { action: 'click' }, 7),
    (e) => e.code === 'STALE_OBSERVATION' && /could not be mapped to a top-level window/.test(e.message),
  )
  let windowCalls = 0
  const sameCtx = makeCtx({ driver: { window: async () => { windowCalls += 1; return { hwnd: 7 } } } })
  assert.equal(await methods.checkTargetWindowPolicy.call(sameCtx, 7, { action: 'click' }, 7), undefined)
  assert.equal(windowCalls, 0)
  const cache = new Map()
  const askWindow = async () => { windowCalls += 1; return { hwnd: 9, title: 'Secret' } }
  const askCtx = makeCtx({ policyFor: () => ({ ask: true }), driver: { window: askWindow } })
  await assert.rejects(
    () => methods.checkTargetWindowPolicy.call(askCtx, 9, { action: 'click' }, 7, cache),
    (e) => e.code === 'APP_POLICY_BLOCKED' && /target window "Secret" requires approval/.test(e.message),
  )
  await assert.rejects(
    () => methods.checkTargetWindowPolicy.call(askCtx, 9, { action: 'click' }, 7, cache),
    (e) => e.code === 'APP_POLICY_BLOCKED',
  )
  assert.equal(windowCalls, 1, 'failed target check should be cached for the call')

  const hitCtx = makeCtx({
    driver: {
      foreground: async () => ({ hwnd: 7 }),
      windowAt: async () => ({ hwnd: 9 }),
      window: async ({ hwnd }) => ({ hwnd: Number(hwnd), title: 'Other' }),
    },
  })
  await assert.rejects(
    () => methods.assertPointerTargets.call(hitCtx, { action: 'click', x: -10, y: 500 }),
    /outside the current captured screen region/,
  )
  const ownerCtx = makeCtx({
    policyFor: (info) => Number(info.hwnd) === 20 ? { ask: true } : { allow: true },
  })
  await assert.rejects(
    () => methods.assertPointerTargets.call(ownerCtx, { action: 'setValue', item: { target: { window: '20' } } }),
    (e) => e.code === 'APP_POLICY_BLOCKED',
  )

  const obs = { window: 7, title: 'App', rect: [0, 0, 100, 100] }
  await assert.rejects(
    () => methods.assertPointerWithinObservation.call(makeCtx({ driver: { windowAt: async () => ({ hwnd: 7 }) } }), { action: 'click', x: 1000, y: 500 }, obs),
    /outside the current captured screen region/,
  )
  await assert.rejects(
    () => methods.assertPointerWithinObservation.call(makeCtx(), { action: 'click', x: 500, y: 500 }, { window: 7, title: 'App', rect: [0, 0, 10, 10] }),
    /outside the observed foreground window "App"/,
  )
  const hitAskCtx = makeCtx({
    policyFor: (info) => Number(info.hwnd) === 9 ? { ask: true } : { allow: true },
    driver: {
      foreground: async () => ({ hwnd: 7 }),
      windowAt: async () => ({ hwnd: 9 }),
      window: async ({ hwnd }) => ({ hwnd: Number(hwnd), title: 'Other' }),
    },
  })
  await assert.rejects(
    () => methods.assertPointerWithinObservation.call(hitAskCtx, { action: 'click', x: 500, y: 500 }, obs),
    (e) => e.code === 'APP_POLICY_BLOCKED',
  )
})

test('phase6 workflow-recorder focus split moves focus gate and call expectation finalization out of recorder', async () => {
  const recSrc = readFileSync(new URL('runtime/workflow-recorder.js', root), 'utf8')
  const focusSrc = readFileSync(new URL('runtime/workflow-record-focus.js', root), 'utf8')
  const expectSrc = readFileSync(new URL('runtime/workflow-record-expect.js', root), 'utf8')
  for (const rel of ['runtime/workflow-recorder.js', 'runtime/workflow-record-focus.js', 'runtime/workflow-record-expect.js']) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(recSrc.split(/\r?\n/).length < 115, 'workflow-recorder.js should keep trace orchestration only')
  assert.ok(focusSrc.split(/\r?\n/).length < 40, 'workflow-record-focus.js should stay a small focus gate')
  assert.ok(expectSrc.split(/\r?\n/).length < 80, 'workflow-record-expect.js should keep derivation and call finalization only')
  assert.match(recSrc, /import \{ finalizeRecordExpectations \} from '\.\/workflow-record-expect\.js'/)
  assert.match(recSrc, /import \{ focusFieldSensitive, selectorFromFocusField \} from '\.\/workflow-record-focus\.js'/)
  assert.doesNotMatch(recSrc, /from '\.\.\/policy\.js'/)
  assert.doesNotMatch(recSrc, /function finalizeRecordExpectations\(/)
  assert.doesNotMatch(expectSrc, /workflow-recorder/)
  assert.doesNotMatch(focusSrc, /workflow-recorder|workflow-record-expect|workflow-record-step/)

  const focus = await import('../runtime/workflow-record-focus.js')
  assert.deepEqual(Object.keys(focus).sort(), ['focusFieldSensitive', 'selectorFromFocusField'])
  assert.equal(focus.focusFieldSensitive({ focus: { field: { name: 'Password', role: 'edit' } } }), true)
  assert.equal(focus.focusFieldSensitive({ focus: { field: { name: 'Search', role: 'edit' } } }), false)
  assert.equal(focus.focusFieldSensitive(null), false)
  assert.deepEqual(
    focus.selectorFromFocusField({ name: '  Search   box ', role: ' EDIT ', automationId: ' searchBox ' }),
    { name: 'Search box', role: 'edit', automationId: 'searchBox' },
  )
  assert.deepEqual(
    focus.selectorFromFocusField({ name: 'Field', role: 'edit', automation_id: ' aid ' }),
    { name: 'Field', role: 'edit', automationId: 'aid' },
  )
  assert.equal(focus.selectorFromFocusField({ name: 'Password', role: 'edit' }), null)
  assert.equal(focus.selectorFromFocusField({ name: '   ', role: 'edit' }), null)
  assert.equal(focus.selectorFromFocusField(null), null)
  const capped = focus.selectorFromFocusField({ name: 'n'.repeat(140), role: 'R'.repeat(50), automationId: 'a'.repeat(140) })
  assert.equal(capped.name.length, 96)
  assert.equal(capped.role.length, 24)
  assert.equal(capped.automationId.length, 96)

  const expect = await import('../runtime/workflow-record-expect.js')
  assert.deepEqual(Object.keys(expect), ['deriveExpect', 'finalizeRecordExpectations'])
  const beforeObs = { title: 'Old', items: [] }
  const afterObs = { title: 'New', items: [] }
  const lastMeta = { action: 'type', step: { action: 'type', text: 'x' }, selector: null }
  const flags = { truncatedInCall: false, skippedSinceKept: false, stickySkippedLive: false }
  const steps = [{ action: 'click' }, { action: 'type' }]
  expect.finalizeRecordExpectations(steps, 0, lastMeta, beforeObs, afterObs, flags)
  assert.deepEqual(steps.map((s) => s.expect), [{ stable: true }, { title: 'New' }])
  const contaminated = [{ action: 'click' }, { action: 'type', expect: { title: 'Old' } }]
  expect.finalizeRecordExpectations(contaminated, 0, lastMeta, beforeObs, afterObs, { ...flags, skippedSinceKept: true })
  assert.deepEqual(contaminated[1].expect, { stable: true })
  const sticky = [{ action: 'click', expect: { title: 'Old' } }]
  expect.finalizeRecordExpectations(sticky, 0, lastMeta, beforeObs, afterObs, { ...flags, stickySkippedLive: true })
  assert.deepEqual(sticky[0].expect, { stable: true })
  const truncated = [{ action: 'click' }]
  expect.finalizeRecordExpectations(truncated, 0, lastMeta, beforeObs, afterObs, { ...flags, truncatedInCall: true })
  assert.deepEqual(truncated[0].expect, { stable: true })
  const tail = [{ action: 'click' }, { action: 'type' }]
  expect.finalizeRecordExpectations(tail, 1, lastMeta, beforeObs, afterObs, flags)
  assert.equal('expect' in tail[0], false)
  assert.deepEqual(tail[1].expect, { title: 'New' })

  const recorder = await import('../runtime/workflow-recorder.js')
  const rec = new recorder.WorkflowRecorder({ name: 'focus flow' })
  rec.addCall({
    trace: [{ action: 'type', step: { action: 'type', text: 'hello' }, focus: { name: 'Search', role: 'edit' } }],
    beforeObs,
    afterObs,
  })
  const draft = rec.build()
  assert.deepEqual(draft.steps[0].selector, { name: 'Search', role: 'edit' })
  assert.deepEqual(draft.steps[0].expect, { title: 'New' })
  const blocked = new recorder.WorkflowRecorder()
  blocked.addCall({ trace: [{ action: 'type', step: { action: 'type', text: 'secret' }, focus: { name: 'Password', role: 'edit' } }] })
  assert.equal(blocked.build(), null)
})

test('phase6 stream-hedge candidates split isolates route opening and first-chunk leg racing', async () => {
  const mainSrc = readFileSync(new URL('runtime/stream-hedge.js', root), 'utf8')
  const candidatesSrc = readFileSync(new URL('runtime/stream-hedge-candidates.js', root), 'utf8')
  const raceSrc = readFileSync(new URL('runtime/stream-hedge-race.js', root), 'utf8')
  assert.ok(mainSrc.split(/\r?\n/).length < 100, 'stream-hedge.js should keep stalled-primary flow and final drain only')
  assert.ok(candidatesSrc.split(/\r?\n/).length < 60, 'stream-hedge-candidates.js should keep candidate list and opener only')
  assert.ok(raceSrc.split(/\r?\n/).length < 70, 'stream-hedge-race.js should keep the first-chunk race loop only')
  assert.doesNotMatch(mainSrc, /function createHedgeOpener\(|function\* raceHedgeLegs\(|const openNext = \(\) =>/)
  assert.doesNotMatch(mainSrc, /const candidates = Array\.isArray/)
  assert.doesNotMatch(candidatesSrc, /raceHedgeLegs|hedgedStream|runtime\.advance/)
  assert.doesNotMatch(raceSrc, /createHedgeOpener|hedgeCandidates|hedgedStream/)

  const candidatesMod = await import('../runtime/stream-hedge-candidates.js')
  const raceMod = await import('../runtime/stream-hedge-race.js')
  const alt = { provider: 'alt', model: 'a' }
  const alt2 = { provider: 'alt', model: 'b' }
  assert.deepEqual(candidatesMod.hedgeCandidates(null, null), [])
  assert.deepEqual(candidatesMod.hedgeCandidates(alt, null), [alt])
  assert.deepEqual(candidatesMod.hedgeCandidates(alt, []), [alt])
  assert.deepEqual(candidatesMod.hedgeCandidates(alt, [alt2, null, false, alt]), [alt2, alt])
  assert.deepEqual(candidatesMod.hedgeCandidates(alt, [null]), [])

  const opened = []
  const hedges = []
  const errors = []
  const runtime = {
    open(cand, kind) {
      if (cand.failOpen) throw new Error(`open failed ${cand.provider}`)
      opened.push(`${cand.provider}/${cand.model}:${kind}`)
      return { name: `${cand.provider}/${cand.model}`, kind, provider: cand.provider, model: cand.model }
    },
  }
  const primary = { provider: 'p', model: 'm' }
  const first = { name: 'p/m', kind: 'primary' }
  const openNext = candidatesMod.createHedgeOpener({
    runtime, primary, candidates: [alt, alt2], first, hedgeMs: 12,
    onHedge: (info) => hedges.push(info),
    onHedgeError: (info) => errors.push(info),
  })
  assert.equal(openNext.hasMore(), true)
  assert.equal(openNext().name, 'alt/a')
  assert.equal(openNext.hasMore(), true)
  assert.equal(openNext().name, 'alt/b')
  assert.equal(openNext.hasMore(), false)
  assert.equal(openNext(), null)
  assert.deepEqual(opened, ['alt/a:alternate', 'alt/b:alternate'])
  assert.deepEqual(hedges, [
    { afterMs: 12, primary: 'p/m', hedge: 'alt/a', kind: 'alternate' },
    { afterMs: 12, primary: 'p/m', hedge: 'alt/b', kind: 'alternate' },
  ])
  assert.deepEqual(errors, [])

  const retryOpener = candidatesMod.createHedgeOpener({
    runtime, primary, candidates: [], first, hedgeMs: 12,
    onHedge: () => { throw new Error('ignored') },
  })
  assert.equal(retryOpener.hasMore(), false)
  assert.equal(retryOpener().kind, 'retry')
  assert.equal(retryOpener().kind, 'retry')

  const badOpener = candidatesMod.createHedgeOpener({
    runtime, primary, candidates: [{ provider: 'bad', model: 'x', failOpen: true }, alt], first, hedgeMs: 5,
    onHedge: () => { throw new Error('ignored') },
    onHedgeError: (info) => { errors.push(info); throw new Error('ignored too') },
  })
  const picked = badOpener()
  assert.equal(picked.name, 'alt/a')
  assert.deepEqual(errors.at(-1), { name: 'bad/x', provider: 'bad', model: 'x', error: 'open failed bad' })
  const failedPrimary = { provider: 'no', model: 'route', failOpen: true }
  const deadOpener = candidatesMod.createHedgeOpener({ runtime, primary: failedPrimary, candidates: [], first, hedgeMs: 5 })
  assert.equal(deadOpener(), null)

  const firstEntry = { name: 'p/m', kind: 'primary' }
  const secondEntry = { name: 'alt/a', kind: 'alternate' }
  const closed = []
  const never = new Promise(() => {})
  const raceRuntime = {
    advance(entry) {
      return entry === secondEntry
        ? Promise.resolve({ entry, value: 'chunk', done: false, error: null })
        : never
    },
    close(entry) { if (entry) closed.push(entry.name) },
    wait(promise) { return promise },
    throwIfAborted() {},
  }
  const opener = () => secondEntry
  opener.hasMore = () => false
  const iter = raceMod.raceHedgeLegs({
    runtime: raceRuntime, first: firstEntry, second: secondEntry, firstPending: never,
    openNext: opener, onHedgeError: null,
  })
  const step1 = await iter.next()
  assert.deepEqual(step1, { value: 'chunk', done: false })
  const step2 = await iter.next()
  assert.deepEqual(step2, { value: secondEntry, done: true })
  assert.deepEqual(closed, ['p/m'])

  const emptyEntryA = { name: 'p/m', kind: 'primary' }
  const emptyEntryB = { name: 'alt/a', kind: 'alternate' }
  const emptyRuntime = {
    advance: (entry) => Promise.resolve({ entry, value: null, done: true, error: null }),
    close() {},
    wait: (promise) => promise,
    throwIfAborted() {},
  }
  const emptyOpener = () => emptyEntryB
  emptyOpener.hasMore = () => false
  const emptyIter = raceMod.raceHedgeLegs({
    runtime: emptyRuntime, first: emptyEntryA, second: emptyEntryB, firstPending: Promise.resolve({ entry: emptyEntryA, value: null, done: true, error: null }),
    openNext: emptyOpener, onHedgeError: null,
  })
  assert.deepEqual(await emptyIter.next(), { value: null, done: true })
})

test('phase6 guard-batch-reflect split isolates streak state and pure evidence comparison', async () => {
  const reflectSrc = readFileSync(new URL('runtime/guard-batch-reflect.js', root), 'utf8')
  const streakSrc = readFileSync(new URL('runtime/guard-batch-streak.js', root), 'utf8')
  const evidenceSrc = readFileSync(new URL('runtime/guard-batch-evidence.js', root), 'utf8')
  assert.ok(reflectSrc.split(/\r?\n/).length < 100, 'guard-batch-reflect.js should keep only the reflectBatch flow')
  assert.ok(streakSrc.split(/\r?\n/).length < 30, 'guard-batch-streak.js should keep only no-change streak state')
  assert.ok(evidenceSrc.split(/\r?\n/).length < 70, 'guard-batch-evidence.js should keep only pure evidence helpers')
  assert.match(reflectSrc, /import \{ buildBatchEvidence, classifyBatchChange, compareBatchEvidence \} from '\.\/guard-batch-evidence\.js'/)
  assert.match(reflectSrc, /import \{ guardBatchStreakMethods \} from '\.\/guard-batch-streak\.js'/)
  assert.match(reflectSrc, /\.\.\.guardBatchStreakMethods/)
  assert.doesNotMatch(reflectSrc, /const beforeKeys|const afterKeys|const added =|const removed =|const hwndChanged =|const classification = dialog\.appeared/)
  assert.doesNotMatch(reflectSrc, /^  noteProgress\(sig/m)
  assert.doesNotMatch(reflectSrc, /^  recordNoChange\(sig/m)
  assert.doesNotMatch(streakSrc, /reflectBatch|compareBatchEvidence|classifyBatchChange|buildBatchEvidence/)
  assert.doesNotMatch(evidenceSrc, /guard-batch-reflect|guard-batch-streak|this\./)
  assert.doesNotMatch(evidenceSrc, /from '\.\/guard-batch-/)

  const reflect = await import('../runtime/guard-batch-reflect.js')
  const streak = await import('../runtime/guard-batch-streak.js')
  const evidence = await import('../runtime/guard-batch-evidence.js')
  assert.deepEqual(Object.keys(reflect), ['guardBatchReflectMethods'])
  assert.deepEqual(Object.keys(streak), ['guardBatchStreakMethods'])
  assert.deepEqual(Object.keys(evidence).sort(), ['buildBatchEvidence', 'classifyBatchChange', 'compareBatchEvidence'])
  assert.deepEqual(Object.keys(streak.guardBatchStreakMethods), ['noteProgress', 'recordNoChange'])
  assert.deepEqual(Object.keys(reflect.guardBatchReflectMethods), ['noteProgress', 'recordNoChange', 'reflectBatch'])

  const fg = (over = {}) => ({ hwnd: 1, process: 'app.exe', title: 'Doc', ...over })
  const before = {
    uiaHash: 'h1', uiaCount: 4,
    controls: [{ role: 'button', name: 'OK' }, { role: 'edit', name: 'Search' }, { role: 'button', name: 'Old' }],
    focus: { id: 'e1', name: 'Search', rect: [1, 1, 10, 10] }, fg: fg(),
  }
  const after = {
    uiaHash: 'h2', uiaCount: 6,
    controls: [
      { role: 'button', name: 'OK' }, { role: 'edit', name: 'Search' }, { role: 'button', name: 'New1' },
      { role: 'button', name: '' }, { role: 'link', name: 'New2' }, { role: 'link', name: 'New3' },
    ],
    focus: { id: 'e2', name: 'Name', rect: [2, 2, 4, 4] }, fg: fg({ title: 'New' }),
  }
  const changes = evidence.compareBatchEvidence(before, after)
  assert.deepEqual(changes, {
    uiaChanged: true, added: ['New1', 'New2', 'New3'], removed: ['Old'],
    focusChanged: true, hwndChanged: false, titleChanged: true,
  })
  const oldMany = { ...before, controls: Array.from({ length: 8 }, (_, i) => ({ role: 'button', name: `O${i}` })) }
  const newMany = { ...after, controls: Array.from({ length: 8 }, (_, i) => ({ role: 'button', name: `N${i}` })) }
  const many = evidence.compareBatchEvidence(oldMany, newMany)
  assert.equal(many.added.length, 6)
  assert.equal(many.removed.length, 6)
  assert.equal(evidence.compareBatchEvidence(before, { ...after, fg: fg({ hwnd: 2 }) }).hwndChanged, true)
  assert.equal(evidence.compareBatchEvidence(before, { ...after, fg: fg({ process: 'other.exe' }) }).hwndChanged, true)

  const quiet = { pixelChanged: false, pixelAvailable: true }
  const sameChanges = { uiaChanged: false, focusChanged: false, hwndChanged: false, titleChanged: false }
  const noDialog = { appeared: false }
  assert.equal(evidence.classifyBatchChange(quiet, sameChanges, noDialog), 'NoVisibleChange')
  assert.equal(evidence.classifyBatchChange({ pixelChanged: false, pixelAvailable: false }, sameChanges, noDialog), 'Changed')
  assert.equal(evidence.classifyBatchChange({ pixelChanged: true, pixelAvailable: true }, sameChanges, noDialog), 'Changed')
  for (const key of ['uiaChanged', 'focusChanged', 'titleChanged']) {
    assert.equal(evidence.classifyBatchChange(quiet, { ...sameChanges, [key]: true }, noDialog), 'Changed')
  }
  assert.equal(evidence.classifyBatchChange(quiet, { ...sameChanges, hwndChanged: true }, noDialog), 'WindowChanged')
  assert.equal(evidence.classifyBatchChange(quiet, { ...sameChanges, hwndChanged: true }, { appeared: true }), 'BlockedByDialog')

  const pixel = { changed: 1, total: 3, ratio: 0.123456789, pixelChanged: true, targetChanged: true, targetRect: { x: 1 } }
  const dialog = { appeared: false, native: false, title: 'Doc', added: [] }
  const built = evidence.buildBatchEvidence(before, after, pixel, changes, dialog)
  assert.deepEqual(built.pixel, {
    changed: 1, total: 3, ratio: 0.123457, pixelChanged: true, targetChanged: true, targetRect: { x: 1 },
  })
  assert.deepEqual(built.uia, {
    beforeHash: 'h1', afterHash: 'h2', changed: true, beforeCount: 4, afterCount: 6,
    added: ['New1', 'New2', 'New3'], removed: ['Old'],
  })
  assert.deepEqual(built.foreground, {
    beforeHwnd: 1, afterHwnd: 1, changed: false, titleChanged: true, beforeTitle: 'Doc', afterTitle: 'New',
  })
  assert.deepEqual(built.focus, { before: before.focus, after: after.focus, changed: true })
  assert.equal(built.dialog, dialog)

  const streakCtx = {
    attempts: new Map([['a', { count: 1, at: 10 }], ['b', { count: 2, at: 10 }]]),
    reflection: { noChangeStreak: 3, lastNoChangeAt: 50 }, now: () => 1000,
  }
  streak.guardBatchStreakMethods.noteProgress.call(streakCtx, 'a')
  assert.equal(streakCtx.attempts.has('a'), false)
  assert.equal(streakCtx.attempts.has('b'), true)
  assert.deepEqual(streakCtx.reflection, { noChangeStreak: 0, lastNoChangeAt: 0 })
  const streakCtx2 = { attempts: new Map(), reflection: { noChangeStreak: 0, lastNoChangeAt: 0 }, now: () => 1000 }
  assert.deepEqual(streak.guardBatchStreakMethods.recordNoChange.call(streakCtx2, 'a'), { sameCount: 1, streak: 1 })
  assert.deepEqual(streak.guardBatchStreakMethods.recordNoChange.call(streakCtx2, 'a'), { sameCount: 2, streak: 2 })
  streakCtx2.now = () => 31001
  assert.deepEqual(streak.guardBatchStreakMethods.recordNoChange.call(streakCtx2, 'a'), { sameCount: 1, streak: 1 })

  const methods = reflect.guardBatchReflectMethods
  const base = { uiaHash: 'h1', uiaCount: 2, controls: [], focus: null, fg: fg(), obsId: 'o1' }
  const ctx = {
    ...methods, attempts: new Map(), reflection: { noChangeStreak: 0, lastNoChangeAt: 0 }, unverified: false,
    now: () => 1000, batchSignature: () => 'sig',
    diffBatchState: async () => ({ changed: 0, total: 100, ratio: 0, pixelAvailable: true, pixelChanged: false, targetChanged: null, targetRect: null }),
    dialogOf: () => ({ appeared: false, native: false, title: 'Doc', added: [] }),
  }
  const one = await methods.reflectBatch.call(ctx, base, { ...base, obsId: 'o2' }, [{ action: 'click' }])
  assert.equal(one.classification, 'NoVisibleChange')
  assert.equal(one.action, 'ObserveAgain')
  assert.equal(one.noChangeStreak, 1)
  assert.equal(ctx.unverified, true)
  const two = await methods.reflectBatch.call(ctx, base, { ...base, obsId: 'o3' }, [{ action: 'click' }])
  assert.equal(two.action, 'SwitchStrategy')
  assert.equal(two.sameActionCount, 2)
  assert.equal(two.stop, false)
  const three = await methods.reflectBatch.call(ctx, base, { ...base, obsId: 'o4' }, [{ action: 'click' }])
  assert.equal(three.action, 'PauseForHuman')
  assert.equal(three.pause, true)
  assert.equal(three.stop, true)
  assert.equal(three.noChangeStreak, 3)
  ctx.diffBatchState = async () => ({ changed: 1, total: 4, ratio: 0.25, pixelAvailable: true, pixelChanged: true, targetChanged: null, targetRect: null })
  const changed = await methods.reflectBatch.call(ctx, base, { ...base, obsId: 'o5' }, [{ action: 'click' }])
  assert.equal(changed.classification, 'Changed')
  assert.equal(changed.action, 'Continue')
  assert.equal(changed.noChangeStreak, 3)
  assert.equal(changed.reflection.noChangeStreak, 3)
  assert.equal(ctx.reflection.noChangeStreak, 0)
  assert.equal(changed.reflection.evidence.pixel.ratio, 0.25)
  assert.equal(ctx.attempts.has('sig'), false)
  assert.equal(ctx.unverified, false)

  const { Guard } = await import('../guard.js')
  for (const name of Object.keys(methods)) {
    assert.equal(typeof Guard.prototype[name], 'function', `Guard should keep ${name}`)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Guard.prototype, name), false)
  }
})

test('phase6 guard-actions-preflight split isolates approval and recheck helpers', async () => {
  const preflightSrc = readFileSync(new URL('runtime/guard-actions-preflight.js', root), 'utf8')
  const approvalSrc = readFileSync(new URL('runtime/guard-actions-preflight-approval.js', root), 'utf8')
  const recheckSrc = readFileSync(new URL('runtime/guard-actions-preflight-recheck.js', root), 'utf8')
  assert.ok(preflightSrc.split(/\r?\n/).length < 100, 'guard-actions-preflight.js should only wire preflight')
  assert.ok(approvalSrc.split(/\r?\n/).length < 70, 'approval helper should stay focused')
  assert.ok(recheckSrc.split(/\r?\n/).length < 60, 'recheck helper should stay focused')
  assert.doesNotMatch(preflightSrc, /node:timers\/promises|\.\.\/policy\.js|\bNUMBERS_TTL\b|\bisSafePasswordKey\b/)
  assert.match(approvalSrc, /export function snapshotReviewedTarget/)
  assert.match(approvalSrc, /export function approvalRequest/)
  assert.match(approvalSrc, /export function assertApprovalOutcome/)
  assert.match(approvalSrc, /export async function restoreAfterApproval/)
  assert.doesNotMatch(approvalSrc, /guard-actions-preflight|verifyObservation|sameFocusField/)
  assert.match(recheckSrc, /from '\.\.\/policy\.js'/)
  assert.match(recheckSrc, /NUMBERS_TTL/)
  assert.doesNotMatch(recheckSrc, /node:timers|approvalRequest|restoreAfterApproval|snapshotReviewedTarget/)
  const windowApprovalSrc = readFileSync(new URL('runtime/guard-window-approval.js', root), 'utf8')
  const windowEngineSrc = readFileSync(new URL('runtime/engine-perform-window.js', root), 'utf8')
  assert.match(windowApprovalSrc, /export async function approveWindowTarget/)
  assert.match(windowApprovalSrc, /approvalRequest|assertApprovalOutcome/)
  assert.match(windowEngineSrc, /from '\.\/guard-window-approval\.js'/)
  assert.match(windowEngineSrc, /decision\.ask === true/)

  const preflight = await import('../runtime/guard-actions-preflight.js')
  const approval = await import('../runtime/guard-actions-preflight-approval.js')
  const recheck = await import('../runtime/guard-actions-preflight-recheck.js')
  assert.deepEqual(Object.keys(preflight), ['guardActionPreflightMethods'])
  assert.deepEqual(Object.keys(preflight.guardActionPreflightMethods), ['before'])
  assert.deepEqual(Object.keys(approval).sort(), ['approvalRequest', 'assertApprovalOutcome', 'restoreAfterApproval', 'snapshotReviewedTarget'])
  assert.deepEqual(Object.keys(recheck).sort(), ['recheckFocusAfterApproval', 'recheckObservationAfterApproval'])

  const fg = { hwnd: 1, title: 'App', rect: [0, 0, 10, 10], pid: 9 }
  const field = { name: 'Editor', rect: [1, 2, 3, 4] }
  const focus = { hwnd: 1, field }
  const snap = approval.snapshotReviewedTarget(fg, focus)
  assert.notEqual(snap.reviewedFg, fg)
  assert.notEqual(snap.reviewedFg.rect, fg.rect)
  assert.notEqual(snap.reviewedFocusField.rect, field.rect)
  assert.equal(snap.reviewedFocus, focus)
  assert.equal(snap.reviewedFocusHwnd, 1)
  fg.title = 'MUTATED'; fg.rect.push(99); field.name = 'MUTATED'; field.rect.push(77)
  assert.equal(snap.reviewedFg.title, 'App')
  assert.deepEqual(snap.reviewedFg.rect, [0, 0, 10, 10])
  assert.equal(snap.reviewedFocusField.name, 'Editor')
  assert.deepEqual(snap.reviewedFocusField.rect, [1, 2, 3, 4])
  const bare = approval.snapshotReviewedTarget({ hwnd: 2, rect: 'keep' }, null)
  assert.equal(bare.reviewedFg.rect, 'keep')
  assert.equal(bare.reviewedFocus, null)
  assert.equal(bare.reviewedFocusHwnd, undefined)
  assert.equal(bare.reviewedFocusField, null)

  const reviewed = { title: 'T', process: 'P', exe: 'E', exePath: 'EP', pid: 7, hwnd: 5, rect: [1] }
  const baseReq = approval.approvalRequest({ step: { action: 'click', effect: 'pay' }, item: { name: 'X' }, kind: '', policy: { mode: 'matters', ask: true }, mutating: true, reviewedFg: reviewed })
  assert.equal(baseReq.kind, 'app-policy')
  assert.equal(baseReq.policy, 'matters')
  assert.equal(baseReq.policyAsk, true)
  assert.equal(baseReq.mutating, true)
  assert.deepEqual(baseReq.app, { title: 'T', process: 'P', exe: 'E', exePath: 'EP', pid: 7 })
  assert.deepEqual(baseReq.item, { name: 'X' })
  const effectReq = approval.approvalRequest({ step: { action: 'click', effect: 'pay' }, item: null, kind: '', policy: { mode: 'all', ask: false }, mutating: false, reviewedFg: reviewed })
  assert.equal(effectReq.kind, 'pay')
  assert.equal(effectReq.policyAsk, false)
  const truthyPolicyReq = approval.approvalRequest({ step: { action: 'click', effect: 'pay' }, item: null, kind: '', policy: { mode: 'all', ask: 'yes' }, mutating: false, reviewedFg: reviewed })
  assert.equal(truthyPolicyReq.kind, 'app-policy')
  assert.equal(truthyPolicyReq.policyAsk, false)
  const actionReq = approval.approvalRequest({ step: { action: 'click' }, item: null, kind: null, policy: { mode: 'never', ask: false }, mutating: false, reviewedFg: reviewed })
  assert.equal(actionReq.kind, 'action')
  const noneEffectReq = approval.approvalRequest({ step: { action: 'click', effect: 'none' }, item: null, kind: null, policy: { mode: 'never', ask: false }, mutating: false, reviewedFg: reviewed })
  assert.equal(noneEffectReq.kind, 'none')
  const explicitReq = approval.approvalRequest({ step: { action: 'click', effect: 'pay' }, item: null, kind: 'delete', policy: { mode: 'all', ask: false }, mutating: false, reviewedFg: reviewed })
  assert.equal(explicitReq.kind, 'delete')

  for (const bad of ['denied', 'rejected', 'cancelled', 'timeout']) {
    assert.throws(() => approval.assertApprovalOutcome(bad), (e) => e.message === 'Action cancelled')
  }
  assert.doesNotThrow(() => approval.assertApprovalOutcome('allowed'))
  assert.doesNotThrow(() => approval.assertApprovalOutcome('allowed-once'))
  for (const bad of ['unavailable', '', null, undefined, 'other']) {
    assert.throws(() => approval.assertApprovalOutcome(bad), (e) => e.message === 'Approval unavailable, so the action was skipped.')
  }

  const restoreCalls = []
  let activated = null
  const okGuard = {
    lastOwnAt: 1, ownCursor: 'old', ownCursorAt: 2, now: () => 1234,
    driver: {
      activate: async (hwnd) => { activated = hwnd; restoreCalls.push('activate') },
      foreground: async () => { restoreCalls.push('foreground'); return { hwnd: 5, title: 'Back' } },
    },
    sameApprovedWindow: (approved, back) => {
      restoreCalls.push('same')
      return approved === reviewed && back.hwnd === 5
    },
  }
  const back = await approval.restoreAfterApproval(okGuard, reviewed)
  assert.deepEqual(back, { hwnd: 5, title: 'Back' })
  assert.equal(activated, 5)
  assert.deepEqual(restoreCalls, ['activate', 'foreground', 'same'])
  assert.equal(okGuard.lastOwnAt, 1234)
  assert.equal(okGuard.ownCursor, null)
  assert.equal(okGuard.ownCursorAt, 1234)
  await assert.rejects(
    () => approval.restoreAfterApproval({ ...okGuard, sameApprovedWindow: () => false }, reviewed),
    /The active window changed while the approval panel was open; nothing was executed\. Ask for a fresh screenshot\./,
  )
  await assert.rejects(
    () => approval.restoreAfterApproval({ ...okGuard, driver: { foreground: async () => { throw Error('boom') } } }, reviewed),
    /Could not verify the active window after the approval panel closed; nothing was executed\. Ask for a fresh screenshot\./,
  )
  await assert.rejects(
    () => approval.restoreAfterApproval({
      ...okGuard,
      driver: { foreground: async () => { throw Error('The active window changed while the approval panel was open; raw') } },
    }, reviewed),
    (e) => e.message === 'The active window changed while the approval panel was open; raw',
  )
  const noActivate = {
    lastOwnAt: 0, ownCursor: null, ownCursorAt: 0, now: () => 55,
    driver: { foreground: async () => ({ hwnd: 5 }) },
    sameApprovedWindow: () => true,
  }
  assert.deepEqual(await approval.restoreAfterApproval(noActivate, reviewed), { hwnd: 5 })
  assert.equal(noActivate.lastOwnAt, 55)

  const { NUMBERS_TTL } = await import('../runtime/guard-helpers.js')
  const obsCalls = []
  const checkFn = () => {}
  const obsGuard = {
    observation: { id: 'o1', at: 1 },
    verifyObservation: async (obs, opts) => { obsCalls.push({ obs, opts }); return { fg: { hwnd: 7, title: 'Observed' } } },
  }
  assert.equal(await recheck.recheckObservationAfterApproval({ observation: null, verifyObservation: async () => { throw Error('should not run') } }, { action: 'click' }, { check: checkFn, allowTitleChange: false }), null)
  assert.equal(await recheck.recheckObservationAfterApproval(obsGuard, { action: 'open' }, { check: checkFn, allowTitleChange: true }), null)
  assert.equal(obsCalls.length, 0)
  assert.deepEqual(await recheck.recheckObservationAfterApproval(obsGuard, { action: 'click', number: null, item: { number: null } }, { check: checkFn, allowTitleChange: true }), { hwnd: 7, title: 'Observed' })
  assert.equal(obsCalls.length, 1)
  assert.equal(obsCalls[0].obs, obsGuard.observation)
  assert.equal(obsCalls[0].opts.check, checkFn)
  assert.equal(obsCalls[0].opts.allowTitleChange, true)
  assert.equal(obsCalls[0].opts.ttlMs, null)
  await recheck.recheckObservationAfterApproval(obsGuard, { action: 'click', number: 3, item: { number: 3 } }, { check: checkFn, allowTitleChange: false })
  assert.equal(obsCalls[1].opts.ttlMs, NUMBERS_TTL)
  await recheck.recheckObservationAfterApproval(obsGuard, { action: 'click', number: 3, item: { number: 4 } }, { check: checkFn, allowTitleChange: false })
  assert.equal(obsCalls[2].opts.ttlMs, null)
  await recheck.recheckObservationAfterApproval(obsGuard, { action: 'click', number: 3, item: null }, { check: checkFn, allowTitleChange: false })
  assert.equal(obsCalls[3].opts.ttlMs, null)
  assert.equal(await recheck.recheckObservationAfterApproval({ observation: { id: 'o1' }, verifyObservation: async () => ({ ok: true }) }, { action: 'click' }, { check: checkFn, allowTitleChange: false }), null)
  assert.equal(await recheck.recheckObservationAfterApproval({ observation: { id: 'o1' }, verifyObservation: async () => null }, { action: 'click' }, { check: checkFn, allowTitleChange: false }), null)

  const baseField = { name: 'Editor' }
  let nextFocus = null
  let sameFieldResult = true
  let sameFieldCalls = 0
  let assertCalls = 0
  let probeThrows = false
  const focusCalls = []
  const focusCtx = {
    driver: { focus: async () => { focusCalls.push('focus'); if (probeThrows) throw Error('probe'); return nextFocus } },
    sanitizeFocus: (f) => { focusCalls.push('sanitize'); return { ...f, field: { ...f.field, sanitized: true } } },
    assertSensitiveInput: (step, f) => {
      focusCalls.push('assert')
      assertCalls++
      if (f.field?.sensitive) { const e = Error('Sensitive input refused'); e.code = 'SENSITIVE_FIELD_REFUSED'; throw e }
    },
    sameFocusField: () => { sameFieldCalls++; return sameFieldResult },
  }
  const resetFocusCtx = (f, same = true) => {
    nextFocus = f; sameFieldResult = same; sameFieldCalls = 0; assertCalls = 0; probeThrows = false; focusCalls.length = 0
  }
  const keyOpts = (reviewedFocus = { hwnd: '1', field: baseField }, hwnd = '1') => ({
    browserTyped: false, reviewedFocus, reviewedFocusHwnd: hwnd, reviewedFocusField: baseField, focusInfo: 'prior',
  })
  const existingFocus = { hwnd: '1' }
  resetFocusCtx({ hwnd: '1', field: baseField })
  assert.equal(await recheck.recheckFocusAfterApproval(focusCtx, { action: 'click' }, keyOpts(existingFocus)), 'prior')
  assert.equal(await recheck.recheckFocusAfterApproval(focusCtx, { action: 'type' }, { ...keyOpts(), browserTyped: true }), 'prior')
  assert.equal(await recheck.recheckFocusAfterApproval({ driver: {} }, { action: 'type' }, keyOpts()), 'prior')
  assert.equal(focusCalls.length, 0)

  resetFocusCtx({ hwnd: '1', field: baseField })
  const checked = await recheck.recheckFocusAfterApproval(focusCtx, { action: 'type', text: 'hi' }, keyOpts())
  assert.deepEqual(checked.field, { name: 'Editor', sanitized: true })
  assert.deepEqual(focusCalls, ['focus', 'sanitize', 'assert'])
  assert.equal(sameFieldCalls, 1)
  assert.equal(assertCalls, 1)

  resetFocusCtx({ hwnd: '1', field: { name: 'Other' } }, false)
  const tabbed = await recheck.recheckFocusAfterApproval(focusCtx, { action: 'press', text: 'Tab' }, keyOpts())
  assert.equal(tabbed.field.name, 'Other')
  assert.equal(sameFieldCalls, 0)
  assert.equal(assertCalls, 1)

  resetFocusCtx({ hwnd: '1', field: { name: 'Other' } }, false)
  await assert.rejects(
    () => recheck.recheckFocusAfterApproval(focusCtx, { action: 'press', text: 'Enter' }, keyOpts()),
    /Paused · The focused field changed while the approval panel was open\. Check the field and retry\./,
  )
  assert.equal(sameFieldCalls, 1)

  resetFocusCtx({ hwnd: '1', field: baseField }, false)
  await assert.rejects(
    () => recheck.recheckFocusAfterApproval(focusCtx, { action: 'type', text: 'hi' }, keyOpts()),
    /Paused · The focused field changed while the approval panel was open\./,
  )
  assert.equal(sameFieldCalls, 1)

  resetFocusCtx({ hwnd: '2', field: baseField }, true)
  await assert.rejects(
    () => recheck.recheckFocusAfterApproval(focusCtx, { action: 'type', text: 'hi' }, keyOpts()),
    /Paused · The focused field changed while the approval panel was open\./,
  )
  assert.equal(sameFieldCalls, 0)

  resetFocusCtx({ hwnd: '9', field: baseField }, true)
  const hwndSkipped = await recheck.recheckFocusAfterApproval(focusCtx, { action: 'type', text: 'hi' }, keyOpts(undefined, null))
  assert.equal(hwndSkipped.hwnd, '9')
  assert.equal(sameFieldCalls, 1)

  resetFocusCtx(null)
  await assert.rejects(
    () => recheck.recheckFocusAfterApproval(focusCtx, { action: 'type', text: 'hi' }, keyOpts()),
    /Could not verify the focused field after the approval panel closed; nothing was executed\. Ask for a fresh screenshot\./,
  )
  resetFocusCtx(null)
  assert.equal(await recheck.recheckFocusAfterApproval(focusCtx, { action: 'type', text: 'hi' }, keyOpts(null, undefined)), null)

  resetFocusCtx(null); probeThrows = true
  await assert.rejects(
    () => recheck.recheckFocusAfterApproval(focusCtx, { action: 'type', text: 'hi' }, keyOpts()),
    /Could not verify the focused field after the approval panel closed;/,
  )
  resetFocusCtx(null); probeThrows = true
  assert.equal(await recheck.recheckFocusAfterApproval(focusCtx, { action: 'type', text: 'hi' }, keyOpts(null, undefined)), null)

  resetFocusCtx({ hwnd: '1', field: { name: 'Secret', sensitive: true } })
  await assert.rejects(
    () => recheck.recheckFocusAfterApproval(focusCtx, { action: 'type', text: 'hi' }, keyOpts()),
    (e) => e.code === 'SENSITIVE_FIELD_REFUSED',
  )
  assert.equal(assertCalls, 1)

  const approvalPayloads = []
  const wiringCalls = []
  const wiringCtx = {
    review: 'matters', observation: null, focusBefore: 'stale', lastFrame: 'cached',
    checkTakeover: async () => {}, policyFor: () => ({ mode: 'all', ask: true }),
    driver: {
      activate: async () => wiringCalls.push('activate'),
      foreground: async () => ({ hwnd: 3, title: 'App', rect: [0, 0, 100, 100] }),
      focus: async () => ({ hwnd: '3', field: { name: 'Editor' } }),
      markScreen: async () => { throw Error('no marks') },
    },
    sanitizeFocus: (f) => f,
    assertSensitiveInput: () => {},
    kindFor: (s) => ({ item: s.item ?? null, kind: 'type' }),
    approvalDecision: () => ({ ask: true, mutating: false }),
    approve: async (p) => { approvalPayloads.push(p); return 'allowed' },
    sameApprovedWindow: () => true,
    verifyObservation: async () => ({}),
    sameFocusField: () => true,
    shouldVerify: () => false,
    now: () => 4321,
  }
  const wired = await preflight.guardActionPreflightMethods.before.call(wiringCtx, { action: 'type', text: 'hello', effect: 'none' }, { verify: false })
  assert.equal(approvalPayloads.length, 1)
  assert.equal(approvalPayloads[0].kind, 'type')
  assert.equal(approvalPayloads[0].policyAsk, true)
  assert.equal(approvalPayloads[0].step.action, 'type')
  assert.equal(wired.app.hwnd, 3)
  assert.equal(wired.focus.field.name, 'Editor')
  assert.equal(wired.frame, null)
  assert.equal(wired.mark, null)
  assert.deepEqual(wiringCtx.focusBefore, { hwnd: '3', field: { name: 'Editor' } })
  assert.equal(wiringCtx.lastOwnAt, 4321)
  assert.equal(wiringCtx.lastFrame, 'cached')
  assert.deepEqual(wiringCalls, ['activate'])
})

test('phase6 guard-actions-input split isolates keystroke recheck and stay helpers', async () => {
  const inputSrc = readFileSync(new URL('runtime/guard-actions-input.js', root), 'utf8')
  const recheckSrc = readFileSync(new URL('runtime/guard-actions-input-recheck.js', root), 'utf8')
  const staySrc = readFileSync(new URL('runtime/guard-actions-input-stay.js', root), 'utf8')
  assert.ok(inputSrc.split(/\r?\n/).length < 12, 'guard-actions-input.js should stay a slim composition facade')
  assert.ok(recheckSrc.split(/\r?\n/).length < 50, 'recheck helper should stay focused')
  assert.ok(staySrc.split(/\r?\n/).length < 55, 'stay helper should stay focused')
  assert.match(recheckSrc, /from '\.\.\/policy\.js'/)
  assert.match(recheckSrc, /isSafePasswordKey/)
  assert.doesNotMatch(recheckSrc, /SENSITIVE_FIELD_MESSAGE|foreground\(|guard-actions-input\.js|function stays/)
  assert.match(staySrc, /SENSITIVE_FIELD_MESSAGE/)
  assert.doesNotMatch(staySrc, /isSafePasswordKey|recheckBeforeInput|guard-actions-input\.js/)

  const recheckMod = await import('../runtime/guard-actions-input-recheck.js')
  const stayMod = await import('../runtime/guard-actions-input-stay.js')
  const inputMod = await import('../runtime/guard-actions-input.js')
  const combinedMod = await import('../runtime/guard-actions-before.js')
  const { SENSITIVE_FIELD_MESSAGE } = await import('../runtime/policy-sensitive.js')
  assert.deepEqual(Object.keys(recheckMod), ['recheckBeforeInput'])
  assert.deepEqual(Object.keys(stayMod), ['stays'])
  assert.equal(recheckMod.recheckBeforeInput.name, 'recheckBeforeInput')
  assert.equal(stayMod.stays.name, 'stays')
  assert.deepEqual(Object.keys(inputMod), ['guardActionInputMethods'])
  assert.deepEqual(Object.keys(inputMod.guardActionInputMethods), ['recheckBeforeInput', 'stays'])
  assert.equal(inputMod.guardActionInputMethods.recheckBeforeInput, recheckMod.recheckBeforeInput)
  assert.equal(inputMod.guardActionInputMethods.stays, stayMod.stays)
  assert.deepEqual(Object.keys(combinedMod.guardActionBeforeMethods), ['before', 'recheckBeforeInput', 'stays'])
  assert.equal(combinedMod.guardActionBeforeMethods.recheckBeforeInput, recheckMod.recheckBeforeInput)
  assert.equal(combinedMod.guardActionBeforeMethods.stays, stayMod.stays)

  const { recheckBeforeInput } = recheckMod
  const { stays } = stayMod
  const baseBefore = { hwnd: '1', field: { name: 'A' } }
  const explicitBefore = { hwnd: '2', field: { name: 'B' } }
  const noDriver = { focusBefore: baseBefore, driver: {} }
  assert.equal(await recheckBeforeInput.call(noDriver, { action: 'type' }, { before: explicitBefore }), explicitBefore)
  assert.equal(await recheckBeforeInput.call(noDriver, { action: 'type' }), baseBefore)
  assert.equal(await recheckBeforeInput.call({ focusBefore: null, driver: {} }, { action: 'type' }), null)

  let calls = []
  await assert.rejects(
    () => recheckBeforeInput.call({
      focusBefore: baseBefore,
      driver: { focus: async () => { throw Error('probe failed') } },
      sanitizeFocus: () => calls.push('sanitize'),
      assertSensitiveInput: () => calls.push('assert'),
    }, { action: 'press', text: 'Enter' }),
    (e) => e.code === 'SENSITIVE_FIELD_REFUSED' && e.message.includes('Could not verify the focused field before pressing a key. Nothing was sent; take a fresh screenshot and retry.'),
  )
  assert.deepEqual(calls, [])
  await assert.rejects(
    () => recheckBeforeInput.call({
      focusBefore: baseBefore,
      driver: { focus: async () => null },
    }, null),
    (e) => e.code === 'SENSITIVE_FIELD_REFUSED' && e.message.includes('Could not verify the focused field before typing.'),
  )

  calls = []
  await assert.rejects(
    () => recheckBeforeInput.call({
      focusBefore: baseBefore,
      driver: { focus: async () => ({ hwnd: '1', field: { name: 'A' } }) },
      sanitizeFocus: (f) => { calls.push('sanitize'); return { ...f, sanitized: true } },
      assertSensitiveInput: () => { calls.push('assert'); throw Error('blocked by policy') },
      sameFocusField: () => { calls.push('same'); return true },
    }, { action: 'type' }),
    /blocked by policy/,
  )
  assert.deepEqual(calls, ['sanitize', 'assert'])

  for (const [before, current] of [
    [{ hwnd: '   ', field: { name: 'A' } }, { hwnd: '2', field: { name: 'A' } }],
    [{ hwnd: null, field: { name: 'A' } }, { hwnd: '2', field: { name: 'A' } }],
    [{ hwnd: '1', field: { name: 'A' } }, { hwnd: '  ', field: { name: 'A' } }],
    [{ hwnd: '1', field: { name: 'A' } }, { hwnd: null, field: { name: 'A' } }],
  ]) {
    await assert.rejects(
      () => recheckBeforeInput.call({
        focusBefore: before,
        driver: { focus: async () => current },
        sanitizeFocus: (f) => f,
        assertSensitiveInput: () => {},
        sameFocusField: () => true,
      }, { action: 'type' }),
      (e) => e.code === 'SENSITIVE_FIELD_REFUSED' && e.message.includes('Could not verify the target window before typing. Nothing was sent; take a fresh screenshot and retry.'),
    )
  }
  await assert.rejects(
    () => recheckBeforeInput.call({
      focusBefore: { hwnd: null },
      driver: { focus: async () => ({ hwnd: '2' }) },
      sanitizeFocus: (f) => f,
      assertSensitiveInput: () => {},
      sameFocusField: () => true,
    }, { action: 'press', text: 'Enter' }),
    (e) => e.code === 'SENSITIVE_FIELD_REFUSED' && e.message.includes('Could not verify the target window before pressing a key.'),
  )

  calls = []
  const current = { hwnd: 42, field: { name: 'A' } }
  const trimCtx = {
    focusBefore: { hwnd: '9' },
    driver: { focus: async () => current },
    sanitizeFocus: (f) => { calls.push('sanitize'); return f },
    assertSensitiveInput: () => calls.push('assert'),
    sameFocusField: (a, b) => { calls.push('same'); return a.name === b.name },
  }
  assert.equal(await recheckBeforeInput.call(trimCtx, { action: 'type' }, { before: { hwnd: ' 42 ', field: { name: 'A' } } }), current)
  assert.equal(trimCtx.focusBefore, current)
  assert.deepEqual(calls, ['sanitize', 'assert', 'same'])

  const changedCtx = () => ({
    focusBefore: baseBefore,
    driver: { focus: async () => ({ hwnd: '2', field: { name: 'B' } }) },
    sanitizeFocus: (f) => f,
    assertSensitiveInput: () => {},
    sameFocusField: () => { throw Error('sameFocusField should not run for a window change') },
  })
  await assert.rejects(
    () => recheckBeforeInput.call(changedCtx(), { action: 'type' }, { before: baseBefore }),
    (e) => e.message === 'Paused · The target changed. Ask again.',
  )
  let borrowedCtx = { ...changedCtx(), focusBefore: { hwnd: '9' } }
  const borrowedCurrent = await recheckBeforeInput.call(borrowedCtx, { action: 'type' }, { before: baseBefore, borrowed: true, targetHwnd: ' 2 ' })
  assert.deepEqual(borrowedCurrent, { hwnd: '2', field: { name: 'B' } })
  assert.equal(borrowedCtx.focusBefore, borrowedCurrent)
  for (const targetHwnd of ['3', '   ']) {
    await assert.rejects(
      () => recheckBeforeInput.call(changedCtx(), { action: 'type' }, { before: baseBefore, borrowed: true, targetHwnd }),
      /target changed/,
    )
  }
  await assert.rejects(
    () => recheckBeforeInput.call({
      focusBefore: baseBefore,
      driver: { focus: async () => ({ hwnd: '1', field: { name: 'A' } }) },
      sanitizeFocus: (f) => f,
      assertSensitiveInput: () => {},
      sameFocusField: () => true,
    }, { action: 'type' }, { before: baseBefore, borrowed: true, targetHwnd: '2' }),
    /target changed/,
  )
  await assert.rejects(
    () => recheckBeforeInput.call({
      focusBefore: { hwnd: '9' },
      driver: { focus: async () => ({ hwnd: '1', field: { name: 'A' } }) },
      sanitizeFocus: (f) => f,
      assertSensitiveInput: () => {},
      sameFocusField: () => true,
    }, { action: 'type' }, { before: { hwnd: '2', field: { name: 'A' } } }),
    /target changed/,
  )

  let sameCalls = 0
  const safeKeyCtx = {
    focusBefore: { hwnd: '9' },
    driver: { focus: async () => ({ hwnd: '1', field: { name: 'B' } }) },
    sanitizeFocus: (f) => f,
    assertSensitiveInput: () => {},
    sameFocusField: () => { sameCalls++; return false },
  }
  const tabbed = await recheckBeforeInput.call(safeKeyCtx, { action: 'press', text: 'Tab' }, { before: { hwnd: '1', field: { name: 'A' } } })
  assert.equal(tabbed.field.name, 'B')
  assert.equal(sameCalls, 0)
  assert.equal(safeKeyCtx.focusBefore, tabbed)

  for (const [step, phrase] of [
    [{ action: 'press', text: 'Enter' }, 'before pressing a key'],
    [{ action: 'type', text: 'hi' }, 'before typing'],
    [null, 'before typing'],
  ]) {
    sameCalls = 0
    await assert.rejects(
      () => recheckBeforeInput.call({
        focusBefore: { hwnd: '9' },
        driver: { focus: async () => ({ hwnd: '1', field: { name: 'B' } }) },
        sanitizeFocus: (f) => f,
        assertSensitiveInput: () => {},
        sameFocusField: () => { sameCalls++; return false },
      }, step, { before: { hwnd: '1', field: { name: 'A' } } }),
      (e) => e.message === `Paused · The focused field changed ${phrase}. Check the field and retry.`,
    )
    assert.equal(sameCalls, 1)
  }
  const sanitized = { hwnd: '8', field: { name: 'Edited' } }
  const sanitizedCtx = {
    focusBefore: { hwnd: '9' },
    driver: { focus: async () => ({ hwnd: 'raw', field: { name: 'Raw' } }) },
    sanitizeFocus: () => sanitized,
    assertSensitiveInput: () => {},
    sameFocusField: () => true,
  }
  assert.equal(await recheckBeforeInput.call(sanitizedCtx, { action: 'type' }, { before: { hwnd: '8', field: { name: 'A' } } }), sanitized)
  assert.equal(sanitizedCtx.focusBefore, sanitized)

  let stayCalls = []
  assert.equal(await stays.call({ focusBefore: null, driver: { foreground: async () => { stayCalls.push('fg'); return { hwnd: '1' } } } }), undefined)
  assert.deepEqual(stayCalls, [])
  await assert.rejects(
    () => stays.call({ focusBefore: { hwnd: '  ' }, driver: { foreground: async () => { throw Error('should not run') } } }),
    (e) => e.code === 'SENSITIVE_FIELD_REFUSED' && e.message === 'SensitiveFieldRefused: Could not verify the target window while typing. Stopped typing to protect sensitive input.',
  )
  await assert.rejects(
    () => stays.call({ focusBefore: { hwnd: null }, driver: { foreground: async () => ({ hwnd: '1' }) } }),
    (e) => e.code === 'SENSITIVE_FIELD_REFUSED' && e.message.includes('target window while typing'),
  )
  await assert.rejects(
    () => stays.call({ focusBefore: baseBefore, driver: { foreground: async () => { throw Error('fg down') } } }),
    /fg down/,
  )
  for (const fg of [null, { hwnd: '  ' }, { hwnd: null }]) {
    await assert.rejects(
      () => stays.call({ focusBefore: baseBefore, driver: { foreground: async () => fg } }),
      (e) => e.code === 'SENSITIVE_FIELD_REFUSED' && e.message.includes('target window while typing'),
    )
  }
  await assert.rejects(
    () => stays.call({ focusBefore: baseBefore, driver: { foreground: async () => ({ hwnd: '2' }) } }),
    (e) => e.message === 'Paused · The target changed. Ask again.',
  )
  const noFocusDriverBefore = { hwnd: '1', field: { name: 'A' } }
  const noFocusDriverCtx = { focusBefore: noFocusDriverBefore, driver: { foreground: async () => ({ hwnd: '1' }) } }
  assert.equal(await stays.call(noFocusDriverCtx), undefined)
  assert.equal(noFocusDriverCtx.focusBefore, noFocusDriverBefore)
  for (const driver of [
    { foreground: async () => ({ hwnd: '1' }), focus: async () => { throw Error('probe failed') } },
    { foreground: async () => ({ hwnd: '1' }), focus: async () => null },
  ]) {
    await assert.rejects(
      () => stays.call({ focusBefore: baseBefore, driver }),
      (e) => e.code === 'SENSITIVE_FIELD_REFUSED' && e.message === 'SensitiveFieldRefused: Could not verify the focused field while typing. Stopped typing to protect sensitive input.',
    )
  }
  for (const [focusValue, pattern] of [
    [{ hwnd: null, field: { name: 'B' } }, /Could not verify the target window while typing/],
    [{ hwnd: '2', field: { name: 'B' } }, /Paused · The target changed\. Ask again\./],
  ]) {
    await assert.rejects(
      () => stays.call({
        focusBefore: baseBefore,
        driver: { foreground: async () => ({ hwnd: '1' }), focus: async () => focusValue },
        sanitizeFocus: (f) => f,
        sameFocusField: () => true,
      }),
      pattern,
    )
  }
  for (const field of [{ name: 'Secret', sensitive: true }, { name: 'Secret', isPassword: true }]) {
    let sanitizedCalls = 0
    let sameFieldCalls = 0
    await assert.rejects(
      () => stays.call({
        focusBefore: baseBefore,
        driver: { foreground: async () => ({ hwnd: '1' }), focus: async () => ({ hwnd: '1', field }) },
        sanitizeFocus: (f) => { sanitizedCalls++; return f },
        sameFocusField: () => { sameFieldCalls++; return true },
      }),
      (e) => e.code === 'SENSITIVE_FIELD_REFUSED' && e.message === SENSITIVE_FIELD_MESSAGE,
    )
    assert.equal(sanitizedCalls, 1)
    assert.equal(sameFieldCalls, 0)
  }
  const stayOld = { hwnd: '1', field: { name: 'A', note: 'old' } }
  await assert.rejects(
    () => stays.call({
      focusBefore: stayOld,
      driver: { foreground: async () => ({ hwnd: '1' }), focus: async () => ({ hwnd: '1', field: { name: 'B' } }) },
      sanitizeFocus: (f) => f,
      sameFocusField: () => false,
    }),
    /Paused · The focused field changed while typing\. Check the field and retry\./,
  )
  const stayCurrent = { hwnd: 1, field: { name: 'A', note: 'fresh' } }
  stayCalls = []
  const successStayCtx = {
    focusBefore: stayOld,
    driver: { foreground: async () => ({ hwnd: ' 1 ' }), focus: async () => stayCurrent },
    sanitizeFocus: (f) => { stayCalls.push('sanitize'); return f },
    sameFocusField: (a, b) => { stayCalls.push('same'); return a.name === b.name },
    assertSensitiveInput: () => { throw Error('stays should not call assertSensitiveInput') },
  }
  assert.equal(await stays.call(successStayCtx), undefined)
  assert.deepEqual(successStayCtx.focusBefore, stayCurrent)
  assert.deepEqual(stayCalls, ['sanitize', 'same'])
  await assert.rejects(
    () => stays.call({
      focusBefore: baseBefore,
      driver: { foreground: async () => ({ hwnd: '1' }), focus: async () => ({ hwnd: '1', field: { name: 'A' } }) },
      sanitizeFocus: () => { throw Error('sanitize boom') },
      sameFocusField: () => true,
    }),
    /sanitize boom/,
  )
})

test('phase6 engine-wait split isolates expectation, change, stable and text helpers', async () => {
  const mainSrc = readFileSync(new URL('../runtime/engine-wait.js', import.meta.url), 'utf8')
  const expectMod = await import('../runtime/engine-wait-expect.js')
  const changeMod = await import('../runtime/engine-wait-change.js')
  const stableMod = await import('../runtime/engine-wait-stable.js')
  const textMod = await import('../runtime/engine-wait-text.js')
  const { engineWaitMethods } = await import('../runtime/engine-wait.js')
  assert.deepEqual(Object.keys(expectMod).sort(), ['jpegBytes', 'matchesRegionCapture', 'parseWaitExpectation', 'regionAbs', 'snapMonitor'])
  assert.deepEqual(Object.keys(changeMod).sort(), ['pollWaitChange', 'prepareWaitChange'])
  assert.deepEqual(Object.keys(stableMod).sort(), ['createWaitStable', 'pollWaitStable'])
  assert.deepEqual(Object.keys(textMod), ['createWaitText'])
  assert.deepEqual(Object.keys(engineWaitMethods), ['waitFor'])
  assert.ok(mainSrc.split(/\r?\n/).length < 120, 'engine-wait.js should stay a compact orchestration facade')
  assert.match(mainSrc, /from '\.\/engine-wait-expect\.js'/)
  assert.match(mainSrc, /from '\.\/engine-wait-change\.js'/)
  assert.match(mainSrc, /from '\.\/engine-wait-stable\.js'/)
  assert.match(mainSrc, /from '\.\/engine-wait-text\.js'/)
  assert.doesNotMatch(mainSrc, /const snapMonitor =|const matchesRegionCapture =|let stablePrev =|let ocrAt =/)
  for (const rel of ['runtime/engine-wait-expect.js', 'runtime/engine-wait-change.js', 'runtime/engine-wait-stable.js', 'runtime/engine-wait-text.js']) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }

  const parsed = expectMod.parseWaitExpectation({
    expect: { text: ' Save ', role: ' BUTTON ', title: ' T ', change: true, stable: true, ocr: true, state: 'disappear' },
    x: 1, y: 2, w: 3, h: 4,
  })
  assert.equal(parsed.label, 'button "Save" disappear and title contains "T" and screen changes and screen becomes stable')
  assert.equal(parsed.timeoutMs, 3000)
  assert.equal(parsed.intervalMs, 180)
  assert.equal(parsed.regionReady, true)
  assert.equal(parsed.state, 'disappear')
  assert.equal(parsed.roleMatches({ role: 'ocr-text' }), true)
  assert.equal(parsed.roleMatches({ role: 'edit' }), false)
  assert.equal(expectMod.parseWaitExpectation({ expect: { change: true }, x: 1, y: null, w: 3, h: 4 }).regionReady, false)
  assert.equal(expectMod.snapMonitor({ surfaceMeta: { monitor: { mode: 'all', index: 2 } } }), 'all')
  assert.equal(expectMod.snapMonitor({ surfaceMeta: { monitor: { index: '3' } } }), '3')
  assert.equal(expectMod.snapMonitor({ surfaceMeta: { monitor: { index: -1 } } }), 'auto')
  assert.equal(expectMod.snapMonitor(undefined), 'auto')
  assert.deepEqual(
    expectMod.regionAbs({ view: () => ({ x: 100.4, y: 200.6 }), regionPx: () => ({ x: 10.2, y: 20.4, w: 300.6, h: 200.5 }) }, {}, true),
    { x: 111, y: 221, width: 301, height: 201 },
  )
  assert.equal(expectMod.regionAbs({ view: () => ({ x: 0, y: 0 }), regionPx: () => ({ w: 0, h: 2 }) }, {}, true), null)
  assert.equal(expectMod.regionAbs({ view: () => ({ x: 0, y: 0 }), regionPx: () => { throw Error('region boom') } }, {}, true), null)
  assert.equal(expectMod.regionAbs({}, {}, false), null)
  assert.equal(expectMod.matchesRegionCapture({ capture: { x: 1, y: 2, w: 3, h: 4 } }, { x: 1, y: 2, width: 3, height: 4 }), true)
  assert.equal(expectMod.matchesRegionCapture({ capture: { x: 1, y: 2, w: 3, h: 4 } }, { x: 1, y: 2, width: 4, height: 4 }), false)
  assert.equal(expectMod.matchesRegionCapture(null, {}), false)
  assert.equal(Buffer.isBuffer(expectMod.jpegBytes(Buffer.from([1]))), true)
  assert.deepEqual([...expectMod.jpegBytes(new Uint8Array([2, 3]))], [2, 3])

  const baseline = await changeMod.prepareWaitChange({ driver: {}, guard: {} }, {}, false, () => {})
  assert.deepEqual(baseline, { mark: null, changeBase: null, changeBaseRect: null, changeRegionError: null })
  const changed = await changeMod.pollWaitChange({ driver: {}, guard: {} }, {}, false, () => {}, baseline)
  assert.equal(changed.changed, false)
  assert.deepEqual(changed.details, ['diff unavailable'])

  let checks = 0
  const stableEngine = { driver: { settleSample: async () => 'same' } }
  const stable = stableMod.createWaitStable(stableEngine)
  const guard = { surfaceMeta: { monitor: { index: 0 } } }
  const firstStable = await stableMod.pollWaitStable(stableEngine, stable, guard, () => { checks++ })
  assert.equal(firstStable.same, false)
  assert.deepEqual(firstStable.details, ['screen still changing'])
  assert.equal(checks, 3)
  const secondStable = await stableMod.pollWaitStable(stableEngine, stable, guard, () => { checks++ })
  assert.equal(secondStable.same, true)
  assert.deepEqual(secondStable.details, ['screen stable'])
  assert.equal(checks, 6)

  const text = textMod.createWaitText({
    browser: undefined,
    driver: {},
    guard: { scanItems: async () => [{ name: 'Save' }], findLabel: () => ({ role: 'button', name: 'Save' }) },
  }, { exp: {}, wantedText: 'Save', roleMatches: () => true, state: 'appear' })
  const textResult = await text.poll()
  assert.equal(textResult.textOk, true)
  assert.deepEqual(textResult.details, ['found "Save"'])

  const titleEngine = {
    driver: { foreground: async () => ({ title: 'My Doc' }) },
    guard: {},
    browser: undefined,
    check() { checks++ },
  }
  const out = await engineWaitMethods.waitFor.call(titleEngine, { expect: { title: 'doc' }, timeoutMs: 50, intervalMs: 50 }, () => { checks++ })
  assert.equal(out.ok, true)
  assert.match(out.message, /waitFor satisfied after \d+ms \(title contains "doc"\): title matched/)
})

test('phase6 workflow replay split isolates window guards and target resolution', async () => {
  const mainSrc = readFileSync(new URL('runtime/workflow-replay.js', root), 'utf8')
  const windowSrc = readFileSync(new URL('runtime/workflow-replay-window.js', root), 'utf8')
  const targetSrc = readFileSync(new URL('runtime/workflow-replay-target.js', root), 'utf8')
  for (const rel of ['runtime/workflow-replay-window.js', 'runtime/workflow-replay-target.js']) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.match(mainSrc, /from '\.\/workflow-replay-window\.js'/)
  assert.match(mainSrc, /from '\.\/workflow-replay-target\.js'/)
  assert.doesNotMatch(windowSrc, /function findRichItem|function waitInterruptible|replayRich/)
  assert.doesNotMatch(targetSrc, /appendFileSync|validate\(|isSensitiveControl|CLICK_ACTIONS/)
  assert.ok(mainSrc.split(/\r?\n/).length < 320, 'workflow-replay.js should shrink after extracting guards/targets')
  assert.ok(windowSrc.split(/\r?\n/).length < 120, 'workflow-replay-window.js should stay compact')
  assert.ok(targetSrc.split(/\r?\n/).length < 100, 'workflow-replay-target.js should stay compact')

  const windowMod = await import('../runtime/workflow-replay-window.js')
  const targetMod = await import('../runtime/workflow-replay-target.js')
  assert.deepEqual(Object.keys(windowMod), ['createReplayWindowGuard'])
  assert.deepEqual(Object.keys(targetMod), ['createReplayTargetResolver'])

  const mapCalls = []
  let mapReply = { window: '100', title: 'Doc' }
  const guard = { map: async (opts) => { mapCalls.push(opts); return mapReply } }
  const state = { expectedWindow: undefined, currentStep: null }
  const w = windowMod.createReplayWindowGuard({ guard, state })
  assert.equal(w.titleMatches('  Doc  Title ', 'doc title'), true)
  assert.equal(w.titleMatches(`${'a'.repeat(96)} - real`, 'A'.repeat(96)), true)
  assert.equal(w.titleMatches('long title', 'short'), false)
  assert.equal(w.titleMatches('', 'Doc'), false)
  w.sameWindowSafe(null)
  state.currentStep = { windowTitle: 'Doc' }
  await w.ensureRecordedWindow()
  assert.deepEqual(mapCalls, [{ fresh: true }])
  assert.equal(state.expectedWindow, '100')
  w.sameWindowSafe({ window: '100', title: 'Renamed' })
  assert.throws(() => w.sameWindowSafe(null), /could not be verified/)
  w.sameWindowSafe({ window: '200', title: 'Other' }, { windowId: '200' })
  assert.equal(state.expectedWindow, '200')
  w.sameWindowSafe({ window: '300', title: `${'b'.repeat(96)} - live` }, { windowTitle: 'B'.repeat(96) })
  assert.equal(state.expectedWindow, '300')
  assert.throws(() => w.sameWindowSafe({ window: '400', title: 'Nope' }, { windowId: '999' }), /active window changed/)

  let legacyMaps = 0
  const legacyGuard = { map: async () => { legacyMaps++; return { window: '100', title: 'Doc' } } }
  const legacyState = { expectedWindow: undefined, currentStep: { action: 'press', text: 'x' } }
  const legacyW = windowMod.createReplayWindowGuard({ guard: legacyGuard, state: legacyState })
  await legacyW.ensureRecordedWindow()
  assert.equal(legacyMaps, 0)
  assert.equal(legacyState.expectedWindow, undefined)
  await assert.rejects(
    () => windowMod.createReplayWindowGuard({
      guard: {}, state: { expectedWindow: undefined, currentStep: { windowTitle: 'Doc' } },
    }).ensureRecordedWindow(),
    /could not be verified/,
  )
  await assert.rejects(
    () => windowMod.createReplayWindowGuard({
      guard: { map: async () => null }, state: { expectedWindow: undefined, currentStep: { windowId: '200' } },
    }).ensureRecordedWindow(),
    /could not be verified/,
  )
  await assert.rejects(
    () => windowMod.createReplayWindowGuard({
      guard: { map: async () => ({ title: 'Doc', window: null }) },
      state: { expectedWindow: undefined, currentStep: { windowId: '200' } },
    }).ensureRecordedWindow(),
    /could not be verified/,
  )
  await assert.rejects(
    () => windowMod.createReplayWindowGuard({
      guard: { map: async () => ({ window: '300', title: 'Doc' }) },
      state: { expectedWindow: undefined, currentStep: { windowId: '200' } },
    }).ensureRecordedWindow(),
    /active window changed/,
  )
  const knownState = { expectedWindow: undefined, currentStep: { windowTitle: 'Doc' } }
  const knownW = windowMod.createReplayWindowGuard({ guard: {}, state: knownState })
  await knownW.ensureRecordedWindow({ windowTitle: 'Doc' }, { window: '555', title: 'Doc' })
  assert.equal(knownState.expectedWindow, '555')
  await assert.rejects(
    () => windowMod.createReplayWindowGuard({
      guard: {}, state: { expectedWindow: undefined, currentStep: { windowTitle: 'Doc' } },
    }).ensureRecordedWindow(undefined, { window: '555', title: 'Other' }),
    /active window changed/,
  )

  const execCalls = []
  const deviations = []
  const guard2 = {
    observation: null,
    ocr: null,
    mapReply: { window: '100', title: 'Doc', items: [] },
    async map() { return this.mapReply },
    async refreshOcr() {
      this.ocr = { window: '700', title: 'OCR Title', lines: [{ name: 'Send', source: 'ocr', x: 2, y: 3, w: 4, h: 5 }] }
      return this.ocr
    },
  }
  const state2 = { expectedWindow: undefined, currentStep: null }
  const w2 = windowMod.createReplayWindowGuard({ guard: guard2, state: state2 })
  const t = targetMod.createReplayTargetResolver({
    guard: guard2,
    state: state2,
    exec: async (step) => {
      execCalls.push(step)
      if (step.expect?.text === 'control') throw Error('Paused by control')
      if (step.expect?.text === 'boom') throw Error('boom')
      return step.expect?.text === 'timeout'
        ? { result: 'waitFor timed out after 1ms' }
        : { result: 'waitFor satisfied' }
    },
    logDeviation: (...args) => deviations.push(args),
    sameWindowSafe: w2.sameWindowSafe,
    ensureRecordedWindow: w2.ensureRecordedWindow,
  })
  const waited = await t.runWait({ text: 'ok' }, 123, { x: 1, y: 2, w: 3, h: 4 })
  assert.equal(waited.ok, true)
  assert.deepEqual(execCalls.at(-1), {
    action: 'waitFor', expect: { text: 'ok' }, timeoutMs: 123, intervalMs: 150, effect: 'none',
    x: 1, y: 2, w: 3, h: 4,
  })
  assert.equal((await t.runWait({ text: 'timeout' }, 10, { x: '', y: 2, w: 3, h: 4 })).ok, false)
  assert.equal(execCalls.at(-1).x, undefined)
  assert.equal((await t.runWait({ text: 'boom' })).ok, false)
  await assert.rejects(() => t.runWait({ text: 'control' }), /Paused by control/)

  const cdp = await t.resolveClickTarget(0, { selector: { source: 'cdp', name: 'Btn', role: 'button' } })
  assert.deepEqual(cdp, { browserText: 'Btn', browserRole: 'button' })
  guard2.ocr = null
  const ocrTarget = await t.resolveClickTarget(0, { selector: { name: 'Send', role: 'button' } })
  assert.equal(ocrTarget.item.source, 'ocr')
  assert.equal(deviations.at(-1)[2], 'OcrFallback')
  await t.verifyResolvedTargetWindow({ windowTitle: 'OCR Title' }, ocrTarget.item)
  assert.equal(state2.expectedWindow, '700')
  guard2.mapReply = { window: '100', title: 'Doc', items: [] }
  guard2.ocr = null
  const coord = await t.resolveClickTarget(0, {
    selector: { name: 'Missing' }, coords: { x: '15', y: '25' },
  })
  assert.deepEqual(coord, { x: 15, y: 25 })
  assert.equal(deviations.at(-1)[2], 'VisualCoordinateFallback')
  const beforePure = deviations.length
  const pure = await t.resolveClickTarget(0, { coords: { x: 7, y: 8 } })
  assert.deepEqual(pure, { x: 7, y: 8 })
  assert.equal(deviations.length, beforePure)
  assert.equal(await t.resolveClickTarget(0, { selector: { name: 'Ghost' } }), null)

  const item = { name: 'Save', role: 'button', x: 1, y: 2, w: 3, h: 4 }
  guard2.mapReply = { window: '900', title: 'Doc', items: [item] }
  guard2.observation = { window: '900', title: 'Doc' }
  state2.expectedWindow = '900'
  const uiTarget = await t.resolveClickTarget(0, { selector: { name: 'Save', role: 'button' } })
  assert.equal(uiTarget.item.name, 'Save')
  await t.verifyResolvedTargetWindow({ windowTitle: 'Other' }, uiTarget.item)
  guard2.observation = { window: '901', title: 'Other' }
  await assert.rejects(
    () => t.verifyResolvedTargetWindow({ windowTitle: 'Doc' }, uiTarget.item),
    /active window changed/,
  )
})

test('phase6 live-loop split isolates formatting and run-boundary recording helpers', async () => {
  const mainSrc = readFileSync(new URL('runtime/live-loop.js', root), 'utf8')
  const formatSrc = readFileSync(new URL('runtime/live-loop-format.js', root), 'utf8')
  const finalizeSrc = readFileSync(new URL('runtime/live-loop-finalize.js', root), 'utf8')
  for (const rel of ['runtime/live-loop-format.js', 'runtime/live-loop-finalize.js', 'runtime/live-loop-round.js']) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(mainSrc.split(/\r?\n/).length < 350, 'live-loop.js should shrink after extracting helpers')
  assert.ok(formatSrc.split(/\r?\n/).length < 80, 'live-loop-format.js should stay compact')
  assert.ok(finalizeSrc.split(/\r?\n/).length < 80, 'live-loop-finalize.js should stay compact')
  assert.match(mainSrc, /from '\.\/live-loop-format\.js'/)
  assert.match(mainSrc, /from '\.\/live-loop-finalize\.js'/)
  assert.match(mainSrc, /from '\.\/live-loop-round\.js'/)
  assert.doesNotMatch(mainSrc, /saveWorkflowDraftAsync|formatStepResults|const numArg =|const notes = \[\]|let workflowDraft = null/)
  assert.doesNotMatch(formatSrc, /LiveSession|WorkflowRecorder|saveWorkflowDraft/)
  assert.doesNotMatch(finalizeSrc, /formatStepResults|LiveSession|checkMonitor/)

  const formatMod = await import('../runtime/live-loop-format.js')
  const finalizeMod = await import('../runtime/live-loop-finalize.js')
  const { liveLoopMethods } = await import('../runtime/live-loop.js')
  assert.deepEqual(Object.keys(formatMod).sort(), ['buildInitialUserText', 'buildToolResultParts', 'summarizeRoundResults'])
  assert.deepEqual(Object.keys(finalizeMod).sort(), ['buildLiveRunNotes', 'finalizeLiveRecording', 'normalizeLiveArgs', 'shouldHandoffLive'])
  assert.deepEqual(Object.keys(liveLoopMethods), ['run'])

  assert.deepEqual(finalizeMod.normalizeLiveArgs('  hi  ', {}), {
    text: 'hi', maxSeconds: 120, maxRounds: 20, recordRequested: false,
  })
  assert.deepEqual(finalizeMod.normalizeLiveArgs('go', {
    maxSeconds: 0, maxRounds: 0, record: true, workflowName: '   ',
  }), { text: 'go', maxSeconds: 5, maxRounds: 1, recordRequested: true })
  assert.deepEqual(finalizeMod.normalizeLiveArgs('go', {
    maxSeconds: 999, maxRounds: 999.9, record: 'true', workflowName: 'save-flow',
  }), { text: 'go', maxSeconds: 120, maxRounds: 20, recordRequested: true })
  assert.deepEqual(finalizeMod.normalizeLiveArgs('go', {
    maxSeconds: '', maxRounds: 'abc', workflowName: '   ',
  }), { text: 'go', maxSeconds: 120, maxRounds: 20, recordRequested: false })
  assert.throws(() => finalizeMod.normalizeLiveArgs('   '), /goal is required/)
  assert.throws(() => finalizeMod.normalizeLiveArgs('x'.repeat(2001)), /goal is too long \(max 2000 characters\)/)

  assert.equal(formatMod.buildInitialUserText({
    text: 'open', monitorLine: 'monitor(1,10x10)', shortcutCard: 'Ctrl+S', obsId: 'obs-1',
    controls: '1. Save', browser: 'DOM e1', som: true,
  }), 'Goal: open\n\nmonitor(1,10x10)\n\nApp shortcuts: Ctrl+S\n\nObservation ID: obs-1.\n\nNumbered controls drawn in blue: 1. Save\n\nBrowser DOM lane: DOM e1')
  assert.equal(formatMod.buildInitialUserText({
    text: 't', monitorLine: '', shortcutCard: '', obsId: '', controls: '', browser: '', som: false,
  }), 'Goal: t')
  assert.equal(formatMod.buildInitialUserText({
    text: 't', monitorLine: 'monitor(2,1x2)', shortcutCard: '', obsId: '', controls: 'Save', browser: 'B', som: false,
  }), 'Goal: t\n\nmonitor(2,1x2)\n\nNamed controls: Save\n\nBrowser DOM lane: B')

  const monitorCalls = []
  const monitorLine = (monitor, capture) => {
    monitorCalls.push([monitor, capture])
    return `MON:${monitor?.index}:${capture?.width}x${capture?.height}`
  }
  const fullRes = {
    result: 'Clicked', notes: ['note-a'],
    marks: [{ action: 'label', text: 'Save', x: 1, y: 2 }],
  }
  const fullOut = {
    res: fullRes, zoomRef: { attachmentId: 'zoom-1' }, zoomMeta: { width: 320, height: 240 },
    readOnly: false, ref: { attachmentId: 'att-2' }, obsId: 'obs-2', monitor: { index: 2 },
    capture: { width: 10, height: 20 }, controls: '1. Save', browser: 'DOM lane', appCard: 'Ctrl+S save',
  }
  const full = formatMod.buildToolResultParts({ out: fullOut, block: { steps: [{ action: 'click' }] }, formatMonitorLine: monitorLine })
  assert.equal(full.summary, 'Clicked\nnote-a\nScreen mark: label "Save" at (1,2)')
  assert.deepEqual(full.parts, [
    'Clicked\nnote-a\nScreen mark: label "Save" at (1,2)',
    "Zoomed image attached (enlarged to 320x240 px; coordinates stay on the current screenshot's 0–1000 grid).",
    'A fresh screenshot of the screen after those actions is attached.',
    'Observation ID: obs-2.',
    'MON:2:10x20',
    'Named controls in the foreground window (click by {"action":"click","id":N,"effect":"none"}): 1. Save',
    'Browser DOM lane: DOM lane',
    'App shortcuts: Ctrl+S save',
  ])
  assert.deepEqual(monitorCalls, [[{ index: 2 }, { width: 10, height: 20 }]])

  const snapError = formatMod.buildToolResultParts({
    out: {
      res: { result: 'Clicked' }, snapError: { message: 'no image' }, ref: { attachmentId: 'r' },
      zoomRef: { attachmentId: 'z' }, zoomMeta: null, readOnly: false,
      obsId: '', monitor: null, controls: '', browser: '', appCard: '',
    },
    block: { steps: [{ action: 'click' }] },
    formatMonitorLine: () => { throw Error('monitor should be skipped') },
  })
  assert.equal(snapError.summary, 'Clicked')
  assert.deepEqual(snapError.parts, [
    'Clicked',
    "Zoomed image attached (enlarged to ?x? px; coordinates stay on the current screenshot's 0–1000 grid).",
    'A fresh screenshot could not be taken: no image',
  ])

  const readOnlyZoom = formatMod.buildToolResultParts({
    out: {
      res: { result: 'State' }, readOnly: true, keptObsId: 'obs-1',
      zoomRef: { attachmentId: 'zoom-ro' }, zoomMeta: { width: 100, height: 50 },
      monitor: { index: 9 }, capture: { width: 99, height: 99 },
    },
    block: { steps: [{ action: 'get_state' }] },
    formatMonitorLine: () => { throw Error('read-only should not format monitor') },
  })
  assert.equal(readOnlyZoom.summary, 'Inspected a previous window state. Use only current controls.')
  assert.deepEqual(readOnlyZoom.parts, [
    'State',
    "Zoomed image attached (enlarged to 100x50 px; coordinates stay on the current screenshot's 0–1000 grid). No new full screenshot was taken because this call was read-only.",
    'Observation ID unchanged: obs-1. Read-only; keep the current screenshot.',
  ])
  const readOnlyPlain = formatMod.buildToolResultParts({
    out: { res: { result: 'Read' }, readOnly: true },
    block: { steps: [{ action: 'click' }] },
    formatMonitorLine: () => { throw Error('read-only should not format monitor') },
  })
  assert.equal(readOnlyPlain.summary, 'Read')
  assert.deepEqual(readOnlyPlain.parts, [
    'Read', 'Observation ID unchanged. Read-only; keep the current screenshot.',
  ])

  const reflection = { pause: true, message: 'stuck' }
  const summarized = formatMod.summarizeRoundResults([
    { error: 'bad' },
    { skipped: 'skipped' },
    { out: { snapError: { message: 'x' }, res: {} } },
    { out: { res: {}, readOnly: true } },
    { out: { res: { reflection }, readOnly: false } },
    { out: { res: { stale: true } } },
    { out: { res: { interrupted: 'paused' } } },
    { out: { res: { interrupted: true, stale: true } } },
  ])
  assert.deepEqual(summarized.map(r => r.status), [
    'invalid', 'skipped', 'capture-failed', 'returned', 'paused', 'stale', 'paused', 'interrupted',
  ])
  assert.equal(summarized[4].reflection, reflection)
  assert.equal(summarized[3].readOnly, true)
  assert.equal(summarized[0].reflection, undefined)

  assert.deepEqual(finalizeMod.buildLiveRunNotes({ reason: 'done', error: '', maxSeconds: 90, maxRounds: 20 }), [])
  assert.deepEqual(finalizeMod.buildLiveRunNotes({ reason: 'timeout', error: '', maxSeconds: 7, maxRounds: 20 }), ['Paused · Time limit reached (7s).'])
  assert.deepEqual(finalizeMod.buildLiveRunNotes({ reason: 'max-rounds', error: '', maxSeconds: 90, maxRounds: 2 }), ['Paused · Round limit reached (2 rounds).'])
  assert.deepEqual(finalizeMod.buildLiveRunNotes({ reason: 'cancelled', error: '', maxSeconds: 90, maxRounds: 20 }), ['Cancelled by user.'])
  assert.deepEqual(finalizeMod.buildLiveRunNotes({ reason: 'error', error: 'boom', maxSeconds: 90, maxRounds: 20 }), ['Stopped: boom'])
  assert.deepEqual(finalizeMod.buildLiveRunNotes({ reason: 'error', error: '', maxSeconds: 90, maxRounds: 20 }), ['error'])
  assert.deepEqual(finalizeMod.buildLiveRunNotes({ reason: 'paused', error: 'help', maxSeconds: 90, maxRounds: 20 }), ['help'])
  assert.deepEqual(finalizeMod.buildLiveRunNotes({ reason: 'paused', error: '', maxSeconds: 90, maxRounds: 20 }), ['paused'])
  const handoffNotes = finalizeMod.buildLiveRunNotes({ reason: 'handoff', error: '', maxSeconds: 90, maxRounds: 20 })
  assert.equal(handoffNotes.length, 1)
  assert.match(handoffNotes[0], /Final action batch executed/)
  assert.match(handoffNotes[0], /continue with opensky_act\/opensky_live/)
  assert.deepEqual(finalizeMod.buildLiveRunNotes({ reason: 'custom', error: '', maxSeconds: 90, maxRounds: 20 }), ['custom'])

  const resolveCalls = []
  const emptyNotes = []
  const emptyDiag = []
  assert.equal(await finalizeMod.finalizeLiveRecording({
    recorder: { build: () => null }, recordRequested: true,
    resolveDataDir: () => { resolveCalls.push('empty'); return '/tmp/x' },
    notes: emptyNotes, diag: entry => emptyDiag.push(entry),
  }), null)
  assert.deepEqual(emptyNotes, ['Recording finished but there were no successful actions to save.'])
  assert.deepEqual(emptyDiag, [])
  assert.deepEqual(resolveCalls, [])
  const quietNotes = []
  assert.equal(await finalizeMod.finalizeLiveRecording({
    recorder: { build: () => null }, recordRequested: false,
    resolveDataDir: () => { resolveCalls.push('quiet'); return '/tmp/x' },
    notes: quietNotes, diag: () => { throw Error('no diag expected') },
  }), null)
  assert.deepEqual(quietNotes, [])
  assert.equal(await finalizeMod.finalizeLiveRecording({
    recorder: null, recordRequested: true,
    resolveDataDir: () => { resolveCalls.push('null'); return '/tmp/x' },
    notes: quietNotes, diag: () => { throw Error('no diag expected') },
  }), null)
  assert.deepEqual(resolveCalls, [])

  const noDirNotes = []
  assert.equal(await finalizeMod.finalizeLiveRecording({
    recorder: { build: () => ({ goal: 'x', steps: [{ action: 'click' }] }) }, recordRequested: true,
    resolveDataDir: () => { resolveCalls.push('no-dir'); return null },
    notes: noDirNotes, diag: () => { throw Error('no diag expected') },
  }), null)
  assert.deepEqual(resolveCalls, ['no-dir'])
  assert.deepEqual(noDirNotes, ['Recording finished but no data directory is configured; the workflow draft was not saved.'])

  const dir = mkdtempSync(join(tmpdir(), 'opensky-live-loop-finalize-'))
  try {
    const draftNotes = []
    const draftDiag = []
    const saved = await finalizeMod.finalizeLiveRecording({
      recorder: { build: () => ({ goal: 'fill form', steps: [{ action: 'type', field: 'email', text: 'a' }] }) },
      recordRequested: true, resolveDataDir: () => dir, notes: draftNotes, diag: entry => draftDiag.push(entry),
    })
    assert.deepEqual(saved, { name: 'draft-fill-form', draft: true, steps: 1, fields: ['email'], goal: 'fill form' })
    assert.match(draftNotes[0], /Recorded workflow draft "draft-fill-form" \(1 step; inputs: email\)\./)
    assert.deepEqual(draftDiag, [{ type: 'record-saved', name: 'draft-fill-form', draft: true, steps: 1, fields: ['email'] }])

    const truncNotes = []
    const truncDiag = []
    const manySteps = Array.from({ length: 120 }, () => ({ action: 'click' }))
    const truncated = await finalizeMod.finalizeLiveRecording({
      recorder: { build: () => ({ name: 'send-mail', goal: 'send', steps: manySteps, truncated: true }) },
      recordRequested: true, resolveDataDir: () => dir, notes: truncNotes, diag: entry => truncDiag.push(entry),
    })
    assert.deepEqual(truncated, { name: 'send-mail', draft: false, steps: 120, fields: [], goal: 'send', truncated: true })
    assert.deepEqual(truncNotes, [
      'Note: the recording exceeded 120 actions and was truncated to the first 120 steps.',
      'Recorded workflow "send-mail" (120 steps). Run it with: run workflow send-mail.',
    ])
    assert.deepEqual(truncDiag, [{ type: 'record-saved', name: 'send-mail', draft: false, steps: 120, fields: [] }])

    const badPath = join(dir, 'not-a-directory')
    writeFileSync(badPath, 'x')
    const errorNotes = []
    const errorDiag = []
    assert.equal(await finalizeMod.finalizeLiveRecording({
      recorder: { build: () => ({ name: 'bad-flow', goal: 'x', steps: [{ action: 'click' }] }) },
      recordRequested: true, resolveDataDir: () => badPath, notes: errorNotes, diag: entry => errorDiag.push(entry),
    }), null)
    assert.match(errorNotes[0], /^Recording failed: /)
    assert.equal(errorDiag.length, 1)
    assert.equal(errorDiag[0].type, 'record-error')
    assert.match(errorDiag[0].message, /EEXIST|ENOTDIR|file already exists/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('phase6 guard-observation-state split extracts focus provenance and last-input formatting helpers', async () => {
  const mainSrc = readFileSync(new URL('runtime/guard-observation-state.js', root), 'utf8')
  const formatSrc = readFileSync(new URL('runtime/guard-observation-state-format.js', root), 'utf8')
  assert.ok(REQUIRED_PATHS.includes('runtime/guard-observation-state-format.js'))
  assert.ok(existsSync(fileURLToPath(new URL('runtime/guard-observation-state-format.js', root))))
  assert.ok(mainSrc.split(/\r?\n/).length < 100, 'guard-observation-state.js should keep probe and controls summary only')
  assert.ok(formatSrc.split(/\r?\n/).length < 90, 'guard-observation-state-format.js should stay focused on focus/last-input helpers')
  assert.match(mainSrc, /from '\.\/guard-observation-state-format\.js'/)
  assert.match(mainSrc, /describeFocus\(\{/)
  assert.match(mainSrc, /formatLastInputLine\(\{/)
  assert.match(mainSrc, /matchesWindow\(/)
  assert.doesNotMatch(mainSrc, /klassEditable|cdpNameRaw|cdpSensitive|Last input target:|function matchesWindow/)
  assert.match(formatSrc, /from '\.\.\/policy\.js'/)
  assert.doesNotMatch(formatSrc, /stateInfo|driver\.state|Observation:|Actionable controls/)

  const state = await import('../runtime/guard-observation-state.js')
  const fmt = await import('../runtime/guard-observation-state-format.js')
  assert.deepEqual(Object.keys(state), ['stateInfo'])
  assert.deepEqual(Object.keys(fmt).sort(), ['describeFocus', 'formatLastInputLine', 'matchesWindow'])

  const app = { hwnd: '100', title: 'App Window', pid: 42, process: 'Proc', className: 'Class', dpi: 96, rect: [0, 0, 1000, 1000] }
  assert.equal(fmt.matchesWindow(app, { ...app, hwnd: 100 }), true)
  assert.equal(fmt.matchesWindow(app, { ...app, title: 'Other' }), false)
  assert.equal(fmt.matchesWindow(app, { ...app, rect: [0, 0, 999, 1000] }), false)
  assert.equal(fmt.matchesWindow(app, { ...app, rect: undefined }), false)
  assert.equal(fmt.matchesWindow({ hwnd: 1 }, { hwnd: '1' }), true)
  assert.equal(fmt.matchesWindow({ hwnd: 1, pid: null }, { hwnd: 1 }), true)
  assert.equal(fmt.matchesWindow({ hwnd: 1, pid: 2 }, { hwnd: 1 }), false)
  assert.equal(fmt.matchesWindow(null, app), false)
  assert.equal(fmt.matchesWindow(app, null), false)

  const steps = []
  const toStep = (x, y) => { steps.push([x, y]); return { x: x / 10, y: y / 10, clamped: false } }
  const edit = fmt.describeFocus({
    field: { role: 'edit', name: '输入框', rect: [100, 900, 400, 60], sensitive: false }, app, cdpFocus: null, toStep,
  })
  assert.equal(edit.liveEditable, true)
  assert.equal(edit.liveSensitive, false)
  assert.match(edit.line, /^Focus: edit "输入框" \(30,93\).*\[source=uia, confidence=high\]$/)
  assert.deepEqual(steps, [[300, 930]])
  const clamped = fmt.describeFocus({
    field: { role: 'edit', name: 'Edge', rect: [100, 900, 400, 60] }, app, toStep: () => ({ x: 1, y: 2, clamped: true }),
  })
  assert.doesNotMatch(clamped.line, /\(1,2\)/)
  const secret = fmt.describeFocus({
    field: { role: 'edit', name: '', rect: [100, 900, 400, 60], sensitive: true }, app, toStep,
  })
  assert.equal(secret.liveEditable, false)
  assert.equal(secret.liveSensitive, true)
  assert.match(secret.line, /^Focus: \[SENSITIVE\] edit "\(sensitive field\)" \(30,93\) — input blocked; ask the user to type it \[source=uia, confidence=high\]$/)
  const container = fmt.describeFocus({
    field: { role: 'document', name: 'app window', className: 'Chrome_RenderWidgetHostHWND' }, app, toStep,
  })
  assert.match(container.line, /^Focus: none detected \(UIA only returned the document container "app window"/)
  assert.equal(container.liveEditable, false)
  assert.equal(container.liveSensitive, false)
  const editableDoc = fmt.describeFocus({
    field: { role: 'document', name: 'Doc', className: 'ProseMirror' }, app, toStep,
  })
  assert.equal(editableDoc.liveEditable, true)
  assert.match(editableDoc.line, /\(editable\).*\[source=uia, confidence=high\]/)
  const none = fmt.describeFocus({ field: null, app, cdpFocus: null, toStep })
  assert.equal(none.line, 'Focus: no focused editable/text control detected [source=none, confidence=low]')

  const cdp = fmt.describeFocus({
    field: null,
    app,
    cdpFocus: { tag: 'div', editable: true, sensitive: false, label: '输入消息', className: 'tiptap ProseMirror', contentEditable: true, focusedByClass: true },
    toStep,
  })
  assert.equal(cdp.liveEditable, true)
  assert.equal(cdp.liveSensitive, false)
  assert.match(cdp.line, /^Focus: contenteditable "输入消息" \[class=tiptap ProseMirror\] \(focused class\) \(editable\) \[source=cdp, confidence=high\]$/)
  const cdpSecret = fmt.describeFocus({
    field: null,
    app,
    cdpFocus: { tag: 'input', type: 'password', editable: true, sensitive: true, label: 'secret-label', className: '', contentEditable: false },
    toStep,
  })
  assert.equal(cdpSecret.liveEditable, false)
  assert.equal(cdpSecret.liveSensitive, true)
  assert.doesNotMatch(cdpSecret.line, /secret-label/)
  assert.match(cdpSecret.line, /^Focus: \[SENSITIVE\] input "Password field \[password field - input blocked\]"/)
  const cdpEmpty = fmt.describeFocus({
    field: { role: 'edit', name: 'Sensitive UIA', sensitive: true }, app, cdpFocus: {}, toStep,
  })
  assert.equal(cdpEmpty.liveSensitive, false)
  assert.equal(cdpEmpty.liveEditable, false)
  assert.match(cdpEmpty.line, /^Focus: element "\(unnamed\)"/)

  const last = fmt.formatLastInputLine({
    lastInput: { kind: 'type', name: '输入框', role: 'edit', x: 500, y: 930, window: '100', at: 99000 },
    now: 100000, appHwnd: '100', liveEditable: false, liveSensitive: false,
  })
  assert.equal(last, 'Last input target: edit "输入框" (500,930) — from recent type 1.0s ago (not live focus; derived from last action) [source=last-action, confidence=low]')
  assert.match(fmt.formatLastInputLine({
    lastInput: { kind: 'type', name: 'x', at: 90000, x: 1, y: 2, window: '100' }, now: 100000, appHwnd: '100',
  }), /from recent type 10\.0s ago/)
  assert.equal(fmt.formatLastInputLine({
    lastInput: { kind: 'type', name: 'x', at: 89999, window: '100' }, now: 100000, appHwnd: '100',
  }), null)
  assert.equal(fmt.formatLastInputLine({
    lastInput: { kind: 'type', name: 'x', at: 100001, window: '100' }, now: 100000, appHwnd: '100',
  }), null)
  assert.equal(fmt.formatLastInputLine({
    lastInput: { kind: 'type', name: 'x', at: 99000, window: '999' }, now: 100000, appHwnd: '100',
  }), null)
  assert.match(fmt.formatLastInputLine({
    lastInput: { kind: 'type', name: 'x', at: 99000, window: 100, x: null, y: null }, now: 100000, appHwnd: '100',
  }), /^Last input target: "x" — from recent type 1\.0s ago/)
  assert.match(fmt.formatLastInputLine({
    lastInput: { kind: 'type', name: 'x', at: 99000, window: '999', x: null, y: null }, now: 100000, appHwnd: null,
  }), /^Last input target: "x" — from recent type 1\.0s ago/)
  assert.equal(fmt.formatLastInputLine({
    lastInput: { kind: 'type', name: 'x', at: 99000, window: '100' }, now: 100000, appHwnd: '100', liveEditable: true,
  }), null)
  assert.equal(fmt.formatLastInputLine({
    lastInput: { kind: 'type', name: 'x', at: 99000, window: '100' }, now: 100000, appHwnd: '100', liveSensitive: true,
  }), null)
  assert.equal(fmt.formatLastInputLine({ lastInput: null, now: 100000, appHwnd: '100' }), null)
})

test('phase6 live-frames-capture split extracts request, surface, metadata and lastSnap helpers', async () => {
  const mainSrc = readFileSync(new URL('runtime/live-frames-capture.js', root), 'utf8')
  const stateSrc = readFileSync(new URL('runtime/live-frames-capture-state.js', root), 'utf8')
  assert.ok(REQUIRED_PATHS.includes('runtime/live-frames-capture-state.js'))
  assert.ok(existsSync(fileURLToPath(new URL('runtime/live-frames-capture-state.js', root))))
  assert.ok(mainSrc.split(/\r?\n/).length < 95, 'live-frames-capture.js should keep captureFrame orchestration only')
  assert.ok(stateSrc.split(/\r?\n/).length < 125, 'live-frames-capture-state.js should group capture state helpers')
  assert.match(mainSrc, /from '\.\/live-frames-capture-state\.js'/)
  assert.match(mainSrc, /buildCaptureRequest\(\{/)
  assert.match(mainSrc, /normalizeCaptureRect\(/)
  assert.match(mainSrc, /applyGuardSurface\(/)
  assert.match(mainSrc, /buildFrameMeta\(/)
  assert.match(mainSrc, /buildLastSnap\(/)
  assert.match(mainSrc, /sameFrameBytes\(/)
  assert.doesNotMatch(mainSrc, /const monPref|const capX = num|function buildCaptureRequest|function buildLastSnap/)
  assert.doesNotMatch(stateSrc, /acquireFrame|bindCapture|liveFrameCaptureMethods/)

  const cap = await import('../runtime/live-frames-capture.js')
  const state = await import('../runtime/live-frames-capture-state.js')
  assert.deepEqual(Object.keys(cap.liveFrameCaptureMethods), ['captureFrame'])
  assert.deepEqual(Object.keys(state).sort(), [
    'applyGuardSurface', 'buildCaptureRequest', 'buildFrameMeta', 'buildLastSnap', 'normalizeCaptureRect', 'sameFrameBytes',
  ])

  const baseReq = {
    monitor: null, fallbackMonitor: 'auto', snapMaxEdge: 1000, snapQuality: 80,
    som: false, canSnap: true, snapCrop: { x: 1 }, prev: null, reuseSample: false,
  }
  const plainReq = state.buildCaptureRequest(baseReq)
  assert.strictEqual(plainReq.request, plainReq.opts)
  assert.deepEqual(plainReq.opts, { maxEdge: 1000, quality: 80, monitor: 'auto' })
  assert.deepEqual(state.buildCaptureRequest({ ...baseReq, monitor: ' 2 ' }).request, { maxEdge: 1000, quality: 80, monitor: '2' })
  assert.deepEqual(state.buildCaptureRequest({ ...baseReq, monitor: '  ', fallbackMonitor: '1' }).opts, { maxEdge: 1000, quality: 80, monitor: '1' })
  const somDisabled = state.buildCaptureRequest({ ...baseReq, som: true, canSnap: false })
  assert.strictEqual(somDisabled.request, somDisabled.opts)
  assert.deepEqual(somDisabled.request, plainReq.opts)
  const prev = {
    ref: 'r1', capture: { x: 1, y: 2, w: 3, h: 4 }, visualHash: 'v1', pixelHash: 'p1', itemsSig: 's1',
    fg: { hwnd: 100, title: 'T' }, monitor: { index: 2 }, items: [{ id: 1 }], fullItems: [{ id: 9 }],
  }
  const somReq = state.buildCaptureRequest({ ...baseReq, som: true, snapCrop: { x: 1, y: 2, w: 3, h: 4 }, prev, reuseSample: true })
  assert.deepEqual(somReq.request, {
    maxEdge: 1000, quality: 80, monitor: 'auto', numbers: true, crop: { x: 1, y: 2, w: 3, h: 4 },
    reuseSample: true, prevItems: [{ id: 9 }],
    reuse: {
      hwnd: '100', title: 'T', capture: prev.capture, visualHash: 'v1', pixelHash: 'p1', itemsSig: 's1',
      maxEdge: 1000, quality: 80, monitorIndex: 2,
    },
  })
  const fallbackItemsReq = state.buildCaptureRequest({ ...baseReq, som: true, prev: { ...prev, fullItems: [], items: [{ id: 8 }], monitor: {} } })
  assert.deepEqual(fallbackItemsReq.request.prevItems, [{ id: 8 }])
  assert.equal('monitorIndex' in fallbackItemsReq.request.reuse, false)
  assert.equal('reuseSample' in fallbackItemsReq.request, false)
  const noReuseReq = state.buildCaptureRequest({ ...baseReq, som: true, prev: { ...prev, visualHash: '' } })
  assert.equal('reuse' in noReuseReq.request, false)
  assert.equal('prevItems' in noReuseReq.request, true)
  const pendingReq = state.buildCaptureRequest({ ...baseReq, som: true, prev: { ...prev, ref: null, pending: true } })
  assert.equal(pendingReq.request.reuse.visualHash, 'v1', 'a pending snapshot with retained hashes can still offer reuse')
  assert.equal(state.buildCaptureRequest({ ...baseReq, som: true, prev: { ...prev, ref: null, pending: true, itemsSig: '' } }).request.reuse, undefined)
  assert.equal(state.sameFrameBytes({ jpeg: Buffer.from('same') }, { ref: null, pending: true, jpeg: Buffer.from('same') }, false), false)
  const beforeReq = state.buildCaptureRequest({
    ...baseReq, som: true, beforeDiff: true, beforeTarget: { x: 1.4, y: 2.6, w: 3.2, h: 4.8 },
  })
  assert.equal(beforeReq.request.beforeDiff, true)
  assert.deepEqual(beforeReq.request.beforeTarget, [1, 3, 3, 5])
  const settleReq = state.buildCaptureRequest({ ...baseReq, som: true, settleCheck: true })
  assert.equal(settleReq.request.settleCheck, true)
  assert.equal('settleCheck' in state.buildCaptureRequest({ ...baseReq, som: false, settleCheck: true }).request, false)
  const prefetchReq = state.buildCaptureRequest({ ...baseReq, som: true, usePrefetch: true })
  assert.equal(prefetchReq.request.usePrefetch, true)
  assert.equal('usePrefetch' in state.buildCaptureRequest({ ...baseReq, som: false, usePrefetch: true }).request, false)
  const deferReq = state.buildCaptureRequest({ ...baseReq, som: true, deferUnstable: true })
  assert.equal(deferReq.request.deferUnstable, true)
  assert.equal('deferUnstable' in state.buildCaptureRequest({ ...baseReq, som: false, deferUnstable: true }).request, false)

  const samePrev = { ref: 'r', jpeg: Buffer.from('same') }
  assert.equal(state.sameFrameBytes({ jpeg: Buffer.from('same') }, samePrev, false), true)
  assert.equal(state.sameFrameBytes({ jpeg: Buffer.from('diff') }, samePrev, false), false)
  assert.equal(state.sameFrameBytes({ jpeg: Buffer.from('same') }, samePrev, true), false)
  assert.equal(state.sameFrameBytes({ jpeg: new Uint8Array([115, 97, 109, 101]) }, samePrev, false), true)
  assert.equal(state.sameFrameBytes({ jpeg: Buffer.from('same') }, { ref: 'r', jpeg: new Uint8Array([115, 97, 109, 101]) }, false), false)
  assert.equal(state.sameFrameBytes({ jpeg: Buffer.from('same') }, { jpeg: Buffer.from('same') }, false), false)
  assert.equal(state.sameFrameBytes({ jpeg: null }, samePrev, false), false)

  assert.deepEqual(
    state.normalizeCaptureRect({ capture: { x: '10', y: 20, w: 300, h: '200', mode: 'window' } }, false, null),
    { x: 10, y: 20, w: 300, h: 200, mode: 'window' },
  )
  assert.deepEqual(state.normalizeCaptureRect({ capture: { x: 1, y: 2, w: 3, h: 4, mode: '' } }, false, null), { x: 1, y: 2, w: 3, h: 4 })
  assert.equal(state.normalizeCaptureRect({ capture: { x: true, y: 0, w: 1, h: 1 } }, false, null), null)
  assert.equal(state.normalizeCaptureRect({ capture: { x: 0, y: 0, w: 0, h: 1 } }, false, null), null)
  assert.equal(state.normalizeCaptureRect({ capture: { x: 0, y: 0, w: 1, h: -1 } }, false, null), null)
  const prevCapture = { x: 1, y: 2, w: 3, h: 4 }
  const reusedCapture = state.normalizeCaptureRect({}, true, { capture: prevCapture })
  assert.deepEqual(reusedCapture, prevCapture)
  assert.notStrictEqual(reusedCapture, prevCapture)
  assert.deepEqual(state.normalizeCaptureRect({ capture: { x: 5, y: 6, w: 7, h: 8 } }, true, { capture: prevCapture }), { x: 5, y: 6, w: 7, h: 8 })
  assert.equal(state.normalizeCaptureRect({}, true, {}), null)

  {
    const calls = []
    const guard = { bounds: null, setSurface: (s, m) => calls.push(['set', s, m]), clearSurface: () => calls.push(['clear']) }
    state.applyGuardSurface({ guard, img: { monitor: { index: 2 } }, capture: { x: 1, y: 2, w: 3, h: 4 }, reused: false, prev: null, screenBounds: null })
    assert.deepEqual(guard.bounds, { x: 1, y: 2, width: 3, height: 4 })
    assert.deepEqual(calls, [['set', { x: 1, y: 2, width: 3, height: 4 }, { monitor: { index: 2 } }]])
  }
  {
    const calls = []
    const guard = { bounds: null, setSurface: (s, m) => calls.push(['set', s, m]), clearSurface: () => calls.push(['clear']) }
    state.applyGuardSurface({
      guard, img: { monitor: null }, capture: { x: 1, y: 2, w: 3, h: 4 }, reused: true,
      prev: { monitor: { index: 9 } }, screenBounds: null,
    })
    assert.deepEqual(calls, [['set', { x: 1, y: 2, width: 3, height: 4 }, { monitor: { index: 9 } }]])
  }
  {
    const calls = []
    const guard = { bounds: null, setSurface: (s, m) => calls.push(['set', s, m]), clearSurface: () => calls.push(['clear']) }
    state.applyGuardSurface({
      guard, img: { monitor: { index: 3 }, screen: { left: 5, top: 6, width: 200, height: 100 } },
      capture: null, reused: false, prev: null, screenBounds: null,
    })
    assert.deepEqual(guard.bounds, { x: 5, y: 6, width: 200, height: 100 })
    assert.deepEqual(calls, [['set', { x: 5, y: 6, width: 200, height: 100 }, { monitor: { index: 3 } }]])
  }
  {
    const calls = []
    const guard = { bounds: null, setSurface: (s, m) => calls.push(['set', s, m]), clearSurface: () => calls.push(['clear']) }
    const bounds = { x: 7, y: 8, width: 900, height: 700 }
    state.applyGuardSurface({ guard, img: { screen: {} }, capture: null, reused: false, prev: null, screenBounds: bounds })
    assert.deepEqual(guard.bounds, bounds)
    assert.notStrictEqual(guard.bounds, bounds)
    assert.deepEqual(calls, [['set', bounds, { monitor: null }]])
  }
  {
    const calls = []
    const guard = { bounds: { x: 1, y: 1, width: 1, height: 1 }, setSurface: (s, m) => calls.push(['set', s, m]), clearSurface: () => calls.push(['clear']) }
    state.applyGuardSurface({ guard, img: { screen: {} }, capture: null, reused: false, prev: null, screenBounds: null })
    assert.deepEqual(calls, [['clear']])
    state.applyGuardSurface({ guard, img: { screen: {} }, capture: null, reused: true, prev: null, screenBounds: null })
    assert.deepEqual(calls, [['clear']])
    assert.deepEqual(guard.bounds, { x: 1, y: 1, width: 1, height: 1 })
  }
  assert.doesNotThrow(() => state.applyGuardSurface({ guard: null, img: {}, capture: { x: 1, y: 2, w: 3, h: 4 }, reused: false, prev: null, screenBounds: null }))
  {
    const guard = { bounds: null }
    state.applyGuardSurface({ guard, img: { monitor: { index: 1 } }, capture: { x: 0, y: 0, w: 9, h: 9 }, reused: false, prev: null, screenBounds: null })
    assert.deepEqual(guard.bounds, { x: 0, y: 0, width: 9, height: 9 })
  }

  const prevMeta = { width: 1, height: 2, scaledWidth: 1, scaledHeight: 2, screenWidth: 3, screenHeight: 4, dpi: 96, bytes: 5 }
  assert.deepEqual(
    state.buildFrameMeta({ img: { foreground: { dpi: 144 } }, capture: null, reused: true, prev: { meta: prevMeta }, snapMaxEdge: 1000 }),
    { ...prevMeta, dpi: 144 },
  )
  assert.equal(
    state.buildFrameMeta({ img: {}, capture: null, reused: true, prev: { meta: { ...prevMeta, dpi: null } }, snapMaxEdge: 1000 }).dpi,
    null,
  )
  assert.deepEqual(
    state.buildFrameMeta({
      img: { jpeg: Buffer.from('abc'), width: 5000, height: 4000, foreground: { dpi: 120 } },
      capture: { w: 4000, h: 2000 }, reused: false, prev: null, snapMaxEdge: 1000,
    }),
    { width: 4000, height: 2000, scaledWidth: 1000, scaledHeight: 500, screenWidth: 5000, screenHeight: 4000, dpi: 120, bytes: 3 },
  )
  assert.deepEqual(
    state.buildFrameMeta({
      img: { width: 4000, height: 2000, scaledWidth: 333, scaledHeight: 444 },
      capture: null, reused: false, prev: null, snapMaxEdge: 1000,
    }),
    { width: 4000, height: 2000, scaledWidth: 333, scaledHeight: 444, screenWidth: 4000, screenHeight: 2000, dpi: null, bytes: null },
  )
  assert.deepEqual(
    state.buildFrameMeta({
      img: { width: 2880, height: 1920, screen: {}, jpeg: Buffer.from('x') },
      capture: null, reused: false, prev: null, snapMaxEdge: 1000,
    }),
    { width: 2880, height: 1920, scaledWidth: 1000, scaledHeight: 667, screenWidth: 2880, screenHeight: 1920, dpi: null, bytes: 1 },
  )
  assert.deepEqual(
    state.buildFrameMeta({ img: { screen: {}, bytes: 123 }, capture: null, reused: false, prev: null, snapMaxEdge: 1000 }),
    { width: null, height: null, scaledWidth: null, scaledHeight: null, screenWidth: null, screenHeight: null, dpi: null, bytes: 123 },
  )
  assert.deepEqual(
    state.buildFrameMeta({
      img: { width: 1, height: 1 },
      capture: { w: 1, h: 1 }, reused: false, prev: null, snapMaxEdge: 1000,
    }),
    { width: 1, height: 1, scaledWidth: 2, scaledHeight: 2, screenWidth: 1, screenHeight: 1, dpi: null, bytes: null },
  )
  assert.deepEqual(
    state.buildFrameMeta({
      img: { width: 1000, height: 500 },
      capture: null, reused: false, prev: null, snapMaxEdge: 1000,
    }),
    { width: 1000, height: 500, scaledWidth: 1000, scaledHeight: 500, screenWidth: 1000, screenHeight: 500, dpi: null, bytes: null },
  )

  {
    const img = { jpeg: Buffer.from('new') }
    const fullItems = [{ id: 1 }]
    const snap = state.buildLastSnap({
      img, prev: null, ref: 'r1', meta: { dpi: 96 }, fg: null, capture: null, reused: false, sameBytes: false,
      items: [{ id: 1 }], fullItems, monitor: null, monitorCount: null,
    })
    assert.equal(typeof snap.key, 'symbol')
    assert.equal(snap.repeatImage, false)
    assert.equal(snap.jpeg.toString(), 'new')
    assert.notStrictEqual(snap.jpeg, img.jpeg)
    img.jpeg[0] = 0
    assert.equal(snap.jpeg.toString(), 'new')
    assert.equal(snap.fullItems, fullItems)
    assert.equal(snap.monitor, null)
    assert.equal(snap.monitorCount, null)
    assert.equal(snap.visualHash, null)
  }
  {
    const prevJpeg = Buffer.from('old')
    const prev = { jpeg: prevJpeg, visualHash: 'oldv', pixelHash: 'oldp', itemsSig: 'olds', monitor: { index: 2 } }
    const snap = state.buildLastSnap({
      img: { jpeg: Buffer.from('new'), visualHash: '', pixelHash: null, itemsSig: undefined },
      prev, ref: 'r2', meta: {}, fg: {}, capture: {}, reused: true, sameBytes: false,
      items: [], fullItems: [], monitor: { index: 2 }, monitorCount: 3,
    })
    assert.equal(snap.jpeg, prevJpeg)
    assert.equal(snap.repeatImage, true)
    assert.equal(snap.visualHash, 'oldv')
    assert.equal(snap.pixelHash, 'oldp')
    assert.equal(snap.itemsSig, 'olds')
    assert.deepEqual(snap.monitor, { index: 2, count: 3 })
    assert.equal(snap.monitorCount, 3)
  }
  {
    const prevJpeg = Buffer.from('old')
    const prev = { jpeg: prevJpeg, monitor: { index: 9 } }
    const snap = state.buildLastSnap({
      img: { jpeg: Buffer.from('new') }, prev, ref: 'r3', meta: {}, fg: null, capture: null,
      reused: false, sameBytes: true, items: [], fullItems: [], monitor: null, monitorCount: null,
    })
    assert.equal(snap.jpeg, prevJpeg)
    assert.equal(snap.repeatImage, true)
    assert.equal(snap.monitor, null)
    const zeroCount = state.buildLastSnap({
      img: { jpeg: Buffer.from('new') }, prev: { jpeg: prevJpeg }, ref: 'r4', meta: {}, fg: null, capture: null,
      reused: false, sameBytes: false, items: [], fullItems: [], monitor: { index: 1 }, monitorCount: 0,
    })
    assert.deepEqual(zeroCount.monitor, { index: 1 })
    assert.equal(zeroCount.monitorCount, 0)
  }
})

test('phase6 takeover-helper-core split separates state lifecycle and stop polling', async () => {
  const coreSrc = readFileSync(new URL('runtime/takeover-helper-core.js', root), 'utf8')
  const stateSrc = readFileSync(new URL('runtime/takeover-helper-state.js', root), 'utf8')
  const pollSrc = readFileSync(new URL('runtime/takeover-helper-poll.js', root), 'utf8')
  for (const rel of [
    'runtime/takeover-helper-core.js', 'runtime/takeover-helper-state.js', 'runtime/takeover-helper-poll.js',
  ]) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(coreSrc.split(/\r?\n/).length < 15, 'core should only merge the method groups')
  assert.ok(stateSrc.split(/\r?\n/).length < 100, 'state/lifecycle module should stay focused')
  assert.ok(pollSrc.split(/\r?\n/).length < 80, 'poll/resolution module should stay focused')
  assert.match(stateSrc, /from 'node:fs'/)
  assert.match(stateSrc, /activeHelpers, writeJsonAtomic/)
  assert.match(pollSrc, /from 'node:timers\/promises'/)
  assert.match(pollSrc, /DEFAULT_MESSAGE_WAIT_MS, readJson/)
  assert.doesNotMatch(coreSrc, /node:fs|node:timers/)
  assert.doesNotMatch(stateSrc, /pollStop\(|waitForResolution\(/)
  assert.doesNotMatch(pollSrc, /finishAndStop\(|_writeState\(/)

  const state = await import('../runtime/takeover-helper-state.js')
  const poll = await import('../runtime/takeover-helper-poll.js')
  const core = await import('../runtime/takeover-helper-core.js')
  assert.deepEqual(Object.keys(state), ['takeoverHelperStateMethods'])
  assert.deepEqual(Object.keys(poll), ['takeoverHelperPollMethods'])
  assert.deepEqual(Object.keys(core), ['takeoverHelperCoreMethods'])
  const stateNames = ['_cleanupFiles', '_writeState', 'begin', 'update', 'finishAndStop', 'stop']
  const pollNames = ['onStop', 'pollStop', 'wasTakeoverStop', 'readResolution', 'waitForResolution']
  assert.deepEqual(Object.keys(state.takeoverHelperStateMethods).sort(), [...stateNames].sort())
  assert.deepEqual(Object.keys(poll.takeoverHelperPollMethods).sort(), [...pollNames].sort())
  assert.deepEqual(Object.keys(core.takeoverHelperCoreMethods).sort(), [...stateNames, ...pollNames].sort())
  for (const name of stateNames) assert.equal(core.takeoverHelperCoreMethods[name], state.takeoverHelperStateMethods[name])
  for (const name of pollNames) assert.equal(core.takeoverHelperCoreMethods[name], poll.takeoverHelperPollMethods[name])

  const { TakeoverHelper } = await import('../takeover.js')
  const { activeHelpers } = await import('../runtime/takeover-ipc.js')
  const dir = mkdtempSync(join(tmpdir(), 'takeover-split-'))
  try {
    let now = 500000
    const helper = new TakeoverHelper({ dataDir: dir, platform: 'win32', now: () => now })
    helper.started = true
    helper.begin('split-check')
    assert.equal(helper.state.phase, 'thinking')
    assert.equal(helper.state.goal, 'split-check')
    assert.equal(JSON.parse(readFileSync(helper.paths.state, 'utf8')).goal, 'split-check')
    now += 50
    helper.update({ phase: 'acting', thought: 'clicking' })
    assert.equal(JSON.parse(readFileSync(helper.paths.state, 'utf8')).phase, 'acting')

    const seen = []
    const off = helper.onStop((stop) => seen.push(stop))
    writeFileSync(helper.paths.stop, JSON.stringify({ at: 77, source: 'hotkey', reason: 'manual', takeover: true }), 'utf8')
    const stop = helper.pollStop()
    assert.deepEqual(stop, { reason: 'manual', source: 'hotkey', takeover: true, at: 77 })
    assert.equal(helper.pollStop(), null)
    assert.equal(helper.wasTakeoverStop(), true)
    assert.deepEqual(seen, [stop])
    off()

    writeFileSync(helper.paths.resolution, JSON.stringify({ action: 'continue', text: 'go', source: 'hud', at: 9 }), 'utf8')
    assert.deepEqual(helper.readResolution(), { action: 'continue', text: 'go', source: 'hud', at: 9 })
    assert.equal(existsSync(helper.paths.resolution), false)
    assert.equal(await helper.waitForResolution(undefined, { aborted: true }), null)

    let killed = false
    helper.started = true
    helper.child = { kill() { killed = true } }
    activeHelpers.set(dir, helper)
    helper.finishAndStop({ phase: 'done', message: 'finished', holdMs: 0 })
    assert.equal(killed, true)
    assert.equal(helper.finished, true)
    assert.equal(helper.started, false)
    assert.equal(helper.state.active, false)
    assert.equal(helper.state.phase, 'done')
    assert.equal(helper.state.message, 'finished')
    assert.equal(activeHelpers.has(dir), false)
    assert.equal(existsSync(helper.paths.state), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('phase6 guard-actions-verify split extracts rect, focus drift, cache and outcome helpers', async () => {
  const verifySrc = readFileSync(new URL('runtime/guard-actions-verify.js', root), 'utf8')
  const helperSrc = readFileSync(new URL('runtime/guard-actions-verify-helpers.js', root), 'utf8')
  for (const rel of ['runtime/guard-actions-verify.js', 'runtime/guard-actions-verify-helpers.js']) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(verifySrc.split(/\r?\n/).length < 100, 'verify module should only orchestrate after/afterMark')
  assert.ok(helperSrc.split(/\r?\n/).length < 70, 'verify helpers should stay small and shared')
  assert.match(verifySrc, /verifyRegionRect,/)
  assert.match(verifySrc, /clearObservationCache,/)
  assert.match(verifySrc, /focusChangedMidAction,/)
  assert.match(verifySrc, /strayedOutcome,/)
  assert.match(verifySrc, /windowChangedAfter,/)
  assert.doesNotMatch(verifySrc, /const \[fx, fy, fw, fh\]/)
  assert.doesNotMatch(verifySrc, /this\.observation = null/)
  assert.doesNotMatch(helperSrc, /from 'node:/)

  const helper = await import('../runtime/guard-actions-verify-helpers.js')
  const verify = await import('../runtime/guard-actions-verify.js')
  const regionCalls = []
  const ctx = {
    regionPx(step, frame) { regionCalls.push([step.action, frame]); return { x: 1, y: 2, w: 3, h: 4 } },
  }
  const plain = { action: 'click' }
  const before = { focus: { field: { rect: [102, 255, 50, 20] } } }
  assert.deepEqual(helper.verifyRegionRect(ctx, plain, before, { left: 0, top: 0 }, null), { x: 1, y: 2, w: 3, h: 4 })
  assert.deepEqual(
    helper.verifyRegionRect(ctx, { action: 'type' }, before, { left: 0, top: 0 }, { left: 100, top: 200 }),
    { x: 0, y: 45, w: 70, h: 40 },
  )
  assert.deepEqual(regionCalls[0], ['click', { left: 0, top: 0 }])

  assert.equal(helper.focusChangedMidAction({ focusBefore: null }, { action: 'type' }, { hwnd: 1 }), false)
  assert.equal(helper.focusChangedMidAction({ focusBefore: { hwnd: 1 } }, { action: 'click' }, { hwnd: 2 }), false)
  assert.equal(helper.focusChangedMidAction({ focusBefore: { hwnd: 1 } }, { action: 'type' }, { hwnd: 1 }), false)
  assert.equal(helper.focusChangedMidAction({ focusBefore: { hwnd: 1 } }, { action: 'press' }, { hwnd: 2 }), true)
  assert.equal(helper.focusChangedMidAction({ focusBefore: { hwnd: 1 } }, { action: 'type' }, {}), true)

  const cache = { observation: 1, ocr: 2, numbered: 3, numbers: 4 }
  helper.clearObservationCache(cache)
  assert.deepEqual(cache, { observation: null, ocr: null, numbered: null, numbers: null })

  const notes = []
  const strayCtx = {
    focusBefore: { hwnd: 5 },
    noteProgress: (sig) => notes.push(sig),
    signature: (step, hwnd) => `${step.action}:${hwnd}`,
  }
  const stray = helper.strayedOutcome(strayCtx, { action: 'type' }, { app: { hwnd: 77 } })
  assert.equal(strayCtx.focusBefore, null)
  assert.deepEqual(notes, ['type:77'])
  assert.equal(stray.status, 'strayed')
  assert.equal(stray.classification, 'WindowChanged')
  assert.equal(stray.action, 'InspectNewWindow')
  assert.equal(stray.stop, true)
  assert.match(stray.message, /target changed mid-action/)

  assert.equal(helper.windowChangedAfter({ app: null }, { hwnd: 1 }), null)
  assert.equal(helper.windowChangedAfter({ app: { hwnd: 1 } }, { hwnd: 1 }), false)
  assert.equal(helper.windowChangedAfter({ app: { hwnd: 1 } }, { hwnd: 2 }), true)

  let now = 1000
  const afterCtx = {
    settle: 0, now: () => now, shouldVerify: () => true,
    focusBefore: { hwnd: 5 }, observation: { old: true }, ocr: {}, numbered: [1], numbers: [2],
    freshFrame: async () => ({ png: 'after' }),
    driver: { foreground: async () => ({ hwnd: 9 }), compare: async () => { throw Error('should not compare') } },
    regionPx: () => { throw Error('should not measure') },
    noteProgress() {}, signature: () => 'sig', outcome() { throw Error('should not classify') },
  }
  const afterResult = await verify.guardActionVerifyMethods.after.call(
    afterCtx, { action: 'type' }, { app: { hwnd: 77 }, frame: { png: 'before' } }, { actedAt: 1000 },
  )
  assert.equal(afterResult.status, 'strayed')
  assert.equal(afterCtx.focusBefore, null)
  assert.equal(afterCtx.observation, null)
  assert.equal(afterCtx.ocr, null)

  const markCtx = {
    settle: 0, now: () => 1000,
    view: () => ({ x: 0, y: 0, width: 100, height: 100 }),
    regionPx: () => ({ x: 1, y: 2, w: 3, h: 4 }),
    focusBefore: { hwnd: 5 }, observation: { old: true }, ocr: {}, numbered: [1], numbers: [2], unverified: false,
    driver: { foreground: async () => ({ hwnd: 5 }), diffMark: async () => null },
    noteProgress() {}, signature: () => 'sig', outcome() { throw Error('should not classify') },
  }
  const markResult = await verify.guardActionVerifyMethods.afterMark.call(
    markCtx, { action: 'click' }, { mark: { left: 0, top: 0, width: 100, height: 100 } }, { actedAt: 1000 },
  )
  assert.equal(markResult.status, 'skipped')
  assert.equal(markCtx.focusBefore, null)
  assert.equal(markCtx.unverified, true)
  assert.equal(markCtx.observation, null)
})

test('phase6 observation split separates grid math, control mapping and capture binding behind the facade', async () => {
  const facadeSrc = readFileSync(new URL('runtime/observation.js', root), 'utf8')
  const gridSrc = readFileSync(new URL('runtime/observation-grid.js', root), 'utf8')
  const controlsSrc = readFileSync(new URL('runtime/observation-controls.js', root), 'utf8')
  const bindSrc = readFileSync(new URL('runtime/observation-bind.js', root), 'utf8')
  for (const rel of [
    'runtime/observation.js', 'runtime/observation-grid.js',
    'runtime/observation-controls.js', 'runtime/observation-bind.js',
  ]) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.ok(facadeSrc.split(/\r?\n/).length < 12, 'observation.js should stay a pure re-export facade')
  assert.ok(gridSrc.split(/\r?\n/).length < 30, 'grid module should stay focused on coordinate math')
  assert.ok(controlsSrc.split(/\r?\n/).length < 90, 'controls module should stay focused on row mapping/redaction')
  assert.ok(bindSrc.split(/\r?\n/).length < 50, 'bind module should stay focused on capture binding')
  assert.match(facadeSrc, /export \{ sameSurface, toGrid, fromGrid \} from '\.\/observation-grid\.js'/)
  assert.match(facadeSrc, /export \{ mapControls \} from '\.\/observation-controls\.js'/)
  assert.match(facadeSrc, /export \{ bindCapture \} from '\.\/observation-bind\.js'/)
  assert.doesNotMatch(facadeSrc, /function |const validNum|class /)
  assert.match(controlsSrc, /from '\.\/observation-grid\.js'/)
  assert.match(controlsSrc, /isSensitiveControl, safeControlName/)
  assert.doesNotMatch(gridSrc, /from 'node:|from '\.\.\//)
  assert.doesNotMatch(bindSrc, /from 'node:|from '\.\.\//)

  const grid = await import('../runtime/observation-grid.js')
  const controls = await import('../runtime/observation-controls.js')
  const bind = await import('../runtime/observation-bind.js')
  const facade = await import('../runtime/observation.js')
  assert.deepEqual(Object.keys(grid).sort(), ['fromGrid', 'sameSurface', 'toGrid', 'validNum'])
  assert.deepEqual(Object.keys(controls), ['mapControls'])
  assert.deepEqual(Object.keys(bind), ['bindCapture'])
  assert.deepEqual(Object.keys(facade).sort(), ['bindCapture', 'fromGrid', 'mapControls', 'sameSurface', 'toGrid'])
  assert.equal(facade.sameSurface, grid.sameSurface)
  assert.equal(facade.toGrid, grid.toGrid)
  assert.equal(facade.fromGrid, grid.fromGrid)
  assert.equal(facade.mapControls, controls.mapControls)
  assert.equal(facade.bindCapture, bind.bindCapture)

  assert.equal(grid.sameSurface({ x: '0', y: '0', width: '100', height: '50' }, { x: 0, y: 0, width: 100, height: 50 }), true)
  assert.equal(grid.sameSurface({ x: 0, y: 0, width: 100, height: 50 }, { x: 1, y: 0, width: 100, height: 50 }), false)
  const view = { x: 100, y: 200, width: 800, height: 600 }
  assert.deepEqual(grid.toGrid(view, 100, 200), { x: 0, y: 0, clamped: false })
  assert.deepEqual(grid.toGrid(view, 99, 200), { x: 0, y: 0, clamped: true })
  assert.deepEqual(grid.fromGrid(view, 500, 500), { x: 500, y: 500 })
  assert.deepEqual(grid.fromGrid({ x: 0, y: 0, width: 1, height: 1 }, 1000, 1000, true), { x: 0, y: 0 })

  const items = controls.mapControls([
    { x: 100, y: 100, w: 200, h: 100, id: 2, name: 'Send', role: 'button', iid: 'i1', invoke: true, window: '9' },
    { x: 150, y: 150, w: 50, h: 20, name: 'Password', role: 'edit', isPassword: true, automationId: 'pw' },
    { x: 160, y: 160, w: 50, h: 20, id: '1', name: 'Normal' },
  ], { hwnd: 5 }, { x: 0, y: 0, width: 1000, height: 1000 }, true)
  assert.deepEqual(items.map((it) => [it.id, it.name, it.sensitive, it.target.window]), [
    [2, 'Send', false, '9'],
    [3, 'Password [password field - input blocked]', true, 5],
    [1, 'Normal', false, 5],
  ])
  assert.equal(items[0].invoke, true)
  assert.equal(items[1].automationId, undefined)
  assert.equal(items[1].isPassword, true)

  const calls = []
  const guard = {
    observation: { id: 'old' }, numbered: [1], numbers: [1],
    adoptSnapshot: () => ({ id: 'new', window: 5, title: 'T' }),
    attachSnapshot: (id, meta) => { guard.observation = { id }; calls.push(['attach', id, meta]) },
  }
  const obs = await bind.bindCapture(guard, [{ id: 1 }], { hwnd: 5, title: 'T' }, { ref: 'm' })
  assert.equal(obs.id, 'new')
  assert.deepEqual(calls, [['attach', 'new', { ref: 'm' }]])
  assert.deepEqual(guard.observation, { id: 'new' })
  const mismatchGuard = {
    observation: { id: 'old' }, numbered: [1], numbers: [1],
    adoptSnapshot: () => ({ id: 'new', window: 6 }),
  }
  assert.equal(await bind.bindCapture(mismatchGuard, [{ id: 1 }], { hwnd: 5 }, {}), null)
  assert.equal(mismatchGuard.observation, null)
  assert.equal(mismatchGuard.numbered, null)
  assert.equal(mismatchGuard.numbers, null)
})

test('phase6 workflow replay actions isolates recorded action branches from replay loop', async () => {
  const mainSrc = readFileSync(new URL('runtime/workflow-replay.js', root), 'utf8')
  const actionsSrc = readFileSync(new URL('runtime/workflow-replay-actions.js', root), 'utf8')
  for (const rel of ['runtime/workflow-replay-actions.js', 'runtime/workflow-replay-actions-window.js', 'runtime/workflow-replay-actions-input.js', 'runtime/workflow-replay-actions-pointer.js']) {
    assert.ok(REQUIRED_PATHS.includes(rel), `manifest should require ${rel}`)
    assert.ok(existsSync(fileURLToPath(new URL(rel, root))), `${rel} should exist`)
  }
  assert.match(mainSrc, /from '\.\/workflow-replay-actions\.js'/)
  assert.match(mainSrc, /createReplayActions\(\{/)
  assert.ok(mainSrc.split(/\r?\n/).length < 120, 'workflow-replay.js should stay a compact orchestration loop')
  assert.ok(actionsSrc.split(/\r?\n/).length < 120, 'workflow-replay-actions.js should stay a compact dispatcher/expectation module')
  assert.doesNotMatch(mainSrc, /validate\(|isSensitiveControl|CLICK_ACTIONS|SetValueBrowserField|TypeTargetRefocused|ExpectOcrFallback|browserOnly: true/)
  assert.match(actionsSrc, /from '\.\/workflow-replay-actions-window\.js'/)
  assert.match(actionsSrc, /from '\.\/workflow-replay-actions-input\.js'/)
  assert.match(actionsSrc, /from '\.\/workflow-replay-actions-pointer\.js'/)
  assert.match(actionsSrc, /from '\.\/workflow-replay-helpers\.js'/)
  assert.doesNotMatch(actionsSrc, /appendFileSync|createReplayWindowGuard|createReplayTargetResolver|export async function replay|validate\(|isSensitiveControl|SetValueBrowserField|browserOnly: true/)

  const actionsMod = await import('../runtime/workflow-replay-actions.js')
  const replayMod = await import('../runtime/workflow-replay.js')
  assert.deepEqual(Object.keys(actionsMod), ['createReplayActions'])
  assert.equal(typeof replayMod.replayRich, 'function')

  const calls = []
  const state = { expectedWindow: '5', currentStep: null }
  const guard = { observation: { window: '5' }, async map() { calls.push(['map']); return { window: '5' } } }
  let waitReply = { ok: true }
  const actions = actionsMod.createReplayActions({
    guard,
    state,
    exec: async (s) => { calls.push(['exec', s]); return { result: 'ok' } },
    logDeviation: (...args) => calls.push(['log', ...args]),
    runWait: async (...args) => { calls.push(['wait', ...args]); return waitReply },
    resolveClickTarget: async () => ({ x: 1, y: 2 }),
    verifyResolvedTargetWindow: async () => {},
    sameWindowSafe: (obs) => { calls.push(['safe', obs?.window]) },
    ensureRecordedWindow: async () => { calls.push(['ensure']) },
  })
  assert.deepEqual(Object.keys(actions), ['runAction', 'verifyExpectation'])

  assert.equal(await actions.runAction(0, { action: 'open', text: 'C:\\a.txt', effect: 'none' }), true)
  assert.equal(state.expectedWindow, undefined)
  assert.deepEqual(calls.at(-1), ['exec', { action: 'open', text: 'C:\\a.txt', effect: 'none' }])

  state.expectedWindow = '5'
  assert.equal(await actions.runAction(1, { action: 'bogus' }), false)
  assert.deepEqual(calls.at(-1), ['log', 1, { action: 'bogus' }, 'UnsupportedAction', 'action "bogus" is not supported in recorded workflows'])

  calls.length = 0
  assert.equal(await actions.runAction(2, { action: 'scroll', coords: { x: 3, y: 4 }, effect: 'none' }), true)
  assert.deepEqual(calls, [
    ['map'],
    ['safe', '5'],
    ['exec', { action: 'scroll', dy: 600, effect: 'none', x: 3, y: 4 }],
  ])

  calls.length = 0
  assert.equal(await actions.runAction(3, {
    action: 'type', text: 'abc', effect: 'none', selector: { source: 'cdp', name: 'Email', role: 'textbox' },
  }), true)
  assert.deepEqual(calls, [
    ['map'],
    ['safe', '5'],
    ['exec', { action: 'type', text: 'abc', effect: 'none', browserText: 'Email', browserRole: 'textbox' }],
  ])

  calls.length = 0
  const expectStep = { action: 'click', expect: { text: 'Done', change: true } }
  await actions.verifyExpectation(4, expectStep)
  assert.deepEqual(calls, [['wait', { text: 'Done', ocr: true, change: true }, 3000, expectStep]])

  calls.length = 0
  waitReply = { ok: false }
  await actions.verifyExpectation(5, { action: 'scroll', expect: { title: 'Done' } })
  assert.equal(calls.at(-1)[0], 'log')
  assert.equal(calls.at(-1)[2].action, 'scroll')
  assert.equal(calls.at(-1)[3], 'ExpectMissedVisualFallback')
  assert.match(calls.at(-1)[4], /^expected condition not observed/)
})

test('phase6 workflow replay action modules keep window, input and pointer helpers focused', async () => {
  const windowSrc = readFileSync(new URL('runtime/workflow-replay-actions-window.js', root), 'utf8')
  const inputSrc = readFileSync(new URL('runtime/workflow-replay-actions-input.js', root), 'utf8')
  const pointerSrc = readFileSync(new URL('runtime/workflow-replay-actions-pointer.js', root), 'utf8')
  assert.ok(windowSrc.split(/\r?\n/).length < 50, 'action window helpers should stay compact')
  assert.ok(inputSrc.split(/\r?\n/).length < 150, 'action input handlers should stay focused')
  assert.ok(pointerSrc.split(/\r?\n/).length < 90, 'action pointer handlers should stay focused')
  assert.match(inputSrc, /from '\.\.\/commands\.js'/)
  assert.match(inputSrc, /from '\.\.\/policy\.js'/)
  assert.match(inputSrc, /from '\.\/workflow-replay-helpers\.js'/)
  assert.match(inputSrc, /runTypeOrPress|runSetValue/)
  assert.match(inputSrc, /SENSITIVE_FIELD_REFUSED|SetValueBrowserField/)
  assert.doesNotMatch(inputSrc, /runClick|PreWaitMissed|CLICK_ACTIONS|STATE_CHANGING_ACTIONS/)
  assert.doesNotMatch(pointerSrc, /validate\(|isSensitiveControl|SENSITIVE_FIELD_REFUSED|SetValueBrowserField/)
  assert.match(pointerSrc, /VisualClickFailed|PreWaitMissed|browserOnly: true/)
  assert.doesNotMatch(windowSrc, /validate\(|isSensitiveControl|findRichItem|logDeviation/)

  const windowMod = await import('../runtime/workflow-replay-actions-window.js')
  const inputMod = await import('../runtime/workflow-replay-actions-input.js')
  const pointerMod = await import('../runtime/workflow-replay-actions-pointer.js')
  assert.deepEqual(Object.keys(windowMod), ['createReplayActionWindow'])
  assert.deepEqual(Object.keys(inputMod), ['createReplayInputActions'])
  assert.deepEqual(Object.keys(pointerMod), ['createReplayPointerActions'])

  const wcalls = []
  const wstate = { expectedWindow: undefined, currentStep: null }
  const wh = windowMod.createReplayActionWindow({
    guard: { async map() { wcalls.push(['map']); return { window: '9' } } },
    state: wstate,
    sameWindowSafe: (obs) => wcalls.push(['safe', obs?.window]),
    ensureRecordedWindow: async () => { wcalls.push(['ensure']); wstate.expectedWindow = '9' },
  })
  assert.deepEqual(Object.keys(wh), ['confirmWindow', 'ensureStepWindow', 'prepareStepWindow'])
  await wh.prepareStepWindow({ action: 'type' })
  assert.deepEqual(wcalls, [['ensure']])
  wcalls.length = 0
  await wh.prepareStepWindow({ action: 'type' })
  assert.deepEqual(wcalls, [['map'], ['safe', '9']])
  wcalls.length = 0
  await wh.prepareStepWindow({ action: 'click' })
  assert.deepEqual(wcalls, [])

  const icalls = []
  const input = inputMod.createReplayInputActions({
    guard: {},
    state: { expectedWindow: '9' },
    exec: async (s) => { icalls.push(['exec', s]); return { result: 'ok' } },
    logDeviation: (...args) => icalls.push(['log', ...args]),
    resolveClickTarget: async () => null,
    verifyResolvedTargetWindow: async () => {},
    sameWindowSafe: () => {},
    ensureRecordedWindow: async () => {},
    confirmWindow: async () => {},
    ensureStepWindow: async () => {},
  })
  assert.deepEqual(Object.keys(input), ['runTypeOrPress', 'runSetValue'])
  await input.runTypeOrPress(0, { action: 'press', text: 'enter', repeat: 99, hold: 5000, effect: 'none' })
  assert.deepEqual(icalls.at(-1), ['exec', { action: 'press', text: 'enter', effect: 'none', repeat: 20, hold: 2000 }])

  const pcalls = []
  const pointer = pointerMod.createReplayPointerActions({
    exec: async (s) => { pcalls.push(['exec', s]); return { result: 'ok' } },
    logDeviation: (...args) => pcalls.push(['log', ...args]),
    runWait: async () => ({ ok: true }),
    resolveClickTarget: async () => ({ x: 11, y: 22 }),
    verifyResolvedTargetWindow: async () => {},
    ensureStepWindow: async () => { pcalls.push(['ensure']) },
  })
  assert.deepEqual(Object.keys(pointer), ['runClick', 'runScroll', 'runDrag'])
  await pointer.runClick(0, { action: 'click', effect: 'none' })
  assert.deepEqual(pcalls, [
    ['ensure'],
    ['exec', { action: 'click', x: 11, y: 22, effect: 'none' }],
  ])
})

test('phase6 live-loop round helpers isolate monitor refresh, dispatch and result messages', async () => {
  const mainSrc = readFileSync(new URL('runtime/live-loop.js', root), 'utf8')
  const roundSrc = readFileSync(new URL('runtime/live-loop-round.js', root), 'utf8')
  assert.ok(REQUIRED_PATHS.includes('runtime/live-loop-round.js'), 'manifest should require live-loop-round')
  assert.ok(existsSync(fileURLToPath(new URL('runtime/live-loop-round.js', root))), 'live-loop-round should exist')
  assert.ok(mainSrc.split(/\r?\n/).length < 280, 'live-loop.js should stay a compact run orchestration loop')
  assert.ok(roundSrc.split(/\r?\n/).length < 140, 'live-loop-round.js should stay focused on round helpers')
  assert.match(mainSrc, /from '\.\/live-loop-round\.js'/)
  assert.match(mainSrc, /resolveMonitorCount\(this, calls\)/)
  assert.match(mainSrc, /dispatchLiveRound\(this, plan, round, live, lastImage\)/)
  assert.match(mainSrc, /appendRoundResults\(\{/)
  assert.doesNotMatch(mainSrc, /parseArgs|dispatchRound|buildToolResultParts|wantsNumericMonitor|assistantContent|pushMsg|recorder\.addCall/)
  assert.match(roundSrc, /from '\.\.\/live-round\.js'/)
  assert.match(roundSrc, /from '\.\/live-loop-format\.js'/)
  assert.match(roundSrc, /export async function resolveMonitorCount/)
  assert.match(roundSrc, /export async function dispatchLiveRound/)
  assert.match(roundSrc, /export function appendRoundResults/)
  assert.doesNotMatch(roundSrc, /LiveSession|WorkflowRecorder|saveWorkflowDraftAsync|liveLoopMethods/)

  const roundMod = await import('../runtime/live-loop-round.js')
  assert.deepEqual(Object.keys(roundMod).sort(), ['appendRoundResults', 'dispatchLiveRound', 'resolveMonitorCount'])

  const infoCalls = []
  const runner = {
    lastSnap: { monitorCount: 2 },
    knownMonitorCount: 5,
    driver: { async info(opts) { infoCalls.push(opts); return { monitors: [{}, {}, {}] } } },
  }
  assert.equal(await roundMod.resolveMonitorCount(runner, [{ name: 'desktop', args: '{"steps":[]}' }]), 2)
  assert.deepEqual(infoCalls, [])
  assert.equal(await roundMod.resolveMonitorCount(runner, [
    { name: 'desktop', args: '{"steps":[],"monitor":2}' },
  ]), 3)
  assert.deepEqual(infoCalls, [{ fresh: true }])
  assert.equal(runner.knownMonitorCount, 3)
  assert.equal(typeof runner.knownMonitorCountAt, 'number')
  assert.equal(await roundMod.resolveMonitorCount(runner, [
    { name: 'desktop', args: '{"steps":[],"monitor":0}' },
  ]), 2)

  const liveCalls = []
  const liveRunner = {
    frameDetails: new Map(),
    zoomBlocks: new Set(),
    diag: () => {},
    formatMonitorLine: () => '',
    onProgress: (ev) => liveCalls.push(['progress', ev]),
    startCall(block, steps, signal) {
      liveCalls.push(['start', block.id, steps.map((s) => s.action), signal])
      return { promise: Promise.resolve({ res: { result: 'Done', notes: [], marks: [] }, ref: { attachmentId: 'att-9' }, frameKey: 'f9', obsId: 'o9' }) }
    },
    recoverCall: async () => null,
  }
  const live = { signal: { aborted: false }, check: () => liveCalls.push(['check']) }
  const plan = { calls: [{ id: 'c1', name: 'desktop', args: '{}', steps: [{ action: 'get_state' }] }] }
  const dispatched = await roundMod.dispatchLiveRound(liveRunner, plan, 2, live, { attachmentId: 'att-1' })
  assert.equal(dispatched.results.length, 1)
  assert.equal(dispatched.stop, null)
  assert.equal(dispatched.failure, null)
  assert.deepEqual(dispatched.lastImage, { attachmentId: 'att-9' })
  assert.equal(liveRunner.latestZoom, null)
  assert.equal(typeof dispatched.actionStart, 'number')
  assert.deepEqual(liveCalls.slice(0, 2), [
    ['check'],
    ['progress', { type: 'call-start', round: 2, id: 'c1', steps: ['get_state'] }],
  ])

  const messages = []
  const frames = new Map()
  const zooms = new Set()
  const diag = []
  const recCalls = []
  const msgRunner = {
    frameDetails: frames,
    zoomBlocks: zooms,
    diag: (entry) => diag.push(entry),
    formatMonitorLine: (monitor, capture) => `MON:${monitor?.index}:${capture?.width}`,
  }
  const recorder = { addCall: (entry) => recCalls.push(entry) }
  const callBlocks = [
    { id: 'bad', name: 'desktop', args: '{"steps":[{"action":"bogus"}]}', steps: [{ action: 'bogus' }] },
    { id: 'ok', name: 'desktop', args: '{"steps":[]}', steps: [{ action: 'get_state' }, { action: 'click' }] },
  ]
  const results = [
    { block: callBlocks[0], error: 'bad args' },
    { block: callBlocks[0], skipped: 'Skipped: previous call stopped' },
    {
      block: callBlocks[1],
      out: {
        res: { result: 'Done', notes: [], marks: [], trace: [{ action: 'click' }] },
        beforeObs: { window: '1' }, afterObs: { window: '2' },
        ref: { attachmentId: 'att-2' }, frameKey: 'f2', obsId: 'o2',
        zoomRef: { attachmentId: 'zoom-2' }, zoomMeta: { width: 100, height: 50 },
        monitor: { index: 1 }, capture: { width: 2880, height: 1920 }, controls: '', browser: '', appCard: '',
      },
    },
  ]
  const packed = roundMod.appendRoundResults({
    runner: msgRunner, messages, roundText: 'thinking', results, callBlocks, recorder, provider: 'p', model: 'm',
  })
  assert.equal(messages.length, 4)
  assert.equal(packed.roundMessages.length, 4)
  assert.deepEqual(packed.actions, [
    { steps: ['bogus'], result: 'Invalid tool call: bad args' },
    { steps: ['bogus'], result: 'Skipped: previous call stopped' },
    { steps: ['get_state', 'click'], result: 'Done' },
  ])
  assert.equal(messages[0].role, 'assistant')
  assert.deepEqual(messages[0].content.map((c) => c.type), ['text', 'tool-call', 'tool-call'])
  assert.equal(messages[1].isError, true)
  assert.equal(messages[2].isError, true)
  assert.equal(messages[3].isError, false)
  assert.equal(messages[3].content.length, 3)
  assert.deepEqual(recCalls, [{
    trace: [{ action: 'click' }], beforeObs: { window: '1' }, afterObs: { window: '2' },
  }])
  assert.equal(frames.size, 1)
  assert.equal(zooms.size, 1)
  assert.deepEqual(diag, [])
})
