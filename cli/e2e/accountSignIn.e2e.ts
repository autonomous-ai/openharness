/**
 * An account signed in on another computer (docs/plans/2026-12-18-account-switch-service-design.md), end to end: two real
 * daemons of one person over the fake relay (harness/fleet.ts). A asks B as its Desktop does, through A's own daemon and
 * the sealed relay, and catches the page's redirect, which here is the test itself. The engines are the fakes
 * (harness/fakeEngineAccounts.mjs): nobody signs in to anything, and no browser opens.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { b64e, newIdentity } from '../src/lib/e2ee/core.js'
import { claudeReportPath } from '../src/lib/quotaReports.js'
import { LocalClient } from './harness/client.js'
import { fakeEngineShim, IsolatedDaemon, until } from './harness/daemon.js'
import { signedInDaemon, startFleet, writeE2ee, type Fleet } from './harness/fleet.js'

type Json = Record<string, any>
type Engine = 'claude' | 'codex'
const RESETS = Math.floor(Date.now() / 1000) + 3 * 3600
const CODE = 'fake-code'

/** One run of an engine's login or logout, or one request its login server got (`got`, its path alone). */
interface Run { pid: number; engine: Engine; home: string | null; args?: string; got?: string }

const commandsFile = (d: IsolatedDaemon): string => join(d.root, 'account-commands.log')
const commands = (d: IsolatedDaemon): Run[] => existsSync(commandsFile(d))
  ? readFileSync(commandsFile(d), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
const logins = (d: IsolatedDaemon): Run[] => commands(d).filter(({ args }) => args?.includes('login'))

/** The fake engines with accounts, each of whose logins and logouts is noted, with the folder it was for. */
function keepAccounts(d: IsolatedDaemon): void {
  for (const engine of ['claude', 'codex'] as const) {
    const [shebang, ...run] = fakeEngineShim(engine, { ...d.engineConfig, accounts: {} }).split('\n')
    const note = `const { env, argv, pid } = process, args = argv.slice(2).join(' ')
const note = (what) => require('node:fs').appendFileSync(${JSON.stringify(commandsFile(d))}, JSON.stringify({ pid, engine: ${JSON.stringify(engine)}, home: env.${engine === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'} ?? null, ...what }) + '\\n')
if (/^(auth )?log(in|out)( --claudeai| --device-auth)?$/.test(args)) note({ args })
require('node:diagnostics_channel').subscribe('http.server.request.start', ({ request }) => note({ got: request.url.split('?')[0] }))`
    writeFileSync(join(d.binDir, engine), [shebang, note, ...run].join('\n'), { mode: 0o755 })
  }
}

const claudeAccount = (name: string): Json => ({ email: `${name}@example.invalid`, orgId: `org-${name}`, orgName: `Organization of ${name}`, subscriptionType: 'max' })
const codexAccount = (name: string, usedPercent = 12): Json => ({ email: `${name}@example.invalid`, accountId: `account-${name}`, rateLimits: { primary: { usedPercent, windowDurationMins: 300, resetsAt: RESETS } } })
const accountOf = { claude: claudeAccount, codex: codexAccount }
const PRIVATE = /example\.invalid|Organization of|\b(?:org|account)-(?:ada|grace|alan|edith|joan|mary|ida|nell)\b/

function signedInAs(home: string, account: Json, file = 'fake-account.json'): void {
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, file), JSON.stringify(account))
}
/** What the account's own file in [home] says, as the fake reads it (fakeEngineAccounts.mjs); null signed out. */
function signedIn(home: string): Json | null {
  const file = ['fake-account.json', '.fake-account.json'].map((name) => join(home, name)).find((each) => existsSync(each))
  return file ? JSON.parse(readFileSync(file, 'utf8')) : null
}

