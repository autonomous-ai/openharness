/** Chief's own program, there before a story begins: fetched from npm once for this computer, checked as Chief checks it, and
 *  linked into each made-up home. Without it each story would fetch 160 MB, and hear nothing until that is done. */
import { linkSync, mkdirSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { ensureEngine, localPackage } from '../../src/chief/engine.js'
import { chiefFolder } from '../../src/chief/folder.js'
import type { IsolatedDaemon } from './daemon.js'

const FETCH_MS = 10 * 60_000

export async function giveProgram(daemon: IsolatedDaemon, machineId: string): Promise<void> {
  const pkg = await localPackage(), kept = join(tmpdir(), `chief-program-${userInfo().uid}`)
  mkdirSync(kept, { recursive: true, mode: 0o700 })
  const file = await ensureEngine(kept, pkg, { signal: AbortSignal.timeout(FETCH_MS) })
  const folder = join(chiefFolder(machineId, daemon.dataDir)!, 'engine', pkg.version)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  linkSync(file, join(folder, pkg.binary))
}
