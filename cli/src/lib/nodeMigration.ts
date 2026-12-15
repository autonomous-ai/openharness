import { rmSync } from 'node:fs'
import { join } from 'node:path'

import { errorKind } from './log.js'
import { MINIMUM_NODE_MAJOR, compareNodeVersions } from './nodeRuntime.js'
import type { NodeMigrationReason } from './runtimeInstall.js'
import { atomicWriteFile, jsonObject, readState, requireState } from './secureState.js'

// Read and cleared by the daemon's core (`/api/status`, its start), so this file loads nothing the core may not
// (architecture.spec.ts); selfUpdate.ts and the master write it.
export const NODE_MIGRATION_FILE = 'node-migration.json'

/** Why the daemon is not on the Node the runtime manifest pins, or on the minimum: what lib/runtimeInstall.ts
 *  `ensureNodeFollowsPin` said, that the update that moved it there was rolled back, or that this Harness could not
 *  switch to it (current-node could not be written, or a master that cannot re-execute: masterProcess.ts). */
export type NodeMigration = NodeMigrationReason | 'rolled-back' | 'cannot-switch'
const NODE_MIGRATIONS: readonly NodeMigration[] = ['no-manifest-entry', 'manifest-unreachable', 'download-failed', 'does-not-run', 'unmanaged', 'rolled-back', 'cannot-switch']

/** `pin`: the manifest's Node version the updater last saw. A record from before it has none, and reads as before. */
type Recorded = { reason?: unknown; node?: unknown; pin?: unknown }

/** Null when there is none; one that cannot be read is set aside, so the next record does not write over it. */
function readRecord(dir: string): Recorded | null {
  const read = readState(join(dir, NODE_MIGRATION_FILE), 'cache', jsonObject)
  return read.state === 'ok' ? read.value : null
}

/** Why the daemon is not on the pinned Node, as last recorded; null when nothing held it back. What `harness status`
 *  says of the daemon's Node while that Node is below the pin or the minimum (lib/nodeStatus.ts). */
export function nodeMigration(dir: string): NodeMigration | null {
  return reasonOf(readRecord(dir))
}

/** The managed Node that did not hold up here (a rollback moved the daemon off it, or the build or the master did not
 *  run on it); the updater does not move to it again (lib/selfUpdate.ts `startSelfUpdater`). Null when none did. */
export function failedNode(dir: string): string | null {
  return nodeOf(readRecord(dir))
}

/** The Node version the runtime manifest pinned when the updater last read it, whatever came of it; null before it
 *  has read one. What `harness status` and the counts compare the daemon's Node with (lib/nodeStatus.ts). */
export function nodePin(dir: string): string | null {
  return pinOf(readRecord(dir))
}

const reasonOf = (record: Recorded | null): NodeMigration | null =>
  NODE_MIGRATIONS.includes(record?.reason as NodeMigration) ? record!.reason as NodeMigration : null
const nodeOf = (record: Recorded | null): string | null => typeof record?.node === 'string' ? record.node : null
const pinOf = (record: Recorded | null): string | null => typeof record?.pin === 'string' ? record.pin : null

/** A record that cannot be read throws rather than lose the Node or the pin it names (StateFileUnreadable). */
const recorded = (file: string): Recorded | null => requireState(file, jsonObject, 'cache')

/** Whole or not at all: a half-written record would read as nothing recorded. Removed when there is nothing in it. */
function writeRecord(file: string, reason: NodeMigration | null, node: string | null, pin: string | null): void {
  if (reason === null && pin === null) { rmSync(file, { force: true }); return }
  atomicWriteFile(file, `${JSON.stringify({ ...(reason ? { reason } : {}), at: Date.now(), ...(node ? { node } : {}), ...(pin ? { pin } : {}) })}\n`, 'cache')
}

/** A full disk costs `harness status` the reason, never the update. */
function recording(write: () => void): void {
  try { write() } catch (error) {
    console.error(`[update] could not record why the daemon's Node stays as it is (${errorKind(error)})`)
  }
}

/**
 * Record why the daemon is not on the pinned Node, or, with null, that nothing holds it back. [failed] names the Node
 * that caused it; left out, the one recorded before stays: a later update that could not even read the manifest must
 * not forget that the Node it offers already failed here. With null the Node that failed goes. The pin stays.
 */
export function recordNodeMigration(dir: string, reason: NodeMigration | null, failed?: string | null): void {
  const file = join(dir, NODE_MIGRATION_FILE)
  recording(() => {
    const before = recorded(file)
    writeRecord(file, reason, reason === null ? null : failed === undefined ? nodeOf(before) : failed, pinOf(before))
  })
}

/** Record the Node version the runtime manifest pins, as the updater read it, for every outcome: the reason and the
 *  Node that failed stay as they are. */
export function recordNodePin(dir: string, pin: string): void {
  const file = join(dir, NODE_MIGRATION_FILE)
  recording(() => {
    const before = recorded(file)
    if (pinOf(before) === pin) return
    writeRecord(file, reasonOf(before), nodeOf(before), pin)
  })
}

/**
 * A core that runs on the pinned Node, or on the minimum when no pin was recorded, has nothing held back: what an
 * earlier update recorded no longer applies, and only the pin stays. A core below the pin keeps it all: a rollback
 * from one Node 24 to another leaves the core on 24, and the Node that failed must not be tried again.
 */
export function settleNodeMigration(dir: string, running: string = process.versions.node): void {
  const record = readRecord(dir)
  if (record?.reason === undefined && record?.node === undefined) return
  const pin = pinOf(record)
  if (Number(running.split('.')[0]) < MINIMUM_NODE_MAJOR || (pin !== null && compareNodeVersions(running, pin) < 0)) return
  recordNodeMigration(dir, null)
}
