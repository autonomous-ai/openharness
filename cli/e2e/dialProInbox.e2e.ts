/**
 * The Harness Pro's Inbox mode (docs/plans/2026-12-09-pro-inbox-mode-design.md), on the real daemon: a fake dial that
 * greets with the Pro's hello plus `clock`, `recents` and `needs`, and reports `screen` in its settings, beside fake
 * Claude Codes started outside Harness in Ghostty and driven by their hooks (harness/outsideAgent.ts):
 * - a Pro that says `clock` is sent the computer's time after its welcome;
 * - a person's prompt in an outside Claude Code puts it first in the Pro's Recents;
 * - `harness_device_settings` with `screen: 'inbox'` reaches the Pro as a `settings.set`, and its answer is read back;
 *   a Pro whose firmware reports no `screen` is refused it and sent nothing;
 * - the Pro's voice to an outside Claude Code reaches that agent's mod;
 * - the Pro's Needs you row for an outside Claude Code names its app.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { localOffsetMin } from '../src/cable/dialClock.js'
import { CLAUDE_PLUGIN_OFF, CLAUDE_RESTART } from '../src/cable/hosts/observed.js'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, sourcesCli, until } from './harness/daemon.js'
import { SETTINGS } from './harness/desk.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import { FakeDial, type DialMessage } from './harness/fakeDial.js'
import { inboxPoll, spokenTo } from './harness/modInbox.js'
import { Outside } from './harness/outsideAgent.js'

/** The Harness Pro's greeting: dialProApps.e2e.ts's, with its Needs you rows, its clock and its Recents. */
const PRO = {
  board: 'pro', swarms: 'members-v1', recap: 'long-v1', activity: 'steps-v1', stats: 'turn-v1', player: 'library-v1',
  ota: 'v1', appFilter: 'v1', questionTier: 'v1', appCards: 'v1', needs: 'v1', clock: 'v1', recents: 'v1',
}
/** What a Pro of this firmware holds: the Pets mode. */
const PRO_SETTINGS = { ...SETTINGS, screen: 'pets' }
const SERIAL = 'E2E-PRO'
const GHOSTTY = { TERM_PROGRAM: 'ghostty' }
/** Words no log line holds by chance. */
const WORDS = 'quokka marmalade zeppelin'
const LINE = 'Connect the VPN so I can run the staging tests'
/** The machine a daemon signs in as, to hear its dial's words: the daemon asks its backend for each transcript. */
const ME: FakeMachine = { machineId: 'c7'.repeat(16), computerId: 'e2e-dial-pro-inbox-computer', name: 'Fixture', token: 'e2e-dial-pro-inbox-token' }
/** For a frame: the devices' start and a process scan are in it. */
const SEEN_MS = 60_000
// The run's bundle when there is one (E2E_BUNDLE), as the daemon runs.
const CLI_ENTRY = process.env.E2E_BUNDLE_PATH ? [process.env.E2E_BUNDLE_PATH] : sourcesCli()

interface Recent { id: string; name: string; engine: string; host: string; state: string; ageS: number }
const recentsFrames = (dial: FakeDial, since = 0): Recent[][] =>
  dial.messages.slice(since).filter((m) => m.t === 'recents').map((m) => m.items as Recent[])
type Row = Record<string, unknown>
const rowsOf = (frame: DialMessage): Row[] => (frame.items ?? []) as Row[]
interface Device { id: string; attached: boolean; settings?: Record<string, unknown> }

