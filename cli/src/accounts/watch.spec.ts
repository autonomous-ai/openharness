import { EventEmitter } from 'node:events'
import {
  appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, unlinkSync,
  watch, writeFileSync, type StatOptions,
} from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import { pathToWatch } from '../lib/pathToWatch.js'
import { LOOK_MS } from './answered.js'
import { createChoices } from './choices.js'
import { createEvents } from './events.js'
import { TAIL_BYTES } from './files.js'
import { counts } from './rules.js'
import type { FoundStop } from './stops.js'
import { createAccountStore, readAccountKeys } from './store.js'
import { createStopWatch, QUIET_MS } from './watch.js'

/** What the disk is asked, passed on to the real one. `hold` keeps one ask of one file waiting. `asks`: each, by its path.
 *  `reads`: where each read began and how much it asked for. `born`: each file has the same number, as ext4
 *  gives a new file that of one just deleted, and was made at this time. `slow`: how many ms each file the spec writes or
 *  renames takes, as on a disk under load: a case's time must not be the disk's. */
type Ask = 'readlink' | 'stat' | 'open' | 'read'
const disk = vi.hoisted(() => ({
  hold: null as ((ask: Ask, path: string) => Promise<void> | undefined) | null,
  answer: (): void => {},
  born: null as bigint | null,
  slow: 0,
  under: new Set<Promise<unknown>>(),
  asks: [] as [Ask, string][],
  opened: [] as FileHandle[],
  reads: [] as { path: string; at: number; bytes: number }[],
}))
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>()
  const tracked = <T>(asked: Promise<T>): Promise<T> => {
    disk.under.add(asked)
    asked.catch(() => {}).finally(() => disk.under.delete(asked))
    return asked
  }
  const asked = async <T>(ask: Ask, path: string, answer: () => Promise<T>): Promise<T> => {
    disk.asks.push([ask, path])
    await disk.hold?.(ask, path)
    return tracked(answer())
  }
  return {
    ...actual,
    readlink: (path: string) => asked('readlink', path, () => actual.readlink(path)),
    stat: (path: string, options?: StatOptions) => asked('stat', path, async () => {
      const there = await actual.stat(path, options)
      return disk.born === null ? there : Object.assign(there, { ino: 1n, birthtimeNs: disk.born })
    }),
    open: async (path: string, flags: number) => {
      const handle = await asked('open', path, () => actual.open(path, flags))
      disk.opened.push(handle)
      return new Proxy(handle, { get: (its, name) => {
        if (name === 'read') return (buffer: Buffer, offset: number, bytes: number, at: number) => {
          disk.reads.push({ path, at, bytes })
          return asked('read', path, () => its.read(buffer, offset, bytes, at))
        }
        const member = Reflect.get(its, name, its) as unknown
        return typeof member === 'function' ? (...args: unknown[]) => tracked((member as (...args: unknown[]) => Promise<unknown>).apply(its, args)) : member
      } })
    },
  }
})
vi.mock('node:fs', async (real) => {
  const fs = await real<typeof import('node:fs')>()
  const slowly = (): void => { if (disk.slow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, disk.slow) }
  return {
    ...fs,
    watch: vi.fn(fs.watch),
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => { slowly(); fs.writeFileSync(...args) },
    renameSync: (...args: Parameters<typeof fs.renameSync>) => { slowly(); fs.renameSync(...args) },
  }
})
vi.mock('../lib/pathToWatch.js', async (real) => {
  const actual = await real<typeof import('../lib/pathToWatch.js')>()
  return { ...actual, pathToWatch: vi.fn(actual.pathToWatch) }
})

const fixture = (name: string): string[] =>
  readFileSync(new URL(`./__fixtures__/stops/${name}.jsonl`, import.meta.url), 'utf8').split('\n').filter(Boolean)
const text = (lines: string[]): string => lines.map((line) => `${line}\n`).join('')
const MINUTE = 60_000, HOUR = 60 * MINUTE

/** A turn refused at the 5-hour limit: what came before the refusal, the refusal, and what Claude Code writes after it. */
const CLAUDE = fixture('claude-five-hour')
const STOP = CLAUDE.findIndex((line) => line.includes('isApiErrorMessage'))
const [BEFORE, REFUSED, AFTER] = [text(CLAUDE.slice(0, STOP)), text([CLAUDE[STOP]]), text(CLAUDE.slice(STOP + 1))]
const AT = Date.parse('2026-12-19T02:55:57.029Z'), RESETS = 1797656157_000
const fiveHour = expect.objectContaining({
  model: 'claude-opus-5-5', stop: expect.objectContaining({ agentId: 'agent-1', window: 'five_hour', resetsAt: RESETS, at: AT }),
})
/** The refusal as written at [at], with its reset [after] later. */
const refusedAt = (at: number, after = 3 * HOUR): string => {
  const row = JSON.parse(CLAUDE[STOP])
  row.timestamp = new Date(at).toISOString()
  row.apiErrorParams.rate_limit_info.resetsAt = Math.round((at + after) / 1000)
  return text([JSON.stringify(row)])
}
/** A refusal as an older Claude Code writes it: its words alone, which name no reset. */
const saidAt = (at: number, words: string): string => {
  const { apiError: _error, apiErrorParams: _params, ...row } = JSON.parse(CLAUDE[STOP])
  return text([JSON.stringify({ ...row, timestamp: new Date(at).toISOString(), message: { ...row.message, content: [{ type: 'text', text: words }] } })])
}

let root: string, path: string
let stops: { found: FoundStop; row: AgentView }[], lines: string[], wrote: [agentId: string, at: number][]
/** What was read, and when the stop it ended in was. */
let reads: { row: AgentView; lines: readonly string[]; last: number | null }[]
let follow: ReturnType<typeof createStopWatch>
const row = (over: Partial<AgentView> = {}): AgentView => ({ agentId: 'agent-1', engine: 'claude', transcriptPath: path, ...over }) as AgentView
const other = (over: Partial<AgentView> = {}): AgentView => row({ agentId: 'agent-2', transcriptPath: join(root, 'two', 'b.jsonl'), ...over })

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'stop-watch-')))
  for (const folder of ['one', 'two']) mkdirSync(join(root, folder))
  path = join(root, 'one', 'a.jsonl')
  stops = []
  lines = []
  wrote = []
  reads = []
  follow = createStopWatch({
    onRead: (of, read, last) => { reads.push({ row: of, lines: read, last: last && last.at }) },
    onStop: (found, of) => { stops.push({ found, row: of }) }, onAsked: (...its) => { wrote.push(its) }, log: (line) => { lines.push(line) },
  })
})
afterEach(async () => {
  follow.close()
  // One without an answer would be refused to the cases after it.
  disk.answer()
  await looked()
  vi.useRealTimers()
  await vi.waitFor(() => expect(disk.opened.map((handle) => handle.fd).filter((fd) => fd !== -1)).toEqual([]))
  disk.opened.length = disk.reads.length = disk.asks.length = 0
  disk.born = null
  disk.slow = 0
  vi.mocked(watch).mockReset()
  vi.mocked(pathToWatch).mockReset()
  rmSync(root, { recursive: true, force: true })
})

interface FakeWatch { path: string; open: boolean; tell(): void; fail(code: string): void }
/** Stands in for fs.watch: a spec tells its events. Each holds nothing of the system's. */
function fakeWatches(): FakeWatch[] {
  const started: FakeWatch[] = []
  vi.mocked(watch).mockImplementation(((at: string, _options: unknown, changed: () => void) => {
    statSync(at)
    const emitter = new EventEmitter()
    const each: FakeWatch = {
      path: at, open: true, tell: changed, fail: (code) => { emitter.emit('error', Object.assign(new Error(code), { code })) },
    }
    started.push(each)
    return Object.assign(emitter, { close: () => { each.open = false } })
  }) as unknown as typeof watch)
  return started
}

/** Ends once no look is under way but one that is held. */
async function looked(): Promise<void> {
  do {
    await Promise.allSettled([...disk.under])
    await new Promise((resolve) => setImmediate(resolve))
  } while (disk.under.size)
}
/** The quiet passes, and the looks then due are over. */
async function quiet(): Promise<void> {
  await passed(QUIET_MS)
}
/** The files asked for by [ask]: each look asks for its file's `stat` once. */
const asked = (ask: Ask = 'stat'): string[] => disk.asks.filter(([its]) => its === ask).map(([, at]) => at)
const clock = (now: number) => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now })
const open = (watches: FakeWatch[]): string[] => watches.filter((each) => each.open).map((each) => each.path)
/** Holds what [holds] says until it is answered. `waits`: one does. */
function held(holds: (ask: Ask, path: string) => boolean): { waits: Promise<void>; answer(): void } {
  let go = (): void => {}, came = (): void => {}
  const until = new Promise<void>((resolve) => { go = resolve }), waits = new Promise<void>((resolve) => { came = resolve })
  disk.hold = (ask, at) => {
    if (!holds(ask, at)) return undefined
    came()
    return until
  }
  return { waits, answer: disk.answer = () => { disk.hold = null; go() } }
}
const holding = (ask: Ask, at: string) => held((its, of) => its === ask && of === at)
/** Each [ask] of the file at [at] fails with [error], as often as `left` says. */
function failing(ask: Ask = 'stat', error: unknown = coded('EMFILE'), at = path): { left: number } {
  const fails = { left: 1 }
  disk.hold = (its, of) => its === ask && of === at && fails.left-- > 0 ? Promise.reject(error) : undefined
  return fails
}
const coded = (code: string): Error => Object.assign(new Error(code), { code })
/** The wait before a failed look is made again by itself, for the [nth] time. */
const wait = (nth: number): number => 1_200 * 4 ** (nth - 1)
/** [ms] pass, and the looks then due are over. */
async function passed(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await looked()
}

