/**
 * The switch: an agent goes on under another account of its engine, in the same conversation
 * (docs/plans/2026-12-18-account-switch-design.md, "The switch"). One runs at a time on a computer. The conversation's files are
 * in the other account's folder before anything is closed, and the core closes the agent only as it was copied.
 *
 * Each step is on the disk before it is made, so a service that starts again knows how far it got. What isn't known is never
 * taken for a yes: an account whose folder doesn't answer is none to go to, and an agent whose own can't be told stays.
 */
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import type { AgentView } from '../core/api.js'
import { launchCodexHome, launchHomeOf } from '../lib/engineHomes.js'
import { errorKind } from '../lib/log.js'
import { within } from '../lib/pathContainment.js'
import { answered } from './answered.js'
import { claudeFiles } from './claudeFiles.js'
import { codexFiles } from './codexFiles.js'
import { copySession } from './copy.js'
import type { CoreDoor } from './coreDoor.js'
import { newest, nextAccount, type Candidate } from './rules.js'
import { prepareSetup } from './setup.js'
import { isOne, see, type AccountStore } from './store.js'
import type {
  Account, AccountEngine, AccountState, Cooldown, Identity, Stop, SwitchBy, SwitchEnd, SwitchRecord, SwitchWhy, UsageWindow,
} from './types.js'

export interface Look { state: 'idle' | 'working' | 'asks' | 'draft' | 'unknown'; dialog: string | null; commands: number }
export type Restarted =
  | { ran: 'new' | 'old'; sessionId: string | null } | { ran: 'none' }
  | { refused: 'working' | 'asks' | 'draft' | 'commands' | 'changed' | 'unsupported' | 'other' }

/** What the switch asks of the daemon (coreDoor.ts). */
export interface SwitchDoor extends Pick<CoreDoor, 'usage'> {
  look(row: AgentView): Promise<Look>
  settled(row: AgentView, signal: AbortSignal): Promise<Look>
  closeLimitMenu(row: AgentView): Promise<boolean>
  restart(ask: { row: AgentView; sessionId: string; home: string | null; bytes: number; commandsMayEnd: boolean
    creationId: string }): Promise<Restarted>
  say(agentId: string, text: string, inputId: string): Promise<'taken' | 'rejected' | 'unsure'>
  queued(agentId: string): Promise<boolean>
}

export interface SwitchDeps {
  store: AccountStore
  door: SwitchDoor
  identities: { read(account: Account, fresh?: boolean): Promise<Identity> }
  /** The agents that run, as the core has them now. Rejects when it can't be asked. */
  live(): Promise<readonly AgentView[]>
  /** The last reading of an account, from whichever computer. Null: none. */
  reading(engine: AccountEngine, key: string): readonly UsageWindow[] | null
  /** Limits that were met on the way, for the other computers. */
  cooled(entries: readonly Cooldown[]): void
  dataDir: string
  /** What a session launches with: System default is the folder it names. */
  env(): Promise<NodeJS.ProcessEnv>
  now(): number
  log(line: string): void
  /** That agent's `state` is another. */
  changed(agentId: string): void
  ended(engine: AccountEngine, by: SwitchBy, end: SwitchEnd): void
}

const MESSAGE = 'Continue where you left off. Use the same models as before, subagents too.'
/** How long an agent that stands at its limit is waited for, as its menu closes or its own hooks end. */
const SETTLE_MS = 30_000
/** How long the reading of an account is waited for. Without it the last one decides. */
const USAGE_MS = 5_000
/** How long Claude Code has to show its account screen once it was sent a message. */
const SCREEN_MS = 5_000

const codeOf = (error: unknown): string => String((error as NodeJS.ErrnoException).code)
const WHY = new Map<string, SwitchWhy>([['ENOSPC', 'disk'], ['EDQUOT', 'disk']])
/** How a switch that ended for [why] counts. */
const endFor = (why: SwitchWhy): SwitchEnd => why === 'went_back' ? 'went_back' : 'refused'

/** How a switch ended, and what the agent's row says then. Thrown, as it can end at each step. */
class Over extends Error {
  constructor(readonly end: SwitchEnd, readonly state: AccountState | null) { super(end) }
}

interface Job {
  row: AgentView
  stop: Stop | null
  record: SwitchRecord
  finish(end: SwitchEnd): void
}

