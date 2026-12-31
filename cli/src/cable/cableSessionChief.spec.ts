// Chief through a Pro's session (devices/harness-pro/docs/chief.md, "On the cable"): which boards are told of it, where
// what the person says to it goes, and where it never goes. The clip and the light are chiefPro.spec.ts's.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws'

import { AWAY } from '../chief/standby.js'
import type { ChiefLine, VoiceAccess } from '../chief/types.js'
import { listenedOutSaid } from '../chief/usedUp.js'
import { heardClip } from './__fixtures__/heardClip.js'
import { PITCHES, spoken, TAPS, unspoken, type Tap } from './__fixtures__/voiceClips.js'
import { CableDecoder, CableType, encodeCableFrame } from './cableFrame.js'
import { CableSession, type CableHost, type CablePort } from './cableSession.js'
import { ChiefDesk } from './chiefPro.js'
import { digestOf } from './chiefVolume.js'
import { loud } from './chiefLoud.js'
import { DeviceLine, VoiceLimit } from './deviceLine.js'
import { DialLog } from './dialLog.js'
import type { TranscribeOptions, Transcription } from './voiceSegments.js'

/** A port whose two ends are both in this process: what the dial was told, each frame's `seq` taken off, and the sound. */
class LoopbackPort implements CablePort {
  readonly path = '/dev/loopback'
  isOpen = true
  readonly sent: Array<Record<string, unknown>> = []
  readonly seqs: number[] = []
  readonly sound: Buffer[] = []
  /** Runs as each frame of sound lands. */
  heard: (packet: Buffer) => void = () => {}
  private readonly decoder = new CableDecoder()
  constructor(private readonly onData: (chunk: Buffer) => void, private readonly onClosed: (why: string) => void) {}
  async write(bytes: Uint8Array): Promise<void> {
    this.decoder.feed(Buffer.from(bytes), (frame) => {
      if (frame.type === CableType.Pcm) {
        this.sound.push(Buffer.from(frame.payload))
        this.heard(Buffer.from(frame.payload))
      }
      if (frame.type !== CableType.Json) return
      const { seq, ...message } = JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Record<string, unknown>
      this.sent.push(message)
      this.seqs.push(seq as number)
    })
  }
  async close(why = 'closed'): Promise<void> {
    if (!this.isOpen) return
    this.isOpen = false
    this.onClosed(why)
  }
  say(msg: Record<string, unknown>): void { this.onData(Buffer.from(encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify(msg), 'utf8')))) }
  pcm(bytes: Buffer): void {
    // A cable frame holds 8 KB at most.
    for (let at = 0; at < bytes.length; at += 6_400) this.onData(Buffer.from(encodeCableFrame(CableType.Pcm, bytes.subarray(at, at + 6_400))))
  }
  of(prefix: string) { return this.sent.filter(({ t }) => String(t).startsWith(prefix)) }
}

const PRO = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.40', proto: 3, board: 'pro', hw: 'harness-pro', swarms: 'members-v1', wake: 'v1', glass: 'v1', chief: 'v5' }
/** What a round dial says today (devices/harness-device, cable_client.c send_hello), and what one that shows Chief adds. */
const DIAL = { t: 'hello', product: 'harness', mac: 'cc:dd', fw: '0.1.64', proto: 3, hw: 'cst9217+axp2101', appFilter: 'v1', questionTier: 'v1', needs: 'v1', clock: 'v1', wake: 'v1', glass: 'v1', needsRows: 'v1' }
const ROUND = { ...DIAL, chief: 'v5', lines: 'v3' }
const awake = { pro: true, quiet: false, device: digestOf(PRO.mac) }
const without = ({ chief: _chief, ...hello }: typeof PRO) => hello
const says = (transcript: string, fallback = false): Transcription => ({ transcript, fallback })
const WORDS = 'open it to everyone but not europe yet'
// A constant gate signal has no frames above its own floor. Use speech for a sentence.
const sentence = () => spoken('a sentence with pauses', { rms: 2_400, room: 270 })

/** Chief's desk with everything but the cable faked: what it was told, and what it says with. */
function deskOf() {
  const lines: ChiefLine[] = []
  const states: Array<{ pro: boolean; quiet: boolean }> = []
  const sound = Buffer.alloc(9_000, 3)
  const spoke: string[] = []
  const voice: VoiceAccess = { async *speak(text) { spoke.push(text); yield sound } }
  const start = vi.fn(() => ({ stop: () => {} }))
  const face = { isSignedIn: vi.fn(() => true), isShown: vi.fn(() => true), came: vi.fn(), refused: vi.fn() }
  const soon = vi.fn(), here = vi.fn(), asked = vi.fn()
  const volumes = { of: vi.fn((_mac: string) => 10), set: vi.fn() }
  const desk = new ChiefDesk({
    lines: { isOpen: () => true, pro: (state) => { states.push(state) }, tell: (line) => { lines.push(line); return true } },
    voice: async () => voice, start, connected: vi.fn(), asked, left: vi.fn(), wakeDisplay: vi.fn(), notes: { keep: vi.fn(), take: () => [] }, face, look: vi.fn(async () => {}), soon, here, talking: vi.fn(), mayBegin: () => true, volumes,
    quiet: { isQuiet: () => false, told: vi.fn() },
  })
  return { desk, face, lines, states, sound, spoke, start, asked, soon, here, volumes, notes: () => lines.flatMap((line) => 'heard' in line ? [line.heard.text] : []) }
}

async function plugged(over: Partial<CableHost> = {}, chief: ReturnType<typeof deskOf> | null = deskOf()) {
  const logged: string[] = []
  const transcribe = vi.fn(async (_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, _options?: TranscribeOptions) => says(WORDS))
  const host = {
    localMachine: () => ({ id: 'mac-local', name: 'MacBook Pro' }), listMachines: async () => ({ machines: [], source: 'backend' as const }),
    selectedMachine: () => 'mac-local', selectMachine: async () => ({ ok: true as const }), listSwarms: () => ({ selected: '', swarms: [], tiles: [] }),
    selectSwarm: vi.fn(), listUnread: () => [], appName: () => 'harness', voiceLang: () => 'en', listAgents: vi.fn(async () => [{ id: 'a1', name: 'api', engine: 'claude' }]),
    agentTotal: () => 1, activeSwarm: () => '', describe: () => undefined, sendTurn: vi.fn(), stopTurn: vi.fn(), scrolled: vi.fn(), answer: vi.fn(), focus: vi.fn(),
    openAgent: vi.fn(), updateAgent: vi.fn(), listModels: async () => [], recentSummaries: async () => [], log: (line: string) => { logged.push(line) },
    forkAgent: async () => ({ ok: false as const, error: 'no' }), transcribe, route: vi.fn(), routeInWindow: vi.fn(), appFocus: vi.fn(), voiceEnded: vi.fn(), spoke: vi.fn(), voiceRefusal: vi.fn(),
    onFault: vi.fn(), ...(chief && { chief: chief.desk }), ...over,
  } as unknown as CableHost
  let port!: LoopbackPort
  const session = new CableSession(host, new DialLog(mkdtempSync(join(tmpdir(), 'cable-chief-'))), async (onData, onClosed) => port = new LoopbackPort(onData, onClosed))
  session.start()
  onTestFinished(() => session.stop())
  await vi.waitFor(() => expect(port).toBeDefined())
  const greet = async (hello: Record<string, unknown> = PRO) => {
    const welcomes = port.of('welcome').length
    port.say(hello)
    await vi.waitFor(() => expect(port.of('welcome').length).toBeGreaterThan(welcomes))
    await settle()
  }
  const note = (sound: Buffer | null = Buffer.concat(heardClip()), fields: Record<string, unknown> = {}) => {
    port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u1', ...fields })
    if (sound) port.pcm(sound)
    port.say({ t: 'voice.end', uploadId: 'u1', ...('uploadId' in fields && { uploadId: fields.uploadId }) })
  }
  return { ...(chief ?? deskOf()), port, session, host, logged, transcribe, greet, note }
}
/** Every promise that waits on nothing has run, and the writes with them. */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)) }

describe('what a Pro says of its port', () => {
  it('0 is no voice, and anything over it is one; the log knows the message', async () => {
    const { port, greet, states, logged } = await plugged()
    await greet()
    port.say({ t: 'supply', mv: 4_600, volume: 0 }); await settle()
    expect(states.at(-1)).toEqual({ pro: false, quiet: false, isMute: true })
    port.say({ t: 'supply', mv: 4_700, volume: 30 }); await settle()
    expect(states.at(-1)).toEqual(awake)
    expect(logged.filter((line) => /unhandled/.test(line))).toEqual([])
  })
})

