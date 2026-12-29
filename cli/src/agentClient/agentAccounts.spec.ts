import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabelledAgent } from '../accounts/events.js'
import { accountLines, accountOf, accountsAnswer, agentAccounts, nextAccountOf } from './agentAccounts.js'
import { openDaemon, type ClientSocket } from './daemon.js'

/** The computer's clock: UTC, and 12-hour unless a case says so. */
const clock = vi.hoisted(() => ({ h24: false }))
vi.mock('../cable/dialClock.js', async (original) => ({
  ...await original<typeof import('../cable/dialClock.js')>(), hour24: () => clock.h24, localOffsetMin: () => 0,
}))

type Json = Record<string, unknown>
const NOW = Date.parse('2026-12-19T12:00:00Z'), RESET = Date.parse('2026-12-19T15:45:00Z')
const EMAIL = 'ada@example.invalid'

beforeEach(() => { clock.h24 = false })
afterEach(() => { vi.useRealTimers() })

/** A machine whose service gives [answer], and what it was asked. */
function machine(answer: Json | (() => Promise<Json>)) {
  const asked: unknown[][] = []
  return { asked, request: async (...args: unknown[]): Promise<Json> => { asked.push(args); return typeof answer === 'function' ? answer() : answer } }
}
/** What the service answers (accounts/events.ts). */
const labelled = (...agents: unknown[]): Json => ({ labels: true, cursor: 7, agents, events: [] })
const known = async (answer: Json | (() => Promise<Json>)): Promise<LabelledAgent[] | null> => {
  const agents = await agentAccounts(machine(answer), 'all')
  return agents && [...agents.values()]
}

const WORK: LabelledAgent = { id: 'a', account: 'Work' }
const LIMIT = { window: '5h', resetsAt: RESET, next: 'Personal' } as const

describe('what a machine is asked', () => {
  it('is one request, for all its agents or for those named', async () => {
    const here = machine(labelled(WORK))
    expect(await agentAccounts(here, 'all')).toEqual(new Map([['a', WORK]]))
    expect(await agentAccounts(here, ['a'])).toEqual(new Map([['a', WORK]]))
    expect(here.asked).toEqual([['accounts_list', { labels: true, agents: 'all' }, 2_000], ['accounts_list', { labels: true, agents: ['a'] }, 2_000]])
  })

  it('is waited for 2 s, on a line that says nothing more', async () => {
    vi.useFakeTimers()
    const socket = new EventEmitter(), sent: string[] = []
    const opening = openDaemon({ port: 1, dataDir: '', machineId: 'm' }, 'm', () => Object.assign(socket, { close: () => {}, send: (text: string) => { sent.push(JSON.parse(text).type) } }) as unknown as ClientSocket)
    await vi.advanceTimersByTimeAsync(0)
    socket.emit('open')
    socket.emit('message', JSON.stringify({ type: 'connected', payload: {} }), false)
    let answer: unknown = 'none yet'
    void agentAccounts(await opening, 'all').then((value) => { answer = value })
    await vi.advanceTimersByTimeAsync(1_999)
    expect([sent, answer]).toEqual([['machine_select', 'accounts_list'], 'none yet'])
    await vi.advanceTimersByTimeAsync(1)
    expect([answer, vi.getTimerCount()]).toEqual([null, 0])
  })

  it.each<[string, Json | (() => Promise<Json>)]>([
    ['an older Harness', { error: 'UNSUPPORTED' }],
    ['a service that is down', { error: 'SERVICE_UNAVAILABLE' }],
    ['a machine of another account', { error: 'OWNER_REQUIRED' }],
    ['one with accounts and no labels', { engines: [{ engine: 'claude', accounts: [{ id: 'a', account: 'Work', email: EMAIL }] }], agents: [WORK] }],
    ['one with labels and no agents', { labels: true, accounts: [{ label: 'Work' }] }],
    ['agents that are no list', { labels: true, agents: { a: WORK } }],
    ['a line that closed', async () => { throw new Error(`closed for ${EMAIL}`) }],
  ])('%s: nothing is known, and nothing is thrown', async (_, answer) => {
    expect(await known(answer)).toBeNull()
  })
})

