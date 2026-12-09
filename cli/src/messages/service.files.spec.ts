import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TurnDelivery } from '../core/api.js'
import type { RegisteredSession } from '../lib/registry.js'
import { setAgentSettingsForTest, signedOutForTest } from '../testing/agentSettings.js'
import { fakeCore } from '../testing/fakeCore.js'
import { FILE_REASONS } from './files.js'
import { CHUNK_BYTES, LIMITS } from './model.js'
import type { Rpc } from './rpc.js'
import { REMOTE_STATUS_MS, startAgentMessages, TICK_MS } from './service.js'
import { MessageStore } from './store.js'

/* `harness send --file` on the sender's machine (docs/plans/2026-12-09-send-file-design.md, Task 8 of its plan): the CLI
 * streams the file to the service (`file_begin`, `file_chunk`, then `send` naming the transfer), which spools it,
 * delivers it to this machine's recipients with a `File:` line, and keeps a hand-over apart for every other machine. */

let root: string
let logged: string[]
beforeEach(() => {
  vi.useFakeTimers()
  root = mkdtempSync(join(tmpdir(), 'agent-files-'))
  setAgentSettingsForTest(root, { agentMessages: true })
  logged = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); signedOutForTest() })

const OWNER_LOCAL = { local: true, owner: true }
const OWNER_REMOTE = { local: false, owner: true }
const MiB = 1024 * 1024
const session = (agentId: string, pane: string, engine = 'claude') =>
  ({ agentId, sessionId: `s-${agentId}`, engine, cwd: `/work/${agentId}`, tmuxPane: pane, runtimes: [{ backend: 'tmux', paneId: pane }], active: true, title: agentId }) as unknown as RegisteredSession
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
/** The time a person reads in a refusal: this computer's clock, hours and minutes. */
const clock = (at: number): string => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

/** lead and api on this machine (m1), and in the tab with them each harness of `remote`, one a machine: phone on m2
 *  unless said. */
