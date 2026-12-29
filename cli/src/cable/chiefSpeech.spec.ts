import { describe, expect, it, vi } from 'vitest'

import type { VoiceAccess } from '../chief/types.js'
import { CLIP_MAX_BYTES, loud, speech } from './chiefSpeech.js'

/** A voice that says [perSecond] letters a second, each letter its own sound, in pieces that split a sample. */
function voiceOf({ perSecond = 15, piece = 4_097 } = {}) {
  const asked: string[] = []
  let read = 0
  let ended = 0
  const voice: VoiceAccess = {
    async *speak(text) {
      asked.push(text)
      const pcm = Buffer.alloc(Math.ceil(text.length / perSecond * 16_000) * 2, text.charCodeAt(0))
      try {
        for (let at = 0; at < pcm.length; at += piece) {
          read += piece
          yield pcm.subarray(at, at + piece)
        }
      } finally { ended++ }
    },
  }
  return { voice, asked, read: () => read, ended: () => ended }
}
const never = new AbortController().signal
/** A sentence of [letters], its space and full stop among them. */
const sentence = (letters: number, letter = 'a') => `${letter.toUpperCase()}${letter.repeat(letters - 3)}. `

describe('speech', () => {
  it('says a text that fits, whole, in one ask', async () => {
    const { voice, asked } = voiceOf()
    const said = await speech(voice, '  The beta is ready. Open it to everyone tonight?\n', never)
    expect(asked).toEqual(['The beta is ready. Open it to everyone tonight?'])
    expect(said).toMatchObject({ whole: true })
    expect(said!.pcm.length).toBe(Math.ceil(47 / 15 * 16_000) * 2)
  })

  it('a clip may be 16 s to the byte', async () => {
    const { voice } = voiceOf()
    expect((await speech(voice, sentence(241).trim(), never))!.pcm.length).toBe(CLIP_MAX_BYTES)
  })

  it('a longer one is said up to its last whole sentence that fits, and never past it', async () => {
    const { voice, asked } = voiceOf()
    // 60 letters each: four fit in 240, the fifth does not.
    const five = Array.from({ length: 5 }, (_, i) => sentence(60, 'abcde'[i]!))
    const said = await speech(voice, five.join(''), never)
    expect(asked).toEqual([five.join('').trim(), five.slice(0, 4).join('').trim()])
    expect(said).toMatchObject({ whole: false })
    expect(said!.pcm.length).toBeLessThanOrEqual(CLIP_MAX_BYTES)
  })

  it.each([
    ['a slow voice', 7],
    ['a voice slower still', 4],
    ['a quick one', 22],
  ])('%s: the longest run of whole sentences that fits', async (_name, perSecond) => {
    const { voice, asked } = voiceOf({ perSecond })
    const many = Array.from({ length: 40 }, (_, i) => sentence(12 + i % 5))
    const said = await speech(voice, many.join(''), never)
    const spoken = asked.at(-1)!
    const n = many.findIndex((_, i) => many.slice(0, i + 1).join('').trimEnd() === spoken) + 1
    expect(n).toBeGreaterThan(0)
    expect(said!.pcm.length).toBeLessThanOrEqual(CLIP_MAX_BYTES)
    expect(asked.length).toBeLessThanOrEqual(4)
    // One more would not have fitted.
    const next = many.slice(0, n + 1).join('').trimEnd().length
    expect(Math.ceil(next / perSecond * 16_000) * 2).toBeGreaterThan(CLIP_MAX_BYTES)
  })

  it('says nothing when its first sentence alone is too long', async () => {
    const { voice, asked } = voiceOf()
    expect(await speech(voice, `${sentence(300)}Yes.`, never)).toBeNull()
    expect(asked).toHaveLength(1)
    expect(await speech(voice, '  ', never)).toBeNull()
  })

  it('does not listen on past what tells how much too long it is', async () => {
    const { voice, read, ended } = voiceOf({ perSecond: 1 })
    expect(await speech(voice, sentence(300), never)).toBeNull()
    expect(read()).toBeLessThan(2 * CLIP_MAX_BYTES + 2 * 4_097)
    expect(ended()).toBe(1)
  })

  it('reads sentences in any language, and not a number as two', async () => {
    const { voice, asked } = voiceOf({ perSecond: 7 })
    await speech(voice, `${'あ'.repeat(60)}。${'い'.repeat(60)}。`, never)
    expect(asked.at(-1)).toBe(`${'あ'.repeat(60)}。`)
    const { voice: second, asked: spoken } = voiceOf()
    await speech(second, `Version 3.5 is out. ${sentence(230)}`, never)
    expect(spoken.at(-1)).toBe('Version 3.5 is out.')
  })

  it('a voice that makes no sound, fails or is stopped says so', async () => {
    const silent: VoiceAccess = { async *speak() { yield Buffer.alloc(0) } }
    await expect(speech(silent, 'Hello.', never)).rejects.toThrow('no sound')
    const failing: VoiceAccess = { async *speak() { yield Buffer.alloc(2); throw new Error('refused') } }
    await expect(speech(failing, 'Hello.', never)).rejects.toThrow('refused')
    const stop = new AbortController()
    const heard = vi.fn()
    const stopped: VoiceAccess = { async *speak(_text, signal) { heard(signal); yield Buffer.alloc(4); stop.abort(new Error('cut')) } }
    await expect(speech(stopped, 'Hello.', stop.signal)).rejects.toThrow('cut')
    expect(heard).toHaveBeenCalledWith(stop.signal)
  })
})

