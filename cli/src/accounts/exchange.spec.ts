import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ListedMachine } from '../device/machineList.js'
import { linkedIn } from '../lib/accountDial.js'
import { LINKED_FILE } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import type { MachinePeer } from '../lib/e2ee/machinePeers.js'
import { createExchange, type Exchange, type ExchangeDeps } from './exchange.js'
import { fromReading, newest } from './rules.js'
import { SHARED_MAX } from './shared.js'
import { createAccountStore, type AccountStore } from './store.js'
import type { AccountEngine, Cooldown, Heard, SharedAccount, UsageWindow } from './types.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = 1_790_000_000_000
const W = 'd'.repeat(16), X = 'b'.repeat(16)
const keyOf = (i: number) => i.toString(16).padStart(16, '0')

interface Computer {
  id: string
  store: AccountStore
  exchange: Exchange
  /** What it is signed in to, with its last readings, as its service answers. */
  signed: Heard['accounts']
  state: ListedMachine['state']
  /** How far its clock is ahead of the right one. */
  skew: number
}
type Line = Awaited<ReturnType<ExchangeDeps['open']>>

let root: string
let now: number
/** How long a request, and its answer, is on its way. */
let transit: number
let logged: string[]
let computers: Map<string, Computer>
/** Each computer as the others pinned it. */
let pins: Map<string, MachinePeer | null>
/** What opening a line to a computer gives, where it isn't the computer itself. */
let reached: Map<string, () => Promise<Line>>
/** All that was sent: who asked whom, with what, and the answer. */
let wire: { from: string; to: string; payload: Record<string, unknown>; answer?: Record<string, unknown> }[]
let lines: { opened: number; closed: number }

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'harness-exchange-')))
  now = NOW; transit = 0
  logged = []; wire = []; computers = new Map(); pins = new Map(); reached = new Map()
  lines = { opened: 0, closed: 0 }
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
  rmSync(LINKED_FILE, { force: true })
})

/** What crosses between two computers is text. */
const sent = (value: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(value))

function lineTo(from: string, to: string): Line {
  lines.opened++
  return {
    request: async (type, payload) => {
      expect(type).toBe('accounts_sync')
      const one: (typeof wire)[number] = { from, to, payload: sent(payload) }
      wire.push(one)
      now += transit
      one.answer = sent((await computers.get(to)!.exchange.take({ ...one.payload, requestId: 'request-1' })).answer)
      now += transit
      return one.answer
    },
    close: () => { lines.closed++ },
  }
}

function depsOf(self: Computer): ExchangeDeps {
  return {
    store: self.store,
    now: () => now + self.skew,
    signedIn: async () => self.signed,
    machines: async () => [...computers.values()].map(({ id, state }) =>
      ({ machineId: id, name: `name of ${id}`, state, authMode: 'self', local: id === self.id })),
    linked: linkedIn({ get: (id) => pins.get(id) ?? null }),
    open: async (to) => reached.get(to)?.() ?? lineTo(self.id, to),
  }
}

/** A computer of the person's, linked with the others. [over]: what of its service is another way. */
function computer(id: string, over: (self: Computer) => Partial<ExchangeDeps> = () => ({})): Computer {
  const home = join(root, id, 'home'), data = join(root, id, 'data')
  mkdirSync(home, { recursive: true }); mkdirSync(data, { mode: 0o700 })
  const self = { id, signed: [], state: 'ready', skew: 0 } as unknown as Computer
  self.store = createAccountStore(data, { machineId: id, now: () => now + self.skew, home, env: async () => ({}) })
  computers.set(id, self)
  pins.set(id, { machineId: id, pub: 'made-up', label: id, linkedAt: NOW })
  self.exchange = createExchange({ ...depsOf(self), ...over(self) })
  return self
}

/** Once what [self] is sending has its answers. */
const quiet = async (self: Computer) => { for (let i = 0; i < 3; i++) await self.exchange.ask(Number.MAX_VALUE) }
const to = () => wire.map((one) => one.to)

const cooldown = (key: string, over: Partial<Cooldown> = {}): Cooldown => ({
  engine: 'claude', key, window: 'five_hour', until: NOW + 5 * HOUR, hitAt: NOW, ...over,
})
const record = (key: string, over: Partial<SharedAccount> = {}): SharedAccount => ({
  engine: 'claude', key, place: { value: 100, at: 0 }, number: { value: 1, at: 100 }, ...over,
})
const reading = (usedPercent: number, at: number, over: Partial<UsageWindow> = {}): UsageWindow =>
  ({ window: 'five_hour', usedPercent, resetsAt: NOW + 5 * HOUR, at, ...over })
const account = (key: string, ...windows: UsageWindow[]): Heard['accounts'][number] => ({ engine: 'claude', key, windows })

/** A limit met on [self], as its service keeps it and tells it. */
async function meets(self: Computer, limit: Cooldown): Promise<void> {
  self.exchange.send({ cooldowns: await self.store.cool([limit], now) })
  await quiet(self)
}
/** [self] reads its own usage. */
async function reads(self: Computer, ...signed: Heard['accounts']): Promise<void> {
  self.signed = signed
  await self.exchange.read()
  await quiet(self)
}
/** What a list shows of one account's usage: the newest of the readings here and the heard ones. */
const usage = (self: Computer, key: string) =>
  newest([...self.signed, ...self.store.elsewhere().flatMap((each) => each.accounts)].filter((each) => each.key === key).map((each) => each.windows))
