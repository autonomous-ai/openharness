import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { env } from '../../../config/env.js'
import { hermesDbPath } from '../../../engines/hermes/contract.js'
import { harnessAgents } from './harness.js'

let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'listen-harness-')) })
afterEach(() => { rmSync(folder, { recursive: true, force: true }) })

/** As the daemon writes it: another file in its place. */
function write(rows: unknown): void {
  writeFileSync(join(folder, 'registry.tmp'), typeof rows === 'string' ? rows : JSON.stringify(rows))
  renameSync(join(folder, 'registry.tmp'), join(folder, 'registry.json'))
}
const row = (agentId: string, more: object = {}): object => ({ agentId, engine: 'claude', sessionId: `talk-${agentId}`, transcriptPath: `/w/${agentId}.jsonl`, ...more })

it('has each agent with its conversation, and no guest\'s', async () => {
  const source = harnessAgents(folder)
  expect(await source.list()).toEqual([])
  write([row('a'), row('b', { guest: 'someone@example.com' }), row('c', { transcriptPath: null }), row('d', { sessionId: '' }), null, row('e', { engine: 'codex' })])
  expect(await source.list()).toEqual([
    { agent: 'a', engine: 'claude', session: 'talk-a', path: '/w/a.jsonl' }, { agent: 'e', engine: 'codex', session: 'talk-e', path: '/w/e.jsonl' }])
})

it('has the store of an agent that keeps no file', async () => {
  const home = join(folder, 'profile'), state = join(folder, 'claw')
  const of = (agentId: string, engine: string, more: object = {}): object => row(agentId, { engine, transcriptPath: null, ...more })
  write([of('o', 'opencode'), of('k', 'kilo'), of('d', 'devin'), of('h', 'hermes'), of('p', 'hermes', { hermesHome: home }), of('w', 'openclaw', { sessionId: 'agent:main:shed', openclawStateDir: state })])
  const stores = Object.fromEntries((await harnessAgents(folder).list()).map(({ agent, store }) => [agent, store]))
  expect(stores).toMatchObject({
    o: join(env.OPENCODE_DATA_DIR, 'opencode.db'), k: join(env.KILO_DATA_DIR, 'kilo.db'), d: join(env.DEVIN_HOME, 'sessions.db'),
    h: hermesDbPath(env.HERMES_HOME), p: hermesDbPath(home),
  })
  expect(stores.w).toContain(state)
})

it('tells when an agent came, began another conversation or has its file, and of nothing else', async () => {
  write([row('a', { transcriptPath: null })])
  const source = harnessAgents(folder), changed = vi.fn(), unfollow = source.follow(changed)
  try {
    let times = 0
    for (const rows of [[row('a')], [row('a', { sessionId: 'talk-2' })], [row('a', { sessionId: 'talk-2' }), row('b')]]) {
      write(rows)
      times++
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(times), { timeout: 15_000 })
      expect(await source.list()).toHaveLength(rows.length)
    }
    // A hook's write, then one that matters: only that is told.
    write([row('a', { sessionId: 'talk-2', touchedAt: 5 }), row('b')])
    write([row('b')])
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(times + 1), { timeout: 15_000 })
  } finally { unfollow() }
})

it('keeps the agents it had while the file is not whole', async () => {
  const source = harnessAgents(folder)
  write([row('a')])
  await source.list()
  write('[{"agentId":')
  expect(await source.list()).toHaveLength(1)
})

it('has the cloud agents, whose service writes their words here, and tells when there is another', async () => {
  const clouds = (...ids: string[]): void => {
    mkdirSync(join(folder, 'cloud'), { recursive: true })
    writeFileSync(join(folder, 'cloud', 'harnesses.tmp'), JSON.stringify({ harnesses: [null, ...ids.map((agentId) => ({ harness: { agentId, state: 'working' } }))] }))
    renameSync(join(folder, 'cloud', 'harnesses.tmp'), join(folder, 'cloud', 'harnesses.json'))
  }
  write([row('a')])
  clouds('cloud_a')
  const source = harnessAgents(folder), changed = vi.fn(), unfollow = source.follow(changed)
  try {
    expect((await source.list())[1]).toEqual({ agent: 'cloud_a', engine: 'cloud', session: 'cloud_a', path: join(folder, 'cloud', 'cloud_a.jsonl') })
    // What it does is no news of who there is.
    clouds('cloud_a')
    clouds('cloud_a', 'cloud_b')
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1), { timeout: 15_000 })
    expect((await source.list()).map(({ agent }) => agent)).toEqual(['a', 'cloud_a', 'cloud_b'])
  } finally { unfollow() }
})
