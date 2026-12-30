/**
 * Chief looks back, once: at what the person decided by typing in the month before it was there. Its pick goes by what they
 * chose before (recall.ts), and somebody new has nothing of that: their first weeks would be those of a Chief that knows
 * nobody, right 24 times of 51 where it is 35 with past calls (2026-12-29).
 *
 * Where an agent had ended its turn on something to settle and the person's own next words settled it, two calls to the model
 * make a decision of it. The first is shown what stood there before they answered, and writes the question. The second is
 * shown the answer too, and says which option that was. So no question here was written by one who knew the answer: the pick
 * would learn from it what it can never know in time. Of what is kept, one word more says which option the agent itself had
 * proposed (proposes.ts), from what stood there before as well.
 *
 * It is kept as a decision that was `imported`, for the pick alone (`Decisions.past`). It never waits for anyone, and is in no
 * list, light or count.
 *
 * Nobody waits for any of it, so it costs nobody anything: a call begins only once nothing else that Chief asks of the model
 * was under way for a while, and none while the model is slow. On the day it was made the server wrote 25 tokens a second in
 * place of 110, and this would have been half of all that Chief asked of it.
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
import { proposes } from './proposes.js'
import { jsonIn, type LookAccess, LookFailed, reason } from './reason.js'
import { known } from './recall.js'
import { asks } from './still.js'

/**
 * Which pass this is. Raise it when one went wrong, by taking what was not the person's or by reading it wrongly: at the next
 * start of Chief all that an older pass brought in is taken back, on every computer of theirs, and it is done anew.
 */
export const PASS = 1

const DAY_MS = 24 * 60 * 60_000
export const BACK_MS = 30 * DAY_MS
/** With so many calls of theirs, found here or made since, the pick is as good as it gets: of 600 calls of people who do not
 *  exist it was right 344 times with 35 past ones, 347 with 70, 345 with 140 and 362 with 560 (2026-12-29). */
export const ENOUGH = 70
/** So many answers are looked at for them at most: much of what an agent ends with leaves nothing to settle. */
export const LOOKED_MOST = 4 * ENOUGH
/** Answers at once while the model is as fast as ever. One while nobody can tell. */
export const AT_ONCE = 2
/** Nothing else was under way for so long, before a call begins: a look, its check and Think come a moment after one another. */
const QUIET_MS = 5_000
const THINKING = 1_500
const MAX_TOKENS = 2_400
const ANSWER_MS = 90_000
/** It goes on later when the model is slow or gives no answer, or a computer is out of reach. An answer that the model fails at so often is left out. */
const AGAIN_MS = 10 * 60_000
const TRIES = 3
const FACTS = 6
const OPTIONS = 4

const ASK_PROMPT = 'past-ask', WHICH_PROMPT = 'past-which'

/** `past.json`: which pass it is, from when to when it looks, how many answers it looked at and of how many (the page shows it),
 *  and for each computer how far back that is done: all since then, or `all` of it. */
interface Saved { pass: number; since: string; until: string; looked: number; of?: number; machines: Record<string, string>; isOver?: true }
const ALL = 'all'

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const texts = (value: unknown, most: number): string[] => (Array.isArray(value) ? value.map(text).filter(Boolean).slice(0, most) : [])
const words = (said: string): string[] => said.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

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
/** [checks]: where which option their words propose is asked, which is ours whatever they chose (part 9). */
export async function decided(answer: PastAnswer, access: LookAccess, signal: AbortSignal, behind = QUIET_MS, checks: LookAccess = access): Promise<Decision | null> {
  const ask = async (name: string, told: string): Promise<Record<string, unknown> | undefined> =>
    jsonIn((await reason({ system: prompt(name), text: told, access, thinking: THINKING, maxTokens: MAX_TOKENS, timeoutMs: ANSWER_MS, signal, behind })).text)
  const asked = await ask(ASK_PROMPT, before(answer))
  const question = text(asked?.question), options = texts(asked?.options, OPTIONS)
  if (asked?.routine === true || !question || options.length < 2) return null
  const which = await ask(WHICH_PROMPT, `${before(answer)}\n\nThe question: ${question}\nOptions:\n${options.map((option, i) => `${i}. ${option}`).join('\n')}\n\nThe owner answered:\n${quoted(answer.words)}`)
  const call = which?.call
  if (typeof call !== 'number' || !Number.isInteger(call) || options[call] === undefined) return null
  const why = theirReason(text(which?.reason), answer.words), proposed = await proposes({ said: answer.said, question, options }, checks, signal)
  return {
    id: pastId(answer), t: answer.at, kind: DECISION_KINDS.find((kind) => kind === asked?.kind) ?? 'other', agent: answer.agent, machine: answer.machine, message: 0,
    question, options, facts: texts(asked?.facts, FACTS), spoken: text(asked?.spoken) || question,
    // No pick was made before they answered, so there is none. What the agent proposed stood there, and the pick learns from it.
    ...(proposed !== undefined && { proposed }), pick: -1, why: '', by: access.model, call, words: answer.words, ...(why && { reason: why }), how: 'typed', called: answer.at, imported: true,
  }
}

export interface Past { close(): Promise<void> }

