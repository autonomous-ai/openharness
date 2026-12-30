import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import vectors from './machineKeys.vectors.json' with { type: 'json' }

// A disk that fills part way through a write: the first bytes land, then ENOSPC. `unreadable`: a read of that path fails
// (EIO). Pass-through otherwise.
const fault = vi.hoisted(() => ({ tear: false, unreadable: '' }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (!fault.tear) return actual.writeFileSync(...args)
      fault.tear = false
      actual.writeFileSync(args[0], String(args[1]).slice(0, 8))
      throw Object.assign(new Error('ENOSPC: fixture'), { code: 'ENOSPC' })
    },
    readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => {
      if (fault.unreadable && String(args[0]) === fault.unreadable) throw Object.assign(new Error('EIO: fixture'), { code: 'EIO' })
      return actual.readFileSync(...args)
    }) as typeof actual.readFileSync,
  }
})

// ADAPTER_DATA_DIR must be set before config/env.js loads (see manager.test.ts).
let C: typeof import('./core.js')
let G: typeof import('./trustGroup.js')
let Sx: typeof import('../secureState.js')

beforeAll(async () => {
  process.env.ADAPTER_DATA_DIR = mkdtempSync(join(tmpdir(), 'e2ee-group-'))
  C = await import('./core.js')
  G = await import('./trustGroup.js')
  Sx = await import('../secureState.js')
})

beforeEach(() => {
  try { rmSync(join(process.env.ADAPTER_DATA_DIR as string, 'e2e'), { recursive: true, force: true }) } catch { /* none */ }
})

const pub = (): string => C.b64e(C.newIdentity().pub)
const MID_B = 'b'.repeat(32)
const MID_C = 'c'.repeat(32)
const empty = (): import('./trustGroup.js').Roster => ({ members: [], removed: [] })

describe('parseMember / parseRoster', () => {
  it('keeps a well-formed machine and viewer, drops malformed ones', () => {
    const now = 1_000_000
    const good = { pub: pub(), machineId: MID_B, kind: 'machine', label: 'b', at: 10 }
    const viewer = { pub: pub(), kind: 'viewer', label: "Dee's iPhone", at: 11, machineId: MID_C }
    const roster = G.parseRoster({
      members: [
        good,
        viewer,
        { ...good, pub: 'not-a-key' },
        { ...good, machineId: '../etc' },            // a machine without a valid id is refused
        { ...good, kind: 'server' },
        { ...good, at: now + 25 * 60 * 60 * 1000 },  // stamped too far ahead
        { ...good, at: -1 },
        'junk',
      ],
      removed: [{ pub: good.pub, at: 5 }, { pub: 'x', at: 1 }],
    }, now)
    expect(roster.members).toEqual([good, { pub: viewer.pub, kind: 'viewer', label: "Dee's iPhone", at: 11 }])
    // The teller has a later entry of it itself: over there.
    expect(roster.removed).toEqual([{ pub: good.pub, at: 5, over: true }])
  })

  it('cleans a label and falls back to the machine id', () => {
    const p = pub()
    expect(G.parseMember({ pub: p, machineId: MID_B, kind: 'machine', label: ' a\u0000b\n ', at: 1 })?.label).toBe('a b')
    expect(G.parseMember({ pub: p, machineId: MID_B, kind: 'machine', at: 1 })?.label).toBe(MID_B)
  })

  it('caps the lists', () => {
    const members = Array.from({ length: G.MAX_MEMBERS + 10 }, (_, i) => ({ pub: pub(), kind: 'viewer', label: 'v', at: i + 1 }))
    expect(G.parseRoster({ members }).members).toHaveLength(G.MAX_MEMBERS)
  })
})

