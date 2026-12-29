/**
 * Background (docs/plans/2026-12-24-background-state-design.md), on the real daemon, for Claude Code and Codex side by
 * side: an agent whose turn is over while commands it started still run has their count on its row, `harness ps` says
 * `background`, and both let go within a minute of the commands' end. The fake engines run a command as the real ones do
 * (harness/fakeEngine.mjs `!background`), each until the test creates its release file.
 *
 * The service looks 2 s after a turn's end, then once a minute by a clock no test can move (services/background.ts), so a
 * test whose command ends waits up to that minute, on the frame that says so. What can share the minute does.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, IsolatedDaemon, until } from './harness/daemon.js'

type Row = Record<string, any>
type Engine = 'claude' | 'codex'
const BOTH = [['mason', 'claude'], ['pilot', 'codex']] as const

describe('an agent whose turn is over while its commands still run', () => {
  let daemon: IsolatedDaemon | undefined
  let client: LocalClient | undefined
  /** Every release file a command waits for, so that none outlives a test that failed. */
  const releases = new Set<string>()
  afterEach(async () => {
    for (const file of releases) writeFileSync(file, '')
    releases.clear()
    client?.close(); client = undefined
    await daemon?.close(); daemon = undefined
  })

  async function start(): Promise<{ d: IsolatedDaemon; c: LocalClient }> {
    const d = daemon = await IsolatedDaemon.create()
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })
    await d.start()
    return { d, c: client = await LocalClient.connect(d) }
  }

  const rows = async (c: LocalClient): Promise<Row[]> =>
    (await c.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents
  const rowOf = async (c: LocalClient, id: string): Promise<Row> => (await rows(c)).find((row) => row.id === id) ?? {}

  /** An agent bound to its conversation. */
  async function create(d: IsolatedDaemon, c: LocalClient, name: string, engine: Engine): Promise<string> {
    const cwd = join(d.projectsDir, name)
    mkdirSync(cwd, { recursive: true })
    const made = await c.request('agent_create', { engine, cwd, bypassPermission: true, name }, 90_000)
    expect(made.error, JSON.stringify(made)).toBeUndefined()
    await until(`${name} to bind its conversation`, async () => {
      const row = await rowOf(c, made.agent.id)
      return row.sessionId && row.status === 'active'
    }, 60_000, 250)
    return made.agent.id
  }

  const release = (d: IsolatedDaemon, name: string) => writeFileSync(join(d.root, `${name}.release`), '')
  /** A turn of [id] that leaves a command running until [name] is released. */
  async function leave(d: IsolatedDaemon, c: LocalClient, id: string, name: string): Promise<void> {
    const file = join(d.root, `${name}.release`)
    releases.add(file)
    await c.turn(id, `!background while [ ! -e "${file}" ]; do sleep 0.2; done`)
  }
  /** Both engines' agents, each with one command left running, by name. */
  async function bothInBackground(d: IsolatedDaemon, c: LocalClient): Promise<Record<string, string>> {
    const made = await Promise.all(BOTH.map(async ([name, engine]) => {
      const id = await create(d, c, name, engine)
      await leave(d, c, id, name)
      await told(c, id, 1, `${name} with one running`)
      return [name, id] as const
    }))
    return Object.fromEntries(made)
  }

  /** Once [id]'s row says [count] still run, none being no field at all: now, or by the frame that says so. */
  async function told(c: LocalClient, id: string, count: number, what: string): Promise<void> {
    const want = count ? { count } : undefined
    const since = c.frames.length
    const row = await rowOf(c, id)
    if (row.id && isDeepStrictEqual(row.background, want)) return
    await c.waitFor((frame) => frame.type === 'agent_synced' && frame.payload?.agent?.id === id
      && isDeepStrictEqual(frame.payload.agent.background, want), 90_000, what, since)
  }

  /** `harness <args>` as a person types it at a terminal. */
  function harness(d: IsolatedDaemon, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
    return new Promise((done) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
        cwd: CLI_ROOT, env: { ...d.env, TMUX_PANE: '' }, stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = '', err = ''
      child.stdout.on('data', (chunk) => { out += chunk })
      child.stderr.on('data', (chunk) => { err += chunk })
      child.on('close', (code) => done({ code: code ?? -1, out, err }))
    })
  }
  /** What `harness ps` says of each agent, by name: the word in its table, and its state and count in its JSON. */
  async function ps(d: IsolatedDaemon): Promise<Record<string, [word: string, state: string, count?: number]>> {
    const [text, json] = await Promise.all([harness(d, 'ps'), harness(d, 'ps', '--json')])
    expect([text.code, json.code], text.err + json.err).toEqual([0, 0])
    const words = new Map(text.out.split('\n').map((line) => line.split(/\s{2,}/)).map(([name, , word]) => [name, word]))
    return Object.fromEntries((JSON.parse(json.out).harnesses as Row[]).map(({ name, state, background }) =>
      [name, [words.get(name)!, state, ...(background ? [background.count] : [])]]))
  }

  it('reads background with the count, idle in JSON; two running and one ended: 1; the last one ended: idle', async () => {
    const { d, c } = await start()
    const [ids] = await Promise.all([bothInBackground(d, c), ...BOTH.map(async ([name, engine]) => {
      const two = `${name}-two`, id = await create(d, c, two, engine)
      await leave(d, c, id, `${two}-first`)
      await leave(d, c, id, `${two}-second`)
      await told(c, id, 2, `${two} with two running`)
    })])
    expect(await ps(d)).toEqual({
      mason: ['background', 'idle', 1], pilot: ['background', 'idle', 1],
      'mason-two': ['background', 'idle', 2], 'pilot-two': ['background', 'idle', 2],
    })

    const all = await rows(c)
    for (const [name] of BOTH) { release(d, name); release(d, `${name}-two-first`) }
    await Promise.all(BOTH.flatMap(([name]) => [
      told(c, ids[name], 0, `${name} with none running`),
      told(c, all.find((row) => row.name === `${name}-two`)!.id, 1, `${name}-two with one running`),
    ]))
    expect(await ps(d)).toEqual({
      mason: ['idle', 'idle'], pilot: ['idle', 'idle'],
      'mason-two': ['background', 'idle', 1], 'pilot-two': ['background', 'idle', 1],
    })
  }, 300_000)

  it('a new turn with it still running: working, and no count until that turn is over', async () => {
    const { d, c } = await start()
    const ids = await bothInBackground(d, c)
    const ended = Promise.all(BOTH.map(([name]) => {
      releases.add(join(d.root, `${name}-turn.release`))
      return c.turn(ids[name], `!until ${name}-turn`, 90_000)
    }))
    // Heard below: a check that fails before then is what the test says.
    ended.catch(() => {})
    await Promise.all(BOTH.map(([name]) => told(c, ids[name], 0, `${name} at work with no count`)))
    for (const [name] of BOTH) expect((await rowOf(c, ids[name])).activity).toMatchObject({ state: 'working' })
    // Codex says the count on its working line too.
    expect(await ps(d)).toEqual({ mason: ['working', 'working'], pilot: ['working', 'working'] })

    for (const [name] of BOTH) release(d, `${name}-turn`)
    await ended
    await Promise.all(BOTH.map(([name]) => told(c, ids[name], 1, `${name} with one running again`)))
  })

  it('Harness restarts: background again, and idle once it ends', async () => {
    const { d, c } = await start()
    const ids = await bothInBackground(d, c)
    c.close()
    await d.restart()
    const again = client = await LocalClient.connect(d)
    await Promise.all(BOTH.map(([name]) => told(again, ids[name], 1, `${name} after the restart`)))
    expect(await ps(d)).toEqual({ mason: ['background', 'idle', 1], pilot: ['background', 'idle', 1] })

    for (const [name] of BOTH) release(d, name)
    await Promise.all(BOTH.map(([name]) => told(again, ids[name], 0, `${name} with none running`)))
    expect(await ps(d)).toEqual({ mason: ['idle', 'idle'], pilot: ['idle', 'idle'] })
  }, 300_000)

  it('the edge host is killed and comes back: a command that ended meanwhile leaves no count', async () => {
    const { d, c } = await start()
    const ids = await bothInBackground(d, c)
    const [edge, ...others] = d.servicePids('edge')
    expect(others).toEqual([])
    // Its master starts the next one a second later at the soonest: the commands have ended by its first look.
    process.kill(edge, 'SIGKILL')
    for (const [name] of BOTH) release(d, name)
    // Kept by the core, so that nothing but the next one's look takes it away.
    for (const [name] of BOTH) expect((await rowOf(c, ids[name])).background).toEqual({ count: 1 })
    await Promise.all(BOTH.map(([name]) => told(c, ids[name], 0, `${name} with none running`)))
    expect(d.servicePids('edge')).not.toContain(edge)
    expect(d.coresStarted()).toBe(1)
  })

  it('harness wait returns for the Codex and still waits for the Claude Code', async () => {
    const { d, c } = await start()
    await bothInBackground(d, c)
    const codex = await harness(d, 'wait', 'pilot', '--timeout', '1m')
    expect(codex.code, codex.out + codex.err).toBe(0)
    const claude = await harness(d, 'wait', 'mason', '--timeout', '10s', '--json')
    expect(claude.code, claude.out + claude.err).toBe(124)
    expect(JSON.parse(claude.out).harnesses).toMatchObject([{ name: 'mason', state: 'timeout', backgroundCommands: 1 }])

    release(d, 'mason')
    const done = await harness(d, 'wait', 'mason', '--timeout', '1m')
    expect(done.code, done.out + done.err).toBe(0)
  })
})