describe('which boards are told of Chief', () => {
  it('a Pro that says v4 is, right after its welcome, and Chief\'s process starts', async () => {
    const { port, greet, start, states, logged, volumes } = await plugged()
    await greet()
    const kinds = port.sent.map(({ t }) => t)
    expect(kinds.indexOf('chief.ready')).toBeGreaterThan(kinds.indexOf('welcome'))
    expect(port.of('chief.')).toEqual([{ t: 'chief.over' }, { t: 'chief.control', op: 'volume', volume: 60 }, { t: 'chief.ready', overs: true }, { t: 'chief.list', total: 0, at: 0, items: [] }, { t: 'chief.keys', ids: [] }])
    expect(volumes.of).toHaveBeenCalledWith(digestOf(PRO.mac))
    expect(start).toHaveBeenCalledOnce()
    expect(states.at(-1)).toEqual(awake)
    expect(logged).toContainEqual(expect.stringMatching(/ caps .*\bchief$/))
  })

  it.each<[string, Record<string, unknown>]>([
    ['a Pro that does not say it', without(PRO)],
    ['a Pro from before, which takes a clip whole alone', { ...PRO, chief: 'v3' }],
    ['a Max', { ...PRO, board: 'max', hw: 'harness-max' }],
    ['a board of no name', { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.7', proto: 3, chief: 'v5' }],
    ['a board not known', { ...ROUND, hw: 'cst1234' }],
    ['a round dial of today', DIAL],
    ['a round dial from before all that', { t: 'hello', product: 'harness', mac: 'cc:dd', fw: '0.0.41', proto: 2, hw: 'cst816s' }],
    ['a round dial with another Chief', { ...ROUND, chief: 'v3' }],
  ])('%s sees no change at all: every frame and every line is what a computer without Chief gives it', async (_name, hello) => {
    const run = async (chief: ReturnType<typeof deskOf> | null) => {
      const one = await plugged({}, chief)
      await one.greet(hello)
      one.port.say({ t: 'chief.control', op: 'next', id: 0 })
      one.note()
      await vi.waitFor(() => expect(one.port.of('voice.')).toHaveLength(1))
      await settle()
      const plain = (line: string) => line.replace(/\d+ms/g, 'ms')
      return { sent: one.port.sent, logged: one.logged.map(plain), turns: vi.mocked(one.host.sendTurn).mock.calls.map(([id, text]) => [id, text]), start: one.start, states: one.states, lines: one.lines }
    }
    const [has, hasNot] = [await run(deskOf()), await run(null)]
    expect(has.sent).toEqual(hasNot.sent)
    expect(has.logged).toEqual(hasNot.logged)
    expect(has.turns).toEqual(hasNot.turns)
    expect(has.start).not.toHaveBeenCalled()
    expect(has.states).toEqual([])
    expect(has.lines).toEqual([])
  })

  describe('a round dial that shows Chief', () => {
    const sees = { needRows: () => [], playerLibrary: vi.fn(async () => []) } as unknown as Partial<CableHost>
    const features = (port: LoopbackPort) => port.of('welcome').at(-1)!.features as string[]

    it.each(['cst9217', 'cst9217+axp2101', 'cst816s', 'cst816s+axp2101', 'notouch', 'notouch+axp2101'])('%s is told so in its welcome, and of Chief right after it', async (hw) => {
      const { port, greet, start, states } = await plugged()
      await greet({ ...ROUND, hw })
      expect(features(port)).toContain('chief')
      const kinds = port.sent.map(({ t }) => t)
      expect(kinds.indexOf('chief.ready')).toBeGreaterThan(kinds.indexOf('welcome'))
      expect(start).toHaveBeenCalledOnce()
      expect(states.at(-1)).toEqual({ ...awake, device: digestOf(ROUND.mac) })
    })

    it('gets the frames a Pro gets: every app, its library, the tabs with their agents, each with its number', async () => {
      const run = async (hello: Record<string, unknown>) => {
        const one = await plugged(sees)
        await one.greet(hello)
        one.port.say({ t: 'agents.list' })
        await settle()
        const { features: named, ...welcome } = one.port.of('welcome')[0]
        return { named: named as string[], welcome, rest: one.port.sent.filter(({ t }) => t !== 'welcome'), seqs: one.port.seqs, lists: vi.mocked(one.host.listAgents).mock.calls }
      }
      const pro = await run({ ...PRO, recap: 'long-v1', activity: 'steps-v1', stats: 'turn-v1', player: 'library-v1', appFilter: 'all', questionTier: 'v1', appCards: 'v1', needs: 'v1', needsPick: 'v1', needsRows: 'v1', needsAge: 'v1', clock: 'v1', lines: 'v3', mac: 'cc:dd' })
      const round = await run(ROUND)
      expect(round.named).toEqual(expect.arrayContaining(['player.library', 'resync', 'ask']))
      expect(round.named.filter((name) => name !== 'chief')).toEqual(pro.named)
      expect(pro.named).not.toContain('chief')
      expect(round.welcome).toEqual(pro.welcome)
      expect(round.rest).toEqual(pro.rest)
      expect(round.seqs).toEqual(round.seqs.map((_, at) => at))
      expect(round.lists).toEqual(pro.lists)
    })

    it('on a computer without Chief sees what a round dial of today sees, to the byte', async () => {
      const run = async (hello: Record<string, unknown>) => {
        const one = await plugged(sees, null)
        await one.greet(hello)
        one.port.say({ t: 'agents.list' })
        one.port.say({ t: 'chief.control', op: 'next', id: 0 })
        await settle()
        return { sent: one.port.sent, seqs: one.port.seqs, logged: one.logged.map((line) => line.replace(/\d+ms/g, 'ms')) }
      }
      const [asks, today] = [await run(ROUND), await run(DIAL)]
      expect(asks).toEqual(today)
      expect(asks.seqs.every((seq) => seq === undefined)).toBe(true)
    })

    const run = async (hellos: Array<Record<string, unknown> | (() => void)>, chief: ReturnType<typeof deskOf> | null) => {
      const one = await plugged(sees, chief)
      let from = 0
      for (const hello of hellos) {
        if (typeof hello === 'function') { hello(); continue }
        from = one.port.sent.length
        await one.greet(hello)
      }
      one.port.say({ t: 'agents.list' })
      await settle()
      return { sent: one.port.sent.slice(from), seqs: one.port.seqs.slice(from), ...(chief && { start: chief.start.mock.calls.length, pro: chief.states.at(-1)?.pro }) }
    }

    it('is a round dial of today where he has not come up yet, to the byte, and his process starts for it', async () => {
      const desk = deskOf()
      desk.face.isShown.mockReturnValue(false)
      const { start, pro, ...asks } = await run([ROUND], desk)
      expect(asks).toEqual(await run([DIAL], null))
      expect([start, pro]).toEqual([1, undefined])
    })

    it('starts no process with nobody signed in', async () => {
      const desk = deskOf()
      desk.face.isShown.mockReturnValue(false)
      desk.face.isSignedIn.mockReturnValue(false)
      expect((await run([ROUND], desk)).start).toBe(0)
      expect(desk.asked).not.toHaveBeenCalled()
    })

    // Else nothing would ever stop a process that began for a dial he does not come up on.
    it('is one that his process runs for, said with each hello, also while he has not come up', async () => {
      const desk = deskOf()
      desk.face.isShown.mockReturnValue(false)
      await run([ROUND, ROUND], desk)
      expect(desk.asked).toHaveBeenCalledTimes(2)
    })

    it('a recording to him that ends after he has gone here is over, with no fault', async () => {
      const desk = deskOf(), { port, greet, host, notes } = await plugged(sees, desk)
      await greet(ROUND)
      port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u1' })
      port.pcm(sentence())
      await settle()
      desk.face.isShown.mockReturnValue(false)
      await greet(ROUND)
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await settle()
      expect(host.onFault).not.toHaveBeenCalled()
      expect(notes()).toEqual([])
      expect(host.sendTurn).not.toHaveBeenCalled()
      // And the next one is taken: nothing of it is left open.
      port.say({ t: 'voice.begin', agentId: 'a1', lang: 'en', sr: 16_000, uploadId: 'u2' })
      port.pcm(sentence())
      port.say({ t: 'voice.end', uploadId: 'u2' })
      await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledOnce())
    })

    it('has him with its next hello once he came up, and is told all as at a first one', async () => {
      const desk = deskOf(), first = await run([ROUND], deskOf())
      desk.face.isShown.mockReturnValue(false)
      expect(await run([ROUND, () => desk.face.isShown.mockReturnValue(true), ROUND], desk)).toEqual(first)
    })

    it('is one of today again as he goes, or as it has no memory for his face and says hello without him: to the byte, with all of its lists', async () => {
      const today = await run([DIAL], null)
      const out = deskOf()
      const { start: _start, pro, ...signedOut } = await run([ROUND, () => out.face.isShown.mockReturnValue(false), ROUND], out)
      expect(signedOut).toEqual(today)
      expect(pro).toBe(false)
      const { start: _began, pro: still, ...noRoom } = await run([ROUND, DIAL], deskOf())
      expect(noRoom).toEqual(today)
      expect(still).toBe(false)
    })

    it('that goes back to an image of today is a round dial of today again', async () => {
      const { port, greet, states } = await plugged(sees)
      await greet(ROUND)
      await greet({ ...DIAL, fw: '0.1.63' })
      expect(features(port)).not.toContain('chief')
      expect(features(port)).not.toContain('resync')
      expect(port.seqs.at(-1)).toBeUndefined()
      expect(states.at(-1)).toEqual({ pro: false, quiet: false })
    })

    it('hears what the person says to Chief, and says nothing of it to any agent', async () => {
      const { greet, note, notes, host } = await plugged()
      await greet(ROUND)
      note(sentence())
      await vi.waitFor(() => expect(notes()).toEqual([WORDS]))
      expect(host.sendTurn).not.toHaveBeenCalled()
    })
  })

  it('a computer without Chief says nothing of it to a Pro that asks', async () => {
    const { port, greet } = await plugged({}, null)
    await greet()
    expect(port.of('chief.')).toEqual([])
  })

  // Whether Chief is quiet is the person's record, shared by their computers (chief/shared/share.ts), never what a Pro says of itself.
  it('each welcome says it again, and what a Pro says of how it is set changes nothing', async () => {
    const { port, greet, states } = await plugged()
    await greet()
    port.say({ t: 'chief.control', op: 'quiet', id: 0 })
    expect(states.at(-1)).toEqual(awake)
    await greet()
    expect(port.of('chief.ready')).toHaveLength(2)
    await greet({ ...PRO, fw: '0.1.41' })
    expect(port.of('chief.ready')).toHaveLength(3)
    expect(states.at(-1)).toEqual(awake)
  })

  it('a Pro that greets without it, or goes, has no Chief', async () => {
    const { port, greet, states, desk, session } = await plugged()
    await greet()
    await greet(without({ ...PRO, fw: '0.1.30' }))
    expect(states.at(-1)).toEqual({ pro: false, quiet: false })
    await greet()
    expect(states.at(-1)).toEqual(awake)
    await port.close('unplugged')
    expect(states.at(-1)).toEqual({ pro: false, quiet: false })
    await session.stop()
    expect(desk.say({ id: 1, text: 'Hello.' })).toBe(false)
  })

  it('a locked computer\'s Pro is asleep: as it is locked, and as it greets', async () => {
    const { greet, session, states } = await plugged()
    await greet()
    await session.sleep()
    expect(states.at(-1)).toEqual({ pro: false, quiet: false })
    await session.wake()
    expect(states.at(-1)).toEqual(awake)
    const locked = await plugged({ glassState: () => 'sleep' })
    await locked.greet()
    expect(locked.states.at(-1)).toEqual({ pro: false, quiet: false })
  })
})

describe('what the person says to Chief', () => {
  it('goes to Chief, and to nobody else: no agent, router, window or count hears a word, nor does the log', async () => {
    const { port, host, greet, note, notes, logged, soon, transcribe } = await plugged()
    await greet()
    expect(soon).not.toHaveBeenCalled()
    // The greeting asks for the list and the window's agent, as any does.
    vi.mocked(host.listAgents).mockClear()
    vi.mocked(host.appFocus!).mockClear()
    const sound = sentence()
    note(sound)
    await vi.waitFor(() => expect(notes()).toEqual([WORDS]))
    await settle()
    // As it began, for the words that may go out seconds later.
    expect(soon).toHaveBeenCalledOnce()
    expect(port.of('voice.')).toEqual([{ t: 'voice.transcript', agentId: '', text: '', routeId: '', uploadId: 'u1' }])
    // The same speech to text as any note's.
    expect(transcribe.mock.calls.map(([pcm, rate, lang]) => [pcm.length, rate, lang])).toEqual([[sound.length, 16_000, 'en']])
    for (const never of ['sendTurn', 'route', 'routeInWindow', 'appFocus', 'spoke', 'voiceRefusal', 'listAgents', 'focus'] as const) {
      expect(host[never], never).not.toHaveBeenCalled()
    }
    expect(vi.mocked(host.voiceEnded!).mock.calls).toEqual([[{ outcome: 'other' }]])
    const said = `${logged.join('\n')}${JSON.stringify(port.sent)}`
    for (const word of ['europe', 'everyone']) expect(said).not.toContain(word)
  })

  it.each<[string, Partial<CableHost>, Buffer | null, boolean?]>([
    ['a note with no sound', {}, null],
    ['one with no words in it', { transcribe: async () => says('') }, Buffer.concat(heardClip())],
    ['one the speech service refused', { transcribe: async () => { throw new DeviceLine('quota') } }, Buffer.concat(heardClip()), true],
    ['one it failed on', { transcribe: async () => { throw new Error(`about ${WORDS}`) } }, Buffer.concat(heardClip()), true],
  ])('%s is heard as nothing made out, never as an error on the glass', async (_name, over, sound, isTold = false) => {
    const { port, host, greet, note, notes, logged } = await plugged(over)
    await greet()
    note(sound)
    await vi.waitFor(() => expect(notes()).toEqual(['']))
    await settle()
    expect(port.of('voice.')).toEqual([{ t: 'voice.transcript', agentId: '', text: '', routeId: '', uploadId: 'u1' }])
    // Why it was not heard Chief says, with nothing behind it.
    expect(port.of(isTold ? 'chief.say' : 'chief.end')).toEqual([isTold ? { t: 'chief.say', id: expect.any(Number), answer: true, ends: true } : { t: 'chief.end' }])
    expect(vi.mocked(host.voiceEnded!).mock.calls).toEqual([[{ outcome: 'other' }]])
    expect(logged.join('\n')).not.toContain('europe')
  })

  // An agent got "How" for "How far are you with the map?" (2026-12-30): its sound lay in the port, and the look ran first.
  it('a computer that stood still for as long ends nothing: what lies in the port is heard first', async () => {
    const { port, greet, logged } = await plugged()
    await greet()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    onTestFinished(() => { vi.useRealTimers() })
    port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u1' })
    await vi.advanceTimersByTimeAsync(1_500)
    port.pcm(sentence())
    const real = performance.now.bind(performance), stood = vi.spyOn(performance, 'now').mockImplementation(() => real() + 2_500)
    await vi.advanceTimersByTimeAsync(600)
    expect(logged.filter((line) => line.includes('no sound'))).toEqual([])
    port.pcm(sentence())
    await vi.advanceTimersByTimeAsync(1_900)
    expect(logged.filter((line) => line.includes('no sound'))).toEqual([])
    await vi.advanceTimersByTimeAsync(300)
    expect(logged.filter((line) => line.includes('no sound'))).toHaveLength(1)
    stood.mockRestore()
  })

  // Its voice.end lost on the cable: frames of the Pro's are not acknowledged, and the light thought for a minute with nothing to come
  // (chief-computer.md point 4, chief-firmware.md point 3). The Pro sends its sound the whole time it records, a second of it held at
  // most: two seconds of none, and it is over there. Neither `last` nor `over` tells it: both may come before that recording's voice.end
  // ("nor does a word begin a talk by itself", below).
  it('a recording whose voice.end never comes is over here once no sound at all came from the Pro for two seconds (not two seconds of a silent room), and what they said is heard', async () => {
    const { port, greet, notes, logged, transcribe } = await plugged()
    await greet()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    onTestFinished(() => { vi.useRealTimers() })
    port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u1' })
    await vi.advanceTimersByTimeAsync(1_500)
    port.pcm(sentence())
    await vi.advanceTimersByTimeAsync(1_900)
    expect(transcribe).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    await vi.waitFor(() => expect(notes()).toEqual([WORDS]))
    expect(port.of('voice.')).toEqual([{ t: 'voice.transcript', agentId: '', text: '', routeId: '', uploadId: 'u1' }])
    expect(logged).toContainEqual(expect.stringMatching(/Chief's recording .*no sound for 2 s/))
    // Its voice.end, should it come after all, ends nothing more, and is no word that nobody caught.
    port.say({ t: 'voice.end', uploadId: 'u1' })
    await vi.advanceTimersByTimeAsync(3_000)
    expect([transcribe.mock.calls.length, notes(), port.of('voice.error')]).toEqual([1, [WORDS], []])
  })

  it('is heard whatever they record after it: a note to an agent, or more to Chief, in the order it was said', async () => {
    const answers: Array<(said: Transcription) => void> = []
    const { lines, port, host, desk, greet, note, notes } = await plugged({ transcribe: () => new Promise((resolve) => { answers.push(resolve) }) })
    await greet()
    note()
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    port.say({ t: 'voice.begin', agentId: 'a1', lang: 'en', sr: 16_000, uploadId: 'u2' })
    await settle()
    answers[0]!(says('Yes.'))
    await vi.waitFor(() => expect(notes()).toEqual(['Yes.']))
    port.say({ t: 'voice.abort', uploadId: 'u2' })
    expect(host.sendTurn).not.toHaveBeenCalled()
    // Two to Chief: the first takes longer to be made out.
    note(undefined, { uploadId: 'u3' })
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    note(undefined, { uploadId: 'u4' })
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    answers[2]!(says('No, wait.'))
    await settle()
    expect(notes()).toEqual(['Yes.'])
    port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u5' })
    lines.length = 0
    answers[1]!(says('Open it.'))
    await vi.waitFor(() => expect(notes()).toEqual(['Open it.', 'No, wait.']))
    // They speak on all the while, and an answer to what they said before comes too late.
    expect(lines.at(-1)).toEqual({ speaking: true })
    const [older] = lines.flatMap((line) => 'heard' in line ? [line.heard.id] : [])
    expect(desk.say({ id: 1, text: 'Opened.', answers: older })).toBe(false)
    await vi.waitFor(() => expect(port.of('voice.transcript').map(({ uploadId }) => uploadId)).toEqual(['u1', 'u3', 'u4']))
  })

  it('a note thrown away is never told', async () => {
    const answers: Array<(said: Transcription) => void> = []
    const { port, greet, note, notes } = await plugged({ transcribe: () => new Promise((resolve) => { answers.push(resolve) }) })
    await greet()
    note()
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    port.say({ t: 'voice.abort', uploadId: 'u1' })
    answers[0]!(says('thrown away'))
    note(undefined, { uploadId: 'u2' })
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    answers[1]!(says('the next'))
    await vi.waitFor(() => expect(notes()).toEqual(['the next']))
    await settle()
    expect(port.of('voice.').map(({ uploadId }) => uploadId)).toEqual(['u2'])
  })

  it('is told of from its first moment, and when nothing comes of it, however that ends', async () => {
    const { lines, port, greet, note } = await plugged({ transcribe: () => new Promise(() => {}) })
    await greet()
    const speaking = () => lines.splice(0).flatMap((line) => 'speaking' in line ? [line.speaking] : [])
    const begin = (agentId = '@chief') => port.say({ t: 'voice.begin', agentId, lang: 'en', sr: 16_000, uploadId: 'u1' })
    begin()
    expect(speaking()).toEqual([true])
    port.say({ t: 'voice.abort', uploadId: 'u1' })
    expect(speaking()).toEqual([false])
    // Taken back while it is still made out.
    note()
    await settle()
    port.say({ t: 'voice.abort', uploadId: 'u1' })
    expect(speaking()).toEqual([true, false])
    // They speak to an agent before its words are there, which are still to come.
    note()
    await settle()
    begin('a1')
    expect(speaking()).toEqual([true])
    begin()
    await port.close('unplugged')
    expect(speaking()).toEqual([false])
  })

  it('a note to an agent is an agent\'s, as before', async () => {
    const { port, host, greet, note, notes } = await plugged()
    await greet()
    note(undefined, { agentId: 'a1' })
    await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledOnce())
    expect(vi.mocked(host.sendTurn).mock.calls[0]!.slice(0, 2)).toEqual(['a1', WORDS])
    await vi.waitFor(() => expect(port.of('voice.')).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId: 'a1', text: WORDS })]))
    expect(notes()).toEqual([])
  })

  it.each<[string, (port: LoopbackPort) => void]>([
    ['its microphone opens', () => {}],
    ['that is closed again', (port) => port.say({ t: 'voice.abort', uploadId: 'c1' })],
    ['they speak into it', (port) => { port.pcm(Buffer.concat(heardClip())); port.say({ t: 'voice.end', uploadId: 'c1' }) }],
  ])('a note to an agent in the middle of a talk is not lost as Chief listens on right behind it: %s', async (_name, next) => {
    const answers: Array<(said: Transcription) => void> = []
    const { port, host, greet, note, notes } = await plugged({ transcribe: () => new Promise((resolve) => { answers.push(resolve) }) })
    await greet()
    note(undefined, { agentId: 'a1', uploadId: 'n1' })
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'c1' })
    next(port)
    await settle()
    answers[0]!(says(WORDS))
    await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledOnce())
    expect(vi.mocked(host.sendTurn).mock.calls[0]!.slice(0, 2)).toEqual(['a1', WORDS])
    await vi.waitFor(() => expect(port.of('voice.transcript')).toContainEqual(expect.objectContaining({ agentId: 'a1', text: WORDS, uploadId: 'n1' })))
    if (answers[1]) {
      answers[1](says('Yes.'))
      await vi.waitFor(() => expect(notes()).toEqual(['Yes.']))
    }
  })

  // The Pro says it once the note is gone, which is when its words are in: called unheard before that, Chief would say it again.
  it('what Chief says behind a note to an agent waits for that note, and for its words to be made out', async () => {
    const answers: Array<(said: Transcription) => void> = []
    const { desk, lines, port, greet } = await plugged({ transcribe: () => new Promise((resolve) => { answers.push(resolve) }) })
    await greet()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    onTestFinished(() => { vi.useRealTimers() })
    const said = () => lines.filter((line) => 'said' in line)
    port.heard = (packet) => port.say({ t: 'chief.ack', id: 41, offset: packet.readUInt32LE(4) + packet.length - 12 })
    port.say({ t: 'chief.control', op: 'talk' })
    port.say({ t: 'voice.begin', agentId: 'a1', lang: 'en', sr: 16_000, uploadId: 'n1' })
    port.pcm(Buffer.concat(heardClip()))
    expect(desk.say({ id: 41, text: 'And the button.' })).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    expect([port.of('chief.say').length, said()]).toEqual([1, []])
    port.say({ t: 'voice.end', uploadId: 'n1' })
    await vi.advanceTimersByTimeAsync(15_000)
    expect([answers.length, said()]).toEqual([1, []])
    answers[0]!(says(WORDS))
    await vi.advanceTimersByTimeAsync(4_000)
    port.say({ t: 'chief.played', id: 41, ok: true })
    expect(said()).toEqual([{ said: { id: 41, ok: true } }])
    // With the note gone, a clip that is not heard of again is over.
    expect(desk.say({ id: 42, text: 'And this.' })).toBe(true)
    port.heard = (packet) => port.say({ t: 'chief.ack', id: 42, offset: packet.readUInt32LE(4) + packet.length - 12 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(said().at(-1)).toEqual({ said: { id: 42, ok: false } })
  })

  it('while the microphone is open, Chief does not speak first', async () => {
    const { port, greet, desk } = await plugged()
    await greet()
    port.say({ t: 'voice.begin', agentId: 'a1', lang: 'en', sr: 16_000, uploadId: 'u1' })
    expect(desk.say({ id: 1, text: 'Hello.' })).toBe(false)
    port.say({ t: 'voice.abort', uploadId: 'u1' })
    expect(desk.say({ id: 2, text: 'Hello.' })).toBe(true)
  })
})

