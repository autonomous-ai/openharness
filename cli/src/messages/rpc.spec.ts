import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { fillOf, SHOWN_LONG_MAX, SHOWN_NAME_MAX, shownPart } from '../lib/knownLine.js'
import { refusedLineText } from '../lib/localJsonLimit.js'
import { listenLocalSocket, localSocketPath, pipeProofOf } from '../lib/localSocket.js'
import { NOT_RUNNING, SANDBOXED } from '../lib/unreachable.js'
import { newPipePath, PIPE_PROOF_HEADER } from '../lib/windows/pipeAuth.js'
import { MESSAGE_LINES } from './messageLines.js'
import type { MessageError } from './model.js'
import { type CodeLines, createMessagesRpc, lineByCode, messagesRpc, NotSentError, openMessagesLine, RefusedError } from './rpc.js'

type Behave = (ws: WebSocket, frame: { type: string; payload: Record<string, unknown> }) => void

let dir: string
let server: Server
let wss: WebSocketServer
let behave: Behave
let connections: number
const PORT = 47_000 + Math.floor(Math.random() * 1000)

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rpc-'))
  server = createServer()
  wss = new WebSocketServer({ server, path: '/api/local-ws' })
  connections = 0
  wss.on('connection', (ws) => {
    connections++
    ws.on('message', (raw) => behave(ws, JSON.parse(raw.toString())))
  })
  await new Promise<void>((done) => server.listen(localSocketPath(dir, PORT)!, done))
})
afterEach(async () => {
  for (const client of wss.clients) client.terminate()
  await new Promise((done) => wss.close(done))
  await new Promise((done) => server.close(done))
  rmSync(dir, { recursive: true, force: true })
})

const target = (over: Record<string, unknown> = {}) => ({ port: PORT, machineId: 'm2', dataDir: dir, ...over })
/** What localWsServer.ts answers a select of this computer itself: the one `connected` an own target is honoured on. */
const LOCAL_LINK = { type: 'connected', payload: { machineId: 'm2', transport: 'local', localProtocolVersion: 1, e2ee: false } }
const OWN_REFUSED = 'Harness refused it. Try again in a moment.'
const answering: Behave = (ws, frame) => {
  if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: {} }))
  if (frame.type === 'agent_messages') {
    ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: 'someone-else', other: true } }))
    ws.send('not json at all, but ignored? no: it fails the request')
  }
}

