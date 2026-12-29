import { env } from '../config/env.js'
import { onHarnessOs } from './harnessDefaults.js'
import { within } from './pathContainment.js'
import { nodeMigration, nodePin, type NodeMigration } from './nodeMigration.js'
import { MINIMUM_NODE_MAJOR, compareNodeVersions } from './nodeRuntime.js'

/** The daemon's Node as `/api/status` reports it: `migration` is why it is below the pin or the minimum, null when
 *  nothing held it back; `pin` whether it is on the pin the updater last saw ('on', above it included) or behind it,
 *  null before the updater has seen one. No version of the pin: the counts send this word alone. */
export type NodeStatus = { version: string; managed: boolean; migration: NodeMigration | null; pin: 'on' | 'behind' | null }

const WHY: Record<NodeMigration, string> = {
  'no-manifest-entry': 'no newer Node for this computer yet',
  'manifest-unreachable': 'could not reach the update server',
  'download-failed': 'the download failed',
  'does-not-run': 'the new Node did not start here',
  unmanaged: 'this Harness runs on a Node it does not manage; install Node 24',
  'rolled-back': 'the new Node did not come up; back on the one before',
  'cannot-switch': 'this Harness cannot switch Node here yet',
}

export function nodeStatus(of: { version: string; execPath: string; runtimeDir: string; cliDir: string } = {
  version: process.version, execPath: process.execPath, runtimeDir: env.ADAPTER_RUNTIME_DIR, cliDir: env.ADAPTER_CLI_DIR,
}): NodeStatus {
  // A record outlives its cause (install.sh can move the Node on after an update recorded why it did not): it is a
  // reason only while the daemon is still below the pin the updater saw, or below the minimum.
  const pin = nodePin(of.cliDir)
  const behind = pin !== null && compareNodeVersions(of.version, pin) < 0
  const below = Number(of.version.replace(/^v/, '').split('.')[0]) < MINIMUM_NODE_MAJOR
  return {
    version: of.version, managed: within(of.runtimeDir, of.execPath), migration: below || behind ? nodeMigration(of.cliDir) : null,
    pin: pin === null ? null : behind ? 'behind' : 'on',
  }
}

/** The `node` of a status body; null from a daemon too old to send it, so nothing is shown for it. */
export function readNodeStatus(body: Record<string, unknown>): NodeStatus | null {
  const node = body.node as { version?: unknown; managed?: unknown; migration?: unknown; pin?: unknown } | undefined
  if (typeof node?.version !== 'string') return null
  const migration = typeof node.migration === 'string' && node.migration in WHY ? node.migration as NodeMigration : null
  return { version: node.version, managed: node.managed === true, migration, pin: node.pin === 'on' || node.pin === 'behind' ? node.pin : null }
}

/** The `node` row of `harness status`. On Harness OS the daemon runs on the system's Node, which comes with an OS update. */
export function nodeRow(node: NodeStatus, harnessOs: boolean = onHarnessOs()): string {
  if (!node.migration) return node.version
  const why = node.migration === 'unmanaged' && harnessOs ? 'this Harness runs on the Node of Harness OS; update Harness OS' : WHY[node.migration]
  return `${node.version} (stays on ${node.version.replace(/^v/, '').split('.')[0]}: ${why})`
}
