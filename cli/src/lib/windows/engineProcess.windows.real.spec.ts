/**
 * startEngine on real Windows (../engineProcess.ts): there libuv's job ends a process with its starter, and the pipes pass
 * through the runner. engineProcess.spec.ts runs the same way of starting on macOS and Linux, which have no such job. The
 * engine is a fake, a Node script behind npm's own shim in a throwaway folder: the real engines are never run. Windows
 * only; it runs on Windows CI.
 *   cd cli && npx vitest run src/lib/windows/engineProcess.windows.real.spec.ts
 */
import { spawn } from 'node:child_process'
import { appendFileSync, closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { removeRoot } from '../../testing/removeRoot.js'
import { alive } from '../../testing/spawnedRuns.js'
import { startEngine, type EngineProcess, type EngineStart } from '../engineProcess.js'
import { WindowsProgramRefused } from './program.js'

const CLI = fileURLToPath(new URL('../../..', import.meta.url))
const SOURCE = new URL('../engineProcess.ts', import.meta.url).href

// Its pid comes last: once it is noted, the fake has read and written what it does as it starts.
const FAKE = String.raw`
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
const { join } = require('node:path')
const at = (name) => join(DIR, name)
process.on('exit', () => appendFileSync(at('exited'), process.pid + '\n'))
setTimeout(() => process.exit(1), 60000)
if (process.argv[2] === 'echo') {
  process.stderr.write('warned\n')
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => process.stdout.write('got ' + line + '\n'))
  process.stdin.on('end', () => {
    writeFileSync(at('eof'), 'eof')
    process.exit(7)
  })
} else if (process.argv[2] === 'end') {
  setImmediate(() => process.exit(7))
} else {
  setInterval(() => {
    if (!existsSync(at('go'))) return
    if (process.argv[2] === 'save') for (const stream of [1, 2]) writeSync(stream, 'saving\n')
    writeFileSync(at('done'), 'done')
    process.exit(0)
  }, 20)
}
appendFileSync(at('pid'), process.pid + '\n')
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
const pids = (name: 'runner' | 'pid' | 'exited'): number[] => (read(name) ?? '').split('\n').filter(Boolean).map(Number)
const soon = <T>(check: () => T): Promise<T> => vi.waitFor(check, { timeout: 20_000, interval: 20 })
const gone = (list: number[]): Promise<void> => soon(() => expect(list.filter(alive)).toEqual([]))
/** The pids of the runner and of the fake, once both are noted. */
const started = (): Promise<[number, number]> => soon(() => {
  const noted = [...pids('runner'), ...pids('pid')]
  expect(noted).toHaveLength(2)
  return noted as [number, number]
})

/** A copy of this process's environment, with [folders] and System32 its search path, spelled `Path` alone, as Windows
 *  spells it. */
function environment(...folders: string[]): NodeJS.ProcessEnv {
  const others = Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'path')
  const path = [...folders, join(process.env.SystemRoot ?? '', 'System32')]
  return { ...Object.fromEntries(others), Path: path.join(';') }
}

/** The fake's folder, and Node's for its shim. The fake's is first: npm's shims, a real Codex's among them, can be in Node's. */
const withNode = (): NodeJS.ProcessEnv => environment(dir, dirname(process.execPath))

function start(options: Partial<EngineStart> = {}): EngineProcess {
  const engine = startEngine({ file: 'codex', args: ['echo'], env: withNode(), stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', ...options })
  appendFileSync(at('runner'), `${engine.pid}\n`)
  return engine
}

/** A process that starts the fake in [mode] with three pipes, or its output on descriptors of the file [output], and then does
 *  [then] with its `child` and `ended`. `ended` is its exit code, or the signal that ended it. */
function starter(mode: 'wait' | 'save' | 'echo' | 'end', then: string, output?: string): { end: () => void; ended: Promise<unknown> } {
  const script = `
    const { appendFileSync, openSync } = await import('node:fs')
    const { startEngine } = await import(${JSON.stringify(SOURCE)})
    const output = ${output === undefined ? "'pipe'" : `openSync(${JSON.stringify(output)}, 'a')`}
    const { child, pid, ended } = startEngine({ file: 'codex', args: [${JSON.stringify(mode)}], stdin: 'pipe', stdout: output, stderr: output })
    appendFileSync(${JSON.stringify(at('runner'))}, pid + '\\n')
    ${then}
  `
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: CLI, env: withNode(), stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true,
  })
  // TerminateProcess, as any signal is on Windows.
  const end = (): void => { child.kill() }
  onTestFinished(end)
  return { end, ended: new Promise((resolve) => { child.once('exit', (code, signal) => resolve(code ?? signal)) }) }
}

describe.runIf(process.platform === 'win32')('startEngine on real Windows', { timeout: 60_000 }, () => {
  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-process-')))
    copyFileSync(join(import.meta.dirname, 'fixtures', 'npm-codex.cmd'), at('codex.cmd'))
    const script = at('node_modules', '@openai', 'codex', 'bin', 'codex.js')
    mkdirSync(dirname(script), { recursive: true })
    writeFileSync(script, FAKE.replace('DIR', () => JSON.stringify(dir)))
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    // Never one that noted its end: its pid may be another process's by now. The runner ends with it.
    const left = pids('pid').filter((pid) => !pids('exited').includes(pid))
    for (const pid of left) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    await gone(left)
    await removeRoot(dir)
  }, 30_000)

  const WAITS = 'setTimeout(() => {}, 60_000)'
  it.each<[string, string, (end: () => void) => void, unknown]>([
    ['by another process', WAITS, (end) => end(), 'SIGTERM'],
    ['by itself, its pipes open', 'process.exit(0)', () => {}, 0],
  ])('the starter ended leaves the engine running (%s)', async (_, then, finish, as) => {
    const { end, ended } = starter('wait', then)
    const both = await started()
    finish(end)
    expect(await ended).toBe(as)
    writeFileSync(at('go'), '')
    await soon(() => expect(read('done')).toBe('done'))
    await gone(both)
  })

  it('its output on descriptors, it writes and saves once its starter is gone', async () => {
    const { end, ended } = starter('save', WAITS, at('output'))
    const both = await started()
    end()
    expect(await ended).toBe('SIGTERM')
    writeFileSync(at('go'), '')
    await soon(() => expect(read('done')).toBe('done'))
    expect(read('output')).toBe('saving\nsaving\n')
    await gone(both)
  })

  it('a starter\'s pipe that closes is the engine\'s end of input', async () => {
    const { end, ended } = starter('echo', WAITS)
    const both = await started()
    expect(read('eof')).toBeNull()
    end()
    expect(await ended).toBe('SIGTERM')
    await soon(() => expect(read('eof')).toBe('eof'))
    await gone(both)
  })

  it('one that ends before it has read its input does not end its starter', async () => {
    const { ended } = starter('end', `
      setTimeout(() => {}, 60_000)
      const closed = new Promise((done) => child.stdin.once('close', done))
      child.stdin.write(Buffer.alloc(4 * 1024 * 1024))
      await Promise.all([ended, closed])
      process.exit(child.stdin.errored ? 0 : 3)
    `)
    expect(await ended).toBe(0)
    await gone(await started())
  })

  it('its stdio passes through and its code comes back', async () => {
    const { child, pid, ended } = start({ stdin: 'pipe', stdout: 'pipe' })
    let said = ''
    child.stdout!.setEncoding('utf8').on('data', (text: string) => { said += text })
    child.stdin!.write('one\n')
    await soon(() => expect(said).toBe('got one\n'))
    const both = await started()
    expect(both[1]).not.toBe(pid)
    expect(read('eof')).toBeNull()
    child.stdin!.end()
    expect(await ended).toBe(7)
    expect(read('eof')).toBe('eof')
    await gone(both)
  })

  it('its output goes to open descriptors', async () => {
    const output = openSync(at('output'), 'a')
    const { child, ended } = start({ stdin: 'pipe', stdout: output, stderr: output })
    closeSync(output)
    child.stdin!.end('one\n')
    expect(await ended).toBe(7)
    expect(read('output')).toBe('warned\ngot one\n')
  })

  it('an environment copy that spells it Path finds a bare npm-shim name', async () => {
    const env = withNode()
    expect(Object.keys(env)).not.toContain('PATH')
    expect(await start({ file: 'codex', env }).ended).toBe(7)
    expect(read('eof')).toBe('eof')
  })

  it.each<[string, (folder: string) => string]>([
    ['relative, from another cwd', (folder) => relative(process.cwd(), folder)],
    ['in quotes', (folder) => `"${folder}"`],
  ])('an npm shim and its node are found in folders of its Path that are %s', async (_, spell) => {
    onTestFinished(() => process.chdir(CLI))
    process.chdir(dirname(dir))
    mkdirSync(at('other'))
    const env = environment(...[dir, dirname(process.execPath)].map(spell))
    expect(await start({ env, cwd: at('other') }).ended).toBe(7)
  })

  it('a folder of that name is passed over', async () => {
    mkdirSync(at('folders', 'codex.exe'), { recursive: true })
    expect(await start({ env: environment(at('folders'), dir, dirname(process.execPath)) }).ended).toBe(7)
  })

  it('NODE_OPTIONS is the engine\'s alone, in whatever case', async () => {
    // Read by the engine, a Node here, and not by the runner.
    writeFileSync(at('noted.cjs'), `require('node:fs').appendFileSync(${JSON.stringify(at('read'))}, process.pid + '\\n')`)
    const others = Object.entries(withNode()).filter(([name]) => name.toUpperCase() !== 'NODE_OPTIONS')
    const env = { ...Object.fromEntries(others), Node_Options: `--require ${JSON.stringify(at('noted.cjs'))}` }
    expect(await start({ env }).ended).toBe(7)
    expect(read('read')).toBe(read('pid'))
  })

  // Without Node's own folder in the last two: a real Codex can be there.
  it.each<[string, () => string]>([
    ['bare', () => 'codex'],
    ['by path', () => at('nowhere', 'codex')],
    ['a folder, by path', () => {
      mkdirSync(at('folders', 'codex'), { recursive: true })
      return at('folders', 'codex')
    }],
  ])('nothing to start throws ENOENT (%s)', (_, file) => {
    // This process's own search path has one, which is not where it is looked for.
    vi.stubEnv('PATH', dir)
    expect(() => start({ file: file(), env: environment(at('nowhere')) }))
      .toThrow(expect.objectContaining({ code: 'ENOENT', message: 'spawn codex ENOENT' }))
  })

  it('any other batch file throws WindowsProgramRefused', () => {
    writeFileSync(at('codex.cmd'), '@echo off\r\nstart other %*\r\n')
    expect(() => start({ env: environment(dir) })).toThrow(WindowsProgramRefused)
  })
})
