/**
 * Share with write permission (#5035), end to end through the real backend: a Can control guest drives the owner's
 * pane as one more of the owner's apps does, under the core's lease, pastes and drops files as the owner's own remote
 * panes do, and loses it at once when the owner switches the invitation to Can view, an upload halfway included.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { TerminalBinaryKind } from '../src/lib/terminalBinary.js'
import { until } from './harness/daemon.js'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { account, signIn, startRealBackend, type RealBackend } from './harness/realBackend.js'

const alice = account('alice'), bob = account('bob')
let backend: RealBackend
/** An upload's chunk, as the Desktop cuts a dropped file and the core takes it (terminalStreamManager.ts
 *  `UPLOAD_CHUNK_BYTES`). */
const CHUNK = 256 * 1024

/** `terminal_open`, answered by `terminal_ready` or `terminal_error` for the same request. */
async function open(client: LocalClient, payload: Record<string, unknown>): Promise<Frame> {
  const requestId = randomUUID()
  const answer = client.next(f => (f.type === 'terminal_ready' || f.type === 'terminal_error')
    && f.payload?.requestId === requestId, 30_000, 'terminal_ready')
  client.send('terminal_open', { requestId, protocolVersion: 3, cols: 100, rows: 30, ...payload })
  return answer
}
const type = (client: LocalClient, streamId: string, seq: number, keys: string) =>
  client.sendBinary({ kind: TerminalBinaryKind.input, streamId, seq, compressed: false, bytes: Buffer.from(keys, 'utf8') })
/** A dropped file's upload begun as the Desktop begins it, answered before any chunk goes. */
async function beginUpload(client: LocalClient, streamId: string, filename: string, totalBytes: number): Promise<Frame> {
  const answer = client.next(f => f.type === 'terminal_chunked_upload_begin_result' && f.payload?.streamId === streamId,
    30_000, 'terminal_chunked_upload_begin_result')
  client.send('terminal_chunked_upload_begin', { streamId, uploadKind: 'file', totalBytes, filename })
  return answer
}
/** Chunk `index` of `file`, its `seq` the chunk's index. */
const chunk = (client: LocalClient, streamId: string, file: Buffer, index: number) => client.sendBinary({
  kind: TerminalBinaryKind.pasteFile, streamId, seq: index, compressed: false, bytes: file.subarray(index * CHUNK, (index + 1) * CHUNK) })
const closed = (client: LocalClient, streamId: string) => client.waitFor(f => f.type === 'terminal_closed'
  && f.payload?.streamId === streamId, 30_000, 'terminal_closed')