const percent = (self: Computer, key: string) => usage(self, key).map((each) => [each.window, each.usedPercent])

describe('a change made here', () => {
  it('goes once to each linked computer that is online, as its own records alone, and nobody sends it on', async () => {
    const studio = computer('studio'), macbook = computer('macbook'), dell = computer('dell')
    computer('asleep').state = 'offline'
    computer('not linked'); pins.delete('not linked')
    computer('of someone else'); pins.set('of someone else', { ...pins.get('dell')!, shared: true })
    const others = ['macbook', 'dell']

    await meets(studio, cooldown(W))
    expect(wire.map(({ from, to, payload }) => ({ from, to, payload }))).toEqual(
      others.map((other) => ({ from: 'studio', to: other, payload: { at: now, cooldowns: [cooldown(W)] } })))
    for (const other of [macbook, dell]) expect(other.store.limits(now)).toEqual([cooldown(W)])

    await meets(studio, cooldown(W, { ended: NOW + 1 }))
    expect(wire.slice(2).map(({ from, to, payload }) => [from, to, payload.cooldowns])).toEqual(
      others.map((other) => ['studio', other, [cooldown(W, { ended: NOW + 1 })]]))
    for (const other of [macbook, dell]) expect(other.store.limits(now)).toEqual([])

    for (const name of ['work', 'home']) {
      const path = join(root, 'studio', 'home', name)
      mkdirSync(path)
      await linkClaudeProfile(path, 'studio')
    }
    await studio.store.look()
    const id = (name: string) => studio.store.list('claude').find(({ home }) => home !== null && basename(home) === name)!.id
    await studio.store.setKey(id('work'), W)
    await studio.store.setKey(id('home'), X)
    const named = await studio.store.rename(id('work'), 'Work')
    studio.exchange.send({ shared: named! })
    await quiet(studio)
    const ordered = await studio.store.order('claude', [id('home'), id('work')])
    studio.exchange.send({ shared: ordered! })
    await quiet(studio)
    expect(wire.slice(4).map(({ from, to, payload }) => [from, to, payload])).toEqual([
      ...others.map((other) => ['studio', other, { at: now, shared: named }]),
      ...others.map((other) => ['studio', other, { at: now, shared: ordered }]),
    ])
    for (const other of [macbook, dell]) expect(other.store.shared()).toEqual(expect.arrayContaining(ordered!))
    expect(logged).toEqual([])
    expect(lines).toEqual({ opened: 8, closed: 8 })
  })

  it('a Pause reaches the other store, and a Resume after it; an older computer that sends the record without it keeps it', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    studio.exchange.send({ shared: await studio.store.pause('claude', W, true) })
    await quiet(studio)
    expect([[...macbook.store.paused('claude')], macbook.store.shared()]).toEqual([[W], studio.store.shared()])
    // An older computer drops a field it doesn't know, and sends its record with its own later rename.
    const { paused: _paused, ...older } = studio.store.shared()[0]
    macbook.exchange.send({ shared: [{ ...older, name: { value: 'Work', at: now + 1 } }] })
    await quiet(macbook)
    expect(studio.store.shared()).toEqual([{ ...older, name: { value: 'Work', at: now + 1 }, paused: { value: true, at: now } }])
    now += MINUTE
    studio.exchange.send({ shared: await studio.store.pause('claude', W, false) })
    await quiet(studio)
    expect([[...macbook.store.paused('claude')], macbook.store.shared()]).toEqual([[], studio.store.shared()])
  })

  it('a hundred readings of one spent window are one send', async () => {
    const studio = computer('studio'); computer('macbook')
    for (let i = 0; i < 100; i++) {
      now = NOW + i * MINUTE
      const { cool } = fromReading('claude', W, [reading(100, now)], now)
      const changed = await studio.store.cool(cool, now)
      expect(changed).toHaveLength(1)
      studio.exchange.send({ cooldowns: changed })
      await quiet(studio)
    }
    expect(wire).toHaveLength(1)
  })

  it('a limit is told again when it ends later, when it ended, and when it is met again', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    const words = [
      cooldown(W), cooldown(W, { until: NOW + 6 * HOUR }), cooldown(W, { until: NOW + 6 * HOUR, hitAt: NOW + 1, ended: NOW + 2 }),
      cooldown(W, { until: NOW + 6 * HOUR, hitAt: NOW + 3 }),
    ]
    for (const word of words) {
      await meets(studio, word)
      expect(wire.at(-1)!.payload.cooldowns).toEqual([word])
      expect(macbook.store.held(now)).toEqual([word])
    }
    await meets(studio, cooldown(W, { until: NOW + 6 * HOUR, hitAt: NOW + 4 }))
    expect(wire).toHaveLength(words.length)
  })

  it('a newer reading of a limit is no news after a restart of the service, nor when another computer told of it', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    await meets(studio, cooldown(W))
    studio.exchange = createExchange(depsOf(studio))
    await meets(studio, cooldown(W, { hitAt: NOW + 1 }))
    await meets(macbook, cooldown(W, { hitAt: NOW + 2 }))
    expect(wire).toHaveLength(1)
  })

  it('changes made while one is being sent go together after it, each limit and account by its last word', async () => {
    const studio = computer('studio'); computer('macbook')
    const x = record(X, { name: { value: 'Home', at: NOW } })
    studio.exchange.send({ shared: [record(W)] })
    studio.exchange.send({ cooldowns: [cooldown(W)], shared: [record(X)] })
    studio.exchange.send({ cooldowns: [cooldown(W, { until: NOW + 6 * HOUR })], shared: [x] })
    await quiet(studio)
    expect(wire.map(({ payload }) => payload)).toEqual([
      { at: now, shared: [record(W)] }, { at: now, cooldowns: [cooldown(W, { until: NOW + 6 * HOUR })], shared: [x] },
    ])
  })

  it('nothing is sent for no change', async () => {
    const studio = computer('studio'); computer('macbook')
    studio.exchange.send({}); studio.exchange.send({ cooldowns: [], shared: [] })
    studio.exchange.send({ shared: [record(W)] })
    await quiet(studio)
    expect(wire).toHaveLength(1)
  })

  it('that reached nobody is not kept: the other has it once it asks', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    macbook.state = 'offline'
    const shared = await studio.store.hear([record(W, { name: { value: 'Work', at: NOW } })], now)
    studio.exchange.send({ shared })
    await meets(studio, cooldown(W))
    expect(wire).toEqual([])
    macbook.state = 'ready'
    await studio.exchange.ask()
    expect(wire.map(({ payload }) => payload)).toEqual([{}])
    expect(macbook.store.shared()).toEqual([])
    await macbook.exchange.ask()
    expect(macbook.store.shared()).toEqual(shared)
    expect(macbook.store.limits(now)).toEqual([cooldown(W)])
  })
})

