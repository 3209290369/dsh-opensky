// Tie the tool call's AbortSignal to the desktop helper's pending RPCs: when
// the host cancels a tool call, reject the in-flight win-host request right
// away instead of waiting up to the RPC timeout (30–60s) before the live loop
// notices. Returns an unbind function that must be called in finally.
export function bindDriverAbort(signal, getDriver) {
  if (!signal || typeof signal.addEventListener !== 'function') return () => {}
  const onAbort = () => {
    let reason = signal.reason
    if (reason instanceof Error) reason = reason.message
    try {
      getDriver?.()?.cancelPending?.(reason || 'Cancelled by user.')
    } catch {}
  }
  if (signal.aborted) onAbort()
  else signal.addEventListener('abort', onAbort, { once: true })
  return () => {
    try { signal.removeEventListener('abort', onAbort) } catch {}
  }
}
