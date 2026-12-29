import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StartWord } from '../messages/startLog.js'
import { setAgentSettingsForTest, signedOutForTest, TEST_ACCOUNT } from '../testing/agentSettings.js'
import type { Daemon, openDaemon, Where } from './daemon.js'
import { DESK_MAX_PANES, deskDoor, findTabs, fullLine, fullTabs, pickTab, place, placedLine, tabWord, type Added, type DeskDoor, type DeskTab, type Put } from './deskTab.js'
import type { LedgerMember } from './ledger.js'

const CALLER: LedgerMember = { machineId: 'm1', agentId: 'lead' }
const KID: LedgerMember = { machineId: 'm2', agentId: 'a9' }
const FIRST = '1a2b3c4d5e6f708192a3b4c5d6e7f809', SECOND = '9f8e7d6c5b4a39281706f5e4d3c2b1a0'

/** [count] panes, [member] first when given. */
const panes = (count: number, member?: LedgerMember): LedgerMember[] =>
  Array.from({ length: count }, (_, i) => i === 0 && member ? member : { machineId: 'm1', agentId: `other-${i}` })
const tab = (id: string, name: string, held: LedgerMember[] = [], named = true): DeskTab => ({ id, name, named, panes: held })

/** A door of plain functions, and what was asked of it. [after]: the desk its write answers with. */
function door(tabs: DeskTab[] | null, shared: string[] | null = [], after: DeskTab[] | null = null) {
  const asked: string[] = [], words: StartWord[] = []
  const fake: DeskDoor = {
    tabs: async () => { asked.push('tabs'); return tabs },
    add: async (puts) => { asked.push(`add ${puts.map((put) => `${put.tabId} ${put.pane.agentId}`).join(', ')}`); return after },
    shared: async () => { asked.push('shared'); return shared && new Set(shared) },
    log: async (word) => { words.push(word) },
  }
  return { door: fake, asked, words }
}

let dataDir = ''
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'desk-tab-')) })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  signedOutForTest()
  rmSync(dataDir, { recursive: true, force: true })
})

type Reply = { status?: number; body: unknown } | Error
/** This computer's daemon: its answers to the desk's calls in order (the last one stays), and to `agent_messages`. */
function daemon(replies: Reply[], messages: (payload: Record<string, unknown>) => Record<string, unknown> | Error = () => ({ ok: true })) {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = []
  const requests: Array<Record<string, unknown>> = []
  const lines = { opened: 0, closed: 0 }
  const fetch = (async (url: string, init: RequestInit) => {
    const reply = replies[Math.min(calls.length, replies.length - 1)]
    calls.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined })
    if (reply instanceof Error) throw reply
    return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status: reply.status ?? 200 })
  }) as unknown as typeof globalThis.fetch
  const open: typeof openDaemon = async (where) => {
    lines.opened++
    return {
      machineId: where.machineId,
      request: async (type: string, payload: Record<string, unknown> = {}) => {
        requests.push({ type, ...payload })
        const answer = messages(payload)
        if (answer instanceof Error) throw answer
        return answer
      },
      close: () => { lines.closed++ },
    } satisfies Daemon
  }
  const where: Where = { port: 4321, dataDir, machineId: 'm1' }
  return { desk: deskDoor(where, { fetch, open }), calls, requests, lines }
}
/** The desk as the backend answers with it. */
const desk = (...tabs: unknown[]): Reply => ({ body: { success: true, data: { revision: 3, tabs } } })
const wire = (id: string, name: string, held: unknown[] = [], named = true) => ({ id, name, ...(named ? { nameIsCustom: true } : {}), panes: held })

