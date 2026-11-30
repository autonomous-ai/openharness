/**
 * An engine startEngine starts goes on, with no signal, whatever becomes of the process that started it: a fake engine, a
 * Node script in a throwaway folder that notes each signal it gets and ends by itself. The real engines are never run.
 * Windows' way of starting one runs on macOS and Linux too, all but the window.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive, processTable } from '../testing/spawnedRuns.js'
import { startEngine, type EngineStart } from './engineProcess.js'
import { WindowsProgramRefused } from './windows/program.js'

// The next spawn fails as Node's does out of fds (EMFILE): a child never started, with no stdio, its error a tick later.
const outOfFds = vi.hoisted(() => ({ next: false }))
vi.mock('node:child_process', async (load) => {
  const real = await load<typeof import('node:child_process')>()
  const spawn = (...args: unknown[]) => {
    if (!outOfFds.next) return (real.spawn as (...args: unknown[]) => ChildProcess)(...args)
    outOfFds.next = false
    const child = new real.ChildProcess()
    process.nextTick(() => child.emit('error', Object.assign(new Error('spawn codex EMFILE'), { code: 'EMFILE' })))
    return child
  }
  return { ...real, spawn }
})

/** Arguments cmd.exe would run, split or expand. */
const ODD = ['fix&calc', 'a b', '--', 'say "hi', '100%PATH%', 'one\ntwo']
const CLI = fileURLToPath(new URL('../..', import.meta.url))
const FIXTURES = join(import.meta.dirname, 'windows', 'fixtures')
const SOURCE = new URL('./engineProcess.ts', import.meta.url).href
const PLATFORMS: NodeJS.Platform[] = [process.platform, 'win32']

const FAKE = String.raw`
const { appendFileSync, existsSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const at = (name) => join(DIR, name)
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => appendFileSync(at('signals'), signal + ' '))
const noteEnd = () => appendFileSync(at('exited'), process.pid + '\n')
process.on('exit', noteEnd)
setTimeout(() => process.exit(1), 60000)
const args = process.argv.slice(2)
writeFileSync(at('given'), JSON.stringify({ args, cwd: process.cwd(), variable: process.env.VARIABLE, asNode: process.env.ELECTRON_RUN_AS_NODE }))
appendFileSync(at('pid'), process.pid + '\n')
if (args[0] === 'echo') {
  process.stderr.write('warned\n')
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => process.stdout.write('got ' + line + '\n'))
  process.stdin.on('end', () => {
    writeFileSync(at('eof'), 'eof')
    process.exit(7)
  })
} else if (args[0] === 'wait') {
  setInterval(() => {
    if (!existsSync(at('go'))) return
    writeFileSync(at('done'), 'done')
    process.exit(0)
  }, 20)
} else {
  noteEnd()
  process.kill(process.pid, 'SIGKILL')
}
`

