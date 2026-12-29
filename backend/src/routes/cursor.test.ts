// POST /api/cursor/stt — the Cursor app's dictation, on its shared secret.
//
// Pinned here: the language the caller names, on the query or as a form field, is the one Deepgram is asked
// to transcribe in. Deepgram itself is faked at fetch, so no request leaves and no real key is needed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'

import { cursorRoutes, CURSOR_STT_PATH } from './cursor.js'
import { errorHandler } from '../middlewares/errorHandler.js'
import { env } from '../config/env.js'

const urls: string[] = []
const contentTypes: string[] = []

const saved = { stt: env.CURSOR_STT_API_KEY, deepgram: env.DEEPGRAM_API_KEY }
let app: FastifyInstance

beforeEach(async () => {
  urls.length = 0
  contentTypes.length = 0
  env.CURSOR_STT_API_KEY = 'test-key'
  env.DEEPGRAM_API_KEY = 'dg-key'
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
    urls.push(String(url))
    contentTypes.push(String((init?.headers as Record<string, string> | undefined)?.['Content-Type']))
    return new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: 'hallo' }] }] } }), { status: 200 })
  }))
  app = Fastify()
  app.setErrorHandler(errorHandler)
  await app.register(cursorRoutes)
  await app.ready()
})

afterEach(async () => {
  await app.close()
  vi.unstubAllGlobals()
  env.CURSOR_STT_API_KEY = saved.stt
  env.DEEPGRAM_API_KEY = saved.deepgram
})

/** One-file multipart, with any form fields placed before the file part (where `req.file()` sees them). */
function multipart(fields: Record<string, string> = {}): { payload: Buffer; headers: Record<string, string> } {
  const boundary = 'harness-test-boundary'
  const parts = Object.entries(fields).map(([name, value]) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
  const payload = Buffer.concat([
    Buffer.from(parts.join('')),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
    Buffer.from('RIFF-not-really-audio'),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, api_key: 'test-key' } }
}

const query = (url: string) => Object.fromEntries(new URL(url).searchParams)

describe('POST /api/cursor/stt', () => {
  it('passes lang=de on the query through to Deepgram', async () => {
    const { payload, headers } = multipart()
    const res = await app.inject({ method: 'POST', url: `${CURSOR_STT_PATH}?lang=de`, payload, headers })
    expect(res.statusCode).toBe(200)
    expect(res.json().data).toEqual({ transcript: 'hallo', lang: 'de' })
    expect(urls).toHaveLength(1)
    expect(query(urls[0])).toMatchObject({ model: 'nova-3', language: 'de' })
    expect(contentTypes).toEqual(['audio/wav'])
  })

  it('passes a lang=de form field through to Deepgram', async () => {
    const { payload, headers } = multipart({ lang: 'de' })
    const res = await app.inject({ method: 'POST', url: CURSOR_STT_PATH, payload, headers })
    expect(res.statusCode).toBe(200)
    expect(res.json().data).toEqual({ transcript: 'hallo', lang: 'de' })
    expect(urls).toHaveLength(1)
    expect(query(urls[0])).toMatchObject({ model: 'nova-3', language: 'de' })
    expect(contentTypes).toEqual(['audio/wav'])
  })

  it('takes a lang field among 20, and refuses more fields than that', async () => {
    const fields = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i ? `f${i}` : 'lang', 'de']))
    const post = (n: number) => {
      const { payload, headers } = multipart(fields(n))
      return app.inject({ method: 'POST', url: CURSOR_STT_PATH, payload, headers })
    }
    const taken = await post(20)
    expect(taken.statusCode).toBe(200)
    expect(taken.json().data.lang).toBe('de')
    const refused = await post(21)
    expect(refused.statusCode).toBe(400)
    expect(refused.json()).toMatchObject({ success: false, error: { code: 'BAD_REQUEST' } })
    expect(urls).toHaveLength(1)
  })
})
