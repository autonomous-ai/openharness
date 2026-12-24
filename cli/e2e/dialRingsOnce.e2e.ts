/**
 * One request rings once on each dial, over a restart (#6157), on the real daemon: a fake Claude Code in a Harness pane
 * asks a permission (`!permit printf hi`), stand-in dials on a desk (harness/fakeDial.ts) greet as the round dial, the
 * Harness Pro and the Harness Max do, and the daemon stops and starts again while the permission is still open.
 * - A dial that rang for it and answered after the ring gets the card back with no ring: a `tier: 'list'` question
 *   frame, and on a dial that says `needs` its row with no `ring`, whether it greets once the question is back or as its
 *   own cadence does; the card is still read and answered there, and the same command asked again is a new request that
 *   rings.
 * - A request closed while Harness was down leaves nothing on the dial, and goes from dial-rang.json.
 * - A dial plugged in after the restart rings for what it never had, beside one that had it.
 * - What rings again, in doubt: a ring lost to a pulled cable, a damaged dial-rang.json, a ring while the dial said Do not
 *   disturb or quiet hours.
 * - A request that rang, held in the dial's drawer and answered in the window while the dial was unplugged, leaves no
 *   card, drawer row or Needs you row after the restart.
 * A ring is a `question` frame of the request with no `tier: 'list'`, or a `needs` row of it (`questionRowId`) with `ring`.
 * Absence is read once a later frame came: the greeting's push and two of the daemon's pings, 5 s apart, after it.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { questionRowId } from '../src/cable/needs.js'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { SETTINGS, untilUnplugged } from './harness/desk.js'
import { FakeDial, type DialMessage } from './harness/fakeDial.js'

/** What a round dial says in its greeting (dialNeeds.e2e.ts). */
const ROUND = { needs: 'v1', appFilter: 'v1', questionTier: 'v1' }
/** The Harness Pro's greeting (dialProApps.e2e.ts): no Needs you screen. */
const PRO = {
  board: 'pro', swarms: 'members-v1', recap: 'long-v1', activity: 'steps-v1', stats: 'turn-v1', player: 'library-v1',
  ota: 'v1', appFilter: 'v1', questionTier: 'v1', appCards: 'v1',
}
/** The Harness Max's greeting (dialMax.e2e.ts). */
const MAX = {
  hw: 'harness-max', board: 'max', swarms: 'members-v1', recap: 'long-v1', activity: 'steps-v1', stats: 'turn-v1',
  player: 'library-v1', ota: 'v1', appFilter: 'v1', questionTier: 'v1', appCards: 'v1', needs: 'v1', clock: 'v1',
}
type Capabilities = Record<string, string>
const KINDS: Array<[string, Capabilities]> = [['round', ROUND], ['Pro', PRO], ['Max', MAX]]
const A = 'e2:e0:00:00:00:0a'
const B = 'e2:e0:00:00:00:0b'
/** For a frame or a row: a restart, the agent read again and a scan are in it. */
const SEEN_MS = 60_000
/** How long an entry of dial-rang.json waits for its request to be asked again once the agents are known. */
const BACK_MS = 2 * 60_000
/** Named here, not imported: the same file run on a Harness without dial-rang.json shows what rings there. */
const RANG_FILE = 'dial-rang.json'

type Row = Record<string, unknown>
const rowsOf = (frame: DialMessage): Row[] => (frame.items ?? []) as Row[]
const sha16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)
const isQuestion = (requestId: string) => (m: DialMessage) => m.t === 'question' && m.id === requestId
const isPlainQuestion = (requestId: string) => (m: DialMessage) => isQuestion(requestId)(m) && m.tier !== 'list'
const isSilentQuestion = (requestId: string) => (m: DialMessage) => isQuestion(requestId)(m) && m.tier === 'list'
/** The frames since [since] that ring for that request: its question frame with no `tier: 'list'`, and its Needs you row
 *  with `ring`. */
const rang = (dial: FakeDial, requestId: string, since: number): DialMessage[] => dial.messages.slice(since).filter((m) =>
  isPlainQuestion(requestId)(m) || (m.t === 'needs' && rowsOf(m).some((row) => row.id === questionRowId(requestId) && row.ring !== undefined)))
