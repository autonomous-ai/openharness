/**
 * The switch that a tool asks for: `accounts_switch { agentId, label, by, self?, now? }` (docs/plans/2026-12-18-account-switch-design.md,
 * "Agents check quota and switch"). The label is looked up here, on the agent's own computer, so that no tool needs an account's
 * id, and an answer holds labels and codes alone: what was typed is in none, nor in a line of the log.
 *
 * What can be refused is refused first, with nothing queued and nothing counted. What isn't goes on as a tap's does
 * (switcher.ts), and its end is told by what the agent's row says then. Nobody is held here for longer than the core waits for a
 * service: `harness wait` is for that.
 *
 * The start that a tool asks for by a label, `accounts_list { labels: true, engine, start, by? }`, is looked up and judged the same
 * way (`start` below), `by` as `answer` takes it; one without it, from an older CLI, is the person's. Its answer alone holds a folder,
 * for that computer's own `agent_create`: no tool prints it.
 *
 * `by` is the client's own word. It decides who goes first, whether the switch counts for `heldUntil` and whether a paused account
 * is refused, and allows nothing: one that says `tap` can do what the person at that terminal can.
 */
import type { AgentView } from '../core/api.js'
import { accountOf } from './choices.js'
import type { CoreDoor } from './coreDoor.js'
import { byLabel, labelOf } from './labels.js'
import { isName } from './shared.js'
import type { AccountStore, DefaultsDeps } from './store.js'
import { HOLD_MS, inTime, type createSwitcher } from './switcher.js'
import type { Account, AccountEngine, AccountState, Identity, SwitchWhy } from './types.js'

export interface AskByLabelDeps extends DefaultsDeps {
  store: Pick<AccountStore, 'look' | 'list'>
  switcher: Pick<ReturnType<typeof createSwitcher>, 'meets' | 'hurry' | 'heldUntil' | 'check' | 'takesNew' | 'ask' | 'state'>
  door: Pick<CoreDoor, 'look'>
  /** How many background commands the agent of [row] runs now: those a Now stops, as the one who asked for it was told. Null: they can't be counted. */
  commands(row: AgentView): Promise<number | null>
  rows(): Promise<readonly AgentView[]>
  /** Who was signed in when last read. Asks nobody. */
  identity(id: string): Identity
  /** Asks the engine, and what it says is in `identity` from then on. */
  readNow(account: Account): Promise<Identity>
  /** Whether the core can bring an agent back on another account. */
  canMove(): Promise<boolean>
  now(): number
}

/** How long an answer is held for the end of its switch: the core gives up on it after 30 s (core/serviceLinks.ts). */
const HELD_MS = 25_000
const MINUTE_MS = 60_000

type Answer = Record<string, unknown>
/** `stopsWork`: a person's Now, at a place that says that all it runs stops (#6398). */
interface Asked { agentId: string; label: string; by: 'agent' | 'tap'; self: boolean; now: boolean; stopsWork?: true }
/** What a Now couldn't keep, or end (`AccountState`). */
type Left = Partial<Pick<AccountState, 'survivors' | 'messageLost' | 'commandNotRun'>>
const leftOf = ({ survivors, messageLost, commandNotRun }: Left): Left =>
  ({ ...(survivors ? { survivors } : {}), ...(messageLost ? { messageLost } : {}), ...(commandNotRun ? { commandNotRun } : {}) })
interface Way { to: Account; from: Account | undefined }
/** A switch of the agent of [row] that is under way, for this ask or one before it. */
interface Going extends Way { row: AgentView }

const labelled = ({ to, from }: Way): Answer => ({ account: labelOf(to), ...(from ? { from: labelOf(from) } : {}) })

