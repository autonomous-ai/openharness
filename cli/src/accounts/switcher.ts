/**
 * The switch: an agent goes on under another account of its engine, in the same conversation
 * (docs/plans/2026-12-18-account-switch-design.md, "The switch"). One runs at a time on a computer. The conversation's files are
 * in the other account's folder before anything is closed, and the core closes the agent only as it was copied.
 *
 * Each step is on the disk before it is made, so a service that starts again knows how far it got. What isn't known is never
 * taken for a yes: an account whose folder doesn't answer is none to go to, and an agent whose own can't be told stays.
 */
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join, relative } from 'node:path'
import { stat } from 'node:fs/promises'
import type { AgentView } from '../core/api.js'
import { codexTaskBoundary } from '../engines/codex/normalizer.js'
import { nativeFileKey } from '../engines/kit/nativePaths.js'
import { transcriptIn } from '../lib/engineHomes.js'
import { errorKind } from '../lib/log.js'
import { LAUNCH_READ_MS } from '../lib/questionController.js'
import { within } from '../lib/pathContainment.js'
import { answered, leadsTo } from './answered.js'
import { accountOf, homeOf } from './choices.js'
import { heldByCodex } from './heldByCodex.js'
import { heldMessages, SLACK_MS, startOf } from './heldMessages.js'
import { keepsOwnHistory, switchable } from './ownHistory.js'
import { copySession, orNothing, type SessionFiles } from './copy.js'
import type { CoreDoor, Look, Restarted } from './coreDoor.js'
import { tailOf } from './files.js'
import { blocked, counts, fromReading, newest, nextAccount, untilOf, type Candidate } from './rules.js'
import { rowsOn } from './folders.js'
import { prepareSetup } from './setup.js'
import { askedSince, isLoginExpired, isOrganizations, personAskedSince, stopIn, type FoundStop } from './stops.js'
import { CUTS_MAX, defaultFolders, TOGETHER_MAX, TRIED_MAX, type AccountStore } from './store.js'
import type {
  Account, AccountEngine, AccountState, Cooldown, Identity, Start, Stop, SwitchBy, SwitchEnd, SwitchRecord, SwitchWaits, SwitchWhy, UsageWindow,
} from './types.js'

export interface SwitchDeps {
  store: AccountStore
  door: Pick<CoreDoor, 'look' | 'settled' | 'rested' | 'closeLimitMenu' | 'restart' | 'restartHere' | 'restartEnd' | 'say' | 'usage' | 'interrupt'>
  identities: { read(account: Account, fresh?: boolean): Promise<Identity> }
  /** Every agent of this computer, the stopped ones too, as the core itself says now: what it told before may be from before a
   *  restart. Rejects when it can't be asked. */
  rows(): Promise<readonly AgentView[]>
  /** The last reading of an account, from whichever computer. Null: none. */
  reading(engine: AccountEngine, key: string): Promise<readonly UsageWindow[] | null>
  /** Whether another engine has the conversation of [row] open, in Harness or not. [homes]: the folders to look in. */
  openElsewhere(row: AgentView, homes: readonly string[]): Promise<boolean>
  /** Whether an account is being taken off now. */
  leaving(id: string): boolean
  /** Makes the choice of that agent again, by what was read on the way, and says whether it still offers [to]. */
  offers(row: AgentView, to: string): Promise<boolean>
  /** Limits that were met on the way, for the other computers. */
  cooled(entries: readonly Cooldown[]): void
  dataDir: string
  home: string
  /** What a session launches with: System default is the folder it names, else the engine's own in `home`. */
  env(): Promise<NodeJS.ProcessEnv>
  now(): number
  log(line: string): void
  /** That agent's `state` is another. */
  changed(agentId: string): void
  ended(engine: AccountEngine, by: SwitchBy, end: SwitchEnd, refused?: SwitchWhy): void
  /** A Codex switch went back, for [reason], before it ended (#5900). */
  wentBack(reason: CodexRefusal): void
  /** An agent at its limit stands at a menu that no form knows (limitMenu.ts), told once a stop. */
  unknownMenu(): void
  /** The background commands the agent of [row] runs now, and later how many of those still run. Null: that can't be told. */
  background(row: AgentView): Promise<Background | null>
  /** Every process that the engine of [row] started, for once that engine has ended. */
  startedBy(row: AgentView): Promise<Started>
  /** What an agent that asked for itself is told when it stays on [from], as it was not switched to [to] for that reason.
   *  Null: nothing. [to] undefined: it is gone. */
  stays(from: Account | undefined, to: Account | undefined, why: SwitchWhy): string | null
  /** Whether the automatic setting is on, as the account says now. Never rejects. */
  automatic(): Promise<boolean>
  /** The accounts whose login no longer works here changed (#6030): what is offered is to be made again. */
  marked(): void
  /** True once Codex's update screen of that agent is gone, false when [ms] are over first, null when another wait took
   *  its place or [signal] ended it (codexUpdateSkip.ts `gone`). */
  screenGone(agentId: string, ms: number, signal?: AbortSignal): Promise<boolean | null>
}

/** An agent's background commands as they were read. `lines`: each one's command on one short line, null where it can't be
 *  read, only for that agent's own message (#5926). `left`: which of them still run. */
export interface Background { count: number; lines: (string | null)[]; left(): Promise<boolean[]> }

/** `end`: ends what still runs of them, and says how many commands don't go. `leave`: their engine runs on, and so do they. `isOver`: that
 *  engine runs no more; rejects where that can't be told. */
export interface Started { end(): Promise<number>; leave(): void; isOver(): Promise<boolean> }

/** A start that isn't known, as it is read and as it is kept. */
const UNKNOWN: Start = { from: NaN, to: NaN }
const known = (start: Start): Start | null => Number.isNaN(start.from) ? null : start

/** How long one picked by name waits for its agent's turn to end. */
const WAIT_MS = 30 * 60_000
/** How long no agent may move one again that an agent had moved, so that two of them go no rounds. */
export const HOLD_MS = 10 * 60_000
/** Who goes first. */
const RANK: Record<SwitchBy, number> = { tap: 0, agent: 1, auto: 2 }
const MESSAGE = 'Continue where you left off. Use the same models as before, subagents too.'
/** Where the background commands a restart ended can't be read, as a Codex's or on Windows (#5926, #6127). */
const MAY_HAVE_STOPPED = 'Your background commands may have stopped with the switch; start again the ones you still need.'
/** The most background commands one message names; the rest are counted. */
const NAMED_MAX = 5
/** How long an agent that stands at its limit is waited for, as its menu closes or its own hooks end. */
const SETTLE_MS = 30_000
/** How long a message takes that Harness types into the agent. Until the engine has it, it looks like the person's unsent text,
 *  and the core refuses the restart. */
const TYPED_MS = 1_000
/** How long the reading of an account is waited for. Without it the last one decides. */
const USAGE_MS = 5_000
/** How long Claude Code has to show its account screen once it was sent a message. */
const SCREEN_MS = 5_000
/** How long Claude Code has to say which conversation it came back in, and how often its row is read for that. */
const STARTS_MS = 5_000
/** How long what waited in the queue is sent again for: one that the person's own unsent words hold up is given up after 60 s. */
const SEND_AGAIN_MS = 60_000
/** How long a person's yes to stop all that an agent runs counts, until the core is asked to end its engine (#6398). After that
 *  it counts as long again for what a message began on the next one. */
const CONSENT_MS = 20_000
/** How long the next engine has to come to rest there: by then a message has begun a turn on it. */
const COMES_BACK_MS = 3_000
/** Why an agent whose turn was cut stays, where it was the next engine that could not be moved. */
const STAYS = new Set<SwitchWhy>(['busy', 'asks', 'not_ready', 'draft', 'commands'])
/** How long the row of a restarted agent is followed when the core could not say how its restart ended. Under load its
 *  restart can be over before the engine it started has named itself to the row: seconds then (#5985). Past it the
 *  switch is `unsure`, and the log says so. */
export const LANDS_MS = 30_000
const STARTS_EVERY_MS = 250
/** That screen, as a look names it. */
const ACCOUNT_SCREEN = 'account'
/** Codex's refusals of a conversation it was resumed in, as a look names them (engines/codex/screen.ts, #5900): another app
 *  writes it (`resume`: "Close it there and press R to continue here."), or another ChatGPT account made it (`sign_in`). */
const CODEX_REFUSALS = new Map([['open_elsewhere', 'active_writer'], ['other_account', 'account_check']] as const)
export type CodexRefusal = 'active_writer' | 'account_check' | 'launch'
/** How often a conversation is copied in one switch: a turn may begin after each copy. */
const COPIES_MAX = 3
/** How many agents' rows are kept: what ended for one that was deleted since is of no use. */
const STATES_MAX = 256
/** The core's refusals after which the agent is looked at again, and its conversation copied again. */
const AGAIN = new Set(['working', 'asks', 'draft', 'commands', 'changed'])

const codeOf = (error: unknown): string => String((error as NodeJS.ErrnoException).code)
const WHY = new Map<string, SwitchWhy>([['ENOSPC', 'disk'], ['EDQUOT', 'disk']])
/** How a switch that ended for [why] counts: with these its agent was restarted, or the reason has no name. */
const endFor = (why: SwitchWhy): SwitchEnd =>
  ['went_back', 'stopped', 'unsure'].includes(why) ? 'went_back' : why === 'lab_refused' ? 'server_refused' : 'refused'

/** How a switch ended, and what the agent's row says then. Thrown, as it can end at each step. `open`: it isn't known where
 *  the agent runs, so the record stays for the next start. */
class Over extends Error {
  constructor(readonly end: SwitchEnd, readonly state: AccountState | null, readonly open = false) { super(end) }
}

/** Codex's update screen, as a look names it (#6016, #6109). */
const UPDATE_SCREEN = 'update'
const isUpdate = ({ dialog }: Look): boolean => dialog === UPDATE_SCREEN

/** It waits for its agent's turn to end. */
const PARKED = new Over('refused', null)
/** Why it waits: what the agent's look said, `unreadable` when none came, or the agent is `away`. */
type WaitsOn = 'working' | 'asks' | 'unreadable' | 'away'

interface Job {
  /** As it was last seen. */
  row: AgentView
  stop: Stop | null
  record: SwitchRecord
  copies: number
  /** When it was asked for: one that waits does so until WAIT_MS later. */
  asked: number
  /** Its first record is on the disk. */
  begun: Promise<void>
  /** It was under way as an earlier process ended. */
  left: boolean
  /** Another one took its place, or it was cancelled: nothing more is done for it. */
  gone: AbortController
  /** How many turns of its agent ended since it was asked for, and how many of them it was looked at after. */
  turns: number
  seen: number
  /** It waits for the next one, and holds no place in the queue. */
  parked?: boolean
  /** Why it was parked last. */
  waitsOn?: WaitsOn
  /** Its time is over, and its agent is looked at for why. */
  due?: boolean
  /** Ends the follow of its agent's looks while it is parked. */
  following?: AbortController
  /** Something of its agent changed since it was last looked at: it is to be looked at again. */
  stirred?: boolean
  /** Its restart is over and its row is followed (lands): told when the row changes. */
  lands?: () => void
  /** Back to the account the agent came from, as its lab refused the conversation here: that one's limit doesn't count. */
  back: boolean
  /** The account it was found to go to. */
  to?: string
  /** The core hasn't found its agent yet since it started: it is looked at again once the agent runs. */
  away?: boolean
  /** The core was asked to restart it, or is about to be: from here on only its end says where the agent runs. */
  closing?: boolean
  /** The queue came to it, and it goes to its account now: until then nothing of its agent is touched, whatever its row says. */
  goes?: boolean
  /** It runs on the account it goes to, in its conversation. */
  moved?: boolean
  /** When its restart was last asked for: a refusal of the login there is one written from then on (#6030). */
  restartedAt?: number
  /** The person's Now, at a place that says that all it runs stops (#6398): for the engine it was pressed for, and the one that
   *  followed it. In memory alone, so that none is taken up after a restart of the service. */
  consent?: { until: number; engine: string }
  /** It doesn't rest: its engine is ended where it is first. */
  toCut?: boolean
  /** That was done, once at least (`SwitchRecord.cuts`): from then on it is moved, or told to go on where it is. */
  cut?: boolean
  /** When that was done, while its row names no engine since: the one it names next, begun by then, is the one that followed. */
  unnamed?: number
  /** The background commands that a Now's look counted. */
  counts?: number
  /** Of what waited in Claude Code's own queue then: a message could not be sent again, a command of its own was not run. */
  unsent?: { messageLost?: true; commandNotRun?: true }
  /** Those messages were sent again, as far as they could be. */
  sentAgain?: boolean
  /** How many turns had ended as it was told to go on, when that message may have been taken. */
  told?: number
  /** A message was left for the core, or it isn't known whether one was: no other follows. */
  spoke?: boolean
  /** Since then, the last of its turns ended in an error, as its row was then: read once the switch has ended, as a turn
   *  that ends after it is (#5860). */
  erred?: AgentView
  /** What it is told once Codex's update screen is gone (#6109): to go on, or that it `stays`. */
  later?: { text: string; stays: boolean }
  /** When its agent was last found idle. */
  rested?: number
  /** Its agent's background commands as it was last parked, or as a Now found more than it may stop. Null: they can't be counted
   *  here, so its row says a Now stops them rather than a count. */
  commands?: number | null
  /** A Now that stops nothing yet, as the pane didn't take its Esc, was the consent to end commands nobody could count. In
   *  memory alone: a service that starts again asks once more, and ends nothing unasked. */
  mayEndAny?: boolean
  /** How many turns had ended as Esc was pressed: the one it stopped ends after. */
  pressed?: number
  /** What a Now stopped besides the turn: the background commands, and those of them that still ran after. */
  stopped?: { commands?: number; survivors?: number }
  /** The background commands its restart ended, for that agent's own message alone (#5926): never saved, logged or shown.
   *  Null: they couldn't be read, as on Windows. Unset: not read, as after the process ended during the switch. */
  ended?: { lines: (string | null)[]; still: boolean[] } | null
  finish(end: SwitchEnd): void
}

/** What an agent's row says, and who asked. `awaits`: the turn it was too busy with, or that of the message to go on, has yet
 *  to end, and takes nothing off the row. `tried`: the switch's own (SwitchRecord). `since`: when the switch it moved by
 *  restarted it, before which nothing in its conversation is of the account it went to. */
