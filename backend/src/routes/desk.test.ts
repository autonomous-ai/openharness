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
  applyDeskOp, applyDeskOps, deskLayoutSchema, deskTabSchema, parseTabs,
  DESK_MAX_PANES, DESK_MAX_TABS, DESK_NAME_MAX, DESK_READ_MAX_PANES, type DeskLayout, type DeskTab,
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
// The most a tab carries (spec, Data 3): the longest ids, every preset, 20 arrangements of 20 tiles in the longest
// number JSON prints, the longest tmux layout, name and tab id. More arrangements than the desk keeps, so what is
// measured is what the desk keeps.
const fraction = 0.0000012345678901234567
const fullTab = (t: number, panes: number): DeskTab => ({
  id: `t${t}`.padEnd(64, 'x'),
  name: `Tab ${t}`.padEnd(DESK_NAME_MAX, 'x'),
  nameIsCustom: true,
  panes: Array.from({ length: panes }, (_, p) => ({ machineId: `m${p}`.padEnd(128, 'x'), agentId: `a${p}`.padEnd(160, 'x') })),
  layout: {
    presets: Object.fromEntries(Array.from({ length: DESK_MAX_PANES - 1 }, (_, i) => [String(i + 2), 'p'.repeat(32)])),
    sizes: Object.fromEntries(Array.from({ length: 20 }, (_, s) => [`${s}:`.padEnd(80, 'x'),
      Array.from({ length: DESK_MAX_PANES }, () => [fraction, fraction, fraction, fraction] as [number, number, number, number])])),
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
const deskBytes = (tabs: DeskTab[]) => Buffer.byteLength(JSON.stringify({ revision: 2_147_483_647, tabs }))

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
    // The Desktop's List writes `list` for every count 2..20 (19 entries) and nothing else in presets; the backend
    // stores layout ids as opaque strings, so it keeps them as sent.
    const presets = Object.fromEntries(Array.from({ length: DESK_MAX_PANES - 1 }, (_, i) => [String(i + 2), 'list']))
    const layout: DeskLayout = { presets, sizes: { '4:manual': tiles(4) } }
    const r = applyDeskOp([tab('a', panesOf(4))], { op: 'tab.layout', id: 'a', layout })
    expect(r.changed).toBe(true)
    expect(r.tabs[0].layout).toEqual(layout)
    expect(Object.keys(r.tabs[0].layout?.presets ?? {})).toHaveLength(19)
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

  it('holds 20 panes a tab: the 21st pane.add changes nothing', () => {
    const adds = panesOf(21).map(([machineId, agentId]) => ({ op: 'pane.add' as const, tabId: 'a', machineId, agentId }))
    const r = applyDeskOps([tab('a')], adds)
    expect(r.tabs[0].panes).toHaveLength(20)
    expect(applyDeskOp(applyDeskOps([tab('a')], adds.slice(0, 20)).tabs, adds[20]).changed).toBe(false)
  })

  it('two adds at 19 panes: the first lands, the second changes nothing', () => {
    // Two windows add the 20th and the 21st at once: the desk applies them in order and takes one.
    const r = applyDeskOps([tab('a', panesOf(19))], [
      { op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'first' },
      { op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'second' },
    ])
    expect(r.tabs[0].panes).toHaveLength(20)
    expect(r.tabs[0].panes.at(-1)).toEqual({ machineId: 'm2', agentId: 'first' })
  })

  it('takes a layout of up to 64 tiles, the apps\' own ceiling, with presets keyed 2 to 64', () => {
    const preset = (key: string) => deskLayoutSchema.safeParse({ presets: { [key]: 'auto' } }).success
    for (const key of ['2', '9', '10', '20', '21', '64']) expect(preset(key)).toBe(true)
    for (const key of ['1', '65', '02']) expect(preset(key)).toBe(false)
    expect(deskLayoutSchema.safeParse({ sizes: { '64:manual': tiles(64) } }).success).toBe(true)
    expect(deskLayoutSchema.safeParse({ sizes: { '65:manual': tiles(65) } }).success).toBe(false)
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

  it('keeps a layout\'s entries for up to 20 panes and drops the rest, never the op', () => {
    // Harnesses beside viewers can make more tiles than the desk holds panes: that entry goes, the rest stays.
    const layout: DeskLayout = {
      presets: { '2': 'rows', '20': 'mainAndGrid', '21': 'auto' },
      sizes: { '20:manual': tiles(20), '21:manual': tiles(21) },
      tmux: 'acfd,120x31,0,0',
    }
    let r = applyDeskOp([tab('a')], { op: 'tab.layout', id: 'a', layout })
    expect(r.tabs[0].layout).toEqual({ presets: { '2': 'rows', '20': 'mainAndGrid' }, sizes: { '20:manual': tiles(20) }, tmux: 'acfd,120x31,0,0' })
    // The entry over the cap is dropped before the last 16 arrangements are kept, so it never takes a kept one's place.
    const sixteen = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`${i}:manual`, tiles(2)]))
    r = applyDeskOp(r.tabs, { op: 'tab.layout', id: 'a', layout: { sizes: { ...sixteen, '21:manual': tiles(21) } } })
    expect(r.tabs[0].layout).toEqual({ sizes: sixteen })
    // A layout all over the cap leaves the tab with none.
    r = applyDeskOp(r.tabs, { op: 'tab.layout', id: 'a', layout: { presets: { '21': 'auto' }, sizes: { '21:manual': tiles(21) } } })
    expect(r.changed).toBe(true)
    expect(r.tabs[0]).not.toHaveProperty('layout')
    expect(applyDeskOp(r.tabs, { op: 'tab.layout', id: 'a', layout: { presets: { '21': 'auto' } } }).changed).toBe(false)
  })

  it('seeds a tab of up to 64 panes whole, its layout held to the cap as any other', () => {
    const seeded = { ...tab('s', panesOf(64)), layout: { presets: { '5': 'rows', '64': 'auto' } } }
    expect(applyDeskOp([], { op: 'seed', tabs: [seeded] }).tabs).toEqual([{ ...tab('s', panesOf(64)), layout: { presets: { '5': 'rows' } } }])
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

  it('reads a stored tab of up to 64 panes whole and drops only a layout over the cap', () => {
    // A rollback, or a lower cap later, never loses a tab or a pane for the count alone: what another backend stored is read as it is.
    const big = { ...tab('big', panesOf(64)), layout: { presets: { '21': 'auto' }, sizes: { '21:manual': tiles(21) } } }
    const mixed = { ...tab('mixed', panesOf(25)), layout: { presets: { '5': 'rows', '25': 'auto' }, tmux: 'acfd,120x31,0,0' } }
    const team = { ...tab('team', panesOf(20)), layout: { presets: { '20': 'mainAndGrid' }, sizes: { '20:manual': tiles(20) } } }
    const read = parseTabs([big, mixed, team])
    expect(read).toEqual([
      tab('big', panesOf(64)),
      { ...tab('mixed', panesOf(25)), layout: { presets: { '5': 'rows' }, tmux: 'acfd,120x31,0,0' } },
      team,
    ])
    expect(read[0]).not.toHaveProperty('layout')
  })

  it('drops a stored tab of 65 panes, as any shape it cannot read', () => {
    expect(parseTabs([tab('over', panesOf(65)), tab('b')])).toEqual([tab('b')])
  })

  it('keeps a stored tab whose layout does not parse, without that layout', () => {
    // A layout key this backend does not know (a later backend's) costs the layout, never the tab and its panes.
    const [read] = parseTabs([{ ...tab('a', panesOf(3)), layout: { presets: { '3': 'rows' }, focus: 2 } }])
    expect(read).toEqual(tab('a', panesOf(3)))
    expect(read).not.toHaveProperty('layout')
  })

  it('keeps every pane of a stored tab over the cap through writes, and adds none', () => {
    const stored = parseTabs([tab('a', panesOf(25))])
    expect(stored[0]?.panes).toHaveLength(25)
    expect(applyDeskOp(stored, { op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'new' }).changed).toBe(false)
    expect(applyDeskOp(stored, { op: 'pane.remove', tabId: 'a', machineId: 'm1', agentId: 'a0' }).tabs[0].panes).toHaveLength(24)
    expect(applyDeskOp(stored, { op: 'tab.rename', id: 'a', name: 'Team' }).tabs[0].panes).toHaveLength(25)
    const moved = applyDeskOp(stored, { op: 'pane.move', tabId: 'a', machineId: 'm1', agentId: 'a24', index: 0 }).tabs[0].panes
    expect(moved).toHaveLength(25)
    expect(moved[0]).toEqual({ machineId: 'm1', agentId: 'a24' })
  })

  it('a full desk at the caps stays under 1.1 MB', () => {
    // 24 tabs of 20 panes. The desk is read whole on every GET and write; 1.1 MB is the first warning (565 KB at
    // 9 panes; a heavy real desk is ~175 KB).
    expect(JSON.stringify(fraction)).toHaveLength(24)
    const tabs = seededDesk(DESK_MAX_PANES)
    expect(parseTabs(tabs)).toEqual(tabs)
    expect(deskBytes(tabs)).toBeLessThan(1_100_000)
  })

  it('a full desk seeded with tabs of 64 panes stays under 1.5 MB', () => {
    // A seed keeps tabs of up to 64 panes whole, so this is the most a desk can hold; the ops route's body limit
    // (routes/desk.ts) takes a seed of it.
    const tabs = seededDesk(DESK_READ_MAX_PANES)
    expect(tabs.every(t => t.panes.length === DESK_READ_MAX_PANES)).toBe(true)
    expect(parseTabs(tabs)).toEqual(tabs)
    expect(deskBytes(tabs)).toBeLessThan(1_500_000)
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

  it('takes a seed of tabs of up to 64 panes whole and refuses one of 65', async () => {
    // A seed records what a computer already has, as a read keeps it; only pane.add is held to 20.
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const ok = await post([{ op: 'seed', tabs: [tab('s', panesOf(21)), tab('t', panesOf(64))] }])
    expect(ok.statusCode).toBe(200)
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', revision: 1 },
      data: { revision: 2, tabs: [tab('s', panesOf(21)), tab('t', panesOf(64))] },
    })
    mocks.prisma.desk.updateMany.mockClear()
    expect((await post([{ op: 'seed', tabs: [tab('s', panesOf(65))] }])).statusCode).toBe(400)
    expect(mocks.prisma.desk.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.desk.create).not.toHaveBeenCalled()
  })

  it('takes a tab.layout with an entry over the cap by dropping that entry, and the rest of its batch', async () => {
    // A 400 would hold every later desk write of that window behind this batch.
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [tab('a', panesOf(20))] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const res = await post([
      { op: 'tab.layout', id: 'a', layout: { presets: { '20': 'mainAndGrid', '21': 'auto' }, sizes: { '20:manual': tiles(20), '21:manual': tiles(21) } } },
      { op: 'tab.rename', id: 'a', name: 'Team' },
    ])
    expect(res.statusCode).toBe(200)
    const written = { ...tab('a', panesOf(20)), name: 'Team', layout: { presets: { '20': 'mainAndGrid' }, sizes: { '20:manual': tiles(20) } } }
    expect(res.json().data).toEqual({ revision: 2, tabs: [written] })
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', revision: 1 }, data: { revision: 2, tabs: [written] } })
  })

  it('logs what a write dropped over the cap, once, as counts with no names or ids', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [tab('a', panesOf(20))] })
    mocks.prisma.desk.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValue({ count: 1 })   // one lost race
    expect((await post([
      { op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'one-too-many' },
      { op: 'tab.layout', id: 'a', layout: { presets: { '2': 'rows', '21': 'auto' }, sizes: { '21:manual': tiles(21) } } },
    ])).statusCode).toBe(200)
    expect(info.mock.calls).toEqual([['desk write dropped what is over the cap', { panes: 1, layoutEntries: 2 }]])
    // Nothing over the cap, nothing logged; a write that changes nothing still says what it dropped.
    info.mockClear()
    expect((await post([{ op: 'tab.rename', id: 'a', name: 'Team' }])).statusCode).toBe(200)
    expect(info).not.toHaveBeenCalled()
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 2, tabs: [tab('a', panesOf(20))] })
    expect((await post([{ op: 'pane.add', tabId: 'a', machineId: 'm2', agentId: 'one-too-many' }])).statusCode).toBe(200)
    expect(info.mock.calls).toEqual([['desk write dropped what is over the cap', { panes: 1, layoutEntries: 0 }]])
    info.mockRestore()
  })

  it('serves a stored 25-pane tab whole, without its layout over the cap, and writes it back whole', async () => {
    const stored = { ...tab('a', panesOf(25)), layout: { presets: { '25': 'auto' }, sizes: { '25:manual': tiles(25) } } }
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 3, tabs: [stored] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const res = await app.inject({ method: 'GET', url: '/api/desk', headers: auth })
    expect(res.json().data).toEqual({ revision: 3, tabs: [tab('a', panesOf(25))] })
    expect(res.json().data.tabs[0]).not.toHaveProperty('layout')
    expect((await post([{ op: 'pane.remove', tabId: 'a', machineId: 'm1', agentId: 'a0' }])).statusCode).toBe(200)
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', revision: 3 },
      data: { revision: 4, tabs: [tab('a', panesOf(25).slice(1))] },
    })
  })

  it('takes a seed of the fullest desk, over the default 1 MiB, and refuses a body over 2 MiB', async () => {
    mocks.prisma.desk.findUnique.mockResolvedValue({ revision: 1, tabs: [] })
    mocks.prisma.desk.updateMany.mockResolvedValue({ count: 1 })
    const tabs = seededDesk(DESK_READ_MAX_PANES)
    const body = JSON.stringify({ ops: [{ op: 'seed', tabs }] })
    expect(Buffer.byteLength(body)).toBeGreaterThan(1024 * 1024)
    const send = (payload: string) => app.inject({ method: 'POST', url: '/api/desk/ops', headers: { ...auth, 'content-type': 'application/json' }, payload })
    const ok = await send(body)
    expect(ok.statusCode).toBe(200)
    expect(mocks.prisma.desk.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', revision: 1 }, data: { revision: 2, tabs } })
    mocks.prisma.desk.updateMany.mockClear()
    expect((await send(body.padEnd(2 * 1024 * 1024 + 1, ' '))).statusCode).toBe(413)
    expect(mocks.prisma.desk.updateMany).not.toHaveBeenCalled()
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
