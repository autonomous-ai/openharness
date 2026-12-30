import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProgramRecords } from '../../agentClient/program.js'
import { atomicWriteFile } from '../../lib/secureState.js'
import { remainsIn, watchRoster, watchStopped, type Roster } from './roster.js'
import { Slots } from './slots.js'

let dataDir: string
let roster: Roster | null
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'chief-roster-')); roster = null })
afterEach(() => { roster?.close(); rmSync(dataDir, { recursive: true, force: true }) })
const write = (rows: unknown): boolean => atomicWriteFile(join(dataDir, 'registry.json'), JSON.stringify(rows), 'cache')

it('says when an agent comes or begins a conversation, and not at the registry\'s other writes', async () => {
  write([{ agentId: 'a', sessionId: 's1', touchedAt: 1 }])
  const changed = vi.fn()
  roster = watchRoster(dataDir, changed)
  write([{ agentId: 'a', sessionId: 's1', touchedAt: 2 }])
  await new Promise((done) => { setTimeout(done, 1_300) })
  expect(changed).not.toHaveBeenCalled()
  write([{ agentId: 'a', sessionId: 's1' }, { agentId: 'b', sessionId: '' }])
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1), { timeout: 5_000 })
  write([{ agentId: 'a', sessionId: 's1' }, { agentId: 'b', sessionId: 's2' }])
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2), { timeout: 5_000 })
})

it('hears each change of a registry that is written all the time', async () => {
  write([])
  let heard = 0
  roster = watchRoster(dataDir, () => { heard++ })
  // As hooks write it, at every moment of the watch being made again; an agent comes now and then.
  const rows: Array<{ agentId: string; sessionId: string }> = [], ends = Date.now() + 4_500
  for (let i = 0; Date.now() < ends; i++) {
    if (i % 150 === 0) rows.push({ agentId: `a${i}`, sessionId: 's' })
    write([...rows, { agentId: 'busy', sessionId: 's', at: i }])
    await new Promise((done) => { setImmediate(done) })
  }
  const before = heard
  write([...rows, { agentId: 'the last', sessionId: 's' }])
  await vi.waitFor(() => expect(heard).toBeGreaterThan(before), { timeout: 5_000 })
})

it('knows a guest\'s agent and a program\'s', () => {
  write([{ agentId: 'mine', sessionId: 's' }, { agentId: 'theirs', sessionId: 's', guest: 'bob@example.com' }, null])
  new ProgramRecords(dataDir).put({ agentId: 'pump', tokenHash: 'a'.repeat(64), name: 'pump', engine: 'claude', createdAt: 1, startedAt: 1, inputs: [] })
  roster = watchRoster(dataDir, () => {})
  expect(['mine', 'theirs', 'pump'].map((id) => [roster!.isGuest(id), roster!.isProgram(id)])).toEqual([[false, false], [true, false], [false, true]])
})

it('makes do with no registry, or one it cannot read', () => {
  roster = watchRoster(dataDir, () => {})
  expect(roster.isGuest('a')).toBe(false)
  roster.close()
  writeFileSync(join(dataDir, 'registry.json'), '{"not":"a list"')
  roster = watchRoster(dataDir, () => {})
  expect(roster.isGuest('a')).toBe(false)
})

it('knows the cloud agents that go on, by their service\'s own file, and says when that is another', async () => {
  const file = join(dataDir, 'cloud', 'harnesses.json'), changed = vi.fn()
  const put = (...all: Array<[string, string]>): boolean => atomicWriteFile(file, JSON.stringify({ harnesses: [...all.map(([agentId, state]) => ({ harness: { agentId, state } })), null] }), 'cache')
  mkdirSync(join(dataDir, 'cloud'))
  roster = watchRoster(dataDir, changed)
  expect(roster.clouds()).toEqual(new Set())
  put(['cloud_1', 'working'], ['cloud_2', 'stopped'])
  await vi.waitFor(() => expect([changed.mock.calls.length, roster!.clouds()]).toEqual([1, new Set(['cloud_1'])]), { timeout: 5_000 })
  put(['cloud_1', 'needs_input'], ['cloud_2', 'stopped'])
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2), { timeout: 5_000 })
  // One that can't be read says nothing new.
  writeFileSync(file, '{')
  await new Promise((done) => { setTimeout(done, 1_300) })
  expect(roster.clouds()).toEqual(new Set(['cloud_1']))
})

