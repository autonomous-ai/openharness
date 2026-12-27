import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// ADAPTER_DATA_DIR must be set before config/env.js loads (see manager.test.ts). Every store here is
// in memory anyway — several "machines" share this one process.
type Frame = Record<string, unknown>
let C: typeof import('./core.js')
let G: typeof import('./trustGroup.js')
let S: typeof import('./groupSyncer.js')
let Sx: typeof import('../secureState.js')

beforeAll(async () => {
  process.env.ADAPTER_DATA_DIR = mkdtempSync(join(tmpdir(), 'e2ee-groupsync-'))
  C = await import('./core.js')
  G = await import('./trustGroup.js')
  S = await import('./groupSyncer.js')
  Sx = await import('../secureState.js')
})

afterEach(() => { vi.useRealTimers() })

interface Pin { machineId: string; pub: string; label: string; linkedAt: number; shared?: true }
class MemPeers {
  pins = new Map<string, Pin>()
  get(id: string): Pin | null { return this.pins.get(id) ?? null }
  pin(machineId: string, pub: string, label: string, at = 1, shared = false): void {
    this.pins.set(machineId, { machineId, pub, label, linkedAt: at, ...(shared ? { shared: true as const } : {}) })
  }
  unlink(id: string): boolean { return this.pins.delete(id) }
  list(): Array<Pin & { fingerprint: string }> { return [...this.pins.values()].map((p) => ({ ...p, fingerprint: 'fp' })) }
  goneIds = new Set<string>()
  gone(): Set<string> { return new Set(this.goneIds) }
  markGone(id: string): void { this.pins.delete(id); this.goneIds.add(id) }
  restore(listed: Iterable<string>): boolean { let any = false; for (const id of listed) any = this.goneIds.delete(id) || any; return any }
}

interface Node {
  name: string
  pub: string
  machineId: string | null
  peers: MemPeers
  trusted: Map<string, { kind?: string; machineId?: string; shared?: boolean }>
  syncer: InstanceType<typeof S.GroupSyncer>
  online: boolean
  /** What `ready` answers: the device key log is this sign-in's. */
  ready: boolean
  droppedSessions: string[]
  /** The machines this one sent a request to. */
  asked: string[]
}

/** A small fleet whose "relay" is a direct call: a request reaches the target only if the caller pinned
 *  it and the target trusts the caller — exactly what the real hello/welcome would allow. */
function fleet(): { add: (name: string, machine?: boolean) => Node; link: (joiner: Node, target: Node) => void; nodes: Node[] } {
  const nodes: Node[] = []
  let clock = 1_000
  const add = (name: string, machine = true): Node => {
    const memStore = new (class extends G.TrustGroupStore {
      roster: import('./trustGroup.js').Roster = { members: [], removed: [] }
      override read() { return JSON.parse(JSON.stringify(this.roster)) }
      override write(r: import('./trustGroup.js').Roster) { this.roster = JSON.parse(JSON.stringify(r)) }
      held = new Set<string>()
      override blocked() { return new Set(this.held) }
      override block(pub: string) { this.held.add(pub) }
      override unblock(pub: string) { this.held.delete(pub) }
    })()
    const node = {
      name,
      pub: C.b64e(C.newIdentity().pub),
      machineId: machine ? name.repeat(32).slice(0, 32) : null,
      peers: new MemPeers(),
      trusted: new Map(),
      online: true,
      ready: true,
      droppedSessions: [],
      asked: [],
    } as unknown as Node
    node.syncer = new S.GroupSyncer({
      store: memStore,
      peers: node.peers as unknown as import('./machinePeers.js').MachinePeerStore,
      self: () => ({ pub: node.pub, kind: machine ? 'machine' : 'viewer', label: name, at: S.SELF_STAMP, ...(node.machineId ? { machineId: node.machineId } : {}) }),
      trust: (p) => { node.trusted.set(p.pub, { kind: p.kind, machineId: p.machineId }) },
      untrust: (p) => { node.trusted.delete(p) },
      paired: () => [...node.trusted].map(([identityPub, t]) => ({ identityPub, label: 'x', pairedAt: 1, role: 'web' as const, ...(t.kind ? { kind: t.kind as 'machine' } : {}), ...(t.machineId ? { machineId: t.machineId } : {}), ...(t.shared ? { shared: true as const } : {}) })),
      shared: (pub) => node.trusted.get(pub)?.shared === true,
      request: async (machineId, frame: Frame) => {
        node.asked.push(machineId)
        const target = nodes.find((n) => n.machineId === machineId)
        if (!target?.online) return null
        const pin = node.peers.get(machineId)
        if (!pin || pin.pub !== target.pub) return null
        // What remoteRelay.ts does when the machine answers e2e_denied: the pin goes.
        if (!target.trusted.has(node.pub)) { node.peers.unlink(machineId); return null }
        return { type: 'group_sync_result', payload: target.syncer.handle(node.pub, frame.payload as Record<string, unknown>) }
      },
      dropSessions: (machineId) => { node.droppedSessions.push(machineId) },
      ready: () => node.ready,
      now: () => ++clock,
    })
    nodes.push(node)
    return node
  }
  /** What a password link does on both ends (manager.ts round 4/5 + cli.ts completeLink). */
  const link = (joiner: Node, target: Node): void => {
    target.trusted.set(joiner.pub, { kind: joiner.machineId ? 'machine' : 'viewer', machineId: joiner.machineId ?? undefined })
    if (joiner.machineId) target.peers.pin(joiner.machineId, joiner.pub, joiner.name)
    target.syncer.linked({ pub: joiner.pub, kind: joiner.machineId ? 'machine' : 'viewer', label: joiner.name, ...(joiner.machineId ? { machineId: joiner.machineId } : {}) })
    joiner.peers.pin(target.machineId!, target.pub, target.name)
    if (joiner.machineId) {
      joiner.trusted.set(target.pub, { kind: 'machine', machineId: target.machineId! })
      joiner.syncer.linked({ pub: target.pub, kind: 'machine', label: target.name, machineId: target.machineId! })
    }
  }
  return { add, link, nodes }
}

