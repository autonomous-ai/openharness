// How loud Chief speaks on each Harness Pro, as the person last asked for it (devices/harness-pro/docs/chief.md): from 1 to
// 10, the loudest until they ask for less. A Pro forgets it as it starts again, so it is kept with what Chief remembers, by a
// digest of the Pro's mac: on each of the person's computers it speaks as loud (chief/shared/share.ts).
import { createHash } from 'node:crypto'

export const LEVEL_MAX = 10
/** The loudest, on the Pro's own scale of 100, whose every 10 are 5 dB. The speaker's draw grows with it: at 90 a Pro lost all
 *  power 200 ms into its first words (2026-12-29), and nothing over 60 has been shown to be safe. The Pro takes 75 at most. */
const TOP = 60
const STEP = 3

export const isLevel = (level: unknown): level is number => Number.isInteger(level) && (level as number) >= 1 && (level as number) <= LEVEL_MAX
export const percentOf = (level: number): number => TOP - STEP * (LEVEL_MAX - level)
export const digestOf = (mac: string): string => createHash('sha256').update(mac).digest('hex').slice(0, 16)
