// The agents outside Harness, from the devices' process to Listen (outsideFile.ts), by the file between them: two halves, no process.
import { chmodSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { givenDigest, keepOutside, openOutsideFile, type OutsideFile, type OutsideKeeper, type OutsideRow } from './outsideFile.js'

/** What befalls the file just as it is written, before its writer goes on. */
const befalls = vi.hoisted(() => ({ now: undefined as (() => void) | undefined }))
vi.mock('../../lib/secureState.js', async (original) => {
  const real = await original<typeof import('../../lib/secureState.js')>()
  return { ...real, atomicWriteFileAsync: async (...given: Parameters<typeof real.atomicWriteFileAsync>) => { await real.atomicWriteFileAsync(...given); const { now } = befalls; befalls.now = undefined; now?.() } }
})

/** A question's id, as the file has it. */
const ASK = '0a1b2c3d'.repeat(4)
const COMMAND = 'rm -rf ./made-up'
const idOf = (n: number): string => `aaaaaaaa-0000-5000-8000-${String(n).padStart(12, '0')}`
const row = (n: number, more: Partial<OutsideRow> = {}): OutsideRow => ({
  id: idOf(n), engine: 'claude', conversation: `talk-${n}`, path: join(tmpdir(), 'made-up', `talk-${n}.jsonl`), name: 'shed', folder: 'garden', app: 'iTerm',
  state: 'working', since: '2026-12-30T09:00:00.000Z', hasTerminal: true, ...more,
})
let folder: string, logged: string[], keepers: OutsideKeeper[], files: OutsideFile[], changes: number

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  folder = mkdtempSync(join(tmpdir(), 'outside-file-'))
  logged = []; keepers = []; files = []; changes = 0
})
afterEach(async () => {
  for (const one of files) one.close()
  await Promise.all(keepers.map((one) => one.close()))
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  expect(logged.filter((line) => /shed|garden|talk-|aaaaaaaa|outside-file|[\\/]/.test(line))).toEqual([])
})

const path = (): string => join(folder, 'outside.json')
const text = (): string => readFileSync(path(), 'utf8')
const saved = (): OutsideRow[] => (JSON.parse(text()) as { rows: OutsideRow[] }).rows
function devices(): OutsideKeeper {
  const one = keepOutside({ folder, log: (line) => { logged.push(line) } })
  keepers.push(one)
  return one
}
function listen(): OutsideFile {
  const one = openOutsideFile({ folder, changed: () => { changes++ } })
  files.push(one)
  return one
}
/** The disk and its watches take real time; the clock both halves wait by goes on a little with each look. */
async function until(check: () => void, step = 5): Promise<void> {
  for (let i = 0; ; i++) {
    try { check(); return } catch (error) { if (i >= 2_000) throw error }
    await sleep(5)
    await vi.advanceTimersByTimeAsync(step)
  }
}
/** Another in its place, as every write of it is. */
const put = (content: string): void => { writeFileSync(`${path()}.tmp`, content); renameSync(`${path()}.tmp`, path()) }
const putRows = (...rows: unknown[]): void => put(JSON.stringify({ rows }))
const stopped = (n: number): OutsideRow => row(n, { state: 'stopped', hasTerminal: false })

it('is told as it changes, and nothing is written of what is as it was', async () => {
  const keeper = devices(), file = listen()
  keeper.tell([row(1)])
  keeper.tell([row(1), row(2)])
  await until(() => expect(file.rows()).toEqual([row(1), row(2)]))
  expect(changes).toBe(1)
  const asks = row(2, { state: 'asking', question: { id: ASK, kind: 'leave' }, clarifiedAt: '2026-12-30T09:01:00.000Z', given: [{ at: '2026-12-30T09:02:00.000Z', words: givenDigest('Go on') }], from: '2026-12-30T08:00:00.000Z', until: '2026-12-30T08:30:00.000Z', awaySince: '2026-12-30T07:00:00.000Z', process: 'ab'.repeat(16) })
  keeper.tell([row(1), asks])
  await until(() => expect(file.rows()).toEqual([row(1), asks]))
  const { ino, mtimeNs } = statSync(path(), { bigint: true })
  keeper.tell([row(1), asks])
  await vi.advanceTimersByTimeAsync(1_000)
  const now = statSync(path(), { bigint: true })
  expect([now.ino, now.mtimeNs, changes]).toEqual([ino, mtimeNs, 2])
  // As it ends, until when that was so, which is news to nobody who reads the rows.
  const { at } = JSON.parse(readFileSync(path(), 'utf8')) as { at: string }
  await keeper.close()
  expect((JSON.parse(readFileSync(path(), 'utf8')) as { at: string }).at > at).toBe(true)
  await vi.advanceTimersByTimeAsync(1_000)
  expect([file.rows(), changes]).toEqual([[row(1), asks], 2])
})