describe('the tab a harness opens in', () => {
  it('holds the number the backend holds', () => {
    const source = readFileSync(new URL('../../../backend/src/lib/desk.ts', import.meta.url), 'utf8')
    expect(Number(/^export const DESK_MAX_PANES = (\d+)$/m.exec(source)?.[1])).toBe(DESK_MAX_PANES)
  })

  it('is as many as one wait follows in the core', () => {
    // Read, not imported: the core's specs and what they load stay the core's own (#5656).
    const source = readFileSync(new URL('../core/toolWatches.ts', import.meta.url), 'utf8')
    expect(Number(/^export const TOOL_WATCH_MAX_AGENTS = (\d+)$/m.exec(source)?.[1])).toBe(DESK_MAX_PANES)
  })

  it('finds a tab by name in any case', () => {
    const mine = tab(FIRST, 'openharness-01'), viet = tab(SECOND, 'Việt'.normalize('NFC')), unnamed = tab('app', 'New Tab', [], false)
    const tabs = [mine, viet, unnamed]
    expect(findTabs(tabs, 'OpenHarness-01')).toEqual([mine])
    expect(findTabs(tabs, ' openharness-01 ')).toEqual([mine])
    // A shell on macOS can hand over the other Unicode form of the name the app saved.
    expect('Việt'.normalize('NFD')).not.toBe(viet.name)
    expect(findTabs(tabs, 'VIỆT'.normalize('NFD'))).toEqual([viet])
    const twin = tab('ffffffff00', 'OPENHARNESS-01')
    expect(findTabs([...tabs, twin], 'openharness-01')).toEqual([mine, twin])
    // Each window makes up the name of a tab the person never named: only its id finds it.
    expect(findTabs(tabs, 'New Tab')).toEqual([])
    expect(findTabs(tabs, 'app')).toEqual([unnamed])
    expect(findTabs(tabs, FIRST)).toEqual([mine])
    expect(findTabs(tabs, FIRST.slice(0, 8))).toEqual([mine])
    expect(findTabs(tabs, FIRST.slice(0, 7))).toEqual([])
    expect(findTabs(tabs, ' ')).toEqual([])
  })

  it('finds a tab by the name a refusal shows it by, and tells two that read the same apart by id', async () => {
    // An emoji joined by a zero-width character, as a person names a tab: shown without it, the name typed back was unknown.
    const joined = tab(FIRST, '\u{1f468}\u200d\u{1f4bb} dev')
    expect(findTabs([joined], '\u{1f468}\u200d\u{1f4bb} dev')).toEqual([joined])
    expect(findTabs([joined], tabWord(joined).slice(1, -1))).toEqual([joined])
    // Another account's tab can be named as one of the person's, but for a character no one sees.
    const twin = tab(SECOND, 'solo\u200b')
    expect(findTabs([tab(FIRST, 'solo'), twin], 'solo')).toHaveLength(2)
  })

  it('is full only when every tab showing the caller is', () => {
    const room = tab('a', 'a', panes(DESK_MAX_PANES - 1, CALLER)), full = tab('b', 'b', panes(DESK_MAX_PANES, CALLER))
    const elsewhere = tab('c', 'c', panes(DESK_MAX_PANES))
    expect(fullTabs([room, elsewhere], CALLER)).toEqual([])
    expect(fullTabs([full, elsewhere], CALLER)).toEqual([full])
    expect(fullTabs([full, room], CALLER)).toEqual([])
    expect(fullTabs([full, { ...full, id: 'd' }], CALLER)).toHaveLength(2)
    expect(fullTabs([elsewhere], CALLER)).toEqual([])
    // The same agent id on another computer is another harness.
    expect(fullTabs([full], { ...CALLER, machineId: 'm2' })).toEqual([])
  })

  it('names the full tabs in one line', () => {
    const a = tab(FIRST, 'a'), b = tab(SECOND, 'b'), unnamed = tab(SECOND, 'New Tab', [], false)
    expect(fullLine([tab(FIRST, 'openharness-01')])).toBe('"openharness-01" is full: a tab holds 128 harnesses.')
    expect(fullLine([a, b])).toBe('"a" and "b" are full: a tab holds 128 harnesses.')
    expect(fullLine([a, b, tab('c', 'c')])).toBe('"a", "b" and "c" are full: a tab holds 128 harnesses.')
    expect(fullLine([unnamed])).toBe('Tab 9f8e7d6c is full: a tab holds 128 harnesses.')
    expect(fullLine([a, unnamed])).toBe('"a" and tab 9f8e7d6c are full: a tab holds 128 harnesses.')
  })

  it('shows a name with no terminal controls', async () => {
    const hostile = tab(FIRST, '\u001b[2Jso\u202elo\u0007', panes(DESK_MAX_PANES))
    expect(tabWord(hostile)).toBe('"[2Jsolo"')
    expect(fullLine([hostile])).toBe('"[2Jsolo" is full: a tab holds 128 harnesses.')
    expect(await pickTab(door([hostile]).door, { asked: '\u001b[2Jnone', caller: null, local: true })).toEqual({
      word: 'TAB_UNKNOWN', message: 'No tab is named "[2Jnone". Tabs: "[2Jsolo". Nothing was started.',
    })
  })
})

