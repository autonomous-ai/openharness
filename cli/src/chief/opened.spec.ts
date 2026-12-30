import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openOpened, readOpened } from './opened.js'
import type { ChiefAgent, ChiefChange, Presence } from './types.js'

let folder: string, agents: Map<string, ChiefAgent>, follow: ((change: ChiefChange) => void) | undefined, goes: (presence: Presence) => void
const reader = { agent: (id: string) => agents.get(id), follow: (changed: (change: ChiefChange) => void) => { follow = changed; return () => { follow = undefined } }, presence: () => ({ there: true, since: '', lastWord: '' }), followPresence: (changed: (presence: Presence) => void) => { goes = changed; return () => {} } }
const agent = (id: string, more: Partial<ChiefAgent> = {}): void => { agents.set(id, { id, person: 3, ...agents.get(id), ...more } as ChiefAgent); follow?.({ agent: agents.get(id)!, messages: [], ended: false }) }
const kept = async () => (await readOpened(folder)).filter((one) => one.agent)
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-30T10:00:00.000Z') })
  folder = mkdtempSync(join(tmpdir(), 'chief-opened-')); agents = new Map(); agent('site'); agent('docs')
})
afterEach(() => { vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }) })
const start = () => openOpened({ folder, reader, log: () => {} })
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

it('an agent that was opened, with nothing typed and nothing pressed, was a look', async () => {
  const opened = start()
  opened.line({ opened: 'site' }); await pass(20_000)
  opened.line({ opened: 'docs' }); await pass(60_000)
  expect(await kept()).toEqual([{ at: '2026-12-30T10:00:00.000Z', agent: 'site', ms: 20_000, did: 'looked' }])
  opened.close()
  expect(await kept()).toHaveLength(2)
})
it('one where they typed was work, also where that is read a moment later', async () => {
  const opened = start()
  opened.line({ opened: 'site' }); await pass(20_000)
  opened.line({ opened: 'docs' }); await pass(5_000)
  agent('site', { person: 4 }); await pass(60_000)
  expect(await kept()).toMatchObject([{ agent: 'site', did: 'typed' }])
  opened.close()
})
it.each([['stood there as they came', true], ['came while they were there', false]])('so was a question or leave to run a command that %s and is answered', async (_, isBefore) => {
  const question = { id: 'q1', text: 'Run it?', options: ['Yes'], isLeave: true as const }
  if (isBefore) agent('site', { question })
  const opened = start()
  opened.line({ opened: 'site' }); await pass(5_000)
  if (!isBefore) agent('site', { question })
  await pass(5_000)
  agent('site', { question: undefined })
  opened.line({ opened: 'docs' }); await pass(60_000)
  expect(await kept()).toMatchObject([{ agent: 'site', did: 'answered' }])
  opened.close()
})
it('one that still asks was only looked at, and nobody can tell of an agent that is not known', async () => {
  agent('site', { question: { id: 'q1', text: 'Run it?', options: ['Yes'] } })
  const opened = start()
  opened.line({ opened: 'site' }); await pass(5_000)
  opened.line({ opened: 'gone' }); await pass(5_000)
  opened.line({ locked: true }); await pass(60_000)
  expect(await kept()).toMatchObject([{ agent: 'site', did: 'looked' }, { agent: 'gone', ms: 5_000, did: 'unknown' }])
  opened.line({ locked: false }); await pass(60_000)
  opened.close()
  expect(await kept()).toHaveLength(2)
})
it('says that it was there, so a day with none is told from a day that nobody watched', async () => {
  expect(await readOpened(folder)).toEqual([])
  const opened = start()
  await pass(20 * 60_000)
  goes({ there: false, since: '2026-12-30T10:10:00.000Z', lastWord: '' })
  await pass(86_400_000)
  opened.line({ seen: true })
  opened.close()
  expect(await readOpened(folder)).toEqual([{ at: '2026-12-30T10:00:00.000Z', there: true }, { at: '2026-12-30T10:10:00.000Z', there: false }, { at: '2026-12-31T10:20:00.000Z', there: true }, { at: '2026-12-31T10:20:00.000Z', there: false }])
})
