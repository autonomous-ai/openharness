/**
 * One talk on two Pros at two computers (devices/harness-pro/docs/chief.md, One Chief, every computer): two real daemons on
 * one account, linked end to end encrypted through the fake relay, a Harness Pro on each, and a Chief on each that is this
 * test. Chief begins where they were last and nowhere else, a tap on the other Pro takes the talk over, and the Chief that
 * is not talked with knows that a talk is on. The Chief that thinks has its own stories (chiefComputers.e2e.ts).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import type { ChiefLine } from '../src/chief/types.js'
import { createChiefClient, type ChiefClient } from '../src/devices/chiefClient.js'
import { ChiefPro } from './harness/chiefPro.js'
import { ChiefRelay } from './harness/chiefRelay.js'
import { until, type IsolatedDaemon } from './harness/daemon.js'
import { startFleet, type Fleet } from './harness/fleet.js'

/** A computer with its Pro, and what its Chief was told, each line with when it came. */
interface Desk { daemon: IsolatedDaemon; dials: string; pro: ChiefPro; chief: ChiefClient; line: { close(): void }; told: Array<{ at: number; line: ChiefLine }> }

describe('One talk on two Pros at two computers', () => {
  let folder = ''
  let fleet: Fleet
  let relay: ChiefRelay
  let studio: Desk, laptop: Desk
  let clips = 0

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'chief-talk-'))
    relay = await ChiefRelay.start()
    const dials = ['a', 'b'].map((name) => join(folder, `${name}.json`))
    for (const path of dials) writeFileSync(path, '[]')
    const env = (path: string) => ({ CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: path, HARNESSD_TEST_FAULTS: 'chief.process' })
    fleet = await startFleet({ mutual: true, envA: env(dials[0]!), envB: env(dials[1]!) });
    [studio, laptop] = await Promise.all([fleet.a, fleet.b].map(async ({ daemon }, at): Promise<Desk> => {
      const told: Desk['told'] = []
      relay.serves(daemon.env.HOME!)
      const pro = await ChiefPro.open({ backend: fleet.backend, mac: `e2:e0:00:00:00:0${at + 1}` })
      writeFileSync(dials[at]!, JSON.stringify([{ serial: `E2E-PRO-${at}`, path: pro.path }]))
      pro.dial.keepGreeting()
      await pro.dial.next((m) => m.t === 'agents.end', 60_000, 'its greeting')
      const chief = createChiefClient(daemon.dataDir), line = chief.openChief((one) => told.push({ at: Date.now(), line: one }))
      await pro.dial.next((m) => m.t === 'chief.ready', 15_000, 'chief.ready')
      return { daemon, dials: dials[at]!, pro, chief, line, told }
    })) as [Desk, Desk]
    // Each has heard the other: from here on one of the two thinks.
    await until('one Chief to think', () => [studio, laptop].filter(({ told }) => told.findLast(({ line }) => 'thinks' in line)?.line).length === 2 || null, 30_000, 50)
  })
  afterAll(async () => {
    for (const desk of [studio, laptop]) { desk?.line.close(); await desk?.pro.close() }
    await fleet?.close()
    await relay?.close()
    rmSync(folder, { recursive: true, force: true })
  })
  beforeEach(() => {
    onTestFailed(() => {
      for (const { name, daemon } of [fleet.a, fleet.b]) console.log(`---- ${name}\n${daemon.log().split('\n').filter((each) => /chief/.test(each)).slice(-30).join('\n')}`)
    })
  })

  /** They touch its Pro, more than half a minute after they last did: it tells of that at once. */
  const touches = ({ pro }: Desk): number => { pro.dial.send({ t: 'chief.control', op: 'seen', id: 0 }); return Date.now() }
  /** A tap on its light. */
  const taps = ({ pro }: Desk): number => { pro.touch(); return Date.now() }
  /** The next line to the Chief of [desk] that is just [line], since [since], and how long after that it came. */
  const hears = async (desk: Desk, line: ChiefLine, since: number): Promise<number> =>
    (await until(`${desk === studio ? 'the studio' : 'the laptop'} to be told ${JSON.stringify(line)}`, () => desk.told.find((one) => one.at >= since && JSON.stringify(one.line) === JSON.stringify(line)) ?? null, 10_000, 5)).at - since
  /** Chief says it with nothing asked: it begins a talk, or goes on in one. */
  const begins = (desk: Desk): Promise<boolean> => desk.chief.say({ id: ++clips, text: 'Got a minute? It is about the phone prices.' })
  /** And they see that it is over: a tap within 0.4 s of that is still for that talk. */
  const ends = async (desk: Desk): Promise<void> => {
    await hears(desk, { over: 'tap' }, taps(desk))
    await new Promise((resolve) => setTimeout(resolve, 500))
  }

  it('Chief begins where they were last and not at the other, and the other knows that a talk is on until it is over', async () => {
    for (const [here, there] of [[studio, laptop], [laptop, studio], [studio, laptop]] as const) {
      const touched = touches(here), told = await hears(there, { seen: true }, touched), since = here.pro.heard.length
      expect(await begins(there)).toBe(false)
      expect(await begins(here)).toBe(true)
      await hears(there, { talks: true }, touched)
      await here.pro.says(since)
      // Neither begins another meanwhile.
      expect(await begins(there)).toBe(false)
      const ended = Date.now()
      await ends(here)
      await hears(there, { talks: false }, ended)
      console.log(`a touch here was known there after ${told} ms`)
      expect(there.pro.talks.filter(({ at }) => at >= touched)).toEqual([])
    }
  })

  it('a tap on the other Pro takes it over: here it is over on the glass and for Chief, and there it goes on', async () => {
    await hears(laptop, { talks: true }, taps(studio))
    for (const [from, to] of [[studio, laptop], [laptop, studio]] as const) {
      const tapped = taps(to)
      const glass = until('the talk to be over on the glass', () => (from.pro.talk ? null : from.pro.talks.at(-1)!), 10_000, 5)
      const [was] = await Promise.all([glass, hears(from, { over: 'elsewhere' }, tapped), hears(from, { talks: true }, tapped), hears(to, { talks: false }, tapped)])
      expect(was.over).toBe('elsewhere')
      console.log(`the first Pro was let go ${was.overAt! - tapped} ms after a tap on the other`)
      expect([from.pro.isListening, to.pro.isListening]).toEqual([false, true])
      // It is one talk: they lead there, and with nothing said Chief goes on in it. Here it says nothing.
      await hears(to, { nothing: true }, tapped)
      expect(await begins(from)).toBe(false)
      const since = to.pro.heard.length
      expect(await begins(to)).toBe(true)
      await to.pro.says(since)
    }
    // Another touch of the other Pro is none of the talk's.
    await hears(studio, { seen: true }, touches(laptop))
    expect(studio.pro.talk).not.toBeNull()
    await ends(studio)
  })

  it('a Pro that is unplugged is where they were no more: Chief begins at the other, untouched', async () => {
    await hears(laptop, { seen: true }, touches(studio))
    expect(await begins(laptop)).toBe(false)
    writeFileSync(studio.dials, '[]')
    await studio.pro.lose()
    const since = laptop.pro.heard.length
    await until('Chief to begin at the laptop', async () => await begins(laptop) || null, 20_000, 100)
    await laptop.pro.says(since)
    await ends(laptop)
    expect([studio.pro.broken, laptop.pro.broken]).toEqual([[], []])
  })
})
