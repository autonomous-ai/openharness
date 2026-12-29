/**
 * What a person's computers tell each other of their accounts (docs/plans/2026-12-18-account-switch-service-design.md),
 * end to end: two real daemons over the fake relay (harness/fleet.ts), each linked to the other. An account has the same
 * name, place, number, usage and limit on both, whichever of them was off meanwhile, and one that is signed in on the
 * other alone says so. The engines are the fakes (harness/fakeEngineAccounts.mjs): nobody signs in to anything.
 *
 * Nothing here is on a timer in the product: a computer asks the others as its service starts, as it tells them of a
 * change, and for a list when it last asked over a minute ago. So a test that waits for one computer to hear makes a
 * change there (`asks`), starts it again, or waits out that minute.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { b64e, newIdentity } from '../src/lib/e2ee/core.js'
import { sid } from '../src/lib/log.js'
import { claudeReportPath } from '../src/lib/quotaReports.js'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, fakeEngineShim, until } from './harness/daemon.js'
import { startFleet, writeE2ee, type Fleet, type FleetMachine } from './harness/fleet.js'
import { RelayPhone } from './harness/relayPhone.js'

type Json = Record<string, any>
type Engine = 'claude' | 'codex'
const MINUTE = 60_000
/** Past the minute a list lets go by before it asks again. */
const ASKED_AGAIN_MS = 100_000
const RESETS = (Math.floor(Date.now() / 1000) + 3 * 3600) * 1000
const WEEK_RESETS = RESETS + 4 * 24 * 3600_000

const claudeAccount = (name: string): Json => ({ email: `${name}@example.invalid`, orgId: `org-${name}`, orgName: `Organization of ${name}`, subscriptionType: 'max' })
/** [workspace]: what Codex names an account by, which several people can share. */
const codexAccount = (name: string, workspace = name, usedPercent = 12, resetsAt = RESETS): Json => ({
  email: `${name}@example.invalid`, accountId: `account-${workspace}`, rateLimits: { primary: { usedPercent, windowDurationMins: 300, resetsAt: resetsAt / 1000 } },
})
const PRIVATE = /example\.invalid|Organization of|\b(?:org|account)-(?:work|home|third|fourth|fifth|codex|team|one|two|a-own|b-own)\b/

/** One computer, as its own window sees it. */
class Computer {
  private window: LocalClient | undefined
  /** The folder Harness made for each account added here, by whose it is. */
  private readonly homes: Record<string, string> = {}
  constructor(readonly machine: FleetMachine, private readonly fleet: Fleet) {}
  get daemon() { return this.machine.daemon }

  private async ask(type: string, payload: Json): Promise<Json> {
    if (!this.window || this.window.closed) this.window = await LocalClient.connect(this.daemon, { machineId: this.machine.machineId })
    const answer = await this.window.request(type, payload, 60_000)
    if (answer.error) throw new Error(`${type}: ${JSON.stringify(answer)}`)
    return answer
  }
  async list(engine: Engine = 'claude', refresh?: string): Promise<Json> {
    return (await this.ask('accounts_list', refresh ? { refresh } : {})).engines.find((each: Json) => each.engine === engine)
  }
  /** The accounts added here, System default left out. */
  async added(engine: Engine = 'claude'): Promise<Json[]> { return (await this.list(engine)).accounts.slice(1) }
  /** The added account of [name]'s here. */
  async of(name: string): Promise<Json | undefined> { return (await this.added()).find(({ email }) => email === claudeAccount(name).email) }
  /** Name, number and key of each account added here, in their order. */
  async order(): Promise<Json[]> { return (await this.added()).map(({ name, number, key }) => ({ name, number, key })) }

