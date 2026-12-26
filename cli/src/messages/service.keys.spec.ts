import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Asker } from '../core/api.js'
import { TabSessions } from '../gateway/tabKey.js'
import { b64e, newIdentity } from '../lib/e2ee/core.js'
import type { RegisteredSession } from '../lib/registry.js'
import { HarnessGrantStore, writable } from '../sharing/grants.js'
import { setAgentSettingsForTest, signedOutForTest } from '../testing/agentSettings.js'
import { fakeCore } from '../testing/fakeCore.js'
import { ConsentStore } from './consentStore.js'
import type { Member } from './directory.js'
import { KEYS_TIMES, keysLogLine } from './keys.js'
import { MessageError } from './model.js'
import { RosterStore } from './rosterStore.js'
import { RefusedError, refusalOf, type Rpc } from './rpc.js'
import { FRESH_MS } from './directory.js'
import { startAgentMessages, WHO_MS } from './service.js'
import { MessageStore } from './store.js'
import { resign, shareIdOf } from './sharedTabsFixtures.js'

/* `harness keys` through Agent Messages (docs/plans/2026-12-10-account-agent-messages-design.md section 6,
 * docs/plans/2026-12-11-remove-tab-leader-design.md): the sender's computer takes the command from its pane (`keys`), the
 * target's computer presses it (`press_keys`, from another of the person's computers, which the relay's record names), and
 * each end's tabs' history and the windows' frame carry the keys. */

let root: string
let logged: string[]
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agent-keys-'))
  setAgentSettingsForTest(root, { agentMessages: true })
  logged = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
})
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); signedOutForTest() })

const OWNER_LOCAL: Asker = { local: true, owner: true }
/** Another of the person's computers, over its own link: the relay's record names it, as the core hands it over. */
const relayed = (machineId: string, label: string): Asker => ({ local: false, owner: true, machine: { machineId, label } })
const STUDIO = relayed('m1', 'studio'), LAPTOP = relayed('m2', 'laptop'), DESK = relayed('m3', 'desk')
/** A pairing record that carries no machine id: the relay names no computer. */
const NO_MACHINE: Asker = { local: false, owner: true }
/** The spec's lines (section 10), copied here to check the words the person reads. */
const NOT_FROM_ASKER = 'That request did not come from the computer it names.'
const NOT_IN_ACCOUNT = 'Only a harness in your account\'s tabs presses keys.'
const session = (agentId: string, pane: string, engine = 'claude', title = agentId) =>
  ({ agentId, sessionId: `s-${agentId}`, engine, cwd: `/work/${agentId}`, tmuxPane: pane, runtimes: [{ backend: 'tmux', paneId: pane }], active: true, title }) as unknown as RegisteredSession

const lead: Member = { machineId: 'm1', agentId: 'lead' }
const api: Member = { machineId: 'm1', agentId: 'api' }
const phone: Member = { machineId: 'm2', agentId: 'phone' }
const builder: Member = { machineId: 'm2', agentId: 'builder' }
const pm: Member = { machineId: 'm2', agentId: 'pm' }
const fromLead = { ...lead, name: 'lead-lead', engine: 'codex', machine: 'studio' }
const fromApi = { ...api, name: 'api-api', engine: 'claude', machine: 'studio' }
const fromPhone = { ...phone, name: 'phone-phon', engine: 'claude', machine: 'laptop' }
const fromPm = { ...pm, name: 'pm-pm', engine: 'claude', machine: 'laptop' }
const toApi = { ...api, name: 'api-api' }
const toBuilder = { ...builder, name: 'builder-buil' }
const ID = /^m[0-9a-z]{7}$/
const SHARE_A = shareIdOf('u-alice', 'app')
/** Carol's tab, which this account joined. */
const THEIRS = 'c'.repeat(24)
/** The desk tab this account's Desktop shows Carol's tab in (shared_tabs_model.dart `memberDeskTabId`). */
const THEIRS_DESK = '6b254f710b5fea86c299aa2f174000c8'
const at = '2026-10-15T00:00:00.000Z'
/** m2's harnesses that run, as its `who` answers them. */
const M2_AGENTS = [session('builder', '%1'), session('pm', '%2'), session('phone', '%3')]
/** Each computer's harnesses that run, unless a test says: m1's by default. */
const M1_AGENTS = [session('lead', '%1', 'codex'), session('api', '%2'), session('web', '%3')]
const AGENTS_OF: Record<string, RegisteredSession[]> = { m1: M1_AGENTS, m2: M2_AGENTS }

/** `leader`: the harness a backend from before #5165 still names to lead the tab; nothing decides by it. */
interface Tab { id: string; name: string; panes: Member[]; leader?: Member | null }
/** Two tabs of the account: `app` on m1, whose setting names lead to lead it, and `web` on m2, whose setting names pm. */
const ACROSS: Tab[] = [{ id: 'app', name: 'app', panes: [lead, api], leader: lead }, { id: 'web', name: 'web', panes: [builder, pm], leader: pm }]

interface Setup {
  /** This computer: m1 unless said. */
  machineId?: string
  agents?: RegisteredSession[]
  panes?: Member[]
  /** The account's tabs, in place of `app` alone. */
  tabs?: Tab[]
  rpc?: Rpc
  /** This account shares tab `app` from its other computer, m2, and the roster lists Bob's `bob` on his machine. */
  bob?: boolean
  /** This account is in Carol's tab: its roster lists this computer's `lead` and `api`, each added from here, and
   *  Carol's `web`. */
  theirs?: boolean
  /** The shares read lists Carol's tab, which this account joined, with no key of hers pinned here: no roster of it is
   *  held. */
  joined?: boolean
  /** The account signed in here, as the core tells it, when it does. */
  identity?: () => Promise<{ accountId: string; email: string } | null>
}

