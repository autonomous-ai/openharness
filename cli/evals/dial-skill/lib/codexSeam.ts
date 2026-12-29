import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import type { Stub } from './codex.js'
import type { Proc } from './codexOthers.js'

/** What a test puts in place of the real thing in the runner's own process, so that a run that holds a (dummy) login can
 *  be driven on a stub. A preload on the process's own command line sets it (testing/codexPreload.ts); no flag and no
 *  environment variable does, and codex-scan.spec.ts fails on any file outside testing/ that sets it. */
export interface Seam {
  stub: Stub | null
  /** The process list. */
  table: (() => Proc[]) | null
  /** How long another Codex is waited for. */
  waitMs: number | null
}

export const seam: Seam = { stub: null, table: null, waitMs: null }

const UNSET = { ...seam }
const PRELOAD = pathToFileURL(join(import.meta.dirname, '..', 'testing', 'codexPreload.ts')).href

/** Whether this process was started with the preload on its own command line: what the environment asks Node for is not in
 *  execArgv. */
export function preloaded(): boolean {
  return process.execArgv.includes(PRELOAD)
}

/** Why no pass with a login may start in this process, or null. */
export function seamFault(): string | null {
  return isDeepStrictEqual(seam, UNSET) || preloaded() ? null : 'the test seam is set: no pass with a login'
}