  folder(name: string): string { return this.homes[name] }
  /** [name]'s account added here by a sign-in, as a person adds one; its row. */
  async add(name: string, engine: Engine = 'claude', as = engine === 'claude' ? claudeAccount(name) : codexAccount(name)): Promise<Json> {
    const { account } = await this.ask('accounts_add', { engine, creationId: randomUUID() })
    signIn(this.homes[name] = account.home, as)
    return until(`${name} signed in`, async () => (await this.list(engine)).accounts.find((row: Json) => row.id === account.id && row.state === 'in'))
  }
  async update(action: string, rest: Json): Promise<void> { await this.ask('accounts_update', { engine: 'claude', action, ...rest }) }
  async rename(name: string, to: string | null): Promise<void> { await this.update('rename', { id: (await this.of(name))!.id, name: to }) }
  async drag(names: string[]): Promise<void> {
    const ids: string[] = []
    for (const name of names) ids.push((await this.of(name))!.id)
    await this.update('order', { ids })
  }
  async remove(id: string): Promise<void> { await this.ask('accounts_remove', { id }) }
  /** It tells the other of a change, here [name]'s name said again, and has heard all that one holds once this ends. */
  async asks(name: string): Promise<void> {
    const { name: shown } = (await this.of(name))!, asked = Date.now()
    await this.rename(name, shown)
    await until('the other\'s answer', () => this.kept('accounts.json').heard.some(({ at }: Json) => at >= asked), 30_000)
  }

  /** Claude Code's last report of [name]'s account here: percent by window, taken [minutes] ago. */
  report(name: string, minutes: number, { five, seven }: { five?: number; seven?: number }): void {
    const file = claudeReportPath(this.daemon.dataDir, this.folder(name))
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, JSON.stringify({
      v: 1, at: Date.now() - minutes * MINUTE,
      ...(five === undefined ? {} : { five_hour: { used_percentage: five, resets_at: RESETS / 1000 } }),
      ...(seven === undefined ? {} : { seven_day: { used_percentage: seven, resets_at: WEEK_RESETS / 1000 } }),
    }), { mode: 0o600 })
  }

  /** An agent of Claude Code on [name]'s account here that meets its weekly limit, and what its person is offered. */
  async limit(name: string): Promise<Json> {
    const from = this.daemon.log().length
    const { agent } = await this.ask('agent_create', { engine: 'claude', cwd: this.daemon.projectsDir, claudeHome: this.folder(name), bypassPermission: true })
    await until('the agent on its conversation', async () =>
      (await this.ask('agents_list', {})).agents.find((each: Json) => each.id === agent.id && each.sessionId && each.status === 'active'), 60_000, 50)
    await until('its transcript to be read', () => this.daemon.log().slice(from).includes(`[agent] ${sid(agent.id)} attached · engine=`), 60_000, 20)
    this.window!.send('message', { agentId: agent.id, content: '!limit weekly' })
    return until('the choice', () => this.choice(agent.id), 60_000, 100)
  }
  async choice(agentId: string): Promise<Json | undefined> {
    return (await this.ask('accounts_choices', {})).choices.find((each: Json) => each.agentId === agentId)
  }
  async agent(id: string): Promise<Json> { return (await this.ask('agents_list', {})).agents.find((each: Json) => each.id === id) }

  /** What its service keeps. */
  kept(file: 'accounts.json' | 'accounts-state.json'): Json {
    try { return JSON.parse(readFileSync(join(this.daemon.dataDir, file), 'utf8')) } catch { return {} }
  }
  /** Its edge host alone ended, and up again. */
  async restartService(): Promise<void> {
    const [before] = this.daemon.servicePids('edge')
    const connected = () => this.daemon.log().split('[service accounts] connected to the core').length
    const had = connected()
    process.kill(before, 'SIGKILL')
    await until('the accounts service to be back', () => connected() > had, 30_000)
  }
  /** Off, as the backend comes to know. */
  async off(): Promise<void> {
    this.window?.close()
    await this.daemon.stop()
    this.fleet.backend.setOnline(this.machine.machineId, false)
  }
  async on(): Promise<void> {
    this.fleet.backend.setOnline(this.machine.machineId, true)
    await this.daemon.start()
    await this.up()
  }
  async up(): Promise<void> {
    await until('it to be on the backend', () => this.fleet.backend.nodeUp(this.machine.machineId), 30_000)
    await until('its accounts service', () => this.daemon.log().includes('[service accounts] connected to the core'), 30_000)
  }
  close(): void { this.window?.close() }
}