describe('picking the tab', () => {
  const pick = (d: DeskDoor, asked: string | null, caller: LedgerMember | null = CALLER, local = true) => pickTab(d, { asked, caller, local })

  it('refuses a named tab by its word, in order', async () => {
    const tabs = [tab(FIRST, 'a'), tab('app', 'New Tab', [], false), tab(SECOND, 'New Tab', [], false)]
    expect(await pick(door(null).door, 'x')).toEqual({
      word: 'TABS_UNREADABLE', message: 'Harness could not read your tabs. Try again in a moment. Nothing was started.',
    })
    expect(await pick(door(tabs).door, 'x')).toEqual({
      word: 'TAB_UNKNOWN', message: 'No tab is named "x". Tabs: "a", app (no name), 9f8e7d6c (no name). Nothing was started.',
    })
    expect(await pick(door([]).door, 'x')).toEqual({
      word: 'TAB_UNKNOWN', message: 'No tab is named "x": this account has no tabs. Nothing was started.',
    })
    expect(await pick(door([tab(FIRST, 'x'), tab(SECOND, 'X', panes(DESK_MAX_PANES))]).door, 'x')).toEqual({
      word: 'TAB_DOUBLED', message: '2 tabs are named "x". Use the start of its id: 1a2b3c4d, 9f8e7d6c. Nothing was started.',
    })
    // Full before shared: what is shared is not asked for a tab nothing fits in.
    const full = door([tab(FIRST, 'x', panes(DESK_MAX_PANES))], [FIRST])
    expect(await pick(full.door, 'x')).toEqual({
      word: 'TAB_FULL', message: '"x" is full: a tab holds 128 harnesses. Nothing was started.',
    })
    expect(full.asked).toEqual(['tabs'])
    expect(await pick(door([tab(FIRST, 'x')], [FIRST]).door, 'X')).toEqual({
      word: 'TAB_SHARED', message: '"x" is shared with another account. Only the person puts a harness there, in the app. Nothing was started.',
    })
    expect(await pick(door([tab(FIRST, 'New Tab', [], false)], [FIRST]).door, '1a2b3c4d')).toEqual({
      word: 'TAB_SHARED', message: 'Tab 1a2b3c4d is shared with another account. Only the person puts a harness there, in the app. Nothing was started.',
    })
    expect(await pick(door([tab(FIRST, 'x')], null).door, 'x')).toEqual({
      word: 'TABS_UNREADABLE', message: 'Harness could not tell whether "x" is shared with another account. Try again in a moment. Nothing was started.',
    })
  })

  it('takes a tab with room that is not shared', async () => {
    const solo = tab(FIRST, 'Solo', panes(DESK_MAX_PANES - 1))
    expect(await pick(door([solo, tab(SECOND, 'app')], [SECOND]).door, 'solo')).toEqual({ tab: solo })
  })

  it('asks what is shared only for a tab the caller is not in', async () => {
    const mine = tab(FIRST, 'x', [CALLER])
    const inIt = door([mine], [FIRST])
    expect(await pick(inIt.door, 'x')).toEqual({ tab: mine })
    expect(inIt.asked).toEqual(['tabs'])
    expect(await pick(door([tab(FIRST, 'x', [KID])], [FIRST]).door, 'x')).toMatchObject({ word: 'TAB_SHARED' })
    // A person or a program at a terminal is in no tab.
    expect(await pick(door([mine], [FIRST]).door, 'x', null)).toMatchObject({ word: 'TAB_SHARED' })
    expect(await pick(door([mine], null).door, 'x', null)).toMatchObject({ word: 'TABS_UNREADABLE' })
  })

  it('refuses a start with no tab named only when every tab of the caller is full', async () => {
    const full = tab(FIRST, 'a', panes(DESK_MAX_PANES, CALLER)), other = tab(SECOND, 'b', panes(DESK_MAX_PANES, CALLER))
    expect(await pick(door([full, other]).door, null)).toEqual({
      word: 'TAB_FULL', message: '"a" and "b" are full: a tab holds 128 harnesses. Nothing was started.',
    })
    // The app opens it beside the caller, in the one with room: no tab of its own to add a pane to.
    expect(await pick(door([full, tab(SECOND, 'b', panes(DESK_MAX_PANES - 1, CALLER))]).door, null)).toEqual({ tab: null })
  })

  it('goes ahead with an unreadable desk and no tab named', async () => {
    expect(await pick(door(null).door, null)).toEqual({ tab: null })
    expect(await pick(door(null).door, 'x')).toMatchObject({ word: 'TABS_UNREADABLE' })
  })

  it('never reads the desk for a start with no tab and no pane of its own', async () => {
    const d = door([tab(FIRST, 'a', panes(DESK_MAX_PANES, CALLER))])
    expect(await pick(d.door, null, null)).toEqual({ tab: null })
    expect(await pick(d.door, null, null, false)).toEqual({ tab: null })
    expect(d.asked).toEqual([])
  })

  it('on another computer, picks the first tab with room of those showing the caller', async () => {
    const tabs = [tab(FIRST, 'a', panes(DESK_MAX_PANES, CALLER)), tab(SECOND, 'b', panes(3, CALLER)), tab('third', 'c', [KID])]
    const d = door(tabs, [SECOND])
    expect(await pick(d.door, null, CALLER, false)).toEqual({ tab: tabs[1] })
    // The caller's own tab: what is shared is not asked.
    expect(d.asked).toEqual(['tabs'])
  })

  it('on another computer, refuses when every tab showing the caller is full', async () => {
    const tabs = [tab(FIRST, 'a', panes(DESK_MAX_PANES, CALLER)), tab(SECOND, 'b', panes(DESK_MAX_PANES, CALLER))]
    expect(await pick(door(tabs).door, null, CALLER, false)).toEqual({
      word: 'TAB_FULL', message: '"a" and "b" are full: a tab holds 128 harnesses. Nothing was started.',
    })
  })

  it('on another computer, goes on with no tab when no tab shows the caller or the desk cannot be read', async () => {
    expect(await pick(door([tab(FIRST, 'a', [KID])]).door, null, CALLER, false)).toEqual({ tab: null })
    expect(await pick(door(null).door, null, CALLER, false)).toEqual({ tab: null })
  })
})

