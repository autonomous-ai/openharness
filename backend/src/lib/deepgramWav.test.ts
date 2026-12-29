import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { logger } from '../utils/logger.js'
import { transcribeWavWithDeepgram } from './deepgramWav.js'

vi.mock('../config/env.js', () => ({ env: { DEEPGRAM_API_KEY: 'dg-key' } }))

// #5574: an empty 200 from Deepgram says nothing on its own; one line tells whether it heard the whole clip.

/** A real 16 kHz mono 16-bit PCM WAV of `ms` milliseconds of silence. */
function pcmWav(ms: number): Buffer {
  const rate = 16_000
  const data = Buffer.alloc((rate * 2 * ms) / 1000)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

function answer(body: unknown): void {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })))
}

const FIELDS = ['requestId', 'deepgramMs', 'audioMs', 'model', 'lang', 'confidence']
let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('transcribeWavWithDeepgram on an empty transcript', () => {
  it('logs one line with what Deepgram heard against the clip, and returns empty', async () => {
    answer({
      metadata: { request_id: 'a1b2c3d4-0000-4e5f-9abc-1234567890ab', duration: 10.65, channels: 1 },
      results: { channels: [{ alternatives: [{ transcript: '  ', confidence: 0 }] }] },
    })
    await expect(transcribeWavWithDeepgram(pcmWav(10_650), 'audio/wav', 'vi')).resolves.toEqual({ transcript: '', unsure: [] })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith('deepgram empty transcript', {
      requestId: 'a1b2c3d4-0000-4e5f-9abc-1234567890ab',
      deepgramMs: 10_650,
      audioMs: 10_650,
      model: 'nova-2',
      lang: 'vi',
      confidence: 0,
    })
  })

  it('logs nothing when Deepgram heard words', async () => {
    answer({ metadata: { request_id: 'abc', duration: 1 }, results: { channels: [{ alternatives: [{ transcript: 'xin chào', confidence: 0.9 }] }] } })
    await expect(transcribeWavWithDeepgram(pcmWav(1000), 'audio/wav', 'vi')).resolves.toEqual({ transcript: 'xin chào', unsure: [] })
    expect(warn).not.toHaveBeenCalled()
  })

  it('drops a request id that is not a plain id', async () => {
    answer({ metadata: { request_id: 'id with spaces\nforged line', duration: 2 }, results: { channels: [{ alternatives: [{ transcript: '' }] }] } })
    await transcribeWavWithDeepgram(pcmWav(2000), 'audio/wav', 'en')
    answer({ metadata: { request_id: 12345, duration: 'long' }, results: { channels: [{ alternatives: [{ transcript: '' }] }] } })
    await transcribeWavWithDeepgram(pcmWav(2000), 'audio/wav', 'en')
    expect(warn).toHaveBeenCalledTimes(2)
    for (const [, ctx] of warn.mock.calls) {
      expect(ctx.requestId).toBeUndefined()
      expect(ctx.model).toBe('nova-3')
    }
    expect(warn.mock.calls[1][1].deepgramMs).toBeUndefined()
  })

  it('logs undefined fields, once, when the answer has no metadata and the audio is no PCM WAV', async () => {
    answer({ results: { channels: [{ alternatives: [{ transcript: '' }] }] } })
    await expect(transcribeWavWithDeepgram(Buffer.from('not a wav'), 'audio/wav', 'fr')).resolves.toEqual({ transcript: '', unsure: [] })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][1]).toEqual({
      requestId: undefined, deepgramMs: undefined, audioMs: null, model: 'nova-3', lang: 'fr', confidence: undefined,
    })
  })

  it('logs only its fields: never the transcript or the audio', async () => {
    answer({ metadata: { request_id: 'r1', duration: 3, sha256: 'x' }, results: { channels: [{ alternatives: [{ transcript: ' ', confidence: 0.1, words: [] }] }] } })
    await transcribeWavWithDeepgram(pcmWav(3000), 'audio/wav', 'vi')
    expect(Object.keys(warn.mock.calls[0][1]).sort()).toEqual([...FIELDS].sort())
  })
})

