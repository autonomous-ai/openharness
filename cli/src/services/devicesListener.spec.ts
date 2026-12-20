import { randomBytes } from 'node:crypto'
import { Agent, request } from 'node:http'
import { connect, type Socket } from 'node:net'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_IDS } from '../cable/hosts/hostDetect.js'
import { FRONT_NONE } from '../cable/hosts/frontApp.js'
import { TAB_APPS, type Tab } from '../cable/hosts/tabs.js'
import { THREAD_TITLE_MAX } from '../cable/hosts/threadTitle.js'
import { DEVICES_TOKEN_FILE, devicesRecordPath, readDevicesRecord, writeDevicesRecord } from '../devices/listenerPipe.js'
import { listenLocalSocket } from '../lib/localSocket.js'
import { newPipeNonce, PIPE_AUTH_HEADER, PIPE_PROOF_HEADER, pipeAuthValue, pipeProofValue, readDaemonToken } from '../lib/windows/pipeAuth.js'
import {
  ATTACH_MAX_BYTES, ATTACH_PER_SECOND, attachHandler, DIAL_MAX_BYTES, DIAL_NAME_MAX, DIAL_PER_SECOND, dialStream, FRONT_MAX_BYTES, FRONT_PER_SECOND,
  frontHandler, LISTENER_DROPPED_PER_SECOND, LISTENER_MAX_CONNECTIONS, NOTICE_ANSWER_MS, NOTICE_CARDS_MAX_BYTES, NOTICE_CARDS_PER_SECOND, NOTICE_MAX_BYTES,
  NOTICE_PER_SECOND, noticeDoneHandler, noticeHandler, noticeListHandler, NOTIFY_MAX_BYTES, NUDGE_MAX_BYTES, NUDGE_PER_SECOND, nudgeHandler, type NudgeAnswer, type NudgeAsk,
  NOTIFY_PER_SECOND, notifyHandler, openDevicesListener, QUOTA_MAX_BYTES, QUOTA_PER_SECOND, quotaHandler, ORCA_FRONT_MAX_BYTES, ORCA_FRONT_MAX_TERMINALS, ORCA_FRONT_MAX_WORKSPACE, ORCA_FRONT_PER_SECOND, orcaFrontHandler,
  LIMITS_MAX_BYTES, LIMITS_PER_SECOND, limitsHandler, LOCK_MAX_BYTES, LOCK_PER_SECOND, lockHandler, REFUSED, TAB_MAX_BYTES, TAB_PER_SECOND, tabHandler, THREAD_MAX_BYTES, THREAD_PER_SECOND, threadHandler,
  TABS_MAX_BYTES, TABS_PER_SECOND, tabsStream, UNLOCK_MAX_BYTES, UNLOCK_PER_SECOND, unlockHandler, WRITES_PENDING, WROTE_MAX_BYTES, WROTE_PER_SECOND,
  type DevicesListener, type ListenerHandler, type ListenerStream, type ListenerStreamHandler, type NoticeReply, type NoticeWho, type StreamEnd,
} from './devicesListener.js'
import { NOTICE_TAKE_MS } from '../cable/noticePosts.js'
import type { TabsWrite } from '../cable/hosts/tabsLines.js'
import { composeNotice, NOTICE_FULL, type NoticeAsk, type NoticeCard, type NoticeResult } from '../lib/dialNotice.js'
import { noticeCaller } from '../devices/notice.js'
import { askDevices } from '../devices/listenerClient.js'
import { devicesListenerPath } from '../devices/listenerPath.js'
import type { NotifyMode } from '../cable/notifyMode.js'
import { VSCODE_WINDOWS } from '../cable/hosts/vscodeTerminals.js'
import { EYE_ASK_STREAMS } from '../cable/eye/eyeWire.js'

const dirs: string[] = []
const listeners: DevicesListener[] = []
const agents: Agent[] = []
const raws: Socket[] = []

// A socket's path has 96 bytes (lib/localSocket.ts): the test's longer temporary folder would send it to the short
// folder under the home.
function shortDir(): string {
  const dir = mkdtempSync('/tmp/hdl-')
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const agent of agents.splice(0)) agent.destroy()
  for (const socket of raws.splice(0)) socket.destroy()
  for (const listener of listeners.splice(0)) await listener.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A listener on a socket of the test's own, and every line it logged. */
async function open(handlers: Record<string, ListenerHandler | ListenerStreamHandler>, options: { path?: string; now?: () => number } = {}) {
  const path = options.path ?? join(shortDir(), 'devices.sock')
  const lines: string[] = []
  const listener = await openDevicesListener({ path, handlers, log: (line) => lines.push(line), now: options.now })
  if (listener) listeners.push(listener)
  return { path, lines, listener }
}

interface Answer { status: number; body: string; reused: boolean }

/** One sender's connection: its messages go one after another on one socket, kept alive. */
function connection(path: string) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  agents.push(agent)
  const send = (body: string, method = 'POST', url = '/'): Promise<Answer> => new Promise((resolve, reject) => {
    const sent = request({ socketPath: path, agent, method, path: url }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text, reused: sent.reusedSocket }))
    })
    sent.on('error', reject)
    sent.end(body)
  })
  return { send, front: (app: string) => send(JSON.stringify({ type: 'front', app })) }
}

/** One message on a connection of its own, closed after its answer: a sender that opens one per message. */
function once(path: string, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const sent = request({ socketPath: path, agent: false, method: 'POST', path: '/', headers: { Connection: 'close' } }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    })
    sent.on('error', reject)
    sent.end(body)
  })
}

const frontBody = (app: string): string => JSON.stringify({ type: 'front', app })

/** A front of ghostty padded to exactly `bytes`. */
function frontOf(bytes: number): string {
  const unpadded = Buffer.byteLength(JSON.stringify({ type: 'front', app: 'ghostty', pad: '' }))
  const body = JSON.stringify({ type: 'front', app: 'ghostty', pad: 'x'.repeat(bytes - unpadded) })
  expect(Buffer.byteLength(body)).toBe(bytes)
  return body
}

const post = (body: string, length = Buffer.byteLength(body)): string =>
  `POST / HTTP/1.1\r\nHost: devices\r\nContent-Length: ${length}\r\n\r\n${body}`

/** A bare connection that writes `text`, and everything it read until the listener closed it. */
function bare(path: string, text: string): { socket: Socket; read: Promise<string> } {
  const socket = connect(path, () => socket.write(text))
  raws.push(socket)
  let got = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => { got += chunk })
  // A connection the listener drops may be reset rather than ended.
  socket.on('error', () => {})
  return { socket, read: new Promise((resolve) => socket.once('close', () => resolve(got))) }
}

/** A handler whose answer waits: `entered` once it runs, its `gone`, and how to answer it. */
function held(maxBytes = 64) {
  let entered!: () => void
  const called = new Promise<void>((resolve) => { entered = resolve })
  const state: { gone?: AbortSignal; answer?: (value: unknown) => void } = {}
  const handler: ListenerHandler = {
    maxBytes, perSecond: 10,
    handle: (_message, gone) => new Promise((resolve) => {
      state.gone = gone
      state.answer = resolve
      // A held poll lets go when its sender goes.
      gone.addEventListener('abort', () => resolve(undefined))
      entered()
    }),
  }
  return { handler, called, state }
}

const MINUTE = 60_000

const LIVE = '{"type":"live"}'
const TABS = '{"type":"tabs"}'
const STANDBY = '{"type":"tabs","standby":true}'
/** As a watch Harness Device told writes opens it: the one stream a person's words go on. */
const WRITES = '{"type":"tabs","writes":true}'
const REPLACED = '{"replaced":true}'
const TAB: Tab = { app: 'terminal-app', tty: '/dev/ttys023' }

/** A stream handler that keeps every stream it is handed. `answer` is what its open answers, or throws, handed the
 *  stream too. */
function streamHandler(answer: (message: Record<string, unknown>, stream: ListenerStream) => typeof REFUSED | void = () => {}, perSecond = 10) {
  const opened: ListenerStream[] = []
  const waiters: (() => void)[] = []
  const handler: ListenerStreamHandler = {
    maxBytes: 64, perSecond,
    open: (message, stream) => {
      opened.push(stream)
      for (const each of waiters.splice(0)) each()
      return answer(message, stream)
    },
  }
  /** Once `count` streams have been handed out. */
  const handed = (count: number): Promise<void> => new Promise((resolve) => {
    const check = (): void => { if (opened.length >= count) resolve(); else waiters.push(check) }
    check()
  })
  return { handler, opened, handed }
}

const endOf = (stream: ListenerStream): Promise<void> => new Promise((resolve) => {
  if (stream.ended.aborted) resolve()
  else stream.ended.addEventListener('abort', () => resolve())
})

interface Asked {
  status: number | undefined
  type: string | undefined
  /** Every whole line that came. */
  lines(): string[]
  /** Once `count` lines have come. */
  got(count: number): Promise<string[]>
  /** Once the listener closed the connection, or the client did. */
  closed: Promise<void>
  close(): void
}

/** A message on a connection of its own, as a watch asks for a stream: the answer's head, and its body line by line. */
function asked(path: string, body = TABS, headers: Record<string, string> = {}): Promise<Asked> {
  return new Promise((resolve, reject) => {
    const sent = request({ socketPath: path, agent: false, method: 'POST', path: '/', headers }, (res) => {
      let text = ''
      const arrivals: (() => void)[] = []
      const lines = (): string[] => text.split('\n').slice(0, -1)
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        text += chunk
        for (const each of arrivals.splice(0)) each()
      })
      // The listener ends a stream by closing its connection, which its client reads as an error.
      res.on('error', () => {})
      resolve({
        status: res.statusCode,
        type: res.headers['content-type'],
        lines,
        got: (count) => new Promise((done) => {
          const check = (): void => { if (lines().length >= count) done(lines()); else arrivals.push(check) }
          check()
        }),
        closed: new Promise((done) => res.once('close', done)),
        close: () => sent.destroy(),
      })
    })
    sent.on('error', reject)
    sent.end(body)
  })
}

/** A tab of terminal-app padded to exactly `bytes`. */
function tabOfBytes(bytes: number): string {
  const unpadded = Buffer.byteLength(JSON.stringify({ type: 'tab', ...TAB, pad: '' }))
  const body = JSON.stringify({ type: 'tab', ...TAB, pad: 'x'.repeat(bytes - unpadded) })
  expect(Buffer.byteLength(body)).toBe(bytes)
  return body
}

/** More than a socket's and its client's buffers hold, so a line this long cannot drain while nothing reads it. */
const UNDRAINABLE = { pad: 'x'.repeat(4 << 20) }

