/**
 * A Claude Code or Codex that a person started in their own tmux and that sits at its startup dialog, which no hook tells
 * of, rings Needs you (#5624, docs/plans/2026-12-17-startup-dialogs-outside-pane-design.md), on the real daemon: its
 * private tmux server (testing/isolatedTmux.ts), fake engines that ask to trust their folder, a fake dial that says
 * `needs`, and the daemon signed in to a fake backend, so the day counts are written.
 * - At its trust dialog: one row in the dialog's fixed line and one ring, its count, read again at the next look with no
 *   second ring; answered in the pane, its SessionStart lists it and the row goes.
 * - A hooked idle Claude Code beside one at its dialog: the look reads the one at its dialog alone.
 * - Codex at its update prompt, in a Harness pane and in the person's own tmux (#6016): the window is told, and no dial has
 *   a row, one plugged in again meanwhile neither; the trust prompt that follows it rings from both.
 * The dialog look runs after each open scan of an attached dial (its attach, then every 60 s): a test that wants one waits
 * for it. Its line says what it found and read, in fixed words, which this file reads for the look's bounds. None of the
 * screen's words reach a dial's frame or the daemon's log.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { dialogLine } from '../src/cable/dialogLines.js'
import { agentPlaceName, UNKNOWN_APP } from '../src/cable/hosts/hostDetect.js'
import { DIAL_USAGE_FILE } from '../src/lib/dialUsageContract.js'
import { LocalClient, payloadOf } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import { acrossDays } from './harness/dialUsageDays.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import type { DialMessage, FakeDial } from './harness/fakeDial.js'
import { InOwnTmux } from './harness/ownTmux.js'
import { updateWaiting } from './harness/updateWaiting.js'

type Engine = 'claude' | 'codex'
type Row = Record<string, unknown>
const engines: Engine[] = ['claude', 'codex']

/** The machine the daemon signs in as: the dial's day counts are written only while signed in. */
const ME: FakeMachine = { machineId: 'd6'.repeat(16), computerId: 'e2e-dialog-outside-computer', name: 'Fixture', token: 'e2e-dialog-outside-token' }
const ROUND = { needs: 'v1', appFilter: 'v1', questionTier: 'v1' }
const SEEN_MS = 60_000
/** The open scan's period (devices.ts OPEN_SCAN_MS) and room for a look's reads after it. */
const LOOK_MS = 90_000
/** A hook that lists the process closes its row at once. */
const CLEARED_MS = 20_000
/** The usage file is written at most every 5 s. */
const COUNTED_MS = 30_000
const LINE = dialogLine('trust')
/** Words of each fake engine's trust screen (harness/fakeEngine.mjs) that the row's line does not have. */
const MARKER: Record<Engine, string> = { claude: 'Quick safety check', codex: 'subject to your permission settings' }
/** The dialog look's bounds (cable/hosts/dialogLook.ts LOOK_READS_MAX, LOOK_MS). */
const READS_MAX = 8
const LOOK_BUDGET_MS = 20_000

const rowsOf = (frame: DialMessage): Row[] => (frame.items ?? []) as Row[]
/** The frames in which the row [id] rang. */
const rings = (dial: FakeDial, id: unknown): number =>
  dial.messages.filter((m) => m.t === 'needs' && rowsOf(m).some((row) => row.id === id && row.ring !== undefined)).length

/** Each look's line: what it found at a dialog, what it read, and how long it took. */
const looks = (d: IsolatedDaemon): Array<{ found: number; read: number; ms: number }> =>
  [...d.log().matchAll(/\[dialogs\] look · (\d+) found · (\d+) read · (\d+) ms/g)]
    .map(([, found, read, ms]) => ({ found: Number(found), read: Number(read), ms: Number(ms) }))

/** The look's lines, in its fixed words alone: never a pid, a path, a tty, a pane, an agent or a word of the screen. */
const FIXED = new RegExp('^\\[dialogs\\] (?:(?:tmux|wezterm|kitty|herdr) · (?:no pane|not read|no socket|harness|no line)'
  + '|[a-z_]+ · (?:rang|quiet|same|kept)|closed · (?:read|exit|listed|dial|full)|look · \\d+ found · \\d+ read · \\d+ ms)$')

