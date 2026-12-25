/**
 * A page of a chat (`session_get`'s answer) as a phone gets it (#6167): asked over the relay, answered by the socket's
 * history and sealed by the gateway, as the daemon does it. The phone leaves out pictures (it keeps how many there
 * were), a tool's output and thinking; a tool's input comes in the shape the phone draws. Every other asker gets
 * exactly today's page: another computer, a guest, a window on this computer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BackendSocket } from '../backendSocket.js'
import { dispatchDown, gatewayOf, pairedClient, relaySocket, upstreamOf } from '../testing/relaySocket.js'

const MACHINE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

type Frame = Record<string, unknown>

const PICTURE = 'iVBORw0KGgo'.repeat(30_000)
const COMMAND = `cd /repo && ${'npm run test -- --reporter=verbose '.repeat(200)}`
const DEEP_PATH = `/repo/${'node_modules/'.repeat(300)}index.ts`
const PATCH = [
  '*** Begin Patch',
  '*** Update File: src/a.ts',
  '*** Move to: src/b.ts',
  '@@ export function a() {',
  '-  return "old"',
  '+  return "new"',
  '*** Add File: C:\\repo\\new.ts',
  '+export const added = 1',
  '*** Delete File: src/d.ts',
  '*** End Patch',
  '',
].join('\n')
const PATCH_FRAME = [
  '*** Begin Patch',
  '*** Update File: src/a.ts',
  '*** Move to: src/b.ts',
  '*** Add File: C:\\repo\\new.ts',
  '*** Delete File: src/d.ts',
  '*** End Patch',
].join('\n')
/** Codex's code mode: the patch is a string inside the script it runs, its lines written as `\n`. */
const CODE_MODE = `const out = await tools.apply_patch(${JSON.stringify(PATCH)});\ntext(out);`
/** A patch cut short: no End Patch line, so the phone doesn't count its files. */
const CUT_PATCH = PATCH.slice(0, PATCH.indexOf('+export const added'))

const PAGE: Frame = {
  id: 'session-1',
  title: 'repo',
  timestamp: '2026-12-24T00:00:00.000Z',
  engine: 'claude',
  hasMore: true,
  oldestCursor: 'claude:12',
  events: [
    { type: 'user_message', payload: { content: 'Look at these two', images: [{ media_type: 'image/png', data: PICTURE }, { media_type: 'image/jpeg', data: PICTURE }] } },
    { type: 'user_message', payload: { content: '', images: [{ media_type: 'image/png', data: PICTURE }] } },
    { type: 'thinking_delta', payload: { content: 'Thinking it through. '.repeat(2_000), thinkingId: 'thinking-hist-0' } },
    { type: 'thinking_title', payload: { thinkingId: 'thinking-hist-0', title: 'Reading the tests' } },
    { type: 'text_delta', payload: { content: 'Running the tests first.', commentary: true } },
    { type: 'text_delta', payload: { content: 'Done.' } },
    { type: 'tool_start', payload: { id: 'u1', tool: 'Bash', input: { command: COMMAND, description: 'Run the tests' } } },
    { type: 'tool_end', payload: { id: 'u1', tool: 'Bash', output: 'ok '.repeat(700), isError: false, summary: '3 passed', durationSeconds: 4 } },
    { type: 'tool_start', payload: { id: 'u2', tool: 'Edit', input: { file_path: '/repo/src/a.ts', old_string: 'old '.repeat(5_000), new_string: 'new '.repeat(5_000), replace_all: false } } },
    { type: 'tool_end', payload: { id: 'u2', tool: 'Edit', output: '<tool_use_error>String to replace not found in file.</tool_use_error>', isError: true, summary: 'error' } },
    { type: 'tool_start', payload: { id: 'u3', tool: 'NotebookEdit', input: { new_source: 'print(1)\n'.repeat(500), cell_id: 'cell-1', notebook_path: '/repo/n.ipynb', edit_mode: 'replace' } } },
    { type: 'tool_start', payload: { id: 'u4', tool: 'Write', input: { file_path: '/repo/big.txt', content: 'x'.repeat(2 * 1024 * 1024) } } },
    { type: 'tool_start', payload: { id: 'u5', tool: 'MultiEdit', input: { file_path: '/repo/src/b.ts', edits: [{ old_string: 'a'.repeat(3_000), new_string: 'b' }] } } },
    { type: 'tool_start', payload: { id: 'u6', tool: 'ApplyPatch', input: { raw: PATCH } } },
    { type: 'tool_start', payload: { id: 'u7', tool: 'ApplyPatch', input: { patch: CODE_MODE } } },
    { type: 'tool_start', payload: { id: 'u8', tool: 'ApplyPatch', input: { raw: CUT_PATCH } } },
    { type: 'tool_start', payload: { id: 'u9', tool: 'Grep', parentToolUseId: 'task-1', input: { pattern: 'needle', path: DEEP_PATH } } },
    { type: 'tool_end', payload: { id: 'u9', tool: 'Grep', parentToolUseId: 'task-1', output: 'a.ts:1: needle', isError: false, summary: '1 match' } },
    { type: 'context_compact', payload: { message: 'Conversation compacted', trigger: 'auto' } },
    { type: 'done', payload: { result: 'success' } },
  ],
}

