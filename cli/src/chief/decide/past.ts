/**
 * Chief looks back, once: at what the person decided by typing to their agents before it was there, over all their computers and all the sessions these
 * still have (collect.ts), the newest first, until every computer has said that there is nothing older. What it reads out of that (read.ts) is what its pick goes by from the first day (recall.ts), and what a model
 * of their own learns from (trainer.ts): somebody new would else be somebody unknown for weeks.
 *
 * Each is kept as a decision that was `imported` (`Decisions.past`). It waits for nobody, and is in no list, light or count.
 *
 * What an older way of reading brought in goes only as its own answer is read anew: Claude Code deletes a session after 30 days, and then that is all there is of it.
 *
 * The person's talk goes before all of it, and what Chief looks at now goes before it in the line (brain/reason.ts). While the model is slow nothing is
 * read: on the day this was made it wrote 25 tokens a second in place of 110.
 */
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'
import type { Book } from '../shared/book.js'
import type { Decision, Log, PastAnswer, Reader, Trace } from '../types.js'
import type { Decisions } from '../brain/decisions.js'
import { type LookAccess, LookFailed } from '../brain/reason.js'
import { isHandedOver, isSecretAlone } from './handedOver.js'
import { flat, LOOK, markOf, type None, read as readOne, readFrom } from './read.js'

/** Read at once while the model is as fast as ever, and one while nobody can tell. */
export const AT_ONCE = 4
/** Asked of a computer at once. */
export const PAGE = 200
/** While the model is slow it looks so often whether it still is. */
const SLOW_MS = 30_000
/** It goes on later where the model gives no answer, or a computer is out of reach. An answer that the model fails at so often is left out. */
const AGAIN_MS = 10 * 60_000
const TRIES = 3
/** The first times after a start: no other computer is within reach at the moment that Chief begins, and one that has just come on still reads what it has. */
const SOON_MS = 10_000, SOON = 3
/** A computer that was not there for so long is not waited for. */
const GONE_MS = 7 * 24 * 60 * 60_000

/** `past.json`: which look back it is (`LOOK`), since when, how many answers it looked at, and for each computer how far back that is done: all since then, or `all` of it.
 *  [isAll]: nothing more is to come, since [ended]. */
interface Saved { pass: string; began: string; looked: number; machines: Record<string, string>; isAll?: true; ended?: string }
const ALL = 'all'

export interface Past {
  /** Whether nothing more of it is to come. */
  isOver(): boolean
  /** When that was, ISO: their own model learns from it then (trainer.ts). */
  ended(): string | undefined
  close(): Promise<void>
}

/** What a computer has that was not looked at yet, the newest first, a page at a time. */
interface Shelf { id: string; answers: PastAnswer[]; before?: string; more: boolean }

/** Without what they handed over: as one of these, or as what they had said before it, of which nobody knows any more what it answered. */
const readable = (answer: PastAnswer): PastAnswer[] => {
  const { said, words, began, form } = answer
  if (!form?.options.some(({ label }) => label === words) && isHandedOver(`${said}\n${form?.question ?? ''}`, words)) return []
  return [isSecretAlone(began) ? { ...answer, began: '' } : answer]
}