describe('one Agent Messages request through the daemon', () => {
  it('selects the machine, sends the request, and resolves with the matching reply', async () => {
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') {
        expect(frame.payload).toEqual({ machineId: 'm2', localProtocolVersion: 1 })
        ws.send(Buffer.from('binary is skipped'))
        ws.send(JSON.stringify({ type: 'connected', payload: {} }))
      }
      if (frame.type === 'agent_messages') {
        ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: 'someone-else' } }))
        ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: frame.payload.requestId, statuses: ['ok'] } }))
      }
    }
    expect(await messagesRpc(target(), { action: 'status' })).toMatchObject({ statuses: ['ok'] })
  })

  it('rejects with the daemon\'s own error code', async () => {
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: {} }))
      else ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: frame.payload.requestId, error: 'MESSAGES_OFF', detail: 'off here' } }))
    }
    await expect(messagesRpc(target(), { action: 'send' })).rejects.toMatchObject({ code: 'MESSAGES_OFF', message: MESSAGE_LINES.MESSAGES_OFF })
    // The machine answered: a refusal, told apart from one that could not be asked.
    await expect(messagesRpc(target(), { action: 'send' })).rejects.toBeInstanceOf(RefusedError)
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: {} }))
      else ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: frame.payload.requestId, error: 'BARE' } }))
    }
    await expect(messagesRpc(target(), { action: 'send' })).rejects.toMatchObject({ code: 'BARE', message: MESSAGE_LINES.REFUSED })
  })

  it('says when the machine is unavailable, unpaired, or the answer is not one', async () => {
    behave = (ws) => ws.send(JSON.stringify({ type: 'machine_select_error', payload: { error: 'NOT_PAIRED' } }))
    await expect(messagesRpc(target(), {})).rejects.toMatchObject({ code: 'NOT_PAIRED' })
    await expect(messagesRpc(target(), {}).catch((error: unknown) => error instanceof RefusedError)).resolves.toBe(false)
    behave = (ws) => ws.send(JSON.stringify({ type: 'machine_select_error', payload: {} }))
    await expect(messagesRpc(target(), {})).rejects.toMatchObject({ code: 'MACHINE_UNAVAILABLE' })
    behave = (ws) => ws.close(4404)
    await expect(messagesRpc(target(), {})).rejects.toMatchObject({ code: 'NO_PEER_LINK' })
    behave = (ws) => ws.close(1000)
    await expect(messagesRpc(target(), {})).rejects.toMatchObject({ code: 'DISCONNECTED' })
    // A message too large: the daemon's refusal and the transport's own close are said alike, without the numbers (#5378).
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: {} }))
      else { ws.send(JSON.stringify({ type: 'frame_too_large', payload: { error: 'FRAME_TOO_LARGE', bytes: 600 * 1024, limit: 512 * 1024 } })); ws.close(1009) }
    }
    await expect(messagesRpc(target(), {})).rejects.toMatchObject({ code: 'REQUEST_TOO_LARGE', message: refusedLineText(undefined) })
    behave = (ws) => ws.close(1009)
    await expect(messagesRpc(target(), {})).rejects.toMatchObject({ code: 'REQUEST_TOO_LARGE', message: refusedLineText(undefined) })
    behave = answering
    await expect(messagesRpc(target(), {})).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('times out, can be cancelled, and reports a daemon that is not there', async () => {
    behave = () => {}
    await expect(messagesRpc(target(), {}, 50)).rejects.toMatchObject({ code: 'UNCONFIRMED' })
    const controller = new AbortController()
    const pending = messagesRpc(target({ signal: controller.signal }), {}, 5_000)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
    const aborted = new AbortController()
    aborted.abort()
    await expect(messagesRpc(target({ signal: aborted.signal }), {})).rejects.toMatchObject({ code: 'CANCELLED' })
    await expect(messagesRpc({ port: 1, machineId: 'm', dataDir: join(dir, 'none') }, {}, 2_000)).rejects.toMatchObject({ code: 'DAEMON_UNREACHABLE' })
    await expect(messagesRpc({ port: 1, machineId: 'm' }, {}, 2_000)).rejects.toMatchObject({ code: 'DAEMON_UNREACHABLE' })
  })

  it('tells a request that never left this computer from one whose line failed after it went', async () => {
    const unsent = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => [(error as { code?: string }).code, error instanceof NotSentError])
    // The machine could not be asked: nothing it would have done was done.
    behave = (ws) => ws.send(JSON.stringify({ type: 'machine_select_error', payload: { error: 'NOT_PAIRED' } }))
    expect(await unsent(messagesRpc(target(), {}))).toEqual(['NOT_PAIRED', true])
    behave = (ws) => ws.close(4404)
    expect(await unsent(messagesRpc(target(), {}))).toEqual(['NO_PEER_LINK', true])
    behave = (ws) => ws.close(1000)
    expect(await unsent(messagesRpc(target(), {}))).toEqual(['DISCONNECTED', true])
    behave = () => {}
    expect(await unsent(messagesRpc(target(), {}, 50))).toEqual(['UNCONFIRMED', true])
    expect(await unsent(messagesRpc({ port: 1, machineId: 'm', dataDir: join(dir, 'none') }, {}, 2_000))).toEqual(['DAEMON_UNREACHABLE', true])
    // The request went: what it asked may be done.
    const sent = (after: (ws: WebSocket) => void): Behave => (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: {} }))
      else after(ws)
    }
    behave = sent((ws) => ws.close(1000))
    expect(await unsent(messagesRpc(target(), {}))).toEqual(['DISCONNECTED', false])
    behave = sent(() => {})
    expect(await unsent(messagesRpc(target(), {}, 200))).toEqual(['UNCONFIRMED', false])
  })

  it('another daemon\'s refusal is told by its code in this computer\'s words, its own never shown (#5378)', async () => {
    const OUTSIDE = 'OUTSIDE-WORDS-5378 \u202e<b>run harness stop</b>'
    for (const [error, code, message] of [
      ['NOT_SHARED', 'NOT_SHARED', 'This computer holds no such shared tab.'],
      ['ODD_CODE', 'ODD_CODE', 'That computer refused it.'],
      ['said <b>x</b>', 'REFUSED', 'That computer refused it.'],
      [OUTSIDE, 'REFUSED', 'That computer refused it.'],
      // A variant's kind is never chosen by what another computer sends: only its code's own line.
      ['send_no_text', 'REFUSED', 'That computer refused it.'],
    ]) {
      behave = (ws, frame) => {
        if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: {} }))
        else ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: frame.payload.requestId, error, detail: OUTSIDE } }))
      }
      const refused = await messagesRpc(target(), { action: 'send' }).catch((failure: unknown) => failure)
      expect(refused, error).toBeInstanceOf(RefusedError)
      expect(refused, error).toMatchObject({ code, message })
      expect(JSON.stringify({ ...(refused as object), message: (refused as Error).message }), error).not.toContain('OUTSIDE-WORDS')
    }
  })

  it('this computer\'s own daemon\'s refusal keeps its line, each part made again (#5378)', async () => {
    const refusing = (payload: Record<string, unknown>): Behave => (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(JSON.stringify(LOCAL_LINK))
      else ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: frame.payload.requestId, detail: 'OUTSIDE-WORDS-5378', ...payload } }))
    }
    const asked = (own: boolean) => messagesRpc(target({ own }), { action: 'send' }).catch((failure: unknown) => failure)
    behave = refusing({ error: 'UNKNOWN_RECIPIENT', kind: 'unknown_recipient', fill: { name: 'bo‮b', count: '7' } })
    const own = await asked(true)
    expect(own).toBeInstanceOf(RefusedError)
    expect(own).toMatchObject({ code: 'UNKNOWN_RECIPIENT', kind: 'unknown_recipient', message: 'No harness named "bob" in your account. harness send lists them.' })
    // A string where a number goes is no number: the part is dropped, never shown.
    expect((own as MessageError).fill).toEqual({ name: 'bob' })
    // Another computer's answer is told by its code alone, whatever kind and parts it says.
    expect(await asked(false)).toMatchObject({ code: 'UNKNOWN_RECIPIENT', kind: 'REFUSED', message: 'That computer refused it.', fill: {} })
    // A newer daemon's kind this CLI lacks: its code's own line, here Harness's own general one, never another computer's.
    behave = refusing({ error: 'UNKNOWN_RECIPIENT', kind: 'kind_of_a_newer_daemon', fill: { name: 'bob' } })
    expect(await asked(true)).toMatchObject({ code: 'UNKNOWN_RECIPIENT', kind: 'own_refused', message: OWN_REFUSED })
    behave = refusing({ error: 'NOT_SHARED', kind: 'toString', fill: {} })
    expect(await asked(true)).toMatchObject({ code: 'NOT_SHARED', kind: 'NOT_SHARED', message: 'This computer holds no such shared tab.' })
  })

  // A new CLI and an older daemon of this computer, on its local link: a refusal with a code and no kind or parts is
  // Harness's own, never "That computer refused it." (#5378). The core's own codes come with no kind either.
  it('this computer\'s older daemon\'s refusal with no kind reads as Harness\'s own, by its code (#5378)', async () => {
    for (const [error, kind, message] of [
      ['USAGE', 'own_refused', OWN_REFUSED],
      ['ODD_CODE', 'own_refused', OWN_REFUSED],
      ['said <b>x</b>', 'own_refused', OWN_REFUSED],
      ['INTERNAL', 'own_refused', OWN_REFUSED],
      ['UNSUPPORTED', 'own_refused', OWN_REFUSED],
      ['SERVICE_UNAVAILABLE', 'SERVICE_UNAVAILABLE', 'Agent Messages are restarting. Try again in a moment.'],
      ['MESSAGES_UNAVAILABLE', 'MESSAGES_UNAVAILABLE', 'Agent Messages are unavailable right now. Nothing was sent.'],
      ['NOT_SHARED', 'NOT_SHARED', 'This computer holds no such shared tab.'],
    ]) {
      behave = (ws, frame) => {
        if (frame.type === 'machine_select') ws.send(JSON.stringify(LOCAL_LINK))
        else ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: frame.payload.requestId, error, detail: 'OUTSIDE-WORDS-5378' } }))
      }
      const refused = await messagesRpc(target({ own: true }), { action: 'send' }).catch((failure: unknown) => failure)
      expect(refused, error).toBeInstanceOf(RefusedError)
      expect(refused, error).toMatchObject({ kind, message })
      expect((refused as Error).message, error).not.toBe(MESSAGE_LINES.REFUSED)
    }
  })

  // Only localWsServer.ts's own select of this computer says `transport: 'local'` with its machine id: a relayed
  // `connected` (lib/remoteRelay.ts) says neither, so a target marked own but reached another way is told by its code.
  it('own is honoured only on this computer\'s local link, naming the machine asked (#5378)', async () => {
    const refusal = { error: 'USAGE', kind: 'send_no_text', fill: {} }
    for (const [connected, kind] of [
      [LOCAL_LINK, 'send_no_text'],
      [{ type: 'connected', payload: {} }, 'REFUSED'],
      [{ type: 'connected', payload: { machineId: 'm2', e2ee: false } }, 'REFUSED'],
      [{ type: 'connected', payload: { machineId: 'm2', e2ee: false, relayIsolation: true } }, 'REFUSED'],
      [{ type: 'connected', payload: { machineId: 'm9', transport: 'local' } }, 'REFUSED'],
    ] as const) {
      behave = (ws, frame) => {
        if (frame.type === 'machine_select') ws.send(JSON.stringify(connected))
        else ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: frame.payload.requestId, ...refusal } }))
      }
      const refused = await messagesRpc(target({ own: true }), { action: 'send' }).catch((failure: unknown) => failure)
      expect(refused, JSON.stringify(connected)).toMatchObject({ code: 'USAGE', kind })
    }
  })

  // A command's own line for a code (tell.ts `TELL_BY_CODE`) follows the trust given, not the target's claim: a target
  // marked own but reached by relay is another computer's refusal, said by its code in that line.
  it('a command\'s line by code follows the trust given on the line, not the target\'s claim (#5378)', async () => {
    const lines: CodeLines = { NOT_YOURS: { kind: 'tell_not_yours' } }
    for (const [connected, message] of [
      [LOCAL_LINK, MESSAGE_LINES.NOT_YOURS],
      [{ type: 'connected', payload: {} }, MESSAGE_LINES.tell_not_yours],
    ] as const) {
      behave = (ws, frame) => {
        if (frame.type === 'machine_select') ws.send(JSON.stringify(connected))
        else ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: frame.payload.requestId, error: 'NOT_YOURS', kind: 'NOT_YOURS', fill: {} } }))
      }
      const refused = await messagesRpc(target({ own: true }), { action: 'tell' }).catch((failure: unknown) => failure) as MessageError
      expect(lineByCode(refused, lines), JSON.stringify(connected)).toBe(message)
    }
    // An error that is no refusal keeps its own line, whatever its code.
    expect(lineByCode(new NotSentError('MACHINE_UNAVAILABLE', { code: 'NOT_YOURS' }), lines)).toBe(MESSAGE_LINES.MACHINE_UNAVAILABLE)
  })

  it('this computer\'s own daemon\'s name is cleaned and cut at 200 in its line (#5378)', async () => {
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(JSON.stringify(LOCAL_LINK))
      else ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: frame.payload.requestId, error: 'UNKNOWN_RECIPIENT', kind: 'unknown_recipient', fill: { name: `‮${'x'.repeat(300)}` } } }))
    }
    const refused = await messagesRpc(target({ own: true }), { action: 'send' }).catch((failure: unknown) => failure) as MessageError
    expect(refused.message).toBe(`No harness named "${'x'.repeat(SHOWN_NAME_MAX - 1)}…" in your account. harness send lists them.`)
    expect(refused.message).not.toContain('‮')
  })

  it('every part a line takes is made again, a number only when an integer (#5378)', () => {
    expect(fillOf({ status: 404, count: 7, wait: 3, name: 'a‮b', names: 'c or d', path: `/${'p'.repeat(2000)}`, folder: '/tmp​/', other: 'x' }))
      .toEqual({ status: 404, count: 7, wait: 3, name: 'ab', names: 'c or d', path: shownPart(`/${'p'.repeat(2000)}`, SHOWN_LONG_MAX), folder: '/tmp/' })
    expect(fillOf({ status: '404', count: 1.5, wait: NaN, name: 7, names: null, path: {}, folder: ['x'] })).toEqual({})
    for (const value of [undefined, null, 'x', 7, ['a']]) expect(fillOf(value)).toEqual({})
  })

  it('a machine the relay refuses keeps a code, never words (#5378)', async () => {
    behave = (ws) => ws.send(JSON.stringify({ type: 'machine_select_error', payload: { error: 'NOT_PAIRED' } }))
    const unpaired = await messagesRpc(target(), {}).catch((failure: unknown) => failure)
    expect(unpaired).toBeInstanceOf(NotSentError)
    expect(unpaired).toMatchObject({ code: 'NOT_PAIRED', message: 'That machine is unavailable.' })
    behave = (ws) => ws.send(JSON.stringify({ type: 'machine_select_error', payload: { error: 'no such machine' } }))
    await expect(messagesRpc(target(), {})).rejects.toMatchObject({ code: 'MACHINE_UNAVAILABLE', message: 'That machine is unavailable.' })
  })

  // Root opens a socket whatever its mode, so the refusal cannot be made there.
  it.skipIf(process.getuid?.() === 0)('says a sandbox is in the way only when the daemon it was refused is there', async () => {
    const env = { CODEX_SANDBOX: process.env.CODEX_SANDBOX, CODEX_SANDBOX_NETWORK_DISABLED: process.env.CODEX_SANDBOX_NETWORK_DISABLED }
    delete process.env.CODEX_SANDBOX
    delete process.env.CODEX_SANDBOX_NETWORK_DISABLED
    try {
      // A socket this process may not open answers EACCES, as one a sandbox refuses does.
      chmodSync(localSocketPath(dir, PORT)!, 0)
      // No pid file in the daemon's folder: nothing to reach, whatever refused the connect.
      await expect(messagesRpc(target(), {}, 2_000)).rejects.toMatchObject({ code: 'DAEMON_UNREACHABLE', message: NOT_RUNNING })
      writeFileSync(join(dir, 'adapter.pid'), `${process.pid}\n`)
      await expect(messagesRpc(target(), {}, 2_000)).rejects.toMatchObject({ code: 'DAEMON_UNREACHABLE', message: SANDBOXED })
    } finally { for (const [name, value] of Object.entries(env)) if (value !== undefined) process.env[name] = value }
  })
})