describe('asking the others', () => {
  const online = () => { const studio = computer('studio'); computer('macbook'); return studio }

  it('a hundred changes of an agent in ten minutes are one ask, and a list asks when the last is over a minute old', async () => {
    const studio = online()
    for (let i = 0; i < 100; i++) { now = NOW + i * 6_000; await studio.exchange.ask(10 * MINUTE) }
    expect(wire).toHaveLength(1)
    await studio.exchange.ask(MINUTE)
    expect(wire).toHaveLength(2)
    now += MINUTE - 1
    await studio.exchange.ask(MINUTE)
    expect(wire).toHaveLength(2)
    now += 1
    await studio.exchange.ask(MINUTE)
    expect(wire).toHaveLength(3)
    now += 10 * MINUTE
    await studio.exchange.ask(10 * MINUTE)
    expect(wire).toHaveLength(4)
  })

  it('asked by several at once, it asks once, and all wait for the answers', async () => {
    const studio = online()
    await computers.get('macbook')!.store.cool([cooldown(W)], now)
    const limits = await Promise.all([1, 2, 3].map(async () => { await studio.exchange.ask(MINUTE); return studio.store.limits(now) }))
    expect(limits).toEqual([[cooldown(W)], [cooldown(W)], [cooldown(W)]])
    expect(wire).toHaveLength(1)
  })

  it('a change that was sent is an ask too: its answers hold all the others hold', async () => {
    const studio = online()
    await computers.get('macbook')!.store.cool([cooldown(X)], now)
    await meets(studio, cooldown(W))
    expect(studio.store.limits(now)).toHaveLength(2)
    await studio.exchange.ask(MINUTE)
    expect(wire).toHaveLength(1)
  })

  it('one under way that began longer ago than that is waited for, and they are asked again', async () => {
    const studio = online(), macbook = computers.get('macbook')!
    let release = (): void => {}, isHeld = (): void => {}
    const held = new Promise<void>((resolve) => { isHeld = resolve })
    // The first line's answer is what the macbook held as it was asked, and comes back once released.
    reached.set('macbook', async () => {
      reached.delete('macbook')
      const line = lineTo('studio', 'macbook')
      return { ...line, request: async (...args: Parameters<Line['request']>) => {
        const answer = await line.request(...args)
        isHeld()
        await new Promise<void>((resolve) => { release = resolve })
        return answer
      } }
    })
    studio.exchange.send({ shared: [record(W)] })
    await held
    await macbook.store.cool([cooldown(X)], now)
    now += 2 * MINUTE
    const asked = studio.exchange.ask(MINUTE)
    release()
    await asked
    expect([wire.length, studio.store.limits(now)]).toEqual([2, [cooldown(X)]])
  })

  it('when nobody answered, the next one asks after a minute, and sooner when the clock was set back', async () => {
    const studio = online()
    reached.set('macbook', async () => { throw Object.assign(new Error('offline'), { code: 'MACHINE_UNAVAILABLE' }) })
    await studio.exchange.ask(10 * MINUTE)
    now += MINUTE - 1
    await studio.exchange.ask(10 * MINUTE)
    expect(logged).toHaveLength(1)
    now += 1
    reached.clear()
    await studio.exchange.ask(10 * MINUTE)
    expect(wire).toHaveLength(1)
    now -= HOUR
    await studio.exchange.ask(10 * MINUTE)
    expect(wire).toHaveLength(2)
  })

  it('an older computer, which knows no accounts, has answered by saying so', async () => {
    const studio = online()
    reached.set('macbook', async () => ({ ...lineTo('', ''), request: async () => ({ error: 'UNSUPPORTED' }) }))
    for (const at of [0, MINUTE, 10 * MINUTE]) { now = NOW + at; await studio.exchange.ask(10 * MINUTE) }
    expect(logged).toEqual(Array(2).fill('[accounts] sync failed · UNSUPPORTED · 1'))
  })

  it('asks sixteen at most, four at once, the ones that are online', async () => {
    const studio = computer('studio')
    for (let i = 0; i < 20; i++) computer(`m${i}`).state = i < 2 ? 'offline' : i === 2 ? 'unknown' : 'ready'
    let open = 0, most = 0
    const { machines, signedIn, now: clock, linked, store } = depsOf(studio)
    const exchange = createExchange({ machines, signedIn, now: clock, linked, store, open: async (id) => {
      most = Math.max(most, ++open)
      const line = lineTo('studio', id)
      return { ...line, close: () => { open--; line.close() } }
    } })
    await exchange.ask()
    expect(to().sort()).toEqual(Array.from({ length: 16 }, (_, i) => `m${i + 2}`).sort())
    expect(most).toBe(4)
    expect(open).toBe(0)
  })
})

