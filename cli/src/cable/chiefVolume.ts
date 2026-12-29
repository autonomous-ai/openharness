// How loud Chief speaks on each Harness Pro, as the person last asked for it (devices/harness-pro/docs/chief.md): from 1 to
// 10, the loudest until they ask for less. A Pro forgets it as it starts again, so it is kept here, in the daemon's data
// folder, by a digest of the Pro's mac. One writer: the devices' process. The person's other computers are told, so a Pro
// that is plugged in there speaks as loud (services/devicesChief.ts).
import { createHash } from 'node:crypto'
import { errorKind } from '../lib/log.js'
import { atomicWriteJson, jsonObject, readState } from '../lib/secureState.js'

export const CHIEF_VOLUME_FILE = 'chief-volume.json'
const LEVEL_MAX = 10
/** The loudest, on the Pro's own scale of 100, whose every 10 are 5 dB. The speaker's draw grows with it: at 90 a Pro lost all
 *  power 200 ms into its first words (2026-12-29), and nothing over 60 has been shown to be safe. The Pro takes 75 at most. */
const TOP = 60
const STEP = 3
/** More Pros than a person has. */
const KEPT_MAX = 16

export const isLevel = (level: unknown): level is number => Number.isInteger(level) && (level as number) >= 1 && (level as number) <= LEVEL_MAX
export const percentOf = (level: number): number => TOP - STEP * (LEVEL_MAX - level)

const digestOf = (mac: string): string => createHash('sha256').update(mac).digest('hex').slice(0, 16)

export class ChiefVolume {
  private readonly levels: Map<string, number>

  /** [asked]: told of each the person asks for here, by the digest of its Pro. */
  constructor(private readonly file: string, private readonly log: (line: string) => void, private readonly asked?: (pro: string, level: number) => void) {
    const read = readState(file, 'cache', (text) => Object.entries(jsonObject(text)).filter((entry): entry is [string, number] => isLevel(entry[1])))
    this.levels = new Map(read.state === 'ok' ? read.value : [])
  }

  of(mac: string): number {
    return this.levels.get(digestOf(mac)) ?? LEVEL_MAX
  }

  set(mac: string, level: number): void {
    this.keep(digestOf(mac), level)
    this.asked?.(digestOf(mac), level)
  }

  /** What they asked for at another computer. Whether that is another one than was known here. */
  heard(pro: string, level: number): boolean {
    if (this.levels.get(pro) === level) return false
    this.keep(pro, level)
    return true
  }

  private keep(pro: string, level: number): void {
    this.levels.delete(pro)
    this.levels.set(pro, level)
    if (this.levels.size > KEPT_MAX) this.levels.delete(this.levels.keys().next().value!)
    try {
      atomicWriteJson(this.file, Object.fromEntries(this.levels), 'cache')
    } catch (error) {
      // It holds until the devices start again.
      this.log(`[chief] volume not kept · ${errorKind(error)}`)
    }
  }
}
