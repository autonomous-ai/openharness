/**
 * `BACKGROUND_LOOK_COST=1 E2E_BUNDLE=1`: what the looks at what agents still run cost (services/background.ts), the
 * service as shipped, with 50 stand-ins of Claude Code, then 50 of Codex. One JSON line each, of a minute's window:
 *
 *   empty       no agent
 *   idle        50 idle
 *   turns       10 of them in a turn
 *   background  50 in Background: one process table a minute for Claude Code, one `inspect` each a minute for Codex
 *
 * with the CPU of the core and of the edge host, and the panes and whole process tables each had read (one table is one
 * `ps` with its arguments; what those `ps` and `tmux` cost themselves is not in it). No window, dial or app is connected
 * in a window: the test's own client leaves first. Then, for Codex, an `inspect` of all 50 as many at a time as the
 * service looks, and a person's Close alone and just behind an `inspect` of the same agent, 20 of each.
 *
 * It takes this file alone to a build from before the service, where nothing looks: `inBackground` is 0 there. Run it on a
 * quiet computer, with a few GB free (scale.e2e.ts).
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, PRODUCT_BACKSTOP, until } from './harness/daemon.js'

type Row = Record<string, any>

const AGENTS = 50
const IN_A_TURN = 10
const CLOSES = 20
/** services/background.ts `LOOKS_AT_ONCE`, by its number: a build from before the service has no such file. */
const LOOKS_AT_ONCE = 8
const WINDOW_MS = 60_000
/** Before a window: the first looks come 2 s after a turn's end, 250 ms apart, so 50 take 15 s. */
const SETTLE_MS = 20_000

/** Preloaded into every process of the daemon: in the core and the edge host, a line for each pane or whole process table
 *  they have read, as the command starts. The core starts its own from a worker (lib/offThreadExec.ts), told by a message. */
const counter = (log: string): string => `
const role = process.argv.includes('__run') ? 'core' : process.argv.includes('__service') && process.env.HARNESSD_SERVICE === 'edge' ? 'edge' : null
if (role) {
  const { appendFileSync } = require('node:fs')
  const count = (file, args) => {
    const program = require('node:path').basename(String(file))
    const read = program === 'tmux' ? args.filter((arg) => arg === 'capture-pane').map(() => 'capture')
      : program === 'ps' && args.includes('-axo') && args.some((arg) => String(arg).includes('args=')) ? ['table'] : []
    if (read.length) appendFileSync(${JSON.stringify(log)}, read.map((what) => role + ' ' + what + '\\n').join(''))
  }
  const { ChildProcess } = require('node:child_process'), { Worker } = require('node:worker_threads')
  const spawn = ChildProcess.prototype.spawn, post = Worker.prototype.postMessage
  ChildProcess.prototype.spawn = function (options) {
    count(options.file, options.args || [])
    return spawn.apply(this, arguments)
  }
  Worker.prototype.postMessage = function (message) {
    if (message && typeof message.file === 'string' && Array.isArray(message.args)) count(message.file, message.args)
    return post.apply(this, arguments)
  }
}
`

/** The CPU [pid] has used, in milliseconds, to 10 ms. */
function cpuMs(pid: number): number {
  if (process.platform === 'linux') {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const [user, system] = stat.slice(stat.lastIndexOf(')') + 2).split(' ').slice(11, 13)
    return (Number(user) + Number(system)) * 10
  }
  const time = execFileSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' }).trim()
  return Math.round(time.split(':').reverse().reduce((sum, part, i) => sum + Number(part) * 60 ** i, 0) * 1000)
}

const spread = (took: number[]): { medianMs: number; p95Ms: number; maxMs: number } => {
  const ms = [...took].sort((a, b) => a - b), at = (part: number) => Math.round(ms[Math.ceil(ms.length * part) - 1])
  return { medianMs: at(0.5), p95Ms: at(0.95), maxMs: at(1) }
}
/** Past the console, which a passing test's run does not show. */
const say = (line: Row): void => { process.stdout.write(`${JSON.stringify(line)}\n`) }
const pass = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms) })

