/**
 * What an agent that stopped at its account's limit is offered: the next account, a sign-in, or the first reset. In
 * memory alone: after a restart the stop is read from the transcript again (watch.ts), and one that was answered is
 * `handled` in the store.
 *
 * A stop is worked in this order: whether it counts, whose account it is by the agent's home, that account's limit, and
 * then the choice. Whose account it is can't always be told: then there is no choice, or the stop alone, never another
 * account's.
 * It is worked again when something new comes, as a reading or a list, and not by a timer. The one timer is for the first
 * reset that ends a choice or brings an account back, and without a choice there is none.
 *
 * What is given may reject: that is one line by its kind, and is taken for "not known".
 */
import { isDeepStrictEqual } from 'node:util'
import type { AgentView } from '../core/api.js'
import { accountHome } from '../lib/accountHome.js'
import { errorKind } from '../lib/log.js'
import { blocked, cooldownOf, counts, fromReading, nextAccount, showsRoom, untilOf, type Candidate } from './rules.js'
import { isHeldByHistory, startable, switchable } from './ownHistory.js'
import { byPlace, nameOf } from './shared.js'
import type { FoundStop } from './stops.js'
import { defaultFolders, isOne, launchEnv, see, type AccountStore, type DefaultsDeps, type readAccountKeys } from './store.js'
import type { Account, AccountEngine, AccountState, Cooldown, Identity, Stop, UsageWindow } from './types.js'

/** What one agent is offered. `model`: what it runs. `codex`: Codex is signed in here with room, where no account of the
 *  agent's own engine is left.
 *
 *  `state` is for a frame that a guest may see, so it holds ids and codes only. `choice` with `to` is a switch to it, and
 *  `none` has there whose reset is first, or with `paused` its own reset alone. `choice` with neither `to` nor `why` is the
 *  stop alone, with nothing known to go to, so that its person hears of it once. `choice` with `why: 'signed_out'` is a
 *  sign-in: in the folder `to`, or of the account `elsewhere`, by its key, which is signed in on another computer and on no
 *  folder here. */
export interface Choice { agentId: string; stop: Stop; model: string | null; state: AccountState; codex: boolean; elsewhere?: string }

export interface ChoiceDeps extends DefaultsDeps {
  store: AccountStore
  /** `readAccountKeys` of the store's folder: since when an account is signed in where it is. */
  keys(): ReturnType<typeof readAccountKeys>
  /** Who is signed in to that folder. The store has been told whose it is by the time this answers. */
  identity(account: Account): Promise<Identity>
  /** The newest reading of the account [key], wherever it was taken. Null: none. Neither of the two may call `again`. */
  reading(engine: AccountEngine, key: string): Promise<readonly UsageWindow[] | null>
  /** How many background commands that agent runs. */
  commands(row: AgentView): Promise<number>
  /** What `at` answers of that agent is another now. */
  changed(agentId: string): void
  /** The limits that stops made here, for the other computers. */
  cooled(entries: readonly Cooldown[]): void
  /** An agent stopped with no account left to go to: once a stop. */
  allLimited(stop: Stop): void
  now(): number
}

export interface Choices {
  /** A stop, as its transcript tells it. Resolves once it is worked, and never rejects. */
  stopped(found: FoundStop, row: AgentView): Promise<void>
  /** The person wrote to that agent, in a message of [at]: a stop since then is that message's own, and stays. With no [at] the
   *  agent is no more, and neither is any stop of it until now. */
  asked(agentId: string, at?: number): void
  /** That agent is in this conversation now. A stop of another one is over. */
  isIn(agentId: string, sessionId: string): void
  /** It runs again: the stop it ended at is told once more, and counts. */
  back(agentId: string): void
  /** The person waits, or dismissed it. False: not the stop it shows. */
  wait(agentId: string, stopId: string): boolean
  /** A switch took it. */
  answered(agentId: string, stopId: string): void
  /** Something new was read or heard, and the store has it: every open choice is made again. */
  again(): void
  /** The same for [engine] alone. Resolves once they are made. */
  renewed(engine: AccountEngine): Promise<void>
  /** Resolves once the choices of [engine] that are being made again now are made. Makes none. */
  made(engine: AccountEngine): Promise<void>
  at(agentId: string): Choice | null
  all(): Choice[]
  close(): void
}

/** An agent's last stop, until it is answered, its limit ends or the person writes. */
interface Open {
  readonly row: AgentView
  readonly stop: Stop
  readonly model: string | null
  /** Whose limit it is, once that is known. */
  of?: { account: Account; key: string }
  /** Null: not worked yet, so nobody is told. */
  shown: Choice | null
  /** When the first account comes back from its limit, for an agent that has none to go to. */
  again: number
  saidAllLimited?: true
}

