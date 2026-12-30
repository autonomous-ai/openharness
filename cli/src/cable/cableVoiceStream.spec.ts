// A dial's voice streamed to the backend as it is spoken, through the session (#5666, #5916, design §5.1, §5.6): which
// turns stream (Talk's, and a card's Reply, #5804), what the dial is sent (its final text alone, #5804), and what
// reaches the agent. The stream itself is voiceStream.spec.ts's.
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { WebSocketServer, type RawData, type WebSocket as ServerSocket } from 'ws'

vi.mock('../lib/voiceRouter.js', () => ({ routeVoiceTask: vi.fn() }))
// The real host's dial reads where the backend is from here: its tests point it at their own.
vi.mock('../config/env.js', async (original) => ({ env: { ...(await original<typeof import('../config/env.js')>()).env } }))

import { heardClip } from './__fixtures__/heardClip.js'
import { spoken } from './__fixtures__/voiceClips.js'
import { CableDecoder, CableType, encodeCableFrame } from './cableFrame.js'
import { DaemonCableHost, type CableHostWiring } from './cableHost.js'
import { env } from '../config/env.js'
import { CableSession, type CableAgent, type CableHost, type CablePort } from './cableSession.js'
import { DeviceLine } from './deviceLine.js'
import { DialLog } from './dialLog.js'
import { Notices } from './notices.js'
import { ReplySends } from './replySends.js'
import type { Transcription } from './voiceSegments.js'

/** A port whose two ends are both in this process: the dial speaks with `say`; `sent` is what it was told, each frame's
 *  `seq` taken off the message. */
class LoopbackPort implements CablePort {
  readonly path = '/dev/loopback'
  isOpen = true
  readonly sent: Array<Record<string, unknown>> = []
  private decoder = new CableDecoder()
  constructor(private readonly onData: (chunk: Buffer) => void, private readonly onClosed: (why: string) => void) {}
  async write(bytes: Uint8Array): Promise<void> {
    this.decoder.feed(Buffer.from(bytes), (frame) => {
      if (frame.type !== CableType.Json) return
      const { seq, ...message } = JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Record<string, unknown>
      this.sent.push(message)
    })
  }
  async close(why = 'closed'): Promise<void> {
    if (!this.isOpen) return
    this.isOpen = false
    this.onClosed(why)
  }
  say(msg: Record<string, unknown>): void {
    this.onData(Buffer.from(encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify(msg), 'utf8'))))
  }
  pcm(bytes: Buffer): void { this.onData(Buffer.from(encodeCableFrame(CableType.Pcm, bytes))) }
  voice(): Array<Record<string, unknown>> { return this.sent.filter((m) => String(m.t).startsWith('voice.')) }
  partials(): Array<Record<string, unknown>> { return this.sent.filter((m) => m.t === 'voice.partial') }
}

/** The backend's end of one stream, as the test drives it. */
class Peer {
  readonly audio: Buffer[] = []
  readonly texts: Array<Record<string, unknown>> = []
  constructor(readonly ws: ServerSocket) {
    ws.on('message', (data: RawData, binary: boolean) => {
      if (binary) this.audio.push(Buffer.from(data as Buffer))
      else this.texts.push(JSON.parse(data.toString()) as Record<string, unknown>)
    })
  }
  say(frame: Record<string, unknown>): void { this.ws.send(JSON.stringify(frame)) }
  bytes(): number { return this.audio.reduce((n, chunk) => n + chunk.length, 0) }
}

