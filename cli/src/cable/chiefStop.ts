/**
 * A turn stopped for the person by Chief (devices/harness-pro/docs/chief.md, `chiefSend` `stops`), as a press of Stop on a dial stops it. A busy agent takes words only as its turn ends,
 * so "Stop!" behind a delete came once it was through (2027-01-02). It is said to have stopped only where its own screen shows it at rest.
 */
import type { Seen } from './chiefHeld.js'

/** `over`: its screen shows it at rest. `on`: the Stop failed, and it is at work still. Neither: nothing was to be stopped, or nobody knows. [inApp]: it runs in that app, '' where nobody knows which, and nothing stops it there. */
export interface Stopped { stop?: 'over' | 'on'; inApp?: string }
/** How long an app's name is at most. */
const APP_MAX = 40
/** What a computer says of it, as far as it can be told. */
export const stoppedOf = ({ stop, inApp }: { stop?: unknown; inApp?: unknown }): Stopped =>
  ({ ...((stop === 'over' || stop === 'on') && { stop }), ...(typeof inApp === 'string' && inApp.length <= APP_MAX && { inApp }) })

/** An engine may go on at once with a message that waited behind the turn: that one is stopped too. */
const PRESSES = 2
/** A stopped turn is off the screen within half a second. With both presses the answer comes well before the other computer's time is up (chiefAnswer.ts WITHIN_MS). */
const REST_MS = 2_000
const LOOK_MS = 250
/** The core holds a Stop for 5 seconds at most. A computer whose Harness never answers one has the words wait no longer. */
const PRESS_MS = 8_000

export async function stopTurn({ look, press }: {
  /** What it does, by its own screen. Undefined while that cannot be asked. */
  look(): Promise<Seen | undefined>
  /** The product's own Stop. False when it failed, also where it could not read the screen. */
  press(): Promise<boolean>
}): Promise<Stopped['stop']> {
  const isAtRest = (seen: Seen | undefined): boolean => seen?.state === 'rests' || seen?.state === 'draft'
  let seen = await look()
  // At a question of its own the key would close that, and on a screen that nobody can read there may be one.
  const isAtWork = (): boolean => seen?.state === 'working' && !seen.isUnread
  if (!isAtWork()) return undefined
  for (let n = 0; n < PRESSES; n++) {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), PRESS_MS) })
    const isPressed = await Promise.race([press().catch(() => undefined), late]).finally(() => clearTimeout(timer))
    for (const until = Date.now() + (isPressed ? REST_MS : 0); ;) {
      seen = await look()
      if (isAtRest(seen)) return 'over'
      if (seen && seen.state !== 'working') return undefined
      if (Date.now() >= until) break
      await new Promise((again) => { setTimeout(again, LOOK_MS) })
    }
    if (isPressed === undefined || !isAtWork()) return undefined
    if (!isPressed) return 'on'
  }
  return undefined
}
