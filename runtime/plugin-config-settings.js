// Plugin settings loading and normalized review, execution, browser and HUD configuration.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeSecurityConfig } from '../policy.js'
import { DEFAULT_MESSAGE_WAIT_MS } from '../takeover.js'

// Missing configuration is normal. A damaged settings file must not silently
// disable the user's approval or application policy.
function loadSettings(dataDir) {
  const file = join(dataDir, 'config.json')
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('expected a JSON object')
    return raw
  } catch (e) {
    if (e.code === 'ENOENT') return {}
    throw Error(`无法读取 ${file}。请检查文件权限和 JSON 格式（UTF-8，不含注释或尾逗号）。`)
  }
}
export function readConfig() {
  const env = process.env
  const dataDir = env.DSH_OPENSKY_DATA || join(homedir(), '.dsh', 'plugin-data', 'dsh-opensky')
  const file = loadSettings(dataDir)
  const pick = (v) => (['matters', 'all', 'hand', 'never'].includes(v) ? v : null)
  const fileReview =
    pick(file.review) ||
    (file.autoApprove === true ? 'never' : null) ||
    (file.approval === 'allow' || file.approval === 'never' ? 'never' : null) ||
    (file.approval === 'ask' ? 'matters' : null) ||
    (file.autoApprove === false ? 'matters' : null)
  const review = pick(env.DSH_OPENSKY_REVIEW) || fileReview || 'matters'
  const settle = Number(env.DSH_OPENSKY_SETTLE)
  // Low-disruption execution mode. Default borrow: physical input briefly takes
  // the target window/cursor and restores the user's foreground/cursor after
  // each step; UIA InvokePattern/ValuePattern runs in the background. local
  // disables the restore behavior. hidden/vm are recognized but not yet built.
  const modeRaw = String(
    env.DSH_OPENSKY_MODE ?? file.mode ?? file.executionMode ?? file.isolation?.mode ?? ''
  ).trim().toLowerCase()
  const modeAlias = modeRaw === 'low-disruption' ? 'borrow' : modeRaw
  let mode = ['local', 'borrow'].includes(modeAlias) ? modeAlias : 'borrow'
  let modeError = null
  if (modeAlias && !['local', 'borrow'].includes(modeAlias)) {
    mode = 'borrow'
    modeError = `Execution mode "${modeRaw}" is not implemented in this build. Set DSH_OPENSKY_MODE (or config mode) to "borrow" or "local".`
  }
  const typeRaw = String(env.DSH_OPENSKY_TYPE_MODE ?? file.typeMode ?? file.input?.typeMode ?? '').trim().toLowerCase()
  const typeMode = ['keyboard', 'off'].includes(typeRaw) ? 'keyboard' : 'auto'
  const browserCfg = file.browser && typeof file.browser === 'object' ? file.browser : {}
  const cdpUrl = String(env.DSH_OPENSKY_CDP_URL || browserCfg.cdpUrl || browserCfg.url || 'http://127.0.0.1:9222').trim()
  const cdpEnabled = !(env.DSH_OPENSKY_CDP === '0' || browserCfg.enabled === false)
  const maxEl = Number(browserCfg.maxElements)
  const browser = {
    enabled: cdpEnabled,
    cdpUrl: cdpUrl || 'http://127.0.0.1:9222',
    maxElements: Number.isFinite(maxEl) ? Math.max(8, Math.min(40, Math.floor(maxEl))) : 24,
  }
  const hudCfg = file.hud && typeof file.hud === 'object' ? file.hud : {}
  const hudWaitRaw = Number(env.DSH_OPENSKY_HUD_WAIT_MS ?? hudCfg.messageWaitMs)
  const hud = {
    enabled: !(env.DSH_OPENSKY_HUD === '0' || env.DSH_OPENSKY_HUD === 'false' || hudCfg.enabled === false),
    escStops: !(env.DSH_OPENSKY_HUD_ESC === '0' || env.DSH_OPENSKY_HUD_ESC === 'false' || hudCfg.escStops === false),
    messageWaitMs: Number.isFinite(hudWaitRaw)
      ? Math.max(0, Math.min(30000, Math.floor(hudWaitRaw)))
      : DEFAULT_MESSAGE_WAIT_MS,
  }
  return {
    review,
    mode,
    modeError,
    typeMode,
    slow: env.DSH_OPENSKY_SLOW === '1' || env.DSH_OPENSKY_SLOW === 'true',
    settle: Number.isFinite(settle) && settle >= 0 && settle <= 5000 ? settle : 320,
    dataDir,
    live: file.live,
    security: normalizeSecurityConfig(file),
    browser,
    hud,
  }
}

export function readLiveConfig(dataDir) {
  const raw = loadSettings(dataDir)
  return raw.live && typeof raw.live === 'object' ? raw : null
}