// LIVE is voice notes (devices/harness-pro/docs/live-talk.md).
describe('a note for an agent', () => {
  const LINES = { ...PRO, lines: 'v4' }

  it('a Pro that has them is told that this computer does too, and any other is told of none', async () => {
    const [old, before, pro] = [await plugged(), await plugged(), await plugged()]
    await old.greet()
    // Its line stayed open: its notes go the old way until it has the new image.
    await before.greet({ ...PRO, lines: 'v3' })
    await pro.greet(LINES)
    for (const one of [old, before]) {
      expect(one.port.of('chief.ready')).toEqual([{ t: 'chief.ready', overs: true }])
      expect(one.port.of('chief.news')).toEqual([])
    }
    expect(pro.port.of('chief.ready')).toEqual([{ t: 'chief.ready', overs: true, lines: true }])
    expect(pro.port.of('chief.news')).toEqual([{ t: 'chief.news', ids: [] }])
  })

  it('is told with whom it is for, and goes nowhere by itself; its pane comes up as it begins, and nothing answers it', async () => {
    const voiceTerms = vi.fn(() => ['roof'])
    const { port, host, greet, note, lines, transcribe } = await plugged({ voiceTerms })
    await greet(LINES)
    note(undefined, { to: 'a1' })
    expect(host.focus).toHaveBeenCalledExactlyOnceWith('a1')
    await vi.waitFor(() => expect(lines.at(-1)).toEqual({ heard: expect.objectContaining({ text: WORDS, to: 'a1' }) }))
    expect(lines.slice(0, -1)).toEqual([{ touch: 'talk', to: 'a1' }, { recorded: true }])
    expect([port.of('voice.'), port.of('chief.end')]).toEqual([[], []])
    // As likely as in a note to that agent, and one word may be all of it.
    expect(voiceTerms).toHaveBeenCalledWith('a1')
    expect(transcribe.mock.calls[0]![4]).toMatchObject({ terms: ['roof'] })
    for (const never of ['sendTurn', 'route', 'routeInWindow', 'spoke', 'voiceRefusal'] as const) expect(host[never], never).not.toHaveBeenCalled()
  })

  it('is followed at once by the next: what was said in each goes, in order, also where the end of one was lost on the wire', async () => {
    const answers: Array<(said: Transcription) => void> = []
    const { port, greet, lines } = await plugged({ transcribe: () => new Promise((resolve) => { answers.push(resolve) }) })
    await greet(LINES)
    const begins = (uploadId: string): void => {
      port.say({ t: 'voice.begin', agentId: '@chief', to: 'a1', lang: 'en', sr: 16_000, uploadId })
      port.pcm(spoken('one syllable', { rms: 2_400, room: 270 }))
    }
    begins('u1')
    port.say({ t: 'voice.end', uploadId: 'u1', heard: true })
    begins('u2')
    // Its end does not come.
    begins('u3')
    port.say({ t: 'voice.end', uploadId: 'u3', heard: true })
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    for (const [i, text] of [[2, 'And tall.'], [1, 'And wide.'], [0, 'Make it blue.']] as const) answers[i]!(says(text))
    await vi.waitFor(() => expect(lines.flatMap((line) => 'heard' in line ? [[line.heard.to, line.heard.text]] : [])).toEqual([['a1', 'Make it blue.'], ['a1', 'And wide.'], ['a1', 'And tall.']]))
    expect(lines.filter((line) => 'touch' in line || 'over' in line)).toEqual([1, 2, 3].map(() => ({ touch: 'talk', to: 'a1' })))
  })

  it('is that agent\'s though they are with another by the time its words are made out', async () => {
    const answers: Array<(said: Transcription) => void> = []
    const { port, greet, note, lines } = await plugged({ transcribe: () => new Promise((resolve) => { answers.push(resolve) }) })
    await greet(LINES)
    note(undefined, { to: 'a1' })
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    note(undefined, { to: 'b2', uploadId: 'u2' })
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    answers[0]!(says('Make it blue.'))
    answers[1]!(says('Print it.'))
    await vi.waitFor(() => expect(lines.flatMap((line) => 'heard' in line ? [[line.heard.to, line.heard.text]] : [])).toEqual([['a1', 'Make it blue.'], ['b2', 'Print it.']]))
  })

  // On the board the last sound of a recording leaves after the press that ended it is told.
  it('is that agent\'s also where the press on a green key is told before its end, and that one\'s clip plays', async () => {
    const { port, desk, greet, lines } = await plugged()
    await greet(LINES)
    const sound = spoken('one syllable', { rms: 2_400, room: 270 })
    port.say({ t: 'voice.begin', agentId: '@chief', to: 'a1', lang: 'en', sr: 16_000, uploadId: 'u1' })
    port.pcm(sound)
    port.say({ t: 'chief.control', op: 'next', to: 'b2' })
    port.pcm(sound)
    port.say({ t: 'voice.end', uploadId: 'u1', heard: true })
    await vi.waitFor(() => expect(lines.flatMap((line) => 'heard' in line ? [[line.heard.to, line.heard.text]] : [])).toEqual([['a1', WORDS]]))
    expect(lines.filter((line) => 'touch' in line || 'over' in line)).toEqual([{ touch: 'talk', to: 'a1' }, { touch: 'next', to: 'b2' }])
    expect(desk.say({ id: 7, text: 'The page is there.', to: 'b2', ends: true })).toBe(true)
  })

  it('a note to an agent is told to Chief too where the Pro has an older image, once that agent has it', async () => {
    const [old, pro] = [await plugged(), await plugged()]
    await old.greet()
    await pro.greet(LINES)
    for (const one of [old, pro]) {
      one.note(undefined, { agentId: 'a1' })
      await vi.waitFor(() => expect(one.host.sendTurn).toHaveBeenCalledOnce())
      await settle()
    }
    expect(old.lines).toEqual([{ note: { to: 'a1', text: WORDS } }])
    expect(pro.lines).toEqual([])
  })
})

describe('the words a note is likely to hold', () => {
  it('go with it, to Chief or to an agent, and the ones doubted come back to Chief', async () => {
    const voiceTerms = vi.fn((to?: string) => to === '@chief' ? ['Phone prices'] : ['desk plants'])
    const transcribe = vi.fn(async (_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, _options?: TranscribeOptions): Promise<Transcription> =>
      ({ transcript: 'Trouble label on clock.', fallback: false, unsure: ['Trouble', 'clock'] }))
    const { greet, host, lines, logged, note, notes } = await plugged({ voiceTerms, transcribe } as Partial<CableHost>)
    await greet()
    note(spoken('two syllables', { rms: 2_400, room: 270 }))
    await vi.waitFor(() => expect(notes()).toHaveLength(1))
    expect(lines.find((line) => 'heard' in line)).toEqual({ heard: { id: expect.any(String), text: 'Trouble label on clock.', ms: expect.any(Number), loud: expect.any(Number), unsure: ['Trouble', 'clock'] } })
    note(undefined, { agentId: 'a1' })
    await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledOnce())
    expect(voiceTerms.mock.calls).toEqual([['@chief'], ['a1']])
    expect(transcribe.mock.calls.map(([, , , , options]) => options)).toEqual([{ terms: ['Phone prices'] }, { terms: ['desk plants'] }])
    expect(logged.join('\n')).not.toMatch(/Phone|plants|clock/)
  })

  // How a soft voice is heard is told by the log of a day: how loud it was, and whether its words came at the first try or the second.
  it('are in the log as numbers, by the first try and the second, of a note that says it was to Chief', async () => {
    const transcribe = vi.fn(async (_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, options?: TranscribeOptions) => options?.fallback ? says('Not yet.') : says('', true))
    const { greet, logged, note, notes } = await plugged({ transcribe })
    await greet()
    note()
    await vi.waitFor(() => expect(notes()).toEqual(['Not yet.']))
    const line = /^cable: voice (?:turn agent=@chief .* voice=\d+ floor=\d+ .* transcript=0|retry · transcript=8)$/
    expect(logged.filter((one) => line.test(one))).toHaveLength(2)
  })

  it('are told as loud as they were said, however long it was quiet before them', async () => {
    const { greet, lines, logged, note, notes } = await plugged({ transcribe: async () => says('Yes.') } as Partial<CableHost>)
    await greet()
    const word = Buffer.concat(heardClip()), loud = (): unknown[] => lines.flatMap((line) => 'heard' in line ? [line.heard.loud] : [])
    note(word)
    await vi.waitFor(() => expect(notes()).toHaveLength(1))
    note(Buffer.concat([Buffer.alloc(5 * 32_000), word]))
    await vi.waitFor(() => expect(notes()).toHaveLength(2))
    expect(loud()).toEqual([expect.any(Number), loud()[0]])
    expect(logged.filter((one) => /^cable: voice turn agent=@chief .* loud=[1-9]\d* /.test(one))).toHaveLength(2)
  })

  it('are none of what an answer asked for once more by another transcriber doubts', async () => {
    const transcribe = vi.fn(async (_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, options?: TranscribeOptions): Promise<Transcription> =>
      options?.fallback ? says('Yes.') : { transcript: '', fallback: true, unsure: ['Yes'] })
    const { greet, lines, note, notes } = await plugged({ transcribe })
    await greet()
    note()
    await vi.waitFor(() => expect(notes()).toEqual(['Yes.']))
    expect(lines.find((line) => 'heard' in line)).toEqual({ heard: { id: expect.any(String), text: 'Yes.', ms: expect.any(Number), loud: expect.any(Number) } })
  })
})

/** A note to Chief under way, through the backend's end of a stream (backend/src/lib/voiceStreamWs.ts), which says what the test
 *  has it say. */
/** [to]: on that agent's line, of a Pro that knows lines. */
async function streamed(over: Partial<CableHost> = {}, to?: string, /** Said to each stream behind the first. */ refusal?: object) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, handleProtocols: (protocols) => [...protocols][0] ?? false })
  onTestFinished(() => { server.close() })
  let begins = (_socket: ServerSocket): void => {}
  const transcriber = new Promise<ServerSocket>((resolve) => { begins = resolve })
  /** Of each recording one, in their order. The first is ready for Chief before they speak, and a line has its own. */
  const streams: ServerSocket[] = []
  server.on('connection', (socket) => {
    streams.push(socket)
    socket.send(JSON.stringify(streams.length > 1 && refusal ? refusal : { type: 'ready' }))
    if (streams.length === (to ? 2 : 1)) begins(socket)
  })
  await new Promise((resolve) => server.once('listening', resolve))
  const all = await plugged({ voiceStreamDial: () => ({ url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, token: async () => 'token' }), ...over })
  await all.greet({ ...PRO, ...(to && { lines: 'v4' }) })
  all.port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u1', ...(to && { to }) })
  const backend = await transcriber
  const got: Buffer[] = []
  backend.on('message', (data: Buffer, isBinary: boolean) => { if (isBinary) got.push(data) })
  const say = (frame: Record<string, unknown>) => backend.send(JSON.stringify(frame))
  /** Its sound, once the backend has all of it. */
  const sound = async (pcm: Buffer) => {
    all.port.pcm(pcm)
    await vi.waitFor(() => expect(Buffer.concat(got)).toHaveLength(pcm.length))
  }
  return { ...all, say, sound, streams, over: () => all.port.say({ t: 'voice.end', uploadId: 'u1' }) }
}