describe('mergeRoster', () => {
  it('takes new members, reporting them as upserted', () => {
    const self = pub()
    const b = { pub: pub(), machineId: MID_B, kind: 'machine' as const, label: 'b', at: 10 }
    const r = G.mergeRoster(empty(), { members: [b], removed: [] }, self)
    expect(r.roster.members).toEqual([b])
    expect(r.upserted).toEqual([b])
    expect(r.dropped).toEqual([])
  })

  it('never takes itself in, and ignores a tombstone for itself', () => {
    const self = pub()
    const r = G.mergeRoster(empty(), { members: [{ pub: self, kind: 'viewer', label: 'me', at: 5 }], removed: [{ pub: self, at: 9 }] }, self)
    expect(r.roster).toEqual(empty())
  })

  it('the newer entry for a key wins; an equal or older one changes nothing', () => {
    const self = pub()
    const k = pub()
    const old = { pub: k, machineId: MID_B, kind: 'machine' as const, label: 'old', at: 10 }
    const renamed = { ...old, label: 'new', at: 20 }
    const r1 = G.mergeRoster({ members: [old], removed: [] }, { members: [renamed], removed: [] }, self)
    expect(r1.roster.members).toEqual([renamed])
    expect(r1.upserted).toEqual([renamed])
    const r2 = G.mergeRoster({ members: [renamed], removed: [] }, { members: [old], removed: [] }, self)
    expect(r2.roster.members).toEqual([renamed])
    expect(r2.upserted).toEqual([])
  })

  it('a tombstone beats every entry it is not older than, and reports what it dropped', () => {
    const self = pub()
    const b = { pub: pub(), machineId: MID_B, kind: 'machine' as const, label: 'b', at: 10 }
    const r = G.mergeRoster({ members: [b], removed: [] }, { members: [], removed: [{ pub: b.pub, at: 10 }] }, self)
    expect(r.roster.members).toEqual([])
    expect(r.roster.removed).toEqual([{ pub: b.pub, at: 10, known: true }])
    expect(r.dropped).toEqual([b])
    // …and an incoming stale copy of the removed member stays out.
    const again = G.mergeRoster(r.roster, { members: [b], removed: [] }, self)
    expect(again.roster.members).toEqual([])
    expect(again.upserted).toEqual([])
  })

  it('the person’s link stamps a newer entry, which beats the tombstone; told by another device it is noted, the newest one', () => {
    const self = pub()
    const k = pub()
    const removed = { members: [], removed: [{ pub: k, at: 10 }] }
    const relinked = { pub: k, machineId: MID_B, kind: 'machine' as const, label: 'b', at: 11 }
    const mine = { ...relinked, mine: 11 }
    const r = G.mergeRoster(removed, { members: [relinked], removed: [] }, self, null, undefined, new Map([[k, relinked.at]]))
    expect(r.roster.members).toEqual([mine])
    expect(r.upserted).toEqual([mine])
    const teller = pub()
    let told = G.mergeRoster(removed, { members: [relinked], removed: [] }, self, teller)
    expect(told).toMatchObject({ roster: { members: [], removed: [{ pub: k, at: 10, again: 11 }] }, upserted: [], dropped: [], again: [k] })
    told = G.mergeRoster(told.roster, { members: [{ ...relinked, at: 15 }], removed: [] }, self, teller)
    told = G.mergeRoster(told.roster, { members: [{ ...relinked, at: 13 }], removed: [] }, self, teller)
    expect(told).toMatchObject({ roster: { removed: [{ pub: k, at: 10, again: 15 }] }, again: [] })
    // A later removal is past it; the same word told once more changes nothing then.
    told = G.mergeRoster(told.roster, { members: [{ ...relinked, at: 15 }], removed: [{ pub: k, at: 16 }] }, self, teller)
    expect(told.roster.removed).toEqual([{ pub: k, at: 16 }])
  })

  it('what is noted beside a removal is sent on, bounded as its own time is; the person’s own word is not', () => {
    const k = pub()
    const now = 1_000_000
    const wire = (again: unknown) => G.parseTombstone({ pub: k, at: 10, again }, now)
    expect(wire(20)).toEqual({ pub: k, at: 10, again: 20 })
    for (const off of [10, 5, 0, -1, NaN, Infinity, '20', null, now + 25 * 3_600_000]) expect(wire(off)).toEqual({ pub: k, at: 10 })
    const m = { pub: pub(), kind: 'viewer' as const, label: 'v', at: 5 }
    const roster = { members: [{ ...m, mine: 5 }], removed: [{ pub: k, at: 10, again: 20 }] }
    expect(G.wireRoster(roster)).toEqual({ members: [m], removed: [{ pub: k, at: 10, again: 20 }] })
    expect(G.parseRoster({ members: [{ ...m, mine: 5 }], removed: [] }, now).members).toEqual([m])
    expect(G.rosterDigest(roster)).not.toBe(G.rosterDigest({ ...roster, removed: [{ pub: k, at: 10 }] }))
    expect(G.rosterDigest(roster)).toBe(G.rosterDigest({ ...roster, members: [m] }))
  })

  it('sends the removals of the keys the log names first: a peer reads no more than it keeps', () => {
    const named = pub()
    const removed = [...Array.from({ length: 300 }, () => ({ pub: pub(), at: 50 })), { pub: named, at: 10 }]
    expect(G.parseRoster(G.wireRoster({ members: [], removed }), 100).removed.map((t) => t.pub)).not.toContain(named)
    expect(G.parseRoster(G.wireRoster({ members: [], removed }, new Set([named])), 100).removed[0].pub).toBe(named)
  })

  it('full, keeps the ones there; one that stays takes the place of the oldest that does not', () => {
    const viewer = (at: number) => ({ pub: pub(), kind: 'viewer' as const, label: 'v', at })
    const there = Array.from({ length: G.MAX_MEMBERS }, (_, i) => viewer(i + 1))
    const next = viewer(9_000)
    const pubs = (r: { roster: { members: Array<{ pub: string }> } }) => new Set(r.roster.members.map((m) => m.pub))
    const merge = (named: string[] = [], byPerson: string[] = []) =>
      G.mergeRoster({ members: there, removed: [] }, { members: [next], removed: [] }, 'self', undefined, () => ({ named: new Set(named), byPerson: new Set(byPerson) }))

    const more = merge()
    expect(more.upserted).toEqual([])
    expect(pubs(more)).toEqual(new Set(there.map((m) => m.pub)))

    const named = merge([next.pub, there[0].pub])
    expect(named.upserted).toEqual([next])
    expect(named.dropped).toEqual([]) // its place only: nothing is removed
    expect(pubs(named)).toEqual(new Set([next.pub, ...there.filter((_, i) => i !== 1).map((m) => m.pub)]))

    const none = merge([next.pub, ...there.map((m) => m.pub)])
    expect(none.upserted).toEqual([])
    expect(pubs(none)).toEqual(new Set(there.map((m) => m.pub)))

    // The person's link comes before the ones the log names, whose oldest goes; before another of the person's it does not.
    const all = there.map((m) => m.pub)
    expect(pubs(merge(all, [next.pub]))).toEqual(new Set([next.pub, ...all.slice(1)]))
    expect(pubs(merge(all.slice(1), [next.pub, all[1]]))).toEqual(new Set([next.pub, ...all.slice(1)]))
    expect(pubs(merge(all, [next.pub, all[0]]))).toEqual(new Set([next.pub, all[0], ...all.slice(2)]))
    expect(merge(all, [next.pub, ...all]).upserted).toEqual([])

    // Room for one: the newest of two takes it, and a renamed one there is still said.
    const renamed = { ...there[5], label: 'w', at: 10_000 }
    const one = G.mergeRoster({ members: there.slice(1), removed: [] }, { members: [viewer(8_000), next, renamed], removed: [] }, 'self')
    expect(new Set(one.upserted)).toEqual(new Set([next, renamed]))
    expect(one.roster.members).toHaveLength(G.MAX_MEMBERS)
  })

  it('two separate groups become one', () => {
    const self = pub()
    const a = { pub: pub(), machineId: 'a'.repeat(32), kind: 'machine' as const, label: 'a', at: 1 }
    const b = { pub: pub(), machineId: MID_B, kind: 'machine' as const, label: 'b', at: 2 }
    const c = { pub: pub(), machineId: MID_C, kind: 'machine' as const, label: 'c', at: 3 }
    const phone = { pub: pub(), kind: 'viewer' as const, label: 'phone', at: 4 }
    const r = G.mergeRoster({ members: [a, b], removed: [] }, { members: [c, phone], removed: [] }, self)
    expect(new Set(r.roster.members.map((m) => m.pub))).toEqual(new Set([a.pub, b.pub, c.pub, phone.pub]))
  })

  it('the digest ignores order and tracks content', () => {
    const a = { pub: pub(), kind: 'viewer' as const, label: 'a', at: 1 }
    const b = { pub: pub(), kind: 'viewer' as const, label: 'b', at: 2 }
    expect(G.rosterDigest({ members: [a, b], removed: [] })).toBe(G.rosterDigest({ members: [b, a], removed: [] }))
    expect(G.rosterDigest({ members: [a], removed: [] })).not.toBe(G.rosterDigest({ members: [a, b], removed: [] }))
  })
})

