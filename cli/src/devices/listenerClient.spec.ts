import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { listenLocalSocket, type LocalSocketServer } from '../lib/localSocket.js'
import { fetchOverSocket } from '../lib/localTransport.js'
import { PipeUnproven } from '../lib/windows/pipeClient.js'
import { ensureDaemonToken, PIPE_AUTH_HEADER, PIPE_PROOF_HEADER, pipeProofValue } from '../lib/windows/pipeAuth.js'
import { LISTENER_MAX_CONNECTIONS } from '../services/devicesListener.js'
import { devicesListenerPath } from './listenerPath.js'
import { createDevicesProof, DEVICES_TOKEN_FILE, devicesRecordPath, writeDevicesRecord } from './listenerPipe.js'
import { REMIND_CARDS_MAX, REMIND_HEAD_MAX } from '../lib/dialReminder.js'
import { ASK_ANSWER_MAX, askDevices, streamDevices, tellDevices } from './listenerClient.js'

const FRONT = { type: 'front', app: 'ghostty' }
const dirs: string[] = []
const servers: LocalSocketServer[] = []
const squatters: Server[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const server of servers.splice(0)) await server.close()
  for (const server of squatters.splice(0)) {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// A short data folder of the test's own, so the socket is beside it and never under the developer's home.
function dataDir(): string {
  const dir = mkdtempSync('/tmp/hdc-')
  dirs.push(dir)
  return dir
}

interface Heard { method?: string; url?: string; body: string }
/** A real listener at [path], answering as [answer] says; it hears every request. With [token] it serves the pipe of
 *  that name, proving the token, as the devices do on Windows. */
async function listenAt(path: string, answer: (res: ServerResponse, body: string) => void, token?: Buffer) {
  const heard: Heard[] = []
  const server = await listenLocalSocket((req: IncomingMessage, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      heard.push({ method: req.method, url: req.url, body })
      answer(res, body)
    })
  }, path, { token })
  servers.push(server)
  return { heard, server }
}

/** A real private socket where the devices listener would be, answering as [answer] says; it hears every request. */
function listener(dir: string, answer: (res: ServerResponse) => void = res => { res.writeHead(204).end() }) {
  return listenAt(devicesListenerPath(dir)!, answer)
}

