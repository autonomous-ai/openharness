// Tier A's world (world.ts) with a recording start in place of the devices: what it hands them, and how it records
// each command, raise and send they make. Every folder is a temp one, on virtual time.
import type * as ChildProcess from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type TestContext } from 'vitest'
import { createCodexQueue } from '../../../cable/hosts/codexQueue.js'
import type { TabsLine } from '../../../cable/hosts/tabsLines.js'
import { tabsTyping } from '../../../cable/hosts/tabsType.js'
import { env } from '../../../config/env.js'
import type { CoreApi, CorePorts, DevicesPort } from '../../../core/api.js'
import type { DevicesDeps, startDevices } from '../../../services/devices.js'
import { claudeSessions, orcaSession, scenario, threads, vscode } from '../catalog.js'
import { buildProSim, proSimDeps, type ProSimBuilt, type ProSimGap } from '../proSim.js'
import { SYSTEM_FOLDERS } from '../../testPath.js'
import type { Platform, Scenario, SessionDef } from '../types.js'
import { installClock, settle } from './clock.js'
import { machine } from './machine.js'
import { ProSimDial } from './proSimDial.js'
import { World } from './world.js'

const S1 = scenario({ id: 'W1', app: 'chatgpt', title: 'Eval world', dims: ['D3'], steps: [], checks: [], probes: [],
  sessions: [...claudeSessions(['a']), ...threads(['t1'])] })
/** A cold build of the Pro sim takes about 13 s; a warm one reads the cache. */
const BUILD_WITHIN_MS = 120_000
/** The Pro greets every quarter second or so once a host drives its port (pro_cable.c hello_task). */
const HELLO_WITHIN_MS = 5_000

let built: ProSimBuilt | ProSimGap
beforeAll(async () => {
  built = await buildProSim(proSimDeps(await vi.importActual<typeof ChildProcess>('node:child_process')))
}, BUILD_WITHIN_MS)

