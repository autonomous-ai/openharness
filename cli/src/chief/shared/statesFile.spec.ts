// How this computer's agents stand, from Listen to the devices' process (statesFile.ts), by the file between them.
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { States, StatesNews } from '../listen/own/states.js'
import { keepStates, openStatesFile, type StatesFile } from './statesFile.js'
import type { AccountThere } from '../listen/accounts.js'
import type { AgentRow } from './words.js'

/** Where a case sets it, every watch hears nothing but by [tells]: macOS may tell of a change in a folder many seconds late, or never. */
let tells: ((name: string) => void) | undefined
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, watch: (...given: [string, { persistent: boolean }, (event: string, name: string | null) => void]) => {
    if (!tells) return fs.watch(...given)
    tells = (name) => given[2]('rename', name)
    return Object.assign(new EventEmitter(), { close: () => {} })
  } }
})

const row = (id: string, state: AgentRow['state'] = 'working'): AgentRow => ({ id, name: 'shed', engine: 'Claude Code', folder: 'garden', state, at: '2026-12-30T09:00:00.000Z' })
let folder: string, logged: string[], rows: AgentRow[], tell: (news: StatesNews) => void, met: () => void, open: Array<{ close(): void }>
let accounts: AccountThere[], changes: number, purged: string[], canTake: boolean

beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'listen-states-file-')); logged = []; rows = []; accounts = []; open = []; changes = 0; purged = []; canTake = true; tells = undefined })
afterEach(() => {
  for (const one of open) one.close()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  expect(logged.filter((line) => /shed|garden|agent-|listen-states|[\\/]/.test(line))).toEqual([])
})

/** [end]: without a word, as when its process is gone. */
function listen(): { close(): void; end(): void } {
  const followers = new Set<(news: StatesNews) => void>(), wait = new Promise<void>((done) => { met = done })
  const states: Pick<States, 'rows' | 'accounts' | 'follow' | 'met'> = { rows: () => rows, accounts: () => accounts, follow: (told) => { followers.add(told); return () => { followers.delete(told) } }, met: () => wait }
  tell = (news) => { for (const told of followers) told(news) }
  const kept = keepStates(states, { folder, log: (line) => { logged.push(line) } })
  open.push(kept)
  return { ...kept, end: () => { followers.clear(); open.splice(open.indexOf(kept), 1) } }
}
function devices(gone?: number): StatesFile {
  const file = openStatesFile({ folder, changed: () => { changes++ }, purged: async (agent) => { if (!canTake) throw new Error('CHANGED'); purged.push(agent) }, ...(gone === undefined ? {} : { gone }) })
  open.push(file)
  return file
}
const path = (): string => join(folder, 'states.json')
const saved = (): { rows: AgentRow[]; purged: string[] } => JSON.parse(readFileSync(path(), 'utf8'))
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 10 })
const stand = (one: AgentRow): void => { rows = [...rows.filter(({ id }) => id !== one.id), one]; tell({ row: one }) }
const pass = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms) })

it('is told as it changes, a burst at once', async () => {
  listen()
  const file = devices()
  met()
  await until(() => expect(saved().rows).toEqual([]))
  const { ino } = statSync(path())
  for (const id of ['agent-a', 'agent-b']) stand(row(id))
  expect(statSync(path()).ino).toBe(ino)
  await until(() => expect(file.rows()).toEqual(rows))
  stand(row('agent-a', 'idle'))
  await until(() => expect(file.rows().at(-1)?.state).toBe('idle'))
  expect(changes).toBeLessThanOrEqual(2)
  // Nothing is written of what is as it was.
  const { mtimeMs, ino: last } = statSync(path())
  tell({ row: rows[0] })
  await pass(200)
  expect([statSync(path()).mtimeMs, statSync(path()).ino]).toEqual([mtimeMs, last])
})

