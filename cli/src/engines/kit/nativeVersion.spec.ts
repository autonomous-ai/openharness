import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { majorVersion, nativeVersionProbe, parseRelease, probedVersion, releaseAtLeast, type Release } from './nativeVersion.js'
import { writeExecutable } from '../../testing/executableFixture.js'

// The real execFile, which a case may stand in for once.
vi.mock('node:child_process', async (real) => {
  const actual = await real<typeof import('node:child_process')>()
  return { ...actual, execFile: vi.fn(actual.execFile) }
})

const roots: string[] = []
// A Node start under a busy machine's load passed 2 s (#4130: 2,005 ms with three CLI suites beside it), so a case that
// waits for a real fixture's answer gives it room; the case that bounds a silent one sets its own deadline.
const rule = { output: /(\d+)\.\d+\.\d+/, args: ['--version'], timeoutMs: 20_000 }
function fixture(source: string) {
  const root = mkdtempSync(join(tmpdir(), 'native-version-probe-')); roots.push(root)
  const file = join(root, 'engine')
  writeExecutable(file, `#!${process.execPath}\n${source}\n`)
  return file
}
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('keeps core timers responsive while a native version command is running', async () => {
  const file = fixture("setTimeout(() => console.log('2.0.18'), 100)")
  let responsive = false
  const timer = setTimeout(() => { responsive = true }, 20)
  try {
    expect(await majorVersion(rule, nativeVersionProbe(rule, () => file), new Map())).toBe(2)
    expect(responsive).toBe(true)
  } finally { clearTimeout(timer) }
})

it('reads the executable selected for this probe once instead of resolving a different command for execution', async () => {
  const first = fixture("console.log('1.18.31')"), second = fixture("console.log('2.0.18')")
  let calls = 0
  expect(await majorVersion(rule, nativeVersionProbe(rule, () => ++calls === 1 ? first : second), new Map())).toBe(1)
  expect(calls).toBe(1)
})

it('discards a version answer if the selected executable is replaced while it runs', async () => {
  const file = fixture("setTimeout(() => console.log('1.18.31'), 100)")
  const replacement = `${file}.new`
  writeFileSync(replacement, `#!${process.execPath}\nconsole.log('2.0.18')\n`, { mode: 0o700 })
  const memo = new Map<string, number | null>()
  const timer = setTimeout(() => renameSync(replacement, file), 30)
  try {
    expect(await majorVersion(rule, nativeVersionProbe(rule, () => file), memo)).toBeNull()
    expect(memo.size).toBe(0)
  } finally { clearTimeout(timer) }
})

it('bounds a native process that never answers', async () => {
  // Not `fixture`: a process meant to be cut off needs no admission run first, which would only spend this case's 2 s.
  const root = mkdtempSync(join(tmpdir(), 'native-version-probe-')); roots.push(root)
  const file = join(root, 'engine')
  writeFileSync(file, `#!${process.execPath}\nsetInterval(() => {}, 1000)\n`, { mode: 0o700 })
  const bounded = { ...rule, timeoutMs: 80 }
  expect(await majorVersion(bounded, nativeVersionProbe(bounded, () => file), new Map())).toBeNull()
}, 2_000)

it('contains an output flood without blocking other callbacks', async () => {
  const file = fixture("process.stdout.write('1.18.31\\n' + 'x'.repeat(128 * 1024))")
  expect(await majorVersion(rule, nativeVersionProbe(rule, () => file), new Map())).toBeNull()
})

// A launcher that reads to EOF answers only once its stdin is closed. The child here stands in for one and answers on
// the loop's next turn, so nothing waits on a real process start (#4130).
it('closes stdin for native launchers that read to EOF before reporting their version', async () => {
  let closed = false
  vi.mocked(execFile).mockImplementationOnce(((_file: string, _args: string[], _options: object, answer: (error: Error | null, stdout: string) => void) => {
    setImmediate(() => { if (closed) answer(null, '2.0.18\n'); else answer(new Error('stdin is still open'), '') })
    return { stdin: { end: () => { closed = true } } }
  }) as unknown as typeof execFile)
  const file = fixture("console.log('never run')")
  expect(await majorVersion(rule, nativeVersionProbe(rule, () => file), new Map())).toBe(2)
  expect(closed).toBe(true)
})

it('does not let an older failed probe replace a newer confirmed answer', async () => {
  const memo = new Map<string, number | null>()
  let fail!: (error: Error) => void
  const old = majorVersion(rule, { identity: () => 'same-file', read: () => new Promise<string>((_done, reject) => { fail = reject }) }, memo)
  expect(await majorVersion(rule, { identity: () => 'same-file', read: () => '2.0.18' }, memo)).toBe(2)
  fail(new Error('older timeout'))
  await old
  expect(memo.get('same-file')).toBe(2)
})