describe('a computer that fails', () => {
  it('is one log line by its code, is given five seconds, and the others still get it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const studio = computer('studio')
    for (const id of ['older', 'older too', 'not linked there', 'silent', 'never opens', 'well']) computer(id)
    let opens = (_: Line) => {}
    const refuses = async () => ({ ...lineTo('', ''), request: async () => ({ error: 'UNSUPPORTED' }) })
    reached.set('older', refuses)
    reached.set('older too', refuses)
    reached.set('not linked there', async () => { throw Object.assign(new Error('of someone@example.invalid'), { code: 'NO_PEER_LINK' }) })
    reached.set('silent', async () => ({ ...lineTo('', ''), request: () => new Promise(() => {}) }))
    reached.set('never opens', () => new Promise((resolve) => { opens = resolve }))
    const changed = await studio.store.cool([cooldown(W)], now)
    studio.exchange.send({ cooldowns: changed })
    await vi.waitFor(() => expect(computers.get('well')!.store.limits(now)).toEqual([cooldown(W)]), { interval: 1 })
    const done = quiet(studio)
    await vi.advanceTimersByTimeAsync(5_000)
    await done
    expect([...logged].sort()).toEqual([
      '[accounts] sync failed · NO_PEER_LINK · 1', '[accounts] sync failed · TIMEOUT · 2', '[accounts] sync failed · UNSUPPORTED · 2',
    ])
    // The one that opens after its time is not left open.
    opens(lineTo('', ''))
    await vi.waitFor(() => expect(lines.closed).toBe(lines.opened))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('what it says as it refuses is not logged, and what it answers that is no answer changes nothing', async () => {
    const studio = computer('studio'); computer('macbook')
    const answers: unknown[] = [{ error: 'no such folder: /Users/someone' }, {}, { cooldowns: 5, shared: 'x', accounts: {}, at: 'now' }, { at: null, cooldowns: [null], accounts: [null, { windows: [null] }] }]
    await studio.store.heard({ machineId: 'macbook', at: now, accounts: [account(W)] })
    for (const answer of answers) {
      reached.set('macbook', async () => ({ request: async () => answer as Record<string, unknown>, close: () => {} }))
      await studio.exchange.ask()
      expect([studio.store.held(now), studio.store.shared()]).toEqual([[], []])
    }
    expect(studio.store.elsewhere()).toEqual([{ machineId: 'macbook', at: now, accounts: [] }])
    expect(logged).toEqual(['[accounts] sync failed · text(30) · 1'])
  })

  it('a list of the computers that can not be read asks nobody and forgets nobody', async () => {
    const failing = vi.fn<ExchangeDeps['machines']>().mockRejectedValue(Object.assign(new Error('no'), { code: 'EACCES' }))
    const studio = computer('studio', () => ({ machines: failing })); computer('macbook')
    await studio.store.heard({ machineId: 'macbook', at: now, accounts: [account(W)] })
    await studio.exchange.ask()
    await meets(studio, cooldown(W))
    expect(wire).toEqual([])
    expect(studio.store.elsewhere()).toHaveLength(1)
    expect(logged).toEqual(Array(2).fill('[accounts] sync failed · machine list EACCES'))
  })

  it('nor does one whose links can not be read', async () => {
    const studio = computer('studio', () => ({ linked: () => { throw Object.assign(new Error('no'), { code: 'EACCES' }) } }))
    computer('macbook')
    await studio.store.heard({ machineId: 'macbook', at: now, accounts: [account(W)] })
    await studio.exchange.ask()
    expect([wire.length, studio.store.elsewhere().length]).toEqual([0, 1])
    expect(logged).toEqual(['[accounts] sync failed · machine list EACCES'])
  })

  it('a disk that is full here is a log line, and each computer is still asked and answered', async () => {
    const full = () => Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' }))
    const studio = computer('studio', ({ store }) => ({ store: { ...store, hear: full, cool: full, heard: full, unlinked: full } }))
    const macbook = computer('macbook'), dell = computer('dell')
    await studio.exchange.ask()
    expect(to()).toEqual(['macbook', 'dell'])
    expect(logged).toEqual(['[accounts] sync failed · ENOSPC · 3'])
    logged = []
    await meets(macbook, cooldown(W))
    expect(dell.store.limits(now)).toEqual([cooldown(W)])
    expect(wire.find((one) => one.to === 'studio')!.answer).toEqual({ at: now, cooldowns: [], shared: [], accounts: [] })
    expect(logged).toEqual(['[accounts] sync failed · put ENOSPC'])
  })
})

describe('what another computer puts here', () => {
  it('keeps what is well formed, 64 limits at most and none over 31 days, and answers all that is held here', async () => {
    const studio = computer('studio')
    studio.signed = [account(X, reading(40, NOW))]
    const limits = Array.from({ length: 70 }, (_, i) => cooldown(keyOf(i), { until: NOW + HOUR + i }))
    const { answer, changed } = await studio.exchange.take({ requestId: 'r', at: now, shared: [record(W), { ...record(X), key: 'someone' }], cooldowns: [
      null, cooldown(W, { until: NOW + 32 * DAY }), cooldown(X, { engine: 'gemini' as AccountEngine }), ...limits,
    ] })
    expect(answer.cooldowns).toHaveLength(64)
    expect(answer.cooldowns).toEqual(expect.arrayContaining(limits.slice(6)))
    expect(answer).toEqual({ at: now, cooldowns: studio.store.held(now), shared: [record(W)], accounts: [account(X, reading(40, NOW))] })
    expect(changed).toBe(true)
    for (const nothing of [undefined, null, 5, {}, { requestId: 'r' }]) expect(await studio.exchange.take(nothing)).toEqual({ answer, changed: false })
  })

  // On Windows this runs in the core's own process, and a frame can hold a hundred thousand of them.
  it('looks at no more of a list than 256, however long it is', async () => {
    const studio = computer('studio')
    let last = -1
    const long = (entry: unknown): unknown[] => new Proxy(Array.from({ length: 5_000 }, () => entry), {
      get: (list, name) => {
        if (typeof name === 'string' && /^\d+$/.test(name)) last = Math.max(last, Number(name))
        return Reflect.get(list, name) as unknown
      },
    })
    for (const said of [{ shared: long(null) }, { cooldowns: long(null) }, { shared: [], accounts: long(null) },
      { cooldowns: [], accounts: [{ ...account(X, reading(40, NOW)), windows: long(null) }] }]) await studio.exchange.take({ at: now, ...said })
    expect(last).toBeLessThan(256)
  })

  it('one that ended does not come back from a third computer that missed its end', async () => {
    const studio = computer('studio'), macbook = computer('macbook'), dell = computer('dell')
    await meets(studio, cooldown(W))
    dell.state = 'offline'
    await meets(studio, cooldown(W, { ended: NOW + 1 }))
    dell.state = 'ready'
    expect(dell.store.limits(now)).toHaveLength(1)
    // Told by it, and asked of it: the other way round it hears of the end.
    expect((await studio.exchange.take({ at: now, cooldowns: dell.store.held(now) })).answer.cooldowns).toEqual([cooldown(W, { ended: NOW + 1 })])
    await macbook.exchange.ask()
    for (const each of [studio, macbook]) expect(each.store.limits(now)).toEqual([])
    await dell.exchange.ask()
    expect(dell.store.limits(now)).toEqual([])
  })
})

describe('who is signed in where', () => {
  it('each answer says it, in place of all that computer said before, and a change that is sent does not', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    studio.signed = [account(X)]
    macbook.signed = [account(W, reading(40, NOW)), { ...account(W), engine: 'codex' }]
    now = NOW + 5
    await meets(studio, cooldown(X))
    expect(wire[0].payload).toEqual({ at: now, cooldowns: [cooldown(X)] })
    expect(studio.store.elsewhere()).toEqual([{ machineId: 'macbook', at: now, accounts: macbook.signed }])
    expect(macbook.store.elsewhere()).toEqual([])
    macbook.signed = []
    await studio.exchange.ask()
    expect(studio.store.elsewhere()).toEqual([{ machineId: 'macbook', at: now, accounts: [] }])
  })

  it('a computer that is off keeps its last list, and one that is no longer linked has none', async () => {
    const studio = computer('studio')
    for (const id of ['macbook', 'dell']) computer(id).signed = [account(W)]
    await studio.exchange.ask()
    computers.get('macbook')!.state = 'offline'
    studio.exchange = createExchange(depsOf(studio))
    await studio.exchange.ask()
    expect(studio.store.elsewhere().map((each) => each.machineId).sort()).toEqual(['dell', 'macbook'])
    pins.delete('macbook')
    await studio.exchange.ask()
    expect(studio.store.elsewhere().map((each) => each.machineId)).toEqual(['dell'])
  })

  it('a computer past the sixteen that are asked keeps its last list too', async () => {
    const studio = computer('studio')
    for (let i = 0; i < 17; i++) computer(`m${i}`)
    await studio.store.heard({ machineId: 'm16', at: now, accounts: [account(W)] })
    for (let i = 0; i < 16; i++) reached.set(`m${i}`, async () => { throw new Error('off') })
    await studio.exchange.ask()
    expect(logged).toEqual(['[accounts] sync failed · Error · 16'])
    expect(studio.store.elsewhere().map((each) => each.machineId)).toEqual(['m16'])
  })

  it('one that can not say it now keeps what it said before', async () => {
    const studio = computer('studio')
    const macbook = computer('macbook')
    macbook.signed = [account(W)]
    await studio.exchange.ask()
    macbook.exchange = createExchange({ ...depsOf(macbook), signedIn: async () => { throw new Error('someone@example.invalid') } })
    await studio.exchange.ask()
    expect(wire.at(-1)!.answer).toEqual({ at: now, cooldowns: [], shared: [] })
    expect(studio.store.elsewhere()[0].accounts).toEqual([account(W)])
    expect(logged).toEqual(['[accounts] sync failed · signed in Error'])
  })
})

