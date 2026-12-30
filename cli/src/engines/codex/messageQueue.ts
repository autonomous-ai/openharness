/**
 * What still waits in Codex's memory (#6398). A message sent while its model says nothing is in no conversation until the model
 * does, but `history.jsonl` in Codex's folder has its words from the moment it was typed. So what waits is what was typed and
 * no turn took. One held to the end of a turn is typed down again as it is sent then, alone or as one with those held beside
 * it: the message that a turn begins with settles all before it. What was queued with Tab is in no file.
 */
import { BYTES_MAX, toldOf, WAITING_MAX, type Waiting } from '../kit/waitingMessages.js'

/** What a person sent. `second`: since the epoch, all that the file has of the time. */
export interface Typed { second: number; words: string }
interface Held extends Typed { isDoubtful?: true }
type Json = Record<string, unknown>

/** Codex takes these at once, whatever a turn does. */
const AT_ONCE = /^(?:!|\/goal(?:\s|$))/
/** A mention, with its place. */
const MENTION = /\[([$@][^\][\n]{1,200})\]\([^)\n]{1,1024}\)/g
/** What an editor's context is put before. */
const REQUEST = '\n## My request for Codex:\n'
/** An answer to a question, as the conversation has it, and as the history does. */
const REPLY = '<send_user_message_question_reply>', REPLY_END = '</send_user_message_question_reply>', ANSWER = /^> [^\n]/
/** How much later than its turn took it a message's own line can be, on a computer that is very busy. */
const LATE_S = 10

/** One too long to be sent again is only compared. */
const plain = (words: string): string => words.length > BYTES_MAX ? words : words.replace(MENTION, '$1')
const parsed = (line: string): Json | null => { try { return JSON.parse(line) as Json | null } catch { return null } }

/** What the [line] of the history file says was typed in the conversation [sessionId]; null: nothing that waits. */
export function typedIn(line: string, sessionId: string): Typed | null {
  if (!line.includes(sessionId)) return null
  const { session_id: its, ts, text } = parsed(line) ?? {}
  return its === sessionId && typeof ts === 'number' && typeof text === 'string' && !AT_ONCE.test(text) ? { second: ts, words: plain(text) } : null
}

/** What was typed, and the conversation's records as they come, one after another: what a turn took is held no longer. */
export class MessageQueue {
  private held: Held[] = []
  private coming: Held[]
  /** What was taken and is not in the history yet. */
  private missing: { is: (typed: string) => boolean; second: number }[] = []
  /** The second a turn began whose message is not read yet: that comes after what the turn does first, a minute later at times. */
  private begun: number | null = null

  /** Of more than can be followed, the last: the ones before had their turns. */
  constructor(typed: readonly Typed[]) { this.coming = typed.slice(-WAITING_MAX) }

  /** The conversation is read from [at] on alone: what was typed before may have been taken. */
  unreadUntil(at: number): void { this.doubt(at / 1000) }

  add(line: string): void {
    if (!line.includes('event_msg')) return
    const { timestamp, payload } = parsed(line) ?? {}, its = payload as Json | undefined, at = Date.parse(timestamp as string) / 1000
    if (!its || Number.isNaN(at)) return
    if (its.type === 'task_started') this.begun = Math.floor(at)
    // Those that waited are back in the box, or are sent as one.
    else if (its.type === 'turn_aborted') this.doubt(at)
    else {
      const words = wordsOf(its)
      if (words !== null) this.took(words, at)
    }
  }

  /** A [line] of the engine that came next: what that one took of the [second] it started in, which the history can't tell from
   *  the last of this one's, never waited here. Where the same was typed [after], whose it was is not known. */
  addNext(line: string, second: number, after: readonly Typed[]): void {
    const { timestamp, payload } = parsed(line) ?? {}, words = payload ? wordsOf(payload as Json) : null
    if (words === null) return
    const is = sameAs(words), at = Date.parse(timestamp as string) / 1000, sent = `\n${plain(words)}\n`
    const its = this.until(Infinity).filter((each) => each.second === second), one = its.find((each) => is(each.words))
    for (const each of one ? [one] : its.filter(({ words: held }) => sent.includes(`\n${held}\n`))) {
      if (after.some((later) => later.second <= at + 1 && later.words === each.words)) each.isDoubtful = true
      else this.held.splice(this.held.indexOf(each), 1)
    }
  }

  /** Those of that [second] can be held by the next engine, which still runs. */
  doubtNext(second: number): void { for (const each of this.until(Infinity)) if (each.second === second) each.isDoubtful = true }

