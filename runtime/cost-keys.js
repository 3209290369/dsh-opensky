// Keyboard and app risk classification for dsh-opensky cost analysis.
// Matched against a Mac bundle ID or a Windows program name.
const terminals =
  /terminal|iterm|warp|ghostty|kitty|alacritty|wezterm|hyper|tabby|rio\b|^(?:cmd|powershell|pwsh|conhost|wsl|bash|putty|mintty|openconsole)(?:\.exe)?$|vscode|^code(?: - insiders)?(?:\.exe)?$|cursor|todesktop|windsurf|vscodium|zed|jetbrains|idea64|pycharm|webstorm/i
const messengers =
  /mobilesms|whatsapp|telegram|signal|slack|discord|teams|messenger|wechat|weixin|xinwechat|wxwork|wecom|doubao|line\b|kakao|viber|skype|zoom|lark|feishu|dingtalk/i
const mail = /apple\.mail|outlook|thunderbird|spark|airmail|olk(?:\.exe)?$/i
const files = /apple\.finder|^explorer(?:\.exe)?$/i

const editing =
  /^(?:shift\+)?(?:tab|escape|left|right|up|down|home|end|pageup|pagedown|backspace|[a-z0-9,./=[\]-])$/i
const commands =
  /^(?:primary|ctrl|alt|shift)(?:\+(?:primary|ctrl|alt|shift))?\+(?:tab|left|right|up|down|home|end|pageup|pagedown|[a-z0-9,./=[\]-])$/i

// Return and Space press whatever is focused, so they need to know where.
export function submits(step, app) {
  if (!app) return 'unknown'
  if (terminals.test(app.id)) return 'run'
  if (messengers.test(app.id)) return 'send'
  return step.effect === 'none' ? null : 'unknown'
}
export function key(step, app, platform) {
  // On Windows "primary" is Ctrl; Opensky matched the canonical chord.
  const chord = step.text.toLowerCase()
  if (chord === 'enter' || chord === 'space') return submits(step, app)
  if (chord === 'shift+enter') return null
  if (/\+enter$/.test(chord)) return 'send'
  if (/(?:^|\+)(?:delete|backspace)$/.test(chord)) {
    if (chord === 'backspace') return null
    if (chord === 'delete' && (platform === 'darwin' || (app && !files.test(app.id)))) return null
    return 'delete'
  }
  if (mail.test(app?.id) && chord === 'primary+shift+d') return 'send'
  if (chord === 'primary+alt+v') return 'move'
  // A pasted line break runs the command in front of it.
  if ((!app || terminals.test(app.id)) && /^(?:primary|ctrl)\+(?:shift\+)?v$/.test(chord))
    return app ? 'run' : 'unknown'
  return editing.test(chord) || commands.test(chord) ? null : 'unknown'
}

// Shell associations and shortcuts can also launch programs.
export function isOpenPath(text) {
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(String(text ?? '').trim())
}