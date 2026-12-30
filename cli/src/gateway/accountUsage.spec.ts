import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountUsageFile } from '../cable/accountUsage.js'
import { ACCOUNT_DIAL_COUNTS, ACCOUNT_USAGE_CHOICE_FILE, ACCOUNT_USAGE_FILE, type AccountUsageDay } from '../lib/dialUsageContract.js'
import { createAccountUsage, type AccountUsage, type AccountUsageDeps } from './accountUsage.js'
import { createProductUsage } from './productUsage.js'

const HOUR = 3_600_000, DAY = 24 * HOUR
const ON = { enabled: true, revision: 3, accountUsage: true }
const SECRET = 'ab'.repeat(32), DIAL = '0123456789abcdef'
let dir: string, now: number, random: number, sender: AccountUsage
let bodies: Array<{ schemaVersion: number; revision: number; machineId: string; days: AccountUsageDay[] }>
let answer: (body: { days: AccountUsageDay[] }) => { status: number; body: Record<string, unknown>; retryAfterMs?: number }
let log: string[], failed: number, reread: number
const at = (name: string) => join(dir, name)
const file = () => at(ACCOUNT_USAGE_FILE), choiceFile = () => at(ACCOUNT_USAGE_CHOICE_FILE)
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const accepted = (from: string) => (body: { days: AccountUsageDay[] }) =>
  ({ status: 200, body: { data: { accepted: true, from, taken: body.days.map(({ day }) => day) } } })
const refused = (reason: string) => () => ({ status: 200, body: { data: { accepted: false, reason } } })
const aDay = (day: string, turns = 0, voice = 1): AccountUsageDay => ({ day, system: 'macos', cli: '0.9.0', turns,
  dials: { [DIAL]: { board: 'pro', firmware: '0.1.62', counts: { connected: 1, voice_delivered: voice } } }, agents: { claude: { harness: 2 } } })
const waiting = (days: AccountUsageDay[], machineId = 'mine', startDay = '2026-12-01') => writeFileSync(file(), JSON.stringify({ version: 1,
  accounts: { [machineId]: { startDay, secret: SECRET, days: Object.fromEntries(days.map(day => [day.day, day])) } } }))
const start = (over: Partial<AccountUsageDeps> = {}) => createAccountUsage({ dataDir: dir, machineId: 'mine', system: 'macos', now: () => now, random: () => random,
  request: async (_method, _path, body) => { bodies.push(structuredClone(body) as typeof bodies[number]); return answer(body as { days: AccountUsageDay[] }) },
  failed: () => { failed++ }, choiceStale: () => { reread++ }, log: line => log.push(line), ...over })
/** The start day is known, and the next send is due. */
const going = async (days: AccountUsageDay[], startDay = '2026-12-01') => {
  answer = accepted(startDay)
  sender.choice(ON); now += 10 * 60_000; await sender.tick()
  waiting(days, 'mine', startDay); bodies = []; now += 6 * HOUR
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'harness-account-usage-')); now = Date.parse('2026-12-20T10:00:00Z'); random = 0.5
  bodies = []; log = []; failed = 0; reread = 0; answer = accepted('2026-12-21'); sender = start()
})
afterEach(() => { sender.stop(); vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }) })

it.each([
  ['the backend\'s switch is off', { enabled: true, revision: 3 }],
  ['the person\'s switch is off', { enabled: false, revision: 3, accountUsage: true }],
])('asks and writes nothing while %s, and removes what an earlier yes left', async (_, choice) => {
  writeFileSync(choiceFile(), JSON.stringify({ version: 1, machineId: 'mine', startDay: '2026-12-01' })); waiting([aDay('2026-12-19')])
  sender.choice(choice); now += DAY; await sender.tick()
  expect(bodies).toEqual([])
  expect(existsSync(choiceFile())).toBe(false)
  expect(existsSync(file())).toBe(false)
})

