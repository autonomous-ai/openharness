/**
 * Recordings drawn by code, as a dial's 16 kHz mic gives them: words in a room between the tap that starts a recording
 * and the one that ends it (#6372). Seeded, so a clip is the same on every run.
 */
const RATE = 16_000
const FRAME = RATE / 50

const samplesIn = (ms: number): number => Math.round(ms * RATE / 1000)
const silence = (ms: number): Float64Array => new Float64Array(samplesIn(ms))

function joined(...parts: Float64Array[]): Float64Array {
  const out = new Float64Array(parts.reduce((n, part) => n + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** `part` added to `body` from `at`; what runs past its end is lost, as a recording cuts it. */
function addAt(body: Float64Array, part: Float64Array, at: number): void {
  for (let i = 0; i < part.length && at + i < body.length; i++) body[at + i]! += part[i]!
}

const rmsOf = (x: Float64Array): number => Math.sqrt(x.reduce((sum, s) => sum + s * s, 0) / x.length)

/** Even numbers in [0, 1) from a seed (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

function noise(length: number, seed: number): Float64Array {
  const next = seeded(seed)
  return Float64Array.from({ length }, () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()))
}

/** A room, or a steady fan: low-passed noise at an RMS. */
function roomNoise(length: number, rms: number, seed: number): Float64Array {
  const out = noise(length, seed)
  for (let i = 1; i < length; i++) out[i]! += 0.8 * out[i - 1]!
  const scale = rms / rmsOf(out)
  return out.map(s => s * scale)
}

/** The two taps fitted to field recordings' samples at full scale and energy: a sharp one and one that rings. */
export const TAPS = {
  sharp: { amplitude: 56_556, tauMs: 13.7, hz: 500 },
  ringing: { amplitude: 44_896, tauMs: 29.6, hz: 180 },
} as const
export type Tap = keyof typeof TAPS

const tapSound = ({ amplitude, tauMs, hz }: (typeof TAPS)[Tap]): Float64Array =>
  silence(300).map((_, i) => amplitude * Math.exp(-i * 1000 / RATE / tauMs) * Math.sin(2 * Math.PI * hz * i / RATE))

/** The end tap is in a recording from 40 ms before its end. */
const END_TAP_MS = 40

/** A low and a high voice, by pitch. */
export const PITCHES = [130, 210] as const

/** One voiced syllable: the pitch's harmonics up to 3.5 kHz, rising over 30 ms and falling over 90 ms. */
function syllable(ms: number, pitch: number): Float64Array {
  const out = silence(ms)
  const ramp = (share: number): number => share >= 1 ? 1 : (1 - Math.cos(Math.PI * share)) / 2
  for (let i = 0; i < out.length; i++) {
    let s = 0
    for (let k = 1; k * pitch < 3_500; k++) s += Math.sin(2 * Math.PI * k * pitch * i / RATE) / k
    out[i] = s * ramp(i / samplesIn(30)) * ramp((out.length - i) / samplesIn(90))
  }
  return out
}

/** The soft hiss a word ends in, as "yes" does: a fifth of the voice's level, high-passed. */
function hiss(ms: number): Float64Array {
  const white = noise(samplesIn(ms), 5)
  return white.map((s, i) => 0.1 * (s - (white[i - 1] ?? 0)))
}

const FAMILIES = {
  'one syllable': (pitch: number) => syllable(220, pitch),
  'two syllables': (pitch: number) => joined(syllable(170, pitch), silence(80), syllable(200, pitch)),
  'a hiss at its end': (pitch: number) => joined(syllable(200, pitch), hiss(150)),
  'a sentence with pauses': (pitch: number) => joined(
    syllable(180, pitch), silence(60), syllable(220, pitch), silence(600),
    syllable(140, pitch), silence(50), syllable(200, pitch), silence(900),
    syllable(230, pitch), silence(700),
    syllable(160, pitch), silence(70), syllable(240, pitch)),
}
export type Family = keyof typeof FAMILIES
export const WORDS = Object.keys(FAMILIES) as Family[]

/** `voice` scaled so that the 20 ms frame nine tenths of the way up from its quietest has an RMS of `rms`. */
function scaled(voice: Float64Array, rms: number): Float64Array {
  const frames: number[] = []
  for (let at = 0; at + FRAME <= voice.length; at += FRAME) frames.push(rmsOf(voice.subarray(at, at + FRAME)))
  const loud = frames.sort((a, b) => a - b)[Math.floor(0.9 * frames.length)]!
  return voice.map(s => s * rms / loud)
}

function recorded(body: Float64Array, room: number, tap?: Tap): Buffer {
  const mixed = roomNoise(body.length, room, 7)
  addAt(mixed, body, 0)
  if (tap) {
    const sound = tapSound(TAPS[tap])
    addAt(mixed, sound, 0)
    addAt(mixed, sound, mixed.length - samplesIn(END_TAP_MS))
  }
  const pcm = Buffer.alloc(mixed.length * 2)
  mixed.forEach((s, i) => pcm.writeInt16LE(Math.max(-32_768, Math.min(32_767, Math.round(s))), i * 2))
  return pcm
}

/** `family` said at a loudness, 180 ms of the room on each side, between two taps. */
export const spoken = (family: Family, options: { rms: number; room: number; pitch?: number; tap?: Tap }): Buffer =>
  recorded(joined(silence(180), scaled(FAMILIES[family](options.pitch ?? PITCHES[0]), options.rms), silence(180)),
    options.room, options.tap ?? 'sharp')

/** `ms` of a room with nothing said, between two taps when `tap` names one. */
export const unspoken = (ms: number, room: number, tap?: Tap): Buffer => recorded(silence(ms), room, tap)
