import { describe, expect, it, vi } from 'vitest'
import { PRODUCT_USAGE_AGENT_KEYS_METRICS } from '../lib/productUsageContract.js'
import { lineOf } from '../lib/knownLine.js'
import type { RegisteredSession } from '../lib/registry.js'
import { matchNamed } from './accountNames.js'
import type { Directory, DirectoryTab, Member } from './directory.js'
import { KEYS_TIMES, KeyRate, keysLogLine, type KeyPressRequest, type KeyPressResult, type KeysCode } from './keys.js'
import { createKeySend, metricOf, type KeySendDeps, type Mate } from './keySend.js'
import type { LogTab } from './logTabs.js'
import { MESSAGE_LINES } from './messageLines.js'
import { MessageError } from './model.js'
import { NotSentError, RefusedError } from './rpc.js'

/* The sender's computer for `harness keys` (docs/plans/2026-12-10-account-agent-messages-design.md,
 * docs/plans/2026-12-11-remove-tab-leader-design.md): it checks a command whole, names the target over the whole account
 * as `harness send` does, and hands it to the target's computer, here or over the relay. */

const LIST = 'Enter, Esc, Up, Down, Left, Right, Tab, 0-9'
/** The table's off line, whose words askThePersonFirst writes (#5378). */
const OFF_TEXT = lineOf(MESSAGE_LINES, 'MESSAGES_OFF')
const UNCONFIRMED_TEXT = 'phone may have taken the keys: read it with harness show before pressing again.'
const T0 = 1_000_000

const lead: Member = { machineId: 'm1', agentId: 'lead' }
const api: Mate = { member: { machineId: 'm1', agentId: 'api' }, name: 'api', engine: 'claude', known: true }
const phone: Mate = { member: { machineId: 'm2', agentId: 'phone' }, name: 'phone', engine: 'codex', known: false }
const app: DirectoryTab = { id: 'app', name: 'app', named: true, panes: [lead, api.member, phone.member] }
const directory: Directory = { revision: 1, machines: new Map([['m1', 'Mac'], ['m2', 'Phone']]), tabs: [app] }
const from = { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'claude', machine: 'Mac' }
/** A harness of the account in the tab `web`, which the sender is not in, on another computer. */
const builder: Mate = { member: { machineId: 'm2', agentId: '9f3c2d1e' }, name: 'builder-9f3c', bare: 'builder', engine: 'claude', known: true }
const toBuilder = { machineId: 'm2', agentId: '9f3c2d1e', name: 'builder-9f3c' }
/** A command into `web` from a harness of `app`: logged under the sender's tab, marked to the target's. */
const across: { tabId: string; tabs: LogTab[] } = { tabId: 'app', tabs: [{ tabId: 'app', other: { way: 'to', tabIds: ['web'] } }] }
/** The harnesses the sender reaches, named with the sender by one name map. */
const named = (...mates: Mate[]) => ({ mates, myName: 'lead' })

function setup(over: Partial<KeySendDeps> = {}) {
  let clock = T0, ids = 0
  const rate = new KeyRate()
  const take = vi.spyOn(rate, 'take')
  const pressHere = vi.fn(async (_request: KeyPressRequest, _asker: string): Promise<KeyPressResult> => ({ state: 'sent' }))
  const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => ({ state: 'sent' }))
  const refresh = vi.fn(async (): Promise<Directory | null> => directory)
  const record = vi.fn(), count = vi.fn(), log = vi.fn(), forget = vi.fn()
  const scope = vi.fn((_machineId: string): 'account' | 'old' | 'unknown' => 'account')
  const deps: KeySendDeps = {
    self: () => 'm1',
    sender: (pane) => (pane === '%1' ? { agentId: 'lead', engine: 'claude' } as RegisteredSession : null),
    on: () => true,
    refresh,
    mates: async () => named(api, phone),
    match: matchNamed,
    // Every target shares the sender's tab but where a test says otherwise: logged under it alone, as before.
    logTabs: () => ({ tabId: 'app', tabs: [] }),
    scope,
    computer: (machineId) => (machineId === 'm1' ? 'Mac' : 'Phone'),
    way: (member) => (member.accountId ? 'foreign' : member.machineId === 'm1' ? 'here' : 'relay'),
    pressHere, ask, rate, record, count, log, forget,
    now: () => clock,
    newId: () => `m000000${++ids}`,
    ...over,
  }
  return { send: createKeySend(deps), pressHere, ask, refresh, record, count, log, take, forget, scope, tick: (ms: number) => { clock += ms } }
}

