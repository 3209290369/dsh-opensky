// Fire-and-forget screen overlay: labels, boxes, lines and numbered points.
import { spawn } from 'node:child_process'
import { encode, powershellPath, psArgs, runSelftest } from './ui-powershell.js'

// `marks` use screen pixels: {action, x, y, w, h, text} or
// {action:'numbers', points:[{x, y, n}]}. Auto-closes after durationMs.
export function showOverlay(marks, durationMs = 7000) {
  if (!Array.isArray(marks) || !marks.length) return false
  try {
    const child = spawn(powershellPath(), psArgs('overlay.ps1', encode({ marks, durationMs })), {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

// Render overlay marks to a PNG for testing (no window shown).
export function overlaySelftest(marks, outPng) {
  return runSelftest('overlay.ps1', encode({ marks, selftest: outPng }), outPng)
}