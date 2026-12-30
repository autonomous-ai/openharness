import { afterEach, describe, expect, it, vi } from 'vitest'

import { spoken, unspoken } from './__fixtures__/voiceClips.js'
import { DeviceLine } from './deviceLine.js'
import { VoiceLevel } from './voiceLevel.js'
import { realTimer, type SegmentTimer, type SegmentTranscriber, type Transcription, VoiceSegments } from './voiceSegments.js'

/** Bytes in one second of 16 kHz mono 16-bit audio. */
const SECOND = 32_000
/** Samples in one 20 ms frame at 16 kHz. */
const FRAME = 320
const UNAVAILABLE = 'Voice service unavailable'
const flush = () => new Promise(resolve => setImmediate(resolve))

/** `seconds` of audio at `rate` whose every sample is `amplitude`. */
function tone(seconds: number, rate: number, amplitude: number): Buffer {
  const sample = Buffer.alloc(2)
  sample.writeInt16LE(amplitude)
  return Buffer.alloc(Math.round(seconds * rate) * 2, sample)
}

/** `seconds` of speech at 16 kHz as the gain reads it: each second a half-second pause, then a half second of a 200 Hz
 *  hum of `amplitude`, whose samples peak at `amplitude` exactly (sample 8_020 is one). */
function hum(seconds: number, amplitude: number): Buffer {
  const pcm = Buffer.alloc(seconds * 16_000 * 2)
  for (let i = 0; i < seconds * 16_000; i++) {
    if (i % 16_000 >= 8_000) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 200 * i) / 16_000) * amplitude), i * 2)
  }
  return pcm
}

/** Overwrites the frame of `frameSamples` samples that starts at sample `sample` with `amplitude`. */
function frameAt(pcm: Buffer, sample: number, frameSamples: number, amplitude: number): Buffer {
  for (let i = sample; i < sample + frameSamples; i++) pcm.writeInt16LE(amplitude, i * 2)
  return pcm
}

/** Audio that changes all the time, so its quietest frame is wherever the numbers put it; an odd length ends in half a sample. */
function varied(bytes: number): Buffer {
  const pcm = Buffer.alloc(bytes)
  for (let i = 0; i + 1 < bytes; i += 2) pcm.writeInt16LE(Math.round(Math.sin(i / 997) * Math.sin(i / 61_003) * 30_000), i)
  if (bytes % 2) pcm[bytes - 1] = 0x7f
  return pcm
}

/** Pushes `pcm` in chunks of `sizes`, taken in turn. */
function pushIn(segments: VoiceSegments, pcm: Buffer, ...sizes: number[]): void {
  let at = 0
  for (let i = 0; at < pcm.length; i++) {
    const size = sizes[i % sizes.length]!
    segments.push(pcm.subarray(at, at + size))
    at += size
  }
}

/** Pushes `pcm` in chunks of `size` and lets every settled upload run on before the next, as a dial streams it. */
async function streamIn(segments: VoiceSegments, pcm: Buffer, size: number): Promise<void> {
  for (let at = 0; at < pcm.length; at += size) {
    segments.push(pcm.subarray(at, at + size))
    await flush()
  }
}

interface Call { pcm: Buffer; signal: AbortSignal; resolve(text: string, fallback?: boolean): void; reject(error: unknown): void }
interface Timeout { fire(): void; ms: number }

/** A recording at 16 kHz in English unless told otherwise; its transcriber answers when the test settles `calls[i]`. */
function setup(options: { rate?: number; lang?: string; transcribe?: SegmentTranscriber; afterWords?: boolean } = {}) {
  const calls: Call[] = []
  const transcribe = vi.fn<SegmentTranscriber>(options.transcribe ?? ((pcm, signal) =>
    new Promise<Transcription>((resolve, reject) => {
      calls.push({ pcm, signal, resolve: (text, fallback = false) => resolve({ transcript: text, fallback }), reject })
    })))
  const timeouts = new Set<Timeout>()
  const timer: SegmentTimer = {
    set: (fire, ms) => {
      const timeout = { fire, ms }
      timeouts.add(timeout)
      return timeout
    },
    clear: handle => { timeouts.delete(handle as Timeout) },
  }
  const fire = () => {
    for (const timeout of [...timeouts]) {
      timeouts.delete(timeout)
      timeout.fire()
    }
  }
  const segments = new VoiceSegments({ rate: options.rate ?? 16_000, lang: options.lang ?? 'en', transcribe, timer, afterWords: options.afterWords })
  const sent = () => transcribe.mock.calls.map(([pcm]) => pcm.length)
  return { segments, transcribe, calls, sent, timeouts, fire }
}

