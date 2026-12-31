// In-page DOM helper scripts for BrowserCDP: sensitivity checks, editable input,
// shortcut guards, and the observation expression. Kept separate from the CDP
// transport class so the injected page scripts can be reviewed on their own.
export const DOM_SENSITIVE_HELPER = String.raw`
  const deepActiveElement = () => {
    let el = document.activeElement;
    for (let depth = 0; el && el.shadowRoot && el.shadowRoot.activeElement && depth < 16; depth++) {
      const inner = el.shadowRoot.activeElement;
      if (inner === el) break;
      el = inner;
    }
    return el;
  };
  const domTextEntry = (el) => {
    if (!el) return false;
    const tag = String(el.tagName || '').toLowerCase();
    const type = String(el.type || '').toLowerCase();
    const role = String((el.getAttribute && el.getAttribute('role')) || '').toLowerCase();
    const ceAttr = el.getAttribute ? el.getAttribute('contenteditable') : null;
    const ce = el.isContentEditable === true || (ceAttr !== null && ceAttr !== undefined && /^(?:|true|plaintext-only)$/i.test(String(ceAttr).trim()));
    if (ce || tag === 'textarea' || role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'password') return true;
    return tag === 'input' && !['button','submit','reset','checkbox','radio','range','file','image','hidden','color'].includes(type);
  };
  const domFieldSensitive = (el) => {
    // Only editable text entries can be sensitive fields. A button/link whose
    // id/title mentions "password" (e.g. a "show password" toggle) must stay a
    // normal clickable/activatable control, not be hidden as a password box.
    if (!domTextEntry(el)) return false;
    const type = String(el.type || '').toLowerCase();
    const role = String((el.getAttribute && el.getAttribute('role')) || '').toLowerCase();
    const ac = String((el.getAttribute && el.getAttribute('autocomplete')) || '').toLowerCase();
    const attr = (n) => String((el.getAttribute && el.getAttribute(n)) || '');
    // A field can be named by an external <label for>, aria-labelledby or
    // aria-describedby instead of its own attributes/placeholder. Collect that
    // visible text too so "show password" text inputs / OTP boxes with a
    // separate "密码" label are still recognised as sensitive before typing.
    let nearby = '';
    try {
      if (el.labels && el.labels.length) {
        nearby += ' ' + Array.from(el.labels).map((l) => (l && (l.innerText || l.textContent)) || '').join(' ');
      }
      const byIds = (attr('aria-labelledby') + ' ' + attr('aria-describedby')).split(/\s+/).filter(Boolean);
      let root = null;
      try { root = el.getRootNode ? el.getRootNode() : null; } catch (e) {}
      for (const id of byIds) {
        const n = (root && typeof root.getElementById === 'function' ? root.getElementById(id) : null) || document.getElementById(id);
        if (n) nearby += ' ' + (n.innerText || n.textContent || '');
      }
    } catch (e) {}
    const hint = [attr('aria-label'), attr('placeholder'), attr('name'), attr('title'), typeof el.id === 'string' ? el.id : '', nearby].filter(Boolean).join(' ');
    if (type === 'password' || /password|securetext|axsecure/.test(role)) return true;
    if (/password|one-time-code|cc-number|cc-csc/.test(ac)) return true;
    return /(?:password|passwd|pwd|passcode|pin(?![a-z0-9_])|pw(?![a-z0-9_])|otp)(?![a-z])|密码|密碼|口令|验证码|校验码|动态码|安全码|cvv|cvc|one[- ]?time|(?:verification|security)[- ]?code|card\s*number|credit\s*card|debit\s*card|银行卡|信用卡|卡号/i.test(hint);
  };
`

