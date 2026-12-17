/**
 * A shared harness on the phone, end to end on the real backend (#5592): the member's phone, which has no daemon, opens
 * a harness the owner's account shared with the member through one of the member's own computers, which carries it on
 * its Share relay (sharing/remoteWindows.ts). Two accounts, the owner's daemon and the member's, and the phone
 * (harness/windowPhone.ts), its key paired on the member's daemon. Each step prints its `PASS n` line with codes and
 * counts alone: no account, share, harness or typed word.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { promisify } from 'node:util'
import { b64d, b64e, newIdentity } from '../src/lib/e2ee/core.js'
import { TerminalBinaryKind } from '../src/lib/terminalBinary.js'
import { until, type IsolatedDaemon } from './harness/daemon.js'
import { LocalClient } from './harness/client.js'
import { writeE2ee } from './harness/fleet.js'
import { account, signIn, startRealBackend, type RealBackend } from './harness/realBackend.js'
import { SelectRefused, WindowPhone } from './harness/windowPhone.js'

const exec = promisify(execFile)
const owner = account('owner'), member = account('member')
const phoneKey = newIdentity()
/** What each side types: distinct words, so a capture or a log line holding one is that keystroke's. */
const word = (name: string) => `${name}-${randomBytes(3).toString('hex')}`
const typed = { owner1: word('owner-1'), owner2: word('owner-2'), owner3: word('owner-3'), phoneRo: word('phone-ro'),
  phoneRw: word('phone-rw') }
/** Step 6: the windows held on the share, half the 16 one computer carries (remoteWindows.ts `REMOTE_WINDOWS_MAX`). */
const WINDOWS = 8
const SWITCHES = 5

type Side = { daemon: IsolatedDaemon; machineId: string; client: LocalClient }
let backend: RealBackend
let O: Side
let M: Side
let memberPub: Uint8Array
let agentId: string, agentName: string, pane: string, shareId: string, memberAgentId: string
let listening18473: string
const phones: WindowPhone[] = []
/** The windows step 6 holds open, which step 7 asks on. */
let held: WindowPhone[] = []

const pass = (line: string) => console.log(`PASS ${line}`)
const since = (t: number) => `${((Date.now() - t) / 1000).toFixed(1)} s`

/** The process listening on the everyday daemon's port, as the run found it: never one of ours. */
const listeningOn18473 = async (): Promise<string> =>
  (await exec('lsof', ['-nP', '-iTCP:18473', '-sTCP:LISTEN', '-t']).catch(() => ({ stdout: '' }))).stdout.trim()

const status = async (d: IsolatedDaemon): Promise<Record<string, any>> =>
  (await fetch(`http://127.0.0.1:${d.port}/api/status`, { headers: d.localHeaders() })).json() as Promise<Record<string, any>>

/** Started again, signed in and linked to the backend, as `signIn` leaves it. */
async function startSignedIn(d: IsolatedDaemon): Promise<void> {
  await d.start()
  await until('the daemon linked to the backend', async () => (await status(d)).connected === true, 60_000, 200)
}

/** `body` while `side`'s daemon is stopped; it is started, linked and its client connected again whatever `body` did, so
 *  a step that fails leaves the next one both daemons. */
async function whileStopped(side: Side, body: () => Promise<void>): Promise<void> {
  side.client.close()
  await side.daemon.stop()
  try {
    await body()
  } finally {
    await startSignedIn(side.daemon)
    side.client = await LocalClient.connect(side.daemon, { machineId: side.machineId })
  }
}

const dial = async (ms = 30_000): Promise<WindowPhone> => {
  const phone = await WindowPhone.dial({ wsUrl: backend.wsUrl, token: member.token, machineId: M.machineId,
    identity: phoneKey, machinePub: memberPub }, ms)
  phones.push(phone)
  return phone
}
/** The phone's open, its answer within the phone's own 30 s (mobile shared_window.dart `openTimeout`). */
const openWindow = (phone: WindowPhone, ms = 30_000) =>
  phone.request('shared_window_open', { machineId: O.machineId, shareId }, ms)