// #6077: what the voice route logs and acts on is the code. The message stays as it was, for the Cursor route's log.
describe('transcribeWavWithDeepgram on a fault', () => {
  const ask = () => transcribeWavWithDeepgram(pcmWav(1000), 'audio/wav', 'en')
  const failing = (error: unknown) => vi.stubGlobal('fetch', vi.fn(async () => { throw error }))
  /** A 200 whose body fails as it is read. */
  const cutShort = (error: unknown) => vi.stubGlobal('fetch', vi.fn(async () =>
    new Response(new ReadableStream({ start: (body) => body.error(error) }), { status: 200 })))
  const timedOut = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')

  it.each([402, 503])('carries the HTTP status %i as its code', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no credit', { status })))
    await expect(ask()).rejects.toMatchObject({ code: String(status), message: `Deepgram HTTP ${status}: no credit` })
  })

  it('is timeout past its deadline, before the answer or inside it', async () => {
    failing(timedOut())
    await expect(ask()).rejects.toMatchObject({ code: 'timeout', name: 'TimeoutError' })
    cutShort(timedOut())
    await expect(ask()).rejects.toMatchObject({ code: 'timeout', name: 'TimeoutError' })
  })

  it('is network when the connection fails, before the answer or inside it', async () => {
    failing(new TypeError('fetch failed'))
    await expect(ask()).rejects.toMatchObject({ code: 'network', message: 'fetch failed' })
    cutShort(new TypeError('terminated'))
    await expect(ask()).rejects.toMatchObject({ code: 'network', message: 'terminated' })
  })

  it('is response for an answer it cannot read', async () => {
    for (const body of ['<html>busy</html>', 'null', '{"results":{"channels":[{"alternatives":[{"transcript":5}]}]}}',
      // A 200 that holds no transcript at all, not one with no words.
      '{}', '{"err_code":"x"}', '{"results":{"channels":{"0":{"alternatives":[{"transcript":""}]}}}}',
      '{"results":{"channels":[]}}', '{"results":{"channels":[{"alternatives":[]}]}}']) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })))
      await expect(ask(), body).rejects.toMatchObject({ code: 'response' })
    }
    expect(warn).not.toHaveBeenCalled()
  })

  describe('a refusal whose words are slow', () => {
    afterEach(() => { vi.useRealTimers() })

    /** A 503 whose body is `body`'s to write, and whether it was let go. */
    const refusing = () => {
      const cancelled = vi.fn()
      let body!: ReadableStreamDefaultController<Uint8Array>
      vi.stubGlobal('fetch', vi.fn(async () =>
        new Response(new ReadableStream<Uint8Array>({ start: (c) => { body = c }, cancel: cancelled }), { status: 503 })))
      return { cancelled, write: (text: string) => body.enqueue(new TextEncoder().encode(text)), end: () => body.close() }
    }
    const settle = () => {
      const seen: { error?: unknown } = {}
      ask().catch((error: unknown) => { seen.error = error })
      return seen
    }

    it('waits 1 s for them, then is its status all the same, with the body let go and no timer left', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { cancelled } = refusing()
      const seen = settle()
      await vi.advanceTimersByTimeAsync(999)
      expect(seen.error).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(seen.error).toMatchObject({ code: '503', message: 'Deepgram HTTP 503: ' })
      expect(cancelled).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    })

    it('keeps words that come within it, as before', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { cancelled, write, end } = refusing()
      const seen = settle()
      await vi.advanceTimersByTimeAsync(500)
      write('no ')
      await vi.advanceTimersByTimeAsync(400)
      write('credit')
      end()
      await vi.advanceTimersByTimeAsync(0)
      expect(seen.error).toMatchObject({ code: '503', message: 'Deepgram HTTP 503: no credit' })
      expect(cancelled).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    })

    it('is its status when the call\'s own deadline ends first', async () => {
      vi.stubGlobal('fetch', vi.fn(async () =>
        new Response(new ReadableStream({ start: (body) => body.error(timedOut()) }), { status: 503 })))
      await expect(ask()).rejects.toMatchObject({ code: '503', message: 'Deepgram HTTP 503: ' })
    })

    it('leaves no connection open to a real server that stalls', async () => {
      let closed: Promise<unknown> | undefined
      const server = createServer((req, res) => {
        closed = once(res, 'close')
        req.resume()
        res.writeHead(503)
        res.write('no cre')
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      onTestFinished(() => { server.closeAllConnections(); server.close() })
      const realFetch = globalThis.fetch
      vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
        realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, init))
      await expect(ask()).rejects.toMatchObject({ code: '503' })
      await closed
    })
  })
})

describe('transcribeWavWithDeepgram with the words to expect', () => {
  const urls: URL[] = []
  const answers = (...statuses: number[]) => {
    urls.length = 0
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
      urls.push(new URL(String(url)))
      const status = statuses.shift() ?? 200
      return new Response(status === 200 ? JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: 'the desk plans', words: [{ word: 'plans', punctuated_word: 'plans', confidence: 0.4 }, { word: 'arm', confidence: 0.99 }] }] }] } })
        : JSON.stringify({ err_msg: 'Keyterm limit exceeded.' }), { status })
    }))
  }
  const ask = (lang: string, terms: string[]) => transcribeWavWithDeepgram(pcmWav(1000), 'audio/wav', lang, 60_000, terms)

  it('asks for each of them, kept out of Deepgram\'s usage records, and says which words it doubts', async () => {
    answers()
    expect(await ask('en', ['Phone prices', 'C++'])).toEqual({ transcript: 'the desk plans', unsure: ['plans'] })
    expect(urls[0].searchParams.getAll('keyterm')).toEqual(['Phone prices', 'C++'])
    expect(urls[0].searchParams.get('redact_usage')).toBe('true')
  })

  it('refused with them asks once more without: they cost no words', async () => {
    answers(400)
    expect((await ask('en', ['Phone prices'])).transcript).toBe('the desk plans')
    expect(urls.map((url) => url.searchParams.getAll('keyterm'))).toEqual([['Phone prices'], []])
    answers(400, 400)
    await expect(ask('en', ['Phone prices'])).rejects.toMatchObject({ code: '400' })
    expect(urls).toHaveLength(2)
    // Nothing else is asked twice, nor a refusal that had none.
    for (const [status, terms] of [[500, ['Phone prices']], [400, []]] as const) {
      answers(status)
      await expect(ask('en', [...terms])).rejects.toMatchObject({ code: String(status) })
      expect(urls).toHaveLength(1)
    }
  })

  it('has none for Vietnamese, whose model takes none', async () => {
    answers()
    await ask('vi', ['Giá điện thoại'])
    expect([urls[0].searchParams.get('model'), urls[0].searchParams.getAll('keyterm')]).toEqual(['nova-2', []])
  })
})
