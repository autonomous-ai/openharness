import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'
import { MachineKeys, type FormerKey } from './machineKeys.js'
import vectors from './machineKeys.vectors.json' with { type: 'json' }

// ADAPTER_DATA_DIR must be set before config/env.js loads (see manager.test.ts). Every store here is
// in memory anyway — several "machines" share this one process.
type Frame = Record<string, unknown>
let C: typeof import('./core.js')
let G: typeof import('./trustGroup.js')
let S: typeof import('./groupSyncer.js')
let P: typeof import('./machinePeers.js')
let Sx: typeof import('../secureState.js')

beforeAll(async () => {
  process.env.ADAPTER_DATA_DIR = mkdtempSync(join(tmpdir(), 'e2ee-groupsync-'))
  C = await import('./core.js')
  G = await import('./trustGroup.js')
  S = await import('./groupSyncer.js')
  P = await import('./machinePeers.js')
  Sx = await import('../secureState.js')
})

afterEach(() => { vi.useRealTimers() })

interface Pin { machineId: string; pub: string; label: string; linkedAt: number; shared?: true; byPerson?: true }
class MemPeers {
  pins = new Map<string, Pin>()
  get(id: string): Pin | null { return this.pins.get(id) ?? null }
  pin(machineId: string, pub: string, label: string, at = 1, shared = false): void {
    const had = this.pins.get(machineId)
    if (had?.byPerson && had.pub !== pub) this.former.set(machineId, { pub: had.pub, letGo: false })
    this.pins.set(machineId, { machineId, pub, label, linkedAt: at, ...(shared ? { shared: true as const } : { byPerson: true as const }) })
  }
  former = new Map<string, FormerKey>()
  keys(byPerson: Iterable<string> = []): MachineKeys {
    return new MachineKeys(new Map([...this.pins].map(([id, p]) => [id, p.pub])), new Map(this.former),
      new Set([...byPerson, ...[...this.pins.values()].filter((p) => p.byPerson).map((p) => p.pub)]))
  }
  adopt(id: string, pub: string, label: string, at?: number, fromLog = false): boolean {
    if (!this.keys().takes(id, pub, fromLog)) return false
    if (this.pins.get(id)?.pub === pub) return true
    if (this.goneIds.has(id)) this.former.set(id, { pub, letGo: false })
    else this.pins.set(id, { machineId: id, pub, label, linkedAt: at ?? 1, ...(this.former.get(id)?.pub === pub && this.former.get(id)?.byPerson ? { byPerson: true as const, linkedAt: this.former.get(id)!.linkedAt ?? at ?? 1 } : {}) })
    return true
  }
  takenOut(pub: string): void { for (const [id, f] of this.former) if (f.pub === pub) this.former.set(id, { pub, letGo: f.letGo }) }
  letGo(id: string, former: FormerKey): boolean { this.former.set(id, former); return this.pins.delete(id) }
  unlink(id: string): boolean {
    const held = this.pins.get(id)
    return !!held && this.letGo(id, { pub: held.pub, letGo: false, ...(held.byPerson ? { byPerson: true as const, linkedAt: held.linkedAt } : {}) })
  }
  list(): Array<Pin & { fingerprint: string }> { return [...this.pins.values()].map((p) => ({ ...p, fingerprint: 'fp' })) }
  goneIds = new Set<string>()
  gone(): Set<string> { return new Set(this.goneIds) }
  markGone(id: string): void { this.unlink(id); this.goneIds.add(id) }
  restore(listed: Iterable<string>): boolean { let any = false; for (const id of listed) any = this.goneIds.delete(id) || any; return any }
}

