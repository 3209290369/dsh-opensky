// BrowserCDP page query methods: page text, page info and text presence checks.
import { normText } from './cdp-core.js'

export const cdpPageMethods = {
  async pageText(maxChars = 3000) {
    const txt = await this.rawEvaluate(`(() => {
      const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
      return clean(document.body ? (document.body.innerText || document.body.textContent || '') : '');
    })()`)
    return String(txt || '').slice(0, maxChars)
  },

  async pageInfo() {
    return await this.rawEvaluate('({ title: document.title, url: location.href, w: innerWidth, h: innerHeight })')
  },

  async hasText(text, { state = 'appear' } = {}) {
    const wanted = normText(text)
    if (!wanted) return false
    // Let CDP/read failures propagate: returning false here would make
    // state=disappear look like "text is gone" when the page could not be read
    // at all. The caller treats a throw as "DOM unknown" and falls back safely.
    // Inspect the full page text rather than the 60k display truncation: long
    // pages otherwise turn state=appear into a false timeout and state=disappear
    // into a false success when the target text lies past the cutoff.
    const txt = normText(await this.pageText(Infinity))
    const present = txt.includes(wanted)
    return state === 'disappear' ? !present : present
  }
}