it('is as it stands for a Listen that starts again, while the devices go on', async () => {
  const keeper = devices(), first = listen()
  keeper.tell([row(1)])
  await until(() => expect(first.rows()).toEqual([row(1)]))
  first.close()
  keeper.tell([row(1, { state: 'idle' })])
  await until(() => expect(saved()[0]?.state).toBe('idle'))
  const second = listen()
  expect(second.rows()).toEqual([row(1, { state: 'idle' })])
  keeper.tell([row(1, { state: 'failed' })])
  await until(() => expect(second.rows()?.[0]?.state).toBe('failed'))
  expect(first.rows()).toEqual([row(1)])
})

it('has the last rows, none running, from the start of the devices to their first list', async () => {
  putRows(row(1, { state: 'asking', question: { id: ASK, kind: 'question' } }), row(2))
  const keeper = devices(), file = listen()
  await until(() => expect(file.rows()).toEqual([stopped(1), stopped(2)]))
  await vi.advanceTimersByTimeAsync(120_000)
  expect(file.rows()).toEqual([stopped(1), stopped(2)])
  keeper.tell([row(2)])
  await until(() => expect(file.rows()).toEqual([row(2)]))
})

it.each([['broken', () => put('{"rows": [')], ['gone', () => rmSync(path())]])('has the last rows for a minute after the file is %s, then none, and those there are once it is whole', async (_, spoil) => {
  putRows(row(1))
  const file = listen(), wait = vi.spyOn(globalThis, 'setTimeout')
  spoil()
  await until(() => expect(wait.mock.calls.map(([, ms]) => ms)).toContain(60_000))
  wait.mockRestore()
  await vi.advanceTimersByTimeAsync(59_000)
  expect([file.rows(), changes]).toEqual([[row(1)], 1])
  await vi.advanceTimersByTimeAsync(1_000)
  expect([file.rows(), changes]).toEqual([[], 2])
  // Again with each look: the clock was set on, and a folder's watch may take a real second to take hold (macOS).
  await until(() => { putRows(row(2)); expect(file.rows()).toEqual([row(2)]) })
  // Whole again, no minute runs on.
  await vi.advanceTimersByTimeAsync(120_000)
  expect(file.rows()).toEqual([row(2)])
})

it.each([['broken', () => put('{')], ['gone', () => rmSync(path())]])('is written whole again by the devices where it is %s, with nothing new to tell', async (_, spoil) => {
  const keeper = devices()
  keeper.tell([row(1)])
  await until(() => expect(saved()).toEqual([row(1)]))
  spoil()
  const from = performance.now()
  await until(() => expect(saved()).toEqual([row(1)]), 20)
  // Within the minute that the reader has the last rows for.
  expect(performance.now() - from).toBeLessThan(60_000)
})

// Under load the row above saw the file before its writer had gone on, and what it put there was taken for the writer's own, for good (2026-12-31).
it.each([['broken', () => put('{')], ['gone', () => rmSync(path())], ['another', () => putRows(row(2))]])('is written whole again where it is %s in the moment it is written, the first time and later', async (_, spoil) => {
  const keeper = devices()
  for (const n of [1, 3]) {
    let isSpoilt = false
    befalls.now = () => { spoil(); isSpoilt = true }
    keeper.tell([row(n)])
    await until(() => expect(isSpoilt).toBe(true))
    const from = performance.now()
    await until(() => expect(saved()).toEqual([row(n)]), 20)
    expect(performance.now() - from).toBeLessThan(60_000)
  }
})