export function createAskByLabel({ store, switcher, door, commands, rows, identity, readNow, canMove, now, ...defaults }: AskByLabelDeps): {
  /** It never waits longer than HELD_MS, nor past [closed], when the connection that asked is gone. */
  answer(payload: Record<string, unknown>, closed?: AbortSignal): Promise<Answer>
  /** The folder of the account a new agent is to start on, as it is read now, or why it can't: never another account, nor System
   *  default in its place. `account` is its label, and System default has no folder. It waits no longer than `answer` does. */
  start(payload: Record<string, unknown>, closed?: AbortSignal): Promise<Answer>
  /** That agent's `state` is another. */
  changed(agentId: string): void
} {
  /** Those that are held until their agent's row says how it ended. */
  const held = new Set<(agentId: string) => void>()
  /** The last ask of each agent, until it is refused or queued. */
  const last = new Map<string, Promise<unknown>>()

  /** One after another for an agent, so that the same ask twice finds the first one under way, and two that go there and back
   *  find the first one counted. */
  function inTurn<T>(agentId: string, work: () => Promise<T>): Promise<T> {
    const mine = (last.get(agentId) ?? Promise.resolve()).then(work)
    const over = mine.then(() => {}, () => {}).then(() => { if (last.get(agentId) === over) last.delete(agentId) })
    last.set(agentId, over)
    return mine
  }

  /** The account of [engine] that is called [label], or why none is. */
  async function meant(engine: AccountEngine, label: string): Promise<Account | { error: 'UNKNOWN_ACCOUNT' | 'SAME_LABEL' }> {
    await store.look()
    const accounts = store.list(engine)
    // Of an account's folders the one that is signed in is meant, and since the service started nobody may have asked which is.
    const isTwin = ({ id, key }: Account): boolean => key !== null && accounts.some((each) => each.id !== id && each.key === key)
    for (const each of accounts) if (identity(each.id).state === 'unknown' && isTwin(each)) await readNow(each)
    const to = byLabel(accounts, label, ({ id }) => identity(id).state === 'in')
    return to === 'none' ? { error: 'UNKNOWN_ACCOUNT' } : to === 'several' ? { error: 'SAME_LABEL' } : to
  }

  /** Refuses it, or has it [going]. It isn't asked for any more once [signal] is over. */
  async function ask({ agentId, label, by, self, now: hurried, stopsWork }: Asked, going: (its: Going) => void, signal: AbortSignal): Promise<Answer | null> {
    // One that is being restarted just then doesn't run.
    const row = (await rows()).find((each) => each.agentId === agentId && (each.active || switcher.state(agentId)?.show === 'moving'))
    if (!row) return { error: 'NOT_FOUND' }
    if (row.guest) return { error: 'NOT_YOURS' }
    const { engine } = row
    if (engine !== 'claude' && engine !== 'codex' || row.grid || row.gateway) return { error: 'NO_ACCOUNTS' }
    const to = await meant(engine, label)
    if ('error' in to) return to
    const accounts = store.list(engine)
    // `--now` is the consent to stop the commands that run as it is asked: one that starts later stops nothing.
    const count = hurried ? await commands(row) : 0, mayEnd = count ?? 0
    const want = { to, by, self, named: true, mayEnd, ...(hurried ? { now: true } : {}), ...(stopsWork ? { stopsWork } : {}) }, met = switcher.meets(agentId, want)
    // One that is being restarted is on neither of the two: its row says which it left. Where nobody can tell, the check says so.
    const left = met && switcher.state(agentId)?.from
    const from = accounts.find(({ id }) => id === left) ?? await accountOf(row, accounts, defaults).catch(() => null) ?? undefined
    const its = { to, from, row }, both = labelled(its)
    // No agent ends another's commands, nor any it can't count: only the person can (#6398).
    if (hurried && by === 'agent' && count !== 0) return refusal(its, 'commands', { commands: count ?? undefined })
    if (met === 'same') {
      if (hurried) await switcher.hurry(agentId, mayEnd, stopsWork)
      going(its)
      return null
    }
    if (met) return { error: met, ...both }
    if ((from && await readNow(from))?.state === 'apiKey') return { error: 'NO_ACCOUNTS' }
    // The one it is on is its folder: another of the same sign-in is somewhere to go, so its own can be removed (#5893).
    if (from?.id === to.id) return { state: 'already', account: labelOf(to) }
    if (!await canMove()) return { error: 'UNSUPPORTED', ...both }
    const until = by === 'agent' ? await switcher.heldUntil(row) : null
    if (until !== null) {
      const left = until - now()
      return { error: 'TOO_SOON', ...both, minutes: Math.ceil(left / MINUTE_MS), ago: Math.floor((HOLD_MS - left) / MINUTE_MS) }
    }
    const no = await switcher.check(row, to, mayEnd, by, stopsWork)
    if (no) return refusal(its, no.why, { resetsAt: no.until, commands: no.commands })
    // The queue may be busy with another agent, so it is asked here whether this one waits.
    const doing = self ? 'working' : (await door.look(row)).state, waits = doing === 'working' || doing === 'asks'
    if (signal.aborted) return null
    const taken = switcher.ask({ row, stop: null, ...want })
    if ('error' in taken) return { ...taken, ...both }
    going(its)
    return waits && !hurried ? { state: 'waiting', ...both, ...(doing === 'asks' ? { asks: true } : {}) } : null
  }

  function refusal(its: Way, why: SwitchWhy, { resetsAt, commands, back, ...left }: Left & { resetsAt?: number; commands?: number; back?: true }): Answer {
    return {
      error: why.toUpperCase(), ...labelled(its),
      ...(resetsAt === undefined ? {} : { resetsAt }), ...(commands ? { commands } : {}), ...(back ? { back } : {}),
      ...leftOf(left),
    }
  }

  /** What the agent's row says of that switch. Null: it is on its way. */
  function said(agentId: string, its: Going): Answer | null {
    const state = switcher.state(agentId), both = labelled(its)
    // The person cancelled it, or closed the agent, or it is in another conversation.
    if (!state) return { error: 'CANCELLED', ...both }
    // The person sent it elsewhere meanwhile.
    if (state.to !== its.to.id) return { error: 'ALREADY', ...both }
    if (state.show === 'refused') return refusal(its, state.why!, state)
    if (state.show === 'moving') return null
    if (state.show === 'waiting') return { state: 'waiting', ...both }
    const { stoppedTurn, commands: stopped } = state
    return { state: 'done', ...both, ...(stoppedTurn ? { stoppedTurn } : {}), ...(stopped ? { commands: stopped } : {}), ...leftOf(state) }
  }

  /** The first that the agent's row says of that switch but that it is on its way. Null: not before the end of [signal]. */
  function heard(agentId: string, its: Going, signal: AbortSignal): Promise<Answer | null> {
    return new Promise((resolve) => {
      const hear = (changed: string): void => {
        const answer = changed === agentId ? said(agentId, its) : null
        if (answer) over(answer)
      }
      const stop = (): void => { over(null) }
      const over = (answer: Answer | null): void => {
        held.delete(hear)
        signal.removeEventListener('abort', stop)
        resolve(answer)
      }
      held.add(hear)
      signal.addEventListener('abort', stop)
      hear(agentId)
    })
  }

  /** [answer], and of one that waits whether its agent asks the person now (#6023). One that can't be looked at isn't known to. */
  async function asking(answer: Answer | null, { row }: Going): Promise<Answer | null> {
    const asks = answer?.state === 'waiting' && await door.look(row).then(({ state }) => state === 'asks', () => false)
    return asks ? { ...answer, asks } : answer
  }

  return {
    async answer({ agentId, label, by, self = false, now: hurried = false, stopsWork, to, stop, action, mayEnd }, closed) {
      if (stopsWork !== undefined && (stopsWork !== true || hurried !== true)) return INVALID
      if (typeof agentId !== 'string' || !agentId || typeof label !== 'string' || typeof self !== 'boolean' || typeof hurried !== 'boolean') return INVALID
      // Only an agent asks for itself. The others are of a person's tap, by an account's id.
      if (by !== 'agent' && (by !== 'tap' || self) || [to, stop, action, mayEnd].some((each) => each !== undefined)) return INVALID
      // An agent's own switch happens when its turn ends: it would stop the turn that asked for it.
      if (hurried && self) return { error: 'NOW_ON_SELF' }
      if (!canBeLabel(label)) return { error: 'UNKNOWN_ACCOUNT' }
      // Set as it is queued: the time can be over, or the connection closed, at that very moment.
      let its = null as Going | null
      // What its row said, for when the time is over as its agent is still looked at.
      let told = null as Answer | null
      const answer = await inTime(HELD_MS, async (signal) =>
        await inTurn(agentId, () => ask({ agentId, label, by, self, now: hurried, ...(stopsWork && by === 'tap' ? { stopsWork: true as const } : {}) }, (going) => { its = going }, signal))
          ?? (its && !signal.aborted ? asking(told = await heard(agentId, its, signal), its) : null), closed)
      return answer ?? told ?? (its ? { state: 'moving', ...labelled(its) } : { error: 'BUSY' })
    },
    async start({ engine, start: label, by = 'tap' }, closed) {
      if (engine !== 'claude' && engine !== 'codex' || typeof label !== 'string' || by !== 'agent' && by !== 'tap') return INVALID
      if (!canBeLabel(label)) return { error: 'UNKNOWN_ACCOUNT' }
      return await inTime(HELD_MS, async (): Promise<Answer> => {
        const to = await meant(engine, label)
        if ('error' in to) return to
        const no = await switcher.takesNew(to, by)
        if (no) return refusal({ to, from: undefined }, no.why, { resetsAt: no.until })
        return { labels: true, account: labelOf(to), ...(to.home === null ? {} : { [engine === 'claude' ? 'claudeHome' : 'codexHome']: to.home }) }
      }, closed) ?? { error: 'BUSY' }
    },
    changed(agentId) { for (const hear of [...held]) hear(agentId) },
  }
}

