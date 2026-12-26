/**
 * Regenerates src/lib/e2ee/deviceHistory.vectors.json — the fixture the device history (`devLogHistory`)
 * and the fork locator (`devLogDivergence`) are held to by the CLI and by both Dart ports. Deterministic:
 * fixed seeds, Ed25519 signs deterministically. Run: `npx tsx scripts/gen-devhistory-vectors.ts`, then
 * copy the file to desktop/test/viewer/ and mobile/test/viewer/. It writes deviceToldBy.vectors.json too, for
 * mobile/test/viewer/ alone: which device a removal came from (`toldByOf`), read from a short log.
 */
import { writeFileSync } from 'fs'
import { join } from 'path'
import { ed25519 } from '@noble/curves/ed25519'
import { applyDevLogEntries, emptyDevLogState, nextDevLogEntry, signDevLogEntry, type DevLogEntry, type DevLogState } from '../src/lib/e2ee/deviceLog.js'
import { devLogHistory, removalLabel } from '../src/lib/e2ee/deviceHistory.js'

const b64 = (u: Uint8Array): string => Buffer.from(u).toString('base64')
const seeds = { a: new Uint8Array(32).fill(1), b: new Uint8Array(32).fill(2), c: new Uint8Array(32).fill(3), d: new Uint8Array(32).fill(4) }
type Who = keyof typeof seeds
const pubs = Object.fromEntries(Object.entries(seeds).map(([k, s]) => [k, b64(ed25519.getPublicKey(s))])) as Record<Who, string>
const acct = 'acct-history-1'
const MID = 'a'.repeat(32)

function chain(steps: Array<[op: 'add' | 'remove', key: Who, signer: Who, label: string, kind: 'machine' | 'viewer', at: number]>): { entries: DevLogEntry[]; state: DevLogState } {
  let state = emptyDevLogState(acct)
  const entries: DevLogEntry[] = []
  for (const [op, key, signer, label, kind, at] of steps) {
    const e = signDevLogEntry(nextDevLogEntry(state, {
      op, pub: pubs[key], kind, machineId: kind === 'machine' ? MID : '', label, signer: pubs[signer],
    }, at), seeds[signer])
    state = applyDevLogEntries(state, [e]).state
    entries.push(e)
  }
  return { entries, state }
}

// The remove entries carry labels and kinds of their own choosing ('LIE', viewer): what the history
// and the notices say must come from the key's add.
const main = chain([
  ['add', 'a', 'a', 'mac', 'machine', 10],
  ['add', 'b', 'b', 'phone', 'viewer', 20],
  ['add', 'b', 'b', 'pixel', 'viewer', 30],
  ['add', 'c', 'c', 'ipad', 'viewer', 40],
  ['remove', 'c', 'a', 'LIE', 'machine', 50],
  ['remove', 'b', 'b', 'pixel', 'viewer', 60],
])
// A log that shares entries 1-2 with `main` and then goes its own way.
const fork = chain([
  ['add', 'a', 'a', 'mac', 'machine', 10],
  ['add', 'b', 'b', 'phone', 'viewer', 20],
  ['add', 'd', 'd', 'evil', 'viewer', 31],
  ['add', 'c', 'c', 'ipad', 'viewer', 41],
])

const row = (r: ReturnType<typeof devLogHistory>[number]) => ({
  seq: r.seq, op: r.op, label: r.label, kind: r.kind, ...(r.previousLabel !== undefined ? { previousLabel: r.previousLabel } : {}),
  ...(r.by ? { by: r.by.label } : {}), thisDevice: r.thisDevice, afterJoin: r.afterJoin, pending: r.pending, active: r.active, whileFrozen: r.whileFrozen,
})

const histCases = [
  { name: 'the whole log, newest first', self: 'a', joinedSeq: 1, pending: ['b'], seqs: [1, 2, 3, 4, 5, 6], loose: [] as number[] },
  { name: 'only the recent tail is known (offline)', self: 'a', joinedSeq: 1, pending: [], seqs: [4, 5, 6], loose: [] },
  { name: 'a removal whose add is outside the known window', self: 'a', joinedSeq: 1, pending: [], seqs: [5, 6], loose: [] },
  { name: 'a removal applied while frozen', self: 'a', joinedSeq: 1, pending: [], seqs: [1, 2, 3, 4, 6], loose: [5] },
  { name: 'no joined point known', self: 'b', pending: [], seqs: [1, 2, 3, 4, 5, 6], loose: [] },
].map((c) => {
  const pick = (seqs: number[]) => seqs.map((s) => main.entries[s - 1])
  const rows = devLogHistory(pick(c.seqs), {
    selfPub: pubs[c.self as Who], ...('joinedSeq' in c ? { joinedSeq: c.joinedSeq } : {}),
    pending: c.pending.map((k) => pubs[k as Who]), active: main.state.active, loose: pick(c.loose),
  })
  return { ...c, rows: rows.map(row) }
})

