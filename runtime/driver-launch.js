// Host launch resolution, virtual-key mapping and host executable paths.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { powershellPath } from '../ui.js'
import { normalizeShortcut } from '../commands.js'

const __dirname = dirname(dirname(fileURLToPath(import.meta.url)))
const hostScript = join(__dirname, 'scripts', 'win-host.ps1')
export const nativeHostBin = join(__dirname, 'scripts', 'bin', 'openskyd.exe')

// The native sidecar is the default on Windows x64 since all RPC actions have
// native implementations. Missing binaries (or non-Windows platforms) fall back
// to the PowerShell host; DSH_OPENSKY_HOST=powershell forces the old host.
export function resolveHostLaunch({
  host = process.env.DSH_OPENSKY_HOST || 'auto',
  nativeBin = process.env.DSH_OPENSKY_NATIVE_BIN || nativeHostBin,
  platform = process.platform,
  exists = existsSync,
} = {}) {
  const wanted = String(host || 'auto').trim().toLowerCase()
  if ((wanted === 'auto' || wanted === 'rust' || wanted === 'native') &&
      platform === 'win32' && nativeBin && exists(nativeBin)) {
    return { kind: 'rust', command: nativeBin, args: [] }
  }
  return {
    kind: 'powershell',
    command: powershellPath(),
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', hostScript],
  }
}

const VK = {
  enter: 0x0d, tab: 0x09, space: 0x20, escape: 0x1b, backspace: 0x08, delete: 0x2e,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28, home: 0x24, end: 0x23,
  pageup: 0x21, pagedown: 0x22,
  insert: 0x2d, printscreen: 0x2c, pause: 0x13, capslock: 0x14, numlock: 0x90, scrolllock: 0x91, menu: 0x5d,
  ',': 0xbc, '.': 0xbe, '/': 0xbf, '[': 0xdb, ']': 0xdd, '=': 0xbb, '-': 0xbd,
  ';': 0xba, "'": 0xde, '`': 0xc0, '\\': 0xdc,
}
const MODIFIERS = { primary: 0x11, ctrl: 0x11, shift: 0x10, alt: 0x12, meta: 0x5b }
export const BORROW_CLEANUP_GRACE_MS = 500
for (let i = 0; i < 26; i++) VK[String.fromCharCode(97 + i)] = 0x41 + i
for (let i = 0; i < 10; i++) VK[String(i)] = 0x30 + i
for (let i = 1; i <= 24; i++) VK['f' + i] = 0x6f + i // F1 = 0x70

export function virtualKeys(chord) {
  const parts = normalizeShortcut(String(chord)).split('+')
  const out = []
  // A lone modifier is itself a key: "meta"/"win" opens the Start menu.
  if (parts.length === 1 && Object.hasOwn(MODIFIERS, parts[0])) return [MODIFIERS[parts[0]]]
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (i < parts.length - 1) {
      if (!Object.hasOwn(MODIFIERS, part)) throw Error('Unsupported shortcut')
      out.push(MODIFIERS[part])
    } else {
      if (!Object.hasOwn(VK, part)) throw Error('Unsupported shortcut')
      out.push(VK[part])
    }
  }
  return out
}
