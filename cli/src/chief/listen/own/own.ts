/**
 * What this computer's agents say, read from their own conversations as they grow, and written down (kept.ts): each message
 * with its number and how far its conversation was read, in one line. So after a crash at any byte it goes on from the last
 * line there is: no message is lost, and none is there twice.
 */
import { createHash, randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { AgentEngine } from '../../../engines/types.js'
import { errorKind } from '../../../lib/log.js'
import { atomicWriteJson, jsonObject, pauseSync, requireState } from '../../../lib/secureState.js'
import { isOutsideId, type Given } from '../../shared/outsideFile.js'
import type { ChiefMessage, Log } from '../../types.js'
import type { Standing, Word } from '../history.js'
import { isFileName, Kept, KEPT_BYTES, shared, type KeptLine, type Mark, type Reached } from '../kept.js'
import { BACK_MAX, Files, type FileNews, type FilePlace, type FilesDeps } from './files.js'
import { agentWords, BACK_MOST, messageIn, PRESSED, programWords, PROGRAMS } from '../theirs.js'
import { historyOf, Lines, timeOf } from './lines.js'
import type { OpenStores, Place, StoreNews } from './types.js'
import { givenAs, isMarked, isOurs, isPressed, isUnsure, PRESSED_MS, promptDigest, stretchesOf, Whose, type About, type Decided, type Doubt, type HeldBy, type Line, type OutsideTimes, type Stretch, type Waiting } from './whose.js'

/** An agent's conversation: in a file of its own, or in a store with others; with neither, its words may not be read now. */
export interface Conversation { agent: string; engine: string; session: string; path?: string; store?: string }
/** A conversation that Harness has. */
export interface Held extends HeldBy { engine: string; session: string }
/** An agent outside Harness, and when what is typed to it is the person's. */
export interface Outsider extends OutsideTimes { agent: string; engine: string; session: string }

/** Whose conversations are read. Harness's own agents come first in the list: of two with one conversation the first is it. */
export interface Source {
  list(): Promise<Conversation[]>
  /** Calls [changed] when the list may be another, until the returned function is called. */
  follow(changed: () => void): () => void
  /** Every agent outside Harness, also one whose conversation Harness has by now; and what Harness has. Neither: there are none. */
  outsiders?(): Outsider[]
  held?(): Held[]
}

/** What an agent's turn stands at. Never the call itself: a command it may still ask leave for is told to nobody. */
export type OwnStanding = Omit<Standing, 'call'>
/** How an agent stands, for how often its file is looked at: `untold` where nothing tells of a change. */
export type Stands = 'work' | 'rest' | 'untold'

/** News of an agent. `standing`: what it stands at now. `hasCalled`: a command of it ran. `tookBack`: the numbers of lines that
 *  were told as the person's and are not. */
export interface OwnNews { agent: string; messages: ChiefMessage[]; standing?: OwnStanding; hasCalled?: true; tookBack?: number[] }

/** Words that stand in no conversation of the agent's: what another told it at a call of its, or what is only on its screen. */
export interface Added extends Omit<ChiefMessage, 'n' | 'update' | 'onScreen'> {
  /** What it stands for, where that is no message: the question or the hold, and since when that is, where it is known. */
  about?: string
  since?: string
}

export interface Own {
  follow(told: (news: OwnNews) => void): () => void
  standing(agent: string): OwnStanding | undefined
  /** [agent] stands so now. Resolves once all that its conversation has by now is written and told, as far as it can be. */
  stands(agent: string, how: Stands): Promise<void>
  /** Has [lines] written and told as any other of its words, each once: another agent's message by its id, and what it asks where
   *  that is not its newest line already. False: words before them can't be written yet, and news of it tells when they are. */
  add(agent: string, lines: readonly Added[]): boolean
  /** Takes its words. What it said until now is not written once this returns, read already or not. */
  forget(agent: string): void
  /** Every agent there are words of here, also one that is long gone. */
  kept(): string[]
  /** Those that had a conversation before [agent], which had it last. */
  before(agent: string): string[]
  /** Who had a conversation last, as far as Own has known. */
  hadLast(one: Pick<Conversation, 'engine' | 'session'>): string | undefined
  /** They ask about [agent]: what a start left unread of it is read (ITS_MOST). Resolves once it is. */
  ask(agent: string): Promise<void>
  /** Whether they talk with Chief now: nothing long is begun meanwhile. */
  talks(isOn: boolean): void
  /** Resolves once all that the source has is read to its end. */
  settled(): Promise<void>
  close(): Promise<void>
}

export interface OwnOptions {
  folder: string
  /** The daemon's folder: its files tell whose words some are (whose.ts). */
  data: string
  machine: string
  source: Source
  stores: OpenStores
  log: Log
  now(): number
  /** When the person last had everything forgotten, by the clock of the computer they said it at: what was said by then is
   *  read with, and neither written nor told. Asked once: whoever forgets ends this, clears the folder and opens it anew. */
  forgotten(): string | undefined
}
/** Swapped in tests. */
export interface OwnParts extends Pick<FilesDeps, 'watcher' | 'every'> { after?(ms: number, act: () => void): () => void }

/** How long one conversation's first reading may hold up the next one's: a drive that does not answer holds up its own alone. */
const FIRST_MS = 20_000
/** What is read at first of those outside Harness, whom a start may find a hundred of, each with a long day behind it: of each its last [ITS_MOST] bytes, the
 *  newest first, and all together [ALL_MOST] in an hour. Of the others only what comes is heard, and what there was once they ask about that agent. While
 *  they talk with Chief no more than [FEW] is read of one. */
const ITS_MOST = 2_000_000, ALL_MOST = 60 * 1024 * 1024, SPENT_MS = 3_600_000
const FEW = 64 * 1024
/** How long a drive may take to say how long a file is. */
const SIZE_MS = 1_000
/** When it is tried again after words could not be written: a full disk, or Chief's folder gone. Doubled each time. */
const AGAIN_MS = 1_000
const AGAIN_MAX_MS = 60_000
/** How often, and after how long each time, `own.json` is read again when that fails: a scanner on Windows may hold it. */
const TRIES = 10
const TRY_MS = 100
/** What a conversation's first reading goes back, as Files has it. */
const DAY_MS = 86_400_000
/** The times of what was kept before a place was kept with it are up to some seconds off. */
const OFF_MS = 60_000
/** How often what is too old is taken out of this computer's words; and they may take half of what all may, as the other
 *  computers' may, which the devices' process takes out (shared/words.ts). */
const PRUNE_MS = 6 * 3_600_000
const ITS_BYTES = KEPT_BYTES / 2
/** How many numbers are given for one write of `own.json`. */
const AHEAD = 1_000
/** Of how many agents whose words were forgotten, and of how many conversations, it is known. */
const FORGOTTEN_MAX = 1_000
const TALKS_MAX = 2_000
/** Of how many prompts that an agent had a schedule ask, and of how many agents that did, it is known. */
const SCHEDULED_MAX = 50
const SCHEDULERS_MAX = 200
/** How long an answer waits, with all that comes after it, for keys another agent may have pressed to be written down; and what
 *  the person may have written, for a file of the daemon's that can't be read. */
const KEYS_MS = 1_000
/** Of so many words that Harness gave it is known that they came. */
const CAME_MOST = 1_000
/** The same of what was typed after its agent outside Harness was last known to run: as the devices' process starts it knows of none
 *  whether it does until its first scan of this computer is in, some seconds later. */
const RUNS_MS = 30_000
/** How far back what is kept of an agent is gone through for what was typed as the person was away: by the starts of its lines alone. */
const LATE_MOST = 20_000
/** An agent of Harness is seen to be left so much later at most: its registry is looked at once a second (harness.ts). */
const LEFT_MS = 1_500
/** Of so many conversations that Harness let go of it is known when, until an agent outside may have them. */
const LEFT_MOST = 200

/** How far a conversation was read, and when that was said. */
interface Since { to?: Reached; at: string }
/** `own.json`. [run]: the letters that name the count, others whenever a number could come out lower than one given before.
 *  [n]: no number above it was given. [reached]: of agents whose words were forgotten, and when that was. [talks]: which
 *  agents had a conversation, the last one last: another goes on where it was. [forgot]: when the person had everything
 *  forgotten ([mark], as it was told), and until when that counts by this computer's clock: a mark from one that is ahead
 *  counts until it was first met here, or all that is said until then would be lost. [asks]: by agent, what it had a schedule
 *  ask, by a digest alone (whose.ts `promptDigest`). [stretches]: by conversation, of each that an agent outside Harness had. */
interface Saved { forgot?: { mark: string; until: string }; run: string; n: number; reached: Record<string, Since | undefined>; talks: Record<string, string[] | undefined>; asks?: Record<string, string[] | undefined>; stretches?: Record<string, Stretch[] | undefined> }
const isRecord = (value: unknown): boolean => typeof value === 'object' && value !== null
const isSaved = (value: Partial<Saved>): value is Saved => typeof value.run === 'string' && Number.isSafeInteger(value.n) && isRecord(value.reached) && isRecord(value.talks)

interface Reading extends Conversation {
  key: string
  /** The name of its conversation in what is written. */
  talk: string
  lines?: Lines
  /** How far it was read, whether it said anything there or not. */
  reached?: Reached
  /** When the last line read was written; empty before any told it. */
  at: string
  /** Where it goes on: what comes before is only read with, never written again. */
  resume?: Reached
  /** What of it was written before, when some of it is read again: by its words, when each was said. */
  written?: Map<string, string[]>
  /** The same of what was kept before a place was: how often each is there, as its time is not the line's own. */
  unplaced?: Map<string, number>
  /** Its file is another since, or was written anew: up to this byte only what was said after [at] is new. */
  anew?: { to: number; at: string }
  /** Cursor's words, whose lines tell no time and come again whenever an earlier one is another, by the byte of their line. */
  words?: Array<{ at: number; key: string }>
  /** Cursor's file is read from its start: what waits is cut to what is new, and written once all is read. */
  isUncut: boolean
  /** Some of it was written before. */
  isMet: boolean
  /** While above 0, what there was before is still being read: what it stands at is not known. */
  catchingUp: number
  /** While above 0, what there was before its words were forgotten is still being read: of lines that tell no time. */
  passingOver: number
  waiting: Waiting[]
  /** While something waits before it is told whose it is: ends that. [holdsFor]: how long it waits. */
  stopHolding?: () => void
  holdsFor?: number
  /** Called once nothing waits so. */
  released: Array<() => void>
  /** When the question that stands, or the first of several, was asked, in ms. */
  asked?: number
  standing?: OwnStanding
  hasCalled: boolean
  isDue: boolean
}
/** Words of [agent]'s to be written, which [one] was read for. [decided]: once it is told whose they are. [from]: once they were
 *  tried, the last number given before theirs. */
interface Debt { agent: string; one?: Reading; waiting: Waiting[]; decided?: Decided; from?: number }

interface Look { agent: string; stop: () => void }

const afterMs = (ms: number, act: () => void): (() => void) => {
  const timer = setTimeout(act, ms)
  timer.unref()
  return () => clearTimeout(timer)
}
/** What a message is known by. Another's words may have been taken for the person's: both have one author here. */
const wordsKey = (from: string, text: string): string => createHash('sha256').update(`${from === 'other' ? 'person' : from}\n${text}`).digest('base64')
/** The same of one as it is read, by each way it may be kept (theirs.ts). */
const keysOf = ({ from, text }: Word): string[] => (from === 'person' || from === 'other' ? [...new Set([text, programWords(text), agentWords(text)])] : [text]).map((words) => wordsKey(from, words))
/** Not the engine's name nor the conversation's id: a search goes through the whole line (kept.ts `Reached`). */
const talkOf = ({ engine, session }: Pick<Conversation, 'engine' | 'session'>): string => createHash('sha256').update(`${engine}\n${session}`).digest('hex').slice(0, 16)
/** Whether its lines tell no time, ever. Of another engine's, one that tells none is of the time of the one before it:
 *  Amp's plugin writes it where a turn starts and ends. */
const isTimeless = ({ engine }: Conversation): boolean => engine === 'cursor'
/** Whether its conversation began after [time]. By the folder of its own that Cursor makes for it: its file is another at
 *  every step, and so tells nothing. What is not there yet is to begin. */
function isNewSince({ path, session }: Conversation, time: string): boolean {
  const folder = dirname(path!)
  if (basename(folder) !== session) return false
  const made = statSync(folder, { throwIfNoEntry: false })?.birthtimeMs
  return made === undefined || made > Date.parse(time)
}
/** What `own.json` holds; null when there is none, or none that is whole. Throws when it cannot be read: another count could
 *  give numbers again that this one gave. */
function savedIn(file: string): Partial<Saved> | null {
  for (let tries = 1; ; tries++) {
    try { return requireState(file, jsonObject, 'cache') as Partial<Saved> | null } catch (error) { if (tries === TRIES) throw error }
    pauseSync(TRY_MS)
  }
}
const isAt = (place: Place): place is FilePlace => 'at' in place
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

export function openOwn({ folder, data, machine, source, stores: openStores, log, now, forgotten }: OwnOptions, { after = afterMs, ...parts }: OwnParts = {}): Own {
  const said = new Set<string>()
  const sayOnce = (line: string): void => { if (!said.has(line)) { said.add(line); log(line) } }
  const kept = new Kept(folder), whose = new Whose(data, kept, machine, log, now), stateFile = join(folder, 'own.json'), before = savedIn(stateFile)
  const saved: Saved = before && isSaved(before) ? before : { run: randomBytes(8).toString('hex'), n: 0, reached: {}, talks: {} }
  /** The last number given, one count for all agents here. From the clock's seconds: above every number of the time when each
   *  agent had its own, so no decision points at another message. The highest there is counts too, for a clock set back. */
  let count = Math.max(kept.highest((error) => sayOnce(`[chief] listen: an agent's words could not be read · ${errorKind(error)}`)), saved.n, Math.floor(now() / 1000))
  const readings = new Map<string, Reading>(), byKey = new Map<string, Reading>(), followers = new Set<(news: OwnNews) => void>()
  /** How each agent stands, by whoever is told: a file that is followed anew is not known to. */
  const stood = new Map<string, Stands>()
  /** What its followers know each agent to stand at. */
  const toldOf = new Map<string, OwnStanding>()
  /** One an agent at most: it is read on once these are written. */
  const debts = new Map<string, Debt>()
  /** Answers that are the person's as far as is known, by their numbers, and are looked at once more. */
  const looks = new Map<number, Look>()
  const failures = new Map<string, { times: number; stop: () => void }>()
  /** By which times what is kept of each agent outside was last gone through (`takeBackLate`). */
  const wentThrough = new Map<string, string>()
  /** Of each conversation: which agent of Harness let go of it last, since when at the earliest, and when that was seen. */
  const left = new Map<string, { agent: string; from: string; to: string }>()
  /** What nobody can tell yet of each agent outside. */
  let doubts = new Map<string, Doubt>()
  /** Those outside of which there is more than was read, and the last that was kept of each by then. */
  const unreadOf = new Map<string, number>()
  /** Those they ask about, to be read whatever was read before. */
  const askedFor = new Set<string>()
  let spent = 0, spentFrom = -Infinity, isTalking = false
  let keys = 0, isClosed = false, isAsked = false, hasMet = false, work = Promise.resolve(), pruning = Promise.resolve(), stopPruning = (): void => {}

  /** The time so many ms before now. */
  const timeBefore = (ms: number): string => new Date(now() - ms).toISOString()
  const unread = ({ engine }: Conversation, error: unknown): void => sayOnce(`[chief] listen: a conversation of ${engine} could not be read · ${errorKind(error)}`)
  /** What comes from a file or a store must not throw there: the one that reads it would take that for its own failure. */
  const safely = (one: Reading, act: () => void): void => {
    try { act() } catch (error) { sayOnce(`[chief] listen: a conversation of ${one.engine} was not understood · ${errorKind(error)}`) }
  }
  /** On disk before any number of it is given: after a crash or a power cut the count goes on above them all, also above
   *  those that only another computer has by then. [more]: how many are given at once. */
  const save = (more = 0): void => {
    const n = count + more + AHEAD
    atomicWriteJson(stateFile, { ...saved, n } satisfies Saved, 'cache', { durable: true })
    saved.n = n
  }
  const mark = forgotten()
  if (mark !== undefined && mark !== saved.forgot?.mark) {
    saved.forgot = { mark, until: new Date(Math.min(Date.parse(mark), now())).toISOString() }
    save()
  }
  /** What it stands at is not known before all is read, nor told before what waits is: until then it is what it was. */
  const standingOf = (one: Reading): OwnStanding | undefined => (one.catchingUp || one.stopHolding ? toldOf.get(one.agent) : one.standing)
  const tell = (agent: string, one: Reading | undefined, messages: KeptLine[], tookBack: number[] = []): void => {
    const standing = one && standingOf(one), hasCalled = one?.hasCalled
    if (!messages.length && !hasCalled && !tookBack.length && isSame(standing, toldOf.get(agent))) return
    if (standing) toldOf.set(agent, standing)
    else toldOf.delete(agent)
    if (one) one.hasCalled = false
    const news: OwnNews = { agent, messages: messages.map(shared), ...(standing ? { standing } : {}), ...(hasCalled ? { hasCalled } : {}), ...(tookBack.length ? { tookBack } : {}) }
    for (const told of [...followers]) try { told(news) } catch (error) { log(`[chief] listen: news was not taken · ${errorKind(error)}`) }
  }

  /** Tries [act] again for [agent] later: later each time, by its own failures alone. */
  const again = (agent: string, act: () => void): void => {
    const times = failures.get(agent)?.times ?? 0
    failures.get(agent)?.stop()
    failures.set(agent, { times: times + 1, stop: after(Math.min(AGAIN_MAX_MS, AGAIN_MS * 2 ** times), act) })
  }
  const recovered = (agent: string): void => { failures.get(agent)?.stop(); failures.delete(agent) }

  /** Until when what [agent] said is forgotten, with everything or by itself; empty when it never was. */
  const forgottenUntil = (agent: string): string => [saved.forgot?.until ?? '', saved.reached[agent]?.at ?? ''].sort()[1]
  /** Whether what was said [at] is forgotten. [hasTime]: its line tells it. One that does not is of before as long as what
   *  there was then is still being read. */
  const isForgotten = (one: Reading, at: string, hasTime = true): boolean =>
    at <= forgottenUntil(one.agent) || (!hasTime && one.passingOver > 0)
  /** Keeps how far the conversation of an agent was read whose words are forgotten until [at]. */
  const pass = (agent: string, to: Reached | undefined, at: string): void => {
    saved.reached = Object.fromEntries([...Object.entries(saved.reached).filter(([id]) => id !== agent), [agent, { ...(to ? { to } : {}), at }]].slice(-FORGOTTEN_MAX))
    save()
  }
  /** Whether this was written before, where some is read again: by when it was said, if its line tells. */
  const wasWritten = (one: Reading, keys: string[], at: string | null): boolean => {
    for (const key of keys) {
      const times = one.written?.get(key), i = !times ? -1 : at === null ? times.length - 1 : times.lastIndexOf(at)
      if (i >= 0) { times!.splice(i, 1); return true }
    }
    const key = keys.find((other) => one.unplaced?.get(other))
    if (key !== undefined) one.unplaced!.set(key, one.unplaced!.get(key)! - 1)
    return key !== undefined
  }
  /** Adds to `written` what there is on disk of [agents], said at [since] or after. Newest first, and so are the times of each. */
  const readWritten = (one: Reading, agents: Iterable<string>, isIts: (line: KeptLine) => boolean, since = ''): void => {
    const written = one.written ??= new Map<string, string[]>()
    for (const agent of agents) kept.findAll(machine, agent, (line) => {
      if (!isIts(line)) return false
      const key = wordsKey(line.from, line.text)
      if (line.p) written.set(key, [...written.get(key) ?? [], line.at])
      else (one.unplaced ??= new Map<string, number>()).set(key, (one.unplaced.get(key) ?? 0) + 1)
      return false
    }, '', Infinity, since)
  }

  /** [marked]: whether its engine marks a prompt as no person's. [ours]: whether Harness put it in for them. */
  const wait = (one: Reading, { from, text, cut, program, update, prompt, answers }: Word, at: string, p: Reached, hasTime: boolean, marked: () => boolean, ours: () => boolean = () => false, isQueued = false): void => {
    one.waiting.push({
      // In this order: a search takes a line's time and author from its start, and `update` from its end (search.ts).
      line: { at, from, text, ...(cut ? { cut } : {}), ...(program ? { program } : {}), p, ...(update ? { update } : {}) }, hasTime,
      // Now: only a schedule that was set before it can have asked it.
      ...(prompt === undefined ? {} : { prompt, isMarked: marked() || [...agentsOf(one)].some((agent) => saved.asks?.[agent]?.includes(promptDigest(text))), ...(ours() ? { isOurs: true } : {}), ...(isQueued ? { isQueued } : {}) }),
      ...(answers ? { asked: one.asked ?? (Date.parse(one.waiting.at(-1)?.line.at ?? kept.find(machine, one.agent, ({ aside }) => !aside)?.at ?? '') || 0) } : {}),
    })
  }
  /** Keeps what [one] had a schedule ask: on disk before the next word that is written. Before that it would be read again. */
  const keepAsked = ({ agent }: Reading, prompts: readonly string[] = []): void => {
    if (!prompts.length) return
    // One that is set again is the newest.
    const had = saved.asks?.[agent] ?? [], set = new Set(prompts.map(promptDigest)), asks = [...had.filter((one) => !set.has(one)), ...set].slice(-SCHEDULED_MAX)
    if (isSame(asks, had)) return
    saved.asks = Object.fromEntries([...Object.entries(saved.asks ?? {}).filter(([id]) => id !== agent), [agent, asks]].slice(-SCHEDULERS_MAX))
    // Has the next number wait for a write.
    saved.n = 0
  }
  /** Keeps since when a question stands in [one], as of what was said [at]: [said] may have answered it. */
  const keepQuestion = (one: Reading, said: readonly Word[], at: string, standing: Standing | undefined): void => {
    if (standing?.asked) one.asked ??= Date.parse(at)
    else if (said.some(({ answers, prompt }) => answers || prompt !== undefined)) one.asked = undefined
  }
  /** What one read of the disk gave is written at once: the lines of it all come before anything else runs. */
  const due = (one: Reading, standing: Standing | undefined): void => {
    one.standing = standing && { id: standing.id, ...(standing.asked ? { asked: standing.asked } : {}) }
    if (one.isDue) return
    one.isDue = true
    queueMicrotask(() => { one.isDue = false; if (byKey.get(one.key) === one) flush(one) })
  }
  /** Which words that Harness gave have come, and where: `<agent> <when> <digest>`. */
  const came = new Map<string, string>()
  /** Those out of its engine's queue that Harness put there are the person's: by now that may be known. */
  const placeQueued = (one: Reading): void => {
    const queued = one.waiting.filter(({ isQueued, isOurs }) => isQueued && !isOurs)
    if (!queued.length) return
    const given = source.outsiders?.().find(({ agent }) => agent === one.agent)?.given ?? [], keyOf = ({ at, words }: Given): string => `${one.agent} ${at} ${words}`
    for (const waiting of queued) {
      const place = JSON.stringify(waiting.line.p), its = givenAs(waiting, given.filter((each) => [undefined, place].includes(came.get(keyOf(each)))))
      if (!its) continue
      came.set(keyOf(its), place)
      if (came.size > CAME_MOST) came.delete(came.keys().next().value!)
      waiting.isOurs = true
      waiting.isMarked = false
    }
  }
  /** The devices' process tells of what it gave as it does, and that may be here only after the turn it began. */
  const isUnplaced = ({ line, isQueued, isOurs }: Waiting): boolean => isQueued === true && !isOurs && now() - Date.parse(line.at) < KEYS_MS
  /** [isLast]: also what is waited for. */
  const flush = (one: Reading, isLast = false): void => {
    if (one.isUncut) return
    let about: About | undefined
    const doubt = doubts.get(one.agent)
    placeQueued(one)
    const at = isLast ? -1 : one.waiting.findIndex((waiting) => waiting.line.from === 'person' && !waiting.isLooked && (isUnplaced(waiting) || isUnsure(waiting, doubt) || isHeld(waiting, about ??= whose.about(agentsOf(one)))))
    // They may have been forgotten since they were read.
    const waiting = one.waiting.splice(0, at < 0 ? Infinity : at).filter(({ line }) => !isForgotten(one, line.at))
    if (at < 0) release(one)
    else hold(one, isUnsure(one.waiting[0]!, doubt) ? RUNS_MS : KEYS_MS)
    put({ agent: one.agent, one, waiting })
  }
  const put = (debt: Debt): void => { try { write(debt) } catch (error) { owe(debt, error); if (debt.one) letGo(debt.one) } }
  /** Whether it can't be told yet whose it is: of an answer of just now the keys may still be written down. */
  const isHeld = ({ line, asked }: Waiting, about: About): boolean => about.unread.length > 0
    || (asked !== undefined && now() - Date.parse(line.at) < KEYS_MS && !isPressed(about.given!, asked, Date.parse(line.at)))
  const hold = (one: Reading, ms: number): void => {
    if (one.stopHolding && one.holdsFor === ms) return
    one.stopHolding?.()
    one.holdsFor = ms
    // All that waits by then was waited for: each for a time of its own would add up. But not for as long as the longer wait is.
    one.stopHolding = after(ms, () => { one.stopHolding = undefined; for (const waiting of one.waiting) waiting.isLooked ||= ms === RUNS_MS || !isUnsure(waiting, doubts.get(one.agent)); flush(one) })
  }
  const release = (one: Reading): void => {
    one.stopHolding?.()
    one.stopHolding = undefined
    for (const done of one.released.splice(0)) done()
  }
  const readTo = (one: Reading): Promise<void> => (one.path === undefined ? stores.caughtUp(one.key) : files.readNow(one.key))
  /** Reads what [agent]'s conversation has by now, and has its file followed as the agent stands. */
  const readNow = async (agent: string, how: Stands): Promise<void> => {
    stood.set(agent, how)
    let one = readings.get(agent)
    // Its conversation is only being begun, or is to be.
    if (!one || one.catchingUp) { await settled(); one = readings.get(agent) }
    if (!one) return
    if (one.path !== undefined) files.standsAt(one.key, how)
    await readTo(one)
    // What the last read gave is written in the turn after.
    await Promise.resolve()
    if (one.stopHolding) await new Promise<void>((done) => { one.released.push(done) })
  }
  const add = (agent: string, lines: readonly Added[]): boolean => {
    const reading = readings.get(agent)
    // What was read before them comes before them.
    if (reading) flush(reading)
    const one = readings.get(agent)
    if (isClosed || debts.has(agent) || one?.catchingUp || one?.stopHolding || isUnread(agent)) return false
    const idOf = ({ from, text }: Pick<KeptLine, 'from' | 'text'>): string | undefined => (from === 'other' ? messageIn(text) : undefined)
    const there = new Set(lines.some(idOf) ? kept.findAll(machine, agent, (line) => idOf(line) !== undefined, ' from ', Infinity).map(idOf) : [])
    const waiting = lines.flatMap(({ about, since, ...line }): Waiting[] => {
      const id = idOf(line), of = about && promptDigest(about), o = of && (since ? `${of}@${since}` : of)
      // One nobody knows the beginning of may be any of those there.
      const isThere = o ? kept.find(machine, agent, (one) => one.o === o || (!since && one.o?.startsWith(`${o}@`) === true), of) !== null : there.has(id)
      if (id !== undefined) there.add(id)
      return isThere || line.at <= forgottenUntil(agent) ? [] : [{ line: { ...line, aside: true, ...(o ? { o } : {}) }, hasTime: true }]
    })
    if (waiting.length) put({ agent, one, waiting })
    return true
  }
  /** Puts [answer] right, which was written as the person's, where another agent pressed it. */
  const lookAt = (agent: string, answer: KeptLine): void => {
    // What could not be written yet is first; and while the keys can't be read, that is seen later still.
    const given = debts.has(agent) ? null : whose.about(agentsOf({ agent, talk: answer.p?.s ?? '' })).given
    if (given === null) return lookLater(agent, answer)
    if (!isPressed(given, answer.q!, Date.parse(answer.at))) return
    try {
      // It may be right by now, by what could not be written before.
      if (kept.find(machine, agent, ({ n }) => n === answer.n)?.from !== 'person') return
    } catch { return lookLater(agent, answer) }
    put({ agent, one: readings.get(agent), waiting: [], decided: { lines: [tellsOf(PRESSED, [answer.n])], others: [] } })
  }
  const lookLater = (agent: string, answer: KeptLine): void => {
    if (!looks.has(answer.n)) looks.set(answer.n, { agent, stop: after(PRESSED_MS, () => { looks.delete(answer.n); lookAt(agent, answer) }) })
  }
  /** That the person had left, or was away before they came back, is seen only later, and Harness may have the conversation by then: what
   *  was told as theirs and was typed meanwhile is not. */
  const takeBackLate = (): void => {
    const outsiders = source.outsiders?.() ?? [], agents = new Set(outsiders.map(({ agent }) => agent))
    for (const agent of [...wentThrough.keys()]) if (!agents.has(agent)) wentThrough.delete(agent)
    for (const { agent, engine, session, from = '', until, awaySince } of outsiders) {
      const as = `${awaySince} ${from} ${until}`, talk = talkOf({ engine, session }), before = left.get(talk)
      if ((until !== undefined || awaySince !== undefined) && wentThrough.get(agent) !== as
        && takeBack(agent, talk, (at) => (until !== undefined && at > until) || (awaySince !== undefined && at > awaySince && at < from))) wentThrough.set(agent, as)
      // Read before Listen saw that Harness had let go of it, and typed since.
      if (before && from > before.from && takeBack(before.agent, talk, (at) => at >= before.from && at <= before.to && at < from)) left.delete(talk)
    }
  }
  /** Of what [agent] was told in [talk] as the person's, what was typed at a time that [isLate]. False: it is to be tried again. */
  const takeBack = (agent: string, talk: string, isLate: (at: string) => boolean): boolean => {
    const lines: Line[] = [], marks: Mark[] = []
    // What could not be written yet is first.
    if (debts.has(agent)) return false
    try {
      let looked = 0
      // Not only to the first that is older: some lines are out of their order.
      for (const mark of kept.marks(machine, agent)) {
        if (++looked > LATE_MOST) break
        if (isLate(mark.at)) marks.push(mark)
      }
      const b = kept.lines(machine, agent, marks).filter((line) => line.from === 'person' && line.p?.s === talk).map(({ n }) => n).reverse()
      while (b.length) lines.push({ ...tellsOf(PROGRAMS, b.splice(0, BACK_MOST)), d: true })
    } catch (error) {
      sayOnce(`[chief] listen: an agent's words could not be read · ${errorKind(error)}`)
      again(agent, refresh)
      return false
    }
    if (lines.length) put({ agent, one: readings.get(agent), waiting: [], decided: { lines, others: [] } })
    return true
  }
  /** Until when a conversation was read, by whoever had it: by its last message that is written. */
  const readUntil = (talk: string): string => {
    const agent = saved.talks[talk]?.at(-1)
    try { return (agent !== undefined && reachedBy({ agent, talk })?.at) || '' } catch (error) {
      sayOnce(`[chief] listen: an agent's words could not be read · ${errorKind(error)}`)
      // Then what is not written yet is nobody's.
      return ''
    }
  }
  /** Has the stretches of each conversation that an agent outside has, or had, by what is known now: on disk at once, as the list that
   *  tells it may be another before a word is written. */
  const meet = (): void => {
    const outsiders = source.outsiders?.() ?? [], known = saved.stretches ?? {}
    doubts = new Map(outsiders.flatMap(({ agent, isShut, from = '', until, over }) => (isShut ? [[agent, { from: '', after: '' }]] : over !== undefined && until === undefined ? [[agent, { from, after: over }]] : [])))
    const isFirst = !hasMet
    hasMet = true
    if (!outsiders.length && !Object.keys(known).length) return
    // Of two with one conversation the first is it, as in the list.
    const held = new Map((source.held?.() ?? []).reverse().map((one) => [talkOf(one), one])), rows = new Map(outsiders.map((one) => [talkOf(one), one])), changed = new Map<string, Stretch[]>()
    for (const talk of new Set([...Object.keys(known), ...rows.keys()])) {
      // Harness had it before any agent outside.
      const had = known[talk] ?? (saved.talks[talk]?.some((agent) => !isOutsideId(agent)) ? [{ from: '', until: readUntil(talk) }] : [])
      const stretches = stretchesOf(had, rows.get(talk), held.get(talk), { read: () => readUntil(talk), now: timeBefore(0), isFirst })
      if (!isSame(stretches, known[talk])) changed.set(talk, stretches)
    }
    if (!changed.size) return
    // Also one that was never read, for whoever has it next.
    const had = [...changed.keys()].filter((talk) => !saved.talks[talk] && rows.has(talk)).map((talk) => [talk, [rows.get(talk)!.agent]] as const)
    if (had.length) saved.talks = Object.fromEntries([...Object.entries(saved.talks), ...had].slice(-TALKS_MAX))
    saved.stretches = Object.fromEntries([...Object.entries(known), ...changed].filter(([talk]) => saved.talks[talk]))
    // Were it to fail, the next number waits for a write.
    saved.n = 0
    try { save() } catch (error) { sayOnce(`[chief] listen: whose words are whose was not written, and is tried again · ${errorKind(error)}`) }
  }
  /** A line of its own that tells of lines before it, where no message does. */
  const tellsOf = (text: string, b: number[]): Line => ({ at: timeBefore(0), from: 'other', text, program: true, b })
  /** The last number given before so [many] more, which nothing else gets. */
  const numbersFor = (many: number): number => {
    if (count + many > saved.n) save(many)
    count += many
    return count - many
  }
  /** Writes [lines] after the number [from], and tells them. */
  const give = (agent: string, one: Reading | undefined, lines: Line[], from: number): void => {
    const { lines: messages, tookBack } = lines.length ? kept.add(machine, agent, lines, from) : { lines: [], tookBack: [] }
    gave(agent, one, messages, tookBack)
  }
  /** [messages] are on disk. */
  const gave = (agent: string, one: Reading | undefined, messages: KeptLine[], tookBack: number[] = []): void => {
    for (const message of messages) if (message.q !== undefined) lookLater(agent, message)
    tell(agent, one, messages, tookBack)
  }
  /** Writes [debt]'s lines, and tells them. Throws with what is left to do in it. */
  const write = (debt: Debt): void => {
    const { agent, one } = debt, { lines, others } = debt.decided ??= whose.decide(agent, one ? agentsOf(one) : new Set([agent]), debt.waiting, one && saved.stretches?.[one.talk])
    // First: were it to end before its own words are written, those would be read again and find these put right.
    for (; others.length; others.shift()) {
      const { agent: other, b } = others[0]!
      while (b.length) { give(other, readings.get(other), [tellsOf(PROGRAMS, b.slice(0, BACK_MOST))], numbersFor(1)); b.splice(0, BACK_MOST) }
    }
    debt.from = numbersFor(lines.length)
    give(agent, one, lines, debt.from)
  }
  /** Keeps what could not be written until it can, also when the agent is gone by then. It is not read on meanwhile, so no
   *  more is kept than one read of its file gave. */
  const owe = (debt: Debt, error: unknown): void => {
    sayOnce(`[chief] listen: words were not written, and are tried again · ${errorKind(error)}`)
    debts.set(debt.agent, debt)
    if (!isClosed) again(debt.agent, () => pay(debt))
  }
  const pay = (debt: Debt): void => {
    const { agent, one, from, decided } = debt
    try {
      if (decided && from !== undefined) {
        // Some may be on disk whole; and a line of another conversation may have come after them.
        const there: KeptLine[] = []
        for (const { n } of kept.marks(machine, agent)) {
          if (n <= from) break
          if (n <= from + decided.lines.length) there.unshift({ n, ...decided.lines[n - from - 1]! })
        }
        decided.lines.splice(0, there.length)
        debt.from = undefined
        if (there.length) gave(agent, one, there)
      }
      const isStill = ({ at }: Line): boolean => at > forgottenUntil(agent)
      debt.waiting = debt.waiting.filter(({ line }) => isStill(line))
      if (decided) decided.lines = decided.lines.filter(isStill)
      write(debt)
    } catch (error) { owe(debt, error); return }
    debts.delete(agent)
    recovered(agent)
    refresh()
  }

  const files = new Files({
    ...parts, log, now,
    told: (news) => { const one = byKey.get(news.key); if (one) safely(one, () => fromFile(one, news)) },
    anew: (key, size) => { const one = byKey.get(key); if (one) safely(one, () => anew(one, size)) },
  })
  const stores = openStores({ log, now, told: (news) => { const one = byKey.get(news.key); if (one) safely(one, () => fromStore(one, news)) } })

  const fromFile = (one: Reading, { line, place, changedAt, isOld }: FileNews): void => {
    const lines = one.lines!, { since } = lines, words = lines.read(line, place.at), { isAnothers, isQueued } = lines, time = timeOf(one.engine, line)
    // Where no line ever tells one, when its file was last written.
    const own = time !== null ? new Date(time).toISOString() : isTimeless(one) ? null : one.at || null, at = own ?? new Date(changedAt).toISOString()
    const { resume } = one, goesOnAt = resume && isAt(resume.w) ? resume.w.at : -1
    if (one.words?.length && one.words.at(-1)!.at >= place.at) {
      const first = one.words.findIndex((word) => word.at >= place.at), written = one.written ??= new Map<string, string[]>()
      for (const { key } of one.words.splice(first)) written.set(key, [...written.get(key) ?? [], ''])
    }
    if (one.anew && place.at >= one.anew.to) one.anew = undefined
    // With no time before it either, it is of a turn that began before all that is read.
    const isBefore = own === null ? !isTimeless(one) : one.anew !== undefined && own < one.anew.at
    const isPast = isOld === true || place.at < goesOnAt || isBefore || isForgotten(one, at, own !== null)
    const k = since !== undefined && since < place.at && place.at - since <= BACK_MAX ? { k: since } : {}
    keepAsked(one, lines.scheduled)
    words.forEach((word, i) => {
      const keys = keysOf(word), isThere = wasWritten(one, keys, one.words ? null : at)
      one.words?.push({ at: place.at, key: keys[0]! })
      // All before the last of its words that were written is of before, and with none of them all before the last prompt.
      if (one.isUncut && (isThere || (word.from === 'person' && !one.isMet))) { one.waiting = []; one.isMet ||= isThere }
      if (isPast || isThere || (place.at === goesOnAt && i < resume!.i)) return
      wait(one, word, at, { s: one.talk, w: place, i: i + 1, ...k }, time !== null, () => isAnothers || isMarked(one.engine, line), () => isOurs(one.engine, line), isQueued)
    })
    keepQuestion(one, words, at, lines.standing)
    if (place.at >= goesOnAt && !isOld) one.resume = undefined
    if (!one.resume) one.reached = { s: one.talk, w: place, i: words.length, ...k }
    if (own !== null || isTimeless(one)) one.at = at
    one.hasCalled ||= lines.hasCalled && !isPast
    due(one, lines.standing)
  }
  /** Its file is another, or was written anew, and is read from its start. */
  const anew = (one: Reading, size: number): void => {
    // What waits comes again with the rest: it is on disk before that is looked through.
    flush(one, true)
    one.resume = undefined
    one.lines = new Lines(one.engine, now, one.session)
    one.written = undefined
    one.asked = undefined
    if (one.words) {
      one.words = []
      one.isUncut = true
      one.isMet = false
      readWritten(one, agentsOf(one), ({ p }) => p?.s === one.talk)
    } else {
      one.anew = { to: size, at: one.anew?.at ?? (one.at || timeBefore(DAY_MS)) }
      one.at = ''
      readWritten(one, agentsOf(one), ({ p }) => p?.s === one.talk, one.anew.at)
    }
    void readUp(one, files.readNow(one.key)).catch((error: unknown) => unread(one, error))
  }

  const fromStore = (one: Reading, { rows, standing }: StoreNews): void => {
    for (const { said, at, place, hasCalled, scheduled, isMarked: isSystems } of rows) {
      const { resume } = one, isBrokenOff = resume !== undefined && isSame(resume.w, place), isPast = isForgotten(one, at)
      said.forEach((word, i) => {
        if (isPast || (isBrokenOff && i < resume.i) || wasWritten(one, keysOf(word), at)) return
        wait(one, word, at, { s: one.talk, w: place, i: i + 1, ...(i < said.length - 1 ? { m: true } : {}) }, true, () => isSystems === true)
      })
      keepAsked(one, scheduled)
      keepQuestion(one, said, at, undefined)
      if (isBrokenOff) one.resume = undefined
      one.reached = { s: one.talk, w: place, i: said.length }
      one.at = at
      one.hasCalled ||= hasCalled === true && !isPast
    }
    // All that there was came at once.
    one.unplaced = undefined
    if (one.at) keepQuestion(one, [], one.at, standing)
    due(one, standing)
  }

  /** Reads [one] up to where its conversation is now, and only then has what it stands at told. */
  const readUp = async (one: Reading, reading: Promise<void>): Promise<void> => {
    one.catchingUp++
    try { await reading } finally {
      one.catchingUp--
      if (byKey.get(one.key) === one && !one.catchingUp) { one.isUncut = false; flush(one) }
    }
  }
  /** The same where its lines tell no time and what is there by now is forgotten. How far that is, is kept at once: after a
   *  restart nothing else would tell it from what is written next. */
  const passOver = async (one: Reading, reading: Promise<void>): Promise<void> => {
    one.passingOver++
    try { await readUp(one, reading) } finally { one.passingOver-- }
    if (byKey.get(one.key) === one && one.reached) pass(one.agent, one.reached, forgottenUntil(one.agent))
  }
  const agentsOf = ({ agent, talk }: Pick<Reading, 'agent' | 'talk'>): Set<string> => new Set([...saved.talks[talk] ?? [], agent])
  /** How far [one]'s conversation was read, whichever agent had it then. [but]: by what came before that row. */
  const reachedBy = (one: Pick<Reading, 'agent' | 'talk'>, but?: Place): Since | undefined => {
    const all: Since[] = []
    for (const agent of agentsOf(one)) {
      // Has a line whose writing broke off taken off first: one that lacks only its end would be taken for written here, and
      // go with the next that is.
      kept.last(machine, agent)
      const last = kept.find(machine, agent, ({ p }) => p?.s === one.talk && !(but && isSame(p.w, but)), one.talk), its = saved.reached[agent]
      if (last) all.push({ to: last.p, at: last.at })
      if (its?.to?.s === one.talk) all.push(its)
    }
    return all.reduce<Since | undefined>((latest, since) => (!latest || since.at > latest.at ? since : latest), undefined)
  }
  /** Whether there is more of [agent] than was read. Nothing old is told behind what came since: it would be its newest. */
  const isUnread = (agent: string): boolean => {
    const last = unreadOf.get(agent)
    if (last === undefined) return false
    if (kept.last(machine, agent) === last) return true
    unreadOf.delete(agent)
    return false
  }
  /** Those outside, the newest first, and how much there is to be read of each. */
  const longOf = async (all: Conversation[]): Promise<Array<{ to: Conversation; bytes: number; size: number }>> => (await Promise.all(all.map(async (to) => {
    // Of a store nobody can tell.
    if (to.path === undefined) return { to, bytes: ITS_MOST, size: 0, at: now() }
    let end = (): void => {}
    const info = await Promise.race([stat(to.path).catch(() => null), new Promise<undefined>((done) => { end = after(SIZE_MS, () => done(undefined)) })]).finally(() => end())
    if (!info) return { to, bytes: info === null ? 0 : Infinity, size: info === null ? 0 : Infinity, at: 0 }
    const w = reachedBy({ agent: to.agent, talk: talkOf(to) })?.to?.w, from = w && isAt(w) && w.at <= info.size ? w.at : undefined
    // Cursor's is read whole each time.
    const bytes = to.engine === 'cursor' ? info.size : from !== undefined ? info.size - from : info.mtimeMs < now() - DAY_MS ? 0 : info.size
    return { to, bytes, size: info.size, at: info.mtimeMs }
  }))).sort((a, b) => b.at - a.at)
  /** How much is read of one with so much to read; undefined: it isn't begun now. */
  const mostOf = ({ agent, engine }: Conversation, bytes: number): number | undefined => {
    if (askedFor.has(agent)) return ITS_MOST
    if (now() - spentFrom > SPENT_MS) { spent = 0; spentFrom = now() }
    const its = Math.min(bytes, ITS_MOST), isLater = (isTalking && bytes > FEW) || (engine === 'cursor' && bytes > ITS_MOST), isPast = spent + its > ALL_MOST
    if (isLater || isPast) {
      unreadOf.set(agent, kept.last(machine, agent))
      return isLater || engine === 'cursor' ? undefined : 0
    }
    spent += its
    unreadOf.delete(agent)
    return its
  }
  /** [first]: of one outside, how much is read of the [size] bytes that it was found to have. What came since is read whatever it is. */
  const begin = async (one: Reading, first?: { most: number; size: number }): Promise<void> => {
    const since = reachedBy(one), resume = since?.to
    // It may have ended before the last answers were looked at once more: no longer than that before the newest line, whichever
    // agent had the conversation then.
    for (const agent of agentsOf(one)) {
      const newest = kept.find(machine, agent, () => true)
      if (newest) for (const answer of kept.findAll(machine, agent, ({ q }) => q !== undefined, '', Infinity, new Date(Date.parse(newest.at) - 2 * PRESSED_MS).toISOString())) (now() - Date.parse(answer.at) < PRESSED_MS ? lookLater : lookAt)(agent, answer)
    }
    // It could not be put right: this begins once it is.
    if (byKey.get(one.key) !== one) return
    one.reached = resume
    one.at = since?.at ?? ''
    if (!resume) {
      // Of a conversation that is new to it, some may be of one it had before, copied: with its times. And with no place kept
      // of any yet, some was written down before places were.
      const isFirst = !kept.find(machine, one.agent, ({ p }) => p !== undefined)
      readWritten(one, [one.agent], ({ p, aside }) => (p ? !isTimeless(one) : isFirst && !aside), timeBefore(DAY_MS + OFF_MS))
    }
    if (one.path !== undefined) {
      one.lines = new Lines(one.engine, now, one.session)
      const w = resume && isAt(resume.w) ? resume.w : undefined
      one.resume = w && resume
      const until = forgottenUntil(one.agent), isAfter = isTimeless(one) && !w && until >= timeBefore(DAY_MS)
      if (isTimeless(one)) {
        one.words = []
        one.isUncut = !w
        // One that began after all was forgotten is new from its first word on.
        one.isMet = isAfter && isNewSince(one, until)
      }
      const reading = files.follow({ key: one.key, engine: one.engine as AgentEngine, path: one.path, ...(w ? { place: { f: w.f, at: resume!.k ?? w.at } } : {}), ...(first && { first }) })
      files.standsAt(one.key, stood.get(one.agent) ?? 'untold')
      await (isAfter && !one.isMet ? passOver(one, reading) : readUp(one, reading))
      one.unplaced = undefined
      return
    }
    // A row of which only some was written is read again: from where the one before it ended.
    const from = resume?.m ? reachedBy(one, resume.w)?.to : resume
    one.resume = resume?.m && resume
    stores.follow({ key: one.key, engine: one.engine, store: one.store!, session: one.session, ...(from && !isAt(from.w) ? { place: from.w } : {}), ...(first && { first: first.most ? { most: first.most } : { most: FEW, since: now() } }) })
  }

  const letGo = (one: Reading): void => {
    if (byKey.get(one.key) !== one) return
    byKey.delete(one.key)
    release(one)
    if (readings.get(one.agent) === one) readings.delete(one.agent)
    if (one.path !== undefined) files.leave(one.key)
    else stores.leave(one.key)
  }
  /** It has another conversation, or is gone: what it stood at is over. What can't be told yet of one outside is left to whoever has
   *  that conversation next. */
  const leave = (one: Reading): void => {
    const at = one.waiting.findIndex((waiting) => waiting.line.from === 'person' && isUnsure(waiting, doubts.get(one.agent)))
    if (at >= 0) one.waiting.splice(at)
    if (!isOutsideId(one.agent)) {
      left.delete(one.talk)
      left.set(one.talk, { agent: one.agent, from: timeBefore(LEFT_MS), to: timeBefore(0) })
      if (left.size > LEFT_MOST) left.delete(left.keys().next().value!)
    }
    flush(one, true)
    letGo(one)
    one.standing = undefined
    one.catchingUp = 0
    tell(one.agent, one, [])
  }

  /** Its last words are often not read yet as it is left. Of one that was forgotten and has said nothing since none are. */
  const readLast = async (one: Reading): Promise<void> => {
    const until = forgottenUntil(one.agent)
    if (until && one.at <= until) return
    let end = (): void => {}
    try {
      await Promise.race([readTo(one), new Promise<void>((done) => { end = after(FIRST_MS, done) })])
    } catch (error) { unread(one, error) } finally { end() }
  }
  /** Whose conversations there are now: those that went are left, with their words, and new ones begun, one after another. */
  const look = async (): Promise<void> => {
    isAsked = false
    const wanted = new Map<string, Conversation>(), known = new Set<string>(), byPath = new Map<string, string>()
    const listed = await source.list()
    recovered('')
    const shut = new Set<string>()
    for (const one of listed) {
      if (!one.path && !one.store) shut.add(one.agent)
      const talk = talkOf(one)
      if (known.has(talk) || wanted.has(one.agent) || !isFileName(one.agent) || !one.session || !(one.path ? historyOf(one.engine) : one.store)) continue
      known.add(talk)
      // One file is read for one agent, the last that says it is its: the one before it has it again when that one goes.
      const other = one.path && byPath.get(one.path)
      if (other) wanted.delete(other)
      if (one.path) byPath.set(one.path, one.agent)
      wanted.set(one.agent, one)
    }
    if (isClosed) return
    meet()
    takeBackLate()
    const all = [...wanted.values()]
    // From one outside, or to one, before it is left: its last words may be typed by, or to, whoever has its conversation now.
    remember(all.filter((one) => isOutsideId(one.agent) || isOutsideId(saved.talks[talkOf(one)]?.at(-1) ?? '')))
    // It may be known by now whose they are that waited for that.
    for (const one of [...readings.values()]) if (one.stopHolding && isOutsideId(one.agent)) flush(one)
    for (const one of [...readings.values()]) {
      const to = wanted.get(one.agent)
      if (to?.session !== one.session || to.engine !== one.engine || to.path !== one.path || to.store !== one.store) {
        if (!shut.has(one.agent)) await readLast(one)
        if (isClosed) return
        leave(one)
      }
    }
    remember(all)
    for (const agent of unreadOf.keys()) if (!wanted.has(agent)) unreadOf.delete(agent)
    const isNew = ({ agent }: Conversation): boolean => !readings.has(agent) && !debts.has(agent), beside = all.filter((one) => isOutsideId(one.agent) && isNew(one))
    for (const { to, bytes, size } of [...all.filter((one) => !isOutsideId(one.agent)).map((to) => ({ to, bytes: undefined, size: 0 })), ...await longOf(beside)]) {
      const { agent, engine, session, path, store } = to
      if (!isNew(to)) continue
      const most = bytes === undefined ? undefined : mostOf(to, bytes)
      if (bytes !== undefined && most === undefined) continue
      askedFor.delete(agent)
      const one: Reading = { agent, engine, session, ...(path ? { path } : { store }), key: `k${++keys}`, talk: talkOf({ engine, session }), at: '', isUncut: false, isMet: false, catchingUp: 0, passingOver: 0, waiting: [], released: [], hasCalled: false, isDue: false }
      readings.set(agent, one)
      byKey.set(one.key, one)
      let end = (): void => {}
      try {
        await Promise.race([begin(one, most === undefined ? undefined : { most, size }), new Promise<void>((done) => { end = after(FIRST_MS, done) })])
        if (!debts.has(agent)) recovered(agent)
      } catch (error) {
        unread(one, error)
        letGo(one)
        if (!isClosed) again(agent, refresh)
      } finally { end() }
      if (isClosed) return
    }
  }
  /** Keeps who has which conversation: on disk before the first word that is written. */
  const remember = (all: Conversation[]): void => {
    const changed = all.map((one) => [talkOf(one), one.agent] as const).filter(([talk, agent]) => saved.talks[talk]?.at(-1) !== agent)
    if (!changed.length) return
    const talks = new Map(Object.entries(saved.talks))
    for (const [talk, agent] of changed) { const had = (talks.get(talk) ?? []).filter((one) => one !== agent); talks.delete(talk); talks.set(talk, [...had, agent]) }
    saved.talks = Object.fromEntries([...talks].slice(-TALKS_MAX))
    // Has the next number wait for a write.
    saved.n = 0
  }
  const refresh = (): void => {
    if (isClosed) return
    // At once: what is read from now on is told by it.
    meet()
    if (isAsked) return
    isAsked = true
    work = work.then(look).catch((error: unknown) => {
      sayOnce(`[chief] listen: the agents were not listed · ${errorKind(error)}`)
      // By no agent's name: it is of all of them.
      if (!isClosed) again('', refresh)
    })
  }
  const settled = async (): Promise<void> => {
    for (let seen: Promise<void> | undefined; seen !== work;) { seen = work; await seen }
    // What the last read gave is written in the turn after.
    await Promise.resolve()
  }
  const ask = async (agent: string): Promise<void> => {
    if (isClosed || !isUnread(agent)) return
    unreadOf.delete(agent)
    askedFor.add(agent)
    const one = readings.get(agent)
    if (one) leave(one)
    refresh()
    await settled()
  }
  const unfollow = source.follow(refresh)
  refresh()
  const prune = (): void => {
    stopPruning = after(PRUNE_MS, prune)
    pruning = pruning.then(() => kept.prune(now(), ITS_BYTES, machine)).catch((error: unknown) => sayOnce(`[chief] listen: old words were not taken out · ${errorKind(error)}`))
  }
  prune()

  return {
    follow(told) { followers.add(told); return () => { followers.delete(told) } },
    standing: (agent) => { const one = readings.get(agent); return one && standingOf(one) },
    forget(agent) {
      const one = readings.get(agent) ?? debts.get(agent)?.one
      const to = one ? one.reached : kept.find(machine, agent, ({ p }) => p !== undefined)?.p ?? saved.reached[agent]?.to
      if (one) { one.waiting = []; release(one) }
      for (const [n, look] of looks) if (look.agent === agent) { look.stop(); looks.delete(n) }
      // Another's words may still have lines of it to put right.
      for (const { decided } of debts.values()) if (decided) decided.others = decided.others.filter((other) => other.agent !== agent)
      if (debts.delete(agent)) { recovered(agent); refresh() }
      // Before the words go: the highest number may be among them.
      pass(agent, to, timeBefore(0))
      kept.forget(machine, agent)
      const read = readings.get(agent)
      if (read && isTimeless(read)) void passOver(read, files.readNow(read.key)).catch((error: unknown) => unread(read, error))
    },
    kept: () => kept.files().flatMap((file) => (file.machine === machine ? [file.agent] : [])),
    before: (agent) => [...new Set(Object.values(saved.talks).flatMap((had) => (had?.at(-1) === agent ? had.slice(0, -1) : [])))],
    hadLast: (one) => saved.talks[talkOf(one)]?.at(-1),
    stands: readNow,
    ask,
    talks(isOn) { const isOver = isTalking && !isOn; isTalking = isOn; if (isOver && unreadOf.size) refresh() },
    add,
    settled,
    async close() {
      if (isClosed) return
      isClosed = true
      unfollow()
      stopPruning()
      // What waits is read again at the next start: nothing after it is written.
      for (const one of [...readings.values()]) { flush(one); letGo(one) }
      // Once more, and then they are read again at the next start.
      for (const debt of [...debts.values()]) pay(debt)
      for (const { stop } of looks.values()) stop()
      for (const agent of [...failures.keys()]) recovered(agent)
      followers.clear()
      await Promise.all([files.close(), stores.close(), pruning])
    },
  }
}