// `from`..`to` is the window of `log`'s hashes the peer sends; `tamper` breaks it on purpose.
const divCases: Array<{ name: string; log: 'main' | 'fork'; from: number; to: number; tamper?: 'gap' | 'head' | 'junk'; expect: number | null }> = [
  { name: 'the first differing position, the one before it matching', log: 'fork', from: 1, to: 4, expect: 3 },
  { name: 'a window that starts at the split cannot prove it', log: 'fork', from: 3, to: 4, expect: null },
  { name: 'the same log has no split', log: 'main', from: 1, to: 4, expect: null },
  { name: 'a window with a gap is not usable', log: 'fork', from: 1, to: 4, tamper: 'gap', expect: null },
  { name: 'a window that does not end at the peer head is not usable', log: 'fork', from: 1, to: 4, tamper: 'head', expect: null },
  { name: 'not a window at all', log: 'fork', from: 1, to: 4, tamper: 'junk', expect: null },
]

writeFileSync(join(import.meta.dirname, '../src/lib/e2ee/deviceHistory.vectors.json'), `${JSON.stringify({
  acct, pubs, entries: main.entries, fork: fork.entries, history: histCases, divergence: divCases,
}, null, 2)}\n`)

// c, called `named`, is taken out by the machine a with `label`; b is a known app, d joins only after, or never.
const toldCases = [
  { name: 'a device on the log', label: removalLabel(pubs.b) },
  { name: 'a device still new here', label: removalLabel(pubs.b), pending: ['b'] },
  { name: 'a key the log never held', label: removalLabel(pubs.d) },
  { name: 'a key the log took in after the removal', label: removalLabel(pubs.d), after: true },
  { name: 'nothing after told:', label: 'told:' },
  { name: 'not a key', label: 'told:phone' },
  { name: 'a key a byte short', label: `told:${b64(new Uint8Array(31))}` },
  { name: 'a second spelling of a key', label: `told:${pubs.b.replace(/Q=$/, 'R=')}` },
  { name: 'a word after the key', label: `told:${pubs.b} x` },
  { name: 'the signer itself', label: removalLabel(pubs.a) },
  { name: 'the name of the removed device: an ordinary removal', label: 'ipad' },
  { name: 'another case: an ordinary removal', label: `Told:${pubs.b}` },
  { name: 'a removed device that was named so: an ordinary removal', label: removalLabel(pubs.b), named: removalLabel(pubs.b) },
  { name: 'a removed device named told: and no key: an ordinary removal', label: 'told:x', named: 'told:x' },
  { name: 'only the removal is known, not the name it had', label: removalLabel(pubs.b), from: 4 },
].map((c) => {
  const { entries, state } = chain([
    ['add', 'a', 'a', 'mac', 'machine', 10], ['add', 'b', 'b', 'phone', 'viewer', 20], ['add', 'c', 'c', c.named ?? 'ipad', 'viewer', 30],
    ['remove', 'c', 'a', c.label, 'viewer', 40], ...(c.after ? [['add', 'd', 'd', 'late', 'viewer', 50]] satisfies Parameters<typeof chain>[0] : []),
  ])
  const from = c.from ?? 1
  const row = devLogHistory(entries.slice(from - 1), { selfPub: pubs.a, pending: (c.pending ?? []).map((k) => pubs[k as Who]), active: state.active }).find((r) => r.seq === 4)!
  return { name: c.name, pending: c.pending ?? [], from, entries, toldBy: row.toldBy ?? null }
})
writeFileSync(join(import.meta.dirname, '../src/lib/e2ee/deviceToldBy.vectors.json'), `${JSON.stringify({ acct, pubs, cases: toldCases }, null, 2)}\n`)
