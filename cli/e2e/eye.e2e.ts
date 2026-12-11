/**
 * `harness eye` on the real daemon (docs/plans/2026-12-11-eye-host-design.md, Task 13 of
 * docs/plans/2026-12-11-eye-m2-plan.md): the real command, run as a Harness agent's shell runs it, with that agent's own
 * variables, reaches the devices' eye module, which speaks to a fake Eye on a pseudo-terminal (harness/fakeEye.ts) as it
 * speaks to the Watcher on USB:
 * - a look reaches the Eye with the agent's name as the daemon names it, its engine and its lab; the command says
 *   `looking…`, then prints the bare path of the photo, a 0600 file in a 0700 folder, and says `deleted in 10 min`; a
 *   window on this computer hears the Eye and the look in `dial_status.eye`, and never the path or the ask (spec tests 1,
 *   4 and 8);
 * - with the Eye off, the command exits 4 and the Eye gets no `eye.look` (spec test 2);
 * - the command killed mid-transfer: the Eye is told to stop, what it still sends is dropped, no file is left, and the
 *   next ask gets its `eye.look` (spec tests 3 and 7);
 * - the devices process restarting ends an ask with exit 5, and the Eye is welcomed again for the next one;
 * - outside a Harness agent, the command exits 5 `Run it in a Harness agent.`
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient, type Frame } from './harness/client.js'
import { IsolatedDaemon, sourcesCli, until } from './harness/daemon.js'
import { devicesPids } from './harness/desk.js'
import { PtyEye } from './harness/fakeEye.js'

// The run's bundle when there is one (E2E_BUNDLE), as the daemon runs: tsx and the sources by their paths otherwise.
const CLI_ENTRY = process.env.E2E_BUNDLE_PATH ? [process.env.E2E_BUNDLE_PATH] : sourcesCli()
/** The Eye's USB serial number, and the id the devices give it: the CH342's MI_02. */
const SERIAL = 'E2E-EYE'
const EYE_ID = `eye:${SERIAL}:2`
/** The agent's name, chosen as a person renames it, so the daemon's name for it is fixed. */
const NAME = 'Bench watcher'
const ASK = /^[0-9a-f]{32}$/
/** A JPEG's start and end around bytes of its own: three of the cable's 8 KiB slices, so a transfer can stop midway. */
const photo = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(20_000), Buffer.from([0xff, 0xd9])])

interface Ran { code: number | null; out: string; err: string }
interface Running { child: ChildProcess; err(): string; done: Promise<Ran> }

