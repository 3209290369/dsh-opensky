// Guard state summary: read-only foreground/UIA/CDP focus and actionable control summary.
import { mapControls, sameSurface } from './observation.js'
import { describeFocus, formatLastInputLine, matchesWindow } from './guard-observation-state-format.js'

// Read-only compact state summary for get_state: window attributes, the
// current live focus (CDP or UIA), a short-lived last-input fallback, and a
// short list of actionable controls (never the full UIA tree). Uses only
// read-only probes, so the bound observation / its tokens / observation_id
// are NOT replaced.
export async function stateInfo({ limit = 24, maxChars = 1400, cdpFocus = null, cdpWindow = null } = {}) {
  let probe = { items: [], app: null }
  let focus = null
  if (typeof this.driver.state === 'function') {
    // One HWND-bound scan, then verify the foreground after slow UIA providers return.
    let sample, current
    try {
      sample = await this.driver.state({ verifyForeground: true, mark: false, uia: true, maxItems: 40, maxNodes: 300 })
      current = sample && Object.hasOwn(sample, 'verifiedForeground')
        ? sample.verifiedForeground : await this.driver.foreground()
    } catch {}
    if (!matchesWindow(sample?.foreground, current) || (sample.focus?.hwnd != null && String(sample.focus.hwnd) !== String(current.hwnd))) {
      return { text: 'Observation: foreground changed or unavailable during scan. Take a fresh screenshot.', at: this.now(), needsFrame: true }
    }
    probe = { app: current, items: mapControls(sample.items || [], current, this.view()) }
    focus = this.sanitizeFocus(sample.focus)
  } else {
    try { probe = await this.scanItems() } catch {}
    if (!probe.app && typeof this.driver.foreground === 'function') {
      try { probe.app = await this.driver.foreground() } catch {}
    }
    try { focus = this.sanitizeFocus(await this.driver.focus()) } catch {}
  }
  const app = probe.app || {}
  if (cdpWindow && !matchesWindow(cdpWindow, app)) cdpFocus = null
  const now = this.now()
  const obs = this.observation
  const sameWindow = !!obs && obs.window != null && app.hwnd != null &&
    String(obs.window) === String(app.hwnd) && (obs.title || '') === (app.title || '') &&
    ['pid', 'process', 'dpi'].every(k => obs[k] == null || String(obs[k]) === String(app[k])) &&
    (!obs.rect || (Array.isArray(app.rect) && obs.rect.every((v, i) => v === app.rect[i]))) &&
    (!obs.screen || sameSurface(obs.screen, this.view())) &&
    (obs.expiresAt == null || now <= obs.expiresAt)
  const out = []
  const rect = Array.isArray(app.rect) ? app.rect.join(',') : (app.rect ? String(app.rect) : '?')
  const exeName = app.exe || app.processName || app.process || '?'
  const className = app.className || app.process || '?'
  out.push(`Window: "${String(app.title || '').slice(0, 120)}" | ${exeName} | class=${className} | pid ${app.pid ?? '?'} | hwnd ${app.hwnd ?? '?'} | rect ${rect} | dpi ${app.dpi ?? '?'}`)
  out.push(obs
    ? (sameWindow
      ? `Observation: unchanged (${obs.id}) — this state still matches the screenshot you are looking at.`
      : `Observation: NOTE — the window changed or the screenshot observation expired (${obs.id}); take a fresh screenshot before acting on stale coordinates.`)
    : 'Observation: none yet (no screenshot has been bound in this session).')
  const focusInfo = describeFocus({
    field: focus?.field,
    app,
    cdpFocus,
    toStep: (x, y) => this.toStep(x, y),
  })
  out.push(focusInfo.line)
  const lastLine = formatLastInputLine({
    lastInput: this.lastInput,
    now,
    appHwnd: app.hwnd,
    liveEditable: focusInfo.liveEditable,
    liveSensitive: focusInfo.liveSensitive,
  })
  if (lastLine) out.push(lastLine)
  const items = (probe.items || []).filter((it) => it && (it.name || it.focused))
  const hasCdp = cdpFocus && typeof cdpFocus === 'object'
  const sparseUia = /Chrome_WidgetWin|Electron|ApplicationFrameWindow/i.test(String(app.className || app.process || '')) && items.length <= 5
  if (sparseUia && !hasCdp && !focusInfo.liveEditable) {
    out.push('Note: UIA sparse (Chromium/Electron); Focus detection may be unavailable — prefer ocr / zoomTo or CDP.')
  }
  const focusedItem = items.find((it) => it.focused)
  if (focusedItem) out.push(`Focused control: ${focusedItem.name || '(unnamed)'} (${focusedItem.x},${focusedItem.y}) [${focusedItem.role || '?'}${focusedItem.invoke ? '/invokable' : ''}${focusedItem.settable ? '/settable' : ''}]`)
  const shown = items.slice(0, limit)
  if (shown.length) {
    const parts = shown.map((it) => {
      const flags = [
        it.role || '?',
        it.invoke ? 'invokable' : '',
        it.settable ? 'settable' : '',
        it.focused ? 'focused' : '',
        (it.sensitive || it.isPassword) ? 'SENSITIVE' : '',
      ].filter(Boolean).join('/')
      return `${String(it.name || '(unnamed)').slice(0, 48)} [${flags}] (${it.x},${it.y})`
    })
    let list = parts.join('; ')
    if (list.length > maxChars) list = `${list.slice(0, maxChars)}…`
    out.push(`Actionable controls (${shown.length}/${items.length} shown; 0–1000 grid centre; compact summary, not a full tree): ${list}`)
  } else {
    out.push('Actionable controls: none named in the foreground window (use ocr or zoom on the screenshot).')
  }
  return { text: out.join('\n'), at: now, needsFrame: !sameWindow }
}