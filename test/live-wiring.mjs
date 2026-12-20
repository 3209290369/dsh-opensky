// Wiring test for opensky_live: loads the real plugin through a DSH-like ctx that
// provides `llm` (fake streaming) and `attachments`, and runs one text-only live round
// against the real Windows helper snapshot (no clicks/keys injected).
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rmSync, writeFileSync } from 'node:fs'
import { apply } from '../index.js'

process.env.DSH_OPENSKY_DATA = join(tmpdir(), 'dsh-opensky-live-wiring')

const registered = new Map()
const streamCalls = []
const saved = []
const llm = {
  async resolveModelInfo(provider, model) {
    if (model === 'text-only') return { inputModalities: ['text'], reasoning: { efforts: [{ id: 'low', name: 'Low' }] } }
    return { inputModalities: ['text', 'image'], reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } }
  },
  stream(options) {
    streamCalls.push(options)
    return (async function* () {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: '屏幕一切正常。' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '屏幕一切正常。' } }
      yield { type: 'finish', reason: { kind: 'completed' } }
    })()
  },
}
const attachments = {
  async saveImages(blocks) {
    return blocks.map((b) => {
      const ref = { attachmentId: `att-${saved.length + 1}`, mediaType: b.mediaType, isJpeg: b.data?.[0] === 0xff && b.data?.[1] === 0xd8 }
      saved.push({ ...ref, bytes: b.data?.length })
      return ref
    })
  },
}
let disposer
const ctx = {
  tools: { register(def) { registered.set(def.name, def) } },
  systemPrompt: { section() {} },
  get(name) { return name === 'llm' ? llm : name === 'attachments' ? attachments : undefined },
  effect(fn) { disposer = fn() },
}
apply(ctx)
if (!registered.has('opensky_live')) throw Error('opensky_live not registered')

const live = registered.get('opensky_live')
const exec = {
  name: 'opensky_live',
  callId: 'live-1',
  signal: new AbortController().signal,
  agent: { session: { requestHeader: () => ({ config: { provider: 'deepseek', model: 'test-vision', reasoningEffort: 'high' } }) } },
}
const out = await live.execute({ goal: '看看屏幕上有什么', maxSeconds: 10 }, exec)
console.log('live value:', JSON.stringify(out))
if (out.reason !== 'done' || out.say !== '屏幕一切正常。' || out.rounds !== 1) throw Error('unexpected live result')
if (out.image !== 'attached') throw Error('final image should be attached')
const projection = live.projectContent(exec, out)
console.log('projection blocks:', projection?.map((b) => b.type).join(','))
if (!projection || projection[0].type !== 'text' || projection[1].type !== 'image') throw Error('projection should be text + image')
console.log('rendered:\n' + projection[0].text)
if (streamCalls.length !== 1) throw Error('expected one streamed round')
const req = streamCalls[0]
if (req.provider !== 'deepseek' || req.model !== 'test-vision' || req.reasoningEffort !== 'low') throw Error('route not forwarded / live effort should default to low')
if (req.tools?.[0]?.name !== 'desktop') throw Error('desktop tool not declared')
console.log('messages:', req.messages.map((m) => `${m.role}(${m.content.map((b) => b.type).join('+')})`).join(' → '))
if (req.messages[1].content[1].type !== 'image') throw Error('first user message should carry the snapshot')
if (saved[0]?.isJpeg !== true || saved[0].bytes < 10000) throw Error('snapshot should be a real JPEG')
console.log(`snapshot: ${saved[0].bytes} bytes, jpeg=${saved[0].isJpeg}`)

// A text-only session model must not be rejected before live route resolution:
// auto/fixed fallback can pick a vision model for the screenshots.
writeFileSync(join(process.env.DSH_OPENSKY_DATA, 'config.json'), JSON.stringify({
  live: { mode: 'auto', fallback: { provider: 'vision', model: 'vision-v1' } },
}))
process.env.DSH_OPENSKY_TRANSPORT = 'dsh'
const exec2 = {
  name: 'opensky_live', callId: 'live-2', signal: new AbortController().signal,
  agent: { session: { requestHeader: () => ({ config: { provider: 'deepseek', model: 'text-only' } }) } },
}
const out2 = await live.execute({ goal: '看看屏幕上有什么', maxSeconds: 10 }, exec2)
if (out2.reason !== 'done' || out2.say !== '屏幕一切正常。') throw Error('fallback live run failed for a text-only session route')
const req2 = streamCalls.at(-1)
if (req2.provider !== 'vision' || req2.model !== 'vision-v1') throw Error('live fallback route was not used for a text-only session model')
console.log('text-only session → fallback vision route:', `${req2.provider}/${req2.model}`)

// opensky_command must also run against the real helper after live mode (and
// constructs/closes its own BrowserCDP lane without breaking local commands).
const command = registered.get('opensky_command')
if (!command) throw Error('opensky_command not registered')
const cmdOut = await command.execute({ command: 'list workflows' }, {
  name: 'opensky_command', callId: 'cmd-1', signal: new AbortController().signal,
})
if (cmdOut.matched !== true) throw Error('opensky_command list workflows did not match')
console.log('opensky_command list workflows:', String(cmdOut.result).slice(0, 80))

try { disposer?.() } catch {}
try { rmSync(process.env.DSH_OPENSKY_DATA, { recursive: true, force: true }) } catch {}
console.log('LIVE WIRING OK')
process.exit(0)