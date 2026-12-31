/**
 * Chief at the computer's end of a Harness Pro (devices/harness-pro/docs/chief.md): the real daemon and its real devices
 * process, a Pro on a pseudo-terminal that keeps the firmware's rules (harness/chiefPro.ts), the voice on 127.0.0.1
 * (harness/chiefRelay.ts), and a Chief that is this test, on the client Chief's process has (devices/chiefClient.ts).
 * What the person says goes in and reaches Chief alone; what Chief says comes out of the speaker; one talk of the two has one
 * end, whoever began it; DECISIONS is there row by row; what Chief sends reaches an agent in a pane, or is refused with the
 * reason. The Chief that thinks has its own stories.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ChiefLine } from '../src/chief/types.js'
import { createChiefClient, type ChiefClient } from '../src/devices/chiefClient.js'
import { tellDevices } from '../src/devices/listenerClient.js'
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
  const overs = () => lines.flatMap((one) => 'over' in one ? [one.over] : [])
  let clips = 0
  /** The one in a pane, once it is there. */
  let agent = ''
  const since = Math.round(Date.now() / 1_000) - 540
  const ROWS = [{ id: 'd1-abc', topic: 'Phone prices', agent: 'button edge', since, urgent: 'by 18:00' }, { id: 'd2-abc', topic: 'Opening the beta', agent: 'api', since }]
  /** Chief hears the next line that [is] so. */
  const hears = (what: string, is: (line: ChiefLine) => boolean, since: number) => until(what, () => lines.slice(since).find(is) ?? null, 30_000, 50)

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'chief-cable-'))
    dials = join(folder, 'dials.json')
    writeFileSync(dials, '[]')
    relay = await ChiefRelay.start()
    backend = await FakeBackend.start()
    backend.addMachine(MACHINE)
    // Chief is this test: its own process is not started.
    daemon = await signedInDaemon(backend, MACHINE, { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dials, HARNESSD_TEST_FAULTS: 'chief.process' })
    relay.serves(daemon.env.HOME!)
    await daemon.start()
    window = await LocalClient.connect(daemon, { machineId: MACHINE.machineId })
    pro = await ChiefPro.open({ backend })
    // Quiet is put down by the devices, as in chiefWorld.ts: this story has no such world.
    pro.quiets = (is) => void tellDevices(daemon.dataDir, { type: 'chiefSay', id: 2 ** 31 - 1, text: 'Okay.', answers: 'nobody', quiet: new Date(is ? Date.now() + 365 * 86_400_000 : 0).toISOString() }, { timeoutMs: 10_000 })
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
    // That it is not, as it may think so still from before Harness started.
    expect(pro.dial.messages.map(({ t }) => String(t)).filter((t) => t.startsWith('chief.'))).toEqual(['chief.gone'])
    chief = createChiefClient(daemon.dataDir)
    await chief.list(ROWS)
    line = chief.openChief((one) => lines.push(one))
    await pro.dial.next((m) => m.t === 'chief.ready', 15_000, 'chief.ready')
    await pro.light(2)
    await until('the rows', () => pro.rows.length || null, 15_000, 50)
    expect(pro.rows).toEqual([{ ...ROWS[0], agent: 'by 18:00 · button edge', urgent: true }, ROWS[1]])
    await until('Chief to hear of the Pro', () => lines.some((one) => 'pro' in one && one.pro) || null, 15_000, 50)
    await chief.keys(['b', 'a'])
    await pro.dial.next((m) => m.t === 'chief.keys' && JSON.stringify(m.ids) === '["b","a"]', 15_000, 'Live\'s order')
  })

  it('they begin a talk with one tap, and from then on nobody taps: a note goes in, a clip comes out, and the microphone is open', async () => {
    const since = lines.length
    backend.speech = 'What waits on me about the zebra?'
    pro.touch()
    pro.speak()
    const { heard: note } = await hears('Chief to hear the note', (line) => 'heard' in line, since) as { heard: { id: string; text: string } }
    expect(note.text).toBe('What waits on me about the zebra?')
    expect(lines.slice(since).filter((line) => !('seen' in line)).slice(0, 2)).toEqual([{ touch: 'talk' }, { speaking: true }])
    expect(await chief.say({ id: ++clips, text: 'Two things. The beta first. Open it to everyone tonight?', answers: note.id, about: 'd2-abc' })).toBe(true)
    expect(await pro.says(0)).toMatchObject({ text: 'Two things. The beta first. Open it to everyone tonight?', answer: true, listen: true })
    await hears('Chief to hear that it was said', (line) => 'said' in line, since)
    expect(said()).toEqual([{ id: clips, ok: true }])
    expect([pro.lit, pro.isListening]).toEqual(['d2-abc', true])

    // One word is heard as well as a sentence, and needs no tap.
    backend.speech = 'Yes.'
    const again = lines.length, ended = pro.ended
    pro.speak()
    await hears('the word', (line) => 'heard' in line && line.heard.text === 'Yes.', again)
    await chief.end(true)
    await until('the microphone to be open again', () => (pro.ended > ended && pro.isListening) || null, 15_000, 50)
    expect(pro.missed).toBe(0)

    // Nothing was made out of it: Chief is told so, and is not asked.
    backend.speech = ''
    const third = lines.length
    pro.speak()
    expect(await hears('the note to end', (line) => 'heard' in line, third)).toMatchObject({ heard: { text: '' } })
    await until('the microphone to be open again', () => (pro.missed === 1 && pro.isListening) || null, 15_000, 50)
    expect(overs()).toEqual([])
  })

  it('a goodbye ends it, once, after Chief heard that its clip was said', async () => {
    const since = lines.length
    // Longer than a clip: said up to its last whole sentence that fits. The fake voice says 15 letters a second, so 240 fit.
    const all = [1, 2, 3, 4, 5].map((n) => `Part ${n} is ready and every check of it has passed since this morning.`), before = pro.heard.length
    expect(await chief.say({ id: ++clips, text: all.join(' '), ends: true })).toBe(true)
    const clip = await pro.says(before)
    expect(clip).toMatchObject({ text: all.slice(0, 3).join(' '), listen: false })
    expect(clip.bytes).toBeLessThanOrEqual(16 * 32_000)
    await hears('the talk to be over', (line) => 'over' in line, since)
    expect(lines.slice(since).filter((line) => 'said' in line || 'over' in line)).toEqual([{ said: { id: clips, ok: false } }, { over: 'end' }])
    expect([pro.talk, pro.lit, pro.isListening]).toEqual([null, null, false])
  })

  it('a tap on a row asks for that one, and on the light, with nothing said, for what waits first', async () => {
    const since = lines.length, before = pro.heard.length
    pro.pick('d1-abc')
    await hears('the row', (line) => 'touch' in line && line.touch === 'next', since)
    expect(await chief.say({ id: ++clips, text: 'The phone prices.', about: 'd1-abc' })).toBe(true)
    await pro.says(before)
    expect(pro.lit).toBe('d1-abc')
    pro.touch()
    await hears('its end', (line) => 'over' in line, since)
    // They see that it is over: a tap within 0.4 s of that is still for that talk.
    await new Promise((resolve) => setTimeout(resolve, 500))
    pro.touch()
    // They lead: Chief says nothing by itself, until they have said nothing for a while.
    await hears('the talk', (line) => 'touch' in line && line.touch === 'talk', since)
    expect(await chief.say({ id: ++clips, text: 'Me first.' })).toBe(false)
    await hears('that nobody spoke', (line) => 'nothing' in line, since)
    expect(await chief.say({ id: ++clips, text: 'The beta waits.' })).toBe(true)
    expect((await pro.says(before + 1)).text).toBe('The beta waits.')
    pro.touch()
    await until('its end', () => overs().length === 3 || null, 15_000, 50)
    expect(lines.slice(since).filter((line) => 'touch' in line || 'nothing' in line || 'over' in line))
      .toEqual([{ touch: 'next', decision: 'd1-abc' }, { over: 'tap' }, { touch: 'talk' }, { nothing: true }, { over: 'tap' }])
  })

  it('Chief begins one with its first sound, and a tap while it speaks makes it listen', async () => {
    const since = lines.length
    pro.hold = true
    expect(await chief.say({ id: ++clips, text: 'Got a minute? This one is cut off before its end.' })).toBe(true)
    await until('the clip to land', () => pro.speaking && pro.talk || null, 15_000, 50)
    expect(pro.talk!.by).toBe('chief')
    pro.touch()
    pro.hold = false
    await hears('the tap', (line) => 'touch' in line, since)
    expect(lines.slice(since).filter((line) => 'said' in line || 'touch' in line)).toEqual([{ said: { id: clips, ok: false } }, { touch: 'stop' }])
    expect(pro.isListening).toBe(true)
  })

  it('quiet ends it and Chief begins none, and a tap still makes it speak', async () => {
    const since = lines.length, before = pro.heard.length
    pro.setQuiet(true)
    await hears('that it is quiet', (line) => 'pro' in line && line.quiet, since)
    expect(overs().at(-1)).toBe('lost')
    expect(await chief.say({ id: ++clips, text: 'The build is red.' })).toBe(false)
    pro.pick('d1-abc')
    await hears('the row', (line) => 'touch' in line, since)
    expect(await chief.say({ id: ++clips, text: 'The build is red.' })).toBe(true)
    expect((await pro.says(before)).text).toBe('The build is red.')
    pro.touch()
    pro.setQuiet(false)
    await hears('that it is not', (line) => 'pro' in line && !line.quiet, since)
  })

  it('what Chief sends reaches the agent, and only then is the light green', async () => {
    const cwd = join(daemon.projectsDir, 'api')
    mkdirSync(cwd, { recursive: true })
    agent = (await window.request<{ agent: { id: string } }>('agent_create', { engine: 'claude', cwd, bypassPermission: true, name: 'api' }, 90_000)).agent.id
    await until('its conversation', async () => {
      const { agents } = await window.request<{ agents: Array<{ id: string; sessionId?: string; status?: string }> }>('agents_list', {}, 30_000)
      const found = agents.find(({ id }) => id === agent)
      return found?.sessionId && found.status === 'active' ? found : null
    }, 60_000, 250)
    const greens = pro.greens, since = window.frames.length
    expect(await chief.send({ agentId: agent, text: 'Open the beta to everyone but Europe.', decision: 'd2-abc' })).toEqual({ ok: true, held: false })
    const turn = await window.waitFor((f) => f.type === 'turn_started' && f.agentId === agent, 45_000, 'its turn', since)
    expect(turn.payload?.userMessage).toBe('Open the beta to everyone but Europe.')
    await until('the green light', () => pro.greens === greens + 1 || null, 15_000, 50)
    // The row they answered with it, and no other.
    expect([pro.decided, pro.rows.map(({ id }) => id)]).toEqual([['d2-abc'], ['d1-abc']])
    // The one spoken to is first on Live at once.
    await pro.dial.next((m) => m.t === 'chief.keys' && (m.ids as string[])[0] === agent, 15_000, 'Live\'s order')

    expect(await chief.send({ agentId: 'nobody', text: 'Hello?' })).toMatchObject({ ok: false, reason: expect.stringMatching(/\.$/) })
    expect(pro.greens).toBe(greens + 1)
  })

  it('a note to an agent does not end it, and what Chief says meanwhile is said after the note', async () => {
    const since = lines.length, before = pro.heard.length, ends = overs().length, frames = window.frames.length
    pro.pick('d1-abc')
    await hears('the row', (line) => 'touch' in line, since)
    expect(await chief.say({ id: ++clips, text: 'The phone prices.' })).toBe(true)
    await pro.says(before)
    backend.speech = 'And the changelog.'
    const done = pro.note(agent)
    expect(await chief.say({ id: ++clips, text: 'And the button.' })).toBe(true)
    await until('the clip to be there', () => pro.speaking || null, 15_000, 50)
    done()
    expect((await pro.says(before + 1)).text).toBe('And the button.')
    expect(await hears('that it was said', (line) => 'said' in line && line.said.id === clips, since)).toEqual({ said: { id: clips, ok: true } })
    // The note is the agent's, and the talk is on.
    await window.waitFor((f) => f.type === 'turn_started' && f.agentId === agent && f.payload?.userMessage === 'And the changelog.', 45_000, 'the note', frames)
    expect(overs()).toHaveLength(ends)
    expect(lines.slice(since).some((line) => 'heard' in line)).toBe(false)
  })

  it('a voice that is refused takes Chief off the Pro, which says so from the sound this computer kept, and both are back by themselves', async () => {
    await until('the kept sentences', () => /\[chief\] kept sentences · \d+ of \d+/.test(daemon.log()) || null, 30_000, 100)
    const since = lines.length, before = pro.heard.length, frames = pro.dial.messages.length
    relay.isKeyRefused = true
    backend.speech = 'What waits on me about the zebra?'
    pro.touch()
    pro.speak()
    const { heard: note } = await hears('Chief to hear the note', (line) => 'heard' in line, since) as { heard: { id: string } }
    const id = ++clips
    expect(await chief.say({ id, text: 'One thing, the phone prices.', answers: note.id })).toBe(true)
    expect(await pro.says(before)).toMatchObject({ text: "I've lost my connection. I'll tell you when I'm back.", answer: true, listen: false })
    await pro.dial.next((m) => m.t === 'chief.gone', 15_000, 'chief.gone', frames)
    expect(pro.dial.messages.slice(frames).filter(({ t }) => t === 'chief.say')).toHaveLength(1)
    const refused = Date.now(), ready = pro.dial.messages.length
    relay.isKeyRefused = false
    await pro.dial.next((m) => m.t === 'chief.ready', 30_000, 'chief.ready', ready)
    console.log(`the light was back ${Date.now() - refused} ms after the voice was`)
    await pro.dial.next((m) => m.t === 'chief.list' && m.total === 2, 15_000, 'its list', ready)
    // What Chief hears of it: since when, that its clip was not said, and that the talk is over. Of that sentence nothing.
    const told = lines.slice(lines.findIndex((line) => 'out' in line)).filter((line) => 'out' in line || 'back' in line || 'said' in line || 'over' in line)
    expect(told).toEqual([{ out: expect.any(String) }, { said: { id, ok: false } }, { over: 'lost' }, { back: (told[0] as { out: string }).out }])
  })

  it('Chief gone, the Pro is told, and again when it is back', async () => {
    const since = pro.dial.messages.length
    line.close()
    await pro.dial.next((m) => m.t === 'chief.gone', 15_000, 'chief.gone', since)
    // Nobody is there to answer: the light does not think on.
    const back = pro.dial.messages.length
    line = chief.openChief((one) => lines.push(one))
    await pro.dial.next((m) => m.t === 'chief.ready', 15_000, 'chief.ready', back)
    await pro.dial.next((m) => m.t === 'chief.list' && m.total === 2, 15_000, 'its list', back)
    await until('the rows', () => pro.rows.length === 2 || null, 15_000, 50)
  })

  it('no frame broke the contract, and no log holds a word that was said, sent or a key', () => {
    expect(pro.broken).toEqual([])
    expect(relay.spoken.length).toBeGreaterThan(0)
    const log = daemon.log()
    expect(log).toContain('[chief] send · taken')
    expect(log).toMatch(/chief: talk over · they began · \d+ turns · end · \d+s/)
    for (const word of ['zebra', 'Phone', 'the changelog', 'Open it to everyone', 'every check of it', 'build is red', 'but Europe', KEY, relay.url]) expect(log).not.toContain(word)
  })
})