/** What a phone draws of PAGE, and all it gets. */
const PHONE_PAGE: Frame = {
  ...PAGE,
  events: [
    { type: 'user_message', payload: { content: 'Look at these two', images: [{ media_type: 'image/png' }, { media_type: 'image/jpeg' }] } },
    { type: 'user_message', payload: { content: '', images: [{ media_type: 'image/png' }] } },
    { type: 'thinking_delta', payload: {} },
    { type: 'thinking_title', payload: { thinkingId: 'thinking-hist-0', title: 'Reading the tests' } },
    { type: 'text_delta', payload: { content: 'Running the tests first.', commentary: true } },
    { type: 'text_delta', payload: { content: 'Done.' } },
    { type: 'tool_start', payload: { id: 'u1', tool: 'Bash', input: { command: `${COMMAND.slice(0, 1_999)}…`, description: 'Run the tests' } } },
    { type: 'tool_end', payload: { id: 'u1', tool: 'Bash', isError: false } },
    { type: 'tool_start', payload: { id: 'u2', tool: 'Edit', input: { file_path: '/repo/src/a.ts' } } },
    { type: 'tool_end', payload: { id: 'u2', tool: 'Edit', output: '<tool_use_error>String to replace not found in file.</tool_use_error>', isError: true } },
    { type: 'tool_start', payload: { id: 'u3', tool: 'NotebookEdit', input: { notebook_path: '/repo/n.ipynb' } } },
    { type: 'tool_start', payload: { id: 'u4', tool: 'Write', input: { file_path: '/repo/big.txt' } } },
    { type: 'tool_start', payload: { id: 'u5', tool: 'MultiEdit', input: { file_path: '/repo/src/b.ts' } } },
    { type: 'tool_start', payload: { id: 'u6', tool: 'ApplyPatch', input: { raw: PATCH_FRAME } } },
    { type: 'tool_start', payload: { id: 'u7', tool: 'ApplyPatch', input: { patch: PATCH_FRAME } } },
    { type: 'tool_start', payload: { id: 'u8', tool: 'ApplyPatch', input: { raw: '*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/b.ts\n*** Add File: C:\\repo\\new.ts' } } },
    { type: 'tool_start', payload: { id: 'u9', tool: 'Grep', parentToolUseId: 'task-1', input: { pattern: 'needle', path: `${DEEP_PATH.slice(0, 1_999)}…` } } },
    { type: 'tool_end', payload: { id: 'u9', tool: 'Grep', parentToolUseId: 'task-1', isError: false } },
    { type: 'context_compact', payload: {} },
    { type: 'done', payload: { result: 'success' } },
  ],
}