const ENGINES: readonly AccountEngine[] = ['claude', 'codex']
/** How long a stop can be told after a message to its agent was heard or its choice was answered: its line was read just
 *  before. */
const LATE_MS = 60_000
/** The longest a timer runs. It looks again then. */
const TIMER_MAX_MS = 2 ** 31 - 1

export function createChoices(deps: ChoiceDeps): Choices {
  const { store, now } = deps
  /** By agent. */
  const open = new Map<string, Open>()
  /** Up to when each agent's stops are over, by the time they were written. Kept for LATE_MS from when that was heard. */
  const done = new Map<string, { until: number; heard: number }>()
  /** One thing after another for each engine, in the order it came. */
  const last: Record<AccountEngine, Promise<void>> = { claude: Promise.resolve(), codex: Promise.resolve() }
  /** The engines whose choices will be made again by something that waits for its turn. */
  const due = new Set<AccountEngine>()
  let timer: NodeJS.Timeout | undefined
  let closed = false

  function queue(engine: AccountEngine, work: (round: Round) => Promise<void>): Promise<void> {
    return last[engine] = last[engine].then(async () => { if (!closed) await work(createRound(deps)) })
      .catch((error) => log(`choice not made · ${errorKind(error)}`))
  }

  /** Makes every open choice of [engine] again. */
  function refresh(engine: AccountEngine): void {
    if (due.has(engine) || ![...open.values()].some(({ stop }) => stop.engine === engine)) return
    due.add(engine)
    void queue(engine, async (round) => {
      due.delete(engine)
      for (const its of [...open.values()]) if (its.stop.engine === engine && isOpen(its)) await work(its, round)
    })
  }

  const isOpen = (its: Open): boolean => open.get(its.stop.agentId) === its

  async function work(its: Open, round: Round): Promise<void> {
    const { stop, row, model } = its, { engine } = stop
    const account = its.of?.account ?? await round.of('account not found', () => accountOf(row, store.list(engine), deps))
    if (account === undefined) return
    const identity = account && await round.identity(account)
    if (!identity || identity.state !== 'in' && identity.state !== 'unknown') return end(its)
    if (identity.state === 'in') {
      const kept = (await round.of('keys not read', async () => deps.keys()))?.[account.id]
      // Somebody signed in there, and the store doesn't say when.
      if (kept?.key !== identity.key) return
      // The stop is the one's who was signed in before. A time ahead of the clock was written by one since set back.
      if (kept.since !== undefined && kept.since > stop.at && kept.since <= now()) return end(its)
      its.of = { account, key: identity.key }
    }
    const base = { stop: stop.id, from: account.id }, resetsAt = stop.resetsAt === null ? {} : { resetsAt: stop.resetsAt }
    const chosen = { agentId: stop.agentId, stop, model, codex: false }
    const alone: Choice = { ...chosen, state: { show: 'choice', ...base, ...resetsAt } }
    // Known once, it stays whose it was while nobody can tell.
    if (!its.of) return show(its, alone)
    // Before the limit is told: the automatic switch then puts this account's agents in line, this one as if it had met no limit
    // unless its own choice comes first, and the disks may take a while.
    const [{ all, candidates }, stays] = await Promise.all([round.candidates(engine), round.of('history not told', () => isHeldByHistory(account, deps))])
    const { key } = its.of, limit = cooldownOf(stop, key)
    const cooled = await round.of('limit not kept', () => store.cool([limit], now()))
    if (cooled?.length) tell(() => deps.cooled(cooled))
    if (!isOpen(its)) return
    // A later reading showed room: it has reset early.
    if (store.held(now()).some((each) => each.ended !== undefined && each.ended >= stop.at && isSameLimit(each, limit))) return end(its)

    // One that keeps its own history lets no conversation of its go on anywhere else either (#6416).
    if (stays) return show(its, alone)
    const kept = all.filter((each) => !candidates.includes(each)), at = now()
    const limits = [...store.cooldowns(at), limit], paused = store.paused(engine)
    const next = nextAccount({ key, model }, candidates, limits, at, paused)
    its.again = next.to === null ? next.firstReset?.until ?? Infinity : Infinity
    const isSpent = (other: string): boolean => other === key || blocked(other, model, limits, at) !== null
    // The person keeps a paused one out of every "next": not offered to sign in to, nor waited on as one that may have room.
    const isOut = (other: string): boolean => paused.has(other) || isSpent(other)
    if (next.to) {
      const commands = await round.of('commands not counted', () => deps.commands(row))
      return show(its, { ...chosen, state: { show: 'choice', ...base, to: next.to.id, ...resetsAt, ...(commands ? { commands } : {}) } })
    }
    const signIn = toSignIn(engine, candidates, all, isOut)
    if (signIn) {
      const { to, elsewhere } = signIn
      return show(its, {
        ...chosen, state: { show: 'choice', why: 'signed_out', ...base, ...(to ? { to } : {}), ...resetsAt }, ...(elsewhere ? { elsewhere } : {}),
      })
    }
    // One of them may have room, so it can't be said that all are at their limit.
    const unknownOf = (out: (key: string) => boolean): Candidate[] => candidates.filter((each) => each.identity.state === 'unknown'
      && each.account.id !== account.id && (each.account.key === null || !out(each.account.key)))
    const unknown = unknownOf(isOut)
    if (unknown.length) {
      const offered = its.shown?.state.show === 'choice' && its.shown.state.to
      return unknown.some((each) => each.account.id === offered) ? undefined : show(its, alone)
    }
    // One with its own history may have room too, though this agent can't go there.
    if (kept.some(({ account: { id, key: known }, identity: read }) => id !== account.id
      && (read.state === 'in' ? !isSpent(read.key) : read.state === 'unknown' && (known === null || !isSpent(known))))) return show(its, alone)
    // No other account anywhere. One that another computer is on and that was never added is none of the person's accounts.
    const others = store.elsewhere().flatMap(({ accounts }) => accounts)
      .some((each) => each.engine === engine && each.key !== key && store.known(engine, each.key))
    if (!others && store.list(engine).every((each) => each.key === null || each.key === key)) return show(its, alone)
    const codex = engine === 'claude' && hasRoom((await round.candidates('codex')).all, store.cooldowns(at), at, store.paused('codex'))
    if (!isOpen(its)) return
    // Not every account is at its limit where a Pause is all that kept one from being offered or waited on.
    const byPause = next.paused || toSignIn(engine, candidates, all, isSpent) !== null || unknownOf(isSpent).length > 0
    show(its, { ...chosen, codex, state: byPause
      // Its line names its own limit, so the reset is its own: one of another account would be said as its.
      ? { show: 'none', ...base, ...resetsAt, paused: true }
      : { show: 'none', ...base, ...(next.firstReset ? { to: next.firstReset.account.id, resetsAt: next.firstReset.until } : {}) } })
    if (byPause) return
    if (!its.saidAllLimited) tell(() => deps.allLimited(stop))
    its.saidAllLimited = true
  }

  /** The first account that isn't signed in here and isn't known to be at its limit: in a folder here, else one that another
   *  computer is signed in to. One that was never added anywhere has no name to ask for it by, and a folder here that nobody
   *  ever signed in to, as a cancelled sign-in leaves, is no account yet. Nor is one elsewhere offered by a name that another
   *  account here shows: its person would read that they are to sign in to the one they have. */
  function toSignIn(engine: AccountEngine, candidates: readonly Candidate[], all: readonly Candidate[], isOut: (key: string) => boolean): { to?: string; elsewhere?: string } | null {
    // Where that can't be told, it may be.
    const here = new Set(all.map(({ account, identity }) => identity.state === 'in' ? identity.key : identity.state === 'unknown' ? account.key : null))
    const may = (key: string): boolean => !here.has(key) && !isOut(key)
    const folder = candidates.find(({ account, identity }) =>
      account.home !== null && identity.state === 'out' && account.key !== null && may(account.key))
    if (folder) return { to: folder.account.id }
    const there = new Set(store.elsewhere().flatMap(({ accounts }) => accounts.filter((each) => each.engine === engine).map((each) => each.key)))
    const isTaken = (key: string): boolean => store.list(engine).some((account) =>
      account.key !== null && account.key !== key && nameOf(account) === nameOf(store.known(engine, key)))
    const [first] = store.shared().filter((each) => each.engine === engine && there.has(each.key) && may(each.key) && !isTaken(each.key)).sort(byPlace)
    return first ? { elsewhere: first.key } : null
  }

  function show(its: Open, choice: Choice): void {
    if (!isOpen(its)) return
    const before = its.shown
    its.shown = choice
    arm()
    if (!isDeepStrictEqual(before, choice)) tell(() => deps.changed(its.stop.agentId))
  }

  function end(its: Open | undefined): void {
    if (!its || !isOpen(its)) return
    open.delete(its.stop.agentId)
    arm()
    if (its.shown) tell(() => deps.changed(its.stop.agentId))
  }

  /** What is over by the clock, at every call too: no timer runs while the computer sleeps. */
  function sweep(): void {
    const at = now()
    for (const [agentId, { heard }] of done) if (at - heard >= LATE_MS || at < heard) done.delete(agentId)
    for (const its of [...open.values()]) {
      if (untilOf(its.stop) <= at) end(its)
      else if (its.again <= at) {
        its.again = Infinity
        refresh(its.stop.engine)
      }
    }
  }

  function arm(): void {
    clearTimeout(timer)
    timer = undefined
    const first = [...open.values()].filter((its) => its.shown).reduce((min, its) => Math.min(min, untilOf(its.stop), its.again), Infinity)
    if (first === Infinity) return
    timer = setTimeout(() => { sweep(); arm() }, Math.min(Math.max(first - now(), 1), TIMER_MAX_MS))
    timer.unref()
  }

  /** The stops of that agent are over that were written up to [until]: never one ahead of the clock, which was set back. */
  function over(agentId: string, until: number): void {
    const heard = now()
    done.set(agentId, { until: Math.max(Math.min(until, heard), done.get(agentId)?.until ?? 0), heard })
  }

  function answered(agentId: string, stopId: string): void {
    sweep()
    const its = open.get(agentId)
    if (its?.stop.id !== stopId) return
    // Not up to now: the agent can have met another limit since, which is told only after this.
    over(agentId, its.stop.at)
    end(its)
    store.handle(its.stop).catch((error) => log(`answer not kept · ${errorKind(error)}`))
  }

  return {
    async stopped(found, row) {
      if (closed) return
      sweep()
      const { stop, at } = found, { agentId } = row, before = open.get(agentId)
      if (before && at === before.stop.at) return
      // Its turn ended again since.
      if (before && at > before.stop.at) end(before)
      if (!stop || !counts(stop, { pickedAt: store.pickedAt(agentId), handled: store.handled(stop.id), now: now() })) return
      const its: Open = { row, stop, model: found.model ?? row.model, shown: null, again: Infinity }
      // One that is over already is still a limit of its account.
      if (at > Math.max(open.get(agentId)?.stop.at ?? 0, done.get(agentId)?.until ?? 0)) open.set(agentId, its)
      await queue(stop.engine, async (round) => {
        await round.of('folders not looked at', () => store.look())
        await work(its, round)
      })
    },
    asked(agentId, at = Infinity) {
      sweep()
      // A message and its refusal can be of one millisecond.
      over(agentId, at - 1)
      const its = open.get(agentId)
      if (its && its.stop.at < at) end(its)
    },
    isIn(agentId, sessionId) {
      const its = open.get(agentId)
      if (its && its.row.sessionId !== sessionId) end(its)
    },
    back(agentId) { done.delete(agentId) },
    wait(agentId, stopId) {
      sweep()
      if (open.get(agentId)?.shown?.stop.id !== stopId) return false
      answered(agentId, stopId)
      return true
    },
    answered,
    again() {
      sweep()
      for (const engine of ENGINES) refresh(engine)
    },
    renewed(engine) {
      refresh(engine)
      return last[engine]
    },
    made: (engine) => last[engine],
    at(agentId) {
      sweep()
      return open.get(agentId)?.shown ?? null
    },
    all() {
      sweep()
      return [...open.values()].flatMap(({ shown }) => shown ?? [])
    },
    close() {
      closed = true
      open.clear()
      arm()
    },
  }
}

