// Guard batch evidence comparison: control-set diffs, focus/foreground changes and classification.
import { sameFocus } from './guard-helpers.js'

export function compareBatchEvidence(before, after) {
  const uiaChanged = before.uiaHash !== after.uiaHash
  const beforeKeys = new Set(before.controls.map((c) => `${c.role}|${c.name}`))
  const afterKeys = new Set(after.controls.map((c) => `${c.role}|${c.name}`))
  const added = after.controls.filter((c) => !beforeKeys.has(`${c.role}|${c.name}`)).map((c) => c.name).filter(Boolean).slice(0, 6)
  const removed = before.controls.filter((c) => !afterKeys.has(`${c.role}|${c.name}`)).map((c) => c.name).filter(Boolean).slice(0, 6)
  const focusChanged = !sameFocus(before.focus, after.focus)
  const hwndChanged = String(before.fg.hwnd ?? '') !== String(after.fg.hwnd ?? '') || before.fg.process !== after.fg.process
  const titleChanged = before.fg.title !== after.fg.title
  return { uiaChanged, added, removed, focusChanged, hwndChanged, titleChanged }
}

export function classifyBatchChange(pixel, changes, dialog) {
  if (dialog.appeared) return 'BlockedByDialog'
  if (changes.hwndChanged) return 'WindowChanged'
  if (pixel.pixelChanged || changes.uiaChanged || changes.focusChanged || changes.titleChanged) return 'Changed'
  // Missing pixel evidence (markScreen/diffMark failed) must not turn into a
  // false "NoVisibleChange" that pauses or derails the task.
  if (!pixel.pixelAvailable) return 'Changed'
  return 'NoVisibleChange'
}

export function buildBatchEvidence(before, after, pixel, changes, dialog) {
  const { uiaChanged, added, removed, focusChanged, hwndChanged, titleChanged } = changes
  return {
    pixel: {
      changed: pixel.changed,
      total: pixel.total,
      ratio: Number(pixel.ratio.toFixed(6)),
      pixelChanged: pixel.pixelChanged,
      targetChanged: pixel.targetChanged,
      targetRect: pixel.targetRect,
    },
    uia: {
      beforeHash: before.uiaHash,
      afterHash: after.uiaHash,
      changed: uiaChanged,
      beforeCount: before.uiaCount,
      afterCount: after.uiaCount,
      added,
      removed,
    },
    foreground: {
      beforeHwnd: before.fg.hwnd,
      afterHwnd: after.fg.hwnd,
      changed: hwndChanged,
      titleChanged,
      beforeTitle: before.fg.title,
      afterTitle: after.fg.title,
    },
    focus: { before: before.focus, after: after.focus, changed: focusChanged },
    dialog,
  }
}