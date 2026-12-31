// Shared CDP constants and pure page-target matching helpers.
export const DEFAULT_ENDPOINT = 'http://127.0.0.1:9222'
const TITLE_RE = /\b(google chrome|microsoft edge|chromium|brave)\b/i
export const REF_RE = /^[A-Za-z0-9_]+$/
export const BROWSER_SCROLL_LIMIT = 3000

export function normText(value) {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function browserTitleHint(title) {
  return TITLE_RE.test(String(title ?? ''))
}

// Pick the page target that corresponds to the foreground browser window title.
// Targets not matching the foreground title are deliberately ignored.
export function matchPageTarget(targets, foregroundTitle) {
  const fg = normText(foregroundTitle)
  if (!fg || !Array.isArray(targets)) return null
  const pages = targets.filter((t) =>
    t && t.type === 'page' && t.webSocketDebuggerUrl &&
    !/^devtools:|^chrome-extension:|^chrome:\/\//i.test(String(t.url || '')))
  const matches = pages.filter((t) => {
    const title = normText(t.title)
    return title.length >= 2 && fg.includes(title)
  })
  if (!matches.length) return null
  matches.sort((a, b) => String(b.title).length - String(a.title).length)
  return matches[0]
}
