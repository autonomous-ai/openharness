import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { MachineKeys, type FormerKey } from './machineKeys.js'
import vectors from './machineKeys.vectors.json' with { type: 'json' }
import { tmpdir } from 'os'
import { join } from 'path'
import { ed25519 } from '@noble/curves/ed25519'
import {
  applyDevLogEntries, DEVLOG_MAX_ACTIVE, DevLogError, emptyDevLogState, nextDevLogEntry, signDevLogEntry,
  type DevLogEntry, type DevLogState,
} from './deviceLog.js'
import { DeviceLogStore } from './deviceLogStore.js'
import { checkDevAck, signDevAck, type DevAck } from './deviceAck.js'
import { DEVLOG_RESET_WINDOW_MS, DeviceLogSyncer, devLogDivergence, type DeviceKeysSeen, type DeviceLogAppendAnswer, type DeviceLogFetched, type DeviceLogRebaseline } from './deviceLogSyncer.js'
import { OwnKeysStore } from './ownKeys.js'
import { ADOPTED_SIGN_IN } from '../authSession.js'
import { StateFileUnreadable } from '../secureState.js'
import { b64d, fingerprint } from './core.js'

const b64 = (u: Uint8Array): string => Buffer.from(u).toString('base64')
const key = (n: number) => { const priv = new Uint8Array(32).fill(n); return { priv, pub: b64(ed25519.getPublicKey(priv)) } }
const ACCT = 'acct-1'
const me = key(1), box2 = key(2), phone = key(3), evil = key(9)
const MID_ME = 'a'.repeat(32), MID2 = 'b'.repeat(32)

/** The backend's side: holds the log, refuses what breaks a rule, can be told to lie. */
class FakeBackend {
  acct = ACCT
  entries: DevLogEntry[] = []
  state: DevLogState = emptyDevLogState(ACCT)

  /** Another account's log. */
  static of(acct: string): FakeBackend {
    const b = new FakeBackend()
    b.acct = acct
    b.state = emptyDevLogState(acct)
    return b
  }
  /** When set, what `fetch` serves instead of the real log. */
  lie: DevLogEntry[] | null = null
  offline = false

  add(k: { priv: Uint8Array; pub: string }, kind: 'machine' | 'viewer', machineId: string, label: string, at = 1_000): DevLogEntry {
    const e = signDevLogEntry(nextDevLogEntry(this.state, { op: 'add', pub: k.pub, kind, machineId, label, signer: k.pub }, at), k.priv)
    this.push(e)
    return e
  }

  removeBy(target: string, by: { priv: Uint8Array; pub: string }, at = 2_000): DevLogEntry {
    const t = this.state.active[target]
    const e = signDevLogEntry(nextDevLogEntry(this.state, { op: 'remove', pub: t.pub, kind: t.kind, machineId: t.machineId, label: t.label, signer: by.pub }, at), by.priv)
    this.push(e)
    return e
  }

  private push(e: DevLogEntry): void {
    this.state = applyDevLogEntries(this.state, [e]).state
    this.entries.push(e)
  }

  fetch = vi.fn(async (since: number): Promise<DeviceLogFetched | null> => {
    if (this.offline) return null
    const log = this.lie ?? this.entries
    const head = log.length ? applyDevLogEntries(emptyDevLogState(this.acct), log).state.head : emptyDevLogState(this.acct).head
    return { acct: this.acct, head, entries: log.filter((e) => e.seq > since) }
  })

  append = vi.fn(async (entry: DevLogEntry): Promise<DeviceLogAppendAnswer | null> => {
    if (this.offline) return null
    if (entry.seq !== this.state.head.seq + 1 || entry.prev !== this.state.head.hash) return { error: 'STALE_HEAD', head: this.state.head }
    try { this.push(entry) } catch (err) { return { error: err instanceof DevLogError ? err.code : 'X' } }
    return { head: this.state.head }
  })

  /** The acknowledgements it keeps — served as they are, checked or not: a backend that lies keeps
   *  anything. `acksRoute` false: a backend from before them (null, as a 404 reads). */
  acks: unknown[] = []
  acksRoute = true
  fetchAcks = vi.fn(async (since: number): Promise<unknown[] | null> => {
    if (this.offline || !this.acksRoute) return null
    return this.acks.filter((a) => typeof (a as { addSeq?: unknown }).addSeq !== 'number' || (a as { addSeq: number }).addSeq > since)
  })
  postAck = vi.fn(async (ack: DevAck): Promise<boolean> => {
    if (this.offline || !this.acksRoute) return false
    this.acks.push(ack)
    return true
  })

  /** A signed acknowledgement of `of` (added at `addSeq`, or where the log added it) by `by`. */
  ack(by: { priv: Uint8Array; pub: string }, of: string, addSeq = this.state.active[of]?.seq ?? 1, acct = this.acct): DevAck {
    return signDevAck({ v: 1, acct, pub: of, addSeq, signer: by.pub, at: 7_000 }, by.priv)
  }
}

/** `signIn`: the sign-in's epoch (one starting ADOPTED_SIGN_IN is adopted), made at `signInAt` (the
 *  clock's 5_000 by default — just now). */
function setup(opts: {
  known?: string[]; signedOut?: boolean; tombstoned?: string[]; toldAgain?: string[]; noRoom?: boolean; tellers?: Record<string, string>; blocked?: string[]; store?: DeviceLogStore; backend?: FakeBackend; signIn?: () => string | null; signInAt?: number | null
  isTrusted?: (pub: string) => boolean; signInAcct?: () => string | null; switchAccount?: (from: string, to: string) => void
  now?: () => number; seen?: () => Promise<DeviceKeysSeen | null>; log?: (line: string) => void
  /** Machine ids and the keys pinned for them. */
  pins?: Map<string, string>
  /** The rest of the group, asked what it knows; and a wait. */
  askGroup?: () => Promise<void>; sleep?: (ms: number) => Promise<void>
  /** This machine's key and id, for a test that changes them; what it keeps of its keys; and whether a new key can be taken. */
  self?: { key: { priv: Uint8Array; pub: string }; machineId: string }; ownKeys?: OwnKeysStore; replaces?: boolean
  /** Wire the backend's acknowledgements ("It's mine" shared): read and posted. */
  acks?: boolean
} = {}) {
  const backend = opts.backend ?? new FakeBackend()
  const store = opts.store ?? new DeviceLogStore(join(mkdtempSync(join(tmpdir(), 'devlog-')), 'devlog.json'))
  const calls = {
    adopt: vi.fn(), drop: vi.fn(), announce: vi.fn(), signedOut: vi.fn(), changed: vi.fn(),
    removed: vi.fn(), conflict: vi.fn(), suspend: vi.fn(), resume: vi.fn(),
    replaceKey: vi.fn((_pub: string) => opts.replaces !== false), takeBack: vi.fn(),
  }
  const ownKeys = opts.ownKeys ?? new OwnKeysStore(join(mkdtempSync(join(tmpdir(), 'own-keys-')), 'own-keys.json'))
  /** What this machine trusts "now": tests push into it to play a roster that outran the log. */
  const trusted: string[] = [...(opts.known ?? [])]
  const tombstoned = new Set(opts.tombstoned ?? [])
  /** Of those, the ones another device has a newer entry of. */
  const toldAgain = new Set(opts.toldAgain ?? [])
  const blocked = [...(opts.blocked ?? [])]
  /** The machines' keys here, as the pins keep them (machinePeers.ts). */
  const pins = opts.pins ?? new Map<string, string>()
  const former = new Map<string, FormerKey>()
  const byPerson = new Set<string>()
  const machineKeys = (): MachineKeys => new MachineKeys(new Map(pins), new Map(former), byPerson)
  const letGo = (gone: ReadonlyMap<string, FormerKey>): void => { for (const [id, was] of gone) { former.set(id, was); pins.delete(id) } }
  const syncer = new DeviceLogSyncer({
    store,
    identity: () => opts.self?.key ?? me,
    ownKeys, replaceKey: calls.replaceKey,
    signIn: () => {
      const epoch = opts.signIn?.() ?? null
      const acct = opts.signInAcct?.() ?? null
      return epoch ? { epoch, adopted: epoch.startsWith(ADOPTED_SIGN_IN), at: opts.signInAt === undefined ? 5_000 : opts.signInAt, ...(acct ? { acct } : {}) } : null
    },
    ...(opts.switchAccount ? { switchAccount: opts.switchAccount } : {}),
    self: () => ({ machineId: opts.signedOut ? null : opts.self?.machineId ?? MID_ME, label: 'my-mac' }),
    fetch: backend.fetch,
    append: backend.append,
    ...(opts.acks ? { fetchAcks: backend.fetchAcks, postAck: backend.postAck } : {}),
    adopt: (members) => {
      calls.adopt(members)
      for (const m of members) if (m.kind === 'machine' && machineKeys().takes(m.machineId, m.pub, true)) pins.set(m.machineId, m.pub)
    },
    machineKeys, letGo,
    drop: (pub, teller) => {
      tombstoned.add(pub)
      toldAgain.delete(pub)
      for (const [id, held] of pins) if (held === pub) letGo(new Map([[id, { pub, letGo: false }]]))
      calls.drop(...(teller !== null ? [pub, teller] : [pub]))
    },
    trustedNow: () => [...trusted],
    tombstoned: (pub) => tombstoned.has(pub),
    toldAgain: () => new Set(toldAgain),
    takeBack: (m) => { calls.takeBack(m.pub); return opts.noRoom !== true && toldAgain.delete(m.pub) && tombstoned.delete(m.pub) },
    teller: (pub) => opts.tellers?.[pub],
    askGroup: opts.askGroup ?? (async () => {}),
    blocked: (pub) => blocked.includes(pub),
    ...(opts.isTrusted ? { isTrusted: opts.isTrusted } : {}),
    announce: calls.announce,
    removed: calls.removed,
    conflict: calls.conflict,
    suspend: calls.suspend,
    resume: calls.resume,
    signedOut: calls.signedOut,
    changed: calls.changed,
    ...(opts.seen ? { seen: opts.seen } : {}),
    ...(opts.log ? { log: opts.log } : {}),
    now: opts.now ?? (() => 5_000),
    sleep: opts.sleep ?? (async () => {}),
  })
  return { backend, store, ownKeys, syncer, calls, trusted, tombstoned, toldAgain, blocked, pins, former, byPerson }
}

describe('DeviceLogSyncer', () => {
  let t: ReturnType<typeof setup>
  beforeEach(() => { t = setup() })

  it('registers this machine into an empty log, without announcing anything', async () => {
    await t.syncer.register()
    expect(t.backend.state.active[me.pub]).toMatchObject({ kind: 'machine', machineId: MID_ME, label: 'my-mac' })
    expect(t.store.read().state?.head).toEqual(t.backend.state.head)
    expect(t.calls.announce).not.toHaveBeenCalled()
  })

  it('does not register twice', async () => {
    await t.syncer.register()
    await t.syncer.register()
    expect(t.backend.entries).toHaveLength(1)
  })

  it('on first read of an existing log trusts every device but announces none (an old sign-in joining)', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    expect(t.calls.adopt).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ pub: box2.pub }), expect.objectContaining({ pub: phone.pub }),
    ]))
    expect(t.calls.announce).not.toHaveBeenCalled()
  })

  it('announces a device it never trusted, once, and trusts it', async () => {
    await t.syncer.register()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    await t.syncer.refresh()
    expect(t.calls.adopt).toHaveBeenLastCalledWith([expect.objectContaining({ pub: box2.pub, machineId: MID2 })])
    expect(t.calls.announce).toHaveBeenCalledOnce()
    expect(t.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ pub: box2.pub, label: 'box2' }))
  })

  it('records when it first applied a new key, ignoring the entry\'s own backdated time, and not for the first read', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    expect(t.store.read().firstSeen?.[box2.pub]).toBeUndefined()
    t.backend.add(phone, 'viewer', '', 'phone', 1) // the adding device claims it happened long ago
    await t.syncer.refresh()
    const file = t.store.read()
    expect(file.firstSeen?.[phone.pub]).toBe(5_000) // this machine's clock (setup `now`)
    expect(t.syncer.list().members.find((m) => m.pub === phone.pub)).toMatchObject({ firstSeen: 5_000, addedAt: 1 })
    expect(t.syncer.list().members.find((m) => m.pub === box2.pub)?.firstSeen).toBeUndefined()
    t.backend.removeBy(phone.pub, me)
    await t.syncer.refresh()
    expect(t.store.read().firstSeen?.[phone.pub]).toBeUndefined()
  })

  it('does not announce a device this machine already trusted before the log', async () => {
    t = setup({ known: [box2.pub] })
    await t.syncer.register()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    expect(t.calls.adopt).toHaveBeenCalled()
    expect(t.calls.announce).not.toHaveBeenCalled()
  })

  it('forgets a removed device', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.removeBy(box2.pub, me)
    await t.syncer.refresh()
    expect(t.calls.drop).toHaveBeenCalledWith(box2.pub, '')
  })

  it('signs out when its own key is removed', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.removeBy(me.pub, box2)
    await t.syncer.refresh()
    expect(t.calls.signedOut).toHaveBeenCalled()
  })

  it('removes a device with an entry it signs, and drops it at once', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    expect(await t.syncer.remove(box2.pub)).toEqual({ ok: true })
    expect(t.backend.state.active[box2.pub]).toBeUndefined()
    expect(t.backend.entries.at(-1)).toMatchObject({ op: 'remove', pub: box2.pub, signer: me.pub })
    expect(t.calls.drop).toHaveBeenCalledWith(box2.pub)
  })

  it('two removals of one key at once append one entry', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    const [a, b] = await Promise.all([t.syncer.remove(box2.pub), t.syncer.remove(box2.pub)])
    expect(a).toEqual({ ok: true })
    expect(b).toEqual({ ok: true })
    expect(t.backend.entries.filter((e) => e.op === 'remove')).toHaveLength(1)
  })

  it('retries an append that lost the race to another device', async () => {
    await t.syncer.refresh()
    // Another device appends between this machine's read and its append.
    const original = t.backend.append.getMockImplementation()!
    t.backend.append.mockImplementationOnce(async (e) => { t.backend.add(phone, 'viewer', '', 'phone'); return original(e) })
    await t.syncer.register()
    expect(t.backend.state.active[me.pub]).toBeDefined()
    expect(t.backend.append).toHaveBeenCalledTimes(2)
  })

  it('writes a removal the trust group made before the log into the log', async () => {
    t = setup({ tombstoned: [box2.pub] })
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    await vi.waitFor(() => expect(t.backend.state.removed).toContain(box2.pub))
    expect(t.calls.adopt.mock.calls.flat(2).some((m: { pub: string }) => m.pub === box2.pub)).toBe(false)
  })

  it('never adopts a key this machine unpaired locally', async () => {
    t = setup({ blocked: [box2.pub] })
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    expect(t.calls.adopt.mock.calls.flat(2).some((m: { pub: string }) => m.pub === box2.pub)).toBe(false)
  })

  describe('a backend that lies', () => {
    beforeEach(async () => {
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
    })

    it('freezes on a rewritten log and adds nothing more from it', async () => {
      const forged = new FakeBackend()
      forged.add(box2, 'machine', MID2, 'box2')
      forged.add(evil, 'viewer', '', 'evil')
      forged.add(phone, 'viewer', '', 'phone')
      t.backend.lie = forged.entries
      await t.syncer.refresh()
      expect(t.store.read().frozen?.reason).toBe('fork')
      expect(t.calls.adopt.mock.calls.flat(2).some((m: { pub: string }) => m.pub === evil.pub)).toBe(false)
      expect(t.syncer.list().frozen).not.toBeNull()
    })

    it('freezes on a log rolled back behind what it verified', async () => {
      t.backend.lie = t.backend.entries.slice(0, 1)
      await t.syncer.refresh()
      expect(t.store.read().frozen?.reason).toBe('rollback')
    })

    it('still honours a removal signed by a trusted key while frozen', async () => {
      t.backend.lie = t.backend.entries.slice(0, 1)
      await t.syncer.refresh()
      t.backend.lie = null
      t.backend.removeBy(box2.pub, me)
      await t.syncer.refresh()
      expect(t.calls.drop).toHaveBeenCalledWith(box2.pub, '')
      expect(t.store.read().frozen).not.toBeNull()
    })

    it('heals a freeze from a page that claimed a head past its entries, once the backend serves them (#1789)', async () => {
      // A device registers between the backend's two reads: the page says the log reaches it, and carries no entry for it.
      t.backend.add(phone, 'viewer', '', 'phone')
      const real = t.backend.fetch.getMockImplementation()!
      t.backend.fetch.mockImplementationOnce(async (since: number) => ({ ...(await real(since))!, entries: [] }))
      await t.syncer.refresh()
      expect(t.store.read().frozen?.reason).toBe('invalid')
      expect(t.calls.adopt.mock.calls.flat(2).some((m: { pub: string }) => m.pub === phone.pub)).toBe(false)
      // The fixed backend serves the entry: it continues the chain this machine verified, so the freeze is over.
      await t.syncer.refresh()
      expect(t.store.read().frozen).toBeNull()
      expect(t.store.read().state?.head).toEqual(t.backend.state.head)
      expect(t.calls.adopt.mock.calls.flat(2).some((m: { pub: string }) => m.pub === phone.pub)).toBe(true)
    })

    it('stays frozen as invalid while what the backend serves does not check out', async () => {
      t.backend.add(phone, 'viewer', '', 'phone')
      const real = t.backend.fetch.getMockImplementation()!
      t.backend.fetch.mockImplementationOnce(async (since: number) => ({ ...(await real(since))!, entries: [] }))
      await t.syncer.refresh()
      expect(t.store.read().frozen?.reason).toBe('invalid')
      // Entries that do not continue the verified chain: a forged log ahead of it.
      const forged = new FakeBackend()
      forged.add(evil, 'viewer', '', 'evil')
      forged.add(phone, 'viewer', '', 'phone')
      forged.add(box2, 'machine', MID2, 'box2')
      t.backend.lie = forged.entries
      await t.syncer.refresh()
      expect(t.store.read().frozen?.reason).toBe('invalid')
      expect(t.calls.adopt.mock.calls.flat(2).some((m: { pub: string }) => m.pub === evil.pub)).toBe(false)
    })

    it('shows what trusting the log again changes, and does it only when confirmed', async () => {
      t.backend.lie = t.backend.entries.slice(0, 1)
      await t.syncer.refresh()
      t.backend.lie = null
      t.backend.add(phone, 'viewer', '', 'phone')
      const preview = await t.syncer.rebaseline(false)
      expect((preview as DeviceLogRebaseline).added.map((m) => m.pub)).toEqual([phone.pub])
      expect(t.store.read().frozen).not.toBeNull()
      await t.syncer.rebaseline(true)
      expect(t.store.read().frozen).toBeNull()
      expect(t.store.read().state?.head).toEqual(t.backend.state.head)
    })
  })

  describe('gossip over group_sync', () => {
    beforeEach(async () => {
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
    })

    it('sends its head', () => {
      expect(t.syncer.gossip()).toMatchObject({ head: t.backend.state.head, frozen: false })
    expect(t.syncer.gossip()?.hashes).toEqual(t.backend.state.hashes.map((hash, i) => ({ seq: i + 1, hash })))
    })

    it('freezes when a peer holds a different entry at a position it verified', () => {
      const other = new FakeBackend()
      other.add(evil, 'viewer', '', 'evil')
      other.add(phone, 'viewer', '', 'phone')
      t.syncer.heard(box2.pub, { head: other.state.head })
      expect(t.store.read().frozen?.reason).toBe('fork')
    })

    it('hands a peer that is behind the entries it lacks', () => {
      const answer = t.syncer.heard(box2.pub, { head: { seq: 1, hash: t.backend.state.hashes[0] } })
      expect((answer?.tail as DevLogEntry[]).map((e) => e.seq)).toEqual([2])
    })

    it('takes a removal the backend held back from a peer that is ahead, then freezes on the rollback', async () => {
      const heldBack = t.backend.removeBy(box2.pub, me)
      t.backend.lie = t.backend.entries.slice(0, 2)
      t.syncer.heard(box2.pub, { head: t.backend.state.head, tail: [heldBack] })
      expect(t.calls.drop).toHaveBeenCalledWith(box2.pub, '')
      await t.syncer.refresh()
      expect(t.store.read().frozen?.reason).toBe('rollback')
    })

    /** Hold the next fetch's answer (taken when it is asked) until `release()`. */
    const holdNextFetch = (): (() => void) => {
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const real = t.backend.fetch.getMockImplementation()!
      t.backend.fetch.mockImplementationOnce(async (since) => { const got = await real(since); await gate; return got })
      return release
    }
    const headAt = (seq: number) => applyDevLogEntries(emptyDevLogState(ACCT), t.backend.entries.slice(0, seq)).state.head

    it('reads a page again when a peer moved the log while it was on its way, rather than calling it a fork', async () => {
      const viaPeer = t.backend.add(phone, 'viewer', '', 'phone')
      t.backend.add(key(5), 'viewer', '', 'tablet')
      const release = holdNextFetch()
      const refreshed = t.syncer.refresh() // asks for everything after seq 2
      t.syncer.heard(box2.pub, { head: headAt(3), tail: [viaPeer] })
      release()
      await refreshed
      expect(t.store.read().frozen).toBeNull()
      expect(t.store.read().state?.head).toEqual(t.backend.state.head)
      expect(t.calls.announce.mock.calls.map(([m]) => m.label)).toEqual(['phone', 'tablet'])
    })

    it('reads a page again when a peer moved the log past it, rather than calling it a rollback', async () => {
      t.backend.add(phone, 'viewer', '', 'phone')
      const release = holdNextFetch() // the backend's answer stops at seq 3
      const refreshed = t.syncer.refresh()
      t.backend.add(key(5), 'viewer', '', 'tablet')
      t.syncer.heard(box2.pub, { head: t.backend.state.head, tail: t.backend.entries.slice(2) })
      release()
      await refreshed
      expect(t.store.read().frozen).toBeNull()
      expect(t.store.read().state?.head).toEqual(t.backend.state.head)
      expect(t.calls.announce.mock.calls.map(([m]) => m.label)).toEqual(['phone', 'tablet'])
    })

    it('lists machines that say their log is frozen', () => {
      t.syncer.heard(box2.pub, { head: t.backend.state.head, frozen: true })
      expect(t.syncer.list().frozenPeers).toEqual(['box2'])
    })
  })

  it('does nothing without a backend log (an older backend)', async () => {
    t.backend.offline = true
    await t.syncer.register()
    expect(t.store.read().state).toBeNull()
    expect(t.calls.adopt).not.toHaveBeenCalled()
  })
})

describe('DeviceLogSyncer — a key the log has and this machine does not trust', () => {
  const adopted = (t: ReturnType<typeof setup>): string[] => t.calls.adopt.mock.calls.flat(2).map((m: { pub: string }) => m.pub)
  it('trustFromLog trusts a key on the log even when the head has not moved since it was read', async () => {
    const t = setup()
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    t.calls.adopt.mockClear()
    // The head is the one already verified: reading the log adopts nothing, the key is trusted all the same.
    await t.syncer.refresh()
    expect(t.calls.adopt).not.toHaveBeenCalled()
    expect(await t.syncer.trustFromLog(phone.pub)).toBe('trusted')
    expect(adopted(t)).toEqual([phone.pub])
    expect(t.calls.announce).not.toHaveBeenCalled()
    expect(await t.syncer.trustFromLog(me.pub)).toBe('self')
  })

  it('trustFromLog reads the log first: a key added since the last read is trusted', async () => {
    const t = setup()
    await t.syncer.register()
    t.backend.add(phone, 'viewer', '', 'phone')
    expect(await t.syncer.trustFromLog(phone.pub)).toBe('trusted')
    expect(adopted(t)).toContain(phone.pub)
  })

  it('trustFromLog reads again after a read that was already on its way', async () => {
    const t = setup()
    await t.syncer.register()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const fetch = t.backend.fetch.getMockImplementation()!
    t.backend.fetch.mockImplementationOnce(async (since) => { const got = await fetch(since); await gate; return got })
    const earlier = t.syncer.refresh()
    t.backend.add(phone, 'viewer', '', 'phone')
    const outcome = t.syncer.trustFromLog(phone.pub)
    release()
    await earlier
    expect(await outcome).toBe('trusted')
  })

  it('trustFromLog says why a key is not trusted', async () => {
    const t = setup({ blocked: [box2.pub], tombstoned: [phone.pub] })
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    // Read, not registered: with this machine on the log, it would write the tombstone into it.
    await t.syncer.refresh()
    t.calls.adopt.mockClear()
    expect(await t.syncer.trustFromLog(evil.pub)).toBe('absent')
    expect(await t.syncer.trustFromLog(box2.pub)).toBe('blocked')
    expect(await t.syncer.trustFromLog(phone.pub)).toBe('tombstoned')
    t.store.write({ ...t.store.read(), suspended: [phone.pub] })
    expect(await t.syncer.trustFromLog(phone.pub)).toBe('suspended')
    expect(t.calls.adopt).not.toHaveBeenCalled()
  })

  it('trustFromLog trusts nothing from a frozen log, and nothing without one', async () => {
    const offline = setup()
    offline.backend.offline = true
    expect(await offline.syncer.trustFromLog(phone.pub)).toBe('unavailable')
    const t = setup()
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    t.backend.lie = t.backend.entries.slice(0, 1)
    await t.syncer.refresh()
    expect(t.store.read().frozen?.reason).toBe('rollback')
    t.calls.adopt.mockClear()
    expect(await t.syncer.trustFromLog(phone.pub)).toBe('frozen')
    expect(t.calls.adopt).not.toHaveBeenCalled()
  })

  it('every read trusts again an active key this machine does not trust, and announces nothing', async () => {
    const trusted = new Set<string>()
    const t = setup({ isTrusted: (pub) => trusted.has(pub) })
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    // The adoption trusted box2; phone's was lost (a crash between the head and the trust).
    trusted.add(box2.pub)
    t.calls.adopt.mockClear()
    await t.syncer.refresh()
    expect(t.calls.adopt).toHaveBeenCalledOnce()
    expect(adopted(t)).toEqual([phone.pub])
    expect(t.calls.announce).not.toHaveBeenCalled()
    trusted.add(phone.pub)
    t.calls.adopt.mockClear()
    await t.syncer.refresh()
    expect(t.calls.adopt).not.toHaveBeenCalled()
  })

  it('trusts again no key that is blocked, tombstoned or suspended, nor from a frozen log', async () => {
    const t = setup({ isTrusted: () => false, blocked: [box2.pub], tombstoned: [phone.pub] })
    const viewer = key(4)
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.add(evil, 'viewer', '', 'evil')
    t.backend.add(viewer, 'viewer', '', 'viewer')
    // Read, not registered: with this machine on the log, it would write the tombstone into it. That this
    // machine's own key is never trusted again is the test above (it is on the log there).
    await t.syncer.refresh()
    t.store.write({ ...t.store.read(), suspended: [evil.pub] })
    expect(t.store.read().state!.active[phone.pub]).toBeDefined()
    t.calls.adopt.mockClear()
    await t.syncer.refresh()
    expect(adopted(t)).toEqual([viewer.pub])
    t.backend.lie = t.backend.entries.slice(0, 1)
    await t.syncer.refresh()
    expect(t.store.read().frozen).not.toBeNull()
    t.calls.adopt.mockClear()
    await t.syncer.refresh()
    expect(t.calls.adopt).not.toHaveBeenCalled()
  })
})

const hashesOf = (state: DevLogState) => state.hashes.map((hash, i) => ({ seq: i + 1, hash }))
const MID_HOLDER = MID_ME