describe.skipIf(process.platform === 'win32')('tellDevices, on a socket', () => {
  it("tells the data folder's devices socket: POST /, the message as JSON, true on 204", async () => {
    const dir = dataDir()
    const { heard } = await listener(dir)
    expect(await tellDevices(dir, FRONT)).toBe(true)
    expect(heard).toEqual([{ method: 'POST', url: '/', body: '{"type":"front","app":"ghostty"}' }])
  })

  it('true on 200 with an answer', async () => {
    const dir = dataDir()
    await listener(dir, res => { res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}') })
    expect(await tellDevices(dir, FRONT)).toBe(true)
  })

  it('false when the listener answers 400, 404, 413, 429 or 500', async () => {
    const dir = dataDir()
    let status = 0
    const { heard } = await listener(dir, res => { res.writeHead(status).end() })
    for (status of [400, 404, 413, 429, 500]) expect(await tellDevices(dir, FRONT)).toBe(false)
    expect(heard).toHaveLength(5)
  })

  it('an answer is never left unread: more tells than the listener takes connections are all heard', async () => {
    const dir = dataDir()
    // An answer larger than the stream buffers before it is read: a short one is taken whole unread, and its connection freed.
    const { heard, server } = await listener(dir, res => { res.writeHead(429).end('x'.repeat(1 << 20)) })
    // One connection held by each unread answer would refuse the tells past the cap. A connection let go is either
    // closed or, on Node 24, kept alive for the next tell: both leave room, so the count of open ones proves nothing.
    server.server.maxConnections = LISTENER_MAX_CONNECTIONS
    const tells = LISTENER_MAX_CONNECTIONS + 4
    for (let i = 0; i < tells; i++) expect(await tellDevices(dir, FRONT)).toBe(false)
    expect(heard).toHaveLength(tells)
  })

  it('false with no socket there, and nothing is sent', async () => {
    const dir = dataDir()
    // A listener of another data folder hears nothing either.
    const { heard } = await listener(dataDir())
    expect(await tellDevices(dir, FRONT)).toBe(false)
    expect(heard).toEqual([])
  })

  it('a socket of another account, or one looser than 0600, is told nothing', async () => {
    const dir = dataDir()
    const { heard, server } = await listener(dir)
    const uid = process.getuid!()
    const other = vi.spyOn(process, 'getuid').mockReturnValue(uid + 1)
    expect(await tellDevices(dir, FRONT)).toBe(false)
    other.mockRestore()
    chmodSync(server.path, 0o666)
    expect(await tellDevices(dir, FRONT)).toBe(false)
    chmodSync(server.path, 0o600)
    chmodSync(dir, 0o777)
    expect(await tellDevices(dir, FRONT)).toBe(false)
    expect(heard).toEqual([])
    // The same socket, private again, is told.
    chmodSync(dir, 0o700)
    expect(await tellDevices(dir, FRONT)).toBe(true)
    expect(heard).toHaveLength(1)
  })

  it('false when the listener does not answer in time', async () => {
    const dir = dataDir()
    const { heard } = await listener(dir, () => {})
    expect(await tellDevices(dir, FRONT, { timeoutMs: 50 })).toBe(false)
    expect(heard).toHaveLength(1)
  })
})

describe('tellDevices, anywhere', () => {
  it('never throws', async () => {
    const rejects = vi.fn<typeof globalThis.fetch>(async () => { throw new TypeError('fetch failed') })
    expect(await tellDevices('/tmp/hdc-none', FRONT, { platform: 'linux', fetch: rejects })).toBe(false)
    const throws = vi.fn<typeof globalThis.fetch>(() => { throw new TypeError('fetch failed') })
    expect(await tellDevices('/tmp/hdc-none', FRONT, { platform: 'linux', fetch: throws })).toBe(false)
    expect(rejects).toHaveBeenCalledOnce()
    expect(throws).toHaveBeenCalledOnce()
  })
})

const TABS = { type: 'tabs' }
const LINE = '{"app":"terminal-app","tty":"/dev/ttys023"}\n'
const RAISE_LINE = '{"app":"iterm","tty":"/dev/ttys4","raise":true}\n'
const open = () => new AbortController().signal

/** A listener that answers each request with an NDJSON stream left open, for the test to write on and end. */
async function streamer(dir: string) {
  const answers: ServerResponse[] = []
  const { heard } = await listener(dir, res => {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' }).flushHeaders()
    answers.push(res)
  })
  return { heard, answers }
}

describe.skipIf(process.platform === 'win32')('streamDevices, on a socket', () => {
  it('streamDevices posts the message and hands each chunk on until the listener ends the stream: true', async () => {
    const dir = dataDir()
    const { heard, answers } = await streamer(dir)
    // A listener ends a stream's body, or destroys its connection (services/devicesListener.ts): either is its end.
    const ends = [(res: ServerResponse) => res.end(), (res: ServerResponse) => res.destroy()]
    for (const [i, end] of ends.entries()) {
      const chunks: Buffer[] = []
      const done = streamDevices(dir, TABS, data => { chunks.push(data) }, { signal: open() })
      await vi.waitFor(() => expect(answers).toHaveLength(i + 1))
      const res = answers[i]!
      res.write(LINE)
      await vi.waitFor(() => expect(Buffer.concat(chunks).toString()).toBe(LINE))
      res.write(RAISE_LINE)
      await vi.waitFor(() => expect(Buffer.concat(chunks).toString()).toBe(`${LINE}${RAISE_LINE}`))
      expect(chunks.every(chunk => Buffer.isBuffer(chunk))).toBe(true)
      end(res)
      expect(await done).toBe(true)
    }
    expect(heard).toEqual([
      { method: 'POST', url: '/', body: '{"type":"tabs"}' },
      { method: 'POST', url: '/', body: '{"type":"tabs"}' },
    ])
  })

  it('false for no socket, a socket of another account, a 404, a 429 and no answer in 2 s', async () => {
    const chunk = vi.fn()
    // No socket there: a listener of another data folder hears nothing.
    const { heard: elsewhere } = await listener(dataDir())
    expect(await streamDevices(dataDir(), TABS, chunk, { signal: open() })).toBe(false)
    expect(elsewhere).toEqual([])
    const dir = dataDir()
    let status = 0, taken = () => {}
    const { heard } = await listener(dir, res => { if (status) res.writeHead(status).end('{"error":"Not now."}'); else taken() })
    const other = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
    expect(await streamDevices(dir, TABS, chunk, { signal: open() })).toBe(false)
    other.mockRestore()
    expect(heard).toEqual([])
    for (status of [404, 429]) expect(await streamDevices(dir, TABS, chunk, { signal: open() })).toBe(false)
    expect(heard).toHaveLength(2)
    // A listener that takes the request and never answers. Not vi.waitFor, which moves fake timers on as it waits.
    status = 0
    const reached = new Promise<void>(resolve => { taken = resolve })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const done = streamDevices(dir, TABS, chunk, { signal: open() })
      await reached
      await vi.advanceTimersByTimeAsync(1_999)
      expect(await Promise.race([done, 'waiting'])).toBe('waiting')
      await vi.advanceTimersByTimeAsync(1)
      expect(await done).toBe(false)
    } finally { vi.useRealTimers() }
    expect(chunk).not.toHaveBeenCalled()
  })

  it('an abort ends it and lets its connection go', async () => {
    const dir = dataDir()
    const { answers } = await streamer(dir)
    const abort = new AbortController()
    const chunks: Buffer[] = []
    const done = streamDevices(dir, TABS, data => { chunks.push(data) }, { signal: abort.signal })
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    answers[0]!.write(LINE)
    await vi.waitFor(() => expect(chunks).toHaveLength(1))
    const gone = new Promise(resolve => answers[0]!.socket!.once('close', resolve))
    abort.abort()
    // It had opened.
    expect(await done).toBe(true)
    await gone
    // Aborted before an answer: none had opened.
    const quiet = dataDir()
    const { heard } = await listener(quiet, () => {})
    const before = new AbortController()
    const unanswered = streamDevices(quiet, TABS, vi.fn(), { signal: before.signal })
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    before.abort()
    expect(await unanswered).toBe(false)
  })
})