function setup(over: Setup = {}) {
  let clock = 1_000_000
  const machineId = over.machineId ?? 'm1'
  const agents = over.agents ?? M1_AGENTS
  const tabs: Tab[] = over.tabs ?? [{ id: 'app', name: 'app', panes: over.panes ?? [lead, api, phone] }]
  const machines = [{ machineId: 'm1', name: 'studio' }, { machineId: 'm2', name: 'laptop' }, { machineId: 'm3', name: 'desk' }]
  const directory = { revision: 4, machines, tabs }
  const stateDir = join(root, `state-${machineId}`)
  const shares: unknown[] = []
  let shared = {}
  if (over.bob) {
    // Signed by m2, the computer the tab is shared from, and pinned here as this account's other computer's key.
    const m2 = newIdentity(), bob = newIdentity()
    const own = (m: Member) => ({ accountId: 'u-alice', machineId: m.machineId, machinePublicKey: b64e(m2.pub), agentId: m.agentId, name: m.agentId, engine: 'claude' })
    const signed = resign(m2, { sharedTabId: SHARE_A, version: 3, name: 'app', leader: null, invites: [],
      members: [{ accountId: 'u-bob', email: 'bob@y.io', name: 'Bob', acceptedAt: at }],
      owner: { accountId: 'u-alice', email: 'alice@x.io', machineId: 'm2', machinePublicKey: b64e(m2.pub) },
      harnesses: [own(lead), own(api), own(phone), { accountId: 'u-bob', machineId: 'mB', machinePublicKey: b64e(bob.pub), agentId: 'bob', name: 'bob', engine: 'claude' }] })
    const store = new RosterStore(join(stateDir, 'shared-tabs.json'))
    store.pin(SHARE_A, b64e(m2.pub))
    store.offer(signed)
    shares.push({ sharedTabId: SHARE_A, owner: true, ownerEmail: 'alice@x.io', ownerMachineId: 'm2', version: 3, roster: signed, tabId: 'app',
      members: [{ userId: 'u-bob', email: 'bob@y.io', acceptedAt: at }], invites: [] })
    const identity = newIdentity()
    shared = { identity: async () => ({ accountId: 'u-alice', email: 'alice@x.io' }), tabKey: new TabSessions(() => identity, () => machineId),
      tabRelay: { open: vi.fn(async () => {}), send: vi.fn(async () => true), close: vi.fn() } }
  }
  if (over.theirs) {
    const identity = newIdentity(), carol = newIdentity()
    const own = (m: Member) => ({ accountId: 'u-alice', machineId: m.machineId, machinePublicKey: b64e(identity.pub), agentId: m.agentId, name: m.agentId, engine: 'claude' })
    const signed = resign(carol, { sharedTabId: THEIRS, version: 3, name: 'theirs', leader: null, invites: [],
      members: [{ accountId: 'u-alice', email: 'alice@x.io', name: 'Alice', acceptedAt: at }],
      owner: { accountId: 'u-carol', email: 'carol@z.io', machineId: 'mc', machinePublicKey: b64e(carol.pub) },
      harnesses: [own(lead), own(api), { accountId: 'u-carol', machineId: 'mc', machinePublicKey: b64e(carol.pub), agentId: 'c0c00001', name: 'web', engine: 'codex' }] })
    const store = new RosterStore(join(stateDir, 'shared-tabs.json'))
    store.pin(THEIRS, b64e(carol.pub))
    store.offer(signed)
    const consent = new ConsentStore(join(stateDir, 'shared-tabs-consent.json'))
    for (const m of [lead, api]) consent.grant(THEIRS, m.machineId, m.agentId, true)
    shares.push({ sharedTabId: THEIRS, owner: false, ownerEmail: 'carol@z.io', ownerMachineId: 'mc', version: 3, roster: signed })
    shared = { identity: async () => ({ accountId: 'u-alice', email: 'alice@x.io' }), tabKey: new TabSessions(() => identity, () => machineId),
      tabRelay: { open: vi.fn(async () => {}), send: vi.fn(async () => true), close: vi.fn() } }
  }
  if (over.joined) {
    const identity = newIdentity()
    shares.push({ sharedTabId: THEIRS, owner: false, ownerEmail: 'carol@z.io', ownerMachineId: 'mc', version: 3, roster: null })
    shared = { identity: async () => ({ accountId: 'u-alice', email: 'alice@x.io' }), tabKey: new TabSessions(() => identity, () => machineId),
      tabRelay: { open: vi.fn(async () => {}), send: vi.fn(async () => true), close: vi.fn() } }
  }
  if (over.identity) shared = { ...shared, identity: over.identity }
  const ok = (data: unknown) => ({ status: 200, body: { success: true, data } })
  const backend = vi.fn(async (_method: string, path: string) => path === '/api/agent-messages' ? ok(directory)
    : path === '/api/agent-messages/shares' ? ok({ shares }) : path === '/api/agent-messages/invites' ? ok({ invites: [] })
      : { status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'no' } } })
  const rpcCalls: Array<[string, Record<string, unknown>]> = []
  const pressTimes: Array<number | undefined> = []
  const rpc: Rpc = async (target, payload, timeoutMs) => {
    rpcCalls.push([target.machineId, payload])
    if (payload.action === 'press_keys') pressTimes.push(timeoutMs)
    if (over.rpc) return over.rpc(target, payload)
    // An updated computer: its answer carries the account mark.
    if (payload.action === 'who') {
      const ids = payload.agentIds as string[]
      return { agents: (AGENTS_OF[target.machineId] ?? []).filter((s) => ids.includes(s.agentId)).map((s) => ({ agentId: s.agentId, name: s.agentId, engine: s.engine })),
        accountScope: true }
    }
    if (payload.action === 'press_keys') return { state: 'sent' }
    return {}
  }
  /** This computer's key door (`agent_keys`), as keyPress.ts `localDoor` answers it. */
  const pressKeys = vi.fn(async (_agentId: string, _keys: string[], _by: { engine: string; deadlineMs: number }): Promise<Record<string, unknown>> => ({ ok: true }))
  const count = vi.fn()
  const windows: Array<{ type: string; payload: Record<string, unknown> }> = []
  const core = fakeCore({
    dataDir: root,
    count,
    daemon: { machineId: () => machineId, port: 18473 },
    agents: { live: () => agents, displayName: (s) => (s as unknown as { title: string }).title, terminalAvailable: () => true },
    account: { backend, ...shared },
    clients: { windows: (frame) => { windows.push(frame as { type: string; payload: Record<string, unknown> }) } },
  })
  const service = startAgentMessages(core, { stateDir, inboxRoot: join(root, `inbox-${machineId}`), rpc, pressKeys, now: () => clock, answerWaitMs: 0, ownAgents: async () => [],
    watchSetting: () => () => {}, project: async () => null, tasks: async () => { throw new MessageError('GH_MISSING') } })
  // No service outlives its test: one left running pushes, hears and asks during the tests after it.
  onTestFinished(() => service.stop())
  // The answer as another computer hears it: a local asker also hears its line's kind and parts (#5378), which
  // service.spec.ts's own case reads.
  const ask = async (payload: Record<string, unknown>, asker = OWNER_LOCAL) => {
    const { kind: _kind, fill: _fill, ...answer } = await service.requests.agent_messages!(payload, asker)
    return answer
  }
  const history = async (tabId = 'app') => (await ask({ action: 'history', tabId })).messages as Array<Record<string, unknown>>
  const frames = () => windows.filter((f) => f.type === 'messages_changed').map((f) => f.payload)
  return { service, ask, history, frames, pressKeys, count, rpcCalls, pressTimes, tabs, stateDir, tick: (ms: number) => { clock += ms } }
}

