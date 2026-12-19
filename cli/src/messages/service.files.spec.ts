import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { TurnDelivery } from '../core/api.js'
import type { RegisteredSession } from '../lib/registry.js'
import { setAgentSettingsForTest, signedOutForTest } from '../testing/agentSettings.js'
import { fakeCore } from '../testing/fakeCore.js'
import { FILE_IN_FLIGHT, FILE_REASONS } from './files.js'
import { deliveryKey, MAX_BACKOFF_MS, PUMP_MS } from './mailbox.js'
import { CHUNK_BYTES, type DeliveryStatus, LIMITS, type Message, MessageError } from './model.js'
import { type MessagesLine, NotSentError, RefusedError, refusalOf, type Rpc, type RpcTarget } from './rpc.js'
import { type AgentMessages, startAgentMessages, TICK_MS } from './service.js'
import { REMOTE_STATUS_MS } from './statusAsks.js'
import { MessageStore } from './store.js'
import { PUSH_BATCH_MS } from './statusPush.js'

/* `harness send --file` on the sender's machine (docs/plans/2026-12-09-send-file-design.md, Task 8 of its plan): the CLI
 * streams the file to the service (`file_begin`, `file_chunk`, then `send` naming the transfer), which spools it,
 * delivers it to this machine's recipients with a `File:` line, and keeps a hand-over apart for every other machine. */

// Pass-through, until a test fills the disk: a received file's chunk is then written by none, as the disk says.
const disk = vi.hoisted(() => ({ full: null as string | null }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, writeSync: (...args: unknown[]) => {
    if (disk.full) throw Object.assign(new Error(`${disk.full}: fixture`), { code: disk.full })
    return (actual.writeSync as (...args: unknown[]) => number)(...args)
  } }
})

let root: string
let logged: string[]
beforeEach(() => {
  vi.useFakeTimers()
  root = mkdtempSync(join(tmpdir(), 'agent-files-'))
  setAgentSettingsForTest(root, { agentMessages: true })
  logged = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
})
afterEach(() => { disk.full = null; vi.useRealTimers(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); signedOutForTest() })

const OWNER_LOCAL = { local: true, owner: true }
/** Another of the owner's computers over its own link: the relay's record names it, as the core hands it over. */
const relayed = (machineId: string) => ({ local: false, owner: true, machine: { machineId, label: null } })
/** phone's computer, the laptop. */
const OWNER_LAPTOP = relayed('m2')
const MiB = 1024 * 1024
const session = (agentId: string, pane: string, engine = 'claude') =>
  ({ agentId, sessionId: `s-${agentId}`, engine, cwd: `/work/${agentId}`, tmuxPane: pane, runtimes: [{ backend: 'tmux', paneId: pane }], active: true, title: agentId }) as unknown as RegisteredSession
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
/** A file of `bytes` bytes (sparse) at `path`, it and its folder last changed `ago` ms ago. */
function put(path: string, bytes: number, ago: number): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '')
  truncateSync(path, bytes)
  const at = (Date.now() - ago) / 1000
  utimesSync(path, at, at)
  utimesSync(dirname(path), at, at)
}
/** Messages from phone on m2 to api here, recorded where the service's state starts: those `waiting` still wait for
 *  api's pane, the others reached it. */
function recorded(ids: string[], waiting: string[] = []): void {
  const store = new MessageStore(join(root, 'state'))
  for (const id of ids) {
    store.record({ id, tabId: 'app', text: 'the build', at: Date.now(), from: { machineId: 'm2', agentId: 'phone', name: 'phone', engine: 'claude', machine: 'laptop' },
      to: [{ machineId: 'm1', agentId: 'api', name: 'api' }] })
    if (waiting.includes(id)) store.state.local.push({ key: deliveryKey(id, 'api'), messageId: id, agentId: 'api', pane: '%2', state: 'queued', tries: 0, nextTryAt: Date.now(), at: Date.now() })
  }
  store.save()
}
/** What a release without files leaves of `state.json` after its load and first save (store.spec.ts has the same): only
 *  the keys it knows, and each history message without `file`. */
function savedByReleaseWithoutFiles(stateDir: string): void {
  const path = join(stateDir, 'state.json')
  const state = JSON.parse(readFileSync(path, 'utf8')) as { history: Array<{ message: Message; statuses: unknown[] }>; local: unknown; outbox: unknown; noted: unknown; notes: unknown }
  writeFileSync(path, JSON.stringify({
    history: state.history.map(({ message: { file: _file, ...known }, statuses }) => ({ message: known, statuses })),
    local: state.local, outbox: state.outbox, noted: state.noted, notes: state.notes,
  }))
}

/** lead and api on this machine (m1), and in the tab with them each harness of `remote`, one a machine: phone on m2
 *  unless said. `hold` is awaited before each request to another machine is answered. With `dataDir`, a daemon's own
 *  data folder, the service keeps its state and received files where a daemon's does, told neither. */
