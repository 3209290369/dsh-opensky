// Stale-observation recovery for LiveRunner: fresh settle, screenshot and hints.
export const liveCallRecoverMethods = {
  async recoverCall(message, live) {
    const stale = message.startsWith('StaleObservation')
    const result = { res: { result: message, notes: [], marks: [] } }
    if (!stale) {
      result.res.notes.push('Nothing was executed for this call. Use a numbered id from the latest screenshot, pixel x,y, or an exact name from the Controls list.')
      return result
    }
    // Our own pre-call checks (foreground probe) stop before any step runs;
    // only engine-side stale stops can leave earlier steps half-applied.
    const executed = !/nothing was executed/i.test(message)
    result.res.stale = true
    const lead = executed
      ? 'The call stopped at a stale observation; any earlier steps in the same call may already have executed — check the fresh screenshot before retrying and do not repeat actions that are already visible as done.'
      : 'The call stopped at a stale observation before any action ran; the desktop is unchanged.'
    try {
      await this.waitScreenSettled({ signal: live.signal })
      live.check()
      const snap = await this.annotatedSnap({ signal: live.signal })
      live.check()
      this.currentObsId = snap.obsId || null
      Object.assign(result, snap, {
        frameKey: this.lastSnap?.key,
        appCard: this.shortcutCardFor(snap.fg || this.engine?.guard?.observation?.app || null),
        browser: await this.browserHint(snap.obsId, snap.fg).catch(() => ''),
      })
      result.res.notes.push(`${lead} A fresh screenshot${snap.obsId ? ` and Observation ID ${snap.obsId}` : ''} is attached; old coordinates, ids and tokens are stale — retry from it.`)
    } catch (error) {
      this.invalidateSnapForFailure()
      result.snapError = error
      result.res.notes.push(`${lead} A fresh screenshot could not be taken: ${error?.message || error}`)
    }
    return result
  }
}
