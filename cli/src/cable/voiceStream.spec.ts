import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { WebSocketServer, type RawData, type WebSocket as ServerSocket } from 'ws'

import { spoken } from './__fixtures__/voiceClips.js'
import { DeviceLine } from './deviceLine.js'
import { realTimer, VoiceSegments, type SegmentTimer, type SegmentTranscriber, type Transcription } from './voiceSegments.js'
import { AGAIN_MAX_BYTES, AGAIN_MAX_SECONDS, AHEAD_FINAL_MS, LAST_WORD_MS, NO_WORD_MS, STREAM_FINAL_MS, SURE_MS, VoiceStream } from './voiceStream.js'

/** Bytes in one second of 16 kHz mono 16-bit audio. */
const SECOND = 32_000

/** `seconds` of speech at 16 kHz as the gate and the gain read it: each second a half-second pause, then a half second
 *  of a 200 Hz hum of `amplitude`. */
function hum(seconds: number, amplitude: number): Buffer {
  const pcm = Buffer.alloc(Math.round(seconds * 16_000) * 2)
  for (let i = 0; i < pcm.length / 2; i++) {
    if (i % 16_000 >= 8_000) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 200 * i) / 16_000) * amplitude), i * 2)
  }
  return pcm
}

/** `seconds` of a room with nobody speaking: the same faint hum all through, so nothing stands over it. */
function room(seconds: number): Buffer {
  const pcm = Buffer.alloc(Math.round(seconds * 16_000) * 2)
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 200 * i) / 16_000) * 100), i * 2)
  return pcm
}

/** `pcm` in the Pro's 1 KB cable frames. */
const frames = (pcm: Buffer, size = 1024): Buffer[] => {
  const out: Buffer[] = []
  for (let at = 0; at < pcm.length; at += size) out.push(pcm.subarray(at, at + size))
  return out
}

/** The backend's end of one stream, as the test drives it. */
class Peer {
  readonly audio: Buffer[] = []
  /** Text frames and the place of each among the audio: `at` is how many chunks had come before it. */
  readonly texts: Array<{ frame: Record<string, unknown>; at: number }> = []
  closed = false
  constructor(readonly ws: ServerSocket, readonly protocol: string, readonly url: string) {
    ws.on('message', (data: RawData, binary: boolean) => {
      if (binary) this.audio.push(Buffer.from(data as Buffer))
      else this.texts.push({ frame: JSON.parse(data.toString()) as Record<string, unknown>, at: this.audio.length })
    })
    ws.on('close', () => { this.closed = true })
  }
  say(frame: Record<string, unknown>): void { this.ws.send(JSON.stringify(frame)) }
  ready(): void { this.say({ type: 'ready', model: 'nova-3' }) }
  partial(text: string, final: boolean, start: number, end: number): void { this.say({ type: 'partial', text, final, start, end }) }
  pcm(): Buffer { return Buffer.concat(this.audio) }
  types(): unknown[] { return this.texts.map((t) => t.frame.type) }
}

