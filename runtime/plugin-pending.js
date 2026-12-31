// Per-conversation pending desktop snapshots (one-shot, never shared across conversations).
export function createPendingStore() {
  const pendings = new Map()
  function clearPending(owner) {
    if (owner == null) return
    const entry = pendings.get(owner)
    if (entry) clearTimeout(entry.timer)
    pendings.delete(owner)
  }
  function clearAllPending() {
    for (const entry of pendings.values()) clearTimeout(entry.timer)
    pendings.clear()
  }
  return {
    clearPending,
    clearAllPending,
    getPending: (owner) => pendings.get(owner),
    setPending: (owner, entry) => { pendings.set(owner, entry) },
  }
}