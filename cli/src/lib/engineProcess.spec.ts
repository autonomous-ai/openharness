/**
 * An engine startEngine starts goes on, with no signal, whatever becomes of the process that started it: a fake engine, a
 * Node script in a throwaway folder that notes each signal it gets and ends by itself. The real engines are never run.
 * Windows' way of starting one runs on macOS and Linux too, all but the window.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive, processTable } from '../testing/spawnedRuns.js'
import { startEngine, type EngineStart } from './engineProcess.js'
import { WindowsProgramRefused } from './windows/program.js'

// The next spawn fails as Node's does out of fds (EMFILE): a child never started, with no stdio, its error a tick later.
const outOfFds = vi.hoisted(() => ({ next: false }))
/** What the last spawn was given. */
const spawned = vi.hoisted(() => ({ last: [] as unknown[] }))
vi.mock('node:child_process', async (load) => {
  const real = await load<typeof import('node:child_process')>()
  const spawn = (...args: unknown[]) => {
    spawned.last = args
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
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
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
} else if (args[0] === 'wait' || args[0] === 'save') {
  setInterval(() => {
    if (!existsSync(at('go'))) return
    if (args[0] === 'save') for (const stream of [1, 2]) writeSync(stream, 'saving\n')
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
/** Spawn options that end a child, with the signal no engine outlives. */
const enders = (signal = new AbortController().signal) => ({ signal, killSignal: 'SIGKILL', timeout: 1 })
/** The file's last part alone is named: a log must hold no path under a home. */
const notFound = (name: string) => expect.objectContaining({ code: 'ENOENT', message: `spawn ${name} ENOENT` })

/** npm's `codex.cmd`, which runs the fake on the node in [folder]. */
function npmShim(...folder: string[]): void {
  writeFileSync(beside('node_modules', '@openai', 'codex', 'bin', 'codex.js'), fake())
  copyFileSync(join(FIXTURES, 'npm-codex.cmd'), at('codex.cmd'))
  symlinkSync(process.execPath, beside(...folder, 'node.exe'))
}
/** A folder with [name] in it, a folder too. */
function folderOf(name: string): string {
  mkdirSync(at('folders', name), { recursive: true })
  return at('folders')
}

/** A process that starts the fake in [mode] with three pipes, or its output on descriptors of the file [output], and then does
 *  [then] with its `child` and `ended`. It leads a group of its own, as a command in a terminal does. `ended` is its exit code,
 *  or the signal that ended it. */
function starter(platform: NodeJS.Platform, then: string, { mode = 'wait', output }: { mode?: string; output?: string } = {}): { pid: number; ended: Promise<unknown> } {
  const script = `
    const { openSync } = await import('node:fs')
    const { startEngine } = await import(${JSON.stringify(SOURCE)})
    const output = ${output === undefined ? "'pipe'" : `openSync(${JSON.stringify(output)}, 'a')`}
    const { child, ended } = startEngine({
      file: ${JSON.stringify(engine(platform))}, args: [${JSON.stringify(mode)}], platform: ${JSON.stringify(platform)}, stdin: 'pipe', stdout: output, stderr: output,
    })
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

  it.each(PLATFORMS)('its output on descriptors, it writes and saves once its starter is gone (as %s)', async (platform) => {
    const { pid, ended } = starter(platform, WAITS, { mode: 'save', output: at('output') })
    await started(1)
    process.kill(pid, 'SIGKILL')
    expect(await ended).toBe('SIGKILL')
    go()
    await done()
    expect(read('output')).toBe('saving\nsaving\n')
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

  it.each(PLATFORMS)('one that ends before it has read its input does not end its starter (as %s)', async (platform) => {
    const { ended } = starter(platform, `
      setTimeout(() => {}, 60_000)
      const closed = new Promise((done) => child.stdin.once('close', done))
      child.stdin.write(Buffer.alloc(4 * 1024 * 1024))
      await Promise.all([ended, closed])
      process.exit(child.stdin.errored ? 0 : 3)
    `, { mode: 'die' })
    expect(await ended).toBe(0)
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

  // A timeout, a killSignal or an AbortSignal would end the engine.
  const OPTIONS = ['cwd', 'detached', 'env', 'stdio', 'windowsHide']
  it.each(PLATFORMS)('gives spawn no option that can end it, whatever it is given (as %s)', async (platform) => {
    await start({ file: engine(platform), cwd: dir, env: { PATH: dir }, platform, ...enders() }).ended
    expect(Object.keys(spawned.last[2] as object).sort()).toEqual(OPTIONS)
  })

  it.each(PLATFORMS)('goes on, with no signal, once what it is given is aborted and timed out (as %s)', async (platform) => {
    const abort = new AbortController()
    const { ended } = start({ file: engine(platform), args: ['wait'], platform, ...enders(abort.signal) })
    await started(1)
    abort.abort()
    go()
    expect(await ended).toBe(0)
    expect(read('signals')).toBeNull()
  })

  it.each(PLATFORMS)('a path is looked for from the cwd it is given (as %s)', async (platform) => {
    engine(platform, at('bin'))
    expect(await start({ file: 'bin/codex', cwd: dir, platform }).ended).toBe(7)
  })

  it.each(PLATFORMS)('has the arguments, the cwd and the environment it is given (as %s)', async (platform) => {
    engine(platform, at('bin'))
    const env = { PATH: at('bin'), VARIABLE: 'its own' }
    vi.stubEnv('VARIABLE', 'this process\'s')
    // So that no real one can be found by its name.
    vi.stubEnv('PATH', at('nowhere'))
    expect(await start({ file: 'codex', args: ['echo', ...ODD], cwd: dir, env, platform }).ended).toBe(7)
    expect(given()).toEqual({ args: ['echo', ...ODD], cwd: dir, variable: 'its own' })
  })

  it.each(PLATFORMS)('passes over a folder of that name (as %s)', async (platform) => {
    const path = [folderOf(basename(engine(platform))), dir].join(platform === 'win32' ? ';' : ':')
    expect(await start({ file: 'codex', env: { PATH: path }, platform }).ended).toBe(7)
  })

  it.each<[string, () => Pick<EngineStart, 'file' | 'env' | 'cwd'>]>([
    ['a bare name', () => ({ file: 'codex', env: { PATH: at('nowhere') } })],
    ['a bare name a folder has', () => ({ file: 'codex', env: { PATH: folderOf('codex') } })],
    ['a bare name a folder has, then a script whose #! names a program that is not there',
      () => ({ file: 'codex', env: { PATH: `${folderOf('codex')}:${dirname(unstarted('codex', `#!${at('nowhere')}\n`))}` } })],
    ['a path with no file', () => ({ file: at('nowhere', 'codex') })],
    ['a path with a folder', () => ({ file: join(folderOf('codex'), 'codex') })],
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

    it('the runner gives spawn no option that can end the engine', async () => {
      await start({ file: engine(platform), platform }).ended
      const [, runner] = spawned.last[1] as string[]
      const inner = vi.fn<(file: string, args: string[], options: object) => EventEmitter>(() => new EventEmitter())
      new Function('require', 'process', runner!)(() => ({ spawn: inner }), { argv: ['', 'codex.exe'], env: {}, exit: () => {} })
      expect(inner.mock.calls.map(([, , options]) => Object.keys(options).sort())).toEqual([['env', 'stdio', 'windowsHide']])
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

    // A relative one is looked in from this process's folder, and no file's name on Windows has a quote.
    const SPELLINGS: Array<[string, (folder: string) => string]> = [
      ['a relative folder', (folder) => relative(process.cwd(), folder)],
      ['a folder in quotes', (folder) => `"${folder}"`],
      ['a relative folder in quotes', (folder) => `"${relative(process.cwd(), folder)}"`],
    ]
    it.each(SPELLINGS.flatMap(([folder, spell]): Array<[string, string, (folder: string) => string, () => void]> => [
      [folder, 'a program', spell, () => { engine(platform) }],
      [folder, 'an npm shim, and its node', spell, () => npmShim('nodejs')],
    ]))('looks in %s of its Path, whatever its cwd (%s)', async (_, __, spell, make) => {
      onTestFinished(() => process.chdir(CLI))
      process.chdir(dirname(dir))
      make()
      const env = { Path: [dir, at('nodejs')].map(spell).join(';') }
      expect(await start({ file: 'codex', env, cwd: other(), platform }).ended).toBe(7)
    })

    // A shell script: a Node one would read it too.
    it.each(['NODE_OPTIONS', 'Node_Options'])('%s is the engine\'s alone', async (name) => {
      writeExecutable(at('codex.exe'), `#!/bin/sh\n/usr/bin/env >'${at('environment')}'\nexit 7\n`)
      expect(await start({ file: at('codex.exe'), env: { [name]: '--require /nowhere/x.js' }, platform }).ended).toBe(7)
      expect(read('environment')!.split('\n').filter((line) => line.includes('nowhere'))).toEqual(['NODE_OPTIONS=--require /nowhere/x.js'])
    })

    it.each<[string, string[]]>([
      ['beside it', []],
      ['on the Path the child is given', ['nodejs']],
    ])('starts what an npm shim runs, on the node %s', async (_, node) => {
      npmShim(...node)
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
      ['a bare name a folder has', 'codex', () => ({ file: 'codex', env: { PATH: folderOf('codex.exe') } })],
      ['a bare name with .exe a folder has', 'codex.exe', () => ({ file: 'codex.exe', env: { PATH: folderOf('codex.exe') } })],
      ['a path with a folder', 'codex', () => ({ file: join(folderOf('codex'), 'codex') })],
      ['a path with .exe and a folder', 'codex.exe', () => ({ file: join(folderOf('codex.exe'), 'codex.exe') })],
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
