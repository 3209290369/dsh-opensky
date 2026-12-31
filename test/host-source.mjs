// Reads the split Windows host sources in their original load order so static
// regression checks can inspect both the C# core and the PowerShell modules.
import { readFileSync } from 'node:fs'

const root = new URL('../scripts/', import.meta.url)
const modules = ['shortcuts', 'capture', 'windows', 'rpc']

export function hostSource() {
  const parts = [readFileSync(new URL('win-host.ps1', root), 'utf8')]
  for (const name of modules) parts.push(readFileSync(new URL(`host/${name}.ps1`, root), 'utf8'))
  return parts.join('\n')
}