describe('streamDevices, anywhere', () => {
  it('never throws', async () => {
    const rejects = vi.fn<typeof globalThis.fetch>(async () => { throw new TypeError('fetch failed') })
    expect(await streamDevices('/tmp/hdc-none', TABS, vi.fn(), { signal: open(), platform: 'linux', fetch: rejects })).toBe(false)
    const throws = vi.fn<typeof globalThis.fetch>(() => { throw new TypeError('fetch failed') })
    expect(await streamDevices('/tmp/hdc-none', TABS, vi.fn(), { signal: open(), platform: 'linux', fetch: throws })).toBe(false)
    // A body that breaks part way, once its first chunk is read: the stream had opened, and that chunk was handed on.
    let pulls = 0
    const breaks = vi.fn<typeof globalThis.fetch>(async () => new Response(new ReadableStream({
      pull(body) { if (pulls++ === 0) body.enqueue(Buffer.from(LINE)); else body.error(new Error('reset')) },
    }), { status: 200 }))
    const chunk = vi.fn()
    expect(await streamDevices('/tmp/hdc-none', TABS, chunk, { signal: open(), platform: 'linux', fetch: breaks })).toBe(true)
    expect(chunk.mock.calls.map(([data]) => String(data))).toEqual([LINE])
    expect(rejects).toHaveBeenCalledOnce()
    expect(throws).toHaveBeenCalledOnce()
  })
})

describe('streamDevices tells refused why a stream did not open', () => {
  const streamed = async (dir: string, options: Partial<Parameters<typeof streamDevices>[3]> = {}) => {
    const refused = vi.fn<(why: number | 'no listener' | 'unproven' | 'timeout' | 'error') => void>()
    const opened = await streamDevices(dir, TABS, vi.fn(), { signal: open(), ...options, refused })
    return { opened, whys: refused.mock.calls.map(([why]) => why) }
  }

  describe.skipIf(process.platform === 'win32')('on a socket', () => {
    it("the 409, the 404, 'no listener', 'unproven' and 'timeout'", async () => {
      expect(await streamed(dataDir())).toEqual({ opened: false, whys: ['no listener'] })
      const dir = dataDir()
      let status = 409
      await listener(dir, res => { if (status) res.writeHead(status).end('{"error":"Not now."}') })
      expect(await streamed(dir)).toEqual({ opened: false, whys: [409] })
      status = 404
      expect(await streamed(dir)).toEqual({ opened: false, whys: [404] })
      const other = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
      expect(await streamed(dir)).toEqual({ opened: false, whys: ['unproven'] })
      other.mockRestore()
      status = 0
      expect(await streamed(dir, { timeoutMs: 50 })).toEqual({ opened: false, whys: ['timeout'] })
    })

    it('nothing once the stream opened, however it then ended', async () => {
      const dir = dataDir()
      const { answers } = await streamer(dir)
      const refused = vi.fn()
      const done = streamDevices(dir, TABS, vi.fn(), { signal: open(), refused })
      await vi.waitFor(() => expect(answers).toHaveLength(1))
      answers[0]!.destroy()
      expect(await done).toBe(true)
      expect(refused).not.toHaveBeenCalled()
    })
  })

  it("'no listener' for a refused connection, 'unproven' for a pipe that did not prove itself, else 'error'", async () => {
    const failing = (cause?: object) => vi.fn<typeof globalThis.fetch>(async () => { throw new TypeError('fetch failed', { cause }) })
    for (const code of ['ECONNREFUSED', 'ENOENT']) {
      expect(await streamed('/tmp/hdc-none', { platform: 'linux', fetch: failing({ code }) })).toEqual({ opened: false, whys: ['no listener'] })
    }
    expect(await streamed('/tmp/hdc-none', { platform: 'linux', fetch: failing({ code: 'ECONNRESET' }) })).toEqual({ opened: false, whys: ['error'] })
    expect(await streamed('/tmp/hdc-none', { platform: 'linux', fetch: failing() })).toEqual({ opened: false, whys: ['error'] })
    const unproven = vi.fn<typeof globalThis.fetch>(async () => { throw new PipeUnproven('\\\\.\\pipe\\x') })
    expect(await streamed('/tmp/hdc-none', { platform: 'linux', fetch: unproven })).toEqual({ opened: false, whys: ['unproven'] })
  })
})

const NOTICE = { type: 'notice', text: 'Turn on the VPN' }
const json = (body: string) => (res: ServerResponse) => { res.writeHead(200, { 'content-type': 'application/json' }).end(body) }