describe('DeviceLogSyncer — what is new, and what stays visible', () => {
  let t: ReturnType<typeof setup>
  beforeEach(() => { t = setup() })

  it('announces a key the roster already held before the log read that adds it, once, and keeps it pending', async () => {
    await t.syncer.register()
    t.trusted.push(box2.pub) // the trust group spread it before this machine read the entry
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    await t.syncer.refresh()
    expect(t.calls.announce).toHaveBeenCalledOnce()
    expect(t.store.read().pending).toEqual([box2.pub])
    expect(t.syncer.list()).toMatchObject({ pending: [box2.pub] })
    expect(t.syncer.list().members.find((m) => m.pub === box2.pub)?.pending).toBe(true)
  })

  it('does the same when the entry arrives in a peer\'s tail, with the roster already ahead', async () => {
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    t.trusted.push(box2.pub)
    const entry = t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.offline = true
    t.syncer.heard(phone.pub, { head: t.backend.state.head, tail: [entry] })
    expect(t.calls.announce).toHaveBeenCalledOnce()
    expect(t.store.read().pending).toEqual([box2.pub])
  })

  it('a first read of an existing log announces nothing, reports the baseline and the joined point', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.refresh()
    expect(t.calls.announce).not.toHaveBeenCalled()
    expect(t.syncer.list()).toMatchObject({ baselineSeen: false, joinedSeq: 2, pending: [] })
  })

  it('an empty first log still announces the first device added later', async () => {
    await t.syncer.refresh()
    expect(t.store.read()).toMatchObject({ joinedSeq: 0 })
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    expect(t.calls.announce).toHaveBeenCalledOnce()
  })

  it('a key trusted when this machine joined never becomes pending', async () => {
    t = setup({ known: [box2.pub] })
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.refresh()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    expect(t.store.read().pending).toEqual([])
    expect(t.calls.announce).not.toHaveBeenCalled()
  })

  it('pending survives a new syncer on the same store; dismiss clears one, all, and the baseline', async () => {
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(evil, 'viewer', '', 'evil')
    await t.syncer.refresh()
    const again = setup({ store: t.store, backend: t.backend })
    expect(again.syncer.list().pending).toEqual([box2.pub, evil.pub])
    again.syncer.dismiss({ pub: box2.pub })
    expect(t.store.read().pending).toEqual([evil.pub])
    expect(again.syncer.list().baselineSeen).toBe(false)
    again.syncer.dismiss({ baseline: true })
    expect(t.store.read()).toMatchObject({ pending: [evil.pub], baselineSeen: true })
    again.syncer.dismiss()
    expect(t.store.read().pending).toEqual([])
    expect(again.calls.changed).toHaveBeenCalled()
  })

  it('a rebaseline replay does not announce what was announced already', async () => {
    await t.syncer.register()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    t.backend.lie = t.backend.entries.slice(0, 1)
    await t.syncer.refresh()
    t.backend.lie = null
    await t.syncer.rebaseline(true)
    expect(t.calls.announce).toHaveBeenCalledOnce()
    expect(t.store.read().announced).toEqual([box2.pub])
  })

  it('migrates a file from before the joined point: nothing up to notifiedUpTo is announced again', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.add(evil, 'viewer', '', 'evil')
    await t.syncer.register()
    const file = t.store.read()
    // What a client that predates the marks left behind, at seq 3.
    t.store.write({ state: file.state, recent: file.recent, frozen: null, notifiedUpTo: 3 })
    expect(t.store.read().joinedSeq).toBeUndefined()
    t.backend.add(key(7), 'viewer', '', 'late')
    await t.syncer.refresh()
    expect(t.calls.announce).toHaveBeenCalledOnce()
    expect(t.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ label: 'late' }))
    expect(t.store.read()).toMatchObject({ joinedSeq: 3, baselineSeen: true })
  })

  it('a downgrade that strips the marks mid-run re-announces nothing it announced before', async () => {
    await t.syncer.register()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    const file = t.store.read()
    t.store.write({ state: file.state, recent: file.recent, frozen: null, notifiedUpTo: file.notifiedUpTo })
    await t.syncer.refresh()
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.refresh()
    expect(t.calls.announce).toHaveBeenCalledTimes(2)
    expect(t.calls.announce.mock.calls.map(([m]) => m.pub)).toEqual([box2.pub, phone.pub])
  })

  it('a signed-in-to-another-account read starts the marks over', async () => {
    const who = { user: 'u1' }
    const s = setup({ signIn: () => who.user })
    s.backend.add(box2, 'machine', MID2, 'box2')
    await s.syncer.register()
    const file = s.store.read()
    s.store.write({ ...file, state: { ...file.state!, acct: 'other' }, pending: ['x'], suspended: ['y'] })
    who.user = 'u2'
    await s.syncer.refresh()
    expect(s.store.read()).toMatchObject({ pending: [], suspended: [], baselineSeen: false })
  })

  it('without a sign-in at hand, an account flip from the backend freezes and never starts over', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    const file = t.store.read()
    t.store.write({ ...file, state: { ...file.state!, acct: 'other' }, pending: ['x'] })
    await t.syncer.refresh()
    expect(t.store.read()).toMatchObject({ pending: ['x'], frozen: { reason: 'invalid' }, state: { acct: 'other' } })
  })

  describe('the local sign-in decides when the log starts over, never the backend', () => {
    const wrongAcct = async (): Promise<DeviceLogFetched> => ({ acct: 'x', head: emptyDevLogState('x').head, entries: [] })

    it('a backend that flips the account id and back keeps a fork\'s marks', async () => {
      let user = 'u1'
      const s = setup({ signIn: () => user })
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      s.backend.add(phone, 'viewer', '', 'phone')
      await s.syncer.refresh()
      s.store.update((f) => ({ ...f, suspended: [phone.pub] }))
      expect(s.store.read().pending).toContain(phone.pub)
      s.backend.fetch.mockImplementationOnce(wrongAcct)
      await s.syncer.refresh()
      expect(s.store.read().frozen?.reason).toBe('invalid')
      await s.syncer.refresh() // the real log again
      expect(s.store.read()).toMatchObject({ suspended: [phone.pub], pending: [phone.pub], frozen: { reason: 'invalid' } })
      expect(s.store.read().state?.acct).toBe(ACCT)
      expect(s.syncer.list().members.find((m) => m.pub === phone.pub)).toMatchObject({ suspended: true, pending: true })
    })

    /** Signed in as `user` on the account the backend at hand serves; `serve` points `fetch` elsewhere. */
    const signedIn = () => {
      const who = { user: 'u1' }
      const s = setup({ signIn: () => who.user })
      const real = s.backend.fetch.getMockImplementation()!
      const serve = (b: FakeBackend | null): void => { s.backend.fetch.mockImplementation(b ? b.fetch : real) }
      return { s, who, serve }
    }
    /** A fork suspended `phone`, still pending, and the list is frozen on it. */
    const forked = async (s: ReturnType<typeof setup>): Promise<void> => {
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      s.backend.add(phone, 'viewer', '', 'phone')
      await s.syncer.refresh()
      s.store.update((f) => ({ ...f, suspended: [phone.pub], frozen: { reason: 'fork', at: 1, lastGoodHead: f.state!.head } }))
    }

    it('a new sign-in id on the same account (a new machine id, a re-login) keeps the file and its marks', async () => {
      const { s, who } = signedIn()
      await forked(s)
      who.user = 'u2'
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ owner: 'u2', suspended: [phone.pub], pending: [phone.pub], frozen: { reason: 'fork' } })
      expect(s.store.read().joinedSeq).toBe(1)
      // That sign-in is the file's now: the backend flipping the account freezes, never starts over.
      s.store.update((f) => ({ ...f, frozen: null }))
      s.backend.fetch.mockImplementationOnce(wrongAcct)
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ suspended: [phone.pub], pending: [phone.pub], frozen: { reason: 'invalid' } })
    })

    it('a sign-in the backend forced, onto a made-up account and back, gives the first account its marks back', async () => {
      const { s, who, serve } = signedIn()
      await forked(s)
      // Signed out by the backend, signed in again by hand — and told it is another account, whose
      // log has the suspended key in it.
      const fake = FakeBackend.of('x')
      fake.add(phone, 'viewer', '', 'phone')
      fake.add(evil, 'viewer', '', 'evil')
      who.user = 'u2'
      serve(fake)
      s.calls.adopt.mockClear()
      await s.syncer.refresh()
      expect(s.store.read().state?.acct).toBe('x')
      const adopted = s.calls.adopt.mock.calls.flatMap(([ms]) => ms.map((m: { pub: string }) => m.pub))
      expect(adopted).toContain(evil.pub)
      expect(adopted).not.toContain(phone.pub)
      expect(s.syncer.suspendedKeys()).toContain(phone.pub)
      // And again, back to the real account.
      who.user = 'u3'
      serve(null)
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({
        owner: 'u3', state: { acct: ACCT }, suspended: [phone.pub], pending: [phone.pub], frozen: { reason: 'fork' }, joinedSeq: 1,
      })
    })

    it('a sign-in by hand to another account starts it fresh, and switching back restores the first', async () => {
      const { s, who, serve } = signedIn()
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      s.backend.add(phone, 'viewer', '', 'phone')
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ owner: 'u1', pending: [phone.pub] })
      const other = FakeBackend.of('acct-2')
      other.add(key(7), 'machine', 'c'.repeat(32), 'theirs')
      who.user = 'u2'
      serve(other)
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ owner: 'u2', state: { acct: 'acct-2' }, pending: [], baselineSeen: false })
      who.user = 'u3'
      serve(null)
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ owner: 'u3', state: { acct: ACCT, head: s.backend.state.head }, pending: [phone.pub] })
      expect(s.calls.announce).toHaveBeenCalledTimes(1)
    })

    it('an adopted sign-in (from before epochs) takes the file over but never starts one', async () => {
      const { s, who } = signedIn()
      await forked(s)
      who.user = `${ADOPTED_SIGN_IN}z`
      s.backend.fetch.mockImplementationOnce(wrongAcct)
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ owner: 'u1', state: { acct: ACCT }, suspended: [phone.pub], pending: [phone.pub] })
      await s.syncer.refresh()
      expect(s.store.read().owner).toBe(`${ADOPTED_SIGN_IN}z`)
    })

    it('a file from before it recorded its sign-in starts over for a sign-in by hand to another account', async () => {
      const { s, serve } = signedIn()
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      s.store.update((f) => { const { owner: _o, ...rest } = f; return { ...rest, pending: ['x'] } })
      serve(FakeBackend.of('acct-2'))
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ owner: 'u1', state: { acct: 'acct-2' }, pending: [], frozen: null })
    })

    it('no sign-in id at hand (the daemon reading before its session got one) never starts over on an account flip', async () => {
      const { s, who } = signedIn()
      await forked(s)
      s.store.update((f) => ({ ...f, frozen: null }))
      const none = who as { user: string | null }
      none.user = null
      s.backend.fetch.mockImplementationOnce(wrongAcct)
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({
        owner: 'u1', state: { acct: ACCT }, suspended: [phone.pub], pending: [phone.pub], frozen: { reason: 'invalid' }, joinedSeq: 1,
      })
    })

    it('a file from before it recorded its sign-in belongs to the current one', async () => {
      const s = setup({ signIn: () => 'u1' })
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      s.store.update((f) => { const { owner: _o, ...rest } = f; return { ...rest, pending: ['x'] } })
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ owner: 'u1', pending: ['x'] })
    })
  })

  it('a rebaseline during the history walk does not freeze the fresh log', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    const alt = new FakeBackend()
    alt.add(evil, 'viewer', '', 'evil')
    alt.add(me, 'machine', MID_ME, 'my-mac')
    const real = t.backend.fetch.getMockImplementation()!
    t.backend.fetch.mockImplementation(async (since) => {
      // The person confirms a review while this page is on its way: the file, and what the backend
      // serves, are another list now.
      if (since === 0) { t.store.update((f) => ({ ...f, state: alt.state })); t.backend.lie = alt.entries }
      return real(since)
    })
    const h = await t.syncer.history()
    expect(t.store.read().frozen).toBeNull()
    expect(h.complete).toBe(false)
  })

  it('a peer tail that arrives while the first read is still open announces nothing', async () => {
    const s = setup()
    s.backend.add(box2, 'machine', MID2, 'box2')
    s.backend.add(phone, 'viewer', '', 'phone')
    s.backend.add(evil, 'viewer', '', 'evil')
    const real = s.backend.fetch.getMockImplementation()!
    // The first read comes in one entry at a time; between its pages a peer hands over the rest.
    s.backend.fetch.mockImplementationOnce(async (since) => { const g = await real(since); return g && { ...g, entries: g.entries.slice(0, 1) } })
    s.backend.fetch.mockImplementationOnce(async (since) => {
      s.syncer.heard(box2.pub, { head: s.backend.state.head, frozen: false, tail: s.backend.entries.slice(1) })
      return real(since)
    })
    await s.syncer.refresh()
    expect(s.calls.announce).not.toHaveBeenCalled()
    expect(s.store.read()).toMatchObject({ joinedSeq: 3, pending: [] })
    expect(s.store.read().joining).toBeUndefined()
    s.backend.add(key(7), 'viewer', '', 'later')
    await s.syncer.refresh()
    expect(s.calls.announce).toHaveBeenCalledTimes(1)
  })

  it('a first read the backend cuts short ends the joining: what it held back is news', async () => {
    const s = setup()
    s.backend.add(box2, 'machine', MID2, 'box2')
    s.backend.add(phone, 'viewer', '', 'phone')
    s.backend.add(evil, 'viewer', '', 'evil')
    const real = s.backend.fetch.getMockImplementation()!
    s.backend.fetch.mockImplementationOnce(async (since) => { const g = await real(since); return g && { ...g, entries: g.entries.slice(0, 1) } })
    s.backend.fetch.mockImplementationOnce(async () => null)
    await s.syncer.refresh()
    expect(s.store.read()).toMatchObject({ joinedSeq: 1, pending: [] })
    expect(s.store.read().joining).toBeUndefined()
    s.syncer.heard(box2.pub, { head: s.backend.state.head, frozen: false, tail: s.backend.entries.slice(1) })
    expect(s.calls.announce.mock.calls.map(([m]) => m.pub)).toEqual([phone.pub, evil.pub])
    expect(s.store.read()).toMatchObject({ joinedSeq: 1, pending: [phone.pub, evil.pub] })
  })

  it('"Got it" on the already-on-your-account list ends the joining', async () => {
    const s = setup()
    s.backend.add(box2, 'machine', MID2, 'box2')
    s.backend.add(evil, 'viewer', '', 'evil')
    const real = s.backend.fetch.getMockImplementation()!
    s.backend.fetch.mockImplementationOnce(async (since) => { const g = await real(since); return g && { ...g, entries: g.entries.slice(0, 1) } })
    s.backend.fetch.mockImplementationOnce(async (since) => { s.syncer.dismiss({ baseline: true }); return real(since) })
    await s.syncer.refresh()
    expect(s.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ pub: evil.pub }))
    expect(s.store.read()).toMatchObject({ joinedSeq: 1, pending: [evil.pub], baselineSeen: true })
  })

  it('a key taken into an acknowledged already-on-your-account list shows that list again', async () => {
    const s = setup()
    s.backend.add(box2, 'machine', MID2, 'box2')
    s.backend.add(evil, 'viewer', '', 'evil')
    const real = s.backend.fetch.getMockImplementation()!
    s.backend.fetch.mockImplementationOnce(async (since) => { const g = await real(since); return g && { ...g, entries: g.entries.slice(0, 1) } })
    s.backend.fetch.mockImplementationOnce(async (since) => {
      // Acknowledged by a client that did not end the joining.
      s.store.update((f) => ({ ...f, baselineSeen: true }))
      return real(since)
    })
    await s.syncer.refresh()
    expect(s.calls.announce).not.toHaveBeenCalled()
    expect(s.store.read()).toMatchObject({ joinedSeq: 2, baselineSeen: false })
    expect(s.syncer.list().baseline).toContain(evil.pub)
  })

  describe('every write path keeps the marks', () => {
    beforeEach(async () => {
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
    })

    it('accept', async () => {
      t.store.update((f) => ({ ...f, preLog: ['pre'], baselineSeen: false }))
      t.backend.add(phone, 'viewer', '', 'phone')
      await t.syncer.refresh()
      expect(t.store.read()).toMatchObject({ joinedSeq: 1, preLog: ['pre'], baselineSeen: false, pending: [phone.pub] })
    })

    it('freeze', async () => {
      t.store.update((f) => ({ ...f, preLog: ['pre'], baselineSeen: false }))
      t.backend.lie = t.backend.entries.slice(0, 1)
      await t.syncer.refresh()
      expect(t.store.read()).toMatchObject({ joinedSeq: 1, preLog: ['pre'], baselineSeen: false })
      expect(t.store.read().frozen).not.toBeNull()
    })

    it('loose removals', async () => {
      t.store.update((f) => ({ ...f, preLog: ['pre'], baselineSeen: false }))
      t.backend.lie = t.backend.entries.slice(0, 1)
      await t.syncer.refresh()
      t.backend.lie = null
      const removal = t.backend.removeBy(box2.pub, me)
      await t.syncer.refresh()
      expect(t.store.read()).toMatchObject({ joinedSeq: 1, preLog: ['pre'], baselineSeen: false })
      expect(t.store.read().looseRemoved).toEqual([removal])
      expect(t.store.read().recent.map((e) => e.seq)).toEqual([1, 2])
    })

    it('rebaseline', async () => {
      t.store.update((f) => ({ ...f, preLog: ['pre'], baselineSeen: false, suspended: [box2.pub] }))
      t.backend.lie = t.backend.entries.slice(0, 1)
      await t.syncer.refresh()
      await t.syncer.rebaseline(true)
      expect(t.store.read()).toMatchObject({ joinedSeq: 1, preLog: ['pre'], baselineSeen: false, suspended: [], looseRemoved: [] })
      expect(t.calls.resume).toHaveBeenCalledOnce()
    })

    it('register conflict', async () => {
      const taken = setup()
      taken.backend.add(box2, 'machine', MID_HOLDER, 'old-install')
      await taken.syncer.refresh()
      taken.store.update((f) => ({ ...f, preLog: ['pre'] }))
      await taken.syncer.register()
      expect(taken.store.read()).toMatchObject({ joinedSeq: 1, preLog: ['pre'], baselineSeen: false, conflict: { pub: box2.pub } })
    })

    it('dismiss', () => {
      t.store.update((f) => ({ ...f, preLog: ['pre'] }))
      t.syncer.dismiss({ pub: box2.pub })
      expect(t.store.read()).toMatchObject({ joinedSeq: 1, preLog: ['pre'], baselineSeen: false })
    })
  })
})

describe('DeviceLogSyncer — removal notices', () => {
  let t: ReturnType<typeof setup>
  beforeEach(async () => {
    t = setup()
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
  })

  it('says nothing about a removal this device signed, or one before it joined', async () => {
    t.backend.removeBy(box2.pub, me)
    await t.syncer.refresh()
    expect(t.calls.removed).not.toHaveBeenCalled()
  })

  it('a device that removed itself is "signed out"', async () => {
    t.syncer.dismiss()
    t.backend.removeBy(box2.pub, box2)
    await t.syncer.refresh()
    expect(t.calls.removed).toHaveBeenCalledWith(expect.objectContaining({ pub: box2.pub, label: 'box2', selfRemoved: true, signerPending: false }))
  })

  it('a removal by a device that was already trusted is a normal notice naming the signer', async () => {
    t.syncer.dismiss()
    t.backend.removeBy(box2.pub, phone)
    await t.syncer.refresh()
    expect(t.calls.removed).toHaveBeenCalledWith(expect.objectContaining({
      pub: box2.pub, signer: phone.pub, signerLabel: 'phone', selfRemoved: false, signerPending: false, kind: 'machine',
    }))
  })

  it('is red when the signer is itself a new device nobody looked at', async () => {
    t.backend.removeBy(phone.pub, box2)
    await t.syncer.refresh()
    expect(t.calls.removed).toHaveBeenCalledWith(expect.objectContaining({ pub: phone.pub, signer: box2.pub, signerPending: true, signerLabel: 'box2' }))
  })

  it('also fires for a removal applied while frozen, and keeps it for the history', async () => {
    t.backend.lie = t.backend.entries.slice(0, 2)
    await t.syncer.refresh()
    t.backend.lie = null
    t.backend.removeBy(phone.pub, box2)
    await t.syncer.refresh()
    expect(t.calls.removed).toHaveBeenCalledWith(expect.objectContaining({ pub: phone.pub, signerPending: true }))
    expect(t.store.read().looseRemoved?.[0]).toMatchObject({ op: 'remove', pub: phone.pub })
  })
})

describe('DeviceLogSyncer — another key holds this machine\'s id', () => {
  it('records the conflict once (neutral when the holder predates joining), and shows it while the holder is active', async () => {
    const t = setup()
    t.backend.add(box2, 'machine', MID_HOLDER, 'old-install')
    await t.syncer.register()
    await t.syncer.register()
    expect(t.calls.conflict).toHaveBeenCalledOnce()
    expect(t.calls.conflict).toHaveBeenCalledWith(expect.objectContaining({ pub: box2.pub, label: 'old-install', afterJoin: false }))
    expect(t.syncer.list().conflict).toMatchObject({ pub: box2.pub, afterJoin: false })
    expect(t.backend.append).not.toHaveBeenCalled()
  })

  it('is afterJoin when the holder joined after this machine read the log', async () => {
    const t = setup()
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.refresh()
    t.backend.add(box2, 'machine', MID_HOLDER, 'new-install')
    await t.syncer.register()
    expect(t.calls.conflict).toHaveBeenCalledWith(expect.objectContaining({ afterJoin: true }))
  })

  it('names the holder by its fingerprint in the log, never the name a person gave it', async () => {
    const lines: string[] = []
    const before = setup({ log: (l) => lines.push(l) })
    before.backend.add(box2, 'machine', MID_HOLDER, 'sentinel-old')
    await before.syncer.register()
    const after = setup({ log: (l) => lines.push(l) })
    after.backend.add(phone, 'viewer', '', 'phone')
    await after.syncer.refresh()
    after.backend.add(box2, 'machine', MID_HOLDER, 'sentinel-new')
    await after.syncer.register()
    expect(after.calls.conflict).toHaveBeenCalledWith(expect.objectContaining({ label: 'sentinel-new' }))
    expect(lines.join('\n')).not.toContain('sentinel')
    const who = fingerprint(b64d(box2.pub))
    expect(lines.filter((l) => l.includes(`by another key on your account: ${who} — `))).toHaveLength(1)
    expect(lines.filter((l) => l.includes(`after it joined: ${who} — `))).toHaveLength(1)
  })

  it('clears when the holder is removed, and this machine registers itself', async () => {
    const t = setup()
    t.backend.add(box2, 'machine', MID_HOLDER, 'old-install')
    await t.syncer.register()
    t.backend.removeBy(box2.pub, box2)
    await t.syncer.refresh()
    await vi.waitFor(() => expect(t.backend.state.active[me.pub]).toBeDefined())
    expect(t.store.read().conflict).toBeUndefined()
    expect(t.syncer.list().conflict).toBeNull()
  })
})

describe('DeviceLogSyncer — a fork', () => {
  let t: ReturnType<typeof setup>
  let other: FakeBackend
  beforeEach(async () => {
    t = setup()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register() // box2 (1), me (2)
    t.backend.add(phone, 'viewer', '', 'phone') // 3: new since joining
    await t.syncer.refresh()
    other = new FakeBackend()
    other.add(box2, 'machine', MID2, 'box2')
    other.add(evil, 'viewer', '', 'evil')
    other.add(phone, 'viewer', '', 'phone')
  })

  it('suspends only the new keys at or after the split, and tells the group syncer', () => {
    t.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
    expect(t.store.read().frozen?.reason).toBe('fork')
    expect(t.store.read().suspended).toEqual([phone.pub])
    expect(t.calls.suspend).toHaveBeenCalledWith([phone.pub])
    expect(t.syncer.suspendedKeys()).toEqual([phone.pub])
    expect(t.syncer.list().members.find((m) => m.pub === phone.pub)?.suspended).toBe(true)
  })

  it('suspends nothing without hashes, outside the window, on bad hashes', () => {
    t.syncer.heard(box2.pub, { head: other.state.head })
    expect(t.calls.suspend).not.toHaveBeenCalled()
    t.syncer.heard(box2.pub, { head: other.state.head, hashes: [{ seq: 3, hash: other.state.head.hash }] }) // split not provable
    t.syncer.heard(box2.pub, { head: other.state.head, hashes: 'junk' })
    t.syncer.heard(box2.pub, { head: other.state.head, hashes: [{ seq: 2, hash: 'x' }, { seq: 5, hash: 'y' }] })
    expect(t.calls.suspend).not.toHaveBeenCalled()
    expect(t.store.read().suspended).toEqual([])
  })

  it('a rollback suspends nothing', async () => {
    t.backend.lie = t.backend.entries.slice(0, 1)
    await t.syncer.refresh()
    expect(t.store.read().frozen?.reason).toBe('rollback')
    expect(t.calls.suspend).not.toHaveBeenCalled()
  })

  it('rebaseline clears the suspension and trusts the log again', async () => {
    t.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
    await t.syncer.rebaseline(true)
    expect(t.store.read().suspended).toEqual([])
    expect(t.calls.resume).toHaveBeenCalledOnce()
    expect(t.calls.adopt).toHaveBeenLastCalledWith(expect.arrayContaining([expect.objectContaining({ pub: phone.pub })]))
  })

  it('rebaseline lifts the suspension only after dropping what the reviewed log removed', async () => {
    t.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
    t.backend.removeBy(box2.pub, me)
    await t.syncer.rebaseline(true)
    expect(t.calls.drop).toHaveBeenCalledWith(box2.pub, '')
    expect(t.calls.resume.mock.invocationCallOrder[0]).toBeGreaterThan(Math.max(...t.calls.drop.mock.invocationCallOrder))
  })

  it('a log already frozen on a fork still learns the split from a peer that is ahead', async () => {
    t.backend.lie = other.entries // same length, different entry at 2: a fork the backend showed
    await t.syncer.refresh()
    expect(t.store.read().frozen?.reason).toBe('fork')
    expect(t.calls.suspend).not.toHaveBeenCalled()
    other.add(key(7), 'viewer', '', 'later')
    t.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
    expect(t.store.read().suspended).toEqual([phone.pub])
    expect(t.calls.suspend).toHaveBeenCalledWith([phone.pub])
  })

  it('a removal signed by a suspended key does not count while frozen', async () => {
    t.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
    t.calls.drop.mockClear()
    t.backend.removeBy(box2.pub, phone) // the suspended key tries to take out a device trusted here
    await t.syncer.refresh()
    expect(t.calls.drop).not.toHaveBeenCalled()
    expect(t.calls.removed).not.toHaveBeenCalled()
    expect(t.store.read().state?.active[box2.pub]).toBeDefined()
    expect(t.store.read().looseRemoved ?? []).toEqual([])
  })

  it('never adopts a suspended key from the log', async () => {
    t.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
    t.calls.adopt.mockClear()
    t.store.update((f) => ({ ...f, frozen: null }))
    t.backend.add(evil, 'viewer', '', 'evil')
    await t.syncer.refresh()
    expect(t.calls.adopt.mock.calls.flat(2).some((m: { pub: string }) => m.pub === phone.pub)).toBe(false)
  })
})