describe('what is taken of an answer', () => {
  it.each<[string, LabelledAgent]>([
    ['an account', WORK],
    ['none: an API key, a local model', { id: 'a', account: null }],
    ['one that can\'t be told now', { id: 'a' }],
    ['a limit, with its reset and the account with room', { ...WORK, limit: LIMIT }],
    ['a model\'s limit, with no reset and no room', { ...WORK, limit: { window: 'model', model: 'Opus', resetsAt: null, next: null } }],
    ['a switch', { ...WORK, switching: { to: 'Personal', by: 'agent' } }],
    ['a switch that waits for the turn to end', { ...WORK, switching: { to: 'Personal', by: 'tap', waits: 'turn' } }],
    ['a switch that waits behind others', { ...WORK, switching: { to: 'Personal', by: 'auto', waits: 'queue' } }],
    ['a switch to an account not chosen yet', { ...WORK, switching: { to: null, by: 'auto' } }],
  ])('%s', async (_, agent) => {
    expect(await known(labelled(agent))).toEqual([agent])
  })

  it('is nothing more than that: no field the verbs do not say', async () => {
    const more = { email: EMAIL, key: 'c'.repeat(16), home: '/planted' }
    expect(await known(labelled({ ...WORK, ...more, limit: { ...LIMIT, ...more }, switching: { to: 'Personal', by: 'tap', ...more } })))
      .toEqual([{ ...WORK, limit: LIMIT, switching: { to: 'Personal', by: 'tap' } }])
    // One that waits for what nobody here knows of is one that moves.
    for (const waits of [EMAIL, true, 'toString', null]) {
      expect(await known(labelled({ ...WORK, switching: { to: 'Personal', by: 'tap', waits } }))).toEqual([{ ...WORK, switching: { to: 'Personal', by: 'tap' } }])
    }
  })

  it.each<[string, unknown]>([
    ['nothing', null], ['a word', 'a'], ['a list', []], ['no id', { account: 'Work' }], ['an id that is none', { id: 7, account: 'Work' }],
    ['an email for its account', { id: 'bad', account: EMAIL }], ['a name a terminal would act on', { id: 'bad', account: '\u001b[2J' }],
    ['a name on two lines', { id: 'bad', account: 'Work\nNext: rm' }], ['a name of 65', { id: 'bad', account: 'x'.repeat(65) }], ['an empty one', { id: 'bad', account: '' }],
    ['an account that is no word', { id: 'bad', account: { label: 'Work' } }],
    ['no limit', { id: 'bad', account: 'Work', limit: null }], ['a window nobody knows', { id: 'bad', account: 'Work', limit: { ...LIMIT, window: 'toString' } }],
    ['a window that is no word', { id: 'bad', account: 'Work', limit: { ...LIMIT, window: ['5h'] } }],
    ['a model that is an email', { id: 'bad', account: 'Work', limit: { ...LIMIT, window: 'model', model: EMAIL } }],
    ['no word on the reset', { id: 'bad', account: 'Work', limit: { window: '5h', next: null } }],
    ['a reset that is no time', { id: 'bad', account: 'Work', limit: { ...LIMIT, resetsAt: '3:45 pm' } }], ['a reset past every date', { id: 'bad', account: 'Work', limit: { ...LIMIT, resetsAt: Number.MAX_SAFE_INTEGER } }],
    ['a reset before every date', { id: 'bad', account: 'Work', limit: { ...LIMIT, resetsAt: -1 } }],
    ['an email to go to', { id: 'bad', account: 'Work', limit: { ...LIMIT, next: EMAIL } }], ['no word on where to go', { id: 'bad', account: 'Work', limit: { window: '5h', resetsAt: null } }],
    ['a switch to an email', { id: 'bad', account: 'Work', switching: { to: EMAIL, by: 'tap' } }], ['a switch by nobody known', { id: 'bad', account: 'Work', switching: { to: 'Work', by: EMAIL } }],
    ['no switch', { id: 'bad', account: 'Work', switching: null }],
  ])('a row with %s is dropped whole, and the ones beside it stay', async (_, row) => {
    const b: LabelledAgent = { id: 'b', account: 'Personal' }
    expect(await known(labelled(WORK, row, b))).toEqual([WORK, b])
  })
})

