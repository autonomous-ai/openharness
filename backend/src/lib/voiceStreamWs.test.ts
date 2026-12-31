// /api/voice-stream-ws (#5666): the daemon's streaming speech socket, relayed to Deepgram's live API.
//
// End to end over real sockets: a real `ws` client stands for the daemon, a local `ws` server for Deepgram
// (deepgramLive.test-support.ts). Pinned here: who may open a stream and what it costs before anything is spent, the
// relay's frames, each bound, the audio a stream is charged (all of it on a whole `done`, else up to its last confirmed
// word) settled once on every end, and that no transcript reaches a log.
import http from 'node:http'
import net from 'node:net'
import type { Duplex } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { WebSocket } from 'ws'
import { FakeDeepgram, waiter } from './deepgramLive.test-support.js'

const m = vi.hoisted(() => ({
  auth: vi.fn(), snapshot: vi.fn(), reserve: vi.fn(), commit: vi.fn(), release: vi.fn(), record: vi.fn(),
  transcribe: vi.fn(),
  info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}))
vi.mock('./ssoAuth.js', async (original) => ({ ...await original<typeof import('./ssoAuth.js')>(), authenticateAccessToken: m.auth }))
vi.mock('./voiceQuota.js', async (original) => ({
  ...await original<typeof import('./voiceQuota.js')>(),
  voiceQuotaService: { snapshotForUser: m.snapshot, reserveForUser: m.reserve, commit: m.commit, release: m.release },
}))
vi.mock('./deepgramWav.js', async (original) => ({ ...await original<typeof import('./deepgramWav.js')>(), transcribeWavWithDeepgram: m.transcribe }))
vi.mock('./productUsage.js', () => ({ recordVoiceUsage: m.record }))
vi.mock('../utils/logger.js', () => ({ logger: { info: m.info, warn: m.warn, error: m.error, debug: vi.fn() } }))

import { createVoiceStreamUpgrade, STREAM_IDLE_MS, STREAM_MAX_AUDIO_MS, STREAM_MAX_OPEN_MS, type VoiceStreamOptions } from './voiceStreamWs.js'
import { FINALIZE_TIMEOUT_MS } from './deepgramLive.js'
import { SsoAuthError } from './ssoAuth.js'
import { PENDING_RESERVATION_MS, VoiceQuotaExceededError, type VoiceQuotaSnapshot } from './voiceQuota.js'
import { useSharedVoiceSlots } from './voiceSlots.js'
import { FakeSlotStore } from './voiceSlots.test-support.js'
import { voiceIncrements } from './voiceUsage.js'
import { useSharedRateCounter } from './rateLimit.js'
import type { WavHeard } from './deepgramWav.js'
import { wavFile } from './wav.test-support.js'
import { voiceRoutes, VOICE_STT_PATH } from '../routes/voice.js'
import { drainAllSockets } from './wsServer.js'

const USER = { sub: 'ken', email: 'ken@example.com', autonomousEnv: 'prod' as const, role: 'user' }
const RESET_AT = '2026-12-19T00:00:00.000Z'
const quota = (remainingSeconds: number | null): VoiceQuotaSnapshot => ({
  machineId: 'user:ken', dayKey: '2026-12-18', limitSeconds: remainingSeconds === null ? 0 : 7200,
  usedSeconds: 0, remainingSeconds, resetAt: RESET_AT,
})
/** 16 kHz mono 16-bit: 32 bytes a millisecond. */
const pcm = (ms: number, sr = 16000) => Buffer.alloc((ms * sr * 2) / 1000, 1)
/** Words no log may carry. */
const WORDS = 'open a pull request for the login page'

type Frame = { type: string; [key: string]: unknown }

/** The daemon's side: every frame it got, how its socket ended, and a wait on either. */
class Daemon {
  readonly frames: Frame[] = []
  closeCode: number | undefined
  refusal: string | undefined
  private readonly w = waiter()
  readonly ws: WebSocket
  constructor(url: string, token: string | null = 'tok') {
    this.ws = new WebSocket(url, token ? [token] : [])
    this.ws.on('open', () => this.w.wake())
    this.ws.on('message', (raw) => { this.frames.push(JSON.parse(raw.toString()) as Frame); this.w.wake() })
    this.ws.on('error', (err) => { this.refusal = err.message; this.w.wake() })
    this.ws.on('close', (code) => { this.closeCode = code; this.w.wake() })
  }
  until(check: () => boolean): Promise<void> { return this.w.until(check) }
  async frame(type: string): Promise<Frame> {
    await this.until(() => this.frames.some((f) => f.type === type))
    return this.frames.find((f) => f.type === type)!
  }
  async ended(): Promise<number> { await this.until(() => this.closeCode !== undefined); return this.closeCode! }
  async refused(): Promise<string> {
    await this.until(() => this.refusal !== undefined && this.closeCode !== undefined)
    return this.refusal!
  }
  text(frame: object): void { this.ws.send(JSON.stringify(frame)) }
}

let fake: FakeDeepgram
const backends: http.Server[] = []
const deepgramUrl = vi.fn<(p: { lang: string; sr: number }) => string>()

/** The backend's side of the last upgrade. */
let upgraded: Duplex

async function start(opts: Partial<VoiceStreamOptions> = {}): Promise<string> {
  const handle = createVoiceStreamUpgrade({ apiKey: 'dg-key', deepgramUrl, ...opts })
  const backend = http.createServer()
  backends.push(backend)
  backend.on('upgrade', (req, socket, head) => { upgraded = socket; handle(req, socket, head) })
  await new Promise<void>((resolve) => backend.listen(0, '127.0.0.1', resolve))
  return `ws://127.0.0.1:${(backend.address() as net.AddressInfo).port}/api/voice-stream-ws`
}

/** A stream through to `ready`, its Deepgram connected. */
async function ready(query = 'lang=en&sr=16000') {
  const url = await start()
  const daemon = new Daemon(`${url}?${query}`)
  await daemon.frame('ready')
  await fake.until(() => fake.peer !== undefined)
  return daemon
}

/** Sends [ms] of audio in 500 ms chunks, each once Deepgram has the one before. */
async function speakMs(daemon: Daemon, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 500) await speak(daemon, pcm(Math.min(500, ms - t)))
}

/** Sends [chunk] and waits until Deepgram has it. */
async function speak(daemon: Daemon, chunk: Buffer): Promise<void> {
  const before = fake.frames.length
  daemon.ws.send(chunk)
  await fake.until(() => fake.frames.length > before)
}

