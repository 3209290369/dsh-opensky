// LiveRunner call facade: observation snapshot, guarded desktop call and stale-observation recovery.
import { liveCallSnapshotMethods } from './live-call-snapshot.js'
import { liveCallStartMethods } from './live-call-start.js'
import { liveCallRecoverMethods } from './live-call-recover.js'

export const liveCallMethods = {
  ...liveCallSnapshotMethods,
  ...liveCallStartMethods,
  ...liveCallRecoverMethods,
}