describe('a removal another device tells of, and an entry it is older than', () => {
  const [self, teller, key] = [1, 2, 3].map((n) => Buffer.alloc(32, n).toString('base64'))
  const m = (at: number, mine?: number) => ({ pub: key, kind: 'viewer' as const, label: 'v', at, ...(mine ? { mine } : {}) })
  const wire = (t: { entry?: number; removal?: number; again?: number }) => G.parseRoster({
    members: t.entry ? [m(t.entry)] : [], removed: t.removal ? [{ pub: key, at: t.removal, ...(t.again ? { again: t.again } : {}) }] : [],
  })
  const E2E = () => join(process.env.ADAPTER_DATA_DIR as string, 'e2e')
  const put = (file: string, value: unknown) => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, JSON.stringify(value), { mode: 0o600 })
  }
  const how = (store: InstanceType<typeof G.TrustGroupStore>) => {
    const { members, removed } = store.read()
    return members.length ? 'known' : removed[0]?.again ? 'new' : 'out'
  }

  // The phone is held to the same file (mobile/test/viewer/machine_keys_test.dart).
  it.each(vectors.removals)('$name', (c) => {
    const was = c.was as { entry?: number; removal?: number; linked?: number }
    if (was.entry || was.removal) put(join(E2E(), 'group.json'), { members: was.entry ? [m(was.entry)] : [], removed: was.removal ? [{ pub: key, at: was.removal }] : [] })
    const store = new G.TrustGroupStore()
    store.merge({ members: [], removed: [] }, self)
    if (was.linked) store.merge({ members: [m(was.linked)], removed: [] }, self, null, undefined, new Map([[key, was.linked]]))
    for (const told of c.told) store.merge(wire(told), self, teller)
    expect(how(store)).toBe(c.computer)
  })

  it('what the update finds here is taken so once: a file an older version writes over it later says nothing of the person’s word', () => {
    const kept = join(E2E(), 'accounts', 'acct-b', 'group.json')
    put(join(E2E(), 'group.json'), { members: [m(100)], removed: [] })
    put(kept, { members: [m(100)], removed: [] })
    const store = new G.TrustGroupStore()
    store.merge({ members: [], removed: [] }, self)
    // Another account's, kept here, is found by the same update.
    expect(store.read().members).toEqual([m(100, 100)])
    expect(JSON.parse(readFileSync(kept, 'utf8')).members).toEqual([m(100, 100)])

    put(join(E2E(), 'group.json'), { members: [m(200)], removed: [{ pub: key, at: 150 }] })
    put(kept, { members: [m(200)], removed: [{ pub: key, at: 150 }] })
    new G.TrustGroupStore().merge({ members: [], removed: [] }, self)
    expect(store.read().members).toEqual([m(200)])
    expect(JSON.parse(readFileSync(kept, 'utf8')).members).toEqual([m(200)])
    store.merge(wire({ removal: 150 }), self, teller)
    expect(how(store)).toBe('new')
  })

  it('a disk that takes nothing stops no merge, and what is here is found once it does', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    put(join(E2E(), 'group.json'), { members: [m(100)], removed: [] })
    const store = new G.TrustGroupStore()
    for (let i = 0; i < 2; i++) {
      fault.tear = true
      expect(store.merge({ members: [], removed: [] }, self).roster.members).toHaveLength(1)
      expect(fault.tear).toBe(false)
    }
    expect(store.read().members).toEqual([m(100)])
    expect(warn).toHaveBeenCalledOnce()
    store.merge({ members: [], removed: [] }, self)
    expect(store.read().members).toEqual([m(100, 100)])
    vi.restoreAllMocks()
  })

  it('a kept account’s that can’t be written is left: what is told meanwhile is not taken for what was here', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const kept = join(E2E(), 'accounts', 'acct-b', 'group.json')
    put(join(E2E(), 'group.json'), { members: [m(100, 100)], removed: [] })
    put(kept, { members: [m(100)], removed: [] })
    const store = new G.TrustGroupStore()
    fault.tear = true
    store.merge({ members: [], removed: [] }, self)
    expect(fault.tear).toBe(false)
    const told = { ...m(200), pub: Buffer.alloc(32, 4).toString('base64') }
    for (const each of [store, new G.TrustGroupStore()]) each.merge({ members: [told], removed: [] }, self, teller)
    expect(store.read().members).toEqual([told, m(100, 100)])
    expect(JSON.parse(readFileSync(kept, 'utf8')).members).toEqual([m(100)])
    vi.restoreAllMocks()
  })

  it('a file that can’t be read is found by a later start', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    put(join(E2E(), 'group.json'), 7)
    const store = new G.TrustGroupStore()
    expect(() => store.merge({ members: [], removed: [] }, self)).toThrow(Sx.StateFileUnreadable)
    put(join(E2E(), 'group.json'), { members: [m(100)], removed: [] })
    store.merge({ members: [], removed: [] }, self)
    expect(store.read().members).toEqual([m(100, 100)])
    vi.restoreAllMocks()
  })
})

