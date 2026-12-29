// POST /api/voice/stt — the phone's voice input and the cabled dial, transcribed on Harness's Deepgram key.
//
// Pinned here: that one account cannot spend that key without bound. The account's plan bounds its seconds a
// day, however many clips they come in, and an upload the process-wide voice memory budget cannot hold is
// refused before it is buffered. Deepgram is never called for a refused clip, and every answered clip gives
// its memory back.
import http from 'node:http'
import { once } from 'node:events'
import type { AddressInfo, Socket } from 'node:net'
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
import { FALLBACK_MODEL } from '../lib/fallbackStt.js'
import { wavFile } from '../lib/wav.test-support.js'
import { errorHandler } from '../middlewares/errorHandler.js'
import { registerAuthMiddleware } from '../middlewares/authMiddleware.js'
import { env } from '../config/env.js'
import { voiceInflightBytes } from '../lib/voiceBudget.js'
import { takeVoiceSlot, useSharedVoiceSlots } from '../lib/voiceSlots.js'
import { FakeSlotStore } from '../lib/voiceSlots.test-support.js'
import { logger } from '../utils/logger.js'

const FREE: PlanRow = { id: 'plan-free', autonomousEnv: 'prod', isDefault: true, dailyVoiceLimitSeconds: 120 * 60 }
const PRO: PlanRow = { id: 'plan-pro', autonomousEnv: 'prod', isDefault: false, dailyVoiceLimitSeconds: 120 * 60 }
const MAX: PlanRow = { id: 'plan-max', autonomousEnv: 'prod', isDefault: false, dailyVoiceLimitSeconds: 10 * 60 * 60 }
/** No plan is seeded without a limit; a row that says 0 still means none. */
const UNLIMITED: PlanRow = { id: 'plan-unlimited', autonomousEnv: 'prod', isDefault: false, dailyVoiceLimitSeconds: 0 }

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

/** The account has already spent [seconds] of today's voice: hours of audio, without holding any in memory. */
const spent = (user: string, seconds: number) => {
  const dayKey = new Date().toISOString().slice(0, 10)
  store.usage.set(`user:${user}|${dayKey}`, {
    machineId: `user:${user}`, dayKey, usedMs: seconds * 1000, expiresAt: new Date(Date.now() + 86_400_000),
  })
}

let app: FastifyInstance
const budget = env.VOICE_INFLIGHT_MAX_BYTES
// Off unless a test turns it on, so a local .env's key cannot change what these tests see.
const openRouterKey = env.JEV_OPENROUTER_API_KEY

beforeEach(async () => {
  vi.clearAllMocks()
  store.machines = []
  store.plans = [FREE, PRO, MAX, UNLIMITED]
  store.usage.clear()
  store.reservations.clear()
  env.VOICE_INFLIGHT_MAX_BYTES = budget
  env.JEV_OPENROUTER_API_KEY = undefined
  authenticateAccessToken.mockImplementation(async (token: string) => ({
    sub: token.replace('token-of-', ''), email: 'someone@example.com', role: 'user', autonomousEnv: 'prod',
  }))
  transcribeWavWithDeepgram.mockResolvedValue({ transcript: 'hello there', unsure: [] })
  app = await build()
})

afterEach(async () => {
  await app.close()
  env.VOICE_INFLIGHT_MAX_BYTES = budget
  env.JEV_OPENROUTER_API_KEY = openRouterKey
})

