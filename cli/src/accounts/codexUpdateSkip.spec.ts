import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunch, RegisteredSession } from '../lib/registry.js'
import type { Look } from './coreDoor.js'
import { createCodexUpdateSkip, LAUNCH_REREAD_MS, SKIP_AT_ONCE, SKIP_CHECK_MS, SKIP_FOLLOW_MAX, SKIP_REREAD_MS, SKIP_TRIES } from './codexUpdateSkip.js'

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
  const followed: string[][] = [], lines: string[] = []
  const skip = createCodexUpdateSkip({ door, follow: (ids) => { followed.push([...ids]) }, log: (line) => { lines.push(line) }, launchMs })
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
    skip, door, followed, lines, shown, settled, start, most: () => most,
    pressed: () => door.interrupt.mock.calls.map(([pressedRow]) => pressedRow.agentId),
  }
}

// The reads a key or a failed read leaves due are on a clock of the test's own: none runs into the next test.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

describe('a Codex Harness launched that stops at its update screen goes on by Skip (#6109)', () => {
  it('presses Skip once for one at the screen as its launch starts, read twice first, and lets it go', async () => {
    const t = setup({ a1: [UPDATE] })
    t.start('a1')
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    expect(t.door.interrupt).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1', engine: 'codex' }))
    expect(t.door.look).toHaveBeenCalledTimes(2)
    expect(t.lines).toEqual(['[codex-update] skip · taken · 0 launches followed'])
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
    // Not followed: its launch read is over, and it is read only once.
    expect(t.followed).toEqual([])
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

  it('lets a launch go when its turn ends, it ends, it is taken, or its launch read would be over', () => {
    const t = setup({}, 60_000)
    for (const id of ['a1', 'a2', 'a3', 'a4']) t.start(id)
    t.skip.ended('a1')
    t.skip.heard({ kind: 'ended', agentId: 'a2' })
    t.skip.heard({ kind: 'taken', from: 'a3', to: 'b3' })
    expect(t.followed.at(-1)).toEqual(['a4'])
    vi.advanceTimersByTime(60_000)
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

  it(`stops reading one outside a launch whose reads fail ${SKIP_REREAD_MS.length + 1} times in a row, never saying it is at the screen`, async () => {
    const t = setup()
    t.door.look.mockRejectedValue(Object.assign(new Error('x'), { code: 'DAEMON_GONE' }))
    t.start('a1', { launch: READY })
    for (const ms of [...SKIP_REREAD_MS, 600_000]) {
      await t.settled()
      vi.advanceTimersByTime(ms)
    }
    await t.settled()
    expect(t.door.look).toHaveBeenCalledTimes(SKIP_REREAD_MS.length + 1)
    expect(t.lines.at(-1)).toBe('[codex-update] reads stopped · unread')
    expect(t.lines.join('\n')).not.toContain('left at the screen')
    // Until it asks: then it is read again.
    vi.advanceTimersByTime(3_600_000)
    await t.settled()
    expect(t.door.look).toHaveBeenCalledTimes(SKIP_REREAD_MS.length + 1)
    t.skip.asked('a1')
    await t.settled()
    expect(t.door.look).toHaveBeenCalledTimes(SKIP_REREAD_MS.length + 2)
  })

  const UNKNOWN: Look = { state: 'unknown', dialog: null, commands: 0 }

  it('presses at the question of a launch that read blank for 80 s', async () => {
    const t = setup({ a1: [UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UPDATE] })
    t.start('a1')
    for (const ms of [...SKIP_REREAD_MS, 8_000]) {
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
    for (const ms of LAUNCH_REREAD_MS.slice(0, 5)) {
      await t.settled()
      vi.advanceTimersByTime(ms)
    }
    await t.settled()
    expect(t.pressed()).toEqual(['a1'])
    expect(t.lines.join('\n')).not.toContain('stopped')
  })

  it('stops reading a launch that stays blank when its launch read is over, saying so, never that it is at the screen', async () => {
    const t = setup({}, 60_000)
    t.door.look.mockResolvedValue(UNKNOWN)
    t.start('a1')
    for (const ms of [...LAUNCH_REREAD_MS, 3_600_000]) {
      await t.settled()
      vi.advanceTimersByTime(ms)
    }
    await t.settled()
    // Followed 60 s: read at 0, 2, 12 and 72 s, the last outside its launch read.
    expect(t.door.look).toHaveBeenCalledTimes(SKIP_REREAD_MS.length + 1)
    expect(t.lines).toEqual(['[codex-update] reads stopped · unread'])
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