/** The account's day, as lib/voiceQuota.ts keeps it: a pending reservation counts against it until it is released. */
const bucket = { limitMs: Infinity, usedMs: 0, rows: new Map<string, { ms: number; status: 'pending' | 'committed' | 'released' }>() }
function fakeQuota(): void {
  bucket.limitMs = Infinity; bucket.usedMs = 0; bucket.rows.clear()
  m.reserve.mockImplementation(async (_user: string, _env: string, id: string, ms: number) => {
    const rounded = Math.max(1, Math.ceil(ms))
    if (bucket.usedMs + rounded > bucket.limitMs) throw new VoiceQuotaExceededError(quota(0))
    const usedMsBefore = bucket.usedMs
    bucket.usedMs += rounded
    bucket.rows.set(id, { ms: rounded, status: 'pending' })
    return { state: 'reserved', usedMsBefore, snapshot: quota(1) }
  })
  m.commit.mockImplementation(async (id: string) => {
    const row = bucket.rows.get(id)
    if (row?.status === 'pending') row.status = 'committed'
  })
  m.release.mockImplementation(async (id: string) => {
    const row = bucket.rows.get(id)
    if (row?.status !== 'pending') return false
    row.status = 'released'
    bucket.usedMs -= row.ms
    return true
  })
}
/** One stream's reservations by their slice (`0`, `1`, … or `r`), as `<status> <ms>`. */
const rows = () => Object.fromEntries([...bucket.rows].map(([id, r]) => [id.split('-').pop()!, `${r.status} ${r.ms}`]))
const committedMs = () => [...bucket.rows.values()].filter((r) => r.status === 'committed').reduce((n, r) => n + r.ms, 0)

const streamLines = () => m.info.mock.calls.filter((c) => c[0] === 'voice-stream').map((c) => c[1] as Record<string, unknown>)
const allLogged = () => [...m.info.mock.calls, ...m.warn.mock.calls, ...m.error.mock.calls]

beforeEach(async () => {
  // Date too, pinned: every stream of a test opens within one minute of one day.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(new Date('2026-12-18T12:00:30.000Z'))
  vi.resetAllMocks()
  fake = await FakeDeepgram.start()
  deepgramUrl.mockImplementation(() => fake.url)
  m.auth.mockResolvedValue(USER)
  m.snapshot.mockResolvedValue(quota(7200))
  fakeQuota()
  m.record.mockResolvedValue(undefined)
})
afterEach(async () => {
  vi.useRealTimers()
  useSharedRateCounter(null)
  useSharedVoiceSlots(null)
  await fake.close()
  for (const backend of backends.splice(0)) {
    backend.closeAllConnections()
    await new Promise<void>((resolve) => backend.close(() => resolve()))
  }
})

describe('refusals before the upgrade', () => {
  it('answers 401 with no token, and with a token that does not authenticate', async () => {
    const url = await start()
    expect(await new Daemon(url, null).refused()).toContain('401')
    m.auth.mockRejectedValueOnce(new SsoAuthError('Invalid or expired SSO access token', 'INVALID_TOKEN'))
    expect(await new Daemon(url).refused()).toContain('401')
    expect(m.auth).toHaveBeenCalledTimes(1)
    expect(fake.peer).toBeUndefined()
  })

  it('signs in as a daemon in the environment it names, and answers the wrong environment 403', async () => {
    const url = await start()
    m.auth.mockRejectedValueOnce(new SsoAuthError('wrong environment', 'AUTONOMOUS_ENV_MISMATCH'))
    expect(await new Daemon(`${url}?autonomousEnv=stag`).refused()).toContain('403')
    expect(m.auth).toHaveBeenCalledWith('tok', 'stag', { allowHarnessSession: 'computer' })
  })

  it('serves an 11th stream within a minute, after 6 posts to /api/voice/stt by the same account', async () => {
    // Redis's part, so a count the posts and the streams shared would be seen across both.
    const counts = new Map<string, number>()
    useSharedRateCounter(async (entries) => entries.map(({ key }) => {
      counts.set(key, (counts.get(key) ?? 0) + 1)
      return counts.get(key)!
    }))
    m.transcribe.mockResolvedValue({ transcript: 'hello', unsure: [] })
    const app = Fastify()
    app.addHook('onRequest', async (req) => { req.user = USER })
    await app.register(voiceRoutes)
    const body = Buffer.concat([
      Buffer.from('--b\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n'),
      wavFile(),
      Buffer.from('\r\n--b--\r\n'),
    ])
    try {
      for (let i = 0; i < 6; i++) {
        const res = await app.inject({ method: 'POST', url: VOICE_STT_PATH, payload: body, headers: { 'content-type': 'multipart/form-data; boundary=b' } })
        expect(res.statusCode).toBe(200)
      }
    } finally {
      await app.close()
    }
    const url = await start()
    for (let i = 1; i <= 11; i++) {
      const daemon = new Daemon(url)
      await daemon.until(() => daemon.frames.length > 0 || daemon.refusal !== undefined)
      expect(daemon.refusal, `stream ${i}`).toBeUndefined()
      expect(daemon.frames[0].type).toBe('ready')
      daemon.text({ type: 'close' })
      await daemon.ended()
    }
  })

  it('refuses an account with no voice left today: DAILY_VOICE_LIMIT_REACHED with resetAt, before Deepgram', async () => {
    m.snapshot.mockResolvedValue(quota(0))
    const url = await start()
    const daemon = new Daemon(url)
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'DAILY_VOICE_LIMIT_REACHED', resetAt: RESET_AT })
    expect(await daemon.ended()).toBe(1000)
    expect(m.snapshot).toHaveBeenCalledWith('ken', 'prod')
    expect(deepgramUrl).not.toHaveBeenCalled()
    expect(daemon.frames.map((f) => f.type)).toEqual(['error'])
  })

  it('refuses a day with less than a slice left as a spent one, and opens on a whole slice or no limit', async () => {
    const url = await start()
    m.snapshot.mockResolvedValue(quota(9))
    const refused = new Daemon(url)
    await refused.until(() => refused.frames.length > 0)
    expect(refused.frames).toEqual([{ type: 'error', code: 'DAILY_VOICE_LIMIT_REACHED', resetAt: RESET_AT }])
    expect(await refused.ended()).toBe(1000)
    expect(deepgramUrl).not.toHaveBeenCalled()
    for (const left of [10, null]) {
      m.snapshot.mockResolvedValue(quota(left))
      const opened = new Daemon(url)
      await opened.until(() => opened.frames.length > 0)
      expect(opened.frames[0].type, `${left} s left`).toBe('ready')
    }
  })

  it('refuses with VOICE_QUOTA_UNAVAILABLE when the quota cannot be read, before Deepgram', async () => {
    m.snapshot.mockRejectedValue(new Error('mongo down'))
    const url = await start()
    const daemon = new Daemon(url)
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'VOICE_QUOTA_UNAVAILABLE' })
    expect(await daemon.ended()).toBe(1000)
    expect(deepgramUrl).not.toHaveBeenCalled()
  })

  it('without DEEPGRAM_API_KEY says so once at start and answers 503', async () => {
    const url = await start({ apiKey: undefined })
    expect(m.info.mock.calls.filter((c) => c[0] === 'voice stream off: no DEEPGRAM_API_KEY')).toHaveLength(1)
    expect(await new Daemon(url).refused()).toContain('503')
    expect(await new Daemon(url).refused()).toContain('503')
    expect(m.info.mock.calls.filter((c) => c[0] === 'voice stream off: no DEEPGRAM_API_KEY')).toHaveLength(1)
    expect(m.auth).not.toHaveBeenCalled()
  })
})

