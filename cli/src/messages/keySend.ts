/**
 * The leader's computer for `harness keys` (docs/plans/2026-12-08-leader-sends-keys-design.md): it checks a key command
 * whole, names the teammate as `harness send` does, keeps the sender to 60 keys a minute, and hands the command to the
 * teammate's computer, this one or another of the person's own over the paired relay. The teammate's computer judges
 * the leader (keyPress.ts); this one refuses early what it can tell itself, so a command is never pressed in part and
 * a key outside the list never leaves it. Every command that reaches it, sent or refused, is counted and logged once
 * here: the receiving computer counts nothing, and the command line refuses a line with no teammate or key before it.
 */
import type { AGENT_KEYS_REFUSALS, ProductUsageMetric } from '../lib/productUsageContract.js'
import type { RegisteredSession } from '../lib/registry.js'
import type { Directory, DirectoryTab, Member } from './directory.js'
import {
  checkKeys, KEYS_TIMES, keysLogLine, keysRefusal, type KeyPressRequest, type KeyPressResult, type KeyRate, type KeysCode, type KeysEntry,
} from './keys.js'
import { MessageError } from './model.js'
import { NotSentError, RefusedError } from './rpc.js'

/** A teammate as `harness send` names it; `known` when its engine is this computer's word or its machine's. */
export interface Mate { member: Member; name: string; engine: string; known: boolean }