/** `/api/voice-stream-ws` on a local port: each upgrade is refused with the next of `refusals` while any is left. */
async function fakeBackend(refusals: number[] = [], autoPong = true, unanswered = 0) {
  const back = { gone: 0 }, held: Array<{ answer(): void; breaks(): void }> = []
  const server = createServer()
  const wss = new WebSocketServer({ noServer: true, autoPong, handleProtocols: (protocols) => [...protocols][0] ?? false })
  const peers: Peer[] = []
  const upgrades: Array<{ url: string; protocol: string }> = []
  server.on('upgrade', (req, socket, head) => {
    const protocol = String(req.headers['sec-websocket-protocol'] ?? '').split(',')[0]!.trim()
    upgrades.push({ url: req.url ?? '', protocol })
    if (unanswered-- > 0) {
      held.push({ breaks: () => socket.destroy(), answer: () => wss.handleUpgrade(req, socket, head, (ws) => peers.push(new Peer(ws, protocol, req.url ?? ''))) })
      socket.on('error', () => undefined).on('end', () => socket.end()).on('close', () => { back.gone++ }).resume()
      return
    }
    const status = refusals.shift()
    if (status) {
      socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => peers.push(new Peer(ws, protocol, req.url ?? '')))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => {
    for (const peer of peers) peer.ws.terminate()
    wss.close()
    return new Promise<void>((resolve) => server.close(() => resolve()))
  })
  return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/voice-stream-ws`, peers, upgrades, get gone() { return back.gone },
    breaks: (i: number) => held[i]!.breaks(),
    /** The [i]th that was not answered is, late. */
    answers: async (i: number): Promise<Peer> => { const n = peers.length; held[i]!.answer(); await vi.waitFor(() => expect(peers[n]).toBeDefined()); return peers[n]! } }
}

interface Timeout { fire(): void; ms: number }
interface Call { pcm: Buffer; signal: AbortSignal; fallback: boolean; resolve(text: string, fallback?: boolean, unsure?: string[]): void; reject(error: unknown): void }

/** A stream at 16 kHz in English unless told otherwise, against a fake backend; its timers fire when the test says, its
 *  clock moves when the test moves it, and its batch transcriber answers when the test settles `calls[i]`. */
async function setup(options: { lang?: string; rate?: number; refusals?: number[]; dialUrl?: string; more?: () => void; terms?: string[]; short?: boolean; autoPong?: boolean; unanswered?: number; late?: Promise<string> } = {}) {
  const backend = await fakeBackend(options.refusals, options.autoPong, options.unanswered)
  const tokens = vi.fn(async (opts?: { force?: boolean; failedToken?: string }) => opts?.force ? 'token-2' : options.late ?? 'token-1')
  const timeouts = new Set<Timeout>()
  const timer: SegmentTimer = {
    set: (fire, ms) => { const timeout = { fire, ms }; timeouts.add(timeout); return timeout },
    clear: (handle) => { timeouts.delete(handle as Timeout) },
  }
  let clock = 1_000
  const calls: Call[] = []
  const transcribe = vi.fn<SegmentTranscriber>((pcm, signal, opts) => new Promise<Transcription>((resolve, reject) => {
    calls.push({ pcm, signal, fallback: opts?.fallback === true, resolve: (text, fallback = false, unsure) => resolve({ transcript: text, fallback, ...(unsure && { unsure }) }), reject })
  }))
  const lines: string[] = []
  const stream = new VoiceStream({
    rate: options.rate ?? 16_000, lang: options.lang ?? 'en', againByMs: 55_000, timer, now: () => clock, transcribe,
    dial: { url: options.dialUrl ?? `${backend.url}?lang=${options.lang ?? 'en'}&sr=16000&autonomousEnv=prod`, token: tokens },
    log: (line) => lines.push(line), ...(options.more && { more: options.more }), ...(options.terms && { terms: options.terms }), ...(options.short && { short: true }),
  })
  onTestFinished(() => stream.abort())
  const peer = async (i = 0): Promise<Peer> => {
    await vi.waitFor(() => expect(backend.peers[i]).toBeDefined())
    return backend.peers[i]!
  }
  /** Fires the one pending timer of `ms`. */
  const fire = (ms: number) => {
    const due = [...timeouts].filter((t) => t.ms === ms)
    expect(due).toHaveLength(1)
    timeouts.delete(due[0]!)
    due[0]!.fire()
  }
  const pending = (ms: number) => [...timeouts].some((t) => t.ms === ms)
  /** Waits until the stream has read `n` partials: it shows the Pro none (#5804), so its count is the one sign. */
  const heard = (n: number) => vi.waitFor(() => expect(stream['partials']).toBe(n))
  return { backend, stream, tokens, calls, transcribe, lines, peer, fire, pending, heard,
    tick: (ms: number) => { clock += ms }, push: (pcm: Buffer) => { for (const f of frames(pcm)) stream.push(f) } }
}

/** What was answered has reached the stream. */
const settled = () => new Promise((resolve) => setImmediate(resolve))

/** The one stream line, once logged. */
const streamLine = (lines: string[]) => lines.filter((line) => line.startsWith('cable: voice stream '))

describe('VoiceStream: the socket', () => {
  it('opens as it is made, with the token as its first subprotocol and the dial\'s query', async () => {
    const { backend, peer } = await setup({ lang: 'vi' })
    const p = await peer()
    expect(p.protocol).toBe('token-1')
    expect(p.url).toBe('/api/voice-stream-ws?lang=vi&sr=16000&autonomousEnv=prod')
    expect(backend.upgrades).toHaveLength(1)
  })

  it('a 401 at the upgrade takes a forced fresh token and connects once more', async () => {
    const { backend, tokens, peer } = await setup({ refusals: [401] })
    const p = await peer()
    expect(tokens.mock.calls).toEqual([[], [{ force: true, failedToken: 'token-1' }]])
    expect(backend.upgrades.map((u) => u.protocol)).toEqual(['token-1', 'token-2'])
    expect(p.protocol).toBe('token-2')
  })

  it('chunks before ready wait, then go in order; none goes before ready', async () => {
    const { stream, peer } = await setup()
    const p = await peer()
    const a = Buffer.alloc(1024, 1), b = Buffer.alloc(1024, 2), c = Buffer.alloc(1024, 3)
    stream.push(a); stream.push(b)
    await new Promise((resolve) => setImmediate(resolve))
    expect(p.audio).toEqual([])
    p.ready()
    await vi.waitFor(() => expect(p.audio).toHaveLength(2))
    stream.push(c)
    await vi.waitFor(() => expect(p.audio).toHaveLength(3))
    expect(p.audio).toEqual([a, b, c])
  })

  it('finish() sends finalize after the audio and resolves with done\'s text, within 2.5 s of the end', async () => {
    const { stream, peer, push, pending, lines } = await setup()
    const p = await peer()
    p.ready()
    push(hum(2, 3000))
    const finished = stream.finish()
    expect(pending(2_500)).toBe(true)
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    expect(p.texts[0]!.at).toBe(frames(hum(2, 3000)).length)
    expect(p.pcm()).toEqual(hum(2, 3000))
    p.say({ type: 'done', text: ' fix the login screen ', ms: 180 })
    await expect(finished).resolves.toBe('fix the login screen')
    expect(pending(2_500)).toBe(false)
    expect(stream.counts()).toEqual({ segments: 1, early: 0, retries: 0 })
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=done kind=none$/)])
  })

  it('finish() before ready sends finalize once the queued audio has gone', async () => {
    const { stream, peer, push } = await setup()
    const p = await peer()
    push(hum(1, 3000))
    const finished = stream.finish()
    p.ready()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    expect(p.texts[0]!.at).toBe(frames(hum(1, 3000)).length)
    p.say({ type: 'done', text: 'ok', ms: 90 })
    await expect(finished).resolves.toBe('ok')
  })

  it('abort() sends close and closes the socket', async () => {
    const { stream, peer, push, lines } = await setup()
    const p = await peer()
    p.ready()
    push(hum(1, 3000))
    stream.abort()
    await vi.waitFor(() => expect(p.closed).toBe(true))
    expect(p.types()).toEqual(['close'])
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=error kind=aborted$/)])
  })

  it('level() reads the kept clip as VoiceSegments reads the same audio, with no gain', async () => {
    const quiet = hum(4, 400)
    const { stream, peer, push } = await setup()
    const p = await peer()
    p.ready()
    push(quiet)
    void stream.finish().catch(() => undefined)
    const segments = new VoiceSegments({ rate: 16_000, lang: 'en', timer: realTimer, transcribe: async () => ({ transcript: '', fallback: false }) })
    for (const f of frames(quiet)) segments.push(f)
    void segments.finish().catch(() => undefined)
    const { gain, ...today } = segments.level()
    expect(gain).toBeGreaterThan(0)
    expect(stream.level()).toEqual({ ...today, gain: 0 })
    segments.abort()
  })
})

// Design §5.4, one test a row: every turn still gets its text, each second is paid once.
describe('VoiceStream: the words while they are still spoken', () => {
  it('are the confirmed ones and those that may change, with how much sound they do not reach; none before it is open or after it failed', async () => {
    const more = vi.fn()
    const { stream, peer, push, heard } = await setup({ more })
    expect(stream.soFar()).toBeUndefined()
    const p = await peer()
    p.ready()
    push(hum(3, 3000))
    p.partial('open the door', true, 0, 1.25)
    p.partial('and close', false, 1.3, 2.5)
    await heard(2)
    expect(stream.soFar()).toEqual({ text: 'open the door and close', behindMs: 500, listenedMs: 2_500, isFinal: false, unsure: [] })
    p.partial('and close it', true, 1.3, 2.75)
    await heard(3)
    expect(stream.soFar()).toEqual({ text: 'open the door and close it', behindMs: 250, listenedMs: 2_750, isFinal: true, unsure: [] })
    expect(more).toHaveBeenCalledTimes(3)
    p.ws.terminate()
    await vi.waitFor(() => expect(stream.soFar()).toBeUndefined())
    stream.abort()
  })

  it('they speak now where the last of the sound is about as loud as their last word was, whatever the room does', async () => {
    const { stream, push } = await setup()
    /** So many seconds of an office at 1,189 with their voice at 3,350 over it, or without. */
    const sound = (seconds: number, amplitude: number) => {
      const pcm = Buffer.alloc(Math.round(seconds * 16_000) * 2)
      for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 7) * amplitude * Math.SQRT2), i * 2)
      return pcm
    }
    expect(stream.speaks(0)).toBe(false)
    // One word in ten seconds: of the whole recording the room is the voice.
    push(sound(9, 1_189))
    push(sound(0.5, 3_350))
    expect(stream.speaks(9_500)).toBe(true)
    push(sound(0.25, 1_189))
    expect(stream.speaks(10_000)).toBe(true)
    push(sound(1, 1_189))
    expect(stream.speaks(10_000)).toBe(false)
    push(sound(0.12, 3_350))
    expect(stream.speaks(10_000)).toBe(true)
    stream.abort()
  })

  // The backend sends nothing for a second that has no word in it, once the words before it are final.
  it('after a final one, a second of sound with no word in it is known by its silence', async () => {
    const more = vi.fn()
    const { stream, peer, push, heard } = await setup({ more })
    const p = await peer()
    p.ready()
    push(hum(1.5, 3000))
    p.partial('open the door', false, 0, 1)
    await heard(1)
    push(hum(3, 3000))
    // Its words may still change: it goes on telling of them.
    expect([stream.soFar()!.listenedMs, more.mock.calls.length]).toEqual([1_000, 1])
    p.partial('open the door', true, 0, 2.9)
    await heard(2)
    expect(more).toHaveBeenCalledTimes(2)
    push(hum(0.05, 3000))
    expect([stream.soFar()!.listenedMs, more.mock.calls.length]).toEqual([2_900, 2])
    // 1.7 s after its end: a second, which is told a quarter of one later, and as much again for a slow way.
    push(hum(0.1, 3000))
    expect([stream.soFar()!.listenedMs, more.mock.calls.length]).toEqual([3_900, 3])
    push(hum(0.9, 3000))
    expect(more).toHaveBeenCalledTimes(3)
    push(hum(0.1, 3000))
    expect([stream.soFar()!.listenedMs, more.mock.calls.length]).toEqual([4_900, 4])
    stream.abort()
  })
})

describe('VoiceStream: the words to expect, and the words it doubts', () => {
  it('names the words before any audio, to a backend that says it takes them and to no other', async () => {
    const terms = ['Phone prices', 'desk plants']
    const { peer, push, heard, lines, stream } = await setup({ terms })
    const p = await peer()
    push(hum(1, 3000))
    p.say({ type: 'ready', model: 'nova-3', terms: true })
    p.partial('the', false, 0, 0.5)
    await heard(1)
    await vi.waitFor(() => expect(p.pcm()).toHaveLength(SECOND))
    expect(p.url).toBe('/api/voice-stream-ws?lang=en&sr=16000&autonomousEnv=prod&terms=1')
    expect(p.texts).toEqual([{ frame: { type: 'terms', terms }, at: 0 }])
    stream.abort()
    expect(streamLine(lines)[0]).toContain('voice stream terms=2 taken=yes ')
    // One from before them ends the stream on a frame it does not know.
    const older = await setup({ terms })
    const q = await older.peer()
    q.ready()
    older.push(hum(1, 3000))
    await vi.waitFor(() => expect(q.pcm()).toHaveLength(SECOND))
    expect(q.texts).toEqual([])
    older.stream.abort()
    expect(streamLine(older.lines)[0]).toContain('voice stream terms=2 taken=no ')
    // One that never came up has not said.
    const never = await setup({ terms })
    await never.peer()
    never.push(hum(1, 3000))
    never.stream.abort()
    expect(streamLine(never.lines)[0]).toContain('voice stream terms=2 taken=- ')
    // Nor is one with no words to name told that there are none.
    const none = await setup()
    const r = await none.peer()
    expect(r.url).not.toContain('terms')
    r.say({ type: 'ready', model: 'nova-3', terms: true })
    none.push(hum(1, 3000))
    await vi.waitFor(() => expect(r.pcm()).toHaveLength(SECOND))
    expect(r.texts).toEqual([])
    none.stream.abort()
    expect(streamLine(none.lines)[0]).toContain('voice stream open=')
  })

  it('says which words are doubted: so far, and of the whole, wherever its rest came from', async () => {
    const { stream, peer, push, heard, calls } = await setup()
    const p = await peer()
    p.ready()
    push(hum(2, 3000))
    p.say({ type: 'partial', text: 'Trouble label', final: true, start: 0, end: 1.25, unsure: ['Trouble', 7] })
    p.say({ type: 'partial', text: 'on clock', final: false, start: 1.3, end: 1.75, unsure: ['clock'] })
    await heard(2)
    expect([stream.soFar()!.unsure, stream.unsure()]).toEqual([['Trouble', 'clock'], ['Trouble']])
    p.ws.terminate()
    await vi.waitFor(() => expect(stream.counts().segments).toBe(0))
    const finished = stream.finish()
    calls[0]!.resolve('on the clock face', false, ['face'])
    await expect(finished).resolves.toBe('Trouble label on the clock face')
    expect(stream.unsure()).toEqual(['Trouble', 'face'])

    const whole = await setup()
    const q = await whole.peer()
    q.ready()
    whole.push(hum(1, 3000))
    const done = whole.stream.finish()
    await vi.waitFor(() => expect(q.types()).toContain('finalize'))
    q.say({ type: 'done', text: 'the desk plans', ms: 9, unsure: ['plans'] })
    await expect(done).resolves.toBe('the desk plans')
    expect(whole.stream.unsure()).toEqual(['plans'])
  })
})

// The room ended a recording to Chief with nobody heard, and the microphone stayed shut for 2.6 s: 1.3 s for the raised retry of
// it, and as long again for the fallback (the owner's Pro, 2026-12-29 13:54). Words show 250 ms after they are said.
describe('VoiceStream: a note to Chief that no word came of', () => {
  /** A voice over the dial's gate, and one under it that still stands over its room. */
  const LOUD = hum(1, 3000), LOW = hum(1, 800)
  /** Open for so long, a stream has read what it was given. */
  const OPEN = 2_000

  it('is nothing at once where nobody spoke, whatever the stream still has to say', async () => {
    const { stream, peer, push, tick, calls, lines, pending } = await setup({ short: true })
    const p = await peer()
    p.ready()
    push(room(2))
    await vi.waitFor(() => expect(p.pcm()).toHaveLength(2 * SECOND))
    tick(OPEN)
    await expect(stream.finish()).resolves.toBe('')
    expect([pending(NO_WORD_MS), pending(2_500), stream.again(10_000), calls]).toEqual([false, false, undefined, []])
    // The backend ends its stream unpaid.
    await vi.waitFor(() => expect(p.types()).toEqual(['close']))
    stream.abort()
    expect(streamLine(lines)[0]).toMatch(/partials=0 .*end=done kind=nobody$/)
  })

  it('is waited for a moment where somebody may have, and then it is nothing: no batch, and no fallback', async () => {
    const { stream, peer, push, tick, fire, pending, calls, lines } = await setup({ short: true })
    const p = await peer()
    p.ready()
    push(LOW)
    await vi.waitFor(() => expect(p.pcm()).toHaveLength(SECOND))
    tick(OPEN)
    const finished = stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    expect(pending(2_500)).toBe(false)
    fire(NO_WORD_MS)
    await expect(finished).resolves.toBe('')
    expect([stream.again(10_000), calls]).toEqual([undefined, []])
    stream.abort()
    expect(streamLine(lines)[0]).toMatch(/end=done kind=no_word$/)
  })

  it('has the words that come within that moment, and none of what the stream took back', async () => {
    for (const [text, said] of [['Yes.', 'Yes.'], ['', '']]) {
      const { stream, peer, push, calls } = await setup({ short: true })
      const p = await peer()
      p.ready()
      push(LOW)
      await vi.waitFor(() => expect(p.pcm()).toHaveLength(SECOND))
      const finished = stream.finish()
      await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
      p.say({ type: 'done', text, ms: 9 })
      await expect(finished).resolves.toBe(said)
      expect([stream.again(10_000), calls]).toEqual([undefined, []])
    }
  })

  // A stream that opened 0.8 s before the end had all of a clear "Hello?" in one burst, and was given up 300 ms after it: they got
  // no answer at all (the owner's Pro, 2026-12-29 14:37). The computer's gate had heard nobody, and the Pro's own ear had.
  it('is given time for the stream\'s own last word where the Pro heard a voice, and where the stream has only just opened', async () => {
    for (const [isVoice, openFor] of [[true, OPEN], [false, 800]] as const) {
      const { stream, peer, push, tick, pending, calls } = await setup({ short: true })
      const p = await peer()
      p.ready()
      push(room(1))
      await vi.waitFor(() => expect(p.pcm()).toHaveLength(SECOND))
      tick(openFor)
      const finished = stream.finish(isVoice)
      expect([pending(NO_WORD_MS), pending(LAST_WORD_MS)]).toEqual([false, true])
      p.say({ type: 'done', text: '', ms: 9 })
      await expect(finished).resolves.toBe('')
      // Only a voice is worth asking for once more.
      expect(stream.again(2_500) !== undefined).toBe(isVoice)
      expect(calls.map(({ fallback }) => fallback)).toEqual(isVoice ? [true] : [])
    }
  })

  // The stream had nothing of a clear voice, and the fallback a word (the owner's Pro, 2026-12-29 14:24). No noise was heard so.
  it('is asked of the fallback once where the dial\'s own gate heard somebody', async () => {
    for (const says of ['done', 'nothing']) {
      const { stream, peer, push, fire, calls } = await setup({ short: true })
      const p = await peer()
      p.ready()
      push(LOUD)
      await vi.waitFor(() => expect(p.pcm()).toHaveLength(SECOND))
      const finished = stream.finish()
      await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
      if (says === 'done') p.say({ type: 'done', text: '', ms: 9 })
      else fire(LAST_WORD_MS)
      await expect(finished).resolves.toBe('')
      const again = stream.again(2_500)
      expect(calls.map(({ fallback }) => fallback)).toEqual([true])
      calls[0]!.resolve('Yeah.')
      await expect(again).resolves.toEqual({ text: 'Yeah.', end: 'answered' })
      expect(stream.again(2_500)).toBeUndefined()
    }
  })

  // English said to a Pro on Vietnamese: the stream had no word of 4 sentences in 12, and the fallback was asked only once the microphone
  // had shut, 1.9 s (2026-12-31). It is asked as they pause, while the microphone waits for more of them anyway.
  describe('asked ahead, at the pause', () => {
    const SAID = spoken('a sentence with pauses', { rms: 2_400, room: 270 }), HUSH = Buffer.alloc(9_600)
    /** They say [SAID] and pause; [text] is what the stream was sure of by then. */
    const paused = async (text = '') => {
      const all = await setup({ short: true }), p = await all.peer()
      p.ready()
      all.push(SAID)
      await vi.waitFor(() => expect(p.pcm()).toHaveLength(SAID.length))
      p.partial('H\u00e0o', false, 0, 0.3)
      if (text) p.partial(text, true, 0, SAID.length / SECOND)
      await all.heard(text ? 2 : 1)
      all.tick(OPEN)
      all.stream.paused()
      all.fire(SURE_MS)
      return { ...all, p }
    }

    it('has the words there as the stream has none in the end', async () => {
      const { stream, p, calls, push } = await paused()
      expect(calls.map(({ pcm, fallback }) => [pcm.equals(SAID), fallback])).toEqual([[true, true]])
      calls[0]!.resolve('What does it need?')
      push(HUSH)
      const done = stream.finish(true)
      p.say({ type: 'done', text: '', ms: 9 })
      await expect(done).resolves.toBe('')
      await expect(stream.again(2_500)).resolves.toEqual({ text: 'What does it need?', end: 'answered' })
      expect(calls).toHaveLength(1)
      expect(stream.again(2_500)).toBeUndefined()
    })

    it('is waited for behind the end, and not asked twice', async () => {
      const { stream, p, calls } = await paused(), done = stream.finish(true)
      p.say({ type: 'done', text: '', ms: 9 })
      await expect(done).resolves.toBe('')
      const again = stream.again(2_500)
      calls[0]!.resolve('What does it need?')
      await expect(again).resolves.toEqual({ text: 'What does it need?', end: 'answered' })
      expect(calls).toHaveLength(1)
    })

    it('is given no longer than the time there is at the end', async () => {
      const { stream, p, calls, fire } = await paused(), done = stream.finish(true)
      p.say({ type: 'done', text: '', ms: 9 })
      await done
      const again = stream.again(2_500)
      fire(2_500)
      await expect(again).resolves.toEqual({ text: '', end: 'timed out' })
      expect(calls[0]!.signal.aborted).toBe(true)
    })

    // On 2026-12-31 a stream never said that it was through: it was waited for for 2.5 s and the clip asked for anew, 3.3 s in all, with this there since the pause.
    it('is what they said where the stream does not end, and that is waited for no longer than any end takes', async () => {
      const { stream, p, calls, fire, lines } = await paused()
      calls[0]!.resolve('What does it need?')
      await settled()
      const done = stream.finish(true)
      fire(AHEAD_FINAL_MS)
      await expect(done).resolves.toBe('What does it need?')
      expect(calls).toHaveLength(1)
      await vi.waitFor(() => expect(p.closed).toBe(true))
      stream.abort()
      expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=again kind=final_timeout$/)])
      expect(lines.filter((line) => line.includes('asked ahead'))).toEqual([expect.stringContaining(' used=1')])
    })
    it('and there a moment later it is taken then', async () => {
      const { stream, calls, fire } = await paused(), done = stream.finish(true)
      fire(AHEAD_FINAL_MS)
      calls[0]!.resolve('What does it need?')
      await expect(done).resolves.toBe('What does it need?')
    })
    it('and none of what the stream made out says anything of it then: neither what it missed nor what it doubts', async () => {
      const { stream, p, calls, fire, heard } = await paused()
      p.say({ type: 'partial', text: 'What does it', final: true, start: 0, end: 0.4, unsure: ['it'] })
      await heard(2)
      expect([stream.spokenAfter() > 400, stream.unsure()]).toEqual([true, ['it']])
      calls[0]!.resolve('What does it need?')
      const done = stream.finish(true)
      fire(AHEAD_FINAL_MS)
      await expect(done).resolves.toBe('What does it need?')
      expect([stream.spokenAfter(), stream.unsure()]).toEqual([0, []])
    })
    it('but words that the stream was sure of by then are not given away for it', async () => {
      const { stream, p, calls, fire, heard } = await paused()
      calls[0]!.resolve('Tell him to deploy it today, and do it at once.')
      await settled()
      const done = stream.finish(true)
      p.partial('Tell Huy not to deploy it today, and do not do it at once.', true, 0, SAID.length / SECOND)
      await heard(2)
      fire(AHEAD_FINAL_MS)
      await settled()
      fire(STREAM_FINAL_MS - AHEAD_FINAL_MS)
      await expect(done).resolves.toMatch(/^Tell Huy not to deploy/)
    })
    it('but an end that comes in that time has the say', async () => {
      const { stream, p, calls, pending } = await paused()
      calls[0]!.resolve('What does it mean?')
      await settled()
      const done = stream.finish(true)
      p.say({ type: 'done', text: 'What does it need?', ms: 9 })
      await expect(done).resolves.toBe('What does it need?')
      expect([pending(AHEAD_FINAL_MS), pending(STREAM_FINAL_MS)]).toEqual([false, false])
    })
    it.each([['none', ''], ['far too few', 'What']])('and where that has %s, the stream is waited for as ever, and the clip asked for', async (_name, text) => {
      const { stream, calls, fire } = await paused()
      calls[0]!.resolve(text)
      await settled()
      const done = stream.finish(true)
      fire(AHEAD_FINAL_MS)
      await settled()
      fire(STREAM_FINAL_MS - AHEAD_FINAL_MS)
      await vi.waitFor(() => expect(calls).toHaveLength(2))
      calls[1]!.resolve('What does it need?')
      await expect(done).resolves.toBe('What does it need?')
    })

    it('is not asked where the stream is sure of all that was said, and its words are the ones that count', async () => {
      const { stream, p, calls } = await paused('What does it need?')
      expect(calls).toEqual([])
      const done = stream.finish(true)
      p.say({ type: 'done', text: 'What does it need?', ms: 9 })
      await expect(done).resolves.toBe('What does it need?')
    })

    // Neither the Pro's ear nor the computer's gate need have heard a soft voice.
    it.each([['sure of it after the pause', true], ['sure of it only at the end', false]])('has no say where the stream is %s', async (_name, isSoon) => {
      const { stream, p, calls, heard } = await paused()
      p.partial('What does it need?', isSoon, 0, SAID.length / SECOND)
      await heard(2)
      calls[0]!.resolve('What does he need?')
      await settled()
      const done = stream.finish(false)
      p.say({ type: 'done', text: 'What does it need?', ms: 9 })
      await expect(done).resolves.toBe('What does it need?')
    })

    it('is asked for words that are far too few, too', async () => {
      const { stream, p, calls } = await paused('Yes,')
      expect(calls).toHaveLength(1)
      calls[0]!.resolve('Yes, but not today.')
      const done = stream.finish(true)
      p.say({ type: 'done', text: 'Yes,', ms: 9 })
      await expect(done).resolves.toBe('Yes,')
      await expect(stream.again(2_500, true)).resolves.toEqual({ text: 'Yes, but not today.', end: 'answered' })
      expect(calls).toHaveLength(1)
    })

    it.each([['the Pro heard them go on', true], ['only this computer did', false]])('is dropped where %s: all of it is asked for', async (_name, isTold) => {
      const { stream, p, calls, push } = await paused()
      calls[0]!.resolve('What does it need')
      await settled()
      if (isTold) stream.wentOn()
      const more = isTold ? HUSH : SAID
      push(more)
      const done = stream.finish(true)
      p.say({ type: 'done', text: '', ms: 9 })
      await expect(done).resolves.toBe('')
      const again = stream.again(2_500)
      expect(calls.map(({ pcm }) => pcm.length)).toEqual([SAID.length, SAID.length + more.length])
      calls[1]!.resolve('What does it need from me?')
      await expect(again).resolves.toEqual({ text: 'What does it need from me?', end: 'answered' })
    })

    it('is dropped where they said more in a far lower voice, too low to count as speech anywhere else', async () => {
      const { stream, p, calls, push } = await paused(), low = Buffer.alloc(HUSH.length)
      for (let i = 0; i < low.length; i += 2) low.writeInt16LE(Math.round(SAID.readInt16LE(i % SAID.length) * 0.25), i)
      calls[0]!.resolve('What does it need')
      push(Buffer.concat([low, low]))
      expect(stream.spokenFrom(SAID.length / 32)).toBe(0)
      const done = stream.finish(true)
      p.say({ type: 'done', text: '', ms: 9 })
      await done
      void stream.again(2_500)
      expect(calls).toHaveLength(2)
    })

    // Of 490 recordings of a day 429 were asked for so though the stream had words, and not one was used: each counted against the person's day of listening (2026-12-31).
    it.each([['has not closed them yet', 'What does it need?', false, 1], ['was sure of them, and more was said since that it has not told yet', 'What does it need from all of us today?', true, 2]])('is not asked where the stream has words enough and %s', async (_name, text, isFinal, times) => {
      const all = await setup({ short: true }), p = await all.peer()
      p.ready()
      all.push(Buffer.concat(Array.from({ length: times }, () => SAID)))
      p.partial(text, isFinal, 0, SAID.length / SECOND)
      await all.heard(1)
      all.stream.paused()
      all.fire(SURE_MS)
      expect(all.calls).toEqual([])
    })

    it('is asked of a stream that is far away only once that can be sure', async () => {
      const { stream, peer, push, tick, pending, fire, calls } = await setup({ short: true, autoPong: false }), p = await peer()
      const pinged = new Promise((resolve) => p.ws.once('ping', resolve))
      p.ready()
      await pinged
      tick(600)
      p.ws.pong()
      await vi.waitFor(() => expect(stream['tripMs']).toBe(600))
      push(SAID)
      stream.paused()
      expect(pending(SURE_MS)).toBe(false)
      fire(SURE_MS + 600)
      expect(calls).toHaveLength(1)
    })

    it('ends with the recording, and is not asked where the stream broke off meanwhile or the clip is too long', async () => {
      const cancelled = await paused()
      cancelled.stream.abort()
      expect(cancelled.calls[0]!.signal.aborted).toBe(true)
      const broken = await setup({ short: true }), p = await broken.peer()
      p.ready()
      broken.push(SAID)
      await vi.waitFor(() => expect(broken.stream.soFar()).toBeDefined())
      broken.stream.paused()
      p.ws.terminate()
      await vi.waitFor(() => expect(broken.stream.waits).toBe(false))
      const uploads = broken.calls.length
      broken.fire(SURE_MS)
      const long = await setup({ short: true })
      ;(await long.peer()).ready()
      await vi.waitFor(() => expect(long.stream.soFar()).toBeDefined())
      long.stream.push(Buffer.alloc(AGAIN_MAX_BYTES + 2))
      long.stream.paused()
      long.fire(SURE_MS)
      expect([broken.calls.length, long.calls.length]).toEqual([uploads, 0])
    })

    it('is asked once for a pause, and for two of them at most', async () => {
      const { stream, calls, push, fire, pending } = await paused()
      stream.paused()
      expect(pending(SURE_MS)).toBe(false)
      for (const asks of [2, 2]) {
        stream.wentOn()
        push(SAID)
        stream.paused()
        if (pending(SURE_MS)) fire(SURE_MS)
        expect(calls).toHaveLength(asks)
      }
      expect(calls[0]!.signal.aborted).toBe(true)
    })

    it('is not asked where they go on, or it is over, before the stream can be sure', async () => {
      for (const ends of ['wentOn', 'finish', 'abort'] as const) {
        const { stream, peer, push, pending, calls } = await setup({ short: true })
        const p = await peer()
        p.ready()
        push(SAID)
        await vi.waitFor(() => expect(stream.soFar()).toBeDefined())
        stream.paused()
        expect(pending(SURE_MS)).toBe(true)
        void Promise.resolve(stream[ends]()).catch(() => {})
        expect([pending(SURE_MS), calls]).toEqual([false, []])
      }
    })

    it('is asked for anew at the end where it failed, and stands where it made out nothing', async () => {
      for (const [how, asks] of [['fails', 2], ['nothing', 1]] as const) {
        const { stream, p, calls } = await paused()
        if (how === 'fails') calls[0]!.reject(new Error('down'))
        else calls[0]!.resolve('')
        await settled()
        const done = stream.finish(true)
        p.say({ type: 'done', text: '', ms: 9 })
        await expect(done).resolves.toBe('')
        const again = stream.again(2_500)
        expect(calls).toHaveLength(asks)
        calls[1]?.resolve('Yes.')
        await expect(again).resolves.toEqual({ text: how === 'fails' ? 'Yes.' : '', end: 'answered' })
      }
    })

    it('leaves today\'s path alone, and is said in one line without a word of it', async () => {
      const broken = await setup({ short: true, refusals: [503] })
      await vi.waitFor(() => expect(broken.stream.soFar()).toBeUndefined())
      await vi.waitFor(() => expect(broken.stream.waits).toBe(false))
      broken.stream.paused()
      expect(broken.pending(SURE_MS)).toBe(false)
      const { stream, p, calls, lines, tick } = await paused()
      tick(1_600)
      calls[0]!.resolve('What does it need?')
      await settled()
      tick(400)
      const done = stream.finish(true)
      p.say({ type: 'done', text: '', ms: 9 })
      await done
      await stream.again(2_500)
      stream.abort()
      expect(lines.filter((line) => line.includes('asked ahead'))).toEqual(['cable: voice asked ahead \u00b7 asks=1 took=1600 before=2000 used=1'])
    })
  })

  // Far from the service, a "Yes." had not come back by the end of its note, and each one would have been the room's.
  it('is waited for as much longer as the way to the service and back takes, where that is long', async () => {
    for (const [trip, sound, wait] of [[700, room(1), 700], [700, LOW, 700 + NO_WORD_MS], [200, LOW, NO_WORD_MS]] as const) {
      const { stream, peer, push, tick, pending, fire, lines } = await setup({ short: true, autoPong: false })
      const p = await peer()
      const asked = new Promise((resolve) => p.ws.once('ping', resolve))
      p.ready()
      await asked
      tick(trip)
      p.ws.pong()
      push(sound)
      await vi.waitFor(() => expect(p.pcm()).toHaveLength(SECOND))
      await vi.waitFor(() => expect(stream['tripMs']).toBe(trip))
      tick(OPEN)
      // Chief waits as much longer for a word.
      expect(stream.soFar()?.farMs).toBe(trip > 250 ? trip : undefined)
      const finished = stream.finish()
      expect(pending(wait)).toBe(true)
      fire(wait)
      await expect(finished).resolves.toBe('')
      stream.abort()
      expect(streamLine(lines)[0]).toContain(` trip=${trip} `)
    }
  })

  it('is waited for as ever once a word of it has come, or where the stream has not had its sound', async () => {
    const { stream, peer, push, heard, pending } = await setup({ short: true })
    const p = await peer()
    p.ready()
    push(LOW)
    p.partial('Yes', false, 0, 0.7)
    await heard(1)
    stream.finish().catch(() => undefined)
    expect([pending(NO_WORD_MS), pending(2_500)]).toEqual([false, true])

    const late = await setup({ short: true })
    late.push(LOW)
    late.stream.finish().catch(() => undefined)
    expect([late.pending(NO_WORD_MS), late.pending(2_500)]).toEqual([false, true])
  })
})

describe('VoiceStream: when the stream fails', () => {
  it('an upgrade refused (503): the batch path at once, on the whole clip so far and the chunks after it', async () => {
    const { stream, backend, push, calls, lines } = await setup({ refusals: [503] })
    push(hum(1, 3000))
    await vi.waitFor(() => expect(backend.upgrades).toHaveLength(1))
    // The give-up is the socket's close, a moment after the refusal.
    await vi.waitFor(() => expect(stream.counts().segments).toBe(0))
    push(hum(1, 2000))
    const finished = stream.finish()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.pcm).toEqual(Buffer.concat([hum(1, 3000), hum(1, 2000)]))
    calls[0]!.resolve('the batch words')
    await expect(finished).resolves.toBe('the batch words')
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/^cable: voice stream open=- trip=- first=- lag=- partials=0 final=\d+ end=batch kind=http503$/)])
  })

  it('an upgrade that does not open in 6 s: the batch path on the whole clip', async () => {
    const server = createServer()
    // Takes the connection and never answers it.
    server.on('upgrade', () => undefined)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    onTestFinished(() => { server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())) })
    const { stream, push, calls, fire, lines } = await setup({ dialUrl: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/x` })
    push(hum(1, 3000))
    fire(6_000)
    const finished = stream.finish()
    expect(calls[0]!.pcm).toEqual(hum(1, 3000))
    calls[0]!.resolve('words')
    await expect(finished).resolves.toBe('words')
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=batch kind=open_timeout$/)])
  })

  // The way out stood still for some seconds: the stream open ahead and the one after it both waited for their 3 s, and the clip went as a whole as they ended (2026-12-31).
  describe('a connection that is not answered', () => {
    /** The first [unanswered] upgrades are taken and never answered; each that was closed is counted. */
    const stalls = async (unanswered: number, refusals: number[] = []) => {
      const it_ = await setup({ unanswered, refusals })
      await vi.waitFor(() => expect(it_.backend.upgrades).toHaveLength(1))
      const next = async (n: number, ms = n === 2 ? 1_000 : 2_000) => { it_.tick(ms); it_.fire(ms); await vi.waitFor(() => expect(it_.backend.upgrades).toHaveLength(n)) }
      return { ...it_, next }
    }
    it('has another beside it after a second: the first that opens has all of the sound, and the other is let go', async () => {
      const { backend, stream, push, peer, next, lines } = await stalls(1)
      push(hum(1, 3000))
      await next(2)
      const p = await peer()
      p.ready()
      push(hum(1, 2000))
      await vi.waitFor(() => expect(p.pcm()).toEqual(Buffer.concat([hum(1, 3000), hum(1, 2000)])))
      await vi.waitFor(() => expect(backend.gone).toBe(1))
      const finished = stream.finish()
      await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
      p.say({ type: 'done', text: 'the words', ms: 10 })
      await expect(finished).resolves.toBe('the words')
      stream.abort()
      expect(streamLine(lines)).toEqual([expect.stringMatching(/ tries=2 open=\d+ .* end=done kind=none$/)])
    })
    it('nothing more is tried once one is open', async () => {
      const { pending, peer, next, stream } = await stalls(1)
      await next(2); (await peer()).ready()
      await vi.waitFor(() => expect(stream['phase']).toBe('live'))
      expect([pending(1_000), pending(2_000), pending(6_000)]).toEqual([false, false, false])
    })
    // Each holds one of the account's ten places at the service, and one that is only slow must get to its end.
    it('there are two at most, and the first of all is kept: a line that takes three seconds is still one', async () => {
      const { backend, next, stream, push } = await stalls(9)
      push(hum(1, 3000))
      await next(2); await next(3); await next(4)
      await vi.waitFor(() => expect(backend.gone).toBe(2))
      const first = await backend.answers(0)
      first.ready()
      await vi.waitFor(() => expect(first.pcm()).toEqual(hum(1, 3000)))
      await vi.waitFor(() => expect(backend.gone).toBe(3))
      stream.abort()
    })
    it('one that only breaks off leaves the other to go on', async () => {
      const { backend, next, stream, calls } = await stalls(9)
      await next(2)
      backend.breaks(1)
      await vi.waitFor(() => expect(stream['trying']).toHaveLength(1))
      ;(await backend.answers(0)).ready()
      await vi.waitFor(() => expect(stream['phase']).toBe('live'))
      expect(calls).toEqual([])
    })
    it('a token that is late has the clip wait no longer', async () => {
      const { backend, stream, push, calls, tick, fire } = await setup({ late: new Promise(() => undefined) })
      push(hum(1, 3000)); tick(500); const finished = stream.finish()
      expect(calls).toHaveLength(0)
      tick(500); fire(1_000)
      expect(calls).toHaveLength(1); expect(backend.upgrades).toEqual([])
      calls[0]!.resolve('words'); await expect(finished).resolves.toBe('words')
    })
    it('a 401 with two on their way: both go, and one is made with the fresh token', async () => {
      const { backend, stream, lines, peer, tick, fire } = await stalls(1, [401])
      tick(1_000); fire(1_000)
      await vi.waitFor(() => expect(backend.upgrades.map((u) => u.protocol)).toEqual(['token-1', 'token-1', 'token-2']))
      ;(await peer()).ready()
      await vi.waitFor(() => expect([backend.gone, stream['phase']]).toEqual([1, 'live']))
      stream.abort()
      // The fresh token is no sign of a line that hangs.
      expect(streamLine(lines).join()).not.toContain('tries=')
    })
    it('none is left as the turn is dropped, or as six seconds are over', async () => {
      for (const ends of ['abort', 'time'] as const) {
        const { backend, next, stream, fire } = await stalls(9)
        await next(2)
        if (ends === 'abort') stream.abort(); else fire(6_000)
        await vi.waitFor(() => expect(backend.gone).toBe(2))
      }
    })
    it('as they are through, the clip goes at once', async () => {
      const { stream, push, next, calls } = await stalls(9)
      push(hum(1, 3000)); await next(2)
      const finished = stream.finish()
      expect(calls[0]!.pcm).toEqual(hum(1, 3000))
      calls[0]!.resolve('words')
      await expect(finished).resolves.toBe('words')
    })
    it('a short word said as it opens in its usual time is still waited for', async () => {
      const { backend, stream, push, calls, tick, fire } = await stalls(9)
      push(hum(1, 3000)); tick(900); const finished = stream.finish()
      expect(calls).toHaveLength(0)
      // And no longer than that.
      tick(100); fire(1_000)
      expect(calls).toHaveLength(1); expect(backend.upgrades).toHaveLength(1)
      calls[0]!.resolve('words'); await expect(finished).resolves.toBe('words')
    })
    it('a refusal is an answer, whatever still waits: the batch path', async () => {
      const { backend, stream, push, next, calls, lines } = await stalls(1, [503])
      push(hum(1, 3000)); await next(2)
      await vi.waitFor(() => expect(stream['phase']).toBe('gone'))
      await vi.waitFor(() => expect(backend.gone).toBe(1))
      const finished = stream.finish()
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      expect(backend.upgrades).toHaveLength(2)
      calls[0]!.resolve('words'); await expect(finished).resolves.toBe('words')
      stream.abort()
      expect(streamLine(lines)).toEqual([expect.stringMatching(/kind=http503$/)])
    })
  })

  it('a drop mid-turn: confirmed words stay, the audio after them and the later chunks go to the batch path', async () => {
    const { stream, peer, push, calls, heard, lines } = await setup()
    const p = await peer()
    p.ready()
    push(hum(2, 3000))
    p.partial('open the door', true, 0, 1.25)
    p.partial('and', false, 1.3, 1.5)
    await heard(2)
    p.ws.terminate()
    await vi.waitFor(() => expect(stream.counts().segments).toBe(0))
    push(hum(1, 2000))
    const finished = stream.finish()
    expect(calls).toHaveLength(1)
    // 1.25 s in: 20_000 samples, 40_000 bytes.
    expect(calls[0]!.pcm).toEqual(Buffer.concat([hum(2, 3000).subarray(40_000), hum(1, 2000)]))
    calls[0]!.resolve('and close it')
    await expect(finished).resolves.toBe('open the door and close it')
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ partials=2 final=\d+ end=batch kind=dropped$/)])
  })

  // VOICE_QUOTA_UNAVAILABLE too: the batch route reads the quota on its own, and only a spent day skips it (design §5.4).
  it.each(['UPSTREAM_FAILED', 'UPSTREAM_SLOW', 'TOO_LONG', 'BAD_AUDIO', 'VOICE_QUOTA_UNAVAILABLE', 'SOMETHING_NEW'])('an error frame %s: close first, later frames ignored, the batch path from the last confirmed word', async (code) => {
    const { stream, peer, push, calls, heard, lines } = await setup()
    const p = await peer()
    p.ready()
    push(hum(3, 3000))
    p.partial('one two', true, 0, 2)
    await heard(1)
    // Sent at once, before the server hears the close: they reach the stream after it gave up.
    p.say({ type: 'error', code })
    p.partial('one two three', true, 0, 3)
    p.say({ type: 'done', text: 'one two three', ms: 50 })
    p.say({ type: 'partial', text: 'four', final: false, start: 3, end: 3.5 })
    await vi.waitFor(() => expect(p.closed).toBe(true))
    expect(p.types()).toEqual(['close'])
    const finished = stream.finish()
    expect(calls[0]!.pcm).toEqual(hum(3, 3000).subarray(2 * SECOND))
    calls[0]!.resolve('three')
    await expect(finished).resolves.toBe('one two three')
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(new RegExp(` end=batch kind=${code === 'SOMETHING_NEW' ? 'unknown' : code}$`))])
  })

  it('confirmed words without end: close, and the turn is the batch path\'s words of the whole recording alone', async () => {
    const { stream, peer, push, calls, lines } = await setup()
    const p = await peer()
    p.ready()
    push(hum(2, 3000))
    // 68 KB of them, in the backend's largest results.
    for (let i = 0; i < 17; i++) p.partial('w'.repeat(4_000), true, 0, 1)
    await vi.waitFor(() => expect(p.types()).toEqual(['close']))
    push(hum(1, 2000))
    const finished = stream.finish()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.pcm).toEqual(Buffer.concat([hum(2, 3000), hum(1, 2000)]))
    calls[0]!.resolve('fix the login screen')
    await expect(finished).resolves.toBe('fix the login screen')
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=batch kind=unknown$/)])
  })

  it('no done 2.5 s after the end: close, the batch path from the last confirmed word, a late done ignored', async () => {
    const { stream, peer, push, calls, fire, tick, heard, lines } = await setup()
    const p = await peer()
    p.ready()
    push(hum(2, 3000))
    p.partial('hello', true, 0, 0.5)
    await heard(1)
    const finished = stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    tick(2_500)
    fire(2_500)
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize', 'close']))
    expect(calls[0]!.pcm).toEqual(hum(2, 3000).subarray(16_000))
    p.say({ type: 'done', text: 'hello there', ms: 2_400 })
    calls[0]!.resolve('there')
    await expect(finished).resolves.toBe('hello there')
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ final=\d+ end=batch kind=final_timeout$/)])
  })

  it('confirmed words join with a space, and with none in Japanese', async () => {
    for (const [lang, want] of [['en', 'hello world'], ['ja', 'こんにちは世界']] as const) {
      const { stream, peer, push, calls } = await setup({ lang })
      const p = await peer()
      p.ready()
      push(hum(2, 3000))
      const [first, second] = lang === 'ja' ? ['こんにちは', '世界'] : ['hello', 'world']
      p.partial(first, true, 0, 1)
      p.partial(second, true, 1, 2)
      p.say({ type: 'error', code: 'UPSTREAM_FAILED' })
      await vi.waitFor(() => expect(p.types()).toEqual(['close']))
      await expect(stream.finish()).resolves.toBe(want)
      expect(calls).toEqual([])
    }
  })

  it('a takeover sends a short quiet tail after confirmed words: the last word may be in it', async () => {
    const { stream, peer, push, calls } = await setup()
    const p = await peer()
    p.ready()
    // Speech to 1 s, then half a second the gate hears nothing in.
    push(hum(1.5, 3000))
    p.partial('hello', true, 0, 1)
    p.say({ type: 'error', code: 'UPSTREAM_FAILED' })
    await vi.waitFor(() => expect(p.types()).toEqual(['close']))
    const finished = stream.finish()
    expect(calls.map((c) => c.pcm.length)).toEqual([0.5 * SECOND])
    calls[0]!.resolve('there')
    await expect(finished).resolves.toBe('hello there')
  })

  it('a rest under 250 ms after the confirmed words is no upload: the turn settles on the confirmed words', async () => {
    const { stream, peer, push, calls, fire } = await setup()
    const p = await peer()
    p.ready()
    push(hum(3, 3000))
    p.partial('all of it', true, 0, 2.98)
    const finished = stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    fire(2_500)
    await expect(finished).resolves.toBe('all of it')
    expect(calls).toEqual([])
  })

  it('a quiet rest of 250 ms after the confirmed words is sent', async () => {
    const { stream, peer, push, calls } = await setup()
    const p = await peer()
    p.ready()
    push(hum(1.5, 3000))
    p.partial('hello', true, 0, 1.25)
    p.say({ type: 'error', code: 'UPSTREAM_FAILED' })
    await vi.waitFor(() => expect(p.types()).toEqual(['close']))
    const finished = stream.finish()
    expect(calls.map((c) => c.pcm.length)).toEqual([0.25 * SECOND])
    calls[0]!.resolve('there')
    await expect(finished).resolves.toBe('hello there')
  })

  it('a partial done: the batch path from the last confirmed word', async () => {
    const { stream, peer, push, calls } = await setup()
    const p = await peer()
    p.ready()
    push(hum(2, 3000))
    p.partial('hello', true, 0, 1)
    const finished = stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    p.say({ type: 'done', text: 'hello', ms: 2_000, partial: true })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]!.pcm).toEqual(hum(2, 3000).subarray(SECOND))
    calls[0]!.resolve('')
    await expect(finished).resolves.toBe('hello')
  })

  it('nothing confirmed: the whole clip goes, and an empty answer is the batch path\'s to retry', async () => {
    const { stream, peer, push, calls } = await setup()
    const p = await peer()
    p.ready()
    push(hum(2, 3000))
    p.say({ type: 'error', code: 'UPSTREAM_FAILED' })
    await vi.waitFor(() => expect(p.types()).toEqual(['close']))
    const finished = stream.finish()
    expect(calls[0]!.pcm).toEqual(hum(2, 3000))
    calls[0]!.resolve('', true)
    await expect(finished).resolves.toBe('')
    const again = stream.again(10_000)
    expect(again).toBeDefined()
    expect(calls[1]!.fallback).toBe(true)
    calls[1]!.resolve('found it')
    await expect(again).resolves.toEqual({ text: 'found it', end: 'answered' })
    expect(stream.counts()).toEqual({ segments: 1, early: 0, retries: 0 })
  })

  it('a whole empty done: again() sends the kept clip to the fallback, at most once', async () => {
    const { stream, peer, push, calls, lines } = await setup()
    const p = await peer()
    p.ready()
    push(hum(3, 3000))
    const finished = stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    p.say({ type: 'done', text: '', ms: 100 })
    await expect(finished).resolves.toBe('')
    const again = stream.again(10_000)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.pcm).toEqual(hum(3, 3000))
    expect(calls[0]!.fallback).toBe(true)
    calls[0]!.resolve('the words')
    await expect(again).resolves.toEqual({ text: 'the words', end: 'answered' })
    expect(stream.again(10_000)).toBeUndefined()
    expect(stream.counts()).toEqual({ segments: 1, early: 0, retries: 1 })
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=again kind=none$/)])
  })

  // Today's path raises a quiet voice before its first upload; the stream sends it as it came (#5804).
  it.each([
    ['a quiet voice', hum(2, 400), 1],
    // The room outweighs the voice over the whole recording; today's path raises its last segment by its own voice.
    ['a quiet voice after a minute of the room', Buffer.concat([room(60), hum(4, 400)]), 2],
  ])('%s the stream heard no words in: sent once more, raised as today\'s path raises it, and its words are the turn\'s', async (_, quiet, uploads) => {
    const today: Buffer[] = []
    const segments = new VoiceSegments({ rate: 16_000, lang: 'en', timer: realTimer, transcribe: async (pcm) => { today.push(pcm); return { transcript: '', fallback: false } } })
    segments.push(quiet)
    await segments.finish()
    const { stream, peer, push, calls, lines } = await setup()
    const p = await peer()
    p.ready()
    push(quiet)
    const finished = stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    p.say({ type: 'done', text: '', ms: 100 })
    for (let i = 0; i < uploads; i++) {
      await vi.waitFor(() => expect(calls).toHaveLength(i + 1))
      calls[i]!.resolve(i === uploads - 1 ? 'softly said' : '')
    }
    await expect(finished).resolves.toBe('softly said')
    expect(Buffer.concat(calls.map((call) => call.pcm)).equals(quiet)).toBe(false)
    expect(calls.map((call, i) => call.pcm.equals(today[i]!) && !call.fallback)).toEqual(today.map(() => true))
    expect(stream.level()).toEqual(segments.level())
    expect(calls).toHaveLength(uploads)
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=batch kind=quiet$/)])
  })

  // The stream had it as it came already: the raised one is a new request, the unraised one only to the fallback (#5340).
  it.each([false, true])('a quiet voice raised and still with no words, a fallback offered: %s', async (offered) => {
    const word = spoken('a sentence with pauses', { rms: 700, room: 110 })
    const { stream, peer, push, calls } = await setup()
    const p = await peer()
    p.ready()
    push(word)
    const finished = stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    p.say({ type: 'done', text: '', ms: 100 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]!.pcm.equals(word)).toBe(false)
    calls[0]!.resolve('', offered)
    await expect(finished).resolves.toBe('')
    expect(stream.level()).toMatchObject({ heard: false, speech: true })
    expect(stream.again(10_000) !== undefined).toBe(offered)
    expect(calls.slice(1).map(call => [call.pcm.equals(word), call.fallback])).toEqual(offered ? [[true, true]] : [])
    stream.abort()
  })

  it.each([
    ['a silent take', hum(2, 0), ''],
    ['a minute of the room', room(64), ''],
    ['a quiet take under a second', hum(0.98, 400), ''],
    ['a quiet voice the stream found words in', hum(2, 400), 'softly said'],
  ])('%s: no upload after the stream\'s final', async (_, pcm, text) => {
    const { stream, peer, push, calls } = await setup()
    const p = await peer()
    p.ready()
    push(pcm)
    const finished = stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    p.say({ type: 'done', text, ms: 100 })
    await expect(finished).resolves.toBe(text)
    expect(calls).toEqual([])
  })

  it('again() runs out of time: no words, and the transcriber is aborted', async () => {
    const { stream, peer, push, calls, fire } = await setup()
    const p = await peer()
    p.ready()
    push(hum(1, 3000))
    const finished = stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    p.say({ type: 'done', text: '', ms: 100 })
    await finished
    const again = stream.again(7_000)
    fire(7_000)
    await expect(again).resolves.toEqual({ text: '', end: 'timed out' })
    expect(calls[0]!.signal.aborted).toBe(true)
  })

  /** A stream that heard no words in `seconds` of a voice at `rate`. */
  const unheard = async (seconds: number, rate = 16_000) => {
    const t = await setup({ rate })
    const p = await t.peer()
    p.ready()
    const second = Buffer.alloc(rate * 2, 7)
    for (let i = 0; i < seconds; i++) for (const f of frames(second, 8_000)) t.stream.push(f)
    const finished = t.stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']), 10_000)
    p.say({ type: 'done', text: '', ms: 100 })
    await expect(finished).resolves.toBe('')
    return t
  }

  it.each([61, 305])('a talk of %i s the stream heard no words in goes whole to the fallback', async (seconds) => {
    const { stream, calls } = await unheard(seconds)
    const again = stream.again(10_000)
    expect(calls.map((call) => [call.pcm.length, call.fallback])).toEqual([[seconds * SECOND, true]])
    calls[0]!.resolve('a long talk')
    await expect(again).resolves.toEqual({ text: 'a long talk', end: 'answered' })
  }, 30_000)

  it.each([
    ['longer than its 305 s', 306, 16_000],
    ['longer than its 305 s at a low rate', 306, 8_000],
    ['larger than its bytes at a high rate', 102, 48_000],
  ])('a talk %s, which the backend\'s fallback would not take, is not sent again', async (_, seconds, rate) => {
    const { stream, calls } = await unheard(seconds, rate)
    expect(stream.again(10_000)).toBeUndefined()
    expect(calls).toEqual([])
  }, 30_000)

  it('the clips it sends again are the ones the backend\'s fallback takes', () => {
    const route = readFileSync(new URL('../../../backend/src/routes/voice.ts', import.meta.url), 'utf8')
    const number = (text: string | undefined) => Number(text?.replaceAll('_', ''))
    expect(number(/^const FALLBACK_MAX_MS = ([\d_]+)$/m.exec(route)?.[1])).toBe(AGAIN_MAX_SECONDS * 1000)
    // Its bytes past the header's room, which the WAV's header fits in.
    const bytes = /^const FALLBACK_MAX_BYTES = (\d+) \* ([\d_]+) \* (\d+) \+ 64 \* 1024$/m.exec(route)
    expect(number(bytes?.[1]) * number(bytes?.[2]) * number(bytes?.[3])).toBe(AGAIN_MAX_BYTES)
  })

  it.each([
    ['DAILY_VOICE_LIMIT_REACHED', 'voice_limit'],
  ] as const)('%s: the turn ends in the daily limit\'s words at the end, with no batch path', async (code, kind) => {
    const { stream, peer, push, calls, lines } = await setup()
    const p = await peer()
    p.say({ type: 'error', code, resetAt: '2026-12-19T00:00:00Z' })
    await vi.waitFor(() => expect(p.types()).toEqual(['close']))
    // The recording is not cut short.
    push(hum(1, 3000))
    const finished = stream.finish()
    await expect(finished).rejects.toBeInstanceOf(DeviceLine)
    await expect(finished).rejects.toMatchObject({ kind })
    expect(calls).toEqual([])
    expect(stream.again(10_000)).toBeUndefined()
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(new RegExp(` end=error kind=${code}$`))])
  })

  it('a 429 at the upgrade: the batch path at once, and the words of a talk that goes on are the turn\'s', async () => {
    const { stream, backend, push, calls, lines } = await setup({ refusals: [429] })
    push(hum(1, 3000))
    await vi.waitFor(() => expect(backend.upgrades).toHaveLength(1))
    await vi.waitFor(() => expect(stream.counts().segments).toBe(0))
    push(hum(1, 2000))
    const finished = stream.finish()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.pcm).toEqual(Buffer.concat([hum(1, 3000), hum(1, 2000)]))
    calls[0]!.resolve('the batch words')
    await expect(finished).resolves.toBe('the batch words')
    expect(backend.upgrades).toHaveLength(1)
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=batch kind=http429$/)])
  })

  it('a second 401, after the fresh token: the batch path', async () => {
    const { stream, backend, push, calls, lines } = await setup({ refusals: [401, 401] })
    await vi.waitFor(() => expect(backend.upgrades).toHaveLength(2))
    push(hum(1, 3000))
    await vi.waitFor(() => expect(stream.counts().segments).toBe(0))
    const finished = stream.finish()
    calls[0]!.resolve('words')
    await expect(finished).resolves.toBe('words')
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=batch kind=http401$/)])
  })

  it('a 401, then a 429 with the fresh token: the batch path, and no third try', async () => {
    const { stream, backend, push, calls, lines } = await setup({ refusals: [401, 429] })
    push(hum(1, 3000))
    await vi.waitFor(() => expect(stream.counts().segments).toBe(0))
    expect(backend.upgrades.map((u) => u.protocol)).toEqual(['token-1', 'token-2'])
    const finished = stream.finish()
    expect(calls.map((call) => call.pcm)).toEqual([hum(1, 3000)])
    calls[0]!.resolve('words')
    await expect(finished).resolves.toBe('words')
    expect(backend.upgrades).toHaveLength(2)
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=batch kind=http429$/)])
  })

  it('a takeover late in a 10-minute clip posts only the tail, as one segment', async () => {
    const { stream, peer, calls } = await setup()
    const p = await peer()
    p.ready()
    const chunk = Buffer.alloc(8_000, 7)
    for (let at = 0; at < 600 * SECOND; at += chunk.length) stream.push(chunk)
    p.partial('a long talk', true, 590, 595)
    await vi.waitFor(() => expect(p.audio.length).toBeGreaterThan(0))
    p.say({ type: 'error', code: 'UPSTREAM_SLOW' })
    await vi.waitFor(() => expect(p.types()).toEqual(['close']))
    const finished = stream.finish()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.pcm.length).toBe(5 * SECOND)
    calls[0]!.resolve('the end')
    await expect(finished).resolves.toBe('a long talk the end')
    expect(stream.counts()).toEqual({ segments: 1, early: 0, retries: 0 })
  }, 30_000)

  it('a token that is no valid subprotocol: the batch path, and nothing thrown', async () => {
    const backend = await fakeBackend()
    const calls: Buffer[] = []
    const lines: string[] = []
    const stream = new VoiceStream({
      rate: 16_000, lang: 'en', timer: realTimer, againByMs: 55_000, transcribe: async (pcm) => { calls.push(pcm); return { transcript: 'words', fallback: false } },
      dial: { url: backend.url, token: async () => 'not a token\n' }, log: (line) => lines.push(line),
    })
    onTestFinished(() => stream.abort())
    await vi.waitFor(() => expect(stream.counts().segments).toBe(0))
    for (const f of frames(hum(1, 3000))) stream.push(f)
    await expect(stream.finish()).resolves.toBe('words')
    expect(calls).toEqual([hum(1, 3000)])
    expect(backend.upgrades).toEqual([])
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=batch kind=bad_dial$/)])
  })

  it('aborted while the socket still opens: it settles, its timer is cleared and the connection goes', async () => {
    const server = createServer()
    const sockets: Array<{ closed: boolean; destroy(): void }> = []
    // Takes the connection, reads it so its end is seen, and never answers it.
    server.on('upgrade', (_req, socket) => {
      const seen = { closed: false, destroy: () => socket.destroy() }
      sockets.push(seen)
      // The server's end stays half open: the client's going is its `end`.
      socket.on('end', () => { seen.closed = true })
      socket.resume()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    onTestFinished(() => {
      for (const socket of sockets) socket.destroy()
      return new Promise<void>((resolve) => server.close(() => resolve()))
    })
    const { stream, push, calls, pending, lines } = await setup({ dialUrl: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/x` })
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    push(hum(1, 3000))
    expect(pending(6_000)).toBe(true)
    const finished = stream.finish()
    expect(pending(2_500)).toBe(true)
    stream.abort()
    await expect(finished).rejects.toMatchObject({ name: 'AbortError' })
    expect([pending(6_000), pending(1_000)]).toEqual([false, false])
    expect(pending(2_500)).toBe(false)
    await vi.waitFor(() => expect(sockets[0]!.closed).toBe(true))
    expect(calls).toEqual([])
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=error kind=aborted$/)])
  })

  it('aborted mid-turn: close, and finish never answers with words', async () => {
    const { stream, peer, push, calls } = await setup()
    const p = await peer()
    p.ready()
    push(hum(1, 3000))
    await vi.waitFor(() => expect(p.audio.length).toBeGreaterThan(0))
    const finished = stream.finish()
    stream.abort()
    await expect(finished).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize', 'close']))
    expect(calls).toEqual([])
  })
})

describe('VoiceStream: a rest that comes back empty after confirmed words (#6306)', () => {
  /** Ten seconds, the first two confirmed, the stream gone; `rest` is what comes after them. Stopped, its upload answered
   *  with no words. */
  async function emptyRest(options: { rest?: Buffer; offered?: boolean; uploadMs?: number; lang?: string } = {}) {
    const t = await setup({ lang: options.lang })
    const p = await t.peer()
    const rest = options.rest ?? hum(8, 3000)
    p.ready()
    t.push(Buffer.concat([hum(2, 3000), rest]))
    p.partial('open the door', true, 0, 2)
    p.say({ type: 'error', code: 'UPSTREAM_FAILED' })
    await vi.waitFor(() => expect(p.types()).toEqual(['close']))
    const finished = t.stream.finish()
    expect(t.calls).toHaveLength(1)
    t.tick(options.uploadMs ?? 1_000)
    t.calls[0]!.resolve('', options.offered ?? true)
    return { ...t, finished, rest }
  }
  const asked = (calls: Call[]) => vi.waitFor(() => expect(calls).toHaveLength(2))

  it('goes once to the fallback, as it was recorded, and its words join the confirmed ones', async () => {
    const { stream, finished, calls, rest, lines } = await emptyRest()
    await asked(calls)
    expect(calls[1]!.fallback).toBe(true)
    expect(calls[1]!.pcm).toEqual(rest)
    calls[1]!.resolve(' and close it ')
    await expect(finished).resolves.toBe('open the door and close it')
    // One second ask a turn, whoever asks.
    expect(stream.again(10_000)).toBeUndefined()
    expect(calls).toHaveLength(2)
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=again kind=UPSTREAM_FAILED$/)])
    expect(lines).toContain('cable: voice rest again · transcript=12')
    expect(lines.join('\n')).not.toContain('door')
  })

  it('joins with no space in Japanese', async () => {
    const { finished, calls } = await emptyRest({ lang: 'ja' })
    await asked(calls)
    calls[1]!.resolve('閉めて')
    await expect(finished).resolves.toBe('open the door閉めて')
  })

  it('with speech the gate misses, short words between pauses, is asked again too (#6372)', async () => {
    const { stream, finished, calls, rest } = await emptyRest({ rest: spoken('a sentence with pauses', { rms: 2400, room: 110 }) })
    await asked(calls)
    expect(stream.level()).toMatchObject({ heard: false, speech: true })
    expect(calls[1]!.fallback).toBe(true)
    expect(calls[1]!.pcm).toEqual(rest)
    calls[1]!.resolve('and close it')
    await expect(finished).resolves.toBe('open the door and close it')
    expect(calls).toHaveLength(2)
  })

  it('with nobody speaking in it is not asked again', async () => {
    const { finished, calls } = await emptyRest({ rest: room(3) })
    await expect(finished).resolves.toBe('open the door')
    expect(calls).toHaveLength(1)
  })

  it('that finds no words, or fails, leaves the confirmed words', async () => {
    const none = await emptyRest()
    await asked(none.calls)
    none.calls[1]!.resolve('')
    await expect(none.finished).resolves.toBe('open the door')
    expect(none.calls).toHaveLength(2)
    const failed = await emptyRest()
    await asked(failed.calls)
    failed.calls[1]!.reject(new Error('boom secret'))
    await expect(failed.finished).resolves.toBe('open the door')
    expect(failed.lines).toContain('cable: voice rest again · failed')
    expect(failed.lines.join('\n')).not.toContain('secret')
  })

  it('that went up as it came, with no fallback offered, is not asked again: it would be the same request', async () => {
    const { finished, calls } = await emptyRest({ offered: false })
    await expect(finished).resolves.toBe('open the door')
    expect(calls).toHaveLength(1)
  })

  it('is asked again after a takeover that comes after the stop too', async () => {
    const { stream, peer, push, calls, heard, fire } = await setup()
    const p = await peer()
    p.ready()
    push(hum(10, 3000))
    p.partial('open the door', true, 0, 2)
    await heard(1)
    const finished = stream.finish()
    fire(2_500)
    calls[0]!.resolve('', true)
    await asked(calls)
    calls[1]!.resolve('and close it')
    await expect(finished).resolves.toBe('open the door and close it')
  })

  it('over 60 s, sent in parts, is not asked again', async () => {
    const { stream, peer, push, calls } = await setup()
    const p = await peer()
    p.ready()
    push(hum(72, 3000))
    p.partial('open the door', true, 0, 2)
    p.say({ type: 'error', code: 'UPSTREAM_FAILED' })
    await vi.waitFor(() => expect(p.types()).toEqual(['close']))
    const finished = stream.finish()
    calls[0]!.resolve('', true)
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    calls[1]!.resolve('', true)
    await expect(finished).resolves.toBe('open the door')
    expect(calls.map((c) => c.fallback)).toEqual([false, false])
  })

  it('has 15 s, then the confirmed words go', async () => {
    const { finished, calls, fire } = await emptyRest()
    await asked(calls)
    fire(15_000)
    await expect(finished).resolves.toBe('open the door')
    expect(calls[1]!.signal.aborted).toBe(true)
  })

  it('has only what is left of the 55 s from the stop, and is not asked past them', async () => {
    const late = await emptyRest({ uploadMs: 48_000 })
    await asked(late.calls)
    late.fire(7_000)
    await expect(late.finished).resolves.toBe('open the door')
    const over = await emptyRest({ uploadMs: 55_000 })
    await expect(over.finished).resolves.toBe('open the door')
    expect(over.calls).toHaveLength(1)
  })

  it('is called off by an abort, and answers nothing', async () => {
    const { stream, finished, calls, lines } = await emptyRest()
    await asked(calls)
    stream.abort()
    await expect(finished).rejects.toMatchObject({ name: 'AbortError' })
    expect(calls[1]!.signal.aborted).toBe(true)
    await vi.waitFor(() => expect(lines).toContain('cable: voice rest again · aborted'))
    // Gone before the empty answer is read: nothing more is asked.
    const early = await emptyRest()
    early.stream.abort()
    await expect(early.finished).rejects.toMatchObject({ name: 'AbortError' })
    expect(early.calls).toHaveLength(1)
  })
})

describe('VoiceStream: its line', () => {
  it('numbers only: open, first words, word lag, partials, final, end and kind; never the words', async () => {
    const { stream, peer, push, tick, heard, lines } = await setup()
    const p = await peer()
    push(hum(2, 3000))
    tick(140)
    p.ready()
    await vi.waitFor(() => expect(p.audio.length).toBeGreaterThan(0))
    tick(1_000)
    // Audio began at 1_000 on the stream's clock and waited 140 ms for it; a word that ends 0.8 s in, heard at 2_140: 340 ms late.
    p.partial('secret words', false, 0, 0.8)
    await heard(1)
    tick(1_000)
    p.partial('secret words here', true, 0, 1.5)
    await heard(2)
    const finished = stream.finish()
    tick(300)
    p.say({ type: 'done', text: 'secret words here', ms: 250 })
    await finished
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/^cable: voice stream open=140 trip=(?:-|\d+) first=1140 lag=640 partials=2 final=300 end=done kind=none$/)])
    expect(lines.join('\n')).not.toContain('secret')
  })

  it('one that was open before its sound came kept none of it waiting, and one that never got any says nothing', async () => {
    const { stream, peer, push, tick, lines } = await setup()
    const p = await peer()
    tick(800)
    p.ready()
    await vi.waitFor(() => expect(stream.soFar()).toBeDefined())
    expect(stream.waits).toBe(true)
    tick(3_000)
    push(hum(1, 3000))
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/^cable: voice stream open=0 /)])
    const unused = await setup()
    ;(await unused.peer()).ready()
    unused.stream.abort()
    expect(streamLine(unused.lines)).toEqual([])
  })
})