/** One time of working: each folder is asked once who is signed in there, and each failure is said once. */
interface Round {
  /** [ask]'s answer, or undefined when it rejected. */
  of<T>(what: string, ask: () => Promise<T>): Promise<T | undefined>
  identity(account: Account): Promise<Identity>
  /** The accounts an agent may run on, and of them those a switch may go to (ownHistory.ts). */
  candidates(engine: AccountEngine): Promise<{ all: Candidate[]; candidates: Candidate[] }>
}

function createRound({ store, identity: read, reading, home, env }: ChoiceDeps): Round {
  const said = new Set<string>()
  const identities = new Map<string, Promise<Identity>>()
  const candidates = new Map<AccountEngine, ReturnType<Round['candidates']>>()
  const of: Round['of'] = async (what, ask) => {
    try { return await ask() } catch (error) {
      const line = `${what} · ${errorKind(error)}`
      if (!said.has(line)) log(line)
      said.add(line)
      return undefined
    }
  }
  const identity: Round['identity'] = (account) => {
    const asked = identities.get(account.id) ?? of('identity not read', () => read(account)).then((its) => its ?? { state: 'unknown' as const })
    identities.set(account.id, asked)
    return asked
  }
  return {
    of, identity,
    candidates(engine) {
      const make = async () => {
        const there = store.list(engine).map((account) => ({ account }))
        const [any, ready] = await Promise.all([startable(there), switchable(there, { home, env })])
        const all = await Promise.all(any.map(async ({ account }) => {
          const its = await identity(account)
          const windows = its.state === 'in' ? await of('usage not read', () => reading(engine, its.key)) : null
          return { account, identity: its, windows: windows ?? null }
        }))
        return { all, candidates: all.filter(({ account }) => ready.some((each) => each.account === account)) }
      }
      const asked = candidates.get(engine) ?? make()
      candidates.set(engine, asked)
      return asked
    },
  }
}

