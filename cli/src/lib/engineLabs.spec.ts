import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ENGINE_LABS, engineLab } from './engineLabs.js'
import { engineLabel } from './agentNames.js'
import { PROCESS_ENGINES } from '../engines/types.js'

/** The Desktop's `_engines` map as `{id: {label, creator}}`: the app's own words, which the CLI must repeat exactly. */
function desktopEngines(): Record<string, { label?: string; creator?: string }> {
  const dart = readFileSync(new URL('../../../desktop/lib/widgets/engine_identity.dart', import.meta.url), 'utf8')
  const start = dart.indexOf('const _engines = <String, EngineIdentity>{')
  const map = dart.slice(start, dart.indexOf('\n};', start))
  const field = (entry: string, name: string): string | undefined =>
    entry.match(new RegExp(`\\b${name}:\\s*(?:'([^']*)'|"([^"]*)")`))?.slice(1).find((v) => v !== undefined)
  const engines: Record<string, { label?: string; creator?: string }> = {}
  for (const [, id, entry] of map.matchAll(/\n {2}'([^']+)': EngineIdentity\(([\s\S]*?)\n {2}\),/g)) {
    engines[id!] = { label: field(entry!, 'label'), creator: field(entry!, 'creator') }
  }
  return engines
}

describe('engine labs', () => {
  it('gives each engine\'s lab as the app does, and none for the terminal or any other word', () => {
    expect(engineLab('claude')).toBe('Anthropic')
    expect(engineLab('grok')).toBe('xAI')
    expect(engineLab('hermes')).toBe('Nous Research')
    for (const word of ['terminal', 'newcomer', 'constructor', '__proto__', 'toString']) expect(engineLab(word)).toBeUndefined()
  })

  it('names every engine as the Desktop does (engine_identity.dart)', () => {
    const desktop = desktopEngines()
    const cli = PROCESS_ENGINES as readonly string[]
    const mismatches: string[] = []
    for (const id of new Set([...Object.keys(desktop), ...cli])) {
      const app = desktop[id]
      if (!cli.includes(id)) { mismatches.push(`${id}: not in the CLI`); continue }
      if (!app) { mismatches.push(`${id}: not on the Desktop`); continue }
      if (engineLabel(id) !== app.label) mismatches.push(`${id}: label ${engineLabel(id)} ≠ ${app.label}`)
      const lab = ENGINE_LABS[id as keyof typeof ENGINE_LABS]
      if (lab !== app.creator) mismatches.push(`${id}: lab ${lab} ≠ ${app.creator}`)
    }
    expect(mismatches).toEqual([])
    // A parser that finds nothing must not pass.
    expect(Object.keys(desktop)).toHaveLength(PROCESS_ENGINES.length)
  })
})
