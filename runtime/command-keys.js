// Shortcut chord grammar and key alias normalization shared by the drivers.
// Every desktop driver accepts these chords: optional modifiers
// (primary/ctrl/alt/shift/meta/win) then one key — letters, digits, punctuation,
// function keys F1–F24, and the named navigation/editing keys below — or a single
// modifier on its own (e.g. "meta" opens the Start menu).
const keyPattern =
  "(?:f(?:[1-9]|1[0-9]|2[0-4])|insert|printscreen|prtsc|capslock|numlock|scrolllock|pause|menu|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown|[a-z0-9,./=\\[\\]\\-;'`\\\\])"
const modPattern = '(?:primary|ctrl|alt|shift|meta|win)'
const chordPattern = `(?:(?:${modPattern}\\s*\\+\\s*){0,4}${keyPattern}|${modPattern})`
export const chordOnly = new RegExp('^' + chordPattern + '$', 'i')
// Models and people spell the same keys many ways. Map every alias onto a
// canonical chord the drivers and chordPattern already accept.
const aliasKeys = {
  control: 'ctrl', ctl: 'ctrl', cmd: 'primary', command: 'primary', win: 'meta', windows: 'meta',
  super: 'meta', os: 'meta', gui: 'meta', option: 'alt', opt: 'alt', return: 'enter',
  cr: 'enter', esc: 'escape', del: 'delete', bs: 'backspace', spacebar: 'space',
  'space bar': 'space', arrowup: 'up', arrow_up: 'up', 'arrow up': 'up', arrowdown: 'down',
  arrow_down: 'down', 'arrow down': 'down', arrowleft: 'left', arrow_left: 'left',
  'arrow left': 'left', arrowright: 'right', arrow_right: 'right', 'arrow right': 'right',
  pgup: 'pageup', page_up: 'pageup', 'page up': 'pageup', prior: 'pageup', pgdn: 'pagedown',
  page_down: 'pagedown', 'page down': 'pagedown', next: 'pagedown', equal: '=', equals: '=', plus: '=',
  minus: '-', dash: '-', hyphen: '-', comma: ',', period: '.', dot: '.', slash: '/',
  '>': 'shift+.', greaterthan: 'shift+.', 'greater than': 'shift+.', '<': 'shift+,', lessthan: 'shift+,', 'less than': 'shift+,',
  forwardslash: '/', bracketleft: '[', leftbracket: '[', bracketright: ']', rightbracket: ']',
  ins: 'insert', prtsc: 'printscreen', prtscn: 'printscreen', 'print screen': 'printscreen',
  caps: 'capslock', 'caps lock': 'capslock', 'num lock': 'numlock', brk: 'pause', break: 'pause',
  'scroll lock': 'scrolllock', apps: 'menu', contextmenu: 'menu',
  'windows key': 'meta', 'win key': 'meta', 'start key': 'meta', start: 'meta', superkey: 'meta',
}
const arithmeticLiteral = /^[0-9+\-*/=.()%\s]{1,64}$/
// A shortcut like "win+r" means the Windows key (meta); "meta" alone is a valid press.
// Empty components stay in the result so chordOnly and the drivers reject
// "+delete", "ctrl++a" and "ctrl+enter+" instead of dropping them.
const modifierNames = new Set(['primary', 'ctrl', 'alt', 'shift', 'meta'])
export function normalizeShortcut(value) {
  const base = value.toLowerCase().replace(/\s+/g, ' ').trim().replace(/\s*\+\s*/g, '+')
  // "ctrl++" / "ctrl+shift++" is common shortcut notation for the plus key;
  // turn the trailing "++" into an explicit "plus" token instead of rejecting it.
  const chord = base.endsWith('++') ? `${base.slice(0, -1)}plus` : base
  const out = []
  for (const rawPart of chord.split('+')) {
    const expanded = Object.hasOwn(aliasKeys, rawPart) ? aliasKeys[rawPart] : rawPart
    for (const part of expanded.split('+')) {
      // `<` / `>` expand to Shift+, / Shift+. and command/control can map to
      // different modifier names for the same physical key — collapse an
      // already-present modifier family (primary == ctrl) instead of sending
      // the same key twice (e.g. "ctrl+primary+a" -> "ctrl+a").
      const modFamily = (p) => (p === 'primary' ? 'ctrl' : p)
      if (modifierNames.has(part) && out.some((p) => modifierNames.has(p) && modFamily(p) === modFamily(part))) continue
      out.push(part)
    }
  }
  return out.join('+')
}

// Models naturally send calculator input such as "+", "*" or "/8" to press.
// Treat pure arithmetic text as literal type input instead of failing a round.
export function isArithmeticLiteral(value) {
  return arithmeticLiteral.test(String(value ?? '').trim())
}
