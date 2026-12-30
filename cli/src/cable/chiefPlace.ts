/**
 * Where the conversation of an agent of this computer is, read as Chief reads it (chief/listen/history.ts), so that what Chief says it had
 * read is found there by the same words. Its code comes with the first words for an agent here.
 */
import { listedStateOf, type Frame, type HistoryEvent } from '../agentClient/model.js'
import { saidIn, saidInTurn, type Said } from '../chief/listen/history.js'
import { digest } from '../chief/shared/saw.js'
import type { Place, PlaceSaid } from './chiefAnswer.js'
import type { Row, Screen } from './chiefLine.js'

/** The end of a conversation too large for one answer (sessionSearch/store.ts). */
const TAIL_PAGE_CHARS = 64_000
/** Turns read back for what Chief had read, past the last. */
const TURNS_BACK = 5
/** Too much for one answer (chief/listen/computer.ts). */
const TOO_LARGE = 'ENGINE_REPLY_TOO_LARGE'

/** This computer's daemon, and what the agent's screen shows. */
export interface PlaceLine { ask(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>>; screen(): Promise<Screen> }
const text = (value: unknown): string => typeof value === 'string' ? value : ''

const inPlace = ({ from, program, text: words }: Said): PlaceSaid => ({ from: program ? 'program' : from === 'agent' ? 'agent' : 'to', words: digest(words) })
/** What was said, as Chief counts it: no call, no notice, and nothing told in passing. */
const signs = (said: readonly Said[]): PlaceSaid[] => said.filter(({ from, update }) => from !== 'tool' && from !== 'harness' && !update).map(inPlace)

/** Undefined where it has none, or none that can be read. */
export async function placeOf(row: Row, read: readonly string[], line: PlaceLine): Promise<Place | undefined> {
  if (row.location === 'cloud') return cloudPlace(line, row)
  const { sessionId } = row, grew = Date.parse(text(row.updatedAt))
  if (!sessionId) return undefined
  const at = Number.isFinite(grew) ? { grewAt: grew } : {}
  const page = (limit: number): Promise<Record<string, unknown>> => line.ask('session_get', { sessionId, limit })
  const [last, screen] = await Promise.all([page(1), line.screen()]), rests = screen === undefined || screen === 'unknown' ? undefined : screen === 'idle' || screen === 'draft'
  if (last.error === TOO_LARGE) return { conversation: sessionId, ...await rowsPlace(line, sessionId, read), rests, ...at }
  if (typeof last.error === 'string') return undefined
  const hasUpdates = row.engine === 'claude', partOf = (events: unknown) => saidIn(Array.isArray(events) ? events as HistoryEvent[] : [], Date.now(), hasUpdates)
  const { said, standing } = partOf(last.events), isFound = (all: PlaceSaid[]): boolean => read.length === 0 || all.some(({ words }) => read.includes(words))
  let all = signs(said)
  if (!isFound(all) && last.hasMore === true) {
    const more = await page(TURNS_BACK)
    if (more.error === undefined) all = signs(partOf(more.events).said)
  }
  return { conversation: sessionId, ...(isFound(all) && { said: all }), ...(text(last.oldestCursor) && { turn: text(last.oldestCursor) }), ...(standing?.asked && { asks: digest(standing.asked.text), asksOf: standing.asked.words }), rests, ...at }
}

/** A last turn too large for one answer, as the search index has it: its prompts alone are held against what Chief had read, as an
 *  answer there is all that was said in its turn. */
async function rowsPlace(line: PlaceLine, sessionId: string, read: readonly string[]): Promise<Pick<Place, 'said' | 'turn'>> {
  const { rows } = await line.ask('session_tail', { sessionId, maxChars: TAIL_PAGE_CHARS }), all = Array.isArray(rows) ? rows as Array<{ turn?: number; ask?: unknown }> : []
  const said = signs(all.flatMap(({ ask }) => text(ask) ? saidInTurn({ at: 0, ask: text(ask), answer: '', tools: '' }) : []))
  return { ...(said.some(({ words }) => read.includes(words)) && { said }), turn: String(all.at(-1)?.turn ?? '') }
}

async function cloudPlace(line: PlaceLine, row: Row): Promise<Place | undefined> {
  const { id } = row, reply = await line.ask('cloud_transcript', { agentId: id, after: 0 })
  if (typeof reply.error === 'string' || !Array.isArray(reply.messages)) return undefined
  const events = (reply.messages as Array<{ from?: unknown; text?: unknown }>).map((one) => ({ type: one.from === 'person' ? 'user_message' : 'text_delta', payload: { content: one.text } }) as HistoryEvent)
  return { conversation: id, said: signs(saidIn(events, Date.now()).said), turn: String(reply.total ?? events.length), rests: listedStateOf(row as Frame) === 'idle' }
}