describe('devLogDivergence', () => {
  const log = new FakeBackend()
  log.add(box2, 'machine', MID2, 'box2')
  log.add(phone, 'viewer', '', 'phone')
  log.add(evil, 'viewer', '', 'evil')
  const mine = log.state
  const theirs = (mutate: (h: Array<{ seq: number; hash: string }>) => void) => {
    const h = hashesOf(mine).map((x) => ({ ...x }))
    mutate(h)
    return { head: h.at(-1), hashes: h }
  }

  it('finds the first position that differs when the one before matches', () => {
    expect(devLogDivergence(mine, theirs((h) => { h[1].hash = 'x'; h[2].hash = 'y' }))).toBe(2)
    expect(devLogDivergence(mine, theirs((h) => { h[0].hash = 'x'; h[1].hash = 'y'; h[2].hash = 'z' }))).toBe(1)
    expect(devLogDivergence(mine, theirs((h) => { h[2].hash = 'z' }))).toBe(3)
  })

  it('is null when everything matches, or the input is not usable', () => {
    expect(devLogDivergence(mine, theirs(() => {}))).toBeNull()
    expect(devLogDivergence(mine, null)).toBeNull()
    expect(devLogDivergence(mine, { head: mine.head })).toBeNull()
    expect(devLogDivergence(mine, { head: mine.head, hashes: [{ seq: 1 }] })).toBeNull()
    expect(devLogDivergence(mine, { head: { seq: 3, hash: 'other' }, hashes: hashesOf(mine) })).toBeNull()
  })

  it('is null when the window starts at the split (not provable)', () => {
    const h = hashesOf(mine).slice(1).map((x, i) => (i === 0 ? { ...x, hash: 'x' } : x))
    expect(devLogDivergence(mine, { head: h.at(-1), hashes: h })).toBeNull()
  })
})

describe('DeviceLogSyncer — history', () => {
  let t: ReturnType<typeof setup>
  beforeEach(async () => {
    t = setup()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.add(evil, 'viewer', '', 'evil')
    await t.syncer.refresh()
  })

  it('lists every entry newest first, with who removed what', async () => {
    t.backend.removeBy(evil.pub, phone)
    t.backend.removeBy(phone.pub, phone)
    const h = await t.syncer.history()
    expect(h.complete).toBe(true)
    expect(h.rows.map((r) => [r.seq, r.op])).toEqual([[6, 'signedOut'], [5, 'removed'], [4, 'added'], [3, 'added'], [2, 'added'], [1, 'added']])
    expect(h.rows[1]).toMatchObject({ pub: evil.pub, label: 'evil', by: { pub: phone.pub, label: 'phone' }, active: false })
    expect(h.rows.find((r) => r.pub === me.pub)).toMatchObject({ thisDevice: true, afterJoin: true })
    expect(h.rows.find((r) => r.pub === box2.pub)).toMatchObject({ afterJoin: false, active: true })
    expect(h.rows.find((r) => r.pub === phone.pub)).toMatchObject({ afterJoin: true })
  })

  it('shows a rename, and marks pending devices', async () => {
    const renamed = signDevLogEntry(nextDevLogEntry(t.backend.state, { op: 'add', pub: phone.pub, kind: 'viewer', machineId: '', label: 'pixel', signer: phone.pub }, 3_000), phone.priv)
    t.backend.entries.push(renamed)
    t.backend.state = applyDevLogEntries(t.backend.state, [renamed]).state
    const h = await t.syncer.history()
    expect(h.rows[0]).toMatchObject({ op: 'renamed', label: 'pixel', previousLabel: 'phone' })
    expect(h.rows.find((r) => r.op === 'added' && r.pub === phone.pub)?.pending).toBe(true)
  })

  it('a second call fetches only what is missing', async () => {
    await t.syncer.history()
    t.backend.fetch.mockClear()
    t.backend.add(key(7), 'viewer', '', 'late')
    await t.syncer.history()
    const since = t.backend.fetch.mock.calls.map(([s]) => s)
    expect(since).toEqual([4, 4]) // the refresh, then the one missing entry — never from 0
  })

  it('freezes when the backend serves a different entry at a verified position', async () => {
    const forged = new FakeBackend()
    forged.add(box2, 'machine', MID2, 'box2')
    forged.add(me, 'machine', MID_ME, 'my-mac', 9_999) // not what this machine verified at 2
    t.backend.lie = null
    const real = t.backend.fetch.getMockImplementation()!
    t.backend.fetch.mockImplementation(async (since) => {
      const got = await real(since)
      return got && since < 2 ? { ...got, entries: got.entries.map((e) => ((e as DevLogEntry).seq === 2 ? forged.entries[1] : e)) } : got
    })
    const fresh = setup({ store: t.store, backend: t.backend })
    const h = await fresh.syncer.history()
    expect(h.complete).toBe(false)
    expect(t.store.read().frozen?.reason).toBe('fork')
  })

  it('offline: what is kept locally, not complete', async () => {
    t.backend.offline = true
    const fresh = setup({ store: t.store, backend: t.backend })
    const h = await fresh.syncer.history()
    expect(h.complete).toBe(false)
    expect(h.rows.map((r) => r.seq)).toEqual([4, 3, 2, 1])
  })

  it('removals applied while frozen carry whileFrozen', async () => {
    t.backend.lie = t.backend.entries.slice(0, 2)
    await t.syncer.refresh()
    t.backend.lie = null
    t.backend.removeBy(evil.pub, phone)
    await t.syncer.refresh()
    const h = await t.syncer.history()
    expect(h.rows.find((r) => r.op === 'removed')).toMatchObject({ whileFrozen: true, pub: evil.pub })
  })
})

describe('DeviceLogSyncer — what the backend cannot bend', () => {
  let t: ReturnType<typeof setup>
  beforeEach(() => { t = setup() })

  /** A first page whose head claims far more than the entries it carries. */
  function inflateFirstPage(claim: number): void {
    const real = t.backend.fetch.getMockImplementation()!
    let first = true
    t.backend.fetch.mockImplementation(async (since) => {
      const got = await real(since)
      if (!got || !first) return got
      first = false
      return { ...got, head: { seq: claim, hash: 'x'.repeat(64) } }
    })
  }

  it('the joined point is the VERIFIED head, never the one the backend claims', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    inflateFirstPage(1000)
    await t.syncer.refresh()
    expect(t.store.read().frozen).toBeNull()
    expect(t.store.read().joinedSeq).toBe(2)
    // A key forged below the claimed 1000 is still new.
    t.backend.add(evil, 'viewer', '', 'evil')
    await t.syncer.refresh()
    expect(t.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ pub: evil.pub }))
    expect(t.store.read().pending).toEqual([evil.pub])
  })

  it('a head that is not a position is not read at all', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    for (const seq of [1.5, -1, Number.NaN, 2 ** 60]) {
      const real = t.backend.fetch.getMockImplementation()!
      t.backend.fetch.mockImplementationOnce(async (since) => {
        const got = await real(since)
        return got && { ...got, head: { seq, hash: 'h' } }
      })
      await t.syncer.refresh()
      expect(t.store.read().state).toBeNull()
    }
  })

  it('a first read cut short is verified as far as it went (nothing beyond it hides)', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    const real = t.backend.fetch.getMockImplementation()!
    let calls = 0
    t.backend.fetch.mockImplementation(async (since) => {
      const got = await real(since)
      if (!got) return got
      calls++
      return calls === 1 ? { ...got, entries: got.entries.slice(0, 1) } : got
    })
    // The page is short; the run goes on reading from where it verified, still as the join.
    await t.syncer.refresh()
    expect(t.store.read().joinedSeq).toBe(2)
    expect(t.calls.announce).not.toHaveBeenCalled()
  })

  describe('rebaseline(confirm)', () => {
    beforeEach(async () => {
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
      t.backend.lie = t.backend.entries.slice(0, 1)
      await t.syncer.refresh() // frozen (rolled back)
      t.backend.lie = null
    })

    it('a key the preview did not show is pending and announced', async () => {
      const preview = await t.syncer.rebaseline(false) as { head: { seq: number; hash: string } }
      t.backend.add(evil, 'viewer', '', 'evil') // the backend adds it between preview and confirm
      const done = await t.syncer.rebaseline(true)
      expect(done).not.toBeNull()
      expect(t.store.read().pending).toEqual([evil.pub])
      expect(t.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ pub: evil.pub }))
      expect(preview.head.seq).toBeLessThan(t.backend.state.head.seq)
    })

    it('refuses when the backend head is no longer the one previewed', async () => {
      const preview = await t.syncer.rebaseline(false) as { head: { seq: number; hash: string } }
      t.backend.add(evil, 'viewer', '', 'evil')
      expect(await t.syncer.rebaseline(true, preview.head)).toEqual({ error: 'LOG_CHANGED' })
      expect(t.store.read().frozen).not.toBeNull()
      expect(t.store.read().state?.active[evil.pub]).toBeUndefined()
      expect(t.calls.announce).not.toHaveBeenCalled()
      const again = await t.syncer.rebaseline(false) as { head: { seq: number; hash: string } }
      expect(await t.syncer.rebaseline(true, again.head)).toMatchObject({ head: t.backend.state.head })
      expect(t.store.read().frozen).toBeNull()
    })
  })

  describe('a fork does not cost the user the devices they reviewed', () => {
    let other: FakeBackend
    beforeEach(async () => {
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
      t.backend.add(phone, 'viewer', '', 'phone') // 3: new since joining, pending
      await t.syncer.refresh()
      other = new FakeBackend()
      other.add(box2, 'machine', MID2, 'box2')
      other.add(evil, 'viewer', '', 'evil')
      other.add(phone, 'viewer', '', 'phone')
    })

    it('a key already marked as seen is not suspended', () => {
      t.syncer.dismiss({ pubs: [phone.pub] })
      t.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
      expect(t.store.read().frozen?.reason).toBe('fork')
      expect(t.store.read().suspended).toEqual([])
      expect(t.calls.suspend).not.toHaveBeenCalled()
    })

    it('a key let in by a review (rebaseline --yes) is not suspended', async () => {
      t.backend.lie = t.backend.entries.slice(0, 1)
      await t.syncer.refresh()
      t.backend.lie = null
      await t.syncer.rebaseline(true)
      expect(t.store.read().pending).toContain(phone.pub)
      t.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
      expect(t.store.read().suspended).toEqual([])
    })

    it('a key added after the fork was proven is still suspended when it is new here', () => {
      t.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
      expect(t.store.read().suspended).toEqual([phone.pub])
    })

    it('"It\'s mine" on a suspended key lifts its suspension here; a list that was merely viewed does not', () => {
      t.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
      t.syncer.dismiss({ pubs: [phone.pub] })
      expect(t.store.read().suspended).toEqual([phone.pub])
      expect(t.store.read().pending).toEqual([phone.pub]) // still flagged
      t.calls.resume.mockClear()
      t.calls.adopt.mockClear()
      t.syncer.dismiss({ pub: phone.pub })
      expect(t.store.read()).toMatchObject({ suspended: [], pending: [] })
      expect(t.calls.resume).toHaveBeenCalledOnce()
      expect(t.calls.adopt).toHaveBeenCalledWith([expect.objectContaining({ pub: phone.pub })])
    })
  })

  it('two history() calls at once share one walk and freeze nothing', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.add(evil, 'viewer', '', 'evil')
    await t.syncer.refresh()
    const fresh = setup({ store: t.store, backend: t.backend })
    const [a, b] = await Promise.all([fresh.syncer.history(), fresh.syncer.history()])
    expect(t.store.read().frozen).toBeNull()
    expect(a.complete).toBe(true)
    expect(b.rows.map((r) => r.seq)).toEqual([4, 3, 2, 1])
  })

  it('a second history() while one is walking joins it instead of walking again', async () => {
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.refresh()
    const once = setup({ store: t.store, backend: t.backend })
    t.backend.fetch.mockClear()
    await once.syncer.history()
    const single = t.backend.fetch.mock.calls.length
    const twice = setup({ store: t.store, backend: t.backend })
    t.backend.fetch.mockClear()
    const [a, b] = await Promise.all([twice.syncer.history(), twice.syncer.history()])
    expect(t.backend.fetch.mock.calls.length).toBe(single)
    expect(a).toBe(b)
    expect(t.store.read().frozen).toBeNull()
  })

  it('dismiss with a list clears only what it names (a key accepted since the window read stays pending)', async () => {
    await t.syncer.register()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.refresh()
    t.syncer.dismiss({ pubs: [box2.pub] })
    expect(t.store.read().pending).toEqual([phone.pub])
  })

  it('keys this machine trusted at joining, whose entry came after the joined point, are in the baseline', async () => {
    t = setup({ known: [box2.pub] })
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.refresh()
    t.backend.add(box2, 'machine', MID2, 'box2') // seq 2 > joinedSeq 1, but trusted before joining
    await t.syncer.refresh()
    expect(t.syncer.list().baseline.sort()).toEqual([box2.pub, phone.pub].sort())
    expect(t.syncer.list().pending).toEqual([])
  })

  it('a removal is described by the label and kind the key had, not the remove entry\'s own', async () => {
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    t.syncer.dismiss()
    const lie = signDevLogEntry(nextDevLogEntry(t.backend.state, {
      op: 'remove', pub: box2.pub, kind: 'viewer', machineId: '', label: 'Totally Fine', signer: phone.pub,
    }, 2_000), phone.priv)
    t.backend.entries.push(lie)
    t.backend.state = applyDevLogEntries(t.backend.state, [lie]).state
    await t.syncer.refresh()
    expect(t.calls.removed).toHaveBeenCalledWith(expect.objectContaining({ pub: box2.pub, label: 'box2', kind: 'machine' }))
    const h = await t.syncer.history()
    expect(h.rows[0]).toMatchObject({ op: 'removed', pub: box2.pub, label: 'box2', kind: 'machine' })
  })
})

describe('DeviceLogSyncer — departed keys, sign-ins and kept accounts', () => {
  describe('a new key that leaves before anyone looked stays flagged', () => {
    let t: ReturnType<typeof setup>
    beforeEach(async () => {
      t = setup()
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register() // box2 (1), me (2)
      t.backend.add(evil, 'viewer', '', 'evil') // 3: new, pending
      await t.syncer.refresh()
    })
    const departedPubs = (s: ReturnType<typeof setup>): string[] => s.syncer.list().departed.map((d) => d.pub)

    it('removed by itself: departed survives a restart, keeps its history row new, and goes on dismiss', async () => {
      t.backend.removeBy(evil.pub, evil)
      await t.syncer.refresh()
      expect(t.syncer.list().pending).toEqual([])
      expect(t.syncer.list().departed).toEqual([expect.objectContaining({
        pub: evil.pub, label: 'evil', kind: 'viewer', addedAt: 1_000, removedAt: 2_000, removedBy: evil.pub, selfRemoved: true,
      })])
      // A new daemon (or `harness devices`) over the same file.
      const again = setup({ store: t.store, backend: t.backend })
      expect(departedPubs(again)).toEqual([evil.pub])
      const h = await again.syncer.history()
      expect(h.rows.filter((r) => r.pub === evil.pub).map((r) => [r.op, r.pending])).toEqual([['signedOut', true], ['added', true]])
      again.syncer.dismiss({ pub: evil.pub })
      expect(departedPubs(again)).toEqual([])
      expect((await again.syncer.history()).rows.some((r) => r.pending)).toBe(false)
    })

    it('removed by another key: says by whom', async () => {
      t.backend.removeBy(evil.pub, box2)
      await t.syncer.refresh()
      expect(t.syncer.list().departed).toEqual([expect.objectContaining({
        pub: evil.pub, removedBy: box2.pub, removedByLabel: 'box2', selfRemoved: false,
      })])
    })

    it('added and removed within one page: announced, and departed', async () => {
      t.backend.add(phone, 'viewer', '', 'phone')
      t.backend.removeBy(phone.pub, phone)
      await t.syncer.refresh()
      expect(t.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ pub: phone.pub }))
      expect(departedPubs(t)).toEqual([phone.pub])
    })

    it('removed while the list is frozen: departed too', async () => {
      t.store.update((f) => ({ ...f, frozen: { reason: 'fork', at: 1, lastGoodHead: f.state!.head } }))
      t.backend.removeBy(evil.pub, box2)
      await t.syncer.refresh()
      expect(t.store.read().looseRemoved).toHaveLength(1)
      expect(departedPubs(t)).toEqual([evil.pub])
    })

    it('a key already marked as seen is not departed', async () => {
      t.syncer.dismiss({ pub: evil.pub })
      t.backend.removeBy(evil.pub, evil)
      await t.syncer.refresh()
      expect(departedPubs(t)).toEqual([])
    })

    it('clears for its own pub, a list naming it, or every one — never for the baseline or another key', async () => {
      t.backend.removeBy(evil.pub, evil)
      await t.syncer.refresh()
      t.syncer.dismiss({ baseline: true })
      t.syncer.dismiss({ pubs: [box2.pub] })
      t.syncer.dismiss({ pub: box2.pub })
      expect(departedPubs(t)).toEqual([evil.pub])
      t.syncer.dismiss({ pubs: [evil.pub] })
      expect(departedPubs(t)).toEqual([])
      t.store.update((f) => ({ ...f, departed: [depOf(evil.pub)] }))
      t.syncer.dismiss()
      expect(departedPubs(t)).toEqual([])
    })

    it('kept newest first-in-last-out up to the cap', async () => {
      for (let i = 10; i < 10 + 33; i++) {
        const k = key(i)
        t.backend.add(k, 'viewer', '', `k${i}`)
        t.backend.removeBy(k.pub, k)
      }
      await t.syncer.refresh()
      const d = t.syncer.list().departed
      expect(d).toHaveLength(32)
      expect(d.at(-1)?.label).toBe('k42')
      expect(d[0].label).toBe('k11')
    })
  })

  const depOf = (pub: string) => ({
    pub, label: 'x', kind: 'viewer' as const, machineId: '', fingerprint: 'F', addedAt: 1, removedAt: 2, removedBy: pub, removedByLabel: '', selfRemoved: true,
  })

  describe('a sign-in by hand starts the log over only shortly after it was made', () => {
    it('one made over 10 minutes ago, with no read of its account yet, only freezes', async () => {
      const who = { user: 'u1' }
      const s = setup({ signIn: () => who.user, signInAt: 5_000 - 11 * 60_000 })
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      s.backend.add(phone, 'viewer', '', 'phone')
      await s.syncer.refresh()
      who.user = 'u2'
      s.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ state: { acct: ACCT }, pending: [phone.pub], frozen: { reason: 'invalid' } })
      expect(s.store.archivedSuspended()).toEqual([])
    })

    it('one with no time recorded only freezes', async () => {
      const who = { user: 'u1' }
      const s = setup({ signIn: () => who.user, signInAt: null })
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      who.user = 'u2'
      s.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ state: { acct: ACCT }, frozen: { reason: 'invalid' } })
    })

    it('one made just now starts it over', async () => {
      const who = { user: 'u1' }
      const s = setup({ signIn: () => who.user, signInAt: 5_000 - 9 * 60_000 })
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      who.user = 'u2'
      s.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ state: { acct: 'acct-2' }, frozen: null, owner: 'u2' })
    })
  })

  describe('gossip waits for the new sign-in\'s first read', () => {
    it('neither judges nor says anything while the file is not this sign-in\'s', async () => {
      const who = { user: 'u1' }
      const s = setup({ signIn: () => who.user })
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      const other = FakeBackend.of(ACCT)
      other.add(evil, 'viewer', '', 'evil')
      other.add(phone, 'viewer', '', 'phone') // another entry at the same position: a fork
      who.user = 'u2'
      expect(s.syncer.gossip()).toBeUndefined()
      expect(s.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state), tail: other.entries })).toBeUndefined()
      expect(s.store.read().frozen).toBeNull()
      expect(s.store.read().state?.head).toEqual(s.backend.state.head)
      await s.syncer.refresh() // same account: the file is this sign-in's now
      expect(s.syncer.gossip()).toBeDefined()
      s.syncer.heard(box2.pub, { head: other.state.head, hashes: hashesOf(other.state) })
      expect(s.store.read().frozen?.reason).toBe('fork')
    })
  })

  describe('a sign-in by hand to the account the backend names starts the log over at any time', () => {
    const OLD = 5_000 - 11 * 60_000
    /** Signed in by hand to ACCT long ago (box2 on the log); then to `acct` (recorded as `named`), with
     *  the backend now serving `acct-2`. */
    const signedInAgain = async (named: string | null, more: Parameters<typeof setup>[0] = {}) => {
      const who = { user: 'u1', acct: ACCT as string | null }
      const s = setup({ signIn: () => who.user, signInAcct: () => who.acct, signInAt: OLD, ...more })
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      who.user = 'u2'
      who.acct = named
      s.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
      await s.syncer.refresh()
      return { ...s, who }
    }

    it('long after it was made, when it was made to that account', async () => {
      const s = await signedInAgain('acct-2')
      expect(s.store.read()).toMatchObject({ state: { acct: 'acct-2' }, frozen: null, owner: 'u2' })
    })

    it('made to another account than the backend names, long ago: only freezes', async () => {
      const s = await signedInAgain('acct-3')
      expect(s.store.read()).toMatchObject({ state: { acct: ACCT }, frozen: { reason: 'invalid' } })
    })

    it('made to another account than the backend names, even just now: only freezes', async () => {
      // The account the sign-in was made to is known: a different one named minutes later is the
      // backend's word against it, which the window must not let through.
      const s = await signedInAgain('acct-3', { signInAt: 5_000 - 60_000 })
      expect(s.store.read()).toMatchObject({ state: { acct: ACCT }, frozen: { reason: 'invalid' } })
    })

    it('the account is not taken from a sign-in that is not new here', async () => {
      const who = { acct: ACCT }
      const s = setup({ signIn: () => 'u1', signInAcct: () => who.acct, signInAt: OLD })
      await s.syncer.register()
      who.acct = 'acct-2'
      s.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ state: { acct: ACCT }, frozen: { reason: 'invalid' } })
    })

    it('swaps the trust stores before the new log is written: what it already trusted is the new account\'s', async () => {
      const seen: Array<{ from: string; to: string; live: string | undefined; archived: boolean }> = []
      let t!: ReturnType<typeof setup>
      const switchAccount = vi.fn((from: string, to: string) => {
        seen.push({ from, to, live: t.store.read().state?.acct, archived: t.store.archivedFile(from) !== null })
        // What the stores hold once swapped: the new account's own (nothing of box2).
        t.trusted.splice(0, t.trusted.length, phone.pub)
      })
      const who = { user: 'u1', acct: ACCT }
      t = setup({ signIn: () => who.user, signInAcct: () => who.acct, signInAt: OLD, switchAccount })
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
      t.trusted.push(box2.pub)
      expect(switchAccount).not.toHaveBeenCalled() // the first read keeps what was trusted before the log
      who.user = 'u2'
      who.acct = 'acct-2'
      const other = FakeBackend.of('acct-2')
      t.backend.fetch.mockImplementation(other.fetch)
      await t.syncer.refresh()
      // The departing log is kept before the stores move: an archive that cannot take it stops the switch first.
      expect(seen).toEqual([{ from: ACCT, to: 'acct-2', live: ACCT, archived: true }])
      expect(t.store.read()).toMatchObject({ state: { acct: 'acct-2' }, preLog: [phone.pub] })
      // And back: the kept log comes back, and so do its stores.
      who.user = 'u3'
      who.acct = ACCT
      t.backend.fetch.mockImplementation(async (since) => ({ acct: ACCT, head: t.backend.state.head, entries: t.backend.entries.filter((e) => e.seq > since) }))
      await t.syncer.refresh()
      expect(switchAccount).toHaveBeenLastCalledWith('acct-2', ACCT)
      expect(t.store.read().state?.acct).toBe(ACCT)
    })

    for (const review of [false, true]) {
      it(`a switch ${review ? 'by confirmed review' : 'by refresh'} archives the departing device log`, async () => {
        const who = { epoch: 'u1', acct: ACCT }
        const s = setup({ signIn: () => who.epoch, signInAcct: () => who.acct })
        s.backend.add(box2, 'machine', MID2, 'previous owner private device')
        await s.syncer.register()
        const old = { ...s.store.read(), suspended: [phone.pub], preLog: [box2.pub] }
        s.store.write(old)
        // A copy from an older build gives way to the departing live log.
        s.store.archive(old)
        who.epoch = 'u2'
        who.acct = review ? 'unmatched' : 'acct-2'
        const other = FakeBackend.of('acct-2')
        other.add(phone, 'viewer', '', 'new owner phone')
        s.backend.fetch.mockImplementation(other.fetch)
        await s.syncer.refresh()
        if (review) {
          expect(s.store.read().frozen?.reason).toBe('invalid')
          await s.syncer.rebaseline(true)
        }
        expect(s.store.read().state?.acct).toBe('acct-2')
        expect(s.store.archivedFile(ACCT)?.state?.active[box2.pub]?.label).toBe('previous owner private device')
        expect(s.store.archivedSuspended()).toContain(phone.pub)
      })
    }

    it('a review of another account\'s list swaps them too', async () => {
      const switchAccount = vi.fn()
      const s = await signedInAgain(null, { switchAccount })
      expect(s.store.read().frozen?.reason).toBe('invalid')
      expect(switchAccount).not.toHaveBeenCalled()
      await s.syncer.rebaseline(false)
      expect(switchAccount).not.toHaveBeenCalled()
      await s.syncer.rebaseline(true)
      expect(switchAccount).toHaveBeenCalledWith(ACCT, 'acct-2')
      expect(s.store.read()).toMatchObject({ state: { acct: 'acct-2' }, frozen: null })
    })

    it('the trust group waits until the log is this sign-in\'s and not frozen on another account', async () => {
      const fresh = setup({ signIn: () => 'u1' })
      expect(fresh.syncer.current()).toBe(true) // nothing read yet: no account to carry over
      const who = { user: 'u1', acct: ACCT as string | null }
      const s = setup({ signIn: () => who.user, signInAcct: () => who.acct, signInAt: OLD })
      await s.syncer.register()
      expect(s.syncer.current()).toBe(true)
      who.user = 'u2'
      expect(s.syncer.current()).toBe(false)
      who.acct = 'acct-3'
      s.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
      await s.syncer.refresh()
      expect(s.store.read().frozen?.reason).toBe('invalid')
      expect(s.syncer.current()).toBe(false)
    })
  })

  describe('gossip names its account', () => {
    it('says it, and a peer of another account is not heard: nothing frozen, no tail taken', async () => {
      const s = setup()
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      expect(s.syncer.gossip()).toMatchObject({ acct: ACCT })
      const other = FakeBackend.of('acct-2')
      other.add(evil, 'viewer', '', 'evil')
      other.add(phone, 'viewer', '', 'phone') // as long as this log, and different: a fork, were it this account's
      const head = s.store.read().state!.head
      expect(s.syncer.heard(evil.pub, { acct: 'acct-2', head: other.state.head, hashes: hashesOf(other.state), tail: other.entries, frozen: true })).toBeUndefined()
      expect(s.store.read()).toMatchObject({ frozen: null, state: { head } })
      expect(s.syncer.list().frozenPeers).toEqual([])
      // The same log, under this account's name (or none, from an older peer), is a fork.
      expect(s.syncer.heard(evil.pub, { acct: ACCT, head: other.state.head, hashes: hashesOf(other.state) })).toBeDefined()
      expect(s.store.read().frozen?.reason).toBe('fork')
    })
  })

  describe('a suspension kept in another account\'s log shows, and lifts, in this one', () => {
    /** Signed in to ACCT, where a fork suspended evil; then signed in by hand to acct-2, whose log has evil. */
    const moved = async () => {
      const who = { user: 'u1' }
      const s = setup({ signIn: () => who.user })
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      s.backend.add(evil, 'viewer', '', 'evil')
      await s.syncer.refresh()
      s.store.update((f) => ({ ...f, suspended: [evil.pub] }))
      const b = FakeBackend.of('acct-2')
      b.add(phone, 'viewer', '', 'phone')
      b.add(evil, 'viewer', '', 'evil')
      who.user = 'u2'
      s.backend.fetch.mockImplementation(b.fetch)
      s.calls.adopt.mockClear()
      await s.syncer.refresh()
      return { s, who, b }
    }

    it('is suspended and new in the list, never adopted', async () => {
      const { s } = await moved()
      expect(s.store.read().state?.acct).toBe('acct-2')
      expect(s.syncer.list().members.find((m) => m.pub === evil.pub)).toMatchObject({ suspended: true, pending: true })
      expect(s.calls.adopt.mock.calls.flat(2).some((m: { pub: string }) => m.pub === evil.pub)).toBe(false)
    })

    it('"It\'s mine" lifts it here and in the kept log', async () => {
      const { s } = await moved()
      s.syncer.dismiss({ pub: evil.pub })
      expect(s.syncer.suspendedKeys()).not.toContain(evil.pub)
      expect(s.store.archivedSuspended()).not.toContain(evil.pub)
      expect(s.calls.adopt).toHaveBeenLastCalledWith([expect.objectContaining({ pub: evil.pub })])
    })

    it('a review does not lift it (it never showed it as suspended): only "It\'s mine" does', async () => {
      const { s } = await moved()
      await s.syncer.rebaseline(true)
      expect(s.syncer.suspendedKeys()).toContain(evil.pub)
      expect(s.store.archivedSuspended()).toContain(evil.pub)
      expect(s.syncer.list().members.find((m) => m.pub === evil.pub)).toMatchObject({ suspended: true, pending: true })
      expect(s.calls.adopt.mock.calls.flat(2).some((m: { pub: string }) => m.pub === evil.pub)).toBe(false)
    })

  })

  it('a kept log restored is suspended where another kept log says so', async () => {
    const who = { user: 'u1' }
    const s = setup({ signIn: () => who.user })
    const real = s.backend.fetch.getMockImplementation()!
    s.backend.add(box2, 'machine', MID2, 'box2')
    await s.syncer.register()
    s.backend.add(phone, 'viewer', '', 'phone')
    await s.syncer.refresh()
    s.syncer.dismiss({ pub: phone.pub })
    const b = FakeBackend.of('acct-2')
    b.add(phone, 'viewer', '', 'phone')
    who.user = 'u2'
    s.backend.fetch.mockImplementation(b.fetch)
    await s.syncer.refresh()
    // A fork in acct-2 suspended phone; then back to ACCT, where phone is on the list.
    s.store.update((f) => ({ ...f, suspended: [phone.pub] }))
    who.user = 'u3'
    s.backend.fetch.mockImplementation(real)
    await s.syncer.refresh()
    expect(s.store.read().state?.acct).toBe(ACCT)
    expect(s.syncer.list().members.find((m) => m.pub === phone.pub)).toMatchObject({ suspended: true, pending: true })
  })

  it('a review of another account\'s list after a sign-in keeps the one it leaves', async () => {
    const who = { user: 'u1' }
    // Made long ago: the new account's list freezes instead of starting over.
    const t = setup({ signIn: () => who.user, signInAt: 5_000 - 11 * 60_000 })
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.store.update((f) => ({ ...f, suspended: ['k'] }))
    who.user = 'u2'
    t.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
    await t.syncer.refresh()
    expect(t.store.read()).toMatchObject({ state: { acct: ACCT }, frozen: { reason: 'invalid' } })
    await t.syncer.rebaseline(true)
    expect(t.store.read()).toMatchObject({ state: { acct: 'acct-2' }, frozen: null, owner: 'u2' })
    expect(t.store.archivedSuspended()).toEqual(['k'])
  })

  describe('another account\'s list under the sign-in the live log belongs to', () => {
    /** Signed in to ACCT, a new key K pending; the backend then serves an empty "acct-2" under the same sign-in. */
    const switched = async (signIn: boolean) => {
      const t = setup(signIn ? { signIn: () => 'u1' } : {})
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
      t.backend.add(evil, 'viewer', '', 'K')
      await t.syncer.refresh()
      expect(t.store.read().pending).toEqual([evil.pub])
      t.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
      await t.syncer.refresh()
      expect(t.store.read()).toMatchObject({ state: { acct: ACCT }, frozen: { reason: 'invalid' } })
      t.calls.adopt.mockClear(); t.calls.drop.mockClear(); t.calls.announce.mockClear(); t.calls.changed.mockClear(); t.calls.resume.mockClear()
      return t
    }

    for (const signIn of [true, false]) {
      it(`refuses the preview and the confirm (OTHER_ACCOUNT), writing nothing${signIn ? '' : ' (no sign-in recorded)'}`, async () => {
        const t = await switched(signIn)
        const before = JSON.stringify(t.store.read())
        expect(await t.syncer.rebaseline(false)).toEqual({ error: 'OTHER_ACCOUNT' })
        expect(await t.syncer.rebaseline(true)).toEqual({ error: 'OTHER_ACCOUNT' })
        expect(await t.syncer.rebaseline(true, FakeBackend.of('acct-2').state.head)).toEqual({ error: 'OTHER_ACCOUNT' })
        // Said before LOG_CHANGED: a confirm on another head is still about another account.
        expect(await t.syncer.rebaseline(true, { seq: 99, hash: 'x' })).toEqual({ error: 'OTHER_ACCOUNT' })
        expect(JSON.stringify(t.store.read())).toBe(before)
        expect(t.store.archivedFile(ACCT)).toBeNull()
        expect(t.store.archivedFile('acct-2')).toBeNull()
        expect(t.syncer.list().pending).toEqual([evil.pub])
        for (const c of [t.calls.adopt, t.calls.drop, t.calls.announce, t.calls.changed, t.calls.resume]) expect(c).not.toHaveBeenCalled()
      })
    }

    it('a file stamped by a sign-in, then this machine taken over by an adopted one: neither goes ahead', async () => {
      const who = { user: 'u1' }
      const t = setup({ signIn: () => who.user })
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
      t.backend.add(evil, 'viewer', '', 'K')
      await t.syncer.refresh()
      t.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
      await t.syncer.refresh()
      expect(t.store.read()).toMatchObject({ state: { acct: ACCT }, frozen: { reason: 'invalid' }, owner: 'u1', pending: [evil.pub] })
      who.user = `${ADOPTED_SIGN_IN}x` // an older binary refreshed the token: the sign-in by hand is gone
      const before = JSON.stringify(t.store.read())
      expect(await t.syncer.rebaseline(false)).toEqual({ error: 'OTHER_ACCOUNT' })
      expect(await t.syncer.rebaseline(true)).toEqual({ error: 'OTHER_ACCOUNT' })
      expect(JSON.stringify(t.store.read())).toBe(before)
      expect(t.store.archivedFile(ACCT)).toBeNull()
      expect(t.store.archivedFile('acct-2')).toBeNull()
    })

    /** A file no sign-in stamped yet (written before sign-ins were recorded, or by an older version after
     *  a downgrade) on ACCT with K pending; then the backend serves an empty "acct-2" under `epoch`. */
    const unstamped = async (epoch: string) => {
      const t = setup({ signIn: () => epoch, signInAt: 5_000 - 11 * 60_000 })
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
      t.backend.add(evil, 'viewer', '', 'K')
      await t.syncer.refresh()
      t.store.update((f) => { const { owner: _o, ...rest } = f; return rest })
      t.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
      await t.syncer.refresh()
      expect(t.store.read()).toMatchObject({ state: { acct: ACCT }, frozen: { reason: 'invalid' }, pending: [evil.pub] })
      expect(t.store.read().owner).toBeUndefined()
      return t
    }

    it('an unstamped file under an adopted sign-in (the session it was written under) refuses too', async () => {
      const t = await unstamped(`${ADOPTED_SIGN_IN}a`)
      const before = JSON.stringify(t.store.read())
      expect(await t.syncer.rebaseline(false)).toEqual({ error: 'OTHER_ACCOUNT' })
      expect(await t.syncer.rebaseline(true)).toEqual({ error: 'OTHER_ACCOUNT' })
      expect(JSON.stringify(t.store.read())).toBe(before)
      expect(t.store.archivedFile(ACCT)).toBeNull()
    })

    it('an unstamped file under a sign-in by hand is that sign-in moving accounts: the review goes ahead', async () => {
      const t = await unstamped('u2')
      expect(await t.syncer.rebaseline(true)).not.toHaveProperty('error')
      expect(t.store.read()).toMatchObject({ state: { acct: 'acct-2' }, frozen: null, owner: 'u2' })
      expect(t.store.archivedFile(ACCT)?.pending).toEqual([evil.pub])
    })
  })
})

