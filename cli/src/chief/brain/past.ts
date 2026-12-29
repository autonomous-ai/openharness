/**
 * Chief looks back, once: at what the person decided by typing in the month before it was there. Its pick goes by what they
 * chose before (recall.ts), and somebody new has nothing of that: their first weeks would be those of a Chief that knows
 * nobody, right 24 times of 51 where it is 35 with past calls (2026-12-29).
 *
 * Where an agent had ended its turn on something to settle and the person's own next words settled it, two calls to the model
 * make a decision of it. The first is shown what stood there before they answered, and writes the question. The second is
 * shown the answer too, and says which option that was. So no question here was written by one who knew the answer: the pick
 * would learn from it what it can never know in time.
 *
 * It is kept as a decision that was `imported`, for the pick alone (`Decisions.past`). It never waits for anyone, and is in no
 * list, light or count.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'
import type { Book } from '../shared/book.js'
import { DECISION_KINDS, type Decision, type Log, type PastAnswer, type Reader, type Trace } from '../types.js'
import type { Decisions } from './decisions.js'
import { quoted } from './describe.js'
import { prompt } from './prompts.js'
import { LookFailed, reason, type LookAccess } from './reason.js'
import { asks } from './still.js'

/**
 * Which pass this is. Raise it when one went wrong, by taking what was not the person's or by reading it wrongly: at the next
 * start of Chief all that an older pass brought in is taken back, on every computer of theirs, and it is done anew.
 */
export const PASS = 1

const DAY_MS = 24 * 60 * 60_000
export const BACK_MS = 30 * DAY_MS
/** So many are kept at most, and so many looked at for them: most of what an agent ends with leaves nothing to settle. */
export const KEPT_MOST = 200
export const LOOKED_MOST = 800
/** Behind every look, and never more than this of what the model can do at once. */
export const AT_ONCE = 2
const THINKING = 1_500
const MAX_TOKENS = 2_400
const ANSWER_MS = 90_000
/** With the model or a computer out of reach it goes on later. One it gives no answer about, so often, is left out. */
const AGAIN_MS = 10 * 60_000
const TRIES = 3
const FACTS = 6
const OPTIONS = 4

const ASK_PROMPT = 'past-ask', WHICH_PROMPT = 'past-which'

/** `past.json`: which pass it is, from when to when it looks, how many it looked at, and for each computer how far back that is done: all since
 *  then, or `all` of it. */
interface Saved { pass: number; since: string; until: string; looked: number; machines: Record<string, string>; isOver?: true }
const ALL = 'all'

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const texts = (value: unknown, most: number): string[] => (Array.isArray(value) ? value.map(text).filter(Boolean).slice(0, most) : [])
const words = (said: string): string[] => said.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
function jsonIn(written: string): Record<string, unknown> | undefined {
  try { return JSON.parse(written.slice(written.indexOf('{'), written.lastIndexOf('}') + 1)) as Record<string, unknown> } catch { return undefined }
}

/** In one pass the same answer has the same id on each computer that finds it, and when it is looked at again. */
export const pastId = ({ agent, at }: Pick<PastAnswer, 'agent' | 'at'>, pass = PASS): string => `p${createHash('sha256').update(`${pass} ${agent} ${at}`).digest('hex').slice(0, 10)}`
/** One that an older pass brought in, by its id. What somebody put into the log by hand has none like it, and stays. */
const isOlder = ({ id, agent, called }: Decision): boolean => /^p[0-9a-f]{10}$/.test(id) && id !== pastId({ agent, at: called ?? '' })

/** What stood there before they answered, and nothing of the answer. */
export const before = ({ began, said }: Pick<PastAnswer, 'began' | 'said'>): string => [
  ...(began ? [`Before, they had written:\n${quoted(began)}`] : []),
  `The agent wrote:\n${quoted(said)}`,
].join('\n\n')

