import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { engineNearby } from '../lib/engineBin.js'
import { startEngine } from '../lib/engineProcess.js'
import { askCodex } from './chiefCodex.js'

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, rm: vi.fn(fs.rm) }
})
vi.mock('../lib/engineProcess.js', () => ({ startEngine: vi.fn() }))
vi.mock('../lib/engineBin.js', () => ({ engineNearby: vi.fn(() => 'codex') }))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

const model = 'qwen/qwen4-35b-a3b'
const answer = '{"answer":"Ready."}'
const turn = { threadId: 'one', turnId: 'two' }
const call = { ...turn, tool: 'lookup', callId: 'call', arguments: { query: 'release notes' } }

function server(read?: (query: string) => Promise<string>, ended: Promise<number | null> = Promise.resolve(null)) {
  const stdin = new PassThrough(), stdout = new PassThrough()
  const kill = vi.fn()
  const child = Object.assign(new EventEmitter(), { stdin, stdout, kill }) as unknown as ChildProcess
  vi.mocked(startEngine).mockReturnValue({ child, pid: null, ended })
  const lines = createInterface({ input: stdin })[Symbol.asyncIterator]()
  const next = async () => JSON.parse((await lines.next()).value)
  const say = (value: unknown) => stdout.write(JSON.stringify(value) + '\n')
  const cancel = new AbortController()
  const result = askCodex('fake-key', 'private instructions', 'private input', cancel.signal, read)
  async function open(overrides = {}) {
    const init = await next()
    expect(init).toMatchObject({ method: 'initialize', params: { capabilities: { experimentalApi: true } } })
    const start = vi.mocked(startEngine).mock.calls.at(-1)![0]
    say({ id: init.id, result: { codexHome: start.env!.CODEX_HOME } })
    expect(await next()).toMatchObject({ method: 'initialized' })
    const { id, method, params } = await next()
    expect(method).toBe('thread/start')
    say({ id, result: {
      model, modelProvider: params.modelProvider, cwd: start.cwd, isolatedDynamicTools: true, instructionSources: [],
      thread: { id: 'one', ephemeral: true, environments: [] }, approvalPolicy: 'never',
      sandbox: { type: 'readOnly', networkAccess: false }, ...overrides,
    } })
    return { start, params }
  }
  async function begin() {
    const opened = await open()
    const request = await next()
    expect(request).toMatchObject({ method: 'turn/start', params: { threadId: 'one', input: [{ type: 'text', text: 'private input' }] } })
    say({ id: request.id, result: { turn: { id: 'two', status: 'inProgress' } } })
    return opened
  }
  const message = (text: string, phase: string | null = null) =>
    say({ method: 'item/completed', params: { ...turn, item: { type: 'agentMessage', text, phase } } })
  const finish = (status = 'completed') =>
    say({ method: 'turn/completed', params: { threadId: 'one', turn: { id: 'two', items: [], status } } })
  return { open, begin, say, next, message, finish, result, cancel, kill, stdin, stdout, child }
}

it('rejects blank fields and counts combined UTF-8 input bytes before starting Codex', async () => {
  for (const [key, system, input] of [
    [' ', 'system', 'input'], ['key', '\n', 'input'], ['key', 'system', '\t'],
    ['key', 'abc', '界'.repeat(43_690)],
  ]) {
    await expect(askCodex(key, system, input, new AbortController().signal)).rejects.toThrow(/^Chief Codex invalid input$/)
  }
  expect(engineNearby).not.toHaveBeenCalled()
  expect(startEngine).not.toHaveBeenCalled()
})

it('removes the temporary home when cancelled while preparing it', async () => {
  const s = server()
  s.cancel.abort(Error('private reason'))
  await expect(s.result).rejects.toMatchObject({ name: 'AbortError', message: 'Chief Codex cancelled' })
  expect(startEngine).not.toHaveBeenCalled()
  expect(rm).toHaveBeenCalledOnce()
  expect(existsSync(vi.mocked(rm).mock.calls[0][0])).toBe(false)
})

it('hides a temporary directory error and never launches the engine', async () => {
  const missing = join(tmpdir(), 'missing-private-directory')
  vi.stubEnv('TMPDIR', missing)
  vi.stubEnv('TEMP', missing)
  await expect(server().result).rejects.toThrow(/^Chief Codex unavailable$/)
  expect(startEngine).not.toHaveBeenCalled()
  expect(rm).not.toHaveBeenCalled()
})

it('reports a missing executable and cleans up without spawning', async () => {
  vi.mocked(engineNearby).mockReturnValueOnce(null)
  await expect(server().result).rejects.toThrow(/^Chief Codex not installed$/)
  expect(startEngine).not.toHaveBeenCalled()
  expect(rm).toHaveBeenCalledOnce()
})

