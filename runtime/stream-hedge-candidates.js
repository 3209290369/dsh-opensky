// Hedge candidate route selection and opening with alternate error reporting.
export function hedgeCandidates(alternate, alternates) {
  return Array.isArray(alternates) && alternates.length
    ? alternates.filter(Boolean)
    : alternate ? [alternate] : []
}

export function createHedgeOpener({ runtime, primary, candidates, first, hedgeMs, onHedge, onHedgeError }) {
  let nextAlt = 0
  const openNext = () => {
    for (;;) {
      let cand = primary
      let kind = 'retry'
      if (nextAlt < candidates.length) {
        cand = candidates[nextAlt]
        kind = 'alternate'
        nextAlt++
      } else if (nextAlt > 0) {
        return null
      }
      try {
        const entry = runtime.open(cand, kind)
        try { onHedge?.({ afterMs: hedgeMs, primary: first.name, hedge: entry.name, kind: entry.kind }) } catch {}
        return entry
      } catch (e) {
        if (kind === 'alternate') {
          try {
            onHedgeError?.({
              name: `${cand.provider}/${cand.model}`,
              provider: cand.provider,
              model: cand.model,
              error: e?.message || String(e),
            })
          } catch {}
          continue
        }
        return null
      }
    }
  }
  openNext.hasMore = () => nextAlt < candidates.length
  return openNext
}