describe('TrustGroupStore', () => {
  it('persists 0600, uncached, and remove() stamps past the current entry', () => {
    const self = pub()
    const store = new G.TrustGroupStore()
    const b = { pub: pub(), machineId: MID_B, kind: 'machine' as const, label: 'b', at: 5_000 }
    store.merge({ members: [b], removed: [] }, self)
    expect(new G.TrustGroupStore().read().members).toEqual([b])
    const file = join(process.env.ADAPTER_DATA_DIR as string, 'e2e', 'group.json')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    // A clock behind the entry's stamp must still remove it.
    const r = store.remove(b.pub, self, 1_000)
    expect(r.dropped).toEqual([b])
    expect(store.read().removed).toEqual([{ pub: b.pub, at: 5_001, known: true }])
    expect(store.list()).toEqual([])
  })

  it('keeps the person’s own word and what was told since a removal over a restart, though the clock was set back; a file without them reads as before', () => {
    const [self, teller, gone, mine] = [pub(), pub(), pub(), pub()]
    const viewer = (key: string, at: number) => ({ pub: key, kind: 'viewer' as const, label: 'v', at })
    const store = new G.TrustGroupStore()
    const now = Date.now()
    const ahead = now + 10 * 3_600_000
    store.merge({ members: [viewer(mine, now)], removed: [] }, self, null, undefined, new Map([[mine, now]]))
    store.merge({ members: [], removed: [{ pub: gone, at: ahead - 5 }] }, self, teller)
    store.merge({ members: [viewer(gone, ahead)], removed: [] }, self, teller)
    vi.spyOn(Date, 'now').mockReturnValue(now - 40 * 3_600_000)
    const read = new G.TrustGroupStore().read()
    vi.mocked(Date.now).mockRestore()
    expect(read.removed).toEqual([{ pub: gone, at: ahead - 5, teller, again: ahead }])
    expect(new G.TrustGroupStore().read().members).toEqual([{ ...viewer(mine, now), mine: now }])
    expect(store.list()).toEqual([{ ...viewer(mine, now), fingerprint: C.fingerprint(C.b64d(mine)) }])
    // A device the person took back stays so, however far the clock went back.
    store.merge({ members: [], removed: [{ pub: mine, at: now + 1 }] }, self)
    store.merge({ members: [viewer(mine, now + 2)], removed: [] }, self, null, undefined, new Map([[mine, now + 2]]))
    vi.spyOn(Date, 'now').mockReturnValue(now - 40 * 3_600_000)
    expect(new G.TrustGroupStore().read().members).toEqual([{ ...viewer(mine, now + 2), mine: now + 2 }])
    vi.mocked(Date.now).mockRestore()
    // As a version from before leaves it.
    store.write({ members: [viewer(mine, now)], removed: [{ pub: gone, at: ahead - 5, teller }] })
    expect(new G.TrustGroupStore().read()).toEqual({ members: [viewer(mine, now)], removed: [{ pub: gone, at: ahead - 5, teller }] })
  })

  it('a removal made here is past what was told since the last', () => {
    const [self, teller, gone] = [pub(), pub(), pub()]
    const store = new G.TrustGroupStore()
    store.remove(gone, self, 1_000)
    store.merge({ members: [{ pub: gone, kind: 'viewer', label: 'v', at: 9_000 }], removed: [] }, self, teller)
    store.remove(gone, self, 2_000)
    expect(store.read().removed).toEqual([{ pub: gone, at: 9_001, known: true }])
  })
})