describe('GroupSyncer', () => {
  // Roadmap Phase 1.1: a machine deleted from the account stayed in the roster, so every round pinned it again and the relay
  // dialled it again, for good. Once the relay marks it gone (the backend said it was deleted), nothing here pins or dials it,
  // until the account's machine list shows it again.
  it('never pins or dials a machine marked gone, until it is listed again', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, x, b] = [f.add('a'), f.add('c'), f.add('b')]
    f.link(x, a); f.link(b, a)
    await a.syncer.syncAll()
    expect(a.peers.get(x.machineId!)).not.toBeNull()

    a.peers.markGone(x.machineId!)
    a.asked.length = 0
    await a.syncer.syncAll()
    // B still tells A about X; that must not put X back either.
    await b.syncer.syncAll()
    a.syncer.resume()
    expect(a.peers.get(x.machineId!)).toBeNull()
    expect(a.asked).not.toContain(x.machineId)
    expect(a.asked).toContain(b.machineId)

    a.peers.restore([x.machineId!])
    await a.syncer.syncAll()
    expect(a.peers.get(x.machineId!)?.pub).toBe(x.pub)
    expect(a.asked).toContain(x.machineId)
  })

  it('never makes a machine shared across accounts part of the group, either way', async () => {
    vi.useFakeTimers()
    const f = fleet()
    // Dee's two machines, linked; Kim's machine and phone, another account.
    const [dee, dee2, kim] = [f.add('d'), f.add('e'), f.add('k')]
    const kimPhone = f.add('p', false)
    f.link(dee, dee2)
    f.link(kimPhone, kim)
    await dee.syncer.syncAll()
    await kim.syncer.syncAll()
    // Dee shares her machine with Kim (gateway/sharedTrust.ts): Kim pins it, it trusts Kim's machine.
    kim.peers.pin(dee.machineId!, dee.pub, 'Dee’s machine', 1, true)
    dee.trusted.set(kim.pub, { kind: 'machine', machineId: kim.machineId!, shared: true })

    // Kim's rounds never dial it, and an exchange with it is refused before anything is sent.
    expect(await kim.syncer.syncWith(dee.machineId!)).toBe(false)
    await kim.syncer.syncAll()
    // A group_sync from Kim's machine is refused by Dee's.
    expect(dee.syncer.handle(kim.pub, { self: { pub: kim.pub, kind: 'machine', label: 'k', machineId: kim.machineId, at: S.SELF_STAMP },
      members: [{ pub: kimPhone.pub, kind: 'viewer', label: 'p', at: 5 }], removed: [] })).toEqual({ error: 'SHARED' })
    await dee.syncer.syncAll()

    expect(dee.trusted.has(kimPhone.pub)).toBe(false)
    expect(dee2.trusted.has(kim.pub)).toBe(false)
    expect(kim.trusted.has(dee.pub)).toBe(false)
    expect(kim.trusted.has(dee2.pub)).toBe(false)
    expect(dee.syncer.roster().members.map((m) => m.pub)).not.toContain(kim.pub)
    expect(kim.syncer.roster().members.map((m) => m.pub)).not.toContain(dee.pub)
    // Nor is either seeded from the other as the daemon starts again.
    kim.syncer.start(); dee.syncer.start()
    expect(kim.syncer.roster().members.map((m) => m.pub)).not.toContain(dee.pub)
    expect(dee.syncer.roster().members.map((m) => m.pub)).not.toContain(kim.pub)
    for (const n of f.nodes) n.syncer.stop()
  })

  // Harness Team accounts are gone (backend #3837 refuses their sign-ins and lists none), and with them the refusal of a
  // machine the account's machine list could not place: a computer that once had a Team machine refused its person's
  // own machines whenever that list was not at hand.
  it('takes every machine of the account into the group, with no machine list at hand', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    f.link(a, b)
    const handle = vi.spyOn(b.syncer, 'handle')
    expect(await a.syncer.syncWith(b.machineId!)).toBe(true)
    expect(handle).toHaveBeenCalled()
    const self = { pub: a.pub, kind: 'machine', label: 'a', machineId: a.machineId, at: S.SELF_STAMP }
    expect(b.syncer.handle(a.pub, { self, members: [], removed: [] }).error).toBeUndefined()
    for (const n of f.nodes) n.syncer.stop()
  })

  it('A links B, A links C ⇒ B and C reach each other both ways, no password', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b, c] = [f.add('a'), f.add('b'), f.add('c')]
    f.link(a, b)
    f.link(a, c)
    await a.syncer.syncAll()

    expect(b.peers.get(c.machineId!)?.pub).toBe(c.pub)
    expect(c.peers.get(b.machineId!)?.pub).toBe(b.pub)
    expect(b.trusted.has(c.pub)).toBe(true)
    expect(c.trusted.has(b.pub)).toBe(true)
    // …and the link made one way already works the other way (B dials A).
    expect(b.peers.get(a.machineId!)?.pub).toBe(a.pub)
    expect(a.trusted.has(b.pub)).toBe(true)
    // B↔C can now exchange directly.
    await b.syncer.syncWith(c.machineId!)
    expect(c.syncer.roster().members.map((m) => m.pub)).toEqual(expect.arrayContaining([a.pub, b.pub]))
    for (const n of f.nodes) n.syncer.stop()
  })

  it('a phone linked to one machine is trusted by every member, and gets every machine key', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b, c] = [f.add('a'), f.add('b'), f.add('c')]
    const phone = f.add('p', false)
    f.link(a, b)
    f.link(a, c)
    f.link(phone, a)
    await a.syncer.syncAll()
    expect(b.trusted.has(phone.pub)).toBe(true)
    expect(c.trusted.has(phone.pub)).toBe(true)
    // The phone pulls the roster from A (what the Dart viewer does after linking).
    const reply = a.syncer.handle(phone.pub, { self: { pub: phone.pub, kind: 'viewer', label: 'p', at: S.SELF_STAMP }, members: [], removed: [] })
    const machines = (reply.members as Array<{ kind: string; machineId?: string }>).filter((m) => m.kind === 'machine').map((m) => m.machineId)
    expect(machines).toEqual(expect.arrayContaining([b.machineId, c.machineId]))
    expect((reply.self as { machineId: string }).machineId).toBe(a.machineId)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('a phone can bring a new machine in: D, linked only by the phone, learns and is learned by the group', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    const d = f.add('d')
    const phone = f.add('p', false)
    f.link(a, b)
    f.link(phone, a)
    await a.syncer.syncAll()
    const roster = a.syncer.handle(phone.pub, { members: [], removed: [] })
    // Phone links D over D's password, then hands D everything it knows (itself included).
    f.link(phone, d)
    const phoneSelf = { pub: phone.pub, kind: 'viewer', label: 'p', at: S.SELF_STAMP }
    const members = [...(roster.members as unknown[]), roster.self, { pub: d.pub, kind: 'machine', machineId: d.machineId, label: 'd', at: 5_000 }]
    d.syncer.handle(phone.pub, { self: phoneSelf, members, removed: [] })
    expect(d.peers.get(a.machineId!)?.pub).toBe(a.pub)
    expect(d.peers.get(b.machineId!)?.pub).toBe(b.pub)
    // …and the phone tells A about D, which pushes it on.
    a.syncer.handle(phone.pub, { self: phoneSelf, members: [{ pub: d.pub, kind: 'machine', machineId: d.machineId, label: 'd', at: 5_000 }], removed: [] })
    await a.syncer.syncAll()
    expect(b.trusted.has(d.pub)).toBe(true)
    expect(b.peers.get(d.machineId!)?.pub).toBe(d.pub)
    await d.syncer.syncWith(b.machineId!)
    expect(b.syncer.roster().members.some((m) => m.pub === d.pub)).toBe(true)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('removing a member on one machine removes it on every member it reaches', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b, c] = [f.add('a'), f.add('b'), f.add('c')]
    f.link(a, b)
    f.link(a, c)
    await a.syncer.syncAll()
    expect(b.syncer.remove(c.pub)).toBe(true)
    expect(b.peers.get(c.machineId!)).toBeNull()
    expect(b.droppedSessions).toEqual([c.machineId]) // a pooled session to C must not outlive the pin
    expect(b.trusted.has(c.pub)).toBe(false)
    await b.syncer.syncAll()
    expect(a.peers.get(c.machineId!)).toBeNull()
    expect(a.trusted.has(c.pub)).toBe(false)
    expect(a.droppedSessions).toEqual([c.machineId])
    // C describing itself cannot bring it back (its self entry is older than any removal).
    await c.syncer.syncWith(a.machineId!) // refused: A no longer trusts C
    a.syncer.handle(c.pub, { self: { pub: c.pub, kind: 'machine', machineId: c.machineId, label: 'c', at: S.SELF_STAMP }, members: [], removed: [] })
    expect(a.trusted.has(c.pub)).toBe(false)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('while the device key log is not this sign-in\'s, no roster is swapped either way', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    f.link(a, b)
    const stranger = { pub: C.b64e(C.newIdentity().pub), kind: 'viewer', label: 'old account', at: 5 }
    b.ready = false
    // Answered with nothing, and nothing taken in.
    const reply = b.syncer.handle(a.pub, { self: { pub: a.pub, kind: 'machine', label: 'a', at: S.SELF_STAMP, machineId: a.machineId }, members: [stranger], removed: [] })
    expect(reply).toEqual({ members: [], removed: [], digest: G.rosterDigest({ members: [], removed: [] }) })
    expect(b.syncer.roster().members.some((m) => m.pub === stranger.pub)).toBe(false)
    // Nor sent: no dial at all.
    b.ready = true
    a.ready = false
    const handle = vi.spyOn(b.syncer, 'handle')
    await a.syncer.syncAll()
    expect(await a.syncer.syncWith(b.machineId!)).toBe(false)
    expect(handle).not.toHaveBeenCalled()
    a.ready = true
    expect(await a.syncer.syncWith(b.machineId!)).toBe(true)
    expect(handle).toHaveBeenCalledTimes(1)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('a peer may describe only itself: a self entry under another key is ignored', () => {
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    const forged = { pub: C.b64e(C.newIdentity().pub), kind: 'machine', machineId: 'f'.repeat(32), label: 'x', at: S.SELF_STAMP }
    a.syncer.handle(b.pub, { self: forged, members: [], removed: [] })
    expect(a.syncer.roster().members).toEqual([])
  })

  it('start() seeds the group from links made before it existed (one-way links become mutual on contact)', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    // An old one-way link: A pinned B; B trusts A but knows nothing else about it.
    a.peers.pin(b.machineId!, b.pub, 'b')
    b.trusted.set(a.pub, {})
    a.syncer.start()
    expect(a.syncer.roster().members.map((m) => m.pub)).toEqual([b.pub])
    await a.syncer.syncWith(b.machineId!)
    expect(b.peers.get(a.machineId!)?.pub).toBe(a.pub) // B can now dial A
    expect(a.trusted.has(b.pub)).toBe(true)             // and A lets B in
    for (const n of f.nodes) n.syncer.stop()
  })

  it('a machine that heard of another before being heard of recovers: the refused dial\'s unpin is undone', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b, c] = [f.add('a'), f.add('b'), f.add('c')]
    f.link(a, b)
    f.link(a, c)
    // A tells B about C, but C has not heard of B yet: B's dial to C is refused.
    await a.syncer.syncWith(b.machineId!)
    await b.syncer.syncWith(c.machineId!)
    b.peers.unlink(c.machineId!) // what remoteRelay.ts does on e2e_denied
    await a.syncer.syncWith(c.machineId!)
    await b.syncer.syncAll()
    expect(b.peers.get(c.machineId!)?.pub).toBe(c.pub)
    expect(c.syncer.roster().members.some((m) => m.pub === b.pub)).toBe(true)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('an unpairing on one machine is not undone by the group, and linking again lifts it', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b, c] = [f.add('a'), f.add('b'), f.add('c')]
    f.link(a, b)
    f.link(a, c)
    await a.syncer.syncAll()
    // `harness unpair <c>` on B: E2eeManager drops the pairing, then tells the group.
    b.trusted.delete(c.pub)
    b.syncer.unpaired(c.pub)
    expect(b.peers.get(c.machineId!)).toBeNull()
    await b.syncer.syncAll()
    await a.syncer.syncAll()
    await b.syncer.syncWith(a.machineId!)
    expect(b.trusted.has(c.pub)).toBe(false)
    expect(b.peers.get(c.machineId!)).toBeNull()
    // Local only: A and C still trust each other.
    expect(a.trusted.has(c.pub)).toBe(true)
    // C links to B again with B's password: trusted again.
    f.link(c, b)
    expect(b.trusted.has(c.pub)).toBe(true)
    await b.syncer.syncAll()
    expect(b.trusted.has(c.pub)).toBe(true)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('two members that heard of each other at different moments converge on their own, soon', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b, c] = [f.add('a'), f.add('b'), f.add('c')]
    f.link(a, b)
    f.link(a, c)
    // A tells B first. B's own push reaches C before A has told C: refused, and B's pin to C goes.
    await a.syncer.syncWith(b.machineId!)
    await b.syncer.syncWith(c.machineId!)
    expect(b.peers.get(c.machineId!)).toBeNull()
    // Now A tells C. Nobody links anything or opens a session after this.
    await a.syncer.syncWith(c.machineId!)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(b.peers.get(c.machineId!)?.pub).toBe(c.pub)
    expect(c.peers.get(b.machineId!)?.pub).toBe(b.pub)
    expect(b.trusted.has(c.pub) && c.trusted.has(b.pub)).toBe(true)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('a member reaching us puts back the pin a refused dial dropped, even when nothing else changed', async () => {
    const f = fleet()
    const [a, b, c] = [f.add('a'), f.add('b'), f.add('c')]
    f.link(a, b)
    f.link(a, c)
    await a.syncer.syncWith(b.machineId!)
    await a.syncer.syncWith(c.machineId!)
    b.peers.unlink(c.machineId!) // B dialed C a moment too early; remoteRelay dropped the pin
    expect(await c.syncer.syncWith(b.machineId!)).toBe(true) // C reaches B; B's roster is unchanged
    expect(b.peers.get(c.machineId!)?.pub).toBe(c.pub)
    for (const n of f.nodes) n.syncer.stop()
  })

  // The first retry waits 30 s, as the relay holds a refused machine (remoteRelay.ts): at 15 s it went through the background
  // pools and asked an offline machine again before the backend's retry-after was up (socket churn e2e, 2026-10-29).
  it('a round that missed a member tries again after 30 s, then backs off', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    f.link(a, b)
    await vi.advanceTimersByTimeAsync(0) // the fan-out the link scheduled
    b.online = false
    const handle = vi.spyOn(b.syncer, 'handle')
    await a.syncer.syncAll()
    b.online = true
    await vi.advanceTimersByTimeAsync(29_000)
    expect(handle).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(handle).toHaveBeenCalledTimes(1)
    // It answered: no more retries.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(handle).toHaveBeenCalledTimes(1)
    for (const n of f.nodes) n.syncer.stop()
  })

  // Review of #2104: with the first retry at 30 s, a new link waited behind the pending retry instead of going out at
  // once. Fresh news is sent now, whatever retry for a missed member is pending.
  it('a new link goes out at once, even while a retry for a missed member is pending', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b, phone] = [f.add('a'), f.add('b'), f.add('p', false)]
    b.online = false
    f.link(a, b)
    b.syncer.stop()
    await vi.advanceTimersByTimeAsync(0) // the link's fan-out misses B: a retry is pending
    await vi.advanceTimersByTimeAsync(5_000)
    b.online = true
    a.syncer.linked({ pub: phone.pub, kind: 'viewer', label: 'new phone' })
    await vi.advanceTimersByTimeAsync(0)
    expect(b.trusted.has(phone.pub)).toBe(true)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('sessionOpened() does not re-sync a machine it just synced with', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    f.link(a, b)
    const spy = vi.spyOn(b.syncer, 'handle')
    await a.syncer.syncWith(b.machineId!)
    a.syncer.sessionOpened(b.machineId!)
    await Promise.resolve()
    expect(spy).toHaveBeenCalledTimes(1)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('carries the device key log head both ways, and still works with a peer that has no log', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    f.link(a, b)
    const heardByA = vi.fn(), heardByB = vi.fn(() => ({ head: { seq: 2, hash: 'hb' }, frozen: false }))
    a.syncer.devlog = { gossip: () => ({ head: { seq: 1, hash: 'ha' }, frozen: false }), heard: heardByA }
    b.syncer.devlog = { gossip: () => undefined, heard: heardByB }
    await a.syncer.syncWith(b.machineId!)
    expect(heardByB).toHaveBeenCalledWith(a.pub, { head: { seq: 1, hash: 'ha' }, frozen: false })
    expect(heardByA).toHaveBeenCalledWith(b.pub, { head: { seq: 2, hash: 'hb' }, frozen: false })
    // An older peer: nothing about the log on the wire, and the roster exchange is unchanged.
    a.syncer.devlog = null
    heardByB.mockClear()
    expect(await a.syncer.syncWith(b.machineId!)).toBe(true)
    expect(heardByB).toHaveBeenCalledWith(a.pub, undefined)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('a key the device key log holds joins the group, so a member that predates the log learns it', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    f.link(a, b)
    const phonePub = C.b64e(C.newIdentity().pub)
    a.syncer.adoptFromLog([{ pub: phonePub, kind: 'viewer', machineId: '', label: 'phone', addedAt: 500 }])
    expect(a.trusted.has(phonePub)).toBe(true)
    await a.syncer.syncWith(b.machineId!)
    expect(b.trusted.has(phonePub)).toBe(true)
    // A removal the group made first is not undone by the log.
    a.syncer.remove(phonePub)
    expect(a.syncer.tombstoned(phonePub)).toBe(true)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('a key the roster holds as the log names it, and this machine does not trust, is trusted again', () => {
    vi.useFakeTimers()
    const f = fleet()
    const a = f.add('a')
    const phonePub = C.b64e(C.newIdentity().pub)
    const phone = { pub: phonePub, kind: 'viewer' as const, machineId: '', label: 'phone', addedAt: 500 }
    a.syncer.adoptFromLog([phone])
    // The trust was lost (a crash between the roster and paired.json): the roster still holds the member
    // exactly as the log names it, so a merge has nothing new to say about it.
    a.trusted.delete(phonePub)
    a.syncer.adoptFromLog([phone])
    expect(a.trusted.has(phonePub)).toBe(true)
    // Not a key this machine's user unpaired.
    a.syncer.unpaired(phonePub)
    a.syncer.adoptFromLog([phone])
    expect(a.trusted.has(phonePub)).toBe(false)
    for (const n of f.nodes) n.syncer.stop()
  })
})

describe('GroupSyncer — suspended keys', () => {
  it('never pins, trusts or dials a suspended key; suspend() unlinks it, resume() puts it back', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    f.link(a, b)
    expect(a.peers.get(b.machineId!)).not.toBeNull()
    const suspended = new Set<string>()
    ;(a.syncer as unknown as { deps: { suspended?: () => Set<string> } }).deps.suspended = () => suspended
    suspended.add(b.pub)
    a.syncer.suspend([b.pub])
    expect(a.peers.get(b.machineId!)).toBeNull()
    expect(a.trusted.has(b.pub)).toBe(false)
    expect(a.droppedSessions).toContain(b.machineId)
    a.syncer.resume()
    expect(a.peers.get(b.machineId!)).toBeNull() // still suspended: not re-pinned
    suspended.clear()
    a.syncer.resume()
    expect(a.peers.get(b.machineId!)?.pub).toBe(b.pub)
    expect(a.trusted.has(b.pub)).toBe(true)
    for (const n of f.nodes) n.syncer.stop()
  })

  it('a suspended member is not a syncAll target', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    f.link(a, b)
    ;(a.syncer as unknown as { deps: { suspended?: () => Set<string> } }).deps.suspended = () => new Set([b.pub])
    const spy = vi.spyOn(a.syncer, 'syncWith')
    await a.syncer.syncAll()
    expect(spy).not.toHaveBeenCalled()
    for (const n of f.nodes) n.syncer.stop()
  })
})

