/**
 * Tier A's dial, whichever device it is: the round's LoopbackDial or the Harness Pro's ProSimDial. The World drives it
 * through this one shape and reads what it heard and showed (docs/plans/2026-12-07-pro-app-eval-design.md, "Tier A, Pro").
 */
import type { CableFleetOptions } from '../../../cable/cableFleet.js'
import type { Seen } from '../types.js'

export interface TierADial {
  /** The fleet finds and opens the dial through these, so it reads nothing of the host's own ports. */
  readonly cable: Partial<CableFleetOptions>
  /** What the daemon wrote to the dial, at the virtual time it came. */
  readonly frames: Seen['frames']
  /** What the glass showed, each time it changed. */
  readonly faces: Seen['faces']
  /** What the dial wrote to the daemon, at the virtual time it went. */
  readonly sent: NonNullable<Seen['sent']>
  /** Welcomed since the port last opened. */
  readonly welcomed: boolean
  /** Writes to the dial not answered yet: the World's inFlight adds them. */
  pending(): number
  tap(agentId: string): void | Promise<void>
  swipe(agentId: string): void | Promise<void>
  stroke(): void | Promise<void>
  voice(pcm: Buffer[]): void | Promise<void>
  pick(app: string): void | Promise<void>
  /** The Pro's Home, from wherever it is; the round has none and throws. */
  home(): void | Promise<void>
  /** The next `count` frames of kind `t` the daemon writes never reach the dial, nor `frames`: it never heard them. */
  lose(t: string, count: number): void
  /** The kinds a `lose` step named whose frames have not all come yet. */
  unlost(): string[]
  unplug(): void | Promise<void>
  replug(): void | Promise<void>
  close(): Promise<void>
}

/** The frames a `lose` step drops, each kind's count still to go. */
export class LostFrames {
  private readonly left = new Map<string, number>()

  lose(t: string, count: number): void {
    // A count of 0 would lose nothing, a step that tests nothing; a negative or fractional one (or NaN) never counts down
    // to 0, so every frame of its kind would be lost for the rest of the run.
    if (!Number.isInteger(count) || count < 1) throw new Error(`lose ${t}: count ${count} is not a whole number from 1`)
    this.left.set(t, (this.left.get(t) ?? 0) + count)
  }

  /** Whether the frame is one to drop, counted as dropped. */
  drops(message: Record<string, unknown>): boolean {
    const left = typeof message.t === 'string' ? this.left.get(message.t) ?? 0 : 0
    if (left === 0) return false
    this.left.set(message.t as string, left - 1)
    return true
  }

  unlost(): string[] {
    return [...this.left].filter(([, left]) => left > 0).map(([t]) => t)
  }
}