interface Shown { state: AccountState; by: SwitchBy; awaits?: boolean; tried?: string[]; since?: number }
/** A switch that ended, and whose first turn there was refused as that login could not be renewed (#6030). */
type Expired = Pick<SwitchRecord, 'agentId' | 'engine' | 'by' | 'stop' | 'from' | 'to' | 'self' | 'tried'>

/** The two accounts of a switch, and what a session launches with. */
interface Way { from: Account; to: Account; launch: NodeJS.ProcessEnv }
/** An account as a copy of a conversation knows it: its engine and its folder, null for System default's. */
type Place = Pick<Account, 'engine' | 'home' | 'made'>
/** After a restart: the account the agent runs on. Null: none, when its engine is `gone`, else it can't be told yet. */
interface Landed { on: Account | null; gone: boolean }

/** What [ask] answers within [ms] and before [gone], else null. Nothing of it is left then: it is told by the signal. */
export async function inTime<T>(ms: number, ask: (signal: AbortSignal) => Promise<T>, gone?: AbortSignal): Promise<T | null> {
  gone?.throwIfAborted()
  const over = new AbortController(), stop = (): void => { over.abort() }
  const timer = setTimeout(stop, ms)
  gone?.addEventListener('abort', stop)
  const late = new Promise<null>((resolve) => { over.signal.addEventListener('abort', () => { resolve(null) }, { once: true }) })
  try { return await Promise.race([late, ask(over.signal)]) } finally {
    clearTimeout(timer)
    gone?.removeEventListener('abort', stop)
    stop()
  }
}

/** What Codex calls the error that its last turn ended in. */
function codexError(lines: readonly string[]): unknown {
  const end = lines.findLast((line) => codexTaskBoundary(line) === 'ends')
  return end && (JSON.parse(end) as { payload: { error?: { codex_error_info?: unknown } } }).payload.error?.codex_error_info
}

/** What an agent runs, by its [last] turn where that says it. */
const modelOf = (row: AgentView, last: FoundStop | null): string | null => last?.model ?? row.model ?? null

/** Whose account an agent is on, and what its last turn ran. */
type Whose = Parameters<typeof nextAccount>[0]

/** `mayEnd`: how many background commands the person agreed may end. An automatic switch ends those it reads (#5926). */
interface Want { row: AgentView; stop: Stop | null; to: Account | null; by: SwitchBy; mayEnd?: number; named?: boolean; self?: boolean; now?: boolean; stopsWork?: true }