function setup(remote: Array<{ machineId: string; agentId: string }> = [{ machineId: 'm2', agentId: 'phone' }], hold?: (payload: Record<string, unknown>) => Promise<void> | undefined,
  dataDir?: string) {
  const agents = [session('lead', '%1', 'codex'), session('api', '%2')]
  const directory = {
    revision: 4,
    machines: [{ machineId: 'm1', name: 'studio' }, ...remote.map((r) => ({ machineId: r.machineId, name: `${r.agentId}-machine` }))],
    tabs: [{ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm1', agentId: 'api' }, ...remote] }],
  }
  const delivered: Array<[string, string, string]> = []
  const deliveryListeners = new Set<(event: TurnDelivery) => void>()
  const rpcCalls: Array<[string, Record<string, unknown>]> = []
  const rpc: Rpc = async (target, payload) => {
    rpcCalls.push([target.machineId, payload])
    await hold?.(payload)
    if (payload.action === 'who') return { agents: remote.filter((r) => r.machineId === target.machineId).map((r) => ({ agentId: r.agentId, name: r.agentId, engine: 'claude' })) }
    return { statuses: [] }
  }
  const core = fakeCore({
    dataDir: dataDir ?? root,
    daemon: { machineId: () => 'm1', port: 18473 },
    agents: { live: () => agents, displayName: (s) => (s as unknown as { title: string }).title, terminalAvailable: () => true },
    turns: {
      deliver: (agentId, text, id) => { delivered.push([agentId, text, id]) },
      onDelivery: (listener) => { deliveryListeners.add(listener); return () => deliveryListeners.delete(listener) },
    },
    account: { backend: vi.fn(async () => ({ status: 200, body: { success: true, data: directory } })) },
  })
  const stateDir = dataDir ? join(dataDir, 'agent-messages') : join(root, 'state')
  const receivedDir = join(root, 'received')
  // A file's push asks its machine over a line of its own, here each request through `rpc`.
  const openLine = async (target: RpcTarget): Promise<MessagesLine> => ({ request: (payload, timeoutMs) => rpc(target, payload, timeoutMs), close: () => {} })
  const service = startAgentMessages(core, { inboxRoot: join(dataDir ?? root, 'inbox-root'), rpc, openLine, now: () => Date.now(), answerWaitMs: 0,
    ...(dataDir ? {} : { stateDir, receivedRoot: receivedDir }) })
  // No service outlives its test: one left running pushes, hears and asks during the tests after it.
  onTestFinished(() => service.stop())
  // The answer as another computer hears it: a local asker also hears its line's kind and parts (#5378), which
  // service.spec.ts's own case reads.
  const ask: Ask = async (payload, asker = OWNER_LOCAL) => {
    const { kind: _kind, fill: _fill, ...answer } = await service.requests.agent_messages!(payload, asker)
    return answer
  }
  return {
    service, delivered, rpcCalls, stateDir, receivedDir, ...cli(ask),
    /** What is in the sender's spool, `<state>/outgoing`: nothing before the first file. */
    outgoing: (): string[] => spooled(stateDir),
    deliveryEvent: (event: TurnDelivery) => { for (const l of deliveryListeners) l(event) },
  }
}
type Setup = ReturnType<typeof setup>

type Ask = (payload: Record<string, unknown>, asker?: { local: boolean; owner: boolean }) => Promise<Record<string, unknown>>

/** What is in a sender's spool, `<state>/outgoing`: nothing before the first file. */
const spooled = (stateDir: string): string[] => (existsSync(join(stateDir, 'outgoing')) ? readdirSync(join(stateDir, 'outgoing')) : [])

/** The requests `harness send --file` makes of its daemon's service (command.ts), which `ask` reaches. */
function cli(ask: Ask) {
  return {
    ask,
    /** The CLI's first request for a file. */
    begin: (pane: string, to: string, bytes: Buffer, name = 'build.zip') => ask({ action: 'file_begin', pane, to, name, size: bytes.length, sha256: sha(bytes) }),
    /** Every chunk of the file in order, as the CLI streams them; the first refusal. */
    chunks: async (pane: string, transfer: unknown, bytes: Buffer): Promise<Record<string, unknown>> => {
      for (let index = 0; index * CHUNK_BYTES < bytes.length; index++) {
        const answer = await ask({ action: 'file_chunk', pane, transfer, index, data: bytes.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES).toString('base64') })
        if (answer.error) return answer
      }
      return { ok: true }
    },
  }
}
type Cli = ReturnType<typeof cli>

/** `harness send <to> "<text>" --file`, as the CLI does it: `file_begin`, every chunk, then `send` naming the transfer. */
async function sendFile(t: Cli, pane: string, to: string, bytes: Buffer, text = 'the build', name = 'build.zip'): Promise<Record<string, unknown>> {
  const begun = await t.begin(pane, to, bytes, name)
  if (begun.error) return begun
  const chunks = await t.chunks(pane, begun.transfer, bytes)
  if (chunks.error) return chunks
  return t.ask({ action: 'send', pane, to, text, transfer: begun.transfer })
}

describe('a file sent with a message', () => {
  it('reaches a teammate on this machine as a checked copy in the received folder, named by the message\'s last line', async () => {
    const t = setup()
    const bytes = randomBytes(MiB)
    const reply = await sendFile(t, '%1', 'api', bytes)
    expect(reply).toMatchObject({ tab: 'app', recipients: [{ name: 'api-api', state: 'queued' }] })
    const id = reply.id as string
    const path = join(t.receivedDir, id, 'build.zip')
    expect(t.delivered).toHaveLength(1)
    expect(t.delivered[0][0]).toBe('api')
    expect(t.delivered[0][1]).toMatch(new RegExp(`\\[${id} from lead-lead · Codex · studio\\]\\nthe build\\nFile: .+$`))
    expect(t.delivered[0][1].endsWith(`\nFile: ${path} (1.0 MB)`)).toBe(true)
    expect(readFileSync(path).equals(bytes)).toBe(true)
    // No other machine gets it: the spool's copy is gone.
    expect(t.outgoing()).toEqual([])
    // The windows' log names the file, its size and its SHA-256, never its path.
    const history = await t.ask({ action: 'history', tabId: 'app' }) as { messages: Array<Record<string, unknown>> }
    expect(history.messages).toEqual([expect.objectContaining({ id, file: { name: 'build.zip', size: MiB, sha256: sha(bytes) } })])
    // Its measure: bytes and machines, with no name, path or id.
    expect(logged).toContain(`[agent-files] spooled · ${MiB} bytes · 1 machines`)
    expect(logged.filter((line) => line.includes('build.zip') || line.includes(id) || line.includes(t.receivedDir))).toEqual([])
  })

  it('gives the File: line to an agent that reads its messages itself, never typed to', async () => {
    // The plan's Review Focus 1: an agent that is always working reads its messages with `harness send` alone, which
    // gave it the text only.
    const t = setup()
    const reply = await sendFile(t, '%1', 'api', randomBytes(MiB))
    const id = reply.id as string
    t.deliveryEvent({ deliveryId: t.delivered[0][2], sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    const recent = (await t.ask({ action: 'send', pane: '%2' })).recent as Array<Record<string, unknown>>
    expect(recent).toEqual([expect.objectContaining({ id, from: 'lead-lead', unread: true, text: `the build\nFile: ${join(t.receivedDir, id, 'build.zip')} (1.0 MB)` })])
    // Its sender reads its own words, with no path of this machine's received folder.
    const sent = (await t.ask({ action: 'send', pane: '%1' })).recent as Array<Record<string, unknown>>
    expect(sent).toEqual([expect.objectContaining({ id, to: ['api-api'], text: 'the build' })])
  })

  it('leaves a release without files nothing of a file message still waiting here, and delivers it with its file once upgraded', async () => {
    // Call 8: the message and its file go together, old releases included.
    const t = setup()
    const reply = await sendFile(t, '%1', 'api', randomBytes(MiB))
    const id = reply.id as string
    // Working, api takes it at its next tool call: it waits.
    t.deliveryEvent({ deliveryId: t.delivered[0][2], sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    t.service.stop()
    // An older release reads `state.json` alone: no delivery of it to type, and no message `harness send` alone lists.
    const state = JSON.parse(readFileSync(join(t.stateDir, 'state.json'), 'utf8')) as { history: unknown[]; local: unknown[] }
    expect(state.local).toEqual([])
    expect(state.history).toEqual([])
    savedByReleaseWithoutFiles(t.stateDir)
    const upgraded = setup()
    upgraded.service.start()
    await vi.advanceTimersByTimeAsync(MAX_BACKOFF_MS)
    expect(upgraded.delivered.map(([agentId]) => agentId)).toEqual(['api'])
    expect(upgraded.delivered[0][1].endsWith(`\nthe build\nFile: ${join(t.receivedDir, id, 'build.zip')} (1.0 MB)`)).toBe(true)
    upgraded.service.stop()
  })

  it('opens no transfer for a file it would refuse to send', async () => {
    const t = setup()
    const bytes = randomBytes(10)
    expect((await t.begin('%1', 'nobody', bytes)).error).toBe('UNKNOWN_RECIPIENT')
    expect((await t.begin('%9', 'api', bytes)).error).toBe('NOT_A_HARNESS')
    expect(await t.ask({ action: 'file_begin', pane: '%1', to: 'api', name: 'big.iso', size: LIMITS.fileBytes + 1, sha256: sha(bytes) }))
      .toEqual({ error: 'FILE_TOO_LARGE', detail: 'A file sent holds at most 20 MB.' })
    expect((await t.ask({ action: 'file_begin', pane: '%1', to: 'api', name: 'x', size: 10, sha256: sha(bytes).slice(1) })).error).toBe('INVALID_FILE')
    expect(t.outgoing()).toEqual([])
    // One line a refusal, whatever logged it: a file's own, by its code alone.
    expect(logged.filter((line) => line.includes(' refused · '))).toEqual(['UNKNOWN_RECIPIENT', 'NOT_A_HARNESS', 'FILE_TOO_LARGE', 'INVALID_FILE'].map((code) => `[agent-files] refused · ${code}`))
  })

  it('counts each file once against a harness\'s 100 MB in a tab in 10 minutes, however many machines get it', async () => {
    const remote = ['m2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9'].map((machineId) => ({ machineId, agentId: `r${machineId.slice(1)}` }))
    const t = setup(remote)
    const big = Buffer.alloc(LIMITS.fileBytes)
    const start = Date.now()
    // One 20 MB file to 8 teammates on 8 machines: 20 MB of the budget, not 160.
    const first = await sendFile(t, '%1', remote.map((r) => r.agentId).join(','), big)
    expect(first.recipients).toHaveLength(8)
    expect(logged).toContain(`[agent-files] spooled · ${LIMITS.fileBytes} bytes · 8 machines`)
    // A text of its own each time: the same file and text again within SAME_SEND_MS is the same send (#5747).
    for (let i = 0; i < 3; i++) expect((await sendFile(t, '%1', 'r2', big, `the build ${i}`)).recipients).toMatchObject([{ name: 'r2-r2', state: 'queued' }])
    // Two at once both fit when they begin; only one fits when they are sent: the budget is looked at again.
    const a = await t.begin('%1', 'r2', big), b = await t.begin('%1', 'r2', big)
    expect(await t.chunks('%1', a.transfer, big)).toEqual({ ok: true })
    expect(await t.chunks('%1', b.transfer, big)).toEqual({ ok: true })
    expect((await t.ask({ action: 'send', pane: '%1', to: 'r2', text: 'a', transfer: a.transfer })).recipients).toMatchObject([{ name: 'r2-r2', state: 'queued' }])
    const late = await t.ask({ action: 'send', pane: '%1', to: 'r2', text: 'b', transfer: b.transfer })
    const refusal = 'This harness sent 100 MB of files into this tab in 10 minutes. This file fits again in 10 min.'
    expect(late).toEqual({ error: 'FILE_BUDGET', detail: refusal })
    // Five copies wait for their machines; the one refused is gone.
    expect(t.outgoing()).toHaveLength(5)
    expect(await t.begin('%1', 'r2', big)).toEqual({ error: 'FILE_BUDGET', detail: refusal })
    expect(logged.filter((line) => line === '[agent-files] refused · FILE_BUDGET')).toHaveLength(2)
    // Another harness's files are its own.
    expect((await t.begin('%2', 'r2', big)).transfer).toMatch(/^[0-9a-f]{32}$/)
    // Ten minutes on, it fits again.
    vi.setSystemTime(start + LIMITS.window)
    expect((await t.begin('%1', 'r2', big)).transfer).toMatch(/^[0-9a-f]{32}$/)
  })

  it('counts a file smaller than a chunk as a whole chunk of its harness\'s budget, as its receiver counts it', async () => {
    // The final review's finding: this computer counted a file's bytes, another account's computer at least a chunk, so
    // small files this computer let go were refused there FILE_BUDGET, each its own failed delivery.
    const t = setup([{ machineId: 'm2', agentId: 'r2' }])
    const queued = [{ name: 'r2-r2', state: 'queued' }]
    // A text of its own each time: the same file and text again within SAME_SEND_MS is the same send (#5747).
    for (let i = 0; i < 4; i++) expect((await sendFile(t, '%1', 'r2', Buffer.alloc(LIMITS.fileBytes), `the build ${i}`))).toMatchObject({ recipients: queued })
    // 100 MB but two chunks: two small files take them, and a third fits no more.
    expect(await sendFile(t, '%1', 'r2', Buffer.alloc(LIMITS.fileBytes - 2 * CHUNK_BYTES))).toMatchObject({ recipients: queued })
    for (let i = 0; i < 2; i++) expect(await sendFile(t, '%1', 'r2', randomBytes(10))).toMatchObject({ recipients: queued })
    expect(await t.begin('%1', 'r2', randomBytes(10))).toMatchObject({ error: 'FILE_BUDGET' })
  })

  it('sends a file once when its send is run again, cut off as it waited: the second copy is dropped (#5747)', async () => {
    const t = setup([{ machineId: 'm2', agentId: 'r2' }])
    const bytes = randomBytes(1000)
    const first = await sendFile(t, '%1', 'r2', bytes)
    const again = await sendFile(t, '%1', 'r2', bytes)
    expect(again.id).toBe(first.id)
    expect(t.outgoing()).toHaveLength(1)
    // Another file with the same text is a message of its own.
    expect((await sendFile(t, '%1', 'r2', randomBytes(1000))).id).not.toBe(first.id)
    expect(t.outgoing()).toHaveLength(2)
  })

  it('refuses a file once the spool holds 500 MB of files on their way, open ones included', async () => {
    const t = setup()
    const big = Buffer.alloc(LIMITS.fileBytes)
    for (let i = 0; i < 25; i++) expect((await t.begin('%1', 'phone', big)).transfer).toMatch(/^[0-9a-f]{32}$/)
    expect(await t.begin('%1', 'phone', big)).toEqual({ error: 'FILE_BUDGET', detail: 'Too many files are still on their way from this computer (500 MB). Try again once some are delivered.' })
  })

  it('leaves nothing in the spool when the send is refused after its chunks', async () => {
    const t = setup()
    expect((await sendFile(t, '%1', 'api', randomBytes(MiB), 'x'.repeat(LIMITS.text + 1))).error).toBe('TOO_LONG')
    expect(t.outgoing()).toEqual([])
    expect(((await t.ask({ action: 'history' })).messages as unknown[])).toEqual([])
    expect(logged).toContain('[agent-files] refused · TOO_LONG')
  })

  it('takes a file\'s chunks and its send only from the pane that began it', async () => {
    const t = setup()
    const bytes = randomBytes(3 * CHUNK_BYTES)
    const begun = await t.begin('%1', 'api', bytes)
    const one = bytes.subarray(0, CHUNK_BYTES).toString('base64')
    expect((await t.ask({ action: 'file_chunk', pane: '%2', transfer: begun.transfer, index: 0, data: one })).error).toBe('FILE_CHUNK')
    expect(await t.chunks('%1', begun.transfer, bytes)).toEqual({ ok: true })
    expect((await t.ask({ action: 'send', pane: '%2', to: 'lead', text: 'mine now', transfer: begun.transfer })).error).toBe('FILE_CHUNK')
    // Not the asker's, so left as it was: its own pane sends it.
    const reply = await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'the build', transfer: begun.transfer })
    expect(reply.recipients).toEqual([{ name: 'api-api', state: 'queued' }])
    expect(readFileSync(join(t.receivedDir, reply.id as string, 'build.zip')).equals(bytes)).toBe(true)
    // A send naming a transfer that is not one never goes as text alone.
    expect((await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'no file', transfer: 42 })).error).toBe('FILE_CHUNK')
    expect(((await t.ask({ action: 'history' })).messages as unknown[])).toHaveLength(1)
  })

  it('keeps a file message for another machine apart from the outbox, and neither hands its text over nor asks about it', async () => {
    const t = setup()
    t.service.start()
    const bytes = randomBytes(MiB)
    const reply = await sendFile(t, '%1', 'api,phone', bytes)
    const id = reply.id as string
    // This machine's recipient has its copy; the spool keeps one for phone's machine.
    expect(t.delivered.at(-1)![1].endsWith(`\nFile: ${join(t.receivedDir, id, 'build.zip')} (1.0 MB)`)).toBe(true)
    expect(t.outgoing()).toEqual([id])
    expect(readFileSync(join(t.stateDir, 'outgoing', id)).equals(bytes)).toBe(true)
    expect(logged).toContain(`[agent-files] spooled · ${MiB} bytes · 2 machines`)
    for (let ms = 0; ms <= REMOTE_STATUS_MS; ms += TICK_MS) await vi.advanceTimersByTimeAsync(TICK_MS)
    const store = new MessageStore(t.stateDir)
    expect(store.state.outbox).toEqual([])
    expect(store.state.fileOutbox).toEqual([expect.objectContaining({ messageId: id, machineId: 'm2', file: { name: 'build.zip', size: MiB, sha256: sha(bytes) } })])
    // Its push only begins the file there, which this machine never answers as begun: neither `deliver` nor `status`.
    expect(new Set(t.rpcCalls.filter(([, payload]) => JSON.stringify(payload).includes(id)).map(([, payload]) => payload.action))).toEqual(new Set(['file_begin']))
    expect(reply.recipients).toMatchObject([{ name: 'api-api', state: 'queued' }, { name: 'phone-phon', state: 'queued' }])
    t.service.stop()
  })

  it('fails this machine\'s recipients when its received folder holds only files still waiting, with nothing typed', async () => {
    const t = setup()
    // 500 MB of received files (sparse) whose messages have not come yet, made whole just now: none may be deleted to
    // make room.
    for (let i = 0; i < 25; i++) {
      const dir = join(t.receivedDir, `m00000${i.toString(36).padStart(2, '0')}`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'old.bin'), '')
      truncateSync(join(dir, 'old.bin'), LIMITS.fileBytes)
    }
    const reply = await sendFile(t, '%1', 'api', randomBytes(10))
    expect(reply.recipients).toEqual([{ name: 'api-api', state: 'failed', reason: FILE_REASONS.RECEIVED_FULL, code: 'RECEIVED_FULL' }])
    expect(t.delivered).toEqual([])
    expect(existsSync(join(t.receivedDir, reply.id as string))).toBe(false)
    expect(t.outgoing()).toEqual([])
    // Read by the agent itself, it points at no file.
    const recent = (await t.ask({ action: 'send', pane: '%2' })).recent as Array<Record<string, unknown>>
    expect(recent).toEqual([expect.objectContaining({ id: reply.id, state: 'failed', text: 'the build' })])
  })
})

