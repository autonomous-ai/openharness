/**
 * Shared tabs across accounts, step 1a (docs/superpowers/specs/2026-10-15-agent-messages-across-accounts-design.md),
 * on the real process layout: the real backend, two accounts, and one real daemon per account with Agent Messages in
 * the edge host (the default harnessd layout, not HARNESSD_SERVICES=none). The unit seams once hid a messages process
 * that could not reach the backend at all (the final review of 1a, 2026-10-15); this runs every hop for real: the
 * messages process's backend allowlist and account query, the gateway's tab keys and relay sockets, the backend's
 * share routes and /api/agent-messages-ws, the session handshake and the roster's signature.
 *
 * Step 1b (docs/plans/2026-10-15-shared-tabs-1b-delivery.md, Task D1) on the same layout: the pin reaching the member's
 * second computer, `harness send` both ways across accounts, a message waiting for a computer that is off and delivered
 * once it is back, a member removed while a message to them waits, read-only observation and its end, the tab's tasks
 * through a stub `gh`, and the in-core layout (HARNESSD_SERVICES=none), the only place the core's own wiring of tab
 * frames to Agent Messages runs.
 *
 * Needs the backend's in-memory Mongo and Redis (HARNESS_E2E_SERVICES_DIR, see harness/realBackend.ts).
 */
import { execFile, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { b64d, fingerprint } from '../src/lib/e2ee/core.js'
import { parseRoster, type Roster } from '../src/messages/roster.js'
import { LocalClient, type Frame } from './harness/client.js'
import { CLI_ROOT, until, type IsolatedDaemon } from './harness/daemon.js'
import { account, signIn, startRealBackend, type Account, type RealBackend } from './harness/realBackend.js'

const exec = promisify(execFile)
const alice = account('alice'), bob = account('bob')
/** Step 1b's accounts: new ones, so 1a's tab and machines are not in their way, named as 1a's are. An account's label is
 *  its email's local part, which headers (`alice's account`) and prefixes (`bob/api`) show. */
const named = (name: string, domain: string): Account => ({ ...account(name), email: `${name}@${domain}.spike.invalid` })
const alice1b = named('alice', 'delivery'), bob1b = named('bob', 'delivery')
const aliceCore = named('alice', 'incore'), bobCore = named('bob', 'incore')
const aliceAct = named('alice', 'activity'), bobAct = named('bob', 'activity')
const carolFiles = named('carol', 'files'), bobFiles = named('bob', 'files')
const aliceGuard = named('alice', 'guard'), bobGuard = named('bob', 'guard')
const aliceNew = named('alice', 'newtab'), bobNew = named('bob', 'newtab')
const times: string[] = []
let backend: RealBackend
type Side = { who: Account; d: IsolatedDaemon; machineId: string; client: LocalClient }

const tail = (text: string, lines = 200) => text.split('\n').slice(-lines).join('\n')
/** An `agent_messages` request through the daemon's local socket, answered without the echoed requestId. */
const am = async (s: Side, payload: Record<string, unknown>, ms = 45_000) => {
  const { requestId: _, ...answer } = await s.client.request<Record<string, any>>('agent_messages', payload, ms)
  return answer
}
const shares = async (s: Side) => {
  const r = await am(s, { action: 'shares' })
  if (r.error) throw new Error(`${s.who.name} shares: ${JSON.stringify(r)}`)
  return r as { rosters: Roster[]; invites: Array<Record<string, string>>; pending: unknown[]; notices: unknown[]; alerts: unknown }
}
const rosterOf = async (s: Side, id: string) => (await shares(s)).rosters.find((r) => r.sharedTabId === id) ?? null
const harnessKeys = (r: Roster | null) => (r?.harnesses ?? []).map((h) => `${h.machineId}/${h.agentId}`).sort()

/** `harness settings`, as the person turns a switch: through the daemon to the account. */
const settings = (d: IsolatedDaemon, body: Record<string, boolean>) => fetch(`http://127.0.0.1:${d.port}/api/agent-settings`, {
  method: 'PATCH', headers: d.localHeaders({ 'x-adapter-local': '1', 'content-type': 'application/json' }), body: JSON.stringify(body) })

/** [name]: the title its name in `harness send` starts with (`<name>-xxxx`). */
async function create(s: Side, folder: string, name?: string): Promise<Record<string, any>> {
  const cwd = join(s.d.projectsDir, folder)
  mkdirSync(cwd, { recursive: true })
  const created = await s.client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true, ...(name ? { name } : {}) }, 90_000)
  expect(created.error, `${folder}: ${JSON.stringify(created)}`).toBeUndefined()
  return until(`${folder} to bind its conversation`, async () => {
    const agents = (await s.client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents
    const agent = agents.find((a) => a.id === created.agent.id)
    return agent?.sessionId && agent.status === 'active' ? agent : null
  }, 60_000, 500)
}

/** The daemon's processes: the master's children, by pid and command line. */
async function processes(d: IsolatedDaemon): Promise<string[]> {
  const { stdout } = await exec('ps', ['-axo', 'pid=,ppid=,command='])
  const rows = stdout.split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean) as RegExpMatchArray[]
  return rows.filter((r) => Number(r[2]) === d.pid).map((r) => `${r[1]} ${r[3].slice(0, 220)}`)
}

/** The backend's stored share, as `GET /api/agent-messages/shares` answers it under an account. */
const storedShare = async (a: Account, id: string) =>
  ((await backend.api(a, '/api/agent-messages/shares')).body?.data?.shares ?? []).find((s: Record<string, any>) => s.sharedTabId === id) as Record<string, any> | undefined