describe('a startup dialog outside a pane', () => {
  let daemon: IsolatedDaemon | undefined
  let desk: Desk | undefined
  let backend: FakeBackend | undefined
  afterEach(async () => {
    // Every step runs whatever an earlier one threw, so nothing of a failed test outlives it; the first fault is thrown.
    const faults: unknown[] = []
    for (const step of [() => desk?.close(), () => daemon?.close(), () => backend?.close()]) {
      try { await step() } catch (fault) { faults.push(fault) }
    }
    desk = undefined
    daemon = undefined
    backend = undefined
    if (faults.length) throw faults[0]
  })

  /** A daemon of its own whose fake engines ask to trust their folder, signed in, with a desk and no dial yet. */
  const fresh = async (): Promise<IsolatedDaemon> => {
    const relay = backend = await FakeBackend.start()
    relay.addMachine(ME)
    const d = daemon = await IsolatedDaemon.create({ trustPrompt: true, env: {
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
    return d
  }
  /** A dial that says `needs`, welcomed and given its first list, which comes after the attach's open scan. */
  const plugged = async (serial = 'E2E-A', mac = 'e2:e0:00:00:00:2a'): Promise<FakeDial> => {
    const dial = await desk!.plug(serial, mac, ROUND)
    await dial.next((m) => m.t === 'welcome', SEEN_MS, 'a welcome')
    await dial.next((m) => m.t === 'agents.end', SEEN_MS, 'the first list')
    return dial
  }

  /** The count of [metric] in the devices' usage file, over every day of the run. */
  const counted = (d: IsolatedDaemon, metric: string): number => {
    const file = join(d.dataDir, DIAL_USAGE_FILE)
    if (!existsSync(file)) return 0
    return acrossDays((JSON.parse(readFileSync(file, 'utf8')) as { days: Record<string, Record<string, number>> }).days)[metric] ?? 0
  }

  /** Every look's line within its bounds, every line of the look in fixed words, and none of [markers] in any frame the
   *  dial was sent or any line the daemon logged. */
  const keptInside = (d: IsolatedDaemon, dial: FakeDial, ...markers: string[]): void => {
    for (const look of looks(d)) {
      expect(look.read).toBeLessThanOrEqual(READS_MAX)
      expect(look.ms).toBeLessThan(LOOK_BUDGET_MS)
    }
    const lines = d.log().split('\n').flatMap((line) => /\[dialogs\].*$/.exec(line)?.[0] ?? [])
    expect(lines.filter((line) => !FIXED.test(line))).toEqual([])
    for (const marker of markers) {
      expect(JSON.stringify(dial.messages)).not.toContain(marker)
      expect(d.log()).not.toContain(marker)
    }
  }

  it.each(engines)('%s in a person\'s own tmux at its trust dialog rings Needs you once on a needs dial, counted, with none of the screen\'s words in any frame or log line; answered in the pane, its row goes', async (engine) => {
    const d = await fresh()
    const dial = await plugged()
    const pane = await InOwnTmux.atDialog(d, 'person', `dialog-${engine}`, engine)

    // The look after the next open scan reads it at its dialog: one row in the dialog's line, in its tmux, that rings.
    const isRow = (row: Row) => row.text === LINE && row.engine === engine
    const row = rowsOf(await dial.next((m) => m.t === 'needs' && rowsOf(m).some(isRow), LOOK_MS, 'the dialog row')).find(isRow)!
    expect(row).toMatchObject({ kind: 'pane', where: agentPlaceName({ host: 'tmux', app: UNKNOWN_APP }), ring: true })
    await until('dial_needs_dialog_trust in the usage file', () => counted(d, 'dial_needs_dialog_trust') >= 1 || null, COUNTED_MS, 100)

    // Read again at the next look while it shows: the row it holds, with no second ring.
    const read = looks(d).length
    await until('the next look', () => looks(d).length > read || null, LOOK_MS, 500)
    expect(looks(d).at(-1)).toMatchObject({ found: 1, read: 1 })

    // Answered in the pane (Claude Code highlights `No, exit` first): its SessionStart lists it, and its row goes at once.
    const since = dial.messages.length
    if (engine === 'claude') await d.tmux.run('send-keys', '-t', pane, 'Down')
    await d.tmux.run('send-keys', '-t', pane, 'Enter')
    await dial.next((m) => m.t === 'needs' && !rowsOf(m).some((each) => each.id === row.id), CLEARED_MS, 'the row gone', since)
    // Both lines can land just after the frame: the fake engine notes a hook once its process ends, after the hook has
    // cleared the row, and the look clears the row before it logs.
    const startup = new RegExp(`${engine} pid=\\d+ SessionStart\\(startup\\)`)
    await until('its SessionStart in the hook log', () => startup.test(d.hookLog()) || null, CLEARED_MS, 100)
    await until('the row closed as listed', () => d.log().includes('[dialogs] closed · listed') || null, CLEARED_MS, 100)
    expect(rings(dial, row.id)).toBe(1)
    expect(counted(d, 'dial_needs_dialog_trust')).toBe(1)
    keptInside(d, dial, MARKER[engine])
  }, 300_000)

  it('Codex at its update prompt, in a Harness pane and in a person\'s own tmux, is on no dial, one plugged in again neither, while the window is told; the trust prompt after it rings from both (#6016)', async () => {
    const d = await fresh()
    updateWaiting(d)
    const dial = await plugged()
    await plugged('E2E-B', 'e2:e0:00:00:00:2b')
    const window = await LocalClient.connect(d, { machineId: ME.machineId })
    try {
      const cwd = join(d.projectsDir, 'in-harness')
      mkdirSync(cwd, { recursive: true })
      const created = await window.request('agent_create', { engine: 'codex', cwd, bypassPermission: true }, 90_000)
      expect(created.error, JSON.stringify(created)).toBeUndefined()
      const agentId = String(created.agent.id)
      const told = await window.waitFor((frame) => frame.type === 'commander_question' && frame.agentId === agentId, LOOK_MS, 'the window told')
      expect(payloadOf(told)).toMatchObject({ dialog: 'update', line: dialogLine('update') })
      const own = await InOwnTmux.atDialog(d, 'person', 'in-own-tmux', 'codex')
      await until('a look that read it at its prompt', () => looks(d).some((look) => look.found > 0) || null, LOOK_MS, 200)

      // Plugged in again while both wait: its first list has none either.
      await desk!.unplug('E2E-B')
      const again = await plugged('E2E-B', 'e2:e0:00:00:00:2b')
      await again.next((m) => m.t === 'needs', SEEN_MS, 'its rows')
      for (const each of [dial, again]) {
        expect(each.messages.filter((m) => m.t === 'needs' && rowsOf(m).length > 0)).toEqual([])
        expect(each.messages.filter((m) => m.t === 'question')).toEqual([])
      }

      // Skipped in each pane, Codex asks to trust the folder: another dialog, which rings.
      const { agents } = await window.request<{ agents: Array<Record<string, unknown>> }>('agents_list', { includeStopped: true }, 30_000)
      const pane = String(agents.find((agent) => agent.id === agentId)?.tmuxPane)
      for (const each of [pane, own]) await d.tmux.run('send-keys', '-t', each, 'Escape')
      const both = await dial.next((m) => m.t === 'needs' && rowsOf(m).length === 2, LOOK_MS, 'both trust rows')
      expect(rowsOf(both).map(({ text, engine }) => [text, engine])).toEqual([[LINE, 'codex'], [LINE, 'codex']])
      expect(rowsOf(both).map((each) => each.agentId)).toContain(agentId)
      for (const { id } of rowsOf(both)) expect(rings(dial, id)).toBe(1)
      expect(counted(d, 'dial_needs_dialog_update')).toBe(0)
      keptInside(d, dial, 'Update available', MARKER.codex)
    } finally {
      window.close()
    }
  }, 300_000)

  it('a hooked idle Claude Code in a person\'s own tmux is never read: the look reads the one at its dialog beside it alone', async () => {
    const d = await fresh()
    // The devices hear a hook only while their process runs, which a dial's port starts.
    const dial = await plugged()
    // Its folder trusted beforehand, as Claude Code saves it: it starts with no dialog, and its hook lists it.
    const trusted = join(d.projectsDir, 'hooked')
    const config = join(d.env.HOME!, '.claude.json')
    const saved = existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : {}
    writeFileSync(config, JSON.stringify({ ...saved, projects: { ...saved.projects, [trusted]: { hasTrustDialogAccepted: true } } }))
    const hooked = await InOwnTmux.start(d, 'hooked', 'hooked')
    await dial.next((m) => m.t === 'agent' && m.id === hooked.id, SEEN_MS, 'the hooked agent listed')
    await InOwnTmux.atDialog(d, 'control', 'control', 'claude')

    // The look that finds the control's dialog reads it alone.
    await dial.next((m) => m.t === 'needs' && rowsOf(m).some((row) => row.text === LINE), LOOK_MS, 'the control\'s row')
    const found = await until('the look that found it', () => looks(d).find((look) => look.found > 0), SEEN_MS, 100)
    expect(found).toMatchObject({ found: 1, read: 1 })
    keptInside(d, dial, MARKER.claude)
  }, 300_000)
})