describe('GroupSyncer — a trust file it cannot read', () => {
  type Broken = 'the block list' | 'the device log'
  const unreadable = (base: string) => (): never => { throw new Sx.StateFileUnreadable(base, 'not valid JSON') }

  /** Machine A pins and trusts B. Its store answers every merge with N in and B out, as a peer's roster would; the
   *  real store refuses to merge while its block list cannot be read (trustGroup.spec.ts), so this one stands for a
   *  list that broke between the merge and its apply. */
  function machine(broken?: Broken) {
    const key = (): string => C.b64e(C.newIdentity().pub)
    const self = { pub: key(), kind: 'machine' as const, label: 'a', machineId: 'a'.repeat(32), at: S.SELF_STAMP }
    const b = { pub: key(), kind: 'machine' as const, label: 'b', machineId: 'b'.repeat(32), at: 10 }
    const n = { pub: key(), kind: 'machine' as const, label: 'n', machineId: 'c'.repeat(32), at: 20 }
    const roster = { members: [n], removed: [{ pub: b.pub, at: 30 }] }
    const store = {
      read: () => roster,
      merge: () => ({ roster, upserted: [n], dropped: [b] }),
      blocked: broken === 'the block list' ? unreadable('group-blocked.json') : () => new Set<string>(),
      block: broken === 'the block list' ? unreadable('group-blocked.json') : () => {},
    }
    const peers = new MemPeers()
    peers.pin(b.machineId, b.pub, b.label)
    const trusted = new Set([b.pub])
    const log = vi.fn()
    const syncer = new S.GroupSyncer({
      store: store as unknown as import('./trustGroup.js').TrustGroupStore,
      peers: peers as unknown as import('./machinePeers.js').MachinePeerStore,
      self: () => self,
      trust: (peer) => { trusted.add(peer.pub) },
      untrust: (pub) => { trusted.delete(pub) },
      paired: () => [],
      request: async () => null,
      suspended: broken === 'the device log' ? unreadable('devlog.json') : undefined,
      log,
    })
    return { syncer, peers, trusted, b, n, log }
  }

  it.each<Broken>(['the block list', 'the device log'])('nobody new is pinned or trusted while %s cannot be read', (broken) => {
    const { syncer, peers, trusted, b, n, log } = machine(broken)
    syncer.handle(C.b64e(C.newIdentity().pub), { members: [], removed: [] })
    expect(peers.get(n.machineId)).toBeNull()
    expect(trusted.has(n.pub)).toBe(false)
    expect(log).toHaveBeenCalledWith(`[group] ${broken} cannot be read: nobody new is pinned or trusted`)
  })

  // `harness group sync` starts a round and walks away: a throw there was an unhandled rejection that ended the gateway.
  it('a round while the device log cannot be read is put off, not thrown', async () => {
    vi.useFakeTimers()
    const { syncer, log } = machine('the device log')
    const rounds = vi.spyOn(syncer, 'syncAll')
    await expect(syncer.syncAll()).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith('[group] the device log cannot be read: nobody new is pinned or trusted')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(rounds).toHaveBeenCalledTimes(2)
    syncer.stop()
  })

  // "Cannot tell" is not "blocked": the device key log shows every NEW DEVICE alert, and a failure never hides one.
  it('a key it cannot tell is blocked reads as not blocked', () => {
    const { syncer, b } = machine('the block list')
    expect(syncer.isBlocked(b.pub)).toBe(false)
  })

  it('an unpair still unpins and untrusts when the block cannot be written', () => {
    const { syncer, peers, trusted, b } = machine('the block list')
    expect(() => syncer.unpaired(b.pub)).toThrow(Sx.StateFileUnreadable)
    expect(peers.get(b.machineId)).toBeNull()
    expect(trusted.has(b.pub)).toBe(false)
  })
})