export interface KeySendDeps {
  self(): string
  /** The pane's harness, as `harness send` finds it; null for a pane that is not one. */
  sender(pane: string): RegisteredSession | null
  on(): boolean
  offText: string
  refresh(): Promise<Directory | null>
  /** The sender's teammates, named by their machines and told apart (service.ts `learnNames`, `distinct`). */
  mates(me: Member): Promise<Mate[]>
  /** The sender's own name as its teammates see it (service.ts `ownName`): the teammate's history and its `⌨` mark
   *  show it. */
  ownName(me: Member, peers: Member[]): string
  /** `harness send`'s name matching. */
  match(name: string, mates: Mate[]): Mate[]
  /** A tab of this account's own listing both; never one another account owns (`tab.id === tab.sharedTabId`). */
  tabOf(me: Member, mate: Member): DirectoryTab | null
  /** How the teammate's pane is reached: here, over the person's own relay, on a computer shared with this one, or
   *  another account's harness (a pane with an `accountId`). */
  way(member: Member): 'here' | 'relay' | 'shared' | 'foreign'
  /** This computer's own receiving side (keyPress.ts), which records the command as any receiving computer does. */
  pressHere(request: KeyPressRequest): Promise<KeyPressResult>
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
  /** This machine's name, as the teammate's history shows where the keys came from. */
  machine(): string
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
 * What another machine's answer means for the sender. Its refusal comes in its own code; a machine with no `press`
 * (UNKNOWN_ACTION), or a daemon with no Agent Messages for it (UNSUPPORTED), is too old. Only a request that never left
 * this computer is offline: after it left, a line that closed or went quiet, or a fault of the other computer's own,
 * may have come after the keys went in (UNCONFIRMED).
 */
function relayCode(error: unknown): KeysCode {
  if (error instanceof NotSentError) return 'OFFLINE'
  const code = error instanceof MessageError ? error.code : ''
  if (error instanceof RefusedError && isKeysCode(code)) return code
  return code === 'UNKNOWN_ACTION' || code === 'UNSUPPORTED' ? 'TOO_OLD' : 'UNCONFIRMED'
}

const refusal = (code: KeysCode, said: { name?: string; key?: string; retryIn?: number } = {}): MessageError =>
  new MessageError(code, keysRefusal(code, said))

export function createKeySend(deps: KeySendDeps): (payload: Record<string, unknown>) => Promise<{ id: string; state: 'sent' }> {
  /** The command, refused in the order the sender can act on: its own pane and setting, the keys, then the teammate.
   *  `seen.tab` is the tab once one is known, for the log. */
  async function keys(payload: Record<string, unknown>, checked: ReturnType<typeof checkKeys>, seen: { tab: string }): Promise<string> {
    const started = deps.now()
    const pane = typeof payload.pane === 'string' ? payload.pane : ''
    const session = pane ? deps.sender(pane) : null
    if (!session) throw new MessageError('NOT_A_HARNESS', 'This pane is not a harness Harness knows. Run harness keys from an agent\'s pane.')
    // Off is the person's word, answered before the tabs are read, as `harness send` answers it.
    if (!deps.on()) throw new MessageError('MESSAGES_OFF', deps.offText)
    if (!('keys' in checked)) throw refusal(checked.code, { key: checked.key })
    const name = typeof payload.to === 'string' ? payload.to.trim() : ''
    if (!name) throw refusal('USAGE')
    if (!await deps.refresh()) throw refusal('DIRECTORY_UNAVAILABLE')
    const me: Member = { machineId: deps.self(), agentId: session.agentId }
    const mates = await deps.mates(me)
    const found = deps.match(name, mates)
    if (!found.length) throw refusal('UNKNOWN_RECIPIENT', { name })
    if (found.length > 1) throw new MessageError('AMBIGUOUS_RECIPIENT', `"${name}" could be ${found.map((m) => m.name).join(' or ')}. Use more of the name.`)
    const mate = found[0]!
    const way = deps.way(mate.member)
    if (way === 'shared') throw refusal('NOT_YOURS', { name: mate.name })
    if (way === 'foreign') throw refusal('OTHER_ACCOUNT', { name: mate.name })
    const tab = deps.tabOf(me, mate.member)
    // Agent Messages turned off while the teammates' machines were asked for names leaves no tab either: said as
    // `harness send` says it, not as another account's tab.
    if (!tab && !deps.on()) throw new MessageError('MESSAGES_OFF', deps.offText)
    if (!tab) throw refusal('THEIR_TAB', { name: mate.name })
    seen.tab = tab.id
    const at = deps.now()
    // The tabs and the names read: the teammate's computer is asked only while its whole time is left of this command's,
    // so the command line never gives up while a press may still happen. Nothing is sent, and nothing taken of the rate.
    if (at - started > KEYS_TIMES.send - KEYS_TIMES.ask) throw refusal('DIRECTORY_UNAVAILABLE')
    const retryIn = deps.rate.wait(session.agentId, checked.keys.length, at)
    if (retryIn > 0) throw refusal('RATE_LIMITED', { retryIn })
    deps.rate.take(session.agentId, checked.keys.length, at)
    const request: KeyPressRequest = {
      id: deps.newId(), keys: checked.keys,
      from: { ...me, name: deps.ownName(me, mates.map((m) => m.member)), engine: session.engine, machine: deps.machine() },
      to: { machineId: mate.member.machineId, agentId: mate.member.agentId, name: mate.name },
      // The engine as this computer knows it, for the teammate's computer to tell the pane now holds another harness.
      ...(mate.known ? { engine: mate.engine } : {}),
    }
    if (way === 'here') {
      const result = await deps.pressHere(request)
      if ('error' in result) throw refusal(result.error, { name: mate.name })
      return request.id
    }
    const entry: KeysEntry = { id: request.id, tabId: tab.id, from: request.from, to: request.to, keys: checked.keys, at }
    const result = await deps.ask(mate.member.machineId, { action: 'press', ...request }, KEYS_TIMES.ask).then(
      // An answer that is not `sent` says nothing of the keys: they may have gone in.
      (answer): KeyPressResult => (answer.state === 'sent' ? { state: 'sent' } : { error: 'UNCONFIRMED' }),
      (error: unknown): KeyPressResult => ({ error: relayCode(error) }))
    if (!('error' in result)) {
      deps.record(entry, result)
      return request.id
    }
    if (result.error === 'CHANGED') deps.forget(mate.member)
    // Said again here by this computer's name for the teammate: the other machine names it by its own.
    const text = keysRefusal(result.error, { name: mate.name })
    deps.record(entry, result, text)
    throw new MessageError(result.error, text)
  }

  return async (payload) => {
    // Checked ahead for the log alone, which then gives the keys' count and kinds whatever refused the command; keys
    // that are not all listed are logged as none, as what was typed may be anything.
    const checked = checkKeys(payload.keys)
    const logged = 'keys' in checked ? checked.keys : []
    const seen = { tab: '-' }
    try {
      const id = await keys(payload, checked, seen)
      deps.count(metricOf('sent'))
      deps.log(keysLogLine('sent', seen.tab, logged, 'ok'))
      return { id, state: 'sent' }
    } catch (error) {
      // A fault of its own is answered as the service's request gate answers it (service.ts `agent_messages`).
      const code = error instanceof MessageError ? error.code : 'MESSAGES_UNAVAILABLE'
      deps.count(metricOf(code))
      deps.log(keysLogLine('sent', seen.tab, logged, code))
      throw error
    }
  }
}
