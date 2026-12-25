import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunch, RegisteredSession } from '../lib/registry.js'
import type { Look } from './coreDoor.js'
import { createCodexUpdateSkip, SKIP_AT_ONCE, SKIP_CHECK_MS, SKIP_FOLLOW_MAX, SKIP_REREAD_MS, SKIP_TRIES } from './codexUpdateSkip.js'

const STARTING: AgentLaunch = { state: 'starting' }
const READY: AgentLaunch = { state: 'ready' }
const row = (agentId: string, over: Partial<RegisteredSession> = {}): RegisteredSession =>
  ({ agentId, sessionId: '', engine: 'codex', registeredAt: 0, launch: STARTING, ...over }) as RegisteredSession
const UPDATE: Look = { state: 'asks', dialog: 'update', commands: 0 }
const IDLE: Look = { state: 'idle', dialog: null, commands: 0 }

/** A daemon whose agents' screens are [screens]: each look reads the agent's next one, its last again once used up. */
function setup(screens: Record<string, Look[]> = {}, launchMs?: number) {
  const shown = new Map(Object.entries(screens).map(([id, list]) => [id, [...list]]))
  let reading = 0, most = 0
  const door = {
    look: vi.fn(async ({ agentId }: RegisteredSession) => {
      reading++
      most = Math.max(most, reading)
      await new Promise((done) => setImmediate(done))
      reading--
      const list = shown.get(agentId) ?? [IDLE]
      return list.length > 1 ? list.shift()! : list[0]
    }),
    interrupt: vi.fn(async (_row: RegisteredSession): Promise<'taken' | 'rejected' | 'possibly'> => 'taken'),
  }
  const followed: string[][] = [], lines: string[] = [], counts: string[] = [], ends: string[] = []
  let updates = 0
  // The count of those found at the start, apart: every test's start has one.
  const skip = createCodexUpdateSkip({ door, follow: (ids) => { followed.push([...ids]) }, log: (line) => { (line.includes(' at the start · ') ? counts : line.includes(' start settled · ') ? ends : lines).push(line) }, launchMs,
    skipped: () => { updates++ } })
  // Turns of the event loop until no read runs for three in a row: vi.waitFor would move the test's clock on.
  const settled = async () => {
    for (let quiet = 0, turns = 0; quiet < 3; turns++) {
      if (turns > 10_000) throw new Error('reads never settled')
      await new Promise((done) => setImmediate(done))
      quiet = reading === 0 ? quiet + 1 : 0
    }
  }
  const start = (id: string, over: Partial<RegisteredSession> = {}) => { skip.heard({ kind: 'running', session: row(id, over) }) }
  return {
    skip, door, followed, lines, counts, ends, shown, settled, start, most: () => most, updates: () => updates,
    pressed: () => door.interrupt.mock.calls.map(([pressedRow]) => pressedRow.agentId),
  }
}

// The reads a key or a failed read leaves due are on a clock of the test's own: none runs into the next test.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

