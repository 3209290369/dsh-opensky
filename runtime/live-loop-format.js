// Formatting helpers for live-loop: initial prompt text, tool-result parts and round result summaries.
import { formatStepResults } from './live-contract.js'
import { MAX_AUTO_OMIT_STREAK } from './live-shot-policy.js'

export function buildInitialUserText({ text, monitorLine, shortcutCard, obsId, controls, browser, som }) {
  return [
    `Goal: ${text}`, monitorLine, shortcutCard && `App shortcuts: ${shortcutCard}`,
    obsId && `Observation ID: ${obsId}.`,
    controls && `${som ? 'Numbered controls drawn in blue' : 'Named controls'}: ${controls}`,
    browser && `Browser DOM lane: ${browser}`,
  ].filter(Boolean).join('\n\n')
}

export function buildToolResultParts({ out, block, formatMonitorLine }) {
  const parts = [formatStepResults(out.res)]
  const attached = !!out.ref && out.attachImage !== false
  if (out.zoomRef) {
    parts.push(out.readOnly
      ? `Zoomed image attached (enlarged to ${out.zoomMeta?.width || '?'}x${out.zoomMeta?.height || '?'} px; coordinates stay on the current screenshot's 0–1000 grid). No new full screenshot was taken because this call was read-only.`
      : `Zoomed image attached (enlarged to ${out.zoomMeta?.width || '?'}x${out.zoomMeta?.height || '?'} px; coordinates stay on the current screenshot's 0–1000 grid).`)
  }
  const summary = out.readOnly && block.steps.every(s => ['get_state', 'list_windows'].includes(s.action))
    ? 'Inspected a previous window state. Use only current controls.' : parts[0]
  if (out.readOnly) {
    const state = out.ref
      ? 'Read-only; current screenshot attached without a new capture.'
      : 'Read-only; keep the current screenshot.'
    parts.push(`${out.keptObsId ? `Observation ID unchanged: ${out.keptObsId}.` : 'Observation ID unchanged.'} ${state}`)
  } else {
    if (out.snapError) {
      parts.push(`A fresh screenshot could not be taken: ${out.snapError?.message || out.snapError}`)
    } else if (attached) {
      parts.push('A fresh screenshot of the screen after those actions is attached.')
    } else if (out.ref) {
      parts.push(out.imageOmittedReason === 'unchanged'
        ? `Screen unchanged from the previous screenshot; automatic keyframe omitted the duplicate image (${out.omittedStreak || 1}/${MAX_AUTO_OMIT_STREAK} consecutive unchanged frames skipped) to save tokens. Observation ID and UIA controls are current; use a read-only call with {"screenshot":"always","steps":[{"action":"get_state","effect":"none"}]} or zoom when you need to see the screen again.`
        : 'Full screenshot omitted for this call (screenshot:"none"). Use the current Observation ID and controls; request an image with {"screenshot":"always","steps":[{"action":"get_state","effect":"none"}]} or zoom when you need to see the screen.')
    }
    if (out.obsId) {
      parts.push(`Observation ID: ${out.obsId}.`)
    }
    if (out.monitor) {
      parts.push(formatMonitorLine(out.monitor, out.capture))
    }
    if (out.controls) {
      parts.push(`Named controls in the foreground window (click by {"action":"click","id":N,"effect":"none"}): ${out.controls}`)
    }
    if (out.browser) {
      parts.push(`Browser DOM lane: ${out.browser}`)
    }
    if (out.appCard) {
      // Keep the card on every fresh frame: requestReply collapses older
      // tool messages to their action summary once their frame goes
      // stale, so a card emitted only on app change disappears from the
      // model's context after one round.
      parts.push(`App shortcuts: ${out.appCard}`)
    }
  }
  return { parts, summary }
}

export function summarizeRoundResults(results) {
  return results.map(({ error, skipped, out }) => {
    const res = out?.res || {}
    const interrupted = res.interrupted === true ? 'interrupted' : res.interrupted
    return {
      status: error ? 'invalid' : skipped ? 'skipped' : out?.snapError ? 'capture-failed'
        : interrupted || (res.stale ? 'stale' : res.reflection?.pause ? 'paused' : 'returned'),
      reflection: res.reflection,
      readOnly: out?.readOnly,
    }
  })
}