interface Node {
  name: string
  pub: string
  machineId: string | null
  peers: MemPeers
  trusted: Map<string, { kind?: string; machineId?: string; shared?: boolean; byPerson?: boolean; linkedAt?: number; pairedAt?: number }>
  syncer: InstanceType<typeof S.GroupSyncer>
  online: boolean
  /** What `ready` answers: the device key log is this sign-in's. */
  ready: boolean
  droppedSessions: string[]
  /** The machines the account's list last said were online; none: not known. */
  listedOnline?: Set<string>
  /** The machines this one sent a request to. */
  asked: string[]
  /** The keys the signed log names. */
  named: Set<string>
  said: string[]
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
      named: new Set(),
      said: [],
    } as unknown as Node
    node.syncer = new S.GroupSyncer({
      store: memStore,
      peers: node.peers as unknown as import('./machinePeers.js').MachinePeerStore,
      self: () => ({ pub: node.pub, kind: machine ? 'machine' : 'viewer', label: name, at: S.SELF_STAMP, ...(node.machineId ? { machineId: node.machineId } : {}) }),
      trust: (p, at = 1) => { const had = node.trusted.get(p.pub); node.trusted.set(p.pub, { ...had, ...(had && !had.kind && !had.shared ? { byPerson: true } : {}), kind: p.kind, machineId: p.machineId, linkedAt: Math.max(had?.linkedAt ?? 0, at) }) },
      untrust: (p) => { node.trusted.delete(p) },
      paired: () => [...node.trusted].map(([identityPub, t]) => ({ identityPub, label: 'x', pairedAt: t.pairedAt ?? (t.linkedAt ? 9_000_000 : 1), role: 'web' as const, ...(t.linkedAt ? { linkedAt: t.linkedAt } : {}), ...(t.kind ? { kind: t.kind as 'machine' } : {}), ...(t.machineId ? { machineId: t.machineId } : {}), ...(t.shared ? { shared: true as const } : {}), ...(t.byPerson ? { byPerson: true as const } : {}) })),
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
      dropKey: (pub) => { node.droppedSessions.push(pub) },
      ready: () => node.ready,
      named: () => node.named,
      listed: () => new Map(),
      log: (line) => { node.said.push(line) },
      reachable: () => node.listedOnline ?? null,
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
  it('a link made while the last exchange is under way reaches the other computer right after it', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    f.link(a, b)
    await vi.advanceTimersByTimeAsync(5_000)
    const pub = C.b64e(C.newIdentity().pub)
    const request = a.syncer['deps'].request
    let sent = 0
    a.syncer['deps'].request = async (...asked) => {
      const answer = await request(...asked)
      if (!sent++) {
        a.syncer.linked({ pub, kind: 'viewer', label: 'phone' })
        await new Promise((r) => setTimeout(r, 1_000))
      }
      return answer
    }
    void a.syncer.syncWith(b.machineId!)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(b.trusted.has(pub)).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent).toBe(2)
    a.syncer.stop(); b.syncer.stop()
  })

  it('asks a machine last listed offline only when told to ask everyone: the list may be old', async () => {
    vi.useFakeTimers()
    const f = fleet()
    const [a, b] = [f.add('a'), f.add('b')]
    f.link(a, b)
    a.listedOnline = new Set()
    a.asked.length = 0
    await a.syncer.syncAll()
    expect(a.asked).toEqual([])
    await a.syncer.syncAll(true)
    expect(a.asked).toEqual([b.machineId])
    a.syncer.stop(); b.syncer.stop()
    vi.useRealTimers()
  })

  describe('a full list', () => {
    const X = 'c'.repeat(32)
    const key = (n: number) => { const k = Buffer.alloc(32, 7); k.writeUInt32BE(n); return k.toString('base64') }
    const box = (n: number) => ({ pub: key(n), kind: 'machine' as const, label: 'box', machineId: n.toString(16).padStart(32, '0'), at: 1_000 + n })
    const one = { pub: key(9_000), kind: 'machine' as const, label: 'one', machineId: X }
    const full = (byPerson: boolean) => {
      const f = fleet()
      const [a, b] = [f.add('a'), f.add('b')]
      f.link(b, a)
      const boxes = Array.from({ length: 255 }, (_, i) => box(i + 1))
      if (byPerson) for (const m of boxes) a.syncer.linked(m)
      else a.syncer.handle(b.pub, { members: boxes, removed: [] })
      expect(a.syncer.roster().members).toHaveLength(256)
      return { ...f, a, b, boxes, has: (pub: string) => [a.syncer.roster().members.some((m) => m.pub === pub), a.trusted.has(pub)], stop: () => { a.syncer.stop(); b.syncer.stop() } }
    }
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })

    it('takes no more from a member', () => {
      const t = full(false)
      t.a.syncer.handle(t.b.pub, { members: [{ ...one, at: 1_900 }], removed: [] })
      expect(t.has(one.pub)).toEqual([false, false])
      expect(t.a.peers.get(X)).toBeNull()
      t.stop()
    })

    it.each([['the log names', false], ['the person links', true]])('takes one %s for the oldest a member brought, which stays linked', (_name, linked) => {
      const t = full(false)
      t.a.named = new Set(linked ? [t.boxes[0].pub] : [t.boxes[0].pub, one.pub])
      if (linked) t.a.syncer.linked(one)
      else t.a.syncer.adoptFromLog([{ ...one, addedAt: 1 }])
      expect(t.has(one.pub)).toEqual([true, true])
      expect(t.has(t.b.pub)).toEqual([true, true]) // the person linked it
      expect(t.has(t.boxes[0].pub)).toEqual([true, true])
      expect(t.has(t.boxes[1].pub)).toEqual([false, true])
      expect(t.a.peers.get(t.boxes[1].machineId)?.pub).toBe(t.boxes[1].pub)
      // It takes no place back: not here, nor from a member.
      t.a.syncer.handle(t.b.pub, { members: [t.boxes[1]], removed: [] })
      expect(t.has(t.boxes[1].pub)).toEqual([false, true])
      expect(t.has(one.pub)).toEqual([true, true])
      t.stop()
    })

    it('of ones the log names gives the oldest one’s place to the person’s link, for good; that one stays linked', () => {
      const t = full(false)
      t.a.named = new Set(t.boxes.map((m) => m.pub))
      t.a.syncer.linked(one)
      expect(t.has(one.pub)).toEqual([true, true])
      expect(t.has(t.boxes[0].pub)).toEqual([false, true])
      expect(t.a.syncer.tombstoned(t.boxes[0].pub)).toBe(false)
      t.a.syncer.adoptFromLog(t.boxes.map((m) => ({ ...m, addedAt: m.at })))
      expect(t.has(one.pub)).toEqual([true, true])
      expect(t.has(t.boxes[0].pub)).toEqual([false, true])
      expect(t.has(t.boxes[1].pub)).toEqual([true, true])
      t.stop()
    })

    it('one without a place on it goes like any other when a member takes it out, or this computer does', () => {
      const t = full(false)
      t.a.named = new Set([one.pub])
      t.a.syncer.adoptFromLog([{ ...one, addedAt: 1 }])
      const [out, other] = t.boxes
      expect(t.has(out.pub)).toEqual([false, true])
      const dropped = vi.fn()
      t.a.syncer.onDropped = dropped
      // Told of an older removal by one that has it in.
      t.a.syncer.handle(t.b.pub, { members: [out], removed: [{ pub: out.pub, at: out.at - 1 }] })
      expect(t.has(out.pub)).toEqual([false, true])
      t.a.syncer.handle(t.b.pub, { members: [], removed: [{ pub: out.pub, at: 9_000 }] })
      expect(t.has(out.pub)).toEqual([false, false])
      expect(t.a.peers.get(out.machineId)).toBeNull()
      expect(dropped.mock.calls).toEqual([[out.pub, t.b.pub]])
      t.a.syncer.handle(t.b.pub, { members: [], removed: [{ pub: out.pub, at: 9_000 }] })
      expect(dropped).toHaveBeenCalledOnce()
      t.a.syncer.remove(other.pub)
      expect(t.has(other.pub)).toEqual([false, false])
      t.stop()
    })

    it('one without a place on it goes by its last link, wherever that was made and whenever this computer heard of it', () => {
      const t = full(false)
      t.a.named = new Set([one.pub])
      t.a.syncer.adoptFromLog([{ ...one, addedAt: 1 }])
      const out = t.boxes[0]
      expect(t.has(out.pub)).toEqual([false, true])
      const dropped = vi.fn()
      t.a.syncer.onDropped = dropped
      // Linked again elsewhere; taken out and linked again elsewhere, told at once, it is out until the person says.
      t.a.syncer.handle(t.b.pub, { members: [{ ...out, at: 6_000 }], removed: [{ pub: out.pub, at: 5_000, again: 6_000 }] })
      expect(t.has(out.pub)).toEqual([false, false])
      expect(t.a.syncer.toldAgain()).toEqual(new Set([out.pub]))
      expect(dropped).not.toHaveBeenCalled()
      expect(t.a.syncer.takeBack({ ...out, machineId: out.machineId! })).toBe(true)
      expect(t.has(out.pub)).toEqual([true, true])
      const later = t.boxes[2]
      t.a.syncer['deps'].store.leave(new Set([later.pub]))
      t.a.syncer.handle(t.b.pub, { members: [{ ...later, at: 6_000 }], removed: [] })
      t.a.syncer['deps'].store.leave(new Set([later.pub]))
      t.a.syncer.handle(t.b.pub, { members: [], removed: [{ pub: later.pub, at: 5_000, again: 6_000 }] })
      expect(t.has(later.pub)).toEqual([false, false])
      expect(dropped).not.toHaveBeenCalled()
      const third = t.boxes[3]
      t.a.syncer['deps'].store.leave(new Set([third.pub]))
      t.a.syncer.handle(t.b.pub, { members: [], removed: [{ pub: third.pub, at: 7_000 }] })
      expect(t.has(third.pub)).toEqual([false, false])
      expect(dropped).toHaveBeenCalledOnce()

      // Removed here, it is not back by the link it had, stamped ahead of the clock as that was.
      const next = t.boxes[1]
      t.a.syncer.handle(t.b.pub, { members: [{ ...next, at: 50_000 }], removed: [] })
      t.a.syncer['deps'].store.leave(new Set([next.pub]))
      t.a.syncer.remove(next.pub)
      t.a.syncer.handle(t.b.pub, { members: [{ ...next, at: 50_000 }], removed: [] })
      expect(t.has(next.pub)).toEqual([false, false])
      t.stop()
    })

    it('one without a place on it comes back to it with the stamp of its last link', () => {
      const t = full(false)
      t.a.syncer.linked({ pub: one.pub, kind: 'viewer', label: 'phone' })
      const at = t.a.trusted.get(one.pub)!.linkedAt!
      t.a.syncer['deps'].store.leave(new Set([one.pub]))
      t.a.syncer.start()
      expect(t.a.syncer.roster().members.find((m) => m.pub === one.pub)?.at).toBe(at)
      t.stop()
    })

    it.each([['a guest’s, with room on it', true, false], ['a guest’s, when it is full', true, true],
      ['one it may dial, with room on it', false, false], ['one it may dial, when it is full', false, true]])('one of another account stays that, whatever a member calls it: %s', (_name, guest, isFull) => {
      const t = full(false)
      if (!isFull) t.a.syncer['deps'].store.leave(new Set(t.boxes.slice(0, 9).map((m) => m.pub)))
      if (guest) t.a.trusted.set(one.pub, { kind: 'machine', machineId: X, shared: true })
      else t.a.peers.pin(X, one.pub, 'one', 1, true)
      const before = [t.a.trusted.get(one.pub), t.a.peers.get(X)]
      t.a.syncer.handle(t.b.pub, { members: [{ ...one, at: 60_000 }], removed: [] })
      expect([t.a.trusted.get(one.pub), t.a.peers.get(X)]).toEqual(before)
      expect(t.a.syncer.roster().members.some((m) => m.pub === one.pub)).toBe(false)
      t.stop()
    })

    it('one without a place on it is taken out though another’s pairing cannot be written', () => {
      const t = full(false)
      const two = { ...box(2_000), at: 1 }
      t.a.named = new Set([one.pub, two.pub])
      t.a.syncer.adoptFromLog([{ ...one, addedAt: 1 }, { ...two, addedAt: 1 }])
      const [out, gone] = [t.boxes[0], t.boxes[1]]
      expect([t.has(out.pub), t.has(gone.pub)]).toEqual([[false, true], [false, true]])
      const { trust } = t.a.syncer['deps']
      t.a.syncer['deps'].trust = (p, at) => { if (p.pub === out.pub) throw new Error('disk full'); trust(p, at) }
      t.a.syncer.handle(t.b.pub, { members: [{ ...out, at: 3 }], removed: [{ pub: gone.pub, at: 9_000 }] })
      expect(t.has(gone.pub)).toEqual([false, false])
      t.stop()
    })

    it('a phone without a place on it is still a phone', () => {
      const t = full(false)
      t.a.syncer.linked({ pub: one.pub, kind: 'viewer', label: 'phone' })
      t.a.syncer['deps'].store.leave(new Set([one.pub]))
      t.a.syncer.handle(t.b.pub, { members: [{ ...one, at: 60_000 }], removed: [] })
      expect(t.a.peers.get(X)).toBeNull()
      expect(t.a.trusted.get(one.pub)?.kind).toBe('viewer')
      t.stop()
    })

    it('of the person’s own links gives none of them up, and says so', () => {
      const t = full(true)
      t.a.named = new Set([one.pub])
      t.a.syncer.adoptFromLog([{ ...one, addedAt: 1 }])
      expect(t.has(one.pub)).toEqual([false, false])
      expect(t.a.peers.get(X)).toBeNull()
      t.a.syncer.adoptFromLog([{ ...one, addedAt: 1 }])
      expect(t.a.said.filter((line) => line.includes('no room'))).toEqual(['[group] no room for 1 of the device log\'s keys: 256 are kept'])
      t.stop()
    })

    it('of the person’s own links, told of one and of its removal that is over, keeps no removal of it and asks for none', () => {
      const t = full(true)
      const dropped = vi.fn()
      t.a.syncer.onDropped = dropped
      t.a.syncer.handle(t.b.pub, { members: [{ ...one, at: 6_000 }], removed: [{ pub: one.pub, at: 5_000 }] })
      expect(t.has(one.pub)).toEqual([false, false])
      expect(t.a.syncer.tombstoned(one.pub)).toBe(false)
      expect(dropped).not.toHaveBeenCalled()
      t.stop()
    })

    it('has no more room for devices told with a removal that is over than for others: the ones the log names stay', () => {
      const t = full(false)
      const listed = t.boxes.slice(0, 5)
      t.a.named = new Set([...listed.map((m) => m.pub), one.pub])
      const made = Array.from({ length: 255 }, (_, i) => ({ ...box(i + 5_000), at: 50_000 }))
      t.a.syncer.handle(t.b.pub, { members: made, removed: made.map((m) => ({ pub: m.pub, at: 10 })) })
      expect(listed.map((m) => t.has(m.pub)[0])).toEqual(listed.map(() => true))
      t.a.syncer.adoptFromLog([{ ...one, addedAt: 1 }])
      expect(t.has(one.pub)).toEqual([true, true])
      t.stop()
    })

    it('of the person’s own links has no place for one that is said to be theirs: it waits as new, and is not asked for as removed', () => {
      const t = full(true)
      const gone = { pub: one.pub, at: 5_000, again: 6_000 }
      t.a.syncer.handle(t.b.pub, { members: [{ ...one, at: 6_000 }], removed: [gone] })
      expect(t.a.syncer.takeBack(one)).toBe(false)
      expect(t.a.syncer.toldAgain()).toEqual(new Set([one.pub]))
      expect(t.has(one.pub)).toEqual([false, false])
      t.a.syncer['deps'].store.leave(new Set([t.boxes[0].pub]))
      expect(t.a.syncer.takeBack(one)).toBe(true)
      expect(t.has(one.pub)).toEqual([true, true])
      t.stop()
    })

    it('has a place for a phone the person links, for good', () => {
      const t = full(false)
      t.a.named = new Set(t.boxes.map((m) => m.pub))
      t.a.trusted.set(one.pub, { kind: 'viewer', byPerson: true }) // as the link pairs it
      t.a.syncer.linked({ pub: one.pub, kind: 'viewer', label: 'phone' })
      expect(t.has(one.pub)).toEqual([true, true])
      for (let n = 1; n <= 255; n++) t.a.syncer.linked(box(n + 1_000))
      expect(t.has(one.pub)).toEqual([true, true])
      expect(t.a.syncer.roster().members).toHaveLength(256)
      t.stop()
    })

    it('gives no place up while the computers’ keys cannot be read', () => {
      const t = full(false)
      const before = t.a.syncer.roster().members
      t.a.named = new Set([one.pub])
      vi.spyOn(t.a.peers, 'keys').mockImplementation(() => { throw new Sx.StateFileUnreadable('machinePeers.json', 'parse') })
      t.a.syncer.adoptFromLog([{ ...one, kind: 'viewer', machineId: '', addedAt: 1 }])
      expect(t.a.syncer.roster().members).toEqual(before)
      t.stop()
    })
  })

  describe('a computer known here', () => {
    const X = 'c'.repeat(32)
    const known = () => {
      const f = fleet()
      const [a, b] = [f.add('a'), f.add('b')]
      f.link(b, a)
      const [first, next, third] = [1, 2, 3].map((n) => Buffer.alloc(32, n).toString('base64'))
      a.peers.pin(X, first, 'box')
      a.syncer.linked({ pub: first, kind: 'machine', label: 'box', machineId: X })
      return { ...f, a, b, first, next, third, named: (pub: string) => ({ pub, kind: 'machine' as const, label: 'box', machineId: X, at: 1_000 }) }
    }
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })

    it('keeps its key whatever another computer names, asked or asking, and does not hand that on', async () => {
      const t = known()
      const said = t.b.syncer.handle(t.a.pub, {})
      const request = { ...said, members: [...(said.members as unknown[]), t.named(t.next)] }
      t.a.syncer.handle(t.b.pub, request)
      expect(t.a.peers.get(X)?.pub).toBe(t.first)
      expect(t.a.trusted.has(t.next)).toBe(false)
      expect(t.a.syncer.roster().members.map((m) => m.pub)).not.toContain(t.next)

      vi.spyOn(t.b.syncer, 'handle').mockReturnValue(request)
      await t.a.syncer.syncAll()
      expect(t.a.peers.get(X)?.pub).toBe(t.first)
      expect(t.a.trusted.has(t.next)).toBe(false)
      expect(t.a.syncer.roster().members.map((m) => m.pub)).not.toContain(t.next)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('keeps it when a member says it is that computer itself', () => {
      const t = known()
      t.a.syncer.handle(t.b.pub, { self: { ...t.named(t.b.pub) } })
      expect(t.a.peers.get(X)?.pub).toBe(t.first)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('is still known after a member brought and took out any number of others', () => {
      const t = known()
      const box = (n: number) => ({ pub: Buffer.alloc(32, `k${n}`).toString('base64'), kind: 'machine' as const, label: 'x', machineId: n.toString(16).padStart(32, '0'), at: 6_000 })
      t.a.syncer.handle(t.b.pub, { members: [], removed: [{ pub: t.first, at: 5_000 }] })
      const many = Array.from({ length: 200 }, (_, n) => box(n))
      t.a.syncer.handle(t.b.pub, { members: many, removed: [] })
      t.a.syncer.handle(t.b.pub, { members: [], removed: many.map((m) => ({ pub: m.pub, at: 7_000 })) })
      expect(t.a.peers.former.get(many[0].machineId)).toEqual({ pub: many[0].pub, letGo: false })
      expect(t.a.peers.former.get(X)).toEqual({ pub: t.first, letGo: false })
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('named by the device log, is kept as one of its own when a member takes it out', () => {
      const t = known()
      const Y = 'd'.repeat(32)
      t.a.syncer.handle(t.b.pub, { members: [{ ...t.named(t.third), machineId: Y }], removed: [] })
      t.a.named = new Set([t.third])
      t.a.syncer.handle(t.b.pub, { members: [], removed: [{ pub: t.third, at: 5_000 }] })
      expect(t.a.peers.former.get(Y)).toEqual({ pub: t.third, letGo: false })
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('let go just as this computer stopped, is out once it starts, and its next key is taken', () => {
      const t = known()
      t.a.peers.letGo(X, { pub: t.first, letGo: true })
      t.a.syncer.start()
      expect(t.a.trusted.has(t.first)).toBe(false)
      expect(t.a.syncer.roster().members.map((m) => m.pub)).toEqual([t.b.pub])
      expect(t.a.syncer.roster().removed).toEqual([])
      t.a.syncer.adoptFromLog([{ pub: t.next, kind: 'machine', machineId: X, label: 'box', addedAt: 1 }])
      expect(t.a.peers.get(X)?.pub).toBe(t.next)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('is still known once a member took it out: the next key named for it waits for the link', () => {
      const t = known()
      t.a.syncer.handle(t.b.pub, { members: [], removed: [{ pub: t.first, at: 5_000 }] })
      expect(t.a.peers.get(X)).toBeNull()
      t.a.syncer.handle(t.b.pub, { members: [{ ...t.named(t.next), at: 6_000 }], removed: [] })
      t.a.syncer.adoptFromLog([{ pub: t.next, kind: 'machine', machineId: X, label: 'box', addedAt: 1 }])
      expect(t.a.peers.get(X)).toBeNull()
      expect(t.a.trusted.has(t.next)).toBe(false)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('takes the next key the log names once it was let go, and no other after it; a member cannot name it', () => {
      const t = known()
      t.a.droppedSessions.length = 0
      t.a.syncer.letGo(new Map([[X, { pub: t.first, letGo: true }]]))
      expect(t.a.droppedSessions).toEqual([X])
      t.a.syncer.remove(t.first)
      t.a.syncer.handle(t.b.pub, { members: [t.named(t.next)], removed: [] })
      expect(t.a.peers.get(X)).toBeNull()
      t.a.syncer.adoptFromLog([{ pub: t.next, kind: 'machine', machineId: X, label: 'box', addedAt: 1 }])
      expect(t.a.peers.get(X)?.pub).toBe(t.next)
      expect(t.a.trusted.has(t.next)).toBe(true)
      t.a.syncer.adoptFromLog([{ pub: t.third, kind: 'machine', machineId: X, label: 'box', addedAt: 1 }])
      expect(t.a.peers.get(X)?.pub).toBe(t.next)
      expect(t.a.trusted.has(t.third)).toBe(false)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('set up again while its machine was deleted, comes back with the key the log names, and no other after it', () => {
      const t = known()
      t.a.syncer.letGo(new Map([[X, { pub: t.first, letGo: true }]]))
      t.a.peers.markGone(X)
      t.a.syncer.adoptFromLog([{ pub: t.next, kind: 'machine', machineId: X, label: 'box', addedAt: 1 }])
      expect(t.a.peers.get(X)).toBeNull()
      t.a.peers.restore([X])
      t.a.syncer.resume()
      expect(t.a.peers.get(X)?.pub).toBe(t.next)
      expect(t.a.trusted.has(t.next)).toBe(true)
      t.a.peers.unlink(X)
      t.a.syncer.adoptFromLog([{ pub: t.third, kind: 'machine', machineId: X, label: 'box', addedAt: 1 }])
      expect(t.a.peers.get(X)).toBeNull()
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('linked again after a removal stamped ahead of the clock here, stays', () => {
      const t = known()
      const removed = [{ pub: t.first, at: 50_000_000 }]
      t.a.syncer.handle(t.b.pub, { members: [], removed })
      expect(t.a.peers.get(X)).toBeNull()
      t.a.syncer.linked({ pub: t.first, kind: 'machine', label: 'box', machineId: X })
      t.a.syncer.handle(t.b.pub, { members: [], removed })
      t.a.syncer.start()
      expect(t.a.peers.get(X)?.pub).toBe(t.first)
      expect(t.a.syncer.roster().members.map((m) => m.pub)).toContain(t.first)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('linked with another key, is not let in by the one before under another kind', () => {
      const t = known()
      t.a.syncer.linked({ pub: t.next, kind: 'machine', label: 'box', machineId: X })
      t.a.syncer.handle(t.b.pub, { members: [{ pub: t.first, kind: 'viewer', label: 'phone', at: 60_000 }], removed: [] })
      expect(t.a.trusted.has(t.first)).toBe(false)
      t.a.syncer.linked({ pub: t.first, kind: 'machine', label: 'box', machineId: X }) // the person's link lets it in again
      expect(t.a.trusted.has(t.next)).toBe(false)
      expect(t.a.peers.get(X)?.pub).toBe(t.first)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('and a phone keep what they are, whatever another member calls their key; only a computer itself says it has another id', () => {
      const t = known()
      const [Y, Z] = ['d'.repeat(32), 'e'.repeat(32)]
      const phone = Buffer.alloc(32, 9).toString('base64')
      t.a.syncer.linked({ pub: phone, kind: 'viewer', label: 'phone' })
      for (const pub of [phone, t.first]) t.a.syncer.handle(t.b.pub, { members: [{ pub, kind: 'machine', label: 'box', machineId: Y, at: 60_000 }], removed: [] })
      expect(t.a.peers.get(Y)).toBeNull()
      t.a.syncer.linked({ pub: t.third, kind: 'machine', label: 'new', machineId: Y })
      expect([phone, t.first].map((pub) => t.a.trusted.has(pub))).toEqual([true, true])
      expect(t.a.syncer.roster().members.map((m) => m.pub)).toEqual(expect.arrayContaining([phone, t.first, t.third]))

      t.a.syncer.handle(t.first, { self: { pub: t.first, kind: 'machine', label: 'box', machineId: Z, at: S.SELF_STAMP } })
      expect(t.a.peers.get(Z)?.pub).toBe(t.first)
      expect(t.a.trusted.get(t.first)?.machineId).toBe(Z)
      expect(t.a.syncer.roster().members.find((m) => m.pub === t.first)?.machineId).toBe(Z)
      // Another member that has not heard does not call it back to the one before.
      t.a.syncer.handle(t.b.pub, { members: [{ ...t.named(t.first), at: 80_000 }], removed: [] })
      expect(t.a.syncer.roster().members.find((m) => m.pub === t.first)?.machineId).toBe(Z)
      // Out, it is not back by its own word.
      t.a.syncer.remove(t.first)
      t.a.syncer.handle(t.first, { self: { pub: t.first, kind: 'machine', label: 'box', machineId: Z, at: S.SELF_STAMP } })
      expect(t.a.trusted.has(t.first)).toBe(false)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('is a phone’s once the person says that it is theirs, as the device log names it', () => {
      const t = known()
      t.a.syncer.letGo(new Map([[X, { pub: t.first, letGo: true }]]))
      t.a.syncer.remove(t.first, '')
      t.a.syncer.handle(t.b.pub, { members: [{ pub: t.first, kind: 'viewer', label: 'phone', at: 60_000 }], removed: [] })
      expect(t.a.trusted.has(t.first)).toBe(false)
      expect(t.a.syncer.takeBack({ pub: t.first, kind: 'viewer', machineId: '', label: 'phone' })).toBe(true)
      expect(t.a.trusted.get(t.first)).toMatchObject({ kind: 'viewer' })
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it.each([false, true])('held off for a while is the person’s still; taken out and back by “It’s mine” it is not (its pin gone before: %s)', (denied) => {
      const t = known()
      t.a.syncer.suspend([t.first])
      expect(t.a.peers.get(X)).toBeNull()
      t.a.syncer.resume()
      expect(t.a.peers.get(X)?.byPerson).toBe(true)
      if (denied) t.a.peers.unlink(X)
      t.a.syncer.remove(t.first)
      t.a.syncer.handle(t.b.pub, { members: [{ ...t.named(t.first), at: 60_000 }], removed: [] })
      expect(t.a.peers.get(X)).toBeNull()
      t.a.syncer.takeBack(t.named(t.first))
      expect(t.a.peers.get(X)).toMatchObject({ pub: t.first })
      expect(t.a.peers.get(X)).not.toHaveProperty('byPerson')
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('has the key of the person’s link, and its old sessions go', () => {
      const t = known()
      t.a.droppedSessions.length = 0
      t.a.syncer.linked({ pub: t.next, kind: 'machine', label: 'box', machineId: X })
      expect(t.a.peers.get(X)?.pub).toBe(t.next)
      expect(t.a.trusted.has(t.next)).toBe(true)
      expect(t.a.droppedSessions).toEqual([X])
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it.each([['by the daemon', false], ['by the command, which pins it first', true]])('linked again with another key %s, has that one alone: the other is not let in, handed on or taken back', (_name, pinnedFirst) => {
      const t = known()
      t.a.droppedSessions.length = 0
      if (pinnedFirst) t.a.peers.pin(X, t.next, 'box')
      t.a.trusted.set(t.third, { kind: 'machine', machineId: X }) // an older pairing, on no roster
      t.a.syncer.linked({ pub: t.next, kind: 'machine', label: 'box', machineId: X })
      const holds = () => [t.a.trusted.has(t.first), t.a.syncer.roster().members.some((m) => m.pub === t.first), t.a.trusted.has(t.next), t.a.peers.get(X)?.pub]
      expect(holds()).toEqual([false, false, true, t.next])
      expect(t.a.trusted.has(t.third)).toBe(false)
      expect(t.a.droppedSessions).toEqual([X])
      // Its going is this computer's alone: nobody else is told to remove it.
      expect(t.a.syncer.roster().removed).toEqual([])
      t.a.syncer.handle(t.b.pub, { members: [t.named(t.first)], removed: [] })
      expect(holds()).toEqual([false, false, true, t.next])
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('removed after its pin went, still loses its sessions', () => {
      const t = known()
      t.a.peers.unlink(X)
      t.a.droppedSessions.length = 0
      t.a.syncer.remove(t.first)
      expect(t.a.droppedSessions).toContain(t.first)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('taken out while this computer could not write it down, is out once it starts', () => {
      const t = known()
      t.a.syncer['deps'].store.merge({ members: [], removed: [{ pub: t.first, at: 9_000 }] }, t.a.pub)
      expect(t.a.peers.get(X)?.pub).toBe(t.first)
      t.a.syncer.start()
      expect(t.a.peers.get(X)).toBeNull()
      expect(t.a.trusted.has(t.first)).toBe(false)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('linked again while the daemon was off, has its new key alone once it starts', () => {
      const t = known()
      t.a.peers.pin(X, t.next, 'box')
      t.a.trusted.set(t.next, { kind: 'machine', machineId: X })
      t.a.syncer.start()
      expect(t.a.trusted.has(t.first)).toBe(false)
      expect(t.a.trusted.has(t.next)).toBe(true)
      expect(t.a.syncer.roster().members.map((m) => m.pub).sort()).toEqual([t.b.pub, t.next].sort())
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('a device linked under this computer’s own id is on no list', () => {
      const t = known()
      const before = t.a.syncer.roster()
      t.a.syncer.linked({ pub: t.next, kind: 'machine', label: 'box', machineId: t.a.machineId! })
      expect(t.a.syncer.roster()).toEqual(before)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('linked again, does not let the key it had in though the list cannot be written', () => {
      const t = known()
      vi.spyOn(t.a.syncer['deps'].store, 'leave').mockImplementation(() => { throw new Error('ENOSPC') })
      expect(() => t.a.syncer.linked({ pub: t.next, kind: 'machine', label: 'box', machineId: X })).toThrow('ENOSPC')
      expect(t.a.trusted.has(t.first)).toBe(false)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('brought by another device, leaves its other pairing as it is at the start', () => {
      const t = known()
      const Y = 'd'.repeat(32)
      t.a.syncer.handle(t.b.pub, { members: [{ ...t.named(t.third), machineId: Y }], removed: [] })
      t.a.trusted.set(t.next, { kind: 'machine', machineId: Y })
      t.a.syncer.start()
      expect(t.a.peers.get(Y)?.pub).toBe(t.third)
      expect(t.a.trusted.has(t.next)).toBe(true)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('of another account, is no member’s to take out', () => {
      const t = known()
      const Y = 'd'.repeat(32)
      t.a.trusted.set(t.next, { kind: 'viewer', shared: true })
      t.a.peers.pin(Y, t.third, 'kims', 1, true)
      t.a.syncer.handle(t.b.pub, { members: [], removed: [{ pub: t.next, at: 9_000 }, { pub: t.third, at: 9_000 }] })
      expect(t.a.trusted.has(t.next)).toBe(true)
      expect(t.a.peers.get(Y)?.pub).toBe(t.third)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('pinned alone, loses its sessions when it is linked with another key', () => {
      const t = known()
      t.a.syncer['deps'].store.leave(new Set([t.first]))
      t.a.trusted.delete(t.first)
      t.a.droppedSessions.length = 0
      t.a.syncer.linked({ pub: t.next, kind: 'machine', label: 'box', machineId: X })
      expect(t.a.droppedSessions).toEqual([X])
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('brought by a member, is the person’s own once they link it', () => {
      const t = known()
      const Y = 'd'.repeat(32)
      t.a.syncer.handle(t.b.pub, { members: [{ ...t.named(t.third), machineId: Y }], removed: [] })
      expect(t.a.peers.get(Y)?.byPerson).toBeUndefined()
      t.a.syncer.linked({ pub: t.third, kind: 'machine', label: 'box', machineId: Y })
      expect(t.a.peers.get(Y)?.byPerson).toBe(true)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('keeps it at the start, whatever key an older pairing or an older roster has for it', () => {
      const t = known()
      t.a.trusted.set(t.next, { kind: 'machine', machineId: X })
      t.a.syncer['deps'].store.merge({ members: [t.named(t.next)], removed: [] }, t.a.pub)
      t.a.syncer.start()
      expect(t.a.trusted.has(t.next)).toBe(false)
      expect(t.a.peers.get(X)?.pub).toBe(t.first)
      expect(t.a.syncer.roster().members.map((m) => m.pub)).not.toContain(t.next)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('deleted, trusts no other key named for it', () => {
      const t = known()
      t.a.syncer.remove(t.first)
      t.a.peers.markGone(X)
      const roster = t.a.syncer.roster()
      roster.members.push(t.named(t.next))
      vi.spyOn(t.a.syncer['deps'].store, 'read').mockReturnValue(roster)
      t.a.syncer.resume()
      expect(t.a.trusted.has(t.next)).toBe(false)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('new, has the first of two keys named for it at once', () => {
      const t = known()
      const Y = 'd'.repeat(32)
      t.a.syncer.handle(t.b.pub, { members: [{ ...t.named(t.next), machineId: Y }, { ...t.named(t.third), machineId: Y }], removed: [] })
      expect(t.a.peers.get(Y)?.pub).toBe(t.next)
      expect(t.a.trusted.has(t.third)).toBe(false)
      expect(t.a.syncer.roster().members.map((m) => m.pub)).not.toContain(t.third)
      t.a.syncer.stop(); t.b.syncer.stop()
    })

    it('takes no new computer while the keys here cannot be read, and a removal still lands', () => {
      const t = known()
      vi.spyOn(t.a.peers, 'keys').mockImplementation(() => { throw new Sx.StateFileUnreadable('machinePeers-former.json', 'parse') })
      t.a.syncer.handle(t.b.pub, { members: [{ ...t.named(t.next), machineId: 'd'.repeat(32) }], removed: [{ pub: t.first, at: 5_000 }] })
      expect(t.a.trusted.has(t.next)).toBe(false)
      expect(t.a.trusted.has(t.first)).toBe(false)
      t.a.syncer.stop(); t.b.syncer.stop()
    })
  })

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
    expect(b.droppedSessions).toContain(c.pub) // a pooled session to C must not outlive the pin
    expect(b.trusted.has(c.pub)).toBe(false)
    await b.syncer.syncAll()
    expect(a.peers.get(c.machineId!)).toBeNull()
    expect(a.trusted.has(c.pub)).toBe(false)
    expect(a.droppedSessions).toContain(c.pub)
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
    expect(a.droppedSessions).toContain(b.pub)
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
      merge: () => ({ roster, upserted: [n], dropped: [b], noPlace: [], again: [] }),
      blocked: broken === 'the block list' ? unreadable('group-blocked.json') : () => new Set<string>(),
      block: broken === 'the block list' ? unreadable('group-blocked.json') : () => {},
      settleBlocks: () => {},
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

  it('a block still waiting is saved as it stops', () => {
    const { syncer } = machine('the device log')
    const settle = vi.spyOn((syncer as unknown as { deps: { store: { settleBlocks(): void } } }).deps.store, 'settleBlocks')
    syncer.stop()
    expect(settle).toHaveBeenCalledOnce()
  })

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
  function machine(peers: MemPeers | InstanceType<typeof P.MachinePeerStore> = new MemPeers()) {
    const self = { pub: key(), kind: 'machine' as const, label: 'a', machineId: 'a'.repeat(32), at: S.SELF_STAMP }
    const b = { pub: key(), kind: 'machine' as const, label: 'b', machineId: 'b'.repeat(32), at: 10 }
    const store = new G.TrustGroupStore()
    store.merge({ members: [b], removed: [] }, self.pub)
    peers.pin(b.machineId, b.pub, b.label)
    const trusted = new Set([b.pub])
    const asked: string[] = []
    const log = vi.fn()
    const dropped: string[] = []
    const syncer = new S.GroupSyncer({
      store,
      peers: peers as unknown as import('./machinePeers.js').MachinePeerStore,
      self: () => self,
      trust: (peer) => { trusted.add(peer.pub) },
      untrust: (pub) => { trusted.delete(pub) },
      paired: () => [],
      request: async (machineId) => { asked.push(machineId); return null },
      dropSessions: (machineId) => { dropped.push(machineId) },
      dropKey: (pub) => { dropped.push(pub) },
      log,
    })
    return { syncer, store, peers, trusted, b, asked, log, dropped }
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

  it('a member removed while the former keys cannot be read is unpinned and untrusted here, and its sessions go', () => {
    const real = new P.MachinePeerStore()
    const { syncer, trusted, b, log, dropped } = machine(real)
    writeFileSync(join(E2E(), 'machinePeers-former.json'), '[{')
    syncer.remove(b.pub)
    expect(real.get(b.machineId)).toBeNull()
    expect(trusted.has(b.pub)).toBe(false)
    expect(dropped).toContain(b.pub)
    expect(log).toHaveBeenCalledWith(`[group] could not keep which key ${b.pub.slice(0, 8)} was: StateFileUnreadable`)
    // Nor does the device log's word stop there.
    real.pin(b.machineId, b.pub, b.label)
    dropped.length = 0
    expect(() => syncer.letGo(new Map([[b.machineId, { pub: b.pub, letGo: true }]]))).not.toThrow()
    expect(real.get(b.machineId)).toBeNull()
    expect(dropped).toEqual([b.machineId])
    rmSync(join(E2E(), 'machinePeers-former.json'))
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

  // A code says a key and no kind; the person's all the same.
  it.each([
    ['and the removal is told after', false],
    ['after the removal was told, and it is told again', true],
  ])('is over for a device linked again by a code since, %s', async (_, first) => {
    const { a, b, dropped, done } = await three()
    const tablet = { pub: C.b64e(C.newIdentity().pub), kind: 'viewer' as const, machineId: '', label: 'tablet' }
    for (const n of [a, b]) {
      n.syncer.adoptFromLog([{ ...tablet, addedAt: 500 }])
      n.syncer['deps'].listed = () => new Map([[tablet.pub, { pub: tablet.pub, kind: 'viewer' as const, label: 'tablet' }]])
    }
    a.syncer.remove(tablet.pub)
    if (first) await a.syncer.syncWith(b.machineId!)
    expect(b.trusted.has(tablet.pub)).toBe(!first)
    dropped.length = 0
    b.trusted.set(tablet.pub, { linkedAt: 9_000_000 })
    await a.syncer.syncWith(b.machineId!)
    b.syncer.adoptFromLog([{ ...tablet, addedAt: 500 }])
    await a.syncer.syncWith(b.machineId!)
    expect(dropped).toEqual([])
    expect(b.trusted.has(tablet.pub)).toBe(true)
    expect(b.syncer.tombstoned(tablet.pub)).toBe(false)
    expect(b.syncer.roster().members).toContainEqual(expect.objectContaining({ pub: tablet.pub, at: 9_000_000 }))
    expect([...a.syncer.toldAgain()]).toEqual([tablet.pub])
    done()
  })

  describe('is over for a device the person linked again since, whichever way', () => {
    type Three = Awaited<ReturnType<typeof three>>
    const box = 'd'.repeat(32)
    const viewer = { pub: '', kind: 'viewer' as const, machineId: '', label: 'tablet' }
    const machine = { pub: '', kind: 'machine' as const, machineId: box, label: 'box' }
    /** What each way leaves here (manager.ts, `harness link connect`), at the time it has. */
    const ways: Record<string, { is: typeof viewer | typeof machine; link: (b: Three['b'], pub: string, at: number) => void }> = {
      'by a code': { is: viewer, link: (b, pub, at) => { b.trusted.set(pub, { linkedAt: at, pairedAt: at }); b.syncer.linkedByCode(pub) } },
      'by a code, its kind not known yet': { is: viewer, link: (b, pub, at) => { b.trusted.set(pub, { linkedAt: at, pairedAt: at }) } },
      'by a code, on a version that kept the list’s older time beside it': { is: viewer, link: (b, pub, at) => { b.trusted.set(pub, { kind: 'viewer', byPerson: true, linkedAt: 500, pairedAt: at }) } },
      'by the password': { is: viewer, link: (b, pub, at) => { b.trusted.set(pub, { kind: 'viewer', byPerson: true, linkedAt: at, pairedAt: at }); b.syncer.linked({ pub, kind: 'viewer', label: 'tablet' }) } },
      'by the password, saying no kind': { is: viewer, link: (b, pub, at) => { b.trusted.set(pub, { byPerson: true, linkedAt: at, pairedAt: at }); b.syncer.linked({ pub, label: 'harness link' }) } },
      'as a computer, from there': { is: machine, link: (b, pub, at) => { b.trusted.set(pub, { kind: 'machine', machineId: box, byPerson: true, linkedAt: at, pairedAt: at }); b.syncer.linked({ pub, kind: 'machine', machineId: box, label: 'box' }) } },
      'as a computer, from here': { is: machine, link: (b, pub, at) => { b.peers.pin(box, pub, 'box', at); b.trusted.set(pub, { kind: 'machine', machineId: box, linkedAt: at, pairedAt: at }); b.syncer.linked({ pub, kind: 'machine', machineId: box, label: 'box' }) } },
    }
    const unlinks: Record<string, (b: Three['b'], pub: string) => void> = {
      'unlinked there': () => {},
      'unpaired here': (b, pub) => { b.trusted.delete(pub); b.syncer.unpaired(pub) },
      'removed here': (b, pub) => { b.syncer.remove(pub) },
    }
    const cases = Object.keys(ways).flatMap((way) => Object.keys(unlinks).flatMap((unlink) => [false, true].map((first) => [way, unlink, first] as const)))
    it.each(cases)('%s, %s before, told before too: %s', async (way, unlink, first) => {
      const { a, b, dropped, done } = await three()
      const { is, link } = ways[way]
      const pub = C.b64e(C.newIdentity().pub)
      const now = a.syncer['deps'].now!
      const list = (n: Three['a']): void => n.syncer.adoptFromLog([{ ...is, pub, addedAt: 500 }])
      for (const n of [a, b]) {
        n.syncer['deps'].listed = () => new Map([[pub, { pub, kind: is.kind, label: is.label, ...(is.machineId ? { machineId: is.machineId } : {}) }]])
        link(n, pub, now())
        list(n)
      }
      a.syncer.remove(pub)
      if (first) await a.syncer.syncWith(b.machineId!)
      unlinks[unlink](b, pub)
      link(b, pub, now())
      dropped.length = 0
      const isIn = (): void => {
        expect(dropped).toEqual([])
        expect(b.trusted.has(pub)).toBe(true)
        expect(b.syncer.tombstoned(pub)).toBe(false)
        if (is === machine) expect(b.peers.get(box)?.pub).toBe(pub)
      }
      for (let i = 0; i < 2; i++) {
        await a.syncer.syncWith(b.machineId!)
        isIn()
        list(b)
        isIn()
        b.syncer.start()
        isIn()
      }
      expect(a.trusted.has(pub)).toBe(false)
      expect([...a.syncer.toldAgain()]).toEqual([pub])
      // Remove here since is the last word.
      b.syncer.remove(pub)
      list(b)
      await a.syncer.syncWith(b.machineId!)
      expect([a.trusted.has(pub), b.trusted.has(pub), b.syncer.tombstoned(pub)]).toEqual([false, false, true])
      done()
    })

    it('by a code: also past a removal stamped ahead of the clock here, and one that waited as new is new no more', async () => {
      const { a, b, dropped, done } = await three()
      const pub = C.b64e(C.newIdentity().pub)
      const list = (): void => b.syncer.adoptFromLog([{ ...viewer, pub, addedAt: 500 }])
      b.syncer['deps'].listed = () => new Map([[pub, { pub, kind: 'viewer' as const, label: 'tablet' }]])
      list()
      const told = { members: [], removed: [{ pub, at: 500_000 }] }
      b.syncer.handle(a.pub, told)
      b.syncer.handle(a.pub, { members: [{ pub, kind: 'viewer', label: 'tablet', at: 600_000 }], removed: [] })
      expect([...b.syncer.toldAgain()]).toEqual([pub])
      dropped.length = 0
      const at = b.syncer['deps'].now!()
      b.trusted.set(pub, { linkedAt: at, pairedAt: at })
      b.syncer.linkedByCode(pub)
      expect([...b.syncer.toldAgain()]).toEqual([])
      for (let i = 0; i < 2; i++) {
        b.syncer.handle(a.pub, told)
        list()
        b.syncer.start()
        expect([dropped, b.trusted.has(pub), b.syncer.tombstoned(pub)]).toEqual([[], true, false])
      }
      done()
    })

    it('by a code, in a group that can’t be read or written: the pairing stands, and it is said', async () => {
      const { b, done } = await three()
      const pub = C.b64e(C.newIdentity().pub)
      b.syncer['deps'].listed = () => new Map([[pub, { pub, kind: 'viewer' as const, label: 'tablet' }]])
      b.trusted.set(pub, { linkedAt: 9_000_000 })
      vi.spyOn(b.syncer['deps'].store, 'merge').mockImplementation(() => { throw Object.assign(new Error('fixture'), { code: 'ENOSPC' }) })
      b.said.length = 0
      expect(() => b.syncer.linkedByCode(pub)).not.toThrow()
      expect(b.said).toHaveLength(1)
      expect(b.trusted.has(pub)).toBe(true)
      done()
    })

    it('the Wi-Fi device, which no list names, is not touched and joins no group', async () => {
      const { a, b, dropped, done } = await three()
      const pub = C.b64e(C.newIdentity().pub)
      b.trusted.set(pub, { linkedAt: 9_000_000 })
      b.syncer.linkedByCode(pub)
      a.syncer.remove(pub)
      await a.syncer.syncWith(b.machineId!)
      expect([dropped, b.trusted.has(pub), b.syncer.roster().members.some((m) => m.pub === pub), [...a.syncer.toldAgain()]]).toEqual([[], true, false, []])
      done()
    })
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
    expect(answer.removed).toEqual([{ pub: c.pub, at: expect.any(Number), told: true }])
    const handle = vi.spyOn(a.syncer, 'handle')
    await b.syncer.syncWith(a.machineId!)
    expect(handle.mock.calls[0][1].removed).toEqual([{ pub: c.pub, at: expect.any(Number), told: true }])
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
    b.syncer.remove(c.pub, '')
    expect(b.syncer.teller(c.pub)).toBe(a.pub)
    const other = C.b64e(C.newIdentity().pub)
    b.syncer.handle(other, { members: [], removed: [{ pub: c.pub, at: 9_000 }] })
    expect(b.syncer.teller(c.pub)).toBe(a.pub)
    done()
  })

  it('is not known once another device handed it on, however far, and the lists agree all the same', async () => {
    const { a, b, c, dropped, done } = await three()
    const at = 9_000
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at, told: true }] })
    expect(dropped).toEqual([[c.pub, '']])
    expect(b.syncer.teller(c.pub)).toBe('')
    // Told again by one that made it itself: the first word stays.
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at }] })
    expect(b.syncer.teller(c.pub)).toBe('')
    const answer = b.syncer.handle(a.pub, { members: [], removed: [] })
    expect(answer.removed).toEqual([{ pub: c.pub, at, told: true }])
    a.syncer.handle(C.b64e(C.newIdentity().pub), { members: [], removed: [{ pub: c.pub, at }] })
    const removals = (n: Node) => G.rosterDigest({ members: [], removed: n.syncer.roster().removed })
    expect(removals(a)).toBe(removals(b))
    // Nor does one that says it, or not, start a round.
    await vi.advanceTimersByTimeAsync(600_000)
    b.asked.length = 0
    for (const told of [{ told: true }, {}]) b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at, ...told }] })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(b.asked).toEqual([])
    done()
  })

  it('is not known for one the device log took out here, which is handed on as told', async () => {
    const { a, b, c, dropped, done } = await three()
    b.syncer.remove(c.pub, '')
    expect(dropped).toEqual([[c.pub, '']])
    expect(b.syncer.handle(a.pub, { members: [], removed: [] }).removed).toEqual([{ pub: c.pub, at: expect.any(Number), told: true }])
    done()
  })

  it.each([['another device', ''], ['a named one', 'a']])('told by %s, is this computer’s own once it is removed here by hand, though the first is stamped later', async (_name, from) => {
    const { a, b, c, done } = await three()
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 3_600_000, ...(from ? {} : { told: true }) }] })
    expect(b.syncer.teller(c.pub)).toBe(from && a.pub)
    b.syncer.remove(c.pub)
    expect(b.syncer.teller(c.pub)).toBeUndefined()
    expect(b.syncer.handle(a.pub, { members: [], removed: [] }).removed).toEqual([{ pub: c.pub, at: 3_600_000 }])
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

  it('is held on to while the log still names the key, however many others are told', async () => {
    const { a, b, c, done } = await three()
    b.named.add(c.pub)
    b.syncer.remove(c.pub)
    b.syncer.handle(a.pub, { members: [], removed: Array.from({ length: 256 }, () => ({ pub: C.b64e(C.newIdentity().pub), at: 3_600_000 })) })
    expect(b.syncer.tombstoned(c.pub)).toBe(true)
    b.named.clear() // nor after
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: C.b64e(C.newIdentity().pub), at: 3_600_000 }] })
    expect(b.syncer.tombstoned(c.pub)).toBe(true)
    done()
  })

  it.each(['before', 'after'])('told by a member stays as long as the log names its key, with as many made here %s; then the bound is for it too', async (when) => {
    const { a, b, c, done } = await three()
    b.named.add(c.pub)
    const { store } = b.syncer['deps']
    const own = (): void => {
      for (let i = 0; i < 256; i++) store.remove(C.b64e(C.newIdentity().pub), b.pub, 3_600_000 + i, null, () => ({ byPerson: new Set(), named: b.named }))
    }
    if (when === 'before') own()
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 1_800_000 }] })
    if (when === 'after') own()
    expect(b.syncer.tombstoned(c.pub)).toBe(true)
    expect(b.syncer.teller(c.pub)).toBe(a.pub)
    expect(b.syncer.roster().removed).toHaveLength(257)
    b.named.clear()
    b.syncer.handle(a.pub, { members: [], removed: [] })
    expect(b.syncer.roster().removed).toHaveLength(256)
    expect(b.syncer.tombstoned(c.pub)).toBe(false)
    expect(b.syncer.roster().floor).toBe(1_800_000)
    done()
  })

  it.each([['can', false, true], ['cannot', true, true], ['cannot', true, false]])('is kept as it is made, with as many later ones there already, while the log %s be read (unread: %s, on the roster: %s)', async (_name, unread, listed) => {
    const { a, b, c, done } = await three()
    const flood = (): void => { b.syncer.handle(a.pub, { members: [], removed: Array.from({ length: 256 }, () => ({ pub: C.b64e(C.newIdentity().pub), at: 3_600_000 })) }) }
    flood()
    if (unread) b.syncer['deps'].named = () => { throw new Sx.StateFileUnreadable('devlog.json', 'parse') }
    else b.named.add(c.pub)
    if (!listed) b.syncer['deps'].store.leave(new Set([c.pub]))
    b.syncer.remove(c.pub)
    expect(b.syncer.tombstoned(c.pub)).toBe(true)
    flood()
    expect(b.syncer.tombstoned(c.pub)).toBe(true)
    done()
  })

  it.each([['made here', 'can', false], ['made here', 'cannot', true], ['told of a key the log names', 'can', false]])('%s is kept before others a member tells, though those take out devices here, while the log %s be read', async (whose, _can, unread) => {
    const { a, b, c, done } = await three()
    b.named.add(c.pub)
    if (whose === 'made here') b.syncer.remove(c.pub)
    else b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 1_800_000 }] })
    if (unread) b.syncer['deps'].named = () => { throw new Sx.StateFileUnreadable('devlog.json', 'parse') }
    for (const round of [1, 2]) {
      const phones = Array.from({ length: 200 }, () => ({ pub: C.b64e(C.newIdentity().pub), kind: 'viewer' as const, label: 'phone', at: 2_000_000 }))
      b.syncer.handle(a.pub, { members: phones, removed: [] })
      b.syncer.handle(a.pub, { members: [], removed: phones.map((m) => ({ pub: m.pub, at: 3_600_000 + round })) })
    }
    // As many more as the log can name, while it is not known which it does.
    expect(b.syncer.roster().removed).toHaveLength(unread ? 401 : 256)
    expect(b.syncer.tombstoned(c.pub)).toBe(true)
    done()
  })

  it.each([true, false])('told by a member is kept too, with as many later ones there already, while the log cannot be read (on the roster: %s)', async (listed) => {
    const { a, b, c, done } = await three()
    b.syncer.handle(a.pub, { members: [], removed: Array.from({ length: 256 }, () => ({ pub: C.b64e(C.newIdentity().pub), at: 3_600_000 })) })
    b.syncer['deps'].named = () => { throw new Sx.StateFileUnreadable('devlog.json', 'parse') }
    if (!listed) b.syncer['deps'].store.leave(new Set([c.pub]))
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 1_800_000 }] })
    expect(b.trusted.has(c.pub)).toBe(false)
    expect(b.syncer.tombstoned(c.pub)).toBe(true)
    done()
  })

  describe('stands against an entry older than it, the log naming the key or not', () => {
    const pub = () => C.b64e(C.newIdentity().pub)
    /** 400 later removals, of phones the group took in first when `planted`. */
    const flood = (to: Node, by: Node, planted = false): void => {
      for (let round = 0; round < 2; round++) told(to, by, planted, Array.from({ length: 200 }, pub))
    }
    const told = (to: Node, by: Node, planted: boolean, pubs: string[]): void => {
      if (planted) to.syncer.handle(by.pub, { members: pubs.map((p) => ({ pub: p, kind: 'viewer', label: 'phone', at: 2_000_000 })), removed: [] })
      to.syncer.handle(by.pub, { members: [], removed: pubs.map((p) => ({ pub: p, at: 3_600_000 })) })
    }
    const old = (c: Node) => ({ pub: c.pub, kind: 'machine' as const, label: 'c', machineId: c.machineId!, at: 2 })
    const back = (b: Node, by: Node, c: Node): boolean => {
      b.syncer.handle(by.pub, { members: [old(c)], removed: [] })
      b.syncer.adoptFromLog([{ ...old(c), addedAt: 2 }])
      return b.trusted.has(c.pub) || b.peers.get(c.machineId!)?.pub === c.pub
    }

    it.each([['here', false], ['here', true], ['elsewhere', false], ['elsewhere', true]])('made %s, whatever a member tells after it (of devices that were here: %s)', async (where, planted) => {
      const { a, b, c, done } = await three()
      if (where === 'here') b.syncer.remove(c.pub)
      else b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 1_800_000 }] })
      flood(b, a, planted)
      expect(b.syncer.tombstoned(c.pub)).toBe(where === 'here' || !planted)
      if (!planted) expect(b.syncer.roster().floor).toBeUndefined()
      expect(back(b, a, c)).toBe(false)
      // The person's link is what brings it back.
      b.trusted.set(c.pub, { kind: 'machine', machineId: c.machineId! })
      b.syncer.linked({ pub: c.pub, kind: 'machine', label: 'c', machineId: c.machineId! })
      expect(b.trusted.has(c.pub)).toBe(true)
      expect(b.syncer.tombstoned(c.pub)).toBe(false)
      done()
    })

    it.each([false, true])('told while the log cannot be read (of devices that were here: %s)', async (planted) => {
      const { a, b, c, done } = await three()
      const { named } = b.syncer['deps']
      const unread = () => { throw new Sx.StateFileUnreadable('devlog.json', 'parse') }
      Object.assign(b.syncer['deps'], { named: unread, suspended: unread })
      flood(b, a)
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 1_800_000 }] })
      flood(b, a, planted)
      Object.assign(b.syncer['deps'], { named, suspended: undefined })
      expect(back(b, a, c)).toBe(false)
      done()
    })

    it('and leaves what the person unpaired here as it is, however many are told', async () => {
      const { f, a, b, c, done } = await three()
      const d = f.add('d')
      b.syncer.handle(a.pub, { members: [{ ...old(d), at: 1_000_000 }], removed: [] })
      b.syncer.unpaired(d.pub)
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 1_800_000 }] })
      for (let round = 0; round < 3; round++) flood(b, a, true)
      expect(back(b, a, c)).toBe(false)
      expect(b.syncer['deps'].store.blocked()).toEqual(new Set([d.pub]))
      expect(b.trusted.has(d.pub)).toBe(false)
      expect(b.said.filter((line) => line.includes('more removals than are kept'))).toHaveLength(1)
      done()
    })

    it('and against no later one: a link made elsewhere since comes in, and those linked here stay', async () => {
      const { a, b, c, done } = await three()
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 1_800_000 }] })
      flood(b, a, true)
      expect(b.syncer.tombstoned(c.pub)).toBe(false)
      expect(b.syncer.roster().members.map((m) => m.pub)).toContain(a.pub)
      const { floor } = b.syncer.roster()
      b.syncer.handle(a.pub, { members: [{ ...old(c), at: floor! }], removed: [] })
      expect(b.trusted.has(c.pub)).toBe(false)
      b.syncer.handle(a.pub, { members: [{ ...old(c), at: floor! + 1 }], removed: [] })
      expect(b.trusted.has(c.pub)).toBe(true)
      // One linked here already is told of again as it was.
      b.syncer['deps'].store.leave(new Set([c.pub]))
      b.syncer.adoptFromLog([{ ...old(c), addedAt: 2 }])
      expect(b.syncer.isMember(c.pub)).toBe(true)
      done()
    })

    it('and not against a computer the person linked while the daemon was off', async () => {
      const { f, a, b, c, done } = await three()
      const d = f.add('d')
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 1_800_000 }] })
      flood(b, a, true)
      expect(b.syncer.roster().floor).toBeGreaterThan(2_000)
      b.peers.pin(d.machineId!, d.pub, 'd', 2_000)
      b.syncer.start()
      expect(b.syncer.isMember(d.pub)).toBe(true)
      expect(b.trusted.has(d.pub)).toBe(true)
      done()
    })

    it('told while the key is held off here', async () => {
      const { a, b, c, done } = await three()
      b.syncer.suspend([c.pub])
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 1_800_000 }] })
      flood(b, a)
      expect(back(b, a, c)).toBe(false)
      done()
    })

    it('and one a later link is past counts no more, told again or not', async () => {
      const { a, b, c, done } = await three()
      const gone = { pub: c.pub, at: 1_800_000 }
      b.syncer.handle(a.pub, { members: [], removed: [gone] })
      b.syncer.linked({ pub: c.pub, kind: 'machine', label: 'c', machineId: c.machineId! })
      b.syncer['deps'].store.leave(new Set([c.pub]))
      b.syncer.handle(a.pub, { members: [], removed: [gone] })
      expect(b.syncer.roster().removed.find((t) => t.pub === c.pub)?.known).toBeUndefined()
      expect(b.trusted.has(c.pub)).toBe(true)
      done()
    })

    it.each([true, false])('made here with as many later ones made here (on the roster: %s)', async (listed) => {
      const { a, b, c, done } = await three()
      if (!listed) b.syncer['deps'].store.leave(new Set([c.pub]))
      b.syncer['deps'].store.write({ ...b.syncer.roster(), removed: Array.from({ length: 256 }, () => ({ pub: pub(), at: 3_600_000 })) })
      b.syncer.remove(c.pub)
      expect(b.syncer.tombstoned(c.pub)).toBe(false)
      expect(back(b, a, c)).toBe(false)
      done()
    })

    it('made here while the group could not be written', async () => {
      const { a, b, c, done } = await three()
      const { store } = b.syncer['deps']
      const read = vi.spyOn(store, 'merge').mockImplementation(() => { throw new Sx.StateFileUnreadable('group.json', 'parse') })
      b.syncer.remove(c.pub)
      read.mockRestore()
      expect(back(b, a, c)).toBe(false)
      b.trusted.set(c.pub, { kind: 'machine', machineId: c.machineId! })
      b.syncer.linked({ pub: c.pub, kind: 'machine', label: 'c', machineId: c.machineId! })
      expect(b.trusted.has(c.pub)).toBe(true)
      done()
    })
  })

  it('does not count once the key is linked again, its place on a full list lost or not, and the next one is not this computer’s', async () => {
    const { a, b, c, done } = await three()
    b.syncer.remove(c.pub)
    b.syncer.linked({ pub: c.pub, kind: 'machine', label: 'c', machineId: c.machineId! })
    expect(b.syncer.tombstoned(c.pub)).toBe(false)
    b.syncer['deps'].store.leave(new Set([c.pub]))
    expect(b.syncer.tombstoned(c.pub)).toBe(false)
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 3_600_000 }] })
    expect(b.peers.get(c.machineId!)).toBeNull()
    expect(b.syncer.tombstoned(c.pub)).toBe(true)
    expect(b.syncer.teller(c.pub)).toBe('')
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
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 9_000 }] })
    b.syncer['deps'].store.write({ ...b.syncer.roster(), removed: others.map((t) => ({ ...t, teller: a.pub })) })
    expect(b.syncer.tombstoned(c.pub)).toBe(false)
    // The log's own drop: the clock is past the others by then.
    vi.spyOn(b.syncer as unknown as { now: () => number }, 'now').mockReturnValue(7_200_000)
    b.syncer.remove(c.pub, a.pub)
    expect(b.syncer.tombstoned(c.pub)).toBe(true)
    expect(b.syncer.teller(c.pub)).toBe(a.pub)
    done()
  })

  it('is lost to no list that cannot be read for a moment: as many more are kept meanwhile', async () => {
    const { a, b, c, done } = await three()
    b.named.add(c.pub)
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 1_800_000 }] })
    const { store } = b.syncer['deps']
    for (let i = 0; i < 256; i++) store.remove(C.b64e(C.newIdentity().pub), b.pub, 3_600_000 + i, null, () => ({ byPerson: new Set(), named: b.named }))
    const { named } = b.syncer['deps']
    for (const unknown of [() => { throw new Sx.StateFileUnreadable('devlog.json', 'parse') }, () => null]) {
      b.syncer['deps'].named = unknown
      b.syncer.handle(a.pub, { members: [], removed: [] })
      expect(b.syncer.tombstoned(c.pub)).toBe(true)
    }
    for (let i = 0; i < 600; i++) store.remove(C.b64e(C.newIdentity().pub), b.pub, 3_700_000 + i, null, () => ({ byPerson: new Set(), named: null }))
    expect(b.syncer.roster().removed).toHaveLength(512)
    b.syncer['deps'].named = named
    done()
  })

  describe('a newer entry another device tells of', () => {
    const word = (c: Node, at: number) => ({ pub: c.pub, kind: 'machine' as const, label: 'c', machineId: c.machineId!, at })
    const state = (n: Node, c: Node) => ({ trusted: n.trusted.has(c.pub), pinned: n.peers.get(c.machineId!)?.pub === c.pub, tombstoned: n.syncer.tombstoned(c.pub), again: n.syncer.toldAgain().has(c.pub) })
    const out = { trusted: false, pinned: false, tombstoned: true, again: true }
    const back = { trusted: true, pinned: true, tombstoned: false, again: false }

    /** c removed on b; b's `onToldAgain` and what it sent on to the log since. */
    const removed = async () => {
      const t = await three()
      t.b.syncer.remove(t.c.pub)
      const { at } = t.b.syncer.roster().removed[0]
      const told = vi.fn()
      t.b.syncer.onToldAgain = told
      t.dropped.length = 0
      return { ...t, at, told }
    }

    it.each([['a member', false], ['the device itself through a member', true]])('lets no key back, whoever tells it (%s): it is new here, said once', async (_name, itself) => {
      const { a, b, c, at, told, dropped, done } = await removed()
      for (const later of [1, 2, 3]) {
        if (itself) {
          a.syncer.handle(c.pub, { self: word(c, at + later), members: [], removed: [] })
          await a.syncer.syncWith(b.machineId!)
        } else b.syncer.handle(a.pub, { members: [word(c, at + later)], removed: [] })
        expect(state(b, c)).toEqual(out)
      }
      expect(told).toHaveBeenCalledOnce()
      expect(dropped).toEqual([])
      done()
    })

    it('goes with its removal to a version that knows nothing of it, which has the device in by that; not while the list is not known', async () => {
      const { a, b, c, at, done } = await removed()
      b.syncer.handle(a.pub, { members: [word(c, at + 9)], removed: [] })
      const say = () => b.syncer.handle(a.pub, { members: [], removed: [] }) as unknown as import('./trustGroup.js').Roster
      const deps = b.syncer['deps']
      deps.listed = () => new Map([[c.pub, { pub: c.pub, kind: 'machine', label: 'c', machineId: c.machineId! }]])
      expect(say().members).toContainEqual(word(c, at + 9))
      expect(say().removed).toEqual([{ pub: c.pub, at, again: at + 9 }])
      deps.listed = () => null
      expect(say().members.some((m) => m.pub === c.pub)).toBe(false)
      expect(say().removed).toEqual([])
      done()
    })

    it('told as over by one whose entry of the device is not taken here is no removal: another key of that computer is known', async () => {
      const { a, b, c, dropped, done } = await three()
      const next = C.b64e(C.newIdentity().pub)
      b.syncer.handle(a.pub, { members: [{ ...word(c, 6_000), pub: next }], removed: [{ pub: next, at: 5_000 }] })
      expect(b.syncer.tombstoned(next)).toBe(false)
      expect(b.syncer.roster().members.some((m) => m.pub === next)).toBe(false)
      expect(state(b, c)).toEqual(back)
      expect(dropped).toEqual([])
      done()
    })

    it('leaves a pairing that never said what it is out of the group, told of an older removal', async () => {
      const { a, b, done } = await three()
      const browser = C.b64e(C.newIdentity().pub)
      b.trusted.set(browser, { linkedAt: 8_000 })
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: browser, at: 5_000 }] })
      expect(b.trusted.has(browser)).toBe(true)
      expect(b.syncer.roster().members.some((m) => m.pub === browser)).toBe(false)
      done()
    })

    it('a start whose links can’t be written goes on', async () => {
      const { b, done } = await three()
      const { store } = b.syncer['deps']
      vi.spyOn(store, 'merge').mockImplementation(() => { throw Object.assign(new Error('fixture'), { code: 'ENOSPC' }) })
      expect(() => b.syncer.start()).not.toThrow()
      expect(b.said.filter((line) => line.includes('are not added to it'))).toHaveLength(1)
      done()
    })

    it('a time told for a link is not the person’s after a start: an older removal kept elsewhere has it new', async () => {
      const { a, b, c, done } = await three()
      b.syncer.stop()
      b.syncer['deps'].store.leave(new Set([c.pub]))
      b.trusted.set(c.pub, { kind: 'machine', machineId: c.machineId!, linkedAt: 9_000_000 })
      b.peers.unlink(c.machineId!)
      b.syncer.start()
      expect(b.syncer.roster().members.find((m) => m.pub === c.pub)).toMatchObject({ at: 9_000_000 })
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 8_000_000 }] })
      expect(state(b, c)).toEqual(out)
      done()
    })

    it.each([['on the roster since before', true], ['new to it', false]])('a link made here while no daemon ran holds against an older removal told after: %s', async (_name, was) => {
      const { a, b, c, done } = await three()
      b.syncer.stop()
      if (!was) b.syncer['deps'].store.leave(new Set([c.pub]))
      const at = 9_000_000
      b.trusted.set(c.pub, { kind: 'machine', machineId: c.machineId!, byPerson: true, linkedAt: at })
      b.peers.pin(c.machineId!, c.pub, 'c', at)
      b.syncer.start()
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: at - 1 }] })
      expect(state(b, c)).toEqual(back)
      done()
    })

    it.each([[9], [3]])('trusted by a word still, as the process ended before that was undone, is no link of the person’s (%i)', async (later) => {
      const { a, b, c, at, done } = await removed()
      b.syncer.handle(a.pub, { members: [word(c, at + 9)], removed: [] })
      b.trusted.set(c.pub, { kind: 'machine', machineId: c.machineId!, linkedAt: at + later })
      expect(b.syncer.tombstoned(c.pub)).toBe(true)
      b.syncer.start()
      expect(b.syncer.roster().members.some((m) => m.pub === c.pub)).toBe(false)
      expect(b.syncer.toldAgain().has(c.pub)).toBe(true)
      done()
    })

    it('stamped ahead before the removal, does not outlive it', async () => {
      const { a, b, c, done } = await three()
      b.syncer.handle(a.pub, { members: [word(c, 50_000_000)], removed: [] })
      b.syncer.remove(c.pub)
      b.syncer.handle(a.pub, { members: [word(c, 50_000_000)], removed: [] })
      expect(state(b, c)).toEqual({ ...out, again: false })
      done()
    })

    it('comes in by the person’s “It’s mine” here, for good', async () => {
      const { a, b, c, at, dropped, done } = await removed()
      b.syncer.handle(a.pub, { members: [word(c, at + 1)], removed: [] })
      expect(b.syncer.takeBack(word(c, 0))).toBe(true)
      expect(state(b, c)).toEqual(back)
      // The same removal, and one with a newer word beside it, told by those who did not ask the person.
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at }] })
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at, again: 80_000_000 }] })
      b.syncer.start()
      expect(state(b, c)).toEqual(back)
      expect(dropped).toEqual([])
      // One made since is another matter.
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 85_000_000 }] })
      expect(state(b, c)).toEqual({ ...out, again: false })
      done()
    })

    it('comes in by the person’s link here too, and is out again by their Remove: the word told before is no news then', async () => {
      const { a, b, c, at, told, done } = await removed()
      b.syncer.handle(a.pub, { members: [word(c, 40_000_000)], removed: [] })
      b.syncer.remove(c.pub)
      expect(state(b, c)).toEqual({ ...out, again: false })
      expect(b.syncer.teller(c.pub)).toBeUndefined()
      b.syncer.handle(a.pub, { members: [word(c, 40_000_000)], removed: [{ pub: c.pub, at, again: 40_000_000 }] })
      expect(state(b, c)).toEqual({ ...out, again: false })
      expect(told).toHaveBeenCalledOnce()
      b.trusted.set(c.pub, { kind: 'machine', machineId: c.machineId! })
      b.syncer.linked({ pub: c.pub, kind: 'machine', label: 'c', machineId: c.machineId! })
      expect(state(b, c)).toEqual(back)
      done()
    })

    it.each(([
      ['known here by another key', (b: Node, id: string, key: string) => { b.peers.pin(id, key, 'c', 1) }],
      ['whose last key was let go', (b: Node, id: string, key: string) => { b.peers.former.set(id, { pub: key, letGo: true }) }],
      ['whose last key went without a word from here', (b: Node, id: string, key: string) => { b.peers.former.set(id, { pub: key, letGo: false }) }],
    ] as const).flatMap(([name, had]) => [[name, 'alone', had], [name, 'with the removal it was', had]] as const))('linked again by the one that told its removal, a computer %s is new here, its entry told %s: the removal is not signed later', async (_name, how, had) => {
      const { a, b, c, dropped, done } = await three()
      const id = c.machineId!
      const next = { ...word(c, 5_000), pub: C.b64e(C.newIdentity().pub) }
      b.peers.pins.delete(id)
      b.syncer.unpaired(c.pub)
      had(b, id, c.pub)
      const pinned = b.peers.get(id)?.pub
      dropped.length = 0
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: next.pub, at: 5_000 }] })
      expect(b.syncer.tombstoned(next.pub)).toBe(true)
      b.syncer.handle(a.pub, { members: [{ ...next, at: 6_000 }], removed: how === 'alone' ? [] : [{ pub: next.pub, at: 5_000 }] })
      expect(b.syncer.toldAgain().has(next.pub)).toBe(true)
      expect(b.syncer.tombstoned(next.pub)).toBe(true)
      expect(b.trusted.has(next.pub)).toBe(false)
      expect(b.peers.get(id)?.pub).toBe(pinned)
      expect(b.syncer.roster().members.some((m) => m.pub === next.pub)).toBe(false)
      expect(dropped).toEqual([])
      done()
    })

    it('a computer here by another device’s word stays, told of again while the keys here cannot be read once', async () => {
      const { a, b, c, dropped, done } = await three()
      b.syncer.handle(a.pub, { members: [word(c, 6_000)], removed: [{ pub: c.pub, at: 5_000 }] })
      expect(state(b, c)).toEqual(back)
      expect(b.syncer.roster().removed.map((t) => t.pub)).toEqual([c.pub])
      const unread = vi.spyOn(b.peers, 'keys').mockImplementation(() => { throw new Sx.StateFileUnreadable('machinePeers.json', 'parse') })
      b.syncer.handle(a.pub, { members: [word(c, 7_000)], removed: [] })
      unread.mockRestore()
      b.syncer.handle(a.pub, { members: [word(c, 7_000)], removed: [] })
      expect(state(b, c)).toEqual(back)
      expect(dropped).toEqual([])
      done()
    })

    it('an entry of a computer with another key here says nothing where no removal stands, or one that is newer', async () => {
      const { a, b, c, done } = await three()
      const next = { ...word(c, 5_000), pub: C.b64e(C.newIdentity().pub) }
      const before = b.syncer.roster()
      b.syncer.handle(a.pub, { members: [next], removed: [] })
      expect(b.syncer.roster()).toEqual(before)
      expect(state(b, c)).toEqual(back)
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: next.pub, at: 5_000 }] })
      for (const at of [4_000, 5_000]) b.syncer.handle(a.pub, { members: [{ ...next, at }], removed: [] })
      expect(b.syncer.roster().removed).toEqual([expect.objectContaining({ pub: next.pub, at: 5_000 })])
      expect(b.syncer.toldAgain().size).toBe(0)
      done()
    })

    it('is no way back for a computer that has another key here', async () => {
      const { a, b, c, at, done } = await removed()
      const next = C.b64e(C.newIdentity().pub)
      b.syncer.linked({ pub: next, kind: 'machine', label: 'c', machineId: c.machineId! })
      b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at, again: at + 1 }] })
      expect(b.syncer.toldAgain().has(c.pub)).toBe(true)
      expect(b.syncer.takeBack(word(c, 0))).toBe(false)
      expect(b.peers.get(c.machineId!)?.pub).toBe(next)
      done()
    })

    it.each(['the word first', 'the removal first', 'both at once', 'the removal alone first, its word later'])('goes on with the removal, so one that heard of neither has it as new, not as known: %s', async (order) => {
      const { a, b, c, dropped, done } = await three()
      const told = vi.fn()
      b.syncer.onToldAgain = told
      const [entry, gone] = [word(c, 6_000), { pub: c.pub, at: 5_000, again: 6_000 }]
      const say = (members: unknown[], removed: unknown[]) => b.syncer.handle(a.pub, { members, removed })
      if (order === 'the word first') { say([entry], []); expect(b.trusted.has(c.pub)).toBe(true); say([], [gone]) }
      if (order === 'the removal first') { say([], [gone]); say([entry], []) }
      if (order === 'both at once') say([entry], [gone])
      if (order.startsWith('the removal alone')) { say([], [{ pub: c.pub, at: 5_000 }]); say([entry], []) }
      expect(state(b, c)).toEqual(out)
      expect(told).toHaveBeenCalledOnce()
      expect(b.syncer.handle(a.pub, { members: [], removed: [] }).removed).toEqual([{ pub: c.pub, at: 5_000, told: true, again: 6_000 }])
      // Only a removal nothing newer was told of is asked of the log.
      expect(dropped).toEqual(order.startsWith('the removal alone') ? [[c.pub, a.pub]] : [])
      b.syncer.start()
      expect(state(b, c)).toEqual(out)
      done()
    })

    it('leaves the device in where the person linked it since', async () => {
      const { f, a, b, c, at, done } = await removed()
      vi.setSystemTime(at + 10)
      f.link(c, a)
      b.syncer.handle(a.pub, { members: [word(c, at + 1)], removed: [] })
      for (const [from, to] of [[b, a], [a, b], [b, a]]) await from.syncer.syncWith(to.machineId!)
      expect(state(a, c)).toEqual(back)
      expect(state(b, c)).toEqual(out)
      done()
    })

    it('leaves in one that was removed and linked again before this version', async () => {
      const { a, b, c, done } = await three()
      const { store } = b.syncer['deps']
      const roster = b.syncer.roster()
      store.write({ members: roster.members.map((m) => (m.pub === c.pub ? { ...m, at: 6_000, mine: 6_000 } : m)), removed: [{ pub: c.pub, at: 5_000, teller: '' }] })
      b.syncer.handle(a.pub, { members: [word(c, 6_500)], removed: [{ pub: c.pub, at: 5_000, again: 6_500 }] })
      expect(state(b, c)).toEqual(back)
      done()
    })

    it('leaves a device not removed here as it was', async () => {
      const { a, b, c, done } = await three()
      b.syncer.handle(a.pub, { members: [word(c, 6_000)], removed: [] })
      expect(state(b, c)).toEqual(back)
      done()
    })
  })

  it('is no other device when it was made here first and a peer tells it after', async () => {
    const { a, b, c, done } = await three()
    b.syncer.remove(c.pub)
    b.syncer.handle(a.pub, { members: [], removed: [{ pub: c.pub, at: 9_000 }] })
    expect(b.syncer.teller(c.pub)).toBeUndefined()
    done()
  })
})