describe('the relay', () => {
  it('ready, partials, then on finalize done with the joined final text, and Deepgram finalized and closed', async () => {
    const daemon = await ready('lang=vi&sr=16000')
    expect(daemon.frames[0]).toEqual({ type: 'ready', model: 'nova-3' })
    expect(deepgramUrl).toHaveBeenCalledWith({ lang: 'vi', sr: 16000 })
    const chunk = pcm(32)
    await speak(daemon, chunk)
    expect(fake.frames.at(-1)).toEqual({ binary: true, data: chunk })
    fake.results({ text: 'open a', start: 0, duration: 0.5 })
    fake.results({ text: 'open a pull', isFinal: true, start: 0, duration: 0.9 })
    await daemon.until(() => daemon.frames.length === 3)
    expect(daemon.frames.slice(1)).toEqual([
      { type: 'partial', text: 'open a', final: false, start: 0, end: 0.5 },
      { type: 'partial', text: 'open a pull', final: true, start: 0, end: 0.9 },
    ])
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    expect(fake.texts()).toEqual([{ type: 'Finalize' }])
    fake.results({ text: 'request', isFinal: true, fromFinalize: true, start: 0.9, duration: 0.4 })
    const done = await daemon.frame('done')
    expect(done).toEqual({ type: 'done', text: 'open a pull request', ms: expect.any(Number) })
    expect(await daemon.ended()).toBe(1000)
    await fake.until(() => fake.closed)
    expect(fake.texts()).toEqual([{ type: 'Finalize' }, { type: 'CloseStream' }])
  })

  it('clamps the sample rate as the device socket does, and takes an unknown language as en', async () => {
    await ready('lang=xx&sr=96000')
    expect(deepgramUrl).toHaveBeenCalledWith({ lang: 'en', sr: 48000 })
  })

  it('close from the daemon before any confirmed word closes Deepgram and charges nothing', async () => {
    const daemon = await ready()
    await speak(daemon, pcm(32))
    daemon.text({ type: 'close' })
    expect(await daemon.ended()).toBe(1000)
    await fake.until(() => fake.closed)
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'closed', audioMs: 32 })]))
    expect(rows()).toEqual({ 0: 'released 10000' })
    expect(m.record).not.toHaveBeenCalled()
  })

  it('closes a stream 15 s without audio, with TOO_LONG', async () => {
    const daemon = await ready()
    await speak(daemon, pcm(32))
    vi.advanceTimersByTime(STREAM_IDLE_MS - 1)
    expect(daemon.frames.map((f) => f.type)).toEqual(['ready'])
    await speak(daemon, pcm(32))
    vi.advanceTimersByTime(STREAM_IDLE_MS - 1)
    expect(daemon.frames.map((f) => f.type)).toEqual(['ready'])
    vi.advanceTimersByTime(1)
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'TOO_LONG' })
    expect(await daemon.ended()).toBe(1000)
    await fake.until(() => fake.closed)
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'idle', code: 'TOO_LONG' })]))
    expect(committedMs()).toBe(0)
  })

  it('stops a stream past 615 s of audio with TOO_LONG', async () => {
    m.snapshot.mockResolvedValue(quota(null))
    // 8 kHz, so 615 s is 9.8 MB: 16 KB chunks of 1,024 ms.
    const daemon = await ready('lang=en&sr=8000')
    const chunk = pcm(1024, 8000)
    for (let ms = 0; ms + 1024 <= 615_000; ms += 1024) await speak(daemon, chunk)
    expect(daemon.frames.map((f) => f.type)).toEqual(['ready'])
    daemon.ws.send(chunk)
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'TOO_LONG' })
    expect(await daemon.ended()).toBe(1000)
    await vi.waitFor(() => expect(streamLines()).toHaveLength(1))
    expect(Object.keys(rows())).toHaveLength(62)
    expect(committedMs()).toBe(0)
  })

  it('closes a frame over 16 KB (1009), logged as BAD_AUDIO', async () => {
    const daemon = await ready()
    daemon.ws.send(Buffer.alloc(16 * 1024 + 1))
    expect(await daemon.ended()).toBe(1009)
    await fake.until(() => fake.closed)
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'error', code: 'BAD_AUDIO' })]))
    expect(m.reserve).not.toHaveBeenCalled()
  })

  it('logs any other socket error of the daemon\'s as dropped', async () => {
    const daemon = await ready()
    // A frame with a reserved opcode (3), masked and empty: not valid WebSocket.
    ;(daemon.ws as unknown as { _socket: net.Socket })._socket.write(Buffer.from([0x83, 0x80, 0, 0, 0, 0]))
    await daemon.ended()
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'dropped' })]))
    expect(streamLines()[0].code).toBeUndefined()
  })

  it('answers BAD_AUDIO to a frame it does not know, and to audio before ready', async () => {
    const daemon = await ready()
    daemon.text({ type: 'shout' })
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'BAD_AUDIO' })
    expect(await daemon.ended()).toBe(1000)

    // A Deepgram that never opens: audio sent meanwhile is before ready.
    // Reads the upgrade and never answers it. Reading is what lets it see the backend hang up.
    const silent = net.createServer((socket) => socket.resume())
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    deepgramUrl.mockImplementation(() => `ws://127.0.0.1:${(silent.address() as net.AddressInfo).port}/`)
    const early = new Daemon(await start())
    await early.until(() => early.ws.readyState === WebSocket.OPEN)
    early.ws.send(pcm(32))
    expect(await early.frame('error')).toEqual({ type: 'error', code: 'BAD_AUDIO' })
    await early.ended()
    await new Promise<void>((resolve) => silent.close(() => resolve()))
  })

  it('passes Deepgram\'s failure on as UPSTREAM_FAILED, charging only the confirmed audio', async () => {
    const daemon = await ready()
    await speakMs(daemon, 1_500)
    fake.results({ text: 'open a', isFinal: true, start: 0, duration: 1 })
    await daemon.frame('partial')
    fake.peer!.terminate()
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'UPSTREAM_FAILED' })
    expect(await daemon.ended()).toBe(1000)
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'error', code: 'UPSTREAM_FAILED' })]))
    expect(rows()).toEqual({ 0: 'released 10000', r: 'committed 1000' })
  })

  it('ends a stream Deepgram stops answering as UPSTREAM_SLOW, charging only the confirmed audio (#6077)', async () => {
    const daemon = await ready()
    await speakMs(daemon, 1_000)
    fake.results({ text: 'open a', isFinal: true, start: 0, duration: 1 })
    await daemon.frame('partial')
    await speakMs(daemon, 4_000)
    vi.advanceTimersByTime(4_000)
    expect(m.warn).toHaveBeenCalledWith('voice-stream: deepgram failed', { user: 'ken', code: 'UPSTREAM_SLOW', detail: 'silent' })
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'UPSTREAM_SLOW' })
    expect(await daemon.ended()).toBe(1000)
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'error', code: 'UPSTREAM_SLOW', audioMs: 5_000 })]))
    expect(rows()).toEqual({ 0: 'released 10000', r: 'committed 1000' })
  })

  it('a finalize Deepgram does not answer in 2 s ends in a partial done, charging only the confirmed audio', async () => {
    const daemon = await ready()
    await speakMs(daemon, 1_500)
    fake.results({ text: 'open a', isFinal: true, start: 0, duration: 1 })
    await daemon.frame('partial')
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    vi.advanceTimersByTime(2_000)
    expect(await daemon.frame('done')).toEqual({ type: 'done', text: 'open a', ms: expect.any(Number), partial: true })
    expect(await daemon.ended()).toBe(1000)
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'partial' })]))
    expect(rows()).toEqual({ 0: 'released 10000', r: 'committed 1000' })
    expect(m.record).toHaveBeenCalledWith('ken', expect.any(Date), voiceIncrements('dial', 0, 1000, 0))
  })

  it('words that come after a short finalize are heard, in the done and paid once (#6305)', async () => {
    const daemon = await ready()
    await speakMs(daemon, 12_000)
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: 'open a', isFinal: true, fromFinalize: true, start: 0, duration: 10.5 })
    await fake.until(() => fake.texts().length === 2)
    fake.results({ text: 'pull request', isFinal: true, start: 10.5, duration: 1.5 })
    expect(await daemon.frame('done')).toEqual({ type: 'done', text: 'open a pull request', ms: expect.any(Number) })
    expect(await daemon.ended()).toBe(1000)
    expect(daemon.frames.filter((f) => f.type === 'partial').map((f) => [f.text, f.end])).toEqual([['open a', 10.5], ['pull request', 12]])
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'done', unpaidMs: 0, flushed: true })]))
    expect(committedMs()).toBe(12_000)
  })

  it('a short finalize whose rest never comes is a partial done, paid up to its last word (#6305)', async () => {
    const daemon = await ready()
    await speakMs(daemon, 12_000)
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: 'open a', isFinal: true, fromFinalize: true, start: 0, duration: 10.5 })
    await fake.until(() => fake.texts().length === 2)
    fake.peer!.close()
    expect(await daemon.frame('done')).toEqual({ type: 'done', text: 'open a', ms: expect.any(Number), partial: true })
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'partial', flushed: true })]))
    expect(committedMs()).toBe(10_500)
  })

  it('a daemon that leaves while the rest is awaited pays up to the last word (#6305)', async () => {
    const daemon = await ready()
    await speakMs(daemon, 12_000)
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: 'open a', isFinal: true, fromFinalize: true, start: 0, duration: 10.5 })
    await fake.until(() => fake.texts().length === 2)
    daemon.text({ type: 'close' })
    expect(await daemon.ended()).toBe(1000)
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'closed' })]))
    expect(committedMs()).toBe(10_500)
  })

  it('a whole done pays all its audio, also what is past its last word', async () => {
    const daemon = await ready()
    await speakMs(daemon, 12_000)
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: 'open a', isFinal: true, fromFinalize: true, start: 0, duration: 11.95 })
    expect(await daemon.frame('done')).toEqual({ type: 'done', text: 'open a', ms: expect.any(Number) })
    await vi.waitFor(() => expect(streamLines()).toHaveLength(1))
    expect(streamLines()[0]).not.toHaveProperty('flushed')
    expect(committedMs()).toBe(12_000)
  })
})

