/**
 * Which message a decision is about, on any computer. Each computer numbers what it read itself, so a number says nothing
 * elsewhere: the message is known by its words, and by its time where two say the same.
 */
import { createHash } from 'node:crypto'
import type { About, ChiefAgent, ChiefMessage, Reader, Saw } from '../types.js'

/** A page of its messages, and how far back they are looked through. */
const PAGE = 200
const PAGES = 10
/** One that stands on a screen is told in other words elsewhere, at the same time. */
const NEAR_MS = 2 * 60_000

export const digest = (text: string): string => createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12)
/** [conversation]: the one it is in, for a message that may be answered. */
export const sawOf = ({ at, text }: Pick<ChiefMessage, 'at' | 'text'>, conversation?: string): Saw => ({ at, text: digest(text), ...(conversation !== undefined && { conversation }) })
/** Codex puts one more under each question on its screen, which its conversation does not have (cable/chiefQuestion.ts). */
export const NONE_OF_THEM = 'None of the above'
/** A question as it stands on a screen, by its words and its choices. */
export const askedDigest = (words: string, options: readonly string[]): string => digest([words, ...(options.at(-1) === NONE_OF_THEM ? options.slice(0, -1) : options)].join('\n'))

/** So many of the newest are told: one that came to it by another way than its conversation stands in none. */
const READ_LAST = 8

/** What an answer to that agent's message [saw], or to what stood on its [screen], is held to on its computer: with the newest they can have
 *  known of as they were asked, [until], and never one that came between that and their answer. */
export async function aboutOf(reader: Pick<Reader, 'read'>, agent: ChiefAgent | undefined, { saw, screen, until = Infinity }: { saw?: Saw; screen?: About['screen']; until?: number }): Promise<About> {
  // In none, as between two of them, it is closed there.
  const conversation = saw?.conversation ?? agent?.conversation ?? 'none'
  // Back to its last prompt: of a turn too large to be read whole, that is all there is to find.
  const said: ChiefMessage[] = []
  let prompt: ChiefMessage | undefined
  for (let page = 0, before = agent ? agent.last + 1 : 0; agent && !prompt && before > 1 && page < PAGES; page++) {
    const messages = await reader.read(agent.id, { before, limit: PAGE })
    if (!messages.length) break
    said.unshift(...messages.filter(({ from, update, at }) => from !== 'tool' && from !== 'harness' && !update && !(Date.parse(at) > until)))
    prompt = said.findLast(({ from }) => from !== 'agent')
    before = messages[0]!.n
  }
  const read = [...new Set([...(saw?.text ? [saw.text] : []), ...[...(prompt ? [prompt] : []), ...said.slice(-READ_LAST)].map(({ text }) => digest(text))])]
  return { conversation, ...(saw?.text && { asked: saw.text }), ...(screen && { screen }), read }
}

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
        else if (saw.text && message.from !== 'tool' && far(message.at, saw) <= NEAR_MS && closer(near[i])) near[i] = message
      }
    }
    before = messages[0]!.n
    if (Date.parse(messages[0]!.at) < oldest) break
  }
  // By its time alone only once this computer has read past it: until then the message itself may still come.
  return saws.map((saw, i) => (same[i] ?? (Date.parse(agent.at) >= Date.parse(saw.at) ? near[i] : undefined))?.n ?? 0)
}