describe('GroupSyncer — on the real store, with a file torn', () => {
  type Torn = 'group.json' | 'group-blocked.json'
  const E2E = (): string => join(process.env.ADAPTER_DATA_DIR as string, 'e2e')
  const TORN: Record<Torn, string> = { 'group.json': '{"members":[{"pub":"', 'group-blocked.json': '["' }
  const tear = (name: Torn): void => {
    mkdirSync(E2E(), { recursive: true, mode: 0o700 })
    writeFileSync(join(E2E(), name), TORN[name], { mode: 0o600 })
  }
  const bytes = (name: Torn): string => readFileSync(join(E2E(), name), 'utf8')
  const key = (): string => C.b64e(C.newIdentity().pub)

  beforeEach(() => {
    rmSync(E2E(), { recursive: true, force: true })
    // The reader's retry waits are recorded, not slept; its own line is secureState.spec.ts's.
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })

  /** Machine A on the real TrustGroupStore, pinning and trusting machine B, which the roster holds. */
  function machine() {
    const self = { pub: key(), kind: 'machine' as const, label: 'a', machineId: 'a'.repeat(32), at: S.SELF_STAMP }
    const b = { pub: key(), kind: 'machine' as const, label: 'b', machineId: 'b'.repeat(32), at: 10 }
    const store = new G.TrustGroupStore()
    store.add(b, self.pub)
    const peers = new MemPeers()
    peers.pin(b.machineId, b.pub, b.label)
    const trusted = new Set([b.pub])
    const asked: string[] = []
    const log = vi.fn()
    const syncer = new S.GroupSyncer({
      store,
      peers: peers as unknown as import('./machinePeers.js').MachinePeerStore,
      self: () => self,
      trust: (peer) => { trusted.add(peer.pub) },
      untrust: (pub) => { trusted.delete(pub) },
      paired: () => [],
      request: async (machineId) => { asked.push(machineId); return null },
      log,
    })
    return { syncer, store, peers, trusted, b, asked, log }
  }

  // start() ran synchronously in the service socket's listener: a throw there ended the gateway, which then crash-looped.
  it.each<Torn>(['group.json', 'group-blocked.json'])('start() with %s torn still applies the roster and syncs on schedule', async (name) => {
    vi.useFakeTimers()
    const { syncer, asked } = machine()
    tear(name)
    expect(() => syncer.start()).not.toThrow()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(asked).toEqual(['b'.repeat(32)])
    expect(bytes(name)).toBe(TORN[name])
    syncer.stop()
  })

  it('start() says it could not add the earlier links to a roster it cannot read', () => {
    const { syncer, log } = machine()
    tear('group.json')
    syncer.start()
    syncer.stop()
    expect(log).toHaveBeenCalledWith('[group] the links made before the group are not added to it: StateFileUnreadable')
  })

  // `harness devices remove` and `harness group remove` failed here, before the key was untrusted or taken out of the log.
  it('a member removed while the roster cannot be read is still unpinned and untrusted here', () => {
    const { syncer, peers, trusted, b, log } = machine()
    tear('group.json')
    expect(() => syncer.remove(b.pub)).not.toThrow()
    expect(peers.get(b.machineId)).toBeNull()
    expect(trusted.has(b.pub)).toBe(false)
    expect(log).toHaveBeenCalledWith(`[group] ${b.pub.slice(0, 8)} is removed here, but the group is not told: StateFileUnreadable`)
    expect(bytes('group.json')).toBe(TORN['group.json'])
  })

  it('a member removed while the block list cannot be read is unpinned, untrusted and removed from the group', () => {
    const { syncer, store, peers, trusted, b } = machine()
    tear('group-blocked.json')
    expect(syncer.remove(b.pub)).toBe(true)
    expect(peers.get(b.machineId)).toBeNull()
    expect(trusted.has(b.pub)).toBe(false)
    expect(store.read().removed.map((t) => t.pub)).toEqual([b.pub])
    expect(bytes('group-blocked.json')).toBe(TORN['group-blocked.json'])
  })

  it('a roster that removes a member while the block list cannot be read forgets it, and trusts nobody new', () => {
    const { syncer, peers, trusted, b, log } = machine()
    const n = { pub: key(), kind: 'machine' as const, label: 'n', machineId: 'c'.repeat(32), at: 20 }
    tear('group-blocked.json')
    syncer.handle(key(), { members: [n], removed: [{ pub: b.pub, at: 30 }] })
    expect(peers.get(b.machineId)).toBeNull()
    expect(trusted.has(b.pub)).toBe(false)
    expect(peers.get(n.machineId)).toBeNull()
    expect(trusted.has(n.pub)).toBe(false)
    expect(log).toHaveBeenCalledWith('[group] the block list cannot be read: nobody new is pinned or trusted')
  })

  it('a key the device log holds is not trusted while the roster cannot be read, and nothing throws', () => {
    const { syncer, trusted, log } = machine()
    const n = key()
    tear('group.json')
    expect(() => syncer.adoptFromLog([{ pub: n, kind: 'machine', machineId: 'c'.repeat(32), label: 'n', addedAt: 20 }])).not.toThrow()
    expect(trusted.has(n)).toBe(false)
    expect(log).toHaveBeenCalledWith('[group] the device log\'s keys are not trusted here: StateFileUnreadable')
  })

  // Every round and every sync applies the roster: the line said each time filled the log while the file stayed broken.
  it('says once that the block list cannot be read, and again only after it could be', () => {
    const { syncer, log } = machine()
    const said = (): number => log.mock.calls.filter(([line]) => line === '[group] the block list cannot be read: nobody new is pinned or trusted').length
    tear('group-blocked.json')
    syncer.resume()
    syncer.resume()
    expect(said()).toBe(1)
    writeFileSync(join(E2E(), 'group-blocked.json'), '[]')
    syncer.resume()
    tear('group-blocked.json')
    syncer.resume()
    expect(said()).toBe(2)
  })
})

