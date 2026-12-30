/** Where a write that broke off may have ended, for specs: a place of each kind in every line, as every byte of a kind is read the
 *  same, and a copy of the folder for each byte is hundreds of them. */
import { readFileSync } from 'node:fs'

export const CUTS = ['at its start', 'one byte in', 'in its middle', 'inside a character', 'before its end', 'after its end']
/** [size]: how long the file is then. [kinds]: the end of one line is the start of the next. */
export interface Cut { size: number; kinds: string[] }

/** Of the lines of [path] from byte [from] on, each a whole one. */
export function cutsIn(path: string, from: number): Cut[] {
  const bytes = readFileSync(path), cuts = new Map<number, string[]>()
  const add = (size: number, kind: number): void => { cuts.set(size, [...cuts.get(size) ?? [], CUTS[kind]!]) }
  for (let start = from; start < bytes.length;) {
    const end = bytes.indexOf('\n', start), inside = bytes.subarray(start, end).findIndex((byte) => (byte & 0xc0) === 0x80)
    add(start, 0)
    add(start + 1, 1)
    add((start + end) >> 1, 2)
    if (inside >= 0) add(start + inside, 3)
    add(end, 4)
    add(end + 1, 5)
    start = end + 1
  }
  return [...cuts].map(([size, kinds]) => ({ size, kinds }))
}