// In-page editing helpers shared by typeActive() and typeRef(). All mutation
// and the final focus/sensitivity checks run in the same page task.
// - domInsertSelectionText() preserves the current caret/selection for
//   typeActive(), refuses non-text input types when execCommand cannot insert,
//   and enforces maxlength on its manual fallback.
// - domReplaceEditable() implements typeRef()'s replace semantics after
//   validating non-text input types without mutating the field.
export const DOM_EDIT_HELPER = String.raw`
  const domInputType = (el) => String((el && el.type) || 'text').toLowerCase();
  const domIsTextField = (el) => {
    const tag = String((el && el.tagName) || '').toLowerCase();
    if (tag === 'textarea') return true;
    if (tag !== 'input') return false;
    return ['text', 'search', 'email', 'url', 'tel', 'password'].includes(domInputType(el));
  };
  const domSetNativeValue = (el, value) => {
    const tag = String((el && el.tagName) || '').toLowerCase();
    let proto = null;
    try {
      if (tag === 'textarea') proto = typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement.prototype : null;
      else if (tag === 'input') proto = typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null;
    } catch (e) {}
    let done = false;
    try {
      const desc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) { desc.set.call(el, value); done = true; }
    } catch (e) {}
    if (!done) {
      try { el.value = value; done = true; } catch (e) { return false; }
    }
    return true;
  };
  const domEmitInput = (el, data) => {
    try { el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: data })); }
    catch (e) {
      try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (e2) {}
    }
  };
  const domMaxLength = (el) => {
    let n = Number(el && el.maxLength);
    return Number.isFinite(n) && n >= 0 ? n : -1;
  };
  const domInsertContent = (el, wanted) => {
    try {
      const sel = typeof getSelection === 'function' ? getSelection() : null;
      if (!sel) return false;
      let range = sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null;
      let inside = false;
      try {
        inside = !!(range && typeof el.contains === 'function' &&
          el.contains(range.startContainer) && el.contains(range.endContainer));
      } catch (e) {}
      if (!inside) {
        range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
      }
      range.deleteContents();
      const node = document.createTextNode(wanted);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      domEmitInput(el, wanted);
      return true;
    } catch (e) { return false; }
  };
  const domInsertSelectionText = (el, wanted) => {
    const tag = String((el && el.tagName) || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
      // Number/date/time inputs expose no selectionStart; never guess and
      // overwrite them with a raw value assignment (invalid text clears them).
      if (!domIsTextField(el) || typeof el.selectionStart !== 'number') return false;
      const before = String(el.value == null ? '' : el.value);
      const start = Math.max(0, Math.min(before.length, el.selectionStart));
      const rawEnd = typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
      const end = Math.max(start, Math.min(before.length, rawEnd));
      let data = String(wanted);
      const max = domMaxLength(el);
      if (max >= 0) {
        const room = max - (before.length - (end - start));
        if (room <= 0) return true;
        if (data.length > room) data = data.slice(0, room);
      }
      const next = before.slice(0, start) + data + before.slice(end);
      if (!domSetNativeValue(el, next)) return false;
      const pos = start + data.length;
      try { el.setSelectionRange(pos, pos); } catch (e) {}
      domEmitInput(el, data);
      return true;
    }
    if (el && el.isContentEditable) return domInsertContent(el, wanted);
    return false;
  };
  const domReplaceEditable = (el, wanted) => {
    const tag = String((el && el.tagName) || '').toLowerCase();
    const text = String(wanted == null ? '' : wanted);
    if (tag === 'input' || tag === 'textarea') {
      if (!domIsTextField(el) && text) {
        // Validate non-text controls on a detached probe before touching the
        // real field, so an invalid value cannot wipe the existing number/date.
        let valid = false;
        try {
          if (typeof document.createElement === 'function') {
            const probe = document.createElement('input');
            probe.type = domInputType(el);
            probe.value = text;
            valid = String(probe.value) === text;
          }
        } catch (e) { valid = false; }
        if (!valid) return false;
      }
      let final = text;
      const max = domMaxLength(el);
      if (domIsTextField(el) && max >= 0 && final.length > max) final = final.slice(0, max);
      if (!domSetNativeValue(el, final)) return false;
      const pos = String(el.value == null ? '' : el.value).length;
      try { el.setSelectionRange(pos, pos); } catch (e) {}
      domEmitInput(el, final);
      return true;
    }
    if (el && el.isContentEditable) {
      try {
        if (typeof document.execCommand === 'function') {
          const range = document.createRange();
          range.selectNodeContents(el);
          const sel = typeof getSelection === 'function' ? getSelection() : null;
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
            const cmd = text ? 'insertText' : 'delete';
            if (document.execCommand(cmd, false, text)) return true;
          }
        }
      } catch (e) {}
      try {
        while (el.firstChild) el.removeChild(el.firstChild);
        if (text) el.appendChild(document.createTextNode(text));
        const sel = typeof getSelection === 'function' ? getSelection() : null;
        if (sel && typeof document.createRange === 'function') {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        domEmitInput(el, text);
        return true;
      } catch (e) { return false; }
    }
    return false;
  };
`