/* A file from another machine of this account (Task 9 of the plan): its sender opens it with `file_begin`, pushes its
 * chunks with `file_chunk`, then hands the message over with today's `deliver`, which reaches a pane only once the file
 * is whole and checked here. */
describe('a file from another machine of this account', () => {
  /** A message from phone on m2 (unless said) to api here (unless said), with `bytes` as its file. */
  const incoming = (bytes: Buffer, id = 'm00000f1', from = { machineId: 'm2', agentId: 'phone' }, to = [{ machineId: 'm1', agentId: 'api', name: 'api' }]) => ({
    id, tabId: 'app', text: 'the build', at: Date.now(),
    from: { ...from, name: from.agentId, engine: 'claude', machine: 'laptop' }, to,
    file: { name: 'build.zip', size: bytes.length, sha256: sha(bytes) },
  })
  const piece = (bytes: Buffer, index: number): string => bytes.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES).toString('base64')
  /** Another machine's requests, over the paired relay: each from the computer its message names, a chunk from phone's. */
  const by = (message: unknown) => relayed((message as { from: { machineId: string } }).from.machineId)
  const begin = (t: Setup, message: unknown) => t.ask({ action: 'file_begin', message }, by(message))
  const chunk = (t: Setup, messageId: string, index: number, data: string) => t.ask({ action: 'file_chunk', messageId, index, data }, OWNER_LAPTOP)
  const deliver = (t: Setup, message: unknown) => t.ask({ action: 'deliver', message }, by(message))
  const receivedLines = (): string[] => logged.filter((line) => line.startsWith('[agent-files] received'))

  it('delivers the message only once its file is whole and checked here, ending with where the file is', async () => {
    const t = setup()
    const bytes = randomBytes(MiB)
    const message = incoming(bytes)
    // Its text never goes alone: not before its file is begun, nor before its last chunk.
    expect(await deliver(t, message)).toMatchObject({ error: 'FILE_INCOMPLETE' })
    expect(await begin(t, message)).toEqual({ have: -1 })
    vi.setSystemTime(Date.now() + 2_500)
    for (let index = 0; index < 16; index++) {
      if (index === 15) expect(await deliver(t, message)).toMatchObject({ error: 'FILE_INCOMPLETE' })
      expect(await chunk(t, message.id, index, piece(bytes, index))).toEqual(index === 15 ? { whole: true } : { have: index })
    }
    expect(t.delivered).toEqual([])
    expect((await t.ask({ action: 'history' })).messages).toEqual([])
    const path = join(t.receivedDir, message.id, 'build.zip')
    expect(readFileSync(path).equals(bytes)).toBe(true)
    expect((await deliver(t, message)).statuses).toEqual([expect.objectContaining({ messageId: message.id, machineId: 'm1', agentId: 'api', state: 'queued' })])
    expect(t.delivered).toHaveLength(1)
    expect(t.delivered[0][0]).toBe('api')
    expect(t.delivered[0][1]).toMatch(new RegExp(`\\[${message.id} from phone-phon · [^\\]\\n]+\\]\\nthe build\\nFile: .+$`))
    expect(t.delivered[0][1].endsWith(`\nFile: ${path} (1.0 MB)`)).toBe(true)
    // Its measure, once: bytes, the way and seconds, with no name, path or id.
    expect(receivedLines()).toEqual([`[agent-files] received · ${MiB} bytes · relay · 2.5 s · ok`])
    expect(logged.filter((line) => line.includes('build.zip') || line.includes(message.id) || line.includes(t.receivedDir))).toEqual([])
  })

  it('answers a repeated chunk and one out of order with the highest it holds in order, writing neither', async () => {
    const t = setup()
    const bytes = randomBytes(3 * CHUNK_BYTES)
    const message = incoming(bytes)
    expect(await begin(t, message)).toEqual({ have: -1 })
    expect(await chunk(t, message.id, 0, piece(bytes, 0))).toEqual({ have: 0 })
    expect(await chunk(t, message.id, 0, piece(bytes, 0))).toEqual({ have: 0 })
    expect(await chunk(t, message.id, 2, piece(bytes, 2))).toEqual({ have: 0 })
    // Begun again by a sender that lost its answers: how far it got.
    expect(await begin(t, message)).toEqual({ have: 0 })
    expect(await chunk(t, message.id, 1, piece(bytes, 1))).toEqual({ have: 1 })
    expect(await chunk(t, message.id, 2, piece(bytes, 2))).toEqual({ whole: true })
    // The last chunk again, its answer lost: whole, and measured once.
    expect(await chunk(t, message.id, 2, piece(bytes, 2))).toEqual({ whole: true })
    expect(await begin(t, message)).toEqual({ whole: true })
    expect(readFileSync(join(t.receivedDir, message.id, 'build.zip')).equals(bytes)).toBe(true)
    expect(receivedLines()).toHaveLength(1)
  })

  it('drops a damaged file with its .part, and takes it again from chunk 0', async () => {
    const t = setup()
    const bytes = randomBytes(2 * CHUNK_BYTES)
    const message = incoming(bytes)
    expect(await begin(t, message)).toEqual({ have: -1 })
    expect(await chunk(t, message.id, 0, piece(bytes, 0))).toEqual({ have: 0 })
    const damaged = Buffer.from(bytes.subarray(CHUNK_BYTES))
    damaged[7] ^= 1
    expect(await chunk(t, message.id, 1, damaged.toString('base64'))).toMatchObject({ error: 'FILE_CORRUPT' })
    expect(readdirSync(t.receivedDir)).toEqual([])
    // Nothing of it is kept: its next chunk is of no file, its message is not delivered, and its sender begins it again.
    expect(await chunk(t, message.id, 1, piece(bytes, 1))).toMatchObject({ error: 'FILE_NOT_BEGUN' })
    expect(await deliver(t, message)).toMatchObject({ error: 'FILE_INCOMPLETE' })
    expect(await begin(t, message)).toEqual({ have: -1 })
    // A chunk of another length than the header's is damage too.
    expect(await chunk(t, message.id, 0, bytes.subarray(0, 10).toString('base64'))).toMatchObject({ error: 'FILE_CORRUPT' })
    expect(readdirSync(t.receivedDir)).toEqual([])
    expect(t.delivered).toEqual([])
    expect(receivedLines()).toEqual(Array(2).fill(`[agent-files] received · ${2 * CHUNK_BYTES} bytes · relay · 0.0 s · FILE_CORRUPT`))
  })

  it('refuses a file from a sender that is not who it says, for no harness here, or under an id another holds, writing nothing', async () => {
    const t = setup()
    const bytes = randomBytes(10)
    const message = incoming(bytes)
    // This machine's harnesses send from their panes: a file naming one is never handed over.
    expect(await begin(t, incoming(bytes, message.id, { machineId: 'm1', agentId: 'lead' }))).toMatchObject({ error: 'NOT_FROM_THERE' })
    expect(await begin(t, incoming(bytes, message.id, undefined, [{ machineId: 'm2', agentId: 'tablet', name: 'tablet' }]))).toMatchObject({ error: 'REFUSED' })
    expect(await begin(t, { ...message, file: undefined })).toMatchObject({ error: 'INVALID_FILE' })
    expect(await begin(t, { ...message, file: { ...message.file, sha256: 'x' } })).toMatchObject({ error: 'INVALID_FILE' })
    expect(await begin(t, { ...message, file: { ...message.file, size: LIMITS.fileBytes + 1 } })).toMatchObject({ error: 'FILE_TOO_LARGE' })
    expect(await begin(t, { ...message, to: [] })).toMatchObject({ error: 'INVALID_MESSAGE' })
    expect(await t.ask({ action: 'file_chunk', messageId: message.id, index: 0, data: bytes.toString('base64') }, OWNER_LAPTOP)).toMatchObject({ error: 'FILE_NOT_BEGUN' })
    expect(existsSync(t.receivedDir)).toBe(false)
    // An id another harness's file holds here: refused, and that file goes on.
    expect(await begin(t, message)).toEqual({ have: -1 })
    expect(await begin(t, incoming(bytes, message.id, { machineId: 'm3', agentId: 'other' }))).toMatchObject({ error: 'REFUSED' })
    // Its own sender with another header: the file begun is the one its message must name.
    expect(await begin(t, { ...message, file: { ...message.file, name: 'other.zip' } })).toMatchObject({ error: 'REFUSED' })
    expect(await chunk(t, message.id, 0, bytes.toString('base64'))).toEqual({ whole: true })
    expect(await deliver(t, { ...message, file: { ...message.file, name: 'other.zip' } })).toMatchObject({ error: 'FILE_INCOMPLETE' })
    expect((await deliver(t, message)).statuses).toEqual([expect.objectContaining({ state: 'queued' })])
    // Once its message is here, the id is that message's.
    expect(await begin(t, incoming(bytes, message.id, { machineId: 'm3', agentId: 'other' }))).toMatchObject({ error: 'REFUSED' })
    expect(readdirSync(t.receivedDir)).toEqual([message.id])
    expect(readdirSync(join(t.receivedDir, message.id))).toEqual(['build.zip'])
    expect(t.delivered).toHaveLength(1)
    expect(t.delivered[0][1].endsWith(`\nFile: ${join(t.receivedDir, message.id, 'build.zip')} (10 B)`)).toBe(true)
  })

  it('answers whole to a file pushed again once its message is here, and delivers nothing twice', async () => {
    const t = setup()
    const bytes = randomBytes(CHUNK_BYTES + 1)
    const message = incoming(bytes)
    expect(await begin(t, message)).toEqual({ have: -1 })
    expect(await chunk(t, message.id, 0, piece(bytes, 0))).toEqual({ have: 0 })
    expect(await chunk(t, message.id, 1, piece(bytes, 1))).toEqual({ whole: true })
    expect((await deliver(t, message)).statuses).toEqual([expect.objectContaining({ state: 'queued' })])
    expect(t.delivered).toHaveLength(1)
    // A sender that lost the answer pushes it again: the file is here, and its message too.
    expect(await begin(t, message)).toEqual({ whole: true })
    expect((await deliver(t, message)).statuses).toEqual([expect.objectContaining({ state: 'queued' })])
    expect(t.delivered).toHaveLength(1)
    expect(readFileSync(join(t.receivedDir, message.id, 'build.zip')).equals(bytes)).toBe(true)
    expect(receivedLines()).toHaveLength(1)
  })

  it('takes an empty file whole at its first request', async () => {
    const t = setup()
    const message = incoming(Buffer.alloc(0))
    expect(await begin(t, message)).toEqual({ whole: true })
    expect((await deliver(t, message)).statuses).toEqual([expect.objectContaining({ state: 'queued' })])
    expect(t.delivered[0][1].endsWith(`\nFile: ${join(t.receivedDir, message.id, 'build.zip')} (0 B)`)).toBe(true)
    expect(readFileSync(join(t.receivedDir, message.id, 'build.zip'))).toHaveLength(0)
    expect(receivedLines()).toEqual(['[agent-files] received · 0 bytes · relay · 0.0 s · ok'])
  })

  it.each(['ENOSPC', 'EDQUOT'])('answers a chunk its disk has no room for (%s) DISK_FULL, which no try changes, and drops the file', async (code) => {
    const t = setup()
    const bytes = randomBytes(2 * CHUNK_BYTES)
    const message = incoming(bytes)
    expect(await begin(t, message)).toEqual({ have: -1 })
    disk.full = code
    expect(await chunk(t, message.id, 0, piece(bytes, 0))).toEqual({ error: 'DISK_FULL', detail: expect.any(String) })
    disk.full = null
    expect(existsSync(join(t.receivedDir, message.id))).toBe(false)
    expect(await chunk(t, message.id, 0, piece(bytes, 0))).toMatchObject({ error: 'FILE_NOT_BEGUN' })
    expect(receivedLines()).toEqual([`[agent-files] received · ${2 * CHUNK_BYTES} bytes · relay · 0.0 s · ${code}`])
  })

  it('refuses a file while its received folder holds only files still waiting, however long they wait', async () => {
    // 500 MB of received files (sparse) whose messages wait for api's pane: none may be deleted to make room.
    const ids = Array.from({ length: 25 }, (_, i) => `m00000${i.toString(36).padStart(2, '0')}`)
    recorded(ids, ids)
    const t = setup()
    for (const id of ids) put(join(t.receivedDir, id, 'old.bin'), LIMITS.fileBytes, 60 * 60_000)
    const message = incoming(randomBytes(10))
    expect(await begin(t, message)).toMatchObject({ error: 'RECEIVED_FULL' })
    expect(existsSync(join(t.receivedDir, message.id))).toBe(false)
    expect(readdirSync(t.receivedDir)).toHaveLength(25)
    expect(await deliver(t, message)).toMatchObject({ error: 'FILE_INCOMPLETE' })
    expect(t.delivered).toEqual([])
    expect(receivedLines()).toEqual(['[agent-files] received · 10 bytes · relay · 0.0 s · RECEIVED_FULL'])
  })

  it('refuses a harness\'s file past the 30 it has arriving here, and any past 500 from all, RATE_LIMITED, forgetting none', async () => {
    const t = setup()
    const bytes = randomBytes(10)
    const id = (n: number): string => `m${n.toString(36).padStart(7, '0')}`
    // phone and 16 more harnesses of m2 begin 30 files each: 510, of which 500 may arrive at once.
    const from = (n: number) => ({ machineId: 'm2', agentId: n < LIMITS.perSender ? 'phone' : `h${Math.floor(n / LIMITS.perSender)}` })
    const answers: Array<Record<string, unknown>> = []
    for (let n = 0; n < 17 * LIMITS.perSender; n++) answers.push(await begin(t, incoming(bytes, id(n), from(n))))
    expect(answers.slice(0, LIMITS.waiting)).toEqual(Array(LIMITS.waiting).fill({ have: -1 }))
    expect(answers.slice(LIMITS.waiting)).toEqual(Array(10).fill({ error: 'RATE_LIMITED', detail: `This computer has ${LIMITS.waiting} files arriving at once.` }))
    expect(existsSync(join(t.receivedDir, id(LIMITS.waiting)))).toBe(false)
    // phone's 31st, refused for phone alone; none of its 30 forgotten.
    expect(await begin(t, incoming(bytes, id(600))))
      .toEqual({ error: 'RATE_LIMITED', detail: `This computer has ${LIMITS.perSender} files from that harness arriving at once.` })
    expect(await chunk(t, id(0), 0, bytes.toString('base64'))).toEqual({ whole: true })
    // Its first message taken, its next file fits.
    expect((await deliver(t, incoming(bytes, id(0)))).statuses).toEqual([expect.objectContaining({ state: 'queued' })])
    expect(await begin(t, incoming(bytes, id(600)))).toEqual({ have: -1 })
  })

  it('forgets a file the sweep took, idle over an hour, so its sender\'s next begin is measured from then', async () => {
    const t = setup()
    t.service.start()
    const bytes = randomBytes(2 * CHUNK_BYTES)
    const message = incoming(bytes)
    expect(await begin(t, message)).toEqual({ have: -1 })
    expect(await chunk(t, message.id, 0, piece(bytes, 0))).toEqual({ have: 0 })
    await vi.advanceTimersByTimeAsync(2 * LIMITS.fileSweep)
    expect(existsSync(join(t.receivedDir, message.id))).toBe(false)
    expect(logged).toContain(`[agent-files] swept · received · part · 1 files · ${CHUNK_BYTES} bytes`)
    // Its sender begins it again: a new file here, whose seconds start now, not two hours ago.
    expect(await begin(t, message)).toEqual({ have: -1 })
    vi.setSystemTime(Date.now() + 1_500)
    expect(await chunk(t, message.id, 0, piece(bytes, 0))).toEqual({ have: 0 })
    expect(await chunk(t, message.id, 1, piece(bytes, 1))).toEqual({ whole: true })
    expect(receivedLines()).toEqual([`[agent-files] received · ${2 * CHUNK_BYTES} bytes · relay · 1.5 s · ok`])
    t.service.stop()
  })

  it('takes a whole file whose message never came, idle 10 minutes, before older delivered ones and never one still waiting', async () => {
    // 480 MB here: the oldest file's message still waits for api's pane; the others' reached it, 2 hours ago and since.
    const ids = Array.from({ length: 24 }, (_, i) => `m00000${i.toString(36).padStart(2, '0')}`)
    recorded(ids, [ids[0]])
    const t = setup()
    ids.forEach((id, i) => put(join(t.receivedDir, id, 'f.bin'), LIMITS.fileBytes, (150 - i) * 60_000))
    // A file made whole here whose message its sender never handed over.
    const bytes = randomBytes(10)
    const left = incoming(bytes, 'm00000l1')
    expect(await begin(t, left)).toEqual({ have: -1 })
    expect(await chunk(t, left.id, 0, bytes.toString('base64'))).toEqual({ whole: true })
    // Ten minutes on, it holds room for nothing: a 20 MB file takes its place, and every other file stays.
    vi.setSystemTime(Date.now() + 10 * 60_000)
    const big = { ...incoming(Buffer.alloc(0), 'm00000b1'), file: { name: 'big.bin', size: LIMITS.fileBytes, sha256: '0'.repeat(64) } }
    expect(await begin(t, big)).toEqual({ have: -1 })
    expect(readdirSync(t.receivedDir).sort()).toEqual([...ids, big.id].sort())
    // Its message, handed over at last, finds no file: its sender begins it again, a new file here measured from then.
    expect(await deliver(t, left)).toMatchObject({ error: 'FILE_INCOMPLETE' })
    expect(await begin(t, left)).toEqual({ have: -1 })
    vi.setSystemTime(Date.now() + 1_500)
    expect(await chunk(t, left.id, 0, bytes.toString('base64'))).toEqual({ whole: true })
    expect(receivedLines()).toEqual(['[agent-files] received · 10 bytes · relay · 0.0 s · ok', '[agent-files] received · 10 bytes · relay · 1.5 s · ok'])
    // Its room came from the oldest delivered file, never the one still waiting.
    expect(existsSync(join(t.receivedDir, ids[0]))).toBe(true)
    expect(existsSync(join(t.receivedDir, ids[1]))).toBe(false)
  })
})

