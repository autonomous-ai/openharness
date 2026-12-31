import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HistoryEvent } from '../../../agentClient/model.js'
import { devinMessagesToEvents } from '../../../engines/devin/normalizer.js'
import { readDevinMessages } from '../../../engines/devin/reader.js'
import { hermesMessagesToEvents } from '../../../engines/hermes/normalizer.js'
import { readHermesMessages } from '../../../engines/hermes/reader.js'
import { kiloMessagesToEvents } from '../../../engines/kilo/normalizer.js'
import { readKiloMessages } from '../../../engines/kilo/reader.js'
import { openclawMessagesToEvents } from '../../../engines/openclaw/normalizer.js'
import { readOpenclawHistory } from '../../../engines/openclaw/reader.js'
import { opencodeMessagesToEvents } from '../../../engines/opencode/normalizer.js'
import { readOpencodeMessages } from '../../../engines/opencode/reader.js'
import { closeSqliteHandles } from '../../../lib/sqliteBuiltin.js'
import { sqliteReadAll } from '../../../lib/sqliteRead.js'
import { saidIn } from '../history.js'
import { openStores } from './stores.js'
import { APPS, Devin, Hermes, HOUR, NOW, Openclaw, Opencode, Opencode2, OPENCODE_2, OPENCODE_24, sample, type App } from './testing/engineApps.js'
import type { StoreConversation, StoreNews, Stores } from './types.js'

/** The conversation whose every read fails, as one on a damaged page of its store does. */
const broken = vi.hoisted(() => ({ session: '' }))
// The real reads, counted.
vi.mock('../../../lib/sqliteRead.js', async (real) => {
  const actual = await real<typeof import('../../../lib/sqliteRead.js')>()
  const read: typeof actual.sqliteReadAll = async (db, sql, params, options) => broken.session && params?.includes(broken.session)
    ? { ok: false, reason: 'transient', error: Object.assign(new Error('damaged'), { code: 'ERR_SQLITE_ERROR' }) } : actual.sqliteReadAll(db, sql, params, options)
  return { ...actual, sqliteReadAll: vi.fn(read) }
})
/** Whether the watches put on from now on tell nothing, with no error, as one can. */
const silent = vi.hoisted(() => ({ on: false }))
vi.mock('node:fs', async (real) => {
  const actual = await real<typeof import('node:fs')>()
  const watch = (path: string, options: object, heard: () => void): unknown => actual.watch(path, options, silent.on ? () => {} : heard)
  return { ...actual, watch }
})
const queries = (): number => vi.mocked(sqliteReadAll).mock.calls.length

let dir = ''
let logs: string[]
let news: StoreNews[]
let opened: Stores[]
let apps: App[]
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'own-stores-')); logs = []; news = []; opened = []; apps = [] })
afterEach(async () => {
  vi.useRealTimers()
  broken.session = ''
  silent.on = false
  for (const one of opened) await one.close()
  for (const app of apps) app.close()
  closeSqliteHandles()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const start = (bySize = false, now = (): number => NOW): Stores => {
  const stores = openStores({ told: (one) => news.push(one), log: (line) => logs.push(line), now, bySize })
  opened.push(stores)
  return stores
}
const made = <T extends App>(make: (dir: string) => T): T => { const app = make(dir); apps.push(app); app.open(); return app }
const talk = (app: App, which = 0, key = 'one'): StoreConversation => ({ key, engine: app.engine, store: app.path, session: app.sessions[which] })
/** All that was told of [key], as `<from>: <text>`. */
const told = (key = 'one'): string[] => news.filter((one) => one.key === key).flatMap((one) => one.rows).flatMap((row) => row.said).map(({ from, text }) => `${from}: ${text}`)
const rowsOf = (key = 'one'): StoreNews['rows'] => news.filter((one) => one.key === key).flatMap((one) => one.rows)
/** The question that stands, by the last news of [key]. */
const asked = (key = 'one'): string | undefined => news.filter((one) => one.key === key).at(-1)?.standing?.asked?.text
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 25_000, interval: 10 })

const WAITS = 60_000

