import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { ed25519 } from '@noble/curves/ed25519'
import { emptyDevLogState, nextDevLogEntry, signDevLogEntry, applyDevLogEntries, type DevLogEntry, type DevLogState } from './deviceLog.js'
import { devLogHistory, removalLabel } from './deviceHistory.js'
import { b64d, fingerprint } from './core.js'
import { devLogDivergence } from './deviceLogSyncer.js'
import toldVectors from './deviceToldBy.vectors.json' with { type: 'json' }
import vectors from './deviceHistory.vectors.json' with { type: 'json' }

const b64 = (u: Uint8Array): string => Buffer.from(u).toString('base64')
const key = (n: number) => { const priv = new Uint8Array(32).fill(n); return { priv, pub: b64(ed25519.getPublicKey(priv)) } }
const a = key(1), b = key(2), c = key(3)

function build() {
  let state: DevLogState = emptyDevLogState('acct')
  const entries: DevLogEntry[] = []
  const push = (op: 'add' | 'remove', k: { pub: string }, signer: { pub: string; priv: Uint8Array }, label: string, at: number, kind: 'machine' | 'viewer' = 'viewer') => {
    const e = signDevLogEntry(nextDevLogEntry(state, { op, pub: k.pub, kind, machineId: kind === 'machine' ? 'a'.repeat(32) : '', label, signer: signer.pub }, at), signer.priv)
    state = applyDevLogEntries(state, [e]).state
    entries.push(e)
  }
  push('add', a, a, 'mac', 10, 'machine')
  push('add', b, b, 'phone', 20)
  push('add', b, b, 'pixel', 30)
  push('add', c, c, 'ipad', 40)
  push('remove', c, a, 'ipad', 50)
  push('remove', b, b, 'pixel', 60)
  return { state, entries }
}

describe('devLogHistory', () => {
  const { state, entries } = build()
  const rows = devLogHistory(entries, { selfPub: a.pub, joinedSeq: 1, pending: [b.pub], active: state.active })

  it('is newest first and tells each operation apart', () => {
    expect(rows.map((r) => [r.seq, r.op])).toEqual([[6, 'signedOut'], [5, 'removed'], [4, 'added'], [3, 'renamed'], [2, 'added'], [1, 'added']])
  })
  it('names who removed a key that is gone, and the old label of a rename', () => {
    expect(rows[1]).toMatchObject({ label: 'ipad', by: { pub: a.pub, label: 'mac' }, active: false })
    expect(rows[3]).toMatchObject({ label: 'pixel', previousLabel: 'phone' })
  })
  it('flags this device, entries after joining, pending and active', () => {
    expect(rows[5]).toMatchObject({ thisDevice: true, afterJoin: false, active: true })
    expect(rows[4]).toMatchObject({ afterJoin: true, pending: true, active: false })
  })
  it('marks loose removals as applied while frozen, and does not duplicate', () => {
    const loose = entries[4]
    const out = devLogHistory(entries.slice(0, 4), { selfPub: a.pub, pending: [], active: state.active, loose: [loose, loose] })
    expect(out[0]).toMatchObject({ seq: 5, whileFrozen: true })
    expect(out).toHaveLength(5)
  })
  it('reads a partial tail: an add of an already-active key is a rename', () => {
    const out = devLogHistory(entries.slice(2, 3), { selfPub: a.pub, pending: [], active: { [b.pub]: { pub: b.pub, kind: 'viewer', machineId: '', label: 'pixel', addedAt: 20, seq: 2 } } })
    expect(out[0].op).toBe('renamed')
  })
})

