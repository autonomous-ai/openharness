/** The shortest unbroken run of 20 ms frames taken for speech, 160 ms: a tap is loud but fades sooner. */
const SPEECH_FRAMES = 8
/** A frame of speech has an RMS over this, and over twice the room's when that is higher. */
const SPEECH_RMS = 300
const OVER_ROOM = 2
/** The room is the frame this far of the way up from the quietest: a short recording is mostly the word itself. */
const ROOM_SHARE = 0.1
/** A voice is as loud as a fifth of a second of it is, in the loudest second: a "No." is that long, and a bang or keys beside the Pro are not. */
const SECOND_FRAMES = 50, STEP_FRAMES = 10, LOUD_FRAMES = 10
/** How long somebody spoke is counted in frames that stand well over the room, and are no quieter beside the voice than its own soft
 *  words are: others in an office are both. A click is shorter than three. */
const SPOKEN_OVER_ROOM = 3, SPOKEN_OF_VOICE = 0.3, SPOKEN_FRAMES = 3
/** As the Pro has it too (docs/live-talk.md). */
const NEAR_OF_VOICE = 0.5
/** They go on in one breath behind a pause as short as this, and their voice drops for no longer than that. */
const BREATH_MS = 700, DROPS_MS = 2_500
/** A word is longer than what the voice before it leaves behind. One too soft to be told from the room was said in that breath where it is made out as soon after it as it takes to say and to tell it. */
const TAIL_MS = 200, SOFT_MS = BREATH_MS + 1_050
/** The end of a word that is told already sounds no longer. */
const ENDS_FRAMES = 15
/** Two syllables of one word are no further apart. */
const GAP_FRAMES = 8
/** A word has sounded for as long before it is made out: what began later is the next one, which nobody has made out. */
const MADE_OUT_MS = 200
/** Slow speech takes this long for a letter, and for a short word a while more; a digit is said as a word, and a letter of a script
 *  that is not written by its sounds as a syllable or two. Of 435 made-up answers and orders in seven voices, at 110 to 230 words a minute,
 *  none took longer, in a quiet room or in an office; "Yes," for "Yes, but not today." did each time (2026-12-30). */
const LETTER_MS = 100, WORD_MS = 400, SIGN_LETTERS = 4
/** Leave room for a whole short answer even if no frame cleared the bar. */
const SHORT_ANSWER_LETTERS = 10, LETTERS_PER_SECOND = 50
/** Speech behind the last word that is known to be over: more than the end of that word. */
export const AFTER_WORDS_MS = 400