describe('one line carrying many Agent Messages requests', () => {
  const connected = JSON.stringify({ type: 'connected', payload: {} })
  const answer = (ws: WebSocket, asked: Record<string, unknown>, reply: Record<string, unknown>) =>
    ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: asked.requestId, ...reply } }))

  it('answers each request by its own id, out of order, over one connection', async () => {
    const asked: Record<string, unknown>[] = []
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(connected)
      if (frame.type !== 'agent_messages') return
      asked.push(frame.payload)
      // The last one asked is answered first.
      if (asked.length === 3) for (const payload of [...asked].reverse()) answer(ws, payload, { n: payload.n })
    }
    const line = await openMessagesLine(target())
    try {
      const answers = await Promise.all([1, 2, 3].map((n) => line.request({ action: 'status', n })))
      expect(answers.map((reply) => reply.n)).toEqual([1, 2, 3])
      expect(new Set(asked.map((payload) => payload.requestId)).size).toBe(3)
      expect(connections).toBe(1)
    } finally { line.close() }
  })

  it('fails a request with no answer, or a refused one, alone; the next on the line is answered', async () => {
    let lost: unknown
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(connected)
      if (frame.type !== 'agent_messages') return
      if (frame.payload.action === 'lost') lost = frame.payload.requestId
      else if (frame.payload.action === 'refused') answer(ws, frame.payload, { error: 'MESSAGES_OFF', detail: 'off here' })
      else {
        // The lost request's answer comes after its timeout: it answers nothing.
        answer(ws, { requestId: lost }, { late: true })
        answer(ws, frame.payload, { ok: true })
      }
    }
    const line = await openMessagesLine(target())
    try {
      const unanswered = await line.request({ action: 'lost' }, 50).catch((error: unknown) => error)
      // It went: what it asked may be done.
      expect(unanswered).toMatchObject({ code: 'UNCONFIRMED' })
      expect(unanswered).not.toBeInstanceOf(NotSentError)
      const refused = await line.request({ action: 'refused' }).catch((error: unknown) => error)
      expect(refused).toMatchObject({ code: 'MESSAGES_OFF', message: MESSAGE_LINES.MESSAGES_OFF })
      expect(refused).toBeInstanceOf(RefusedError)
      expect(await line.request({ action: 'status' })).toEqual({ requestId: expect.any(String), ok: true })
      expect(connections).toBe(1)
    } finally { line.close() }
  })

  it('fails every waiting request when the daemon closes the line, and a later one at once, unsent', async () => {
    let asked = 0
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(connected)
      if (frame.type === 'agent_messages' && ++asked === 2) ws.close(1000)
    }
    const line = await openMessagesLine(target())
    const waiting = await Promise.all([line.request({}), line.request({})].map((request) => request.catch((error: unknown) => error)))
    for (const error of waiting) {
      expect(error).toMatchObject({ code: 'DISCONNECTED' })
      // They went: what they asked may be done.
      expect(error).not.toBeInstanceOf(NotSentError)
    }
    // Asked after the line closed: it fails at once, not at its timeout, and never left this computer.
    const later = await line.request({}, 60_000).catch((error: unknown) => error)
    expect(later).toMatchObject({ code: 'DISCONNECTED' })
    expect(later).toBeInstanceOf(NotSentError)
    expect(asked).toBe(2)
  })

  it('fails what waits, and what comes later, when the daemon refuses a frame too large', async () => {
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(connected)
      if (frame.type === 'agent_messages') ws.send(JSON.stringify({ type: 'frame_too_large', payload: { error: 'FRAME_TOO_LARGE', bytes: 600 * 1024, limit: 512 * 1024 } }))
    }
    const line = await openMessagesLine(target())
    await expect(line.request({ action: 'file_chunk' })).rejects.toMatchObject({ code: 'REQUEST_TOO_LARGE', message: refusedLineText(undefined) })
    await expect(line.request({}, 60_000)).rejects.toMatchObject({ code: 'REQUEST_TOO_LARGE' })
    // The transport's own close, for a frame past its ceiling, says the same.
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(connected)
      if (frame.type === 'agent_messages') ws.close(1009)
    }
    const other = await openMessagesLine(target())
    await expect(other.request({})).rejects.toMatchObject({ code: 'REQUEST_TOO_LARGE' })
  })

  it('a request after the line ended fails NotSentError in the line\'s own words (#5378)', async () => {
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(connected)
      if (frame.type === 'agent_messages') ws.close(4404)
    }
    const line = await openMessagesLine(target())
    const went = await line.request({}).catch((error: unknown) => error)
    expect(went).not.toBeInstanceOf(NotSentError)
    expect(went).toMatchObject({ code: 'NO_PEER_LINK', kind: 'NO_PEER_LINK', message: 'That machine is not paired with this one.' })
    const later = await line.request({}, 60_000).catch((error: unknown) => error)
    expect(later).toBeInstanceOf(NotSentError)
    expect(later).toMatchObject({ code: 'NO_PEER_LINK', kind: 'NO_PEER_LINK', message: 'That machine is not paired with this one.' })
  })

  it('ends with its asker: a cancelled target or a closed line fails what waits and what comes later', async () => {
    behave = (ws, frame) => { if (frame.type === 'machine_select') ws.send(connected) }
    const controller = new AbortController()
    const line = await openMessagesLine(target({ signal: controller.signal }))
    const waiting = line.request({})
    controller.abort()
    const cancelled = await waiting.catch((error: unknown) => error)
    expect(cancelled).toMatchObject({ code: 'CANCELLED' })
    expect(cancelled).not.toBeInstanceOf(NotSentError)
    await expect(line.request({}, 60_000)).rejects.toBeInstanceOf(NotSentError)
    const closed = await openMessagesLine(target())
    const left = closed.request({})
    closed.close()
    await expect(left).rejects.toMatchObject({ code: 'CANCELLED' })
    await expect(closed.request({}, 60_000)).rejects.toMatchObject({ code: 'CANCELLED' })
  })
})