describe('createKeySend', () => {
  it('presses a teammate here', async () => {
    const t = setup()
    await expect(t.send({ pane: '%1', to: 'api', keys: ['2', 'enter'] })).resolves.toEqual({ id: 'm0000001', state: 'sent' })
    // Asked by this computer: the command came from a pane here.
    expect(t.pressHere.mock.calls).toEqual([[{ id: 'm0000001', from, to: { machineId: 'm1', agentId: 'api', name: 'api' }, keys: ['2', 'Enter'], engine: 'claude' }, 'm1']])
    expect(t.ask).not.toHaveBeenCalled()
    // The receiving side here records it, as on any other computer.
    expect(t.record).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_sent']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', ['2', 'Enter'], 'ok')]])
  })

  it('says what this computer\'s pane refused, as another computer\'s refusal reads', async () => {
    const t = setup()
    t.pressHere.mockResolvedValueOnce({ error: 'KEY_NOT_TAKEN' })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['2', 'Enter'] })).rejects.toMatchObject({ code: 'KEY_NOT_TAKEN', kind: 'key_not_taken',
      message: 'api\'s terminal did not take the keys.' })
    expect(t.record).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_not_taken']])
    // A pane held by another write: nothing pressed, counted as its own reason.
    t.pressHere.mockResolvedValueOnce({ error: 'PANE_BUSY' })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'PANE_BUSY', message: 'api\'s pane is busy: try again.' })
    expect(t.count.mock.calls.at(-1)).toEqual(['agent_keys_refused_busy'])
    // This computer's own daemon without the key door: named as the person knows this computer.
    t.pressHere.mockResolvedValueOnce({ error: 'TOO_OLD' })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'TOO_OLD', message: 'Update Harness on Mac.' })
    expect(t.count.mock.calls.at(-1)).toEqual(['agent_keys_refused_too_old'])
  })

  it('asks the teammate\'s computer under press_keys', async () => {
    const t = setup()
    await expect(t.send({ pane: '%1', to: 'phone', keys: ['Esc'] })).resolves.toEqual({ id: 'm0000001', state: 'sent' })
    const to = { machineId: 'm2', agentId: 'phone', name: 'phone' }
    // No engine: this computer does not know the teammate's, so its own computer does not check it.
    expect(t.ask.mock.calls).toEqual([['m2', { action: 'press_keys', id: 'm0000001', from, to, keys: ['Esc'] }, KEYS_TIMES.ask]])
    expect(t.pressHere).not.toHaveBeenCalled()
    expect(t.record.mock.calls).toEqual([[{ id: 'm0000001', tabId: 'app', from, to, keys: ['Esc'], at: T0, tabs: [] }, { state: 'sent' }]])
    expect(t.count.mock.calls).toEqual([['agent_keys_sent']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', ['Esc'], 'ok')]])
  })

  it('names the sender by the name map its target was named by', async () => {
    // One map of names for the command (the plan's Global Constraints): the sender's name is the one it read, not a second map made.
    const t = setup({ mates: async () => ({ mates: [builder], myName: 'lead-1a2b' }) })
    await expect(t.send({ pane: '%1', to: 'builder', keys: ['Up'] })).resolves.toMatchObject({ state: 'sent' })
    expect(t.ask.mock.calls[0]?.[1]).toMatchObject({ from: { ...from, name: 'lead-1a2b' }, to: toBuilder })
  })

  it('refuses before anything is sent', async () => {
    const cases: Array<[unknown, Record<string, unknown>, string, string]> = [
      [['Enter', 'Space'], { code: 'BAD_KEY', message: `Space is not a key harness keys sends: ${LIST}.` }, 'agent_keys_refused_bad_key', 'BAD_KEY'],
      // Said back without what could redraw the agent's terminal.
      [['\u001b[2JSpace'], { code: 'BAD_KEY', message: `[2JSpace is not a key harness keys sends: ${LIST}.` }, 'agent_keys_refused_bad_key', 'BAD_KEY'],
      [['\u0007'], { code: 'BAD_KEY', message: `That is not a key harness keys sends: ${LIST}.` }, 'agent_keys_refused_bad_key', 'BAD_KEY'],
      [['1', '2'], { code: 'ONE_DIGIT', message: 'One digit per command.' }, 'agent_keys_refused_digits', 'ONE_DIGIT'],
      [Array(17).fill('Down'), { code: 'TOO_MANY_KEYS', message: 'At most 16 keys.' }, 'agent_keys_refused_too_many', 'TOO_MANY_KEYS'],
      [[], { code: 'USAGE' }, 'agent_keys_refused_usage', 'USAGE'],
    ]
    for (const [keys, refusal, metric, code] of cases) {
      const t = setup()
      await expect(t.send({ pane: '%1', to: 'api', keys })).rejects.toMatchObject(refusal)
      expect(t.count.mock.calls).toEqual([[metric]])
      // No key is logged for a command whose keys are not all listed: what was typed may be anything.
      expect(t.log.mock.calls).toEqual([[keysLogLine('sent', [], code)]])
      for (const spy of [t.refresh, t.pressHere, t.ask, t.record, t.take]) expect(spy).not.toHaveBeenCalled()
    }
    const t = setup()
    await expect(t.send({ pane: '%1', to: ' ', keys: ['Enter'] })).rejects.toMatchObject({ code: 'USAGE' })
    await expect(t.send({ pane: '%1', to: ['api'], keys: ['Enter'] })).rejects.toMatchObject({ code: 'USAGE' })
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_usage'], ['agent_keys_refused_usage']])
    expect(t.refresh).not.toHaveBeenCalled()
  })

  it('refuses a pane that is not a harness, as harness send does', async () => {
    const t = setup()
    await expect(t.send({ pane: '%9', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'NOT_A_HARNESS', kind: 'keys_unknown_pane',
      message: 'This pane is not a harness Harness knows. Run harness keys from an agent\'s pane.' })
    await expect(t.send({ to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'NOT_A_HARNESS' })
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_other'], ['agent_keys_refused_other']])
    expect(t.log.mock.calls[0]).toEqual([keysLogLine('sent', ['Enter'], 'NOT_A_HARNESS')])
    expect(t.refresh).not.toHaveBeenCalled()
  })

  it('Agent Messages off here', async () => {
    const t = setup({ on: () => false })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'MESSAGES_OFF', kind: 'MESSAGES_OFF', message: OFF_TEXT })
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_off']])
    expect(t.refresh).not.toHaveBeenCalled()
  })

  it('asks the teammate\'s computer only while the command has its whole time left', async () => {
    const spare = KEYS_TIMES.send - KEYS_TIMES.ask
    for (const [to, slow, sent] of [['api', spare, true], ['phone', spare, true], ['api', spare + 1, false], ['phone', spare + 1, false]] as const) {
      let clock = T0
      // The tabs and the names read slowly: the backend, or a teammate's computer asked for its names.
      const t = setup({ now: () => clock, mates: async () => { clock += slow; return named(api, phone) } })
      const sending = t.send({ pane: '%1', to, keys: ['Enter'] })
      if (sent) {
        await expect(sending).resolves.toMatchObject({ state: 'sent' })
        continue
      }
      await expect(sending).rejects.toMatchObject({ code: 'DIRECTORY_UNAVAILABLE', message: 'Harness could not read who is in which tab. Try again in a moment.' })
      for (const spy of [t.pressHere, t.ask, t.record, t.take]) expect(spy).not.toHaveBeenCalled()
      expect(t.count.mock.calls).toEqual([['agent_keys_refused_other']])
    }
  })

  it('refuses when the tabs cannot be read', async () => {
    const t = setup({ refresh: async () => null })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'DIRECTORY_UNAVAILABLE',
      message: 'Harness could not read who is in which tab. Try again in a moment.' })
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_other']])
  })

  it('names the target over the whole account', async () => {
    const logTabs = vi.fn((_me: Member, mate: Member) => (mate.agentId === builder.member.agentId ? across : { tabId: 'app', tabs: [] }))
    const t = setup({ mates: async () => named(api, phone, builder), logTabs })
    // Its bare name while no other harness has it, and its full name in any case.
    for (const to of ['builder', 'BUILDER-9F3C']) await expect(t.send({ pane: '%1', to, keys: ['Esc'] })).resolves.toMatchObject({ state: 'sent' })
    expect(t.ask.mock.calls).toEqual([
      ['m2', { action: 'press_keys', id: 'm0000001', from, to: toBuilder, keys: ['Esc'], engine: 'claude' }, KEYS_TIMES.ask],
      ['m2', { action: 'press_keys', id: 'm0000002', from, to: toBuilder, keys: ['Esc'], engine: 'claude' }, KEYS_TIMES.ask],
    ])
    expect(logTabs.mock.calls).toEqual([[lead, builder.member], [lead, builder.member]])
    expect(t.pressHere).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_sent_across_tabs'], ['agent_keys_sent'], ['agent_keys_sent_across_tabs']])
  })

  it('counts a command into a harness that shares no tab with its sender as across tabs, once', async () => {
    // On another computer: the sender's tab marked to the target's.
    const there = setup({ mates: async () => named(builder), logTabs: () => across })
    await expect(there.send({ pane: '%1', to: 'builder', keys: ['Up'] })).resolves.toMatchObject({ state: 'sent' })
    expect(there.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_sent_across_tabs']])
    // On this computer: the target's tab is marked from the sender's too.
    const here = setup({ logTabs: () => ({ tabId: 'app', tabs: [{ tabId: 'app', other: { way: 'to', tabIds: ['web'] } }, { tabId: 'web', other: { way: 'from', tabIds: ['app'] } }] }) })
    await expect(here.send({ pane: '%1', to: 'api', keys: ['Up'] })).resolves.toMatchObject({ state: 'sent' })
    expect(here.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_sent_across_tabs']])
    // In a tab both are in, the sender's other tab marked: sent alone.
    const shared = setup({ logTabs: () => ({ tabId: 'app', tabs: [{ tabId: 'app' }, { tabId: 'ops', other: { way: 'to', tabIds: ['app'] } }] }) })
    await expect(shared.send({ pane: '%1', to: 'api', keys: ['Up'] })).resolves.toMatchObject({ state: 'sent' })
    expect(shared.count.mock.calls).toEqual([['agent_keys_sent']])
    // Refused, its refusal alone.
    const refused = setup({ mates: async () => named(builder), logTabs: () => across,
      ask: vi.fn(() => Promise.reject(new RefusedError('NOT_RUNNING', 'builder is not running.'))) })
    await expect(refused.send({ pane: '%1', to: 'builder', keys: ['Up'] })).rejects.toMatchObject({ code: 'NOT_RUNNING' })
    expect(refused.count.mock.calls).toEqual([['agent_keys_refused_not_running']])
  })

  it('records the command under the sender\'s tabs', async () => {
    const t = setup({ mates: async () => named(builder), logTabs: () => across })
    await expect(t.send({ pane: '%1', to: 'builder-9f3c', keys: ['Up'] })).resolves.toEqual({ id: 'm0000001', state: 'sent' })
    expect(t.record.mock.calls).toEqual([[{ id: 'm0000001', tabId: 'app', from, to: toBuilder, keys: ['Up'], at: T0, tabs: across.tabs }, { state: 'sent' }]])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', ['Up'], 'ok')]])
    // A command the target's computer refused is recorded under the same tabs, with its line.
    const refused = setup({ mates: async () => named(builder), logTabs: () => across,
      ask: vi.fn(() => Promise.reject(new RefusedError('NOT_RUNNING', 'builder is not running.'))) })
    await expect(refused.send({ pane: '%1', to: 'builder', keys: ['Up'] })).rejects.toMatchObject({ code: 'NOT_RUNNING' })
    expect(refused.record.mock.calls).toEqual([[{ id: 'm0000001', tabId: 'app', from, to: toBuilder, keys: ['Up'], at: T0, tabs: across.tabs },
      { error: 'NOT_RUNNING' }, 'builder-9f3c is not running.']])
  })

  it('refuses another account\'s harness and one on a computer shared with this one', async () => {
    for (const way of ['shared', 'foreign'] as const) {
      const t = setup({ way: () => way })
      await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'OTHER_ACCOUNT', message: 'api is another account\'s.' })
      expect(t.count.mock.calls).toEqual([['agent_keys_refused_not_yours']])
      expect(t.log.mock.calls).toEqual([[keysLogLine('sent', ['Enter'], 'OTHER_ACCOUNT')]])
      for (const spy of [t.pressHere, t.ask, t.record, t.take, t.scope]) expect(spy).not.toHaveBeenCalled()
    }
  })

  it('in the person\'s own tab shared with another account, presses the person\'s own teammate', async () => {
    const bob: Mate = { member: { machineId: 'mB', agentId: 'b0b0aaaa', accountId: 'u-bob' }, name: 'bob/bob-b0b0', bare: 'bob', engine: 'claude', known: true }
    const t = setup({ mates: async () => named(api, bob) })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).resolves.toEqual({ id: 'm0000001', state: 'sent' })
    expect(t.pressHere).toHaveBeenCalledTimes(1)
    // Another account's harness in the person's own tab: its computer is that account's.
    await expect(t.send({ pane: '%1', to: 'bob', keys: ['Enter'] })).rejects.toMatchObject({ code: 'OTHER_ACCOUNT', message: 'bob/bob-b0b0 is another account\'s.' })
    expect(t.pressHere).toHaveBeenCalledTimes(1)
    expect(t.ask).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_refused_not_yours']])
  })

  it('refuses an own harness only in another account\'s tab', async () => {
    // `web` is listed with the sender only in a tab another account owns.
    const web: Mate = { member: { machineId: 'm1', agentId: '0e0e1111' }, name: 'web-0e0e', bare: 'web', engine: 'codex', known: true }
    const t = setup({ mates: async () => named(api, web), logTabs: (_me, mate) => (mate.agentId === web.member.agentId ? 'THEIR_TAB' : { tabId: 'app', tabs: [] }) })
    await expect(t.send({ pane: '%1', to: 'web', keys: ['Enter'] })).rejects.toMatchObject({ code: 'THEIR_TAB', message: 'web-0e0e is in another account\'s tab, not yours.' })
    for (const spy of [t.pressHere, t.ask, t.record, t.take]) expect(spy).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_not_yours']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', ['Enter'], 'THEIR_TAB')]])
  })

  it('a sender in none of the account\'s tabs: NOT_IN_ACCOUNT, counted agent_keys_refused_not_yours, nothing asked', async () => {
    // The sender is only in another account's tab, whatever its teammate: nothing is the teammate's fault.
    const t = setup({ logTabs: () => 'NOT_IN_ACCOUNT' })
    await expect(t.send({ pane: '%1', to: 'phone', keys: ['Enter'] })).rejects.toMatchObject({ code: 'NOT_IN_ACCOUNT',
      message: 'Only a harness in your account\'s tabs presses keys.' })
    for (const spy of [t.pressHere, t.ask, t.record, t.take, t.scope]) expect(spy).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_not_yours']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', ['Enter'], 'NOT_IN_ACCOUNT')]])
  })

  it('refuses keys to a computer whose Harness is older, in a tab too', async () => {
    // `phone` shares the sender's tab: an older computer would judge keys by its tab rule alone, C-c included.
    const t = setup({ computer: (machineId) => (machineId === 'm2' ? 'laptop' : 'Mac') })
    t.scope.mockReturnValue('old')
    await expect(t.send({ pane: '%1', to: 'phone', keys: ['Esc'] })).rejects.toMatchObject({ code: 'TOO_OLD', message: 'Update Harness on laptop.' })
    expect(t.scope.mock.calls).toEqual([['m2']])
    for (const spy of [t.pressHere, t.ask, t.record, t.take]) expect(spy).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_too_old']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', ['Esc'], 'TOO_OLD')]])
    // A harness here is judged by this computer, which knows the rules: no `who` answer is read for it.
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Esc'] })).resolves.toMatchObject({ state: 'sent' })
    expect(t.scope).toHaveBeenCalledTimes(1)
    expect(t.pressHere).toHaveBeenCalledTimes(1)
  })

  it('refuses as offline a computer that answered no who', async () => {
    const t = setup()
    t.scope.mockReturnValue('unknown')
    await expect(t.send({ pane: '%1', to: 'phone', keys: ['Esc'] })).rejects.toMatchObject({ code: 'OFFLINE', message: 'phone\'s computer is offline.' })
    expect(t.scope.mock.calls).toEqual([['m2']])
    for (const spy of [t.pressHere, t.ask, t.record, t.take]) expect(spy).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_offline']])
  })

  it('Agent Messages turned off while the names were learned leaves no tab, said as off', async () => {
    let on = true
    // Off, the account has no tabs: the sender is in none of them.
    const t = setup({ on: () => on, mates: async () => { on = false; return named(api) }, logTabs: () => 'NOT_IN_ACCOUNT' })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'MESSAGES_OFF', kind: 'MESSAGES_OFF', message: OFF_TEXT })
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_off']])
  })

  it('refuses a name no harness has', async () => {
    const t = setup()
    await expect(t.send({ pane: '%1', to: 'nobody', keys: ['Enter'] })).rejects.toMatchObject({ code: 'UNKNOWN_RECIPIENT',
      message: 'No harness named "nobody" in your account. harness send lists them.' })
    for (const spy of [t.pressHere, t.ask, t.record, t.take]) expect(spy).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_not_in_tab']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', ['Enter'], 'UNKNOWN_RECIPIENT')]])
    // Said back without what could redraw the agent's terminal.
    await expect(t.send({ pane: '%1', to: '\u001b[2Jnobody', keys: ['Enter'] })).rejects.toMatchObject({ code: 'UNKNOWN_RECIPIENT',
      message: 'No harness named "[2Jnobody" in your account. harness send lists them.' })
  })

  it('refuses a name two harnesses could be, naming at most ten (#5378)', async () => {
    const apis = Array.from({ length: 12 }, (_, i): Mate => ({ member: { machineId: 'm2', agentId: `a${i}000000` }, name: `api-a${i}00`, bare: 'api', engine: 'claude', known: true }))
    for (const [mates, message] of [
      [apis.slice(0, 2), '"api" could be api-a000 or api-a100.'],
      [apis, '"api" could be api-a000, api-a100, api-a200, api-a300, api-a400, api-a500, api-a600, api-a700, api-a800, api-a900 …and 2 more.'],
    ] as const) {
      const t = setup({ mates: async () => named(...mates) })
      await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'AMBIGUOUS_RECIPIENT', kind: 'ambiguous_recipient', message })
      for (const spy of [t.pressHere, t.ask, t.record, t.take]) expect(spy).not.toHaveBeenCalled()
      expect(t.count.mock.calls).toEqual([['agent_keys_refused_other']])
    }
  })

  it('60 keys a minute', async () => {
    const t = setup()
    const sixteen = Array(16).fill('Down')
    for (let i = 0; i < 3; i++) await expect(t.send({ pane: '%1', to: 'api', keys: sixteen })).resolves.toMatchObject({ state: 'sent' })
    await expect(t.send({ pane: '%1', to: 'api', keys: sixteen })).rejects.toMatchObject({ code: 'RATE_LIMITED', message: '60 keys a minute: try again in 60 s.' })
    expect(t.pressHere).toHaveBeenCalledTimes(3)
    expect(t.take).toHaveBeenCalledTimes(3)
    expect(t.count.mock.calls.at(-1)).toEqual(['agent_keys_refused_rate'])
    t.tick(60_000)
    await expect(t.send({ pane: '%1', to: 'api', keys: sixteen })).resolves.toMatchObject({ state: 'sent' })
  })

  it('sends from a harness that leads no tab', async () => {
    // No tab setting is read: any harness of the account presses keys in another (#5165), across tabs too.
    const t = setup({ mates: async () => named(builder), logTabs: () => across })
    await expect(t.send({ pane: '%1', to: 'builder', keys: ['Enter'] })).resolves.toEqual({ id: 'm0000001', state: 'sent' })
    expect(t.ask).toHaveBeenCalledTimes(1)
    expect(t.take).toHaveBeenCalledTimes(1)
    expect(t.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_sent_across_tabs']])
  })

  it('a computer that answers UNKNOWN_ACTION to press_keys is too old: Update Harness on <computer>.', async () => {
    // One from before #5165, whose `press_account` judged by the tab leader, or from before the account's rules: it has
    // no `press_keys`.
    const ask = vi.fn((_machineId: string, _payload: Record<string, unknown>) => Promise.reject(new RefusedError('UNKNOWN_ACTION', 'Unknown Agent Messages request.')))
    const t = setup({ ask })
    await expect(t.send({ pane: '%1', to: 'phone', keys: ['Esc'] })).rejects.toMatchObject({ code: 'TOO_OLD', message: 'Update Harness on Phone.' })
    expect(ask.mock.calls[0]?.[1]).toMatchObject({ action: 'press_keys' })
    const to = { machineId: 'm2', agentId: 'phone', name: 'phone' }
    expect(t.record.mock.calls).toEqual([[{ id: 'm0000001', tabId: 'app', from, to, keys: ['Esc'], at: T0, tabs: [] }, { error: 'TOO_OLD' }, 'Update Harness on Phone.']])
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_too_old']])
  })

  it('says what another machine said, in this computer\'s words', async () => {
    const cases: Array<[() => Promise<Record<string, unknown>>, KeysCode, string, string]> = [
      [() => Promise.reject(new RefusedError('NOT_IN_ACCOUNT', 'Only a harness in your account\'s tabs presses keys.')), 'NOT_IN_ACCOUNT',
        'Only a harness in your account\'s tabs presses keys.', 'not_yours'],
      // That machine names the teammate by its own name for it; this one says it by the name the sender typed.
      [() => Promise.reject(new RefusedError('CHANGED', 'pixel changed, ask again.')), 'CHANGED', 'phone changed, ask again.', 'changed'],
      [() => Promise.reject(new RefusedError('KEY_NOT_TAKEN', 'pixel\'s terminal did not take Esc')), 'KEY_NOT_TAKEN', 'phone\'s terminal did not take the keys.', 'not_taken'],
      [() => Promise.reject(new RefusedError('UNSUPPORTED', 'UNSUPPORTED')), 'TOO_OLD', 'Update Harness on Phone.', 'too_old'],
      // One from before the account's rules judges by its tab rule alone: a teammate outside the sender's tab is refused.
      [() => Promise.reject(new RefusedError('NOT_IN_TAB', 'pixel is not in this tab')), 'TOO_OLD', 'Update Harness on Phone.', 'too_old'],
      // Only a request that never left this computer proves no key was pressed.
      [() => Promise.reject(new NotSentError('NO_PEER_LINK', 'That machine is not paired with this one.')), 'OFFLINE', 'phone\'s computer is offline.', 'offline'],
      [() => Promise.reject(new NotSentError('MACHINE_UNAVAILABLE', 'That machine is unavailable.')), 'OFFLINE', 'phone\'s computer is offline.', 'offline'],
      [() => Promise.reject(new NotSentError('NOT_PAIRED', 'That machine is unavailable.')), 'OFFLINE', 'phone\'s computer is offline.', 'offline'],
      [() => Promise.reject(new NotSentError('DAEMON_UNREACHABLE', 'Harness is not running.')), 'OFFLINE', 'phone\'s computer is offline.', 'offline'],
      [() => Promise.reject(new NotSentError('DISCONNECTED', 'The daemon connection closed.')), 'OFFLINE', 'phone\'s computer is offline.', 'offline'],
      // The line closed after the request left, or the other computer failed on its own: the keys may be in.
      [() => Promise.reject(new MessageError('DISCONNECTED', 'The daemon connection closed.')), 'UNCONFIRMED', UNCONFIRMED_TEXT, 'unconfirmed'],
      [() => Promise.reject(new MessageError('DAEMON_UNREACHABLE', 'Harness is not running.')), 'UNCONFIRMED', UNCONFIRMED_TEXT, 'unconfirmed'],
      [() => Promise.reject(new RefusedError('MESSAGES_UNAVAILABLE', 'Agent Messages are unavailable right now.')), 'UNCONFIRMED', UNCONFIRMED_TEXT, 'unconfirmed'],
      [() => Promise.reject(new RefusedError('INTERNAL', 'INTERNAL')), 'UNCONFIRMED', UNCONFIRMED_TEXT, 'unconfirmed'],
      [() => Promise.reject(new Error('socket hang up')), 'UNCONFIRMED', UNCONFIRMED_TEXT, 'unconfirmed'],
      [() => Promise.reject(new MessageError('UNCONFIRMED', 'The daemon did not answer in time.')), 'UNCONFIRMED', UNCONFIRMED_TEXT, 'unconfirmed'],
      // An answer that is not `sent` says nothing of the keys: they may have gone in.
      [() => Promise.resolve({ ok: true }), 'UNCONFIRMED', UNCONFIRMED_TEXT, 'unconfirmed'],
    ]
    for (const [answer, code, text, reason] of cases) {
      const t = setup({ ask: vi.fn(answer) })
      await expect(t.send({ pane: '%1', to: 'phone', keys: ['Esc'] })).rejects.toMatchObject({ code, message: text })
      const to = { machineId: 'm2', agentId: 'phone', name: 'phone' }
      expect(t.record.mock.calls).toEqual([[{ id: 'm0000001', tabId: 'app', from, to, keys: ['Esc'], at: T0, tabs: [] }, { error: code }, text]])
      expect(t.count.mock.calls).toEqual([[`agent_keys_refused_${reason}`]])
      expect(t.log.mock.calls).toEqual([[keysLogLine('sent', ['Esc'], code)]])
    }
  })

  it('forgets the teammate\'s engine once its computer said it changed', async () => {
    const t = setup({ ask: vi.fn(() => Promise.reject(new RefusedError('CHANGED', 'pixel changed, ask again.'))) })
    await expect(t.send({ pane: '%1', to: 'phone', keys: ['Esc'] })).rejects.toMatchObject({ code: 'CHANGED' })
    expect(t.forget.mock.calls).toEqual([[phone.member]])
    const other = setup({ ask: vi.fn(() => Promise.reject(new RefusedError('NOT_RUNNING', 'pixel is not running.'))) })
    await expect(other.send({ pane: '%1', to: 'phone', keys: ['Esc'] })).rejects.toMatchObject({ code: 'NOT_RUNNING' })
    expect(other.forget).not.toHaveBeenCalled()
  })

  it('a fault of its own is counted and logged once, and thrown as it was', async () => {
    const fault = new Error('store full')
    const t = setup({ mates: () => Promise.reject(fault) })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toBe(fault)
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_other']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', ['Enter'], 'MESSAGES_UNAVAILABLE')]])
  })

  it('logs one line per command, with no name or id', async () => {
    const t = setup()
    await t.send({ pane: '%1', to: 'api', keys: ['2', 'Enter'] })
    await t.send({ pane: '%1', to: 'phone', keys: ['Esc'] }).catch(() => {})
    await t.send({ pane: '%1', to: 'zed', keys: ['Up'] }).catch(() => {})
    expect(t.log).toHaveBeenCalledTimes(3)
    for (const [line] of t.log.mock.calls) expect(line).not.toMatch(/lead|api|phone|zed|m1|m2|m000|Mac|Phone/)
  })
})

