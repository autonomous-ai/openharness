/**
 * Tier B of the dial eval for the Claude app (docs/plans/2026-11-21-dial-app-eval-design.md, "Tier B"): each main
 * scenario of the catalog that runs in tier B, on the real daemon and devices process, through the tier B driver
 * (harness/appEvalDriver.ts).
 *
 * macOS and Linux. Every daemon has a throwaway home, its open, its home and the apps' stores checked inside its root
 * before it starts, the harness's recording `open` (HARNESS_OPEN_BIN) and the fake backend only. The real Claude app,
 * its store, `~/.claude`, `~/.codex` and this computer's daemon are never touched. The network guard runs in this process
 * and in every process of each daemon: a connection to anything but this machine fails the scenario, by host and port.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listed, scenariosFor } from '../src/testing/dialAppEval/catalog.js'
import { loadBaseline, SKIP_RATCHET_ENV, tierBVerdict } from '../src/testing/dialAppEval/grade.js'
import { readNetGuard } from '../src/testing/dialAppEval/netGuard.js'
import { collect, runScenario, uncaughtProbes, writeResults, type ScenarioRun } from '../src/testing/dialAppEval/runner.js'
import type { Platform, Scenario } from '../src/testing/dialAppEval/types.js'
import { underRoot } from '../src/testing/rootProcesses.js'
import { attaches, claudeSteps } from './harness/appEvalClaude.js'
import { TierBDriver } from './harness/appEvalDriver.js'

const WIN32 = process.platform === 'win32'
/** For the fake app's attach after a scenario's last step, on a loaded machine: the link's read, a resume, the mod's post. */
const ATTACHED_MS = 30_000
const HOST = process.platform as Platform
const SCENARIOS = WIN32 ? [] : scenariosFor('b', HOST).filter((s) => s.app === 'claude' && !s.heldOut)

