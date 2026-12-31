// Built-in semantic shortcut packs facade, keyed by app categories produced by
// app-shortcuts.js classifyApp(). Packs live in focused category modules.
import { appShortcutPacks } from './shortcut-packs-apps.js'
import { officeShortcutPacks } from './shortcut-packs-office.js'
import { genericShortcutPack } from './shortcut-packs-generic.js'

export const SHORTCUT_PACKS = {
  browser: appShortcutPacks.browser,
  editor: appShortcutPacks.editor,
  explorer: appShortcutPacks.explorer,
  notepad: appShortcutPacks.notepad,
  word: officeShortcutPacks.word,
  excel: officeShortcutPacks.excel,
  powerpoint: officeShortcutPacks.powerpoint,
  terminal: appShortcutPacks.terminal,
  chat: appShortcutPacks.chat,
  system: appShortcutPacks.system,
  generic: genericShortcutPack,
}

export function curatedPack(category) {
  return SHORTCUT_PACKS[category] || SHORTCUT_PACKS.generic
}