const defaultFolder = (engine: AccountEngine, launch: NodeJS.ProcessEnv): string => engine === 'codex' ? launchCodexHome(null, launch)
  : launchHomeOf({ variable: 'CLAUDE_CONFIG_DIR', otherwise: { folder: '.claude' } }, null, launch)
const folderOf = ({ engine, home }: Account, launch: NodeJS.ProcessEnv): string => home ?? defaultFolder(engine, launch)

/** The one of [accounts] whose folder the agent of [row] runs in. An engine started by hand may have no home in its row:
 *  then its conversation says it. Null: none of them, or it can't be told, as with a folder that doesn't answer. That is never
 *  System default. */
export async function accountOf(row: AgentView, accounts: readonly Account[], launch: NodeJS.ProcessEnv): Promise<Account | null> {
  const home = row.engine === 'codex' ? row.codexHome : row.claudeHome, { transcriptPath } = row
  const only = (found: Account[]): Account | null => found.length === 1 ? found[0] : null
  if (!home) return only(accounts.filter((account) => transcriptPath && within(folderOf(account, launch), transcriptPath)))
  const own = accounts.filter((account) => folderOf(account, launch) === home)
  if (own.length) return only(own)
  const seen = await see(home)
  if (!seen) return null
  const each = await Promise.all(accounts.map((account) => see(folderOf(account, launch)).catch(() => null)))
  return only(accounts.filter((_, i) => each[i] && isOne(each[i], seen)))
}

/** What [ask] answers within [ms], else null. Nothing of it is left then: it is told by the signal. */
async function inTime<T>(ms: number, ask: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const over = new AbortController()
  const timer = setTimeout(() => { over.abort() }, ms)
  const late = new Promise<null>((resolve) => { over.signal.addEventListener('abort', () => { resolve(null) }, { once: true }) })
  try { return await Promise.race([late, ask(over.signal)]) } finally {
    clearTimeout(timer)
    over.abort()
  }
}