describe.runIf(process.env.BACKGROUND_LOOK_COST === '1')('what the looks at what agents still run cost', () => {
  let daemon: IsolatedDaemon | undefined
  let client: LocalClient | undefined
  afterEach(async () => {
    client?.close(); client = undefined
    await daemon?.close(); daemon = undefined
  })

  it.each(['claude', 'codex'] as const)('%s', async (engine) => {
    const d = daemon = await IsolatedDaemon.create({ env: { ...PRODUCT_BACKSTOP } })
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`) })
    const preload = join(d.root, 'counter.cjs'), log = join(d.root, 'counted')
    writeFileSync(preload, counter(log))
    writeFileSync(log, '')
    d.env.NODE_OPTIONS = `--require=${JSON.stringify(preload)}`
    await d.start()

    const connect = async (): Promise<LocalClient> => client = await LocalClient.connect(d)
    const rows = async (c: LocalClient): Promise<Row[]> =>
      (await c.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 60_000)).agents
    const core = d.corePid()!
    const [edge] = await until('the edge host', () => { const pids = d.servicePids('edge'); return pids.length === 1 && pids })
    /** What each has used and read so far. */
    const now = () => {
      const lines = readFileSync(log, 'utf8').split('\n')
      const of = (role: string, pid: number) => ({ cpuMs: cpuMs(pid), captures: lines.filter((line) => line === `${role} capture`).length,
        tables: lines.filter((line) => line === `${role} table`).length })
      return { core: of('core', core), edge: of('edge', edge) }
    }
    type Used = ReturnType<typeof now>
    const since = (from: Used): Used => {
      const to = now()
      const less = (role: keyof Used) => ({ cpuMs: to[role].cpuMs - from[role].cpuMs, captures: to[role].captures - from[role].captures,
        tables: to[role].tables - from[role].tables })
      return { core: less('core'), edge: less('edge') }
    }
    /** A minute with nobody connected; a client is back after it. */
    const minute = async (part: string, agents: number): Promise<LocalClient> => {
      client?.close(); client = undefined
      await pass(SETTLE_MS)
      const from = now()
      await pass(WINDOW_MS)
      const used = since(from)
      const c = await connect()
      say({ engine, part, agents, ...used, inBackground: (await rows(c)).filter((row) => row.background).length })
      return c
    }

    let c = await minute('empty', 0)
    const ids: string[] = []
    for (let at = 0; at < AGENTS; at += 10) {
      ids.push(...await Promise.all(Array.from({ length: 10 }, async (_, i) => {
        const cwd = join(d.projectsDir, `agent-${at + i}`)
        mkdirSync(cwd, { recursive: true })
        const made = await c.request('agent_create', { engine, cwd, bypassPermission: true }, 180_000)
        expect(made.error, JSON.stringify(made)).toBeUndefined()
        return made.agent.id as string
      })))
    }
    await until(`all ${AGENTS} to bind`, async () =>
      (await rows(c)).filter((row) => row.sessionId && row.status === 'active').length === AGENTS, 240_000, 1_000)
    c = await minute('idle', AGENTS)

    // Each turn outlasts the window.
    await Promise.all(ids.slice(0, IN_A_TURN).map((id) => {
      const started = c.next((frame) => frame.type === 'turn_started' && frame.agentId === id, 60_000, 'a turn to start')
      c.send('message', { agentId: id, content: `!slow ${SETTLE_MS + WINDOW_MS + 20_000}` })
      return started
    }))
    c = await minute('turns', AGENTS)
    await until('the turns to end', async () => (await rows(c)).every((row) => row.activity?.state !== 'working'), 90_000, 500)

    for (let at = 0; at < AGENTS; at += 10) {
      await Promise.all(ids.slice(at, at + 10).map((id) => c.turn(id, '!background sleep 1800', 90_000)))
    }
    c = await minute('background', AGENTS)
    const inBackground = (await rows(c)).filter((row) => row.background).length
    expect([0, AGENTS], 'every one of them, or none on a build from before the service').toContain(inBackground)

    if (engine === 'codex') {
      const byId = new Map((await rows(c)).map((row) => [row.id as string, row]))
      const close = (on: LocalClient, id: string, mode: 'inspect' | 'now'): Promise<Row> => {
        const { sessionId, createdAt } = byId.get(id)!
        return on.request('agent_close', { agentId: id, sessionId, createdAt, mode }, 60_000)
      }
      const took: number[] = [], left = [...ids], from = now(), began = performance.now()
      await Promise.all(Array.from({ length: LOOKS_AT_ONCE }, async () => {
        for (let id = left.shift(); id; id = left.shift()) {
          const at = performance.now()
          expect(await close(c, id, 'inspect')).toMatchObject({ activity: 'idle' })
          took.push(performance.now() - at)
        }
      }))
      say({ engine, part: 'inspect', looks: took.length, atOnce: LOOKS_AT_ONCE, wallMs: Math.round(performance.now() - began), ...spread(took), core: since(from).core })

      // The service asks on a line of its own, as a tool does. By turns, so that both meet the same computer.
      const tool = await LocalClient.connect(d, { tool: true })
      const alone: number[] = [], behind: number[] = []
      let late = 0
      for (let i = 0; i < 2 * CLOSES; i++) {
        const id = ids[i]
        let look: Promise<Row> | undefined, answered = false
        if (i % 2) {
          look = close(tool, id, 'inspect')
          void look.then(() => { answered = true }, () => {})
          // The daemon has it, and goes on with it.
          await tool.allRead()
          if (answered) late++
        }
        const at = performance.now()
        expect(await close(c, id, 'now')).toMatchObject({ closed: true })
        ;(look ? behind : alone).push(performance.now() - at)
        await look
      }
      tool.close()
      say({ engine, part: 'close', alone: spread(alone), behindALook: spread(behind), looksOverBeforeTheClose: late })
    }
    expect(d.coresStarted()).toBe(1)
    expect(d.servicePids('edge')).toEqual([edge])
  }, 1_200_000)
})
