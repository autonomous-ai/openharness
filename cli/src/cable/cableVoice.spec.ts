import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

// The core's sign-in, as the host is handed it (`CoreApi.account`): the host holds none of its own.
const auth = {
  session: { autonomousEnv: 'prod' } as { autonomousEnv: string } | null,
  accessToken: vi.fn(),
}
vi.mock('../lib/voiceRouter.js', () => ({ routeVoiceTask: vi.fn() }))
// The rest of the real env: the cable session's imports read their own paths from it as they load.
vi.mock('../config/env.js', async (original) => ({ env: {
  ...(await original<typeof import('../config/env.js')>()).env,
  BACKEND_WS_URL: 'wss://api.example.test/', CABLE_STT_PATH: '/api/voice/stt',
} }))

import { heardClip } from './__fixtures__/heardClip.js'
import { CableDecoder, CableType, encodeCableFrame } from './cableFrame.js'
import { DaemonCableHost, type CableHostWiring } from './cableHost.js'
import { CableSession, type CableAgent, type CableHost, type CablePort, type WindowRoute } from './cableSession.js'
import { DeviceLine } from './deviceLine.js'
import { DialLog } from './dialLog.js'
import type { Transcription } from './voiceSegments.js'
import { AuthSessionError } from '../lib/authSession.js'
import { DIAL_VOICE_SURFACE, DIAL_VOICE_SURFACE_HEADER } from '../lib/dialUsageContract.js'

/** Another program's words, long and odd (#5352): none of it may reach a device's line or the log. */
const OUTSIDE = 'PROVIDER-WORDS-5352 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/stt/handler.js:42:13)\n'.repeat(30).slice(0, 2000)
const MARKER = 'PROVIDER-WORDS-5352'

const pcm = Buffer.alloc(32_000)
const ok = () => new Response(JSON.stringify({ success: true, data: { transcript: 'a test sentence' } }), {
  headers: { 'content-type': 'application/json' },
})
/** The host's answer: the words, and whether the backend offers a fallback for an empty one (#5574). */
const transcription = (transcript: string, fallback = false): Transcription => ({ transcript, fallback })
const rejected = (status: number, code: string, message = 'private response detail') => new Response(JSON.stringify({
  success: false, error: { code, message },
}), { status, headers: { 'content-type': 'application/json', 'cf-ray': '0123456789abcdef-HKG' } })

function setup(wiring: Partial<CableHostWiring> = {}) {
  const log = vi.fn()
  // Transcription needs only the sign-in and log; use the real method to exercise its fetch/retry behavior.
  const host = new DaemonCableHost({
    log, accessToken: auth.accessToken, signedIn: () => auth.session !== null, environment: () => auth.session?.autonomousEnv ?? '',
    sessions: () => [], displayName: () => '', ...wiring,
  } as unknown as CableHostWiring)
  const fetchMock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetchMock)
  return { host, log, fetchMock }
}

beforeEach(() => {
  auth.session = { autonomousEnv: 'prod' }
  auth.accessToken.mockReset().mockResolvedValue('test-access-token')
})
afterEach(() => vi.unstubAllGlobals())

