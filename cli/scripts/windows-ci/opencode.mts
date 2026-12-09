/**
 * OpenCode through the installed daemon, for the Windows workflow's install job (B5.12). B4.12 found OpenCode cannot
 * run on Windows on Arm (outcome C), and B4.15 handed the check that its plugin binds a pane's conversation to x64.
 * It speaks to the daemon's local WebSocket, as cli/scripts/windows-pty-e2e/driver.mts does, because `harness new` and
 * `harness ps` do not show a session id: over its pipe (its socket on macOS and Linux), through
 * src/testing/localDaemon.ts. It never uses the TCP port, which since audit H1 wants the local credential (#4999), and
 * reads no credential. Nothing signs in: a signed-out daemon serves under this computer's id.
 *
 * From cli/, through its tsx:
 *   node --import tsx scripts/windows-ci/opencode.mts bind <folder>      create an OpenCode harness in <folder> with a
 *                                        first message and wait up to three minutes for its sessionId. Prints "bound"
 *                                        or "not bound" and why; exits 0 when bound, 1 when not.
 *   node --import tsx scripts/windows-ci/opencode.mts refused <folder>   the create must be refused with
 *                                        ENGINE_LAUNCH_REFUSED and B4.12's sentence (lib/windows/launch.ts
 *                                        windowsEngineUnavailable), and leave no harness.
 *
 * PORT is the daemon's configured port (18473 by default).
 */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { freemem, homedir, totalmem } from 'node:os'
import { join } from 'node:path'
import { openLocalDaemonWs } from '../../src/testing/localDaemon.js'

interface Agent { id: string; engine?: string; sessionId?: string; status?: string; tmuxPane?: string; launch?: { state?: string } }
/** A `<type>_result` frame's payload: what this script reads of it. */
interface Answer { requestId?: string; error?: string; detail?: string; agent?: Agent; agents?: Agent[] }
interface Frame { type: string; payload?: Answer }
interface Waiter { test: (frame: Frame) => boolean; done: (frame: Frame) => void }

const ARM_SENTENCE = 'OpenCode does not run on Windows on Arm yet: its Arm build stops before its screen opens. Use another engine on this computer.'
const PROMPT = 'Reply with the single word ok.'
const BIND_MS = 180_000
const OPEN_MS = 15_000
const EXIT_MS = 15_000

const [mode, folder] = process.argv.slice(2)
if (!['bind', 'refused'].includes(mode) || !folder) {
  console.error('usage, from cli/: node --import tsx scripts/windows-ci/opencode.mts bind|refused <folder>')
  process.exit(2)
}
const root = join(homedir(), '.harness')
const port = Number(process.env.PORT || '18473')
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
const say = (line: string) => console.log(`[opencode] ${line}`)

/**
 * The daemon's local WebSocket, selected as this computer: requests answered by their `<type>_result` frame. Each wait is
 * registered in the same tick as its send, before any answer can be handled, so no frame is kept for a later wait.
 */
async function connect() {
  const ws = openLocalDaemonWs(join(root, 'cli', 'data'), port)
  const waiters: Waiter[] = []
  ws.onmessage = (event) => {
    if (typeof event.data !== 'string') return
    const frame = JSON.parse(event.data) as Frame
    for (const waiter of [...waiters]) if (waiter.test(frame)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.done(frame) }
  }
  // `ws` puts no deadline on the opening: a daemon that takes the connection but never answers the upgrade would leave
  // `open` pending until the step's timeout, and the step's log would not say why.
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { ws.terminate(); reject(new Error(`the daemon's local socket did not open within ${OPEN_MS / 1000} s`)) }, OPEN_MS)
    ws.once('open', () => { clearTimeout(timer); resolve() })
    ws.on('error', (error) => { clearTimeout(timer); reject(error) })
  })
  const wait = (test: Waiter['test'], ms: number, what: string) => new Promise<Frame>((resolve, reject) => {
    const waiter: Waiter = { test, done: (frame) => { clearTimeout(timer); resolve(frame) } }
    const timer = setTimeout(() => { waiters.splice(waiters.indexOf(waiter), 1); reject(new Error(`no ${what} within ${ms} ms`)) }, ms)
    waiters.push(waiter)
  })
  const send = (type: string, payload: Record<string, unknown>) => ws.send(JSON.stringify({ type, payload }))
  const machineId = readFileSync(join(root, 'computer-id'), 'utf8').trim()
  send('machine_select', { machineId, localProtocolVersion: 1 })
  await wait((frame) => frame.type === 'connected', 15_000, 'connected')
  const rpc = async (type: string, payload: Record<string, unknown> = {}, ms = 60_000): Promise<Answer> => {
    const requestId = randomUUID()
    send(type, { requestId, ...payload })
    // The wait matched its requestId, so the frame has a payload.
    return (await wait((frame) => frame.type === `${type}_result` && frame.payload?.requestId === requestId, ms, `${type}_result`)).payload!
  }
  return { rpc, close: () => ws.close() }
}