describe.skipIf(WIN32)('the dial eval, tier B: the Claude app', () => {
  let driver: TierBDriver
  const runs: ScenarioRun[] = []
  beforeAll(() => { driver = new TierBDriver({ claude: claudeSteps }) })
  afterAll(async () => {
    if (process.env.DIAL_EVAL_OUT) writeResults(process.env.DIAL_EVAL_OUT, 'claude', collect(runs))
    // It throws naming each attempt off this machine not asserted on yet, the last daemon's as it closed among them.
    await driver?.close()
  })

  it('the network guard is in the core and the devices process, and a connection from the devices process to 192.0.2.1 fails the run naming it', async () => {
    const c1 = SCENARIOS.find((s) => s.id === 'C1')!
    await driver.start(c1, HOST)
    try {
      const file = driver.netGuardFile()
      const { loaded } = readNetGuard(file)
      expect(loaded.map((l) => l.process)).toEqual(expect.arrayContaining(['core', 'devices']))
      const devices = loaded.find((l) => l.process === 'devices')!
      appendFileSync(file, `${JSON.stringify({ kind: 'attempt', api: 'net', host: '192.0.2.1', port: 9, pid: devices.pid, process: 'devices' })}\n`)
    } finally {
      await driver.stop()
    }
    expect(driver.networkReached()).toEqual(['devices net 192.0.2.1:9'])
    // Given once.
    expect(driver.networkReached()).toEqual([])
  })

  it('a start fails whose core or devices process the guard is not in, whatever an older line of its file says', async () => {
    const c1 = SCENARIOS.find((s) => s.id === 'C1')!
    await driver.start(c1, HOST)
    await driver.stop()
    // The file as it would be had both processes started again without the guard: only others' lines.
    writeFileSync(driver.netGuardFile(), ['core', 'devices'].map((process) => `${JSON.stringify({ kind: 'loaded', pid: 1, process })}\n`).join(''))
    try {
      await expect(driver.start(c1, HOST)).rejects.toThrow('the network guard is not in the core process')
    } finally {
      await driver.stop()
    }
  })

  it("the watch and the fake app run in the daemon's root, where the cost counts what a scenario leaves running", async () => {
    const c1 = SCENARIOS.find((s) => s.id === 'C1')!
    await driver.start(c1, HOST)
    try {
      // The write starts the app.
      await driver.step(c1.steps[0] as Exclude<(typeof c1.steps)[number], { kind: 'wait' }>)
      const { d, children } = driver.lastWorld()
      const under = underRoot(d.root, await d.treeRoots()).map((row) => row.pid)
      expect(children.length).toBeGreaterThanOrEqual(2)
      expect(children.map((child) => child.pid).filter((pid) => !under.includes(pid!))).toEqual([])
    } finally {
      await driver.stop()
    }
  })

  it('a watch that ends before its scenario does fails the scenario, saying so', async () => {
    await driver.start(SCENARIOS.find((s) => s.id === 'C1')!, HOST)
    const watch = driver.lastWorld().children.find((child) => child.spawnargs.includes('watch'))!
    const exited = once(watch, 'exit')
    watch.kill('SIGKILL')
    await exited
    await expect(driver.stop()).rejects.toThrow('harness hardware watch ended before its scenario')
  })

  it("the fake Claude app killed with SIGKILL goes at once, its sessions with it, as the driver's last resort", async () => {
    const c10 = { ...SCENARIOS.find((s) => s.id === 'C10')!, fresh: true as const }
    await driver.start(c10, HOST)
    try {
      // Its sessions written, and a's Claude Code running.
      for (const step of c10.steps.slice(0, 2)) await driver.step(step as Exclude<typeof step, { kind: 'wait' }>)
      const { d, children } = driver.lastWorld()
      const app = children.find((child) => child.spawnargs.includes('process.stdin.resume()'))!
      const exited = once(app, 'exit')
      app.kill('SIGKILL')
      await exited
      expect(d.hookLog()).not.toMatch(/SessionEnd/)
    } finally {
      await driver.stop()
    }
  })

  it('a stop whose world failed to close still ends its cost, so the next scenario starts', async () => {
    const c1 = SCENARIOS.find((s) => s.id === 'C1')!
    await driver.start(c1, HOST)
    // A child of the scenario that refuses to be ended: the world's close throws on it.
    const stubborn = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1_000)'], { stdio: 'ignore' })
    const kill = stubborn.kill.bind(stubborn)
    stubborn.kill = () => { throw new Error('this child refuses to end') }
    driver.lastWorld().children.push(stubborn)
    try {
      await expect(driver.stop()).rejects.toThrow('refuses to end')
    } finally {
      kill('SIGKILL')
    }
    await driver.start(c1, HOST)
    await driver.stop()
  })

  it("an attempt off this machine made as the last daemon closes fails the driver's close, naming it", async () => {
    await driver.start(SCENARIOS.find((s) => s.id === 'C1')!, HOST)
    await driver.stop()
    const file = driver.netGuardFile()
    const devices = readNetGuard(file).loaded.find((l) => l.process === 'devices')!
    appendFileSync(file, `${JSON.stringify({ kind: 'attempt', api: 'net', host: '192.0.2.1', port: 9, pid: devices.pid, process: 'devices' })}\n`)
    await expect(driver.close()).rejects.toThrow('devices net 192.0.2.1:9')
    // The file's other tests on a driver of their own: the closed one has taken its guard off this process.
    driver = new TierBDriver({ claude: claudeSteps })
  })

  it('a scenario refused at its start is a run that says why, with nothing seen', async () => {
    const run = await runScenario(driver, { ...SCENARIOS.find((s) => s.id === 'C1')!, world: { chatgptInstalled: false } }, HOST)
    expect(run.error).toContain('no ChatGPT app')
    expect(driver.seen().frames).toEqual([])
  })

  it("a scenario on a daemon another ran on reads no earlier scenario's transcript or rollout", async () => {
    await runScenario(driver, SCENARIOS.find((s) => s.id === 'C6')!, HOST)
    const { d } = driver.lastWorld()
    const answers = (folder: string): string[] => readdirSync(folder, { recursive: true }).map(String).filter((name) => name.endsWith('.jsonl'))
    const rollouts = join(d.env.CODEX_HOME!, 'sessions')
    expect(answers(d.env.CLAUDE_PROJECTS_DIR!)).not.toEqual([])
    // A Codex session's rollout, as the ChatGPT app's steps leave one, and a Cursor agent's transcript, as the editors' do.
    mkdirSync(join(rollouts, '2026'), { recursive: true })
    writeFileSync(join(rollouts, '2026', 'rollout-2026-11-15T00-00-00-eval.jsonl'), '{}\n')
    const cursor = join(d.env.HOME!, '.cursor', 'projects')
    mkdirSync(join(cursor, 'eval', 'agent-transcripts', 'eval'), { recursive: true })
    writeFileSync(join(cursor, 'eval', 'agent-transcripts', 'eval', 'eval.jsonl'), '{}\n')
    await driver.start(SCENARIOS.find((s) => s.id === 'C1')!, HOST)
    try {
      expect(driver.lastWorld().d).toBe(d)
      expect(answers(d.env.CLAUDE_PROJECTS_DIR!)).toEqual([])
      expect(answers(rollouts)).toEqual([])
      expect(answers(cursor)).toEqual([])
    } finally {
      await driver.stop()
    }
  })

  it("a voice scenario runs on a daemon of its own while one of its sessions' last mod poll is one the devices still count", async () => {
    await runScenario(driver, SCENARIOS.find((s) => s.id === 'C7')!, HOST)
    const before = driver.lastWorld().d
    await runScenario(driver, SCENARIOS.find((s) => s.id === 'C8')!, HOST)
    expect(driver.lastWorld().d).not.toBe(before)
  })

  /**
   * The scenario run, its stop first waiting at most ATTACHED_MS for the fake app's attaches to be answered, at least
   * one. The attach follows the link's open read and the session's start, so it can come after the run's last settle;
   * and one past the devices' echo window (ATTACH_ECHO_MS), on the agent the dial shows, logs nothing (devices.ts
   * claudeAttached, cableSession.ts followLocal). So the wait is on the fake app's own record of it, not on a time or
   * the log; and on every attach posted, so a second still unanswered is not cut off by the stop.
   */
  const runAttached = (scenario: Scenario): Promise<ScenarioRun> => runScenario({
    tier: driver.tier,
    start: (s, platform) => driver.start(s, platform),
    step: (step) => driver.step(step),
    settle: (ms, until) => driver.settle(ms, until),
    seen: () => driver.seen(),
    gaps: () => driver.gaps(),
    stop: async () => {
      try {
        await driver.settle(ATTACHED_MS, () => {
          const posted = attaches(driver.lastWorld())
          return posted.length > 0 && posted.every(({ status }) => status !== undefined)
        })
      } finally {
        await driver.stop()
      }
    },
  }, scenario, HOST)
  /** One attach, of session a's own id, the devices' answer 204; none of an agent they do not list, no words sent to
   *  another session and no turn of the dial to another agent. */
  const attachedOnce = (run: ScenarioRun, scenario: Scenario): void => {
    expect(run.error).toBeUndefined()
    const world = driver.lastWorld()
    const { id } = scenario.sessions.find((s) => s.key === 'a')!
    expect(attaches(world)).toEqual([{ key: 'a', sessionId: id, status: 204 }])
    // Its own daemon, so its log is this scenario's alone.
    expect(world.d.log()).not.toContain('[device] attach · skipped · unknown agent')
    expect(run.wrongSends).toEqual([])
    const elsewhere = driver.seen().frames.filter(({ message }) => message.t === 'focus' && typeof message.agentId === 'string'
      && message.agentId !== '' && message.agentId !== world.agentId('a'))
    expect(elsewhere).toEqual([])
  }

  it('the fake Claude app attaches the session it resumes from its link, as the mod does for the session the app shows', async () => {
    // C8's resting, resumable session, tapped.
    const c8 = SCENARIOS.find((s) => s.id === 'C8')!
    const steps = [{ kind: 'claude.write' as const, sessions: ['a'] }, ...listed('claude', ['a']), { kind: 'tap' as const, session: 'a' }]
    attachedOnce(await runAttached({ ...c8, steps, fresh: true }), c8)
  })

  it('the fake Claude app attaches a running session its link opened, as its mod runs in that session', async () => {
    // C12's running session, not one the app resumes, tapped.
    const c12 = SCENARIOS.find((s) => s.id === 'C12')!
    const steps = [{ kind: 'claude.write' as const, sessions: ['a'] }, { kind: 'hook' as const, session: 'a', event: 'start' as const },
      ...listed('claude', ['a']), { kind: 'tap' as const, session: 'a' }]
    attachedOnce(await runAttached({ ...c12, steps, fresh: true }), c12)
  })

  it("a permission asked right before its turn stops is drawn first, so the stop's Enter answers it", async () => {
    const c7 = SCENARIOS.find((s) => s.id === 'C7')!
    const steps = [...c7.steps, { kind: 'hook' as const, session: 'a', event: 'turn-stop' as const }]
    const run = await runScenario(driver, { ...c7, steps, fresh: true }, HOST)
    expect(run.error).toBeUndefined()
    // Its own daemon, so its hook log is this scenario's alone.
    const { id } = c7.sessions.find((s) => s.key === 'a')!
    expect(driver.lastWorld().d.hookLog()).toMatch(new RegExp(`PermissionRequest session=${id} ran`))
  })

  it('the dial unplugged shows nothing, and its glass starts afresh when plugged in again', async () => {
    await runScenario(driver, SCENARIOS.find((s) => s.id === 'C11')!, HOST)
    const { steps, faces } = driver.seen()
    const replug = steps.find((s) => s.kind === 'replug')!.at
    expect(faces.filter((f) => f.at < replug).at(-1)).toEqual({ at: expect.any(Number), page: '', tiles: [], active: null, refused: 0 })
  })

  it("a resume the fake Claude app could not start fails its scenario, saying why, and not the file", async () => {
    const c8 = SCENARIOS.find((s) => s.id === 'C8')!
    // A title no process's environment can hold: its Claude Code cannot be started.
    const sessions = c8.sessions.map((s) => s.key === 'a' ? { ...s, title: 'Eval \0' } : s)
    const steps = [{ kind: 'claude.write' as const, sessions: ['a'] }, ...listed('claude', ['a']), { kind: 'tap' as const, session: 'a' }]
    const run = await runScenario(driver, { ...c8, sessions, steps }, HOST)
    expect(run.error).toMatch(/null bytes/)
  })

  it.for(SCENARIOS)('$id: $title', async (scenario) => {
    const began = Date.now()
    const run = await runScenario(driver, scenario, HOST)
    // Kept before any assertion, so a scenario that fails one is still in the results and the baseline's verdict.
    runs.push(run)
    expect(run.error).toBeUndefined()
    console.log(`[dial eval] ${scenario.id}: ${Date.now() - began} ms`)
    expect(driver.networkReached()).toEqual([])
    expect(run.wrongSends).toEqual([])
    expect(uncaughtProbes(run)).toEqual([])
  })

  // The eval command judges the ratchet itself, over every file's results (run.ts).
  it.skipIf(process.env[SKIP_RATCHET_ENV] === '1')("matches this platform's baseline", () => {
    const baseline = loadBaseline()
    expect(baseline).not.toBeNull()
    const verdict = tierBVerdict(collect(runs), baseline!, HOST)
    expect(verdict.ok, verdict.message).toBe(true)
  })
})