const INVALID = { error: 'INVALID_REQUEST' }
const canBeLabel = (typed: string): boolean => isName(typed.trim()) && !/\p{Cc}/u.test(typed) && !typed.includes('@')

/** Why it stays, as far as that is said to an agent: [to] is the label of where it was to go. None where it has unsent text,
 *  which nothing is typed behind, nor where it isn't known to stand where it was. */
const REASONS: Partial<Record<SwitchWhy, (to: string) => string>> = {
  no_room: (to) => `${to} is at its limit`,
  signed_out: (to) => `${to} is signed out`,
  went_back: (to) => `${to} did not start`,
  commands: () => 'background commands would stop',
  other_copy: (to) => `${to} already has another copy of this conversation`,
  disk: () => 'not enough disk space to switch',
  two_panes: () => 'this conversation is open in another pane',
  busy: (to) => `the switch to ${to} did not go through`,
  asks: () => 'a choice was open in this terminal',
  history_apart: (to) => `${to} keeps its own history`,
  not_ready: (to) => `the switch to ${to} couldn't be made just now`,
  paused: (to) => `${to} is paused`,
  // Said only of one back where it was, which Codex alone is (switcher.ts `refusedThere`, #5900).
  lab_refused: (to) => `Codex can't continue this conversation on ${to}`,
}

/** What an agent that ended its turn to be switched is told when it stays on [from], undefined where it is on none of the
 *  accounts (#6416). Null: nothing. */
export function stillOn(from: Account | undefined, to: Account | undefined, why: SwitchWhy): string | null {
  const reason = REASONS[why]?.(to ? labelOf(to) : 'that account')
  return reason === undefined ? null : `${from ? `Still on ${labelOf(from)}` : 'Not switched'}: ${reason}. Go on.`
}
