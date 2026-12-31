// Provider route/profile/credential resolution and message shaping facade for direct clients.
export { parseProviderFromPatch } from './fast-client-patch.js'
export { profileDirs, findProviderConfig, readCredentialMap, resolveApiKey } from './fast-client-credentials.js'
export { toOpenAIMessages } from './fast-client-messages.js'
