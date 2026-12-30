// `harness chief model`, as Harness Device's window runs it: the key on stdin alone, never printed, a test before it is saved.
import { mkdtempSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runModelCommand, tested, type ModelCommandDeps } from './modelCommand.js'
import { openOwnState, setOwn } from './shared/ownModel.js'

const KEY = 'sk-made-up-0123456789abcdef'
let server: Server, url: string, answer: (request: IncomingMessage, response: ServerResponse) => void, heard: Array<{ path: string; key: unknown; body: string }>
let folder: string, lines: string[], asked: Array<Record<string, unknown>>, devices: Record<string, unknown> | 'none'

beforeEach(async () => {
  heard = []; lines = []; asked = []; devices = { ok: true }
  folder = mkdtempSync(join(tmpdir(), 'chief-model-'))
  answer = (_, response) => { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'H' }] })) }
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => { heard.push({ path: request.url!, key: request.headers['x-api-key'], body }); answer(request, response) })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) })

const run = (args: string[], stdin = ''): Promise<number> => runModelCommand(args, {
  folder: () => folder, out: (line) => { lines.push(line) }, stdin: async () => stdin,
  ask: async (message) => { asked.push(message); return devices },
} satisfies Partial<ModelCommandDeps>)
const said = () => JSON.parse(lines.at(-1)!) as Record<string, unknown>

describe('harness chief model', () => {
  it('shows each mind, and of a key only that there is one', async () => {
    setOwn(folder, 'mac', 'talk', { url: 'https://models.example', model: 'their-talk', key: KEY })
    expect(await run([])).toBe(0)
    expect(said()).toEqual({ talk: { own: true, url: 'https://models.example', model: 'their-talk', key: true }, ideas: { own: false }, think: { own: false } })
    expect(lines.join()).not.toContain(KEY)
  })

  // The row says "Model not responding", "API key rejected", or "Waiting for the API key to sync to this computer", and asks for no key then.
  it('shows how each own model does on this computer, and one whose key has not come yet', async () => {
    setOwn(folder, 'mac', 'talk', { url: 'https://models.example', model: 'their-talk', key: KEY })
    setOwn(folder, 'mac', 'think', { url: 'https://models.example', model: 'their-think', key: KEY })
    setOwn(folder, 'mac', 'ideas', { url: 'https://other.example', model: 'their-ideas' })
    const state = openOwnState(folder)
    state.heard('talk', 'down')
    state.heard('think', 'key')
    expect(await run([])).toBe(0)
    expect(said()).toEqual({
      talk: { own: true, url: 'https://models.example', model: 'their-talk', key: true, state: 'down' },
      ideas: { own: true, url: 'https://other.example', model: 'their-ideas', key: false, state: 'waiting' },
      think: { own: true, url: 'https://models.example', model: 'their-think', key: true, state: 'key' },
    })
  })

  it('tests with the key from stdin, and saves only what passed, on every computer through the devices', async () => {
    expect(await run(['test', 'think'], JSON.stringify({ url, model: 'their-think', key: KEY }))).toBe(0)
    expect(said()).toEqual({ test: 'passed' })
    expect(asked).toEqual([])
    expect(heard).toEqual([{ path: '/v1/messages', key: KEY, body: JSON.stringify({ model: 'their-think', max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }] }) }])
    expect(await run(['set', 'think'], JSON.stringify({ url, model: 'their-think', key: KEY }))).toBe(0)
    expect(said()).toEqual({ test: 'passed', saved: true })
    expect(asked).toEqual([{ type: 'chiefOwnModel', mind: 'think', url, model: 'their-think', key: KEY }])
    expect(lines.join()).not.toContain(KEY)
  })

  it('saves nothing that did not pass, and says what came of the test', async () => {
    const cases: Array<[(response: ServerResponse) => void, string]> = [
      [(response) => response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })), 'key'],
      [(response) => response.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'model: their-think' } })), 'model'],
      [(response) => response.writeHead(404).end('<html>not here</html>'), 'format'],
      [(response) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [] })), 'format'],
      [(response) => response.writeHead(307, { location: 'https://elsewhere.example/v1/messages' }).end(), 'unreachable'],
    ]
    for (const [reply, test] of cases) {
      answer = (_, response) => reply(response)
      expect(await run(['set', 'think'], JSON.stringify({ url, model: 'their-think', key: KEY }))).toBe(1)
      expect(said()).toEqual({ test })
    }
    expect(await run(['set', 'think'], JSON.stringify({ url: 'http://models.example', model: 'm', key: KEY }))).toBe(1)
    expect(said()).toEqual({ test: 'https' })
    expect(await run(['set', 'think'], JSON.stringify({ url, model: 'm', key: `${KEY}\n` }))).toBe(1)
    expect(said()).toEqual({ test: 'key' })
    expect(asked).toEqual([])
  })

  it('takes the key saved for the same address, and asks for one at a new address', async () => {
    setOwn(folder, 'mac', 'talk', { url, model: 'their-talk', key: KEY })
    expect(await run(['set', 'talk'], JSON.stringify({ url, model: 'their-other' }))).toBe(0)
    expect(heard.at(-1)!.key).toBe(KEY)
    // What was saved goes without a key: the one here stays with its own address.
    expect(asked).toEqual([{ type: 'chiefOwnModel', mind: 'talk', url, model: 'their-other' }])
    expect(await run(['set', 'talk'], JSON.stringify({ url: 'https://new.example', model: 'their-talk' }))).toBe(1)
    expect(said()).toEqual({ test: 'key' })
    expect(heard).toHaveLength(1)
  })

  it('takes a mind back to Harness\'s model, and says where Harness does not run', async () => {
    expect(await run(['clear', 'ideas'])).toBe(0)
    expect(asked).toEqual([{ type: 'chiefOwnModel', mind: 'ideas', gone: true }])
    devices = 'none'
    expect(await run(['clear', 'ideas'])).toBe(1)
    expect(said()).toEqual({ saved: false, why: 'Harness is not running here: start it with harness start' })
    expect(await run(['set', 'all'])).toBe(2)
  })
})

describe('a test of an address', () => {
  it('goes no further than the address it is given', async () => {
    answer = (_, response) => response.writeHead(302, { location: `${url}/elsewhere` }).end()
    expect(await tested({ url, model: 'm', key: KEY })).toBe('unreachable')
    expect(heard.map(({ path }) => path)).toEqual(['/v1/messages'])
  })
})
