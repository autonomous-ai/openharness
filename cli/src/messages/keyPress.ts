/**
 * The target's computer: a key command from a harness that leads a tab of the account, into one here that leads none
 * (docs/plans/2026-12-10-account-agent-messages-design.md, section 6; docs/plans/2026-12-08-leader-sends-keys-design.md,
 * "The leader check, on the receiving computer"). Everything is judged here, on the computer that holds the target's
 * pane, from its own Agent Messages directory read fresh and the relay's record of the computer that asked: the request's
 * word (the computer it names, an account, a leader it says it is) decides nothing. Then the keys go through this
 * computer's own local API as its owner's tool (`agent_keys`, core/input.ts), which presses them in the pane under its
 * write lock and the control lease.
 */
import { AgentClientError, type Daemon, openDaemon, type Where } from '../agentClient/daemon.js'
import { accountScope, accountTabsOf, type Directory, inAccount, keysTab, leads, type Member } from './directory.js'
import { type LogTab, logTabsFor } from './logTabs.js'
import { MessageError } from './model.js'
import { KEYS_TIMES, KeyRate, keysLogLine, keysRefusal, terminalKey, type KeyPressRequest, type KeyPressResult,
  type KeysCode, type KeysEntry } from './keys.js'

/** The core's key door (`agent_keys`): these keys, by their terminal names, in the agent's pane while it still runs
 *  `engine`, pressed only if the door is reached by `deadlineMs` (epoch ms). */
export type KeyDoor = (agentId: string, keys: string[], by: { engine: string; deadlineMs: number }) => Promise<Record<string, unknown>>

/** How many refusals kept out of the history (judged before a command's tab is known, or over its sender's rate) are
 *  kept, for the same command arriving again: a relay's late copy comes within seconds, so the last ones are enough. */
export const REFUSALS_KEPT = 200

/** How old the last good read of the tabs may be for a key command to be judged on it. A failed read keeps the last
 *  answer, which could name a leader the tab setting has since changed by any length of time (security review,
 *  2026-12-10); a minute is the most a press trusts. */
export const DIRECTORY_STALE_MS = 60_000

/** Said for a command under an id this computer keeps for another: answered as the same command, it would tell another
 *  sender what became of that one. */
export const ID_TAKEN = 'that message id is another message\'s'

export interface KeyPressDeps {
  self(): string
  /** Agent Messages are on here. */
  on(): boolean
  /** The directory, fresh within 2 s (`MessageDirectory.refresh`); a read that failed keeps the last one, null when
   *  none was ever read. */
  refresh(): Promise<Directory | null>
  /** When that directory was last read well (`MessageDirectory.lastRead`). */
  lastRead(): number
  /** One of this account's machines, as the directory just read lists them. */
  ownMachine(machineId: string): boolean
  /** The harness under that id here: registered, active, its terminal here. */
  live(agentId: string): { engine: string } | null
  /** Whether a harness's computer keeps it out of the account, or may: this computer's by its session's `guest`; another
   *  of the account's as its last answer to `who` marked it (started for a guest, or working in another account's tab),
   *  or while no answer of it named the harness (service.ts `heard`). Not the account's: no leader of the account presses
   *  keys in it, and it leads no tab of the account whatever a tab setting names. */
  outside(member: Member): boolean
  /** Whether a computer judges by the account's rules: this one, or another whose last answer to `who` carried the
   *  account mark (service.ts `scopes`). */
  accountRules(machineId: string): boolean
  /** Asks the sender's computer for its harnesses' names and marks, as `harness send` asks, at most once a minute
   *  a computer (service.ts `learnNames`); nothing for one here. */
  learn(member: Member): Promise<unknown>
  /** `agent_keys`' answer. */
  door: KeyDoor
  /** Whether the command's id is one this computer keeps for anything else: a message, or another sender's command. */
  taken(request: KeyPressRequest): boolean
  /** What became of a command already pressed here, by its id. */
  recorded(id: string): KeyPressResult | null
  record(entry: KeysEntry, result: KeyPressResult, reason?: string): void
  log(line: string): void
  now(): number
  /** This computer's name as the person knows it: the one to update when its daemon has no key door. */
  computer(): string
  /** A harness of the account's name and its computer's, as this computer names them (service.ts `namesOf`,
   *  `machineName`): a key entry shows its sender and its target so, never as its request says. */
  named(member: Member): { name: string; machine: string }
}

/**
 * The door's answer (core/input.ts `agent_keys`: `{ ok: true, pressed }`, or `{ ok: false, code, pressed, key?,
 * possibly? }`) as the sender reads it. A key that went in, or may have (`possibly`), makes any failure unconfirmed:
 * told the keys were not taken, the leader would press them again, and they could answer the dialog that came next.
 */
function doorResult(answer: Record<string, unknown>): KeyPressResult {
  if (answer.ok === true) return { state: 'sent' }
  if ((typeof answer.pressed === 'number' && answer.pressed > 0) || answer.possibly === true) return { error: 'UNCONFIRMED' }
  switch (answer.code) {
    case 'UNSUPPORTED': return { error: 'TOO_OLD' }
    case 'AGENT_NOT_FOUND': return { error: 'NOT_RUNNING' }
    case 'AGENT_CHANGED': return { error: 'CHANGED' }
    case 'PANE_BUSY': return { error: 'PANE_BUSY' }
    default: return { error: 'KEY_NOT_TAKEN' }
  }
}

