// App-level security policy for dsh-opensky.
// Hard blocks (always on): password/secure fields are never typed into, and
// UAC/lock/logon/secure desktops are never operated automatically. The host UI
// (DeepSeek Harness itself) is also protected; `open` is still allowed there.
// Public facade: implementation lives in runtime/policy-*.js.
export { APP_MODES, OBSERVE_ACTIONS, normalizeSecurityConfig } from './runtime/policy-config.js'
export {
  appDisplayName, matchesApp, secureWindowReason, isHostApp,
} from './runtime/policy-identity.js'
export {
  SENSITIVE_FIELD_MESSAGE, isSensitiveControl, isSensitiveFocusField, safeControlName,
  normalizeChord, isSafePasswordKey,
} from './runtime/policy-sensitive.js'
export { modeForApp, evaluatePolicy } from './runtime/policy-evaluate.js'