// The same fixture the Dart ports are held to (desktop|mobile/test/viewer/device_history_test.dart).
describe('shared history and divergence vectors', () => {
  it('the Dart copies are byte-identical to this fixture', () => {
    const here = readFileSync(fileURLToPath(new URL('./deviceHistory.vectors.json', import.meta.url)))
    // Named in full: CI's planner reads these paths to run this spec when a copy changes (scripts/ci-plan.py PR_READS).
    for (const [app, path] of [['desktop', '../../../../desktop/test/viewer/deviceHistory.vectors.json'],
      ['mobile', '../../../../mobile/test/viewer/deviceHistory.vectors.json']]) {
      const copy = readFileSync(fileURLToPath(new URL(path, import.meta.url)))
      expect(copy.equals(here), `${app} copy differs: run scripts/gen-devhistory-vectors.ts and copy it`).toBe(true)
    }
  })
  const pubs = vectors.pubs as Record<string, string>
  const entries = vectors.entries as unknown as DevLogEntry[]
  const state = applyDevLogEntries(emptyDevLogState(vectors.acct), entries).state

  for (const c of vectors.history) {
    it(`history: ${c.name}`, () => {
      const pick = (seqs: number[]) => seqs.map((n) => entries[n - 1])
      const rows = devLogHistory(pick(c.seqs), {
        selfPub: pubs[c.self], ...('joinedSeq' in c ? { joinedSeq: c.joinedSeq as number } : {}),
        pending: c.pending.map((k) => pubs[k]), active: state.active, loose: pick(c.loose),
      })
      expect(rows.map((r) => ({
        seq: r.seq, op: r.op, label: r.label, kind: r.kind, ...(r.previousLabel !== undefined ? { previousLabel: r.previousLabel } : {}),
        ...(r.by ? { by: r.by.label } : {}), thisDevice: r.thisDevice, afterJoin: r.afterJoin, pending: r.pending, active: r.active, whileFrozen: r.whileFrozen,
      }))).toEqual(c.rows)
    })
  }

  for (const c of vectors.divergence) {
    it(`divergence: ${c.name}`, () => {
      const other = applyDevLogEntries(emptyDevLogState(vectors.acct), (c.log === 'fork' ? vectors.fork : vectors.entries) as unknown as DevLogEntry[]).state
      const hashes: Array<{ seq: number; hash: string }> = []
      for (let seq = c.from; seq <= c.to; seq++) hashes.push({ seq, hash: other.hashes[seq - 1] })
      let theirs: unknown = { head: { seq: c.to, hash: other.hashes[c.to - 1] }, hashes }
      if (c.tamper === 'gap') theirs = { head: (theirs as { head: unknown }).head, hashes: hashes.filter((h) => h.seq !== 2) }
      if (c.tamper === 'head') theirs = { head: { seq: c.to, hash: 'nope' }, hashes }
      if (c.tamper === 'junk') theirs = { head: (theirs as { head: unknown }).head, hashes: 'junk' }
      expect(devLogDivergence(state, theirs)).toBe(c.expect)
    })
  }
})

