// App identity matching (exe/path only), host detection and secure-desktop checks.
// Public facade: matching lives in policy-identity-match.js and guard checks in policy-identity-guard.js.
export {
  URL_BROWSERS, baseName, matchToken, programAliases, patternTokens, appDisplayName, matchesApp,
} from './policy-identity-match.js'
export { secureWindowReason, isHostApp } from './policy-identity-guard.js'