describe.each(APPS)('%s', (_name, make) => {
  it('tells of the last day alone, then each thing as it comes, with its own time', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    app.person(one, 'Paint the shed', NOW - 30 * HOUR)
    app.says(one, 'The shed is painted.', NOW - 29 * HOUR)
    app.person(one, 'Now the fence', NOW - 2 * HOUR)
    start().follow(talk(app))
    await until(() => expect(told()).toEqual(['person: Now the fence']))
    expect(rowsOf()[0].at).toBe(new Date(NOW - 2 * HOUR).toISOString())
    app.says(one, 'The fence is painted.')
    await until(() => expect(told()).toEqual(['person: Now the fence', 'agent: The fence is painted.']))
    expect(news.at(-1)!.standing).toBeUndefined()
    expect(logs).toEqual([])
  })

  it('is read at once for whoever asks, with no watch to tell of it', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    app.person(one, 'Paint the shed')
    const stores = start(true)
    stores.follow(talk(app))
    await stores.caughtUp('one')
    expect(told()).toEqual(['person: Paint the shed'])
    app.says(one, 'The shed is painted.')
    await stores.caughtUp('one')
    expect(told()).toEqual(['person: Paint the shed', 'agent: The shed is painted.'])
    await stores.caughtUp('nobody')
  })

  it('tells a question as it opens, and its answer once', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions, QUESTION = 'Which colour?\n- Red\n- Blue'
    app.person(one, 'Paint the shed')
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(1))
    app.asks(one, 'call_1', 'Which colour?', ['Red', 'Blue'])
    await until(() => expect(asked()).toBe(QUESTION))
    expect(told()).toEqual(['person: Paint the shed', `agent: ${QUESTION}`])
    app.answers(one, 'call_1', 'Which colour?', 'Blue')
    await until(() => expect(told()).toEqual(['person: Paint the shed', `agent: ${QUESTION}`, 'person: Blue']))
    expect(asked()).toBeUndefined()
    app.says(one, 'Blue it is.')
    await until(() => expect(told()).toHaveLength(4))
    expect(rowsOf().flatMap((row) => row.said).filter((said) => said.answers)).toHaveLength(1)
  })

  it('goes on from any place it told: nothing twice, nothing lost', { timeout: WAITS }, async () => {
    const app = made(make), [one, other] = app.sessions
    const follow = async (place?: StoreConversation['place']): Promise<string[]> => {
      news = []
      const stores = start()
      stores.follow({ ...talk(app), place })
      // Read after it, in the same look.
      stores.follow(talk(app, 1, 'other'))
      await until(() => expect(told('other')).toEqual(['person: Mow the lawn']))
      stores.leave('one')
      stores.leave('other')
      return told()
    }
    const everyPlace = async (): Promise<StoreConversation['place']> => {
      const all = await follow(), places = rowsOf().map((row) => row.place), counts = rowsOf().map((row) => row.said.length), stood = asked()
      let before = 0
      for (const [index, place] of places.entries()) {
        before += counts[index]
        expect(await follow(place)).toEqual(all.slice(before))
        expect(asked()).toBe(stood)
      }
      return places.at(-1)
    }
    app.person(one, 'Plant a tree', NOW - 30 * HOUR)
    app.person(other, 'Mow the lawn')
    app.person(one, 'Paint the shed')
    app.says(one, 'With what?')
    app.person(one, 'With paint')
    app.asks(one, 'call_1', 'Which colour?', ['Red', 'Blue'])
    const open = await everyPlace()
    app.answers(one, 'call_1', 'Which colour?', 'Blue')
    app.says(one, 'Blue it is.')
    await everyPlace()
    // From the place kept while the question stood.
    expect(await follow(open)).toEqual(['person: Blue', 'agent: Blue it is.'])
  })

  it('has two conversations of one store apart, and goes on with one when the other is left', { timeout: WAITS }, async () => {
    const app = made(make), [one, two] = app.sessions, stores = start()
    app.person(one, 'Paint the shed')
    app.person(two, 'Mow the lawn')
    stores.follow(talk(app))
    stores.follow(talk(app, 1, 'two'))
    await until(() => expect([told(), told('two')]).toEqual([['person: Paint the shed'], ['person: Mow the lawn']]))
    stores.leave('one')
    app.says(one, 'The shed is painted.')
    app.says(two, 'The lawn is mown.')
    await until(() => expect(told('two')).toEqual(['person: Mow the lawn', 'agent: The lawn is mown.']))
    expect(told()).toEqual(['person: Paint the shed'])
  })

  it('reads a store that is made later', { timeout: WAITS }, async () => {
    const app = make(dir)
    start().follow(talk(app))
    apps.push(app)
    app.open()
    app.person(app.sessions[0], 'Paint the shed')
    await until(() => expect(told()).toEqual(['person: Paint the shed']))
    expect(logs).toEqual([])
  })

  it('hears a store whose -wal went away and came again', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    app.person(one, 'Paint the shed')
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(1))
    // The last to close a store writes it whole and takes the -wal away: only with no reader's handle open.
    closeSqliteHandles()
    app.close()
    expect(existsSync(`${app.path}-wal`)).toBe(false)
    app.open()
    app.says(one, 'The shed is painted.')
    await until(() => expect(told()).toEqual(['person: Paint the shed', 'agent: The shed is painted.']))
  })

  it.skipIf(!process.getuid)('asks nothing of a store of another user, and says so once', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    app.person(one, 'Paint the shed')
    vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
    const stores = start(), before = queries()
    stores.follow(talk(app))
    await stores.caughtUp('one')
    app.says(one, 'The shed is painted.')
    await stores.caughtUp('one')
    expect([news, queries(), logs]).toEqual([[], before, [`${app.engine} store is another user's · it is not read`]])
  })

  it('asks a locked store again after 1 s, then 2, then 4, and says so once', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    app.person(one, 'Paint the shed')
    app.close()
    app.open()
    app.sql('PRAGMA locking_mode = EXCLUSIVE')
    app.says(one, 'The shed is painted.')
    vi.useFakeTimers()
    start(true).follow(talk(app))
    const tries: number[] = []
    for (let second = 0; second < 8; second++) {
      const before = queries()
      await vi.advanceTimersByTimeAsync(second ? 1_000 : 500)
      if (queries() > before) tries.push(second)
    }
    expect(tries).toEqual([0, 1, 3, 7])
    expect(logs).toEqual([expect.stringMatching(new RegExp(`^${app.engine} store did not answer · [A-Za-z_ ]+$`))])
    expect(news).toEqual([])
    app.close()
    await vi.advanceTimersByTimeAsync(8_500)
    expect(told()).toEqual(['person: Paint the shed', 'agent: The shed is painted.'])
    expect(logs.slice(1)).toEqual([`${app.engine} store answers again`])
  })

  // The place of each thing told before is gone on from too, as after a restart.
  it.each<[string, (app: App, older: string) => void]>([
    ['an older copy put in its place', (app, older) => {
      // Its -wal goes with it, once the last to have it open closes it.
      closeSqliteHandles()
      app.close()
      renameSync(older, app.path)
      app.open()
    }],
    ['itself, begun again', (app) => app.clear()],
  ])('goes on in %s: nothing twice, nothing lost', { timeout: WAITS }, async (_what, replace) => {
    const app = made(make), [one] = app.sessions, stores = start(), older = join(dir, 'older')
    app.person(one, 'Paint the shed')
    app.sql(`VACUUM INTO '${older}'`)
    stores.follow(talk(app))
    await until(() => expect(told()).toHaveLength(1))
    app.says(one, 'The shed is painted.')
    app.person(one, 'And the door')
    await until(() => expect(told()).toHaveLength(3))
    const places = rowsOf().map((row) => row.place)
    replace(app, older)
    // It has a lower number than the last one told, or the same.
    app.person(one, 'Now the fence')
    await until(() => expect(told().at(-1)).toBe('person: Now the fence'))
    app.says(one, 'The fence is painted.')
    await until(() => expect(told().at(-1)).toBe('agent: The fence is painted.'))
    expect(told()).toHaveLength(5)
    for (const [index, place] of [...places, rowsOf()[3].place].entries()) {
      const key = `from ${index}`
      stores.follow({ ...talk(app), key, place })
      await until(() => expect(told(key).at(-1)).toBe('agent: The fence is painted.'))
      expect(told(key)).toEqual(['person: Now the fence', 'agent: The fence is painted.'].slice(index === 3 ? 1 : 0))
    }
    expect(logs).toEqual([])
  })

  it('goes on with the others while one conversation can not be read', { timeout: WAITS }, async () => {
    const app = made(make), [one, two] = app.sessions, stores = start(true)
    app.person(one, 'Paint the shed')
    app.person(two, 'Mow the lawn')
    broken.session = one
    vi.useFakeTimers()
    stores.follow(talk(app))
    stores.follow(talk(app, 1, 'two'))
    const isOf = (session: string) => ([, , params]: Parameters<typeof sqliteReadAll>): boolean => Boolean(params?.includes(session))
    const count = (session: string): number => vi.mocked(sqliteReadAll).mock.calls.filter(isOf(session)).length
    const tries: number[] = []
    for (let second = 0; second < 8; second++) {
      const before = count(one)
      await vi.advanceTimersByTimeAsync(second ? 1_000 : 500)
      if (count(one) > before) tries.push(second)
    }
    expect(told('two')).toEqual(['person: Mow the lawn'])
    expect(tries).toEqual([0, 1, 3, 7])
    // Its own next try is 8 s away.
    const before = count(one)
    app.says(two, 'The lawn is mown.')
    await vi.advanceTimersByTimeAsync(1_100)
    expect(told('two')).toEqual(['person: Mow the lawn', 'agent: The lawn is mown.'])
    expect(count(one)).toBe(before)
    expect(logs).toEqual([expect.stringMatching(new RegExp(`^${app.engine} · one conversation did not answer · [A-Za-z_ ]+$`))])
    broken.session = ''
    await vi.advanceTimersByTimeAsync(8_000)
    expect(told()).toEqual(['person: Paint the shed'])
    expect(logs.slice(1)).toEqual([`${app.engine} · one conversation answers again`])
    const after = queries()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(queries()).toBe(after)
  })

  it('by size: finds each write within some seconds, and runs no query while nothing changes', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    app.person(one, 'Paint the shed')
    vi.useFakeTimers()
    start(true).follow(talk(app))
    await vi.advanceTimersByTimeAsync(100)
    expect(told()).toHaveLength(1)
    app.says(one, 'The shed is painted.')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(told()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(told()).toHaveLength(2)
    const before = queries()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(queries()).toBe(before)
    app.person(one, 'And the door')
    await vi.advanceTimersByTimeAsync(4_100)
    expect(told()).toHaveLength(3)
  })

  it('by size: is read at once where a turn is over', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions, stores = start(true)
    app.person(one, 'Paint the shed')
    const its = talk(app)
    stores.follow(its)
    await until(() => expect(told()).toHaveLength(1))
    app.says(one, 'It is painted.')
    const at = performance.now()
    await stores.caughtUp(its.key)
    expect(told()).toHaveLength(2)
    expect(performance.now() - at).toBeLessThan(1_000)
  })

  it('asks only the conversation that changed, of ten', { timeout: WAITS }, async () => {
    const app = made(make), [one, idle] = app.sessions, stores = start(true)
    app.person(one, 'Paint the shed')
    app.person(idle, 'Mow the lawn')
    vi.useFakeTimers()
    stores.follow(talk(app))
    for (let count = 1; count < 10; count++) stores.follow(talk(app, 1, `idle ${count}`))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(told('idle 9')).toHaveLength(1)
    // The first may still have to learn the store's tables.
    app.says(one, 'With what?')
    await vi.advanceTimersByTimeAsync(4_100)
    const before = queries()
    app.says(one, 'With paint?')
    await vi.advanceTimersByTimeAsync(4_100)
    expect(told()).toHaveLength(3)
    expect(queries() - before).toBeLessThanOrEqual(6)
  })

  it('is read 4 times a second at most while it is written to', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    app.person(one, 'Paint the shed')
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(1))
    const before = queries(), began = performance.now()
    for (let count = 0; count < 40; count++) {
      app.says(one, `Wall ${count} is painted.`)
      await new Promise((next) => setTimeout(next, 25))
    }
    await until(() => expect(told()).toHaveLength(41))
    // One look more, that was due as it began, and one that began as it ended.
    const looks = (performance.now() - began) / 250 + 2
    expect(queries() - before).toBeLessThanOrEqual(looks * 6)
  })

  it('looks at a store whose watch went silent every 10 s, with no query unless it changed', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    app.person(one, 'Paint the shed')
    vi.useFakeTimers()
    silent.on = true
    start().follow(talk(app))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(told()).toHaveLength(1)
    const before = queries()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(queries()).toBe(before)
    app.says(one, 'The shed is painted.')
    await vi.advanceTimersByTimeAsync(10_300)
    expect(told()).toEqual(['person: Paint the shed', 'agent: The shed is painted.'])
    expect(logs).toEqual([])
  })

  it('runs no query for a change beside the store', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions, stores = start()
    app.person(one, 'Paint the shed')
    stores.follow(talk(app))
    await until(() => expect(told()).toHaveLength(1))
    const before = queries()
    // Heard by the watches of the folder, of the store and of its -wal: none of its words changed.
    writeFileSync(`${app.path}-notes`, 'beside it')
    for (const path of [app.path, `${app.path}-wal`]) for (const mode of [0o600, 0o644]) chmodSync(path, mode)
    // A store read from its first look to its news: longer than this one waits before it looks at a change.
    mkdirSync(join(dir, 'sign'))
    const sign = made(() => new Hermes(join(dir, 'sign')))
    sign.person(sign.sessions[0], 'Look')
    stores.follow(talk(sign, 0, 'sign'))
    await until(() => expect(told('sign')).toHaveLength(1))
    expect(vi.mocked(sqliteReadAll).mock.calls.slice(before).filter(([path]) => path === app.path)).toEqual([])
  })

  it('says nothing of a conversation, a path or an id in the log', { timeout: WAITS }, async () => {
    const said: string[] = []
    for (const level of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation((...args) => { said.push(args.join(' ')) })
    writeFileSync(make(dir).path, 'no store at all, though it is as long as the head of one would have to be '.repeat(20))
    const app = make(dir)
    vi.useFakeTimers()
    start(true).follow(talk(app))
    await vi.advanceTimersByTimeAsync(200_000)
    expect(logs).toHaveLength(1)
    for (const line of [...logs, ...said]) for (const word of [dir, app.path, 'no store', app.sessions[0], app.sessions[0].slice(0, 8)]) expect(line).not.toContain(word)
  })
})

