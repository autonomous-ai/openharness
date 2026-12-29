import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { VoiceAccess } from '../chief/types.js'
import { loud } from './chiefLoud.js'
import { CLIP_MAX_BYTES, Speech } from './chiefSpeech.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const settled = () => vi.advanceTimersByTimeAsync(0)

/** A voice at its own pace of 15 letters a second, or [pace], each sound by its text. */
const soundOf = (text: string, pace = 15): Buffer => {
  const pcm = Buffer.alloc(Math.round(text.length / pace * 16_000) * 2)
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(4_000 * Math.sin(i / (3 + text.length % 7))), i * 2)
  return pcm
}
function speaking(voice: VoiceAccess | ((text: string) => Buffer[])) {
  const asked: string[] = [], stop = new AbortController(), grew = vi.fn()
  const access: VoiceAccess = typeof voice === 'function' ? { async *speak(text) { asked.push(text); for (const piece of voice(text)) yield piece } } : voice
  const speech = new Speech(access, stop.signal, grew)
  return { asked, stop, grew, speech, made: () => speech.pcm.subarray(0, speech.length) }
}

describe('what Chief says', () => {
  it('is made as the voice makes it, loud, and over when the last piece is', async () => {
    const { asked, grew, made, speech } = speaking((text) => { const all = soundOf(text); return [all.subarray(0, 6_401), all.subarray(6_401)] })
    speech.say('Two things wait for you.', false)
    await settled()
    expect(asked).toEqual(['Two things wait for you.'])
    expect(made().equals(loud(soundOf('Two things wait for you.')))).toBe(true)
    expect(speech.isOver).toBe(false)
    speech.say(' The beta first. ', true)
    await settled()
    expect(asked[1]).toBe('The beta first.')
    expect(made().equals(Buffer.concat([loud(soundOf('Two things wait for you.')), loud(soundOf('The beta first.'))]))).toBe(true)
    expect([speech.isOver, speech.isWhole, speech.fault]).toEqual([true, true, undefined])
    expect(grew).toHaveBeenCalled()
  })

  it('begins with its first sound, not with the quiet before it', async () => {
    const quiet = Buffer.alloc(2_880)
    const { made, speech } = speaking((text) => [quiet, Buffer.concat([Buffer.alloc(640), soundOf(text)])])
    speech.say('Yes.', false)
    // After it, a pause is a pause.
    speech.say('Now.', true)
    await settled()
    expect(made().equals(Buffer.concat([loud(soundOf('Yes.')), loud(Buffer.concat([quiet, Buffer.alloc(640), soundOf('Now.')]))]))).toBe(true)
    expect(speech.began).toBeTypeOf('number')
  })

  it('has no sentence that would not end within a clip, and none after that one', async () => {
    const sentence = (n: number) => `Part ${n} is ready, and every last check of it has passed again since early this morning.`
    const { asked, speech } = speaking((text) => [soundOf(text)])
    speech.say([1, 2, 3, 4].map(sentence).join(' '), false)
    speech.say('Short.', true)
    await settled()
    expect(asked).toEqual([[1, 2].map(sentence).join(' ')])
    expect([speech.isOver, speech.isWhole]).toEqual([true, false])
    // What was said already counts as it turned out, not by its letters.
    const later = speaking((text) => [soundOf(text, 30)])
    later.speech.say([1, 2].map(sentence).join(' '), false)
    await settled()
    later.speech.say(sentence(3), true)
    await settled()
    expect(later.asked).toHaveLength(2)
    expect(later.speech.isWhole).toBe(true)
    // One sentence longer than any clip: nothing is asked for.
    const none = speaking((text) => [soundOf(text)])
    none.speech.say(`${'very '.repeat(60)}long.`, true)
    await settled()
    expect([none.asked, none.speech.length, none.speech.isOver, none.speech.isWhole]).toEqual([[], 0, true, false])
  })

  it('counts no feeling the voice plays and does not read', async () => {
    // Two sentences that just fit, each with a feeling before it: 20 letters that are never said.
    const sentence = `${'a'.repeat(100)}.`
    const { asked, speech } = speaking((text) => [soundOf(text.replace(/\[\w+\] /g, ''))])
    speech.say(`[concerned] ${sentence} [reassuring] ${sentence}`, true)
    await settled()
    expect(asked).toEqual([`[concerned] ${sentence} [reassuring] ${sentence}`])
    expect(speech.isWhole).toBe(true)
  })

  it('that turns out longer than a clip ends where the clip does', async () => {
    const { made, speech } = speaking((text) => [soundOf(text, 1)])
    speech.say('Much slower than ever.', true)
    await settled()
    expect(made()).toHaveLength(CLIP_MAX_BYTES)
    expect([speech.isOver, speech.isWhole]).toEqual([true, false])
  })

  it('is over with the fault of a voice that fails, and asks for nothing after it', async () => {
    const asked: string[] = []
    const { made, speech } = speaking({ async *speak(text) { asked.push(text); if (text === 'Two.') throw new Error('no more'); yield soundOf(text) } })
    for (const text of ['One.', 'Two.']) speech.say(text, false)
    await settled()
    speech.say('Three.', true)
    await settled()
    expect(asked).toEqual(['One.', 'Two.'])
    expect(made().equals(loud(soundOf('One.')))).toBe(true)
    expect([speech.isOver, speech.isWhole, (speech.fault as Error).message]).toEqual([true, false, 'no more'])
  })

  it('a voice that stops for eight seconds has failed, and one that is stopped is over, whatever it does', async () => {
    const deaf = (): VoiceAccess => ({ async *speak() { yield soundOf('One.'); await new Promise(() => {}) } })
    const slow = speaking(deaf())
    slow.speech.say('One.', true)
    await vi.advanceTimersByTimeAsync(7_999)
    expect(slow.speech.isOver).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect([slow.speech.isOver, slow.speech.isWhole, slow.speech.length > 0]).toEqual([true, false, true])
    const cut = speaking(deaf())
    cut.speech.say('One.', true)
    await settled()
    cut.stop.abort(new Error('cut'))
    await settled()
    expect([cut.speech.isOver, (cut.speech.fault as Error).message]).toEqual([true, 'cut'])
    expect(vi.getTimerCount()).toBe(0)
  })
})
