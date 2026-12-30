/**
 * Chief's voice as loud as a Harness Pro's small speaker can say it across an office, and still one that is good to hear
 * all day (devices/harness-pro/docs/chief.md). It comes quiet, a few syllables far over the rest, and with a low part that
 * the speaker does not play but that takes the room of what it does. It is made loud as it comes, 85 ms behind.
 *
 * Measured on Chief's own voice, clips in English and in Vietnamese, all at one peak, by BS.1770 behind a filter that falls
 * off under 300 Hz as such a speaker does (2026-12-29): as it comes -19.5 LUFS, only raised and its peaks held -15.2, so
 * -12. The low part taken out gives most of it; the phase turned, 0.4; loud syllables ridden down, 0.5, and with it the
 * peaks are held by 6 dB at most where they were by 9, which one hears. A voice with moods (Jessica, tagged) is 5 dB softer
 * sorry than excited: soft syllables ridden up leave 3 of them, and what is sorry is still heard. Will, the voice since
 * 2026-12-30, comes out at -12.6 with the same gain, over twelve clips in seven moods, where the one before had -12.7.
 */

const RATE = 16_000
/** How loud this voice speaks by itself once it is filtered, of a full 1, its moods taken together: -22.5 dB. */
const LEVEL = 0.075
/** What raises it to -9.6 dB. One gain, whatever is said and however: a new voice has its own. */
const GAIN = 5
const PEAK = 0.98
/** 10 ms. */
const BLOCK = 160
/** A syllable's loudness is that of the 60 ms on each side of a place. */
const SYLLABLE_BLOCKS = 6
/** A soft one is raised by 3 dB at most, and by less the nearer it is to a pause: at -38 dB it is one, and stays as quiet. */
const RAISED_MAX = 1.41
const PAUSE = 0.012
/** The gain gives way this many samples before a peak that would not fit, and as slowly after it: 5 ms, so nothing clicks. */
const AHEAD = 80
const AROUND = 2 * AHEAD + 1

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

/** One stretch of a voice, made loud as it comes. [its]: what brings another voice than Chief's to the loudness of his (chief/voices.ts). */
export class Loud {
  private readonly past = FILTERS.map((): [number, number] => [0, 0])
  private readonly ridden = new Ride()
  private readonly held = new Peaks()

  constructor(private readonly its = 1) {}

  /** [pcm] follows. What of the voice is loud by now: PCM16, as many samples as came in all, once `end` has given the rest. */
  push(pcm: Buffer): Buffer {
    const voice = Float32Array.from({ length: pcm.length >> 1 }, (_, i) => this.its * pcm.readInt16LE(i * 2) / 32_768)
    FILTERS.forEach((each, i) => pass(voice, each, this.past[i]!))
    return pcmOf(this.held.push(this.ridden.push(voice)))
  }

  /** Nothing follows. */
  end(): Buffer {
    return Buffer.concat([pcmOf(this.held.push(this.ridden.end())), pcmOf(this.held.end())])
  }
}

/** All of [pcm] at once. */
export function loud(pcm: Buffer, its = 1): Buffer {
  const voice = new Loud(its)
  return Buffer.concat([voice.push(pcm), voice.end()])
}

function pcmOf(voice: Float32Array): Buffer {
  const pcm = Buffer.alloc(voice.length * 2)
  voice.forEach((at, i) => pcm.writeInt16LE(Math.round(at * 32_767), i * 2))
  return pcm
}

function pass(voice: Float32Array, [b0, b1, b2, a1, a2]: Filter, past: [number, number]): void {
  let [one, two] = past
  for (let i = 0; i < voice.length; i++) {
    const at = voice[i]!, now = b0 * at + one
    one = b1 * at - a1 * now + two
    two = b2 * at - a2 * now
    voice[i] = now
  }
  past[0] = one
  past[1] = two
}

/** Brings each syllable half way to the voice's own loudness, down or up, as slowly as syllables change. */
class Ride {
  /** Not yet given on, from the start of a block. */
  private waiting = new Float32Array(0)
  /** The mean energy of every block that is whole, and how many were given on. */
  private readonly energies: number[] = []
  private given = 0
  /** The gains worked out last: each block's is asked for by its neighbours too. */
  private gains: Array<{ k: number; gain: number }> = []