describe.each<[string, (dir: string) => Opencode]>([['OpenCode', (at) => new Opencode(at)], ['Kilo', (at) => new Opencode(at, 'kilo')]])('%s, whose rows are filled in', (_name, make) => {
  it('tells words once they are whole, and never passes the message they are in', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions, at = NOW - HOUR
    app.person(one, 'Paint the shed')
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(1))
    const message = app.message(one, 'assistant', at + 5_000), first = app.part(message, one, at + 5_000, { type: 'text', text: 'I will', time: { start: at + 5_000 } })
    app.person(app.sessions[1], 'a sign that the half was there to be read')
    opened[0].follow(talk(app, 1, 'two'))
    await until(() => expect(told('two')).toHaveLength(1))
    expect(told()).toHaveLength(1)
    app.fill(first, { type: 'text', text: 'I will look first.', time: { start: at + 5_000, end: at + 6_000 } })
    const call = app.part(message, one, at + 6_100, { type: 'tool', tool: 'bash', state: { status: 'running', input: { command: 'ls' }, time: { start: at + 6_100 } } })
    await until(() => expect(news.filter((news) => news.key === 'one').at(-1)?.standing?.call).toContain('ls'))
    expect(told()).toEqual(['person: Paint the shed', 'agent: I will look first.'])
    expect(rowsOf().some((row) => row.hasCalled && row.said.length === 0)).toBe(true)
    expect(rowsOf()[1].at).toBe(new Date(at + 6_000).toISOString())
    const place = rowsOf()[1].place
    app.fill(call, { type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'a.txt', time: { start: at + 6_100, end: at + 7_000 } } })
    const last = app.part(message, one, at + 7_000, { type: 'text', text: '' })
    app.fill(last, { type: 'text', text: 'One wall is wet.' })
    app.over(message, one, at + 8_000)
    await until(() => expect(told()).toEqual(['person: Paint the shed', 'agent: I will look first.', 'agent: One wall is wet.']))
    // The place of the first words is before the message, and knows they were told.
    news = []
    start().follow({ ...talk(app), key: 'again', place })
    await until(() => expect(told('again')).toEqual(['agent: One wall is wet.']))
  })

  it('tells a prompt of several parts whole, once, though it is read between their writes', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    vi.useFakeTimers({ now: NOW })
    start(true, Date.now).follow(talk(app))
    // Just before the next look.
    await vi.advanceTimersByTimeAsync(3_900)
    // Its row has the time it was begun: its files were read before it was written.
    const message = app.message(one, 'user', NOW - 5_000)
    app.part(message, one, Date.now(), { type: 'text', text: 'Paint the shed' })
    const before = queries()
    await vi.advanceTimersByTimeAsync(260)
    expect(queries()).toBeGreaterThan(before)
    app.part(message, one, Date.now(), { type: 'text', text: 'and the door' })
    await vi.advanceTimersByTimeAsync(4_100)
    expect(told()).toEqual(['person: Paint the shed\nand the door'])
    const after = queries()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(queries()).toBe(after)
    // The agent begins its step once the prompt is all there. By this clock the prompt stays as young as it is.
    const two = app.sessions[1]
    app.person(two, 'Mow the lawn', NOW)
    app.message(two, 'assistant', NOW)
    start(true).follow(talk(app, 1, 'two'))
    await vi.advanceTimersByTimeAsync(100)
    expect(told('two')).toEqual(['person: Mow the lawn'])
  })

  it('goes past a step that broke off, once the next one begins', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    app.part(app.message(one, 'assistant', NOW - HOUR), one, NOW - HOUR, { type: 'text', text: 'I was cut' })
    app.asks(one, 'call_1', 'Which colour?', ['Red'])
    app.person(one, 'Go on')
    const lone = app.message(one, 'user', NOW - 100)
    start().follow(talk(app))
    await until(() => expect(asked()).toContain('Which colour?'))
    app.part(lone, one, NOW - 100, { type: 'text', text: 'Please' })
    app.says(one, 'I go on.', NOW - 50)
    await until(() => expect(told()).toEqual(['agent: I was cut', 'agent: Which colour?\n- Red', 'person: Go on', 'person: Please', 'agent: I go on.']))
    expect(asked()).toBeUndefined()
    expect(JSON.parse((rowsOf().at(-1)!.place as { c: string }).c)).not.toHaveProperty('d')
  })
})