/** An edit's tool_start input as each engine's normalizer gives it: the engine's own names, passed through. Its file
 *  goes to the phone as `file_path` whatever the engine named it, a notebook's as `notebook_path`, and the content
 *  does not go. An edit names one file; several come only in a patch, whose frame lines are kept (PATCH_FRAME). */
const ENGINE_EDITS: Array<[engine: string, tool: string, input: Frame, phone: Frame]> = [
  ['Claude Code', 'Edit', { file_path: '/repo/a.ts', old_string: 'old', new_string: 'new', replace_all: false }, { file_path: '/repo/a.ts' }],
  ['Command Code', 'Edit', { file_path: '/repo/a.ts', old_string: 'old', new_string: 'new', replace_all: false }, { file_path: '/repo/a.ts' }],
  ['Devin', 'Edit', { file_path: '/repo/a.ts', old_string: 'old', new_string: 'new', replace_all: false }, { file_path: '/repo/a.ts' }],
  ['Devin, a notebook', 'Edit', { notebook_path: '/repo/n.ipynb', cell_number: 2, new_source: 'print(1)', cell_type: 'code', edit_mode: 'replace' }, { notebook_path: '/repo/n.ipynb' }],
  ['Grok', 'Write', { file_path: '/repo/a.ts', content: 'new' }, { file_path: '/repo/a.ts' }],
  ['Cursor', 'Edit', { path: 'a.ts' }, { file_path: 'a.ts' }],
  ['Copilot', 'Write', { path: '/private/tmp/copilot-e2e/note.txt', file_text: 'DONE' }, { file_path: '/private/tmp/copilot-e2e/note.txt' }],
  ['OpenCode', 'Edit', { path: '/repo/a.ts', oldString: 'old', newString: 'new', replaceAll: false }, { file_path: '/repo/a.ts' }],
  ['OpenCode 1', 'Edit', { filePath: '/repo/a.ts', oldString: 'old', newString: 'new', replaceAll: false }, { file_path: '/repo/a.ts' }],
  ['Kilo', 'Write', { filePath: '/repo/a.ts', content: 'new' }, { file_path: '/repo/a.ts' }],
  ['Pi', 'Edit', { path: '/repo/a.ts', edits: [{ oldText: 'old', newText: 'new' }] }, { file_path: '/repo/a.ts' }],
  ['omp', 'Write', { path: '/repo/a.ts', content: 'new' }, { file_path: '/repo/a.ts' }],
  ['OpenClaw', 'Edit', { path: '/repo/a.ts', edits: [{ oldText: 'old', newText: 'new' }] }, { file_path: '/repo/a.ts' }],
  ['Amp', 'Edit', { path: '/repo/a.ts', old_str: 'old', new_str: 'new', replace_all: false }, { file_path: '/repo/a.ts' }],
  ['Hermes', 'Edit', { path: '/repo/a.ts', old_string: 'old', new_string: 'new', replace_all: false }, { file_path: '/repo/a.ts' }],
  ['Antigravity, a new file', 'Write', { TargetFile: '/repo/a.ts', CodeContent: 'new', Overwrite: false }, { file_path: '/repo/a.ts' }],
  ['Antigravity', 'Edit', { TargetFile: '/repo/a.ts', ReplacementChunks: [{ TargetContent: 'old', ReplacementContent: 'new' }] }, { file_path: '/repo/a.ts' }],
  ['Antigravity, its edit_file', 'Edit', { target_file: '/repo/a.ts' }, { file_path: '/repo/a.ts' }],
  ['OpenCode, a patch', 'Edit', { patchText: PATCH }, { patchText: PATCH_FRAME }],
]

const sockets: BackendSocket[] = []
afterEach(async () => { await Promise.all(sockets.splice(0).map((socket) => socket.stop())); vi.restoreAllMocks() })

function machine(page: Frame = PAGE): BackendSocket {
  const socket = relaySocket(MACHINE)
  sockets.push(socket)
  socket.historyProvider = async () => structuredClone(page)
  return socket
}

type Client = Awaited<ReturnType<typeof pairedClient>>