it('has the rows of before this computer started for a minute, none running, then none', async () => {
  putRows(row(1))
  utimesSync(path(), 1, 1)
  const keeper = devices(), file = listen()
  expect(file.rows()).toEqual([stopped(1)])
  await vi.advanceTimersByTimeAsync(59_000)
  expect(file.rows()).toEqual([stopped(1)])
  await vi.advanceTimersByTimeAsync(1_000)
  expect(file.rows()).toEqual([])
  keeper.tell([row(1)])
  await until(() => expect(file.rows()).toEqual([row(1)]))
})

it('is no list at all where there never was one, and nothing runs until there is but a look now and then', async () => {
  const file = listen()
  devices()
  await vi.advanceTimersByTimeAsync(120_000)
  expect([file.rows(), changes, vi.getTimerCount(), readdirSync(folder)]).toEqual([null, 0, 1, []])
  // An empty one is a list.
  await until(() => { putRows(); expect(file.rows()).toEqual([]) })
  expect(changes).toBe(1)
})

it('holds 200 rows at most, on both sides', async () => {
  const many = Array.from({ length: 201 }, (_, n) => row(n)), keeper = devices()
  keeper.tell(many)
  await until(() => expect(saved()).toEqual(many.slice(0, 200)))
  await keeper.close()
  putRows(...many)
  expect(listen().rows()).toEqual(many.slice(0, 200))
})

// One word can be a command too.
it.each([COMMAND, 'made-up.sh'])('drops what nobody asked for, as it is written and as it is read: %s', async (command) => {
  const more = { ...row(1), line: command, question: { id: command, kind: 'leave', text: command } } as unknown as OutsideRow
  const keeper = devices()
  keeper.tell([more])
  await until(() => expect(saved()).toHaveLength(1))
  expect(text()).not.toContain(command)
  await keeper.close()
  putRows(more)
  const [read] = listen().rows()!
  expect(read).toEqual(row(1, { question: { id: expect.stringMatching(/^[0-9a-f]{32}$/) as string, kind: 'leave' } }))
})

it('keeps a name in its bounds, a folder by its name alone, and no key in either', async () => {
  const key = `sk_${'a1B2c3D4'.repeat(6)}`
  putRows(row(1, { name: 'n'.repeat(500), folder: join(tmpdir(), 'made-up', 'garden') }), row(2, { name: `${'n'.repeat(180)} ${key}`, app: key }))
  const [one, two] = listen().rows()!
  expect([one!.name.length, one!.folder]).toEqual([200, 'garden'])
  expect(JSON.stringify(two)).not.toContain('sk_')
})

it.each<[string, Record<string, unknown>]>([
  ['an id that leaves the folder', { id: '../own' }], ['an id a system keeps for itself', { id: 'NUL' }], ['an id of an agent of Harness', { id: idOf(1).replace('-5000-', '-4000-') }],
  ['no engine of ours', { engine: 'made-up' }], ['a plain terminal', { engine: 'terminal' }], ['no conversation', { conversation: undefined }], ['a conversation in words', { conversation: 'two words' }],
  ['a path from nowhere', { path: 'talk.jsonl' }], ['a path without an end', { path: join(tmpdir(), 'p'.repeat(5_000)) }], ['a path with a line in it', { path: join(tmpdir(), 'a\nb') }], ['a path and a store', { store: join(tmpdir(), 'made-up.db') }],
  ['no name', { name: 7 }], ['no folder', { folder: null }], ['no app', { app: undefined }], ['a state there is none of', { state: 'gone' }], ['no time', { since: 'soon' }],
  ['a question of no kind', { question: { id: ASK, kind: 'other' } }], ['a question without an id', { question: { kind: 'leave' } }], ['no word of a terminal', { hasTerminal: 1 }], ['a Clarify at no time', { clarifiedAt: 7 }], ['words given that are no list', { given: 7 }], ['words given at no time', { given: [{ at: 'then', words: givenDigest('Go on') }] }], ['words given as they are', { given: [{ at: '2026-12-30T09:02:00.000Z', words: 'Go on' }] }], ['words from no time on', { from: 'then' }], ['words until no time', { until: 7 }], ['away since no time', { awaySince: 'then' }], ['a process by no digest', { process: '412 made' }],
])('passes over a row with %s, and the others stay', async (_, wrong) => {
  putRows(null, 7, [], { ...row(1), ...wrong }, row(2))
  expect(listen().rows()).toEqual([row(2)])
  const keeper = devices()
  keeper.tell([{ ...row(1), ...wrong } as unknown as OutsideRow, row(3)])
  await until(() => expect(saved()).toEqual([row(3)]))
})