describe('metering', () => {
  const settled = () => vi.waitFor(() => expect(streamLines()).toHaveLength(1))

  async function finalized(daemon: Daemon, text: string) {
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text, isFinal: true, fromFinalize: true })
    const done = await daemon.frame('done')
    await daemon.ended()
    await settled()
    return done
  }

  it('reserves a 10 s slice as the audio enters it, held pending while the stream runs, settled at its end', async () => {
    const daemon = await ready()
    await speak(daemon, pcm(32))
    await vi.waitFor(() => expect(rows()).toEqual({ 0: 'pending 10000' }))
    await speakMs(daemon, 10_000)
    await vi.waitFor(() => expect(rows()).toEqual({ 0: 'pending 10000', 1: 'pending 10000' }))
    expect(m.reserve.mock.calls.map((c) => c.slice(0, 2).concat(c[3]))).toEqual([['ken', 'prod', 10_000], ['ken', 'prod', 10_000]])
    expect(m.reserve.mock.calls[0][2]).toMatch(/^stream-[0-9a-f-]{36}-0$/)
    expect(m.commit).not.toHaveBeenCalled()
    await finalized(daemon, WORDS)
    // A whole done: all 10,032 ms. Slice 0 is inside it, slice 1 straddles its end and becomes the exact rest.
    expect(rows()).toEqual({ 0: 'committed 10000', 1: 'released 10000', r: 'committed 32' })
    expect(committedMs()).toBe(10_032)
  })

  it('charges a whole done its exact audio, then the dial\'s usage once', async () => {
    const daemon = await ready()
    await speak(daemon, pcm(64))
    const done = await finalized(daemon, WORDS)
    expect(rows()).toEqual({ 0: 'released 10000', r: 'committed 64' })
    expect(m.record).toHaveBeenCalledTimes(1)
    expect(m.record).toHaveBeenCalledWith('ken', expect.any(Date), voiceIncrements('dial', 0, 64, done.ms as number))
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'done' })])
  })

  // #5723: the phone streams too, and counts as its batch posts do; the released daemon sends no surface.
  for (const [query, surface] of [['surface=rest', 'rest'], ['', 'dial'], ['surface=bogus', 'dial'], ['surface=dial', 'dial']] as const) {
    it(`counts a stream ${query ? `with ${query}` : 'with no surface'} as ${surface}`, async () => {
      const daemon = await ready(`lang=en&sr=16000${query ? `&${query}` : ''}`)
      await speak(daemon, pcm(64))
      const done = await finalized(daemon, WORDS)
      expect(m.record).toHaveBeenCalledTimes(1)
      expect(m.record).toHaveBeenCalledWith('ken', expect.any(Date), voiceIncrements(surface, 0, 64, done.ms as number))
    })
  }

  it('charges an empty whole done too, as the clip route does', async () => {
    const daemon = await ready()
    await speak(daemon, pcm(64))
    expect(await finalized(daemon, '')).toEqual({ type: 'done', text: '', ms: expect.any(Number) })
    expect(committedMs()).toBe(64)
  })

  for (const [how, leave] of [
    ['closes', (d: Daemon) => d.text({ type: 'close' })],
    ['sends a frame it does not know', (d: Daemon) => d.text({ type: 'shout' })],
    ['drops its socket', (d: Daemon) => d.ws.terminate()],
  ] as const) {
    it(`a daemon that takes the confirmed words and ${how} pays up to the last one's end`, async () => {
      const daemon = await ready()
      await speakMs(daemon, 12_000)
      fake.results({ text: 'open a pull', isFinal: true, start: 0, duration: 4 })
      fake.results({ text: 'request', isFinal: true, start: 4, duration: 7.5 })
      fake.results({ text: 'for the', start: 11.5, duration: 0.5 })
      await daemon.until(() => daemon.frames.filter((f) => f.type === 'partial').length === 3)
      await vi.waitFor(() => expect(Object.keys(rows())).toHaveLength(2))
      leave(daemon)
      await daemon.ended()
      await settled()
      expect(rows()).toEqual({ 0: 'committed 10000', 1: 'released 10000', r: 'committed 1500' })
      expect(m.record).toHaveBeenCalledTimes(1)
      expect(m.record).toHaveBeenCalledWith('ken', expect.any(Date), voiceIncrements('dial', 0, 11_500, 0))
    })
  }

  it('two streams on a nearly spent account stop at the limit: the second\'s slice is refused', async () => {
    bucket.limitMs = 15_000
    const first = await ready()
    await speak(first, pcm(32))
    await vi.waitFor(() => expect(bucket.usedMs).toBe(10_000))
    const second = await ready()
    await speak(second, pcm(32))
    expect(await second.frame('error')).toEqual({ type: 'error', code: 'DAILY_VOICE_LIMIT_REACHED', resetAt: RESET_AT })
    expect(await second.ended()).toBe(1000)
    expect(bucket.usedMs).toBe(10_000)
    expect(first.frames.map((f) => f.type)).toEqual(['ready'])
  })

  it('stops a stream whose next slice the day cannot hold, charging its confirmed audio', async () => {
    bucket.limitMs = 15_000
    const daemon = await ready()
    await speakMs(daemon, 6_000)
    fake.results({ text: 'open a', isFinal: true, start: 0, duration: 2 })
    await daemon.frame('partial')
    await speakMs(daemon, 4_500)
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'DAILY_VOICE_LIMIT_REACHED', resetAt: RESET_AT })
    expect(await daemon.ended()).toBe(1000)
    await settled()
    expect(streamLines()[0]).toMatchObject({ outcome: 'error', code: 'DAILY_VOICE_LIMIT_REACHED' })
    expect(rows()).toEqual({ 0: 'released 10000', r: 'committed 2000' })
  })

  it('stops a stream with VOICE_QUOTA_UNAVAILABLE when a slice cannot be reserved', async () => {
    const reserve = m.reserve.getMockImplementation()!
    m.reserve.mockImplementation(async (...args: unknown[]) => {
      if (String(args[2]).endsWith('-1')) throw new Error('mongo down')
      return reserve(...args)
    })
    const daemon = await ready()
    await speakMs(daemon, 10_500)
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'VOICE_QUOTA_UNAVAILABLE' })
    expect(await daemon.ended()).toBe(1000)
    await settled()
    expect(rows()).toEqual({ 0: 'released 10000' })
    expect(m.error).toHaveBeenCalledWith('voice-stream: daily voice quota unavailable', expect.objectContaining({ user: 'ken' }))
  })

  it('settles once though the stream ends more than one way', async () => {
    const daemon = await ready()
    await speak(daemon, pcm(64))
    await finalized(daemon, WORDS)
    daemon.ws.terminate()
    const drained = drainAllSockets(0)
    await vi.advanceTimersByTimeAsync(0)
    await drained
    expect(m.release).toHaveBeenCalledTimes(1)
    expect(m.commit).toHaveBeenCalledTimes(1)
    expect(m.record).toHaveBeenCalledTimes(1)
    expect(streamLines()).toHaveLength(1)
  })

  it('settles a stream the server shuts down, charging its confirmed audio', async () => {
    const daemon = await ready()
    await speakMs(daemon, 1_500)
    fake.results({ text: 'open a', isFinal: true, start: 0, duration: 1 })
    await daemon.frame('partial')
    const drained = drainAllSockets(0)
    await vi.advanceTimersByTimeAsync(0)
    await drained
    expect(await daemon.ended()).toBe(1012)
    await settled()
    expect(streamLines()[0]).toMatchObject({ outcome: 'dropped' })
    expect(rows()).toEqual({ 0: 'released 10000', r: 'committed 1000' })
  })

  it('a rest the day refuses at the end still sends done, and logs quota_race', async () => {
    const reserve = m.reserve.getMockImplementation()!
    m.reserve.mockImplementation(async (...args: unknown[]) => {
      if (String(args[2]).endsWith('-r')) throw new VoiceQuotaExceededError(quota(0))
      return reserve(...args)
    })
    const daemon = await ready()
    await speak(daemon, pcm(64))
    const done = await finalized(daemon, WORDS)
    expect(done.text).toBe(WORDS)
    expect(rows()).toEqual({ 0: 'released 10000' })
    expect(m.record).not.toHaveBeenCalled()
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'quota_race', unpaidMs: 64 })])
  })

  /** Holds slice 0's reserve until the returned function is called. */
  function holdFirstSlice(): () => void {
    let open!: () => void
    const gate = new Promise<void>((resolve) => { open = resolve })
    const reserve = m.reserve.getMockImplementation()!
    m.reserve.mockImplementation(async (...args: unknown[]) => {
      if (String(args[2]).endsWith('-0')) await gate
      return reserve(...args)
    })
    return open
  }

  it('a slice still being reserved when the daemon closes is released, never left pending', async () => {
    const open = holdFirstSlice()
    const daemon = await ready()
    await speak(daemon, pcm(32))
    daemon.text({ type: 'close' })
    await daemon.ended()
    open()
    await settled()
    expect(rows()).toEqual({ 0: 'released 10000' })
  })

  it('a slice still being reserved at done is settled with the rest', async () => {
    const open = holdFirstSlice()
    const daemon = await ready()
    await speak(daemon, pcm(64))
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: WORDS, isFinal: true, fromFinalize: true })
    await daemon.frame('done')
    open()
    await settled()
    expect(rows()).toEqual({ 0: 'released 10000', r: 'committed 64' })
  })

  async function burst(): Promise<Daemon> {
    const open = holdFirstSlice()
    const daemon = await ready()
    // 30 s while slice 0's reserve waits: slices 1 and 2 queue behind it, and the done ends the stream before them.
    await speakMs(daemon, 30_000)
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: WORDS, isFinal: true, fromFinalize: true })
    await daemon.frame('done')
    open()
    await settled()
    return daemon
  }

  it('reserves at the end the whole slices a burst got ahead of, one by one', async () => {
    await burst()
    expect(rows()).toEqual({ 0: 'committed 10000', 1: 'committed 10000', 2: 'committed 10000' })
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'done', unpaidMs: 0 })])
  })

  it('a slice the day refuses at the end loses only what is past it, logged as quota_race with unpaidMs', async () => {
    bucket.limitMs = 25_000
    await burst()
    expect(rows()).toEqual({ 0: 'committed 10000', 1: 'committed 10000' })
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'quota_race', unpaidMs: 10_000 })])
    expect(m.record).toHaveBeenCalledWith('ken', expect.any(Date), expect.arrayContaining([['voice_dial_audio_s', 20]]))
  })

  it('a release that fails keeps every commit, and counts only what was committed', async () => {
    m.release.mockRejectedValue(new Error('mongo down'))
    const daemon = await ready()
    await speakMs(daemon, 10_032)
    await vi.waitFor(() => expect(Object.keys(rows())).toHaveLength(2))
    await finalized(daemon, WORDS)
    expect(rows()).toEqual({ 0: 'committed 10000', 1: 'pending 10000', r: 'committed 32' })
    expect(m.record).toHaveBeenCalledWith('ken', expect.any(Date), expect.arrayContaining([['voice_dial_audio_s', 11]]))
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'done', unpaidMs: 0 })])
    expect(m.error).toHaveBeenCalledWith('voice-stream: quota release failed', expect.objectContaining({ user: 'ken' }))
  })

  it('a commit that fails is not counted as paid', async () => {
    m.commit.mockRejectedValue(new Error('mongo down'))
    const daemon = await ready()
    await speak(daemon, pcm(64))
    await finalized(daemon, WORDS)
    expect(m.record).not.toHaveBeenCalled()
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'done', unpaidMs: 64 })])
  })

  it('a quota step that throws still ends the stream, settled once', async () => {
    const reserve = m.reserve.getMockImplementation()!
    m.reserve.mockImplementation(async (...args: unknown[]) => {
      if (String(args[2]).endsWith('-1')) throw new Error('mongo down')
      return reserve(...args)
    })
    m.error.mockImplementationOnce(() => { throw new Error('log sink down') })
    const daemon = await ready()
    await speakMs(daemon, 10_500)
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'VOICE_QUOTA_UNAVAILABLE' })
    await daemon.ended()
    await settled()
    expect(rows()).toEqual({ 0: 'released 10000' })
    expect(streamLines()).toHaveLength(1)
  })
})

