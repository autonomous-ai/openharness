// Who the account's other machines are, and which of them has a dial attached (#5597).
//
// `notify`'s own short process loads this file to decide whether to wake the devices, so it reads the machine list
// from disk with no zod and no daemon: `machines.json`, as the gateway wrote it.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'

import type { ListedMachine } from '../device/machineList.js'
import { machineListCachePath } from '../device/machineList.js'
import { DeviceLogStore } from './e2ee/deviceLogStore.js'
import { MachinePeerStore } from './e2ee/machinePeers.js'
import { TrustGroupStore } from './e2ee/trustGroup.js'

/** The most machines a notice is offered to or a dial host syncs: every one is a sealed request. */
export const ACCOUNT_MACHINES_MAX = 16

/** A bigger `machines.json` is no list the gateway wrote. */
const LIST_FILE_MAX_BYTES = 1024 * 1024

export interface AccountMachine { machineId: string; name: string }

/** The rows other than this computer that are linked, in list order, the first 16. */
export function linkedMachines(rows: readonly ListedMachine[], linked: (machineId: string) => boolean): AccountMachine[] {
  const out: AccountMachine[] = []
  for (const m of rows) {
    if (out.length === ACCOUNT_MACHINES_MAX) break
    if (!m.local && linked(m.machineId)) out.push({ machineId: m.machineId, name: m.name })
  }
  return out
}

/** The linked machines with a dial attached now. */
export function accountDialHosts(rows: readonly ListedMachine[], linked: (machineId: string) => boolean): AccountMachine[] {
  return linkedMachines(rows.filter((m) => m.dial === true), linked)
}

/** A machine pinned here, and not as another account's share: only those can be sealed for as the account's own. */
export function linkedIn(peers: Pick<MachinePeerStore, 'get'>): (machineId: string) => boolean {
  return (machineId) => {
    const pin = peers.get(machineId)
    return pin !== null && pin.shared !== true
  }
}

/** Why a machine of the account holds no pin here. Every computer puts its key in the account's device log at sign-in,
 *  and each pins the others from it with no step by the person (e2ee/deviceLogSyncer.ts): `not_yet`, its key is not in
 *  the log this computer verified, or is and was not adopted yet; `frozen`, the log froze here as the server served one
 *  that does not match; `suspended`, a fork suspended its key; `removed`, its key was taken out of the trust group, which
 *  its next sign-in undoes, being newer (e2ee/trustGroup.ts `remove`); `unpaired`, `harness unpair` blocked it here, which
 *  only linking it again lifts (e2ee/groupSyncer.ts `linked`); `set_up_again`, it has another key than the one known here,
 *  which the link brings too (e2ee/machineKeys.ts). */
export type NotLinkedReason = 'not_yet' | 'frozen' | 'suspended' | 'removed' | 'unpaired' | 'set_up_again'

/** What the device log and the trust group say, as `notLinkedReason` reads them. */
export interface TrustRead {
  frozen: boolean
  /** The log's active keys, each with its machine. */
  members: Array<{ pub: string; machineId: string }>
  suspended: string[]
  blocked: string[]
  /** The keys taken out of the trust group and not back in it. */
  removed: string[]
  /** The machines' active keys that are not taken here: another one is known. */
  otherKey: string[]
}

/** Why [machineId] holds no pin here, in `deviceLogSyncer.trustFromLog`'s order. [read] null: no log here to read. */
export function notLinkedReason(machineId: string, read: TrustRead | null): NotLinkedReason {
  if (read === null) return 'not_yet'
  if (read.frozen) return 'frozen'
  const pub = read.members.find((m) => m.machineId === machineId)?.pub
  if (pub === undefined) return 'not_yet'
  if (read.suspended.includes(pub)) return 'suspended'
  if (read.blocked.includes(pub)) return 'unpaired'
  if (read.removed.includes(pub)) return 'removed'
  if (read.otherKey.includes(pub)) return 'set_up_again'
  return 'not_yet'
}

/** This computer's device log and trust group, read once; null when there is no log, or either cannot be read. */
export function readTrust(): TrustRead | null {
  try {
    const file = new DeviceLogStore().read()
    if (!file.state) return null
    const group = new TrustGroupStore()
    const roster = group.read()
    const inGroup = new Set(roster.members.map((m) => m.pub))
    const active = Object.values(file.state.active)
    const keys = new MachinePeerStore().keys()
    return {
      frozen: file.frozen !== null,
      members: active.map(({ pub, machineId }) => ({ pub, machineId })),
      suspended: file.suspended ?? [],
      blocked: [...group.blocked()],
      removed: roster.removed.map((t) => t.pub).filter((pub) => !inGroup.has(pub)),
      otherKey: active.filter((m) => m.kind === 'machine' && !keys.takes(m.machineId, m.pub, true)).map((m) => m.pub),
    }
  } catch {
    return null
  }
}

export interface UnlinkedDial extends AccountMachine { reason: NotLinkedReason }

