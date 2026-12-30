/**
 * Persistence for the "this machine trusts machine X" relation — a third E2EE trust relation distinct
 * from browser↔this-machine (`E2eeStore`/`paired.json`). Established via `harness remote-password set`
 * (on the peer, a persistent shared secret) + `harness link connect <machineId>` (here, which proves
 * knowledge of that secret via a password-authenticated CPace exchange — see passwordPake.ts), never
 * via the live 6-digit CPace pairing code — see relayClient.ts for the session this pin then
 * bootstraps. Same file-permission conventions as `E2eeStore`: ${ADAPTER_DATA_DIR}/e2e/, 0700 dir /
 * 0600 file.
 *
 * Deliberately NOT cached in memory: `harness link connect` runs as its own short-lived process,
 * independent of the daemon — the daemon's `RemoteRelayPool` must see a link the moment `link connect`
 * writes it, not only after a restart. The file is tiny and read rarely (once per fresh relay dial),
 * so reading fresh every time costs nothing.
 */
import { mkdirSync } from 'fs'
import { join } from 'path'
import { env } from '../../config/env.js'
import { errorKind, sid } from '../log.js'
import { atomicWriteFile, atomicWriteJson, jsonArray, readState, requireState, type TrustFile } from '../secureState.js'
import { b64d, fingerprint } from './core.js'
import { FORMER_MAX, MachineKeys, type FormerKey } from './machineKeys.js'

const DIR = join(env.ADAPTER_DATA_DIR, 'e2e')
const FILE = join(DIR, 'machinePeers.json')
// Machines the backend said were deleted (remoteRelay.ts): kept out of this file until the machine list shows them again.
// Not per account (accountTrust.ts leaves it in place): a deleted machine id is gone for every account.
const GONE_FILE = join(DIR, 'machinePeers-gone.json')
const GONE_MAX = 256
// The key each computer had here when its pin went (machineKeys.ts): another key for it is not taken for a new computer's.
const FORMER_FILE = join(DIR, 'machinePeers-former.json')
// Marks the file could not take (a full or read-only disk, review of #2101), for every store in this process: they still
// keep the trust group from pinning the machine again and the relay from dialling it, until the daemon restarts.
const goneInMemory = new Set<string>()
// And the other way: machines listed again whose mark the file could not drop (review of #2101, Batch S).
const backInMemory = new Set<string>()

export interface MachinePeer {
  machineId: string
  pub: string // base64 Ed25519 pubkey of the peer machine's own identity
  label: string
  linkedAt: number
  /** Another account's machine shared with this one (gateway/sharedTrust.ts): dialed like the account's
   *  own, but never a member of the trust group, which never exchanges rosters with it. */
  shared?: true
  /** The person linked it, with this computer or from it: no other device brought it. */
  byPerson?: true
}

/** The files, for whoever names the trust files that cannot be read. */
export function machinePeerFiles(): TrustFile[] {
  return [{ file: FILE, parse: jsonArray }, { file: GONE_FILE, parse: jsonArray }, { file: FORMER_FILE, parse: jsonArray }]
}

function peersIn(list: unknown[] | null): Map<string, MachinePeer> {
  const peers = new Map<string, MachinePeer>()
  for (const p of (list ?? []) as MachinePeer[]) {
    if (p?.machineId && p?.pub) peers.set(p.machineId, p)
  }
  return peers
}

/** The pins. A file that cannot be read pins nobody: a machine not pinned is neither dialled nor trusted. */
function readAll(): Map<string, MachinePeer> {
  const read = readState(FILE, 'trust', jsonArray)
  return peersIn(read.state === 'ok' ? read.value : null)
}

/** The pins a change starts from. A file that cannot be read throws StateFileUnreadable: written over, every pin in it
 *  but the one changed would be lost. */
function readForChange(): Map<string, MachinePeer> {
  return peersIn(requireState(FILE, jsonArray))
}

function writeAll(peers: Map<string, MachinePeer>): void {
  mkdirSync(DIR, { recursive: true, mode: 0o700 })
  atomicWriteJson(FILE, [...peers.values()], 'trust')
}

