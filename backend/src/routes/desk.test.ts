import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
const mocks = vi.hoisted(() => ({
  prisma: { desk: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() } },
  changed: vi.fn(), auth: vi.fn(),
}))
vi.mock('../lib/prisma.js', () => ({ prisma: mocks.prisma }))
vi.mock('../lib/bus.js', () => ({ publishDeskChanged: mocks.changed }))
vi.mock('../lib/ssoAuth.js', async original => ({ ...await original<typeof import('../lib/ssoAuth.js')>(), authenticateAccessToken: mocks.auth }))
import { deskRoutes } from './desk.js'
import {
  applyDeskOp, applyDeskOps, deskLayoutSchema, deskOpSchema, deskTabSchema, parseTabs,
  DESK_MAX_ARRANGED_TILES, DESK_MAX_PANES, DESK_MAX_TABS, DESK_NAME_MAX, type DeskLayout, type DeskTab,
} from '../lib/desk.js'
import { registerAuthMiddleware } from '../middlewares/authMiddleware.js'
import { errorHandler } from '../middlewares/errorHandler.js'
import { logger } from '../utils/logger.js'

const user = { sub: 'u1', email: 'd@example.com', role: 'user', autonomousEnv: 'prod' as const }
const tab = (id: string, panes: Array<[string, string]> = []): DeskTab =>
  ({ id, name: `Tab ${id}`, panes: panes.map(([machineId, agentId]) => ({ machineId, agentId })) })
const panesOf = (n: number): Array<[string, string]> => Array.from({ length: n }, (_, i) => ['m1', `a${i}`])
const tiles = (n: number): Array<[number, number, number, number]> =>
  Array.from({ length: n }, (_, i) => [i / n, 0, (i + 1) / n, 1])
// The most a tab carries (spec, Data): the longest ids, a 32-character preset for every count 2 to DESK_MAX_PANES,
// 20 arrangements of DESK_MAX_ARRANGED_TILES tiles in the longest number JSON prints, the longest tmux layout, name and
// tab id. More arrangements than the desk keeps, so what is measured is what the desk keeps.
const fraction = 0.0000012345678901234567
const fullTab = (t: number, panes: number): DeskTab => ({
  id: `t${t}`.padEnd(64, 'x'),
  name: `Tab ${t}`.padEnd(DESK_NAME_MAX, 'x'),
  nameIsCustom: true,
  panes: Array.from({ length: panes }, (_, p) => ({ machineId: `m${p}`.padEnd(128, 'x'), agentId: `a${p}`.padEnd(160, 'x') })),
  layout: {
    presets: Object.fromEntries(Array.from({ length: DESK_MAX_PANES - 1 }, (_, i) => [String(i + 2), 'p'.repeat(32)])),
    sizes: Object.fromEntries(Array.from({ length: 20 }, (_, s) => [`${s}:`.padEnd(80, 'x'),
      Array.from({ length: DESK_MAX_ARRANGED_TILES }, () => [fraction, fraction, fraction, fraction] as [number, number, number, number])])),
    tmux: 'x'.repeat(4096),
  },
})
/** The desk a seed of DESK_MAX_TABS full tabs of `panes` panes leaves: 16 arrangements a tab, layouts held to the cap. */
const seededDesk = (panes: number): DeskTab[] => {
  const seed = Array.from({ length: DESK_MAX_TABS }, (_, t) => fullTab(t, panes))
  for (const t of seed) expect(deskTabSchema.safeParse(t).success).toBe(true)
  const { tabs } = applyDeskOp([], { op: 'seed', tabs: seed })
  expect(tabs.map(t => Object.keys(t.layout?.sizes ?? {}).length)).toEqual(Array(DESK_MAX_TABS).fill(16))
  return tabs
}
/** A seed of `tabs` as an app sends it to /api/desk/ops. */
const seedBody = (tabs: DeskTab[]) => JSON.stringify({ ops: [{ op: 'seed', tabs }] })
const OPS_BODY_MAX = 2 * 1024 * 1024