function setup(remote: Array<{ machineId: string; agentId: string }> = [{ machineId: 'm2', agentId: 'phone' }]) {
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
    if (payload.action === 'who') return { agents: remote.filter((r) => r.machineId === target.machineId).map((r) => ({ agentId: r.agentId, name: r.agentId, engine: 'claude' })) }
    return { statuses: [] }
  }
  const core = fakeCore({
    dataDir: root,
    daemon: { machineId: () => 'm1', port: 18473 },
    agents: { live: () => agents, displayName: (s) => (s as unknown as { title: string }).title, terminalAvailable: () => true },
    turns: {
      deliver: (agentId, text, id) => { delivered.push([agentId, text, id]) },
      onDelivery: (listener) => { deliveryListeners.add(listener); return () => deliveryListeners.delete(listener) },
    },
    account: { backend: vi.fn(async () => ({ status: 200, body: { success: true, data: directory } })) },
  })
  const stateDir = join(root, 'state')
  const receivedDir = join(root, 'received')
  const service = startAgentMessages(core, { stateDir, inboxRoot: join(root, 'inbox-root'), receivedRoot: receivedDir, rpc, now: () => Date.now() })
  const ask = (payload: Record<string, unknown>, asker = OWNER_LOCAL) => service.requests.agent_messages!(payload, asker)
  return {
    service, ask, delivered, rpcCalls, stateDir, receivedDir,
    /** What is in the sender's spool, `<state>/outgoing`: nothing before the first file. */
    outgoing: (): string[] => (existsSync(join(stateDir, 'outgoing')) ? readdirSync(join(stateDir, 'outgoing')) : []),
    deliveryEvent: (event: TurnDelivery) => { for (const l of deliveryListeners) l(event) },
    /** The CLI's first request for a file (command.ts). */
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
type Setup = ReturnType<typeof setup>

/** `harness send <to> "<text>" --file`, as the CLI does it: `file_begin`, every chunk, then `send` naming the transfer. */
async function sendFile(t: Setup, pane: string, to: string, bytes: Buffer, text = 'the build'): Promise<Record<string, unknown>> {
  const begun = await t.begin(pane, to, bytes)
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
    expect(reply).toMatchObject({ tab: 'app', recipients: [{ name: 'api', state: 'queued' }] })
    const id = reply.id as string
    const path = join(t.receivedDir, id, 'build.zip')
    expect(t.delivered).toHaveLength(1)
    expect(t.delivered[0][0]).toBe('api')
    expect(t.delivered[0][1]).toMatch(new RegExp(`\\[${id} from lead · Codex · studio\\]\\nthe build\\nFile: .+$`))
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
    expect(recent).toEqual([expect.objectContaining({ id, from: 'lead', unread: true, text: `the build\nFile: ${join(t.receivedDir, id, 'build.zip')} (1.0 MB)` })])
    // Its sender reads its own words, with no path of this machine's received folder.
    const sent = (await t.ask({ action: 'send', pane: '%1' })).recent as Array<Record<string, unknown>>
    expect(sent).toEqual([expect.objectContaining({ id, to: ['api'], text: 'the build' })])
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
    expect(logged).toEqual(['UNKNOWN_RECIPIENT', 'NOT_A_HARNESS', 'FILE_TOO_LARGE', 'INVALID_FILE'].map((code) => `[agent-files] refused · ${code}`))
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
    for (let i = 0; i < 3; i++) expect((await sendFile(t, '%1', 'r2', big)).recipients).toEqual([{ name: 'r2', state: 'queued' }])
    // Two at once both fit when they begin; only one fits when they are sent: the budget is looked at again.
    const a = await t.begin('%1', 'r2', big), b = await t.begin('%1', 'r2', big)
    expect(await t.chunks('%1', a.transfer, big)).toEqual({ ok: true })
    expect(await t.chunks('%1', b.transfer, big)).toEqual({ ok: true })
    expect((await t.ask({ action: 'send', pane: '%1', to: 'r2', text: 'a', transfer: a.transfer })).recipients).toEqual([{ name: 'r2', state: 'queued' }])
    const late = await t.ask({ action: 'send', pane: '%1', to: 'r2', text: 'b', transfer: b.transfer })
    const refusal = `This harness sent 100 MB of files into this tab in 10 minutes. This file fits again at ${clock(start + LIMITS.window)} (in 10 min).`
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
    expect(reply.recipients).toEqual([{ name: 'api', state: 'queued' }])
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
    expect(store.state.fileOutbox).toEqual([expect.objectContaining({ messageId: id, machineId: 'm2', tries: 0, file: { name: 'build.zip', size: MiB, sha256: sha(bytes) } })])
    expect(t.rpcCalls.filter(([, payload]) => JSON.stringify(payload).includes(id))).toEqual([])
    expect(reply.recipients).toEqual([{ name: 'api', state: 'queued' }, { name: 'phone', state: 'queued' }])
    t.service.stop()
  })

  it('fails this machine\'s recipients when its received folder holds only files still waiting, with nothing typed', async () => {
    const t = setup()
    // 500 MB of received files (sparse) whose messages this machine does not hold: none may be deleted to make room.
    for (let i = 0; i < 25; i++) {
      const dir = join(t.receivedDir, `m00000${i.toString(36).padStart(2, '0')}`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'old.bin'), '')
      truncateSync(join(dir, 'old.bin'), LIMITS.fileBytes)
    }
    const reply = await sendFile(t, '%1', 'api', randomBytes(10))
    expect(reply.recipients).toEqual([{ name: 'api', state: 'failed', reason: FILE_REASONS.RECEIVED_FULL, code: 'RECEIVED_FULL' }])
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
  /** Another machine's requests, over the paired relay. */
  const begin = (t: Setup, message: unknown) => t.ask({ action: 'file_begin', message }, OWNER_REMOTE)
  const chunk = (t: Setup, messageId: string, index: number, data: string) => t.ask({ action: 'file_chunk', messageId, index, data }, OWNER_REMOTE)
  const deliver = (t: Setup, message: unknown) => t.ask({ action: 'deliver', message }, OWNER_REMOTE)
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
    expect(t.delivered[0][1]).toMatch(new RegExp(`\\[${message.id} from phone · [^\\]\\n]+\\]\\nthe build\\nFile: .+$`))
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
    expect(await t.ask({ action: 'file_chunk', messageId: message.id, index: 0, data: bytes.toString('base64') }, OWNER_REMOTE)).toMatchObject({ error: 'FILE_NOT_BEGUN' })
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

  it('refuses a file while its received folder holds only files still waiting', async () => {
    const t = setup()
    // 500 MB of received files (sparse) whose messages this machine does not hold: none may be deleted to make room.
    for (let i = 0; i < 25; i++) {
      const dir = join(t.receivedDir, `m00000${i.toString(36).padStart(2, '0')}`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'old.bin'), '')
      truncateSync(join(dir, 'old.bin'), LIMITS.fileBytes)
    }
    const message = incoming(randomBytes(10))
    expect(await begin(t, message)).toMatchObject({ error: 'RECEIVED_FULL' })
    expect(existsSync(join(t.receivedDir, message.id))).toBe(false)
    expect(readdirSync(t.receivedDir)).toHaveLength(25)
    expect(await deliver(t, message)).toMatchObject({ error: 'FILE_INCOMPLETE' })
    expect(t.delivered).toEqual([])
    expect(receivedLines()).toEqual(['[agent-files] received · 10 bytes · relay · 0.0 s · RECEIVED_FULL'])
  })

  it('forgets the oldest file begun and never finished once more are arriving than messages may wait here', async () => {
    const t = setup()
    const bytes = randomBytes(10)
    const ids = Array.from({ length: LIMITS.waiting + 1 }, (_, i) => `m${i.toString(36).padStart(7, '0')}`)
    for (const id of ids) expect(await begin(t, incoming(bytes, id))).toEqual({ have: -1 })
    // The first is forgotten with its .part: its sender begins it again if it still means to send it.
    expect(await chunk(t, ids[0], 0, bytes.toString('base64'))).toMatchObject({ error: 'FILE_NOT_BEGUN' })
    expect(existsSync(join(t.receivedDir, ids[0]))).toBe(false)
    expect(await chunk(t, ids[1], 0, bytes.toString('base64'))).toEqual({ whole: true })
    expect(await begin(t, incoming(bytes, ids[0]))).toEqual({ have: -1 })
  })
})
