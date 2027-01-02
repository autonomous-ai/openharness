/**
 * What is said to Chief on a dial whose language is Vietnamese, heard by two streams at once, one for Vietnamese and one for English. People change
 * between the two from one sentence to the next, and a stream is opened for one language and keeps it: of 21 English clips it had no word of 9
 * in Vietnamese and wrong ones of others, and in English words of every one (nova-3, 2026-12-31).
 *
 * The dial's own language comes first: the other one's words are taken only where its own has none in the end, or some that are no
 * Vietnamese. So a Vietnamese sentence is never the worse for it, whatever an English ear makes of one.
 */
import { isTooFew, lettersOf } from './voiceLevel.js'
import type { RecordingLevel, SegmentCounts, SegmentTimer, VoiceRecording, VoiceSoFar } from './voiceSegments.js'
import type { VoiceStream } from './voiceStream.js'

/** A syllable of Vietnamese with no mark on it: one that ends in c, ch, p or t always has one. */
const PLAIN = /^(?:ngh|ng|nh|gh|gi|kh|ph|th|tr|ch|qu|[bcdghklmnprstvx])?[iuoy]?[aeiouy]{1,2}(?:ng|nh|m|n)?$/
const isMarked = (word: string): boolean => /[đ\p{M}]/u.test(word.normalize('NFD'))
/** Words of every day that have no mark either, and are none in English: "Ok anh." is Vietnamese, and so is "Check mail cho anh." */
const EVERYDAY = new Set('anh em ba cao cau chay chia cho ghi giao hai khi khoan khuya lui nay ngay nghe nghi ngon ngoan nha nhanh nhau nhe quay quen sai sao sau tay thay thi tinh tranh trong tuy xanh xem xin xoay xong'.split(' '))
/** Beside a marked one so many words in the other language say nothing: "Web bakery sao rồi?" is Vietnamese. Beside one of every day a single one does, as it can be a name: "Ask Anh about it." */
const OTHERS_FOR_ONE = 3

/** [text] is Vietnamese, as a recognizer for it writes that: what it makes of English has hardly a mark, and words that are no syllable. [names]: words that are said in both. */
export function isVietnamese(text: string, names: ReadonlySet<string> = new Set()): boolean {
  const words = text.normalize('NFC').toLowerCase().match(/\p{L}+/gu) ?? [], marked = words.filter(isMarked).length, everyday = words.filter((word) => EVERYDAY.has(word)).length
  const others = words.filter((word) => !isMarked(word) && !PLAIN.test(word) && !names.has(word)).length
  return words.length > 0 && others <= OTHERS_FOR_ONE * marked + everyday
}

/** How long the other stream's last words are waited for behind the first's: both are asked for them at once, and have them in a third of a second. */
export const OTHER_MS = 1_000

export class VoiceEars implements VoiceRecording {
  private readonly own: VoiceStream
  private readonly other: VoiceStream
  private readonly names: ReadonlySet<string>
  private readonly timer: SegmentTimer
  private readonly more: () => void
  private readonly log: (line: string) => void
  /** They paused, and by when it would be its own is sure of nothing, of far too little, or of what is no Vietnamese. */
  private isMissed = false
  /** Whose words they are, once it is over. */
  private taken?: VoiceStream

  constructor(options: { own: VoiceStream; other: VoiceStream; /** What both may hold (voiceTerms.ts). */ terms: readonly string[]; timer: SegmentTimer;
    /** Told as `soFar` may have more. */ more: () => void; log(line: string): void }) {
    this.own = options.own
    this.other = options.other
    this.names = new Set(options.terms.flatMap((term) => term.normalize('NFC').toLowerCase().match(/\p{L}+/gu) ?? []))
    this.timer = options.timer
    this.more = options.more
    this.log = options.log
  }

  /** The other one failing is nothing to wait for. */
  get waits(): boolean { return this.own.waits }