describe.skipIf(process.platform === 'win32')('askDevices, on a socket', () => {
  it("the answer's object on a 200", async () => {
    const dir = dataDir()
    const { heard } = await listener(dir, json('{"result":"shown"}'))
    expect(await askDevices(dir, NOTICE)).toEqual({ result: 'shown' })
    expect(heard).toEqual([{ method: 'POST', url: '/', body: JSON.stringify(NOTICE) }])
  })

  it('the status for a 204, 400, 404, 413, 429 and 500, its body unread', async () => {
    const dir = dataDir()
    let status = 0
    const { heard } = await listener(dir, res => { res.writeHead(status).end(status === 204 ? undefined : '{"result":"shown"}') })
    for (status of [204, 400, 404, 413, 429, 500]) expect(await askDevices(dir, NOTICE)).toBe(status)
    expect(heard).toHaveLength(6)
  })

  it('null for a body that is not a JSON object, or is over ASK_ANSWER_MAX bytes', async () => {
    const dir = dataDir()
    let body = ''
    await listener(dir, res => json(body)(res))
    const big = JSON.stringify({ result: 'x'.repeat(ASK_ANSWER_MAX + 1 - '{"result":""}'.length) })
    for (body of ['[]', '"x"', '{not json', 'null', big]) expect(await askDevices(dir, NOTICE)).toBeNull()
    // At the bound, an object is still read.
    body = JSON.stringify({ result: 'x'.repeat(ASK_ANSWER_MAX - '{"result":""}'.length) })
    expect(Buffer.byteLength(body)).toBe(ASK_ANSWER_MAX)
    expect(await askDevices(dir, NOTICE)).toEqual(JSON.parse(body))
  })

  // The Stop hook's answer is the largest this default takes: a yes and the most cards a reminder lists, each head at
  // its longest in letters that take four bytes each.
  it('ten cards of eighty four-byte letters fit ASK_ANSWER_MAX', async () => {
    const dir = dataDir()
    const cards = Array.from({ length: REMIND_CARDS_MAX }, (_, i) => ({ id: `0000000${i.toString(16)}`, head: '𝄞'.repeat(REMIND_HEAD_MAX) }))
    const body = JSON.stringify({ nudge: true, cards })
    expect(Buffer.byteLength(body)).toBeGreaterThan(REMIND_CARDS_MAX * REMIND_HEAD_MAX * 4)
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(ASK_ANSWER_MAX)
    await listener(dir, res => json(body)(res))
    expect(await askDevices(dir, NOTICE)).toEqual({ nudge: true, cards })
  })

  it('maxBytes lets a larger answer through, and the default still refuses past ASK_ANSWER_MAX', async () => {
    const dir = dataDir()
    let body = ''
    await listener(dir, res => json(body)(res))
    body = JSON.stringify({ cards: 'x'.repeat(8192 - '{"cards":""}'.length) })
    expect(Buffer.byteLength(body)).toBe(8192)
    expect(await askDevices(dir, NOTICE, { maxBytes: 8192 })).toEqual(JSON.parse(body))
    expect(await askDevices(dir, NOTICE)).toBeNull()
    body = JSON.stringify({ cards: 'x'.repeat(8193 - '{"cards":""}'.length) })
    expect(await askDevices(dir, NOTICE, { maxBytes: 8192 })).toBeNull()
  })

  it('null with no socket and with a socket of another account, and nothing is sent', async () => {
    const { heard: elsewhere } = await listener(dataDir(), json('{"result":"shown"}'))
    expect(await askDevices(dataDir(), NOTICE)).toBeNull()
    expect(elsewhere).toEqual([])
    const dir = dataDir()
    const { heard } = await listener(dir, json('{"result":"shown"}'))
    const other = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
    expect(await askDevices(dir, NOTICE)).toBeNull()
    other.mockRestore()
    expect(heard).toEqual([])
  })

  it('null when the listener does not answer in time', async () => {
    const dir = dataDir()
    const { heard } = await listener(dir, () => {})
    expect(await askDevices(dir, NOTICE, { timeoutMs: 50 })).toBeNull()
    expect(heard).toHaveLength(1)
    // Headers in time, the body never ending: the bound covers the body too.
    const slow = dataDir()
    await listener(slow, res => { res.writeHead(200, { 'content-type': 'application/json' }).write('{"result":') })
    expect(await askDevices(slow, NOTICE, { timeoutMs: 50 })).toBeNull()
  })

  it('more asks than the listener takes connections are all answered', async () => {
    const dir = dataDir()
    // An answer larger than the stream buffers before it is read, so an unread one would hold its connection.
    const { heard, server } = await listener(dir, res => { res.writeHead(200).end('x'.repeat(1 << 20)) })
    server.server.maxConnections = LISTENER_MAX_CONNECTIONS
    const asks = LISTENER_MAX_CONNECTIONS + 4
    for (let i = 0; i < asks; i++) expect(await askDevices(dir, NOTICE)).toBeNull()
    expect(heard).toHaveLength(asks)
  })
})

describe('askDevices, anywhere', () => {
  it('never throws', async () => {
    const rejects = vi.fn<typeof globalThis.fetch>(async () => { throw new TypeError('fetch failed') })
    expect(await askDevices('/tmp/hdc-none', NOTICE, { platform: 'linux', fetch: rejects })).toBeNull()
    const breaks = vi.fn<typeof globalThis.fetch>(async () => new Response(new ReadableStream({
      pull(body) { body.error(new Error('reset')) },
    }), { status: 200 }))
    expect(await askDevices('/tmp/hdc-none', NOTICE, { platform: 'linux', fetch: breaks })).toBeNull()
  })
})