describe('the newest reading', () => {
  it('is shown on both computers, also when the older one is heard last', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    studio.signed = [account(W, reading(40, NOW))]
    macbook.signed = [account(W, reading(70, NOW + 5 * MINUTE))]
    now = NOW + 6 * MINUTE
    await studio.exchange.ask()
    await macbook.exchange.ask()
    for (const each of [studio, macbook]) expect(percent(each, W)).toEqual([['five_hour', 70]])
  })

  it('stays the one taken there when that computer\'s service starts again and has none yet', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    studio.signed = [account(W, reading(40, NOW))]
    macbook.signed = [account(W, reading(70, NOW + 5 * MINUTE))]
    now = NOW + 6 * MINUTE
    await studio.exchange.ask()
    macbook.signed = [account(W)]
    await studio.exchange.ask()
    expect(percent(studio, W)).toEqual([['five_hour', 70]])
  })

  it('is each window\'s own', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    const week = { window: 'seven_day' as const, resetsAt: NOW + 3 * DAY }
    studio.signed = [account(W, reading(50, NOW + 2), reading(10, NOW, week))]
    macbook.signed = [account(W, reading(40, NOW), reading(20, NOW + 2, week))]
    now = NOW + MINUTE
    await studio.exchange.ask()
    await macbook.exchange.ask()
    for (const each of [studio, macbook]) expect(percent(each, W)).toEqual([['five_hour', 50], ['seven_day', 20]])
  })

  it('that is spent makes the limit on both, and a newer one with room ends it on both, wherever it was taken', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    studio.signed = [account(W, reading(40, NOW - MINUTE))]
    await reads(macbook, account(W, reading(100, NOW)))
    now = NOW + MINUTE
    await studio.exchange.ask()
    for (const each of [studio, macbook]) expect(each.store.limits(now)).toEqual([cooldown(W)])
    const before = wire.length
    await reads(studio, account(W, reading(10, now)))
    expect(wire.slice(before).map(({ from, payload }) => [from, payload.cooldowns])).toEqual([['studio', [cooldown(W, { ended: now })]]])
    for (const each of [studio, macbook]) expect(each.store.limits(now)).toEqual([])
    // Both have all that the other says, and neither brings it back.
    await studio.exchange.ask()
    await macbook.exchange.ask()
    for (const each of [studio, macbook]) expect(each.store.limits(now)).toEqual([])
  })

  it('heard from another computer makes and ends the limit here, and is not sent on', async () => {
    const studio = computer('studio')
    // Two that only say what they read, so the limit is this computer's to see.
    const says = (id: string, window: UsageWindow) => {
      computer(id)
      reached.set(id, async () => ({ close: () => {}, request: async () => ({ at: now, cooldowns: [], shared: [], accounts: [account(W, window)] }) }))
    }
    says('macbook', reading(100, NOW))
    now = NOW + MINUTE
    await studio.exchange.ask()
    expect(studio.store.limits(now)).toEqual([cooldown(W)])
    computer('pi')
    await reads(studio, account(W, reading(100, now)))
    now = NOW + 2 * MINUTE
    says('dell', reading(5, now))
    await studio.exchange.ask()
    await quiet(studio)
    expect(studio.store.held(now)).toEqual([cooldown(W, { hitAt: NOW + MINUTE, ended: now })])
    expect(wire.map(({ to, payload }) => [to, payload])).toEqual([['pi', {}]])
  })

  it('here with room ends an older limit that another computer tells of, for all of them', async () => {
    const studio = computer('studio'), macbook = computer('macbook'), dell = computer('dell')
    studio.signed = [account(W, reading(10, NOW + MINUTE))]
    now = NOW + 2 * MINUTE
    await meets(macbook, cooldown(W))
    await quiet(studio)
    for (const each of [studio, macbook, dell]) expect(each.store.limits(now)).toEqual([])
    // A stop met after that reading stands.
    await meets(macbook, cooldown(W, { hitAt: now }))
    await quiet(studio)
    for (const each of [studio, macbook, dell]) expect(each.store.limits(now)).toEqual([cooldown(W, { hitAt: now })])
  })

  it('of one model\'s week ends no other\'s, nor the same window of another account', async () => {
    const studio = computer('studio')
    const opus = { window: 'model' as const, model: 'Opus' }, sonnet = { window: 'model' as const, model: 'Sonnet' }
    await studio.store.cool([cooldown(W, opus), cooldown(W, sonnet), cooldown(X, sonnet), cooldown(W, { ...sonnet, engine: 'codex' })], now)
    await reads(studio, account(W, reading(5, NOW + 1, sonnet)))
    expect(studio.store.limits(now).map(({ engine, key, model }) => [engine, key, model]))
      .toEqual(expect.arrayContaining([['claude', W, 'Opus'], ['claude', X, 'Sonnet'], ['codex', W, 'Sonnet']]))
    expect(studio.store.limits(now)).toHaveLength(3)
  })

  it('read again as spent is no second send', async () => {
    const studio = computer('studio'); computer('macbook')
    for (const at of [0, 1, 2]) { now = NOW + at * MINUTE; await reads(studio, account(W, reading(100, now))) }
    expect(wire).toHaveLength(1)
  })

  it('wins also when it comes while an older one is being saved', async () => {
    let saved = 0
    const studio = computer('studio', ({ store }) => ({ store: { ...store, cool: async (limits, at) => {
      // The older one's limit is saved once the other answer has been through.
      if (limits.length && saved < 3) await vi.waitFor(() => expect(saved).toBe(3), { interval: 1 })
      const changed = await store.cool(limits, at)
      saved++
      return changed
    } } }))
    for (const [id, window] of [['macbook', reading(100, NOW)], ['dell', reading(5, NOW + 1)]] as const) computer(id).signed = [account(W, window)]
    now = NOW + MINUTE
    await studio.exchange.ask()
    expect(saved).toBeGreaterThan(3)
    expect(studio.store.held(now)).toEqual([cooldown(W, { ended: NOW + 1 })])
  })

  it('that can not be had here is a log line', async () => {
    const studio = computer('studio', () => ({ signedIn: async () => { throw Object.assign(new Error('no'), { code: 'EIO' }) } }))
    await studio.exchange.read()
    expect(logged).toEqual(['[accounts] readings failed · EIO'])
  })
})