describe('OpenCode', () => {
  it('goes on where OpenCode 2 took a conversation over', { timeout: WAITS }, async () => {
    const app = made((at) => new Opencode(at)), [one] = app.sessions
    app.person(one, 'Paint the shed')
    app.says(one, 'The shed is painted.')
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(2))
    app.sql(`BEGIN; ${OPENCODE_2} INSERT INTO session_message SELECT id, session_id, 'user', 1, time_created, 0, '{"text":"Paint the shed"}' FROM message WHERE id = 'msg_0001';
      INSERT INTO session_message VALUES ('msg_9001', '${one}', 'user', 2, ${NOW - 1_000}, 0, '{"text":"And the door"}'); COMMIT;`)
    await until(() => expect(told()).toEqual(['person: Paint the shed', 'agent: The shed is painted.', 'person: And the door']))
  })

  it('reads a step of 2.4 from its parts', { timeout: WAITS }, async () => {
    const app = made((at) => new Opencode2(at)), [one] = app.sessions
    app.sql(OPENCODE_24)
    app.person(one, 'Paint the shed')
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(1))
    app.sql('BEGIN')
    const step = app.row(one, 'assistant', NOW - 1_000, { content: [], finish: 'stop' })
    app.run("INSERT INTO session_part VALUES (?, ?, 0, 'text', NULL, 1, 1, ?)", step, one, JSON.stringify({ type: 'text', text: 'The shed is painted.' }))
    app.sql('COMMIT')
    await until(() => expect(told()).toEqual(['person: Paint the shed', 'agent: The shed is painted.']))
  })

  it('misses no answer when an upgrade to 2.4 adds the parts to a store it reads', { timeout: WAITS }, async () => {
    const app = made((at) => new Opencode2(at)), [one] = app.sessions
    app.person(one, 'Paint the shed')
    app.says(one, 'With what?')
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(2))
    app.sql(OPENCODE_24)
    app.person(one, 'With paint')
    app.sql('BEGIN')
    const step = app.row(one, 'assistant', NOW - 1_000, { content: [], finish: 'stop' })
    app.run("INSERT INTO session_part VALUES (?, ?, 0, 'text', NULL, 1, 1, ?)", step, one, JSON.stringify({ type: 'text', text: 'The shed is painted.' }))
    app.row(one, 'idle', NOW - 1_000, { outcome: 'succeeded' })
    app.sql('COMMIT')
    await until(() => expect(told().slice(2)).toEqual(['person: With paint', 'agent: The shed is painted.']))
  })

  it('goes on in the first tables, when a store of before OpenCode 2 is put back', { timeout: WAITS }, async () => {
    const app = made((at) => new Opencode(at)), [one] = app.sessions
    app.person(one, 'Paint the shed')
    app.sql(`${OPENCODE_2} INSERT INTO session_message VALUES ('msg_9001', '${one}', 'user', 2, ${NOW - 2_000}, 0, '{"text":"And the door"}')`)
    start().follow(talk(app))
    await until(() => expect(told()).toEqual(['person: And the door']))
    app.sql('DROP TABLE session_message')
    app.person(one, 'Now the fence', NOW - 1_000)
    await until(() => expect(told()).toEqual(['person: And the door', 'person: Now the fence']))
  })
})