// Run 45948212750 printed `no dial` with nothing to say which of these nulls it was.
describe('askDevices says why it answers null', () => {
  const asked = async (dir: string, options: Parameters<typeof askDevices>[2] = {}) => {
    const why = vi.fn<(reason: string) => void>()
    const answer = await askDevices(dir, NOTICE, { ...options, why })
    return { answer, reasons: why.mock.calls.map(([reason]) => reason) }
  }

  describe.skipIf(process.platform === 'win32')('on a socket', () => {
    it('no listener with no socket there', async () => {
      expect(await asked(dataDir())).toEqual({ answer: null, reasons: ['no listener'] })
    })

    it('unproven for a socket of another account, or one looser than 0600', async () => {
      const dir = dataDir()
      const { server } = await listener(dir, json('{"result":"shown"}'))
      const other = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
      expect(await asked(dir)).toEqual({ answer: null, reasons: ['unproven'] })
      other.mockRestore()
      chmodSync(server.path, 0o666)
      expect(await asked(dir)).toEqual({ answer: null, reasons: ['unproven'] })
    })

    it('a timeout says whether the headers had come, and how long since the send', async () => {
      const dir = dataDir()
      await listener(dir, () => {})
      const before = await asked(dir, { timeoutMs: 50 })
      expect(before.answer).toBeNull()
      expect(before.reasons).toHaveLength(1)
      expect(before.reasons[0]).toMatch(/^timeout before headers \(\d+ ms\)$/)
      const slow = dataDir()
      await listener(slow, res => { res.writeHead(200, { 'content-type': 'application/json' }).write('{"result":') })
      const body = await asked(slow, { timeoutMs: 50 })
      expect(body.answer).toBeNull()
      expect(body.reasons).toHaveLength(1)
      expect(body.reasons[0]).toMatch(/^timeout in the body \(\d+ ms\)$/)
    })

    it('too big, not json, not an object', async () => {
      const dir = dataDir()
      let body = ''
      await listener(dir, res => json(body)(res))
      body = 'x'.repeat(ASK_ANSWER_MAX + 1)
      expect(await asked(dir)).toEqual({ answer: null, reasons: ['too big'] })
      body = '{not json'
      expect(await asked(dir)).toEqual({ answer: null, reasons: ['not json'] })
      for (body of ['[]', '"x"', 'null']) expect(await asked(dir)).toEqual({ answer: null, reasons: ['not an object'] })
    })

    it('nothing for a 200 object or a 400', async () => {
      const dir = dataDir()
      let status = 200
      await listener(dir, res => { res.writeHead(status, { 'content-type': 'application/json' }).end('{"result":"shown"}') })
      expect(await asked(dir)).toEqual({ answer: { result: 'shown' }, reasons: [] })
      status = 400
      expect(await asked(dir)).toEqual({ answer: 400, reasons: [] })
    })
  })

  it("an error's code and nothing of its message; no listener for a refused or missing one", async () => {
    const failing = (cause?: object) => vi.fn<typeof globalThis.fetch>(async () => { throw new TypeError('fetch failed', { cause }) })
    const reset = await asked('/tmp/hdc-none', {
      platform: 'linux', fetch: failing({ code: 'ECONNRESET', message: 'read ECONNRESET /Users/x/data' }),
    })
    expect(reset).toEqual({ answer: null, reasons: ['error ECONNRESET'] })
    expect(reset.reasons.join()).not.toContain('/Users/x')
    for (const code of ['ECONNREFUSED', 'ENOENT']) {
      expect(await asked('/tmp/hdc-none', { platform: 'linux', fetch: failing({ code }) })).toEqual({ answer: null, reasons: ['no listener'] })
    }
    expect(await asked('/tmp/hdc-none', { platform: 'linux', fetch: failing() })).toEqual({ answer: null, reasons: ['error'] })
  })

  it('a body read that fails with ECONNRESET: its code, carried on the error itself, and nothing of its message', async () => {
    const reset = Object.assign(new Error('read ECONNRESET /Users/x/data'), { code: 'ECONNRESET' })
    const body = new ReadableStream<Uint8Array>({ start: controller => controller.error(reset) })
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(body, { status: 200 }))
    const read = await asked('/tmp/hdc-none', { platform: 'linux', fetch })
    expect(read).toEqual({ answer: null, reasons: ['error ECONNRESET'] })
  })
})

/** This process's event loop held for [ms], as a busy CLI or daemon holds it: not a wait, the repro. */
const hold = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** [answer], then the loop held for [ms]: the answer is with the kernel by then, as Node writes it in a nextTick, and
 *  the loop runs again only past the client's bound. */
const answerThenHold = (answer: (res: ServerResponse) => void, ms = 400) => (res: ServerResponse) => {
  answer(res)
  setImmediate(() => hold(ms))
}

