/**
 * On Windows, Harness's path settings take a full path on this computer (config/localPath.ts, #5070), as a real CLI
 * start sees them: refused by name, before anything opens one, and nothing made. Harness's own lookups skip PATH's
 * shares and relative entries, and the home is the account's profile whatever USERPROFILE says. A hook's long path,
 * `\\?\C:\…`, made plain (`plainPath`, #6111) names the same file on NTFS, and each form it keeps would name another.
 */
import { execFile, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { accountHome } from '../accountHome.js'
import { LocalPathRefused, plainPath } from '../../config/localPath.js'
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

describe.runIf(process.platform === 'win32')('a hook\'s long path on NTFS', () => {
  // `x.` and `NUL` can be made and removed only through `\\?\`, which Windows takes as written.
  let root = ''
  const long = (path: string): string => `\\\\?\\${path}`
  beforeAll(() => { root = realpathSync.native(mkdtempSync(join(tmpdir(), 'plain-path-'))) })
  afterAll(() => { if (root) rmSync(long(root), { recursive: true, force: true }) })
  const put = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  /** What [path] names to a Windows program, cmd's `type`: Node puts `\\?\` before a full path itself, so it never shows
   *  what Windows makes of a plain one. */
  const typed = (path: string): { status: number | null; text: string } => {
    const ran = spawnSync('cmd.exe', ['/d', '/c', 'type "%TYPED%"'], {
      env: { ...process.env, TYPED: path }, encoding: 'utf8', timeout: 30_000, windowsHide: true, windowsVerbatimArguments: true })
    return { status: ran.status, text: ran.stdout }
  }

  it('makes each long path plain, and the two name one file, past 260 characters too', () => {
    const short = join(root, 'a', 't.jsonl'), deep = join(root, 'l'.repeat(120), 'm'.repeat(120), 't.jsonl')
    expect(deep.length).toBeGreaterThan(300)
    put(long(short), 'short')
    put(long(deep), 'deep')
    for (const path of [short, deep]) {
      expect(plainPath(long(path), 'win32')).toBe(path)
      expect(statSync(path, { bigint: true }).ino).toBe(statSync(long(path), { bigint: true }).ino)
    }
    // A Windows program reads the short one by either spelling: what it makes of the kept forms below is Windows' own.
    expect([typed(short), typed(long(short))]).toEqual([{ status: 0, text: 'short' }, { status: 0, text: 'short' }])
  })

  it.each([
    ['a part ending in a dot', 'x.\\t.jsonl', 'x\\t.jsonl'],
    ['a name ending in a dot', 'y\\t.jsonl.', 'y\\t.jsonl'],
    ['a name ending in a space', 'z\\t.jsonl ', 'z\\t.jsonl'],
  ])('keeps %s as written: made plain, it names another file', (_, kept, other) => {
    put(long(join(root, kept)), 'kept')
    put(long(join(root, other)), 'other')
    expect(plainPath(long(join(root, kept)), 'win32')).toBe(long(join(root, kept)))
    expect(typed(long(join(root, kept)))).toEqual({ status: 0, text: 'kept' })
    expect(typed(`${root}\\${kept}`)).toEqual({ status: 0, text: 'other' })
  })

  it('keeps `..` as written: made plain, it names the file it climbs to, which the long path does not', () => {
    put(long(join(root, 'b', 't.jsonl')), 'b')
    mkdirSync(long(join(root, 'c')), { recursive: true })
    const climbs = `${root}\\c\\..\\b\\t.jsonl`
    expect(plainPath(long(climbs), 'win32')).toBe(long(climbs))
    expect(typed(climbs)).toEqual({ status: 0, text: 'b' })
    expect(typed(long(climbs)).status).not.toBe(0)
  })

  it('keeps a device name as written: made plain, it names the device', () => {
    const device = `${root}\\NUL`
    writeFileSync(long(device), 'regular')
    expect(plainPath(long(device), 'win32')).toBe(long(device))
    expect(readFileSync(long(device), 'utf8')).toBe('regular')
    expect(typed(long(device))).toEqual({ status: 0, text: 'regular' })
    expect(typed(device)).toEqual({ status: 0, text: '' })
  })
})
