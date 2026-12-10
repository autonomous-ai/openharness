import { describe, expect, it, vi } from 'vitest'
import { AgentClientError, type Daemon, type Where } from '../agentClient/daemon.js'
import type { Directory, DirectoryTab, Member } from './directory.js'
import { KEYS_TIMES, keysLogLine, type KeyPressRequest, type KeyPressResult, type KeysCode, type KeysEntry } from './keys.js'
import { createKeyPress, DIRECTORY_STALE_MS, localDoor, REFUSALS_KEPT, type KeyPressDeps } from './keyPress.js'
import type { LogTab } from './logTabs.js'

/* The target's computer: it judges a key command from its own directory, read fresh, and from the relay's record of the
 * computer that asked, then presses the keys through its own local API
 * (docs/plans/2026-12-10-account-agent-messages-design.md, section 6; docs/plans/2026-12-08-leader-sends-keys-design.md,
 * "The leader check"). */

const lead: Member = { machineId: 'm2', agentId: 'lead' }
const other: Member = { machineId: 'm2', agentId: 'other' }
const builder: Member = { machineId: 'm1', agentId: 'builder' }
const pm: Member = { machineId: 'm1', agentId: 'pm' }
const guest: Member = { machineId: 'm1', agentId: 'guest' }
const bob: Member = { machineId: 'mB', agentId: 'bob', accountId: 'u-bob' }
const OURS = 'e'.repeat(24)

/** This computer is m1; m2 and m3 are the account's too. The account's own tabs: `app`, led by lead@m2, and `web`, led
 *  by pm@m1 (the PM leads its own tab by the tab setting). `s2` is a tab another account owns: it lists this account's
 *  guest@m1 and other@m2 as sharedTabsFor lists them there, under this account, and its leader field names other@m2. */
const app: DirectoryTab = { id: 'app', name: 'app', named: true, panes: [lead, other], leader: lead }
const web: DirectoryTab = { id: 'web', name: 'web', named: true, panes: [builder, pm], leader: pm }
const s2: DirectoryTab = { id: 's2', sharedTabId: 's2', name: 'theirs', named: true,
  panes: [{ ...guest, accountId: 'u-me' }, { ...other, accountId: 'u-me' }, bob], leader: other }
const directoryOf = (...tabs: DirectoryTab[]): Directory =>
  ({ revision: 1, machines: new Map([['m1', 'studio'], ['m2', 'laptop'], ['m3', 'desk']]), tabs })

const fromLead = { ...lead, name: 'lead', engine: 'claude', machine: 'laptop' }
const fromOther = { ...other, name: 'other', engine: 'codex', machine: 'laptop' }
const fromPm = { ...pm, name: 'pm', engine: 'claude', machine: 'studio' }
const toBuilder = { ...builder, name: 'builder' }
const toPm = { ...pm, name: 'pm' }
const toGuest = { ...guest, name: 'guest' }
/** A command from `app` into `web`, which share no harness: logged here under the target's tab, marked from the leader's. */
const FROM_APP: LogTab[] = [{ tabId: 'web', other: { way: 'from', tabIds: ['app'] } }]
const request = (over: Partial<KeyPressRequest> = {}): KeyPressRequest =>
  ({ id: 'm0abc123', from: fromLead, to: toBuilder, keys: ['2', 'Enter'], engine: 'claude', ...over })

function setup(over: Partial<KeyPressDeps> & { directory?: Directory | null } = {}) {
  const { directory: given, ...deps } = over
  let directory = given === undefined ? directoryOf(app, web, s2) : given
  const records: Array<{ entry: KeysEntry; result: KeyPressResult; reason?: string }> = []
  const logs: string[] = []
  const all: KeyPressDeps = {
    self: () => 'm1',
    on: () => true,
    refresh: vi.fn(async () => directory),
    lastRead: () => 1_000,
    ownMachine: (machineId) => ['m1', 'm2', 'm3'].includes(machineId),
    live: (agentId) => (['builder', 'pm', 'guest'].includes(agentId) ? { engine: 'claude' } : null),
    outside: () => false,
    accountRules: () => true,
    learn: async () => {},
    door: vi.fn(async (): Promise<Record<string, unknown>> => ({ ok: true })),
    taken: () => false,
    recorded: (id) => records.find((r) => r.entry.id === id)?.result ?? null,
    record: (entry, result, reason) => { records.push({ entry, result, ...(reason !== undefined ? { reason } : {}) }) },
    log: (line) => { logs.push(line) },
    now: () => 1_000,
    computer: () => 'studio',
    // As this computer names the account's harnesses and computers: each by its agent id here.
    named: (member) => ({ name: member.agentId, machine: directoryOf().machines.get(member.machineId)! }),
    ...deps,
  }
  const keyPress = createKeyPress(all)
  // The relay's record of the asking computer: the one the request names, unless a test says otherwise.
  const press = (given: KeyPressRequest, asker: string = given.from.machineId) => keyPress(given, asker)
  return { press, deps: all, records, logs, set: (next: Directory | null) => { directory = next } }
}

