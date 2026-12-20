/**
 * An agent at its account's limit on the dials (docs/plans/2026-12-18-account-switch-design.md, #5661), end to end: two real
 * daemons of one person over the fake relay (harness/fleet.ts), a Harness Pro that picks and a round dial on A, none on B,
 * and fake engines whose accounts are made up. The limit is one row and one ring on each dial, wherever the agent is; what
 * the Pro sends, or the round dial answers, switches it on its own computer, once; and no name, account or line is logged.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { sid } from '../src/lib/log.js'
import { GO_ON, type Json } from './harness/accounts.js'
import { LocalClient } from './harness/client.js'
import { fakeEngineShim, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import type { DialMessage, FakeDial } from './harness/fakeDial.js'
import { startFleet, type Fleet, type FleetMachine } from './harness/fleet.js'
import { timesSaid, type Home } from './harness/movedHomes.js'

const ROUND = { needs: 'v1', appFilter: 'v1', questionTier: 'v1' }
const PRO = { ...ROUND, board: 'pro', swarms: 'members-v1', needsPick: 'v1' }
/** For a frame: a process scan is in it. */
const SEEN_MS = 60_000
/** Names no log line holds by chance. */
const WORK = 'Quokka office', SPARE = 'Zeppelin lab'

type Row = Record<string, any>
const rowsOf = (frame: DialMessage): Row[] => (frame.items ?? []) as Row[]
const needsFrames = (dial: FakeDial, since = 0): DialMessage[] => dial.messages.slice(since).filter(({ t }) => t === 'needs')
const rowsNow = (dial: FakeDial): Row[] => rowsOf(needsFrames(dial).at(-1) ?? { t: 'needs' })
const rings = (dial: FakeDial, since = 0): Row[] => needsFrames(dial, since).flatMap(rowsOf).filter(({ ring }) => ring !== undefined)
/** The one row of that dial once it passes [test]. */
const theRow = async (dial: FakeDial, test: (row: Row) => boolean, what: string): Promise<Row> => until(what, () => {
  const rows = rowsNow(dial)
  return rows.length === 1 && test(rows[0]!) ? rows[0]! : null
}, SEEN_MS, 50)
const noRow = (dial: FakeDial): Promise<unknown> => until('the row gone', () => rowsNow(dial).length === 0 || null, SEEN_MS, 50)

/** One computer, its accounts and an agent of it at a limit. */
class Computer {
  private window!: LocalClient
  constructor(readonly machine: FleetMachine, private readonly fleet: Fleet) {}
  get daemon() { return this.machine.daemon }

  async up(): Promise<void> {
    const { daemon } = this
    for (const engine of ['claude', 'codex'] as const) writeFileSync(join(daemon.binDir, engine), fakeEngineShim(engine, { ...daemon.engineConfig, accounts: {} }), { mode: 0o755 })
    await until('it to be on the backend', () => this.fleet.backend.nodeUp(this.machine.machineId), 30_000)
    this.window = await LocalClient.connect(daemon, { machineId: this.machine.machineId })
    await until('its accounts service', () => this.ask('accounts_list', {}), SEEN_MS)
    // As the Desktop does when it opens: the devices know the person's other computers from the list this leaves.
    const listed = await fetch(`http://127.0.0.1:${daemon.port}/api/machines`, { headers: daemon.localHeaders(), signal: AbortSignal.timeout(30_000) })
    expect(listed.status).toBe(200)
  }
  async ask(type: string, payload: Json): Promise<Json> {
    const answer = await this.window.request(type, payload, SEEN_MS)
    if (answer.error) throw new Error(`${type}: ${JSON.stringify(answer)}`)
    return answer
  }
  /** An account called [name], signed in here in a folder of its own. */
  async account(name: string, key: string): Promise<{ id: string; at: Home }> {
    const home = join(this.daemon.env.HOME!, `folder-${key}`)
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'fake-account.json'), JSON.stringify({ email: `${key}@example.invalid`, orgId: `org-${key}`, orgName: 'made up', subscriptionType: 'max' }))
    const { account } = await this.ask('accounts_add', { engine: 'claude', path: home })
    await until(`${key} signed in`, async () => (await this.ask('accounts_list', {})).engines[0].accounts.find((row: Json) => row.id === account.id && row.state === 'in'), SEEN_MS)
    await this.ask('accounts_update', { engine: 'claude', action: 'rename', id: account.id, name })
    return { id: account.id, at: { home, files: home, settings: home, trust: join(home, '.claude.json') } }
  }
  async agentOn({ at }: { at: Home }): Promise<string> {
    const from = this.daemon.log().length
    const { agent } = await this.ask('agent_create', { engine: 'claude', cwd: this.daemon.projectsDir, claudeHome: at.home, bypassPermission: true })
    await until('the agent on its conversation', async () => (await this.agent(agent.id)).sessionId, SEEN_MS)
    await until('its transcript to be read', () => this.daemon.log().slice(from).includes(`[agent] ${sid(agent.id)} attached · engine=`), SEEN_MS, 20)
    await this.window.turn(agent.id, 'before the limit')
    return agent.id
  }
  limit(agentId: string, kind: 'five_hour' | 'weekly'): void { this.window.send('message', { agentId, content: `!limit ${kind}` }) }
  async agent(id: string): Promise<Json> { return (await this.ask('agents_list', {})).agents.find((each: Json) => each.id === id) }
  close(): void { this.window?.close() }
}