describe('what happened to the agents', () => {
  const STOP = { seq: 5, agentId: 'a', at: NOW, kind: 'limit', account: 'Work', limit: { window: '5h', resetsAt: RESET } } as const
  const WENT = { seq: 6, agentId: 'a', at: NOW, kind: 'switched', account: 'Personal', from: 'Work', to: 'Personal', by: 'agent' } as const
  const BACK = { seq: 7, agentId: 'a', at: NOW, kind: 'not_switched', account: 'Work', by: 'auto', why: 'no_room' } as const
  const told = async (...events: unknown[]): Promise<unknown> => (await accountsAnswer(machine({ ...labelled(), events }), { agents: ['a'], after: 4 }))?.events

  it('is asked for after a number, for as long as it is held', async () => {
    const here = machine({ ...labelled(WORK), events: [STOP] })
    expect(await accountsAnswer(here, { agents: ['a'], after: 4 }, 30_000)).toEqual({ cursor: 7, agents: new Map([['a', WORK]]), events: [STOP] })
    expect(here.asked).toEqual([['accounts_list', { labels: true, agents: ['a'], after: 4 }, 30_000]])
  })

  it('is a stop at a limit, a switch, or one that wasn\'t made, with nothing that isn\'t said', async () => {
    const more = { email: EMAIL, home: '/planted' }
    expect(await told({ ...STOP, ...more, limit: { ...STOP.limit, next: 'Personal', ...more } }, { ...WENT, ...more }, BACK)).toEqual([STOP, WENT, BACK])
    // A reason of a newer Harness: that it wasn't switched is true without it.
    expect(await told({ ...BACK, why: EMAIL })).toEqual([{ ...BACK, why: undefined }])
  })

  it.each<[string, unknown]>([
    ['nothing', null], ['no number', { ...WENT, seq: '6' }], ['a number below none', { ...WENT, seq: -1 }], ['no agent', { ...WENT, agentId: 7 }], ['no time', { ...WENT, at: 'now' }],
    ['a time past every date', { ...WENT, at: Number.MAX_SAFE_INTEGER }], ['an email for its account', { ...WENT, account: EMAIL }], ['no account', { ...WENT, account: undefined }],
    ['a kind nobody knows', { ...WENT, kind: 'removed' }], ['a stop with no limit', { ...STOP, limit: undefined }], ['one at a window nobody knows', { ...STOP, limit: { window: EMAIL, resetsAt: null } }],
    ['a switch from an email', { ...WENT, from: EMAIL }], ['one to an email', { ...WENT, to: EMAIL }], ['one by nobody known', { ...WENT, by: EMAIL }],
  ])('an event with %s is dropped, and the one beside it stays', async (_, event) => {
    expect(await told(event, STOP)).toEqual([STOP])
  })

  it('is the last 64 at most, and none where that is no list', async () => {
    const all = Array.from({ length: 70 }, (_, i) => ({ ...STOP, seq: i + 1 }))
    expect(await told(...all)).toEqual(all.slice(6))
    expect((await accountsAnswer(machine({ ...labelled(WORK), events: { a: STOP } }), { agents: 'all' }))?.events).toEqual([])
    expect(await accountsAnswer(machine({ ...labelled(WORK), cursor: EMAIL }), { agents: 'all' })).toBeNull()
  })

  it('stands with its agent as the last switch, and an agent with one that can\'t be so is dropped', async () => {
    expect(await known(labelled({ ...WORK, lastSwitch: { ...WENT, email: EMAIL } }, { id: 'b', lastSwitch: { ...WENT, to: EMAIL } }))).toEqual([{ ...WORK, lastSwitch: WENT }])
  })
})

describe('where the next switch would go', () => {
  it.each<[string, Json | (() => Promise<Json>), unknown]>([
    ['an account', { labels: true, after: 'Work', next: { label: 'Personal', email: EMAIL }, firstReset: null }, { to: 'Personal', firstReset: null }],
    ['none, with the first reset', { labels: true, after: 'Work', next: null, firstReset: { label: 'Work', until: RESET } }, { to: null, firstReset: RESET }],
    ['none, the others paused', { labels: true, after: 'Work', next: null, firstReset: null, paused: true }, { to: null, firstReset: null, paused: true }],
    ['none, paused by what is not true', { labels: true, after: 'Work', next: null, firstReset: null, paused: 'yes' }, { to: null, firstReset: null }],
    ['an email, and a reset that is no time', { labels: true, next: { label: EMAIL }, firstReset: { label: 'Work', until: 'soon' } }, { to: null, firstReset: null }],
    ['an older Harness', { error: 'UNSUPPORTED' }, null],
    ['a line that closed', async () => { throw new Error(EMAIL) }, null],
  ])('%s', async (_, answer, next) => {
    const here = machine(answer)
    expect(await nextAccountOf(here, 'claude', 'a')).toEqual(next)
    expect(here.asked).toEqual([['accounts_list', { labels: true, next: 'claude', agentId: 'a' }, 2_000]])
  })
})

