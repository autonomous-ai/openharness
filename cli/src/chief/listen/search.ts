/** Every word, newest first, over the files Listen keeps. They are read as they are: no index is kept beside them. */
import { open } from 'node:fs/promises'
import type { ChiefAgent, ChiefMessage } from '../types.js'
import { parseLine, type Kept } from './kept.js'

const LIMIT = 20
const LIMIT_MAX = 200
/** A file is read from its end, so much at a time: a word said yesterday is found without the month before it. */
const BLOCK = 1024 * 1024
const FILES_AT_ONCE = 4
const NEW_LINE = 10

export interface SearchOptions {
  agent?: string
  since?: string
  limit?: number
  /** Only what somebody wrote. The names of files and commands hold any word: 29 of the 32 messages with the two words the
   *  person asked about were commands, and hid the two that told it (2026-12-29). */
  said?: boolean
  /** Null for one that is no longer known: its words are not shown. */
  agentOf(machine: string, agent: string): ChiefAgent | undefined
}

/** A word as its lines are searched for it. A file's bytes are read as latin-1, one character each, which lower-cases its
 *  English at once; a word with other letters is looked for by its longest run of those, and told by the whole line. */
function needleOf(word: string): string {
  const runs = JSON.stringify(word).slice(1, -1).match(/[\x20-\x7e]+/g) ?? []
  return runs.reduce((longest, run) => (run.length > longest.length ? run : longest), '').toLowerCase()
}

export async function search(kept: Kept, words: string, { agent, since = '', limit = LIMIT, said = false, agentOf }: SearchOptions): Promise<Array<{ agent: ChiefAgent; message: ChiefMessage }>> {
  const wanted = [...new Set(words.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean))]
  if (!wanted.length) return []
  const most = Math.min(LIMIT_MAX, Math.max(1, limit)), needles = wanted.map(needleOf).filter(Boolean).sort((a, b) => b.length - a.length)
  const found: Array<{ agent: ChiefAgent; message: ChiefMessage }> = []
  // The newest files first: once enough is found, a file that was last written before the oldest of it holds nothing newer.
  const files = kept.files().filter((file) => !agent || file.agent === agent).sort((a, b) => b.changedAt - a.changedAt)
  const oldest = (): string => (found.length >= most ? found[most - 1].message.at : since)
  const one = async (): Promise<void> => {
    for (let file = files.shift(); file; file = files.shift()) {
      const whose = agentOf(file.machine, file.agent)
      if (!whose || new Date(file.changedAt).toISOString() < oldest()) continue
      const handle = await open(file.path, 'r').catch(() => null)
      if (!handle) continue
      try {
        let end = file.size, rest: Buffer = Buffer.alloc(0)
        while (end > 0) {
          const from = Math.max(0, end - BLOCK), block = Buffer.alloc(end - from)
          await handle.read(block, 0, block.length, from)
          const bytes: Buffer = Buffer.concat([block, rest])
          // The first line of a block may begin in the one before it.
          const start = from === 0 ? 0 : bytes.indexOf(NEW_LINE) + 1
          rest = bytes.subarray(0, start)
          end = from
          let isPast = false
          for (const line of linesWith(bytes.subarray(start), needles)) {
            const message = parseLine(line)
            if (!message) continue
            if (message.at < oldest()) { isPast = true; break }
            const text = message.text.toLowerCase()
            if (!wanted.every((word) => text.includes(word))) continue
            const { n, at, from: author, cut } = message
            if (said && (author === 'tool' || author === 'harness')) continue
            const place = found.findIndex((other) => other.message.at < at)
            found.splice(place < 0 ? found.length : place, 0, { agent: whose, message: { n, at, from: author, text: message.text, ...(cut ? { cut } : {}) } })
            if (found.length > most) found.length = most
          }
          if (isPast || (since && firstTime(bytes.subarray(start)) < since)) break
        }
      } finally { await handle.close() }
    }
  }
  await Promise.all(Array.from({ length: FILES_AT_ONCE }, one))
  return found
}

const firstTime = (bytes: Buffer): string => /"at":"([^"]+)"/.exec(bytes.toString('latin1', 0, 80))?.[1] ?? ''

/** The lines of [bytes] that may hold every one of [needles], newest first. */
function linesWith(bytes: Buffer, needles: readonly string[]): string[] {
  const text = bytes.toString('latin1').toLowerCase(), lines: string[] = [], [longest = '', ...others] = needles
  if (others.some((needle) => !text.includes(needle))) return lines
  for (let at = text.indexOf(longest); at >= 0;) {
    const start = text.lastIndexOf('\n', at) + 1, next = text.indexOf('\n', at), end = next < 0 ? text.length : next
    // Within the line: from it on, a word that no line has was looked for to the end of the block, for every line.
    const line = others.length ? text.slice(start, end) : ''
    if (others.every((needle) => line.includes(needle))) lines.push(bytes.toString('utf8', start, end))
    if (next < 0) break
    at = text.indexOf(longest, next + 1)
  }
  return lines.reverse()
}