describe('DeviceLogSyncer — a review (rebaseline --yes)', () => {
  const k5 = key(5), k6 = key(6), k7 = key(7)
  let t: ReturnType<typeof setup>

  it('after a sign-in to another account it froze on, a key added below the old joined point is news', async () => {
    const who = { user: 'u1' }
    // Every sign-in here was made long ago: the backend held the new account's log back past the window.
    const s = setup({ signIn: () => who.user, signInAt: 5_000 - 11 * 60_000 })
    s.backend.add(box2, 'machine', MID2, 'box2')
    s.backend.add(phone, 'viewer', '', 'phone')
    s.backend.add(k5, 'viewer', '', 'k5')
    s.backend.add(k6, 'viewer', '', 'k6')
    await s.syncer.refresh()
    expect(s.store.read().joinedSeq).toBe(4)
    const b = FakeBackend.of('acct-2')
    b.add(k7, 'viewer', '', 'k7')
    who.user = 'u2'
    s.backend.fetch.mockImplementation(b.fetch)
    await s.syncer.refresh()
    expect(s.store.read().frozen?.reason).toBe('invalid')
    await s.syncer.rebaseline(true) // "Trust again"
    expect(s.store.read()).toMatchObject({ state: { acct: 'acct-2' }, frozen: null, joinedSeq: 0 })
    s.calls.announce.mockClear()
    b.add(evil, 'viewer', '', 'evil') // seq 2: below the old account's joined point
    await s.syncer.refresh()
    expect(s.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ pub: evil.pub }))
    expect(s.store.read().pending).toContain(evil.pub)
    expect(s.syncer.list().baseline).not.toContain(evil.pub)
  })

  it('after a rollback 4 → 1 it was reviewed on, a key added at 2 is news', async () => {
    t = setup()
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.add(k5, 'viewer', '', 'k5')
    t.backend.add(k6, 'viewer', '', 'k6')
    await t.syncer.refresh()
    expect(t.store.read().joinedSeq).toBe(4)
    t.backend.lie = t.backend.entries.slice(0, 1)
    await t.syncer.refresh()
    expect(t.store.read().frozen?.reason).toBe('rollback')
    const preview = await t.syncer.rebaseline(false) as DeviceLogRebaseline
    expect(preview.added).toEqual([])
    await t.syncer.rebaseline(true, preview.head)
    expect(t.store.read()).toMatchObject({ frozen: null, joinedSeq: 1 })
    const rolled = new FakeBackend()
    rolled.add(box2, 'machine', MID2, 'box2') // the same entry 1
    rolled.add(evil, 'viewer', '', 'evil')
    t.backend.lie = null
    t.backend.fetch.mockImplementation(rolled.fetch)
    await t.syncer.refresh()
    expect(t.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ pub: evil.pub }))
    expect(t.store.read().pending).toEqual([evil.pub])
  })

  describe('back to an account this machine kept the log of', () => {
    /** ACCT: phone new and pending, evil suspended by a fork, k7 joined and left before anyone looked;
     *  then a review after a sign-in to acct-2; then the backend serves ACCT again. Every sign-in was made
     *  long ago, so a list of another account freezes rather than starts over. */
    const away = async () => {
      const who = { user: 'u1' }
      const s = setup({ signIn: () => who.user, signInAt: 5_000 - 11 * 60_000 })
      const real = s.backend.fetch.getMockImplementation()!
      s.backend.add(box2, 'machine', MID2, 'box2')
      await s.syncer.register()
      s.backend.add(phone, 'viewer', '', 'phone')
      s.backend.add(evil, 'viewer', '', 'evil')
      s.backend.add(k7, 'viewer', '', 'k7')
      s.backend.removeBy(k7.pub, box2)
      await s.syncer.refresh()
      s.store.update((f) => ({ ...f, suspended: [evil.pub] }))
      const b = FakeBackend.of('acct-2')
      b.add(k5, 'viewer', '', 'k5')
      who.user = 'u2'
      s.backend.fetch.mockImplementation(b.fetch)
      await s.syncer.refresh()
      expect(await s.syncer.rebaseline(true)).not.toHaveProperty('error')
      expect(s.store.read()).toMatchObject({ state: { acct: 'acct-2' }, frozen: null, owner: 'u2' })
      s.backend.fetch.mockImplementation(real) // the backend says ACCT
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ state: { acct: 'acct-2' }, frozen: { reason: 'invalid' } })
      s.calls.announce.mockClear()
      s.calls.adopt.mockClear()
      return { s, who }
    }

    /** …and signed in again (by hand) — the only way back to ACCT. */
    const back = async () => {
      const { s, who } = await away()
      who.user = 'u3'
      await s.syncer.refresh()
      expect(s.store.read()).toMatchObject({ state: { acct: 'acct-2' }, frozen: { reason: 'invalid' } })
      return s
    }

    it('without a sign-in, neither the preview nor "Trust again" goes back to it', async () => {
      const { s } = await away()
      const before = JSON.stringify(s.store.read())
      expect(await s.syncer.rebaseline(false)).toEqual({ error: 'OTHER_ACCOUNT' })
      expect(await s.syncer.rebaseline(true)).toEqual({ error: 'OTHER_ACCOUNT' })
      expect(JSON.stringify(s.store.read())).toBe(before)
      expect(s.store.archivedFile(ACCT)?.pending).toEqual(expect.arrayContaining([phone.pub, evil.pub]))
      expect(s.calls.adopt).not.toHaveBeenCalled()
    })

    it('the preview compares against the kept log, not the account being left', async () => {
      const s = await back()
      const preview = await s.syncer.rebaseline(false) as DeviceLogRebaseline
      expect(preview.added).toEqual([])
      expect(preview.removed).toEqual([])
    })

    it('"Trust again" goes on from its marks: pending, departed, suspended, nothing re-announced', async () => {
      const s = await back()
      await s.syncer.rebaseline(true)
      const f = s.store.read()
      expect(f).toMatchObject({ state: { acct: ACCT }, frozen: null, owner: 'u3' })
      expect(f.pending).toEqual(expect.arrayContaining([phone.pub, evil.pub]))
      expect(f.suspended).toEqual([evil.pub])
      expect(f.departed?.map((d) => d.pub)).toEqual([k7.pub])
      expect(s.syncer.list().members.find((m) => m.pub === phone.pub)).toMatchObject({ pending: true, suspended: false })
      expect(s.syncer.list().members.find((m) => m.pub === evil.pub)).toMatchObject({ pending: true, suspended: true })
      expect(s.syncer.suspendedKeys()).toContain(evil.pub)
      expect(s.calls.announce).not.toHaveBeenCalled()
      expect(s.calls.adopt.mock.calls.flat(2).some((m: { pub: string }) => m.pub === evil.pub)).toBe(false)
      // Taken out of the archive; the account left is kept there instead.
      expect(s.store.archivedFile(ACCT)).toBeNull()
      expect(s.store.archivedFile('acct-2')?.state?.active[k5.pub]).toBeDefined()
    })

    it('goes on from its marks even when keeping the account left pushes it out of the archive', async () => {
      const s = await back()
      const live = s.store.read()
      for (const acct of ['x1', 'x2', 'x3']) s.store.archive({ ...live, state: { ...live.state!, acct } })
      await s.syncer.rebaseline(true)
      const f = s.store.read()
      expect(f.state?.acct).toBe(ACCT)
      expect(s.store.archivedFile(ACCT)).toBeNull()
      expect(f.suspended).toEqual([evil.pub])
      expect(f.pending).toEqual(expect.arrayContaining([phone.pub, evil.pub]))
      expect(f.departed?.map((d) => d.pub)).toEqual([k7.pub])
      expect(s.calls.announce).not.toHaveBeenCalled()
    })
  })

  describe('what the reviewed list took out', () => {
    beforeEach(async () => {
      t = setup()
      t.backend.add(box2, 'machine', MID2, 'box2')
      t.backend.add(k5, 'viewer', '', 'k5')
      await t.syncer.register()
      t.backend.add(phone, 'viewer', '', 'phone') // 4: new, pending
      await t.syncer.refresh()
      expect(t.store.read().pending).toEqual([phone.pub])
    })

    it('a pending key the reviewed list does not have stays flagged as departed', async () => {
      t.backend.lie = t.backend.entries.slice(0, 3)
      await t.syncer.refresh()
      expect(t.store.read().frozen?.reason).toBe('rollback')
      await t.syncer.rebaseline(true)
      expect(t.store.read().pending).toEqual([])
      expect(t.store.read().departed).toEqual([expect.objectContaining({ pub: phone.pub, label: 'phone', removedBy: '', selfRemoved: false })])
    })

    it('a pending key removed while frozen is departed, with who removed it', async () => {
      t.backend.lie = t.backend.entries.slice(0, 3)
      await t.syncer.refresh()
      t.backend.lie = null
      t.backend.removeBy(phone.pub, box2)
      await t.syncer.rebaseline(true)
      expect(t.store.read().departed).toEqual([expect.objectContaining({ pub: phone.pub, removedBy: box2.pub, removedByLabel: 'box2' })])
    })

    it('a key added and removed while frozen is departed; a reviewed-out key nobody flagged is not', async () => {
      t.backend.lie = t.backend.entries.slice(0, 3)
      await t.syncer.refresh()
      t.backend.lie = null
      t.backend.add(evil, 'viewer', '', 'evil')
      t.backend.removeBy(evil.pub, box2)
      t.backend.removeBy(k5.pub, box2) // known since joining: not new
      await t.syncer.rebaseline(true)
      expect(t.store.read().departed?.map((d) => d.pub)).toEqual([evil.pub])
      expect(t.store.read().departed?.[0]).toMatchObject({ label: 'evil', removedBy: box2.pub })
    })

    it('a key that joined and left before the freeze, and was looked at, is not flagged again', async () => {
      t.backend.add(k6, 'viewer', '', 'k6')
      t.backend.removeBy(k6.pub, box2)
      await t.syncer.refresh()
      expect(t.store.read().departed?.map((d) => d.pub)).toEqual([k6.pub])
      t.syncer.dismiss({ pub: k6.pub })
      t.backend.lie = t.backend.entries.slice(0, 5)
      await t.syncer.refresh()
      expect(t.store.read().frozen?.reason).toBe('rollback')
      t.backend.lie = null
      await t.syncer.rebaseline(true)
      expect(t.store.read().departed).toEqual([])
    })
  })
})

/** Serve the log one entry per page, as a backend may. */
function onePerPage(backend: FakeBackend): void {
  const real = backend.fetch.getMockImplementation()!
  backend.fetch.mockImplementation(async (since) => { const g = await real(since); return g && { ...g, entries: g.entries.slice(0, 1) } })
}

describe('DeviceLogSyncer — a log longer than a usual read', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => key(10 + i))

  // The suite's own budget, never a lower one: its 45 verified pages are each a trust write flushed to disk, which took
  // 12 s on a loaded machine (a 10 s budget here failed).
  it('a first read goes past the usual page cap, so nothing on the account is announced', async () => {
    const t = setup()
    for (const k of many(25)) t.backend.add(k, 'viewer', '', 'app')
    onePerPage(t.backend)
    await t.syncer.refresh()
    expect(t.store.read()).toMatchObject({ joinedSeq: 25, pending: [] })
    expect(t.store.read().joining).toBeUndefined()
    expect(t.syncer.list().baseline).toHaveLength(25)
    expect(t.calls.announce).not.toHaveBeenCalled()
    // Once joined, a read is back to the usual cap.
    for (const k of many(50).slice(25)) t.backend.add(k, 'viewer', '', 'app')
    t.backend.fetch.mockClear()
    await t.syncer.refresh()
    expect(t.backend.fetch).toHaveBeenCalledTimes(20)
    expect(t.store.read().state?.head.seq).toBe(45)
  })

  it('a review reads a list longer than the usual page cap', async () => {
    const t = setup()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.lie = t.backend.entries.slice(0, 1)
    await t.syncer.refresh()
    expect(t.store.read().frozen).not.toBeNull()
    t.backend.lie = null
    for (const k of many(25)) t.backend.add(k, 'viewer', '', 'app')
    onePerPage(t.backend)
    const done = await t.syncer.rebaseline(true) as DeviceLogRebaseline
    expect(done.head).toEqual(t.backend.state.head)
    expect(t.store.read().frozen).toBeNull()
    expect(t.store.read().state?.head.seq).toBe(27)
  })
})

describe('DeviceLogSyncer.remove asked again from its own drop', () => {
  it('appends one removal and answers ok to both asks', async () => {
    // The trust group hands a dropped key straight back (`onDropped` → remove) before the first ask's
    // first await: that second ask must join the first, not append a removal of its own.
    const t = setup()
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    let again: Promise<unknown> | null = null
    t.calls.drop.mockImplementation((pub: string) => { again ??= t.syncer.remove(pub) })
    const first = await t.syncer.remove(phone.pub)
    expect(first).toEqual({ ok: true })
    expect(await again).toEqual({ ok: true })
    expect(t.backend.entries.filter((e) => e.op === 'remove' && e.pub === phone.pub)).toHaveLength(1)
  })
})

describe('DeviceLogSyncer.remove with no answer from the backend', () => {
  /** A device on the list, and the wait for the list's own read held until `late` is called. */
  const joined = async (o: Parameters<typeof setup>[0] = {}) => {
    let late = (): void => {}
    const waits: number[] = []
    const t = setup({ sleep: (ms) => { waits.push(ms); return new Promise((done) => { late = done }) }, ...o })
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    const take = t.backend.append.getMockImplementation()!
    return { ...t, take, waits, late: () => late(), removals: () => t.backend.entries.filter((e) => e.op === 'remove') }
  }
  const unconfirmed = { ok: false, error: 'UNCONFIRMED' }

  it('is done when the list, read once more, no longer has the device', async () => {
    const t = await joined()
    t.backend.append.mockImplementationOnce(async (e) => { await t.take(e); return null })
    expect(await t.syncer.remove(phone.pub)).toEqual({ ok: true })
    // A second run finds it done, and signs nothing.
    expect(await t.syncer.remove(phone.pub)).toEqual({ ok: true })
    expect(t.removals()).toHaveLength(1)
  })

  it('reads the list anew when a read from before the removal is still on its way', async () => {
    const t = await joined()
    const read = t.backend.fetch.getMockImplementation()!
    let answer = (): void => {}
    t.backend.append.mockImplementationOnce(async (e) => {
      // It asked before the backend took the removal, and is answered after.
      const before = await read(t.store.read().state!.head.seq)
      t.backend.fetch.mockImplementationOnce(() => new Promise((done) => { answer = () => done(before) }))
      void t.syncer.refresh()
      await t.take(e)
      return null
    })
    const done = t.syncer.remove(phone.pub)
    await vi.waitFor(() => expect(t.waits).toHaveLength(1))
    answer()
    expect(await done).toEqual({ ok: true })
  })

  it('is not confirmed while the device is still on the list, and a second run removes it once', async () => {
    const t = await joined()
    t.backend.append.mockImplementationOnce(async () => null)
    expect(await t.syncer.remove(phone.pub)).toEqual(unconfirmed)
    expect(await t.syncer.remove(phone.pub)).toEqual({ ok: true })
    expect(t.removals()).toHaveLength(1)
  })

  it('is not confirmed when the backend takes it only after the list was read, and a second run says it is done', async () => {
    const t = await joined({ sleep: async () => {} })
    let entry: DevLogEntry | null = null
    t.backend.append.mockImplementationOnce(async (e) => { entry = e; return null })
    expect(await t.syncer.remove(phone.pub)).toEqual(unconfirmed)
    await t.take(entry!)
    expect(await t.syncer.remove(phone.pub)).toEqual({ ok: true })
    expect(t.removals()).toHaveLength(1)
  })

  it('is not confirmed when the list cannot be read, and a second run says it is done', async () => {
    const t = await joined({ sleep: async () => {} })
    t.backend.append.mockImplementationOnce(async (e) => { await t.take(e); t.backend.offline = true; return null })
    expect(await t.syncer.remove(phone.pub)).toEqual(unconfirmed)
    t.backend.offline = false
    expect(await t.syncer.remove(phone.pub)).toEqual({ ok: true })
    expect(t.removals()).toHaveLength(1)
  })

  it('waits for the list no longer than five seconds', async () => {
    const t = await joined()
    t.backend.append.mockImplementationOnce(async (e) => { await t.take(e); return null })
    t.backend.fetch.mockImplementationOnce(() => new Promise(() => {}))
    const done = t.syncer.remove(phone.pub)
    await vi.waitFor(() => expect(t.waits).toEqual([5_000]))
    t.late()
    expect(await done).toEqual(unconfirmed)
  })

  it('is not confirmed by the list of another account', async () => {
    let signIn = 'first'
    const t = await joined({ signIn: () => signIn })
    const other = FakeBackend.of('u_other')
    t.backend.append.mockImplementationOnce(async () => { signIn = 'second'; t.backend.fetch.mockImplementation(other.fetch); return null })
    expect(await t.syncer.remove(phone.pub)).toEqual(unconfirmed)
    expect(t.store.read().state?.acct).toBe('u_other')
  })

  /** A frozen list takes a removal by its signature alone: not the checked list that says one is done. */
  it.each<[string, DeviceLogAppendAnswer | null]>([
    ['no answer', null], ['a stale list', { error: 'STALE_HEAD' }],
  ])('is not confirmed by a frozen list, after %s', async (_name, answer) => {
    const t = await joined({ sleep: () => new Promise((done) => setTimeout(done, 20)) })
    const file = t.store.read()
    t.store.write({ ...file, frozen: { reason: 'fork', at: 1, lastGoodHead: file.state!.head } })
    t.backend.append.mockImplementation(async (e) => {
      t.backend.fetch.mockImplementation(async () => ({ acct: ACCT, head: { seq: 99, hash: 'x' }, entries: [e] }))
      return answer
    })
    expect(await t.syncer.remove(phone.pub)).toEqual(unconfirmed)
    expect(t.store.read().state!.active[phone.pub]).toBeUndefined()
    expect(t.backend.state.active[phone.pub]).toBeDefined()
  })

  it('is done, with nothing signed, when another device took it off the list first', async () => {
    const t = await joined()
    t.backend.removeBy(phone.pub, me)
    await t.syncer.refresh()
    const asked = t.backend.append.mock.calls.length
    expect(await t.syncer.remove(phone.pub)).toEqual({ ok: true })
    expect(t.backend.append.mock.calls.length).toBe(asked)
    // A key the list never had is not one it removed.
    expect(await t.syncer.remove(key(60).pub)).toEqual({ ok: false, error: 'NOT_IN_LOG' })
  })

  it('is not confirmed when only a frozen list says it is off', async () => {
    const t = await joined()
    const file = t.store.read()
    t.store.write({ ...file, frozen: { reason: 'fork', at: 1, lastGoodHead: file.state!.head } })
    t.backend.removeBy(phone.pub, me)
    await t.syncer.refresh()
    expect(t.store.read().state!.active[phone.pub]).toBeUndefined()
    expect(await t.syncer.remove(phone.pub)).toEqual(unconfirmed)
  })

  it('is not confirmed by what a frozen list took, once the list checks out again without it', async () => {
    const t = await joined({ sleep: () => new Promise((done) => setTimeout(done, 20)) })
    const file = t.store.read()
    t.store.write({ ...file, frozen: { reason: 'invalid', at: 1, lastGoodHead: file.state!.head } })
    const real = t.backend.fetch.getMockImplementation()!
    t.backend.append.mockImplementationOnce(async (e) => {
      t.backend.fetch.mockImplementation(async () => ({ acct: ACCT, head: file.state!.head, entries: [e] }))
      return null
    })
    expect(await t.syncer.remove(phone.pub)).toEqual(unconfirmed)
    t.backend.fetch.mockImplementation(real)
    t.backend.add(key(8), 'viewer', '', 'other')
    await t.syncer.refresh()
    expect(t.store.read()).toMatchObject({ frozen: null, state: { head: t.backend.state.head } })
    expect(await t.syncer.remove(phone.pub)).toEqual(unconfirmed)
  })

  it('is not confirmed by the list of the sign-in before, not read again yet', async () => {
    let signIn = 'first'
    const t = await joined({ signIn: () => signIn })
    expect(await t.syncer.remove(phone.pub)).toEqual({ ok: true })
    signIn = 'second'
    expect(await t.syncer.remove(phone.pub)).toEqual(unconfirmed)
  })

  it('a refusal says why, without reading the list again, and so does a second run', async () => {
    const t = await joined()
    t.backend.append.mockImplementation(async () => ({ error: 'TOO_MANY' }))
    const reads = t.backend.fetch.mock.calls.length
    const refused = { ok: false, error: 'REFUSED', detail: 'TOO_MANY' }
    expect(await t.syncer.remove(phone.pub)).toEqual(refused)
    expect(await t.syncer.remove(phone.pub)).toEqual(refused)
    expect(t.backend.fetch.mock.calls.length).toBe(reads)
  })
})