describe.each<[string, (dir: string) => App, (db: string, session: string) => Promise<HistoryEvent[]>]>([
  ['OpenCode', (at) => new Opencode(at), async (db, session) => opencodeMessagesToEvents(await readOpencodeMessages(db, session))],
  ['OpenCode 2', (at) => new Opencode2(at), async (db, session) => opencodeMessagesToEvents(await readOpencodeMessages(db, session))],
  ['Kilo', (at) => new Opencode(at, 'kilo'), async (db, session) => kiloMessagesToEvents(await readKiloMessages(db, session))],
  ['Hermes', (at) => new Hermes(at), async (db, session) => hermesMessagesToEvents(await readHermesMessages(db, session))],
  ['Devin', (at) => new Devin(at), async (db, session) => devinMessagesToEvents(await readDevinMessages(db, session))],
])('%s: its own reader', (_name, make, history) => {
  it('has the conversation as it is told here', { timeout: WAITS }, async () => {
    const app = made(make), [one] = app.sessions
    app.person(one, 'Paint the shed')
    app.says(one, 'With what?')
    app.asks(one, 'call_1', 'Which colour?', ['Red', 'Blue'])
    app.answers(one, 'call_1', 'Which colour?', 'Blue')
    app.says(one, 'Blue it is.')
    const { said } = saidIn(await history(app.path, one), NOW)
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(5))
    expect(rowsOf().flatMap((row) => row.said).map(({ from, text, answers }) => ({ from, text, answers })))
      .toEqual(said.filter(({ from }) => from !== 'tool').map(({ from, text, answers }) => ({ from, text, answers })))
  })
})

