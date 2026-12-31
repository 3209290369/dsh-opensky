// AppShortcutCache dynamic-scan facade: entry/scan, merge and lifecycle method groups.
import { shortcutCacheDynamicEntryMethods } from './shortcut-cache-dynamic-entry.js'
import { shortcutCacheDynamicMergeMethods } from './shortcut-cache-dynamic-merge.js'
import { shortcutCacheDynamicLifecycleMethods } from './shortcut-cache-dynamic-lifecycle.js'

export const shortcutCacheDynamicMethods = {
  ...shortcutCacheDynamicEntryMethods,
  ...shortcutCacheDynamicMergeMethods,
  ...shortcutCacheDynamicLifecycleMethods,
}