describe('what is said of one agent', () => {
  it('is its account, limit and switch, each left out where it isn\'t known, and the reset as every time the verbs give', () => {
    const all = { account: 'Work', limit: LIMIT, switching: { to: null, by: 'auto' } } as const
    const agents = new Map<string, LabelledAgent>([['a', { id: 'a', ...all }], ['b', { id: 'b', account: null }], ['d', { id: 'd', limit: { ...LIMIT, resetsAt: null } }]])
    expect(accountOf(agents, 'a')).toEqual({ ...all, limit: { ...LIMIT, resetsAt: '2026-12-19T15:45:00.000Z' } })
    expect(accountOf(agents, 'd').limit).toEqual({ ...LIMIT, resetsAt: null })
    // The map keeps the moment itself.
    expect(agents.get('a')!.limit!.resetsAt).toBe(RESET)
    expect(JSON.stringify(accountOf(agents, 'b'))).toBe('{"account":null}')
    for (const none of [accountOf(agents, 'c'), accountOf(null, 'a')]) expect(JSON.stringify(none)).toBe('{}')
  })
})

describe('the lines of show', () => {
  const limit = (over: Partial<LabelledAgent['limit'] & object> = {}): LabelledAgent['limit'] => ({ ...LIMIT, ...over })
  it.each<[string, LabelledAgent['limit'], string]>([
    ['5-hour', limit(), '5-hour limit, resets 3:45 pm'],
    ['5-hour, no reset known', limit({ resetsAt: null }), '5-hour limit'],
    ['5-hour, its reset has passed', limit({ resetsAt: NOW }), '5-hour limit has reset, and it has not gone on'],
    ['weekly', limit({ window: 'week', resetsAt: RESET + 2 * 86_400_000 }), 'weekly limit, resets Mon 3:45 pm'],
    ['weekly, no reset known', limit({ window: 'week', resetsAt: null }), 'weekly limit'],
    ['weekly, its reset has passed', limit({ window: 'week', resetsAt: NOW - 1 }), 'weekly limit has reset, and it has not gone on'],
    ['a model\'s', limit({ window: 'model', model: 'Opus' }), 'Opus limit, resets 3:45 pm'],
    ['a model\'s, no reset known', limit({ window: 'model', model: 'Opus', resetsAt: null }), 'Opus limit'],
    ['a model\'s, its reset has passed', limit({ window: 'model', model: 'Opus', resetsAt: NOW - 1 }), 'Opus limit has reset, and it has not gone on'],
    ['a model\'s that isn\'t named', limit({ window: 'model' }), 'model limit, resets 3:45 pm'],
    ['another', limit({ window: 'other', next: null, resetsAt: RESET + 12 * 86_400_000 }), 'usage limit, resets Dec 31 3:45 pm'],
    ['another, no reset known', limit({ window: 'other', next: null, resetsAt: null }), 'usage limit'],
    ['another, its reset has passed', limit({ window: 'other', next: null, resetsAt: NOW - 1 }), 'usage limit has reset, and it has not gone on'],
  ])('at a limit: %s', (_, its, line) => {
    expect(accountLines({ account: 'Work', limit: its }, NOW)).toEqual(['account: Work', `limit: ${line}`])
  })

  it('has the hours as the computer writes them', () => {
    clock.h24 = true
    expect(accountLines({ account: 'Work', limit: limit() }, NOW)).toEqual(['account: Work', 'limit: 5-hour limit, resets 15:45'])
  })

  it('has the account alone with no limit, and nothing where there is none, or none known', () => {
    expect(accountLines({ account: 'Work' }, NOW)).toEqual(['account: Work'])
    for (const its of [undefined, {}, { account: null }, { account: null, limit: limit({ window: 'other', next: null }) }, { limit: limit() }]) expect(accountLines(its, NOW)).toEqual([])
  })

  it('on System default: nothing for a person with that account alone, also at its limit; with another to go to, both', () => {
    expect(accountLines({ account: 'System default' }, NOW)).toEqual([])
    expect(accountLines({ account: 'System default', limit: limit({ next: null }) }, NOW)).toEqual([])
    expect(accountLines({ account: 'System default', limit: limit({ next: 'Work' }) }, NOW)).toEqual(['account: System default', 'limit: 5-hour limit, resets 3:45 pm'])
  })
})
