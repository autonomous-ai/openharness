/**
 * What each agent runs on, and what happened to it, as the tools of the person's agents see it:
 * `accounts_list { labels: true, agents, after? }` (docs/plans/2026-12-18-account-switch-design.md, "Agents check quota and
 * switch"). It has labels alone, put in as it is answered, and nothing of a guest's harness.
 *
 * Two things are told: a stop at a limit, and how a switch ended. Each is kept in the very write that keeps the stop's limit, or
 * that ends the switch's record, and has a number. An ask with the last number a client has seen is held until there is another,
 * so nobody has to look every few seconds.
 *
 * A stop and what follows it are one step: until it is worked, when the automatic setting has had its say, it is not told, and
 * nothing that was kept after it is. So the first answer that has the limit has the switch as well.
 *
 * A stop is known only once the agent's transcript was read. An answer about named agents, one of which could not be read in time,
 * has `unread: true`: an agent in it with no limit may stand at one, and is asked for again (#6048).
 */
import type { AgentView } from '../core/api.js'
import { codexTaskBoundary } from '../engines/codex/normalizer.js'
import { errorKind } from '../lib/log.js'
import { accountOf, homeHeard, homeOf } from './choices.js'
import { labelOf } from './labels.js'
import { nextAccount, type Candidate } from './rules.js'
import { askedSince, whichStop, type FoundStop } from './stops.js'
import type { AccountStore, DefaultsDeps, KeptEvent, NewEvent } from './store.js'
import { inTime, type createSwitcher } from './switcher.js'
import type { AccountEngine, AccountState, Identity, LimitWindow, SwitchBy, SwitchWaits, SwitchWhy } from './types.js'

/** `other`: credits, spend, team or an API key's: a limit no switch answers. */
export interface LabelledLimit { window: '5h' | 'week' | 'model' | 'other'; model?: string; resetsAt: number | null }

export interface LabelledAgent {
  id: string
  /** Null: on none, as with an API key, a local or API model, or another engine. Left out: it can't be told just now. */
  account?: string | null
  /** Its last turn ended on this limit, on the account it is on, and no turn began since: also after the reset. `next`: the account
   *  a switch would take by the last readings. */
  limit?: LabelledLimit & { next: string | null }
  /** A switch on its way, until its message is taken. `to` null: none is chosen yet. `waits`: nothing of the agent is touched yet,
   *  and for what. An older Harness doesn't say that. */
  switching?: { to: string | null; by: SwitchBy; waits?: SwitchWaits }
  /** How its last switch ended, until its next turn begins. */
  lastSwitch?: AccountEvent
}

export interface AccountEvent {
  seq: number; agentId: string; at: number; kind: 'limit' | 'switched' | 'not_switched'
  account: string; limit?: LabelledLimit; from?: string; to?: string; by?: SwitchBy; why?: SwitchWhy
}

export interface EventDeps extends DefaultsDeps {
  store: AccountStore
  switcher: Pick<ReturnType<typeof createSwitcher>, 'state' | 'by' | 'waits'>
  /** Who was signed in when last read. Asks nobody, and no more does the next one. */
  identity(id: string): Identity
  candidates(engine: AccountEngine): Promise<Candidate[]>
  /** Has [row] told which conversation each of those agents is in by now, where it was told of another or of none. False: that
   *  isn't known. It never rejects. */
  heardNow(agentIds: readonly string[]): Promise<boolean>
  /** Reads what the transcripts of those agents have gained. Whether each was read. It never rejects. */
  lookNow(agentIds: readonly string[]): Promise<boolean>
  now(): number
  log(line: string): void
}

const ENGINES: readonly AccountEngine[] = ['claude', 'codex']
/** How many agents an ask can name: as many as a tool can watch (core/toolWatches.ts). */
const AGENTS_MAX = 128
/** How many asks are held, and for how long: the core gives up on an answer after 30 s (core/serviceLinks.ts). */
const HELD_MAX = 64
const HELD_MS = 25_000
/** How long an ask waits for what is read first: a tool gives the whole answer 2 s. */
export const FRESH_MS = 1_500
/** What an account is called that was taken off since, or that nobody could tell. */
const UNKNOWN = 'Unknown account'
const WINDOWS: Record<LimitWindow, LabelledLimit['window']> = { five_hour: '5h', seven_day: 'week', model: 'model' }
const INVALID = { error: 'INVALID_REQUEST' }