describe('createKeyPress', () => {
  it('refuses a non-leader that claims to lead: a request naming another computer\'s leader, from a computer that is not it', async () => {
    // m3 is one of the account's own computers, and no tab is led from it. Its request names lead@m2, which leads
    // `app`, but the relay's record says m3 asked: what a request says of its sender decides nothing.
    const { press, deps, records } = setup()
    expect(await press(request(), 'm3')).toEqual({ error: 'NOT_YOURS' })
    expect(deps.door).not.toHaveBeenCalled()
    expect(records).toEqual([])
  })

  it('refuses a request the relay named no computer for', async () => {
    // A pairing record that carries no machine id: whoever asked, it cannot be the computer the request names.
    const { press, deps, records } = setup()
    expect(await press(request(), '')).toEqual({ error: 'NOT_YOURS' })
    expect(deps.door).not.toHaveBeenCalled()
    expect(records).toEqual([])
  })

  it('tells a request from another computer nothing of a command under its id, and keeps nothing of it', async () => {
    const { press, deps } = setup()
    expect(await press(request(), 'm3')).toEqual({ error: 'NOT_YOURS' })
    // The leader's own command under that id is judged as if the other had never come.
    expect(await press(request())).toEqual({ state: 'sent' })
    // Asked again from the other computer, it is not told what became of the leader's.
    expect(await press(request(), 'm3')).toEqual({ error: 'NOT_YOURS' })
    expect(deps.door).toHaveBeenCalledTimes(1)

    // Nor while the leader's is being pressed.
    let open!: () => void
    const door = vi.fn(() => new Promise<Record<string, unknown>>((resolve) => { open = () => resolve({ ok: true }) }))
    const pending = setup({ door })
    const first = pending.press(request())
    await vi.waitFor(() => expect(door).toHaveBeenCalledTimes(1))
    expect(await pending.press(request(), 'm3')).toEqual({ error: 'NOT_YOURS' })
    open()
    expect(await first).toEqual({ state: 'sent' })
    expect(door).toHaveBeenCalledTimes(1)

    // Nor that its id is kept here for something else: only the computer it names hears that.
    const taken = setup({ taken: () => true })
    expect(await taken.press(request(), 'm3')).toEqual({ error: 'NOT_YOURS' })
    await expect(taken.press(request())).rejects.toMatchObject({ code: 'REFUSED' })
    expect(taken.deps.door).not.toHaveBeenCalled()
    expect(taken.records).toEqual([])
  })

  it('a leader of one tab presses keys in a harness that leads no tab in another, and records it under both', async () => {
    const { press, deps, records } = setup()
    expect(await press(request())).toEqual({ state: 'sent' })
    // The engine the pane holds and when its door must have them by: past it, the door presses nothing.
    expect(deps.door).toHaveBeenCalledWith('builder', ['2', 'Enter'], { engine: 'claude', deadlineMs: 1_000 + KEYS_TIMES.press })
    // The command's tab is the one the leader leads, as the two share none; logged here under the target's.
    expect(records).toEqual([{ entry: { id: 'm0abc123', tabId: 'app', from: fromLead, to: toBuilder, keys: ['2', 'Enter'], at: 1_000,
      tabs: FROM_APP }, result: { state: 'sent' } }])
    // The door takes the terminal's names: Esc is tmux's Escape.
    expect(await press(request({ id: 'm0abc124', keys: ['Esc', 'Tab'] }))).toEqual({ state: 'sent' })
    expect(deps.door).toHaveBeenLastCalledWith('builder', ['Escape', 'Tab'], expect.anything())
  })

  it('records the sender by this computer\'s names for it and its computer, never by the request\'s', async () => {
    const { press, records } = setup()
    expect(await press(request({ from: { ...fromLead, name: 'pm', machine: 'studio' } }))).toEqual({ state: 'sent' })
    expect(records[0]!.entry.from).toEqual(fromLead)
  })

  it('records a command under a tab both are in, else the first tab the leader leads, else the sender\'s first', async () => {
    const ops: DirectoryTab = { id: 'ops', name: 'ops', named: true, panes: [lead, other], leader: null }
    const cases: Array<[string, Directory, KeyPressRequest, KeyPressResult, Partial<KeysEntry>]> = [
      // One tab holds both: the command is that tab's, logged there alone, as before.
      ['in one tab', directoryOf(app, { ...web, panes: [builder, pm, lead] }, s2), request(), { state: 'sent' }, { tabId: 'web' }],
      ['the tab it leads', directoryOf(ops, app, web, s2), request(), { state: 'sent' }, { tabId: 'app', tabs: FROM_APP }],
      // other@m2, which s2 lists, is the account's: only m2 may say it works in another account's tab.
      ['a non-leader\'s first', directoryOf(ops, app, web, s2), request({ from: fromOther }), { error: 'NOT_LEADER' },
        { tabId: 'ops', tabs: [{ tabId: 'web', other: { way: 'from', tabIds: ['ops'] } }] }],
    ]
    for (const [name, directory, given, result, logged] of cases) {
      const { press, records } = setup({ directory })
      expect(await press(given), name).toEqual(result)
      const { tabId, tabs } = records[0]!.entry
      expect({ tabId, ...(tabs ? { tabs } : {}) }, name).toEqual(logged)
    }
  })

  it('refuses a leader into a leader, the PM\'s case, and presses nothing', async () => {
    const { press, deps, records } = setup()
    expect(await press(request({ to: toPm }))).toEqual({ error: 'LEADS_TAB' })
    expect(deps.door).not.toHaveBeenCalled()
    expect(records).toEqual([{ entry: { id: 'm0abc123', tabId: 'app', from: fromLead, to: toPm, keys: ['2', 'Enter'], at: 1_000, tabs: FROM_APP },
      result: { error: 'LEADS_TAB' }, reason: 'pm leads a tab: ask the person.' }])
  })

  it('refuses a non-leader', async () => {
    const { press, deps, records } = setup({ directory: directoryOf(app, web) })
    expect(await press(request({ from: fromOther }))).toEqual({ error: 'NOT_LEADER' })
    expect(deps.door).not.toHaveBeenCalled()
    expect(records).toEqual([{ entry: expect.objectContaining({ tabId: 'app', from: fromOther }), result: { error: 'NOT_LEADER' },
      reason: 'Only a harness that leads a tab presses keys.' }])
  })

  it('another account\'s roster never makes a leader', async () => {
    // other@m2 leads only s2, a tab another account owns.
    const roster = setup()
    expect(await roster.press(request({ from: fromOther }))).toEqual({ error: 'NOT_LEADER' })
    // lead@m2 as s2's leader there, and in no tab of the account: nothing to record it under.
    const only = setup({ directory: directoryOf({ ...app, panes: [other], leader: null }, web,
      { ...s2, panes: [...s2.panes, { ...lead, accountId: 'u-me' }], leader: lead }) })
    expect(await only.press(request())).toEqual({ error: 'NOT_LEADER' })
    expect(only.records).toEqual([])
    // A leader the account's tab names but does not list as its own: its pane gone, or listed under another account.
    const gone = setup({ directory: directoryOf({ ...app, panes: [other] }, web) })
    expect(await gone.press(request())).toEqual({ error: 'NOT_LEADER' })
    const listed = setup({ directory: directoryOf({ ...app, panes: [{ ...lead, accountId: 'u-bob' }, other] }, web) })
    expect(await listed.press(request())).toEqual({ error: 'NOT_LEADER' })
    for (const s of [roster, only, gone, listed]) expect(s.deps.door).not.toHaveBeenCalled()
  })

  it('asks the sender\'s computer which harnesses it started for a guest before judging, and the sender leads only once it said', async () => {
    // lead@m2's computer has not said yet: until it answers, lead could be a guest's.
    let said = false
    const learn = vi.fn(async (_member: Member) => { said = true })
    const { press, deps } = setup({ learn, outside: (member) => member.machineId !== 'm1' && !said })
    expect(await press(request())).toEqual({ state: 'sent' })
    expect(learn.mock.calls).toEqual([[{ machineId: 'm2', agentId: 'lead' }]])
    expect(deps.door).toHaveBeenCalledTimes(1)
    // Its computer never answers: lead leads nothing here.
    const quiet = setup({ learn: async () => {}, outside: (member) => member.machineId !== 'm1' })
    expect(await quiet.press(request())).toEqual({ error: 'NOT_LEADER' })
    expect(quiet.deps.door).not.toHaveBeenCalled()
  })

  it('a leader on another computer that another account\'s tab lists leads until its computer marks it so; one in the desk tab of such a tab, never', async () => {
    // s2 lists lead@m2 under this account, and leads `app` by the tab setting: m2 has not marked it.
    const listed = directoryOf(app, web, { ...s2, panes: [...s2.panes, { ...lead, accountId: 'u-me' }] })
    expect(await setup({ directory: listed }).press(request())).toEqual({ state: 'sent' })
    // m2's answer to who marked it.
    const marked = setup({ directory: listed, outside: (member) => member.machineId === 'm2' && member.agentId === 'lead' })
    expect(await marked.press(request())).toEqual({ error: 'NOT_LEADER' })
    // Its pane is also in the desk tab the Desktop shows another account's tab in: no roster or mark needed.
    const desk = setup({ directory: directoryOf(app, web, { id: 'member', name: 'carol', named: true, panes: [lead], theirs: 'c'.repeat(24) }) })
    expect(await desk.press(request())).toEqual({ error: 'NOT_LEADER' })
    for (const s of [marked, desk]) expect(s.deps.door).not.toHaveBeenCalled()
  })

  it('refuses a target that is not the account\'s', async () => {
    // guest@m1 is only in s2, another account's tab; loner@m1 is in no tab at all.
    const { press, deps, records } = setup({ live: () => ({ engine: 'claude' }) })
    expect(await press(request({ to: toGuest }))).toEqual({ error: 'OTHER_ACCOUNT' })
    expect(await press(request({ id: 'm0abc124', to: { machineId: 'm1', agentId: 'loner', name: 'loner' } }))).toEqual({ error: 'OTHER_ACCOUNT' })
    expect(deps.door).not.toHaveBeenCalled()
    expect(records[0]).toEqual({ entry: { id: 'm0abc123', tabId: 'app', from: fromLead, to: toGuest, keys: ['2', 'Enter'], at: 1_000 },
      result: { error: 'OTHER_ACCOUNT' }, reason: 'guest is another account\'s.' })
  })

  it('judges in the spec\'s order: the asking computer, then the sender, then the target, then its pane', async () => {
    const cases: Array<[string, KeyPressRequest, string, Partial<KeyPressDeps>, KeysCode]> = [
      ['a non-leader into a leader', request({ from: fromOther, to: toPm }), 'm2', {}, 'NOT_LEADER'],
      ['the same, from another computer', request({ from: fromOther, to: toPm }), 'm3', {}, 'NOT_YOURS'],
      ['a leader into a leader not running', request({ to: toPm }), 'm2', { live: () => null }, 'LEADS_TAB'],
      ['a leader into another account\'s, not running', request({ to: toGuest }), 'm2', { live: () => null }, 'OTHER_ACCOUNT'],
      ['a leader into another account\'s, now another engine', request({ to: toGuest }), 'm2', { live: () => ({ engine: 'codex' }) }, 'OTHER_ACCOUNT'],
    ]
    for (const [name, given, asker, deps, code] of cases) {
      const s = setup(deps)
      expect(await s.press(given, asker), name).toEqual({ error: code })
      expect(s.deps.door, name).not.toHaveBeenCalled()
    }
  })

  it('takes no account from the sender\'s word', async () => {
    const { press, records } = setup()
    const from = { ...fromLead, accountId: 'u-bob', account: 'Bob' }
    expect(await press(request({ from }))).toEqual({ state: 'sent' })
    expect(records[0]!.entry.from).toEqual(fromLead)
  })

  it('in the person\'s own tab shared with another account, presses only between the person\'s own harnesses', async () => {
    const shared: DirectoryTab = { ...app, sharedTabId: OURS, panes: [...app.panes, bob] }
    const ours = setup({ directory: directoryOf(shared, web) })
    expect(await ours.press(request())).toEqual({ state: 'sent' })
    expect(ours.records[0]!.entry.tabId).toBe('app')

    // A leader of another account, which the tab setting may name in a shared tab, never counts.
    const led = setup({ directory: directoryOf({ ...shared, leader: { machineId: 'mB', agentId: 'bob' } }, web) })
    expect(await led.press(request())).toEqual({ error: 'NOT_LEADER' })
    expect(led.deps.door).not.toHaveBeenCalled()

    const fromBob = setup({ directory: directoryOf({ ...shared, leader: { machineId: 'mB', agentId: 'bob' } }, web) })
    expect(await fromBob.press(request({ from: { ...bob, name: 'bob', engine: 'claude', machine: 'bob-mac' } }))).toEqual({ error: 'NOT_LEADER' })
    expect(fromBob.deps.door).not.toHaveBeenCalled()
    expect(fromBob.records).toEqual([])

    // A pane listed under an account is never the person's own harness, whatever machine it says it is on.
    const listed = setup({ directory: directoryOf(shared, { ...web, panes: [{ ...builder, accountId: 'u-bob' }, pm, bob] }) })
    expect(await listed.press(request())).toEqual({ error: 'OTHER_ACCOUNT' })
    expect(listed.deps.door).not.toHaveBeenCalled()
  })

  it('refuses a leader on a machine not this account\'s as no leader, and a target on another machine', async () => {
    // The relay's record names mX, as the request does: only the account's own tabs, on its own machines, make a leader.
    const stranger = { machineId: 'mX', agentId: 'lead' }
    const { press, deps, records } = setup({ directory: directoryOf({ ...app, panes: [stranger, other], leader: stranger }, web) })
    expect(await press(request({ from: { ...fromLead, machineId: 'mX' } }))).toEqual({ error: 'NOT_LEADER' })
    expect(await press(request({ id: 'm0abc124', to: { ...other, name: 'other' } }))).toEqual({ error: 'NOT_YOURS' })
    expect(deps.door).not.toHaveBeenCalled()
    expect(records).toEqual([])
  })

  it('judges the sender\'s machine by the directory it has just read', async () => {
    // A machine paired a moment ago: the directory read before the leader check knows it.
    let read = false
    const { press } = setup({
      ownMachine: (machineId) => machineId === 'm1' || (read && machineId === 'm2'),
      refresh: async () => { read = true; return directoryOf(app, web) },
    })
    expect(await press(request())).toEqual({ state: 'sent' })
  })

  it('refuses with Agent Messages off here, or the tabs unreadable', async () => {
    const off = setup({ on: () => false })
    expect(await off.press(request())).toEqual({ error: 'TEAMMATE_OFF' })
    expect(off.deps.refresh).not.toHaveBeenCalled()
    const unread = setup({ directory: null })
    expect(await unread.press(request())).toEqual({ error: 'DIRECTORY_UNAVAILABLE' })
    for (const s of [off, unread]) {
      expect(s.deps.door).not.toHaveBeenCalled()
      expect(s.records).toEqual([])
    }
  })

  it('refuses a target not running, or now another engine than the one named', async () => {
    const gone = setup({ live: () => null })
    expect(await gone.press(request())).toEqual({ error: 'NOT_RUNNING' })
    expect(gone.records[0]).toMatchObject({ result: { error: 'NOT_RUNNING' }, reason: 'builder is not running.' })
    const changed = setup({ live: () => ({ engine: 'codex' }) })
    expect(await changed.press(request({ engine: 'claude' }))).toEqual({ error: 'CHANGED' })
    expect(changed.records[0]).toMatchObject({ result: { error: 'CHANGED' }, reason: 'builder changed, ask again.' })
    for (const s of [gone, changed]) expect(s.deps.door).not.toHaveBeenCalled()
  })

  it('presses for the same agent id running the same engine', async () => {
    const { press, deps } = setup({ live: () => ({ engine: 'claude' }) })
    expect(await press(request({ engine: 'claude' }))).toEqual({ state: 'sent' })
    const { engine: _engine, ...unnamed } = request({ id: 'm0abc124' })
    expect(await press(unnamed)).toEqual({ state: 'sent' })
    expect(deps.door).toHaveBeenCalledTimes(2)
  })

  it('reads the directory fresh before judging the sender and the target', async () => {
    const { press, deps, set } = setup()
    expect(await press(request())).toEqual({ state: 'sent' })
    // The leader changed in the tab setting a moment ago.
    set(directoryOf({ ...app, leader: other }, web, s2))
    expect(await press(request({ id: 'm0abc124' }))).toEqual({ error: 'NOT_LEADER' })
    // The target was made its tab's leader a moment ago.
    set(directoryOf(app, { ...web, leader: builder }, s2))
    expect(await press(request({ id: 'm0abc125' }))).toEqual({ error: 'LEADS_TAB' })
    expect(deps.door).toHaveBeenCalledTimes(1)

    let release!: (directory: Directory) => void
    const refresh = vi.fn(() => new Promise<Directory | null>((resolve) => { release = resolve }))
    const waiting = setup({ refresh })
    const pressing = waiting.press(request())
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(waiting.deps.door).not.toHaveBeenCalled()
    release(directoryOf(app, web))
    expect(await pressing).toEqual({ state: 'sent' })
    expect(waiting.deps.door).toHaveBeenCalledTimes(1)
  })

  it('judges a command only from tabs read in the last minute: a failed read keeps an answer that may be older', async () => {
    // The read failed, and the directory kept its last good answer: as old as a minute, it is judged on as today.
    const recent = setup({ lastRead: () => 1_000 - DIRECTORY_STALE_MS })
    expect(await recent.press(request())).toEqual({ state: 'sent' })
    // Older, it may name a leader the tab setting has changed since: nothing is pressed.
    const stale = setup({ lastRead: () => 1_000 - DIRECTORY_STALE_MS - 1 })
    expect(await stale.press(request())).toEqual({ error: 'DIRECTORY_UNAVAILABLE' })
    expect(stale.deps.door).not.toHaveBeenCalled()
  })

  it('presses nothing once its time to reach the door has passed', async () => {
    for (const [slow, door] of [[KEYS_TIMES.press - 1, 1], [KEYS_TIMES.press, 0]] as const) {
      let clock = 1_000
      // The tabs read from the backend slowly: the leader's computer may give up on this one before the door answers.
      const { press, deps, records } = setup({ now: () => clock, refresh: async () => { clock += slow; return directoryOf(app, web) } })
      expect(await press(request())).toEqual(door ? { state: 'sent' } : { error: 'DIRECTORY_UNAVAILABLE' })
      expect(deps.door).toHaveBeenCalledTimes(door)
      if (!door) expect(records).toEqual([{ entry: expect.objectContaining({ tabId: 'app' }), result: { error: 'DIRECTORY_UNAVAILABLE' },
        reason: 'Harness could not read who is in which tab. Try again in a moment.' }])
    }
  })

  it('keeps each sender to 60 keys a minute here too, whatever its computer kept it to', async () => {
    let clock = 1_000
    const { press, deps, records } = setup({ now: () => clock, lastRead: () => clock })
    const id = (n: number): string => `m${String(n).padStart(7, '0')}`
    for (let n = 0; n < 30; n++) expect(await press(request({ id: id(n) }))).toEqual({ state: 'sent' })
    expect(await press(request({ id: id(30) }))).toEqual({ error: 'RATE_LIMITED' })
    expect(deps.door).toHaveBeenCalledTimes(30)
    // Past its rate, a sender fills no history: the command is answered so again if it arrives late, and kept nowhere else.
    expect(records).toHaveLength(30)
    expect(await press(request({ id: id(30) }))).toEqual({ error: 'RATE_LIMITED' })
    expect(records).toHaveLength(30)
    // Each sender has its own: pm, which leads `web`, presses on.
    expect(await press(request({ id: id(31), from: fromPm }))).toEqual({ state: 'sent' })
    // A minute on, the leader's keys are its own again.
    clock += 60_000
    expect(await press(request({ id: id(32) }))).toEqual({ state: 'sent' })
    expect(deps.door).toHaveBeenCalledTimes(32)
  })

  it('a sender that leads no tab fills the history no faster than a leader presses keys', async () => {
    let clock = 1_000
    const { press, deps, records } = setup({ directory: directoryOf(app, web), now: () => clock, lastRead: () => clock })
    const id = (n: number): string => `m${String(n).padStart(7, '0')}`
    const enter = (n: number) => press(request({ id: id(n), from: fromOther, keys: ['Enter'] }))
    const answers: KeyPressResult[] = []
    for (let n = 0; n < 100; n++) answers.push(await enter(n))
    expect(records).toHaveLength(60)
    expect(records.every((r) => 'error' in r.result && r.result.error === 'NOT_LEADER')).toBe(true)
    // Past its 60 a minute, refused as over the rate and kept out of the history, for a late copy too.
    expect(answers.slice(60)).toEqual(Array(40).fill({ error: 'RATE_LIMITED' }))
    expect(await enter(99)).toEqual({ error: 'RATE_LIMITED' })
    expect(records).toHaveLength(60)
    expect(deps.door).not.toHaveBeenCalled()
    // A leader's keys are its own.
    expect(await press(request({ id: id(100) }))).toEqual({ state: 'sent' })
    clock += 60_000
    expect(await enter(101)).toEqual({ error: 'NOT_LEADER' })
    expect(records).toHaveLength(62)
  })

  it('presses once for a command that arrives twice', async () => {
    let open!: () => void
    const door = vi.fn(() => new Promise<Record<string, unknown>>((resolve) => { open = () => resolve({ ok: true }) }))
    const { press, records } = setup({ door })
    const first = press(request()), second = press(request())
    await vi.waitFor(() => expect(door).toHaveBeenCalledTimes(1))
    open()
    expect(await Promise.all([first, second])).toEqual([{ state: 'sent' }, { state: 'sent' }])
    expect(await press(request())).toEqual({ state: 'sent' })
    expect(door).toHaveBeenCalledTimes(1)
    expect(records).toHaveLength(1)

    const failed = setup({ recorded: () => ({ error: 'NOT_LEADER' }) })
    expect(await failed.press(request())).toEqual({ error: 'NOT_LEADER' })
    expect(failed.deps.door).not.toHaveBeenCalled()
    expect(failed.deps.refresh).not.toHaveBeenCalled()
    expect(failed.logs).toEqual([])
  })

  it('refuses a command under the id of another sender\'s that is being pressed', async () => {
    let open!: () => void
    const door = vi.fn(() => new Promise<Record<string, unknown>>((resolve) => { open = () => resolve({ ok: true }) }))
    const { press } = setup({ door })
    const first = press(request())
    await vi.waitFor(() => expect(door).toHaveBeenCalledTimes(1))
    // Answered as the same command, it would tell another sender what became of this one.
    const another = press(request({ from: fromOther })).catch((error: unknown) => error)
    open()
    expect(await first).toEqual({ state: 'sent' })
    expect(await another).toMatchObject({ code: 'REFUSED' })
    expect(door).toHaveBeenCalledTimes(1)
  })

  it('answers a refusal judged before its tab was known again, for a command that arrives late', async () => {
    let on = false
    const { press, deps, set, logs } = setup({ on: () => on, directory: null })
    // Off, then the tabs unreadable, then a sender in no tab of the account, then a target not here: none of them in
    // the history.
    expect(await press(request())).toEqual({ error: 'TEAMMATE_OFF' })
    on = true
    expect(await press(request({ id: 'm0abc124' }))).toEqual({ error: 'DIRECTORY_UNAVAILABLE' })
    set(directoryOf({ ...app, panes: [other], leader: null }, web))
    expect(await press(request({ id: 'm0abc125' }))).toEqual({ error: 'NOT_LEADER' })
    expect(await press(request({ id: 'm0abc126', to: { ...other, name: 'other' } }))).toEqual({ error: 'NOT_YOURS' })
    // Each arrives again once its cause is gone: the first answer stands, nothing is pressed, nothing logged again.
    set(directoryOf(app, web))
    const logged = logs.length
    expect(await press(request())).toEqual({ error: 'TEAMMATE_OFF' })
    expect(await press(request({ id: 'm0abc124' }))).toEqual({ error: 'DIRECTORY_UNAVAILABLE' })
    expect(await press(request({ id: 'm0abc125' }))).toEqual({ error: 'NOT_LEADER' })
    expect(await press(request({ id: 'm0abc126', to: { ...other, name: 'other' } }))).toEqual({ error: 'NOT_YOURS' })
    expect(deps.door).not.toHaveBeenCalled()
    expect(logs).toHaveLength(logged)
    // Another sender's command under one of those ids is told nothing of it.
    await expect(press(request({ id: 'm0abc124', from: fromOther }))).rejects.toMatchObject({ code: 'REFUSED' })
    // A new command presses.
    expect(await press(request({ id: 'm0abc127' }))).toEqual({ state: 'sent' })
  })

  it('keeps the last refusals judged before a tab was known, no more', async () => {
    const { press, deps, set } = setup({ directory: null })
    const id = (n: number) => `m${String(n).padStart(7, '0')}`
    for (let n = 0; n <= REFUSALS_KEPT; n++) expect(await press(request({ id: id(n) }))).toEqual({ error: 'DIRECTORY_UNAVAILABLE' })
    set(directoryOf(app, web))
    // The oldest is judged again; the last ones are still answered as before.
    expect(await press(request({ id: id(0) }))).toEqual({ state: 'sent' })
    expect(await press(request({ id: id(REFUSALS_KEPT) }))).toEqual({ error: 'DIRECTORY_UNAVAILABLE' })
    expect(deps.door).toHaveBeenCalledTimes(1)
  })

  it('keeps nothing in flight once a command settles: what it became is the history\'s', async () => {
    const { press, deps } = setup({ recorded: () => null })
    await press(request())
    await press(request())
    expect(deps.door).toHaveBeenCalledTimes(2)
  })

  it('maps the door\'s answers', async () => {
    const said = (answer: Record<string, unknown>) => async (): Promise<Record<string, unknown>> => answer
    const NOT_TAKEN = 'builder\'s terminal did not take the keys.'
    const MAYBE = 'builder may have taken the keys: read it with harness show before pressing again.'
    const cases: Array<[string, KeyPressDeps['door'], KeyPressResult, string | undefined]> = [
      ['ok', said({ requestId: 'r1', ok: true, pressed: 2 }), { state: 'sent' }, undefined],
      // Nothing went in: one copy, here or on another computer, and no key named.
      ['KEY_NOT_TAKEN, none pressed', said({ ok: false, code: 'KEY_NOT_TAKEN', pressed: 0, key: 'Enter' }), { error: 'KEY_NOT_TAKEN' }, NOT_TAKEN],
      // Enter went in and Esc did not: told "did not take Esc", the leader would press Enter again.
      ['KEY_NOT_TAKEN after one', said({ ok: false, code: 'KEY_NOT_TAKEN', pressed: 1, key: 'Escape' }), { error: 'UNCONFIRMED' }, MAYBE],
      ['KEY_NOT_TAKEN, the first may be in', said({ ok: false, code: 'KEY_NOT_TAKEN', pressed: 0, key: 'Enter', possibly: true }), { error: 'UNCONFIRMED' }, MAYBE],
      ['KEY_NOT_TAKEN after two, the third may be in', said({ ok: false, code: 'KEY_NOT_TAKEN', pressed: 2, key: 'Escape', possibly: true }), { error: 'UNCONFIRMED' }, MAYBE],
      ['AGENT_CHANGED after one', said({ ok: false, code: 'AGENT_CHANGED', pressed: 1 }), { error: 'UNCONFIRMED' }, MAYBE],
      ['PANE_BUSY', said({ ok: false, code: 'PANE_BUSY', pressed: 0 }), { error: 'PANE_BUSY' }, 'builder\'s pane is busy: try again.'],
      ['AGENT_CHANGED', said({ ok: false, code: 'AGENT_CHANGED', pressed: 0 }), { error: 'CHANGED' }, 'builder changed, ask again.'],
      ['AGENT_NOT_FOUND', said({ ok: false, code: 'AGENT_NOT_FOUND', pressed: 0 }), { error: 'NOT_RUNNING' }, 'builder is not running.'],
      // This computer's own daemon has no key door: named as the person knows this computer.
      ['UNSUPPORTED', said({ ok: false, code: 'UNSUPPORTED', pressed: 0 }), { error: 'TOO_OLD' }, 'Update Harness on studio.'],
      ['INVALID_REQUEST', said({ ok: false, code: 'INVALID_REQUEST', pressed: 0 }), { error: 'KEY_NOT_TAKEN' }, NOT_TAKEN],
      ['DAEMON_UNREACHABLE', said({ ok: false, code: 'DAEMON_UNREACHABLE', pressed: 0 }), { error: 'KEY_NOT_TAKEN' }, NOT_TAKEN],
      // The door may have pressed them before the line went quiet: pressed again, they could answer the next dialog.
      ['TIMEOUT', said({ ok: false, code: 'TIMEOUT', pressed: 0, possibly: true }), { error: 'UNCONFIRMED' }, MAYBE],
      ['a throw', async () => { throw new Error('boom') }, { error: 'KEY_NOT_TAKEN' }, NOT_TAKEN],
    ]
    for (const [name, door, result, reason] of cases) {
      const { press, records } = setup({ door })
      expect(await press(request({ keys: ['Enter', 'Esc'] })), name).toEqual(result)
      expect(records, name).toEqual([{ entry: expect.objectContaining({ tabId: 'app' }), result, ...(reason ? { reason } : {}) }])
    }
  })

  it('logs one line per command from another computer, with no name or id', async () => {
    const { press, logs } = setup()
    await press(request())
    await press(request({ id: 'm0abc124', to: { ...other, name: 'other' } }))
    await press(request({ id: 'm0abc125' }), 'm3')
    await press(request({ id: 'm0abc126' }), '')
    // Arrived again: the same command, no second line.
    await press(request())
    expect(logs).toEqual([
      keysLogLine('pressed', ['2', 'Enter'], 'ok'),
      keysLogLine('pressed', ['2', 'Enter'], 'NOT_YOURS'),
      keysLogLine('pressed', ['2', 'Enter'], 'NOT_YOURS'),
      keysLogLine('pressed', ['2', 'Enter'], 'NOT_YOURS'),
    ])
    for (const line of logs) expect(line).not.toMatch(/lead|builder|other|laptop|studio|desk|m1|m2|m3|m0abc/)
  })

  it('logs nothing for this computer\'s own leader: its command is logged once, where it was sent', async () => {
    const { press, logs } = setup()
    expect(await press(request({ from: fromPm }))).toEqual({ state: 'sent' })
    expect(await press(request({ id: 'm0abc124', from: { ...builder, name: 'builder', engine: 'claude', machine: 'studio' }, to: toGuest })))
      .toEqual({ error: 'NOT_LEADER' })
    expect(logs).toEqual([])
  })
})