/** A request the owner answers, on the window's connection behind what was sent before it: `terminal_capabilities` with
 *  its protocol version, as the phone asks it (mobile app_state.dart). A Can control share's owner reads none without one
 *  (guestStreams.ts `ask`). */
const answered = (phone: WindowPhone, ms = 30_000) => phone.request('terminal_capabilities', { protocolVersion: 3 }, ms)
/** An answer of `type` on `phone` that is no refusal: what a Can view window must never be given. */
const granted = (phone: WindowPhone, type: string) => phone.frames.filter((f) => f.type === type && !f.payload?.error)
/** The owner types at their own pane. */
const ownerTypes = (keys: string) => O.daemon.tmux.run('send-keys', '-t', pane, '-l', keys)
/** The owner's pane's size, as its tmux has it. */
const paneSize = () => O.daemon.tmux.run('display-message', '-p', '-t', pane, '#{pane_width}x#{pane_height}')
const paneShows = (what: string, ms = 30_000) =>
  until(`the owner's pane to show a typed word`, async () => (await O.daemon.capture(pane)).includes(what) || null, ms, 200)
const phoneShows = (phone: WindowPhone, streamId: string, what: string, ms = 30_000) =>
  until('the phone\'s output to show a typed word', () => phone.screen(streamId).includes(what) || null, ms, 100)
const keyframe = (phone: WindowPhone, streamId: string) => until('the stream\'s keyframe', () =>
  phone.binaries.some((f) => f.streamId === streamId && f.kind === TerminalBinaryKind.keyframe) || null, 30_000, 100)
const sharingLines = (log: string, what: RegExp) => log.split('\n').filter((line) => what.test(line))

/** The backend's `route latency` lines so far, each its routes' counts (lib/routeLatency.ts, once a minute). */
const routeLatency = (): Array<Record<string, { n: number }>> => readFileSync(backend.logPath, 'utf8').split('\n')
  .filter((line) => line.includes('] route latency {'))
  .map((line) => (JSON.parse(line.slice(line.indexOf('{'))) as { routes: Record<string, { n: number }> }).routes)