/** The home a conversation is in. Claude Code names it as it was typed, so it is looked at where its text is no account's. */
export const homeOf = ({ engine, transcriptPath }: AgentView): string | undefined =>
  (engine === 'codex' ? /^(.+)[\\/]sessions[\\/]/ : /^(.+)[\\/]projects[\\/]/).exec(transcriptPath ?? '')?.[1]

/** Whether the core has heard which home [row]'s agent runs in. Not yet of a Codex that a person started in a terminal, while
 *  it is known by what discovery alone found (core/agents/bind.ts): its first hook says its home, and of System default's
 *  that it has none to say. Until then the row reads as one on System default. */
export const homeHeard = ({ engine, codexHome, source, lastHookAt, boundAt }: AgentView): boolean =>
  engine !== 'codex' || !!codexHome || !FOUND_BY_DISCOVERY.has(source) || lastHookAt > (boundAt ?? Infinity)
const FOUND_BY_DISCOVERY: ReadonlySet<string | null> = new Set(['terminal-resume', 'process-repair'])

/** The account [row]'s agent runs on, of [accounts], the list of its engine: by its home, and where the row has none, as of
 *  an agent started by hand, by the one its conversation is in. Null: none of them, or one the core would not take the agent
 *  from (core/agents/restartHome.ts `prepareHomeRestart`): its conversation has to be in its home, and a Codex whose row
 *  names none is launched in System default. Rejects when that can't be told, as while a folder doesn't answer. */
