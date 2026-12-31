// Workflow recording item matching: sensitive filters, selector building and clicked-control resolution.
import { isSensitiveControl } from '../policy.js'
import { norm } from './workflow-compile.js'

export const CLICK_ACTIONS = new Set(['click', 'double_click', 'right_click'])
const IGNORE_CONTROL_NAMES = new Set([
  '最小化', '最大化', '恢复', '关闭', '还原', 'minimize', 'maximize', 'restore', 'close',
  '系统菜单', 'system menu', '标题栏', 'title bar',
])

function meaningfulName(name) {
  const s = String(name ?? '').replace(/\s+/g, ' ').trim()
  if (s.length < 2 || s.length > 48) return false
  if (IGNORE_CONTROL_NAMES.has(norm(s))) return false
  return true
}

const sensitiveItem = (it) => !!it && (it.sensitive === true || it.isPassword === true || isSensitiveControl(it))
function obsItems(obs) {
  return Array.isArray(obs?.items) ? obs.items.filter((it) => it && !sensitiveItem(it)) : []
}

function findRecordItem(step, item, beforeObs, afterObs) {
  if (item && item.name && !sensitiveItem(item)) return item
  const btext = step.browserText !== undefined ? step.browserText : step.browser_text
  if (step.browserRef || step.browser_ref || btext) {
    const isRef = !!(step.browserRef || step.browser_ref)
    const name = step.browserName || item?.name || (isRef ? '' : btext) || ''
    if (name) return { name: String(name), role: step.browserRole || item?.role || 'textbox', source: 'cdp' }
  }
  const pools = [obsItems(beforeObs), obsItems(afterObs)]
  const token = step.token
  if (token) {
    for (const pool of pools) {
      const hit = pool.find((it) => it.token === token)
      if (hit) return hit
    }
  }
  if (step.id != null) {
    for (const pool of pools) {
      const hit = pool.find((it) => Number(it.id) === Number(step.id))
      if (hit && hit.name) return hit
    }
  }
  if (CLICK_ACTIONS.has(step.action) && typeof step.text === 'string' && step.text.trim()) {
    const wanted = norm(step.text)
    // Prefer an exact match across both snapshots before any partial match, so
    // a stale shorter control in beforeObs (e.g. "发送") cannot shadow the real
    // clicked control in afterObs (e.g. "发送消息").
    for (const pool of pools) {
      const exact = pool.find((it) => norm(it.name) === wanted)
      if (exact) return exact
    }
    if (wanted.length >= 2) {
      for (const pool of pools) {
        const forward = pool.find((it) => {
          const n = norm(it.name)
          return n && n.includes(wanted)
        })
        if (forward) return forward
      }
      if (wanted.length >= 3) {
        for (const pool of pools) {
          const shorter = pool.find((it) => {
            const n = norm(it.name)
            return n && n.length >= 3 && wanted.includes(n)
          })
          if (shorter) return shorter
        }
      }
    }
  }
  return null
}

function selectorFromItem(item, step) {
  if (!item || sensitiveItem(item)) return null
  const name = String(item.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 96)
  if (!name) return null
  const sel = { name }
  const role = String(item.role ?? '').trim().toLowerCase()
  if (role) sel.role = role.slice(0, 24)
  const aid = String(item.automationId ?? item.automation_id ?? '').trim()
  if (aid) sel.automationId = aid.slice(0, 96)
  const src = String(item.source || '').trim()
  if (src && src !== 'uia') sel.source = src.slice(0, 16)
  const btext = step.browserText !== undefined ? step.browserText : step.browser_text
  if (step.browserRef || step.browser_ref || btext) {
    sel.source = 'cdp'
    const fallbackName = (step.browserRef || step.browser_ref) ? '' : btext
    const chosen = step.browserName || item.name || fallbackName
    if (chosen) sel.name = String(chosen).replace(/\s+/g, ' ').trim().slice(0, 96)
    if (step.browserRole) sel.role = String(step.browserRole).trim().toLowerCase().slice(0, 24)
  }
  return sel
}
export { meaningfulName, sensitiveItem, obsItems, findRecordItem, selectorFromItem }