describe('Hermes', () => {
  it('has calls made at once answered in another order, and tells what stands', { timeout: WAITS }, async () => {
    const app = made((at) => new Hermes(at)), [one] = app.sessions
    start().follow(talk(app))
    app.calls(one, [['call_1', 'clarify', { question: 'Which colour?', choices: ['Red'] }], ['call_2', 'terminal', { command: 'ls' }]])
    await until(() => expect(news.at(-1)?.standing?.id).toBe('call_2'))
    app.result(one, 'call_2', 'terminal', { output: 'a.txt', exit_code: 0 })
    await until(() => expect(asked()).toContain('Which colour?'))
    app.result(one, 'call_1', 'clarify', { user_response: 'Red' })
    await until(() => expect(told()).toEqual(['agent: Which colour?\n- Red', 'person: Red']))
    expect(news.at(-1)!.standing).toBeUndefined()
  })

  it('gives up a call that was never answered, once the agent answers the next message', { timeout: WAITS }, async () => {
    const app = made((at) => new Hermes(at)), [one] = app.sessions
    app.asks(one, 'call_1', 'Which colour?', ['Red'])
    app.person(one, 'Never mind')
    app.says(one, 'As you wish.')
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(3))
    expect(news.at(-1)!.standing).toBeUndefined()
    expect(rowsOf().map((row) => JSON.stringify(row.place).includes('from'))).toEqual([true, true, false])
  })

  it('has a sub-agent it started stand only until Hermes took it', { timeout: WAITS }, async () => {
    const app = made((at) => new Hermes(at)), [one] = app.sessions
    start().follow(talk(app))
    app.calls(one, [['call_1', 'delegate_task', { tasks: [{ goal: 'Count' }, { goal: 'Sort' }] }]])
    await until(() => expect(news.at(-1)?.standing?.id).toBe('call_1#1'))
    app.result(one, 'call_1', 'delegate_task', { status: 'dispatched', mode: 'background', delegation_id: 'deleg_1' })
    await until(() => expect(news.at(-1)!.standing).toBeUndefined())
  })

  it('reads the conversation it goes on in as one of its own', { timeout: WAITS }, async () => {
    const app = made((at) => new Hermes(at)), [one, next] = app.sessions, stores = start()
    app.person(one, 'Paint the shed')
    stores.follow(talk(app))
    await until(() => expect(told()).toHaveLength(1))
    app.sql(`UPDATE sessions SET parent_session_id = '${one}' WHERE id = '${next}'`)
    app.says(next, 'The shed is painted.')
    stores.follow({ ...talk(app, 1), key: 'one' })
    await until(() => expect(told()).toEqual(['person: Paint the shed', 'agent: The shed is painted.']))
  })

  it('knows an answer to a question told before the store was made anew, its rows numbered again', { timeout: WAITS }, async () => {
    const app = made((at) => new Hermes(at)), [one] = app.sessions, stores = start()
    app.person(one, 'Paint the shed')
    app.says(one, 'With what?')
    app.asks(one, 'call_1', 'Which colour?', ['Red'])
    stores.follow(talk(app))
    await until(() => expect(told()).toHaveLength(3))
    const { place } = rowsOf()[2]
    app.sql('BEGIN; DELETE FROM messages WHERE id = 1; UPDATE messages SET id = id - 1; COMMIT')
    app.answers(one, 'call_1', 'Which colour?', 'Red')
    await until(() => expect(told()).toHaveLength(4))
    expect(told().at(-1)).toBe('person: Red')
    expect(asked()).toBeUndefined()
    stores.follow({ ...talk(app), key: 'again', place })
    await until(() => expect(told('again')).toEqual(['person: Red']))
  })

  it('keeps 64 open calls at most, the oldest dropped', { timeout: WAITS }, async () => {
    const app = made((at) => new Hermes(at)), [one] = app.sessions
    app.sql('BEGIN')
    for (let count = 0; count < 70; count++) app.asks(one, `call_${count}`, `Colour ${count}?`, [])
    app.answers(one, 'call_0', 'Colour 0?', 'Red')
    app.answers(one, 'call_69', 'Colour 69?', 'Blue')
    app.sql('COMMIT')
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(71))
    expect(told().at(-1)).toBe('person: Blue')
    expect(JSON.parse((rowsOf().at(-1)!.place as { c: string }).c)).toMatchObject({ at: 72, from: 6 })
  })

  it('reads 32 MB at most to catch up, the newest, and says how many it left out', { timeout: WAITS }, async () => {
    const app = made((at) => new Hermes(at)), [one] = app.sessions
    for (const text of ['one', 'two', 'three', 'four', 'five']) app.says(one, `${text} ${'x'.repeat(9 * 1024 * 1024)}`)
    start().follow(talk(app))
    await until(() => expect(told().map((text) => text.slice(0, 12))).toEqual(['agent: three', 'agent: four ', 'agent: five ']))
    expect(logs).toEqual(['hermes · 2 rows left out: too much to read'])
  })

  it.each<[string, (dir: string) => App]>([['OpenCode', (at) => new Opencode(at)], ['Hermes', (at) => new Hermes(at)], ['Devin', (at) => new Devin(at)], ['OpenClaw', (at) => new Openclaw(at)]])(
    '%s: at first no more than is asked for, or only what comes, and then all of it', { timeout: WAITS }, async (_name, make) => {
      const app = made(make), [one] = app.sessions, long = 'x'.repeat(900_000)
      app.person(one, 'Paint the shed')
      for (const text of ['one', 'two', 'three']) app.says(one, `${text} ${long}`)
      const stores = start()
      stores.follow({ ...talk(app), first: { most: 2_000_000 } })
      stores.follow({ ...talk(app), key: 'later', first: { most: 64_000, since: Date.now() + 60_000 } })
      await until(() => expect(told().map((text) => text.slice(0, 11))).toEqual(['agent: two ', 'agent: thre']))
      expect(told('later')).toEqual([])
    })
})