  push(voice: Float32Array): Float32Array {
    const all = new Float32Array(this.waiting.length + voice.length)
    all.set(this.waiting)
    all.set(voice, this.waiting.length)
    this.waiting = all
    const whole = Math.floor(this.waiting.length / BLOCK)
    for (let k = this.energies.length - this.given; k < whole; k++) this.energies.push(energy(this.waiting.subarray(k * BLOCK, (k + 1) * BLOCK)))
    // A block's gain leans on the blocks as far after it as a syllable reaches, and slides into the next one's.
    return this.give(Math.max(0, this.energies.length - SYLLABLE_BLOCKS - 1 - this.given))
  }

  end(): Float32Array {
    const last = this.waiting.subarray((this.energies.length - this.given) * BLOCK)
    if (last.length > 0) this.energies.push(energy(last))
    return this.give(this.energies.length - this.given)
  }

  private give(blocks: number): Float32Array {
    const out = this.waiting.slice(0, blocks * BLOCK)
    for (let i = 0; i < out.length; i++) {
      const at = this.given + i / BLOCK - 0.5, k = Math.floor(at)
      const from = this.gain(k), to = this.gain(k + 1)
      out[i] = out[i]! * (from + (to - from) * (at - k))
    }
    this.waiting = this.waiting.slice(out.length)
    this.given += blocks
    return out
  }

  private gain(k: number): number {
    const known = this.gains.find((one) => one.k === k)
    if (known) return known.gain
    let sum = 0
    let weights = 0
    for (let by = -SYLLABLE_BLOCKS; by <= SYLLABLE_BLOCKS; by++) {
      const weight = 1 + Math.cos(Math.PI * by / (SYLLABLE_BLOCKS + 1))
      sum += weight * (this.energies[k + by] ?? 0)
      weights += weight
    }
    const loudness = Math.sqrt(sum / weights), half = Math.sqrt(LEVEL / loudness)
    const gain = half <= 1 ? half : 1 + (Math.min(RAISED_MAX, half) - 1) * Math.min(1, Math.max(0, Math.log2(loudness / PAUSE)))
    this.gains = [...this.gains.slice(-2), { k, gain }]
    return gain
  }
}

const energy = (block: Float32Array): number => block.reduce((sum, at) => sum + at * at, 0) / block.length

/**
 * Raises the voice by GAIN, by less where a peak would not fit: by the least gain that any sample within AHEAD of a place
 * allows, and of that the mean over as far, which is never above what the place itself allows. So it is 2 * AHEAD behind.
 */
class Peaks {
  /** Not yet given on. */
  private waiting: number[] = []
  /** What each sample from [first] on allows, where none after it allows less: the first is the least within reach. */
  private lowest: Array<{ at: number; gain: number }> = []
  private at = 0
  /** The least gains of the last AROUND places, a ring, and their sum. */
  private readonly least = new Float64Array(AROUND).fill(GAIN)
  private sum = GAIN * AROUND

  push(voice: Float32Array): Float32Array {
    const out: number[] = []
    for (const sample of voice) {
      const gain = Math.min(GAIN, PEAK / Math.max(1e-6, Math.abs(sample)))
      while (this.lowest.length > 0 && this.lowest.at(-1)!.gain >= gain) this.lowest.pop()
      this.lowest.push({ at: this.at, gain })
      if (this.lowest[0]!.at <= this.at - AROUND) this.lowest.shift()
      const slot = this.at % AROUND, least = this.lowest[0]!.gain
      this.sum += least - this.least[slot]!
      this.least[slot] = least
      this.waiting.push(sample)
      if (this.at++ >= 2 * AHEAD) {
        const now = this.waiting[out.length]!
        out.push(now * Math.min(this.sum / AROUND, PEAK / Math.max(1e-6, Math.abs(now))))
      }
    }
    this.waiting = this.waiting.slice(out.length)
    return Float32Array.from(out)
  }

  end(): Float32Array {
    return this.push(new Float32Array(2 * AHEAD)).subarray(0, Math.max(0, this.at - 2 * AHEAD))
  }
}
