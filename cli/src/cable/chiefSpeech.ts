/**
 * What Chief says, as the sound of one clip on a Harness Pro (devices/harness-pro/docs/chief.md): 16 kHz mono PCM16, 16 s at
 * most, made as it is spoken. Each piece of it is asked of the voice as it comes, so the person hears the first sentence
 * while the next is still thought of. No sentence is begun that would not end within the clip.
 */
import type { VoiceAccess } from '../chief/types.js'
import { gainOf } from '../chief/voices.js'
import { Loud } from './chiefLoud.js'

/** 16 s of 16 kHz mono PCM16. */
export const CLIP_MAX_BYTES = 16 * 32_000
/** This voice says about 15 letters a second. */
const LETTER_BYTES = 32_000 / 15
/** How much slower than that a sentence may turn out. */
const PACE_ROOM = 1.15
/** What of [text] is said: a feeling in brackets is played (chief/brain/feeling.ts). */
const lettersIn = (text: string): number => text.replace(/\[\w+\]\s*/g, '').length
/** The voice's first sound is there in a quarter of a second, and the rest faster than it is said. One that stops for this
 *  long has failed. */
const STALL_MS = 8_000
/** 10 ms, and how quiet it is before the voice has begun: 40 to 90 ms of each clip, which the person would wait through. */
const BLOCK_BYTES = 320
const QUIET = 330

const SENTENCES = new Intl.Segmenter(undefined, { granularity: 'sentence' })

export class Speech {
  /** All of the sound there is, [length] bytes of it so far. */
  readonly pcm = Buffer.alloc(CLIP_MAX_BYTES)
  length = 0
  /** No more comes. */
  isOver = false
  /** Everything was said: no sentence was left out, and the voice did not fail. */
  isWhole = true
  /** When its first sound was made. */
  began: number | undefined
  /** Why the voice failed. */
  fault: unknown

  /** What the pieces that wait will take, by their letters, and what is left of the one being said. */
  private promised = 0
  private left = 0
  private turn: Promise<void> = Promise.resolve()

  /** [grew] is told each time there is more, and at the end. [as]: in that voice, and not in Chief's (chief/voices.ts). */
  constructor(private readonly voice: VoiceAccess, private readonly signal: AbortSignal, private readonly grew: () => void, private readonly as?: string) {}

  /** [text] follows, whole sentences. [isLast]: nothing comes after it. */
  say(text: string, isLast: boolean): void {
    const fits = this.fitting(text)
    if (fits) {
      const takes = lettersIn(fits) * LETTER_BYTES, sound = new Piece(this.voice, fits, this.signal, this.as)
      this.promised += takes
      this.turn = this.turn.then(async () => {
        this.promised -= takes
        this.left = takes
        if (this.fault === undefined) await this.speak(sound).catch((error: unknown) => { this.fault = error; this.isWhole = false })
        else sound.stop()
        this.left = 0
      })
    }
    if (isLast) this.turn = this.turn.then(() => {
      this.isOver = true
      this.grew()
    })
  }

  /** As many of the sentences of [text] as fit in what is left of the clip. After one that does not, none is said. */
  private fitting(text: string): string {
    if (!this.isWhole) return ''
    const sentences = [...SENTENCES.segment(text.trim())].map(({ segment }) => segment)
    let letters = 0
    let n = 0
    const room = CLIP_MAX_BYTES - this.length - this.left - this.promised
    while (n < sentences.length && (letters + lettersIn(sentences[n]!)) * LETTER_BYTES * PACE_ROOM <= room) letters += lettersIn(sentences[n++]!)
    if (n < sentences.length) this.isWhole = false
    return sentences.slice(0, n).join('').trim()
  }

  private async speak(piece: Piece): Promise<void> {
    const loud = new Loud(gainOf(this.as))
    for await (const pcm of piece.sound()) this.add(loud.push(this.began === undefined ? this.fromFirstSound(pcm) : pcm))
    this.add(loud.end())
  }

  private fromFirstSound(pcm: Buffer): Buffer {
    for (let at = 0; at + BLOCK_BYTES <= pcm.length; at += BLOCK_BYTES) {
      for (let i = at; i < at + BLOCK_BYTES; i += 2) if (Math.abs(pcm.readInt16LE(i)) > QUIET) {
        this.began = performance.now()
        return pcm.subarray(at)
      }
    }
    return Buffer.alloc(0)
  }

  private add(pcm: Buffer): void {
    const room = Math.min(pcm.length, CLIP_MAX_BYTES - this.length)
    // Slower than any sentence of this voice: what is past the clip has no place on the Pro.
    if (room < pcm.length) this.isWhole = false
    pcm.copy(this.pcm, this.length, 0, room)
    this.length += room
    this.left = Math.max(0, this.left - room)
    if (room > 0) this.grew()
  }
}

/** One text's sound, from the moment it is asked for: it may be made while the one before is still said. */
export class Piece {
  private readonly made: Buffer[] = []
  private readonly over = new AbortController()
  private isOver = false
  private fault: unknown
  private stall: NodeJS.Timeout | undefined
  private wake = (): void => {}

  constructor(voice: VoiceAccess, text: string, stopped?: AbortSignal, as?: string) {
    const signal = AbortSignal.any([...(stopped ? [stopped] : []), this.over.signal])
    // Stopped, it is over whatever the voice does.
    const stop = new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }))
    Promise.race([this.gather(voice, text, signal, as), stop]).catch((error: unknown) => { this.fault = error }).finally(() => {
      clearTimeout(this.stall)
      this.isOver = true
      this.wake()
    })
  }

  private async gather(voice: VoiceAccess, text: string, signal: AbortSignal, as: string | undefined): Promise<void> {
    const heard = (): void => {
      clearTimeout(this.stall)
      this.stall = setTimeout(() => this.stop(new Error('the voice stopped')), STALL_MS)
    }
    /** Half a sample, whose other half comes with the next. */
    let odd = Buffer.alloc(0)
    heard()
    for await (const chunk of voice.speak(text, signal, as)) {
      signal.throwIfAborted()
      heard()
      const all = odd.length > 0 ? Buffer.concat([odd, chunk]) : chunk
      odd = Buffer.from(all.subarray(all.length - all.length % 2))
      if (all.length > 1) this.made.push(all.subarray(0, all.length - all.length % 2))
      this.wake()
    }
  }

  stop(why?: Error): void { this.over.abort(why) }

  get hasFailed(): boolean { return this.fault !== undefined }

  async *sound(): AsyncGenerator<Buffer> {
    for (;;) {
      while (this.made.length > 0) yield this.made.shift()!
      if (this.isOver) break
      await new Promise<void>((resolve) => { this.wake = resolve })
    }
    if (this.fault !== undefined) throw this.fault
  }
}