/** How an agent ends what is done, or asks to go on with what is agreed. A real model made a decision of nearly each of these. */
const CLOSER = /[^.!?\n]*\b(?:(?:any|some)thing else|does (?:that|this) (?:help|work|answer)|(?:shall|should|may|can) I (?:go on|go ahead|continue|proceed|carry on)|(?:want|like) me to (?:go on|go ahead|continue|proceed|carry on)|ready for the next)\b[^.!?\n]*\?/gi
/** Whether what an agent ended with may have left them something to settle: it asks, and more than whether to go on. One that
 *  names two ways is never only that. */
export const leaves = (said: string): boolean => asks(said.replace(CLOSER, (sentence) => (/\bor\b/i.test(sentence) ? sentence : ' ')))

/** A reason that is mostly not in their words is the model's, and is not kept as theirs. */
function theirReason(said: string, answer: string): string {
  const mine = words(said), theirs = new Set(words(answer))
  return mine.length && mine.filter((word) => theirs.has(word)).length >= 0.6 * mine.length ? said : ''
}

/** One answer as a decision. Null when there was nothing to settle, or the answer settled it another way. */
export async function decided(answer: PastAnswer, access: LookAccess, signal: AbortSignal): Promise<Decision | null> {
  const ask = async (name: string, told: string): Promise<Record<string, unknown> | undefined> =>
    jsonIn((await reason({ system: prompt(name), text: told, access, thinking: THINKING, maxTokens: MAX_TOKENS, timeoutMs: ANSWER_MS, signal })).text)
  const asked = await ask(ASK_PROMPT, before(answer))
  const question = text(asked?.question), options = texts(asked?.options, OPTIONS)
  if (asked?.routine === true || !question || options.length < 2) return null
  const which = await ask(WHICH_PROMPT, `${before(answer)}\n\nThe question: ${question}\nOptions:\n${options.map((option, i) => `${i}. ${option}`).join('\n')}\n\nThe owner answered:\n${quoted(answer.words)}`)
  const call = which?.call
  if (typeof call !== 'number' || !Number.isInteger(call) || options[call] === undefined) return null
  const why = theirReason(text(which?.reason), answer.words)
  return {
    id: pastId(answer), t: answer.at, kind: DECISION_KINDS.find((kind) => kind === asked?.kind) ?? 'other', agent: answer.agent, machine: answer.machine, message: 0,
    question, options, facts: texts(asked?.facts, FACTS), spoken: text(asked?.spoken) || question,
    // No pick was made before they answered, so there is none.
    pick: -1, why: '', by: access.model, call, words: answer.words, ...(why && { reason: why }), how: 'typed', called: answer.at, imported: true,
  }
}

export interface Past { close(): Promise<void> }

