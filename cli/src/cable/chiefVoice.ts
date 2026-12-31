/**
 * Whether Chief has a voice (devices/harness-pro/docs/chief.md, `out`). On 2026-12-29 the relay refused every request for hours, and
 * the Pro looked alive all the while. A clip that fails is looked into at once with one plain word. That fails too: Chief is out, and
 * the word is tried again, soon at first and then every half minute, and at once when they touch the Pro. It is spoken: the clip is
 * said once more, or it was that text alone, which some filter refuses. No code tells the two apart: a key that the relay refuses is
 * the server's 502 behind the sign-in.
 */
import type { VoiceAccess } from '../chief/types.js'
import { VoiceFailed } from '../chief/voiceFailed.js'
import { errorKind } from '../lib/log.js'

const TRY_MS = [5_000, 10_000, 20_000, 30_000]
const TRY_WAIT_MS = 10_000
/** Without a sound for so long it is asked a second time beside the first: 58 clips of 59 had theirs within 0.8 s, and one after 3.2 s (2026-12-31). */
const SLOW_MS = 1_000
/** At a touch, where the day is used up. */
const TOUCH_MS = 60_000
/** A few letters of the day's speech. */
const PLAIN = 'Okay.'

export interface VoiceWatchDeps {
  /** The voice service, null when this computer has none: it has said why. */
  voice(): Promise<VoiceAccess | null>
  /** It is out, or back. [until]: used up for the day, and new then. */
  changed(isOut: boolean, until?: number): void
  /** A Pro is there to speak on. */
  wanted(): boolean
  log(line: string): void
}

export class VoiceWatch {
  private outAt: number | undefined
  private last: VoiceAccess | null = null
  /** The day's allowance is used up until then: nothing is asked for, but at a touch, as it may be raised meanwhile. */
  private until = 0
  private lookedAt = -Infinity
  /** What it is tried by. A used-up day still has room for one word where a sentence is refused, so then it is what was refused. */
  private trial = PLAIN
  private tries = 0
  private next: NodeJS.Timeout | undefined
  private looking: Promise<void> | undefined
  private isStopped = false
  /** So many clips are asked for now. */
  private open = 0

  constructor(private readonly deps: VoiceWatchDeps) {}

  /** Chief's voice, each clip of it watched. */
  async access(): Promise<VoiceAccess | null> {
    const voice = await this.deps.voice()
    if (!voice) this.goes('none on this computer')
    this.last = voice
    return voice && { speak: (text, signal, its) => this.speak(voice, text, signal, its) }
  }

  /** The way to it is opened as it was asked last, as something may be said within seconds. Whether there is a voice is not looked into: nobody waits for one yet, and a talk does not end for that. */
  async opens(): Promise<void> { if (this.outAt === undefined) await this.last?.opens?.() }

  private async *speak(voice: VoiceAccess, text: string, signal: AbortSignal, its?: string): AsyncGenerator<Buffer> {
    if (Date.now() < this.until) throw new VoiceFailed('used up for today', 'USED_UP', this.until)
    let hasBegun = false
    try {
      for await (const part of this.sooner(voice, text, signal, its)) {
        hasBegun = true
        yield part
      }
      return this.comes()
    } catch (error) {
      // Cut off by them: that says nothing of the voice. One that stops in the middle is ended with an error of ours.
      if (signal.aborted && (signal.reason as Error | undefined)?.name === 'AbortError') throw error
      const speaks = this.isUsedUp(error, text) ? Promise.resolve(this.goes(errorKind(error))) : this.speaks().then((does) => {
        if (!does) this.goes(errorKind(error))
        return does
      })
      // Before it is given up: the light thinks still, and what it says next is said to that.
      if (hasBegun || signal.aborted || !await speaks) throw error
    }
    yield* voice.speak(text, signal, its)
  }