/** Whether dial-rang.json holds that request for the dial of [mac], as its digests: none when there is no file. */
const kept = (d: IsolatedDaemon, mac: string, requestId: string): boolean => {
  let rows: unknown
  try { rows = (JSON.parse(readFileSync(join(d.dataDir, RANG_FILE), 'utf8')) as { rows?: unknown }).rows } catch { return false }
  return Array.isArray(rows) && rows.some((row: Row | null) => row?.dial === sha16(mac) && row?.request === sha16(requestId))
}
/** [n] of the daemon's pings heard from index [from] on, and the index after the last: it pings every 5 s, so what it
 *  said before the first has reached the dial by the last. */
const pings = async (dial: FakeDial, from: number, n = 2): Promise<number> => {
  let at = from
  for (let i = 0; i < n; i++) at = dial.messages.indexOf(await dial.next((m) => m.t === 'ping', 20_000, 'a ping', at)) + 1
  return at
}
/** The greeting's push is in: on a dial that says `needs` its rows (with that request's row, when one is named), on one
 *  that does not the list's end; then two pings. */
const pushIn = async (dial: FakeDial, welcome: DialMessage, capabilities: Capabilities, requestId?: string): Promise<void> => {
  const from = dial.messages.indexOf(welcome) + 1
  const end = capabilities.needs
    ? await dial.next((m) => m.t === 'needs' && (requestId === undefined || rowsOf(m).some((row) => row.id === questionRowId(requestId))),
      SEEN_MS, 'the greeting\'s rows', from)
    : await dial.next((m) => m.t === 'agents.end', SEEN_MS, 'the greeting\'s list', from)
  await pings(dial, dial.messages.indexOf(end) + 1)
}
/** It rang on [dial] once since [since]: one question frame that rings, and on a dial that says `needs` at most one row
 *  that rings with it. Read two pings after that frame, so a second one has had its time. */
const ringsOnce = async (dial: FakeDial, requestId: string, since: number): Promise<void> => {
  const ring = await dial.next(isPlainQuestion(requestId), SEEN_MS, 'the ring', since)
  await pings(dial, dial.messages.indexOf(ring) + 1)
  const rings = rang(dial, requestId, since)
  expect(rings.filter((m) => m.t === 'question')).toHaveLength(1)
  expect(rings.filter((m) => m.t === 'needs').length).toBeLessThanOrEqual(1)
}
/** How many times the pane ran the command. */
const ran = async (d: IsolatedDaemon, pane: string): Promise<number> =>
  (await d.tmux.run('capture-pane', '-p', '-J', '-S', '-200', '-t', pane)).split('ran printf hi').length - 1
const isTurn = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId

/**
 * The dials on this desk, written where the daemon's discovery reads them at every scan, as harness/desk.ts's Desk does,
 * but each greets only when the case says (`greet`, or `keepGreeting` for its own cadence). The cadence greets every
 * 15 s, and a greeting between a ring and the dial's next frame says the dial lost what rang: that ring is not kept, by
 * design. With it on from the plug, a case's first ring would be kept only when the pong came before the greeting.
 */
class Bench {
  private readonly plugged = new Map<string, FakeDial>()
  constructor(private readonly file: string) { this.write() }
  async plug(serial: string, mac: string, capabilities: Capabilities): Promise<FakeDial> {
    const dial = await FakeDial.open({ mac, settings: SETTINGS, capabilities })
    this.plugged.set(serial, dial)
    this.write()
    return dial
  }
  async unplug(serial: string): Promise<void> {
    const dial = this.plugged.get(serial)
    this.plugged.delete(serial)
    this.write()
    await dial?.close()
  }
  async close(): Promise<void> {
    for (const serial of [...this.plugged.keys()]) await this.unplug(serial)
  }
  private write(): void {
    writeFileSync(this.file, JSON.stringify([...this.plugged].map(([serial, dial]) => ({ serial, path: dial.path }))))
  }
}