describe('the desk, through this computer\'s daemon', () => {
  it('reads the tabs', async () => {
    const d = daemon([desk(wire(FIRST, 'Solo', [CALLER]), wire('app', 'New Tab', [], false))])
    expect(await d.desk.tabs()).toEqual([tab(FIRST, 'Solo', [CALLER]), tab('app', 'New Tab', [], false)])
    expect(d.calls).toMatchObject([{ url: 'http://127.0.0.1:4321/api/desk', method: 'GET', headers: { 'x-adapter-local': '1' }, body: undefined }])
  })

  it('takes a 200 that is no desk as unreadable', async () => {
    const account = { revision: 1, tabs: [wire(FIRST, 'Solo')] }
    for (const reply of [{ body: '<html>' }, { body: 'null' }, { body: { success: true, data: {} } }, { body: { success: true, data: null } },
      { body: { success: false, data: account } }, { body: account }, { status: 401, body: { success: true, data: account } }, new Error('fetch failed')]) {
      expect(await daemon([reply]).desk.tabs()).toBeNull()
    }
    // An account with no tabs is one that says so.
    expect(await daemon([desk()]).desk.tabs()).toEqual([])
  })

  it('leaves out a tab or a pane that is malformed', async () => {
    const good = wire(FIRST, 'Solo', [{ machineId: 'm1' }, null, CALLER])
    const d = daemon([desk(null, { id: 7, name: 'x', panes: [] }, { id: SECOND, name: 'x' }, { id: SECOND, panes: [] }, wire('\u001b[2J', 'x'), good)])
    expect(await d.desk.tabs()).toEqual([tab(FIRST, 'Solo', [CALLER])])
  })

  it('adds every pane in one write, and asks again when the answer is lost', async () => {
    const puts: Put[] = [{ tabId: FIRST, pane: KID, caller: CALLER }, { tabId: SECOND, pane: CALLER, caller: null }]
    const at = daemon([desk(wire(FIRST, 'Solo', [CALLER, KID]), wire(SECOND, 'b', [CALLER]))])
    expect(await at.desk.add(puts)).toEqual([tab(FIRST, 'Solo', [CALLER, KID]), tab(SECOND, 'b', [CALLER])])
    expect(at.calls).toMatchObject([{ url: 'http://127.0.0.1:4321/api/desk/ops', method: 'POST', headers: { 'x-adapter-local': '1', 'content-type': 'application/json' } }])
    expect(at.calls[0].body).toEqual({ ops: [{ op: 'pane.add', tabId: FIRST, machineId: 'm2', agentId: 'a9' },
      { op: 'pane.add', tabId: SECOND, machineId: 'm1', agentId: 'lead' }] })

    const lost = daemon([new Error('socket hang up'), desk(wire(FIRST, 'Solo', [CALLER, KID]))])
    expect(await lost.desk.add(puts)).toEqual([tab(FIRST, 'Solo', [CALLER, KID])])
    expect(lost.calls.map((call) => call.body)).toEqual([at.calls[0].body, at.calls[0].body])

    const failing = daemon([{ status: 409, body: { success: false } }])
    expect(await failing.desk.add(puts)).toBeNull()
    expect(failing.calls).toHaveLength(2)
  })

  it('shows the daemon this OS user\'s local credential only where no socket can exist', async () => {
    // A folder too long for a socket has one under the home folder, unless the home is too long as well.
    vi.stubEnv('HOME', `/${'h'.repeat(120)}`)
    const short = daemon([desk()])
    await short.desk.tabs()
    expect(short.calls[0].headers).not.toHaveProperty('X-Harness-Local')
    dataDir = join(dataDir, 'd'.repeat(100))
    mkdirSync(dataDir, { mode: 0o700 })
    const credential = 'c'.repeat(43)
    writeFileSync(join(dataDir, 'hook-credential'), credential, { mode: 0o600 })
    const long = daemon([desk()])
    await long.desk.tabs()
    expect(long.calls[0].headers).toEqual({ 'x-adapter-local': '1', 'X-Harness-Local': credential })
  })

  it('knows what is shared, or says it does not', async () => {
    const asks = (answer: Record<string, unknown> | Error) => daemon([desk()], () => answer)
    setAgentSettingsForTest(dataDir, { agentMessages: false })
    const off = asks({ deskTabs: ['a'] })
    expect(await off.desk.shared()).toEqual(new Set())
    expect(off.lines.opened).toBe(0)

    setAgentSettingsForTest(dataDir, { agentMessages: true })
    const on = asks({ api: 2, deskTabs: ['a'] })
    expect(await on.desk.shared()).toEqual(new Set(['a']))
    expect(on.requests).toEqual([{ type: 'agent_messages', action: 'shares' }])
    expect(on.lines).toEqual({ opened: 1, closed: 1 })
    expect(await asks({ deskTabs: [] }).desk.shared()).toEqual(new Set())
    for (const answer of [{ error: 'MESSAGES_OFF' }, { api: 2, rosters: [] }, { deskTabs: 'a' }, { deskTabs: ['a', null] }]) {
      expect(await asks(answer).desk.shared()).toBeNull()
    }
    const failed = asks(new Error('no answer in time'))
    expect(await failed.desk.shared()).toBeNull()
    expect(failed.lines).toEqual({ opened: 1, closed: 1 })
    expect(await deskDoor({ port: 4321, dataDir, machineId: 'm1' }, { open: async () => { throw new Error('no daemon') } }).shared()).toBeNull()
  })

  it('never takes a setting this computer does not keep for Agent Messages off', async () => {
    // Just signed in, or to another account: the copy reads as off until the daemon has asked the account.
    setAgentSettingsForTest(dataDir, { agentMessages: false })
    const asks = () => daemon([desk()], () => ({ error: 'MESSAGES_OFF' })).desk.shared()
    expect(await asks()).toEqual(new Set())
    const copy = join(dataDir, 'agent-settings.json')
    writeFileSync(copy, readFileSync(copy, 'utf8').replace(TEST_ACCOUNT.machineId, 'machine-of-another'))
    expect(await asks()).toBeNull()
    rmSync(copy)
    expect(await asks()).toBeNull()
  })

  it('gives up on a daemon that never answers', async () => {
    setAgentSettingsForTest(dataDir, { agentMessages: true })
    vi.useFakeTimers()
    const never = (): Promise<never> => new Promise(() => {})
    const silent = deskDoor({ port: 4321, dataDir, machineId: 'm1' }, { fetch: never, open: never })
    const ended: Record<string, unknown> = {}
    void silent.tabs().then((tabs) => { ended.tabs = tabs })
    void silent.add([{ tabId: FIRST, pane: KID, caller: null }]).then((tabs) => { ended.add = tabs })
    void silent.shared().then((shared) => { ended.shared = shared })
    void silent.log('TAB_FULL').then(() => { ended.log = 'done' })
    await vi.advanceTimersByTimeAsync(1_999)
    expect(ended).toEqual({})
    await vi.advanceTimersByTimeAsync(1)
    expect(ended).toEqual({ log: 'done' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ended).toEqual({ log: 'done', tabs: null })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(ended).toEqual({ log: 'done', tabs: null, shared: null })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ended).toEqual({ log: 'done', tabs: null, shared: null, add: null })
  })
})