/** Two of the person's computers, m1 asking m2 as the relay does, its record naming m1: a refusal comes back as
 *  RefusedError. */
function pair(over: Setup = {}) {
  const m2 = setup({ ...over, machineId: 'm2', agents: M2_AGENTS })
  const m1 = setup({ ...over, rpc: async (_target, payload) => {
    const answer = await m2.ask(payload, STUDIO)
    if (answer.error !== undefined) throw refusalOf(answer, false)
    return answer
  } })
  return { m1, m2 }
}

/** What the door is given beside the keys: the pane's engine, and when its keys must be pressed by. */
const by = (engine = 'claude') => ({ engine, deadlineMs: expect.any(Number) })

/** A press another of the person's computers hands over: `phone@m2` to `api` here. */
const pressOf = (over: Record<string, unknown> = {}) => ({ action: 'press_keys', id: 'm0000001', from: fromPhone, to: toApi, keys: ['2', 'Enter'], engine: 'claude', ...over })

describe('harness keys, on the sender\'s computer', () => {
  it('a harness presses keys in a teammate\'s pane here', async () => {
    const t = setup()
    const reply = await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['2', 'enter'] })
    expect(reply).toEqual({ id: expect.stringMatching(ID), state: 'sent' })
    const id = reply.id as string
    expect(t.pressKeys.mock.calls).toEqual([['api', ['2', 'Enter'], by()]])
    // The tab's history keeps it as a key command: no text, the keys, and what became of them.
    const history = await t.history()
    expect(history).toEqual([{ id, tabId: 'app', at: expect.any(Number), from: fromLead, to: [toApi], keys: ['2', 'Enter'],
      statuses: [expect.objectContaining({ machineId: 'm1', agentId: 'api', state: 'delivered' })] }])
    expect(history[0]).not.toHaveProperty('text')
    // The windows hear it once, already pressed: Desktop marks a pane once per id (agent_messages.dart `_remember`), so a
    // first frame that said queued would leave the `⌨` mark unshown.
    expect(t.frames().filter((f) => f.messageId === id)).toEqual([{ tabId: 'app', messageId: id, at: expect.any(Number),
      from: { machineId: 'm1', agentId: 'lead' }, to: [{ machineId: 'm1', agentId: 'api', state: 'delivered' }], keys: ['2', 'Enter'] }])
    expect(t.count.mock.calls).toEqual([['agent_keys_sent']])
    // One line for the command on this computer, the sender's and the teammate's, with no name.
    expect(logged.filter((line) => line.startsWith('[agent-keys]'))).toEqual([keysLogLine('sent', ['2', 'Enter'], 'ok')])
    // Kept across a restart.
    expect(new MessageStore(t.stateDir).entry(id)?.message.keys).toEqual(['2', 'Enter'])
    // The door takes the terminal's names: Esc is tmux's Escape.
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Esc'] })).toMatchObject({ state: 'sent' })
    expect(t.pressKeys).toHaveBeenLastCalledWith('api', ['Escape'], by())
  })

  it('a harness that leads no tab presses keys in another here, and never in itself', async () => {
    const t = setup()
    expect(await t.ask({ action: 'keys', pane: '%2', to: 'lead', keys: ['Enter'] })).toMatchObject({ state: 'sent' })
    expect(t.pressKeys.mock.calls).toEqual([['lead', ['Enter'], by('codex')]])
    expect(await t.history()).toEqual([expect.objectContaining({ from: fromApi, keys: ['Enter'],
      statuses: [expect.objectContaining({ agentId: 'lead', state: 'delivered' })] })])
    // Its own name is no teammate's (`reach` leaves it out): nothing pressed, counted as a name no harness has.
    expect(await t.ask({ action: 'keys', pane: '%2', to: 'api', keys: ['Enter'] }))
      .toEqual({ error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "api" in your account. harness send lists them.' })
    expect(t.pressKeys).toHaveBeenCalledTimes(1)
    expect(t.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_refused_not_in_tab']])
  })

  it('a harness shared out to a guest under Can control stays the account\'s: it presses keys and takes them', async () => {
    // lead is shared to Bob under Can control, as the Share dialog records it in this computer's sharing file
    // (services/sharing.ts): a harness we share out stays fully ours (docs/plans/2026-12-11-remove-tab-leader-design.md).
    const grants = new HarnessGrantStore(join(root, 'harness-shares.json'))
    const grant = grants.invite({ machineId: 'm1', agentId: 'lead', recipientEmail: 'bob@y.io', name: 'lead', engine: 'codex',
      ownerPublicKey: b64e(newIdentity().pub), expiresAt: '2099-01-01T00:00:00.000Z', permission: 'write' })
    grants.synced(grant.id)
    expect(writable(grants.list('m1', 'lead')[0]!)).toBe(true)
    const t = setup()
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Enter'] })).toMatchObject({ state: 'sent' })
    expect(await t.ask({ action: 'keys', pane: '%2', to: 'lead', keys: ['Enter'] })).toMatchObject({ state: 'sent' })
    expect(await t.ask(pressOf({ to: { ...lead, name: 'lead-lead' }, engine: 'codex' }), LAPTOP)).toEqual({ state: 'sent' })
    expect(t.pressKeys.mock.calls).toEqual([['api', ['Enter'], by()], ['lead', ['Enter'], by('codex')], ['lead', ['2', 'Enter'], by('codex')]])
  })

  it('a teammate on another of the person\'s machines is asked over the relay', async () => {
    const t = setup()
    const reply = await t.ask({ action: 'keys', pane: '%1', to: 'phone', keys: ['Esc'] })
    expect(reply).toEqual({ id: expect.stringMatching(ID), state: 'sent' })
    const to = { ...phone, name: 'phone-phon' }
    expect(t.rpcCalls.filter(([, p]) => p.action === 'press_keys')).toEqual([['m2', { action: 'press_keys', id: reply.id, from: fromLead, to, keys: ['Esc'], engine: 'claude' }]])
    // Longer than the teammate's computer takes to answer, door included.
    expect(t.pressTimes).toEqual([KEYS_TIMES.ask])
    expect(t.pressKeys).not.toHaveBeenCalled()
    // Kept here too, by this computer: the other one keeps its own.
    expect(await t.history()).toEqual([expect.objectContaining({ id: reply.id, to: [to], keys: ['Esc'], statuses: [expect.objectContaining({ machineId: 'm2', state: 'delivered' })] })])
    expect(t.frames().at(-1)).toMatchObject({ messageId: reply.id, to: [{ machineId: 'm2', agentId: 'phone', state: 'delivered' }], keys: ['Esc'] })
  })

  it('keys to a computer without the account mark: Update Harness on <computer>, in a tab too', async () => {
    // m2's Harness is from before the account's rules: its `who` answer carries no mark, and it would judge keys by its tab
    // rule alone, C-c included. phone shares the sender's tab; builder is in `web`.
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, api, phone] }, ACROSS[1]!], rpc: async (_target, payload) => {
      if (payload.action === 'press_keys') throw new RefusedError('UNKNOWN_ACTION')
      return { agents: M2_AGENTS.map((s) => ({ agentId: s.agentId, name: s.agentId, engine: s.engine })) }
    } })
    for (const to of ['phone', 'builder']) {
      expect(await t.ask({ action: 'keys', pane: '%1', to, keys: ['Esc'] })).toEqual({ error: 'TOO_OLD', detail: 'Update Harness on laptop.' })
    }
    expect(t.rpcCalls.filter(([, p]) => p.action === 'press_keys')).toEqual([])
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_too_old'], ['agent_keys_refused_too_old']])
  })

  it('asks the teammate\'s computer for its engine again once it said the teammate changed', async () => {
    let engine = 'claude'
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine, project: 'app' }], accountScope: true }
      if (payload.action === 'press_keys' && payload.engine !== engine) throw new RefusedError('REFUSED', { code: 'CHANGED' })
      return { state: 'sent' }
    } })
    const esc = () => t.ask({ action: 'keys', pane: '%1', to: 'phone', keys: ['Esc'] })
    expect(await esc()).toMatchObject({ state: 'sent' })
    // A "Change agent" there: the engine this computer knew is no longer the pane's.
    engine = 'codex'
    expect(await esc()).toEqual({ error: 'CHANGED', detail: 'phone-phon changed, ask again.' })
    // Asked again at once, inside the minute a name is kept and a computer is asked once: the new engine, and pressed.
    expect(await esc()).toMatchObject({ state: 'sent' })
    expect(t.rpcCalls.filter(([, p]) => p.action === 'press_keys').map(([, p]) => p.engine)).toEqual(['claude', 'claude', 'codex'])
  })

  it('names a teammate as harness send does', async () => {
    // Two harnesses titled `api`: each is told apart by the start of its id, and a name both could be is refused.
    const agents = [session('lead', '%1', 'codex'), session('a1a1a1a1-x', '%2', 'claude', 'api'), session('b2b2b2b2-y', '%3', 'claude', 'api'), session('web', '%4')]
    const panes = [lead, ...['a1a1a1a1-x', 'b2b2b2b2-y', 'web'].map((agentId) => ({ machineId: 'm1', agentId }))]
    const t = setup({ agents, panes })
    const keys = (to: string) => t.ask({ action: 'keys', pane: '%1', to, keys: ['Enter'] })
    const send = (to: string) => t.ask({ action: 'send', pane: '%1', to, text: 'x' })
    const ambiguous = await keys('api')
    expect(ambiguous).toEqual({ error: 'AMBIGUOUS_RECIPIENT', detail: '"api" could be api-a1a1 or api-b2b2.' })
    expect(ambiguous).toEqual(await send('api'))
    expect(t.pressKeys).not.toHaveBeenCalled()
    // The start of one name, the start of its id, the start of another name: that one, as send takes it.
    for (const [name, agentId] of [['API-B2', 'b2b2b2b2-y'], ['a1a1a1', 'a1a1a1a1-x'], ['we', 'web']]) {
      expect(await keys(name)).toMatchObject({ state: 'sent' })
      expect(t.pressKeys).toHaveBeenLastCalledWith(agentId, ['Enter'], by())
      expect((await send(name)).recipients).toEqual([expect.objectContaining({ name: agentId === 'web' ? 'web-web' : `api-${agentId.slice(0, 4)}` })])
    }
    // No one of that name: the spec's words, as send says them.
    expect(await keys('zed')).toEqual({ error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "zed" in your account. harness send lists them.' })
    expect(await send('zed')).toEqual(await keys('zed'))
  })

  it('harness send alone does not list key commands', async () => {
    const t = setup()
    const message = await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'Is the fix in?' })
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Enter'] })).toMatchObject({ state: 'sent' })
    for (const pane of ['%1', '%2']) {
      const recent = (await t.ask({ action: 'send', pane })).recent as Array<Record<string, unknown>>
      expect(recent.map((m) => m.id)).toEqual([message.id])
      expect(recent.some((m) => 'keys' in m)).toBe(false)
    }
    // The windows' log lists both.
    expect((await t.history()).map((m) => 'keys' in m)).toEqual([false, true])
  })

  it('in the person\'s own tab shared with another account, keys reach only the person\'s own harnesses', async () => {
    const t = setup({ bob: true })
    t.service.start()
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
    // The tabs read again with the shared tab merged in, Bob's harness among them.
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Enter'] })).toMatchObject({ state: 'sent' })
    expect(t.pressKeys.mock.calls).toEqual([['api', ['Enter'], by()]])
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'bob', keys: ['Enter'] })).toEqual({ error: 'OTHER_ACCOUNT', detail: 'bob/bob-bob is another account\'s.' })
    expect(t.rpcCalls.filter(([, p]) => p.action === 'press_keys')).toEqual([])
    expect(t.pressKeys).toHaveBeenCalledTimes(1)
    expect(t.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_refused_not_yours']])
    t.service.stop()
  })

  it('a harness of the account in none of its tabs: refused NOT_IN_ACCOUNT, never blamed on its teammate', async () => {
    // lead is only in Carol's tab, beside api, which is in the account's `app` too.
    const t = setup({ theirs: true, tabs: [{ id: 'app', name: 'app', panes: [api, phone] }] })
    t.service.start()
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Enter'] })).toEqual({ error: 'NOT_IN_ACCOUNT', detail: NOT_IN_ACCOUNT })
    expect(t.pressKeys).not.toHaveBeenCalled()
    expect(t.rpcCalls.filter(([, p]) => p.action === 'press_keys')).toEqual([])
    expect(t.count.mock.calls).toEqual([['agent_keys_refused_not_yours']])
    t.service.stop()
  })

  it('a harness of the account working in another account\'s tab, in the desk tab its Desktop shows that tab in, takes no keys', async () => {
    // web is in `app`; api works only in Carol's tab, in the desk tab the Desktop shows it in: no name of the account's
    // reaches it.
    const web: Member = { machineId: 'm1', agentId: 'web' }
    const t = setup({ theirs: true, tabs: [{ id: 'app', name: 'app', panes: [web, phone] },
      { id: THEIRS_DESK, name: 'theirs', panes: [api, { machineId: 'mc', agentId: 'c0c00001' }] }] })
    t.service.start()
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'keys', pane: '%3', to: 'api', keys: ['Enter'] }))
      .toEqual({ error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "api" in your account. harness send lists them.' })
    expect(t.pressKeys).not.toHaveBeenCalled()
    t.service.stop()
  })

  it('keys by a name the names known find wait for the teammate\'s computer alone, never one that does not answer', async () => {
    // desk, on m3 in tab `ops`, whose computer never answers who: waited for, every command would wait its 8 s.
    const desk: Member = { machineId: 'm3', agentId: 'desk' }
    const silent = new Promise<never>(() => {})
    const t = setup({ tabs: [...ACROSS, { id: 'ops', name: 'ops', panes: [desk] }], rpc: async (target, payload) => {
      if (payload.action === 'who' && target.machineId === 'm3') return silent
      if (payload.action === 'who') return { agents: M2_AGENTS.map((s) => ({ agentId: s.agentId, name: s.agentId, engine: s.engine })), accountScope: true }
      return { state: 'sent' }
    } })
    let reply: Record<string, unknown> | null = null
    // By its agent id, which the directory lists, before any computer told a name.
    void Promise.resolve(t.ask({ action: 'keys', pane: '%1', to: 'builder', keys: ['Enter'] })).then((r) => { reply = r })
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
    expect(reply).toMatchObject({ state: 'sent' })
    expect(t.rpcCalls.filter(([, p]) => p.action === 'who').map(([machineId]) => machineId)).toEqual(['m2'])
  })
})

