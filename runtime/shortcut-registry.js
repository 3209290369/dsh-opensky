// Public shortcut-registry facade. Internal modules split shared helpers, core
// persistence, user overrides and layered entry resolution; the public exports
// stay exactly the same.
import { ShortcutRegistryEntries } from './shortcut-registry-entries.js'
export {
  REGISTRY_VERSION, DEFAULT_REGISTRY_TTL_MS, REGISTRY_FILE, OVERRIDES_FILE, MAX_ENTRIES_PER_APP,
  normalizeIntentKey, fingerprintApp, checkShortcutPreconditions,
} from './shortcut-registry-shared.js'
export { SHORTCUT_PACKS } from './shortcut-packs.js'

export class ShortcutRegistry extends ShortcutRegistryEntries {}
