// POST /api/voice/stt — the phone's voice input and the cabled dial, transcribed on Harness's Deepgram key.
//
// Pinned here: that one account cannot spend that key without bound. A burst is cut at a per-minute cap,
// the account's plan bounds its seconds a day, and an upload the process-wide voice memory budget cannot
// hold is refused before it is buffered. Deepgram is never called for a refused clip, and every answered
// clip gives its memory back.
import http from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'

const authenticateAccessToken = vi.hoisted(() => vi.fn())
vi.mock('../lib/ssoAuth.js', async (importActual) => ({
  ...(await importActual<typeof import('../lib/ssoAuth.js')>()),
  authenticateAccessToken,
}))

const transcribeWavWithDeepgram = vi.hoisted(() => vi.fn())
vi.mock('../lib/deepgramWav.js', async (importActual) => ({
  ...(await importActual<typeof import('../lib/deepgramWav.js')>()),
  transcribeWavWithDeepgram,
}))

// The fallback's own client is pinned in lib/fallbackStt.test.ts; here only what the route does with its result.
const transcribeFallback = vi.hoisted(() => vi.fn())
vi.mock('../lib/fallbackStt.js', async (importActual) => ({
  ...(await importActual<typeof import('../lib/fallbackStt.js')>()),
  transcribeFallback,
}))

const recordVoiceUsage = vi.hoisted(() =>
  vi.fn<(userId: string, now: Date, increments: Array<[string, number]>) => Promise<void>>(async () => {}))
vi.mock('../lib/productUsage.js', () => ({ recordVoiceUsage }))

// The voice usage tables and the plan rows, in memory: enough of Prisma for lib/voiceQuota.ts.
interface MachineRow { userId: string; planId: string | null; deletedAt?: Date | null; billingStatus?: string | null; billingActivatedAt?: Date | null; autonomousEnv?: string }
interface PlanRow { id: string; autonomousEnv: string; isDefault: boolean; dailyVoiceLimitSeconds: number | null }
interface UsageRow { machineId: string; dayKey: string; usedMs: number; expiresAt: Date }
const store = vi.hoisted(() => ({
  machines: [] as MachineRow[],
  plans: [] as PlanRow[],
  usage: new Map<string, UsageRow>(),
  reservations: new Map<string, Record<string, unknown>>(),
}))

vi.mock('../lib/prisma.js', () => {
  const usageKey = (where: { machineId_dayKey?: { machineId: string; dayKey: string }; machineId?: string; dayKey?: string }) => {
    const k = where.machineId_dayKey ?? where
    return `${k.machineId}|${k.dayKey}`
  }
  const alive = (m: MachineRow) => m.deletedAt == null
  const db = {
    machine: {
      findUnique: async () => null,
      findMany: async ({ where }: { where: { userId: string } }) =>
        store.machines.filter((m) => m.userId === where.userId && alive(m)).map((m) => ({ ...m })),
    },
    subscriptionPlan: {
      findUnique: async ({ where }: { where: { id: string } }) => store.plans.find((p) => p.id === where.id) ?? null,
      findFirst: async ({ where }: { where: { autonomousEnv: string; isDefault: boolean } }) =>
        store.plans.find((p) => p.autonomousEnv === where.autonomousEnv && p.isDefault === where.isDefault) ?? null,
    },
    machineVoiceDailyUsage: {
      findUnique: async ({ where }: { where: { machineId_dayKey: { machineId: string; dayKey: string } } }) => {
        const row = store.usage.get(usageKey(where))
        return row ? { ...row } : null
      },
      upsert: async ({ where, create, update }: { where: { machineId_dayKey: { machineId: string; dayKey: string } }; create: UsageRow; update: { expiresAt: Date } }) => {
        const key = usageKey(where)
        const row = store.usage.get(key)
        if (row) row.expiresAt = update.expiresAt
        else store.usage.set(key, { ...create })
        return { ...store.usage.get(key)! }
      },
      updateMany: async ({ where, data }: { where: { machineId: string; dayKey: string; usedMs?: { lte?: number } }; data: { usedMs: { increment?: number; decrement?: number } } }) => {
        const row = store.usage.get(usageKey(where))
        if (!row) return { count: 0 }
        if (where.usedMs?.lte != null && row.usedMs > where.usedMs.lte) return { count: 0 }
        row.usedMs += data.usedMs.increment ?? -(data.usedMs.decrement ?? 0)
        return { count: 1 }
      },
    },
    machineVoiceReservation: {
      findUnique: async ({ where }: { where: { uploadId: string } }) => store.reservations.get(where.uploadId) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        store.reservations.set(String(data.uploadId), { ...data })
        return data
      },
      update: async ({ where, data }: { where: { uploadId: string }; data: Record<string, unknown> }) => {
        const next = { ...store.reservations.get(where.uploadId), ...data }
        store.reservations.set(where.uploadId, next)
        return next
      },
      updateMany: async ({ where, data }: { where: { uploadId: string; status?: string }; data: Record<string, unknown> }) => {
        const row = store.reservations.get(where.uploadId)
        if (!row || (where.status && row.status !== where.status)) return { count: 0 }
        store.reservations.set(where.uploadId, { ...row, ...data })
        return { count: 1 }
      },
    },
    $transaction: async (action: (tx: unknown) => Promise<unknown>) => action(db),
  }
  return { prisma: db, machineAlive: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] } }
})

import { voiceRoutes, VOICE_STT_PATH } from './voice.js'
import { DeepgramError, VOICE_WAV_LANGS } from '../lib/deepgramWav.js'
import { FALLBACK_MODEL } from '../lib/fallbackStt.js'
import { wavFile } from '../lib/wav.test-support.js'
import { errorHandler } from '../middlewares/errorHandler.js'
import { registerAuthMiddleware } from '../middlewares/authMiddleware.js'
import { env } from '../config/env.js'
import { releaseVoice, reserveVoice, voiceInflightBytes } from '../lib/voiceBudget.js'
import { logger } from '../utils/logger.js'

const FREE: PlanRow = { id: 'plan-free', autonomousEnv: 'prod', isDefault: true, dailyVoiceLimitSeconds: 30 * 60 }
const PRO: PlanRow = { id: 'plan-pro', autonomousEnv: 'prod', isDefault: false, dailyVoiceLimitSeconds: 30 * 60 }
const MAX: PlanRow = { id: 'plan-max', autonomousEnv: 'prod', isDefault: false, dailyVoiceLimitSeconds: 0 }

const BYTES_PER_SECOND = 16_000 * 2 // 16 kHz, mono, 16-bit: what the phone and the dial record

/** A WAV of [seconds] of silence, its header stating [sampleRate] and [format] (16 kHz PCM unless forged). */
function wav(seconds: number, sampleRate = 16_000, format = 1): Buffer {
  const data = Math.round(seconds * BYTES_PER_SECOND)
  const out = Buffer.alloc(44 + data)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(36 + data, 4)
  out.write('WAVE', 8, 'ascii')
  out.write('fmt ', 12, 'ascii')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(format, 20) // 1 = PCM
  out.writeUInt16LE(1, 22) // mono
  out.writeUInt32LE(sampleRate, 24)
  out.writeUInt32LE((sampleRate * 2) >>> 0, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36, 'ascii')
  out.writeUInt32LE(data, 40)
  return out
}

