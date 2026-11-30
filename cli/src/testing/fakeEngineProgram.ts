/**
 * A fake engine, for the specs of what starts one: a Node script in a throwaway folder of the spec's, one folder a fake.
 * It notes its pid, each signal that reaches it and that it wrote all it had, and ends by itself. No engine is run.
 *
 * Its mode is any one of its arguments, so that a call of it can look like an engine's (`plugin add wait`):
 * - `wait [bytes]` writes so many to stdout, waits for go(), then writes more than a pipe holds to both outputs;
 * - `flood [bytes] [fd]` writes so many at once (1 MiB and one, to stdout, when left out);
 * - `stdin` reads its stdin to its end, and says it;
 * - with none it says what it was given on stdout and a line on stderr, and its exit code is 3.
 * On Windows it is behind npm's own shim, which runs it on the node it finds on PATH.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { writeExecutable } from './executableFixture.js'
import { alive } from './spawnedRuns.js'

const WAIT_MS = 20_000
/** Within the time a spec's own hook has. */
const CLEANUP_MS = 5_000
const STEP_MS = 10

const PROGRAM = String.raw`
const { appendFileSync, existsSync, fstatSync, readFileSync, writeFileSync, writeSync } = require('node:fs')
const { join } = require('node:path')
const at = (name) => join(FOLDER, name)
// Not each is one Windows has.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGPIPE', 'SIGBREAK']) {
  try { process.on(signal, () => appendFileSync(at('signals'), signal + ' ')) } catch {}
}
process.on('exit', () => { try { appendFileSync(at('exited'), process.pid + '\n') } catch {} })
appendFileSync(at('started'), process.pid + '\n')
const args = process.argv.slice(2)
const mode = ['wait', 'flood', 'stdin'].find((name) => args.includes(name))
const [first, second] = args.slice(args.indexOf(mode) + 1).map(Number)
const write = (fd, bytes) => { for (let left = bytes; left > 0;) left -= writeSync(fd, Buffer.alloc(Math.min(left, 65536), 'x')) }
const ends = (act) => {
  let said = 'wrote it all'
  try { act() } catch (error) { said = String(error) }
  writeFileSync(at('ended'), said)
}
if (mode === 'wait') {
  write(1, first || 0)
  const giveUp = Date.now() + 60000
  const timer = setInterval(() => {
    if (!existsSync(FOLDER) || Date.now() > giveUp) process.exit(1)
    if (!existsSync(at('go'))) return
    clearInterval(timer)
    ends(() => { for (const fd of [1, 2]) write(fd, 512 * 1024) })
  }, 20)
} else if (mode === 'flood') {
  ends(() => write(second || 1, first || 1024 * 1024 + 1))
} else {
  const output = (fd) => { const stat = fstatSync(fd); return { file: stat.isFile(), mode: stat.mode & 0o777 } }
  writeSync(1, JSON.stringify(mode === 'stdin' ? { stdin: readFileSync(0, 'utf8') }
    : { args, cwd: process.cwd(), variable: process.env.VARIABLE, outputs: [1, 2].map(output) }))
  writeSync(2, 'warned\n')
  process.exitCode = 3
}
`

export interface FakeEngineProgram {
  /** What a spec runs. */
  bin: string
  /** Lets one that waits go on to its end. */
  go(): void
  /** The pid of the first that started, once it has. */
  pid(): Promise<number>
  /** Each signal that reached one; null: none did. */
  signals(): string | null
  /** What one said of its end, once it has: `wrote it all`, or why it could not. */
  ended(): Promise<string>
  /** Lets go of those that wait, and waits for each to be gone. One not gone in time is ended, by its own pid. */
  cleanup(): Promise<void>
}

export function fakeEngineProgram(dir: string): FakeEngineProgram {
  const at = (name: string): string => join(dir, name)
  const read = (name: string): string | null => {
    try { return readFileSync(at(name), 'utf8') } catch { return null }
  }
  const pids = (name: 'started' | 'exited'): number[] => (read(name) ?? '').split('\n').filter(Boolean).map(Number)
  // Never one that noted its end: its pid may be another process's by now.
  const left = (): number[] => {
    const exited = pids('exited')
    return pids('started').filter((pid) => !exited.includes(pid) && alive(pid))
  }
  const go = (): void => writeFileSync(at('go'), '')
  async function soon<T>(look: () => T | null | undefined, what: string, waitMs = WAIT_MS): Promise<T> {
    for (const giveUp = Date.now() + waitMs; ;) {
      const seen = look()
      if (seen) return seen
      if (Date.now() > giveUp) throw new Error(`the fake engine has not ${what}`)
      await sleep(STEP_MS)
    }
  }

  const source = PROGRAM.replaceAll('FOLDER', () => JSON.stringify(dir))
  const bin = at(process.platform === 'win32' ? 'engine.cmd' : 'engine')
  mkdirSync(dir, { recursive: true })
  if (process.platform === 'win32') {
    const program = join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    mkdirSync(dirname(program), { recursive: true })
    writeFileSync(program, source)
    copyFileSync(join(import.meta.dirname, '..', 'lib', 'windows', 'fixtures', 'npm-codex.cmd'), bin)
  } else {
    writeExecutable(bin, `#!${process.execPath}\n${source}`)
  }

  return {
    bin,
    go,
    pid: () => soon(() => pids('started')[0], 'started'),
    signals: () => read('signals'),
    ended: () => soon(() => read('ended'), 'ended'),
    async cleanup() {
      go()
      try {
        await soon(() => left().length === 0, 'ended', CLEANUP_MS)
      } catch {
        for (const pid of left()) {
          try { process.kill(pid, 'SIGKILL') } catch { /* it ended in between */ }
        }
      }
    },
  }
}
