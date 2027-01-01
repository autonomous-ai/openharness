/**
 * What the person decides by typing to their agents: Chief looks back once, and goes on.
 *
 * It looks back at what the person decided by typing to their agents before it was there, over all their computers and all the sessions these
 * still have (collect.ts), the newest first, until every computer has said that there is nothing older. What it reads out of that (read.ts) is what its pick goes by from the first day (recall.ts), and what a model
 * of their own learns from (trainer.ts): somebody new would else be somebody unknown for weeks.
 *
 * It goes on with what they type since then, out of its own record of every agent (listen/). Of 400 answers that one person typed in two and a half days 115 settled something, and 106 of these
 * stood in no decision of Chief's: they had answered before a look was through, or no look brought it (2027-01-01). Each is read some minutes after, as Chief's own way to it goes first, and
 * by the same rules as an old one.
 *
 * Each is kept as a decision that was `imported` (`Decisions.past`). It waits for nobody, and is in no list, light or count.
 *
 * The person's talk goes before all of it, and what Chief looks at now goes before it in the line (brain/reason.ts). While the model is slow nothing is
 * read: on the day this was made it wrote 25 tokens a second in place of 110.
 */
import { basename, join } from 'node:path'
import { setImmediate as others, setTimeout as sleep } from 'node:timers/promises'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'
import type { Book } from '../shared/book.js'
import type { ChiefMessage, Decision, Log, PastAnswer, Reader, Trace } from '../types.js'
import { isOpen } from '../brain/check.js'
import type { Decisions } from '../brain/decisions.js'
import { type LookAccess, LookFailed } from '../brain/reason.js'
import { GIVEN_BY_CHIEF } from '../listen/again.js'
import { BEGAN_LETTERS, clean, SAID_LETTERS, theirs, TOLD } from './collect.js'
import { isHandedOver, isSecretAlone } from './handedOver.js'
import { isOlder, type None, PASS, pastId, read as readOne } from './read.js'
import { flat, isSameCall } from './recall.js'

/** Read at once while the model is as fast as ever, and one while nobody can tell. Nobody waits for it, it goes on for hours, and everybody's Chief asks the same server: with 24 calls at once it took others
 *  three times as long and more (2027-01-01). */
export const AT_ONCE = 2
/** Asked of a computer at once. */
export const PAGE = 200
/** While the model is slow it looks so often whether it still is. */
const SLOW_MS = 30_000
/** So long after the model gave no answer, or a computer was out of reach, it goes on, and twice as long after each time in a row that nothing was read, up to the second. */
const SOON_MS = 10_000, AGAIN_MS = 10 * 60_000
/** An answer that the model fails at so often is left out. */
const TRIES = 3
/** A computer that was not there for so long is not waited for. */
const GONE_MS = 7 * 24 * 60 * 60_000
/** What they typed is read so long after: Chief's own look at it, and what they answer to that, come first. */
const AFTER_MS = 5 * 60_000
/** Another computer that takes the thinking over begins so long before the newest that was kept. */
const DAY_MS = 24 * 60 * 60_000

/** `past.json`: which way of reading it is of (`PASS`; of an older one [typed] and [from] are kept), since when, how many answers it looked at, and for each computer how far back that is done: all since then, or `all` of it.
 *  [isAll]: nothing more is to come. One that says `isOver` in its place had stopped at a thousand decisions, and goes on. [typed]: of what they type since, the number of the last message to each
 *  agent that is done; and [from], from when on that is read of an agent with none, worked out once. */
interface Saved { pass: number; began: string; looked: number; machines: Record<string, string>; isAll?: true; typed?: Record<string, number>; from?: string }
const ALL = 'all'

export interface Past {
  /** Whether the look back is through. What they type since then is read for as long as Chief is there. */
  isOver(): boolean
  close(): Promise<void>
}

/** What a computer has that was not looked at yet, the newest first, a page at a time. */
interface Shelf { id: string; answers: PastAnswer[]; before?: string; more: boolean }