describe('relayRequester', () => {
  it('resolves with the matching _result and detaches; null on timeout', async () => {
    let detached = 0
    let sink: import('../../backendSocket.js').LocalClientSink | null = null
    const pool = {
      acquireIsolated: async (_m: string, _e: string, _sel: Frame, s: import('../../backendSocket.js').LocalClientSink) => {
        sink = s
        return {
          send: async (frame: Frame) => {
            const rid = (frame.payload as Record<string, unknown>).requestId
            setTimeout(() => {
              sink!.sendFrame({ type: 'group_sync_result', payload: { requestId: 'other' } })
              sink!.sendFrame({ type: 'group_sync_result', payload: { requestId: rid, ok: 1 } })
            }, 1)
          },
          sendBinary: async () => {},
          detach: () => { detached++ },
        }
      },
    }
    const request = S.relayRequester(pool, () => 'prod')
    const reply = await request('m', { type: 'group_sync', payload: { requestId: 'r1' } }, 1_000)
    expect(reply?.payload).toEqual({ requestId: 'r1', ok: 1 })
    expect(detached).toBe(1)

    const silent = S.relayRequester({ acquireIsolated: async () => ({ send: async () => {}, sendBinary: async () => {}, detach: () => { detached++ } }) }, () => 'prod')
    expect(await silent('m', { type: 'group_sync', payload: { requestId: 'r2' } }, 20)).toBeNull()
    expect(detached).toBe(2)
  })

  it('a removal that arrives through the group is handed on (so the device key log hears of it)', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b, c] = [f.add('a'), f.add('b'), f.add('c')]
    f.link(a, b)
    f.link(a, c)
    await a.syncer.syncAll()
    const dropped: string[] = []
    b.syncer.onDropped = (pub) => dropped.push(pub)
    a.syncer.remove(c.pub)
    await a.syncer.syncWith(b.machineId!)
    expect(dropped).toEqual([c.pub])
    for (const n of f.nodes) n.syncer.stop()
  })
})