let dir = ''
const at = (...names: string[]): string => join(dir, ...names)
const read = (name: string): string | null => {
  try {
    return readFileSync(at(name), 'utf8')
  } catch {
    return null
  }
}
const pids = (name: 'pid' | 'exited'): number[] => (read(name) ?? '').split('\n').filter(Boolean).map(Number)
const go = (): void => writeFileSync(at('go'), '')
const soon = <T>(check: () => T): Promise<T> => vi.waitFor(check, { timeout: 20_000, interval: 20 })
/** The pids of the fakes that have started, once they are [count]: each notes its signals from before. */
const started = (count: number): Promise<number[]> => soon(() => {
  expect(pids('pid')).toHaveLength(count)
  return pids('pid')
})
/** What the fake was started with. */
const given = (): unknown => JSON.parse(read('given')!)
const done = (): Promise<void> => soon(() => expect(read('done')).toBe('done'))
const fake = (): string => FAKE.replace('DIR', () => JSON.stringify(dir))
/** The fake as [platform]'s `codex` in [folder], which is made. Its path. */
function engine(platform: NodeJS.Platform = process.platform, folder = dir): string {
  const path = join(folder, platform === 'win32' ? 'codex.exe' : 'codex')
  mkdirSync(folder, { recursive: true })
  writeExecutable(path, `#!${process.execPath}\n${fake()}`)
  return path
}
/** A path in the folder, what leads to it made. */
function beside(...names: string[]): string {
  mkdirSync(dirname(at(...names)), { recursive: true })
  return at(...names)
}
/** A file a look finds, in a case that starts nothing. Its path. */
function unstarted(name: string, text = ''): string {
  writeFileSync(at(name), text, { mode: 0o700 })
  return at(name)
}
/** A folder with a `codex.exe` that is not the one to start. */
function other(): string {
  mkdirSync(at('other'))
  writeExecutable(at('other', 'codex.exe'), '#!/bin/sh\nexit 3\n')
  return at('other')
}
const start = (options: Partial<EngineStart> & { file: string }) => startEngine({ args: ['echo'], stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', ...options })
/** The file's last part alone is named: a log must hold no path under a home. */
const notFound = (name: string) => expect.objectContaining({ code: 'ENOENT', message: `spawn ${name} ENOENT` })

/** A process that starts the fake, in mode `wait` with three pipes, and then does [then]. It leads a group of its own, as a
 *  command in a terminal does. `ended` is its exit code, or the signal that ended it. */
function starter(platform: NodeJS.Platform, then: string): { pid: number; ended: Promise<unknown> } {
  const script = `
    const { startEngine } = await import(${JSON.stringify(SOURCE)})
    startEngine({ file: ${JSON.stringify(engine(platform))}, args: ['wait'], platform: ${JSON.stringify(platform)}, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    ${then}
  `
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: CLI, stdio: ['ignore', 'ignore', 'inherit'], detached: true })
  onTestFinished(() => { child.kill('SIGKILL') })
  return { pid: child.pid!, ended: new Promise((resolve) => { child.once('exit', (code, signal) => resolve(code ?? signal)) }) }
}