/** Looks back where that is not done yet, and goes on where it was cut short. By the Chief that thinks. */
export function openPast({ book, reader, decisions, access, log, trace, now = Date.now, againMs = AGAIN_MS }: {
  book: Pick<Book, 'folder' | 'me' | 'forgot'>
  reader: Pick<Reader, 'machines' | 'past'>
  decisions: Pick<Decisions, 'past' | 'bringIn' | 'takeBack'>
  access: LookAccess
  log: Log
  trace: Trace
  now?: () => number
  againMs?: number
}): Past {
  const file = join(book.folder, 'past.json'), stop = new AbortController(), tries = new Map<string, number>()
  let again: NodeJS.Timeout | undefined

  const read = readState(file, 'cache', jsonObject), started = now(), month = new Date(started - BACK_MS).toISOString()
  // What they had Chief forget is not found again: this file is gone with the rest, and it begins anew from there.
  const since = book.forgot && book.forgot.w > month ? book.forgot.w : month
  const is: Saved = read.state === 'ok' && read.value.pass === PASS ? read.value as unknown as Saved : { pass: PASS, since, until: new Date(started).toISOString(), looked: 0, machines: {} }
  const save = (): void => { atomicWriteFile(file, JSON.stringify(is), 'cache') }

  /** The model or a computer is out of reach, or it is to stop: what is left is looked at later. */
  class Later extends Error {}

  const lookAt = async (answer: PastAnswer): Promise<void> => {
    for (;;) {
      try {
        const decision = await decided(answer, access, stop.signal)
        if (decision && decisions.past().length < KEPT_MOST) decisions.bringIn(decision)
        return
      } catch (error) {
        if (!(error instanceof LookFailed)) throw error
        const times = (tries.get(pastId(answer)) ?? 0) + 1
        tries.set(pastId(answer), times)
        if (stop.signal.aborted || ['cancelled', 'refused', 'used up', 'unreachable'].includes(error.kind)) throw new Later()
        if (times >= TRIES) return
      }
    }
  }

  /** [answers], the newest first, two at a time. What is saved is how far back all of them are done. */
  const walk = async (answers: PastAnswer[]): Promise<void> => {
    const over = new Set<number>()
    let next = 0, reached = 0, cut: unknown
    const worker = async (): Promise<void> => {
      while (next < answers.length && !cut && !stop.signal.aborted && is.looked < LOOKED_MOST && decisions.past().length < KEPT_MOST) {
        const i = next++, answer = answers[i]!
        try {
          // Kept before a crash had this one's place written down.
          if (!decisions.past().some(({ id }) => id === pastId(answer))) { await lookAt(answer); is.looked++ }
        } catch (error) { cut ??= error; return }
        over.add(i)
        for (; over.has(reached); reached++) is.machines[answers[reached]!.machine] = answers[reached]!.at
        save()
      }
    }
    await Promise.all(Array.from({ length: AT_ONCE }, worker))
    if (cut) throw cut
  }

  const lookBack = async (): Promise<void> => {
    const older = decisions.past().filter(isOlder)
    for (const { id } of older) decisions.takeBack(id)
    if (older.length) log(`[chief] past: ${older.length} of an older pass are taken back`)
    if (is.isOver || !reader.past) return
    // Another computer's Chief looked back, and what it found is here.
    const isElsewhere = !Object.keys(is.machines).length && decisions.past().some(({ on }) => on !== undefined && on !== book.me)
    const machines = isElsewhere ? [] : reader.machines(), due = machines.filter(({ id, reachable }) => reachable && is.machines[id] !== ALL)
    const isEnough = (): boolean => is.looked >= LOOKED_MOST || decisions.past().length >= KEPT_MOST
    if (due.length && !isEnough()) {
      const found = await Promise.all(due.map(async ({ id }) => ({ id, answers: await reader.past!(id, { since: is.since, until: is.machines[id] ?? is.until }, leaves) })))
      if (stop.signal.aborted) return
      await walk(found.flatMap(({ answers }) => answers ?? []).sort((a, b) => b.at.localeCompare(a.at)))
      if (stop.signal.aborted) return
      for (const { id, answers } of found) if (answers) is.machines[id] = ALL
    }
    // A computer that has not been there for a month since is not waited for.
    const isLate = now() - Date.parse(is.until) > BACK_MS
    if (!isElsewhere && !isEnough() && !isLate && machines.some(({ id }) => is.machines[id] !== ALL)) { save(); throw new Later() }
    is.isOver = true
    save()
    const count = decisions.past().length
    log(`[chief] past: looked back, ${is.looked} answers looked at, ${count} kept`)
    if (count && !isElsewhere) trace({ kind: 'think', title: `Looked back: ${count} ${count === 1 ? 'call' : 'calls'} you made before` })
  }

  let working: Promise<void> = Promise.resolve(), wasAway: boolean | undefined
  const begin = (): void => {
    working = lookBack().catch((error: unknown) => {
      if (stop.signal.aborted) return
      const isAway = error instanceof Later
      // Once: a laptop may be off for days.
      if (isAway !== wasAway) log(isAway ? '[chief] past: it goes on later, as the model or a computer is out of reach' : `[chief] past: it goes on later (${errorKind(error)})`)
      wasAway = isAway
      again = setTimeout(begin, againMs)
    })
  }
  begin()

  return {
    async close() {
      stop.abort()
      clearTimeout(again)
      await working
    },
  }
}
