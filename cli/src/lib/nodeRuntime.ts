import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

import { env } from '../config/env.js'

/**
 * The Node interpreter to bake into anything that runs LATER, in a process we do not launch — engine
 * hook command lines above all. Such a command cannot say `node`: a hook fires in a shell whose PATH
 * belongs to the engine (an app started from Finder inherits launchd's bare
 * `/usr/bin:/bin:/usr/sbin:/sbin`), and since the product moved to a private runtime, a machine with
 * no `node` on PATH at all is the normal case rather than the broken one.
 *
 * The managed runtime is preferred over [process.execPath], and the ordering is the whole point:
 * `execPath` is whatever interpreter THIS daemon happened to be launched with, which goes stale the
 * moment a new runtime is provisioned under a long-running daemon, whereas `current-node` is rewritten
 * by both installers and by Desktop Harness every time they lay one down. Reading it here means the
 * next `harness start` emits hooks pointing at the CURRENT runtime even while this process is still
 * running on the previous one — so a Node upgrade repairs the hooks by itself, not just a CLI upgrade.
 *
 * `execPath` remains the answer for a dev checkout or any machine with no managed runtime, and for a
 * `current-node` that has gone bad: a hook naming an interpreter that cannot run is strictly worse
 * than one naming the interpreter we are demonstrably running on.
 */
export function managedNodePath(): string {
  return currentNode(false) ?? process.execPath
}

/**
 * The managed Node `current-node` names, only where an install put it: its real path is inside the runtime folder's
 * too, so a link or junction on the way that leads out of it is no install. Both sides real paths, as
 * lib/windows/installLayout.ts currentCli compares them: the runtime folder may itself be reached through a link (a
 * home, or macOS's /var). The path as named. Null otherwise, and where either cannot be resolved; never
 * [process.execPath]: an allow rule names only a file the install wrote (engines/kit/hookSettings.ts installedFiles).
 */
export function installedNodePath(): string | null {
  return currentNode(true)
}

/**
 * The one reader of `current-node`: the executable file it names in the runtime folder, its path resolved before that
 * is checked, and with [real] its real path in the folder's too. Without it a Node reached through a link there is the
 * one that runs, as named: what the daemon, its service and its hooks have always run (e2e/cli.e2e.ts).
 */
function currentNode(real: boolean): string | null {
  const runtime = resolve(env.ADAPTER_RUNTIME_DIR)
  try {
    const node = resolve(runtime, readFileSync(join(runtime, 'current-node'), 'utf-8').trim())
    if (!node.startsWith(runtime + sep) || !statSync(node).isFile()) return null
    if (real && !realpathSync(node).startsWith(realpathSync(runtime) + sep)) return null
    accessSync(node, constants.X_OK)
    return node
  } catch {
    return null
  }
}

/** The lowest Node major the CLI and daemon run on. OpenClaw's install recipe needs 24, run with the Node Harness ships. */
export const MINIMUM_NODE_MAJOR = 24

const RUNTIME_FOLDER = /^node-v(\d+\.\d+\.\d+)-[^/\\]+$/

/**
 * The version of a managed Node, read from the folder it was unpacked into (`node-v<major>.<minor>.<patch>-<key>`),
 * so asking costs no exec. The binary is `bin/node`, `node.exe` on Windows, or a process's name link under
 * `libexec/harnessd/` (../harnessd/processName.ts). Null for anything else: a Node the product did not lay down.
 */
export function nodeVersionOf(binaryPath: string): string | null {
  const parts = binaryPath.split(/[/\\]/)
  const at = parts.findLastIndex((part) => RUNTIME_FOLDER.test(part))
  if (at < 0) return null
  const inside = parts.slice(at + 1).join('/')
  if (inside !== 'bin/node' && inside !== 'node.exe' && !/^libexec\/harnessd\/[^/]+$/.test(inside)) return null
  return RUNTIME_FOLDER.exec(parts[at])![1]
}

/** The major of a managed Node ([nodeVersionOf]); null for a Node the product did not lay down. */
export function nodeMajorOf(binaryPath: string): number | null {
  const version = nodeVersionOf(binaryPath)
  return version === null ? null : Number(version.split('.')[0])
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/

/**
 * [a] against [b], `v` or not: negative below, 0 the same, positive above. Part by part as numbers, so 24.10.0 is
 * above 24.9.9, which a string comparison gets wrong. A version that is not three numbers is below every one that is:
 * a manifest's odd version is never moved to.
 */
export function compareNodeVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((version) => VERSION.exec(version)?.slice(1).map(Number) ?? [-1, -1, -1])
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}
