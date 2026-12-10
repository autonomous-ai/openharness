import { describe, expect, it, vi } from 'vitest'
import { PRODUCT_USAGE_AGENT_KEYS_METRICS } from '../lib/productUsageContract.js'
import type { RegisteredSession } from '../lib/registry.js'
import type { Directory, DirectoryTab, Member } from './directory.js'
import { KEYS_TIMES, KeyRate, keysLogLine, type KeyPressRequest, type KeyPressResult, type KeysCode } from './keys.js'
import { createKeySend, metricOf, type KeySendDeps, type Mate } from './keySend.js'
import { MessageError } from './model.js'
import { NotSentError, RefusedError } from './rpc.js'

/* The leader's computer for `harness keys` (docs/plans/2026-12-08-leader-sends-keys-design.md): it checks a command
 * whole, names the teammate as `harness send` does, and hands it to the teammate's computer, here or over the relay. */

const LIST = 'Enter, Esc, Up, Down, Left, Right, Tab, 0-9'
const UNCONFIRMED_TEXT = 'phone may have taken the keys: read it with harness show before pressing again'
const T0 = 1_000_000

const lead: Member = { machineId: 'm1', agentId: 'lead' }
const api: Mate = { member: { machineId: 'm1', agentId: 'api' }, name: 'api', engine: 'claude', known: true }
const phone: Mate = { member: { machineId: 'm2', agentId: 'phone' }, name: 'phone', engine: 'codex', known: false }
const app: DirectoryTab = { id: 'app', name: 'app', named: true, panes: [lead, api.member, phone.member], leader: lead }
const directory: Directory = { revision: 1, machines: new Map([['m1', 'Mac'], ['m2', 'Phone']]), tabs: [app] }
const from = { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'claude', machine: 'Mac' }

function setup(over: Partial<KeySendDeps> = {}) {
  let clock = T0, ids = 0
  const rate = new KeyRate()
  const take = vi.spyOn(rate, 'take')
  const pressHere = vi.fn(async (_request: KeyPressRequest): Promise<KeyPressResult> => ({ state: 'sent' }))
  const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => ({ state: 'sent' }))
  const refresh = vi.fn(async (): Promise<Directory | null> => directory)
  const record = vi.fn(), count = vi.fn(), log = vi.fn(), forget = vi.fn()
  const deps: KeySendDeps = {
    self: () => 'm1',
    sender: (pane) => (pane === '%1' ? { agentId: 'lead', engine: 'claude' } as RegisteredSession : null),
    on: () => true,
    offText: 'Agent Messages are off.',
    refresh,
    mates: async () => [api, phone],
    ownName: () => 'lead',
    match: (name, mates) => mates.filter((m) => m.name.startsWith(name.toLowerCase())),
    tabOf: () => app,
    way: (member) => (member.accountId ? 'foreign' : member.machineId === 'm1' ? 'here' : 'relay'),
    pressHere, ask, rate, record, count, log, forget,
    now: () => clock,
    newId: () => `m000000${++ids}`,
    machine: () => 'Mac',
    ...over,
  }
  return { send: createKeySend(deps), pressHere, ask, refresh, record, count, log, take, forget, tick: (ms: number) => { clock += ms } }
}