/** Looks back where that is not done yet, and goes on where it was cut short. By the Chief that thinks. [told]: of each it kept, and of the end. */
export function openPast({ book, reader, decisions, access, checks = access, log, trace, pace, told, read = readOne, now = Date.now, againMs = AGAIN_MS, soonMs = SOON_MS, slowMs = SLOW_MS }: {
  book: Pick<Book, 'folder' | 'forgot'>
  reader: Pick<Reader, 'machines' | 'past'>
  decisions: Pick<Decisions, 'all' | 'past' | 'bringIn' | 'takeBack'>
  access: LookAccess
  /** Ours, for the one word that stays ours whatever they chose (read.ts). */
  checks?: LookAccess
  log: Log
  trace: Trace
  pace?: Trace['pace']
  told?: () => void
  read?: typeof readOne
  now?: () => number
  againMs?: number
  soonMs?: number
  slowMs?: number
}): Past {
  const file = join(book.folder, 'past.json'), stop = new AbortController(), tries = new Map<string, number>(), none = new Map<None, number>()
  /** Computers that are there and gave no page the last time they were asked. */
  const silent = new Set<string>()
  let again: NodeJS.Timeout | undefined
  const kept = readState(file, 'cache', jsonObject)
  const is: Saved = kept.state === 'ok' && kept.value.pass === LOOK ? kept.value as unknown as Saved : { pass: LOOK, began: new Date(now()).toISOString(), looked: 0, machines: elsewhere() }
  /** How far back another computer's Chief had come, which did this before: what it kept is here. What an older way of reading passed over is still to be looked at. */
  function elsewhere(): Record<string, string> {
    const far: Record<string, string> = {}
    for (const { id, machine, called = '' } of decisions.past()) if (readFrom({ id })?.isOlder === false && called < (far[machine] ?? '~')) far[machine] = called
    return far
  }
  const save = (): void => { atomicWriteFile(file, JSON.stringify(is), 'cache') }

  /** The model gives no answer, a computer is out of reach, or it is to stop: what is left is looked at later. */
  class Later extends Error {}

  /** How many answers may be under way: none while the model is slow, or does not answer. */
  const room = (): number => { const its = pace?.(); return its === 'usual' ? AT_ONCE : its === undefined ? 1 : 0 }

  /** By what else the same answer is known: a session that was copied to another computer may have another id there. */
  const marks = ({ words, at, said, form }: Pick<PastAnswer, 'words' | 'at'> & { said?: string; form?: { question: string } }): string[] => {
    const mine = `${flat(words).slice(0, 200)} ${form?.question ?? ''}`
    return [`${at.slice(0, 16)} ${mine}`, ...(said ? [`${flat(said).slice(-300)} ${mine}`] : [])]
  }
  /** The same of a decision, which does not say whether it was a form's. */
  const marksOf = ({ words = '', called = '', question }: Decision): string[] => [undefined, { question }].flatMap((form) => marks({ words, at: called, form }))
  /** Of each older one, kept: there may be thousands, and each answer is held against all of them. */
  const olderMarks = new Map<string, string[]>()
  /** What an older way of reading made of [answer], here or on another computer, is taken back. */
  const takeBackOlder = (answer: PastAnswer): void => {
    const mark = markOf(answer), its = new Set(marks(answer))
    for (const d of decisions.past()) {
      const from = readFrom(d)
      if (!from?.isOlder) continue
      if (!olderMarks.has(d.id)) olderMarks.set(d.id, marksOf(d))
      if (from.mark === mark || olderMarks.get(d.id)!.some((one) => its.has(one))) decisions.takeBack(d.id)
    }
  }

  const lookAt = async (answer: PastAnswer): Promise<void> => {
    try {
      const found = await read(answer, access, stop.signal, checks)
      if (stop.signal.aborted) return
      if (typeof found === 'string') none.set(found, (none.get(found) ?? 0) + 1)
      else for (const one of found) decisions.bringIn(one)
      takeBackOlder(answer)
      if (typeof found !== 'string') told?.()
    } catch (error) {
      if (!(error instanceof LookFailed)) throw error
      const mark = markOf(answer), isIts = ['timeout', 'model', 'unreadable'].includes(error.kind)
      if (isIts) tries.set(mark, (tries.get(mark) ?? 0) + 1)
      if ((tries.get(mark) ?? 0) < TRIES) throw new Later()
    }
  }

  /** What they typed on [ids], the newest of all of them first, and each once: a session that was copied to another computer, or a message they answered twice in
   *  the same words, is one call. What they had Chief forget is not found again: past.json is gone with the rest, and it begins anew from there. */
  async function* newest(ids: string[]): AsyncGenerator<{ answer: PastAnswer; isKnown: boolean }> {
    // What an older way of reading brought in is not known: it is read once more.
    const read = decisions.past().filter((d) => readFrom(d)?.isOlder === false), seen = new Set(read.flatMap(marksOf)), have = new Set(read.map((d) => readFrom(d)!.mark))
    // What they decided since Chief is there it saw itself.
    const own = decisions.all()[0]?.t
    const shelves: Shelf[] = ids.map((id) => ({ id, answers: [], before: is.machines[id] ?? own, more: true }))
    for (;;) {
      await Promise.all(shelves.map(async (shelf) => {
        while (!stop.signal.aborted && !shelf.answers.length && shelf.more) {
          const page = await reader.past!(shelf.id, { before: shelf.before, limit: PAGE })
          if (stop.signal.aborted) return
          if (!page) {
            // It still reads, most likely, and the newest of all of them go first: it is waited for once. One whose Harness is older has none to give
            // for as long as nobody updates it, and nobody else's wait for that.
            if (!silent.has(shelf.id)) { silent.add(shelf.id); throw new Later() }
            shelf.more = false
            continue
          }
          silent.delete(shelf.id)
          const since = page.answers.filter(({ at }) => !book.forgot || at > book.forgot.w)
          shelf.answers = since.flatMap(readable)
          shelf.before = page.answers.at(-1)?.at
          shelf.more = page.more && since.length === page.answers.length
        }
      }))
      const next = shelves.filter(({ answers }) => answers.length).sort((a, b) => b.answers[0]!.at.localeCompare(a.answers[0]!.at))[0]
      if (!next) return
      const answer = next.answers.shift()!, its = marks(answer), isKnown = have.has(markOf(answer)) || its.some((mark) => seen.has(mark))
      for (const mark of its) seen.add(mark)
      yield { answer, isKnown }
    }
  }

  /** Reads them, the newest first. What is saved is how far back all of them are done. */
  const walk = async (ids: string[]): Promise<void> => {
    const answers = newest(ids), under = new Set<Promise<void>>(), order: Array<{ machine: string; at: string; isDone: boolean }> = []
    let cut: unknown, isAll = false
    while (!cut && !stop.signal.aborted) {
      const most = room()
      if (!most) { await sleep(slowMs, undefined, { signal: stop.signal }).catch(() => {}); continue }
      if (under.size >= most) { await Promise.race(under); continue }
      const next = await answers.next().catch((error: unknown) => { cut = error; return undefined })
      if (!next || stop.signal.aborted) break
      if (next.done) { isAll = true; break }
      const { answer, isKnown } = next.value, one = { machine: answer.machine, at: answer.at, isDone: false }
      order.push(one)
      const done = (): void => {
        if (stop.signal.aborted) return
        one.isDone = true
        const first = order.findIndex(({ isDone }) => !isDone)
        for (const { machine, at } of order.splice(0, first < 0 ? order.length : first)) is.machines[machine] = at
        save()
      }
      if (isKnown) { done(); continue }
      const mine: Promise<void> = lookAt(answer).then(() => { is.looked++; done() }).catch((error: unknown) => { cut ??= error }).finally(() => { under.delete(mine) })
      under.add(mine)
    }
    await Promise.all(under)
    if (cut) throw cut
    if (isAll) for (const id of ids) if (!silent.has(id)) is.machines[id] = ALL
  }

  const lookBack = async (): Promise<void> => {
    if (is.isAll || !reader.past) return
    const left = (): Array<{ id: string; reachable: boolean }> => reader.machines().filter(({ id }) => is.machines[id] !== ALL)
    await walk(left().filter(({ reachable }) => reachable).map(({ id }) => id))
    if (stop.signal.aborted) return
    if (left().length && now() - Date.parse(is.began) < GONE_MS) { save(); throw new Later() }
    is.isAll = true
    is.ended = new Date(now()).toISOString()
    save()
    const count = decisions.past().length
    log(`[chief] past: looked back, ${is.looked} answers looked at, ${count} kept${[...none].map(([why, times]) => `, ${times} ${why}`).join('')}`)
    if (is.looked && count) trace({ kind: 'think', title: `Looked back: ${count} ${count === 1 ? 'call' : 'calls'} you made before`, ms: now() - Date.parse(is.began) })
    told?.()
  }

  let working: Promise<void> = Promise.resolve(), said: string | undefined, soon = SOON
  const begin = (): void => {
    working = lookBack().catch((error: unknown) => {
      if (stop.signal.aborted) return
      const isAway = error instanceof Later, all = reader.machines(), done = all.filter(({ id }) => is.machines[id] === ALL).length
      const line = `[chief] past: it goes on later${isAway ? ', as the model or a computer is out of reach' : ` (${errorKind(error)})`}: ${done} of ${all.length} computers read to the end, ${all.length - done} to go`
      // Once: a laptop may be off for days.
      if (line !== said) log(line)
      said = line
      again = setTimeout(begin, isAway && soon-- > 0 ? soonMs : againMs)
    })
  }
  begin()

  return {
    isOver: () => is.isAll === true,
    ended: () => is.ended,
    async close() {
      stop.abort()
      clearTimeout(again)
      await working
    },
  }
}
