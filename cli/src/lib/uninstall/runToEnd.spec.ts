/**
 * An engine the uninstall starts is never ended, however long it takes and whatever becomes of the uninstall
 * (devices/runToEnd.ts, through claudeRunner as the uninstall asks for it): a fake engine, a node script in a throwaway
 * folder that waits there for the test's word, notes each signal that reaches it, and ends by itself. The real engines
 * are never run. Here, not beside the runner, as the Windows jobs run this folder's specs.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { claudeRunner } from '../../devices/claudePlugin.js'
import { writeExecutable } from '../../testing/executableFixture.js'

const onWindows = process.platform === 'win32'
const SOURCE = new URL('../../devices/claudePlugin.ts', import.meta.url).href
const LOADER = new URL('../../../node_modules/tsx/dist/loader.mjs', import.meta.url).href
/** Windows' way of starting one runs on a Mac and Linux too, all but the window. */
const platforms: NodeJS.Platform[] = onWindows ? ['win32'] : [process.platform, 'win32']
/** A call's output past this is no answer (claudePlugin.ts). */
const BOUND = 1024 * 1024
/** More than a pipe holds. */
const MUCH = 512 * 1024
const LIMIT_MS = 300
const NONE = { code: null, stdout: '', stderr: '' }
const STILL_RUNNING = { ...NONE, timedOut: true, stillRunning: true }

const ENGINE = String.raw`
const { appendFileSync, existsSync, fstatSync, readFileSync, writeFileSync, writeSync } = require('node:fs')
const { join } = require('node:path')
const [dir, much, bound] = DIR_MUCH_AND_BOUND
const at = (name) => join(dir, name)
// Not each is one Windows has.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGPIPE', 'SIGBREAK']) {
  try { process.on(signal, () => appendFileSync(at('signals'), signal + ' ')) } catch {}
}
const write = (fd, bytes) => { for (let left = bytes; left > 0;) left -= writeSync(fd, Buffer.alloc(Math.min(left, 65536), 'x')) }
const mode = process.argv[2]
if (mode === 'wait') {
  writeFileSync(at('started'), String(process.pid))
  const gaveUp = Date.now() + 60000
  const timer = setInterval(() => {
    if (!existsSync(dir) || Date.now() > gaveUp) process.exit(1)
    if (!existsSync(at('go'))) return
    clearInterval(timer)
    try {
      write(1, much)
      write(2, much)
      writeFileSync(at('ended'), 'wrote it all')
    } catch (error) { writeFileSync(at('ended'), String(error)) }
  }, 20)
} else if (mode === 'flood') {
  write(1, bound + 1)
  writeFileSync(at('ended'), 'wrote it all')
} else {
  const output = (fd) => { const stat = fstatSync(fd); return { file: stat.isFile(), mode: stat.mode & 0o777, nlink: stat.nlink } }
  writeSync(1, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), variable: process.env.VARIABLE, stdin: readFileSync(0, 'utf8'), out: output(1), err: output(2) }))
  writeSync(2, 'warned\n')
  process.exitCode = 3
}
`

