/**
 * What the mirror masks on its hot paths: a text delta whose reply line no device shows masks nothing, and a tool's input
 * is masked no further than the part its step can show.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { CommanderMirror } from './commander.js'
import type { LiveEvent } from './normalize.js'

// The length of every text masked, the masker passing through.
const masked = vi.hoisted(() => [] as number[])
vi.mock('./secretMask.js', async (original) => {
  const actual = await original<typeof import('./secretMask.js')>()
  return { ...actual, maskSecrets: (text: string) => { masked.push(text.length); return actual.maskSecrets(text) } }
})

let dir = ''
beforeEach(() => { masked.length = 0; dir = mkdtempSync(join(tmpdir(), 'adapter-commander-mask-cost-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

const mirror = (hasDevice: boolean, active: boolean) =>
  new CommanderMirror({ send: () => {}, sendWeb: () => {}, hasDevice: () => hasDevice, active: () => active, summarize: async () => null, dataDir: dir })

it('a reply streamed with no device, or to one rendering another machine, masks none of its deltas', () => {
  for (const [hasDevice, active] of [[false, false], [true, false]]) {
    const m = mirror(hasDevice, active)
    m.ingest([{ type: 'turn_started', payload: { userMessage: 'go' } }] as LiveEvent[], 's')
    for (let i = 0; i < 200; i++) m.ingest([{ type: 'text_delta', payload: { content: `word${i} ` } }] as LiveEvent[], 's')
    expect(masked).toEqual([])
  }
})

it('a tool\'s input of 100 KB is masked no further than its first KB', () => {
  const m = mirror(true, true)
  m.ingest([{ type: 'turn_started', payload: { userMessage: 'go' } },
    { type: 'tool_start', payload: { id: 't1', tool: 'Write', input: { file_path: 'notes.txt', content: 'word '.repeat(20_000) } } }] as LiveEvent[], 's')
  expect(masked.length).toBeGreaterThan(0)
  expect(Math.max(...masked)).toBeLessThanOrEqual(1024)
})
