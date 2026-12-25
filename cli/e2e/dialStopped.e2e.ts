/**
 * A Claude Code or Codex turn whose engine died with no end (docs/plans/2026-12-16-turn-without-end-design.md, #5545), on
 * the real daemon: fake engines in Harness panes and, outside a pane, in a terminal tab under an interactive shell
 * (outsideAgent.ts openTab, in Ghostty by its hints), a fake dial that says `needs` beside an older round dial, and the
 * daemon signed in to a fake backend, so the day counts are written:
 * - in a pane, Ctrl-C twice mid-turn, the app's cancel and then a SIGKILL, a pane closed mid-turn, a quit at the prompt
 *   (also while a background subagent runs past the lead's Stop), a kill while the turn's end is held for a Stop that has
 *   not come, and a quit at the prompt of the conversation opened again after its stop: no row, no `turn.error` with the
 *   line, no count;
 * - in a pane, an engine SIGKILLed mid-turn, or sent SIGTERM with its pane alive: one row `Stopped mid-turn` on the shell
 *   the pane keeps and one ring, the older dial one `turn.error`, and its count; a tap on the row opens the shell and
 *   closes it;
 * - outside, Ctrl-C twice mid-turn, a tab closed mid-turn, a quit at the prompt, Esc and then a SIGKILL (Codex's of a
 *   release with no Interrupt hook, so its transcript alone tells the stop), and (Claude Code) a SIGKILL while its
 *   background subagent runs past the lead's Stop and a Claude Code that tmux runs with no shell between, killed with its
 *   pane: nothing; a Claude Code SIGKILLed mid-turn and a Codex whose native child is SIGKILLed under its npm launcher:
 *   the same as in a pane, the row closing when the tab's shell goes;
 * - outside, a Codex turn that fails on capacity and one on its usage limit, which Codex ends in its rollout with no Stop
 *   (#5547): one ring each, from the rollout, in Codex's words or as the usage row, and no row once quit at the prompt;
 * - in a pane, a Claude Code turn the API failed as overloaded, which Claude Code ends with a StopFailure and no Stop
 *   (#5620): one `turn.error` in its card's words and no recap.
 * Nothing is read as absent by waiting: each case that rings nothing ends with a control, an agent killed mid-turn after
 * its quits, whose row comes after anything they could have made. In a pane, the test sees each quit's `agent_deleted`
 * before it kills the control, and the devices service reads the core's frames on one link, in the order the core sent
 * them, making a stop's row as it reads its frame. Outside, each look judges the sessions it knows in the order they came,
 * and tells their stops in that order, so a quit is judged no later than the control, and before it within one look.
 * The observed source looks at the processes every 30 s; a test does not wait for that: it makes a look come at once
 * (`looked`).
 * No daemon log line holds a session id, a transcript path or an agent id.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { observedAgentId } from '../src/cable/hosts/observed.js'
import { QUOTA_CASES } from '../src/cable/__fixtures__/quotaStops.js'
import { QUOTA_ROW_ID, STOPPED_LINE, STOPPED_ROW_ID } from '../src/cable/needs.js'
import { DIAL_USAGE_FILE } from '../src/lib/dialUsageContract.js'
import { startTimes } from '../src/testing/spawnedRuns.js'
import { LocalClient, type Frame } from './harness/client.js'
import { fakeEngineShim, IsolatedDaemon, until } from './harness/daemon.js'
import { Desk, untilUnplugged } from './harness/desk.js'
import { acrossDays } from './harness/dialUsageDays.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import type { DialMessage, FakeDial } from './harness/fakeDial.js'
import { closeTab, gone, killTab, openTab, typeInto, type Tab } from './harness/outsideAgent.js'
import { InOwnTmux, tabClient } from './harness/ownTmux.js'

type Engine = 'claude' | 'codex'
type Row = Record<string, unknown>
const engines: Engine[] = ['claude', 'codex']

/** The machine the daemon signs in as: the dial's day counts are written only while signed in. */
const ME: FakeMachine = { machineId: 'd5'.repeat(16), computerId: 'e2e-dial-stopped-computer', name: 'Fixture', token: 'e2e-dial-stopped-token' }
/** A round dial older than `needs`, and one that says it. */
const OLD_ROUND = { appFilter: 'v1', questionTier: 'v1' }
const ROUND = { needs: 'v1', ...OLD_ROUND }
/** The app an outside agent's tab is in, by its hints. */
const GHOSTTY = { TERM_PROGRAM: 'ghostty' }
const SEEN_MS = 60_000
const TURN_MS = 45_000
/** The usage file is written at most every 5 s. */
const COUNTED_MS = 30_000
/** The words the fake Codex's `!fail capacity` and `!fail usage` end their turns on, and the usage row's line. */
const CAPACITY = QUOTA_CASES.find((c) => c.row === 'Codex selected model at capacity')!.text
const USAGE = QUOTA_CASES.find((c) => c.row === 'Codex no time')!

const isTurn = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId
const said = (agentId: string, words: string) => (frame: Frame) =>
  isTurn('text_delta', agentId)(frame) && String(frame.payload?.content ?? '').includes(words)
const rowsOf = (frame: DialMessage): Row[] => (frame.items ?? []) as Row[]
const needsFrames = (dial: FakeDial, since = 0): DialMessage[] => dial.messages.slice(since).filter((m) => m.t === 'needs')
/** Every stopped row's id the dial was ever sent, in the order they came. */
const stoppedIds = (dial: FakeDial): unknown[] =>
  [...new Set(needsFrames(dial).flatMap(rowsOf).filter((row) => row.text === STOPPED_LINE).map((row) => row.id))]
