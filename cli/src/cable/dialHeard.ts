// What one line of a dial's log says of a disconnect (#6454): how long the dial has been up, and, once after each start, why it
// started. Nothing else of the line goes on to the counts.
/** Three of ACCOUNT_DISCONNECT_CAUSES (dialUsageContract.ts): the others are no word of the dial's. */
export type DialReset = 'crash' | 'power' | 'restart'
export interface DialHeard { /** ms since the dial started. */ up: number; reset?: DialReset }

/** ESP-IDF's own start of a line: a level, then the ms since the start. */
const LINE = /^[EWIDV] \((\d{1,10})\) (?:boot: reset reason: (.+))?/
/** The firmware's words (last_words.c, the round dial's and the Pro's, which the Max shares). A USB block fault says WATCHDOG. A
 *  brownout is the supply's. `unknown` and a later firmware's word say nothing. */
const RESETS = new Map<string, DialReset>([
  ...['PANIC', 'INTERRUPT WATCHDOG', 'TASK WATCHDOG', 'WATCHDOG', 'CPU LOCKUP'].map((word) => [word, 'crash'] as const),
  ...['power-on', 'BROWNOUT'].map((word) => [word, 'power'] as const),
  ...['software (esp_restart)', 'usb', 'external pin', 'deep sleep', 'sdio', 'jtag'].map((word) => [word, 'restart'] as const),
])

export function dialHeard(line: string): DialHeard | undefined {
  const read = LINE.exec(line)
  if (!read) return undefined
  const reset = RESETS.get(read[2]?.trim() ?? '')
  return { up: Number(read[1]), ...(reset && { reset }) }
}