function signIn(folder: string, account: Json): void {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'fake-account.json'), JSON.stringify(account))
}
/** The computers it is linked to. */
const linked = ({ daemon }: Computer): Json[] => JSON.parse(readFileSync(join(daemon.dataDir, 'e2e', 'machinePeers.json'), 'utf8'))
const percents = (row: Json | undefined) => Object.fromEntries((row?.usage ?? []).map((read: Json) => [read.window, read.usedPercent]))

/** `harness <args>` on [computer]. Its output and its errors apart, so that `--json` reads whole. */
const harness = (computer: Computer, args: string[]) => new Promise<{ code: number | null; out: string; err: string }>((done) => {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: CLI_ROOT, env: computer.daemon.env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', (chunk) => { out += chunk })
  child.stderr.on('data', (chunk) => { err += chunk })
  child.on('close', (code) => done({ code, out, err }))
})

describe('a person\'s accounts on two computers', () => {
  let fleet: Fleet | undefined
  let a: Computer, b: Computer
  afterEach(async () => {
    a?.close(); b?.close()
    await fleet?.close()
    fleet = undefined
  })

  async function start(): Promise<Fleet> {
    const env = { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' }
    const started = fleet = await startFleet({ mutual: true, envA: env, envB: env })
    a = new Computer(started.a, started); b = new Computer(started.b, started)
    onTestFailed(() => {
      for (const [label, { daemon }] of [['A', a], ['B', b]] as const) console.log(`---- ${label}'s daemon log\n${daemon.log().split('\n').slice(-100).join('\n')}`)
    })
    for (const [computer, name] of [[a, 'a-own'], [b, 'b-own']] as const) {
      const { daemon } = computer
      for (const engine of ['claude', 'codex'] as const) writeFileSync(join(daemon.binDir, engine), fakeEngineShim(engine, { ...daemon.engineConfig, accounts: {} }), { mode: 0o755 })
      signIn(join(daemon.env.HOME!, '.claude'), claudeAccount(name))
      signIn(daemon.engineConfig.codexHome, codexAccount(name))
      await computer.up()
    }
    return started
  }
  /** Both lists show the same accounts, which are [expected]. */
  const same = (what: string, expected: Json[], ms = 30_000) => until(what, async () => {
    const lists = [await a.order(), await b.order()].map((each) => JSON.stringify(each))
    if (lists.every((each) => each === JSON.stringify(expected))) return true
    throw new Error(`${lists.join(' and ')}, not ${JSON.stringify(expected)}`)
  }, ms, 250)

  it('signed in on one only: the other names it with that computer, also while that one is off, and no email is sent', async () => {
    await start()
    const work = await a.add('work'), unnamed = await a.add('home'), codex = await a.add('codex', 'codex')
    await a.rename('work', 'Work')
    const computers = [a.machine.machineId]
    const onWork = { key: work.key, name: 'Work', number: 1, computers }, onUnnamed = { key: unnamed.key, name: null, number: 2, computers }
    const notHere = (what: string, expected: Json[], ms = 30_000) => until(what, async () => {
      const shown = (await b.list()).notHere
      const byKey = (rows: Json[]) => JSON.stringify([...rows].sort((one, other) => one.key < other.key ? -1 : 1))
      if (byKey(shown) === byKey(expected)) return true
      throw new Error(JSON.stringify(shown))
    }, ms, 500)
    await notHere('B to name both', [onWork, onUnnamed])
    expect((await b.list('codex')).notHere).toEqual([{ key: codex.key, name: null, number: 1, computers }])
    expect((await a.list()).notHere).toEqual([])

    // What A says to B, opened: an account is its key there.
    const onA = await LocalClient.connect(b.daemon, { machineId: a.machine.machineId })
    const said = await onA.request('accounts_sync')
    onA.close()
    expect(said.accounts.map((each: Json) => each.key)).toEqual(expect.arrayContaining([work.key, unnamed.key, codex.key]))
    expect(JSON.stringify(said)).not.toMatch(PRIVATE)

    await a.off()
    await b.restartService()
    await notHere('B to name both with A off', [onWork, onUnnamed])
    expect(JSON.stringify(b.kept('accounts.json'))).not.toMatch(/example\.invalid|Organization of/)

    // Signed in to here, it is one row with the name, place and number it has.
    await a.on()
    expect(await b.add('work')).toMatchObject({ key: work.key, name: 'Work', number: 1, state: 'in' })
    expect((await b.added()).map((row) => row.key)).toEqual([work.key])
    await notHere('B to name the other alone', [onUnnamed])

    // Signed out of on A, and signed in nowhere: gone once A has said so.
    rmSync(join(a.folder('home'), 'fake-account.json'))
    expect((await a.list('claude', unnamed.id)).accounts.find((row: Json) => row.id === unnamed.id)).toMatchObject({ state: 'out', number: 2 })
    await b.asks('work')
    await notHere('B to name none', [])

    // Removed here it is A's alone again, and removed there too it is gone, at the first list after the minute.
    await b.remove((await b.of('work'))!.id)
    await notHere('B to name it again', [onWork])
    await a.remove(work.id)
    await notHere('B to hear it was removed', [], ASKED_AGAIN_MS)
    for (const { daemon } of [a, b]) {
      expect(daemon.log()).not.toMatch(PRIVATE)
      expect(daemon.coresStarted()).toBe(daemon === a.daemon ? 2 : 1)
    }
  }, 300_000)

  it('one account on both: each window\'s newest reading on both, and one limit, until a newer reading has room', async () => {
    await start()
    await a.add('work'); await b.add('work')
    const both = (what: string, expected: Json, ms = 30_000) => until(what, async () => {
      const shown = [await a.of('work'), await b.of('work')].map((row) => ({ ...percents(row), limitedUntil: row?.limitedUntil }))
      if (shown.every((each) => JSON.stringify(each) === JSON.stringify(expected))) return true
      throw new Error(JSON.stringify(shown))
    }, ms, 250)
    /** Each has read its own, and then heard the other's. */
    const told = async () => {
      await a.list(); await b.list()
      await a.asks('work'); await b.asks('work')
    }

    a.report('work', 10, { five: 40, seven: 20 })
    b.report('work', 5, { five: 70, seven: 30 })
    await told()
    await both('B\'s newer reading on both', { five_hour: 70, seven_day: 30, limitedUntil: null })
    // A's older one, heard once more and last.
    await b.asks('work')
    await both('still the newer one', { five_hour: 70, seven_day: 30, limitedUntil: null })
    expect((await a.added()).length).toBe(1)
    expect((await b.added()).length).toBe(1)

    a.report('work', 4, { five: 75 })
    await told()
    await both('each window\'s own newest', { five_hour: 75, seven_day: 30, limitedUntil: null })

    b.report('work', 3, { five: 100, seven: 31 })
    await told()
    await both('limited on both', { five_hour: 100, seven_day: 31, limitedUntil: RESETS })
    const { key } = (await a.of('work'))!
    for (const computer of [a, b]) expect(computer.kept('accounts-state.json').cooldowns).toEqual([expect.objectContaining({ engine: 'claude', key, window: 'five_hour', until: RESETS })])

    a.report('work', 1, { five: 3 })
    await told()
    await both('room on both', { five_hour: 3, seven_day: 31, limitedUntil: null })
    // The spent reading is still B's own last.
    await b.restartService()
    await both('room after B\'s service restarts', { five_hour: 3, seven_day: 31, limitedUntil: null })
    for (const { daemon } of [a, b]) expect(daemon.log()).not.toMatch(PRIVATE)
  }, 300_000)

  it('two Codex users of one workspace are two accounts on both, each with a limit of its own', async () => {
    await start()
    const later = RESETS + 3600_000
    const one = await a.add('one', 'codex', codexAccount('one', 'team', 100)), two = await a.add('two', 'codex', codexAccount('two', 'team', 100, later))
    expect(one.key).not.toBe(two.key)
    const limits = { [one.key]: RESETS, [two.key]: later }
    expect(Object.fromEntries((await a.added('codex')).map((row) => [row.key, row.limitedUntil]))).toEqual(limits)
    await until('B to name both', async () => (await b.list('codex')).notHere.length === 2)
    expect(Object.fromEntries(b.kept('accounts-state.json').cooldowns.map((each: Json) => [each.key, each.until]))).toEqual(limits)
    // One of them, signed in on B too, is limited there until its own reset.
    expect(await b.add('two', 'codex', codexAccount('two', 'team', 100, later))).toMatchObject({ key: two.key, number: 2, limitedUntil: later })
    for (const { daemon } of [a, b]) expect(daemon.log()).not.toMatch(PRIVATE)
  }, 300_000)

  it('names, order and numbers: the same on both, changed on one while the other is off, and apart', async () => {
    const { backend } = await start()
    const keys: Json = {}
    for (const name of ['work', 'home', 'third']) keys[name] = (await a.add(name)).key
    await a.rename('work', 'Work')
    await a.drag(['third', 'work', 'home'])
    const row = (name: string, number: number, shown: string | null = null) => ({ name: shown, number, key: keys[name] })
    for (const name of ['home', 'work', 'third']) await b.add(name)
    await same('A\'s names and order on B', [row('third', 3), row('work', 1, 'Work'), row('home', 2)])

    await a.off()
    await b.rename('work', 'Office'); await b.rename('home', 'Home')
    await b.drag(['home', 'third', 'work'])
    await a.on()
    await same('what B changed on A', [row('home', 2, 'Home'), row('third', 3), row('work', 1, 'Office')])

    // Each adds an account while neither hears the other: the first keeps the number both were given.
    backend.cutOff(a.machine.machineId)
    await until('A to be cut off', () => !backend.nodeUp(a.machine.machineId) || null)
    keys.fourth = (await a.add('fourth')).key
    keys.fifth = (await b.add('fifth')).key
    expect([(await a.of('fourth'))!.number, (await b.of('fifth'))!.number]).toEqual([4, 4])
    backend.letBack(a.machine.machineId)
    await until('A to be back', () => backend.nodeUp(a.machine.machineId) || null, 30_000)
    await until('both numbers on both', async () => {
      await a.asks('work'); await b.asks('work')
      const shown = [await a.list(), await b.list()].map(({ accounts, notHere }) => Object.fromEntries([...accounts.slice(1), ...notHere].map((each: Json) => [each.key, each.number])))
      const expected = { [keys.work]: 1, [keys.home]: 2, [keys.third]: 3, [keys.fourth]: 4, [keys.fifth]: 5 }
      expect(shown).toEqual([expected, expected])
      return true
      // A's line to B was refused meanwhile, and is tried again after half a minute at most.
    }, 120_000, 1_000)

    // Removed on A, it is on B as it was; added again, it is on A as it was.
    const before = await b.order()
    await a.remove((await a.of('work'))!.id)
    await a.asks('home'); await b.asks('home')
    expect(await a.of('work')).toBeUndefined()
    expect(await b.order()).toEqual(before)
    expect(await b.of('work')).toMatchObject({ name: 'Office', number: 1, state: 'in' })
    const withoutIt = await a.order()
    await a.add('work')
    expect(await a.order()).toEqual([...withoutIt.slice(0, 2), row('work', 1, 'Office'), ...withoutIt.slice(2)])
    for (const { daemon } of [a, b]) {
      expect(daemon.log()).not.toMatch(PRIVATE)
      expect(daemon.log()).not.toContain('Office')
    }
  }, 300_000)

  it('one account here, and the other on one that was never added: a limit is told alone, and nothing is said of that one', async () => {
    await start()
    rmSync(join(a.daemon.env.HOME!, '.claude', 'fake-account.json'))
    const { id } = await a.add('work')
    // B knows whose its own is from its first list.
    await b.list()
    await a.asks('work')
    expect(a.kept('accounts.json').heard[0].accounts).toContainEqual(expect.objectContaining({ engine: 'claude' }))
    expect((await a.list()).notHere).toEqual([])
    expect((await a.limit('work')).state).toEqual({ show: 'choice', stop: expect.any(String), from: id, resetsAt: expect.any(Number) })
  }, 300_000)

  it('the order changed on the other since the offer: a tap from there with the old account moves nothing, and the line offers the new one', async () => {
    await start()
    rmSync(join(a.daemon.env.HOME!, '.claude', 'fake-account.json'))
    for (const computer of [a, b]) for (const name of ['work', 'home', 'third']) await computer.add(name)
    const [home, third] = [await a.of('home'), await a.of('third')], keyOf = async (name: string) => (await a.of(name))!.key
    const { agentId, state: { stop, to } } = await a.limit('work')
    expect(to).toBe(home!.id)
    await b.drag(['third', 'home', 'work'])
    const row = (number: number, key: string) => ({ name: null, number, key })
    await same('the new order on both', [row(3, third!.key), row(2, home!.key), row(1, await keyOf('work'))])
    const onA = await LocalClient.connect(b.daemon, { machineId: a.machine.machineId })
    const tap = async (to: string): Promise<Json> => {
      const { ok, error } = await onA.request('accounts_switch', { agentId, stop, action: 'switch', to }, 60_000)
      return { ok, error }
    }
    try {
      expect([{ ok: true }, { error: 'STALE_OFFER' }]).toContainEqual(await tap(to))
      await until('the new one in its line', async () => (await a.choice(agentId))?.state.to === third!.id, 60_000, 50)
      expect((await a.agent(agentId)).claudeHome).toBe(a.folder('work'))
      expect(await tap(third!.id)).toEqual({ ok: true })
      await until('it on the new one', async () => (await a.agent(agentId)).claudeHome === a.folder('third'), 60_000, 50)
    } finally { onA.close() }
    for (const { daemon } of [a, b]) expect(daemon.log()).not.toMatch(PRIVATE)
  }, 300_000)

  it('a limit met while the other was off is asked for as it starts, and a computer unlinked hears nothing', async () => {
    await start()
    for (const computer of [a, b]) for (const name of ['work', 'home']) await computer.add(name)
    await b.off()
    a.report('work', 5, { five: 100 })
    expect(await a.of('work')).toMatchObject({ limitedUntil: RESETS })
    const { key } = (await a.of('work'))!
    await b.on()
    // By its service's own start: nobody has asked B for a list.
    await until('A\'s limit on B', () => b.kept('accounts-state.json').cooldowns?.some((each: Json) => each.key === key && each.until === RESETS), 30_000)
    expect(await b.of('work')).toMatchObject({ limitedUntil: RESETS })

    const other = await a.add('third')
    await b.asks('home'); await a.asks('home')
    expect((await b.list()).notHere).toEqual([expect.objectContaining({ key: other.key })])
    const unlinked = await harness(b, ['link', 'unlink', a.machine.machineId])
    expect(unlinked.code, unlinked.out + unlinked.err).toBe(0)
    await until('A to have dropped B too', () => !linked(a).length, 30_000)
    // Each forgets what the other said as it next has something to tell, and tells nobody.
    expect([a, b].map((computer) => computer.kept('accounts.json').heard.length)).toEqual([1, 1])
    await a.rename('home', 'After'); await b.rename('work', 'Before')
    await until('each to forget the other', () => [a, b].every((computer) => !computer.kept('accounts.json').heard.length), 30_000)
    a.report('home', 1, { five: 100 })
    expect(await a.of('home')).toMatchObject({ name: 'After', limitedUntil: RESETS })
    expect((await b.list()).notHere).toEqual([])
    expect(await b.of('home')).toMatchObject({ name: null, limitedUntil: null })
    expect(await a.of('work')).toMatchObject({ name: null })
    for (const { daemon } of [a, b]) expect(daemon.log()).not.toMatch(PRIVATE)
  }, 300_000)

  it('a Pause on one is on both, and next skips it there; Resume takes it back', async () => {
    const { backend } = await start()
    // A phone of the account paired with B, as pairing leaves it (harness/fleet.ts `startPhoneMachine`): B reads who is
    // paired as it starts. Its System default signed out meanwhile: that one comes first, and `--next` for a new agent
    // starts at the top.
    const phoneKey = newIdentity(), token = 'e2e-token-phone'
    backend.addUser(token)
    await b.off()
    const paired = JSON.parse(readFileSync(join(b.daemon.dataDir, 'e2e', 'paired.json'), 'utf8'))
    await writeE2ee(b.daemon, { 'paired.json': [...paired, { identityPub: b64e(phoneKey.pub), label: 'phone', pairedAt: Date.now(), role: 'web' }] })
    rmSync(join(b.daemon.env.HOME!, '.claude', 'fake-account.json'))
    await b.on()
    const phone = new RelayPhone({ backend, machineId: b.machine.machineId, identity: phoneKey, machinePub: b.machine.identity.pub, token })
    try {
      // B's log holds its first start's lines too, so its accounts service is known to be back once it answers.
      const { id: own } = (await until('B\'s accounts', () => b.list())).accounts[0]
      await until('B\'s System default signed out', async () => (await b.list('claude', own)).accounts[0].state === 'out')
      await a.add('work'); await a.rename('work', 'Work')
      await b.add('work'); await b.add('home'); await b.rename('home', 'Home')
      await until('A\'s name on B', async () => (await b.of('work'))?.name === 'Work')
      expect((await b.added()).map(({ name }) => name)).toEqual(['Work', 'Home'])
      const next = async (): Promise<string> => {
        const { code, out, err } = await harness(b, ['accounts', '--next', 'claude', '--json'])
        expect(code, err).toBe(0)
        return JSON.parse(out).next.label
      }
      expect(await next()).toBe('Work')
      // B's list over the relay, the request the phone's Accounts page sends (mobile accounts_controller.dart `_read`).
      await until('the phone\'s session with B', async () => { await phone.open(10_000); return true }, 60_000, 500)
      const onPhone = async (): Promise<Json> => {
        const { engines } = await phone.request('accounts_list', {}, 60_000)
        return engines.find((each: Json) => each.engine === 'claude').accounts.find(({ email }: Json) => email === claudeAccount('work').email)
      }
      expect(await onPhone()).not.toHaveProperty('paused')

      const { id } = (await a.of('work'))!
      await a.update('pause', { id, paused: true })
      await until('B to hear the Pause', async () => (await b.of('work'))?.paused === true)
      expect(await onPhone()).toMatchObject({ name: 'Work', paused: true })
      expect(await next()).toBe('Home')
      const listed = await harness(b, ['accounts', '--json'])
      expect(listed.code, listed.err).toBe(0)
      const { engines } = JSON.parse(listed.out).machines.find(({ current }: Json) => current)
      expect(engines.find((each: Json) => each.engine === 'claude').accounts.find(({ label }: Json) => label === 'Work')).toMatchObject({ paused: true })

      await a.update('pause', { id, paused: false })
      await until('B to hear the Resume', async () => { const row = await b.of('work'); return row !== undefined && !('paused' in row) })
      expect(await onPhone()).not.toHaveProperty('paused')
      expect(await next()).toBe('Work')
    } finally { phone.close() }
    for (const { daemon } of [a, b]) expect(daemon.log()).not.toMatch(PRIVATE)
  }, 300_000)
})
