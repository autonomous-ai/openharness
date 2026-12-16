/**
 * A Claude Code or Codex turn whose engine died with no end (docs/plans/2026-12-16-turn-without-end-design.md, #5545), on
 * the real daemon: fake engines in Harness panes and, outside a pane, in a terminal tab under an interactive shell
 * (outsideAgent.ts openTab, in Ghostty by its hints), a fake dial that says `needs` beside an older round dial, and the
 * daemon signed in to a fake backend, so the day counts are written:
 * - in a pane, an engine SIGKILLed mid-turn, or sent SIGTERM with its pane alive: one row `Stopped mid-turn` on the shell
 *   the pane keeps and one ring, the older dial one `turn.error`, and its count; a tap on the row opens the shell and
 *   closes it;
 * - Ctrl-C twice mid-turn, a pane closed mid-turn, a quit at the prompt (also while a background subagent runs past the
 *   lead's Stop), a kill while the turn's end is held for a Stop that has not come, and a quit at the prompt of the
 *   conversation opened again after its stop: no row, no `turn.error` with the line, no count;
 * - outside, a Claude Code SIGKILLed mid-turn and a Codex whose native child is SIGKILLed under its npm launcher: the same
 *   within the observed source's tick, the row closing when the tab's shell goes; the quits outside give nothing.
 * Nothing is read as absent by waiting: each case that rings nothing ends with a control, an agent killed mid-turn after
 * its quits, whose row comes after anything they could have made. The core's frames reach the devices in order, and the
 * observed tick tells the stops it finds in the order their sessions came.
 * No daemon log line holds a session id, a transcript path or an agent id.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { observedAgentId } from '../src/cable/hosts/observed.js'
import { STOPPED_LINE, STOPPED_ROW_ID } from '../src/cable/needs.js'
import { DIAL_USAGE_FILE } from '../src/lib/dialUsageContract.js'
import { startTimes } from '../src/testing/spawnedRuns.js'
import { LocalClient, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import { acrossDays } from './harness/dialUsageDays.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import type { DialMessage, FakeDial } from './harness/fakeDial.js'
import { closeTab, gone, killTab, openTab, typeInto, type Tab } from './harness/outsideAgent.js'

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
/** The observed source's look at the processes (30 s) and its last read of the transcript, with room for a busy machine. */
const TICK_BOUND_MS = 45_000
/** The usage file is written at most every 5 s. */
const COUNTED_MS = 30_000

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
const stoppedRow = async (dial: FakeDial, key: string, ms = SEEN_MS): Promise<Row> => {
  const test = (row: Row) => row.text === STOPPED_LINE && row.agentId === key
  return rowsOf(await dial.next((m) => m.t === 'needs' && rowsOf(m).some(test), ms, 'the stopped row')).find(test)!
}
/** The first needs frame since [since] without that row. */
const rowGone = (dial: FakeDial, id: unknown, since: number, ms = SEEN_MS): Promise<DialMessage> =>
  dial.next((m) => m.t === 'needs' && !rowsOf(m).some((row) => row.id === id), ms, 'the row gone', since)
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
  afterEach(async () => {
    // The release files of a subagent loop or a held Stop: an engine killed under them leaves them waiting.
    if (daemon) for (const name of ['scout.release', 'held-stop.release']) writeFileSync(join(daemon.engineConfig.root, name), 'go')
    for (const agent of tabs.splice(0)) {
      killEngine(agent)
      await closeTab(agent.tab, agent.id)
    }
    window?.close()
    await desk?.close()
    await daemon?.close()
    await backend?.close()
    window = undefined
    desk = undefined
    daemon = undefined
    backend = undefined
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
  /** Once the file says [metric], it says it once: a count comes with its row, and the rows are read first. */
  const countedOnce = async (d: IsolatedDaemon, metric: string): Promise<void> => {
    await until(`${metric} in the usage file`, () => counted(d, metric) > 0 || null, COUNTED_MS, 100)
    expect(counted(d, metric)).toBe(1)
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
  /** The Ctrl-Cs the engine of [pid] took (fakeEngine.mjs notes each in `interrupts`). */
  const ctrlCs = (d: IsolatedDaemon, pid: number): number => {
    const file = join(d.engineConfig.root, 'interrupts')
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((line) => line === `C-c ${pid}`).length : 0
  }
  /** Ctrl-C twice, as a person quits: the second once the engine took the first, within the second both CLIs allow. */
  const ctrlCTwice = async (d: IsolatedDaemon, pid: number, press: () => Promise<void>): Promise<void> => {
    const before = ctrlCs(d, pid)
    await press()
    await until('the first Ctrl-C taken', () => ctrlCs(d, pid) > before || null, 10_000, 20)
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
   * Codex is its npm launcher, whose native child runs the hooks. Listed on the dial.
   */
  const inTab = async (d: IsolatedDaemon, dial: FakeDial, engine: Engine, folder: string): Promise<InTab> => {
    const cwd = join(d.projectsDir, folder)
    mkdirSync(cwd, { recursive: true })
    const from = d.hookLog().length
    const tab = await openTab(d, cwd, { ...d.env, TERM: 'xterm-256color', ...GHOSTTY },
      [engine === 'claude' ? d.env.CLAUDE_PATH! : d.env.CODEX_PATH!], { shell: true })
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
  const ended = (agent: InTab): Promise<unknown> => until(`${agent.engine} of ${agent.tab.pid} to end`, () => gone(agent.pid) || null, 30_000, 50)
  /**
   * One look of the observed source at the processes, which notes the place each session runs in: an agent that has run
   * for 30 s has had one, and a test's has not. A Claude Code outside that quits at its prompt makes one a second after its
   * SessionEnd (devices.ts lookLater), and that look takes it off the dial's list, which tells it happened.
   */
  const looked = async (d: IsolatedDaemon, dial: FakeDial): Promise<void> => {
    const witness = await inTab(d, dial, 'claude', 'witness')
    expect(await listNow(dial)).toContain(witness.id)
    keys(witness, '!exit\r')
    await ended(witness)
    await until('a look at the processes', async () => !(await listNow(dial)).includes(witness.id) || null, SEEN_MS, 500)
  }

  it.each(engines)('%s in a Harness pane, SIGKILLed mid-turn: one row Stopped mid-turn on its shell and one ring, the older dial one turn.error, its count; a tap on the row opens the shell and closes the row', async (engine) => {
    const { d, dial, old, window } = await fresh()
    const pane = await inPane(d, dial, engine, `kill-${engine}`)
    const { shell, row } = await killedInPane(dial, pane)
    expect(row).toMatchObject({ id: expect.stringMatching(STOPPED_ROW_ID), agentId: shell, engine, text: STOPPED_LINE, kind: 'pane', act: '', where: 'Tim', ring: true })
    // The older dial is told of the agent it knew, as one failed turn.
    await old.next((m) => m.t === 'turn.error' && m.agentId === pane.agentId, SEEN_MS, 'the turn.error')
    await countedOnce(d, `dial_stopped_${engine}_pane`)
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
    logHolds(d, pane.agentId, pane.sessionId, shell)
  })

  it.each(engines)('%s in a Harness pane: Ctrl-C twice mid-turn, the pane closed mid-turn, and a quit at the prompt after a finished turn ring nothing', async (engine) => {
    const { d, dial, old } = await fresh()
    const twice = await inPane(d, dial, engine, `twice-${engine}`)
    const closed = await inPane(d, dial, engine, `closed-${engine}`)
    const quit = await inPane(d, dial, engine, `quit-${engine}`)
    const control = await inPane(d, dial, engine, `control-${engine}`)

    await holding(twice)
    const twiceLeft = deleted(twice.agentId)
    await ctrlCTwice(d, twice.pid, async () => { await d.tmux.run('send-keys', '-t', twice.tmuxPane, 'C-c') })
    expect(await twiceLeft, 'the pane keeps its shell').toBeTruthy()

    await holding(closed)
    const closedLeft = deleted(closed.agentId)
    await d.tmux.run('kill-pane', '-t', closed.tmuxPane)
    await closedLeft

    await window!.turn(quit.agentId, 'a finished turn', TURN_MS)
    const quitLeft = deleted(quit.agentId)
    await typed(d, quit.tmuxPane, '!exit')
    expect(await quitLeft, 'the pane keeps its shell').toBeTruthy()

    const { shell, row } = await killedInPane(dial, control)
    expect(stoppedIds(dial)).toEqual([row.id])
    await old.next((m) => m.t === 'turn.error' && m.agentId === control.agentId, SEEN_MS, 'the control\'s turn.error')
    expect(stoppedErrors(old).map((m) => m.agentId)).toEqual([control.agentId])
    await countedOnce(d, `dial_stopped_${engine}_pane`)
    expect(madeLines(d)).toEqual([`[device] stopped · ${engine} · pane · rang`])
    logHolds(d, ...[twice, closed, quit, control].flatMap((pane) => [pane.agentId, pane.sessionId]), shell)
  })

  // The held end (the leader's Q1 b): an end read and held for its Stop is the turn's end. Claude Code only: Codex runs no
  // subagent hook, and writes its end after its Stop, so a held Codex Stop leaves its turn unread and open. A foreground
  // subagent has no directive (`!spawn` is background only): the state it leaves, a turn open with its end unread, is the
  // `!hold` kill above. A SIGTERM with the pane alive is a stop as a SIGKILL is (Q2 a); it is the control here.
  it('claude in a Harness pane after a finished turn: a quit while its background subagent runs past the lead\'s Stop, and a SIGKILL while its end waits for its Stop, ring nothing; a SIGTERM mid-turn rings once, as a SIGKILL', async () => {
    const { d, dial, old } = await fresh()
    const spawned = await inPane(d, dial, 'claude', 'spawn')
    const held = await inPane(d, dial, 'claude', 'held')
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

    const { shell, row } = await killedInPane(dial, control, 'SIGTERM')
    expect(row).toMatchObject({ agentId: shell, engine: 'claude', text: STOPPED_LINE, kind: 'pane', ring: true })
    expect(stoppedIds(dial)).toEqual([row.id])
    expect(rings(dial, row.id)).toBe(1)
    await old.next((m) => m.t === 'turn.error' && m.agentId === control.agentId, SEEN_MS, 'the control\'s turn.error')
    expect(stoppedErrors(old).map((m) => m.agentId)).toEqual([control.agentId])
    await countedOnce(d, 'dial_stopped_claude_pane')
    expect(madeLines(d)).toEqual(['[device] stopped · claude · pane · rang'])
    writeFileSync(join(d.engineConfig.root, 'scout.release'), 'go')
    writeFileSync(join(d.engineConfig.root, 'held-stop.release'), 'go')
    logHolds(d, ...[spawned, held, control].flatMap((pane) => [pane.agentId, pane.sessionId]), shell)
  })

  // The window's Open of an archived conversation is `agent_resume`. The resumed engine reads the stopped turn's open start
  // in its transcript, and a quit at its prompt before any new prompt ends no turn of its own.
  it('claude in a Harness pane, SIGKILLed mid-turn, opened again and quit at its prompt before any prompt: no second row and no second ring', async () => {
    const { d, dial, old } = await fresh()
    const pane = await inPane(d, dial, 'claude', 'reopened')
    const control = await inPane(d, dial, 'claude', 'reopened-control')
    const first = await killedInPane(dial, pane)

    const from = d.hookLog().length
    const at = dial.messages.length
    const opened = await window!.request('agent_resume', { agentId: pane.agentId }, 90_000)
    expect(opened.error, JSON.stringify(opened)).toBeUndefined()
    const back = await until('the conversation open again', async () => {
      const { agents } = await window!.request<{ agents: Array<Record<string, unknown>> }>('agents_list', { includeStopped: true }, 30_000)
      const found = agents.find((agent) => agent.id === pane.agentId)
      return found?.status === 'active' && found.sessionId === pane.sessionId && found.tmuxPane ? found : null
    }, SEEN_MS, 500)
    await enginePid(d, 'claude', pane.sessionId, from, 'resume')
    await listed(dial, pane.agentId, at)
    const left = deleted(pane.agentId)
    await typed(d, String(back.tmuxPane), '!exit')
    const again = await left

    const { shell, row } = await killedInPane(dial, control)
    expect(stoppedIds(dial)).toEqual([first.row.id, row.id])
    expect(rings(dial, first.row.id)).toBe(1)
    await old.next((m) => m.t === 'turn.error' && m.agentId === control.agentId, SEEN_MS, 'the control\'s turn.error')
    expect(stoppedErrors(old).map((m) => m.agentId)).toEqual([pane.agentId, control.agentId])
    expect(madeLines(d)).toHaveLength(2)
    logHolds(d, pane.agentId, pane.sessionId, control.agentId, control.sessionId, first.shell, shell, ...(again ? [again] : []))
  })

  it.each(engines)('%s outside, in a terminal tab under its shell, SIGKILLed mid-turn: one row on its agent within the tick and one ring, the older dial one turn.error, its count; the row closes when the tab\'s shell goes', async (engine) => {
    const { d, dial, old } = await fresh()
    const agent = await inTab(d, dial, engine, `outside-${engine}`)
    await underWay(d, agent)
    await looked(d, dial)

    // Codex's native child: its npm launcher ends with it, and the shell above holds the tab.
    process.kill(agent.pid, 'SIGKILL')
    const row = await stoppedRow(dial, agent.id, TICK_BOUND_MS)
    expect(row).toMatchObject({ id: expect.stringMatching(STOPPED_ROW_ID), agentId: agent.id, engine, text: STOPPED_LINE, kind: 'pane', act: '', where: 'Ghostty', ring: true })
    await old.next((m) => m.t === 'turn.error' && m.agentId === agent.id, SEEN_MS, 'the turn.error')
    await countedOnce(d, `dial_stopped_${engine}_outside`)
    expect(madeLines(d)).toEqual([`[device] stopped · ${engine} · outside · rang`])

    const at = dial.messages.length
    await closeTab(agent.tab, agent.id)
    await rowGone(dial, row.id, at, TICK_BOUND_MS)
    await until('the close in the daemon\'s log', () => d.log().includes('[device] stopped · closed · place') || null, 30_000, 50)
    expect(stoppedIds(dial)).toEqual([row.id])
    expect(rings(dial, row.id)).toBe(1)
    expect(stoppedErrors(old)).toHaveLength(1)
    logHolds(d, agent.id, agent.sessionId)
  }, 240_000)

  it.each(engines)('%s outside, in a terminal tab under its shell: Ctrl-C twice mid-turn, the tab closed mid-turn, a quit at the prompt, and (Claude Code) a quit while its background subagent runs ring nothing', async (engine) => {
    const { d, dial, old } = await fresh()
    const twice = await inTab(d, dial, engine, `twice-${engine}`)
    const closed = await inTab(d, dial, engine, `closed-${engine}`)
    const quit = await inTab(d, dial, engine, `quit-${engine}`)
    const spawned = engine === 'claude' ? await inTab(d, dial, engine, 'spawn') : undefined
    const control = await inTab(d, dial, engine, `control-${engine}`)
    for (const agent of [twice, closed, control]) await underWay(d, agent)
    await finished(d, quit, 'a finished turn')
    if (spawned) {
      keys(spawned, '!spawn scout\r')
      // The lead's own Stop, heard while its subagent runs on.
      await until('the lead\'s own Stop to run', () => ran(d, 'claude', 'Stop', spawned.sessionId) || null, TURN_MS, 50)
    }
    // Every one of them is seen in its place before it goes, so each would be a stop if it were one.
    await looked(d, dial)

    await ctrlCTwice(d, twice.pid, async () => keys(twice, '\x03'))
    await ended(twice)
    // The tab gone at once, its shell and its engine with it: Codex's native child too, which its launcher's end leaves.
    killTab(closed.tab)
    killEngine(closed)
    await ended(closed)
    keys(quit, '!exit\r')
    await ended(quit)
    if (spawned) {
      keys(spawned, '!exit\r')
      await ended(spawned)
    }

    process.kill(control.pid, 'SIGKILL')
    const row = await stoppedRow(dial, control.id, TICK_BOUND_MS)
    expect(stoppedIds(dial)).toEqual([row.id])
    await old.next((m) => m.t === 'turn.error' && m.agentId === control.id, SEEN_MS, 'the control\'s turn.error')
    expect(stoppedErrors(old).map((m) => m.agentId)).toEqual([control.id])
    await countedOnce(d, `dial_stopped_${engine}_outside`)
    expect(madeLines(d)).toEqual([`[device] stopped · ${engine} · outside · rang`])
    writeFileSync(join(d.engineConfig.root, 'scout.release'), 'go')
    logHolds(d, ...[twice, closed, quit, control, ...(spawned ? [spawned] : [])].flatMap((agent) => [agent.id, agent.sessionId]))
  }, 240_000)
})