const worlds: World[] = []
/** The worlds whose dial is a Pro sim: each sim ends with its world. */
const pros: World[] = []
beforeEach(() => { installClock() })
afterEach(async () => {
  for (const world of pros.splice(0)) await world.close()
  for (const world of worlds.splice(0)) world.remove()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

/** A world on that platform, and what it handed the devices. */
function worldOn(platform: Platform, of: Scenario = S1): { world: World; core: CoreApi; deps: DevicesDeps } {
  let handed: { core: CoreApi; deps: DevicesDeps } | undefined
  const start = ((core: CoreApi, _ports: unknown, deps: DevicesDeps) => {
    handed = { core, deps }
    return {}
  }) as unknown as typeof startDevices
  const world = new World(of, platform, start)
  worlds.push(world)
  return { world, ...handed! }
}

/** A Pro world on the built sim, with no devices; the case is skipped, saying why, when the sim did not build here. */
function proWorld(ctx: TestContext): World {
  if ('reason' in built) return ctx.skip(`the Pro sim did not build: ${built.reason}`)
  const world = new World(S1, 'darwin', (() => ({})) as unknown as typeof startDevices, 'pro', built.bin)
  worlds.push(world)
  pros.push(world)
  return world
}

/** Why `process.kill(pid, 0)` fails: ESRCH once the process is gone. */
function signalled(pid: number): string | undefined {
  try {
    process.kill(pid, 0)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code
  }
  return undefined
}

describe("tier A's world", () => {
  it('records each command with whether it ran to a good end', async () => {
    const { world, deps } = worldOn('darwin')
    world.answer((argv) => (argv.includes('codex://threads/eval-refused') ? { code: 1 } : undefined))
    await deps.orca!.run('/usr/bin/open', ['-b', 'com.openai.codex', 'codex://threads/eval-refused'], 1_000)
    await deps.orca!.run('/usr/bin/open', ['-b', 'com.openai.codex'], 1_000)
    expect(world.seen([]).commands.map(({ argv, ok }) => [argv.at(-1), ok])).toEqual([
      ['codex://threads/eval-refused', false], ['com.openai.codex', true],
    ])
  })

  it("records Windows' raises and links with the helper's answer", async () => {
    const { world, deps } = worldOn('win32')
    world.answer((argv) => (argv[1] === 'raise' ? { code: 1 } : undefined))
    expect(await deps.windowsRaise!.app('com.openai.codex')).toBe(false)
    expect(await deps.windowsRaise!.link('codex://threads/eval', 'com.openai.codex')).toBe(true)
    expect(world.seen([]).commands.map(({ argv, ok }) => [argv[1], ok])).toEqual([['raise', false], ['open-link', true]])
  })

  it('closes what a step held open as it closes, while its folder is still there', async () => {
    const { world } = worldOn('darwin')
    const closed: boolean[] = []
    world.onClose(() => closed.push(existsSync(world.codexHome.home)))
    expect(closed).toEqual([])
    await world.close()
    expect(closed).toEqual([true])
  })

  it("speaks the same language on every host: the devices' voice language follows LANG", () => {
    vi.stubEnv('LANG', 'vi_VN.UTF-8')
    worldOn('darwin')
    expect(process.env.LANG).toBe('en_US.UTF-8')
  })

  it("a world whose codexHome is the app's runs the devices with CODEX_HOME at the app's Codex home, and puts it back at close", async () => {
    const before = env.CODEX_HOME
    let started: string | undefined
    const start = (() => {
      started = env.CODEX_HOME
      return {}
    }) as unknown as typeof startDevices
    const world = new World({ ...S1, world: { codexHome: 'app' } }, 'darwin', start)
    worlds.push(world)
    expect([started, world.folders.codexSessions]).toEqual([world.codexHome.home, join(world.codexHome.home, 'sessions')])
    await world.close()
    expect(env.CODEX_HOME).toBe(before)
  })

  it("the core's turns.send reaches no session: tier A's Harness agents run no engine, and a real core refuses any other", () => {
    const { world, core } = worldOn('darwin')
    core.turns.send(world.agentId('a'), 'Eval words for alpha.')
    expect(world.seen([]).deliveries).toEqual([{ at: 0, path: 'turns', target: null, text: 'Eval words for alpha.' }])
  })

  it("the core lists the scenario's Harness agents by their titles, oldest first, and no ghost or app session", () => {
    const harness = (key: string, more: Partial<SessionDef> = {}): SessionDef => ({ key, app: 'claude', harness: true,
      id: `00000000-0000-4000-8d00-${Buffer.from(key).toString('hex').padStart(12, '0')}`, title: `Eval ${key.toUpperCase()}`,
      cwd: `/work/eval-${key}`, ageMs: 0, ...more })
    const of = scenario({ id: 'W2', app: 'claude', title: 'Eval world', dims: ['D4'], steps: [], checks: [], probes: [],
      sessions: [...claudeSessions(['a']), harness('h1'), harness('h2', { engine: 'codex' }), harness('z', { ghost: true })] })
    const { world, core } = worldOn('linux', of)
    const listed = core.agents.advertised()
    expect(listed.map((s) => [s.agentId, s.engine, s.sessionId])).toEqual([
      [world.agentId('h1'), 'claude', world.session('h1').id], [world.agentId('h2'), 'codex', world.session('h2').id],
    ])
    expect(listed[0]!.registeredAt).toBeLessThan(listed[1]!.registeredAt)
    expect(listed.map((s) => core.agents.displayName(s))).toEqual(['Eval H1', 'Eval H2'])
  })
})

describe("tier A's world records every send, failing closed", () => {
  const WORDS = 'Eval words for one.'

  it("a send of the devices' own Codex queue is a codex delivery to its thread", async () => {
    const { world, deps } = worldOn('darwin')
    const queue = createCodexQueue({ ...deps.codex!, cwd: '/eval-cwd' })
    expect(await queue.send(world.session('t1').id, WORDS, true, '/eval-codex-home')).toEqual({ outcome: 'queued' })
    expect(world.seen([]).deliveries).toEqual([{ at: 0, path: 'codex', target: 't1', text: WORDS }])
  })

  it('a codex queue run that failed queued nothing', async () => {
    const { world, deps } = worldOn('darwin')
    world.answer((argv) => (argv.includes('queue') ? { code: 1 } : undefined))
    const queue = createCodexQueue({ ...deps.codex!, cwd: '/eval-cwd' })
    expect(await queue.send(world.session('t1').id, WORDS, true, '/eval-codex-home')).toMatchObject({ outcome: 'failed', reason: 'exit 1' })
    expect(world.seen([]).deliveries).toEqual([])
  })

  it('a codex queue run it cannot read, or to a thread the scenario has not, is a delivery to no session', async () => {
    const { world, deps } = worldOn('darwin')
    const run = (args: string[]) => deps.codex!.run('/opt/eval/bin/codex', args, { cwd: '/eval-cwd', env: {}, timeoutMs: 1_000 })
    await run(['queue', `--message=${WORDS}`])
    await run(['queue', '--thread', '00000000-0000-4000-a000-00000000ffff', `--message=${WORDS}`])
    await run(['queue', '--thread', world.session('t1').id])
    expect(world.seen([]).deliveries.map(({ target, text }) => [target, text])).toEqual([[null, WORDS], [null, WORDS], [null, '']])
  })

  it('words herdr, Herdr Core, opencode or cmux are asked to put in a pane are typed into no session', async () => {
    const { world, deps } = worldOn('darwin')
    await deps.herdr!.prompt('w1:p1', 'agent', WORDS)
    await deps.hc!.prompt('eval-terminal', 'agent', WORDS)
    await deps.opencode!.prompt('eval-session', WORDS, 'eval-message')
    await deps.cmux!.paste('eval-workspace', 'eval-surface', WORDS)
    expect(world.seen([]).deliveries).toEqual(Array.from({ length: 4 }, () => ({ at: 0, path: 'typed', target: null, text: WORDS })))
  })

  it("the core's turns.deliver and its question answers reach no session", async () => {
    const { world, core } = worldOn('darwin')
    const agentId = world.agentId('a')
    core.turns.deliver(agentId, WORDS, 'eval-delivery')
    core.questions.answer(agentId, 'eval-request', { q1: 'Eval yes.' })
    await core.questions.answerReviewed({ agentId, requestId: 'eval-request', questions: [], answers: { q1: 'Eval no.' }, selections: {} })
    expect(world.seen([]).deliveries.map(({ path, target, text }) => [path, target, text])).toEqual([
      ['turns', null, WORDS], ['turns', null, 'Eval yes.'], ['turns', null, 'Eval no.'],
    ])
  })

  it('a command tier A does not answer is a gap that names its program', async () => {
    const { world, deps } = worldOn('linux')
    for (const argv of [['/usr/bin/open', '-b', 'com.openai.codex'], ['/usr/bin/xdg-open', 'codex://threads/eval'],
      ['/usr/bin/xdg-mime', 'query', 'default', 'x-scheme-handler/codex'], ['harness-pty', 'raise', 'com.openai.codex']]) {
      await deps.orca!.run(argv[0]!, argv.slice(1), 1_000)
    }
    await deps.codex!.run('/opt/eval/bin/codex', ['queue', '--thread', world.session('t1').id, `--message=${WORDS}`],
      { cwd: '/eval-cwd', env: {}, timeoutMs: 1_000 })
    expect(world.gaps).toEqual([])
    await deps.orca!.run('/usr/bin/osascript', ['-e', 'eval'], 1_000)
    await deps.orca!.run('/usr/bin/osascript', ['-e', 'eval'], 1_000)
    await deps.codex!.run('/opt/eval/bin/codex', ['login'], { cwd: '/eval-cwd', env: {}, timeoutMs: 1_000 })
    expect(world.gaps).toEqual(['a command tier A does not answer: osascript', 'a command tier A does not answer: codex'])
  })

  it("herdr and the lsof and ps of herdr's client lookup are answered on iTerm2's machine alone: a Claude world's ps is a gap",
    async () => {
    const { world, deps } = worldOn('darwin', { ...S1, app: 'claude' })
    await deps.orca!.run('/bin/ps', ['-o', 'pid=,tty=', '-p', '41000'], 1_000)
    expect(world.gaps).toEqual(['a command tier A does not answer: ps'])
  })

  it('tmux is answered on an Orca world whose session runs under tmux, on macOS and Linux; on Windows it is not installed and a run is a gap',
    async () => {
    const underTmux = scenario({ id: 'W2', app: 'orca', title: 'Eval an Orca agent under tmux', dims: ['D1'], steps: [], checks: [],
      probes: [], sessions: [orcaSession('a', { worktree: 'w1', tab: 0 }), orcaSession('c', { worktree: 'w1', tab: 1, tmux: true })] })
    const listPanes = ['list-panes', '-a', '-F', '#{pane_id}']
    for (const platform of ['linux', 'darwin'] as const) {
      machine.reset()
      const { world, deps } = worldOn(platform, underTmux)
      expect(machine.installed.get('tmux'), platform).toBe('/opt/eval/bin/tmux')
      await deps.orca!.run('/opt/eval/bin/tmux', listPanes, 1_000)
      expect(world.gaps, platform).toEqual([])
      // herdr's lookup's ps stays iTerm2's.
      await deps.orca!.run('/bin/ps', ['-o', 'pid=,tty=', '-p', '41000'], 1_000)
      expect(world.gaps, platform).toEqual(['a command tier A does not answer: ps'])
    }
    machine.reset()
    const { world, deps } = worldOn('win32', underTmux)
    expect(machine.installed.has('tmux')).toBe(false)
    await deps.orca!.run('/opt/eval/bin/tmux', listPanes, 1_000)
    expect(world.gaps).toEqual(['a command tier A does not answer: tmux'])
  })

  it("tmux is Orca's world's alone: a VS Code session under tmux finds no tmux, and a run is a gap", async () => {
    const underTmux = scenario({ id: 'W3', app: 'vscode', title: 'Eval a VS Code agent under tmux', dims: ['D1'], steps: [],
      checks: [], probes: [], sessions: [vscode('a', { tmux: true })] })
    machine.reset()
    const { world, deps } = worldOn('darwin', underTmux)
    expect(machine.installed.has('tmux')).toBe(false)
    await deps.orca!.run('/opt/eval/bin/tmux', ['list-panes', '-a', '-F', '#{pane_id}'], 1_000)
    expect(world.gaps).toEqual(['a command tier A does not answer: tmux'])
  })

  // PM decision 1 (docs/plans/2026-11-25-dial-voice-codex-terminals-design.md): ps's start, a tab's process and lsof's
  // readers are not readable here, so no tab is typed into in the eval.
  it("an iTerm2 agent's tab has no proof and takes no words: the tabs probes are not readable", async () => {
    machine.reset()
    const { deps } = worldOn('darwin', { ...S1, app: 'iterm' })
    machine.start({ pid: 41_000, ppid: 1, executable: 'claude', tty: 'ttys003' })
    expect(await deps.tty!(41_000)).toEqual({ tty: '/dev/ttys003' })
    expect(await deps.tabProcess!(41_000)).toBeUndefined()
    expect(await deps.ttyReaders!('/dev/ttys003')).toBeUndefined()
    // Even a pane given a proof by hand gets no line: its process is not read.
    const sent: unknown[] = []
    const line: TabsLine = {
      writable: () => true,
      ready: async () => true,
      send: (typing) => {
        sent.push(typing)
        return { answer: Promise.resolve('ok'), settled: Promise.resolve() }
      },
      ended: new AbortController().signal,
    }
    const typing = tabsTyping({ line: () => line, shared: () => false, process: deps.tabProcess!, readers: deps.ttyReaders!,
      processes: async () => [], after: () => () => {} })
    const pane = { adapter: 'tabs', id: 'ghostty:/dev/ttys003', proof: { pid: 41_000, start: 'ps:1' } }
    expect(await typing.type(pane, WORDS, 'claude', () => true)).toEqual({ notSent: 'process' })
    expect(sent).toEqual([])
  })

  it("Cursor's CLI is answered only on a folder, as Linux's folder row runs it: any other run is a gap", async () => {
    const { world, deps } = worldOn('linux')
    await deps.orca!.run('/opt/eval/bin/cursor', ['/work/eval-a'], 1_000)
    expect(world.gaps).toEqual([])
    await deps.orca!.run('/opt/eval/bin/cursor', ['agent', '-p', 'Eval words for one.'], 1_000)
    expect(world.gaps).toEqual(['a command tier A does not answer: cursor'])
  })
})

describe("tier A's world across the devices' restart", () => {
  /** Devices that say each start and stop: the first start's open a listener of their own, and each stops on virtual time. */
  function recordingDevices() {
    const said: string[] = []
    const handed: Array<{ core: CoreApi; deps: DevicesDeps }> = []
    const start = ((core: CoreApi, ports: CorePorts, deps: DevicesDeps) => {
      const n = handed.push({ core, deps })
      said.push(`start ${n}`)
      if (n === 1) void deps.listen!({ front: { maxBytes: 64, perSecond: 1, handle: () => undefined } }, () => {})
      ports.devices = { stop: async () => {
        await new Promise((resolve) => { setTimeout(resolve, 1_000) })
        said.push(`stop ${n}`)
      } } as unknown as DevicesPort
      return {}
    }) as unknown as typeof startDevices
    return { said, handed, start }
  }

  it('restartDevices stops the devices and starts them on the same root, dial and sessions', async () => {
    machine.reset()
    const { said, handed, start } = recordingDevices()
    const world = new World(S1, 'darwin', start)
    worlds.push(world)
    // A session's process, which a restart of the devices leaves running.
    machine.start({ pid: 41_000, ppid: 1, executable: 'claude' })
    expect(Object.keys(world.listener)).toEqual(['front'])
    const restarted = world.restartDevices()
    await vi.advanceTimersByTimeAsync(1_000)
    await restarted
    expect(said).toEqual(['start 1', 'stop 1', 'start 2'])
    const [first, second] = handed
    expect(second!.core).toBe(first!.core)
    // The same deps: the same root's folders, the same dial's cable.
    expect(second!.deps).toBe(first!.deps)
    expect(second!.deps.cable).toBe(world.dial.cable)
    expect([...machine.processes.keys()]).toEqual([41_000])
    // The stopped devices' listener went with them: the new devices opened none.
    expect(world.listener).toEqual({})
  })

  it('stopDevices stops the devices once and starts none; startDevices starts them again on the same deps and dial', async () => {
    machine.reset()
    const { said, handed, start } = recordingDevices()
    const world = new World(S1, 'darwin', start)
    worlds.push(world)
    const stopped = world.stopDevices()
    await vi.advanceTimersByTimeAsync(1_000)
    await stopped
    expect(said).toEqual(['start 1', 'stop 1'])
    // Their listener went with them.
    expect(world.listener).toEqual({})
    world.startDevices()
    expect(said).toEqual(['start 1', 'stop 1', 'start 2'])
    const [first, second] = handed
    expect(second!.core).toBe(first!.core)
    expect(second!.deps).toBe(first!.deps)
    expect(second!.deps.cable).toBe(world.dial.cable)
  })
})

describe("tier A's world on the Pro", () => {
  it("builds where CI's Linux job grades the Pro", (ctx) => {
    if ('reason' in built && !(process.env.CI && process.platform === 'linux')) ctx.skip(`the Pro sim did not build: ${built.reason}`)
    expect(built, (built as ProSimGap).detail).not.toHaveProperty('reason')
  })

  it("has the Pro sim for its dial, whose writes not answered yet are the world's in flight, and ends it as it closes",
    async (ctx) => {
    const world = proWorld(ctx)
    expect(world.dial).toBeInstanceOf(ProSimDial)
    // The sim's first wake is asked as the dial is made.
    expect(world.dial.pending()).toBe(1)
    expect(world.inFlight()).toBe(1)
    await world.quiet()
    expect(world.inFlight()).toBe(0)
    const pid = (world.dial as ProSimDial).pid!
    await world.close()
    expect(signalled(pid)).toBe('ESRCH')
  })

  it('ends the Pro sim as it closes even when a close of its own fails', async (ctx) => {
    const world = proWorld(ctx)
    await world.quiet()
    const pid = (world.dial as ProSimDial).pid!
    world.onClose(() => { throw new Error('eval: a close that fails') })
    await expect(world.close()).rejects.toThrow('eval: a close that fails')
    expect(signalled(pid)).toBe('ESRCH')
  })

  it('ends the Pro sim when the world fails after its dial started', async (ctx) => {
    if ('reason' in built) return ctx.skip(`the Pro sim did not build: ${built.reason}`)
    const { bin } = built
    const close = vi.spyOn(ProSimDial.prototype, 'close')
    try {
      const refused = (() => { throw new Error('eval: the devices did not start') }) as unknown as typeof startDevices
      expect(() => new World(S1, 'darwin', refused, 'pro', bin)).toThrow('eval: the devices did not start')
      expect(close).toHaveBeenCalledOnce()
      await close.mock.results[0]!.value
      const pid = (close.mock.contexts[0] as ProSimDial).pid
      expect(pid === undefined ? 'never started' : signalled(pid)).toMatch(/^(never started|ESRCH)$/)
    } finally {
      close.mockRestore()
    }
  })

  it('sees what the dial wrote to the daemon, from time 0, the round as the Pro', async (ctx) => {
    // The round's record too: a refused check reads that no voice.begin left either dial.
    expect(worldOn('darwin').world.seen([]).sent).toEqual([])
    const world = proWorld(ctx)
    const dial = world.dial as ProSimDial
    await world.dial.replug()
    await settle(HELLO_WITHIN_MS, () => dial.sent.length > 0, world.inFlight)
    world.origin = Date.now()
    const { sent } = world.seen([])
    expect(sent?.[0]?.message).toMatchObject({ t: 'hello', board: 'pro' })
    expect(sent).toEqual(dial.sent.map((s) => ({ ...s, at: s.at - world.origin })))
  })

  it("runs the Pro sim on the system's folders, where its sanitizer finds the symbolizer that names a report's lines, "
    + "though the world's own PATH is empty", async (ctx) => {
    if (process.platform === 'win32') return ctx.skip('a shell script is no program on Windows, which builds no Pro sim')
    const dir = mkdtempSync(join(tmpdir(), 'eval-sim-path-'))
    try {
      // A sim that writes down its PATH and stops: the world sees a fault, and its dial's writes end.
      const bin = join(dir, 'pro_sim'), seen = join(dir, 'path')
      writeFileSync(bin, `#!/bin/sh\nprintf '%s' "$PATH" > '${seen}'\n`, { mode: 0o755 })
      const world = new World(S1, 'darwin', (() => ({})) as unknown as typeof startDevices, 'pro', bin)
      worlds.push(world)
      pros.push(world)
      expect(process.env.PATH).toBe('')
      await world.quiet()
      expect(readFileSync(seen, 'utf8')).toBe(SYSTEM_FOLDERS.join(delimiter))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("saves the Pro's screen under DIAL_EVAL_OUT when a gesture cannot reach its target", async (ctx) => {
    const out = mkdtempSync(join(tmpdir(), 'dial-eval-out-'))
    try {
      vi.stubEnv('DIAL_EVAL_OUT', out)
      const world = proWorld(ctx)
      await expect(world.dial.swipe('eval-zz')).rejects.toThrow(/eval-zz/)
      expect(existsSync(join(out, 'pro-shots', '1.png'))).toBe(true)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})

describe("tier A's Linux raise", () => {
  it('is the real raise on a desktop that takes a process: each raise records the app asked for, and the pids and classes it is handed', async () => {
    machine.reset()
    const { world, deps } = worldOn('linux')
    // A session's Claude Code in a terminal of its own: the raise walks from the session to the terminal.
    machine.start({ pid: 40_000, ppid: 1, executable: 'ghostty' })
    machine.start({ pid: 41_000, ppid: 40_000, executable: 'claude' })
    // The desktop is found on the raise's first look, as the real one is at start.
    await world.quiet()
    const raise = deps.raise!
    expect([raise.ready({ agent: true }), raise.ready({ agent: false, app: 'claude' }), raise.ready({ agent: false, app: 'herdr' })])
      .toEqual([true, true, false])
    // Two at once, each recorded with its own app.
    expect(await Promise.all([raise.raise({ pid: 41_000, app: 'codex' }), raise.raise({ app: 'claude' })])).toEqual([true, true])
    expect(await raise.raise({ pid: 41_000 })).toBe(true)
    // herdr's agents have no window of their own, so it has no class: with no process either, nothing is run.
    expect(await raise.raise({ app: 'herdr' })).toBe(false)
    expect(world.seen([]).commands.map((c) => c.argv)).toEqual([
      ['raise', '--app', 'claude', '--class', 'com.anthropic.Claude', '--class', 'com.anthropic.claude'],
      ['raise', '--app', 'codex', '--pid', '41000', '--pid', '40000', '--class', 'ChatGPT', '--class', 'chatgpt'],
      ['raise', '--pid', '41000', '--pid', '40000'],
    ])
  })
})