it('returns a confirmed answer while a newer probe of the unchanged file is still pending', async () => {
  const memo = new Map<string, number | null>()
  let first!: (output: string) => void, second!: (output: string) => void
  const older = majorVersion(rule, { identity: () => 'same-file', read: () => new Promise<string>(done => { first = done }) }, memo)
  const newer = majorVersion(rule, { identity: () => 'same-file', read: () => new Promise<string>(done => { second = done }) }, memo)
  try {
    first('2.0.18')
    expect(await older).toBe(2)
  } finally { second('2.0.18'); await newer }
  expect(memo.get('same-file')).toBe(2)
})

const hermesRule = { output: /Hermes Agent v(\d+)\.(\d+)\.(\d+)/, args: ['--version'], timeoutMs: 5_000 }
it('reads a release and compares it', () => {
  expect(parseRelease(hermesRule, 'Hermes Agent v0.21.6 (2026.9.24)')).toEqual([0, 21, 6])
  expect(parseRelease(hermesRule, 'Hermes Agent vunknown')).toBeNull()
  expect(releaseAtLeast([0, 21, 6], [0, 21, 6])).toBe(true)
  expect(releaseAtLeast([0, 21, 5], [0, 21, 6])).toBe(false)
  expect(releaseAtLeast([0, 20, 99], [0, 21, 6])).toBe(false)
  expect(releaseAtLeast([1, 0, 0], [0, 21, 6])).toBe(true)
})

it('asks an installed file once, and keeps that it could not be read', async () => {
  const memo = new Map<string, Release | null>(); let reads = 0
  const probe = { identity: () => 'file-a', read: async () => { reads++; return 'Hermes Agent v0.23.1 (2026.11.11)' } }
  expect(await probedVersion(output => parseRelease(hermesRule, output), probe, memo)).toEqual([0, 23, 1])
  expect(await probedVersion(output => parseRelease(hermesRule, output), probe, memo)).toEqual([0, 23, 1])
  expect(reads).toBe(1)
  const broken = { identity: () => 'file-b', read: async () => { reads++; throw new Error('timeout') } }
  expect(await probedVersion(output => parseRelease(hermesRule, output), broken, memo)).toBeNull()
  expect(await probedVersion(output => parseRelease(hermesRule, output), broken, memo)).toBeNull()
  expect(reads).toBe(2)
})

it('does not keep the release of a file replaced while it was asked', async () => {
  const memo = new Map<string, Release | null>(); let identity = 'before'
  const probe = { identity: () => identity, read: async () => { identity = 'after'; return 'Hermes Agent v0.23.1' } }
  expect(await probedVersion(output => parseRelease(hermesRule, output), probe, memo)).toBeNull()
  expect(memo.size).toBe(0)
})

it('keeps the production resolver asynchronous when only the interactive shell can find OpenCode', async () => {
  const file = fixture("console.log('2.0.18')")
  const root = roots.at(-1)!, engine = join(root, 'opencode'), shell = join(root, 'shell'), release = join(root, 'allow-shell')
  renameSync(file, engine)
  writeExecutable(shell, `#!${process.execPath}\nconst fs = require('node:fs');\nconst timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) { clearInterval(timer); console.log('__HARNESS_ENGINE_PATH__=' + ${JSON.stringify(root)}); } }, 10)\n`)
  vi.stubEnv('HOME', root); vi.stubEnv('USERPROFILE', root); vi.stubEnv('PATH', join(root, 'empty-path'))
  vi.stubEnv('SHELL', shell); vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('OPENCODE_PATH', '')
  vi.resetModules()
  const { opencodeMajorVersion } = await import('../launchControl.js')
  const timer = setTimeout(() => writeFileSync(release, ''), 20)
  try { expect(await opencodeMajorVersion()).toBe(2) }
  finally { clearTimeout(timer) }
}, 8_000)

// Node refuses to run a .cmd without a shell on Windows, and cmd.exe would read the arguments: an npm shim's version
// is read from its script under node (lib/windows/launch.ts), as the pane runs it.
it('reads an npm shim\'s version from its script under node on Windows', { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'native-version-shim-')); roots.push(root)
  const shim = join(root, 'codex.cmd')
  writeFileSync(shim, readFileSync(join(import.meta.dirname, '..', '..', 'lib', 'windows', 'fixtures', 'npm-codex.cmd')))
  const script = join(root, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
  mkdirSync(dirname(script), { recursive: true })
  writeFileSync(script, "console.log('0.162.1 ' + process.argv.slice(2).join(' '))\n")
  // The node beside the shim, which the shim itself prefers: this one.
  symlinkSync(process.execPath, join(root, 'node.exe'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  try {
    expect(await nativeVersionProbe(rule, () => shim).read()).toBe('0.162.1 --version\n')
  } finally { Object.defineProperty(process, 'platform', platform) }
  // A batch file that is no npm shim, given arguments cmd.exe would read, is refused and never run.
  const other = join(root, 'other.cmd'); writeFileSync(other, '@echo 1.0.0\r\n')
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  try {
    await expect(nativeVersionProbe({ ...rule, args: ['%PATH%'] }, () => other).read()).rejects.toThrow('batch file')
  } finally { Object.defineProperty(process, 'platform', platform) }
})