/** `/api/voice-stream-ws` on a local port; `refused` answers every upgrade with that status. */
async function fakeBackend(refused?: number) {
  const server = createServer()
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => [...protocols][0] ?? false })
  const peers: Peer[] = []
  const upgrades: string[] = []
  server.on('upgrade', (req, socket, head) => {
    upgrades.push(req.url ?? '')
    if (refused) socket.end(`HTTP/1.1 ${refused} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    else wss.handleUpgrade(req, socket, head, (ws) => peers.push(new Peer(ws)))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => {
    for (const peer of peers) peer.ws.terminate()
    wss.close()
    return new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/voice-stream-ws`
  return { url, peers, upgrades }
}

const agents: CableAgent[] = [{ id: 'a1', name: 'Fix login screen', engine: 'claude' },
  { id: 'a2', name: 'Device firmware voice', engine: 'codex' }]
const transcription = (transcript: string, fallback = false): Transcription => ({ transcript, fallback })

const ROUND_HELLO = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.7', proto: 3 }
const PRO_HELLO = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.30', proto: 3, board: 'pro', hw: 'harness-pro',
  swarms: 'members-v1' }
const MAX_HELLO = { ...PRO_HELLO, board: 'max', hw: 'harness-max' }

async function talk(over: Partial<CableHost> = {}, refused?: number) {
  const backend = await fakeBackend(refused)
  const lines: string[] = []
  const voiceStreamDial = vi.fn((lang: string, sampleRate: number) =>
    ({ url: `${backend.url}?lang=${lang}&sr=${sampleRate}`, token: async () => 'test-access-token' }))
  const transcribe = vi.fn(async (_pcm: Buffer) => transcription('fix the login screen'))
  const host = {
    localMachine: () => ({ id: 'mac-local', name: 'MacBook Pro' }),
    listMachines: async () => ({ machines: [], source: 'backend' as const }),
    selectedMachine: () => 'mac-local', selectMachine: async () => ({ ok: true as const }),
    listSwarms: () => ({ selected: '', swarms: [], tiles: [] }), selectSwarm: vi.fn(), listUnread: () => [],
    appName: () => 'harness', voiceLang: () => 'en', listAgents: async () => agents, agentTotal: () => agents.length,
    activeSwarm: () => '', describe: () => undefined, sendTurn: vi.fn(), stopTurn: vi.fn(), scrolled: vi.fn(),
    answer: vi.fn(), focus: vi.fn(), openAgent: vi.fn(), updateAgent: vi.fn(), listModels: async () => [],
    recentSummaries: async () => [], log: (line: string) => lines.push(line),
    forkAgent: async () => ({ ok: false as const, error: 'no' }),
    transcribe, voiceStreamDial,
    route: async () => ({ agentId: 'a1', confidence: 0.9, reason: 'matched' }),
    voiceEnded: vi.fn(),
    ...over,
  } as CableHost
  let port!: LoopbackPort
  let closed!: (why: string) => void
  const session = new CableSession(host, new DialLog(mkdtempSync(join(tmpdir(), 'cable-stream-'))), async (onData, onClosed) => {
    port = new LoopbackPort(onData, onClosed)
    closed = onClosed
    return port
  })
  session.start()
  onTestFinished(() => session.stop())
  await vi.waitFor(() => expect(port).toBeDefined())
  const greet = async (hello: Record<string, unknown>) => {
    port.say(hello)
    await vi.waitFor(() => expect(lines).toContainEqual(expect.stringMatching(/^cable: dial /)))
  }
  const begin = (fields: Record<string, unknown> = {}) => port.say({ t: 'voice.begin', uploadId: 'u1', lang: 'en', sr: 16000, ...fields })
  const speak = () => { for (const frame of heardClip()) port.pcm(frame) }
  const end = () => port.say({ t: 'voice.end', uploadId: 'u1' })
  const answered = () => vi.waitFor(() => expect(port.voice()).toHaveLength(1))
  return { port, host, lines, backend, voiceStreamDial, transcribe, greet, begin, speak, end, answered,
    unplug: () => closed('unplugged') }
}

// Design §5.1, #5916: every cable dial's Talk turn streams, with no board or hello condition: the Pro, the Max and the
// round dial alike. Only a host with no stream to offer keeps today's flow, byte for byte.
describe('which recordings stream', () => {
  it.each([
    ['a round dial', ROUND_HELLO],
    ['a Pro', PRO_HELLO],
    ['a Max', MAX_HELLO],
    ['a Pro on firmware that still says voiceStream v1', { ...PRO_HELLO, voiceStream: 'v1' }],
    ['a Max that says voiceStream v2', { ...MAX_HELLO, voiceStream: 'v2' }],
  ])('%s: its Talk turn streams', async (_, hello) => {
    const { greet, begin, backend, voiceStreamDial, transcribe } = await talk()
    await greet(hello)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    expect(voiceStreamDial).toHaveBeenCalledWith('en', 16000)
    expect(transcribe).not.toHaveBeenCalled()
  })

  it.each([
    ['a round dial', ROUND_HELLO],
    ['a Pro', PRO_HELLO],
    ['a Max', MAX_HELLO],
  ])('a host with no stream to offer (signed out, or the devices\' tests): %s\'s Talk turn goes in segments, as today', async (_, hello) => {
    const { port, lines, backend, transcribe, greet, begin, speak, end, answered, host } = await talk({ voiceStreamDial: () => undefined })
    await greet(hello)
    begin({ agentId: 'a1' }); speak(); end()
    await answered()
    expect(backend.upgrades).toEqual([])
    expect(transcribe).toHaveBeenCalledTimes(1)
    expect(transcribe.mock.calls[0]![0]).toEqual(Buffer.concat(heardClip()))
    // Today's lines, as they were: no stream line.
    const voiceLines = lines.filter((line) => line.startsWith('cable: voice '))
    expect(voiceLines).toEqual([
      'cable: voice 0.4s (13 KB) → stt',
      expect.stringMatching(/^cable: voice segments=1 early=0 retries=0 tail=\d+ms$/),
      VOICE_TURN_LINE,
    ])
    expect(port.voice()).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId: 'a1', text: 'fix the login screen' })])
    expect(host.sendTurn).toHaveBeenCalledTimes(1)
  })
})

/** The turn line today's path logs for the test's clip (heardClip) to a1. */
const VOICE_TURN_LINE = 'cable: voice turn agent=a1 cmd=none lang=en sr=16000 peak=1799 rms=1799 clip=0 heard=1 speech=1 voice=1884 floor=1884 gain=0 sent=1 transcript=20'