describe('cabled voice transcription', () => {
  it('uploads a WAV with the signed-in environment and returns the transcript', async () => {
    const { host, fetchMock } = setup()
    fetchMock.mockResolvedValue(ok())
    await expect(host.transcribe(pcm, 16000, 'en')).resolves.toEqual({ transcript: 'a test sentence', fallback: false })
    const [url, options] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://api.example.test/api/voice/stt?lang=en')
    expect(options?.headers).toMatchObject({ authorization: 'Bearer test-access-token', 'x-autonomous-env': 'prod' })
    expect((options?.body as Buffer).includes(Buffer.from('RIFF'))).toBe(true)
    expect((options?.body as Buffer).includes(Buffer.from('WAVE'))).toBe(true)
  })

  // #5666, #5804: every Pro's Talk turn streams to the backend's socket, the token as its first subprotocol and never in
  // the URL; a host that cannot sign the socket gives none, and the turn goes in segments.
  it('the stream\'s dial: the backend socket with the turn\'s language, rate and environment, and the core\'s sign-in', async () => {
    const { host } = setup()
    const dial = host.voiceStreamDial('vi', 16000)
    expect(dial?.url).toBe('wss://api.example.test/api/voice-stream-ws?lang=vi&sr=16000&autonomousEnv=prod')
    await expect(dial?.token({ force: true, failedToken: 'old' })).resolves.toBe('test-access-token')
    expect(auth.accessToken).toHaveBeenCalledWith({ force: true, failedToken: 'old' })
    auth.session = null
    expect(host.voiceStreamDial('vi', 16000)).toBeUndefined()
  })

  it('no dial with no sign-in to hand the socket, or with the devices\' tests\' transcriber', () => {
    expect(setup({ accessToken: undefined }).host.voiceStreamDial('vi', 16000)).toBeUndefined()
    expect(setup({ transcribe: vi.fn() }).host.voiceStreamDial('vi', 16000)).toBeUndefined()
  })

  it('asks for the fallback with fallback=1, and reads whether the answer offers one (#5574)', async () => {
    const { host, fetchMock } = setup()
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true, data: { transcript: '', fallback: true } }),
      { headers: { 'content-type': 'application/json' } }))
    await expect(host.transcribe(pcm, 16000, 'vi', undefined, { fallback: true })).resolves.toEqual({ transcript: '', fallback: true })
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.example.test/api/voice/stt?lang=vi&fallback=1')
  })

  // An older backend, or a proxy in between, sends no field or another value: no fallback, and today's rule (#5574).
  it('an answer with no fallback field, or one that is not true, offers none', async () => {
    const { host, fetchMock } = setup()
    fetchMock.mockResolvedValueOnce(ok()).mockResolvedValueOnce(new Response(JSON.stringify({
      success: true, data: { transcript: '', fallback: 'yes' } }), { headers: { 'content-type': 'application/json' } }))
    await expect(host.transcribe(pcm, 16000, 'vi')).resolves.toEqual({ transcript: 'a test sentence', fallback: false })
    await expect(host.transcribe(pcm, 16000, 'vi')).resolves.toEqual({ transcript: '', fallback: false })
  })

  it('forces one refresh after 401 even before the stored expiry, reusing the same audio', async () => {
    const { host, fetchMock } = setup()
    auth.accessToken.mockResolvedValueOnce('old-token').mockResolvedValueOnce('new-token')
    fetchMock.mockResolvedValueOnce(rejected(401, 'UNAUTHORIZED')).mockResolvedValueOnce(ok())
    await expect(host.transcribe(pcm, 16000, 'en')).resolves.toEqual({ transcript: 'a test sentence', fallback: false })
    expect(auth.accessToken.mock.calls).toEqual([[], [{ force: true, failedToken: 'old-token' }]])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]![1]?.headers).toMatchObject({ authorization: 'Bearer new-token' })
    expect(fetchMock.mock.calls[1]![1]?.body).toBe(fetchMock.mock.calls[0]![1]?.body)
  })

  it('marks the upload as the dial\'s, on the retry too, and with nothing else', async () => {
    const { host, fetchMock } = setup()
    fetchMock.mockResolvedValueOnce(rejected(401, 'UNAUTHORIZED')).mockResolvedValueOnce(ok())
    await expect(host.transcribe(pcm, 16000, 'en')).resolves.toEqual({ transcript: 'a test sentence', fallback: false })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [, options] of fetchMock.mock.calls) {
      expect(options?.headers).toMatchObject({ [DIAL_VOICE_SURFACE_HEADER]: DIAL_VOICE_SURFACE })
      expect(Object.keys(options?.headers as Record<string, string>).sort())
        .toEqual(['authorization', 'content-type', 'x-autonomous-env', 'x-harness-voice-surface'])
    }
  })

  it('names the words to expect in a header, and reads which words are doubted; none of either is in a log', async () => {
    const { host, fetchMock, log } = setup()
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true, data: { transcript: 'the desk plans', fallback: false, unsure: ['plans', 7] } }),
      { headers: { 'content-type': 'application/json' } }))
    await expect(host.transcribe(pcm, 16000, 'en', undefined, { terms: ['Giá điện thoại', 'desk plants'] })).resolves.toEqual({ transcript: 'the desk plans', fallback: false, unsure: ['plans'] })
    const { 'x-harness-voice-terms': header } = fetchMock.mock.calls[0]![1]?.headers as Record<string, string>
    expect(JSON.parse(Buffer.from(header!, 'base64url').toString('utf8'))).toEqual(['Giá điện thoại', 'desk plants'])
    // Another transcriber takes none, so it is told none.
    await host.transcribe(pcm, 16000, 'en', undefined, { fallback: true, terms: ['desk plants'] })
    expect(fetchMock.mock.calls[1]![1]?.headers).not.toHaveProperty('x-harness-voice-terms')
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/plan|thoại/)
  })

  it('hands the abort signal to the post and to the 401 retry', async () => {
    const { host, fetchMock } = setup()
    const c = new AbortController()
    fetchMock.mockResolvedValueOnce(rejected(401, 'UNAUTHORIZED')).mockResolvedValueOnce(ok())
    await expect(host.transcribe(pcm, 16000, 'en', c.signal)).resolves.toEqual({ transcript: 'a test sentence', fallback: false })
    expect(fetchMock.mock.calls[0]![1]?.signal).toBe(c.signal)
    expect(fetchMock.mock.calls[1]![1]?.signal).toBe(c.signal)
  })

  it('an aborted signal rejects the upload', async () => {
    const { host, fetchMock } = setup()
    const c = new AbortController()
    // As the real fetch: rejects with the signal's reason, whether it aborted before the call or during it.
    fetchMock.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      const signal = options?.signal
      if (signal?.aborted) reject(signal.reason)
      signal?.addEventListener('abort', () => reject(signal.reason))
    }))
    const upload = host.transcribe(pcm, 16000, 'en', c.signal)
    c.abort()
    await expect(upload).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('stops after the retry and gives a sign-in instruction for another 401', async () => {
    const { host, fetchMock, log } = setup()
    fetchMock.mockImplementation(async () => rejected(401, 'UNAUTHORIZED'))
    await expect(host.transcribe(pcm, 16000, 'en')).rejects.toThrow('Sign in again on your computer')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledWith('cable: stt HTTP 401 code=UNAUTHORIZED kind=json request=0123456789abcdef-HKG')
  })

  it.each(['AUTONOMOUS_ENV_MISMATCH', 'AUTONOMOUS_ENV_NOT_ALLOWED'])('identifies %s without changing environment or retrying', async (code) => {
    const { host, fetchMock, log } = setup()
    fetchMock.mockResolvedValue(rejected(403, code))
    await expect(host.transcribe(pcm, 16000, 'en')).rejects.toThrow('Sign in again on your computer')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(auth.accessToken).toHaveBeenCalledTimes(1)
    expect(auth.session?.autonomousEnv).toBe('prod')
    expect(log.mock.calls.find(([line]) => String(line).startsWith('cable: stt HTTP'))![0]).toContain(`code=${code}`)
    expect(JSON.stringify(log.mock.calls)).not.toContain('private response detail')
  })

  it('records an edge rejection without logging HTML or retrying access denial', async () => {
    const { host, fetchMock, log } = setup()
    fetchMock.mockResolvedValue(new Response('<html>private request echo test-access-token</html>', {
      status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge', 'cf-ray': '0123456789abcdef-HKG' },
    }))
    await expect(host.transcribe(pcm, 16000, 'en')).rejects.toThrow('Voice service rejected upload (403)')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith('cable: stt HTTP 403 code=unknown kind=challenge request=0123456789abcdef-HKG')
  })

  it('does not reflect arbitrary JSON fields or headers into diagnostics', async () => {
    const { host, fetchMock, log } = setup()
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { code: 'test-access-token', message: 'private words' } }), {
      status: 403, headers: { 'content-type': 'application/json', 'cf-ray': 'test-access-token' },
    }))
    await expect(host.transcribe(pcm, 16000, 'en')).rejects.toThrow('(403)')
    expect(log).toHaveBeenCalledWith('cable: stt HTTP 403 code=unknown kind=json request=unknown')
  })

  it.each([['{invalid', 403, 'rejected upload'], ['null', 503, 'unavailable']] as const)('handles unreadable error JSON %s', async (body, status, message) => {
    const { host, fetchMock } = setup()
    fetchMock.mockResolvedValue(new Response(body, { status, headers: { 'content-type': 'application/json' } }))
    await expect(host.transcribe(pcm, 16000, 'en')).rejects.toThrow(message)
  })

  // #5340: a 12 s clip waited 12.4 s for its words, and the log held only the sum. One line per upload splits it: the
  // sign-in, the wait for the answer, and the backend's own share (its Server-Timing), numbers only.
  describe('says where an upload\'s time went', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }) })
    afterEach(() => { vi.useRealTimers() })
    const timed = (serverTiming?: string) => new Response(JSON.stringify({ success: true, data: { transcript: 'a test sentence' } }), {
      headers: { 'content-type': 'application/json', ...(serverTiming ? { 'server-timing': serverTiming } : {}) },
    })
    const after = <T>(ms: number, value: T) => async () => { vi.advanceTimersByTime(ms); return value }
    const said = (log: ReturnType<typeof vi.fn>) => log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('cable: stt '))

    it('the sign-in, the wait and the backend\'s parts; another service\'s entry is left out', async () => {
      const { host, fetchMock, log } = setup()
      auth.accessToken.mockImplementation(after(30, 'test-access-token'))
      fetchMock.mockImplementation(after(12_000,
        timed('cfL4;desc="?proto=TCP&rtt=175", read;dur=400, quota;dur=20, stt;dur=11000, total;dur=11500')))
      await expect(host.transcribe(pcm, 16000, 'vi')).resolves.toEqual({ transcript: 'a test sentence', fallback: false })
      expect(said(log)).toEqual(['cable: stt token=30ms wait=12000ms posts=1 · server read=400ms quota=20ms stt=11000ms total=11500ms'])
    })

    it('both posts of a refused sign-in in one wait', async () => {
      const { host, fetchMock, log } = setup()
      fetchMock.mockImplementationOnce(after(300, rejected(401, 'UNAUTHORIZED')))
        .mockImplementationOnce(after(2_000, timed('read;dur=100, quota;dur=10, stt;dur=1500, total;dur=1700')))
      await host.transcribe(pcm, 16000, 'vi')
      expect(said(log)).toEqual(['cable: stt token=0ms wait=2300ms posts=2 · server read=100ms quota=10ms stt=1500ms total=1700ms'])
    })

    it('an older backend, a value that is not a number, and a post that failed', async () => {
      const { host, fetchMock, log } = setup()
      fetchMock.mockImplementationOnce(after(2_500, timed()))
        .mockImplementationOnce(after(2_500, timed('stt;dur=test-access-token, read;dur=private words')))
        .mockImplementationOnce(async () => { vi.advanceTimersByTime(10_500); throw new TypeError('fetch failed') })
      await host.transcribe(pcm, 16000, 'vi')
      await host.transcribe(pcm, 16000, 'vi')
      await expect(host.transcribe(pcm, 16000, 'vi')).rejects.toThrow('fetch failed')
      expect(said(log)).toEqual([
        'cable: stt token=0ms wait=2500ms posts=1 · server none',
        'cable: stt token=0ms wait=2500ms posts=1 · server none',
        'cable: stt token=0ms wait=10500ms posts=1 · failed',
      ])
    })
  })

  it('does not start an upload while signed out', async () => {
    const { host, fetchMock } = setup()
    auth.session = null
    await expect(host.transcribe(pcm, 16000, 'en')).rejects.toThrow('Sign in on your computer')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // #5352: a 200 with success:false comes from something in between (a proxy, an older backend), and its message is
  // that program's words: the device gets a fixed line chosen by the code, and the log only the code.
  it.each([
    ['STT_FAILED', 'stt_failed', 'Transcription failed. Try again', 'STT_FAILED'],
    ['AUTONOMOUS_ENV_MISMATCH', 'sign_in', 'Sign in again on your computer to use voice', 'AUTONOMOUS_ENV_MISMATCH'],
    ['UNAUTHORIZED', 'sign_in', 'Sign in again on your computer to use voice', 'UNAUTHORIZED'],
    [undefined, 'stt_failed', 'Transcription failed. Try again', 'unknown'],
    ['test-access-token', 'stt_failed', 'Transcription failed. Try again', 'unknown'],
  ] as const)('a 200 that says success:false shows a fixed line by its code, never its words (#5352): %s', async (code, kind, message, logged) => {
    const { host, fetchMock, log } = setup()
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: false, error: { code, message: OUTSIDE } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }))
    const upload = host.transcribe(pcm, 16000, 'en')
    await expect(upload).rejects.toBeInstanceOf(DeviceLine)
    await expect(upload).rejects.toMatchObject({ kind, message })
    expect(log).toHaveBeenCalledWith(`cable: stt failed code=${logged}`)
    expect(JSON.stringify(log.mock.calls)).not.toContain(MARKER)
  })

  // #5352: the session's refusal carries the backend's or SSO's words inside a terminal sentence ("Run harness login").
  it.each([
    ['MISSING', 'sign_in', 'Sign in again on your computer to use voice'],
    ['INVALID_REFRESH', 'sign_in', 'Sign in again on your computer to use voice'],
    ['SIGN_IN_AGAIN', 'sign_in', 'Sign in again on your computer to use voice'],
    ['UNAVAILABLE', 'voice_unavailable', 'Voice service unavailable. Try again'],
    ['Error', 'voice_unavailable', 'Voice service unavailable. Try again'],
  ] as const)('a sign-in the session refuses asks to sign in again; any other token failure says unavailable (#5352): %s', async (code, kind, message) => {
    const { host, fetchMock, log } = setup()
    auth.accessToken.mockRejectedValue(code === 'Error' ? new Error(OUTSIDE) : new AuthSessionError(`${OUTSIDE} Run harness login.`, code))
    const upload = host.transcribe(pcm, 16000, 'en')
    await expect(upload).rejects.toBeInstanceOf(DeviceLine)
    await expect(upload).rejects.toMatchObject({ kind, message })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(`cable: stt token failed code=${code}`)
    const lines = log.mock.calls.map(([line]) => String(line))
    expect(lines.some((line) => /^cable: stt token=\d+ms wait=\d+ms posts=0 · failed$/.test(line))).toBe(true)
    expect(JSON.stringify(log.mock.calls)).not.toContain(MARKER)
  })

  it('a refresh refused after a 401 asks to sign in again, and the upload line counts the post (#5352)', async () => {
    const { host, fetchMock, log } = setup()
    auth.accessToken.mockResolvedValueOnce('old-token').mockRejectedValueOnce(new AuthSessionError(OUTSIDE, 'INVALID_REFRESH'))
    fetchMock.mockResolvedValue(rejected(401, 'UNAUTHORIZED'))
    const upload = host.transcribe(pcm, 16000, 'en')
    await expect(upload).rejects.toBeInstanceOf(DeviceLine)
    await expect(upload).rejects.toMatchObject({ kind: 'sign_in', message: 'Sign in again on your computer to use voice' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(log.mock.calls.some(([line]) => /posts=1 · failed$/.test(String(line)))).toBe(true)
    expect(JSON.stringify(log.mock.calls)).not.toContain(MARKER)
  })

  // Every line transcribe() writes is the daemon's own, so the voice catch-all shows it rather than its generic one.
  it.each([
    ['401 twice', () => rejected(401, 'UNAUTHORIZED'), 'sign_in', 'Sign in again on your computer to use voice'],
    ['a 403 env mismatch', () => rejected(403, 'AUTONOMOUS_ENV_MISMATCH'), 'sign_in', 'Sign in again on your computer to use voice'],
    ['the 403 HTML challenge', () => new Response('<html>private request echo test-access-token</html>', {
      status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge', 'cf-ray': '0123456789abcdef-HKG' },
    }), 'upload_refused', 'Voice service rejected upload (403). Try again'],
    ['a 429 for the day\'s voice used up (#6102)', () => rejected(429, 'DAILY_VOICE_LIMIT_REACHED'), 'voice_limit', 'Daily voice limit reached'],
    ['a 429 with another code', () => rejected(429, 'RATE_LIMITED'), 'quota', 'Voice service busy. Try again shortly'],
    ['a 429 with no JSON body', () => new Response('too many requests', { status: 429 }), 'quota', 'Voice service busy. Try again shortly'],
    ['a 503', () => rejected(503, 'X'), 'voice_unavailable', 'Voice service unavailable. Try again'],
    ['a 418', () => rejected(418, 'X'), 'stt_http', 'Transcription failed (HTTP 418)'],
  ] as const)('every line it writes is a known line (#5352): %s', async (_name, answer, kind, message) => {
    const { host, fetchMock } = setup()
    fetchMock.mockImplementation(async () => answer())
    const upload = host.transcribe(pcm, 16000, 'en')
    await expect(upload).rejects.toBeInstanceOf(DeviceLine)
    await expect(upload).rejects.toMatchObject({ kind, message })
  })

  it('the signed-out line is a known line (#5352)', async () => {
    const { host } = setup()
    auth.session = null
    const upload = host.transcribe(pcm, 16000, 'en')
    await expect(upload).rejects.toBeInstanceOf(DeviceLine)
    await expect(upload).rejects.toMatchObject({ kind: 'signed_out', message: 'Sign in on your computer to use voice' })
  })
})