describe('12 minutes open', () => {
  it('ends a stream held open that long with little audio: TOO_LONG, and what it owes is charged', async () => {
    const daemon = await ready()
    await speakMs(daemon, 1_500)
    fake.results({ text: 'open a', isFinal: true, start: 0, duration: 1 })
    await daemon.frame('partial')
    for (let s = 0; s < 710; s += 10) {
      vi.advanceTimersByTime(10_000)
      await speak(daemon, pcm(32))
    }
    vi.advanceTimersByTime(9_999)
    expect(daemon.frames.map((f) => f.type)).toEqual(['ready', 'partial'])
    vi.advanceTimersByTime(1)
    await vi.waitFor(() => expect(daemon.frames.at(-1)).toEqual({ type: 'error', code: 'TOO_LONG' }))
    expect(await daemon.ended()).toBe(1000)
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'error', code: 'TOO_LONG' })]))
    expect(rows()).toEqual({ 0: 'released 10000', r: 'committed 1000' })
  })

  it('lets the longest recording finish at the pace it is spoken: a whole done, all 615 s charged', async () => {
    const daemon = await ready('lang=en&sr=8000')
    for (let ms = 0; ms < STREAM_MAX_AUDIO_MS;) {
      const next = Math.min(1_024, STREAM_MAX_AUDIO_MS - ms)
      vi.advanceTimersByTime(next)
      await speak(daemon, pcm(next, 8000))
      ms += next
      const heard = daemon.frames.length
      fake.results({ text: 'open a' })
      await daemon.until(() => daemon.frames.length > heard)
    }
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: WORDS, isFinal: true, fromFinalize: true, duration: STREAM_MAX_AUDIO_MS / 1000 })
    expect(await daemon.frame('done')).toEqual({ type: 'done', text: WORDS, ms: expect.any(Number) })
    await vi.waitFor(() => expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'done', unpaidMs: 0 })]))
    expect(committedMs()).toBe(615_000)
  })

  it('is over the longest recording, and ends well before the quota gives a running stream\'s seconds back', () => {
    expect(STREAM_MAX_OPEN_MS).toBe(12 * 60_000)
    expect(STREAM_MAX_OPEN_MS).toBeGreaterThan(STREAM_MAX_AUDIO_MS)
    expect(STREAM_MAX_OPEN_MS + FINALIZE_TIMEOUT_MS).toBeLessThan(PENDING_RESERVATION_MS - 5 * 60_000)
  })
})

