// Shared workflow replay helpers: interruptible waits and UIA/OCR target lookup.
import { setTimeout as delay } from 'node:timers/promises'

export const norm = (v) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim()

// Workflow waits must stay interruptible: a plain delay(15s) would ignore Esc /
// user takeover and stale-session checks for the whole wait.
export async function waitInterruptible(step, { signal, check } = {}) {
  // Missing / null / empty seconds use the documented 0.4 s default (same as
  // engine wait steps) instead of Number(null) === 0 skipping the wait entirely.
  const raw = step?.seconds == null || step.seconds === '' ? NaN : Number(step.seconds)
  const secs = Number.isFinite(raw) ? Math.max(0, Math.min(15, raw)) : 0.4
  const until = performance.now() + secs * 1000
  for (;;) {
    signal?.throwIfAborted?.()
    await check?.()
    const left = until - performance.now()
    if (left <= 0) break
    await delay(Math.min(150, left))
  }
}

export function waitFailed(out) {
  if (out && typeof out === 'object' && out.ok === false) return true
  const result = typeof out === 'string' ? out : String(out?.result ?? '')
  const notes = Array.isArray(out?.notes) ? out.notes : []
  // Only the engine's own timeout wording at the start of the result/note means
  // a failed waitFor. A successful waitFor may include arbitrary last-state
  // screen text (even the literal phrase "waitFor timed out") after its
  // "waitFor satisfied ..." prefix and must not be misreported as a miss.
  return /^\s*waitFor timed out\b/i.test(result) || notes.some((n) => /^\s*waitFor timed out\b/i.test(String(n)))
}

export async function findRichItem(guard, selector, { allowOcr = false } = {}) {
  if (!guard || !selector || !selector.name) return null
  const wanted = norm(selector.name)
  if (!wanted) return null
  const wantedRole = String(selector.role ?? '').trim().toLowerCase()
  const pick = (items) => {
    const list = Array.isArray(items) ? items : []
    const exact = list.filter((it) => norm(it.name) === wanted)
    let pool = exact.length ? exact : []
    if (!pool.length) {
      // Prefer controls whose name contains the full recorded name (e.g. a
      // suffix was added to the label). Only fall back to a shorter control
      // whose name is contained in the recorded name when nothing contains the
      // recorded name, so "发送消息" does not click a smaller unrelated "发送".
      const forward = list.filter((it) => {
        const n = norm(it.name)
        return n && n.includes(wanted)
      })
      if (forward.length) pool = forward
      else {
        // Only allow a shorter control when it still carries at least 3 chars;
        // otherwise "发送消息" would silently degrade to an unrelated "发送".
        pool = list.filter((it) => {
          const n = norm(it.name)
          return n && n.length >= 3 && wanted.length >= 3 && wanted.includes(n)
        })
      }
    }
    if (!pool.length) return null
    if (wantedRole && wantedRole !== 'ocr-text' && wantedRole !== 'element') {
      const byRole = pool.filter((it) => String(it.role ?? '').trim().toLowerCase() === wantedRole)
      if (byRole.length) pool = byRole
    }
    if (selector.automationId) {
      const byAid = pool.filter((it) => String(it.automationId ?? it.automation_id ?? '') === selector.automationId)
      if (byAid.length) pool = byAid
    }
    return pool.slice().sort((a, b) => {
      const ai = a.invoke ? 0 : 1
      const bi = b.invoke ? 0 : 1
      if (ai !== bi) return ai - bi
      return (Number(a.w) || 0) * (Number(a.h) || 0) - (Number(b.w) || 0) * (Number(b.h) || 0)
    })[0] || null
  }
  let obs = null
  try {
    obs = typeof guard.map === 'function' ? await guard.map({ fresh: true }) : guard.observation
  } catch {
    // Fail closed: a failed fresh UIA scan must not fall back to cached items
    // from an older observation — their coordinates may point at a different UI.
    return null
  }
  let item = pick(obs?.items || [])
  if (!item && allowOcr && typeof guard.refreshOcr === 'function') {
    try {
      const previousOcr = guard.ocr
      const refreshed = await guard.refreshOcr({ force: true })
      const freshOcr = refreshed || guard.ocr
      // A failed forced capture (null result) can leave the previous cache in
      // place. Only trust OCR that this call actually refreshed.
      if (freshOcr && freshOcr !== previousOcr) item = pick(freshOcr.lines || [])
    } catch {}
  }
  return item
}