it('says nothing again and again where there never was a cloud agent', async () => {
  write([])
  const changed = vi.fn()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    roster = watchRoster(dataDir, changed)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(changed).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

describe('the agents that remain', () => {
  const stopped = (...path: string[]): string => join(dataDir, 'stopped-agents', ...path)

  it('are those that run and those that stopped, also one whose record is broken, set aside or being started again', () => {
    write([{ agentId: 'runs' }, null])
    mkdirSync(stopped('superseded'), { recursive: true })
    for (const name of ['stopped.json', 'broken.json', 'starting.resume', join('superseded', 'aside.json')]) writeFileSync(stopped(name), '{')
    const remains = remainsIn(dataDir)!
    expect(['runs', 'stopped', 'broken', 'starting', 'aside', 'gone'].map((id) => remains.has(id))).toEqual([true, true, true, true, true, false])
  })

  it('are those too where none was ever set aside', () => {
    write([{ agentId: 'runs' }])
    mkdirSync(stopped())
    expect(remainsIn(dataDir)!.has('runs')).toBe(true)
  })

  /** A registry that the daemon could not load, which it sets aside before it starts an empty one. */
  const setAside = (contents: string): string => {
    const path = join(dataDir, 'registry.json.corrupt-2026-12-31T00-00-00-000Z')
    writeFileSync(path, contents)
    return path
  }
  it('are those too that a registry set aside has: they may run, and nobody deleted them', () => {
    write([{ agentId: 'runs' }])
    mkdirSync(stopped())
    setAside(JSON.stringify([{ agentId: 'before', engine: 'unknown to this build' }]))
    expect(remainsIn(dataDir)).toEqual(new Set(['runs', 'before']))
  })

  it.each([['', 'is no JSON'], ['{"before":1}', 'is no list']])('are not known where a registry set aside (%j) %s, for the 30 days that words are kept', (contents) => {
    write([{ agentId: 'runs' }])
    mkdirSync(stopped())
    const path = setAside(contents)
    expect(remainsIn(dataDir)).toBeNull()
    const old = Date.now() / 1000 - 31 * 86_400
    utimesSync(path, old, old)
    expect(remainsIn(dataDir)).toEqual(new Set(['runs']))
  })

  it('are known without a registry that was set aside before what is asked about', () => {
    write([{ agentId: 'runs' }])
    mkdirSync(stopped())
    setAside('')
    expect(remainsIn(dataDir, Date.now() - 60_000)).toBeNull()
    expect(remainsIn(dataDir, Date.now() + 60_000)).toEqual(new Set(['runs']))
  })

  describe('of one set aside, as another has its conversation now', () => {
    const record = (session: Record<string, unknown>): string => JSON.stringify({ version: 1, session })
    const has = (): boolean => remainsIn(dataDir)!.has('aside')
    beforeEach(() => {
      write([])
      mkdirSync(stopped('superseded'), { recursive: true })
      writeFileSync(stopped('superseded', 'aside.json'), record({ agentId: 'aside', sessionId: 's1' }))
    })

    it.each<[string, () => void]>([
      ['runs', () => write([{ agentId: 'b', sessionId: 's1' }])],
      ['runs, and has gone on to another conversation', () => write([{ agentId: 'b', sessionId: 's2', earlierSessionIds: ['s1'] }])],
      ['had so many conversations that not all are written down', () => write([{ agentId: 'b', sessionId: 's2', earlierSessionIds: Array.from({ length: 32 }, (_, i) => `e${i}`) }])],
      ['stopped', () => writeFileSync(stopped('b.json'), record({ agentId: 'b', sessionId: 's1' }))],
      ['was set aside itself, for one that stopped', () => { writeFileSync(stopped('superseded', 'b.json'), record({ agentId: 'b', sessionId: 's1' })); writeFileSync(stopped('c.json'), record({ agentId: 'c', sessionId: 's1' })) }],
      ['may be one whose record can\'t be read', () => writeFileSync(stopped('b.json'), '{')],
      ['was in a registry that was set aside', () => setAside(JSON.stringify([{ agentId: 'b', sessionId: 's1' }]))],
    ])('it is one while that one %s', (_, is) => {
      is()
      expect(has()).toBe(true)
    })

    it('it is none once that one was deleted, and nor is any other of that conversation', () => {
      writeFileSync(stopped('superseded', 'b.json'), record({ agentId: 'b', sessionId: 's1' }))
      writeFileSync(stopped('c.json'), record({ agentId: 'c', sessionId: 's9' }))
      expect(remainsIn(dataDir)).toEqual(new Set(['c', 'superseded']))
    })

    it('it is one where its own record says no conversation', () => {
      writeFileSync(stopped('superseded', 'aside.json'), record({ agentId: 'aside' }))
      expect(has()).toBe(true)
    })
  })

  it.each<[string, () => void]>([
    ['there is no registry', () => rmSync(join(dataDir, 'registry.json'))],
    ['the registry is broken', () => writeFileSync(join(dataDir, 'registry.json'), '[{"agentId":"ru')],
    ['the registry is no list', () => writeFileSync(join(dataDir, 'registry.json'), '{}')],
    ['the folder of the stopped is not there', () => rmSync(stopped(), { recursive: true })],
    ['the folder of the stopped can\'t be read', () => { rmSync(stopped(), { recursive: true }); writeFileSync(stopped(), '') }],
    ['the folder of those set aside can\'t be read', () => writeFileSync(stopped('superseded'), '')],
  ])('are not known where %s', (_, is) => {
    write([{ agentId: 'runs' }])
    mkdirSync(stopped())
    expect(remainsIn(dataDir)).not.toBeNull()
    is()
    expect(remainsIn(dataDir)).toBeNull()
  })
})

describe('the record of an agent that stopped', () => {
  it('is told of as it leaves its folder, also one that was made only then, and none that is there', async () => {
    const folder = join(dataDir, 'stopped-agents'), gone: string[] = [], put = (name: string): void => writeFileSync(join(folder, name), '{}')
    const stop = watchStopped(dataDir, (agent) => gone.push(agent))
    try {
      mkdirSync(folder)
      for (const name of ['a.json', 'b.json', 'b.resume', 'c.json']) put(name)
      // Seen there before it goes.
      await new Promise((done) => { setTimeout(done, 2_500) })
      expect(gone).toEqual([])
      // One that is being started again has its other file still.
      for (const name of ['a.json', 'b.json']) rmSync(join(folder, name))
      await vi.waitFor(() => expect(gone).toEqual(['a']), { timeout: 5_000 })
      // Two in a row, the second as the first is looked at.
      rmSync(join(folder, 'b.resume'))
      await vi.waitFor(() => expect(gone).toEqual(['a', 'b']), { timeout: 5_000 })
      rmSync(join(folder, 'c.json'))
      await vi.waitFor(() => expect(gone).toEqual(['a', 'b', 'c']), { timeout: 5_000 })
      // Moved away, and later another in its place: nobody deleted those it had.
      put('d.json')
      await new Promise((done) => { setTimeout(done, 2_500) })
      renameSync(folder, `${folder}-moved`)
      await new Promise((done) => { setTimeout(done, 1_500) })
      mkdirSync(folder)
      put('e.json')
      await new Promise((done) => { setTimeout(done, 2_500) })
      // The same at once.
      renameSync(folder, `${folder}-moved-too`)
      mkdirSync(folder)
      put('f.json')
      await new Promise((done) => { setTimeout(done, 2_500) })
      expect(gone).toEqual(['a', 'b', 'c'])
      rmSync(join(folder, 'f.json'))
      await vi.waitFor(() => expect(gone).toEqual(['a', 'b', 'c', 'f']), { timeout: 5_000 })
    } finally { stop() }
  }, 40_000)
})

it('runs so many at once, and of those that wait the highest first', async () => {
  const slots = new Slots(2), order: number[] = [], ends: Array<() => void> = []
  const run = (rank: number): Promise<void> => slots.run(rank, () => { order.push(rank); return new Promise((done) => { ends.push(done) }) })
  const all = [1, 2, 3, 9, 5].map(run)
  await vi.waitFor(() => expect(order).toEqual([1, 2]))
  for (let i = 0; i < 5; i++) { await vi.waitFor(() => expect(ends.length).toBeGreaterThan(i)); ends[i]() }
  await Promise.all(all)
  expect(order).toEqual([1, 2, 9, 5, 3])
  await expect(slots.run(1, async () => { throw new TypeError('no') })).rejects.toThrow('no')
  await expect(slots.run(1, async () => 'after')).resolves.toBe('after')
})

it('says which agents a guest may control, by Share\'s own invitations file, read as it is asked', () => {
  write([])
  roster = watchRoster(dataDir, () => {})
  const shares = join(dataDir, 'harness-shares.json')
  const grant = (agentId: string, more: Record<string, unknown>) => ({ agentId, permission: 'write', tab: null, revoked: false, ...more })
  expect(roster.controlled('a')).toBe(false)
  writeFileSync(shares, JSON.stringify([grant('a', {}), grant('b', { revoked: true }), grant('c', { permission: 'read' }), grant('d', { tab: 't1' }), grant('e', { permission: undefined })]))
  expect(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => roster!.controlled(id))).toEqual([true, true, false, false, false, false])
  writeFileSync(shares, '{not json')
  expect(roster.controlled('a')).toBe(null)
})