export function refInputExpression(ref, value) {
  return `(() => {
    ${DOM_SENSITIVE_HELPER}
    ${DOM_EDIT_HELPER}
    const wanted = ${JSON.stringify(value == null ? '' : String(value))};
    const el = document.querySelector('[data-dsh-ref="${ref}"]');
    if (!el || !el.isConnected) return { missing: true };
    if (domFieldSensitive(el)) return { sensitive: true };
    if (el.disabled || el.readOnly) return { readonly: true };
    const tag = String(el.tagName || '').toLowerCase();
    const type = (el.type || '').toLowerCase();
    const editable = !!(el.isContentEditable || tag === 'textarea' ||
      (tag === 'input' && !['button','submit','reset','checkbox','radio','range','file','image','color','hidden'].includes(type)) ||
      (el.getAttribute && el.getAttribute('role') === 'textbox'));
    if (!editable) return { ok: true, editable: false };
    try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch (e) {}
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    const active = deepActiveElement();
    if (active && active !== el && domFieldSensitive(active)) return { sensitive: true };
    if (!el.isConnected) return { missing: true };
    if (active !== el) return { ok: true, editable: true, active: false };
    if (domFieldSensitive(el)) return { sensitive: true };
    if (el.disabled || el.readOnly) return { readonly: true };
    if (!domReplaceEditable(el, wanted)) {
      return { ok: true, editable: true, active: true, insertFailed: true };
    }
    return { ok: true, editable: true, active: true, inserted: true };
  })()`
}

export function shortcutGuardExpression(id) {
  return `(() => {
    ${DOM_SENSITIVE_HELPER}
    const el = deepActiveElement();
    if (el && domFieldSensitive(el)) return { sensitive: true };
    const id = ${JSON.stringify(id)};
    try {
      let store = window.__dshOpenskyKeyGuard;
      if (!store || typeof store !== 'object') {
        window.__dshOpenskyKeyGuard = {};
        store = window.__dshOpenskyKeyGuard;
      }
      if (store.current && typeof store.current.remove === 'function') {
        try { store.current.remove(); } catch (e) {}
      }
      const approved = el;
      const state = { blocked: null, timer: null, handler: null, remove: null };
      state.handler = (ev) => {
        try {
          const active = deepActiveElement();
          if (active && domFieldSensitive(active)) state.blocked = 'sensitive';
          else if (active !== approved) state.blocked = 'moved';
          if (state.blocked) {
            try { ev.preventDefault(); } catch (e) {}
            try { ev.stopImmediatePropagation(); } catch (e) {}
          }
        } catch (e) {}
      };
      window.addEventListener('keydown', state.handler, true);
      state.timer = setTimeout(() => { try { state.remove(); } catch (e) {} }, 5000);
      state.remove = () => {
        try { clearTimeout(state.timer); } catch (e) {}
        try { window.removeEventListener('keydown', state.handler, true); } catch (e) {}
      };
      store[id] = state;
      store.current = state;
      return { sensitive: false, guardId: id };
    } catch (e) {
      return { sensitive: false };
    }
  })()`
}

export function shortcutGuardStatusExpression(id) {
  return `(() => {
    const store = window.__dshOpenskyKeyGuard;
    const st = store && typeof store === 'object' ? store[${JSON.stringify(id)}] : null;
    if (!st || typeof st !== 'object') return null;
    const blocked = st.blocked ? st.blocked : null;
    try { if (st && typeof st.remove === 'function') st.remove(); } catch (e) {}
    try {
      if (store) {
        delete store[${JSON.stringify(id)}];
        if (store.current === st) store.current = null;
      }
    } catch (e) {}
    return { blocked: blocked };
  })()`
}

export function sensitiveFieldError(detail) {
  const err = Error(`SensitiveFieldRefused: ${detail}`)
  err.code = 'SENSITIVE_FIELD_REFUSED'
  return err
}

