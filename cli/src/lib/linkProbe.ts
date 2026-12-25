/**
 * Asks a silent peer link whether it is still there (#6191).
 *
 * A link whose TURN allocation had gone was noticed only by ICE, about 30 s later, and every ask meanwhile went
 * into it. Silence alone says nothing: an idle terminal sends nothing and is asked nothing. So after
 * LINK_PROBE_AFTER_MS with no byte in, one small probe goes out for the peer to send straight back, and a link
 * that brings neither that nor anything else within LINK_PROBE_WAIT_MS is quiet: at most 9 s after its last byte.
 * Any byte in counts as life, so a link that carries bytes is sent none.
 *
 * One timer, armed again when it fires or a probe is answered: nothing here runs per byte but one clock read.
 */
import { sleptFor } from './sleepAware.js'

export const LINK_PROBE_AFTER_MS = 3_000
export const LINK_PROBE_WAIT_MS = 6_000

export interface LinkProbeDeps {
  /** Puts one probe on the link. */
  send: () => void
  /** A probe went out. */
  onProbe?: () => void
  /** The probe that went out at `probedAt` brought nothing back, and nothing else came in either. What is done
   *  about it is the owner's: this goes on asking for as long as it runs. */
  onQuiet: (probedAt: number) => void
  /** The two waits, for a test that cannot wait seconds. */
  times?: LinkProbeTimes
}

export interface LinkProbeTimes { afterMs: number; waitMs: number }

export class LinkProbe {
  private watching = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private armedAt = 0
  private armedFor = 0
  private heardAt = 0
  /** When the probe not yet answered went out. */
  private probedAt: number | null = null

  private readonly afterMs: number
  private readonly waitMs: number

  constructor(private readonly deps: LinkProbeDeps) {
    this.afterMs = deps.times?.afterMs ?? LINK_PROBE_AFTER_MS
    this.waitMs = deps.times?.waitMs ?? LINK_PROBE_WAIT_MS
  }

  get running(): boolean { return this.watching }

  start(): void {
    if (this.watching) return
    this.watching = true
    // The silence before anyone watched is not this link's.
    this.heardAt = Date.now()
    this.probedAt = null
    this.arm(this.afterMs)
  }

  stop(): void {
    this.watching = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.probedAt = null
  }

  /** A byte came in on the link. */
  heard(): void {
    this.heardAt = Date.now()
    if (this.probedAt === null) return
    // The probe is answered: the next one is due 3 s after this byte, not when the wait for it would have ended.
    this.probedAt = null
    if (this.timer) clearTimeout(this.timer)
    this.arm(this.afterMs)
  }

  private arm(ms: number): void {
    this.armedAt = Date.now()
    this.armedFor = ms
    this.timer = setTimeout(() => this.fire(), ms)
    this.timer.unref?.()
  }

  private fire(): void {
    this.timer = null
    const at = Date.now()
    // Node's clocks count through a sleep, so a timer set before the lid closed fires on the first turn after
    // the wake with the whole sleep as "silence" (sleepAware.ts). That is not the peer's: ask once, afresh.
    if (sleptFor(at - this.armedAt, Math.max(this.armedFor, 1_000)) > 0) { this.probe(); return }
    if (this.probedAt !== null) {
      const probedAt = this.probedAt
      this.probedAt = null
      this.deps.onQuiet(probedAt)
      // Left where it is (not stopped, nor started anew): asked again at once.
      if (this.watching && this.timer === null) this.probe()
      return
    }
    const silence = at - this.heardAt
    if (silence >= this.afterMs) this.probe()
    else this.arm(this.afterMs - silence)
  }

  private probe(): void {
    this.probedAt = Date.now()
    this.deps.onProbe?.()
    this.deps.send()
    this.arm(this.waitMs)
  }
}
