/**
 * A copy of this Node laid out as a managed Node under a test's runtime folder, and whether such a copy runs at all.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, constants, copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { refuseRosettaNode } from '../../src/testing/placeNode.js'

/** This Node, copied to [to] and made executable. */
export function copyNode(to: string): void {
  copyFileSync(process.execPath, to, constants.COPYFILE_FICLONE)
  chmodSync(to, 0o755)
}

/**
 * Whether a copy of this Node runs by itself. The official builds are one file, as the managed Node is; a Node built
 * against a shared libnode (Homebrew's, some distributions') is not, and its copy dies at start for want of it. Never on
 * Windows, whose managed Node is laid out otherwise (`node.exe` at the archive's root).
 */
export function nodeCopyRuns(): boolean {
  if (process.platform === 'win32') return false
  // Outside the try: under Rosetta this copy takes about 15 s to start against its 20 s, and each of the master's links
  // of the managed copy as long again (testing/placeNode.ts). A skip or a timeout would not name the Node.
  refuseRosettaNode()
  const dir = mkdtempSync(join(tmpdir(), 'harnessd-node-copy-'))
  try {
    copyNode(join(dir, 'node'))
    execFileSync(join(dir, 'node'), ['-e', ''], { stdio: 'ignore', timeout: 20_000 })
    return true
  } catch { return false } finally { rmSync(dir, { recursive: true, force: true }) }
}
