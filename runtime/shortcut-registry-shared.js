// Shared shortcut registry facade: re-export schema helpers, storage and preconditions.
export {
  REGISTRY_VERSION, DEFAULT_REGISTRY_TTL_MS, REGISTRY_FILE, OVERRIDES_FILE, MAX_ENTRIES_PER_APP,
  normalizeIntentKey, cleanIntentDisplay, cleanChord, cleanScannedChord, cleanUse,
} from './shortcut-registry-schema.js'
export { fingerprintApp, emptyData, emptyOverrides, writeJsonFile } from './shortcut-registry-storage.js'
export { checkShortcutPreconditions } from './shortcut-registry-preconditions.js'