/** A listener's late answer, [ms] after the request with the loop free; `written` settles once it was sent. */
function lateAnswer(answer: (res: ServerResponse) => void, ms = 500) {
  let sent = () => {}
  const written = new Promise<void>(resolve => { sent = resolve })
  return { written, answer: (res: ServerResponse) => { setTimeout(() => { answer(res); sent() }, ms) } }
}

// Run 45948212750: the devices logged `shown` at 06:06:58.843 and the CLI printed `no dial` about 5 s later. Node runs a
// timer that expired while the loop was held before it reads a socket that became readable meanwhile.
describe.skipIf(process.platform === 'win32')('an answer that arrived inside the bound is taken, though the loop runs again only after it', () => {
  it('tellDevices: true', async () => {
    const dir = dataDir()
    await listener(dir, answerThenHold(res => { res.writeHead(204).end() }))
    expect(await tellDevices(dir, FRONT, { timeoutMs: 100 })).toBe(true)
  })

  it('askDevices: the answer, with no why', async () => {
    const dir = dataDir()
    await listener(dir, answerThenHold(json('{"result":"shown"}')))
    const why = vi.fn()
    expect(await askDevices(dir, NOTICE, { timeoutMs: 100, why })).toEqual({ result: 'shown' })
    expect(why).not.toHaveBeenCalled()
  })

  it('streamDevices, held past its default 2 s for the headers: true, and the chunk handed on', async () => {
    const dir = dataDir()
    await listener(dir, answerThenHold(res => { res.writeHead(200, { 'content-type': 'application/x-ndjson' }).end(LINE) }, 2500))
    const chunks: Buffer[] = []
    expect(await streamDevices(dir, TABS, data => { chunks.push(data) }, { signal: open() })).toBe(true)
    expect(Buffer.concat(chunks).toString()).toBe(LINE)
  })

  // Review Focus 2: the fix gives the loop one turn to read what arrived, never a longer bound.
  it('askDevices: an answer that comes after the bound, the loop free, is still a timeout', async () => {
    const dir = dataDir()
    const late = lateAnswer(json('{"result":"shown"}'))
    await listener(dir, late.answer)
    const why = vi.fn<(reason: string) => void>()
    expect(await askDevices(dir, NOTICE, { timeoutMs: 100, why })).toBeNull()
    expect(why.mock.calls).toEqual([[expect.stringMatching(/^timeout before headers/)]])
    await late.written
  })

  it('streamDevices: the headers are bounded by timeoutMs, and an answer after it, the loop free, is none', async () => {
    const dir = dataDir()
    const late = lateAnswer(res => { res.writeHead(200, { 'content-type': 'application/x-ndjson' }).end(LINE) })
    await listener(dir, late.answer)
    const chunk = vi.fn()
    expect(await streamDevices(dir, TABS, chunk, { signal: open(), timeoutMs: 100 })).toBe(false)
    expect(chunk).not.toHaveBeenCalled()
    await late.written
  })
})

/** `fetch` to the devices' socket at [dir] with the loop held for [ms] once a send starts: connecting and writing the
 *  request take a loop turn, so the request is on the wire only after the client's bound. */
function heldBeforeTheWire(dir: string, ms = 400): typeof fetch {
  const send = fetchOverSocket(devicesListenerPath(dir)!)
  return (input, init) => {
    const answer = send(input, init)
    hold(ms)
    return answer
  }
}

// Final review: a loop held between the bound's start and the request being written still let the abort win, the
// listener logging `shown` and the CLI printing `no dial`.
describe.skipIf(process.platform === 'win32')('the loop held past the bound before the request is on the wire: the answer is taken', () => {
  it('tellDevices: true', async () => {
    const dir = dataDir()
    const { heard } = await listener(dir)
    expect(await tellDevices(dir, FRONT, { fetch: heldBeforeTheWire(dir), timeoutMs: 100 })).toBe(true)
    expect(heard).toHaveLength(1)
  })

  it('askDevices: the answer, with no why', async () => {
    const dir = dataDir()
    await listener(dir, json('{"result":"shown"}'))
    const why = vi.fn()
    expect(await askDevices(dir, NOTICE, { fetch: heldBeforeTheWire(dir), timeoutMs: 100, why })).toEqual({ result: 'shown' })
    expect(why).not.toHaveBeenCalled()
  })

  it('streamDevices: true, and the chunk handed on', async () => {
    const dir = dataDir()
    await listener(dir, res => { res.writeHead(200, { 'content-type': 'application/x-ndjson' }).end(LINE) })
    const chunks: Buffer[] = []
    const fetch = heldBeforeTheWire(dir)
    expect(await streamDevices(dir, TABS, data => { chunks.push(data) }, { fetch, signal: open(), timeoutMs: 100 })).toBe(true)
    expect(Buffer.concat(chunks).toString()).toBe(LINE)
  })
})