describe('createKeySend', () => {
  it('presses a teammate here', async () => {
    const t = setup()
    await expect(t.send({ pane: '%1', to: 'api', keys: ['2', 'enter'] })).resolves.toEqual({ id: 'm0000001', state: 'sent' })
    expect(t.pressHere.mock.calls).toEqual([[{ id: 'm0000001', from, to: { machineId: 'm1', agentId: 'api', name: 'api' }, keys: ['2', 'Enter'], engine: 'claude' }]])
    expect(t.ask).not.toHaveBeenCalled()
    // The receiving side here records it, as on any other computer.
    expect(t.record).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_sent']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', 'app', ['2', 'Enter'], 'ok')]])
  })

  it('says what this computer\'s pane refused, as another computer\'s refusal reads', async () => {
    const t = setup()
    t.pressHere.mockResolvedValueOnce({ error: 'KEY_NOT_TAKEN' })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['2', 'Enter'] })).rejects.toMatchObject({ code: 'KEY_NOT_TAKEN', message: 'api\'s terminal did not take the keys' })
    expect(t.record).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_not_taken']])
    // A pane held by another write: nothing pressed, counted as its own reason.
    t.pressHere.mockResolvedValueOnce({ error: 'PANE_BUSY' })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'PANE_BUSY', message: 'api\'s pane is busy: try again' })
    expect(t.count.mock.calls.at(-1)).toEqual(['agent_keys_refused_busy'])
  })

  it('asks another of the person\'s machines with press', async () => {
    const t = setup()
    await expect(t.send({ pane: '%1', to: 'phone', keys: ['Esc'] })).resolves.toEqual({ id: 'm0000001', state: 'sent' })
    const to = { machineId: 'm2', agentId: 'phone', name: 'phone' }
    // No engine: this computer does not know the teammate's, so its own computer does not check it.
    expect(t.ask.mock.calls).toEqual([['m2', { action: 'press', id: 'm0000001', from, to, keys: ['Esc'] }, KEYS_TIMES.ask]])
    expect(t.pressHere).not.toHaveBeenCalled()
    expect(t.record.mock.calls).toEqual([[{ id: 'm0000001', tabId: 'app', from, to, keys: ['Esc'], at: T0 }, { state: 'sent' }]])
    expect(t.count.mock.calls).toEqual([['agent_keys_sent']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', 'app', ['Esc'], 'ok')]])
  })

  it('refuses before anything is sent', async () => {
    const cases: Array<[unknown, Record<string, unknown>, string, string]> = [
      [['Enter', 'Space'], { code: 'BAD_KEY', message: `Space is not a key harness keys sends: ${LIST}` }, 'agent_keys_refused_bad_key', 'BAD_KEY'],
      [['1', '2'], { code: 'ONE_DIGIT', message: 'one digit per command' }, 'agent_keys_refused_digits', 'ONE_DIGIT'],
      [Array(17).fill('Down'), { code: 'TOO_MANY_KEYS', message: 'at most 16 keys' }, 'agent_keys_refused_too_many', 'TOO_MANY_KEYS'],
      [[], { code: 'USAGE' }, 'agent_keys_refused_usage', 'USAGE'],
    ]
    for (const [keys, refusal, metric, code] of cases) {
      const t = setup()
      await expect(t.send({ pane: '%1', to: 'api', keys })).rejects.toMatchObject(refusal)
      expect(t.count.mock.calls).toEqual([[metric]])
      // No key is logged for a command whose keys are not all listed: what was typed may be anything.
      expect(t.log.mock.calls).toEqual([[keysLogLine('sent', '-', [], code)]])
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
    await expect(t.send({ pane: '%9', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'NOT_A_HARNESS',
      message: 'This pane is not a harness Harness knows. Run harness keys from an agent\'s pane.' })
    await expect(t.send({ to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'NOT_A_HARNESS' })
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_other'], ['agent_keys_refused_other']])
    expect(t.log.mock.calls[0]).toEqual([keysLogLine('sent', '-', ['Enter'], 'NOT_A_HARNESS')])
    expect(t.refresh).not.toHaveBeenCalled()
  })

  it('Agent Messages off here', async () => {
    const t = setup({ on: () => false })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'MESSAGES_OFF', message: 'Agent Messages are off.' })
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_off']])
    expect(t.refresh).not.toHaveBeenCalled()
  })

  it('asks the teammate\'s computer only while the command has its whole time left', async () => {
    const spare = KEYS_TIMES.send - KEYS_TIMES.ask
    for (const [to, slow, sent] of [['api', spare, true], ['phone', spare, true], ['api', spare + 1, false], ['phone', spare + 1, false]] as const) {
      let clock = T0
      // The tabs and the names read slowly: the backend, or a teammate's computer asked for its names.
      const t = setup({ now: () => clock, mates: async () => { clock += slow; return [api, phone] } })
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

  it('refuses a teammate not the person\'s own', async () => {
    for (const [way, refusal] of [
      ['shared', { code: 'NOT_YOURS' }],
      ['foreign', { code: 'OTHER_ACCOUNT', message: 'api is another account\'s.' }],
    ] as const) {
      const t = setup({ way: () => way })
      await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject(refusal)
      expect(t.count.mock.calls).toEqual([['agent_keys_refused_not_yours']])
      for (const spy of [t.pressHere, t.ask, t.record, t.take]) expect(spy).not.toHaveBeenCalled()
    }
  })

  it('in the person\'s own tab shared with another account, presses the person\'s own teammate', async () => {
    const bob: Mate = { member: { machineId: 'mB', agentId: 'bob', accountId: 'u-bob' }, name: 'bob', engine: 'claude', known: true }
    const web: Mate = { member: { machineId: 'm1', agentId: 'web' }, name: 'web', engine: 'codex', known: true }
    const shared: DirectoryTab = { ...app, sharedTabId: 's-app', panes: [lead, api.member, bob.member] }
    // `web` is listed with the leader only in a tab another account owns: no tab of this account's lists both.
    const t = setup({ mates: async () => [api, bob, web], tabOf: (_me, mate) => (mate.agentId === 'web' ? null : shared) })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).resolves.toEqual({ id: 'm0000001', state: 'sent' })
    expect(t.pressHere).toHaveBeenCalledTimes(1)
    // Another account's harness in the person's own tab: its computer is that account's.
    await expect(t.send({ pane: '%1', to: 'bob', keys: ['Enter'] })).rejects.toMatchObject({ code: 'OTHER_ACCOUNT', message: 'bob is another account\'s.' })
    // The person's own harness, listed with the leader only in another account's tab.
    await expect(t.send({ pane: '%1', to: 'web', keys: ['Enter'] })).rejects.toMatchObject({ code: 'THEIR_TAB', message: 'web is in another account\'s tab, not yours' })
    expect(t.pressHere).toHaveBeenCalledTimes(1)
    expect(t.ask).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_refused_not_yours'], ['agent_keys_refused_not_yours']])
  })

  it('Agent Messages turned off while the names were learned leaves no tab, said as off', async () => {
    let on = true
    const t = setup({ on: () => on, mates: async () => { on = false; return [api] }, tabOf: () => null })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toMatchObject({ code: 'MESSAGES_OFF', message: 'Agent Messages are off.' })
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_off']])
  })

  it('names a teammate not in the tab with the spec\'s words', async () => {
    const t = setup()
    await expect(t.send({ pane: '%1', to: 'zed', keys: ['Enter'] })).rejects.toMatchObject({ code: 'UNKNOWN_RECIPIENT',
      message: 'No harness named "zed" in your account. harness send lists them.' })
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_not_in_tab']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', '-', ['Enter'], 'UNKNOWN_RECIPIENT')]])
  })

  it('a name two teammates could be is refused with send\'s words', async () => {
    const apx: Mate = { member: { machineId: 'm1', agentId: 'apx' }, name: 'apx', engine: 'claude', known: true }
    const t = setup({ mates: async () => [api, apx] })
    await expect(t.send({ pane: '%1', to: 'ap', keys: ['Enter'] })).rejects.toMatchObject({ code: 'AMBIGUOUS_RECIPIENT',
      message: '"ap" could be api or apx. Use more of the name.' })
    expect(t.pressHere).not.toHaveBeenCalled()
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_other']])
  })

  it('60 keys a minute', async () => {
    const t = setup()
    const sixteen = Array(16).fill('Down')
    for (let i = 0; i < 3; i++) await expect(t.send({ pane: '%1', to: 'api', keys: sixteen })).resolves.toMatchObject({ state: 'sent' })
    await expect(t.send({ pane: '%1', to: 'api', keys: sixteen })).rejects.toMatchObject({ code: 'RATE_LIMITED', message: '60 keys a minute: try again in 60 s' })
    expect(t.pressHere).toHaveBeenCalledTimes(3)
    expect(t.take).toHaveBeenCalledTimes(3)
    expect(t.count.mock.calls.at(-1)).toEqual(['agent_keys_refused_rate'])
    t.tick(60_000)
    await expect(t.send({ pane: '%1', to: 'api', keys: sixteen })).resolves.toMatchObject({ state: 'sent' })
  })

  it('says what another machine said, in this computer\'s words', async () => {
    const cases: Array<[() => Promise<Record<string, unknown>>, KeysCode, string, string]> = [
      [() => Promise.reject(new RefusedError('NOT_LEADER', 'not the tab\'s leader')), 'NOT_LEADER', 'Only a harness that leads a tab presses keys.', 'not_leader'],
      [() => Promise.reject(new RefusedError('LEADS_TAB', 'pixel leads a tab: ask the person.')), 'LEADS_TAB', 'phone leads a tab: ask the person.', 'leads_tab'],
      // That machine names the teammate by its own name for it; this one says it by the name the leader typed.
      [() => Promise.reject(new RefusedError('CHANGED', 'pixel changed, ask again')), 'CHANGED', 'phone changed, ask again', 'changed'],
      [() => Promise.reject(new RefusedError('KEY_NOT_TAKEN', 'pixel\'s terminal did not take Esc')), 'KEY_NOT_TAKEN', 'phone\'s terminal did not take the keys', 'not_taken'],
      [() => Promise.reject(new RefusedError('UNKNOWN_ACTION', 'Unknown Agent Messages request.')), 'TOO_OLD', 'Update Harness on phone\'s computer.', 'too_old'],
      [() => Promise.reject(new RefusedError('UNSUPPORTED', 'UNSUPPORTED')), 'TOO_OLD', 'Update Harness on phone\'s computer.', 'too_old'],
      // Only a request that never left this computer proves no key was pressed.
      [() => Promise.reject(new NotSentError('NO_PEER_LINK', 'That machine is not paired with this one.')), 'OFFLINE', 'phone\'s computer is offline', 'offline'],
      [() => Promise.reject(new NotSentError('MACHINE_UNAVAILABLE', 'That machine is unavailable.')), 'OFFLINE', 'phone\'s computer is offline', 'offline'],
      [() => Promise.reject(new NotSentError('NOT_PAIRED', 'That machine is unavailable.')), 'OFFLINE', 'phone\'s computer is offline', 'offline'],
      [() => Promise.reject(new NotSentError('DAEMON_UNREACHABLE', 'Harness is not running.')), 'OFFLINE', 'phone\'s computer is offline', 'offline'],
      [() => Promise.reject(new NotSentError('DISCONNECTED', 'The daemon connection closed.')), 'OFFLINE', 'phone\'s computer is offline', 'offline'],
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
      expect(t.record.mock.calls).toEqual([[{ id: 'm0000001', tabId: 'app', from, to, keys: ['Esc'], at: T0 }, { error: code }, text]])
      expect(t.count.mock.calls).toEqual([[`agent_keys_refused_${reason}`]])
      expect(t.log.mock.calls).toEqual([[keysLogLine('sent', 'app', ['Esc'], code)]])
    }
  })

  it('forgets the teammate\'s engine once its computer said it changed', async () => {
    const t = setup({ ask: vi.fn(() => Promise.reject(new RefusedError('CHANGED', 'pixel changed, ask again'))) })
    await expect(t.send({ pane: '%1', to: 'phone', keys: ['Esc'] })).rejects.toMatchObject({ code: 'CHANGED' })
    expect(t.forget.mock.calls).toEqual([[phone.member]])
    const other = setup({ ask: vi.fn(() => Promise.reject(new RefusedError('NOT_LEADER', 'not the tab\'s leader'))) })
    await expect(other.send({ pane: '%1', to: 'phone', keys: ['Esc'] })).rejects.toMatchObject({ code: 'NOT_LEADER' })
    expect(other.forget).not.toHaveBeenCalled()
  })

  it('a fault of its own is counted and logged once, and thrown as it was', async () => {
    const fault = new Error('store full')
    const t = setup({ mates: () => Promise.reject(fault) })
    await expect(t.send({ pane: '%1', to: 'api', keys: ['Enter'] })).rejects.toBe(fault)
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_other']])
    expect(t.log.mock.calls).toEqual([[keysLogLine('sent', '-', ['Enter'], 'MESSAGES_UNAVAILABLE')]])
  })

  it('logs one line per command, with no name or id', async () => {
    const t = setup()
    await t.send({ pane: '%1', to: 'api', keys: ['2', 'Enter'] })
    await t.send({ pane: '%1', to: 'phone', keys: ['Esc'] }).catch(() => {})
    await t.send({ pane: '%1', to: 'zed', keys: ['Up'] }).catch(() => {})
    expect(t.log).toHaveBeenCalledTimes(3)
    for (const [line] of t.log.mock.calls) expect(line).not.toMatch(/lead|api|phone|zed|m1|m2|m000/)
  })
})