describe('the Harness Pro\'s Inbox mode', () => {
  let daemon: IsolatedDaemon | undefined
  let backend: FakeBackend | undefined
  const dials: FakeDial[] = []
  const outside: Outside[] = []
  const windows: LocalClient[] = []
  const children: ChildProcess[] = []
  afterEach(async () => {
    for (const window of windows.splice(0)) window.close()
    for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    for (const engine of outside.splice(0)) await engine.close()
    for (const dial of dials.splice(0)) await dial.close()
    await daemon?.close()
    await backend?.close()
    daemon = undefined
    backend = undefined
  })

  /** A daemon of its own; with [relay], signed in to it as ME, for the Pro's words. */
  const fresh = async (relay?: FakeBackend): Promise<IsolatedDaemon> => {
    const signIn: Record<string, string> = relay ? { BACKEND_WS_URL: relay.wsUrl, WEB_URL: relay.httpUrl, ADAPTER_COMPUTER_ID: ME.computerId } : {}
    const d = await IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false', ...signIn } })
    daemon = d
    const file = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = file
    writeFileSync(file, '[]')
    onTestFailed(() => {
      console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`)
      console.log(`---- hooks the engines ran\n${d.hookLog().split('\n').slice(-40).join('\n')}`)
    })
    // Signed in as ME: the session `harness login` leaves, which the core reads at start.
    if (relay) writeFileSync(join(d.root, 'auth', 'session.json'), JSON.stringify({ version: 1, accessToken: ME.token,
      autonomousEnv: 'prod', computerId: ME.computerId, machineId: ME.machineId,
      expiresAt: Date.now() + 30 * 24 * 3600_000, updatedAt: Date.now(), signInEpoch: 'e2e',
    }), { mode: 0o600 })
    await d.start()
    // Claude Code started by hand reads its hooks once, as it starts: they must be in by then.
    await d.hooksInstalled(['claude'])
    return d
  }
  /** `fresh`, signed in to a fake backend that hears WORDS in whatever the Pro records. */
  const freshHearing = async (): Promise<IsolatedDaemon> => {
    const relay = await FakeBackend.start()
    backend = relay
    relay.addMachine(ME)
    relay.speech = WORDS
    return fresh(relay)
  }
  /** A Pro plugged in, holding [settings] and keeping a `settings.set` as its firmware does, with its first list in hand.
   *  The desk's dials hold the round dial's settings and keep none (harness/desk.ts), so it is put on the daemon's list
   *  here. */
  const plugged = async (d: IsolatedDaemon, settings: Record<string, unknown> = PRO_SETTINGS): Promise<FakeDial> => {
    const dial = await FakeDial.open({ mac: 'e2:e0:00:00:00:0a', settings, capabilities: PRO, keepsSettings: true })
    dials.push(dial)
    writeFileSync(d.env.HARNESSD_TEST_DIAL_PORT!, JSON.stringify([{ serial: SERIAL, path: dial.path }]))
    dial.keepGreeting()
    await dial.next((m) => m.t === 'agents.end', SEEN_MS, 'the first list')
    return dial
  }
  const startOutside = async (d: IsolatedDaemon, folder: string): Promise<Outside> => {
    const engine = await Outside.start(d, folder, GHOSTTY)
    outside.push(engine)
    return engine
  }
  /** The first Recents sent after [since] whose first item is [engine]'s. */
  const firstInRecents = (dial: FakeDial, engine: Outside, since: number): Promise<Recent[]> =>
    until(`${engine.folder} first in Recents`, () => recentsFrames(dial, since).find((items) => items[0]?.id === engine.id), SEEN_MS, 100)
  const openWindow = async (d: IsolatedDaemon): Promise<LocalClient> => {
    const window = await LocalClient.connect(d)
    windows.push(window)
    return window
  }
  /** The Pro as the daemon lists it, once it passes [test]. */
  const device = (window: LocalClient, what: string, test: (device: Device) => boolean): Promise<Device> =>
    until(what, async () => {
      const answer = await window.request('harness_devices_list', {})
      return (answer.status?.devices as Device[] | undefined)?.find((each) => each.id === SERIAL && each.attached && test(each))
    }, 30_000, 200)

  it('a Pro that says clock gets a clock frame near the computer\'s time', async () => {
    const d = await fresh()
    const pro = await plugged(d)
    const welcome = await pro.next((m) => m.t === 'welcome', SEEN_MS, 'a welcome')
    const clock = await pro.next((m) => m.t === 'clock', SEEN_MS, 'a clock frame')
    expect(pro.messages.indexOf(clock)).toBeGreaterThan(pro.messages.indexOf(welcome))
    expect(clock).toMatchObject({ t: 'clock', offsetMin: localOffsetMin(Date.now()), h24: expect.any(Boolean) })
    expect(Number.isInteger(clock.epochS)).toBe(true)
    expect(Math.abs((clock.epochS as number) - Date.now() / 1000)).toBeLessThanOrEqual(5)
    await until('the clock in the daemon\'s log', () => d.log().includes('cable: clock · session'), 30_000, 50)
  })

  it('a person\'s prompt in an outside Claude puts it first in recents', async () => {
    const d = await fresh()
    const pro = await plugged(d)
    const a = await startOutside(d, 'fix-login')
    const b = await startOutside(d, 'add-search')
    await until('both in Recents', () => recentsFrames(pro).find((items) =>
      [a.id, b.id].every((id) => items.some((item) => item.id === id))), SEEN_MS, 100)
    // Each in turn, so that the order is the prompts' and not the agents' start.
    let since = pro.messages.length
    a.type('first prompt')
    const items = await firstInRecents(pro, a, since)
    expect(items[0]).toEqual({ id: a.id, name: 'fix-login', engine: 'claude', host: 'ghostty', state: expect.any(String), ageS: expect.any(Number) })
    // An agent active after that prompt, which nobody prompted: by last activity alone it would lead, so only the prompt
    // keeps a in front of it.
    await a.idle(d)
    since = pro.messages.length
    const c = await startOutside(d, 'rename-docs')
    const withC = await until('rename-docs in Recents', () =>
      recentsFrames(pro, since).find((each) => each.some((item) => item.id === c.id)), SEEN_MS, 100)
    expect(withC.map((item) => item.id).slice(0, 3)).toEqual([a.id, c.id, b.id])
    since = pro.messages.length
    b.type('second prompt')
    expect((await firstInRecents(pro, b, since)).map((item) => item.id).slice(0, 3)).toEqual([b.id, a.id, c.id])
    // Counts only: the log holds no agent's id or name and none of the prompts.
    expect(d.log()).toMatch(/cable: recents · \d+ items · \d+ B/)
    for (const said of [a.id, b.id, c.id, a.sessionId, b.sessionId, c.sessionId, 'fix-login', 'add-search', 'rename-docs',
      'first prompt', 'second prompt']) {
      expect(d.log().split('\n').filter((line) => line.includes('recents') && line.includes(said))).toEqual([])
    }
  })

  it('harness_device_settings screen inbox reaches the Pro', async () => {
    const d = await fresh()
    const pro = await plugged(d)
    const window = await openWindow(d)
    await device(window, 'the Pro listed in the Pets mode', (each) => each.settings?.screen === 'pets')
    const since = pro.messages.length
    expect(await window.request('harness_device_settings', { id: SERIAL, patch: { screen: 'inbox' } })).toMatchObject({ ok: true })
    expect(await pro.next((m) => m.t === 'settings.set', SEEN_MS, 'the settings.set', since)).toMatchObject({ t: 'settings.set', screen: 'inbox' })
    // The Pro's own `settings.state` is what the daemon reads back.
    await device(window, 'the Pro listed in the Inbox mode', (each) => each.settings?.screen === 'inbox')
  })

  it('a dial that reports no screen is refused', async () => {
    const d = await fresh()
    // Today's Pro firmware: the same greeting, and no `screen` among its settings.
    const pro = await plugged(d, SETTINGS)
    const window = await openWindow(d)
    await device(window, 'the Pro listed', (each) => each.settings !== undefined)
    const since = pro.messages.length
    expect(await window.request('harness_device_settings', { id: SERIAL, patch: { screen: 'inbox' } })).toMatchObject({ error: 'DEVICE_WRITE_FAILED' })
    await until('the refusal in the daemon\'s log', () => d.log().includes('cable: screen write refused · not reported'), 30_000, 50)
    // A change it can take, written after the refusal on the same cable: every frame before it has arrived by then.
    expect(await window.request('harness_device_settings', { id: SERIAL, patch: { brightness: 20 } })).toMatchObject({ ok: true })
    await pro.next((m) => m.t === 'settings.set' && m.brightness === 20, SEEN_MS, 'the brightness', since)
    expect(pro.messages.slice(since).filter((m) => m.t === 'settings.set')).toEqual([expect.not.objectContaining({ screen: expect.anything() })])
    expect((await device(window, 'the Pro listed', () => true)).settings).not.toHaveProperty('screen')
  })

  it('a Pro\'s voice to the outside agent reaches it', async () => {
    const d = await freshHearing()
    const pro = await plugged(d)
    const engine = await startOutside(d, 'fix-login')
    await pro.next((m) => m.t === 'agent' && m.id === engine.id, SEEN_MS, 'the agent listed')
    const poll = inboxPoll(d, engine.sessionId)
    // Spoken again while the Pro is told how to reach it: until its mod's poll is held.
    const answer = await spokenTo(pro, engine.id, 'pro-voice', [CLAUDE_PLUGIN_OFF, CLAUDE_RESTART])
    expect(answer).toMatchObject({ t: 'voice.transcript', agentId: engine.id, text: WORDS })
    expect(await poll).toEqual({ status: 200, body: { text: WORDS } })
    expect(d.log()).not.toContain(WORDS)
  })

  it('a Pro\'s needs row for the outside agent carries its app', async () => {
    const d = await fresh()
    const pro = await plugged(d)
    const engine = await startOutside(d, 'fix-login')
    await pro.next((m) => m.t === 'agent' && m.id === engine.id, SEEN_MS, 'the agent listed')
    // `harness device notify` as the agent's shell runs it: the daemon's environment, Claude Code's variables, its folder.
    const child = spawn(process.execPath, [...CLI_ENTRY, 'device', 'notify', LINE, '--waiting'], {
      cwd: join(d.projectsDir, engine.folder),
      env: { ...d.env, TMUX_PANE: '', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: engine.sessionId },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(child)
    let err = ''
    child.stderr!.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    expect(await new Promise<number | null>((resolve) => child.once('close', resolve)), err).toBe(0)
    const frame = await pro.next((m) => m.t === 'needs' && rowsOf(m).some((row) => row.agentId === engine.id), SEEN_MS, 'the row')
    expect(rowsOf(frame).find((row) => row.agentId === engine.id)).toMatchObject({ agentId: engine.id, engine: 'claude', app: 'ghostty' })
  })
})