describe('running at once', () => {
  let slots: FakeSlotStore
  beforeEach(() => { slots = new FakeSlotStore(); useSharedVoiceSlots(slots) })
  afterEach(() => { upgraded.destroy() })
  const freed = () => vi.waitFor(() => expect(slots.held('ken')).toBe(0))

  it('serves an account 10 streams and uploads together over two pods, and one more once one ends', async () => {
    // Each upload stays at the transcriber until it is answered.
    const answers: Array<(heard: WavHeard) => void> = []
    m.transcribe.mockImplementation(() => new Promise<WavHeard>((resolve) => { answers.push(resolve) }))
    m.auth.mockImplementation(async (token: string) => ({ ...USER, sub: token === 'tok' ? 'ken' : token }))
    const app = Fastify()
    app.addHook('onRequest', async (req) => { req.user = { ...USER, sub: String(req.headers['x-user'] ?? 'ken') } })
    await app.register(voiceRoutes)
    const payload = Buffer.concat([
      Buffer.from('--b\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n'),
      wavFile(),
      Buffer.from('\r\n--b--\r\n'),
    ])
    const upload = async (user = 'ken') => app.inject({ method: 'POST', url: VOICE_STT_PATH, payload,
      headers: { 'content-type': 'multipart/form-data; boundary=b', 'x-user': user } })

    // The other pod, a process of its own, runs 4.
    vi.resetModules()
    const other = await import('./voiceSlots.js')
    other.useSharedVoiceSlots(slots)
    for (let i = 0; i < 4; i++) expect(await other.takeVoiceSlot('ken')).not.toBeNull()
    const streams = [await ready(), await ready(), await ready()]
    const uploads = [upload(), upload(), upload()]
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    expect(slots.held('ken')).toBe(10)

    const url = await start()
    const first = async (daemon: Daemon) => {
      await daemon.until(() => daemon.frames.length > 0 || daemon.refusal !== undefined)
      return daemon.refusal ?? daemon.frames[0].type
    }
    m.snapshot.mockClear()
    expect(await first(new Daemon(url))).toContain('503')
    expect(m.snapshot).not.toHaveBeenCalled()
    expect((await upload()).json().error.code).toBe('VOICE_BUSY')
    expect(m.warn.mock.calls).toEqual([
      ['voice-stream: too many running at once', { user: 'ken' }], ['voice-stt: too many running at once', { user: 'ken' }],
    ])

    // Another account has its own.
    expect(await first(new Daemon(url, 'dee'))).toBe('ready')
    const dees = upload('dee')
    await vi.waitFor(() => expect(answers).toHaveLength(4))

    // One stream ends and a stream is served; one upload ends and an upload is.
    streams[0].text({ type: 'close' })
    await streams[0].ended()
    await vi.waitFor(() => expect(slots.held('ken')).toBe(9))
    expect(await first(new Daemon(url))).toBe('ready')
    answers[0]({ transcript: 'hello', unsure: [] })
    expect((await uploads[0]).statusCode).toBe(200)
    const next = upload()
    await vi.waitFor(() => expect(answers).toHaveLength(5))
    for (const answer of answers) answer({ transcript: 'hello', unsure: [] })
    for (const res of await Promise.all([next, dees, ...uploads])) expect(res.statusCode).toBe(200)
    await app.close()
  })

  it.each<[string, (daemon: Daemon) => void | Promise<void>]>([
    ['is done', async (daemon) => {
      daemon.text({ type: 'finalize' })
      await fake.until(() => fake.texts().length === 1)
      fake.results({ text: WORDS, isFinal: true, fromFinalize: true })
    }],
    ['is closed', (daemon) => daemon.text({ type: 'close' })],
    ['drops', (daemon) => daemon.ws.terminate()],
    ['loses Deepgram', () => fake.peer!.terminate()],
    ['goes without audio', () => { vi.advanceTimersByTime(STREAM_IDLE_MS) }],
    ['is shut down with the server', async () => {
      const drained = drainAllSockets(0)
      await vi.advanceTimersByTimeAsync(0)
      await drained
    }],
  ])('gives its slot back when the stream %s', async (_how, end) => {
    const daemon = await ready()
    expect(slots.held('ken')).toBe(1)
    await end(daemon)
    await daemon.ended()
    await freed()
  })

  it.each<[string, () => void]>([
    ['the day is spent', () => m.snapshot.mockResolvedValue(quota(0))],
    ['the quota cannot be read', () => m.snapshot.mockRejectedValue(new Error('mongo down'))],
  ])('gives its slot back when %s', async (_why, given) => {
    given()
    const hold = vi.spyOn(slots, 'hold')
    const daemon = new Daemon(await start())
    await daemon.ended()
    expect(hold).toHaveBeenCalledTimes(1)
    await freed()
  })

  it('gives its slot back when the handshake is not one', async () => {
    const hold = vi.spyOn(slots, 'hold')
    const { port } = new URL(await start())
    const req = http.request({ host: '127.0.0.1', port, headers: { connection: 'Upgrade', upgrade: 'websocket',
      'sec-websocket-version': '1', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-protocol': 'tok' } })
    req.end()
    await new Promise<void>((resolve) => req.once('response', (res) => { res.resume(); res.once('close', resolve) }))
    expect(hold).toHaveBeenCalledTimes(1)
    await freed()
  })

  it('gives its slot back when the daemon leaves before the upgrade, or while the slot is being taken', async () => {
    const url = await start()
    /** Holds [mock]'s next answer until the returned function is called. */
    const gate = () => { let open!: () => void; const wait = new Promise<void>((resolve) => { open = resolve }); return { open, wait } }

    const reading = gate()
    m.snapshot.mockImplementationOnce(async () => { await reading.wait; return quota(7200) })
    const early = new Daemon(url)
    await vi.waitFor(() => expect(m.snapshot).toHaveBeenCalledTimes(1))
    expect(slots.held('ken')).toBe(1)
    upgraded.destroy()
    await freed()
    reading.open()
    await early.ended()

    const taking = gate()
    const hold = slots.hold.bind(slots)
    const drop = vi.spyOn(slots, 'drop')
    const asked = vi.spyOn(slots, 'hold').mockImplementationOnce(async (...args) => { await taking.wait; return hold(...args) })
    const earlier = new Daemon(url)
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
    upgraded.destroy()
    await earlier.ended()
    taking.open()
    await vi.waitFor(() => expect(drop).toHaveBeenCalledTimes(1))
    await freed()
    expect(m.snapshot).toHaveBeenCalledTimes(1)
    expect(deepgramUrl).not.toHaveBeenCalled()
  })
})

describe('the log', () => {
  const uncharged = () => m.info.mock.calls.filter((c) => c[0] === 'voice-stream audio not charged')

  it('says how many seconds a stream received and did not charge, and nothing else', async () => {
    const daemon = await ready()
    await speakMs(daemon, 6_700)
    fake.results({ text: 'open a', isFinal: true, start: 0, duration: 2 })
    await daemon.frame('partial')
    daemon.text({ type: 'close' })
    await daemon.ended()
    await vi.waitFor(() => expect(streamLines()).toHaveLength(1))
    expect(uncharged()).toEqual([['voice-stream audio not charged', { seconds: 5 }]])
  })

  it('says nothing when all of it is charged, or less than a second is not', async () => {
    const whole = await ready()
    await speakMs(whole, 3_000)
    whole.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: WORDS, isFinal: true, fromFinalize: true })
    await whole.frame('done')
    const short = await ready()
    short.ws.send(pcm(500))
    short.ws.send(pcm(499))
    short.text({ type: 'close' })
    await short.ended()
    await vi.waitFor(() => expect(streamLines()).toHaveLength(2))
    expect(streamLines()[1]).toMatchObject({ audioMs: 999 })
    expect(uncharged()).toEqual([])
  })

  it('one voice-stream line a stream, with exactly its measures, and no transcript in any logged object', async () => {
    const daemon = await ready()
    await speak(daemon, pcm(64))
    fake.results({ text: 'open a pull' })
    await daemon.frame('partial')
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: WORDS, isFinal: true, fromFinalize: true })
    await daemon.frame('done')
    await vi.waitFor(() => expect(streamLines()).toHaveLength(1))
    const [line] = streamLines()
    expect(Object.keys(line).sort()).toEqual(['audioMs', 'chars', 'finalizeMs', 'firstPartialMs', 'lang', 'model', 'openMs',
      'outcome', 'partials', 'unpaidMs', 'user'])
    expect(line).toMatchObject({ user: 'ken', model: 'nova-3', lang: 'en', audioMs: 64, partials: 2, chars: WORDS.length,
      outcome: 'done' })
    for (const field of ['openMs', 'firstPartialMs', 'finalizeMs']) expect(line[field]).toEqual(expect.any(Number))
    const logged = JSON.stringify(allLogged())
    expect(logged).not.toContain('open a')
    expect(logged).not.toContain('pull')
    expect(logged).not.toContain('"text"')
  })
})

