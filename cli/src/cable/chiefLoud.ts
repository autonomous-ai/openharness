/**
 * Chief's voice as loud as a Harness Pro's small speaker can say it across an office, and still one that is good to hear
 * all day (devices/harness-pro/docs/chief.md). It comes quiet, a few syllables far over the rest, and with a low part that
 * the speaker does not play but that takes the room of what it does.
 *
 * Measured on Chief's own voice, two clips in English and two in Vietnamese, all at one peak, by BS.1770 behind a filter that
 * falls off under 300 Hz as such a speaker does (2026-12-29): as it comes -19.5 LUFS, only raised and its peaks held -15.2,
 * so -12.3. The low part taken out gives most of it; the phase turned, 0.4; loud syllables ridden down, 0.5, and with it
 * the peaks are held by 6 dB at most where they were by 9, which one hears.
 */

const RATE = 16_000
/** Of a full 1: how loud speech is made. */
const LOUD_RMS = 0.33
const GAIN_MAX = 10
const PEAK = 0.98
/** Quieter than this a stretch is a pause, and says nothing of how loud the voice is. */
const FLOOR = 0.01
/** 10 ms. */
const BLOCK = 160
/** A syllable's loudness is that of the 60 ms on each side of a place. One over the voice's own is brought half way back. */
const SYLLABLE_BLOCKS = 6
/** The gain gives way this many samples before a peak that would not fit, and as slowly after it: 5 ms, so nothing clicks. */
const AHEAD = 80

/** `b0 b1 b2 a1 a2` of a second-order filter at [hz], after the Audio EQ Cookbook. */
type Filter = readonly [number, number, number, number, number]
function filter(hz: number, q: number, of: (cos: number, alpha: number) => readonly [b0: number, b1: number, b2: number, a0: number, a1: number, a2: number]): Filter {
  const turn = 2 * Math.PI * hz / RATE
  const [b0, b1, b2, a0, a1, a2] = of(Math.cos(turn), Math.sin(turn) / (2 * q))
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
}
const above = (hz: number): Filter => filter(hz, Math.SQRT1_2, (cos, alpha) => [(1 + cos) / 2, -1 - cos, (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha])
const lifted = (hz: number, q: number, dB: number): Filter => filter(hz, q, (cos, alpha) => {
  const by = 10 ** (dB / 40)
  return [1 + alpha * by, -2 * cos, 1 - alpha * by, 1 + alpha / by, -2 * cos, 1 - alpha / by]
})
const turned = (hz: number): Filter => filter(hz, Math.SQRT1_2, (cos, alpha) => [1 - alpha, -2 * cos, 1 + alpha, 1 + alpha, -2 * cos, 1 - alpha])

const FILTERS: readonly Filter[] = [
  // What the speaker does not play.
  above(250),
  // 1.5 to 4 kHz, where words are told apart.
  lifted(2_450, 1, 3),
  // A voice's peaks stand on one side. Turned in phase, which nobody hears, it stands as high on both, and lower.
  turned(300), turned(600),
]

/** [pcm] so loud. Silence stays as it is. */
export function loud(pcm: Buffer): Buffer {
  const voice = Float32Array.from({ length: pcm.length >> 1 }, (_, i) => pcm.readInt16LE(i * 2) / 32_768)
  for (const each of FILTERS) pass(voice, each)
  ride(voice)
  const level = Math.sqrt(meanOf(energies(voice)))
  if (level === 0) return pcm
  const gains = held(voice, Math.min(GAIN_MAX, Math.max(1, LOUD_RMS / level)))
  const out = Buffer.alloc(voice.length * 2)
  for (let i = 0; i < voice.length; i++) out.writeInt16LE(Math.round(voice[i]! * gains[i]! * 32_767), i * 2)
  return out
}

function pass(voice: Float32Array, [b0, b1, b2, a1, a2]: Filter): void {
  let one = 0
  let two = 0
  for (let i = 0; i < voice.length; i++) {
    const at = voice[i]!, now = b0 * at + one
    one = b1 * at - a1 * now + two
    two = b2 * at - a2 * now
    voice[i] = now
  }
}

/** The mean energy of each block. */
function energies(voice: Float32Array): Float32Array {
  const blocks = new Float32Array(Math.ceil(voice.length / BLOCK))
  for (let k = 0; k < blocks.length; k++) {
    const block = voice.subarray(k * BLOCK, (k + 1) * BLOCK)
    let sum = 0
    for (const at of block) sum += at * at
    blocks[k] = sum / block.length
  }
  return blocks
}

/** Of those blocks that are no pause: 0 when all are. */
function meanOf(blocks: Float32Array): number {
  const spoken = blocks.filter((energy) => energy > FLOOR ** 2)
  return spoken.length > 0 ? spoken.reduce((sum, energy) => sum + energy, 0) / spoken.length : 0
}

/** Brings each syllable that is louder than the voice half way back to it, as slowly as syllables change. */
function ride(voice: Float32Array): void {
  const blocks = energies(voice)
  const mean = meanOf(blocks)
  if (mean === 0) return
  const gains = blocks.map((_, k) => {
    let sum = 0
    let weights = 0
    for (let by = -SYLLABLE_BLOCKS; by <= SYLLABLE_BLOCKS; by++) {
      const weight = 1 + Math.cos(Math.PI * by / (SYLLABLE_BLOCKS + 1))
      sum += weight * (blocks[k + by] ?? 0)
      weights += weight
    }
    return Math.min(1, (mean * weights / sum) ** 0.25)
  })
  for (let i = 0; i < voice.length; i++) {
    const at = i / BLOCK - 0.5, k = Math.floor(at)
    const from = gains[Math.max(0, k)]!, to = gains[Math.min(gains.length - 1, k + 1)]!
    voice[i] = voice[i]! * (from + (to - from) * (at - k))
  }
}

/** [gain] at each place, less where a peak of [voice] would not fit with it. */
function held(voice: Float32Array, gain: number): Float32Array {
  const n = voice.length
  // The least gain that any sample within AHEAD of each one allows, then its mean over as far: never above what it allows.
  const allowed = new Float32Array(n + 2 * AHEAD).fill(gain)
  for (let i = 0; i < n; i++) allowed[i + AHEAD] = Math.min(gain, PEAK / Math.max(1e-6, Math.abs(voice[i]!)))
  const least = leastOver(allowed, AHEAD)
  const gains = new Float32Array(n)
  let sum = 0
  for (let k = 0; k < 2 * AHEAD; k++) sum += least[k]!
  for (let i = 0; i < n; i++) {
    sum += least[i + 2 * AHEAD] ?? gain
    gains[i] = Math.min(sum / (2 * AHEAD + 1), allowed[i + AHEAD]!)
    sum -= least[i]!
  }
  return gains
}

/** For each place of [values], the least of those at most [reach] from it. */
function leastOver(values: Float32Array, reach: number): Float32Array {
  const least = new Float32Array(values.length)
  const waiting = new Int32Array(values.length)
  let first = 0
  let last = 0
  for (let i = 0; i < values.length + reach; i++) {
    if (i < values.length) {
      while (last > first && values[waiting[last - 1]!]! >= values[i]!) last--
      waiting[last++] = i
    }
    if (waiting[first]! < i - 2 * reach) first++
    if (i >= reach) least[i - reach] = values[waiting[first]!]!
  }
  return least
}