/**
 * `asker` is the relay's record of the computer that asked (`Asker.machine.machineId`; '' when the relay named none),
 * this computer's own id for a command from a pane here.
 */
export function createKeyPress(deps: KeyPressDeps): (request: KeyPressRequest, asker: string) => Promise<KeyPressResult> {
  /** Commands being judged or pressed, by id, with their sender: the same command arriving again meanwhile (a relay ask
   *  retried after a lost answer) waits for the first. Each leaves as it settles; what it became is then the history's
   *  (`recorded`), or for one refused before its tab was known or over its sender's rate, `refused`'s, the last
   *  REFUSALS_KEPT of them. */
  const pressing = new Map<string, { sender: string; result: Promise<KeyPressResult> }>()
  const refused = new Map<string, { sender: string; result: KeyPressResult }>()
  /** Each sender's keys pressed here in the last minute: the sending computer keeps it to 60, and so does this one, so a
   *  computer of the account that does not (one changed, or from before its rate) presses no more here (security
   *  review, 2026-12-11). Taken only for a leader of the account's tabs, which the backend caps at 24, and pruned to the
   *  last minute at each use: no sender that went quiet stays. */
  const rate = new KeyRate()
  /** Each sender's keys of the commands refused here and kept in the history, in the last minute, as many as it may
   *  press and apart from them: a sender that leads no tab, or a leader into another, fills the history no faster than
   *  a leader presses keys (security review, 2026-12-11). Past them, or past its rate, a command is refused as over the
   *  rate and kept only with the refusals judged before a tab was known. */
  const refusals = new KeyRate()
  const senderOf = (request: KeyPressRequest): string => `${request.from.machineId}/${request.from.agentId}`
  /** Logged here for a command from another computer: this computer's own leader's is logged once, where it was sent
   *  (keySend.ts). */
  const logged = (asker: string, keys: KeyPressRequest['keys'], result: KeyPressResult): void => {
    if (asker !== deps.self()) deps.log(keysLogLine('pressed', keys, 'state' in result ? 'ok' : result.error))
  }

  async function press(request: KeyPressRequest, asker: string): Promise<KeyPressResult> {
    const { id, keys } = request
    // The sender and the target by their computer and agent id: the entry gives each this computer's names (`named`,
    // once the tabs are read), and the sender its request's engine; an account it names is its own word, as only the
    // person's own harnesses get this far.
    const from: Member = { machineId: request.from.machineId, agentId: request.from.agentId }
    const to: Member = { machineId: request.to.machineId, agentId: request.to.agentId }
    const at = deps.now()
    // One deadline from arrival: the leader's computer waits for this answer `KEYS_TIMES.ask`, and the tabs read from
    // the backend can take longer than that.
    const deadlineMs = at + KEYS_TIMES.press
    let tabId: string | null = null
    let tabs: LogTab[] = []
    const sender = senderOf(request)
    // Recorded in the history once its tab is known, but for a command over its sender's rate (`kept`).
    const done = (result: KeyPressResult, kept = true): KeyPressResult => {
      logged(asker, keys, result)
      if (tabId && kept) {
        const named = { ...from, ...deps.named(from), engine: request.from.engine }
        const target = { ...to, name: deps.named(to).name }
        const entry: KeysEntry = { id, tabId, from: named, to: target, keys, at, ...(tabs.length ? { tabs } : {}) }
        if ('state' in result) deps.record(entry, result)
        else deps.record(entry, result, keysRefusal(result.error, { name: target.name, computer: deps.computer() }))
      } else {
        refused.set(id, { sender, result })
        if (refused.size > REFUSALS_KEPT) refused.delete(refused.keys().next().value!)
      }
      return result
    }
    const refuse = (error: KeysCode): KeyPressResult => done({ error })
    const overRate = (): KeyPressResult => done({ error: 'RATE_LIMITED' }, false)
    /** A refusal for the history takes the sender's refusals of the minute first. */
    const judged = (error: KeysCode): KeyPressResult => {
      if (!tabId) return refuse(error)
      if (refusals.wait(sender, keys.length, at) > 0) return overRate()
      refusals.take(sender, keys.length, at)
      return refuse(error)
    }

    if (to.machineId !== deps.self()) return refuse('NOT_YOURS')
    if (!deps.on()) return refuse('TEAMMATE_OFF')
    // Its computer is asked whether it keeps the sender out of the account beside the read of the tabs: nothing else here
    // may have asked it, and a sender it has not answered for leads nothing (security review, 2026-12-11).
    const [directory] = await Promise.all([deps.refresh(), deps.learn(from)])
    if (!directory || deps.now() - deps.lastRead() > DIRECTORY_STALE_MS) return refuse('DIRECTORY_UNAVAILABLE')
    // Only the account's own tabs, as just read, decide who leads and whose a harness is: another account's tab, or a
    // pane its roster lists in one of the account's, never makes a leader (the PM's condition, 2026-12-10), and a
    // harness of the account working in another account's tab is not the account's to press keys in, nor is one its
    // computer started for a guest, this one or another that said so or has not said. A sender on a computer the
    // directory does not list leads none of them, so it is refused as no leader: its computer is the relay's record. The
    // machines are this read's: one paired a moment ago is in it, not in the one before.
    const own = (pane: Member): boolean => deps.ownMachine(pane.machineId) && !deps.outside(pane)
    const scope = accountScope(directory, own, deps.self())
    const tabsOf = (member: Member): string[] => accountTabsOf(scope, member).map((tab) => tab.id)
    // A sender in no tab of the account leaves the command's tab unknown: refused, and kept out of every tab's history.
    const primary = keysTab(scope, from, to)
    if (primary) {
      tabId = primary.id
      tabs = logTabsFor({ from, to: [to], here: (member) => member.machineId === deps.self(), primary: primary.id, tabsOf })
    }
    if (!leads(scope, from)) return judged('NOT_LEADER')
    // A computer that has not said it judges by the account's rules (an older one) marks none of its harnesses as a
    // guest's or as in another account's tab, so its leader may be either: it presses keys only in a tab it leads with
    // the target in it, as by that computer's own rule (security review, 2026-12-11).
    if (!deps.accountRules(from.machineId) && !leads(scope, from, to)) return judged('NOT_LEADER')
    // A stuck leader goes to the person: no leader presses keys in another, the PM, which leads its own tab, included.
    if (leads(scope, to)) return judged('LEADS_TAB')
    if (!inAccount(scope, to)) return judged('OTHER_ACCOUNT')
    const harness = deps.live(to.agentId)
    if (!harness) return judged('NOT_RUNNING')
    // The same harness is the same agent id running the same engine: a "Change agent" to another engine is another
    // harness, which the leader never saw; a restart of the same one is not.
    if (request.engine !== undefined && request.engine !== harness.engine) return judged('CHANGED')
    // Nothing pressed, and said as what made it late: the read of the tabs.
    if (deps.now() >= deadlineMs) return judged('DIRECTORY_UNAVAILABLE')
    if (rate.wait(sender, keys.length, at) > 0) return overRate()
    rate.take(sender, keys.length, at)
    let answer: Record<string, unknown>
    try {
      // The door checks the engine again, and the deadline, once the pane is its own.
      answer = await deps.door(to.agentId, keys.map(terminalKey), { engine: harness.engine, deadlineMs })
    } catch {
      return refuse('KEY_NOT_TAKEN')
    }
    return done(doorResult(answer))
  }

  return (request, asker) => {
    // The sending computer is the relay's record, never the request's word. One that names another is refused before
    // anything is answered of a command under its id, which would tell it what became of the real sender's, and keeps
    // nothing, so the real sender's command under that id is judged as if it had never come.
    if (!asker || asker !== request.from.machineId) {
      const result: KeyPressResult = { error: 'NOT_YOURS' }
      logged(asker, request.keys, result)
      return Promise.resolve(result)
    }
    // Answered as the same command, an id kept for anything else would tell what became of that one.
    if (deps.taken(request)) return Promise.reject(new MessageError('REFUSED', ID_TAKEN))
    const known = deps.recorded(request.id)
    if (known) return Promise.resolve(known)
    const before = pressing.get(request.id) ?? refused.get(request.id)
    if (before) {
      return before.sender === senderOf(request) ? Promise.resolve(before.result) : Promise.reject(new MessageError('REFUSED', ID_TAKEN))
    }
    const result = press(request, asker).finally(() => pressing.delete(request.id))
    pressing.set(request.id, { sender: senderOf(request), result })
    return result
  }
}

/** This computer's key door, through its local API as its owner's tool, as any other client reaches it. Answered as the
 *  door answers (`doorResult`): what kept the request from the door, the daemon's own refusal included, pressed nothing;
 *  a line that went quiet or closed after the request left may have come after a key went in. Waited for past its
 *  deadline only as long as pressing takes (`KEYS_TIMES.door`): the door presses nothing it reaches later. */
export function localDoor(where: Where, open: typeof openDaemon = openDaemon, now: () => number = Date.now): KeyDoor {
  return async (agentId, keys, { engine, deadlineMs }) => {
    let daemon: Daemon | null = null
    try {
      daemon = await open(where)
      const answer = await daemon.request('agent_keys', { agentId, keys, engine, deadlineMs }, deadlineMs + KEYS_TIMES.door - now())
      return answer.ok === undefined && typeof answer.error === 'string' ? { ok: false, code: answer.error, pressed: 0 } : answer
    } catch (error) {
      if (!(error instanceof AgentClientError)) throw error
      const lost = error.code === 'TIMEOUT' || error.code === 'DISCONNECTED'
      return { ok: false, code: error.code, pressed: 0, ...(lost ? { possibly: true } : {}) }
    } finally {
      daemon?.close()
    }
  }
}