describe('DeviceLogSyncer — register refusals', () => {
  it('keeps why the backend refused this machine\'s key, until a register gets through', async () => {
    const t = setup()
    t.backend.append.mockImplementationOnce(async () => ({ error: 'TOO_MANY' }))
    await t.syncer.register()
    expect(t.syncer.list().registerError).toBe('TOO_MANY')
    await t.syncer.register()
    expect(t.backend.state.active[me.pub]).toBeDefined()
    expect(t.syncer.list().registerError).toBeUndefined()
  })

  it('says a refusal in words by its length, never its words', async () => {
    const lines: string[] = []
    const t = setup({ log: (line) => lines.push(line) })
    t.backend.append.mockImplementationOnce(async () => ({ error: 'peer said /Users/sentinel/x' }))
    await t.syncer.register()
    // The Desktop shows registerError (deviceDisplay.ts): a backend's words become REFUSED (#5366).
    expect(t.syncer.list().registerError).toBe('REFUSED')
    expect(lines.join('\n')).not.toContain('sentinel')
    expect(lines).toContain('[devlog] register refused: text(27)')
  })

  it('a removal the backend refuses says its code, or none, never its words (#5366)', async () => {
    const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'.repeat(30).slice(0, 2000)
    const lines: string[] = []
    const t = setup({ log: (line) => lines.push(line) })
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.append.mockImplementationOnce(async () => ({ error: OUTSIDE }))
    const words = await t.syncer.remove(phone.pub)
    expect(words).toEqual({ ok: false, error: 'REFUSED' })
    expect(lines).toContain('[devlog] remove refused: text(2000)')
    t.backend.append.mockImplementationOnce(async () => ({ error: 'TOO_MANY' }))
    const coded = await t.syncer.remove(box2.pub)
    expect(coded).toEqual({ ok: false, error: 'REFUSED', detail: 'TOO_MANY' })
    expect(lines).toContain('[devlog] remove refused: TOO_MANY')
    expect(JSON.stringify([words, coded, t.syncer.list(), lines])).not.toContain('OUTSIDE-WORDS-5366')
  })

  // A code-shaped word is still the backend's words: only a code the device log lists reaches the Desktop (#5366).
  it('a code-shaped refusal the device log does not list is REFUSED; a listed one passes (#5366)', async () => {
    const t = setup()
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.append.mockImplementationOnce(async () => ({ error: 'CALL_18005550100_TO_UNLOCK' }))
    await t.syncer.register()
    expect(t.syncer.list().registerError).toBe('REFUSED')
    t.backend.append.mockImplementationOnce(async () => ({ error: 'KEY_REMOVED' }))
    await t.syncer.register()
    expect(t.syncer.list().registerError).toBe('KEY_REMOVED')
    await t.syncer.register()
    t.backend.append.mockImplementationOnce(async () => ({ error: 'CALL_18005550100_TO_UNLOCK' }))
    expect(await t.syncer.remove(phone.pub)).toEqual({ ok: false, error: 'REFUSED' })
    expect(JSON.stringify(t.syncer.list())).not.toContain('CALL_18005550100')
  })

  it('a race (STALE_HEAD) is not a refusal', async () => {
    const t = setup()
    t.backend.append.mockImplementation(async () => ({ error: 'STALE_HEAD' }))
    await t.syncer.register()
    expect(t.syncer.list().registerError).toBeUndefined()
  })
})

describe('DeviceLogSyncer.sweepStale', () => {
  const DAY = 24 * 60 * 60_000
  const NOW = 400 * DAY
  /** Machine keys whose public key sorts before / after this machine's. */
  const pool = Array.from({ length: 40 }, (_, i) => key(100 + i))
  const smaller = pool.find((k) => k.pub < me.pub)!
  const larger = pool.find((k) => k.pub > me.pub)!
  let clock: number
  let seen: Record<string, number> | null
  /** Since when the backend's record of last uses runs (null: it does not say). */
  let since: number | null
  let lines: string[]
  let t: ReturnType<typeof setup>
  beforeEach(() => {
    clock = NOW
    seen = {}
    since = 1_000
    lines = []
    t = setup({ now: () => clock, seen: async () => seen && { seen, since }, log: (l) => lines.push(l) })
  })
  const active = (pub: string): boolean => !!t.backend.state.active[pub]

  it('removes only app keys added and last used over 180 days ago', async () => {
    const stale = key(50), usedLately = key(51), young = key(52), suspended = key(53)
    t.backend.add(larger, 'machine', MID2, 'old-box', 1_000)
    t.backend.add(stale, 'viewer', '', 'old-browser', 1_000)
    t.backend.add(usedLately, 'viewer', '', 'phone', 1_000)
    t.backend.add(young, 'viewer', '', 'new-browser', NOW - 10 * DAY)
    t.backend.add(suspended, 'viewer', '', 'forked', 1_000)
    seen = { [usedLately.pub]: NOW - DAY, [larger.pub]: 1_000 }
    await t.syncer.register()
    t.store.write({ ...t.store.read(), suspended: [suspended.pub] })
    await t.syncer.sweepStale()
    expect(active(stale.pub)).toBe(false)
    expect([usedLately, young, suspended, larger, me].every((k) => active(k.pub))).toBe(true)
    expect(t.backend.entries.at(-1)).toMatchObject({ op: 'remove', pub: stale.pub, signer: me.pub })
    expect(lines).toContain(`[devlog] removed unused device ${fingerprint(b64d(stale.pub))}, not used since 1970-01-01`)
  })

  it('a key last used over 180 days ago goes whatever the record says of the others', async () => {
    const old = key(50)
    t.backend.add(old, 'viewer', '', 'app', 1_000)
    seen = { [old.pub]: 2_000 }
    since = null
    await t.syncer.register()
    await t.syncer.sweepStale()
    expect(active(old.pub)).toBe(false)
    expect(lines).toContain(`[devlog] removed unused device ${fingerprint(b64d(old.pub))}, last used 1970-01-01`)
  })

  it('a key with no last use is unused only when the record has run since before the cutoff', async () => {
    // A Redis that came back empty (restart, eviction) answers no last use for anyone: that is "not
    // known", not "not used" — an app opened once a month must not be signed out by it.
    const app = key(50)
    t.backend.add(app, 'viewer', '', 'app', NOW - 200 * DAY)
    seen = { [app.pub]: NOW - 100 * DAY }
    await t.syncer.register()
    await t.syncer.sweepStale()
    expect(active(app.pub)).toBe(true)
    seen = {}
    since = null // the record is gone, or a backend that does not say
    clock += 7 * 60 * 60_000
    await t.syncer.sweepStale()
    expect(active(app.pub)).toBe(true)
    since = clock - 10 * DAY // the record started again 10 days ago
    clock += 7 * 60 * 60_000
    await t.syncer.sweepStale()
    expect(active(app.pub)).toBe(true)
    since = NOW - 190 * DAY // it has run for longer than the cutoff, and never saw this key
    clock += 7 * 60 * 60_000
    await t.syncer.sweepStale()
    expect(active(app.pub)).toBe(false)
  })

  it('the machine with the smallest key goes first; the next takes over a day later', async () => {
    // A machine before this one in key order (its turn first) that never sweeps — a build from before the
    // sweep, seen on a rollout — must not keep stale keys on the account for good.
    const stale = key(50)
    t.backend.add(smaller, 'machine', MID2, 'other-box', 1_000)
    t.backend.add(stale, 'viewer', '', 'old-browser', NOW - 180 * DAY - DAY / 2)
    await t.syncer.register()
    await t.syncer.sweepStale()
    expect(active(stale.pub)).toBe(true) // stale for the first machine, not yet for the second
    clock += DAY
    await t.syncer.sweepStale()
    expect(active(stale.pub)).toBe(false)
  })

  it('nothing while the log is frozen, or when last use cannot be asked', async () => {
    const stale = key(50)
    t.backend.add(stale, 'viewer', '', 'old-browser', 1_000)
    await t.syncer.register()
    seen = null
    await t.syncer.sweepStale()
    expect(active(stale.pub)).toBe(true)
    t.store.write({ ...t.store.read(), frozen: { reason: 'fork', at: NOW, lastGoodHead: t.store.read().state!.head } })
    seen = {}
    await t.syncer.sweepStale()
    expect(active(stale.pub)).toBe(true)
    // Neither counted as a sweep: the next offer runs.
    t.store.write({ ...t.store.read(), frozen: null })
    await t.syncer.sweepStale()
    expect(active(stale.pub)).toBe(false)
  })

  it('passes over a key another device took out meanwhile: not signed, not logged as its own', async () => {
    const [first, second] = [key(50), key(51)]
    t = setup({ now: () => clock, seen: async () => seen && { seen, since }, log: (l) => lines.push(l),
      sleep: async () => { t.backend.removeBy(second.pub, larger); await t.syncer.refresh() } })
    t.backend.add(first, 'viewer', '', 'a', 1_000)
    t.backend.add(second, 'viewer', '', 'b', 1_000)
    t.backend.add(larger, 'machine', MID2, 'old-box', 1_000)
    await t.syncer.register()
    await t.syncer.sweepStale()
    expect([first, second].some((k) => active(k.pub))).toBe(false)
    expect(lines.filter((l) => l.includes(fingerprint(b64d(second.pub))) && l.includes('removed unused'))).toEqual([])
  })

  it('at most 20 per sweep, and one sweep per 6 hours', async () => {
    const apps = pool.slice(0, 25)
    for (const k of apps) t.backend.add(k, 'viewer', '', 'app', 1_000)
    await t.syncer.register()
    await t.syncer.sweepStale()
    expect(apps.filter((k) => active(k.pub))).toHaveLength(5)
    clock += 5 * 60 * 60_000
    await t.syncer.sweepStale()
    expect(apps.filter((k) => active(k.pub))).toHaveLength(5)
    clock += 60 * 60_000
    await t.syncer.sweepStale()
    expect(apps.filter((k) => active(k.pub))).toHaveLength(0)
  })

  it('stops at the first refusal', async () => {
    const a = key(50), b = key(51)
    t.backend.add(a, 'viewer', '', 'a', 1_000)
    t.backend.add(b, 'viewer', '', 'b', 1_000)
    await t.syncer.register()
    t.backend.append.mockImplementationOnce(async () => ({ error: 'RATE_LIMITED' }))
    await t.syncer.sweepStale()
    expect(active(a.pub) && active(b.pub)).toBe(true)
    expect(t.backend.append).toHaveBeenCalledTimes(2) // register + the refused removal
  })
})

describe('DeviceLogSyncer — "It\'s mine", once for the account', () => {
  const later = key(5)
  /** box2 was on the account before this machine joined (trusted, never new); phone joined after (new). */
  async function joined(opts: Parameters<typeof setup>[0] = {}) {
    const t = setup({ acks: true, ...opts })
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.refresh()
    expect(t.store.read().pending).toEqual([phone.pub])
    t.calls.announce.mockClear()
    t.calls.changed.mockClear()
    t.backend.fetchAcks.mockClear()
    return t
  }

  it('a trusted older device\'s "It\'s mine" takes the new key off the list here, and says on which', async () => {
    const lines: string[] = []
    const t = await joined({ log: (l) => lines.push(l) })
    t.backend.acks.push(t.backend.ack(box2, phone.pub))
    await t.syncer.refresh()
    expect(t.store.read().pending).toEqual([])
    expect(t.syncer.list().members.find((m) => m.pub === phone.pub)).toMatchObject({ pending: false, confirmed: { by: box2.pub, label: 'box2', at: 5_000 } })
    expect(t.syncer.list().members.find((m) => m.pub === box2.pub)?.confirmed).toBeUndefined()
    expect(t.calls.changed).toHaveBeenCalled()
    expect(lines).toContain(`[devlog] ${fingerprint(b64d(phone.pub))} was confirmed as yours on ${fingerprint(b64d(box2.pub))}: no longer new here`)
    // It stays trusted as it was: an acknowledgement adds no trust and takes none away.
    expect(t.calls.drop.mock.calls.map(([pub]) => pub)).not.toContain(phone.pub)
  })

  it('logs the confirmed key and the one that confirmed it by fingerprint, never the names a person gave them', async () => {
    const lines: string[] = []
    const t = setup({ acks: true, log: (l) => lines.push(l) })
    t.backend.add(box2, 'machine', MID2, 'sentinel-box')
    await t.syncer.register()
    t.backend.add(phone, 'viewer', '', 'sentinel-phone')
    await t.syncer.refresh()
    t.backend.acks.push(t.backend.ack(box2, phone.pub))
    await t.syncer.refresh()
    expect(t.syncer.list().members.find((m) => m.pub === phone.pub)?.confirmed).toMatchObject({ label: 'sentinel-box' })
    expect(lines.join('\n')).not.toContain('sentinel')
    expect(lines).toContain(`[devlog] ${fingerprint(b64d(phone.pub))} was confirmed as yours on ${fingerprint(b64d(box2.pub))}: no longer new here`)
  })

  it('asks from just below the oldest key new here, and not at all while nothing is new', async () => {
    const t = await joined()
    await t.syncer.refresh()
    expect(t.backend.fetchAcks).toHaveBeenCalledWith(t.backend.state.active[phone.pub].seq - 1)
    t.syncer.dismiss({ pub: phone.pub })
    t.backend.fetchAcks.mockClear()
    await t.syncer.refresh()
    expect(t.backend.fetchAcks).not.toHaveBeenCalled()
  })

  it('a device confirmed while this machine was away is announced once, as every new key is, then taken off the list', async () => {
    const t = setup({ acks: true })
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.add(later, 'viewer', '', 'later')
    t.backend.acks.push(t.backend.ack(box2, phone.pub))
    await t.syncer.refresh()
    // The one-time "New device" never waits on, or is skipped for, anyone's word.
    expect(t.calls.announce.mock.calls.map(([m]) => m.pub)).toEqual([phone.pub, later.pub])
    expect(t.store.read().pending).toEqual([later.pub])
    await t.syncer.refresh()
    expect(t.calls.announce).toHaveBeenCalledTimes(2)
  })

  it('stays as before when the acknowledgements cannot be read, or the read fails', async () => {
    for (const fail of ['no route', 'throws'] as const) {
      const lines: string[] = []
      const t = setup({ acks: true, log: (l) => lines.push(l) })
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
      if (fail === 'no route') t.backend.acksRoute = false
      else t.backend.fetchAcks.mockRejectedValueOnce(new Error('down'))
      t.backend.add(phone, 'viewer', '', 'phone')
      t.backend.acks.push(t.backend.ack(box2, phone.pub))
      await t.syncer.refresh()
      expect(t.calls.announce, fail).toHaveBeenCalledWith(expect.objectContaining({ pub: phone.pub }))
      expect(t.store.read().pending, fail).toEqual([phone.pub])
      if (fail === 'throws') expect(lines.some((l) => l.includes('could not read which devices were confirmed: Error'))).toBe(true)
    }
  })

  describe('what is ignored', () => {
    it('a key vouching for itself, a bad signature, the wrong entry, another account, or this machine\'s own', async () => {
      const t = await joined()
      const good = t.backend.ack(box2, phone.pub)
      t.backend.acks.push(
        t.backend.ack(phone, phone.pub),
        { ...good, at: good.at + 1 },
        t.backend.ack(box2, phone.pub, t.backend.state.active[phone.pub].seq - 1),
        t.backend.ack(box2, phone.pub, undefined, 'acct-2'),
        t.backend.ack(me, phone.pub),
        { junk: true },
      )
      await t.syncer.refresh()
      expect(t.store.read().pending).toEqual([phone.pub])
      expect(t.store.read().confirmed).toBeUndefined()
      expect(t.calls.changed).not.toHaveBeenCalled()
    })

    it('a signer that is itself new here: two new devices must not vouch for each other', async () => {
      const t = await joined()
      t.backend.add(later, 'viewer', '', 'later')
      await t.syncer.refresh()
      t.backend.acks.push(t.backend.ack(later, phone.pub), t.backend.ack(phone, later.pub))
      await t.syncer.refresh()
      expect(t.store.read().pending).toEqual([phone.pub, later.pub])
    })

    it('a signer that is gone (removed, or joined and left before anyone looked)', async () => {
      const t = await joined()
      t.backend.add(later, 'viewer', '', 'later')
      await t.syncer.refresh()
      const fromLater = t.backend.ack(later, phone.pub)
      const fromBox2 = t.backend.ack(box2, phone.pub)
      t.backend.removeBy(later.pub, later)
      t.backend.removeBy(box2.pub, me)
      t.backend.acks.push(fromLater, fromBox2)
      await t.syncer.refresh()
      expect(t.store.read().departed?.map((d) => d.pub)).toEqual([later.pub])
      expect(t.store.read().pending).toEqual([phone.pub])
    })

    it('a signer suspended here, unpaired here, or tombstoned here', async () => {
      for (const how of ['suspended', 'blocked', 'tombstoned'] as const) {
        const t = await joined(how === 'blocked' ? { blocked: [box2.pub] } : how === 'tombstoned' ? { tombstoned: [box2.pub] } : {})
        if (how === 'suspended') t.store.write({ ...t.store.read(), suspended: [box2.pub] })
        t.backend.acks.push(t.backend.ack(box2, phone.pub))
        await t.syncer.refresh()
        expect(t.store.read().pending, how).toEqual([phone.pub])
      }
    })

    it('never lifts a suspension: a key a fork suspended here stays new and suspended', async () => {
      const t = await joined()
      t.store.write({ ...t.store.read(), suspended: [phone.pub] })
      t.backend.acks.push(t.backend.ack(box2, phone.pub))
      await t.syncer.refresh()
      expect(t.backend.fetchAcks).not.toHaveBeenCalled()
      expect(t.store.read()).toMatchObject({ pending: [phone.pub], suspended: [phone.pub] })
      expect(t.calls.resume).not.toHaveBeenCalled()
    })

    it('nothing at all while the log is frozen here', async () => {
      const t = await joined()
      t.store.write({ ...t.store.read(), frozen: { reason: 'fork', at: 1, lastGoodHead: t.backend.state.head } })
      t.backend.acks.push(t.backend.ack(box2, phone.pub))
      await t.syncer.refresh()
      expect(t.backend.fetchAcks).not.toHaveBeenCalled()
      expect(t.store.read().pending).toEqual([phone.pub])
    })

    it('a key looked at here while the acknowledgements were on their way is left as the person left it', async () => {
      const t = await joined()
      t.backend.acks.push(t.backend.ack(box2, phone.pub))
      t.backend.fetchAcks.mockImplementationOnce(async () => { t.syncer.dismiss({ pub: phone.pub }); return t.backend.acks })
      await t.syncer.refresh()
      expect(t.store.read().confirmed).toBeUndefined()
      expect(t.calls.changed).toHaveBeenCalledOnce() // the dismissal's own
    })
  })

  it('the mark goes with the key: a confirmed key removed later leaves none behind', async () => {
    const t = await joined()
    t.backend.acks.push(t.backend.ack(box2, phone.pub))
    await t.syncer.refresh()
    expect(t.store.read().confirmed?.[phone.pub]).toBeDefined()
    t.backend.removeBy(phone.pub, me)
    await t.syncer.refresh()
    expect(t.store.read().confirmed).toBeUndefined()
    // Confirmed, not new: its removal is not a "joined and left before you looked".
    expect(t.store.read().departed ?? []).toEqual([])
  })

  describe('"It\'s mine" here is shared', () => {
    it('for the one device the person pressed it for, signed by this machine for the entry that added it', async () => {
      for (const opts of [{ pub: phone.pub }, { pubs: [phone.pub] }]) {
        const t = await joined()
        expect(await t.syncer.dismiss({ ...opts, confirm: true })).toBe(true)
        expect(t.store.read().pending).toEqual([])
        expect(t.backend.acks).toHaveLength(1)
        expect(t.backend.acks[0]).toMatchObject({ signer: me.pub, pub: phone.pub, addSeq: t.backend.state.active[phone.pub].seq, acct: ACCT })
        // What every other device checks it against: the same log.
        expect(checkDevAck(t.backend.state, t.backend.acks[0]).ok).toBe(true)
      }
    })

    it('never for a list looked at, every device at once, the baseline, or without "It\'s mine"', async () => {
      const t = await joined()
      t.backend.add(later, 'viewer', '', 'later')
      await t.syncer.refresh()
      expect(await t.syncer.dismiss({ pubs: [phone.pub, later.pub], confirm: true })).toBe(false)
      const u = await joined()
      expect(await u.syncer.dismiss({ pub: phone.pub })).toBe(false)
      expect(await u.syncer.dismiss({ confirm: true })).toBe(false)
      expect(await u.syncer.dismiss({ baseline: true, confirm: true })).toBe(false)
      expect(t.backend.postAck).not.toHaveBeenCalled()
      expect(u.backend.postAck).not.toHaveBeenCalled()
    })

    it('never for a key that was not new here, or this machine\'s own', async () => {
      const t = await joined()
      expect(await t.syncer.dismiss({ pub: box2.pub, confirm: true })).toBe(false)
      expect(await t.syncer.dismiss({ pub: me.pub, confirm: true })).toBe(false)
      t.syncer.dismiss({ pub: phone.pub })
      expect(await t.syncer.dismiss({ pub: phone.pub, confirm: true })).toBe(false)
      expect(t.backend.postAck).not.toHaveBeenCalled()
    })

    it('for a suspended key only when "It\'s mine" lifted the suspension here', async () => {
      const t = await joined()
      t.store.write({ ...t.store.read(), suspended: [phone.pub] })
      expect(await t.syncer.dismiss({ pubs: [phone.pub], confirm: true })).toBe(false)
      expect(t.store.read().suspended).toEqual([phone.pub])
      expect(await t.syncer.dismiss({ pub: phone.pub, confirm: true })).toBe(true)
      expect(t.store.read().suspended).toEqual([])
    })

    it('not from a frozen log, or one this machine is not on — the key is marked seen here all the same', async () => {
      const t = await joined()
      t.store.write({ ...t.store.read(), frozen: { reason: 'fork', at: 1, lastGoodHead: t.backend.state.head } })
      expect(await t.syncer.dismiss({ pub: phone.pub, confirm: true })).toBe(false)
      expect(t.store.read().pending).toEqual([])
      const u = await joined()
      const file = u.store.read()
      const { [me.pub]: _gone, ...others } = file.state!.active
      u.store.write({ ...file, state: { ...file.state!, active: others } })
      expect(await u.syncer.dismiss({ pub: phone.pub, confirm: true })).toBe(false)
      expect(t.backend.postAck).not.toHaveBeenCalled()
      expect(u.backend.postAck).not.toHaveBeenCalled()
    })

    it('says which key it could not vouch for by its fingerprint, never the name a person gave it', async () => {
      const lines: string[] = []
      const t = setup({ acks: true, log: (l) => lines.push(l) })
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
      t.backend.add(phone, 'viewer', '', 'sentinel-phone')
      await t.syncer.refresh()
      t.backend.acksRoute = false
      expect(await t.syncer.dismiss({ pub: phone.pub, confirm: true })).toBe(false)
      expect(lines.join('\n')).not.toContain('sentinel')
      expect(lines).toContain(`[devlog] could not tell your other devices that ${fingerprint(b64d(phone.pub))} is yours: they still show it as new`)
    })

    it('a backend that does not take it (or predates it) leaves the dismissal here, and says so', async () => {
      const lines: string[] = []
      const t = await joined({ log: (l) => lines.push(l) })
      t.backend.acksRoute = false
      expect(await t.syncer.dismiss({ pub: phone.pub, confirm: true })).toBe(false)
      expect(t.store.read().pending).toEqual([])
      expect(lines.some((l) => l.includes('could not tell your other devices'))).toBe(true)
      const u = await joined({ log: (l) => lines.push(l) })
      u.backend.postAck.mockRejectedValueOnce(new Error('boom'))
      expect(await u.syncer.dismiss({ pub: phone.pub, confirm: true })).toBe(false)
      expect(lines.some((l) => l.includes('could not share "It\'s mine": Error'))).toBe(true)
    })

    it('a machine with nothing to share it with keeps "It\'s mine" here', async () => {
      const t = setup()
      t.backend.add(box2, 'machine', MID2, 'box2')
      await t.syncer.register()
      t.backend.add(phone, 'viewer', '', 'phone')
      await t.syncer.refresh()
      expect(await t.syncer.dismiss({ pub: phone.pub, confirm: true })).toBe(false)
      expect(t.store.read().pending).toEqual([])
    })

    it('reaches the other machine: its banner goes, and says where it was confirmed', async () => {
      // Two machines of one account, each with its own copy of the log, against one backend.
      const backend = new FakeBackend()
      backend.add(box2, 'machine', MID2, 'box2')
      const here = setup({ acks: true, backend })
      await here.syncer.register()
      backend.add(phone, 'viewer', '', 'phone')
      await here.syncer.refresh()
      const there = new DeviceLogSyncer({
        store: new DeviceLogStore(join(mkdtempSync(join(tmpdir(), 'devlog-')), 'devlog.json')),
        identity: () => box2, signIn: () => null, self: () => ({ machineId: MID2, label: 'box2' }),
        fetch: backend.fetch, append: backend.append, fetchAcks: backend.fetchAcks, postAck: backend.postAck,
        adopt: () => {}, drop: () => {}, trustedNow: () => [], tombstoned: () => false, toldAgain: () => new Set(), takeBack: () => false, machineKeys: () => new MachineKeys(new Map(), new Map()), letGo: () => {}, askGroup: async () => {}, teller: () => undefined, blocked: () => false,
        announce: () => {}, signedOut: () => {}, ownKeys: new OwnKeysStore(join(mkdtempSync(join(tmpdir(), 'own-keys-')), 'own-keys.json')), replaceKey: () => false, now: () => 6_000, sleep: async () => {},
      })
      // box2 read the log before phone joined: phone is new there too.
      const real = backend.fetch.getMockImplementation()!
      backend.fetch.mockImplementationOnce(async () => ({ acct: ACCT, head: backend.state.hashes.length ? { seq: 2, hash: backend.state.hashes[1] } : backend.state.head, entries: backend.entries.slice(0, 2) }))
      await there.refresh()
      backend.fetch.mockImplementation(real)
      await there.refresh()
      expect(there.list().pending).toEqual([phone.pub])
      expect(await here.syncer.dismiss({ pubs: [phone.pub], confirm: true })).toBe(true)
      await there.refresh()
      expect(there.list().pending).toEqual([])
      expect(there.list().members.find((m) => m.pub === phone.pub)?.confirmed).toEqual({ by: me.pub, label: 'my-mac', at: 6_000 })
    })
  })
})