  /** [text] as [voice] says it. Slow to its first sound, it is asked once more: the one that begins sooner is heard, and the other is stopped. Not beside
   *  another clip: the service speaks four at once for one person, and the next one would be refused. */
  private async *sooner(voice: VoiceAccess, text: string, signal: AbortSignal, its?: string): AsyncGenerator<Buffer> {
    const asks = () => {
      const over = new AbortController(), sound = voice.speak(text, AbortSignal.any([signal, over.signal]), its)[Symbol.asyncIterator]()
      return { sound, first: sound.next(), stop: () => {
        over.abort()
        void sound.return?.().catch(() => {})
      } }
    }
    const one = asks(), ways = [one]
    let heard = one, timer: NodeJS.Timeout | undefined
    this.open++
    try {
      const isSlow = await Promise.race([one.first.then(() => false), new Promise<boolean>((done) => { timer = setTimeout(done, SLOW_MS, true) })])
      if (isSlow && !signal.aborted && this.open === 1) {
        const two = asks()
        ways.push(two)
        heard = await Promise.any(ways.map((way) => way.first.then(({ done }) => done ? Promise.reject(new Error('no sound')) : way))).catch(() => one)
        for (const way of ways) if (way !== heard) way.stop()
        this.deps.log(`[chief] voice slow to its first sound · asked again · the ${heard === one ? 'first' : 'second'} was sooner`)
      }
      for (let part = await heard.first; !part.done; part = await heard.sound.next()) yield part.value
    } finally {
      this.open--
      clearTimeout(timer)
      for (const way of ways) way.stop()
    }
  }

  /** Whether one plain word is spoken now, or what was refused as the day was used up. */
  private async speaks(): Promise<boolean> {
    try {
      const voice = await this.deps.voice()
      if (!voice) return false
      for await (const _ of voice.speak(this.trial, AbortSignal.timeout(TRY_WAIT_MS))) { /* It speaks. */ }
      return true
    } catch (error) {
      this.isUsedUp(error, this.trial)
      return false
    }
  }

  private isUsedUp(error: unknown, text: string): boolean {
    const until = (error instanceof VoiceFailed && error.until) || 0
    // A try that did not reach it says nothing of the day.
    if (!until && Date.now() < this.until) return true
    const isNews = this.outAt !== undefined && until !== this.until
    this.until = until
    this.trial = until ? text : PLAIN
    // Out for another reason than before: that is told, and tried as that asks for.
    if (isNews) {
      this.deps.changed(true, until || undefined)
      if (!this.looking) this.wait()
    }
    return until > 0
  }

  private goes(why: string): false {
    if (this.outAt !== undefined || this.isStopped) return false
    this.outAt = performance.now()
    this.tries = 0
    this.deps.log(`[chief] voice out · ${why}`)
    this.deps.changed(true, this.until || undefined)
    this.wait()
    return false
  }

  private comes(): void {
    if (this.outAt === undefined) return
    this.deps.log(`[chief] voice back · out for ${Math.round((performance.now() - this.outAt) / 1_000)}s`)
    this.outAt = undefined
    this.until = 0
    this.trial = PLAIN
    clearTimeout(this.next)
    this.deps.changed(false)
  }

  private wait(): void {
    clearTimeout(this.next)
    if (!this.isStopped) this.next = setTimeout(() => void this.look(), Math.max(this.until - Date.now(), TRY_MS[Math.min(this.tries++, TRY_MS.length - 1)]!)).unref()
  }

  /** Tries it now, where it is out: with no Pro there it waits for one. Resolves once that is known, never rejects. */
  async look(): Promise<void> {
    const now = Date.now()
    if (this.outAt === undefined || (now < this.until && now - this.lookedAt < TOUCH_MS) || !this.deps.wanted()) return
    this.lookedAt = now
    clearTimeout(this.next)
    await (this.looking ??= this.speaks().then((does) => does ? this.comes() : this.wait()).finally(() => { this.looking = undefined }))
  }

  stop(): void {
    this.isStopped = true
    clearTimeout(this.next)
  }
}
