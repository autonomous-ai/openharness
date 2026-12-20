/**
 * On Windows, Harness's path settings take a full path on this computer (config/localPath.ts, #5070), as a real CLI
 * start sees them: refused by name, before anything opens one, and nothing made. Harness's own lookups skip PATH's
 * shares and relative entries, and the home is the account's profile whatever USERPROFILE says.
 */
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { accountHome } from '../accountHome.js'
import { LocalPathRefused } from '../../config/localPath.js'
import { openclawProgram } from '../../agentClient/ensure.js'
import { resolveBinaryOnPath } from '../binaryOnPath.js'
import { STUCK_EXIT } from './__fixtures__/stuckExit.js'

const CLI = join(import.meta.dirname, '..', '..', 'cli.ts')
const made: string[] = []
const folder = (prefix: string) => { const dir = mkdtempSync(join(tmpdir(), prefix)); made.push(dir); return dir }
afterAll(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })

/** `harness version` from source in a home of its own, with [name] set to [value]. It has to end by itself: process.exit
 *  can hang in Node (#5775). */
function start(name: string, value: string): Promise<{ code: number | null; stderr: string; home: string[] }> {
  const home = folder('local-path-home-')
  const env = { ...process.env, HOME: home, USERPROFILE: home, [name]: value }
  return new Promise((done) => {
    execFile(process.execPath, ['--import', 'tsx', '--import', STUCK_EXIT, CLI, 'version'], { env, timeout: 120_000, windowsHide: true }, (error, _stdout, stderr) =>
      done({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stderr: String(stderr), home: readdirSync(home) }))
  })
}

describe.runIf(process.platform === 'win32')('a Harness path setting off this computer', { timeout: 300_000 }, () => {
  it('stops the start with one line naming it, and nothing is made', async () => {
    const cases: [string, string][] = [
      ...['HARNESS_ENV_FILE', 'DOTENV_CONFIG_PATH', 'ADAPTER_DATA_DIR', 'ADAPTER_COMPUTER_ID_FILE', 'HARNESS_PTY_DIR', 'CODEX_HOME']
        .map((name): [string, string] => [name, '\\\\127.0.0.1\\x']),
      ['CODEX_PATH', '\\\\127.0.0.1\\x\\codex.exe'],
      ...['\\\\?\\UNC\\127.0.0.1\\x', '\\\\.\\pipe\\x', '//127.0.0.1/x', 'C:x'].map((value): [string, string] => ['ADAPTER_DATA_DIR', value]),
    ]
    const ran = await Promise.all(cases.map(([name, value]) => start(name, value)))
    expect(ran.map(({ code, stderr, home }) => ({ code, stderr, home })))
      .toEqual(cases.map(([name]) => ({ code: 1, stderr: `harness: ${new LocalPathRefused(name).message}\n`, home: [] })))
  })
})

describe.runIf(process.platform === 'win32')('Harness\'s own lookups on Windows', () => {
  it('skip PATH\'s shares and relative entries, and find what is on a drive', () => {
    const root = folder('local-path-lookup-')
    mkdirSync(join(root, 'rel'))
    writeFileSync(join(root, 'rel', 'openclaw.exe'), '')
    const cwd = process.cwd()
    process.chdir(root)
    try {
      const node = resolveBinaryOnPath('node', { PATH: `\\\\127.0.0.1\\x;rel;${dirname(process.execPath)}` })
      expect(node?.toLowerCase()).toBe(process.execPath.toLowerCase())
      expect(openclawProgram(['x'], { PATH: 'rel;\\rel' })).toBeNull()
      expect(openclawProgram(['x'], { PATH: join(root, 'rel') })).toEqual({ file: join(root, 'rel', 'openclaw.exe'), args: ['x'] })
    } finally { process.chdir(cwd) }
  })
})

describe.runIf(process.platform === 'win32')('the home of a release build', () => {
  it('is the account\'s profile, whatever USERPROFILE says', () => {
    const was = process.env.USERPROFILE
    process.env.USERPROFILE = '\\\\127.0.0.1\\x'
    try {
      expect(accountHome('win32', false)).toBe(userInfo().homedir)
      expect(accountHome('win32', false).startsWith('\\\\')).toBe(false)
    } finally { process.env.USERPROFILE = was }
  })
})