  push(chunk: Buffer): void {
    this.own.push(chunk)
    // One that broke off would send all of it to today's path too.
    if (this.other.waits) this.other.push(chunk)
    else this.other.abort()
  }

  async finish(isVoice = false): Promise<string> {
    const others = this.other.waits ? this.other.finish(isVoice).catch(() => '') : Promise.resolve('')
    const own = await this.own.finish(isVoice)
    let wait: unknown
    const other = isVietnamese(own, this.names) ? '' : await Promise.race([others, new Promise<string>((resolve) => { wait = this.timer.set(() => resolve(''), OTHER_MS) })])
    if (wait !== undefined) this.timer.clear(wait)
    this.taken = lettersOf(other) > lettersOf(own) ? this.other : this.own
    if (this.taken === this.own) this.other.abort()
    this.log(`cable: voice ears · own=${own.length} other=${other.length} taken=${this.taken === this.own ? 'own' : 'other'}`)
    return this.taken === this.own ? own : other
  }

  abort(): void {
    this.own.abort()
    this.other.abort()
  }

  /** Whose words they are as it stands: its own but where it missed them. Not sooner: the first word of a Vietnamese sentence often shows in the other one first. Of English its
   *  own shows a word like "Hào", which it takes back in the end: until then one that is far too little for what was said counts for none, where the other one's words are enough. */
  private get ear(): VoiceStream {
    if (this.taken) return this.taken
    const own = this.own.soFar(), other = this.other.soFar()
    if (!this.isMissed || !own || !other || lettersOf(other.text) <= lettersOf(own.text)) return this.own
    const isFew = (text: string) => isTooFew(text, this.own.spokenFrom(0))
    return !isVietnamese(own.text, this.names) || (isFew(own.text) && !isFew(other.text)) ? this.other : this.own
  }

  get isOther(): boolean { return this.ear === this.other }

  /** Before the end the other one's are for thinking about them ahead, as its own has the say; and so are its own that are no Vietnamese, as the other one may have the right ones. */
  soFar(): VoiceSoFar | undefined {
    const { ear } = this, words = ear.soFar()
    if (!words) return words
    if (ear === this.other) return { ...words, isOther: true, isFinal: false }
    return this.taken || !this.other.waits || isVietnamese(words.text, this.names) ? words : { ...words, isFinal: false }
  }

  spokenAfter(): number { return this.ear.spokenAfter() }
  unsure(): string[] { return this.ear.unsure() }

  /** A third transcriber is asked only for what both have missed. */
  paused(): void {
    this.own.paused(() => {
      this.isMissed = !this.own.isSure() || !isVietnamese(this.own.soFar()?.text ?? '', this.names)
      if (this.isMissed) this.more()
      return this.other.isSure()
    })
  }

  wentOn(): void {
    this.isMissed = false
    this.own.wentOn()
  }

  again(ms: number, isTooFew?: boolean): ReturnType<VoiceStream['again']> { return this.own.again(ms, isTooFew) }

  // Both have the same sound.
  level(): RecordingLevel { return this.own.level() }
  spokenFrom(fromMs: number, wordMs?: number): number { return this.own.spokenFrom(fromMs, wordMs) }
  mayHaveSpoken(fromMs?: number, toMs?: number): number { return this.own.mayHaveSpoken(fromMs, toMs) }
  counts(): SegmentCounts { return this.own.counts() }
  speaks(wordMs: number): boolean { return this.own.speaks(wordMs) }
  isNear(fromMs: number, toMs?: number): boolean { return this.own.isNear(fromMs, toMs) }
  isNearAnew(fromMs: number): boolean { return this.own.isNearAnew(fromMs) }
  isOneBreath(fromMs: number, toMs: number): boolean { return this.own.isOneBreath(fromMs, toMs) }
  runsIn(toMs: number): boolean { return this.own.runsIn(toMs) }
  behindNear(fromMs: number, toMs: number): { share: number; isPause: boolean } { return this.own.behindNear(fromMs, toMs) }
}
