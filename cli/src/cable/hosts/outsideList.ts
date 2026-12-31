/**
 * The agents outside Harness that Chief is told of: made of what every source lists as it changes, and written down for Listen
 * (chief/shared/outsideFile.ts). Loaded only while Chief listens.
 *
 * Whose a conversation is (conversation.ts) is asked for one at a time, as one answer may read many megabytes: when it is new, as
 * a turn of it begins, as another process or terminal has it, and ever more seldom while not enough of it is written.
 * Of one in a terminal, words are told of only where a person has that terminal before them (personsTerminal.ts); where the engine
 * marks no script's run, only where they are at its screen too (personsRun.ts). What is so of one process is so of no other.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { type Given, GIVEN_MS, givenDigest, keepOutside, openOutsideFile, outsideKnownAt, type OutsideRow, ROWS_MOST } from '../../chief/shared/outsideFile.js'
import { PROCESS_ENGINES, type ProcessEngine } from '../../engines/types.js'
import { errorKind } from '../../lib/log.js'
import { processAlive, processTtys } from '../../lib/sessionSearch/externals/support.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { conversations, type ConversationsDeps, type Verdict } from './conversation.js'
import { openedInName } from './hostDetect.js'
import { unprompted } from './museOpen.js'
import { observedAgentId, type ObservedSource } from './observed.js'
import { atTheirScreen, isProcessOf, isToldByProcess, isUnderApp, mayBePersons } from './personsRun.js'
import { type Before, inPersonsTerminal, type PersonsTerminalDeps } from './personsTerminal.js'
import type { HostEntry } from './registry.js'
import type { HostAgent } from './types.js'

/** Many hooks at once are one look. */
const LOOK_MS = 25
/** How long one that ended is told of, and one that no process runs after its last use. */
const DAY_MS = 86_400_000
/** How long an agent whose conversation has no head yet is not told of: a script's run would show for a moment. */
const HEAD_WAIT_MS = 5_000
/** From one ask for a conversation that isn't all written to the next, twice as long each time. */
const AGAIN_MS = 250
const AGAIN_MOST_MS = 600_000
/** A folder on a drive that went may never answer: the others wait this long for it, and for no more than two of them. */
const HANGS_MS = 10_000
const HANGING_MOST = 2
/** From one read of the list of processes to the next, for those that began since the last scan. */
const READ_MS = 5_000
/** A hook tells of a prompt this long after it was written, at most. */
const LATE_MS = 2_000
/** So long is one that Harness took over still told of, for Listen to read until when a person had it: the file is written at most
 *  every quarter of a second. */
const LAST_MS = 5_000
/** How long after it was listed a Codex may be told where it is, for all that was typed there to be of that one; and how long nobody may
 *  have looked at a terminal that a person can leave, for them to have been there all the time. */
const FOUND_MS = 10_000, UNSEEN_MS = 3 * 60_000
/** Codex runs every conversation in one process, which lets go of one a minute after the last window with it is gone (measured with
 *  0.175.0 and 0.180.0): held for longer, some window has it. And a look at the files that failed finds none held: only two in a row,
 *  so far apart, say that one isn't. */
const LETS_GO_MS = 90_000, TWICE_MS = 45_000
/** Terminals that nothing here knows are counted in the log up to this many. */
const UNKNOWN_MOST = 20

const STATES: Record<HostAgent['state'], OutsideRow['state']> = { working: 'working', idle: 'idle', done: 'idle', 'needs-you': 'asking', error: 'failed' }
/** Who is told of first where there are too many. */
const RANKS: Record<OutsideRow['state'], number> = { asking: 0, working: 1, idle: 2, failed: 2, stopped: 3 }

export interface OutsideListDeps {
  folder: string
  log: (line: string) => void
  /** What every source lists, each agent once. */
  entries(): HostEntry[]
  /** The conversations of Harness's own agents, on that list or not. */
  own(): Iterable<{ engine: string; sessionId?: string | null }>
  observed: Pick<ObservedSource, 'transcriptOf' | 'waitsFor' | 'servedIn'>
  /** This computer's processes, as the last scan read them. */
  processes(): Promise<readonly RunningProcess[]> | null
  /** The same, read now. */
  readProcesses(): Promise<readonly RunningProcess[]>
  tmux: PersonsTerminalDeps['tmux']
  conversations: ConversationsDeps
}

export interface OutsideList {
  /** That list may be another. */
  changed(): void
  /** A scan of this computer is in, with the conversations that some process holds open. Before the first one nothing is told: agents
   *  that run would be missing. */
  scanned(open?: ReadonlySet<string>): void
  /** The dial sent [agentId], by its id on the dial, a Clarify. */
  clarified(agentId: string | undefined): void
  /** Harness puts [words] for the person into the queue of [engine]'s [conversation]: told before it does, as the turn may begin at once.
   *  The returned function takes that back, for words that did not go in. */
  given(engine: string, conversation: string, words: string): () => void
  close(): Promise<void>
}

