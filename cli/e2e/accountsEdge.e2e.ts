/**
 * The accounts service shares the edge host with fifteen others (services/accounts.ts), on the real daemon with fake
 * engines: what it costs them when it can't start, while it copies a large setup, and when the host is killed in a copy.
 * Nobody signs in to anything, and every setup is made up in a throwaway home.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { QUOTA_CASES } from '../src/cable/__fixtures__/quotaStops.js'
import { QUOTA_ROW_ID } from '../src/cable/needs.js'
import { isUsbConsoleUser } from '../src/cable/usbConsoleUser.js'
import { harnessPath } from '../src/config/harnessHome.js'
import { LocalClient } from './harness/client.js'
import { fakeEngineShim, IsolatedDaemon, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import type { DialMessage } from './harness/fakeDial.js'

type Json = Record<string, any>
type Engine = 'claude' | 'codex'
const MIB = 1024 * 1024
const PART = '.harness-part'

describe('the accounts beside the other services of the edge host', () => {
  let daemon: IsolatedDaemon | undefined
  let desk: Desk | undefined
  let client: LocalClient | undefined
  afterEach(async () => {
    client?.close()
    await desk?.close()
    await daemon?.close()
    client = desk = daemon = undefined
  })

  /** A daemon whose fake engines keep accounts, with System default signed in for both. */
  async function fresh(env: Record<string, string>): Promise<IsolatedDaemon> {
    const d = daemon = await IsolatedDaemon.create({ env })
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-100).join('\n')}`) })
    for (const engine of ['claude', 'codex'] as const) {
      writeFileSync(join(d.binDir, engine), fakeEngineShim(engine, { ...d.engineConfig, accounts: {} }), { mode: 0o755 })
      mkdirSync(systemDefault(d, engine), { recursive: true })
    }
    writeFileSync(join(systemDefault(d, 'claude'), 'fake-account.json'), JSON.stringify({ email: 'ada@example.invalid', orgId: 'org-ada' }))
    writeFileSync(join(systemDefault(d, 'codex'), 'fake-account.json'), JSON.stringify({
      accountId: 'account-ada', rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 } },
    }))
    return d
  }
  const systemDefault = (d: IsolatedDaemon, engine: Engine): string => engine === 'claude' ? join(d.env.HOME!, '.claude') : d.engineConfig.codexHome
  const profiles = (d: IsolatedDaemon, engine: Engine): string => harnessPath(`${engine}-profiles`, d.env.HOME!)

  /** Two others of the host's services, each with an answer of its own. */
  async function othersAnswer(c: LocalClient): Promise<void> {
    const [folder, usage] = await Promise.all([c.request('fs_list_dir', {}, 10_000), c.request('usage_read', {}, 10_000)])
    expect(folder.entries, JSON.stringify(folder)).toEqual(expect.any(Array))
    expect(usage.providers, JSON.stringify(usage)).toContainEqual(expect.objectContaining({ provider: 'codex', outcome: 'answered' }))
  }
  /** Connected a moment after the core is up. */
  const hostIsUp = (c: LocalClient): Promise<unknown> =>
    until('the other services of the edge host', () => othersAnswer(c).then(() => true), 60_000, 200)
  const accountsUp = (c: LocalClient): Promise<Json[]> =>
    until('the accounts', async () => (await c.request('accounts_list', {}, 30_000)).engines as Json[] | undefined, 60_000, 200)
  const starts = (d: IsolatedDaemon): number => d.log().split('[harnessd] service edge started').length - 1

  /** An agent made as the window makes one, once its conversation is bound. */
  async function agent(d: IsolatedDaemon, c: LocalClient, engine: Engine): Promise<string> {
    const cwd = join(d.projectsDir, `with-${engine}`)
    mkdirSync(cwd)
    const created = await c.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    await until(`${engine} to bind its conversation`, async () => {
      const row = (await c.request('agents_list')).agents.find((each: Json) => each.id === created.agent.id)
      return row?.sessionId && row.status === 'active'
    }, 60_000, 200)
    return created.agent.id
  }

  it('not started: the host\'s other services answer, and an agent of each engine is made and works', async () => {
    const d = await fresh({ HARNESSD_TEST_FAULTS: 'accounts' })
    await d.start()
    const c = client = await LocalClient.connect(d)
    await hostIsUp(c)
    expect(d.log()).toContain('[service accounts] did not start')
    expect(await c.request('accounts_list')).toMatchObject({ error: 'SERVICE_UNAVAILABLE', service: 'accounts', retryable: true })
    for (const engine of ['claude', 'codex'] as const) await c.turn(await agent(d, c, engine), 'with no accounts service')
    await othersAnswer(c)
    expect([starts(d), d.coresStarted()]).toEqual([1, 1])
  })

  // Harness leaves a dial on USB to the account at the computer's screen (cable/usbConsoleUser.ts), so a run under another
  // account hears no dial, the fake one either.
  it.skipIf(!isUsbConsoleUser())('not started: a Codex at its limit rings the dial once, as today', async () => {
    const d = await fresh({ HARNESSD_TEST_FAULTS: 'accounts', CABLE_DISABLE: 'false' })
    const dials = d.env.HARNESSD_TEST_DIAL_PORT = join(d.root, 'dials.json')
    writeFileSync(dials, '[]')
    desk = new Desk(dials)
    await d.start()
    const dial = await desk.plug('E2E-A', 'e2:e0:00:00:00:1a', { needs: 'v1', appFilter: 'v1', questionTier: 'v1' })
    await dial.next((m) => m.t === 'agents.end', 60_000, 'the dial\'s list')
    const c = client = await LocalClient.connect(d)
    const id = await agent(d, c, 'codex')
    expect(d.log()).toContain('[service accounts] did not start')

    const rowsOf = (frame: DialMessage): Json[] => ((frame.items ?? []) as Json[]).filter((row) => QUOTA_ROW_ID.test(String(row.id)) && row.agentId === id)
    // One ring a stop (#5343): the row's, or its failed turn's card's when that card came first. The card rings as its own
    // `turn.error` frame, and the row then takes its place and rings no second time (CableSession.quotaReplaced). Which comes
    // first is the engine's order (#5860), so both are counted.
    const rings = (frame: DialMessage): boolean => frame.t === 'turn.error' ? frame.agentId === id
      : frame.t === 'needs' && ((frame.items ?? []) as Json[]).some((row) => row.agentId === id && row.ring !== undefined)
    const from = dial.messages.length
    c.send('message', { agentId: id, content: '!fail usage' })
    const [row] = rowsOf(await dial.next((m) => m.t === 'needs' && rowsOf(m).length > 0, 60_000, 'the limit on the dial', from))
    expect(row).toMatchObject({ text: QUOTA_CASES.find((each) => each.row === 'Codex no time')!.line })
    // Its next turn takes the row away, so every ring it could have made is in by then.
    const since = dial.messages.length
    await c.turn(id, 'go on')
    await dial.next((m) => m.t === 'needs' && rowsOf(m).length === 0, 60_000, 'the row gone', since)
    expect(dial.messages.slice(from).filter(rings)).toHaveLength(1)
  })

  it('a 200 MB setup brought into a folder Harness makes: the host goes on answering, is started once, and holds 64 MiB more at most', async () => {
    const d = await fresh({ HARNESSD_SERVICE_HEAP_LIMIT_MIB: '128' })
    const skills = join(systemDefault(d, 'claude'), 'skills')
    const made = { 'large/one.bin': 100 * MIB, 'large/two.bin': 60 * MIB,
      ...Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [`small-${i % 100}/${i}.md`, 20 * 1024])) }
    for (const [name, bytes] of Object.entries(made)) writeFile(join(skills, name), bytes, name)
    await d.start()
    const c = client = await LocalClient.connect(d)
    await accountsUp(c)
    await hostIsUp(c)
    const pids = d.servicePids('edge')
    expect(pids).toHaveLength(1)

    const before = await residentMiB(pids[0])
    const adding = added(c, 'claude', 'a-large-setup')
    let account: Json | undefined
    void adding.then((answer) => { account = answer }, () => {})
    const held: number[] = []
    let answered = 0
    while (!account) {
      const second = delay(1_000)
      held.push(await residentMiB(pids[0]))
      await othersAnswer(c)
      if (!account) answered++
      await Promise.race([second, adding])
    }
    held.push(await residentMiB(pids[0]))

    expect(account).toMatchObject({ engine: 'claude', made: true, home: join(profiles(d, 'claude'), '1') })
    expect(hashes(join(account.home, 'skills'))).toEqual(hashes(skills))
    expect(answered, 'answered while the setup came').toBeGreaterThan(0)
    expect(Math.max(...held) - before, `MiB over ${before.toFixed(0)}, each second: ${held.map((each) => each.toFixed(0)).join(' ')}`).toBeLessThanOrEqual(64)
    expect(d.servicePids('edge')).toEqual(pids)
    expect([starts(d), d.coresStarted()]).toEqual([1, 1])
  })

  // An account's folders are links (#5844, #5900). Codex's instructions still come as a copy, which can be cut short.
  it('codex: the host killed in a copy: the same request again finishes the same account in its one folder, with no half file', async () => {
    const engine = 'codex'
    const d = await fresh({ HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' })
    const theirs = systemDefault(d, engine), large = 100 * MIB
    writeFile(join(theirs, 'AGENTS.md'), large, 'instructions')
    for (const name of ['a/1.md', 'z/1.md']) writeFile(join(theirs, 'skills', name), 2_000, name)
    await d.start()
    const c = client = await LocalClient.connect(d)
    await accountsUp(c)
    const [pid, ...others] = d.servicePids('edge')
    expect(others).toEqual([])

    const folder = join(profiles(d, engine), '1')
    const part = join(folder, `AGENTS.md${PART}`)
    const cut = c.request('accounts_add', { engine, creationId: 'cut-short' }, 60_000)
    await until('the instructions half copied', () => {
      const bytes = statSync(part, { throwIfNoEntry: false })?.size ?? 0
      if (bytes === 0 || bytes >= large) return false
      process.kill(pid, 'SIGKILL')
      return true
    }, 30_000, 1)
    expect(await cut).toMatchObject({ error: 'SERVICE_UNAVAILABLE', service: 'accounts' })
    const half = statSync(part).size
    expect([half > 0, half < large], `${half} bytes`).toEqual([true, true])

    // Nobody has signed in to it.
    expect((await accountsUp(c)).find((each) => each.engine === engine)!.accounts).toHaveLength(1)
    const account = await added(c, engine, 'cut-short')
    expect(account).toMatchObject({ engine, made: true, home: folder })
    expect(readFileSync(join(folder, 'AGENTS.md')).equals(readFileSync(join(theirs, 'AGENTS.md')))).toBe(true)
    expect(hashes(join(folder, 'skills'))).toEqual(hashes(join(theirs, 'skills')))
    expect(filesUnder(folder).filter((path) => /\.(?:harness-part|tmp)$/.test(path))).toEqual([])
    expect(readdirSync(profiles(d, engine))).toEqual(['1'])
    expect([starts(d), d.coresStarted()]).toEqual([2, 1])
  })
})

/** The account [creationId] makes. Asked again when the core gave up on the answer after its 30 s, as an app does: the run
 *  under way answers that too. */
function added(client: LocalClient, engine: Engine, creationId: string): Promise<Json> {
  return until('the account', async () => {
    const answer = await client.request('accounts_add', { engine, creationId }, 60_000)
    if (!answer.account) expect(answer).toMatchObject({ error: 'SERVICE_UNAVAILABLE' })
    return answer.account as Json | undefined
  }, 150_000)
}

/** [bytes] of [seed]'s own, so that no two files are the same. */
function writeFile(path: string, bytes: number, seed: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, Buffer.alloc(bytes, `${seed}\n`))
}

const filesUnder = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort()
const hashes = (folder: string): Record<string, string> =>
  Object.fromEntries(filesUnder(folder).map((path) => [path.slice(folder.length + 1), createHash('sha256').update(readFileSync(path)).digest('hex')]))

const residentMiB = async (pid: number): Promise<number> =>
  Number((await promisify(execFile)('ps', ['-o', 'rss=', '-p', String(pid)])).stdout) / 1024