describe.skipIf(process.platform === 'win32')('startEngine', () => {
  beforeEach(() => { dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-process-'))) })
  afterEach(async () => {
    vi.unstubAllEnvs()
    // Never one that noted its end: its pid may be another process's by now.
    const left = pids('pid').filter((pid) => !pids('exited').includes(pid))
    for (const pid of left) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    await soon(() => expect(left.filter(alive)).toEqual([]))
    rmSync(dir, { recursive: true, force: true })
  })

  const WAITS = 'setTimeout(() => {}, 60_000)'
  it.each(PLATFORMS.flatMap((platform): Array<[string, NodeJS.Platform, string, (pid: number) => void, unknown]> => [
    ['SIGKILLed', platform, WAITS, (pid) => { process.kill(pid, 'SIGKILL') }, 'SIGKILL'],
    ['SIGINTed with its group', platform, WAITS, (pid) => { process.kill(-pid, 'SIGINT') }, 'SIGINT'],
    ['SIGHUPed with its group', platform, WAITS, (pid) => { process.kill(-pid, 'SIGHUP') }, 'SIGHUP'],
    ['ended by itself', platform, 'process.exit(0)', () => {}, 0],
  ]))('goes on, with no signal, once its starter is %s (as %s)', async (_, platform, then, end, as) => {
    const { pid, ended } = starter(platform, then)
    await started(1)
    end(pid)
    expect(await ended).toBe(as)
    go()
    await done()
    expect(read('signals')).toBeNull()
  })

  it.each(PLATFORMS)('lets its starter end, pipes and all (as %s)', async (platform) => {
    const { ended } = starter(platform, '')
    expect(await ended).toBe(0)
    const [pid] = await started(1)
    expect(alive(pid!)).toBe(true)
    go()
    await done()
  })

  it.each(PLATFORMS)('its input is open until it is closed, and its exit code is ended (as %s)', async (platform) => {
    const { child, ended } = start({ file: engine(platform), platform, stdin: 'pipe', stdout: 'pipe' })
    let said = ''
    child.stdout!.setEncoding('utf8').on('data', (text: string) => { said += text })
    child.stdin!.write('one\n')
    await soon(() => expect(said).toBe('got one\n'))
    expect(read('eof')).toBeNull()
    child.stdin!.end()
    expect(await ended).toBe(7)
    expect(read('eof')).toBe('eof')
  })

  it.each(PLATFORMS)('gives its output to open descriptors (as %s)', async (platform) => {
    const output = openSync(at('output'), 'a')
    const { child, ended } = start({ file: engine(platform), platform, stdin: 'pipe', stdout: output, stderr: output })
    closeSync(output)
    child.stdin!.end('one\n')
    expect(await ended).toBe(7)
    expect(read('output')).toBe('warned\ngot one\n')
  })

  it('two starts are two processes, each leading a group of its own', async () => {
    const file = engine()
    const both = [start({ file, args: ['wait'] }), start({ file, args: ['wait'] })]
    const noted = await started(2)
    expect(both.map(({ pid }) => pid).sort()).toEqual(noted.sort())
    expect(noted[0]).not.toBe(noted[1])
    expect(processTable().filter(({ pid, pgid }) => noted.includes(pid) && pgid === pid)).toHaveLength(2)
    go()
    expect(await Promise.all(both.map(({ ended }) => ended))).toEqual([0, 0])
  })

  it.each(PLATFORMS)('a signal that ended it is null (as %s)', async (platform) => {
    const { ended } = start({ file: engine(platform), args: ['die'], platform })
    expect(await ended).toBeNull()
    expect(pids('pid')).toHaveLength(1)
  })

  it.each(PLATFORMS)('a path is looked for from the cwd it is given (as %s)', async (platform) => {
    engine(platform, at('bin'))
    expect(await start({ file: 'bin/codex', cwd: dir, platform }).ended).toBe(7)
  })

  it.each(PLATFORMS)('has the arguments, the cwd and the environment it is given (as %s)', async (platform) => {
    engine(platform, at('bin'))
    const env = { PATH: at('bin'), VARIABLE: 'its own' }
    vi.stubEnv('VARIABLE', 'this process\'s')
    expect(await start({ file: 'codex', args: ['echo', ...ODD], cwd: dir, env, platform }).ended).toBe(7)
    expect(given()).toEqual({ args: ['echo', ...ODD], cwd: dir, variable: 'its own' })
  })

  it.each<[string, () => Pick<EngineStart, 'file' | 'env' | 'cwd'>]>([
    ['a bare name', () => ({ file: 'codex', env: { PATH: at('nowhere') } })],
    ['a path with no file', () => ({ file: at('nowhere', 'codex') })],
    ['a cwd with no folder', () => ({ file: at('codex'), cwd: at('nowhere') })],
    ['a script whose #! names a program that is not there', () => ({ file: unstarted('codex', `#!${at('nowhere')}\n`) })],
  ])('is not found: ENOENT (%s)', (_, options) => {
    // This process's own PATH has one, which is not where it is looked for.
    unstarted('codex')
    vi.stubEnv('PATH', dir)
    expect(() => start(options())).toThrow(notFound('codex'))
  })

  it.each(PLATFORMS)('a start refused later is ended: null, and no unhandled error (as %s)', async (platform) => {
    onTestFinished(() => { outOfFds.next = false })
    outOfFds.next = true
    const { child, pid, ended } = start({ file: process.execPath, platform, stdin: 'pipe' })
    expect(pid).toBeNull()
    expect(child.stdin).toBeUndefined()
    expect(await ended).toBeNull()
  })

  describe('as Windows', () => {
    const platform = 'win32'

    it('pid is the runner\'s', async () => {
      const { child, pid, ended } = start({ file: engine(platform), platform, stdin: 'pipe' })
      expect(await started(1)).not.toContain(pid)
      expect(alive(pid!)).toBe(true)
      child.stdin!.end()
      expect(await ended).toBe(7)
      expect(alive(pid!)).toBe(false)
    })

    it('an engine that cannot start is null', async () => {
      writeFileSync(at('codex.exe'), '', { mode: 0o600 })
      expect(await start({ file: at('codex.exe'), platform }).ended).toBeNull()
    })

    // Node gives a child the first of the spellings, in sort order.
    it.each<[string, string, () => NodeJS.ProcessEnv]>([
      ['Path', 'codex', () => ({ Path: dir })],
      ['path', 'codex', () => ({ path: dir })],
      ['PATH before Path', 'codex', () => ({ Path: other(), PATH: dir })],
      ['a name with its extension', 'codex.exe', () => ({ Path: `${at('nowhere')};${dir};${other()}` })],
    ])('looks on the Path the child is given (%s)', async (_, file, env) => {
      engine(platform)
      expect(await start({ file, env: env(), platform }).ended).toBe(7)
    })

    it.each<[string, string[]]>([
      ['beside it', ['node.exe']],
      ['on the Path the child is given', ['nodejs', 'node.exe']],
    ])('starts what an npm shim runs, on the node %s', async (_, node) => {
      writeFileSync(beside('node_modules', '@openai', 'codex', 'bin', 'codex.js'), fake())
      copyFileSync(join(FIXTURES, 'npm-codex.cmd'), at('codex.cmd'))
      symlinkSync(process.execPath, beside(...node))
      expect(await start({ file: 'codex', args: ['echo', ...ODD], env: { path: `${dir};${at('nodejs')}` }, platform }).ended).toBe(7)
      expect(given()).toMatchObject({ args: ['echo', ...ODD] })
    })

    it('starts what VS Code\'s launcher runs, in the environment it sets', async () => {
      writeFileSync(beside('8a14f0cc1b', 'resources', 'app', 'out', 'cli.js'), fake())
      copyFileSync(join(FIXTURES, 'code.cmd'), beside('bin', 'code.cmd'))
      symlinkSync(process.execPath, at('Code.exe'))
      expect(await start({ file: 'code', env: { Path: at('bin'), VARIABLE: 'its own' }, platform }).ended).toBe(7)
      expect(given()).toMatchObject({ args: ['echo'], variable: 'its own', asNode: '1' })
    })

    it.each<[string, string, () => Pick<EngineStart, 'file' | 'env' | 'cwd'>]>([
      ['a bare name', 'codex', () => ({ file: 'codex', env: { PATH: at('nowhere') } })],
      ['a bare name with .exe', 'codex.exe', () => ({ file: 'codex.exe', env: { PATH: at('nowhere') } })],
      ['a bare name and no Path', 'codex', () => ({ file: 'codex', env: {} })],
      // As npm's own sh script is, which Windows does not run.
      ['a bare name a file with no extension has', 'tool', () => ({ file: 'tool', env: { PATH: dirname(unstarted('tool')) } })],
      ['a bare name a file in this process\'s folder has', 'package.json', () => ({ file: 'package.json', env: { PATH: dir } })],
      ['a path with no program there', 'codex', () => ({ file: at('nowhere', 'codex') })],
      ['a path with .exe and no program there', 'codex.exe', () => ({ file: at('nowhere', 'codex.exe') })],
      ['a cwd with no folder', 'codex.exe', () => ({ file: at('codex.exe'), cwd: at('nowhere') })],
    ])('is not found: ENOENT (%s)', (_, name, options) => {
      unstarted('codex.exe')
      vi.stubEnv('PATH', dir)
      expect(() => start({ ...options(), platform })).toThrow(notFound(name))
    })

    it('any other batch file is refused', () => {
      writeFileSync(at('codex.cmd'), '@echo off\r\nstart other %*\r\n')
      expect(() => start({ file: 'codex', env: { Path: dir }, platform })).toThrow(WindowsProgramRefused)
    })
  })
})
