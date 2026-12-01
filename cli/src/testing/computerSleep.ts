/**
 * A computer that sleeps for [ms], for a spec with `setTimeout`, `setInterval` and `performance` faked. It stands for what a
 * Mac or Windows does: the clock counts the sleep, and at the first turn after the wake each timer that fell due meanwhile
 * runs once, where `vi.advanceTimersByTime` would run an interval for every period. Vitest does not export it; the faked
 * `setTimeout` carries its clock.
 */
export const computerSleeps = (ms: number): void => { (setTimeout as unknown as { clock: { jump(ms: number): number } }).clock.jump(ms) }
