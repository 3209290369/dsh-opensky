// Multilingual quick phrases (scroll up/down, open calculator/browser).
// Ported from Opensky app/languages.js quickCommand.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

// ---- multilingual quick phrases (scroll up/down, open calculator/browser) ----
// Ported from Opensky app/languages.js quickCommand.
let phraseBook
try {
  phraseBook = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../phrases.json', import.meta.url)), 'utf8'))
} catch {
  phraseBook = {}
}
function normalizePhrase(text) {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/[\u064B-\u0652\u0640]/gu, '')
    .replace(/\s+/gu, ' ')
    .trimEnd()
    .replace(/[。.!！?？؟۔।።]+$/u, '')
    .trim()
}
const phraseMap = new Map()
for (const row of Object.values(phraseBook)) {
  for (const command of ['up', 'down', 'calculator', 'browser']) {
    if (!row?.[command]) continue
    for (const text of [row[command]].flat()) {
      const key = normalizePhrase(text)
      if (key && !phraseMap.has(key)) phraseMap.set(key, command)
    }
  }
}
export function quickCommand(text) {
  const hit = phraseMap.get(normalizePhrase(text))
  if (!hit) return undefined
  if (hit === 'up' || hit === 'down') return { action: 'scroll', dy: hit === 'up' ? -600 : 600 }
  return { action: 'open', text: hit }
}
