// BrowserCDP read-only focus probe for get_state.
import { DOM_SENSITIVE_HELPER } from './cdp-dom-scripts.js'

export const cdpFocusMethods = {
  // Read-only DOM focus probe for get_state. Returns null when focus is only on
  // body/html or the query fails; never returns password field labels.
  async activeFocus({ timeoutMs = 1500 } = {}) {
    try {
      const res = await this.rawEvaluate(`(() => {
        ${DOM_SENSITIVE_HELPER}
        const clean = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
        const el = deepActiveElement();
        if (!el || el === document.body || el === document.documentElement) return null;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.type || '').toLowerCase();
        const role = String(el.getAttribute('role') || '');
        const editable = !!(el.isContentEditable || tag === 'textarea' || (tag === 'input' && !['button','submit','reset','checkbox','radio','range','file','image','color','hidden'].includes(type)) || role === 'textbox');
        const sensitive = domFieldSensitive(el);
        let cls = '';
        try { cls = clean(typeof el.className === 'string' ? el.className : ((el.getAttribute && el.getAttribute('class')) || '')); } catch (e) {}
        const rawLabel = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || el.getAttribute('title') || el.getAttribute('name') || (typeof el.id === 'string' ? el.id : '') || '';
        return {
          tag, type, role: clean(role), editable, sensitive,
          label: sensitive ? '' : clean(rawLabel).slice(0, 80),
          className: cls.slice(0, 120),
          contentEditable: !!el.isContentEditable,
          focusedByClass: cls.toLowerCase().includes('focus'),
        };
      })()`, { timeoutMs })
      if (!res || typeof res !== 'object') return null
      return res
    } catch { return null }
  }
}