describe('localDoor', () => {
  const where: Where = { port: 7400, dataDir: '/data', machineId: 'm1' }

  const by = { engine: 'claude', deadlineMs: 50_000 }

  it('localDoor asks agent_keys as the owner\'s tool, waiting for it past its deadline only as long as pressing takes', async () => {
    const request = vi.fn(async (): Promise<Record<string, unknown>> => ({ requestId: 'r1', ok: true }))
    const close = vi.fn()
    const open = vi.fn(async (): Promise<Daemon> => ({ machineId: 'm1', request, close }))
    expect(await localDoor(where, open, () => 42_000)('api', ['Escape'], by)).toEqual({ requestId: 'r1', ok: true })
    expect(open).toHaveBeenCalledWith(where)
    expect(request).toHaveBeenCalledWith('agent_keys', { agentId: 'api', keys: ['Escape'], engine: 'claude', deadlineMs: 50_000 },
      50_000 + KEYS_TIMES.door - 42_000)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('reads the socket\'s own refusals, before any door, as nothing pressed', async () => {
    const cases: Array<[string, KeyPressResult]> = [['UNSUPPORTED', { error: 'TOO_OLD' }], ['OWNER_REQUIRED', { error: 'KEY_NOT_TAKEN' }],
      ['GUEST_NOT_ALLOWED', { error: 'KEY_NOT_TAKEN' }]]
    for (const [code, result] of cases) {
      const open = vi.fn(async (): Promise<Daemon> => ({ machineId: 'm1', close: vi.fn(), request: async () => ({ requestId: 'r1', error: code }) }))
      const { press } = setup({ door: localDoor(where, open) })
      expect(await press(request()), code).toEqual(result)
    }
  })

  it('answers what kept the door from answering as the door answers, and closes the line', async () => {
    const down = vi.fn(async (): Promise<Daemon> => { throw new AgentClientError('DAEMON_UNREACHABLE', 'Harness is not running.') })
    expect(await localDoor(where, down)('api', ['Escape'], by)).toEqual({ ok: false, code: 'DAEMON_UNREACHABLE', pressed: 0 })
    // The line went quiet or closed after the request left: the door may have pressed.
    for (const code of ['TIMEOUT', 'DISCONNECTED']) {
      const close = vi.fn()
      const lost = vi.fn(async (): Promise<Daemon> => ({ machineId: 'm1', close,
        request: async () => { throw new AgentClientError(code, 'Harness did not answer agent_keys in time. Try again.') } }))
      expect(await localDoor(where, lost)('api', ['Enter'], by), code).toEqual({ ok: false, code, pressed: 0, possibly: true })
      expect(close).toHaveBeenCalledTimes(1)
    }
    // The daemon's own refusal, before any door: a daemon without one, or a caller that is not its owner.
    const refused = vi.fn(async (): Promise<Daemon> => ({ machineId: 'm1', close: vi.fn(), request: async () => ({ requestId: 'r1', error: 'UNSUPPORTED' }) }))
    expect(await localDoor(where, refused)('api', ['Enter'], by)).toEqual({ ok: false, code: 'UNSUPPORTED', pressed: 0 })
    // The door's own answer, as it gave it.
    const busy = { requestId: 'r1', ok: false, code: 'PANE_BUSY', pressed: 0 }
    const held = vi.fn(async (): Promise<Daemon> => ({ machineId: 'm1', close: vi.fn(), request: async () => busy }))
    expect(await localDoor(where, held)('api', ['Enter'], by)).toEqual(busy)
  })
})