export async function accountOf(row: AgentView, accounts: readonly Account[], { home = accountHome(), env = launchEnv }: DefaultsDeps = {}): Promise<Account | null> {
  const { engine, transcriptPath } = row, its = (engine === 'codex' ? row.codexHome : row.claudeHome) ?? null, inHome = homeOf(row)
  if (its !== null && transcriptPath && inHome !== its) {
    const [own, there] = await Promise.all([see(its), inHome === undefined ? null : see(inHome)])
    if (!own || own.real !== there?.real) return null
  }
  const at = its ?? inHome
  if (at === undefined) return null
  const added = its === null && engine === 'codex' ? [] : accounts.filter((account) => account.home !== null)
  const named = added.find((account) => account.home === at)
  if (named) return named
  const folder = await see(at)
  if (!folder) return null
  let silent: unknown
  for (const account of [...added, ...accounts.filter((each) => each.home === null)]) {
    const path = account.home ?? defaultFolders(engine as AccountEngine, home, await env())[0]
    try {
      const there = await see(path)
      // The core finds the home of a row with none by its real path alone.
      if (there && (its === null ? there.real === folder.real : isOne(there, folder))) return account
    } catch (error) { silent = error }
  }
  if (silent) throw silent
  return null
}

/** Whether one of [candidates] is signed in, not [paused], at no limit, and its reading shows room. */
function hasRoom(candidates: readonly Candidate[], cooldowns: readonly Cooldown[], now: number, paused: ReadonlySet<string>): boolean {
  return candidates.some(({ account, identity, windows }) => identity.state === 'in' && !paused.has(identity.key)
    && !blocked(identity.key, null, [...cooldowns, ...fromReading(account.engine, identity.key, windows ?? [], now).cool], now)
    && showsRoom(windows ?? [], now))
}

const isSameLimit = (a: Cooldown, b: Cooldown): boolean =>
  a.engine === b.engine && a.key === b.key && a.window === b.window && a.model === b.model

/** A listener that throws, or answers a promise that rejects, stops nothing here. */
function tell(say: () => unknown): void {
  void (async () => { await say() })().catch((error) => log(`choice not told · ${errorKind(error)}`))
}

const log = (line: string): void => console.log(`[accounts] ${line}`)