/** A port whose two ends are both in this process: the dial speaks with `say`, and `sent` is what it was told. */
class LoopbackPort implements CablePort {
  readonly path = '/dev/loopback'
  isOpen = true
  readonly sent: Array<Record<string, unknown>> = []
  private decoder = new CableDecoder()
  constructor(private readonly onData: (chunk: Buffer) => void) {}
  async write(bytes: Uint8Array): Promise<void> {
    this.decoder.feed(Buffer.from(bytes), (frame) => {
      if (frame.type === CableType.Json) this.sent.push(JSON.parse(Buffer.from(frame.payload).toString('utf8')))
    })
  }
  async close(): Promise<void> { this.isOpen = false }
  say(msg: Record<string, unknown>): void {
    this.onData(Buffer.from(encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify(msg), 'utf8'))))
  }
  pcm(bytes: Buffer): void { this.onData(Buffer.from(encodeCableFrame(CableType.Pcm, bytes))) }
  voice(): Array<Record<string, unknown>> { return this.sent.filter((m) => String(m.t).startsWith('voice.')) }
}

const agents: CableAgent[] = [{ id: 'a1', name: 'Fix login screen', engine: 'claude' },
  { id: 'a2', name: 'Device firmware voice', engine: 'codex' }]

async function talk(over: Partial<CableHost> = {}) {
  const voiceEnded = vi.fn()
  const host = {
    localMachine: () => ({ id: 'mac-local', name: 'MacBook Pro' }),
    listMachines: async () => ({ machines: [], source: 'backend' as const }),
    selectedMachine: () => 'mac-local', selectMachine: async () => ({ ok: true as const }),
    listSwarms: () => ({ selected: '', swarms: [], tiles: [] }), selectSwarm: vi.fn(), listUnread: () => [],
    appName: () => 'harness', voiceLang: () => 'en', listAgents: async () => agents, agentTotal: () => agents.length,
    activeSwarm: () => '', describe: () => undefined, sendTurn: vi.fn(), stopTurn: vi.fn(), scrolled: vi.fn(),
    answer: vi.fn(), focus: vi.fn(), openAgent: vi.fn(), updateAgent: vi.fn(), listModels: async () => [],
    recentSummaries: async () => [], log: () => {},
    forkAgent: async () => ({ ok: false as const, error: 'no' }),
    transcribe: async () => transcription('fix the login screen'),
    route: async () => ({ agentId: 'a1', confidence: 0.9, reason: 'matched' }),
    voiceEnded,
    ...over,
  } as CableHost
  let port!: LoopbackPort
  let closed!: (why: string) => void
  const session = new CableSession(host, new DialLog(mkdtempSync(join(tmpdir(), 'cable-voice-'))), async (onData, onClosed) => {
    port = new LoopbackPort(onData)
    closed = onClosed
    return port
  })
  session.start()
  onTestFinished(() => session.stop())
  await vi.waitFor(() => expect(port).toBeDefined())
  /** One recording, from the press to the release. */
  const speak = (begin: Record<string, unknown> = {}, end: Record<string, unknown> = {}) => {
    port.say({ t: 'voice.begin', uploadId: 'u1', ...begin })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end', ...end })
  }
  /** The dial's answer has come, and the turn's end has been reported. */
  const answered = () => vi.waitFor(() => {
    expect(port.voice()).toHaveLength(1)
    expect(host.voiceEnded).toHaveBeenCalled()
  })
  /** The port closes under the session, as an unplugged dial's does. */
  const unplug = () => closed('unplugged')
  return { port, host, voiceEnded, speak, answered, unplug }
}