/** A quiet voice: the gate hears no speech in it, and today's path would raise it. 2 s, each half a pause, half a soft
 *  200 Hz hum. */
const softly = (): Buffer[] => {
  const pcm = Buffer.alloc(64_000)
  for (let i = 0; i < 32_000; i++) if (i % 16_000 >= 8_000) pcm.writeInt16LE(Math.round(Math.sin(i * Math.PI / 40) * 400), i * 2)
  return Array.from({ length: 8 }, (_, at) => pcm.subarray(at * 8_000, (at + 1) * 8_000))
}

describe('every dial', () => {
  it('a hello that says voiceStream v1, as older Pro firmware does: the greeting line does not name it', async () => {
    const { lines, greet } = await talk()
    await greet({ ...PRO_HELLO, voiceStream: 'v1' })
    expect(lines).toContainEqual(expect.stringMatching(/ caps swarms$/))
  })

  it.each([
    ['a round dial', 'to the agent it names', { agentId: 'a2' }, 'a2', ROUND_HELLO],
    ['a round dial', 'routed, with no agent named', {}, 'a1', ROUND_HELLO],
    ['a Pro', 'to the agent on its screen', { agentId: 'a2' }, 'a2', PRO_HELLO],
    ['a Pro', 'routed, with no agent named', {}, 'a1', PRO_HELLO],
    ['a Max', 'to the agent on its screen', { agentId: 'a2' }, 'a2', MAX_HELLO],
    ['a Max', 'routed, with no agent named', {}, 'a1', MAX_HELLO],
  ])('%s: a Talk turn %s streams: it is sent no words as they come, and the final once at the stop', async (_, _to, fields, agentId, hello) => {
    const { port, host, lines, backend, voiceStreamDial, transcribe, greet, begin, speak, end, answered } = await talk()
    await greet(hello)
    begin({ ...fields, lang: 'vi' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    expect(voiceStreamDial).toHaveBeenCalledWith('vi', 16000)
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    speak()
    peer.say({ type: 'partial', text: 'sửa màn', final: false, start: 0, end: 0.3 })
    peer.say({ type: 'partial', text: 'sửa màn hình đăng nhập', final: true, start: 0, end: 0.4 })
    end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    expect(peer.bytes()).toBe(12_800)
    peer.say({ type: 'done', text: 'sửa màn hình đăng nhập', ms: 150 })
    await answered()
    // The device keeps its own Listening and Sending screens (#5804): the one voice frame it is sent is the final.
    expect(port.voice()).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId, text: 'sửa màn hình đăng nhập' })])
    expect(port.partials()).toEqual([])
    expect(host.sendTurn).toHaveBeenCalledTimes(1)
    expect(transcribe).not.toHaveBeenCalled()
    // Both partials were read: the stream still measures them.
    await vi.waitFor(() => expect(lines).toContainEqual(expect.stringMatching(/^cable: voice stream open=\d+ trip=(?:-|\d+) first=\d+ lag=-?\d+ partials=2 final=\d+ end=done kind=none$/)))
    expect(lines.filter((line) => line.startsWith('cable: voice stream '))).toHaveLength(1)
    expect(lines.join('\n')).not.toMatch(/sửa|màn/)
  })

  it.each([
    ['a round dial', ROUND_HELLO],
    ['a Pro', PRO_HELLO],
    ['a Max', MAX_HELLO],
  ])('%s: every purpose but Talk and a card\'s Reply keeps the segments, and a Reply that says another purpose too records nothing', async (_, hello) => {
    const replyPin = vi.fn(() => ({ ok: true as const, pin: { agentId: 'a1' } as never, name: 'Fix login screen' }))
    const { port, voiceStreamDial, greet, begin, speak } = await talk({ replyPin })
    await greet(hello)
    const purposes: Array<Record<string, unknown>> = [
      { formId: 'f1', formRevision: 1 },
      { searchId: 's1', searchRevision: 1, agentId: 'a1' },
      { draftId: 'd1', draftRevision: 1 },
      { questionToken: 'q1', questionIndex: 0, agentId: 'a1' },
      { carryId: 'c1', agentId: 'a1' },
      { selectionId: 'sel1', agentId: 'a1' },
      { cmd: 'plan', agentId: 'a1' },
      { replyId: '0123abcd', agentId: 'a1', cmd: 'plan' },
      { replyId: '0123abcd', agentId: 'a1', selectionId: 'sel1' },
    ]
    for (const fields of purposes) {
      begin(fields); speak()
      port.say({ t: 'voice.abort', uploadId: 'u1' })
    }
    // A plain Talk turn after them is the one that streams.
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(voiceStreamDial).toHaveBeenCalled())
    expect(voiceStreamDial).toHaveBeenCalledTimes(1)
    expect(replyPin).not.toHaveBeenCalled()
  })

  it('the stream fails mid-turn: the Pro is sent no words, and the agent gets confirmed words then the batch path\'s once', async () => {
    const { port, host, lines, backend, transcribe, greet, begin, speak, end, answered } = await talk({
      transcribe: vi.fn(async () => transcription('the rest')) })
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    speak(); speak()
    peer.say({ type: 'partial', text: 'first words', final: true, start: 0, end: 0.2 })
    peer.say({ type: 'error', code: 'UPSTREAM_FAILED' })
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'close' }]))
    end()
    await answered()
    // 0.2 s in: the 800 ms clip's last 600 ms.
    expect(vi.mocked(host.transcribe).mock.calls.map(([pcm]) => pcm.length)).toEqual([19_200])
    expect(transcribe).not.toHaveBeenCalled()
    expect(port.voice()).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId: 'a1', text: 'first words the rest' })])
    expect(port.partials()).toEqual([])
    expect(host.sendTurn).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(lines).toContainEqual(expect.stringMatching(/ partials=1 .* end=batch kind=UPSTREAM_FAILED$/)))
  })

  it('the day\'s voice spent: "Daily voice limit reached" at the end, nothing sent to the batch path or the agent', async () => {
    const { port, host, lines, backend, transcribe, greet, begin, speak, end, answered } = await talk()
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    backend.peers[0]!.say({ type: 'error', code: 'DAILY_VOICE_LIMIT_REACHED', resetAt: '2026-12-19T00:00:00Z' })
    speak(); end()
    await answered()
    expect(port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: 'Daily voice limit reached' }])
    expect(transcribe).not.toHaveBeenCalled()
    expect(host.sendTurn).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(lines).toContainEqual(expect.stringMatching(/ end=error kind=DAILY_VOICE_LIMIT_REACHED$/)))
  })

  // The day can run out between the stream and the upload that takes over from it (#6102).
  it('the stream fails, then its upload is refused for the day: "Daily voice limit reached" once, nothing to the agent', async () => {
    const transcribe = vi.fn(async (_pcm: Buffer): Promise<Transcription> => { throw new DeviceLine('voice_limit') })
    const { port, host, lines, backend, greet, begin, speak, end, answered } = await talk({ transcribe })
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    speak()
    peer.say({ type: 'error', code: 'UPSTREAM_FAILED' })
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'close' }]))
    end()
    await answered()
    await vi.waitFor(() => expect(lines).toContainEqual(expect.stringMatching(/ end=batch kind=UPSTREAM_FAILED$/)))
    expect(port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: 'Daily voice limit reached' }])
    expect(transcribe).toHaveBeenCalledTimes(1)
    expect(host.sendTurn).not.toHaveBeenCalled()
  })

  // Only the daily code says the day is used up: any other 429 may pass, so it stays "busy".
  it('a 429 without the daily code refuses the stream, then the batch upload: "Voice service busy" once, and nothing tried again', async () => {
    const transcribe = vi.fn(async (_pcm: Buffer): Promise<Transcription> => { throw new DeviceLine('quota') })
    const { port, host, lines, backend, greet, begin, speak, end, answered } = await talk({ transcribe }, 429)
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.upgrades).toHaveLength(1))
    speak(); end()
    await answered()
    await vi.waitFor(() => expect(lines).toContainEqual(expect.stringMatching(/ end=batch kind=http429$/)))
    expect(port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: 'Voice service busy. Try again shortly' }])
    expect(transcribe).toHaveBeenCalledTimes(1)
    expect(backend.upgrades).toHaveLength(1)
    expect(host.sendTurn).not.toHaveBeenCalled()
  })

  it('an empty whole done for speech the gate heard: the fallback on the kept clip, and its words reach the agent', async () => {
    const transcribe = vi.fn(async (_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, _options?: { fallback?: boolean }) =>
      transcription('found it'))
    const { port, host, lines, backend, greet, begin, speak, end, answered } = await talk({ transcribe })
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    speak(); end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    peer.say({ type: 'done', text: '', ms: 90 })
    await answered()
    expect(transcribe).toHaveBeenCalledTimes(1)
    expect(transcribe.mock.calls[0]![0]).toHaveLength(12_800)
    expect(transcribe.mock.calls[0]![4]).toEqual({ fallback: true })
    expect(port.voice().at(-1)).toEqual(expect.objectContaining({ t: 'voice.transcript', text: 'found it' }))
    expect(host.sendTurn).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(lines).toContainEqual(expect.stringMatching(/ end=again kind=none$/)))
    expect(lines).toContainEqual('cable: voice retry · transcript=8')
  })

  it('an empty whole done for a quiet word under a second, which the gate misses: the fallback on the kept clip, once (#6372)', async () => {
    const transcribe = vi.fn(async (_pcm: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, _options?: { fallback?: boolean }) =>
      transcription('yes'))
    const { port, host, lines, backend, greet, begin, end, answered } = await talk({ transcribe })
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    const word = spoken('one syllable', { rms: 1500, room: 110 })
    for (let at = 0; at < word.length; at += 8_000) port.pcm(word.subarray(at, at + 8_000))
    end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    peer.say({ type: 'done', text: '', ms: 90 })
    await answered()
    expect(transcribe).toHaveBeenCalledTimes(1)
    expect(transcribe.mock.calls[0]![0]).toEqual(word)
    expect(transcribe.mock.calls[0]![4]).toEqual({ fallback: true })
    expect(port.voice()).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId: 'a1', text: 'yes' })])
    expect(host.sendTurn).toHaveBeenCalledTimes(1)
    expect(lines.find((line) => line.startsWith('cable: voice turn'))).toContain(' heard=0 speech=1 ')
  })

  it('an empty whole done for a press the gate heard nothing in: "Didn\'t catch that", no retry', async () => {
    const { port, port: { pcm }, backend, transcribe, greet, begin, end, answered } = await talk()
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    pcm.call(port, Buffer.alloc(6_400))
    end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    peer.say({ type: 'done', text: '', ms: 90 })
    await answered()
    expect(port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: "Didn't catch that" }])
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('a quiet voice, its final empty: the words of its one retry reach the agent once, though a final with words came right behind it', async () => {
    let answer!: (words: Transcription) => void
    const transcribe = vi.fn((_pcm: Buffer) => new Promise<Transcription>((resolve) => { answer = resolve }))
    const { port, host, lines, backend, greet, begin, end, answered } = await talk({ transcribe })
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    for (const frame of softly()) port.pcm(frame)
    end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    // The second is written before the backend hears the close, and read after the takeover.
    peer.say({ type: 'done', text: '', ms: 90 })
    peer.say({ type: 'done', text: 'late words', ms: 95 })
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1))
    answer(transcription('softly said'))
    await answered()
    // The turn is over: nothing is left that could answer.
    await vi.waitFor(() => expect(lines).toContainEqual(expect.stringMatching(/ end=batch kind=quiet$/)))
    expect(port.voice()).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId: 'a1', text: 'softly said' })])
    expect(host.sendTurn).toHaveBeenCalledTimes(1)
    expect(host.sendTurn).toHaveBeenCalledWith('a1', 'softly said', undefined, expect.anything())
    expect(transcribe).toHaveBeenCalledTimes(1)
  })

  it('a quiet voice after a minute of the room: its words reach the agent once', async () => {
    const minute = Buffer.alloc(60 * 32_000)
    for (let i = 0; i < minute.length / 2; i++) minute.writeInt16LE(Math.round(Math.sin(i * Math.PI / 40) * 100), i * 2)
    // The room goes up first, on its own, and has no words.
    const transcribe = vi.fn(async (pcm: Buffer) => transcription(pcm.length < 10 * 32_000 ? 'softly said' : ''))
    const { port, host, lines, backend, greet, begin, end, answered } = await talk({ transcribe })
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    for (let at = 0; at < minute.length; at += 8_000) port.pcm(minute.subarray(at, at + 8_000))
    for (const frame of [...softly(), ...softly()]) port.pcm(frame)
    end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    peer.say({ type: 'done', text: '', ms: 90 })
    await answered()
    await vi.waitFor(() => expect(lines).toContainEqual(expect.stringMatching(/^cable: voice stream /)))
    expect(port.voice()).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId: 'a1', text: 'softly said' })])
    expect(host.sendTurn).toHaveBeenCalledTimes(1)
    expect(transcribe).toHaveBeenCalledTimes(2)
  })

  it('a quiet voice whose retry finds no words either: "Didn\'t catch that" once, and no third try', async () => {
    const transcribe = vi.fn(async (_pcm: Buffer) => transcription('', true))
    const { port, host, lines, backend, greet, begin, end, answered } = await talk({ transcribe })
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    for (const frame of softly()) port.pcm(frame)
    end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    peer.say({ type: 'done', text: '', ms: 90 })
    await answered()
    await vi.waitFor(() => expect(lines).toContainEqual(expect.stringMatching(/ end=batch kind=quiet$/)))
    expect(port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: "Didn't catch that" }])
    expect(transcribe).toHaveBeenCalledTimes(1)
    expect(host.sendTurn).not.toHaveBeenCalled()
  })

  it('the cable drops mid-turn: the stream is closed, and no text goes anywhere', async () => {
    const { host, lines, backend, transcribe, greet, begin, speak, unplug } = await talk()
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    speak()
    await vi.waitFor(() => expect(peer.bytes()).toBe(12_800))
    unplug()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'close' }]))
    expect(host.sendTurn).not.toHaveBeenCalled()
    expect(transcribe).not.toHaveBeenCalled()
    expect(lines).toContainEqual(expect.stringMatching(/ end=error kind=aborted$/))
  })

  // #6430: the port stays open through a dial's restart, and the stream stayed open until the next recording, 22 minutes on.
  it('the dial restarts mid-turn with its port open: the stream is closed at once, and a line says why', async () => {
    const { port, host, lines, backend, transcribe, greet, begin, speak } = await talk()
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    speak()
    await vi.waitFor(() => expect(peer.bytes()).toBe(12_800))
    const at = performance.now()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(at + 4_000)
    onTestFinished(() => { clock.mockRestore() })
    port.say({ t: 'machines.list' })
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'close' }]))
    expect(lines).toContain('cable: voice ended · the dial started anew while recording')
    expect(host.sendTurn).not.toHaveBeenCalled()
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('the Pro aborts mid-turn: the stream is closed, and the next turn opens its own', async () => {
    const { port, backend, greet, begin, speak } = await talk()
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    backend.peers[0]!.say({ type: 'ready', model: 'nova-3' })
    speak()
    backend.peers[0]!.say({ type: 'partial', text: 'one', final: false, start: 0, end: 0.2 })
    await vi.waitFor(() => expect(backend.peers[0]!.bytes()).toBe(12_800))
    port.say({ t: 'voice.abort', uploadId: 'u1' })
    await vi.waitFor(() => expect(backend.peers[0]!.texts).toEqual([{ type: 'close' }]))
    begin({ agentId: 'a1', uploadId: 'u2' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(2))
    expect(port.partials()).toEqual([])
  })

  it('past the length cap: the same line as today, and the stream is closed', async () => {
    const { port, lines, backend, greet, begin, end, answered } = await talk()
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    const frame = Buffer.alloc(8_000, 7)
    // 615 s of 16 kHz audio, then a byte more.
    const bytes = 615 * 32_000 + 1
    for (let at = 0; at < bytes; at += frame.length) port.pcm(frame.subarray(0, Math.min(frame.length, bytes - at)))
    end()
    await answered()
    expect(lines).toContain('cable: voice over the length cap, dropped')
    await vi.waitFor(() => expect(peer.texts.at(-1)).toEqual({ type: 'close' }))
    expect(port.voice().at(-1)).toEqual({ t: 'voice.error', uploadId: 'u1', message: "Didn't catch that" })
  }, 60_000)
})