describe('DeviceLogSyncer — a log that cannot be read', () => {
  const TORN = '{"state":{"acct":"'
  const tornLog = (): string => {
    const path = join(mkdtempSync(join(tmpdir(), 'devlog-')), 'devlog.json')
    writeFileSync(path, TORN)
    return path
  }

  // The reader's retries wait on Atomics.wait: recorded, not slept. Its one line per file is the reader's own test.
  beforeEach(() => {
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('a log that cannot be read stops the syncer, and nothing is written', async () => {
    const path = tornLog()
    const log = vi.fn()
    const t = setup({ store: new DeviceLogStore(path), log, seen: async () => ({ seen: {}, since: 0 }) })
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    expect(log).toHaveBeenCalledWith('[devlog] refresh failed: StateFileUnreadable')
    await t.syncer.register()
    await t.syncer.sweepStale()
    expect(readFileSync(path, 'utf8')).toBe(TORN)
    expect(t.backend.fetch).not.toHaveBeenCalled()
    expect(t.backend.append).not.toHaveBeenCalled()
    expect(t.calls.adopt).not.toHaveBeenCalled()
    // The trust group swaps no roster, and trusts nobody new, on a log it cannot read.
    expect(t.syncer.current()).toBe(false)
    expect(() => t.syncer.suspendedKeys()).toThrow(StateFileUnreadable)
  })

  it('a removal is refused, not thrown at a caller that started it and walked away', async () => {
    const t = setup({ store: new DeviceLogStore(tornLog()) })
    // A code, never the error's sentence: the person's line is the device log's own (DEVLOG_LINES, #5366).
    await expect(t.syncer.remove(box2.pub)).resolves.toEqual({ ok: false, error: 'UNAVAILABLE', detail: 'STATE_UNREADABLE' })
    expect(t.calls.drop).not.toHaveBeenCalled()
    expect(t.backend.append).not.toHaveBeenCalled()
  })

  it('a removal over an unreadable log passes on no word of the error: not in the answer, not in the log (#5366)', async () => {
    const MARKER = 'OUTSIDE_MARKER_'.padEnd(2_000, 'x')
    const store = new DeviceLogStore(tornLog())
    vi.spyOn(store, 'read').mockImplementation(() => { throw new StateFileUnreadable('devlog.json', MARKER) })
    const log = vi.fn()
    const t = setup({ store, log })
    const answer = await t.syncer.remove(box2.pub)
    expect(answer).toEqual({ ok: false, error: 'UNAVAILABLE', detail: 'STATE_UNREADABLE' })
    expect(log).toHaveBeenCalledWith('[devlog] remove failed: StateFileUnreadable')
    expect(JSON.stringify([answer, log.mock.calls])).not.toContain('OUTSIDE_MARKER')
  })

  it('an archive that cannot be read stops a switch of accounts before the trust stores move', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'devlog-')), 'devlog.json')
    const archive = path.replace(/\.json$/, '.archive.json')
    const switchAccount = vi.fn()
    const log = vi.fn()
    const who = { user: 'u1', acct: ACCT }
    const t = setup({ store: new DeviceLogStore(path), signIn: () => who.user, signInAcct: () => who.acct, switchAccount, log })
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    writeFileSync(archive, TORN)
    const live = readFileSync(path, 'utf8')
    who.user = 'u2'
    who.acct = 'acct-2'
    t.backend.fetch.mockImplementation(FakeBackend.of('acct-2').fetch)
    // Run on every read: a switch made and then cut short would move the stores again each time.
    await t.syncer.refresh()
    await t.syncer.refresh()
    expect(log).toHaveBeenCalledWith('[devlog] refresh failed: StateFileUnreadable')
    expect(switchAccount).not.toHaveBeenCalled()
    expect(readFileSync(path, 'utf8')).toBe(live)
    expect(readFileSync(archive, 'utf8')).toBe(TORN)
  })

  // The head is written before what the page brings is handed on: a step that threw took the rest with it, and the
  // next read found nothing new, so a NEW DEVICE alert was never shown and a removed key stayed trusted.
  it('an adoption that throws skips no alert and no removal', async () => {
    const t = setup()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.calls.adopt.mockImplementation(() => { throw new StateFileUnreadable('group.json', 'not valid JSON') })
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.removeBy(box2.pub, box2)
    await t.syncer.refresh()
    expect(t.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ pub: phone.pub }))
    expect(t.calls.drop).toHaveBeenCalledWith(box2.pub, '')
    expect(t.calls.removed).toHaveBeenCalledWith(expect.objectContaining({ pub: box2.pub, selfRemoved: true }))
  })

  it('a kept log that cannot be read trusts nobody new from a page, and skips no alert and no removal', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'devlog-')), 'devlog.json')
    const archive = path.replace(/\.json$/, '.archive.json')
    const t = setup({ store: new DeviceLogStore(path) })
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    writeFileSync(archive, TORN)
    t.calls.adopt.mockClear()
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.removeBy(box2.pub, box2)
    await t.syncer.refresh()
    expect(t.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ pub: phone.pub }))
    expect(t.calls.drop).toHaveBeenCalledWith(box2.pub, '')
    expect(t.calls.adopt).not.toHaveBeenCalled()
    expect(t.store.read().state?.head).toEqual(t.backend.state.head)
    expect(readFileSync(archive, 'utf8')).toBe(TORN)
  })

  it('a review whose adoption throws still drops, resumes and announces', async () => {
    const t = setup()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.lie = t.backend.entries.slice(0, 1)
    await t.syncer.refresh() // frozen (rolled back)
    t.backend.lie = null
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.removeBy(box2.pub, box2)
    t.calls.adopt.mockImplementation(() => { throw new StateFileUnreadable('group.json', 'not valid JSON') })
    expect(await t.syncer.rebaseline(true)).toMatchObject({ head: t.backend.state.head })
    expect(t.calls.drop).toHaveBeenCalledWith(box2.pub, '')
    expect(t.calls.resume).toHaveBeenCalled()
    expect(t.calls.announce).toHaveBeenCalledWith(expect.objectContaining({ pub: phone.pub }))
  })
})

describe('DeviceLogSyncer: a removal another device told', () => {
  const told = (k: { pub: string }): string => `told:${k.pub}`
  const removals = (t: ReturnType<typeof setup>): DevLogEntry[] => t.backend.entries.filter((e) => e.op === 'remove')
  /** box2 (1), me (2), phone (3) and evil (4) on the log; phone and evil are new here. */
  const joined = async (opts: Parameters<typeof setup>[0] = {}) => {
    const t = setup(opts)
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.add(evil, 'viewer', '', 'evil')
    await t.syncer.refresh()
    return t
  }

  it.each([['a known device', box2], ['a new one', evil], ['one the log does not hold', key(7)]])('is signed at once, naming %s', async (_, teller) => {
    const t = await joined()
    const reads = t.backend.fetch.mock.calls.length
    expect(await t.syncer.remove(phone.pub, teller.pub)).toEqual({ ok: true })
    // Dropped, then on its way: nothing is read or waited for first.
    const [dropped, appended, read] = [t.calls.drop.mock.invocationCallOrder[0], t.backend.append.mock.invocationCallOrder[1], t.backend.fetch.mock.invocationCallOrder[reads]]
    expect(t.calls.drop).toHaveBeenCalledWith(phone.pub, teller.pub)
    expect(dropped).toBeLessThan(appended)
    expect(appended).toBeLessThan(read)
    expect(removals(t)).toEqual([expect.objectContaining({ pub: phone.pub, signer: me.pub, label: told(teller) })])
  })

  it('carries the removed device\'s own name when the person removes it here', async () => {
    const t = await joined({ tellers: { [phone.pub]: evil.pub } })
    await t.syncer.remove(phone.pub)
    expect(removals(t)[0].label).toBe('phone')
  })

  it('told by nobody it can name, is signed as told', async () => {
    const t = await joined()
    expect(await t.syncer.remove(phone.pub, '')).toEqual({ ok: true })
    expect(t.calls.drop).toHaveBeenCalledWith(phone.pub, '')
    expect(removals(t)).toEqual([expect.objectContaining({ pub: phone.pub, signer: me.pub, label: 'told:' })])
  })

  it('signs a kept removal by the word it has by then', async () => {
    const first = await joined()
    const tellers: Record<string, string> = {}
    const t = setup({ store: first.store, backend: first.backend, tombstoned: [phone.pub], tellers })
    const take = t.backend.append.getMockImplementation()!
    t.backend.append.mockImplementationOnce(async (e) => { tellers[phone.pub] = evil.pub; t.backend.add(key(8), 'viewer', '', 'other'); return take(e) })
    expect(await t.syncer.remove(phone.pub, undefined, true)).toEqual({ ok: true })
    expect(removals(t)).toEqual([expect.objectContaining({ pub: phone.pub, label: told(evil) })])
  })

  it.each([
    ['linked again', (t: Awaited<ReturnType<typeof joined>>) => { t.tombstoned.delete(phone.pub) }],
    ['told of again', (t: Awaited<ReturnType<typeof joined>>) => { t.toldAgain.add(phone.pub) }],
  ])('a removal is not made a second time after a lost race once its device is %s', async (_, meanwhile) => {
    const t = await joined()
    t.backend.append.mockImplementationOnce(async () => { meanwhile(t); return { error: 'STALE_HEAD' } })
    expect(await t.syncer.remove(phone.pub)).toEqual({ ok: false, error: 'UNAVAILABLE' })
    expect(t.calls.drop).toHaveBeenCalledOnce()
    expect(removals(t)).toEqual([])
  })

  it('a removal the group could not keep is still tried again after a lost race: its device is blocked here', async () => {
    const t = await joined()
    const take = t.backend.append.getMockImplementation()!
    t.backend.append.mockImplementationOnce(async (e) => { t.tombstoned.delete(phone.pub); t.blocked.push(phone.pub); t.backend.add(key(8), 'viewer', '', 'other'); return take(e) })
    expect(await t.syncer.remove(phone.pub)).toEqual({ ok: true })
  })

  it.each([[evil.pub], [undefined]])('a removal the group has already keeps its time as it is signed: told by %s', async (teller) => {
    const first = await joined()
    const t = setup({ store: first.store, backend: first.backend, tombstoned: [phone.pub] })
    expect(await t.syncer.remove(phone.pub, teller)).toEqual({ ok: true })
    expect(t.calls.drop.mock.calls.filter(([pub, word]) => pub === phone.pub && word === teller)).toEqual([])
    expect(removals(t)).toHaveLength(1)
  })

  it('keeps the teller through an append that lost the race', async () => {
    const t = await joined()
    const original = t.backend.append.getMockImplementation()!
    t.backend.append.mockImplementationOnce(async (e) => { t.backend.add(key(8), 'viewer', '', 'other'); return original(e) })
    await t.syncer.remove(phone.pub, evil.pub)
    expect(removals(t)).toEqual([expect.objectContaining({ pub: phone.pub, label: told(evil) })])
  })

  it('names the teller when it is signed later: the append failed, and the daemon started again', async () => {
    const first = await joined()
    first.backend.append.mockImplementationOnce(async () => null)
    expect(await first.syncer.remove(phone.pub, evil.pub)).toEqual({ ok: false, error: 'UNCONFIRMED' })
    expect(removals(first)).toEqual([])
    const t = setup({ store: first.store, backend: first.backend, tombstoned: [phone.pub], tellers: { [phone.pub]: evil.pub } })
    t.backend.add(key(8), 'viewer', '', 'other')
    await t.syncer.refresh()
    await vi.waitFor(() => expect(removals(t)).toHaveLength(1))
    expect(removals(t)[0]).toMatchObject({ pub: phone.pub, signer: me.pub, label: told(evil) })
  })

  it('names nobody for a removal kept from before tellers were', async () => {
    const t = setup({ tombstoned: [box2.pub] })
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    await vi.waitFor(() => expect(removals(t)).toHaveLength(1))
    expect(removals(t)[0].label).toBe('box2')
  })

  it.each([
    ['a known device', box2, { label: 'box2', flagged: false }],
    ['a new one', evil, { label: 'evil', flagged: true }],
    ['one the log does not hold', key(7), { label: '', flagged: true }],
  ])('is said on the computer that signed it, and in its history: %s', async (_, teller, by) => {
    const t = await joined()
    await t.syncer.remove(phone.pub, teller.pub)
    const toldBy = { pub: teller.pub, fingerprint: fingerprint(b64d(teller.pub)), ...by }
    expect(t.calls.removed).toHaveBeenCalledOnce()
    expect(t.calls.removed).toHaveBeenCalledWith(expect.objectContaining({ pub: phone.pub, label: 'phone', signer: me.pub, signerPending: false, toldBy }))
    expect((await t.syncer.history()).rows[0]).toMatchObject({ op: 'removed', label: 'phone', by: { pub: me.pub }, toldBy })
    // It was new here and nobody had looked at it.
    expect(t.syncer.list().departed).toEqual([expect.objectContaining({ pub: phone.pub, removedBy: me.pub, toldBy })])
    // Kept over a restart.
    expect(setup({ store: t.store, backend: t.backend }).syncer.list().departed[0].toldBy).toEqual(toldBy)
  })

  it('never takes the signer\'s own flag away', async () => {
    const t = await joined()
    const target = t.backend.state.active[phone.pub]
    const e = signDevLogEntry(nextDevLogEntry(t.backend.state, { op: 'remove', pub: target.pub, kind: target.kind, machineId: '', label: told(box2), signer: evil.pub }, 2_000), evil.priv)
    await t.backend.append(e)
    await t.syncer.refresh()
    expect(t.calls.removed).toHaveBeenCalledWith(expect.objectContaining({ signer: evil.pub, signerPending: true, toldBy: expect.objectContaining({ pub: box2.pub, flagged: false }) }))
  })

  it('is nobody for a device that signed itself out, whatever its entry says', async () => {
    const t = await joined()
    const target = t.backend.state.active[phone.pub]
    await t.backend.append(signDevLogEntry(nextDevLogEntry(t.backend.state, { op: 'remove', pub: target.pub, kind: target.kind, machineId: '', label: told(evil), signer: phone.pub }, 2_000), phone.priv))
    await t.syncer.refresh()
    expect(t.calls.removed).toHaveBeenCalledWith(expect.objectContaining({ pub: phone.pub, selfRemoved: true }))
    expect(t.calls.removed.mock.calls[0][0]).not.toHaveProperty('toldBy')
    expect(t.syncer.list().departed[0]).not.toHaveProperty('toldBy')
  })

  it('is said for one applied while the list is frozen too', async () => {
    const t = await joined()
    t.store.update((f) => ({ ...f, frozen: { reason: 'fork', at: 1, lastGoodHead: f.state!.head } }))
    const target = t.backend.state.active[phone.pub]
    await t.backend.append(signDevLogEntry(nextDevLogEntry(t.backend.state, { op: 'remove', pub: target.pub, kind: target.kind, machineId: '', label: told(evil), signer: box2.pub }, 2_000), box2.priv))
    await t.syncer.refresh()
    // Not by which: the removed device's name may have changed since the freeze.
    const toldBy = { pub: '', label: '', fingerprint: '', flagged: true }
    expect(t.calls.removed).toHaveBeenCalledWith(expect.objectContaining({ signer: box2.pub, toldBy }))
    expect(t.syncer.list().departed[0].toldBy).toEqual(toldBy)
  })

  it.each([['a known device', box2, false], ['one still new here', evil, true], ['one the review let in', key(8), true]])('is said for one a review of the list took in: %s', async (_, teller, flagged) => {
    const t = await joined()
    t.backend.lie = t.backend.entries.slice(0, 2)
    await t.syncer.refresh()
    expect(t.store.read().frozen).not.toBeNull()
    t.backend.lie = null
    t.backend.add(key(8), 'viewer', '', 'other')
    const target = t.backend.state.active[phone.pub]
    await t.backend.append(signDevLogEntry(nextDevLogEntry(t.backend.state, { op: 'remove', pub: target.pub, kind: target.kind, machineId: '', label: told(teller), signer: me.pub }, 2_000), me.priv))
    await t.syncer.rebaseline(true)
    expect(t.store.read().departed).toEqual([expect.objectContaining({ pub: phone.pub, removedBy: me.pub, toldBy: expect.objectContaining({ pub: teller.pub, flagged }) })])
  })

  it('is known to a review when the log held it before, though it was removed while the list was frozen', async () => {
    const t = await joined()
    t.syncer.dismiss({ pub: evil.pub })
    t.store.update((f) => ({ ...f, frozen: { reason: 'fork', at: 1, lastGoodHead: f.state!.head } }))
    const add = t.backend.add(key(8), 'viewer', '', 'other')
    await t.backend.append(signDevLogEntry(nextDevLogEntry(t.backend.state, { op: 'remove', pub: add.pub, kind: add.kind, machineId: '', label: told(evil), signer: box2.pub }, 2_000), box2.priv))
    t.backend.removeBy(evil.pub, box2)
    await t.syncer.refresh()
    await t.syncer.rebaseline(true)
    expect(t.store.read().departed).toEqual([expect.objectContaining({ pub: add.pub, toldBy: expect.objectContaining({ pub: evil.pub, label: 'evil', flagged: false }) })])
  })

  it('is new to a review when it left, nobody having looked at it, while the list was frozen', async () => {
    const t = await joined()
    t.store.update((f) => ({ ...f, frozen: { reason: 'fork', at: 1, lastGoodHead: f.state!.head } }))
    const add = t.backend.add(key(8), 'viewer', '', 'other')
    await t.backend.append(signDevLogEntry(nextDevLogEntry(t.backend.state, { op: 'remove', pub: add.pub, kind: add.kind, machineId: '', label: told(evil), signer: box2.pub }, 2_000), box2.priv))
    t.backend.removeBy(evil.pub, evil)
    await t.syncer.refresh()
    await t.syncer.rebaseline(true)
    expect(t.syncer.list().departed.find((d) => d.pub === add.pub)?.toldBy).toMatchObject({ pub: evil.pub, label: 'evil', flagged: true })
  })

  it('is no longer new in the list once it was looked at', async () => {
    const t = await joined()
    await t.syncer.remove(phone.pub, evil.pub)
    expect(t.syncer.list().departed[0].toldBy).toMatchObject({ pub: evil.pub, flagged: true })
    t.syncer.dismiss({ pub: evil.pub })
    expect(t.syncer.list().departed[0].toldBy).toMatchObject({ pub: evil.pub, label: 'evil', flagged: false })
  })

  it('is no longer new in the list once it was confirmed on another device', async () => {
    const t = await joined({ acks: true })
    await t.syncer.remove(phone.pub, evil.pub)
    t.backend.acks.push(t.backend.ack(box2, evil.pub))
    await t.syncer.refresh()
    expect(t.syncer.list().pending).toEqual([])
    expect(t.syncer.list().departed[0].toldBy).toMatchObject({ pub: evil.pub, flagged: false })
  })

  it('stays new in the list when it was let in by a review and nobody looked, though it is not listed as new', async () => {
    const t = await joined({ blocked: [key(8).pub] })
    t.backend.lie = t.backend.entries.slice(0, 2)
    await t.syncer.refresh()
    t.backend.lie = null
    t.backend.add(key(8), 'viewer', '', 'other')
    const target = t.backend.state.active[phone.pub]
    await t.backend.append(signDevLogEntry(nextDevLogEntry(t.backend.state, { op: 'remove', pub: target.pub, kind: target.kind, machineId: '', label: told(key(8)), signer: me.pub }, 2_000), me.priv))
    await t.syncer.rebaseline(true)
    expect(t.syncer.list().pending).not.toContain(key(8).pub)
    expect(t.syncer.list().departed[0].toldBy).toMatchObject({ pub: key(8).pub, flagged: true })
    t.syncer.dismiss({ pub: key(8).pub })
    expect(t.syncer.list().departed[0].toldBy).toMatchObject({ flagged: false })
  })

  it('stays new in the list when it left before anyone looked, and one the log never held stays unknown', async () => {
    const t = await joined()
    await t.syncer.remove(phone.pub, evil.pub)
    t.backend.removeBy(evil.pub, evil)
    await t.syncer.refresh()
    expect(t.syncer.list().departed.find((d) => d.pub === phone.pub)?.toldBy).toMatchObject({ pub: evil.pub, flagged: true })
    const u = await joined()
    await u.syncer.remove(phone.pub, key(7).pub)
    u.syncer.dismiss({ baseline: true })
    u.syncer.dismiss({ pub: key(7).pub })
    expect(u.syncer.list().departed[0].toldBy).toMatchObject({ label: '', flagged: true })
  })

  it('goes alone when it cannot be read back: the device that left is still listed', async () => {
    const t = await joined()
    await t.syncer.remove(phone.pub, evil.pub)
    const file = t.store.read()
    for (const toldBy of ['x', null, { ...file.departed![0].toldBy, flagged: 'no' }]) {
      t.store.write({ ...file, departed: [{ ...file.departed![0], toldBy: toldBy as never }] })
      const { toldBy: _t, ...rest } = file.departed![0]
      expect(t.store.read().departed).toEqual([rest])
    }
  })
})