describe('a stop that comes while its agent is followed', () => {
  let watches: FakeWatch[]
  beforeEach(async () => {
    clock(AT - MINUTE)
    watches = fakeWatches()
    writeFileSync(path, BEFORE)
    follow.row(row())
    await quiet()
  })

  it('is told once, with the turn\'s model, though two events come for it', async () => {
    appendFileSync(path, REFUSED)
    watches[0].tell()
    watches[0].tell()
    await quiet()
    expect(stops).toEqual([{ found: fiveHour, row: row() }])
    appendFileSync(path, AFTER)
    watches[0].tell()
    await quiet()
    watches[0].tell()
    follow.row(row())
    await quiet()
    expect(stops).toHaveLength(1)
  })

  it('that the person writes after is told as that, and only then', async () => {
    appendFileSync(path, REFUSED)
    watches[0].tell()
    await quiet()
    const prompt = JSON.parse(CLAUDE.find((line) => JSON.parse(line).type === 'user')!)
    const written = (at: number): string => text([JSON.stringify({ ...prompt, timestamp: new Date(at).toISOString() })])
    // One from before it, as a resumed conversation writes its lines again.
    appendFileSync(path, written(AT - HOUR))
    watches[0].tell()
    await quiet()
    expect(wrote).toEqual([])
    appendFileSync(path, written(AT + MINUTE))
    watches[0].tell()
    await quiet()
    expect([wrote, stops.length]).toEqual([[['agent-1', AT + MINUTE]], 1])
  })

  it('of Codex, whose stops go by the second: a prompt from before it, written again, is none the person wrote after', async () => {
    const codex = fixture('codex-five-hour'), file = join(root, 'two', 'codex.jsonl'), its = other({ engine: 'codex', transcriptPath: file })
    const prompt = JSON.parse(codex.find((line) => line.includes('"UserMessage"'))!), at = Date.parse(prompt.timestamp)
    const written = (time: number): string => text([JSON.stringify({ ...prompt, timestamp: new Date(time).toISOString() })])
    clock(at + 1_000)
    writeFileSync(file, text(codex))
    follow.row(its)
    await quiet()
    appendFileSync(file, written(at - HOUR))
    follow.row({ ...its, model: 'gpt-5.3-codex' })
    await quiet()
    expect([stops.length, wrote]).toEqual([1, []])
    appendFileSync(file, written(at + MINUTE))
    follow.row(its)
    await quiet()
    expect([stops.length, wrote]).toEqual([1, [['agent-2', at + MINUTE]]])
  })

  it('is looked for once the file has been quiet, and a row puts that off no further', async () => {
    const before = asked().length
    watches[0].tell()
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1)
    watches[0].tell()
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1)
    follow.row(row())
    await looked()
    expect(asked()).toHaveLength(before)
    await vi.advanceTimersByTimeAsync(1)
    await looked()
    expect(asked()).toHaveLength(before + 1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is told at the row\'s next look when its event is lost, with the row as it is then', async () => {
    appendFileSync(path, REFUSED)
    follow.row(row({ title: 'later' }))
    await quiet()
    expect(stops).toEqual([{ found: fiveHour, row: row({ title: 'later' }) }])
  })

  it('is told when the file grows as it is read, and once when its line comes in two', async () => {
    appendFileSync(path, REFUSED.slice(0, 900))
    const read = holding('read', path)
    watches[0].tell()
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    await read.waits
    appendFileSync(path, REFUSED.slice(900) + AFTER)
    watches[0].tell()
    read.answer()
    await looked()
    expect(stops).toEqual([])
    await quiet()
    expect(stops).toEqual([{ found: fiveHour, row: row() }])
  })

  it('reads what the file gained, and the turn again only for a stop', async () => {
    const turn = '{"type":"cost-state"}\n'
    disk.reads.length = 0
    appendFileSync(path, turn)
    watches[0].tell()
    await quiet()
    // With the line end before it.
    expect(disk.reads).toEqual([{ path, at: BEFORE.length - 1, bytes: turn.length + 1 }])
    appendFileSync(path, REFUSED)
    watches[0].tell()
    await quiet()
    expect(disk.reads.slice(1).map(({ at }) => at)).toEqual([BEFORE.length + turn.length - 1, 0])
  })

  it('one no switch answers is told with no stop, though it names no reset', async () => {
    appendFileSync(path, saidAt(AT, 'You\'re out of usage credits'))
    watches[0].tell()
    await quiet()
    expect(stops.map(({ found }) => [found.quota.kind, found.stop])).toEqual([['credits', null]])
    expect(lines).toEqual([])
  })

  // The computer slept: the agent is still stopped, and rings. Whether it counts is for rules.ts.
  it('is told though its reset has passed by then', async () => {
    appendFileSync(path, REFUSED)
    vi.setSystemTime(RESETS + HOUR)
    watches[0].tell()
    await quiet()
    expect(stops).toEqual([{ found: fiveHour, row: row() }])
    expect(counts(stops[0].found.stop!, { pickedAt: 0, handled: false, now: Date.now() })).toBe(false)
  })

  it('of a guest\'s agent is told with no stop', async () => {
    follow.row(row({ guest: 'guest@example.invalid' }))
    appendFileSync(path, REFUSED)
    await quiet()
    expect(stops.map(({ found }) => [found.quota.kind, found.stop])).toEqual([['session', null]])
  })

  it('of a type that isn\'t known says so, without the type', async () => {
    appendFileSync(path, text(fixture('claude-unknown-type')))
    watches[0].tell()
    await quiet()
    expect(stops.map(({ found }) => [found.quota.kind, found.stop])).toEqual([['usage', null]])
    expect(lines).toEqual(['limit type not known'])
  })

  it.each<[string, () => void | Promise<void>]>([
    ['throws', () => { throw new TypeError('/a/path of the person\'s') }],
    ['rejects', () => Promise.reject(new TypeError('/a/path of the person\'s'))],
  ])('whose telling %s is said by kind and not told again, and the next one is still told', async (_, fails) => {
    // Counted here: vi.fn would handle the promise it hands on.
    let told = 0
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const failing = createStopWatch({ onRead: () => {}, onStop: () => { told++; return fails() }, onAsked: () => {}, log: (line) => { lines.push(line) } })
    failing.row(row())
    failing.row(other())
    await quiet()
    for (const at of [path, other().transcriptPath!]) appendFileSync(at, REFUSED)
    watches.slice(1).forEach((each) => each.tell())
    failing.row(other())
    await quiet()
    // No look failed, so none is made again.
    expect(vi.getTimerCount()).toBe(0)
    failing.row(row())
    failing.row(other())
    await quiet()
    failing.close()
    process.off('unhandledRejection', unhandled)
    expect(told).toBe(2)
    expect(unhandled).not.toHaveBeenCalled()
    expect(lines).toEqual(Array(2).fill('telling a stop failed · TypeError'))
  })
})

describe('what a look read', () => {
  it('is handed on before its stop is told, with that stop each time those lines are read, and none for lines that end in none', async () => {
    clock(AT - MINUTE)
    const watches = fakeWatches()
    writeFileSync(path, BEFORE)
    follow.row(row())
    await quiet()
    expect(reads).toEqual([{ row: row(), lines: BEFORE.split('\n'), last: null }])
    appendFileSync(path, REFUSED)
    watches[0].tell()
    await quiet()
    expect([reads.length, reads[1].last, stops.length]).toEqual([2, AT, 1])
    appendFileSync(path, AFTER)
    watches[0].tell()
    await quiet()
    expect([reads.length, reads[2].last]).toEqual([3, null])
    // No change, nothing read.
    watches[0].tell()
    await quiet()
    expect(reads).toHaveLength(3)
    // Put in its place, as by a rename, it is read again: told already, it is still the last.
    unlinkSync(path)
    writeFileSync(path, BEFORE + REFUSED)
    follow.row(row())
    await quiet()
    expect([reads[3].last, stops.length]).toEqual([AT, 1])
  })

  it('has a stop that is too old to tell, and none that is the source\'s of a fork', async () => {
    clock(RESETS + HOUR)
    fakeWatches()
    writeFileSync(path, BEFORE + REFUSED)
    writeFileSync(other().transcriptPath!, BEFORE + REFUSED)
    follow.row(row())
    follow.row(other({ forkedFrom: { agentId: 'agent-1' } as AgentView['forkedFrom'], registeredAt: AT + 1 }))
    await quiet()
    expect([reads.map(({ last }) => last), stops]).toEqual([[AT, null], []])
  })
})