// On Windows the devices listen on the pipe their record names, and each request and answer proves devices-token
// (listenerPipe.ts). Here the pipe is a socket named harness-<id> in the data folder, which isPipePath takes off Windows.
describe('over a pipe', () => {
  const filetime = (ms: number) => `w:${(BigInt(Math.floor(ms)) + 11_644_473_600_000n) * 10_000n}`

  /** A data folder with the devices' token and a record of a pipe in it, and a proof whose table, counted, has this
   *  process running for an hour; [log] says when the table is read. */
  function piped(over: { alive?: () => boolean; log?: string[] } = {}) {
    const dir = dataDir()
    const pipe = join(dir, `harness-${randomBytes(16).toString('hex')}`)
    const token = ensureDaemonToken(dir, DEVICES_TOKEN_FILE)
    writeDevicesRecord(dir, { pipe, pid: process.pid })
    const counts = { rows: 0 }
    const started = filetime(Date.now() - 3_600_000)
    const proof = createDevicesProof({ liveness: {
      alive: over.alive ?? (() => true),
      rows: async () => {
        counts.rows++
        over.log?.push('table')
        return [{ pid: process.pid, executable: 'node.exe', startMarker: started }]
      },
    } })
    return { dir, pipe, token, counts, options: { platform: 'win32' as const, proof } }
  }

  /** The devices' listener on [pipe], proving [token]; [log] says when a connection comes. */
  async function onPipe(
    pipe: string, token: Buffer, answer: (res: ServerResponse, body: string) => void = res => { res.writeHead(204).end() },
    log: string[] = [],
  ) {
    const served = await listenAt(pipe, answer, token)
    served.server.server.on('connection', () => { log.push('connection') })
    return { ...served, log }
  }

  /** Something other than the devices on [pipe]: a plain HTTP server answering every request as [answer] says. Its
   *  log says when a connection comes. */
  async function squat(pipe: string, answer: (req: IncomingMessage, res: ServerResponse) => void) {
    const log: string[] = []
    const server = createServer((req, res) => { req.resume(); req.on('end', () => answer(req, res)) })
    server.on('connection', () => { log.push('connection') })
    await new Promise<void>(resolve => { server.listen(pipe, resolve) })
    squatters.push(server)
    return log
  }

  it("tells, asks and streams the listener the record names, proving the devices' token", async () => {
    const { dir, pipe, token, options } = piped()
    const { heard } = await onPipe(pipe, token, (res, body) => {
      const { type } = JSON.parse(body) as { type: string }
      if (type === 'front') res.writeHead(204).end()
      else if (type === 'notice') json('{"result":"shown"}')(res)
      else res.writeHead(200, { 'content-type': 'application/x-ndjson' }).end(`${LINE}${RAISE_LINE}`)
    })
    expect(await tellDevices(dir, FRONT, options)).toBe(true)
    expect(await askDevices(dir, NOTICE, options)).toEqual({ result: 'shown' })
    const chunks: Buffer[] = []
    expect(await streamDevices(dir, TABS, data => { chunks.push(data) }, { ...options, signal: open() })).toBe(true)
    expect(Buffer.concat(chunks).toString()).toBe(`${LINE}${RAISE_LINE}`)
    expect(heard).toEqual([FRONT, NOTICE, TABS].map(message => ({ method: 'POST', url: '/', body: JSON.stringify(message) })))
  })

  it('twenty tells read the table once', async () => {
    const { dir, pipe, token, counts, options } = piped()
    const { heard } = await onPipe(pipe, token)
    for (let tell = 0; tell < 20; tell++) expect(await tellDevices(dir, FRONT, options)).toBe(true)
    expect(heard).toHaveLength(20)
    expect(counts.rows).toBe(1)
  })

  // Review Focus 1: inside the minute a proof is held, a pid given to another process passes the cheap check.
  it('a failed connection proves again', async () => {
    const log: string[] = []
    const { dir, pipe, token, options } = piped({ log })
    const first = await onPipe(pipe, token, undefined, log)
    expect(await tellDevices(dir, FRONT, options)).toBe(true)
    await first.server.close()
    // Sent on the proof the first tell left, without the table: nothing listens.
    expect(await tellDevices(dir, FRONT, options)).toBe(false)
    expect(log).toEqual(['table', 'connection'])
    await onPipe(pipe, token, undefined, log)
    expect(await tellDevices(dir, FRONT, options)).toBe(true)
    expect(log).toEqual(['table', 'connection', 'table', 'connection'])
  })

  // A refusal that proves the token is the devices' own answer: the proof stands.
  it('a proven 429 or 400 keeps the proof: the calls after it read no table', async () => {
    const { dir, pipe, token, counts, options } = piped()
    let status = 429
    const { heard } = await onPipe(pipe, token, res => { res.writeHead(status).end() })
    expect(await tellDevices(dir, FRONT, options)).toBe(false)
    status = 400
    expect(await askDevices(dir, NOTICE, options)).toBe(400)
    expect(await streamDevices(dir, TABS, vi.fn(), { ...options, signal: open() })).toBe(false)
    expect(heard).toHaveLength(3)
    expect(counts.rows).toBe(1)
  })

  // No answer in time proves nothing: the pid may have gone to another process inside the minute.
  it('a listener that takes a message and never answers drops the proof: the next call reads the table', async () => {
    const { dir, pipe, token, counts, options } = piped()
    let answers = false
    const { heard } = await onPipe(pipe, token, res => { if (answers) res.writeHead(204).end() })
    expect(await tellDevices(dir, FRONT, { ...options, timeoutMs: 50 })).toBe(false)
    expect(counts.rows).toBe(1)
    answers = true
    expect(await tellDevices(dir, FRONT, options)).toBe(true)
    expect(counts.rows).toBe(2)
    expect(heard).toHaveLength(2)
  })

  it('no record: false, null, false, and nothing connects', async () => {
    const { dir, pipe, token, options } = piped()
    rmSync(devicesRecordPath(dir))
    const { log } = await onPipe(pipe, token)
    expect(await tellDevices(dir, FRONT, options)).toBe(false)
    expect(await askDevices(dir, NOTICE, options)).toBeNull()
    expect(await streamDevices(dir, TABS, vi.fn(), { ...options, signal: open() })).toBe(false)
    expect(log).toEqual([])
  })

  it('the recorded process gone: false, null, false, and nothing connects', async () => {
    const { dir, pipe, token, counts, options } = piped({ alive: () => false })
    const { log } = await onPipe(pipe, token)
    expect(await tellDevices(dir, FRONT, options)).toBe(false)
    expect(await askDevices(dir, NOTICE, options)).toBeNull()
    expect(await streamDevices(dir, TABS, vi.fn(), { ...options, signal: open() })).toBe(false)
    expect(log).toEqual([])
    expect(counts.rows).toBe(0)
  })

  // Review Focus 2: something else answers on the recorded name.
  it('an answer with no proof or a wrong one is dropped: false, null, false, and each next call reads the table again', async () => {
    const proofs: Array<(nonce: string) => string | undefined> = [() => undefined, nonce => pipeProofValue(randomBytes(32), nonce)]
    for (const proofFor of proofs) {
      const { dir, pipe, counts, options } = piped()
      const log = await squat(pipe, (req, res) => {
        const proof = proofFor(String(req.headers[PIPE_AUTH_HEADER]).split('.')[0]!)
        res.writeHead(200, { 'content-type': 'application/json', ...(proof ? { [PIPE_PROOF_HEADER]: proof } : {}) }).end('{"result":"shown"}')
      })
      expect(await tellDevices(dir, FRONT, options)).toBe(false)
      expect(counts.rows).toBe(1)
      expect(await askDevices(dir, NOTICE, options)).toBeNull()
      expect(counts.rows).toBe(2)
      const chunk = vi.fn()
      expect(await streamDevices(dir, TABS, chunk, { ...options, signal: open() })).toBe(false)
      expect(counts.rows).toBe(3)
      expect(chunk).not.toHaveBeenCalled()
      expect(log).toHaveLength(3)
    }
  })

  describe('askDevices says why it answers null', () => {
    const asked = async (dir: string, options: Parameters<typeof askDevices>[2]) => {
      const why = vi.fn<(reason: string) => void>()
      const answer = await askDevices(dir, NOTICE, { ...options, why })
      return { answer, reasons: why.mock.calls.map(([reason]) => reason) }
    }

    it('no listener with no record, or the recorded process gone', async () => {
      const recordless = piped()
      rmSync(devicesRecordPath(recordless.dir))
      expect(await asked(recordless.dir, recordless.options)).toEqual({ answer: null, reasons: ['no listener'] })
      const gone = piped({ alive: () => false })
      expect(await asked(gone.dir, gone.options)).toEqual({ answer: null, reasons: ['no listener'] })
    })

    it('unproven for an answer with no proof or a wrong one', async () => {
      const proofs: Array<(nonce: string) => string | undefined> = [() => undefined, nonce => pipeProofValue(randomBytes(32), nonce)]
      for (const proofFor of proofs) {
        const { dir, pipe, options } = piped()
        await squat(pipe, (req, res) => {
          const proof = proofFor(String(req.headers[PIPE_AUTH_HEADER]).split('.')[0]!)
          res.writeHead(200, { 'content-type': 'application/json', ...(proof ? { [PIPE_PROOF_HEADER]: proof } : {}) }).end('{"result":"shown"}')
        })
        expect(await asked(dir, options)).toEqual({ answer: null, reasons: ['unproven'] })
      }
    })
  })

  it('an answer that arrived inside the bound is taken, though the loop runs again only after it', async () => {
    const { dir, pipe, token, options } = piped()
    await onPipe(pipe, token, answerThenHold(json('{"result":"shown"}')))
    const why = vi.fn()
    expect(await askDevices(dir, NOTICE, { ...options, timeoutMs: 100, why })).toEqual({ result: 'shown' })
    expect(why).not.toHaveBeenCalled()
  })

  it("a devices-token other than the listener's: false, null, false, and the listener takes nothing", async () => {
    const { dir, pipe, options } = piped()
    const { heard } = await onPipe(pipe, randomBytes(32))
    expect(await tellDevices(dir, FRONT, options)).toBe(false)
    expect(await askDevices(dir, NOTICE, options)).toBeNull()
    expect(await streamDevices(dir, TABS, vi.fn(), { ...options, signal: open() })).toBe(false)
    expect(heard).toEqual([])
  })
})