describe('loud', () => {
  /** A voice as it comes: vowels at [level] of full, peaks well above them, and pauses with a little noise. */
  const voice = (level: number, seconds = 2) => {
    const pcm = Buffer.alloc(seconds * 32_000)
    for (let i = 0; i < pcm.length / 2; i++) {
      const at = i % 16_000
      const speaking = at < 11_000
      const peak = at > 5_000 && at < 5_040 ? 4 : 1
      pcm.writeInt16LE(Math.round(32_767 * Math.min(0.99, (speaking ? level * peak : 0.001)) * Math.sin(i / 9)), i * 2)
    }
    return pcm
  }
  const samples = (pcm: Buffer) => Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2) / 32_768)
  const rms = (values: number[]) => Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length)

  it('says a quiet voice four times as loud, and never past full', () => {
    const quiet = voice(0.09)
    const said = samples(loud(quiet))
    expect(rms(said.slice(500, 4_500)) / rms(samples(quiet).slice(500, 4_500))).toBeGreaterThan(3.5)
    expect(Math.max(...said.map(Math.abs))).toBeLessThanOrEqual(0.981)
  })

  it('turns down around a peak alone, and with no step that clicks', () => {
    const quiet = voice(0.09)
    const [before, after] = [samples(quiet), samples(loud(quiet))]
    const gains = after.map((v, i) => (Math.abs(before[i]!) > 0.03 ? v / before[i]! : 0)).filter(Boolean)
    const steps = gains.slice(1).map((g, i) => Math.abs(g - gains[i]!))
    expect(Math.min(...gains)).toBeGreaterThan(2)
    expect(Math.max(...steps)).toBeLessThan(0.25)
  })

  it('leaves a loud voice, and silence, as they are', () => {
    const full = voice(0.4)
    expect(rms(samples(loud(full)))).toBeLessThan(rms(samples(full)) * 1.05)
    expect(loud(Buffer.alloc(32_000))).toEqual(Buffer.alloc(32_000))
  })

  it('takes a few hundredths of a second for the longest clip', () => {
    const long = voice(0.09, 16)
    const at = performance.now()
    expect(loud(long)).toHaveLength(long.length)
    expect(performance.now() - at).toBeLessThan(500)
  })
})