// AGENTS.md 14, one Harness on every computer: a Talk turn to an agent on another computer of the account reaches it
// as today's does. The session hands the host the same agent and words either way; the host's sendTurn is where the
// fleet routes them to that computer (cableHost.ts viaFleet).
describe('a Talk turn to an agent on another computer', () => {
  const remote: CableAgent = { id: 'r1', name: 'Release notes', engine: 'claude', machineId: 'm-studio', machine: 'Mac Studio' }
  const said = 'ship the release notes'

  async function deliver(streamed: boolean) {
    const sendTurn = vi.fn(() => ({ ok: true as const }))
    const t = await talk({ listAgents: async () => [...agents, remote], agentTotal: () => 3, sendTurn,
      transcribe: vi.fn(async () => transcription(said)), ...(streamed ? {} : { voiceStreamDial: () => undefined }) })
    await t.greet(PRO_HELLO)
    t.begin({ agentId: 'r1' })
    if (streamed) {
      await vi.waitFor(() => expect(t.backend.peers).toHaveLength(1))
      t.backend.peers[0]!.say({ type: 'ready', model: 'nova-3' })
    }
    t.speak(); t.end()
    if (streamed) {
      const peer = t.backend.peers[0]!
      await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
      peer.say({ type: 'done', text: said, ms: 120 })
    }
    await t.answered()
    return { sendTurn, t }
  }

  it('streamed or in segments, the same words go once to the same agent, and the Pro is told the same', async () => {
    const batch = await deliver(false)
    const stream = await deliver(true)
    expect(batch.t.host.transcribe).toHaveBeenCalledTimes(1)
    expect(stream.t.host.transcribe).not.toHaveBeenCalled()
    expect(stream.t.voiceStreamDial).toHaveBeenCalledTimes(1)
    for (const { sendTurn } of [batch, stream]) {
      expect(sendTurn).toHaveBeenCalledTimes(1)
      expect(sendTurn).toHaveBeenCalledWith('r1', said, undefined, expect.objectContaining({ device: expect.any(String) }))
    }
    expect(stream.t.port.voice()).toEqual(batch.t.port.voice())
    expect(stream.t.port.voice()).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId: 'r1', agentName: 'Release notes', text: said })])
  })
})

