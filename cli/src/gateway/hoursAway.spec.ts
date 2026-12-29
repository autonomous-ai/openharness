/**
 * A computer hours away from any network, then back: the gateway's process as its master starts it, the real sign-in
 * renewal and the real link, against a backend on this computer, on the test's own clock.
 *
 * Back on the network, the name can stay "not found" long after: macOS keeps a failed answer, and renews it for up to
 * 3,600 s × 1.25, 75 minutes (#6192).
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { AuthSessionManager } from '../lib/authRefresh.js'
import { readStored, writeAuthSession } from '../lib/authSession.js'
import { backendHttpBase } from '../lib/backendHttpBase.js'
import { BACKEND, certificateFor, fakeBackend, LOOPBACK, startProcessOf, SystemLookup, trust } from '../testing/backendByName.js'
import { UpstreamLink } from './upstream.js'

// The start only: no socket is opened, and the console and the output every test here shares stay as they are.
vi.mock('../lib/localSocket.js', async (real) => ({ ...await real<object>(), unixSocketPath: () => '/data/daemon-18473.sock' }))
vi.mock('../lib/log.js', async (real) => ({ ...await real<object>(), installTimestampedConsole: () => {}, ignoreLogWriteErrors: () => {} }))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NAME_STAYS_LOST = 75 * MINUTE
const RENEWAL = '/api/auth/refresh'
const USING = '[backend] the server\'s name was not found (ENOTFOUND) — using its last known address'
const NO_LONGER = / — its last known address is no longer used$/

const certificate = certificateFor(BACKEND)
const backendUrl = env.BACKEND_WS_URL
let distrust = (): void => {}
beforeAll(() => { distrust = trust(certificate) })
afterAll(() => { distrust(); env.BACKEND_WS_URL = backendUrl })
let over: Array<() => unknown> = []
afterEach(async () => {
  for (const end of over.splice(0)) await end()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A signed-in computer whose link is up, and its clock, which moves only from one of the link's waits to the next. */
async function linkedComputer() {
  const lookup = new SystemLookup().use()
  lookup.names.set(BACKEND, [LOOPBACK])
  const backend = await fakeBackend(certificate)
  over = [() => backend.close(), () => lookup.restore()]
  // `fetch` starts one timer at its first request and keeps it for all its limits: started under the test's clock, a limit
  // would run out while a connection is being made.
  await (await fetch(`https://${BACKEND}:${backend.port}/`)).text()
  // `performance` too: a connection a loaded machine held up for 3 seconds leaves the address alone for 10 of the test's
  // own seconds, not for 10 real ones, in which its clock goes on for hours.
  const real = performance.now.bind(performance)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  // The waits fall evenly between the shortest and the longest, the same in every run.
  let last = 0
  vi.spyOn(Math, 'random').mockImplementation(() => (last = (last + 0.618) % 1))
  const lines: string[] = []
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...said) => { lines.push(said.join(' ')) })
  over.unshift(await startProcessOf('gateway', `wss://${BACKEND}:${backend.port}`))
  writeAuthSession({ version: 1, accessToken: 'first', refreshToken: 'hnr_kept', expiresAt: Date.now() - 1, autonomousEnv: 'prod', computerId: 'c', updatedAt: 0 })
  let linked = false
  const link = new UpstreamLink({ machineId: 'x', auth: new AuthSessionManager(backendHttpBase()), events: {
    down() {}, binary() {}, up() {}, gone() {}, status: (on) => { linked = on }, revoked() {}, busy() {}, localClients: () => ({ desktop: 0, tui: 0 }),
  } })
  over.unshift(() => link.stop())

  /** Until [done] or the link waits for its next try: a try under way ends in its own time, the clock standing still. */
  const tried = async (done: () => boolean): Promise<void> => {
    const stuck = real() + 20_000
    while (!done() && !vi.getTimerCount()) {
      if (real() > stuck) throw new Error('neither a try nor a wait: the link is stuck')
      await new Promise((resolve) => { setImmediate(resolve) })
    }
  }
  /** Until [done], the clock going from the end of one wait to the end of the next. */
  const until = async (done: () => boolean): Promise<void> => {
    for (await tried(done); !done(); await tried(done)) vi.advanceTimersToNextTimer()
  }
  const computer = {
    lookup, backend, lines, until, linked: () => linked,
    /** [ms] go by, and what comes next finds the link waiting, its last try over. */
    pass: async (ms: number) => { const end = Date.now() + ms; await until(() => Date.now() >= end); await tried(() => linked) },
    /** Awake and linked, or asleep: the hours go by with nothing tried. */
    jump: (ms: number) => { vi.setSystemTime(Date.now() + ms) },
    /** How long until the link is up: at most [within], or a little more when it is not. */
    linkedAfter: async (within: number): Promise<number> => {
      const since = Date.now()
      await until(() => linked || Date.now() - since > within)
      return Date.now() - since
    },
    lose: async () => {
      backend.network(false)
      lookup.names.set(BACKEND, 'ENOTFOUND')
      await until(() => !linked)
    },
    cut: async () => { backend.cut(); await until(() => !linked) },
    renewals: () => backend.reached.filter((path) => path === RENEWAL).length,
  }
  link.connect()
  await until(() => linked)
  return computer
}