describe('metricOf', () => {
  it('every code counts a measure the contract names', () => {
    const reasons: Record<KeysCode, string> = {
      USAGE: 'usage', BAD_KEY: 'bad_key', ONE_DIGIT: 'digits', TOO_MANY_KEYS: 'too_many', RATE_LIMITED: 'rate',
      NOT_LEADER: 'not_leader', LEADS_TAB: 'leads_tab', UNKNOWN_RECIPIENT: 'not_in_tab', OTHER_ACCOUNT: 'not_yours',
      THEIR_TAB: 'not_yours', NOT_YOURS: 'not_yours', TOO_OLD: 'too_old', CHANGED: 'changed', OFFLINE: 'offline',
      UNCONFIRMED: 'unconfirmed', NOT_RUNNING: 'not_running', KEY_NOT_TAKEN: 'not_taken', PANE_BUSY: 'busy', TEAMMATE_OFF: 'off', DIRECTORY_UNAVAILABLE: 'other',
    }
    const all = { ...reasons, NOT_A_HARNESS: 'other', MESSAGES_OFF: 'off', AMBIGUOUS_RECIPIENT: 'other', MESSAGES_UNAVAILABLE: 'other' }
    for (const [code, reason] of Object.entries(all)) {
      expect(metricOf(code), code).toBe(`agent_keys_refused_${reason}`)
      expect(PRODUCT_USAGE_AGENT_KEYS_METRICS, code).toContain(metricOf(code))
    }
    expect(metricOf('sent')).toBe('agent_keys_sent')
    expect(metricOf('LEADS_TAB')).toBe('agent_keys_refused_leads_tab')
    expect(metricOf('OTHER_ACCOUNT')).toBe('agent_keys_refused_not_yours')
    expect(metricOf('UNKNOWN_RECIPIENT')).toBe('agent_keys_refused_not_in_tab')
    // A name on the object's prototype is no code.
    expect(metricOf('toString')).toBe('agent_keys_refused_other')
  })
})
