// Engine command facade: builtin recognition, Action IR bridge and local fast-path methods.
import { engineCommandContextMethods } from './engine-command-context.js'
import { engineShortcutControlMethods } from './engine-shortcut-control.js'
import { engineActionIrMethods } from './engine-action-ir.js'
import { engineLocalCommandMethods } from './engine-command-local.js'

export { CLICK_NUMBER_RE, isBuiltinCommand } from './engine-command-builtin.js'

export const engineCommandMethods = {
  ...engineCommandContextMethods,
  ...engineShortcutControlMethods,
  ...engineActionIrMethods,
  ...engineLocalCommandMethods,
}
