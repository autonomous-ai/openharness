/**
 * `harness eye` on the real daemon (docs/plans/2026-12-11-eye-host-design.md,
 * docs/plans/2026-12-11-eye-every-engine-design.md): the real command, run by an agent in its own pane as its shell tool
 * runs it (harness/paneRunner.ts), so its parents prove the pane. It reaches the devices' eye module, which asks the core
 * whose agent that pane is and speaks to a fake Eye on a pseudo-terminal (harness/fakeEye.ts) as it speaks to the
 * Watcher on USB:
 * - a look reaches the Eye with the agent's name as the daemon names it, its engine and its lab; the command says
 *   `looking…`, then prints the bare path of the photo, a 0600 file in a 0700 folder, and says `deleted in 10 min`; a
 *   window on this computer hears the Eye and the look in `dial_status.eye`, and never the path or the ask (spec tests 1,
 *   4 and 8);
 * - an OpenCode agent, which sets no session variable, reaches the Eye as OpenCode, from Anomaly;
 * - a plain terminal's command is refused: the Eye can't name its engine;
 * - with the Eye off, the command exits 4 and the Eye gets no `eye.look` (spec test 2);
 * - the command killed mid-transfer: the Eye is told to stop, what it still sends is dropped, no file is left, and the
 *   next ask gets its `eye.look` (spec tests 3 and 7);
 * - the devices process restarting ends an ask with exit 5, and the Eye is welcomed again for the next one;
 * - another agent's command naming this one's pane (a copied TMUX_PANE) is refused, and outside a Harness agent the
 *   command exits 5.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { EYE_WHY } from '../src/cable/eye/eyeWire.js'
import { NAMED_ANOTHER, UNPROVEN } from '../src/lib/callerPane.js'
import { LocalClient, type Frame } from './harness/client.js'
import { fakeEngineShim, IsolatedDaemon, sourcesCli, until } from './harness/daemon.js'
import { devicesPids } from './harness/desk.js'
import { PtyEye } from './harness/fakeEye.js'
import { inPane, startInPane, withPaneRunner } from './harness/paneRunner.js'

// The run's bundle when there is one (E2E_BUNDLE), as the daemon runs: tsx and the sources by their paths otherwise.
const CLI_ENTRY = process.env.E2E_BUNDLE_PATH ? [process.env.E2E_BUNDLE_PATH] : sourcesCli()
/** The Eye's USB serial number, and the id the devices give it: the CH342's MI_02. */
const SERIAL = 'E2E-EYE'
const EYE_ID = `eye:${SERIAL}:2`
/** The agent's name, chosen as a person renames it, so the daemon's name for it is fixed. */
const NAME = 'Bench watcher'
const ASK = /^[0-9a-f]{32}$/
const PANE = /^%\d+$/
/** A JPEG's start and end around bytes of its own: three of the cable's 8 KiB slices, so a transfer can stop midway. */
const photo = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(20_000), Buffer.from([0xff, 0xd9])])

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

const row = async (client: LocalClient, agentId: string) =>
  ((await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents)
    .find((agent) => agent.id === agentId)

/** A Harness agent of [engine] in its tmux pane, created as the desktop creates one and renamed [name], so the daemon's
 *  name for it is fixed: its id and pane. */
async function create(d: IsolatedDaemon, client: LocalClient, engine = 'claude', name = NAME): Promise<{ id: string; pane: string }> {
  const cwd = join(d.projectsDir, `firmware-${engine}`)
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine, cwd, ...(engine === 'claude' ? { bypassPermission: true } : {}) }, 90_000)
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  const agent = await until(`the ${engine} agent to run in its pane`, async () => {
    const found = await row(client, created.agent.id)
    return found?.status === 'active' && PANE.test(String(found.tmuxPane ?? '')) ? found : null
  }, 60_000, 500)
  const renamed = await client.request('agent_update', { agentId: created.agent.id, name }, 30_000)
  expect(renamed.error, JSON.stringify(renamed)).toBeUndefined()
  await until('the new name in the list', async () => (await row(client, created.agent.id))?.name === name || null, 15_000, 250)
  return { id: created.agent.id, pane: String(agent.tmuxPane) }
}