it('asks for the start day at the next tick, not as the choice is read, with no days, and lets the devices count from it', async () => {
  sender.choice(ON); await new Promise(setImmediate)
  expect(bodies).toEqual([])
  await sender.tick()
  expect(bodies).toEqual([{ schemaVersion: 1, revision: 3, machineId: 'mine', days: [] }])
  expect(json(choiceFile())).toMatchObject({ version: 1, machineId: 'mine', startDay: '2026-12-21' })
  await sender.tick()
  expect(bodies).toHaveLength(1)
})

it('asks nothing early after a restart or a reconnect once it has its start day', async () => {
  answer = accepted('2026-12-20'); sender.choice(ON); await sender.tick()
  waiting([aDay('2026-12-20')], 'mine', '2026-12-20'); bodies = []
  for (let i = 0; i < 3; i++) { sender.stop(); sender = start(); sender.choice(ON); await sender.tick(); sender.choice(ON); await sender.tick() }
  expect(bodies).toEqual([])
  now += 3 * HOUR; await sender.tick()
  expect(bodies).toHaveLength(1)
})

it('a thousand computers started together ask over most of a minute, never in one second', async () => {
  vi.useFakeTimers({ now, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const first = new Map<number, number>(), began = Date.now(), all: Array<{ stop(final?: boolean): unknown }> = []
  try {
    for (let i = 0; i < 1000; i++) {
      const byAccount = start({ dataDir: at(`${i}`), now: Date.now, random: () => i / 1000,
        request: async () => { if (!first.has(i)) first.set(i, Math.floor((Date.now() - began) / 1000)); return { status: 503, body: {} } } })
      all.push(createProductUsage({ file: at(`${i}.json`), now: Date.now, random: () => i / 1000, account: byAccount, write: async () => {},
        request: async (method) => ({ status: 200, body: { data: method === 'GET' ? ON : { accepted: true } } }) }))
    }
    await vi.advanceTimersByTimeAsync(61_000)
    const seconds = [...first.values()]
    expect(seconds).toHaveLength(1000)
    expect(Math.min(...seconds)).toBeGreaterThanOrEqual(10)
    expect(Math.max(...Array.from({ length: 61 }, (_, s) => seconds.filter(at => at === s).length))).toBeLessThanOrEqual(25)
  } finally { for (const one of all) void one.stop(); vi.useRealTimers() }
})

it('asks at once for an account that signed in here after another, whose days stay for its return', async () => {
  writeFileSync(choiceFile(), JSON.stringify({ version: 1, machineId: 'theirs', startDay: '2026-12-01' })); waiting([aDay('2026-12-19')], 'theirs')
  sender.choice(ON); await sender.tick()
  expect(json(choiceFile())).toMatchObject({ machineId: 'mine' })
  now += DAY; await sender.tick()
  expect(bodies.flatMap(({ days }) => days)).toEqual([])
  expect(Object.keys(json(file()).accounts)).toEqual(['theirs'])
})

it('sends the days that changed every six hours, turns as their range, and none twice', async () => {
  await going([aDay('2026-12-19', 12), aDay('2026-12-20', 50)])
  await sender.tick()
  expect(bodies.map(({ days }) => days.map(({ day, turns }) => [day, turns]))).toEqual([[['2026-12-19', 2], ['2026-12-20', 3]]])
  expect(bodies[0].days[0]).toEqual({ ...aDay('2026-12-19'), turns: 2 })
  waiting([aDay('2026-12-19', 12), aDay('2026-12-20', 50, 2)])
  now += 6 * HOUR - 1; await sender.tick()
  expect(bodies).toHaveLength(1)
  now += 1; await sender.tick()
  expect(bodies[1].days.map(({ day }) => day)).toEqual(['2026-12-20'])
  now += 6 * HOUR; await sender.tick()
  expect(bodies).toHaveLength(2)
})

it('keeps its time and what it sent over a restart', async () => {
  await going([aDay('2026-12-19')])
  await sender.tick(); sender.stop(); sender = start(); random = 0
  sender.choice(ON); now += 6 * HOUR - 1; await sender.tick()
  expect(bodies).toHaveLength(1)
  waiting([aDay('2026-12-19'), aDay('2026-12-20')]); now += 1; await sender.tick()
  expect(bodies[1].days.map(({ day }) => day)).toEqual(['2026-12-20'])
})

it('a clock that was wrong does not hold the sends back', async () => {
  await going([aDay('2026-12-20')]); now -= 3 * DAY; waiting([aDay('2026-12-17')])
  for (let i = 0; i < 7; i++) { await sender.tick(); now += HOUR }
  expect(bodies.length).toBeGreaterThan(0)
})

it('sends no other account\'s days, none from before the start day and nothing but the known names', async () => {
  await going([], '2026-12-15')
  const odd = { ...aDay('2026-12-19'), PRIVATE_CANARY: 'x', cli: 'PRIVATE_CANARY', agents: { claude: { PRIVATE_CANARY: 1 }, PRIVATE_CANARY: { terminal: 1 } },
    others: { ssh: 1, PRIVATE_CANARY: 1 }, dials: { [DIAL]: { board: 'pro', firmware: 'PRIVATE_CANARY', serial: 'PRIVATE_CANARY', counts: { used: 1, PRIVATE_CANARY: 4 } }, PRIVATE_CANARY: {} } }
  writeFileSync(file(), JSON.stringify({ version: 1, accounts: {
    mine: { startDay: '2026-12-15', secret: SECRET, days: { '2026-12-14': aDay('2026-12-14'), '2026-12-19': odd } },
    theirs: { startDay: '2026-12-14', secret: SECRET, days: { '2026-12-18': aDay('2026-12-18') } } } }))
  await sender.tick()
  expect(bodies[0].days).toEqual([{ day: '2026-12-19', system: 'macos', cli: 'unknown', turns: 0, agents: { claude: {} }, others: { ssh: 1 },
    dials: { [DIAL]: { board: 'pro', firmware: 'unknown', counts: { used: 1 } } } }])
  expect(JSON.stringify([bodies, log])).not.toMatch(/PRIVATE_CANARY|abab/)
})

it('splits more than the backend takes at once over the next ticks', async () => {
  const days = Array.from({ length: 13 }, (_, i) => aDay(`2026-12-${String(i + 8).padStart(2, '0')}`))
  for (const day of days) day.dials = Object.fromEntries([1, 2, 3, 4].map(n => [String(n).repeat(16), { board: 'pro', firmware: '0.1.62',
    counts: Object.fromEntries(ACCOUNT_DIAL_COUNTS.map(name => [name, name === 'connected' || name === 'used' ? 1 : 99_999])) }]))
  await going(days)
  for (let i = 0; i < 6; i++) { await sender.tick(); now += 60_000 }
  expect(bodies.length).toBeGreaterThan(1)
  for (const body of bodies) expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(32 * 1024)
  expect(bodies.flatMap(body => body.days.map(({ day }) => day))).toEqual(days.map(({ day }) => day))
})

it('a failed send is one line and one count, and is tried again within half an hour', async () => {
  await going([aDay('2026-12-19')])
  answer = () => ({ status: 503, body: { error: { code: 'PRIVATE_CANARY', message: 'PRIVATE_CANARY' } } })
  await sender.tick(); await sender.tick()
  expect([bodies.length, failed, log]).toEqual([1, 1, ['account usage · not sent · server']])
  answer = accepted('2026-12-01'); now += 15 * 60_000; await sender.tick()
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toEqual(bodies[0])
})

it('waits as long as a busy backend asks, at most half an hour', async () => {
  await going([aDay('2026-12-19')]); random = 0
  answer = () => ({ status: 429, body: {}, retryAfterMs: 120_000 })
  await sender.tick(); now += 119_999; await sender.tick()
  expect(bodies).toHaveLength(1)
  now += 1; await sender.tick()
  expect(bodies).toHaveLength(2)
})

it('a request that throws is a failure like any other', async () => {
  sender.stop(); sender = start({ request: async () => { throw new Error('PRIVATE_CANARY') } })
  sender.choice(ON); now += 10 * 60_000; await sender.tick()
  expect([failed, log]).toEqual([1, ['account usage · not sent · other']])
})

it('days the backend refuses as wrong are not sent again until they change', async () => {
  await going([aDay('2026-12-19')]); answer = () => ({ status: 400, body: {} })
  await sender.tick(); now += 6 * HOUR; await sender.tick()
  expect([bodies.length, failed]).toEqual([1, 1])
})

it.each(['OFF', 'NOT_YOURS', 'CHOICE_CHANGED'])('%s removes the choice, then what waits, and has the choice read again', async reason => {
  await going([aDay('2026-12-19')]); answer = refused(reason)
  await sender.tick()
  expect([existsSync(choiceFile()), existsSync(file()), failed, reread]).toEqual([false, false, 0, reason === 'CHOICE_CHANGED' ? 1 : 0])
  now += HOUR; await sender.tick()
  expect(bodies).toHaveLength(1)
})

it('off and on again elsewhere: nothing counted under the old choice is sent, and it goes', async () => {
  await going([aDay('2026-12-19')]); answer = accepted('2026-12-21')
  sender.choice({ ...ON, revision: 5 }); await sender.tick()
  expect(json(choiceFile())).toMatchObject({ startDay: '2026-12-21' })
  expect(bodies).toEqual([{ schemaVersion: 1, revision: 5, machineId: 'mine', days: [] }])
  expect(existsSync(file())).toBe(false)
})

it('on saved again while on keeps what waits', async () => {
  await going([aDay('2026-12-19')])
  sender.choice({ ...ON, revision: 4 }); await sender.tick()
  expect(json(choiceFile())).toMatchObject({ sending: { revision: 4 } })
  now += 6 * HOUR; await sender.tick()
  expect(bodies.map(({ revision, days }) => [revision, days.length])).toEqual([[4, 0], [4, 1]])
})

it('a tick during a send ends with it', async () => {
  let land!: () => void
  sender.stop(); sender = start({ request: async () => { await new Promise<void>(resolve => { land = resolve }); return accepted('2026-12-21')({ days: [] }) } })
  sender.choice(ON); now += 10 * 60_000
  void sender.tick()
  const second = sender.tick(); land(); await second
  expect(json(choiceFile())).toMatchObject({ startDay: '2026-12-21' })
})

it('a send refused because on was saved again keeps what waits and the dial\'s id, and sends it under the new choice', async () => {
  await going([aDay('2026-12-19')])
  const before = readFileSync(file(), 'utf8')
  answer = () => ({ status: 200, body: { data: { accepted: false, reason: 'CHOICE_CHANGED', enabled: true, revision: 4 } } })
  await sender.tick()
  expect(reread).toBe(1)
  expect(readFileSync(file(), 'utf8')).toBe(before)
  // Until the choice is read again nothing more goes out.
  now += 6 * HOUR; await sender.tick()
  expect(bodies).toHaveLength(1)
  answer = accepted('2026-12-01'); bodies = []
  sender.choice({ ...ON, revision: 4 }); await sender.tick()
  now += 6 * HOUR; await sender.tick()
  expect(bodies.map(({ revision, days }) => [revision, days.length])).toEqual([[4, 0], [4, 1]])
  expect(readFileSync(file(), 'utf8')).toBe(before)
})

it('a send refused as changed under the choice the settings still give waits up to half an hour at random, however often', async () => {
  await going([aDay('2026-12-20')])
  answer = () => ({ status: 200, body: { data: { accepted: false, reason: 'CHOICE_CHANGED', enabled: true, revision: 3 } } })
  for (let i = 0; i < 3; i++) {
    await sender.tick(); expect(bodies).toHaveLength(i + 1); expect(reread).toBe(i + 1)
    sender.choice(ON); now += 15 * 60_000 - 1; await sender.tick(); expect(bodies).toHaveLength(i + 1)
    now += 1
  }
  answer = accepted('2026-12-01'); await sender.tick()
  expect(bodies.at(-1)!.days.map(({ day }) => day)).toEqual(['2026-12-20'])
})

it('a send refused because of off and on again: the new start day drops what waits', async () => {
  await going([aDay('2026-12-19')])
  answer = () => ({ status: 200, body: { data: { accepted: false, reason: 'CHOICE_CHANGED', enabled: true, revision: 5 } } })
  await sender.tick()
  answer = accepted('2026-12-21'); sender.choice({ ...ON, revision: 5 }); await sender.tick()
  expect(existsSync(file())).toBe(false)
  expect(bodies.slice(1).flatMap(({ days }) => days)).toEqual([])
})

it('a first question refused as changed waits up to half an hour at random, however often', async () => {
  answer = () => ({ status: 200, body: { data: { accepted: false, reason: 'CHOICE_CHANGED', enabled: true, revision: 3 } } })
  for (let i = 0; i < 3; i++) {
    sender.choice(ON); await sender.tick(); expect(bodies).toHaveLength(i + 1)
    sender.choice(ON); now += 15 * 60_000 - 1; await sender.tick(); expect(bodies).toHaveLength(i + 1)
    now += 1
  }
})

it('sharing turned off while the choice is being written, then a stop, leaves no file', async () => {
  sender.choice(ON); now += 10 * 60_000
  const sending = sender.tick()
  // The answer is in and the write has begun; it cannot end before the event loop turns.
  for (let i = 0; i < 50; i++) await Promise.resolve()
  expect(bodies).toHaveLength(1)
  sender.choice({ enabled: false, revision: 4 }); sender.stop(); await sending
  expect(existsSync(choiceFile())).toBe(false)
})

it('a start day the backend moved is taken over, so the devices drop what is from before it', async () => {
  await going([aDay('2026-12-19')]); answer = accepted('2026-12-21')
  await sender.tick()
  expect(json(choiceFile())).toMatchObject({ startDay: '2026-12-21' })
  expect(existsSync(file())).toBe(false)
  now += 6 * HOUR; await sender.tick()
  expect(bodies.slice(1).flatMap(({ days }) => days)).toEqual([])
})

it('a start day still to come is asked for again, so a wrong one does not last', async () => {
  await going([], '9999-12-31'); answer = accepted('2026-12-21')
  await sender.tick()
  expect(json(choiceFile())).toMatchObject({ startDay: '2026-12-21' })
})

it('a day the backend does not take yet, on a clock that is ahead, is sent again', async () => {
  await going([aDay('2026-12-19'), aDay('2026-12-20')])
  answer = () => ({ status: 200, body: { data: { accepted: true, from: '2026-12-01', taken: ['2026-12-19'] } } })
  await sender.tick(); answer = accepted('2026-12-01'); now += DAY; await sender.tick()
  expect(bodies[1].days.map(({ day }) => day)).toEqual(['2026-12-20'])
  now += 6 * HOUR; await sender.tick()
  expect(bodies).toHaveLength(2)
})

it('one day the backend refuses does not take the others with it', async () => {
  await going([aDay('2026-12-18'), aDay('2026-12-19', 0, 7), aDay('2026-12-20')])
  const taken: string[] = []
  answer = body => {
    if (body.days.some(({ day }) => day === '2026-12-19')) return { status: 400, body: {} }
    taken.push(...body.days.map(({ day }) => day)); return accepted('2026-12-01')(body)
  }
  for (let i = 0; i < 8; i++) { await sender.tick(); now += 30 * 60_000 }
  expect(taken).toEqual(['2026-12-18', '2026-12-20'])
  expect(bodies).toHaveLength(4)
})

it('days left under another start day are never sent', async () => {
  // The choice was deleted and the counts refused it, then this process ended.
  waiting([aDay('2026-12-20')]); answer = accepted('2026-12-20')
  sender.choice(ON)
  expect(existsSync(file())).toBe(false)
  now += 10 * 60_000; await sender.tick()
  // Left by this account before another signed in here.
  waiting([aDay('2026-12-20')], 'mine', '2026-12-01'); now += 6 * HOUR; await sender.tick()
  expect(bodies.flatMap(({ days }) => days)).toEqual([])
})

it('an answer that comes after sharing went off, or after the stop, writes nothing', async () => {
  for (const end of [() => sender.choice({ enabled: false, revision: 4 }), () => sender.stop()]) {
    let land!: () => void
    sender.stop(); sender = start({ request: async () => { await new Promise<void>(resolve => { land = resolve }); return accepted('2026-12-21')({ days: [] }) } })
    sender.choice(ON); now += 10 * 60_000
    const sending = sender.tick(); end(); land(); await sending
    expect(existsSync(choiceFile())).toBe(false)
  }
})

it('a file that cannot be deleted is tried again', async () => {
  let refuse = true
  sender.stop(); sender = start({ remove: path => { if (refuse) throw Object.assign(new Error(path), { code: 'EPERM' }); rmSync(path, { force: true }) } })
  writeFileSync(choiceFile(), '{}'); waiting([aDay('2026-12-19')])
  sender.choice({ enabled: false, revision: 3 })
  expect(log).toEqual(['account usage · not removed · EPERM'])
  refuse = false; await sender.tick()
  expect([existsSync(choiceFile()), existsSync(file())]).toEqual([false, false])
})

it('removes days past the fourteen while nobody counts, and leaves a file the devices write alone', async () => {
  waiting([aDay('2026-12-01'), aDay('2026-12-19')], 'theirs')
  const before = readFileSync(file(), 'utf8')
  utimesSync(file(), now / 1000, now / 1000); await sender.tidy()
  expect(readFileSync(file(), 'utf8')).toBe(before)
  now += 2 * DAY; await sender.tidy()
  expect(json(file())).toEqual({ version: 1, accounts: { theirs: { startDay: '2026-12-01', secret: SECRET, days: { '2026-12-19': aDay('2026-12-19') } } } })
  // Nothing more to remove: not written again.
  utimesSync(file(), 1, 1); await sender.tidy()
  expect(statSync(file()).mtimeMs).toBe(1000)
})

it('removes a damaged file nobody writes', async () => {
  writeFileSync(file(), '{"version"'); await sender.tidy()
  expect(existsSync(file())).toBe(true)
  now = Date.now() + 2 * DAY; await sender.tidy()
  expect(existsSync(file())).toBe(false)
})

it('from a press on a dial to its row, and none left once sharing is off', async () => {
  sender.choice(ON); now += 10 * 60_000; await sender.tick()
  now = Date.parse('2026-12-21T08:00:00Z')
  const devices = new AccountUsageFile({ file: file(), choiceFile: choiceFile(), now: () => now, after: () => () => {}, machineId: () => 'mine', signedIn: () => true,
    hadDial: () => true, greetedAt: () => now, dial: () => 'SERIAL-1', system: 'macos', cli: '0.9.0', log: () => {} })
  devices.dials([{ id: 'SERIAL-1', mac: '02:00:00:00:00:01', board: 'pro', fw: '0.1.62', attached: true }])
  devices.count(devices.dial(), 'press_reply'); devices.turn(); devices.close()
  now += 6 * HOUR; await sender.tick()
  expect(bodies[1].days).toEqual([{ day: '2026-12-21', system: 'macos', cli: '0.9.0', turns: 1, agents: {},
    dials: { [Object.keys(bodies[1].days[0].dials)[0]]: { board: 'pro', firmware: '0.1.62', counts: { connected: 1, press_reply: 1 } } } }])
  expect(JSON.stringify(bodies)).not.toMatch(/SERIAL|02:00/)
  sender.choice({ enabled: false, revision: 4 })
  expect([existsSync(choiceFile()), existsSync(file())]).toEqual([false, false])
})
