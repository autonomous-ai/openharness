import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDoor, type Door } from './door.js'

let model: Server, door: Door, isPlain: boolean, answers: (request: IncomingMessage, response: ServerResponse) => void
let got: Array<{ url: string; headers: IncomingMessage['headers']; body: string }>, logged: string[]

beforeEach(async () => {
  got = []; logged = []; isPlain = false
  answers = (_, response) => { response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}') }
  model = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    got.push({ url: request.url!, headers: request.headers, body })
    answers(request, response)
  })
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done))
  door = await openDoor({ baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/way`, isPlain: () => isPlain, log: (line) => logged.push(line) })
})
afterEach(async () => { await door.close(); model.closeAllConnections(); await new Promise((done) => model.close(done)) })

const asked = { model: 'm', stream: true, tools: [{ name: 'tell' }], messages: [{ role: 'user', content: 'ngày mai thì sao?' }] }
const ask = (path = '/v1/messages?beta=true', more: RequestInit = {}) => fetch(`${door.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'a made-up key', 'anthropic-version': '1' }, body: JSON.stringify(asked), ...more })

describe('between Talk and the model', () => {
  it('passes a request on as it came', async () => {
    expect(await (await ask()).json()).toEqual({ ok: true })
    expect(got[0]).toMatchObject({ url: '/way/v1/messages?beta=true', body: JSON.stringify(asked), headers: { 'x-api-key': 'a made-up key', 'anthropic-version': '1', host: `127.0.0.1:${(model.address() as AddressInfo).port}` } })
  })

  it('gives no tool to choose where the answer is to come from what was given', async () => {
    isPlain = true
    await (await ask()).text()
    expect(JSON.parse(got[0].body)).toEqual({ ...asked, tool_choice: { type: 'none' } })
    // Counting is no asking.
    await (await ask('/v1/messages/count_tokens')).text()
    expect(got[1].body).toBe(JSON.stringify(asked))
  })

  it('gives on each piece of an answer as it comes', async () => {
    let more = (): void => {}
    answers = (_, response) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('data: one\n\n'); more = () => response.end('data: two\n\n') }
    const response = await ask(), reader = response.body!.getReader()
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: one\n\n')
    more()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: two\n\n')
    expect((await reader.read()).done).toBe(true)
  })

  it('tells of a key that the model refuses', async () => {
    answers = (_, response) => { response.writeHead(401).end('{"error":"no"}') }
    const response = await ask()
    expect([response.status, await response.text()]).toEqual([401, '{"error":"no"}'])
  })

  it('stops the model where Claude Code stops the turn', async () => {
    const over = new AbortController(), gone = new Promise<void>((done) => { answers = (request, response) => { response.writeHead(200); response.write('a word'); response.once('close', () => { if (!response.writableEnded) done() }) } })
    const response = await ask(undefined, { signal: over.signal })
    await response.body!.getReader().read()
    over.abort()
    await gone
    expect(logged).toEqual([])
  })

  it('says so where nobody is there, and answers nobody else', async () => {
    const elsewhere = await openDoor({ baseUrl: 'http://127.0.0.1:1', isPlain: () => false, log: (line) => logged.push(line) })
    expect((await fetch(`${elsewhere.url}/v1/messages`, { method: 'POST', body: '{}' })).status).toBe(502)
    expect(logged).toHaveLength(1)
    await elsewhere.close()
    const { request } = await import('node:http')
    const status = await new Promise((done) => request(`${door.url}/v1/messages`, { method: 'POST', headers: { host: 'a-page.example' } }, (response) => { response.resume(); done(response.statusCode) }).end('{}'))
    expect([status, got]).toEqual([403, []])
  })
})
