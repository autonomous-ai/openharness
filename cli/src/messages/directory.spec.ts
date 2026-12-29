import { afterEach, describe, expect, it, vi } from 'vitest'
import { accountScope, accountTabsOf, type DirectoryTab, inAccount, keysTab, type Member, MessageDirectory, parseDirectory } from './directory.js'

/* The account's own part of the directory (docs/plans/2026-12-10-account-agent-messages-design.md, section 1): its own
 * tabs and harnesses, from the account's own tab data only. This computer is m1, the account's other computer m2; Bob
 * is another account. */

const pane = (machineId: string, agentId: string): Member => ({ machineId, agentId })
const LEAD = pane('m1', 'lead'), API = pane('m2', 'api'), OPS = pane('m1', 'ops'), WEB = pane('m2', 'web')
/** As a roster lists them (sharedDirectory.ts): Bob's harnesses, and this account's own harness in Bob's tab. */
const BOB: Member = { machineId: 'mB', agentId: 'bob', accountId: 'u-bob' }
const BOB2: Member = { machineId: 'mB', agentId: 'bob2', accountId: 'u-bob' }
const GUEST: Member = { machineId: 'm1', agentId: 'guest', accountId: 'u-me' }

/** The backend's answer (`GET /api/agent-messages`): the account's machines and its desk tabs. */
const answer = (tabs: Array<Record<string, unknown>>) =>
  ({ revision: 1, machines: [{ machineId: 'm1', name: 'studio' }, { machineId: 'm2', name: 'laptop' }], tabs })

/** The shared tabs merged in as sharedTabsFor does: the account's own `ops`, shared as `s1`, gains Bob's harness; Bob's
 *  tab `s2` is a tab of its own, listing this account's harness there under its account. */
const merged = (s2: Partial<DirectoryTab> = {}) => (desk: DirectoryTab[]): DirectoryTab[] => [
  ...desk.map((t) => (t.id === 'ops' ? { ...t, sharedTabId: 's1', panes: [...t.panes, BOB] } : t)),
  { id: 's2', sharedTabId: 's2', name: 'bob', named: true, panes: [GUEST, BOB2], ...s2 },
]

function directoryOver(tabs: Array<Record<string, unknown>>,
  over: { on?: () => boolean; s2?: Partial<DirectoryTab>; read?: () => Promise<unknown>; outside?: () => ReadonlySet<string> } = {}) {
  return new MessageDirectory({ read: over.read ?? (async () => answer(tabs)), self: () => 'm1', on: over.on, extra: merged(over.s2), outside: over.outside, now: () => 0 })
}

afterEach(() => { vi.restoreAllMocks() })

describe('the desk\'s tabs as read', () => {
  it('takes no tab under an id this computer keeps for messages no tab carries', () => {
    const tabs = ['hachi', 'replied', 'told', 'started', 'relayed', 'app'].map((id) => ({ id, name: id, panes: [LEAD] }))
    expect(parseDirectory(answer(tabs))?.tabs.map((t) => t.id)).toEqual(['app'])
  })

  it('a listing\'s leader is not read: a backend from before #5165 still lists one', () => {
    const [tab] = parseDirectory(answer([{ id: 'app', name: 'app', panes: [LEAD], leader: { machineId: 'm1', agentId: 'lead' } }]))!.tabs
    expect(tab).not.toHaveProperty('leader')
    expect(tab).toEqual({ id: 'app', name: 'app', named: true, panes: [LEAD] })
  })
})