describe('TrustGroupStore: a file it cannot read', () => {
  const E2E = (): string => join(process.env.ADAPTER_DATA_DIR as string, 'e2e')
  const GROUP = (): string => join(E2E(), 'group.json')
  const BLOCKED = (): string => join(E2E(), 'group-blocked.json')
  const put = (file: string, text: string): void => {
    mkdirSync(E2E(), { recursive: true, mode: 0o700 })
    writeFileSync(file, text, { mode: 0o600 })
  }
  const machine = (machineId: string) => ({ pub: pub(), machineId, kind: 'machine' as const, label: 'm', at: 5_000 })

  beforeEach(() => {
    // The reader's retry waits are recorded, not slept; its own log line is secureState.spec.ts's.
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
    fault.tear = false
    fault.unreadable = ''
  })

  it('names its two files, each with the parse that tells an unreadable one', () => {
    const [group, blocked] = G.trustGroupFiles()
    expect([group.file, blocked.file]).toEqual([GROUP(), BLOCKED()])
    expect(() => group.parse('[]')).toThrow()
    expect(() => blocked.parse('{}')).toThrow()
  })

  it('a block that could not be saved keeps the key out all the same, and is saved when it can be, tried once a minute', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    const [pubA, pubB, pubC] = [pub(), pub(), pub()]
    const store = new G.TrustGroupStore()
    store.block(pubA)
    fault.tear = true
    expect(() => store.block(pubB)).toThrow('ENOSPC')
    fault.tear = true
    expect([...store.blocked()]).toEqual([pubA, pubB])
    expect(fault.tear).toBe(true) // not tried so soon
    clock.mockReturnValue(1_060_000)
    expect([...store.blocked()]).toEqual([pubA, pubB])
    expect(fault.tear).toBe(false)
    expect([...store.blocked()]).toEqual([pubA, pubB])
    expect(JSON.parse(readFileSync(BLOCKED(), 'utf8'))).toEqual([pubA])
    clock.mockReturnValue(1_120_000)
    expect([...store.blocked()]).toEqual([pubA, pubB])
    expect(JSON.parse(readFileSync(BLOCKED(), 'utf8'))).toEqual([pubA, pubB])
    fault.tear = true
    expect(() => store.block(pubC)).toThrow('ENOSPC')
    fault.tear = true
    store.unblock(pubC)
    expect(fault.tear).toBe(true) // linked again, with nothing to write for it
    fault.tear = false
    expect([...store.blocked()]).toEqual([pubA, pubB])
    clock.mockRestore()
  })

  it.each([['saved then', false], ['not kept for the next account when that fails too', true]])('a block still waiting as the account is left is %s', (_name, full) => {
    const [pubA, pubB] = [pub(), pub()]
    const store = new G.TrustGroupStore()
    store.block(pubA)
    fault.tear = true
    expect(() => store.block(pubB)).toThrow('ENOSPC')
    fault.tear = full
    store.settleBlocks()
    expect(JSON.parse(readFileSync(BLOCKED(), 'utf8'))).toEqual(full ? [pubA] : [pubA, pubB])
    rmSync(BLOCKED())
    expect([...store.blocked()]).toEqual([])
  })

  it('a block made while the list cannot be read counts once it can', () => {
    const [pubA, pubB] = [pub(), pub()]
    put(BLOCKED(), '["' + pubA)
    const store = new G.TrustGroupStore()
    expect(() => store.block(pubB)).toThrow(Sx.StateFileUnreadable)
    put(BLOCKED(), JSON.stringify([pubA]))
    expect([...store.blocked()]).toEqual([pubA, pubB])
  })

  // The roster holds no block: it still merges, so a removal still lands, and GroupSyncer trusts nobody new meanwhile.
  it('a torn block list is never replaced by one entry, and the roster still merges', () => {
    const [self, pubA, pubC] = [pub(), pub(), pub()]
    const b = machine(MID_B)
    put(BLOCKED(), '["' + pubA)                                     // two keys were blocked
    const store = new G.TrustGroupStore()
    expect(() => store.blocked()).toThrow(Sx.StateFileUnreadable)
    expect(() => store.block(pubC)).toThrow(Sx.StateFileUnreadable)
    expect(() => store.unblock(pubA)).toThrow(Sx.StateFileUnreadable)
    expect(readFileSync(BLOCKED(), 'utf8')).toBe('["' + pubA)       // today: ["<pubC>"], which un-blocks the others
    expect(store.merge({ members: [b], removed: [] }, self).upserted).toEqual([b])
    expect(store.remove(b.pub, self).dropped).toEqual([b])
    expect(store.read().removed.map((t) => t.pub)).toEqual([b.pub])
    expect(readFileSync(BLOCKED(), 'utf8')).toBe('["' + pubA)
  })

  it.each([
    ['torn', '{"members":[{"pub":"'],
    ['null', 'null'],                                                // valid JSON, but no roster: unreadable, not empty
  ])('a %s roster cannot merge, and is not written back', (_, text) => {
    const self = pub()
    const b = machine(MID_B)
    put(GROUP(), text)
    const store = new G.TrustGroupStore()
    expect(store.read()).toEqual(empty())
    expect(store.list()).toEqual([])
    expect(() => store.merge({ members: [b], removed: [] }, self)).toThrow(Sx.StateFileUnreadable)
    expect(() => store.remove(b.pub, self)).toThrow(Sx.StateFileUnreadable)
    expect(readFileSync(GROUP(), 'utf8')).toBe(text)
  })

  // A read that failed read nothing: the file may be whole, and moving it aside would lose the roster.
  it('a roster the read fails on cannot merge, and says so without asking to move it aside', () => {
    const self = pub()
    put(GROUP(), JSON.stringify(empty()))
    fault.unreadable = GROUP()
    const store = new G.TrustGroupStore()
    let error: unknown
    try { store.merge({ members: [machine(MID_B)], removed: [] }, self) } catch (thrown) { error = thrown }
    expect(error).toBeInstanceOf(Sx.StateFileUnreadable)
    expect((error as Error).message).toContain('EIO')
    expect((error as Error).message).not.toMatch(/move it aside/i)
  })

  it('a roster write that fails part way leaves the old roster', () => {
    const self = pub()
    const store = new G.TrustGroupStore()
    store.merge({ members: [machine(MID_B)], removed: [] }, self)
    const before = readFileSync(GROUP(), 'utf8')
    fault.tear = true
    expect(() => store.merge({ members: [machine(MID_C)], removed: [] }, self)).toThrow(/ENOSPC/)
    expect(readFileSync(GROUP(), 'utf8')).toBe(before)
    expect(readdirSync(E2E()).sort()).toEqual(['group-found.json', 'group.json'])
  })
})