describe.each([['ahead', HOUR], ['behind', -HOUR]])('a clock an hour %s', (_, skew) => {
  it('the newest reading is the one taken last, also once the older one is heard again', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    macbook.skew = skew; transit = 200
    studio.signed = [account(W, reading(40, NOW - 5 * MINUTE))]
    macbook.signed = [account(W, reading(70, NOW + skew))]
    now = NOW + 2 * MINUTE
    await studio.exchange.ask()
    await macbook.exchange.ask()
    for (const each of [studio, macbook]) expect(percent(each, W)).toEqual([['five_hour', 70]])
    studio.signed = [account(W, reading(75, NOW + 10 * MINUTE))]
    now = NOW + 20 * MINUTE
    await studio.exchange.ask()
    await macbook.exchange.ask()
    for (const each of [studio, macbook]) expect(percent(each, W)).toEqual([['five_hour', 75]])
  })

  it('a limit met there ends with a later reading here, on both, and is met again after it', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    macbook.skew = skew; transit = 200
    await reads(macbook, account(W, reading(100, NOW + skew)))
    expect(studio.store.limits(now)).toHaveLength(1)
    now = NOW + 10 * MINUTE
    await reads(studio, account(W, reading(10, now)))
    for (const each of [studio, macbook]) expect(each.store.limits(now)).toEqual([])
    now = NOW + 12 * MINUTE
    await studio.exchange.ask()
    await macbook.exchange.ask()
    for (const each of [studio, macbook]) expect(each.store.limits(now)).toEqual([])
    now = NOW + 20 * MINUTE
    await reads(macbook, account(W, reading(100, now + skew)))
    for (const each of [studio, macbook]) expect(each.store.limits(now)).toHaveLength(1)
  })
})

