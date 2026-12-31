// WindowsDriver bounded shortcut scan method (delegates to one-shot helper/native process).
import { StringDecoder } from 'node:string_decoder'
import { resolveHostLaunch } from './driver-launch.js'

export const driverShortcutMethods = {
  // Bounded UIA/MSAA menu/ribbon accelerator scan for the foreground window.
  // Runs in its own one-shot helper process: expanding menus can take up to
  // 1.5s and must never sit in front of snapshots/input in the single-threaded
  // RPC host. The default (or DSH_OPENSKY_HOST=rust) runs the same one-shot
  // scan in openskyd.exe --shortcuts when the native binary is present; an
  // explicit powershell host or a missing binary falls back to
  // win-host.ps1 -Shortcuts. Resolves null on failure/cancellation so callers
  // keep the static card.
  shortcuts({ maxItems = 160, maxNodes = 600, maxMs = 1500, hwnd } = {}) {
    if (this.cancelled) return Promise.resolve(null)
    const clamp = (v, lo, hi, fallback) => {
      const n = Number(v)
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback
    }
    const scanMs = clamp(maxMs, 100, 5000, 1500)
    this.cancelShortcutScan()
    return new Promise((resolve) => {
      let settled = false
      let outBuf = ''
      let timer = null
      let child = null
      const decoder = new StringDecoder('utf8')
      const finish = (value) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (this.shortcutScan?.finish === finish) this.shortcutScan = null
        resolve(value)
      }
      try {
        const launch = resolveHostLaunch({
          host: this.hostRequested,
          nativeBin: this.nativeBin,
          platform: this.platform,
        })
        const args = launch.kind === 'rust' ? ['--shortcuts'] : [...launch.args, '-Shortcuts']
        child = this.spawnImpl(
          launch.command,
          args,
          { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
        )
      } catch {
        finish(null)
        return
      }
      if (!child) { finish(null); return }
      this.shortcutScan = { child, finish }
      timer = setTimeout(() => {
        try { child.kill() } catch {}
        finish(null)
      }, Math.max(5000, scanMs + 3500))
      timer.unref?.()
      child.stdout?.on?.('data', (chunk) => {
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
        outBuf = (outBuf + text).slice(-200000)
      })
      child.stderr?.on?.('data', () => {})
      child.stdin?.on?.('error', () => {})
      child.on?.('error', () => finish(null))
      child.on?.('close', () => {
        outBuf += decoder.end()
        const lines = outBuf.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).reverse()
        let out = null
        for (const line of lines) {
          if (!line.startsWith('{')) continue
          try { out = JSON.parse(line); break } catch {}
        }
        if (!out) { finish(null); return }
        const shortcuts = Array.isArray(out.shortcuts) ? out.shortcuts : out.shortcuts ? [out.shortcuts] : []
        finish({
          shortcuts,
          scanned: Number(out.scanned) || 0,
          expanded: Number(out.expanded) || 0,
          truncated: out.truncated === true,
          stale: out.stale === true,
          ms: Number(out.ms) || 0,
        })
      })
      try {
        child.stdin?.write(JSON.stringify({
          maxItems: clamp(maxItems, 1, 500, 160),
          maxNodes: clamp(maxNodes, 20, 2000, 600),
          maxMs: scanMs,
          ...(hwnd ? { hwnd: String(hwnd) } : {}),
        }) + '\n')
        child.stdin?.end()
      } catch {
        try { child.kill() } catch {}
        finish(null)
      }
    })
  },
}