describe('harness keys, on the teammate\'s computer', () => {
  it('press_keys comes only from another of the owner\'s machines; keys only from this one', async () => {
    const t = setup()
    expect(await t.ask(pressOf(), OWNER_LOCAL)).toMatchObject({ error: 'REMOTE_ONLY' })
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Enter'] }, LAPTOP)).toMatchObject({ error: 'LOCAL_ONLY' })
    for (const asker of [{ local: true, owner: false }, { local: false, owner: false }]) {
      expect(await t.ask(pressOf(), asker)).toMatchObject({ error: 'OWNER_REQUIRED' })
      expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Enter'] }, asker)).toMatchObject({ error: 'OWNER_REQUIRED' })
    }
    // A press that is not one, and one that says it comes from this computer's own harness (which presses with `keys`).
    expect(await t.ask(pressOf({ id: 'not an id' }), LAPTOP)).toMatchObject({ error: 'INVALID_REQUEST' })
    expect(await t.ask(pressOf({ from: fromLead }), LAPTOP)).toMatchObject({ error: 'NOT_FROM_THERE' })
    expect(t.pressKeys).not.toHaveBeenCalled()
    expect(await t.history()).toEqual([])
    // The receiving computer counts nothing: the sender counts each command once.
    expect(t.count).not.toHaveBeenCalled()
  })

  it('press and press_account from another computer are UNKNOWN_ACTION, nothing pressed', async () => {
    // An older sender's, which judged keys by a tab's leader: no request here, whatever it would have pressed.
    const t = setup()
    for (const action of ['press', 'press_account']) {
      expect(await t.ask(pressOf({ action }), LAPTOP)).toEqual({ error: 'UNKNOWN_ACTION', detail: 'Unknown Agent Messages request.' })
    }
    expect(t.pressKeys).not.toHaveBeenCalled()
    expect(await t.history()).toEqual([])
    expect(t.count).not.toHaveBeenCalled()
  })

  it('press_keys from the relay presses for a harness on another machine, a tab\'s named leader included, once for a command that arrives twice', async () => {
    // phone, which no tab setting names, into api, which a backend from before #5165 names to lead `app`.
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, api, phone], leader: api }] })
    expect(await t.ask(pressOf(), LAPTOP)).toEqual({ state: 'sent' })
    expect(t.pressKeys.mock.calls).toEqual([['api', ['2', 'Enter'], by()]])
    // The teammate's computer logs a command from another once; the sender's logs it where it was sent.
    expect(logged.filter((line) => line.startsWith('[agent-keys]'))).toEqual([keysLogLine('pressed', ['2', 'Enter'], 'ok')])
    expect(await t.history()).toEqual([{ id: 'm0000001', tabId: 'app', at: expect.any(Number), from: fromPhone, to: [toApi], keys: ['2', 'Enter'],
      statuses: [expect.objectContaining({ machineId: 'm1', agentId: 'api', state: 'delivered' })] }])
    expect(t.frames().at(-1)).toMatchObject({ messageId: 'm0000001', from: phone, to: [{ agentId: 'api', state: 'delivered' }], keys: ['2', 'Enter'] })
    // The sender's ask timed out after the keys went in, and it asked again: the same answer, nothing pressed twice.
    expect(await t.ask(pressOf(), LAPTOP)).toEqual({ state: 'sent' })
    expect(t.pressKeys).toHaveBeenCalledTimes(1)
    expect(t.count).not.toHaveBeenCalled()
  })

  it('names the target in its log as this computer names it, never as the command does', async () => {
    const t = setup()
    expect(await t.ask(pressOf({ to: { ...api, name: 'lead-lead' } }), LAPTOP)).toEqual({ state: 'sent' })
    // A refusal's line too: the pane now runs another engine than the command says. Its answer names the harness as this
    // computer does, never by the name the asking computer sent (#5378).
    expect(await t.ask(pressOf({ id: 'm0000002', to: { ...api, name: 'lead-lead' }, engine: 'codex' }), LAPTOP))
      .toEqual({ error: 'CHANGED', detail: 'api-api changed, ask again.' })
    expect(await t.history()).toEqual([expect.objectContaining({ id: 'm0000001', to: [toApi] }),
      expect.objectContaining({ id: 'm0000002', to: [toApi], statuses: [expect.objectContaining({ code: 'CHANGED', reason: 'api-api changed, ask again.' })] })])
    // A harness this computer has no record of has no name here: a fixed word, never the one the request says.
    expect(await t.ask(pressOf({ id: 'm0000003', to: { machineId: 'm1', agentId: 'gone', name: 'PEER-WORDS' } }), LAPTOP))
      .toEqual({ error: 'OTHER_ACCOUNT', detail: 'the teammate is another account\'s.' })
  })

  it('answers a command again from what became of it, and never under an id another sender or a message holds', async () => {
    // api is in no tab of the account: refused, and kept as refused.
    const t = setup({ panes: [lead, phone] })
    const outside = { error: 'OTHER_ACCOUNT', detail: 'api-api is another account\'s.' }
    expect(await t.ask(pressOf(), LAPTOP)).toEqual(outside)
    // Asked again once api is in the tab: the first answer stands, nothing is pressed.
    t.tabs[0]!.panes.push(api)
    t.tick(FRESH_MS)
    expect(await t.ask(pressOf(), LAPTOP)).toEqual(outside)
    expect(t.pressKeys).not.toHaveBeenCalled()
    // Another sender's command under that id is not told what became of phone's, and is not pressed.
    const other = { ...fromPhone, agentId: 'tablet', name: 'tablet' }
    expect(await t.ask(pressOf({ from: other }), LAPTOP)).toMatchObject({ error: 'REFUSED' })
    // A message's id is not a command's.
    const message = await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'hi' })
    expect(await t.ask(pressOf({ id: message.id }), LAPTOP)).toMatchObject({ error: 'REFUSED' })
    expect(t.pressKeys).not.toHaveBeenCalled()
  })

  it('a message or a file under a command\'s id is refused, never answered from that command', async () => {
    const t = setup()
    expect(await t.ask(pressOf(), LAPTOP)).toEqual({ state: 'sent' })
    const message = { id: 'm0000001', tabId: 'app', text: 'hi', at: 5, from: fromPhone, to: [toApi] }
    const refused = { error: 'REFUSED', detail: 'that message id is another message\'s' }
    expect(await t.ask({ action: 'deliver', message }, LAPTOP)).toEqual(refused)
    const file = { name: 'build.txt', size: 2, sha256: 'a'.repeat(64) }
    expect(await t.ask({ action: 'file_begin', message: { ...message, file } }, LAPTOP)).toEqual(refused)
    expect(t.pressKeys).toHaveBeenCalledTimes(1)
  })

  it('a command that names another computer is refused as not yours before anything is said of its id', async () => {
    const t = setup()
    expect(await t.ask(pressOf(), LAPTOP)).toEqual({ state: 'sent' })
    const message = await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'hi' })
    // desk names another of laptop's harnesses, under the id of phone's command and under a message's: told neither is
    // taken, as the computer the request names would be told.
    const tablet = { ...fromPhone, agentId: 'tablet', name: 'tablet' }
    for (const id of ['m0000001', message.id]) {
      for (const asker of [DESK, NO_MACHINE]) {
        expect(await t.ask(pressOf({ id, from: tablet }), asker)).toEqual({ error: 'NOT_YOURS', detail: NOT_FROM_ASKER })
      }
    }
    // laptop's command for a harness on desk is not this computer's to press either.
    expect(await t.ask(pressOf({ id: 'm0000002', to: { machineId: 'm3', agentId: 'api', name: 'api-api' } }), LAPTOP))
      .toEqual({ error: 'NOT_YOURS', detail: NOT_FROM_ASKER })
    expect(t.pressKeys).toHaveBeenCalledTimes(1)
    // Counted on this computer, which refused them, as every request that names another computer is: the asking one
    // learns only that it failed.
    expect(t.count.mock.calls).toEqual(Array(5).fill(['agent_messages_refused_not_yours']))
  })

  it('a daemon here without the key door names this computer to update, for a sender here and on another', async () => {
    // lead is here; phone, on laptop.
    const t = setup()
    t.pressKeys.mockResolvedValue({ ok: false, code: 'UNSUPPORTED', pressed: 0 })
    const UPDATE = 'Update Harness on studio.'
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Enter'] })).toEqual({ error: 'TOO_OLD', detail: UPDATE })
    expect(await t.ask(pressOf(), LAPTOP)).toEqual({ error: 'TOO_OLD', detail: UPDATE })
    // Kept with the same line on this computer.
    const failed = expect.objectContaining({ statuses: [expect.objectContaining({ code: 'TOO_OLD', reason: UPDATE })] })
    expect(await t.history()).toEqual([failed, failed])
  })

  it('carries a door that may have pressed the keys to the sender as unconfirmed', async () => {
    const { m1, m2 } = pair()
    expect(await m1.ask({ action: 'keys', pane: '%1', to: 'phone', keys: ['2', 'Enter'] })).toMatchObject({ state: 'sent' })
    expect(m2.pressKeys.mock.calls).toEqual([['phone', ['2', 'Enter'], by()]])
    // Enter went in, Esc did not: the sender is not told to press them again.
    m2.pressKeys.mockResolvedValueOnce({ ok: false, code: 'KEY_NOT_TAKEN', pressed: 1, key: 'Escape' })
    expect(await m1.ask({ action: 'keys', pane: '%1', to: 'phone', keys: ['Enter', 'Esc'] })).toEqual({ error: 'UNCONFIRMED',
      detail: 'phone-phon may have taken the keys: read it with harness show before pressing again.' })
    // The door's line went quiet after the request may have reached it: the keys may be in.
    m2.pressKeys.mockResolvedValueOnce({ ok: false, code: 'TIMEOUT', pressed: 0, possibly: true })
    expect(await m1.ask({ action: 'keys', pane: '%1', to: 'phone', keys: ['Enter'] })).toMatchObject({ error: 'UNCONFIRMED' })
    // A pane held by another write: nothing pressed, and the sender may try again.
    m2.pressKeys.mockResolvedValueOnce({ ok: false, code: 'PANE_BUSY', pressed: 0 })
    expect(await m1.ask({ action: 'keys', pane: '%1', to: 'phone', keys: ['Enter'] })).toEqual({ error: 'PANE_BUSY', detail: 'phone-phon\'s pane is busy: try again.' })
    expect(m1.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_refused_unconfirmed'], ['agent_keys_refused_unconfirmed'], ['agent_keys_refused_busy']])
    expect(m2.count).not.toHaveBeenCalled()
  })
})