/** A fake `opencode`, signed out, as eagerOpenCode.e2e.ts starts one: its probes answer, its `api` calls fail, and its
 *  launch stays up in its pane, where it runs the commands handed to it. */
const fakeOpenCode = (d: IsolatedDaemon): string => withPaneRunner(d, `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('opencode v1.0.18'); process.exit(0) }
if (args.includes('--help')) { console.log('--auto --session --prompt --agent'); process.exit(0) }
if (args[0] === 'models') { console.log('fixture/model'); process.exit(0) }
if (args[0] === 'api') process.exit(2);
const id = args.includes('--session') ? args[args.indexOf('--session') + 1] : 'ses_' + process.pid;
process.title = ('opencode --session ' + id).padEnd(160);
console.log('fixture-opencode-ready'); console.log('┃');
setInterval(() => {}, 1000);
`)

/** Every file under [dir], however deep. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
}

const mode = (path: string): number => statSync(path).mode & 0o777

describe('harness eye', () => {
  let daemon: IsolatedDaemon | undefined
  let eye: PtyEye | undefined
  let window: LocalClient | undefined
  const children: ChildProcess[] = []
  afterEach(async () => {
    for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    window?.close()
    await eye?.close()
    await daemon?.close()
    daemon = undefined
    eye = undefined
    window = undefined
  })

  /** A daemon whose `claude` (and, asked, `opencode`) runs the commands handed to its pane, with a window open on it,
   *  then the fake Eye plugged in: the window is there before the devices process starts (they start once a port is
   *  listed), so it hears every `dial_status` they send. Resolves once the window hears the Eye greeted and on. */
  const fresh = async (opencode = false): Promise<{ d: IsolatedDaemon; window: LocalClient; eye: PtyEye; greeted: number }> => {
    const d = await IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false' } })
    daemon = d
    writeFileSync(join(d.root, 'bin', 'claude'), withPaneRunner(d, fakeEngineShim('claude', { ...d.engineConfig })), { mode: 0o755 })
    if (opencode) {
      d.env.OPENCODE_PATH = join(d.root, 'bin', 'opencode')
      d.env.OPENCODE_DATA_DIR = join(d.env.HOME!, 'opencode', 'data')
      d.env.OPENCODE_PLUGIN_DIR = join(d.env.HOME!, 'opencode', 'plugin')
      writeFileSync(d.env.OPENCODE_PATH, fakeOpenCode(d), { mode: 0o755 })
    }
    const desk = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = desk
    writeFileSync(desk, '[]')
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })
    await d.start()
    const w = await LocalClient.connect(d)
    window = w
    const fake = new PtyEye()
    eye = fake
    onTestFailed(() => { console.log(`---- the fake Eye heard\n${fake.received.map((m) => JSON.stringify(m)).join('\n')}`) })
    writeFileSync(desk, JSON.stringify([{ path: await fake.start(), serial: SERIAL, eye: true }]))
    const on = await w.waitFor((f) => f.type === 'dial_status' && f.payload?.eye?.state?.plugged === true
      && f.payload.eye.state.on === true, 60_000, 'dial_status.eye with the Eye greeted and on')
    return { d, window: w, eye: fake, greeted: w.frames.indexOf(on) + 1 }
  }

  /** The isolated daemon's data folder, which a person's pane finds by default. It is no identity: the pane is. */
  const home = (d: IsolatedDaemon) => ({ ADAPTER_DATA_DIR: d.dataDir })
  /** `harness eye <args>` run by the agent in its own pane. */
  const ask = (d: IsolatedDaemon, client: LocalClient, agentId: string, args: string[]) =>
    startInPane(d, client, agentId, ['eye', ...args], home(d))

  /** `harness eye <args>` from this test's process, in no Harness pane: the daemon's environment, with no tmux
   *  variable of this process's own. */
  function outside(d: IsolatedDaemon, args: string[]): Promise<{ code: number | null; out: string; err: string }> {
    const env: NodeJS.ProcessEnv = { ...d.env }
    delete env.TMUX
    delete env.TMUX_PANE
    const child = spawn(process.execPath, [...CLI_ENTRY, 'eye', ...args], { cwd: d.projectsDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
    children.push(child)
    let out = '', err = ''
    child.stdout!.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.stderr!.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    return new Promise((resolve) => child.once('close', (code) => resolve({ code, out: out.trim(), err: err.trim() })))
  }

  /** The first message the fake Eye heard from [since] on that passes [test]. */
  const heard = (fake: PtyEye, what: string, test: (m: Record<string, unknown>) => boolean, since = 0, ms = 30_000) =>
    until(`the Eye to hear ${what}`, () => fake.received.slice(since).find(test), ms, 50)
  const looks = (fake: PtyEye) => fake.received.filter((m) => m.t === 'eye.look')
  /** The command's `looking…`: its eye.look went out. */
  const looking = (command: { err(): string }) => until('the command to say looking…', () => command.err().includes('looking…'), 30_000, 50)
  /** The window's first `dial_status.eye` from [since] on with a look sent. */
  const toldSent = (w: LocalClient, since: number) => w.waitFor((f) => f.type === 'dial_status'
    && (f.payload?.eye?.activity as Array<Record<string, unknown>> | undefined)?.some((entry) => entry.outcome === 'sent') === true,
  30_000, 'dial_status.eye with the look', since)

  it('a look from a Harness agent reaches the Eye with its name and lab, and its photo reaches it alone', async () => {
    const { d, window, eye, greeted } = await fresh()
    const agent = await create(d, window)
    const jpeg = photo()

    const look = ask(d, window, agent.id, ['look'])
    const asked = await heard(eye, 'the eye.look', (m) => m.t === 'eye.look')
    expect(asked).toEqual({ t: 'eye.look', ask: expect.stringMatching(ASK), agent: NAME, lab: 'Anthropic', engine: 'Claude Code', kind: 'look' })
    await looking(look)
    eye.image(asked.ask as string, jpeg)
    const { code, out: printed, err } = await look.done

    expect({ code, err: err.trim().split('\n') }).toEqual({ code: 0, err: ['looking…', 'deleted in 10 min'] })
    // The bare path, whole: one line, a folder of its own under the data folder's eye/.
    expect(printed.trim().split('\n')).toHaveLength(1)
    const out = printed.trim()
    const folder = dirname(out)
    expect({ eye: dirname(folder), folder: basename(folder), file: basename(out) })
      .toEqual({ eye: join(d.dataDir, 'eye'), folder: expect.stringMatching(ASK), file: 'look.jpg' })
    expect(readFileSync(out).equals(jpeg)).toBe(true)
    if (process.platform !== 'win32') {
      expect({ eye: mode(join(d.dataDir, 'eye')), folder: mode(folder), file: mode(out) }).toEqual({ eye: 0o700, folder: 0o700, file: 0o600 })
    }
    expect(looks(eye)).toHaveLength(1)

    // The window hears who looked, and when, as the Eye's Activity, and nothing of the photo, its folder or the ask.
    const told = await toldSent(window, greeted)
    expect(Object.keys(told.payload!.eye).sort()).toEqual(['activity', 'id', 'state'])
    expect(told.payload!.eye).toMatchObject({ id: EYE_ID, state: { plugged: true, on: true },
      activity: [{ at: expect.any(Number), agent: NAME, lab: 'Anthropic', kind: 'look', outcome: 'sent' }] })
    const frames = JSON.stringify(window.frames)
    for (const secret of [asked.ask as string, basename(folder), 'look.jpg']) expect(frames).not.toContain(secret)
    expect(d.log()).not.toContain(basename(folder))
  })

  it('an OpenCode agent\'s look reaches the Eye as OpenCode, from Anomaly', async () => {
    const { d, window, eye, greeted } = await fresh(true)
    const agent = await create(d, window, 'opencode', 'Bench opencode')

    const look = ask(d, window, agent.id, ['look'])
    const asked = await heard(eye, 'the eye.look', (m) => m.t === 'eye.look')
    expect(asked).toEqual({ t: 'eye.look', ask: expect.stringMatching(ASK), agent: 'Bench opencode', lab: 'Anomaly', engine: 'OpenCode', kind: 'look' })
    await looking(look)
    eye.image(asked.ask as string, photo())
    expect((await look.done).code).toBe(0)
    expect((await toldSent(window, greeted)).payload!.eye.activity)
      .toEqual([{ at: expect.any(Number), agent: 'Bench opencode', lab: 'Anomaly', kind: 'look', outcome: 'sent' }])
  })

  it('a plain terminal\'s command is refused: \'The Eye can\'t name this engine.\'', async () => {
    const { d, window, eye } = await fresh()
    const cwd = join(d.projectsDir, 'tile')
    mkdirSync(cwd, { recursive: true })
    const created = await window.request('agent_create', { engine: 'terminal', cwd }, 60_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    await until('the terminal\'s shell to run', async () => {
      const answer = await window.request('terminal_info', { agentId: created.agent.id }, 10_000)
      return answer.command && !answer.error && answer.command !== 'sh' ? answer : null
    }, 30_000, 500)
    const pane = await until('the terminal\'s pane', async () => {
      const found = String((await row(window, created.agent.id))?.tmuxPane ?? '')
      return PANE.test(found) ? found : null
    }, 30_000, 250)

    // Typed into its shell, as a person types it there.
    const [out, err, code] = ['t.out', 't.err', 't.code'].map((name) => join(d.root, name))
    const command = ['env', ...Object.entries(home(d)).map(([key, value]) => `${key}=${value}`), process.execPath, ...CLI_ENTRY, 'eye', 'look']
    await d.tmux.run('send-keys', '-t', pane, '-l', `${command.map(quote).join(' ')} >${quote(out!)} 2>${quote(err!)}; echo $? >${quote(code!)}`)
    await d.tmux.run('send-keys', '-t', pane, 'Enter')
    const ended = await until('the terminal\'s command to end', () => {
      try { return readFileSync(code!, 'utf8').trim() || null } catch { return null }
    }, 60_000, 100)

    expect({ code: ended, out: readFileSync(out!, 'utf8').trim() }).toEqual({ code: '5', out: EYE_WHY.unnamed })
    expect(looks(eye)).toEqual([])
  })

  it('with the Eye off, the command exits 4 and the Eye gets no eye.look', async () => {
    const { d, window, eye, greeted } = await fresh()
    const agent = await create(d, window)
    eye.state({ lens: 'clear', aimed: true, on: false })
    await window.waitFor((f: Frame) => f.type === 'dial_status' && f.payload?.eye?.state?.on === false, 30_000, 'dial_status.eye with the Eye off', greeted)

    expect(await inPane(d, window, agent.id, ['eye', 'look'], home(d)))
      .toEqual({ code: 4, out: 'The Eye is off. Ask a person to turn it on.\n', err: '' })
    expect(looks(eye)).toEqual([])
  })

  it('killed mid-transfer, the command\'s file is gone and the next ask gets its eye.look', async () => {
    const { d, window, eye } = await fresh()
    const agent = await create(d, window)
    const cut = photo()

    const first = ask(d, window, agent.id, ['look'])
    const asked = await heard(eye, 'the first eye.look', (m) => m.t === 'eye.look')
    await looking(first)
    // One slice of three is on its way when the command is killed.
    eye.imageStart(asked.ask as string, cut, 8192)
    const from = eye.received.length
    process.kill(await first.pid, 'SIGKILL')
    expect(await heard(eye, 'the eye.close', (m) => m.t === 'eye.close', from))
      .toEqual({ t: 'eye.close', ask: asked.ask, why: 'cancelled' })
    // What the Eye still sends for it is no one's: dropped, and nothing written.
    eye.imageEnd(asked.ask as string, cut, 8192)
    await until('the devices to drop the rest', () => d.log().includes('[eye] unasked data'), 30_000, 50)
    expect(filesUnder(join(d.dataDir, 'eye'))).toEqual([])

    const jpeg = photo()
    const next = ask(d, window, agent.id, ['look'])
    const again = await heard(eye, 'the next eye.look', (m) => m.t === 'eye.look', from)
    expect(again).toMatchObject({ t: 'eye.look', agent: NAME, kind: 'look' })
    expect(again.ask).not.toBe(asked.ask)
    await looking(next)
    eye.image(again.ask as string, jpeg)
    const done = await next.done
    expect(done.code).toBe(0)
    expect(filesUnder(join(d.dataDir, 'eye'))).toEqual([done.out.trim()])
    expect(readFileSync(done.out.trim()).equals(jpeg)).toBe(true)
  })

  it('the devices process restarting ends an ask with exit 5', async () => {
    const { d, window, eye } = await fresh()
    const agent = await create(d, window)

    const first = ask(d, window, agent.id, ['look'])
    await heard(eye, 'the eye.look', (m) => m.t === 'eye.look')
    await looking(first)
    const from = eye.received.length
    for (const pid of devicesPids(d)) process.kill(pid, 'SIGKILL')
    expect(await first.done).toMatchObject({ code: 5, out: 'No Eye on this computer.\n' })

    // The master starts them again, and they welcome the Eye anew: its next ask is looked at.
    await heard(eye, 'a welcome from the devices started again', (m) => m.t === 'welcome', from, 90_000)
    const jpeg = photo()
    const next = ask(d, window, agent.id, ['look'])
    const again = await heard(eye, 'the next eye.look', (m) => m.t === 'eye.look', from)
    await looking(next)
    eye.image(again.ask as string, jpeg)
    const done = await next.done
    expect(done.code).toBe(0)
    expect(readFileSync(done.out.trim()).equals(jpeg)).toBe(true)
  })

  it('a copied TMUX_PANE is refused, and outside a Harness agent the command exits 5', async () => {
    const { d, window, eye } = await fresh()
    const agent = await create(d, window)
    const other = await create(d, window, 'claude', 'Bench other')

    // Another agent's command names the first agent's pane. Its parents prove its own pane, in the same tmux server as
    // the pane it names, whose ids never repeat: the proof refuses it every time, wherever this test runs. Run from this
    // test's process instead, it collided when the developer's own tmux pane had the agent's pane id: that pane was
    // proven, and the core named no agent on it ('Run it in a Harness agent.').
    for (const args of [['look'], ['show', 'flashing']]) {
      expect(await inPane(d, window, other.id, ['eye', ...args], { ...home(d), TMUX_PANE: agent.pane }), args.join(' '))
        .toEqual({ code: 5, out: `${NAMED_ANOTHER}\n`, err: '' })
    }
    // No pane at all. In no tmux, the command says so itself. In a developer's tmux pane, its parents prove that pane,
    // and the core names no agent on it (one of this daemon's with the same pane id runs a process the parents lack), or
    // the proof refuses it (UNPROVEN). The command's specs pin each case.
    const bare = await outside(d, ['look'])
    expect({ code: bare.code, err: bare.err }).toEqual({ code: 5, err: '' })
    expect([EYE_WHY.notAgent, UNPROVEN]).toContain(bare.out)
    expect(eye.received.filter((m) => m.t === 'eye.look' || m.t === 'eye.show')).toEqual([])
  })
})
