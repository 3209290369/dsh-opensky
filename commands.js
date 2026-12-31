// Ported from Opensky 0.9.2 app/commands.js (MIT), adapted for Windows / DSH.
// Public facade: implementation lives in runtime/command-*.js.
export { folders, windowsApps, programs, appNames, appName } from './runtime/command-catalog.js'
export { normalizeShortcut, chordOnly } from './runtime/command-keys.js'
export { quickCommand } from './runtime/command-phrases.js'
export {
  withoutCommandPrefix, chineseCommands, local, navigation, LocalCommands,
} from './runtime/command-local.js'
export { actions, maxSteps, tool } from './runtime/command-schema.js'
export { normalizeWindowTarget } from './runtime/command-window.js'
export { validate } from './runtime/command-validate.js'
