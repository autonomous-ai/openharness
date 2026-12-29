/**
 * What Chief says, as the one clip a Harness Pro holds (devices/harness-pro/docs/chief.md): 16 kHz mono PCM16, 16 s at
 * most. No sentence is ever cut: a text that takes longer is said up to its last whole sentence that fits, by asking the
 * voice again for that much, as nothing in the sound says where a sentence ended.
 */
import type { VoiceAccess } from '../chief/types.js'

/** 16 s of 16 kHz mono PCM16. */
export const CLIP_MAX_BYTES = 16 * 32_000
/** A clip too long is listened to on, this far, for how much too long it is: the next ask is then the right length. */
const MEASURED_MAX_BYTES = 2 * CLIP_MAX_BYTES
/** More than any voice says in 16 s (Chief's says about 15 letters a second): sentences past it are not asked for. */
const LETTERS_MAX = 400
/** Each ask is a second or two of the person's wait. */
const ASKS_MAX = 5
/** How far a sentence may differ from the pace of the rest: one a little too long is asked for, and then dropped. */
const PACE_ROOM = 1.02

const SENTENCES = new Intl.Segmenter(undefined, { granularity: 'sentence' })

/** The clip that says [text], and whether all of it. Null when not even its first sentence fits. Throws as the voice does. */
export async function speech(voice: VoiceAccess, text: string, signal: AbortSignal): Promise<{ pcm: Buffer; whole: boolean } | null> {
  const sentences = [...SENTENCES.segment(text.trim())].map(({ segment }) => segment)
  const first = (n: number): string => sentences.slice(0, n).join('').trimEnd()
  let n = sentences.length
  while (n > 1 && first(n).length > LETTERS_MAX) n--
  for (let asks = 0; asks < ASKS_MAX && n > 0; asks++) {
    const said = first(n)
    const { pcm, bytes } = await gather(voice.speak(said, signal))
    signal.throwIfAborted()
    if (bytes <= CLIP_MAX_BYTES) {
      if (pcm.length === 0) throw new Error('the voice made no sound')
      return { pcm: loud(pcm), whole: n === sentences.length }
    }
    const pace = bytes / said.length
    do n--
    while (n > 0 && first(n).length * pace > CLIP_MAX_BYTES * PACE_ROOM)
  }
  return null
}

/** The sound of [pieces], whole samples, and how many bytes came. Past a clip they are only counted. */
async function gather(pieces: AsyncIterable<Buffer>): Promise<{ pcm: Buffer; bytes: number }> {
  const kept: Buffer[] = []
  let bytes = 0
  for await (const piece of pieces) {
    bytes += piece.length
    if (bytes <= CLIP_MAX_BYTES) kept.push(piece)
    // Leaving the loop ends the voice's request.
    if (bytes >= MEASURED_MAX_BYTES) break
  }
  const pcm = Buffer.concat(kept)
  return { pcm: pcm.subarray(0, pcm.length - pcm.length % 2), bytes }
}

/** How loud speech is made, of a full 1: across a room. The voice comes four times quieter, its peaks at half. */
const LOUD_RMS = 0.25
const GAIN_MAX = 6
const PEAK = 0.98
/** 20 ms at 16 kHz. Quieter than FLOOR a block is a pause, and says nothing of how loud the voice is. */
const BLOCK = 320
const FLOOR = 0.01
/** The gain gives way this many samples before a peak that would not fit, and as slowly after it: 5 ms, so nothing clicks. */
const AHEAD = 80

/** [pcm] as loud as the speaker can say it cleanly: raised to one loudness, and turned down only around its own peaks. */
export function loud(pcm: Buffer): Buffer {
  const n = pcm.length >> 1
  let energy = 0
  let spoken = 0
  for (let from = 0; from < n; from += BLOCK) {
    const to = Math.min(n, from + BLOCK)
    let sum = 0
    for (let i = from; i < to; i++) sum += (pcm.readInt16LE(i * 2) / 32_768) ** 2
    if (sum / (to - from) > FLOOR ** 2) { energy += sum; spoken += to - from }
  }
  if (!spoken) return pcm
  const gain = Math.min(GAIN_MAX, Math.max(1, LOUD_RMS / Math.sqrt(energy / spoken)))
  // The least gain that any sample within AHEAD of each one allows, then its mean over as far: never above what it allows.
  const allowed = new Float32Array(n + 2 * AHEAD).fill(gain)
  for (let i = 0; i < n; i++) allowed[i + AHEAD] = Math.min(gain, PEAK / Math.max(1e-6, Math.abs(pcm.readInt16LE(i * 2)) / 32_768))
  const least = leastOver(allowed, AHEAD)
  const out = Buffer.alloc(n * 2)
  let sum = 0
  for (let k = 0; k < 2 * AHEAD; k++) sum += least[k]!
  for (let i = 0; i < n; i++) {
    sum += least[i + 2 * AHEAD] ?? gain
    out.writeInt16LE(Math.round(pcm.readInt16LE(i * 2) * Math.min(sum / (2 * AHEAD + 1), allowed[i + AHEAD]!)), i * 2)
    sum -= least[i]!
  }
  return out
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