describe('metricOf', () => {
  it('every code counts a measure the contract names', () => {
    const reasons: Record<KeysCode, string> = {
      USAGE: 'usage', BAD_KEY: 'bad_key', ONE_DIGIT: 'digits', TOO_MANY_KEYS: 'too_many', RATE_LIMITED: 'rate',
      NOT_IN_ACCOUNT: 'not_yours', UNKNOWN_RECIPIENT: 'not_in_tab', OTHER_ACCOUNT: 'not_yours',
      THEIR_TAB: 'not_yours', NOT_YOURS: 'not_yours', TOO_OLD: 'too_old', CHANGED: 'changed', OFFLINE: 'offline',
      UNCONFIRMED: 'unconfirmed', NOT_RUNNING: 'not_running', KEY_NOT_TAKEN: 'not_taken', PANE_BUSY: 'busy', TEAMMATE_OFF: 'off', DIRECTORY_UNAVAILABLE: 'other',
    }
    const all = { ...reasons, NOT_A_HARNESS: 'other', MESSAGES_OFF: 'off', AMBIGUOUS_RECIPIENT: 'other', MESSAGES_UNAVAILABLE: 'other' }
    for (const [code, reason] of Object.entries(all)) {
      expect(metricOf(code), code).toBe(`agent_keys_refused_${reason}`)
      expect(PRODUCT_USAGE_AGENT_KEYS_METRICS, code).toContain(metricOf(code))
    }
    expect(metricOf('sent')).toBe('agent_keys_sent')
    expect(metricOf('NOT_IN_ACCOUNT')).toBe('agent_keys_refused_not_yours')
    expect(metricOf('OTHER_ACCOUNT')).toBe('agent_keys_refused_not_yours')
    expect(metricOf('UNKNOWN_RECIPIENT')).toBe('agent_keys_refused_not_in_tab')
    // A name on the object's prototype is no code.
    expect(metricOf('toString')).toBe('agent_keys_refused_other')
  })
})
