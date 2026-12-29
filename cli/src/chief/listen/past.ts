/**
 * What the person answered their agents with before Chief read them: for each agent what a turn of its ended with, and what
 * the person then wrote themselves. From each computer's own search index, which has both with their times and reads no
 * transcript to tell (dates.ts).
 */
import type { PastAnswer } from '../types.js'
import { beginningOf } from './again.js'
import { authorOf } from './authors.js'
import type { Turn } from './dates.js'
import { redact } from './redact.js'

/** The turns gone through for one agent: a busy one has some 50 a day. */
const TURNS_MAX = 2_000
/** An agent asks at the end of what it says. */
const SAID_CHARS = 3_000
const BEGAN_CHARS = 600
const WORDS_CHARS = 1_200

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** From [turns], the newest first, those the person answered since [since] and before [until], as [isWanted] says of what
 *  the agent had ended with. [isReply]: words that a program wrote for them. */
export async function answersIn(turns: { at(index: number): Promise<Turn | null> }, { since, until, isWanted, isReply }: { since: number; until: number; isWanted: (said: string) => boolean; isReply: (words: string) => boolean }): Promise<Array<Omit<PastAnswer, 'agent' | 'machine'>>> {
  const rows: Turn[] = []
  // With the one before [since]: what the first answer after it answered.
  for (let row = await turns.at(0); row && rows.length < TURNS_MAX; row = await turns.at(rows.length)) {
    rows.push(row)
    if (row.at < since) break
  }
  // Long words that came more than once may be a program's (again.ts), and nothing is learnt from those.
  const times = new Map<string, number>()
  for (const beginning of rows.map(({ ask }) => beginningOf(ask))) if (beginning) times.set(beginning, (times.get(beginning) ?? 0) + 1)
  return rows.flatMap((row, i) => {
    const author = row.at < until && row.ask ? authorOf(row.ask) : null, words = flat(row.ask)
    if (author?.from !== 'person' || (times.get(beginningOf(row.ask)) ?? 0) > 1 || isReply(words)) return []
    // A turn may be in several rows: what it ended with is in the last of them, and what began it in the first.
    const before = rows[i + 1], began = rows.slice(i + 1).find(({ ask }) => ask)
    // Masked whole, and then cut: half a key is no shape a mask knows.
    const said = redact(before?.answer ?? '').slice(-SAID_CHARS)
    if (!isWanted(said)) return []
    const start = began && authorOf(began.ask)
    return [{ at: new Date(row.at).toISOString(), said, began: start?.from === 'person' ? redact(start.text).slice(0, BEGAN_CHARS) : '', words: redact(author.text).slice(0, WORDS_CHARS) }]
  })
}