describe('a Codex Harness launched that stops at its update screen goes on by Skip (#6109)', () => {
  // An old companion's own Codex (#6109, 0.7.89): no launch record, three weeks at the screen, no conversation, a dsh id.
  const OLD = { launch: undefined, dsh: 'pair/collection-1', registeredAt: Date.UTC(2026, 11, 3) } as Partial<RegisteredSession>
  const HELD: Look = { state: 'unknown', dialog: null, commands: 0 }
  const WORKING: Look = { state: 'working', dialog: null, commands: 0 }

  it('presses Skip for an old companion\'s Codex at the screen when its reads say unknown for 5 minutes after the start (a hold: "the native descriptor pool changed during inspection")', async () => {
    // Read at 0, 2, 12, 72 and 192 s: all unknown. 432 s: the screen.
    const t = setup({ a1: [...Array(5).fill(HELD), UPDATE] })
    t.start('a1', OLD)
    for (let at = 0; at < 900_000 && !t.pressed().length; at += 1_000) {
      await t.settled()
      vi.advanceTimersByTime(1_000)
    }
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    expect(t.lines.join('\n')).not.toContain('reads stopped')
  })

  it('presses Skip for one whose reads fail for 5 minutes after the start, then read', async () => {
    const t = setup({ a1: [UPDATE] })
    const real = t.door.look.getMockImplementation()!
    let failing = true
    t.door.look.mockImplementation(async (r) => {
      if (failing) throw Object.assign(new Error('x'), { code: 'TIMEOUT' })
      return real(r)
    })
    t.start('a1', OLD)
    for (let at = 0; at < 300_000; at += 1_000) { await t.settled(); vi.advanceTimersByTime(1_000) }
    failing = false
    for (let at = 0; at < 1_800_000 && !t.pressed().length; at += 1_000) { await t.settled(); vi.advanceTimersByTime(1_000) }
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
  })

  it('keeps reading one that stays unread, ever more slowly, at most every 30 minutes, and says so once', async () => {
    const t = setup({ a1: [HELD] })
    t.start('a1', OLD)
    for (let at = 0; at < 6 * 3_600_000; at += 60_000) { await t.settled(); vi.advanceTimersByTime(60_000) }
    await t.settled()
    const reads = t.door.look.mock.calls.length
    // 2 s, 10 s, 1, 2, 4, 8, 16 min, then every 30: within 6 h, 8 + 10.
    expect(reads).toBeGreaterThanOrEqual(16)
    expect(reads).toBeLessThanOrEqual(20)
    expect(t.lines).toEqual(['[codex-update] reads slowed · unread'])
  })

  it('hears the question of an old companion\'s Codex, no launch: followed from its first read, read when it asks', async () => {
    const t = setup({ a1: [HELD, UPDATE] })
    t.start('a1', OLD)
    await t.settled()
    expect(t.followed.at(-1)).toEqual(['a1'])
    t.skip.asked('a1')
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
  })

  it('takes a first read of another question as no answer: read again, and pressed once the update screen shows', async () => {
    const t = setup({ a1: [{ state: 'asks', dialog: 'trust', commands: 0 }, UPDATE] })
    t.start('a1', OLD)
    await t.settled()
    expect(t.pressed()).toEqual([])
    vi.advanceTimersByTime(2_000)
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
  })

  it.each([['at its prompt', IDLE], ['with a draft', { state: 'draft', dialog: null, commands: 0 } as Look]])(
    'lets one go for good once it reads past the screen, %s, and follows it no more', async (_, past) => {
      const t = setup({ a1: [past, UPDATE] })
      t.start('a1', OLD)
      await t.settled()
      vi.advanceTimersByTime(3_600_000)
      await t.settled()
      expect(t.door.look).toHaveBeenCalledTimes(1)
      expect(t.followed.at(-1) ?? []).toEqual([])
    })

  it('keeps reading one the core says is at work, as it says of a screen it cannot read with a turn open, and presses once the screen shows', async () => {
    const t = setup({ a1: [WORKING, UPDATE] })
    t.start('a1', OLD)
    for (let at = 0; at < 3_600_000 && !t.pressed().length; at += 1_000) { await t.settled(); vi.advanceTimersByTime(1_000) }
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    expect(t.counts).toEqual(['[codex-update] at the start · 1 Codex · 0 at the screen · 0 unread · 1 working · 0 past'])
  })

  it('reads a row the core turned down as changed again, as it is told now', async () => {
    const t = setup()
    t.door.look.mockImplementation(async (r) => (r.sessionId === 's2' ? UPDATE : HELD))
    t.start('a1', OLD)
    await t.settled()
    t.start('a1', { ...OLD, sessionId: 's2' })
    vi.advanceTimersByTime(2_000)
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
  })

  it('follows an old row that launches again as a launch, then as before once that read is over, until it reads past the screen', async () => {
    const t = setup({ a1: [HELD] }, 60_000)
    t.start('a1', OLD)
    await t.settled()
    t.start('a1', { ...OLD, launch: STARTING })
    await t.settled()
    vi.advanceTimersByTime(60_000)
    await t.settled()
    expect(t.followed.at(-1)).toEqual(['a1'])
    t.shown.set('a1', [IDLE])
    vi.advanceTimersByTime(1_800_000)
    await t.settled()
    expect(t.followed.at(-1)).toEqual([])
  })

  it('counts those found at the start once, none when there were none, and never one heard of later', async () => {
    const t = setup({ b1: [UPDATE] })
    t.start('c1', { engine: 'claude' as const })
    await t.settled()
    t.start('b1', OLD)
    await t.settled()
    expect(t.pressed()).toEqual(['b1'])
    expect(t.counts).toEqual(['[codex-update] at the start · 0 Codex · 0 at the screen · 0 unread · 0 working · 0 past'])
  })

  it('counts one that ended before its first read as past the screen', async () => {
    const t = setup({ a1: [UPDATE], a2: [UPDATE] })
    t.start('a1', OLD)
    t.start('a2', OLD)
    t.skip.heard({ kind: 'ended', agentId: 'a2' })
    await t.settled()
    expect(t.counts).toEqual(['[codex-update] at the start · 2 Codex · 1 at the screen · 0 unread · 0 working · 1 past'])
  })

  it('says once how all found at the start ended, once each has an end: skipped, past by itself, still unread at the slow reads', async () => {
    const t = setup({ a1: [HELD, IDLE], a2: [UPDATE, UPDATE, IDLE], a3: [HELD] })
    for (const id of ['a1', 'a2', 'a3']) t.start(id, OLD)
    for (let at = 0; at < 30 * 60_000; at += 60_000) { await t.settled(); vi.advanceTimersByTime(60_000) }
    await t.settled()
    // a3's reads are not slowed yet: no line while one has no end.
    expect(t.ends).toEqual([])
    for (let at = 0; at < 3 * 3_600_000; at += 60_000) { await t.settled(); vi.advanceTimersByTime(60_000) }
    await t.settled()
    expect(t.ends).toEqual(['[codex-update] start settled · 3 Codex · 1 skipped · 1 past · 0 left at the screen · 1 still unread · 0 ended'])
    // One heard of later has no part in it.
    t.start('b1', OLD)
    await t.settled()
    expect(t.ends).toHaveLength(1)
  })

  it('gives a launch found at the start no end while its launch read lasts: it may read its prompt before the screen', async () => {
    const t = setup({ a1: [IDLE, UPDATE, UPDATE, IDLE] }, 60_000)
    t.start('a1')
    await t.settled()
    expect(t.ends).toEqual([])
    t.skip.asked('a1')
    await t.settled()
    vi.advanceTimersByTime(SKIP_CHECK_MS.taken)
    await t.settled()
    expect(t.ends).toEqual(['[codex-update] start settled · 1 Codex · 1 skipped · 0 past · 0 left at the screen · 0 still unread · 0 ended'])
  })

  it('gives a launch found at the start an end when its turn ends while its launch read lasts (Builder08)', async () => {
    const t = setup({ a1: [IDLE] }, 60_000)
    t.start('a1')
    await t.settled()
    t.skip.ended('a1')
    for (let at = 0; at < 3 * 3_600_000; at += 60_000) { await t.settled(); vi.advanceTimersByTime(60_000) }
    await t.settled()
    expect(t.ends).toEqual(['[codex-update] start settled · 1 Codex · 0 skipped · 1 past · 0 left at the screen · 0 still unread · 0 ended'])
  })

  it('counts one at the start that stops running before its end as ended, and one whose keys are used up as left at the screen', async () => {
    const t = setup({ a1: [HELD], a2: [UPDATE] })
    t.start('a1', OLD)
    t.start('a2', OLD)
    await t.settled()
    t.skip.heard({ kind: 'ended', agentId: 'a1' })
    for (let at = 0; at < 60_000; at += 1_000) { await t.settled(); vi.advanceTimersByTime(1_000) }
    await t.settled()
    expect(t.pressed()).toEqual(['a2', 'a2', 'a2'])
    expect(t.ends).toEqual(['[codex-update] start settled · 2 Codex · 0 skipped · 0 past · 1 left at the screen · 0 still unread · 1 ended'])
  })

  it(`frees 40 old rows at the screen with a slow daemon, ${SKIP_AT_ONCE} reads at a time, and counts them once all were read`, async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `p${i}`)
    const t = setup(Object.fromEntries(ids.map((id, i) => [id, i % 4 === 0 ? [HELD, HELD, UPDATE] : [UPDATE]])))
    for (const id of ids) t.start(id, OLD)
    t.start('done', { ...OLD })
    t.shown.set('done', [IDLE])
    for (let at = 0; at < 120_000; at += 1_000) { await t.settled(); vi.advanceTimersByTime(1_000) }
    await t.settled()
    expect(new Set(t.pressed())).toEqual(new Set(ids))
    expect(t.most()).toBeLessThanOrEqual(SKIP_AT_ONCE)
    expect(t.counts).toEqual(['[codex-update] at the start · 41 Codex · 30 at the screen · 10 unread · 0 working · 1 past'])
  })

  it('presses Skip once for one at the screen as its launch starts, read twice first, and lets it go', async () => {
    const t = setup({ a1: [UPDATE] })
    t.start('a1')
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    expect(t.door.interrupt).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1', engine: 'codex' }))
    expect(t.door.look).toHaveBeenCalledTimes(2)
    expect(t.lines).toEqual(['[codex-update] skip · taken · 0 followed'])
    expect(t.followed).toEqual([['a1'], []])
  })

  it('presses Skip once for each of 50 at the screen, at most four read at once', async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `a${i}`)
    const t = setup(Object.fromEntries(ids.map((id) => [id, [UPDATE]])))
    for (const id of ids) t.start(id)
    await t.settled()
    expect(t.pressed().sort()).toEqual([...ids].sort())
    expect(t.most()).toBeLessThanOrEqual(SKIP_AT_ONCE)
  })

  it('reads one again when it asks, the screen drawn after its launch started', async () => {
    const t = setup({ a1: [IDLE, UPDATE] })
    t.start('a1')
    await t.settled()
    expect(t.pressed()).toEqual([])
    t.skip.asked('a1')
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
  })

  it('reads one followed since the watch last caught up once more: a question asked before it was followed', async () => {
    const t = setup({ a1: [IDLE, UPDATE] })
    t.start('a1')
    await t.settled()
    t.skip.caughtUp()
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    t.skip.caughtUp()
    await t.settled()
    expect(t.door.look).toHaveBeenCalledTimes(3)
  })

  it('presses Skip for one already waiting when this service first hears of it, its launch long ready (an older version\'s)', async () => {
    const t = setup({ a1: [UPDATE] })
    t.start('a1', { launch: READY })
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    // Followed until it was let go: a question it asks meanwhile is heard.
    expect(t.followed).toEqual([['a1'], []])
  })

  it('reads one long ready once only, as it is told again and again', async () => {
    const t = setup()
    for (let i = 0; i < 5; i++) t.start('a1', { launch: READY })
    await t.settled()
    expect(t.door.look).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the person answered first', IDLE],
    ['another screen came up meanwhile', { state: 'asks', dialog: 'trust', commands: 0 } as Look],
  ])('sends nothing when %s, read again right before the key', async (_, then) => {
    const t = setup({ a1: [UPDATE, then] })
    t.start('a1')
    await t.settled()
    expect(t.pressed()).toEqual([])
    expect(t.lines).toEqual(['[codex-update] skip not sent · the screen changed'])
  })

  // Every row is a pane Harness made (lib/tmuxAgentDiscovery.ts keeps only the panes this daemon tagged): whatever its
  // launch says, Codex stands at its screen there because Harness started it.
  it.each([
    ['a row from before launch records (none at all)', { launch: undefined }],
    ['a launch that failed as it timed out', { launch: { state: 'failed', error: 'START_TIMEOUT' } as AgentLaunch }],
    ['a launch held, its pane starting it again', { launch: { state: 'held', service: 'native', detail: 'x', startsAgain: true } as AgentLaunch }],
  ])('presses Skip for a Codex at the screen in a pane Harness made: %s', async (_, over) => {
    const t = setup({ a1: [UPDATE] })
    t.start('a1', over)
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
  })

  it.each([
    ['a Codex the person typed into a terminal Harness opened for them', { terminalHost: true }],
    ['a guest\'s Codex, which only that guest drives', { guest: 'guest@example.test' }],
    ['another engine', { engine: 'claude' as const }],
  ])('never reads or presses a key for %s', async (_, over) => {
    const t = setup({ a1: [UPDATE] })
    t.start('a1', over)
    t.skip.asked('a1')
    t.skip.caughtUp()
    await t.settled()
    expect(t.door.look).not.toHaveBeenCalled()
    expect(t.pressed()).toEqual([])
    expect(t.followed).toEqual([])
  })

  it('reads nothing between a key and the read due after it, however often it asks or is told, and starts again at its next launch', async () => {
    const t = setup({ a1: [UPDATE] })
    t.start('a1')
    t.skip.asked('a1')
    t.skip.asked('a1')
    await t.settled()
    t.start('a1', { launch: READY })
    t.skip.asked('a1')
    t.start('a1', { launch: READY })
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    // Restarted: starting again after ready.
    t.start('a1')
    await t.settled()
    expect(t.pressed()).toEqual(['a1', 'a1'])
  })

  it('lets a launch go when its turn ends, it ends, it is taken, or its launch read is over and it reads past the screen', async () => {
    const t = setup({}, 60_000)
    for (const id of ['a1', 'a2', 'a3', 'a4']) t.start(id)
    t.skip.ended('a1')
    t.skip.heard({ kind: 'ended', agentId: 'a2' })
    t.skip.heard({ kind: 'taken', from: 'a3', to: 'b3' })
    expect(t.followed.at(-1)).toEqual(['a4'])
    await t.settled()
    vi.advanceTimersByTime(60_000)
    await t.settled()
    expect(t.followed.at(-1)).toEqual([])
  })

  it(`follows at most ${SKIP_FOLLOW_MAX} launches, and the next when one is let go, read as it is`, async () => {
    const ids = Array.from({ length: SKIP_FOLLOW_MAX + 1 }, (_, i) => `a${i}`)
    const last = ids.at(-1)!
    const t = setup({ [last]: [IDLE, UPDATE] })
    for (const id of ids) t.start(id)
    await t.settled()
    expect(t.followed.at(-1)).toHaveLength(SKIP_FOLLOW_MAX)
    expect(t.followed.at(-1)).not.toContain(last)
    t.skip.ended('a0')
    await t.settled()
    // Followed in a0's place, read, skipped and let go.
    expect(t.followed.some((ids) => ids.length === SKIP_FOLLOW_MAX && ids.includes(last))).toBe(true)
    expect(t.pressed()).toEqual([last])
    expect(t.followed.at(-1)).toHaveLength(SKIP_FOLLOW_MAX - 1)
  })

  it(`presses again a little later when the core turned the key down with nothing gone in, ${SKIP_TRIES} keys at most`, async () => {
    const t = setup({ a1: [UPDATE] })
    t.door.interrupt.mockResolvedValue('rejected')
    t.start('a1')
    for (let i = 0; i < SKIP_TRIES + 1; i++) {
      await t.settled()
      vi.advanceTimersByTime(2_000)
    }
    await t.settled()
    expect(t.pressed()).toEqual(Array(SKIP_TRIES).fill('a1'))
  })

  it.each(['taken', 'possibly'] as const)(`presses again, within ${SKIP_TRIES} keys, a key that went in (%s) with the screen still there on both reads a little later`,
    async (result) => {
    const t = setup({ a1: [UPDATE] })
    t.door.interrupt.mockResolvedValue(result)
    t.start('a1')
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    vi.advanceTimersByTime(SKIP_CHECK_MS[result] - 1)
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    for (let i = 0; i < SKIP_TRIES + 1; i++) {
      vi.advanceTimersByTime(SKIP_CHECK_MS[result])
      await t.settled()
    }
    expect(t.pressed()).toEqual(Array(SKIP_TRIES).fill('a1'))
    expect(t.lines.at(-1)).toBe(`[codex-update] left at the screen · ${SKIP_TRIES} keys`)
  })

  it('presses no more once the screen is gone at the read after the key', async () => {
    const t = setup({ a1: [UPDATE, UPDATE, IDLE] })
    t.start('a1')
    await t.settled()
    vi.advanceTimersByTime(60_000)
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    expect(t.door.look).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['a read that failed', 'fails'],
    ['a screen the daemon could not read', 'unreadable'],
  ] as const)('reads one long waiting again after %s, a little later each time, and presses once it shows the screen', async (_, how) => {
    const t = setup({ a1: [UPDATE] })
    const bad = () => how === 'fails'
      ? t.door.look.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'DAEMON_GONE' }))
      : t.door.look.mockResolvedValueOnce({ state: 'unreadable', dialog: null, commands: 0 })
    bad(); bad()
    t.start('a1', { launch: READY })
    await t.settled()
    vi.advanceTimersByTime(SKIP_REREAD_MS[0])
    await t.settled()
    expect(t.pressed()).toEqual([])
    vi.advanceTimersByTime(SKIP_REREAD_MS[1] - 1)
    await t.settled()
    expect(t.pressed()).toEqual([])
    vi.advanceTimersByTime(1)
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
  })

  const UNKNOWN: Look = { state: 'unknown', dialog: null, commands: 0 }

  it('presses at the question of a launch that read blank for 80 s', async () => {
    const t = setup({ a1: [UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UPDATE] })
    t.start('a1')
    for (const ms of [2_000, 10_000, 60_000, 8_000]) {
      await t.settled()
      vi.advanceTimersByTime(ms)
    }
    await t.settled()
    expect(t.pressed()).toEqual([])
    t.skip.asked('a1')
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
  })

  it('reads a launch blank past 72 s again at growing gaps while its launch read lasts, and presses once it is drawn, with no question', async () => {
    const t = setup({ a1: [UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UPDATE] })
    t.start('a1')
    for (const ms of SKIP_REREAD_MS.slice(0, 5)) {
      await t.settled()
      vi.advanceTimersByTime(ms)
    }
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    expect(t.lines.join('\n')).not.toContain('stopped')
  })

  it('presses at a question 5 s into the 60 s wait after failed reads, not at the wait\'s end', async () => {
    const t = setup({ a1: [UNKNOWN, UNKNOWN, UNKNOWN, UPDATE] })
    t.start('a1')
    for (const ms of [SKIP_REREAD_MS[0], SKIP_REREAD_MS[1], 5_000]) {
      await t.settled()
      vi.advanceTimersByTime(ms)
    }
    await t.settled()
    t.skip.asked('a1')
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    // The reread it cleared does not read it again: the key's own read is next, 5 s on.
    vi.advanceTimersByTime(SKIP_REREAD_MS[2])
    await t.settled()
    expect(t.door.look).toHaveBeenCalledTimes(3 + 2 + 2)
  })

  it('presses at once for a question that came while a read ran and failed, with no wait for the reread', async () => {
    const t = setup({ a1: [UNKNOWN, UPDATE] })
    t.start('a1')
    t.skip.asked('a1')
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
  })

  it('a question wins over neither the wait after a key nor keys used up', async () => {
    const t = setup({ a1: [UPDATE] })
    t.start('a1')
    await t.settled()
    t.skip.asked('a1')
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    for (let i = 0; i < SKIP_TRIES; i++) {
      vi.advanceTimersByTime(SKIP_CHECK_MS.taken)
      await t.settled()
    }
    expect(t.lines.at(-1)).toBe(`[codex-update] left at the screen · ${SKIP_TRIES} keys`)
    const reads = t.door.look.mock.calls.length
    t.skip.asked('a1')
    await t.settled()
    expect(t.door.look).toHaveBeenCalledTimes(reads)
    expect(t.pressed()).toEqual(Array(SKIP_TRIES).fill('a1'))
  })

  it('says a look that failed by its kind, never its words, and presses nothing', async () => {
    const t = setup()
    t.door.look.mockRejectedValueOnce(Object.assign(new Error('private words'), { code: 'DAEMON_GONE' }))
    t.start('a1')
    await t.settled()
    expect(t.pressed()).toEqual([])
    expect(t.lines).toEqual(['[codex-update] read failed · DAEMON_GONE'])
  })

  describe('the update behind it (#6109, part 2)', () => {
    it('is asked for after a key the core took or may have taken, never after one it refused', async () => {
      for (const [result, n] of [['taken', 1], ['possibly', 1], ['rejected', 0]] as const) {
        const t = setup({ a1: [UPDATE, UPDATE, IDLE] })
        t.door.interrupt.mockResolvedValueOnce(result)
        t.start('a1')
        await t.settled()
        expect(t.updates()).toBe(n)
      }
    })

    it('is never asked for where Codex showed no screen: Skip until next version, or its check turned off', async () => {
      const t = setup({ a1: [IDLE] })
      t.start('a1')
      await t.settled()
      expect([t.pressed(), t.updates()]).toEqual([[], 0])
    })
  })

  describe('says when an agent\'s update screen is gone, for a message Harness sends it after a restart', () => {
    it('once the read after its key shows the screen gone', async () => {
      const t = setup({ a1: [UPDATE, UPDATE, IDLE] })
      const gone = t.skip.gone('a1', 60_000)
      t.start('a1')
      await t.settled()
      expect(t.pressed()).toEqual(['a1'])
      vi.advanceTimersByTime(SKIP_CHECK_MS.taken)
      await t.settled()
      expect(await gone).toBe(true)
    })

    it('once its question closes, or it ends', async () => {
      const t = setup({ a1: [UPDATE] })
      const closed = t.skip.gone('a1', 60_000)
      t.skip.rests('a1')
      expect(await closed).toBe(true)
      t.start('a2', { launch: READY })
      await t.settled()
      const ended = t.skip.gone('a2', 60_000)
      t.skip.heard({ kind: 'ended', agentId: 'a2' })
      expect(await ended).toBe(true)
    })

    it('null for one its caller ended, which leaves a wait that took its place waiting', async () => {
      const t = setup({ a1: [UPDATE] })
      const over = new AbortController()
      const first = t.skip.gone('a1', 60_000, over.signal)
      over.abort()
      expect(await first).toBe(null)
      const stale = new AbortController()
      const older = t.skip.gone('a1', 60_000, stale.signal)
      const newer = t.skip.gone('a1', 60_000)
      expect(await older).toBe(null)
      stale.abort()
      t.skip.rests('a1')
      expect(await newer).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('null for one another wait took over, false when its time is over first, and nothing is left', async () => {
      const t = setup({ a1: [UPDATE] })
      const first = t.skip.gone('a1', 60_000)
      const second = t.skip.gone('a1', 60_000)
      expect(await first).toBe(null)
      vi.advanceTimersByTime(60_000)
      expect(await second).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
      // A close told after its end changes nothing.
      t.skip.rests('a1')
    })
  })
})
