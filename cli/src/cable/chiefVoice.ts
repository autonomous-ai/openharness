/**
 * Whether Chief has a voice (devices/harness-pro/docs/chief.md, `out`). A clip says it: one that is refused, or two running that
 * fail with nobody cutting them off. On 2026-12-29 the relay refused every request for hours, and the Pro looked alive all the
 * while. Out, it is tried with one short word, soon at first and then every half minute, and at once when they touch the Pro.
 */
import type { VoiceAccess } from '../chief/types.js'
import { errorKind } from '../lib/log.js'

/** Not let in, whoever says so: waiting for a second one would only be a second silence. */
const REFUSED: ReadonlySet<unknown> = new Set(['HTTP_401', 'HTTP_403', 'COMPUTER_SESSION_REQUIRED'])
const RUNNING = 2
const TRY_MS = [5_000, 10_000, 20_000, 30_000]
const TRY_WAIT_MS = 10_000
/** A few letters of the day's speech. */
const TRY_TEXT = 'Okay.'

export interface VoiceWatchDeps {
  /** The voice service, null when this computer has none: it has said why. */
  voice(): Promise<VoiceAccess | null>
  /** It is out, or back. */
  changed(isOut: boolean): void
  /** A Pro is there to speak on. */
  wanted(): boolean
  log(line: string): void
}

export class VoiceWatch {
  private failed = 0
  private outAt: number | undefined
  private tries = 0
  private next: NodeJS.Timeout | undefined
  private trying: Promise<void> | undefined
  private isStopped = false

  constructor(private readonly deps: VoiceWatchDeps) {}

  /** Chief's voice, each clip of it watched. */
  async access(): Promise<VoiceAccess | null> {
    const voice = await this.deps.voice()
    if (!voice) this.goes('none on this computer')
    return voice && { speak: (text, signal) => this.speak(voice, text, signal) }
  }

  private async *speak(voice: VoiceAccess, text: string, signal: AbortSignal): AsyncGenerator<Buffer> {
    try {
      yield* voice.speak(text, signal)
    } catch (error) {
      // Cut off by them: that says nothing of the voice. One that stops in the middle is ended with an error of ours.
      const isCut = signal.aborted && (signal.reason as Error | undefined)?.name === 'AbortError'
      if (!isCut && (REFUSED.has((error as { code?: unknown }).code) || ++this.failed >= RUNNING)) this.goes(errorKind(error))
      throw error
    }
    this.comes()
  }

  private goes(why: string): void {
    if (this.outAt !== undefined || this.isStopped) return
    this.outAt = performance.now()
    this.tries = 0
    this.deps.log(`[chief] voice out · ${why}`)
    this.deps.changed(true)
    this.wait()
  }

  private comes(): void {
    this.failed = 0
    if (this.outAt === undefined) return
    this.deps.log(`[chief] voice back · out for ${Math.round((performance.now() - this.outAt) / 1_000)}s`)
    this.outAt = undefined
    clearTimeout(this.next)
    this.deps.changed(false)
  }

  private wait(): void {
    clearTimeout(this.next)
    if (!this.isStopped) this.next = setTimeout(() => void this.look(), TRY_MS[Math.min(this.tries++, TRY_MS.length - 1)]).unref()
  }

  /** Tries it now, where it is out: with no Pro there it waits for one. Resolves once that is known, never rejects. */
  async look(): Promise<void> {
    if (this.outAt === undefined || !this.deps.wanted()) return
    clearTimeout(this.next)
    await (this.trying ??= this.try().catch(() => this.wait()).finally(() => { this.trying = undefined }))
  }

  private async try(): Promise<void> {
    const voice = await this.deps.voice()
    if (!voice) return this.wait()
    for await (const _ of voice.speak(TRY_TEXT, AbortSignal.timeout(TRY_WAIT_MS))) { /* It speaks. */ }
    this.comes()
  }

  stop(): void {
    this.isStopped = true
    clearTimeout(this.next)
  }
}
