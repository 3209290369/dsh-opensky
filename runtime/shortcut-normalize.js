// Scanned shortcut/key normalization shared by the app shortcut cache.
const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Win', 'Meta']
const SCANNED_KEY_RE = /^(?:f(?:[1-9]|1[0-9]|2[0-4])|delete|enter|escape|tab|space|backspace|home|end|pageup|pagedown|left|right|up|down|insert|printscreen|capslock|numlock|scrolllock|pause|menu|plus|minus|[a-z0-9,./=\[\]\-;'`\\<>])$/i
const NAMED_KEYS = {
  delete: 'Delete', enter: 'Enter', escape: 'Escape', tab: 'Tab', space: 'Space',
  backspace: 'Backspace', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown',
  left: 'Left', right: 'Right', up: 'Up', down: 'Down', insert: 'Insert',
  printscreen: 'PrintScreen', capslock: 'CapsLock', numlock: 'NumLock', scrolllock: 'ScrollLock',
  pause: 'Pause', menu: 'Menu', plus: 'Plus', minus: 'Minus',
}

export function cleanScannedKeys(raw) {
  let s = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\s*\+\s*/g, '+')
    .replace(/\b(?:control|ctrl)\b/gi, 'Ctrl')
    .replace(/\bwindows\b/gi, 'Win')
    .replace(/\bwin\b/gi, 'Win')
    .replace(/\balt\b/gi, 'Alt')
    .replace(/\bshift\b/gi, 'Shift')
    .replace(/\bmeta\b/gi, 'Meta')
    .trim()
  // "Ctrl++" is a common accelerator spelling for the plus key.
  if (s.endsWith('++')) s = `${s.slice(0, -1)}plus`
  if (!s || s.length > 36) return ''
  if (/[;\r\n]/.test(s)) return ''
  const parts = s.split('+')
  if (parts.some((p) => !p)) return ''
  if (parts.length === 1) {
    const only = parts[0]
    if (/^F(?:[1-9]|1[0-9]|2[0-4])$/i.test(only)) return only.toUpperCase()
    return ''
  }
  const mods = parts.slice(0, -1)
  const key = parts[parts.length - 1]
  if (!mods.every((m) => MODIFIERS.includes(m))) return ''
  if (new Set(mods).size !== mods.length) return ''
  if (MODIFIERS.includes(key)) return ''
  if (!SCANNED_KEY_RE.test(key)) return ''
  const orderedMods = MODIFIERS.filter((m) => mods.includes(m))
  const finalKey = /^[a-z]$/i.test(key)
    ? key.toUpperCase()
    : (/^f(?:[1-9]|1[0-9]|2[0-4])$/i.test(key) ? key.toUpperCase() : (NAMED_KEYS[key.toLowerCase()] ?? key))
  return [...orderedMods, finalKey].join('+')
}

export function cleanScannedUse(raw) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').replace(/;/g, ',').trim()
  return s.length > 72 ? s.slice(0, 72) : s
}

export function cleanDynamicSource(raw) {
  const s = String(raw ?? '').toLowerCase()
  return s === 'msaa' || s === 'dom' ? s : 'uia'
}

export function keyIdentity(keys) {
  const parts = String(keys ?? '').toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean)
    .map((p) => (p === 'control' ? 'ctrl' : p === 'windows' ? 'win' : p))
  const order = { ctrl: 0, alt: 1, shift: 2, win: 3, meta: 4 }
  const mods = parts.filter((p) => Object.hasOwn(order, p)).sort((a, b) => order[a] - order[b])
  const rest = parts.filter((p) => !Object.hasOwn(order, p))
  return [...mods, ...rest].join('+')
}

export function baseKeyIdentities(keys) {
  const out = new Set()
  for (const line of Array.isArray(keys) ? keys : []) {
    const raw = String(line)
    // K('Alt+=', use) renders as "Alt+==autosum": the first '=' is part of
    // the chord, not the keys/description delimiter.
    const eq = raw.indexOf('==')
    const left = eq >= 0 ? `${raw.slice(0, eq)}=` : raw.split('=')[0]
    for (const chord of left.split(' / ')) {
      const id = keyIdentity(chord)
      if (id) out.add(id)
    }
  }
  return out
}