// #5804: a card's Reply streams as a Talk turn does, and its words are handled as a batch Reply's are: the desk and the
// send are the real ones, so what the agent is sent, and whether the card goes, are theirs.
describe('a Reply on a Needs you card', () => {
  const NOW = 1_800_000_000_000
  const ASK = 'Waiting · Deploy it? · Options: staging, production'

  async function card(over: Partial<CableHost> = {}, refused?: number) {
    const notices = new Notices({
      connected: () => true, resolve: () => ({ agentId: 'a1', keys: ['claude:S1'], host: 'harness' }),
      held: () => false, clarifying: () => false, ask: () => {}, close: () => {}, uuid: () => '0a1b2c3d-1111-4111-8111-111111111111',
      now: () => NOW, clock: () => NOW, changed: () => {}, count: () => {}, restored: [], log: () => {}, redraw: () => {},
      hold: () => {}, after: () => () => {}, closed: () => {}, moved: () => {}, away: () => {},
    })
    const id = notices.notify({ text: ASK, engine: 'claude', sessionId: 'S1' }).card!.id
    const send = vi.fn((_agentId: string, _text: string) => ({ ok: true as const }))
    const replies = new ReplySends({
      notices, rules: { clarify: false }, listed: () => ({ session: 'claude:S1', live: true, name: 'Fix login screen' }),
      takesClarify: () => false, refusal: () => undefined, routeSoon: () => undefined, send, clock: () => NOW, used: () => {},
      quotaReplied: () => {},
    })
    const t = await talk({
      replyPin: vi.fn<NonNullable<CableHost['replyPin']>>((card, agentId) => {
        const pinned = notices.pin(card, agentId)
        return pinned.ok ? { ok: true, pin: pinned.pin, name: 'Fix login screen' } : { ok: false, message: 'Answered elsewhere.' }
      }),
      sendReply: (pin, words, tell) => replies.voice(pin, words, tell),
      ...over,
    }, refused)
    const press = async (hello: Record<string, unknown> = PRO_HELLO) => {
      await t.greet(hello)
      t.begin({ agentId: 'a1', replyId: id })
    }
    /** The backend's end of the Reply's stream, once it is open. */
    const streamed = async () => {
      await vi.waitFor(() => expect(t.backend.peers).toHaveLength(1))
      const peer = t.backend.peers[0]!
      peer.say({ type: 'ready', model: 'nova-3' })
      return peer
    }
    /** What the agent was sent, whether the card is still there, and what the Pro and the counts were told. */
    const outcome = () => ({
      sent: send.mock.calls.map(([agentId, text]) => [agentId, text]), open: notices.card(id) !== undefined, told: t.port.voice(),
      ended: vi.mocked(t.host.voiceEnded!).mock.calls.map(([{ outcome, ...end }]) => ({ outcome, card: 'card' in end && end.card })),
    })
    return { ...t, id, notices, press, streamed, outcome }
  }
  /** One Reply of [words] that reached: quoted to its agent once, its card gone, counted once. */
  const reached = (id: string, words: string) => ({
    sent: [['a1', `${words}\n\nMy reply to your dial notice ${id}, asked just now:\n> ${JSON.stringify(ASK)}`]], open: false,
    told: [{ t: 'voice.transcript', routeId: '', text: words, agentId: 'a1', agentName: 'Fix login screen', needsConfirm: false, uploadId: 'u1' }],
    ended: [{ outcome: 'sent', card: true }],
  })

  it.each([
    ['a round dial', 'words', 'yes, once the tests pass', ROUND_HELLO],
    ['a round dial', 'a choice of the card', 'staging', ROUND_HELLO],
    ['a Pro', 'words', 'yes, once the tests pass', PRO_HELLO],
    ['a Pro', 'a choice of the card', 'staging', PRO_HELLO],
    ['a Max', 'words', 'yes, once the tests pass', MAX_HELLO],
    ['a Max', 'a choice of the card', 'staging', MAX_HELLO],
  ])('%s, %s, streamed or in segments: the same turn goes once to the card\'s agent, quoting the card, and the card closes', async (_, _said, words, hello) => {
    // The segments: a host with no stream to offer.
    const batch = await card({ transcribe: vi.fn(async () => transcription(words)), voiceStreamDial: () => undefined })
    await batch.press(hello)
    batch.speak(); batch.end()
    await batch.answered()
    expect(batch.backend.upgrades).toEqual([])
    expect(batch.outcome()).toEqual(reached(batch.id, words))

    const stream = await card()
    await stream.press(hello)
    const peer = await stream.streamed()
    stream.speak()
    peer.say({ type: 'partial', text: words, final: true, start: 0, end: 0.4 })
    stream.end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    peer.say({ type: 'done', text: words, ms: 120 })
    await stream.answered()
    expect(stream.transcribe).not.toHaveBeenCalled()
    expect(stream.outcome()).toEqual(batch.outcome())
    // No words as they come: the device keeps the Reply's own screens.
    expect(stream.port.partials()).toEqual([])
    expect(stream.host.sendTurn).not.toHaveBeenCalled()
  })

  it('the card is closed while it is spoken, streamed or in segments: the words still answer the card pinned at the press, once', async () => {
    const batch = await card({ transcribe: vi.fn(async () => transcription('staging')), voiceStreamDial: () => undefined })
    await batch.press()
    batch.speak()
    await vi.waitFor(() => expect(batch.host.replyPin).toHaveBeenCalled())
    expect(batch.notices.ignored(batch.id)).toBe(true)
    batch.end()
    await batch.answered()

    const stream = await card()
    await stream.press()
    const peer = await stream.streamed()
    stream.speak()
    await vi.waitFor(() => expect(peer.bytes()).toBe(12_800))
    expect(stream.notices.ignored(stream.id)).toBe(true)
    stream.end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    peer.say({ type: 'done', text: 'staging', ms: 120 })
    await stream.answered()
    expect(stream.transcribe).not.toHaveBeenCalled()
    expect(batch.outcome()).toEqual(reached(batch.id, 'staging'))
    expect(stream.outcome()).toEqual(batch.outcome())
  })

  it('the stream fails mid-reply: confirmed words and the batch path\'s answer the card once', async () => {
    const t = await card({ transcribe: vi.fn(async () => transcription('to staging')) })
    await t.press()
    const peer = await t.streamed()
    t.speak(); t.speak()
    peer.say({ type: 'partial', text: 'deploy it', final: true, start: 0, end: 0.2 })
    peer.say({ type: 'error', code: 'UPSTREAM_FAILED' })
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'close' }]))
    t.end()
    await t.answered()
    expect(t.outcome()).toEqual(reached(t.id, 'deploy it to staging'))
    expect(t.host.transcribe).toHaveBeenCalledTimes(1)
  })

  it('a 429 refuses the stream: the batch path\'s words answer the card once', async () => {
    const t = await card({ transcribe: vi.fn(async () => transcription('staging')) }, 429)
    await t.press()
    await vi.waitFor(() => expect(t.backend.upgrades).toHaveLength(1))
    t.speak(); t.end()
    await t.answered()
    expect(t.outcome()).toEqual(reached(t.id, 'staging'))
    expect(t.host.transcribe).toHaveBeenCalledTimes(1)
    expect(t.backend.upgrades).toHaveLength(1)
  })

  it('a quiet voice, its final empty: its one retry\'s words answer the card once', async () => {
    const t = await card({ transcribe: vi.fn(async () => transcription('staging')) })
    await t.press()
    const peer = await t.streamed()
    for (const frame of softly()) t.port.pcm(frame)
    t.end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    peer.say({ type: 'done', text: '', ms: 90 })
    peer.say({ type: 'done', text: 'production', ms: 95 })
    await t.answered()
    expect(t.outcome()).toEqual(reached(t.id, 'staging'))
    expect(t.host.transcribe).toHaveBeenCalledTimes(1)
  })

  it('aborted mid-reply: the stream is closed, the agent is sent nothing and the card stays', async () => {
    const t = await card()
    await t.press()
    const peer = await t.streamed()
    t.speak()
    await vi.waitFor(() => expect(peer.bytes()).toBe(12_800))
    t.port.say({ t: 'voice.abort', uploadId: 'u1' })
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'close' }]))
    expect(t.outcome()).toEqual({ sent: [], open: true, told: [], ended: [{ outcome: 'cancelled', card: false }] })
    expect(t.transcribe).not.toHaveBeenCalled()
  })
})