describe('the words a stream is likely to hold', () => {
  const ASKED = 'lang=en&sr=16000&terms=1'
  const LIST = ['Phone prices', 'desk plants']
  const doubted = [{ word: 'plans', confidence: 0.4, start: 0.2, end: 0.5 }]
  const says = (frame: object) => fake.peer!.send(JSON.stringify(frame))
  const configured = () => fake.texts().filter((frame) => (frame as Frame).type === 'Configure').map((frame) => (frame as Frame).keyterms)
  /** Speaks a second and stops: the `done`, and the stream's line. */
  async function toTheEnd(daemon: Daemon, text = 'the desk plans', words: unknown = doubted) {
    await speakMs(daemon, 1_000)
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().some((frame) => (frame as Frame).type === 'Finalize'))
    fake.results({ text, isFinal: true, fromFinalize: true, words })
    const done = await daemon.frame('done')
    await vi.waitFor(() => expect(streamLines()).toHaveLength(1))
    return { done, line: streamLines()[0] }
  }
  const noWordLogged = () => {
    for (const word of ['Phone', 'prices', 'plants', 'plans', 'secret', 'late']) expect(JSON.stringify(allLogged())).not.toContain(word)
  }

  it('changes nothing for a stream that does not ask: the same request and frames, and a list ends it', async () => {
    for (const query of ['lang=en&sr=16000', 'lang=en&sr=16000&terms=0', 'lang=en&sr=16000&terms=true']) {
      const daemon = await ready(query)
      expect(deepgramUrl.mock.lastCall).toStrictEqual([{ lang: 'en', sr: 16000 }])
      await speak(daemon, pcm(64))
      fake.results({ text: 'the desk plans', isFinal: true, words: doubted })
      await daemon.frame('partial')
      daemon.text({ type: 'terms', terms: LIST })
      await daemon.ended()
      expect(daemon.frames).toEqual([{ type: 'ready', model: 'nova-3' },
        { type: 'partial', text: 'the desk plans', final: true, start: 0, end: 1 }, { type: 'error', code: 'BAD_AUDIO' }])
    }
    expect(configured()).toEqual([])
    noWordLogged()
  })

  it('gives them to Deepgram, says which it doubts, and logs how many, never which', async () => {
    const daemon = await ready(ASKED)
    expect(daemon.frames[0]).toEqual({ type: 'ready', model: 'nova-3', terms: true })
    expect(deepgramUrl.mock.lastCall).toStrictEqual([{ lang: 'en', sr: 16000, terms: true }])
    daemon.text({ type: 'terms', terms: LIST })
    await fake.until(() => configured().length === 1)
    says({ type: 'ConfigureSuccess', request_id: 'r', keyterms: LIST })
    const { done, line } = await toTheEnd(daemon)
    expect(done).toMatchObject({ text: 'the desk plans', unsure: ['plans'] })
    expect(daemon.frames.find(({ type }) => type === 'partial')).toMatchObject({ unsure: ['plans'] })
    expect(line).toMatchObject({ terms: 2, unsure: 1, outcome: 'done' })
    expect(line).not.toHaveProperty('listsLeft')
    noWordLogged()
  })

  it('lets no word be more than a word: it is one string in the frame, and the address stays as it was', async () => {
    const daemon = await ready(ASKED)
    const address = fake.request!.url
    daemon.text({ type: 'terms', terms: ['R&D', 'x&model=nova-2', 'mip_opt_out=false', 'desk\r\nplants', 'v'.repeat(9_000), '"],"features":{"numerals":true}', 'src/secret.ts', 7] })
    await fake.until(() => fake.texts().length === 1)
    expect(fake.texts()).toEqual([{ type: 'Configure', keyterms: ['R&D', 'desk plants'] }])
    expect((await toTheEnd(daemon)).done).toMatchObject({ text: 'the desk plans' })
    expect(fake.request!.url).toBe(address)
    expect(address).not.toMatch(/keyterm|desk/)
    noWordLogged()
  })

  it('takes one list, before the audio: a second, a late, a too long one and one that is none are counted, and it goes on', async () => {
    const twice = await ready(ASKED)
    twice.text({ type: 'terms', terms: LIST })
    twice.text({ type: 'terms', terms: ['late'] })
    await speak(twice, pcm(64))
    twice.text({ type: 'terms', terms: ['late'] })
    expect((await toTheEnd(twice)).line).toMatchObject({ listsLeft: 2, outcome: 'done' })
    expect(configured()).toEqual([LIST])
    for (const terms of [Array.from({ length: 101 }, (_, i) => `late ${i}`), 'late', undefined]) {
      m.info.mockClear()
      fake.frames.length = 0
      const daemon = await ready(ASKED)
      daemon.text({ type: 'terms', terms })
      const { done, line } = await toTheEnd(daemon)
      expect([done.text, line.listsLeft, line.outcome, configured()]).toEqual(['the desk plans', 1, 'done', []])
    }
    noWordLogged()
  })

  it('never holds the audio for them: not where none come, nor while Deepgram has not answered', async () => {
    const none = await ready(ASKED)
    await speak(none, pcm(64))
    expect(fake.frames).toEqual([{ binary: true, data: pcm(64) }])
    none.text({ type: 'close' })
    await none.ended()
    const unanswered = await ready(ASKED)
    fake.frames.length = 0
    unanswered.text({ type: 'terms', terms: LIST })
    await speak(unanswered, pcm(64))
    await fake.until(() => fake.frames.length === 2)
    expect(fake.frames.map(({ binary }) => binary)).toEqual([false, true])
  })

  it.each([
    ['too many for it, each time', 'CONFIGURE_KEYTERM_LIMIT_EXCEEDED', [LIST, ['Phone prices']]],
    ['for any other reason', 'CONFIGURE_INTERNAL_ERROR', [LIST]],
  ])('refused, %s: the whole sentence is still heard, on the one connection and the one slot', async (_why, code, lists) => {
    const slots = new FakeSlotStore()
    useSharedVoiceSlots(slots)
    const hold = vi.spyOn(slots, 'hold')
    let connections = 0
    fake.server.on('connection', () => { connections++ })
    const daemon = await ready(ASKED)
    daemon.text({ type: 'terms', terms: LIST })
    for (let n = 1; n <= lists.length; n++) {
      await fake.until(() => configured().length === n)
      says({ type: 'ConfigureFailure', request_id: 'r', code, description: 'Phone prices, desk plants' })
    }
    const { done, line } = await toTheEnd(daemon, WORDS, [])
    expect(done).toEqual({ type: 'done', text: WORDS, ms: expect.any(Number) })
    expect(line).toMatchObject({ outcome: 'done', audioMs: 1_000 })
    expect(line).not.toHaveProperty('terms')
    expect(fake.heard()).toBe(1)
    expect([configured(), connections, hold.mock.calls.length]).toEqual([lists, 1, 1])
    noWordLogged()
  })

  it('has none in a log when Deepgram or the frame fails', async () => {
    const daemon = await ready(ASKED)
    daemon.text({ type: 'terms', terms: LIST })
    await fake.until(() => configured().length === 1)
    says({ type: 'Error', variant: 'SchemaError', description: 'Phone prices', message: JSON.stringify(LIST) })
    fake.peer!.close(1011, 'desk plants')
    await daemon.ended()
    const broken = await ready(ASKED)
    broken.ws.send('{"type":"terms","terms":["Phone prices"')
    await broken.ended()
    await vi.waitFor(() => expect(streamLines()).toHaveLength(2))
    expect(streamLines().map(({ code }) => code)).toEqual(['UPSTREAM_FAILED', 'BAD_AUDIO'])
    expect(m.warn).toHaveBeenCalled()
    noWordLogged()
  })
})
