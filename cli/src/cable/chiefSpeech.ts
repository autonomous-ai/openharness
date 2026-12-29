/**
 * What Chief says, as the one clip a Harness Pro holds (devices/harness-pro/docs/chief.md): 16 kHz mono PCM16, 16 s at
 * most. No sentence is ever cut: a text that takes longer is said up to its last whole sentence that fits, by asking the
 * voice again for that much, as nothing in the sound says where a sentence ended.
 */
import type { VoiceAccess } from '../chief/types.js'
import { loud } from './chiefLoud.js'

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
