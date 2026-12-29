/**
 * An answer that an agent had not taken yet as Harness started again (cable/chiefHeld.ts): on 2026-12-29 one was lost so,
 * and nobody was told. Two real daemons on one account, agents in real panes on both, a Chief that is this test. What was
 * held is followed over the restart, of this computer or of the other, and Chief hears its end once: the agent has the
 * words, or never will, and then the next send takes them there once.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import type { ChiefLine } from '../src/chief/types.js'
import { createChiefClient, type ChiefClient } from '../src/devices/chiefClient.js'
import { ChiefPro } from './harness/chiefPro.js'
import { ChiefRelay } from './harness/chiefRelay.js'
import { LocalClient, type Frame } from './harness/client.js'
import { until } from './harness/daemon.js'
import { startFleet, type Fleet } from './harness/fleet.js'

interface Row { id: string; sessionId?: string; status?: string; tmuxPane?: string }
type Side = 'here' | 'there'
const DRAFT = 'half a thought of the person'

describe('an answer that was held as Harness started again', () => {
  let folder = ''
  let fleet: Fleet
  let relay: ChiefRelay
  const windows = {} as Record<Side, LocalClient>
  let pro: ChiefPro
  let chief: ChiefClient
  let line: { close(): void } | undefined
  const lines: ChiefLine[] = []
  const agents = new Map<string, { side: Side; id: string; pane: string }>()
  const daemonOf = (side: Side) => (side === 'here' ? fleet.a : fleet.b).daemon
  const open = async (side: Side) => { windows[side] = await LocalClient.connect(daemonOf(side), { machineId: (side === 'here' ? fleet.a : fleet.b).machineId }) }

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'chief-held-'))
    const dials = join(folder, 'dials.json')
    writeFileSync(dials, '[]')
    fleet = await startFleet({ mutual: true, envA: { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dials, HARNESSD_TEST_FAULTS: 'chief.process' } })
    // Its voice: a Pro with none has no Chief.
    relay = await ChiefRelay.start()
    relay.serves(fleet.a.daemon.env.HOME!)
    await Promise.all([open('here'), open('there')])
    pro = await ChiefPro.open()
    writeFileSync(dials, JSON.stringify([{ serial: 'E2E-PRO', path: pro.path }]))
    pro.dial.keepGreeting()
    await pro.dial.next((m) => m.t === 'agents.end', 60_000, 'its greeting')
    chief = createChiefClient(fleet.a.daemon.dataDir)
    line = chief.openChief((one) => lines.push(one))
    await pro.dial.next((m) => m.t === 'chief.ready', 15_000, 'chief.ready')
    await Promise.all([create('here', 'lead'), create('there', 'far'), create('there', 'typed')])
  })
  afterAll(async () => {
    line?.close()
    for (const window of Object.values(windows)) window.close()
    await pro?.close()
    await fleet?.close()
    await relay?.close()
    rmSync(folder, { recursive: true, force: true })
  })
  beforeEach(() => {
    onTestFailed(() => {
      for (const { name, daemon } of [fleet.a, fleet.b]) console.log(`---- ${name}\n${daemon.log().split('\n').filter((each) => /\[(chief|deliver|inject|turn)|input/.test(each)).slice(-40).join('\n')}`)
      console.log(JSON.stringify(lines))
    })
  })

  const isOf = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId
  const row = async (side: Side, id: string): Promise<Row | undefined> => (await windows[side].request<{ agents: Row[] }>('agents_list', {}, 30_000)).agents.find((agent) => agent.id === id)
  async function create(side: Side, name: string): Promise<void> {
    const cwd = join(daemonOf(side).projectsDir, name)
    mkdirSync(cwd, { recursive: true })
    const { agent } = await windows[side].request<{ agent: { id: string } }>('agent_create', { engine: 'claude', cwd, bypassPermission: true, name }, 90_000)
    const pane = await until(`${name}'s conversation`, async () => {
      const found = await row(side, agent.id)
      return found?.sessionId && found.status === 'active' && found.tmuxPane || null
    }, 60_000, 250)
    agents.set(name, { side, id: agent.id, pane })
  }
  const send = (name: string, text: string) => {
    const { side, id } = agents.get(name)!
    return chief.send({ agentId: id, text, machine: (side === 'here' ? fleet.a : fleet.b).machineId })
  }
  /** Every prompt that agent was given, as its own computer reads them. */
  const given = async (name: string): Promise<string[]> => {
    const { side, id } = agents.get(name)!
    const { events } = await windows[side].request<{ events: Frame[] }>('session_get', { sessionId: (await row(side, id))!.sessionId, limit: 40 }, 30_000)
    return events.filter(({ type }) => type === 'user_message').map(({ payload }) => String(payload?.content))
  }
  /** It works until the test ends its turn. */
  async function works(name: string): Promise<void> {
    const { side, id } = agents.get(name)!
    windows[side].send('message', { agentId: id, content: `!until ${name}` })
    await windows[side].waitFor(isOf('turn_started', id), 45_000, 'its turn')
  }
  const ends = (name: string) => writeFileSync(join(daemonOf(agents.get(name)!.side).root, `${name}.release`), 'done')
  /** The person begins to type in its box, or clears it. */
  async function types(name: string, isCleared = false): Promise<void> {
    const { side, pane } = agents.get(name)!, daemon = daemonOf(side)
    await daemon.tmux.run('send-keys', '-t', pane, ...(isCleared ? Array<string>(DRAFT.length).fill('BSpace') : ['-l', DRAFT]))
    await until('its box to be drawn', async () => (await daemon.capture(pane)).includes(DRAFT) !== isCleared || null, 15_000, 100)
  }
  async function restart(side: Side): Promise<void> {
    windows[side].close()
    await daemonOf(side).restart()
    await open(side)
  }
  const endOf = (id: string | undefined, ms: number) => until('Chief to hear what came of it', () => lines.flatMap((one) => ('sent' in one && one.sent.id === id ? [one.sent] : []))[0] ?? null, ms, 100)

  it('here: Chief hears that it never arrived, and the next send takes it there, once', async () => {
    const { id } = agents.get('lead')!
    await works('lead')
    await types('lead')
    const sent = await send('lead', 'Open it to everyone but Europe.')
    expect(sent).toEqual({ ok: true, held: true, id: expect.any(String) })
    await restart('here')
    line?.close()
    line = chief.openChief((one) => lines.push(one))
    ends('lead')
    expect(await endOf(sent.id, 90_000)).toEqual({ id: sent.id, agentId: id, ok: false, reason: 'Harness started again before it took them.' })
    await types('lead', true)
    expect((await given('lead')).filter((prompt) => prompt.includes('Europe'))).toEqual([])

    expect(await send('lead', 'Open it to everyone but Europe.')).toEqual({ ok: true, held: false })
    expect((await given('lead')).filter((prompt) => prompt.includes('Europe'))).toEqual(['Open it to everyone but Europe.'])
  })

  it('on another computer: lost with what Harness held there, or taken where it was typed already', async () => {
    const far = agents.get('far')!, typed = agents.get('typed')!
    await Promise.all([works('far'), works('typed')])
    await types('far')
    const [held, waits] = await Promise.all([send('far', 'And the changelog.'), send('typed', 'And the notes.')])
    expect([held, waits]).toEqual([{ ok: true, held: true, id: expect.any(String) }, { ok: true, held: true, id: expect.any(String) }])
    // Its engine has them in its own line by now.
    await until('the words in its pane', async () => (await daemonOf('there').capture(typed.pane)).includes('And the notes.') || null, 30_000, 100)
    await restart('there')
    ends('far')
    ends('typed')
    expect(await endOf(waits.id, 60_000)).toEqual({ id: waits.id, agentId: typed.id, ok: true })
    expect((await given('typed')).filter((prompt) => prompt.includes('the notes'))).toHaveLength(1)
    // A person's words stand in its box, and may be all that holds these up. Gone, and it still rests: they are lost.
    await types('far', true)
    expect(await endOf(held.id, 90_000)).toMatchObject({ agentId: far.id, ok: false, reason: 'It has finished and never took them.' })
    expect((await given('far')).filter((prompt) => prompt.includes('changelog'))).toEqual([])
  })

  it('each end was told once, and no log of either computer holds what was sent', () => {
    const ids = lines.flatMap((one) => ('sent' in one ? [one.sent.id] : []))
    expect(new Set(ids).size).toBe(ids.length)
    for (const { daemon } of [fleet.a, fleet.b]) for (const word of ['but Europe', 'the changelog', 'the notes', DRAFT]) expect(daemon.log()).not.toContain(word)
  })
})