/** Looks back where that is not done yet, and goes on where it was cut short. By the Chief that thinks. */
export function openPast({ book, reader, decisions, access, checks = access, log, trace, pace, now = Date.now, againMs = AGAIN_MS, quietMs = QUIET_MS }: {
  book: Pick<Book, 'folder' | 'me' | 'forgot'>
  reader: Pick<Reader, 'machines' | 'past'>
  decisions: Pick<Decisions, 'all' | 'past' | 'bringIn' | 'takeBack'>
  access: LookAccess
  /** Ours, for the one word that stays ours whatever they chose: which option their words propose. */
  checks?: LookAccess
  log: Log
  trace: Trace
  pace?: Trace['pace']
  now?: () => number
  againMs?: number
  quietMs?: number
}): Past {
  const file = join(book.folder, 'past.json'), stop = new AbortController(), tries = new Map<string, number>()
  let again: NodeJS.Timeout | undefined

  const read = readState(file, 'cache', jsonObject), started = now(), month = new Date(started - BACK_MS).toISOString()
  // What they had Chief forget is not found again: this file is gone with the rest, and it begins anew from there.
  const since = book.forgot && book.forgot.w > month ? book.forgot.w : month
  const is: Saved = read.state === 'ok' && read.value.pass === PASS ? read.value as unknown as Saved : { pass: PASS, since, until: new Date(started).toISOString(), looked: 0, machines: {} }
  const save = (): void => { atomicWriteFile(file, JSON.stringify(is), 'cache') }

  /** The model is slow or gives no answer, a computer is out of reach, or it is to stop: what is left is looked at later. */
  class Later extends Error {}

  /** What the pick has to go by. */
  const calls = (): number => known({ t: new Date(now()).toISOString() }, [...decisions.past(), ...decisions.all()]).length
  /** [more]: those under way, each of which may be one. */
  const isEnough = (more = 0): boolean => is.looked + more >= LOOKED_MOST || calls() + more >= ENOUGH
  /** How many answers may be under way: none while the model is slow, or does not answer. */
  const room = (): number => { const its = pace?.(); return its === 'usual' ? AT_ONCE : its === undefined ? 1 : 0 }

  const lookAt = async (answer: PastAnswer): Promise<void> => {
    try {
      const decision = await decided(answer, access, stop.signal, quietMs, checks)
      if (decision) decisions.bringIn(decision)
    } catch (error) {
      if (!(error instanceof LookFailed)) throw error
      const id = pastId(answer), isIts = ['timeout', 'model', 'unreadable'].includes(error.kind)
      if (isIts) tries.set(id, (tries.get(id) ?? 0) + 1)
      if ((tries.get(id) ?? 0) < TRIES) throw new Later()
    }
  }

  /** [answers], the newest first. What is saved is how far back all of them are done. */
  const walk = async (answers: PastAnswer[]): Promise<void> => {
    const over = new Set<number>(), running = new Set<Promise<void>>()
    let next = 0, reached = 0, cut: unknown
    const one = async (i: number): Promise<void> => {
      const answer = answers[i]!
      // Kept before a crash had this one's place written down.
      if (!decisions.past().some(({ id }) => id === pastId(answer))) { await lookAt(answer); is.looked++ }
      over.add(i)
      for (; over.has(reached); reached++) is.machines[answers[reached]!.machine] = answers[reached]!.at
      save()
    }
    is.of = Math.min(is.looked + answers.length, LOOKED_MOST)
    save()
    while (next < answers.length && !cut && !stop.signal.aborted && !isEnough()) {
      const most = room()
      if (!most) cut = new Later()
      else if (running.size >= most || isEnough(running.size)) await Promise.race(running)
      else {
        const mine: Promise<void> = one(next++).catch((error: unknown) => { cut ??= error }).finally(() => { running.delete(mine) })
        running.add(mine)
      }
    }
    await Promise.all(running)
    if (cut) throw cut
    is.of = is.looked
  }

  const lookBack = async (): Promise<void> => {
    const older = decisions.past().filter(isOlder)
    for (const { id } of older) decisions.takeBack(id)
    if (older.length) log(`[chief] past: ${older.length} of an older pass are taken back`)
    if (is.isOver || !reader.past) return
    // Another computer's Chief looked back, and what it found is here.
    const isElsewhere = !Object.keys(is.machines).length && decisions.past().some(({ on }) => on !== undefined && on !== book.me)
    const machines = isElsewhere ? [] : reader.machines(), due = machines.filter(({ id, reachable }) => reachable && is.machines[id] !== ALL)
    if (due.length && !isEnough()) {
      if (!room()) throw new Later()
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
    if (is.looked && count) trace({ kind: 'think', title: `Looked back: ${count} ${count === 1 ? 'call' : 'calls'} you made before`, ms: now() - Date.parse(is.until) })
  }

  let working: Promise<void> = Promise.resolve(), wasAway: boolean | undefined
  const begin = (): void => {
    working = lookBack().catch((error: unknown) => {
      if (stop.signal.aborted) return
      const isAway = error instanceof Later
      // Once: a laptop may be off for days.
      if (isAway !== wasAway) log(isAway ? '[chief] past: it goes on later, as the model is slow or out of reach, or a computer is' : `[chief] past: it goes on later (${errorKind(error)})`)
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
