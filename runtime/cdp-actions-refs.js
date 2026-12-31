// BrowserCDP ref lookup methods: ref validation, observation binding and text search.
import { REF_RE, normText } from './cdp-core.js'

export const cdpRefMethods = {
  resolveRef(ref, { screenObsId = null } = {}) {
    const r = String(ref ?? '').trim()
    if (!r || !REF_RE.test(r)) throw Error(`StaleObservation: invalid browser ref "${r.slice(0, 30)}"`)
    const obs = this.current()
    if (!obs) throw Error('StaleObservation: no active browser observation. Use a ref from the latest Browser DOM list.')
    if (screenObsId && obs.screenObsId !== screenObsId) {
      throw Error(`StaleObservation: browser ref "${r}" belongs to observation ${obs.screenObsId || 'unknown'}, not ${screenObsId}.`)
    }
    const item = obs.refs.get(r)
    if (!item) throw Error(`StaleObservation: browser ref "${r}" is not in the latest Browser DOM list.`)
    return { obs, item }
  },

  findRefByText(text, { role = '', editableOnly = false } = {}) {
    const obs = this.current()
    if (!obs) return null
    const wanted = normText(text)
    if (!wanted) return null
    const wantRole = normText(role)
    const items = (obs.page?.elements || []).filter((it) => {
      if (wantRole && normText(it.role) !== wantRole) return false
      if (!editableOnly) return true
      // Replaying a recorded browser text field must never resolve to a button
      // or link that merely shares the same label.
      const tag = String(it.tag || '').toLowerCase()
      const type = String(it.type || '').toLowerCase()
      if (it.role === 'textbox' || it.role === 'searchbox') return tag !== 'select'
      return (tag === 'textarea' || (tag === 'input' &&
        !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'file', 'image', 'color', 'hidden'].includes(type))) && it.role !== 'combobox'
    })
    const exact = items.filter((it) => normText(it.name) === wanted)
    const pool = exact.length ? exact : items.filter((it) => normText(it.name).includes(wanted))
    if (!pool.length) return null
    pool.sort((a, b) => {
      const ar = a.role === 'button' || a.role === 'link' ? 0 : 1
      const br = b.role === 'button' || b.role === 'link' ? 0 : 1
      return ar - br
    })
    return pool[0]
  },
}