// "Yes, … but not today." said to a Pro whose language is Vietnamese was "Yes," to the stream, and an agent had it (2026-12-30).
describe('a note to Chief with far more speech in it than words', () => {
  /** A second and more of speech in five words, the last three behind a pause. */
  const whole = spoken('a sentence with pauses', { rms: 2_400, room: 270 }), yes = spoken('a hiss at its end', { rms: 2_400, room: 270 })
  const noted = (lines: ChiefLine[]) => lines.flatMap((line) => 'heard' in line ? [line.heard] : [])
  const said = async (second: string | undefined, text = 'Yes,', sound = whole) => {
    const transcribe = vi.fn(async (_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, _options?: TranscribeOptions): Promise<Transcription> => {
      if (second === undefined) throw new Error('down')
      return says(second)
    })
    const all = await streamed({ transcribe })
    await all.sound(sound)
    all.say({ type: 'partial', text, final: true, start: 0, end: sound.length / 32_000 })
    await settle()
    all.over()
    all.say({ type: 'done', text })
    await vi.waitFor(() => expect(noted(all.lines)).toHaveLength(1))
    return { ...all, transcribe, heard: noted(all.lines)[0]! }
  }

  it('hears the whole sentence of who speaks at the tap in a loud room, with no quiet in it', async () => {
    const all = await streamed(), words = 'How many orders came in?'
    await all.sound(Buffer.concat(heardClip()))
    all.say({ type: 'partial', text: words, final: true, start: 0, end: 0.4 })
    await vi.waitFor(() => expect(all.port.of('chief.heard')).toHaveLength(1))
    all.port.say({ t: 'chief.control', op: 'last', id: 0, by: 'tap' })
    all.over()
    all.say({ type: 'done', text: words })
    await vi.waitFor(() => expect(all.notes()).toEqual([words]))
  })

  it('does not take a long order as final at the pause or at the end of a short sound', async () => {
    const all = await streamed(), words = 'Send the whole batch to the people who asked for it before the meeting.'
    await all.sound(yes)
    all.port.say({ t: 'chief.control', op: 'pause' })
    all.say({ type: 'partial', text: words, final: true, start: 0, end: yes.length / 32_000 })
    await vi.waitFor(() => expect(all.port.of('chief.heard')).toHaveLength(1))
    all.over()
    await settle()
    expect(noted(all.lines)).toEqual([])
    all.say({ type: 'done', text: words })
    await vi.waitFor(() => expect(all.notes()).toEqual(['']))
    expect(all.logged.join('\n')).not.toContain('batch')
  })

  it('is asked of the second transcriber, whose words are the ones that count', async () => {
    const { heard, logged, transcribe } = await said('Yes, but not today.')
    expect(heard).toMatchObject({ text: 'Yes, but not today.' })
    expect(heard.unsure).toBeUndefined()
    expect(transcribe.mock.calls.map(([pcm, , , , options]) => [pcm.equals(whole), options?.fallback])).toEqual([[true, true]])
    expect(logged.find((line) => line.startsWith('cable: voice turn'))).toMatch(/ spoken=1\d{3} /)
    expect(logged.join('\n')).not.toContain('Yes')
  })

  it.each([['makes nothing of it', ''], ['makes no more of it', 'Yes.'], ['is down', undefined]])('is doubted, every word of it, where that one %s: Chief asks back', async (_name, second) => {
    const { heard } = await said(second)
    expect(heard.text).toMatch(/^Yes[,.]$/)
    expect(heard.unsure).toEqual([heard.text])
  })

  it('is no yes at the pause either, where every word was sure', async () => {
    const all = await streamed({ transcribe: async () => says('Yes, but not today.') })
    await all.sound(whole)
    all.say({ type: 'partial', text: 'Yes,', final: true, start: 0, end: whole.length / 32_000 })
    await settle()
    all.port.say({ t: 'chief.control', op: 'pause' })
    await vi.waitFor(() => expect(all.lines.some((line) => 'perhaps' in line)).toBe(true))
    all.over()
    await settle()
    expect(noted(all.lines)).toEqual([])
    all.say({ type: 'done', text: 'Yes,' })
    await vi.waitFor(() => expect(noted(all.lines).map(({ text }) => text)).toEqual(['Yes, but not today.']))
  })

  it('is one too where the words end at a pause and somebody speaks behind it, however many they are', async () => {
    const all = await streamed({ transcribe: async () => says('Send it to the whole team today, but not to them.') })
    await all.sound(whole)
    all.say({ type: 'partial', text: 'Send it to the whole team today,', final: true, start: 0, end: 1 })
    await settle()
    all.over()
    all.say({ type: 'done', text: 'Send it to the whole team today,' })
    await vi.waitFor(() => expect(noted(all.lines).map(({ text }) => text)).toEqual(['Send it to the whole team today, but not to them.']))
  })

  // Somebody spoke behind them, and the second transcriber may be the very first one again, where the server has no other.
  it.each([['no more', 'Send it to the whole team today.', true], ['more', 'Send it to the whole team today, but not to them.', false]])(
    'and is doubted where the second one makes out %s than was known', async (_name, second, isDoubted) => {
      const all = await streamed({ transcribe: async () => says(second) })
      await all.sound(whole)
      all.say({ type: 'partial', text: 'Send it to the whole team today,', final: true, start: 0, end: 1 })
      await settle()
      all.over()
      all.say({ type: 'done', text: 'Send it to the whole team today,' })
      await vi.waitFor(() => expect(noted(all.lines)).toHaveLength(1))
      expect(noted(all.lines)[0]!.unsure).toEqual(isDoubted ? second.split(' ') : undefined)
    })

  it('is one too where the stream breaks off, and another transcriber has only the rest of it', async () => {
    const transcribe = vi.fn(async (_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, options?: TranscribeOptions) => says(options?.fallback ? 'Yes, but not today.' : ''))
    const all = await streamed({ transcribe })
    await all.sound(whole)
    all.say({ type: 'partial', text: 'Yes,', final: true, start: 0, end: whole.length / 32_000 })
    await settle()
    all.streams[0]!.terminate()
    await settle()
    all.over()
    await vi.waitFor(() => expect(noted(all.lines)).toHaveLength(1))
    expect(noted(all.lines)[0]).toMatchObject({ text: 'Yes, but not today.' })
    expect(all.logged.find((line) => line.startsWith('cable: voice turn'))).toMatch(/ spoken=1\d{3} /)
  })

  it('is no yes at its end, however sure it was at the pause before that', async () => {
    const all = await streamed({ transcribe: async () => says('Yes, but not today.') })
    const first = Buffer.concat([yes, unspoken(450, 270)])
    await all.sound(first)
    all.port.say({ t: 'chief.control', op: 'pause' })
    all.say({ type: 'partial', text: 'Yes.', final: true, start: 0, end: first.length / 32_000 })
    await vi.waitFor(() => expect(all.lines.some((line) => 'perhaps' in line)).toBe(true))
    // Less than a second of sound, so nobody has looked at it anew.
    all.port.pcm(Buffer.concat([spoken('two syllables', { rms: 2_400, room: 270 }), yes]))
    all.over()
    await settle()
    expect(noted(all.lines)).toEqual([])
    all.say({ type: 'done', text: 'Yes.' })
    await vi.waitFor(() => expect(noted(all.lines).map(({ text }) => text)).toEqual(['Yes, but not today.']))
  })

  it.each([['a short yes', 'Yes.', yes], ['a whole sentence', 'Yes, but not today.', whole]])('%s is as quick as ever: nobody else is asked', async (_name, text, sound) => {
    const { heard, transcribe } = await said('never asked', text, sound)
    expect(heard).toMatchObject({ text })
    expect(heard.unsure).toBeUndefined()
    expect(transcribe).not.toHaveBeenCalled()
  })
})

// English to a Pro on Vietnamese: the stream shows a word and takes it back, 4 sentences of 12 (2026-12-31).
describe('a note to Chief of which the stream has no word', () => {
  const whole = Buffer.concat([spoken('a sentence with pauses', { rms: 2_400, room: 270 }), unspoken(450, 270)]), words = 'What does it need from me?'
  const paused = async () => {
    const answers: Array<(text: string) => void> = []
    const transcribe = vi.fn((_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, _options?: TranscribeOptions) =>
      new Promise<Transcription>((resolve) => { answers.push((text) => resolve(says(text))) }))
    const all = await streamed({ transcribe })
    await all.sound(whole)
    all.say({ type: 'partial', text: 'H\u00e0o', final: false, start: 0, end: 0.4 })
    await vi.waitFor(() => expect(all.port.of('chief.heard')).toHaveLength(1))
    all.port.say({ t: 'chief.control', op: 'pause' })
    return { ...all, answers, transcribe }
  }

  it('is heard by the second transcriber while the microphone is still open, and Chief has it as that shuts', async () => {
    const { answers, lines, logged, notes, over, port, say, transcribe } = await paused()
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    expect([port.of('voice.'), notes()]).toEqual([[], []])
    answers[0]!(words)
    await settle()
    // Not before its end: they may go on.
    expect(notes()).toEqual([])
    over()
    say({ type: 'done', text: '' })
    await vi.waitFor(() => expect(notes()).toEqual([words]))
    expect(lines.flatMap((line) => 'heard' in line ? [line.heard.unsure] : [])).toEqual([undefined])
    expect(transcribe.mock.calls.map(([pcm, , , , options]) => [pcm.equals(whole), options?.fallback])).toEqual([[true, true]])
    expect(logged.join('\n')).not.toContain('need')
  })

  it('is asked for whole where they went on after the pause', async () => {
    const { answers, notes, over, port, say, transcribe } = await paused()
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    port.say({ t: 'chief.control', op: 'resume' })
    port.pcm(whole)
    await settle()
    answers[0]!('What does it need')
    over()
    say({ type: 'done', text: '' })
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    answers[1]!(words)
    await vi.waitFor(() => expect(notes()).toEqual([words]))
    expect(transcribe.mock.calls.map(([pcm]) => pcm.length)).toEqual([whole.length, 2 * whole.length])
  })
})

// People change between Vietnamese and English from one sentence to the next, and a stream keeps to one language (voiceEars.ts).
describe('what is said to Chief on a dial whose language is Vietnamese', () => {
  const sound = Buffer.concat([spoken('a sentence with pauses', { rms: 2_400, room: 270 }), unspoken(450, 270)])
  /** They say it: what each stream makes of it, by its language. [isLate]: neither says that it is through. */
  const said = async (made: Record<string, string>, lang = 'vi', to?: string, isLate = false) => {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' }), opened: string[] = [], streams = new Map<string, ServerSocket>(), got = new Map<string, number>()
    onTestFinished(() => new Promise<void>((resolve) => { for (const client of server.clients) client.terminate(); server.close(() => resolve()) }))
    await new Promise((resolve) => server.once('listening', resolve))
    server.on('connection', (socket, request) => {
      const language = new URL(request.url!, 'ws://x').searchParams.get('lang')!, text = made[language] ?? ''
      opened.push(language)
      if (!streams.has(language)) streams.set(language, socket)
      socket.send(JSON.stringify({ type: 'ready' }))
      socket.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) {
          got.set(language, (got.get(language) ?? 0) + data.length)
          if (got.get(language) === sound.length && text) socket.send(JSON.stringify({ type: 'partial', text, final: true, start: 0, end: sound.length / 32_000 }))
        } else if (JSON.parse(data.toString()).type === 'finalize' && !isLate) socket.send(JSON.stringify({ type: 'done', text }))
      })
    })
    const url = (language: string) => `ws://127.0.0.1:${(server.address() as AddressInfo).port}?lang=${language}`
    const all = await plugged({ voiceStreamDial: (language) => ({ url: url(language), token: async () => 'token' }), voiceLang: () => lang })
    await all.greet({ ...PRO, ...(to && { lines: 'v2' }) })
    all.port.say({ t: 'voice.begin', agentId: '@chief', lang, sr: 16_000, uploadId: 'u1', ...(to && { to }) })
    all.port.pcm(sound)
    await vi.waitFor(() => expect(got.get(lang)).toBe(sound.length))
    return { ...all, opened, streams, over: () => all.port.say({ t: 'voice.end', uploadId: 'u1' }) }
  }

  it.each([
    ['English is heard by a stream for it, and nobody is asked again', { en: 'What do they need from us?' }, 'What do they need from us?'],
    ['Vietnamese by its own, whatever the other one makes of it', { vi: 'Nh\u1edd in l\u1ea1i b\u1ea3ng gi\u00e1.', en: 'Now you in light bang yeah and some more.' }, 'Nh\u1edd in l\u1ea1i b\u1ea3ng gi\u00e1.'],
  ])('%s', async (_name, made, words) => {
    const { host, logged, notes, over, opened } = await said(made)
    expect(opened.slice(0, 2).sort()).toEqual(['en', 'vi'])
    over()
    await vi.waitFor(() => expect(notes()).toEqual([words]))
    expect(host.transcribe).not.toHaveBeenCalled()
    expect(logged.join('\n')).not.toMatch(/need|b\u1ea3ng/)
  })

  it('acts on no English while its own stream may still have the say, and on that alone once it has', async () => {
    const { lines, logged, notes, over, port, streams } = await said({ en: 'Come on, do go in and get it.' }, 'vi', undefined, true)
    port.say({ t: 'chief.control', op: 'pause' })
    // Chief may think about it meanwhile.
    await vi.waitFor(() => expect(lines.flatMap((line) => 'perhaps' in line ? [line.perhaps.text] : [])).toEqual(['Come on, do go in and get it.']))
    over()
    await settle()
    expect(notes()).toEqual([])
    streams.get('vi')!.send(JSON.stringify({ type: 'done', text: 'Kh\u00f4ng, \u0111\u1eebng g\u1eedi.' }))
    await vi.waitFor(() => expect(notes()).toEqual(['Kh\u00f4ng, \u0111\u1eebng g\u1eedi.']))
    expect(logged.join('\n')).not.toMatch(/get it|g\u1eedi/)
  })

  it('nor on wrong words that its own is sure of', async () => {
    const garbled = 'Read mebacory list for all.', en = 'Read me the whole bakery list for all of them.', { lines, notes, over, port, streams } = await said({ vi: garbled, en }, 'vi', undefined, true)
    port.say({ t: 'chief.control', op: 'pause' })
    await vi.waitFor(() => expect(lines.flatMap((line) => 'perhaps' in line ? [line.perhaps.text] : []).at(-1)).toBe(en))
    over()
    await settle()
    expect(notes()).toEqual([])
    for (const [language, text] of [['vi', garbled], ['en', en]] as const) streams.get(language)!.send(JSON.stringify({ type: 'done', text }))
    await vi.waitFor(() => expect(notes()).toEqual([en]))
  })

  it('leaves no Vietnamese word out by where a colleague stood in the English', async () => {
    const { desk, lines, notes, over, port, streams } = await said({ en: 'Now you in light bang' }, 'vi', undefined, true)
    port.say({ t: 'chief.control', op: 'pause' })
    await vi.waitFor(() => expect(lines.some((line) => 'perhaps' in line)).toBe(true))
    // Behind the key that opens each clip, and before the next look of a second.
    const farther = spoken('a sentence with pauses', { rms: 700, room: 270 }).subarray(300 * 32, 1_500 * 32)
    port.pcm(farther)
    streams.get('en')!.send(JSON.stringify({ type: 'partial', text: 'my hope yeah', final: true, start: 0, end: (sound.length + farther.length) / 32_000 }))
    await vi.waitFor(() => expect(lines.some((line) => 'aside' in line)).toBe(true))
    const { id, n } = lines.flatMap((line) => 'aside' in line ? [line.aside] : [])[0]!
    desk.through(id, { aside: { n, isTheirs: false } })
    port.say({ t: 'chief.control', op: 'resume' })
    port.pcm(sound)
    over()
    await settle()
    streams.get('vi')!.send(JSON.stringify({ type: 'done', text: 'Nh\u1edd in l\u1ea1i b\u1ea3ng gi\u00e1 cho kh\u00e1ch \u0111i nh\u00e9' }))
    await vi.waitFor(() => expect(notes()).toEqual(['Nh\u1edd in l\u1ea1i b\u1ea3ng gi\u00e1 cho kh\u00e1ch \u0111i nh\u00e9']))
  })

  it('sends nothing up for the English stream that breaks off behind the end', async () => {
    const { host, notes, over, streams } = await said({}, 'vi', undefined, true)
    over()
    await settle()
    streams.get('en')!.terminate()
    await settle()
    streams.get('vi')!.send(JSON.stringify({ type: 'done', text: 'Xong ch\u01b0a?' }))
    await vi.waitFor(() => expect(notes()).toEqual(['Xong ch\u01b0a?']))
    expect(host.transcribe).not.toHaveBeenCalled()
  })

  it('has one stream where the dial\'s language is another, and for a note to an agent', async () => {
    expect((await said({ en: 'What is new?' }, 'en')).opened).toEqual(['en'])
    // The two are the talk's, open before its microphone is.
    expect((await said({ vi: 'Xong ch\u01b0a?' }, 'vi', 'a1')).opened.filter((lang) => lang === 'vi')).toHaveLength(2)
  })
})

