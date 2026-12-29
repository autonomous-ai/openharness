/**
 * Every dial of the account rings when an agent on any of its computers asks (docs/plans/2026-12-17-notify-across-machines-design.md),
 * end to end: two real daemons on one account (harness/fleet.ts), each pinning and trusting the other as the account's
 * device key log leaves them, a fake backend that says which computer has a dial (harness/fakeBackend.ts), fake dials on
 * A and a fake Claude Code and Codex on B. Nothing reaches beyond this machine.
 * - A's dial attaching syncs B: B's devices start on that request alone, and set Claude Code and Codex up there;
 * - B's `notify` rings A's dials and prints `shown <id>`; a Reply spoken on A reaches B's agent and closes the card on A,
 *   and `--done` on B closes another;
 * - B gone a minute closes its cards on A with no ring, and B back brings them again with no second ring;
 * - with no dial anywhere, `notify` on B answers `no dial` at once; on an old backend, whose list never says a dial, A's
 *   sync is word enough, and B's notice rings A's dial;
 * - an account with no dial reads no machine list at idle, and nor does a B woken by A's sync;
 * - B's devices that start knowing A's dial, as after any restart, hold the lane once they reach the core, and a replug of
 *   A's dial syncs B again, both ends logging it (#5597, the real check);
 * - each of B's own Needs you rows reaches A's dial that says `needs` as the row it is for an agent on A, B's name in its
 *   place, rung once, gone once the need ends on B, and logged by its kind alone on both ends (#5683,
 *   docs/plans/2026-12-18-remote-needs-rows-design.md): in B's Harness panes, a turn stopped mid-turn, a dialog, a
 *   question, one need with its frame on each of A's dials, which ✕ on its row leaves open, and Codex's usage limit in a new
 *   agent's first turn, one need with its failed turn, whose Reply spoken on A reaches B's agent; outside them, a
 *   permission prompt, which ✕ on A hides until the next prompt, and a startup dialog in a person's own tmux, which B looks
 *   for while it holds its lane to A, with no dial of its own;
 * - on the real backend (harness/realBackend.ts, only with HARNESS_E2E_SERVICES_DIR), two computers that trust each other
 *   by the account's own device key log: ✕ on A's dial clears B's card everywhere and B's agent is told nothing, `notify`
 *   on B answers `no dial` once A's is unplugged, and rings it again, once, when it is back, at once inside A's
 *   minute for a sync too. A Reply is the fake backend's alone.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { heardClip } from '../src/cable/__fixtures__/heardClip.js'
import { QUOTA_CASES } from '../src/cable/__fixtures__/quotaStops.js'
import { dialogLine } from '../src/cable/dialogLines.js'
import { STOPPED_LINE } from '../src/cable/needs.js'
import { MIN_CLAUDE } from '../src/devices/claudePlugin.js'
import { LocalClient } from './harness/client.js'
import { until, type IsolatedDaemon } from './harness/daemon.js'
import { Desk, untilUnplugged } from './harness/desk.js'
import { FakeDial, type DialMessage } from './harness/fakeDial.js'
import { fileBundle } from './harness/fileBundle.js'
import { startFleet, type Fleet, type FleetOptions } from './harness/fleet.js'
import { Outside } from './harness/outsideAgent.js'
import { InOwnTmux } from './harness/ownTmux.js'
import { account, signIn, startRealBackend, type RealBackend } from './harness/realBackend.js'

// The daemons and the commands on a build: from the sources the CLI carries no Claude Code plugin to set up.
const bundle = fileBundle()

const LINE = 'Connect the VPN so I can run the staging tests'
const AGAIN = 'Rotate the staging keys before the deploy'
/** A line as a waiting card shows it. */
const waiting = (line: string): string => `Waiting · ${line}`
/** Words no log line holds by chance: what the fake backend hears in a Reply. */
const WORDS = 'quokka marmalade zeppelin'
/** A round dial that says `needs`: another computer's card is a row of it, in place of a question frame. */
const NEEDS_DIAL = { capabilities: { needs: 'v1', appFilter: 'v1', questionTier: 'v1' } }
/** A remote card's row on a dial host (cable/remoteNotices.ts REMOTE_ROW_ID), and its question's id there. */
const ROW = /^r[0-9a-f]{8}$/
const SHOWN = /^shown [0-9a-f]{8}$/
/** How long a dial host keeps a computer's cards once it lost it (cable/remoteNotices.ts REMOTE_LOSS_MS), and the most a
 *  close may lag it: the live list's word reaches the devices, and the close the dial. */
const LOSS_MS = 60_000
const LOSS_LATE_MS = 15_000

/** Two computers of one account, on either backend. */
type Computers = Record<'a' | 'b', { daemon: IsolatedDaemon; machineId: string }>

type Row = Record<string, unknown>
const rowsOf = (frame: DialMessage): Row[] => (frame.items ?? []) as Row[]
/** The first row of a needs frame since [since] that passes [test]. */
const needsRow = async (dial: FakeDial, test: (row: Row) => boolean, what: string, since = 0, ms = 60_000): Promise<Row> => {
  const frame = await dial.next((m) => m.t === 'needs' && rowsOf(m).some(test), ms, what, since)
  return rowsOf(frame).find(test)!
}
/** The needs frames since [since] in which that row rang. */
const rowRang = (dial: FakeDial, id: unknown, since = 0): DialMessage[] =>
  dial.messages.slice(since).filter((m) => m.t === 'needs' && rowsOf(m).some((row) => row.id === id && row.ring !== undefined))
/** A frame that rings, as deviceNotify.e2e.ts reads it: a question, an error, or a summary told aloud. */
const loud = (m: DialMessage): boolean =>
  m.t === 'question' || m.t === 'turn.error' || (m.t === 'summary' && m.restore !== true && m.tier !== 'silent')
/** What rang for that agent since [since]. */
const rang = (dial: FakeDial, agentId: string, since: number, until = dial.messages.length): DialMessage[] =>
  dial.messages.slice(since, until).filter((m) => m.agentId === agentId && loud(m))
/** Every needs row that rang since [since], of any card. */
const anyRowRang = (dial: FakeDial, since: number, until = dial.messages.length): Row[] =>
  dial.messages.slice(since, until).filter((m) => m.t === 'needs').flatMap(rowsOf).filter((row) => row.ring !== undefined)
/** Every ring of that dial since [since], of any agent: its frames that ring, and its rows. */
const rings = (dial: FakeDial, since: number, until = dial.messages.length): Array<DialMessage | Row> =>
  [...dial.messages.slice(since, until).filter(loud), ...anyRowRang(dial, since, until)]
/** The first needs frame since [since] without that row. */
const rowGone = (dial: FakeDial, id: unknown, since: number, what = 'the row gone on A'): Promise<DialMessage> =>
  dial.next((m) => m.t === 'needs' && !rowsOf(m).some((row) => row.id === id), 30_000, what, since)