/** The page a client asked for over the relay: its frame as it crossed, and the page it opened. */
async function ask(socket: BackendSocket, client: Client, connId: string, requestId = 'page-1'): Promise<{ wire: string; page: Frame }> {
  await dispatchDown(socket, client.seal('session_get', { requestId, sessionId: 'session-1', limit: 80 }), connId)
  return answered(socket, client, connId, requestId)
}

/** The page the gateway sealed for a client, as it crossed and as the client opened it. */
async function answered(socket: BackendSocket, client: Client, connId: string, requestId: string): Promise<{ wire: string; page: Frame }> {
  const reply = await vi.waitFor(() => {
    const found = upstreamOf(socket).queue.map((item) => item.msg as { targetConnId?: string; frame?: Frame })
      .filter((msg) => msg.targetConnId === connId && msg.frame?.type === 'session_get_result')
      .map((msg) => msg.frame!)
      .find((frame) => (client.open(frame) as Frame).requestId === requestId)
    if (!found) throw new Error('no reply yet')
    return found
  })
  const { requestId: _id, ...page } = client.open(reply) as Frame
  return { wire: JSON.stringify(reply), page }
}

describe('a page of a chat, asked by a phone', () => {
  it('leaves out pictures, a tool\'s output and thinking, and bounds a tool\'s input', async () => {
    const socket = machine()
    const phone = await pairedClient(socket, 'phone-1', { kind: 'viewer' })
    const { page } = await ask(socket, phone, 'phone-1')
    expect(page).toEqual(PHONE_PAGE)
    // The phone shows the first string value when it finds none of its keys: for a notebook, its path.
    const notebook = (page.events as Frame[])[10]!.payload as { input: Frame }
    expect(Object.keys(notebook.input)[0]).toBe('notebook_path')
  })

  it('keeps an error\'s words, isError, the cursor and hasMore', async () => {
    const socket = machine()
    const phone = await pairedClient(socket, 'phone-1', { kind: 'viewer' })
    const { page } = await ask(socket, phone, 'phone-1')
    expect(page).toMatchObject({ hasMore: true, oldestCursor: 'claude:12', id: 'session-1', title: 'repo', engine: 'claude' })
    expect((page.events as Frame[]).filter((event) => event.type === 'tool_end').map((event) => event.payload))
      .toContainEqual({ id: 'u2', tool: 'Edit', output: '<tool_use_error>String to replace not found in file.</tool_use_error>', isError: true })
    expect((page.events as Frame[]).map((event) => event.type)).toEqual((PAGE.events as Frame[]).map((event) => event.type))
  })

  it('crosses the line many times smaller', async () => {
    const socket = machine()
    const phone = await pairedClient(socket, 'phone-1', { kind: 'viewer' })
    const computer = await pairedClient(socket, 'mac-1', { machineId: 'b'.repeat(32) })
    const slim = await ask(socket, phone, 'phone-1')
    const whole = await ask(socket, computer, 'mac-1')
    expect(slim.wire.length * 50).toBeLessThan(whole.wire.length)
  })

  it.each(ENGINE_EDITS)('gives an edit\'s file as file_path, whatever the engine named it: %s', async (_engine, tool, input, phone) => {
    const socket = machine({ ...PAGE, events: [{ type: 'tool_start', payload: { id: 'e1', tool, input } }] })
    const client = await pairedClient(socket, 'phone-1', { kind: 'viewer' })
    const { page } = await ask(socket, client, 'phone-1')
    expect(page.events).toEqual([{ type: 'tool_start', payload: { id: 'e1', tool, input: phone } }])
  })

  it('answers an error as it is', async () => {
    const socket = machine({ error: 'NOT_FOUND' })
    const phone = await pairedClient(socket, 'phone-1', { kind: 'viewer' })
    expect((await ask(socket, phone, 'phone-1')).page).toEqual({ error: 'NOT_FOUND' })
  })
})