// As recorded in an office on 2026-12-31: words were made out of people far off, with no speech in the sound.
describe('words that Chief hears behind theirs', () => {
  it.each([
    ['far off in the room', 'a sentence with pauses', 400, true], ['the person, a third as loud', 'a sentence with pauses', 800, undefined],
  ] as const)('come with whether anybody speaks in it by its sound: %s', async (_name, family, rms, speechless) => {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    let got = 0
    onTestFinished(() => new Promise<void>((resolve) => { for (const client of server.clients) client.terminate(); server.close(() => resolve()) }))
    await new Promise((resolve) => server.once('listening', resolve))
    server.on('connection', (socket) => {
      socket.send(JSON.stringify({ type: 'ready' }))
      socket.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) got += data.length
        else if (JSON.parse(data.toString()).type === 'finalize') socket.send(JSON.stringify({ type: 'done', text: 'Copy that.' }))
      })
    })
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`
    const { desk, greet, lines, port } = await plugged({ voiceStreamDial: () => ({ url, token: async () => 'token' }) }), heard = () => lines.flatMap((line) => 'heard' in line ? [line.heard] : [])
    await greet()
    const says_ = async (sound: Buffer, uploadId: string, n: number) => {
      const from = got
      port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId })
      port.pcm(sound)
      await vi.waitFor(() => expect(got - from).toBe(sound.length))
      port.say({ t: 'voice.end', uploadId })
      await vi.waitFor(() => expect(heard()).toHaveLength(n))
    }
    await says_(sentence(), 'u1', 1)
    desk.end(true, heard()[0]!.id)
    await says_(spoken(family, { rms, room: 270 }), 'u2', 2)
    expect(heard().map((one) => [one.text, one.speechless])).toEqual([['Copy that.', undefined], ['Copy that.', speechless]])
  })
})

// "Yes, … but not today." again: the Pro's ear took what came after the pause for nothing, and ended the recording inside of it (2026-12-30).
describe('a note to Chief that the Pro ended while they still spoke', () => {
  // So little more that the words are not too few for it.
  const yes = spoken('a hiss at its end', { rms: 2_400, room: 270 }), more = spoken('one syllable', { rms: 2_400, room: 270 })
  const quiet = (ms: number) => unspoken(ms, 270)
  const noted = (lines: ChiefLine[]) => lines.flatMap((line) => 'heard' in line ? [line.heard] : [])
  /** [then] comes after half a second in which nobody spoke, of which the Pro told; [resumes]: it heard them go on. */
  const said = async (then: Buffer, { resumes = false, over = {} }: { resumes?: boolean; over?: Partial<CableHost> } = {}) => {
    const all = await streamed(over)
    const before = Buffer.concat([yes, quiet(450)])
    await all.sound(before)
    all.port.say({ t: 'chief.control', op: 'pause' })
    all.say({ type: 'partial', text: 'Yes.', final: true, start: 0, end: before.length / 32_000 })
    await vi.waitFor(() => expect(all.lines.some((line) => 'perhaps' in line)).toBe(true))
    if (resumes) all.port.say({ t: 'chief.control', op: 'resume' })
    all.port.pcm(then)
    all.over()
    await settle()
    const early = noted(all.lines).length
    all.say({ type: 'done', text: 'Yes.' })
    await vi.waitFor(() => expect(noted(all.lines)).toHaveLength(1))
    return { ...all, early, heard: noted(all.lines)[0]! }
  }

  it('is doubted, every word of it: Chief asks back, and nothing goes out on the words that were sure', async () => {
    const { early, heard } = await said(Buffer.concat([quiet(100), more, quiet(50)]))
    expect([early, heard.text, heard.unsure]).toEqual([0, 'Yes.', ['Yes.']])
  })

  // The agent got four words of a colleague's in place of theirs (2026-12-31).
  it.each([['has them', 'Yes.'], ['has none in the end', '']])('for an agent, that nobody ended, goes as it was followed, and by the count of no other transcriber: the first %s', async (_, first) => {
    const transcribe = vi.fn(async () => says('Grandma bakes on Sundays.')), all = await streamed({ transcribe }, 'a1')
    await all.sound(yes)
    all.say({ type: 'partial', text: 'Yes.', final: true, start: 0, end: yes.length / 32_000 })
    await vi.waitFor(() => expect(all.port.of('chief.heard')).toHaveLength(1))
    all.port.pcm(Buffer.concat([more, more, more, more]))
    all.port.say({ t: 'voice.end', uploadId: 'u1', heard: true, by: 'time' })
    await settle()
    all.say({ type: 'done', text: first })
    await vi.waitFor(() => expect(noted(all.lines)).toMatchObject([{ text: 'Yes.', to: 'a1' }]))
    expect(transcribe).not.toHaveBeenCalled()
  })
  it('and so is what another transcriber makes of it', async () => {
    const { greet, lines, note, port } = await plugged({ transcribe: async () => says('Yes.') })
    await greet()
    note(null)
    await vi.waitFor(() => expect(noted(lines)).toHaveLength(1))
    port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u2' })
    port.pcm(Buffer.concat([yes, quiet(450)]))
    port.say({ t: 'chief.control', op: 'pause' })
    port.pcm(Buffer.concat([quiet(100), more]))
    port.say({ t: 'voice.end', uploadId: 'u2' })
    await vi.waitFor(() => expect(noted(lines).at(-1)).toMatchObject({ text: 'Yes.', unsure: ['Yes.'] }))
  })

  it.each<[string, Buffer]>([['the pause was one', quiet(600)], ['a tap ended it sooner', quiet(20)]])('is as sure and as quick as ever where %s', async (_name, then) => {
    const { early, heard } = await said(then)
    expect([early, heard.text, heard.unsure]).toEqual([1, 'Yes.', undefined])
  })

  it.each<[string, Buffer, string[] | undefined]>([['they had just gone on', Buffer.concat([more, quiet(50)]), ['Yes.']], ['they were done', quiet(100), undefined]])(
    'and where the computer itself says that no word came for a while: %s', async (_name, then, unsure) => {
      const all = await streamed(), before = Buffer.concat([yes, quiet(1_000)])
      await all.sound(before)
      all.say({ type: 'partial', text: 'Yes.', final: true, start: 0, end: 0.4 })
      all.say({ type: 'partial', text: '', final: true, start: 0.4, end: before.length / 32_000 })
      // Their model is sure that they were through.
      const told = await vi.waitFor(() => all.lines.flatMap((line) => 'perhaps' in line ? [line.perhaps.id] : []).at(-1) ?? Promise.reject(new Error('nothing told')))
      all.desk.through(told, { chance: 1, ready: true, plain: true })
      await vi.waitFor(() => expect(all.port.of('chief.heard').at(-1)).toEqual({ t: 'chief.heard', over: true }))
      all.port.say({ t: 'chief.control', op: 'resume' })
      all.port.pcm(then)
      all.over()
      all.say({ type: 'done', text: 'Yes.' })
      await vi.waitFor(() => expect(noted(all.lines)).toHaveLength(1))
      expect(noted(all.lines)[0]!.unsure).toEqual(unsure)
      expect(all.logged.find((line) => line.startsWith('cable: voice turn'))).toMatch(unsure ? / ended=over cut=1 / : / ended=over cut=0 /)
    })

  // "Yes, Shop." was "Yes." to Chief, 8 times in a day (2026-12-31).
  it.each<[string, number, string[] | undefined]>([['as loud', 2_400, undefined], ['more softly', 700, ['Yes.', 'Shop.']]])('all of it reaches Chief where the next word is told only long after it was said, %s', async (_name, rms, unsure) => {
    // Behind the key that opens each clip.
    const all = await streamed(), first = Buffer.concat([yes, quiet(150)]), rest = Buffer.concat([quiet(100), spoken('one syllable', { rms, room: 270 }).subarray(300 * 32), quiet(900)]), whole = first.length + rest.length
    await all.sound(first)
    all.say({ type: 'partial', text: 'Yes.', final: true, start: 0, end: first.length / 32_000 })
    all.port.pcm(rest)
    await settle()
    all.say({ type: 'partial', text: '', final: true, start: first.length / 32_000, end: (whole - 8_000) / 32_000 })
    all.port.say({ t: 'chief.control', op: 'pause' })
    const { id } = await vi.waitFor(() => all.lines.flatMap((line) => 'perhaps' in line ? [line.perhaps] : []).at(-1) ?? Promise.reject(new Error('nothing told')))
    all.desk.through(id, { chance: 1, ready: true })
    all.say({ type: 'partial', text: 'Shop.', final: true, start: (whole - 8_000) / 32_000, end: whole / 32_000 })
    // Told to Chief as theirs, or asked about.
    await vi.waitFor(() => expect(JSON.stringify(all.lines)).toContain('Shop.'))
    all.over()
    all.say({ type: 'done', text: 'Yes. Shop.' })
    await vi.waitFor(() => expect(noted(all.lines)).toHaveLength(1))
    expect(noted(all.lines)[0]).toMatchObject({ text: 'Yes. Shop.' })
    expect(noted(all.lines)[0]!.unsure).toEqual(unsure)
    expect(all.logged.join('\n')).not.toMatch(/Shop/)
  })

  // The Pro takes the first word it is told of for half a second old, and tells of a pause at once: the word may still sound.
  it.each<[string, boolean]>([['ends there', false], ['goes on behind it', true]])('is told by what is behind the word, where the pause was told in the middle of it: it %s', async (_name, isMore) => {
    const all = await streamed(), word = spoken('one syllable', { rms: 2_400, room: 270 }), half = 9_600
    await all.sound(word.subarray(0, half))
    all.say({ type: 'partial', text: 'Yes.', final: true, start: 0, end: half / 32_000 })
    await vi.waitFor(() => expect(all.port.of('chief.heard')).toHaveLength(1))
    all.port.say({ t: 'chief.control', op: 'pause' })
    all.port.pcm(Buffer.concat([word.subarray(half), quiet(350), ...(isMore ? [more] : [])]))
    all.over()
    all.say({ type: 'done', text: 'Yes.' })
    await vi.waitFor(() => expect(noted(all.lines)).toHaveLength(1))
    expect(noted(all.lines)[0]!.unsure).toEqual(isMore ? ['Yes.'] : undefined)
  })

  it('is one where the next word had just begun as the first was made out', async () => {
    const all = await streamed(), begins = 3_200, before = Buffer.concat([yes, quiet(300), more.subarray(0, begins)])
    await all.sound(before)
    all.say({ type: 'partial', text: 'Yes.', final: true, start: 0, end: before.length / 32_000 })
    await vi.waitFor(() => expect(all.port.of('chief.heard')).toHaveLength(1))
    all.port.say({ t: 'chief.control', op: 'pause' })
    all.port.pcm(more.subarray(begins))
    all.over()
    all.say({ type: 'done', text: 'Yes.' })
    await vi.waitFor(() => expect(noted(all.lines)).toHaveLength(1))
    expect(noted(all.lines)[0]!.unsure).toEqual(['Yes.'])
  })

  // The Pro says that they go on only where its own ear hears them.
  it('is not one where the words of it were all made out', async () => {
    const all = await streamed(), first = Buffer.concat([yes, quiet(450)]), rest = Buffer.concat([quiet(100), more, quiet(400)])
    await all.sound(first)
    all.port.say({ t: 'chief.control', op: 'pause' })
    all.say({ type: 'partial', text: 'Yes,', final: true, start: 0, end: first.length / 32_000 })
    await vi.waitFor(() => expect(all.port.of('chief.heard')).toHaveLength(1))
    all.port.pcm(rest)
    await settle()
    all.say({ type: 'partial', text: 'but not now.', final: true, start: first.length / 32_000, end: (first.length + rest.length) / 32_000 })
    await vi.waitFor(() => expect(all.port.of('chief.heard')).toHaveLength(2))
    all.over()
    all.say({ type: 'done', text: 'Yes, but not now.' })
    await vi.waitFor(() => expect(noted(all.lines)).toHaveLength(1))
    expect(noted(all.lines)[0]).toMatchObject({ text: 'Yes, but not now.' })
    expect(noted(all.lines)[0]!.unsure).toBeUndefined()
  })

  it('is not one where the Pro heard them go on', async () => {
    const { heard } = await said(Buffer.concat([quiet(100), more, quiet(50)]), { resumes: true })
    expect(heard.unsure).toBeUndefined()
  })
})

describe('a note to Chief that is only the room', () => {
  /** Chief is told that nothing was made out, and the Pro that its microphone is open again. */
  const isNothing = async ({ port, notes, transcribe }: Awaited<ReturnType<typeof streamed>>) => {
    await vi.waitFor(() => expect(port.of('chief.end')).toHaveLength(1))
    expect(notes()).toEqual([''])
    expect(transcribe).not.toHaveBeenCalled()
  }

  it.each<[string, Buffer]>([['with nobody heard in it', unspoken(1_500, 110)], ['that the judge takes for somebody', spoken('two syllables', { rms: 2_000, room: 110 })]])(
    '%s opens the microphone again within half a second', async (_name, clip) => {
      const one = await streamed()
      await one.sound(clip)
      const at = performance.now()
      one.over()
      setTimeout(() => one.say({ type: 'done', text: '' }), 280)
      await isNothing(one)
      expect(performance.now() - at).toBeLessThan(500)
    })

  // Loud enough for the computer's gate, or heard by the Pro's own ear: it says so at the end, and one from before that tells a
  // pause only after a voice.
  it.each<[string, Buffer, { pauses?: true; heard?: boolean }, string]>([
    ['loud', Buffer.concat(heardClip()), {}, 'Yes.'], ['low, before a pause', unspoken(1_500, 110), { pauses: true }, 'Yes.'],
    ['low, as the Pro says', unspoken(1_500, 110), { heard: true }, 'Yes.'], ['and not where the Pro says nobody was', unspoken(1_500, 110), { pauses: true, heard: false }, ''],
  ])('is asked of the second transcriber where somebody was heard: %s', async (_name, clip, { pauses, heard }, made) => {
    const transcribe = vi.fn(async (_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, _options?: TranscribeOptions) => says('Yes.'))
    const { port, sound, say, notes } = await streamed({ transcribe })
    await sound(clip)
    if (pauses) port.say({ t: 'chief.control', op: 'pause' })
    port.say({ t: 'voice.end', uploadId: 'u1', ...(heard !== undefined && { heard }) })
    say({ type: 'done', text: '' })
    await vi.waitFor(() => expect(notes()).toEqual([made]))
    expect(transcribe.mock.calls.map(([, , , , options]) => options)).toEqual(made ? [{ fallback: true }] : [])
  })

  it('does not take a long order from the second recognizer with no loud speech', async () => {
    const all = await streamed({ transcribe: async () => says('Send all those old files to the customers who asked for them.') })
    await all.sound(unspoken(1_500, 110))
    all.port.say({ t: 'voice.end', uploadId: 'u1', heard: true })
    all.say({ type: 'done', text: '' })
    await vi.waitFor(() => expect(all.notes()).toEqual(['']))
    expect(all.logged.join('\n')).not.toContain('customers')
    // Nobody spoke, and Chief had asked them to say it again (2026-12-31).
    expect(all.lines.find((line) => 'heard' in line)).toEqual({ heard: { id: expect.anything(), text: '', ms: expect.any(Number) } })
  })

  it('and asks for one again that somebody said, of which so much was made out that it cannot be so', async () => {
    const all = await streamed({ transcribe: async () => says('Send all those old files to the customers who asked for them, and tell all of them that the shop is shut on Monday and on Tuesday too, please.') })
    await all.sound(spoken('one syllable', { rms: 2_400, room: 270 }))
    all.port.say({ t: 'voice.end', uploadId: 'u1', heard: true })
    all.say({ type: 'done', text: '' })
    await vi.waitFor(() => expect(all.notes()).toEqual(['']))
    expect(all.lines.find((line) => 'heard' in line)).toMatchObject({ heard: { text: '', tooMany: true } })
  })

  // Two seconds of an order came back as no word, twice, and they heard nothing (2026-12-31).
  it.each([['a sentence with pauses', true], ['one syllable', undefined]] as const)('speech with no word made out of it, Chief asks for again, and one word is let be: %s', async (family, tooMany) => {
    const all = await streamed({ transcribe: async () => says('') })
    await all.sound(spoken(family, { rms: 2_400, room: 270 }))
    all.port.say({ t: 'voice.end', uploadId: 'u1', heard: true })
    all.say({ type: 'done', text: '' })
    await vi.waitFor(() => expect(all.notes()).toEqual(['']))
    const line = all.lines.find((one) => 'heard' in one) as { heard: { tooMany?: true } }
    expect(line.heard.tooMany).toBe(tooMany)
  })

  it('is no letter, not in a pause either; one that somebody said is, and a hum, which Chief knows what to make of', async () => {
    const quiet = await streamed()
    await quiet.sound(unspoken(1_500, 110))
    quiet.say({ type: 'partial', text: 'I', final: true, start: 0, end: 1.4 })
    quiet.port.say({ t: 'chief.control', op: 'pause' })
    await settle()
    quiet.over()
    quiet.say({ type: 'done', text: 'I' })
    await isNothing(quiet)
    expect(quiet.lines.filter((line) => 'perhaps' in line)).toEqual([])

    const loud = await streamed()
    await loud.sound(Buffer.concat(heardClip()))
    loud.over()
    loud.say({ type: 'done', text: 'B.' })
    await vi.waitFor(() => expect(loud.notes()).toEqual(['B.']))

    const hummed = await streamed()
    await hummed.sound(unspoken(1_500, 110))
    hummed.say({ type: 'partial', text: 'Mm-hmm', final: true, start: 0, end: 1.4 })
    await settle()
    hummed.over()
    hummed.say({ type: 'done', text: 'Mm-hmm.' })
    await vi.waitFor(() => expect(hummed.notes()).toEqual(['Mm-hmm.']))
  })
})

// Harness was back, and the Pro greets once in 15 s: until then a tap on its light went to nobody (2026-12-29).
describe('a Pro that has not greeted this Harness yet', () => {
  const GREET = [{ t: 'hello' }]

  it('is asked to as its port opens, where it is known for a Pro; any other board hears nothing', async () => {
    const known = await plugged({ isKnownPro: () => true })
    await vi.waitFor(() => expect(known.port.sent).toEqual(GREET))
    await known.greet()
    expect(known.port.of('hello')).toEqual(GREET)
    for (const over of [{}, { isKnownPro: () => false }]) {
      const { port } = await plugged(over)
      await settle()
      port.say({ t: 'pong' })
      port.say({ t: 'voice.begin', agentId: 'a1', lang: 'en', sr: 16_000, uploadId: 'u1' })
      await settle()
      expect(port.sent).toEqual([])
    }
  })

  it('is asked to when it says what only a Pro does, once, and no more after it did', async () => {
    const { greet, port } = await plugged()
    port.say({ t: 'chief.control', op: 'talk' })
    port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u1' })
    port.say({ t: 'chief.control', op: 'over', by: 'tap' })
    await settle()
    expect(port.sent).toEqual(GREET)
    await greet()
    port.say({ t: 'chief.control', op: 'talk' })
    await settle()
    expect(port.of('hello')).toEqual(GREET)
  })
})

// It takes 0.8 s to open, and a word said in that time was made out late (2026-12-29).
describe('the stream of a recording to Chief', () => {
  /** A Pro on a computer with a transcriber that takes a stream, and those that were opened, the sound that each got with it. */
  const waiting = async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0, handleProtocols: (protocols) => [...protocols][0] ?? false })
    onTestFinished(() => { server.close() })
    await new Promise((resolve) => server.once('listening', resolve))
    const streams: Array<{ bytes: number; isOpen: boolean; say(frame: Record<string, unknown>): void }> = []
    server.on('connection', (socket) => {
      const one = { bytes: 0, isOpen: true, say: (frame: Record<string, unknown>) => socket.send(JSON.stringify(frame)) }
      streams.push(one)
      one.say({ type: 'ready' })
      socket.on('message', (data: Buffer, isBinary: boolean) => { if (isBinary) one.bytes += data.length })
      socket.on('close', () => { one.isOpen = false })
    })
    const all = await plugged({ voiceStreamDial: () => ({ url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, token: async () => 'token' }) })
    all.port.heard = (packet) => { all.port.say({ t: 'chief.ack', id: packet.readUInt32LE(0), offset: packet.readUInt32LE(4) + packet.length - 12 }) }
    const begin = (uploadId: string) => { all.port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId }); all.port.pcm(Buffer.concat(heardClip())) }
    return { ...all, streams, begin }
  }

  it('is open as the Pro is plugged in, for what they say first', async () => {
    const { begin, greet, streams } = await waiting()
    await greet()
    await vi.waitFor(() => expect(streams).toHaveLength(1))
    begin('u1')
    await vi.waitFor(() => expect(streams[0]!.bytes).toBeGreaterThan(0))
    expect(streams).toHaveLength(1)
  })

  it('is open while Chief still speaks, as the microphone opens after that; not where it ends the talk', async () => {
    const { begin, desk, greet, lines, port, streams } = await waiting()
    await greet()
    /** They say it into a stream, and Chief answers. */
    const answered = async (n: number, text: string, more: { ends?: true } = {}) => {
      begin(`u${n}`)
      await vi.waitFor(() => expect(streams[n - 1]?.bytes).toBeGreaterThan(0))
      port.say({ t: 'voice.end', uploadId: `u${n}` })
      streams[n - 1]!.say({ type: 'done', text })
      const { heard } = await vi.waitFor(() => { const one = lines.filter((line) => 'heard' in line)[n - 1]; expect(one).toBeDefined(); return one as { heard: { id: string } } })
      expect(streams).toHaveLength(n)
      expect(desk.say({ id: n, text: 'The phone prices.', answers: heard.id, ...more })).toBe(true)
      await vi.waitFor(() => expect(port.sound.at(-1)!.readUInt32LE(0)).toBe(n))
      await settle()
    }
    await answered(1, 'What waits?')
    await vi.waitFor(() => expect(streams).toHaveLength(2))
    port.say({ t: 'chief.played', id: 1, ok: true })
    // Into the one that was open, and Chief says goodbye: no other.
    await answered(2, 'Good night.', { ends: true })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(streams).toHaveLength(2)
  })

  it('is closed again when the talk is over with nothing said, or the Pro is gone', async () => {
    for (const over of [({ port }: Awaited<ReturnType<typeof waiting>>) => { port.say({ t: 'chief.control', op: 'talk' }); port.say({ t: 'chief.control', op: 'over', by: 'tap' }) },
      ({ port }: Awaited<ReturnType<typeof waiting>>) => { void port.close() }]) {
      const all = await waiting()
      await all.greet()
      await vi.waitFor(() => expect(all.streams).toHaveLength(1))
      over(all)
      await vi.waitFor(() => expect(all.streams[0]!.isOpen).toBe(false))
      expect(all.logged.filter((line) => line.startsWith('cable: voice stream'))).toEqual([])
    }
  })
})

it('speaks with them in the language they chose on the Pro, as it is now, else in the computer\'s', async () => {
  const settings = { brightness: 80, character: 0, face: 720, muted: false, quiet: false, straightTitle: false, focusFace: false, scrollReversed: false, round: false }
  const { desk, greet, port } = await plugged()
  await greet()
  expect(desk.lang).toBe('en')
  await greet({ ...PRO, settings: { ...settings, voiceLang: 'vi' } } as never)
  expect(desk.lang).toBe('vi')
  port.say({ t: 'settings.state', ok: true, settings: { ...settings, voiceLang: 'en' } })
  await settle()
  expect(desk.lang).toBe('en')
  port.close()
  await vi.waitFor(() => expect(desk.lang).toBeUndefined())
})

it('how loud a sentence was is told with it, as the level that its log line has', async () => {
  const { lines, logged, notes, over, port, say, sound } = await streamed()
  await sound(spoken('two syllables', { rms: 3_350, room: 300 }))
  say({ type: 'partial', text: 'Keep the label.', final: true, start: 0, end: 0.7 })
  await settle()
  port.say({ t: 'chief.control', op: 'pause' })
  const perhaps = await vi.waitFor(() => { const line = lines.find((one) => 'perhaps' in one); expect(line).toBeDefined(); return (line as { perhaps: { loud?: number } }).perhaps })
  over()
  say({ type: 'done', text: 'Keep the label, please.' })
  await vi.waitFor(() => expect(notes()).toHaveLength(1))
  const { heard } = lines.find((line) => 'heard' in line) as { heard: { loud?: number } }
  const voice = await vi.waitFor(() => Number(/ loud=(\d+)/.exec(logged.find((line) => line.startsWith('cable: voice turn')) ?? '')![1]))
  expect(voice).toBeGreaterThan(1_000)
  expect(heard.loud).toBe(Math.round(200 * Math.log10(voice / 32_768)) / 10)
  expect(perhaps.loud).toBe(heard.loud)
})

it('a frame of Chief\'s voice that lost a part on the way goes again as soon as the Pro says so', async () => {
  const { desk, greet, port } = await plugged()
  await greet()
  const at: number[] = []
  port.heard = (packet) => { at.push(performance.now()); if (at.length > 1) port.say({ t: 'chief.ack', id: 7, offset: packet.readUInt32LE(4) + packet.length - 12 }) }
  desk.say({ id: 7, text: 'The phone prices.' })
  await vi.waitFor(() => expect(at).toHaveLength(1))
  port.say({ t: 'resync', lost: [90, 90] })
  await vi.waitFor(() => expect(at.length).toBeGreaterThan(2))
  expect(at[1]! - at[0]!).toBeLessThan(100)
  expect(port.sound.slice(0, 2).map((packet) => packet.readUInt32LE(4))).toEqual([0, 0])
})

// A second "Hello?" fell into the microphone that was shut while the first was still looked for.
describe('a note to Chief whose words are still looked for', () => {
  /** A clear voice with no word yet: the stream takes its time for the last one, and the second transcriber for its own. */
  const looked = async () => {
    const answers: Array<(said: Transcription) => void> = []
    const one = await streamed({ transcribe: () => new Promise((resolve) => { answers.push(resolve) }) })
    await one.sound(Buffer.concat(heardClip()))
    const at = performance.now()
    one.over()
    // Not anew: an office has a voice in every recording, and its talk would never end.
    await vi.waitFor(() => expect(one.port.of('chief.end')).toEqual([{ t: 'chief.end' }]))
    const openedAfter = performance.now() - at
    expect(one.port.of('voice.')).toEqual([{ t: 'voice.transcript', agentId: '', text: '', routeId: '', uploadId: 'u1' }])
    expect(one.notes()).toEqual([])
    one.port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u2' })
    one.say({ type: 'done', text: '' })
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    return { ...one, openedAfter, answers, second: (text: string) => answers[0]!(says(text)) }
  }
  const noteOf = (lines: ChiefLine[]) => lines.flatMap((line) => 'heard' in line ? [line.heard] : []).at(-1)!

  it('opens the microphone meanwhile, and Chief answers them when they come, as long as nobody has said more', async () => {
    const { desk, lines, port, openedAfter, second } = await looked()
    expect(openedAfter).toBeGreaterThan(250)
    expect(openedAfter).toBeLessThan(500)
    second('Hello?')
    await vi.waitFor(() => expect(noteOf(lines)).toMatchObject({ text: 'Hello?' }))
    expect(desk.say({ id: 5, text: 'Here.', answers: noteOf(lines).id })).toBe(true)
    // As one of its own in the talk: the light does not think, it listens.
    await vi.waitFor(() => expect(port.of('chief.say')).toEqual([{ t: 'chief.say', id: 5, answer: false, ends: false }]))
    // Told once that the note is over, and once that nothing was said to it.
    expect([port.of('voice.transcript'), port.of('chief.end')].map((frames) => frames.length)).toEqual([1, 1])
  })

  it('goes whole in a note for an agent, however long they were silent in it', async () => {
    const line = await streamed({}, 'a1')
    await line.sound(Buffer.concat(heardClip()))
    line.say({ type: 'partial', text: 'Make it blue.', final: true, start: 0, end: 2 })
    line.say({ type: 'partial', text: 'And the door too.', final: true, start: 27, end: 28 })
    await vi.waitFor(() => expect(line.port.of('chief.heard')).toEqual([{ t: 'chief.heard' }]))
    line.over()
    line.say({ type: 'done', text: 'Make it blue. And the door too.' })
    await vi.waitFor(() => expect(line.lines.flatMap((one) => 'heard' in one ? [[one.heard.to, one.heard.text]] : [])).toEqual([['a1', 'Make it blue. And the door too.']]))
  })

  it('and nothing of a line waits for them, however long they are looked for: its next recording is under way', async () => {
    const pending = { transcribe: () => new Promise<Transcription>(() => {}) }, [line, light] = [await streamed(pending, 'a1'), await streamed(pending)]
    for (const one of [line, light]) {
      await one.sound(Buffer.concat(heardClip()))
      one.over()
    }
    await vi.waitFor(() => expect(light.port.of('chief.end')).toEqual([{ t: 'chief.end' }]), { timeout: 5_000 })
    await settle()
    expect(line.port.of('chief.end')).toEqual([])
  })

  it('is no word as a talk begins: what waits first is brought, and a word that is found after all is answered in its place', async () => {
    const answers: Array<(said: Transcription) => void> = []
    const one = await streamed({ transcribe: () => new Promise((resolve) => { answers.push(resolve) }) })
    one.desk.list([{ id: 'd1', topic: 'Phone prices', agent: 'api' }])
    await one.sound(Buffer.concat(heardClip()))
    const at = performance.now()
    one.over()
    await vi.waitFor(() => expect(one.lines).toContainEqual({ nothing: true }))
    expect(performance.now() - at).toBeLessThan(500)
    expect(one.desk.say({ id: 5, text: 'The phone prices.' })).toBe(true)
    await vi.waitFor(() => expect(one.port.of('chief.say')).toEqual([{ t: 'chief.say', id: 5, answer: true, ends: false }]))
    one.say({ type: 'done', text: '' })
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    answers[0]!(says('Hello?'))
    await vi.waitFor(() => expect(one.notes()).toEqual(['Hello?']))
    expect(one.lines).toContainEqual({ said: { id: 5, ok: false } })
    expect(one.desk.say({ id: 6, text: 'Here.', answers: noteOf(one.lines).id })).toBe(true)
    expect(one.port.of('chief.end')).toEqual([])
  })

  it('answers what they said after it, when they went on, with both told in their order', async () => {
    const { desk, lines, port, second, notes, streams } = await looked()
    await vi.waitFor(() => expect(streams).toHaveLength(2))
    port.say({ t: 'chief.control', op: 'pause' })
    second('Hello?')
    await vi.waitFor(() => expect(notes()).toEqual(['Hello?']))
    // It may be the office that the Pro hears: what answers them waits until that is known.
    expect(desk.say({ id: 5, text: 'Here.', answers: noteOf(lines).id })).toBe(true)
    port.pcm(spoken('one syllable', { rms: 2_400, room: 270 }))
    port.say({ t: 'voice.end', uploadId: 'u2', heard: true })
    streams[1]!.send(JSON.stringify({ type: 'done', text: 'Are you there?' }))
    await vi.waitFor(() => expect(notes()).toEqual(['Hello?', 'Are you there?']))
    expect(lines.filter((line) => 'said' in line)).toEqual([{ said: { id: 5, ok: false } }])
  })

  it('stays shut where nobody was heard: the stream\'s last word is all that is waited for', async () => {
    const one = await streamed()
    await one.sound(unspoken(1_500, 110))
    one.over()
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(one.port.of('chief.end')).toEqual([])
    one.say({ type: 'done', text: '' })
    await vi.waitFor(() => expect(one.port.of('chief.end')).toEqual([{ t: 'chief.end' }]))
  })

  it('stays shut where they shut it for good, by a tap: only that nothing was made out ends the talk then, and their word is answered', async () => {
    for (const text of ['Hello?', '']) {
      const one = await streamed({ transcribe: async () => { await new Promise((resolve) => setTimeout(resolve, 100)); return says(text) } })
      await one.sound(Buffer.concat(heardClip()))
      one.port.say({ t: 'chief.control', op: 'last' })
      one.over()
      await new Promise((resolve) => setTimeout(resolve, 450))
      expect(one.port.of('chief.end')).toEqual([])
      one.say({ type: 'done', text: '' })
      await vi.waitFor(() => expect(one.notes()).toEqual([text]))
      expect(one.port.of('chief.end')).toEqual(text ? [] : [{ t: 'chief.end' }])
      if (!text) continue
      expect(one.desk.say({ id: 5, text: 'Here.', answers: noteOf(one.lines).id })).toBe(true)
      await vi.waitFor(() => expect(one.port.of('chief.say')).toEqual([{ t: 'chief.say', id: 5, answer: true, ends: false }]))
    }
  })

  it('opens it after the next one too, and that this was nothing takes nothing from the word before it', async () => {
    const { desk, lines, port, notes, second, answers, streams } = await looked()
    await vi.waitFor(() => expect(streams).toHaveLength(2))
    port.pcm(Buffer.concat(heardClip()))
    await settle()
    port.say({ t: 'voice.end', uploadId: 'u2', heard: true })
    await vi.waitFor(() => expect(port.of('chief.end')).toHaveLength(2), { timeout: 600 })
    port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u3' })
    second('Hello?')
    await vi.waitFor(() => expect(notes()).toEqual(['Hello?']))
    const word = noteOf(lines).id
    streams[1]!.send(JSON.stringify({ type: 'done', text: '' }))
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    answers[1]!(says(''))
    await vi.waitFor(() => expect(notes()).toEqual(['Hello?', '']))
    expect(desk.say({ id: 5, text: 'Here.', answers: word })).toBe(true)
  })

  // Tapped off and on again: that the microphone before had heard nobody was told as said in the talk after it, while its first words were still
  // looked for.
  describe('in a talk that is over by then', () => {
    type Next = 'touched' | 'listening' | 'heard'
    /** They tap it off, and on again: how far the next talk is as the words of the one before come. */
    const tapped = async (next: Next, text: string) => {
      const one = await streamed({ transcribe: async () => says(text) }), { port } = one
      one.desk.list([{ id: 'd1', topic: 'Phone prices', agent: 'api' }])
      await one.sound(text ? Buffer.concat(heardClip()) : unspoken(1_500, 110))
      one.over()
      port.say({ t: 'chief.control', op: 'over', by: 'tap' })
      port.say({ t: 'chief.control', op: 'talk' })
      const opens = (): void => port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u2' })
      const ends = async (): Promise<void> => { port.pcm(unspoken(1_500, 110)); await settle(); port.say({ t: 'voice.end', uploadId: 'u2' }); await vi.waitFor(() => expect(one.streams).toHaveLength(2)) }
      if (next !== 'touched') opens()
      if (next === 'heard') await ends()
      await settle()
      const since = one.lines.length
      one.say({ type: 'done', text })
      await vi.waitFor(() => expect(port.of('voice.transcript')).toHaveLength(1))
      await settle()
      const lines = one.lines.slice(since)
      // The next goes on as any other: with nobody heard in it, what waits is brought.
      if (next === 'touched') opens()
      if (next !== 'heard') await ends()
      one.streams[1]!.send(JSON.stringify({ type: 'done', text: '' }))
      await vi.waitFor(() => expect(port.of('voice.transcript')).toHaveLength(2))
      await settle()
      return { lines, then: one.lines.slice(since + lines.length) }
    }
    it.each([['touched', [{ speaking: false }]], ['listening', []], ['heard', []]] as const)('nothing says nothing to the next, which goes on as any other: %s', async (next, told) => {
      const { lines, then } = await tapped(next, '')
      expect(lines).toEqual(told)
      expect(then).toContainEqual({ nothing: true })
    })
    // They tapped it off as the light thought, and the words came a second later: they began a talk that the Pro knew nothing of, for up to ninety
    // seconds, in which Chief began none and lists and images waited (devices/harness-pro/firmware/test/real_cable.sh).
    it.each([['before the tap', true], ['after it', false]])('nor does a word begin a talk by itself, though Chief has it, with the end of its recording %s', async (_when, isBefore) => {
      const one = await streamed({ transcribe: async () => says('Hello?') })
      await one.sound(Buffer.concat(heardClip()))
      if (isBefore) one.over()
      one.port.say({ t: 'chief.control', op: 'over', by: 'tap' })
      if (!isBefore) one.over()
      await settle()
      one.say({ type: 'done', text: 'Hello?' })
      await vi.waitFor(() => expect(one.notes()).toEqual(['Hello?']))
      await settle()
      expect([...one.desk['pros']].map((pro) => pro.talks)).toEqual([false])
    })
    it.each(['touched', 'listening', 'heard'] as const)('and a word is one there as well: %s', async (next) => {
      const { lines, then } = await tapped(next, 'Hello?')
      expect(lines).toContainEqual({ heard: expect.objectContaining({ text: 'Hello?' }) })
      expect([...lines, ...then]).not.toContainEqual({ nothing: true })
    })
  })

  it('is nothing in the end when nobody finds a word, and the microphone stays as it is', async () => {
    const { port, second, notes } = await looked()
    second('')
    await vi.waitFor(() => expect(notes()).toEqual(['']))
    expect([port.of('voice.transcript'), port.of('chief.end')].map((frames) => frames.length)).toEqual([1, 1])
  })
})

describe('a note to Chief that pauses', () => {
  it('is told as it stands, and answered as soon as it is over', async () => {
    const { desk, lines, logged, port, say } = await streamed()
    // A second of it, the last half silent.
    port.pcm(Buffer.concat(heardClip()).subarray(0, 32_000))
    port.say({ t: 'chief.control', op: 'pause' })
    say({ type: 'partial', text: 'Open it', final: true, start: 0, end: 0.7 })
    const perhaps = await vi.waitFor(() => { const line = lines.find((one) => 'perhaps' in one); expect(line).toBeDefined(); return (line as { perhaps: { id: string; text: string } }).perhaps })
    expect(perhaps.text).toBe('Open it')
    expect(desk.say({ id: 41, text: 'Open.', answers: perhaps.id })).toBe(false)
    port.say({ t: 'voice.end', uploadId: 'u1' })
    // Its words were sure: Chief hears them now, and the Pro his answer, before the transcriber has said its last.
    await vi.waitFor(() => expect(lines.filter((line) => 'heard' in line)).toEqual([{ heard: { id: perhaps.id, text: 'Open it', ms: 0, loud: expect.any(Number) } }]))
    expect(desk.say({ id: 42, text: 'Open.', answers: perhaps.id })).toBe(true)
    await vi.waitFor(() => expect(port.of('chief.say')).toHaveLength(1))
    say({ type: 'done', text: 'Open it.' })
    await vi.waitFor(() => expect(port.of('voice.')).toEqual([{ t: 'voice.transcript', agentId: '', text: '', routeId: '', uploadId: 'u1' }]))
    await settle()
    expect(lines.filter((line) => 'heard' in line)).toHaveLength(1)
    expect(logged.join('\n')).not.toContain('Open it')
  })
})

// The Pro's USB block faults and resets it when too much comes at once, most often on the lists it asks for after a lost frame: in
// the middle of a talk (10 of 15 resets in two days, 2026-12-29; #4851).
describe('the lists, and a Pro whose USB takes no burst', () => {
  const LISTS = /^(?:machines?\b|swarms|agents?\b|apps|notif\.replace|needs|clock)/
  const listed = (port: LoopbackPort) => port.sent.filter(({ t }) => LISTS.test(String(t))).map(({ t }) => t)
  /** A Pro that has been shown everything, on a computer with three agents and one other computer. */
  const shown = async (over: Partial<CableHost> = {}) => {
    const agents = ['api', 'web', 'docs'].map((name, i) => ({ id: `a${i + 1}`, name, engine: 'claude' }))
    const listAgents = vi.fn(async () => agents)
    const one = await plugged({ listAgents, agentTotal: () => agents.length, localClock: () => ({ offsetMin: 420, h24: true }),
      listMachines: async () => ({ machines: [{ id: 'mac-local', name: 'MacBook Pro', state: 'ready', local: true }], source: 'backend' as const }), ...over } as Partial<CableHost>)
    await one.greet({ ...PRO, clock: 'v1' })
    await vi.waitFor(() => expect(listed(one.port)).toContain('clock'))
    await settle()
    one.port.sent.length = 0
    return { ...one, agents }
  }

  it('go one after another with a breath between them when the Pro asks for them, and what is Chief\'s goes in between', async () => {
    const wrote: Array<[t: unknown, at: number]> = []
    const { port, desk } = await shown({ listBreath: { ms: 20, bytesPerMs: 32 } } as Partial<CableHost>)
    const write = port.write.bind(port)
    port.write = async (bytes) => { const from = port.sent.length; await write(bytes); for (const { t } of port.sent.slice(from)) wrote.push([t, performance.now()]) }
    port.say({ t: 'resync' })
    await vi.waitFor(() => expect(wrote.map(([t]) => t)).toContain('machines.end'))
    desk.list([{ id: 'd1', topic: 'Phone prices', agent: 'api' }])
    await vi.waitFor(() => expect(wrote.map(([t]) => t)).toContain('clock'), { timeout: 3_000 })
    const lists = wrote.filter(([t]) => LISTS.test(String(t)))
    expect(lists.map(([t]) => t)).toEqual(['machines.begin', 'machine', 'machines.end', 'swarms', 'agents.begin', 'agent', 'agent', 'agent', 'agents.end', 'notif.replace', 'clock'])
    for (const [i, [, at]] of lists.slice(1).entries()) expect(at - lists[i]![1]).toBeGreaterThanOrEqual(19)
    const order = wrote.map(([t]) => t)
    expect(order.indexOf('chief.list')).toBeLessThan(order.indexOf('agents.end'))
  })

  it('wait while a talk with Chief is on, and go once when it is over, as things are then', async () => {
    const { port, agents, session } = await shown()
    port.say({ t: 'chief.control', op: 'talk' })
    await settle()
    agents.push({ id: 'a4', name: 'shop', engine: 'codex' })
    await session.syncMachines(true)
    await session.syncAgents(true)
    await session.syncSwarms(true)
    await session.syncNeeds()
    await session.replaceNotifications()
    await settle()
    expect(listed(port)).toEqual([])
    port.say({ t: 'chief.control', op: 'over', by: 'silence' })
    await vi.waitFor(() => expect(listed(port)).toContain('notif.replace'))
    await settle()
    expect(listed(port)).toEqual(['machines.begin', 'machine', 'machines.end', 'swarms', 'agents.begin', 'agent', 'agent', 'agent', 'agent', 'agents.end', 'notif.replace'])
  })

  // A loaded computer took 3.4 s for a list of eight, and they had tapped the light after the second row (2026-12-29).
  it.each([['agents', 'agent'], ['machines', 'machine']] as const)('one that is on its way as a talk begins stops there, and goes whole after it: %s', async (kind, row) => {
    const many = Array.from({ length: 8 }, (_, i) => i + 1)
    const { port } = await shown({
      listBreath: { ms: 40, bytesPerMs: 32 }, listAgents: vi.fn(async () => many.map((i) => ({ id: `a${i}`, name: `agent ${i}`, engine: 'claude' }))), agentTotal: () => many.length,
      listMachines: async () => ({ machines: many.map((i) => ({ id: `m${i}`, name: `Studio ${i}`, state: 'ready', local: i === 1 })), source: 'backend' as const }),
    } as Partial<CableHost>)
    const rows = () => port.sent.filter(({ t }) => t === row).length
    port.say({ t: 'resync' })
    await vi.waitFor(() => expect(rows()).toBe(2), { interval: 5, timeout: 3_000 })
    port.say({ t: 'chief.control', op: 'talk' })
    await settle()
    const sent = port.sent.length
    await new Promise((resolve) => setTimeout(resolve, 400))
    // The one that was being written, at most.
    expect(port.sent.slice(sent).filter(({ t }) => LISTS.test(String(t))).length).toBeLessThanOrEqual(1)
    expect(listed(port)).not.toContain(`${kind}.end`)
    port.sent.length = 0
    port.say({ t: 'chief.control', op: 'over', by: 'silence' })
    await vi.waitFor(() => expect(listed(port)).toContain('clock'), { timeout: 5_000 })
    const after = listed(port)
    expect(after.slice(after.indexOf(`${kind}.begin`), after.indexOf(`${kind}.end`) + 1)).toEqual([`${kind}.begin`, ...many.map(() => row), `${kind}.end`])
  })

  it('wait for the end of what the devices say themselves, too, though the talk is over by then', async () => {
    const { desk, port, session } = await shown()
    port.heard = (packet) => { port.say({ t: 'chief.ack', id: packet.readUInt32LE(0), offset: packet.readUInt32LE(4) + packet.length - 12 }) }
    port.say({ t: 'chief.control', op: 'talk' })
    await settle()
    await session.syncMachines(true)
    desk.isOut('voice', true)
    await vi.waitFor(() => expect(port.of('chief.say')).toHaveLength(1))
    await session.syncAgents(true)
    await settle()
    expect(listed(port)).toEqual([])
    port.say({ t: 'chief.played', id: port.of('chief.say')[0]!.id as number, ok: true })
    await vi.waitFor(() => expect(listed(port)).toContain('agents.end'))
    expect(port.sent.map(({ t }) => t).slice(0, 3)).toEqual(['chief.say', 'chief.gone', 'machines.begin'])
  })

  it('nor does an agent\'s line go into a talk, read every few seconds while it works', async () => {
    const activityText = vi.fn(async () => 'Reading notes.md')
    const { port, session } = await shown({ activityText } as Partial<CableHost>)
    await session.focusAgent('a1')
    session['desiredFocus'] = 'a1'
    port.sent.length = 0
    activityText.mockClear()
    port.say({ t: 'chief.control', op: 'talk' })
    await settle()
    await session['refreshFocusedActivity']()
    await session.turnStep('a1', 'Read · notes.md')
    expect([activityText.mock.calls.length, port.sent.filter(({ t }) => String(t).startsWith('turn.'))]).toEqual([0, []])
    port.say({ t: 'chief.control', op: 'over', by: 'silence' })
    await settle()
    await session['refreshFocusedActivity']()
    expect(port.sent.filter(({ t }) => String(t).startsWith('turn.')).map(({ t }) => t)).toEqual(['turn.started', 'turn.activity'])
  })

  it('go after a talk as far as they were lost in it; where the Pro names nothing, a ping has it see what is missing', async () => {
    const { port, session } = await shown()
    await session.syncSwarms(true)
    const seq = port.seqs.at(-1)!
    port.sent.length = 0
    port.say({ t: 'chief.control', op: 'talk' })
    await settle()
    // A frame of the clip that came broken: it names none, and its sound is sent again by itself.
    port.say({ t: 'resync' })
    await settle()
    expect(port.sent.map(({ t }) => t)).toEqual(['ping'])
    port.say({ t: 'resync', lost: [seq, seq] })
    await settle()
    port.say({ t: 'chief.control', op: 'over', by: 'silence' })
    await vi.waitFor(() => expect(listed(port)).toEqual(['swarms']))
    await settle()
    expect(listed(port)).toEqual(['swarms'])
  })

  it('go by themselves after a talk in which nothing was asked for: only what changed', async () => {
    const { port, agents, session } = await shown()
    port.say({ t: 'chief.control', op: 'talk' })
    await settle()
    agents.push({ id: 'a4', name: 'shop', engine: 'codex' })
    await session.syncAgents()
    expect(listed(port)).toEqual([])
    port.say({ t: 'chief.control', op: 'over', by: 'silence' })
    await settle()
    await session.syncSwarms()
    await session.syncAgents()
    expect(listed(port)).toEqual(['agents.begin', 'agent', 'agent', 'agent', 'agent', 'agents.end'])
  })
})

describe('one word is a whole answer', () => {
  /** "Yes": a voice with a hiss at its end, quiet and quieter, two voices, two taps, three rooms. */
  const yeses = [1_000, 700].flatMap((rms) => [110, 270, 380].filter((room) => rms >= 2 * room)
    .flatMap((room) => PITCHES.flatMap((pitch) => (Object.keys(TAPS) as Tap[]).map((tap) => spoken('a hiss at its end', { rms, room, pitch, tap })))))

  it('every quiet "yes" to Chief is sent to be made out, where a note to an agent drops most', async () => {
    const count = async (agentId: string): Promise<number> => {
      const made = vi.fn(async () => says('Yes.'))
      const { port, greet, note } = await plugged({ transcribe: made })
      await greet()
      for (const [i, clip] of yeses.entries()) {
        note(clip, { agentId, uploadId: `y${i}` })
        await vi.waitFor(() => expect(port.of('voice.')).toHaveLength(i + 1))
      }
      return made.mock.calls.length
    }
    expect(yeses).toHaveLength(20)
    expect(await count('@chief')).toBe(20)
    expect(await count('a1')).toBeLessThan(10)
  })

  it('one the speech service made nothing of is asked for once more, however quiet', async () => {
    const quiet = unspoken(700, 110)
    const transcribe = vi.fn(async (_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, options?: TranscribeOptions) =>
      options?.fallback ? says('Yes.') : says('', true))
    const { greet, note, notes } = await plugged({ transcribe })
    await greet()
    note(quiet)
    await vi.waitFor(() => expect(notes()).toEqual(['Yes.']))
    expect(transcribe.mock.calls.map(([, , , , options]) => options?.fallback)).toEqual([undefined, true])
  })
})

describe('a clip through the session', () => {
  it('is said over the cable, byte for byte, between the session\'s other frames', async () => {
    const { port, greet, desk, lines, sound } = await plugged()
    await greet()
    port.heard = (packet) => {
      const [id, offset, total] = [packet.readUInt32LE(0), packet.readUInt32LE(4), packet.readUInt32LE(8)]
      const held = offset + packet.length - 12
      port.say({ t: 'chief.ack', id, offset: held })
      if (held === total) port.say({ t: 'chief.played', id, ok: true })
    }
    expect(desk.say({ id: 41, text: 'The beta is ready.' })).toBe(true)
    await vi.waitFor(() => expect(lines).toEqual([{ speaks: { id: 41, voice: expect.any(Number), began: expect.any(Number) } }, { said: { id: 41, ok: true } }]))
    expect(port.of('chief.say')).toEqual([{ t: 'chief.say', id: 41, answer: false, ends: false }])
    expect(port.sound.map((packet) => [packet.readUInt32LE(0), packet.readUInt32LE(4), packet.readUInt32LE(8), packet.length])).toEqual([
      [41, 0, 0, 4_108], [41, 4_096, 0, 4_108], [41, 8_192, 9_000, 820],
    ])
    expect(Buffer.concat(port.sound.map((packet) => packet.subarray(12))).equals(loud(sound))).toBe(true)
  })

  it('an update going over the cable has it to itself', async () => {
    const { port, greet, desk, lines } = await plugged({ firmwareFor: async () => ({ version: '9.9.9', image: Buffer.alloc(20_000), sha256: 'ab' }) } as Partial<CableHost>)
    await greet({ ...PRO, ota: 'v1' })
    await vi.waitFor(() => expect(port.of('fw.offer')).toHaveLength(1))
    // Taken, and then never heard, it counted as said.
    expect(desk.say({ id: 42, text: 'The beta is ready.' })).toBe(false)
    await settle()
    // Chief knows that one is plugged in, and fetches its own program meanwhile: that is not over the cable.
    expect([lines, port.sound, port.of('chief.say')]).toEqual([[{ localPro: true }], [], []])
  })
})

// They plug it in in the morning and it is offered a new image: Chief began into that, no byte of it sounded, and what had waited all night
// counted as said.
describe('an image for a Pro with Chief', () => {
  const IMAGE = { version: '9.9.9', image: Buffer.alloc(2_048, 9), sha256: 'x'.repeat(64) }
  const NEW = { ...PRO, fw: '9.9.9', ota: 'v1' }, OLD = { ...PRO, ota: 'v1' }
  let clips = 0
  const opening = (): Parameters<ChiefDesk['say']>[0] => ({ id: ++clips, text: 'Two things need you.' })
  const isThere = (states: Array<{ pro: boolean }>) => states.at(-1)?.pro === true
  /** A Pro that is offered what [found] says, asked for as it greets. */
  const offered = async (found: () => Promise<typeof IMAGE | null>, over: Partial<CableHost> = {}) => {
    const firmwareFor = vi.fn(found), all = await plugged({ firmwareFor, ...over })
    return { ...all, firmwareFor, offers: () => all.port.of('fw.offer').length }
  }

  it('Chief is told of the Pro once it is known that none comes, however long its lists take', async () => {
    let known = (_none: null): void => {}, read = (): void => {}
    const { desk, greet, states } = await offered(() => new Promise((resolve) => { known = resolve }), { onDialAttached: () => new Promise<void>((resolve) => { read = resolve }) } as Partial<CableHost>)
    await greet(OLD)
    expect([isThere(states), desk.say(opening())]).toEqual([false, false])
    known(null)
    await settle()
    expect([isThere(states), desk.say(opening())]).toEqual([true, true])
    read()
  })

  it('and after five seconds where nobody says whether one does', async () => {
    const { port, states } = await offered(() => new Promise(() => {}))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => { vi.useRealTimers() })
    port.say(OLD)
    await vi.advanceTimersByTimeAsync(4_900)
    expect(isThere(states)).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    expect(isThere(states)).toBe(true)
  })

  it('it begins nothing while one goes over, nor before the Pro is back', async () => {
    const { desk, greet, offers, port, states } = await offered(async () => IMAGE)
    await greet(OLD)
    expect(offers()).toBe(1)
    port.say({ t: 'fw.accept' })
    port.say({ t: 'fw.progress', written: 1_024 })
    // It greets on, as every Pro does.
    await greet(OLD)
    expect([isThere(states), desk.say(opening())]).toEqual([false, false])
    port.say({ t: 'fw.done' })
    await settle()
    // One more from before it starts again.
    await greet(OLD)
    expect([isThere(states), desk.say(opening())]).toEqual([false, false])
    await greet(NEW)
    expect([isThere(states), desk.say(opening())]).toEqual([true, true])
    expect(offers()).toBe(1)
  })

  it.each([['is refused', { t: 'fw.error', message: 'sha256 mismatch' }]] as const)('where it %s Chief speaks on the old one, and has a minute before the next', async (_how, end) => {
    const now = vi.spyOn(performance, 'now')
    onTestFinished(() => { now.mockRestore() })
    const { desk, greet, offers, port, states } = await offered(async () => IMAGE)
    await greet(OLD)
    port.say(end)
    await settle()
    expect(isThere(states)).toBe(true)
    await greet(OLD)
    expect([offers(), isThere(states)]).toEqual([1, true])
    const at = performance.now()
    now.mockImplementation(() => at + 61_000)
    await greet(OLD)
    expect([offers(), isThere(states), desk.say(opening())]).toEqual([2, false, false])
  })

  it('none is offered into a talk, theirs or Chief\'s, nor over a note to an agent: it waits for the greeting after that', async () => {
    let known = (_image: typeof IMAGE): void => {}
    const { desk, greet, lines, logged, offers, port, states } = await offered(() => new Promise((resolve) => { known = resolve }))
    await greet(OLD)
    // They were first.
    port.say({ t: 'chief.control', op: 'talk' })
    await settle()
    expect([lines.at(-1), isThere(states)]).toEqual([{ touch: 'talk' }, true])
    known(IMAGE)
    await settle()
    expect(offers()).toBe(0)
    expect(logged).toContain('cable: firmware 9.9.9 waits for the talk to end')
    port.say({ t: 'chief.control', op: 'over', by: 'tap' })
    await settle()
    // Chief's own, from the moment it is taken.
    expect(desk.say(opening())).toBe(true)
    await greet(OLD)
    known(IMAGE)
    await settle()
    expect(offers()).toBe(0)
    port.say({ t: 'chief.ack', id: clips, offset: -1 })
    await settle()
    port.say({ t: 'voice.begin', agentId: 'a1', lang: 'en', sr: 16_000, uploadId: 'n1' })
    await greet(OLD)
    known(IMAGE)
    await settle()
    expect(offers()).toBe(0)
    port.say({ t: 'voice.abort', uploadId: 'n1' })
    await greet(OLD)
    known(IMAGE)
    await settle()
    expect([offers(), isThere(states)]).toEqual([1, false])
  })

  it('a talk that the cable broke off goes on at once, whether one comes or not', async () => {
    let known = (_image: typeof IMAGE): void => {}
    const { desk, greet, offers, port, sound } = await offered(() => new Promise((resolve) => { known = resolve }))
    desk.cutOff = { mac: PRO.mac, at: performance.now() }
    await greet(OLD)
    await vi.waitFor(() => expect(port.of('chief.say')).toHaveLength(1))
    known(IMAGE)
    await settle()
    expect([offers(), sound.length > 0]).toEqual([0, true])
  })
})


// The day of voice was used up in the middle of a talk: the Pro was silent, its microphone opened again, and the talk was over (2026-12-31).
describe('what they say while nobody can make it out', () => {
  const RESET = new Date(Math.ceil((Date.now() + 1) / 86_400_000) * 86_400_000), LIMIT = { type: 'error', code: 'DAILY_VOICE_LIMIT_REACHED', resetAt: RESET.toISOString() }
  const OUT = listenedOutSaid('en', RESET.getTime())
  /** The Pro plays each clip to its end, [ms] of it. */
  const plays = (port: LoopbackPort, ms = 0) => {
    port.heard = (packet) => {
      const id = packet.readUInt32LE(0), total = packet.readUInt32LE(8), held = packet.readUInt32LE(4) + packet.length - 12
      port.say({ t: 'chief.ack', id, offset: held })
      if (held === total) setTimeout(() => port.say({ t: 'chief.played', id, ok: true }), ms)
    }
  }
  const talk = (port: LoopbackPort) => { port.say({ t: 'chief.control', op: 'talk' }) }

  it('the day is used up in the middle of their words: they hear it and from when it is new, once, and the microphone stays shut', async () => {
    const all = await streamed({}, undefined, LIMIT)
    plays(all.port)
    talk(all.port)
    await all.sound(sentence())
    all.say(LIMIT)
    await settle()
    // They are let go on to the end of it.
    expect(all.spoke).toEqual([])
    all.over()
    await vi.waitFor(() => expect(all.spoke).toEqual([OUT]))
    await settle()
    expect(all.port.of('chief.say')).toEqual([expect.objectContaining({ ends: true })])
    expect(all.port.of('chief.end')).toEqual([])
    expect(all.lines).toContainEqual({ over: 'lost' })
    expect(all.logged).toContain('cable: chief: not heard \u00b7 limit')
    // Touched again it is said again, at once.
    const touches = () => all.lines.filter((line) => 'touch' in line).length, before = touches()
    talk(all.port)
    await vi.waitFor(() => expect(all.spoke).toEqual([OUT, OUT]))
    expect(touches()).toBe(before)
  })

  it('a touch opens the microphone with it: they hear it once for each touch, begun once, however soon the stream is refused', async () => {
    const all = await streamed({}, undefined, LIMIT)
    plays(all.port, 400)
    all.port.say({ t: 'voice.abort', uploadId: 'u1' })
    all.desk.deafens(RESET.getTime())
    for (const n of [1, 2]) {
      talk(all.port)
      all.port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: `t${n}` })
      await settle()
      all.port.say({ t: 'voice.abort', uploadId: `t${n}` })
      await vi.waitFor(() => expect(all.logged.filter((line) => /chief: clip .* played$/.test(line))).toHaveLength(n))
      await new Promise((done) => setTimeout(done, 100))
      expect(all.spoke).toEqual(Array.from({ length: n }, () => OUT))
    }
  })

  it('words that were made out since are answered, and nothing is said of those before them that were not', async () => {
    const { desk, lines, port, greet, spoke } = await plugged()
    plays(port)
    await greet()
    talk(port)
    const pro = desk['pros'].values().next().value!
    port.say({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId: 'u1' })
    await settle()
    pro.notHeard('away')
    port.pcm(sentence())
    port.say({ t: 'voice.end', uploadId: 'u1' })
    const heard = await vi.waitFor(() => lines.flatMap((line) => 'heard' in line ? [line.heard] : []).at(-1) ?? Promise.reject(new Error('nothing heard')))
    expect(heard.text).toBe(WORDS)
    expect(desk.say({ id: 1, text: 'Shop is fine.', answers: heard.id })).toBe(true)
    await vi.waitFor(() => expect(lines).toContainEqual({ said: { id: 1, ok: true } }))
    await settle()
    expect(spoke).toEqual(['Shop is fine.'])
  })

  it('the day is used up as the microphone opens: they hear it before they have said a word', async () => {
    const all = await streamed({}, undefined, LIMIT)
    plays(all.port)
    all.port.pcm(unspoken(400, 100))
    all.say(LIMIT)
    await vi.waitFor(() => expect(all.spoke).toEqual([OUT]))
    all.port.say({ t: 'voice.abort', uploadId: 'u1' })
    await settle()
    expect(all.spoke).toEqual([OUT])
  })

  it('it shows while Chief speaks: that is heard to its end, and then why the microphone does not open', async () => {
    const all = await streamed({}, undefined, LIMIT)
    plays(all.port, 300)
    all.port.say({ t: 'voice.abort', uploadId: 'u1' })
    await settle()
    expect(all.desk.say({ id: 1, text: 'Shop is done.' })).toBe(true)
    await vi.waitFor(() => expect(all.desk.isDeaf).toBe(true))
    expect(all.spoke).toEqual(['Shop is done.'])
    await vi.waitFor(() => expect(all.spoke).toEqual(['Shop is done.', OUT]))
    expect(all.lines).toContainEqual({ said: { id: 1, ok: true } })
  })

  it('what Chief has for them it says all the same, with no microphone behind it, and that nobody hears them is said once behind the first', async () => {
    const all = await streamed()
    plays(all.port)
    all.port.say({ t: 'voice.abort', uploadId: 'u1' })
    all.desk.deafens(RESET.getTime())
    for (const [id, text] of [[1, 'Shop asks: navy for the cover?'], [2, 'Docs is done.']] as const) {
      await vi.waitFor(() => expect(all.desk.say({ id, text })).toBe(true))
      await vi.waitFor(() => expect(all.lines).toContainEqual({ said: { id, ok: true } }))
      await settle()
    }
    await vi.waitFor(() => expect(all.spoke).toEqual(['Shop asks: navy for the cover?', OUT, 'Docs is done.']))
    expect(all.port.of('chief.say').every(({ ends }) => ends === true)).toBe(true)
  })

  it('known as the stream opens, before anybody has spoken, it is said at the first touch; and once a stream listens again they are heard', async () => {
    let isUsedUp = true
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0, handleProtocols: (protocols) => [...protocols][0] ?? false })
    onTestFinished(() => { server.close() })
    server.on('connection', (socket) => socket.send(JSON.stringify(isUsedUp ? LIMIT : { type: 'ready' })))
    await new Promise((resolve) => server.once('listening', resolve))
    const all = await plugged({ voiceStreamDial: () => ({ url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, token: async () => 'token' }) })
    plays(all.port, 300)
    await all.greet()
    await vi.waitFor(() => expect(all.desk.isDeaf).toBe(true))
    expect(all.spoke).toEqual([])
    isUsedUp = false
    talk(all.port)
    await vi.waitFor(() => expect(all.spoke).toEqual([OUT]))
    await vi.waitFor(() => expect(all.desk.isDeaf).toBe(false))
    expect(all.lines.filter((line) => 'touch' in line)).toEqual([])
    talk(all.port)
    await vi.waitFor(() => expect(all.lines).toContainEqual({ touch: 'talk' }))
    expect(all.spoke).toEqual([OUT])
  })

  it.each<[string, () => Error, string]>([
    ['the day is used up, told by the upload', () => new VoiceLimit(RESET.toISOString()), OUT], ['used up, and nobody says until when', () => new VoiceLimit(), listenedOutSaid('en')],
    ['the service is away', () => new DeviceLine('voice_unavailable'), AWAY.deaf.en], ['it is too slow', () => new DeviceLine('upload_timed_out'), AWAY.deaf.en], ['anything else fails', () => new Error(WORDS), AWAY.deaf.en],
  ])('they hear why, in one sentence, in a talk and behind a note to an agent: %s', async (_name, error, text) => {
    for (const to of [undefined, 'a1']) {
      const all = await plugged({ transcribe: async () => { throw error() } })
      plays(all.port)
      await all.greet({ ...PRO, lines: 'v4' })
      if (!to) talk(all.port)
      all.note(sentence(), { ...(to && { to }) })
      await vi.waitFor(() => expect(all.spoke).toEqual([text]))
      await settle()
      expect([all.port.of('chief.end'), all.port.of('chief.say').map(({ ends }) => ends)]).toEqual([[], [true]])
    }
  })

  it('a noise that failed on its way was nobody, and nothing is said to it', async () => {
    const all = await plugged({ transcribe: async () => { throw new DeviceLine('voice_unavailable') } })
    plays(all.port)
    await all.greet()
    talk(all.port)
    all.note(unspoken(2_000, 270))
    await vi.waitFor(() => expect(all.port.of('chief.end')).toHaveLength(1))
    expect(all.spoke).toEqual([])
  })
})
