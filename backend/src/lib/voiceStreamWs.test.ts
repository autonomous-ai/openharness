// /api/voice-stream-ws (#5666): the daemon's streaming speech socket, relayed to Deepgram's live API.
//
// End to end over real sockets: a real `ws` client stands for the daemon, a local `ws` server for Deepgram
// (deepgramLive.test-support.ts). Pinned here: who may open a stream and what it costs before anything is spent, the
// relay's frames, each bound, that only a whole `done` is charged and once, and that no transcript reaches a log.
import http from 'node:http'
import net from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { FakeDeepgram, waiter } from './deepgramLive.test-support.js'

const m = vi.hoisted(() => ({
  auth: vi.fn(), snapshot: vi.fn(), reserve: vi.fn(), commit: vi.fn(), record: vi.fn(),
  info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}))
vi.mock('./ssoAuth.js', async (original) => ({ ...await original<typeof import('./ssoAuth.js')>(), authenticateAccessToken: m.auth }))
vi.mock('./voiceQuota.js', async (original) => ({
  ...await original<typeof import('./voiceQuota.js')>(),
  voiceQuotaService: { snapshotForUser: m.snapshot, reserveForUser: m.reserve, commit: m.commit },
}))
vi.mock('./productUsage.js', () => ({ recordVoiceUsage: m.record }))
vi.mock('../utils/logger.js', () => ({ logger: { info: m.info, warn: m.warn, error: m.error, debug: vi.fn() } }))

import { createVoiceStreamUpgrade, STREAM_IDLE_MS, type VoiceStreamOptions } from './voiceStreamWs.js'
import { SsoAuthError } from './ssoAuth.js'
import { VoiceQuotaExceededError, type VoiceQuotaSnapshot } from './voiceQuota.js'
import { voiceIncrements } from './voiceUsage.js'
import { useSharedRateCounter, voiceRateLimiter } from './rateLimit.js'

const USER = { sub: 'ken', email: 'ken@example.com', autonomousEnv: 'prod' as const, role: 'user' }
const RESET_AT = '2026-12-19T00:00:00.000Z'
const quota = (remainingSeconds: number | null): VoiceQuotaSnapshot => ({
  machineId: 'user:ken', dayKey: '2026-12-18', limitSeconds: remainingSeconds === null ? 0 : 1800,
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

async function start(opts: Partial<VoiceStreamOptions> = {}): Promise<string> {
  const handle = createVoiceStreamUpgrade({ apiKey: 'dg-key', deepgramUrl, ...opts })
  const backend = http.createServer()
  backends.push(backend)
  backend.on('upgrade', (req, socket, head) => handle(req, socket, head))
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

/** Sends [chunk] and waits until Deepgram has it. */
async function speak(daemon: Daemon, chunk: Buffer): Promise<void> {
  const before = fake.frames.length
  daemon.ws.send(chunk)
  await fake.until(() => fake.frames.length > before)
}

const streamLines = () => m.info.mock.calls.filter((c) => c[0] === 'voice-stream').map((c) => c[1] as Record<string, unknown>)
const allLogged = () => [...m.info.mock.calls, ...m.warn.mock.calls, ...m.error.mock.calls]

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.resetAllMocks()
  fake = await FakeDeepgram.start()
  deepgramUrl.mockImplementation(() => fake.url)
  m.auth.mockResolvedValue(USER)
  m.snapshot.mockResolvedValue(quota(1800))
  m.reserve.mockResolvedValue({ state: 'reserved', usedMsBefore: 0, snapshot: quota(1799) })
  m.commit.mockResolvedValue(undefined)
  m.record.mockResolvedValue(undefined)
})
afterEach(async () => {
  vi.useRealTimers()
  useSharedRateCounter(null)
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

  it('counts streams with /api/voice/stt\'s clips: 6 posts and 5 streams in a minute make the 11th a 429', async () => {
    const counts = new Map<string, number>()
    useSharedRateCounter(async (entries) => entries.map(({ key }) => {
      counts.set(key, (counts.get(key) ?? 0) + 1)
      return counts.get(key)!
    }))
    // The route's own limiter, made by the same function, standing for its 6 posts.
    const posts = voiceRateLimiter()
    for (let i = 0; i < 6; i++) expect(await posts.allows('ken')).toBe(true)
    const url = await start()
    for (let i = 0; i < 4; i++) {
      const daemon = new Daemon(url)
      await daemon.frame('ready')
      daemon.text({ type: 'close' })
      await daemon.ended()
    }
    expect(await new Daemon(url).refused()).toContain('429')
    expect([...counts.keys()]).toEqual([expect.stringMatching(/^rl:voice-stt:ken:/)])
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

  it('close from the daemon closes Deepgram and charges nothing', async () => {
    const daemon = await ready()
    await speak(daemon, pcm(32))
    daemon.text({ type: 'close' })
    expect(await daemon.ended()).toBe(1000)
    await fake.until(() => fake.closed)
    expect(m.reserve).not.toHaveBeenCalled()
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'closed', audioMs: 32 })])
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
    expect(m.reserve).not.toHaveBeenCalled()
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'idle', code: 'TOO_LONG' })])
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
    expect(m.reserve).not.toHaveBeenCalled()
  })

  it('closes a frame over 16 KB (1009)', async () => {
    const daemon = await ready()
    daemon.ws.send(Buffer.alloc(16 * 1024 + 1))
    expect(await daemon.ended()).toBe(1009)
    await fake.until(() => fake.closed)
    expect(m.reserve).not.toHaveBeenCalled()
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

  it('passes Deepgram\'s failure on as UPSTREAM_FAILED and charges nothing', async () => {
    const daemon = await ready()
    await speak(daemon, pcm(32))
    fake.peer!.terminate()
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'UPSTREAM_FAILED' })
    expect(await daemon.ended()).toBe(1000)
    expect(m.reserve).not.toHaveBeenCalled()
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'error', code: 'UPSTREAM_FAILED' })])
  })

  it('a finalize Deepgram does not answer in 2 s ends in a partial done, charged nothing', async () => {
    const daemon = await ready()
    await speak(daemon, pcm(32))
    fake.results({ text: 'open a', isFinal: true })
    await daemon.frame('partial')
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    vi.advanceTimersByTime(2_000)
    expect(await daemon.frame('done')).toEqual({ type: 'done', text: 'open a', ms: expect.any(Number), partial: true })
    expect(await daemon.ended()).toBe(1000)
    expect(m.reserve).not.toHaveBeenCalled()
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'partial' })])
  })
})