describe('group_sync on the wire', () => {
  it('is always sealed, both ways — the roster carries keys', async () => {
    const F = await import('./applicationFrames.js')
    expect(F.encryptDownFrame('group_sync')).toBe(true)
    expect(F.encryptRpcResult('group_sync_result')).toBe(true)
  })
})

describe('a link’s stamp', () => {
  it('is now, in place of a removal the clock here was set back behind, which stands until then', () => {
    const store = new G.TrustGroupStore()
    const now = Date.now()
    const [pub, self] = [C.b64e(C.newIdentity().pub), C.b64e(C.newIdentity().pub)]
    const gone = { pub, at: now + 48 * 60 * 60 * 1000 }
    store.write({ members: [], removed: [gone] })
    expect(store.read().removed).toEqual([gone])
    expect(store.merge({ members: [{ pub, kind: 'viewer', label: 'phone', at: now - 5 }], removed: [] }, self).roster.members).toEqual([])
    expect(store.linkStamp(pub, now)).toBe(now)
    expect(store.read().removed).toEqual([])
  })

  it('of an entry new here is past the removals a full list has lost, over a restart too', () => {
    const [self, gone] = [pub(), pub()]
    const store = new G.TrustGroupStore()
    store.merge({ members: [], removed: Array.from({ length: 256 }, () => ({ pub: pub(), at: 500 })) }, self)
    expect(store.read().floor).toBeUndefined()
    store.merge({ members: [], removed: [{ pub: gone, at: 5, known: true }] }, self)
    expect(new G.TrustGroupStore().read().floor).toBe(5)
    expect(G.wireRoster(store.read())).not.toHaveProperty('floor')
  })

  it('is now, or just past a removal of the key stamped ahead of the clock here', () => {
    const [self, gone, other] = [pub(), pub(), pub()]
    const store = new G.TrustGroupStore()
    store.merge({ members: [], removed: [{ pub: gone, at: 500 }] }, self)
    expect([store.linkStamp(gone, 100), store.linkStamp(gone, 900), store.linkStamp(other, 100)]).toEqual([501, 900, 100])
  })
})