describe.each<[string, (dir: string) => App, string]>([
  ['OpenCode', (at) => new Opencode(at), "UPDATE part SET data = json_object('type', 'text', 'text', hex(zeroblob(17000000))) WHERE id = 'prt_0006'"],
  ['OpenCode 2', (at) => new Opencode2(at), "UPDATE session_message SET data = json_object('text', hex(zeroblob(17000000))) WHERE id = 'msg_0003'"],
  ['Hermes', (at) => new Hermes(at), 'UPDATE messages SET content = hex(zeroblob(17000000)) WHERE id = 3'],
  ['Devin', (at) => new Devin(at), "UPDATE message_nodes SET chat_message = json_set(chat_message, '$.content', hex(zeroblob(17000000))) WHERE row_id = 3"],
  ['OpenClaw', (at) => new Openclaw(at), "UPDATE transcript_events SET event_json = json_set(event_json, '$.message.content', hex(zeroblob(17000000))) WHERE seq = 2"],
])('%s: a row past what an engine\'s reader reads', (_name, make, grow) => {
  it('is the only one left out, with a count in the log and no id', { timeout: WAITS }, async () => {
    const lines: string[] = []
    vi.spyOn(console, 'error').mockImplementation((line) => { lines.push(String(line)) })
    const app = made(make), [one] = app.sessions
    app.person(one, 'Paint the shed')
    start().follow(talk(app))
    await until(() => expect(told()).toHaveLength(1))
    // All in one look: nothing here waits between the writes.
    app.person(one, 'And the door')
    app.person(one, 'endless')
    app.sql(grow)
    app.says(one, 'The shed is painted.')
    await until(() => expect(told()).toEqual(['person: Paint the shed', 'person: And the door', 'agent: The shed is painted.']))
    app.person(one, 'Now the fence')
    await until(() => expect(told()).toHaveLength(4))
    expect(logs).toEqual([`${app.engine} · 1 rows left out: too much to read`])
    expect(lines).toEqual([])
  })
})

describe('Devin', () => {
  it('tells a message written again once, also when it starts in between', { timeout: WAITS }, async () => {
    const app = made((at) => new Devin(at)), [one] = app.sessions, stores = start()
    app.row(one, { role: 'system', content: 'You are made up' }, NOW - 40 * HOUR)
    app.person(one, 'Plant a tree', NOW - 40 * HOUR)
    app.person(one, 'Paint the shed')
    app.says(one, 'With what?')
    app.again(one)
    stores.follow(talk(app))
    await until(() => expect(told()).toEqual(['person: Paint the shed', 'agent: With what?']))
    const { place } = rowsOf()[0]
    app.again(one)
    app.person(one, 'With paint')
    await until(() => expect(told()).toHaveLength(3))
    stores.follow({ ...talk(app), key: 'again', place })
    await until(() => expect(told('again')).toEqual(['agent: With what?', 'person: With paint']))
  })
})

describe('OpenClaw', () => {
  const SCENARIOS: Array<[string, string]> = [['tool', 'agent:main:tool'], ['multi-tool', 'agent:main:multi-tool'], ['main-heartbeat', 'agent:main:main'],
    ['reset', 'agent:main:reset'], ['abort', 'agent:main:abort'], ['fail', 'agent:main:fail'], ['rewind', 'agent:main:rewind'], ['approval', 'agent:main:approval']]
  /** The recorded store, and what its whole-history reader says of the conversation, without its calls. */
  async function recorded(scenario: string, session: string): Promise<{ app: Openclaw; whole: string[] }> {
    const app = made((at) => new Openclaw(at))
    app.sql(sample(scenario))
    const { said } = saidIn(openclawMessagesToEvents(await readOpenclawHistory(app.path, session)), NOW)
    return { app, whole: said.filter(({ from }) => from !== 'tool').map(({ from, text }) => `${from}: ${text}`) }
  }

  // A window that began before the last day is read on from there, a younger one whole, with those before it.
  it.each([...SCENARIOS.map((one) => [...one, 'young'] as const), ...SCENARIOS.filter(([name]) => name !== 'rewind').map((one) => [...one, 'old'] as const)])('reads the recorded %s (%s, a window that is %s) row by row as its whole history has it', { timeout: WAITS }, async (scenario, session, age) => {
    const { app, whole } = await recorded(scenario, session)
    expect(whole.length).toBeGreaterThan(0)
    // The last window's rows, taken out and put back one by one, a new start at each.
    app.sql(`CREATE TABLE held_events AS SELECT * FROM transcript_events; CREATE TABLE held_active AS SELECT * FROM session_transcript_active_events;`)
    const window = `(SELECT current_session_id FROM session_nodes WHERE session_key = '${session}')`
    app.sql(`DELETE FROM session_transcript_active_events WHERE session_id = ${window}; DELETE FROM transcript_events WHERE session_id = ${window} AND seq > 0`)
    if (age === 'old') app.sql(`UPDATE transcript_events SET created_at = ${NOW - 30 * HOUR} WHERE session_id = ${window}`)
    let place: StoreConversation['place']
    const all: string[] = []
    vi.useFakeTimers()
    // A rewind's window has the rows it copied, up to the 12th, from its start.
    for (let from = 1, seq = scenario === 'rewind' ? 12 : 1; seq <= 20; from = ++seq) {
      app.sql(`BEGIN; INSERT INTO transcript_events SELECT * FROM held_events WHERE session_id = ${window} AND seq BETWEEN ${from} AND ${seq};
        INSERT INTO session_transcript_active_events SELECT * FROM held_active WHERE session_id = ${window} AND event_seq BETWEEN ${from} AND ${seq}; COMMIT;`)
      news = []
      const stores = start(true)
      stores.follow({ key: 'one', engine: 'openclaw', store: app.path, session, place })
      await vi.advanceTimersByTimeAsync(100)
      stores.leave('one')
      all.push(...told())
      place = rowsOf().at(-1)?.place ?? place
    }
    expect(all).toEqual(whole)
  })

  it('tells nothing again when a rewind copies the conversation into a new window, a part at a time, also with a new start', { timeout: WAITS }, async () => {
    const app = made((at) => new Openclaw(at)), [one] = app.sessions, stores = start()
    const first = app.window(one)
    app.person(one, 'Paint the shed')
    app.says(one, 'The shed is painted.')
    app.person(one, 'Paint it red')
    stores.follow(talk(app))
    await until(() => expect(told()).toHaveLength(3))
    const places = rowsOf().map((row) => row.place)
    const second = app.window(one, first)
    app.sql(`BEGIN; INSERT INTO transcript_events SELECT '${second}', seq, event_json, created_at, event_zstd, event_utf8_bytes, navigation_json, navigation_type, navigation_custom_type,
      navigation_display, message_role, navigation_last_type, navigation_last_custom_type, navigation_valid FROM transcript_events WHERE session_id = '${first}' AND seq < 2;
      INSERT INTO session_transcript_active_events (session_id, active_position, event_seq) VALUES ('${second}', 0, 0), ('${second}', 1, 1); COMMIT;`)
    app.sql(`INSERT INTO transcript_events (session_id, seq, event_json, created_at) VALUES ('${second}', 2, '${JSON.stringify({ type: 'message', id: 'event-new',
      timestamp: new Date(NOW - 1_000).toISOString(), message: { role: 'user', content: 'Paint it blue' } })}', ${NOW - 1_000});
      INSERT INTO session_transcript_active_events (session_id, active_position, event_seq) VALUES ('${second}', 2, 2)`)
    await until(() => expect(told().at(-1)).toBe('person: Paint it blue'))
    expect(told()).toHaveLength(4)
    for (const [index, place] of places.entries()) {
      stores.follow({ ...talk(app), key: `from ${index}`, place })
      await until(() => expect(told(`from ${index}`).at(-1)).toBe('person: Paint it blue'))
    }
    // The third place is of words the rewind took back.
    expect(places.map((_place, index) => told(`from ${index}`))).toEqual([['agent: The shed is painted.', 'person: Paint it blue'], ['person: Paint it blue'], ['person: Paint it blue']])
  })
})