function multipart(file: Buffer, contentType = 'audio/wav'): { payload: Buffer; headers: Record<string, string> } {
  const boundary = 'harness-test-boundary'
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: ${contentType}\r\n\r\n`),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }
}

async function build(): Promise<FastifyInstance> {
  const app = Fastify()
  app.setErrorHandler(errorHandler)
  registerAuthMiddleware(app, authenticateAccessToken)
  await app.register(voiceRoutes)
  await app.ready()
  return app
}

const send = (app: FastifyInstance, file: Buffer, user = 'user-1', contentType = 'audio/wav', extra: Record<string, string | string[]> = {}) => {
  const { payload, headers } = multipart(file, contentType)
  return app.inject({
    method: 'POST',
    url: `${VOICE_STT_PATH}?lang=en`,
    payload,
    headers: { ...headers, ...extra, authorization: `Bearer token-of-${user}` },
  })
}

/** A clip of [seconds] (3 s unless said) posted with [query] as the whole query string. */
const ask = (app: FastifyInstance, query: string, user = 'user-1', extra: Record<string, string> = {}, seconds = 3) => {
  const { payload, headers } = multipart(wav(seconds))
  return app.inject({
    method: 'POST',
    url: `${VOICE_STT_PATH}?${query}`,
    payload,
    headers: { ...headers, ...extra, authorization: `Bearer token-of-${user}` },
  })
}

/** What the devices' upload sends (cli/src/lib/dialUsageContract.ts), and only it. */
const DIAL = { 'x-harness-voice-surface': 'dial' }

const usedSeconds = (user: string) => {
  const row = [...store.usage.values()].find((r) => r.machineId === `user:${user}`)
  return row ? row.usedMs / 1000 : 0
}

let app: FastifyInstance
const budget = env.VOICE_INFLIGHT_MAX_BYTES
// Off unless a test turns it on, so a local .env's key cannot change what these tests see.
const openRouterKey = env.JEV_OPENROUTER_API_KEY

beforeEach(async () => {
  vi.clearAllMocks()
  store.machines = []
  store.plans = [FREE, PRO, MAX]
  store.usage.clear()
  store.reservations.clear()
  env.VOICE_INFLIGHT_MAX_BYTES = budget
  env.JEV_OPENROUTER_API_KEY = undefined
  authenticateAccessToken.mockImplementation(async (token: string) => ({
    sub: token.replace('token-of-', ''), email: 'someone@example.com', role: 'user', autonomousEnv: 'prod',
  }))
  transcribeWavWithDeepgram.mockResolvedValue('hello there')
  app = await build()
})

afterEach(async () => {
  await app.close()
  env.VOICE_INFLIGHT_MAX_BYTES = budget
  env.JEV_OPENROUTER_API_KEY = openRouterKey
})

describe('POST /api/voice/stt', () => {
  it('transcribes a clip and charges its seconds to the account', async () => {
    const res = await send(app, wav(3))
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ success: true, data: { transcript: 'hello there', lang: 'en', fallback: false } })
    expect(transcribeWavWithDeepgram).toHaveBeenCalledTimes(1)
    expect(usedSeconds('user-1')).toBe(3)
  })

  // #5340: a 12 s wait for a 12 s clip, and only the sum in the daemon's log. The caller learns this side's share.
  describe('says where its time went', () => {
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

    it('in Server-Timing and its log line, numbers only, answered or failed', async () => {
      vi.useFakeTimers({ toFake: ['performance'] })
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
      const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
      transcribeWavWithDeepgram.mockImplementationOnce(async () => { vi.advanceTimersByTime(1_200); return 'hello there' })
      const res = await send(app, wav(3))
      expect(res.statusCode).toBe(200)
      expect(res.headers['server-timing']).toMatch(/^read;dur=\d+, quota;dur=\d+, stt;dur=1200, total;dur=\d+$/)
      expect(info).toHaveBeenCalledWith('voice-stt', expect.objectContaining({ sttMs: 1200, readMs: expect.any(Number), quotaMs: expect.any(Number) }))

      transcribeWavWithDeepgram.mockImplementationOnce(async () => { vi.advanceTimersByTime(60_000); throw new Error('Deepgram timed out') })
      const failed = await send(app, wav(3))
      expect(failed.statusCode).toBe(502)
      expect(failed.headers['server-timing']).toMatch(/^read;dur=\d+, quota;dur=\d+, stt;dur=60000, total;dur=\d+$/)
      expect(error).toHaveBeenCalledWith('voice-stt failed', expect.objectContaining({ sttMs: 60000 }))
    })
  })

  it('transcribes a clip in German when the caller says lang=de', async () => {
    const { payload, headers } = multipart(wav(2))
    const res = await app.inject({
      method: 'POST',
      url: `${VOICE_STT_PATH}?lang=de`,
      payload,
      headers: { ...headers, authorization: 'Bearer token-of-user-1' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().data.lang).toBe('de')
    expect(transcribeWavWithDeepgram).toHaveBeenCalledWith(expect.any(Buffer), 'audio/wav', 'de', 60_000)
  })

  describe('per-minute cap', () => {
    it('refuses a burst past the cap with 429 and never calls Deepgram for the refused clips', async () => {
      store.machines = [{ userId: 'user-1', planId: MAX.id }]
      const codes: number[] = []
      for (let i = 0; i < 14; i++) codes.push((await send(app, wav(1))).statusCode)
      expect(codes.slice(0, 10)).toEqual(Array(10).fill(200))
      expect(codes.slice(10)).toEqual(Array(4).fill(429))
      expect(transcribeWavWithDeepgram).toHaveBeenCalledTimes(10)
      const refused = await send(app, wav(1))
      expect(refused.json().error.code).toBe('RATE_LIMITED')
    })

    it('counts each account on its own', async () => {
      for (let i = 0; i < 10; i++) await send(app, wav(1), 'user-1')
      expect((await send(app, wav(1), 'user-1')).statusCode).toBe(429)
      expect((await send(app, wav(1), 'user-2')).statusCode).toBe(200)
    })
  })

  describe('daily seconds by plan', () => {
    it('refuses a Free account past 30 minutes a day, in plain words, without calling Deepgram', async () => {
      for (let i = 0; i < 3; i++) expect((await send(app, wav(580))).statusCode).toBe(200)
      expect(usedSeconds('user-1')).toBe(1740)
      transcribeWavWithDeepgram.mockClear()
      const res = await send(app, wav(61))
      expect(res.statusCode).toBe(429)
      expect(res.json().error.code).toBe('DAILY_VOICE_LIMIT_REACHED')
      expect(res.json().error.message).toMatch(/today's voice limit/i)
      expect(res.json().error.message).toMatch(/30 minutes/)
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(usedSeconds('user-1')).toBe(1740)
      // What is left still passes.
      expect((await send(app, wav(60))).statusCode).toBe(200)
    })

    it('gives a Pro account 30 minutes a day', async () => {
      store.machines = [{ userId: 'user-1', planId: FREE.id }, { userId: 'user-1', planId: PRO.id }]
      for (let i = 0; i < 6; i++) expect((await send(app, wav(290))).statusCode).toBe(200)
      expect((await send(app, wav(61))).statusCode).toBe(429)
    })

    it('lifts the cap for an account on an unlimited plan', async () => {
      store.machines = [{ userId: 'user-1', planId: MAX.id }]
      for (let i = 0; i < 4; i++) expect((await send(app, wav(590))).statusCode).toBe(200)
    })

    it('does not grant a plan through a deleted machine or an unpaid checkout', async () => {
      store.machines = [
        { userId: 'user-1', planId: MAX.id, deletedAt: new Date() },
        { userId: 'user-1', planId: PRO.id, billingStatus: 'pending', billingActivatedAt: null },
      ]
      for (let i = 0; i < 3; i++) expect((await send(app, wav(590))).statusCode).toBe(200)
      expect((await send(app, wav(31))).statusCode).toBe(429)
    })

    it('does not grant a plan through a machine whose subscription lapsed', async () => {
      store.machines = [{ userId: 'user-1', planId: MAX.id, billingStatus: 'suspended', billingActivatedAt: new Date('2026-10-01') }]
      for (let i = 0; i < 3; i++) expect((await send(app, wav(590))).statusCode).toBe(200)
      expect((await send(app, wav(31))).statusCode).toBe(429)
    })

    it('holds even with no plan rows: a forgotten default never means unlimited', async () => {
      store.plans = []
      for (let i = 0; i < 3; i++) expect((await send(app, wav(590))).statusCode).toBe(200)
      expect((await send(app, wav(31))).statusCode).toBe(429)
    })

    it('refuses a header that claims an absurd sample rate, which would read a long clip as no time', async () => {
      const res = await send(app, wav(590, 0xffff_fff0))
      expect(res.statusCode).toBe(415)
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(usedSeconds('user-1')).toBe(0)
    })

    it('refuses compressed audio, whose bytes say nothing of its length, before Deepgram', async () => {
      // An MP3 or Opus file is many times longer than its bytes at 16 kHz PCM: charging it as PCM lets a
      // Free account transcribe hours a day. The phone and the dial send 16 kHz PCM WAV only.
      const mp3 = Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'binary'), Buffer.alloc(64_000, 0xff)])
      const notWav = await send(app, mp3, 'user-1', 'audio/mpeg')
      expect(notWav.statusCode).toBe(415)
      expect(notWav.json().error.code).toBe('UNSUPPORTED_AUDIO')
      const mp3InWav = await send(app, wav(5, 16_000, 0x55))
      expect(mp3InWav.statusCode).toBe(415)
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(usedSeconds('user-1')).toBe(0)
      expect(voiceInflightBytes()).toBe(0)
    })

    it('sends Deepgram the audio as WAV, whatever type the caller named', async () => {
      expect((await send(app, wav(2), 'user-1', 'audio/ogg')).statusCode).toBe(200)
      expect(transcribeWavWithDeepgram).toHaveBeenCalledWith(expect.any(Buffer), 'audio/wav', 'en', 60_000)
    })

    it('gives the seconds back when Deepgram fails', async () => {
      transcribeWavWithDeepgram.mockRejectedValueOnce(new Error('Deepgram HTTP 500'))
      const res = await send(app, wav(30))
      expect(res.statusCode).toBe(502)
      expect(usedSeconds('user-1')).toBe(0)
    })
  })

  describe('voice usage', () => {
    // The transcription's time is read around the Deepgram call: a clock that moves only while it transcribes.
    let clock = 0
    beforeEach(() => {
      clock = 0
      vi.spyOn(performance, 'now').mockImplementation(() => clock)
      transcribeWavWithDeepgram.mockImplementation(async () => {
        clock += 1_500
        return 'hello there'
      })
    })
    afterEach(() => { vi.restoreAllMocks() })

    it('a transcribed clip with the dial\'s header records dial increments once', async () => {
      expect((await send(app, wav(3), 'user-1', 'audio/wav', DIAL)).statusCode).toBe(200)
      expect(recordVoiceUsage).toHaveBeenCalledOnce()
      expect(recordVoiceUsage).toHaveBeenCalledWith('user-1', expect.any(Date), [
        ['voice_dial_clips', 1], ['voice_dial_audio_s', 3], ['voice_dial_transcribe_ms', 1_500], ['voice_account_days', 1],
      ])
    })

    it('a clip with no header (the phone, an older CLI) records rest increments', async () => {
      expect((await send(app, wav(2))).statusCode).toBe(200)
      // The second clip starts where the account's day stood: 2 s in, so it is no new account-day and it crosses 1 min.
      expect((await send(app, wav(59))).statusCode).toBe(200)
      expect(recordVoiceUsage.mock.calls.map(([, , increments]) => increments)).toEqual([
        [['voice_rest_clips', 1], ['voice_rest_audio_s', 2], ['voice_rest_transcribe_ms', 1_500], ['voice_account_days', 1]],
        [['voice_rest_clips', 1], ['voice_rest_audio_s', 59], ['voice_rest_transcribe_ms', 1_500], ['voice_account_days_over_1m', 1]],
      ])
    })

    it('counts a clip on the day its seconds were charged, though it is answered after midnight', async () => {
      // The account-day buckets are read off the charged day's bucket: counted on the next day, its differences break.
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-11-23T23:59:59.000Z'))
        transcribeWavWithDeepgram.mockImplementationOnce(async () => {
          vi.setSystemTime(new Date('2026-11-24T00:00:02.000Z'))
          return 'hello there'
        })
        expect((await send(app, wav(3), 'user-1', 'audio/wav', DIAL)).statusCode).toBe(200)
        expect(recordVoiceUsage.mock.calls[0][1].toISOString().slice(0, 10)).toBe('2026-11-23')
      } finally {
        vi.useRealTimers()
      }
    })

    it('a clip Deepgram fails records nothing', async () => {
      transcribeWavWithDeepgram.mockRejectedValueOnce(new Error('Deepgram HTTP 500'))
      expect((await send(app, wav(3), 'user-1', 'audio/wav', DIAL)).statusCode).toBe(502)
      expect(recordVoiceUsage).not.toHaveBeenCalled()
      // Its seconds were given back, so the next clip is still the account's first of the day.
      expect((await send(app, wav(3), 'user-1', 'audio/wav', DIAL)).statusCode).toBe(200)
      expect(recordVoiceUsage).toHaveBeenCalledOnce()
      expect(recordVoiceUsage.mock.calls[0][2]).toContainEqual(['voice_account_days', 1])
    })

    it('a refused clip (rate, quota, not WAV) records nothing', async () => {
      expect((await send(app, wav(5, 16_000, 0x55), 'user-1', 'audio/wav', DIAL)).statusCode).toBe(415)
      const day = new Date().toISOString().slice(0, 10)
      store.usage.set(`user:user-1|${day}`, {
        machineId: 'user:user-1', dayKey: day, usedMs: 1_800_000, expiresAt: new Date(Date.now() + 86_400_000),
      })
      expect((await send(app, wav(2), 'user-1', 'audio/wav', DIAL)).statusCode).toBe(429)
      expect(recordVoiceUsage).not.toHaveBeenCalled()

      store.machines = [{ userId: 'user-2', planId: MAX.id }]
      for (let i = 0; i < 10; i++) expect((await send(app, wav(1), 'user-2', 'audio/wav', DIAL)).statusCode).toBe(200)
      expect(recordVoiceUsage).toHaveBeenCalledTimes(10)
      expect((await send(app, wav(1), 'user-2', 'audio/wav', DIAL)).statusCode).toBe(429)
      expect(recordVoiceUsage).toHaveBeenCalledTimes(10)
    })

    it('the header\'s value is never logged', async () => {
      const canary = 'CANARY-SURFACE-7f3a91'
      const logged = (['debug', 'info', 'warn', 'error'] as const).map((level) => vi.spyOn(logger, level).mockImplementation(() => {}))
      expect((await send(app, wav(2), 'user-1', 'audio/wav', { 'x-harness-voice-surface': canary })).statusCode).toBe(200)
      transcribeWavWithDeepgram.mockRejectedValueOnce(new Error('Deepgram HTTP 500'))
      expect((await send(app, wav(2), 'user-1', 'audio/wav', { 'x-harness-voice-surface': canary })).statusCode).toBe(502)
      // It was read (the clip counted as the rest), and the route did log both clips: none of it holds the value.
      expect(recordVoiceUsage.mock.calls.map(([, , increments]) => increments[0])).toEqual([['voice_rest_clips', 1]])
      expect(logged.flatMap((spy) => spy.mock.calls)).toHaveLength(2)
      expect(JSON.stringify(logged.map((spy) => spy.mock.calls))).not.toContain(canary)
    })
  })

  describe('the STT fallback (#5574)', () => {
    beforeEach(() => {
      env.JEV_OPENROUTER_API_KEY = 'test-openrouter-key'
      transcribeFallback.mockResolvedValue({ transcript: 'xin chào', outcome: 'text', ms: 840 })
    })
    afterEach(() => { vi.restoreAllMocks() })

    const statuses = () => [...store.reservations.values()].map((r) => r.status)

    it('fallback=1 in vi asks the fallback, not Deepgram, and logs numbers only', async () => {
      const logged = (['debug', 'info', 'warn', 'error'] as const).map((level) => vi.spyOn(logger, level).mockImplementation(() => {}))
      const res = await ask(app, 'lang=vi&fallback=1', 'user-1', DIAL)
      expect(res.statusCode).toBe(200)
      expect(res.json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: true })
      expect(transcribeFallback).toHaveBeenCalledWith(expect.any(Buffer), 'vi')
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(logged[1]).toHaveBeenCalledWith('voice-stt fallback',
        { user: 'user-1', model: FALLBACK_MODEL, lang: 'vi', ms: 840, chars: 8, outcome: 'text' })
      const lines = JSON.stringify(logged.map((spy) => spy.mock.calls))
      expect(lines).not.toContain('xin')
      expect(lines).not.toContain('test-openrouter-key')
      // The fallback line is the upload's only line: it was not sent to Deepgram.
      expect(logged[1]).not.toHaveBeenCalledWith('voice-stt', expect.anything())
      expect(usedSeconds('user-1')).toBe(3)
      expect(statuses()).toEqual(['committed'])
      expect(recordVoiceUsage).toHaveBeenCalledOnce()
    })

    it('fallback=1 asks the fallback in every language', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
      transcribeFallback.mockResolvedValueOnce({ transcript: 'こんにちは', outcome: 'text', ms: 610 })
      const res = await ask(app, 'lang=ja&fallback=1')
      expect(res.json().data).toEqual({ transcript: 'こんにちは', lang: 'ja', fallback: true })
      expect(transcribeFallback).toHaveBeenCalledWith(expect.any(Buffer), 'ja')
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(info).toHaveBeenCalledWith('voice-stt fallback',
        { user: 'user-1', model: FALLBACK_MODEL, lang: 'ja', ms: 610, chars: 5, outcome: 'text' })
    })

    it('fallback=1 with no key goes to Deepgram', async () => {
      env.JEV_OPENROUTER_API_KEY = undefined
      const noKey = await ask(app, 'lang=vi&fallback=1')
      expect(noKey.json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: false })
      expect(transcribeWavWithDeepgram).toHaveBeenLastCalledWith(expect.any(Buffer), 'audio/wav', 'vi', 60_000)
      expect(transcribeFallback).not.toHaveBeenCalled()
    })

    it('only fallback=1 asks', async () => {
      for (const query of ['lang=vi', 'lang=vi&fallback=true', 'lang=vi&fallback=01', 'lang=vi&fallback=1&fallback=1']) {
        expect((await ask(app, query)).statusCode).toBe(200)
      }
      expect(transcribeWavWithDeepgram).toHaveBeenCalledTimes(4)
      expect(transcribeFallback).not.toHaveBeenCalled()
    })

    it('every answer says whether a fallback exists for its language', async () => {
      const offered = async (lang: string) => (await ask(app, `lang=${lang}`)).json().data.fallback
      expect([await offered('vi'), await offered('en'), await offered('ja')]).toEqual([true, true, true])
      env.JEV_OPENROUTER_API_KEY = undefined
      expect(await offered('vi')).toBe(false)
      expect(transcribeFallback).not.toHaveBeenCalled()
    })

    /** [file] posted with [query] as the whole query string. */
    const post = (file: Buffer, query = 'lang=vi&fallback=1') => {
      const { payload, headers } = multipart(file)
      return app.inject({ method: 'POST', url: `${VOICE_STT_PATH}?${query}`, payload,
        headers: { ...headers, authorization: 'Bearer token-of-user-1' } })
    }

    it('a 4-minute take with fallback=1 goes to the fallback whole, every byte (#5723)', async () => {
      const clip = wavFile({ seconds: 240 })
      expect((await post(clip)).json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: true })
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(transcribeFallback).toHaveBeenCalledOnce()
      const sent = transcribeFallback.mock.calls[0]![0] as Buffer
      // Compared as bytes: toEqual walks megabytes element by element.
      expect(sent.length).toBe(clip.length)
      expect(Buffer.compare(sent, clip)).toBe(0)
    })

    it('a take past 5 minutes goes to Deepgram, even with fallback=1, and its answer says no fallback', async () => {
      expect((await post(wav(360))).json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: false })
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce()
    })

    it('a clip larger than 5 minutes of 16 kHz mono goes to Deepgram, even with fallback=1, and its answer says no fallback', async () => {
      // 2 minutes at 48 kHz mono is 11.5 MB, past the 9.8 MB bound of the phone's own take.
      const clip = wavFile({ seconds: 120, rate: 48_000 })
      expect((await post(clip)).json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: false })
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce()
    })

    it('holds 3 times the clip in the voice budget while the fallback has it, and gives it back', async () => {
      const clip = wavFile({ seconds: 3 })
      let heldDuring = 0
      transcribeFallback.mockImplementationOnce(async () => {
        heldDuring = voiceInflightBytes()
        return { transcript: 'xin chào', outcome: 'text', ms: 840 }
      })
      expect((await post(clip)).statusCode).toBe(200)
      // The upload's own hold, at least the clip, and the copies the fallback makes of it.
      expect(heldDuring).toBeGreaterThanOrEqual(4 * clip.length)
      expect(voiceInflightBytes()).toBe(0)
      transcribeFallback.mockRejectedValueOnce(new Error('thrown'))
      expect((await post(clip)).statusCode).toBe(502)
      expect(voiceInflightBytes()).toBe(0)
    })

    it('a budget that cannot hold the fallback\'s copies sends the clip to Deepgram, said in a log line', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      const clip = wavFile({ seconds: 3 })
      env.VOICE_INFLIGHT_MAX_BYTES = 2 * clip.length
      const res = await post(clip)
      expect(res.statusCode).toBe(200)
      expect(res.json().data.transcript).toBe('hello there')
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce()
      expect(warn).toHaveBeenCalledWith('voice-stt fallback skipped: voice memory budget full',
        { user: 'user-1', bytes: 3 * clip.length })
      expect(voiceInflightBytes()).toBe(0)
    })

    describe('one 110 s budget for the request, under the server\'s 120 s idle timeout', () => {
      beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }) })
      afterEach(() => { vi.useRealTimers() })

      it('a fallback that times out at 90 s leaves Deepgram 20 s', async () => {
        transcribeFallback.mockImplementationOnce(async () => {
          vi.advanceTimersByTime(90_000)
          return { transcript: '', outcome: 'timeout', ms: 90_000 }
        })
        expect((await ask(app, 'lang=vi&fallback=1')).json().data.transcript).toBe('hello there')
        expect(transcribeWavWithDeepgram).toHaveBeenCalledWith(expect.any(Buffer), 'audio/wav', 'vi', 20_000)
      })

      it('a fallback that fails in 1 s leaves Deepgram its own 60 s', async () => {
        transcribeFallback.mockImplementationOnce(async () => {
          vi.advanceTimersByTime(1_000)
          return { transcript: '', outcome: 'failed', ms: 1_000, status: '402' }
        })
        expect((await ask(app, 'lang=vi&fallback=1')).json().data.transcript).toBe('hello there')
        expect(transcribeWavWithDeepgram).toHaveBeenCalledWith(expect.any(Buffer), 'audio/wav', 'vi', 60_000)
      })
    })

    it('a 30 s clip\'s answer says the fallback would take it', async () => {
      expect((await ask(app, 'lang=vi', 'user-1', {}, 30)).json().data.fallback).toBe(true)
    })

    it('a take that runs to the phone\'s 5-minute cap and ends at 300.2 s is offered, and fallback=1 sends it whole (#5723)', async () => {
      const clip = wav(300.2)
      expect((await post(clip, 'lang=vi')).json().data.fallback).toBe(true)
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect((await post(clip)).json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: true })
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce() // the first upload's, without fallback=1
      expect(transcribeFallback).toHaveBeenCalledOnce()
      const sent = transcribeFallback.mock.calls[0]![0] as Buffer
      expect(Buffer.compare(sent, clip)).toBe(0)
    })

    it('the answer and the fallback agree at 305 s: 305 000 ms is taken, 305 001 ms is not', async () => {
      const exactly = wav(305)
      const past = wav(305 + 1 / 16_000) // one sample more: 305 000.0625 ms, read as 305 001
      expect((await post(exactly, 'lang=vi')).json().data.fallback).toBe(true)
      expect((await post(past, 'lang=vi')).json().data.fallback).toBe(false)
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect((await post(exactly)).json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: true })
      expect(transcribeFallback).toHaveBeenCalledOnce()
      expect((await post(past)).json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: false })
      expect(transcribeFallback).toHaveBeenCalledOnce()
    })

    it('the byte bound is 305 s of 16 kHz mono plus 64 KiB: a clip that size is taken, one byte more is not', async () => {
      const bound = 305 * BYTES_PER_SECOND + 64 * 1024
      // At 48 kHz the clip is short, about 102 s, so only its size decides.
      const exactly = wav((bound - 44) / BYTES_PER_SECOND, 48_000)
      const past = wav((bound - 43) / BYTES_PER_SECOND, 48_000)
      expect([exactly.length, past.length]).toEqual([bound, bound + 1])
      expect((await post(exactly, 'lang=vi')).json().data.fallback).toBe(true)
      expect((await post(past, 'lang=vi')).json().data.fallback).toBe(false)
    })

    it('a failed or timed-out fallback goes on to Deepgram for the same upload, whose words answer and keep the seconds', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
      transcribeFallback
        .mockResolvedValueOnce({ transcript: '', outcome: 'failed', ms: 120, status: '402' })
        .mockResolvedValueOnce({ transcript: '', outcome: 'timeout', ms: 5000 })
      for (let i = 0; i < 2; i++) {
        const res = await ask(app, 'lang=vi&fallback=1', 'user-1', DIAL)
        expect(res.statusCode).toBe(200)
        expect(res.json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: true })
        expect(transcribeWavWithDeepgram).toHaveBeenCalledTimes(i + 1)
      }
      expect(transcribeWavWithDeepgram).toHaveBeenLastCalledWith(expect.any(Buffer), 'audio/wav', 'vi', 60_000)
      expect(info.mock.calls.filter(([line]) => line === 'voice-stt fallback')).toEqual([
        ['voice-stt fallback', { user: 'user-1', model: FALLBACK_MODEL, lang: 'vi', ms: 120, chars: 0, outcome: 'failed', status: '402' }],
        ['voice-stt fallback', { user: 'user-1', model: FALLBACK_MODEL, lang: 'vi', ms: 5000, chars: 0, outcome: 'timeout' }],
      ])
      // Each upload then has the Deepgram path's own line, as any upload Deepgram answers.
      expect(info.mock.calls.filter(([line]) => line === 'voice-stt')).toHaveLength(2)
      expect(usedSeconds('user-1')).toBe(6)
      expect(statuses()).toEqual(['committed', 'committed'])
      expect(recordVoiceUsage).toHaveBeenCalledTimes(2)
    })

    it('a failed fallback whose Deepgram call fails too answers 502 and gives the seconds back', async () => {
      transcribeFallback.mockResolvedValueOnce({ transcript: '', outcome: 'failed', ms: 120, status: 'NETWORK' })
      transcribeWavWithDeepgram.mockRejectedValueOnce(new Error('Deepgram HTTP 500'))
      expect((await ask(app, 'lang=vi&fallback=1', 'user-1', DIAL)).statusCode).toBe(502)
      expect(usedSeconds('user-1')).toBe(0)
      expect(statuses()).toEqual(['released'])
      expect(recordVoiceUsage).not.toHaveBeenCalled()
    })

    it('an empty fallback keeps its seconds: the fallback heard the clip and answered', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
      transcribeFallback.mockResolvedValueOnce({ transcript: '', outcome: 'empty', ms: 700 })
      const res = await ask(app, 'lang=vi&fallback=1', 'user-1', DIAL)
      expect(res.json().data).toEqual({ transcript: '', lang: 'vi', fallback: true })
      // Its answer stands: Deepgram, which already found no words, is not asked again.
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(info).not.toHaveBeenCalledWith('voice-stt', expect.anything())
      expect(usedSeconds('user-1')).toBe(3)
      expect(statuses()).toEqual(['committed'])
      expect(recordVoiceUsage).toHaveBeenCalledOnce()
    })

    it('a fallback answer in another script is no words, and Deepgram is not asked (#5955)', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
      transcribeFallback.mockResolvedValueOnce({ transcript: '', outcome: 'script', ms: 900 })
      const res = await ask(app, 'lang=vi&fallback=1', 'user-1', DIAL)
      expect(res.json().data).toEqual({ transcript: '', lang: 'vi', fallback: true })
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(info).toHaveBeenCalledWith('voice-stt fallback',
        { user: 'user-1', model: FALLBACK_MODEL, lang: 'vi', ms: 900, chars: 0, outcome: 'script' })
      expect(info).not.toHaveBeenCalledWith('voice-stt', expect.anything())
      expect(statuses()).toEqual(['committed'])
    })

    it('says once at start that the fallback is off with no key, whitespace alone being none', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
      env.JEV_OPENROUTER_API_KEY = undefined
      await (await build()).close()
      env.JEV_OPENROUTER_API_KEY = ' \n'
      await (await build()).close()
      env.JEV_OPENROUTER_API_KEY = 'test-openrouter-key'
      await (await build()).close()
      expect(info.mock.calls.filter(([line]) => String(line).startsWith('stt fallback')))
        .toEqual([['stt fallback off: no JEV_OPENROUTER_API_KEY'], ['stt fallback off: no JEV_OPENROUTER_API_KEY']])
    })
  })

  // The real Deepgram client over a stubbed fetch, so each fault is one Deepgram can really give.
  describe('a Deepgram fault goes to the fallback in the same request (#6077)', () => {
    const MARKER = 'DEEPGRAM-BODY-5c1e'
    const deepgramKey = env.DEEPGRAM_API_KEY
    let answer: () => Promise<Response>
    let logged: Array<ReturnType<typeof vi.spyOn>>

    const status = (code: number) => async () => new Response(JSON.stringify({ err_msg: MARKER }), { status: code })
    const timeout = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') }

    beforeEach(async () => {
      const actual = await vi.importActual<typeof import('../lib/deepgramWav.js')>('../lib/deepgramWav.js')
      transcribeWavWithDeepgram.mockImplementation(actual.transcribeWavWithDeepgram)
      env.DEEPGRAM_API_KEY = 'test-deepgram-key'
      env.JEV_OPENROUTER_API_KEY = 'test-openrouter-key'
      answer = status(402)
      vi.stubGlobal('fetch', vi.fn(() => answer()))
      transcribeFallback.mockReset()
      transcribeFallback.mockResolvedValue({ transcript: 'xin chào', outcome: 'text', ms: 840 })
      logged = (['debug', 'info', 'warn', 'error'] as const).map((level) => vi.spyOn(logger, level).mockImplementation(() => {}))
    })
    afterEach(() => {
      env.DEEPGRAM_API_KEY = deepgramKey
      vi.useRealTimers()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    const statuses = () => [...store.reservations.values()].map((r) => r.status)
    const lines = (name: string) => logged.flatMap((spy) => spy.mock.calls).filter(([line]) => line === name).map(([, context]) => context)

    it.each<[string, () => Promise<Response>, string]>([
      ['its spent balance (402)', status(402), '402'],
      ['a 503', status(503), '503'],
      ['a timeout', timeout, 'timeout'],
      ['no connection', async () => { throw new TypeError('fetch failed') }, 'network'],
      ['an answer that is not JSON', async () => new Response(`<html>${MARKER}</html>`, { status: 200 }), 'response'],
      ['a 200 with no results', async () => new Response(JSON.stringify({ err_code: MARKER }), { status: 200 }), 'response'],
    ])('%s is answered by the fallback\'s words, charged and counted once', async (_name, fault, cause) => {
      answer = fault
      const res = await ask(app, 'lang=vi', 'user-1', DIAL)
      expect(res.statusCode).toBe(200)
      // false: the fallback has had this clip, so no client sends it there again.
      expect(res.json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: false })
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce()
      expect(transcribeFallback).toHaveBeenCalledOnce()
      expect(usedSeconds('user-1')).toBe(3)
      expect(statuses()).toEqual(['committed'])
      expect(recordVoiceUsage).toHaveBeenCalledOnce()
      expect(lines('voice-stt fallback')).toEqual([
        { user: 'user-1', model: FALLBACK_MODEL, lang: 'vi', ms: 840, chars: 8, outcome: 'text', cause },
      ])
      expect(lines('voice-stt')).toEqual([])
      expect(lines('voice-stt failed')).toEqual([])
      expect(voiceInflightBytes()).toBe(0)
    })

    it('Deepgram\'s real answer of no words is no fault: not sent on, and a second try is offered', async () => {
      answer = async () => new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: '', confidence: 0 }] }] } }), { status: 200 })
      const res = await ask(app, 'lang=vi')
      expect(res.json().data).toEqual({ transcript: '', lang: 'vi', fallback: true })
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect(lines('deepgram empty transcript')).toHaveLength(1)
      expect(statuses()).toEqual(['committed'])
    })

    // A real server and client: an injected request has no connection to lose.
    describe('the client\'s connection', () => {
      /** Posts a clip on `agent`. */
      const post = (agent: http.Agent, query = 'lang=vi') => {
        const { payload, headers } = multipart(wav(3))
        const req = http.request({ agent, host: '127.0.0.1', port: (app.server.address() as AddressInfo).port, method: 'POST',
          path: `${VOICE_STT_PATH}?${query}`,
          headers: { ...headers, 'content-length': payload.length, authorization: 'Bearer token-of-user-1' } })
        req.end(payload)
        return req
      }
      /** Posts a clip on `agent`; `failDeepgram` answers Deepgram's pending call with a 402. */
      const start = async (agent: http.Agent) => {
        let failDeepgram!: () => void
        answer = () => new Promise((resolve) => { failDeepgram = () => { void status(402)().then(resolve) } })
        const asked = vi.mocked(fetch).mock.calls.length
        const req = post(agent)
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(asked + 1))
        return { req, failDeepgram }
      }
      /** How many connections the server took, and the last one's close. */
      const listen = async () => {
        const seen = { count: 0, closed: Promise.resolve() as Promise<unknown> }
        app.server.on('connection', (socket) => { seen.count++; seen.closed = once(socket, 'close') })
        await app.listen({ port: 0, host: '127.0.0.1' })
        const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
        onTestFinished(() => agent.destroy())
        return { seen, agent }
      }

      it('gone before Deepgram fails: the fallback is not asked, and the seconds go back', async () => {
        const { seen, agent } = await listen()
        const { req, failDeepgram } = await start(agent)
        req.on('error', () => { /* its own hang-up */ })
        req.destroy()
        await seen.closed
        failDeepgram()
        await vi.waitFor(() => {
          expect(statuses()).not.toEqual(['pending'])
          expect(voiceInflightBytes()).toBe(0)
        })
        expect(transcribeFallback).not.toHaveBeenCalled()
        expect(statuses()).toEqual(['released'])
        expect(usedSeconds('user-1')).toBe(0)
        expect(recordVoiceUsage).not.toHaveBeenCalled()
        expect(lines('voice-stt fallback skipped: client gone')).toEqual([{ user: 'user-1', cause: '402' }])
        expect(lines('voice-stt failed')).toEqual([{ user: 'user-1', error: '402', sttMs: expect.any(Number) }])
      })

      it('still open, and used again for the next clip: the fallback\'s words arrive each time', async () => {
        const { seen, agent } = await listen()
        for (let i = 1; i <= 2; i++) {
          const { req, failDeepgram } = await start(agent)
          failDeepgram()
          const [res] = await once(req, 'response') as [http.IncomingMessage]
          const body = Buffer.concat(await res.toArray()).toString()
          expect(res.statusCode).toBe(200)
          expect(JSON.parse(body).data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: false })
          expect(transcribeFallback).toHaveBeenCalledTimes(i)
        }
        expect(seen.count).toBe(1)
      })

      /** Posts a clip while Deepgram is skipped; `failFallback` fails the fallback's pending call. */
      const startSkipped = async (agent: http.Agent) => {
        answer = timeout
        expect((await ask(app, 'lang=vi', 'first')).statusCode).toBe(200)
        vi.mocked(fetch).mockClear()
        recordVoiceUsage.mockClear()
        store.reservations.clear()
        answer = async () => new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: 'hello there' }] }] } }), { status: 200 })
        let failFallback!: () => void
        transcribeFallback.mockImplementationOnce(() => new Promise((resolve) => {
          failFallback = () => resolve({ transcript: '', outcome: 'failed', ms: 120, status: '503' })
        }))
        const req = post(agent)
        await vi.waitFor(() => expect(transcribeFallback).toHaveBeenCalledTimes(2))
        return { req, failFallback }
      }

      it('gone before the fallback fails in a skip: Deepgram is not asked, and the seconds go back', async () => {
        const { seen, agent } = await listen()
        const { req, failFallback } = await startSkipped(agent)
        req.on('error', () => { /* its own hang-up */ })
        req.destroy()
        await seen.closed
        failFallback()
        await vi.waitFor(() => {
          expect(statuses()).not.toEqual(['pending'])
          expect(voiceInflightBytes()).toBe(0)
        })
        expect(fetch).not.toHaveBeenCalled()
        expect(statuses()).toEqual(['released'])
        expect(usedSeconds('user-1')).toBe(0)
        expect(recordVoiceUsage).not.toHaveBeenCalled()
        expect(lines('voice-stt deepgram skipped: client gone')).toEqual([{ user: 'user-1', cause: 'skip' }])
        expect(lines('voice-stt failed')).toEqual([{ user: 'user-1', error: 'client gone', sttMs: expect.any(Number) }])
        // No answer of Deepgram's: the skip goes on.
        expect(lines('voice-stt deepgram skip ended')).toEqual([])
      })

      it('still open when the fallback fails in a skip: Deepgram\'s words arrive', async () => {
        const { agent } = await listen()
        const { req, failFallback } = await startSkipped(agent)
        failFallback()
        const [res] = await once(req, 'response') as [http.IncomingMessage]
        const body = Buffer.concat(await res.toArray()).toString()
        expect(res.statusCode).toBe(200)
        expect(JSON.parse(body).data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: false })
        expect(fetch).toHaveBeenCalledOnce()
      })

      /** Posts a `fallback=1` clip; `failFallback` fails the fallback's pending call. */
      const startFallback = async (agent: http.Agent) => {
        answer = async () => new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: 'hello there' }] }] } }), { status: 200 })
        let failFallback!: () => void
        transcribeFallback.mockImplementationOnce(() => new Promise((resolve) => {
          failFallback = () => resolve({ transcript: '', outcome: 'failed', ms: 120, status: '503' })
        }))
        const req = post(agent, 'lang=vi&fallback=1')
        await vi.waitFor(() => expect(transcribeFallback).toHaveBeenCalledOnce())
        return { req, failFallback }
      }

      it('gone before a fallback=1 upload\'s fallback fails: Deepgram is not asked, and the seconds go back', async () => {
        const { seen, agent } = await listen()
        const { req, failFallback } = await startFallback(agent)
        req.on('error', () => { /* its own hang-up */ })
        req.destroy()
        await seen.closed
        failFallback()
        await vi.waitFor(() => {
          expect(statuses()).not.toEqual(['pending'])
          expect(voiceInflightBytes()).toBe(0)
        })
        expect(fetch).not.toHaveBeenCalled()
        expect(statuses()).toEqual(['released'])
        expect(usedSeconds('user-1')).toBe(0)
        expect(recordVoiceUsage).not.toHaveBeenCalled()
        expect(lines('voice-stt deepgram skipped: client gone')).toEqual([{ user: 'user-1', cause: 'fallback' }])
        expect(lines('voice-stt failed')).toEqual([{ user: 'user-1', error: 'client gone', sttMs: expect.any(Number) }])
      })

      it('still open when a fallback=1 upload\'s fallback fails: Deepgram\'s words arrive', async () => {
        const { agent } = await listen()
        const { req, failFallback } = await startFallback(agent)
        failFallback()
        const [res] = await once(req, 'response') as [http.IncomingMessage]
        const body = Buffer.concat(await res.toArray()).toString()
        expect(res.statusCode).toBe(200)
        expect(JSON.parse(body).data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: true })
        expect(fetch).toHaveBeenCalledOnce()
      })
    })

    it.each([...VOICE_WAV_LANGS])('a skip for %s is of the model its uploads are sent to', async (lang) => {
      answer = timeout
      expect((await ask(app, `lang=${lang}`)).statusCode).toBe(200)
      const model = new URL(String(vi.mocked(fetch).mock.calls[0]![0])).searchParams.get('model')
      expect(lines('voice-stt deepgram skip started')).toEqual([{ model, cause: 'timeout' }])
    })

    it('no Deepgram key is a fault too', async () => {
      env.DEEPGRAM_API_KEY = undefined
      expect((await ask(app, 'lang=en')).json().data).toEqual({ transcript: 'xin chào', lang: 'en', fallback: false })
      expect(lines('voice-stt fallback')).toEqual([expect.objectContaining({ cause: 'key' })])
      expect(fetch).not.toHaveBeenCalled()
    })

    it('sends the fallback the upload\'s exact bytes and its language', async () => {
      const clip = wavFile({ seconds: 4 })
      const { payload, headers } = multipart(clip)
      await app.inject({ method: 'POST', url: `${VOICE_STT_PATH}?lang=ja`, payload,
        headers: { ...headers, authorization: 'Bearer token-of-user-1' } })
      expect(transcribeFallback).toHaveBeenCalledOnce()
      const [sent, lang] = transcribeFallback.mock.calls[0]! as [Buffer, string]
      expect(lang).toBe('ja')
      expect(Buffer.compare(sent, clip)).toBe(0)
    })

    it('both down is one 502, the seconds back, nothing counted, and both causes in the log', async () => {
      transcribeFallback.mockResolvedValue({ transcript: '', outcome: 'failed', ms: 120, status: '403' })
      const res = await ask(app, 'lang=vi', 'user-1', DIAL)
      expect(res.statusCode).toBe(502)
      expect(res.json().error.code).toBe('STT_FAILED')
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce()
      expect(transcribeFallback).toHaveBeenCalledOnce()
      expect(usedSeconds('user-1')).toBe(0)
      expect(statuses()).toEqual(['released'])
      expect(recordVoiceUsage).not.toHaveBeenCalled()
      expect(lines('voice-stt fallback')).toEqual([
        { user: 'user-1', model: FALLBACK_MODEL, lang: 'vi', ms: 120, chars: 0, outcome: 'failed', status: '403', cause: '402' },
      ])
      expect(lines('voice-stt failed')).toEqual([{ user: 'user-1', error: '402', sttMs: expect.any(Number) }])
      expect(voiceInflightBytes()).toBe(0)
    })

    it.each(['empty', 'script'])('a fallback answer of no words (%s) stands: 200, charged, and no second try offered', async (outcome) => {
      transcribeFallback.mockResolvedValue({ transcript: '', outcome, ms: 700 })
      const res = await ask(app, 'lang=vi', 'user-1', DIAL)
      expect(res.statusCode).toBe(200)
      expect(res.json().data).toEqual({ transcript: '', lang: 'vi', fallback: false })
      expect(usedSeconds('user-1')).toBe(3)
      expect(statuses()).toEqual(['committed'])
      expect(recordVoiceUsage).toHaveBeenCalledOnce()
    })

    it('fallback=1 whose fallback fails, and then Deepgram, never asks the fallback twice', async () => {
      transcribeFallback.mockResolvedValue({ transcript: '', outcome: 'failed', ms: 120, status: 'NETWORK' })
      expect((await ask(app, 'lang=vi&fallback=1')).statusCode).toBe(502)
      expect(transcribeFallback).toHaveBeenCalledOnce()
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce()
      expect(usedSeconds('user-1')).toBe(0)
      // Not a Deepgram fault's try, so its line has no cause.
      expect(lines('voice-stt fallback')).toEqual([expect.not.objectContaining({ cause: expect.anything() })])
      expect(lines('voice-stt failed')).toEqual([{ user: 'user-1', error: '402', sttMs: expect.any(Number) }])
    })

    it('an error after Deepgram\'s words never asks the fallback', async () => {
      transcribeWavWithDeepgram.mockResolvedValue('hello there')
      recordVoiceUsage.mockImplementationOnce(() => { throw new Error('counting broke') })
      expect((await ask(app, 'lang=vi')).statusCode).toBe(502)
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect(lines('voice-stt failed')).toEqual([expect.objectContaining({ error: 'counting broke' })])
    })

    it('a clip too long for the fallback keeps Deepgram\'s 60 s, and its fault is the 502', async () => {
      expect((await ask(app, 'lang=vi', 'user-1', {}, 306)).statusCode).toBe(502)
      expect(transcribeWavWithDeepgram).toHaveBeenCalledWith(expect.any(Buffer), 'audio/wav', 'vi', 60_000)
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect(usedSeconds('user-1')).toBe(0)
      expect(lines('voice-stt failed')).toEqual([{ user: 'user-1', error: '402', sttMs: expect.any(Number) }])
    })

    it('with no fallback key Deepgram keeps its 60 s, and its fault is the 502', async () => {
      env.JEV_OPENROUTER_API_KEY = undefined
      expect((await ask(app, 'lang=vi')).statusCode).toBe(502)
      expect(transcribeWavWithDeepgram).toHaveBeenCalledWith(expect.any(Buffer), 'audio/wav', 'vi', 60_000)
      expect(transcribeFallback).not.toHaveBeenCalled()
    })

    it('Deepgram asked first has 20 s, and the fallback what is left of 100 s', async () => {
      vi.useFakeTimers({ toFake: ['performance'] })
      answer = async () => { vi.advanceTimersByTime(20_000); return timeout() }
      expect((await ask(app, 'lang=vi')).statusCode).toBe(200)
      expect(transcribeWavWithDeepgram).toHaveBeenCalledWith(expect.any(Buffer), 'audio/wav', 'vi', 20_000)
      expect(transcribeFallback).toHaveBeenCalledWith(expect.any(Buffer), 'vi', 80_000)
    })

    it('holds the fallback\'s copies only while it has the clip', async () => {
      const clip = wav(3)
      const held: number[] = []
      answer = async () => { held.push(voiceInflightBytes()); return status(402)() }
      transcribeFallback.mockImplementation(async () => {
        held.push(voiceInflightBytes())
        return { transcript: 'xin chào', outcome: 'text', ms: 840 }
      })
      expect((await ask(app, 'lang=vi')).statusCode).toBe(200)
      expect(held).toHaveLength(2)
      expect(held[1]! - held[0]!).toBe(3 * clip.length)
      expect(voiceInflightBytes()).toBe(0)
    })

    it('a budget that cannot hold the copies is the 502, said in a log line', async () => {
      const clip = wav(3)
      env.VOICE_INFLIGHT_MAX_BYTES = 2 * clip.length
      expect((await ask(app, 'lang=vi')).statusCode).toBe(502)
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect(lines('voice-stt fallback skipped: voice memory budget full')).toEqual([{ user: 'user-1', bytes: 3 * clip.length }])
      expect(usedSeconds('user-1')).toBe(0)
      expect(voiceInflightBytes()).toBe(0)
    })

    describe('fallback=1 whose copies did not fit, so Deepgram has the clip first', () => {
      const clip = wav(3)
      const other = 2 * clip.length
      // Another request's hold, which leaves room for this upload and not for the fallback's copies of it.
      beforeEach(() => {
        env.VOICE_INFLIGHT_MAX_BYTES = 5 * clip.length
        expect(reserveVoice(other)).toBe(true)
      })

      it('asks the fallback once after Deepgram\'s 60 s, when the memory is free by then', async () => {
        vi.useFakeTimers({ toFake: ['performance'] })
        answer = async () => { releaseVoice(other); vi.advanceTimersByTime(60_000); return timeout() }
        const res = await ask(app, 'lang=vi&fallback=1')
        expect(res.json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: false })
        expect(transcribeWavWithDeepgram).toHaveBeenCalledWith(expect.any(Buffer), 'audio/wav', 'vi', 60_000)
        expect(transcribeFallback).toHaveBeenCalledOnce()
        expect(transcribeFallback).toHaveBeenCalledWith(expect.any(Buffer), 'vi', 40_000)
        expect(usedSeconds('user-1')).toBe(3)
        expect(voiceInflightBytes()).toBe(0)
      })

      it('is the 502 when the memory is still full', async () => {
        const res = await ask(app, 'lang=vi&fallback=1')
        releaseVoice(other)
        expect(res.statusCode).toBe(502)
        expect(transcribeFallback).not.toHaveBeenCalled()
        expect(usedSeconds('user-1')).toBe(0)
        expect(voiceInflightBytes()).toBe(0)
      })
    })

    it('Deepgram\'s own words reach no log line, answered or failed', async () => {
      const faults = [status(402), status(500), async () => new Response(MARKER, { status: 200 })]
      for (const fault of faults) {
        answer = fault
        transcribeFallback.mockResolvedValueOnce({ transcript: '', outcome: 'failed', ms: 120, status: '403' })
        expect((await ask(app, 'lang=vi')).statusCode).toBe(502)
        expect((await ask(app, 'lang=vi')).statusCode).toBe(200)
      }
      expect(lines('voice-stt failed')).toHaveLength(faults.length)
      expect(JSON.stringify(logged.map((spy) => spy.mock.calls))).not.toContain(MARKER)
    })
  })

  // One app a test, so each starts with Deepgram up.
  describe('Deepgram is skipped while it is down (#6077)', () => {
    const TIMEOUT = new DeepgramError('timeout', 'The operation was aborted due to timeout')
    let info: ReturnType<typeof vi.spyOn>
    let warn: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['performance'] })
      env.JEV_OPENROUTER_API_KEY = 'test-openrouter-key'
      transcribeFallback.mockReset()
      transcribeFallback.mockResolvedValue({ transcript: 'xin chào', outcome: 'text', ms: 840 })
      info = vi.spyOn(logger, 'info').mockImplementation(() => {})
      warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      vi.spyOn(logger, 'error').mockImplementation(() => {})
    })
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

    const FAILED = { transcript: '', outcome: 'failed', ms: 120, status: '503' }
    const statuses = () => [...store.reservations.values()].map((r) => r.status)
    const started = () => warn.mock.calls.filter(([line]: unknown[]) => line === 'voice-stt deepgram skip started')
    const ended = () => info.mock.calls.filter(([line]: unknown[]) => line === 'voice-stt deepgram skip ended')
    /** Another account's clip that times out at Deepgram; what follows is counted from zero. */
    const takeDown = async () => {
      transcribeWavWithDeepgram.mockRejectedValueOnce(TIMEOUT)
      expect((await ask(app, 'lang=vi', 'first')).statusCode).toBe(200)
      transcribeWavWithDeepgram.mockClear()
      transcribeFallback.mockClear()
      recordVoiceUsage.mockClear()
      info.mockClear()
      store.reservations.clear()
    }

    it('the clip after a timeout goes to the fallback alone, charged and counted once', async () => {
      await takeDown()
      expect(started()).toEqual([['voice-stt deepgram skip started', { model: 'nova-2', cause: 'timeout' }]])
      const res = await ask(app, 'lang=vi')
      expect(res.statusCode).toBe(200)
      expect(res.json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: false })
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      // 100 s for both, less Deepgram's 20 s, should this fail.
      expect(transcribeFallback.mock.calls).toEqual([[expect.any(Buffer), 'vi', 80_000]])
      expect(info).toHaveBeenCalledWith('voice-stt fallback',
        { user: 'user-1', model: FALLBACK_MODEL, lang: 'vi', ms: 840, chars: 8, outcome: 'text', cause: 'skip' })
      expect(usedSeconds('user-1')).toBe(3)
      expect(statuses()).toEqual(['committed'])
      expect(recordVoiceUsage).toHaveBeenCalledOnce()
      expect(voiceInflightBytes()).toBe(0)
    })

    it.each(['empty', 'script'])('a fallback answer of no words (%s) stands, and no second try is offered', async (outcome) => {
      await takeDown()
      transcribeFallback.mockResolvedValue({ transcript: '', outcome, ms: 700 })
      expect((await ask(app, 'lang=vi')).json().data).toEqual({ transcript: '', lang: 'vi', fallback: false })
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(statuses()).toEqual(['committed'])
    })

    it('three refusals start it, whoever sent them, and unreadable clips never do', async () => {
      for (let i = 0; i < 4; i++) {
        transcribeWavWithDeepgram.mockRejectedValueOnce(new DeepgramError(i % 2 ? '400' : 'response', 'its words'))
        await ask(app, 'lang=vi', 'broken')
      }
      for (let i = 0; i < 3; i++) {
        expect(started()).toEqual([])
        transcribeWavWithDeepgram.mockRejectedValueOnce(new DeepgramError('402', 'its words'))
        await ask(app, 'lang=vi', `user-${i}`)
      }
      expect(started()).toEqual([['voice-stt deepgram skip started', { model: 'nova-2', cause: '402' }]])
      expect(transcribeWavWithDeepgram).toHaveBeenCalledTimes(7)
      await ask(app, 'lang=vi', 'user-4')
      expect(transcribeWavWithDeepgram).toHaveBeenCalledTimes(7)
    })

    it('a clip the fallback fails on goes to Deepgram for 20 s, whose answer ends the skip', async () => {
      await takeDown()
      transcribeFallback.mockResolvedValueOnce(FAILED)
      const res = await ask(app, 'lang=vi')
      // false: the fallback has been asked for this clip, and failed on it.
      expect(res.json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: false })
      expect(transcribeWavWithDeepgram.mock.calls).toEqual([[expect.any(Buffer), 'audio/wav', 'vi', 20_000]])
      expect(usedSeconds('user-1')).toBe(3)
      expect(statuses()).toEqual(['committed'])
      expect(ended()).toEqual([['voice-stt deepgram skip ended', { model: 'nova-2', ms: 0, skipped: 1 }]])
      expect((await ask(app, 'lang=vi')).json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: true })
      expect(transcribeFallback).toHaveBeenCalledOnce()
    })

    it('both failing is one 502 and the seconds back, each asked once', async () => {
      await takeDown()
      transcribeFallback.mockResolvedValue(FAILED)
      transcribeWavWithDeepgram.mockRejectedValueOnce(TIMEOUT)
      const res = await ask(app, 'lang=vi')
      expect(res.statusCode).toBe(502)
      expect(res.json().error.code).toBe('STT_FAILED')
      expect(transcribeFallback).toHaveBeenCalledOnce()
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce()
      expect(usedSeconds('user-1')).toBe(0)
      expect(statuses()).toEqual(['released'])
      expect(recordVoiceUsage).not.toHaveBeenCalled()
      expect(voiceInflightBytes()).toBe(0)
      expect(ended()).toEqual([])
    })

    it('a clip the fallback does not take goes to Deepgram as ever, and its outcome counts', async () => {
      transcribeWavWithDeepgram.mockRejectedValueOnce(TIMEOUT)
      expect((await ask(app, 'lang=vi', 'first', {}, 306)).statusCode).toBe(502)
      expect(started()).toHaveLength(1)
      expect((await ask(app, 'lang=vi', 'second', {}, 306)).json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: false })
      expect(transcribeWavWithDeepgram).toHaveBeenLastCalledWith(expect.any(Buffer), 'audio/wav', 'vi', 60_000)
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect(ended()).toHaveLength(1)
    })

    it('fallback=1 is as it was, and its Deepgram call counts', async () => {
      await takeDown()
      expect((await ask(app, 'lang=vi&fallback=1')).json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: true })
      expect(transcribeFallback.mock.calls).toEqual([[expect.any(Buffer), 'vi']])
      expect(info).toHaveBeenCalledWith('voice-stt fallback', expect.not.objectContaining({ cause: expect.anything() }))
      transcribeFallback.mockResolvedValueOnce(FAILED)
      expect((await ask(app, 'lang=vi&fallback=1')).json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: true })
      expect(transcribeWavWithDeepgram).toHaveBeenLastCalledWith(expect.any(Buffer), 'audio/wav', 'vi', 60_000)
      expect(ended()).toEqual([['voice-stt deepgram skip ended', { model: 'nova-2', ms: 0, skipped: 0 }]])
    })

    it('after 60 s one clip of several tries Deepgram, and its answer ends the skip', async () => {
      await takeDown()
      vi.advanceTimersByTime(60_000)
      let answer!: (words: string) => void
      transcribeWavWithDeepgram.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      const trial = ask(app, 'lang=vi', 'trial')
      await vi.waitFor(() => expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce())
      const others = await Promise.all(['a', 'b', 'c'].map((user) => ask(app, 'lang=vi', user)))
      expect(others.map((res) => res.json().data.transcript)).toEqual(['xin chào', 'xin chào', 'xin chào'])
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce()
      answer('hello there')
      expect((await trial).json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: true })
      expect((await ask(app, 'lang=vi', 'next')).json().data.transcript).toBe('hello there')
      expect(started()).toHaveLength(1)
      expect(ended()).toEqual([['voice-stt deepgram skip ended', { model: 'nova-2', ms: expect.any(Number), skipped: 3 }]])
    })

    it('a trial that fails is answered by the fallback and gives another 60 s; one with the clip\'s own fault frees the place', async () => {
      await takeDown()
      vi.advanceTimersByTime(60_000)
      transcribeWavWithDeepgram.mockRejectedValueOnce(new DeepgramError('503', 'its words'))
      expect((await ask(app, 'lang=vi')).json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: false })
      await ask(app, 'lang=vi')
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(60_000)
      transcribeWavWithDeepgram.mockRejectedValueOnce(new DeepgramError('400', 'its words'))
      await ask(app, 'lang=vi')
      expect(transcribeWavWithDeepgram).toHaveBeenCalledTimes(2)
      expect((await ask(app, 'lang=vi')).json().data.transcript).toBe('hello there')
      expect(transcribeWavWithDeepgram).toHaveBeenCalledTimes(3)
      expect([started().length, ended().length]).toEqual([1, 1])
    })

    it('vi hanging while en is answered starts vi\'s skip, and en is never skipped', async () => {
      const hung: Array<() => void> = []
      transcribeWavWithDeepgram.mockImplementation(async (_audio: Buffer, _type: string, lang: string) => {
        if (lang !== 'vi') return 'hello there'
        return new Promise((_resolve, reject) => { hung.push(() => reject(TIMEOUT)) })
      })
      const vietnamese = [1, 2, 3, 4].map((n) => ask(app, 'lang=vi', `vi-${n}`))
      await vi.waitFor(() => expect(hung).toHaveLength(4))
      vi.advanceTimersByTime(1_000)
      const english = await Promise.all([1, 2, 3, 4].map((n) => ask(app, 'lang=en', `en-${n}`)))
      expect(english.map((res) => res.json().data.transcript)).toEqual(Array(4).fill('hello there'))
      vi.advanceTimersByTime(19_000)
      for (const timeOut of hung) timeOut()
      expect((await Promise.all(vietnamese)).map((res) => res.json().data.transcript)).toEqual(Array(4).fill('xin chào'))
      expect(started()).toEqual([['voice-stt deepgram skip started', { model: 'nova-2', cause: 'timeout' }]])
      transcribeWavWithDeepgram.mockClear()
      expect((await ask(app, 'lang=vi')).json().data.transcript).toBe('xin chào')
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect((await ask(app, 'lang=en')).json().data.transcript).toBe('hello there')
    })

    it('an en answer after vi\'s 60 s neither ends vi\'s skip nor takes its trial', async () => {
      await takeDown()
      vi.advanceTimersByTime(60_000)
      expect((await ask(app, 'lang=en', 'english')).json().data).toEqual({ transcript: 'hello there', lang: 'en', fallback: true })
      expect(ended()).toEqual([])
      transcribeWavWithDeepgram.mockClear()
      let timeOut!: () => void
      transcribeWavWithDeepgram.mockImplementationOnce(() => new Promise((_resolve, reject) => { timeOut = () => reject(TIMEOUT) }))
      const trial = ask(app, 'lang=vi', 'trial')
      await vi.waitFor(() => expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce())
      expect((await ask(app, 'lang=vi', 'next')).json().data.transcript).toBe('xin chào')
      timeOut()
      expect((await trial).json().data.transcript).toBe('xin chào')
      expect((await ask(app, 'lang=vi', 'later')).json().data.transcript).toBe('xin chào')
      expect(transcribeWavWithDeepgram).toHaveBeenCalledOnce()
    })

    it('with no memory for the fallback the clip goes to Deepgram, then to the fallback once if it has room by then', async () => {
      await takeDown()
      const clip = wav(3)
      const other = 2 * clip.length
      onTestFinished(() => releaseVoice(voiceInflightBytes()))
      env.VOICE_INFLIGHT_MAX_BYTES = 5 * clip.length
      expect(reserveVoice(other)).toBe(true)
      transcribeWavWithDeepgram.mockImplementationOnce(async () => {
        releaseVoice(other)
        vi.advanceTimersByTime(20_000)
        throw TIMEOUT
      })
      expect((await ask(app, 'lang=vi')).json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: false })
      expect(transcribeWavWithDeepgram.mock.calls).toEqual([[expect.any(Buffer), 'audio/wav', 'vi', 20_000]])
      expect(transcribeFallback.mock.calls).toEqual([[expect.any(Buffer), 'vi', 80_000]])
      expect(voiceInflightBytes()).toBe(0)

      // Still none: Deepgram's answer stands, and the fallback, never asked, is still offered.
      env.VOICE_INFLIGHT_MAX_BYTES = 2 * clip.length
      expect((await ask(app, 'lang=vi')).json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: true })
      expect(transcribeFallback).toHaveBeenCalledOnce()
      expect(voiceInflightBytes()).toBe(0)
    })
  })

  describe('voice memory budget', () => {
    it('refuses an upload the budget cannot hold, before Deepgram', async () => {
      env.VOICE_INFLIGHT_MAX_BYTES = 64 * 1024
      const res = await send(app, wav(5)) // ~160 KB
      expect(res.statusCode).toBe(503)
      expect(res.json().error.code).toBe('VOICE_BUSY')
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(voiceInflightBytes()).toBe(0)
      expect(usedSeconds('user-1')).toBe(0)
    })

    it('holds the upload in the budget while it is transcribed and releases it after each answered clip', async () => {
      let heldDuring = 0
      transcribeWavWithDeepgram.mockImplementation(async () => {
        heldDuring = voiceInflightBytes()
        return 'ok'
      })
      expect((await send(app, wav(2))).statusCode).toBe(200)
      expect(heldDuring).toBeGreaterThanOrEqual(2 * BYTES_PER_SECOND)
      expect(voiceInflightBytes()).toBe(0)

      transcribeWavWithDeepgram.mockRejectedValueOnce(new Error('Deepgram HTTP 500'))
      expect((await send(app, wav(2))).statusCode).toBe(502)
      expect(voiceInflightBytes()).toBe(0)

      store.usage.set(`user:user-1|${new Date().toISOString().slice(0, 10)}`, {
        machineId: 'user:user-1', dayKey: new Date().toISOString().slice(0, 10), usedMs: 1_800_000, expiresAt: new Date(Date.now() + 86_400_000),
      })
      expect((await send(app, wav(2))).statusCode).toBe(429)
      expect(voiceInflightBytes()).toBe(0)
    })
  })
})