describe('DeviceLogSyncer: a removal the backend did not take', () => {
  type Answer = DeviceLogAppendAnswer | null | undefined
  const other = key(8)
  const removed = (backend: FakeBackend): string[] => backend.entries.filter((e) => e.op === 'remove').map((e) => e.pub)
  const asked = (backend: FakeBackend): string[] => backend.append.mock.calls.filter(([e]) => e.op === 'remove').map(([e]) => e.pub)
  /** box2, me, phone and other on the log, with `gone` removed here and nothing of it taken: `link.answer` says what the
   *  backend answers from here (undefined: it takes the entry). */
  const kept = async (gone = [phone.pub], opts: Parameters<typeof setup>[0] = {}) => {
    const first = setup()
    first.backend.add(box2, 'machine', MID2, 'box2')
    await first.syncer.register()
    first.backend.add(phone, 'viewer', '', 'phone')
    first.backend.add(other, 'viewer', '', 'other')
    await first.syncer.refresh()
    const link: { answer: (e: DevLogEntry) => Answer } = { answer: () => null }
    const take = first.backend.append.getMockImplementation()!
    first.backend.append.mockImplementation(async (e) => { const a = link.answer(e); return a === undefined ? take(e) : a })
    first.backend.append.mockClear()
    /** The daemon, started (again) over the same file and list. */
    const start = () => setup({ ...opts, store: first.store, backend: first.backend, tombstoned: gone })
    return { ...start(), start, link }
  }

  type Kept = Awaited<ReturnType<typeof kept>>
  let signIn = 'one'

  it('is asked again at each check until it is taken, though nothing on the list changed, and then no more', async () => {
    const t = await kept()
    await t.syncer.register()
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([phone.pub, phone.pub])
    expect(removed(t.backend)).toEqual([])
    t.link.answer = () => undefined
    await t.syncer.register()
    expect(removed(t.backend)).toEqual([phone.pub])
    await t.syncer.register()
    expect(asked(t.backend)).toHaveLength(3)
  })

  it('is asked again by the daemon started after, naming the device that told it', async () => {
    const t = await kept([phone.pub], { tellers: { [phone.pub]: box2.pub } })
    await t.syncer.register()
    t.link.answer = () => undefined
    await t.start().syncer.register()
    expect(t.backend.entries.at(-1)).toMatchObject({ op: 'remove', pub: phone.pub, signer: me.pub, label: `told:${box2.pub}` })
  })

  it('is asked once for each device at a check, and the next ones too when one is refused for good', async () => {
    const t = await kept([phone.pub, other.pub])
    t.link.answer = (e) => (e.pub === phone.pub ? { error: 'BAD_ENTRY' } : undefined)
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([phone.pub, other.pub])
    expect(removed(t.backend)).toEqual([other.pub])
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([phone.pub, other.pub, phone.pub])
  })

  it.each([['does not answer', null], ['has had enough for now', { error: 'RATE_LIMITED' }]])('ends the check when the backend %s', async (_, answer) => {
    const t = await kept([phone.pub, other.pub])
    t.link.answer = () => answer
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([phone.pub])
  })

  it('waits while the list is frozen, and is asked at the first check after its review', async () => {
    const t = await kept()
    t.link.answer = () => undefined
    t.store.update((f) => ({ ...f, frozen: { reason: 'fork', at: 1, lastGoodHead: f.state!.head } }))
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([])
    await t.syncer.rebaseline(true)
    await t.syncer.register()
    expect(removed(t.backend)).toEqual([phone.pub])
  })

  it('is not asked signed out', async () => {
    const t = await kept([phone.pub], { signedOut: true })
    await t.syncer.refresh()
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([])
  })

  it('keeps the removal as old as it was, also when the list gains something', async () => {
    const t = await kept()
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([phone.pub])
    expect(t.calls.drop).not.toHaveBeenCalled()
    t.backend.add(key(9), 'viewer', '', 'tablet')
    await t.syncer.refresh()
    await vi.waitFor(() => expect(asked(t.backend)).toEqual([phone.pub, phone.pub]))
    expect(t.calls.drop).not.toHaveBeenCalled()
  })

  it('leaves a device linked again on another computer, which the group tells first', async () => {
    const t = await kept([phone.pub], { askGroup: async () => { t.tombstoned.delete(phone.pub) } })
    t.link.answer = () => undefined
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([])
  })

  describe('told of again by another device', () => {
    const again = async (opts: Parameters<typeof setup>[0] = {}) => {
      const t = await kept([phone.pub], opts)
      t.syncer.dismiss({}) // looked at long ago
      expect(row(t)).toMatchObject({ pending: false })
      t.toldAgain.add(phone.pub)
      t.syncer.showToldAgain()
      return t
    }
    const row = (t: Kept) => t.syncer.list().members.find((m) => m.pub === phone.pub)

    it('is new here, said once, and not asked of the list until the person answers', async () => {
      const t = await again()
      expect(row(t)).toMatchObject({ pending: true })
      expect(t.calls.announce.mock.calls.map(([m]) => m.pub)).toEqual([phone.pub])
      for (let i = 0; i < 3; i++) { t.syncer.showToldAgain(); await t.syncer.register() }
      // The daemon started after.
      const later = setup({ store: t.store, backend: t.backend, tombstoned: [phone.pub], toldAgain: [phone.pub] })
      await later.syncer.register()
      expect(row(later as Kept)).toMatchObject({ pending: true })
      expect([...t.calls.announce.mock.calls, ...later.calls.announce.mock.calls]).toHaveLength(1)
      expect(asked(t.backend)).toEqual([])
      expect(later.trusted).not.toContain(phone.pub)
      expect(later.calls.adopt.mock.calls.flatMap(([m]) => (m as Array<{ pub: string }>).map((x) => x.pub))).not.toContain(phone.pub)
      expect(await later.syncer.trustFromLog(phone.pub)).toBe('tombstoned')
    })

    it('while the list is asked for it, is asked no further', async () => {
      const t = await kept([phone.pub], { sleep: async () => { t.toldAgain.add(phone.pub) } })
      t.link.answer = () => ({ error: 'STALE_HEAD' })
      await t.syncer.register()
      expect(asked(t.backend)).toEqual([phone.pub])
    })

    it.each<[string, Parameters<DeviceLogSyncer['dismiss']>[0]]>([
      ['“Got it” for all', {}], ['“Got it” on it', { pubs: [phone.pub] }], ['the list of what was there', { baseline: true }], ['“It’s mine” on another', { pubs: [other.pub], confirm: true }],
    ])('is not answered by %s', async (_name, answer) => {
      const t = await again()
      await t.syncer.dismiss(answer)
      expect(t.calls.takeBack).not.toHaveBeenCalled()
      expect(row(t)).toMatchObject({ pending: true })
    })

    it('is told to no other device as the person’s when it can’t be back here', async () => {
      const t = await again({ acks: true, noRoom: true })
      expect(await t.syncer.dismiss({ pub: phone.pub, confirm: true })).toBe(false)
      expect(t.backend.acks).toEqual([])
      expect(row(t)).toMatchObject({ pending: true })
      expect([t.syncer.stillOut(phone.pub), t.syncer.stillOut(other.pub)]).toEqual([true, false])
    })

    it('unpaired by the person too, is asked no further: it was linked again elsewhere', async () => {
      const t = await kept([phone.pub], { blocked: [phone.pub] })
      t.syncer.dismiss({})
      t.toldAgain.add(phone.pub)
      await t.syncer.register()
      expect(asked(t.backend)).toEqual([])
      expect(row(t)).toMatchObject({ pending: false })
    })

    it('nor by “It’s mine” on another device, said before or after', async () => {
      const t = await again({ acks: true })
      t.backend.acks.push(t.backend.ack(box2, phone.pub))
      await t.syncer.refresh()
      expect(row(t)).toMatchObject({ pending: true })
      expect(row(t)?.confirmed).toBeUndefined()
      // Confirmed when it was new the first time.
      const u = await kept([phone.pub])
      u.syncer.dismiss({})
      u.store.update((f) => ({ ...f, confirmed: { [phone.pub]: { by: box2.pub, label: 'box2', at: 1 }, [other.pub]: { by: box2.pub, label: 'box2', at: 1 } } }))
      u.toldAgain.add(phone.pub)
      u.syncer.showToldAgain()
      expect(row(u)?.confirmed).toBeUndefined()
      expect(u.syncer.list().members.find((m) => m.pub === other.pub)?.confirmed).toMatchObject({ by: box2.pub })
    })

    it.each<[string, Parameters<DeviceLogSyncer['dismiss']>[0]]>([
      ['the Desktop', { pubs: [phone.pub], confirm: true }], ['the terminal', { pub: phone.pub, confirm: true }],
    ])('is back by one “It’s mine” in %s, and new no more', async (_name, answer) => {
      const t = await again()
      await t.syncer.dismiss(answer)
      expect(t.calls.takeBack.mock.calls).toEqual([[phone.pub]])
      expect(row(t)).toMatchObject({ pending: false })
      await t.syncer.register()
      expect(asked(t.backend)).toEqual([])
      expect(row(t)).toMatchObject({ pending: false })
    })

    it('is asked of the list again by Remove; the word told once more shows it, without a second notice', async () => {
      const t = await again()
      expect(await t.syncer.remove(phone.pub)).toEqual({ ok: false, error: 'UNCONFIRMED' })
      await t.syncer.register()
      expect(asked(t.backend)).toEqual([phone.pub, phone.pub])
      t.toldAgain.add(phone.pub)
      t.syncer.showToldAgain()
      await t.syncer.register()
      expect(asked(t.backend)).toHaveLength(2)
      expect(row(t)).toMatchObject({ pending: true })
      expect(t.calls.announce).toHaveBeenCalledOnce()
      t.link.answer = () => undefined
      expect(await t.syncer.remove(phone.pub)).toEqual({ ok: true })
      expect(row(t)).toBeUndefined()
    })

    it('lets no key in by its word, and vouches for none', async () => {
      const t = await kept([box2.pub], { acks: true })
      t.toldAgain.add(box2.pub)
      t.syncer.showToldAgain()
      const next = key(70)
      t.backend.add(next, 'viewer', '', 'next')
      await t.syncer.refresh()
      t.backend.acks.push(t.backend.ack(box2, next.pub))
      await t.syncer.refresh()
      expect(t.syncer.list().members.find((m) => m.pub === next.pub)).toMatchObject({ pending: true })
      expect(t.syncer.sealsFor()).not.toContain(box2.pub)
    })

    it('and unpaired by the person here, stays as that left it', async () => {
      const t = await kept([phone.pub])
      t.syncer.dismiss({})
      t.blocked.push(phone.pub)
      t.toldAgain.add(phone.pub)
      t.syncer.showToldAgain()
      expect(row(t)).toMatchObject({ pending: false })
      expect(t.calls.announce).not.toHaveBeenCalled()
    })

    it('one the list has let go is on no list, and nothing is said', async () => {
      const t = await kept([phone.pub])
      t.link.answer = () => undefined
      await t.syncer.register()
      t.calls.changed.mockClear()
      t.toldAgain.add(phone.pub)
      t.syncer.showToldAgain()
      expect(row(t)).toBeUndefined()
      expect(t.calls.announce).not.toHaveBeenCalled()
      expect(t.calls.changed).not.toHaveBeenCalled()
    })
  })

  it('a key that left is new when a review brings it back, though it was known as this machine joined', async () => {
    const t = setup({ known: [phone.pub] })
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    expect(t.store.read().preLog).toContain(phone.pub)
    t.backend.removeBy(phone.pub, box2)
    await t.syncer.refresh()
    expect(t.store.read().preLog).not.toContain(phone.pub)
  })

  it('names no key until the list was read to its end once', async () => {
    const t = setup()
    expect(t.syncer.named()).toBeNull()
    t.backend.add(box2, 'machine', MID2, 'box2')
    await t.syncer.register()
    expect(t.syncer.named()).toEqual([box2.pub])
    t.store.update((f) => ({ ...f, joining: true }))
    expect(t.syncer.named()).toBeNull()
  })

  it('asks the group only when a removal is kept', async () => {
    const askGroup = vi.fn(async () => {})
    const t = await kept([], { askGroup })
    await t.syncer.register()
    expect(askGroup).not.toHaveBeenCalled()
  })

  it.each([
    ['the device was linked again', (t: Kept) => { t.tombstoned.delete(phone.pub) }],
    ['the list froze', (t: Kept) => { t.store.update((f) => ({ ...f, frozen: { reason: 'rollback', at: 1, lastGoodHead: f.state!.head } })) }],
    ['a sign-in by hand was made', () => { signIn = 'two' }],
    ['another account signed in', (t: Kept) => { t.store.update((f) => ({ ...f, state: { ...f.state!, acct: 'acct-2' } })) }],
  ])('is not tried a second time once %s', async (_, meanwhile) => {
    signIn = 'one'
    const t: Kept = await kept([phone.pub], { signIn: () => signIn, sleep: async () => meanwhile(t) })
    t.link.answer = () => ({ error: 'STALE_HEAD' })
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([phone.pub])
    expect(t.calls.drop).not.toHaveBeenCalled()
  })

  it('asks the group first, also as the list gains something: one told of again while another is asked waits for the person', async () => {
    const heard: string[] = []
    const t: Kept = await kept([phone.pub, other.pub], { askGroup: async () => { heard.push('group') } })
    t.link.answer = (e) => { heard.push(e.pub); t.toldAgain.add(other.pub); return undefined }
    t.backend.add(key(9), 'viewer', '', 'tablet')
    await t.syncer.refresh()
    await vi.waitFor(() => expect(heard).toEqual(['group', phone.pub]))
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([phone.pub])
    expect(t.calls.drop).not.toHaveBeenCalledWith(other.pub, expect.anything())
    expect(t.syncer.list().pending).toContain(other.pub)
  })

  it('is asked once when a check begins while another still goes', async () => {
    let second: Promise<void> | undefined
    const t: Kept = await kept([phone.pub, other.pub], { sleep: async () => { second ??= t.syncer.register() } })
    t.link.answer = () => ({ error: 'BAD_ENTRY' })
    await t.syncer.register()
    await second
    expect(asked(t.backend)).toEqual([phone.pub, other.pub])
  })

  it('is asked though another read of the list begins as the check comes to it', async () => {
    const t = await kept()
    const read = t.backend.fetch.getMockImplementation()!
    let reads = 0
    let end = (): void => {}
    const ended = new Promise<void>((resolve) => { end = resolve })
    t.backend.fetch.mockImplementation(async (since) => {
      const got = await read(since)
      // A hello from an unknown key: it waits for the read on its way, and reads once more.
      if (!reads++) void t.syncer.trustFromLog(evil.pub)
      else if (reads === 2) await ended
      return got
    })
    const check = t.syncer.register()
    await vi.waitFor(() => expect(asked(t.backend)).toEqual([phone.pub]))
    end()
    await check
  })

  it('holds up no other when its device is linked again as its turn comes', async () => {
    const t = await kept([phone.pub, box2.pub, other.pub], { sleep: async (ms) => { if (ms === 10_000) t.tombstoned.delete(phone.pub) } })
    t.link.answer = (e) => (e.pub === box2.pub ? { error: 'BAD_ENTRY' } : undefined)
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([box2.pub, other.pub])
  })

  it.each([['the group is asked', 'askGroup'], ['the next one waits', 'sleep']])('ends the check when the account is switched while %s: the other one has a group of its own', async (_, during) => {
    const switched = async () => { t.store.update((f) => ({ ...f, state: { ...f.state!, acct: 'acct-2' } })) }
    const t: Kept = await kept([phone.pub, other.pub], { [during]: switched })
    t.link.answer = () => ({ error: 'BAD_ENTRY' })
    await t.syncer.register()
    expect(asked(t.backend)).toEqual(during === 'sleep' ? [phone.pub] : [])
  })

  it('is not asked at a check whose read of the list got no answer: it would only wait in line', async () => {
    const t = await kept()
    t.backend.offline = true
    await t.syncer.register()
    expect(asked(t.backend)).toEqual([])
  })

  it('leaves the backend a wait between two devices', async () => {
    const sleep = vi.fn(async () => {})
    const t = await kept([phone.pub, other.pub], { sleep })
    t.link.answer = () => undefined
    await t.syncer.register()
    expect(removed(t.backend)).toEqual([phone.pub, other.pub])
    expect(sleep.mock.calls).toEqual([[10_000]])
  })

  it('throws nothing when the group cannot be asked, and says so', async () => {
    const lines: string[] = []
    const t = await kept([phone.pub], { log: (line) => lines.push(line), askGroup: async () => { throw new StateFileUnreadable('group.json', 'parse') } })
    await expect(t.syncer.register()).resolves.toBeUndefined()
    expect(asked(t.backend)).toEqual([])
    expect(lines).toEqual([expect.stringContaining('[devlog] the removals kept here are not signed: ')])
  })
})

describe('DeviceLogSyncer: a machine set up again', () => {
  const next = key(11)
  const third = key(12)
  type T = Awaited<ReturnType<typeof known>>
  /** box2 and phone, on the list as this machine joined it, and evil, added since and not looked at. */
  const known = async (opts: Parameters<typeof setup>[0] = {}) => {
    const t = setup(opts)
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    t.backend.add(evil, 'viewer', '', 'evil')
    await t.syncer.refresh()
    expect(t.pins.get(MID2)).toBe(box2.pub)
    expect(t.syncer.list().pending).toEqual([evil.pub])
    return t
  }
  const removal = (t: { backend: FakeBackend }, target: { pub: string }, by: { priv: Uint8Array; pub: string }, label?: string): void => {
    const m = t.backend.state.active[target.pub]
    const e = signDevLogEntry(nextDevLogEntry(t.backend.state, { op: 'remove', pub: m.pub, kind: m.kind, machineId: m.machineId, label: label ?? m.label, signer: by.pub }, 2_000), by.priv)
    t.backend.state = applyDevLogEntries(t.backend.state, [e]).state
    t.backend.entries.push(e)
  }
  const told = (k: { pub: string }): string => `told:${k.pub}`

  const LET_GO: Array<[string, (t: T) => unknown]> = [
    ['a known device', (t) => removal(t, box2, phone)],
    ['the machine itself', (t) => removal(t, box2, box2)],
    ['this machine', (t) => t.syncer.remove(box2.pub)],
    ['a known device, told by another known one', (t) => removal(t, box2, phone, told(me))],
    ['a known device, told by the machine itself', (t) => removal(t, box2, phone, told(box2))],
    ['this machine, told by a known device', (t) => t.syncer.remove(box2.pub, phone.pub)],
    ['a known device while it was suspended', (t) => { t.store.update((f) => ({ ...f, suspended: [box2.pub] })); removal(t, box2, phone) }],
  ]
  const HELD: Array<[string, (t: T) => unknown]> = [
    ['a new device', (t) => removal(t, box2, evil)],
    ['a known device, told by a new one', (t) => removal(t, box2, phone, told(evil))],
    ['a known device, told by one the list does not hold', (t) => removal(t, box2, phone, told(key(7)))],
    ['a known device, told by it cannot say whom', (t) => removal(t, box2, phone, 'told:x')],
    ['a new device, told by a known one', (t) => removal(t, box2, evil, told(phone))],
    ['a known device, told by a suspended one', (t) => {
      t.store.update((f) => ({ ...f, suspended: [phone.pub] }))
      removal(t, box2, me, told(phone))
    }],
    ['this machine, told by a new device', (t) => t.syncer.remove(box2.pub, evil.pub)],
    ['a suspended device', (t) => { t.store.update((f) => ({ ...f, suspended: [phone.pub] })); removal(t, box2, phone) }],
    ['the machine itself, suspended', (t) => { t.store.update((f) => ({ ...f, suspended: [box2.pub] })); removal(t, box2, box2) }],
    ['a known device, told by the machine itself, suspended', (t) => {
      t.store.update((f) => ({ ...f, suspended: [box2.pub] }))
      removal(t, box2, phone, told(box2))
    }],
    ['a device unpaired here', (t) => { t.blocked.push(phone.pub); removal(t, box2, phone) }],
    ['a device removed here', (t) => { t.tombstoned.add(phone.pub); removal(t, box2, phone) }],
  ]

  describe.each([['read at once', false], ['read one by one', true]])('%s', (_, stepwise) => {
    const step = async (t: T): Promise<void> => { if (stepwise) await t.syncer.refresh() }

    it.each(LET_GO)('taken out by %s, comes back as a new device', async (_name, takeOut) => {
      const t = await known()
      await takeOut(t)
      await step(t)
      t.backend.add(next, 'machine', MID2, 'box2')
      await t.syncer.refresh()
      expect(t.pins.get(MID2)).toBe(next.pub)
      expect(t.calls.adopt).toHaveBeenLastCalledWith([expect.objectContaining({ pub: next.pub })])
      expect(t.syncer.list().pending).toContain(next.pub)
      expect(t.syncer.unlinkedWhy(MID2)).toBeNull()
    })

    it.each(HELD)('taken out by %s, waits for the person’s link', async (_name, takeOut) => {
      const t = await known()
      await takeOut(t)
      await step(t)
      t.backend.add(next, 'machine', MID2, 'box2')
      await t.syncer.refresh()
      await t.syncer.refresh()
      expect(t.pins.has(MID2)).toBe(false)
      expect(t.calls.adopt.mock.calls.flat(2).map((m: { pub: string }) => m.pub)).not.toContain(next.pub)
      expect(await t.syncer.trustFromLog(next.pub)).toBe('otherKey')
      expect(t.syncer.unlinkedWhy(MID2)).toBe('MACHINE_SET_UP_AGAIN')
      expect(t.syncer.list().pending).toContain(next.pub)
      t.pins.set(MID2, next.pub)
      expect(t.syncer.unlinkedWhy(MID2)).toBeNull()
    })

    it.each([['took itself out', third, undefined], ['a known device did, told by it', phone, told(third)]])('new here itself, comes back when %s', async (_name, by, label) => {
      const t = await known()
      const MID3 = '3'.repeat(32)
      t.backend.add(third, 'machine', MID3, 'box3')
      await step(t)
      removal(t, third, by, label)
      await step(t)
      t.backend.add(next, 'machine', MID3, 'box3')
      await t.syncer.refresh()
      expect(t.pins.get(MID3)).toBe(next.pub)
    })

    it('is not let go by the removal of another key it was given', async () => {
      const t = await known()
      removal(t, box2, evil)
      await step(t)
      t.backend.add(next, 'machine', MID2, 'box2')
      await step(t)
      removal(t, next, phone)
      await step(t)
      t.backend.add(third, 'machine', MID2, 'box2')
      await t.syncer.refresh()
      expect(t.pins.has(MID2)).toBe(false)
      expect(t.syncer.unlinkedWhy(MID2)).toBe('MACHINE_SET_UP_AGAIN')
    })

    it('comes back once for each time it was let go', async () => {
      const t = await known()
      removal(t, box2, phone)
      await step(t)
      t.backend.add(next, 'machine', MID2, 'box2')
      await step(t)
      removal(t, next, evil)
      await step(t)
      t.backend.add(third, 'machine', MID2, 'box2')
      await t.syncer.refresh()
      expect(t.pins.has(MID2)).toBe(false)
      expect(t.syncer.unlinkedWhy(MID2)).toBe('MACHINE_SET_UP_AGAIN')
    })
  })

  it('was removed, as long as no key follows; a machine never known here has no reason', async () => {
    const t = await known()
    expect(t.syncer.unlinkedWhy(MID2)).toBeNull()
    removal(t, box2, evil)
    await t.syncer.refresh()
    expect(t.syncer.unlinkedWhy(MID2)).toBe('MACHINE_REMOVED')
    expect(t.syncer.unlinkedWhy('d'.repeat(32))).toBeNull()
  })

  it('was removed as soon as the trust group says it, before the list does', async () => {
    const t = await known()
    t.syncer['deps'].drop(box2.pub, null)
    expect(t.syncer.unlinkedWhy(MID2)).toBe('MACHINE_REMOVED')
    // One the list never named, too.
    t.pins.set('3'.repeat(32), third.pub)
    t.syncer['deps'].drop(third.pub, null)
    expect(t.syncer.unlinkedWhy('3'.repeat(32))).toBe('MACHINE_REMOVED')
    removal(t, box2, phone)
    t.backend.add(next, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    expect(t.pins.get(MID2)).toBe(next.pub)
    expect(t.syncer.unlinkedWhy(MID2)).toBeNull()
  })

  it('with no room left for a link, says so, after what the list says of the machine itself', async () => {
    const t = await known()
    t.byPerson.add(box2.pub)
    for (let n = 1; n < 256; n++) t.byPerson.add(`p${n}`)
    expect(t.syncer.unlinkedWhy(MID2)).toBeNull() // linked: it has its place
    removal(t, box2, evil)
    await t.syncer.refresh()
    expect(t.syncer.unlinkedWhy(MID2)).toBe('MACHINE_REMOVED')
    expect(t.syncer.unlinkedWhy('d'.repeat(32))).toBe('TOO_MANY')
  })

  it('a key the full trust group did not take is not called trusted', async () => {
    const t = setup({ isTrusted: () => false })
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    expect(await t.syncer.trustFromLog(phone.pub)).toBe('noRoom')
  })

  it.each(([
    ['trusted before', [phone.pub], null, true],
    ['trusted before, told by another such one', [phone.pub, evil.pub], evil, true],
    ['trusted before, told by one not known', [phone.pub], evil, false],
    ['not known', [], null, false],
  ] as Array<[string, string[], { pub: string } | null, boolean]>).flatMap((row) => [[...row, 100], [...row, 3]] as Array<[...typeof row, number]>))('at the first read of the list, taken out by a device %s (%#)', async (_name, before, teller, taken, page) => {
    const t = setup({ pins: new Map([[MID2, box2.pub]]), known: [box2.pub, ...before] })
    const { fetch } = t.syncer['deps']
    t.syncer['deps'].fetch = async (since) => { const got = await fetch(since); return got && { ...got, entries: got.entries.slice(0, page) } }
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    t.backend.add(evil, 'viewer', '', 'evil')
    removal(t, box2, phone, teller ? told(teller) : undefined)
    t.backend.add(next, 'machine', MID2, 'box2')
    await t.syncer.register()
    expect(t.pins.get(MID2)).toBe(taken ? next.pub : undefined)
  })

  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['linked by the person while that read goes on', (t) => { t.pins.set(MID2, box2.pub); t.byPerson.add(box2.pub) }],
    ['known by the key it had', (t) => { t.former.set(MID2, { pub: box2.pub, letGo: false }) }],
  ])('at the first read of the list, a machine %s waits for the link when one not known took it out', async (_name, before) => {
    const t = setup()
    before(t)
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    removal(t, box2, phone)
    t.backend.add(next, 'machine', MID2, 'box2')
    await t.syncer.register()
    expect(t.pins.has(MID2)).toBe(false)
    expect(t.syncer.unlinkedWhy(MID2)).toBe('MACHINE_SET_UP_AGAIN')
  })

  it('with its next key suspended, is not said to be set up again', async () => {
    const t = await known()
    removal(t, box2, evil)
    t.backend.add(next, 'machine', MID2, 'box2')
    await t.syncer.refresh()
    t.store.update((f) => ({ ...f, suspended: [next.pub] }))
    expect(t.syncer.unlinkedWhy(MID2)).toBeNull()
  })

  it('trusts the list’s other devices while the machines’ keys cannot be read, and says so once', async () => {
    const lines: string[] = []
    const t = setup({ log: (line) => lines.push(line) })
    const deps = t.syncer['deps']
    const keys = deps.machineKeys
    deps.machineKeys = () => { throw new StateFileUnreadable('machinePeers-former.json', 'parse') }
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    t.backend.add(evil, 'viewer', '', 'evil')
    await t.syncer.refresh()
    expect(t.calls.adopt.mock.calls.flat(2).map((m: { pub: string }) => m.pub)).toEqual([phone.pub, evil.pub])
    expect(lines.filter((line) => line.includes('no machine is trusted'))).toHaveLength(1)
    deps.machineKeys = keys
  })

  it('a machine this one never knew has the key the first read ends with', async () => {
    const t = setup()
    t.backend.add(box2, 'machine', MID2, 'box2')
    t.backend.add(phone, 'viewer', '', 'phone')
    removal(t, box2, phone)
    t.backend.add(next, 'machine', MID2, 'box2')
    await t.syncer.register()
    expect(t.pins.get(MID2)).toBe(next.pub)
  })

  // Who told of one cannot be named while the list is frozen, so none lets the machine come back by itself.
  it.each([['a known device', phone, undefined, true], ['a new one', evil, undefined, false], ['a known device, told by another', phone, told(me), false]])('taken out by %s while the list is frozen, and back at its review', async (_name, by, label, taken) => {
    const t = await known()
    t.store.update((f) => ({ ...f, frozen: { reason: 'fork', at: 1, lastGoodHead: f.state!.head } }))
    removal(t, box2, by, label)
    await t.syncer.refresh()
    expect(t.pins.has(MID2)).toBe(false)
    t.backend.add(next, 'machine', MID2, 'box2')
    await t.syncer.rebaseline(true)
    expect(t.pins.get(MID2)).toBe(taken ? next.pub : undefined)
  })

  it.each([
    ['a known device', phone, undefined, true], ['a known device, told by another', phone, told(me), true],
    ['a known device, told by a new one', phone, told(evil), false], ['a new one', evil, undefined, false],
    ['itself', box2, undefined, true], ['itself, suspended', box2, undefined, false], ['a known device, told by itself, suspended', phone, told(box2), false],
  ])('taken out by %s and back, both read at a review', async (name, by, label, taken) => {
    const t = await known()
    t.store.update((f) => ({ ...f, frozen: { reason: 'fork', at: 1, lastGoodHead: f.state!.head }, ...(name.endsWith('suspended') ? { suspended: [box2.pub] } : {}) }))
    removal(t, box2, by, label)
    t.backend.add(next, 'machine', MID2, 'box2')
    await t.syncer.rebaseline(true)
    expect(t.pins.get(MID2)).toBe(taken ? next.pub : undefined)
  })

  describe('while it waits for its link', () => {
    /** box2 came back with a new key, which waits. */
    const waiting = async (opts: Parameters<typeof setup>[0] = {}) => {
      const t = await known(opts)
      removal(t, box2, evil)
      t.backend.add(next, 'machine', MID2, 'box2')
      await t.syncer.refresh()
      expect(t.pins.has(MID2)).toBe(false)
      return t
    }
    const row = (t: T, pub = next.pub) => t.syncer.list().members.find((m) => m.pub === pub)
    /** Marked as seen by a version from before. */
    const seenBefore = (t: T): void => { t.store.update((f) => ({ ...f, pending: (f.pending ?? []).filter((k) => k !== next.pub) })) }
    const link = (t: T): void => { t.pins.set(MID2, next.pub) }

    it('is new and says that it waits; one that is in, and any other device, does not', async () => {
      const t = await waiting()
      expect(row(t)).toMatchObject({ pending: true, waits: true })
      for (const pub of [me.pub, phone.pub, evil.pub]) expect(row(t, pub)).toMatchObject({ waits: false })
      link(t)
      expect(row(t)).toMatchObject({ pending: true, waits: false })
    })

    // The one not known here of the two a removal names; none when neither is, or it cannot be told.
    it.each<[string, (t: T) => unknown, string | undefined]>([
      ['a new device', (t) => removal(t, box2, evil), 'evil'],
      ['a known device, told by a new one', (t) => removal(t, box2, phone, told(evil)), 'evil'],
      ['a known device, told by one the list does not hold', (t) => removal(t, box2, phone, told(key(7))), undefined],
      ['a known device, told by it cannot say whom', (t) => removal(t, box2, phone, 'told:x'), undefined],
    ])('says who took it out: %s', async (_name, takeOut, by) => {
      const t = await known()
      await takeOut(t)
      t.backend.add(next, 'machine', MID2, 'box2')
      await t.syncer.refresh()
      expect(row(t)).toMatchObject({ waits: true })
      expect(row(t)!.heldBy).toBe(by)
      expect(row(t, evil.pub)!.heldBy).toBeUndefined()
      link(t)
      expect(row(t)!.heldBy).toBeUndefined()
    })

    it('a device known here is not said to have taken it out, once it is gone itself', async () => {
      const t = await known()
      await removal(t, box2, phone, told(evil))
      t.backend.add(next, 'machine', MID2, 'box2')
      await t.syncer.refresh()
      expect(row(t)!.heldBy).toBe('evil')
      removal(t, phone, phone)
      await t.syncer.refresh()
      expect(row(t)!.heldBy).toBe('evil')
      removal(t, evil, evil)
      await t.syncer.refresh()
      expect(row(t)).toMatchObject({ waits: true, heldBy: 'evil' })
    })

    it('a name one of the devices known here has as well says nothing', async () => {
      const t = await known()
      const twin = key(8)
      t.backend.add(twin, 'viewer', '', 'Phone ')
      await t.syncer.refresh()
      removal(t, box2, twin)
      t.backend.add(next, 'machine', MID2, 'box2')
      await t.syncer.refresh()
      expect(row(t)).toMatchObject({ waits: true })
      expect(row(t)!.heldBy).toBeUndefined()
    })

    it.each<[string, Parameters<DeviceLogSyncer['dismiss']>[0]]>([
      ['named', { pub: next.pub, confirm: true }], ['named by a window', { pubs: [next.pub], confirm: true }],
      ['on a list that was looked at', { pubs: [next.pub, evil.pub] }], ['with every one', {}],
    ])('marked as seen %s, stays new, and nothing is shared', async (_name, opts) => {
      const t = await waiting({ acks: true })
      expect(await t.syncer.dismiss(opts)).toBe(false)
      expect(row(t)).toMatchObject({ pending: true, waits: true })
      expect(t.backend.acks).toEqual([])
      expect(t.syncer.waits(next.pub)).toBe(true)
    })

    it('leaves the others that were looked at seen', async () => {
      const t = await waiting()
      await t.syncer.dismiss({})
      expect(t.syncer.list().pending).toEqual([next.pub])
    })

    it('comes in as new, and is seen by the person’s word then', async () => {
      const t = await waiting({ acks: true })
      await t.syncer.dismiss({ pub: next.pub, confirm: true })
      link(t)
      await t.syncer.refresh()
      expect(row(t)).toMatchObject({ pending: true, waits: false })
      expect(await t.syncer.dismiss({ pub: next.pub, confirm: true })).toBe(true)
      expect(row(t)).toMatchObject({ pending: false, waits: false })
      expect(t.syncer.waits(next.pub)).toBe(false)
    })

    it('is new again when it was marked as seen before, and stays so as it comes in', async () => {
      const t = await waiting()
      seenBefore(t)
      t.calls.changed.mockClear()
      await t.syncer.refresh()
      expect(t.calls.changed).toHaveBeenCalledOnce()
      expect(t.calls.announce).toHaveBeenCalledTimes(2) // evil and it, once each
      link(t)
      await t.syncer.refresh()
      expect(row(t)).toMatchObject({ pending: true, waits: false })
      expect(t.calls.changed).toHaveBeenCalledOnce()
    })

    it('is not seen by another device’s word until it is in', async () => {
      const t = await waiting({ acks: true })
      t.backend.acks.push(t.backend.ack(phone, next.pub))
      await t.syncer.refresh()
      expect(row(t)).toMatchObject({ pending: true })
      expect(row(t)?.confirmed).toBeUndefined()
      link(t)
      await t.syncer.refresh()
      expect(row(t)).toMatchObject({ pending: false, confirmed: { by: phone.pub } })
    })

    it('its word on other devices waits with it', async () => {
      const t = await waiting({ acks: true })
      seenBefore(t)
      const MID3 = '3'.repeat(32)
      t.backend.add(third, 'machine', MID3, 'box3')
      t.backend.acks.push(t.backend.ack(next, evil.pub))
      await t.syncer.refresh()
      expect(row(t, evil.pub)).toMatchObject({ pending: true })
      removal(t, third, next)
      await t.syncer.refresh()
      expect(t.former.get(MID3)).toMatchObject({ letGo: false })
    })

    it.each(['the machines’ keys cannot be read', 'its mark is not made yet'])('its word on other devices waits with it, also while %s', async (why) => {
      const t = await waiting({ acks: true })
      seenBefore(t)
      if (why.startsWith('the')) t.syncer['deps'].machineKeys = () => { throw new StateFileUnreadable('machinePeers-former.json', 'parse') }
      t.backend.acks.push(t.backend.ack(next, evil.pub))
      await t.syncer['applyAcks']()
      expect(t.store.read().pending).toEqual([evil.pub])
      t.backend.acks.push(t.backend.ack(phone, evil.pub))
      await t.syncer['applyAcks']()
      expect(t.store.read().pending).toEqual([])
    })

    it('suspended as well, is suspended first: the person’s word lifts that, and it waits as new', async () => {
      const t = await waiting({ acks: true })
      t.store.update((f) => ({ ...f, suspended: [next.pub] }))
      expect(row(t)).toMatchObject({ suspended: true, waits: false })
      expect(t.syncer.waits(next.pub)).toBe(false)
      expect(await t.syncer.dismiss({ pub: next.pub, confirm: true })).toBe(false)
      expect(row(t)).toMatchObject({ suspended: false, pending: true, waits: true })
      expect(t.backend.acks).toEqual([])
    })

    it('is one to seal for once the person says it is theirs', async () => {
      const t = await waiting()
      const MID3 = '3'.repeat(32)
      t.backend.add(third, 'machine', MID3, 'box3')
      await t.syncer.refresh()
      await t.syncer.dismiss({})
      expect(t.syncer.sealsFor().sort()).toEqual([me.pub, third.pub].sort())
      seenBefore(t)
      expect(t.syncer.sealsFor()).not.toContain(next.pub)
      link(t)
      expect(t.syncer.sealsFor()).not.toContain(next.pub)
      await t.syncer.dismiss({ pub: next.pub, confirm: true })
      expect(t.syncer.sealsFor()).toContain(next.pub)
      t.store.update((f) => ({ ...f, suspended: [next.pub] }))
      expect(t.syncer.sealsFor()).not.toContain(next.pub)
    })

    describe('read to its end', () => {
      const phone = key(41)
      const three = async () => {
        const t = setup()
        t.backend.add(box2, 'machine', MID2, 'box2')
        await t.syncer.register()
        t.backend.add(phone, 'viewer', '', 'phone')
        t.backend.fetch.mockClear()
        t.calls.changed.mockClear()
        return t
      }

      it('it says so, with what is on it now', async () => {
        const t = await three()
        expect(await t.syncer.readToHead()).toBe(true)
        expect(t.syncer.list().members.map((m) => m.pub)).toContain(phone.pub)
        expect(await t.syncer.readToHead()).toBe(true)
      })

      it('a read on its way may have come before: the list is read again', async () => {
        const t = await three()
        void t.syncer.refresh()
        expect(await t.syncer.readToHead()).toBe(true)
        expect(t.backend.fetch).toHaveBeenCalledTimes(2)
      })

      it('not without an answer; the next read that has one tells, once', async () => {
        const t = await three()
        await t.syncer.refresh()
        t.calls.changed.mockClear()
        t.backend.fetch.mockResolvedValueOnce(null)
        expect(await t.syncer.readToHead()).toBe(false)
        expect(t.calls.changed).not.toHaveBeenCalled()
        await t.syncer.refresh()
        await t.syncer.refresh()
        expect(t.calls.changed).toHaveBeenCalledOnce()
      })

      it('nor with its first page alone', async () => {
        const t = await three()
        t.backend.add(key(42), 'viewer', '', 'other')
        onePerPage(t.backend)
        const paged = t.backend.fetch.getMockImplementation()!
        t.backend.fetch.mockImplementationOnce(paged).mockResolvedValueOnce(null)
        expect(await t.syncer.readToHead()).toBe(false)
        expect(t.syncer.hasList()).toBe(true)
        expect(await t.syncer.readToHead()).toBe(true)
      })

      it('a sign-in made while an answer was on its way: that answer is not for it, and it asks again', async () => {
        const signedIn = { epoch: 'e1' }
        const t = setup({ signIn: () => signedIn.epoch })
        t.backend.add(box2, 'machine', MID2, 'box2')
        await t.syncer.register()
        const two = FakeBackend.of('acct-two')
        two.add(phone, 'viewer', '', 'phone')
        const one = t.backend.fetch.getMockImplementation()!
        t.backend.fetch.mockImplementationOnce(async (since) => {
          const got = await one(since)
          signedIn.epoch = 'e2'
          t.backend.fetch.mockImplementation(two.fetch)
          return got
        })
        await t.syncer.refresh()
        expect(t.syncer.list()).toMatchObject({ frozen: null, members: [{ pub: phone.pub }] })
        expect(t.syncer.hasList()).toBe(true)
      })

      it('a list that waits for its review is gone by after a restart too, and is not one that was read', async () => {
        const t = await three()
        t.backend.lie = t.backend.entries.slice(0, 1)
        await t.syncer.refresh()
        expect(t.syncer.list().frozen).not.toBeNull()
        const next = setup({ store: t.store, backend: t.backend, pins: t.pins })
        expect(next.syncer.sealsFor()).toContain(box2.pub)
        expect(await next.syncer.readToHead()).toBe(false)
      })

      it('nor with one that is refused', async () => {
        const t = await three()
        t.backend.lie = t.backend.entries.slice(0, 1)
        expect(await t.syncer.readToHead()).toBe(false)
      })
    })

    it('the list is there once this run read it under this sign-in; before that nothing is sealed for the others', async () => {
      const signedIn = { epoch: 'e1' }
      const t = setup({ signIn: () => signedIn.epoch })
      t.backend.add(box2, 'machine', MID2, 'box2')
      expect(t.syncer.hasList()).toBe(false)
      expect(t.syncer.sealsFor()).toEqual([])
      await t.syncer.register()
      expect(t.syncer.hasList()).toBe(true)
      expect(t.syncer.sealsFor().sort()).toEqual([me.pub, box2.pub].sort())
      // A restart, with the list as it was left.
      const next = setup({ store: t.store, backend: t.backend, pins: t.pins, signIn: () => signedIn.epoch })
      expect(next.syncer.hasList()).toBe(false)
      expect(next.syncer.sealsFor()).toEqual([])
      await next.syncer.refresh()
      expect(next.syncer.sealsFor().sort()).toEqual([me.pub, box2.pub].sort())
      // Signed in again to the same account: the same list, read again, and told to who asked.
      signedIn.epoch = 'e2'
      expect(next.syncer.hasList()).toBe(false)
      expect(next.syncer.sealsFor()).toEqual([])
      expect(await next.syncer.readToHead()).toBe(true)
      expect(next.syncer.hasList()).toBe(true)
    })

    it('one that the person linked with another key than the list’s waits too, and says so', async () => {
      const t = await known({ acks: true })
      t.pins.set(MID2, next.pub)
      expect(row(t, box2.pub)).toMatchObject({ pending: true, waits: true, otherKey: true })
      expect(await t.syncer.dismiss({ pub: box2.pub, confirm: true })).toBe(false)
      expect(row(t, box2.pub)).toMatchObject({ pending: true })
      expect(t.syncer.sealsFor()).toEqual([me.pub])
      expect(row(await waiting())).not.toHaveProperty('otherKey')
    })

    it('one removed or unpaired here is not one to seal for', async () => {
      const t = await known()
      const MID3 = '3'.repeat(32)
      t.backend.add(third, 'machine', MID3, 'box3')
      await t.syncer.refresh()
      await t.syncer.dismiss({})
      expect(t.syncer.sealsFor().sort()).toEqual([me.pub, box2.pub, third.pub].sort())
      t.tombstoned.add(box2.pub)
      t.blocked.push(third.pub)
      expect(t.syncer.sealsFor()).toEqual([me.pub])
    })

    it('while the machines’ keys cannot be read, another device’s word on a computer is read later', async () => {
      const t = await known({ acks: true })
      t.backend.add(third, 'machine', '3'.repeat(32), 'box3')
      await t.syncer.refresh()
      t.syncer['deps'].machineKeys = () => { throw new StateFileUnreadable('machinePeers-former.json', 'parse') }
      t.backend.acks.push(t.backend.ack(phone, third.pub), t.backend.ack(phone, evil.pub))
      await t.syncer['applyAcks']()
      expect(t.store.read().pending).toEqual([third.pub])
    })

    it('while the machines’ keys cannot be read, nothing is sealed or marked as seen, and none is said to wait', async () => {
      const t = await waiting()
      const deps = t.syncer['deps']
      const keys = deps.machineKeys
      deps.machineKeys = () => { throw new StateFileUnreadable('machinePeers-former.json', 'parse') }
      expect(() => t.syncer.sealsFor()).toThrow(StateFileUnreadable)
      expect(() => t.syncer.dismiss({})).toThrow(StateFileUnreadable)
      expect(row(t)).not.toHaveProperty('waits')
      deps.machineKeys = keys
      expect(t.syncer.list().pending).toEqual([evil.pub, next.pub])
    })
  })
})