describe('which device a removal came from', () => {
  /** a, b and c in one group; what b's `onDropped` was handed. */
  const three = async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b, c] = [f.add('a'), f.add('b'), f.add('c')]
    f.link(a, b)
    f.link(a, c)
    await a.syncer.syncAll()
    const dropped: Array<[string, string | undefined]> = []
    b.syncer.onDropped = (pub, teller) => dropped.push([pub, teller])
    return { f, a, b, c, dropped, done: () => { for (const n of f.nodes) n.syncer.stop() } }
  }

  it('is the device whose session told it, whether that one dialed or was dialed, and the key is dropped in the same call', async () => {
    for (const dialer of ['a', 'b'] as const) {
      const { a, b, c, dropped, done } = await three()
      a.syncer.remove(c.pub)
      expect(b.trusted.has(c.pub)).toBe(true)
      if (dialer === 'a') await a.syncer.syncWith(b.machineId!)
      else await b.syncer.syncWith(a.machineId!)
      expect(dropped).toEqual([[c.pub, a.pub]])
      expect(b.syncer.teller(c.pub)).toBe(a.pub)
      expect(b.trusted.has(c.pub)).toBe(false)
      expect(b.peers.get(c.machineId!)).toBeNull()
      done()
    }
  })

  it('is no other device for a removal made here', async () => {
    const { b, c, dropped, done } = await three()
    b.syncer.remove(c.pub)
    expect(dropped).toEqual([[c.pub, undefined]])
    expect(b.syncer.teller(c.pub)).toBeUndefined()
    done()
  })

  it('is never a name in the message: not sent, and not taken when a peer sends one', async () => {
    const { a, b, c, dropped, done } = await three()
    a.syncer.remove(c.pub)
    await a.syncer.syncWith(b.machineId!)
    const answer = b.syncer.handle(a.pub, { members: [], removed: [] })
    expect(answer.removed).toEqual([{ pub: c.pub, at: expect.any(Number) }])
    const handle = vi.spyOn(a.syncer, 'handle')
    await b.syncer.syncWith(a.machineId!)
    expect(handle.mock.calls[0][1].removed).toEqual([{ pub: c.pub, at: expect.any(Number) }])
    // A peer that names another device as the one that asked.
    const [d] = [C.b64e(C.newIdentity().pub)]
    b.syncer.handle(a.pub, { members: [{ pub: d, kind: 'viewer', label: 'd', at: 5 }], removed: [] })
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: d, at: 6, teller: c.pub }] })
    expect(dropped.at(-1)).toEqual([d, a.pub])
    done()
  })

  it('stays the first one once the key is out: the log dropping it here, or another device telling it again', async () => {
    const { a, b, c, done } = await three()
    a.syncer.remove(c.pub)
    await a.syncer.syncWith(b.machineId!)
    b.syncer.remove(c.pub)
    expect(b.syncer.teller(c.pub)).toBe(a.pub)
    const other = C.b64e(C.newIdentity().pub)
    b.syncer.handle(other, { members: [], removed: [{ pub: c.pub, at: 9_000 }] })
    expect(b.syncer.teller(c.pub)).toBe(a.pub)
    done()
  })

  it('goes when the key is linked again and then removed here', async () => {
    const { f, a, b, c, dropped, done } = await three()
    a.syncer.remove(c.pub)
    await a.syncer.syncWith(b.machineId!)
    f.link(c, b)
    b.syncer.remove(c.pub)
    expect(dropped.at(-1)).toEqual([c.pub, undefined])
    expect(b.syncer.teller(c.pub)).toBeUndefined()
    done()
  })

  it('is handed on however many other removals come with it', async () => {
    const { a, b, c, dropped, done } = await three()
    const others = Array.from({ length: 256 }, () => ({ pub: C.b64e(C.newIdentity().pub), at: 3_600_000 }))
    b.syncer.handle(a.pub, { members: [], removed: others })
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 9_000 }] })
    expect(dropped).toEqual([[c.pub, a.pub]])
    done()
  })

  it('is kept when the key is dropped again on the way to the log, its removal pushed out of the list meanwhile', async () => {
    const { a, b, c, done } = await three()
    const others = Array.from({ length: 256 }, () => ({ pub: C.b64e(C.newIdentity().pub), at: 3_600_000 }))
    b.syncer.handle(a.pub, { members: [], removed: others })
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 9_000 }] })
    expect(b.syncer.tombstoned(c.pub)).toBe(false)
    // The log's own drop: the clock is past the others by then.
    vi.spyOn(b.syncer as unknown as { now: () => number }, 'now').mockReturnValue(7_200_000)
    b.syncer.remove(c.pub, a.pub)
    expect(b.syncer.tombstoned(c.pub)).toBe(true)
    expect(b.syncer.teller(c.pub)).toBe(a.pub)
    done()
  })

  it('is no other device when it was made here first and a peer tells it after', async () => {
    const { a, b, c, done } = await three()
    b.syncer.remove(c.pub)
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 9_000 }] })
    expect(b.syncer.teller(c.pub)).toBeUndefined()
    done()
  })
})