describe('a harness started for a guest', () => {
  it('takes no keys, from a harness on another computer or on its own: it is not the account\'s', async () => {
    // visit runs on m2 for a guest of that computer (its session's `guest`), in `app` beside lead, whose setting names
    // lead to lead it, and in `web` beside pm, here.
    const visit: Member = { machineId: 'm2', agentId: 'visit' }
    const agents = [...M2_AGENTS, { ...session('visit', '%4'), guest: 'bob@y.io' } as RegisteredSession]
    const t = setup({ machineId: 'm2', agents, tabs: [{ id: 'app', name: 'app', panes: [lead, api, visit], leader: lead },
      { id: 'web', name: 'web', panes: [builder, pm, visit], leader: pm }] })
    const line = 'visit-visi is another account\'s.'
    expect(await t.ask(pressOf({ from: fromLead, to: { ...visit, name: 'visit-visi' } }), STUDIO)).toEqual({ error: 'OTHER_ACCOUNT', detail: line })
    expect(await t.ask({ action: 'keys', pane: '%2', to: 'visit', keys: ['Enter'] })).toEqual({ error: 'OTHER_ACCOUNT', detail: line })
    expect(t.pressKeys).not.toHaveBeenCalled()
  })

  it('presses no keys from one on another computer that its computer marked in its answer to who, though a tab setting names it to lead', async () => {
    // visit runs on m2 for a guest of that computer, and a backend from before #5165 names it to lead `web`: m2's answer
    // to who says whose it is.
    const visit: Member = { machineId: 'm2', agentId: 'visit' }
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, api], leader: lead }, { id: 'web', name: 'web', panes: [builder, pm, visit], leader: visit }],
      rpc: async (_target, payload) => (payload.action === 'who' ? { accountScope: true,
        agents: [...M2_AGENTS.map((s) => ({ agentId: s.agentId, name: s.agentId, engine: s.engine })), { agentId: 'visit', guest: true, state: 'working' }] }
        : { statuses: [] }) })
    // Its computer is asked before the command is judged, as nothing here asked it before.
    expect(await t.ask(pressOf({ from: { ...visit, name: 'visit', engine: 'claude', machine: 'laptop' } }), LAPTOP))
      .toEqual({ error: 'NOT_IN_ACCOUNT', detail: NOT_IN_ACCOUNT })
    expect(t.rpcCalls.filter(([, p]) => p.action === 'who').map(([machineId]) => machineId)).toEqual(['m2'])
    expect(t.pressKeys).not.toHaveBeenCalled()
  })

  it('a harness on another computer is not the account\'s here until its computer said whether it started it for a guest', async () => {
    // pm is in `web`; m2 does not answer who, then does.
    let away = true
    const t = setup({ tabs: ACROSS, rpc: async (_target, payload) => {
      if (payload.action !== 'who') return { statuses: [] }
      if (away) throw new Error('away')
      return { agents: M2_AGENTS.map((s) => ({ agentId: s.agentId, name: s.agentId, engine: s.engine })), accountScope: true }
    } })
    expect(await t.ask(pressOf({ from: fromPm }), LAPTOP)).toEqual({ error: 'NOT_IN_ACCOUNT', detail: NOT_IN_ACCOUNT })
    // Asked at most once a minute: the next command within it is judged on what is known.
    away = false
    expect(await t.ask(pressOf({ id: 'm0000002', from: fromPm }), LAPTOP)).toEqual({ error: 'NOT_IN_ACCOUNT', detail: NOT_IN_ACCOUNT })
    expect(t.rpcCalls.filter(([, p]) => p.action === 'who')).toHaveLength(1)
    expect(t.pressKeys).not.toHaveBeenCalled()
    t.tick(WHO_MS)
    expect(await t.ask(pressOf({ id: 'm0000003', from: fromPm }), LAPTOP)).toEqual({ state: 'sent' })
    expect(t.pressKeys.mock.calls).toEqual([['api', ['2', 'Enter'], by()]])
  })
})