it('stays as it was after a restart until all there are have been looked at', async () => {
  const first = listen()
  met()
  await until(() => expect(saved().rows).toEqual([]))
  for (const id of ['agent-a', 'agent-b']) stand(row(id))
  await until(() => expect(saved().rows).toHaveLength(2))
  first.end()
  rows = []
  listen()
  const file = devices()
  expect(file.rows()).toHaveLength(2)
  stand(row('agent-a', 'asking'))
  await pass(150)
  expect(saved().rows.map(({ state }) => state)).toEqual(['working', 'working'])
  met()
  await until(() => expect(file.rows()).toEqual([row('agent-a', 'asking')]))
})

it('is none a minute after the file is broken or gone, and those there are once it is whole', async () => {
  listen()
  met()
  stand(row('agent-a'))
  await until(() => expect(saved().rows).toHaveLength(1))
  const file = devices(300), whole = saved()
  // Another in its place, as every write of it is.
  const put = (text: string): void => { writeFileSync(`${path()}.tmp`, text); renameSync(`${path()}.tmp`, path()) }
  // Whole again in time.
  put('{')
  await pass(100)
  put(JSON.stringify(whole))
  await pass(500)
  expect([file.rows().length, changes]).toEqual([1, 1])
  put('{"rows": [')
  await pass(150)
  expect(file.rows()).toHaveLength(1)
  await until(() => expect(file.rows()).toEqual([]))
  expect(changes).toBe(2)
  stand(row('agent-a', 'idle'))
  await until(() => expect(file.rows()).toEqual([row('agent-a', 'idle')]))
}, 30_000)

it('stands for a minute after Listen ended or the computer started, and then none does', async () => {
  const first = listen()
  met()
  stand(row('agent-a'))
  await until(() => expect(saved().rows).toHaveLength(1))
  tell({ purged: 'agent-b' })
  const file = devices(400)
  // Begun again within it: nobody was told that an agent is gone.
  first.close()
  expect(saved()).toEqual({ rows: [row('agent-a')], purged: ['agent-b'], accounts: [], isOver: true })
  await pass(200)
  const second = listen()
  met()
  await until(() => expect(saved()).not.toHaveProperty('isOver'))
  await pass(500)
  expect([file.rows(), changes]).toEqual([[row('agent-a')], 1])
  // The devices' half that starts meanwhile has them too, and for as long.
  second.close()
  const later = devices(400)
  expect(later.rows()).toEqual([row('agent-a')])
  await until(() => expect([file.rows(), later.rows()]).toEqual([[], []]))
  // One that ends before it has looked at them says so too.
  listen().close()
  expect(saved()).toMatchObject({ rows: [row('agent-a')], isOver: true })
  await pass(200)
  expect([file.rows(), later.rows()]).toEqual([[], []])
  listen()
  met()
  await until(() => expect([file.rows(), later.rows()]).toEqual([rows, rows]))
  // Of before this computer started.
  utimesSync(path(), 1, 1)
  const last = devices(400)
  expect(last.rows()).toEqual(rows)
  await until(() => expect(last.rows()).toEqual([]))
  // Who was deleted is so all the same.
  expect(purged).toEqual(['agent-b', 'agent-b', 'agent-b'])
}, 30_000)