// The dial's usage counts (docs/plans/2026-11-23-dial-usage-counts-design.md): each voice turn reports one end, at the
// exit that decides it, and a count never changes what the dial is told.
describe('each voice turn reports one end', () => {
  it('each voice turn reports one end: sent to the agent named', async () => {
    const { voiceEnded, speak, answered } = await talk()
    speak({ agentId: 'a2' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'sent', agentId: 'a2', since: expect.any(Number), spoken: expect.any(Number), seconds: 0.4 }]])
  })

  it('each voice turn reports one end: sent to the router\'s pick', async () => {
    const { voiceEnded, speak, answered } = await talk()
    speak(); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'sent', agentId: 'a1', since: expect.any(Number), spoken: expect.any(Number), seconds: 0.4 }]])
  })

  // The agent's turn the words start may come before the dial is answered: it must find the voice sent.
  it('each voice turn reports one end: sent, before the dial is answered', async () => {
    let told = () => -1
    const toldAtEnd: number[] = []
    const { port, speak, answered } = await talk({ voiceEnded: vi.fn(() => { toldAtEnd.push(told()) }) })
    told = () => port.voice().length
    speak({ agentId: 'a1' }); await answered()
    expect(toldAtEnd).toEqual([0])
  })

  it('each voice turn reports one end: sent by the window', async () => {
    const { voiceEnded, speak, answered } = await talk({ routeInWindow: async () => ({ t: 'sent', agentId: 'a2' }) })
    speak(); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'sent', agentId: 'a2', since: expect.any(Number), spoken: expect.any(Number), seconds: 0.4 }]])
  })

  // The words may start the agent's turn before the send returns (`codex queue`): the end says when the send began.
  it.each(['direct', 'window'] as const)('each voice turn reports one end: sent, since the %s send began', async (way) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    let sendBegan = 0
    // A send that takes a second.
    const slow = () => { sendBegan = Date.now(); vi.setSystemTime(sendBegan + 1_000) }
    const { voiceEnded, speak, answered } = await talk(way === 'direct'
      ? { sendTurn: vi.fn(async () => { slow() }) }
      : { routeInWindow: async () => { slow(); return { t: 'sent' as const, agentId: 'a2' } } })
    const spoken = Date.now()
    speak(way === 'direct' ? { agentId: 'a2' } : {}); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'sent', agentId: 'a2', since: expect.any(Number), spoken: expect.any(Number), seconds: 0.4 }]])
    const { since } = voiceEnded.mock.calls[0][0] as { since: number }
    expect(since).toBeGreaterThanOrEqual(spoken)
    expect(since).toBeLessThanOrEqual(sendBegan)
  })

  // A wait opened while the words are transcribed is not one they answer: the end says when the recording ended too.
  it.each(['direct', 'window'] as const)('each voice turn reports one end: sent, spoken as the recording ended (%s)', async (way) => {
    // A clock of its own: vi.waitFor moves Vitest's faked one at each of its tries.
    let clock = Date.now()
    const date = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    onTestFinished(() => { date.mockRestore() })
    const takes = (ms: number) => { clock += ms }
    const { port, voiceEnded, answered } = await talk({
      transcribe: async () => { takes(2_000); return transcription('fix the login screen') },
      ...(way === 'direct' ? { sendTurn: vi.fn(async () => { takes(1_000) }) }
        : { routeInWindow: async () => { takes(1_000); return { t: 'sent' as const, agentId: 'a2' } } }),
    })
    port.say({ t: 'voice.begin', uploadId: 'u1', ...(way === 'direct' ? { agentId: 'a2' } : {}) })
    for (const frame of heardClip()) port.pcm(frame)
    takes(3_000)
    const spoken = clock
    port.say({ t: 'voice.end' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'sent', agentId: 'a2', since: spoken + 2_000, spoken, seconds: 0.4 }]])
  })

  // The window delivers what it picks: an abort while it picks does not take the words back.
  it('each voice turn reports one end: sent by the window, though aborted while it picked', async () => {
    let picked!: (route: WindowRoute) => void
    const routeInWindow = vi.fn(() => new Promise<WindowRoute>((resolve) => { picked = resolve }))
    const { port, voiceEnded, speak } = await talk({ routeInWindow })
    speak()
    await vi.waitFor(() => expect(routeInWindow).toHaveBeenCalled())
    port.say({ t: 'voice.abort', uploadId: 'u1' })
    picked({ t: 'sent', agentId: 'a2' })
    await vi.waitFor(() => expect(voiceEnded).toHaveBeenCalled())
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'sent', agentId: 'a2', since: expect.any(Number), spoken: expect.any(Number), seconds: 0.4 }]])
  })

  it('each voice turn reports one end: cancelled in the window', async () => {
    const { voiceEnded, speak, answered } = await talk({ routeInWindow: async () => ({ t: 'cancelled' }) })
    speak(); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'cancelled' }]])
  })

  it('each voice turn reports one end: window_busy', async () => {
    const { voiceEnded, speak, answered } = await talk({ routeInWindow: async () => ({ t: 'abandoned' }) })
    speak(); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'window_busy' }]])
  })

  it('each voice turn reports one end: cancelled while recording', async () => {
    const { port, voiceEnded } = await talk()
    port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' })
    port.say({ t: 'voice.abort', uploadId: 'u1' })
    await vi.waitFor(() => expect(voiceEnded).toHaveBeenCalled())
    port.say({ t: 'voice.abort', uploadId: 'u1' })
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'cancelled', agentId: 'a1' }]])
  })

  it('each voice turn reports one end: cancelled while transcribing', async () => {
    let heard!: (answer: Transcription) => void
    const transcribe = vi.fn(() => new Promise<Transcription>((resolve) => { heard = resolve }))
    const { port, host, voiceEnded, speak } = await talk({ transcribe })
    speak({ agentId: 'a1' })
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalled())
    port.say({ t: 'voice.abort', uploadId: 'u1' })
    heard(transcription('fix the login screen'))
    await vi.waitFor(() => expect(voiceEnded).toHaveBeenCalled())
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'cancelled', agentId: 'a1' }]])
    expect(host.sendTurn).not.toHaveBeenCalled()
  })

  it('each voice turn reports one end: a recording a newer one replaced is cancelled', async () => {
    const { port, voiceEnded, answered } = await talk()
    port.say({ t: 'voice.begin', uploadId: 'old', agentId: 'a1' })
    port.say({ t: 'voice.begin', uploadId: 'new', agentId: 'a2' })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'cancelled', agentId: 'a1' }], [{ outcome: 'sent', agentId: 'a2', since: expect.any(Number), spoken: expect.any(Number), seconds: 0.4 }]])
  })

  it('each voice turn reports one end: cancelled, the port closed while recording', async () => {
    const { port, voiceEnded, unplug } = await talk()
    port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' })
    for (const frame of heardClip()) port.pcm(frame)
    unplug()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'cancelled', agentId: 'a1' }]])
  })

  // #6430: a dial that crashed while recording comes back on the same open port. It asks for the machines at each new
  // session, after a boot of 2.5 s in which it sends no audio.
  const laterBy = () => {
    let later = 0
    const real = performance.now.bind(performance)
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => real() + later)
    onTestFinished(() => { spy.mockRestore() })
    return (ms: number) => { later += ms }
  }
  const HELLO = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.18' }
  const toasts = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'toast').map((m) => m.text)

  it('each voice turn reports one end: failed at once when the dial restarts while recording, and the person is told', async () => {
    const wait = laterBy()
    const { port, host, voiceEnded, speak } = await talk()
    port.say(HELLO)
    port.say({ t: 'voice.begin', uploadId: 'old', agentId: 'a1' })
    for (const frame of heardClip()) port.pcm(frame)
    wait(4_000)
    port.say(HELLO)
    port.say({ t: 'machines.list' })
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'unlisted', agentId: 'a1' }]])
    // Not before its lists: a dial that just booted goes Home as the first one lands, whatever it shows.
    port.say({ t: 'agents.list' })
    await vi.waitFor(() => expect(port.sent.some((m) => m.t === 'agents.end')).toBe(true))
    expect(toasts(port)).toEqual([])
    await vi.waitFor(() => expect(toasts(port)).toEqual(['Voice not sent. Say it again.']), { timeout: 5_000 })
    expect(host.sendTurn).not.toHaveBeenCalled()
    // Said once: the next recording ends its own turn alone.
    speak({ agentId: 'a2' })
    await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledTimes(1))
    expect(voiceEnded.mock.calls.map(([end]) => end.outcome)).toEqual(['failed', 'sent'])
    expect(toasts(port)).toHaveLength(1)
  })

  // A cable lost for a moment ends the recording on the dial, and its abort can go with it; its last audio comes with the
  // new session, so only the silence after it tells.
  it('each voice turn reports one end: failed a second into a new session whose recording sends no more', async () => {
    const { port, voiceEnded } = await talk()
    port.say(HELLO)
    await vi.waitFor(() => expect(port.sent.some((m) => m.t === 'agents.end')).toBe(true))
    port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' })
    for (const frame of heardClip()) port.pcm(frame)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => { vi.useRealTimers() })
    port.say({ t: 'machines.list' })
    expect(voiceEnded).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'unlisted', agentId: 'a1' }]])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(toasts(port)).toEqual(['Voice not sent. Say it again.'])
  })

  it('says nothing of a lost recording once the person records again', async () => {
    const wait = laterBy()
    const { port, voiceEnded } = await talk()
    port.say(HELLO)
    await vi.waitFor(() => expect(port.sent.some((m) => m.t === 'agents.end')).toBe(true))
    port.say({ t: 'voice.begin', uploadId: 'old', agentId: 'a1' })
    wait(4_000)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => { vi.useRealTimers() })
    port.say({ t: 'machines.list' })
    expect(voiceEnded).toHaveBeenCalledTimes(1)
    port.say({ t: 'voice.begin', uploadId: 'new', agentId: 'a1' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(toasts(port)).toEqual([])
  })

  // The dial greets every 15 s while its session is up, and may start a new session with no restart, as it misread the bus.
  it.each(['a keepalive hello', 'a new session with its audio still coming'])('a recording goes on through %s', async (what) => {
    const wait = laterBy()
    const { port, host, voiceEnded, answered } = await talk()
    port.say(HELLO)
    port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' })
    if (what === 'a keepalive hello') wait(16_000)
    for (const frame of heardClip()) port.pcm(frame)
    if (what === 'a keepalive hello') wait(4_000)
    port.say(HELLO)
    if (what !== 'a keepalive hello') {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      onTestFinished(() => { vi.useRealTimers() })
      port.say({ t: 'machines.list' })
      port.pcm(heardClip()[0]!)
      await vi.advanceTimersByTimeAsync(2_000)
      vi.useRealTimers()
    }
    port.say({ t: 'voice.end' }); await answered()
    expect(voiceEnded.mock.calls.map(([end]) => end.outcome)).toEqual(['sent'])
    expect(host.sendTurn).toHaveBeenCalledTimes(1)
    expect(toasts(port)).toEqual([])
  })

  it('each voice turn reports one end: cancelled, its carried text dropped while recording', async () => {
    const { port, voiceEnded } = await talk()
    port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1', carryId: 'c1' })
    port.say({ t: 'carry.cancel', carryId: 'c1' })
    await vi.waitFor(() => expect(voiceEnded).toHaveBeenCalled())
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'cancelled', agentId: 'a1' }]])
  })

  it('each voice turn reports one end: too_long, a recording past the length cap', async () => {
    const { port, voiceEnded, answered } = await talk()
    port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' })
    const frame = Buffer.alloc(8_000, 7)
    // 615 s of 16 kHz audio, then a byte more.
    const bytes = 615 * 32_000 + 1
    for (let at = 0; at < bytes; at += frame.length) port.pcm(frame.subarray(0, Math.min(frame.length, bytes - at)))
    port.say({ t: 'voice.end' })
    await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'too_long', agentId: 'a1' }]])
  }, 60_000)

  it('each voice turn reports one end: cancelled, a recording refused at its begin then aborted or replaced', async () => {
    const capsOf = (id: string) => id === 'a1' ? 's' : 'svfa'
    const aborted = await talk({ capsOf })
    aborted.port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' })
    aborted.port.say({ t: 'voice.abort', uploadId: 'u1' })
    await vi.waitFor(() => expect(aborted.voiceEnded).toHaveBeenCalled())
    expect(aborted.voiceEnded.mock.calls).toEqual([[{ outcome: 'cancelled', agentId: 'a1' }]])

    const replaced = await talk({ capsOf })
    replaced.port.say({ t: 'voice.begin', uploadId: 'old', agentId: 'a1' })
    replaced.speak({ agentId: 'a2' }); await replaced.answered()
    expect(replaced.voiceEnded.mock.calls).toEqual([[{ outcome: 'cancelled', agentId: 'a1' }], [{ outcome: 'sent', agentId: 'a2', since: expect.any(Number), spoken: expect.any(Number), seconds: 0.4 }]])
  })

  it('each voice turn reports one end: other, a form field\'s recording aborted', async () => {
    const { port, voiceEnded } = await talk()
    port.say({ t: 'voice.begin', uploadId: 'u1', formId: 'form-one', formRevision: 2 })
    port.say({ t: 'voice.abort', uploadId: 'u1' })
    await vi.waitFor(() => expect(voiceEnded).toHaveBeenCalled())
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'other' }]])
  })

  it('each voice turn reports one end: no_agent, the carried text\'s recipient gone', async () => {
    const selectPassage = vi.fn<NonNullable<CableHost['selectPassage']>>(async (command) => command.op === 'pin'
      ? { ok: true, selectionId: 'p', revision: 2, rows: 1, extending: false, excerpt: 'source', text: 'source' }
      : { ok: false, error: 'Closed' })
    const { port, voiceEnded, speak, answered } = await talk({ selectPassage })
    port.say({ t: 'carry.prepare', carryId: 'c1', requestId: 'r', agentId: 'a1', selectionId: 'p', revision: 1 })
    await vi.waitFor(() => expect(port.sent.some((m) => m.t === 'carry.state' && m.active === true)).toBe(true))
    speak({ agentId: 'a3', carryId: 'c1' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'no_agent', agentId: 'a3' }]])
  })

  it('each voice turn reports one end: unlisted, carried text gone at the begin', async () => {
    const { voiceEnded, speak, answered } = await talk()
    speak({ agentId: 'a1', carryId: 'missing' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'unlisted', agentId: 'a1' }]])
  })

  it('each voice turn reports one end: unlisted, selected text that could not be pinned', async () => {
    const { voiceEnded, speak, answered } = await talk({ selectPassage: async () => ({ ok: false, error: 'Gone' }) })
    speak({ agentId: 'a1', selectionId: 's1', selectionRevision: 1 }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'unlisted', agentId: 'a1' }]])
  })

  it('each voice turn reports one end: no_audio, nothing recorded', async () => {
    const { port, voiceEnded, answered } = await talk()
    port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' }); port.say({ t: 'voice.end' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'no_audio', agentId: 'a1' }]])
  })

  // No speech in either: a press with nothing said, told apart at a second (#6372).
  it('each voice turn reports one end: silent from a second on, too_short under it, with no speech', async () => {
    // A second of silence: long enough to be sent, and the transcriber answers it with nothing.
    const silentTranscribe = vi.fn(async () => transcription(''))
    const silent = await talk({ transcribe: silentTranscribe })
    silent.port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' })
    for (let at = 0; at < 32_000; at += 8_000) silent.port.pcm(Buffer.alloc(8_000))
    silent.port.say({ t: 'voice.end' }); await silent.answered()
    expect(silentTranscribe).toHaveBeenCalledOnce()
    expect(silent.voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'silent', agentId: 'a1' }]])

    // 100 ms, loud: a tap, under the gate's 320 ms, and under a second, so it is never sent.
    const shortTranscribe = vi.fn(async () => transcription(''))
    const short = await talk({ transcribe: shortTranscribe })
    short.port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' })
    short.port.pcm(Buffer.alloc(3200, 7))
    short.port.say({ t: 'voice.end' }); await short.answered()
    expect(shortTranscribe).not.toHaveBeenCalled()
    expect(short.voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'too_short', agentId: 'a1' }]])
  })

  // Speech the transcriber wrote nothing for: seen on a dial as loud clipped speech Deepgram returned empty.
  it('each voice turn reports one end: speech_no_words, an empty transcript of 400 ms of loud audio', async () => {
    const { port, voiceEnded, answered } = await talk({ transcribe: async () => transcription('') })
    port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'speech_no_words', agentId: 'a1' }]])
  })

  it('each voice turn reports one end: transcribe_failed', async () => {
    const { voiceEnded, speak, answered } = await talk({ transcribe: async () => { throw new Error('Voice is busy') } })
    speak({ agentId: 'a1' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'transcribe_failed', agentId: 'a1' }]])
  })

  it('each voice turn reports one end: route_failed', async () => {
    const { voiceEnded, speak, answered } = await talk({ route: async () => { throw new Error('Routing is down') } })
    speak(); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'route_failed' }]])
  })

  it('each voice turn reports one end: no_agent', async () => {
    const { voiceEnded, speak, answered } = await talk({ route: async () => ({ agentId: '', confidence: 0, reason: '' }) })
    speak(); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'no_agent' }]])
  })

  it('each voice turn reports one end: refused by the agent', async () => {
    const { voiceEnded, speak, answered } = await talk({ sendTurn: async () => ({ ok: false, message: 'Busy' }) })
    speak({ agentId: 'a1' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'refused', agentId: 'a1' }]])
  })

  it('each voice turn reports one end: refused, an agent that takes no voice', async () => {
    const transcribe = vi.fn(async () => transcription('fix the login screen'))
    const { voiceEnded, speak, answered } = await talk({ transcribe, capsOf: () => 's' })
    speak({ agentId: 'a1' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'refused', agentId: 'a1' }]])
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('each voice turn reports one end: send_failed', async () => {
    const { voiceEnded, speak, answered } = await talk({ sendTurn: async () => { throw new Error('gone') } })
    speak({ agentId: 'a1' }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'send_failed', agentId: 'a1' }]])
  })

  it('each voice turn reports one end: other, a draft to review', async () => {
    const { host, voiceEnded, speak, answered } = await talk()
    speak({ agentId: 'a1' }, { review: true }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'other' }]])
    expect(host.sendTurn).not.toHaveBeenCalled()
  })

  it('each voice turn reports one end: other, a form field', async () => {
    const form = vi.fn(async (c: import('./windowForm.js').FormCommand) => ({ ok: true, active: true, canQuery: true,
      queryId: c.queryId, revision: 2 }))
    const { voiceEnded, speak, answered } = await talk({ form })
    speak({ formId: 'form-one', formRevision: 2 }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'other' }]])
  })

  it('each voice turn reports one end: other, a search', async () => {
    const { voiceEnded, speak, answered } = await talk({ selectPassage: async () => ({ ok: false, error: 'Gone' }) })
    speak({ agentId: 'a1', searchId: 'find-one', searchRevision: 1 }); await answered()
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'other' }]])
  })

  it('each voice turn reports one end: unlisted, an error of this daemon\'s own, still thrown', async () => {
    const onFault = vi.fn()
    const { voiceEnded, speak } = await talk({ onFault, listAgents: async () => { throw new Error('the list broke') } })
    speak({ agentId: 'a1' })
    await vi.waitFor(() => expect(onFault).toHaveBeenCalled())
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'unlisted', agentId: 'a1' }]])
  })

  it('a count that throws changes nothing the dial is told', async () => {
    const { port, host, speak, answered } = await talk({ voiceEnded: vi.fn(() => { throw new Error('count failed') }) })
    speak({ agentId: 'a1' }); await answered()
    expect(host.sendTurn).toHaveBeenCalledWith('a1', 'fix the login screen', undefined, expect.objectContaining({ device: expect.any(String) }))
    expect(port.voice()).toEqual([expect.objectContaining({ t: 'voice.transcript', agentId: 'a1' })])
  })
})