// The service makes its open choices again only on news, and that reads every sign-in they need (#5999).
describe('news, which ask and take say', () => {
  it.each<[string, Heard['accounts']]>([
    ['who is signed in', [account(W)]],
    ['a new reading', [account(W, reading(40, NOW))]],
  ])('is %s on another computer; the same said a minute later is not', async (_, signed) => {
    const studio = computer('studio'), macbook = computer('macbook')
    await studio.exchange.ask()
    macbook.signed = signed
    expect(await studio.exchange.ask()).toBe(true)
    now += MINUTE
    expect(await studio.exchange.ask()).toBe(false)
  })

  it('is a computer no longer linked, as what it said is dropped', async () => {
    const studio = computer('studio'); computer('macbook')
    await studio.exchange.ask()
    pins.delete('macbook')
    expect(await studio.exchange.ask()).toBe(true)
    expect(await studio.exchange.ask()).toBe(false)
  })

  it('is a limit that a reading heard before makes here', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    macbook.signed = [account(W, reading(100, NOW))]
    // Heard already, so the answer says nothing new of who is signed in there.
    await studio.store.heard({ machineId: 'macbook', at: now, accounts: macbook.signed })
    expect(await studio.exchange.ask()).toBe(true)
    expect(studio.store.limits(now)).toEqual([cooldown(W)])
    expect(await studio.exchange.ask()).toBe(false)
  })

  it.each<[string, (other: Computer) => Promise<unknown>]>([
    ['a limit', (other) => other.store.cool([cooldown(X)], now)],
    ['a Pause', (other) => other.store.pause('claude', W, true)],
  ])('is %s another computer holds', async (_, holds) => {
    const studio = computer('studio'), macbook = computer('macbook')
    await studio.exchange.ask()
    await holds(macbook)
    expect(await studio.exchange.ask()).toBe(true)
    expect(await studio.exchange.ask()).toBe(false)
  })

  it('that a round a send began heard is the next ask\'s, though its own round hears nothing new', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    await studio.exchange.ask()
    macbook.signed = [account(W, reading(40, NOW))]
    studio.exchange.send({ shared: [record(W)] })
    expect(await studio.exchange.ask()).toBe(true)
    expect(wire).toHaveLength(3)
    expect(await studio.exchange.ask()).toBe(false)
  })

  it('is a Pause another computer puts here, and the same put again is not', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    const put = { at: now, shared: await macbook.store.pause('claude', W, true) }
    expect((await studio.exchange.take(put)).changed).toBe(true)
    expect((await studio.exchange.take(put)).changed).toBe(false)
  })
})