/** Throws StateFileUnreadable while the file cannot be read: which key a computer had is not known then. */
function readFormer(): Map<string, FormerKey> {
  const former = new Map<string, FormerKey>()
  for (const f of (requireState(FORMER_FILE, jsonArray) ?? []) as Array<Partial<FormerKey & { machineId: string }> | null>) {
    if (typeof f?.machineId === 'string' && typeof f.pub === 'string') former.set(f.machineId, { pub: f.pub, letGo: f.letGo === true, ...(f.byPerson === true ? { byPerson: true as const } : {}), ...(typeof f.linkedAt === 'number' ? { linkedAt: f.linkedAt } : {}) })
  }
  return former
}

/** Past FORMER_MAX the oldest let go goes; one held to stays. */
function writeFormer(former: Map<string, FormerKey>): void {
  const kept = new Map(former)
  for (const [machineId, f] of former) {
    if (kept.size <= FORMER_MAX) break
    if (f.letGo) kept.delete(machineId)
  }
  mkdirSync(DIR, { recursive: true, mode: 0o700 })
  atomicWriteFile(FORMER_FILE, JSON.stringify([...kept].map(([machineId, f]) => ({ machineId, ...f }))), 'trust')
}

function writeGone(gone: Set<string>): void {
  mkdirSync(DIR, { recursive: true, mode: 0o700 })
  atomicWriteFile(GONE_FILE, JSON.stringify([...gone].slice(-GONE_MAX)), 'trust')
}

/** The marks of [saved], with those in memory. */
function withMemory(saved: unknown[]): Set<string> {
  const kept = saved.filter((id): id is string => typeof id === 'string')
  return new Set([...kept.filter((id) => !backInMemory.has(id)), ...goneInMemory])
}

export class MachinePeerStore {
  get(machineId: string): MachinePeer | null {
    return readAll().get(machineId) ?? null
  }

  /** The person linked `machineId` (or shares it): its key from here on, whatever it was before. What the trust group or
   *  the device log names goes through `adopt`. */
  pin(machineId: string, pub: string, label: string, at = Date.now(), shared = false): void {
    const had = readForChange().get(machineId)
    if (had?.byPerson && had.pub !== pub) {
      try {
        this.remember(machineId, { pub: had.pub, letGo: false })
      } catch (err) {
        console.warn(`[link] could not keep which key machine=${sid(machineId)} had: ${errorKind(err)}`)
      }
    }
    this.set({ machineId, pub, label, linkedAt: at, ...(shared ? { shared: true as const } : { byPerson: true as const }) })
  }

  private set(peer: MachinePeer): void {
    const peers = readForChange()
    peers.set(peer.machineId, peer)
    writeAll(peers)
  }

  /** The key each computer has here, or had when its pin went. `byPerson`: the pairings the person made (`linkedByPerson`).
   *  Throws StateFileUnreadable when either cannot be read. */
  keys(byPerson: Iterable<string> = []): MachineKeys {
    const peers = [...readForChange().values()]
    return new MachineKeys(new Map(peers.map((p) => [p.machineId, p.pub])), readFormer(), new Set([...byPerson, ...peers.filter((p) => p.byPerson).map((p) => p.pub)]))
  }

  /** Pins `machineId` by the word of the trust group or the device log (`fromLog`), unless another key is known for it
   *  here (`MachineKeys.takes`): false then, and nothing changes. One marked gone is not pinned, only known by that key. */
  adopt(machineId: string, pub: string, label: string, at = Date.now(), fromLog = false): boolean {
    const keys = this.keys()
    if (!keys.takes(machineId, pub, fromLog)) return false
    if (keys.pinned.get(machineId) === pub) return true
    const was = keys.former.get(machineId)
    // The person's link stays as old as it is: `at` is another device's word.
    if (!this.gone().has(machineId)) this.set({ machineId, pub, label, ...(was?.pub === pub && was.byPerson ? { linkedAt: was.linkedAt ?? at, byPerson: true as const } : { linkedAt: at }) })
    else if (was?.pub !== pub || was.letGo) this.remember(machineId, { pub, letGo: false })
    return true
  }

