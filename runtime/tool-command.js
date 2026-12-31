// opensky_command tool definition and guarded local-command execution path.
// Shared driver/pending/shortcut/approval state comes from plugin-host.js.
import { join } from 'node:path'
import { appendDiag } from './diagnostics.js'
import { Guard } from '../guard.js'
import { Engine, isBuiltinCommand, CLICK_NUMBER_RE } from '../engine.js'
import { BrowserCDP } from '../browser-cdp.js'
import { readConfig, bindDriverAbort } from './plugin-config.js'
import { commandToolMeta, commandOutput } from './plugin-contracts.js'

export function createCommandTool(host, { overlay } = {}) {
  return {
    ...commandToolMeta,
    output: commandOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const config = readConfig()
      if (typeof args?.command !== 'string' || !args.command.trim()) throw Error('command is required')
      if (config.modeError) throw Error(config.modeError)
      const language = args.language || 'auto'
      const owner = exec.agent?.session ?? exec.agent ?? null
      const commandSignal = exec.signal ?? new AbortController().signal
      if (commandSignal.aborted) throw Error('Cancelled by user.')
      let out
      const acquired = await host.withDesktopLock(async () => {
        if (commandSignal.aborted) throw Error('Cancelled by user.')
        const current = owner == null ? null : host.getPending(owner)
        const prior = current && current.driver === host.driver && !host.driver?.cancelled ? current : null
        if (current && !prior) host.clearPending(owner)
        const registry = host.getShortcutRegistry(config.dataDir)
        const launch = host.getLaunchIndex()
        const builtin = isBuiltinCommand(args.command, { language, registry, launchIndex: launch })
        if (!builtin && !prior?.local?.peek(args.command, language)) {
          out = { matched: false }
          return
        }
        // The prior snapshot stays in place while the command runs: a denied
        // approval or a rejected command leaves it usable until its 20 s timer.
        // Resolve the helper only after taking the desktop lock: a previous
        // owner may have restarted or aborted the driver while this call waited.
        const { driver: drv, bounds: b } = await host.ensureDriver()
        const offDriverAbort = bindDriverAbort(commandSignal, () => drv)
        let browserLane = null
        try {
          if (commandSignal.aborted) throw Error('Cancelled by user.')
          const guard = new Guard({
            driver: drv,
            bounds: b,
            approve: host.makeApprover(exec),
            platform: process.platform,
            review: config.review,
            settle: config.settle,
            security: config.security,
          })
          guard.dataDir = config.dataDir
          browserLane = new BrowserCDP({
            endpoint: config.browser.cdpUrl,
            maxElements: config.browser.maxElements,
            disabled: !config.browser.enabled,
            log: (entry) => appendDiag(join(config.dataDir, 'live.log'), entry),
          })
          const engine = new Engine({ driver: drv, guard, signal: commandSignal, platform: process.platform, dataDir: config.dataDir, mode: config.mode, browser: browserLane, overlay, shortcutRegistry: registry, launchIndex: launch })
          engine.typeMode = config.typeMode
          if (prior?.driver === drv) {
            if (!builtin && prior.local) engine.local = prior.local
            if (prior.numbers && CLICK_NUMBER_RE.test(args.command.trim())) {
              guard.numbers = prior.numbers
              guard.observation = prior.observation
              guard.obsSeq = prior.observation.seq
            }
          }
          try {
            out = await engine.exclusive(() => engine.runCommand(args.command, { language }))
          } catch (e) {
            // Keep the prior entry only when nothing reached perform(): a denied
            // approval / rejected number can be retried against the same snapshot,
            // but a failure after input was dispatched must force a fresh
            // observation instead of replaying the action within the TTL.
            if (commandSignal.aborted || host.isDisposed() || engine.actionStarted) host.clearPending(owner)
            throw e
          }
          if (owner != null) {
            host.clearPending(owner)
            if (!host.isDisposed() && !commandSignal.aborted && (guard.numbers || engine.local.previous)) {
              const entry = {
                driver: drv, local: engine.local.previous ? engine.local : null,
                numbers: guard.numbers, observation: guard.numbers ? guard.observation : null,
              }
              entry.timer = setTimeout(() => {
                if (host.getPending(owner) === entry) host.clearPending(owner)
              }, 20000).unref()
              host.setPending(owner, entry)
            }
          }
        } finally {
          try { offDriverAbort() } catch {}
          try { browserLane?.close() } catch {}
          if (config.mode === 'borrow') {
            if (!commandSignal.aborted && !drv.cancelled && typeof drv.borrowRelease === 'function') {
              try { await drv.borrowRelease() } catch {}
            } else if (!drv.cancelled && typeof drv.borrowReset === 'function') {
              // Cancelled/taken over: drop cached borrow state without pulling
              // focus/cursor back to an old window that may be stale.
              try { await drv.borrowReset() } catch {}
            }
          }
        }
      }, commandSignal)
      if (!acquired) throw Error('Cancelled by user.')
      if (!out.matched) {
        return { matched: false, result: 'Not a built-in command.', notes: [], marks: [] }
      }
      return {
        matched: true,
        result: String(out.result ?? ''),
        notes: out.notes ?? [],
        marks: out.marks ?? [],
      }
    },
  }
}