/** The frames in which that row rang. */
const rings = (dial: FakeDial, id: unknown): number =>
  needsFrames(dial).filter((frame) => rowsOf(frame).some((row) => row.id === id && row.ring !== undefined)).length
/** The older dial's failed turns in the stopped row's words. */
const stoppedErrors = (old: FakeDial): DialMessage[] => old.messages.filter((m) => m.t === 'turn.error' && m.message === STOPPED_LINE)
/** The stopped row at [key]: the shell a pane kept, or the outside agent. */
const stoppedRow = async (dial: FakeDial, key: string): Promise<Row> => {
  const test = (row: Row) => row.text === STOPPED_LINE && row.agentId === key
  return rowsOf(await dial.next((m) => m.t === 'needs' && rowsOf(m).some(test), SEEN_MS, 'the stopped row')).find(test)!
}
/** The first needs frame since [since] without that row. */
const rowGone = (dial: FakeDial, id: unknown, since: number): Promise<DialMessage> =>
  dial.next((m) => m.t === 'needs' && !rowsOf(m).some((row) => row.id === id), SEEN_MS, 'the row gone', since)
/** The agents the dial's list holds now, asked for as a dial that rebooted with its port open does. */
const listNow = async (dial: FakeDial): Promise<unknown[]> => {
  const since = dial.messages.length
  dial.send({ t: 'agents.list' })
  const end = dial.messages.indexOf(await dial.next((m) => m.t === 'agents.end', SEEN_MS, 'the list', since))
  const begin = dial.messages.slice(0, end).map((m) => m.t).lastIndexOf('agents.begin')
  return dial.messages.slice(begin, end).filter((m) => m.t === 'agent').map((m) => m.id)
}

/** An agent in a Harness pane: its id, its conversation, its pane, and its engine's process (Codex's native child). */
interface Pane { engine: Engine; agentId: string; sessionId: string; tmuxPane: string; pid: number }
/** An agent in a terminal tab under its shell, outside Harness: its dial id, its conversation, its engine's process
 *  (Codex's native child, under its npm launcher) and when it started, and its tab. */
interface InTab { engine: Engine; id: string; sessionId: string; pid: number; started?: string; tab: Tab }

/** The engine's process killed while it is still the one the test started: a tab's close kills Codex's launcher, which
 *  leaves its native child. */
function killEngine(agent: InTab): void {
  if (agent.started !== undefined && startTimes([agent.pid]).get(agent.pid) === agent.started) process.kill(agent.pid, 'SIGKILL')
}

