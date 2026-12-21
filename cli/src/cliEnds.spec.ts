import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, expect, it } from 'vitest'
import { agentsHelp } from './agentClient/help.js'
import { STUCK_EXIT } from './lib/windows/__fixtures__/stuckExit.js'

const ENTRY = fileURLToPath(new URL('./entry.ts', import.meta.url))
const LOADER = fileURLToPath(new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url))
/** What Node and the loader need on Windows to find its temporary folder; nothing on a Mac or Linux. */
const WINDOWS_ENV = Object.fromEntries(['TEMP', 'TMP', 'SystemRoot'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
const homes: string[] = []
afterAll(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

/**
 * `harness <args>` from the sources, in a throwaway home, with an environment built from scratch: no agent variable of
 * the runner's reaches helpFor, and no real ~/.harness or daemon is touched. `stuck`: process.exit never returns.
 */
function harness(args: string[], stuck: boolean, input?: string): { status: number | null; stdout: string; stderr: string } {
  const home = mkdtempSync(join(tmpdir(), 'cli-ends-')); homes.push(home)
  const run = spawnSync(process.execPath, ['--import', LOADER, ...(stuck ? ['--import', STUCK_EXIT] : []), ENTRY, ...args], {
    input, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', windowsHide: true,
    env: {
      ...WINDOWS_ENV, PATH: process.env.PATH, HOME: home, USERPROFILE: home,
      ADAPTER_DATA_DIR: join(home, 'data'), HARNESS_AUTH_DIR: join(home, 'auth'),
    },
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

// process.exit can hang for good (nodejs/node#54918, #5784): these commands end by themselves, with the same words and
// code as process.exit gave them, so they end under a process.exit that never returns.
it.each([['version'], ['version', '--json'], ['--version'], ['-v'], ['--help'], ['-h'], ['help'], [],
  ['help', 'agents'], ['nope'], ['auth', 'nope']])('harness %j ends by itself, as it ended with process.exit', (...args) => {
  const stuck = harness(args, true)
  expect(stuck).toEqual(harness(args, false))
  expect(stuck.status).toBe(['nope', 'auth'].includes(args[0] ?? '') ? 1 : 0)
}, 90_000)

it('says the same words', () => {
  expect(harness(['help', 'agents'], true).stdout).toBe(`${agentsHelp()}\n`)
  expect(harness(['version'], true).stdout).toBe(`${JSON.parse(harness(['version', '--json'], true).stdout).version}\n`)
  const unknown = harness(['nope'], true)
  expect(unknown.stderr).toBe('Unknown command: nope\n')
  // No agent's variable reaches it, so the usage opens with the one line for agents (agentClient/help.ts helpFor).
  expect(unknown.stdout).toMatch(/^An agent\? Run: harness help agents\nharness v\S+ — connect this computer/)
}, 150_000)
