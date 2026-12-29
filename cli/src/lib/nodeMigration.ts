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

/** `pin`: the manifest's Node version the updater last saw. A record from before it has none, and reads as before.
 *  `tried` and `tries`: the Node rollbacks last moved the daemon off, and how many times; kept when the reason goes. */
type Recorded = { reason?: unknown; node?: unknown; pin?: unknown; tried?: unknown; tries?: unknown }
type Parts = { reason: NodeMigration | null; node: string | null; pin: string | null; tried: string | null; tries: number }

/** A rollback cannot tell whether the build or the Node failed: a Node is tried this many times, then held until the
 *  manifest offers another (lib/selfUpdate.ts `startSelfUpdater`). */
export const NODE_TRIES = 2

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
/** Rollbacks off [node]: a record from before the count names a rolled-back Node, once. */
function triesOf(record: Recorded | null, node: string): number {
  if (record?.tried === node && Number.isInteger(record.tries)) return record.tries as number
  return record?.tried === undefined && record?.node === node && record.reason === 'rolled-back' ? 1 : 0
}
/** What [record] says, with the count read as [triesOf] reads it. */
function partsOf(record: Recorded | null): Parts {
  const node = nodeOf(record)
  const tried = typeof record?.tried === 'string' ? record.tried : record?.reason === 'rolled-back' ? node : null
  return { reason: reasonOf(record), node, pin: pinOf(record), tried, tries: tried === null ? 0 : triesOf(record, tried) }
}

/** How many rollbacks moved the daemon off [node] here; 0 for any Node but the one they last did. */
export function nodeTries(dir: string, node: string): number {
  return triesOf(readRecord(dir), node)
}

/** A record that cannot be read throws rather than lose the Node or the pin it names (StateFileUnreadable). */
const recorded = (file: string): Recorded | null => requireState(file, jsonObject, 'cache')

/** Whole or not at all: a half-written record would read as nothing recorded. Removed when there is nothing in it. */
function writeRecord(file: string, { reason, node, pin, tried, tries }: Parts): void {
  if (reason === null && pin === null && tried === null) { rmSync(file, { force: true }); return }
  atomicWriteFile(file, `${JSON.stringify({ ...(reason ? { reason } : {}), at: Date.now(), ...(node ? { node } : {}), ...(pin ? { pin } : {}),
    ...(tried ? { tried, tries } : {}) })}\n`, 'cache')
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
 * not forget that the Node it offers already failed here. With null the Node that failed goes. The pin stays, and so
 * does the count of rollbacks ([nodeTries]): a core starts on the new Node while its build is still on probation.
 */
export function recordNodeMigration(dir: string, reason: NodeMigration | null, failed?: string | null): void {
  const file = join(dir, NODE_MIGRATION_FILE)
  recording(() => {
    const before = partsOf(recorded(file))
    const node = reason === null ? null : failed === undefined ? before.node : failed
    // A rollback counts against the Node it moved the daemon off. A Node the build did not run on has no count, so the
    // updater holds it whatever reason is recorded after it; nothing else touches the count.
    const counted = reason === 'rolled-back' && typeof failed === 'string'
    const uncounted = reason === 'does-not-run' && typeof failed === 'string' && before.tried === failed
    writeRecord(file, { ...before, reason, node,
      ...(counted ? { tried: failed, tries: (before.tried === failed ? before.tries : 0) + 1 } : uncounted ? { tried: null, tries: 0 } : {}) })
  })
}

/** Record the Node version the runtime manifest pins, as the updater read it, for every outcome: the reason and the
 *  Node that failed stay as they are. */
export function recordNodePin(dir: string, pin: string): void {
  const file = join(dir, NODE_MIGRATION_FILE)
  recording(() => {
    const before = partsOf(recorded(file))
    if (before.pin === pin) return
    writeRecord(file, { ...before, pin })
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