it('handles a launch without pipes even when the child has already disappeared', async () => {
  const s = server()
  Object.assign(s.child, { stdin: null, stdout: null })
  s.kill.mockImplementationOnce(() => { throw Error('no such process') })
  await expect(s.result).rejects.toThrow(/^Chief Codex unavailable$/)
  expect(s.kill).toHaveBeenCalledOnce()
  expect(rm).toHaveBeenCalledOnce()
})

it('reports a failed home removal without exposing its path or returning the answer', async () => {
  const s = server()
  const { start } = await s.begin()
  vi.mocked(rm).mockRejectedValueOnce(Error('private directory busy'))
  s.message(answer)
  s.finish()
  await expect(s.result).rejects.toThrow(/^Chief Codex cleanup failed$/)
  expect(existsSync(start.cwd!)).toBe(true)
  await rm(vi.mocked(rm).mock.calls[0][0], { recursive: true, force: true })
})

it('runs one private Responses turn and returns only its completed JSON answer', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'other-key')
  vi.stubEnv('CODEX_HOME', '/other/home')
  const s = server()
  const { start, params } = await s.begin()
  expect(start).toMatchObject({ file: 'codex', stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' })
  expect(start.args[0]).toBe('app-server')
  const args = start.args.join(' ')
  expect(args).toContain('https://campaign-api.staging.autonomousdev.xyz/api/v1/ai/v1/qwen/v1')
  expect(args).toContain('wire_api="responses"')
  expect(args).toContain('web_search="disabled"')
  expect(args).toContain('mcp_servers={}')
  expect(args).toContain('features.shell_tool=false')
  expect(args).toContain('features.unified_exec=false')
  expect(args).not.toMatch(/fake-key|private/)
  const name = args.match(/env_key="([^"]+)"/)![1]
  expect(start.env![name]).toBe('fake-key')
  expect(start.env!.OPENAI_API_KEY).toBeUndefined()
  expect(start.env!.CODEX_HOME).not.toBe('/other/home')
  expect(start.env!.CODEX_HOME).not.toBe(start.cwd)
  expect(readdirSync(start.cwd!)).toEqual([])
  expect(params).toMatchObject({
    model, ephemeral: true, cwd: start.cwd, sandbox: 'read-only', approvalPolicy: 'never', environments: [],
    isolatedDynamicTools: true, dynamicTools: [], baseInstructions: 'private instructions', developerInstructions: '',
  })
  s.message('progress', 'commentary')
  s.message(answer)
  s.finish()
  await expect(s.result).resolves.toBe(answer)
  expect(s.kill).toHaveBeenCalledOnce()
  expect(existsSync(start.cwd!)).toBe(false)
  expect(existsSync(start.env!.CODEX_HOME!)).toBe(false)
})

it('serves only the requested read, even when the server reuses a client request id', async () => {
  const read = vi.fn(async () => 'one match')
  const s = server(read)
  const { params } = await s.begin()
  expect(params.dynamicTools).toMatchObject([{ type: 'function', name: 'lookup', inputSchema: { required: ['query'], additionalProperties: false } }])
  s.say({ id: 1, method: 'item/tool/call', params: call })
  expect(await s.next()).toEqual({ id: 1, result: { success: true, contentItems: [{ type: 'inputText', text: 'one match' }] } })
  expect(read).toHaveBeenCalledWith('release notes')
  s.message(answer, 'final_answer')
  s.finish()
  await expect(s.result).resolves.toBe(answer)
})

it('sends no instructions to a different home or an unrecognized initialization response', async () => {
  for (const reply of [
    { id: 1, result: { codexHome: '/other/home' } }, { id: 1, result: null }, { id: 2, result: {} },
    { id: 1, error: { message: 'private reason' } },
  ]) {
    const s = server()
    await s.next()
    const writes = vi.spyOn(s.stdin, 'write')
    s.say(reply)
    await expect(s.result).rejects.toThrow(/^Chief Codex failed$/)
    expect(writes).not.toHaveBeenCalled()
  }
})

it('stops before thread/start if cancelled at the initialization acknowledgement', async () => {
  const s = server()
  const { id } = await s.next()
  const writes = vi.spyOn(s.stdin, 'write')
  s.stdin.once('data', () => s.cancel.abort())
  s.say({ id, result: { codexHome: vi.mocked(startEngine).mock.calls[0][0].env!.CODEX_HOME } })
  await expect(s.result).rejects.toMatchObject({ name: 'AbortError' })
  expect(writes).toHaveBeenCalledExactlyOnceWith('{"method":"initialized"}\n')
})