const answering = (...texts: string[]): SegmentTranscriber => async () => ({ transcript: texts.shift() ?? '', fallback: false })

describe('VoiceSegments', () => {
  it('cuts at the quietest 20 ms frame in [55 s, 60 s)', async () => {
    const { segments, calls, sent } = setup()
    const pcm = tone(60, 16_000, 1000)
    frameAt(pcm, 2_800 * FRAME, FRAME, 10)
    // Silent, but it ends at 55 s: outside the window, however quiet.
    frameAt(pcm, 2_749 * FRAME, FRAME, 0)
    // Its samples add up to less than any other frame's: the cut weighs their squares.
    frameAt(pcm, 2_950 * FRAME, FRAME, -30_000)
    segments.push(pcm)
    expect(sent()).toEqual([1_792_000])
    const done = segments.finish()
    calls[0]!.resolve('one')
    await flush()
    expect(sent()).toEqual([1_792_000, 128_000])
    calls[1]!.resolve('two')
    await expect(done).resolves.toBe('one two')
  })

  it('takes the latest of equally quiet frames', () => {
    const tied = setup()
    const pcm = tone(60, 16_000, 1000)
    frameAt(pcm, 2_800 * FRAME, FRAME, 0)
    frameAt(pcm, 2_900 * FRAME, FRAME, 0)
    tied.segments.push(pcm)
    expect(tied.sent()).toEqual([1_856_000])

    const constant = setup()
    constant.segments.push(tone(60, 16_000, 1000))
    expect(constant.sent()).toEqual([1_919_360])
  })

  it('cuts the same whatever the chunk sizes, never inside a sample', async () => {
    const pcm = varied(130 * SECOND + 1)
    const whole = setup({ transcribe: answering() })
    whole.segments.push(pcm)
    await whole.segments.finish()
    const split = setup({ transcribe: answering() })
    pushIn(split.segments, pcm, 7_999, 1)
    await split.segments.finish()

    const handed = whole.transcribe.mock.calls.map(([segment]) => segment)
    const handedSplit = split.transcribe.mock.calls.map(([segment]) => segment)
    expect(handed).toHaveLength(3)
    expect(handedSplit).toHaveLength(3)
    handed.forEach((segment, i) => expect(segment.equals(handedSplit[i]!)).toBe(true))
    expect(handedSplit.slice(0, -1).map(segment => segment.length % 2)).toEqual([0, 0])
    expect(Buffer.concat(handedSplit).equals(pcm)).toBe(true)
  })

  it('holds the rate to 8,000…48,000 and floors it', () => {
    const slow = setup({ rate: 1 })
    slow.segments.push(tone(70, 8_000, 1000))
    expect(slow.sent()).toEqual([959_680])

    for (const rate of [96_000, 48_000.7]) {
      const fast = setup({ rate })
      fast.segments.push(tone(61, 48_000, 1000))
      expect(fast.sent()).toEqual([5_758_080])
    }

    // A minute at 16 kHz is a whole segment only once the stated 16,000.5 is floored.
    const fractional = setup({ rate: 16_000.5 })
    fractional.segments.push(tone(60, 16_000, 1000))
    expect(fractional.sent()).toEqual([1_919_360])
  })

  it('makes at most 12 segments under the byte cap', async () => {
    const { segments, sent } = setup({ transcribe: answering() })
    const pcm = tone(615, 16_000, 1000)
    for (let n = 1; n * 880_000 < 615 * 16_000; n++) frameAt(pcm, n * 880_000, FRAME, 0)
    pushIn(segments, pcm, 8_000)
    await segments.finish()
    expect(sent()).toHaveLength(12)
    expect(sent().slice(0, 11)).toEqual(Array(11).fill(1_760_000))
    expect(sent().reduce((sum, bytes) => sum + bytes, 0)).toBe(19_680_000)
  })

  it('keeps one upload in flight and the order', async () => {
    const { segments, calls, sent } = setup()
    segments.push(tone(130, 16_000, 1000))
    await flush()
    expect(sent()).toEqual([1_919_360])
    calls[0]!.resolve('one')
    await flush()
    expect(sent()).toEqual([1_919_360, 1_919_360])
    const done = segments.finish()
    await flush()
    expect(sent()).toHaveLength(2)
    calls[1]!.resolve('two')
    await flush()
    expect(sent()).toEqual([1_919_360, 1_919_360, 321_280])
    calls[2]!.resolve('three')
    await expect(done).resolves.toBe('one two three')
    expect(segments.counts()).toEqual({ segments: 3, early: 2, retries: 0 })
  })

  it('drops empty transcripts and joins with a space, or nothing for ja', async () => {
    const spaced = setup({ transcribe: answering(' one ', '', 'two') })
    spaced.segments.push(tone(130, 16_000, 1000))
    await expect(spaced.segments.finish()).resolves.toBe('one two')

    const ja = setup({ lang: 'ja', transcribe: answering('こんにちは', '世界') })
    ja.segments.push(tone(70, 16_000, 1000))
    await expect(ja.segments.finish()).resolves.toBe('こんにちは世界')

    const silent = setup({ transcribe: answering('', '', '') })
    silent.segments.push(tone(130, 16_000, 0))
    await expect(silent.segments.finish()).resolves.toBe('')
    expect(silent.sent()).toHaveLength(3)
  })

  it('a recording under 60 s is one request at finish()', async () => {
    const { segments, calls, sent } = setup()
    segments.push(tone(59, 16_000, 1000))
    expect(sent()).toEqual([])
    const done = segments.finish()
    expect(sent()).toEqual([1_888_000])
    calls[0]!.resolve('hello')
    await expect(done).resolves.toBe('hello')
    expect(segments.counts()).toEqual({ segments: 1, early: 0, retries: 0 })

    const empty = setup()
    await expect(empty.segments.finish()).resolves.toBe('')
    expect(empty.sent()).toEqual([])
  })

  it('a recording under a second with no speech in it is sent to no transcriber, and has no words', async () => {
    // Every 10 ms block's mean at the gate's 600, not over it.
    const quiet = setup({ transcribe: answering('thank you') })
    quiet.segments.push(tone(0.99, 16_000, 600))
    await expect(quiet.segments.finish()).resolves.toBe('')
    expect(quiet.sent()).toEqual([])
    expect(quiet.segments.counts()).toEqual({ segments: 0, early: 0, retries: 0 })
    expect(quiet.segments.level()).toMatchObject({ peak: 600, rms: 600, heard: false, gain: 0 })

    const heard = setup({ transcribe: answering('yes') })
    heard.segments.push(tone(0.4, 16_000, 601))
    await expect(heard.segments.finish()).resolves.toBe('yes')
    expect(heard.sent()).toEqual([12_800])

    const second = setup({ transcribe: answering('') })
    second.segments.push(tone(1, 16_000, 0))
    await expect(second.segments.finish()).resolves.toBe('')
    expect(second.sent()).toEqual([SECOND])
  })

  // #6372: the gate wants 320 ms unbroken, which a short word is not.
  it('a quiet word under a second, which the gate does not hear, is sent; a room and taps alone are not', async () => {
    const word = setup({ transcribe: answering('yes') })
    const pcm = spoken('one syllable', { rms: 1500, room: 110 })
    expect(pcm.length).toBeLessThan(SECOND)
    word.segments.push(pcm)
    await expect(word.segments.finish()).resolves.toBe('yes')
    expect(word.sent()).toEqual([pcm.length])
    expect(word.segments.level()).toMatchObject({ heard: false, speech: true })

    for (const nothing of [unspoken(800, 110, 'sharp'), unspoken(800, 110, 'ringing'), unspoken(800, 110), Buffer.alloc(25_600)]) {
      const press = setup({ transcribe: answering('thank you') })
      press.segments.push(nothing)
      await expect(press.segments.finish()).resolves.toBe('')
      expect(press.sent()).toEqual([])
      expect(press.segments.level()).toMatchObject({ heard: false, speech: false })
    }
  })

  // #5666: the rest of a stream that failed follows words already heard, and the last of them may be in it.
  it('the rest of a recording whose words were heard is sent, however short and quiet', async () => {
    const quiet = setup({ transcribe: answering('there'), afterWords: true })
    quiet.segments.push(tone(0.5, 16_000, 0))
    await expect(quiet.segments.finish()).resolves.toBe('there')
    expect(quiet.sent()).toEqual([16_000])
    expect(quiet.segments.counts()).toEqual({ segments: 1, early: 0, retries: 0 })

    // Under 250 ms it holds no word: not sent, as a press with nothing said is not.
    const brief = setup({ transcribe: answering('there'), afterWords: true })
    brief.segments.push(tone(0.249, 16_000, 0))
    await expect(brief.segments.finish()).resolves.toBe('')
    expect(brief.sent()).toEqual([])
    const quarter = setup({ transcribe: answering('there'), afterWords: true })
    quarter.segments.push(tone(0.25, 16_000, 0))
    await expect(quarter.segments.finish()).resolves.toBe('there')
    expect(quarter.sent()).toEqual([8_000])
  })

  it('the tail of a recording a segment was cut from is sent, however short and quiet', async () => {
    // 60.5 s of silence: the cut leaves 0.52 s the gate heard nothing in, which is the end of a recording, not all of it.
    const { segments, sent } = setup({ transcribe: answering('one', '') })
    segments.push(tone(60.5, 16_000, 0))
    await expect(segments.finish()).resolves.toBe('one')
    expect(sent()).toEqual([1_919_360, 16_640])
    expect(segments.counts()).toEqual({ segments: 2, early: 1, retries: 0 })
  })

  it('a failure before finish() is retried once, at once; a second stops the recording', async () => {
    const unavailable = new Error(UNAVAILABLE)
    const transcribe = vi.fn<SegmentTranscriber>()
      .mockRejectedValueOnce(unavailable).mockResolvedValueOnce({ transcript: 'one', fallback: false })
      .mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable)
    const { segments, sent } = setup({ transcribe })
    await streamIn(segments, tone(130, 16_000, 1000), 8_000)
    expect(sent()).toEqual([1_919_360, 1_919_360, 1_919_360, 1_919_360])
    await streamIn(segments, tone(70, 16_000, 1000), 8_000)
    expect(sent()).toHaveLength(4)
    await expect(segments.finish()).rejects.toThrow(UNAVAILABLE)
    expect(sent()).toHaveLength(4)
    expect(segments.counts()).toEqual({ segments: 2, early: 2, retries: 2 })
  })

  it('a retry queued before finish() still runs, and the tail waits behind it', async () => {
    const { segments, calls, sent } = setup()
    segments.push(tone(70, 16_000, 1000))
    calls[0]!.reject(new Error(UNAVAILABLE))
    await flush()
    expect(sent()).toEqual([1_919_360, 1_919_360])
    const done = segments.finish()
    await flush()
    expect(sent()).toHaveLength(2)
    calls[1]!.resolve('one')
    await flush()
    expect(sent()).toEqual([1_919_360, 1_919_360, 320_640])
    calls[2]!.resolve('two')
    await expect(done).resolves.toBe('one two')
    expect(segments.counts()).toEqual({ segments: 2, early: 1, retries: 1 })
  })

  it.each([59, 61])('a failure after finish() is not retried (%i s)', async seconds => {
    const { segments, calls, sent } = setup()
    segments.push(tone(seconds, 16_000, 1000))
    const done = segments.finish()
    calls[0]!.reject(new Error(UNAVAILABLE))
    await expect(done).rejects.toThrow(UNAVAILABLE)
    await flush()
    expect(sent()).toHaveLength(1)
  })

  it('a timed-out attempt fails with its message, and its late answer is ignored', async () => {
    const { segments, calls, sent, timeouts, fire } = setup()
    segments.push(tone(59, 16_000, 1000))
    const done = segments.finish()
    expect([...timeouts].map(timeout => timeout.ms)).toEqual([120_000])
    fire()
    expect(calls[0]!.signal.aborted).toBe(true)
    await expect(done).rejects.toThrow('Voice upload timed out. Try again')
    // The daemon's own line, so the voice catch-all shows it rather than its generic one (#5352).
    await expect(done).rejects.toBeInstanceOf(DeviceLine)
    await expect(done).rejects.toMatchObject({ kind: 'upload_timed_out' })
    calls[0]!.resolve('too late')
    await flush()
    expect(sent()).toHaveLength(1)
    expect(segments.counts()).toEqual({ segments: 1, early: 0, retries: 0 })
  })

  it('a first attempt that times out before finish() is retried, and a settled attempt leaves no timer', async () => {
    const { segments, calls, sent, timeouts, fire } = setup()
    segments.push(tone(61, 16_000, 1000))
    fire()
    await flush()
    expect(sent()).toEqual([1_919_360, 1_919_360])
    expect(timeouts.size).toBe(1)
    calls[1]!.resolve('one')
    await flush()
    expect(timeouts.size).toBe(0)
  })

  it('abort() aborts the attempt in flight and sends nothing more', async () => {
    const { segments, calls, sent, timeouts } = setup()
    segments.push(tone(61, 16_000, 1000))
    segments.abort()
    expect(calls[0]!.signal.aborted).toBe(true)
    segments.push(tone(70, 16_000, 1000))
    expect(sent()).toHaveLength(1)
    await expect(segments.finish()).rejects.toMatchObject({ name: 'AbortError' })
    calls[0]!.resolve('too late')
    await flush()
    expect(sent()).toHaveLength(1)
    expect(timeouts.size).toBe(0)
  })

  it('abort() rejects a finish() already waiting', async () => {
    const { segments, calls, sent } = setup()
    segments.push(tone(61, 16_000, 1000))
    const done = segments.finish()
    segments.abort()
    expect(calls[0]!.signal.aborted).toBe(true)
    await expect(done).rejects.toMatchObject({ name: 'AbortError' })
    calls[0]!.resolve('too late')
    await flush()
    expect(sent()).toHaveLength(1)
  })

  it('abort() after finish() resolved changes nothing', async () => {
    const { segments, calls } = setup()
    segments.push(tone(59, 16_000, 1000))
    const done = segments.finish()
    calls[0]!.resolve('hello')
    await expect(done).resolves.toBe('hello')
    expect(() => segments.abort()).not.toThrow()
    await expect(done).resolves.toBe('hello')
  })

  it('leaves no rejection unhandled', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const failed = setup({ transcribe: () => Promise.reject(new Error(UNAVAILABLE)) })
      failed.segments.push(tone(61, 16_000, 1000))
      await flush()
      expect(failed.sent()).toHaveLength(2)

      const aborted = setup()
      aborted.segments.push(tone(61, 16_000, 1000))
      aborted.segments.abort()
      aborted.calls[0]!.reject(new Error(UNAVAILABLE))
      await flush()
      await flush()
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('an answer that is not text fails the recording, and leaves no rejection unhandled', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const { segments, calls } = setup()
      segments.push(tone(59, 16_000, 1000))
      const done = segments.finish()
      let outcome: unknown = 'pending'
      done.then(text => { outcome = text }, (error: unknown) => { outcome = error })
      // The transcript comes from the backend's JSON, which this side does not check is a string.
      calls[0]!.resolve(5 as unknown as string)
      await flush()
      await flush()
      expect(outcome).toBeInstanceOf(TypeError)
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('the level matches the whole recording', async () => {
    const pcm = varied(130 * SECOND + 1)
    const { segments } = setup({ transcribe: answering() })
    pushIn(segments, pcm, 7_777, 4_001)
    const done = segments.finish()
    const whole = new VoiceLevel(16_000)
    whole.add(pcm)
    expect(segments.level()).toMatchObject({ ...whole.read(), gain: 0 })
    await done
  })

  it('a quiet voice goes up raised, a loud one as it came, byte for byte', async () => {
    const quiet = setup({ transcribe: answering('hello') })
    const low = hum(2, 200)
    quiet.segments.push(low)
    await expect(quiet.segments.finish()).resolves.toBe('hello')
    const [[sent]] = quiet.transcribe.mock.calls
    expect(sent).toHaveLength(low.length)
    // A peak of 200 is an RMS of 141, about -47 dBFS: raised by the most there is, 18 dB, eight times.
    expect(sent!.readInt16LE(8_020 * 2)).toBe(1600)
    expect(quiet.segments.level()).toEqual({ peak: 200, rms: 100, clip: 0, heard: false, speech: false, loud: 141, spoken: 0, voice: 150, floor: 0, gain: 18 })

    const loud = setup({ transcribe: answering('hello') })
    const high = hum(2, 6000)
    loud.segments.push(high)
    await loud.segments.finish()
    expect(loud.transcribe.mock.calls[0]![0]).toEqual(high)
    expect(loud.segments.level()).toMatchObject({ gain: 0 })
  })

  it('each segment goes up by its own voice, and a retry sends its raised bytes again', async () => {
    const { segments, calls } = setup()
    // A minute of a quiet voice, then a loud one: the first segment is raised, the tail is not.
    segments.push(Buffer.concat([hum(60, 200), hum(5, 6000)]))
    calls[0]!.reject(new Error(UNAVAILABLE))
    await flush()
    expect(calls[1]!.pcm).toBe(calls[0]!.pcm)
    expect(calls[0]!.pcm.readInt16LE(8_020 * 2)).toBe(1600)
    const done = segments.finish()
    calls[1]!.resolve('quiet')
    await flush()
    const tail = calls[2]!.pcm
    expect(Math.max(...Array.from({ length: 400 }, (_, i) => tail.readInt16LE((tail.length / 2 - 400 + i) * 2)))).toBe(6000)
    calls[2]!.resolve('loud')
    await expect(done).resolves.toBe('quiet loud')
    expect(segments.level().gain).toBe(18)
  })

  // #5173: the retry of an empty transcript. Each way it ends is said, so the log tells a miss from a cut.
  describe('again()', () => {
    /** A quiet voice of 2 s, which goes up raised, transcribed with no words; the answer offers a fallback or not. */
    async function missed(offered = false) {
      const set = setup()
      const pcm = hum(2, 200)
      set.segments.push(pcm)
      const done = set.segments.finish()
      set.calls[0]!.resolve('', offered)
      await expect(done).resolves.toBe('')
      return { ...set, pcm }
    }

    it('sends the recording once more as the dial sent it, not raised, and only once', async () => {
      const { segments, calls, transcribe, timeouts, pcm } = await missed()
      expect(calls[0]!.pcm.equals(pcm)).toBe(false)
      const again = segments.again(5_000)!
      expect(calls[1]!.pcm.equals(pcm)).toBe(true)
      expect(transcribe.mock.calls[1]![2]).toBeUndefined()
      calls[1]!.resolve(' xin chào ')
      await expect(again).resolves.toEqual({ text: 'xin chào', end: 'answered' })
      expect(timeouts.size).toBe(0)
      expect(segments.again(5_000)).toBeUndefined()
      expect(transcribe).toHaveBeenCalledTimes(2)
    })

    it('sends nothing for a recording a segment was cut from, one never sent, or with no time left', async () => {
      const cut = setup({ transcribe: answering('', '') })
      cut.segments.push(tone(61, 16_000, 1000))
      await cut.segments.finish()
      expect(cut.segments.again(5_000)).toBeUndefined()
      expect(cut.sent()).toHaveLength(2)

      const unsent = setup()
      unsent.segments.push(tone(0.5, 16_000, 0))
      await unsent.segments.finish()
      expect(unsent.segments.again(5_000)).toBeUndefined()
      expect(unsent.sent()).toEqual([])

      const late = await missed()
      expect(late.segments.again(0)).toBeUndefined()
      expect(late.sent()).toHaveLength(1)
    })

    // #5340: Diego's 5.8 s Reply, gain=0, came back empty, and the retry sent the same bytes with the same settings:
    // the same answer again, 1.1 s and its voice seconds later.
    it('sends nothing for a recording that went up as it came: it would be the same request', async () => {
      const loud = setup({ transcribe: answering('', 'xin chào') })
      loud.segments.push(hum(2, 6000))
      await expect(loud.segments.finish()).resolves.toBe('')
      expect(loud.segments.level().gain).toBe(0)
      expect(loud.segments.again(5_000)).toBeUndefined()
      expect(loud.transcribe).toHaveBeenCalledTimes(1)
    })

    // #5574: Deepgram's empty answer goes to the backend's fallback transcriber, a different model, so it is not the same
    // request again.
    it('with a fallback offered, sends a recording that went up as it came once more, asking for the fallback', async () => {
      const loud = setup()
      const pcm = hum(2, 6000)
      loud.segments.push(pcm)
      const done = loud.segments.finish()
      loud.calls[0]!.resolve('', true)
      await expect(done).resolves.toBe('')
      expect(loud.segments.level().gain).toBe(0)
      const again = loud.segments.again(5_000)!
      expect(loud.calls[1]!.pcm.equals(pcm)).toBe(true)
      expect(loud.transcribe.mock.calls[1]![2]).toEqual({ fallback: true })
      loud.calls[1]!.resolve(' xin chào ')
      await expect(again).resolves.toEqual({ text: 'xin chào', end: 'answered' })
      expect(loud.segments.again(5_000)).toBeUndefined()
      expect(loud.transcribe).toHaveBeenCalledTimes(2)
    })

    it('with a fallback offered, a raised recording goes once more as the dial sent it, asking for the fallback', async () => {
      const { segments, calls, transcribe, pcm } = await missed(true)
      expect(calls[0]!.pcm.equals(pcm)).toBe(false)
      const again = segments.again(5_000)!
      expect(calls[1]!.pcm.equals(pcm)).toBe(true)
      expect(transcribe.mock.calls[1]![2]).toEqual({ fallback: true })
      calls[1]!.resolve('xin chào')
      await expect(again).resolves.toEqual({ text: 'xin chào', end: 'answered' })
      expect(transcribe).toHaveBeenCalledTimes(2)
    })

    it('with a fallback offered, a recording a segment was cut from is not sent again', async () => {
      const cut = setup({ transcribe: async () => ({ transcript: '', fallback: true }) })
      cut.segments.push(tone(61, 16_000, 1000))
      await cut.segments.finish()
      expect(cut.segments.again(5_000)).toBeUndefined()
      expect(cut.sent()).toHaveLength(2)
    })

    it('past its time is aborted, has no words and says it timed out; a late answer is ignored', async () => {
      const { segments, calls, timeouts, fire } = await missed()
      const again = segments.again(5_000)!
      expect([...timeouts].map(timeout => timeout.ms)).toEqual([5_000])
      fire()
      expect(calls[1]!.signal.aborted).toBe(true)
      await expect(again).resolves.toEqual({ text: '', end: 'timed out' })
      calls[1]!.resolve('too late')
      await flush()
      expect(timeouts.size).toBe(0)
    })

    it('abort() aborts it: no words, and it says so', async () => {
      const { segments, calls, timeouts } = await missed()
      const again = segments.again(5_000)!
      segments.abort()
      expect(calls[1]!.signal.aborted).toBe(true)
      await expect(again).resolves.toEqual({ text: '', end: 'aborted' })
      expect(timeouts.size).toBe(0)
    })

    it('a failure has no words and says it failed, with no rejection left unhandled', async () => {
      const unhandled = vi.fn()
      process.on('unhandledRejection', unhandled)
      try {
        const { segments, calls, timeouts } = await missed()
        const again = segments.again(5_000)!
        calls[1]!.reject(new Error(UNAVAILABLE))
        await expect(again).resolves.toEqual({ text: '', end: 'failed' })
        await flush()
        expect(timeouts.size).toBe(0)
        expect(unhandled).not.toHaveBeenCalled()
      } finally {
        process.off('unhandledRejection', unhandled)
      }
    })
  })
})

describe('realTimer', () => {
  afterEach(() => { vi.useRealTimers() })

  it('fires after its time, never holds the process open, and can be cleared', () => {
    vi.useFakeTimers()
    const fire = vi.fn()
    const handle = realTimer.set(fire, 120_000) as NodeJS.Timeout
    expect(handle.hasRef()).toBe(false)
    vi.advanceTimersByTime(119_999)
    expect(fire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fire).toHaveBeenCalledOnce()
    realTimer.clear(realTimer.set(fire, 10))
    vi.advanceTimersByTime(10)
    expect(fire).toHaveBeenCalledOnce()
  })
})