export function createSwitcher(deps: SwitchDeps): {
  /** Whether the agent of [row], which is on none of the accounts, can be switched to one all the same. Null: not known now. */
  leaves(row: AgentView): Promise<boolean | null>
  /** Whether [to], picked by name, can take the agent now. Null: yes. `until`: when its limit ends. [stopsWork]: whatever the agent
   *  does. Changes nothing. */
  check(row: AgentView, to: Account, mayEnd: number, by: SwitchBy, stopsWork?: boolean): Promise<{ why: SwitchWhy; until?: number; commands?: number } | null>
  /** The conversation of a stopped agent's [row], from [from] into [to], as a switch finds it there: the one file, by the
   *  accounts' links. `path`: where its transcript is there, or would be for one never written; null for one with no conversation.
   *  Nothing of the agent is closed, nor its record written. */
  carry(row: AgentView, from: Place, to: Place): Promise<{ path: string | null } | { why: SwitchWhy }>
  /** One switch an agent. While nothing of the agent was closed, a tap takes the place of an agent's ask, and either that of an
   *  automatic one; so does a tap that names another account, of an earlier tap. [to]: for a tap, the account its button named,
   *  which it goes to or nowhere; null for an automatic one, which takes the next. `named`: [to] or nothing, with the reason, and
   *  it waits for the end of the agent's turn. `self`: the agent asked for itself, so it is at work, and is told to go on, or that
   *  it stays. */
  ask(want: Want): { state: 'waiting' | 'moving'; ended: Promise<SwitchEnd> } | { error: 'ALREADY' }
  /** What such an ask finds under way for that agent. `same`: what it asks for, which a Now [hurry]s. Null: nothing, or one
   *  whose place it takes. */
  meets(agentId: string, want: Omit<Want, 'row' | 'stop'>): 'same' | 'ALREADY' | null
  /** The person's Now: the switch under way for that agent stops its turn, and [mayEnd] of its background commands, rather than
   *  wait for it; [stopsWork], all that it runs, and it goes at once (#6398). Pressed twice, from two computers, or by a tap and an agent, it is one. `NOT_FOUND`: no switch is under way. */
  hurry(agentId: string, mayEnd: number, stopsWork?: boolean): Promise<'ok' | 'NOT_FOUND'>
  /** Whether [to] can take a new agent: as [check] has it, but for an agent that is to leave another account. Changes nothing. */
  takesNew(to: Account, by: SwitchBy): Promise<{ why: SwitchWhy; until?: number } | null>
  /** Until when no agent may move that one, as an agent's ask had it restarted. Null: one may, as it does when its account is at
   *  its limit. A person always may. */
  heldUntil(row: AgentView): Promise<number | null>
  /** False: there is none, or it is past that, as the agent is being closed. */
  cancel(agentId: string): boolean
  dropAutomatic(): void
  /** The agent ended, or so it seems while the core starts again. What its row said goes, and a switch that nothing was closed
   *  for, but not one that waits for it, as the person picked that by name. */
  gone(agentId: string): void
  /** The agent runs, or another thing of it changed: a switch that wasn't gone on with as the core didn't know it yet, is now,
   *  and so is the row of one that waits for a sign-in (#6030). */
  back(row: AgentView): void
  /** The agents on their way to that account, but for one picked by name whose agent doesn't run. */
  goingTo(id: string): string[]
  /** The person read what the switch for that stop came to; for none, why it was refused. False: there is none, or it is under way. */
  dismiss(agentId: string, stopId?: string): boolean
  /** The person read what that agent's Now left: how many commands outlived it, and what waited and was lost or not run. That
   *  alone goes: what comes of its first turn on the new account is still to be told. False: it says none. */
  dismissLeft(agentId: string): boolean
  /** The account a switch from [from] would take now, by the very choice `ask` makes. It queues and keeps nothing. Rejects
   *  when the accounts can't be read. */
  next(engine: AccountEngine, from: Whose): Promise<ReturnType<typeof nextAccount>>
  /** A turn of that agent ended, in an [error] or not. One that waits for it goes on. The first one after a switch says whether
   *  the lab took the conversation. [error] null: its conversation couldn't be read, which shows nothing of its login. */
  turnEnded(row: AgentView, error: boolean | null): void
  /** The agent came to rest with no turn that ended, as when the person answered a question: one that waits is looked at again. */
  rests(agentId: string): void
  /** The account [id]'s login works here again, as it was signed in to through Harness or another login is there now (#6030). */
  signedIn(engine: AccountEngine, id: string): Promise<void>
  /** Goes on with what was under way as the process ended, and with what was left open since: to be called each time the core
   *  is back. [rows]: the agents there are. One that doesn't run may only not be found yet (`back`). */
  resume(rows: readonly AgentView[]): Promise<void>
  state(agentId: string): AccountState | null
  /** Who asked for the switch that its `state` is of. */
  by(agentId: string): SwitchBy | null
  /** What its switch waits for, while it has touched nothing of the agent: `state` can show one in the queue as moving. Null: it
   *  moves its agent, or there is none. */
  waits(agentId: string): SwitchWaits | null
} {
  const { store, door, identities, home, now, log } = deps
  const jobs = new Map<string, Job>()
  const queue: Job[] = []
  const states = new Map<string, Shown>()
  /** agentId → the account whose sign-in line its person put off with Not now (#6030): not shown again for that account,
   *  however its row changes, until that account is signed in to. Kept in memory: a service that starts again may show it
   *  once more. At most STATES_MAX, the oldest going first. */
  const putOff = new Map<string, string>()
  /** The agents whose switch is over, though its record may be on the disk yet, or for good when it can't be taken off. */
  const over = new Set<string>()
  /** When an agent's ask last had each agent restarted. In memory alone: this service starts again seldom, and an agent can then
   *  be moved once more within its HOLD_MS. */
  const restarted = new Map<string, number>()
  /** The Now of each agent that is being written. */
  const hurrying = new Map<string, Promise<'ok' | 'NOT_FOUND'>>()
  /** The stops whose menu no form knew, each told of once. */
  const unknownAt = new Set<string>()
  /** Those under way: one, or up to TOGETHER_MAX that wait for nothing. */
  const under = new Set<Job>()
  let copying: Promise<void> = Promise.resolve()
  let timer: NodeJS.Timeout | undefined

  function show({ agentId, by, tried, since }: Pick<SwitchRecord, 'agentId' | 'by' | 'tried'> & { since?: number }, state: AccountState | null): void {
    states.delete(agentId)
    if (state) states.set(agentId, { state, by, ...(tried ? { tried } : {}), ...(since === undefined ? {} : { since }) })
    const oldest = states.size > STATES_MAX && [...states.keys()].find((id) => !jobs.has(id))
    if (oldest) states.delete(oldest)
    deps.changed(agentId)
  }
  /** `to` is the same as `from` until one is chosen, where none was named. */
  const shown = ({ record: { stop, from, to, interrupted }, stopped, cut, unsent }: Job, show: AccountState['show'], more: Partial<AccountState> = {}): AccountState => ({
    show, ...(stop === null ? {} : { stop }), ...(from ? { from } : {}), ...(to && to !== from ? { to } : {}),
    ...(show === 'moved' && interrupted ? { stoppedTurn: true as const, ...stopped } : {}),
    ...(show === 'moved' && cut && stopped?.survivors ? { survivors: stopped.survivors } : {}), ...unsent, ...more,
  })
  const refused = (job: Job, why: SwitchWhy, more: Partial<AccountState> = {}): Over => {
    const isCut = job.cut && !job.moved, its = isCut && STAYS.has(why) ? 'went_back' : why
    return new Over(endFor(its), shown(job, 'refused', { why: its, ...(isCut ? job.stopped : {}), ...more }))
  }

  /** The one switch of that agent from here on. */
  function take(row: AgentView, record: SwitchRecord, what: 'waiting' | 'moving', more: Partial<Job>): { job: Job; ended: Promise<SwitchEnd> } {
    let finish!: Job['finish']
    const ended = new Promise<SwitchEnd>((resolve) => { finish = resolve })
    const job: Job = {
      row, record, stop: null, copies: 0, asked: record.at, begun: Promise.resolve(), left: false, back: false, gone: new AbortController(),
      turns: 0, seen: 0, finish, ...more,
    }
    jobs.set(record.agentId, job)
    over.delete(record.agentId)
    show(record, shown(job, what))
    return { job, ended }
  }

  function enqueue(job: Job): void {
    const at = queue.findIndex(({ record }) => RANK[record.by] > RANK[job.record.by])
    queue.splice(at < 0 ? queue.length : at, 0, job)
    pump()
  }

  /** One at a time, but for those a person's Now moves whatever they do: they wait for nothing but each other's copies. */
  function pump(): void {
    for (let next; (next = queue[0]);) {
      const together = consents(next) && under.size < TOGETHER_MAX && [...under].every((job) => job.consent || job.cut)
      if (under.size && !together) return
      queue.shift()
      under.add(next)
      const job = next
      void run(job).finally(() => { under.delete(job); pump() })
    }
  }

  async function run(job: Job): Promise<void> {
    const came = await outcome(job)
    if (!came) return
    if (came !== PARKED) return close(job, came)
    job.goes = false
    // A turn of its agent ended as it was looked at, or it came to rest, or was found.
    if (job.turns !== job.seen || job.stirred) {
      deps.changed(job.record.agentId)
      return enqueue(job)
    }
    job.parked = true
    show(job.record, shown(job, 'waiting', job.commands === null ? { uncounted: true } : job.commands ? { commands: job.commands } : {}))
    arm()
    const { engine, by } = job.record
    log(`[accounts] ${engine} switch · ${by} · waits · ${job.waitsOn}`)
    if (job.waitsOn !== 'away') follow(job)
  }

  /** A turn's end is pushed, but an agent can come to rest with none heard of: its look said it worked as its screen still drew
   *  the work while Stop hooks ran, or it couldn't be read. It waited 30 minutes for the next turn then (#5849). So its looks
   *  are followed for SETTLE_MS, and the first at rest wakes it. A follow holds one of the door's WATCHES places, so no longer. */
  function follow(job: Job): void {
    const over = new AbortController()
    job.following = over
    void inTime(SETTLE_MS, (signal) => door.rested(job.row, signal), over.signal).then((look) => {
      if (look && !over.signal.aborted && job.parked) wake(job)
    }, (error: unknown) => {
      if (!over.signal.aborted) log(`[accounts] ${job.record.engine} agent not followed · ${errorKind(error)}`)
    })
  }

  /** Null: nothing more is done for it. */
  async function outcome(job: Job): Promise<Over | null> {
    try { return await (job.left ? goOn(job) : move(job)) } catch (error) {
      if (job.gone.signal.aborted) return null
      return error instanceof Over ? error : failed(job, error)
    }
  }

  /** Ends [job], and tells an agent that asked for itself first when it stays where it is. */
  async function close(job: Job, came: Over): Promise<void> {
    // One that goes on from a login that no longer works is told nothing there: it waits for the sign-in (#6030).
    if (job.record.self && !job.record.now && !job.record.tried) {
      await tellStays(job, came.state).catch((error: unknown) => {
        if (!job.gone.signal.aborted) log(`[accounts] ${job.record.engine} agent not told · ${errorKind(error)}`)
      })
      // The person picked another account for it meanwhile, or cancelled.
      if (job.gone.signal.aborted) return
    }
    // One whose turn was cut and that stays is told to go on there. What waited in its engine's queue and wasn't sent again is
    // lost, and said.
    if (job.cut && !came.open && (!job.sentAgain || !job.moved)) {
      if (!job.moved) {
        const tells = (): Promise<boolean> => tellBack(job).then(() => true, (error: unknown) => {
          log(`[accounts] ${job.record.engine} not told to go on · ${errorKind(error)}`)
          return false
        })
        let told = await tells()
        if (!told && !job.gone.signal.aborted) {
          await new Promise((resolve) => { setTimeout(resolve, COMES_BACK_MS) })
          told = await tells()
        }
        if (job.gone.signal.aborted) return
        // The core can't be asked: its record stays, and is gone on with once that is back.
        if (!told) return end(job, unknown(job))
      }
      if (!job.sentAgain && (await waitedIn(job)).length) job.unsent = { ...job.unsent, messageLost: true }
      if (job.gone.signal.aborted) return
    }
    return end(job, came)
  }

  async function end(job: Job, { end, state: came, open }: Over): Promise<void> {
    const { agentId, engine, by, tried, stop, from } = job.record, { unsent } = job, state = came && { ...came, ...unsent }
    job.following?.abort()
    jobs.delete(agentId)
    if (state?.why === 'login_expired' && !open) {
      log(`[accounts] ${engine} switch · ${by} · ${end} · login_expired`)
      await expired(job.record, job.row, unsent)
      return job.finish(end)
    }
    // One that goes on from a login that no longer works, and can't, stays on it: its row says to sign in there, as where none
    // is left (#6030). Its own end is counted as it is.
    const waits = !!tried && !open && !job.moved && end !== 'done' && state?.why !== 'stopped'
    const before = tried?.at(-2)
    show({ ...job.record, since: job.restartedAt ?? job.record.at }, waits
      ? { show: 'refused', why: 'login_expired', ...stop === null ? {} : { stop }, ...before ? { from: before } : {}, to: from, ...unsent }
      : state)
    const its = states.get(agentId), why = state?.why
    // The turn it works or asks in is still to end, and that end takes nothing off: the line's button is for then.
    // Or it stays in another conversation, where that message is at work yet.
    // Or the end of the turn its Esc stopped is still to be heard of.
    if (its) its.awaits = why === 'busy' || why === 'asks' || why === 'waited' || state?.show === 'refused' && why === 'unsure' && job.told === job.turns
      || state?.show === 'moved' && job.pressed === job.turns
      // What was lost, and that it stayed with its turn cut, is read past the end of the turn it goes on with.
      || !!unsent && Object.keys(unsent).length > 0 || !!job.cut && state?.show === 'refused'
    log(`[accounts] ${engine} switch · ${by} · ${end}${state?.why ? ` · ${state.why}` : ''}`)
    if (!open) {
      await forget(agentId)
      deps.ended(engine, by, end, state?.show === 'refused' ? state.why : undefined)
    }
    job.finish(end)
    if (job.later) void sayLater(job, job.later).catch((failed: unknown) => { log(`[accounts] ${engine} agent not told · ${errorKind(failed)}`) })
    const moved = states.get(agentId)
    if (job.erred && moved?.state.show === 'moved') {
      void firstTurn(job.erred, moved).catch((failed: unknown) => { log(`[accounts] ${engine} turn not read · ${errorKind(failed)}`) })
    }
  }
  async function forget(agentId: string): Promise<void> {
    over.add(agentId)
    try {
      await store.endSwitch(agentId)
      // Another may have been asked for since.
      over.delete(agentId)
    } catch (error) { log(`[accounts] switch not ended · ${errorKind(error)}`) }
  }

  /** The one timer of those that wait: it ends the first whose time is over. */
  function arm(): void {
    clearTimeout(timer)
    const waiting = [...jobs.values()].filter(({ parked, due }) => parked && !due), until = ({ asked }: Job): number => asked + WAIT_MS
    if (!waiting.length) return
    timer = setTimeout(() => {
      for (const job of waiting) if (job.parked && until(job) <= now()) {
        job.due = true
        void overdue(job)
      }
      arm()
    }, Math.max(0, Math.min(...waiting.map(until)) - now()))
  }

  /** Ends [job], whose time is over, for what its agent does now: it may have begun to ask since it was parked, or been
   *  answered. A turn that ends as it is looked at, a Now or a cancel goes first. */
  async function overdue(job: Job): Promise<void> {
    const why = await asksNow(job) ? 'asks' : 'waited', { agentId } = job.record
    // A Now that is being written goes on with the switch; where it can't be written, its time is over all the same.
    for (let going; (going = hurrying.get(agentId));) await going.catch(() => {})
    if (!job.parked) return
    job.parked = false
    return end(job, refused(job, why))
  }

  /** Whether the agent waits on the person's answer now. One that can't be looked at isn't known to. */
  const asksNow = ({ row }: Job): Promise<boolean> => door.look(row).then(({ state }) => state === 'asks', (error: unknown) => {
    log(`[accounts] ${row.engine} switch · not looked at · ${errorKind(error)}`)
    return false
  })

  /** It is looked at again, in its place in the queue. */
  function wake(job: Job): void {
    job.stirred = true
    job.following?.abort()
    if (!job.parked) return
    job.parked = job.due = false
    arm()
    deps.changed(job.record.agentId)
    enqueue(job)
  }

  /** Ends [job] before anything of its agent is closed. What it does just now ends at its next step. Its record is the
   *  caller's to end, or to write over. */
  function drop(job: Job): void {
    jobs.delete(job.record.agentId)
    job.gone.abort()
    job.following?.abort()
    job.lands?.()
    if (queue.includes(job)) queue.splice(queue.indexOf(job), 1)
    job.parked = false
    arm()
    job.finish('refused')
  }

  function meets(agentId: string, { to, by, mayEnd = 0, named = false, self = false, now = false }: Omit<Want, 'row' | 'stop'>): 'same' | 'ALREADY' | null {
    const before = jobs.get(agentId)
    if (!before) return null
    const { record: was } = before, closing = before.closing || before.cut, isSame = named && was.named && was.to === to?.id
    // A Now for the account it goes to already stops the turn of that one, whoever asked for it.
    if (now && isSame) return 'same'
    // Of two accounts the person picked by name, the later one is meant. One picked twice is one. An agent that asks for itself
    // has to be told how it ends, and is not when another asked for it.
    const other = by === 'tap' ? named && (!isSame || was.mayEnd !== mayEnd) : self && !was.self
    if (!closing && (RANK[by] < RANK[was.by] || by === was.by && other)) return null
    return isSame && by === was.by && !other ? 'same' : 'ALREADY'
  }

  /** Goes on with the switch of a [record] that an earlier process left, once its agent runs. */
  function takeUp(record: SwitchRecord, row: AgentView): void {
    const { agentId, step, named } = record
    if (!row.active || over.has(agentId)) return
    const closing = step === 'restarting' || step === 'saying' || !!record.cuts
    enqueue(take(row, record, named && step === 'waiting' ? 'waiting' : 'moving', { left: true, closing }).job)
  }

  function cancel(agentId: string): boolean {
    const job = jobs.get(agentId)
    if (!job || job.closing || job.cut) return false
    drop(job)
    show(job.record, null)
    void forget(agentId)
    return true
  }

  function failed(job: Job, error: unknown): Over {
    log(`[accounts] ${job.record.engine} switch failed at ${job.record.step} · ${errorKind(error)}`)
    if (job.moved) return new Over('done', shown(job, 'moved', isTold(job) ? { why: 'unsure' } : {}))
    return job.closing ? unknown(job) : refused(job, WHY.get(codeOf(error)) ?? 'went_back')
  }
  const unknown = (job: Job): Over => new Over('went_back', shown(job, 'refused', { why: 'unsure' }), true)

  /** The step [job] makes next, on the disk before it is made. */
  async function save(job: Job, step: SwitchRecord['step'], more: Partial<SwitchRecord> = {}): Promise<void> {
    job.gone.signal.throwIfAborted()
    const record = { ...job.record, ...more, step }
    await store.saveSwitch(record)
    job.gone.signal.throwIfAborted()
    job.record = record
  }

  /** The account the agent is on is told first: its record names it. */
  async function begin(job: Job): Promise<void> {
    const { to, named } = job.record
    await store.look()
    const from = await leftOf(job.row, await deps.env(), named)
    if (typeof from === 'string') throw refused(job, from)
    job.record.from = from.id
    await save(job, 'waiting', { to: to || from.id })
  }

  async function move(job: Job): Promise<Over> {
    await job.begun
    const { engine } = job.record
    await isIdle(job)
    const launch = await deps.env()
    await store.look()
    const from = await leftOf(job.row, launch, job.record.named)
    if (typeof from === 'string') throw refused(job, from)
    const to = await destination(job, from, launch)
    job.gone.signal.throwIfAborted()
    job.to = to.id
    job.goes = true
    show(job.record, { ...shown(job, 'moving'), to: to.id })
    // One copies at a time, as two at once can share a file (copy.ts).
    const before = copying
    let copied!: () => void
    copying = new Promise((resolve) => { copied = resolve })
    try {
      await before
      return await carry(job, { from, to, launch }, copied)
    } finally { copied() }
  }

  /** Copies [job]'s conversation and restarts its agent on the account it goes to. [free]: its copy is made. */
  async function carry(job: Job, way: Way, free: () => void): Promise<Over> {
    const { engine } = job.record, { from, to, launch } = way
    // Each one's history too, System default's (claudeHistory.ts): one that wasn't linked at the start, as Windows leaves a
    // folder with a file open in it, is tried again here.
    const homes = (['claude', 'codex'] as const).flatMap((each) => store.list(each)).flatMap(({ home }) => home === null ? [] : [home])
    for (const account of [to, from]) {
      if (account.home === null) continue
      const { home: folder } = account
      // A Codex account's conversations move only while no agent that runs uses it (codexHistory.ts): this one does, on [from].
      const inUse = async (): Promise<boolean> => (await rowsOn({ ...account, home: folder }, await live())).length > 0
      await prepareSetup(account, defaultFolder(engine, launch), { dataDir: deps.dataDir, env: launch, leaving: deps.leaving, homes, inUse })
    }
    const key = await keyOf(to)
    let why: SwitchWhy = 'busy'
    while (job.copies < COPIES_MAX) {
      if (job.copies || job.cut) await isIdle(job)
      if (await isThereAlready(job, way)) return arrived(job, way)
      // It rejects only for a home that didn't answer (services/accounts.ts): not ready, as the check before a switch says, for
      // nothing moved and another try may go (#5982's review).
      if (await isOpenElsewhere(job.row, way).catch(() => { throw refused(job, 'not_ready') })) throw refused(job, 'two_panes')
      await save(job, 'copying', { from: from.id || job.record.from, to: to.id, at: job.asked })
      const { row } = job
      const { size } = await answered(row.transcriptPath!, () => stat(row.transcriptPath!))
      job.copies++
      const copied = await copy(row, way)
      if (!copied.ok) throw refused(job, copied.why === 'failed' ? 'went_back' : copied.why)
      // A whole turn may have come in between, and the files beside it are from before that. One at work writes on: it is copied
      // again once its turn was cut.
      if (copied.bytes !== size && !job.toCut) continue
      // Another app may have taken it off meanwhile, which signs it out.
      const [identity, own] = await Promise.all([who(to, true), job.toCut ? restartsOn(from) : null])
      if (identity.state === 'out' || identity.state === 'missing' || !store.list(engine).some(({ id }) => id === to.id) || deps.leaving(to.id)) {
        throw refused(job, 'signed_out')
      }
      // A key there takes no agent. Another login, or one that can't be read just now, is the account's as it is by now: another
      // try goes there.
      if (identity.state !== 'in' || identity.key !== key) throw refused(job, identity.state === 'apiKey' ? 'signed_out' : 'not_ready')
      free()
      // Only now, as all that would keep it here has been asked.
      if (job.toCut) {
        // Its engine would come back to a sign-in, and could be moved from there no more.
        if (!job.cut && own && ['out', 'missing'].includes(own.state)) return waitsOn(job, 'signed out')
        await cutShort(job, way)
        job.copies = 0
        continue
      }
      if (job.unnamed !== undefined) await here(job)
      await save(job, 'restarting', { creationId: randomUUID(), at: now() })
      job.closing = true
      const noted = await background(job.row)
      const end = await restart(job, to, way, size, mayEndOf(job, noted?.count ?? 0))
      if ('on' in end) {
        job.consent = undefined
        await stoppedBy(job, noted)
        return landed(job, way, end, copied.path)
      }
      job.closing = false
      if (!AGAIN.has(end.refused)) {
        await here(job)
        throw refused(job, 'went_back')
      }
      why = end.refused === 'draft' || end.refused === 'commands' || end.refused === 'asks' ? end.refused : 'busy'
      if (end.refused === 'draft' || end.refused === 'changed') await typed(job)
    }
    throw refused(job, why)
  }

  /** Who is signed in where a Restart starts an agent of [from]: one in a folder on no list, on System default (#6416). */
  async function restartsOn(from: Account): Promise<Identity | null> {
    const on = from.id ? from : store.list(from.engine).find(({ home }) => home === null)
    return on ? who(on, true) : null
  }

  /** Looks at [job]'s agent again: whether that Restart has brought it to the account it goes to. */
  async function isThereAlready(job: Job, { from, to, launch }: Way): Promise<boolean> {
    await here(job)
    if (!job.cut) return false
    const on = await settledOn(job.row, store.list(from.engine), launch)
    if (on?.id === to.id) return true
    job.record.from = on?.id ?? job.record.from
    return false
  }
  function arrived(job: Job, way: Way): Promise<Over> {
    job.consent = undefined
    job.closing = true
    return landed(job, way, { on: way.to, gone: false })
  }

  /** A person's Now that stops all its work (#6398): the core restarts the agent where it is, as for any Restart, which waits for
   *  nothing, and it is moved from its rest there. A message that comes meanwhile is the new engine's, as after any Restart. */
  async function cutShort(job: Job, way: Way): Promise<void> {
    await here(job)
    const { row, asked } = job, { agentId, engine, cuts: before = [] } = job.record, its = { engine: engineOf(row), start: known(startOf(row)), conversation: row.sessionId!, ...(engine === 'codex' ? { home: row.codexHome ?? homeOf(row) } : {}) }
    job.asked = now()
    await save(job, 'copying', { cuts: [...before, its], at: job.asked, creationId: randomUUID() })
    // From here on neither a cancel nor another pick takes it: its engine may end.
    job.closing = true
    const [noted, started] = await Promise.all([background(row), deps.startedBy(row)])
    try {
      const stays = async (why: string): Promise<never> => {
        // As long as it would have waited without the Now.
        if (!job.cut) job.asked = asked
        return waitsOn(job, why)
      }
      // The consent counts until the core is asked: over by then, or of another engine, it waits for the turn's end.
      if (!consents(job)) return stays('over')
      const came = await door.restartHere(row, job.record.creationId).catch((error: unknown): Restarted | null => {
        log(`[accounts] ${engine} restart · ${errorKind(error)}`)
        return codeOf(error) === 'RESTART_UNCONFIRMED' ? null : { refused: 'other' }
      })
      if (!came) await lands(job, [way.to, way.from], way.launch)
      const there = await rowOf(agentId), no = !came ? 'not restarted' : 'refused' in came ? came.refused : null
      // The core can refuse one whose engine it has ended by then, as where its row changed meanwhile, and where it started no
      // other the row names the one that ended once more: only the process table says that it is over. A row that named none
      // before it is refused with nothing stopped, unless the one that it names by now ended.
      const isOver = !no || (there && came && !its.engine ? !!engineOf(there) && await hasEnded(job, there)
        : await started.isOver().catch((error: unknown) => { log(`[accounts] ${engine} processes not read · ${errorKind(error)}`) }))
      if (no && there && isOver === false) return stays(no)
      // Or a core that started again meanwhile has yet to find it: with its engine there, or where that can't be told, nothing
      // is ended, and its record stays until the core has it.
      if (!isOver) throw unknown(job)
      job.cut = true
      job.closing = false
      const left = await started.end().catch((error: unknown) => {
        log(`[accounts] ${engine} processes not read · ${errorKind(error)}`)
        return 0
      })
      if (!there) {
        await stoppedBy(job, noted, left)
        throw refused(job, 'stopped')
      }
      const next = nextIn(there, its.engine)
      job.record = { ...job.record, cuts: [...before, { ...its, next: next && known(startOf(next)) }] }
      job.unnamed = next ? undefined : now()
      // In another conversation it is no longer the one that is moved: the next look says so.
      if (there.sessionId === row.sessionId) job.row = there
      job.consent = consentFor(there)
      await stoppedBy(job, noted, left)
    } finally { started.leave() }
  }

  /** The Now is over with nothing stopped by it: its agent waits for the turn's end as before it. One whose turn it had cut
   *  stays. */
  async function waitsOn(job: Job, why: string): Promise<never> {
    log(`[accounts] ${job.record.engine} switch · now · ${why}`)
    job.closing = false
    job.consent = undefined
    const { cuts, ...record } = job.record
    job.record = job.cut ? { ...record, cuts: cuts!.slice(0, -1) } : record
    if (job.cut) throw refused(job, 'went_back')
    return park(job, 'working')
  }

  /** What a switch that was under way as the process ended comes to. Before the restart nothing of the agent was closed: one
   *  picked by name waits again, and any other is asked for anew. After it the agent's row says where it runs. */
  async function goOn(job: Job): Promise<Over> {
    job.left = false
    const { record, row } = job, { engine, agentId, step, named, said, at } = record
    job.spoke = said
    const launch = await deps.env()
    await store.look()
    const accounts = store.list(engine), to = accounts.find(({ id }) => id === record.to)
    const from = record.from ? accounts.find(({ id }) => id === record.from) : nowhere(engine)
    if (record.cuts) await wasCut(job, [to, from].flatMap((account) => account ?? []), launch)
    if (job.cut && (step === 'waiting' || step === 'copying')) {
      if (said || now() - at >= WAIT_MS) throw refused(job, 'went_back')
      if (from && to && await isThereAlready(job, { from, to, launch })) return arrived(job, { from, to, launch })
      return move(job)
    }
    if (step === 'waiting' || step === 'copying') {
      // It was told already that it stays. One that goes on from a login that no longer works has no stop of its own to be asked
      // for anew by (#6030).
      if (!named && !record.tried || said) throw new Over('refused', null)
      // One that was copying had seen its turn end: it is no longer busy, and it may be asked for again.
      if (now() - at >= WAIT_MS) throw refused(job, step === 'copying' ? 'not_ready' : await asksNow(job) ? 'asks' : 'waited')
      return move(job)
    }
    if (!from || !to) throw refused(job, 'unsure')
    const way = { from, to, launch }, settled = async (): Promise<Landed> => {
      const there = await rowOf(agentId)
      return { on: await settledOn(there, [to, from], launch), gone: !there }
    }
    let end = await settled(), path: string | undefined
    // It was being sent back.
    if (step === 'restarting' && said && end.on === to) throw refused(job, 'unsure')
    if (step === 'restarting' && !said && end.on !== to && !end.gone && now() - at < WAIT_MS) {
      // A core that has only just started restarts no agent before it can read it. One with a restart under way is on neither.
      if (end.on) await atRest(job)
      // The core answers an id it knows with that one's end. One it was never asked for is made now.
      const { size } = await answered(row.transcriptPath!, () => stat(row.transcriptPath!))
      path = (await filesOf(row, from, to, launch)).transcript.to
      const asked = await restart(job, to, way, size, mayEndOf(job, (await background(row))?.count ?? 0))
      end = 'on' in asked ? asked : await settled()
    }
    return landed(job, way, end, path)
  }

  /** [there], where it names the engine after [ended]. Null: it names none yet, or the one that ended still. */
  const nextIn = (there: AgentView, ended: string): AgentView | null => there.processIdentity && engineOf(there) !== ended ? there : null

  /** Whether the engine that [there] names is over. Where that can't be told, nothing is said to have been stopped or not. */
  async function hasEnded(job: Job, there: AgentView): Promise<boolean> {
    try {
      const started = await deps.startedBy(there)
      started.leave()
      return await started.isOver()
    } catch (error) {
      log(`[accounts] ${there.engine} processes not read · ${errorKind(error)}`)
      throw unknown(job)
    }
  }

  /** Which of the engines its record names were ended. The core goes on with a restart it was asked for. */
  async function wasCut(job: Job, accounts: readonly Account[], launch: NodeJS.ProcessEnv): Promise<void> {
    const { cuts: its = [], ...record } = job.record, last = its.at(-1)!
    let cuts = its
    // The person can have it in another one by now: what waited is in the file of the one that was cut.
    const { row } = job, was = last.conversation
    if (was && was !== row.sessionId) job.row = { ...row, sessionId: was, transcriptPath: row.transcriptPath && join(dirname(row.transcriptPath), `${was}.jsonl`) }
    if (last.next === undefined) {
      const came = await door.restartEnd(job.row, record.creationId)
        .catch((error: unknown) => { log(`[accounts] ${record.engine} restart · ${errorKind(error)}`) })
      await lands(job, accounts, launch)
      const there = await rowOf(record.agentId)
      const next = there && nextIn(there, last.engine)
      // As in [cutShort]: one that its row didn't name was not stopped where the core refused.
      const isIts = there && (last.engine ? engineOf(there) === last.engine : !!came && 'refused' in came)
      cuts = [...its.slice(0, -1), ...isIts && (!engineOf(there) || !await hasEnded(job, there)) ? [] : [{ ...last, next: next && known(startOf(next)) }]]
      if (cuts.length && there && !next) job.unnamed = now()
      if (there && there.sessionId === job.row.sessionId) job.row = there
    }
    job.cut = cuts.length > 0
    job.closing = record.step === 'restarting' || record.step === 'saying'
    job.record = job.cut ? { ...record, cuts } : record
    // What it stopped is known no more.
    if (job.cut) job.ended = null
  }

  const defaultFolder = (engine: AccountEngine, launch: NodeJS.ProcessEnv): string => defaultFolders(engine, home, launch)[0]
  const folderOf = ({ engine, home }: Place, launch: NodeJS.ProcessEnv): string => home ?? defaultFolder(engine, launch)

  /** The one of [accounts] that the agent of [row] runs on. `home_unknown`: none of them, which another try won't change.
   *  `not_ready`: it can't be told just now, as while a folder doesn't answer. Neither is ever taken for another account. */
  async function placeOf(accounts: readonly Account[], row: AgentView, launch: NodeJS.ProcessEnv): Promise<Account | 'home_unknown' | 'not_ready'> {
    // A new agent has neither a folder nor a conversation yet (services/accounts.ts `accountOn`): its account is told once it has.
    if (((row.engine === 'codex' ? row.codexHome : row.claudeHome) ?? null) === null && !row.transcriptPath) return 'not_ready'
    return accountOf(row, accounts, { home, env: async () => launch }).then((account) => account ?? 'home_unknown', (error: unknown) => {
      log(`[accounts] ${row.engine} agent's account not found · ${errorKind(error)}`)
      return 'not_ready' as const
    })
  }
  /** Whether an agent on none of the accounts can be taken off its folder all the same: that was System default as it started,
   *  and is on no list since (#6416). Its conversation is System default's file too, by the file itself, and its folder the one
   *  the core takes it from: the one its row names, and where a Claude Code's names none, the one its conversation is in. */
  async function canLeave(row: AgentView, launch: NodeJS.ProcessEnv): Promise<boolean> {
    const { engine, transcriptPath } = row, at = homeOf(row), its = (engine === 'codex' ? row.codexHome : row.claudeHome) ?? null
    if (!transcriptPath || !at || engine === 'codex' && its === null) return false
    if (its !== null && !await isSameFile(its, at)) return false
    const left = nowhere(engine as AccountEngine), { transcript } = await filesOf(row, left, left, launch)
    return isSameFile(transcript.to, transcript.from)
  }
  /** What such an agent leaves. It is no account: no id, no login, nothing of it set up. Back is
   *  the folder its row names, else System default, as the core launches it. */
  const nowhere = (engine: AccountEngine): Account => ({ id: '', engine, home: null, name: null, made: false, key: null, number: null })

  /** Where a switch takes the agent of [row] from. Off a folder on no list only by an account that was [named] for it. */
  async function leftOf(row: AgentView, launch: NodeJS.ProcessEnv, named: boolean): Promise<Account | 'home_unknown' | 'not_ready'> {
    const engine = row.engine as AccountEngine, on = await placeOf(store.list(engine), row, launch)
    if (on !== 'home_unknown' || !named) return on
    return canLeave(row, launch).then((can) => can ? nowhere(engine) : on, () => 'not_ready' as const)
  }

  /** The same, null where it is none or can't be told. */
  const whichOf = async (accounts: readonly Account[], row: AgentView, launch: NodeJS.ProcessEnv): Promise<Account | null> => {
    const account = await placeOf(accounts, row, launch)
    return typeof account === 'string' ? null : account
  }

  /** A conversation's files: its transcript alone, under [to]'s folder as under [from]'s. Its folder is System default's for
   *  every account, Claude Code's project of `projects` (claudeHistory.ts) and Codex's `sessions` or `archived_sessions`
   *  (codexHistory.ts), so the copy finds it there. */
  const filesOf = async ({ engine, transcriptPath }: AgentView, from: Place, to: Place, launch: NodeJS.ProcessEnv): Promise<SessionFiles> => {
    const there = engine === 'codex' ? codexPlace(transcriptPath!, folderOf(from, launch), folderOf(to, launch))
      : join(folderOf(to, launch), 'projects', basename(dirname(transcriptPath!)), basename(transcriptPath!))
    return { transcript: { from: transcriptPath!, to: there } }
  }

  const isOpenElsewhere = (row: AgentView, { from, to, launch }: Way): Promise<boolean> =>
    deps.openElsewhere(row, [from.id ? folderOf(from, launch) : homeOf(row)!, folderOf(to, launch)])

  /** Whether one of [places] keeps its own history, so that no switch between them takes a conversation along. */
  const isApart = async (places: readonly Place[], launch: NodeJS.ProcessEnv): Promise<boolean> =>
    (await Promise.all(places.map((place) => keepsOwnHistory(place, defaultFolder(place.engine, launch))))).some(Boolean)

  /** Copies the conversation as it is now. `path`: where its transcript is there. It is there already, as every account's
   *  history is System default's (#5844, #5900): the copy finds the same file and writes nothing. One whose history is apart
   *  is no switch. */
  async function copy(row: AgentView, { from, to, launch }: { from: Place; to: Place; launch: NodeJS.ProcessEnv }) {
    const files = await filesOf(row, from, to, launch)
    if (!await isSameFile(files.transcript.to, files.transcript.from)) {
      // Its history is its own: for good, as in a folder the person linked or on another disk, or until a later try links it. A Codex
      // one waits for its folder's conversations to move, while no agent runs there.
      const apart = await isApart([from, to], launch)
      log(`[accounts] ${row.engine} switch · history ${apart ? 'apart' : 'not linked yet'}`)
      return { ok: false, why: apart ? 'history_apart' : 'not_ready' } as const
    }
    const copied = await copySession(files)
    return copied.ok ? { ...copied, path: files.transcript.to } : copied
  }

  /** Asks the core once to bring the agent back in [into], and says what came of it. When the core can't, its row does. */
  async function restart(job: Job, into: Account, { from, to, launch }: Way, bytes: number, mayEnd: number):
    Promise<Landed | Extract<Restarted, { refused: string }>> {
    const { row, record: { by, creationId } } = job
    job.restartedAt = now()
    const answer = await door.restart({
      row, sessionId: row.sessionId!, home: into.home, bytes, commandsMayEnd: mayEnd, creationId,
    }).catch((error: unknown): Restarted | null => {
      log(`[accounts] ${row.engine} restart · ${errorKind(error)}`)
      // With any other, nothing was sent.
      return codeOf(error) === 'RESTART_UNCONFIRMED' ? null : { refused: 'other' }
    })
    if (answer && 'refused' in answer) return answer
    if (by === 'agent') {
      for (const [agentId, at] of restarted) if (now() - at >= HOLD_MS) restarted.delete(agentId)
      restarted.set(row.agentId, now())
    }
    if (answer?.ran === 'new') return { on: into, gone: false }
    if (answer?.ran === 'old') return { on: into === to ? from : to, gone: false }
    if (answer) return { on: await settledOn(await rowOf(row.agentId), [to, from], launch), gone: true }
    return { on: await lands(job, [to, from], launch), gone: false }
  }

  /** A row whose engine was started, and has not named itself to it yet. */
  const onItsWay = (row: AgentView | null): boolean =>
    row?.launch?.state === 'starting' || row?.launch?.state === 'ready' && !!row.launch.home

  /** The one of [accounts] the agent of [job] runs on, after a restart the core could not say the end of: its row is looked at
   *  again as it changes, while its engine is on its way, until LANDS_MS. */
  async function lands(job: Job, accounts: readonly Account[], launch: NodeJS.ProcessEnv): Promise<Account | null> {
    const { record: { agentId, engine } } = job
    let late = false
    const timer = setTimeout(() => { late = true; job.lands?.() }, LANDS_MS)
    try {
      for (;;) {
        const changed = new Promise<void>((resolve) => { job.lands = resolve })
        const row = await rowOf(agentId)
        if (!onItsWay(row) || job.gone.signal.aborted) return settledOn(row, accounts, launch)
        if (late) {
          log(`[accounts] ${engine} restart · no row of it in ${LANDS_MS / 1000} s`)
          return null
        }
        await changed
      }
    } finally {
      clearTimeout(timer)
      job.lands = undefined
    }
  }

  /** The one of [accounts] the agent of [row] runs on, once its launch is over. The one that is no account ([nowhere]): also
   *  while it is in a folder on no list, as the core has it back where its row names that (#6416). */
  const settledOn = async (row: AgentView | null, accounts: readonly Account[], launch: NodeJS.ProcessEnv): Promise<Account | null> => {
    if (!row || row.launch && (row.launch.state !== 'ready' || row.launch.home)) return null
    const on = await whichOf(accounts, row, launch), none = accounts.find(({ id }) => !id)
    if (on || !none) return on
    const at = await leftOf(row, launch, true)
    return typeof at !== 'string' && !at.id ? none : null
  }

  /** Whether an agent that is [on] that account is back where [way] took it from. From a folder on no list that can be System
   *  default (#6416): then it is named from here on. */
  async function isWhereItWas(job: Job, way: Way, on: Account | null): Promise<boolean> {
    if (on !== way.from) return false
    if (!job.record.from) {
      const row = await rowOf(job.record.agentId)
      job.record.from = (row && await whichOf(store.list(way.from.engine), row, way.launch))?.id ?? ''
    }
    return true
  }

  /** The core is done. The agent has to be on the account it goes to, in the copy at [path], where that is known. */
  async function landed(job: Job, way: Way, { on, gone }: Landed, path?: string): Promise<Over> {
    const { agentId, by, stop, at } = job.record
    if (await isWhereItWas(job, way, on)) {
      if (job.record.engine === 'codex') wentBack(job, 'launch')
      throw refused(job, 'went_back')
    }
    if (!on) throw gone ? refused(job, 'stopped') : unknown(job)
    const { row, look } = await started(agentId)
    // The person closed it since.
    if (!row) return new Over('done', null)
    if (path === undefined && job.cut && row.sessionId !== job.row.sessionId) return new Over('done', shown(job, 'moved', { why: 'unsure' }))
    const place = row.transcriptPath && await leadsTo(row.transcriptPath)
    if (path !== undefined && (row.sessionId !== job.row.sessionId || !place || !await isSameFile(place, path))) return strayed(job, row, way, path)
    job.row = row
    const refusal = row.engine === 'codex' && look.dialog !== null ? CODEX_REFUSALS.get(look.dialog as 'open_elsewhere') : undefined
    if (refusal) return refusedThere(job, row, way, refusal, path ?? row.transcriptPath!)
    job.moved = true
    // A message of the person's that came as it was asked for can have been refused there too: that is the stop it goes on
    // from. As of the restart: a limit the new account met since then is a new one.
    const last = stop === null ? null : (await lastTurn(row))?.stop
    if (last && last.at <= at) {
      job.stop = last
      job.record.stop = last.id
    }
    await save(job, 'saying')
    if (job.stop) await store.handle(job.stop)
    if (look.dialog === ACCOUNT_SCREEN) return refused(job, 'lab_refused')
    if (by === 'tap') await store.pickFor(agentId, at)
    return tell(job, look, way)
  }

  /** The agent once its new engine said itself which conversation it is in: until then its row has the one that was asked for.
   *  Claude Code says it as it starts, unless it draws its account screen; Codex not before its first turn. */
  async function started(agentId: string): Promise<{ row: null; look: null } | { row: AgentView; look: Look }> {
    let late = false
    const timer = setTimeout(() => { late = true }, STARTS_MS)
    try {
      for (;;) {
        const row = await rowOf(agentId)
        if (!row) return { row, look: null }
        const look = await door.look(row)
        // Codex draws the conversation, or its refusal of it, once it has resumed it; its startup draft before them, and
        // a pane not yet drawn, look unreadable (engines/codex/screen.ts, #5900).
        const waits = row.engine === 'claude' ? !!row.launch && look.dialog !== ACCOUNT_SCREEN : look.state === 'unreadable'
        if (late || !waits) return { row, look }
        await new Promise((resolve) => { setTimeout(resolve, STARTS_EVERY_MS) })
      }
    } finally { clearTimeout(timer) }
  }

  /** Codex refused the conversation on the account it went to (#5900). Its screen is never answered, and R never pressed, as that
   *  would take the conversation from the app that writes it: the agent goes back to its own account, in the same conversation.
   *  Where the other app holds it still, as Windows names no holder before the switch, it waits there, on its own account, and
   *  its row says it is open somewhere else. A core that restarts no agent at that screen leaves it where it went. */
  async function refusedThere(job: Job, row: AgentView, way: Way, reason: CodexRefusal, path: string): Promise<Over> {
    wentBack(job, reason)
    const { on, gone } = await sendBack(job, row, way, path)
    const ends = (why: SwitchWhy, more: Partial<AccountState> = {}): Over => new Over('went_back', shown(job, 'refused', { why, ...more }))
    if (await isWhereItWas(job, way, on)) {
      const { look } = await started(job.record.agentId)
      if (look && CODEX_REFUSALS.get(look.dialog as 'open_elsewhere') === 'active_writer') return ends('two_panes')
      // Another account's conversation is the lab's refusal, not a start that failed: it is back where it was (#5982's review).
      return reason === 'account_check' ? ends('lab_refused', { back: true }) : ends('went_back')
    }
    if (on === way.to) return ends(reason === 'active_writer' ? 'two_panes' : 'lab_refused')
    return on || gone ? ends(on ? 'unsure' : 'stopped') : unknown(job)
  }

  /** How a Codex switch went back, by its reason alone. */
  const wentBack = ({ record: { by } }: Job, reason: CodexRefusal): void => {
    log(`[accounts] codex switch · ${by} · went back · ${reason}`)
    deps.wentBack(reason)
  }

  /** The engine is in another conversation than the one at [path]: the agent goes back to that one. */
  async function strayed(job: Job, row: AgentView, way: Way, path: string): Promise<Over> {
    const { on, gone } = await sendBack(job, row, way, path)
    return on || gone ? refused(job, await isWhereItWas(job, way, on) ? 'went_back' : on ? 'unsure' : 'stopped') : unknown(job)
  }

  /** One that stood at its limit, that asked for itself, whose turn a Now stopped (#5926, #6398), or whose turn a login refused (#6030)
   *  is told to go on. */
  const isTold = ({ cut, record: { stop, self, now, tried } }: Job): boolean => cut || now || stop !== null || self || tried !== undefined

  /** How many of its background commands a switch may end: an automatic one those it read (#5926), any other those the
   *  person agreed to: all, where it said yes to that (#6398), also of one whose commands can't be counted. */
  const mayEndOf = ({ consent, counts = 0, record: { by, mayEnd } }: Job, read: number): number =>
    consent ? Math.max(1, read, counts) : by === 'auto' ? read : mayEnd

  /** What [job]'s agent is told of the background commands its restart ended (#5926): each named, NAMED_MAX at most, then how
   *  many more. Where they couldn't be read, that they may have stopped: to one switched with a yes to their number (#6127),
   *  which an automatic switch never has, to a Claude Code [told] to go on, and to one whose turn was cut (#6398). */
  function commandsLine({ ended, cut, record: { engine, mayEnd } }: Job, told: boolean): string | null {
    if (!ended) return mayEnd > 0 || told && (cut || engine === 'claude') ? MAY_HAVE_STOPPED : null
    if (!ended.lines.length) return null
    const named = ended.lines.flatMap((line, at) => line === null ? [] : [`\`${line}\`${ended.still[at] ? ' (still running)' : ''}`])
      .slice(0, NAMED_MAX)
    const more = ended.lines.length - named.length
    return `The switch stopped your background commands: ${[...named, ...more ? [`+${more}`] : []].join(', ')}. Start again the ones you still need.`
  }

  /** The agent is there: what the limit cut off goes on, once. The person's own message carries it on as well. */
  async function tell(job: Job, look: Look, way: Way): Promise<Over> {
    const { record: { agentId, engine, inputId, stop, said: before, at }, row } = job
    const moved = (): Over => new Over('done', shown(job, 'moved')), unsure = (): Over => new Over('done', shown(job, 'moved', { why: 'unsure' }))
    // One moved with nothing cut off is told only what its commands were.
    const told = isTold(job), line = commandsLine(job, told), text = told ? [MESSAGE, ...line ? [line] : []].join(' ') : line
    // One whose turn was cut (#6398) is told to go on first, whatever it does since, and then has what waited in its engine's own
    // queue, in order. A question that was cut reads as open until the core has read the conversation again.
    const cut = !!job.cut, waited = cut ? await waitedIn(job) : []
    if (cut && look.state !== 'idle' && look.state !== 'working') {
      look = await inTime(SETTLE_MS, (signal) => door.rested(row, signal), job.gone.signal) ?? look
    }
    if (text === null || look.state === 'working' && !cut) return moved()
    // Before its conversation is read, which shows a message only once the engine has taken it.
    const { state, coming, dialog } = await door.look(row)
    if ((state === 'working' || coming) && !cut) return moved()
    // Codex resumed at its update screen refuses a message: the move is over, and its message goes once Skip has taken the
    // screen away (#6109).
    if (isUpdate(look) || dialog === UPDATE_SCREEN) {
      job.later = { text, stays: false }
      return moved()
    }
    const lines = await tailOf(row.transcriptPath!)
    const stands = cut ? !personAskedSince(engine, lines, startOf(row).from) : standsStill(job, lines, row)
    // Of the account it went to, only a refusal written since its restart: a restart of this service came between the message
    // to go on and the reading of what it came to.
    const since = job.restartedAt ?? at
    if (before && engine === 'claude' && isLoginExpired(lines, since)) return refused(job, 'login_expired')
    if (!stands) {
      if (!before && now() - at < WAIT_MS) await sendAgain(job, waited)
      return moved()
    }
    // An agent that was closed since, or a computer: nobody waits for the work to go on by itself by then.
    if (before || now() - at >= WAIT_MS) return unsure()
    job.spoke = true
    await save(job, 'saying', { said: true })
    const { turns } = job, said = await door.say(agentId, text, inputId)
    if (said !== 'rejected') job.told = turns
    await sendAgain(job, waited)
    if (engine === 'claude') {
      const after = await inTime(SCREEN_MS, (signal) => door.settled(row, signal)).catch((error: unknown) => {
        log(`[accounts] agent not looked at · ${errorKind(error)}`)
        return null
      })
      // It stays there, and its row offers the way back: the core restarts no agent that stands at a question.
      const first = await tailOf(row.transcriptPath!)
      if (after?.dialog === ACCOUNT_SCREEN || isOrganizations(first)) return refused(job, 'lab_refused')
      if (isLoginExpired(first, since)) return refused(job, 'login_expired')
    }
    const there = await rowOf(agentId)
    if (there && there.sessionId !== row.sessionId) return strayed(job, there, way, row.transcriptPath!)
    return said === 'taken' ? moved() : unsure()
  }

  /** [job]'s agent stays on its old account, its turn cut (#6398): it is told to go on there, and has what waited in its queue.
   *  Nothing is typed at a question, as at a sign-in, or at a screen nobody can read. It rejects only where the core can't be asked. */
  async function tellBack(job: Job): Promise<void> {
    const { agentId, inputId, said, step } = job.record, row = await rowOf(agentId)
    // Told before the process ended, or it may have been.
    if (!row || said || row.sessionId !== job.row.sessionId) return
    job.row = row
    // Nobody waits for that work to go on by itself any more.
    if (now() - job.asked >= WAIT_MS) return
    const waited = await waitedIn(job), line = commandsLine(job, true)
    const look = await inTime(SETTLE_MS, (signal) => door.rested(row, signal), job.gone.signal) ?? await door.look(row)
    if (['asks', 'unknown', 'unreadable'].includes(look.state)) return
    // Nothing is said that isn't on the disk: said again after a restart, it would be twice.
    if (!await save(job, step, { said: true }).then(() => true, (error: unknown) => { log(`[accounts] ${row.engine} not told to go on · ${errorKind(error)}`) })) return
    await door.say(agentId, [MESSAGE, ...line ? [line] : []].join(' '), inputId)
      .catch((error: unknown) => { log(`[accounts] ${row.engine} not told to go on · ${errorKind(error)}`) })
    if (!job.sentAgain) await sendAgain(job, waited)
    // They went into the conversation that it was sent back from.
    else if (waited.length) job.unsent = { ...job.unsent, messageLost: true }
  }

  /** The messages that waited in each engine as it was ended: in Claude Code's own queue (heldMessages.ts), in Codex's memory
   *  (heldByCodex.ts). */
  async function waitedIn(job: Job): Promise<readonly string[]> {
    const { row, record: { agentId, engine, cuts = [] } } = job, waited: string[] = []
    try {
      const { transcriptPath: path, sessionId: id } = row
      if (!path || !id) throw new Error('no conversation file')
      const there = await rowOf(agentId)
      job.unsent = {}
      // One that ended with none after it, its agent restarted once more, is there twice: read once, to the engine that came.
      const engines = cuts.filter((cut, i) => !cut.engine || cut.engine !== cuts[i + 1]?.engine)
      for (const [i, { engine: its, start, next = there && engineOf(there) !== its ? startOf(there) : null, home: at = row.codexHome ?? homeOf(row)! }] of engines.entries()) {
        const nextRuns = i === engines.length - 1 && !!there && !!next && Math.abs(startOf(there).from - next.from) < SLACK_MS
        const { messages, command } = engine === 'codex' ? await heldByCodex(at, { id, path }, start ?? UNKNOWN, next ?? UNKNOWN, i > 0, { nextRuns })
          : await heldMessages(path, start ?? UNKNOWN, next ?? UNKNOWN, i > 0)
        job.unsent = { ...job.unsent, ...(messages ? {} : { messageLost: true as const }), ...(command ? { commandNotRun: true as const } : {}) }
        waited.push(...messages ?? [])
      }
      return waited
    } catch (error) {
      log(`[accounts] queue not read · ${errorKind(error)}`)
      job.unsent = { messageLost: true }
      return []
    }
  }

  /** Sends them once each, in order, after the words to go on, under an id made of the move's: the core answers one it knows with
   *  that one's end, and types none twice. One the core refuses is lost, and the rest still go. */
  async function sendAgain(job: Job, waited: readonly string[]): Promise<void> {
    // On the disk first: a service that starts again meanwhile sends none of them twice.
    if (waited.length && !job.record.said) await save(job, job.record.step, { said: true })
    job.sentAgain = true
    const until = now() + SEND_AGAIN_MS
    let refused = 0
    for (const [i, words] of waited.entries()) {
      const hex = createHash('sha256').update(`${job.record.inputId} ${i}`).digest('hex')
      const id = `program:${hex.slice(0, 32).replace(/^(.{8})(.{4}).(.{3}).(.{3})/, '$1-$2-4$3-8$4-')}`
      const said = now() > until ? 'rejected' : await door.say(job.record.agentId, words, id).catch((error: unknown) => {
        log(`[accounts] queue · ${errorKind(error)}`)
        return 'rejected' as const
      })
      if (said === 'rejected') refused++
    }
    if (refused) job.unsent = { ...job.unsent, messageLost: true }
    if (job.cut) log(`[accounts] now · ${Math.round((now() - job.asked) / 1000)} s · ${waited.length - refused} of ${waited.length} waiting messages sent again`)
  }

  /** Once it went on, its last turn is another, also when nobody wrote. One that goes on from a login that no longer works
   *  stands at that refusal. */
  const standsStill = ({ record: { agentId, engine, stop, at, tried } }: Job, lines: readonly string[], row: AgentView): boolean => tried
    ? isLoginExpired(lines) : stop === null ? !askedSince(engine, lines, at) : stopIn(engine, agentId, lines, row.model)?.stop?.id === stop

  /** Nothing of what [standsStill] for one that stays: what the person wrote during that turn is none to go on with. */
  const standsStays = ({ record: { agentId, engine, at }, rested }: Job, lines: readonly string[], row: AgentView): boolean =>
    !askedSince(engine, lines, Math.max(at, rested ?? 0)) && !standsAt(stopIn(engine, agentId, lines, row.model))

  /**
   * [job]'s message, once Codex's update screen is gone, within Skip's own launch window from the restart (#6109): pushed, by
   * Skip's read or the question's close, never polled. Dropped when the person wrote, a turn began, another switch began or
   * it is in another conversation. Kept nowhere: a restart meanwhile sends it once or not at all. Where the time ran out, or
   * the core did not take it, its row says to check that it went on.
   */
  async function sayLater(job: Job, { text, stays }: NonNullable<Job['later']>): Promise<void> {
    const { agentId, engine, inputId, at, by } = job.record
    // What its row says as this switch ended: once it says another's, from a switch since, this one is over.
    const mine = states.get(agentId)
    const still = (): boolean => !jobs.has(agentId) && states.get(agentId) === mine
    const unsure = (): void => { if (!stays && still()) show({ agentId, by }, shown(job, 'moved', { why: 'unsure' })) }
    const ours = async (): Promise<AgentView | null> => {
      const row = await rowOf(agentId)
      return row && row.sessionId === job.row.sessionId && still() ? row : null
    }
    // Waited for from before the look: a screen that goes while the look answers is told too.
    const over = new AbortController()
    const waited = deps.screenGone(agentId, Math.max(0, at + LAUNCH_READ_MS - now()), over.signal)
    try {
      if (isUpdate(await door.look(job.row))) {
        const gone = await waited
        // Another switch of it waits now: that one says what there is.
        if (gone === null) return
        if (!gone) {
          log(`[accounts] ${engine} agent not told · update screen`)
          return unsure()
        }
      }
    } finally { over.abort() }
    const there = await ours()
    if (!there) return
    const { state, coming } = await door.look(there)
    if (state === 'working' || coming) return
    const lines = await tailOf(there.transcriptPath!)
    if (!(stays ? standsStays : standsStill)(job, lines, there)) return
    if (await door.say(agentId, text, inputId) !== 'taken') unsure()
  }

  /** An agent that asked for itself ended its turn to be switched. When it wasn't, and stands where it was, it is told so once,
   *  in place of the message to go on. Not one that was closed, is at work again or has unsent text, nor one at its limit, which
   *  couldn't go on: its row says what there is. */
  async function tellStays(job: Job, state: AccountState | null): Promise<void> {
    const { agentId, engine, from, to, inputId, step, at } = job.record, accounts = store.list(engine)
    const on = accounts.find(({ id }) => id === from)
    // Its account is gone. One that was on none has none to be told of (#6416).
    if (state?.show !== 'refused' || from && !on || job.spoke || now() - at >= WAIT_MS) return
    // Refused by its lab there, it stays there unless it was sent back (#5900).
    if (state.why === 'lab_refused' && !state.back) return
    const text = deps.stays(on, accounts.find(({ id }) => id === to), state.why!)
    if (text === null) return
    const { row, look: first } = await started(agentId)
    if (!row || row.sessionId !== job.row.sessionId) return
    job.row = row
    const look = first.state === 'unreadable' ? await atRest(job) : first
    // At Codex's update screen it is told once the screen is gone (#6109).
    if (look && isUpdate(look)) {
      job.later = { text, stays: true }
      return
    }
    if (look?.state !== 'idle' || look.coming) return
    const lines = await tailOf(row.transcriptPath!)
    if (!standsStays(job, lines, row)) return
    await save(job, step, { said: true })
    await door.say(agentId, text, inputId)
  }

  /** Of an agent that was switched, its first turn ended in an error, as it [was] shown then. Claude Code names the one that
   *  refuses a conversation another account began. In Codex it is any that is neither a limit nor an overload. */
  async function firstTurn(row: AgentView, was: Shown): Promise<void> {
    const { agentId, engine, transcriptPath, model } = row
    const lines = await tailOf(transcriptPath!), { state, by, tried } = was
    if (states.get(agentId) !== was) return
    if (engine === 'claude' && isLoginExpired(lines, was.since) && state.to) {
      const { from = '', to, stop = null } = state
      return expired({ agentId, engine, by, stop, from, to, self: false, ...(tried ? { tried } : {}) }, row)
    }
    const isLabs = engine === 'claude' ? isOrganizations(lines) : !stopIn('codex', agentId, lines, model) && codexError(lines) !== 'server_overloaded'
    if (!isLabs) return show({ agentId, by }, null)
    show({ agentId, by }, { ...state, show: 'refused', why: 'lab_refused' })
    deps.ended(engine as AccountEngine, by, 'server_refused', 'lab_refused')
  }

  /** Claude Code refused the first turn on the account [ended] went `to`, as its login could not be renewed (#6030). That account
   *  is marked as needing a sign-in here, in the one write that puts in place the switch the agent goes on with, if any: the
   *  automatic setting's, for one no tap asked for, to an account that stop has not been on, two more at most. With none, the
   *  agent stays, and its row says to sign in there. Counted once, as refused. */
  async function expired(ended: Expired, row: AgentView, unsent: Job['unsent'] = {}): Promise<void> {
    const { agentId, engine, by, stop, from, to, self } = ended
    const isThere = store.list(engine).some(({ id }) => id === to)
    const tried = [...new Set([...ended.tried ?? [], ...from ? [from] : [], to])]
    let next: SwitchRecord | null = null
    if (isThere && by !== 'tap' && tried.length < TRIED_MAX && await deps.automatic()) {
      // As the switch it goes on with chooses: one that finds none would only say so.
      const there = await choose(engine, { key: null, model: row.model ?? null }, tried).catch((error: unknown) => {
        log(`[accounts] ${engine} next account not read · ${errorKind(error)}`)
        return null
      })
      if (there?.next.to) {
        next = {
          agentId, engine, stop, from: to, to, by: 'auto', named: false, self, mayEnd: 0, step: 'waiting', said: false,
          creationId: randomUUID(), inputId: `program:${randomUUID()}`, at: now(), tried,
        }
      }
    }
    // Another switch was asked for meanwhile: it takes the place of this one.
    if (jobs.has(agentId)) return
    const kept = isThere && await store.loginExpired(engine, to, agentId, next).then(() => true, (error: unknown) => {
      log(`[accounts] ${engine} mark not kept · ${errorKind(error)}`)
      return false
    })
    if (!kept) await forget(agentId)
    deps.ended(engine, by, 'refused', 'login_expired')
    if (kept) deps.marked()
    if (jobs.has(agentId)) return
    if (kept && next) return enqueue(take(row, next, 'moving', { unsent }).job)
    show({ agentId, by, ...ended.tried ? { tried: ended.tried } : {} }, { show: 'refused', why: 'login_expired', ...stop === null ? {} : { stop }, ...from ? { from } : {}, to, ...unsent })
  }

  /** The account [id]'s login works here again (#6030). Where it was marked, the mark goes, the rows that wait for it clear,
   *  and each agent on it that stands at that refusal still is told to go on: once, as only the call that drops the mark tells.
   *  Each agent there, not only those this service remembers: it may have started again since. */
  async function signedIn(engine: AccountEngine, id: string): Promise<void> {
    const dropped = await store.signedIn(engine, id).catch((error: unknown) => {
      log(`[accounts] ${engine} mark not dropped · ${errorKind(error)}`)
      return false
    })
    if (!dropped) return
    for (const [agentId, { state, by }] of [...states]) if (state.why === 'login_expired' && state.to === id) show({ agentId, by }, null)
    for (const [agentId, to] of [...putOff]) if (to === id) putOff.delete(agentId)
    const there = await rowsOf(engine, id).catch((error: unknown) => {
      log(`[accounts] ${engine} agents not looked at · ${errorKind(error)}`)
      return []
    })
    await Promise.all(there.map((row) => goesOn(row).catch((error: unknown) => { log(`[accounts] ${engine} agent not told · ${errorKind(error)}`) })))
    deps.marked()
  }

  async function goesOn(row: AgentView): Promise<void> {
    if (!await standsExpired(row)) return
    const { state, coming } = await door.look(row)
    if (state !== 'idle' || coming) return
    await door.say(row.agentId, MESSAGE, `program:${randomUUID()}`)
  }

  /** The running agents of [engine] on the account [id], none with a switch under way. */
  async function rowsOf(engine: AccountEngine, id: string): Promise<AgentView[]> {
    const accounts = store.list(engine), launch = await deps.env()
    const rows = (await live()).filter((row) => row.engine === engine && !jobs.has(row.agentId))
    const on = await Promise.all(rows.map((row) => whichOf(accounts, row, launch)))
    return rows.filter((_, i) => on[i]?.id === id)
  }

  /** Whether the agent's last turn is Claude Code's refusal to renew its login. */
  const standsExpired = async ({ engine, transcriptPath }: AgentView): Promise<boolean> =>
    engine === 'claude' && !!transcriptPath && isLoginExpired(await tailOf(transcriptPath))

  /** A turn of the agent of [row] worked: its account's login works here, whoever's agent it is and whatever this service
   *  remembers of it, as after a /login in its pane (#6030). */
  async function worked(row: AgentView): Promise<void> {
    const engine = row.engine as AccountEngine, on = await whichOf(store.list(engine), row, await deps.env())
    if (on && store.needsSignIn(engine).has(on.id)) await signedIn(engine, on.id)
  }

  /** After a restart, the row of each agent that stands at that refusal on a marked account says so again: the mark is kept, and
   *  its conversation says the rest. Its dial rang as it was refused, and is not rung again. */
  async function standing(rows: readonly AgentView[]): Promise<void> {
    const marked = store.needsSignIn('claude')
    if (!marked.size) return
    const accounts = store.list('claude'), launch = await deps.env()
    await Promise.all(rows.filter((row) => row.active && row.engine === 'claude' && !states.has(row.agentId)).map(async (row) => {
      const on = await whichOf(accounts, row, launch)
      if (!on || !marked.has(on.id) || putOff.get(row.agentId) === on.id || !await standsExpired(row)) return
      if (jobs.has(row.agentId) || states.has(row.agentId) || putOff.get(row.agentId) === on.id) return
      show({ agentId: row.agentId, by: 'auto' }, { show: 'refused', why: 'login_expired', to: on.id })
    }))
  }

  /** The engine started and can't go on: sends the agent back to the account it came from, once, with its conversation as the
   *  one at [path] is now. */
  async function sendBack(job: Job, row: AgentView, way: Way, path: string): Promise<Landed> {
    const { from, to, launch } = way, stays = { on: to, gone: false }, { sessionId } = job.row
    let bytes: number
    try {
      const copied = await copy({ ...row, sessionId, transcriptPath: path }, { from: to, to: from, launch })
      if (!copied.ok) return stays
      bytes = copied.bytes
      // It is told nothing after this, whatever is known of it.
      await save(job, job.record.step, { said: true, creationId: randomUUID() })
    } catch (error) {
      log(`[accounts] ${row.engine} agent not sent back · ${errorKind(error)}`)
      return stays
    }
    job.row = { ...row, sessionId }
    job.moved = false
    const end = await restart(job, from, way, bytes, mayEndOf(job, 0))
    // But one whose turn was cut: it is told to go on where it was, which it wasn't there.
    if (job.cut) job.record = { ...job.record, said: false, inputId: `program:${randomUUID()}` }
    return 'on' in end ? end : stays
  }

  /** Those that run. */
  const live = async (): Promise<AgentView[]> => (await deps.rows()).filter(({ active }) => active)
  const rowOf = async (agentId: string): Promise<AgentView | null> => (await live()).find((row) => row.agentId === agentId) ?? null
  /** Whether another agent's row has that conversation. */
  const isOpenTwice = ({ agentId, sessionId }: AgentView, rows: readonly AgentView[]): boolean =>
    rows.some((row) => row.active && row.agentId !== agentId && sessionId !== null && row.sessionId === sessionId)

  /** Looks for the agent again. With another conversation by now, or with no engine, its switch is over and its choice too. One
   *  picked by name waits for an agent that doesn't run: the core may have started again, and not have found it yet. */
  async function here(job: Job): Promise<void> {
    const rows = await deps.rows(), row = rows.find(({ agentId }) => agentId === job.record.agentId)
    if (!row || row.sessionId !== job.row.sessionId) throw job.cut ? refused(job, row ? 'went_back' : 'stopped') : new Over('refused', null)
    if (!row.active) {
      // The core may only not have found it yet: its record stays, and is gone on with once it runs.
      if (job.cut) throw unknown(job)
      if (!job.record.named) throw new Over('refused', null)
      job.away = true
      job.consent = undefined
      return park(job, 'away')
    }
    if (isOpenTwice(row, rows)) throw refused(job, 'two_panes')
    job.row = row
    if (job.unnamed === undefined || !row.processIdentity) return
    const next = known(startOf(row)), cuts = job.record.cuts!, last = cuts.at(-1)!
    if (engineOf(row) === last.engine) return
    if (next && next.from <= job.unnamed) {
      job.record = { ...job.record, cuts: [...cuts.slice(0, -1), { ...last, next }] }
      if (job.consent) job.consent = { ...job.consent, engine: engineOf(row) }
    }
    job.unnamed = undefined
  }

  async function park(job: Job, on: WaitsOn): Promise<never> {
    job.waitsOn = on
    if (job.record.step !== 'waiting') await save(job, 'waiting', { at: job.asked })
    throw PARKED
  }

  /** Waits until the agent is idle. Its unsent text is never thrown away, nor more of its background commands than may end. One
   *  picked by name for an agent at work waits for the turn's end outside the queue. */
  async function isIdle(job: Job): Promise<void> {
    // One that is over waits as any other.
    if (!consents(job)) job.consent = undefined
    job.toCut = false
    if (job.consent || job.cut) return mayGo(job)
    const { record: { named }, turns, seen } = job, drawn = countsDrawn(job)
    job.seen = turns
    job.stirred = job.away = false
    await here(job)
    const { row } = job
    await closeMenu(job)
    const doing = async (): Promise<Look | null> => {
      const look = named && turns === seen ? await door.look(row, drawn) : null
      // It stands at its limit, or its turn is over: it only has to come to rest. Or the core has only just started.
      return !look || look.state === 'unreadable' ? atRest(job, drawn) : look
    }
    let look = await doing()
    if (look?.state === 'draft') {
      await typed(job)
      look = await doing()
    }
    // The limit's menu can be drawn after the first try to close it, as when a message met the limit as well.
    if (look?.state === 'asks' && look.dialog === null && await closeMenu(job)) look = await doing()
    job.gone.signal.throwIfAborted()
    if (named && job.record.now && (look?.state === 'working' || look?.state === 'asks')) look = await stopTurn(job, look.state)
    const state = look?.state ?? 'working'
    if (named && (state === 'working' || state === 'asks')) {
      job.commands = (await background(row))?.count ?? null
      return park(job, look ? state : 'unreadable')
    }
    if (state === 'draft') throw refused(job, 'draft')
    if (state !== 'idle') {
      // It doesn't come to rest, or it is no longer the agent of that row. At work it is busy; one that asks
      // waits on the person (#6023), and one whose screen can't be told may be read by another try (#5993).
      await here(job)
      const last = look ?? await door.look(job.row).catch((error: unknown) => {
        log(`[accounts] ${job.record.engine} switch · not looked at · ${errorKind(error)}`)
        return null
      })
      throw refused(job, last?.state === 'working' ? 'busy' : last?.state === 'asks' ? 'asks' : 'not_ready')
    }
    job.rested = now()
    if (look && look.commands > mayEndOf(job, look.commands)) {
      // A Now came as it was looked at: it is looked at again, as a Now looks.
      if (drawn && !countsDrawn(job)) return isIdle(job)
      // That line asks again, so it says the limit as the first one did.
      const resetsAt = job.stop?.resetsAt ?? null
      throw refused(job, 'commands', { commands: look.commands, ...(resetsAt === null ? {} : { resetsAt }) })
    }
  }

  /** A person's Now that stops all its work waits for no turn's end, and presses no Esc (#6398): an agent at rest is moved as it
   *  is, and any other is cut short first. Again where a message has begun a turn on its new engine since, CUTS_MAX times. */
  async function mayGo(job: Job): Promise<void> {
    job.seen = job.turns
    job.stirred = job.away = false
    await here(job)
    const { row } = job, rests = (ms: number): Promise<Look | null> => inTime(ms, (signal) => door.rested(row, signal), job.gone.signal)
    let look = job.cut ? await rests(COMES_BACK_MS) : null
    look ??= await door.look(row)
    if (job.cut && (look.state === 'unreadable' || look.state === 'unknown')) look = await rests(SETTLE_MS) ?? look
    job.toCut = look.state !== 'idle' || !!look.coming
    job.counts = look.commands
    job.rested = now()
    // What a new engine asks as it starts, as to sign in, another start would ask again.
    const isStuck = look.state === 'unreadable' || look.state === 'unknown' || look.state === 'asks' && look.dialog !== null && look.dialog !== 'permission'
    if (job.toCut && job.cut && (!job.consent || isStuck || job.record.cuts!.length >= CUTS_MAX)) throw refused(job, 'went_back')
  }

  const engineOf = ({ processIdentity: its }: AgentView): string => its ? `${its.pid} ${its.startMarker}` : ''
  const consentFor = (row: AgentView): NonNullable<Job['consent']> => ({ until: now() + CONSENT_MS, engine: engineOf(row) })
  /** Whether the person's yes to stop all its work still counts: for that long, and for the engine it was pressed for. */
  const consents = ({ consent, row }: Job): boolean => !!consent && now() <= consent.until && consent.engine === engineOf(row)

  /** Closes the limit's menu, and says whether it did. Where the conversation ends at a stop whose reset is ahead, answered on its
   *  row or not, a menu that no form knows is told of, once a stop: more than one switch can meet it. Elsewhere it may be any menu
   *  of the engine's, also after the stop the switch was asked at. */
  async function closeMenu({ row }: Job): Promise<boolean> {
    const menu = await door.closeLimitMenu(row)
    if (menu !== 'unknown') return menu === 'closed'
    const stop = await lastTurn(row).then((last) => last?.stop, (error: unknown) => {
      log(`[accounts] ${row.engine} turn not read · ${errorKind(error)}`)
      return null
    })
    if (!stop || untilOf(stop) <= now() || unknownAt.has(stop.id)) return false
    unknownAt.add(stop.id)
    if (unknownAt.size > STATES_MAX) unknownAt.delete(unknownAt.values().next().value!)
    log(`[accounts] ${row.engine} limit menu · not known`)
    deps.unknownMenu()
    return false
  }

  /** The person said Now: Esc stops the agent's turn, once, and the agent at rest is moved. Not when more background commands run
   *  than they were told of, nor when the pane didn't take it: it waits for the turn again, and its row says why. Still at work
   *  or at a question SETTLE_MS after, it stays. */
  async function stopTurn(job: Job, state: 'working' | 'asks'): Promise<Look> {
    const { row, record: { engine, mayEnd } } = job
    if (!job.record.interrupted) {
      const commands = (await background(row))?.count ?? null
      if (commands !== null && commands > mayEnd) return slow(job, state, 'commands', commands)
      // A service that starts again after this presses it no more.
      await save(job, job.record.step, { interrupted: true })
      job.pressed = job.turns
      const taken = await door.interrupt(row)
      if (taken === 'rejected') return slow(job, state, 'not taken', commands)
    }
    const look = await inTime(SETTLE_MS, (signal) => door.rested(row, signal), job.gone.signal)
    if (look) return look
    // Its Esc can have led to a question, or left the one it stood at.
    const asks = await asksNow(job)
    log(`[accounts] ${engine} switch · now · ${asks ? 'asks' : 'still at work'}`)
    await here(job)
    throw refused(job, asks ? 'asks' : 'busy')
  }

  /** The Now is over: it waits for the turn's end as before it, with the [commands] that run, null where they can't be counted. */
  async function slow(job: Job, state: 'working' | 'asks', why: string, commands: number | null): Promise<never> {
    log(`[accounts] ${job.record.engine} switch · now · ${why}`)
    const { now: _, interrupted: __, ...before } = job.record
    job.record = before
    job.commands = commands
    if (commands === null) job.mayEndAny = true
    job.pressed = undefined
    await save(job, 'waiting', { at: job.asked })
    return park(job, state)
  }

  /** What a restart stopped of [noted], the background commands before it: each that still runs is said, by count, and the
   *  agent is told which (#5926). [left]: how many still run where none could be noted. */
  async function stoppedBy(job: Job, noted: Background | null, left = 0): Promise<void> {
    const { ended: before = { lines: [], still: [] }, stopped } = job
    job.ended = noted && before && { lines: [...before.lines, ...noted.lines], still: [...before.still, ...noted.lines.map(() => false)] }
    if (!noted && left) job.stopped = { ...stopped, survivors: (stopped?.survivors ?? 0) + left }
    if (!noted?.count) return
    const still = await noted.left().catch((error: unknown) => {
      log(`[accounts] ${job.record.engine} commands not read · ${errorKind(error)}`)
      return noted.lines.map(() => false)
    })
    const survivors = still.filter(Boolean).length
    if (survivors) log(`[accounts] ${job.record.engine} switch · survivors · ${survivors}`)
    if (before) job.ended = { lines: [...before.lines, ...noted.lines], still: [...before.still, ...still] }
    const all = (stopped?.survivors ?? 0) + survivors
    job.stopped = { commands: (stopped?.commands ?? 0) + noted.count, ...(all ? { survivors: all } : {}) }
  }

  /** The background commands of [row], or none where that can't be read. */
  const background = (row: AgentView): Promise<Background | null> => deps.background(row).catch((error: unknown) => {
    log(`[accounts] ${row.engine} commands not read · ${errorKind(error)}`)
    return null
  })

  /** Whether [job] is held for commands that the agent's screen alone counts, as Codex's (#6127): one somebody asked for is, as
   *  for those the core counts. Not the automatic one, nor a Now: its button said it stops them, with no number. */
  const countsDrawn = ({ record: { by, now: hurried }, mayEndAny }: Job): boolean => by !== 'auto' && !hurried && !mayEndAny

  /** The agent once it doesn't work and can be read. Null: not in SETTLE_MS. [drawn]: as the door's `settled` has it. */
  const atRest = (job: Job, drawn = false): Promise<Look | null> =>
    inTime(SETTLE_MS, (signal) => door.settled(job.row, signal, drawn), job.gone.signal)

  /** Once a message that is being typed has reached the engine. */
  const typed = (job: Job): Promise<unknown> => inTime(TYPED_MS, () => new Promise(() => {}), job.gone.signal)

  /** Whether both lead to one file: the core says a place in the disk's own letters, an account's folder is as it was typed. */
  async function isSameFile(a: string, b: string): Promise<boolean> {
    if (a === b) return true
    const [one, other] = await Promise.all([a, b].map((path) => orNothing(answered(path, () => stat(path, { bigint: true })))))
    return !!one && !!other && nativeFileKey(one) === nativeFileKey(other)
  }

  /** How the agent's last turn ended, when that was at a limit. */
  const lastTurn = async ({ engine, agentId, transcriptPath, model }: AgentView): Promise<FoundStop | null> =>
    transcriptPath ? stopIn(engine as AccountEngine, agentId, await tailOf(transcriptPath), model) : null

  /** The stop that an agent whose last turn came to [last] stands at still, with nobody's answer. */
  const standsAt = (last: FoundStop | null): Stop | null => {
    const stop = last?.stop
    return stop && counts(stop, { pickedAt: store.pickedAt(stop.agentId), handled: store.handled(stop.id), now: now() }) ? stop : null
  }

  /** [account]'s key as it is signed in now, else the last one that was read: the agent runs on it still. Null: nobody's that
   *  is known, and then no account can be told from it. */
  async function keyOf(account: Account): Promise<string | null> {
    const login = await loginOf(account)
    return 'key' in login ? login.key : null
  }

  /** Who is signed in to [account]: the last one read there while it can't be read now. With nobody ever read there, `not_ready`
   *  where the read failed just now, as another try may read it (#5993), and `home_unknown` where a key takes its place or the
   *  folder is gone. Where it says nobody is signed in, null: the agent has no login of its own to leave, so a switch goes where
   *  it is sent, and a refusal would ask for a restart or a sign-in that changes nothing (#6005). */
  async function loginOf(account: Account): Promise<{ key: string | null } | { why: 'home_unknown' | 'not_ready' }> {
    if (!account.id) return { key: null }
    const identity = await who(account)
    if (identity.state === 'in') return { key: identity.key }
    if (account.key) return { key: account.key }
    if (identity.state === 'out') return { key: null }
    return { why: identity.state === 'unknown' ? 'not_ready' : 'home_unknown' }
  }

  const who = (account: Account, fresh?: boolean): Promise<Identity> => identities.read(account, fresh).catch((error: unknown) => {
    log(`[accounts] ${account.engine} account not read · ${errorKind(error)}`)
    return { state: 'unknown' }
  })

  /** Where the agent goes: the one that was picked by name, or the next one, which for a tap has to be the one it named. Its last
   *  turn may have ended at the limit since it was asked for. */
  async function destination(job: Job, from: Account, launch: NodeJS.ProcessEnv): Promise<Account> {
    const { engine } = from, login = await loginOf(from)
    if ('why' in login) throw refused(job, login.why)
    const { key } = login
    const last = await lastTurn(job.row), stop = standsAt(last)
    // Back on an account at its limit there is nothing to go on with.
    if (!job.back && !job.stop && stop) {
      job.stop = stop
      job.record.stop = stop.id
    }
    // One that goes on from a login that could not be renewed is at no limit of that login: another account of it may take it
    // (#6030). Those its stop has been on are none it goes to.
    const whose = { key: job.record.tried ? null : key, model: modelOf(job.row, last), on: from.id }
    if (job.record.named) {
      const { no, spent } = await fits(job.record.to, whose, engine, job.back, job.record.by)
      await cool(spent)
      if (no) throw refused(job, no.why, no.until === undefined ? {} : { resetsAt: no.until })
      return store.list(engine).find(({ id }) => id === job.record.to)!
    }
    const { by, to } = job.record
    const offered = by === 'tap' ? store.list(engine).find(({ id }) => id === to) : undefined
    // Neither is a choice again: no try takes a conversation there, or from here (#6416).
    if (offered && await isApart([from, offered], launch)) {
      log(`[accounts] ${engine} switch · history apart`)
      throw refused(job, 'history_apart')
    }
    if (await isApart([from], launch)) throw new Over('no_account', null)
    const { next, spent } = await choose(engine, whose, job.record.tried)
    await cool(spent)
    // Work that reached an account it was not meant for can't be taken back. So the row has its choice again, as it is by now.
    // Where that still offers the same one, which only didn't answer just now, the row says that nothing was switched.
    if (by === 'tap' && next.to?.id !== to) {
      throw await deps.offers(job.row, to) ? refused(job, 'not_ready') : new Over(next.to ? 'refused' : 'no_account', null)
    }
    if (next.to) return next.to
    const its = job.stop?.resetsAt ?? null
    throw new Over('no_account', next.paused
      // Its row names its own limit, so the reset is its own: one of another account would be said as its.
      ? { ...shown(job, 'none'), ...(its === null ? {} : { resetsAt: its }), paused: true }
      : { ...shown(job, 'none'), ...(next.firstReset ? { to: next.firstReset.account.id, resetsAt: next.firstReset.until } : {}) })
  }

  async function cool(spent: readonly Cooldown[]): Promise<void> {
    if (!spent.length) return
    const entries = await store.cool(spent, now())
    if (entries.length) deps.cooled(entries)
  }

  /** The next account, asked afresh before it is taken, and the next of the others when that shows it spent, down to its last
   *  1%, or signed out. `spent`: the limits those readings show. None that is being added: its folder may still be taken away.
   *  Nor one [tried] names, as the stop has been on it (#6030). */
  async function choose(engine: AccountEngine, from: Whose, tried: readonly string[] = []): Promise<{ next: ReturnType<typeof nextAccount>; spent: Cooldown[] }> {
    // One whose conversations are not System default's would not have the agent's (#5900, #6416).
    const ready = await switchable(store.list(engine).filter(({ id, adding }) => !adding && !deps.leaving(id) && !tried.includes(id)).map((account) => ({ account })), { home, env: deps.env })
    const candidates = await Promise.all(ready.map(({ account }) => account).map(async (account): Promise<Candidate> => {
      const identity = await who(account)
      return { account, identity, windows: identity.state === 'in' ? await deps.reading(engine, identity.key) : null }
    }))
    const asked = new Set<Account>(), spent: Cooldown[] = []
    for (;;) {
      // Read each time round: the person may pause one while another is read.
      const next = nextAccount(from, candidates, store.cooldowns(now()), now(), store.paused(engine)), { to } = next
      if (!to || asked.has(to)) return { next, spent }
      asked.add(to)
      const it = await afresh(to)
      candidates[candidates.findIndex(({ account }) => account === to)] = it
      spent.push(...limitsOf(it))
    }
  }

  /** Whether the account [id] can take an agent [from] another, asked [by] someone. [back]: whatever its limit. */
  async function fits(id: string, from: Whose, engine: AccountEngine, back: boolean, by: SwitchBy):
    Promise<{ no: { why: SwitchWhy; until?: number } | null; spent: Cooldown[] }> {
    const to = store.list(engine).find((account) => account.id === id)
    if (!to || deps.leaving(id)) return { no: { why: 'signed_out' }, spent: [] }
    const it = await afresh(to), { identity } = it, spent = limitsOf(it)
    // A key has no limits to go by, so it takes no agent: it is signed in to a subscription for that. One that can't be read
    // just now may be on another try.
    if (identity.state !== 'in') return { no: { why: identity.state === 'unknown' ? 'not_ready' : 'signed_out' }, spent }
    // The same sign-in in another folder is another account: the agent moves there, as from an account that is removed
    // (#5893). Its limit is the login's, so one at its limit is refused below.
    // The person keeps a paused account for other work, so no agent picks it; the person still may (#5904).
    if (by === 'agent' && store.paused(engine).has(identity.key)) return { no: { why: 'paused' }, spent }
    const limit = back ? null : blocked(identity.key, from.model, [...store.cooldowns(now()), ...spent], now())
    return { no: limit && { why: 'no_room', until: limit.until }, spent }
  }

  /** Whether [id] is the account the agent came from, which its lab refuses to take on from. */
  function isBack(agentId: string, id: string): boolean {
    const was = states.get(agentId)?.state
    return was?.why === 'lab_refused' && was.from === id
  }

  const limitsOf = ({ account, identity, windows }: Candidate): Cooldown[] =>
    identity.state === 'in' ? fromReading(account.engine, identity.key, windows ?? [], now()).cool : []

  /** [account] as it is now: who is signed in, and its usage. */
  async function afresh(account: Account): Promise<Candidate> {
    const { engine, id } = account, identity = await who(account, true)
    if (identity.state !== 'in') return { account, identity, windows: null }
    const last = await deps.reading(engine, identity.key)
    const read = await inTime(USAGE_MS, () => door.usage(engine, id)).catch((error: unknown) => {
      log(`[accounts] ${engine} usage not read · ${errorKind(error)}`)
      return null
    })
    return { account, identity, windows: read?.key === identity.key ? newest([last ?? [], read.windows]) : last }
  }

  return {
    leaves: async (row) => canLeave(row, await deps.env()).catch(() => null),
    async check(row, to, mayEnd, by, stopsWork = false) {
      try {
        if (!stopsWork) {
          const { state, commands } = await door.look(row)
          if (state === 'draft') return { why: 'draft' }
          if (state === 'unknown' || state === 'unreadable') return { why: 'not_ready' }
          if (commands > mayEnd) return { why: 'commands', commands }
        }
        if (isOpenTwice(row, await live())) return { why: 'two_panes' }
        await store.look()
        const launch = await deps.env(), from = await leftOf(row, launch, true)
        if (typeof from === 'string') return { why: from }
        const login = await loginOf(from)
        if ('why' in login) return login
        const { key } = login
        if (await isOpenElsewhere(row, { from, to, launch })) return { why: 'two_panes' }
        const { no } = await fits(to.id, { key, model: modelOf(row, await lastTurn(row)) }, to.engine, isBack(row.agentId, to.id), by)
        // Before a turn is stopped for it.
        return no ?? (await isApart([from, to], launch) ? { why: 'history_apart' } : null)
      } catch (error) {
        log(`[accounts] ${to.engine} switch not checked · ${errorKind(error)}`)
        return { why: 'not_ready' }
      }
    },
    async carry(row, from, to) {
      const { transcriptPath } = row
      if (!transcriptPath || !row.sessionId) return { path: transcriptPath ?? null }
      try {
        const launch = await deps.env()
        // An engine writes a conversation's file at its first turn: one stopped before that has nothing to copy, and goes
        // where it would be there. A folder that doesn't answer is no such one.
        if (!await orNothing(answered(transcriptPath, () => stat(transcriptPath)))) {
          return { path: transcriptIn(transcriptPath, folderOf(from, launch), folderOf(to, launch)) }
        }
        const copied = await copy(row, { from, to, launch })
        // A copy that failed for no reason it names leaves the agent where it was.
        return copied.ok ? { path: copied.path } : { why: copied.why === 'failed' ? 'unsure' : copied.why }
      } catch (error) {
        log(`[accounts] ${row.engine} conversation not carried · ${errorKind(error)}`)
        return { why: 'unsure' }
      }
    },
    takesNew: async (to, by) => (await fits(to.id, { key: null, model: null }, to.engine, false, by)).no,
    async next(engine, from) {
      await store.look()
      return (await choose(engine, from)).next
    },
    meets,
    hurry(agentId, mayEnd, stopsWork = false) {
      const job = jobs.get(agentId)
      if (!job) return Promise.resolve('NOT_FOUND')
      const going = hurrying.get(agentId)
      if (going) return going
      if (stopsWork) {
        if (job.goes || job.closing || consents(job)) return Promise.resolve('ok')
        job.consent = consentFor(job.row)
        // A Now of before, which waits after its Esc, is this one.
        const { now: _, ...record } = job.record
        job.record = record
        show(job.record, shown(job, 'moving'))
        wake(job)
        return Promise.resolve('ok')
      }
      // It is under way to its account already, or stops that turn already.
      if (job.goes || job.closing || job.record.now) return Promise.resolve('ok')
      // In memory first, so that a step written meanwhile keeps it too.
      const before = job.record
      job.record = { ...before, now: true, mayEnd }
      const hurried = (async (): Promise<'ok' | 'NOT_FOUND'> => {
        try {
          await save(job, job.record.step)
        } catch (error) {
          if (job.gone.signal.aborted) return 'NOT_FOUND'
          job.record = { ...job.record, now: before.now, mayEnd: before.mayEnd }
          throw error
        } finally { hurrying.delete(agentId) }
        show(job.record, shown(job, 'moving'))
        wake(job)
        return 'ok'
      })()
      hurrying.set(agentId, hurried)
      return hurried
    },
    async heldUntil(row) {
      const until = (restarted.get(row.agentId) ?? -Infinity) + HOLD_MS, engine = row.engine as AccountEngine
      if (until <= now()) return null
      const from = await whichOf(store.list(engine), row, await deps.env()), key = from && await keyOf(from), last = await lastTurn(row)
      if (!key) return until
      const spent = fromReading(engine, key, await deps.reading(engine, key) ?? [], now()).cool
      // Its limit may have been met just now, and nobody has worked that stop yet.
      const limit = standsAt(last) ?? blocked(key, modelOf(row, last), [...store.cooldowns(now()), ...spent], now())
      return limit ? null : until
    },
    ask({ row, stop, to, by, mayEnd = 0, named = false, self = false, now: hurried = false, stopsWork }) {
      const { agentId } = row, engine = row.engine as AccountEngine, before = jobs.get(agentId)
      if (meets(agentId, { to, by, mayEnd, named, self })) return { error: 'ALREADY' }
      if (before) drop(before)
      const state = self ? 'waiting' : 'moving', back = named && to !== null && isBack(agentId, to.id)
      const { job, ended } = take(row, {
        agentId, engine, stop: stop?.id ?? null, from: '', to: to?.id ?? '', by, named, mayEnd, step: 'waiting', said: false,
        // It ended its turn to be switched, or will: wherever the person sends it, it is told to go on.
        self: self || before?.record.self === true,
        creationId: randomUUID(), inputId: `program:${randomUUID()}`, at: now(), ...(hurried && !stopsWork ? { now: true as const } : {}),
      }, state, { stop, back, ...(stopsWork ? { consent: consentFor(row) } : {}) })
      job.begun = begin(job)
      // It is asked for once the queue comes to it.
      job.begun.catch(() => {})
      enqueue(job)
      return { state, ended }
    },
    async resume(rows) {
      for (const record of store.switches(now())) {
        const { agentId } = record, job = jobs.get(agentId), row = rows.find((each) => each.agentId === agentId)
        // Its turn may have ended while the core was away.
        if (job) wake(job)
        else if (!row) await forget(agentId)
        else takeUp(record, row)
      }
      await standing(rows).catch((error: unknown) => { log(`[accounts] claude agents not looked at · ${errorKind(error)}`) })
    },
    rests(agentId) {
      const job = jobs.get(agentId)
      if (job) wake(job)
    },
    signedIn,
    back(row) {
      const job = jobs.get(row.agentId), record = job ? undefined : store.switches(now()).find(({ agentId }) => agentId === row.agentId)
      job?.lands?.()
      if (job?.away) wake(job)
      if (record) takeUp(record, row)
      // The core finds its agents again after a restart one by one, later than the resume.
      else if (!job) void standing([row]).catch((error: unknown) => { log(`[accounts] claude agent not looked at · ${errorKind(error)}`) })
    },
    cancel,
    gone(agentId) {
      const job = jobs.get(agentId), was = states.get(agentId)
      job?.lands?.()
      if (job) {
        if (job.record.named) job.away = true
        else cancel(agentId)
      // What a Now lost is read once its agent runs again (#6398).
      } else if (was && !was.state.messageLost && !was.state.commandNotRun) show({ agentId, by: was.by }, null)
    },
    goingTo: (id) => [...jobs.values()].filter(({ to, record, parked, away }) => (to ?? record.to) === id && !(parked && away)).map(({ record }) => record.agentId),
    dropAutomatic() {
      for (const { record } of [...jobs.values()]) if (record.by === 'auto') cancel(record.agentId)
    },
    turnEnded(row, error) {
      const job = jobs.get(row.agentId), was = states.get(row.agentId)
      if (job) {
        job.turns++
        if (job.spoke) job.erred = error ? row : undefined
        return wake(job)
      }
      if (error === false && store.needsSignIn(row.engine as AccountEngine).size) {
        void worked(row).catch((failed: unknown) => { log(`[accounts] ${row.engine} mark not looked at · ${errorKind(failed)}`) })
      }
      if (!was) return
      const moved = was.state.show === 'moved'
      if (moved && error) {
        void firstTurn(row, was).catch((failed: unknown) => { log(`[accounts] ${row.engine} turn not read · ${errorKind(failed)}`) })
      } else if (was.awaits) was.awaits = false
      else if (moved || !error) show({ agentId: row.agentId, by: was.by }, null)
    },
    dismiss(agentId, stopId) {
      const was = states.get(agentId)
      if (!was || jobs.has(agentId) || was.state.stop !== stopId || stopId === undefined && was.state.show !== 'refused') return false
      if (was.state.why === 'login_expired' && was.state.to) {
        putOff.delete(agentId)
        putOff.set(agentId, was.state.to)
        if (putOff.size > STATES_MAX) putOff.delete(putOff.keys().next().value!)
      }
      show({ agentId, by: was.by }, null)
      return true
    },
    dismissLeft(agentId) {
      const was = states.get(agentId)
      if (was?.state.show !== 'moved' || !was.state.survivors && !was.state.messageLost && !was.state.commandNotRun) return false
      const { survivors: _, messageLost: __, commandNotRun: ___, ...state } = was.state
      was.state = state
      deps.changed(agentId)
      return true
    },
    state: (agentId) => states.get(agentId)?.state ?? null,
    by: (agentId) => states.get(agentId)?.by ?? null,
    waits(agentId) {
      const job = jobs.get(agentId)
      return !job || job.goes || job.closing ? null : job.parked ? 'turn' : 'queue'
    },
  }
}

/** Where Codex's rollout [path], of the folder [from], is in the folder [to]: the same place below `sessions` or
 *  `archived_sessions`. Its path names the home it was written in, which can be the link's or System default's. */
export function codexPlace(path: string, from: string, to: string): string {
  if (within(from, path)) return join(to, relative(from, path))
  const [, folder, rest] = /[\\/](sessions|archived_sessions)[\\/]((?:\d{4}[\\/]\d\d[\\/]\d\d[\\/])?[^\\/]+)$/.exec(path) ?? []
  return folder ? join(to, folder, rest!) : join(to, basename(path))
}