  waiting(): Waiting {
    const all = this.until(Infinity), told = toldOf(all.map(({ words }) => words))
    if (!all.some(({ isDoubtful }) => isDoubtful)) return told
    return { lost: true, ...(told.command ? { command: true } : {}) }
  }

  /** Those typed until the second of [at]. */
  private until(at: number): Held[] {
    const next = this.coming.findIndex(({ second }) => second > at)
    for (const each of this.coming.splice(0, next < 0 ? Infinity : next)) {
      const own = this.missing.findIndex(({ is, second }) => each.second <= second + LATE_S && is(each.words))
      if (own >= 0) {
        this.missing.splice(own, 1)
        each.isDoubtful = true
      }
      this.held.push(each)
    }
    return this.held
  }

  private doubt(at: number): void { for (const each of this.until(at)) each.isDoubtful = true }

  private took(words: string, at: number): void {
    const { begun } = this, isBeginning = begun !== null, second = Math.floor(at)
    this.begun = null
    // It is typed down as it is sent, which can be a second later.
    this.until(second + 1)
    const is = sameAs(words), alike = this.held.flatMap((each, i) => is(each.words) ? [i] : [])
    // A turn that begins has a line of that moment for its message, beside one from before where that was held.
    const own = isBeginning ? alike.filter((i) => this.held[i]!.second >= begun - 1) : alike
    const last = own[0] ?? alike.at(-1), its = last === undefined ? null : this.held[last]!
    // Its own line may be still to come: there is none, or the one there can be of another moment.
    if (!own.length || its!.isDoubtful || (isBeginning && its!.second < begun)) this.missing.push({ is, second })
    if (last === undefined || !its) {
      if (isBeginning) this.held = this.held.filter((each) => each.second >= begun - 1)
      for (const each of this.held) each.isDoubtful = true
      return
    }
    const before = this.held.slice(0, last), after = this.held.slice(last + 1)
    // Two lines can be of one message where one came late, or a turn began with it.
    if (isBeginning || its.isDoubtful) for (const each of after) if (is(each.words)) each.isDoubtful = true
    // Held as well, and yet not sent with it.
    if (isBeginning) for (const each of after) if (each.second < begun - 1) each.isDoubtful = true
    // They are taken in order: one that was passed over may be held to the turn's end, or was never let in.
    const left = isBeginning ? behindAnswer(before, words, is) : before
    for (const each of left) each.isDoubtful = true
    this.held = [...left, ...after]
  }
}

/** Those of [before] that still wait as a turn begins with the message [words]. One sent at rest: none did. One that was held, or
 *  several as one: they go up to an answer, which goes alone, and the rest after it. */
function behindAnswer(before: readonly Held[], words: string, is: (typed: string) => boolean): Held[] {
  const sent = `\n${plain(words)}\n`, isIts = ({ words: its }: Held): boolean => is(its) || sent.includes(`\n${its}\n`)
  const first = before.findIndex((each) => ANSWER.test(each.words) && (is(each.words) || !isIts(each)))
  if (first < 0 || !before.some(isIts)) return []
  return before.slice(is(before[first]!.words) ? first + 1 : first)
}

/** What the person's message in [payload] says, as an older Codex writes it too; null: it is none. */
function wordsOf({ type, message, item }: Json): string | null {
  if (type === 'user_message') return typeof message === 'string' ? message : null
  const { type: its, content } = (item ?? {}) as Json
  if (its !== 'UserMessage' || !Array.isArray(content)) return null
  return content.map((part: { text?: unknown } | null) => typeof part?.text === 'string' ? part.text : '').join('')
}

type Reply = { question?: unknown; answer?: unknown } | null

/** Tells whether what was typed is the message [taken], whose history has an answer to a question as text. */
function sameAs(taken: string): (typed: string) => boolean {
  const request = taken.lastIndexOf(REQUEST), text = plain(request < 0 ? taken : taken.slice(request + REQUEST.length)).trim()
  if (!text.startsWith(REPLY)) return (typed) => typed.trim() === text
  let answers: Reply | Reply[]
  try { answers = JSON.parse(text.slice(REPLY.length, text.endsWith(REPLY_END) ? -REPLY_END.length : undefined)) } catch { return () => false }
  const its = unquoted([answers].flat().map((each) => `${each?.question}\n\n${each?.answer}`).join('\n\n'))
  return (typed) => ANSWER.test(typed) && unquoted(typed) === its
}

const unquoted = (words: string): string => words.replace(/^> ?/gm, '').trim()
