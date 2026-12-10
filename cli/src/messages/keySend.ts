/**
 * The leader's computer for `harness keys` (docs/plans/2026-12-08-leader-sends-keys-design.md,
 * docs/plans/2026-12-10-account-agent-messages-design.md section 6): it checks a key command whole, names the target over
 * the whole account as `harness send` does, keeps the sender to 60 keys a minute, and hands the command to the target's
 * computer, this one or another of the person's own over the paired relay. The target's computer judges the leader
 * (keyPress.ts); this one refuses early what it can tell itself, so a command is never pressed in part, a key outside
 * the list never leaves it, and a computer too old to judge it is never asked. Every command that reaches it, sent or
 * refused, is counted and logged once here: the receiving computer counts nothing, and the command line refuses a line
 * with no teammate or key before it.
 */
import type { AGENT_KEYS_REFUSALS, ProductUsageMetric } from '../lib/productUsageContract.js'
import type { RegisteredSession } from '../lib/registry.js'
import { ambiguousText } from './accountNames.js'
import type { Directory, Member } from './directory.js'
import {
  checkKeys, KEYS_TIMES, keysLogLine, keysRefusal, type KeyPressRequest, type KeyPressResult, KeyRate, type KeysCode, type KeysEntry,
  type RefusalSaid,
} from './keys.js'
import type { LogTab } from './logTabs.js'
import { MessageError, shown } from './model.js'
import { NotSentError, RefusedError } from './rpc.js'

/** A harness as `harness send` names it: `name` its one name (`api-1a2b`), `bare` its display name in lower case, which
 *  reaches it while no other harness has it; `known` when its engine is this computer's word or its machine's;
 *  `unheard`, one of the account's own whose computer has not told its names (accountNames.ts `matchNamed`). */
export interface Mate { member: Member; name: string; bare?: string; engine: string; known: boolean; unheard?: boolean }