/** The account that the agents in one home are on. `id` null: none. Left out: not known yet, or it can't be told just now. */
interface Home { key: string; id?: string | null; asked?: Promise<void>; said?: boolean }
const ON_NONE: Home = { key: '', id: null }
/** It has no conversation yet, and no home of its own. */
const NOT_TOLD: Home = { key: '' }

/** The stop that an agent's last turn ended at, and the account it was on then. `at`: the same in each copy of the conversation.
 *  `early`: its agent's home was not heard yet, so `on` may be another's. */
interface Stand { found: FoundStop; at: number; sessionId: string; on: Home; early: boolean }
/** [begun]: the number of the switch that a turn began after. */
interface Its { row: AgentView; runs: boolean; home?: Home; stand?: Stand; begun?: number }
/** A stop that is being worked. `since`: the last number before that. */
interface Work { agentId: string; stand: Stand; since: number; over: Promise<void> }
interface Way { to: string | undefined; by: SwitchBy; waits: SwitchWaits | null }
type End = Extract<NewEvent, { by: SwitchBy }>

export function createEvents({ store, switcher, identity, candidates, heardNow, lookNow, now, log, ...defaults }: EventDeps): {
  /** The store for whatever keeps a stop's limit or ends a switch: what happened goes in that very write. */
  store: AccountStore
  /** Every row of every agent here, as the core tells it. */
  row(row: AgentView): void
  gone(agentId: string): void
  /** What a look at that agent's transcript read, with the stop that its last turn ended at (watch.ts). */
  read(row: AgentView, lines: readonly string[], last: FoundStop | null): void
  /** That stop is told once [work] is over: by then a switch that follows from it was asked for. */
  stopped(found: FoundStop, row: AgentView, work: () => Promise<void>): Promise<void>
  /** That agent's switch is in another state. To be told in the very tick: its record ends in the same one. */
  changed(agentId: string): void
  /** Answers once there is anything after `after`, or in HELD_MS, and at once without it. Nothing is held past [closed]. Rejects when
   *  the accounts can't be read. */
  answer(payload: Record<string, unknown>, closed?: AbortSignal): Promise<Record<string, unknown>>
} {
  /** Those that run, and those whose switch is under way. No guest's. */
  const agents = new Map<string, Its>()
  const works = new Set<Work>()
  const ways = new Map<string, Way>()
  /** How the switches ended that end in this tick. */
  const ends = new Map<string, End>()
  const held = new Set<() => void>()
  let looked: Promise<void> | null = null

  /** Until the accounts' folders were looked at once, an agent in one would be said to be on none. */
  const haveLooked = (): Promise<void> => looked ??= store.look().catch((error: unknown) => {
    looked = null
    throw error
  })

  /** Agents in one home are on one account, so each home is looked at once, until the accounts are others. */
  function homeNow(its: Its): Home {
    const { row } = its, { engine, claudeHome, codexHome, transcriptPath } = row, inHome = homeOf(row)
    if (!isEngine(engine) || row.grid || row.gateway) return ON_NONE
    if (inHome === undefined && !(engine === 'codex' ? codexHome : claudeHome)) return NOT_TOLD
    const accounts = store.list(engine)
    const key = JSON.stringify([engine, claudeHome, codexHome, !transcriptPath, inHome, accounts.map(({ id }) => id)])
    if (its.home?.key !== key) its.home = [...agents.values()].find(({ home }) => home?.key === key)?.home ?? { key }
    const { home } = its
    if (home.id === undefined) home.asked ??= accountOf(row, accounts, defaults).then((account) => { home.id = account?.id ?? null }, (error: unknown) => {
      // Asked again the next time, and said once.
      home.asked = undefined
      if (!home.said) log(`agent's account not found · ${errorKind(error)}`)
      home.said = true
    })
    return home
  }

  /** Where the agent stands as of [found]. One that is read again, also in the copy that a switch made, was on the account it was on. */
  function standOf(its: Its, found: FoundStop): Stand {
    const { row } = its, { agentId, sessionId } = row, at = row.engine === 'codex' ? whichStop('codex', found.at) * 1000 : found.at
    if (its.stand?.at === at) return its.stand
    const kept = store.events(now()).filter((each) => each.agentId === agentId)
    // Read by an earlier process. One of over a day ago was never kept, but a switch since may be.
    const id = kept.find((each) => each.kind === 'limit' && each.at === at)?.account
      ?? (kept.find((each) => each.kind === 'switched' && each.at > at) as End | undefined)?.from
    return its.stand = { found, at, sessionId, on: id ? { key: '', id } : homeNow(its), early: !id && !homeHeard(row) }
  }

  const label = (id: string | null): string => {
    const account = ENGINES.flatMap((engine) => store.list(engine)).find((each) => each.id === id)
    return account ? labelOf(account) : UNKNOWN
  }
  const isOnKey = (id: string | null | undefined): boolean => !!id && identity(id).state === 'apiKey'

  /** [on]: the account, which on an API key has no limit that a switch answers. */
  function limitOf({ stop, quota }: FoundStop, on: string | null | undefined): LabelledLimit {
    const resetsAt = stop?.resetsAt ?? quota.resets ?? null
    if (!stop || on === null || isOnKey(on)) return { window: 'other', resetsAt }
    return { window: WINDOWS[stop.window], ...(stop.window === 'model' && stop.model !== null ? { model: stop.model } : {}), resetsAt }
  }
  const limitEvent = ({ agentId, stand: { at, found, on } }: Work): NewEvent =>
    ({ agentId, at, account: on.id ?? null, kind: 'limit', limit: limitOf(found, on.id) })

  function endEvent(agentId: string, { show, why, from, to }: AccountState, by: SwitchBy): End {
    const on = (show === 'moved' || why === 'lab_refused' ? to : from) ?? agents.get(agentId)?.home?.id ?? null
    const its = { agentId, at: now(), by, account: on, ...(from ? { from } : {}) }
    // `to` is then the account whose reset is first.
    if (show === 'none') return { ...its, kind: 'not_switched', why: 'no_room' }
    return { ...its, kind: show === 'moved' ? 'switched' : 'not_switched', ...(to ? { to } : {}), ...(why ? { why } : {}) }
  }

  /** What is there already is not written again. */
  const keep = (event: NewEvent): Promise<void> =>
    store.happened([event]).catch((error: unknown) => { log(`event not kept · ${errorKind(error)}`) })

  async function ended(agentId: string, way: Way | undefined, event: End): Promise<void> {
    ends.set(agentId, event)
    // By then the switch's record was ended, and the event with it, but for a switch that nobody knows the end of.
    await null
    ends.delete(agentId)
    await keep(event)
    if (ways.get(agentId) === way) settled(agentId)
    wake()
  }

  function settled(agentId: string): void {
    ways.delete(agentId)
    if (agents.get(agentId)?.runs === false) agents.delete(agentId)
  }

  function wake(): void { for (const look of [...held]) look() }

  const isOf = (event: KeptEvent, { agentId, stand }: Work): boolean => event.kind === 'limit' && event.agentId === agentId && event.at === stand.at
  /** The last number that is told. It never goes back: what was kept before a stop is worked again was told. */
  function cursor(): number {
    const first = store.events(now()).find((each) => [...works].some((work) => each.seq > work.since && isOf(each, work)))
    return first ? first.seq - 1 : store.seq()
  }

  function told(event: KeptEvent): AccountEvent {
    const account = label(event.account)
    if (event.kind === 'limit') return { ...event, account }
    const { from, to } = event
    return { ...event, account, ...(from ? { from: label(from) } : {}), ...(to ? { to: label(to) } : {}) }
  }

  /** [events]: those that are told by now. [withNew]: also a stop that is not. */
  function shown(its: Its, events: readonly KeptEvent[], offered: ReadonlyMap<string, readonly Candidate[]>, withNew: boolean): LabelledAgent {
    const { row: { agentId: id, engine, model, sessionId }, stand, begun } = its, { id: on } = homeNow(its), kept = ways.get(id)
    // One that only waits for an agent that was closed, or whose pane a shell or another engine has by now, is no more than its record.
    const way = kept?.waits && !(its.runs && isEngine(engine)) ? undefined : kept
    const stands = stand && (withNew || ![...works].some((work) => work.stand === stand && !events.some((each) => isOf(each, work))))
      // Switched since, or in another conversation.
      && (!stand.on.id || on === undefined || stand.on.id === on) && (!stand.sessionId || !sessionId || stand.sessionId === sessionId)
    const last = events.findLast((each) => each.agentId === id && each.kind !== 'limit')
    const next = ({ window }: LabelledLimit): string | null => {
      if (window === 'other' || !on || !isEngine(engine)) return null
      const there = offered.get(engine)!, who = there.find(({ account }) => account.id === on)?.identity, key = who?.state === 'in' ? who.key : null
      // A Codex account that is none to go to is none to leave either: its conversations are its own still (#5900).
      if (engine === 'codex' && !who) return null
      const { to } = nextAccount({ key, model: stand!.found.model ?? model }, there, store.cooldowns(now()), now(), store.paused(engine))
      return to && labelOf(to)
    }
    const limit = stands && limitOf(stand.found, on)
    return {
      id, ...(on === undefined ? {} : { account: on === null || isOnKey(on) ? null : label(on) }),
      ...(limit ? { limit: { ...limit, next: next(limit) } } : {}),
      ...(way ? { switching: { to: way.to === undefined ? null : label(way.to), by: way.by, ...(way.waits ? { waits: way.waits } : {}) } } : {}),
      ...(last && last.seq !== begun ? { lastSwitch: told(last) } : {}),
    }
  }

  return {
    store: {
      ...store,
      async cool(entries, at) {
        const its = [...works].filter(({ stand }) => entries.some(({ hitAt }) => hitAt === stand.found.at))
        await Promise.all(its.map(({ stand }) => stand.on.asked))
        return store.cool(entries, at, its.map(limitEvent))
      },
      endSwitch(agentId) {
        const end = ends.get(agentId)
        if (!end) return store.endSwitch(agentId)
        // A stop that it left behind came first, and nothing more follows from that one.
        const before = [...works].filter(({ agentId: id, stand }) => id === agentId && stand.on.id && stand.on.id !== end.to)
        for (const each of before) works.delete(each)
        return store.endSwitch(agentId, [...before.map(limitEvent), end])
      },
    },
    row(row) {
      const { agentId } = row, its: Its = { ...agents.get(agentId), row, runs: true }
      if (row.guest) return void agents.delete(agentId)
      agents.set(agentId, its)
      const on = homeNow(its), { stand } = its
      if (stand?.early && stand.sessionId === row.sessionId && homeHeard(row)) Object.assign(stand, { on, early: false })
    },
    gone(agentId) {
      const its = agents.get(agentId)
      if (its) its.runs = false
      if (!ways.has(agentId)) agents.delete(agentId)
    },
    read({ agentId, engine }, lines, last) {
      const its = agents.get(agentId)
      if (!its || !isEngine(engine)) return
      if (last) standOf(its, last)
      else if (hasTurn(engine, lines)) its.stand = undefined
      const end = store.events(now()).findLast((each) => each.agentId === agentId && each.kind !== 'limit')
      if (end && askedSince(engine, lines, end.at)) its.begun = end.seq
    },
    stopped(found, { agentId }, work) {
      const its = agents.get(agentId)
      if (!its) return work()
      const at: Work = { agentId, stand: standOf(its, found), since: store.seq(), over: Promise.resolve() }
      works.add(at)
      return at.over = (async () => {
        try { await work() } finally {
          await at.stand.on.asked
          // One that no limit was kept for, as of credits.
          await keep(limitEvent(at))
          works.delete(at)
          wake()
        }
      })()
    },
    changed(agentId) {
      const state = switcher.state(agentId), by = switcher.by(agentId), way = ways.get(agentId)
      if (state && (state.show === 'waiting' || state.show === 'moving')) ways.set(agentId, { to: state.to, by: by!, waits: switcher.waits(agentId) })
      // The lab can refuse the conversation only as its first turn there ends.
      else if (state && (way || state.why === 'lab_refused')) void ended(agentId, way, endEvent(agentId, state, by!))
      // Cancelled, or its agent was closed.
      else settled(agentId)
    },
    async answer({ agents: named, after }, closed) {
      if (named !== 'all' && !(Array.isArray(named) && named.length <= AGENTS_MAX)) return INVALID
      if (after !== undefined && !(Number.isSafeInteger(after) && after as number >= 0)) return INVALID
      await haveLooked()
      const isNamed = (id: string): boolean => named === 'all' || named.includes(id)
      const asked = (): Its[] => [...agents].flatMap(([id, its]) => isNamed(id) ? its : [])
      // Ones it was given before the file was lost are none of these.
      const isLost = after !== undefined && after as number > store.seq(), since = isLost ? 0 : after as number | undefined
      const news = (upTo: number): KeptEvent[] => since === undefined ? []
        : store.events(now()).filter(({ seq, agentId }) => seq > since && seq <= upTo && isNamed(agentId))
      // Until its look is over, also one that takes longer than is waited for.
      let isUnread = named !== 'all'
      const fresh = (gone?: AbortSignal): Promise<unknown> => inTime(FRESH_MS, async () => {
        if (named !== 'all') {
          // Also of one it was not told of yet, as it has just started.
          const isHeard = await heardNow(named)
          isUnread = !await lookNow(asked().map(({ row }) => row.agentId)) || !isHeard
        }
        await Promise.all(asked().map((its) => homeNow(its).asked))
        // With `after` it follows as an event.
        if (named !== 'all' && after === undefined) await Promise.allSettled([...works].filter(({ agentId }) => isNamed(agentId)).map((each) => each.over))
      }, gone)
      const mayHold = since !== undefined && !isLost && !closed?.aborted, isFull = held.size >= HELD_MAX
      if (!mayHold || isFull) await fresh()
      // It hears of what comes before it looks at what there is.
      else await inTime(HELD_MS, (signal) => new Promise<void>((resolve) => {
        let isRead = false
        const look = (): void => { if (isRead && news(cursor()).length) resolve() }
        held.add(look)
        signal.addEventListener('abort', () => { held.delete(look) }, { once: true })
        void fresh(signal).then(() => { isRead = true; look() })
      }), closed)
      const offered = new Map(await Promise.all(ENGINES.map(async (engine) => [engine, await candidates(engine)] as const)))
      const upTo = cursor(), events = news(upTo), kept = store.events(now()).filter(({ seq }) => seq <= upTo)
      return {
        labels: true, cursor: upTo, agents: asked().map((its) => shown(its, kept, offered, named !== 'all' && after === undefined)), events: events.map(told),
        ...(mayHold && isFull && !events.length ? { held: false } : {}), ...(isUnread ? { unread: true } : {}),
      }
    },
  }
}

const isEngine = (value: unknown): value is AccountEngine => ENGINES.includes(value as AccountEngine)

/** Whether [lines] have anything of a turn: the person's words, or what the agent did. */
const hasTurn = (engine: AccountEngine, lines: readonly string[]): boolean => askedSince(engine, lines, -Infinity)
  || lines.some((line) => engine === 'codex' ? codexTaskBoundary(line) !== null : isAnswer(line))

function isAnswer(line: string): boolean {
  try {
    const { type, isSidechain } = JSON.parse(line)
    return type === 'assistant' && isSidechain !== true
  } catch { return false }
}