describe('an account signed in on another computer', () => {
  let fleet: Fleet
  let a: IsolatedDaemon, b: IsolatedDaemon
  let onA: LocalClient, onB: LocalClient
  let aBefore: Json[][]
  /** What no log of either computer may hold: pages, codes, states and folders. */
  const secrets: string[] = []

  /** A's window on B. */
  const reachB = () => until('A to reach B', () => LocalClient.connect(a, { machineId: fleet.b.machineId }), 60_000, 250)
  const list = async (client: LocalClient, payload: Json = {}): Promise<Json> => {
    const answer = await client.request('accounts_list', payload, 60_000)
    expect(answer.error, JSON.stringify(answer)).toBeUndefined()
    return Object.fromEntries(answer.engines.map((each: Json) => [each.engine, each]))
  }
  /** B's account [id] as it is now, as A's window shows it. */
  const row = async (engine: Engine, id: string): Promise<Json | undefined> =>
    (await list(onB, { refresh: id }))[engine].accounts.find((each: Json) => each.id === id)
  const defaults = () => ({ claude: signedIn(join(b.env.HOME!, '.claude')), codex: signedIn(b.engineConfig.codexHome) })

  /** An account added on B from A, whose next login signs in [name]. */
  async function added(engine: Engine, name: string): Promise<{ id: string; home: string }> {
    const { account, error } = await onB.request('accounts_add', { engine, creationId: randomUUID() }, 60_000)
    expect(error).toBeUndefined()
    expect(account).toMatchObject({ engine, made: true })
    secrets.push(account.home)
    signedInAs(account.home, accountOf[engine](name), 'fake-next-account.json')
    return account
  }
  const ask = (payload: Json): Promise<Json> => onB.request('engine_sign_in', payload, 60_000)
  /** A sign-in begun on B, up to its page. */
  async function begun(account: string, how: Json = {}): Promise<{ operation: Json; page: Json }> {
    const operation = { operationId: randomUUID(), account }
    let answer = await ask({ ...operation, start: true, ...how })
    const page = await until('the sign-in page', async () => {
      if (answer.state === 'starting') answer = await ask(operation)
      expect(answer.error, JSON.stringify(answer)).toBeUndefined()
      return answer.state === 'page' ? answer : null
    }, 30_000)
    for (const each of [page.url, page.codeUrl, page.userCode]) if (each && !each.endsWith('/codex/device')) secrets.push(each)
    const state = stateOf(page)
    if (state) secrets.push(state)
    return { operation, page }
  }
  const stateOf = ({ url }: Json): string | null => new URL(url).searchParams.get('state')
  /** The redirect as the browser on A is sent to it. */
  const redirectOf = (page: Json, code = CODE): string =>
    `${new URL(page.url).searchParams.get('redirect_uri')}?${new URLSearchParams({ code, state: stateOf(page)! })}`
  /** How [operation] ends. */
  const ended = (operation: Json) => until('the sign-in to end', async () => {
    const answer = await ask(operation)
    return answer.state === 'checking' || answer.state === 'page' ? null : answer
  }, 30_000)
  /** What B's status line last said of the account in [home]. */
  function reported(home: string, usedPercent: number): void {
    const file = claudeReportPath(b.dataDir, home)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, JSON.stringify({ v: 1, at: Date.now(), five_hour: { used_percentage: usedPercent, resets_at: RESETS } }), { mode: 0o600 })
  }
  const usage = (usedPercent: number) => [expect.objectContaining({ window: 'five_hour', usedPercent, resetsAt: RESETS * 1000 })]

  beforeAll(async () => {
    const env = { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' }
    fleet = await startFleet({ mutual: true, envA: env, envB: env })
    a = fleet.a.daemon; b = fleet.b.daemon
    for (const [d, name] of [[a, 'ada'], [b, 'grace']] as const) {
      keepAccounts(d)
      // Hidden, as Claude Code's own sign-in is: an added account's setup brings the folder's other files (#5844).
      signedInAs(join(d.env.HOME!, '.claude'), claudeAccount(name), '.fake-account.json')
      signedInAs(d.engineConfig.codexHome, codexAccount(name))
    }
    await until('both computers connected to the backend', () => fleet.backend.nodeUp(fleet.a.machineId) && fleet.backend.nodeUp(fleet.b.machineId), 30_000)
    onA = await LocalClient.connect(a, { machineId: fleet.a.machineId })
    onB = await reachB()
    const shown = await until('the accounts on A', () => list(onA), 60_000, 250)
    await until('the accounts on B', () => list(onB), 60_000, 250)
    aBefore = [shown.claude.accounts, shown.codex.accounts]
  }, 300_000)
  afterAll(async () => {
    onA?.close(); onB?.close()
    await fleet?.close()
  })
  beforeEach(() => onTestFailed(() => {
    for (const [label, d] of [['A', a], ['B', b]] as const) if (d) console.log(`---- ${label}'s daemon log\n${d.log().split('\n').slice(-100).join('\n')}`)
  }))

  it('Claude Code: the page, its redirect, and the account with its usage on B\'s list', async () => {
    const account = await added('claude', 'alan')
    // Nobody has signed in there yet.
    expect(await row('claude', account.id)).toBeUndefined()
    const { operation, page } = await begun(account.id)
    expect(page.url).toMatch(/^https:\/\/claude\.com\//)
    expect((await ask({ ...operation, callback: redirectOf(page) })).error).toBeUndefined()
    expect(await ended(operation)).toMatchObject({ ok: true, state: 'done' })
    reported(account.home, 34)
    expect(await row('claude', account.id)).toMatchObject({ state: 'in', email: 'alan@example.invalid', organization: 'Organization of alan', plan: 'max', usage: usage(34) })
  })

  // Two added accounts of one login leave a switch between them nowhere to go (#5899).
  it('Claude Code: a second account signed in as one already added is refused, its folder goes, and the first stays', async () => {
    const signsIn = async (account: { id: string }): Promise<Json> => {
      const { operation, page } = await begun(account.id)
      expect((await ask({ ...operation, callback: redirectOf(page) })).error).toBeUndefined()
      return ended(operation)
    }
    const first = await added('claude', 'nell')
    expect(await signsIn(first)).toMatchObject({ ok: true, state: 'done' })
    expect(await row('claude', first.id)).toMatchObject({ state: 'in', email: 'nell@example.invalid' })
    const second = await added('claude', 'nell')
    expect(await signsIn(second)).toMatchObject({ error: 'ALREADY_ADDED', detail: 'This account is already added.' })
    await until('its folder to go', () => !existsSync(second.home), 30_000, 100)
    const ids = (await list(onB)).claude.accounts.map(({ id }: Json) => id)
    expect([ids.includes(first.id), ids.includes(second.id)]).toEqual([true, false])
    expect(await row('claude', first.id)).toMatchObject({ state: 'in', email: 'nell@example.invalid' })
  })

  it('Claude Code: a wrong code fails, and a new sign-in by a pasted code works', async () => {
    const account = await added('claude', 'edith')
    const wrong = await begun(account.id)
    expect(wrong.page.codeUrl).toMatch(/^https:\/\/claude\.ai\//)
    await ask({ ...wrong.operation, code: `another-code#${stateOf(wrong.page)}` })
    expect(await ended(wrong.operation)).toMatchObject({ error: 'SIGN_IN_FAILED' })
    expect(await row('claude', account.id)).toBeUndefined()
    const { operation, page } = await begun(account.id)
    await ask({ ...operation, code: `${CODE}#${stateOf(page)}` })
    expect(await ended(operation)).toMatchObject({ ok: true, state: 'done' })
    reported(account.home, 56)
    expect(await row('claude', account.id)).toMatchObject({ state: 'in', email: 'edith@example.invalid', usage: usage(56) })
  })

  it('Codex: by its one-time code, and signed in again but left unfinished, that account alone is signed out', async () => {
    const accounts: { id: string; home: string }[] = []
    for (const name of ['joan', 'mary']) {
      const account = await added('codex', name)
      const { operation, page } = await begun(account.id, { device: true })
      expect(page).toMatchObject({ url: 'https://auth.openai.com/codex/device', userCode: expect.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{5}$/) })
      writeFileSync(join(account.home, 'fake-approved'), '')
      expect(await ended(operation)).toMatchObject({ ok: true, state: 'done' })
      expect(await row('codex', account.id)).toMatchObject({ state: 'in', usage: usage(12) })
      accounts.push(account)
    }
    const [joan, mary] = accounts, system = (await list(onB)).codex.accounts[0].id
    const { operation } = await begun(joan.id, { device: true })
    expect(await row('codex', joan.id)).toMatchObject({ state: 'out' })
    expect(await ask({ ...operation, cancel: true })).toMatchObject({ state: 'cancelled' })
    expect(await row('codex', joan.id)).toMatchObject({ state: 'out' })
    for (const id of [mary.id, system]) expect(await row('codex', id)).toMatchObject({ state: 'in' })
  })

  it('cancelled as it is added: in no list, on either computer, and its folder goes as the sign-in ends', async () => {
    const before = [(await list(onA)).claude, (await list(onB)).claude, (await list(onB)).codex]
    const accounts = [await added('claude', 'nobody'), await added('codex', 'nobody')]
    for (const [i, how] of [{}, { device: true }].entries()) {
      const { operation } = await begun(accounts[i].id, how)
      expect(await ask({ ...operation, cancel: true, left: true })).toMatchObject({ state: 'cancelled' })
    }
    // Claude Code's own is left alone until its 60th second.
    expect(existsSync(accounts[0].home)).toBe(true)
    await until('both folders to go', () => accounts.every(({ home }) => !existsSync(home)), 90_000, 250)
    expect([(await list(onA)).claude, (await list(onB)).claude, (await list(onB)).codex].map(({ accounts, offered }) => [accounts.map(({ id, number }: Json) => [id, number]), offered]))
      .toEqual(before.map(({ accounts, offered }) => [accounts.map(({ id, number }: Json) => [id, number]), offered]))
    for (const { id } of accounts) expect(await ask({ operationId: randomUUID(), account: id, start: true })).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' })
  })

  it('B\'s edge host killed while the page is open: the look and the redirect are told it ended, no login starts, and a new one works', async () => {
    const account = await added('claude', 'ida')
    const { operation, page } = await begun(account.id)
    const started = logins(b)
    const [edge] = b.servicePids('edge')
    process.kill(edge, 'SIGKILL')
    await until('a new edge host', () => b.servicePids('edge').some((pid) => pid !== edge) || null, 30_000)
    expect(await ask(operation)).toMatchObject({ error: 'SIGN_IN_EXPIRED' })
    expect(await ask({ ...operation, callback: redirectOf(page) })).toMatchObject({ error: 'SIGN_IN_EXPIRED' })
    expect(logins(b)).toEqual(started)
    await until('the old login to end with its edge host', () => !IsolatedDaemon.alive(started.at(-1)!.pid))
    expect((await until('B\'s accounts after the kill', () => list(onB), 60_000, 250)).claude.accounts.map(({ id }: Json) => id)).not.toContain(account.id)
    const again = await begun(account.id)
    await ask({ ...again.operation, callback: redirectOf(again.page) })
    expect(await ended(again.operation)).toMatchObject({ ok: true, state: 'done' })
    expect(await row('claude', account.id)).toMatchObject({ state: 'in', email: 'ida@example.invalid' })
  })

  it('the relay dropped before the answer to the redirect: sent again, it is handed over once', async () => {
    const account = await added('claude', 'joan')
    const { operation, page } = await begun(account.id)
    const requestId = randomUUID(), callback = redirectOf(page)
    // Held on its way back, so that B has taken it and A has not heard so.
    fleet.backend.latencyMs = 5_000
    try {
      onB.send('engine_sign_in', { requestId, ...operation, callback })
      await until('the login on B to take the redirect', () => signedIn(account.home), 30_000, 20)
      fleet.backend.dropAll()
    } finally {
      fleet.backend.latencyMs = 0
    }
    expect(onB.frames.some((frame) => frame.payload?.requestId === requestId)).toBe(false)
    onB.close()
    // What A sends while B is still away is never answered.
    await until('both computers back on the relay', () => fleet.backend.nodeUp(fleet.a.machineId) && fleet.backend.nodeUp(fleet.b.machineId), 30_000)
    onB = await reachB()
    const again = await ask({ ...operation, callback })
    expect(again.error, JSON.stringify(again)).toBeUndefined()
    expect(await ended(operation)).toMatchObject({ ok: true, state: 'done' })
    expect(commands(b).filter(({ home, got }) => home === account.home && got)).toEqual([expect.objectContaining({ got: '/callback' })])
    expect(await row('claude', account.id)).toMatchObject({ state: 'in', email: 'joan@example.invalid' })
  })

  it('Cancel, then remove: no login left, signed out, then its folder deleted and off the list', async () => {
    const account = await added('claude', 'mary')
    signedInAs(account.home, claudeAccount('mary'))
    writeFileSync(join(account.home, 'a-file-of-theirs'), 'gone with it')
    expect(await row('claude', account.id)).toMatchObject({ state: 'in' })
    const { operation } = await begun(account.id)
    const login = logins(b).at(-1)!
    expect(await ask({ ...operation, cancel: true })).toMatchObject({ state: 'cancelled' })
    const listed = (): string[] => JSON.parse(readFileSync(join(b.dataDir, 'claude-profiles.json'), 'utf8'))
    expect(listed()).toContain(account.home)
    expect(await onB.request('accounts_remove', { id: account.id }, 60_000)).toMatchObject({ ok: true })
    expect(IsolatedDaemon.alive(login.pid)).toBe(false)
    expect(commands(b).at(-1)).toMatchObject({ args: 'auth logout', home: account.home })
    expect(existsSync(account.home)).toBe(false)
    expect(listed()).not.toContain(account.home)
    expect(JSON.stringify(await list(onB))).not.toContain(account.id)
    expect(await ask({ operationId: randomUUID(), account: account.id, start: true })).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' })
  })

  it('a guest of B is refused', async () => {
    const { backend } = fleet, identity = newIdentity()
    const guest = { machineId: 'c3'.repeat(16), computerId: 'e2e-computer-0000-0000-00000000000c', name: 'machine-c', token: 'e2e-token-machine-c',
      account: 'guest', email: 'guest@example.invalid', pub: b64e(identity.pub) }
    backend.addMachine(guest)
    backend.addMachine({ ...fleet.b, pub: b64e(fleet.b.identity.pub) })
    const c = await signedInDaemon(backend, guest)
    const windows: LocalClient[] = []
    try {
      await writeE2ee(c, { 'identity.json': { priv: b64e(identity.priv), pub: b64e(identity.pub) } })
      await c.start()
      await until('C connected to the backend', () => backend.nodeUp(guest.machineId), 30_000)
      const own = await LocalClient.connect(b, { machineId: fleet.b.machineId })
      windows.push(own)
      await until('B to share itself', async () => (await own.request('shared_machines', { action: 'set', emails: [guest.email], sameDomain: false })).emails?.length, 30_000, 250)
      const asGuest = await until('the guest to reach B', () => LocalClient.connect(c, { machineId: fleet.b.machineId }), 60_000, 250)
      windows.push(asGuest)
      const id = (await list(onB)).claude.accounts[1].id, before = commands(b)
      for (const [type, payload] of [
        ['accounts_list', {}], ['accounts_update', { engine: 'claude', action: 'rename', id, name: 'Mine' }], ['accounts_add', { engine: 'claude', creationId: randomUUID() }],
        ['accounts_remove', { id }], ['accounts_sync', {}], ['engine_sign_in', { operationId: randomUUID(), account: id, start: true }],
      ] as const) expect(await asGuest.request(type, payload), type).toEqual({ requestId: expect.any(String), error: 'GUEST_NOT_ALLOWED', message: expect.any(String) })
      expect(commands(b)).toEqual(before)
    } finally {
      for (const window of windows) window.close()
      await c.close()
    }
  })

  it('B\'s System default and all on A are as they were, and no log or relayed frame tells any of it', async () => {
    expect(defaults()).toEqual({ claude: claudeAccount('grace'), codex: codexAccount('grace') })
    // Each login and logout ran under an added account's folder, and none ran on A.
    for (const { engine, home } of commands(b)) expect(home).toContain(`${engine}-profiles`)
    expect(commands(a)).toEqual([])
    const { claude, codex } = await list(onA)
    const still = (accounts: Json[]) => accounts.map(({ usage: _usage, ...rest }) => rest)
    expect([still(claude.accounts), still(codex.accounts)]).toEqual(aBefore.map(still))

    expect(secrets.length).toBeGreaterThan(20)
    const relayed = JSON.stringify([...fleet.backend.webSent.values(), ...fleet.backend.webReceived.values()])
    for (const [what, text] of [['A\'s log', a.log()], ['B\'s log', b.log()], ['the relay', relayed]] as const) {
      expect(text.length, what).toBeGreaterThan(1_000)
      expect(secrets.filter((secret) => text.includes(secret)), what).toEqual([])
      expect(text, what).not.toMatch(PRIVATE)
      expect(text, what).not.toContain(CODE)
    }
  })
})