/** The most lookups of the backend's name in any one minute. */
const busiestMinute = (asked: Array<{ name: string; at: number }>): number => {
  const tries = asked.filter(({ name }) => name === BACKEND).map(({ at }) => at)
  return Math.max(...tries.map((from) => tries.filter((at) => at >= from && at < from + MINUTE).length))
}

it('links within a minute of the network coming back after hours away, with its name still not found for a good hour', async () => {
  const computer = await linkedComputer()
  await computer.lose()
  await computer.pass(4 * HOUR)
  computer.backend.network(true)
  expect(await computer.linkedAfter(NAME_STAYS_LOST)).toBeLessThan(MINUTE)
  // One line for the hours: a refused connection's own error no longer says that the name was not found.
  expect(computer.lines.filter((line) => line === USING)).toHaveLength(1)
  expect(computer.lines.filter((line) => NO_LONGER.test(line))).toEqual([])
  expect(computer.lines.join('\n')).not.toMatch(/backend\.test|127\.0\.0\.1/)
})

it('links by the last known address for 2 hours from the first connection that worked by it, then is as if there were none until the name is found', async () => {
  const computer = await linkedComputer()
  await computer.lose()
  // Longer than the 2 hours: they do not run while no connection works.
  await computer.pass(4 * HOUR)
  computer.backend.network(true)
  expect(await computer.linkedAfter(NAME_STAYS_LOST)).toBeLessThan(MINUTE)
  // A later connection by it does not start them again.
  computer.jump(HOUR + 50 * MINUTE)
  await computer.cut()
  expect(await computer.linkedAfter(NAME_STAYS_LOST)).toBeLessThan(MINUTE)
  // The link made before the end outlives it.
  computer.jump(HOUR)
  const [link] = computer.backend.sockets.clients
  await new Promise((answered) => { link.once('pong', answered); link.ping() })
  expect(computer.linked()).toBe(true)
  expect(computer.lines.filter((line) => NO_LONGER.test(line))).toEqual([])
  // And once it is lost, the name alone counts again.
  await computer.cut()
  const reached = computer.backend.reached.length
  await computer.pass(HOUR)
  expect(computer.linked()).toBe(false)
  expect(computer.backend.reached).toHaveLength(reached)
  expect(computer.lines.filter((line) => line === USING)).toHaveLength(1)
  expect(computer.lines.filter((line) => NO_LONGER.test(line)))
    .toEqual(['[backend] the server\'s name was not found (ENOTFOUND) for 2 hours — its last known address is no longer used'])
  // Found once, it is known again.
  computer.lookup.names.set(BACKEND, [LOOPBACK])
  expect(await computer.linkedAfter(NAME_STAYS_LOST)).toBeLessThan(MINUTE)
  computer.lookup.names.set(BACKEND, 'ENOTFOUND')
  await computer.cut()
  expect(await computer.linkedAfter(NAME_STAYS_LOST)).toBeLessThan(MINUTE)
  expect(computer.lines.filter((line) => line === USING)).toHaveLength(2)
  expect(computer.lines.join('\n')).not.toMatch(/backend\.test|127\.0\.0\.1/)
})

it('gives the last known address up 2 hours on, whatever the clock was set back by meanwhile', async () => {
  const computer = await linkedComputer()
  computer.lookup.names.set(BACKEND, 'ENOTFOUND')
  await computer.cut()
  expect(await computer.linkedAfter(HOUR)).toBeLessThan(MINUTE)
  computer.jump(-5 * HOUR)
  await computer.cut()
  expect(await computer.linkedAfter(HOUR)).toBeLessThan(MINUTE)
  computer.jump(2 * HOUR)
  await computer.cut()
  expect(await computer.linkedAfter(HOUR)).toBeGreaterThan(HOUR)
  expect(computer.lines.filter((line) => NO_LONGER.test(line))).toHaveLength(1)
})

it('links within a minute when the name is back with the network, after at most 12 tries in any minute, its sign-in still on disk and unmarked', async () => {
  const computer = await linkedComputer()
  await computer.lose()
  await computer.pass(4 * HOUR)
  const signIn = readStored()
  expect(signIn).toMatchObject({ session: { refreshToken: 'hnr_kept' }, signedOut: null })
  computer.backend.network(true)
  computer.lookup.names.set(BACKEND, [LOOPBACK])
  expect(await computer.linkedAfter(HOUR)).toBeLessThan(MINUTE)
  expect(busiestMinute(computer.lookup.asked)).toBeLessThanOrEqual(12)
  expect(readStored()).toMatchObject({ session: { refreshToken: 'hnr_kept' }, signedOut: null })
})

it('links within a minute of waking from hours asleep, the clock jumping at once', async () => {
  const computer = await linkedComputer()
  await computer.lose()
  computer.jump(4 * HOUR)
  computer.backend.network(true)
  computer.lookup.names.set(BACKEND, [LOOPBACK])
  expect(await computer.linkedAfter(HOUR)).toBeLessThan(MINUTE)
})

it('marks a sign-in whose renewal the backend refuses (401), keeps it on disk, and does not ask again', async () => {
  const computer = await linkedComputer()
  computer.jump(2 * HOUR)
  computer.backend.answer = { status: 401, body: { success: false } }
  const before = computer.renewals()
  await computer.cut()
  await computer.pass(HOUR)
  expect(readStored()).toMatchObject({ session: { refreshToken: 'hnr_kept' }, signedOut: { reason: 'refresh-refused' } })
  expect(computer.renewals()).toBe(before + 1)
  expect(computer.linked()).toBe(false)
})