/** A Reply spoken into that row: the dial's answer to its words. */
const speak = (dial: FakeDial, agentId: string, replyId: unknown, uploadId: string): Promise<DialMessage> => {
  const since = dial.messages.length
  dial.send({ t: 'voice.begin', agentId, replyId, uploadId, sr: 16_000, lang: 'en' })
  for (const frame of heardClip()) dial.audio(frame)
  dial.send({ t: 'voice.end', uploadId })
  return dial.next((m) => (m.t === 'voice.transcript' || m.t === 'voice.error') && m.uploadId === uploadId, 60_000, 'the answer to the Reply', since)
}

const agentRow = async (client: LocalClient, agentId: string) =>
  ((await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents)
    .find((agent) => agent.id === agentId)

describe('a notice on one computer rings the dials of the account\'s other', () => {
  let fleet: Fleet | undefined
  const children: ChildProcess[] = []
  const windows: LocalClient[] = []
  const outside: Outside[] = []
  afterEach(async () => {
    for (const window of windows.splice(0)) window.close()
    for (const engine of outside.splice(0)) await engine.close()
    for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await fleet?.close()
    fleet = undefined
  })

  /** Each computer's Desktop lists the account's machines, as it does once it opens: the daemon reads them through its
   *  gateway, which keeps them in `machines.json`. The devices start from that file: a computer that never listed them
   *  knows no machine of the account until it reads the list. */
  const listMachines = async (d: IsolatedDaemon): Promise<void> => {
    const answer = await fetch(`http://127.0.0.1:${d.port}/api/machines`, { headers: d.localHeaders(), signal: AbortSignal.timeout(30_000) })
    expect(answer.status).toBe(200)
    await until('machines.json written', () => existsSync(join(d.dataDir, 'machines.json')) || null, 30_000, 100)
  }

  /** Two computers, A with a dial unless [options] say, each pinning and trusting the other, both connected to the
   *  backend and each having listed the account's machines. A's dials are plugged in once it has, as a person plugs one
   *  into a computer already running: their greeting is their attach. */
  const fresh = async (options: FleetOptions = {}): Promise<Fleet> => {
    await fleet?.close()
    const f = await startFleet({ dialOnA: true, plugLater: true, mutual: true, scriptPath: bundle.path, claudeVersionB: MIN_CLAUDE, ...options })
    fleet = f
    onTestFailed(() => {
      for (const [name, machine] of [['A', f.a], ['B', f.b]] as const) {
        console.log(`---- daemon ${name} log\n${machine.daemon.log().split('\n').slice(-200).join('\n')}`)
      }
      console.log(`---- fake backend saw\n${f.backend.seen.slice(-80).join('\n')}`)
      console.log(`---- the dial heard\n${f.dial?.messages.map((m) => m.t).join(' ') ?? '(no dial)'}`)
      // The questions and rows whole: no words of a person's, only the test's own lines.
      for (const dial of [f.dial, f.secondDial]) {
        for (const m of dial?.messages.filter((m) => /^(question|question\.close|needs|turn\.error)$/.test(String(m.t))) ?? []) console.log(JSON.stringify(m))
      }
    })
    await until('both computers connected to the backend', () => f.backend.nodeUp(f.a.machineId) && f.backend.nodeUp(f.b.machineId), 30_000)
    for (const machine of [f.a, f.b]) await listMachines(machine.daemon)
    await f.plug()
    return f
  }

  /** A command of the CLI's, on [d], with its environment and [env] beside it, and [input] on its stdin: its exit, what it
   *  printed, and how long it took, ms. */
  async function harness(d: IsolatedDaemon, words: string[], cwd: string, env: Record<string, string> = {}, input = ''): Promise<{ code: number | null; out: string; err: string; ms: number }> {
    mkdirSync(cwd, { recursive: true })
    const began = Date.now()
    const child = spawn(process.execPath, [bundle.path, ...words], { cwd, env: { ...d.env, TMUX_PANE: '', ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    children.push(child)
    child.stdin!.end(input)
    let out = '', err = ''
    child.stdout!.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.stderr!.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
    return { code, out: out.trim(), err, ms: Date.now() - began }
  }
  /** `harness device notify` as an agent's shell runs it. */
  const notify = (d: IsolatedDaemon, caller: Record<string, string>, cwd: string, words: string[]) =>
    harness(d, ['device', 'notify', ...words], cwd, caller)
  /** An agent's shell outside any session Harness knows, in a folder of its own. */
  const outsider = (d: IsolatedDaemon) => ({ caller: { CODEX_THREAD_ID: '019b0000-0000-7000-8000-000000000001' }, cwd: join(d.projectsDir, 'api') })

  /** B's devices, started by A's sync: the process the core asked for on that request. */
  const devicesOnB = (f: Fleet): Promise<number[]> =>
    until('B\'s devices to start', () => { const pids = f.b.daemon.servicePids('devices'); return pids.length > 0 ? pids : null }, 60_000, 200)

  /** A Claude Code agent, or [engine]'s, in a Harness pane on B, bound to its conversation, its pane, and how a Claude
   *  Code's shell calls the daemon. */
  async function agentOnB(f: Computers, engine: 'claude' | 'codex' = 'claude'): Promise<{ agentId: string; sessionId: string; tmuxPane: string; window: LocalClient; caller: Record<string, string>; cwd: string }> {
    const window = await LocalClient.connect(f.b.daemon, { machineId: f.b.machineId })
    windows.push(window)
    const cwd = join(f.b.daemon.projectsDir, 'lives-on-b')
    mkdirSync(cwd, { recursive: true })
    const created = await window.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    const bound = await until('the agent on B to bind its conversation', async () => {
      const found = await agentRow(window, agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, 60_000, 500)
    const sessionId = String(bound.sessionId)
    return { agentId, sessionId, tmuxPane: String(bound.tmuxPane), window, caller: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: sessionId }, cwd }
  }

  /** A's fleet lists B's agents every few seconds while a dial is attached here, and a card of B's pane agent hangs on
   *  that agent on A only once A's fleet places it on B (cable/remoteNotices.ts agentOf): as for an agent that has run a
   *  while, not one made a moment before its notice. The log says the list came; the next list read for a dial, once a
   *  second, places its agents (fleetRouter.ts listAgentsFlat), and a notice between the two hung on no agent of B's. So
   *  the dial asks for its list: the first answer may be of a read under way as the list came, the second is not. */
  const placedOnA = async (f: Fleet): Promise<void> => {
    await until('A\'s fleet to list B\'s agent', () => f.a.daemon.log().includes(`cable: ${f.b.machineId.slice(0, 8)} → 1 agents`) || null, 30_000, 200)
    for (const read of ['a list', 'a list read since']) {
      const since = f.dial!.messages.length
      f.dial!.send({ t: 'agents.refresh' })
      await f.dial!.next((m) => m.t === 'agents.end', 20_000, read, since)
    }
  }

  /** A greets its dials, and B holds its send-only lane: B read the list that names A a dial host. */
  async function attached(f: Fleet): Promise<void> {
    await f.dial!.greet()
    if (f.secondDial) await f.secondDial.greet()
    await devicesOnB(f)
    await until('B to hold its send-only lane to A', () => f.backend.lanes(f.b.machineId).some((lane) => lane.sendOnly) || null, 60_000, 200)
  }

  /** B's lane holds a sealed session with A: what B makes from then on is new there. */
  const laneReady = ({ a, b }: Computers): Promise<unknown> =>
    until('B\'s lane to hold a session with A', () => b.daemon.log().includes(`device: e2e session ready ${a.machineId}`) || null, 60_000, 100)

  it('wakes B\'s devices by A\'s sync and sets Claude Code and Codex up on B with nothing done by hand', async () => {
    const f = await fresh()
    const { b } = f
    // B has no dial, so its core asks for no devices process: none runs until A's dial attaches.
    await until('A\'s devices to start for the dial\'s port', () => f.a.daemon.servicePids('devices').length > 0 || null, 60_000, 200)
    expect(b.daemon.servicePids('devices')).toEqual([])
    expect(b.daemon.log()).not.toContain('asking for the devices\' process')

    const greeted = Date.now()
    await f.dial!.greet()
    expect(await devicesOnB(f)).toHaveLength(1)
    const status = async (engine: 'claude' | 'codex') => {
      // From a shell in B's own Claude Code home, as its agents run: the daemon's environment names only its projects.
      const run = await harness(b.daemon, ['device', engine, 'status', '--json'], b.daemon.root,
        { CLAUDE_CONFIG_DIR: dirname(b.daemon.env.CLAUDE_PROJECTS_DIR!) })
      expect(run.code, run.err).toBe(0)
      return JSON.parse(run.out) as { installed?: unknown; enabled?: unknown }
    }
    let said: unknown
    onTestFailed(() => { console.log(`---- B's last status: ${JSON.stringify(said)}`) })
    const setUp = await until('Claude Code and Codex set up on B', async () => {
      const [claude, codex] = [await status('claude'), await status('codex')]
      said = { claude, codex }
      return claude.installed === true && claude.enabled === true && codex.installed === true && codex.enabled === true ? { claude, codex } : null
    }, 120_000, 500)
    const tookMs = Date.now() - greeted
    expect(setUp.claude).toMatchObject({ installed: true, enabled: true })
    expect(setUp.codex).toMatchObject({ installed: true, enabled: true })
    // For the pull request: from A's greeting to B's status answering both set up.
    console.log(`[notifyAcrossMachines] A's greeting to B's status answer: ${tookMs} ms`)
    expect(b.daemon.servicePids('devices')).toHaveLength(1)
  }, 300_000)

  it('rings A\'s dial for B\'s notice, takes a Reply back, and closes it with --done', async () => {
    const f = await fresh({ secondDialOnA: NEEDS_DIAL })
    f.backend.speech = WORDS
    const dial = f.dial!
    const needs = f.secondDial!
    await attached(f)
    const { agentId, window, caller, cwd } = await agentOnB(f)
    await placedOnA(f)

    const since = dial.messages.length
    const sinceNeeds = needs.messages.length
    const shown = await notify(f.b.daemon, caller, cwd, [LINE, '--waiting'])
    expect(shown, shown.err).toMatchObject({ code: 0, out: expect.stringMatching(SHOWN) })
    // A round dial with no `needs` is asked the card as B's agent's question; one that says `needs` gets it as a row with
    // Reply and no Clarify, which needs the agent's own app on B.
    const question = await dial.next((m) => m.t === 'question' && m.agentId === agentId, 30_000, 'the card from B', since)
    // The frame carries the line alone, under no key, as every question frame does (cableSession.ts giveQuestion).
    expect(question).toMatchObject({ agentId, id: expect.stringMatching(/^shown:r[0-9a-f]{8}$/), questions: [{ key: '', q: waiting(LINE), options: [] }] })
    const row = await needsRow(needs, (each) => each.agentId === agentId && each.text === waiting(LINE), 'the card from B as a row', sinceNeeds)
    expect(row).toMatchObject({ id: expect.stringMatching(ROW), kind: 'card', act: 'v' })
    expect(String(question.id)).toBe(`shown:${row.id}`)

    const pressed = dial.messages.length

    // A Reply spoken into the row on A reaches B's agent as its next prompt, and the card goes from A's dials.
    const started = window.next((frame) => frame.type === 'turn_started' && frame.agentId === agentId && String(frame.payload?.userMessage ?? '').includes(WORDS), 60_000, 'the Reply as B\'s agent\'s prompt')
    const pressedNeeds = needs.messages.length
    expect(await speak(needs, agentId, row.id, 'reply-1')).toMatchObject({ t: 'voice.transcript', agentId, text: WORDS })
    expect(String((await started).payload?.userMessage)).toContain(`> ${JSON.stringify(waiting(LINE))}`)
    await dial.next((m) => m.t === 'question.close' && m.agentId === agentId && m.id === question.id, 30_000, 'the card closed on A', pressed)
    await rowGone(needs, row.id, pressedNeeds)
    // Rung once on each: no second question while nothing answered it, and no second ring of the row until it went. A
    // needs dial is sent no frame of an unchanged row, so the row is read once it is gone, not as it settles.
    expect(rang(dial, agentId, since, pressed)).toEqual([question])
    expect(rowRang(needs, row.id, sinceNeeds)).toHaveLength(1)

    // A second notice within the minute: shown on A with no ring, as one here is (B posts it with no sound), a drawer row
    // and a row of the needs dial. Then its agent's --done on B: gone from A's dials too.
    const second = dial.messages.length
    const secondNeeds = needs.messages.length
    const again = await notify(f.b.daemon, caller, cwd, [AGAIN, '--waiting'])
    expect(again, again.err).toMatchObject({ code: 0, out: expect.stringMatching(SHOWN) })
    const next = await needsRow(needs, (each) => each.agentId === agentId && each.text === waiting(AGAIN), 'the second card from B as a row', secondNeeds)
    await dial.next((m) => m.t === 'notif.replace' && rowsOf(m).some((item) => item.agentId === agentId && item.question === true && item.summary === waiting(AGAIN)),
      30_000, 'the second card from B in A\'s drawer', second)
    expect(rowRang(needs, next.id, secondNeeds)).toEqual([])
    const done = await notify(f.b.daemon, caller, cwd, ['--done', again.out.slice('shown '.length)])
    expect(done).toMatchObject({ code: 0, out: '' })
    await dial.next((m) => m.t === 'question.close' && m.agentId === agentId && m.id === `shown:${String(next.id)}`, 30_000, 'the second card closed on A', second)
    await rowGone(needs, next.id, secondNeeds, 'the second row gone on A')

    // Nothing of a card, its words or its id in either log.
    for (const d of [f.a.daemon, f.b.daemon]) {
      expect(d.log().split('\n').filter((line) => [LINE, AGAIN, WORDS, shown.out.slice(6), again.out.slice(6)].some((held) => line.includes(held)))).toEqual([])
    }
  }, 300_000)

  it('closes B\'s cards on A after 60 s without B, and shows them again with no second ring', async () => {
    const f = await fresh({ secondDialOnA: NEEDS_DIAL })
    const dial = f.dial!
    const needs = f.secondDial!
    await attached(f)
    const { agentId, caller, cwd } = await agentOnB(f)
    await placedOnA(f)
    const since = dial.messages.length
    const shown = await notify(f.b.daemon, caller, cwd, [LINE, '--waiting'])
    expect(shown, shown.err).toMatchObject({ code: 0, out: expect.stringMatching(SHOWN) })
    const question = await dial.next((m) => m.t === 'question' && m.agentId === agentId, 30_000, 'the card from B', since)

    // B goes: its sockets dropped and refused, and the live list says it is offline. A keeps its card for a minute.
    const gone = dial.messages.length
    const goneNeeds = needs.messages.length
    const cutAt = Date.now()
    f.backend.cutOff(f.b.machineId)
    await dial.next((m) => m.t === 'question.close' && m.agentId === agentId && m.id === question.id, LOSS_MS + LOSS_LATE_MS + 5_000, 'B\'s card closed on A', gone)
    const closedMs = Date.now() - cutAt
    expect(closedMs).toBeGreaterThanOrEqual(LOSS_MS)
    expect(closedMs).toBeLessThanOrEqual(LOSS_MS + LOSS_LATE_MS)
    expect(rang(dial, agentId, gone)).toEqual([])
    expect(anyRowRang(needs, goneNeeds)).toEqual([])

    // B comes back: A's sync as B comes online brings its card again, a row of the drawer and of the needs dial, rung on
    // neither.
    const back = dial.messages.length
    const backNeeds = needs.messages.length
    f.backend.letBack(f.b.machineId)
    const drawer = await dial.next((m) => m.t === 'notif.replace' && rowsOf(m).some((item) => item.agentId === agentId && item.question === true),
      90_000, 'B\'s card back in A\'s drawer', back)
    expect(rowsOf(drawer).find((item) => item.agentId === agentId)).toMatchObject({ question: true, summary: waiting(LINE) })
    await needsRow(needs, (each) => each.agentId === agentId && each.text === waiting(LINE), 'B\'s card back as a row', backNeeds, 90_000)
    expect(rang(dial, agentId, back)).toEqual([])
    expect(anyRowRang(needs, backNeeds)).toEqual([])
  }, 300_000)

  it('holds B\'s lane when its devices start knowing A\'s dial, and syncs B again at a replug (#5597, the real check)', async () => {
    const f = await fresh()
    const { a, b } = f
    await attached(f)
    const firstSync = Date.now()
    const count = (d: IsolatedDaemon, line: string) => d.log().split('\n').filter((each) => each.includes(line)).length
    // B's Desktop lists the machines: machines.json now names A's dial, as the real B's did at its devices' next start.
    await listMachines(b.daemon)
    const rows = JSON.parse(readFileSync(join(b.daemon.dataDir, 'machines.json'), 'utf8')).machines as Array<{ machineId: string; dial?: boolean }>
    expect(rows.find((row) => row.machineId === a.machineId)?.dial).toBe(true)

    // B's devices start again, as after a crash or an update: they hold the lane before they reach the core, whose token
    // it reads. The real B's first hold failed there, and nothing held it again.
    const [before] = b.daemon.servicePids('devices')
    process.kill(before)
    await until('B\'s devices back', () => b.daemon.servicePids('devices').some((pid) => pid !== before) || null, 60_000, 200)
    await until('B to hold its send-only lane to A again', () => f.backend.lanes(b.machineId).some((lane) => lane.sendOnly) || null, 30_000, 200)
    const plain = outsider(b.daemon)
    const since = f.dial!.messages.length
    const shown = await notify(b.daemon, plain.caller, plain.cwd, [LINE])
    expect(shown, shown.err).toMatchObject({ code: 0, out: expect.stringMatching(SHOWN) })
    await f.dial!.next((m) => m.t === 'question' && JSON.stringify(m).includes(LINE), 30_000, 'B\'s card on A', since)

    // A replug past A's minute for B syncs B again: the real replug logged nothing on either end.
    const answered = count(b.daemon, '[device] notice · sync · answered')
    const ok = count(a.daemon, '[device] notice · sync · ok')
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, 61_000 - (Date.now() - firstSync))))
    // Unplugged as the person pulls it (harness/desk.ts unplug), and the same dial in again: a port that opens anew.
    await writeFile(join(a.daemon.root, 'dials.json'), '[]')
    await f.dial!.close()
    const again = await FakeDial.open()
    try {
      await writeFile(join(a.daemon.root, 'dials.json'), JSON.stringify([{ serial: 'E2E-DIAL', path: again.path }]))
      await again.greet()
      await until('B to answer the replug\'s sync', () => count(b.daemon, '[device] notice · sync · answered') > answered || null, 30_000, 200)
      await until('A to log it ok', () => count(a.daemon, '[device] notice · sync · ok') > ok || null, 30_000, 200)
    } finally {
      await again.close()
    }
  }, 300_000)

  it('answers no dial at once with no dial anywhere, and rings A\'s dial on an old backend by A\'s sync alone', async () => {
    // No dial anywhere: nothing to wake, so the answer is at once and B starts no devices.
    let f = await fresh({ dialOnA: false })
    const plain = outsider(f.b.daemon)
    const none = await notify(f.b.daemon, plain.caller, plain.cwd, [LINE])
    expect(none, none.err).toMatchObject({ code: 0, out: 'no dial' })
    console.log(`[notifyAcrossMachines] no dial anywhere: notify took ${none.ms} ms`)
    expect(none.ms).toBeLessThan(1_000)
    expect(f.b.daemon.servicePids('devices')).toEqual([])
    expect(f.b.daemon.log()).not.toContain('asking for the devices\' process')

    // An old backend: its rows say no dial, it ignores the hello's and the lane's word. A's sync still wakes B, and says
    // itself that A has a dial: B reads no list for it, holds its lane and posts there.
    f = await fresh({ backend: { oldBackend: true } })
    const { b, backend } = f
    const listed = backend.machineReads.get(b.machineId) ?? 0
    await f.dial!.greet()
    await devicesOnB(f)
    const woken = Date.now()
    await laneReady(f)
    const old = outsider(b.daemon)
    const since = f.dial!.messages.length
    const answered = await notify(b.daemon, old.caller, old.cwd, [LINE])
    expect(answered, answered.err).toMatchObject({ code: 0, out: expect.stringMatching(SHOWN) })
    await f.dial!.next((m) => m.t === 'question' && JSON.stringify(m).includes(LINE), 30_000, 'B\'s card on A', since)
    // No loop: within the minute after the wake B reads no list and asks for its lane once.
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, 60_000 - (Date.now() - woken))))
    expect(backend.machineReads.get(b.machineId) ?? 0).toBe(listed)
    expect(backend.sendLaneAsks.get(b.machineId) ?? 0).toBe(1)
  }, 300_000)

  it('reads nothing new on a dial-less account, and nothing at idle on a woken B', async () => {
    const IDLE_MS = 120_000
    const reads = (f: Fleet) => [f.a.machineId, f.b.machineId].map((id) => [f.backend.machineReads.get(id) ?? 0, f.backend.listsSent.get(id) ?? 0])

    // No dial anywhere: two minutes idle cost no list read and no device socket on either computer.
    let f = await fresh({ dialOnA: false })
    const before = reads(f)
    await new Promise((resolve) => setTimeout(resolve, IDLE_MS))
    expect(reads(f)).toEqual(before)
    expect(f.backend.devicesOpen()).toBe(0)
    for (const machine of [f.a, f.b]) expect(machine.daemon.servicePids('devices')).toEqual([])

    // A's dial: B is woken by A's sync, and reads no list for it nor for two minutes after.
    f = await fresh()
    const listed = f.backend.machineReads.get(f.b.machineId) ?? 0
    await attached(f)
    await new Promise((resolve) => setTimeout(resolve, IDLE_MS))
    expect(f.backend.machineReads.get(f.b.machineId) ?? 0).toBe(listed)
  }, 420_000)

  // Each kind is made on B as its single-machine file makes it, and A's dial that says `needs` is told the row that file
  // asserts, with B's name in its place (#5683).
  describe('B\'s own Needs you rows', () => {
    const TURN_MS = 45_000
    /** A with a dial that says `needs`, and B holding its lane, so a need B makes now is new on A. */
    const linked = async (options: FleetOptions = {}): Promise<{ f: Fleet; needs: FakeDial }> => {
      const f = await fresh({ secondDialOnA: NEEDS_DIAL, ...options })
      await attached(f)
      await laneReady(f)
      return { f, needs: f.secondDial! }
    }
    /** The open scan's period on B (devices.ts OPEN_SCAN_MS), and room for the dialog look's reads after it. */
    const LOOK_MS = 90_000
    /** What ends every place on A: B's name. */
    const onB = (f: Fleet) => expect.stringMatching(new RegExp(`. · ${f.b.name}$`))

    /**
     * Both ends' log of a need of [kind] that crossed once for each of [takes]: B's post of it, taken, and A's take of it,
     * rung or quiet. Nothing of it but its kind: no line of either log holds any of [words] (its row's line and its id on A
     * among them), and no line of their devices any row's id or any of [agents]. Other parts of the daemon log a pane's
     * agent id whole (`[agent] create`), as dialStopped.e2e.ts says: not this feature's lines.
     */
    const crossed = async (f: Fleet, kind: string, takes: Array<'rang' | 'quiet'>, words: unknown[], agents: string[]): Promise<void> => {
      const said = (d: IsolatedDaemon, what: string): string[] =>
        d.log().split('\n').flatMap((line) => line.split(`[device] ${what} · ${kind} · `).slice(1))
      const posts = () => said(f.b.daemon, 'row · post')
      const taken = () => said(f.a.daemon, 'notice · take')
      await until(`both ends to log the ${kind}`, () => posts().length >= takes.length && taken().length >= takes.length || null, 30_000, 100)
      expect(posts()).toEqual(takes.map(() => 'taken'))
      expect(taken()).toEqual(takes)
      for (const { daemon } of [f.a, f.b]) {
        const lines = daemon.log().split('\n')
        expect(lines.filter((line) => words.some((each) => line.includes(String(each))))).toEqual([])
        expect(lines.filter((line) => /\[(device|observed|dialogs)\]/.test(line)
          && (/\b[wqdusr][0-9a-f]{8}\b/.test(line) || agents.some((id) => line.includes(id))))).toEqual([])
      }
    }

    it('a turn whose engine was killed in its pane on B is one row and one ring on A, gone as its pane closes', async () => {
      const { f, needs } = await linked()
      const { daemon } = f.b
      const { agentId, sessionId, tmuxPane, window } = await agentOnB(f)
      const started = window.next((frame) => frame.type === 'turn_started' && frame.agentId === agentId, TURN_MS, 'the held turn')
      window.send('message', { agentId, content: '!hold' })
      await started

      const since = needs.messages.length
      const left = window.next((frame) => frame.type === 'agent_deleted' && frame.payload?.agentId === agentId, 60_000, 'agent_deleted')
      const [, pid] = new RegExp(`claude pid=(\\d+) SessionStart\\(startup\\) session=${sessionId} ran`).exec(daemon.hookLog())!
      process.kill(Number(pid), 'SIGKILL')
      const shell = String((await left).payload?.successor)
      const row = await needsRow(needs, (each) => each.text === STOPPED_LINE, 'the stopped row from B', since)
      expect(row).toMatchObject({ id: expect.stringMatching(ROW), engine: 'claude', kind: 'pane', act: '', where: onB(f), ring: true })

      const closed = needs.messages.length
      await daemon.tmux.run('kill-pane', '-t', tmuxPane)
      await rowGone(needs, row.id, closed)
      expect(rings(needs, since)).toHaveLength(1)
      await crossed(f, 'stopped', ['rang'], [STOPPED_LINE, row.id], [agentId, sessionId, shell])
    }, 300_000)

    it('a dialog in a pane on B is a row on A in Harness\'s own line, rung once, gone once it closes there', async () => {
      const { f, needs } = await linked()
      const { agentId, sessionId, tmuxPane, window } = await agentOnB(f)
      await placedOnA(f)
      const line = dialogLine('account')
      /** Claude Code's account dialog, drawn in a turn, and its row on A. */
      const open = async (): Promise<{ since: number; row: Row }> => {
        const since = needs.messages.length
        window.send('message', { agentId, content: '!account' })
        return { since, row: await needsRow(needs, (each) => each.text === line, 'the dialog from B', since) }
      }
      /** Esc in the pane closes it, and its turn goes to its end. */
      const close = async ({ row }: { row: Row }): Promise<number> => {
        const pressed = needs.messages.length
        const ended = window.next((frame) => frame.type === 'turn_ended' && frame.agentId === agentId, TURN_MS, 'its turn ended')
        await f.b.daemon.tmux.run('send-keys', '-t', tmuxPane, 'Escape')
        const gone = needs.messages.indexOf(await rowGone(needs, row.id, pressed))
        await ended
        return gone
      }
      // As dialNeeds.e2e.ts's: one B first hears within 5 s of its lane is one that may have stood before it, and neither
      // rings nor opens (needs.ts PANE_SETTLE_MS). Nothing else says when that is over, so it is opened again until it is.
      const takes: Array<'rang' | 'quiet'> = []
      const rows: Row[] = []
      const { since, row } = await until('a dialog past the lane\'s settle', async () => {
        const each = await open()
        rows.push(each.row)
        takes.push(each.row.ring ? 'rang' : 'quiet')
        if (each.row.ring) return each
        await close(each)
        return undefined
      }, 60_000)
      expect(row).toMatchObject({ id: expect.stringMatching(ROW), agentId, engine: 'claude', kind: 'pane', act: '', where: onB(f), take: true })

      // Its turn's own answer rings after the row is gone: what rang is read up to there.
      const gone = await close({ row })
      expect(rings(needs, since, gone)).toHaveLength(1)
      await crossed(f, 'dialog', takes, [line, ...rows.map(({ id }) => id)], [agentId, sessionId])
    }, 300_000)

    it('a question in a pane on B is its frame on each of A\'s dials and one row, rung once; ✕ there leaves its frame, which closes once B answers', async () => {
      const { f, needs } = await linked()
      const dials = [f.dial!, needs]
      const { agentId, sessionId, tmuxPane, window } = await agentOnB(f)
      await placedOnA(f)
      const QUESTION = 'Which drink would you like?'
      const now = (): number[] => dials.map(({ messages }) => messages.length)
      const closes = (since: number[]): unknown[][] =>
        dials.map(({ messages }, i) => messages.slice(since[i]).filter((m) => m.t === 'question.close' && m.agentId === agentId).map((m) => m.id))

      /** Claude Code's question, asked in a turn: its frame on each dial, and its row on the one that says `needs`. */
      const ask = async (): Promise<{ since: number[]; frames: DialMessage[]; row: Row }> => {
        const since = now()
        window.send('message', { agentId, content: '!ask' })
        const frames = await Promise.all(dials.map((dial, i) =>
          dial.next((m) => m.t === 'question' && m.agentId === agentId, 60_000, 'the question from B', since[i])))
        return { since, frames, row: await needsRow(needs, (each) => each.text === QUESTION, 'the question\'s row from B', since[1]) }
      }
      /** Coffee chosen by its number in B's pane, and the turn goes to its end. The frame closes on each dial then, and
       *  only then; its turn's own answer rings after that, so what rang is read up to the press: where that was. */
      const answer = async ({ since, frames }: { since: number[]; frames: DialMessage[] }): Promise<number[]> => {
        const pressed = now()
        expect(closes(since)).toEqual([[], []])
        const ended = window.next((frame) => frame.type === 'turn_ended' && frame.agentId === agentId, TURN_MS, 'its turn ended')
        await f.b.daemon.tmux.run('send-keys', '-t', tmuxPane, '2')
        await Promise.all(dials.map((dial, i) =>
          dial.next((m) => m.t === 'question.close' && m.agentId === agentId && m.id === frames[i]!.id, 30_000, 'the question closed on A', pressed[i])))
        await ended
        return pressed
      }

      // As the dialog above: a question B first hears within 5 s of its lane is told, and its row neither rings nor opens.
      // Each is answered with its row on A: the row goes with it.
      const takes: Array<'rang' | 'quiet'> = []
      const rows: Row[] = []
      const { since, frames, row } = await until('a question past the lane\'s settle', async () => {
        const each = await ask()
        rows.push(each.row)
        takes.push(each.row.ring ? 'rang' : 'quiet')
        if (each.row.ring) return each
        await rowGone(needs, each.row.id, (await answer(each))[1]!)
        return undefined
      }, 60_000)
      // Its agent is the frames' agent: one need.
      expect(row).toMatchObject({ id: expect.stringMatching(ROW), agentId, machine: f.b.name, engine: 'claude', text: QUESTION, kind: 'pane', act: '', where: onB(f), ring: true, take: true })

      // ✕ on the row: it goes, and the question stays open on each dial, which can still read it.
      const ignored = needs.messages.length
      needs.send({ t: 'needs.ignore', id: row.id })
      await rowGone(needs, row.id, ignored)
      for (const dial of dials) {
        const from = dial.messages.length
        dial.send({ t: 'question.read', agentId, requestId: 'read-1' })
        expect(await dial.next((m) => m.t === 'question.state' && m.requestId === 'read-1', 30_000, 'the question read', from)).toMatchObject({ agentId, ok: true })
      }
      const pressed = await answer({ since, frames })
      expect(closes(since)).toEqual(frames.map(({ id }) => [id]))
      // One need on each dial: its one frame, and the ring of its row where there is one.
      expect(rings(dials[0]!, since[0]!, pressed[0])).toEqual([frames[0]])
      expect(rings(needs, since[1]!, pressed[1])).toEqual([frames[1], row])

      // The next, answered with its row still on A: the row goes with it.
      const next = await ask()
      rows.push(next.row)
      expect(next.row).toMatchObject({ agentId, kind: 'pane', act: '', ring: true })
      expect(next.row.id).not.toBe(row.id)
      await rowGone(needs, next.row.id, (await answer(next))[1]!)
      expect(closes(next.since)).toEqual(next.frames.map(({ id }) => [id]))
      await crossed(f, 'question', [...takes, 'rang'], [QUESTION, ...rows.map(({ id }) => id)], [agentId, sessionId])
    }, 300_000)

    it('a new Codex agent in a pane on B, its first turn failed at its usage limit, is one row and one ring on A, and a Reply spoken there reaches it', async () => {
      const { f, needs } = await linked()
      f.backend.speech = WORDS
      const { agentId, sessionId, window } = await agentOnB(f, 'codex')
      await placedOnA(f)
      const usage = QUOTA_CASES.find((c) => c.row === 'Codex no time')!

      // The agent's first turn, failed in the moment it starts: before B's devices, with no dial, have it in the core's list.
      const since = needs.messages.length
      window.send('message', { agentId, content: '!fail usage' })
      const row = await needsRow(needs, (each) => each.agentId === agentId, 'the usage row from B', since)
      expect(row).toMatchObject({ id: expect.stringMatching(ROW), engine: 'codex', text: usage.line, kind: 'pane', act: 'v', where: onB(f) })

      const pressed = needs.messages.length
      const started = window.next((frame) => frame.type === 'turn_started' && frame.agentId === agentId && String(frame.payload?.userMessage ?? '').includes(WORDS),
        60_000, 'the Reply as B\'s agent\'s prompt')
      expect(await speak(needs, agentId, row.id, 'reply-1')).toMatchObject({ t: 'voice.transcript', agentId, text: WORDS })
      await started
      await rowGone(needs, row.id, pressed)

      // The stop comes by two ways: its row on B's lane, and its failed turn's card on A's fleet. Whichever is first rings,
      // and the other is told quiet in its place. The Reply's own answer, behind both on its agent's order, is the barrier.
      const answer = await needs.next((m) => m.t === 'summary' && m.agentId === agentId && String(m.text).includes(WORDS), 60_000, 'the Reply\'s answer', pressed)
      const told = needs.messages.indexOf(answer)
      expect(rings(needs, since, told)).toHaveLength(1)
      const entries = needs.messages.slice(since).filter((m) => m.t === 'needs').flatMap(rowsOf)
      expect([...new Set(entries.map(({ id }) => id))]).toEqual([row.id])
      await crossed(f, 'quota', [rowRang(needs, row.id, since).length > 0 ? 'rang' : 'quiet'], [usage.line, usage.text, WORDS, row.id], [agentId, sessionId])
    }, 300_000)

    it('a permission prompt outside a pane on B is a wait on A, rung once; ✕ there hides it on B too, until a new prompt brings it back with no ring', async () => {
      const { f, needs } = await linked()
      const { daemon } = f.b
      await daemon.hooksInstalled(['claude'])
      // A's dial put Harness's plugin in Claude Code on B: its PermissionRequest hook, `harness device claude asked`, tells
      // of a prompt only where the plugin is on.
      const home = dirname(daemon.env.CLAUDE_PROJECTS_DIR!)
      const settings = join(home, 'settings.json')
      await until('the plugin on in B\'s Claude Code', () =>
        JSON.parse(readFileSync(settings, 'utf8')).enabledPlugins?.['harness-device@openharness'] === true || null, 60_000, 100)
      const engine = await Outside.start(daemon, 'fix-login', { TERM_PROGRAM: 'ghostty' })
      outside.push(engine)
      const cwd = join(daemon.projectsDir, engine.folder)
      const ASKED = 'printf hi'
      /** That hook, as a Claude Code of that folder runs it beside a prompt: the fake engine runs its settings' hooks, not
       *  a plugin's. */
      const asks = async (): Promise<void> => {
        const run = await harness(daemon, ['device', 'claude', 'asked'], cwd, { CLAUDE_CONFIG_DIR: home }, JSON.stringify({ session_id: engine.sessionId, cwd,
          hook_event_name: 'PermissionRequest', permission_mode: 'default', tool_name: 'Bash', tool_input: { command: ASKED, description: 'Say hi' } }))
        expect(run, run.err).toMatchObject({ code: 0, out: '' })
      }
      const isWait = (row: Row) => row.text === ASKED

      const since = needs.messages.length
      engine.type(`!permit ${ASKED}`)
      await until('its permission dialog', () => engine.ran(daemon, 'PermissionRequest'), 30_000, 100)
      await asks()
      const row = await needsRow(needs, isWait, 'the wait from B', since)
      expect(row).toMatchObject({ id: expect.stringMatching(ROW), name: engine.folder, machine: f.b.name, engine: 'claude', kind: 'wait', act: '', where: onB(f), ring: true, take: true })

      const pressed = needs.messages.length
      needs.send({ t: 'needs.ignore', id: row.id })
      const gone = needs.messages.indexOf(await rowGone(needs, row.id, pressed))
      // A new prompt while that one waits, with the same words. B posts a row only when it is another than it last posted,
      // so it comes back on A only where B had hidden it too. Nothing tells when A's ✕ reached B, and a prompt asked before
      // it did is hidden with the first: one more is asked then.
      const back = await until('the wait back on A', async () => {
        await asks()
        return needsRow(needs, isWait, 'the wait back', gone, 5_000).catch(() => null)
      }, 60_000)
      expect(back).toMatchObject({ name: engine.folder, kind: 'wait', act: '', where: onB(f) })

      // Allowed in its own terminal, its turn goes to its end.
      const answered = needs.messages.length
      engine.type('')
      await rowGone(needs, back.id, answered)
      expect(rings(needs, since)).toHaveLength(1)
      await crossed(f, 'wait', ['rang', 'quiet'], [ASKED, row.id, back.id], [engine.id, engine.sessionId])
    }, 300_000)

    it('a Claude Code at its trust dialog in a person\'s own tmux on B, which has no dial, is a row on A, rung once, gone once it is answered', async () => {
      const { f, needs } = await linked({ trustPromptB: true })
      const { daemon } = f.b
      await daemon.hooksInstalled(['claude'])
      const line = dialogLine('trust')
      /** Words of the fake's trust screen (harness/fakeEngine.mjs) that the row's line does not have. */
      const MARKER = 'Files here can run code'
      /** Each look's line in B's log: what it found at a dialog and read. */
      const looks = (): string[] => [...daemon.log().matchAll(/\[dialogs\] look · (\d+ found · \d+ read)/g)].map(([, said]) => said!)

      /** Claude Code at that dialog, started in a tmux session and a folder of its own, and its row on A. */
      const start = async (name: string): Promise<{ since: number; pane: string; row: Row }> => {
        const since = needs.messages.length
        const pane = await InOwnTmux.atDialog(daemon, name, name, 'claude')
        return { since, pane, row: await needsRow(needs, (each) => each.text === line, 'the dialog from B', since, LOOK_MS) }
      }
      /** Answered in the pane (Claude Code highlights `No, exit` first): its SessionStart lists it on B. */
      const answer = async ({ pane, row }: { pane: string; row: Row }): Promise<void> => {
        const pressed = needs.messages.length
        await daemon.tmux.run('send-keys', '-t', pane, 'Down')
        await daemon.tmux.run('send-keys', '-t', pane, 'Enter')
        await rowGone(needs, row.id, pressed)
      }
      // B looks once as its lane opens, and says nothing of a look that read nothing. One started in time for that look is
      // quiet, as one that may have stood before the lane (needs.ts PANE_SETTLE_MS): the next is for the look after it.
      const rows: Row[] = []
      let dialog = await start('person')
      rows.push(dialog.row)
      if (!dialog.row.ring) {
        await answer(dialog)
        dialog = await start('person-again')
        rows.push(dialog.row)
      }
      const { since, row } = dialog
      expect(row).toMatchObject({ id: expect.stringMatching(ROW), machine: f.b.name, engine: 'claude', kind: 'pane', act: '', where: onB(f), ring: true, take: true })

      // Read again at B's next look while it shows: the row A holds, with no second ring.
      const read = looks().length
      await until('B\'s next look', () => looks().length > read || null, LOOK_MS, 500)
      expect(looks().at(-1)).toBe('1 found · 1 read')

      await answer(dialog)
      expect(rings(needs, since)).toHaveLength(1)
      expect(JSON.stringify(needs.messages)).not.toContain(MARKER)
      await crossed(f, 'dialog', rows.map(({ ring }) => ring ? 'rang' : 'quiet'), [line, MARKER, ...rows.map(({ id }) => id)], rows.map(({ agentId }) => String(agentId)))
    }, 300_000)
  })

  describe.skipIf(!process.env.HARNESS_E2E_SERVICES_DIR)('on the real backend', () => {
    const who = account('notices')
    const SERIAL = 'E2E-DIAL'
    let backend: RealBackend | undefined
    let folder = ''
    let desk: Desk
    beforeAll(async () => {
      folder = mkdtempSync(join(tmpdir(), 'harness-notices-desk-'))
      desk = new Desk(join(folder, 'dials.json'))
      writeFileSync(desk.file, '[]')
      backend = await startRealBackend([who], () => {})
    }, 180_000)
    afterAll(async () => {
      await desk.close()
      await backend?.stop()
      rmSync(folder, { recursive: true, force: true })
    })

    /** A pins and trusts B's key and B A's, each read from the account's device key log: nothing here writes either file. */
    const trusting = ({ a, b }: Computers): Promise<unknown> => until('each computer to trust the other by the device key log', () => {
      const names = (d: IsolatedDaemon, file: string, machineId: string): boolean => {
        const path = join(d.dataDir, 'e2e', file)
        return existsSync(path) && (JSON.parse(readFileSync(path, 'utf8')) as Array<{ machineId?: string }>).some((each) => each.machineId === machineId)
      }
      return ['machinePeers.json', 'paired.json'].every((file) => names(a.daemon, file, b.machineId) && names(b.daemon, file, a.machineId)) || null
    }, 90_000, 200)
    /** Until the backend's list of the account's machines says whether A has a dial. */
    const backendSays = (machineId: string, dial: boolean): Promise<unknown> => until(`the backend to say ${dial ? 'a' : 'no'} dial on A`, async () => {
      const { body } = await backend!.api(who, '/api/machines')
      const rows = (body.machines ?? body.data.machines) as Array<{ machineId: string; dial?: boolean }>
      return (rows.find((each) => each.machineId === machineId)!.dial === true) === dial || null
    }, 30_000, 100)

    it('clears B\'s card by ✕ on A\'s dial, answers no dial once it is unplugged, and rings it again, once, when it is back', async () => {
      const A = await signIn(backend!, who, { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: desk.file })
      const B = await signIn(backend!, who)
      windows.push(A.client, B.client)
      const both: Computers = { a: A, b: B }
      let dial: FakeDial | undefined
      onTestFailed(() => {
        for (const [name, { daemon }] of [['A', A], ['B', B]] as const) console.log(`---- daemon ${name} log\n${daemon.log().split('\n').slice(-200).join('\n')}`)
        console.log(`---- backend log\n${readFileSync(backend!.logPath, 'utf8').split('\n').slice(-100).join('\n')}`)
        console.log(`---- the dial heard\n${dial?.messages.map((m) => m.t).join(' ')}`)
        for (const m of dial?.messages.filter((m) => m.t === 'needs') ?? []) console.log(JSON.stringify(m))
      })
      await trusting(both)
      for (const { daemon } of [A, B]) await listMachines(daemon)
      dial = await desk.plug(SERIAL, 'e2:e0:00:00:00:01', NEEDS_DIAL.capabilities)
      await dial.next((m) => m.t === 'agents.end', 60_000, 'its first list')
      await backendSays(A.machineId, true)
      await laneReady(both)
      const { agentId, window, caller, cwd } = await agentOnB(both)

      // ✕ on the row of B's card: gone from A's dial at once, closed on B, and its agent told nothing.
      const told = window.frames.length
      const shown = await notify(B.daemon, caller, cwd, [LINE, '--waiting'])
      expect(shown, shown.err).toMatchObject({ code: 0, out: expect.stringMatching(SHOWN) })
      const row = await needsRow(dial, (each) => each.text === waiting(LINE), 'the card from B as a row')
      expect(row).toMatchObject({ id: expect.stringMatching(ROW), kind: 'card', ring: true })
      const open = async (): Promise<string> => {
        const list = await notify(B.daemon, caller, cwd, ['--list'])
        expect(list.code, list.err).toBe(0)
        return list.out
      }
      expect(await open()).toContain(shown.out.slice('shown '.length))
      const pressed = dial.messages.length
      dial.send({ t: 'needs.ignore', id: row.id })
      await rowGone(dial, row.id, pressed)
      await until('B\'s list of its open cards to be empty', async () => await open() === '' || null, 30_000, 200)
      // The person's own next words are the barrier: they start the agent's first turn since its card.
      await window.turn(agentId, 'carry on')
      expect(window.frames.slice(told).filter((frame) => frame.type === 'turn_started' && frame.agentId === agentId)
        .map((frame) => frame.payload?.userMessage)).toEqual(['carry on'])

      // A's dial unplugged: B is told `no dial`, and at once.
      const plain = outsider(B.daemon)
      // Attached longer than B's list is fresh (45 s) and A's minute for a sync, as a person's dial is.
      await new Promise((resolve) => setTimeout(resolve, 61_000))
      await desk.unplug(SERIAL)
      await untilUnplugged(A.client, SERIAL)
      await backendSays(A.machineId, false)
      // Against another command asked just before, which answers at once: what is bounded is the wait for a dial, not Node's start.
      const list = await notify(B.daemon, plain.caller, plain.cwd, ['--list'])
      const none = await notify(B.daemon, plain.caller, plain.cwd, [AGAIN])
      expect(none, none.err).toMatchObject({ code: 0, out: 'no dial' })
      console.log(`[notifyAcrossMachines] A's dial unplugged, real backend: notify took ${none.ms} ms, --list ${list.ms} ms`)
      expect(none.ms - list.ms).toBeLessThan(1_000)

      // The same dial in again: A tells B, and B's notice rings it, once.
      const synced = (): number => A.daemon.log().split('[device] notice · sync · ok').length
      let before = synced()
      let plugged = Date.now()
      dial = await desk.plug(SERIAL, 'e2:e0:00:00:00:01', NEEDS_DIAL.capabilities)
      await until('A\'s sync of B once the dial is back', () => synced() > before || null, 60_000, 100)
      const toldAt = Date.now()
      console.log(`[notifyAcrossMachines] A's dial back after a minute: B told in ${toldAt - plugged} ms`)
      const again = await notify(B.daemon, plain.caller, plain.cwd, [AGAIN])
      expect(again, again.err).toMatchObject({ code: 0, out: expect.stringMatching(SHOWN) })
      const back = await needsRow(dial, (each) => each.text === AGAIN, 'B\'s card on the dial again')
      // The list asked for now is the barrier: no second ring came before it.
      const asked = dial.messages.length
      dial.send({ t: 'agents.list' })
      const end = await dial.next((m) => m.t === 'agents.end', 30_000, 'the list', asked)
      await dial.next((m) => m.t === 'needs', 30_000, 'the rows after the list', dial.messages.indexOf(end))
      expect(rowRang(dial, back.id)).toHaveLength(1)
      expect(anyRowRang(dial, 0)).toHaveLength(1)

      // Out and in again inside A's minute for B, while B read its list, as it does when a machine is renamed: A tells B
      // at once, with no wait for the minute.
      await desk.unplug(SERIAL)
      await untilUnplugged(A.client, SERIAL)
      await backendSays(A.machineId, false)
      expect((await backend!.api(who, `/api/machines/${A.machineId}`, 'PATCH', { name: 'Studio' })).status).toBe(200)
      await until('B\'s list to say no dial on A', () => {
        const rows = JSON.parse(readFileSync(join(B.daemon.dataDir, 'machines.json'), 'utf8')).machines as Array<{ name: string; dial?: boolean }>
        return rows.some((each) => each.name === 'Studio' && each.dial !== true) || null
      }, 30_000, 100)
      before = synced()
      plugged = Date.now()
      dial = await desk.plug(SERIAL, 'e2:e0:00:00:00:01', NEEDS_DIAL.capabilities)
      await until('A\'s sync of B inside its minute', () => synced() > before || null, 90_000, 200)
      console.log(`[notifyAcrossMachines] A's dial back inside the minute: B told in ${Date.now() - plugged} ms, ${Date.now() - toldAt} ms after the last`)
      expect(Date.now() - toldAt).toBeLessThan(30_000)
      const sooner = await notify(B.daemon, plain.caller, plain.cwd, [LINE])
      expect(sooner, sooner.err).toMatchObject({ code: 0, out: expect.stringMatching(SHOWN) })
      await needsRow(dial, (each) => each.text === LINE, 'B\'s card on the dial back inside the minute')
    }, 300_000)
  })
})