it.each([
  { isolatedDynamicTools: false }, { isolatedDynamicTools: undefined }, { approvalPolicy: 'on-request' },
  { sandbox: { type: 'readOnly', networkAccess: true } }, { model: 'other' }, { modelProvider: 'other' },
  { thread: { id: 'one', ephemeral: false } }, { thread: { ephemeral: true, id: '' } },
  { thread: { id: 'one', ephemeral: true, environments: ['other'] } }, { instructionSources: ['AGENTS.md'] },
  { cwd: '/other/work' }, { sandbox: { type: 'workspaceWrite', networkAccess: false } },
])('withholds the input when Codex changes the requested isolation or model (%j)', async change => {
  const s = server()
  const writes = vi.spyOn(s.stdin, 'write')
  await s.open(change)
  await expect(s.result).rejects.toThrow(/Codex/)
  expect(JSON.stringify(writes.mock.calls)).not.toContain('private input')
})

it.each([{ id: 'two', status: 'failed' }, { id: 2, status: 'inProgress' }, { status: 'inProgress' }])(
  'rejects an invalid turn/start result (%j)', async invalid => {
    const s = server()
    await s.open()
    const { id } = await s.next()
    s.say({ id, result: { turn: invalid } })
    await expect(s.result).rejects.toThrow(/^Chief Codex failed$/)
  },
)

it.each([
  { method: 'item/commandExecution/requestApproval', params: call },
  { id: null, method: 'item/tool/call', params: call },
  { method: 'item/tool/call', params: { ...call, callId: '' } },
  { method: 'item/tool/call', params: { ...call, arguments: { query: '  ' } } },
  { method: 'item/tool/call', params: { ...call, arguments: { query: 'notes\nnext' } } },
  { method: 'item/tool/call', params: { ...call, tool: 'shell' } },
  { method: 'item/tool/call', params: { ...call, namespace: 'other' } },
  { method: 'item/tool/call', params: { ...call, threadId: 'other' } },
  { method: 'item/tool/call', params: { ...call, turnId: 'other' } },
  { method: 'item/tool/call', params: { ...call, arguments: { query: 'x', extra: 1 } } },
  { method: 'item/tool/call', params: { ...call, arguments: { query: 'x'.repeat(500) } } },
])('denies unexpected server request %#', async request => {
  const read = vi.fn()
  const s = server(read)
  await s.begin()
  s.say({ id: 0, ...request })
  await expect(s.result).rejects.toThrow(/Codex/)
  expect(read).not.toHaveBeenCalled()
})

it('matches simultaneous lookup replies by request id even if the second finishes first', async () => {
  let finishFirst!: (text: string) => void
  const first = new Promise<string>(resolve => { finishFirst = resolve })
  const s = server(async query => query === 'release notes' ? first : 'second result')
  await s.begin()
  s.say({ id: 7, method: 'item/tool/call', params: call })
  s.say({ id: '7', method: 'item/tool/call', params: { ...call, callId: 'next', arguments: { query: 'build' } } })
  expect(await s.next()).toMatchObject({ id: '7', result: { contentItems: [{ text: 'second result' }] } })
  finishFirst('first result')
  expect(await s.next()).toMatchObject({ id: 7, result: { contentItems: [{ text: 'first result' }] } })
  s.message(answer)
  s.finish()
  await expect(s.result).resolves.toBe(answer)
})

it('bounds reads per turn', async () => {
  const read = vi.fn(async () => 'one match')
  const s = server(read)
  await s.begin()
  for (let id = 0; id < 3; id++) {
    s.say({ id, method: 'item/tool/call', params: { ...call, callId: String(id) } })
    if (id < 2) await s.next()
  }
  await expect(s.result).rejects.toThrow(/Codex/)
  expect(read).toHaveBeenCalledTimes(2)
})

it('refuses two outstanding lookups with one response id, even with distinct tool call ids', async () => {
  const read = vi.fn(() => new Promise<string>(() => {}))
  const s = server(read)
  await s.begin()
  s.say({ id: 'request', method: 'item/tool/call', params: call })
  s.say({ id: 'request', method: 'item/tool/call', params: {
    ...call, callId: 'other', arguments: { query: 'another project' },
  } })
  s.finish()
  await expect(s.result).rejects.toThrow(/^Chief Codex failed$/)
  expect(read).toHaveBeenCalledExactlyOnceWith('release notes')
})

it('rejects a completed turn that still owes a lookup result', async () => {
  const s = server(() => new Promise<string>(() => {}))
  await s.begin()
  s.say({ id: 1, method: 'item/tool/call', params: call })
  s.message(answer)
  s.finish()
  await expect(s.result).rejects.toThrow(/^Chief Codex failed$/)
})

it('rejects a lookup result over the UTF-8 byte limit without writing it', async () => {
  const s = server(async () => '界'.repeat(10_667))
  await s.begin()
  const writes = vi.spyOn(s.stdin, 'write')
  s.say({ id: 7, method: 'item/tool/call', params: call })
  await expect(s.result).rejects.toThrow(/^Chief Codex failed$/)
  expect(writes).not.toHaveBeenCalled()
})

