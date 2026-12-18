// Who the account's other machines are, and which of them has a dial attached (#5597).
//
// `notify`'s own short process loads this file to decide whether to wake the devices, so it reads the machine list
// from disk with no zod and no daemon: `machines.json`, as the gateway wrote it.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'

import type { ListedMachine } from '../device/machineList.js'
import { machineListCachePath } from '../device/machineList.js'
import { MachinePeerStore } from './e2ee/machinePeers.js'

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

/** What `machines.json` says of the account's dials: the linked machines with one, those with one this computer holds no
 *  pin for, and whether this computer has one. */
export interface AccountDials { hosts: AccountMachine[]; unlinked: AccountMachine[]; here: boolean }

/** The account's dials as `machines.json` in [dataDir] names them. Anything but a regular file of 1 MiB at most that
 *  parses reads as none. */
export function readAccountDials(dataDir: string, linked = linkedIn(new MachinePeerStore())): AccountDials {
  const none = { hosts: [], unlinked: [], here: false }
  const text = readListFile(machineListCachePath(dataDir))
  if (text === null) return none
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return none }
  const machines = (parsed as { machines?: unknown } | null)?.machines
  if (!Array.isArray(machines)) return none
  const rows = machines.filter((m): m is ListedMachine =>
    typeof m === 'object' && m !== null && typeof m.machineId === 'string' && m.machineId !== '' && typeof m.name === 'string')
  const dialed = rows.filter((m) => m.dial === true)
  return {
    hosts: accountDialHosts(rows, linked),
    unlinked: linkedMachines(dialed, (machineId) => !linked(machineId)),
    here: dialed.some((m) => m.local),
  }
}

/** A dial on a computer this one never linked: a card cannot be sealed for it, so it rings nothing. The person is told
 *  which, and how to link it, when no dial here or linked can take a card (#5597, the PO: the one-time link is the
 *  Desktop's first open of that computer). Null otherwise. */
export function notLinkedLine(dials: AccountDials): string | null {
  if (dials.here || dials.hosts.length > 0 || dials.unlinked.length === 0) return null
  const one = dials.unlinked.length === 1
  return `no dial: ${dials.unlinked.map((m) => m.name).join(', ')} ${one ? 'is' : 'are'} not linked to this computer; `
    + `open ${one ? 'it' : 'them'} once from the Desktop`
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