interface Held {
  /** Its verdict's part aside, which is put in as it is told (rowOf). */
  row: OutsideRow
  path?: string
  folder?: string
  pid?: number
  /** Codex's daemon runs it: [pid] is then of the TUI it is in, and these are of the others that may be that one. */
  isServed: boolean
  others: readonly number[]
  /** Of one that Codex's daemon runs: the windows of which one has it, once any is known; with none left it is closed. */
  windows?: Set<number>
  /** It is closed: its state is over, whatever its daemon still does for it. Since when it is, or its last turn there was over. */
  isShut?: boolean
  quietAt: number
  /** When its last turn began. */
  begunAt: number
  /** Its state as the list has it. */
  its?: HostAgent['state']
  /** Its file was seen to be held open; and since when it isn't. */
  wasHeld?: boolean
  unheldAt?: number
  /** Of that process. Its terminal, null for none; and whether a person is or was at it, which once it is known stays so.
   *  Undefined: not known. */
  tty?: string | null
  hadTty?: boolean
  isPersons?: boolean
  /** They may leave it as it runs. When they were last seen there and last seen not to be; and since when they are away. */
  canLeave?: boolean
  thereAt?: number
  awayAt?: number
  until?: number
  /** Since when they were away before what is typed was theirs again, or another process had it. */
  awaySince?: number
  /** By which another on the same number is told from it, and when it started: undefined where that isn't known, or where it may have
   *  come to this conversation long after. */
  generation?: string
  startedAt?: number
  /** The process that a person had before our start, and until when what was typed there was theirs: until it is known whether that one has
   *  it still. */
  was?: { process: string; after: number; until?: number }
  /** No process is known to have it: which one a person had last, and from and until when what was typed there was theirs. */
  gone?: { process?: string; from: number; until: number }
  /** An app is above its process. Undefined: not looked at yet. */
  isUnderApp?: boolean
  /** One in a terminal had it, or one that no app runs, now or before. */
  inTerminal: boolean
  /** When it was first seen to have this conversation, and until when others had it. */
  seenBy: number
  after: number
  /** When it was last listed with a process, and that as another took it up. */
  heldAt: number
  takenAt: number
  /** It ran as the file was last written before our start. */
  ran: boolean
  /** How many processes had it: an answer that was asked for an earlier one is none for this. */
  nth: number
  /** Whether the list has it now, and how often it came on it: its prompts are counted anew each time. */
  isListed: boolean
  times: number
  /** No process runs it. */
  isResting: boolean
  seenAt: number
  activeAt: number
  verdict?: Verdict
  /** When its verdict is asked for next; Infinity: once something changes. */
  dueAt: number
  wait: number
  isAsked: boolean
}

const iso = (ms: number): string => new Date(ms).toISOString()
const keyOf = (engine: string, conversation: string): string => `${engine}\0${conversation}`
type Table = ReadonlyMap<number, RunningProcess>
const tableOf = (rows: readonly RunningProcess[] | null | undefined): Table => new Map(rows?.map((row) => [row.pid, row]))
const processOf = (pid: number, generation: string): string => createHash('sha256').update(`${pid} ${generation}`).digest('hex').slice(0, 32)
/** One that no process runs, of an engine that marks no script's run, or not always: anybody may have written it. */
const isAnybodys = (engine: ProcessEngine, isResting: boolean): boolean => isResting && isToldByProcess(engine)
const isOurs = (engine: string): engine is ProcessEngine => PROCESS_ENGINES.some((one) => one === engine)