it('discards a stale answer after a lookup begins or a new answer is still streaming', async () => {
  for (const item of [{ type: 'dynamicToolCall', tool: 'lookup' }, { type: 'agentMessage', text: '' }]) {
    const s = server(vi.fn())
    await s.begin()
    s.message(answer)
    s.say({ method: 'item/started', params: { ...turn, item } })
    s.finish()
    await expect(s.result).rejects.toThrow(/^Chief Codex failed$/)
  }
})

it('rejects a failed lookup or an item from a different turn', async () => {
  for (const params of [
    { ...turn, item: { type: 'dynamicToolCall', tool: 'lookup', success: false } },
    { ...turn, turnId: 'other', item: { type: 'agentMessage', text: answer } },
  ]) {
    const s = server(vi.fn())
    await s.begin()
    s.say({ method: 'item/completed', params })
    await expect(s.result).rejects.toThrow(/^Chief Codex failed$/)
  }
})

it('ignores additional requests buffered with a malformed frame', async () => {
  const read = vi.fn()
  const s = server(read)
  await s.begin()
  s.stdout.write('bad json\n' + JSON.stringify({ id: 7, method: 'item/tool/call', params: call }) + '\n')
  await expect(s.result).rejects.toThrow(/^Chief Codex failed$/)
  expect(read).not.toHaveBeenCalled()
})

it('keeps the completed answer if an already exited child closes in the same batch', async () => {
  const s = server()
  await s.begin()
  s.message(answer)
  s.finish()
  Object.assign(s.child, { exitCode: 0 })
  s.child.emit('close', 0)
  await expect(s.result).resolves.toBe(answer)
  expect(s.kill).not.toHaveBeenCalled()
})

it('accepts one complete JSON answer wrapped in a code fence', async () => {
  const s = server()
  await s.begin()
  s.message('```json\n' + answer + '\n```')
  s.finish()
  await expect(s.result).resolves.toBe(answer)
})

it('accepts only a bounded JSON object as the final answer', async () => {
  for (const text of ['null', '42', '[]', '```json\n' + answer, answer + '\n```', '```\n' + answer + '\n``` Extra', JSON.stringify({ answer: '界'.repeat(10_667) })]) {
    const s = server()
    await s.begin()
    s.message(text)
    s.finish()
    await expect(s.result).rejects.toThrow(/^Chief Codex failed$/)
  }
})

it.each(['failed', 'interrupted', 'invalid JSON', 'commentary', 'oversize', 'provider error', 'read error', 'no tool', 'unexpected item', 'closed'])(
  'discards incomplete answers and private errors on %s', async reason => {
    const s = server(reason === 'no tool' ? undefined : async () => { throw Error('private lookup') })
    await s.begin()
    if (reason === 'provider error') s.say({ method: 'error', params: { message: 'private data' } })
    else if (reason === 'oversize') s.stdout.write('x'.repeat(1_048_577))
    else if (reason === 'closed') s.child.emit('close', 1)
    else if (reason === 'unexpected item') {
      s.say({ method: 'item/started', params: { ...turn, item: { type: 'commandExecution' } } })
      s.message(answer)
      s.finish()
    }
    else if (reason === 'read error' || reason === 'no tool') s.say({ id: 0, method: 'item/tool/call', params: call })
    else {
      s.message(reason === 'invalid JSON' ? 'private data' : answer, reason === 'commentary' ? 'commentary' : null)
      s.finish(['failed', 'interrupted'].includes(reason) ? reason : 'completed')
    }
    await expect(s.result).rejects.toThrow(/^Chief Codex failed$/)
  },
)

it('cancels a stuck read without waiting for it or writing a late result', async () => {
  let done!: (value: string) => void
  const read = vi.fn(() => new Promise<string>(resolve => { done = resolve }))
  const s = server(read)
  await s.begin()
  const writes = vi.spyOn(s.stdin, 'write')
  s.say({ id: 0, method: 'item/tool/call', params: call })
  expect(read).toHaveBeenCalledOnce()
  s.cancel.abort(Error('private reason'))
  await expect(s.result).rejects.toMatchObject({ name: 'AbortError' })
  done('late')
  await Promise.resolve()
  expect(writes).not.toHaveBeenCalled()
  expect(s.kill).toHaveBeenCalledOnce()
})

it('times out a silent engine and skips an already cancelled request', async () => {
  await expect(askCodex('fake-key', 'system', 'input', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(startEngine).not.toHaveBeenCalled()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const s = server(undefined, new Promise(() => {}))
  await s.next()
  const failed = expect(s.result).rejects.toThrow(/timed out/)
  await vi.advanceTimersByTimeAsync(16_000)
  await failed
  expect(s.kill).toHaveBeenCalledOnce()
})