// The phone's machine_keys_test.dart is held to the same file.
describe('shared vectors: which removals let a computer’s key go', () => {
  it.each(vectors.letGo)('$name', (c) => {
    const pub = (short: string): string => short === 'k0' ? me.pub : key(20 + Number(short.slice(1))).pub
    const id = (short: string): string => short.repeat(32)
    const t = setup({ tombstoned: c.removedHere.map(pub), pins: new Map(Object.entries(c.pinned).map(([at, k]) => [id(at), pub(k)])) })
    for (const [at, was] of Object.entries(c.former)) t.former.set(id(at), { pub: pub(was.key), letGo: was.letGo })
    for (const k of c.linked) t.byPerson.add(pub(k))
    const named = (short: string): string => short.startsWith('told:') ? `told:${pub(short.slice(5))}` : short
    const { by, told, own, under } = c.entry
    const entry = { op: 'remove', pub: pub('k1'), kind: 'machine', machineId: id(under), signer: pub(by),
      label: told === null ? named(own) : `told:${told && pub(told)}` } as DevLogEntry
    const file = { preLog: c.before.map(pub), pending: c.pending.map(pub), suspended: c.suspended.map(pub),
      state: { active: Object.fromEntries(c.list.map((k) => [pub(k), {}])) } }
    ;(t.syncer as unknown as { settleKeys(e: DevLogEntry[], f: unknown, read: string): void }).settleKeys([entry], file, c.read)
    expect(t.former.get(id('a'))).toMatchObject({ pub: pub('k1'), letGo: c.letGo })
  })
})

describe('this machine\'s own key after a new sign-in by hand', () => {
  const NEW_MID = 'f'.repeat(32)
  const newKey = key(4)
  /** A machine settled under the sign-in `one`, then as each test has it: the same files, whatever process reads them. */
  async function settled() {
    const dir = mkdtempSync(join(tmpdir(), 'own-key-'))
    const self = { key: me, machineId: MID_ME }
    const at = { epoch: 'one' }
    const start = (over: Parameters<typeof setup>[0] = {}) => setup({
      self, backend, store: new DeviceLogStore(join(dir, 'devlog.json')), ownKeys: new OwnKeysStore(join(dir, 'own-keys.json')), signIn: () => at.epoch, ...over,
    })
    const backend = new FakeBackend()
    const t = start()
    backend.add(phone, 'viewer', '', 'phone')
    await t.syncer.register()
    expect(t.ownKeys.signIn()).toBe('one')
    return { t, self, at, backend, start, file: () => new OwnKeysStore(join(dir, 'own-keys.json')) }
  }

  it('listed under the id it had before: another is taken, joins under the new id and takes it off, told by none', async () => {
    const { t, self, at, backend, start, file } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    // The others are not told of this key under the new id, not even before the list is read.
    expect(t.syncer.current()).toBe(false)
    await t.syncer.register()
    expect(t.calls.replaceKey).toHaveBeenCalledExactlyOnceWith(me.pub)
    expect(t.syncer.current()).toBe(false)
    expect(file().former()).toEqual([{ pub: me.pub, acct: ACCT }])
    expect(backend.state.active[me.pub]).toBeDefined()
    // Nothing more with the key it holds still.
    await t.syncer.register()
    expect(t.calls.replaceKey).toHaveBeenCalledOnce()

    self.key = newKey
    const next = start({ isTrusted: () => false })
    await next.syncer.register()
    expect(backend.state.active[newKey.pub]).toMatchObject({ machineId: NEW_MID })
    expect(backend.state.removed).toEqual([me.pub])
    expect(backend.entries.at(-1)).toMatchObject({ op: 'remove', pub: me.pub, signer: newKey.pub, label: 'told:' })
    expect(next.calls.drop).toHaveBeenCalledWith(me.pub, '')
    expect(next.calls.adopt.mock.calls.flat(2).map((m: { pub: string }) => m.pub)).not.toContain(me.pub)
    expect(next.calls.announce).not.toHaveBeenCalled()
    expect(file().former()).toEqual([])
    expect(next.syncer.current()).toBe(true)
    await next.syncer.register()
    expect(next.calls.replaceKey).not.toHaveBeenCalled()
  })

  it('its removal not taken yet: kept over a restart, never trusted meanwhile, and asked again', async () => {
    const { t, self, at, backend, start, file } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    await t.syncer.register()
    self.key = newKey
    const append = backend.append.getMockImplementation()!
    backend.append.mockImplementation(async (e) => e.op === 'remove' ? { error: 'RATE_LIMITED' } : append(e))
    const next = start({ isTrusted: () => false })
    await next.syncer.register()
    expect(backend.state.active[newKey.pub]).toBeDefined()
    expect(file().former()).toEqual([{ pub: me.pub, acct: ACCT }])
    backend.append.mockImplementation(append)
    const later = start({ isTrusted: () => false })
    await later.syncer.refresh()
    expect(await later.syncer.trustFromLog(me.pub)).toBe('blocked')
    expect(later.calls.adopt.mock.calls.flat(2).map((m: { pub: string }) => m.pub)).not.toContain(me.pub)
    await later.syncer.register()
    expect(backend.entries.at(-1)).toMatchObject({ op: 'remove', pub: me.pub, label: 'told:' })
    expect(file().former()).toEqual([])
  })

  it('cut off before the key itself went: finished at the next start', async () => {
    const { t, self, at, start } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    t.calls.replaceKey.mockReturnValue(false)
    await t.syncer.register()
    const next = start()
    expect(next.syncer.current()).toBe(false)
    await next.syncer.register()
    expect(next.calls.replaceKey).toHaveBeenCalledExactlyOnceWith(me.pub)
    expect(next.ownKeys.former()).toHaveLength(1)
  })

  it.each([['the same sign-in', 'one'], ['one nobody made by hand', `${ADOPTED_SIGN_IN}two`]])('another id under %s changes nothing', async (_name, epoch) => {
    const { t, self, at, backend } = await settled()
    self.machineId = NEW_MID
    at.epoch = epoch
    await t.syncer.register()
    expect(t.calls.replaceKey).not.toHaveBeenCalled()
    expect(t.calls.signedOut).not.toHaveBeenCalled()
    expect(backend.state.active[me.pub]).toMatchObject({ machineId: MID_ME })
  })

  it('once for each sign-in, whatever ids come after', async () => {
    const { t, self, at, backend, start } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    await t.syncer.register()
    self.key = newKey
    const next = start()
    await next.syncer.register()
    self.machineId = 'e'.repeat(32)
    await next.syncer.register()
    await start().syncer.register()
    expect(next.calls.replaceKey).not.toHaveBeenCalled()
    expect(backend.state.active[newKey.pub]).toMatchObject({ machineId: NEW_MID })
  })

  it('removed meanwhile: replaced after a new sign-in, and signed out under the same one', async () => {
    const { t, self, at, backend, start } = await settled()
    backend.removeBy(me.pub, phone)
    await t.syncer.register()
    expect(t.calls.signedOut).toHaveBeenCalled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    const next = start()
    await next.syncer.register()
    expect(next.calls.replaceKey).toHaveBeenCalledExactlyOnceWith(me.pub)
    expect(next.calls.signedOut).not.toHaveBeenCalled()
    self.key = newKey
    const last = start()
    await last.syncer.register()
    expect(backend.state.active[newKey.pub]).toMatchObject({ machineId: NEW_MID })
    expect(last.ownKeys.former()).toEqual([])
    // Removed again under this sign-in, it is signed out like any.
    backend.removeBy(newKey.pub, phone)
    await last.syncer.register()
    expect(last.calls.signedOut).toHaveBeenCalled()
  })

  it('waits for the list of the new sign-in: one it could not read decides nothing', async () => {
    const { t, self, at, backend } = await settled()
    backend.removeBy(me.pub, phone)
    await t.syncer.refresh()
    t.calls.signedOut.mockClear()
    self.machineId = NEW_MID
    at.epoch = 'two'
    backend.offline = true
    await t.syncer.register()
    expect(t.calls.replaceKey).not.toHaveBeenCalled()
    expect(t.calls.signedOut).not.toHaveBeenCalled()
  })

  it.each([['just made', 5_000, true], ['made long ago', 5_000 - DEVLOG_RESET_WINDOW_MS - 1, false]])('nothing noted yet, under a sign-in %s', async (_name, signInAt, replaced) => {
    const t = setup({ signIn: () => 'two', signInAt })
    t.backend.add(me, 'machine', MID2, 'my-mac')
    await t.syncer.register()
    expect(t.calls.replaceKey).toHaveBeenCalledTimes(replaced ? 1 : 0)
  })

  // A removal made after the sign-in is a word on that sign-in: it ends it, whenever it is read.
  it.each([['read late', false, 6_000], ['read while the list is frozen, and reviewed', true, 6_000], ['at the same moment', false, 5_000]])('removed after the new sign-in, %s: signed out, no key taken', async (_name, frozen, removedAt) => {
    const { t, self, at, backend, start } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    backend.offline = true
    await t.syncer.register()
    if (frozen) t.store.update((f) => ({ ...f, frozen: { reason: 'fork', at: 1, lastGoodHead: f.state!.head } }))
    backend.removeBy(me.pub, phone, removedAt)
    backend.offline = false
    const next = start({ now: () => 5_000 + 30 * 86_400_000 })
    await next.syncer.register()
    if (frozen) await next.syncer.rebaseline(true)
    await next.syncer.register()
    expect(next.calls.replaceKey).not.toHaveBeenCalled()
    expect(next.calls.signedOut).toHaveBeenCalled()
  })

  it('a removal from the list of another account, read while this one is frozen, says nothing of this sign-in', async () => {
    const { t, self, at, backend, start } = await settled()
    const other = FakeBackend.of('acct-2')
    other.add(me, 'machine', MID_ME, 'my-mac')
    other.add(phone, 'viewer', '', 'phone')
    const removal = other.removeBy(me.pub, phone, 6_000)
    t.store.update((f) => ({ ...f, owner: 'two', frozen: { reason: 'fork', at: 1, lastGoodHead: f.state!.head } }))
    self.machineId = NEW_MID
    at.epoch = 'two'
    const next = start()
    backend.fetch.mockImplementationOnce(async () => ({ acct: ACCT, head: { seq: backend.state.head.seq + 1, hash: backend.state.head.hash }, entries: [removal] }))
    await next.syncer.refresh()
    expect(next.store.read().state!.active[me.pub]).toBeDefined()
    expect(next.ownKeys.signIn()).toBe('one')
  })

  it('its old key removed by hand while it is being replaced: goes on, and is not signed out', async () => {
    const { t, self, at, backend, start } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    t.calls.replaceKey.mockReturnValue(false)
    await t.syncer.register()
    backend.removeBy(me.pub, phone, 6_000)
    const next = start()
    await next.syncer.register()
    expect(next.calls.signedOut).not.toHaveBeenCalled()
    expect(next.calls.replaceKey).toHaveBeenCalledWith(me.pub)
  })

  // The swap begun and not finished, or the one it was built for still reading: whatever the list gains, it is no sign-out.
  it.each([['its key could not go yet', false], ['its key gone, a read still on its way', true]])('another device joins while it is being replaced: %s', async (_name, gone) => {
    const { t, self, at, backend } = await settled()
    backend.removeBy(me.pub, phone)
    self.machineId = NEW_MID
    at.epoch = 'two'
    t.calls.replaceKey.mockReturnValue(gone)
    await t.syncer.register()
    backend.add(evil, 'viewer', '', 'another')
    await t.syncer.refresh()
    await t.syncer.register()
    expect(t.calls.signedOut).not.toHaveBeenCalled()
    expect(t.calls.replaceKey).toHaveBeenCalledTimes(gone ? 1 : t.calls.replaceKey.mock.calls.length)
    expect(t.calls.replaceKey.mock.calls.length).toBeGreaterThan(gone ? 0 : 1)
  })

  it('given the id its key is listed under again before that key went: the key stays, and is nobody\'s former', async () => {
    const { t, self, at, backend, file } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    t.calls.replaceKey.mockReturnValue(false)
    await t.syncer.register()
    self.machineId = MID_ME
    at.epoch = 'three'
    await t.syncer.register()
    expect(backend.state.active[me.pub]).toMatchObject({ machineId: MID_ME })
    expect(backend.state.removed).toEqual([])
    expect(file().former()).toEqual([])
    expect(t.syncer.current()).toBe(true)
  })

  it('given that id again, and nothing can be noted: its own key is still not taken off', async () => {
    const { t, self, at, backend } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    t.calls.replaceKey.mockReturnValue(false)
    await t.syncer.register()
    self.machineId = MID_ME
    at.epoch = 'three'
    vi.spyOn(t.ownKeys as unknown as { write(): void }, 'write').mockImplementation(() => { throw new Error('full disk') })
    await t.syncer.register()
    expect(backend.state.active[me.pub]).toMatchObject({ machineId: MID_ME })
  })

  it('settled long before this was kept: noted at the next register, so its next sign-in counts', async () => {
    const t = setup({ signIn: () => 'one', signInAt: 5_000 - DEVLOG_RESET_WINDOW_MS - 1 })
    t.backend.add(me, 'machine', MID_ME, 'my-mac')
    await t.syncer.register()
    expect(t.ownKeys.signIn()).toBe('one')
  })

  it('kept while the list of another account here has it still: that one would shut this computer out', async () => {
    const { t, self, at, start } = await settled()
    t.store.archive({ ...t.store.read(), state: { ...t.store.read().state!, acct: 'acct-2' } })
    self.machineId = NEW_MID
    at.epoch = 'two'
    const next = start()
    await next.syncer.register()
    expect(next.calls.replaceKey).not.toHaveBeenCalled()
  })

  it('its own list kept twice, by a switch cut off halfway, is no other account\'s', async () => {
    const { t, self, at, start } = await settled()
    t.store.archive(t.store.read())
    self.machineId = NEW_MID
    at.epoch = 'two'
    const next = start()
    await next.syncer.register()
    expect(next.calls.replaceKey).toHaveBeenCalledOnce()
  })

  it('removed after the new sign-in, which cannot be noted: read all the same, and signed out', async () => {
    const { t, self, at, backend, start } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    backend.offline = true
    await t.syncer.register()
    backend.removeBy(me.pub, phone, 6_000)
    backend.offline = false
    const next = start()
    vi.spyOn(next.ownKeys as unknown as { write(): void }, 'write').mockImplementation(() => { throw new Error('full disk') })
    await next.syncer.register()
    expect(next.store.read().state!.removed).toContain(me.pub)
    expect(next.calls.signedOut).toHaveBeenCalled()
    expect(next.calls.replaceKey).not.toHaveBeenCalled()
  })

  it('removed here, and on the list of another account still: never trusted there as another computer', async () => {
    const { t, self, at, backend, start } = await settled()
    t.store.archive({ ...t.store.read(), state: { ...t.store.read().state!, acct: 'acct-2' } })
    backend.removeBy(me.pub, phone)
    self.machineId = NEW_MID
    at.epoch = 'two'
    const next = start()
    await next.syncer.register()
    expect(next.calls.replaceKey).toHaveBeenCalledOnce()
    self.key = newKey
    const last = start()
    await last.syncer.register()
    expect(last.ownKeys.former()).toEqual([{ pub: me.pub, acct: 'acct-2' }])
  })

  it.each([['its new id is another key\'s', 1], ['the list is full', DEVLOG_MAX_ACTIVE]])('keeps its key while no other could come in: %s', async (_name, others) => {
    const { t, self, at, backend } = await settled()
    for (let n = Object.keys(backend.state.active).length; n < others; n++) {
      const priv = new Uint8Array(32).fill(7); priv[0] = n % 256
      backend.add({ priv, pub: b64(ed25519.getPublicKey(priv)) }, 'viewer', '', `v${n}`)
    }
    if (others === 1) backend.add(box2, 'machine', NEW_MID, 'box2')
    await t.syncer.refresh()
    t.calls.changed.mockClear()
    self.machineId = NEW_MID
    at.epoch = 'two'
    await t.syncer.register()
    expect(t.calls.replaceKey).not.toHaveBeenCalled()
    expect(t.syncer.current()).toBe(false)
    if (others === 1) {
      // Said once, and shown for as long as it stands, whatever else the list gains.
      backend.add(evil, 'viewer', '', 'evil')
      await t.syncer.refresh()
      await t.syncer.register()
      expect(t.calls.conflict).toHaveBeenCalledOnce()
      expect(t.syncer.list().conflict).toMatchObject({ pub: box2.pub })
    } else {
      // Said once, and the open windows read the list again for it.
      expect(t.syncer.list().registerError).toBe('TOO_MANY')
      await t.syncer.register()
      expect(t.calls.changed).toHaveBeenCalledOnce()
    }
  })

  it('the id it had stays held here too', async () => {
    const { t, self, at, backend, start } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    await t.syncer.register()
    self.key = newKey
    const next = start()
    await next.syncer.register()
    backend.add(evil, 'machine', MID_ME, 'my-mac')
    await next.syncer.refresh()
    expect(next.pins.get(MID_ME)).toBeUndefined()
  })

  it('no list read yet after the new sign-in: nothing is handed to the group', async () => {
    const { self, at, start } = await settled()
    self.machineId = NEW_MID
    at.epoch = 'two'
    expect(start({ store: new DeviceLogStore(join(mkdtempSync(join(tmpdir(), 'devlog-')), 'devlog.json')) }).syncer.current()).toBe(false)
  })

  it('what is kept of its keys cannot be read: no key is replaced, and the file stays', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'own-keys-')), 'own-keys.json')
    writeFileSync(path, '{not json')
    const t = setup({ signIn: () => 'two', ownKeys: new OwnKeysStore(path) })
    t.backend.add(me, 'machine', MID2, 'my-mac')
    await t.syncer.register()
    expect(t.calls.replaceKey).not.toHaveBeenCalled()
    expect(t.syncer.current()).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe('{not json')
    // Nor is any computer new here trusted meanwhile: it may be this one, under the key it had.
    t.backend.add(box2, 'machine', 'c'.repeat(32), 'box2')
    await t.syncer.refresh()
    expect(t.pins.size).toBe(0)
    writeFileSync(path, '{"former":[]}')
    await t.syncer.register()
    expect(t.calls.replaceKey).toHaveBeenCalledOnce()
  })
})