  /** The key pinned for `machineId`. Throws StateFileUnreadable: none is not the same as one that cannot be read. */
  pinnedKey(machineId: string): string | undefined {
    return readForChange().get(machineId)?.pub
  }

  /** Its key is kept as the one it had, unless it was another account's. */
  unlink(machineId: string): boolean {
    const held = readForChange().get(machineId)
    if (!held) return false
    return held.shared ? this.unpin(machineId) : this.letGo(machineId, { pub: held.pub, letGo: false, ...(held.byPerson ? { byPerson: true as const, linkedAt: held.linkedAt } : {}) })
  }

  /** `machineId`'s key went, as `former` says. False when it was not pinned. The key is written first: cut in between, the
   *  pin still says which one it is. Throws when it could not be, with the pin gone all the same. */
  letGo(machineId: string, former: FormerKey): boolean {
    let gone = false
    try {
      this.remember(machineId, former)
    } finally {
      gone = this.unpin(machineId)
    }
    return gone
  }

  /** `pub` was taken out: another device that brings it back does not make it the person's link again, though its pin went
   *  before. */
  takenOut(pub: string): void {
    const all = readFormer()
    const marked = [...all].filter(([, f]) => f.pub === pub && f.byPerson)
    if (!marked.length) return
    for (const [machineId, f] of marked) all.set(machineId, { pub, letGo: f.letGo })
    writeFormer(all)
  }

  private remember(machineId: string, former: FormerKey): void {
    const all = readFormer()
    all.delete(machineId)
    all.set(machineId, former)
    writeFormer(all)
  }

  private unpin(machineId: string): boolean {
    const peers = readForChange()
    if (!peers.delete(machineId)) return false
    writeAll(peers)
    return true
  }

  /** The backend said [machineId] was deleted: drop its pin, and remember it so the trust group does not pin it again.
   *  Throws when the mark or the unpin cannot be written; the mark holds in memory for this process all the same. */
  markGone(machineId: string): void {
    backInMemory.delete(machineId)
    try {
      const gone = this.goneToChange()
      gone.delete(machineId)
      gone.add(machineId)
      writeGone(gone)
    } catch (err) { goneInMemory.add(machineId); throw err }
    this.unlink(machineId)
  }

  /** Machines marked gone. */
  gone(): Set<string> {
    const read = readState(GONE_FILE, 'trust', jsonArray)
    // None yet, or unreadable: the marks in memory still hold.
    return withMemory(read.state === 'ok' ? read.value : [])
  }

  /** The marks a change starts from. Throws StateFileUnreadable while the file cannot be read: the marks in it are not
   *  known, so it is not written over. */
  private goneToChange(): Set<string> {
    return withMemory(requireState(GONE_FILE, jsonArray) ?? [])
  }

  /** The account's machine list names [listed]: any of them marked gone is back (re-added, or shared again). True when one was.
   *  Never throws: it runs in the machine-list callback, and a file it cannot rewrite leaves them back in memory. */
  restore(listed: Iterable<string>): boolean {
    const gone = this.gone()
    const back: string[] = []
    for (const id of listed) {
      if (!gone.delete(id)) continue
      goneInMemory.delete(id)
      back.push(id)
    }
    if (!back.length) return false
    try {
      const next = this.goneToChange()
      for (const id of back) next.delete(id)
      writeGone(next)
    } catch (err) {
      for (const id of back) backInMemory.add(id)
      console.warn(`[relay] could not record ${back.length} machine(s) as back on the list, kept in memory: ${errorKind(err)}`)
    }
    return true
  }

  list(): Array<MachinePeer & { fingerprint: string }> {
    return [...readAll().values()]
      .map((p) => ({ ...p, fingerprint: fingerprint(b64d(p.pub)) }))
      .sort((a, b) => b.linkedAt - a.linkedAt)
  }
}
