import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { WebSocketServer, type RawData, type WebSocket as ServerSocket } from 'ws'

import { DeviceLine } from './deviceLine.js'
import { realTimer, VoiceSegments, type SegmentTimer, type SegmentTranscriber, type Transcription } from './voiceSegments.js'
import { partialView, VoiceStream, type PartialView } from './voiceStream.js'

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
async function fakeBackend(refusals: number[] = []) {
  const server = createServer()
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => [...protocols][0] ?? false })
  const peers: Peer[] = []
  const upgrades: Array<{ url: string; protocol: string }> = []
  server.on('upgrade', (req, socket, head) => {
    const protocol = String(req.headers['sec-websocket-protocol'] ?? '').split(',')[0]!.trim()
    upgrades.push({ url: req.url ?? '', protocol })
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
  return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/voice-stream-ws`, peers, upgrades }
}

interface Timeout { fire(): void; ms: number }
interface Call { pcm: Buffer; signal: AbortSignal; fallback: boolean; resolve(text: string, fallback?: boolean): void; reject(error: unknown): void }

/** A stream at 16 kHz in English unless told otherwise, against a fake backend; its timers fire when the test says, its
 *  clock moves when the test moves it, and its batch transcriber answers when the test settles `calls[i]`. */
async function setup(options: { lang?: string; refusals?: number[]; dialUrl?: string } = {}) {
  const backend = await fakeBackend(options.refusals)
  const tokens = vi.fn(async (opts?: { force?: boolean; failedToken?: string }) => opts?.force ? 'token-2' : 'token-1')
  const timeouts = new Set<Timeout>()
  const timer: SegmentTimer = {
    set: (fire, ms) => { const timeout = { fire, ms }; timeouts.add(timeout); return timeout },
    clear: (handle) => { timeouts.delete(handle as Timeout) },
  }
  let clock = 1_000
  const calls: Call[] = []
  const transcribe = vi.fn<SegmentTranscriber>((pcm, signal, opts) => new Promise<Transcription>((resolve, reject) => {
    calls.push({ pcm, signal, fallback: opts?.fallback === true, resolve: (text, fallback = false) => resolve({ transcript: text, fallback }), reject })
  }))
  const views: PartialView[] = []
  const lines: string[] = []
  const stream = new VoiceStream({
    rate: 16_000, lang: options.lang ?? 'en', timer, now: () => clock, transcribe,
    dial: { url: options.dialUrl ?? `${backend.url}?lang=${options.lang ?? 'en'}&sr=16000&autonomousEnv=prod`, token: tokens },
    onPartial: (view) => views.push(view), log: (line) => lines.push(line),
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
  return { backend, stream, tokens, calls, transcribe, views, lines, peer, fire, pending,
    tick: (ms: number) => { clock += ms }, push: (pcm: Buffer) => { for (const f of frames(pcm)) stream.push(f) } }
}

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

describe('VoiceStream: what the Pro is shown', () => {
  it('confirmed words, then the interim ones; one view per change, at most one per 200 ms', async () => {
    const { stream, peer, views, tick, fire, pending } = await setup()
    const p = await peer()
    p.ready()
    stream.push(Buffer.alloc(1024))
    p.partial('open a', false, 0, 0.6)
    await vi.waitFor(() => expect(views).toHaveLength(1))
    expect(views[0]).toEqual({ text: 'open a', stable: 0, cut: false, state: 'live' })
    tick(50)
    p.partial('open a new', false, 0, 0.9)
    p.partial('open a new pull request', true, 0, 1.4)
    await vi.waitFor(() => expect(pending(150)).toBe(true))
    expect(views).toHaveLength(1)
    tick(150)
    fire(150)
    expect(views).toEqual([views[0], { text: 'open a new pull request', stable: 23, cut: false, state: 'live' }])
    tick(500)
    p.partial('for the', false, 1.5, 2)
    await vi.waitFor(() => expect(views).toHaveLength(3))
    expect(views[2]).toEqual({ text: 'open a new pull request for the', stable: 23, cut: false, state: 'live' })
    // The same words again are no change.
    tick(500)
    p.partial('for the', false, 1.5, 2)
    p.partial('for', false, 1.5, 1.8)
    await vi.waitFor(() => expect(views).toHaveLength(4))
    tick(500)
    p.partial('for', false, 1.5, 1.8)
    await new Promise((resolve) => setImmediate(resolve))
    expect(views).toHaveLength(4)
  })

  it('confirmed words join with a space, and with none in Japanese', async () => {
    for (const [lang, want] of [['en', 'hello world'], ['ja', 'こんにちは世界']] as const) {
      const { peer, views, tick } = await setup({ lang })
      const p = await peer()
      p.ready()
      const [first, second] = lang === 'ja' ? ['こんにちは', '世界'] : ['hello', 'world']
      p.partial(first, true, 0, 1)
      await vi.waitFor(() => expect(views).toHaveLength(1))
      tick(1_000)
      p.partial(second, true, 1, 2)
      await vi.waitFor(() => expect(views).toHaveLength(2))
      expect(views[1]).toEqual({ text: want, stable: Buffer.byteLength(want), cut: false, state: 'live' })
    }
  })

  it('keeps showing words between voice.end and the final, and none after it', async () => {
    const { stream, peer, views, tick } = await setup()
    const p = await peer()
    p.ready()
    push1(stream)
    const finished = stream.finish()
    p.partial('almost there', false, 0, 0.5)
    await vi.waitFor(() => expect(views).toHaveLength(1))
    tick(100)
    p.partial('almost there now', true, 0, 0.8)
    p.say({ type: 'done', text: 'almost there now', ms: 120 })
    await expect(finished).resolves.toBe('almost there now')
    tick(1_000)
    expect(views).toHaveLength(1)
  })
})

/** One second of audio. */
function push1(stream: VoiceStream): void { for (const f of frames(hum(1, 3000))) stream.push(f) }

describe('partialView', () => {
  it('is NFC: decomposed Vietnamese comes out precomposed, and stable counts its bytes', () => {
    const view = partialView('Việt', 'Nam', ' ', 'live')
    expect(view.text).toBe('Việt Nam')
    expect(view.stable).toBe(Buffer.byteLength('Việt'))
  })

  it('cuts from the front at a word, to 400 UTF-8 bytes at most', () => {
    const words = Array.from({ length: 120 }, (_, i) => `word${i}`)
    const view = partialView(words.slice(0, 100).join(' '), words.slice(100).join(' '), ' ', 'live')
    expect(view.cut).toBe(true)
    expect(Buffer.byteLength(view.text)).toBeLessThanOrEqual(400)
    expect(Buffer.byteLength(view.text)).toBeGreaterThan(390)
    expect(view.text.endsWith('word119')).toBe(true)
    expect(words).toContain(view.text.split(' ')[0])
    const confirmed = view.text.slice(0, view.text.indexOf(' word100'))
    expect(view.stable).toBe(Buffer.byteLength(confirmed))
  })

  it('Vietnamese: the cut and the split fall between whole letters', () => {
    const said = Array.from({ length: 60 }, () => 'người Việt').join(' ')
    const view = partialView(said, 'đang nói', ' ', 'live')
    expect(view.cut).toBe(true)
    const bytes = Buffer.from(view.text)
    expect(bytes.length).toBeLessThanOrEqual(400)
    expect(bytes.toString('utf8')).toBe(view.text)
    expect(view.text.startsWith('người ') || view.text.startsWith('Việt ')).toBe(true)
    expect(bytes.subarray(0, view.stable).toString('utf8').endsWith('Việt')).toBe(true)
    expect(bytes.subarray(view.stable).toString('utf8')).toBe(' đang nói')
  })

  it('emoji: never half of one, and a run with no space is cut at a character', () => {
    const view = partialView('🎉'.repeat(150), '', '', 'live')
    expect(view.cut).toBe(true)
    expect(view.text).toBe('🎉'.repeat(100))
    expect(view.stable).toBe(400)
    // The next space is far past the cut: a character's start, not a jump to it.
    const mixed = partialView(`a ${'🎉'.repeat(99)}x`, 'yes', ' ', 'live')
    expect(mixed.text).toBe(`${'🎉'.repeat(98)}x yes`)
    expect(mixed.stable).toBe(Buffer.byteLength(`${'🎉'.repeat(98)}x`))
  })

  it('Japanese with a late space: cut at a character, never down to the word after it', () => {
    const view = partialView('日本語'.repeat(45), 'ok', ' ', 'live')
    expect(view.cut).toBe(true)
    expect(view.text).toBe(`${'日本語'.repeat(45).slice(3)} ok`)
    expect(Buffer.byteLength(view.text)).toBe(399)
    expect(view.stable).toBe(Buffer.byteLength('日本語'.repeat(45).slice(3)))
  })

  it('NFC across the join: a combining mark that opens the interim words joins the confirmed letter, which turns grey', () => {
    const view = partialView('cafe', '\u0301 ok', '', 'live')
    expect(view.text).toBe('café ok')
    expect(view.stable).toBe(3)
  })

  it('a short text is whole, and says so', () => {
    expect(partialView('', '', ' ', 'batch')).toEqual({ text: '', stable: 0, cut: false, state: 'batch' })
    expect(partialView('', 'hi', ' ', 'live')).toEqual({ text: 'hi', stable: 0, cut: false, state: 'live' })
  })
})

// Design §5.4, one test a row: every turn still gets its text, each second is paid once.
describe('VoiceStream: when the stream fails', () => {
  it('an upgrade refused (503): the batch path at once, on the whole clip so far and the chunks after it', async () => {
    const { stream, backend, push, calls, views, lines } = await setup({ refusals: [503] })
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
    expect(views).toEqual([])
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/^cable: voice stream open=- first=- lag=- partials=0 shown=0 final=\d+ end=batch kind=http503$/)])
  })

  it('an upgrade that does not open in 3 s: the batch path on the whole clip', async () => {
    const server = createServer()
    // Takes the connection and never answers it.
    server.on('upgrade', () => undefined)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    onTestFinished(() => { server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())) })
    const { stream, push, calls, fire, lines } = await setup({ dialUrl: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/x` })
    push(hum(1, 3000))
    fire(3_000)
    const finished = stream.finish()
    expect(calls[0]!.pcm).toEqual(hum(1, 3000))
    calls[0]!.resolve('words')
    await expect(finished).resolves.toBe('words')
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=batch kind=open_timeout$/)])
  })

  it('a drop mid-turn: confirmed words stay, the audio after them and the later chunks go to the batch path', async () => {
    const { stream, peer, push, calls, views, tick, lines } = await setup()
    const p = await peer()
    p.ready()
    push(hum(2, 3000))
    p.partial('open the door', true, 0, 1.25)
    await vi.waitFor(() => expect(views).toHaveLength(1))
    tick(1_000)
    p.partial('and', false, 1.3, 1.5)
    await vi.waitFor(() => expect(views).toHaveLength(2))
    tick(1_000)
    p.ws.terminate()
    await vi.waitFor(() => expect(views).toHaveLength(3))
    expect(views[2]).toEqual({ text: 'open the door and', stable: 13, cut: false, state: 'batch' })
    push(hum(1, 2000))
    const finished = stream.finish()
    expect(calls).toHaveLength(1)
    // 1.25 s in: 20_000 samples, 40_000 bytes.
    expect(calls[0]!.pcm).toEqual(Buffer.concat([hum(2, 3000).subarray(40_000), hum(1, 2000)]))
    calls[0]!.resolve('and close it')
    await expect(finished).resolves.toBe('open the door and close it')
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ partials=2 shown=3 final=\d+ end=batch kind=dropped$/)])
  })

  // VOICE_QUOTA_UNAVAILABLE too: the batch route reads the quota on its own, and only a spent day skips it (design §5.4).
  it.each(['UPSTREAM_FAILED', 'UPSTREAM_SLOW', 'TOO_LONG', 'BAD_AUDIO', 'VOICE_QUOTA_UNAVAILABLE', 'SOMETHING_NEW'])('an error frame %s: close first, later frames ignored, the batch path from the last confirmed word', async (code) => {
    const { stream, peer, push, calls, views, tick, lines } = await setup()
    const p = await peer()
    p.ready()
    push(hum(3, 3000))
    p.partial('one two', true, 0, 2)
    await vi.waitFor(() => expect(views).toHaveLength(1))
    tick(1_000)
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
    expect(views.map((v) => v.state)).toEqual(['live', 'batch'])
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(new RegExp(` end=batch kind=${code === 'SOMETHING_NEW' ? 'unknown' : code}$`))])
  })

  it('no done 2.5 s after the end: close, the batch path from the last confirmed word, a late done ignored', async () => {
    const { stream, peer, push, calls, fire, tick, views, lines } = await setup()
    const p = await peer()
    p.ready()
    push(hum(2, 3000))
    p.partial('hello', true, 0, 0.5)
    await vi.waitFor(() => expect(views).toHaveLength(1))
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

  it('a clip over 60 s with a whole empty done is not sent again', async () => {
    const { stream, peer, calls } = await setup()
    const p = await peer()
    p.ready()
    const second = hum(1, 3000)
    for (let i = 0; i < 61; i++) for (const f of frames(second, 8_000)) stream.push(f)
    const finished = stream.finish()
    await vi.waitFor(() => expect(p.types()).toEqual(['finalize']))
    p.say({ type: 'done', text: '', ms: 100 })
    await expect(finished).resolves.toBe('')
    expect(stream.again(10_000)).toBeUndefined()
    expect(calls).toEqual([])
  })

  it.each([
    ['DAILY_VOICE_LIMIT_REACHED', 'quota'],
  ] as const)('%s: the turn ends in today\'s words at the end, with no batch path', async (code, kind) => {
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

  it('a 429 at the upgrade is the rate limit: today\'s words at the end, no batch path', async () => {
    const { stream, backend, push, calls, lines } = await setup({ refusals: [429] })
    await vi.waitFor(() => expect(backend.upgrades).toHaveLength(1))
    push(hum(1, 3000))
    // Whether the refusal has come yet or not: the end waits for it.
    const finished = stream.finish()
    await expect(finished).rejects.toMatchObject({ kind: 'quota' })
    expect(calls).toEqual([])
    stream.abort()
    expect(streamLine(lines)).toEqual([expect.stringMatching(/ end=error kind=http429$/)])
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
      rate: 16_000, lang: 'en', timer: realTimer, transcribe: async (pcm) => { calls.push(pcm); return { transcript: 'words', fallback: false } },
      dial: { url: backend.url, token: async () => 'not a token\n' }, onPartial: () => undefined, log: (line) => lines.push(line),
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
    expect(pending(3_000)).toBe(true)
    const finished = stream.finish()
    expect(pending(2_500)).toBe(true)
    stream.abort()
    await expect(finished).rejects.toMatchObject({ name: 'AbortError' })
    expect(pending(3_000)).toBe(false)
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

describe('VoiceStream: its line', () => {
  it('numbers only: open, first words, word lag, partials, shown, final, end and kind; never the words', async () => {
    const { stream, peer, push, tick, views, lines } = await setup()
    const p = await peer()
    tick(140)
    p.ready()
    push(hum(2, 3000))
    await vi.waitFor(() => expect(p.audio.length).toBeGreaterThan(0))
    tick(1_000)
    // Audio began at 1_140 on the stream's clock; a word that ends 0.8 s in, shown at 2_140: 200 ms late.
    p.partial('secret words', false, 0, 0.8)
    await vi.waitFor(() => expect(views).toHaveLength(1))
    tick(1_000)
    p.partial('secret words here', true, 0, 1.5)
    await vi.waitFor(() => expect(views).toHaveLength(2))
    const finished = stream.finish()
    tick(300)
    p.say({ type: 'done', text: 'secret words here', ms: 250 })
    await finished
    stream.abort()
    expect(streamLine(lines)).toEqual(['cable: voice stream open=140 first=1000 lag=500 partials=2 shown=2 final=300 end=done kind=none'])
    expect(lines.join('\n')).not.toContain('secret')
  })
})