describe('metering', () => {
  async function wholeDone(text: string, audio = pcm(64)) {
    const daemon = await ready()
    await speak(daemon, audio)
    daemon.text({ type: 'finalize' })
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text, isFinal: true, fromFinalize: true })
    const done = await daemon.frame('done')
    await daemon.ended()
    await vi.waitFor(() => expect(streamLines()).toHaveLength(1))
    return done
  }

  it('charges a whole done its exact audio, once: reserve, commit, then the dial\'s usage', async () => {
    m.reserve.mockResolvedValue({ state: 'reserved', usedMsBefore: 59_990, snapshot: quota(1700) })
    const done = await wholeDone(WORDS)
    expect(m.reserve).toHaveBeenCalledTimes(1)
    const [user, env, uploadId, ms] = m.reserve.mock.calls[0]
    expect([user, env, ms]).toEqual(['ken', 'prod', 64])
    expect(uploadId).toMatch(/^stream-[0-9a-f-]{36}$/)
    expect(m.commit).toHaveBeenCalledTimes(1)
    expect(m.commit).toHaveBeenCalledWith(uploadId)
    expect(m.record).toHaveBeenCalledTimes(1)
    expect(m.record).toHaveBeenCalledWith('ken', expect.any(Date), voiceIncrements('dial', 59_990, 64, done.ms as number))
    expect(m.reserve.mock.invocationCallOrder[0]).toBeLessThan(m.commit.mock.invocationCallOrder[0])
    expect(m.commit.mock.invocationCallOrder[0]).toBeLessThan(m.record.mock.invocationCallOrder[0])
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'done' })])
  })

  it('charges an empty whole done too, as the clip route does', async () => {
    const done = await wholeDone('')
    expect(done).toEqual({ type: 'done', text: '', ms: expect.any(Number) })
    expect(m.reserve).toHaveBeenCalledTimes(1)
    expect(m.commit).toHaveBeenCalledTimes(1)
  })

  it('stops a stream mid-way past what was left today, with DAILY_VOICE_LIMIT_REACHED and resetAt', async () => {
    m.snapshot.mockResolvedValue(quota(1))
    const daemon = await ready()
    await speak(daemon, pcm(500))
    await speak(daemon, pcm(500))
    expect(daemon.frames.map((f) => f.type)).toEqual(['ready'])
    daemon.ws.send(pcm(32))
    expect(await daemon.frame('error')).toEqual({ type: 'error', code: 'DAILY_VOICE_LIMIT_REACHED', resetAt: RESET_AT })
    expect(await daemon.ended()).toBe(1000)
    expect(fake.frames.filter((f) => f.binary)).toHaveLength(2)
    expect(m.reserve).not.toHaveBeenCalled()
  })

  it('a reserve refused at done still sends done, charges nothing and logs quota_race', async () => {
    m.reserve.mockRejectedValue(new VoiceQuotaExceededError(quota(0)))
    const done = await wholeDone(WORDS)
    expect(done.text).toBe(WORDS)
    expect(m.commit).not.toHaveBeenCalled()
    expect(m.record).not.toHaveBeenCalled()
    expect(streamLines()).toEqual([expect.objectContaining({ outcome: 'quota_race' })])
  })
})

describe('the log', () => {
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
      'outcome', 'partials', 'user'])
    expect(line).toMatchObject({ user: 'ken', model: 'nova-3', lang: 'en', audioMs: 64, partials: 2, chars: WORDS.length,
      outcome: 'done' })
    for (const field of ['openMs', 'firstPartialMs', 'finalizeMs']) expect(line[field]).toEqual(expect.any(Number))
    const logged = JSON.stringify(allLogged())
    expect(logged).not.toContain('open a')
    expect(logged).not.toContain('pull')
    expect(logged).not.toContain('"text"')
  })
})