describe('which device told a removal, kept beside it', () => {
  const file = (): string => join(process.env.ADAPTER_DATA_DIR as string, 'e2e', 'group.json')

  it('holds over a restart, and a peer is sent only that there was one', () => {
    const [self, gone, teller] = [pub(), pub(), pub()]
    new G.TrustGroupStore().merge({ members: [], removed: [{ pub: gone, at: 5 }] }, self, teller)
    const read = new G.TrustGroupStore().read()
    expect(read.removed).toEqual([{ pub: gone, at: 5, teller }])
    expect(G.wireRoster(read)).toEqual({ members: [], removed: [{ pub: gone, at: 5, told: true }] })
    expect(G.rosterDigest(read)).toBe(G.rosterDigest(G.wireRoster(read)))
  })

  it('is absent from a file written before it was kept, and not known from one where it is not a key; the removal stands', () => {
    const gone = pub()
    mkdirSync(join(process.env.ADAPTER_DATA_DIR as string, 'e2e'), { recursive: true })
    for (const removed of [{ pub: gone, at: 5 }, { pub: gone, at: 5, teller: 'x' }, { pub: gone, at: 5, teller: 7 }]) {
      writeFileSync(file(), JSON.stringify({ members: [], removed: [removed] }))
      expect(new G.TrustGroupStore().read().removed).toEqual([{ pub: gone, at: 5, ...('teller' in removed ? { teller: '' } : {}) }])
    }
  })

  it('is kept in the one spelling of its key', () => {
    const [self, gone, teller] = [pub(), pub(), pub()]
    new G.TrustGroupStore().merge({ members: [], removed: [{ pub: gone, at: 5 }] }, self, `${teller}${'='.repeat(40)}`)
    expect(new G.TrustGroupStore().read().removed).toEqual([{ pub: gone, at: 5, teller }])
  })

  it('is never read from a peer', () => {
    expect(G.parseRoster({ removed: [{ pub: pub(), at: 5, teller: pub() }] }).removed[0]).not.toHaveProperty('teller')
  })

  it('told to the one that tells it, is kept as told over a restart, and handed on so; anything but a plain no is a yes', () => {
    const [self, gone, from] = [pub(), pub(), pub()]
    const told = (value: unknown) => G.parseRoster(JSON.parse(JSON.stringify({ removed: [{ pub: gone, at: 5, told: value }] }))).removed[0].told
    expect([told(true), told(false), told(undefined)]).toEqual([true, undefined, undefined])
    for (const odd of ['false', 0, null, {}, [], pub()]) expect(told(odd)).toBe(true)
    new G.TrustGroupStore().merge(G.parseRoster({ removed: [{ pub: gone, at: 5, told: true }] }), self, from)
    const read = new G.TrustGroupStore().read()
    expect(read.removed).toEqual([{ pub: gone, at: 5, teller: '' }])
    expect(G.wireRoster(read).removed).toEqual([{ pub: gone, at: 5, told: true }])
    expect(G.rosterDigest(read)).toBe(G.rosterDigest({ members: [], removed: [{ pub: gone, at: 5 }] }))
  })
})