/** What `machines.json` says of the account's dials: the linked machines with one, those with one this computer holds no
 *  pin for and why, and whether this computer has one. */
export interface AccountDials { hosts: AccountMachine[]; unlinked: UnlinkedDial[]; here: boolean }

/** The rows of `machines.json` in [dataDir]. Anything but a regular file of 1 MiB at most that parses reads as none. */
function readRows(dataDir: string): ListedMachine[] {
  const text = readListFile(machineListCachePath(dataDir))
  if (text === null) return []
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return [] }
  const machines = (parsed as { machines?: unknown } | null)?.machines
  return !Array.isArray(machines) ? [] : machines.filter((m): m is ListedMachine =>
    typeof m === 'object' && m !== null && typeof m.machineId === 'string' && m.machineId !== '' && typeof m.name === 'string')
}

/** The account's other computers that are linked, as `machines.json` in [dataDir] names them. */
export const readLinkedMachines = (dataDir: string, linked = linkedIn(new MachinePeerStore())): AccountMachine[] => linkedMachines(readRows(dataDir), linked)

/** The account's dials as `machines.json` in [dataDir] names them. [why] is asked only of a dial host with no pin, the log
 *  read once for all of them. */
export function readAccountDials(dataDir: string, linked = linkedIn(new MachinePeerStore()),
  why?: (machineId: string) => NotLinkedReason): AccountDials {
  const rows = readRows(dataDir)
  const dialed = rows.filter((m) => m.dial === true)
  const unlinked = linkedMachines(dialed, (machineId) => !linked(machineId))
  let trust: TrustRead | null | undefined
  const reasonOf = why ?? ((machineId: string) => notLinkedReason(machineId, trust === undefined ? (trust = readTrust()) : trust))
  return {
    hosts: accountDialHosts(rows, linked),
    unlinked: unlinked.map((m) => ({ ...m, reason: reasonOf(m.machineId) })),
    here: dialed.some((m) => m.local),
  }
}

/** A dial on a computer that holds no pin here: a card cannot be sealed for it, so it rings nothing. The person is told
 *  which, why and what helps, when no dial here or pinned can take a card: a line for each reason, a frozen list and a
 *  suspended key in one, as one review fixes both (#5597). Null otherwise. */
export function notLinkedLine(dials: AccountDials): string | null {
  if (dials.here || dials.hosts.length > 0 || dials.unlinked.length === 0) return null
  const of = (reasons: NotLinkedReason[]) => dials.unlinked.filter((m) => reasons.includes(m.reason)).map((m) => m.name)
  const lines: string[] = []
  const yet = of(['not_yet'])
  if (yet.length === 1) lines.push(`no dial: ${yet[0]} is not trusted here yet; it will be once both are signed in and online`)
  else if (yet.length > 1) lines.push(`no dial: ${yet.join(', ')} are not trusted here yet; they will be once all are signed in and online`)
  const review = of(['frozen', 'suspended'])
  if (review.length > 0) {
    lines.push(`no dial: ${review.join(', ')} ${review.length === 1 ? 'is' : 'are'} not trusted here: your device list changed; `
      + 'review it with harness devices rebaseline')
  }
  const removed = of(['removed'])
  if (removed.length === 1) lines.push(`no dial: ${removed[0]} was removed from your devices; sign in on ${removed[0]} again to add it back`)
  else if (removed.length > 1) lines.push(`no dial: ${removed.join(', ')} were removed from your devices; sign in on each again to add them back`)
  // `harness link connect` takes the computer's id: one is named whole, so the command runs as it is printed.
  for (const [reason, was, were] of [['unpaired', 'was unpaired here', 'were unpaired here'], ['set_up_again', 'was set up again', 'were set up again']] as const) {
    const these = dials.unlinked.filter((m) => m.reason === reason)
    if (these.length === 1) lines.push(`no dial: ${these[0].name} ${was}; link it again with harness link connect ${these[0].machineId}`)
    else if (these.length > 1) lines.push(`no dial: ${these.map((m) => m.name).join(', ')} ${were}; link each again with harness link connect <its id>`)
  }
  return lines.join('\n')
}

function readListFile(path: string): string | null {
  try {
    // lstat first, so a link is never followed; the open refuses one put there since, where the platform can.
    const seen = lstatSync(path)
    if (!seen.isFile() || seen.size > LIST_FILE_MAX_BYTES) return null
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.size > LIST_FILE_MAX_BYTES) return null
      // One byte past the bound tells a file that grew since its stat.
      const buf = Buffer.alloc(LIST_FILE_MAX_BYTES + 1)
      let length = 0
      for (let n; length < buf.length && (n = readSync(fd, buf, length, buf.length - length, null)) > 0;) length += n
      return length > LIST_FILE_MAX_BYTES ? null : buf.toString('utf8', 0, length)
    } finally { closeSync(fd) }
  } catch {
    return null
  }
}
