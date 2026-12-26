/**
 * The lister's second Claude Code source (#5640): the binary of one fixed npm platform package, fetched into the run's
 * own folder. A fake `run` stands in for npm, tar and git, so nothing here reaches the network.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchClaudeBinary, main, type Run } from '../../../scripts/list-waiting-screens.js'
import { CLAUDE_SCREENS } from './claude.js'
import { claudeBinarySources } from './claudeWaitLines.js'
import { snapshotFile } from './snapshot.js'
import { rewordedScreens } from './verify.js'

type Call = { command: string; args: readonly string[]; timeoutMs: number }

const PACKAGE = '@anthropic-ai/claude-code-linux-x64@2.1.351'
const PACKED = '[{"filename":"p.tgz","integrity":"sha512-abc"}]'
const WAIT = '\0Teammate setup needs your input\0'

const folders: string[] = []
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lister-spec-'))
  folders.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

/** A fake npm and tar that record their calls; `tar` writes what the unpacked package leaves. */
function fake(dir: string, npm: () => string, tar: (binary: string) => void): { run: Run; calls: Call[] } {
  const calls: Call[] = []
  const run: Run = (command, args, timeoutMs) => {
    calls.push({ command, args, timeoutMs })
    if (command === 'npm') return npm()
    if (command === 'tar') {
      tar(join(dir, 'package', 'claude'))
      return ''
    }
    throw new Error(`unexpected ${command}`)
  }
  return { run, calls }
}

const writeBinary = (bytes: string) => (binary: string) => {
  mkdirSync(join(binary, '..'), { recursive: true })
  writeFileSync(binary, bytes)
}

describe('fetchClaudeBinary', () => {
  it('fetches the fixed Linux x64 package of the version and unpacks only its binary (#5640)', () => {
    const dir = folder()
    const { run, calls } = fake(dir, () => PACKED, writeBinary(WAIT))
    const { ref, file } = fetchClaudeBinary('2.1.351', dir, run)
    expect(calls).toEqual([
      {
        command: 'npm',
        args: ['pack', PACKAGE, '--json', '--ignore-scripts', '--pack-destination', dir, '--cache', join(dir, 'npm-cache')],
        timeoutMs: 600_000,
      },
      { command: 'tar', args: ['-xzf', join(dir, 'p.tgz'), '-C', dir, 'package/claude'], timeoutMs: 120_000 },
    ])
    expect(ref).toBe(`${PACKAGE} sha512-abc`)
    expect(file).toBe(join(dir, 'package', 'claude'))
    expect(claudeBinarySources(readFileSync(file), '2.1.351').map((source) => source.id)).toEqual(['need:214286fc'])
  })

  const failures: ReadonlyArray<[what: string, npm: () => string, tar: (binary: string) => void, step: RegExp]> = [
    ['npm throws', () => { throw new Error('spawnSync npm ETIMEDOUT') }, writeBinary(WAIT), /^npm pack: .*ETIMEDOUT/],
    ["npm's answer is not JSON", () => 'npm notice', writeBinary(WAIT), /^npm pack: /],
    ["npm's JSON names no tarball", () => '[]', writeBinary(WAIT), /^npm pack: /],
    ["npm's JSON names no integrity", () => '[{"filename":"p.tgz"}]', writeBinary(WAIT), /^npm pack: /],
    ["npm's tarball name holds a path", () => '[{"filename":"../p.tgz","integrity":"sha512-abc"}]', writeBinary(WAIT), /^npm pack: /],
    ['tar throws', () => PACKED, () => { throw new Error('Not found in archive') }, /^tar: .*Not found in archive/],
    ['tar leaves no package/claude', () => PACKED, () => {}, /^package\/claude: /],
    ['package/claude is a symlink', () => PACKED, (binary) => {
      mkdirSync(join(binary, '..'), { recursive: true })
      writeFileSync(`${binary}-target`, WAIT)
      symlinkSync(`${binary}-target`, binary)
    }, /^package\/claude: not a regular file/],
    ['package/claude is a folder', () => PACKED, (binary) => mkdirSync(binary, { recursive: true }), /^package\/claude: not a regular file/],
    ['package/claude is larger than maxBytes', () => PACKED, writeBinary(WAIT), /^package\/claude: \d+ bytes, over 8/],
  ]

  it.each(failures)('throws naming its step when %s (#5640)', (_what, npm, tar, step) => {
    const dir = folder()
    const { run } = fake(dir, npm, tar)
    expect(() => fetchClaudeBinary('2.1.351', dir, run, 8)).toThrow(step)
  })
})

it('finds a screen\'s words in one byte a letter or two, at any offset (#6250)', () => {
  const screens = CLAUDE_SCREENS.filter((screen) => screen.id === 'trust')
  const words = 'Yes, I trust this folder'
  for (const lead of ['', 'x', 'xx', 'xxx']) {
    expect(rewordedScreens(screens, Buffer.concat([Buffer.from(lead), Buffer.from(words, 'utf16le')]))).toEqual([])
    expect(rewordedScreens(screens, Buffer.from(lead + words))).toEqual([])
  }
  expect(rewordedScreens(screens, Buffer.from('Yes, go on'))).toEqual(['trust'])
})

describe('main', () => {
  it('writes no snapshot of a version that draws a read screen in other words, and names it (#6250)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const words = CLAUDE_SCREENS.flatMap((screen) => screen.words?.at(-1) ?? [])
    const old = 'Yes, I trust this folder'
    expect(words).toContain(old)
    const runIn = (dir: string): Run => (command, args) => {
      if (command === 'npm') return PACKED
      if (command === 'tar') writeBinary(words.filter((line) => line !== old).join('\0'))(join(dir, 'package', 'claude'))
      if (command === 'git' && args.includes('clone')) {
        const repo = args[args.length - 1]
        mkdirSync(repo, { recursive: true })
        writeFileSync(join(repo, 'CHANGELOG.md'), '## 9.9.9\n\n- Added a test dialog\n')
      }
      return ''
    }
    expect(main(['claude', '9.9.9'], runIn)).toBe(1)
    expect(existsSync(snapshotFile('claude', '9.9.9'))).toBe(false)
    expect(errors).toHaveBeenCalledWith('list-waiting-screens: claude 9.9.9: drawn in other words now, to capture and read again: trust')
  })

  it('writes no snapshot and removes its folder by its exact path when the binary fails part way (#5640)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    let made = ''
    const runIn = (dir: string): Run => {
      made = dir
      return (command, args) => {
        if (command === 'git' && args.includes('clone')) {
          const repo = args[args.length - 1]
          mkdirSync(repo, { recursive: true })
          writeFileSync(join(repo, 'CHANGELOG.md'), '## 9.9.9\n\n- Added a test dialog\n')
          return ''
        }
        if (command === 'git') return args.includes('rev-parse') ? '0000000000000000000000000000000000000000\n' : ''
        throw new Error(`spawnSync ${command} ENOENT`)
      }
    }
    expect(main(['claude', '9.9.9'], runIn)).toBe(1)
    expect(made.startsWith(join(tmpdir(), 'waiting-screens-'))).toBe(true)
    expect(existsSync(made)).toBe(false)
    expect(existsSync(snapshotFile('claude', '9.9.9'))).toBe(false)
    expect(errors).toHaveBeenCalledWith('list-waiting-screens: claude 9.9.9: npm pack: spawnSync npm ENOENT')
  })
})