// The phone's machine_keys_test.dart is held to the same file.
describe('shared vectors: the devices on the list', () => {
  it('the phone’s copy is byte-identical to this one', () => {
    // Named in full: CI's planner reads this path to run this spec when the copy changes (scripts/ci-plan.py PR_READS).
    const here = readFileSync(fileURLToPath(new URL('./machineKeys.vectors.json', import.meta.url)))
    const copy = readFileSync(fileURLToPath(new URL('../../../../mobile/test/viewer/machineKeys.vectors.json', import.meta.url)))
    expect(copy.equals(here), 'copy cli/src/lib/e2ee/machineKeys.vectors.json there').toBe(true)
  })

  it.each(vectors.cases)('$name', (c) => {
    vi.useFakeTimers({ now: 1_000_000 })
    const f = fleet()
    const [a, b] = [f.add('e'), f.add('f')]
    f.link(b, a)
    const pub = (key: string): string => key === 'k0' ? b.pub : Buffer.alloc(32, Number(key.slice(1))).toString('base64')
    const id = (short: string): string => short.repeat(32)
    const entry = (key: string, short: string | null, at: number) =>
      ({ pub: pub(key), kind: short ? 'machine' : 'viewer', label: 'x', at, ...(short ? { machineId: id(short) } : {}) })
    for (const [short, key] of Object.entries(c.pinned)) a.peers.pin(id(short), pub(key), 'x')
    for (const [short, was] of Object.entries(c.former)) a.peers.former.set(id(short), { pub: pub(was.key), letGo: was.letGo })
    for (let i = 0; i < c.gone.held + c.gone.letGo; i++) a.peers.former.set(`gone${i}`, { pub: `gone${i}`, letGo: i >= c.gone.held })
    const { key, id: said } = c.says
    if (c.from === 'log') {
      expect(a.peers.keys().takes(id(said!), pub(key), true)).toBe(c.taken)
    } else {
      const store = (a.syncer as unknown as { deps: { store: InstanceType<typeof G.TrustGroupStore> } }).deps.store
      store.write({ members: Object.entries(c.roster).map(([k, short]) => entry(k, short, 1_000)) as import('./trustGroup.js').GroupMember[], removed: [] })
      a.syncer.handle(b.pub, c.from === 'itself' ? { self: entry(key, said, 1) } : { members: [entry(key, said, 2_000)], removed: [] })
      const now = a.syncer.roster().members.find((m) => m.pub === pub(key))
      expect(!!now && (now.machineId ?? null) === (said && id(said))).toBe(c.taken)
      if (said && c.taken) expect(a.peers.get(id(said))?.pub).toBe(pub(key))
    }
    for (const n of f.nodes) n.syncer.stop()
  })

  it.each(vectors.others)('another computer’s key: $name', (c) => {
    const had = new MachineKeys(new Map(Object.entries(c.pinned)),
      new Map(Object.entries(c.former).map(([id, was]) => [id, { pub: was.key, letGo: was.letGo }])))
    expect(had.isOthers(c.key, c.id)).toBe(c.others)
  })
})