describe('the device a removal came from', () => {
  const d = key(4), stranger = key(5)
  /** a (a machine), b and c on the log, then c taken out by a with `label`, c calling itself `named`. */
  const removal = (label: string, named = 'ipad') => {
    let state: DevLogState = emptyDevLogState('acct')
    const entries: DevLogEntry[] = []
    const push = (op: 'add' | 'remove', k: { pub: string }, signer: { pub: string; priv: Uint8Array }, name: string) => {
      const e = signDevLogEntry(nextDevLogEntry(state, { op, pub: k.pub, kind: k.pub === a.pub ? 'machine' : 'viewer', machineId: k.pub === a.pub ? 'a'.repeat(32) : '', label: name, signer: signer.pub }, 10), signer.priv)
      state = applyDevLogEntries(state, [e]).state
      entries.push(e)
    }
    push('add', a, a, 'mac')
    push('add', b, b, 'phone')
    push('add', c, c, named)
    push('remove', c, a, label)
    return { state, entries }
  }
  const row = (label: string, opts: { named?: string; pending?: string[]; from?: number } = {}) => {
    const { state, entries } = removal(label, opts.named)
    return devLogHistory(entries.slice(opts.from ?? 0), { selfPub: a.pub, joinedSeq: 0, pending: opts.pending ?? [], active: state.active })[0]
  }
  const mac = { pub: a.pub, label: 'mac' }

  it('is named beside the signer, by its name in the log', () => {
    expect(removalLabel(b.pub)).toBe(`told:${b.pub}`)
    expect(removalLabel(b.pub).length).toBeLessThanOrEqual(60)
    expect(row(removalLabel(b.pub))).toMatchObject({ op: 'removed', label: 'ipad', by: mac, toldBy: { pub: b.pub, label: 'phone', flagged: false } })
  })

  it('is flagged while nobody has looked at it', () => {
    expect(row(removalLabel(b.pub), { pending: [b.pub] })).toMatchObject({ by: mac, toldBy: { pub: b.pub, label: 'phone', flagged: true } })
  })

  it('is flagged, without a name, when the log holds no such key', () => {
    expect(row(removalLabel(stranger.pub)).toldBy).toEqual({ pub: stranger.pub, label: '', fingerprint: fingerprint(b64d(stranger.pub)), flagged: true })
  })

  it('is flagged when the log took that key in only after the removal', () => {
    const { state, entries } = removal(removalLabel(d.pub))
    const later = signDevLogEntry(nextDevLogEntry(state, { op: 'add', pub: d.pub, kind: 'viewer', machineId: '', label: 'late', signer: d.pub }, 10), d.priv)
    const active = applyDevLogEntries(state, [later]).state.active
    for (const from of [0, 2]) {
      const rows = devLogHistory([...entries, later].slice(from), { selfPub: a.pub, pending: [], active })
      expect(rows[1].toldBy).toMatchObject({ pub: d.pub, label: '', flagged: true })
    }
  })

  it('is named from the devices of now when its own add is outside the part that is known', () => {
    expect(row(removalLabel(b.pub), { from: 2 })).toMatchObject({ label: 'ipad', toldBy: { pub: b.pub, label: 'phone', flagged: false } })
  })

  it.each([
    ['nothing after it', 'told:'],
    ['not a key', 'told:phone'],
    ['a short key', `told:${b64(new Uint8Array(31))}`],
    ['a second spelling of a key', `told:${b.pub.replace(/Q=$/, 'R=')}`],
    ['a word after the key', `told:${b.pub} x`],
    ['the signer itself', `told:${a.pub}`],
  ])('is flagged and unnamed when it is malformed: %s', (_, label) => {
    expect(row(label)).toMatchObject({ by: mac, toldBy: { pub: '', label: '', fingerprint: '', flagged: true } })
  })

  it.each([['the name of the device', 'ipad'], ['another word', 'x'], ['another case', `Told:${b.pub}`], ['no word', '']])('is nobody for an ordinary removal: %s', (_, label) => {
    expect(row(label)).not.toHaveProperty('toldBy')
  })

  it('is nobody when the removed device was itself named so, whichever key it named', () => {
    for (const named of [removalLabel(b.pub), removalLabel(d.pub), 'told:x']) expect(row(named, { named })).not.toHaveProperty('toldBy')
  })

  it('is not named where the removed device\'s own name is not known, or may have changed: a part of the log, a frozen one', () => {
    const unnamed = { pub: '', label: '', fingerprint: '', flagged: true }
    expect(row(removalLabel(b.pub), { from: 3 })).toMatchObject({ label: '', toldBy: unnamed })
    const { state, entries } = removal(removalLabel(b.pub))
    const frozen = (label: string) => devLogHistory(entries.slice(0, 3), { selfPub: a.pub, pending: [], active: state.active, loose: [{ ...entries[3], label }] })[0]
    expect(frozen(removalLabel(b.pub))).toMatchObject({ whileFrozen: true, toldBy: unnamed })
    expect(frozen('ipad')).not.toHaveProperty('toldBy')
  })

  it('is written in the one spelling of its key, and as nobody that can be read when it is no key', () => {
    for (const spelling of [`${b.pub}${'='.repeat(20)}`, `${b.pub.slice(0, 20)}\n${b.pub.slice(20)}`, b.pub.replace(/Q=$/, 'R=')]) expect(removalLabel(spelling)).toBe(`told:${b.pub}`)
    for (const none of ['', 'x', b64(new Uint8Array(33))]) expect(removalLabel(none)).toBe('told:')
  })

  // The fixture the phone's reader is held to as well (scripts/gen-devhistory-vectors.ts).
  it.each(toldVectors.cases)('shared vector: $name', (v) => {
    const entries = v.entries as unknown as DevLogEntry[]
    const active = applyDevLogEntries(emptyDevLogState(toldVectors.acct), entries).state.active
    const pubs = toldVectors.pubs as Record<string, string>
    const rows = devLogHistory(entries.slice(v.from - 1), { selfPub: pubs.a, pending: v.pending.map((k) => pubs[k]), active })
    expect(rows.find((r) => r.seq === 4)!.toldBy ?? null).toEqual(v.toldBy)
  })
})