describe('a turn whose engine died with no end', () => {
  let daemon: IsolatedDaemon | undefined
  let desk: Desk | undefined
  let backend: FakeBackend | undefined
  let window: LocalClient | undefined
  const tabs: InTab[] = []
  /** What else a test opened, closed before its daemon. */
  const closing: Array<() => Promise<void>> = []
  afterEach(async () => {
    // Every step runs whatever an earlier one threw, so nothing of a failed test outlives it; the first fault is thrown.
    const faults: unknown[] = []
    const step = async (what: () => unknown): Promise<void> => {
      try { await what() } catch (fault) { faults.push(fault) }
    }
    // The release files of a subagent loop or a held Stop: an engine killed under them leaves them waiting.
    const d = daemon
    if (d) for (const name of ['scout.release', 'held-stop.release']) await step(() => writeFileSync(join(d.engineConfig.root, name), 'go'))
    for (const agent of tabs.splice(0)) await step(async () => {
      killEngine(agent)
      await closeTab(agent.tab, agent.id)
    })
    for (const close of closing.splice(0)) await step(close)
    await step(() => window?.close())
    await step(() => desk?.close())
    await step(() => daemon?.close())
    await step(() => backend?.close())
    window = undefined
    desk = undefined
    daemon = undefined
    backend = undefined
    if (faults.length) throw faults[0]
  })

  /** A daemon of its own, signed in, a dial that says `needs` and an older one on its desk, and a window. */
  const fresh = async (): Promise<{ d: IsolatedDaemon; dial: FakeDial; old: FakeDial; window: LocalClient }> => {
    const relay = backend = await FakeBackend.start()
    relay.addMachine(ME)
    const d = daemon = await IsolatedDaemon.create({ env: {
      CABLE_DISABLE: 'false', BACKEND_WS_URL: relay.wsUrl, WEB_URL: relay.httpUrl, ADAPTER_COMPUTER_ID: ME.computerId,
    } })
    const file = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = file
    writeFileSync(file, '[]')
    desk = new Desk(file)
    writeFileSync(join(d.root, 'auth', 'session.json'), JSON.stringify({ version: 1, accessToken: ME.token,
      autonomousEnv: 'prod', computerId: ME.computerId, machineId: ME.machineId,
      expiresAt: Date.now() + 30 * 24 * 3600_000, updatedAt: Date.now(), signInEpoch: 'e2e',
    }), { mode: 0o600 })
    onTestFailed(() => {
      console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`)
      console.log(`---- hooks the engines ran\n${d.hookLog().split('\n').slice(-60).join('\n')}`)
    })
    await d.start()
    // An engine started by hand reads its hooks once, as it starts: they must be in by then.
    await d.hooksInstalled(['claude', 'codex'])
    const dial = await plugged(desk, ROUND, 'E2E-A', 'e2:e0:00:00:00:1a')
    const old = await plugged(desk, OLD_ROUND, 'E2E-B', 'e2:e0:00:00:00:1b')
    window = await LocalClient.connect(d, { machineId: ME.machineId })
    return { d, dial, old, window }
  }
  const plugged = async (theDesk: Desk, capabilities: Record<string, string>, serial: string, mac: string): Promise<FakeDial> => {
    const dial = await theDesk.plug(serial, mac, capabilities)
    await dial.next((m) => m.t === 'welcome', SEEN_MS, 'a welcome')
    await dial.next((m) => m.t === 'agents.end', SEEN_MS, 'the first list')
    return dial
  }
  const listed = (dial: FakeDial, agentId: string, since = 0): Promise<DialMessage> =>
    dial.next((m) => m.t === 'agent' && m.id === agentId, SEEN_MS, 'the agent listed', since)

  /** The count of [metric] in the devices' usage file, over every day of the run. */
  const counted = (d: IsolatedDaemon, metric: string): number => {
    const file = join(d.dataDir, DIAL_USAGE_FILE)
    if (!existsSync(file)) return 0
    return acrossDays((JSON.parse(readFileSync(file, 'utf8')) as { days: Record<string, Record<string, number>> }).days)[metric] ?? 0
  }
  /** Once the file says [metric] [times] times, it says no more: a count comes with its row, and the rows are read first. */
  const countedAs = async (d: IsolatedDaemon, metric: string, times = 1): Promise<void> => {
    await until(`${metric} in the usage file`, () => counted(d, metric) >= times || null, COUNTED_MS, 100)
    expect(counted(d, metric)).toBe(times)
  }
  /** No line the devices log of a stop, or of the outside agents they watch, holds any of [names]: an agent's id, a
   *  shell's, a session's (which names its transcript). Other parts of the daemon log a pane's agent id whole (`[agent]
   *  create`, `[inject] … target=`, `[cable] … terminal activity`): not this feature's lines. */
  const logHolds = (d: IsolatedDaemon, ...names: string[]): void => {
    expect(d.log().split('\n').filter((line) => /\[(device|observed)\]/.test(line) && names.some((name) => line.includes(name)))).toEqual([])
  }
  /** The `[device] stopped · …` lines of the daemon's log at making, in fixed words. */
  const madeLines = (d: IsolatedDaemon): string[] =>
    d.log().split('\n').flatMap((line) => /\[device\] stopped · (claude|codex) · .*$/.exec(line)?.[0] ?? [])

  /** The engine's process, by the SessionStart it ran for [sessionId] after the hook log was [from] long. */
  const enginePid = (d: IsolatedDaemon, engine: Engine, sessionId: string, from = 0, source = 'startup'): Promise<number> =>
    until(`the ${engine} of ${sessionId.slice(0, 8)} to run its SessionStart hook`, () => {
      const ran = new RegExp(`${engine} pid=(\\d+) SessionStart\\(${source}\\) session=${sessionId} ran`).exec(d.hookLog().slice(from))
      return ran ? Number(ran[1]) : null
    }, 30_000, 100)
  /** Whether the hook for [event] ran for that session since the hook log was [from] long, [times] times. */
  const ran = (d: IsolatedDaemon, engine: Engine, event: string, sessionId: string, times = 1, from = 0): boolean =>
    (d.hookLog().slice(from).match(new RegExp(`${engine} pid=\\d+ ${event}\\S* session=${sessionId} ran`, 'g'))?.length ?? 0) >= times
  /** The interrupt keys ([key]: `C-c` or `Escape`) the engine of [pid] took (fakeEngine.mjs notes each in `interrupts`). */
  const interrupts = (d: IsolatedDaemon, key: string, pid: number): number => {
    const file = join(d.engineConfig.root, 'interrupts')
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((line) => line === `${key} ${pid}`).length : 0
  }
  /** Ctrl-C twice, as a person quits: the second once the engine took the first, within the second both CLIs allow. */
  const ctrlCTwice = async (d: IsolatedDaemon, pid: number, press: () => Promise<void>): Promise<void> => {
    const before = interrupts(d, 'C-c', pid)
    await press()
    await until('the first Ctrl-C taken', () => interrupts(d, 'C-c', pid) > before || null, 10_000, 20)
    await press()
  }

  /** [engine] in a Harness pane, made as the window makes one, bound to its conversation and listed on the dial. */
  const inPane = async (d: IsolatedDaemon, dial: FakeDial, engine: Engine, folder: string): Promise<Pane> => {
    const cwd = join(d.projectsDir, folder)
    mkdirSync(cwd, { recursive: true })
    const created = await window!.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    const bound = await until(`${folder} to bind its conversation`, async () => {
      const { agents } = await window!.request<{ agents: Array<Record<string, unknown>> }>('agents_list', { includeStopped: true }, 30_000)
      const found = agents.find((agent) => agent.id === agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, SEEN_MS, 500)
    // The devices know its engine by the dial's list once the core no longer lists it.
    await listed(dial, agentId)
    const sessionId = String(bound.sessionId)
    return { engine, agentId, sessionId, tmuxPane: String(bound.tmuxPane), pid: await enginePid(d, engine, sessionId) }
  }
  /** A turn under way that the engine never ends by itself (`!hold`). */
  const holding = async (pane: Pane): Promise<void> => {
    const started = window!.next(isTurn('turn_started', pane.agentId), TURN_MS, `${pane.engine}'s held turn`)
    window!.send('message', { agentId: pane.agentId, content: '!hold' })
    await started
  }
  /** Its engine gone from the pane: the shell that keeps the pane, if it lives. */
  const deleted = (agentId: string): Promise<string | undefined> =>
    window!.next((frame) => frame.type === 'agent_deleted' && frame.payload?.agentId === agentId, SEEN_MS, 'agent_deleted')
      .then((frame) => frame.payload?.successor as string | undefined)
  /** Typed at the pane's prompt, then Enter, as a person types it. */
  const typed = async (d: IsolatedDaemon, pane: string, text: string): Promise<void> => {
    await d.tmux.run('send-keys', '-t', pane, '-l', text)
    await d.tmux.run('send-keys', '-t', pane, 'Enter')
  }
  /** The engine killed with [signal] mid-turn, and the row made on the shell it left; the shell's id and the row. */
  const killedInPane = async (dial: FakeDial, pane: Pane, signal: NodeJS.Signals = 'SIGKILL'): Promise<{ shell: string; row: Row }> => {
    await holding(pane)
    const left = deleted(pane.agentId)
    process.kill(pane.pid, signal)
    const shell = await left
    expect(shell, 'the shell that keeps the pane').toBeTruthy()
    return { shell: shell!, row: await stoppedRow(dial, shell!) }
  }

  /**
   * [engine] in a tab of Ghostty under an interactive shell, as a person starts it there: Claude Code is the shell's job;
   * Codex is its npm launcher, whose native child runs the hooks. Started from [command], the daemon's own fake by
   * default. Listed on the dial.
   */
  const inTab = async (d: IsolatedDaemon, dial: FakeDial, engine: Engine, folder: string, command?: string): Promise<InTab> => {
    const cwd = join(d.projectsDir, folder)
    mkdirSync(cwd, { recursive: true })
    const from = d.hookLog().length
    const tab = await openTab(d, cwd, { ...d.env, TERM: 'xterm-256color', ...GHOSTTY },
      [command ?? (engine === 'claude' ? d.env.CLAUDE_PATH! : d.env.CODEX_PATH!)], { shell: true })
    const started = await until(`${folder} to run its SessionStart hook`, () => {
      const match = new RegExp(`${engine} pid=(\\d+) SessionStart\\(startup\\) session=(\\S+) ran`).exec(d.hookLog().slice(from))
      return match ? { pid: Number(match[1]), sessionId: match[2]! } : null
    }, 30_000, 100)
    const agent: InTab = { engine, id: observedAgentId(engine, started.sessionId), sessionId: started.sessionId, pid: started.pid,
      started: startTimes([started.pid]).get(started.pid), tab }
    tabs.push(agent)
    if (engine === 'claude') expect(agent.pid, 'Claude Code is the shell\'s job').toBe(tab.pid)
    else expect(agent.pid, 'Codex runs under its launcher').not.toBe(tab.pid)
    await listed(dial, agent.id)
    return agent
  }
  /**
   * Claude Code that tmux runs itself, with no shell between (`tmux new-window claude`), in a window of a session the
   * person opened on the daemon's private server and attached from a Ghostty tab, so its first hook finds that client:
   * the session's first window keeps the session and the server after its pane goes. Its turn under way and listed on
   * the dial.
   */
  const inTmuxWindow = async (d: IsolatedDaemon, dial: FakeDial): Promise<InOwnTmux> => {
    await d.tmux.run('new-session', '-d', '-s', 'person', '-c', d.projectsDir, '/bin/sh')
    const client = await tabClient(d, 'person', 'ghostty')
    // Before the server goes with the daemon.
    closing.push(() => client.close())
    const agent = await InOwnTmux.startIn(d, 'person', 'tmux-window')
    expect(Number(await d.tmux.run('display-message', '-p', '-t', agent.pane, '#{pane_pid}')), 'tmux runs Claude Code itself').toBe(agent.pid)
    await listed(dial, agent.id)
    await agent.type('!hold')
    await until('claude\'s turn under way', () => ran(d, 'claude', 'UserPromptSubmit', agent.sessionId) || null, TURN_MS, 50)
    return agent
  }
  /** Typed into the tab, as a person types it. */
  const keys = (agent: InTab, text: string): void => typeInto(agent.tab.process, text)
  /** A turn under way that the engine never ends by itself (`!hold`), its prompt hook heard. */
  const underWay = async (d: IsolatedDaemon, agent: InTab): Promise<void> => {
    keys(agent, '!hold\r')
    await until(`${agent.engine}'s turn under way`, () => ran(d, agent.engine, 'UserPromptSubmit', agent.sessionId) || null, TURN_MS, 50)
  }
  /** A turn that ended, its Stop hook heard. */
  const finished = async (d: IsolatedDaemon, agent: InTab, prompt: string): Promise<void> => {
    keys(agent, `${prompt}\r`)
    await until(`${agent.engine}'s turn to end`, () => ran(d, agent.engine, 'Stop', agent.sessionId) || null, TURN_MS, 50)
  }
  /** Its process gone. */
  const ended = (engine: Engine, pid: number): Promise<unknown> => until(`${engine} ${pid} to end`, () => gone(pid) || null, 30_000, 50)
  /**
   * One look of the observed source at the processes, which notes the place each session runs in and judges each one
   * gone: it looks every 30 s, and once a second after the SessionEnd of a Claude Code outside that quits at its prompt
   * (devices.ts lookLater). A witness does that, and that look takes it off the dial's list, which tells it happened.
   */
  const looked = async (d: IsolatedDaemon, dial: FakeDial): Promise<void> => {
    const witness = await inTab(d, dial, 'claude', 'witness')
    expect(await listNow(dial)).toContain(witness.id)
    keys(witness, '!exit\r')
    await ended('claude', witness.pid)
    await until('a look at the processes', async () => !(await listNow(dial)).includes(witness.id) || null, SEEN_MS, 500)
  }

  it.each(engines)('%s in a Harness pane: Ctrl-C twice mid-turn, the app\'s cancel then a SIGKILL, the pane closed mid-turn, and a quit at the prompt after a finished turn ring nothing; a SIGKILL mid-turn rings once on its shell, the older dial one turn.error, its count, and a tap on the row opens the shell and closes the row', async (engine) => {
    const { d, dial, old, window } = await fresh()
    const twice = await inPane(d, dial, engine, `twice-${engine}`)
    const cancelled = await inPane(d, dial, engine, `cancelled-${engine}`)
    const closed = await inPane(d, dial, engine, `closed-${engine}`)
    const quit = await inPane(d, dial, engine, `quit-${engine}`)
    const control = await inPane(d, dial, engine, `control-${engine}`)

    await holding(twice)
    const twiceLeft = deleted(twice.agentId)
    await ctrlCTwice(d, twice.pid, async () => { await d.tmux.run('send-keys', '-t', twice.tmuxPane, 'C-c') })
    expect(await twiceLeft, 'the pane keeps its shell').toBeTruthy()

    // The person stopped the turn: Claude Code's closes as the cancel comes; Codex's once its screen shows the turn over,
    // or once Codex ends after the key, before its screen could say so (#6135). Either way the engine's death once it took
    // the key is no stop.
    await holding(cancelled)
    window.send('cancel', { agentId: cancelled.agentId })
    // Codex's Stop is Esc, read from its screen (#6069); Claude Code's is Ctrl-C.
    await until('the cancel\'s key taken', () => interrupts(d, engine === 'codex' ? 'Escape' : 'C-c', cancelled.pid) > 0 || null, 10_000, 20)
    const cancelledLeft = deleted(cancelled.agentId)
    process.kill(cancelled.pid, 'SIGKILL')
    expect(await cancelledLeft, 'the pane keeps its shell').toBeTruthy()

    await holding(closed)
    const closedLeft = deleted(closed.agentId)
    await d.tmux.run('kill-pane', '-t', closed.tmuxPane)
    await closedLeft

    await window.turn(quit.agentId, 'a finished turn', TURN_MS)
    const quitLeft = deleted(quit.agentId)
    await typed(d, quit.tmuxPane, '!exit')
    expect(await quitLeft, 'the pane keeps its shell').toBeTruthy()

    const { shell, row } = await killedInPane(dial, control)
    expect(row).toMatchObject({ id: expect.stringMatching(STOPPED_ROW_ID), agentId: shell, engine, text: STOPPED_LINE, kind: 'pane', act: '', where: 'Tim', ring: true })
    expect(stoppedIds(dial)).toEqual([row.id])
    // The older dial is told of the agent it knew, as one failed turn.
    await old.next((m) => m.t === 'turn.error' && m.agentId === control.agentId, SEEN_MS, 'the control\'s turn.error')
    expect(stoppedErrors(old).map((m) => m.agentId)).toEqual([control.agentId])
    await countedAs(d, `dial_stopped_${engine}_pane`)
    expect(madeLines(d)).toEqual([`[device] stopped · ${engine} · pane · rang`])

    // The window's tab holds the shell the pane kept, as Desktop's does once the engine left it.
    window.send('app_swarms', { active: 't1', swarms: [{ id: 't1', name: 'Tab', agentIds: [shell], panes: 1 }], tiles: [] })
    window.send('app_panes', { agentIds: [shell], foreground: true })
    // The dial's turn to it reaches the window once the devices have the window's tab: the tap after it is a window's.
    const turned = window.frames.length
    await dial.turnUntil(shell, 'dial_focus', () => window.frames.slice(turned).find((f) => f.type === 'dial_focus' && f.payload?.agentId === shell))
    const since = window.frames.length
    const at = dial.messages.length
    dial.send({ t: 'agent.open', agentId: shell, id: row.id })
    expect((await window.waitFor((f) => f.type === 'dial_open', 15_000, 'dial_open', since)).payload?.agentId).toBe(shell)
    await rowGone(dial, row.id, at)
    await until('the close in the daemon\'s log', () => d.log().includes('[device] stopped · closed · opened') || null, 30_000, 50)

    expect(stoppedIds(dial)).toEqual([row.id])
    expect(rings(dial, row.id)).toBe(1)
    expect(stoppedErrors(old)).toHaveLength(1)
    logHolds(d, ...[twice, cancelled, closed, quit, control].flatMap((pane) => [pane.agentId, pane.sessionId]), shell)
  }, 240_000)

  // The held end (the leader's Q1 b): an end read and held for its Stop is the turn's end. Claude Code only: Codex runs no
  // subagent hook, and writes its end after its Stop, so a held Codex Stop leaves its turn unread and open. A foreground
  // subagent has no directive (`!spawn` is background only): the state it leaves, a turn open with its end unread, is the
  // `!hold` kill. The window's Open of an archived conversation is `agent_resume`: the resumed engine reads the stopped
  // turn's open start in its transcript, and a quit at its prompt before any new prompt ends no turn of its own. A SIGTERM
  // with the pane alive is a stop as a SIGKILL is (Q2 a); it is the control here.
  it('claude in a Harness pane: a quit while its background subagent runs past the lead\'s Stop, a SIGKILL while its end waits for its Stop, and a quit at the prompt of a conversation opened again after its stop ring nothing; a SIGKILL mid-turn and a SIGTERM mid-turn ring once each', async () => {
    const { d, dial, old } = await fresh()
    const spawned = await inPane(d, dial, 'claude', 'spawn')
    const held = await inPane(d, dial, 'claude', 'held')
    const reopened = await inPane(d, dial, 'claude', 'reopened')
    const control = await inPane(d, dial, 'claude', 'sigterm')
    // Its turns then end by hook, as hookStatus.e2e.ts's setUp has them.
    for (const pane of [spawned, held]) await window!.turn(pane.agentId, 'a first plain turn', TURN_MS)

    const answered = window!.next(said(spawned.agentId, 'started scout in the background'), TURN_MS, 'the lead\'s answer')
    window!.send('message', { agentId: spawned.agentId, content: '!spawn scout' })
    await answered
    await until('the lead\'s own Stop to run', () => ran(d, 'claude', 'Stop', spawned.sessionId, 2) || null, TURN_MS, 50)
    const spawnedLeft = deleted(spawned.agentId)
    await typed(d, spawned.tmuxPane, '!exit')
    expect(await spawnedLeft, 'the pane keeps its shell').toBeTruthy()

    const heldAnswer = window!.next(said(held.agentId, '!heldstop'), TURN_MS, 'the held turn\'s answer')
    window!.send('message', { agentId: held.agentId, content: '!heldstop' })
    await heldAnswer
    // A round trip after the answer: its end is read by then, and its Stop has not reached the daemon.
    await window!.request('agents_list', {}, 30_000)
    expect(ran(d, 'claude', 'Stop', held.sessionId, 2), 'its Stop held').toBe(false)
    const heldLeft = deleted(held.agentId)
    process.kill(held.pid, 'SIGKILL')
    expect(await heldLeft, 'the pane keeps its shell').toBeTruthy()

    const first = await killedInPane(dial, reopened)
    expect(stoppedIds(dial)).toEqual([first.row.id])
    const from = d.hookLog().length
    const opened = await window!.request('agent_resume', { agentId: reopened.agentId }, 90_000)
    expect(opened.error, JSON.stringify(opened)).toBeUndefined()
    const back = await until('the conversation open again', async () => {
      const { agents } = await window!.request<{ agents: Array<Record<string, unknown>> }>('agents_list', { includeStopped: true }, 30_000)
      const found = agents.find((agent) => agent.id === reopened.agentId)
      return found?.status === 'active' && found.sessionId === reopened.sessionId && found.tmuxPane ? found : null
    }, SEEN_MS, 500)
    await enginePid(d, 'claude', reopened.sessionId, from, 'resume')
    // The devices know it again, as the dial's list asked for now says. No push need come: when the list without it was
    // not sent before it came back (cableSession.ts holds pushes back), the list the dial holds names it already.
    await until('the conversation listed again', async () => (await listNow(dial)).includes(reopened.agentId) || null, SEEN_MS, 500)
    const left = deleted(reopened.agentId)
    await typed(d, String(back.tmuxPane), '!exit')
    const again = await left

    const { shell, row } = await killedInPane(dial, control, 'SIGTERM')
    expect(row).toMatchObject({ agentId: shell, engine: 'claude', text: STOPPED_LINE, kind: 'pane', ring: true })
    expect(stoppedIds(dial)).toEqual([first.row.id, row.id])
    expect(rings(dial, first.row.id)).toBe(1)
    expect(rings(dial, row.id)).toBe(1)
    await old.next((m) => m.t === 'turn.error' && m.agentId === control.agentId, SEEN_MS, 'the control\'s turn.error')
    expect(stoppedErrors(old).map((m) => m.agentId)).toEqual([reopened.agentId, control.agentId])
    await countedAs(d, 'dial_stopped_claude_pane', 2)
    expect(madeLines(d)).toEqual(['[device] stopped · claude · pane · rang', '[device] stopped · claude · pane · rang'])
    writeFileSync(join(d.engineConfig.root, 'scout.release'), 'go')
    writeFileSync(join(d.engineConfig.root, 'held-stop.release'), 'go')
    logHolds(d, ...[spawned, held, reopened, control].flatMap((pane) => [pane.agentId, pane.sessionId]), first.shell, shell,
      ...(again ? [again] : []))
  }, 240_000)

  it.each(engines)('%s outside, in a terminal tab under its shell: Ctrl-C twice mid-turn, the tab closed mid-turn, a quit at the prompt, Esc then a SIGKILL, and (Claude Code) a SIGKILL while its background subagent runs and a tmux pane that runs it with no shell between closed mid-turn ring nothing; a SIGKILL mid-turn rings once on its agent, the older dial one turn.error, its count, and the row closes when the tab\'s shell goes', async (engine) => {
    const { d, dial, old } = await fresh()
    const twice = await inTab(d, dial, engine, `twice-${engine}`)
    const closed = await inTab(d, dial, engine, `closed-${engine}`)
    const quit = await inTab(d, dial, engine, `quit-${engine}`)
    // Codex's Interrupt hook tells the stop before its transcript does: a release without one leaves the final read of
    // the transcript its only guard, as Claude Code's is.
    let escapedFrom: string | undefined
    if (engine === 'codex') {
      escapedFrom = join(d.root, 'codex-no-interrupt', 'codex')
      mkdirSync(join(d.root, 'codex-no-interrupt'), { recursive: true })
      writeFileSync(escapedFrom, fakeEngineShim('codex', { ...d.engineConfig, withoutHooks: ['Interrupt'] }), { mode: 0o755 })
    }
    const escaped = await inTab(d, dial, engine, `escaped-${engine}`, escapedFrom)
    const spawned = engine === 'claude' ? await inTab(d, dial, engine, 'spawn') : undefined
    // No interactive shell holds it: tmux's server started it and outlives its pane, and a place is an interactive shell.
    const windowed = engine === 'claude' ? await inTmuxWindow(d, dial) : undefined
    const control = await inTab(d, dial, engine, `control-${engine}`)
    for (const agent of [twice, closed, escaped, control]) await underWay(d, agent)
    await finished(d, quit, 'a finished turn')
    if (spawned) {
      keys(spawned, '!spawn scout\r')
      // The lead's own Stop, heard while its subagent runs on.
      await until('the lead\'s own Stop to run', () => ran(d, 'claude', 'Stop', spawned.sessionId) || null, TURN_MS, 50)
    }
    // Every one of them is seen in its place before it goes, so each would be a stop if it were one.
    await looked(d, dial)

    await ctrlCTwice(d, twice.pid, async () => keys(twice, '\x03'))
    await ended(engine, twice.pid)
    // The tab gone at once, its shell and its engine with it: Codex's native child too, which its launcher's end leaves.
    killTab(closed.tab)
    killEngine(closed)
    await ended(engine, closed.pid)
    keys(quit, '!exit\r')
    await ended(engine, quit.pid)
    // The person stopped the turn, then the engine died with its shell alive: its transcript tells the stop.
    keys(escaped, '\x1b')
    await until('the Esc taken', () => interrupts(d, 'Escape', escaped.pid) > 0 || null, 10_000, 20)
    process.kill(escaped.pid, 'SIGKILL')
    await ended(engine, escaped.pid)
    if (spawned) {
      // Its turn's end heard, the engine dies with its shell alive while its subagent runs.
      process.kill(spawned.pid, 'SIGKILL')
      await ended(engine, spawned.pid)
    }
    if (windowed) {
      await d.tmux.run('kill-pane', '-t', windowed.pane)
      await ended(engine, windowed.pid)
    }

    process.kill(control.pid, 'SIGKILL')
    await looked(d, dial)
    const row = await stoppedRow(dial, control.id)
    expect(row).toMatchObject({ id: expect.stringMatching(STOPPED_ROW_ID), agentId: control.id, engine, text: STOPPED_LINE, kind: 'pane', act: '', where: 'Ghostty', ring: true })
    expect(stoppedIds(dial)).toEqual([row.id])
    await old.next((m) => m.t === 'turn.error' && m.agentId === control.id, SEEN_MS, 'the control\'s turn.error')
    expect(stoppedErrors(old).map((m) => m.agentId)).toEqual([control.id])
    await countedAs(d, `dial_stopped_${engine}_outside`)
    expect(madeLines(d)).toEqual([`[device] stopped · ${engine} · outside · rang`])

    const at = dial.messages.length
    await closeTab(control.tab, control.id)
    await looked(d, dial)
    await rowGone(dial, row.id, at)
    await until('the close in the daemon\'s log', () => d.log().includes('[device] stopped · closed · place') || null, 30_000, 50)
    expect(stoppedIds(dial)).toEqual([row.id])
    expect(rings(dial, row.id)).toBe(1)
    expect(stoppedErrors(old)).toHaveLength(1)
    writeFileSync(join(d.engineConfig.root, 'scout.release'), 'go')
    logHolds(d, ...[twice, closed, quit, escaped, control, ...(spawned ? [spawned] : []), ...(windowed ? [windowed] : [])].flatMap((agent) => [agent.id, agent.sessionId]))
  }, 240_000)

  // Codex runs no Stop for a turn that fails, and ends it in its rollout alone (#5547 Part 2): the 3 s check reads it there.
  // Its turn read as failed is neither working nor waiting, so a quit at its prompt afterwards is no stop.
  it('codex outside: a turn that fails on capacity and one on its usage limit each ring once as a failed turn, from its rollout; quit at its prompt then, neither rings a stop; a control SIGKILLed mid-turn rings once', async () => {
    const { d, dial, old } = await fresh()
    const capacity = await inTab(d, dial, 'codex', 'fail-capacity')
    const usage = await inTab(d, dial, 'codex', 'fail-usage')
    const control = await inTab(d, dial, 'codex', 'control-codex')
    const failed = (dial: FakeDial, agentId: string): DialMessage[] => dial.messages.filter((m) => m.t === 'turn.error' && m.agentId === agentId)

    keys(capacity, '!fail capacity\r')
    for (const each of [dial, old]) {
      const told = await each.next((m) => m.t === 'turn.error' && m.agentId === capacity.id, SEEN_MS, 'the capacity turn.error')
      expect(told.message).toBe(CAPACITY)
    }
    keys(usage, '!fail usage\r')
    const quota = (row: Row) => QUOTA_ROW_ID.test(String(row.id)) && row.agentId === usage.id
    const frame = await dial.next((m) => m.t === 'needs' && rowsOf(m).some(quota), SEEN_MS, 'the usage row')
    const row = rowsOf(frame).find(quota)!
    expect(row).toMatchObject({ text: USAGE.line, ring: expect.anything() })
    const toldOld = await old.next((m) => m.t === 'turn.error' && m.agentId === usage.id, SEEN_MS, 'the usage turn.error')
    expect(toldOld.message).toBe(USAGE.line)
    for (const agent of [capacity, usage]) {
      expect(ran(d, 'codex', 'UserPromptSubmit', agent.sessionId), 'its turn began').toBe(true)
      expect(ran(d, 'codex', 'Stop', agent.sessionId), 'Codex runs no Stop for a turn that fails').toBe(false)
    }

    await underWay(d, control)
    // Every one of them is seen in its place before it goes, so each would be a stop if it were one.
    await looked(d, dial)
    for (const agent of [capacity, usage]) {
      await ctrlCTwice(d, agent.pid, async () => keys(agent, '\x03'))
      await ended('codex', agent.pid)
    }
    await looked(d, dial)

    process.kill(control.pid, 'SIGKILL')
    await looked(d, dial)
    const stopped = await stoppedRow(dial, control.id)
    expect(stoppedIds(dial)).toEqual([stopped.id])
    expect(failed(dial, capacity.id)).toHaveLength(1)
    expect(failed(old, capacity.id)).toHaveLength(1)
    // The needs dial has the usage row in the card's place: no turn.error, one ring.
    expect(failed(dial, usage.id)).toHaveLength(0)
    expect(rings(dial, row.id)).toBe(1)
    expect(failed(old, usage.id)).toHaveLength(1)
    expect(stoppedErrors(old).map((m) => m.agentId)).toEqual([control.id])

    await countedAs(d, 'dial_ring_failed_rollout', 2)
    await countedAs(d, 'dial_ring_failed_kind_capacity')
    await countedAs(d, 'dial_ring_failed_kind_quota')
    await countedAs(d, 'dial_stopped_codex_outside')
    expect(madeLines(d)).toEqual(['[device] stopped · codex · outside · rang'])
    expect(d.log()).not.toContain('Selected model')
    expect(d.log()).not.toContain('hit your usage limit')
    logHolds(d, ...[capacity, usage, control].flatMap((agent) => [agent.id, agent.sessionId]))
  }, 240_000)

  // #5681: the row of a quota stop goes at its agent's next turn start though no dial is plugged in by then, as the
  // recaps tell this computer's devices every start; a dial plugged in after is not told the row again.
  it('codex in a Harness pane: its usage-limit row goes at its next turn with no dial plugged in, and a dial plugged in after has no row', async () => {
    const { d, dial, window: w } = await fresh()
    const pane = await inPane(d, dial, 'codex', 'usage-pane')
    const quota = (row: Row) => QUOTA_ROW_ID.test(String(row.id)) && row.agentId === pane.agentId
    w.send('message', { agentId: pane.agentId, content: '!fail usage' })
    await dial.next((m) => m.t === 'needs' && rowsOf(m).some(quota), SEEN_MS, 'the usage row')
    for (const serial of ['E2E-A', 'E2E-B']) {
      await desk!.unplug(serial)
      await untilUnplugged(w, serial)
    }
    await w.turn(pane.agentId, 'go on', TURN_MS)
    await until('the row closed at the turn start', () => d.log().includes('[device] quota · closed · turn') || null, SEEN_MS, 50)
    // A dial that says `needs` is told its rows as it attaches, none among them or not.
    const back = await plugged(desk!, ROUND, 'E2E-C', 'e2:e0:00:00:00:1c')
    expect(rowsOf(await back.next((m) => m.t === 'needs', SEEN_MS, 'its rows')).filter(quota)).toEqual([])
    logHolds(d, pane.agentId, pane.sessionId)
  }, 240_000)

  // A failed turn's end goes on aborted, so no recap rings it finished too: the next turn's recap, the control, comes
  // after any it could have made.
  it('claude in a Harness pane: a turn the API fails as overloaded rings once as a failed turn in its card\'s words, with no recap; the next turn\'s recap comes', async () => {
    const { d, dial } = await fresh()
    const pane = await inPane(d, dial, 'claude', 'api-error')
    const told = (t: string) => dial.messages.filter((m) => m.t === t && m.agentId === pane.agentId)

    await window!.turn(pane.agentId, '!fail', TURN_MS)
    expect((await dial.next((m) => m.t === 'turn.error' && m.agentId === pane.agentId, SEEN_MS, 'the turn.error')).message).toBe('API overloaded or down')
    expect(ran(d, 'claude', 'StopFailure', pane.sessionId), 'Claude Code ran its StopFailure').toBe(true)
    const next = dial.messages.length
    await window!.turn(pane.agentId, 'a finished turn', TURN_MS)
    await dial.next((m) => m.t === 'summary' && m.agentId === pane.agentId, SEEN_MS, 'the next turn\'s recap', next)

    expect(told('turn.error')).toHaveLength(1)
    expect(told('summary')).toHaveLength(1)
    expect(d.log()).not.toContain('overloaded_error')
    expect(d.log()).not.toContain('API Error')
  }, 240_000)
})
