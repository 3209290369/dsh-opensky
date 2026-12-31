// Workflow observation snapshot for LiveRunner: selector data with sensitive fields redacted.
import { isSensitiveControl, safeControlName } from '../policy.js'

export const liveCallSnapshotMethods = {
  // Compact snapshot of the current UIA observation for workflow recording
  // (selectors + before/after diffing); never includes sensitive field names.
  observationSnapshot() {
    const obs = this.engine?.guard?.observation
    if (!obs) return null
    return {
      id: obs.id || null,
      window: obs.window ?? null,
      title: obs.title ?? '',
      items: (Array.isArray(obs.items) ? obs.items : []).map((it) => {
        const secObj = {
          name: it.name, role: it.role, automationId: it.automationId || '',
          sensitive: it.sensitive === true, isPassword: it.isPassword === true,
        }
        const sensitive = isSensitiveControl(secObj)
        return {
          id: it.id, token: it.token,
          name: sensitive ? safeControlName(secObj) : it.name,
          role: it.role,
          // Never persist identifiers of sensitive fields in the snapshot.
          ...(it.automationId && !sensitive ? { automationId: it.automationId } : {}),
          x: it.x, y: it.y, w: it.w, h: it.h,
          source: it.source || 'uia',
          sensitive,
        }
      }),
      app: obs.app ? { title: obs.app.title || '', exe: obs.app.exe || '', pid: obs.app.pid ?? null } : null,
      focus: (() => {
        const f = this.engine?.guard?.focusBefore?.field || null
        if (!f || typeof f !== 'object') return null
        const secObj = {
          name: f.name || '', role: f.role || '', automationId: f.automationId || '',
          sensitive: f.sensitive === true, isPassword: f.isPassword === true,
        }
        const sensitive = isSensitiveControl(secObj)
        return {
          field: {
            name: sensitive ? safeControlName(secObj) : String(f.name || '').slice(0, 64),
            role: String(f.role || '').slice(0, 32),
            type: String(f.type || f.inputType || '').slice(0, 24),
            ...(f.automationId && !sensitive ? { automationId: String(f.automationId).slice(0, 96) } : {}),
            sensitive,
            isPassword: f.isPassword === true,
          },
        }
      })(),
    }
  },
}
