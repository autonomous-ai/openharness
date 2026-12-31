// Deepgram's live socket, against a local stand-in (a `ws` server on a free port): what the backend sends it, what it
// makes of its answers, and every bound on a peer it does not control.
import { once } from 'node:events'
import net from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDeepgram, waiter } from './deepgramLive.test-support.js'
import {
  FINALIZE_TIMEOUT_MS, KEEPALIVE_MS, LIVE_OPEN_TIMEOUT_MS, LIVE_SLOW_BYTES, RESULT_TEXT_MAX_BYTES,
  openDeepgramLive, type DeepgramLive, type LiveDone, type LiveHandlers, type LiveResult,
} from './deepgramLive.js'

type Call = { kind: 'open' } | { kind: 'result'; result: LiveResult } | { kind: 'done'; done: LiveDone }
  | { kind: 'failed'; code: string; detail: string }

/** The handlers' calls, in order. */
function recorder() {
  const calls: Call[] = []
  const w = waiter()
  const push = (call: Call) => { calls.push(call); w.wake() }
  const handlers: LiveHandlers = {
    open: () => push({ kind: 'open' }),
    result: (result) => push({ kind: 'result', result }),
    done: (done) => push({ kind: 'done', done }),
    failed: (code, detail) => push({ kind: 'failed', code, detail }),
  }
  const of = <K extends Call['kind']>(kind: K) => calls.filter((c): c is Extract<Call, { kind: K }> => c.kind === kind)
  const until = async <K extends Call['kind']>(kind: K, count = 1) => {
    await w.until(() => of(kind).length >= count)
    return of(kind)[count - 1]
  }
  return { calls, handlers, until, of }
}

const KEY = 'dg-secret-key'
let fake: FakeDeepgram

beforeEach(async () => {
  // Only the timers: sockets, and the events the tests wait on, run for real.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  fake = await FakeDeepgram.start()
})
afterEach(async () => {
  vi.useRealTimers()
  await fake.close()
})

async function opened(lang = 'en', sr = 16000, terms?: true) {
  const rec = recorder()
  const live = openDeepgramLive({ apiKey: KEY, lang, sr, terms, url: fake.url }, rec.handlers)
  await rec.until('open')
  await fake.until(() => fake.peer !== undefined)
  return { rec, live }
}