export const OBSERVE_JS = (prefix, maxElements) => `(() => {
  const prefix = ${JSON.stringify(prefix)};
  const max = ${Number(maxElements) || 24};
  if (typeof document.visibilityState === 'string' && document.visibilityState !== 'visible') {
    return { ok: false, visibility: document.visibilityState, title: document.title, url: location.href };
  }
  for (const old of document.querySelectorAll('[data-dsh-ref]')) old.removeAttribute('data-dsh-ref');
  const clean = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
${DOM_SENSITIVE_HELPER}
  const visible = (el) => {
    let r;
    try { r = el.getBoundingClientRect(); } catch (e) { return null; }
    if (!r || r.width < 4 || r.height < 4) return null;
    const cs = getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return null;
    return r;
  };
  const inView = (r) => r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  const labelText = (el) => {
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria;
    try {
      if (el.labels && el.labels.length) {
        const byLabel = clean(Array.from(el.labels).map((l) => (l && (l.innerText || l.textContent)) || '').join(' '));
        if (byLabel) return byLabel;
      }
    } catch (e) {}
    const by = clean(el.getAttribute('aria-labelledby'));
    if (by) {
      const parts = by.split(/\\s+/).map((id) => { const n = document.getElementById(id); return n ? clean(n.innerText || n.textContent) : ''; }).filter(Boolean);
      if (parts.length) return parts.join(' ');
    }
    const txt = clean(el.innerText || el.textContent || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '');
    if (txt) return txt;
    return clean(el.getAttribute('name') || el.id || '');
  };
  const roleOf = (el) => {
    const explicit = clean(el.getAttribute('role')).toLowerCase();
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const t = (el.type || 'text').toLowerCase();
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return tag;
  };
  const sel = 'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="textbox"],[role="searchbox"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="radio"],[role="combobox"],[contenteditable=""],[contenteditable="true"],[onclick],[tabindex]:not([tabindex="-1"])';
  const raw = [];
  const offscreen = [];
  const seen = new Set();
  for (const el of Array.from(document.querySelectorAll(sel))) {
    if (seen.has(el)) continue;
    seen.add(el);
    const r = visible(el);
    if (!r) continue;
    const role = roleOf(el);
    const tag = el.tagName.toLowerCase();
    const type = (el.type || '').toLowerCase();
    const sensitive = domFieldSensitive(el);
    const name = sensitive ? '[password field]' : labelText(el);
    if (!name) continue;
    const disabled = !!(el.disabled || el.getAttribute('aria-disabled') === 'true');
    if (disabled) continue;
    const item = { el, r, role, tag, type, sensitive, name: name.slice(0, 80) };
    if (inView(r)) {
      raw.push(item);
      if (raw.length >= 240) break;
    } else if (offscreen.length < 240) {
      offscreen.push(item);
    }
  }
  if (raw.length < 240 && offscreen.length) raw.push(...offscreen.slice(0, 240 - raw.length));
  const elements = [];
  let n = 0;
  for (const item of raw) {
    if (elements.length >= max) break;
    n += 1;
    const ref = prefix + n;
    try { item.el.setAttribute('data-dsh-ref', ref); } catch (e) { continue; }
    elements.push({
      ref,
      role: item.role,
      tag: item.tag,
      name: item.name,
      sensitive: item.sensitive,
      focused: document.activeElement === item.el,
      inView: inView(item.r),
      value: item.sensitive ? '' : clean(item.el.value || '').slice(0, 60),
      x: Math.round(item.r.left + item.r.width / 2),
      y: Math.round(item.r.top + item.r.height / 2),
    });
    if (n >= 60) break;
  }
  const shortcuts = [];
  try {
    const shortcutSeen = new Set();
    const hinted = document.querySelectorAll('[aria-keyshortcuts],[title*="("],[title*="（"],[aria-label*="("],[aria-label*="（"]');
    let checked = 0;
    for (const el of Array.from(hinted)) {
      if (shortcuts.length >= 80 || checked >= 400) break;
      checked += 1;
      const aria = clean(el.getAttribute('aria-keyshortcuts'));
      let hint = '';
      if (!aria) {
        const t = clean(el.getAttribute('title')) || clean(el.getAttribute('aria-label'));
        const m = /[（(]\\s*([^()（）]{2,48})\\s*[)）]\\s*$/.exec(t);
        if (m && /(?:Ctrl|Control|Alt|Shift|Meta|Command|Win)\\s*\\+/i.test(m[1])) hint = clean(m[1]);
      }
      if (!aria && !hint) continue;
      if (aria.length > 160 || hint.length > 48) continue;
      const r = visible(el);
      if (!r) continue;
      let name = labelText(el);
      if (hint) name = clean(name.replace(/[（(][^()（）]*[)）]\\s*$/, '')) || name;
      if (!name) continue;
      const role = roleOf(el);
      const key = role + '|' + name.toLowerCase() + '|' + (aria || hint).toLowerCase();
      if (shortcutSeen.has(key)) continue;
      shortcutSeen.add(key);
      shortcuts.push({ name: name.slice(0, 72), role: role.slice(0, 24), aria: aria.slice(0, 160), hint: hint.slice(0, 48) });
    }
  } catch (e) {}
  const bodyText = clean(document.body ? (document.body.innerText || document.body.textContent || '') : '').slice(0, 2400);
  return {
    ok: true, visibility: document.visibilityState || 'visible', title: document.title, url: location.href,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1, scrollX: Math.round(scrollX), scrollY: Math.round(scrollY) },
    elements, shortcuts, text: bodyText, interactiveCount: raw.length,
  };
})()`