// #5804, #5916: every dial streams its Talk turn through the real host's dial, with no file, switch, board or hello
// flag; with no sign-in the host gives no dial, and the turn goes in segments. The tests above hand the session a dial
// of their own.
describe('the real host\'s dial', () => {
  async function real(signedIn: boolean) {
    const host = new DaemonCableHost({
      log: () => {}, accessToken: async () => 'test-access-token', signedIn: () => signedIn,
      environment: () => 'prod', sessions: () => [], displayName: () => '',
    } as unknown as CableHostWiring)
    const t = await talk({ voiceStreamDial: (lang, sampleRate) => host.voiceStreamDial(lang, sampleRate) })
    const before = env.BACKEND_WS_URL
    env.BACKEND_WS_URL = new URL(t.backend.url).origin
    onTestFinished(() => { env.BACKEND_WS_URL = before })
    return t
  }

  it.each([
    ['a round dial', ROUND_HELLO],
    ['a Pro', PRO_HELLO],
    ['a Max', MAX_HELLO],
  ])('signed in: %s streams its Talk turn, sent no words as they come, and the agent gets the socket\'s final once', async (_, hello) => {
    const { port, host, backend, transcribe, greet, begin, speak, end, answered } = await real(true)
    await greet(hello)
    begin({ agentId: 'a1' })
    await vi.waitFor(() => expect(backend.peers).toHaveLength(1))
    const peer = backend.peers[0]!
    peer.say({ type: 'ready', model: 'nova-3' })
    speak()
    peer.say({ type: 'partial', text: 'streamed words', final: true, start: 0, end: 0.4 })
    end()
    await vi.waitFor(() => expect(peer.texts).toEqual([{ type: 'finalize' }]))
    peer.say({ type: 'done', text: 'streamed words', ms: 150 })
    await answered()
    expect(port.voice()).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId: 'a1', text: 'streamed words' })])
    expect(port.partials()).toEqual([])
    expect(transcribe).not.toHaveBeenCalled()
    expect(host.sendTurn).toHaveBeenCalledTimes(1)
    expect(host.sendTurn).toHaveBeenCalledWith('a1', 'streamed words', undefined, expect.anything())
  })

  it('signed out: no socket, and the turn goes in segments', async () => {
    const { port, backend, transcribe, greet, begin, speak, end, answered } = await real(false)
    await greet(PRO_HELLO)
    begin({ agentId: 'a1' }); speak(); end()
    await answered()
    expect(port.voice()).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId: 'a1', text: 'fix the login screen' })])
    expect(backend.peers).toEqual([])
    expect(transcribe).toHaveBeenCalledTimes(1)
  })
})
