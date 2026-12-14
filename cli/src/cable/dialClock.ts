/** The dial's wall clock: the computer's time, its offset from UTC and its hour cycle, for a dial that says `clock`. No
 *  board shows the time: the Pro's Pets take the date for their holiday look (#5141), the round dial takes it for its
 *  seasonal look (#5142), and the Max takes the frame and ignores it. */
// A type, not an interface: only a type is a frame the session's send takes, with its index signature.
export type ClockFrame = { t: 'clock'; epochS: number; offsetMin: number; h24: boolean }

/** The dial's clock drifts between frames, and a frame every ten minutes corrects it long before the drift could put
 *  its date wrong. */
export const CLOCK_EVERY_MS = 600_000

export function clockFrame(nowMs: number, offsetMin: number, h24: boolean): ClockFrame {
  return { t: 'clock', epochS: Math.floor(nowMs / 1_000), offsetMin, h24 }
}

/** Minutes east of UTC at that moment, so a daylight-saving change is the offset of its own moment. Subtracted from 0,
 *  not negated: negating UTC's 0 gives -0, which JSON writes as 0 and a strict comparison tells from it. */
export function localOffsetMin(atMs: number): number {
  return 0 - new Date(atMs).getTimezoneOffset()
}

/** Whether the computer's locale writes 24-hour time. The `hour` option is required: without it `resolvedOptions()`
 *  leaves out `hourCycle`. */
export function hour24(): boolean {
  const cycle = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle
  return cycle === 'h23' || cycle === 'h24'
}