let dir = ''
let temp = ''
let bin = ''
const at = (name: string): string => join(dir, name)
const read = (name: string): string | null => {
  try {
    return readFileSync(at(name), 'utf8')
  } catch {
    return null
  }
}
const go = (): void => writeFileSync(at('go'), '')
const soon = <T>(check: () => T): Promise<T> => vi.waitFor(check, { timeout: 10_000, interval: 20 })
/** What the engine noted, once it has. */
const noted = (name: string): Promise<string> => soon(() => readFileSync(at(name), 'utf8'))
const run = (platform: NodeJS.Platform, args: string[], limit = 20_000, file = bin, cwd = dir) =>
  claudeRunner(file, { ...process.env, VARIABLE: 'the caller\'s' }, platform, cwd, true)(args, limit)

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'run-to-end-')))
  temp = at('temp')
  mkdirSync(temp)
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp)
  const source = ENGINE.replace('DIR_MUCH_AND_BOUND', () => JSON.stringify([dir, MUCH, BOUND]))
  if (!onWindows) {
    bin = at('engine')
    writeExecutable(bin, `#!${process.execPath}\n${source}`)
    return
  }
  // npm's own shim, which Harness starts as the program it runs, on the node it finds on PATH.
  vi.stubEnv('PATH', [dirname(process.execPath), join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')].join(delimiter))
  const program = join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
  mkdirSync(dirname(program), { recursive: true })
  writeFileSync(program, source)
  bin = at('engine.cmd')
  writeFileSync(bin, readFileSync(join(import.meta.dirname, '..', 'windows', 'fixtures', 'npm-codex.cmd')))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  // An engine a failed test left waiting ends by itself, before its folder goes.
  const pid = Number(read('started'))
  if (pid) {
    go()
    await soon(() => {
      try {
        process.kill(pid, 0)
      } catch {
        return
      }
      throw new Error('the engine still runs')
    })
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

/** A process of its own that runs the engine with [limit], says its answer, and then ends as [end] has it. */
function parent(platform: NodeJS.Platform, limit: number, end: string): { child: ChildProcess; said: Promise<string> } {
  const script = `
    import { writeSync } from 'node:fs'
    const { claudeRunner } = await import(${JSON.stringify(SOURCE)})
    const answer = await claudeRunner(${JSON.stringify(bin)}, process.env, ${JSON.stringify(platform)}, ${JSON.stringify(dir)}, true)(['wait'], ${limit})
    writeSync(1, JSON.stringify(answer))
    ${end}
  `
  // In a group of its own, as a command is in a terminal.
  const child = spawn(process.execPath, ['--import', LOADER, '--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'], detached: !onWindows, windowsHide: true })
  let text = ''
  child.stdout!.setEncoding('utf8').on('data', (data: string) => { text += data })
  return { child, said: new Promise((resolve, reject) => { child.once('error', reject).once('close', () => resolve(text)) }) }
}

// process.exit, as `harness uninstall` ends; and by itself, which it could not while the engine held it.
it.each(platforms.flatMap((platform): Array<[NodeJS.Platform, string]> => [[platform, 'process.exit(0)'], [platform, '']]))('a command past its time goes on when the process that started it has gone (as %s, %s)', async (platform, end) => {
  const answer: unknown = JSON.parse(await parent(platform, LIMIT_MS, end).said)
  // Not before: it waits for this.
  go()
  expect(await noted('ended')).toBe('wrote it all')
  expect(read('signals')).toBeNull()
  expect(answer).toEqual(STILL_RUNNING)
})

// Windows has no group to signal: a Ctrl-C there reaches each process of the console it is typed in.
it.skipIf(onWindows).each(['SIGINT', 'SIGHUP'] as const)('a Ctrl-C in the terminal, or its close, does not reach it (%s)', async (signal) => {
  const { child, said } = parent(process.platform, 60_000, '')
  await noted('started')
  process.kill(-child.pid!, signal)
  await said
  go()
  expect(await noted('ended')).toBe('wrote it all')
  expect(read('signals')).toBeNull()
})

it.each(platforms)('one that ends in time answers as any call, its output in two private files that then are gone (as %s)', async (platform) => {
  // Each as it is: one Node could take for its own, a space, quotes, an empty one.
  const args = ['--version', 'plugin list', 'a "b" \\', '', '--', '-e']
  const answer = await run(platform, args)
  expect(answer).toEqual({ code: 3, stdout: expect.any(String), stderr: 'warned\n' })
  // A file on Windows has no mode of its own.
  const file = { file: true, mode: onWindows ? expect.any(Number) : 0o600, nlink: platform === 'win32' ? 1 : 0 }
  expect(JSON.parse(answer.stdout)).toEqual({ args, cwd: dir, variable: 'the caller\'s', stdin: '', out: file, err: file })
  expect(readdirSync(temp)).toEqual([])
})

it.each(platforms)('output past the bound is no answer, and the command that writes it goes on (as %s)', async (platform) => {
  const { stdout, ...answer } = await run(platform, ['flood'])
  expect(answer).toEqual({ code: null, stderr: '' })
  expect(stdout.length).toBe(BOUND)
  expect(read('ended')).toBe('wrote it all')
  expect(readdirSync(temp)).toEqual([])
})

it.each(platforms)('one still running leaves its output files on Windows alone, which go once it ends (as %s)', async (platform) => {
  expect(await run(platform, ['wait'], LIMIT_MS)).toEqual(STILL_RUNNING)
  const left = readdirSync(temp)
  expect(left).toHaveLength(platform === 'win32' ? 1 : 0)
  if (!onWindows) for (const name of left) expect(statSync(join(temp, name)).mode & 0o777).toBe(0o700)
  go()
  expect(await noted('ended')).toBe('wrote it all')
  await soon(() => expect(readdirSync(temp)).toEqual([]))
})

it.each(platforms)('one that does not start is no answer, and leaves no file (as %s)', async (platform) => {
  for (const missing of [at('nowhere'), join(bin, 'nowhere')]) expect(await run(platform, ['--version'], 20_000, missing)).toEqual(NONE)
  expect(await run(platform, ['--version'], 20_000, bin, at('nowhere'))).toEqual(NONE)
  expect(readdirSync(temp)).toEqual([])
})

it('a batch file Harness does not run is refused, and nothing is started', async () => {
  const batch = at('other.cmd')
  writeFileSync(batch, '@echo off\r\nstart calc %*\r\n')
  expect(await run('win32', ['--version'], 20_000, batch)).toEqual({ ...NONE, refused: true })
  expect(readdirSync(temp)).toEqual([])
})
