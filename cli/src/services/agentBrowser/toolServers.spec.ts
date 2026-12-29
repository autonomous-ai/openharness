import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { RfbShaper } from './rfbShaper.js'
import { CANCEL_MS, MAX_WAITING, runLimitMs, TEXT_MS, ToolServers, WINDOW_MS, type ToolChild } from './toolServers.js'

type Line = { jsonrpc: string; id: number; method: string; params: Record<string, unknown> }
type FakeChild = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough | null
  kill: Mock<(signal?: NodeJS.Signals) => boolean>
  /** What was written to the child's input, one parsed line each. */
  lines: Line[]
}

/** `podman exec -i … browser-tools.mjs` as the spec drives it: two pipes and an emitter. */
function fakeChild(withStderr: boolean): FakeChild {
  const stdin = new PassThrough()
  const made: FakeChild = Object.assign(new EventEmitter(), {
    stdin, stdout: new PassThrough(), stderr: withStderr ? new PassThrough() : null, kill: vi.fn((_signal?: NodeJS.Signals) => true), lines: [] as Line[],
  })
  let partial = ''
  stdin.on('data', (chunk: Buffer) => {
    const parts = (partial + chunk.toString()).split('\n')
    partial = parts.pop()!
    for (const part of parts) made.lines.push(JSON.parse(part) as Line)
  })
  return made
}

function harness(options: { startFails?: boolean; withStderr?: boolean } = {}) {
  const children: FakeChild[] = []
  const log = vi.fn()
  const start = { fails: options.startFails ?? false }
  const spawn = vi.fn((_agentId: string): ToolChild => {
    if (start.fails) throw new Error('podman is not set up at /opt/podman/bin/podman')
    const child = fakeChild(options.withStderr ?? true)
    children.push(child)
    return child
  })
  return { servers: new ToolServers({ spawn, log }), children, spawn, log, start }
}

const settle = () => vi.advanceTimersByTimeAsync(0)
const text = (value: string) => ({ content: [{ type: 'text', text: value }] })