describe.skipIf(process.platform === 'win32')('the devices listener', () => {
  describe('who may connect', () => {
    it('the socket is 0600, and a socket, at the path asked for', async () => {
      const fronts: string[] = []
      const { path, listener } = await open({ front: frontHandler((app) => fronts.push(app)) })
      expect(listener).not.toBeNull()
      const seen = lstatSync(path)
      expect(seen.isSocket()).toBe(true)
      expect(seen.mode & 0o777).toBe(0o600)
      expect((await connection(path).front('ghostty')).status).toBe(204)
      expect(fronts).toEqual(['ghostty'])
    })

    it('a folder that is not this account\'s own is refused: nothing is opened', async () => {
      vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
      const { path, lines, listener } = await open({ front: frontHandler(() => {}) })
      expect(listener).toBeNull()
      expect(existsSync(path)).toBe(false)
      expect(lines).toEqual(['[devices] listener not opened · folder not private'])
    })

    it('a folder others can write to is refused', async () => {
      const dir = shortDir()
      chmodSync(dir, 0o757)
      const { path, lines, listener } = await open({ front: frontHandler(() => {}) }, { path: join(dir, 'devices.sock') })
      expect(listener).toBeNull()
      expect(existsSync(path)).toBe(false)
      expect(lines).toEqual(['[devices] listener not opened · folder not private'])
    })

    it('a folder that is a link is refused', async () => {
      const link = join(shortDir(), 'link')
      symlinkSync(shortDir(), link)
      const { path, lines, listener } = await open({ front: frontHandler(() => {}) }, { path: join(link, 'devices.sock') })
      expect(listener).toBeNull()
      expect(existsSync(path)).toBe(false)
      expect(lines).toEqual(['[devices] listener not opened · folder not private'])
    })

    it('a short folder that is not there yet is made, owner only', async () => {
      const folder = join(shortDir(), '.harness', 's', '0123456789abcdef')
      const { path, lines, listener } = await open({ front: frontHandler(() => {}) }, { path: join(folder, 'devices.sock') })
      expect(listener).not.toBeNull()
      expect(statSync(folder).mode & 0o777).toBe(0o700)
      expect(lstatSync(path).mode & 0o777).toBe(0o600)
      expect(lines).toEqual(['[devices] listener open'])
    })

    it('a socket that cannot be made is "failed", and nothing is opened', async () => {
      const { path, lines, listener } = await open({ front: frontHandler(() => {}) }, { path: join(shortDir(), 'missing', 'devices.sock') })
      expect(listener).toBeNull()
      expect(existsSync(dirname(path))).toBe(false)
      expect(lines).toEqual(['[devices] listener not opened · failed'])
    })

    it('a live listener already on the path: nothing is opened, and the first still answers', async () => {
      const fronts: string[] = []
      const first = await open({ front: frontHandler((app) => fronts.push(app)) })
      const second = await open({ front: frontHandler(() => { throw new Error('the second must never be reached') }) }, { path: first.path })
      expect(second.listener).toBeNull()
      expect(second.lines).toEqual(['[devices] listener not opened · in use'])
      expect((await connection(first.path).front('vscode')).status).toBe(204)
      expect(fronts).toEqual(['vscode'])
    })

    it('the socket file of a process that died is replaced', async () => {
      const path = join(shortDir(), 'devices.sock')
      const dead = await listenLocalSocket((_req, res) => res.end(), path)
      dead.server.close()
      expect(lstatSync(path).isSocket()).toBe(true)
      const fronts: string[] = []
      const { listener } = await open({ front: frontHandler((app) => fronts.push(app)) }, { path })
      expect(listener).not.toBeNull()
      expect((await connection(path).front('cursor')).status).toBe(204)
      expect(fronts).toEqual(['cursor'])
    })

    // Node's own would hold one for a minute and more, and sixteen of them every connection the listener takes.
    it('a connection that sends nothing, or stops partway through a message, is closed after the timeout', { timeout: 10_000 }, async () => {
      const { path } = await open({ front: frontHandler(() => {}) })
      const silent = bare(path, '')
      const partway = bare(path, post('{', 10))
      expect(await silent.read).toBe('')
      await partway.read
    })

    // Node checks a request's headers and body against their timeouts only every 30 s, and keeps a connection idle after
    // its answer 5 s and a second: measured at 30 s and 6 s.
    it('a connection that sends a byte at a time, or kept alive sends nothing after its answer, is closed after the timeout', { timeout: 10_000 }, async () => {
      const { path } = await open({ front: frontHandler(() => {}) })
      const started = performance.now()
      const message = post(frontBody('ghostty'))
      const trickling = bare(path, message[0]!)
      let sent = 1
      // 17 s for the whole message.
      const drip = setInterval(() => { if (!trickling.socket.destroyed && sent < message.length) trickling.socket.write(message[sent++]!) }, 200)
      const kept = bare(path, message)
      try {
        const answer = await kept.read
        expect(answer).toMatch(/^HTTP\/1\.1 204 /)
        // What a Node client reads to let go of an idle connection a second before that.
        expect(answer).toMatch(/\r\nKeep-Alive: timeout=2\r\n/)
        expect(await trickling.read).toBe('')
      } finally {
        clearInterval(drip)
      }
      expect(performance.now() - started).toBeLessThan(4_000)
    })

    it('the 17th connection at once is closed, and the 16 go on', async () => {
      const { path } = await open({ front: frontHandler(() => {}) })
      const sixteen = Array.from({ length: LISTENER_MAX_CONNECTIONS }, () => connection(path))
      expect(sixteen).toHaveLength(16)
      for (const each of sixteen) expect((await each.front('ghostty')).status).toBe(204)
      expect(await bare(path, '').read).toBe('')
      for (const each of sixteen) expect(await each.front('vscode')).toMatchObject({ status: 204, reused: true })
    })
  })

  describe('what a message may be', () => {
    it('an oversized body is dropped and counted, and the handler never runs', async () => {
      const fronts: string[] = []
      const { path } = await open({ front: frontHandler((app) => fronts.push(app)) })
      expect((await connection(path).send(frontOf(FRONT_MAX_BYTES))).status).toBe(204)
      expect((await connection(path).send(frontOf(FRONT_MAX_BYTES + 1))).status).toBe(413)
      // A body of 1 MiB is answered once one byte past the largest limit has come, before the rest is sent, and the
      // connection is closed: the listener reads no more than that.
      const { read } = bare(path, post('x'.repeat(FRONT_MAX_BYTES + 1), 1 << 20))
      expect(await read).toMatch(/^HTTP\/1\.1 413 /)
      expect(fronts).toEqual(['ghostty'])
    })

    it('a body over its own type\'s limit and under another type\'s is dropped', async () => {
      const fronts: string[] = []
      const big: ListenerHandler = { maxBytes: 1024, perSecond: 10, handle: () => undefined }
      const { path } = await open({ front: frontHandler((app) => fronts.push(app)), big })
      expect((await connection(path).send(frontOf(200))).status).toBe(413)
      expect(fronts).toEqual([])
      // Over the largest limit, nothing is read past it.
      const { read } = bare(path, post('x'.repeat(1025), 1 << 20))
      expect(await read).toMatch(/^HTTP\/1\.1 413 /)
    })

    it('an unknown type is dropped and counted', async () => {
      const { path } = await open({ front: frontHandler(() => {}) })
      const sender = connection(path)
      for (const type of ['nope', '__proto__', 'constructor', 'toString']) {
        expect((await sender.send(JSON.stringify({ type }))).status, type).toBe(404)
      }
    })

    it('a body that is not a JSON object with a string type is refused', async () => {
      const fronts: string[] = []
      const { path } = await open({ front: frontHandler((app) => fronts.push(app)) })
      const sender = connection(path)
      for (const body of ['[]', '"front"', 'null', '{', '{"type":7}', '{}']) expect((await sender.send(body)).status, body).toBe(400)
      expect(fronts).toEqual([])
    })

    it('anything but POST / is refused', async () => {
      const fronts: string[] = []
      const { path } = await open({ front: frontHandler((app) => fronts.push(app)) })
      expect((await connection(path).send('', 'GET', '/')).status).toBe(405)
      expect((await connection(path).send(JSON.stringify({ type: 'front', app: 'ghostty' }), 'POST', '/front')).status).toBe(405)
      // Its body is never read: the connection is closed rather than waded through to the end of 1 MiB.
      const { read } = bare(path, `GET / HTTP/1.1\r\nHost: devices\r\nContent-Length: ${1 << 20}\r\n\r\nx`)
      expect(await read).toMatch(/^HTTP\/1\.1 405 /)
      expect(fronts).toEqual([])
    })
  })

  describe('what a flood costs', () => {
    it('the 11th front within a second on one connection is dropped; another connection\'s is taken', async () => {
      let now = 0
      const fronts: string[] = []
      const { path } = await open({ front: frontHandler((app) => fronts.push(app)) }, { now: () => now })
      const one = connection(path), two = connection(path)
      for (let i = 0; i < FRONT_PER_SECOND; i++) expect((await one.front('ghostty')).status).toBe(204)
      expect(await one.front('vscode')).toMatchObject({ status: 429, reused: true })
      expect((await two.front('cursor')).status).toBe(204)

      // A second later ten more pass.
      now = 1_000
      for (let i = 0; i < FRONT_PER_SECOND; i++) expect((await one.front('ghostty')).status).toBe(204)
      expect((await one.front('vscode')).status).toBe(429)

      // A clock set back refills nothing.
      now = 500
      expect((await one.front('vscode')).status).toBe(429)
      now = 1_000
      expect((await one.front('vscode')).status).toBe(429)
      expect(fronts).toEqual([...Array(10).fill('ghostty'), 'cursor', ...Array(10).fill('ghostty')])
    })

    it('the first second takes no more than ten fronts on a connection', async () => {
      let now = 0
      const fronts: string[] = []
      const { path } = await open({ front: frontHandler((app) => fronts.push(app)) }, { now: () => now })
      const sender = connection(path)
      for (let i = 0; i < FRONT_PER_SECOND; i++) {
        now = i * 99
        expect((await sender.front('ghostty')).status).toBe(204)
      }
      now = 999
      expect((await sender.front('vscode')).status).toBe(429)
      // A second after the first, one more; the second's second is 99 ms later.
      now = 1_000
      expect((await sender.front('cursor')).status).toBe(204)
      expect((await sender.front('vscode')).status).toBe(429)
      expect(fronts).toEqual([...Array(10).fill('ghostty'), 'cursor'])
    })

    it('fresh connections, one front each: past the listener\'s budget within a second, dropped as rate', async () => {
      let now = 0
      const fronts: string[] = []
      const { path, lines } = await open({ front: frontHandler((app) => fronts.push(app)) }, { now: () => now })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      // What its connections could send at once, each at its own rate.
      const budget = LISTENER_MAX_CONNECTIONS * FRONT_PER_SECOND
      for (let i = 0; i < budget; i++) expect(await once(path, frontBody('ghostty'))).toBe(204)
      expect(await once(path, frontBody('vscode'))).toBe(429)
      now = 1_000
      expect(await once(path, frontBody('cursor'))).toBe(204)
      expect(fronts).toEqual([...Array(budget).fill('ghostty'), 'cursor'])
      vi.advanceTimersByTime(MINUTE)
      expect(lines.at(-1)).toBe('[devices] listener in the last minute: 0 unknown, 0 oversized, 1 over rate, 0 refused, 0 failed')
    })

    it('past the listener\'s budget of dropped messages in a second, a message is refused unread and its connection closed', async () => {
      let now = 0
      const fronts: string[] = []
      const { path, lines } = await open({ front: frontHandler((app) => fronts.push(app)) }, { now: () => now })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const junk = ['{"type":"nope"}', '{', frontBody('Ghostty'), frontOf(FRONT_MAX_BYTES + 1)]
      for (let i = 0; i < LISTENER_DROPPED_PER_SECOND; i++) expect(await once(path, junk[i % junk.length]!)).toBeGreaterThanOrEqual(400)
      // Even a front: nothing more is read this second, of any size.
      expect(await once(path, frontBody('ghostty'))).toBe(429)
      const { read } = bare(path, post('x', 1 << 20))
      expect(await read).toMatch(/^HTTP\/1\.1 429 /)
      now = 1_000
      expect(await once(path, frontBody('vscode'))).toBe(204)
      expect(fronts).toEqual(['vscode'])
      vi.advanceTimersByTime(MINUTE)
      expect(lines.at(-1)).toBe('[devices] listener in the last minute: 25 unknown, 25 oversized, 2 over rate, 50 refused, 0 failed')
    })

    it('each type has a rate of its own on a connection', async () => {
      let pings = 0
      const ping: ListenerHandler = { maxBytes: 64, perSecond: 1, handle: () => { pings++ } }
      const { path } = await open({ front: frontHandler(() => {}), ping }, { now: () => 0 })
      const sender = connection(path)
      for (let i = 0; i < FRONT_PER_SECOND; i++) expect((await sender.front('ghostty')).status).toBe(204)
      expect((await sender.front('ghostty')).status).toBe(429)
      expect((await sender.send('{"type":"ping"}')).status).toBe(204)
      expect((await sender.send('{"type":"ping"}')).status).toBe(429)
      expect(pings).toBe(1)
    })
  })

  describe('what is said of it', () => {
    it('opening logs "[devices] listener open" and no path', async () => {
      const { lines } = await open({ front: frontHandler(() => {}) })
      expect(lines).toEqual(['[devices] listener open'])
    })

    it('nothing logs or echoes what was sent', async () => {
      const fronts: string[] = []
      const { path, lines } = await open({ front: frontHandler((app) => fronts.push(app)) }, { now: () => 0 })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const answers: string[] = []
      const said = async (answer: Promise<Answer>, status: number) => {
        const { status: got, body } = await answer
        expect(got).toBe(status)
        answers.push(body)
      }

      await said(connection(path).send(JSON.stringify({ type: 'made-up-7c2e', app: 'ghostty' })), 404)
      await said(connection(path).send(JSON.stringify({ type: 'front', app: 'com.mitchellh.ghostty', pad: 'marker-5f3a'.repeat(8) })), 413)
      const burst = connection(path)
      for (let i = 0; i < FRONT_PER_SECOND; i++) await said(burst.front('ghostty'), 204)
      await said(burst.front('ghostty'), 429)
      const refused = connection(path)
      await said(refused.send(JSON.stringify({ type: 7, app: 'ghostty' })), 400)
      await said(refused.front('com.mitchellh.ghostty'), 400)
      await said(refused.front('marker-5f3a'), 400)

      expect(answers.every((body) => body === '')).toBe(true)
      expect(lines).toEqual(['[devices] listener open'])
      vi.advanceTimersByTime(MINUTE)
      expect(lines).toEqual(['[devices] listener open', '[devices] listener in the last minute: 1 unknown, 1 oversized, 1 over rate, 3 refused, 0 failed'])
      for (const text of [...lines, ...answers]) expect(text).not.toMatch(/ghostty|marker-5f3a|made-up-7c2e/)
      expect(fronts).toEqual(Array(10).fill('ghostty'))

      // The next minute starts from nothing.
      await said(connection(path).send('{"type":"nope"}'), 404)
      vi.advanceTimersByTime(MINUTE)
      expect(lines.at(-1)).toBe('[devices] listener in the last minute: 1 unknown, 0 oversized, 0 over rate, 0 refused, 0 failed')
    })

    it('a handler that throws is 500, counted failed, logged with no text of the error, and the next message is taken', async () => {
      const fronts: string[] = []
      const { path, lines } = await open({
        front: frontHandler((app) => fronts.push(app)),
        boom: { maxBytes: 64, perSecond: 10, handle: () => { throw new Error('secret-9b1d') } },
        later: { maxBytes: 64, perSecond: 10, handle: () => Promise.reject(new Error('secret-9b1d')) },
        odd: { maxBytes: 64, perSecond: 10, handle: () => 1n },
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const sender = connection(path)
      for (const type of ['boom', 'later', 'odd']) expect(await sender.send(JSON.stringify({ type }))).toMatchObject({ status: 500, body: '' })
      expect((await sender.front('vscode')).status).toBe(204)
      expect(fronts).toEqual(['vscode'])
      vi.advanceTimersByTime(MINUTE)
      expect(lines).toEqual(['[devices] listener open', '[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 0 refused, 3 failed'])
    })
  })

  describe('the door for the handlers to come', () => {
    it('a handler\'s value is the answer, and a promise is waited for', async () => {
      let asked: AbortSignal | undefined
      const later = held()
      const { path } = await open({
        ask: { maxBytes: 64, perSecond: 10, handle: (message, gone) => { asked = gone; return { asked: message.type } } },
        later: later.handler,
      })
      expect(await connection(path).send('{"type":"ask"}')).toMatchObject({ status: 200, body: '{"asked":"ask"}' })
      expect(asked?.aborted).toBe(false)

      const answer = connection(path).send('{"type":"later"}')
      await later.called
      later.state.answer!({ n: 2 })
      expect(await answer).toMatchObject({ status: 200, body: '{"n":2}' })
      expect(later.state.gone!.aborted).toBe(false)
    })

    // #5597: a notice offered to the account's dials elsewhere is answered once one took it, NOTICE_TAKE_MS at most: cut
    // at the 2 s every connection has, `notify` read ECONNRESET.
    it('a notice has its take\'s time to answer, and its connection is back to the 2 s once it answered', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let answer!: (reply: NoticeReply) => void
      let entered!: () => void
      const called = new Promise<void>((resolve) => { entered = resolve })
      const { path } = await open({ notice: noticeHandler(() => new Promise<NoticeReply>((resolve) => { answer = resolve; entered() })) })
      const { socket, read } = bare(path, post(JSON.stringify({ type: 'notice', text: 'Connect the VPN' })))
      let got = ''
      const answered = new Promise<string>((resolve) => socket.on('data', (chunk: string) => {
        got += chunk
        if (got.endsWith('}')) resolve(got)
      }))
      await called
      await vi.advanceTimersByTimeAsync(NOTICE_TAKE_MS)
      answer({ result: 'shown', id: '3f9a1c2e' })
      expect(await Promise.race([answered, read])).toMatch(/^HTTP\/1\.1 200 [\s\S]*\r\n\r\n\{"result":"shown","id":"3f9a1c2e"\}$/)
      let closed = false
      void read.then(() => { closed = true })
      await vi.advanceTimersByTimeAsync(1_999)
      expect(closed).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await read
    })

    it('gone aborts when the sender\'s connection closes before the answer', async () => {
      const later = held()
      const { path } = await open({ later: later.handler })
      const { socket } = bare(path, post('{"type":"later"}'))
      await later.called
      expect(later.state.gone!.aborted).toBe(false)
      const aborted = new Promise((resolve) => later.state.gone!.addEventListener('abort', resolve))
      socket.destroy()
      await aborted
      expect(later.state.gone!.aborted).toBe(true)
    })
  })

  describe('close', () => {
    it('close removes the socket, ends open connections, aborts every gone and leaves no timer; a second close does nothing', async () => {
      const later = held()
      const { path, lines, listener } = await open({ front: frontHandler(() => {}), later: later.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const idle = connection(path)
      expect((await idle.send('{"type":"nope"}')).status).toBe(404)
      // The minute's count, and the idle connection's deadline.
      expect(vi.getTimerCount()).toBe(2)
      const waiting = bare(path, post('{"type":"later"}'))
      await later.called

      await listener!.close()
      expect(later.state.gone!.aborted).toBe(true)
      expect(await waiting.read).toBe('')
      expect(existsSync(path)).toBe(false)
      expect(vi.getTimerCount()).toBe(0)

      await listener!.close()
      vi.advanceTimersByTime(MINUTE)
      expect(lines).toEqual(['[devices] listener open'])
      await expect(idle.front('ghostty')).rejects.toThrow()
    })

    it('close ends an open stream and leaves no timer', async () => {
      const live = streamHandler()
      const { path, listener } = await open({ live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const stopped = bare(path, post(LIVE))
      stopped.socket.pause()
      await live.handed(1)
      const [stream] = live.opened
      // A line waiting to drain: its connection's deadline is gone, and the line's own 2 s is the one timer.
      expect(stream!.write(UNDRAINABLE)).toBe(true)
      expect(vi.getTimerCount()).toBe(1)

      await listener!.close()
      expect(stream!.ended.aborted).toBe(true)
      expect(stream!.write({ n: 1 })).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
      stopped.socket.resume()
      await stopped.read
    })
  })

  describe('a stream', () => {
    it('a stream handler answers 200, its lines arrive as NDJSON, and it ends when the client closes', async () => {
      const live = streamHandler()
      const { path } = await open({ live: live.handler })
      // The head comes before any line: the stream is open once it is asked for.
      const client = await asked(path, LIVE)
      expect(client).toMatchObject({ status: 200, type: 'application/x-ndjson' })
      const [stream] = live.opened
      expect(stream!.write({ n: 1 })).toBe(true)
      await client.got(1)
      expect(stream!.write({ n: 2, s: 'two' })).toBe(true)
      expect(await client.got(2)).toEqual(['{"n":1}', '{"n":2,"s":"two"}'])

      client.close()
      await endOf(stream!)
      expect(stream!.write({ n: 3 })).toBe(false)
    })

    it('a second stream of the type ends the first with a last line {"replaced":true} and closes its connection; the second goes on', async () => {
      const live = streamHandler()
      const other = streamHandler()
      const { path } = await open({ live: live.handler, other: other.handler })
      const elsewhere = await asked(path, '{"type":"other"}')
      const first = await asked(path, LIVE)
      const second = await asked(path, LIVE)
      const [one, two] = live.opened
      expect(one!.ended.aborted).toBe(true)
      await first.closed
      expect(one!.write({ n: 1 })).toBe(false)
      expect(two!.write({ n: 2 })).toBe(true)
      expect(await second.got(1)).toEqual(['{"n":2}'])
      expect(first.lines()).toEqual([REPLACED])
      // A stream of another type is its own.
      expect(other.opened[0]!.write({ n: 3 })).toBe(true)
      expect(await elsewhere.got(1)).toEqual(['{"n":3}'])
    })

    it('a replaced stream whose client reads its last line leaves no timer; one whose client does not is closed 2 s on', async () => {
      const live = streamHandler()
      const { path } = await open({ live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const reading = await asked(path, LIVE)
      const stopped = bare(path, post(LIVE))
      await reading.closed
      expect(reading.lines()).toEqual([REPLACED])
      // Its connection gone, its 2 s with it.
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0))

      // A line waiting to drain: the last line waits behind it, and the connection goes 2 s after the newer stream opened.
      stopped.socket.pause()
      const [, older] = live.opened
      expect(older!.write(UNDRAINABLE)).toBe(true)
      const newer = await asked(path, LIVE)
      expect(older!.ended.aborted).toBe(true)
      vi.advanceTimersByTime(1_999)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(1)
      expect(vi.getTimerCount()).toBe(0)
      stopped.socket.resume()
      expect(await stopped.read).not.toContain('replaced')
      expect(live.opened[2]!.write({ n: 1 })).toBe(true)
      expect(await newer.got(1)).toEqual(['{"n":1}'])
    })

    it('a standby open is 409 while a stream of the type is open, and leaves it open; with none open it is a stream', async () => {
      const live = streamHandler()
      const { path, lines } = await open({ live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const kept = await asked(path, LIVE)
      const refused = await asked(path, '{"type":"live","standby":true}')
      expect(refused.status).toBe(409)
      await refused.closed
      expect(refused.lines()).toEqual([])
      // standby is a boolean or nothing.
      const sender = connection(path)
      for (const standby of ['1', '"true"', 'null', '{}']) {
        expect((await sender.send(`{"type":"live","standby":${standby}}`)).status, standby).toBe(400)
      }
      // None of them reached the handler, and the open stream goes on.
      expect(live.opened).toHaveLength(1)
      expect(live.opened[0]!.ended.aborted).toBe(false)
      expect(live.opened[0]!.write({ n: 1 })).toBe(true)
      expect(await kept.got(1)).toEqual(['{"n":1}'])

      kept.close()
      await endOf(live.opened[0]!)
      const standing = await asked(path, '{"type":"live","standby":true}')
      expect(standing).toMatchObject({ status: 200, type: 'application/x-ndjson' })
      expect(live.opened[1]!.write({ n: 2 })).toBe(true)
      expect(await standing.got(1)).toEqual(['{"n":2}'])
      // standby false is an open like any other: it replaces the open one.
      const normal = await asked(path, '{"type":"live","standby":false}')
      await standing.closed
      expect(standing.lines()).toEqual(['{"n":2}', REPLACED])
      expect(live.opened[2]!.write({ n: 3 })).toBe(true)
      expect(await normal.got(1)).toEqual(['{"n":3}'])
      // The 409 is the answer a standing watch waits on, not a message dropped: only the four refused are counted.
      vi.advanceTimersByTime(MINUTE)
      expect(lines.at(-1)).toBe('[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 4 refused, 0 failed')
    })

    // Every end destroys its connection: a client that pools connections must not send a tell on one.
    it('a stream\'s head closes its connection, though its client asked to keep it alive', async () => {
      const live = streamHandler()
      const { path } = await open({ live: live.handler })
      const kept = bare(path, post(LIVE))
      const head = await new Promise<string>((resolve) => {
        let got = ''
        kept.socket.on('data', (chunk: string) => { if ((got += chunk).includes('\r\n\r\n')) resolve(got) })
      })
      expect(head).toMatch(/^HTTP\/1\.1 200 /)
      expect(head).toMatch(/\r\nConnection: close\r\n/)
    })

    it('a stream outlives the 2 s deadline, and leaves the 16 for messages beside it', async () => {
      const live = streamHandler()
      const { path } = await open({ front: frontHandler(() => {}), live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const client = await asked(path, LIVE)
      const [stream] = live.opened
      expect(stream!.write({ n: 1 })).toBe(true)
      await client.got(1)
      // Past its connection's deadline, and past the 2 s its line had to drain.
      vi.advanceTimersByTime(5_000)
      expect(stream!.ended.aborted).toBe(false)
      expect(stream!.write({ n: 2 })).toBe(true)
      expect(await client.got(2)).toEqual(['{"n":1}', '{"n":2}'])

      // Silent, so only the faked deadline could free their slots: a kept-alive answer's real 2 s timer would.
      const sixteen = Array.from({ length: LISTENER_MAX_CONNECTIONS }, () => bare(path, ''))
      await Promise.all(sixteen.map(({ socket }) => new Promise((connected) => socket.once('connect', connected))))
      expect(await bare(path, '').read).toBe('')
      for (const { socket } of sixteen) expect(socket.destroyed).toBe(false)
      expect(stream!.ended.aborted).toBe(false)
    })

    it('a client that stops reading: a line not drained in 2 s ends the stream and closes its connection, and a line while one waits is not written', async () => {
      const live = streamHandler()
      const { path } = await open({ live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const stopped = bare(path, post(LIVE))
      stopped.socket.pause()
      await live.handed(1)
      const [stream] = live.opened
      expect(stream!.write(UNDRAINABLE)).toBe(true)
      expect(stream!.write({ n: 2 })).toBe(false)
      vi.advanceTimersByTime(1_999)
      expect(stream!.ended.aborted).toBe(false)
      vi.advanceTimersByTime(1)
      expect(stream!.ended.aborted).toBe(true)
      stopped.socket.resume()
      expect(await stopped.read).not.toContain('"n":2')
    })

    it('a socket that errors ends the stream at once', async () => {
      const live = streamHandler()
      const { path } = await open({ live: live.handler })
      // No timer runs: the end cannot be a deadline's.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const broken = bare(path, post(LIVE))
      await live.handed(1)
      // Bytes no HTTP parser takes: the listener's side of the socket errors.
      broken.socket.write('NOT HTTP\r\n\r\n')
      await endOf(live.opened[0]!)
      await broken.read
    })

    it('a second message on a connection that holds a stream closes it, counted refused', async () => {
      const fronts: string[] = []
      const live = streamHandler()
      const { path, lines } = await open({ front: frontHandler((app) => fronts.push(app)), live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      // Once the stream is open.
      const later = bare(path, post(LIVE))
      await live.handed(1)
      later.socket.write(post(frontBody('ghostty')))
      await later.read
      // In the same write as the message that opened it: it came before the stream was open.
      const together = bare(path, post(LIVE) + post(frontBody('vscode')))
      expect(await together.read).toMatch(/^HTTP\/1\.1 200 /)
      expect(live.opened.map(({ ended }) => ended.aborted)).toEqual([true, true])
      expect(fronts).toEqual([])
      vi.advanceTimersByTime(MINUTE)
      expect(lines.at(-1)).toBe('[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 2 refused, 0 failed')
    })

    it('the third open in a second on one connection is 429, and the open stream stays', async () => {
      const live = streamHandler((message) => message.bad ? REFUSED : undefined, TABS_PER_SECOND)
      const { path } = await open({ live: live.handler }, { now: () => 0 })
      const kept = await asked(path, LIVE)
      const sender = connection(path)
      expect((await sender.send('{"type":"live","bad":1}')).status).toBe(400)
      expect((await sender.send('{"type":"live","bad":2}')).status).toBe(400)
      expect((await sender.send(LIVE)).status).toBe(429)
      // The kept stream and the two refused: the third never reached the handler.
      expect(live.opened).toHaveLength(3)
      expect(live.opened[0]!.ended.aborted).toBe(false)
      expect(live.opened[0]!.write({ n: 1 })).toBe(true)
      expect(await kept.got(1)).toEqual(['{"n":1}'])
    })

    it('a stream handler that refuses is 400 and opens nothing; one that throws is 500, counted failed', async () => {
      const live = streamHandler((message) => {
        if (message.boom) throw new Error('secret-9b1d')
        return message.bad ? REFUSED : undefined
      })
      const { path, lines } = await open({ live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const kept = await asked(path, LIVE)
      const sender = connection(path)
      expect(await sender.send('{"type":"live","bad":1}')).toMatchObject({ status: 400, body: '' })
      expect(await sender.send('{"type":"live","boom":1}')).toMatchObject({ status: 500, body: '' })
      const [stream, refused, thrown] = live.opened
      for (const each of [refused!, thrown!]) {
        expect(each.ended.aborted).toBe(true)
        expect(each.write({ n: 1 })).toBe(false)
      }
      // The open stream of the type is not ended by a message that opened nothing.
      expect(stream!.ended.aborted).toBe(false)
      expect(stream!.write({ n: 2 })).toBe(true)
      expect(await kept.got(1)).toEqual(['{"n":2}'])
      vi.advanceTimersByTime(MINUTE)
      expect(lines.at(-1)).toBe('[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 1 refused, 1 failed')
    })

    it('a writable listener runs once the stream has opened, and a line it writes is the stream\'s first line', async () => {
      const early: boolean[] = []
      const live = streamHandler((_message, stream) => {
        // Inside open the stream takes no line yet.
        early.push(stream.write({ early: true }))
        let runs = 0
        stream.onWritable(() => { if (runs++ === 0) stream.write({ first: true }) })
      })
      const { path } = await open({ live: live.handler })
      const client = await asked(path, LIVE)
      expect(client.status).toBe(200)
      expect(await client.got(1)).toEqual(['{"first":true}'])
      expect(early).toEqual([false])
    })

    it('the writable listener runs again each time a line has drained, and not while one waits', async () => {
      let runs = 0
      const live = streamHandler((_message, stream) => stream.onWritable(() => { runs++ }))
      const { path } = await open({ live: live.handler })
      const client = await asked(path, LIVE)
      expect(runs).toBe(1)
      const [stream] = live.opened
      expect(stream!.write({ n: 1 })).toBe(true)
      expect(stream!.write({ n: 2 })).toBe(false)
      expect(runs).toBe(1)
      await client.got(1)
      await vi.waitFor(() => expect(runs).toBe(2))
      expect(stream!.write({ n: 3 })).toBe(true)
      expect(await client.got(2)).toEqual(['{"n":1}', '{"n":3}'])
      await vi.waitFor(() => expect(runs).toBe(3))
    })

    it('a later onWritable replaces the listener', async () => {
      const calls: string[] = []
      const live = streamHandler((_message, stream) => {
        stream.onWritable(() => calls.push('first'))
        stream.onWritable(() => calls.push('second'))
      })
      const { path } = await open({ live: live.handler })
      const client = await asked(path, LIVE)
      expect(calls).toEqual(['second'])
      const [stream] = live.opened
      stream!.onWritable(() => calls.push('third'))
      expect(stream!.write({ n: 1 })).toBe(true)
      await client.got(1)
      await vi.waitFor(() => expect(calls).toEqual(['second', 'third']))
    })

    it('no writable call comes after the stream ended', async () => {
      let runs = 0
      const live = streamHandler((_message, stream) => stream.onWritable(() => { runs++ }))
      const { path } = await open({ live: live.handler })
      const stopped = bare(path, post(LIVE))
      stopped.socket.pause()
      await live.handed(1)
      const [stream] = live.opened
      expect(runs).toBe(1)
      // The client closes while a line waits: the line's callback comes with an error, not as a drain.
      expect(stream!.write(UNDRAINABLE)).toBe(true)
      stopped.socket.destroy()
      await endOf(stream!)
      await stopped.read
      expect(runs).toBe(1)
      stream!.onWritable(() => { runs++ })
      expect(stream!.write({ n: 1 })).toBe(false)
      expect(runs).toBe(1)
    })

    it('a writable listener that throws ends the stream as closed, counted failed, and the next message is taken', async () => {
      const fronts: string[] = []
      // One throws as its stream opens, the other once its first line has drained, inside the socket's callback.
      const opening = streamHandler((_message, stream) => stream.onWritable(() => { throw new Error('secret-9b1d') }))
      const draining = streamHandler((_message, stream) => {
        let runs = 0
        stream.onWritable(() => {
          if (runs++ > 0) throw new Error('secret-9b1d')
          stream.write({ n: 1 })
        })
      })
      const { path, lines } = await open({ front: frontHandler((app) => fronts.push(app)), live: opening.handler, other: draining.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

      const thrown = bare(path, post(LIVE))
      expect(await thrown.read).toMatch(/^HTTP\/1\.1 200 /)
      expect(opening.opened[0]!.ended.reason).toBe('closed')
      expect((await connection(path).front('vscode')).status).toBe(204)
      vi.advanceTimersByTime(MINUTE)
      expect(lines.at(-1)).toBe('[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 0 refused, 1 failed')

      const drained = bare(path, post('{"type":"other"}'))
      expect(await drained.read).toContain('{"n":1}')
      expect(draining.opened[0]!.ended.reason).toBe('closed')
      expect((await connection(path).front('ghostty')).status).toBe(204)
      vi.advanceTimersByTime(MINUTE)
      expect(lines.at(-1)).toBe('[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 0 refused, 1 failed')
      expect(fronts).toEqual(['vscode', 'ghostty'])
      expect(lines.join('\n')).not.toContain('secret-9b1d')
    })

    it('ended says why', async () => {
      const live = streamHandler()
      const { path, listener } = await open({ front: frontHandler(() => {}), live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const reasons = (): unknown[] => live.opened.map(({ ended }) => ended.reason)

      // gone: the client closes, its socket errors, or a second message on its connection closes it.
      const client = await asked(path, LIVE)
      client.close()
      await endOf(live.opened[0]!)
      const broken = bare(path, post(LIVE))
      await live.handed(2)
      broken.socket.write('NOT HTTP\r\n\r\n')
      await endOf(live.opened[1]!)
      const twice = bare(path, post(LIVE))
      await live.handed(3)
      twice.socket.write(post(frontBody('ghostty')))
      await endOf(live.opened[2]!)
      await Promise.all([broken.read, twice.read])
      expect(reasons()).toEqual(['gone', 'gone', 'gone'])

      // stalled: a line not drained in 2 s. Its connection closing after is not a second reason.
      const stopped = bare(path, post(LIVE))
      stopped.socket.pause()
      await live.handed(4)
      expect(live.opened[3]!.write(UNDRAINABLE)).toBe(true)
      vi.advanceTimersByTime(2_000)
      stopped.socket.resume()
      await stopped.read
      expect(live.opened[3]!.ended.reason).toBe('stalled')

      // replaced: a newer stream of its type.
      const older = await asked(path, LIVE)
      const newer = await asked(path, LIVE)
      await older.closed
      expect(live.opened[4]!.ended.reason).toBe('replaced')

      // closed: the listener closes.
      await listener!.close()
      await newer.closed
      expect(reasons()).toEqual(['gone', 'gone', 'gone', 'stalled', 'replaced', 'closed'])
    })

    it('finish writes the last line after an undrained one, ends the response, and ends the stream \'finished\'', async () => {
      const live = streamHandler()
      const { path } = await open({ live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const stopped = bare(path, post(LIVE))
      stopped.socket.pause()
      await live.handed(1)
      const [stream] = live.opened
      expect(stream!.write(UNDRAINABLE)).toBe(true)
      stream!.finish({ done: true })
      // The last line waits behind the undrained one: the stream is not over until its connection has taken it.
      expect(stream!.ended.aborted).toBe(false)
      stopped.socket.resume()
      const read = await stopped.read
      expect(stream!.ended.reason).toBe('finished')
      // The last line, then the end of the chunked body: the response ended, not cut.
      expect(read.endsWith('{"done":true}\n\r\n0\r\n\r\n')).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('a client gone before the last line is taken ends it \'gone\'', async () => {
      const live = streamHandler()
      const { path } = await open({ live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const stopped = bare(path, post(LIVE))
      stopped.socket.pause()
      await live.handed(1)
      const [stream] = live.opened
      stream!.finish(UNDRAINABLE)
      stopped.socket.destroy()
      await endOf(stream!)
      await stopped.read
      expect(stream!.ended.reason).toBe('gone')
      expect(vi.getTimerCount()).toBe(0)
    })

    it('a last line not read in 2 s ends it \'stalled\' and closes its connection', async () => {
      const live = streamHandler()
      const { path } = await open({ live: live.handler })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const stopped = bare(path, post(LIVE))
      stopped.socket.pause()
      await live.handed(1)
      const [stream] = live.opened
      stream!.finish(UNDRAINABLE)
      vi.advanceTimersByTime(1_999)
      expect(stream!.ended.aborted).toBe(false)
      vi.advanceTimersByTime(1)
      expect(stream!.ended.reason).toBe('stalled')
      stopped.socket.resume()
      await stopped.read
      expect(stream!.ended.reason).toBe('stalled')
    })

    it('write is false after finish, and a second finish writes nothing', async () => {
      let runs = 0
      const live = streamHandler((message, stream) => {
        if (!message.early) return
        // Inside open: the last line goes once the stream has opened, and the stream is never writable.
        stream.onWritable(() => { runs++ })
        stream.finish({ only: true })
      })
      const { path } = await open({ live: live.handler })
      const client = await asked(path, LIVE)
      const [stream] = live.opened
      stream!.finish({ n: 1 })
      expect(stream!.write({ n: 2 })).toBe(false)
      stream!.finish({ n: 3 })
      await Promise.all([client.closed, endOf(stream!)])
      expect(client.lines()).toEqual(['{"n":1}'])
      expect(stream!.ended.reason).toBe('finished')

      const early = await asked(path, '{"type":"live","early":true}')
      await Promise.all([early.closed, endOf(live.opened[1]!)])
      expect(early.lines()).toEqual(['{"only":true}'])
      expect(live.opened[1]!.ended.reason).toBe('finished')
      expect(runs).toBe(0)
    })

    it('a stream whose open refused or threw is aborted as closed', async () => {
      let runs = 0
      const live = streamHandler((message, stream) => {
        stream.onWritable(() => { runs++ })
        if (message.boom) throw new Error('secret-9b1d')
        return REFUSED
      })
      const { path } = await open({ live: live.handler })
      const sender = connection(path)
      expect((await sender.send('{"type":"live","bad":1}')).status).toBe(400)
      expect((await sender.send('{"type":"live","boom":1}')).status).toBe(500)
      expect(live.opened.map(({ ended }) => [ended.aborted, ended.reason])).toEqual([[true, 'closed'], [true, 'closed']])
      expect(runs).toBe(0)
    })

    /** A keyed type for these tests: its key is `k`, three at once unless said. */
    const keyed = (opened: Array<{ key: string; stream: ListenerStream }> = [], limit = 3): ListenerStreamHandler => ({
      maxBytes: 64, perSecond: 100,
      keyed: { key: ({ k }) => typeof k === 'string' && k !== '' ? k : REFUSED, limit },
      open: (message, stream) => { opened.push({ key: message.k as string, stream }) },
    })
    const win = (k: string, standby?: boolean): string => JSON.stringify({ type: 'win', k, standby })
    const reasons = (opened: Array<{ key: string; stream: ListenerStream }>): unknown[] =>
      opened.map(({ key, stream }) => [key, stream.ended.reason])

    it('a keyed type keeps one stream per key, each written on its own', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const { path } = await open({ win: keyed(opened) })
      const a = await asked(path, win('a'))
      const b = await asked(path, win('b'))
      expect([a.status, b.status]).toEqual([200, 200])
      expect(reasons(opened)).toEqual([['a', undefined], ['b', undefined]])
      expect(opened[0]!.stream.write({ to: 'a' })).toBe(true)
      expect(await a.got(1)).toEqual(['{"to":"a"}'])
      expect(opened[1]!.stream.write({ to: 'b' })).toBe(true)
      expect(await b.got(1)).toEqual(['{"to":"b"}'])
      expect(a.lines()).toEqual(['{"to":"a"}'])
    })

    it('a second open with the same key replaces the older, and only it', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const { path } = await open({ win: keyed(opened) })
      const older = await asked(path, win('a'))
      const b = await asked(path, win('b'))
      const newer = await asked(path, win('a'))
      await older.closed
      expect(older.lines()).toEqual([REPLACED])
      expect(reasons(opened)).toEqual([['a', 'replaced'], ['b', undefined], ['a', undefined]])
      expect(opened[1]!.stream.write({ n: 1 })).toBe(true)
      expect(await b.got(1)).toEqual(['{"n":1}'])
      expect(opened[2]!.stream.write({ n: 2 })).toBe(true)
      expect(await newer.got(1)).toEqual(['{"n":2}'])
    })

    it('a new key past the limit is 409 before the handler opens it, and is no drop', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const { path, lines } = await open({ win: keyed(opened) })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      for (const k of ['a', 'b', 'c']) expect((await asked(path, win(k))).status).toBe(200)
      const refused = await asked(path, win('d'))
      expect(refused.status).toBe(409)
      await refused.closed
      expect(refused.lines()).toEqual([])
      expect(reasons(opened)).toEqual([['a', undefined], ['b', undefined], ['c', undefined]])
      // Not counted, as the standby 409: no minute's line at all.
      vi.advanceTimersByTime(MINUTE)
      expect(lines).toEqual(['[devices] listener open'])
    })

    it('at the limit the same key still replaces', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const { path } = await open({ win: keyed(opened) })
      for (const k of ['a', 'b']) await asked(path, win(k))
      const older = await asked(path, win('c'))
      const newer = await asked(path, win('c'))
      expect(newer.status).toBe(200)
      await older.closed
      expect(older.lines()).toEqual([REPLACED])
      expect(reasons(opened)).toEqual([['a', undefined], ['b', undefined], ['c', 'replaced'], ['c', undefined]])
      expect(opened[3]!.stream.write({ n: 1 })).toBe(true)
      expect(await newer.got(1)).toEqual(['{"n":1}'])
    })

    it('a key that ended frees its place', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const { path } = await open({ win: keyed(opened) })
      const clients: Asked[] = []
      for (const k of ['a', 'b', 'c']) clients.push(await asked(path, win(k)))
      clients[1]!.close()
      await endOf(opened[1]!.stream)
      const d = await asked(path, win('d'))
      expect(d.status).toBe(200)
      expect(reasons(opened)).toEqual([['a', undefined], ['b', 'gone'], ['c', undefined], ['d', undefined]])
      expect(opened[3]!.stream.write({ n: 1 })).toBe(true)
      expect(await d.got(1)).toEqual(['{"n":1}'])
    })

    it('a finished keyed stream frees its key: a new key past the limit opens', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const { path } = await open({ win: keyed(opened) })
      const clients: Asked[] = []
      for (const k of ['a', 'b', 'c']) clients.push(await asked(path, win(k)))
      opened[1]!.stream.finish({ bye: true })
      await Promise.all([clients[1]!.closed, endOf(opened[1]!.stream)])
      expect(clients[1]!.lines()).toEqual(['{"bye":true}'])
      const d = await asked(path, win('d'))
      expect(d.status).toBe(200)
      expect(reasons(opened)).toEqual([['a', undefined], ['b', 'finished'], ['c', undefined], ['d', undefined]])
    })

    it('a message with no key is 400 and counted refused, and nothing is opened', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const { path, lines } = await open({ win: keyed(opened) })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const kept = await asked(path, win('a'))
      for (const body of ['{"type":"win"}', '{"type":"win","k":""}', '{"type":"win","k":1}']) {
        expect((await asked(path, body)).status, body).toBe(400)
      }
      // None reached the handler, and the open stream goes on.
      expect(reasons(opened)).toEqual([['a', undefined]])
      expect(opened[0]!.stream.write({ n: 1 })).toBe(true)
      expect(await kept.got(1)).toEqual(['{"n":1}'])
      vi.advanceTimersByTime(MINUTE)
      expect(lines.at(-1)).toBe('[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 3 refused, 0 failed')
    })

    it('a key that throws is 500, counted failed, logged with no text of the error, and nothing is opened', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const handler = keyed(opened)
      const { path, lines } = await open({
        win: { ...handler, keyed: { ...handler.keyed!, key: (message) => {
          if (message.boom) throw new Error('secret-9b1d')
          return handler.keyed!.key(message)
        } } },
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const kept = await asked(path, win('a'))
      expect(await connection(path).send(JSON.stringify({ type: 'win', k: 'b', boom: 1 }))).toMatchObject({ status: 500, body: '' })
      // It reached no handler, and the open stream goes on.
      expect(reasons(opened)).toEqual([['a', undefined]])
      expect(opened[0]!.stream.write({ n: 1 })).toBe(true)
      expect(await kept.got(1)).toEqual(['{"n":1}'])
      vi.advanceTimersByTime(MINUTE)
      expect(lines).toEqual(['[devices] listener open', '[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 0 refused, 1 failed'])
    })

    it('a standby open of an open key is 409; of a free key it opens', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const { path, lines } = await open({ win: keyed(opened) })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const kept = await asked(path, win('a'))
      const refused = await asked(path, win('a', true))
      expect(refused.status).toBe(409)
      await refused.closed
      const standing = await asked(path, win('b', true))
      expect(standing).toMatchObject({ status: 200, type: 'application/x-ndjson' })
      expect(reasons(opened)).toEqual([['a', undefined], ['b', undefined]])
      expect(opened[0]!.stream.write({ n: 1 })).toBe(true)
      expect(await kept.got(1)).toEqual(['{"n":1}'])
      expect(opened[1]!.stream.write({ n: 2 })).toBe(true)
      expect(await standing.got(1)).toEqual(['{"n":2}'])
      vi.advanceTimersByTime(MINUTE)
      expect(lines).toEqual(['[devices] listener open'])
    })

    it('closing the listener ends every keyed stream as closed', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const { path, listener } = await open({ win: keyed(opened) })
      const clients: Asked[] = []
      for (const k of ['a', 'b', 'c']) clients.push(await asked(path, win(k)))
      await listener!.close()
      await Promise.all(clients.map(({ closed }) => closed))
      expect(reasons(opened)).toEqual([['a', 'closed'], ['b', 'closed'], ['c', 'closed']])
    })

    it('every stream type held to its limit leaves the 16 for messages: each gets its notice answered', async () => {
      const opened: Array<{ key: string; stream: ListenerStream }> = []
      const tabs = streamHandler()
      const dial = streamHandler()
      const notified: NoticeAsk[] = []
      const { path } = await open({
        tabs: tabs.handler, dial: dial.handler, vscode: keyed(opened, VSCODE_WINDOWS), eyeAsk: keyed(opened, EYE_ASK_STREAMS),
        notice: noticeHandler((ask) => { notified.push(ask); return { result: 'shown' } }),
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      await asked(path, TABS)
      await asked(path, '{"type":"dial"}')
      for (let n = 0; n < VSCODE_WINDOWS; n++) await asked(path, JSON.stringify({ type: 'vscode', k: `w${n}` }))
      for (let n = 0; n < EYE_ASK_STREAMS; n++) await asked(path, JSON.stringify({ type: 'eyeAsk', k: `e${n}` }))
      const streams = [...tabs.opened, ...dial.opened, ...opened.map(({ stream }) => stream)]
      expect(streams).toHaveLength(2 + VSCODE_WINDOWS + EYE_ASK_STREAMS)
      expect(streams.every(({ ended }) => !ended.aborted)).toBe(true)

      // Kept alive, so only the faked deadline could free their slots.
      const senders = Array.from({ length: LISTENER_MAX_CONNECTIONS }, () => connection(path))
      const answers = await Promise.all(senders.map((sender) => sender.send(JSON.stringify({ type: 'notice', text: 'Connect the VPN' }))))
      expect(answers.map(({ status, body }) => [status, body])).toEqual(Array(LISTENER_MAX_CONNECTIONS).fill([200, '{"result":"shown"}']))
      expect(notified).toHaveLength(LISTENER_MAX_CONNECTIONS)
      // Still bounded: one more at once is closed.
      expect(await bare(path, '').read).toBe('')
      expect(streams.every(({ ended }) => !ended.aborted)).toBe(true)
    })
  })

  describe('tab and tabs', () => {
    it('a 97-byte tab is 413; the 11th tab in a second on a connection is 429', async () => {
      const reported: Tab[] = []
      const { path } = await open({ tab: tabHandler((tab) => reported.push(tab)) }, { now: () => 0 })
      expect((await connection(path).send(tabOfBytes(TAB_MAX_BYTES))).status).toBe(204)
      expect((await connection(path).send(tabOfBytes(TAB_MAX_BYTES + 1))).status).toBe(413)
      const sender = connection(path)
      for (let i = 0; i < TAB_PER_SECOND; i++) expect((await sender.send(JSON.stringify({ type: 'tab', ...TAB }))).status).toBe(204)
      expect((await sender.send(JSON.stringify({ type: 'tab', ...TAB }))).status).toBe(429)
      expect(reported).toStrictEqual(Array(1 + TAB_PER_SECOND).fill(TAB))
    })

    it('tabs is open only while a stream is; select writes one {"app","tty"} line; with no stream it is false', async () => {
      const tabs = tabsStream()
      const opened = vi.spyOn(tabs.handler, 'open')
      const { path } = await open({ tabs: tabs.handler })
      expect(tabs.isOpen()).toBe(false)
      expect(tabs.select(TAB, false)).toBe(false)

      const watch = await asked(path)
      expect(watch).toMatchObject({ status: 200, type: 'application/x-ndjson' })
      expect(tabs.isOpen()).toBe(true)
      // Only app and tty go on the line, whatever else the tab holds.
      expect(tabs.select({ ...TAB, title: 'marker-5f3a' } as Tab, false)).toBe(true)
      expect(await watch.got(1)).toEqual(['{"app":"terminal-app","tty":"/dev/ttys023"}'])

      watch.close()
      await endOf(opened.mock.calls[0]![1])
      expect(tabs.isOpen()).toBe(false)
      expect(tabs.select(TAB, false)).toBe(false)
    })

    it('a select that raises writes "raise":true after app and tty; one that does not has no raise key', async () => {
      const tabs = tabsStream()
      const { path } = await open({ tabs: tabs.handler })
      const watch = await asked(path)
      expect(tabs.select({ app: 'iterm', tty: '/dev/ttys001' }, true)).toBe(true)
      await watch.got(1)
      expect(tabs.select({ app: 'ghostty', tty: '/dev/ttys002' }, false)).toBe(true)
      // The text itself: its keys' order, and no raise key at all on a swipe's.
      expect(await watch.got(2)).toEqual(['{"app":"iterm","tty":"/dev/ttys001","raise":true}', '{"app":"ghostty","tty":"/dev/ttys002"}'])
    })

    it('a newer tabs stream is the one written to', async () => {
      const tabs = tabsStream()
      const opened = vi.spyOn(tabs.handler, 'open')
      const { path } = await open({ tabs: tabs.handler })
      const older = await asked(path)
      const newer = await asked(path)
      await older.closed
      expect(tabs.isOpen()).toBe(true)
      expect(tabs.select(TAB, false)).toBe(true)
      expect(await newer.got(1)).toEqual(['{"app":"terminal-app","tty":"/dev/ttys023"}'])
      expect(older.lines()).toEqual([REPLACED])

      newer.close()
      await endOf(opened.mock.calls[1]![1])
      expect(tabs.isOpen()).toBe(false)
    })

    it('a standby tabs request is 409 while a watch holds the stream; once that ends, the standby one is written to', async () => {
      const tabs = tabsStream()
      const opened = vi.spyOn(tabs.handler, 'open')
      const { path } = await open({ tabs: tabs.handler })
      const alive = await asked(path)
      expect((await asked(path, STANDBY)).status).toBe(409)
      expect(opened).toHaveBeenCalledOnce()
      expect(tabs.select(TAB, false)).toBe(true)
      expect(await alive.got(1)).toEqual(['{"app":"terminal-app","tty":"/dev/ttys023"}'])

      alive.close()
      await endOf(opened.mock.calls[0]![1])
      const standing = await asked(path, STANDBY)
      expect(standing.status).toBe(200)
      expect(tabs.select(TAB, true)).toBe(true)
      expect(await standing.got(1)).toEqual(['{"app":"terminal-app","tty":"/dev/ttys023","raise":true}'])
    })

    it('nothing logs or echoes a tty', async () => {
      const reported: Tab[] = []
      const tabs = tabsStream()
      const { path, lines } = await open({ tab: tabHandler((tab) => reported.push(tab)), tabs: tabs.handler }, { now: () => 0 })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const watch = await asked(path)
      const answers: string[] = []
      const said = async (answer: Promise<Answer>, status: number) => {
        const { status: got, body } = await answer
        expect(got).toBe(status)
        answers.push(body)
      }

      const burst = connection(path)
      for (let i = 0; i < TAB_PER_SECOND; i++) await said(burst.send(JSON.stringify({ type: 'tab', ...TAB })), 204)
      await said(burst.send(JSON.stringify({ type: 'tab', ...TAB })), 429)
      await said(connection(path).send(JSON.stringify({ type: 'tab', app: 'iterm', tty: '/dev/ttys0231' + '5f3a' })), 400)
      await said(connection(path).send(tabOfBytes(TAB_MAX_BYTES + 1)), 413)
      // The stream is where a tty goes, and nowhere else.
      expect(tabs.select(TAB, true)).toBe(true)
      await watch.got(1)

      vi.advanceTimersByTime(MINUTE)
      expect(lines).toEqual(['[devices] listener open', '[devices] listener in the last minute: 0 unknown, 1 oversized, 1 over rate, 1 refused, 0 failed'])
      for (const text of [...lines, ...answers]) expect(text).not.toMatch(/ttys|5f3a|terminal-app|iterm/)
      expect(reported).toHaveLength(TAB_PER_SECOND)
    })

    it('the longest tabs open, standby and writes both false, is a stream; a byte more is 413', async () => {
      const tabs = tabsStream()
      const { path } = await open({ tabs: tabs.handler })
      const longest = '{"type":"tabs","standby":false,"writes":false}'
      const watch = await asked(path, longest)
      expect(watch.status).toBe(200)
      expect(tabs.isOpen()).toBe(true)
      watch.close()
      expect((await asked(path, `${longest.slice(0, -1)} }`)).status).toBe(413)
    })

    it('a tabs open whose writes is not a boolean is 400 and opens nothing', async () => {
      const tabs = tabsStream()
      const { path } = await open({ tabs: tabs.handler })
      for (const writes of ['1', '"true"', 'null', '{}']) {
        expect((await asked(path, `{"type":"tabs","writes":${writes}}`)).status, writes).toBe(400)
      }
      expect(tabs.isOpen()).toBe(false)
    })

    it('words go to the watch under 16 random hex, their Enter under another, and each wrote posted to the listener answers its own', async () => {
      const tabs = tabsStream()
      const { path, lines } = await open({ tabs: tabs.handler, wrote: tabs.wrote })
      const watch = await asked(path, WRITES)
      const words = tabs.line()!.send({ write: { app: 'ghostty', tty: '/dev/ttys003', text: 'hi 5f3a' } })
      const [written] = await watch.got(1)
      const { id } = (JSON.parse(written!) as { write: { id: string } }).write
      expect(id).toMatch(/^[0-9a-f]{16}$/)
      expect(written).toBe(`{"write":{"id":"${id}","app":"ghostty","tty":"/dev/ttys003","text":"hi 5f3a"}}`)
      expect((await connection(path).send(JSON.stringify({ type: 'wrote', id, ok: true }))).status).toBe(204)
      expect(await words.answer).toBe('ok')
      await words.settled

      // The listener's own stream says when the line drained.
      expect(await tabs.line()!.ready(3_000)).toBe(true)
      const enter = tabs.line()!.send({ enter: { app: 'ghostty', tty: '/dev/ttys003' } })
      const pressed = (await watch.got(2))[1]!
      const other = (JSON.parse(pressed) as { enter: { id: string } }).enter.id
      expect(other).toMatch(/^[0-9a-f]{16}$/)
      expect(other).not.toBe(id)
      expect(pressed).toBe(`{"enter":{"id":"${other}","app":"ghostty","tty":"/dev/ttys003"}}`)
      expect((await connection(path).send(JSON.stringify({ type: 'wrote', id: other, ok: 1 }))).status).toBe(400)
      expect((await connection(path).send(JSON.stringify({ type: 'wrote', id: other, ok: false }))).status).toBe(204)
      expect(await enter.answer).toBe('refused')
      await enter.settled
      expect(lines).toEqual(['[devices] listener open'])
    })
  })

  // Windows: the pipe stood in for by a socket named harness-<32 hex>, as pipeAuth.spec.ts does.
  describe('over a pipe', () => {
    /** A listener on a pipe of the test's own, with its token and record in [dataDir], and every line it logged. */
    async function openPipe(
      handlers: Record<string, ListenerHandler | ListenerStreamHandler>,
      options: { dataDir?: string; path?: string; now?: () => number } = {},
    ) {
      const dataDir = options.dataDir ?? shortDir()
      const path = options.path ?? join(dataDir, `harness-${randomBytes(16).toString('hex')}`)
      const lines: string[] = []
      const listener = await openDevicesListener({ path: null, pipe: { path, dataDir }, handlers, log: (line) => lines.push(line), now: options.now })
      if (listener) listeners.push(listener)
      return { dataDir, path, lines, listener }
    }

    const tokenOf = (dataDir: string): Buffer => readDaemonToken(dataDir, DEVICES_TOKEN_FILE)!
    const signedBy = (token: Buffer, path: string): string => pipeAuthValue(token, newPipeNonce(path))
    const NO_AUTH = { status: 401, body: '{"error":"PIPE_AUTH_REQUIRED"}' }

    /** One message on the pipe with [auth] in x-harness-auth, or none: on [agent]'s connection, or one of its own. */
    function onPipe(path: string, body: string, auth: string | null, agent: Agent | false = false): Promise<{ status: number; proof: unknown; body: string }> {
      return new Promise((resolve, reject) => {
        const headers = auth === null ? {} : { [PIPE_AUTH_HEADER]: auth }
        const sent = request({ socketPath: path, agent, method: 'POST', path: '/', headers }, (res) => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', (chunk: string) => { text += chunk })
          res.on('end', () => resolve({ status: res.statusCode ?? 0, proof: res.headers[PIPE_PROOF_HEADER], body: text }))
        })
        sent.on('error', reject)
        sent.end(body)
      })
    }

    it('opening makes the devices\' token and a record naming the pipe and this process, and logs "[devices] listener open"', async () => {
      const { dataDir, path, lines, listener } = await openPipe({ front: frontHandler(() => {}) })
      expect(listener).not.toBeNull()
      expect(readFileSync(join(dataDir, DEVICES_TOKEN_FILE), 'utf8')).toMatch(/^[0-9a-f]{64}\n$/)
      expect(readDevicesRecord(dataDir)).toEqual({ pipe: path, pid: process.pid })
      expect(lines).toEqual(['[devices] listener open'])
    })

    it('a message with no auth, another token\'s, or a nonce used before is 401, and its handler never runs', async () => {
      const fronts: string[] = []
      const { dataDir, path } = await openPipe({ front: frontHandler((app) => fronts.push(app)) })
      expect(await onPipe(path, frontBody('ghostty'), null)).toMatchObject(NO_AUTH)
      expect(await onPipe(path, frontBody('ghostty'), signedBy(randomBytes(32), path))).toMatchObject(NO_AUTH)
      const auth = signedBy(tokenOf(dataDir), path)
      expect((await onPipe(path, frontBody('vscode'), auth)).status).toBe(204)
      expect(await onPipe(path, frontBody('cursor'), auth)).toMatchObject(NO_AUTH)
      expect(fronts).toEqual(['vscode'])
    })

    it('a message signed with the devices\' token is handled, and its answer proves the token for its nonce', async () => {
      const ping: ListenerHandler = { maxBytes: 64, perSecond: 10, handle: () => ({ pong: true }) }
      const { dataDir, path } = await openPipe({ ping })
      const token = tokenOf(dataDir)
      const nonce = newPipeNonce(path)
      expect(await onPipe(path, '{"type":"ping"}', pipeAuthValue(token, nonce)))
        .toEqual({ status: 200, proof: pipeProofValue(token, nonce), body: '{"pong":true}' })
    })

    it('a tabs stream writes its lines, and a type sent past its rate is 429, as on the socket', async () => {
      const tabs = tabsStream()
      const { dataDir, path } = await openPipe({ tabs: tabs.handler, front: frontHandler(() => {}) }, { now: () => 0 })
      const token = tokenOf(dataDir)
      const watch = await asked(path, TABS, { [PIPE_AUTH_HEADER]: signedBy(token, path) })
      expect(watch).toMatchObject({ status: 200, type: 'application/x-ndjson' })
      expect(tabs.select(TAB, true)).toBe(true)
      await watch.got(1)
      expect(tabs.select(TAB, false)).toBe(true)
      expect(await watch.got(2)).toEqual(['{"app":"terminal-app","tty":"/dev/ttys023","raise":true}', '{"app":"terminal-app","tty":"/dev/ttys023"}'])

      const agent = new Agent({ keepAlive: true, maxSockets: 1 })
      agents.push(agent)
      for (let i = 0; i < FRONT_PER_SECOND; i++) expect((await onPipe(path, frontBody('ghostty'), signedBy(token, path), agent)).status).toBe(204)
      expect((await onPipe(path, frontBody('ghostty'), signedBy(token, path), agent)).status).toBe(429)
    })

    it('close removes the record once the pipe is closed and keeps the token; a record naming another pipe is left', async () => {
      const { dataDir, path, listener } = await openPipe({ front: frontHandler(() => {}) })
      const token = tokenOf(dataDir)
      await listener!.close()
      expect(existsSync(path)).toBe(false)
      expect(existsSync(devicesRecordPath(dataDir))).toBe(false)
      expect(tokenOf(dataDir)).toEqual(token)

      // A second devices process's record outlives the first's close.
      const first = await openPipe({ front: frontHandler(() => {}) }, { dataDir })
      const second = join(dataDir, `harness-${randomBytes(16).toString('hex')}`)
      writeDevicesRecord(dataDir, { pipe: second, pid: 4242 })
      await first.listener!.close()
      expect(readDevicesRecord(dataDir)).toEqual({ pipe: second, pid: 4242 })
      expect(tokenOf(dataDir)).toEqual(token)
    })

    it('a devices\' token that is a link: nothing is opened, "token", and no record', async () => {
      const dataDir = shortDir()
      const elsewhere = join(shortDir(), 'token')
      writeFileSync(elsewhere, `${'a'.repeat(64)}\n`, { mode: 0o600 })
      symlinkSync(elsewhere, join(dataDir, DEVICES_TOKEN_FILE))
      const { path, lines, listener } = await openPipe({ front: frontHandler(() => {}) }, { dataDir })
      expect(listener).toBeNull()
      expect(lines).toEqual(['[devices] listener not opened · token · Error'])
      expect(existsSync(path)).toBe(false)
      expect(existsSync(devicesRecordPath(dataDir))).toBe(false)
    })

    it('a record that cannot be written: nothing is opened, "record", and the pipe is closed, so the next open takes it', async () => {
      const dataDir = shortDir()
      mkdirSync(devicesRecordPath(dataDir))
      const first = await openPipe({ front: frontHandler(() => {}) }, { dataDir })
      expect(first.listener).toBeNull()
      expect(first.lines).toEqual(['[devices] listener not opened · record · EISDIR'])

      rmSync(devicesRecordPath(dataDir), { recursive: true })
      const fronts: string[] = []
      const again = await openPipe({ front: frontHandler((app) => fronts.push(app)) }, { dataDir, path: first.path })
      expect(again.lines).toEqual(['[devices] listener open'])
      expect((await onPipe(first.path, frontBody('ghostty'), signedBy(tokenOf(dataDir), first.path))).status).toBe(204)
      expect(fronts).toEqual(['ghostty'])
    })
  })
})

describe('the devices listener on every computer', () => {
  it('with no path and no pipe (a data folder and a home both too long) nothing is opened, and it says so', async () => {
    const lines: string[] = []
    expect(await openDevicesListener({ path: null, handlers: { front: frontHandler(() => {}) }, log: (line) => lines.push(line) })).toBeNull()
    expect(lines).toEqual(['[devices] listener not opened · no path'])
  })
})

describe('front', () => {
  const gone = new AbortController().signal

  it('front takes every app id and none', () => {
    const fronts: string[] = []
    const handler = frontHandler((app) => fronts.push(app))
    for (const app of [...APP_IDS, FRONT_NONE]) expect(handler.handle({ type: 'front', app }, gone), app).toBeUndefined()
    expect(fronts).toEqual([...APP_IDS, FRONT_NONE])
    expect(fronts).toContain('terminal')
    expect(fronts).toHaveLength(20)
  })

  it('front refuses an unknown app id', () => {
    const front = vi.fn()
    const handler = frontHandler(front)
    for (const app of [undefined, 7, '', 'Ghostty', 'com.mitchellh.ghostty', 'other', 'Other', '__proto__']) {
      const message: Record<string, unknown> = app === undefined ? { type: 'front' } : { type: 'front', app }
      expect(handler.handle(message, gone), String(app)).toBe(REFUSED)
    }
    expect(front).not.toHaveBeenCalled()
  })

  it('the front handler holds nothing: it is its two limits and handle', () => {
    const handler = frontHandler(() => {})
    expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: FRONT_MAX_BYTES, perSecond: FRONT_PER_SECOND })
    expect([FRONT_MAX_BYTES, FRONT_PER_SECOND]).toEqual([64, 10])
    // Every message front takes fits its limit: the longest is 37 bytes.
    const longest = Math.max(...[...APP_IDS, FRONT_NONE].map((app) => Buffer.byteLength(JSON.stringify({ type: 'front', app }))))
    expect(longest).toBe(37)
    expect(longest).toBeLessThanOrEqual(FRONT_MAX_BYTES)
  })
})

describe('attach', () => {
  const gone = new AbortController().signal
  const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
  const attachBody = (sessionId: unknown): string => JSON.stringify({ type: 'attach', sessionId })

  it('attach takes a UUID sessionId and hands it on', () => {
    const attached: string[] = []
    const handler = attachHandler((sessionId) => attached.push(sessionId))
    expect(handler.handle({ type: 'attach', sessionId: ID }, gone)).toBeUndefined()
    expect(attached).toEqual([ID])
  })

  // Claude Code's ids are lower case, and the agent's id is hashed from the string as given: an upper-case one names
  // no session.
  it('attach refuses an upper-case UUID', () => {
    const attach = vi.fn()
    expect(attachHandler(attach).handle({ type: 'attach', sessionId: ID.toUpperCase() }, gone)).toBe(REFUSED)
    expect(attach).not.toHaveBeenCalled()
  })

  it('attach refuses any other body', () => {
    const attach = vi.fn()
    const handler = attachHandler(attach)
    for (const sessionId of [undefined, 7, '', 'session-1', 'local_0f8fad5b-d9cb-469f', `${ID} `, `${ID}\n`, `${ID}0`, [ID], '__proto__']) {
      const message: Record<string, unknown> = sessionId === undefined ? { type: 'attach' } : { type: 'attach', sessionId }
      expect(handler.handle(message, gone), String(sessionId)).toBe(REFUSED)
    }
    expect(attach).not.toHaveBeenCalled()
  })

  it('the attach handler holds nothing: it is its two limits and handle', () => {
    const handler = attachHandler(() => {})
    expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: ATTACH_MAX_BYTES, perSecond: ATTACH_PER_SECOND })
    expect([ATTACH_MAX_BYTES, ATTACH_PER_SECOND]).toEqual([96, 10])
    expect(Buffer.byteLength(attachBody(ID))).toBe(68)
  })

  describe.skipIf(process.platform === 'win32')('on a real listener', () => {
    /** An attach of ID padded to exactly `bytes`. */
    function attachOf(bytes: number): string {
      const unpadded = Buffer.byteLength(JSON.stringify({ type: 'attach', sessionId: ID, pad: '' }))
      const body = JSON.stringify({ type: 'attach', sessionId: ID, pad: 'x'.repeat(bytes - unpadded) })
      expect(Buffer.byteLength(body)).toBe(bytes)
      return body
    }

    it('an attach of 97 bytes is 413 and the handler never runs', async () => {
      const attached: string[] = []
      const { path } = await open({ attach: attachHandler((sessionId) => attached.push(sessionId)) })
      expect((await connection(path).send(attachOf(ATTACH_MAX_BYTES))).status).toBe(204)
      expect((await connection(path).send(attachOf(ATTACH_MAX_BYTES + 1))).status).toBe(413)
      expect(attached).toEqual([ID])
    })

    it('the 11th attach within a second on one connection is 429', async () => {
      const attached: string[] = []
      const { path } = await open({ attach: attachHandler((sessionId) => attached.push(sessionId)) }, { now: () => 0 })
      const sender = connection(path)
      for (let i = 0; i < ATTACH_PER_SECOND; i++) expect((await sender.send(attachBody(ID))).status).toBe(204)
      expect((await sender.send(attachBody(ID))).status).toBe(429)
      expect(attached).toEqual(Array(10).fill(ID))
    })

    it('a refused attach is 400, counted in the minute line, and no line or answer holds the id', async () => {
      const attach = vi.fn()
      const { path, lines } = await open({ attach: attachHandler(attach) }, { now: () => 0 })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const sender = connection(path)
      const answers: string[] = []
      for (const sessionId of [`${ID}\n`, 'local_0f8fad5b-d9cb-469f']) {
        const { status, body } = await sender.send(attachBody(sessionId))
        expect(status).toBe(400)
        answers.push(body)
      }
      expect(attach).not.toHaveBeenCalled()
      expect(answers).toEqual(['', ''])
      vi.advanceTimersByTime(MINUTE)
      expect(lines).toEqual(['[devices] listener open', '[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 2 refused, 0 failed'])
      for (const text of [...lines, ...answers]) expect(text).not.toMatch(/0f8fad5b/)
    })
  })
})

describe('tab', () => {
  const gone = new AbortController().signal

  it('tab takes each of the three apps with a tty, and hands on only app and tty', () => {
    const reported: Tab[] = []
    const handler = tabHandler((tab) => reported.push(tab))
    for (const app of TAB_APPS) {
      expect(handler.handle({ type: 'tab', app, tty: '/dev/ttys023', raise: true, title: 'x' }, gone), app).toBeUndefined()
    }
    expect(reported).toStrictEqual(TAB_APPS.map((app) => ({ app, tty: '/dev/ttys023' })))
  })

  it('tab refuses another app id, none and a bad tty', () => {
    const report = vi.fn()
    const handler = tabHandler(report)
    const bad: Record<string, unknown>[] = [
      { app: 'terminal', tty: '/dev/ttys023' }, { app: 'orca', tty: '/dev/ttys023' }, { app: FRONT_NONE, tty: '/dev/ttys023' },
      { app: 'Terminal', tty: '/dev/ttys023' }, { app: 'com.apple.Terminal', tty: '/dev/ttys023' }, { tty: '/dev/ttys023' },
      { app: 'terminal-app' }, { app: 'iterm', tty: '/dev/pts/3' }, { app: 'ghostty', tty: '/dev/ttys12345' }, { app: 'iterm', tty: 23 },
    ]
    for (const fields of bad) expect(handler.handle({ type: 'tab', ...fields }, gone), JSON.stringify(fields)).toBe(REFUSED)
    expect(report).not.toHaveBeenCalled()
  })

  it('the tab handler holds nothing: it is its two limits and handle; the longest tab fits', () => {
    const handler = tabHandler(() => {})
    expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: TAB_MAX_BYTES, perSecond: TAB_PER_SECOND })
    expect([TAB_MAX_BYTES, TAB_PER_SECOND]).toEqual([96, 10])
    const longest = Math.max(...TAB_APPS.map((app) => Buffer.byteLength(JSON.stringify({ type: 'tab', app, tty: '/dev/ttys9999' }))))
    expect(longest).toBe(57)
    expect(longest).toBeLessThanOrEqual(TAB_MAX_BYTES)
  })
})

describe('thread', () => {
  const gone = new AbortController().signal

  it('thread hands on a title in rule, the empty one too', () => {
    const titles: string[] = []
    const handler = threadHandler((title) => titles.push(title))
    for (const title of ['Fix login', '', 'x'.repeat(THREAD_TITLE_MAX)]) {
      expect(handler.handle({ type: 'thread', title }, gone), title).toBeUndefined()
    }
    expect(titles).toEqual(['Fix login', '', 'x'.repeat(THREAD_TITLE_MAX)])
  })

  it('thread refuses a title out of rule, not a string, or missing, and reports none of them', () => {
    const report = vi.fn()
    const handler = threadHandler(report)
    for (const title of ['x'.repeat(THREAD_TITLE_MAX + 1), 'Fix\nlogin', 'tab\there', '\u007f', 7, null, ['Fix login'], { title: 'x' }]) {
      expect(handler.handle({ type: 'thread', title }, gone), JSON.stringify(title)).toBe(REFUSED)
    }
    expect(handler.handle({ type: 'thread' }, gone)).toBe(REFUSED)
    expect(report).not.toHaveBeenCalled()
  })

  it('the thread handler holds nothing: it is its two limits and handle; the longest title fits', () => {
    const handler = threadHandler(() => {})
    expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: THREAD_MAX_BYTES, perSecond: THREAD_PER_SECOND })
    expect([THREAD_MAX_BYTES, THREAD_PER_SECOND]).toEqual([1024, 10])
    const longest = Buffer.byteLength(JSON.stringify({ type: 'thread', title: '\u754c'.repeat(THREAD_TITLE_MAX) }))
    expect(longest).toBe(796)
    expect(longest).toBeLessThanOrEqual(THREAD_MAX_BYTES)
  })

  describe.skipIf(process.platform === 'win32')('on a real listener', () => {
    const body = (title: string): string => JSON.stringify({ type: 'thread', title })

    /** A thread padded to exactly `bytes`. */
    function threadOf(bytes: number): string {
      const unpadded = Buffer.byteLength(JSON.stringify({ type: 'thread', title: 'Fix login', pad: '' }))
      const padded = JSON.stringify({ type: 'thread', title: 'Fix login', pad: 'x'.repeat(bytes - unpadded) })
      expect(Buffer.byteLength(padded)).toBe(bytes)
      return padded
    }

    it('a thread of 1024 bytes is 204 and one of 1025 is 413', async () => {
      const titles: string[] = []
      const { path } = await open({ thread: threadHandler((title) => titles.push(title)) })
      expect((await connection(path).send(threadOf(THREAD_MAX_BYTES))).status).toBe(204)
      expect((await connection(path).send(threadOf(THREAD_MAX_BYTES + 1))).status).toBe(413)
      expect(titles).toEqual(['Fix login'])
    })

    it('the 11th thread within a second on one connection is 429', async () => {
      const titles: string[] = []
      const { path } = await open({ thread: threadHandler((title) => titles.push(title)) }, { now: () => 0 })
      const sender = connection(path)
      for (let i = 0; i < THREAD_PER_SECOND; i++) expect((await sender.send(body('Fix login'))).status).toBe(204)
      expect((await sender.send(body('Fix login'))).status).toBe(429)
      expect(titles).toEqual(Array(10).fill('Fix login'))
    })
  })
})

describe('tabs', () => {
  it('the tabs stream is two a second on a connection, and its longest message, standby and writes false, fits exactly', () => {
    const { handler } = tabsStream()
    expect(Object.keys(handler).sort()).toEqual(['maxBytes', 'open', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: TABS_MAX_BYTES, perSecond: TABS_PER_SECOND })
    expect([TABS_MAX_BYTES, TABS_PER_SECOND]).toEqual([46, 2])
    expect(Buffer.byteLength('{"type":"tabs","standby":false,"writes":false}')).toBe(TABS_MAX_BYTES)
  })

  describe('a person\'s words on it', () => {
    const gone = new AbortController().signal
    const WRITE = { write: { app: 'ghostty', tty: '/dev/ttys003', text: 'hi' } } satisfies TabsWrite
    const ENTER = { enter: { app: 'ghostty', tty: '/dev/ttys003' } } satisfies TabsWrite
    const ITERM: Tab = { app: 'iterm', tty: '/dev/ttys003' }
    /** The fake ids, in the order they are handed out. */
    const ID = (n: number): string => `abcdef${String(n).padStart(10, '0')}`
    const wrote = (id: string, ok: boolean): Record<string, unknown> => ({ type: 'wrote', id, ok })

    /** A stream as the listener hands one to open: it takes a line only while writable, as the listener's does, and
     *  the test says when a line has drained and when the stream ends. */
    function watched() {
      const ended = new AbortController()
      const lines: unknown[] = []
      let writable = false
      let run = (): void => {}
      const stream: ListenerStream = {
        write: (line) => {
          if (!writable) return false
          writable = false
          lines.push(line)
          return true
        },
        onWritable: (listener) => { run = listener },
        finish: () => {},
        ended: ended.signal,
      }
      const drain = (): void => {
        writable = true
        run()
      }
      return { stream, lines, drain, end: (reason: StreamEnd) => { writable = false; ended.abort(reason) } }
    }

    /** A tabs stream with ids that count up and timers the test runs by hand, and how to open a watch on it. */
    function typed() {
      let next = 0
      const timers: { ms: number; run: () => void; live: boolean }[] = []
      const tabs = tabsStream({
        id: () => ID(++next),
        after: (ms, run) => {
          const timer = { ms, run, live: true }
          timers.push(timer)
          return () => { timer.live = false }
        },
      })
      /** Runs every timer of `ms` not yet run or let go. */
      const fire = (ms: number): void => {
        for (const timer of timers) {
          if (!timer.live || timer.ms !== ms) continue
          timer.live = false
          timer.run()
        }
      }
      const live = (): number[] => timers.filter((timer) => timer.live).map((timer) => timer.ms)
      /** A watch Harness Device told writes, opened as the listener opens one: it is writable once open has returned. */
      const watch = () => {
        const one = watched()
        tabs.handler.open({ type: 'tabs', writes: true }, one.stream)
        one.drain()
        return one
      }
      return { tabs, fire, live, watch }
    }

    /** Whether [promise] has settled once every job queued so far has run. */
    async function settledYet(promise: Promise<unknown>): Promise<boolean> {
      let done = false
      void promise.then(() => { done = true })
      await new Promise((resolve) => setImmediate(resolve))
      return done
    }

    it('the wrote handler is its two limits and handle, 64 bytes and 10 a second; its longest message fits', () => {
      const { wrote: handler } = tabsStream()
      expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
      expect(handler).toMatchObject({ maxBytes: WROTE_MAX_BYTES, perSecond: WROTE_PER_SECOND })
      expect([WROTE_MAX_BYTES, WROTE_PER_SECOND, WRITES_PENDING]).toEqual([64, 10, 8])
      const longest = Buffer.byteLength(JSON.stringify(wrote('f'.repeat(16), false)))
      expect(longest).toBe(51)
      expect(longest).toBeLessThan(WROTE_MAX_BYTES)
    })

    // PM decision 3 (2026-11-25): Harness Device 0.1.x drops a write or Enter line unanswered, and never tells its watch
    // writes, so the watch does not say it.
    it('line is none for a stream whose watch did not say writes, or said false, and a select still goes on it', () => {
      const { tabs } = typed()
      for (const message of [{ type: 'tabs' }, { type: 'tabs', writes: false }, { type: 'tabs', standby: true }]) {
        const one = watched()
        expect(tabs.handler.open(message, one.stream)).toBeUndefined()
        one.drain()
        expect(tabs.isOpen()).toBe(true)
        expect(tabs.line()).toBeUndefined()
        expect(tabs.select(ITERM, false)).toBe(true)
        expect(one.lines).toEqual([ITERM])
      }
    })

    it('a newer stream whose watch did not say writes leaves no line, the older one not yet ended', () => {
      const { tabs, watch } = typed()
      const older = watch()
      expect(tabs.line()).toBeDefined()
      tabs.handler.open({ type: 'tabs' }, watched().stream)
      expect(tabs.line()).toBeUndefined()
      older.end('replaced')
      expect(tabs.line()).toBeUndefined()
    })

    it('writes that is not a boolean is refused, and leaves the open stream\'s line as it was', () => {
      const { tabs, watch } = typed()
      watch()
      const line = tabs.line()
      for (const writes of ['true', 1, null, {}]) {
        expect(tabs.handler.open({ type: 'tabs', writes }, watched().stream)).toBe(REFUSED)
      }
      expect(tabs.line()).toBe(line)
    })

    it('line is none with no stream open, the same object while one is, and none once it ended', () => {
      const { tabs, watch } = typed()
      expect(tabs.line()).toBeUndefined()
      const one = watch()
      const line = tabs.line()!
      expect(line.ended.aborted).toBe(false)
      line.send(WRITE)
      expect(tabs.line()).toBe(line)
      one.end('gone')
      expect(line.ended.aborted).toBe(true)
      expect(tabs.line()).toBeUndefined()
    })

    it('words go as {"write":{id,app,tty,text}} and their Enter as {"enter":{id,app,tty}}, each under an id of its own, and nothing else the caller held', () => {
      const { tabs, watch } = typed()
      const one = watch()
      tabs.line()!.send({ write: { ...WRITE.write, title: 'marker-5f3a' } } as TabsWrite)
      one.drain()
      tabs.line()!.send({ enter: { ...ENTER.enter, text: 'hi' } } as TabsWrite)
      expect(one.lines.map((line) => JSON.stringify(line))).toEqual([
        `{"write":{"id":"${ID(1)}","app":"ghostty","tty":"/dev/ttys003","text":"hi"}}`,
        `{"enter":{"id":"${ID(2)}","app":"ghostty","tty":"/dev/ttys003"}}`,
      ])
    })

    it('the watch\'s wrote answers its send: ok is ok, not ok is refused, each settled and its 3 s let go', async () => {
      const { tabs, live, watch } = typed()
      const one = watch()
      const words = tabs.line()!.send(WRITE)
      expect(live()).toEqual([3_000])
      expect(await settledYet(words.answer)).toBe(false)
      expect(tabs.wrote.handle(wrote(ID(1), true), gone)).toBeUndefined()
      expect(await words.answer).toBe('ok')
      expect(await settledYet(words.settled)).toBe(true)

      one.drain()
      const enter = tabs.line()!.send(ENTER)
      expect(tabs.wrote.handle(wrote(ID(2), false), gone)).toBeUndefined()
      expect(await enter.answer).toBe('refused')
      expect(await settledYet(enter.settled)).toBe(true)
      expect(live()).toEqual([])
    })

    it('no wrote in 3 s answers unanswered and leaves it unsettled; a late wrote settles it and changes no answer', async () => {
      const { tabs, fire, watch } = typed()
      watch()
      const words = tabs.line()!.send(WRITE)
      fire(3_000)
      expect(await words.answer).toBe('unanswered')
      expect(await settledYet(words.settled)).toBe(false)
      expect(tabs.wrote.handle(wrote(ID(1), true), gone)).toBeUndefined()
      expect(await settledYet(words.settled)).toBe(true)
      expect(await words.answer).toBe('unanswered')
    })

    it('an unanswered send is settled by its stream\'s end and keeps its answer', async () => {
      const { tabs, fire, watch } = typed()
      const one = watch()
      const words = tabs.line()!.send(WRITE)
      fire(3_000)
      expect(await settledYet(words.settled)).toBe(false)
      one.end('stalled')
      expect(await settledYet(words.settled)).toBe(true)
      expect(await words.answer).toBe('unanswered')
    })

    it('a stream that ends before the wrote answers ended and settles; a send on its line then is ended, with nothing written', async () => {
      const { tabs, live, watch } = typed()
      const one = watch()
      const line = tabs.line()!
      const words = line.send(WRITE)
      one.end('gone')
      expect(await words.answer).toBe('ended')
      expect(await settledYet(words.settled)).toBe(true)
      expect(live()).toEqual([])
      expect(tabs.wrote.handle(wrote(ID(1), true), gone)).toBeUndefined()
      expect(await words.answer).toBe('ended')

      const late = line.send(ENTER)
      expect(await late.answer).toBe('ended')
      expect(await settledYet(late.settled)).toBe(true)
      expect(one.lines).toHaveLength(1)
    })

    it('a wrote for an id nobody sent, one already answered, or one of a replaced stream is taken and answers nothing', async () => {
      const { tabs, watch } = typed()
      const older = watch()
      const old = tabs.line()!.send(WRITE)
      watch()
      older.end('replaced')
      expect(await old.answer).toBe('ended')
      const words = tabs.line()!.send(WRITE)
      for (const id of [ID(9), ID(1)]) expect(tabs.wrote.handle(wrote(id, true), gone), id).toBeUndefined()
      expect(await settledYet(words.answer)).toBe(false)
      expect(tabs.wrote.handle(wrote(ID(2), false), gone)).toBeUndefined()
      expect(tabs.wrote.handle(wrote(ID(2), true), gone)).toBeUndefined()
      expect(await words.answer).toBe('refused')
    })

    it('a wrote with another key, an id not 16 lowercase hex, or an ok not a boolean is refused and answers nothing', async () => {
      const { tabs, watch } = typed()
      watch()
      const words = tabs.line()!.send(WRITE)
      const bad: Record<string, unknown>[] = [
        { ...wrote(ID(1), true), extra: 1 }, wrote(ID(1).slice(1), true), wrote(`${ID(1)}0`, true), wrote(ID(1).toUpperCase(), true),
        { type: 'wrote', id: ID(1), ok: 1 }, { type: 'wrote', id: ID(1), ok: 'true' }, { type: 'wrote', id: ID(1) }, { type: 'wrote', ok: true },
      ]
      for (const body of bad) expect(tabs.wrote.handle(body, gone), JSON.stringify(body)).toBe(REFUSED)
      expect(await settledYet(words.answer)).toBe(false)
    })

    it('a typing whose line would pass 64 KiB answers unanswered at once and writes nothing; the next one is written', async () => {
      const { tabs, watch } = typed()
      const one = watch()
      const long = tabs.line()!.send({ write: { ...WRITE.write, text: 'x'.repeat(65_536) } })
      expect(await long.answer).toBe('unanswered')
      expect(await settledYet(long.settled)).toBe(true)
      expect(one.lines).toEqual([])
      tabs.line()!.send(WRITE)
      expect(one.lines).toHaveLength(1)
    })

    it('a typing the watch would drop answers unanswered and is settled at once, writing nothing: no tty is held for it', async () => {
      const { tabs, watch } = typed()
      const one = watch()
      const dropped = [
        { write: { ...WRITE.write, text: 'hi\u0007' } },
        { write: { ...WRITE.write, text: '' } },
        { enter: { ...ENTER.enter, tty: '/dev/disk0' } },
        // iTerm2's write reaches every pane its Broadcast Input joins.
        { write: { ...WRITE.write, app: 'iterm' } } as unknown as TabsWrite,
        { enter: { ...ENTER.enter, app: 'iterm' } } as unknown as TabsWrite,
      ] satisfies TabsWrite[]
      for (const typing of dropped) {
        const sent = tabs.line()!.send(typing)
        expect(await settledYet(sent.settled)).toBe(true)
        expect(await settledYet(sent.answer)).toBe(true)
        expect(await sent.answer).toBe('unanswered')
      }
      expect(one.lines).toEqual([])
      tabs.line()!.send(WRITE)
      expect(one.lines).toHaveLength(1)
    })

    it('a ninth send while eight wait for their wrote answers unanswered at once and writes nothing; an answer makes room', async () => {
      const { tabs, fire, watch } = typed()
      const one = watch()
      for (let i = 0; i < 8; i++) {
        tabs.line()!.send(WRITE)
        one.drain()
      }
      // Still waiting past their 3 s: each holds its tty's lock until it settles.
      fire(3_000)
      const ninth = tabs.line()!.send(WRITE)
      expect(await ninth.answer).toBe('unanswered')
      expect(await settledYet(ninth.settled)).toBe(true)
      expect(one.lines).toHaveLength(8)

      tabs.wrote.handle(wrote(ID(1), true), gone)
      const tenth = tabs.line()!.send(WRITE)
      expect(one.lines).toHaveLength(9)
      expect(await settledYet(tenth.answer)).toBe(false)
    })

    it('while a select drains the line is not writable, and a send answers unanswered with nothing written', async () => {
      const { tabs, watch } = typed()
      const one = watch()
      const line = tabs.line()!
      expect(line.writable()).toBe(true)
      expect(tabs.select(ITERM, false)).toBe(true)
      expect(line.writable()).toBe(false)
      const words = line.send(WRITE)
      expect(await words.answer).toBe('unanswered')
      expect(await settledYet(words.settled)).toBe(true)
      expect(one.lines).toEqual([ITERM])
      one.drain()
      expect(line.writable()).toBe(true)
    })

    it('a select is written whenever the stream takes it, as before words went on it: twice in a row on a stream that never said it can take a line, where words are not', async () => {
      const { tabs } = typed()
      const lines: unknown[] = []
      // As the devices' own tests fake the stream: it takes every line and never runs onWritable.
      tabs.handler.open({ type: 'tabs', writes: true }, {
        write: (line) => {
          lines.push(line)
          return true
        },
        onWritable: () => {},
        finish: () => {},
        ended: new AbortController().signal,
      })
      expect(tabs.select(ITERM, false)).toBe(true)
      expect(tabs.select(ITERM, true)).toBe(true)
      expect(tabs.line()!.writable()).toBe(false)
      expect(await tabs.line()!.send(WRITE).answer).toBe('unanswered')
      expect(lines).toEqual([ITERM, { ...ITERM, raise: true }])
    })

    it('a select is never held by words: it goes while they wait for their wrote, and one that takes a drain a waiter woke at leaves that waiter\'s words unanswered', async () => {
      const { tabs, watch } = typed()
      const one = watch()
      const line = tabs.line()!
      const words = line.send(WRITE)
      const woken = line.ready(500)
      one.drain()
      expect(await woken).toBe(true)
      expect(tabs.select(ITERM, false)).toBe(true)
      expect(await line.send(ENTER).answer).toBe('unanswered')
      expect(one.lines.map((line) => JSON.stringify(line))).toEqual([
        `{"write":{"id":"${ID(1)}","app":"ghostty","tty":"/dev/ttys003","text":"hi"}}`,
        '{"app":"iterm","tty":"/dev/ttys003"}',
      ])
      expect(tabs.wrote.handle(wrote(ID(1), true), gone)).toBeUndefined()
      expect(await words.answer).toBe('ok')
    })

    it('every waiter wakes at a drain, and the first words written take it: the next words answer unanswered with nothing written', async () => {
      const { tabs, watch } = typed()
      const one = watch()
      const line = tabs.line()!
      tabs.select(ITERM, false)
      const waiters = [line.ready(500), line.ready(500)]
      one.drain()
      expect(await Promise.all(waiters)).toEqual([true, true])
      line.send(WRITE)
      expect(line.writable()).toBe(false)
      expect(await line.send(WRITE).answer).toBe('unanswered')
      expect(one.lines).toHaveLength(2)
    })

    it('ready is true at once while writable, true as a line drains, false at its time, and false as the stream ends or after', async () => {
      const { tabs, fire, live, watch } = typed()
      const one = watch()
      const line = tabs.line()!
      expect(await line.ready(500)).toBe(true)

      tabs.select(ITERM, false)
      const drained = line.ready(500)
      expect(await settledYet(drained)).toBe(false)
      one.drain()
      expect(await drained).toBe(true)
      expect(live()).toEqual([])

      tabs.select(ITERM, false)
      const late = line.ready(500)
      fire(500)
      expect(await late).toBe(false)

      const ending = line.ready(500)
      one.end('gone')
      expect(await ending).toBe(false)
      expect(live()).toEqual([])
      expect(await line.ready(500)).toBe(false)
    })

    it('a newer stream replaces the old: what the old one sent answers ended, line is the newer one\'s, and selects and words go to it', async () => {
      const { tabs, watch } = typed()
      const older = watch()
      const before = tabs.line()!
      const old = before.send(WRITE)
      const newer = watch()
      older.end('replaced')
      expect(await old.answer).toBe('ended')
      expect(await settledYet(old.settled)).toBe(true)
      const after = tabs.line()!
      expect(after).not.toBe(before)
      expect([before.ended.aborted, after.ended.aborted]).toEqual([true, false])
      expect(before.writable()).toBe(false)
      expect(tabs.isOpen()).toBe(true)

      const words = after.send(WRITE)
      expect(tabs.wrote.handle(wrote(ID(1), true), gone)).toBeUndefined()
      expect(await settledYet(words.answer)).toBe(false)
      newer.drain()
      expect(tabs.select(ITERM, true)).toBe(true)
      expect(newer.lines.map((line) => JSON.stringify(line))).toEqual([
        `{"write":{"id":"${ID(2)}","app":"ghostty","tty":"/dev/ttys003","text":"hi"}}`,
        '{"app":"iterm","tty":"/dev/ttys003","raise":true}',
      ])
      expect(older.lines).toHaveLength(1)
    })
  })
})

describe('the dial stream', () => {
  const DIAL = '{"type":"dial","standby":true}'
  const UNPLUGGED = '{"attached":false}'
  const NO_AGENT = '{"attached":true,"agent":null}'
  const API = { name: 'api', app: 'Orca' }
  const API_LINE = '{"attached":true,"agent":{"name":"api","app":"Orca"}}'
  const OPEN = '[devices] dial stream · open'

  /** A dial stream, every line it logged, and each minute's timer it asked for, run by hand. `ended`, when given, is
   *  told each time its open stream ends. */
  function dialed(ended?: () => void) {
    const logged: string[] = []
    const timers: Array<{ ms: number; run: () => void }> = []
    const dial = dialStream({ log: (line) => logged.push(line), after: (ms, run) => { timers.push({ ms, run }); return () => {} }, ended })
    return { dial, logged, timers }
  }

  /** A stream of the test's own, as the listener hands one to open: it takes every line, and the test says when it is
   *  writable and when it ends. */
  function handMade() {
    const ended = new AbortController()
    const lines: unknown[] = []
    let run = (): void => {}
    const stream: ListenerStream = {
      write: (line) => { lines.push(line); return true },
      onWritable: (listener) => { run = listener },
      finish: () => {},
      ended: ended.signal,
    }
    return { stream, lines, writable: () => run(), end: (reason: StreamEnd) => ended.abort(reason) }
  }

  const agentOf = (line: string): unknown => (JSON.parse(line) as { agent: { name: string } }).agent.name

  it('the dial handler is its two limits and open', () => {
    const { handler } = dialStream({ log: () => {}, after: () => () => {} })
    expect(Object.keys(handler).sort()).toEqual(['maxBytes', 'open', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: DIAL_MAX_BYTES, perSecond: DIAL_PER_SECOND })
    expect([DIAL_MAX_BYTES, DIAL_PER_SECOND, DIAL_NAME_MAX]).toEqual([64, 1, 64])
    expect(Buffer.byteLength(DIAL)).toBe(30)
  })

  it('after the stream ended, attached and shows write nothing and throw nothing; the next stream says the state they kept', () => {
    const { dial } = dialed()
    const ended = handMade()
    expect(dial.handler.open({ type: 'dial', standby: true }, ended.stream)).toBeUndefined()
    ended.writable()
    expect(ended.lines).toEqual([{ attached: false }])
    ended.end('gone')
    expect(() => { dial.attached(true); dial.shows(API) }).not.toThrow()
    expect(ended.lines).toEqual([{ attached: false }])

    const next = handMade()
    dial.handler.open({ type: 'dial', standby: true }, next.stream)
    next.writable()
    expect(next.lines.map((line) => JSON.stringify(line))).toEqual([API_LINE])
  })

  it('an older stream ending after a newer one opened leaves the newer one written to', () => {
    const { dial } = dialed()
    const older = handMade()
    const newer = handMade()
    dial.handler.open({ type: 'dial', standby: true }, older.stream)
    dial.handler.open({ type: 'dial', standby: true }, newer.stream)
    newer.writable()
    older.end('replaced')
    dial.attached(true)
    expect(newer.lines.map((line) => JSON.stringify(line))).toEqual([UNPLUGGED, NO_AGENT])
  })

  it('isOpen is false until a stream opens, true while it is open, and false once it ended', () => {
    const { dial } = dialed()
    const refused = handMade()
    expect(dial.isOpen()).toBe(false)
    expect(dial.handler.open({ type: 'dial' }, refused.stream)).toBe(REFUSED)
    expect(dial.isOpen()).toBe(false)

    const one = handMade()
    dial.handler.open({ type: 'dial', standby: true }, one.stream)
    // Open before its first line is written.
    expect(dial.isOpen()).toBe(true)
    one.writable()
    expect(dial.isOpen()).toBe(true)
    one.end('gone')
    expect(dial.isOpen()).toBe(false)
  })

  it('ended runs once as the open stream ends, whatever the reason', () => {
    const ended = vi.fn()
    const { dial } = dialed(ended)
    for (const reason of ['gone', 'stalled', 'closed'] as const) {
      ended.mockClear()
      const each = handMade()
      dial.handler.open({ type: 'dial', standby: true }, each.stream)
      each.writable()
      expect(ended, reason).not.toHaveBeenCalled()
      each.end(reason)
      expect(ended, reason).toHaveBeenCalledOnce()
      expect(dial.isOpen(), reason).toBe(false)
    }
  })

  it('an older stream ending after a newer one opened runs no ended and leaves isOpen true; the newer one\'s end runs it', () => {
    const ended = vi.fn()
    const { dial } = dialed(ended)
    const older = handMade()
    const newer = handMade()
    dial.handler.open({ type: 'dial', standby: true }, older.stream)
    dial.handler.open({ type: 'dial', standby: true }, newer.stream)
    older.end('replaced')
    expect(ended).not.toHaveBeenCalled()
    expect(dial.isOpen()).toBe(true)
    newer.end('gone')
    expect(ended).toHaveBeenCalledOnce()
    expect(dial.isOpen()).toBe(false)
  })

  describe.skipIf(process.platform === 'win32')('on a real listener', () => {
    it('the first line is the state as the stream opens', async () => {
      const unplugged = dialed()
      const one = await open({ dial: unplugged.dial.handler })
      expect(await (await asked(one.path, DIAL)).got(1)).toEqual([UNPLUGGED])

      const plugged = dialed()
      plugged.dial.attached(true)
      const other = await open({ dial: plugged.dial.handler })
      expect(await (await asked(other.path, DIAL)).got(1)).toEqual([NO_AGENT])
    })

    it('a dial attaching and the agent it shows are a line each, byte for byte', async () => {
      const { dial } = dialed()
      const { path } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      expect(client).toMatchObject({ status: 200, type: 'application/x-ndjson' })
      await client.got(1)
      dial.attached(true)
      await client.got(2)
      // The line's keys are in its own order, and hold only the name and the app, whatever else the caller hands on.
      dial.shows({ app: 'Orca', id: 'agent-5f3a', name: 'api' } as typeof API)
      expect(await client.got(3)).toEqual([UNPLUGGED, NO_AGENT, API_LINE])
    })

    it('a state that does not change writes nothing', async () => {
      const { dial } = dialed()
      const { path } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      await client.got(1)
      dial.attached(true)
      dial.attached(true)
      await client.got(2)
      dial.attached(true)
      dial.shows(API)
      await client.got(3)
      dial.shows({ ...API })
      dial.shows({ name: 'web', app: 'Harness' })
      expect(await client.got(4)).toEqual([UNPLUGGED, NO_AGENT, API_LINE, '{"attached":true,"agent":{"name":"web","app":"Harness"}}'])
    })

    it('a removal reaches the reader', async () => {
      const { dial } = dialed()
      dial.attached(true)
      dial.shows(API)
      const { path } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      expect(await client.got(1)).toEqual([API_LINE])
      dial.shows(null)
      expect(await client.got(2)).toEqual([API_LINE, NO_AGENT])
      dial.attached(false)
      expect(await client.got(3)).toEqual([API_LINE, NO_AGENT, UNPLUGGED])
    })

    it('while detached an agent is not said', async () => {
      const { dial } = dialed()
      const { path } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      await client.got(1)
      dial.shows(API)
      dial.attached(true)
      expect(await client.got(2)).toEqual([UNPLUGGED, API_LINE])
    })

    it('ten changes in one turn of the loop are two lines, the first and the last', async () => {
      const { dial } = dialed()
      dial.attached(true)
      const { path } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      await client.got(1)
      for (let i = 1; i <= 10; i++) dial.shows({ name: `agent-${i}`, app: 'Orca' })
      const lines = await client.got(3)
      expect(lines.slice(1).map(agentOf)).toEqual(['agent-1', 'agent-10'])
    })

    it('a change back to the line last written, while it drains, writes nothing more', async () => {
      const { dial } = dialed()
      dial.attached(true)
      const { path } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      await client.got(1)
      dial.shows({ name: 'a', app: 'Orca' })
      dial.shows({ name: 'b', app: 'Orca' })
      dial.shows({ name: 'a', app: 'Orca' })
      await client.got(2)
      // The next line after a is the next change: a was not written twice, and b never.
      dial.shows({ name: 'c', app: 'Orca' })
      const lines = await client.got(3)
      expect(lines.slice(1).map(agentOf)).toEqual(['a', 'c'])
    })

    it('a name over 64 characters is cut to 64 code points, and a pair is not split', async () => {
      const { dial } = dialed()
      dial.attached(true)
      const { path } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      await client.got(1)
      const names: Array<[string, string]> = [
        ['😀'.repeat(70), '😀'.repeat(64)],
        [`${'a'.repeat(63)}😀b`, `${'a'.repeat(63)}😀`],
        ['x'.repeat(65), 'x'.repeat(64)],
        ['y'.repeat(64), 'y'.repeat(64)],
      ]
      for (const [i, [name, cut]] of names.entries()) {
        dial.shows({ name, app: 'Orca' })
        const line = (await client.got(i + 2)).at(-1)!
        expect(agentOf(line)).toBe(cut)
        expect(Buffer.byteLength(line)).toBeLessThan(400)
      }
    })

    it('a name of quotes, control characters or lone surrogates is one JSON line under 1 KiB', async () => {
      const { dial } = dialed()
      dial.attached(true)
      const { path } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      await client.got(1)
      for (const [i, name] of ['"'.repeat(64), '\u0000'.repeat(64), '\n'.repeat(64), '\ud800'.repeat(64)].entries()) {
        dial.shows({ name, app: 'Orca' })
        const lines = await client.got(i + 2)
        // A raw newline would have made it two.
        expect(lines).toHaveLength(i + 2)
        const line = lines.at(-1)!
        expect(JSON.parse(line)).toEqual({ attached: true, agent: { name, app: 'Orca' } })
        expect(Buffer.byteLength(line)).toBeLessThanOrEqual(1024)
      }
    })

    it('a second open is 409 while one is open, and the first is still written to; once it ends, the next open is a stream', async () => {
      const { dial } = dialed()
      const opened = vi.spyOn(dial.handler, 'open')
      const { path } = await open({ dial: dial.handler })
      const first = await asked(path, DIAL)
      await first.got(1)
      const second = await asked(path, DIAL)
      expect(second.status).toBe(409)
      await second.closed
      expect(second.lines()).toEqual([])
      expect(opened).toHaveBeenCalledOnce()
      dial.attached(true)
      expect(await first.got(2)).toEqual([UNPLUGGED, NO_AGENT])

      first.close()
      await endOf(opened.mock.calls[0]![1])
      const next = await asked(path, DIAL)
      expect(next.status).toBe(200)
      expect(await next.got(1)).toEqual([NO_AGENT])
    })

    it('an open with no standby, or standby false, is 400 and opens nothing', async () => {
      const { dial, logged } = dialed()
      const opened = vi.spyOn(dial.handler, 'open')
      const { path } = await open({ dial: dial.handler })
      expect(await once(path, '{"type":"dial"}')).toBe(400)
      expect(await once(path, '{"type":"dial","standby":false}')).toBe(400)
      expect(opened.mock.results.map(({ value }) => value)).toEqual([REFUSED, REFUSED])
      expect(logged).toEqual([])
      // Nothing holds the stream.
      const client = await asked(path, DIAL)
      expect(client.status).toBe(200)
      expect(await client.got(1)).toEqual([UNPLUGGED])
    })

    it('a 65-byte open is 413; while another connection holds the stream, a connection\'s first open is 409 and its second within a second is 429', async () => {
      /** A dial open padded to exactly `bytes`. */
      const dialOfBytes = (bytes: number): string => {
        const unpadded = Buffer.byteLength(JSON.stringify({ type: 'dial', standby: true, pad: '' }))
        const body = JSON.stringify({ type: 'dial', standby: true, pad: 'x'.repeat(bytes - unpadded) })
        expect(Buffer.byteLength(body)).toBe(bytes)
        return body
      }
      const { dial } = dialed()
      const { path } = await open({ dial: dial.handler }, { now: () => 0 })
      expect(await once(path, dialOfBytes(DIAL_MAX_BYTES + 1))).toBe(413)
      const holder = await asked(path, dialOfBytes(DIAL_MAX_BYTES))
      expect(holder.status).toBe(200)
      const sender = connection(path)
      expect((await sender.send(DIAL)).status).toBe(409)
      expect((await sender.send(DIAL)).status).toBe(429)
      expect(await holder.got(1)).toEqual([UNPLUGGED])
    })

    it('the stream opening and ending are a log line each', async () => {
      const { dial, logged } = dialed()
      const opened = vi.spyOn(dial.handler, 'open')
      const { path, listener } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      expect(logged).toEqual([OPEN])
      client.close()
      await endOf(opened.mock.calls[0]![1])
      expect(logged).toEqual([OPEN, '[devices] dial stream · ended · gone'])

      await asked(path, DIAL)
      await listener!.close()
      expect(logged.slice(2)).toEqual([OPEN, '[devices] dial stream · ended · closed'])

      // A line that does not drain: no name is long enough to stall a real one.
      const stalled = handMade()
      dial.handler.open({ type: 'dial', standby: true }, stalled.stream)
      stalled.end('stalled')
      expect(logged.slice(4)).toEqual([OPEN, '[devices] dial stream · ended · stalled'])
    })

    it('the lines written are counted once a minute, and a minute with none says nothing', async () => {
      const { dial, logged, timers } = dialed()
      const { path } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      await client.got(1)
      expect(timers.map(({ ms }) => ms)).toEqual([60_000])
      // The agent waits behind the attach: its write that answered false is not a line.
      dial.attached(true)
      dial.shows(API)
      await client.got(3)
      expect(timers).toHaveLength(1)
      timers[0]!.run()
      expect(logged.at(-1)).toBe('[devices] dial stream · lines in the last minute: 3')
      // A minute with no line sets no timer, so it logs nothing.
      expect(timers).toHaveLength(1)

      dial.shows(null)
      await client.got(4)
      expect(timers.map(({ ms }) => ms)).toEqual([60_000, 60_000])
      timers[1]!.run()
      expect(logged.at(-1)).toBe('[devices] dial stream · lines in the last minute: 1')
    })

    it('no log line holds a name or an app', async () => {
      const { dial, logged, timers } = dialed()
      const opened = vi.spyOn(dial.handler, 'open')
      const { path, lines } = await open({ dial: dial.handler })
      const client = await asked(path, DIAL)
      await client.got(1)
      dial.attached(true)
      await client.got(2)
      dial.shows({ name: 'marker-5f3a', app: 'WezTerm' })
      await client.got(3)
      client.close()
      await endOf(opened.mock.calls[0]![1])
      for (const { run } of timers) run()
      expect(logged).toHaveLength(3)
      for (const text of [...logged, ...lines]) expect(text).not.toMatch(/marker-5f3a|WezTerm/)
    })
  })
})

describe('orcaFront', () => {
  const gone = new AbortController().signal
  const H = (n: number): string => `term_00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const handles = (count: number): string[] => Array.from({ length: count }, (_, i) => H(i + 1))
  const orcaFront = (terminals: unknown): Record<string, unknown> => ({ type: 'orcaFront', terminals })

  it('orcaFront takes null, and up to 50 handles in the order given, while a dial stream is open', () => {
    const fronts: Array<readonly string[] | null> = []
    const handler = orcaFrontHandler(() => true, (terminals) => fronts.push(terminals))
    for (const terminals of [null, [H(2), H(1)], [], handles(50)]) {
      expect(handler.handle(orcaFront(terminals), gone), JSON.stringify(terminals)).toBeUndefined()
    }
    expect(fronts).toEqual([null, [H(2), H(1)], [], handles(50)])
  })

  it('orcaFront is refused while no dial stream is open, and nothing is handed on', () => {
    const front = vi.fn()
    const handler = orcaFrontHandler(() => false, front)
    for (const terminals of [null, [H(1)]]) expect(handler.handle(orcaFront(terminals), gone), JSON.stringify(terminals)).toBe(REFUSED)
    expect(front).not.toHaveBeenCalled()
  })

  it('orcaFront refuses 51 handles, a non-handle, a non-array and a body with no terminals', () => {
    const front = vi.fn()
    const handler = orcaFrontHandler(() => true, front)
    const bad: unknown[] = [
      handles(51), [H(1), 'term_x'], [H(1).toUpperCase()], [`${H(1)}\n`], ['/Users/someone/wt'], [7], [[H(1)]], H(1), {}, 7,
    ]
    for (const terminals of bad) expect(handler.handle(orcaFront(terminals), gone), JSON.stringify(terminals)).toBe(REFUSED)
    expect(handler.handle({ type: 'orcaFront' }, gone)).toBe(REFUSED)
    expect(front).not.toHaveBeenCalled()
  })

  it('the orcaFront handler holds nothing: it is its two limits and handle; 50 handles fit', () => {
    const handler = orcaFrontHandler(() => true, () => {})
    expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: ORCA_FRONT_MAX_BYTES, perSecond: ORCA_FRONT_PER_SECOND })
    expect([ORCA_FRONT_PER_SECOND, ORCA_FRONT_MAX_BYTES, ORCA_FRONT_MAX_TERMINALS]).toEqual([10, 8192, 50])
    const longest = Buffer.byteLength(JSON.stringify(orcaFront(handles(ORCA_FRONT_MAX_TERMINALS))))
    expect(longest).toBe(2234)
    expect(longest).toBeLessThanOrEqual(ORCA_FRONT_MAX_BYTES)
  })

  // The two forms Orca gives a plugin's workspaceId: `identity:<key>` for a worktree with an identity, else the
  // worktree's own id, its repo's uuid, `::` and its folder.
  const UUID = '0f6e2c1a-7b3d-4e5f-8a9b-1c2d3e4f5a6b'
  const IDENTITY = `identity:wt2:local:${UUID}`
  const WORKTREE = `${UUID}::/Users/someone/wt`
  type Front = [readonly string[] | null, string | null | undefined]

  it('orcaFront hands on the workspace with the terminals; no key is undefined, null is null', () => {
    const fronts: Front[] = []
    const handler = orcaFrontHandler(() => true, (terminals, workspace) => fronts.push([terminals, workspace]))
    expect(handler.handle(orcaFront([H(1)]), gone)).toBeUndefined()
    expect(handler.handle({ ...orcaFront([H(2)]), workspace: null }, gone)).toBeUndefined()
    expect(handler.handle({ ...orcaFront(null), workspace: IDENTITY }, gone)).toBeUndefined()
    expect(handler.handle({ ...orcaFront([H(3), H(1)]), workspace: WORKTREE }, gone)).toBeUndefined()
    expect(fronts).toStrictEqual([[[H(1)], undefined], [[H(2)], null], [null, IDENTITY], [[H(3), H(1)], WORKTREE]])
  })

  it('orcaFront takes an identity id and a worktree id as Orca gives them', () => {
    const workspaces: Array<string | null | undefined> = []
    const handler = orcaFrontHandler(() => true, (_terminals, workspace) => workspaces.push(workspace))
    const given = [IDENTITY, WORKTREE, `${UUID}::/Users/someone/Tài liệu/wt "two"`, 'x', 'w'.repeat(ORCA_FRONT_MAX_WORKSPACE)]
    for (const workspace of given) expect(handler.handle({ ...orcaFront([]), workspace }, gone), workspace).toBeUndefined()
    expect(workspaces).toStrictEqual(given)
  })

  it('orcaFront refuses a workspace that is empty, too long, has a control character, or is not a string', () => {
    const front = vi.fn()
    const handler = orcaFrontHandler(() => true, front)
    const bad: unknown[] = [
      '', 'w'.repeat(ORCA_FRONT_MAX_WORKSPACE + 1), 'identity:a\nb', `${WORKTREE}\u0000`, 'identity:a\u007fb', 'identity:a\u0085b', 7, {}, [], [IDENTITY], true,
    ]
    // The whole message goes, terminals and all: a scope with a workspace the listener would not take is no scope.
    for (const workspace of bad) {
      for (const terminals of [null, [H(1)]]) {
        expect(handler.handle({ ...orcaFront(terminals), workspace }, gone), JSON.stringify(workspace)).toBe(REFUSED)
      }
    }
    expect(front).not.toHaveBeenCalled()
  })

  // Orca's longest workspace id beside its most terminals, in ASCII, in letters of three bytes, and in characters JSON
  // escapes: Orca counts the id in UTF-16 units, as `length` does, so 'ệ' is one unit and three bytes of UTF-8, and a quote
  // or a backslash one unit and two bytes once escaped.
  const LONGEST = [
    { workspace: `${UUID}::/Users/someone/`.padEnd(1024, 'w'), bytes: 3273 },
    { workspace: 'ệ'.repeat(1024), bytes: 5321 },
    { workspace: '"\\'.repeat(512), bytes: 4297 },
  ]
  const longestFront = (workspace: string): Record<string, unknown> => ({ ...orcaFront(handles(ORCA_FRONT_MAX_TERMINALS)), workspace })

  it('50 handles and Orca\'s longest workspace id fit in 8192 bytes, in three-byte letters or characters JSON escapes', () => {
    expect(ORCA_FRONT_MAX_WORKSPACE).toBe(1024)
    expect(['ệ'.length, Buffer.byteLength('ệ'), JSON.stringify('"\\')]).toEqual([1, 3, '"\\"\\\\"'])
    for (const { workspace, bytes } of LONGEST) {
      expect(workspace).toHaveLength(ORCA_FRONT_MAX_WORKSPACE)
      expect(Buffer.byteLength(JSON.stringify(longestFront(workspace))), workspace.slice(0, 8)).toBe(bytes)
      expect(bytes).toBeLessThanOrEqual(ORCA_FRONT_MAX_BYTES)
      const fronts: Front[] = []
      expect(orcaFrontHandler(() => true, (terminals, given) => fronts.push([terminals, given])).handle(longestFront(workspace), gone)).toBeUndefined()
      expect(fronts).toStrictEqual([[handles(ORCA_FRONT_MAX_TERMINALS), workspace]])
    }
  })

  describe.skipIf(process.platform === 'win32')('on a real listener', () => {
    const DIAL = '{"type":"dial","standby":true}'
    const body = (terminals: unknown): string => JSON.stringify(orcaFront(terminals))

    /** The plugin's listener: its dial stream, the orcaFront it takes while that stream is open, every terminals and
     *  workspace handed on, and each time the stream ended. */
    async function plugin(options: { now?: () => number } = {}) {
      const ended = vi.fn()
      const logged: string[] = []
      const fronts: Array<readonly string[] | null> = []
      const workspaces: Array<string | null | undefined> = []
      const dial = dialStream({ log: (line) => logged.push(line), after: () => () => {}, ended })
      const opened = vi.spyOn(dial.handler, 'open')
      const handler = orcaFrontHandler(dial.isOpen, (terminals, workspace) => {
        fronts.push(terminals)
        workspaces.push(workspace)
      })
      const { path, lines } = await open({ dial: dial.handler, orcaFront: handler }, options)
      return { path, lines, logged, fronts, workspaces, ended, opened }
    }

    /** An orcaFront of one handle padded to exactly `bytes`. */
    function orcaFrontOf(bytes: number): string {
      const unpadded = Buffer.byteLength(JSON.stringify({ type: 'orcaFront', terminals: [H(1)], pad: '' }))
      const padded = JSON.stringify({ type: 'orcaFront', terminals: [H(1)], pad: 'x'.repeat(bytes - unpadded) })
      expect(Buffer.byteLength(padded)).toBe(bytes)
      return padded
    }

    it('before the plugin\'s stream is open an orcaFront is 400; while it is open, 204; once it ended, 400 again, and ended ran', async () => {
      const { path, fronts, ended, opened } = await plugin()
      expect(await once(path, body([H(1)]))).toBe(400)
      const stream = await asked(path, DIAL)
      await stream.got(1)
      expect(await once(path, body([H(2)]))).toBe(204)
      expect(await once(path, body(null))).toBe(204)
      expect(ended).not.toHaveBeenCalled()
      stream.close()
      await endOf(opened.mock.calls[0]![1])
      expect(ended).toHaveBeenCalledOnce()
      expect(await once(path, body([H(3)]))).toBe(400)
      expect(fronts).toEqual([[H(2)], null])
    })

    it('Orca\'s longest orcaFront, in three-byte letters or characters JSON escapes, is taken whole', async () => {
      const { path, fronts, workspaces } = await plugin({ now: () => 0 })
      await (await asked(path, DIAL)).got(1)
      for (const { workspace } of LONGEST) expect((await connection(path).send(JSON.stringify(longestFront(workspace)))).status).toBe(204)
      expect(fronts).toEqual(LONGEST.map(() => handles(ORCA_FRONT_MAX_TERMINALS)))
      expect(workspaces).toStrictEqual(LONGEST.map(({ workspace }) => workspace))
    })

    it('an orcaFront of 8193 bytes is 413; the 11th within a second on one connection is 429', async () => {
      const { path, fronts } = await plugin({ now: () => 0 })
      await (await asked(path, DIAL)).got(1)
      expect((await connection(path).send(orcaFrontOf(ORCA_FRONT_MAX_BYTES))).status).toBe(204)
      expect((await connection(path).send(orcaFrontOf(ORCA_FRONT_MAX_BYTES + 1))).status).toBe(413)
      const sender = connection(path)
      for (let i = 0; i < ORCA_FRONT_PER_SECOND; i++) expect((await sender.send(body([H(2)]))).status).toBe(204)
      expect((await sender.send(body([H(2)]))).status).toBe(429)
      expect(fronts).toEqual([[H(1)], ...Array(10).fill([H(2)])])
    })

    it('a refused orcaFront is counted in the minute line, and no line or answer holds a handle', async () => {
      const { path, lines, logged, fronts } = await plugin({ now: () => 0 })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const sender = connection(path)
      const answers: string[] = []
      const refused = async (terminals: unknown): Promise<void> => {
        const { status, body: answer } = await sender.send(body(terminals))
        expect(status).toBe(400)
        answers.push(answer)
      }
      await refused([H(1)])
      await (await asked(path, DIAL)).got(1)
      await refused([H(1), '/Users/someone/wt'])
      await refused(handles(51))
      expect(fronts).toEqual([])
      expect(answers).toEqual(['', '', ''])
      vi.advanceTimersByTime(MINUTE)
      expect(lines).toEqual(['[devices] listener open', '[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 3 refused, 0 failed'])
      for (const text of [...lines, ...logged, ...answers]) expect(text).not.toMatch(/term_|someone/)
    })

    it('a refused workspace is counted in the minute line, and no line or answer holds it', async () => {
      const { path, lines, logged, fronts } = await plugin({ now: () => 0 })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      await (await asked(path, DIAL)).got(1)
      const sender = connection(path)
      const answers: string[] = []
      const refused = async (workspace: unknown): Promise<void> => {
        const { status, body: answer } = await sender.send(JSON.stringify({ ...orcaFront([H(1)]), workspace }))
        expect(status).toBe(400)
        answers.push(answer)
      }
      await refused(`${WORKTREE}\n`)
      await refused(`${WORKTREE}/`.padEnd(ORCA_FRONT_MAX_WORKSPACE + 1, 'w'))
      await refused('')
      await refused(7)
      expect(fronts).toEqual([])
      expect(answers).toEqual(['', '', '', ''])
      vi.advanceTimersByTime(MINUTE)
      expect(lines).toEqual(['[devices] listener open', '[devices] listener in the last minute: 0 unknown, 0 oversized, 0 over rate, 4 refused, 0 failed'])
      for (const text of [...lines, ...logged, ...answers]) expect(text).not.toMatch(/term_|someone|0f6e2c1a|identity:/)
    })
  })
})

describe('notice', () => {
  const gone = new AbortController().signal
  const notice = (fields: Record<string, unknown>): Record<string, unknown> => ({ type: 'notice', ...fields })

  it('notice hands on the four fields and answers the result with the card\'s id', () => {
    const asks: NoticeAsk[] = []
    const handler = noticeHandler((ask) => { asks.push(ask); return { result: 'shown', id: '3f9a1c2e' } })
    const message = notice({ text: 'Connect the VPN', engine: 'claude', sessionId: 's-1', folder: 'api', extra: 1 })
    expect(handler.handle(message, gone)).toStrictEqual({ result: 'shown', id: '3f9a1c2e' })
    expect(handler.handle(notice({ text: 'Connect the VPN' }), gone)).toStrictEqual({ result: 'shown', id: '3f9a1c2e' })
    expect(asks).toStrictEqual([
      { text: 'Connect the VPN', engine: 'claude', sessionId: 's-1', folder: 'api' },
      { text: 'Connect the VPN' },
    ])
  })

  it('a notice with its whole text hands both on', () => {
    const asks: NoticeAsk[] = []
    const handler = noticeHandler((ask) => { asks.push(ask); return { result: 'shown' } })
    const question = 'a'.repeat(300)
    const text = composeNotice(question, 'keep it', 'waiting')
    const full = composeNotice(question, 'keep it', 'waiting', NOTICE_FULL)
    expect(handler.handle(notice({ text, full, engine: 'claude', sessionId: 's-1' }), gone)).toStrictEqual({ result: 'shown' })
    expect(asks[0]).toStrictEqual({ text, full, engine: 'claude', sessionId: 's-1' })
  })

  it('notice answers a card\'s id only as the 8 lowercase hex the agent closes it by', () => {
    for (const id of ['3F9A1C2E', '3f9a1c2', '3f9a1c2e0', 'shown:3f9a1c2e']) {
      expect(noticeHandler(() => ({ result: 'shown', id })).handle(notice({ text: 'Connect the VPN' }), gone), id).toStrictEqual({ result: 'shown' })
    }
    expect(noticeHandler(() => ({ result: 'limited' })).handle(notice({ text: 'Connect the VPN' }), gone)).toStrictEqual({ result: 'limited' })
  })

  // #5597: with no dial here, the card is offered to the account's dials elsewhere, and its answer comes once they did.
  it('answers the hosts that missed a no dial', async () => {
    const handler = noticeHandler(async () => ({ result: 'no dial', missed: ['Studio', 'Mini'] }))
    expect(await handler.handle(notice({ text: 'Connect the VPN' }), gone)).toStrictEqual({ result: 'no dial', missed: ['Studio', 'Mini'] })
    // One a dial elsewhere took answers its id, as one here does.
    expect(await noticeHandler(async () => ({ result: 'shown', id: '3f9a1c2e' })).handle(notice({ text: 'Connect the VPN' }), gone))
      .toStrictEqual({ result: 'shown', id: '3f9a1c2e' })
  })

  it('notice hands on not needed as it came', () => {
    expect(noticeHandler(() => ({ result: 'not needed' })).handle(notice({ text: 'Connect the VPN' }), gone)).toStrictEqual({ result: 'not needed' })
  })

  it('notice refuses a line the command did not clean', () => {
    const notify = vi.fn((): { result: NoticeResult } => ({ result: 'shown' }))
    const handler = noticeHandler(notify)
    for (const text of ['', '  x', 'a\nb', 'a'.repeat(121), 7]) {
      expect(handler.handle(notice({ text, engine: 'codex' }), gone), String(text)).toBe(REFUSED)
    }
    expect(handler.handle(notice({ engine: 'codex' }), gone)).toBe(REFUSED)
    expect(notify).not.toHaveBeenCalled()
  })

  it('notice refuses a caller it cannot read', () => {
    const notify = vi.fn((): { result: NoticeResult } => ({ result: 'shown' }))
    const handler = noticeHandler(notify)
    const bad: Record<string, unknown>[] = [
      { engine: 'gemini' }, { sessionId: 's-1' }, { engine: 'claude', sessionId: 'a b' },
      { engine: 'claude', sessionId: 'a'.repeat(129) }, { folder: '' }, { folder: 'a\u0007' }, { folder: 'x'.repeat(65) },
    ]
    for (const fields of bad) expect(handler.handle(notice({ text: 'Connect the VPN', ...fields }), gone), JSON.stringify(fields)).toBe(REFUSED)
    expect(notify).not.toHaveBeenCalled()
  })

  // Each past one check alone: clean, within 480 letters and 956 bytes, longer than the line and of its state, but for one.
  const cut = composeNotice('a'.repeat(300), 'keep it', 'waiting')
  it.each<[string, unknown]>([
    ['empty', ''],
    ['a number', 7],
    ['not clean', `${cut}\nb`],
    ['481 letters', `Waiting · ${'a'.repeat(471)}`],
    ['957 bytes', `Waiting · ${'€'.repeat(315)}a`],
    ['the line itself', cut],
    ['shorter than the line', cut.slice(0, -1)],
    ['of another state', `Proceeding · ${'a'.repeat(300)}`],
  ])('notice refuses a whole text the command would not send: %s', (_, full) => {
    const notify = vi.fn((): { result: NoticeResult } => ({ result: 'shown' }))
    expect(noticeHandler(notify).handle(notice({ text: cut, full, engine: 'claude', sessionId: 's-1' }), gone)).toBe(REFUSED)
    expect(notify).not.toHaveBeenCalled()
  })

  it('notice takes what harness device notify sends, from a folder whose name is cut before a space', () => {
    const asks: NoticeAsk[] = []
    const handler = noticeHandler((ask) => { asks.push(ask); return { result: 'shown' } })
    const caller = noticeCaller({}, `/p/${'a'.repeat(63)} b`)
    expect(handler.handle(notice({ text: 'Connect the VPN', ...caller }), gone)).toStrictEqual({ result: 'shown' })
    expect(asks).toStrictEqual([{ text: 'Connect the VPN', folder: 'a'.repeat(63) }])
  })

  it('every pair the command composes passes', () => {
    const asks: NoticeAsk[] = []
    const handler = noticeHandler((ask) => { asks.push(ask); return { result: 'shown' } })
    // For each state and suggestion one of these is a line cut by bytes alone, its one dropped letter the emoji: the line
    // then has as many letters as its whole text.
    const edges = Array.from({ length: 21 * 3 }, (_, i) => `${'€'.repeat(60 + Math.floor(i / 3))}${'a'.repeat(i % 3)}🙏`)
    const questions = [...[10, 119, 121, 300, 700].map((n) => 'a'.repeat(n)), ...[10, 80, 100, 400].map((n) => '€'.repeat(n)), ...edges]
    let sameLetters = 0
    for (const state of [undefined, 'waiting', 'proceeding'] as const) {
      for (const suggest of [undefined, 'keep it']) {
        for (const question of questions) {
          const text = composeNotice(question, suggest, state)
          const full = composeNotice(question, suggest, state, NOTICE_FULL)
          const ask = { text, ...(full !== text && { full }), engine: 'claude', sessionId: 's-1' }
          expect(handler.handle(notice(ask), gone), full).toStrictEqual({ result: 'shown' })
          expect(asks.at(-1)).toStrictEqual(ask)
          if (full !== text && [...full].length === [...text].length) sameLetters++
        }
      }
    }
    expect(sameLetters).toBeGreaterThan(0)
  })

  it('the notice handler is its two limits, its answer\'s time and handle; the longest notice fits', () => {
    const handler = noticeHandler(() => ({ result: 'shown' }))
    expect(Object.keys(handler).sort()).toEqual(['answerMs', 'handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: NOTICE_MAX_BYTES, perSecond: NOTICE_PER_SECOND, answerMs: NOTICE_ANSWER_MS })
    expect([NOTICE_MAX_BYTES, NOTICE_PER_SECOND]).toEqual([4096, 1])
    // Past a dial's take elsewhere, within the 5 s `harness device notify` waits.
    expect(NOTICE_ANSWER_MS).toBeGreaterThan(NOTICE_TAKE_MS)
    expect(NOTICE_ANSWER_MS).toBeLessThan(5_000)
    const longest = notice({ text: '🙏'.repeat(120), engine: 'claude', sessionId: 'a'.repeat(128), folder: '🙏'.repeat(64) })
    expect(handler.handle(longest, gone)).toStrictEqual({ result: 'shown' })
    expect(Buffer.byteLength(JSON.stringify(longest))).toBeLessThanOrEqual(NOTICE_MAX_BYTES)
  })

  it('the longest message fits', () => {
    // 956 quotes and backslashes: no 956 bytes of a whole text escape to more, though only 480 letters are one.
    const text = `${'€'.repeat(79)}ab`
    const full = '"\\'.repeat(478)
    expect([Buffer.byteLength(text), Buffer.byteLength(full)]).toEqual([239, 956])
    const longest = JSON.stringify(notice({ text, full, engine: 'claude', sessionId: 'a'.repeat(128), folder: '🙏'.repeat(64) }))
    expect(Buffer.byteLength(longest)).toBeLessThan(3 * 1024)
    expect(Buffer.byteLength(longest)).toBeLessThanOrEqual(NOTICE_MAX_BYTES)
  })

  describe.skipIf(process.platform === 'win32')('on a real listener', () => {
    it('a notice is answered with its result, and a second in the same second on that connection is 429', async () => {
      const { path } = await open({ notice: noticeHandler(() => ({ result: 'limited' })) }, { now: () => 0 })
      const sender = connection(path)
      const body = JSON.stringify({ type: 'notice', text: 'Connect the VPN' })
      expect(await sender.send(body)).toMatchObject({ status: 200, body: '{"result":"limited"}' })
      expect((await sender.send(body)).status).toBe(429)
    })
  })
})

describe('nudge', () => {
  const gone = new AbortController().signal
  const nudge = (fields: Record<string, unknown>): Record<string, unknown> => ({ type: 'nudge', ...fields })

  it('nudge refuses a message the hook did not send', () => {
    const decide = vi.fn((): NudgeAnswer => ({ nudge: true }))
    const handler = nudgeHandler(decide)
    const bad: Record<string, unknown>[] = [
      { sessionId: 's-1', ask: true }, { engine: 'cursor', sessionId: 's-1', ask: true }, { engine: 7, sessionId: 's-1', ask: true },
      { engine: 'claude', ask: true }, { engine: 'claude', sessionId: 'a/b', ask: true },
      { engine: 'claude', sessionId: 'a'.repeat(129), ask: true }, { engine: 'claude', sessionId: '', ask: true },
      { engine: 'claude', sessionId: 's-1' }, { engine: 'claude', sessionId: 's-1', ask: 'true' },
      { engine: 'claude', sessionId: 's-1', ask: 1 }, { engine: 'claude', sessionId: 's-1', ask: null },
      { engine: 'claude', sessionId: 's-1', ask: false, again: 'true' }, { engine: 'claude', sessionId: 's-1', ask: false, again: 1 },
      { engine: 'claude', sessionId: 's-1', ask: false, again: null },
    ]
    for (const fields of bad) expect(handler.handle(nudge(fields), gone), JSON.stringify(fields)).toBe(REFUSED)
    expect(decide).not.toHaveBeenCalled()
  })

  it('nudge hands on the four fields and answers what the devices say', () => {
    const asks: NudgeAsk[] = []
    let answer: NudgeAnswer = { nudge: true }
    const handler = nudgeHandler((ask) => { asks.push(ask); return answer })
    expect(handler.handle(nudge({ engine: 'codex', sessionId: 's-1', ask: true, again: false, extra: 1 }), gone)).toStrictEqual({ nudge: true })
    answer = { nudge: false }
    expect(handler.handle(nudge({ engine: 'codex', sessionId: 's-1', ask: false, again: true }), gone)).toStrictEqual({ nudge: false })
    expect(asks).toStrictEqual([
      { engine: 'codex', sessionId: 's-1', ask: true, again: false },
      { engine: 'codex', sessionId: 's-1', ask: false, again: true },
    ])
  })

  // A hook older than the reminder sends no `again`: handed on absent, the devices tell it from today's hook, which reads
  // the cards.
  it('nudge takes again, hands it on absent when absent, refuses a non-boolean, and answers cards when given', () => {
    const asks: NudgeAsk[] = []
    const cards = [{ id: 'a1b2c3d4', head: 'Waiting · Approve the deploy?' }, { id: '0f0f0f0f', head: 'Run the iOS smoke test' }]
    let answer: NudgeAnswer = { nudge: false, cards }
    const handler = nudgeHandler((ask) => { asks.push(ask); return answer })
    expect(handler.handle(nudge({ engine: 'claude', sessionId: 's-1', ask: false }), gone)).toStrictEqual({ nudge: false, cards })
    answer = { nudge: true, cards }
    expect(handler.handle(nudge({ engine: 'claude', sessionId: 's-1', ask: true, again: false }), gone)).toStrictEqual({ nudge: true, cards })
    expect(handler.handle(nudge({ engine: 'claude', sessionId: 's-1', ask: false, again: 'yes' }), gone)).toBe(REFUSED)
    expect(asks).toStrictEqual([
      { engine: 'claude', sessionId: 's-1', ask: false, again: undefined },
      { engine: 'claude', sessionId: 's-1', ask: true, again: false },
    ])
  })

  it('the nudge handler is its two limits and handle; the longest nudge fits', () => {
    const handler = nudgeHandler(() => ({ nudge: false }))
    expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: NUDGE_MAX_BYTES, perSecond: NUDGE_PER_SECOND })
    expect([NUDGE_MAX_BYTES, NUDGE_PER_SECOND]).toEqual([256, 1])
    const longest = nudge({ engine: 'claude', sessionId: 'a'.repeat(128), ask: false, again: false })
    expect(handler.handle(longest, gone)).toStrictEqual({ nudge: false })
    expect(Buffer.byteLength(JSON.stringify(longest))).toBeLessThanOrEqual(NUDGE_MAX_BYTES)
  })

  describe.skipIf(process.platform === 'win32')('on a real listener', () => {
    it('askDevices with a nudge gets the answer, its cards too', async () => {
      const dir = shortDir()
      const cards = [{ id: 'a1b2c3d4', head: 'Run the iOS smoke test' }]
      await open({ nudge: nudgeHandler(({ again }) => again ? { nudge: false } : { nudge: true, cards }) }, { path: devicesListenerPath(dir)! })
      expect(await askDevices(dir, { type: 'nudge', engine: 'claude', sessionId: 's-1', ask: true, again: false })).toStrictEqual({ nudge: true, cards })
      expect(await askDevices(dir, { type: 'nudge', engine: 'claude', sessionId: 's-1', ask: false, again: true })).toStrictEqual({ nudge: false })
    })
  })
})

describe('quota', () => {
  const gone = new AbortController().signal
  const quota = (fields: Record<string, unknown>): Record<string, unknown> => ({ type: 'quota', engine: 'claude', sessionId: 'S1', ...fields })

  it('quota hands on the engine, the session and the stop, and answers nothing', () => {
    const report = vi.fn()
    const handler = quotaHandler(report)
    expect(handler.handle(quota({ kind: 'model', limit: 'Opus', resets: 1797237900000 }), gone)).toBeUndefined()
    expect(handler.handle(quota({ engine: 'codex', sessionId: 's-2', kind: 'usage' }), gone)).toBeUndefined()
    expect(report.mock.calls).toStrictEqual([
      [{ engine: 'claude', sessionId: 'S1' }, { kind: 'model', limit: 'Opus', resets: 1797237900000 }],
      [{ engine: 'codex', sessionId: 's-2' }, { kind: 'usage' }],
    ])
  })

  // `monthly` is a kind since Task 1 took the monthly spend limit in: an unknown kind stands for it here.
  it.each<[string, Record<string, unknown>]>([
    ['engine gemini', { engine: 'gemini', kind: 'usage' }],
    ['no engine', { engine: undefined, kind: 'usage' }],
    ['a bad session id', { sessionId: 'a/b', kind: 'usage' }],
    ['a session id too long', { sessionId: 'a'.repeat(129), kind: 'usage' }],
    ['no session id', { sessionId: undefined, kind: 'usage' }],
    ['an unknown kind', { kind: 'daily' }],
    ['no kind', {}],
    ['limit on kind session', { kind: 'session', limit: 'Opus' }],
    ['limit a<b', { kind: 'model', limit: 'a<b' }],
    ['resets 1.5', { kind: 'weekly', resets: 1.5 }],
    ["resets '1'", { kind: 'weekly', resets: '1' }],
    ['an extra text key', { kind: 'usage', text: "You've hit your limit" }],
    ['an extra last_assistant_message key', { kind: 'usage', last_assistant_message: "You've hit your limit" }],
  ])('quota refuses %s', (_name, fields) => {
    const report = vi.fn()
    expect(quotaHandler(report).handle(quota(fields), gone)).toBe(REFUSED)
    expect(report).not.toHaveBeenCalled()
  })

  // The longest report the handler takes: a session id as long as NOTICE_SESSION allows, the longest model name and the
  // largest reset. At 256 bytes a 128-letter id with a 32-letter name and a 13-digit reset (258 bytes) was dropped.
  const LONGEST = quota({ sessionId: 'a'.repeat(128), kind: 'model', limit: 'A'.repeat(32), resets: Number.MAX_SAFE_INTEGER })

  it('its bounds: the longest report it takes fits', () => {
    const handler = quotaHandler(() => {})
    expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: QUOTA_MAX_BYTES, perSecond: QUOTA_PER_SECOND })
    expect([QUOTA_MAX_BYTES, QUOTA_PER_SECOND]).toEqual([512, 1])
    expect(handler.handle(LONGEST, gone)).toBeUndefined()
    expect(Buffer.byteLength(JSON.stringify(LONGEST))).toBeLessThanOrEqual(QUOTA_MAX_BYTES)
    expect(Buffer.byteLength(JSON.stringify(quota({ sessionId: 'a'.repeat(128), kind: 'model', limit: 'A'.repeat(32), resets: 1797237900000 })))).toBe(258)
  })

  describe.skipIf(process.platform === 'win32')('on a real listener', () => {
    it('askDevices with a quota report hands it on and is answered nothing', async () => {
      const dir = shortDir()
      const report = vi.fn()
      await open({ quota: quotaHandler(report) }, { path: devicesListenerPath(dir)! })
      await askDevices(dir, { type: 'quota', engine: 'claude', sessionId: 's-1', kind: 'weekly', resets: 1797522600000 })
      expect(report).toHaveBeenCalledExactlyOnceWith({ engine: 'claude', sessionId: 's-1' }, { kind: 'weekly', resets: 1797522600000 })
    })

    it('the longest report it takes is handed on whole', async () => {
      const dir = shortDir()
      const report = vi.fn()
      await open({ quota: quotaHandler(report) }, { path: devicesListenerPath(dir)! })
      await askDevices(dir, LONGEST as { type: 'quota' })
      expect(report).toHaveBeenCalledExactlyOnceWith({ engine: 'claude', sessionId: 'a'.repeat(128) },
        { kind: 'model', limit: 'A'.repeat(32), resets: Number.MAX_SAFE_INTEGER })
    })
  })
})

describe('noticeList and noticeDone', () => {
  const gone = new AbortController().signal
  const CARD: NoticeCard = { id: '3f9a1c2e', ageS: 90, kind: 'waiting', line: 'Waiting · Use Redis?' }
  const who = { engine: 'claude', sessionId: 's-1', folder: 'api' }

  it('noticeList hands on the caller alone and answers its cards', () => {
    const asked: NoticeWho[] = []
    const handler = noticeListHandler((caller) => { asked.push(caller); return [CARD] })
    expect(handler.handle({ type: 'noticeList', ...who, text: 'x', id: 'all' }, gone)).toStrictEqual({ cards: [CARD] })
    expect(handler.handle({ type: 'noticeList', engine: 'codex', sessionId: 't-2' }, gone)).toStrictEqual({ cards: [CARD] })
    expect(asked).toStrictEqual([who, { engine: 'codex', sessionId: 't-2' }])
  })

  it('noticeDone hands on the caller and the id alone and answers how many closed', () => {
    const asked: [NoticeWho, string][] = []
    const handler = noticeDoneHandler((caller, id) => { asked.push([caller, id]); return id === 'all' ? 3 : 1 })
    expect(handler.handle({ type: 'noticeDone', ...who, id: '3f9a1c2e', text: 'x' }, gone)).toStrictEqual({ closed: 1 })
    expect(handler.handle({ type: 'noticeDone', engine: 'codex', sessionId: 't-2', id: 'all' }, gone)).toStrictEqual({ closed: 3 })
    expect(asked).toStrictEqual([[who, '3f9a1c2e'], [{ engine: 'codex', sessionId: 't-2' }, 'all']])
  })

  it('both refuse a caller that names no agent or one they cannot read', () => {
    const list = vi.fn((): NoticeCard[] => [])
    const done = vi.fn(() => 0)
    const listing = noticeListHandler(list)
    const closing = noticeDoneHandler(done)
    // A command typed by hand outside an agent's session sends no engine and no session id: it names no agent's cards.
    const bad: Record<string, unknown>[] = [
      {}, { folder: 'api' }, { engine: 'claude' }, { sessionId: 's-1' }, { engine: 'gemini', sessionId: 's-1' },
      { engine: 'claude', sessionId: 'a b' }, { engine: 'claude', sessionId: 'a'.repeat(129) }, { engine: 'claude', sessionId: 7 },
      { engine: 'claude', sessionId: 's-1', folder: '' }, { engine: 'claude', sessionId: 's-1', folder: 'a\u0007' },
      { engine: 'claude', sessionId: 's-1', folder: 'x'.repeat(65) }, { engine: 'claude', sessionId: 's-1', folder: 7 },
    ]
    for (const fields of bad) {
      expect(listing.handle({ type: 'noticeList', ...fields }, gone), JSON.stringify(fields)).toBe(REFUSED)
      expect(closing.handle({ type: 'noticeDone', ...fields, id: 'all' }, gone), JSON.stringify(fields)).toBe(REFUSED)
    }
    expect(list).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
  })

  it('noticeDone refuses an id that is neither a card\'s nor all', () => {
    const done = vi.fn(() => 0)
    const handler = noticeDoneHandler(done)
    for (const id of [undefined, '', '3f9a1c2', '3f9a1c2e0', '3F9A1C2E', '3f9a1c2g', 'ALL', 7]) {
      expect(handler.handle({ type: 'noticeDone', ...who, id }, gone), String(id)).toBe(REFUSED)
    }
    expect(done).not.toHaveBeenCalled()
  })

  it('both take what harness device notify sends, from a folder whose name is cut before a space', () => {
    const asked: NoticeWho[] = []
    const caller = noticeCaller({ CODEX_THREAD_ID: 't-2' }, `/p/${'a'.repeat(63)} b`)
    noticeListHandler((each) => { asked.push(each); return [] }).handle({ type: 'noticeList', ...caller }, gone)
    noticeDoneHandler((each) => { asked.push(each); return 0 }).handle({ type: 'noticeDone', ...caller, id: 'all' }, gone)
    const expected = { engine: 'codex', sessionId: 't-2', folder: 'a'.repeat(63) }
    expect(asked).toStrictEqual([expected, expected])
  })

  it('the handlers are their two limits and handle; the longest message fits', () => {
    const listing = noticeListHandler(() => [])
    const closing = noticeDoneHandler(() => 0)
    for (const handler of [listing, closing]) {
      expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
      expect(handler).toMatchObject({ maxBytes: NOTICE_CARDS_MAX_BYTES, perSecond: NOTICE_CARDS_PER_SECOND })
    }
    expect([NOTICE_CARDS_MAX_BYTES, NOTICE_CARDS_PER_SECOND]).toEqual([1024, 1])
    const longest = { type: 'noticeDone', engine: 'claude', sessionId: 'a'.repeat(128), folder: '🙏'.repeat(64), id: '3f9a1c2e' }
    expect(closing.handle(longest, gone)).toStrictEqual({ closed: 0 })
    expect(Buffer.byteLength(JSON.stringify(longest))).toBeLessThanOrEqual(NOTICE_CARDS_MAX_BYTES)
  })

  describe.skipIf(process.platform === 'win32')('on a real listener', () => {
    it('askDevices gets the cards of noticeList and the count of noticeDone', async () => {
      const dir = shortDir()
      const handlers = { noticeList: noticeListHandler(() => []), noticeDone: noticeDoneHandler(() => 0) }
      const { lines } = await open(handlers, { path: devicesListenerPath(dir)! })
      expect(await askDevices(dir, { type: 'noticeList', ...who })).toStrictEqual({ cards: [] })
      expect(await askDevices(dir, { type: 'noticeDone', ...who, id: 'all' })).toStrictEqual({ closed: 0 })
      expect(lines).toEqual(['[devices] listener open'])
    })
  })
})

describe('notify', () => {
  const gone = new AbortController().signal

  it('notify hands a mode on and answers what set answers', () => {
    const modes: NotifyMode[] = []
    const saved = notifyHandler((mode) => { modes.push(mode); return { mode } })
    expect(saved.handle({ type: 'notify', mode: 'you' }, gone)).toStrictEqual({ mode: 'you' })
    const failed = notifyHandler(() => ({ error: 'WRITE_FAILED' }))
    expect(failed.handle({ type: 'notify', mode: 'full' }, gone)).toStrictEqual({ error: 'WRITE_FAILED' })
    expect(modes).toEqual(['you'])
  })

  it('notify refuses any other body', () => {
    const set = vi.fn((mode: NotifyMode) => ({ mode }))
    const handler = notifyHandler(set)
    for (const mode of ['loud', true]) expect(handler.handle({ type: 'notify', mode }, gone), String(mode)).toBe(REFUSED)
    expect(handler.handle({ type: 'notify' }, gone)).toBe(REFUSED)
    expect(set).not.toHaveBeenCalled()
  })

  it('the notify handler is its two limits and handle', () => {
    const handler = notifyHandler((mode) => ({ mode }))
    expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: NOTIFY_MAX_BYTES, perSecond: NOTIFY_PER_SECOND })
    expect([NOTIFY_MAX_BYTES, NOTIFY_PER_SECOND]).toEqual([64, 2])
    expect(Buffer.byteLength('{"type":"notify","mode":"full"}')).toBeLessThanOrEqual(NOTIFY_MAX_BYTES)
  })
})

describe('limits', () => {
  const gone = new AbortController().signal

  it('takes its bare message and calls back once, answering nothing; with anything more it is refused', () => {
    const changed = vi.fn(), handler = limitsHandler(changed)
    expect(handler.handle({ type: 'limits', agentId: 'one' }, gone)).toBe(REFUSED)
    expect(changed).not.toHaveBeenCalled()
    expect(handler.handle({ type: 'limits' }, gone)).toBeUndefined()
    expect(changed).toHaveBeenCalledOnce()
    expect([handler.maxBytes, handler.perSecond]).toEqual([LIMITS_MAX_BYTES, LIMITS_PER_SECOND])
  })
})

describe('unlock', () => {
  const gone = new AbortController().signal

  it('unlock takes its bare message and calls back once, answering nothing', () => {
    const unlock = vi.fn()
    expect(unlockHandler(unlock).handle({ type: 'unlock' }, gone)).toBeUndefined()
    expect(unlock).toHaveBeenCalledOnce()
  })

  it.each<[string, Record<string, unknown>]>([
    ['an extra field', { at: 1 }],
    ['a person\'s name', { user: 'someone' }],
    ['an empty extra field', { reason: '' }],
  ])('unlock refuses %s', (_name, fields) => {
    const unlock = vi.fn()
    expect(unlockHandler(unlock).handle({ type: 'unlock', ...fields }, gone)).toBe(REFUSED)
    expect(unlock).not.toHaveBeenCalled()
  })

  it('the unlock handler is its two limits and handle, and its message fits', () => {
    const handler = unlockHandler(() => {})
    expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: UNLOCK_MAX_BYTES, perSecond: UNLOCK_PER_SECOND })
    expect([UNLOCK_MAX_BYTES, UNLOCK_PER_SECOND]).toEqual([32, 1])
    expect(Buffer.byteLength('{"type":"unlock"}')).toBe(17)
  })

  describe.skipIf(process.platform === 'win32')('on a real listener', () => {
    it('an unlock is handed on and answered nothing; an extra field, another type and an oversize body are dropped', async () => {
      const unlock = vi.fn()
      const { path } = await open({ unlock: unlockHandler(unlock) }, { now: () => 0 })
      const { send } = connection(path)
      expect((await send('{"type":"unlock"}')).status).toBe(204)
      expect(unlock).toHaveBeenCalledOnce()
      // A second on its connection inside the second is over its rate; one on a connection of its own is taken.
      expect((await send('{"type":"unlock"}')).status).toBe(429)
      expect(await once(path, '{"type":"unlock"}')).toBe(204)
      expect(unlock).toHaveBeenCalledTimes(2)
      const other = connection(path)
      expect((await other.send('{"type":"unlock","at":1}')).status).toBe(400)
      expect((await connection(path).send('{"type":"Unlock"}')).status).toBe(404)
      expect((await connection(path).send('{"type":7}')).status).toBe(400)
      const oversize = JSON.stringify({ type: 'unlock', pad: 'x'.repeat(UNLOCK_MAX_BYTES) })
      expect((await connection(path).send(oversize)).status).toBe(413)
      expect(unlock).toHaveBeenCalledTimes(2)
    })
  })
})

describe('lock', () => {
  const gone = new AbortController().signal

  it('lock takes its bare message and calls back once, answering nothing', () => {
    const lock = vi.fn()
    expect(lockHandler(lock).handle({ type: 'lock' }, gone)).toBeUndefined()
    expect(lock).toHaveBeenCalledOnce()
  })

  it.each<[string, Record<string, unknown>]>([
    ['an extra field', { at: 1 }],
    ['a person\'s name', { user: 'someone' }],
    ['an empty extra field', { reason: '' }],
  ])('lock refuses %s', (_name, fields) => {
    const lock = vi.fn()
    expect(lockHandler(lock).handle({ type: 'lock', ...fields }, gone)).toBe(REFUSED)
    expect(lock).not.toHaveBeenCalled()
  })

  it('the lock handler is its two limits and handle, the unlock\'s, and its message fits', () => {
    const handler = lockHandler(() => {})
    expect(Object.keys(handler).sort()).toEqual(['handle', 'maxBytes', 'perSecond'])
    expect(handler).toMatchObject({ maxBytes: LOCK_MAX_BYTES, perSecond: LOCK_PER_SECOND })
    expect([LOCK_MAX_BYTES, LOCK_PER_SECOND]).toEqual([UNLOCK_MAX_BYTES, UNLOCK_PER_SECOND])
    expect(Buffer.byteLength('{"type":"lock"}')).toBe(15)
  })

  describe.skipIf(process.platform === 'win32')('on a real listener', () => {
    it('a lock is handed on and answered nothing; an extra field, another type and an oversize body are dropped', async () => {
      const lock = vi.fn()
      const { path } = await open({ lock: lockHandler(lock) }, { now: () => 0 })
      const { send } = connection(path)
      expect((await send('{"type":"lock"}')).status).toBe(204)
      expect(lock).toHaveBeenCalledOnce()
      // A second on its connection inside the second is over its rate; one on a connection of its own is taken.
      expect((await send('{"type":"lock"}')).status).toBe(429)
      expect(await once(path, '{"type":"lock"}')).toBe(204)
      expect(lock).toHaveBeenCalledTimes(2)
      expect((await connection(path).send('{"type":"lock","at":1}')).status).toBe(400)
      expect((await connection(path).send('{"type":"Lock"}')).status).toBe(404)
      expect((await connection(path).send('{"type":7}')).status).toBe(400)
      const oversize = JSON.stringify({ type: 'lock', pad: 'x'.repeat(LOCK_MAX_BYTES) })
      expect((await connection(path).send(oversize)).status).toBe(413)
      expect(lock).toHaveBeenCalledTimes(2)
    })
  })
})