/* The files' sweep (Task 12 of the plan): at the service's start and every hour while it runs, whether Agent Messages
 * are on, off or signed out, it deletes received files 7 days old, then the oldest whose message reached its panes while
 * they hold over 500 MB; parts idle over an hour; and spool copies no hand-over holds. Each rule that deleted anything is
 * one line, with counts and bytes and no name. */
describe('the files\' sweep', () => {
  const sweptLines = (): string[] => logged.filter((line) => line.startsWith('[agent-files] swept'))
  const part = (c: string): string => `${c.repeat(32)}.part`

  it('deletes at start received files 7 days old, idle parts, files idle 10 minutes whose message never came and spool copies no hand-over holds, and keeps the rest', async () => {
    recorded(['m000keep'])
    const t = setup()
    const held = (await sendFile(t, '%1', 'phone', randomBytes(10))).id as string
    const outgoing = join(t.stateDir, 'outgoing')
    put(join(t.receivedDir, 'm0000old', 'old.bin'), 100, LIMITS.receivedAge + 60_000)
    put(join(t.receivedDir, 'm000part', 'half.bin.part'), 50, LIMITS.partIdle + 60_000)
    put(join(t.receivedDir, 'm000newp', 'new.bin.part'), 20, 0)
    put(join(t.receivedDir, 'm000keep', 'kept.bin'), 10, LIMITS.receivedAge - 60_000)
    // Whole, with no message here: one its sender left 11 minutes ago, and one that may still get its message.
    put(join(t.receivedDir, 'm00orphn', 'left.bin'), 30, 11 * 60_000)
    put(join(t.receivedDir, 'm00young', 'young.bin'), 40, 9 * 60_000)
    put(join(outgoing, 'm000copy'), 30, 0)
    put(join(outgoing, part('a')), 40, LIMITS.partIdle + 60_000)
    put(join(outgoing, part('b')), 60, 0)
    t.service.start()
    expect(readdirSync(t.receivedDir).sort()).toEqual(['m000keep', 'm000newp', 'm00young'])
    expect(t.outgoing().sort()).toEqual([part('b'), held].sort())
    // The spool's sweep gives one total for its idle parts and its copies no longer needed (fileSpool.ts).
    expect(sweptLines()).toEqual([
      '[agent-files] swept · spool · done · 2 files · 70 bytes',
      '[agent-files] swept · received · age · 1 files · 100 bytes',
      '[agent-files] swept · received · part · 2 files · 80 bytes',
    ])
    expect(logged.filter((line) => /m00|\.bin|aaaa/.test(line) || line.includes(held))).toEqual([])
    t.service.stop()
  })

  it('an hour on, deletes the oldest delivered files over 500 MB but never one still waiting; none once stopped', async () => {
    const ids = Array.from({ length: 26 }, (_, i) => `m00000${i.toString(36).padStart(2, '0')}`)
    // Every message but the oldest's reached its panes here; the oldest's still waits, so its file stays.
    recorded(ids, [ids[0]])
    const t = setup()
    t.service.start()
    ids.forEach((id, i) => put(join(t.receivedDir, id, 'f.bin'), LIMITS.fileBytes, (ids.length - i) * 60_000))
    await vi.advanceTimersByTimeAsync(LIMITS.fileSweep)
    expect(readdirSync(t.receivedDir).sort()).toEqual([ids[0], ...ids.slice(2)])
    expect(sweptLines()).toEqual([`[agent-files] swept · received · room · 1 files · ${LIMITS.fileBytes} bytes`])
    t.service.stop()
    put(join(t.receivedDir, 'm0000new', 'f.bin'), LIMITS.fileBytes, 0)
    await vi.advanceTimersByTimeAsync(2 * LIMITS.fileSweep)
    expect(readdirSync(t.receivedDir)).toHaveLength(26)
    expect(sweptLines()).toHaveLength(1)
  })

  it('sweeps at start with Agent Messages off, runs no sweep while off, and sweeps again once on', async () => {
    // Off costs nothing (cli/AGENTS.md, the edge process): no timer runs while off, so the hourly sweep waits for on.
    setAgentSettingsForTest(root, { agentMessages: false })
    const t = setup()
    put(join(t.receivedDir, 'm0000old', 'old.bin'), 100, LIMITS.receivedAge + 60_000)
    t.service.start()
    expect(readdirSync(t.receivedDir)).toEqual([])
    expect(sweptLines()).toEqual(['[agent-files] swept · received · age · 1 files · 100 bytes'])
    put(join(t.receivedDir, 'm0000ol2', 'old.bin'), 200, LIMITS.receivedAge + 60_000)
    await vi.advanceTimersByTimeAsync(2 * LIMITS.fileSweep)
    expect(readdirSync(t.receivedDir)).toEqual(['m0000ol2'])
    setAgentSettingsForTest(root, { agentMessages: true })
    t.service.settingsChanged()
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(readdirSync(t.receivedDir)).toEqual([])
    expect(sweptLines()).toEqual(['[agent-files] swept · received · age · 1 files · 100 bytes', '[agent-files] swept · received · age · 1 files · 200 bytes'])
    t.service.stop()
  })

  it('keeps the copy of a file whose send is still under way', async () => {
    let gate: Promise<void> | undefined
    let open = (): void => {}
    const t = setup(undefined, (payload) => (payload.action === 'who' ? gate : undefined))
    t.service.start()
    const bytes = randomBytes(10)
    const begun = await t.begin('%1', 'phone', bytes)
    expect(await t.chunks('%1', begun.transfer, bytes)).toEqual({ ok: true })
    // Its send waits on phone's machine for names (up to 8 s when it is away) as the hourly sweep comes.
    await vi.advanceTimersByTimeAsync(LIMITS.fileSweep - 10_000)
    gate = new Promise<void>((done) => { open = done })
    const sending = t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'the build', transfer: begun.transfer })
    await vi.advanceTimersByTimeAsync(20_000)
    open()
    const reply = await sending
    expect(reply.recipients).toMatchObject([{ name: 'phone-phon', state: 'queued' }])
    expect(t.outgoing()).toEqual([reply.id])
    expect(sweptLines()).toEqual([])
    t.service.stop()
  })

  it('never takes a file another daemon on this computer holds for a message still waiting there, at start or an hour on', async () => {
    // A dev daemon beside the release one: one home, a data folder each, neither told where received files go.
    const release = join(root, 'release')
    const dev = join(root, 'dev')
    for (const dataDir of [release, dev]) { mkdirSync(dataDir); setAgentSettingsForTest(dataDir, { agentMessages: true }) }
    const a = setup(undefined, undefined, release)
    const bytes = randomBytes(10)
    const message = { id: 'm00000f1', tabId: 'app', text: 'the build', at: Date.now(), from: { machineId: 'm2', agentId: 'phone', name: 'phone', engine: 'claude', machine: 'laptop' },
      to: [{ machineId: 'm1', agentId: 'api', name: 'api' }], file: { name: 'build.zip', size: bytes.length, sha256: sha(bytes) } }
    expect(await a.ask({ action: 'file_begin', message }, OWNER_LAPTOP)).toEqual({ have: -1 })
    expect(await a.ask({ action: 'file_chunk', messageId: message.id, index: 0, data: bytes.toString('base64') }, OWNER_LAPTOP)).toEqual({ whole: true })
    // Its message waits for api's pane on the release daemon.
    expect((await a.ask({ action: 'deliver', message }, OWNER_LAPTOP)).statuses).toEqual([expect.objectContaining({ state: 'queued' })])
    const path = /\nFile: (.+) \([^)]+\)$/.exec(a.delivered[0][1])![1]
    vi.setSystemTime(Date.now() + 11 * 60_000)
    const b = setup(undefined, undefined, dev)
    b.service.start()
    expect(existsSync(path)).toBe(true)
    await vi.advanceTimersByTimeAsync(LIMITS.fileSweep)
    expect(existsSync(path)).toBe(true)
    b.service.stop()
  })

  it('starts the service still when the sweep cannot read a folder, and says which by its code', () => {
    const t = setup()
    writeFileSync(t.receivedDir, '')
    expect(() => t.service.start()).not.toThrow()
    expect(logged).toEqual([expect.stringMatching(/^\[agent-files\] sweep failed · received · E[A-Z]+$/)])
    t.service.stop()
  })
})