describe('desk ops — the merge rule', () => {
  it('creates, renames, moves and closes tabs, and says when nothing moved', () => {
    let r = applyDeskOp([], { op: 'tab.create', id: 'a', name: 'Local' })
    expect(r.changed).toBe(true)
    r = applyDeskOp(r.tabs, { op: 'tab.create', id: 'a', name: 'Local' })     // the same click twice
    expect(r.changed).toBe(false)
    r = applyDeskOp(r.tabs, { op: 'tab.create', id: 'b', name: 'Blender', index: 0 })
    expect(r.tabs.map(t => t.id)).toEqual(['b', 'a'])
    r = applyDeskOp(r.tabs, { op: 'tab.rename', id: 'a', name: 'Home', nameIsCustom: true })
    expect(r.tabs[1]).toMatchObject({ name: 'Home', nameIsCustom: true })
    r = applyDeskOp(r.tabs, { op: 'tab.move', id: 'a', index: 0 })
    expect(r.tabs.map(t => t.id)).toEqual(['a', 'b'])
    r = applyDeskOp(r.tabs, { op: 'tab.close', id: 'b' })
    expect(r.tabs.map(t => t.id)).toEqual(['a'])
    r = applyDeskOp(r.tabs, { op: 'tab.close', id: 'b' })                      // already gone
    expect(r.changed).toBe(false)
  })

  it('adds, moves and removes panes; a pane is one (machine, agent) once per tab', () => {
    let r = applyDeskOps([tab('a')], [
      { op: 'pane.add', tabId: 'a', machineId: 'm1', agentId: 'x' },
      { op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'y' },
      { op: 'pane.add', tabId: 'a', machineId: 'm1', agentId: 'x' },            // twice = once
    ])
    expect(r.tabs[0].panes).toEqual([{ machineId: 'm1', agentId: 'x' }, { machineId: 'm2', agentId: 'y' }])
    r = applyDeskOp(r.tabs, { op: 'pane.move', tabId: 'a', machineId: 'm2', agentId: 'y', index: 0 })
    expect(r.tabs[0].panes[0]).toEqual({ machineId: 'm2', agentId: 'y' })
    r = applyDeskOp(r.tabs, { op: 'pane.remove', tabId: 'a', machineId: 'm1', agentId: 'x' })
    expect(r.tabs[0].panes).toHaveLength(1)
    expect(applyDeskOp(r.tabs, { op: 'pane.remove', tabId: 'a', machineId: 'm1', agentId: 'x' }).changed).toBe(false)
  })

  it('drops an op on a tab that is gone — close here, add there, and the add lands on nothing', () => {
    // Window A closed the tab; window B, offline, queued a pane for it. B's replay must not resurrect it.
    const afterClose = applyDeskOp([tab('a'), tab('b')], { op: 'tab.close', id: 'a' }).tabs
    const replayed = applyDeskOps(afterClose, [
      { op: 'pane.add', tabId: 'a', machineId: 'm1', agentId: 'x' },
      { op: 'tab.rename', id: 'a', name: 'Renamed' },
      { op: 'tab.move', id: 'a', index: 0 },
    ])
    expect(replayed.changed).toBe(false)
    expect(replayed.tabs.map(t => t.id)).toEqual(['b'])
  })

  it('carries a tab\'s layout as one value: replaced whole, idempotent, dropped for a tab that is gone', () => {
    const layout: DeskLayout = { presets: { '2': 'rows' }, sizes: { '2:manual': [[0, 0, 0.3, 1], [0.3, 0, 1, 1]] } }
    let r = applyDeskOp([tab('a')], { op: 'tab.layout', id: 'a', layout })
    expect(r.changed).toBe(true)
    expect(r.tabs[0].layout).toEqual(layout)
    expect(applyDeskOp(r.tabs, { op: 'tab.layout', id: 'a', layout }).changed).toBe(false)
    r = applyDeskOp(r.tabs, { op: 'tab.layout', id: 'a', layout: { presets: { '2': 'columns' } } })
    expect(r.tabs[0].layout).toEqual({ presets: { '2': 'columns' } })          // replaced, not merged
    expect(applyDeskOp(r.tabs, { op: 'tab.layout', id: 'gone', layout }).changed).toBe(false)
    // The terminal client's exact arrangement (tmux's layout string) is kept with the rest.
    const tmux: DeskLayout = { presets: { '2': 'columns' }, tmux: 'acfd,120x31,0,0{60x31,0,0,0,59x31,61,0,1}' }
    expect(applyDeskOp(r.tabs, { op: 'tab.layout', id: 'a', layout: tmux }).tabs[0].layout).toEqual(tmux)
    expect(deskTabSchema.safeParse({ ...tab('a'), layout: { tmux: 'x'.repeat(4097) } }).success).toBe(false)
    expect(deskTabSchema.safeParse({ ...tab('a'), layout }).success).toBe(true)
    expect(deskTabSchema.safeParse({ ...tab('a'), layout: { sizes: { k: [[0, 0, 2, 1], [0, 0, 1, 1]] } } }).success).toBe(false)
  })

  it('a List layout is kept whole', () => {
    // The Desktop's List writes `list` for every count 2..20 (DESK_MAX_ARRANGED_TILES) and nothing else in presets. The
    // schema takes keys up to 128 and the backend stores layout ids as opaque strings: all 127 here are kept as sent.
    const presets = Object.fromEntries(Array.from({ length: 127 }, (_, i) => [String(i + 2), 'list']))
    const layout: DeskLayout = { presets, sizes: { '4:manual': tiles(4) } }
    const r = applyDeskOp([tab('a', panesOf(4))], { op: 'tab.layout', id: 'a', layout })
    expect(r.changed).toBe(true)
    expect(r.tabs[0].layout).toEqual(layout)
    expect(Object.keys(r.tabs[0].layout?.presets ?? {})).toHaveLength(127)
    expect(deskTabSchema.safeParse(r.tabs[0]).success).toBe(true)
    expect(parseTabs(r.tabs)).toEqual(r.tabs)
  })

  it('seeds a computer\'s own tabs once, by id, and never past the cap', () => {
    const local = [tab('l1', [['m1', 'x']]), tab('l2')]
    let r = applyDeskOp([tab('a')], { op: 'seed', tabs: local })
    expect(r.tabs.map(t => t.id)).toEqual(['a', 'l1', 'l2'])
    expect(applyDeskOp(r.tabs, { op: 'seed', tabs: local }).changed).toBe(false)   // second sign-in: nothing
    const many = Array.from({ length: DESK_MAX_TABS + 5 }, (_, i) => tab(`t${i}`))
    r = applyDeskOp([], { op: 'seed', tabs: many.slice(0, DESK_MAX_TABS) })
    expect(r.tabs).toHaveLength(DESK_MAX_TABS)
    expect(applyDeskOp(r.tabs, { op: 'tab.create', id: 'one-more', name: 'x' }).changed).toBe(false)
  })

  it('holds 128 panes a tab: the 21st and the 128th pane.add land, the 129th changes nothing', () => {
    const adds = panesOf(129).map(([machineId, agentId]) => ({ op: 'pane.add' as const, tabId: 'a', machineId, agentId }))
    expect(applyDeskOp(applyDeskOps([tab('a')], adds.slice(0, 20)).tabs, adds[20]).changed).toBe(true)
    const full = applyDeskOps([tab('a')], adds.slice(0, 127)).tabs
    expect(applyDeskOp(full, adds[127]).changed).toBe(true)
    const dropped = { panes: 0, layoutEntries: 0 }
    const r = applyDeskOps([tab('a')], adds, dropped)
    expect(r.tabs[0].panes).toHaveLength(128)
    expect(r.tabs[0].panes.at(-1)).toEqual({ machineId: 'm1', agentId: 'a127' })
    expect(dropped).toEqual({ panes: 1, layoutEntries: 0 })
  })

  it('two adds at 127 panes: the first lands, the second changes nothing', () => {
    // Two windows add the 128th and the 129th at once: the desk applies them in order and takes one.
    const r = applyDeskOps([tab('a', panesOf(127))], [
      { op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'first' },
      { op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'second' },
    ])
    expect(r.tabs[0].panes).toHaveLength(128)
    expect(r.tabs[0].panes.at(-1)).toEqual({ machineId: 'm2', agentId: 'first' })
  })

  it('takes a layout of up to 128 tiles, the apps\' own cap, with presets keyed 2 to 128', () => {
    // The schema takes what an app can hold; what the desk keeps of it is layoutKept's (arrangements held to 20 tiles).
    const preset = (key: string) => deskLayoutSchema.safeParse({ presets: { [key]: 'auto' } }).success
    for (const key of ['2', '9', '10', '20', '21', '64', '65', '128']) expect(preset(key)).toBe(true)
    for (const key of ['1', '129', '02']) expect(preset(key)).toBe(false)
    expect(deskLayoutSchema.safeParse({ sizes: { '128:manual': tiles(128) } }).success).toBe(true)
    expect(deskLayoutSchema.safeParse({ sizes: { '129:manual': tiles(129) } }).success).toBe(false)
  })

  it('takes up to 64 arrangements a layout, as many as a window keeps, and refuses more', () => {
    // Counted before any is read: a 2 MiB body could otherwise carry ~60k for the desk to validate and drop.
    const sizes = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${i}:manual`, tiles(2)]))
    expect(deskLayoutSchema.safeParse({ sizes: sizes(64) }).success).toBe(true)
    expect(deskLayoutSchema.safeParse({ sizes: sizes(65) }).success).toBe(false)
    expect(deskLayoutSchema.safeParse({ sizes: { ...sizes(65), bad: 'x' } }).error?.issues).toHaveLength(1)
    // A stored layout of more still costs only that layout, never the tab.
    expect(parseTabs([{ ...tab('a', panesOf(2)), layout: { sizes: sizes(65) } }])).toEqual([tab('a', panesOf(2))])
  })

  it('keeps every preset, 2 to 128, and the arrangements of up to DESK_MAX_ARRANGED_TILES tiles, dropping and counting the rest, never the op', () => {
    // Past 20 tiles a tab is Main left or List and is never sized by hand: an arrangement of 21 goes, the rest stays.
    const presets = Object.fromEntries(Array.from({ length: 127 }, (_, i) => [String(i + 2), i % 2 ? 'list' : 'mainAndGrid']))
    const layout: DeskLayout = { presets, sizes: { '20:manual': tiles(20), '21:manual': tiles(21) }, tmux: 'acfd,120x31,0,0' }
    const dropped = { panes: 0, layoutEntries: 0 }
    let r = applyDeskOp([tab('a')], { op: 'tab.layout', id: 'a', layout }, dropped)
    expect(r.tabs[0].layout).toEqual({ presets, sizes: { '20:manual': tiles(20) }, tmux: 'acfd,120x31,0,0' })
    expect(dropped).toEqual({ panes: 0, layoutEntries: 1 })
    // The arrangement over 20 is dropped before the last 16 are kept, so it never takes a kept one's place.
    const sixteen = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`${i}:manual`, tiles(2)]))
    r = applyDeskOp(r.tabs, { op: 'tab.layout', id: 'a', layout: { sizes: { ...sixteen, '21:manual': tiles(21) } } })
    expect(r.tabs[0].layout).toEqual({ sizes: sixteen })
    // A layout of only an arrangement over 20 leaves the tab with none.
    r = applyDeskOp(r.tabs, { op: 'tab.layout', id: 'a', layout: { sizes: { '128:manual': tiles(128) } } })
    expect(r.changed).toBe(true)
    expect(r.tabs[0]).not.toHaveProperty('layout')
    expect(applyDeskOp(r.tabs, { op: 'tab.layout', id: 'a', layout: { sizes: { '21:manual': tiles(21) } } }).changed).toBe(false)
  })

  it('seeds a tab of 128 panes whole, its arrangements held to DESK_MAX_ARRANGED_TILES as any other', () => {
    const seeded = { ...tab('s', panesOf(128)), layout: { presets: { '5': 'rows', '128': 'list' }, sizes: { '21:manual': tiles(21) } } }
    expect(applyDeskOp([], { op: 'seed', tabs: [seeded] }).tabs).toEqual([{ ...tab('s', panesOf(128)), layout: { presets: { '5': 'rows', '128': 'list' } } }])
  })

  it('keeps a pane once a tab when a seed or a stored tab repeats it, as pane.add does', () => {
    const repeated = tab('a', [['m1', 'a0'], ['m1', 'a1'], ['m1', 'a0'], ['m2', 'a0']])
    const once = tab('a', [['m1', 'a0'], ['m1', 'a1'], ['m2', 'a0']])
    expect(applyDeskOp([], { op: 'seed', tabs: [repeated] }).tabs).toEqual([once])
    expect(parseTabs([repeated])).toEqual([once])
  })

  it('reads stored tabs shape by shape and drops what does not parse', () => {
    expect(parseTabs([tab('a'), { id: 'b' }, 'junk', tab('a')])).toEqual([tab('a')])
    expect(parseTabs(null)).toEqual([])
  })

  it('reads a stored tab of 128 panes whole and drops only an arrangement over DESK_MAX_ARRANGED_TILES', () => {
    const big = { ...tab('big', panesOf(128)), layout: { sizes: { '21:manual': tiles(21) } } }
    const mixed = { ...tab('mixed', panesOf(25)), layout: { presets: { '5': 'rows', '25': 'list' }, sizes: { '25:manual': tiles(25) }, tmux: 'acfd,120x31,0,0' } }
    const team = { ...tab('team', panesOf(20)), layout: { presets: { '20': 'mainAndGrid' }, sizes: { '20:manual': tiles(20) } } }
    const read = parseTabs([big, mixed, team])
    expect(read).toEqual([
      tab('big', panesOf(128)),
      { ...tab('mixed', panesOf(25)), layout: { presets: { '5': 'rows', '25': 'list' }, tmux: 'acfd,120x31,0,0' } },
      team,
    ])
    expect(read[0]).not.toHaveProperty('layout')
  })

  it('keeps a stored tab whose layout does not parse, without that layout', () => {
    // A layout key this backend does not know (a later backend's) costs the layout, never the tab and its panes.
    const [read] = parseTabs([{ ...tab('a', panesOf(3)), layout: { presets: { '3': 'rows' }, focus: 2 } }])
    expect(read).toEqual(tab('a', panesOf(3)))
    expect(read).not.toHaveProperty('layout')
  })

  it('the schema\'s fullest desk, 24 tabs of 128 panes, is read whole and its seed body is under 2 MiB', () => {
    // The most a desk can hold: the ops route's body limit (routes/desk.ts) must take a seed of it.
    expect(JSON.stringify(fraction)).toHaveLength(24)
    const tabs = seededDesk(128)
    expect(tabs.every(t => t.panes.length === 128)).toBe(true)
    expect(parseTabs(tabs)).toEqual(tabs)
    expect(Buffer.byteLength(seedBody(tabs))).toBeLessThan(OPS_BODY_MAX)
  })
})

// #5664: a start from a repository is a tile on the desk while it clones, beside the tab's panes.
const clone = (creationId: string, index: number, machineId = 'm1') =>
  ({ machineId, creationId, repository: 'owner/big-repo', engine: 'codex', index })
const cloneId = (n: number) => `c${n}`.padEnd(32, '0')

describe('desk clones — a tile whose agent does not exist yet', () => {
  it('adds a clone once, moves it, removes it, and changes nothing on a tab that is gone', () => {
    const add = { op: 'clone.add' as const, tabId: 'a', ...clone(cloneId(1), 1) }
    let r = applyDeskOp([tab('a', [['m1', 'x']])], add)
    expect(r.changed).toBe(true)
    expect(r.tabs[0]).toEqual({ ...tab('a', [['m1', 'x']]), clones: [clone(cloneId(1), 1)] })
    expect(applyDeskOp(r.tabs, add).changed).toBe(false)                         // the same click twice
    expect(applyDeskOp(r.tabs, { ...add, index: 0 }).changed).toBe(false)        // an add only places: it moves nothing
    const move = { op: 'clone.move' as const, tabId: 'a', machineId: 'm1', creationId: cloneId(1), index: 0 }
    r = applyDeskOp(r.tabs, move)
    expect(r.changed).toBe(true)
    expect(r.tabs[0].clones).toEqual([clone(cloneId(1), 0)])
    expect(applyDeskOp(r.tabs, move).changed).toBe(false)                        // already there
    expect(applyDeskOp(r.tabs, { ...move, tabId: 'gone' }).changed).toBe(false)
    r = applyDeskOp(r.tabs, { op: 'clone.remove', tabId: 'a', machineId: 'm1', creationId: cloneId(1) })
    expect(r.tabs[0]).toEqual(tab('a', [['m1', 'x']]))
    expect(applyDeskOp(r.tabs, { op: 'clone.remove', tabId: 'a', machineId: 'm1', creationId: cloneId(1) }).changed).toBe(false)
    expect(applyDeskOp(r.tabs, { ...add, tabId: 'gone' }).changed).toBe(false)
  })

  it('the agent fills its tile in one write: the clone leaves and the agent lands at its place', () => {
    const start = applyDeskOp([tab('a', [['m1', 'x'], ['m1', 'y']])], { op: 'clone.add', tabId: 'a', ...clone(cloneId(1), 1) }).tabs
    const r = applyDeskOps(start, [
      { op: 'clone.remove', tabId: 'a', machineId: 'm1', creationId: cloneId(1) },
      { op: 'pane.add', tabId: 'a', machineId: 'm1', agentId: 'big', index: 1 },
    ])
    expect(r.tabs[0]).toEqual(tab('a', [['m1', 'x'], ['m1', 'big'], ['m1', 'y']]))
  })

  it('a move that lands after the agent filled the tile changes nothing: the clone does not come back', () => {
    const start = applyDeskOp([tab('a', [['m1', 'x']])], { op: 'clone.add', tabId: 'a', ...clone(cloneId(1), 1) }).tabs
    const filled = applyDeskOps(start, [
      { op: 'clone.remove', tabId: 'a', machineId: 'm1', creationId: cloneId(1) },
      { op: 'pane.add', tabId: 'a', machineId: 'm1', agentId: 'big', index: 1 },
    ]).tabs
    const late = applyDeskOp(filled, { op: 'clone.move', tabId: 'a', machineId: 'm1', creationId: cloneId(1), index: 0 })
    expect(late.changed).toBe(false)
    expect(late.tabs[0]).toEqual(tab('a', [['m1', 'x'], ['m1', 'big']]))
  })

  it('counts a clone among the 128 tiles of a tab: past them neither a pane nor a clone lands', () => {
    const dropped = { panes: 0, layoutEntries: 0 }
    const full = applyDeskOp([tab('a', panesOf(127))], { op: 'clone.add', tabId: 'a', ...clone(cloneId(1), 127) }).tabs
    expect(full[0].clones).toHaveLength(1)
    let r = applyDeskOp(full, { op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'z' }, dropped)
    expect(r.changed).toBe(false)
    r = applyDeskOp(full, { op: 'clone.add', tabId: 'a', ...clone(cloneId(2), 0) }, dropped)
    expect(r.changed).toBe(false)
    expect(dropped).toEqual({ panes: 2, layoutEntries: 0 })
    // A full tab's clone still filled by its agent: the clone leaves first.
    r = applyDeskOps(full, [
      { op: 'clone.remove', tabId: 'a', machineId: 'm1', creationId: cloneId(1) },
      { op: 'pane.add', tabId: 'a', machineId: 'm1', agentId: 'big' },
    ])
    expect(r.tabs[0].panes).toHaveLength(128)
    expect(r.tabs[0].clones).toBeUndefined()
  })

  it('leaves the clones alone under an older app\'s pane ops, which count agents only', () => {
    const start = applyDeskOp([tab('a', [['m1', 'x']])], { op: 'clone.add', tabId: 'a', ...clone(cloneId(1), 0) }).tabs
    const r = applyDeskOps(start, [
      { op: 'pane.add', tabId: 'a', machineId: 'm1', agentId: 'y', index: 0 },
      { op: 'pane.move', tabId: 'a', machineId: 'm1', agentId: 'x', index: 0 },
      { op: 'tab.rename', id: 'a', name: 'Home', nameIsCustom: true },
    ])
    expect(r.tabs[0].clones).toEqual([clone(cloneId(1), 0)])
    expect(r.tabs[0].panes).toEqual([{ machineId: 'm1', agentId: 'x' }, { machineId: 'm1', agentId: 'y' }])
  })

  it('reads, seeds and serves a tab with clones; a clone past 128 tiles, or twice, is not kept', () => {
    const withClones = { ...tab('a', panesOf(2)), clones: [clone(cloneId(1), 0), clone(cloneId(2), 5, 'm2')] }
    expect(deskTabSchema.safeParse(withClones).success).toBe(true)
    expect(parseTabs([withClones])).toEqual([withClones])
    expect(applyDeskOp([], { op: 'seed', tabs: [withClones] }).tabs).toEqual([withClones])
    const twice = { ...tab('b'), clones: [clone(cloneId(1), 0), clone(cloneId(1), 3)] }
    expect(parseTabs([twice])).toEqual([{ ...tab('b'), clones: [clone(cloneId(1), 0)] }])
    const over = { ...tab('c', panesOf(127)), clones: [clone(cloneId(1), 0), clone(cloneId(2), 1)] }
    expect(parseTabs([over])[0].clones).toEqual([clone(cloneId(1), 0)])
  })

  it('takes only a clone whose fields are what an app writes: owner/name, never an address', () => {
    const ok = { op: 'clone.add', tabId: 'a', ...clone(cloneId(1), 0) }
    expect(deskOpSchema.safeParse(ok).success).toBe(true)
    for (const bad of [
      { ...ok, repository: 'https://github.com/owner/big-repo.git' },
      { ...ok, repository: 'git@alias:owner/big-repo' },
      { ...ok, repository: 'owner' },
      { ...ok, creationId: 'short' },
      { ...ok, creationId: 'x'.repeat(97) },
      { ...ok, engine: '' },
      { ...ok, engine: 'e'.repeat(65) },
      { ...ok, index: -1 },
      { ...ok, task: 'secret' },
    ]) expect(deskOpSchema.safeParse(bad).success).toBe(false)
    // A move names the clone and its place, and nothing else of it.
    const move = { op: 'clone.move', tabId: 'a', machineId: 'm1', creationId: cloneId(1), index: 0 }
    expect(deskOpSchema.safeParse(move).success).toBe(true)
    for (const bad of [
      { ...move, index: undefined },
      { ...move, index: 129 },
      { ...move, creationId: 'short' },
      { ...move, repository: 'owner/big-repo' },
    ]) expect(deskOpSchema.safeParse(bad).success).toBe(false)
  })
})

describe('desk routes', () => {
  let app: FastifyInstance
  beforeEach(async () => {
    vi.resetAllMocks()
    mocks.auth.mockResolvedValue(user)
    mocks.changed.mockResolvedValue(1)
    app = Fastify(); app.setErrorHandler(errorHandler); registerAuthMiddleware(app, mocks.auth)
    await app.register(deskRoutes); await app.ready()
  })
  afterEach(async () => { await app.close() })
  const auth = { authorization: 'Bearer fixture' }
  const post = (ops: unknown) => app.inject({ method: 'POST', url: '/api/desk/ops', headers: auth, payload: { ops } as any })

  it('answers an empty desk for a user who has none', async () => {
    mocks.prisma.desk.findUnique.mockResolvedValue(null)
    const res = await app.inject({ method: 'GET', url: '/api/desk', headers: auth })
    expect(res.json()).toEqual({ success: true, data: { revision: 0, tabs: [] } })
  })

  it('creates the row on the first write and tells every adapter of the user', async () => {
    mocks.prisma.desk.findUnique.mockResolvedValue(null)
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 0 })
    mocks.prisma.desk.create.mockResolvedValue({})
    const res = await post([{ op: 'tab.create', id: 'a', name: 'Local' }])
    expect(res.json().data).toEqual({ revision: 1, tabs: [{ id: 'a', name: 'Local', panes: [] }] })
    expect(mocks.prisma.desk.create).toHaveBeenCalledWith({ data: { userId: 'u1', revision: 1, tabs: [{ id: 'a', name: 'Local', panes: [] }] } })
    expect(mocks.changed).toHaveBeenCalledWith('u1', { revision: 1 })
  })

  it('bumps the revision with a compare-and-set, and replays on a lost race', async () => {
    // First read sees revision 3; the update finds 4 (another window wrote); the re-read sees 4.
    mocks.prisma.desk.findUnique
      .mockResolvedValueOnce({ revision: 3, tabs: [tab('a')] })
      .mockResolvedValueOnce({ revision: 4, tabs: [tab('a'), tab('b')] })
    mocks.prisma.desk.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 })
    const res = await post([{ op: 'pane.add', tabId: 'a', machineId: 'm1', agentId: 'x' }])
    expect(res.json().data).toEqual({ revision: 5, tabs: [tab('a', [['m1', 'x']]), tab('b')] })
    expect(mocks.prisma.desk.updateMany).toHaveBeenLastCalledWith({
      where: { userId: 'u1', revision: 4 },
      data: { revision: 5, tabs: [tab('a', [['m1', 'x']]), tab('b')] },
    })
    expect(mocks.prisma.desk.create).not.toHaveBeenCalled()
  })

  it('writes nothing, and says where the desk is, when the ops change nothing', async () => {
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 7, tabs: [tab('a')] })
    const res = await post([{ op: 'tab.close', id: 'gone' }])
    expect(res.json().data).toEqual({ revision: 7, tabs: [tab('a')] })
    expect(mocks.prisma.desk.updateMany).not.toHaveBeenCalled()
    expect(mocks.changed).not.toHaveBeenCalled()
  })

  it('refuses a malformed op and a tab name longer than the strip can show', async () => {
    mocks.prisma.desk.findUnique.mockResolvedValue(null)
    expect((await post([{ op: 'tab.explode', id: 'a' }])).statusCode).toBe(400)
    expect((await post([{ op: 'tab.create', id: 'a', name: 'x'.repeat(81) }])).statusCode).toBe(400)
    expect((await post([])).statusCode).toBe(400)
  })

  it('reads and seeds a tab of 128 panes whole; serves no stored tab of 129 and refuses a seed of one (400)', async () => {
    // One number reads and writes: a stored tab of 129 is a shape this backend cannot read, so it is not served (and
    // is kept as stored through every write: the next test).
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [tab('big', panesOf(128)), tab('over', panesOf(129))] })
    const read = await app.inject({ method: 'GET', url: '/api/desk', headers: auth })
    expect(read.json().data).toEqual({ revision: 1, tabs: [tab('big', panesOf(128))] })
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const ok = await post([{ op: 'seed', tabs: [tab('s', panesOf(21)), tab('t', panesOf(128))] }])
    expect(ok.statusCode).toBe(200)
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', revision: 1 },
      data: { revision: 2, tabs: [tab('s', panesOf(21)), tab('t', panesOf(128))] },
    })
    mocks.prisma.desk.updateMany.mockClear()
    expect((await post([{ op: 'seed', tabs: [tab('s', panesOf(129))] }])).statusCode).toBe(400)
    expect(mocks.prisma.desk.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.desk.create).not.toHaveBeenCalled()
  })

  it('keeps a stored tab it cannot read through every write, in place, and never reuses its id', async () => {
    // A later backend's tabs (129 and 130 panes, a field this one does not know): not served, never lost by a write.
    const over = tab('over', panesOf(129))
    const wider = tab('wider', panesOf(130))
    const later = { ...tab('later', panesOf(2)), color: 'red' }
    const stored = [tab('a'), over, tab('b'), wider, later, tab('c')]
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: stored })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const read = await app.inject({ method: 'GET', url: '/api/desk', headers: auth })
    expect(read.json().data).toEqual({ revision: 1, tabs: [tab('a'), tab('b'), tab('c')] })

    const renamed = await post([{ op: 'tab.rename', id: 'b', name: 'Team' }])
    const afterRename = [tab('a'), over, { ...tab('b'), name: 'Team' }, wider, later, tab('c')]
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', revision: 1 }, data: { revision: 2, tabs: afterRename } })
    expect(renamed.json().data).toEqual({ revision: 2, tabs: [tab('a'), { ...tab('b'), name: 'Team' }, tab('c')] })

    // An op naming one of them changes nothing: no second tab of its id, no rename, pane or layout on it, no close.
    mocks.prisma.desk.updateMany.mockClear()
    for (const op of [
      { op: 'tab.create', id: 'over', name: 'Again' },
      { op: 'seed', tabs: [tab('wider', panesOf(2)), tab('later')] },
      { op: 'tab.rename', id: 'over', name: 'Mine' },
      { op: 'tab.move', id: 'wider', index: 0 },
      { op: 'pane.add', tabId: 'later', machineId: 'm2', agentId: 'x' },
      { op: 'pane.remove', tabId: 'over', machineId: 'm1', agentId: 'a0' },
      { op: 'pane.move', tabId: 'over', machineId: 'm1', agentId: 'a0', index: 3 },
      { op: 'tab.layout', id: 'over', layout: { presets: { '2': 'rows' } } },
      { op: 'tab.close', id: 'wider' },
    ]) {
      const res = await post([op])
      expect(res.statusCode, op.op).toBe(200)
      expect(res.json().data, op.op).toEqual({ revision: 1, tabs: [tab('a'), tab('b'), tab('c')] })
    }
    expect(mocks.prisma.desk.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.desk.create).not.toHaveBeenCalled()
  })

  it('places a created or moved tab among the tabs an app sees, and counts a stored tab it cannot read toward DESK_MAX_TABS', async () => {
    const over = tab('over', panesOf(129))
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [over, tab('a'), tab('b')] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const written = () => mocks.prisma.desk.updateMany.mock.calls.at(-1)?.[0].data.tabs.map((t: DeskTab) => t.id)
    // The app sees [a, b]: index 1 is between them, index 0 before a.
    await post([{ op: 'tab.create', id: 'n', name: 'New', index: 1 }])
    expect(written()).toEqual(['over', 'a', 'n', 'b'])
    await post([{ op: 'tab.move', id: 'b', index: 0 }])
    expect(written()).toEqual(['over', 'b', 'a'])
    await post([{ op: 'tab.move', id: 'a', index: 5 }])
    expect(written()).toEqual(['over', 'b', 'a'])

    mocks.prisma.desk.updateMany.mockClear()
    const full = [over, ...Array.from({ length: DESK_MAX_TABS - 1 }, (_, t) => tab(`t${t}`))]
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: full })
    expect((await post([{ op: 'tab.create', id: 'one-more', name: 'x' }])).json().data.tabs).toHaveLength(DESK_MAX_TABS - 1)
    expect((await post([{ op: 'seed', tabs: [tab('one-more')] }])).json().data.tabs).toHaveLength(DESK_MAX_TABS - 1)
    expect(mocks.prisma.desk.updateMany).not.toHaveBeenCalled()
  })

  it('takes a tab.layout with an arrangement over DESK_MAX_ARRANGED_TILES by dropping it, and the rest of its batch', async () => {
    // A 400 would hold every later desk write of that window behind this batch.
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [tab('a', panesOf(20))] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const res = await post([
      { op: 'tab.layout', id: 'a', layout: { presets: { '20': 'mainAndGrid', '21': 'list' }, sizes: { '20:manual': tiles(20), '21:manual': tiles(21) } } },
      { op: 'tab.rename', id: 'a', name: 'Team' },
    ])
    expect(res.statusCode).toBe(200)
    const written = { ...tab('a', panesOf(20)), name: 'Team', layout: { presets: { '20': 'mainAndGrid', '21': 'list' }, sizes: { '20:manual': tiles(20) } } }
    expect(res.json().data).toEqual({ revision: 2, tabs: [written] })
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', revision: 1 }, data: { revision: 2, tabs: [written] } })
  })

  it('logs what a write dropped over the cap, once, as counts with no names or ids', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [tab('a', panesOf(128))] })
    mocks.prisma.desk.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValue({ count: 1 })   // one lost race
    expect((await post([
      { op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'one-too-many' },
      { op: 'tab.layout', id: 'a', layout: { presets: { '2': 'rows', '21': 'list' }, sizes: { '21:manual': tiles(21), '22:manual': tiles(22) } } },
    ])).statusCode).toBe(200)
    expect(info.mock.calls).toEqual([['desk write dropped what is over the cap', { panes: 1, layoutEntries: 2 }]])
    // Nothing over the cap, nothing logged; a write that changes nothing still says what it dropped.
    info.mockClear()
    expect((await post([{ op: 'tab.rename', id: 'a', name: 'Team' }])).statusCode).toBe(200)
    expect(info).not.toHaveBeenCalled()
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 2, tabs: [tab('a', panesOf(128))] })
    expect((await post([{ op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'one-too-many' }])).statusCode).toBe(200)
    expect(info.mock.calls).toEqual([['desk write dropped what is over the cap', { panes: 1, layoutEntries: 0 }]])
    info.mockRestore()
  })

  it('serves a stored 128-pane tab whole, without its arrangement over DESK_MAX_ARRANGED_TILES, and writes it back whole', async () => {
    const stored = { ...tab('a', panesOf(128)), layout: { presets: { '128': 'list' }, sizes: { '25:manual': tiles(25) } } }
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 3, tabs: [stored] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const res = await app.inject({ method: 'GET', url: '/api/desk', headers: auth })
    expect(res.json().data).toEqual({ revision: 3, tabs: [{ ...tab('a', panesOf(128)), layout: { presets: { '128': 'list' } } }] })
    expect((await post([{ op: 'pane.remove', tabId: 'a', machineId: 'm1', agentId: 'a0' }])).statusCode).toBe(200)
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', revision: 3 },
      data: { revision: 4, tabs: [{ ...tab('a', panesOf(128).slice(1)), layout: { presets: { '128': 'list' } } }] },
    })
  })

  it('takes a seed of the fullest desk, over the default 1 MiB, and refuses a body over 2 MiB', async () => {
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const tabs = seededDesk(128)
    const body = seedBody(tabs)
    expect(Buffer.byteLength(body)).toBeGreaterThan(1024 * 1024)
    const send = (payload: string) => app.inject({ method: 'POST', url: '/api/desk/ops', headers: { ...auth, 'content-type': 'application/json' }, payload })
    const ok = await send(body)
    expect(ok.statusCode).toBe(200)
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', revision: 1 }, data: { revision: 2, tabs } })
    mocks.prisma.desk.updateMany.mockClear()
    expect((await send(body.padEnd(OPS_BODY_MAX + 1, ' '))).statusCode).toBe(413)
    expect(mocks.prisma.desk.updateMany).not.toHaveBeenCalled()
  })

  it('takes the realistic fullest desk in one seed under 2 MiB', async () => {
    // 24 tabs of 128 panes as apps make them: a 32-character tab id, an 80-character name, a machine id of
    // sha256[:32], a UUID agent id, `list` for every count 2 to 128 (more than the Desktop's List writes, 2 to 20), 16
    // arrangements of 20 tiles in thirds.
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const third = 1 / 3
    const tabs: DeskTab[] = Array.from({ length: DESK_MAX_TABS }, (_, t) => ({
      id: `t${String(t).padStart(31, '0')}`,
      name: `Tab ${t}`.padEnd(DESK_NAME_MAX, 'x'),
      nameIsCustom: true,
      panes: Array.from({ length: 128 }, (_, p) => ({
        machineId: `m${p % 4}`.padEnd(32, 'f'),
        agentId: `${String(p).padStart(8, '0')}-0000-4000-8000-${String(t).padStart(12, '0')}`,
      })),
      layout: {
        presets: Object.fromEntries(Array.from({ length: 127 }, (_, i) => [String(i + 2), 'list'])),
        sizes: Object.fromEntries(Array.from({ length: 16 }, (_, s) => [`${s + 5}:mainAndGrid`,
          Array.from({ length: 20 }, () => [third, third, third, third] as [number, number, number, number])])),
      },
    }))
    expect(JSON.stringify(third)).toBe('0.3333333333333333')
    const body = seedBody(tabs)
    expect(Buffer.byteLength(body)).toBeLessThan(OPS_BODY_MAX)
    const res = await app.inject({ method: 'POST', url: '/api/desk/ops', headers: { ...auth, 'content-type': 'application/json' }, payload: body })
    expect(res.statusCode).toBe(200)
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', revision: 1 }, data: { revision: 2, tabs } })
  })

  it('writes a clone.add and serves the tab with it; refuses a clone carrying an address (400)', async () => {
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 2, tabs: [tab('a')] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const res = await post([{ op: 'clone.add', tabId: 'a', ...clone(cloneId(1), 0) }])
    expect(res.json().data).toEqual({ revision: 3, tabs: [{ ...tab('a'), clones: [clone(cloneId(1), 0)] }] })
    expect((await post([{ op: 'clone.add', tabId: 'a', ...clone(cloneId(1), 0), repository: 'https://github.com/o/r' }])).statusCode).toBe(400)
  })

  it('gives up after five lost races rather than spinning', async () => {
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 2, tabs: [] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 0 })
    const res = await post([{ op: 'tab.create', id: 'a', name: 'Local' }])
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('DESK_BUSY')
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledTimes(5)
  })
})

// #5612: once a tab may hold 128 panes, this backend is the "old" one a rollback lands on, and every app today writes
// with a cap of 20. A stored tab over 20 panes must keep every pane through any write an old app sends.
describe('an old 20-cap app writing a desk with a tab over 20 panes (#5612)', () => {
  let app: FastifyInstance
  beforeEach(async () => {
    vi.resetAllMocks()
    mocks.auth.mockResolvedValue(user)
    mocks.changed.mockResolvedValue(1)
    app = Fastify(); app.setErrorHandler(errorHandler); registerAuthMiddleware(app, mocks.auth)
    await app.register(deskRoutes); await app.ready()
  })
  afterEach(async () => { await app.close() })
  const auth = { authorization: 'Bearer fixture' }
  const post = (ops: unknown) => app.inject({ method: 'POST', url: '/api/desk/ops', headers: auth, payload: { ops } as any })
  // What an old app sends in that tab or beside it: none names a pane it did not see removed.
  const oldAppOps: Array<[string, unknown[]]> = [
    ['a pane.add and a rename', [
      { op: 'pane.add', tabId: 'big', machineId: 'm2', agentId: 'new' }, { op: 'tab.rename', id: 'big', name: 'Team' }]],
    ['a tab.layout with presets up to 20', [
      { op: 'tab.layout', id: 'big', layout: { presets: Object.fromEntries(Array.from({ length: 19 }, (_, i) => [String(i + 2), 'list'])) } }]],
    ['a pane.move of its first pane to index 3', [{ op: 'pane.move', tabId: 'big', machineId: 'm1', agentId: 'a0', index: 3 }]],
    ['a pane.add in another tab', [{ op: 'pane.add', tabId: 'small', machineId: 'm2', agentId: 'x' }]],
    ['a seed of another tab', [{ op: 'seed', tabs: [tab('other', panesOf(2))] }]],
  ]
  for (const count of [21, 25, 64, 65, 100, 128]) {
    for (const [what, ops] of oldAppOps) {
      it(`keeps all ${count} panes of a stored tab through ${what}`, async () => {
        const big = { ...tab('big', panesOf(count)), layout: { presets: { [String(Math.min(count, 64))]: 'mainAndGrid' } } }
        mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 5, tabs: [big, tab('small', panesOf(2))] })
        mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
        const res = await post(ops)
        expect(res.statusCode).toBe(200)
        // What is stored after the write: the tab and every pane, or the untouched row when nothing changed.
        const write = mocks.prisma.desk.updateMany.mock.calls.at(-1)?.[0]
        // Every pane it had: a pane.add under the cap lands beside them.
        const everyPane = expect.arrayContaining(big.panes)
        if (write) expect(write.data.tabs.find((t: DeskTab) => t.id === 'big')?.panes, 'stored after the write').toEqual(everyPane)
        // What the app is answered, and so shows.
        const served = res.json().data.tabs.find((t: DeskTab) => t.id === 'big')
        expect(served?.panes, 'served to the app').toEqual(everyPane)
      })
    }
  }
})