const row = async (client: LocalClient, agentId: string) =>
  ((await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents)
    .find((agent) => agent.id === agentId)

/** A Harness agent in a tmux pane, created as the desktop creates one and renamed NAME, and the session the core bound
 *  to it. */
async function create(d: IsolatedDaemon, client: LocalClient): Promise<{ id: string; sessionId: string }> {
  const cwd = join(d.projectsDir, 'firmware')
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  const agent = await until('the agent to bind its conversation', async () => {
    const found = await row(client, created.agent.id)
    return found?.sessionId && found.status === 'active' ? found : null
  }, 60_000, 500)
  const renamed = await client.request('agent_update', { agentId: created.agent.id, name: NAME }, 30_000)
  expect(renamed.error, JSON.stringify(renamed)).toBeUndefined()
  await until('the new name in the list', async () => (await row(client, created.agent.id))?.name === NAME || null, 15_000, 250)
  return { id: created.agent.id, sessionId: String(agent.sessionId) }
}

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

  /** A daemon with a window open on it, then the fake Eye plugged in: the window is there before the devices process
   *  starts (they start once a port is listed), so it hears every `dial_status` they send. Resolves once the window hears
   *  the Eye greeted and on. */
  const fresh = async (): Promise<{ d: IsolatedDaemon; window: LocalClient; eye: PtyEye; greeted: number }> => {
    const d = await IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false' } })
    daemon = d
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

  /** `harness eye <args>` as an agent's shell runs it: the daemon's environment and the caller's variables. */
  function run(d: IsolatedDaemon, caller: Record<string, string>, args: string[]): Running {
    const child = spawn(process.execPath, [...CLI_ENTRY, 'eye', ...args], {
      cwd: d.projectsDir, env: { ...d.env, ...caller }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(child)
    let out = '', err = ''
    child.stdout!.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.stderr!.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    const done = new Promise<Ran>((resolve) => child.once('close', (code) => resolve({ code, out: out.trim(), err: err.trim() })))
    return { child, err: () => err, done }
  }

  /** The first message the fake Eye heard from [since] on that passes [test]. */
  const heard = (fake: PtyEye, what: string, test: (m: Record<string, unknown>) => boolean, since = 0, ms = 30_000) =>
    until(`the Eye to hear ${what}`, () => fake.received.slice(since).find(test), ms, 50)
  const looks = (fake: PtyEye) => fake.received.filter((m) => m.t === 'eye.look')
  /** The command's `looking…`: its eye.look went out. */
  const looking = (command: Running) => until('the command to say looking…', () => command.err().includes('looking…'), 30_000, 50)
  const caller = (sessionId: string) => ({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: sessionId })

  it('a look from a Harness agent reaches the Eye with its name and lab, and its photo reaches it alone', async () => {
    const { d, window, eye, greeted } = await fresh()
    const agent = await create(d, window)
    const jpeg = photo()

    const look = run(d, caller(agent.sessionId), ['look'])
    const asked = await heard(eye, 'the eye.look', (m) => m.t === 'eye.look')
    expect(asked).toEqual({ t: 'eye.look', ask: expect.stringMatching(ASK), agent: NAME, lab: 'Anthropic', engine: 'Claude Code', kind: 'look' })
    await looking(look)
    eye.image(asked.ask as string, jpeg)
    const { code, out, err } = await look.done

    expect({ code, err: err.split('\n') }).toEqual({ code: 0, err: ['looking…', 'deleted in 10 min'] })
    // The bare path, whole: one line, a folder of its own under the data folder's eye/.
    expect(out.split('\n')).toHaveLength(1)
    const folder = dirname(out)
    expect({ eye: dirname(folder), folder: basename(folder), file: basename(out) })
      .toEqual({ eye: join(d.dataDir, 'eye'), folder: expect.stringMatching(ASK), file: 'look.jpg' })
    expect(readFileSync(out).equals(jpeg)).toBe(true)
    if (process.platform !== 'win32') {
      expect({ eye: mode(join(d.dataDir, 'eye')), folder: mode(folder), file: mode(out) }).toEqual({ eye: 0o700, folder: 0o700, file: 0o600 })
    }
    expect(looks(eye)).toHaveLength(1)

    // The window hears who looked, and when, as the Eye's Activity, and nothing of the photo, its folder or the ask.
    const told = await window.waitFor((f) => f.type === 'dial_status'
      && (f.payload?.eye?.activity as Array<Record<string, unknown>> | undefined)?.some((entry) => entry.outcome === 'sent') === true,
    30_000, 'dial_status.eye with the look', greeted)
    expect(Object.keys(told.payload!.eye).sort()).toEqual(['activity', 'id', 'state'])
    expect(told.payload!.eye).toMatchObject({ id: EYE_ID, state: { plugged: true, on: true },
      activity: [{ at: expect.any(Number), agent: NAME, lab: 'Anthropic', kind: 'look', outcome: 'sent' }] })
    const frames = JSON.stringify(window.frames)
    for (const secret of [asked.ask as string, basename(folder), 'look.jpg']) expect(frames).not.toContain(secret)
    expect(d.log()).not.toContain(basename(folder))
  })

  it('with the Eye off, the command exits 4 and the Eye gets no eye.look', async () => {
    const { d, window, eye, greeted } = await fresh()
    const agent = await create(d, window)
    eye.state({ lens: 'clear', aimed: true, on: false })
    await window.waitFor((f: Frame) => f.type === 'dial_status' && f.payload?.eye?.state?.on === false, 30_000, 'dial_status.eye with the Eye off', greeted)

    expect(await run(d, caller(agent.sessionId), ['look']).done)
      .toEqual({ code: 4, out: 'The Eye is off. Ask a person to turn it on.', err: '' })
    expect(looks(eye)).toEqual([])
  })

  it('killed mid-transfer, the command\'s file is gone and the next ask gets its eye.look', async () => {
    const { d, window, eye } = await fresh()
    const agent = await create(d, window)
    const cut = photo()

    const first = run(d, caller(agent.sessionId), ['look'])
    const asked = await heard(eye, 'the first eye.look', (m) => m.t === 'eye.look')
    await looking(first)
    // One slice of three is on its way when the command is killed.
    eye.imageStart(asked.ask as string, cut, 8192)
    const from = eye.received.length
    first.child.kill('SIGKILL')
    expect(await heard(eye, 'the eye.close', (m) => m.t === 'eye.close', from))
      .toEqual({ t: 'eye.close', ask: asked.ask, why: 'cancelled' })
    // What the Eye still sends for it is no one's: dropped, and nothing written.
    eye.imageEnd(asked.ask as string, cut, 8192)
    await until('the devices to drop the rest', () => d.log().includes('[eye] unasked data'), 30_000, 50)
    expect(filesUnder(join(d.dataDir, 'eye'))).toEqual([])

    const jpeg = photo()
    const next = run(d, caller(agent.sessionId), ['look'])
    const again = await heard(eye, 'the next eye.look', (m) => m.t === 'eye.look', from)
    expect(again).toMatchObject({ t: 'eye.look', agent: NAME, kind: 'look' })
    expect(again.ask).not.toBe(asked.ask)
    await looking(next)
    eye.image(again.ask as string, jpeg)
    const done = await next.done
    expect(done.code).toBe(0)
    expect(filesUnder(join(d.dataDir, 'eye'))).toEqual([done.out])
    expect(readFileSync(done.out).equals(jpeg)).toBe(true)
  })

  it('the devices process restarting ends an ask with exit 5', async () => {
    const { d, window, eye } = await fresh()
    const agent = await create(d, window)

    const first = run(d, caller(agent.sessionId), ['look'])
    await heard(eye, 'the eye.look', (m) => m.t === 'eye.look')
    await looking(first)
    const from = eye.received.length
    for (const pid of devicesPids(d)) process.kill(pid, 'SIGKILL')
    expect(await first.done).toMatchObject({ code: 5, out: 'No Eye on this computer.' })

    // The master starts them again, and they welcome the Eye anew: its next ask is looked at.
    await heard(eye, 'a welcome from the devices started again', (m) => m.t === 'welcome', from, 90_000)
    const jpeg = photo()
    const next = run(d, caller(agent.sessionId), ['look'])
    const again = await heard(eye, 'the next eye.look', (m) => m.t === 'eye.look', from)
    await looking(next)
    eye.image(again.ask as string, jpeg)
    const done = await next.done
    expect(done.code).toBe(0)
    expect(readFileSync(done.out).equals(jpeg)).toBe(true)
  })

  it('outside a Harness agent the command exits 5 \'Run it in a Harness agent.\'', async () => {
    const { d, eye } = await fresh()
    const outside = { code: 5, out: 'Run it in a Harness agent.', err: '' }
    // No engine's session in its environment: the command says so itself.
    expect(await run(d, {}, ['look']).done).toEqual(outside)
    // A session the daemon runs no agent for: the eye module says so.
    expect(await run(d, caller(randomUUID()), ['look']).done).toEqual(outside)
    expect(await run(d, caller(randomUUID()), ['show', 'flashing']).done).toEqual(outside)
    expect(looks(eye)).toEqual([])
  })
})
