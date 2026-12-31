// Integration test: loads the real plugin through a minimal DSH-like context,
// drives the real Windows helper with safe read-only commands (no clicks/keys).
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { apply, name } from '../index.js'

process.env.DSH_OPENSKY_DATA = join(tmpdir(), 'dsh-opensky-integration')

const registered = new Map()
const sections = []
let disposer
const ctx = {
  tools: { register(def) { registered.set(def.name, def) } },
  systemPrompt: { section(s) { sections.push(s) } },
  get() { return undefined },
  effect(fn) { disposer = fn() },
}

apply(ctx)
console.log('plugin name:', name)
const toolList = [...registered.keys()].join(', ')
console.log('registered tools:', toolList)
console.log('systemPrompt sections:', sections.map((s) => `${s.name}@${s.order}`).join(', '))
if (!registered.has('opensky_command') || !registered.has('opensky_live') || !registered.has('opensky_act')) throw Error('tools not registered')
if (registered.has('opensky_desktop')) throw Error('the old turn-based opensky_desktop tool must be removed')

const exec = { name: 'opensky_command', callId: 'c1', agent: undefined, signal: new AbortController().signal }

const cmd = registered.get('opensky_command')
const rendered = (value, def = cmd) => def.output.render({}, value).map((c) => c.text).join('\n')

const unknown = await cmd.execute({ command: 'write me a poem' }, exec)
console.log('unknown →', unknown.matched, '|', rendered(unknown).split('\n')[1])
if (unknown.matched !== false) throw Error('expected matched:false')

const numbers = await cmd.execute({ command: 'show numbers' }, exec)
console.log('show numbers →\n' + rendered(numbers).slice(0, 400))
if (!numbers.matched || !/^\d+\. /m.test(numbers.result)) throw Error('expected numbered control list')

// opensky_live: input validation happens before any desktop access.
const live = registered.get('opensky_live')
const lExec = { name: 'opensky_live', callId: 'c2', agent: undefined, signal: new AbortController().signal }
let rejectedGoal = false
try { await live.execute({ goal: '   ' }, lExec) } catch (e) { rejectedGoal = /goal is required/i.test(e.message) }
console.log('live empty goal rejected:', rejectedGoal)
if (!rejectedGoal) throw Error('empty goal was not rejected')
let rejectedStore = false
try { await live.execute({ goal: '看看屏幕' }, lExec) } catch (e) { rejectedStore = /attachment store/i.test(e.message) }
console.log('live without attachment store rejected:', rejectedStore)
if (!rejectedStore) throw Error('missing attachment store was not reported')
console.log('live tool description mentions triggers:', /操作电脑/.test(live.description) && /dsh-opensky/.test(live.description))
if (!/操作电脑/.test(live.description) || !/dsh-opensky/.test(live.description)) throw Error('trigger wording missing from live tool description')
const promptText = sections.map((s) => s.text || '').join('\n')
if (!/直接调用 opensky_act/.test(promptText)) throw Error('system prompt does not route 操作电脑/dsh-opensky to opensky_act')
if (/opensky_desktop/.test(promptText)) throw Error('system prompt still mentions opensky_desktop')

try { disposer?.() } catch {}
try { rmSync(process.env.DSH_OPENSKY_DATA, { recursive: true, force: true }) } catch {}
console.log('INTEGRATION OK')