export function createSwitcher(deps: SwitchDeps): {
  ask(want: { row: AgentView; stop: Stop | null; to: Account | null; by: SwitchBy; mayEnd: boolean; named?: boolean; self?: boolean }):
    { state: 'waiting' | 'moving'; ended: Promise<SwitchEnd> } | { error: 'ALREADY' }
  state(agentId: string): AccountState | null
} {
  const { store, door, identities, now, log } = deps
  const queue: Job[] = []
  const states = new Map<string, AccountState>()
  let running = false

  function show(agentId: string, state: AccountState | null): void {
    if (state) states.set(agentId, state)
    else states.delete(agentId)
    deps.changed(agentId)
  }
  /** `to` is the same as `from` until one is chosen. */
  const shown = ({ record: { stop, from, to } }: Job, show: AccountState['show'], more: Partial<AccountState> = {}): AccountState =>
    ({ show, ...(stop === null ? {} : { stop }), ...(from ? { from } : {}), ...(to && to !== from ? { to } : {}), ...more })
  const refused = (job: Job, why: SwitchWhy, more: Partial<AccountState> = {}): Over =>
    new Over(endFor(why), shown(job, 'refused', { why, ...more }))

  async function pump(): Promise<void> {
    if (running) return
    running = true
    for (let job; (job = queue.shift());) await run(job)
    running = false
  }

  async function run(job: Job): Promise<void> {
    const { agentId, engine, by } = job.record
    const { end, state } = await move(job).catch((error: unknown) => error instanceof Over ? error : failed(job, error))
    show(agentId, state)
    log(`[accounts] ${engine} switch · ${by} · ${end}${state?.why ? ` · ${state.why}` : ''}`)
    await store.endSwitch(agentId).catch((error: unknown) => { log(`[accounts] switch not ended · ${errorKind(error)}`) })
    deps.ended(engine, by, end)
    job.finish(end)
  }

  function failed(job: Job, error: unknown): Over {
    log(`[accounts] ${job.record.engine} switch failed at ${job.record.step} · ${errorKind(error)}`)
    return refused(job, WHY.get(codeOf(error)) ?? 'went_back')
  }

  /** The step [job] makes next, on the disk before it is made. */
  async function save(job: Job, step: SwitchRecord['step'], more: Partial<SwitchRecord> = {}): Promise<void> {
    const record = { ...job.record, ...more, step }
    await store.saveSwitch(record)
    job.record = record
  }

  async function move(job: Job): Promise<Over> {
    const { engine, agentId } = job.record
    const launch = await deps.env()
    await store.look()
    const from = await accountOf(job.row, store.list(engine), launch)
    if (!from) throw refused(job, 'busy')
    job.record.from = from.id
    await save(job, 'waiting', { to: job.record.to || from.id })
    await isIdle(job)
    const to = await destination(job, from)
    if (to.home !== null) await prepareSetup(to, defaultFolder(engine, launch), { dataDir: deps.dataDir, env: launch })
    const row = await rowOf(agentId) ?? job.row
    await save(job, 'copying', { to: to.id })
    show(agentId, shown(job, 'moving'))
    const { sessionId, transcriptPath } = row
    const { size } = await answered(transcriptPath!, () => stat(transcriptPath!))
    const files = await (engine === 'codex' ? codexFiles : claudeFiles)(folderOf(from, launch), folderOf(to, launch), transcriptPath!, sessionId!)
    const copied = await copySession(files)
    if (!copied.ok || copied.bytes !== size) throw refused(job, 'went_back')
    await save(job, 'restarting', { creationId: randomUUID(), at: now() })
    const { mayEnd: commandsMayEnd, creationId } = job.record
    await door.restart({ row, sessionId: sessionId!, home: to.home, bytes: size, commandsMayEnd, creationId })
    const there = await rowOf(agentId) ?? row
    await door.look(there)
    await save(job, 'saying')
    if (job.stop) await store.handle(job.stop)
    if (job.record.by === 'tap') await store.pickFor(agentId, now())
    return tell(job, there)
  }

  const rowOf = async (agentId: string): Promise<AgentView | null> => (await deps.live()).find((row) => row.agentId === agentId) ?? null

  /** Waits until the agent is idle. Its unsent text is never thrown away, nor its background commands unless they may end. */
  async function isIdle(job: Job): Promise<void> {
    await door.closeLimitMenu(job.row)
    const look = await inTime(SETTLE_MS, (signal) => door.settled(job.row, signal))
    if (look?.state === 'draft') throw refused(job, 'draft')
    if (look?.state !== 'idle') throw refused(job, 'busy')
    if (look.commands && !job.record.mayEnd) throw refused(job, 'commands', { commands: look.commands })
  }

  async function destination(job: Job, from: Account): Promise<Account> {
    const { engine } = from
    const candidates = await Promise.all(store.list(engine).map(async (account): Promise<Candidate> => {
      const identity = await identities.read(account)
      return { account, identity, windows: identity.state === 'in' ? deps.reading(engine, identity.key) : null }
    }))
    const next = nextAccount({ key: from.key, model: job.row.model ?? null }, candidates, store.cooldowns(now()), now())
    if (!next.to) throw new Over('no_account', shown(job, 'none'))
    await afresh(next.to)
    return next.to
  }

  /** [account] as it is now: who is signed in, and its usage. */
  async function afresh(account: Account): Promise<Candidate> {
    const { engine, id } = account
    const identity = await identities.read(account, true)
    if (identity.state !== 'in') return { account, identity, windows: null }
    const last = deps.reading(engine, identity.key), read = await inTime(USAGE_MS, () => door.usage(engine, id))
    return { account, identity, windows: read?.key === identity.key ? newest([last ?? [], read.windows]) : last }
  }

  /** The agent is there. What the limit cut off goes on, once. */
  async function tell(job: Job, row: AgentView): Promise<Over> {
    const { agentId, inputId, stop, self } = job.record
    if (stop === null && !self) return new Over('done', shown(job, 'moved'))
    await door.queued(agentId)
    await save(job, 'saying', { said: true })
    await door.say(agentId, MESSAGE, inputId)
    await inTime(SCREEN_MS, (signal) => door.settled(row, signal))
    return new Over('done', shown(job, 'moved'))
  }

  return {
    ask({ row, stop, to, by, mayEnd, named = false, self = false }) {
      const { agentId } = row, engine = row.engine as AccountEngine
      const ended = new Promise<SwitchEnd>((finish) => {
        queue.push({ row, stop, finish, record: {
          agentId, engine, stop: stop?.id ?? null, from: '', to: to?.id ?? '', by, named, self, mayEnd, step: 'waiting', said: false,
          creationId: randomUUID(), inputId: `program:${randomUUID()}`, at: now(),
        } })
      })
      show(agentId, shown(queue.at(-1)!, 'moving'))
      void pump()
      return { state: 'moving', ended }
    },
    state: (agentId) => states.get(agentId) ?? null,
  }
}