/** The child answers its line `id` with `body` (a `result` or an `error`). */
async function reply(child: FakeChild, id: number, body: Record<string, unknown>) {
  child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`)
  await settle()
}

/** A promise whose answer the spec can look at before it settles. */
function track<T>(promise: Promise<T>): { value?: T } {
  const out: { value?: T } = {}
  void promise.then((value) => { out.value = value })
  return out
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('runLimitMs', () => {
  it('is the tool\'s own limit plus 10 s', () => {
    expect(runLimitMs('browser_navigate')).toBe(70_000)
    expect(runLimitMs('browser_wait')).toBe(40_000)
    expect(runLimitMs('browser_snapshot')).toBe(30_000)
    expect(runLimitMs('browser_click')).toBe(30_000)
  })
})

describe('ToolServers', () => {
  it('the first call starts the child once and a second reuses it', async () => {
    const { servers, children, spawn } = harness()
    const first = servers.call('a1', 'browser_snapshot', {}, 'normal')
    await settle()
    expect(spawn.mock.calls).toEqual([['a1']])
    const child = children[0]!
    // No MCP handshake: the first line is the call itself.
    expect(child.lines).toEqual([{
      jsonrpc: '2.0', id: expect.any(Number), method: 'tools/call',
      params: { name: 'browser_snapshot', arguments: {}, _harness: { human: 'normal' } },
    }])
    await reply(child, child.lines[0]!.id, { result: text('- button "Go" [ref=e1]') })
    await expect(first).resolves.toEqual({ reply: text('- button "Go" [ref=e1]') })

    const second = servers.call('a1', 'browser_click', { ref: 'e1' }, 'normal')
    await settle()
    expect(child.lines[1]).toMatchObject({ method: 'tools/call', params: { name: 'browser_click', arguments: { ref: 'e1' } } })
    expect(child.lines[1]!.id).not.toBe(child.lines[0]!.id)
    await reply(child, child.lines[1]!.id, { result: { ...text('Clicked'), isError: false } })
    await expect(second).resolves.toEqual({ reply: { ...text('Clicked'), isError: false } })
    expect(spawn).toHaveBeenCalledTimes(1)

    // Another agent's browser is another tool server.
    const other = servers.call('a2', 'browser_tabs', {}, 'normal')
    await settle()
    expect(spawn.mock.calls).toEqual([['a1'], ['a2']])
    await reply(children[1]!, children[1]!.lines[0]!.id, { result: text('1 tab') })
    await expect(other).resolves.toEqual({ reply: text('1 tab') })
    expect(children[0]!.lines).toHaveLength(2)
  })

  it('calls run in the order they arrive, one at a time', async () => {
    const { servers, children } = harness()
    const a = track(servers.call('a1', 'browser_navigate', { url: 'example.com' }, 'normal'))
    const b = track(servers.call('a1', 'browser_snapshot', {}, 'normal'))
    const c = track(servers.call('a1', 'browser_screenshot', {}, 'normal'))
    await settle()
    const child = children[0]!
    expect(child.lines.map(line => line.params.name)).toEqual(['browser_navigate'])

    await reply(child, child.lines[0]!.id, { result: text('example.com · Example') })
    expect(a.value).toEqual({ reply: text('example.com · Example') })
    expect(child.lines.map(line => line.params.name)).toEqual(['browser_navigate', 'browser_snapshot'])
    expect(b.value).toBeUndefined()

    await reply(child, child.lines[1]!.id, { result: text('snapshot') })
    expect(b.value).toEqual({ reply: text('snapshot') })
    expect(child.lines.map(line => line.params.name)).toEqual(['browser_navigate', 'browser_snapshot', 'browser_screenshot'])

    const image = { content: [{ type: 'image', data: '/9j/4AAQ', mimeType: 'image/jpeg' }] }
    await reply(child, child.lines[2]!.id, { result: image })
    expect(c.value).toEqual({ reply: image })
    expect(children).toHaveLength(1)
  })

  it('eight wait and the ninth is BUSY', async () => {
    expect(MAX_WAITING).toBe(8)
    const { servers, children } = harness()
    const running = track(servers.call('a1', 'browser_snapshot', {}, 'normal'))
    const waiting = Array.from({ length: 8 }, () => track(servers.call('a1', 'browser_tabs', {}, 'normal')))
    await expect(servers.call('a1', 'browser_tabs', {}, 'normal')).resolves.toEqual({ error: 'BUSY' })
    await settle()
    const child = children[0]!
    expect(child.lines).toHaveLength(1)

    // One finishes, one starts: there is room for one more to wait.
    await reply(child, child.lines[0]!.id, { result: text('done') })
    expect(running.value).toEqual({ reply: text('done') })
    const more = track(servers.call('a1', 'browser_tabs', {}, 'normal'))
    await settle()
    expect(more.value).toBeUndefined()
    await expect(servers.call('a1', 'browser_tabs', {}, 'normal')).resolves.toEqual({ error: 'BUSY' })
    expect(waiting.every(call => call.value === undefined)).toBe(true)
  })

  it('each call carries its human mode', async () => {
    const { servers, children } = harness()
    void servers.call('a1', 'browser_click', { ref: 'e1' }, 'off')
    await settle()
    const child = children[0]!
    await reply(child, child.lines[0]!.id, { result: text('Clicked') })
    void servers.call('a1', 'browser_type', { ref: 'e2', text: 'hi' }, 'slow')
    await settle()
    expect(child.lines.map(line => line.params._harness)).toEqual([{ human: 'off' }, { human: 'slow' }])
  })

  it('a call past its limit is TOOL_TIMEOUT, its child is killed, and the next call starts another', async () => {
    const { servers, children, spawn, log } = harness()
    for (const [tool, limit] of [['browser_snapshot', 30_000], ['browser_navigate', 70_000], ['browser_wait', 40_000]] as const) {
      const call = track(servers.call('a1', tool, { url: 'https://example.com/private?token=1' }, 'normal'))
      await settle()
      const child = children.at(-1)!
      await vi.advanceTimersByTimeAsync(limit - 1)
      expect(call.value).toBeUndefined()
      expect(child.kill).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(call.value).toEqual({ error: 'TOOL_TIMEOUT' })
      expect(child.kill).toHaveBeenCalledTimes(1)
      expect(child.stdin.writableEnded).toBe(true)
      // Its reply after the limit, and its exit, change nothing.
      await reply(child, child.lines[0]!.id, { result: text('late') })
      child.emit('exit')
    }
    expect(spawn).toHaveBeenCalledTimes(3)
    expect(log.mock.calls).toEqual([
      ['agent browser a1: browser_snapshot ran past 30 s; its tool server is started again'],
      ['agent browser a1: browser_navigate ran past 70 s; its tool server is started again'],
      ['agent browser a1: browser_wait ran past 40 s; its tool server is started again'],
    ])

    // The call that waited behind the one that ran too long runs on a new child.
    const slow = track(servers.call('a1', 'browser_snapshot', {}, 'normal'))
    const next = servers.call('a1', 'browser_tabs', {}, 'normal')
    await settle()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(slow.value).toEqual({ error: 'TOOL_TIMEOUT' })
    expect(children).toHaveLength(5)
    const fresh = children[4]!
    expect(fresh.lines.map(line => line.params.name)).toEqual(['browser_tabs'])
    await reply(fresh, fresh.lines[0]!.id, { result: text('1 tab') })
    await expect(next).resolves.toEqual({ reply: text('1 tab') })
  })

  it('a child that exits after answering fails the running call ENDED and the next call starts another', async () => {
    const { servers, children, spawn, log } = harness()
    const first = servers.call('a1', 'browser_snapshot', {}, 'normal')
    await settle()
    const child = children[0]!
    await reply(child, child.lines[0]!.id, { result: text('snapshot') })
    await expect(first).resolves.toEqual({ reply: text('snapshot') })

    const running = servers.call('a1', 'browser_click', { ref: 'e1' }, 'normal')
    const waiting = servers.call('a1', 'browser_snapshot', {}, 'normal')
    await settle()
    // The container restarted: its exec ends. A write to its closed input fails without throwing, and an error after
    // the exit is the same end, heard once.
    child.stdin.emit('error', new Error('write EPIPE'))
    child.emit('exit')
    child.emit('error')
    await expect(running).resolves.toEqual({ error: 'ENDED' })
    expect(log.mock.calls).toEqual([['agent browser a1: its tool server exited']])

    await settle()
    expect(spawn).toHaveBeenCalledTimes(2)
    const fresh = children[1]!
    expect(fresh.lines.map(line => line.params.name)).toEqual(['browser_snapshot'])
    await reply(fresh, fresh.lines[0]!.id, { result: text('again') })
    await expect(waiting).resolves.toEqual({ reply: text('again') })
  })

  it('a child that cannot start is TOOL_FAILED', async () => {
    const { servers, children, spawn, log, start } = harness({ startFails: true })
    await expect(servers.call('a1', 'browser_snapshot', {}, 'normal')).resolves.toEqual({ error: 'TOOL_FAILED' })
    expect(log.mock.calls).toEqual([['agent browser a1: its tool server did not start · Error']])

    // Podman ran but the exec failed (no such container): it exits, or errors, before it ever answered.
    start.fails = false
    for (const event of ['exit', 'error'] as const) {
      const call = servers.call('a1', 'browser_snapshot', {}, 'normal')
      await settle()
      children.at(-1)!.emit(event)
      await expect(call).resolves.toEqual({ error: 'TOOL_FAILED' })
    }
    expect(spawn).toHaveBeenCalledTimes(3)
    // Nothing in a log line names the cause's words, which can hold a path.
    expect(log.mock.calls.flat().some(line => String(line).includes('/opt/podman'))).toBe(false)
    // Nothing runs there now: ending it answers nothing.
    expect(servers.end('a1', 'STOPPED')).toBe(0)
  })

  it('a reply that carries no result fails the call TOOL_FAILED', async () => {
    const { servers, children } = harness()
    const call = servers.call('a1', 'browser_snapshot', {}, 'normal')
    await settle()
    const child = children[0]!
    await reply(child, child.lines[0]!.id, { error: { code: -32601, message: 'Unknown method tools/call' } })
    await expect(call).resolves.toEqual({ error: 'TOOL_FAILED' })

    const empty = servers.call('a1', 'browser_snapshot', {}, 'normal')
    await settle()
    await reply(child, child.lines[1]!.id, { result: null })
    await expect(empty).resolves.toEqual({ error: 'TOOL_FAILED' })
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('end answers the running call and every waiting one with its reason, says how many, and ends the child\'s input', async () => {
    const { servers, children, spawn, log } = harness()
    expect(servers.end('a1', 'STOPPED')).toBe(0)

    const calls = [
      servers.call('a1', 'browser_navigate', { url: 'example.com' }, 'normal'),
      servers.call('a1', 'browser_snapshot', {}, 'normal'),
      servers.call('a1', 'browser_click', { ref: 'e1' }, 'normal'),
    ]
    const window = servers.window('a1', 1280, 800)
    await settle()
    const child = children[0]!
    expect(servers.end('a1', 'STOPPED')).toBe(3)
    for (const call of calls) await expect(call).resolves.toEqual({ error: 'STOPPED' })
    await expect(window).resolves.toEqual({ error: 'WINDOW_FAILED' })
    expect(child.stdin.writableEnded).toBe(true)
    expect(child.kill).not.toHaveBeenCalled()

    // What the ended child still says, and its exit, change nothing and are not logged.
    await reply(child, child.lines[0]!.id, { result: text('late') })
    child.emit('exit')
    expect(log).not.toHaveBeenCalled()
    expect(child.lines.map(line => line.params.name ?? line.method)).toEqual(['browser_navigate', 'window'])
    // Its time limit went with it.
    await vi.advanceTimersByTimeAsync(70_000)
    expect(log).not.toHaveBeenCalled()

    // The next start's first call starts a new child.
    const next = servers.call('a1', 'browser_snapshot', {}, 'normal')
    await settle()
    expect(spawn).toHaveBeenCalledTimes(2)
    await reply(children[1]!, children[1]!.lines[0]!.id, { result: text('fresh') })
    await expect(next).resolves.toEqual({ reply: text('fresh') })
    expect(servers.end('a1', 'ENDED')).toBe(0)
    expect(children[1]!.stdin.writableEnded).toBe(true)
  })

  it('a call whose asker went while it waited never runs', async () => {
    const { servers, children } = harness()
    const running = new AbortController()
    const first = servers.call('a1', 'browser_snapshot', {}, 'normal', running.signal)
    const asker = new AbortController()
    const left = servers.call('a1', 'browser_click', { ref: 'e1' }, 'normal', asker.signal)
    const gone = new AbortController()
    gone.abort()
    const already = servers.call('a1', 'browser_click', { ref: 'e2' }, 'normal', gone.signal)
    const last = servers.call('a1', 'browser_tabs', {}, 'normal')
    await settle()
    const child = children[0]!

    asker.abort()
    await expect(left).resolves.toEqual({ error: 'ENDED' })
    await expect(already).resolves.toEqual({ error: 'ENDED' })
    // A call that already runs is not taken back: its asker's going changes nothing.
    running.abort()
    await reply(child, child.lines[0]!.id, { result: text('snapshot') })
    await expect(first).resolves.toEqual({ reply: text('snapshot') })
    await settle()
    expect(child.lines.map(line => line.params.name)).toEqual(['browser_snapshot', 'browser_tabs'])
    await reply(child, child.lines[1]!.id, { result: text('1 tab') })
    await expect(last).resolves.toEqual({ reply: text('1 tab') })

    // Gone, it no longer holds a place: eight more may wait.
    void servers.call('a1', 'browser_snapshot', {}, 'normal')
    const eight = Array.from({ length: 8 }, () => track(servers.call('a1', 'browser_tabs', {}, 'normal')))
    await settle()
    expect(eight.every(call => call.value === undefined)).toBe(true)
  })

  it('the window is written while a call runs, answers its size, and is WINDOW_FAILED after 25 s or on an error, killing nothing', async () => {
    expect(WINDOW_MS).toBe(25_000)
    const { servers, children, spawn } = harness()
    const call = track(servers.call('a1', 'browser_navigate', { url: 'example.com' }, 'normal'))
    const sized = servers.window('a1', 1280, 800)
    await settle()
    const child = children[0]!
    expect(child.lines[1]).toEqual({ jsonrpc: '2.0', id: expect.any(Number), method: 'window', params: { width: 1280, height: 800 } })
    await reply(child, child.lines[1]!.id, { result: { width: 1280, height: 800 } })
    await expect(sized).resolves.toEqual({ width: 1280, height: 800 })
    expect(call.value).toBeUndefined()

    const silent = track(servers.window('a1', 1100, 700))
    await vi.advanceTimersByTimeAsync(WINDOW_MS - 1)
    expect(silent.value).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(silent.value).toEqual({ error: 'WINDOW_FAILED' })
    // Its answer after the limit is heard by nobody.
    await reply(child, child.lines[2]!.id, { result: { width: 1100, height: 700 } })

    // An image from before has no window method.
    const old = servers.window('a1', 1100, 700)
    await settle()
    await reply(child, child.lines[3]!.id, { error: { code: -32601, message: 'Unknown method window' } })
    await expect(old).resolves.toEqual({ error: 'WINDOW_FAILED' })

    const odd = servers.window('a1', 1100, 700)
    await settle()
    await reply(child, child.lines[4]!.id, { result: { width: 1100 } })
    await expect(odd).resolves.toEqual({ error: 'WINDOW_FAILED' })

    expect(child.kill).not.toHaveBeenCalled()
    await reply(child, child.lines[0]!.id, { result: text('example.com · Example') })
    expect(call.value).toEqual({ reply: text('example.com · Example') })
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('a window answered after 5 s, within the tool server\'s 20 s, is its size; its own timeout error is WINDOW_FAILED at once', async () => {
    const { servers, children } = harness()
    const slow = track(servers.window('a1', 1100, 700))
    await settle()
    const child = children[0]!
    await vi.advanceTimersByTimeAsync(20_000 - 1)
    expect(slow.value).toBeUndefined()
    await reply(child, child.lines[0]!.id, { result: { width: 1100, height: 700 } })
    expect(slow.value).toEqual({ width: 1100, height: 700 })

    const timedOut = track(servers.window('a1', 1100, 700))
    await settle()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(timedOut.value).toBeUndefined()
    await reply(child, child.lines[1]!.id, { error: { code: -32000, message: 'window timed out' } })
    expect(timedOut.value).toEqual({ error: 'WINDOW_FAILED' })
  })

  it('a window with no tool server running starts one, and fails when it cannot start or ends first', async () => {
    const { servers, children, spawn, start } = harness()
    const sized = servers.window('a1', 1024, 640)
    await settle()
    expect(spawn).toHaveBeenCalledTimes(1)
    const child = children[0]!
    await reply(child, child.lines[0]!.id, { result: { width: 1024, height: 640 } })
    await expect(sized).resolves.toEqual({ width: 1024, height: 640 })

    // The window answered, so the child had answered: a call it then drops ended, rather than failed.
    const call = servers.call('a1', 'browser_snapshot', {}, 'normal')
    const pending = servers.window('a1', 1100, 700)
    await settle()
    child.emit('exit')
    await expect(pending).resolves.toEqual({ error: 'WINDOW_FAILED' })
    await expect(call).resolves.toEqual({ error: 'ENDED' })

    start.fails = true
    await expect(servers.window('a1', 1100, 700)).resolves.toEqual({ error: 'WINDOW_FAILED' })
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('garbage and unknown ids on the child\'s output are ignored, and its stderr is read and dropped', async () => {
    const { servers, children } = harness()
    const call = track(servers.call('a1', 'browser_snapshot', {}, 'normal'))
    await settle()
    const child = children[0]!
    child.stdout.write('not json\nnull\n5\n{"jsonrpc":"2.0","id":9999,"result":{}}\n{"jsonrpc":"2.0","id":"1","result":{}}\n')
    child.stderr!.write('browser-tools: page.goto: net::ERR_NAME_NOT_RESOLVED at https://private.example\n')
    await settle()
    expect(call.value).toBeUndefined()
    expect(child.stderr!.readableFlowing).toBe(true)
    await reply(child, child.lines[0]!.id, { result: text('snapshot') })
    expect(call.value).toEqual({ reply: text('snapshot') })
  })

  it('a child with no stderr is served the same', async () => {
    const { servers, children } = harness({ withStderr: false })
    const call = servers.call('a1', 'browser_tabs', {}, 'normal')
    await settle()
    await reply(children[0]!, children[0]!.lines[0]!.id, { result: text('1 tab') })
    await expect(call).resolves.toEqual({ reply: text('1 tab') })
  })

  it('endAll ends every child', async () => {
    const { servers, children, log } = harness()
    const a1 = servers.call('a1', 'browser_snapshot', {}, 'normal')
    const a2 = servers.call('a2', 'browser_snapshot', {}, 'normal')
    await settle()
    servers.endAll()
    await expect(a1).resolves.toEqual({ error: 'ENDED' })
    await expect(a2).resolves.toEqual({ error: 'ENDED' })
    expect(children.map(child => child.stdin.writableEnded)).toEqual([true, true])
    expect(servers.end('a1', 'STOPPED')).toBe(0)
    expect(servers.end('a2', 'STOPPED')).toBe(0)
    for (const child of children) child.emit('exit')
    expect(log).not.toHaveBeenCalled()
  })

  describe('typeText (#6424)', () => {
    /** Where the person last pressed, and whether a Tab came since (rfbShaper.ts). */
    const AT = { x: 500, y: 400, tabbed: false }

    /** The agent's tool server started and answered once, a window, as before it takes a text; its lines forgotten. */
    async function answered(h: ReturnType<typeof harness>, agentId = 'a1'): Promise<FakeChild> {
      const sized = h.servers.window(agentId, 800, 600)
      await settle()
      const child = h.children.at(-1)!
      await reply(child, child.lines.at(-1)!.id, { result: { width: 800, height: 600 } })
      await sized
      child.lines.length = 0
      return child
    }

    // One just started, or started again after it went, may read its line seconds later, after the keys the person
    // typed next went (an Enter before the text): until it answers once, a text goes as keys at once.
    // So it answers once without waiting for a window or a command, it is asked one line every image answers at once
    // and that does nothing: a method none knows (browser-tools-lib.mjs `answer`), whose -32601 is its answer.
    it('a tool server that has not answered yet refuses at once, is asked one line that does nothing, never the text; again after it went', async () => {
      const h = harness()
      const first = track(h.servers.typeText('a1', '你', AT))
      await settle()
      expect(first.value).toBe('refused')
      expect(h.spawn).toHaveBeenCalledTimes(1)
      const child = h.children[0]!
      expect(child.lines).toEqual([{ jsonrpc: '2.0', id: expect.any(Number), method: 'ping', params: {} }])
      // Another text before it answers: refused, and no second line.
      const meanwhile = track(h.servers.typeText('a1', '你', AT))
      await settle()
      expect(meanwhile.value).toBe('refused')
      expect(child.lines.map(line => line.method)).toEqual(['ping'])
      await reply(child, child.lines[0]!.id, { error: { code: -32601, message: 'Unknown method ping' } })
      const typed = h.servers.typeText('a1', '你', AT)
      await settle()
      expect(child.lines.map(line => line.method)).toEqual(['ping', 'text'])
      await reply(child, child.lines[1]!.id, { result: 'typed' })
      await expect(typed).resolves.toBe('typed')

      // Killed or crashed after answering, and started again by a window not answered yet: the same.
      child.emit('exit')
      await settle()
      void h.servers.window('a1', 800, 600)
      await settle()
      const again = track(h.servers.typeText('a1', '你', AT))
      await settle()
      expect(again.value).toBe('refused')
      expect(h.spawn).toHaveBeenCalledTimes(2)
      const restarted = h.children[1]!
      expect(restarted.lines.map(line => line.method)).toEqual(['window', 'ping'])
      await reply(restarted, restarted.lines[1]!.id, { error: { code: -32601, message: 'Unknown method ping' } })
      void h.servers.typeText('a1', '你', AT)
      await settle()
      expect(restarted.lines.map(line => line.method)).toEqual(['window', 'ping', 'text'])
      expect(h.spawn).toHaveBeenCalledTimes(2)
    })

    it('is written at once beside a running call and a full queue, never as a tools/call, and answers typed', async () => {
      const h = harness()
      const { servers } = h
      const child = await answered(h)
      track(servers.call('a1', 'browser_navigate', { url: 'example.com' }, 'normal'))
      for (let n = 0; n < MAX_WAITING; n++) track(servers.call('a1', 'browser_tabs', {}, 'normal'))
      await settle()
      const typed = servers.typeText('a1', 'chào', AT)
      await settle()
      expect(child.lines[1]).toEqual({ jsonrpc: '2.0', id: expect.any(Number), method: 'text', params: { text: 'chào', x: 500, y: 400, tabbed: false } })
      await reply(child, child.lines[1]!.id, { result: 'typed' })
      await expect(typed).resolves.toBe('typed')
      // The queue never moved for it.
      expect(child.lines).toHaveLength(2)
    })

    // Refused means the text was not inserted, so the shaper may send it as keys. A tool server that goes, or says
    // nothing in time, may have inserted it: that is unknown, and the keys never follow.
    it('is refused on a refusal, an error, or a tool server that cannot start; unknown on any other answer or one that goes first', async () => {
      const h = harness()
      const { servers, start } = h
      const child = await answered(h)
      const refused = servers.typeText('a1', 'ạ', AT)
      await settle()
      await reply(child, child.lines[0]!.id, { result: 'refused' })
      await expect(refused).resolves.toBe('refused')
      const unknown = servers.typeText('a1', 'ạ', AT)
      await reply(child, child.lines[1]!.id, { error: { code: -32601, message: 'Unknown method text' } })
      await expect(unknown).resolves.toBe('refused')
      const odd = servers.typeText('a1', 'ạ', AT)
      await reply(child, child.lines[2]!.id, { result: { typed: true } })
      await expect(odd).resolves.toBe('unknown')
      const ended = servers.typeText('a1', 'ạ', AT)
      await settle()
      servers.end('a1', 'ENDED')
      await expect(ended).resolves.toBe('unknown')
      start.fails = true
      await expect(servers.typeText('a2', 'ạ', AT)).resolves.toBe('refused')
    })

    // Only an image from before `text` existed answers an error before any insert: its unknown method is refused, and
    // the shaper sends keys. Any other error, or a tool server cut off after the line was written, may follow an
    // insert: unknown, and the text is never typed again.
    it('the old image\'s unknown method is refused, so the text goes as keys', async () => {
      const h = harness()
      const child = await answered(h)
      const old = h.servers.typeText('a1', 'ạ', AT)
      await settle()
      await reply(child, child.lines[0]!.id, { error: { code: -32601, message: 'Unknown method text' } })
      await expect(old).resolves.toBe('refused')
    })

    it('any other error, or an exit after the text was written, is unknown, never keys', async () => {
      const h = harness()
      const { servers } = h
      const child = await answered(h)
      const failed = servers.typeText('a1', 'ạ', AT)
      await settle()
      await reply(child, child.lines[0]!.id, { error: { code: -32000, message: 'Target closed' } })
      await expect(failed).resolves.toBe('unknown')
      const bare = servers.typeText('a1', 'ạ', AT)
      await reply(child, child.lines[1]!.id, { error: {} })
      await expect(bare).resolves.toBe('unknown')
      const exited = servers.typeText('a1', 'ạ', AT)
      await settle()
      expect(child.lines).toHaveLength(3)
      child.emit('exit')
      await expect(exited).resolves.toBe('unknown')
    })

    // Two texts of one agent never race in its tab: the later one goes as keys after the first, in the shaper's order.
    it('one at a time per agent: another while one is unanswered is refused at once, with nothing written', async () => {
      const h = harness()
      const { servers } = h
      const child = await answered(h)
      const other = await answered(h, 'a2')
      const first = track(servers.typeText('a1', '你', AT))
      await settle()
      const second = track(servers.typeText('a1', '好', AT))
      await settle()
      expect(second.value).toBe('refused')
      expect(child.lines).toHaveLength(1)
      // Another agent's text is its own.
      void servers.typeText('a2', '好', AT)
      await settle()
      expect(other.lines).toHaveLength(1)
      await reply(child, child.lines[0]!.id, { result: 'typed' })
      expect(first.value).toBe('typed')
      // Answered, or given up on at TEXT_MS, the next is written.
      const third = track(servers.typeText('a1', '好', AT))
      await settle()
      expect(child.lines).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(TEXT_MS)
      await reply(child, child.lines[2]!.id, { result: true })
      expect(third.value).toBe('unknown')
      void servers.typeText('a1', '好', AT)
      await settle()
      expect(child.lines.map(line => line.method)).toEqual(['text', 'text', 'cancel', 'text'])
    })

    // Each text would start another `podman exec`; one that could not start once is not tried for every key the person types.
    it('after a tool server that exits without ever answering, texts are refused for 5 s, starting none', async () => {
      const { servers, children, spawn } = harness()
      const first = track(servers.typeText('a1', 'ạ', AT))
      await settle()
      children[0]!.emit('exit')
      await settle()
      expect(first.value).toBe('refused')
      const resting = track(servers.typeText('a1', 'ạ', AT))
      await settle()
      expect(resting.value).toBe('refused')
      expect(spawn).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(5_000)
      void servers.typeText('a1', 'ạ', AT)
      await settle()
      expect(spawn).toHaveBeenCalledTimes(2)
    })

    // A busy tool server may read the text after the daemon gave up on it, behind keys already sent: the cancel follows
    // the text in its input, so the tool server inserts nothing (browser-tools-lib.mjs typeWithin).
    // Answered only once the cancel is: the tool server takes it before anything it awaits, so no insert of the text
    // can start after that answer. Until then no next text is written.
    it('a text given up on, by the shaper or past TEXT_MS, is cancelled by its id right after it, and answered once the cancel is; an answered one is not', async () => {
      const h = harness()
      const child = await answered(h)
      const giveUp = new AbortController()
      const given = track(h.servers.typeText('a1', '你', AT, giveUp.signal))
      await settle()
      giveUp.abort()
      await settle()
      expect(child.lines.map(line => [line.method, line.params])).toEqual([
        ['text', { text: '你', ...AT }], ['cancel', { id: child.lines[0]!.id }],
      ])
      expect(given.value).toBeUndefined()
      const meanwhile = track(h.servers.typeText('a1', '好', AT))
      await settle()
      expect(meanwhile.value).toBe('refused')
      expect(child.lines).toHaveLength(2)
      await reply(child, child.lines[1]!.id, { result: true })
      expect(given.value).toBe('unknown')
      // The text's own answer, late, is nobody's.
      await reply(child, child.lines[0]!.id, { result: 'typed' })
      expect(given.value).toBe('unknown')

      const silent = track(h.servers.typeText('a1', '好', AT, new AbortController().signal))
      await vi.advanceTimersByTimeAsync(TEXT_MS)
      expect(child.lines.slice(2).map(line => [line.method, line.params])).toEqual([
        ['text', { text: '好', ...AT }], ['cancel', { id: child.lines[2]!.id }],
      ])
      expect(silent.value).toBeUndefined()
      // An image from before `cancel` answers it as an unknown method: an answer all the same.
      await reply(child, child.lines[3]!.id, { error: { code: -32601, message: 'Unknown method cancel' } })
      expect(silent.value).toBe('unknown')
      expect(child.kill).not.toHaveBeenCalled()

      const done = new AbortController()
      const typed = h.servers.typeText('a1', '吗', AT, done.signal)
      await settle()
      await reply(child, child.lines[4]!.id, { result: 'typed' })
      await expect(typed).resolves.toBe('typed')
      done.abort()
      await settle()
      expect(child.lines).toHaveLength(5)
    })

    // A tool server that answers neither the text nor its cancel may still insert it: it is ended, as one that hangs on
    // a command is, before the keys behind the text go.
    it('a cancel not answered in 1.5 s ends the tool server, and the text is unknown; the next text starts another', async () => {
      expect(TEXT_MS).toBe(1_500)
      const h = harness()
      const child = await answered(h)
      const running = track(h.servers.call('a1', 'browser_snapshot', {}, 'normal'))
      const silent = track(h.servers.typeText('a1', 'ạ', AT))
      await settle()
      await vi.advanceTimersByTimeAsync(TEXT_MS - 1)
      expect(child.lines.map(line => line.method)).toEqual(['tools/call', 'text'])
      await vi.advanceTimersByTimeAsync(1)
      expect(child.lines.map(line => line.method)).toEqual(['tools/call', 'text', 'cancel'])
      await vi.advanceTimersByTimeAsync(1_499)
      expect(silent.value).toBeUndefined()
      expect(child.kill).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(child.kill).toHaveBeenCalled()
      expect(child.stdin.writableEnded).toBe(true)
      expect(silent.value).toBe('unknown')
      // A failed call, not an end the agent reads as a Browser still starting, after which it might click again.
      expect(running.value).toEqual({ error: 'TOOL_FAILED' })
      expect(h.log).toHaveBeenCalledWith('agent browser a1: its tool server did not answer a cancel in time; it is started again')
      // Its late answers are nobody's; the next text starts another tool server, refused until it answers.
      await reply(child, child.lines[1]!.id, { result: 'typed' })
      const next = track(h.servers.typeText('a1', 'ạ', AT))
      await settle()
      expect(next.value).toBe('refused')
      expect(h.spawn).toHaveBeenCalledTimes(2)
    })

    // The tool server answers a cancel once its text settled, which its own TEXT_MS bounds, and INSERT_MS past it for
    // an insert already out: ended sooner, it would be ended for a text it is still at.
    it('waits 1.5 s for a cancel\'s answer, past the 900 ms the tool server gives a text and its insert', () => {
      const tools = readFileSync(new URL('../../../assets/browser/browser-tools.mjs', import.meta.url), 'utf8')
      const lib = readFileSync(new URL('../../../assets/browser/browser-tools-lib.mjs', import.meta.url), 'utf8')
      const own = Number(/^const TEXT_MS = ([\d_]+)$/m.exec(tools)?.[1]) + Number(/^const INSERT_MS = ([\d_]+)$/m.exec(lib)?.[1])
      expect(own).toBe(900)
      expect(CANCEL_MS).toBe(1_500)
      expect(CANCEL_MS).toBeGreaterThan(own)
    })

    // Its looks take at most 200 ms each (browser-tools-lib.mjs): its refusal reaches the shaper well inside its wait,
    // so the keys go then, not after the shaper gave up and sent none.
    it('the tool server bounds a text at 500 ms of its own, a third of the daemon\'s wait', () => {
      const tools = readFileSync(new URL('../../../assets/browser/browser-tools.mjs', import.meta.url), 'utf8')
      expect(/^const TEXT_MS = ([\d_]+)$/m.exec(tools)?.[1]).toBe('500')
      expect(TEXT_MS).toBe(1_500)
    })

    // A tool server that stopped reading never gets more text than this to hold.
    it('is refused, with nothing written, while 1 MiB already waits for the tool server to read it', async () => {
      const h = harness()
      const { servers } = h
      const child = await answered(h)
      const first = servers.typeText('a1', 'ạ', AT)
      await settle()
      await reply(child, child.lines[0]!.id, { result: 'typed' })
      await first
      child.stdin.pause()
      child.stdin.write(Buffer.alloc(1024 * 1024 + 1, 0x20))
      const before = child.stdin.writableLength
      const second = track(servers.typeText('a1', 'ạ', AT))
      await settle()
      expect(second.value).toBe('refused')
      expect(child.stdin.writableLength).toBe(before)
    })

    it('logs nothing of the text', async () => {
      const said = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(process.stderr, 'write')]
      const h = harness()
      const { servers, log, start } = h
      const child = await answered(h)
      const typed = servers.typeText('a1', 'bí mật', AT)
      await settle()
      await reply(child, child.lines[0]!.id, { result: 'refused' })
      await typed
      const silent = servers.typeText('a1', 'bí mật', AT)
      await vi.advanceTimersByTimeAsync(TEXT_MS + 1_500)
      await silent
      start.fails = true
      await servers.typeText('a2', 'bí mật', AT)
      for (const spy of said) expect(spy).not.toHaveBeenCalled()
      expect(log.mock.calls.flat().join(' ')).not.toMatch(/bí|mật|\b6\b/)
    })

    // Ended here with a text it has not answered, the tool server may still be at it: its cancel goes first, so one
    // that reads its input to the end inserts nothing.
    it('ended, by end() or past a call\'s limit, with a text pending, the tool server reads the text\'s cancel first', async () => {
      const h = harness()
      const child = await answered(h)
      const stopped = track(h.servers.typeText('a1', 'ạ', AT))
      await settle()
      h.servers.end('a1', 'STOPPED')
      await settle()
      expect(child.lines.map(line => [line.method, line.params])).toEqual([['text', expect.anything()], ['cancel', { id: child.lines[0]!.id }]])
      expect(child.stdin.writableEnded).toBe(true)
      expect(stopped.value).toBe('unknown')

      const timed = harness()
      const hung = await answered(timed)
      const running = track(timed.servers.call('a1', 'browser_snapshot', {}, 'normal'))
      await settle()
      await vi.advanceTimersByTimeAsync(runLimitMs('browser_snapshot') - 100)
      const pending = track(timed.servers.typeText('a1', 'ạ', AT))
      await vi.advanceTimersByTimeAsync(100)
      expect(running.value).toEqual({ error: 'TOOL_TIMEOUT' })
      expect(hung.kill).toHaveBeenCalled()
      expect(hung.lines.map(line => line.method)).toEqual(['tools/call', 'text', 'cancel'])
      expect(hung.lines[2]!.params).toEqual({ id: hung.lines[1]!.id })
      expect(pending.value).toBe('unknown')

      // Answered, or already cancelled, a text gets no cancel of its own at the end.
      const done = harness()
      const quiet = await answered(done)
      const typed = done.servers.typeText('a1', 'ạ', AT)
      await settle()
      await reply(quiet, quiet.lines[0]!.id, { result: 'typed' })
      await typed
      void done.servers.typeText('a1', 'ạ', AT)
      await vi.advanceTimersByTimeAsync(TEXT_MS)
      done.servers.end('a1', 'STOPPED')
      await settle()
      expect(quiet.lines.map(line => line.method)).toEqual(['text', 'text', 'cancel'])
    })

    /**
     * A person who types on while a text is given up has every later key, in order (#6424): the stream's shaper holds
     * them until the tool server answers the text's cancel, after which no insert of it can start
     * (browser-tools-lib.mjs typeWithin), or until the tool server is ended.
     */
    describe('with the person typing on', () => {
      const keyEvent = (down: 0 | 1, sym: number) => [4, down, 0, 0, sym >> 24 & 255, sym >> 16 & 255, sym >> 8 & 255, sym & 255]
      const tap = (sym: number) => [...keyEvent(1, sym), ...keyEvent(0, sym)]
      const press = (x: number, y: number) => [5, 1, x >> 8, x & 255, y >> 8, y & 255]
      const lift = (x: number, y: number) => [5, 0, x >> 8, x & 255, y >> 8, y & 255]
      const committed = [...Buffer.from('你')]
      // Typed after the text: letters, Enter, a press and lift, more letters.
      const meanwhile = [tap(0x61), tap(0xff0d), press(500, 600), lift(500, 600), tap(0x62)]

      async function typing() {
        const h = harness()
        const child = await answered(h)
        const shaper = new RfbShaper({ quality: 3, compression: 6, fps: 5 })
        const xvnc: number[][] = []
        shaper.onOutput((bytes) => { xvnc.push([...bytes]) })
        shaper.onText((text, at, given) => h.servers.typeText('a1', text, at, given))
        shaper.push(Uint8Array.of(...Buffer.from('RFB 003.008\n'), 1, 1, ...press(500, 400), ...lift(500, 400)))
        xvnc.length = 0
        shaper.push(Uint8Array.of(200, 0, 0, committed.length, ...committed))
        await settle()
        expect(child.lines.map(line => line.method)).toEqual(['text'])
        await vi.advanceTimersByTimeAsync(TEXT_MS)
        expect(child.lines.map(line => [line.method, line.params])).toEqual([['text', expect.anything()], ['cancel', { id: child.lines[0]!.id }]])
        for (const message of meanwhile) shaper.push(Uint8Array.from(message.flat()))
        return { h, child, xvnc }
      }

      it('a cancel answered late: nothing is inserted, and every key typed meanwhile reaches Xvnc after, in order', async () => {
        const { child, xvnc } = await typing()
        await vi.advanceTimersByTimeAsync(1_499)
        expect(xvnc).toEqual([])
        await reply(child, child.lines[1]!.id, { result: true })
        expect(xvnc.flat()).toEqual(meanwhile.flat())
        expect(child.kill).not.toHaveBeenCalled()
        // No insert can start once the cancel is answered: the text's own late answer is nobody's, and sends nothing.
        await reply(child, child.lines[0]!.id, { result: 'typed' })
        expect(xvnc.flat()).toEqual(meanwhile.flat())
      })

      it('a cancel never answered: the tool server is ended at 1.5 s, then every key typed meanwhile reaches Xvnc, in order', async () => {
        const { child, xvnc } = await typing()
        await vi.advanceTimersByTimeAsync(1_499)
        expect(xvnc).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        expect(child.kill).toHaveBeenCalled()
        expect(xvnc.flat()).toEqual(meanwhile.flat())
      })
    })
  })
})
