/**
 * Every script that starts a daemon gives it a throwaway home through `stackDaemonEnv` (./stackDaemonEnv.ts). Three
 * stack scripts started theirs with `{ ...process.env, … }`: the daemon, its tmux server's panes and `dsh install` took
 * the developer's HOME and every place their shell names, and the daemon's search indexed their sessions (#5022).
 * box-claim-e2e.ts did the same through `harness start`, which runs the daemon with the CLI's environment.
 *
 * This reads each file as text: one that starts a daemon (`'__run'`, or the CLI's `start` or `restart`) must call
 * `stackDaemonEnv(`, or be listed below with why its daemon has no home of the developer's. Its limit: a file that
 * calls the helper for one daemon and starts another with the developer's environment passes; review catches that.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sourceFiles } from './sourceFiles.js'

/** The scripts whose daemon is isolated another way, each with why. */
const ALLOWED: { file: string; why: string }[] = [
  { file: 'check-lean-bundle.mjs', why: 'a release check: its environment is PATH and a throwaway HOME and data folder, and its core refuses to run with no master' },
  { file: 'check-connection-environment.mjs', why: 'a packaged smoke test: its environment is built from nothing, HOME its own root, PATH its stub tmux, Node and the system\'s' },
]

const SCRIPTS = join(import.meta.dirname, '..', '..', 'scripts')
const SCANNED = /\.(?:ts|mts|cts|js|mjs|cjs)$/
const STARTS_DAEMON = [
  /(['"])__run\1/,
  // The CLI's `start` or `restart` alone (`harness(box, ['start'])`), or after the CLI's file (`'src/cli.ts', 'start'`).
  /\[\s*(['"])(?:re)?start\1\s*\]/,
  /\bcli(?:\.[cm]?[jt]s)?['"]?\s*,\s*(['"])(?:re)?start\1/,
]
const HELPER = /\bstackDaemonEnv\(/

/** Each script that starts a daemon, and whether it calls the helper. */
function daemonScripts(): { file: string; helper: boolean }[] {
  return sourceFiles(SCRIPTS).filter((file) => SCANNED.test(file)).flatMap((file) => {
    const source = readFileSync(join(SCRIPTS, file), 'utf8')
    return STARTS_DAEMON.some((pattern) => pattern.test(source)) ? [{ file, helper: HELPER.test(source) }] : []
  })
}

describe('the scripts that start a daemon', () => {
  const scripts = daemonScripts()

  it('give it a throwaway home through stackDaemonEnv', () => {
    const bare = scripts.filter(({ file, helper }) => !helper && !ALLOWED.some((entry) => entry.file === file)).map(({ file }) => file)
    expect(bare, `Build the daemon's environment with stackDaemonEnv (src/testing/stackDaemonEnv.ts):\n${bare.join('\n')}`).toEqual([])
  })

  it('every allowlist entry still starts a daemon without the helper', () => {
    const stale = ALLOWED.filter((entry) => !scripts.some(({ file, helper }) => file === entry.file && !helper)).map(({ file }) => file)
    expect(stale).toEqual([])
  })
})