describe('an agent at its account\'s limit, on the dials of either computer', () => {
  let fleet: Fleet | undefined, desk: Desk | undefined, folder = '', a: Computer | undefined, b: Computer | undefined
  afterEach(async () => {
    a?.close(); b?.close()
    await desk?.close()
    await fleet?.close()
    if (folder) rmSync(folder, { recursive: true, force: true })
    fleet = desk = a = b = undefined
    folder = ''
  })

  async function start(): Promise<{ pro: FakeDial; round: FakeDial }> {
    folder = mkdtempSync(join(tmpdir(), 'harness-dial-accounts-'))
    const theDesk = desk = new Desk(join(folder, 'dials.json'))
    writeFileSync(theDesk.file, '[]')
    fleet = await startFleet({ mutual: true, envA: { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: theDesk.file } })
    a = new Computer(fleet.a, fleet); b = new Computer(fleet.b, fleet)
    onTestFailed(() => {
      for (const [label, each] of [['A', a], ['B', b]] as const) console.log(`---- ${label}'s daemon log\n${each?.daemon.log().split('\n').slice(-120).join('\n')}`)
    })
    await a.up(); await b.up()
    const pro = await theDesk.plug('E2E-PRO', 'e2:e0:00:00:00:01', PRO), round = await theDesk.plug('E2E-ROUND', 'e2:e0:00:00:00:02', ROUND)
    for (const dial of [pro, round]) await dial.next((m) => m.t === 'agents.end', SEEN_MS, 'its first list')
    // Past the settle in which what a dial is told was asked before it came.
    await new Promise((done) => setTimeout(done, 6_000))
    return { pro, round }
  }
  const quiet = (): void => {
    for (const each of [a!, b!]) expect(each.daemon.log().split('\n').filter((line) => /Quokka|Zeppelin|example\.invalid|hit its limit/.test(line))).toEqual([])
  }
  /** That agent goes on under [to], in its conversation, told once to. */
  const goesOn = async (on: Computer, agentId: string, sessionId: string, to: Home): Promise<void> => {
    await until('it to go on there', () => timesSaid('claude', to, sessionId, GO_ON) === 1, 120_000, 100)
    expect(await on.agent(agentId)).toMatchObject({ sessionId, claudeHome: to.home })
  }

  it('on the computer with no dial: one row and one ring on each, the Pro\'s Send switches it there, and the row goes', async () => {
    const { pro, round } = await start(), on = b!
    const work = await on.account(WORK, 'work'), spare = await on.account(SPARE, 'spare')
    const agentId = await on.agentOn(work), { sessionId } = await on.agent(agentId)
    on.limit(agentId, 'five_hour')
    const row = await theRow(pro, ({ opts }) => opts !== undefined, 'the row with its choices')
    expect(row).toMatchObject({ act: 'm', where: expect.stringContaining('machine-b'), text: expect.stringMatching(new RegExp(`^${WORK} hit its limit \\(resets .+\\)$`)),
      opts: [{ key: 'stop', label: `Switch to ${SPARE}` }, { key: 'wait', label: 'Not now' }] })
    expect(await theRow(round, ({ text }) => text === row.text, 'the line on the round dial')).not.toHaveProperty('opts')
    pro.send({ t: 'needs.pick', id: row.id, key: 'stop' })
    pro.send({ t: 'needs.pick', id: row.id, key: 'stop' })
    await goesOn(on, agentId, sessionId, spare.at)
    await Promise.all([pro, round].map(noRow))
    for (const dial of [pro, round]) expect(new Set(rings(dial).map(({ id }) => id)).size).toBe(1)
    expect(a!.daemon.log()).not.toContain('[device] limit · switch')
    expect(on.daemon.log().split('[device] limit · switch · sent').length).toBe(2)
    quiet()
  }, 300_000)

  it('on the dials\' own computer, Claude Code\'s menu open: the round dial\'s answer switches it, and types nothing in the pane', async () => {
    const { pro, round } = await start(), on = a!
    const work = await on.account(WORK, 'work'), spare = await on.account(SPARE, 'spare')
    const agentId = await on.agentOn(work), { sessionId } = await on.agent(agentId)
    on.limit(agentId, 'weekly')
    const row = await theRow(pro, ({ opts }) => opts?.some(({ label }: Json) => label.startsWith('Wait')), 'the row with the menu\'s wait')
    expect(row.opts[0]).toEqual({ key: 'stop', label: `Switch to ${SPARE}` })
    const line = await theRow(round, ({ text }) => text === row.text, 'the line on the round dial')
    round.send({ t: 'question.read', agentId: line.agentId, requestId: 'read-1' })
    const question = await round.next((m) => m.t === 'question.state' && m.requestId === 'read-1', SEEN_MS, 'its question')
    expect(question).toMatchObject({ ok: true, questions: [{ q: row.text, options: row.opts.map(({ label }: Json) => label) }] })
    round.send({ t: 'answer.reviewed', agentId: line.agentId, requestId: 'send-1', token: question.token, choices: [1] })
    expect(await round.next((m) => m.t === 'answer.receipt' && m.requestId === 'send-1', SEEN_MS, 'its receipt')).toMatchObject({ ok: true })
    await goesOn(on, agentId, sessionId, spare.at)
    await Promise.all([pro, round].map(noRow))
    for (const dial of [pro, round]) expect(rings(dial)).toHaveLength(1)
    quiet()
  }, 300_000)
})