describe('Deepgram live', () => {
  it('signs the upgrade with the key in its Authorization header, never the URL', async () => {
    const { live } = await opened()
    expect(fake.request!.headers.authorization).toBe(`Token ${KEY}`)
    expect(fake.request!.url).not.toContain(KEY)
    live.close()
  })

  it('forwards each PCM chunk unchanged and maps Results to text, final, start and end, skipping empty ones', async () => {
    const { rec, live } = await opened()
    const a = Buffer.from([1, 2, 3, 4]), b = Buffer.alloc(1024, 7)
    live.send(a); live.send(b)
    await fake.until(() => fake.frames.length === 2)
    expect(fake.frames).toEqual([{ binary: true, data: a }, { binary: true, data: b }])
    fake.results({ text: 'open a', start: 0.5, duration: 0.75 })
    fake.results({ text: 'open a pull request', isFinal: true, start: 0.5, duration: 1.5 })
    fake.results({ text: '' })
    fake.peer!.send(JSON.stringify({ type: 'Metadata', request_id: 'x' }))
    fake.peer!.send('not json')
    fake.results({ text: 'now' })
    await rec.until('result', 3)
    expect(rec.of('result').map((c) => c.result)).toEqual([
      { text: 'open a', final: false, start: 0.5, end: 1.25 },
      { text: 'open a pull request', final: true, start: 0.5, end: 2 },
      { text: 'now', final: false, start: 0, end: 1 },
    ])
    live.close()
  })

  describe('the words it is told to expect', () => {
    const configured = () => fake.texts().filter((frame) => (frame as { type: string }).type === 'Configure').map((frame) => (frame as { keyterms: string[] }).keyterms)
    const says = (frame: object) => fake.peer!.send(JSON.stringify(frame))

    it('reach it once it is open, and are counted once it holds them', async () => {
      const { rec, live } = await opened('en', 16000, true)
      live.expect(['Phone prices', 'desk plants'])
      await fake.until(() => configured().length === 1)
      expect(fake.texts()).toEqual([{ type: 'Configure', keyterms: ['Phone prices', 'desk plants'] }])
      expect(live.expected).toBe(0)
      says({ type: 'ConfigureSuccess', request_id: 'r', keyterms: ['Phone prices', 'desk plants'] })
      fake.results({ text: 'now' })
      await rec.until('result')
      expect(live.expected).toBe(2)
      live.close()
      live.expect(['late'])
      expect(configured()).toHaveLength(1)
    })

    it('are half as many where they were more than it takes, until it takes them', async () => {
      const { rec, live } = await opened('en', 16000, true)
      live.expect(['a1', 'b2', 'c3', 'd4', 'e5'])
      for (const n of [2, 3]) {
        await fake.until(() => configured().length === n - 1)
        says({ type: 'ConfigureFailure', request_id: 'r', code: 'CONFIGURE_KEYTERM_LIMIT_EXCEEDED', description: 'x' })
        await fake.until(() => configured().length === n)
      }
      expect(configured().slice(1)).toEqual([['a1', 'b2'], ['a1']])
      // One alone is too much for it, or it takes none at all: the words are heard as they always were.
      says({ type: 'ConfigureFailure', request_id: 'r', code: 'CONFIGURE_KEYTERM_LIMIT_EXCEEDED', description: 'x' })
      fake.results({ text: 'now' })
      await rec.until('result')
      expect([configured().length, live.expected]).toEqual([3, 0])
      expect(rec.of('failed')).toEqual([])
      live.close()
    })

    it('refused for any other reason are asked for no more', async () => {
      const { rec, live } = await opened('en', 16000, true)
      live.expect(['a1', 'b2'])
      await fake.until(() => configured().length === 1)
      says({ type: 'ConfigureFailure', request_id: 'r', code: 'CONFIGURE_INTERNAL_ERROR', description: 'x' })
      fake.results({ text: 'now' })
      await rec.until('result')
      expect([configured().length, live.expected, rec.of('failed')]).toEqual([1, 0, []])
      live.close()
    })
  })

  it('is told no words, and doubts none, where none were to be named', async () => {
    const { rec, live } = await opened()
    live.expect(['a1', 'b2'])
    live.send(Buffer.alloc(32_000))
    fake.results({ text: 'Trouble', isFinal: true, words: [{ word: 'trouble', confidence: 0.2, start: 0, end: 0.5 }] })
    expect((await rec.until('result')).result).toEqual({ text: 'Trouble', final: true, start: 0, end: 1 })
    live.finalize()
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: '', isFinal: true, fromFinalize: true })
    expect(Object.keys((await rec.until('done')).done).sort()).toEqual(['ms', 'partial', 'text'])
    expect(fake.texts()[0]).toEqual({ type: 'Finalize' })
  })

  it('says which words Deepgram doubts, as they stand in the text, with each answer and at the end', async () => {
    const { rec, live } = await opened('en', 16000, true)
    live.send(Buffer.alloc(64_000))
    const word = (punctuated: string, confidence: unknown) => ({ word: punctuated.toLowerCase(), punctuated_word: punctuated, confidence, start: 0, end: 0.5 })
    fake.results({ text: 'Trouble label on clock.', isFinal: true, duration: 1, words: [word('Trouble', 0.41), word('label', 0.98), word('on', 0.65), word('clock.', 0.3)] })
    fake.results({ text: 'Yes, keep it.', isFinal: true, start: 1, duration: 0.5, words: [word('Yes,', 0.99), word('keep', 0.97), word('it.', undefined)] })
    await rec.until('result', 2)
    expect(rec.of('result').map(({ result }) => result.unsure)).toEqual([['Trouble', 'clock'], undefined])
    live.finalize()
    fake.results({ text: 'Plants', isFinal: true, fromFinalize: true, start: 1.5, duration: 0.5, words: [{ word: 'plants', confidence: 0.2 }] })
    expect((await rec.until('done')).done).toMatchObject({ text: 'Trouble label on clock. Yes, keep it. Plants', unsure: ['Trouble', 'clock', 'plants'] })
  })

  it('sends KeepAlive every 5 s until the first audio, and none after', async () => {
    const { live } = await opened()
    vi.advanceTimersByTime(KEEPALIVE_MS)
    await fake.until(() => fake.frames.length === 1)
    vi.advanceTimersByTime(KEEPALIVE_MS)
    await fake.until(() => fake.frames.length === 2)
    expect(fake.texts()).toEqual([{ type: 'KeepAlive' }, { type: 'KeepAlive' }])
    live.send(Buffer.alloc(32))
    await fake.until(() => fake.frames.length === 3)
    vi.advanceTimersByTime(KEEPALIVE_MS * 4)
    live.send(Buffer.alloc(32))
    await fake.until(() => fake.frames.length === 4)
    expect(fake.texts()).toHaveLength(2)
    live.close()
  })

  it('finalizes: Finalize, then done with every final joined once from_finalize answers, then CloseStream', async () => {
    const { rec, live } = await opened()
    live.send(Buffer.alloc(32))
    fake.results({ text: 'open a', isFinal: true })
    fake.results({ text: 'pull', isFinal: false })
    await rec.until('result', 2)
    live.finalize()
    await fake.until(() => fake.texts().length === 1)
    expect(fake.texts()).toEqual([{ type: 'Finalize' }])
    expect(rec.of('done')).toEqual([])
    fake.results({ text: 'pull request', isFinal: true, fromFinalize: true })
    const { done } = await rec.until('done')
    expect(done).toEqual({ text: 'open a pull request', ms: expect.any(Number), partial: false })
    await fake.until(() => fake.texts().length === 2)
    expect(fake.texts()[1]).toEqual({ type: 'CloseStream' })
    await fake.until(() => fake.closed)
    expect(rec.of('failed')).toEqual([])
  })

  it('joins Japanese finals with no space', async () => {
    const { rec, live } = await opened('ja')
    fake.results({ text: 'こんにちは', isFinal: true })
    await rec.until('result')
    live.finalize()
    await fake.until(() => fake.texts().length === 1)
    fake.results({ text: '世界', isFinal: true, fromFinalize: true })
    expect((await rec.until('done')).done.text).toBe('こんにちは世界')
  })

  it('answers done with what it has, marked partial, when from_finalize does not come in 2 s', async () => {
    const { rec, live } = await opened()
    fake.results({ text: 'open a', isFinal: true })
    await rec.until('result')
    live.finalize()
    await fake.until(() => fake.texts().length === 1)
    vi.advanceTimersByTime(FINALIZE_TIMEOUT_MS - 1)
    expect(rec.of('done')).toEqual([])
    vi.advanceTimersByTime(1)
    expect((await rec.until('done')).done).toEqual({ text: 'open a', ms: expect.any(Number), partial: true })
    await fake.until(() => fake.closed)
    expect(rec.of('failed')).toEqual([])
  })

  it('fails UPSTREAM_FAILED when Deepgram does not open in 3 s', async () => {
    // Reads the upgrade and never answers it. Reading is what lets it see the backend hang up.
    const silent = net.createServer((socket) => socket.resume())
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    const rec = recorder()
    openDeepgramLive({ apiKey: KEY, lang: 'en', sr: 16000, url: `ws://127.0.0.1:${(silent.address() as net.AddressInfo).port}/` },
      rec.handlers)
    vi.advanceTimersByTime(LIVE_OPEN_TIMEOUT_MS)
    expect(await rec.until('failed')).toEqual({ kind: 'failed', code: 'UPSTREAM_FAILED', detail: 'open timeout' })
    expect(rec.calls).toHaveLength(1)
    await new Promise<void>((resolve) => silent.close(() => resolve()))
  })

  it('fails UPSTREAM_FAILED on a refused upgrade, naming the status and never the key', async () => {
    const refusing = net.createServer((socket) => {
      socket.once('data', () => socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n'))
    })
    await new Promise<void>((resolve) => refusing.listen(0, '127.0.0.1', resolve))
    const rec = recorder()
    openDeepgramLive({ apiKey: KEY, lang: 'en', sr: 16000, url: `ws://127.0.0.1:${(refusing.address() as net.AddressInfo).port}/` },
      rec.handlers)
    const failed = await rec.until('failed')
    expect(failed.code).toBe('UPSTREAM_FAILED')
    expect(failed.detail).toContain('401')
    expect(failed.detail).not.toContain(KEY)
    expect(rec.calls).toHaveLength(1)
    await new Promise<void>((resolve) => refusing.close(() => resolve()))
  })

  it('fails UPSTREAM_FAILED once when Deepgram drops the stream', async () => {
    const { rec } = await opened()
    fake.peer!.terminate()
    expect((await rec.until('failed')).code).toBe('UPSTREAM_FAILED')
    expect(rec.of('failed')).toHaveLength(1)
    expect(rec.of('done')).toEqual([])
  })

  it('fails UPSTREAM_SLOW once more than 256 KB waits to reach Deepgram', async () => {
    await fake.close()
    fake = await FakeDeepgram.start({ pauseReading: true })
    const { rec, live } = await opened()
    const chunk = Buffer.alloc(16 * 1024)
    // The stand-in reads nothing, so once the kernel's buffers are full the rest waits in this process.
    for (let i = 0; i < 1024 && rec.of('failed').length === 0; i++) live.send(chunk)
    expect(rec.of('failed')).toEqual([{ kind: 'failed', code: 'UPSTREAM_SLOW', detail: expect.stringContaining(String(LIVE_SLOW_BYTES)) }])
  })

  describe('a stream Deepgram stops answering (#6077)', () => {
    // The clock too: the rule reads how long ago the last answer and the last audio were.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    })

    const silent = [{ kind: 'failed', code: 'UPSTREAM_SLOW', detail: 'silent' }]
    const audio = (ms: number, sr = 16_000) => Buffer.alloc((ms * sr * 2) / 1000)
    /** Speech at its own pace: 100 ms of audio, then 100 ms of time. */
    const speak = (live: DeepgramLive, ms: number) => {
      for (let t = 0; t < ms; t += 100) { live.send(audio(100)); vi.advanceTimersByTime(100) }
    }
    /** Every frame the stand-in has sent is handled: the backend's pong comes after them. */
    const handled = async () => {
      const pong = once(fake.peer!, 'pong')
      fake.peer!.ping()
      await pong
    }

    it('ends 4 s after the first audio when nothing is ever answered, not before', async () => {
      const { rec, live } = await opened()
      speak(live, 3_900)
      live.send(audio(100))
      vi.advanceTimersByTime(99)
      expect(rec.of('failed')).toEqual([])
      vi.advanceTimersByTime(1)
      expect(rec.of('failed')).toEqual(silent)
      await fake.until(() => fake.closed)
    })

    it('ends 4 s after the last answer', async () => {
      const { rec, live } = await opened()
      speak(live, 3_000)
      fake.results({ text: 'open a' })
      await handled()
      speak(live, 3_900)
      live.send(audio(100))
      vi.advanceTimersByTime(99)
      expect(rec.of('failed')).toEqual([])
      vi.advanceTimersByTime(1)
      expect(rec.of('failed')).toEqual(silent)
    })

    it('goes on when audio held back by a stall comes in one burst and is answered', async () => {
      const { rec, live } = await opened()
      speak(live, 1_000)
      vi.advanceTimersByTime(8_000)
      live.send(audio(8_000))
      vi.advanceTimersByTime(300)
      expect(rec.of('failed')).toEqual([])
      fake.results({ text: 'open a' })
      await handled()
      vi.advanceTimersByTime(60_000)
      expect(rec.of('failed')).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
      live.close()
    })

    it('ends 4 s after such a burst when it is not answered', async () => {
      const { rec, live } = await opened()
      speak(live, 1_000)
      vi.advanceTimersByTime(8_000)
      live.send(audio(8_000))
      vi.advanceTimersByTime(3_999)
      expect(rec.of('failed')).toEqual([])
      vi.advanceTimersByTime(1)
      expect(rec.of('failed')).toEqual(silent)
    })

    it('a stall that begins with 4 s already unanswered starts the wait again too, and one of 1 s does not', async () => {
      const stalled = await opened()
      stalled.live.send(audio(4_000))
      vi.advanceTimersByTime(1_001)
      stalled.live.send(audio(100))
      vi.advanceTimersByTime(3_999)
      expect(stalled.rec.of('failed')).toEqual([])
      vi.advanceTimersByTime(1)
      expect(stalled.rec.of('failed')).toEqual(silent)

      const steady = await opened()
      steady.live.send(audio(4_000))
      vi.advanceTimersByTime(1_000)
      steady.live.send(audio(100))
      vi.advanceTimersByTime(3_000)
      expect(steady.rec.of('failed')).toEqual(silent)
    })

    it('an answer with no text counts, and a frame that is no answer does not', async () => {
      const { rec, live } = await opened()
      for (let i = 0; i < 4; i++) {
        speak(live, 3_000)
        fake.results({ text: '' })
        await handled()
      }
      expect(rec.of('failed')).toEqual([])
      speak(live, 3_000)
      fake.peer!.send(JSON.stringify({ type: 'Metadata', request_id: 'x' }))
      await handled()
      speak(live, 1_000)
      expect(rec.of('failed')).toEqual(silent)
    })

    it('never ends for less than 4 s unanswered: the person has only stopped sending', async () => {
      const { rec, live } = await opened()
      live.send(audio(3_999))
      vi.advanceTimersByTime(60_000)
      expect(rec.of('failed')).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
      live.close()
    })

    it('is off after finalize and after close, with no timer left', async () => {
      const finalized = await opened()
      finalized.live.send(audio(4_000))
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(3_000)
      finalized.live.finalize()
      // The finalize's own.
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(FINALIZE_TIMEOUT_MS)
      expect(finalized.rec.calls.map((c) => c.kind)).toEqual(['open', 'done'])
      await fake.until(() => fake.closed)
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0))

      const closed = await opened()
      closed.live.send(audio(4_000))
      closed.live.close()
      // `ws`'s own, for the other side's close.
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(60_000)
      expect(closed.rec.calls).toEqual([{ kind: 'open' }])
    })

    it('counts the audio at its own sample rate', async () => {
      const { rec, live } = await opened('en', 8_000)
      live.send(audio(3_999, 8_000))
      vi.advanceTimersByTime(900)
      expect(vi.getTimerCount()).toBe(0)
      live.send(audio(1, 8_000))
      vi.advanceTimersByTime(3_100)
      expect(rec.of('failed')).toEqual(silent)
    })
  })

  describe('a finalize answered before the end of the audio (#6305)', () => {
    /** [ms] of audio sent and heard as far as [heardMs], then finalized with a short answer. */
    async function behind({ sr = 16_000, ms = 10_000, heardMs = 8_800, extra = 0 } = {}) {
      const { rec, live } = await opened('en', sr)
      live.send(Buffer.alloc((ms * sr * 2) / 1000))
      if (extra) live.send(Buffer.alloc(extra))
      await fake.until(() => fake.frames.length === (extra ? 2 : 1))
      fake.results({ text: 'open a', isFinal: true, start: 0, duration: 5 })
      await rec.until('result')
      live.finalize()
      await fake.until(() => fake.texts().length === 1)
      fake.results({ text: 'pull request', isFinal: true, fromFinalize: true, start: 5, duration: heardMs / 1000 - 5 })
      await rec.until('result', 2)
      return { rec, live }
    }

    it('is not the end: Deepgram is told to close, and the words it sends then are in the done', async () => {
      const { rec } = await behind()
      await fake.until(() => fake.texts().length === 2)
      expect(fake.texts()).toEqual([{ type: 'Finalize' }, { type: 'CloseStream' }])
      expect(rec.of('done')).toEqual([])
      fake.results({ text: 'for the', start: 8.8, duration: 0.8 })
      await rec.until('result', 3)
      expect(rec.of('done')).toEqual([])
      fake.results({ text: 'for the login page', isFinal: true, start: 8.8, duration: 1.2 })
      expect((await rec.until('done')).done).toEqual({ text: 'open a pull request for the login page', ms: expect.any(Number), partial: false, flushed: true })
      await fake.until(() => fake.closed)
      expect(fake.texts()).toHaveLength(2)
      expect(rec.of('failed')).toEqual([])
      expect(rec.of('done')).toHaveLength(1)
    })

    it('ends partial 2 s after the finalize, not later, when the rest never comes', async () => {
      const { rec, live } = await opened()
      live.send(Buffer.alloc(320_000))
      live.finalize()
      await fake.until(() => fake.texts().length === 1)
      vi.advanceTimersByTime(1_500)
      fake.results({ text: 'open a', isFinal: true, fromFinalize: true, start: 0, duration: 8 })
      await fake.until(() => fake.texts().length === 2)
      vi.advanceTimersByTime(FINALIZE_TIMEOUT_MS - 1_500 - 1)
      expect(rec.of('done')).toEqual([])
      vi.advanceTimersByTime(1)
      expect((await rec.until('done')).done).toEqual({ text: 'open a', ms: expect.any(Number), partial: true, flushed: true })
      expect(rec.of('failed')).toEqual([])
    })

    it('ends partial, never failed and never whole, when Deepgram closes or drops before the rest', async () => {
      for (const end of ['close', 'terminate'] as const) {
        const { rec } = await behind()
        await fake.until(() => fake.texts().length === 2)
        fake.peer![end]()
        expect((await rec.until('done')).done).toEqual({ text: 'open a pull request', ms: expect.any(Number), partial: true, flushed: true })
        expect(rec.of('failed')).toEqual([])
        await fake.close()
        fake = await FakeDeepgram.start()
      }
    })

    it('a quiet end needs no words: an empty answer that reaches the end is enough', async () => {
      const { rec } = await behind()
      await fake.until(() => fake.texts().length === 2)
      fake.results({ text: '', isFinal: true, start: 8.8, duration: 1.2 })
      expect((await rec.until('done')).done).toEqual({ text: 'open a pull request', ms: expect.any(Number), partial: false, flushed: true })
      expect(rec.of('result')).toHaveLength(2)
    })

    it('a late answer that repeats a confirmed segment adds no word', async () => {
      const { rec } = await behind()
      await fake.until(() => fake.texts().length === 2)
      fake.results({ text: 'pull request', isFinal: true, start: 5, duration: 3.8 })
      fake.results({ text: 'now', isFinal: true, start: 8.8, duration: 1.2 })
      expect((await rec.until('done')).done).toEqual({ text: 'open a pull request now', ms: expect.any(Number), partial: false, flushed: true })
      expect(rec.of('result').map((r) => r.result.text)).toEqual(['open a', 'pull request', 'now'])
    })

    it('a late answer that begins inside a confirmed segment ends partial, without its words', async () => {
      const { rec } = await behind()
      await fake.until(() => fake.texts().length === 2)
      fake.results({ text: 'request now', isFinal: true, start: 7, duration: 3 })
      expect((await rec.until('done')).done).toEqual({ text: 'open a pull request', ms: expect.any(Number), partial: true, flushed: true })
      expect(rec.of('result')).toHaveLength(2)
    })

    it('a repeat of a very short confirmed segment adds no word either', async () => {
      const { rec, live } = await opened()
      live.send(Buffer.alloc(320_000))
      live.finalize()
      await fake.until(() => fake.texts().length === 1)
      fake.results({ text: 'open', isFinal: true, start: 0, duration: 8.72 })
      fake.results({ text: 'go', isFinal: true, fromFinalize: true, start: 8.72, duration: 0.08 })
      await fake.until(() => fake.texts().length === 2)
      fake.results({ text: 'go', isFinal: true, start: 8.72, duration: 0.08 })
      fake.results({ text: 'now', isFinal: true, start: 8.8, duration: 1.2 })
      expect((await rec.until('done')).done.text).toBe('open go now')
    })

    it('words in a stretch first answered with none are new, not a repeat', async () => {
      const { rec, live } = await opened()
      live.send(Buffer.alloc(320_000))
      live.finalize()
      await fake.until(() => fake.texts().length === 1)
      fake.results({ text: 'open a', isFinal: true, start: 0, duration: 5 })
      fake.results({ text: '', isFinal: true, fromFinalize: true, start: 5, duration: 4 })
      await fake.until(() => fake.texts().length === 2)
      fake.results({ text: 'pull request', isFinal: true, start: 8, duration: 2 })
      expect((await rec.until('done')).done).toMatchObject({ text: 'open a pull request', partial: false })
    })

    it('a stretch no answer covers ends partial, and nothing after it is taken', async () => {
      const { rec } = await behind()
      await fake.until(() => fake.texts().length === 2)
      fake.results({ text: 'page', isFinal: true, start: 9.4, duration: 0.6 })
      expect((await rec.until('done')).done).toMatchObject({ text: 'open a pull request', partial: true })
      expect(rec.of('result')).toHaveLength(2)
    })

    // The finalize cuts the audio where it stands, inside a word too, which Deepgram then hears on both sides of the cut.
    describe('a word on the cut', () => {
      async function cut(last: { word: string; end: number }, next: { text: string; word: string; start: number }, lang = 'vi') {
        const { rec, live } = await opened(lang)
        live.send(Buffer.alloc(320_000))
        live.finalize()
        await fake.until(() => fake.texts().length === 1)
        fake.results({ text: `tập ${last.word}`, isFinal: true, fromFinalize: true, start: 0, duration: 8.8,
          words: [{ word: 'tập', start: 8, end: 8.3 }, { word: last.word, start: last.end - 0.16, end: last.end }] })
        await fake.until(() => fake.texts().length === 2)
        fake.results({ text: next.text, isFinal: true, start: 8.8, duration: 1.2,
          words: [{ word: next.word, start: next.start, end: next.start + 0.08 }] })
        const { done } = await rec.until('done')
        expect(done.partial).toBe(false)
        // The daemon joins the frames, so they say what the done says.
        expect(rec.of('result').map((r) => r.result.text).join(lang === 'ja' ? '' : ' ')).toBe(done.text)
        return done.text
      }

      it('heard on both sides is one word, whatever its case and marks', async () => {
        expect(await cut({ word: 'Tin,', end: 8.73 }, { text: 'tin nào', word: 'tin', start: 8.8 })).toBe('tập Tin, nào')
      })
      it('that is all the late answer holds adds nothing', async () => {
        expect(await cut({ word: 'tin', end: 8.73 }, { text: 'tin.', word: 'tin', start: 8.8 })).toBe('tập tin')
      })
      it('two different words both stay', async () => {
        expect(await cut({ word: 'tin', end: 8.73 }, { text: 'nào vừa', word: 'nào', start: 8.8 })).toBe('tập tin nào vừa')
      })
      it('a word said again after a pause stays', async () => {
        expect(await cut({ word: 'tin', end: 8.5 }, { text: 'tin nào', word: 'tin', start: 8.8 })).toBe('tập tin tin nào')
        await fake.close()
        fake = await FakeDeepgram.start()
        expect(await cut({ word: 'tin', end: 8.73 }, { text: 'tin nào', word: 'tin', start: 8.85 })).toBe('tập tin tin nào')
      })
      it('that differs by a mark inside it is another word', async () => {
        expect(await cut({ word: '5.5', end: 8.73 }, { text: '55 now', word: '55', start: 8.8 })).toBe('tập 5.5 55 now')
      })
      it('is left alone in Japanese, whose words have no spaces to cut at', async () => {
        expect(await cut({ word: 'はい', end: 8.73 }, { text: 'はい', word: 'はい', start: 8.8 }, 'ja')).toBe('tập はいはい')
      })
      it('counts in the first answer after the cut only', async () => {
        const { rec, live } = await opened()
        live.send(Buffer.alloc(320_000))
        live.finalize()
        await fake.until(() => fake.texts().length === 1)
        const no = (start: number) => [{ word: 'no', start, end: start + 0.08 }]
        fake.results({ text: 'no', isFinal: true, fromFinalize: true, start: 0, duration: 8.8, words: no(8.68) })
        await fake.until(() => fake.texts().length === 2)
        fake.results({ text: 'no', isFinal: true, start: 8.8, duration: 0.08, words: no(8.8) })
        fake.results({ text: 'no', isFinal: true, start: 8.88, duration: 1.12, words: no(8.88) })
        expect((await rec.until('done')).done.text).toBe('no no')
      })
      it('whose times are missing or no list is kept, and nothing throws', async () => {
        for (const words of [undefined, null, {}, 7, 'x', [null], [{}]]) {
          const { rec, live } = await opened()
          live.send(Buffer.alloc(320_000))
          live.finalize()
          await fake.until(() => fake.texts().length === 1)
          fake.results({ text: 'open tin', isFinal: true, fromFinalize: true, start: 0, duration: 8.8, words })
          await fake.until(() => fake.texts().length === 2)
          fake.results({ text: 'tin now', isFinal: true, start: 8.8, duration: 1.2, words })
          expect((await rec.until('done')).done).toMatchObject({ text: 'open tin tin now', partial: false })
          await fake.close()
          fake = await FakeDeepgram.start()
        }
      })
    })

    // The end of the audio is what was sent, at its own rate, a last odd or tiny chunk included.
    for (const sr of [8_000, 16_000]) {
      for (const extra of [0, 1, 7]) {
        it(`at ${sr} Hz with a last chunk of ${extra} bytes, an answer within 100 ms of the end is the last and one before that is not`, async () => {
          const whole = await behind({ sr, extra, heardMs: 9_901 })
          expect((await whole.rec.until('done')).done).toEqual({ text: 'open a pull request', ms: expect.any(Number), partial: false })
          await fake.close()
          fake = await FakeDeepgram.start()
          // With a last chunk, only that chunk puts the end out of reach.
          const short = await behind({ sr, extra, heardMs: extra ? 9_900 + (extra * 1000) / (sr * 2) / 2 : 9_850 })
          await fake.until(() => fake.texts().length === 2)
          expect(short.rec.of('done')).toEqual([])
          short.live.close()
        })
      }
    }

    it('close() while the rest is awaited calls nothing after, with no timer left', async () => {
      const { rec, live } = await behind()
      await fake.until(() => fake.texts().length === 2)
      live.close()
      await fake.until(() => fake.closed)
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0))
      expect(rec.calls.map((c) => c.kind)).toEqual(['open', 'result', 'result'])
    })
  })

  it('cuts a result past 4 KB on a character boundary', async () => {
    const { rec, live } = await opened('vi')
    // 3-byte characters: 4096 is not a multiple of 3, so a byte cut would split one.
    fake.results({ text: 'ệ'.repeat(2000), isFinal: true })
    const { result } = await rec.until('result')
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(RESULT_TEXT_MAX_BYTES)
    expect(result.text).toBe('ệ'.repeat(Math.floor(RESULT_TEXT_MAX_BYTES / Buffer.byteLength('ệ'))))
    live.close()
  })

  it('close() ends the stream with CloseStream and calls nothing after', async () => {
    const { rec, live } = await opened()
    live.close()
    await fake.until(() => fake.closed)
    expect(fake.texts()).toEqual([{ type: 'CloseStream' }])
    vi.advanceTimersByTime(KEEPALIVE_MS * 3)
    expect(rec.calls).toEqual([{ kind: 'open' }])
  })
})
