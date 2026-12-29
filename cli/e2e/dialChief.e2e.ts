/**
 * Chief at the computer's end of a Harness Pro (devices/harness-pro/docs/chief.md): the real daemon and its real devices
 * process, a Pro on a pseudo-terminal that keeps the firmware's rules (harness/chiefPro.ts), the voice on 127.0.0.1
 * (harness/chiefRelay.ts), and a Chief that is this test, on the client Chief's process has (devices/chiefClient.ts).
 * What the person says goes in and reaches Chief alone; what Chief says comes out of the speaker; what it sends reaches an
 * agent in a pane, or is refused with the reason. The Chief that thinks has its own stories.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ChiefLine } from '../src/chief/types.js'
import { createChiefClient, type ChiefClient } from '../src/devices/chiefClient.js'
import { newIdentity } from '../src/lib/e2ee/core.js'
import { ChiefPro } from './harness/chiefPro.js'
import { ChiefRelay, KEY } from './harness/chiefRelay.js'
import { LocalClient } from './harness/client.js'
import { until, type IsolatedDaemon } from './harness/daemon.js'
import { FakeBackend } from './harness/fakeBackend.js'
import { signedInDaemon } from './harness/fleet.js'

const MACHINE = { machineId: 'c1'.repeat(16), computerId: 'e2e-computer-0000-0000-0000000000c1', name: 'studio', token: 'e2e-token-machine-c', identity: newIdentity() }

describe('Chief on a Harness Pro\'s cable', () => {
  let folder = '', dials = ''
  let backend: FakeBackend
  let relay: ChiefRelay
  let daemon: IsolatedDaemon
  let window: LocalClient
  let pro: ChiefPro
  let chief: ChiefClient
  let line: { close(): void }
  const lines: ChiefLine[] = []
  const said = () => lines.flatMap((one) => 'said' in one ? [one.said] : [])
  const heard = () => lines.flatMap((one) => 'heard' in one ? [one.heard] : [])
  const touches = () => lines.filter((one) => 'touch' in one)
  let clips = 0

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'chief-cable-'))
    dials = join(folder, 'dials.json')
    writeFileSync(dials, '[]')
    relay = await ChiefRelay.start()
    backend = await FakeBackend.start()
    backend.addMachine(MACHINE)
    // Chief is this test: its own process is not started.
    daemon = await signedInDaemon(backend, MACHINE, { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dials, HARNESSD_TEST_FAULTS: 'chief.process' })
    const config = join(daemon.env.HOME!, '.config', 'harness')
    mkdirSync(config, { recursive: true, mode: 0o700 })
    writeFileSync(join(config, 'pro-relay.key'), relay.keyFile, { mode: 0o600 })
    await daemon.start()
    window = await LocalClient.connect(daemon, { machineId: MACHINE.machineId })
    pro = await ChiefPro.open()
    writeFileSync(dials, JSON.stringify([{ serial: 'E2E-PRO', path: pro.path }]))
    pro.dial.keepGreeting()
    await pro.dial.next((m) => m.t === 'welcome', 60_000, 'its welcome')
  })
  afterAll(async () => {
    line?.close()
    window?.close()
    await pro?.close()
    await daemon?.close()
    await backend?.close()
    await relay?.close()
    rmSync(folder, { recursive: true, force: true })
  })

  it('the Pro is told of Chief once Chief is there, never before', async () => {
    await pro.dial.next((m) => m.t === 'agents.end', 30_000, 'the greeting to end')
    expect(pro.dial.messages.filter(({ t }) => String(t).startsWith('chief.'))).toEqual([])
    chief = createChiefClient(daemon.dataDir)
    await chief.chiefLight(2)
    line = chief.openChief((one) => lines.push(one))
    await pro.dial.next((m) => m.t === 'chief.ready', 15_000, 'chief.ready')
    await pro.light(2)
    await until('Chief to hear of the Pro', () => lines.some((one) => 'pro' in one && one.pro) || null, 15_000, 50)
    await chief.chiefKeys(['b', 'a'])
    await pro.dial.next((m) => m.t === 'chief.keys' && JSON.stringify(m.ids) === '["b","a"]', 15_000, 'Live\'s order')
  })

  it('a voice note goes in, and a clip comes out', async () => {
    backend.speech = 'What waits on me about the zebra?'
    pro.speak()
    const note = await until('Chief to hear the note', () => heard().at(-1) ?? null, 30_000, 50)
    expect(note.text).toBe('What waits on me about the zebra?')
    expect(await chief.chiefSay({ id: ++clips, text: 'Two things. The beta first. Open it to everyone tonight?', answers: note.id, listen: true })).toBe(true)
    const clip = await pro.says(0)
    expect(clip).toMatchObject({ text: 'Two things. The beta first. Open it to everyone tonight?', answer: true, listen: true })
    await until('Chief to hear that it was said', () => said().at(-1) ?? null, 15_000, 50)
    expect(said()).toEqual([{ id: clips, ok: true }])
  })

  it('one word is heard as well as a sentence', async () => {
    backend.speech = 'Yes.'
    const before = heard().length
    pro.speak()
    await until('the word', () => heard()[before] ?? null, 30_000, 50)
    expect(heard()[before]!.text).toBe('Yes.')
    await chief.chiefEnd()
    await pro.dial.next((m) => m.t === 'chief.end' && m.missed === undefined, 15_000, 'chief.end')
  })

  it('a note nobody can make out ends on the Pro at once, and Chief is told', async () => {
    backend.speech = ''
    const before = heard().length
    pro.speak()
    await until('the note to end', () => pro.missed || null, 30_000, 50)
    expect(heard()[before]).toMatchObject({ text: '' })
  })

  it('what is longer than a clip is said up to its last whole sentence that fits', async () => {
    const sentence = (n: number) => `Part ${n} is ready and every check of it has passed since this morning.`
    const all = [1, 2, 3, 4, 5].map(sentence)
    const before = pro.heard.length
    expect(await chief.chiefSay({ id: ++clips, text: all.join(' '), listen: false })).toBe(true)
    const clip = await pro.says(before)
    // The fake voice says 15 letters a second, so 240 fit: three of these, never part of a fourth.
    expect(clip.text).toBe(all.slice(0, 3).join(' '))
    expect(clip.bytes).toBeLessThanOrEqual(16 * 32_000)
  })

  it('each touch reaches Chief, and one of a waiting tile says whose it is', async () => {
    const before = touches().length
    pro.tap()
    pro.tap(3)
    pro.tap(0, 'agent-1')
    pro.later()
    await until('four touches', () => touches().length >= before + 4 || null, 15_000, 50)
    expect(touches().slice(before)).toEqual([{ touch: 'next', light: 0 }, { touch: 'next', light: 3 }, { touch: 'next', light: 0, agent: 'agent-1' }, { touch: 'later' }])
  })

  it('quiet, Chief does not speak first, and a touch still makes it speak', async () => {
    pro.setQuiet(true)
    await until('Chief to hear that it is quiet', () => lines.some((one) => 'pro' in one && one.quiet) || null, 15_000, 50)
    expect(await chief.chiefSay({ id: ++clips, text: 'The build is red.', listen: false })).toBe(false)
    const before = pro.heard.length, taps = touches().length
    pro.tap()
    await until('the touch', () => touches().length > taps || null, 15_000, 50)
    expect(await chief.chiefSay({ id: ++clips, text: 'The build is red.', listen: false })).toBe(true)
    expect((await pro.says(before)).text).toBe('The build is red.')
    pro.setQuiet(false)
    await until('Chief to hear that it is not', () => { const last = lines.findLast((one) => 'pro' in one); return last && 'pro' in last && !last.quiet || null }, 15_000, 50)
  })

  it('a touch cuts Chief off, and it is told so', async () => {
    pro.hold = true
    expect(await chief.chiefSay({ id: ++clips, text: 'This one is cut off before its end.', listen: false })).toBe(true)
    await until('the clip to land', () => pro.speaking || null, 15_000, 50)
    pro.cut()
    pro.hold = false
    await until('its end', () => said().find(({ id }) => id === clips) ?? null, 15_000, 50)
    expect(said().find(({ id }) => id === clips)).toEqual({ id: clips, ok: false })
  })

  it('what Chief sends reaches the agent, and only then is the light green', async () => {
    const cwd = join(daemon.projectsDir, 'api')
    mkdirSync(cwd, { recursive: true })
    const { agent } = await window.request<{ agent: { id: string } }>('agent_create', { engine: 'claude', cwd, bypassPermission: true, name: 'api' }, 90_000)
    await until('its conversation', async () => {
      const { agents } = await window.request<{ agents: Array<{ id: string; sessionId?: string; status?: string }> }>('agents_list', {}, 30_000)
      const found = agents.find(({ id }) => id === agent.id)
      return found?.sessionId && found.status === 'active' ? found : null
    }, 60_000, 250)
    const greens = pro.greens, since = window.frames.length
    expect(await chief.chiefSend({ agentId: agent.id, text: 'Open the beta to everyone but Europe.' })).toEqual({ ok: true, held: false })
    const turn = await window.waitFor((f) => f.type === 'turn_started' && f.agentId === agent.id, 45_000, 'its turn', since)
    expect(turn.payload?.userMessage).toBe('Open the beta to everyone but Europe.')
    await until('the green light', () => pro.greens === greens + 1 || null, 15_000, 50)
    // The one spoken to is first on Live at once.
    await pro.dial.next((m) => m.t === 'chief.keys' && (m.ids as string[])[0] === agent.id, 15_000, 'Live\'s order')

    expect(await chief.chiefSend({ agentId: 'nobody', text: 'Hello?' })).toMatchObject({ ok: false, reason: expect.stringMatching(/\.$/) })
    expect(pro.greens).toBe(greens + 1)
  })

  it('Chief gone, the Pro is told, and again when it is back', async () => {
    const since = pro.dial.messages.length
    line.close()
    await pro.dial.next((m) => m.t === 'chief.gone', 15_000, 'chief.gone', since)
    // Nobody is there to answer: the light does not think on.
    const back = pro.dial.messages.length
    line = chief.openChief((one) => lines.push(one))
    await pro.dial.next((m) => m.t === 'chief.ready', 15_000, 'chief.ready', back)
    await pro.dial.next((m) => m.t === 'chief.light' && m.waiting === 2, 15_000, 'its light', back)
  })

  it('no frame broke the contract, and no log holds a word that was said, sent or a key', () => {
    expect(pro.broken).toEqual([])
    expect(relay.spoken.length).toBeGreaterThan(0)
    const log = daemon.log()
    expect(log).toContain('[chief] send · taken')
    for (const word of ['zebra', 'Open it to everyone', 'every check of it', 'build is red', 'but Europe', KEY, relay.url]) expect(log).not.toContain(word)
  })
})