describe('OpenClaw, read whole', () => {
  it('leaves out a row that is broken or too big, with a count in the log and nothing made from an id', { timeout: WAITS }, async () => {
    const lines: string[] = []
    vi.spyOn(console, 'error').mockImplementation((line) => { lines.push(String(line)) })
    const app = made((at) => new Openclaw(at)), [one] = app.sessions
    for (const text of ['Paint the shed', 'endless', 'broken', 'broken too', 'And the door']) app.person(one, text)
    app.sql(`UPDATE transcript_events SET event_json = json_set(event_json, '$.message.content', hex(zeroblob(17000000))) WHERE seq = 1;
      UPDATE transcript_events SET event_json = '{"id": "ev' WHERE seq = 2;
      UPDATE transcript_events SET event_json = NULL, event_zstd = x'00', event_utf8_bytes = 1, navigation_json = '${JSON.stringify({ version: 1, report: { kind: 'canonical' },
        navigation: {}, reset: {}, model: {}, modelBytes: 0, modelWithoutCheckpointBytes: 0, withoutCustomDataBytes: 0 })}' WHERE seq = 3`)
    start().follow(talk(app))
    await until(() => expect(told()).toEqual(['person: Paint the shed', 'person: And the door']))
    app.person(one, 'Now the fence')
    await until(() => expect(told()).toHaveLength(3))
    expect(logs).toEqual(['openclaw · 1 rows left out: too much to read', 'openclaw · 2 rows left out: broken'])
    expect(lines).toEqual([])
  })

  it('takes 32 MB at most, the newest, over all its windows', { timeout: WAITS }, async () => {
    const app = made((at) => new Openclaw(at)), [one] = app.sessions, big = 'x'.repeat(9 * 1024 * 1024), first = app.window(one)
    for (const text of ['one', 'two', 'three']) app.says(one, `${text} ${big}`)
    app.window(one, first)
    for (const text of ['four', 'five']) app.says(one, `${text} ${big}`)
    start().follow(talk(app))
    await until(() => expect(told().map((text) => text.slice(0, 12))).toEqual(['agent: three', 'agent: four ', 'agent: five ']))
    expect(logs).toEqual(['openclaw · 2 rows left out: too much to read'])
  })
})

describe('the watch', () => {
  it('looks every 10 s for a folder that is not there yet, with nothing in the log', { timeout: WAITS }, async () => {
    const app = new Hermes(join(dir, 'later'))
    vi.useFakeTimers()
    start().follow(talk(app))
    await vi.advanceTimersByTimeAsync(30_000)
    mkdirSync(join(dir, 'later'))
    apps.push(app)
    app.open()
    app.person(app.sessions[0], 'Paint the shed')
    await vi.advanceTimersByTimeAsync(10_050)
    expect(told()).toEqual(['person: Paint the shed'])
    expect(logs).toEqual([])
  })

  it('tells nothing after it is closed', { timeout: WAITS }, async () => {
    const app = made((at) => new Hermes(at)), stores = start()
    app.person(app.sessions[0], 'Paint the shed')
    stores.follow(talk(app))
    await stores.close()
    vi.useFakeTimers()
    app.says(app.sessions[0], 'The shed is painted.')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(news).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})