// #5475: the Pro and the Max send a clip in 1024 B frames, ~31 a second, and the rest at the end: each is taken whole.
describe('PCM frames of the Pro and the Max', () => {
  it('1024 B frames between voice.begin and voice.end, then a 320 B rest, are decoded and counted whole', async () => {
    const heard: number[] = []
    const { port, voiceEnded, answered } = await talk({ transcribe: async (pcm) => { heard.push(pcm.length); return transcription('fix the login screen') } })
    port.say({ t: 'voice.begin', uploadId: 'u1', agentId: 'a1' })
    for (let i = 0; i < 32; i++) port.pcm(Buffer.alloc(1024, 7))
    port.pcm(Buffer.alloc(320, 7))
    port.say({ t: 'voice.end' }); await answered()
    expect(heard).toEqual([32 * 1024 + 320])
    expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'sent', agentId: 'a1', since: expect.any(Number), spoken: expect.any(Number), seconds: 1.034 }]])
  })
})

// #5352: any error's message can hold another program's words (a provider's, a proxy's page), so the two voice
// catch-alls show only a line this daemon wrote, a DeviceLine, and otherwise a fixed one; the log names only the kind.
describe('a voice failure shows a known line, never outside words (#5352)', () => {
  const FAILED = 'Voice failed. Try again.'
  const seen = (lines: string[], port: LoopbackPort) => JSON.stringify([lines, port.sent])

  it.each([
    ['Error', () => new Error(OUTSIDE)],
    ['TypeError', () => new TypeError('fetch failed')],
  ] as const)('an unknown error behind the transcription shows the fixed line; the log keeps its kind: %s', async (kind, thrown) => {
    const lines: string[] = []
    const { port, speak, answered } = await talk({ transcribe: async () => { throw thrown() }, log: (line) => lines.push(line) })
    speak({ agentId: 'a1' }); await answered()
    expect(port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: FAILED }])
    expect(lines).toContain(`cable: voice stt failed kind=${kind}`)
    expect(lines).toContain(`cable: voice → error "${FAILED}"`)
    expect(seen(lines, port)).not.toContain(MARKER)
  })

  it('an unknown error behind the route shows the fixed line; the log keeps its kind', async () => {
    const lines: string[] = []
    const { port, speak, answered } = await talk({ route: async () => { throw new Error(OUTSIDE) }, log: (line) => lines.push(line) })
    speak(); await answered()
    expect(port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: FAILED }])
    expect(lines).toContain('cable: voice route failed kind=Error')
    expect(lines).toContain(`cable: voice → error "${FAILED}"`)
    expect(seen(lines, port)).not.toContain(MARKER)
  })

  it('a known line behind either catch shows its own words', async () => {
    const lines: string[] = []
    const stt = await talk({ transcribe: async () => { throw new DeviceLine('quota') },
      log: (line) => lines.push(line) })
    stt.speak({ agentId: 'a1' }); await stt.answered()
    expect(stt.port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: 'Voice service busy. Try again shortly' }])
    expect(lines).toContain('cable: voice stt failed kind=quota')

    const routed = await talk({ route: async () => { throw new DeviceLine('voice_unavailable') },
      log: (line) => lines.push(line) })
    routed.speak(); await routed.answered()
    expect(routed.port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: 'Voice service unavailable. Try again' }])
    expect(lines).toContain('cable: voice route failed kind=voice_unavailable')
  })

  // What must not break: every line transcribe() writes is the daemon's own, so it still reaches the glass.
  it.each([
    ['401 twice', (real: ReturnType<typeof setup>) => real.fetchMock.mockImplementation(async () => rejected(401, 'UNAUTHORIZED')),
      'Sign in again on your computer to use voice'],
    ['a 429', (real: ReturnType<typeof setup>) => real.fetchMock.mockImplementation(async () => rejected(429, 'X')),
      'Voice service busy. Try again shortly'],
    ['a sign-in the session refuses', () => auth.accessToken.mockRejectedValue(new AuthSessionError(OUTSIDE, 'MISSING')),
      'Sign in again on your computer to use voice'],
  ] as const)("the transcriber's own lines still reach the dial: %s", async (_name, answer, message) => {
    const real = setup()
    answer(real)
    const { port, speak, answered } = await talk({ transcribe: (pcm, rate, lang, signal) => real.host.transcribe(pcm, rate, lang, signal) })
    speak({ agentId: 'a1' }); await answered()
    expect(port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message }])
  })

  // #6102: "busy, try again shortly" for a day's voice used up kept people trying. The log names the code, and none
  // of the answer's words are logged or shown.
  it('the day\'s voice used up says so on the dial, and the log names it (#6102)', async () => {
    const real = setup()
    real.fetchMock.mockImplementation(async () => rejected(429, 'DAILY_VOICE_LIMIT_REACHED', OUTSIDE))
    const lines: string[] = []
    const { port, speak, answered } = await talk({ transcribe: (pcm, rate, lang, signal) => real.host.transcribe(pcm, rate, lang, signal),
      log: (line) => lines.push(line) })
    speak({ agentId: 'a1' }); await answered()
    expect(port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: 'Daily voice limit reached' }])
    expect(real.log).toHaveBeenCalledWith('cable: stt HTTP 429 code=DAILY_VOICE_LIMIT_REACHED kind=json request=0123456789abcdef-HKG')
    expect(lines).toContain('cable: voice stt failed kind=voice_limit')
    expect(JSON.stringify([lines, port.sent, real.log.mock.calls])).not.toContain(MARKER)
  })

  // A captive portal or a proxy's page: res.json()'s SyntaxError quotes the page's first characters.
  it('a 200 page that is not JSON shows the fixed line, never the page', async () => {
    const real = setup()
    real.fetchMock.mockImplementation(async () => new Response(`<html>${OUTSIDE}</html>`, {
      status: 200, headers: { 'content-type': 'text/html' },
    }))
    const lines: string[] = []
    const { port, speak, answered } = await talk({ transcribe: (pcm, rate, lang, signal) => real.host.transcribe(pcm, rate, lang, signal),
      log: (line) => lines.push(line) })
    speak({ agentId: 'a1' }); await answered()
    expect(port.voice()).toEqual([{ t: 'voice.error', uploadId: 'u1', message: FAILED }])
    expect(lines).toContain('cable: voice stt failed kind=SyntaxError')
    const everything = JSON.stringify([lines, port.sent, real.log.mock.calls])
    expect(everything).not.toContain('<html')
    expect(everything).not.toContain(MARKER)
  })
})