export interface KeySendDeps {
  self(): string
  /** The pane's harness, as `harness send` finds it; null for a pane that is not one. */
  sender(pane: string): RegisteredSession | null
  on(): boolean
  offText: string
  refresh(): Promise<Directory | null>
  /** The account's harnesses and the sender's shared-tab teammates, named by their machines and told apart, and the
   *  sender's own name, which the teammate's history and its `⌨` mark show: from one map of names for the command,
   *  whose machines are waited for only as `name` needs them (service.ts `namedFor`). */
  mates(me: Member, name: string): Promise<{ mates: Mate[]; myName: string }>
  /** `harness send`'s name matching (accountNames.ts `matchNamed`). */
  match(name: string, mates: Mate[]): Mate[]
  /** The command's tab and the tabs it is logged under here (logTabs.ts `logTabsFor`); else why it has none: NOT_LEADER
   *  for a sender in none of the account's tabs, which leads none of them, THEIR_TAB for an own harness working in another
   *  account's tab, whose leader is that account's to name. */
  logTabs(me: Member, mate: Member): { tabId: string; tabs: LogTab[] } | 'NOT_LEADER' | 'THEIR_TAB'
  /** What the target computer's last `who` answer said: the account mark, none, or no answer. */
  scope(machineId: string): 'account' | 'old' | 'unknown'
  /** Whether a harness leads one of the account's tabs, as the tabs read for this command say (directory.ts `leads`). */
  leads(member: Member): boolean
  /** A computer's name as the person knows it: this one's in the history of where the keys came from, the target's in
   *  "Update Harness on <computer>." */
  computer(machineId: string): string
  /** How the teammate's pane is reached: here, over the person's own relay, on a computer shared with this one, or
   *  another account's harness (a pane with an `accountId`). */
  way(member: Member): 'here' | 'relay' | 'shared' | 'foreign'
  /** This computer's own receiving side (keyPress.ts), which records the command as any receiving computer does;
   *  `asker`, the computer the command came from: this one. */
  pressHere(request: KeyPressRequest, asker: string): Promise<KeyPressResult>
  /** An `agent_messages` request to another of the person's machines over the paired relay (rpc.ts). */
  ask(machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  rate: KeyRate
  /** The teammate's engine as this computer knew it is not its pane's: learnt again on the next command, not a minute
   *  later (service.ts `who`, kept WHO_MS). */
  forget(member: Member): void
  record(entry: KeysEntry, result: KeyPressResult, reason?: string): void
  count(metric: ProductUsageMetric): void
  log(line: string): void
  now(): number
  newId(): string
}

/** Each refusal's measure, keyed by every code: a code added to keys.ts cannot go uncounted. Another account's harness
 *  or tab counts with a request from a computer that is not the one it names, as each is a harness or a computer that
 *  is not the person's own. A name no harness of the account has keeps the measure it had when only tabmates were named. */
const REASONS: Record<KeysCode, typeof AGENT_KEYS_REFUSALS[number]> = {
  USAGE: 'usage', BAD_KEY: 'bad_key', ONE_DIGIT: 'digits', TOO_MANY_KEYS: 'too_many', RATE_LIMITED: 'rate',
  NOT_LEADER: 'not_leader', LEADS_TAB: 'leads_tab', UNKNOWN_RECIPIENT: 'not_in_tab', OTHER_ACCOUNT: 'not_yours',
  THEIR_TAB: 'not_yours', NOT_YOURS: 'not_yours', TOO_OLD: 'too_old', CHANGED: 'changed', OFFLINE: 'offline', UNCONFIRMED: 'unconfirmed', NOT_RUNNING: 'not_running',
  KEY_NOT_TAKEN: 'not_taken', PANE_BUSY: 'busy', TEAMMATE_OFF: 'off', DIRECTORY_UNAVAILABLE: 'other',
}
const isKeysCode = (code: string): code is KeysCode => Object.hasOwn(REASONS, code)

/** The measure a command counts: `sent`, or its refusal's reason. Agent Messages off here counts with off on the
 *  teammate's computer: either way the person's setting stopped the keys. */
export function metricOf(code: KeysCode | string): ProductUsageMetric {
  if (code === 'sent') return 'agent_keys_sent'
  return `agent_keys_refused_${isKeysCode(code) ? REASONS[code] : code === 'MESSAGES_OFF' ? 'off' : 'other'}`
}

/**
 * What another machine's answer means for the sender. Its refusal comes in its own code; a machine with no
 * `press_account` (UNKNOWN_ACTION), a daemon with no Agent Messages for it (UNSUPPORTED), or one that judges by its tab
 * rule alone (NOT_IN_TAB, from before the account's rules: the design's section 7), is too old. Only a request that never left
 * this computer is offline: after it left, a line that closed or went quiet, or a fault of the other computer's own,
 * may have come after the keys went in (UNCONFIRMED).
 */
function relayCode(error: unknown): KeysCode {
  if (error instanceof NotSentError) return 'OFFLINE'
  const code = error instanceof MessageError ? error.code : ''
  if (error instanceof RefusedError && isKeysCode(code)) return code
  return code === 'UNKNOWN_ACTION' || code === 'UNSUPPORTED' || code === 'NOT_IN_TAB' ? 'TOO_OLD' : 'UNCONFIRMED'
}

const refusal = <C extends KeysCode>(code: C, said: RefusalSaid<C>): MessageError => new MessageError(code, keysRefusal(code, said))

export function createKeySend(deps: KeySendDeps): (payload: Record<string, unknown>) => Promise<{ id: string; state: 'sent' }> {
  /** Each sender's keys of the commands refused here and kept in this computer's log, in the last minute: as many as it
   *  may press, apart from them, so a refusal takes nothing of a leader's keys and a sender that leads no tab, looping,
   *  fills the log no faster than a leader presses keys (security review, 2026-12-11). */
  const refusals = new KeyRate()
  /** The command, refused in the order the sender can act on: its own pane and setting, the keys, then the teammate.
   *  `seen.across`, whether the teammate shares no tab with the sender, for the measure. */
  async function keys(payload: Record<string, unknown>, checked: ReturnType<typeof checkKeys>, seen: { across: boolean }): Promise<string> {
    const started = deps.now()
    const pane = typeof payload.pane === 'string' ? payload.pane : ''
    const session = pane ? deps.sender(pane) : null
    if (!session) throw new MessageError('NOT_A_HARNESS', 'This pane is not a harness Harness knows. Run harness keys from an agent\'s pane.')
    // Off is the person's word, answered before the tabs are read, as `harness send` answers it.
    if (!deps.on()) throw new MessageError('MESSAGES_OFF', deps.offText)
    // What was typed is said back without what could redraw the agent's terminal, as `harness send` says a name.
    if (!('keys' in checked)) throw refusal(checked.code, { key: checked.key && shown(checked.key) })
    const name = typeof payload.to === 'string' ? payload.to.trim() : ''
    if (!name) throw refusal('USAGE', {})
    if (!await deps.refresh()) throw refusal('DIRECTORY_UNAVAILABLE', {})
    const me: Member = { machineId: deps.self(), agentId: session.agentId }
    const { mates, myName } = await deps.mates(me, name)
    const found = deps.match(name, mates)
    if (!found.length) throw refusal('UNKNOWN_RECIPIENT', { name: shown(name) })
    if (found.length > 1) throw new MessageError('AMBIGUOUS_RECIPIENT', ambiguousText(name, found))
    const mate = found[0]!
    const way = deps.way(mate.member)
    // Keys go only into the person's own harnesses on the person's own computers: a computer shared with this one is
    // its owner's, as another account's harness is (the spec's section 4).
    if (way === 'shared' || way === 'foreign') throw refusal('OTHER_ACCOUNT', { name: mate.name })
    const placed = deps.logTabs(me, mate.member)
    if (typeof placed === 'string') {
      // Agent Messages turned off while the teammates' machines were asked for names leaves no tab either: said as
      // `harness send` says it, not as no leader or another account's tab.
      if (!deps.on()) throw new MessageError('MESSAGES_OFF', deps.offText)
      throw refusal(placed, { name: mate.name })
    }
    // The sender is here, so each of its tabs is listed, marked `to` where the teammate is not in it (logTabs.ts); none
    // listed is the one tab both are in.
    seen.across = placed.tabs.length > 0 && placed.tabs.every((tab) => tab.other !== undefined)
    if (way === 'relay') {
      // Only a computer that knows the account's rules may judge keys: an older one judges by its tab rule alone, so
      // a leader's keys would reach another leader there, and C-c too (the spec's section 7). Refused in a tab too,
      // before the rate is taken: nothing is sent. One that answered no `who` is offline, never asked.
      const scope = deps.scope(mate.member.machineId)
      if (scope === 'old') throw refusal('TOO_OLD', { name: mate.name, computer: deps.computer(mate.member.machineId) })
      if (scope === 'unknown') throw refusal('OFFLINE', { name: mate.name })
    }
    const at = deps.now()
    // The tabs and the names read: the teammate's computer is asked only while its whole time is left of this command's,
    // so the command line never gives up while a press may still happen. Nothing is sent, and nothing taken of the rate.
    if (at - started > KEYS_TIMES.send - KEYS_TIMES.ask) throw refusal('DIRECTORY_UNAVAILABLE', {})
    const request: KeyPressRequest = {
      id: deps.newId(), keys: checked.keys,
      from: { ...me, name: myName, engine: session.engine, machine: deps.computer(me.machineId) },
      to: { machineId: mate.member.machineId, agentId: mate.member.agentId, name: mate.name },
      // The engine as this computer knows it, for the teammate's computer to tell the pane now holds another harness.
      ...(mate.known ? { engine: mate.engine } : {}),
    }
    const entry: KeysEntry = { id: request.id, tabId: placed.tabId, from: request.from, to: request.to, keys: checked.keys, at, tabs: placed.tabs }
    // The leader rule, judged here too from this computer's own tabs, before the rate is taken: the target's computer is
    // never the only judge, as one rolled back since it last answered who judges by an older rule. Kept in this
    // computer's log as the target computer's refusal would be, within the sender's refusals of the minute; past them,
    // refused as over the rate and kept nowhere.
    const judged = !deps.leads(me) ? 'NOT_LEADER' : deps.leads(mate.member) ? 'LEADS_TAB' : null
    if (judged) {
      const wait = refusals.wait(session.agentId, checked.keys.length, at)
      if (wait > 0) throw refusal('RATE_LIMITED', { retryIn: wait })
      refusals.take(session.agentId, checked.keys.length, at)
      const text = keysRefusal(judged, { name: mate.name })
      deps.record(entry, { error: judged }, text)
      throw new MessageError(judged, text)
    }
    const retryIn = deps.rate.wait(session.agentId, checked.keys.length, at)
    if (retryIn > 0) throw refusal('RATE_LIMITED', { retryIn })
    deps.rate.take(session.agentId, checked.keys.length, at)
    if (way === 'here') {
      const result = await deps.pressHere(request, me.machineId)
      if ('error' in result) throw refusal(result.error, { name: mate.name, computer: deps.computer(mate.member.machineId) })
      return request.id
    }
    // Under an action of its own: a computer from before the account's rules has none, answers UNKNOWN_ACTION, and is
    // too old (`relayCode`), where its `press` would judge the command by its tab rule alone.
    const result = await deps.ask(mate.member.machineId, { action: 'press_account', ...request }, KEYS_TIMES.ask).then(
      // An answer that is not `sent` says nothing of the keys: they may have gone in.
      (answer): KeyPressResult => (answer.state === 'sent' ? { state: 'sent' } : { error: 'UNCONFIRMED' }),
      (error: unknown): KeyPressResult => ({ error: relayCode(error) }))
    if (!('error' in result)) {
      deps.record(entry, result)
      return request.id
    }
    if (result.error === 'CHANGED') deps.forget(mate.member)
    // Said again here by this computer's name for the teammate: the other machine names it by its own.
    const text = keysRefusal(result.error, { name: mate.name, computer: deps.computer(mate.member.machineId) })
    deps.record(entry, result, text)
    throw new MessageError(result.error, text)
  }

  return async (payload) => {
    // Checked ahead for the log alone, which then gives the keys' count and kinds whatever refused the command; keys
    // that are not all listed are logged as none, as what was typed may be anything.
    const checked = checkKeys(payload.keys)
    const logged = 'keys' in checked ? checked.keys : []
    const seen = { across: false }
    try {
      const id = await keys(payload, checked, seen)
      deps.count(metricOf('sent'))
      if (seen.across) deps.count('agent_keys_sent_across_tabs')
      deps.log(keysLogLine('sent', logged, 'ok'))
      return { id, state: 'sent' }
    } catch (error) {
      // A fault of its own is answered as the service's request gate answers it (service.ts `agent_messages`).
      const code = error instanceof MessageError ? error.code : 'MESSAGES_UNAVAILABLE'
      deps.count(metricOf(code))
      deps.log(keysLogLine('sent', logged, code))
      throw error
    }
  }
}