describe.skipIf(!process.env.HARNESS_E2E_SERVICES_DIR)('shared tabs across accounts (step 1a), real processes', () => {
  beforeAll(async () => { backend = await startRealBackend([alice, bob, alice1b, bob1b, aliceCore, bobCore, aliceAct, bobAct, carolFiles, bobFiles, aliceGuard, bobGuard, aliceNew, bobNew], (l) => times.push(l)) }, 180_000)
  afterAll(async () => {
    console.log('timings', times.join(' | '))
    if (process.env.SHARED_TABS_TIMINGS_FILE) appendFileSync(process.env.SHARED_TABS_TIMINGS_FILE, `${times.join(' | ')}\n`)
    await backend?.stop()
  })

  it('shares a tab, invites, accepts with the owner\'s fingerprint, adds a member\'s harness over the relay, and leaves, stops and shares again', async () => {
    const sides: Side[] = []
    onTestFailed(() => {
      for (const s of sides) console.log(`---- ${s.who.name}'s daemon log (master, core, edge host, gateway)\n${tail(s.d.log(), 250)}`)
      try { console.log(`---- backend log ${backend.logPath}\n${tail(readFileSync(backend.logPath, 'utf8'), 150)}`) } catch { /* gone */ }
    })
    const mark = (label: string, since: number) => times.push(`${label} ${Date.now() - since}ms`)

    // 1. One daemon per account, in the default layout.
    let t = Date.now()
    for (const who of [alice, bob]) {
      const s = await signIn(backend, who)
      sides.push({ who, d: s.daemon, machineId: s.machineId, client: s.client })
    }
    const [A, B] = sides
    mark('sign in both', t)
    for (const s of sides) {
      await until(`${s.who.name}: Agent Messages to connect from the edge host`, () => /\[services\] messages connected/.test(s.d.log()) || null, 60_000, 200)
      expect(s.d.env.HARNESSD_SERVICES, 'the default layout').toBeUndefined()
      expect(s.d.log()).toMatch(/\[harnessd\] service edge started/)
      expect(s.d.log(), 'no process of its own').not.toMatch(/\[harnessd\] service messages started/)
      const ps = await processes(s.d)
      times.push(`${s.who.name} processes: ${ps.join(' || ')}`)
      const lines = s.d.log().split('\n').filter((l) => /service (edge|gateway|messages) started|messages connected|\[harnessd\] core started/.test(l))
      times.push(`${s.who.name} evidence: ${lines.slice(0, 8).join(' || ')}`)
    }

    // 2. Agent Messages on for both accounts, through each daemon to the account.
    t = Date.now()
    for (const s of sides) {
      const on = await settings(s.d, { agentMessages: true })
      expect(on.status, await on.clone().text()).toBe(200)
      const exp = await backend.api(s.who, '/api/experimental-settings')
      expect(exp.body?.data?.features?.agent_messages, JSON.stringify(exp.body)).toBe(true)
      await until(`${s.who.name}: shared tabs to answer`, async () => !(await am(s, { action: 'shares' })).error || null, 30_000, 300)
    }
    mark('agent messages on', t)

    // 3. Alice: a harness in a desk tab, the tab shared, Bob invited.
    const a1 = await create(A, 'alice-lead')
    const desk = await backend.api(alice, '/api/desk/ops', 'POST', { ops: [
      { op: 'tab.create', id: 'app', name: 'app' }, { op: 'pane.add', tabId: 'app', machineId: A.machineId, agentId: a1.id }] })
    expect(desk.status, JSON.stringify(desk.body)).toBe(200)
    const dir = await backend.api(alice, '/api/agent-messages')
    expect(dir.body.data.tabs.find((tab: Record<string, any>) => tab.id === 'app')?.panes).toEqual([{ machineId: A.machineId, agentId: a1.id }])
    t = Date.now()
    const shared = await am(A, { action: 'share_tab', tabId: 'app', name: 'app' })
    expect(shared.error, JSON.stringify(shared)).toBeUndefined()
    const sharedTabId = String(shared.sharedTabId)
    expect(sharedTabId).toMatch(/^[a-f0-9]{24}$/)
    mark('share_tab', t)
    const first = await rosterOf(A, sharedTabId)
    expect(harnessKeys(first)).toEqual([`${A.machineId}/${a1.id}`])
    t = Date.now()
    const invited = await am(A, { action: 'share_invite', sharedTabId, emails: [bob.email], days: 7 })
    expect(invited, JSON.stringify(invited)).toMatchObject({ invited: [bob.email], refused: [] })
    mark('share_invite', t)

    // 4. Bob: the invitation, accepted, with the fingerprint of Alice's machine key.
    const invitation = await until('bob to see the invitation', async () =>
      (await shares(B)).invites.find((i) => i.sharedTabId === sharedTabId) ?? null, 20_000, 300)
    expect(invitation.ownerEmail).toBe(alice.email)
    t = Date.now()
    const accepted = await am(B, { action: 'share_accept', inviteId: invitation.id })
    expect(accepted.error, JSON.stringify(accepted)).toBeUndefined()
    mark('share_accept', t)
    const ownerBlob = await storedShare(alice, sharedTabId)
    const ownerRoster = parseRoster(String(ownerBlob?.roster?.body))
    expect(ownerRoster?.owner.machineId).toBe(A.machineId)
    const ownerFp = fingerprint(b64d(ownerRoster!.owner.machinePublicKey))
    expect(accepted).toEqual({ sharedTabId, fingerprint: ownerFp })
    times.push(`fingerprint ${ownerFp}`)

    // 5. Bob's harness, asked of Alice's computer over the relay; twice at once, applied once.
    const b1 = await create(B, 'bob-api')
    const harness = { machineId: B.machineId, agentId: b1.id, name: 'bob-api', engine: 'claude' }
    t = Date.now()
    const [add1, add2] = await Promise.all([am(B, { action: 'share_add', sharedTabId, harness }), am(B, { action: 'share_add', sharedTabId, harness })])
    expect(add1, JSON.stringify(add1)).toEqual({ queued: true })
    expect(add2, JSON.stringify(add2)).toEqual({ queued: true })
    const want = [`${A.machineId}/${a1.id}`, `${B.machineId}/${b1.id}`].sort()
    const converged = await until('both daemons to hold the same roster with both harnesses', async () => {
      const [ra, rb] = [await rosterOf(A, sharedTabId), await rosterOf(B, sharedTabId)]
      return ra && rb && ra.version === rb.version && JSON.stringify(harnessKeys(ra)) === JSON.stringify(want)
        && JSON.stringify(harnessKeys(rb)) === JSON.stringify(want) ? { ra, rb } : null
    }, 90_000, 300)
    mark('share_add converged', t)
    times.push(`roster v${converged.ra.version} members ${converged.ra.members.map((m) => m.email).join(',')}`)
    expect(converged.ra.members.map((m) => m.email)).toEqual([bob.email])
    expect(converged.rb.members).toEqual(converged.ra.members)
    expect(converged.ra.harnesses.filter((h) => h.agentId === b1.id)).toHaveLength(1)
    expect((await shares(B)).pending).toEqual([])

    // 6a. The backend holds the roster as an opaque signed blob, the same one for the member.
    const memberBlob = await storedShare(bob, sharedTabId)
    expect(typeof memberBlob?.roster?.body).toBe('string')
    expect(typeof memberBlob?.roster?.signature).toBe('string')
    expect(parseRoster(memberBlob!.roster.body)?.version).toBe(converged.ra.version)
    expect(memberBlob!.version).toBe(converged.ra.version)

    // 6b. The same harness added again changes nothing.
    const again = await am(B, { action: 'share_add', sharedTabId, harness })
    expect(again).toEqual({ queued: true })
    await new Promise((settle) => setTimeout(settle, 4_000))
    for (const s of sides) {
      const r = await rosterOf(s, sharedTabId)
      expect(r?.version, `${s.who.name}'s roster after a second add`).toBe(converged.ra.version)
      expect(r!.harnesses.filter((h) => h.agentId === b1.id)).toHaveLength(1)
    }

    // 6c. Bob leaves: Alice's next roster has neither him nor his harness, and Bob holds none.
    t = Date.now()
    expect(await am(B, { action: 'share_leave', sharedTabId })).toEqual({ ok: true })
    expect(await rosterOf(B, sharedTabId)).toBeNull()
    const afterLeave = await until('alice\'s roster to drop bob and his harness', async () => {
      const r = await rosterOf(A, sharedTabId)
      return r && r.version > converged.ra.version && JSON.stringify(harnessKeys(r)) === JSON.stringify([`${A.machineId}/${a1.id}`])
        && r.members.length === 0 ? r : null
    }, 60_000, 300)
    mark('share_leave reflected', t)
    times.push(`after leave v${afterLeave.version}`)

    // 6d. Stop, then share again: the version only grows.
    t = Date.now()
    expect(await am(A, { action: 'share_stop', sharedTabId })).toEqual({ ok: true })
    expect(await rosterOf(A, sharedTabId)).toBeNull()
    const again2 = await am(A, { action: 'share_tab', tabId: 'app', name: 'app' })
    expect(again2.error, JSON.stringify(again2)).toBeUndefined()
    const reshared = await rosterOf(A, String(again2.sharedTabId))
    expect(reshared, 'a roster held for the tab shared again').not.toBeNull()
    expect(reshared!.version).toBeGreaterThan(afterLeave.version)
    expect(reshared!.members).toEqual([])
    mark('stop + share again', t)
    times.push(`shared again ${again2.sharedTabId === sharedTabId ? 'same id' : 'new id'} v${reshared!.version}`)

    // Where it ran: killing Alice's edge host cuts Agent Messages' link to the core, with the edge's other services.
    const edge = A.d.servicePids('edge').at(-1)
    expect(edge, 'an edge host process').toBeDefined()
    const from = A.d.log().length
    process.kill(edge!, 'SIGKILL')
    await until('messages to disconnect with the edge host', () => /\[services\] messages disconnected/.test(A.d.log().slice(from)) || null, 20_000, 100)
    const cut = A.d.log().slice(from).split('\n').filter((l) => /\[services\] \w+ disconnected|service edge (started|exited|stopped)/.test(l))
    times.push(`edge ${edge} killed: ${cut.slice(0, 16).join(' || ')}`)
    expect(cut.some((l) => /\[services\] workspaces disconnected/.test(l)), 'the edge host\'s other services went with it').toBe(true)
    await until('messages to connect again from a new edge host', () => /\[services\] messages connected/.test(A.d.log().slice(from)) || null, 30_000, 200)
    // Step 1b's tests run beside each other after this one: these daemons have nothing more to do.
    for (const s of sides) await s.d.close()
  }, 420_000)

  // The two 1b runs share nothing but the backend, and each waits out a member's five-minute hold (step 4): side by side,
  // the file takes one hold's time instead of two.
  it.concurrent('step 1b: the pin reaches a second computer, messages cross accounts both ways and wait for a computer that is off, observation ends with membership, and the tab\'s tasks come from gh', async ({ expect, onTestFailed }) => {
    const sides: Side[] = []
    onTestFailed(() => failureLogs('1b', sides))
    const mark = (label: string, since: number) => times.push(`1b ${label} ${Date.now() - since}ms`)
    const { A, B, lead, api, sharedTabId } = await sharedPair(alice1b, bob1b, '1b', sides)
    expect(A.d.env.HARNESSD_SERVICES, 'the default layout').toBeUndefined()

    // 1. Bob's second computer takes the pin from his first (A2), and adds a harness of its own.
    let t = Date.now()
    const two = await signIn(backend, bob1b, { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' })
    const B2: Side = { who: bob1b, d: two.daemon, machineId: two.machineId, client: two.client }
    sides.push(B2)
    const held = await rosterOf(A, sharedTabId)
    const taken = await until('bob\'s second computer to hold the roster, pinned from his first', async () => {
      const r = await rosterOf(B2, sharedTabId)
      return r && r.version >= held!.version ? r : null
    }, 90_000, 500)
    expect(taken.owner.machinePublicKey).toBe(held!.owner.machinePublicKey)
    mark('second computer pinned', t)
    const web = await create(B2, 'bob-web')
    t = Date.now()
    expect(await am(B2, { action: 'share_add', sharedTabId, harness: { machineId: B2.machineId, agentId: web.id, name: 'web', engine: 'claude' } })).toEqual({ queued: true })
    const three = [`${A.machineId}/${lead.id}`, `${B.machineId}/${api.id}`, `${B2.machineId}/${web.id}`].sort()
    await until('all three computers to hold the roster with the second computer\'s harness', async () => {
      const rs = await Promise.all([A, B, B2].map((s) => rosterOf(s, sharedTabId)))
      return rs.every((r) => r && r.version === rs[0]!.version && JSON.stringify(harnessKeys(r)) === JSON.stringify(three)) || null
    }, 90_000, 500)
    mark('second computer added web', t)

    // 2. `harness send` from a real pane, both ways: each reaches the other's conversation under a header naming the
    // sender's account, and the sender sees it delivered.
    const leadName = (await rosterOf(B, sharedTabId))!.harnesses.find((h) => h.agentId === lead.id)!.name
    t = Date.now()
    const there = await sendFrom(A, lead, 'bob/api', 'Which port does the checkout service listen on?')
    expect(there.error, JSON.stringify(there)).toBeUndefined()
    await delivered(A, String(there.id))
    const heard = await until('the message in bob\'s api conversation', () => prompts(B, api).find((p) => p.includes(`[${there.id} from `)) ?? null, 30_000, 300)
    expect(heard).toMatch(new RegExp(`\\[${there.id} from [^\\]]* · alice's account · Claude Code · [^\\]]+\\]`))
    expect(heard).toContain('Which port does the checkout service listen on?')
    mark('alice → bob/api delivered', t)
    t = Date.now()
    const back = await sendFrom(B, api, `alice/${leadName}`, 'Port 8443, behind the gateway.')
    expect(back.error, JSON.stringify(back)).toBeUndefined()
    await delivered(B, String(back.id))
    const answer = await until('the answer in alice\'s lead conversation', () => prompts(A, lead).find((p) => p.includes(`[${back.id} from `)) ?? null, 30_000, 300)
    expect(answer).toMatch(new RegExp(`\\[${back.id} from [^\\]]* · bob's account · Claude Code · [^\\]]+\\]`))
    mark('bob → alice delivered', t)
    // 1c: Alice's lead works on a turn; Bob's window hears it working (Bob's api is in the roster, so his computer is in
    // the tab for Alice's daemon to tell), and `share_who` gives the harness's project. The delivered message's own turn
    // is shorter than the 5 s tick that tells the tab, so the turn is a longer one (the fake engine's `!work`).
    t = Date.now()
    const sinceBack = B.client.frames.length
    A.client.send('message', { agentId: lead.id, content: '!work 12', requestId: randomUUID() })
    const working = await B.client.waitFor((f) => f.type === 'shared_activity' && f.payload?.agentId === lead.id && f.payload?.state === 'working',
      20_000, 'Alice\'s harness working, seen by Bob', sinceBack)
    expect(working.payload).toMatchObject({ sharedTabId, machineId: A.machineId, agentId: lead.id, state: 'working' })
    expect(working.payload?.validForMs).toBeGreaterThan(0)
    mark('shared_activity working', t)
    const who = await am(B, { action: 'share_who', sharedTabId })
    expect(who.error, JSON.stringify(who)).toBeUndefined()
    expect(who.harnesses.find((h: Record<string, any>) => h.machineId === A.machineId && h.agentId === lead.id), JSON.stringify(who))
      .toMatchObject({ project: '1b-lead' })

    // 3. Bob's computer off: the message waits in Alice's outbox; Bob's computer back: delivered, once.
    t = Date.now()
    await B.d.stop()
    const waiting = await sendFrom(A, lead, 'bob/api', 'Ping while your computer is off.')
    expect(waiting.error, JSON.stringify(waiting)).toBeUndefined()
    const queued = await until('the message to wait for bob\'s computer', async () => {
      const s = await statusOf(A, String(waiting.id))
      return s?.state === 'queued' && /away/.test(String(s.reason)) ? s : null
    }, 40_000, 500)
    times.push(`1b waiting: ${queued.reason}`)
    expect(await statusOf(A, String(waiting.id))).toMatchObject({ state: 'queued' })
    await B.d.start()
    await connectedAgain(B)
    await delivered(A, String(waiting.id), 120_000)
    mark('outbox delivered after restart', t)
    // Long enough for another round of the outbox and the status asks: still one copy.
    await new Promise((settle) => setTimeout(settle, 12_000))
    expect(prompts(B, api).filter((p) => p.includes(`[${waiting.id} from `)), 'delivered exactly once').toHaveLength(1)
    expect((await am(B, { action: 'history' })).messages.filter((m: { id: string }) => m.id === waiting.id)).toHaveLength(1)

    // 7. The tab's tasks with a stub gh first on Alice's PATH; with a gh not signed in on the second computer's.
    const calls = join(A.d.root, 'gh-calls.log')
    writeFileSync(join(A.d.root, 'bin', 'gh'), cannedGh(sharedTabId, calls), { mode: 0o755 })
    const tasks = await am(A, { action: 'share_tasks', sharedTabId })
    expect(tasks.error, JSON.stringify(tasks)).toBeUndefined()
    expect(tasks.rows).toEqual([{ repo: 'acme/shop', issue: 7, title: 'Fix the checkout total', url: 'https://github.com/acme/shop/issues/7', state: 'open',
      assignee: { account: 'bob', harness: 'api' }, pr: { number: 9, url: 'https://github.com/acme/shop/pull/9', state: 'Open', ci: 'passing', autoMerge: false, mergeState: 'CLEAN', mergedAt: '' }, updatedAt: '2026-10-15T10:00:00Z' }])
    expect(tasks.truncated).toBe(false)
    expect(readFileSync(calls, 'utf8').trim().split('\n').sort()).toEqual([
      'pr view https://github.com/acme/shop/pull/9 --json statusCheckRollup,state,isDraft,mergedAt,autoMergeRequest,mergeStateStatus',
      `search issues harness-tab:${sharedTabId} --match body --limit 100 --json number,title,state,url,repository,body,updatedAt`,
      `search prs harness-tab:${sharedTabId} --match body --limit 100 --json number,state,url,repository,body,isDraft`,
    ])
    // The second computer's gh is not signed in, as gh's own search says it. Not "no gh at all": after PATH, the daemon
    // also looks in Homebrew's folders, ~/.local/bin and the login shell's PATH (ghPath() in lib/gitOnPath.ts), where a
    // developer's Mac or a CI runner has a real one, which would read whatever login that computer has.
    writeFileSync(join(B2.d.root, 'bin', 'gh'), "#!/bin/sh\necho 'To get started with GitHub CLI, please run:  gh auth login' >&2\nexit 4\n", { mode: 0o755 })
    expect(await am(B2, { action: 'share_tasks', sharedTabId })).toMatchObject({ error: 'GH_SIGNED_OUT' })

    // 5. Observation: Alice's harness is shared read-only with Bob; Bob's terminal stream from it, and no input.
    t = Date.now()
    const grant = await until('bob\'s listing to show alice\'s harness', async () => (await listing(B)).find((g) => g.agentId === lead.id) ?? null, 60_000, 500)
    mark('observer grant listed', t)
    const watch = await LocalClient.connect(B.d, { tcp: true, machineId: A.machineId, shareId: grant.id })
    expect(watch.frames.find((f) => f.type === 'connected')?.payload?.readOnly).toBe(true)
    const requestId = randomUUID()
    const ready = watch.next((f) => f.type === 'terminal_ready' && f.payload?.requestId === requestId, 30_000, 'terminal_ready')
    watch.send('terminal_open', { requestId, protocolVersion: 3, agentId: lead.id, cols: 120, rows: 40 })
    expect((await ready).payload?.readOnly).toBe(true)
    await watch.waitForBinary(() => true, 30_000, 'the terminal\'s first frame')
    expect((await watch.request('message', { agentId: lead.id, content: 'typed by an observer' })).error).toBe('VIEW_ONLY')

    // 4 (and 5's end). The second computer off, a message to its harness waits; Bob removed from the tab: his view of
    // Alice's harness closes at once, his listing drops it, and the message fails NOT_IN_TAB after the hold.
    await B2.d.stop()
    const stranded = await sendFrom(A, lead, 'bob/web', 'Still there?')
    expect(stranded.error, JSON.stringify(stranded)).toBeUndefined()
    await until('the message to wait for the second computer', async () => {
      const s = await statusOf(A, String(stranded.id))
      return s?.state === 'queued' && /away/.test(String(s.reason)) || null
    }, 40_000, 500)
    const roster = await rosterOf(A, sharedTabId)
    const bobId = roster!.members.find((m) => m.email === bob1b.email)!.accountId
    const removed = Date.now()
    expect(await am(A, { action: 'share_remove_member', sharedTabId, accountId: bobId })).toEqual({ ok: true })
    await until('bob\'s view of alice\'s harness to close', () => watch.closed || null, 5_000, 50)
    // 1c: the notice that Bob was removed is kept on disk: it is listed, survives his messages process restarting, and is
    // gone once dismissed.
    const removedNotice = await until('bob\'s removed notice', async () =>
      ((await shares(B)).notices as Array<Record<string, any>>).find((n) => n.kind === 'removed' && n.sharedTabId === sharedTabId) ?? null, 30_000, 300)
    expect(typeof removedNotice.id).toBe('string')
    const edgeB = B.d.servicePids('edge').at(-1)
    expect(edgeB, 'an edge host process').toBeDefined()
    const fromB = B.d.log().length
    process.kill(edgeB!, 'SIGKILL')
    await until('bob\'s messages to disconnect with the edge host', () => /\[services\] messages disconnected/.test(B.d.log().slice(fromB)) || null, 20_000, 100)
    await until('bob\'s messages to connect again', () => /\[services\] messages connected/.test(B.d.log().slice(fromB)) || null, 30_000, 200)
    const kept = await until('the removed notice after the restart', async () =>
      ((await shares(B)).notices as Array<Record<string, any>>).find((n) => n.id === removedNotice.id) ?? null, 30_000, 300)
    expect(kept.kind).toBe('removed')
    expect(await am(B, { action: 'share_notice_dismiss', id: removedNotice.id })).toEqual({ ok: true })
    expect(((await shares(B)).notices as Array<Record<string, any>>).some((n) => n.id === removedNotice.id), 'dismissed').toBe(false)
    times.push(`1b observer closed ${watch.closeCode} after ${Date.now() - removed}ms`)
    expect(watch.closeCode).toBe(4403)
    await until('bob\'s listing to drop alice\'s harness', async () => !(await listing(B)).some((g) => g.agentId === lead.id) || null, 15_000, 300)
    times.push(`1b listing dropped after ${Date.now() - removed}ms`)
    await holdThenNotInTab(A, String(stranded.id), removed, '1b')
  }, 1_200_000)

  // Tab Activity (docs/plans/2026-10-16-tab-activity.md, Task A5): tasks in every tab, no leader in any
  // (docs/plans/2026-12-11-remove-tab-leader-design.md), and a summary of what a harness does, on the real layout.
  // core/main.ts is outside unit coverage, so this is the one proof a real daemon's core produces the summary.
  it.concurrent('tab activity: notes with no leader in an unshared tab, its tasks kept through sharing, a member\'s roster naming no leader, and a working harness\'s summary', async ({ expect, onTestFailed }) => {
    const sides: Side[] = []
    onTestFailed(() => failureLogs('activity', sides))
    const mark = (label: string, since: number) => times.push(`activity ${label} ${Date.now() - since}ms`)
    let t = Date.now()
    for (const who of [aliceAct, bobAct]) {
      const s = await signIn(backend, who, { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' })
      sides.push({ who, d: s.daemon, machineId: s.machineId, client: s.client })
    }
    const [A, B] = sides
    mark('sign in both', t)
    for (const s of sides) {
      const on = await settings(s.d, { agentMessages: true })
      expect(on.status, await on.clone().text()).toBe(200)
      await until(`${s.who.name}: shared tabs to answer`, async () => !(await am(s, { action: 'shares' })).error || null, 30_000, 300)
    }
    // Each daemon's gh answers for whatever tab key it is asked for, as a task of that tab, and notes its calls.
    const calls = { A: join(A.d.root, 'gh-calls.log'), B: join(B.d.root, 'gh-calls.log') }
    writeFileSync(join(A.d.root, 'bin', 'gh'), keyedGh(calls.A), { mode: 0o755 })
    writeFileSync(join(B.d.root, 'bin', 'gh'), keyedGh(calls.B), { mode: 0o755 })

    // 1. Two harnesses of Alice's in an unshared tab, one of them named to lead it by an older Desktop: neither note names
    // a leader, and the backend serves none.
    const lead = await create(A, 'activity-lead')
    const worker = await create(A, 'activity-worker')
    const desk = await backend.api(aliceAct, '/api/desk/ops', 'POST', { ops: [
      { op: 'tab.create', id: 'app', name: 'app' },
      { op: 'pane.add', tabId: 'app', machineId: A.machineId, agentId: lead.id },
      { op: 'pane.add', tabId: 'app', machineId: A.machineId, agentId: worker.id }] })
    expect(desk.status, JSON.stringify(desk.body)).toBe(200)
    // An older Desktop names lead to lead the tab: the backend answers 200 and keeps none, so the checks below can fail.
    const named = await backend.api(aliceAct, '/api/agent-messages/tabs/app', 'PATCH', { leader: { machineId: A.machineId, agentId: lead.id } })
    expect(named.status, JSON.stringify(named.body)).toBe(200)
    t = Date.now()
    const noteOf = async (s: Side, agent: Record<string, any>, includes: string) => until(`${agent.id}'s note to say ${includes.slice(0, 40)}`, async () => {
      const r = await am(s, { action: 'send', pane: agent.tmuxPane })
      return !r.error && String(r.roster).includes(includes) ? r : null
    }, 30_000, 500)
    // Both notes carry the marker, with the key the tab would be shared under and this account's concrete label.
    const leadNote = await noteOf(A, lead, 'assignee:alice/<harness>')
    const workerNote = await noteOf(A, worker, 'assignee:alice/<harness>')
    const key = /harness-tab:([a-f0-9]{24})/.exec(String(leadNote.roster))?.[1]
    expect(key, String(leadNote.roster)).toBeDefined()
    for (const n of [leadNote, workerNote]) {
      expect(String(n.roster)).not.toContain('You lead this tab.')
      expect(String(n.roster)).not.toContain(' leads this tab.')
    }
    const app = (await backend.api(aliceAct, '/api/agent-messages')).body.data.tabs.find((tab: Record<string, any>) => tab.id === 'app')
    expect(app, 'the backend lists the tab').toBeDefined()
    expect(app).not.toHaveProperty('leader')
    mark('notes', t)

    // 2. A task made before sharing is the tab's: listed by tab id, then again after sharing, for the owner and the member.
    const before = await am(A, { action: 'share_tasks', tabId: 'app' })
    expect(before.error, JSON.stringify(before)).toBeUndefined()
    expect(before.rows).toHaveLength(1)
    expect(before.rows[0]).toMatchObject({ repo: 'acme/shop', issue: 7, title: 'Fix the checkout total', assignee: { account: 'alice', harness: 'lead' } })
    expect(readFileSync(calls.A, 'utf8')).toContain(`search issues harness-tab:${key} `)
    t = Date.now()
    const shared = await am(A, { action: 'share_tab', tabId: 'app', name: 'app' })
    expect(shared.error, JSON.stringify(shared)).toBeUndefined()
    const sharedTabId = String(shared.sharedTabId)
    expect(sharedTabId, 'the key a tab is shared under is the one its tasks already carried').toBe(key)
    const sinceInvite = B.client.frames.length
    expect(await am(A, { action: 'share_invite', sharedTabId, emails: [bobAct.email], days: 7 })).toMatchObject({ invited: [bobAct.email] })
    await B.client.waitFor((f) => f.type === 'shared_tabs_changed', 15_000, 'shared_tabs_changed after an invitation', sinceInvite)
    const invitation = await until('the invitation', async () => (await shares(B)).invites.find((i) => i.sharedTabId === sharedTabId) ?? null, 20_000, 300)
    expect((await am(B, { action: 'share_accept', inviteId: invitation.id })).error).toBeUndefined()
    const api = await create(B, 'activity-api')
    expect(await am(B, { action: 'share_add', sharedTabId, harness: { machineId: B.machineId, agentId: api.id, name: 'api', engine: 'claude' } })).toEqual({ queued: true })
    const want = [`${A.machineId}/${lead.id}`, `${A.machineId}/${worker.id}`, `${B.machineId}/${api.id}`].sort()
    await until('both daemons to hold the roster with all three harnesses', async () => {
      const [ra, rb] = [await rosterOf(A, sharedTabId), await rosterOf(B, sharedTabId)]
      return ra && rb && ra.version === rb.version && JSON.stringify(harnessKeys(ra)) === JSON.stringify(want) && JSON.stringify(harnessKeys(rb)) === JSON.stringify(want) || null
    }, 90_000, 300)
    mark('shared, invited, member added', t)
    const after = await am(A, { action: 'share_tasks', sharedTabId })
    expect(after.error, JSON.stringify(after)).toBeUndefined()
    expect(after.rows, 'the same task after sharing').toEqual(before.rows)
    const bobs = await am(B, { action: 'share_tasks', sharedTabId })
    expect(bobs.error, JSON.stringify(bobs)).toBeUndefined()
    expect(bobs.rows, 'the member lists the same task').toEqual(before.rows)
    expect(readFileSync(calls.B, 'utf8')).toContain(`search issues harness-tab:${sharedTabId} `)

    // 3. The member's roster names no leader, though an older Desktop named one: written null, for a member's older
    // release that still parses one.
    expect((await rosterOf(B, sharedTabId))?.leader).toBeNull()

    // 4. Alice's lead works on a turn: Bob's window hears it working with a summary of the prompt, and so does `tab_activity`.
    t = Date.now()
    const sinceWork = B.client.frames.length
    A.client.send('message', { agentId: lead.id, content: '!work 12 refactor the parser', requestId: randomUUID() })
    const seen = await B.client.waitFor((f) => f.type === 'shared_activity' && f.payload?.agentId === lead.id && f.payload?.state === 'working' && typeof f.payload?.summary === 'string',
      40_000, 'Alice\'s working harness with a summary, seen by Bob', sinceWork)
    expect(seen.payload).toMatchObject({ sharedTabId, machineId: A.machineId, agentId: lead.id, state: 'working' })
    expect(String(seen.payload?.summary)).toContain('refactor the parser')
    expect(String(seen.payload?.summary).length).toBeLessThanOrEqual(120)
    mark('summary reached the member\'s window', t)
    const own = await until('tab_activity to give the working harness its summary', async () => {
      const r = await am(A, { action: 'tab_activity', tabId: 'app' })
      const row = (r.harnesses as Array<Record<string, any>> | undefined)?.find((h) => h.agentId === lead.id)
      return row?.state === 'working' && row.summary ? r : null
    }, 20_000, 500)
    expect(String(own.harnesses.find((h: Record<string, any>) => h.agentId === lead.id).summary)).toContain('refactor the parser')
    expect(own.harnesses.map((h: Record<string, any>) => h.agentId).sort()).toEqual([lead.id, worker.id, api.id].sort())
    const theirs = await am(B, { action: 'tab_activity', tabId: sharedTabId })
    expect(theirs.error, JSON.stringify(theirs)).toBeUndefined()
    expect(String(theirs.harnesses.find((h: Record<string, any>) => h.agentId === lead.id)?.summary ?? ''), 'the member\'s own tab_activity').toContain('refactor the parser')
  }, 420_000)

  it.concurrent('step 1b in the core\'s process (HARNESSD_SERVICES=none): messages cross accounts both ways, and a removed member\'s waits fail NOT_IN_TAB', async ({ expect, onTestFailed }) => {
    const sides: Side[] = []
    onTestFailed(() => failureLogs('in-core', sides))
    const none = { HARNESSD_SERVICES: 'none' }
    const { A, B, lead, api, sharedTabId } = await sharedPair(aliceCore, bobCore, 'in-core', sides, { owner: none, member: none })
    for (const s of sides) {
      expect(s.d.env.HARNESSD_SERVICES).toBe('none')
      expect(s.d.log(), 'no edge host: every service in the core').not.toMatch(/\[harnessd\] service edge started/)
    }
    // 2. Both ways, heard through the core's own wiring of tab frames.
    const leadName = (await rosterOf(B, sharedTabId))!.harnesses.find((h) => h.agentId === lead.id)!.name
    const there = await sendFrom(A, lead, 'bob/api', 'In-core: which port?')
    expect(there.error, JSON.stringify(there)).toBeUndefined()
    await delivered(A, String(there.id))
    expect(await until('the message in bob\'s api conversation', () => prompts(B, api).find((p) => p.includes(`[${there.id} from `)) ?? null, 30_000, 300))
      .toMatch(new RegExp(`\\[${there.id} from [^\\]]* · alice's account · Claude Code · [^\\]]+\\]`))
    const back = await sendFrom(B, api, `alice/${leadName}`, 'In-core: 8443.')
    expect(back.error, JSON.stringify(back)).toBeUndefined()
    await delivered(B, String(back.id))
    expect(await until('the answer in alice\'s lead conversation', () => prompts(A, lead).find((p) => p.includes(`[${back.id} from `)) ?? null, 30_000, 300))
      .toMatch(new RegExp(`\\[${back.id} from [^\\]]* · bob's account · Claude Code · [^\\]]+\\]`))
    // 4. Bob's computer off, a message waits; Bob removed: it fails NOT_IN_TAB after the hold.
    await B.d.stop()
    const stranded = await sendFrom(A, lead, 'bob/api', 'In-core: still there?')
    expect(stranded.error, JSON.stringify(stranded)).toBeUndefined()
    await until('the message to wait for bob\'s computer', async () => {
      const s = await statusOf(A, String(stranded.id))
      return s?.state === 'queued' && /away/.test(String(s.reason)) || null
    }, 40_000, 500)
    const bobId = (await rosterOf(A, sharedTabId))!.members.find((m) => m.email === bobCore.email)!.accountId
    const removed = Date.now()
    expect(await am(A, { action: 'share_remove_member', sharedTabId, accountId: bobId })).toEqual({ ok: true })
    await holdThenNotInTab(A, String(stranded.id), removed, 'in-core')
  }, 1_200_000)

  // `harness send --file` (docs/plans/2026-12-09-send-file-design.md, call 6): a file to another account's harness goes
  // through the shared tab's relay, one to the member's own second computer over his account's relay; each arrives
  // byte-identical on the recipient's machine and its message ends with the line naming it.
  it.concurrent('send --file: a file crosses accounts through the shared tab, and reaches the member\'s second computer over his own relay', async ({ expect, onTestFailed }) => {
    const sides: Side[] = []
    onTestFailed(() => failureLogs('files', sides))
    const mark = (label: string, since: number) => times.push(`files ${label} ${Date.now() - since}ms`)
    const { A, B, lead, api, sharedTabId } = await sharedPair(carolFiles, bobFiles, 'files', sides)
    const two = await signIn(backend, bobFiles, { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' })
    const B2: Side = { who: bobFiles, d: two.daemon, machineId: two.machineId, client: two.client }
    sides.push(B2)
    await until('bob\'s second computer to hold the roster', async () => await rosterOf(B2, sharedTabId) ?? null, 90_000, 500)
    const web = await create(B2, 'files-web')
    expect(await am(B2, { action: 'share_add', sharedTabId, harness: { machineId: B2.machineId, agentId: web.id, name: 'web', engine: 'claude' } })).toEqual({ queued: true })
    const three = [`${A.machineId}/${lead.id}`, `${B.machineId}/${api.id}`, `${B2.machineId}/${web.id}`].sort()
    await until('all three computers to hold the roster with web', async () => {
      const rs = await Promise.all([A, B, B2].map((s) => rosterOf(s, sharedTabId)))
      return rs.every((r) => r && r.version === rs[0]!.version && JSON.stringify(harnessKeys(r)) === JSON.stringify(three)) || null
    }, 90_000, 500)

    let t = Date.now()
    await sendFileTo(A, lead, B, api, 'bob/api', 'tab')
    mark('carol → bob/api, through the tab', t)
    // Bob's own harness is listed under its own name, not the one it was added to the tab with: read from api's roster, by
    // its project.
    const webName = await until('api\'s roster to name web', async () => {
      const answer = await am(B, { action: 'send', pane: api.tmuxPane })
      const listed = /^ {2}(\S.*?) {2,}.* · files-web$/m.exec(String(answer.roster ?? ''))?.[1]
      if (listed) return listed
      // Thrown, so a timeout says what the roster named instead.
      throw new Error(JSON.stringify(answer))
    }, 60_000, 1_000)
    t = Date.now()
    await sendFileTo(B, api, B2, web, webName, 'relay')
    mark('bob/api → web, over bob\'s relay', t)
  }, 900_000)

  // Ken (2026-12-11, docs/plans/2026-12-11-remove-tab-leader-plan.md Task 13): another account's harness shared with this
  // one under Can control and placed in one of its tabs is in no note or list, and no send, show or keys go to or from
  // it; only the person types into it. Today's behavior, held now that any harness of an account presses keys.
  it.concurrent('a harness shared in from another account and placed in a tab here stays invisible both ways', async ({ expect, onTestFailed }) => {
    const sides: Side[] = []
    onTestFailed(() => failureLogs('guard', sides))
    for (const who of [aliceGuard, bobGuard]) {
      const s = await signIn(backend, who, { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' })
      sides.push({ who, d: s.daemon, machineId: s.machineId, client: s.client })
    }
    const [A, B] = sides
    for (const s of sides) {
      const on = await settings(s.d, { agentMessages: true })
      expect(on.status, await on.clone().text()).toBe(200)
      await until(`${s.who.name}: shared tabs to answer`, async () => !(await am(s, { action: 'shares' })).error || null, 30_000, 300)
    }
    const nameOf = (agent: Record<string, any>, title: string) => `${title}-${String(agent.id).slice(0, 4)}`
    // Bob's own tabs: `api` with theirs, the harness he shares, and a helper; `docs` with a writer, so `harness send` alone
    // lists and counts the account's harnesses beyond its tabmates.
    const theirs = await create(B, 'guard-theirs', 'theirs')
    const helper = await create(B, 'guard-helper', 'helper')
    const writer = await create(B, 'guard-writer', 'writer')
    const bobDesk = await backend.api(bobGuard, '/api/desk/ops', 'POST', { ops: [
      { op: 'tab.create', id: 'api', name: 'api' },
      { op: 'pane.add', tabId: 'api', machineId: B.machineId, agentId: theirs.id },
      { op: 'pane.add', tabId: 'api', machineId: B.machineId, agentId: helper.id },
      { op: 'tab.create', id: 'docs', name: 'docs' },
      { op: 'pane.add', tabId: 'docs', machineId: B.machineId, agentId: writer.id }] })
    expect(bobDesk.status, JSON.stringify(bobDesk.body)).toBe(200)
    // Shared with Alice under Can control, as shareWrite.e2e.ts shares one: her computer lists it.
    const invited = await B.client.request('harness_share_invite', { agentId: theirs.id, emails: [aliceGuard.email], days: 7, permission: 'write' })
    expect(invited.shares?.[0]?.pending, JSON.stringify(invited)).toBeFalsy()
    await until('alice\'s computer to list bob\'s harness', async () => (await listing(A)).some((g) => g.agentId === theirs.id) || null, 30_000, 300)

    // Alice's tab `app`: her lead, then Bob's harness placed by the desk as Desktop places one, then her mate; and a tab
    // `web` with another of hers. A list that names that one was made from a directory read after Bob's was placed.
    const lead = await create(A, 'guard-lead', 'lead')
    const mate = await create(A, 'guard-mate', 'mate')
    const other = await create(A, 'guard-other', 'other')
    const deskOps = async (ops: Array<Record<string, unknown>>) => {
      const answer = await backend.api(aliceGuard, '/api/desk/ops', 'POST', { ops })
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    }
    await deskOps([{ op: 'tab.create', id: 'app', name: 'app' }, { op: 'pane.add', tabId: 'app', machineId: A.machineId, agentId: lead.id }])
    await deskOps([{ op: 'pane.add', tabId: 'app', machineId: B.machineId, agentId: theirs.id }])
    await deskOps([{ op: 'pane.add', tabId: 'app', machineId: A.machineId, agentId: mate.id },
      { op: 'tab.create', id: 'web', name: 'web' }, { op: 'pane.add', tabId: 'web', machineId: A.machineId, agentId: other.id }])
    const [leadName, mateName, otherName] = [nameOf(lead, 'lead'), nameOf(mate, 'mate'), nameOf(other, 'other')]
    const [theirsName, helperName, writerName] = [nameOf(theirs, 'theirs'), nameOf(helper, 'helper'), nameOf(writer, 'writer')]
    /** `harness send` alone from [agent]'s pane, once it names [last]. */
    const listOf = (s: Side, agent: Record<string, any>, last: string) => until(`${last} in the list`, async () => {
      const answer = await harness(s.d, String(agent.tmuxPane), ['send'])
      if (answer.code === 0 && answer.out.includes(last)) return answer
      // Thrown, so a timeout says what it listed instead.
      throw new Error(JSON.stringify(answer))
    }, 60_000, 1_000)
    const listHead = 'Every harness of your account, by tab \\(yours first\\):'
    // The desk's tabs here were never named by the person (no `named` mark): each is listed as a tab with no name.
    const unnamed = 'a tab with no name'
    const listed = await listOf(A, lead, otherName)
    // Lead's tabmate is its mate alone, one more is counted, and the list names those two: Bob's is neither named nor counted.
    expect(listed.out).toContain(`Teammates in this tab:\n  ${mateName}  Claude Code · `)
    expect(listed.out).toMatch(new RegExp(`\\n  ${mateName}  [^\\n]*\\n1 more in other tabs: `))
    expect(listed.out).toMatch(new RegExp(`${listHead}\\n  ${unnamed} \\(yours\\): ${mateName}\\n  ${unnamed}: ${otherName}\\n(?!  )`))
    for (const word of [theirsName, theirs.id, B.machineId]) expect(listed.out, word).not.toContain(word)

    // Sent to, shown and pressed by its name: refused as a name no harness of the account has, and nothing pressed.
    const composer = async () => (await B.d.capture(theirs.tmuxPane)).split('\n').find((line) => line.includes('❯')) ?? ''
    const empty = /❯\sTry "/
    await until('theirs\'s composer to be empty', async () => empty.test(await composer()) || null, 15_000, 250)
    const unknown = `No harness named "${theirsName}" in your account. harness send lists them.`
    const sent = await harness(A.d, String(lead.tmuxPane), ['send', theirsName, 'Which port?'])
    expect(sent.code, JSON.stringify(sent)).toBe(1)
    expect(sent.err.trim()).toBe(unknown)
    const shown = await harness(A.d, String(lead.tmuxPane), ['show', theirsName])
    expect(shown.code, JSON.stringify(shown)).toBe(1)
    expect(shown.err).toMatch(new RegExp(`^No harness named "${theirsName}"`))
    expect(shown.out).toBe('')
    const pressed = await harness(A.d, String(lead.tmuxPane), ['keys', theirsName, '1'])
    expect(pressed.code, JSON.stringify(pressed)).toBe(1)
    expect(pressed.err.trim()).toBe(unknown)
    expect(await composer()).toMatch(empty)
    expect((await am(B, { action: 'history' })).messages ?? []).toEqual([])
    expect(prompts(B, theirs).some((p) => p.includes('Which port?'))).toBe(false)

    // From it: Bob's harness lists his own harnesses alone, none of Alice's.
    const fromTheirs = await listOf(B, theirs, writerName)
    expect(fromTheirs.out).toMatch(new RegExp(`\\n  ${helperName}  [^\\n]*\\n1 more in other tabs: `))
    expect(fromTheirs.out).toMatch(new RegExp(`${listHead}\\n  ${unnamed} \\(yours\\): ${helperName}\\n  ${unnamed}: ${writerName}\\n(?!  )`))
    for (const word of [leadName, mateName, otherName, lead.id, mate.id, other.id, A.machineId]) expect(fromTheirs.out, word).not.toContain(word)
  }, 420_000)

  // #5656: a tab's panes are the one count on the harnesses an agent starts. The unit seams fake the desk, so this is the
  // one proof that the CLI, the daemon, Agent Messages and the backend agree on which tab a harness opens in: each step
  // reads the desk from the backend, never only what the command printed.
  it.concurrent('harness new opens in the tab it names, and never in a full or shared one', async ({ expect, onTestFailed }) => {
    const sides: Side[] = []
    onTestFailed(() => failureLogs('newtab', sides))
    const { A, lead } = await sharedPair(aliceNew, bobNew, 'newtab', sides)
    const on = await settings(A.d, { agentsStartAgents: true })
    expect(on.status, await on.clone().text()).toBe(200)
    expect(await on.json()).toMatchObject({ agentsStartAgents: true })
    const deskOps = async (ops: Array<Record<string, unknown>>) => {
      const answer = await backend.api(aliceNew, '/api/desk/ops', 'POST', { ops })
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    }
    /** Each tab's agents in order, as the backend gives them to every app. */
    const deskNow = async (): Promise<Record<string, string[]>> => {
      const answer = await backend.api(aliceNew, '/api/desk')
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      return Object.fromEntries(answer.body.data.tabs.map((tab: { id: string; panes: Array<{ agentId: string }> }) => [tab.id, tab.panes.map((p) => p.agentId)]))
    }
    const agents = async () => (await A.client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents
    const started = async (name: string) => {
      const found = (await agents()).filter((a) => a.name === name)
      expect(found, `one harness named ${name}`).toHaveLength(1)
      return found[0]
    }

    const out = await create(A, 'newtab-out', 'out')
    await deskOps([{ op: 'tab.rename', id: 'app', name: 'app', nameIsCustom: true },
      { op: 'tab.create', id: 'solo', name: 'Solo', nameIsCustom: true }, { op: 'pane.add', tabId: 'solo', machineId: A.machineId, agentId: out.id }])
    expect(await deskNow()).toEqual({ app: [lead.id], solo: [out.id] })

    // Named in another case, it opens there and nowhere else. Its frame names no harness that started it: a window would
    // open it beside that one as well.
    const solo = await harness(A.d, String(out.tmuxPane), ['new', 'claude', 'kid', '--name', 'kid', '--tab', 'SOLO', '--', 'hello'])
    expect(solo.code, JSON.stringify(solo)).toBe(0)
    expect(solo.out).toContain('The person sees it in "Solo".')
    const kid = await started('kid')
    expect(kid).toMatchObject({ startedBy: 'agent', parentAgentId: null })
    expect(await deskNow()).toEqual({ app: [lead.id], solo: [out.id, kid.id] })

    // The tab shared with Bob, from a harness outside it: refused, with nothing started and the desk as it was.
    const before = (await agents()).length
    const shared = await harness(A.d, String(out.tmuxPane), ['new', 'claude', 'guest', '--name', 'guest', '--tab', 'app', '--', 'hello'])
    expect(shared.code, JSON.stringify(shared)).toBe(5)
    expect(shared.err).toContain('"app" is shared with another account.')
    expect(shared.err).toContain('Nothing was started.')
    expect(await agents()).toHaveLength(before)
    expect(await deskNow()).toEqual({ app: [lead.id], solo: [out.id, kid.id] })

    // From the lead, which is in that tab already, it opens there.
    const own = await harness(A.d, String(lead.tmuxPane), ['new', 'claude', 'mate', '--name', 'mate', '--tab', 'app', '--', 'hello'])
    expect(own.code, JSON.stringify(own)).toBe(0)
    expect(own.out).toContain('The person sees it in "app".')
    const mate = await started('mate')
    expect(await deskNow()).toEqual({ app: [lead.id, mate.id], solo: [out.id, kid.id] })

    // Full: refused with no tab named, as it would open beside its starter there.
    await deskOps(Array.from({ length: 126 }, (_, i) => ({ op: 'pane.add', tabId: 'solo', machineId: A.machineId, agentId: `made-up-${i}` })))
    const full = await deskNow()
    expect(full.solo).toHaveLength(128)
    const late = await harness(A.d, String(out.tmuxPane), ['new', 'claude', 'late', '--name', 'late', '--', 'hello'])
    expect(late.code, JSON.stringify(late)).toBe(5)
    expect(late.err).toContain('"Solo" is full: a tab holds 128 harnesses. Nothing was started.')
    expect(await agents()).toHaveLength(before + 1)
    expect(await deskNow()).toEqual(full)

    // The daemon's log has one word for each, and nothing that says which tab, harness or account.
    const logged = await until('the four starts in the daemon\'s log', () => {
      const lines = A.d.log().split('\n').filter((l) => l.includes('[agent-start]'))
      return lines.length >= 4 ? lines : null
    }, 15_000, 200)
    times.push(`newtab log: ${logged.join(' || ')}`)
    expect(logged.map((l) => l.slice(l.indexOf('[agent-start]')).trimEnd()))
      .toEqual(['PANE_ADDED', 'TAB_SHARED', 'PANE_ADDED', 'TAB_FULL'].map((word) => `[agent-start] ${word}`))
    for (const line of logged) for (const word of ['Solo', 'app', lead.id, out.id, kid.id, mate.id]) expect(line, word).not.toContain(word)
  }, 420_000)
})

/** messages/service.ts HELD_OUTSIDE_MS: how long a message for a harness no tab carries any more waits before it fails. */
const HOLD_MS = 5 * 60_000

/** Two accounts, one daemon each, Agent Messages on, the owner's lead in a desk tab shared with the member, who accepted
 *  and added a harness named `api`: 1a's steps, as the 1b steps start from them. */
async function sharedPair(owner: Account, member: Account, label: string, sides: Side[],
  env: { owner?: Record<string, string>; member?: Record<string, string> } = {}) {
  let t = Date.now()
  for (const [who, extra] of [[owner, env.owner], [member, env.member]] as const) {
    const s = await signIn(backend, who, { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200', ...extra })
    sides.push({ who, d: s.daemon, machineId: s.machineId, client: s.client })
  }
  const [A, B] = sides
  times.push(`${label} sign in both ${Date.now() - t}ms`)
  for (const s of [A, B]) {
    const on = await settings(s.d, { agentMessages: true })
    expect(on.status, await on.clone().text()).toBe(200)
    await until(`${s.who.name}: shared tabs to answer`, async () => !(await am(s, { action: 'shares' })).error || null, 30_000, 300)
  }
  const lead = await create(A, `${label}-lead`)
  const desk = await backend.api(owner, '/api/desk/ops', 'POST', { ops: [
    { op: 'tab.create', id: 'app', name: 'app' }, { op: 'pane.add', tabId: 'app', machineId: A.machineId, agentId: lead.id }] })
  expect(desk.status, JSON.stringify(desk.body)).toBe(200)
  const shared = await am(A, { action: 'share_tab', tabId: 'app', name: 'app' })
  expect(shared.error, JSON.stringify(shared)).toBeUndefined()
  const sharedTabId = String(shared.sharedTabId)
  // 1c: the member's window hears of the invitation (`shared_tabs_changed`), and the invitation names the tab.
  const sinceInvite = B.client.frames.length
  expect(await am(A, { action: 'share_invite', sharedTabId, emails: [member.email], days: 7 })).toMatchObject({ invited: [member.email] })
  await B.client.waitFor((f) => f.type === 'shared_tabs_changed', 15_000, 'shared_tabs_changed after an invitation', sinceInvite)
  const invitation = await until(`${label}: the invitation`, async () => (await shares(B)).invites.find((i) => i.sharedTabId === sharedTabId) ?? null, 20_000, 300)
  expect(invitation.tabName, 'the invitation names the tab').toBe('app')
  const accepted = await am(B, { action: 'share_accept', inviteId: invitation.id })
  expect(accepted.error, JSON.stringify(accepted)).toBeUndefined()
  const api = await create(B, `${label}-api`)
  t = Date.now()
  expect(await am(B, { action: 'share_add', sharedTabId, harness: { machineId: B.machineId, agentId: api.id, name: 'api', engine: 'claude' } })).toEqual({ queued: true })
  const want = [`${A.machineId}/${lead.id}`, `${B.machineId}/${api.id}`].sort()
  await until(`${label}: both daemons to hold the roster with both harnesses`, async () => {
    const [ra, rb] = [await rosterOf(A, sharedTabId), await rosterOf(B, sharedTabId)]
    return ra && rb && ra.version === rb.version && JSON.stringify(harnessKeys(ra)) === JSON.stringify(want) && JSON.stringify(harnessKeys(rb)) === JSON.stringify(want) || null
  }, 90_000, 300)
  times.push(`${label} share_add converged ${Date.now() - t}ms`)
  return { A, B, lead, api, sharedTabId }
}

/** `harness send` from an agent's pane: the request `harness send <to> "text"` makes of its daemon. */
const sendFrom = (s: Side, agent: Record<string, any>, to: string, text: string) => am(s, { action: 'send', pane: agent.tmuxPane, to: [to], text })
const statusOf = async (s: Side, id: string) =>
  ((await am(s, { action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, any>> }> | undefined)?.find((m) => m.id === id)?.statuses[0] ?? null
const delivered = (s: Side, id: string, ms = 60_000) => until(`${id} to be delivered`, async () => {
  const status = await statusOf(s, id)
  return status?.state === 'delivered' ? status : null
}, ms, 500)

/** `harness <args>` from [pane], as an agent's shell tool runs it. */
function harness(d: IsolatedDaemon, pane: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
      cwd: CLI_ROOT, env: { ...d.env, TMUX_PANE: pane }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('close', (code) => done({ code: code ?? -1, out, err }))
  })
}

/**
 * `harness send <name> "the build" --file <1 MiB in the sender's temporary folder>` from [agent]'s pane, to [toAgent] at
 * work with a draft in its box, so the message waits for its next tool call and its hook gives the model the message
 * whole (a working agent with an empty box is typed to instead, #4836). The message ends with the received copy's line;
 * that copy, in the recipient daemon's own data folder, is byte-identical, and came by [way], as the recipient's measure says.
 */
async function sendFileTo(from: Side, agent: Record<string, any>, to: Side, toAgent: Record<string, any>, name: string,
  way: 'tab' | 'relay'): Promise<void> {
  const working = to.client.next((frame: Frame) => frame.type === 'turn_started' && frame.agentId === toAgent.id, 60_000, `${name}'s long turn to start`)
  to.client.send('message', { agentId: toAgent.id, content: '!work 40', requestId: randomUUID() })
  await working
  const draft = 'a draft the person is still writing'
  await to.d.tmux.run('send-keys', '-t', toAgent.tmuxPane, '-l', draft)
  await until(`${name}'s draft to be drawn`, async () => (await to.d.capture(toAgent.tmuxPane)).includes(draft) || null, 15_000, 250)

  const since = to.d.log().length
  const path = join(from.d.env.TMPDIR!, 'build.bin')
  const bytes = randomBytes(1024 * 1024)
  writeFileSync(path, bytes)
  const sent = await harness(from.d, String(agent.tmuxPane), ['send', name, 'the build', '--file', path])
  expect(sent, JSON.stringify(sent)).toMatchObject({ code: 0 })
  // The line names the harness as it calls itself (`→ api`), not as it was sent to (`bob/api`).
  const id = /^(\S+) → /m.exec(sent.out)?.[1]
  expect(id, sent.out).toBeTruthy()

  const line = await until(`${name}'s hook to give the model the message`, () =>
    to.d.hookLog().split('\n').find((l) => l.includes('PostToolUse context=') && l.includes(String(id))) ?? null, 90_000, 500)
  const context = JSON.parse(line.slice(line.indexOf('context=') + 'context='.length)) as string
  const fileLine = /\nFile: (.+) \(1\.0 MB\)$/.exec(context)
  expect(fileLine, context).not.toBeNull()
  const received = fileLine![1]
  expect(received.startsWith(`${join(to.d.dataDir, 'received')}${sep}`), `${received} under ${to.d.dataDir}`).toBe(true)
  expect(readFileSync(received).equals(bytes), 'the received copy is byte-identical').toBe(true)
  const measure = new RegExp(`\\[agent-files\\] received · ${bytes.length} bytes · ${way} · [\\d.]+ s · ok`)
  await until(`${name}'s computer to log the file received by ${way}`, () => measure.test(to.d.log().slice(since)) || null, 15_000, 250)
  await delivered(from, String(id))
}

/** What was typed into an agent's conversation: the user prompts its (fake) engine wrote to its transcript. */
function prompts(s: Side, agent: Record<string, any>): string[] {
  const projects = s.d.engineConfig.claudeProjectsDir
  for (const dir of readdirSync(projects)) {
    const file = join(projects, dir, `${agent.sessionId}.jsonl`)
    if (!existsSync(file)) continue
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
      try {
        const record = JSON.parse(line)
        return record.type === 'user' && typeof record.message?.content === 'string' ? [record.message.content as string] : []
      } catch { return [] }
    })
  }
  return []
}

/** A daemon started again: signed in and connected to the backend, with a new client. */
async function connectedAgain(s: Side): Promise<void> {
  await until(`${s.who.name}: connected again`, async () => (await (await fetch(`http://127.0.0.1:${s.d.port}/api/status`,
    { headers: s.d.localHeaders({ 'x-adapter-local': '1' }) })).json() as { connected?: boolean }).connected === true, 60_000, 200)
  s.client = await LocalClient.connect(s.d, { machineId: s.machineId })
}

/** The harnesses other accounts share with this one, as the daemon lists them (`GET /api/harness-shares`). */
async function listing(s: Side): Promise<Array<{ id: string; agentId: string }>> {
  const body = await (await fetch(`http://127.0.0.1:${s.d.port}/api/harness-shares`, { headers: s.d.localHeaders({ 'x-adapter-local': '1' }) })).json() as
    { data?: { machines?: Array<{ shares: Array<{ id: string; agentId: string }> }> } } | null
  return (body?.data?.machines ?? []).flatMap((m) => m.shares)
}

/** A message whose recipient was removed waits HOLD_MS, saying why, then fails NOT_IN_TAB. */
async function holdThenNotInTab(A: Side, id: string, removed: number, label: string): Promise<void> {
  const held = await until(`${label}: ${id} held as not in a tab`, async () => {
    const s = await statusOf(A, id)
    return s?.state === 'queued' && /in no tab the sender reaches/.test(String(s.reason)) ? s : null
  }, 30_000, 500)
  times.push(`${label} held after ${Date.now() - removed}ms: ${held.reason}`)
  const failed = await until(`${label}: ${id} to fail NOT_IN_TAB`, async () => {
    const s = await statusOf(A, id)
    return s?.state === 'failed' ? s : null
  }, HOLD_MS + 90_000, 2_000)
  const waited = Date.now() - removed
  times.push(`${label} NOT_IN_TAB after ${waited}ms: ${failed.reason}`)
  expect(failed).toMatchObject({ state: 'failed', code: 'NOT_IN_TAB' })
  expect(waited, 'failed only after the hold').toBeGreaterThanOrEqual(HOLD_MS - 15_000)
}


/** A `gh` with canned answers for the three calls a shared tab's tasks make (messages/tasks.ts), each noted in [log];
 *  any other call fails loudly. An issue that only mentions the id, without the marker, is in the search and not a task. */
function cannedGh(id: string, log: string): string {
  const issues = JSON.stringify([
    { number: 7, title: 'Fix the checkout total', state: 'OPEN', url: 'https://github.com/acme/shop/issues/7', repository: { nameWithOwner: 'acme/shop' },
      body: `Totals are off.\n<!-- harness-tab:${id} assignee:bob/api -->`, updatedAt: '2026-10-15T10:00:00Z' },
    { number: 8, title: 'Mentions the tab', state: 'OPEN', url: 'https://github.com/acme/shop/issues/8', repository: { nameWithOwner: 'acme/shop' },
      body: `See harness-tab:${id} for context.`, updatedAt: '2026-10-15T11:00:00Z' }])
  const prs = JSON.stringify([{ number: 9, state: 'OPEN', url: 'https://github.com/acme/shop/pull/9', repository: { nameWithOwner: 'acme/shop' },
    body: `Closes #7\n<!-- harness-tab:${id} assignee:bob/api -->`, isDraft: false }])
  const view = JSON.stringify({ state: 'OPEN', isDraft: false, mergedAt: null, autoMergeRequest: null, mergeStateStatus: 'CLEAN', statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }] })
  return `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in
  "search issues harness-tab:${id} --match body --limit 100 --json number,title,state,url,repository,body,updatedAt") cat <<'JSON'
${issues}
JSON
  ;;
  "search prs harness-tab:${id} --match body --limit 100 --json number,state,url,repository,body,isDraft") cat <<'JSON'
${prs}
JSON
  ;;
  "pr view https://github.com/acme/shop/pull/9 --json statusCheckRollup,state,isDraft,mergedAt,autoMergeRequest,mergeStateStatus") cat <<'JSON'
${view}
JSON
  ;;
  *) echo "the test's gh was called in a way it has no answer for: $*" >&2; exit 98 ;;
esac
`
}

/** A `gh` that answers any tab's issue search with one task of that tab (the key is read from the call) and no pull
 *  requests, noting each call in [log]; any other call fails loudly. */
function keyedGh(log: string): string {
  return `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in
  "search issues harness-tab:"*" --match body --limit 100 --json number,title,state,url,repository,body,updatedAt")
    id="\${3#harness-tab:}"
    printf '[{"number":7,"title":"Fix the checkout total","state":"OPEN","url":"https://github.com/acme/shop/issues/7","repository":{"nameWithOwner":"acme/shop"},"body":"Totals are off.\\\\n<!-- harness-tab:%s assignee:alice/lead -->","updatedAt":"2026-10-15T10:00:00Z"}]\\n' "$id"
  ;;
  "search prs harness-tab:"*" --match body --limit 100 --json number,state,url,repository,body,isDraft") echo '[]' ;;
  *) echo "the test's gh was called in a way it has no answer for: $*" >&2; exit 98 ;;
esac
`
}

function failureLogs(label: string, sides: Side[]): void {
  for (const s of sides) console.log(`---- ${label}: ${s.who.name}'s daemon ${s.machineId.slice(0, 8)} log\n${tail(s.d.log(), 250)}`)
  try { console.log(`---- backend log ${backend.logPath}\n${tail(readFileSync(backend.logPath, 'utf8'), 150)}`) } catch { /* gone */ }
}