it('has each agent once, and one whose words may not be read with neither path nor store', async () => {
  const { path: _, ...silent } = row(1)
  putRows(silent, row(1, { state: 'idle' }), { ...row(2), path: undefined, store: join(tmpdir(), 'made-up.db') })
  expect(listen().rows()).toEqual([silent, { ...row(2), path: undefined, store: join(tmpdir(), 'made-up.db') }])
})

it('is written at once, and then four times a second at most', async () => {
  const keeper = devices(), wait = vi.spyOn(globalThis, 'setTimeout')
  keeper.tell([row(1)])
  expect(wait.mock.calls.map(([, ms]) => ms)).toEqual([0])
  wait.mockRestore()
  await until(() => expect(saved()).toHaveLength(1))
  const seen = new Set<bigint>(), from = performance.now()
  for (let i = 0; performance.now() - from < 1_000; i++) {
    keeper.tell([row(1, { name: `shed ${i}` })])
    await vi.advanceTimersByTimeAsync(10)
    await sleep(3)
    seen.add(statSync(path(), { bigint: true }).mtimeNs)
  }
  expect(seen.size).toBeGreaterThan(2)
  expect(seen.size).toBeLessThanOrEqual(5)
})

it('loses no last change as it closes, waiting or behind a write that is under way', async () => {
  const first = devices()
  first.tell([row(1)])
  await first.close()
  expect(saved()).toEqual([row(1)])
  const second = devices()
  second.tell([row(2)])
  // Its write has begun, and is not over.
  await vi.advanceTimersByTimeAsync(300)
  second.tell([row(3)])
  await second.close()
  expect(saved()).toEqual([row(3)])
  second.tell([row(4)])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(saved()).toEqual([row(3)])
  expect(readdirSync(folder)).toEqual(['outside.json'])
})

it('is written again where it changed while it was being written', async () => {
  const keeper = devices()
  keeper.tell([row(1)])
  await vi.advanceTimersByTimeAsync(0)
  keeper.tell([row(2)])
  await until(() => expect(saved()).toEqual([row(2)]))
})

it.skipIf(process.platform === 'win32')('is for this user alone', async () => {
  const keeper = devices()
  keeper.tell([row(1)])
  await keeper.close()
  expect(statSync(path()).mode & 0o777).toBe(0o600)
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is written once it can be, and that is said once', async () => {
  const keeper = devices()
  chmodSync(folder, 0o500)
  try {
    keeper.tell([row(1)])
    await until(() => expect(logged).toHaveLength(1))
    for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(5_000); await sleep(50) }
    expect(logged).toHaveLength(1)
  } finally { chmodSync(folder, 0o700) }
  await until(() => expect(saved()).toEqual([row(1)]), 20)
})

it('the rows it can\'t hold are told of by their number, once for each number of them', async () => {
  const keeper = devices(), odd = (n: number): OutsideRow => row(n, { conversation: `shed ${n}/garden` })
  const tell = async (...rows: OutsideRow[]): Promise<void> => {
    keeper.tell(rows)
    await until(() => expect(saved().map(({ since }) => since)).toEqual(rows.filter(({ conversation }) => /^talk-/.test(conversation)).map(({ since }) => since)))
  }
  const at = (minute: number): OutsideRow => row(1, { since: `2026-12-30T09:0${minute}:00.000Z` })
  await tell(at(1))
  expect(logged).toEqual([])
  await tell(at(2), odd(2))
  await tell(at(3), odd(2))
  await tell(at(4), odd(2), odd(3))
  await tell(at(5))
  await tell(at(6), odd(3))
  expect(logged).toEqual([1, 2].map((n) => `[chief] agents outside Harness that can't be written down: ${n}`))
})