/* A file pushed to another machine of this account (Task 10 of the plan): m1, with lead and api, sends phone on m2 a
 * file. Each machine is a service on roots of its own, and the paired relay between them is a call of the other's
 * `agent_messages`, which a test may lose, hold or damage on its way (`around`). */
describe('a file pushed to another machine of this account', () => {
  /** A connection from one machine's daemon to the other's: a push's line, or one `rpc` opens for its request alone.
   *  Ended, what waits on it fails with its error, and what is asked on it after fails at once, never sent. */
  interface Connection { to: string; ended: MessageError | null; end(error: MessageError): void }
  /** One request between the machines: the service that asked it, the connection it went on, and its answer or its
   *  refusal's code. */
  interface Relayed { by: AgentMessages; to: string; via: Connection; payload: Record<string, unknown>; answer?: Record<string, unknown>; error?: string }
  type Call = (payload?: Record<string, unknown>) => Promise<Record<string, unknown>>
  interface Machine extends Cli {
    service: AgentMessages
    /** Its live harnesses, as its core lists them: a test stops one by taking it out. */
    agents: RegisteredSession[]
    delivered: Array<[string, string, string]>
    /** The core's word on a typed attempt (core.turns.onDelivery). */
    deliveryEvent(event: TurnDelivery): void
    stateDir: string
    receivedDir: string
    outgoing(): string[]
    /** A new service on the same roots, as after its daemon restarted: the one before is stopped first. */
    restart(): AgentMessages
  }

  const directory = {
    revision: 4,
    machines: [{ machineId: 'm1', name: 'studio' }, { machineId: 'm2', name: 'laptop' }],
    tabs: [{ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm1', agentId: 'api' }, { machineId: 'm2', agentId: 'phone' }] }],
  }
  let live: Machine[] = []
  afterEach(() => { for (const m of live) m.service.stop(); live = [] })

  function pair() {
    let flying = 0
    const p = {
      m1: null as unknown as Machine,
      m2: null as unknown as Machine,
      requests: [] as Relayed[],
      /** The most of m1's file requests (`file_begin`, `file_chunk`) in flight to m2 at once. */
      mostFlying: 0,
      /** Every line a push opened, in the order they opened. */
      lines: [] as Connection[],
      /** What happens to each of m1's requests to m2 on its way: carried, unless a test says otherwise. */
      around: (_payload: Record<string, unknown>, call: Call, _via: Connection): Promise<Record<string, unknown>> => call(),
    }
    const connection = (to: string): Connection & { failing: Set<(error: MessageError) => void> } => {
      const failing = new Set<(error: MessageError) => void>()
      const c = {
        to, ended: null as MessageError | null, failing,
        end: (error: MessageError) => {
          if (c.ended) return
          c.ended = error
          for (const fail of failing) fail(error)
          failing.clear()
        },
      }
      return c
    }
    /** A line to the machine `target` names, as rpc.ts opens one: `by`'s requests go on it until it is closed, or the
     *  target's signal ends it. */
    const openLine = async (by: () => AgentMessages, target: RpcTarget): Promise<MessagesLine> => {
      const line = connection(target.machineId)
      p.lines.push(line)
      target.signal?.addEventListener('abort', () => line.end(new MessageError('CANCELLED')), { once: true })
      return {
        request: (payload) => (line.ended ? Promise.reject(new NotSentError(line.ended.kind, { code: line.ended.code, ...line.ended.fill })) : new Promise((answered, failed) => {
          line.failing.add(failed)
          relay(by(), target, payload, line).then(answered, failed).finally(() => line.failing.delete(failed))
        })),
        close: () => line.end(new MessageError('CANCELLED')),
      }
    }
    const relay = async (by: AgentMessages, target: RpcTarget, payload: Record<string, unknown>, via = connection(target.machineId)): Promise<Record<string, unknown>> => {
      const to = target.machineId === 'm1' ? p.m1 : target.machineId === 'm2' ? p.m2 : null
      if (!to) throw new MessageError('NO_PEER_LINK')
      const sent: Relayed = { by, to: target.machineId, via, payload }
      p.requests.push(sent)
      const call: Call = async (carried = payload) => {
        // From the other machine of the two, as the relay's record names it.
        const answer = await to.service.requests.agent_messages!(carried, relayed(target.machineId === 'm1' ? 'm2' : 'm1'))
        if (answer.error !== undefined) {
          sent.error = String(answer.error)
          throw refusalOf(answer, false)
        }
        return (sent.answer = answer)
      }
      const file = target.machineId === 'm2' && (payload.action === 'file_begin' || payload.action === 'file_chunk')
      if (file) p.mostFlying = Math.max(p.mostFlying, ++flying)
      try { return await (target.machineId === 'm2' ? p.around(payload, call, via) : call()) } finally { if (file) flying-- }
    }
    const machine = (machineId: string, agents: RegisteredSession[]): Machine => {
      const dir = join(root, machineId)
      mkdirSync(dir)
      setAgentSettingsForTest(dir, { agentMessages: true })
      const delivered: Array<[string, string, string]> = []
      const heard = new Set<(event: TurnDelivery) => void>()
      const core = fakeCore({
        dataDir: dir,
        daemon: { machineId: () => machineId, port: 18473 },
        agents: { live: () => agents, displayName: (s) => (s as unknown as { title: string }).title, terminalAvailable: () => true },
        turns: { deliver: (agentId, text, id) => { delivered.push([agentId, text, id]) }, onDelivery: (l) => { heard.add(l); return () => heard.delete(l) } },
        account: { backend: vi.fn(async () => ({ status: 200, body: { success: true, data: directory } })) },
      })
      const stateDir = join(dir, 'state'), receivedDir = join(dir, 'received')
      const m: Machine = {
        ...cli(async (payload, asker = OWNER_LOCAL) => m.service.requests.agent_messages!(payload, asker)),
        service: null as unknown as AgentMessages, agents, delivered, stateDir, receivedDir,
        deliveryEvent: (event) => { for (const l of heard) l(event) },
        outgoing: () => spooled(stateDir),
        restart: () => {
          m.service?.stop()
          const service: AgentMessages = startAgentMessages(core, { stateDir, inboxRoot: join(dir, 'inbox'), receivedRoot: receivedDir, now: () => Date.now(), answerWaitMs: 0,
            rpc: (target, payload) => relay(service, target, payload), openLine: (target) => openLine(() => service, target) })
          return (m.service = service)
        },
      }
      m.restart()
      live.push(m)
      return m
    }
    p.m1 = machine('m1', [session('lead', '%1', 'codex'), session('api', '%2')])
    p.m2 = machine('m2', [session('phone', '%1')])
    return p
  }
  type Pair = ReturnType<typeof pair>

  /** Every job a push started and its answers run, none of which waits on a timer. */
  const settle = () => vi.advanceTimersByTimeAsync(0)
  /** A request, or its answer, lost on its way: what the relay's line says once its time is up. */
  const lost = (): MessageError => new MessageError('UNCONFIRMED')
  /** m1's requests to m2 that push a file and hand its message over, in the order they went; only `by`'s, if said. */
  const pushed = (p: Pair, by?: AgentMessages): Relayed[] =>
    p.requests.filter((r) => r.to === 'm2' && (!by || r.by === by) && ['file_begin', 'file_chunk', 'deliver'].includes(String(r.payload.action)))
  const indexes = (requests: Relayed[]): unknown[] => requests.filter((r) => r.payload.action === 'file_chunk').map((r) => r.payload.index)
  const range = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, i) => from + i)
  /** What became of the message for phone, as m1's log says. */
  const phoneStatus = async (p: Pair, id: unknown): Promise<DeliveryStatus | undefined> =>
    ((await p.m1.ask({ action: 'history', tabId: 'app' })).messages as Array<{ id: string; statuses: DeliveryStatus[] }>)
      .find((e) => e.id === id)?.statuses.find((s) => s.agentId === 'phone')
  const fileOutbox = (p: Pair) => new MessageStore(p.m1.stateDir).state.fileOutbox
  const received = (p: Pair, id: unknown): string => join(p.m2.receivedDir, String(id), 'build.zip')
  const handedLines = (): string[] => logged.filter((line) => line.startsWith('[agent-files] handed over'))

  it('pushes the file, and its message reaches the pane there only once the file is whole and checked', async () => {
    const p = pair()
    const bytes = randomBytes(MiB)
    // Before each request reaches m2: whether its pane was given anything, and whether the file is there under its name.
    const seen: Array<{ action: unknown; delivered: number; whole: boolean }> = []
    p.around = (payload, call) => {
      const id = (payload.messageId ?? (payload.message as Message | undefined)?.id) as string | undefined
      if (id) seen.push({ action: payload.action, delivered: p.m2.delivered.length, whole: existsSync(received(p, id)) })
      return call()
    }
    const reply = await sendFile(p.m1, '%1', 'phone', bytes)
    expect(reply.recipients).toEqual([{ name: 'phone-phon', state: 'queued' }])
    await settle()
    expect(seen.map((s) => s.action)).toEqual(['file_begin', ...Array(16).fill('file_chunk'), 'deliver'])
    expect(seen.slice(0, -1).filter((s) => s.delivered || s.whole)).toEqual([])
    expect(seen.at(-1)).toEqual({ action: 'deliver', delivered: 0, whole: true })
    expect(indexes(pushed(p))).toEqual(range(0, 16))
    expect(p.m2.delivered).toHaveLength(1)
    expect(p.m2.delivered[0][0]).toBe('phone')
    expect(p.m2.delivered[0][1].endsWith(`\nthe build\nFile: ${received(p, reply.id)} (1.0 MB)`)).toBe(true)
    expect(readFileSync(received(p, reply.id)).equals(bytes)).toBe(true)
    // Handed over: nothing of it is left to send.
    expect(fileOutbox(p)).toEqual([])
    expect(p.m1.outgoing()).toEqual([])
    expect(handedLines()).toEqual([`[agent-files] handed over · ${MiB} bytes · relay · 16 chunks · 0 resent · 0.0 s · ok`])
  })

  it('pushes a file over one line, not a connection a request, and closes it once handed over', async () => {
    const p = pair()
    await sendFile(p.m1, '%1', 'phone', randomBytes(MiB))
    await settle()
    expect(p.m2.delivered).toHaveLength(1)
    // Its begin, its 16 chunks and its message, all on the one line its push opened.
    const push = pushed(p)
    expect(push).toHaveLength(18)
    expect(new Set(push.map((r) => r.via)).size).toBe(1)
    expect(p.lines).toHaveLength(1)
    expect(push[0].via).toBe(p.lines[0])
    expect(p.lines[0].ended).toMatchObject({ code: 'CANCELLED' })
  })

  it('ends a push whose line ends as one try, and opens a new line for the next', async () => {
    const p = pair()
    p.m1.service.start()
    const bytes = randomBytes(MiB)
    let cut = false
    p.around = (payload, call, via) => {
      if (payload.action !== 'file_chunk' || payload.index !== 8 || cut) return call()
      cut = true
      via.end(new MessageError('DISCONNECTED'))
      return Promise.reject(via.ended)
    }
    const reply = await sendFile(p.m1, '%1', 'phone', bytes)
    await settle()
    // What was in flight failed with the line, and nothing more was asked: the message waits for the next try, its tries
    // back to the first since the file got further.
    expect(p.m2.delivered).toEqual([])
    expect(await phoneStatus(p, reply.id)).toMatchObject({ state: 'queued', reason: 'that machine is away: it is handed over once it is back' })
    expect(fileOutbox(p)).toEqual([expect.objectContaining({ messageId: reply.id, tries: 0 })])
    expect(p.lines).toHaveLength(1)
    const tried = pushed(p).length
    await vi.advanceTimersByTimeAsync(TICK_MS)
    // The next try on a line of its own, going on from what m2 holds.
    expect(p.lines).toHaveLength(2)
    const resumed = pushed(p).slice(tried)
    expect(resumed.every((r) => r.via === p.lines[1])).toBe(true)
    expect(resumed[0]).toMatchObject({ payload: { action: 'file_begin' }, answer: { have: 7 } })
    expect(p.lines.map((line) => line.ended?.code)).toEqual(['DISCONNECTED', 'CANCELLED'])
    expect(p.m2.delivered).toHaveLength(1)
    expect(readFileSync(received(p, reply.id)).equals(bytes)).toBe(true)
  })

  it('closes every open line as it stops, and asks nothing more', async () => {
    const p = pair()
    const held: Array<() => void> = []
    p.around = async (payload, call) => {
      if (String(payload.action).startsWith('file_')) await new Promise<void>((go) => held.push(go))
      return call()
    }
    await sendFile(p.m1, '%1', 'phone', randomBytes(MiB), 'a')
    await sendFile(p.m1, '%2', 'phone', randomBytes(MiB), 'b')
    await settle()
    expect(p.lines.map((line) => line.ended)).toEqual([null, null])
    p.m1.service.stop()
    expect(p.lines.map((line) => line.ended?.code)).toEqual(['CANCELLED', 'CANCELLED'])
    const asked = p.requests.length
    for (const go of held.splice(0)) go()
    await settle()
    expect(p.requests).toHaveLength(asked)
    expect(p.m2.delivered).toEqual([])
  })

  it('sends a lost chunk again, not one whose answer was lost, and delivers the message once', async () => {
    const p = pair()
    p.m1.service.start()
    const bytes = randomBytes(MiB)
    const once = new Set<string>()
    const first = (what: string): boolean => !once.has(what) && !!once.add(what)
    p.around = async (payload, call) => {
      // Chunk 5 never reaches m2; chunk 9 and the message do, and their answers are lost on the way back.
      if (payload.action === 'file_chunk' && payload.index === 5 && first('5')) throw lost()
      const answer = await call()
      if ((payload.action === 'file_chunk' && payload.index === 9 && first('9')) || (payload.action === 'deliver' && first('deliver'))) throw lost()
      return answer
    }
    const reply = await sendFile(p.m1, '%1', 'phone', bytes)
    await settle()
    expect(indexes(pushed(p)).filter((index) => index === 5)).toHaveLength(2)
    expect(new Set(indexes(pushed(p)))).toEqual(new Set(range(0, 16)))
    // The message's answer was lost: it waits for m1's next try, its tries back to the first since the file got through.
    expect(p.m2.delivered).toHaveLength(1)
    expect(await phoneStatus(p, reply.id)).toMatchObject({ state: 'queued', reason: 'that machine is away: it is handed over once it is back' })
    expect(fileOutbox(p)).toEqual([expect.objectContaining({ messageId: reply.id, tries: 0 })])
    const tried = pushed(p).length
    await vi.advanceTimersByTimeAsync(TICK_MS)
    // The file whole there and its message known: begun, answered whole, and the message handed over again, taken once.
    expect(pushed(p).slice(tried).map((r) => [r.payload.action, r.answer])).toEqual([['file_begin', { whole: true }], ['deliver', expect.objectContaining({ statuses: expect.any(Array) })]])
    expect(p.m2.delivered).toHaveLength(1)
    expect(readFileSync(received(p, reply.id)).equals(bytes)).toBe(true)
    expect(fileOutbox(p)).toEqual([])
    expect(p.m1.outgoing()).toEqual([])
  })

  it('holds the chunks after a lost one until that one is taken or its request fails, never sending them again meanwhile', async () => {
    // The final review's finding: while a lost chunk's request waited out its 10 s, each chunk after it the machine
    // answered "not taken" was sent again at once, 201 times each over a 50 ms round trip.
    const p = pair()
    const bytes = randomBytes(MiB)
    let lostOnce = false
    const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms) })
    p.around = async (payload, call) => {
      if (payload.action === 'file_chunk' && payload.index === 5 && !lostOnce) {
        lostOnce = true
        // Never reaches m2: the line's own timer ends it at FILE_REQUEST_MS.
        await wait(10_000)
        throw lost()
      }
      if (!String(payload.action).startsWith('file_')) return call()
      await wait(25)
      const answer = await call()
      await wait(25)
      return answer
    }
    const reply = await sendFile(p.m1, '%1', 'phone', bytes)
    await vi.advanceTimersByTimeAsync(30_000)
    const sent = indexes(pushed(p))
    expect(sent.filter((index) => index === 6).length).toBeLessThanOrEqual(2)
    expect(sent.length).toBeLessThanOrEqual(16 + 4)
    expect(p.m2.delivered).toHaveLength(1)
    expect(readFileSync(received(p, reply.id)).equals(bytes)).toBe(true)
  })

  it('waits longer each try for a machine that loses the file mid-way every try, as for one that is away', async () => {
    // The final review's finding: a try counted as getting further when the machine had lost what it took again before
    // the try ended, so the file went again every 5 s for 7 days.
    const p = pair()
    p.m1.service.start()
    const bytes = randomBytes(MiB)
    // As chunk 8 reaches m2, its .part is a folder: the write fails, and m2 drops the file.
    p.around = (payload, call) => {
      if (payload.action === 'file_chunk' && payload.index === 8) {
        const part = join(p.m2.receivedDir, String(payload.messageId), 'build.zip.part')
        rmSync(part)
        mkdirSync(part)
      }
      return call()
    }
    const reply = await sendFile(p.m1, '%1', 'phone', bytes)
    await settle()
    const begins = () => pushed(p).filter((r) => r.payload.action === 'file_begin').length
    expect(begins()).toBe(1)
    expect(pushed(p).find((r) => r.payload.index === 8)?.error).toBe('RECEIVED_UNWRITABLE')
    expect(fileOutbox(p)).toEqual([expect.objectContaining({ messageId: reply.id, tries: 1 })])
    // Its next try 10 s on, not 5; the one after 20 s on.
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(begins()).toBe(1)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(begins()).toBe(2)
    expect(fileOutbox(p)).toEqual([expect.objectContaining({ messageId: reply.id, tries: 2 })])
    await vi.advanceTimersByTimeAsync(3 * TICK_MS)
    expect(begins()).toBe(2)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(begins()).toBe(3)
    expect(p.m2.delivered).toEqual([])
  })

  it('ends a push whose requests keep failing, and goes on later from what the machine holds', async () => {
    const p = pair()
    p.m1.service.start()
    const bytes = randomBytes(MiB)
    let away = true
    p.around = (payload, call) => (away && payload.action === 'file_chunk' && Number(payload.index) >= 4 ? Promise.reject(lost()) : call())
    const reply = await sendFile(p.m1, '%1', 'phone', bytes)
    await settle()
    // Chunks 0-3 went; of the window after them, three failures in a row with nothing taken ended the push, none sent
    // again. It got further, so its tries start again.
    expect(indexes(pushed(p))).toEqual(range(0, 8))
    expect(pushed(p).map((r) => r.payload.action)).not.toContain('deliver')
    expect(await phoneStatus(p, reply.id)).toMatchObject({ state: 'queued', reason: 'that machine is away: it is handed over once it is back' })
    expect(fileOutbox(p)).toEqual([expect.objectContaining({ messageId: reply.id, tries: 0 })])
    away = false
    const tried = pushed(p).length
    await vi.advanceTimersByTimeAsync(TICK_MS)
    const resumed = pushed(p).slice(tried)
    expect(resumed[0]).toMatchObject({ payload: { action: 'file_begin' }, answer: { have: 3 } })
    expect(indexes(resumed)).toEqual(range(4, 16))
    expect(p.m2.delivered).toHaveLength(1)
    expect(readFileSync(received(p, reply.id)).equals(bytes)).toBe(true)
  })

  it('begins a damaged file once more from its first chunk, and fails it when it arrives damaged again', async () => {
    const p = pair()
    const bytes = randomBytes(MiB)
    let damage = 1
    p.around = (payload, call) => {
      if (payload.action !== 'file_chunk' || payload.index !== 3 || damage <= 0) return call()
      damage--
      const data = Buffer.from(String(payload.data), 'base64')
      data[7] ^= 1
      return call({ ...payload, data: data.toString('base64') })
    }
    const once = await sendFile(p.m1, '%1', 'phone', bytes)
    await settle()
    expect(pushed(p).filter((r) => r.payload.action === 'file_begin').map((r) => r.answer)).toEqual([{ have: -1 }, { have: -1 }])
    expect(p.m2.delivered).toHaveLength(1)
    expect(readFileSync(received(p, once.id)).equals(bytes)).toBe(true)
    expect(handedLines()).toEqual([`[agent-files] handed over · ${MiB} bytes · relay · 32 chunks · 16 resent · 0.0 s · ok`])

    // Damaged every time it goes: failed after its second try, with nothing delivered and nothing left to send.
    damage = Infinity
    const twice = await sendFile(p.m1, '%1', 'phone', bytes, 'again')
    await settle()
    expect(await phoneStatus(p, twice.id)).toMatchObject({ state: 'failed', code: 'FILE_CORRUPT', reason: 'the file arrived damaged twice' })
    expect(pushed(p).filter((r) => r.payload.action === 'deliver').map((r) => (r.payload.message as Message).id)).toEqual([once.id])
    expect(p.m2.delivered).toHaveLength(1)
    expect(readdirSync(p.m2.receivedDir)).toEqual([once.id])
    expect(fileOutbox(p)).toEqual([])
    expect(p.m1.outgoing()).toEqual([])
    expect(handedLines().at(-1)).toBe(`[agent-files] handed over · ${MiB} bytes · relay · 32 chunks · 16 resent · 0.0 s · FILE_CORRUPT`)
  })

  it('delivers a message handed over twice once', async () => {
    const p = pair()
    const bytes = randomBytes(2 * CHUNK_BYTES)
    // m1's hand-over as the message went: a daemon stopped before it saved the hand-over's end hands it over again.
    let kept = ''
    p.around = (payload, call) => {
      if (payload.action === 'deliver') kept = readFileSync(join(p.m1.stateDir, 'file-outbox.json'), 'utf8')
      return call()
    }
    const reply = await sendFile(p.m1, '%1', 'phone', bytes)
    await settle()
    expect(p.m2.delivered).toHaveLength(1)
    p.m1.service.stop()
    writeFileSync(join(p.m1.stateDir, 'file-outbox.json'), kept)
    const again = p.m1.restart()
    again.start()
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(pushed(p, again).map((r) => [r.payload.action, r.answer])).toEqual([['file_begin', { whole: true }], ['deliver', expect.objectContaining({ statuses: expect.any(Array) })]])
    expect(p.m2.delivered).toHaveLength(1)
    expect(readFileSync(received(p, reply.id)).equals(bytes)).toBe(true)
    expect(fileOutbox(p)).toEqual([])
  })

  it('fails a machine whose Harness cannot take files, and sends it neither the file nor the message', async () => {
    const p = pair()
    // A daemon from before files answers an action it does not know so (service.ts `unknownAction`).
    p.around = (payload, call) => (String(payload.action).startsWith('file_') ? Promise.reject(new RefusedError('UNKNOWN_ACTION')) : call())
    const reply = await sendFile(p.m1, '%1', 'phone', randomBytes(MiB))
    await settle()
    expect(await phoneStatus(p, reply.id)).toMatchObject({ state: 'failed', code: 'FILE_UNSUPPORTED', reason: 'its computer\'s Harness cannot take files: update Harness on laptop' })
    expect(pushed(p).map((r) => r.payload.action)).toEqual(['file_begin'])
    expect(p.m2.delivered).toEqual([])
    expect(fileOutbox(p)).toEqual([])
    expect(p.m1.outgoing()).toEqual([])
    expect(handedLines()).toEqual([`[agent-files] handed over · ${MiB} bytes · relay · 0 chunks · 0 resent · 0.0 s · FILE_UNSUPPORTED`])
  })

  it('fails a machine for good on what no try changes: no room there, or its copy gone here', async () => {
    const p = pair()
    // 500 MB of received files (sparse) on m2 whose messages it does not hold: none may go to make room.
    for (let i = 0; i < 25; i++) {
      const dir = join(p.m2.receivedDir, `m00000${i.toString(36).padStart(2, '0')}`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'old.bin'), '')
      truncateSync(join(dir, 'old.bin'), LIMITS.fileBytes)
    }
    const full = await sendFile(p.m1, '%1', 'phone', randomBytes(10))
    await settle()
    expect(await phoneStatus(p, full.id)).toMatchObject({ state: 'failed', code: 'RECEIVED_FULL', reason: FILE_REASONS.RECEIVED_FULL })
    // Room again on m2, which reads its received folder afresh as it starts.
    rmSync(p.m2.receivedDir, { recursive: true })
    p.m2.restart()

    // The spool's copy deleted under the push: no chunk can be read.
    p.around = (payload, call) => {
      if (payload.action === 'file_begin') rmSync(join(p.m1.stateDir, 'outgoing', (payload.message as Message).id))
      return call()
    }
    const gone = await sendFile(p.m1, '%1', 'phone', randomBytes(MiB))
    await settle()
    expect(await phoneStatus(p, gone.id)).toMatchObject({ state: 'failed', code: 'FILE_LOST', reason: FILE_REASONS.FILE_LOST })
    expect(pushed(p).map((r) => r.payload.action)).not.toContain('deliver')
    expect(p.m2.delivered).toEqual([])
    expect(fileOutbox(p)).toEqual([])
  })

  it('fails a machine whose disk is full for good, saying so, never that received files wait there', async () => {
    // Its received folder has room: what is full is the disk under it. Read as RECEIVED_FULL, its sender was told 500 MB
    // of received files waited to be read there.
    const p = pair()
    p.around = (payload, call) => {
      if (payload.action === 'file_chunk') disk.full = 'ENOSPC'
      return call()
    }
    const reply = await sendFile(p.m1, '%1', 'phone', randomBytes(MiB))
    await settle()
    expect(await phoneStatus(p, reply.id)).toMatchObject({ state: 'failed', code: 'DISK_FULL', reason: 'its computer\'s disk is full' })
    expect(pushed(p).map((r) => r.payload.action)).not.toContain('deliver')
    expect(p.m2.delivered).toEqual([])
    expect(fileOutbox(p)).toEqual([])
  })

  it('a final file code with no reason of its own is told in the table\'s line (#5378)', async () => {
    const p = pair()
    p.around = (payload, call) => (payload.action === 'file_begin' ? Promise.reject(new RefusedError('REFUSED', { code: 'INVALID_FILE' })) : call())
    const reply = await sendFile(p.m1, '%1', 'phone', randomBytes(MiB))
    await settle()
    expect(await phoneStatus(p, reply.id)).toMatchObject({ state: 'failed', code: 'INVALID_FILE', reason: 'That is not a file\'s name, size and SHA-256.' })
    expect(pushed(p).map((r) => r.payload.action)).toEqual(['file_begin'])
  })

  it('has at most 4 file requests in flight to a machine, whatever files go to it', async () => {
    const p = pair()
    const held: Array<() => void> = []
    p.around = async (payload, call) => {
      if (String(payload.action).startsWith('file_')) await new Promise<void>((go) => held.push(go))
      return call()
    }
    const a = randomBytes(MiB), b = randomBytes(MiB)
    const first = await sendFile(p.m1, '%1', 'phone', a, 'a')
    const second = await sendFile(p.m1, '%2', 'phone', b, 'b')
    await settle()
    while (held.length) {
      held.shift()!()
      await settle()
    }
    expect(p.mostFlying).toBe(FILE_IN_FLIGHT)
    expect(p.m2.delivered).toHaveLength(2)
    expect(readFileSync(received(p, first.id)).equals(a)).toBe(true)
    expect(readFileSync(received(p, second.id)).equals(b)).toBe(true)
  })

  it('fails a file whose machine was away for 7 days, and deletes its copy', async () => {
    const p = pair()
    p.m1.service.start()
    p.around = () => Promise.reject(new MessageError('DISCONNECTED'))
    // Its machine never answered who it is: it is named as one whose computer has not told its name.
    const reply = await sendFile(p.m1, '%1', 'harness-phon', randomBytes(MiB))
    await settle()
    expect(await phoneStatus(p, reply.id)).toMatchObject({ state: 'queued', reason: 'that machine is away: it is handed over once it is back' })
    expect(fileOutbox(p)).toEqual([expect.objectContaining({ messageId: reply.id, tries: 1 })])
    expect(p.m1.outgoing()).toEqual([reply.id])
    vi.setSystemTime(Date.now() + LIMITS.expiry)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(await phoneStatus(p, reply.id)).toMatchObject({ state: 'failed', code: 'FILE_EXPIRED', reason: FILE_REASONS.FILE_EXPIRED })
    expect(p.m1.outgoing()).toEqual([])
    expect(fileOutbox(p)).toEqual([])
    expect(pushed(p).map((r) => r.payload.action)).not.toContain('deliver')
    expect(handedLines()).toEqual([expect.stringMatching(new RegExp(`^\\[agent-files\\] handed over · ${MiB} bytes · relay · 0 chunks · 0 resent · \\d+\\.\\d s · FILE_EXPIRED$`))])
  })

  it('begins a file a machine keeps forgetting at most 3 times a try, then waits for its next try', async () => {
    const p = pair()
    p.around = (payload, call) => (payload.action === 'file_chunk' ? Promise.reject(new RefusedError('FILE_NOT_BEGUN')) : call())
    const reply = await sendFile(p.m1, '%1', 'phone', randomBytes(MiB))
    await settle()
    expect(pushed(p).filter((r) => r.payload.action === 'file_begin')).toHaveLength(3)
    expect(pushed(p).map((r) => r.payload.action)).not.toContain('deliver')
    expect(await phoneStatus(p, reply.id)).toMatchObject({ state: 'queued' })
    expect(fileOutbox(p)).toEqual([expect.objectContaining({ messageId: reply.id, tries: 1 })])
  })

  it('sends the file again from its first chunk to a machine that restarted mid-file, and its message reaches the pane once', async () => {
    // The plan's Review Focus 2: a receiver that restarts forgets its transfer, and takes the file again from chunk 0.
    const p = pair()
    const bytes = randomBytes(MiB)
    let restarted = false
    p.around = (payload, call) => {
      if (payload.action === 'file_chunk' && payload.index === 8 && !restarted) {
        restarted = true
        p.m2.restart()
      }
      return call()
    }
    const reply = await sendFile(p.m1, '%1', 'phone', bytes)
    await settle()
    const begins = pushed(p).filter((r) => r.payload.action === 'file_begin')
    expect(begins.map((r) => r.answer)).toEqual([{ have: -1 }, { have: -1 }])
    expect(indexes(pushed(p).slice(pushed(p).indexOf(begins[1])))).toEqual(range(0, 16))
    expect(p.m2.delivered).toHaveLength(1)
    expect(p.m2.delivered[0][1].endsWith(`\nFile: ${received(p, reply.id)} (1.0 MB)`)).toBe(true)
    expect(readFileSync(received(p, reply.id)).equals(bytes)).toBe(true)
    expect(readdirSync(join(p.m2.receivedDir, String(reply.id)))).toEqual(['build.zip'])
  })

  it('begins the file again when the machine restarted between its last chunk and the message', async () => {
    const p = pair()
    const bytes = randomBytes(2 * CHUNK_BYTES)
    let restarted = false
    p.around = (payload, call) => {
      if (payload.action === 'deliver' && !restarted) {
        restarted = true
        p.m2.restart()
      }
      return call()
    }
    const reply = await sendFile(p.m1, '%1', 'phone', bytes)
    await settle()
    // Its file not whole there any more (FILE_INCOMPLETE): begun again from chunk 0, and the message then taken once.
    expect(pushed(p).map((r) => [r.payload.action, r.error ?? r.answer])).toEqual([
      ['file_begin', { have: -1 }], ['file_chunk', { have: 0 }], ['file_chunk', { whole: true }], ['deliver', 'FILE_INCOMPLETE'],
      ['file_begin', { have: -1 }], ['file_chunk', { have: 0 }], ['file_chunk', { whole: true }], ['deliver', expect.objectContaining({ statuses: expect.any(Array) })],
    ])
    expect(p.m2.delivered).toHaveLength(1)
    expect(readFileSync(received(p, reply.id)).equals(bytes)).toBe(true)
    expect(fileOutbox(p)).toEqual([])
  })

  it('goes on from what the machine holds once the sender restarted mid-file, sending no chunk it has again', async () => {
    // The plan's Review Focus 3.
    const p = pair()
    const bytes = randomBytes(MiB)
    const before = p.m1.service
    let stoppedAt = -1
    p.around = async (payload, call) => {
      const answer = await call()
      if (payload.action === 'file_chunk' && payload.index === 8 && stoppedAt < 0) {
        before.stop()
        stoppedAt = p.requests.length
      }
      return answer
    }
    const reply = await sendFile(p.m1, '%1', 'phone', bytes)
    await settle()
    // Stopped, it asks nothing more.
    expect(stoppedAt).toBeGreaterThan(0)
    expect(p.requests.slice(stoppedAt).filter((r) => r.by === before)).toEqual([])
    expect(p.m2.delivered).toEqual([])
    const after = p.m1.restart()
    after.start()
    await vi.advanceTimersByTimeAsync(TICK_MS)
    const resumed = pushed(p, after)
    const have = (resumed[0].answer as { have: number }).have
    expect(have).toBeGreaterThanOrEqual(8)
    expect(indexes(resumed)).toEqual(range(have + 1, 16))
    expect(resumed.at(-1)!.payload.action).toBe('deliver')
    expect(p.m2.delivered).toHaveLength(1)
    expect(readFileSync(received(p, reply.id)).equals(bytes)).toBe(true)
    expect(p.m1.outgoing()).toEqual([])
  })

  it('delivers an empty file at its first request, with no chunk', async () => {
    // The plan's Review Focus 4.
    const p = pair()
    const reply = await sendFile(p.m1, '%1', 'phone', Buffer.alloc(0))
    await settle()
    expect(pushed(p).map((r) => [r.payload.action, r.answer])).toEqual([['file_begin', { whole: true }], ['deliver', expect.objectContaining({ statuses: expect.any(Array) })]])
    expect(p.m2.delivered[0][1].endsWith(`\nFile: ${received(p, reply.id)} (0 B)`)).toBe(true)
    expect(p.m1.outgoing()).toEqual([])
    expect(handedLines()).toEqual(['[agent-files] handed over · 0 bytes · relay · 0 chunks · 0 resent · 0.0 s · ok'])
  })

  describe('after a release without files ran on the sender mid-file', () => {
    // The plan's Review Focus 6 (call 16): it kept no hand-over of the file message and took `file` off it.
    async function downgraded(p: Pair, bytes: Buffer): Promise<string> {
      const before = p.m1.service
      p.around = async (payload, call) => {
        const answer = await call()
        if (payload.action === 'file_chunk' && payload.index === 8) before.stop()
        return answer
      }
      const reply = await sendFile(p.m1, '%1', 'phone', bytes)
      await settle()
      savedByReleaseWithoutFiles(p.m1.stateDir)
      return reply.id as string
    }

    it('goes on with the file once upgraded, and never delivers its text alone', async () => {
      const p = pair()
      const bytes = randomBytes(MiB)
      const id = await downgraded(p, bytes)
      expect(p.m2.delivered).toEqual([])
      p.m1.restart().start()
      await vi.advanceTimersByTimeAsync(TICK_MS)
      expect(p.m2.delivered).toHaveLength(1)
      expect(p.m2.delivered[0][1].endsWith(`\nthe build\nFile: ${received(p, id)} (1.0 MB)`)).toBe(true)
      expect(readFileSync(received(p, id)).equals(bytes)).toBe(true)
      expect(p.m1.outgoing()).toEqual([])
    })

    it('fails the file once 7 days old, sending nothing more', async () => {
      const p = pair()
      const id = await downgraded(p, randomBytes(MiB))
      vi.setSystemTime(Date.now() + LIMITS.expiry)
      p.m1.restart().start()
      await vi.advanceTimersByTimeAsync(TICK_MS)
      expect(await phoneStatus(p, id)).toMatchObject({ state: 'failed', code: 'FILE_EXPIRED', reason: FILE_REASONS.FILE_EXPIRED })
      expect(p.m1.outgoing()).toEqual([])
      expect(pushed(p).map((r) => r.payload.action)).not.toContain('deliver')
      expect(p.m2.delivered).toEqual([])
    })
  })

  it('writes no file name, content, message id or machine id into a log line', async () => {
    const p = pair()
    p.m1.service.start()
    vi.spyOn(console, 'warn').mockImplementation((line: unknown) => { logged.push(String(line)) })
    const content = Buffer.from('quarterly-roadmap-secret '.repeat(50_000))
    const once = new Set<string>()
    const first = (what: string): boolean => !once.has(what) && !!once.add(what)
    p.around = async (payload, call) => {
      if (payload.action === 'file_chunk' && payload.index === 2 && first('lose')) throw lost()
      if (payload.action === 'file_chunk' && payload.index === 3 && first('damage')) {
        const data = Buffer.from(String(payload.data), 'base64')
        data[0] ^= 1
        return call({ ...payload, data: data.toString('base64') })
      }
      const answer = await call()
      if (payload.action === 'deliver' && first('deliver')) throw lost()
      return answer
    }
    const reply = await sendFile(p.m1, '%1', 'phone', content, 'the plan', 'roadmap-q3.pdf')
    await settle()
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(p.m2.delivered).toHaveLength(1)
    expect(handedLines()).toHaveLength(1)
    const secrets = ['roadmap-q3', content.subarray(0, 16).toString(), String(reply.id), 'm1', 'm2']
    expect(logged.filter((line) => secrets.some((secret) => line.includes(secret)))).toEqual([])
  })

  /* A text message (#5299): what becomes of it on m2 comes back to m1 by m2's push, never by m1's ask. */
  const asked = (p: Pair, action: string): Relayed[] => p.requests.filter((r) => r.payload.action === action)

  it('a status reaches the sender with no ask: the receiver pushes it', async () => {
    const p = pair()
    p.m1.service.start()
    const sent = await p.m1.ask({ action: 'send', pane: '%1', to: 'phone', text: 'the build is green' })
    await settle()
    expect(sent.recipients).toEqual([{ name: 'phone-phon', state: 'queued' }])
    expect(asked(p, 'deliver')).toEqual([expect.objectContaining({ answer: expect.objectContaining({ statuses: [expect.objectContaining({ state: 'queued' })] }) })])
    // phone is working: its typed attempt goes back to the hook, and phone reads its messages itself (`harness send` alone).
    p.m2.deliveryEvent({ deliveryId: p.m2.delivered[0][2], sessionId: 'phone', state: 'rejected', reason: 'team_waiting_idle' })
    await p.m2.ask({ action: 'send', pane: '%1' })
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(await phoneStatus(p, sent.id)).toMatchObject({ state: 'delivered', via: 'read' })
    expect(asked(p, 'status')).toEqual([])
    // One push, to the machine that sent it, with its last status alone.
    expect(asked(p, 'status_changed')).toEqual([expect.objectContaining({ by: p.m2.service, to: 'm1', answer: { ok: true } })])
    expect(asked(p, 'status_changed')[0].payload.statuses).toEqual([{ messageId: sent.id, machineId: 'm2', agentId: 'phone', state: 'delivered', via: 'read', at: expect.any(Number) }])
  })

  it('a file hand-over\'s answer a newer push overtook keeps the push\'s words', async () => {
    const p = pair()
    // m2 takes the message; then a dialog opens in phone's pane, and m2's push of it lands before the hand-over's
    // answer.
    p.around = async (payload, call) => {
      const answer = await call()
      if (payload.action === 'deliver') {
        const statuses = [{ messageId: (payload.message as Message).id, agentId: 'phone', state: 'queued', code: 'DIALOG_OPEN' }]
        await p.m1.service.requests.agent_messages!({ action: 'status_changed', statuses }, relayed('m2'))
      }
      return answer
    }
    const reply = await sendFile(p.m1, '%1', 'phone', randomBytes(MiB))
    await settle()
    expect(p.m2.delivered).toHaveLength(1)
    expect(await phoneStatus(p, reply.id)).toMatchObject({ state: 'queued', code: 'DIALOG_OPEN' })
  })

  it('pushes a delivery the mailbox ends at 7 days, EXPIRED, which its sender tells in its own line', async () => {
    const p = pair()
    // phone's harness stops as its message reaches m2: it waits there, saying why in m2's words, which m1 never keeps
    // (#5446), and their code, by which m1 says the same words (#5463).
    p.around = (payload, call) => {
      if (payload.action === 'deliver') p.m2.agents.length = 0
      return call()
    }
    const sent = await p.m1.ask({ action: 'send', pane: '%1', to: 'phone', text: 'the build is green' })
    await settle()
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(await phoneStatus(p, sent.id)).toEqual({ messageId: sent.id, machineId: 'm2', agentId: 'phone', state: 'queued', code: 'STOPPED',
      reason: 'its harness is stopped', at: expect.any(Number) })
    // m2's mailbox looks every PUMP_MS from its start.
    p.m2.service.start()
    vi.setSystemTime(Date.now() + LIMITS.expiry)
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(await phoneStatus(p, sent.id)).toMatchObject({ state: 'failed', code: 'EXPIRED', reason: 'Not delivered in 7 days.' })
    expect(asked(p, 'status')).toEqual([])
  })
})