it('is heard as soon as there is one, and nothing runs until then but a look now and then', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  tells = () => {}
  try {
    const file = devices()
    await vi.advanceTimersByTimeAsync(70_000)
    expect(vi.getTimerCount()).toBe(1)
    // Another file there is none of its own.
    writeFileSync(join(folder, 'other.json'), '')
    tells('other.json')
    expect(vi.getTimerCount()).toBe(1)
    writeFileSync(`${path()}.tmp`, JSON.stringify({ rows: [row('agent-a')], purged: ['agent-b'] }))
    renameSync(`${path()}.tmp`, path())
    tells('states.json')
    expect(vi.getTimerCount()).toBe(2)
    canTake = false
    await vi.advanceTimersByTimeAsync(100)
    expect(file.rows()).toEqual([row('agent-a')])
    // One that is not taken is told of again, but not once this is over.
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    file.close()
    const last = devices()
    last.close()
    await sleep(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it('is heard also where it comes as its folder is only begun to be watched', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    devices(0).close()
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
    const file = devices()
    writeFileSync(path(), JSON.stringify({ rows: [row('agent-a')], purged: [] }))
    await vi.advanceTimersByTimeAsync(1_100)
    expect(file.rows()).toEqual([row('agent-a')])
  } finally { vi.useRealTimers() }
})

it('is written at once, and then four times a second at most', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    listen()
    met()
    await vi.advanceTimersByTimeAsync(1_000)
    const seen = new Set<bigint>(), wait = vi.spyOn(globalThis, 'setTimeout')
    stand(row('agent-a'))
    // Node warns of a time below 0.
    expect(wait.mock.calls.map(([, ms]) => ms)).toEqual([0])
    wait.mockRestore()
    await vi.advanceTimersByTimeAsync(1)
    expect(saved().rows).toHaveLength(1)
    for (let i = 0; i < 100; i++) { stand(row('agent-a', i % 2 ? 'idle' : 'asking')); await vi.advanceTimersByTimeAsync(10); seen.add(statSync(path(), { bigint: true }).mtimeNs) }
    expect(seen.size).toBeGreaterThan(2)
    expect(seen.size).toBeLessThanOrEqual(5)
  } finally { vi.useRealTimers() }
})

it('has how much of the accounts here is used, told as it is another', async () => {
  const file = (listen(), devices())
  met()
  await until(() => expect(saved().rows).toEqual([]))
  expect(file.accounts()).toEqual([])
  accounts = [{ name: 'Work', engine: 'Claude Code', limits: [{ window: 'week', used: 40, at: '2026-12-30T09:00:00.000Z' }] }]
  tell({ accounts: true })
  await until(() => expect(file.accounts()).toEqual(accounts))
  expect(changes).toBe(1)
})

it('has nothing in it that is no row', () => {
  writeFileSync(path(), JSON.stringify({ rows: [null, 7, { name: 'shed' }, row('agent-a')], purged: [null, 'agent-b'] }))
  expect(devices().rows()).toEqual([row('agent-a')])
  expect(purged).toEqual(['agent-b'])
  writeFileSync(path(), JSON.stringify({ rows: 7 }))
  expect(devices().rows()).toEqual([])
})

it('tells of an agent that was deleted at once, until it is taken, and at each start', async () => {
  const first = listen()
  met()
  stand(row('agent-a'))
  await until(() => expect(saved().rows).toHaveLength(1))
  canTake = false
  devices()
  rows = []
  tell({ purged: 'agent-a' })
  expect(saved()).toEqual({ rows: [], purged: ['agent-a'], accounts: [] })
  await until(() => expect(changes).toBe(2))
  canTake = true
  // With nothing written meanwhile.
  await until(() => expect(purged).toEqual(['agent-a']))
  stand(row('agent-b'))
  await until(() => expect(saved().rows).toHaveLength(1))
  stand(row('agent-b', 'idle'))
  await until(() => expect(saved().rows[0]?.state).toBe('idle'))
  await pass(150)
  expect(purged).toEqual(['agent-a'])
  first.close()
  listen()
  met()
  rows = []
  await until(() => expect(saved()).toEqual({ rows: [], purged: ['agent-a'], accounts: [] }))
  for (let i = 0; i < 250; i++) tell({ purged: `agent-${i}` })
  expect(saved().purged).toHaveLength(200)
  expect(saved().purged.at(-1)).toBe('agent-249')
  const last = devices()
  await until(() => expect(purged.at(-1)).toBe('agent-249'))
  await pass(150)
  const before = changes
  tell({ purged: 'agent-250' })
  await until(() => expect(purged.at(-1)).toBe('agent-250'))
  expect([last.rows(), changes]).toEqual([[], before])
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is written once it can be, and said once', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    listen()
    met()
    await vi.advanceTimersByTimeAsync(0)
    chmodSync(folder, 0o500)
    stand(row('agent-a'))
    await vi.advanceTimersByTimeAsync(12_000)
    expect(logged).toHaveLength(1)
    chmodSync(folder, 0o700)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(saved().rows).toHaveLength(1)
  } finally { chmodSync(folder, 0o700); vi.useRealTimers() }
})