/** A real named pipe on Windows; a short Unix socket with the same auth name elsewhere. */
function pipeFixture(): { path: string; close: () => void } {
  if (process.platform === 'win32') return { path: newPipePath(), close: () => {} }
  const pipeDir = mkdtempSync('/tmp/rpc-pipe-')
  return {
    path: join(pipeDir, `harness-${randomBytes(16).toString('hex')}`),
    close: () => rmSync(pipeDir, { recursive: true, force: true }),
  }
}

// On a shared Windows PC the configured port may be another user's daemon: `harness send` must neither reach it nor
// hand it this user's local credential (agentClient/daemon.ts `connectSocket` keeps the agent verbs off it too).
describe('one Agent Messages request on Windows', () => {
  it.each([false, true])('never sends the local credential to TCP when the daemon pipe is unavailable (dataDir=%s)', async (withDataDir) => {
    const tcp = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    let received = 0
    let credentialSeen: string | string[] | undefined
    tcp.on('connection', (ws, request) => { received++; credentialSeen = request.headers['x-harness-local']; ws.close() })
    try {
      await new Promise<void>((resolve) => tcp.once('listening', resolve))
      const address = tcp.address()
      if (typeof address !== 'object' || address === null) throw new Error('No test port')
      writeFileSync(join(dir, 'hook-credential'), `${'A'.repeat(43)}\n`)
      const rpc = createMessagesRpc({ platform: 'win32', pipe: async () => null })
      const result = await rpc({ port: address.port, machineId: 'm2', ...(withDataDir ? { dataDir: dir } : {}) }, {}, 2_000)
        .catch((error: unknown) => error)
      expect(received).toBe(0)
      expect(credentialSeen).toBeUndefined()
      expect(result).toMatchObject({ code: 'DAEMON_UNREACHABLE', message: NOT_RUNNING })
    } finally {
      for (const client of tcp.clients) client.terminate()
      await new Promise((done) => tcp.close(done))
    }
  })

  it('sends the request over the proven daemon pipe', async () => {
    const fixture = pipeFixture()
    const token = randomBytes(32)
    const pipe = await listenLocalSocket((_req, response) => response.end(), fixture.path, { token })
    const pipeWss = new WebSocketServer({ noServer: true })
    pipeWss.on('headers', (headers, req) => { const proof = pipeProofOf(req); if (proof) headers.push(`${PIPE_PROOF_HEADER}: ${proof}`) })
    pipe.server.on('upgrade', (req, socket, head) => pipeWss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (raw) => behave(ws, JSON.parse(raw.toString())))
    }))
    behave = (ws, frame) => {
      if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: {} }))
      if (frame.type === 'agent_messages') ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId: frame.payload.requestId, via: 'pipe' } }))
    }
    try {
      const rpc = createMessagesRpc({ platform: 'win32', pipe: async (dataDir, port) => {
        expect([dataDir, port]).toEqual([dir, PORT])
        return { pipe: fixture.path, token }
      } })
      expect(await rpc(target(), { action: 'status' }, 5_000)).toMatchObject({ via: 'pipe' })
    } finally {
      for (const client of pipeWss.clients) client.terminate()
      await new Promise((done) => pipeWss.close(done))
      await pipe.close()
      fixture.close()
    }
  })

  it('sends nothing to a pipe that answers without the daemon\'s proof', async () => {
    const fixture = pipeFixture()
    const squatter = createServer()
    const squatterWss = new WebSocketServer({ server: squatter })
    let frames = 0
    squatterWss.on('connection', (ws) => ws.on('message', () => { frames++ }))
    try {
      await new Promise<void>((resolve) => squatter.listen(fixture.path, resolve))
      const rpc = createMessagesRpc({ platform: 'win32', pipe: async () => ({ pipe: fixture.path, token: randomBytes(32) }) })
      await expect(rpc(target(), {}, 5_000)).rejects.toMatchObject({ code: 'DAEMON_UNREACHABLE' })
      expect(frames).toBe(0)
    } finally {
      for (const client of squatterWss.clients) client.terminate()
      await new Promise((done) => squatterWss.close(done))
      await new Promise((done) => squatter.close(done))
      fixture.close()
    }
  })
})