describe('a look that is asked for', () => {
  it('reads what the file has gained by then, with no quiet and no event, and ends once it has', async () => {
    clock(AT - MINUTE)
    fakeWatches()
    writeFileSync(path, BEFORE)
    follow.row(row())
    await quiet()
    appendFileSync(path, REFUSED)
    await follow.lookNow(['agent-1', 'agent-2'])
    expect(stops).toEqual([{ found: fiveHour, row: row() }])
    const before = asked().length
    await follow.lookNow([])
    expect(asked()).toHaveLength(before)
  })

  it('waits for one that is under way, and looks once more after it', async () => {
    clock(AT - MINUTE)
    const watches = fakeWatches()
    writeFileSync(path, BEFORE)
    follow.row(row())
    const read = holding('read', path)
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    await read.waits
    appendFileSync(path, REFUSED)
    let over = false
    const looks = follow.lookNow(['agent-1']).then(() => { over = true })
    await new Promise((resolve) => setImmediate(resolve))
    expect([over, stops]).toEqual([false, []])
    read.answer()
    await looks
    expect([stops.length, watches.length]).toEqual([1, 1])
  })

  it('of one whose file is not there, or that has ended, is over at once', async () => {
    follow.row(row())
    await follow.lookNow(['agent-1'])
    follow.ended('agent-1')
    await follow.lookNow(['agent-1'])
    expect([reads, stops, lines]).toEqual([[], [], []])
  })

  it.each(['stat', 'open', 'read'] as const)('says whether they were read: not where its %s fails, and again once it is fine (#6048)', async (ask) => {
    clock(AT - MINUTE)
    fakeWatches()
    writeFileSync(path, BEFORE)
    follow.row(row())
    expect(await follow.lookNow(['agent-1'])).toBe(true)
    failing(ask)
    appendFileSync(path, REFUSED)
    expect([await follow.lookNow(['agent-1']), stops.length]).toEqual([false, 0])
    expect([await follow.lookNow(['agent-1']), stops.length]).toEqual([true, 1])
  })

  it('of one with nothing to read is true: with no file, or not followed, for which it waits for no other either (#6048)', async () => {
    clock(AT - MINUTE)
    fakeWatches()
    follow.row(row())
    expect(await follow.lookNow(['agent-1'])).toBe(true)
    writeFileSync(path, BEFORE)
    const stat = holding('stat', path)
    void follow.lookNow(['agent-1'])
    await stat.waits
    let isRead: unknown
    void follow.lookNow(['agent-2']).then((its) => { isRead = its })
    await new Promise((resolve) => setImmediate(resolve))
    expect(isRead).toBe(true)
  })

  it('is over once its own agent was read, and not held up by another\'s look that comes after it (#6048)', async () => {
    clock(AT - MINUTE)
    fakeWatches()
    for (const at of [path, other().transcriptPath!]) writeFileSync(at, BEFORE)
    follow.row(row())
    follow.row(other())
    const stat = holding('stat', other().transcriptPath!)
    let isRead: unknown
    void follow.lookNow(['agent-1']).then((its) => { isRead = its })
    void follow.lookNow(['agent-2'])
    await stat.waits
    await new Promise((resolve) => setImmediate(resolve))
    expect(isRead).toBe(true)
  })

  it('is over for each that asked, also twice for one agent, where all is closed before its turn (#6048)', async () => {
    clock(AT - MINUTE)
    fakeWatches()
    for (const at of [path, other().transcriptPath!]) writeFileSync(at, BEFORE)
    follow.row(row())
    follow.row(other())
    const stat = holding('stat', path), looks = [follow.lookNow(['agent-1'])]
    await stat.waits
    looks.push(follow.lookNow(['agent-2']), follow.lookNow(['agent-2']))
    follow.close()
    stat.answer()
    await Promise.all(looks)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([['readlink', 'links'], ['stat', 'stat'], ['open', 'read'], ['read', 'read']] as const)('that takes 1.5 s, held at a %s, is one line: how many wait, and for what (#6048)', async (ask, step) => {
    clock(AT - MINUTE)
    fakeWatches()
    for (const at of [path, other().transcriptPath!]) writeFileSync(at, BEFORE)
    follow.row(other())
    await quiet()
    follow.row(row())
    const slow = holding(ask, path)
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    await slow.waits
    const looks = follow.lookNow(['agent-1', 'agent-2'])
    await vi.advanceTimersByTimeAsync(1_499)
    expect(lines).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(lines).toEqual([`transcripts not read in time · 2 waiting · ${step} for 1500 ms`])
    slow.answer()
    await looks
    await follow.lookNow(['agent-1'])
    expect([lines.length, vi.getTimerCount()]).toEqual([1, 0])
  })

  it('and that its disk holds: an ask for the agent is answered that it was not read, and the next with its limit (#6048)', async () => {
    clock(AT - MINUTE)
    fakeWatches()
    const home = join(root, 'home'), data = join(root, 'data'), file = join(home, '.claude', 'projects', 'p', 'a.jsonl')
    mkdirSync(dirname(file), { recursive: true }); mkdirSync(data, { mode: 0o700 })
    writeFileSync(file, BEFORE)
    const env = async () => ({}), log = (): void => {}, of = row({ claudeHome: null, transcriptPath: file })
    const events = createEvents({
      store: createAccountStore(data, { now: Date.now, home, env }), home, env, now: Date.now, log, identity: () => ({ state: 'unknown' }), candidates: async () => [],
      switcher: { state: () => null, by: () => null, waits: () => null }, heardNow: async () => true, lookNow: (agentIds) => both.lookNow(agentIds),
    })
    const both = createStopWatch({ onRead: events.read, onStop: (found, its) => events.stopped(found, its, async () => {}), onAsked: () => {}, log })
    try {
      const ask = () => events.answer({ labels: true, agents: ['agent-1'] })
      const none = { labels: true, cursor: 0, agents: [{ id: 'agent-1', account: 'System default' }], events: [] }
      // Before its row, for which the accounts are to be known.
      await ask()
      events.row(of)
      both.row(of)
      expect(await ask()).toEqual(none)
      const stat = holding('stat', file)
      appendFileSync(file, REFUSED)
      const late = ask()
      await stat.waits
      await vi.advanceTimersByTimeAsync(1_500)
      expect(await late).toEqual({ ...none, unread: true })
      stat.answer()
      const next = await ask()
      expect(next.agents).toMatchObject([{ id: 'agent-1', limit: { window: '5h', resetsAt: RESETS } }])
      expect(next).not.toHaveProperty('unread')
    } finally { both.close() }
  })
})

describe('Codex\'s stop', () => {
  it('has its window and reset from what the turn wrote before it', async () => {
    const codex = fixture('codex-five-hour')
    clock(Date.parse('2026-12-18T03:51:00Z'))
    const watches = fakeWatches()
    writeFileSync(path, text(codex.slice(0, -1)))
    follow.row(row({ engine: 'codex' }))
    await quiet()
    appendFileSync(path, text(codex.slice(-1)))
    watches[0].tell()
    await quiet()
    expect(stops.map(({ found }) => found.stop)).toEqual([expect.objectContaining({ engine: 'codex', window: 'five_hour', resetsAt: expect.any(Number) })])
  })

  it('at a model\'s limit is that model\'s by the row, when its turn wrote more than is read', async () => {
    const name = 'GPT-5.3-Codex-Spark'
    const codex = fixture('codex-five-hour').flatMap((line) => {
      const its = JSON.parse(line)
      if (its.payload.rate_limits) its.payload.rate_limits.limit_name = name
      if (its.payload.error) its.payload.error.message = `You’ve hit your usage limit for ${name}. Switch to another model now, or try again later.`
      const wrote = { type: 'response_item', payload: { type: 'function_call_output', output: 'x'.repeat(TAIL_BYTES) } }
      return [its, ...its.type === 'turn_context' ? [wrote] : []].map((each) => JSON.stringify(each))
    })
    clock(Date.parse('2026-12-18T03:51:27.111Z'))
    fakeWatches()
    writeFileSync(path, text(codex))
    follow.row(row({ engine: 'codex', model: 'gpt-5.3-codex-spark' }))
    await quiet()
    expect(stops.map(({ found }) => found)).toEqual([expect.objectContaining({ model: null, stop: expect.objectContaining({ window: 'model', model: name }) })])
  })
})

describe('a refusal written while the read of its message is still going', () => {
  const codex = fixture('codex-five-hour')
  /** The turn as written [later]: its refusal is the last line. */
  const turn = (engine: 'claude' | 'codex', later: number): string[] => (engine === 'codex' ? codex : CLAUDE.slice(0, STOP + 1)).map((line) => {
    const its = JSON.parse(line)
    if (its.timestamp) its.timestamp = new Date(Date.parse(its.timestamp) + later).toISOString()
    if (its.payload?.completed_at) its.payload.completed_at += later / 1000
    return JSON.stringify(its)
  })

  it.each(['claude', 'codex'] as const)('%s: its person is told once, though the message is heard after it', async (engine) => {
    const at = engine === 'codex' ? Date.parse(JSON.parse(codex.at(-1)!).timestamp) : AT, home = join(root, 'home'), data = join(root, 'data')
    clock(at - MINUTE)
    const watches = fakeWatches(), file = join(home, ...engine === 'codex' ? ['.codex', 'sessions'] : ['.claude', 'projects', 'p'], 'a.jsonl')
    mkdirSync(dirname(file), { recursive: true }); mkdirSync(data, { mode: 0o700 })
    const env = async () => ({}), store = createAccountStore(data, { now: Date.now, home, env }), key = 'a'.repeat(16)
    await store.look()
    await store.setKey(store.list(engine)[0].id, key)
    const told: (number | null)[] = [], made: Promise<void>[] = []
    const choices = createChoices({
      store, home, env, now: Date.now, keys: () => readAccountKeys(data), reading: async () => null, commands: async () => 0,
      identity: async () => ({ state: 'in', key, email: null, organization: null, plan: null }),
      changed: (agentId) => { told.push(choices.at(agentId)?.stop.at ?? null) }, cooled: () => {}, allLimited: () => {},
    })
    const both = createStopWatch({ onRead: () => {}, onStop: (...its) => { made.push(choices.stopped(...its)) }, onAsked: choices.asked, log: (line) => { lines.push(line) } })
    try {
      writeFileSync(file, text(turn(engine, 0)))
      both.row(row({ engine, transcriptPath: file }))
      vi.setSystemTime(at + 100)
      await quiet()
      await Promise.all(made)
      expect(told).toEqual([at])

      const next = turn(engine, 2_000), read = holding('read', file)
      appendFileSync(file, text(next.slice(0, -1)))
      watches[0].tell()
      await vi.advanceTimersByTimeAsync(QUIET_MS)
      await read.waits
      appendFileSync(file, text(next.slice(-1)))
      vi.setSystemTime(at + 5_000)
      watches[0].tell()
      read.answer()
      await looked()
      expect(told).toEqual([at, null])
      await quiet()
      await Promise.all(made)
      expect(made).toHaveLength(2)
      expect(told).toEqual([at, null, at + 2_000])
      expect(lines).toEqual([])
    } finally {
      both.close()
      choices.close()
    }
  })
})

describe('a conversation\'s copy, followed in its place', () => {
  // Codex writes the time of the copy on each line. The turn's own end is in whole seconds.
  it('Codex\'s: a stop told is not told again, and one of the next second is', async () => {
    const codex = fixture('codex-five-hour'), at = Date.parse('2026-12-18T03:51:27.111Z')
    const copied = (time: number, later = 0): string => text(codex.map((line) => {
      const copy = JSON.parse(line)
      copy.timestamp = new Date(time).toISOString()
      if (copy.payload.completed_at !== undefined) copy.payload.completed_at += later
      return JSON.stringify(copy)
    }))
    clock(at)
    const watches = fakeWatches(), moved = other().transcriptPath!
    writeFileSync(path, text(codex))
    follow.row(row({ engine: 'codex' }))
    await quiet()
    writeFileSync(moved, copied(at + MINUTE))
    follow.row(row({ engine: 'codex', transcriptPath: moved }))
    await quiet()
    expect(stops.map(({ found }) => found.at)).toEqual([at])
    appendFileSync(moved, copied(at + 1000, 1))
    watches[1].tell()
    await quiet()
    expect(stops.map(({ found }) => found.at)).toEqual([at, at + 1000])
  })
})

describe('what is said of a stop that nobody can place', () => {
  const codex = (change: (payload: Record<string, any>) => void): string => text(fixture('codex-five-hour').map((line) => {
    const its = JSON.parse(line)
    change(its.payload)
    return JSON.stringify(its)
  }))
  it.each<[string, string]>([
    ['in new words with no spent window', codex((payload) => {
      if (payload.error) payload.error.message = 'New words.'
      if (payload.rate_limits) payload.rate_limits.primary.used_percent = 40
    })],
    ['of a model whose name isn\'t given', codex((payload) => {
      if (payload.error) payload.error.message = 'You’ve hit your usage limit for GPT-5.3 Codex (Spark). Switch to another model now, or try again later.'
    })],
  ])('Codex\'s %s: that its type isn\'t known, without the words', async (_, written) => {
    clock(Date.parse('2026-12-18T03:51:27.111Z'))
    fakeWatches()
    writeFileSync(path, written)
    follow.row(row({ engine: 'codex' }))
    await quiet()
    expect(stops.map(({ found }) => [found.quota.kind, found.stop])).toEqual([['usage', null]])
    expect(lines).toEqual(['limit type not known'])
  })
})

describe('a stop already there as an agent is first followed', () => {
  /** How many are told of what is [written] there, looked at at [now]. */
  const found = async (written: string, now: number, registeredAt = 0, boundAt: number | null = null, engine: AgentView['engine'] = 'claude') => {
    clock(now - QUIET_MS)
    fakeWatches()
    writeFileSync(path, written)
    follow.row(row({ engine, registeredAt, boundAt }))
    await quiet()
    return stops.length
  }

  it('is told while its reset is ahead', async () => { expect(await found(BEFORE + REFUSED + AFTER, RESETS - 1)).toBe(1) })
  it('is not once its reset is past', async () => { expect(await found(BEFORE + REFUSED + AFTER, RESETS)).toBe(0) })
  it('is told for 5 hours when it names no reset', async () => {
    expect(await found(saidAt(AT, 'You\'ve hit your 5-hour limit'), AT + 5 * HOUR - 1)).toBe(1)
  })
  it('is not after them', async () => { expect(await found(saidAt(AT, 'You\'ve hit your 5-hour limit'), AT + 5 * HOUR)).toBe(0) })
  it('is told with no stop while its own reset is ahead', async () => {
    expect(await found(text(fixture('claude-credits')), AT + HOUR)).toBe(1)
    expect(stops[0].found.stop).toBeNull()
  })
  // A new agent's first prompt can be refused before the core says which file is its own.
  const credits = saidAt(AT, 'You\'re out of usage credits')
  it('is told with no stop and no reset when it and its agent are from the last minute', async () => {
    expect(await found(credits, AT + MINUTE + QUIET_MS, AT + 1)).toBe(1)
    expect(stops[0].found).toMatchObject({ quota: { kind: 'credits' }, stop: null })
  })
  it('is not when it is older', async () => { expect(await found(credits, AT + MINUTE + 1 + QUIET_MS, AT + 2)).toBe(0) })
  it('is not when its agent is older', async () => { expect(await found(credits, AT + MINUTE + QUIET_MS, AT)).toBe(0) })
  it('nor when its agent\'s conversation is', async () => { expect(await found(credits, AT + MINUTE + QUIET_MS, AT - HOUR, AT)).toBe(0) })
  it('is when its conversation is from the last minute, as after a `/new`, however old its agent is', async () => {
    expect(await found(credits, AT + MINUTE + QUIET_MS, AT - HOUR, AT + 1)).toBe(1)
  })
  it('Codex\'s is too, which says which file is its own at its first prompt', async () => {
    const codex = fixture('codex-five-hour').map((line) => {
      const its = JSON.parse(line)
      if (its.payload.error) its.payload.error.message = 'Your workspace is out of credits. Add credits to continue.'
      return JSON.stringify(its)
    })
    const at = Date.parse('2026-12-18T03:51:27.111Z')
    expect(await found(text(codex), at + 1000 + QUIET_MS, at - 5 * MINUTE, at + 1000, 'codex')).toBe(1)
    expect(stops[0].found).toMatchObject({ quota: { kind: 'credits' }, stop: null })
  })

  const old = (boundAt: number | null = AT - HOUR): AgentView => row({ registeredAt: AT - HOUR, boundAt })
  it.each<[string, () => Promise<AgentView>]>([
    // The core names its conversation at once, and binds it anew when its engine has started.
    ['its agent ended and came back', async () => {
      follow.ended('agent-1')
      follow.row(old(null))
      await quiet()
      appendFileSync(path, AFTER)
      return old(Date.now())
    }],
    ['the service started again', async () => {
      follow.close()
      follow = createStopWatch({ onRead: () => {}, onStop: (found, of) => { stops.push({ found, row: of }) }, onAsked: () => {}, log: () => {} })
      return old()
    }],
  ])('with no reset, told before %s, is not told again', async (_, again) => {
    clock(AT - MINUTE)
    const watches = fakeWatches()
    writeFileSync(path, BEFORE)
    follow.row(old())
    await quiet()
    vi.setSystemTime(AT)
    appendFileSync(path, credits)
    watches[0].tell()
    await quiet()
    expect(stops).toHaveLength(1)
    await passed(20_000)
    follow.row(await again())
    await quiet()
    expect(stops).toHaveLength(1)
  })
})

describe('a fork, whose file begins with the conversation it was made from', () => {
  /** What is told of a fork made [after] its source's stop, and then of its own. */
  const ofFork = async (after: number, over: Partial<AgentView>, written: string, own: string): Promise<number[]> => {
    clock(AT + after)
    const watches = fakeWatches()
    writeFileSync(path, written)
    follow.row(row({ registeredAt: AT + after, forkedFrom: { agentId: 'source', name: 'Source' }, ...over }))
    await quiet()
    const before = stops.length
    appendFileSync(path, own)
    watches[0].tell()
    await quiet()
    return [before, stops.length]
  }

  it('is not told its source\'s stop, however near, and is told its own', async () => {
    expect(await ofFork(MINUTE / 2, {}, BEFORE + REFUSED + AFTER, refusedAt(AT + MINUTE))).toEqual([0, 1])
    expect(stops[0].found.at).toBe(AT + MINUTE)
  })

  // Codex writes each line of it again, with the time of the copy: the turn alone says when it ended.
  it('nor is Codex\'s, where the lines of that conversation have the fork\'s own time', async () => {
    const codex = fixture('codex-five-hour'), at = Date.parse('2026-12-18T03:51:27.111Z')
    const again = (time: number, ended?: number): string => text(codex.map((line) => {
      const copy = JSON.parse(line)
      copy.timestamp = new Date(time).toISOString()
      if (ended !== undefined && copy.payload.completed_at !== undefined) copy.payload.completed_at = Math.floor(ended / 1000)
      return JSON.stringify(copy)
    }))
    const made = at + 30_000
    expect(await ofFork(made - AT, { engine: 'codex' }, again(made + 200), again(made + MINUTE, made + MINUTE))).toEqual([0, 1])
    expect(stops[0].found.at).toBe(made + MINUTE)
  })

  it('one that is no fork is told a stop from before it was there: its conversation is its own', async () => {
    expect(await ofFork(MINUTE / 2, { forkedFrom: null }, BEFORE + REFUSED + AFTER, AFTER)).toEqual([1, 1])
  })
})

describe('a file that is another one now', () => {
  let watches: FakeWatch[]
  beforeEach(async () => {
    clock(AT - MINUTE)
    watches = fakeWatches()
    writeFileSync(path, BEFORE + REFUSED + AFTER)
    follow.row(row())
    await quiet()
    expect(stops).toHaveLength(1)
  })
  const NEXT = AT + HOUR
  const ats = () => stops.map(({ found }) => found.at)

  it('replaced by a rename: it is watched anew and read from its end, and its old stop is not told again', async () => {
    const compacted = join(root, 'one', 'compacted')
    writeFileSync(compacted, REFUSED)
    renameSync(compacted, path)
    watches[0].tell()
    await quiet()
    expect(ats()).toEqual([AT])
    expect(watches.map((each) => each.open)).toEqual([false, true])
    appendFileSync(path, refusedAt(NEXT))
    watches[1].tell()
    await quiet()
    expect(ats()).toEqual([AT, NEXT])
  })

  it('replaced by one of the same size, with no event: the row\'s look finds it', async () => {
    const same = join(root, 'one', 'same'), stop = refusedAt(NEXT)
    writeFileSync(same, text(['x'.repeat(statSync(path).size - Buffer.byteLength(stop) - 1)]) + stop)
    expect(statSync(same).size).toBe(statSync(path).size)
    renameSync(same, path)
    follow.row(row())
    await quiet()
    expect(ats()).toEqual([AT, NEXT])
  })

  it('cut shorter: it is read from its end, where an earlier stop is not told again', async () => {
    // Each is shorter than the one before it.
    for (const written of [BEFORE + REFUSED, '{}\n' + refusedAt(NEXT), REFUSED]) {
      truncateSync(path, 0)
      appendFileSync(path, written)
      watches[0].tell()
      await quiet()
    }
    expect(ats()).toEqual([AT, NEXT])
    expect(watches.map((each) => each.open)).toEqual([true])
  })

  it('cut, and longer than it was within one quiet: the line that begins before where it was read to is read whole', async () => {
    const before = statSync(path).size
    truncateSync(path, 0)
    appendFileSync(path, text(['x'.repeat(before - 400)]) + refusedAt(NEXT))
    const { size } = statSync(path)
    expect(size).toBeGreaterThan(before)
    watches[0].tell()
    await quiet()
    expect(ats()).toEqual([AT, NEXT])
    // And what comes after it is read from there on.
    disk.reads.length = 0
    appendFileSync(path, AFTER)
    watches[0].tell()
    await quiet()
    expect(disk.reads.map(({ at }) => at)).toEqual([size - 1])
  })

  it('cut as it is about to be read: what is there then is read', async () => {
    const opens = holding('open', path)
    appendFileSync(path, text(['{}']))
    watches[0].tell()
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    await opens.waits
    truncateSync(path, 0)
    appendFileSync(path, refusedAt(NEXT))
    opens.answer()
    await looked()
    expect(ats()).toEqual([AT, NEXT])
  })

  it('gone, with its folder: nothing is held or said, and it is followed again once it is back', async () => {
    rmSync(dirname(path), { recursive: true })
    watches[0].tell()
    await quiet()
    expect([open(watches), lines, vi.getTimerCount()]).toEqual([[], [], 0])
    mkdirSync(dirname(path))
    writeFileSync(path, refusedAt(NEXT))
    follow.row(row())
    await quiet()
    expect(ats()).toEqual([AT, NEXT])
    expect(open(watches)).toEqual([path])
  })

  it('deleted and made again with the same number: it is watched anew, for the old watch has ended', async () => {
    for (const stop of [AT, NEXT]) {
      disk.born = BigInt(stop)
      rmSync(other().transcriptPath!, { force: true })
      writeFileSync(other().transcriptPath!, refusedAt(stop))
      follow.row(other())
      await quiet()
    }
    expect(watches.slice(1).map((each) => each.open)).toEqual([false, true])
    expect(ats()).toEqual([AT, AT, NEXT])
  })

  it('moved away for a moment: the same file is watched again', async () => {
    const away = join(root, 'one', 'away')
    renameSync(path, away)
    watches[0].tell()
    await quiet()
    renameSync(away, path)
    follow.row(row())
    await quiet()
    expect([open(watches), ats()]).toEqual([[path], [AT]])
  })

  it('in a folder that is a link: it is watched where that leads, and anew once it leads elsewhere', async () => {
    const linked = join(root, 'linked'), leads = (to: string) => { symlinkSync(join(root, to), linked, 'junction') }
    leads('one')
    follow.row(row({ transcriptPath: join(linked, 'a.jsonl') }))
    await quiet()
    expect(open(watches)).toEqual([path])
    writeFileSync(join(root, 'two', 'a.jsonl'), refusedAt(NEXT))
    rmSync(linked)
    leads('two')
    follow.row(row({ transcriptPath: join(linked, 'a.jsonl') }))
    await quiet()
    expect([open(watches), ats()]).toEqual([[join(root, 'two', 'a.jsonl')], [AT, NEXT]])
  })

  it('a folder at its name is never read, and is said once', async () => {
    unlinkSync(path)
    mkdirSync(path)
    disk.reads.length = 0
    for (let i = 0; i < 2; i++) {
      follow.row(row())
      await quiet()
    }
    expect(disk.reads).toEqual([])
    expect(lines).toEqual(['transcript look failed · TranscriptRefused ENGINE_TRANSCRIPT_REFUSED'])
  })

  it('the row\'s new path is watched and the old one no more, and the stop copied there is not told again', async () => {
    const moved = other().transcriptPath!
    writeFileSync(moved, BEFORE + REFUSED + AFTER)
    follow.row(row({ transcriptPath: moved }))
    expect(open(watches)).toEqual([])
    watches[0].tell()
    await quiet()
    expect(open(watches)).toEqual([moved])
    expect(asked().slice(1)).toEqual([moved])
    expect(ats()).toEqual([AT])
    appendFileSync(moved, refusedAt(NEXT))
    watches[1].tell()
    await quiet()
    expect(ats()).toEqual([AT, NEXT])
  })

  it('no path for a moment, and then the same: the stop is not told again', async () => {
    follow.row(row({ transcriptPath: null }))
    expect([open(watches), vi.getTimerCount()]).toEqual([[], 0])
    follow.row(row())
    await quiet()
    expect(ats()).toEqual([AT])
    expect(open(watches)).toEqual([path])
  })
})

describe('what is never opened', () => {
  it.each<[string, Partial<AgentView>]>([
    ['on a grid, or an API connection', { grid: { baseUrl: 'http://example.invalid', model: null } }],
    ['billed by OpenRouter', { gateway: 'ori' }],
    ['of another engine', { engine: 'opencode' }],
    ['with no transcript', { transcriptPath: null }],
  ])('an agent %s, also one that was followed before', async (_, over) => {
    clock(AT)
    const watches = fakeWatches()
    writeFileSync(path, BEFORE + REFUSED)
    follow.row(row(over))
    expect(vi.getTimerCount()).toBe(0)
    follow.row(row())
    follow.row(row(over))
    await quiet()
    expect([asked(), watches, stops]).toEqual([[], [], []])
  })
})

describe('what it costs', () => {
  it('200 rows with no change read nothing', async () => {
    clock(AT)
    const watches = fakeWatches()
    const rows = Array.from({ length: 200 }, (_, i) => row({ agentId: `agent-${i}`, transcriptPath: join(root, 'one', `${i}.jsonl`) }))
    for (const each of rows) writeFileSync(each.transcriptPath!, BEFORE)
    for (const each of rows) follow.row(each)
    await quiet()
    expect([disk.reads.length, watches.length, vi.getTimerCount()]).toEqual([200, 200, 0])
    disk.asks.length = 0
    for (const each of rows) follow.row({ ...each, title: 'another' })
    await quiet()
    expect([asked('stat').length, asked('open').length, asked('read').length, watches.length]).toEqual([200, 0, 0, 200])
    // Where each is, and the folders on the way there for all of them: again after each second this takes.
    expect(asked('readlink').length).toBeLessThan(400)
  })

  it('a long transcript is read from 256 KB before its end, as it is when it gains more than that at once', async () => {
    clock(AT - MINUTE)
    const watches = fakeWatches()
    const long = text(Array.from({ length: 3000 }, () => JSON.stringify({ type: 'system', text: 'é'.repeat(100) })))
    writeFileSync(path, long + BEFORE)
    const first = statSync(path).size
    follow.row(row())
    await quiet()
    appendFileSync(path, long + BEFORE + REFUSED)
    const second = statSync(path).size
    watches[0].tell()
    await quiet()
    expect(TAIL_BYTES).toBe(256 * 1024)
    expect(disk.reads.slice(0, 2)).toEqual([first, second].map((size) => ({ path, at: size - TAIL_BYTES, bytes: TAIL_BYTES })))
    expect(stops.map(({ found }) => found)).toEqual([fiveHour])
  })

  it('one file is read at a time, and a file due twice by then once', async () => {
    clock(AT)
    const watches = fakeWatches()
    for (const at of [path, other().transcriptPath!]) writeFileSync(at, BEFORE)
    const read = holding('read', path)
    follow.row(row())
    follow.row(other())
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    await read.waits
    // Watched before it is read, so that what is written meanwhile is told.
    expect(open(watches)).toEqual([path])
    expect(asked()).toEqual([path])
    for (let i = 0; i < 2; i++) {
      follow.row(other())
      await vi.advanceTimersByTimeAsync(QUIET_MS)
    }
    read.answer()
    await looked()
    expect(asked()).toEqual([path, other().transcriptPath])
    expect(open(watches)).toEqual([path, other().transcriptPath])
  })
})

describe('a watch that ends', () => {
  let watches: FakeWatch[]
  beforeEach(() => {
    clock(AT - MINUTE)
    watches = fakeWatches()
    writeFileSync(path, BEFORE)
  })
  const starts = (): number => vi.mocked(pathToWatch).mock.calls.length
  /** The row's look still tells, and starts [more] watches. */
  const rowTells = async (more = 0): Promise<void> => {
    const started = starts()
    appendFileSync(path, REFUSED)
    follow.row(row())
    await quiet()
    expect(stops).toHaveLength(1)
    expect(starts()).toBe(started + more)
  }
  /** Then nothing is started by itself any more, and once by each look of an agent's row. */
  const sixTimes = async (): Promise<void> => {
    for (let nth = 1; nth <= 6; nth++) {
      expect(starts()).toBe(nth)
      await passed(wait(nth))
    }
    expect([starts(), open(watches), vi.getTimerCount()]).toEqual([7, [], 0])
    await rowTells(1)
    expect(vi.getTimerCount()).toBe(0)
  }

  it('by an error: it is closed, one line says so, and the row\'s looks go on', async () => {
    follow.row(row())
    await quiet()
    watches[0].fail('EPERM')
    watches[0].fail('EPERM')
    expect([open(watches), lines]).toEqual([[], ['transcript watch ended · EPERM']])
    await rowTells()
    expect(lines).toHaveLength(1)
  })

  it('by an error: the same file is watched again by itself, with what it gained meanwhile', async () => {
    follow.row(row())
    await quiet()
    watches[0].fail('EPERM')
    appendFileSync(path, REFUSED)
    await passed(wait(1))
    expect([open(watches), stops.length, vi.getTimerCount()]).toEqual([[path], 1, 0])
    appendFileSync(path, refusedAt(AT + HOUR))
    watches[1].tell()
    await quiet()
    expect(stops).toHaveLength(2)
    // It stood for a minute, so its next end is the first one again.
    await passed(MINUTE)
    watches[1].fail('EPERM')
    await passed(wait(1))
    expect([open(watches), lines]).toEqual([[path], Array(2).fill('transcript watch ended · EPERM')])
  })

  it('each time it starts: six times it is started again, said once', async () => {
    const start = vi.mocked(watch).getMockImplementation()!
    vi.mocked(watch).mockImplementation(((...args: Parameters<typeof watch>) => {
      const its = start(...args)
      queueMicrotask(() => { watches.at(-1)!.fail('EPERM') })
      return its
    }) as typeof watch)
    follow.row(row())
    await quiet()
    await sixTimes()
    expect(lines).toEqual(['transcript watch ended · EPERM'])
  })

  /** Each watch tells [event] ms after its start, and ends by an error [end] ms after it. */
  const endsAfter = (event: number, end: number): void => {
    const start = vi.mocked(watch).getMockImplementation()!
    vi.mocked(watch).mockImplementation(((...args: Parameters<typeof watch>) => {
      const its = start(...args), each = watches.at(-1)!
      setTimeout(() => { if (each.open) each.tell() }, event)
      setTimeout(() => { if (each.open) each.fail('EPERM') }, end)
      return its
    }) as typeof watch)
  }
  /** Every timer goes off, one after another, for an hour at most. */
  const anHour = async (): Promise<void> => {
    const from = Date.now()
    for (await looked(); vi.getTimerCount() && Date.now() - from < HOUR; await looked()) await vi.advanceTimersToNextTimerAsync()
  }

  it('each time, after an event that finds it standing: six times as well, said once', async () => {
    endsAfter(1, 500)
    follow.row(row())
    await anHour()
    expect([starts(), vi.getTimerCount(), lines]).toEqual([7, 0, ['transcript watch ended · EPERM']])
  })

  /** It ended six times as it was started, and the sixth try's stands. */
  const sixthStands = async (): Promise<void> => {
    follow.row(row())
    await quiet()
    for (let nth = 1; nth <= 6; nth++) {
      watches.at(-1)!.fail('EPERM')
      await passed(wait(nth))
    }
  }

  it('each time, and its six are spent: each look of a row starts it once, and an event none', async () => {
    endsAfter(1, 100)
    follow.row(row())
    await anHour()
    expect([starts(), vi.getTimerCount()]).toEqual([7, 0])
    for (let nth = 1; nth <= 3; nth++) {
      follow.row(row())
      follow.row(row())
      await anHour()
      expect([starts(), vi.getTimerCount()]).toEqual([7 + nth, 0])
    }
    expect(lines).toHaveLength(1)
  })

  it('and whose six are spent: it stands again by a row\'s look, and tells', async () => {
    const start = vi.mocked(watch).getMockImplementation()!
    vi.mocked(watch).mockImplementation(() => { throw coded('ENOSPC') })
    follow.row(row())
    await anHour()
    vi.mocked(watch).mockImplementation(start)
    follow.row(row())
    await quiet()
    expect(open(watches)).toEqual([path])
    appendFileSync(path, REFUSED)
    watches[0].tell()
    await quiet()
    expect([stops.length, vi.getTimerCount()]).toEqual([1, 0])
  })

  it('while rows come all the time: each try comes at its own time', async () => {
    follow.row(row())
    await quiet()
    for (let nth = 1; nth <= 6; nth++) {
      watches.at(-1)!.fail('EPERM')
      for (let left = wait(nth); left > 0; left -= 1_200) {
        expect(open(watches)).toEqual([])
        follow.row(row())
        await passed(1_200)
      }
      expect([starts(), open(watches)]).toEqual([nth + 1, [path]])
    }
  })

  it('and a row comes as its try waits for another file\'s look: the try starts it', async () => {
    writeFileSync(other().transcriptPath!, BEFORE)
    follow.row(row())
    follow.row(other())
    await quiet()
    watches[0].fail('EPERM')
    const stat = holding('stat', other().transcriptPath!)
    await passed(wait(1) - QUIET_MS - 1)
    follow.row(other())
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    await stat.waits
    await vi.advanceTimersByTimeAsync(1)
    follow.row(row())
    stat.answer()
    await looked()
    expect(open(watches)).toEqual([other().transcriptPath, path])
  })

  it('once it has stood for a minute, though no look came since: it has its six again, and is said again', async () => {
    await sixthStands()
    expect([open(watches), vi.getTimerCount(), lines.length]).toEqual([[path], 0, 1])
    await passed(MINUTE)
    watches.at(-1)!.fail('EPERM')
    await passed(wait(1))
    expect([open(watches), vi.getTimerCount(), lines.length]).toEqual([[path], 0, 2])
  })

  it('and a look that fails once it has stood so long is made again, though its tries were spent as it was started', async () => {
    await sixthStands()
    await passed(MINUTE)
    failing()
    appendFileSync(path, REFUSED)
    watches.at(-1)!.tell()
    await quiet()
    await passed(wait(1))
    expect([stops.length, vi.getTimerCount()]).toEqual([1, 0])
  })

  it.each<[string, () => void]>([
    ['can\'t be read', () => { failing('open') }],
    ['can\'t be watched', () => { vi.mocked(watch).mockImplementationOnce(() => { throw coded('EMFILE') }) }],
  ])('and a file that then takes its place and at first %s: its stop is told', async (_, fails) => {
    await sixthStands()
    await passed(MINUTE)
    writeFileSync(`${path}.new`, BEFORE + REFUSED)
    renameSync(`${path}.new`, path)
    fails()
    watches.at(-1)!.tell()
    await quiet()
    await passed(wait(1))
    expect([stops.length, open(watches), vi.getTimerCount(), lines]).toEqual([1, [path], 0, [expect.any(String), expect.stringContaining('EMFILE')]])
  })

  it('before it starts, with no more to be had: the same', async () => {
    vi.mocked(watch).mockImplementation(() => { throw Object.assign(new Error(`ENOSPC, watch '${path}'`), { code: 'ENOSPC' }) })
    follow.row(row())
    await quiet()
    expect(lines).toEqual(['transcript watch ended · ENOSPC'])
    await sixTimes()
    expect(lines).toHaveLength(1)
  })

  it('for a path that cannot be watched on Windows: the same, said by the one who refused it', async () => {
    vi.mocked(pathToWatch).mockReturnValue(undefined)
    follow.row(row())
    await quiet()
    await sixTimes()
    expect([watches, lines]).toEqual([[], []])
  })

  it('and then can\'t be started, in a file replaced each second after it stood for a minute: six looks in ten minutes', async () => {
    follow.row(row())
    await quiet()
    await passed(MINUTE)
    vi.mocked(pathToWatch).mockReturnValue(undefined)
    // On the Mac Studio under load (2026-12-21) a rename took 49 ms, and 600 of them outlasted the case's 30 s. Vitest
    // gave the case up but could not stop it: it went on writing and moving the clock in the 21 cases after it (#5867).
    // So the file is replaced where a look sees it, by its birth, and the disk is asked nothing each second.
    disk.slow = 50
    const before = asked().length
    watches[0].tell()
    for (let second = 0; second < 600; second++) {
      disk.born = BigInt(second)
      await passed(1_000)
    }
    // The event's, and five made again by themselves: the sixth comes 27 minutes after it.
    expect([asked().length - before, open(watches)]).toEqual([6, []])
  })

  /** [written] comes once the file was asked its size, and before the watch that look starts. */
  const asItStarts = (written: string): void => {
    vi.mocked(pathToWatch).mockImplementationOnce((at) => { appendFileSync(at, written); return at })
  }
  it('what is written as it is started again, before it stands: the stop is told', async () => {
    follow.row(row())
    await quiet()
    watches[0].fail('EPERM')
    asItStarts(REFUSED)
    await passed(wait(1))
    expect([stops.length, vi.getTimerCount()]).toEqual([1, 0])
  })

  it('what is written so in a new file that was empty: the stop is told', async () => {
    writeFileSync(path, '')
    asItStarts(BEFORE + REFUSED)
    follow.row(row())
    await quiet()
    expect([stops.length, vi.getTimerCount()]).toEqual([1, 0])
  })

  it('after it was closed: nobody is told', async () => {
    follow.row(row())
    await quiet()
    follow.close()
    watches[0].fail('EPERM')
    watches[0].tell()
    expect([lines, vi.getTimerCount()]).toEqual([[], 0])
  })
})

describe('a look that fails', () => {
  let watches: FakeWatch[]
  const looks = (): number => asked().filter((at) => at === path).length
  beforeEach(async () => {
    clock(AT - MINUTE)
    watches = fakeWatches()
    writeFileSync(path, BEFORE)
    follow.row(row())
    await quiet()
    disk.asks.length = 0
  })
  /** A refusal comes and its event is told, and nothing after it. */
  const refused = async (stop = REFUSED): Promise<void> => {
    appendFileSync(path, stop)
    watches.at(-1)!.tell()
    await quiet()
  }

  it.each(['stat', 'open', 'read'] as const)('once, at the %s: the stop is told at the look it then makes by itself', async (ask) => {
    failing(ask)
    await refused()
    await passed(wait(1) - 1)
    expect(stops).toEqual([])
    await passed(1)
    expect(stops).toEqual([{ found: fiveHour, row: row() }])
    expect([vi.getTimerCount(), lines]).toEqual([0, ['transcript look failed · EMFILE']])
  })

  it('as its disk took over 2 s: the same', async () => {
    const slow = holding('open', path)
    await refused()
    await passed(LOOK_MS)
    expect(lines).toEqual(['transcript look failed · ETIMEDOUT'])
    slow.answer()
    await looked()
    await passed(wait(1))
    expect([stops.length, vi.getTimerCount()]).toEqual([1, 0])
  })

  it('as two other disks don\'t answer, at once: the same', async () => {
    const dead = ['x', 'y'].map((name) => other({ agentId: name, transcriptPath: join(root, 'two', name) }))
    for (const each of dead) writeFileSync(each.transcriptPath!, BEFORE)
    const silent = held((_, at) => dead.some((each) => each.transcriptPath === at))
    for (const each of dead) follow.row(each)
    await quiet()
    for (const _ of dead) await passed(LOOK_MS)
    await refused()
    expect([looks(), stops]).toEqual([0, []])
    silent.answer()
    await looked()
    await passed(wait(1))
    expect(stops).toEqual([{ found: fiveHour, row: row() }])
    await passed(wait(2))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('each time: it is made again six times, four times later each, then at a row or an event alone', async () => {
    const fails = failing()
    fails.left = 9
    await refused()
    for (let nth = 1; nth <= 6; nth++) {
      await passed(wait(nth) - 1)
      expect(looks()).toBe(nth)
      await passed(1)
      expect(looks()).toBe(nth + 1)
    }
    expect([vi.getTimerCount(), lines]).toEqual([0, ['transcript look failed · EMFILE']])
    follow.row(row())
    await quiet()
    watches[0].tell()
    await quiet()
    expect([looks(), stops, vi.getTimerCount()]).toEqual([9, [], 0])
    follow.row(row())
    await quiet()
    expect(stops).toHaveLength(1)
  })

  it('is made again sooner by a row or an event, which takes none of its six, and one that succeeds begins them again once the watch stood for a minute', async () => {
    const fails = failing()
    fails.left = 4
    await refused()
    follow.row(row())
    await quiet()
    watches[0].tell()
    await quiet()
    expect(looks()).toBe(3)
    await passed(wait(1))
    expect([looks(), stops]).toEqual([4, []])
    await passed(wait(2))
    expect([looks(), stops.length, vi.getTimerCount()]).toEqual([5, 1, 0])
    await passed(MINUTE)
    fails.left = 1
    await refused(refusedAt(AT + HOUR))
    await passed(wait(1))
    expect([stops.length, lines.length]).toEqual([2, 2])
  })

  it('and then finds no file: it waits for a row, and has its six again', async () => {
    const fails = failing()
    fails.left = 2
    await refused()
    unlinkSync(path)
    await passed(wait(1))
    await passed(wait(2))
    expect([looks(), vi.getTimerCount(), open(watches)]).toEqual([3, 0, []])
    writeFileSync(path, BEFORE + REFUSED)
    fails.left = 1
    follow.row(row())
    await quiet()
    expect(stops).toEqual([])
    await passed(wait(1))
    expect(stops).toHaveLength(1)
  })

  it('and a row then finds no file: the look to be made again is not', async () => {
    failing()
    await refused()
    unlinkSync(path)
    follow.row(row())
    await quiet()
    expect([looks(), vi.getTimerCount(), open(watches)]).toEqual([2, 0, []])
  })

  it.each([['its quiet passes meanwhile', QUIET_MS], ['its quiet is not over', 0]])('while its file changes, and %s: the look that brings comes, and no other', async (_, meanwhile) => {
    let fails = (): void => {}
    const under = new Promise<void>((_resolve, reject) => { fails = () => { disk.hold = null; reject(coded('EMFILE')) } })
    disk.hold = (ask, at) => ask === 'stat' && at === path ? under : undefined
    watches[0].tell()
    await passed(QUIET_MS)
    appendFileSync(path, REFUSED)
    watches[0].tell()
    await passed(meanwhile)
    fails()
    await looked()
    await passed(QUIET_MS - meanwhile)
    expect([stops.length, vi.getTimerCount(), lines]).toEqual([1, 0, ['transcript look failed · EMFILE']])
  })
})

describe('a log that throws, or a disk that rejects with anything', () => {
  it.each<[string, unknown]>([['an error', coded('EMFILE')], ['nothing', undefined], ['null', null], ['a text', 'EMFILE']])(
    'with %s: the next agent has its turn, now and later', async (_, error) => {
      clock(AT - MINUTE)
      fakeWatches()
      const told: string[] = [], failing = createStopWatch({
        onRead: () => {},
        onAsked: () => {},
        onStop: (_found, { agentId }) => { told.push(agentId) }, log: () => { throw new Error('the log is closed') },
      })
      for (const at of [path, other().transcriptPath!]) writeFileSync(at, BEFORE + REFUSED)
      let fails = 1
      disk.hold = (ask, at) => ask === 'stat' && at === path && fails-- > 0 ? Promise.reject(error) : undefined
      failing.row(row())
      failing.row(other())
      await quiet()
      expect(told).toEqual(['agent-2'])
      await passed(wait(1))
      expect(told).toEqual(['agent-2', 'agent-1'])
      failing.close()
    })

  it('as a watch ends, or as a stop of no known type is told: nothing is thrown, and the agents are followed on', async () => {
    clock(AT - MINUTE)
    const watches = fakeWatches(), told: string[] = []
    const failing = createStopWatch({
      onRead: () => {},
      onAsked: () => {},
      onStop: ({ quota }) => { told.push(quota.kind); throw new Error() }, log: () => { throw new Error('the log is closed') },
    })
    writeFileSync(path, text(fixture('claude-unknown-type')))
    failing.row(row())
    await quiet()
    expect(told).toEqual(['usage'])
    expect(() => watches[0].fail('EPERM')).not.toThrow()
    appendFileSync(path, refusedAt(AT + HOUR))
    await passed(wait(1))
    expect(told).toEqual(['usage', 'session'])
    failing.close()
  })
})

describe('a disk that doesn\'t answer', () => {
  it.each(['stat', 'open', 'read'] as const)('at a file\'s %s: the next agent\'s stop is told, one line says it, and it is asked again once it has answered', async (ask) => {
    clock(AT - MINUTE)
    fakeWatches()
    for (const at of [path, other().transcriptPath!]) writeFileSync(at, BEFORE + REFUSED)
    const silent = holding(ask, path)
    follow.row(row())
    follow.row(other())
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    await silent.waits
    expect(stops).toEqual([])
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await looked()
    expect(stops.map((each) => each.row.agentId)).toEqual(['agent-2'])
    const times = () => asked(ask).filter((at) => at === path).length
    follow.row(row())
    await quiet()
    expect([times(), lines]).toEqual([1, ['transcript look failed · ETIMEDOUT']])
    silent.answer()
    await looked()
    expect(stops).toHaveLength(1)
    follow.row(row())
    await quiet()
    expect(stops.map((each) => each.row.agentId)).toEqual(['agent-2', 'agent-1'])
    expect(lines).toHaveLength(1)
    // One more than a minute later is another.
    await passed(MINUTE)
    holding(ask, path)
    appendFileSync(path, AFTER)
    follow.row(row())
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    await looked()
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await looked()
    expect(lines).toEqual(Array(2).fill('transcript look failed · ETIMEDOUT'))
  })

  it('for a whole account folder, reached by a link: one question waits, and an agent elsewhere is told', async () => {
    const dead = join(root, 'dead'), home = join(root, 'home')
    const there = ['x', 'y', 'z'].map((name) => {
      mkdirSync(join(dead, name), { recursive: true })
      writeFileSync(join(dead, name, 'a.jsonl'), BEFORE + REFUSED)
      return row({ agentId: name, transcriptPath: join(home, name, 'a.jsonl') })
    })
    symlinkSync(dead, home, 'junction')
    writeFileSync(path, BEFORE + REFUSED)
    clock(AT - MINUTE)
    fakeWatches()
    const below = (at: string): boolean => at === dead || at.startsWith(dead + sep), silent = held((_, at) => below(at))
    for (const each of [...there, row()]) follow.row(each)
    await quiet()
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await looked()
    expect(stops.map((each) => each.row.agentId)).toEqual(['agent-1'])
    expect(disk.asks.filter(([, at]) => below(at))).toEqual([['readlink', dead]])
    silent.answer()
    await looked()
    for (const each of there) follow.row(each)
    await quiet()
    expect(stops.map((each) => each.row.agentId)).toEqual(['agent-1', 'x', 'y', 'z'])
  })
})

describe('an end', () => {
  const ends: [string, () => void][] = [
    ['the agent\'s end', () => follow.ended('agent-1')],
    ['close', () => follow.close()],
    ['another path', () => follow.row(row({ transcriptPath: null }))],
  ]
  let watches: FakeWatch[]
  beforeEach(() => {
    clock(AT - MINUTE)
    watches = fakeWatches()
    writeFileSync(path, BEFORE + REFUSED)
  })

  it.each(ends)('%s while a failed look waits to be made again: it isn\'t', async (_, end) => {
    failing()
    follow.row(row())
    await quiet()
    expect(vi.getTimerCount()).toBe(1)
    end()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(ends)('%s leaves no watch and no timer', async (_, end) => {
    follow.row(row())
    await quiet()
    watches[0].tell()
    expect([open(watches), vi.getTimerCount()]).toEqual([[path], 1])
    end()
    expect([open(watches), vi.getTimerCount()]).toEqual([[], 0])
    const before = asked().length
    watches[0].tell()
    await quiet()
    expect([asked().length, vi.getTimerCount()]).toEqual([before, 0])
  })

  it.each(ends.flatMap(([name, end]) => (['readlink', 'stat', 'open', 'read'] as const).map((ask) => [name, ask, end] as const)))(
    '%s in the middle of a %s: no stop is told, and no watch, timer or file is left', async (_, ask, end) => {
      const under = holding(ask, path)
      follow.row(row())
      await vi.advanceTimersByTimeAsync(QUIET_MS)
      await under.waits
      end()
      under.answer()
      await looked()
      expect([stops, lines, open(watches), vi.getTimerCount()]).toEqual([[], [], [], 0])
      expect(disk.opened.map((handle) => handle.fd)).toEqual(['open', 'read'].includes(ask) ? [-1] : [])
    })

  it.each(ends)('%s while its look waits for another file\'s: it is never asked for, and the next one is', async (name, end) => {
    const first = other().transcriptPath!, third = join(root, 'two', 'c.jsonl')
    for (const at of [first, third]) writeFileSync(at, BEFORE)
    const read = holding('read', first)
    follow.row(other())
    follow.row(row())
    follow.row(row({ agentId: 'agent-3', transcriptPath: third }))
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    await read.waits
    end()
    read.answer()
    await looked()
    expect(asked()).toEqual(name === 'close' ? [first] : [first, third])
  })

  it('the agent\'s end as its stop is told leaves no watch and no timer', async () => {
    const ending = createStopWatch({ onRead: () => {}, onStop: (found, of) => { stops.push({ found, row: of }); ending.ended(of.agentId) }, onAsked: () => {}, log: () => {} })
    ending.row(row())
    await quiet()
    expect([stops.length, open(watches), vi.getTimerCount()]).toEqual([1, [], 0])
  })

  it('of an agent that is not followed is nothing', () => { expect(() => follow.ended('never')).not.toThrow() })

  it('a row that comes after close is not followed', async () => {
    follow.close()
    follow.row(row())
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a look that fails after the end is not said', async () => {
    const under = holding('stat', path)
    follow.row(row())
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    await under.waits
    follow.ended('agent-1')
    // What is there now is refused.
    unlinkSync(path)
    mkdirSync(path)
    under.answer()
    await looked()
    expect(lines).toEqual([])
  })
})

describe('with the system\'s own watch', () => {
  /** Ends once the stops of [ats] are told, and the look that told the last one is over. */
  const told = async (...ats: number[]): Promise<void> => {
    await vi.waitFor(() => expect(stops.map(({ found }) => found.at)).toEqual(ats), 15_000)
    await looked()
  }

  it('a stop is told once each: appended, in a file put in its place, after a cut, and in one deleted and made again', async () => {
    const now = Date.now(), [one, two, three, four, five, six] = [1, 2, 3, 4, 5, 6].map((each) => now + each * MINUTE)
    writeFileSync(path, BEFORE)
    follow.row(row())
    await vi.waitFor(() => expect(disk.reads).toHaveLength(1), 15_000)
    await looked()
    appendFileSync(path, refusedAt(one))
    await told(one)
    const next = join(root, 'one', 'next')
    writeFileSync(next, BEFORE + refusedAt(two))
    renameSync(next, path)
    await told(one, two)
    appendFileSync(path, refusedAt(three))
    await told(one, two, three)
    truncateSync(path, 0)
    appendFileSync(path, refusedAt(four))
    await told(one, two, three, four)
    unlinkSync(path)
    writeFileSync(path, BEFORE + refusedAt(five))
    await told(one, two, three, four, five)
    appendFileSync(path, refusedAt(six))
    await told(one, two, three, four, five, six)
    expect(lines).toEqual([])
  }, 60_000)
})
