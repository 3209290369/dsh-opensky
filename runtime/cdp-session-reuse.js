// BrowserCDP cached foreground attachment verification and reuse.
import { matchPageTarget } from './cdp-core.js'

export async function reuseAttachedForeground(session, fg) {
  const sameHwnd = String(session.attached.hwnd) === String(fg.hwnd)
  // A cached attachment must still be the visible page in this window.
  // Two tabs can share the same title (and hence the same window title);
  // reusing by hwnd/title alone would send clicks to a background tab.
  const stillVisible = async () => {
    try {
      const st = await session.rawEvaluate('({ vis: document.visibilityState, title: document.title, href: location.href })', { timeoutMs: 1200 })
      if (!st || typeof st !== 'object' || st.vis !== 'visible') return false
      if (typeof st.title !== 'string' || st.title !== String(session.attached.pageTitle || session.attached.title || '')) return false
      if (session.attached.url && (typeof st.href !== 'string' || st.href !== String(session.attached.url))) return false
      return true
    } catch {
      return false
    }
  }
  if (sameHwnd) {
    if (session.attached.fgTitle === fg.title) {
      if (await stillVisible()) return session.attached
    } else {
      const still = matchPageTarget([{
        type: 'page', id: session.attached.id, title: session.attached.pageTitle || session.attached.title,
        webSocketDebuggerUrl: session.attached.wsUrl, url: session.attached.url,
      }], fg.title)
      // Only reuse with a title match when it is still the SAME foreground
      // window (hwnd equal as strings) and the page is still the visible one.
      if (still && session.now() - session.attached.at < 6000 && await stillVisible()) {
        session.attached.hwnd = fg.hwnd
        session.attached.fgTitle = fg.title
        session.attached.fg = fg
        return session.attached
      }
    }
    // Cached page was hidden/replaced or its socket is stale: reconnect and
    // let the normal target matching / visibility disambiguation run.
    session.closeConnection()
  }
  return null
}