describe('a page of a chat, asked by anyone else, is today\'s, byte for byte', () => {
  it('by another computer', async () => {
    const socket = machine()
    const computer = await pairedClient(socket, 'mac-1', { machineId: 'b'.repeat(32) })
    expect(JSON.stringify((await ask(socket, computer, 'mac-1')).page)).toBe(JSON.stringify(PAGE))
  })

  // A guest asks its owner's page through Share (sharing/chat.ts); the core refuses it a page asked here. Its reply,
  // were one sent, is today's all the same.
  it('by a guest, whatever its pairing says it is', async () => {
    const socket = machine()
    const guest = await pairedClient(socket, 'guest-1', { kind: 'viewer', shared: true, label: 'Guest phone' })
    gatewayOf(socket).reply('guest-1', 'session_get', 'page-1', structuredClone(PAGE))
    expect(JSON.stringify((await answered(socket, guest, 'guest-1', 'page-1')).page)).toBe(JSON.stringify(PAGE))
  })

  it('by the Desktop on this computer', async () => {
    const socket = machine()
    const frames: Frame[] = []
    socket.registerLocalClient('local:desktop', { sendFrame: (frame) => { frames.push(frame); return true }, sendBinary: () => true })
    await dispatchDown(socket, { type: 'session_get', payload: { requestId: 'page-1', sessionId: 'session-1', limit: 80 } }, 'local:desktop', 'local')
    const reply = await vi.waitFor(() => frames.find((frame) => frame.type === 'session_get_result') ?? Promise.reject(new Error('no reply yet')))
    expect(JSON.stringify(reply.payload)).toBe(JSON.stringify({ requestId: 'page-1', ...PAGE }))
    await socket.unregisterLocalClient('local:desktop')
  })

  it('by an app whose pairing says no kind, until it says it is a phone', async () => {
    const socket = machine()
    const app = await pairedClient(socket, 'app-1')
    expect(JSON.stringify((await ask(socket, app, 'app-1', 'page-1')).page)).toBe(JSON.stringify(PAGE))
  })
})

describe('an app whose pairing says no kind', () => {
  it('gets a phone\'s page once it has said it is a phone, on any connection of its key', async () => {
    const socket = machine()
    const app = await pairedClient(socket, 'app-1')
    await dispatchDown(socket, app.seal('agent_recent', { requestId: 'recent-1', agentId: 'a1', usageSurface: 'phone' }), 'app-1')
    expect((await ask(socket, app, 'app-1', 'page-2')).page).toEqual(PHONE_PAGE)
    // The same key on a new connection, after the relay dropped the first.
    const again = await pairedClient(socket, 'app-2', { identity: app.identity })
    expect((await ask(socket, again, 'app-2', 'page-3')).page).toEqual(PHONE_PAGE)
  })

  it('gets a phone\'s page once it opened a terminal as a phone', async () => {
    const socket = machine()
    const app = await pairedClient(socket, 'app-1')
    await dispatchDown(socket, app.seal('terminal_open', { requestId: 'open-1', agentId: 'a1', client: { kind: 'phone', name: 'Pixel' } }), 'app-1')
    expect((await ask(socket, app, 'app-1', 'page-2')).page).toEqual(PHONE_PAGE)
  })

  it('keeps the whole page when what it said came from another key', async () => {
    const socket = machine()
    const phone = await pairedClient(socket, 'phone-1')
    const other = await pairedClient(socket, 'app-1')
    await dispatchDown(socket, phone.seal('agent_recent', { requestId: 'recent-1', agentId: 'a1', usageSurface: 'phone' }), 'phone-1')
    expect(JSON.stringify((await ask(socket, other, 'app-1')).page)).toBe(JSON.stringify(PAGE))
  })

  it('keeps the whole page when it is another computer that said it', async () => {
    const socket = machine()
    const computer = await pairedClient(socket, 'mac-1', { machineId: 'b'.repeat(32) })
    await dispatchDown(socket, computer.seal('agent_recent', { requestId: 'recent-1', agentId: 'a1', usageSurface: 'phone' }), 'mac-1')
    expect(JSON.stringify((await ask(socket, computer, 'mac-1')).page)).toBe(JSON.stringify(PAGE))
  })
})
