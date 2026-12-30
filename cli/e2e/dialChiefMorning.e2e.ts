/**
 * How soon Chief is there (devices/harness-pro/docs/chief.md): in the morning, when the Pro was unplugged in the evening and Harness ran
 * on without it for ten hours, and after Harness starts again, as with every new build. The real daemon with its clock moved on, a Pro on
 * a pseudo-terminal, the voice and the transcriber on 127.0.0.1, and a Chief that is this test.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import type { ChiefLine } from '../src/chief/types.js'
import { createChiefClient, type ChiefClient } from '../src/devices/chiefClient.js'
import { newIdentity } from '../src/lib/e2ee/core.js'
import { ChiefPro } from './harness/chiefPro.js'
import { ChiefRelay } from './harness/chiefRelay.js'
import { CLI_ROOT, until, type IsolatedDaemon } from './harness/daemon.js'
import { FakeBackend } from './harness/fakeBackend.js'
import { signedInDaemon } from './harness/fleet.js'

const MACHINE = { machineId: 'c1'.repeat(16), computerId: 'e2e-computer-0000-0000-0000000000c1', name: 'studio', token: 'e2e-token-machine-c', identity: newIdentity() }
const NIGHT_MS = 10 * 60 * 60_000

describe('Chief is there at once', () => {
  let folder = '', dials = '', clock = ''
  let backend: FakeBackend, relay: ChiefRelay, daemon: IsolatedDaemon, pro: ChiefPro, chief: ChiefClient
  let line: { close(): void }
  const lines: ChiefLine[] = []
  let clips = 0

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'chief-morning-'))
    dials = join(folder, 'dials.json')
    clock = join(folder, 'clock')
    writeFileSync(dials, '[]')
    writeFileSync(clock, '0')
    relay = await ChiefRelay.start()
    backend = await FakeBackend.start()
    backend.addMachine(MACHINE)
    backend.speechStream = { wordMs: 20, finalMs: 280 }
    daemon = await signedInDaemon(backend, MACHINE, { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dials, HARNESSD_TEST_FAULTS: 'chief.process',
      NODE_OPTIONS: `--import ${join(CLI_ROOT, 'e2e/harness/clockShift.mjs')}`, E2E_CLOCK_SHIFT_FILE: clock })
    relay.serves(daemon.env.HOME!)
    await daemon.start()
    await until('its sign-in to be there', () => backend.nodeUp(MACHINE.machineId) || null, 60_000)
    chief = createChiefClient(daemon.dataDir)
    line = chief.openChief((one) => lines.push(one))
    pro = await ChiefPro.open({ backend })
  })
  afterAll(async () => {
    line?.close()
    await pro?.close()
    await daemon?.close()
    await backend?.close()
    await relay?.close()
    rmSync(folder, { recursive: true, force: true })
  })

  const plug = async () => {
    writeFileSync(dials, JSON.stringify([{ serial: 'E2E-PRO', path: pro.path }]))
    const since = pro.dial.messages.length, at = performance.now()
    pro.dial.keepGreeting()
    const when = async (t: string) => { await until(t, () => pro.dial.messages.slice(since).some((m) => m.t === t) || null, 30_000, 5); return Math.round(performance.now() - at) }
    return { since, when }
  }
  /** They say [words] with a tap, and Chief answers what it heard. */
  const talk = async (words: string, answer: string) => {
    const from = lines.length, before = pro.heard.length, at = performance.now()
    backend.speech = words
    pro.touch()
    pro.speak()
    const { heard } = await until('Chief to hear them', () => lines.slice(from).find((one) => 'heard' in one) ?? null, 20_000, 5) as { heard: { id: string; text: string } }
    const known = Math.round(performance.now() - at)
    expect(heard.text).toBe(words)
    expect(await chief.say({ id: ++clips, text: answer, answers: heard.id, ends: true })).toBe(true)
    expect((await pro.says(before)).text).toBe(answer)
    return { known, spoke: Math.round(performance.now() - at) }
  }
  const streams = () => daemon.log().split('\n').filter((one) => one.includes('voice stream ')).map((one) => /open=(\d+|-)/.exec(one)![1])

  beforeEach(() => {
    onTestFailed(() => { console.log(daemon.log().split('\n').filter((one) => /chief|cable|voice/.test(one)).slice(-60).join('\n')); console.log(JSON.stringify(lines)) })
  })

  it('in the morning as in the evening: with the greeting, and what they say first is heard from its first sound on', async () => {
    await chief.list([{ id: 'd1', topic: 'Phone prices', agent: 'button edge', since: Math.round(Date.now() / 1_000) }])
    const opened = backend.speechOpened
    await (await plug()).when('chief.ready')
    // It is opened as the Pro is plugged in, and nobody taps in the same hundredth of a second.
    const isOpen = async (before: number) => { await until('its stream to be open before they tap', () => backend.speechOpened > before || null, 10_000, 2) }
    await isOpen(opened)
    await talk('What waits?', 'The phone prices.')

    writeFileSync(dials, '[]')
    await pro.lose()
    await until('it to be gone', () => lines.some((one) => 'pro' in one && !one.pro) || null, 20_000, 20)
    writeFileSync(clock, String(Number(readFileSync(clock, 'utf8')) + NIGHT_MS))
    // What a computer does whose clock moved on so far is over by then.
    await new Promise((resolve) => setTimeout(resolve, 5_000))

    const overnight = backend.speechOpened, morning = await plug()
    const [welcome, ready, list] = [await morning.when('welcome'), await morning.when('chief.ready'), await morning.when('chief.list')]
    await isOpen(overnight)
    const first = await talk('Good morning, what waits?', 'Still the phone prices.')
    console.log(`ready ${ready - welcome} ms after the welcome, the list ${list - welcome}; words known ${first.known} ms after the tap, answered ${first.spoke}`)
    expect(ready - welcome).toBeLessThan(500)
    // Its stream was open before its sound. Its line comes once the recording is over, and with a pause behind it the answer is there before.
    await until('a line for each', () => streams().length === 2 || null, 10_000, 20)
    expect(streams()).toEqual(['0', '0'])
  })

  // In a session a Pro greets once in 15 s, and Harness was back within that: a tap went to nobody until then.
  it('when Harness starts again: the Pro greets as its port is opened, not at its next keepalive', async () => {
    const since = pro.dial.messages.length
    await daemon.restart()
    await pro.dial.next((m) => m.t === 'hello', 60_000, 'that it should greet', since)
    const asked = performance.now()
    await pro.dial.next((m) => m.t === 'welcome', 20_000, 'its welcome', since)
    const welcomed = Math.round(performance.now() - asked)
    await pro.dial.next((m) => m.t === 'chief.ready', 20_000, 'chief.ready', since)
    console.log(`welcomed ${welcomed} ms after it was asked, Chief there after ${Math.round(performance.now() - asked)}`)
    expect(welcomed).toBeLessThan(2_000)
    const heard = pro.dial.messages.slice(since).map(({ t }) => String(t)), [last, first] = [heard.slice(0, heard.indexOf('hello')), heard.slice(heard.indexOf('hello'))].map((some) => some.filter((t) => t.startsWith('chief.')))
    // As Harness ends it is told that Chief is gone.
    expect(last).toEqual(['chief.gone'])
    // What it heard first of the next: that the one it knew is gone, or that a talk it may be in is over where that is there already.
    expect(first!.slice(0, 2)).toEqual([expect.stringMatching(/^chief\.(gone|over)$/), 'chief.control'])
    await until('its sign-in to be there', () => backend.nodeUp(MACHINE.machineId) || null, 60_000)
    await talk('And now?', 'Here I am.')
  })
})