describe('clocks', () => {
  it('that agree change no time, however long the answer took', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    transit = 2_000
    macbook.signed = [account(W, reading(70, NOW))]
    await studio.exchange.ask()
    expect(studio.store.elsewhere()[0].accounts).toEqual(macbook.signed)
  })

  it('a reading from the future of the very computer that took it is left out, and its neighbor stays', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    const week = reading(20, NOW, { window: 'seven_day' })
    macbook.signed = [account(W, reading(70, NOW + HOUR), week)]
    await studio.exchange.ask()
    expect(studio.store.elsewhere()[0].accounts).toEqual([account(W, week)])
  })
})

describe('what crosses between computers', () => {
  it('is no email, organization, plan, account id or folder', async () => {
    const studio = computer('studio'), macbook = computer('macbook')
    for (const self of [studio, macbook]) {
      const path = join(root, self.id, 'home', 'work')
      mkdirSync(path)
      await linkClaudeProfile(path, self.id)
      await self.store.look()
      const id = self.store.list('claude')[1].id
      const shared = await self.store.setKey(id, W)
      // As a service has it at hand: all of the account, its identity among it.
      self.signed = [{
        ...self.store.list('claude')[1], ...account(W, { ...reading(100, NOW), plan: 'max' } as UsageWindow),
        email: 'someone@example.invalid', organization: 'Example Org', plan: 'max',
      } as Heard['accounts'][number]]
      self.exchange.send({ shared: [...shared, ...await self.store.rename(id, 'Work') ?? []] })
      await self.exchange.read()
      await quiet(self)
    }
    const all = JSON.stringify(wire)
    expect(wire.length).toBeGreaterThan(2)
    for (const word of ['@', 'Example Org', 'max', 'home', 'name of', root, ...[studio, macbook].flatMap(({ store }) => store.list('claude').map(({ id }) => id))]) {
      expect(all).not.toContain(word)
    }
    const names = (value: unknown): string[] => value && typeof value === 'object'
      ? Object.entries(value).flatMap(([name, each]) => [...Array.isArray(value) ? [] : [name], ...names(each)]) : []
    expect([...new Set(wire.flatMap(({ payload, answer }) => [...names(payload), ...names(answer)]))].sort()).toEqual([
      'accounts', 'at', 'cooldowns', 'engine', 'hitAt', 'key', 'name', 'number', 'place', 'resetsAt', 'shared', 'until',
      'usedPercent', 'value', 'window', 'windows',
    ])
  })

  it('is under 100 KB when a computer has all it may hold', async () => {
    const studio = computer('studio')
    const engines = ['claude', 'codex'] as const
    const each = <T>(count: number, make: (engine: AccountEngine, i: number) => T) =>
      engines.flatMap((engine) => Array.from({ length: count }, (_, i) => make(engine, i)))
    await studio.store.hear(each(SHARED_MAX, (engine, i) => record(keyOf(i), {
      engine, name: { value: 'ế'.repeat(64), at: NOW }, place: { value: NOW + i + 0.5, at: NOW }, number: { value: i + 1, at: NOW },
      paused: { value: false, at: NOW },
    })), now)
    await studio.store.cool(each(32, (engine, i) => cooldown(keyOf(i), { engine, window: 'model', model: 'Opus', ended: NOW })), now)
    studio.signed = each(32, (engine, i) => ({ engine, key: keyOf(i), windows: [
      reading(100, NOW), reading(100, NOW, { window: 'seven_day' }),
      ...['Opus', 'Sonnet', 'Haiku'].map((model) => reading(100, NOW, { window: 'model', model })),
    ] }))
    const { answer } = await studio.exchange.take({})
    expect([answer.cooldowns.length, answer.shared.length, answer.accounts!.length]).toEqual([64, 128, 64])
    // A Pause on each record took it from 89.6 KB to 95.2 KB (#5904).
    expect(answer.shared.every((each) => each.paused)).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(100_000)
  })
})