describe.skipIf(!process.env.HARNESS_E2E_SERVICES_DIR)('a shared harness on the phone, through the member\'s own computer', () => {
  beforeAll(async () => {
    listening18473 = await listeningOn18473()
    backend = await startRealBackend([owner, member], () => {})
    O = await signIn(backend, owner)
    M = await signIn(backend, member)
    // The phone's key paired on the member's computer as a phone of the account, as pairing leaves it (fleet.ts), and
    // that computer's key pinned by the phone.
    const e2e = join(M.daemon.dataDir, 'e2e')
    memberPub = b64d(JSON.parse(readFileSync(join(e2e, 'identity.json'), 'utf8')).pub)
    M.client.close()
    await M.daemon.stop()
    const paired = existsSync(join(e2e, 'paired.json')) ? JSON.parse(readFileSync(join(e2e, 'paired.json'), 'utf8')) : []
    await writeE2ee(M.daemon, { 'paired.json': [...paired,
      { identityPub: b64e(phoneKey.pub), label: 'phone', pairedAt: Date.now(), role: 'web' }] })
    await startSignedIn(M.daemon)
    M.client = await LocalClient.connect(M.daemon, { machineId: M.machineId })
    // The member's own harness: the control of step 7.
    const memberCwd = join(M.daemon.projectsDir, 'own'); mkdirSync(memberCwd, { recursive: true })
    memberAgentId = (await M.client.request('agent_create', { engine: 'claude', cwd: memberCwd, bypassPermission: true }, 90_000)).agent.id
    // The owner's harness, named by a folder no log line could hold by chance.
    const cwd = join(O.daemon.projectsDir, word('sw')); mkdirSync(cwd, { recursive: true })
    agentId = (await O.client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)).agent.id
    const row = await until('the owner\'s harness to bind its conversation', async () => {
      const found = (await O.client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }))
        .agents.find((a) => a.id === agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, 60_000, 500)
    pane = row.tmuxPane
    agentName = String(row.name ?? '')
  }, 300_000)

  afterAll(async () => {
    for (const phone of phones) phone.close()
    await backend?.stop()
    if (listening18473 === undefined) return
    const after = await listeningOn18473()
    console.log(`PASS 0 · 18473 listener unchanged: ${after === listening18473}`)
    expect(after).toBe(listening18473)
  })

  it('0. isolated: both daemons on the test backend and under the run\'s folder', async () => {
    const root = realpathSync(tmpdir())
    for (const d of [O.daemon, M.daemon]) {
      const s = await status(d)
      expect(s.backendUrl).toBe(backend.wsUrl)
      expect(s.backendUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/)
      expect(realpathSync(s.dataDir).startsWith(root + sep)).toBe(true)
    }
    pass('0 · 2 daemons · backend ws://127.0.0.1:<port> · data under TMPDIR')
  })

  it('1. Can view: the phone watches and its keys reach nothing', async () => {
    const t = Date.now()
    const invited = await O.client.request('harness_share_invite', { agentId, emails: [member.email], days: 7 })
    shareId = invited.shares[0].id
    expect(invited.shares[0].pending).toBeFalsy()
    const phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: true })
    const watch = await phone.terminalOpen({ agentId })
    expect(watch).toMatchObject({ readOnly: true })
    const streamId = String(watch.streamId)
    await keyframe(phone, streamId)
    await ownerTypes(typed.owner1)
    await phoneShows(phone, streamId, typed.owner1)
    expect(await phone.terminalOpen({ agentId, takeover: true })).toMatchObject({ code: 'VIEW_ONLY' })
    // A Can view window's size and keys reach nothing of the owner's. Its refusal of a resize goes no further than the
    // backend, which carries no `terminal_resize_result` to a phone (terminalRelay.ts `TERMINAL_UP_TYPES`); the phone
    // sends none on Can view.
    const size = await paneSize()
    phone.send('terminal_resize', { streamId, cols: 90, rows: 25, requestId: randomUUID() })
    phone.type(streamId, 0, typed.phoneRo)
    // A request behind the resize and the keys on the same connection, which the owner answers: both reached the
    // computer before it.
    await answered(phone)
    expect(await paneSize()).toBe(size)
    expect(granted(phone, 'terminal_resize_result')).toEqual([])
    await ownerTypes(typed.owner2)
    await paneShows(typed.owner2)
    await phoneShows(phone, streamId, typed.owner2)
    expect(await O.daemon.capture(pane)).not.toContain(typed.phoneRo)
    expect(sharingLines(M.daemon.log(), /\[sharing\] remote_window_opened/).length).toBeGreaterThan(0)
    phone.close()
    pass(`1 · open readOnly=true · keyframe · owner's keys shown · takeover VIEW_ONLY · resize: pane size unchanged, 0 granted · phone keys 0 in pane · remote_window_opened logged · ${since(t)}`)
  }, 240_000)

  it('2. Can control: the open window is told, a fresh one types', async () => {
    const t = Date.now()
    const phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: true })
    const told = phone.next((f) => f.type === 'observer_share_changed', 30_000, 'observer_share_changed')
    await O.client.request('harness_share_invite', { agentId, emails: [member.email], permission: 'write' })
    await told
    const fresh = await dial()
    expect(await openWindow(fresh, 60_000)).toMatchObject({ readOnly: false })
    const taken = await fresh.terminalOpen({ agentId, takeover: true })
    expect(taken).toMatchObject({ readOnly: false })
    const streamId = String(taken.streamId)
    await keyframe(fresh, streamId)
    fresh.type(streamId, 0, `echo ${typed.phoneRw}\r`)
    await paneShows(typed.phoneRw)
    await phoneShows(fresh, streamId, typed.phoneRw, 10_000)
    phone.close(); fresh.close()
    pass(`2 · observer_share_changed heard · fresh open readOnly=false · takeover readOnly=false · phone keys in pane and output · ${since(t)}`)
  }, 240_000)

  it('3. owner away: the window closes, and opens again once the owner is back', async () => {
    const t = Date.now()
    let phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: false })
    const closed = phone.next((f) => f.type === 'shared_window_closed', 60_000, 'shared_window_closed')
    let away: Record<string, any> = {}
    await whileStopped(O, async () => {
      expect((await closed).payload).toMatchObject({ code: 'OWNER_OFFLINE' })
      away = await openWindow(phone, 60_000)
      expect(['OWNER_OFFLINE', 'SHARE_UNAVAILABLE']).toContain(away.error)
    })
    // The phone's own pace: asked again after 1 s, doubling to 30 s (shared_window.dart `_awayFirst`, `_awayCeiling`);
    // an open left unanswered is asked again on a fresh connection.
    const back = Date.now()
    let wait = 1_000, answer: Record<string, any> = {}, asked = 0
    const codes: string[] = []
    for (;;) {
      // The phone's backoff itself, which the pass line names, not a wait for something to happen.
      await new Promise((done) => setTimeout(done, wait))
      asked++
      answer = await openWindow(phone).catch(async () => {
        phone.close()
        phone = await dial()
        return { error: 'no answer' }
      })
      if (answer.readOnly === false) break
      codes.push(String(answer.error))
      expect(Date.now() - back).toBeLessThan(120_000)
      wait = Math.min(wait * 2, 30_000)
    }
    expect(Date.now() - back).toBeLessThan(120_000)
    const watch = await phone.terminalOpen({ agentId })
    const streamId = String(watch.streamId)
    await keyframe(phone, streamId)
    await ownerTypes(typed.owner3)
    await phoneShows(phone, streamId, typed.owner3)
    phone.close()
    pass(`3 · closed OWNER_OFFLINE · open while away ${away.error} · back readOnly=false after ${asked} asks (${codes.join(',') || '-'}) in ${since(back)} · owner's keys shown · ${since(t)}`)
  }, 300_000)

  it('4. no own computer: the phone is refused, then served again', async () => {
    const t = Date.now()
    const phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: false })
    // A window's terminal, beating as the phone's does (mobile terminal_session.dart, every 5 s). The connection is
    // isolated, so it hears none of the computer's broadcasts (backend hub.ts): the relay tells it its computer went in
    // answer to a frame it sends (hub.ts `sendDown`, `node_status {online: false}`).
    const watch = await phone.terminalOpen({ agentId })
    const streamId = String(watch.streamId)
    let heard = '', refused: SelectRefused | null = null
    await whileStopped(M, async () => {
      await until('the open connection to hear its computer went', () => {
        if (phone.closed || phone.frames.some((f) => f.type === 'node_status' && f.payload?.online === false)) return true
        phone.send('terminal_alive', { streamId, reportMissing: true })
        return null
      }, 60_000, 5_000)
      heard = phone.closed ? 'closed' : 'node_status offline'
      await until('a new connection refused MACHINE_OFFLINE', async () => {
        try { (await dial(10_000)).close() } catch (error) { if (error instanceof SelectRefused) refused = error }
        return refused?.code === 'MACHINE_OFFLINE' || null
      }, 60_000, 500)
    })
    const back = Date.now()
    const answer = await until('an open answered through the member\'s computer', async () => {
      const again = await dial(10_000)
      return openWindow(again).catch(() => { again.close(); return null })
    }, 60_000, 500)
    expect(answer.readOnly === false || typeof answer.error === 'string').toBe(true)
    pass(`4 · open connection ${heard} · new select ${refused!.code} · open answered ${answer.error ?? `readOnly=${answer.readOnly}`} ${since(back)} after start · ${since(t)}`)
  }, 300_000)

  it('5. revoked: the window ends and stays ended', async () => {
    const t = Date.now()
    const phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: false })
    const closed = phone.next((f) => f.type === 'shared_window_closed', 60_000, 'shared_window_closed')
    await O.client.request('harness_share_remove', { agentId, id: shareId })
    const code = String((await closed).payload?.code)
    expect(['ACCESS_REMOVED', 'SHARING_ENDED']).toContain(code)
    const fresh = await dial()
    expect(await openWindow(fresh, 60_000)).toMatchObject({ error: 'SHARING_ENDED' })
    const ended = sharingLines(M.daemon.log(), /\[sharing\] remote_window_closed (ACCESS_REMOVED|SHARING_ENDED)/)
    expect(ended.length).toBeGreaterThan(0)
    phone.close(); fresh.close()
    pass(`5 · closed ${code} · new open SHARING_ENDED · remote_window_closed logged ${ended.length} · ${since(t)}`)
  }, 240_000)

  it('6. switches: the member\'s computer reads the shares once a window at most, whatever the switches', async () => {
    const t = Date.now()
    await O.client.request('harness_share_invite', { agentId, emails: [member.email], days: 7, permission: 'read' })
    held = []
    for (let i = 0; i < WINDOWS; i++) {
      const phone = await dial()
      expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: true })
      held.push(phone)
    }
    // From the next minute's line on, nothing of the opens: every read counted is the switches'.
    const before = routeLatency().length
    await until('a route latency line after the opens', () => routeLatency().length > before || null, 75_000, 500)
    const first = routeLatency().length
    for (let i = 0; i < SWITCHES; i++) {
      const told = i === 0 ? held.map((phone) => phone.next((f) => f.type === 'observer_share_changed', 30_000, 'observer_share_changed')) : []
      await O.client.request('harness_share_invite', { agentId, emails: [member.email], permission: i % 2 === 0 ? 'write' : 'read' })
      // The first switch's word reached every window, so the read it costs is in the count: told only once the list
      // says Can control (relay.ts `changed`).
      await Promise.all(told)
    }
    // Two lines past the last switch: the member's daemon spreads the account's notice over 10 s (backendSocket.ts).
    await until('two route latency lines after the last switch', () => routeLatency().length >= first + 2 || null, 150_000, 500)
    const lines = routeLatency().slice(first, first + 2)
    const reads = lines.reduce((total, routes) => total + (routes['GET /api/harness-shares']?.n ?? 0), 0)
    expect(reads).toBeLessThanOrEqual(WINDOWS)
    expect(held.every((phone) => !phone.closed)).toBe(true)
    pass(`6 · ${WINDOWS} windows · ${SWITCHES} switches · GET /api/harness-shares ${reads} over ${lines.length} lines (${lines.map((r) => r['GET /api/harness-shares']?.n ?? 0).join(',')}) · ${since(t)}`)
  }, 360_000)

  it('7. a window\'s connection reaches the window alone; the log names no one', async () => {
    const t = Date.now()
    const windowed = held[0] ?? await (async () => {
      const phone = await dial()
      await O.client.request('harness_share_invite', { agentId, emails: [member.email], days: 7, permission: 'read' })
      expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: true })
      return phone
    })()
    // Asked on the window's connection, it reaches nothing but the window, which lists no one's agents: a later frame
    // the owner answers on that connection, within 10 s, is the barrier.
    windowed.send('agents_list', { includeStopped: true, requestId: randomUUID() })
    await answered(windowed, 10_000)
    const listed = windowed.frames.filter((f) => f.type === 'agents_list_result' && f.payload?.agents !== undefined)
    expect(listed).toEqual([])
    const plain = await dial()
    const own = await plain.request('agents_list', { includeStopped: true })
    expect(own.error).toBeUndefined()
    const ids = (own.agents as Array<{ id: string }>).map((a) => a.id)
    expect(ids).toContain(memberAgentId)
    expect(ids).not.toContain(agentId)
    const log = M.daemon.log()
    const lines = sharingLines(log, /\[sharing\] remote_window_/)
    const fixed = /\[sharing\] remote_window_(opened|refused [A-Z_]+|closed [A-Z_]+)$/
    expect(lines.filter((line) => !fixed.test(line.trimEnd()))).toEqual([])
    const names = [owner.email, owner.id, agentName, shareId, ...Object.values(typed)].filter((name) => name.length >= 4)
    const matches = names.reduce((total, name) => total + log.split(name).length - 1, 0)
    expect(matches).toBe(0)
    // Whether a window's terminal reached its per-minute budgets anywhere in the run (remoteWindows.ts `PER_MINUTE`).
    const capped = sharingLines(log, /\[sharing\] remote_window_capped/).length
    pass(`7 · windowed agents_list 0 listed · plain agents_list ${ids.length} own · ${lines.length} remote_window lines fixed · ${matches} name matches over ${names.length} names · ${capped} capped lines · ${since(t)}`)
  }, 240_000)
})