/** [text] has far fewer words than can take [spokenMs] to say: some of them were not made out. */
export function isTooFew(text: string, spokenMs: number): boolean {
  return spokenMs > WORD_MS + LETTER_MS * lettersOf(text)
}
/** More letters than can be said in [mostMs], the most that somebody may have spoken: the recognizer filled silence, or a bang. A short yes still counts at zero. */
export function isTooMany(text: string, mostMs: number): boolean {
  return lettersOf(text) > SHORT_ANSWER_LETTERS + LETTERS_PER_SECOND * mostMs / 1000
}
/** How many letters it takes to write what is said in [text]: a digit or a sign is a word of its own. */
export function lettersOf(text: string): number {
  const letters = text.normalize('NFC').match(/\p{L}/gu) ?? [], signs = text.match(/[\p{N}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []
  return letters.length + SIGN_LETTERS * signs.length
}

/**
 * How loud one capture was: the peak and RMS of 16-bit little-endian mono PCM, in sample units (0..32768), the share of
 * its samples at full scale, per mille, whether the dial's own voice gate heard it, and whether it held speech.
 *
 * Numbers only, so a log can say whether a turn the transcriber answered with nothing was silence, noise or
 * speech without keeping a sample of the audio (OPENHARNES-18: every turn spoken while the dial followed a hidden
 * built-in harness came back empty, and nothing in the log said what the dial had actually recorded).
 *
 * The clip share is counted because the round dial's mic runs at the ES7210's top gain and loud speech saturates: a
 * peak of 32767 cannot tell one touched sample from a flat-topped clip, and this share, from hosts in the field, shows
 * whether a later firmware gain change worked.
 *
 * Summed piece by piece: a long recording is uploaded in segments while the person talks, so no single buffer holds
 * all of it.
 */
export class VoiceLevel {
  private peak = 0
  private squares = 0
  private samples = 0
  private clipped = 0
  // `heard` is the firmware's voice_gate_feed (devices/harness-device/firmware/main/voice_buffer.c), so the daemon and
  // the dial say by one rule whether the gate heard a recording: a 10 ms block is loud when its mean |sample| is over
  // 600, and the recording is heard once 320 ms of loud blocks run unbroken (2026-11-25: an empty transcript mixed a
  // press with nothing said with loud speech the transcriber returned empty). The block under way carries across add()
  // calls, as segments are cut at any sample.
  private readonly block: number
  private readonly needed: number
  private blockSum = 0
  private blockSamples = 0
  private loudSamples = 0
  private heard = false
  // `speech` parts from the gate, which wants 320 ms with no 10 ms dip under a fixed mean: short words, words between
  // pauses and a quiet voice miss it, and were dropped or never tried again (#6372). It asks half the run, of 20 ms
  // frames, over a bar the recording's own room sets, so it is judged in read(), once the room is known. Each whole
  // frame's RMS is kept, in order: a recording is at most 615 s at 16 kHz, about 30,750 numbers,
  // and twice that at the lowest rate, 8 kHz. The frame under way carries
  // across add() calls as the block does.
  private readonly frame: number
  private frameSquares = 0
  private frameSamples = 0
  private readonly frameRms: number[] = []
  /** The loudest of the seconds that are whole, and where the first one begins that is not. */
  private loudSoFar = 0
  private loudFrom = 0

  constructor(rate: number) {
    this.block = Math.floor(rate / 100)
    this.needed = Math.floor(rate * 320 / 1000)
    this.frame = Math.floor(rate / 50)
  }

  /** 16-bit LE mono; whole samples, but the last call may end in half a sample, which is ignored. */
  add(pcm: Buffer): void {
    const samples = Math.floor(pcm.length / 2)
    for (let i = 0; i < samples; i++) {
      const s = pcm.readInt16LE(i * 2)
      const a = Math.abs(s)
      if (a > this.peak) this.peak = a
      this.squares += s * s
      this.frameSquares += s * s
      if (++this.frameSamples === this.frame) this.endFrame()
      if (s >= 32767 || s <= -32768) this.clipped++
      if (!this.heard) this.gate(a)
    }
    this.samples += samples
  }

  /** [clip] is per mille, to two decimals. [loud]: how loud the voice in it was, however long nobody spoke before or after. [spoken]: for
   *  how many ms somebody spoke in it. */
  read(): { peak: number; rms: number; clip: number; heard: boolean; speech: boolean; loud: number; spoken: number } {
    if (this.samples === 0) return { peak: 0, rms: 0, clip: 0, heard: false, speech: false, loud: 0, spoken: 0 }
    return {
      peak: this.peak,
      rms: Math.round(Math.sqrt(this.squares / this.samples)),
      clip: Math.round(this.clipped * 100_000 / this.samples) / 100,
      heard: this.heard,
      speech: this.heard || this.spoke(),
      loud: Math.round(this.loudest()),
      spoken: this.spokenFrom(0),
    }
  }

  /** For how many ms somebody spoke, from [fromMs] on, and behind the word that was made out as the sound was at [wordMs]. */
  spokenFrom(fromMs: number, wordMs?: number): number { return this.over(this.spokenBar(), fromMs, wordMs) }

  /** Whether any of it from [fromMs] to [toMs] was at least half as loud as the loudest voice in it: whoever speaks to the Pro is near it, and others in the room are not. */
  isNear(fromMs: number, toMs = Infinity): boolean { return this.over(NEAR_OF_VOICE * this.loudest(), fromMs, undefined, toMs) > 0 }
  /** As [isNear], and it began then: a word is told while its end still sounds, and that end is none of the next one. */
  isNearAnew(fromMs: number): boolean {
    const near = NEAR_OF_VOICE * this.loudest(), from = Math.max(0, Math.ceil(fromMs / 20))
    let at = from, before = from
    while (this.frameRms[before - 1]! > near) before--
    // What began just before that is the next one already.
    if ((from - before) * 20 >= MADE_OUT_MS) while (at < from + ENDS_FRAMES && this.frameRms[at]! > near) at++
    return this.isNear(at * 20)
  }

  /** What was made out between [fromMs] and [toMs], with nobody near in it, follows the last near voice in one breath: a voice drops at the end of a sentence, and it is still theirs. */
  isOneBreath(fromMs: number, toMs: number): boolean {
    const near = NEAR_OF_VOICE * this.loudest(), low = this.lowBar(), end = Math.min(this.frameRms.length, Math.floor(toMs / 20))
    let last = end - 1
    while (last >= 0 && !(this.frameRms[last]! > near && this.frameRms[last - 1]! > near && this.frameRms[last - 2]! > near)) last--
    if (last < 0 || fromMs > last * 20 + DROPS_MS) return false
    let upTo = last, sounds = 0, beyond = 0
    for (let i = last + 1; i < end; i++) {
      if (!(this.frameRms[i]! > low && (this.frameRms[i - 1]! > low || this.frameRms[i + 1]! > low))) continue
      if ((i - upTo) * 20 > BREATH_MS) beyond += 20
      else { upTo = i; sounds += 20 }
    }
    return sounds >= TAIL_MS ? upTo * 20 > fromMs : beyond < TAIL_MS && toMs - last * 20 <= SOFT_MS
  }

  /** What was made out until [toMs], before anybody near had spoken, goes on into that near voice with no more than a breath between: a voice begins softly, and it is theirs already. */
  runsIn(toMs: number): boolean {
    const near = NEAR_OF_VOICE * this.loudest(), low = this.lowBar(), first = this.frameRms.findIndex((rms, i) => rms > near && this.frameRms[i + 1]! > near && this.frameRms[i + 2]! > near)
    let from = first
    for (let i = first - 1; i >= 0 && (from - i) * 20 <= BREATH_MS; i--) if (this.frameRms[i]! > low && (this.frameRms[i - 1]! > low || this.frameRms[i + 1]! > low)) from = i
    return first >= 0 && from * 20 < toMs
  }

  /** How much of what sounds between [fromMs] and [toMs] is behind the last near voice in it, from 0 to 1: of words that were told at once as much was said there.
   *  [isPause]: no voice was heard for longer than a breath in between. One that drops under the room is not told from that, so something has to sound behind it. */
  behindNear(fromMs: number, toMs: number): { share: number; isPause: boolean } {
    const near = NEAR_OF_VOICE * this.loudest(), low = this.lowBar(), from = Math.max(0, Math.ceil(fromMs / 20)), end = Math.min(this.frameRms.length, Math.floor(toMs / 20))
    const sounds = (i: number): boolean => this.frameRms[i]! > low && (this.frameRms[i - 1]! > low || this.frameRms[i + 1]! > low)
    let last = end - 1
    while (last >= from && !(this.frameRms[last]! > near && this.frameRms[last - 1]! > near && this.frameRms[last - 2]! > near)) last--
    if (last < from) return { share: 0, isPause: false }
    let before = 0, behind = 0, next = end
    for (let i = from; i < end; i++) {
      if (!sounds(i)) continue
      if (i <= last) before++
      else { behind++; next = Math.min(next, i) }
    }
    if (behind * 20 < TAIL_MS) return { share: 0, isPause: false }
    return { share: behind / (before + behind), isPause: (next - last) * 20 > BREATH_MS }
  }

  /** The most ms that somebody may have spoken in it, from [fromMs] to [toMs]: all that stands over the room, be it ever so low, and all that is loud beside its loudest. A voice below 300 has
   *  nothing of the one, and one in a loud room, or with no quiet around it, nothing of the other: of true sentences 95 % and 60 % were taken for nothing (2026-12-30). */
  mayHaveSpoken(fromMs = 0, toMs = Infinity): number { return this.over(this.lowBar(), fromMs, undefined, toMs) }

  /** Nothing stood over the room from [fromMs] on, be it ever so low: a voice that has turned away is far below the one before it. */
  isStillFrom(fromMs: number): boolean { return this.over(OVER_ROOM * this.room(), fromMs) === 0 }

  private over(bar: number, fromMs: number, wordMs?: number, toMs = Infinity): number {
    if (wordMs !== undefined) fromMs = Math.max(fromMs, this.wordEndMs(wordMs, bar))
    const end = Math.min(this.frameRms.length, Math.floor(toMs / 20))
    let frames = 0, run = 0
    for (let i = Math.max(0, Math.ceil(fromMs / 20)); i <= end; i++) {
      if (i < end && this.frameRms[i]! > bar) run++
      else {
        if (run >= SPOKEN_FRAMES) frames += run
        run = 0
      }
    }
    return frames * 20
  }

  /** A word that was made out as the sound was at [ms] may still sound then: where it ends. 0 where there is none. */
  private wordEndMs(ms: number, bar: number): number {
    const isLoud = (i: number) => (this.frameRms[i] ?? 0) > bar
    let last = Math.min(Math.ceil((ms - MADE_OUT_MS) / 20), this.frameRms.length - 1)
    while (last >= 0 && !isLoud(last)) last--
    for (let i = last + 1; last >= 0 && i <= last + GAP_FRAMES; i++) if (isLoud(i)) last = i
    return (last + 1) * 20
  }

  private lowBar(): number { return Math.min(OVER_ROOM * this.room(), Math.max(SPEECH_RMS, SPOKEN_OF_VOICE * this.loudest())) }
  private spokenBar(): number { return Math.max(SPEECH_RMS, SPOKEN_OVER_ROOM * this.room(), SPOKEN_OF_VOICE * this.loudest()) }

  // Both are asked for about once a second while somebody speaks to Chief: a typed array sorts its numbers with no call for each two.
  private room(): number { return Float64Array.from(this.frameRms).sort()[Math.floor(ROOM_SHARE * this.frameRms.length)] ?? 0 }

  private loudest(): number {
    const loudIn = (from: number) => Float64Array.from(this.frameRms.slice(from, from + SECOND_FRAMES)).sort().at(-LOUD_FRAMES) ?? 0
    for (; this.loudFrom + SECOND_FRAMES <= this.frameRms.length; this.loudFrom += STEP_FRAMES) this.loudSoFar = Math.max(this.loudSoFar, loudIn(this.loudFrom))
    let most = this.loudSoFar
    for (let from = this.loudFrom; from < this.frameRms.length; from += STEP_FRAMES) most = Math.max(most, loudIn(from))
    return most
  }

  private endFrame(): void {
    this.frameRms.push(Math.sqrt(this.frameSquares / this.frame))
    this.frameSquares = 0
    this.frameSamples = 0
  }

  private spoke(): boolean {
    const bar = Math.max(SPEECH_RMS, OVER_ROOM * this.room())
    let run = 0
    return this.frameRms.some(rms => (run = rms > bar ? run + 1 : 0) >= SPEECH_FRAMES)
  }

  private gate(a: number): void {
    this.blockSum += a
    if (++this.blockSamples < this.block) return
    // The firmware's integer mean.
    if (Math.floor(this.blockSum / this.block) > 600) this.loudSamples += this.block
    else this.loudSamples = 0
    if (this.loudSamples >= this.needed) this.heard = true
    this.blockSum = 0
    this.blockSamples = 0
  }
}