describe('harness keys before this computer knows its account', () => {
  it('presses nothing, from a harness here or on another computer, until it knows the account and the tabs of other accounts it is in', async () => {
    // The account is in Carol's tab: which desk tab is hers is told by the account, not known yet.
    let signIn!: () => void
    const known = new Promise<{ accountId: string; email: string }>((resolve) => { signIn = () => resolve({ accountId: 'u-alice', email: 'alice@x.io' }) })
    const t = setup({ tabs: ACROSS, joined: true, identity: () => known })
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) }
    t.service.start()
    await settle()
    const unread = { error: 'DIRECTORY_UNAVAILABLE', detail: 'Harness could not read who is in which tab. Try again in a moment.' }
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Enter'] })).toEqual(unread)
    expect(await t.ask(pressOf({ from: fromPm }), LAPTOP)).toEqual(unread)
    expect(t.pressKeys).not.toHaveBeenCalled()
    signIn()
    await settle()
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Enter'] })).toMatchObject({ state: 'sent' })
    expect(await t.ask(pressOf({ id: 'm0000002', from: fromPm }), LAPTOP)).toEqual({ state: 'sent' })
    expect(t.pressKeys).toHaveBeenCalledTimes(2)
    t.service.stop()
  })
})

describe('harness keys across the account', () => {
  it('a harness that leads no tab presses keys in a harness of another tab, on another computer', async () => {
    const { m1, m2 } = pair({ tabs: ACROSS })
    const reply = await m1.ask({ action: 'keys', pane: '%2', to: 'builder', keys: ['2', 'Enter'] })
    expect(reply).toEqual({ id: expect.stringMatching(ID), state: 'sent' })
    // Named by its one name, and asked of its computer, to which the relay names m1.
    expect(m1.rpcCalls.filter(([, p]) => p.action === 'press_keys')).toEqual([['m2', { action: 'press_keys', id: reply.id, from: fromApi, to: toBuilder, keys: ['2', 'Enter'], engine: 'claude' }]])
    expect(m2.pressKeys.mock.calls).toEqual([['builder', ['2', 'Enter'], by()]])
    expect(m1.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_sent_across_tabs']])
  })

  it('the PM\'s case: keys into a harness a tab setting names to lead are pressed', async () => {
    // joining.md keeps harnesses out of the PM's tab, not the product (#5165).
    const { m1, m2 } = pair({ tabs: ACROSS })
    const reply = await m1.ask({ action: 'keys', pane: '%1', to: 'pm', keys: ['Enter'] })
    expect(reply).toEqual({ id: expect.stringMatching(ID), state: 'sent' })
    expect(m1.rpcCalls.filter(([, p]) => p.action === 'press_keys')).toHaveLength(1)
    expect(m2.pressKeys.mock.calls).toEqual([['pm', ['Enter'], by()]])
    expect(m1.count.mock.calls).toEqual([['agent_keys_sent'], ['agent_keys_sent_across_tabs']])
    const pressed = expect.objectContaining({ id: reply.id, keys: ['Enter'], statuses: [expect.objectContaining({ agentId: 'pm', state: 'delivered' })] })
    expect(await m1.history('app')).toEqual([pressed])
    expect(await m2.history('web')).toEqual([pressed])
  })

  it('a computer rolled back to a Harness without press_keys is too old: never asked to press by an older rule', async () => {
    // laptop answered who with the account mark, then went back to a release whose `press_account` judges by a tab's leader.
    const t = setup({ tabs: ACROSS, rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: M2_AGENTS.map((s) => ({ agentId: s.agentId, name: s.agentId, engine: s.engine })), accountScope: true }
      if (payload.action === 'press' || payload.action === 'press_account') return { state: 'sent' }
      throw new RefusedError('UNKNOWN_ACTION')
    } })
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'builder', keys: ['Enter'] })).toEqual({ error: 'TOO_OLD', detail: 'Update Harness on laptop.' })
    expect(t.rpcCalls.filter(([, p]) => p.action === 'press' || p.action === 'press_account')).toEqual([])
    expect(t.rpcCalls.filter(([, p]) => p.action === 'press_keys')).toHaveLength(1)
  })

  it('press_keys from another computer presses for any harness of the account, a tab\'s named leader included', async () => {
    // api, which no tab setting names, into builder; lead, which `app`'s setting names, into pm, which `web`'s names.
    for (const [id, from, to] of [['m0000001', fromApi, toBuilder], ['m0000002', fromLead, { ...pm, name: 'pm-pm' }]] as const) {
      const t = setup({ machineId: 'm2', agents: M2_AGENTS, tabs: ACROSS })
      const command = { action: 'press_keys', id, from, to, keys: ['Enter'], engine: 'claude' }
      expect(await t.ask(command, STUDIO), from.agentId).toEqual({ state: 'sent' })
      expect(t.pressKeys.mock.calls).toEqual([[to.agentId, ['Enter'], by()]])
      // Asked from another computer only.
      expect(await t.ask({ ...command, id: 'm0000003' }, OWNER_LOCAL)).toMatchObject({ error: 'REMOTE_ONLY' })
      expect(t.pressKeys).toHaveBeenCalledTimes(1)
    }
  })

  it('a harness on a computer without the account mark presses no keys, in a tab with the target or not', async () => {
    // studio answers who without the account mark: it marks none of its harnesses as a guest's, so lead could be one.
    const t = setup({ machineId: 'm2', agents: M2_AGENTS, tabs: [{ id: 'app', name: 'app', panes: [lead, api, phone] }, ACROSS[1]!],
      rpc: async (_target, payload) => (payload.action === 'who' ? { agents: M1_AGENTS.filter((s) => (payload.agentIds as string[]).includes(s.agentId))
        .map((s) => ({ agentId: s.agentId, name: s.agentId, engine: s.engine })) } : {}) })
    const command = { action: 'press_keys', from: fromLead, to: toBuilder, keys: ['Enter'], engine: 'claude' }
    const refused = { error: 'NOT_IN_ACCOUNT', detail: NOT_IN_ACCOUNT }
    expect(await t.ask({ ...command, id: 'm0000001' }, STUDIO)).toEqual(refused)
    // Into phone, in a tab with it.
    expect(await t.ask({ ...command, id: 'm0000002', to: { ...phone, name: 'phone-phon' } }, STUDIO)).toEqual(refused)
    expect(t.pressKeys).not.toHaveBeenCalled()
  })

  it('a request naming a sender on another computer is refused as not yours', async () => {
    // A computer of the account that names pm, on m2, as the sender of its keys: the relay's record is not m2.
    const t = setup({ tabs: ACROSS })
    const claim = pressOf({ from: fromPm })
    for (const asker of [DESK, NO_MACHINE]) expect(await t.ask(claim, asker)).toEqual({ error: 'NOT_YOURS', detail: NOT_FROM_ASKER })
    expect(t.pressKeys).not.toHaveBeenCalled()
    expect((await t.ask({ action: 'history' })).messages).toEqual([])
    // Nothing kept of them: from the computer it names, the same command is judged as if they had never come.
    expect(await t.ask(claim, LAPTOP)).toEqual({ state: 'sent' })
    expect(t.pressKeys.mock.calls).toEqual([['api', ['2', 'Enter'], by()]])
  })

  it('C-c is refused BAD_KEY on either computer, pressed nowhere', async () => {
    const t = setup({ tabs: ACROSS })
    const badKey = { error: 'BAD_KEY', detail: 'That is not a key harness keys sends: Enter, Esc, Up, Down, Left, Right, Tab, 0-9.' }
    // An updated computer never sends it (keySend.ts checks the keys first): a command that carries it was made elsewhere.
    expect(await t.ask(pressOf({ from: fromPm, keys: ['C-c'] }), LAPTOP)).toEqual(badKey)
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['C-c'] })).toMatchObject({ error: 'BAD_KEY' })
    expect(t.pressKeys).not.toHaveBeenCalled()
    expect(t.rpcCalls.filter(([, p]) => p.action === 'press_keys')).toEqual([])
    // One line each, by its code; no key for a command whose keys are not all listed, as what was sent may be anything.
    expect(logged.filter((line) => line.startsWith('[agent-keys]')))
      .toEqual([keysLogLine('pressed', [], 'BAD_KEY'), keysLogLine('sent', [], 'BAD_KEY')])
  })

  it('the key entry is in both ends\' tabs\' logs', async () => {
    const { m1, m2 } = pair({ tabs: ACROSS })
    const reply = await m1.ask({ action: 'keys', pane: '%1', to: 'builder', keys: ['Esc'] })
    const row = { id: reply.id, at: expect.any(Number), from: fromLead, to: [toBuilder], keys: ['Esc'],
      statuses: [expect.objectContaining({ agentId: 'builder', state: 'delivered' })] }
    // Under the sender's tab on its computer, marked to the target's; under the target's on its own, marked from the sender's.
    expect(await m1.history('app')).toEqual([{ ...row, tabId: 'app', otherTabs: { way: 'to', tabIds: ['web'] } }])
    // The target's computer names the sender as the sender's computer told it, asked before the command was judged.
    expect(await m2.history('web')).toEqual([{ ...row, tabId: 'web', otherTabs: { way: 'from', tabIds: ['app'] } }])
    expect(await m2.history('app')).toEqual([])
    // The target's windows count it in its tab.
    expect(m2.frames().at(-1)).toMatchObject({ messageId: reply.id, tabId: 'app', tabIds: ['web'], keys: ['Esc'] })
  })
})
