/**
 * Which message a decision is about, on any computer. Each computer numbers what it read itself, so a number says nothing
 * elsewhere: the message is known by its words, and by its time where two say the same.
 */
import { createHash } from 'node:crypto'
import type { ChiefAgent, ChiefMessage, Reader, Saw } from '../types.js'

/** A page of its messages, and how far back they are looked through. */
const PAGE = 200
const PAGES = 10
/** One that stands on a screen is told in other words elsewhere, at the same time. */
const NEAR_MS = 2 * 60_000

const digest = (text: string): string => createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12)
export const sawOf = ({ at, text }: Pick<ChiefMessage, 'at' | 'text'>): Saw => ({ at, text: digest(text) })

/** [message], as this computer read it, is the one that another [saw]: each has a time of its own for it, and the same words may come again. */
export const isSaw = ({ at, text }: Pick<ChiefMessage, 'at' | 'text'>, saw: Saw): boolean => Math.abs(Date.parse(at) - Date.parse(saw.at)) <= NEAR_MS && digest(text) === saw.text

/** The number here of each message [saw] of one agent's, 0 for one that this computer has not read, or not yet. */
export async function findSeen(reader: Pick<Reader, 'read'>, agent: ChiefAgent, saws: Saw[]): Promise<number[]> {
  const far = (at: string, saw: Saw): number => Math.abs(Date.parse(at) - Date.parse(saw.at))
  const same = saws.map((): ChiefMessage | undefined => undefined), near = [...same]
  const oldest = Math.min(...saws.map(({ at }) => Date.parse(at))) - NEAR_MS
  let before = agent.last + 1
  for (let page = 0; page < PAGES && before > 1; page++) {
    const messages = await reader.read(agent.id, { before, limit: PAGE })
    if (!messages.length) break
    for (const message of messages) {
      if (message.from === 'person' || message.from === 'other') continue
      let words: string | undefined
      for (const [i, saw] of saws.entries()) {
        const closer = (had: ChiefMessage | undefined): boolean => !had || far(message.at, saw) <= far(had.at, saw)
        if ((words ??= digest(message.text)) === saw.text) { if (closer(same[i])) same[i] = message }
        else if (message.from !== 'tool' && far(message.at, saw) <= NEAR_MS && closer(near[i])) near[i] = message
      }
    }
    before = messages[0]!.n
    if (Date.parse(messages[0]!.at) < oldest) break
  }
  // By its time alone only once this computer has read past it: until then the message itself may still come.
  return saws.map((saw, i) => (same[i] ?? (Date.parse(agent.at) >= Date.parse(saw.at) ? near[i] : undefined))?.n ?? 0)
}