export function openOutsideList(deps: OutsideListDeps): OutsideList {
  const whose = conversations(deps.conversations), held = new Map<string, Held>(), clarifies = new Map<string, string>(), gave = new Map<string, Given[]>()
  /** A question's id is of this run: after another start its prompts are counted from the first. */
  const run = randomUUID()
  let looking: NodeJS.Timeout | undefined, asking: NodeJS.Timeout | undefined, holding: NodeJS.Timeout | undefined, homes = ''
  let lookedAt = 0, isScanned = false, isOver = false, isReadingTtys = false, hasFailed = false
  /** The one the others wait for, and how many have not answered. */
  let current: Held | undefined, hanging = 0
  /** The list of processes that was read for an ask, kept no longer than until the next may be, as it has every command line; and when
   *  one was read, by a scan too. */
  const unknowns = new Set<number>()
  let lately: Table | undefined, forgetting: NodeJS.Timeout | undefined, readAt = -Infinity

  // It is there before Chief is, whose folder this is.
  mkdirSync(deps.folder, { recursive: true, mode: 0o700 })
  const writtenAt = outsideKnownAt(deps.folder), openedAt = Date.now()
  const seen = openOutsideFile({ folder: deps.folder, changed: () => {} }), before = seen.rows() ?? []
  seen.close()
  const keeper = keepOutside({ folder: deps.folder, log: deps.log })
  for (const { path, store, clarifiedAt, from, until, awaySince, process: had, given, ...row } of before) {
    const theirs = had && from && (path || store) ? { process: had, from: Date.parse(from) } : undefined
    held.set(row.id, {
      // What stands there with none of its words may have been a script's until we stopped.
      row, path, until: until ? Date.parse(until) : undefined, awaySince: awaySince ? Date.parse(awaySince) : undefined, inTerminal: from !== undefined, isServed: false, others: [], quietAt: 0, begunAt: 0, heldAt: 0, takenAt: 0, seenBy: 0,
      was: theirs && { process: theirs.process, after: theirs.from, until: until ? Date.parse(until) : undefined },
      gone: theirs && { ...theirs, until: until ? Date.parse(until) : writtenAt },
      after: !path && !store ? writtenAt : from ? Date.parse(from) : 0, ran: row.state !== 'stopped', nth: 0, isListed: false, times: 0, isResting: false, seenAt: -Infinity, activeAt: Date.parse(row.since),
      verdict: { told: { folder: row.folder, path, store } }, dueAt: Infinity, wait: AGAIN_MS, isAsked: false,
    })
    if (clarifiedAt) clarifies.set(row.id, clarifiedAt)
    if (given) gave.set(row.id, given)
  }

  /** Those that Harness took over, as they are told of for the last time. */
  const last = new Map<string, { row: OutsideRow; ends: NodeJS.Timeout }>()
  const drop = (id: string): void => { held.delete(id); clarifies.delete(id) }
  const due = (one: Held): void => { one.dueAt = Date.now(); one.wait = AGAIN_MS }
  const isGone = ({ pid, gone }: Held): boolean => pid === undefined && gone !== undefined
  const fromOf = ({ after, startedAt, seenBy }: Held): number => Math.max(after, startedAt ?? seenBy)
  const processNow = ({ pid, generation }: Held): string | undefined => pid === undefined || !generation ? undefined : processOf(pid, generation)
  /** Until when what was typed to [one] was the person's who has it, were it over now. */
  const endOf = ({ until, canLeave, thereAt, heldAt }: Held): number => until ?? (canLeave ? thereAt : undefined) ?? heldAt
  /** Another process has [one] now, and others had it until [after]: nothing that was known of those holds for it. */
  function takeUp(one: Held, after: number): void {
    const told = one.verdict?.told
    if (told && !isGone(one) && (one.pid !== undefined || one.isServed || isToldByProcess(one.row.engine))) one.verdict = { ...one.verdict, told: { folder: told.folder } }
    one.row.hasTerminal = false
    if (one.isPersons) one.awaySince = endOf(one)
    Object.assign(one, { tty: undefined, hadTty: undefined, isUnderApp: undefined, isPersons: undefined, canLeave: undefined, thereAt: undefined, awayAt: undefined, until: undefined, generation: undefined, startedAt: undefined, seenBy: Date.now() - LATE_MS, ran: one.ran && !one.times, after: Math.max(one.after, after), takenAt: one.heldAt, nth: one.nth + 1 })
    due(one)
  }

  function see(agent: HostAgent, engine: ProcessEngine, conversation: string, now: number): void {
    const id = observedAgentId(engine, conversation), state = agent.ended ? 'stopped' : STATES[agent.state]
    let one = held.get(id)
    // One that is over before it was ever seen is nobody to tell of.
    if (!one && agent.ended) return
    // One that wasn't there at the look before is new, or was another's: its process may be much older.
    one ??= {
      row: { id, engine, conversation, name: '', folder: '', app: '', state, since: iso(agent.lastActivityAt), hasTerminal: false },
      isServed: false, others: [], quietAt: 0, begunAt: 0, heldAt: 0, takenAt: 0, seenBy: now, after: Math.max(0, lookedAt - LATE_MS), inTerminal: false, ran: false, nth: 0, isListed: false, times: 0, isResting: false, seenAt: now, activeAt: 0, dueAt: Infinity, wait: AGAIN_MS, isAsked: false,
    }
    held.set(id, one)
    // A source may name no process for a while; one that is listed anew, or that anybody may have written, has none but the one it names.
    const isResting = agent.resting === true, tuis = engine === 'codex' ? deps.observed.servedIn(id) ?? deps.observed.servedIn(agent.id) : undefined
    const isServed = tuis !== undefined, named = tuis ? tuis.map((tui) => tui.pid) : agent.callerPid === undefined ? [] : [agent.callerPid]
    const had = one.pid === undefined ? [] : [one.pid, ...one.others], isKept = !named.length && one.isListed && one.isServed === isServed && !isAnybodys(engine, isResting) && had.some(processAlive)
    const [pid, ...others] = isKept ? had : named
    // Of the TUIs that may have it one is gone: those that are left are as they were, if a person had them all. Else the one that is
    // gone may have written what there is.
    const isIn = named.length > 0 && named.every((each) => had.includes(each)), isFewer = isIn && named.length < had.length && !one.isPersons
    const isSame = pid === undefined ? !had.length : isKept || (isIn && !isFewer)
    // It ran, and only now is it known where: since it is listed no other had it.
    const isFound = one.isServed && !had.length && one.isListed && !one.isResting && now - one.seenBy < FOUND_MS
    if (!isSame) one.gone = pid === undefined && one.isPersons ? { process: processNow(one), from: fromOf(one), until: endOf(one) } : undefined
    // Another had it since our start: what it wrote is not of the one of before.
    if (!isSame && had.length && one.was) wasAnothers(one, one.was)
    if (isSame && pid !== one.pid) one.generation = undefined
    // Back after it was over, in the same process too: who had it meanwhile nobody saw.
    const isBack = !one.isListed && one.row.state === 'stopped'
    Object.assign(one, { pid, others, isServed })
    if (!one.times || !isSame || isBack) takeUp(one, !one.times ? 0 : isSame ? now - LATE_MS : isFewer ? now : isFound ? one.seenBy : one.activeAt)
    if (!one.isListed) one.times++
    if (isServed) windowsOf(one, named.filter(processAlive), agent.state, now)
    // A Muse Code that was listed before its first prompt keeps the id it had then.
    const path = deps.observed.transcriptOf(id) ?? deps.observed.transcriptOf(agent.id) ?? one.path, folder = agent.cwd ?? one.folder
    if (!one.isListed || path !== one.path || folder !== one.folder || (state === 'working' && one.row.state !== 'working')) due(one)
    const waits = state === 'asking' ? deps.observed.waitsFor(id) ?? deps.observed.waitsFor(agent.id) : undefined
    if (!one.isShut) stands(one, state, now, waits && { id: `${run} ${one.times} ${id} ${waits.nth}`, kind: waits.kind }, one.isListed ? now : agent.lastActivityAt)
    Object.assign(one, { path, folder, isListed: true, isResting, activeAt: agent.lastActivityAt })
    if (state !== 'stopped' && [pid, ...others].some((each) => each !== undefined && processAlive(each))) one.heldAt = now
    // The daemon runs it, and not only until its first answer: a script may be its client.
    if (isServed && now - one.seenBy >= FOUND_MS) one.inTerminal = true
    Object.assign(one.row, { name: agent.name, app: openedInName(agent) })
  }

  /** Which windows may have [one]. [living]: those in its folder. */
  function windowsOf(one: Held, living: readonly number[], its: HostAgent['state'], now: number): void {
    // A turn begins: some window has it, and not the one that was gone.
    const isBegun = one.its !== its && its === 'working'
    if (isBegun && one.isShut) reopen(one)
    if (isBegun || one.its === undefined) one.begunAt = now
    if (one.its !== its) one.quietAt = now
    one.its = its
    for (const window of one.windows ?? []) if (!processAlive(window)) one.windows!.delete(window)
    if (one.windows?.size === 0 && !one.isShut) shut(one, now)
    if (one.isShut || one.windows || !living.length) return
    // One that has another already is that one's, unless all have: then it was begun in the place of one of those.
    const taken = new Set([...held.values()].flatMap((other) => (other !== one && !other.isShut && other.windows?.size === 1 ? [...other.windows] : [])))
    const free = living.filter((window) => !taken.has(window))
    one.windows = new Set(free.length ? free : living)
  }
  /** Each window has one of them. Where fewer are left than may be in them, it is the one that they wrote to last, until it is seen
   *  which are held open. */
  function shareOut(now: number): void {
    const open = (): Held[] => [...held.values()].filter(({ isShut, windows }) => !isShut && windows?.size)
    for (const one of open()) {
      const inside = open().filter(({ windows }) => [...windows!].every((window) => one.windows!.has(window)))
      inside.sort((a, b) => Number(a.unheldAt === undefined) - Number(b.unheldAt === undefined) || a.begunAt - b.begunAt)
      for (const last of inside.slice(0, Math.max(0, inside.length - one.windows!.size))) shut(last, now)
      if (one.isShut || one.windows!.size > 1) continue
      const [window] = one.windows!
      for (const other of open()) if (other !== one && other.windows!.size > 1) other.windows!.delete(window)
    }
  }
  function shut(one: Held, now: number): void { Object.assign(one, { isShut: true, quietAt: now }) }
  function reopen(one: Held): void { Object.assign(one, { isShut: false, windows: undefined, unheldAt: undefined }) }

  /** [open]: the conversations that some process holds open. That says for certain what their windows only let one think. */
  function heldOpen(open: ReadonlySet<string>, now: number): void {
    for (const one of held.values()) {
      if (!one.isServed || !one.isListed) continue
      if (!open.has(one.row.conversation)) {
        one.unheldAt ??= now
        if (!one.isShut && one.wasHeld && now - one.unheldAt >= TWICE_MS) shut(one, now)
        continue
      }
      if (one.isShut && (one.unheldAt !== undefined || (one.its !== 'working' && now - one.quietAt >= LETS_GO_MS))) reopen(one)
      one.wasHeld = true
      one.unheldAt = undefined
    }
  }

  /** [since]: from when it stands so, where it stood otherwise before. */
  function stands(one: Held, state: OutsideRow['state'], now: number, question?: OutsideRow['question'], since = now): void {
    const { row } = one
    if (state !== row.state || question?.id !== row.question?.id) row.since = iso(since)
    // Over: what it wrote last may still tell whose it is, once more.
    if (state === 'stopped' && row.state !== 'stopped') one.dueAt = !one.verdict || one.verdict.again ? now : Infinity
    row.state = state
    row.question = question
  }

  /** [one] is not on the list. [pids]: the processes of those that are. */
  function missing(id: string, one: Held, pids: ReadonlySet<number | undefined>, now: number): void {
    one.isListed = false
    if (one.row.state === 'stopped') { if (now - Date.parse(one.row.since) >= DAY_MS || (one.verdict && !one.verdict.told)) drop(id); return }
    // That list is of the newest: one with words of theirs is kept as long as if it were on it.
    if (one.isResting) { if (!one.gone || now - one.activeAt >= DAY_MS) drop(id); return }
    // That list holds fifty, and forgets the one that rested longest (observed.ts evict): this one is there while its process is.
    const rests = one.row.state === 'idle' || one.row.state === 'failed'
    if (rests && one.pid !== undefined && !pids.has(one.pid) && processAlive(one.pid)) return
    // One of before our start may have ended long ago, and others had it since: it is over from when it was last known to stand so.
    stands(one, 'stopped', now, undefined, one.times ? now : Date.parse(one.row.since))
  }

  /** The clock was set back: they had it until no later than now, or what a script types until then would be theirs. */
  function setBack(one: Held, now: number): void {
    const upTo = (at: number | undefined): number | undefined => at === undefined ? undefined : Math.min(at, now)
    Object.assign(one, { heldAt: Math.min(one.heldAt, now), thereAt: upTo(one.thereAt), until: upTo(one.until), awaySince: upTo(one.awaySince) })
    if (one.gone) one.gone.until = Math.min(one.gone.until, now)
  }

  function look(): void {
    clearTimeout(looking)
    looking = undefined
    if (isOver) return
    try {
      const now = Date.now(), own = new Set<string>(), listed = new Set<string>(), pids = new Set<number | undefined>()
      for (const { engine, sessionId } of deps.own()) if (sessionId) own.add(keyOf(engine, sessionId))
      if (now < lookedAt) for (const one of held.values()) setBack(one, now)
      const entries = deps.entries()
      for (const { agent, source } of entries) if (source.id === 'harness' && agent.sessionId) own.add(keyOf(agent.engine, agent.sessionId))
      for (const { agent } of entries) {
        const { engine, sessionId, resting, lastActivityAt, callerPid } = agent
        if (!sessionId || unprompted(sessionId) || !isOurs(engine) || own.has(keyOf(engine, sessionId)) || (resting && now - lastActivityAt > DAY_MS)) continue
        see(agent, engine, sessionId, now)
        listed.add(keyOf(engine, sessionId))
        pids.add(callerPid).add(held.get(observedAgentId(engine, sessionId))?.pid)
      }
      for (const [id, one] of held) {
        const key = keyOf(one.row.engine, one.row.conversation)
        if (own.has(key)) takenOver(id, one, now)
        else if (!listed.has(key)) missing(id, one, pids, now)
      }
      // Once each is seen: whose window it is may show with another.
      shareOut(now)
      for (const one of held.values()) if (one.isShut && one.row.state !== 'stopped') stands(one, 'stopped', now)
      lookedAt = now
      hasFailed = false
    } catch (error) {
      // Once, not at each hook of every agent.
      if (!hasFailed) deps.log(`[device] outside list · read · ${errorKind(error)}`)
      hasFailed = true
      return
    }
    tell()
    askNext()
  }

  /** Harness has [one] now. That they had left it is seen only at a look, and what was typed since the last one may be a script's. */
  function takenOver(id: string, one: Held, now: number): void {
    const row = one.isPersons && one.canLeave ? rowOf(one, now) : null
    if (row) {
      clearTimeout(last.get(id)?.ends)
      last.set(id, { row: { ...row, state: 'stopped', since: iso(now), question: undefined, hasTerminal: false, until: iso(endOf(one)) }, ends: setTimeout(() => { last.delete(id); tell() }, LAST_MS) })
    }
    drop(id)
  }

  const givenTo = (id: string, now: number): Given[] => (gave.get(id) ?? []).filter(({ at }) => now - Date.parse(at) < GIVEN_MS)

  /** Null: it is not told of, or not yet. */
  function rowOf(one: Held, now: number): OutsideRow | null {
    const { verdict, row } = one
    // Its daemon may have it on its list for days yet.
    if (one.isShut && now - Date.parse(row.since) >= DAY_MS) return null
    if (!verdict?.told || (verdict.again && now - one.seenAt < HEAD_WAIT_MS)) return null
    const { folder, path, store } = verdict.told, clarifiedAt = clarifies.get(row.id), given = givenTo(row.id, now)
    const { process: had, from, until } = isGone(one) ? one.gone! : { process: one.isPersons ? processNow(one) : undefined, from: fromOf(one), until: one.until }
    return { ...row, folder, ...(path && { path }), ...(store && { store }), hasTerminal: row.hasTerminal && row.state !== 'stopped',
      ...((isGone(one) || one.isPersons || one.inTerminal || isToldByProcess(row.engine)) && { from: iso(from) }), ...(until !== undefined && { until: iso(until) }),
      // While it isn't known whether it is that process still, `from` is of none of its times.
      ...(one.awaySince !== undefined && (!one.was || isGone(one)) && { awaySince: iso(one.awaySince) }),
      ...(had && { process: had }), ...(clarifiedAt && { clarifiedAt }), ...(given.length > 0 && { given }) }
  }

  function tell(): void {
    const now = Date.now()
    let told = [...held.values()].flatMap((one) => { const row = rowOf(one, now); return row ? [{ one, row }] : [] })
    if (told.length > ROWS_MOST) {
      const kept = new Set([...told].sort((a, b) => RANKS[a.row.state] - RANKS[b.row.state] || b.one.activeAt - a.one.activeAt).slice(0, ROWS_MOST))
      // One that is over comes back by nothing but a hook, which tells of it anew.
      for (const { one, row } of told.filter((each) => !kept.has(each))) if (!one.isListed) drop(row.id)
      told = told.filter((each) => kept.has(each))
    }
    keeper.tell([...[...last].flatMap(([id, { row }]) => (held.has(id) ? [] : [row])), ...told.map(({ row }) => row)])
  }

  function askNext(): void {
    clearTimeout(asking)
    if (isOver || current) return
    if (hanging >= HANGING_MOST) { asking = passOver(); return }
    let next: Held | undefined
    for (const one of held.values()) if (!one.isAsked && one.dueAt < (next?.dueAt ?? Infinity)) next = one
    if (next) { const one = next; asking = setTimeout(() => void ask(one), Math.max(0, one.dueAt - Date.now())) }
  }

  /** Those that are never asked for while two hang: told of by their state alone, each as long after it came as those two. */
  function passOver(): NodeJS.Timeout | undefined {
    const waiting = [...held.values()].filter(({ verdict }) => !verdict), first = Math.min(...waiting.map(({ seenAt }) => seenAt))
    if (!waiting.length) return undefined
    return setTimeout(() => {
      for (const one of waiting) if (Date.now() - one.seenAt >= HANGS_MS) one.verdict ??= alone(one)
      tell()
      askNext()
    }, Math.max(0, first + HANGS_MS - Date.now()))
  }

  const alone = ({ folder }: Held): Verdict => ({ told: { folder: folder ?? '' }, again: true })

  async function ask(one: Held): Promise<void> {
    const { nth } = one
    current = one
    one.isAsked = true
    one.dueAt = Infinity
    hanging++
    const others = setTimeout(() => { one.verdict ??= alone(one); goOn(one) }, HANGS_MS)
    holding = others
    const verdict = await verdictOf(one)
    clearTimeout(others)
    hanging--
    one.isAsked = false
    if (one.nth !== nth) { goOn(one); return }
    one.verdict = verdict
    const { row: { id, state }, seenAt, wait } = one, now = Date.now()
    // Unless something changed since it was asked for, and it is asked for again at once.
    if (verdict.again && one.dueAt === Infinity) {
      const left = seenAt + HEAD_WAIT_MS - now
      if (state !== 'stopped') {
        // Its head may take minutes: once the wait for it is over it is told of all the same.
        one.dueAt = now + (left > 0 ? Math.min(wait, left) : wait)
        one.wait = Math.min(wait * 2, AGAIN_MOST_MS)
      // It is over, and no more of it will be written.
      } else if (left > 0) drop(id)
    }
    goOn(one)
  }

  function goOn(one: Held): void {
    if (current === one) current = undefined
    if (isOver) return
    tell()
    askNext()
  }

  async function verdictOf(one: Held): Promise<Verdict> {
    const { row: { engine, conversation }, path, folder, pid } = one
    try {
      if (pid !== undefined) await lookAt([one], true)
      const verdict = await whose({ engine, session: conversation, path, folder, hasTerminal: one.row.hasTerminal || isGone(one) })
      // An engine marks a script's run by how it was begun, and not by who types into it.
      return verdict.told && !mayBeRead({ ...one, verdict }) ? { ...verdict, told: { folder: verdict.told.folder } } : verdict
    } catch (error) {
      deps.log(`[device] outside list · whose · ${errorKind(error)}`)
      return alone(one)
    }
  }

  /** Only one that a person has or had before them in a terminal, or that was begun in an app or an editor and is in none. Codex's
   *  daemon is in none either, whoever its client is, and an app has a server of its own. Windows names none: there it is as its engine marks it. */
  const mayBeRead = (one: Held): boolean => {
    const { row, pid, tty, hadTty, isPersons, isResting, isServed, verdict } = one
    return isGone(one) || isPersons === true || (process.platform === 'win32' && tty === undefined ? !isAnybodys(row.engine, isResting) : !hadTty && !isServed && (pid === undefined || (tty === null && one.isUnderApp === true)) && verdict?.isInApp === true)
  }

  /** The list of processes, read now. Undefined: too soon after another. */
  async function readNow(): Promise<Table | undefined> {
    const now = Date.now()
    if (now - readAt < READ_MS) return undefined
    readAt = now
    lately = tableOf(await deps.readProcesses().catch(() => null))
    clearTimeout(forgetting)
    if (!isOver) forgetting = setTimeout(() => { lately = undefined }, READ_MS)
    return lately
  }

  function unknown(maker: number): void {
    if (unknowns.has(maker) || unknowns.size >= UNKNOWN_MOST) return
    unknowns.add(maker)
    deps.log(`[device] outside list · terminal not known · ${unknowns.size}`)
  }

  /** What is so of one of two terminals, whichever it is. */
  function both(a: Before | null | undefined, b: Before | null | undefined): Before | null | undefined {
    if (!a || !b) return a === null || b === null ? null : undefined
    return { from: Math.max(a.from, b.from), came: Math.max(a.came, b.came), canLeave: a.canLeave || b.canLeave, isInFront: a.isInFront && b.isInFront }
  }

  /** What a look at the terminal of [one]'s process says, begun at [now]: its answers may take seconds. */
  function met(one: Held, before: Before | null, now: number): void {
    // Away from it, or at another window of theirs: a script may type into this one.
    if (!before?.isInFront) {
      one.awayAt = now
      // What was typed since they were last seen there may be a script's.
      if (one.isPersons) one.until ??= Math.max(one.after, one.thereAt ?? writtenAt)
      return
    }
    const last = one.thereAt ?? writtenAt
    // As long as that they may have been away too, and nobody saw it, or ever since it began, where it is older than this run. What
    // they typed a moment ago is why it is looked at.
    const isUnseen = before.canLeave && (one.isPersons ? now - last > UNSEEN_MS : one.awayAt === undefined && (one.startedAt ?? one.seenBy) < openedAt)
    if (isUnseen) one.awayAt = now - LATE_MS
    const from = fromOf(one)
    // They came, or left and came back, one of those between two looks too.
    if (!one.isPersons || isUnseen || one.until !== undefined || before.came > last) one.after = Math.max(one.after, before.from, one.awayAt ?? 0)
    if (one.isPersons && fromOf(one) > from) one.awaySince = one.until ?? last
    Object.assign(one, { isPersons: true, canLeave: before.canLeave, thereAt: now, until: undefined })
  }

  /** Whether [one]'s process came to its conversation after it started, for all that is known: it had another before, or it ran as the
   *  file was last written and didn't have this one, or while another had it. */
  function isLate(one: Held, { generation, started = 0 }: RunningProcess): boolean {
    const hadAnother = [...held.values()].some((other) => other !== one && other.pid === one.pid && (!other.generation || other.generation === generation))
    return hadAnother || started < one.takenAt || (!one.ran && started < writtenAt)
  }

  /** What a person had before our start another process has now. */
  function wasAnothers(one: Held, { until = writtenAt }: NonNullable<Held['was']>): void {
    one.awaySince = until
    one.was = undefined
  }

  /** [one] is of before our start, and it is known which process has it now: the one that a person had is theirs still. */
  function takeBack(one: Held): void {
    if (!one.was || !one.generation) return
    const { process: had, after, until } = one.was
    one.was = undefined
    // Another has it, or it isn't known which: it is of the one of before until we stopped.
    if (one.others.length || had !== processOf(one.pid!, one.generation)) {
      one.after = Math.max(one.after, writtenAt)
      wasAnothers(one, { process: had, after, until })
      return
    }
    // They were away: if they are back, nobody saw when.
    Object.assign(one, { isPersons: true, canLeave: true, seenBy: after, after, until, awayAt: until === undefined ? undefined : Date.now() - LATE_MS })
  }

  /** What the list of processes and their terminals say of each of [all] now; [isAsk]: of the one that is asked for. Returned are those
   *  of which it changed whether a person is at their terminal, or whether their words may be read. */
  async function lookAt(all: readonly Held[], isAsk = false): Promise<Held[]> {
    const begun = Date.now(), scanned = tableOf(await deps.processes()?.catch(() => null))
    const has = (table: Table, { row, pid }: Held): boolean => isProcessOf(row.engine, table.get(pid!))
    const tableFor = (one: Held): Table => lately && !has(scanned, one) && has(lately, one) ? lately : scanned
    const unread = all.filter((one) => tableFor(one).get(one.pid!)?.tty === undefined).map(({ pid }) => pid!)
    const ttys = unread.length ? await processTtys(unread) : new Map<number, string | null>()
    const stood = (one: Held): string => `${one.row.hasTerminal} ${mayBeRead(one)}`, had = all.map(stood), nths = new Map<Held, number>(), toLookAt = new Map<number, string>(), tables = new Map<number, Table>()
    for (const one of all) {
      const { row: { engine } } = one, isUnknown = (): boolean => one.isPersons === undefined
      const pid = one.pid!, seen = tableFor(one).get(pid), tty = seen?.tty === undefined ? ttys.get(pid) : seen.tty && `/dev/${seen.tty}`
      // One that `ps` says nothing of keeps what is known of it.
      if (processAlive(pid)) one.tty = tty === undefined ? one.tty : tty
      else if (one.tty !== undefined) one.tty = null
      if (one.tty) one.hadTty = one.inTerminal = true
      nths.set(one, one.nth)
      // One that began since the list was read. Too soon after another it is asked for again once it may be.
      if (isAsk && isUnknown() && one.tty && !has(tableFor(one), one) && !await readNow()) one.dueAt = Math.min(one.dueAt, readAt + READ_MS)
      const table = tableFor(one), row = table.get(pid)
      if (one.nth !== nths.get(one)) continue
      if (one.generation && row?.generation && row.generation !== one.generation) { takeUp(one, one.activeAt); nths.set(one, one.nth) }
      if (!has(table, one)) continue
      one.generation = row!.generation
      one.isUnderApp = isUnderApp(pid, table)
      if (!one.isUnderApp) one.inTerminal = true
      takeBack(one)
      if (one.isPersons && one.canLeave && one.tty) for (const each of [pid, ...one.others]) tables.set(each, table)
      if (!isUnknown()) continue
      const each = one.others.map((other) => mayBePersons(engine, other, table)), mayBe = mayBePersons(engine, pid, table)
      // Which of them has it isn't known: it is a person's where all are.
      if (each.some((other) => other !== true) || (mayBe === false && each.length)) continue
      if (mayBe !== undefined) one.startedAt = isLate(one, row!) ? undefined : Math.max(row!.started ?? 0, ...one.others.map((other) => table.get(other)!.started ?? 0)) || undefined
      if (mayBe === false) one.isPersons = false
      if (mayBe && one.tty) {
        for (const other of [pid, ...one.others]) tables.set(other, table)
        if (isToldByProcess(engine)) toLookAt.set(pid, one.tty)
      }
    }
    const there = toLookAt.size ? await atTheirScreen(toLookAt) : new Set<number>(), before = new Map<number, Before | null>()
    for (const pid of toLookAt.keys()) if (!there.has(pid)) tables.delete(pid)
    for (const table of new Set(tables.values())) {
      const pids = [...tables].filter(([, its]) => its === table).map(([pid]) => pid)
      for (const [pid, one] of await inPersonsTerminal(pids, table, { tmux: deps.tmux, now: readNow, unknown })) before.set(pid, one)
    }
    return all.filter((one, n) => {
      // Another process has it since.
      if (one.nth !== nths.get(one)) return false
      // Codex's daemon runs it on with none of them there: it is in no terminal of theirs any more.
      const isGone = one.isServed && one.isPersons && !processAlive(one.pid!)
      const its = isGone ? null : one.others.reduce((all, other) => both(all, before.get(other)), before.get(one.pid!))
      if (its !== undefined && one.isPersons !== false) met(one, its, begun)
      one.row.hasTerminal = !!one.tty && one.isPersons === true
      return stood(one) !== had[n]
    })
  }

  /** A terminal closes without a hook. */
  async function readTtys(): Promise<void> {
    const live = [...held.values()].filter(({ pid, row }) => pid !== undefined && row.state !== 'stopped')
    if (isReadingTtys || !live.length) return
    isReadingTtys = true
    const others = await lookAt(live).catch(() => [])
    for (const one of others) due(one)
    isReadingTtys = false
    // Those are told of with their answers; that a person left or came back, now.
    if (!others.length) tell()
    askNext()
  }

  return {
    changed() { if (isScanned && !isOver) looking ??= setTimeout(look, LOOK_MS) },
    scanned(open) {
      if (isOver) return
      isScanned = true
      if (open) heldOpen(open, Date.now())
      const { claude, codex } = deps.conversations.places, now = JSON.stringify([claude.roots(), codex.roots()])
      if (now !== homes) for (const one of held.values()) if (one.verdict?.again && one.row.state !== 'stopped') due(one)
      homes = now
      lately = undefined
      readAt = Date.now()
      look()
      void readTtys()
    },
    clarified(agentId) {
      const agent = deps.entries().find((entry) => entry.source.id !== 'harness' && entry.agent.id === agentId)?.agent
      if (!agent?.sessionId || isOver) return
      clarifies.set(observedAgentId(agent.engine, agent.sessionId), iso(Date.now()))
      this.changed()
    },
    given(engine, conversation, words) {
      const id = observedAgentId(engine, conversation), now = Date.now(), one = { at: iso(now), words: givenDigest(words) }
      const set = (all: Given[]): void => { gave.delete(id); if (all.length) gave.set(id, all); this.changed() }
      set([...givenTo(id, now), one])
      // Of one that is not told of yet too: words wake it.
      if (gave.size > ROWS_MOST) gave.delete(gave.keys().next().value!)
      return () => set((gave.get(id) ?? []).filter((other) => other !== one))
    },
    async close() {
      isOver = true
      clearTimeout(looking)
      clearTimeout(asking)
      clearTimeout(holding)
      clearTimeout(forgetting)
      for (const { ends } of last.values()) clearTimeout(ends)
      await keeper.close()
    },
  }
}