/** What is to be read, or passed over, in its order. [message]: the number of the agent's message that it answers, where Chief's record has it. [done]: it need not be looked at again, nor what came before it. */
interface Item { answer?: PastAnswer; message?: number; done(): void }

/** Without what they handed over: as one of these, or as what they had said before it, of which nobody knows any more what it answered. */
const readable = (answer: PastAnswer): PastAnswer[] => {
  const { said, words, began, form, talk = [] } = answer
  if (!form?.options.some(({ label }) => label === words) && [`${said}\n${form?.question ?? ''}`, ...talk.map(({ text }) => text)].some((one) => isHandedOver(one, words))) return []
  return [{ ...answer, ...(isSecretAlone(began) && { began: '' }), ...(answer.talk && { talk: talk.filter(({ from, text }) => from === 'agent' || !isSecretAlone(text)) }) }]
}

/** Looks back where that is not done yet, and goes on where it was cut short, and with what they type. By the Chief that thinks. [told]: something was kept, or the look back is through. */
export function openPast({ book, reader, decisions, access, checks = access, log, trace, pace, told, read = readOne, now = Date.now, againMs = AGAIN_MS, soonMs = SOON_MS, slowMs = SLOW_MS, afterMs = AFTER_MS }: {
  book: Pick<Book, 'folder' | 'forgot'>
  reader: Pick<Reader, 'machines' | 'past' | 'agents' | 'read' | 'follow'>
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
  afterMs?: number
}): Past {
  const file = join(book.folder, 'past.json'), stop = new AbortController(), tries = new Map<string, number>(), none = new Map<None, number>()
  /** Computers that are there and gave no page the last time they were asked. */
  const silent = new Set<string>()
  let again: NodeJS.Timeout | undefined
  const kept = readState(file, 'cache', jsonObject)
  const is: Saved = kept.state === 'ok' && kept.value.pass === PASS ? kept.value as unknown as Saved : { pass: PASS, began: new Date(now()).toISOString(), looked: 0, machines: elsewhere(), ...(kept.state === 'ok' && { typed: kept.value.typed as Saved['typed'], from: kept.value.from as Saved['from'] }) }
  /** How far back another computer's Chief had come, which did this before: what it kept is here. */
  function elsewhere(): Record<string, string> {
    const far: Record<string, string> = {}
    for (const { id, machine, message, called = '' } of decisions.past()) if (!message && id.startsWith(`t${PASS}-`) && called < (far[machine] ?? '~')) far[machine] = called
    return far
  }
  const save = (): void => { atomicWriteFile(file, JSON.stringify(is), 'cache') }

  /** The model gives no answer, as its message says, a computer is out of reach, or it is to stop: what is left is looked at later. */
  class Later extends Error { constructor(readonly kind = '') { super(kind) } }
  /** How often in a row each of the two stopped with nothing read since the last time. */
  const empty = { back: 0, on: 0 }
  const waits = (which: keyof typeof empty): number => Math.min(againMs, soonMs * 2 ** empty[which]++)

  /** How many answers may be under way: none while the model is slow, or does not answer. */
  const room = (): number => { const its = pace?.(); return its === 'usual' ? AT_ONCE : its === undefined ? 1 : 0 }

  /** Whether it was kept. */
  const lookAt = async (answer: PastAnswer, message = 0): Promise<boolean> => {
    try {
      const found = await read(answer, access, stop.signal, checks)
      if (stop.signal.aborted) return false
      if (typeof found === 'string') { none.set(found, (none.get(found) ?? 0) + 1); return false }
      // It may answer another message than the last, of which Chief has the call itself.
      if (message && isOwn({ agent: answer.agent, message: found.message, words: answer.words, at: Date.parse(answer.at) })) return false
      decisions.bringIn({ ...found, message: found.message || message })
      return true
    } catch (error) {
      if (!(error instanceof LookFailed)) throw error
      const id = pastId(answer), isIts = ['timeout', 'model', 'unreadable'].includes(error.kind)
      if (isIts) tries.set(id, (tries.get(id) ?? 0) + 1)
      if ((tries.get(id) ?? 0) < TRIES) throw new Later(error.kind)
      return false
    }
  }

  /** Reads [items], and says of each that it is done once all before it are, so that a restart loses none. [looked]: at each that was read. [between]: what goes before the next of them, as soon as it is due. Whether that was all of them. */
  const through = async (items: AsyncGenerator<Item>, looked: (isKept: boolean) => void, between?: () => Promise<void>): Promise<boolean> => {
    const under = new Set<Promise<void>>(), order: Array<{ item: Item; isDone: boolean }> = []
    let cut: unknown, isAll = false
    while (!cut && !stop.signal.aborted) {
      if (between && isDue) { await Promise.all(under); await between(); continue }
      const most = room()
      if (!most) { await sleep(slowMs, undefined, { signal: stop.signal }).catch(() => {}); continue }
      if (under.size >= most) { await Promise.race(under); continue }
      const next = await items.next().catch((error: unknown) => { cut = error; return undefined })
      if (!next || stop.signal.aborted) break
      if (next.done) { isAll = true; break }
      const item = next.value, one = { item, isDone: false }
      order.push(one)
      const done = (): void => {
        if (stop.signal.aborted) return
        one.isDone = true
        const first = order.findIndex(({ isDone }) => !isDone)
        for (const { item: its } of order.splice(0, first < 0 ? order.length : first)) its.done()
        save()
      }
      if (!item.answer) { done(); continue }
      const mine: Promise<void> = lookAt(item.answer, item.message).then((isKept) => { if (!stop.signal.aborted) looked(isKept); done() }).catch((error: unknown) => { cut ??= error }).finally(() => { under.delete(mine) })
      under.add(mine)
    }
    await Promise.all(under)
    if (cut) throw cut
    return isAll
  }

  /** What they typed on [ids], the newest of all of them first, and each once: a session that was copied to another computer, or a message they answered twice in
   *  the same words, is one call. What they had Chief forget is not found again: past.json is gone with the rest, and it begins anew from there. */
  async function* newest(ids: string[]): AsyncGenerator<Item> {
    const marks = ({ words, at, said, form }: Pick<PastAnswer, 'words' | 'at'> & Partial<PastAnswer>): string[] => {
      const mine = `${flat(words).slice(0, 200)} ${form?.question ?? ''}`
      return [`${at.slice(0, 16)} ${mine}`, ...(said ? [`${flat(said).slice(-300)} ${mine}`] : [])]
    }
    const seen = new Set(decisions.past().flatMap(({ words = '', called = '' }) => marks({ words, at: called }))), have = new Set(decisions.past().map(({ id }) => id))
    // What they typed since Chief is there stands in its own record (`since`).
    const own = [decisions.all()[0]?.t, is.from].filter((at) => at !== undefined).sort()[0]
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
      const answer = next.answers.shift()!, its = marks(answer), isKnown = have.has(pastId(answer)) || its.some((mark) => seen.has(mark))
      for (const mark of its) seen.add(mark)
      yield { ...(!isKnown && { answer }), done: () => { is.machines[answer.machine] = answer.at } }
    }
  }

  /** From when on what they typed is read of an agent that has no mark: where the look back began to go back. On a computer that takes over, a day before the newest that was kept. */
  const begins = (): string => {
    const newest = kept.state === 'ok' ? '' : decisions.past().reduce((last, { message, called = '' }) => (message > 0 && called > last ? called : last), ''), own = decisions.all()[0]?.t
    return newest ? new Date(Date.parse(newest) - DAY_MS).toISOString() : own && own < is.began ? own : is.began
  }
  /** What they typed to [id] above [mark], oldest first: with none, since [from]. */
  const typedTo = async (id: string, mark: number | undefined, from: string): Promise<ChiefMessage[]> => {
    if (mark !== undefined) return reader.read(id, { after: mark, limit: Infinity, by: 'person' })
    const found: ChiefMessage[] = []
    for (let before: number | undefined; ;) {
      const page = await reader.read(id, { ...(before !== undefined && { before }), limit: PAGE, by: 'person' }), its = page.filter(({ at }) => at >= from)
      found.unshift(...its)
      if (page.length < PAGE || its.length < page.length) return found
      before = page[0]!.n
    }
  }
  /** Chief has that call, or will have it: its own question to that message is open, or it is one that was answered and says which option that was. */
  const isOwn = (its: Parameters<typeof isSameCall>[1]): boolean => decisions.all().some((d) => (isOpen(d) && [d, ...d.also ?? []].some(({ agent, message }) => agent === its.agent && message === its.message))
    || (d.call !== undefined && (d.how === 'typed' || d.how === 'said' || d.how === 'auto') && isSameCall(d, its)))
  /** What they typed to each agent since the last time, the oldest first, as far as it is [afterMs] old. [younger]: told when the first that is not was typed. */
  async function* since(younger: (at: number) => void): AsyncGenerator<Item> {
    const from = is.from ??= begins(), marks = is.typed ??= {}, all = reader.agents()
    // As long as one is out of reach nobody can tell which of its agents are gone.
    if (reader.machines().every(({ reachable }) => reachable)) for (const id of Object.keys(marks)) if (!all.some((agent) => agent.id === id)) delete marks[id]
    // What the look back kept of the same minute: there an agent goes by its session's id.
    const at = (words: string, time: string): string => `${time.slice(0, 16)} ${flat(words).slice(0, 200)}`
    const past = decisions.past(), have = new Set(past.map(({ id }) => id)), old = new Set(past.filter(({ message }) => !message).map(({ words = '', called = '' }) => at(words, called)))
    for (const { id, machine, folder, person } of all) {
      if (person <= (marks[id] ?? 0)) continue
      const typed = await typedTo(id, marks[id], from)
      let before = typed[0] && (await reader.read(id, { before: typed[0].n, limit: 1, by: 'person' }))[0], isYoung = false
      for (const message of typed) {
        if (now() - Date.parse(message.at) < afterMs) { younger(Date.parse(message.at)); isYoung = true; break }
        // What an agent said long ago is looked for from the end of its record on, 18 ms in one of 40,000 messages, and the same process talks with them.
        await others()
        const began = theirs(before?.text ?? '').slice(0, BEGAN_LETTERS), done = (): void => { marks[id] = message.n }
        before = message
        const words = GIVEN_BY_CHIEF.test(message.text) || (book.forgot && message.at <= book.forgot.w) ? '' : theirs(message.text)
        const told = words ? await reader.read(id, { before: message.n, limit: TOLD, by: 'agent' }) : [], said = told.at(-1)
        const wrote = said ? await reader.read(id, { before: message.n, limit: TOLD + 1, by: 'person' }) : [], first = wrote.findLastIndex(({ n }) => n < told[0]!.n)
        const talk = [...told.map(({ n, at: when, text }) => ({ from: 'agent' as const, message: n, at: when, text: clean(text).slice(-SAID_LETTERS) })), ...wrote.slice(Math.max(0, first)).map(({ n, at: when, text }) => ({ from: 'person' as const, message: n, at: when, text: theirs(text).slice(0, BEGAN_LETTERS) }))]
          .filter(({ text }) => text).sort((a, b) => a.message - b.message)
        const [answer] = !said || isOwn({ agent: id, message: said.n, words, at: Date.parse(message.at) }) ? [] : readable({ agent: id, machine, project: basename(folder), at: message.at, said: clean(said.text).slice(-SAID_LETTERS), began, talk, words })
        yield { ...(answer && !have.has(pastId(answer)) && !old.has(at(words, message.at)) && { answer, message: said!.n }), done }
      }
      // Nothing of theirs is left there, or they had typed nothing since then.
      if (!isYoung) yield { done: () => { marks[id] = Math.max(person, typed.at(-1)?.n ?? 0) } }
    }
  }

  const lookBack = async (): Promise<void> => {
    const older = decisions.past().filter(isOlder)
    // Of what they typed since: it is all read once more, also where this is stopped before the last of them.
    if (older.some(({ message }) => message)) { is.typed = {}; save() }
    // Each is written down by itself, in 6 ms: while 1,605 went at once nobody who spoke was heard for 9 s (2027-01-01).
    for (const { id } of older) {
      await others()
      if (stop.signal.aborted) return
      decisions.takeBack(id)
    }
    if (older.length) log(`[chief] past: ${older.length} of an older pass are taken back`)
    if (is.isAll || !reader.past) return
    const left = (): Array<{ id: string; reachable: boolean }> => reader.machines().filter(({ id }) => is.machines[id] !== ALL)
    const ids = left().filter(({ reachable }) => reachable).map(({ id }) => id)
    if (await through(newest(ids), (isKept) => { is.looked++; empty.back = 0; if (isKept) told?.() }, today)) for (const id of ids) if (!silent.has(id)) is.machines[id] = ALL
    if (stop.signal.aborted) return
    if (left().length && now() - Date.parse(is.began) < GONE_MS) { save(); throw new Later() }
    is.isAll = true
    save()
    const count = decisions.past().length
    log(`[chief] past: looked back, ${is.looked} answers looked at, ${count} kept${[...none].map(([why, times]) => `, ${times} ${why}`).join('')}`)
    if (is.looked && count) trace({ kind: 'think', title: `Looked back: ${count} ${count === 1 ? 'call' : 'calls'} you made before`, ms: now() - Date.parse(is.began) })
    told?.()
  }

  /** One round over what they typed since the last. */
  const goOn = async (): Promise<void> => {
    isDue = false
    let looked = 0, count = 0, first = Infinity
    try { await through(since((at) => { first = Math.min(first, at) }), (isKept) => { looked++; empty.on = 0; if (isKept) count++ }) } finally {
      if (!stop.signal.aborted) {
        if (looked) log(`[chief] past: ${looked} answers of today looked at, ${count} kept`)
        if (count) told?.()
      }
    }
    if (first < Infinity) later(first + afterMs - now())
  }

  /** The look back, and what they type: never at once. A look back takes hours, so what they type goes in between. */
  let working: Promise<void> = Promise.resolve(), said: string | undefined
  /** A round is in line already: it reads all that is there by then. */
  let isDue = false, next: NodeJS.Timeout | undefined, nextAt = 0
  const begin = (): void => {
    working = working.then(() => (stop.signal.aborted ? undefined : lookBack())).catch((error: unknown) => {
      if (stop.signal.aborted) return
      const isAway = error instanceof Later, all = reader.machines(), done = all.filter(({ id }) => is.machines[id] === ALL).length
      const line = `[chief] past: it goes on later${isAway ? ', as the model or a computer is out of reach' : ` (${errorKind(error)})`}: ${done} of ${all.length} computers read to the end, ${all.length - done} to go`
      // Once: a laptop may be off for days.
      if (line !== said) log(line)
      said = line
      again = setTimeout(begin, isAway ? waits('back') : againMs)
    })
  }
  /** A round, where one is due still: the look back may have had it in between. */
  const today = async (): Promise<void> => {
    if (stop.signal.aborted || !isDue) return
    await goOn().catch((error: unknown) => {
      if (stop.signal.aborted) return
      const isFirst = !empty.on, isAway = error instanceof Later, ms = isAway ? waits('on') : againMs
      // Once, until something is read again.
      if (isFirst || !isAway) log(`[chief] past: what they typed goes on in ${Math.round(ms / 1000)} s: ${isAway ? `the model gave no answer (${error.kind})` : errorKind(error)}`)
      later(ms)
    })
  }
  const round = (): void => {
    if (isDue) return
    isDue = true
    working = working.then(today)
  }
  const later = (ms: number): void => {
    const at = now() + Math.max(0, ms)
    if (stop.signal.aborted || (next && nextAt <= at)) return
    clearTimeout(next)
    nextAt = at
    next = setTimeout(() => { next = undefined; round() }, at - now())
  }
  const unfollow = reader.follow(({ messages }) => { if (messages.some(({ from }) => from === 'person')) later(afterMs) })
  begin()
  // What came while Chief was not there.
  round()

  return {
    isOver: () => is.isAll === true,
    async close() {
      stop.abort()
      unfollow()
      clearTimeout(again)
      clearTimeout(next)
      await working
    },
  }
}