describe('putting it there', () => {
  const put: Put = { tabId: FIRST, pane: KID, caller: CALLER }
  const solo = tab(FIRST, 'Solo'), holding = tab(FIRST, 'Solo', [KID])

  it('reads where it is from the write\'s answer, logs the word and never fails the start', async () => {
    const d = daemon([desk(wire(FIRST, 'Solo', [KID]))], (payload) => payload.action === 'shares' ? { deskTabs: [] } : { ok: true })
    expect(await place(d.desk, [put])).toEqual([{ state: 'added', tab: holding }])
    expect(d.requests.at(-1)).toEqual({ type: 'agent_messages', action: 'start_outcome', word: 'PANE_ADDED' })
    expect(d.lines.closed).toBe(d.lines.opened)
    const full = tab(FIRST, 'Solo', panes(DESK_MAX_PANES))
    for (const [after, added] of [[[full], { state: 'full', tab: full }], [[tab(SECOND, 'app', [KID])], { state: 'gone', tab: null }], [null, { state: 'failed', tab: null }]] as const) {
      const not = door([], [], after && [...after])
      expect(await place(not.door, [put])).toEqual([added])
      expect(not.asked).toEqual(['shared', `add ${FIRST} a9`])
      expect(not.words).toEqual(['PANE_NOT_ADDED'])
    }
    await expect(deskDoor({ port: 4321, dataDir, machineId: 'm1' }, { open: async () => { throw new Error('no daemon') } }).log('TAB_FULL')).resolves.toBeUndefined()
  })

  // The tab was looked at before the start, up to half an hour ago for one whose engine was installed first.
  it('never puts one in a tab shared since, unless who asked is in it', async () => {
    const shared = door([solo], [FIRST], [holding])
    expect(await place(shared.door, [put])).toEqual([{ state: 'shared', tab: solo }])
    expect(shared.asked).toEqual(['shared', 'tabs'])
    expect(shared.words).toEqual(['PANE_NOT_ADDED'])
    // A person or a program is in no tab.
    const terminal = door([solo], [FIRST], [holding])
    expect(await place(terminal.door, [{ ...put, caller: null }])).toMatchObject([{ state: 'shared' }])
    expect(terminal.asked).toEqual(['shared'])
    // Whether it is shared is not known: not put there either.
    const unknown = door([solo], null, [holding])
    expect(await place(unknown.door, [put])).toEqual([{ state: 'failed', tab: solo }])
    expect(unknown.asked).toEqual(['shared', 'tabs'])
    for (const known of [[FIRST], null]) {
      const own = door([tab(FIRST, 'Solo', [CALLER])], known, [holding])
      expect(await place(own.door, [put])).toEqual([{ state: 'added', tab: holding }])
      expect(own.asked).toEqual(['shared', 'tabs', `add ${FIRST} a9`])
    }
  })

  it('puts several in their tabs with one read and one write, each judged alone', async () => {
    const second = { machineId: 'm1', agentId: 'b1' }
    const d = door([solo, tab(SECOND, 'Ours')], [SECOND], [tab(FIRST, 'Solo', [KID, second])])
    expect(await place(d.door, [put, { ...put, pane: second }, { ...put, tabId: SECOND }])).toMatchObject([{ state: 'added' }, { state: 'added' }, { state: 'shared' }])
    expect(d.asked).toEqual(['shared', 'tabs', `add ${FIRST} a9, ${FIRST} b1`])
    expect(d.words).toEqual(['PANE_ADDED', 'PANE_NOT_ADDED'])
  })

  it('says where the harness is', () => {
    const said = (state: Added['state'], where = '"Solo"') => placedLine({ state, tab: null }, 'gpu', where)
    expect(said('added')).toBe('It is in "Solo".')
    expect(said('full')).toBe('gpu runs, but "Solo" filled meanwhile. It is in ⌘O.')
    expect(said('gone')).toBe('gpu runs, but "Solo" was closed meanwhile. It is in ⌘O.')
    expect(said('shared')).toBe('gpu runs, but "Solo" is shared with another account. It is in ⌘O.')
    expect(said('gone', 'its tab')).toBe('gpu runs, but its tab was closed meanwhile. It is in ⌘O.')
    expect(said('failed')).toBe('gpu runs, but Harness could not put it in "Solo". It is in ⌘O.')
  })
})
