// Race the stalled primary leg against hedge legs until one yields the first chunk.
export async function* raceHedgeLegs({ runtime, first, second: initialSecond, firstPending, openNext, onHedgeError }) {
  const { advance, close, wait, throwIfAborted } = runtime
  const NEVER = new Promise(() => {})
  let second = initialSecond
  let firstWait = firstPending
  let secondWait = second ? advance(second) : NEVER
  let firstAlive = true
  let secondAlive = !!second
  let lastError = null
  for (;;) {
    throwIfAborted()
    const race = await wait(Promise.race([firstWait, secondWait]))
    throwIfAborted()
    const isFirst = race.entry === first
    if (race.value == null) {
      close(race.entry)
      if (race.error) lastError = race.error
      if (isFirst) { firstAlive = false; firstWait = NEVER } else { secondAlive = false; secondWait = NEVER }
      if (!isFirst && race.error && second.kind === 'alternate') {
        // The hedge route itself failed before emitting anything (bad key,
        // unsupported model, quota…): let the caller stop using it.
        try { onHedgeError?.({ name: second.name, provider: second.provider, model: second.model, error: race.error?.message || String(race.error) }) } catch {}
      }
      if (!isFirst && !secondAlive && openNext.hasMore()) {
        // Primary may still be pending: keep the race alive with the next
        // configured fallback instead of waiting only on the stalled primary.
        throwIfAborted()
        const next = openNext()
        if (next) {
          second = next
          secondWait = advance(next)
          secondAlive = true
        } else {
          secondWait = NEVER
          secondAlive = false
        }
        continue
      }
      if (!firstAlive && !secondAlive) {
        // If every leg died without yielding, surface the error instead of
        // returning silently as if the model had produced an empty reply.
        if (lastError) throw lastError
        return null
      }
      continue
    }
    close(isFirst ? second : first)
    yield race.value
    return race.entry
  }
}