/** The 5 processes using the most memory, from `tasklist`: a runner starved of memory shows here (run 46889845591). */
function topProcesses(): string[] {
  try {
    const rows = execFileSync('tasklist', ['/fo', 'csv', '/nh'], { encoding: 'utf8', timeout: 10_000 }).trim().split(/\r?\n/)
      .map((line) => line.slice(1, -1).split('","'))
      .map(([name, pid, , , memory]) => ({ name, pid, kb: Number(String(memory).replace(/\D/g, '')) }))
      .sort((a, b) => b.kb - a.kb).slice(0, 5)
    return ['--- the 5 processes using the most memory', ...rows.map((row) => `${row.name} (pid ${row.pid}) ${Math.round(row.kb / 1024)} MB`)]
  } catch (error) { return [`--- tasklist failed: ${(error as Error).message.split('\n')[0]}`] }
}

/** The last lines of the newest OpenCode log, Harness's lines about OpenCode and the machine's memory: why it did not bind. */
function why(): string {
  const lines = [`--- memory: ${Math.round(freemem() / 2 ** 20)} MB free of ${Math.round(totalmem() / 2 ** 20)} MB`]
  if (process.platform === 'win32') lines.push(...topProcesses())
  const logs = join(homedir(), '.local', 'share', 'opencode', 'log')
  if (existsSync(logs)) {
    const newest = readdirSync(logs).map((name) => join(logs, name)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
    if (newest) lines.push(`--- ${newest} (last 25 lines)`, ...readFileSync(newest, 'utf8').trimEnd().split('\n').slice(-25))
  } else lines.push(`--- no OpenCode log folder at ${logs}`)
  const harnessLog = join(root, 'cli', 'data', 'harness.log')
  if (existsSync(harnessLog)) {
    const about = readFileSync(harnessLog, 'utf8').split('\n').filter((line) => /opencode/i.test(line)).slice(-25)
    lines.push(`--- ${harnessLog} (its last 25 lines about OpenCode)`, ...about)
  }
  return lines.join('\n')
}

const daemon = await connect()
try {
  const created = await daemon.rpc('agent_create', { engine: 'opencode', cwd: folder, bypassPermission: false, ...(mode === 'bind' ? { prompt: PROMPT } : {}) }, 120_000)
  if (mode === 'refused') {
    const agents = (await daemon.rpc('agents_list', { includeStopped: true })).agents ?? []
    const left = agents.filter((agent) => agent.engine === 'opencode')
    say(`create answered ${created.error ?? 'no error'}: ${created.detail ?? JSON.stringify(created).slice(0, 400)}`)
    if (created.error !== 'ENGINE_LAUNCH_REFUSED' || created.detail !== ARM_SENTENCE) {
      say(`FAIL expected ENGINE_LAUNCH_REFUSED with "${ARM_SENTENCE}"`)
      process.exitCode = 1
    } else if (left.length) {
      say(`FAIL the refusal left ${left.length} OpenCode harness(es): ${left.map((agent) => agent.id).join(', ')}`)
      process.exitCode = 1
    } else say('ok   refused before a pane opened, with B4.12\'s sentence; no OpenCode harness is listed')
  } else if (created.error) {
    say(`not bound: the create was refused, ${created.error} ${created.detail ?? ''}`)
    console.log(why())
    process.exitCode = 1
  } else {
    const id = created.agent!.id
    say(`created ${id} (launch ${created.agent!.launch?.state ?? 'unknown'}) with the first message "${PROMPT}"`)
    const until = Date.now() + BIND_MS
    let row: Agent | undefined, unanswered: number | undefined
    while (Date.now() < until) {
      // A poll waits only for the time the bind has left, and an unanswered one ends the wait as not bound (run 46889845591).
      const ms = Math.max(1_000, until - Date.now())
      const listed = await daemon.rpc('agents_list', { includeStopped: true }, ms).catch(() => null)
      if (!listed) { unanswered = ms; break }
      row = (listed.agents ?? []).find((agent) => agent.id === id)
      if (row?.sessionId) break
      await sleep(2_000)
    }
    if (row?.sessionId) say(`bound: ${id} has session ${row.sessionId} (status ${row.status}, launch ${row.launch?.state})`)
    else {
      if (unanswered) say(`not bound: the daemon did not answer agents_list within ${Math.round(unanswered / 1000)} s`)
      else say(`not bound within ${BIND_MS / 1000} s: ${row ? `status ${row.status}, launch ${row.launch?.state}, pane ${row.tmuxPane}` : 'the harness is no longer listed'}`)
      console.log(why())
      process.exitCode = 1
    }
    const deleted = await daemon.rpc('agent_delete', { agentId: id }, 60_000).catch((error: Error) => ({ error: error.message }))
    say(`${deleted.error ? 'not deleted' : 'deleted'} ${id}: ${JSON.stringify(deleted).slice(0, 200)}`)
  }
} finally {
  daemon.close()
  // The answer is printed by now. `ws` waits up to 30 s for the daemon's close frame, and any handle left open would
  // hold the step until its timeout.
  setTimeout(() => {
    say(`still running ${EXIT_MS / 1000} s after closing the daemon's socket; exiting`)
    process.exit(process.exitCode ?? 0)
  }, EXIT_MS).unref()
}
