import { describe, expect, it } from 'vitest'

import { Loud, loud } from './chiefLoud.js'

const RATE = 16_000
/** [seconds] of sound, each sample of full 1 by its time. */
const sound = (seconds: number, at: (t: number) => number): Buffer => {
  const pcm = Buffer.alloc(Math.round(seconds * RATE) * 2)
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(32_767 * Math.max(-1, Math.min(1, at(i / RATE)))), i * 2)
  return pcm
}
const tone = (hz: number, level: number) => (t: number): number => level * Math.sin(2 * Math.PI * hz * t)
const samples = (pcm: Buffer): number[] => Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2) / 32_768)
const dB = (ratio: number): number => 20 * Math.log10(ratio)
/** How strong [hz] is from [from] to [to] seconds. */
const strength = (pcm: Buffer, hz: number, from: number, to: number): number => {
  let cos = 0, sin = 0
  const said = samples(pcm).slice(from * RATE, to * RATE)
  said.forEach((v, i) => { const turn = 2 * Math.PI * hz * i / RATE; cos += v * Math.cos(turn); sin += v * Math.sin(turn) })
  return 2 * Math.hypot(cos, sin) / said.length
}
const highest = (pcm: Buffer): number => samples(pcm).reduce((most, v) => Math.max(most, Math.abs(v)), 0)
/** A voice as it comes: a syllable each quarter of a second, all alike but every fourth, [over] dB louder, at 200 Hz and up. */
const voice = (level: number, over = 0, seconds = 4) => sound(seconds, (t) => {
  const at = t % 0.25, nth = Math.floor(t / 0.25)
  if (at > 0.18) return 0.0005 * Math.sin(t * 9_000)
  const loudness = level * Math.sin(Math.PI * at / 0.18) * (nth % 4 === 3 ? 10 ** (over / 20) : 1)
  return loudness * [1, 2, 3, 4, 6, 8, 12].reduce((sum, n) => sum + Math.cos(2 * Math.PI * 200 * n * t + n) / n, 0)
})

describe('Chief\'s voice, as a Pro says it', () => {
  it('is the same however it comes in pieces, and as long as it came', () => {
    const all = voice(0.05, 6)
    for (const bytes of [2, 318, 4_096, 20_000]) {
      const made = new Loud(), out: Buffer[] = []
      for (let at = 0; at < all.length; at += bytes) out.push(made.push(all.subarray(at, at + bytes)))
      out.push(made.end())
      expect(Buffer.concat(out).equals(loud(all)), `${bytes} bytes at a time`).toBe(true)
    }
    for (const bytes of [0, 2, 100, 330, 2_722]) expect(loud(all.subarray(0, bytes))).toHaveLength(bytes)
  })

  it('is given on less than a tenth of a second behind', () => {
    const made = new Loud()
    expect(made.push(voice(0.05).subarray(0, 32_000)).length).toBeGreaterThan(32_000 - 3_200)
  })

  it('is far louder than it comes, and never past what the speaker can say', () => {
    const quiet = voice(0.05)
    expect(dB(strength(loud(quiet), 800, 0, 4) / strength(quiet, 800, 0, 4))).toBeGreaterThan(9)
    for (const each of [quiet, voice(0.05, 9), voice(0.3), sound(1, tone(700, 1))]) expect(highest(loud(each))).toBeLessThanOrEqual(0.981)
  })

  it('is as loud as Chief\'s where another\'s comes softer or louder', () => {
    const his = loud(voice(0.08))
    for (const level of [0.02, 0.04, 0.16]) {
      const made = loud(voice(level), 0.08 / level)
      expect(Math.abs(dB(strength(made, 800, 0, 4) / strength(his, 800, 0, 4)))).toBeLessThan(0.5)
      expect(highest(made)).toBeLessThanOrEqual(0.981)
    }
  })

  it('has no low part, which that speaker does not play, and more of what tells words apart', () => {
    const all = sound(2, (t) => tone(100, 0.05)(t) + tone(1_000, 0.05)(t) + tone(2_450, 0.05)(t))
    const [before, after] = [all, loud(all)].map((pcm) => [100, 1_000, 2_450].map((hz) => dB(strength(pcm, hz, 0.5, 1.5))))
    const against = (hz: 0 | 2) => (after![hz]! - after![1]!) - (before![hz]! - before![1]!)
    expect(against(0)).toBeLessThan(-14)
    expect(against(2)).toBeGreaterThan(2)
    expect(against(2)).toBeLessThan(3.5)
  })

  it('has its peaks as high on one side as on the other, so that more of it fits', () => {
    // As a throat makes them: the strength of each period at one moment, and to one side.
    const oneSided = sound(2, (t) => 0.05 * Array.from({ length: 24 }, (_, n) => Math.cos(2 * Math.PI * 150 * (n + 1) * t) / Math.sqrt(n + 1)).reduce((sum, v) => sum + v, 0))
    const said = samples(loud(oneSided))
    expect(-Math.min(...said)).toBeGreaterThan(0.9)
    // Left as it is, it is 2.5 dB quieter with its peaks at the same height.
    expect(dB(Math.sqrt(said.reduce((sum, v) => sum + v * v, 0) / said.length))).toBeGreaterThan(-13.5)
  })

  it('has its loudest syllables brought nearer to the rest, not its rhythm flattened', () => {
    const uneven = voice(0.09, 10)
    // The fourth syllable against the third.
    const over = (pcm: Buffer) => dB(strength(pcm, 800, 0.75, 0.93) / strength(pcm, 800, 0.5, 0.68))
    expect(over(uneven)).toBeCloseTo(10, 0)
    expect(over(loud(uneven))).toBeGreaterThan(4)
    expect(over(loud(uneven))).toBeLessThan(9)
  })

  it('has its soft syllables brought nearer too, so that what is said softly is heard; a pause is no louder for it', () => {
    const raised = (level: number) => dB(strength(loud(sound(1, tone(1_000, level))), 1_000, 0.3, 0.7) / level)
    const [own, soft, softer, pause] = [0.106, 0.05, 0.035, 0.012].map(raised) as [number, number, number, number]
    expect(soft - own).toBeCloseTo(3, 0)
    expect(softer - own).toBeCloseTo(3, 0)
    expect(pause - own).toBeCloseTo(0, 0)
  })

  it('gives way to a peak and comes back, with no step that clicks', () => {
    const after = loud(sound(1, (t) => tone(1_000, 0.09)(t) + (t > 0.5 && t < 0.52 ? tone(3_000, 0.5)(t) * Math.sin(Math.PI * (t - 0.5) / 0.02) ** 2 : 0)))
    // The tone beside the peak, a period at a time: what it does is what the gain does.
    const heights = Array.from({ length: 400 }, (_, ms) => dB(strength(after, 1_000, 0.3 + ms / 1_000, 0.301 + ms / 1_000)))
    const steps = heights.slice(1).map((height, ms) => Math.abs(height - heights[ms]!))
    expect(Math.min(...heights)).toBeLessThan(heights[0]! - 4)
    expect(heights.at(-1)).toBeCloseTo(heights[0]!, 0)
    expect(Math.max(...steps)).toBeLessThan(2.5)
  })

  it('of nothing is nothing', () => {
    expect(loud(Buffer.alloc(32_000))).toEqual(Buffer.alloc(32_000))
  })

  it('takes a few hundredths of a second for the longest clip: the devices wait for it', () => {
    const long = voice(0.05, 6, 16), began = performance.now()
    expect(loud(long)).toHaveLength(long.length)
    expect(performance.now() - began).toBeLessThan(500)
  })
})