describe('POST /api/voice/stt', () => {
  it('has Deepgram expect the words its header names, checked, and says which words it doubts; neither is in a log', async () => {
    const logged = (['debug', 'info', 'warn', 'error'] as const).map((level) => vi.spyOn(logger, level).mockImplementation(() => {}))
    onTestFinished(() => { for (const spy of logged) spy.mockRestore() })
    transcribeWavWithDeepgram.mockResolvedValueOnce({ transcript: 'the desk plans', unsure: ['plans'] })
    const res = await send(app, wav(3), 'user-1', 'audio/wav', { 'x-harness-voice-terms': Buffer.from(JSON.stringify(['desk plants', 'a/b'])).toString('base64url') })
    expect(res.json()).toEqual({ success: true, data: { transcript: 'the desk plans', lang: 'en', fallback: false, unsure: ['plans'] } })
    expect(transcribeWavWithDeepgram).toHaveBeenLastCalledWith(expect.any(Buffer), 'audio/wav', 'en', 60_000, ['desk plants'])
    expect(JSON.stringify(logged.flatMap((spy) => spy.mock.calls))).not.toMatch(/lam[bp]/)
    // One that is no list of words asks as before.
    await send(app, wav(3), 'user-1', 'audio/wav', { 'x-harness-voice-terms': '%%%' })
    expect(transcribeWavWithDeepgram).toHaveBeenLastCalledWith(expect.any(Buffer), 'audio/wav', 'en', 60_000)
  })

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
      transcribeWavWithDeepgram.mockImplementationOnce(async () => { vi.advanceTimersByTime(1_200); return { transcript: 'hello there', unsure: [] } })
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

  it('transcribes every clip of a burst: 14 by one account within a minute all reach Deepgram', async () => {
    // The clock stands still, so all 14 are in one minute.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T12:00:30.000Z') })
    try {
      const codes: number[] = []
      for (let i = 0; i < 14; i++) codes.push((await send(app, wav(1))).statusCode)
      expect(codes).toEqual(Array(14).fill(200))
      expect(transcribeWavWithDeepgram).toHaveBeenCalledTimes(14)
      expect(usedSeconds('user-1')).toBe(14)
    } finally {
      vi.useRealTimers()
    }
  })

  describe('daily seconds by plan', () => {
    it('refuses a Free account past 120 minutes a day, in plain words, without calling Deepgram', async () => {
      spent('user-1', 7140)
      const res = await send(app, wav(61))
      expect(res.statusCode).toBe(429)
      expect(res.json().error.code).toBe('DAILY_VOICE_LIMIT_REACHED')
      expect(res.json().error.message).toMatch(/today's voice limit/i)
      expect(res.json().error.message).toMatch(/120 minutes/)
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(usedSeconds('user-1')).toBe(7140)
      // What is left still passes.
      expect((await send(app, wav(60))).statusCode).toBe(200)
    })

    it('gives a Pro account 120 minutes a day', async () => {
      store.machines = [{ userId: 'user-1', planId: FREE.id }, { userId: 'user-1', planId: PRO.id }]
      spent('user-1', 6850)
      expect((await send(app, wav(290))).statusCode).toBe(200)
      expect((await send(app, wav(61))).statusCode).toBe(429)
    })

    it('gives a Max account 10 hours a day, then refuses it in hours, without calling Deepgram', async () => {
      store.machines = [{ userId: 'user-1', planId: FREE.id }, { userId: 'user-1', planId: MAX.id }]
      spent('user-1', 35_940)
      expect((await send(app, wav(60))).statusCode).toBe(200)
      expect(usedSeconds('user-1')).toBe(36_000)
      transcribeWavWithDeepgram.mockClear()
      const res = await send(app, wav(1))
      expect(res.statusCode).toBe(429)
      expect(res.json().error.code).toBe('DAILY_VOICE_LIMIT_REACHED')
      expect(res.json().error.message).toBe("You've used today's voice limit (10 hours a day). It resets at midnight UTC.")
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(usedSeconds('user-1')).toBe(36_000)
    })

    it('lifts the cap for an account on an unlimited plan', async () => {
      store.machines = [{ userId: 'user-1', planId: UNLIMITED.id }]
      spent('user-1', 36_000)
      expect((await send(app, wav(590))).statusCode).toBe(200)
    })

    it('does not grant a plan through a deleted machine or an unpaid checkout', async () => {
      store.machines = [
        { userId: 'user-1', planId: MAX.id, deletedAt: new Date() },
        { userId: 'user-1', planId: PRO.id, billingStatus: 'pending', billingActivatedAt: null },
      ]
      spent('user-1', 6580)
      expect((await send(app, wav(590))).statusCode).toBe(200)
      expect((await send(app, wav(31))).statusCode).toBe(429)
    })

    it('does not grant a plan through a machine whose subscription lapsed', async () => {
      store.machines = [{ userId: 'user-1', planId: MAX.id, billingStatus: 'suspended', billingActivatedAt: new Date('2026-10-01') }]
      spent('user-1', 6580)
      expect((await send(app, wav(590))).statusCode).toBe(200)
      expect((await send(app, wav(31))).statusCode).toBe(429)
    })

    it('holds even with no plan rows: a forgotten default never means unlimited', async () => {
      store.plans = []
      spent('user-1', 6580)
      expect((await send(app, wav(590))).statusCode).toBe(200)
      expect((await send(app, wav(31))).statusCode).toBe(429)
    })

    it('gives an account with no plan to read the same 120 minutes', async () => {
      store.plans = []
      spent('user-1', 7140)
      expect((await send(app, wav(60))).statusCode).toBe(200)
      expect((await send(app, wav(1))).json().error.message).toMatch(/120 minutes/)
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
        return { transcript: 'hello there', unsure: [] }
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
          return { transcript: 'hello there', unsure: [] }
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

    it('a refused clip (quota, not WAV) records nothing', async () => {
      expect((await send(app, wav(5, 16_000, 0x55), 'user-1', 'audio/wav', DIAL)).statusCode).toBe(415)
      spent('user-1', 7200)
      expect((await send(app, wav(2), 'user-1', 'audio/wav', DIAL)).statusCode).toBe(429)
      expect(recordVoiceUsage).not.toHaveBeenCalled()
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

    it.each([
      ['refused', { outcome: 'failed', status: '402' }, 'fallback 402'],
      ['unreachable', { outcome: 'failed', status: 'NETWORK' }, 'fallback NETWORK'],
      ['past its deadline', { outcome: 'timeout' }, 'fallback timeout'],
    ])('a fallback=1 upload whose fallback is %s is the 502: Deepgram is not asked, and the seconds go back (#6077)', async (_name, result, code) => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
      const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
      transcribeFallback.mockResolvedValueOnce({ transcript: '', ms: 120, ...result })
      const res = await ask(app, 'lang=vi&fallback=1', 'user-1', DIAL)
      expect(res.statusCode).toBe(502)
      expect(res.json().error.code).toBe('STT_FAILED')
      expect(transcribeFallback).toHaveBeenCalledOnce()
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(usedSeconds('user-1')).toBe(0)
      expect(statuses()).toEqual(['released'])
      expect(recordVoiceUsage).not.toHaveBeenCalled()
      expect(voiceInflightBytes()).toBe(0)
      expect(info.mock.calls).toEqual([
        ['voice-stt fallback', { user: 'user-1', model: FALLBACK_MODEL, lang: 'vi', ms: 120, chars: 0, ...result }],
      ])
      expect(error.mock.calls).toEqual([['voice-stt failed', { user: 'user-1', error: code, sttMs: expect.any(Number) }]])
    })

    it('a fallback=1 upload with no memory for the fallback\'s copies is the 502 too, said in a log line', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
      const clip = wavFile({ seconds: 3 })
      env.VOICE_INFLIGHT_MAX_BYTES = 2 * clip.length
      expect((await post(clip)).statusCode).toBe(502)
      expect(transcribeFallback).not.toHaveBeenCalled()
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith('voice-stt fallback skipped: voice memory budget full',
        { user: 'user-1', bytes: 3 * clip.length })
      expect(error.mock.calls).toEqual([['voice-stt failed', { user: 'user-1', error: 'fallback memory', sttMs: expect.any(Number) }]])
      expect(usedSeconds('user-1')).toBe(0)
      expect(statuses()).toEqual(['released'])
      expect(recordVoiceUsage).not.toHaveBeenCalled()
      expect(voiceInflightBytes()).toBe(0)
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
      const post = (agent: http.Agent) => {
        const { payload, headers } = multipart(wav(3))
        const req = http.request({ agent, host: '127.0.0.1', port: (app.server.address() as AddressInfo).port, method: 'POST',
          path: `${VOICE_STT_PATH}?lang=vi`,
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
    })

    it.each<[string, () => Promise<Response>, number]>([
      ['a timeout', timeout, 1],
      ['three refusals', status(402), 3],
    ])('the clip after %s still asks Deepgram first', async (_name, fault, times) => {
      answer = fault
      for (let i = 0; i < times; i++) expect((await ask(app, 'lang=vi', `user-${i}`)).json().data.transcript).toBe('xin chào')
      transcribeFallback.mockClear()
      answer = async () => new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: 'hello there' }] }] } }), { status: 200 })
      expect((await ask(app, 'lang=vi')).json().data).toEqual({ transcript: 'hello there', lang: 'vi', fallback: true })
      expect(transcribeFallback).not.toHaveBeenCalled()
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

    it('an error after Deepgram\'s words never asks the fallback', async () => {
      transcribeWavWithDeepgram.mockResolvedValue({ transcript: 'hello there', unsure: [] })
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

  // Over real HTTP: an injected request has no connection to keep, reuse or lose.
  describe('an upload is one audio part', () => {
    const B = 'harness-1766577600000000'
    /** The part cli/src/cable/cableHost.ts `multipart` and mobile/lib/api/multipart_body.dart build, and only it. */
    const filePart = (audio: Buffer) => Buffer.concat([
      Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
      audio, Buffer.from('\r\n'),
    ])
    const field = (name: string, bytes = 2) =>
      Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${'x'.repeat(bytes)}\r\n`)
    const end = Buffer.from(`--${B}--\r\n`)
    const unhandled: unknown[] = []
    const onUnhandled = (err: unknown) => { unhandled.push(err) }
    let agent: http.Agent

    beforeEach(async () => {
      unhandled.length = 0
      process.on('unhandledRejection', onUnhandled)
      process.on('uncaughtException', onUnhandled)
      agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
      await app.listen({ port: 0, host: '127.0.0.1' })
    })
    afterEach(() => {
      agent.destroy()
      process.off('unhandledRejection', onUnhandled)
      process.off('uncaughtException', onUnhandled)
    })

    /** Posts [pieces], each written once the one before has left, and reads the whole answer. */
    const post = async (...pieces: Buffer[]) => {
      const req = http.request({ agent, host: '127.0.0.1', port: (app.server.address() as AddressInfo).port, method: 'POST',
        path: `${VOICE_STT_PATH}?lang=en`, headers: { authorization: 'Bearer token-of-user-1',
          'content-type': `multipart/form-data; boundary=${B}`, 'content-length': Buffer.concat(pieces).length } })
      const answered = once(req, 'response') as Promise<[http.IncomingMessage]>
      for (const piece of pieces) await new Promise<void>((resolve, reject) => { req.write(piece, (err) => (err ? reject(err) : resolve())) })
      req.end()
      const [res] = await answered
      let text = ''
      for await (const chunk of res) text += chunk
      return { status: res.statusCode, body: JSON.parse(text), reused: req.reusedSocket }
    }
    const REFUSED = { success: false, error: { code: 'BAD_REQUEST', message: 'Expected a multipart/form-data upload' } }
    /** Nothing of the last upload is left, and its connection serves the next one. */
    const servesTheNext = async () => {
      expect(voiceInflightBytes()).toBe(0)
      expect(await post(filePart(wav(1)), end)).toMatchObject({ status: 200, reused: true })
      expect(unhandled).toEqual([])
    }

    it('answers the upload the phone and the CLI send', async () => {
      const res = await post(filePart(wav(300)), end)
      expect(res).toMatchObject({ status: 200, body: { success: true, data: { transcript: 'hello there', lang: 'en' } } })
      expect((transcribeWavWithDeepgram.mock.calls[0][0] as Buffer).equals(wav(300))).toBe(true)
      await servesTheNext()
    })

    it.each<[string, () => Buffer[]]>([
      ['a field, in one write', () => [Buffer.concat([field('note'), filePart(wav(1)), end])]],
      ['a field, in writes of its own', () => [field('note'), filePart(wav(1)), end]],
      ['a large field and a long clip', () => [field('note', 900_000), filePart(wav(60)), end]],
      ['many fields', () => [Buffer.concat(Array.from({ length: 2_000 }, (_, i) => field(`n${i}`))), filePart(wav(1)), end]],
    ])('refuses %s before the audio', async (_what, pieces) => {
      expect(await post(...pieces())).toMatchObject({ status: 400, body: REFUSED })
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      expect(usedSeconds('user-1')).toBe(0)
      await servesTheNext()
    })

    it('refuses a field with no audio', async () => {
      expect(await post(field('note'), end)).toMatchObject({ status: 400, body: REFUSED })
      await servesTheNext()
    })

    it.each<[string, () => Buffer[]]>([
      ['a field, in one write', () => [Buffer.concat([filePart(wav(1)), field('note'), end])]],
      ['a field, in writes of its own', () => [filePart(wav(1)), field('note'), end]],
      ['many large fields', () => [filePart(wav(60)), ...Array.from({ length: 40 }, (_, i) => field(`n${i}`, 900_000)), end]],
      ['a second clip', () => [filePart(wav(1)), filePart(wav(60)), end]],
    ])('answers the audio alone when %s follows it', async (_what, pieces) => {
      expect((await post(...pieces())).status).toBe(200)
      expect(transcribeWavWithDeepgram).toHaveBeenCalledTimes(1)
      await servesTheNext()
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
        return { transcript: 'ok', unsure: [] }
      })
      expect((await send(app, wav(2))).statusCode).toBe(200)
      expect(heldDuring).toBeGreaterThanOrEqual(2 * BYTES_PER_SECOND)
      expect(voiceInflightBytes()).toBe(0)

      transcribeWavWithDeepgram.mockRejectedValueOnce(new Error('Deepgram HTTP 500'))
      expect((await send(app, wav(2))).statusCode).toBe(502)
      expect(voiceInflightBytes()).toBe(0)

      spent('user-1', 7200)
      expect((await send(app, wav(2))).statusCode).toBe(429)
      expect(voiceInflightBytes()).toBe(0)
    })
  })

  describe('running at once', () => {
    let slots: FakeSlotStore
    beforeEach(() => { slots = new FakeSlotStore(); useSharedVoiceSlots(slots) })
    afterEach(() => { useSharedVoiceSlots(null); vi.restoreAllMocks() })
    const freed = () => vi.waitFor(() => {
      expect(slots.held('user-1')).toBe(0)
      expect(voiceInflightBytes()).toBe(0)
    })

    it('answers an upload past the 10 as a full memory budget does, touching neither it, the quota nor Deepgram', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      env.VOICE_INFLIGHT_MAX_BYTES = 1
      const full = await send(app, wav(1))
      expect(full.statusCode).toBe(503)
      warn.mockClear()

      const held = await Promise.all(Array.from({ length: 10 }, () => takeVoiceSlot('user-1')))
      const res = await send(app, wav(1))
      expect(res.statusCode).toBe(503)
      expect(res.json()).toEqual(full.json())
      expect(res.json().error.code).toBe('VOICE_BUSY')
      // The budget has no room either, and it is not what refused.
      expect(warn.mock.calls).toEqual([['voice-stt: too many running at once', { user: 'user-1' }]])
      expect(store.reservations.size).toBe(0)
      expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()

      env.VOICE_INFLIGHT_MAX_BYTES = budget
      held[0]!()
      expect((await send(app, wav(1))).statusCode).toBe(200)
      for (const release of held) release!()
    })

    it.each<[string, () => Promise<{ statusCode: number }>, number]>([
      ['is answered', () => send(app, wav(1)), 200],
      ['fails at the transcriber', () => {
        transcribeWavWithDeepgram.mockRejectedValueOnce(new Error('Deepgram HTTP 500'))
        return send(app, wav(1))
      }, 502],
      ['is past the day\'s voice', () => { spent('user-1', 7200); return send(app, wav(1)) }, 429],
      ['is not WAV', () => send(app, Buffer.alloc(64, 1)), 415],
      ['has no memory', () => { env.VOICE_INFLIGHT_MAX_BYTES = 1; return send(app, wav(1)) }, 503],
    ])('gives its slot back when the upload %s', async (_how, upload, status) => {
      const hold = vi.spyOn(slots, 'hold')
      expect((await upload()).statusCode).toBe(status)
      expect(hold).toHaveBeenCalledTimes(1)
      await freed()
    })

    // A real server and client: an injected request has no connection to lose.
    describe('the client leaves mid-upload', () => {
      let req: http.ClientRequest
      afterEach(() => { req.destroy() })
      /** Sends the start of an upload, [bytes] of its audio. `read` waits until the server has them all. */
      const begin = async (bytes: number) => {
        let connection!: Socket
        app.server.once('connection', (socket) => { connection = socket })
        await app.listen({ port: 0, host: '127.0.0.1' })
        const { payload, headers } = multipart(Buffer.alloc(bytes))
        req = http.request({ host: '127.0.0.1', port: (app.server.address() as AddressInfo).port, method: 'POST',
          path: VOICE_STT_PATH, headers: { ...headers, 'content-length': payload.length + 1_000_000, authorization: 'Bearer token-of-user-1' } })
        req.on('error', () => { /* its own hang-up */ })
        req.write(payload.subarray(0, -30))
        const read = () => vi.waitFor(() => expect(connection.bytesRead).toBeGreaterThan(bytes), { timeout: 5_000 })
        // Not once(): the server's socket also emits the cut request's parse error.
        const leave = async () => { const closed = new Promise((resolve) => connection.once('close', resolve)); req.destroy(); await closed }
        return { read, leave }
      }

      it.each([['inside its audio', 64_000], ['past the size limit', 25 * 1024 * 1024 + 64_000]])('%s', async (_where, bytes) => {
        const { read, leave } = await begin(bytes)
        await vi.waitFor(() => expect(slots.held('user-1')).toBe(1))
        await read()
        await leave()
        await freed()
        expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
      })

      it('while its slot is being taken', async () => {
        let open!: () => void
        const gate = new Promise<void>((resolve) => { open = resolve })
        const hold = slots.hold.bind(slots)
        const asked = vi.spyOn(slots, 'hold').mockImplementationOnce(async (...args) => { await gate; return hold(...args) })
        const drop = vi.spyOn(slots, 'drop')
        const { leave } = await begin(64_000)
        await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
        await leave()
        open()
        await vi.waitFor(() => expect(drop).toHaveBeenCalledTimes(1))
        await freed()
      })
    })
  })
})
