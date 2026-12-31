import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Kept } from '../../listen/kept.js'
import { clock, readKept } from './kept.js'

// What Think is tested and replayed on must read as what it runs on: with `after` it gave the newest messages, where
// Listen gives the first past that number, and so no test saw that an answer behind 100 calls was never read (2026-12-29).
it('reads what is kept as Listen does', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'chief-kept-'))
  try {
    const real = new Kept(folder)
    real.append('mac', 'site', Array.from({ length: 300 }, (_, i) => ({ at: new Date(Date.UTC(2026, 11, 29, 8, 0, i)).toISOString(), from: i % 9 ? 'other' as const : i % 2 ? 'agent' as const : 'tool' as 'agent', text: `Step ${i + 1}` })))
    const { reader } = clock(readKept(folder), Infinity)
    for (const options of [undefined, { limit: 80 }, { after: 0, limit: 80 }, { after: 100 }, { after: 290, limit: 80 }, { before: 200, limit: 3 }, { after: 100, before: 120, limit: 5 }, { after: 300 }]) {
      expect([options, await reader.read('site', options)]).toEqual([options, real.read('mac', 'site', options)])
    }
  } finally { rmSync(folder, { recursive: true, force: true }) }
})
