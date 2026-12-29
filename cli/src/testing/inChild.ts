/** A test's own code in a process of its own, bounded in time. */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SRC = new URL('../', import.meta.url)

/** `said` is what the body said, for the test to match. */
export interface ChildRun { ended: boolean; said: any; stderr: string }

// The process ends itself at its bound too, from a thread of its own: spawnSync's goes with the process that asked, as a
// run that is stopped does. The thread is ready before the body, which may count what is open in its process.
const ownBound = (boundMs: number): string => `
{
  const { Worker } = await import('node:worker_threads')
  const bound = new Worker(${JSON.stringify(`const { parentPort, workerData } = require('node:worker_threads')
    setTimeout(() => process.kill(process.pid, 'SIGKILL'), workerData); parentPort.postMessage('ready')`)},
    { eval: true, execArgv: [], workerData: ${boundMs} })
  await new Promise((ready) => bound.once('message', ready))
  bound.unref()
}
`

// Said straight to the descriptor, so it is out before the process ends.
const PRELUDE = `
import { writeSync } from 'node:fs'
const args = process.argv.slice(1)
const src = (file) => import(new URL(file, ${JSON.stringify(SRC.href)}).href)
const say = (value) => { writeSync(1, JSON.stringify(value) + '\\n') }
const within = async (run, ms = 1000) => {
  let timer
  const late = new Promise((done) => { timer = setTimeout(() => done('no answer'), ms) })
  try { return await Promise.race([(async () => ({ value: await run() }))(), late]) }
  catch (error) { return { code: error?.code ?? error?.message } }
  finally { clearTimeout(timer) }
}
`

/** Runs [body] from this package's sources in a process of its own and ends it by its own pid at [boundMs]. In scope:
 *  `args`, `src(file)` (imports a file under src), `say(value)` (the last one is `said`), and `within(run, ms = 1000)`:
 *  `{ value }`, `{ code }` (the error's code, else its message) or 'no answer'. */
export function inChild(body: string, args: readonly string[] = [], boundMs = 15_000): ChildRun {
  const code = `${PRELUDE}${ownBound(boundMs)}${body}\nprocess.exit(0)`
  const run = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code, ...args],
    { cwd: fileURLToPath(new URL('../', SRC)), encoding: 'utf8', timeout: boundMs, killSignal: 'SIGKILL', windowsHide: true })
  const last = run.stdout.trim().split('\n').at(-1)
  return { ended: run.signal === null && run.status === 0, said: last ? JSON.parse(last) : undefined, stderr: run.stderr }
}