describe('the account in the directory', () => {
  it('the account is its own tabs and its own harnesses, never another account\'s', async () => {
    const directory = directoryOver([{ id: 'app', name: 'app', panes: [LEAD, API] }, { id: 'ops', name: 'ops', panes: [OPS] }])
    await directory.refresh()
    const scope = directory.account()
    expect(scope.tabs.map((t) => t.id)).toEqual(['app', 'ops'])
    // Bob's harness in the tab this account shares is his account's, and his tab is his.
    expect(scope.tabs[1].panes).toEqual([OPS])
    expect(scope.members).toEqual([LEAD, API, OPS])
    expect(inAccount(scope, API)).toBe(true)
    expect(inAccount(scope, BOB)).toBe(false)
    expect(inAccount(scope, GUEST)).toBe(false)
    expect(accountTabsOf(scope, OPS).map((t) => t.id)).toEqual(['ops'])
    expect(accountTabsOf(scope, GUEST)).toEqual([])
    // A pane a roster gave an account is that roster's entry, never the desk's word for one of this account's own,
    // whatever machine it names.
    expect(accountScope({ revision: 1, machines: new Map(), tabs: [{ id: 'x', name: 'x', named: true, panes: [GUEST] }] }, () => true, 'm1').members).toEqual([])
    // One value a settle: every request until the next read or merge reads the same account.
    expect(directory.account()).toBe(scope)
  })

  it('a pane on a computer the account does not list is not the account\'s', async () => {
    const directory = directoryOver([{ id: 'app', name: 'app', panes: [LEAD, pane('m9', 'stray'), API] }])
    // This computer is the account's before any read; the others as the last read lists them.
    expect(directory.ownMachine('m1')).toBe(true)
    expect(directory.ownMachine('m2')).toBe(false)
    await directory.refresh()
    expect(directory.ownMachine('m2')).toBe(true)
    expect(directory.ownMachine('m9')).toBe(false)
    expect(directory.account().members).toEqual([LEAD, API])
    expect(directory.account().tabs[0].panes).toEqual([LEAD, API])
    // Signed out, this computer has no id: an empty one names no computer.
    expect(new MessageDirectory({ read: async () => null, self: () => '' }).ownMachine('')).toBe(false)
  })

  it('a desk pane on a computer the account does not list is in no tab, while a roster\'s entry for another account\'s harness is', async () => {
    // A harness shared in from another account and placed in one of its tabs (Ken, 2026-12-11): the backend lists only
    // the account's machines' panes, and this computer keeps the rule too, should one ever list another's.
    const STRAY = pane('m9', 'stray')
    const directory = directoryOver([{ id: 'app', name: 'app', panes: [LEAD, STRAY, API] }, { id: 'ops', name: 'ops', panes: [OPS, pane('mB', 'bob')] }])
    await directory.refresh()
    expect(directory.current()!.tabs.flatMap((t) => t.panes)).not.toContainEqual(STRAY)
    expect(directory.tabsOf(STRAY)).toEqual([])
    expect(directory.peers(LEAD)).toEqual([API])
    expect(directory.shared(LEAD, STRAY)).toBeNull()
    // Bob's harness in `ops`, shared with him, is his roster's entry: a teammate as before, never the desk's bare pane.
    expect(directory.peers(OPS)).toEqual([BOB])
    expect(directory.peers(GUEST)).toEqual([BOB2])
  })

  it('each harness once, by its computer and agent id', async () => {
    // A harness on m2 with the same agent id as lead on m1 is another harness, as inAccount reads it.
    const twin = pane('m2', 'lead')
    const directory = directoryOver([{ id: 'app', name: 'app', panes: [LEAD, API] }, { id: 'ops', name: 'ops', panes: [OPS, LEAD, twin] }])
    await directory.refresh()
    const scope = directory.account()
    expect(scope.members).toEqual([LEAD, API, OPS, twin])
    expect(accountTabsOf(scope, LEAD).map((t) => t.id)).toEqual(['app', 'ops'])
    expect(inAccount(scope, twin)).toBe(true)
  })

  it('a harness of the account that another account\'s tab lists is not the account\'s, wherever its desk pane is', async () => {
    // guest@m1 works in Bob's tab, which lists it under this account, and its pane is also in the account's `app`; lead
    // is in `app` alone.
    const guest = pane('m1', 'guest')
    const directory = directoryOver([{ id: 'app', name: 'app', panes: [LEAD, guest] }, { id: 'ops', name: 'ops', panes: [OPS, guest] }])
    await directory.refresh()
    const scope = directory.account()
    expect(scope.members).toEqual([LEAD, OPS])
    expect(inAccount(scope, guest)).toBe(false)
    expect(accountTabsOf(scope, guest)).toEqual([])
    // In its tabs it is a teammate as before.
    expect(directory.shared(guest, LEAD)?.id).toBe('app')
    expect(directory.shared(guest, BOB2)?.id).toBe('s2')
  })

  it('a harness with a pane in the desk tab its Desktop shows another account\'s tab in is not the account\'s, with no roster held', async () => {
    // api@m2 works in Carol's tab, which the Desktop shows in `member`; its pane is also in the account's `app`. No roster
    // of Carol's tab is held here, and m2 has said nothing of it.
    const directory = new MessageDirectory({ self: () => 'm1', now: () => 0,
      read: async () => answer([{ id: 'app', name: 'app', panes: [LEAD, API] }, { id: 'member', name: 'carol', panes: [API] }]),
      extra: (desk) => desk.map((t) => (t.id === 'member' ? { ...t, theirs: 'c'.repeat(24) } : t)) })
    await directory.refresh()
    const scope = directory.account()
    expect(scope.members).toEqual([LEAD])
    expect(inAccount(scope, API)).toBe(false)
    // In its tabs it is a teammate as before.
    expect(directory.shared(API, LEAD)?.id).toBe('app')
  })

  it('another computer\'s harness that another account\'s tab lists is the account\'s until its own computer marks it so', async () => {
    // web@m2 is in the account's `web`; Bob's tab lists it under this account, which only m2 may say it asked for.
    let marked: ReadonlySet<string> = new Set()
    const directory = directoryOver([{ id: 'web', name: 'web', panes: [WEB, API] }],
      { s2: { panes: [GUEST, { ...WEB, accountId: 'u-me' }, BOB2] }, outside: () => marked })
    await directory.refresh()
    expect(inAccount(directory.account(), WEB)).toBe(true)
    // m2's answer to who marks it: out of the account, in its tabs as before.
    marked = new Set(['m2/web'])
    expect(inAccount(directory.account(), WEB)).toBe(false)
    expect(directory.shared(WEB, API)?.id).toBe('web')
  })

  it('tells which of this computer\'s harnesses work in another account\'s tab, for its answer to who', async () => {
    // guest@m1 is in Bob's tab, asked for from here; ops@m1 has a pane in the desk tab the Desktop shows a tab in; web@m2
    // is listed by Bob's tab, which m2 alone may say.
    const directory = new MessageDirectory({ self: () => 'm1', now: () => 0,
      read: async () => answer([{ id: 'app', name: 'app', panes: [LEAD, OPS] }, { id: 'member', name: 'carol', panes: [OPS] }]),
      extra: (desk) => [...desk.map((t) => (t.id === 'member' ? { ...t, theirs: 'c'.repeat(24) } : t)),
        { id: 's2', sharedTabId: 's2', name: 'bob', named: true, panes: [GUEST, { ...WEB, accountId: 'u-me' }, BOB2] }] })
    await directory.refresh()
    expect([LEAD, OPS, pane('m1', 'guest'), WEB].map((m) => directory.theirTab(m))).toEqual([false, true, true, false])
  })

  it('keysTab: a tab both are in, else the sender\'s first own tab, whatever tab a setting says it leads', async () => {
    // A backend from before #5165 still names a tab's leader: nothing decides by it.
    const directory = directoryOver([
      { id: 'web', name: 'web', panes: [LEAD, WEB] },
      { id: 'app', name: 'app', panes: [LEAD, API], leader: LEAD },
    ])
    await directory.refresh()
    const scope = directory.account()
    expect(keysTab(scope, LEAD, API)?.id).toBe('app')
    // ops@m1 is in neither of lead's tabs.
    expect(keysTab(scope, LEAD, OPS)?.id).toBe('web')
    expect(keysTab(scope, API, OPS)?.id).toBe('app')
    // A sender in no tab of the account: its own harness in Bob's tab included.
    expect(keysTab(scope, GUEST, WEB)).toBeUndefined()
  })

  it('off, there is no account', async () => {
    let on = false
    const directory = directoryOver([{ id: 'app', name: 'app', panes: [LEAD, API] }], { on: () => on })
    // Unread, there is none either.
    expect(directory.account()).toEqual({ tabs: [], members: [] })
    await directory.refresh()
    expect(directory.account()).toEqual({ tabs: [], members: [] })
    on = true
    expect(directory.account().members).toEqual([LEAD, API])
    on = false
    expect(directory.account()).toEqual({ tabs: [], members: [] })
  })

  it('logs the directory\'s size at each read, counts only', async () => {
    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
    let down = false
    const desk = [{ id: 'app', name: 'app', panes: [LEAD, API] }, { id: 'ops', name: 'ops', panes: [OPS] }, { id: 'web', name: 'web', panes: [WEB] }]
    const directory = directoryOver([], { read: async () => { if (down) throw new Error('down'); return answer(desk) } })
    // The size the backend answered, which the desk's caps bound (24 tabs of 128 panes): not Bob's, merged in after.
    await directory.refresh()
    expect(logged).toEqual(['[agent-messages] directory · 4 panes · 3 tabs'])
    // Not a cached answer, a merge or a failed read.
    await directory.refresh()
    directory.rebuild()
    down = true
    await directory.refresh(true)
    expect(logged).toHaveLength(1)
    down = false
    await directory.refresh(true)
    expect(logged).toEqual(['[agent-messages] directory · 4 panes · 3 tabs', '[agent-messages] directory · 4 panes · 3 tabs'])
  })

  it('says when it was last read well: a failed read keeps the last answer, and its time', async () => {
    let clock = 1_000, down = false
    const directory = new MessageDirectory({ read: async () => { if (down) throw new Error('down'); return answer([]) }, self: () => 'm1', now: () => clock })
    expect(directory.lastRead()).toBe(-Infinity)
    await directory.refresh()
    expect(directory.lastRead()).toBe(1_000)
    clock = 90_000
    down = true
    expect(await directory.refresh()).not.toBeNull()
    expect(directory.lastRead()).toBe(1_000)
    down = false
    await directory.refresh()
    expect(directory.lastRead()).toBe(90_000)
  })
})
