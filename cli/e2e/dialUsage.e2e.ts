/**
 * The dial's usage counts, end to end (docs/plans/2026-11-23-dial-usage-counts-design.md): on the real daemon, signed in
 * to the in-memory backend with sharing on, a fake dial plugged, turned and tapped. The devices count the day into their
 * own dial-usage.json, the gateway reads it at its tick, and the signed-in report carries the dial's names, counts only:
 * no agent, folder, dial or machine in a report or in the file. The daemon restarts after the gateway took the day, and
 * the day's counts reach the reports once: the restart neither loses nor doubles them. Whether the dial's counts are
 * still waiting in the queue at the restart or already reported is left to the gateway's timers, not forced.
 *
 * The dial skill's use rides the same report (docs/plans/2026-11-26-dial-skill-usage-design.md): an outside Claude Code
 * session runs the real `harness device notify`, the dial shows it, and the agent closes its card with `notify --done
 * <id>`, the id `--list` printed: the person's prompt closes no waiting card
 * (docs/plans/2026-11-27-dial-notice-cards-agent-closes-design.md). The attach's setup pass wrote the skill, which the
 * devices then find.
 *
 * Each of the four sessions' waiting cards is counted shown, and once for what it became
 * (docs/plans/2026-12-01-waiting-answered-counts-design.md): the second's and the fourth's, closed after the person's
 * prompt, answered, each in the one of five times the runner makes it; the first's, closed before any prompt,
 * unprompted. The third's, left open by a session that exits with no prompt, leaves the dial and is kept for that session
 * to come back (Ken, 2026-12-07): still listed, it has no outcome and its wait stays open. Each session's agent reached
 * one open card, once a day (docs/plans/2026-12-08-dial-needs-list-design.md).
 *
 * With the person there (docs/plans/2026-11-26-needs-you-right-design.md, Part 2) the person just prompted the session,
 * its app is in front and the dial shows it, so its turn end is silent; its notice rings all the same
 * (docs/plans/2026-12-07-dial-notice-always-rings-design.md), a question frame that opens its wait. A second session, the
 * same but for another app in front, rings too: a second notice of the first session within its minute would be limited,
 * and waiting the minute out is a fixed sleep.
 *
 * A third session's notice, with the person there mid-turn, rings the same way at once; its turn's end, with the person
 * gone to another app, is silent behind the waiting card and asks it no second time.
 *
 * A fourth session gets a second look (Part 5), with the person gone to another app: its Stop hook's report, sent as
 * `harness device claude stop` sends it, marks it after its first turn; the devices say yes to its next turn's stop, and
 * its notice while that yes holds the turn is counted as the ring after the yes. The fake engine has no Stop hook of the
 * plugin's, so the test sends each report itself. Each of its three reports is counted, one an ask, none rung before it
 * (docs/plans/2026-12-01-dial-stop-counts-design.md). Its card still open at the stop after the person's answer, that
 * report is answered with the reminder of it, and the card its agent closes after is counted as the reminder's
 * (docs/plans/2026-12-08-dial-needs-list-design.md, section 2).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { askDevices, tellDevices } from '../src/devices/listenerClient.js'
import { FIRST_REPORT_MS, REPORT_EVERY_MS, TICK_MS } from '../src/gateway/productUsage.js'
import { DIAL_RETIRED_METRICS, DIAL_USAGE_FILE, DIAL_WAITING_TIMES } from '../src/lib/dialUsageContract.js'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, sourcesCli, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import { acrossDays, takenDays } from './harness/dialUsageDays.js'
import { FakeBackend } from './harness/fakeBackend.js'
import type { DialMessage, FakeDial } from './harness/fakeDial.js'
import { Outside } from './harness/outsideAgent.js'

const SERIAL = 'E2E-A'
const MAC = 'e2:e0:00:00:00:0a'
// The gateway's ticks (gateway/productUsage.ts): its first at most FIRST_REPORT_MS[1] after its start, each next at most
// TICK_MS[1] after the one before. A report goes at a tick, at least REPORT_EVERY_MS after the one before; the gateway
// keeps it in its queue before it sends it. Each wait below has 15 s more for the requests and the tick's own work.
// These hold while every report is answered at once, as the fake backend does: a report that fails (a 504 at the 5 s
// request timeout, a 5xx) goes again only a REPORT_EVERY_MS later, and so does a run across 00:00 UTC, whose day
// before goes first.
// The day is taken at the first tick after the devices wrote it.
const TAKEN_MS = Math.max(FIRST_REPORT_MS[1], TICK_MS[1]) + 15_000
// A report kept unanswered at the restart is sent again first, and the dial's then comes after the gateway's own group
// (#6189). So the restart waits for a report answered with none on its way, and soon enough that the next one is still
// at least RESTART_ROOM_MS off. When the last answer is older, the next report is due within RESTART_ROOM_MS and a tick.
const RESTART_ROOM_MS = 60_000
const ANSWERED_MS = RESTART_ROOM_MS + TICK_MS[1] + 15_000
// After the restart the reports take turns, the gateway's own group first: its first report, then the dial's at the
// first tick REPORT_EVERY_MS on. The restart's tap is in the devices' file long before that.
const REPORTED_MS = FIRST_REPORT_MS[1] + REPORT_EVERY_MS + TICK_MS[1] + 15_000
// The rest of the case: the agent, four outside sessions and their notices, the restart and the tap. About a minute on
// CI (the run of #6189: 484 s, 420 of them the report's wait); 510 s leaves room for a loaded runner.
const REST_MS = 510_000
const machine = { machineId: 'd1'.repeat(16), computerId: 'e2e-dial-usage', name: 'PRIVATE_MACHINE_CANARY', token: 'e2e-dial-usage-token' }
// The run's bundle when there is one (E2E_BUNDLE), as the daemon runs. Run from the caller's folder, where a bare
// `--import tsx` would not resolve: tsx and the sources by their paths.
const CLI_ENTRY = process.env.E2E_BUNDLE_PATH ? [process.env.E2E_BUNDLE_PATH] : sourcesCli()

describe('the dial\'s usage counts', () => {
  let backend: FakeBackend, d: IsolatedDaemon, desk: Desk, window: LocalClient | undefined
  let agentId = '', cwd = ''
  const outsides: Outside[] = []
  const children: ChildProcess[] = []
  beforeAll(async () => {
    backend = await FakeBackend.start()
    backend.productUsage = { enabled: true, revision: 0, reports: [] }
    backend.addMachine(machine)
    d = await IsolatedDaemon.create({ env: { BACKEND_WS_URL: backend.wsUrl, WEB_URL: backend.httpUrl,
      ADAPTER_COMPUTER_ID: machine.computerId, CABLE_DISABLE: 'false' } })
    const dials = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = dials
    desk = new Desk(dials)
    writeFileSync(dials, '[]')
    writeFileSync(join(d.root, 'auth', 'session.json'), JSON.stringify({ version: 1, accessToken: machine.token,
      autonomousEnv: 'prod', computerId: machine.computerId, machineId: machine.machineId,
      expiresAt: Date.now() + 86_400_000, updatedAt: Date.now(), signInEpoch: 'e2e' }), { mode: 0o600 })
    await d.start()
  }, 120_000)
  afterAll(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    for (const session of outsides) await session.close()
    window?.close(); await desk?.close(); await d?.close(); await backend?.close()
  })
  const showLog = (): void => onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })

  /** The run's [metric] over every report the backend took: each day's sum, then across the days. */
  const sum = (metric: string): number => {
    const byDay: Record<string, Record<string, number>> = {}
    for (const report of backend.productUsage!.reports) {
      const day = (byDay[String(report.day)] ??= {})
      day[metric] = (day[metric] ?? 0) + ((report.counters as Record<string, number>)[metric] ?? 0)
    }
    return acrossDays(byDay)[metric] ?? 0
  }
  const usageFile = (): string => join(d.dataDir, DIAL_USAGE_FILE)
  /** The gateway's queues (gateway/productUsage.ts), a file per account. */
  const queues = (): Array<{ pending?: { id: string } | null; dial?: { sent?: Record<string, Record<string, number>>; closedThrough?: string | null } }> => {
    const folder = join(d.dataDir, 'product-usage')
    return (existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.json')) : [])
      .map((name) => JSON.parse(readFileSync(join(folder, name), 'utf8')))
  }
  /** What the gateway's queues have taken of the devices' days, a day they closed included (takenDays). */
  const taken = (): Record<string, number> => {
    const days = (JSON.parse(readFileSync(usageFile(), 'utf8')) as { days: Record<string, Record<string, number>> }).days
    return Object.assign({}, ...queues().map((queue) => acrossDays(takenDays(queue.dial, days))))
  }
  /** A window with the agent on a tab, so a tap on the dial is handed to it. */
  const openWindow = async (): Promise<LocalClient> => {
    const client = await LocalClient.connect(d, { machineId: machine.machineId })
    client.send('app_swarms', { active: 't1', swarms: [{ id: 't1', name: 'Tab', agentIds: [agentId], panes: 1 }], tiles: [] })
    client.send('app_panes', { agentIds: [agentId], foreground: true })
    return client
  }
  /** Plugged, then a hand on it: a turn to the agent and a tap that opens it. */
  const plugTurnTap = async (client: LocalClient): Promise<FakeDial> => {
    const dial = await desk.plug(SERIAL, MAC)
    await dial.next((m) => m.t === 'agents.end', 45_000, 'the agent list')
    dial.send({ t: 'focus', agentId })
    await client.waitFor((f) => f.type === 'dial_focus' && f.payload?.agentId === agentId, 15_000, 'dial_focus')
    const opens = client.frames.filter((f) => f.type === 'dial_open').length
    dial.send({ t: 'agent.open', agentId })
    await until('the tap handed to the window', () => client.frames.filter((f) => f.type === 'dial_open').length > opens || null, 15_000)
    return dial
  }
  /** The command as an agent's shell runs it (deviceNotify.e2e.ts): the daemon's environment, the caller's variables, in
   *  its folder. */
  const notify = async (caller: Record<string, string>, folder: string, words: string[]): Promise<{ code: number | null; out: string; err: string }> => {
    const child = spawn(process.execPath, [...CLI_ENTRY, 'device', 'notify', ...words], {
      cwd: folder, env: { ...d.env, TMUX_PANE: '', ...caller }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(child)
    let out = '', err = ''
    child.stdout!.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.stderr!.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
    return { code, out: out.trim(), err }
  }

  it('a dial plugged, turned and tapped, before and after a restart, reaches the report once, as counts only', async () => {
    showLog()
    await until('sharing read', () => backend.seen.includes('GET /api/product-usage/settings') || null, 45_000)
    window = await LocalClient.connect(d, { machineId: machine.machineId })
    cwd = join(d.projectsDir, 'PRIVATE_PROJECT_CANARY')
    mkdirSync(cwd, { recursive: true })
    const created = await window.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    agentId = created.agent.id
    await until('the agent to bind its conversation', async () => {
      const rows = (await window!.request('agents_list', { includeStopped: true })).agents as Array<Record<string, unknown>>
      return rows.some((a) => a.id === agentId && a.sessionId && a.status === 'active') || null
    }, 60_000, 500)
    window.close()
    window = await openWindow()
    const dial = await plugTurnTap(window)
    // With a window on a tab the dial lists that tab alone: the outside session is on the dial's list once it is gone.
    window.close()
    window = undefined

    // Three outside sessions in Ghostty, each prompted by the person in its own app: its UserPromptSubmit hook says the
    // person is there.
    const there = await Outside.start(d, 'PRIVATE_NOTICE_CANARY', { TERM_PROGRAM: 'ghostty' })
    outsides.push(there)
    const away = await Outside.start(d, 'PRIVATE_AWAY_CANARY', { TERM_PROGRAM: 'ghostty' })
    outsides.push(away)
    const left = await Outside.start(d, 'PRIVATE_LEFT_CANARY', { TERM_PROGRAM: 'ghostty' })
    outsides.push(left)
    await dial.next((m) => m.t === 'agent' && m.id === there.id, 45_000, 'the first outside session listed')
    await dial.next((m) => m.t === 'agent' && m.id === away.id, 45_000, 'the second outside session listed')
    await dial.next((m) => m.t === 'agent' && m.id === left.id, 45_000, 'the third outside session listed')
    const caller = (session: Outside): Record<string, string> => ({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session.sessionId })
    /** The app in front, as `harness hardware watch` tells the devices' listener; the dial turned to [session], and the
     *  list it asks after as the barrier: the turn is taken once the list's end comes back. */
    const withFront = async (app: string, session: Outside): Promise<void> => {
      expect(await tellDevices(d.dataDir, { type: 'front', app })).toBe(true)
      dial.send({ t: 'focus', agentId: session.id })
      const since = dial.messages.length
      dial.send({ t: 'agents.list' })
      await dial.next((m) => m.t === 'agents.end', 45_000, 'the list after the turn', since)
    }
    /** The person types [text] to [session] and its turn runs to its end: the summary the dial got for it. */
    const turn = async (session: Outside, text: string, stops: number): Promise<DialMessage> => {
      const started = dial.messages.length
      session.type(text)
      await dial.next((m) => m.t === 'turn.started' && m.agentId === session.id, 45_000, 'its turn started', started)
      await until('its Stop hook', () => session.ran(d, 'Stop', stops) || null, 60_000, 100)
      await session.idle(d)
      return dial.next((m) => m.t === 'summary' && m.agentId === session.id, 60_000, 'its answer', started)
    }
    /** [session]'s agent closes its one card, as the dial skill says: by the id `--list` prints. */
    const done = async (session: Outside): Promise<void> => {
      const folder = join(d.projectsDir, session.folder)
      const listed = await notify(caller(session), folder, ['--list'])
      expect(listed).toMatchObject({ code: 0, out: expect.stringMatching(/^[0-9a-f]{8} \d+[smh] waiting [^\n]+$/) })
      expect(await notify(caller(session), folder, ['--done', listed.out.split(' ')[0]])).toMatchObject({ code: 0, out: '' })
      expect(await notify(caller(session), folder, ['--list'])).toMatchObject({ code: 0, out: '' })
    }

    // The person there: the turn end draws the tile alone, and the notice rings all the same.
    await withFront('ghostty', there)
    expect(await turn(there, 'first', 1)).toMatchObject({ tier: 'silent' })
    await until('the silent end in the daemon\'s log', () => d.log().includes('[cable] notify · silent · rule:present · present · 0ms'), 30_000, 50)
    const asked = dial.messages.length
    const line = 'Waiting · PRIVATE_LINE_CANARY needs the VPN · Suggest: connect it'
    expect(await notify(caller(there), join(d.projectsDir, there.folder),
      ['PRIVATE_LINE_CANARY needs the VPN', '--suggest', 'connect it', '--waiting'])).toMatchObject({ code: 0, out: expect.stringMatching(/^shown [0-9a-f]{8}$/) })
    expect(await dial.next((m) => m.t === 'question' && m.agentId === there.id, 45_000, 'its ring', asked))
      .toMatchObject({ id: expect.stringMatching(/^shown:/), questions: [{ q: line }] })
    await until('the notice in the daemon\'s log', () => d.log().includes('[device] notify · claude · shown · waiting'), 30_000, 50)
    expect(d.log().split('\n').filter((entry) => entry.includes('[device] notify · ') && entry.endsWith('· present'))).toEqual([])
    await done(there)
    await turn(there, 'connected', 2)

    // Another app in front: the same notice rings.
    await withFront('kitty', away)
    await turn(away, 'first', 1)
    const rung = dial.messages.length
    expect(await notify(caller(away), join(d.projectsDir, away.folder), ['PRIVATE_RING_CANARY needs a key', '--waiting']))
      .toMatchObject({ code: 0, out: expect.stringMatching(/^shown [0-9a-f]{8}$/) })
    expect(await dial.next((m) => m.t === 'question' && m.agentId === away.id, 45_000, 'the ring', rung))
      .toMatchObject({ id: expect.stringMatching(/^shown:/) })
    // The person answers, and the agent closes its card in the turn after: answered. The card rang in the turn before, so
    // that turn's end rings, its card still open (#4825).
    expect(await turn(away, 'connected', 2)).toMatchObject({ tier: 'alert' })
    await done(away)

    // The person there mid-turn: the notice rings at once. Once they go to another app, its turn's end is silent behind
    // the waiting card and asks it no second time.
    await withFront('ghostty', left)
    const midTurn = dial.messages.length
    left.type('!until left-turn')
    await dial.next((m) => m.t === 'turn.started' && m.agentId === left.id, 45_000, 'its turn started', midTurn)
    expect(await notify(caller(left), join(d.projectsDir, left.folder), ['PRIVATE_LEFT_CANARY needs the VPN', '--waiting']))
      .toMatchObject({ code: 0, out: expect.stringMatching(/^shown [0-9a-f]{8}$/) })
    expect(await dial.next((m) => m.t === 'question' && m.agentId === left.id, 45_000, 'its ring', midTurn))
      .toMatchObject({ id: expect.stringMatching(/^shown:/) })
    await withFront('kitty', left)
    const released = dial.messages.length
    writeFileSync(join(d.engineConfig.root, 'left-turn.release'), '')
    expect(await dial.next((m) => m.t === 'summary' && m.agentId === left.id, 60_000, 'its answer', released))
      .toMatchObject({ tier: 'silent' })
    // The log reaches the test on a path of its own, not behind the dial's frames.
    await until('the silent end in the daemon\'s log', () => d.log().includes('[cable] notify · silent · rule:notice · notice · 0ms') || null, 30_000, 50)
    expect(dial.messages.slice(midTurn).filter((m) => m.t === 'question' && m.agentId === left.id)).toHaveLength(1)
    await left.idle(d)
    // Left: it exits with no prompt and its card open. The list drops an ended session after 10.5 s, and its card leaves
    // the dial with it, still kept for that session.
    const exited = dial.messages.length
    left.type('!exit')
    await dial.next((m) => m.t === 'question.close' && m.agentId === left.id, 45_000, 'its card off the dial', exited)
    expect(await notify(caller(left), join(d.projectsDir, left.folder), ['--list']))
      .toMatchObject({ code: 0, out: expect.stringMatching(/^[0-9a-f]{8} \d+[smh] waiting [^\n]+$/) })

    // The person in another app: a second look at the fourth session's stop, and its notice in the turn the yes holds.
    const look = await Outside.start(d, 'PRIVATE_LOOK_CANARY', { TERM_PROGRAM: 'ghostty' })
    outsides.push(look)
    await dial.next((m) => m.t === 'agent' && m.id === look.id, 45_000, 'the fourth outside session listed')
    // The hook sends each report from a process of its own; the test's share one kept-alive connection, which the listener
    // allows a nudge a second: one refused so is sent again. No answer at all is a failure, never retried.
    const report = async (ask: boolean) => {
      const { answer } = await until('the report taken', async () => {
        const answer = await askDevices(d.dataDir, { type: 'nudge', engine: 'claude', sessionId: look.sessionId, ask, again: false })
        return answer !== 429 && { answer }
      }, 10_000, 200)
      if (answer === null) throw new Error('the devices listener gave no answer to the nudge report')
      return answer
    }
    /** The person types [text] to it, and its Stop hook runs a [stops]th time: its stop, which waits for its report. Its
     *  turn's start on the dial is waited for: the prompt hook's run says the core has it, and the devices hear it after,
     *  so a report sent at once could reach them first, and be read as the last turn's. */
    const stopped = async (text: string, stops: number): Promise<void> => {
      const started = dial.messages.length
      look.type(text)
      await dial.next((m) => m.t === 'turn.started' && m.agentId === look.id, 45_000, 'its turn started', started)
      await until('its Stop hook', () => look.ran(d, 'Stop', stops) || null, 60_000, 100)
    }
    await withFront('kitty', look)
    await turn(look, 'first', 1)
    expect(await report(false)).toEqual({ nudge: false })
    const held = dial.messages.length
    await stopped('second', 2)
    expect(await report(true)).toEqual({ nudge: true })
    const lookLine = 'PRIVATE_LOOK_CANARY needs a key'
    const lookShown = await notify(caller(look), join(d.projectsDir, look.folder), [lookLine, '--waiting'])
    expect(lookShown).toMatchObject({ code: 0, out: expect.stringMatching(/^shown [0-9a-f]{8}$/) })
    // The hold ends as the continuation goes quiet, and the turn is told: a prompt while it holds starts no turn the dial
    // is told of. Then the person's answer. Its card still open, that turn's stop is reminded of it, as it neither rang nor
    // closed one in the turn, and its end is told once the reminder's hold goes quiet. The agent closes its card after.
    await dial.next((m) => m.t === 'summary' && m.agentId === look.id, 60_000, 'the held turn\'s end', held)
    const answered = dial.messages.length
    await stopped('connected', 3)
    expect(await report(false)).toEqual({ nudge: false, cards: [{ id: lookShown.out.slice('shown '.length), head: `Waiting · ${lookLine}` }] })
    await dial.next((m) => m.t === 'summary' && m.agentId === look.id, 60_000, 'its answer', answered)
    await done(look)

    // Claude Code's skill is written because the case's Harness Claude agent is listed (cable/dialHomeSetup.ts).
    const skill = { dial_notice_installation_days: 1, dial_notice_claude_installation_days: 1,
      dial_skill_claude_installation_days: 1, dial_skill_codex_installation_days: 1, dial_notice_claude: 4,
      dial_notice_shown: 4, dial_notice_waiting: 4,
      dial_notice_waiting_claude_installation_days: 1, dial_notice_waiting_claude_shown: 4,
      dial_notice_waiting_claude_unprompted: 1,
      dial_nudge_claude: 1, dial_nudge_claude_rang: 1,
      dial_stop_claude_installation_days: 1, dial_stop_claude: 3, dial_stop_claude_ask: 1,
      dial_notice_open_max_1: 4, dial_notice_reminded: 1, dial_notice_reminder_closed: 1 }
    // The second session's and the fourth's: one of the five each, which one depends on the runner.
    const answerNames = DIAL_WAITING_TIMES.map((time) => `dial_notice_waiting_claude_answered_${time}`)
    const expected = { dial_connected_installation_days: 1, dial_used_installation_days: 1,
      dial_engine_claude_installation_days: 1, dial_host_harness_installation_days: 1, dial_open_ok: 1, ...skill }
    await until('the devices to write the day', () => {
      if (!existsSync(usageFile())) return null
      const counts = acrossDays((JSON.parse(readFileSync(usageFile(), 'utf8')) as { days: Record<string, Record<string, number>> }).days)
      // Three waits, one for each card rung but the third's, whose wait stays open with its card.
      const waits = Object.entries(counts).filter(([metric]) => metric.startsWith('dial_wait_')).reduce((n, [, value]) => n + value, 0)
      const answers = answerNames.reduce((n, metric) => n + (counts[metric] ?? 0), 0)
      return (Object.entries(expected).every(([metric, value]) => counts[metric] === value) && waits === 3 && answers === 2) || null
    }, 30_000, 500)
    const day = acrossDays((JSON.parse(readFileSync(usageFile(), 'utf8')) as { days: Record<string, Record<string, number>> }).days)
    expect(day).not.toHaveProperty('dial_notice_present')
    expect(day).not.toHaveProperty('dial_notice_present_roused')
    // The gateway's tick took the day into its queue, which the restart keeps.
    await until('the gateway to take the day', () => taken().dial_open_ok === 1 || null, TAKEN_MS, 1_000)
    await until('a report answered, none on its way', () => {
      const answeredAt = backend.productUsage!.answeredAt
      return (answeredAt !== undefined && Date.now() - answeredAt < REPORT_EVERY_MS - RESTART_ROOM_MS
        && queues().every((queue) => !queue.pending)) || null
    }, ANSWERED_MS, 1_000)

    await desk.unplug(SERIAL)
    await d.restart()
    const client = await openWindow()
    window = client
    await until('the agent back after the restart', async () => {
      const rows = (await client.request('agents_list', { includeStopped: true })).agents as Array<Record<string, unknown>>
      return rows.some((a) => a.id === agentId && a.status === 'active') || null
    }, 60_000, 500)
    await plugTurnTap(client)
    // The second tap is the restart's own news: once it is reported, the restarted gateway has sent the day.
    await until('the restart\'s tap reported', () => sum('dial_open_ok') === 2 || null, REPORTED_MS, 1_000)
    for (const metric of ['dial_connected_installation_days', 'dial_used_installation_days', 'dial_first_use_installations',
      'dial_engine_claude_installation_days', 'dial_host_harness_installation_days']) expect(sum(metric), metric).toBe(1)
    for (const [metric, value] of Object.entries(skill)) expect(sum(metric), metric).toBe(value)
    expect(answerNames.reduce((n, metric) => n + sum(metric), 0)).toBe(2)

    const wire = JSON.stringify(backend.productUsage!.reports)
    const file = readFileSync(usageFile(), 'utf8')
    // No other waiting card's name, neither retired one, and no other stop's (no ask that rang, none of Codex), in the
    // reports or the file.
    const named = [...backend.productUsage!.reports.map((report) => report.counters as Record<string, number>),
      ...Object.values((JSON.parse(file) as { days: Record<string, Record<string, number>> }).days)].flatMap((counts) => Object.keys(counts))
    expect(named.filter((metric) => metric.startsWith('dial_notice_waiting_') && !(metric in skill) && !answerNames.includes(metric))).toEqual([])
    expect(named.filter((metric) => (DIAL_RETIRED_METRICS as readonly string[]).includes(metric))).toEqual([])
    expect(named.filter((metric) => metric.startsWith('dial_stop_') && !(metric in skill))).toEqual([])
    for (const secret of ['PRIVATE_', cwd, agentId, SERIAL, MAC, machine.name, machine.machineId, machine.computerId, machine.token,
      there.sessionId, away.sessionId, left.sessionId, look.sessionId]) {
      expect(wire).not.toContain(secret)
      expect(file).not.toContain(secret)
    }
  }, TAKEN_MS + ANSWERED_MS + REPORTED_MS + REST_MS)
})