describe('one request rings once on each dial, over a restart (#6157)', () => {
  let daemon: IsolatedDaemon | undefined
  let bench: Bench | undefined
  /** The windows a case opened: closed before their daemon, also after a failure. */
  const windows: LocalClient[] = []
  /** The dials a case plugged in, for a failure's printout. */
  const dials: FakeDial[] = []
  afterEach(async () => {
    for (const window of windows.splice(0)) window.close()
    dials.splice(0)
    await bench?.close()
    await daemon?.close()
    daemon = undefined
    bench = undefined
  })

  /** A daemon of its own, with the cable on and an empty desk. */
  const fresh = async (): Promise<{ d: IsolatedDaemon; bench: Bench }> => {
    const d = await IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false' } })
    daemon = d
    const file = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = file
    const desk = new Bench(file)
    bench = desk
    onTestFailed(() => {
      console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`)
      for (const [i, dial] of dials.entries()) console.log(`---- dial ${i} heard\n${dial.messages.map((m) => m.t).join(' ')}`)
    })
    await d.start()
    return { d, bench: desk }
  }
  /** A dial on the desk, greeted and shown its first list. */
  const plugged = async (desk: Bench, capabilities: Capabilities, serial = 'E2E-A', mac = A): Promise<{ dial: FakeDial; welcome: DialMessage }> => {
    const dial = await desk.plug(serial, mac, capabilities)
    dials.push(dial)
    const welcome = await dial.greet(SEEN_MS)
    await dial.next((m) => m.t === 'agents.end', SEEN_MS, 'the first list', dial.messages.indexOf(welcome) + 1)
    return { dial, welcome }
  }
  /** The agent on the window's tab and in front, as Desktop says it. */
  const onTab = (window: LocalClient, agentId: string): void => {
    window.send('app_swarms', { active: 't1', swarms: [{ id: 't1', name: 'Tab', agentIds: [agentId], panes: 1 }], tiles: [] })
    window.send('app_panes', { agentIds: [agentId], foreground: true })
  }
  /** The window connected again, as after a restart. */
  const windowOn = async (d: IsolatedDaemon, agentId: string): Promise<LocalClient> => {
    const window = await LocalClient.connect(d)
    windows.push(window)
    onTab(window, agentId)
    return window
  }
  /** A Claude Code in a Harness pane, bound to its conversation, and the window with it on its tab. */
  const agentIn = async (d: IsolatedDaemon): Promise<{ agentId: string; pane: string; window: LocalClient }> => {
    const window = await LocalClient.connect(d)
    windows.push(window)
    const cwd = join(d.projectsDir, 'ring-once')
    mkdirSync(cwd, { recursive: true })
    const created = await window.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    const bound = await until('the agent to bind its conversation', async () => {
      const { agents } = await window.request<{ agents: Array<Record<string, unknown>> }>('agents_list', { includeStopped: true }, 30_000)
      const found = agents.find((agent) => agent.id === agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, SEEN_MS, 500)
    onTab(window, agentId)
    return { agentId, pane: String(bound.tmuxPane), window }
  }
  /** The permission asked in the agent's pane, as the window hears it, and where the dial's frames stood then. */
  const ask = async (window: LocalClient, agentId: string, dial: FakeDial): Promise<{ requestId: string; q: string; options: string[]; since: number }> => {
    const since = dial.messages.length
    const asked = window.next((f) => f.type === 'commander_question' && f.agentId === agentId, SEEN_MS, 'the permission asked')
    window.send('message', { agentId, content: '!permit printf hi' })
    const { requestId, questions } = payloadOf(await asked)
    return { requestId: String(requestId), q: String(questions[0].q), options: questions[0].options as string[], since }
  }
  /** Two pings past the welcome: a Needs you row of a question heard within 5 s of the first dial's attach comes quiet
   *  (needs.ts PANE_SETTLE_MS), and every dial's first ring here is to be the whole of one. */
  const settled = (dial: FakeDial, welcome: DialMessage): Promise<number> => pings(dial, dial.messages.indexOf(welcome) + 1)
  /** The permission asked, rung on [dial] (mac A) and answered there: its pong after the ring keeps it. */
  const firstRing = async (d: IsolatedDaemon, window: LocalClient, agentId: string, dial: FakeDial, welcome: DialMessage) => {
    await settled(dial, welcome)
    const asked = await ask(window, agentId, dial)
    const ring = await dial.next(isPlainQuestion(asked.requestId), SEEN_MS, 'the ring', asked.since)
    // The stand-in answers the next ping at once: the frame after the ring that says it was heard.
    await pings(dial, dial.messages.indexOf(ring) + 1, 1)
    // Written within a second of that pong. Waited for, not required: a Harness that keeps no dial-rang.json (before
    // #6157) goes on at the bound, and the case fails where the ring comes again, which is what it is there to show.
    await until('the ring kept in dial-rang.json', () => kept(d, A, asked.requestId), 10_000, 100).catch(() => undefined)
    return asked
  }
  /** A permission open over a restart, the dial quiet until it is back (case 1), its card read and answered on the dial. */
  const quietOverRestart = async (capabilities: Capabilities) => {
    const { d, bench: desk } = await fresh()
    const { agentId, pane, window: before } = await agentIn(d)
    const { dial, welcome } = await plugged(desk, capabilities)
    const { requestId } = await firstRing(d, before, agentId, dial, welcome)
    // Silent from here, as a dial whose greeting is held: what the new daemon writes before it is still heard.
    dial.hush(true)
    before.close()
    const since = dial.messages.length
    await d.restart()
    const window = await windowOn(d, agentId)
    await window.waitFor((f) => f.type === 'commander_question' && f.payload?.requestId === requestId, SEEN_MS, 'the permission back', 0)
    // The question is back and the port open: two pings later, a frame the daemon gave it before the greeting has come.
    // Well inside the daemon's 20 s of silence, past which it would close the port and open it again.
    await pings(dial, dial.messages.length)
    expect(rang(dial, requestId, since), 'before the greeting').toEqual([])
    dial.hush(false)
    const back = await dial.greet(SEEN_MS, since)
    await pushIn(dial, back, capabilities, requestId)
    expect(rang(dial, requestId, since), 'after the greeting').toEqual([])
    await dial.next(isSilentQuestion(requestId), SEEN_MS, 'the card back as a silent row', dial.messages.indexOf(back) + 1)
    // The card is still read and answered on the dial.
    const read = dial.messages.length
    dial.send({ t: 'question.read', agentId, requestId: 'read-1' })
    const state = await dial.next((m) => m.t === 'question.state' && m.requestId === 'read-1', SEEN_MS, 'the card read', read)
    expect(state).toMatchObject({ ok: true, id: requestId })
    const options = (state.questions as Array<{ options: string[] }>)[0]!.options
    expect(options[0]).toMatch(/^Yes\b/)
    const ended = window.next(isTurn('turn_ended', agentId), SEEN_MS, 'its turn ended')
    dial.send({ t: 'answer.reviewed', agentId, requestId: 'send-1', token: state.token, choices: [1] })
    expect(await dial.next((m) => m.t === 'answer.receipt' && m.requestId === 'send-1', SEEN_MS, 'the receipt', read)).toMatchObject({ ok: true })
    await ended
    expect(await ran(d, pane)).toBe(1)
    return { dial, window, agentId, requestId }
  }

  it.each(KINDS)('%s: open over a restart, the dial quiet until the question is back, then greeting: no ring, the card back and answered', async (_kind, capabilities) => {
    await quietOverRestart(capabilities)
  }, 240_000)

  it.each(KINDS)('%s: open over a restart, greeting as it does: no ring', async (_kind, capabilities) => {
    const { d, bench: desk } = await fresh()
    const { agentId, window } = await agentIn(d)
    const { dial, welcome } = await plugged(desk, capabilities)
    const { requestId } = await firstRing(d, window, agentId, dial, welcome)
    // Kept: from here the dial greets on its own, as the firmware does, and finds the new daemon that way.
    dial.keepGreeting()
    window.close()
    const since = dial.messages.length
    await d.restart()
    await windowOn(d, agentId)
    const back = await dial.welcomeAfter(since, SEEN_MS)
    await pushIn(dial, back, capabilities, requestId)
    expect(rang(dial, requestId, since)).toEqual([])
    await dial.next(isSilentQuestion(requestId), SEEN_MS, 'the card back as a silent row', since)
  }, 240_000)

  it('round: the same command asked again rings', async () => {
    const { dial, window, agentId, requestId } = await quietOverRestart(ROUND)
    const again = await ask(window, agentId, dial)
    expect(again.requestId).not.toBe(requestId)
    await ringsOnce(dial, again.requestId, again.since)
  }, 300_000)

  it('round: a request closed while Harness was down leaves nothing', async () => {
    const { d, bench: desk } = await fresh()
    const { agentId, pane, window } = await agentIn(d)
    const { dial, welcome } = await plugged(desk, ROUND)
    const { requestId } = await firstRing(d, window, agentId, dial, welcome)
    window.close()
    const since = dial.messages.length
    await d.stop()
    // Answered in the terminal while Harness is down: Enter takes the focused row, Yes.
    await d.tmux.run('send-keys', '-t', pane, 'Enter')
    await until('the command to run', async () => (await ran(d, pane)) === 1 || null, 15_000, 100)
    await d.start()
    await windowOn(d, agentId)
    const back = await dial.greet(SEEN_MS, since)
    await pushIn(dial, back, ROUND)
    // Not asked again within 2 minutes of the agents being read: it goes from the file.
    await until('the request gone from dial-rang.json', () => !kept(d, A, requestId), BACK_MS + 60_000, 1_000)
    expect(dial.messages.slice(since).filter(isQuestion(requestId))).toEqual([])
  }, 360_000)

  it('round, then a Max plugged in after the restart: the Max rings', async () => {
    const { d, bench: desk } = await fresh()
    const { agentId, window: before } = await agentIn(d)
    const { dial: a, welcome } = await plugged(desk, ROUND)
    const { requestId } = await firstRing(d, before, agentId, a, welcome)
    before.close()
    const since = a.messages.length
    await d.restart()
    await windowOn(d, agentId)
    const back = await a.greet(SEEN_MS, since)
    await pushIn(a, back, ROUND, requestId)
    expect(rang(a, requestId, since)).toEqual([])
    await a.next(isSilentQuestion(requestId), SEEN_MS, 'A\'s silent row', since)
    // B never had it: its own entries are none.
    const { dial: b } = await plugged(desk, MAX, 'E2E-B', B)
    await ringsOnce(b, requestId, 0)
  }, 240_000)

  it.each<[string, Capabilities]>([['round', ROUND], ['Max', MAX]])('%s: a ring lost to a pulled cable rings again', async (_kind, capabilities) => {
    const { d, bench: desk } = await fresh()
    const { agentId, window } = await agentIn(d)
    const { dial, welcome } = await plugged(desk, capabilities)
    await settled(dial, welcome)
    // The ring reaches the dial whole, and nothing comes back after it: the cable is pulled first.
    dial.hush(true)
    const { requestId, since } = await ask(window, agentId, dial)
    await dial.next(isPlainQuestion(requestId), SEEN_MS, 'the ring', since)
    await desk.unplug('E2E-A')
    await untilUnplugged(window, 'E2E-A')
    window.close()
    // Stopped, the devices have written what waited: the file is as the next start reads it.
    await d.stop()
    expect(kept(d, A, requestId)).toBe(false)
    await d.start()
    await windowOn(d, agentId)
    const { dial: again } = await plugged(desk, capabilities)
    await ringsOnce(again, requestId, 0)
  }, 240_000)

  it('round: a damaged file rings', async () => {
    const { d, bench: desk } = await fresh()
    const { agentId, window } = await agentIn(d)
    const { dial, welcome } = await plugged(desk, ROUND)
    const { requestId } = await firstRing(d, window, agentId, dial, welcome)
    window.close()
    const since = dial.messages.length
    await d.stop()
    // Cut off mid-write, as a full disk or a crash outside atomicWriteFile could leave it.
    writeFileSync(join(d.dataDir, RANG_FILE), '{"v":1,"rows":[')
    await d.start()
    await windowOn(d, agentId)
    await dial.greet(SEEN_MS, since)
    await ringsOnce(dial, requestId, since)
  }, 240_000)

  // The Pro's firmware, which the Max runs, always reports `quiet: false`: the Max is checked muted alone.
  it.each<[string, 'muted' | 'quiet', Capabilities]>([['round', 'muted', ROUND], ['round', 'quiet', ROUND], ['Max', 'muted', MAX]])(
    '%s while the dial says %s: the request rings after a restart once it no longer does', async (_kind, flag, capabilities) => {
      const { d, bench: desk } = await fresh()
      const { agentId, window } = await agentIn(d)
      const { dial, welcome } = await plugged(desk, capabilities)
      await settled(dial, welcome)
      // As after a change on its glass: the dial says its settings unprompted, and Desktop is told them.
      const on = window.frames.length
      dial.send({ t: 'settings.state', ok: true, settings: { ...SETTINGS, [flag]: true } })
      await window.waitFor((f) => f.type === 'dial_status' && f.payload?.settings?.[flag] === true, SEEN_MS, `the dial ${flag}`, on)
      const { requestId, since } = await ask(window, agentId, dial)
      const ring = await dial.next(isPlainQuestion(requestId), SEEN_MS, 'the ring', since)
      // Heard and answered: the stand-in's pong to the next ping.
      await pings(dial, dial.messages.indexOf(ring) + 1, 1)
      const off = window.frames.length
      dial.send({ t: 'settings.state', ok: true, settings: { ...SETTINGS, [flag]: false } })
      await window.waitFor((f) => f.type === 'dial_status' && f.payload?.settings?.[flag] === false, SEEN_MS, `the dial no longer ${flag}`, off)
      window.close()
      const stopped = dial.messages.length
      await d.stop()
      // It held its sound back: nothing rang, so nothing is kept.
      expect(kept(d, A, requestId)).toBe(false)
      await d.start()
      await windowOn(d, agentId)
      await dial.greet(SEEN_MS, stopped)
      await ringsOnce(dial, requestId, stopped)
    }, 240_000)

  it('round: a request that rang, held in the drawer, answered on another device while the dial was unplugged, leaves no card after the restart', async () => {
    const { d, bench: desk } = await fresh()
    const { agentId, pane, window } = await agentIn(d)
    const { dial, welcome } = await plugged(desk, ROUND)
    const { requestId, q, options } = await firstRing(d, window, agentId, dial, welcome)
    // The window's unread list changes: the drawer is drawn again, and holds the open question as a row of it.
    const drawn = dial.messages.length
    window.send('app_unread', { items: [{ agentId, machineId: d.computerId, question: true, text: q }] })
    await dial.next((m) => m.t === 'notif.replace' && rowsOf(m).some((row) => row.agentId === agentId && row.question === true),
      SEEN_MS, 'its drawer row', drawn)
    await desk.unplug('E2E-A')
    await untilUnplugged(window, 'E2E-A')
    // Answered in the window, with no dial plugged in.
    const ended = window.next(isTurn('turn_ended', agentId), SEEN_MS, 'its turn ended')
    const reply = window.next((f) => f.type === 'question_response_result' && f.payload?.requestId === requestId, SEEN_MS, 'question_response_result')
    window.send('question_response', { requestId, agentId, answers: { [q]: options[0] } })
    const result = (await reply).payload
    expect(result?.error, JSON.stringify(result)).toBeUndefined()
    await ended
    expect(await ran(d, pane)).toBe(1)
    // Its close drops it from the file, with no dial plugged in: written within a second.
    await until('the request gone from dial-rang.json', () => !kept(d, A, requestId), 15_000, 100)
    window.close()
    await d.restart()
    await windowOn(d, agentId)
    const { dial: again, welcome: back } = await plugged(desk, ROUND)
    await pushIn(again, back, ROUND)
    expect(again.messages.filter(isQuestion(requestId))).toEqual([])
    expect(again.messages.filter((m) => m.t === 'notif.replace' && rowsOf(m).some((row) => row.agentId === agentId && row.question === true))).toEqual([])
    expect(again.messages.filter((m) => m.t === 'needs' && rowsOf(m).some((row) => row.id === questionRowId(requestId)))).toEqual([])
  }, 240_000)
})