describe.skipIf(!process.env.HARNESS_E2E_SERVICES_DIR)('share with write permission', () => {
  beforeAll(async () => { backend = await startRealBackend([alice, bob], () => {}) }, 180_000)
  afterAll(async () => { await backend?.stop() })

  it('a write guest drives the owner\'s pane, and loses it at once', async () => {
    const A = await signIn(backend, alice), B = await signIn(backend, bob)
    await until('alice machine running', async () => {
      const ms = (await backend.api(alice, '/api/machines')).body.data.machines
      return ms.length === 1 && ms[0].machineId === A.machineId && ms[0].status === 'running'
    }, 60_000, 200)
    const cwd = join(A.daemon.projectsDir, 'shared'); mkdirSync(cwd, { recursive: true })
    const created = await A.client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    const agentId = created.agent.id as string
    const agent = await until('the harness to bind its conversation', async () => {
      const row = (await A.client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }))
        .agents.find(a => a.id === agentId)
      return row?.sessionId && row.status === 'active' ? row : null
    }, 60_000, 500)
    const pane = agent.tmuxPane as string

    // 1. A write invitation: Bob's window connects writable.
    const inv = await A.client.request('harness_share_invite', { agentId, emails: [bob.email], days: 7, permission: 'write' })
    const share = inv.shares[0]
    expect(share.pending).toBeFalsy()
    const guest = await LocalClient.connect(B.daemon, { tcp: true, machineId: A.machineId, shareId: share.id })
    expect(guest.frames.find(f => f.type === 'connected')?.payload?.readOnly).toBe(false)

    // 2. An open with no takeover key (an older Desktop) is read, whatever the grant: its keystrokes reach nothing.
    const keyless = payloadOf(await open(guest, { agentId }))
    expect(keyless.readOnly).toBe(true)
    type(guest, keyless.streamId, 0, 'echo keyless-no\r')
    guest.send('terminal_close', { streamId: keyless.streamId })
    // `takeover: false` with nobody holding the pane: Bob holds it, and types into it.
    const shared = payloadOf(await open(guest, { agentId, takeover: false }))
    expect(shared.readOnly).toBe(false)
    type(guest, shared.streamId, 0, 'echo shared-ok\r')
    // The later keystrokes order the earlier ones: once shared-ok shows, keyless-no would have too.
    const screen = await until('shared-ok in alice\'s pane', async () => {
      const now = await A.daemon.capture(pane)
      return now.includes('shared-ok') ? now : null
    }, 45_000, 200)
    expect(screen).not.toContain('keyless-no')

    // 3. Alice's own app takes the pane; Bob is told who took it, watches, and takes it back.
    const aliceOpen = payloadOf(await open(A.client, { agentId, client: { kind: 'desktop', name: 'Alice Mac' } }))
    expect(aliceOpen.readOnly).toBe(false)
    const lost = payloadOf(await closed(guest, shared.streamId))
    expect(lost.code).toBe('TERMINAL_TAKEN_OVER')
    expect(lost.takenBy?.name).toBe('Alice Mac')
    const watching = payloadOf(await open(guest, { agentId, takeover: false }))
    expect(watching.readOnly).toBe(true)
    expect(watching.heldBy?.name).toBe('Alice Mac')
    const taken = payloadOf(await open(guest, { agentId, takeover: true }))
    expect(taken.readOnly).toBe(false)
    const aliceLost = payloadOf(await closed(A.client, aliceOpen.streamId))
    expect(aliceLost.takenBy).toMatchObject({ kind: 'guest', name: 'bob' })

    // 4. The control history: Bob holds it now; his first hold ended when Alice Mac took it.
    const listed = await A.client.request('harness_share_list', { agentId, history: share.id })
    const row = listed.shares.find((s: { id: string }) => s.id === share.id)
    expect(row.permission).toBe('write')
    const spans = listed.history.spans as Array<{ until: number | null; end: string | null; by?: string }>
    expect(spans[0]).toMatchObject({ until: null, end: null })
    expect(spans[1]).toMatchObject({ end: 'taken', by: 'Alice Mac' })

    // 5. Bob pastes and drops a file as Alice's own remote panes do (#5035). A paste of 300 KiB crosses the guest path
    // in pieces and reaches the agent as one paste: the engine shows one placeholder counting every line of it.
    const text = `${'a'.repeat(63)}\n`.repeat(4800) + 'bob-paste-end'
    guest.sendBinary({ kind: TerminalBinaryKind.paste, streamId: taken.streamId, seq: 0, compressed: false, bytes: Buffer.from(text, 'utf8') })
    await until('the paste in alice\'s composer', async () => (await A.daemon.capture(pane)).includes('[Pasted text #1 +4800 lines]'), 45_000, 200)
    type(guest, taken.streamId, 0, '\r')
    await until('the paste\'s end in alice\'s pane', async () => (await A.daemon.capture(pane)).includes('bob-paste-end'), 45_000, 200)
    // A 1 MiB file, its four chunks sent at once as the Desktop sends four ahead: written whole in Alice's paste-drops,
    // and its path pasted, which Bob sends.
    const file = randomBytes(4 * CHUNK)
    expect(payloadOf(await beginUpload(guest, taken.streamId, 'bob-drop.bin', file.length)).accepted).toBe(true)
    const dropped = guest.next(f => f.type === 'terminal_paste_file_result' && f.payload?.streamId === taken.streamId,
      60_000, 'terminal_paste_file_result')
    for (let index = 0; index < 4; index++) chunk(guest, taken.streamId, file, index)
    const path = String(payloadOf(await dropped).path)
    expect(dirname(path)).toBe(join(A.daemon.dataDir, 'paste-drops'))
    expect(readFileSync(path).equals(file)).toBe(true)
    const sent = A.client.next(f => f.type === 'turn_started' && f.agentId === agentId && f.payload?.userMessage === path,
      45_000, 'the dropped file\'s path as a prompt')
    type(guest, taken.streamId, 1, '\r')
    await sent

    // 6. Switched to Can view, no expiry given, while Bob drops another file, two of its four chunks in Alice's daemon:
    // Bob loses the pane at once, the invitation keeps its expiry, and nothing Bob sends, types or opens after reaches
    // the pane: the file is never written. A second window of Bob's, open before the switch and holding no stream, is
    // never told WRITE_REMOVED: its relay still sends a Take control, and the server or the owner refuses it.
    const second = await LocalClient.connect(B.daemon, { tcp: true, machineId: A.machineId, shareId: share.id })
    expect(second.frames.find(f => f.type === 'connected')?.payload?.readOnly).toBe(false)
    const late = randomBytes(4 * CHUNK)
    expect(payloadOf(await beginUpload(guest, taken.streamId, 'bob-late.bin', late.length)).accepted).toBe(true)
    const halfway = guest.next(f => f.type === 'terminal_chunked_upload_progress' && f.payload?.streamId === taken.streamId
      && f.payload?.bytesWritten === 2 * CHUNK, 30_000, 'two chunks written')
    chunk(guest, taken.streamId, late, 0); chunk(guest, taken.streamId, late, 1)
    await halfway
    const revoked = closed(guest, taken.streamId)
    const switched = await A.client.request('harness_share_invite', { agentId, emails: [bob.email], permission: 'read' })
    expect(payloadOf(await revoked).code).toBe('WRITE_REMOVED')
    expect(switched.shares.find((s: { id: string }) => s.id === share.id)).toMatchObject({ permission: 'read', expiresAt: share.expiresAt })
    chunk(guest, taken.streamId, late, 2); chunk(guest, taken.streamId, late, 3)
    type(guest, taken.streamId, 2, 'echo after-read\r')
    expect(payloadOf(await open(guest, { agentId, takeover: true })).code).toBe('VIEW_ONLY')
    expect(payloadOf(await open(second, { agentId, takeover: true })).code).toBe('VIEW_ONLY')
    type(second, taken.streamId, 0, 'echo second-no\r')
    await A.client.turn(agentId, 'after the switch')
    await until('alice\'s turn in her pane', async () => (await A.daemon.capture(pane)).includes('after the switch'), 30_000, 200)
    const after = await A.daemon.capture(pane)
    expect(after).not.toContain('after-read')
    expect(after).not.toContain('second-no')
    expect(readdirSync(join(A.daemon.dataDir, 'paste-drops'))).toEqual([basename(path)])
    guest.close(); second.close()

    // 7. Switched back to Can control: Bob's window, open and read since the switch to read, is told, as a switch to read
    // reaches him at once, and not only after the account's notice, which Bob's daemon spreads over 10 s (#5035). Its
    // relay tells it only on Alice's word, so the frame arriving at all proves that path: the wait, begun before Alice's
    // switch is published, has the file's usual 30 s. The window it opens then types.
    const watcher = await LocalClient.connect(B.daemon, { tcp: true, machineId: A.machineId, shareId: share.id })
    expect(watcher.frames.find(f => f.type === 'connected')?.payload?.readOnly).toBe(true)
    const told = watcher.next(f => f.type === 'observer_share_changed', 30_000, 'observer_share_changed')
    await A.client.request('harness_share_invite', { agentId, emails: [bob.email], permission: 'write' })
    await told
    const again = await LocalClient.connect(B.daemon, { tcp: true, machineId: A.machineId, shareId: share.id })
    expect(again.frames.find(f => f.type === 'connected')?.payload?.readOnly).toBe(false)
    watcher.close(); again.close()
  }, 300_000)
})
