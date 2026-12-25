import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  accessSha, carried, type CodexStub, dummyLogin, dummyRefresh, passScript, type Since, sinceNow, startStub, type StubOptions, type StubRequest, type Tokens, tokensOf,
} from './lib/codexStub.js'

let dir: string
let open: CodexStub[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codex-stub-'))
  open = []
})
afterEach(async () => {
  await Promise.all(open.map((stub) => stub.close()))
  rmSync(dir, { recursive: true, force: true })
})

async function stubOf(o?: StubOptions): Promise<CodexStub> {
  const stub = await startStub(o)
  open.push(stub)
  return stub
}

const post = (stub: CodexStub, path: string, body: string, token?: string) =>
  fetch(stub.stub.base + path, { method: 'POST', body, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } })

const said = (role: string, ...texts: string[]) => ({ type: 'message', role, content: texts.map((text) => ({ type: 'input_text', text })) })
const ask = (stub: CodexStub, input: object[] = [said('user', 'hello')], token?: string) => post(stub, '/v1/responses', JSON.stringify({ model: 'asked', input }), token)

interface Event { type: string; response?: Record<string, unknown>; item?: Record<string, unknown> }

/** The events of one streamed answer, each checked to carry its own name. */
async function events(answer: Response | Promise<Response>): Promise<Event[]> {
  const text = await (await answer).text()
  return text.trimEnd().split('\n\n').map((block) => {
    const [, name, data] = /^event: (\S+)\ndata: (.+)$/.exec(block) ?? []
    const event = JSON.parse(data) as Event
    expect(event.type).toBe(name)
    return event
  })
}
const item = async (answer: Response | Promise<Response>) => (await events(answer)).find((e) => e.type === 'response.output_item.done')?.item

const refresh = (stub: CodexStub, token: string) => post(stub, '/oauth/token', JSON.stringify({ client_id: 'fake', grant_type: 'refresh_token', refresh_token: token }))
const decode = (token: string) => token.split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>)

describe('the stub answers as the Responses API', () => {
  it.each<[string, StubOptions]>([['as it is', {}], ['as a server', { startup: 'as-server' }]])('answers on 127.0.0.1 alone, %s', async (_, o) => {
    const stub = await stubOf(o)
    expect(stub.stub.base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    const port = new URL(stub.stub.base).port
    // This Mac's own other addresses: a server bound to every interface would answer there too.
    const others = ['[::1]', ...Object.values(networkInterfaces()).flat().filter((a) => a?.family === 'IPv4' && a.address !== '127.0.0.1').map((a) => a!.address)]
    for (const host of others) await fetch(`http://${host}:${port}/elsewhere`, { signal: AbortSignal.timeout(2_000) }).catch(() => undefined)
    await fetch(`${stub.stub.base}/here`)
    expect(stub.other).toEqual(['GET /here'])
  })

  it('gives a call, a code-mode call and a text in the order of the script', async () => {
    const stub = await stubOf({
      script: [{ exec: 'pwd' }, { exec: 'sleep 1', login: true, yieldMs: 250 }, { js: 'text(String(1 + 1))' }, { call: 'get_goal', args: { a: 1 } }, { text: 'the end' }],
    })
    const given = [await events(ask(stub)), await events(ask(stub)), await events(ask(stub)), await events(ask(stub)), await events(ask(stub))]
    for (const one of given) expect(one.map((e) => e.type)).toEqual(['response.created', 'response.output_item.done', 'response.completed'])
    const items = given.map((one) => one[1].item!)
    expect(items.map((i) => [i.type, i.name])).toEqual([
      ['function_call', 'exec_command'], ['function_call', 'exec_command'], ['custom_tool_call', 'exec'], ['function_call', 'get_goal'], ['message', undefined],
    ])
    expect(JSON.parse(items[0].arguments as string)).toEqual({ cmd: 'pwd', yield_time_ms: 10_000 })
    expect(JSON.parse(items[1].arguments as string)).toEqual({ cmd: 'sleep 1', yield_time_ms: 250, login: true })
    expect(items[2].input).toBe('text(String(1 + 1))')
    expect(JSON.parse(items[3].arguments as string)).toEqual({ a: 1 })
    expect(items[4]).toMatchObject({ role: 'assistant', content: [{ type: 'output_text', text: 'the end' }] })
    // Codex pairs a call with its output by this id.
    expect(new Set(items.slice(0, 4).map((i) => i.call_id)).size).toBe(4)
    expect(given[0][2].response).toMatchObject({
      usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 10 }, total_tokens: 1050 },
    })
    expect(stub.requests).toHaveLength(5)
    expect(stub.requests[0]).toEqual({ model: 'asked', input: [said('user', 'hello')] })
    expect(await item(ask(stub))).toMatchObject({ type: 'message', content: [{ text: 'done.' }] })
  })

  it("sends the headers it is told with each answer of the model's, and none it is not told", async () => {
    const headers = { 'x-codex-primary-used-percent': '95' }
    const told = await ask(await stubOf({ headers }))
    expect(told.headers.get('x-codex-primary-used-percent')).toBe('95')
    expect(told.headers.get('content-type')).toBe('text/event-stream')
    const status = await ask(await stubOf({ headers, script: [{ status: 429, body: {} }] }))
    expect(status.headers.get('x-codex-primary-used-percent')).toBe('95')
    expect((await ask(await stubOf())).headers.has('x-codex-primary-used-percent')).toBe(false)
  })

  it('a script that is a function gets the request and its number', async () => {
    const stub = await stubOf({ script: (body, n) => ({ text: `${n} ${String(body.model)}` }) })
    expect(await item(ask(stub))).toMatchObject({ content: [{ text: '1 asked' }] })
    expect(await item(ask(stub))).toMatchObject({ content: [{ text: '2 asked' }] })
  })

  it('names the served model only when told', async () => {
    const told = await ask(await stubOf({ served: 'gpt-other' }))
    expect(told.headers.get('openai-model')).toBe('gpt-other')
    expect((await events(told)).map((e) => e.response?.model)).toEqual(['gpt-other', undefined, 'gpt-other'])
    const untold = await ask(await stubOf())
    expect(untold.headers.has('openai-model')).toBe(false)
    expect((await events(untold)).filter((e) => e.response && 'model' in e.response)).toEqual([])
  })

  it('gives the status and the body it is told', async () => {
    const stub = await stubOf({ script: [{ status: 429, body: { error: { type: 'usage_limit_reached' } } }, { text: 'after' }] })
    const answer = await ask(stub)
    expect(answer.status).toBe(429)
    expect(await answer.json()).toEqual({ error: { type: 'usage_limit_reached' } })
    expect(await item(ask(stub))).toMatchObject({ content: [{ text: 'after' }] })
  })

  it('streams the raw events it is told, in order and nothing else, then takes the next step (#5653)', async () => {
    const block = { safety_block: { schema_version: 1, domain: 'cyber', status: 'loading' } }
    const given = [
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.metadata', metadata: { openai_chatgpt_moderation_metadata: block } },
      { type: 'response.failed', response: { id: 'r1', error: { code: 'cyber_policy', message: 'flagged' } } },
    ]
    const stub = await stubOf({ headers: { 'x-codex-primary-used-percent': '5' }, script: [{ events: given }] })
    const answer = await ask(stub)
    expect(answer.headers.get('content-type')).toBe('text/event-stream')
    expect(answer.headers.get('x-codex-primary-used-percent')).toBe('5')
    expect(await events(answer)).toEqual(given)
    expect(await item(ask(stub))).toMatchObject({ role: 'assistant', content: [{ text: 'done.' }] })
  })

  it('holds its answer until released, then gives the next step', async () => {
    const stub = await stubOf({ script: [{ hold: true }, { text: 'let go' }] })
    let answered = false
    const held = ask(stub).then((answer) => { answered = true; return item(answer) })
    await vi.waitFor(() => expect(stub.requests).toHaveLength(1))
    await (await fetch(`${stub.stub.base}/other`)).text()   // a whole round trip on the same server
    expect(answered).toBe(false)
    stub.release()
    expect(await held).toMatchObject({ content: [{ text: 'let go' }] })
    expect(stub.requests).toHaveLength(1)
  })

  it('closes with a request still held', async () => {
    const stub = await stubOf({ script: [{ hold: true }] })
    const held = ask(stub).then(() => 'answered', () => 'cut')
    await vi.waitFor(() => expect(stub.requests).toHaveLength(1))
    await stub.close()
    expect(await held).toBe('cut')
    await expect(fetch(stub.stub.base)).rejects.toThrow()
  })

  it('notes every other request with no value of its query and answers it 404, a request it cannot read 400', async () => {
    const stub = await stubOf()
    expect((await post(stub, '/v1/responses/compact', '{}')).status).toBe(404)
    expect((await fetch(`${stub.stub.base}/v1/responses`)).status).toBe(404)
    expect((await fetch(`${stub.stub.base}/backend/models?v=1&a=b=c`)).status).toBe(404)
    for (const body of ['{"input":', 'null', '{}', '{"input":"text"}']) expect((await post(stub, '/v1/responses', body)).status).toBe(400)
    expect(stub.other).toEqual(['POST /v1/responses/compact', 'GET /v1/responses', 'GET /backend/models?v=&a=', ...Array(4).fill('POST /v1/responses')])
    expect(stub.requests).toEqual([])
  })
})

// Codex 0.180.0's source at rust-v0.180.0, its folder codex-rs. Where it asks each is in lib/codexStub.ts.
/** What Codex asks by itself as it starts. */
const PATHS = ['/v1/models', '/api/codex/accounts/check', '/api/codex/settings/user', '/api/codex/config/bundle']
/** What it would ask in another config, or when its client says so. */
const NOT_ASKED = [
  'POST /codex/analytics-events/events', 'POST /api/codex/ps/mcp', 'GET /ps/plugins/installed', 'GET /api/codex/usage', 'POST /v1/agent/register', 'GET /v1/responses',
  'POST /api/codex/usage/thread-estimates/query', 'POST /v1/alpha/notes/v2/thread_hint', 'GET /accounts/verified_access', 'GET /wham/security-setup',
  'POST /accounts/switch-workspace-token', 'POST /wham/remote/control/server/enroll', 'POST /api/codex/statsig/bootstrap',
]

type Shape = (value: unknown) => boolean
const text: Shape = (v) => typeof v === 'string'
const yesNo: Shape = (v) => typeof v === 'boolean'
const whole: Shape = (v) => Number.isInteger(v)
const oneOf = (...words: unknown[]): Shape => (v) => words.includes(v)
const list = (of: Shape): Shape => (v) => Array.isArray(v) && v.every(of)
const maybe = (of: Shape): Shape => (v) => v === undefined || v === null || of(v)
/** Every field of its type, and none the source does not know: it would leave a misspelled one unread. */
const struct = (fields: Record<string, Shape>): Shape => (v) =>
  typeof v === 'object' && v !== null && Object.keys(v).every((name) => name in fields) && Object.entries(fields).every(([name, of]) => of((v as Record<string, unknown>)[name]))

// protocol/src/openai_models.rs:441: what has no default there. A model without base_instructions (:1125) or a template
// refuses the whole list (:1195).
const MODEL = struct({
  slug: text, display_name: text, description: maybe(text), supported_reasoning_levels: list(struct({ effort: text, description: text })),
  shell_type: oneOf('unified_exec', 'default', 'local', 'shell_command', 'disabled'), visibility: oneOf('list', 'hide', 'none'), supported_in_api: yesNo,
  priority: whole, support_verbosity: yesNo, truncation_policy: struct({ mode: oneOf('bytes', 'tokens'), limit: whole }),
  experimental_supported_tools: list(text), base_instructions: text,
})
// protocol/src/openai_models.rs:1109
const MODELS = struct({ models: list(MODEL) })
// backend-client/src/types.rs:145 and :153; what resolve_routing asks of the two (workspace_routing.rs:639) is not optional.
const ACCOUNTS = struct({
  accounts: list(struct({ id: text, workspace_backend_origin: text, account_routing_override: oneOf('NO_CONSTRAINT', 'us', 'us_cr') })),
  account_ordering: list(text), default_account_id: maybe(text),
})
// backend-client/src/types.rs:85
const SETTINGS = struct({ commit_attribution_enabled: yesNo })
// codex-backend-openapi-models/src/models/: config_bundle_response.rs:16, delivered_config_toml.rs:16, delivered_toml_fragment.rs:15
const LAYERS = struct({ enterprise_managed: list(struct({ id: text, name: text, contents: text })) })
const BUNDLE = struct({ config_toml: LAYERS, requirements_toml: LAYERS })

/** A whole answer as it came over the wire, but for its time. */
const wire = (stub: CodexStub, method: string, path: string, body = '') => new Promise<string>((resolve, reject) => {
  const socket = connect(Number(new URL(stub.stub.base).port), '127.0.0.1')
  let all = ''
  socket.on('data', (chunk) => { all += chunk.toString() }).on('error', reject)
  socket.on('end', () => resolve(all.replace(/^Date: .*\r$/m, 'Date: then\r')))
  socket.write(`${method} ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
})

describe('the stub as a server answers what Codex asks by itself', () => {
  const server = (o: StubOptions = {}) => stubOf({ ...o, startup: 'as-server' })
  const get = (stub: CodexStub, path: string, token?: string) => fetch(stub.stub.base + path, token ? { headers: { authorization: `Bearer ${token}` } } : {})
  const given = async (stub: CodexStub, path: string) => (await (await get(stub, path)).json()) as Record<string, unknown>
  const https = (stub: CodexStub) => stub.stub.base.replace('http:', 'https:')

  it.each<[string, string, Shape]>([
    ['the models', '/v1/models?client_version=0.180.0', MODELS], ['the accounts', '/api/codex/accounts/check', ACCOUNTS],
    ['the settings', '/api/codex/settings/user', SETTINGS], ["the workspace's config", '/api/codex/config/bundle', BUNDLE],
  ])('with what its source parses: %s', async (_, path, shape) => {
    const answer = await get(await server(), path)
    expect([answer.status, answer.headers.get('content-type')]).toEqual([200, 'application/json'])
    const body = await answer.text()
    expect(shape(JSON.parse(body)), body).toBe(true)
  })

  it("the models: a list with a tag, and none that takes the place of a run's model or of the built-in list", async () => {
    const answer = await get(await server(), '/v1/models')
    expect(String(answer.headers.get('etag'))).toMatch(/^"\w+"$/)
    const { models } = (await answer.json()) as { models: { slug: string; visibility: string }[] }
    expect(models).toHaveLength(1)
    // It finds a model by the start of its name, and one that is listed puts the whole built-in list out.
    expect(models.filter((m) => 'gpt-6.3-astra'.startsWith(m.slug) || m.visibility === 'list')).toEqual([])
  })

  it('answers the models it is told', async () => {
    const models = [{ slug: 'gpt-6-luna', visibility: 'list' }]
    const answer = await get(await server({ models }), '/v1/models')
    expect(await answer.json()).toEqual({ models })
    expect(String(answer.headers.get('etag'))).toMatch(/^"\w+"$/)
  })

  it("the accounts: the login's own, and the origin is this stub's", async () => {
    const stub = await server()
    dummyLogin(join(dir, 'auth.json'))
    const id = JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf8')).tokens.account_id as string
    // The source takes an https origin alone, and another host's would be where Codex goes.
    expect(await given(stub, '/api/codex/accounts/check')).toEqual({
      accounts: [{ id, workspace_backend_origin: https(stub), account_routing_override: 'NO_CONSTRAINT' }], account_ordering: [id], default_account_id: id,
    })
  })

  it('the settings and the config: attribution off and no layers, so a run reads what it read with no answer', async () => {
    const stub = await server()
    expect(await given(stub, '/api/codex/settings/user')).toEqual({ commit_attribution_enabled: false })
    expect(await given(stub, '/api/codex/config/bundle')).toEqual({ config_toml: { enterprise_managed: [] }, requirements_toml: { enterprise_managed: [] } })
  })

  it('no answer holds anything of a person', async () => {
    const stub = await server()
    const leaves = (v: unknown): unknown[] => (typeof v === 'object' && v !== null ? Object.values(v).flatMap(leaves) : [v])
    const words = (await Promise.all(PATHS.map(async (path) => leaves(await given(stub, path))))).flat().filter((v) => typeof v === 'string')
    expect([...new Set(words)].sort()).toEqual(['NO_CONSTRAINT', 'Stub', 'acct-fake', 'bytes', 'disabled', 'hide', https(stub), 'stub-hidden'].sort())
  })

  it('answers what the source names and nothing else: another path is 404, and each is recorded', async () => {
    const stub = await server()
    const status = async (asked: string) => {
      const [method, path] = asked.split(' ')
      const answer = await fetch(stub.stub.base + path, { method, ...(method === 'POST' ? { body: '{}' } : {}) })
      return `${answer.status} ${answer.status === 200 ? '' : await answer.text()}`
    }
    const unknown = ['GET /nowhere', 'POST /v1/models', 'GET /v1/models/', 'GET /v1/Models', 'GET /api/codex/accounts/checks', 'GET /wham/accounts/check', 'GET /constructor']
    const [known, not] = [PATHS.map((path) => `GET ${path}`), [...NOT_ASKED, ...unknown]]
    const seen: string[] = []
    for (const asked of [...known, ...not]) seen.push(`${asked} ${await status(asked)}`)
    expect(seen).toEqual([...known.map((asked) => `${asked} 200 `), ...not.map((asked) => `${asked} 404 {}`)])
    expect(stub.other).toEqual([...known, ...not])
  })

  it('holds each path once per call in order, answered or not, and no value of a query', async () => {
    const stub = await server({ needsToken: true })
    const { access_token: token } = (await (await refresh(stub, 'stub-refresh-0')).json()) as { access_token: string }
    for (const path of ['/v1/models?client_version=0.180.0', '/no=where?a=fake@example.invalid&b=2=3&c', '/api/codex/accounts/check']) await (await get(stub, path, token)).text()
    expect((await get(stub, '/v1/models?client_version=0.180.0')).status).toBe(401)
    expect((await ask(stub, undefined, token)).status).toBe(200)
    expect((await ask(stub)).status).toBe(401)
    expect((await post(stub, '/v1/responses', 'not json', token)).status).toBe(400)
    expect((await post(stub, '/v1/responses?x=1', '{}', token)).status).toBe(404)
    expect((await refresh(stub, 'stub-refresh-0')).status).toBe(401)
    expect(stub.other).toEqual([
      'POST /oauth/token', 'GET /v1/models?client_version=', 'GET /no=where?a=&b=&c', 'GET /api/codex/accounts/check', 'GET /v1/models?client_version=',
      'POST /v1/responses', 'POST /v1/responses', 'POST /v1/responses', 'POST /v1/responses?x=', 'POST /oauth/token',
    ])
    expect(stub.requests).toHaveLength(1)
  })

  it('notes a call when it comes in, so one that is cut is there too', async () => {
    const stub = await server()
    const socket = connect(Number(new URL(stub.stub.base).port), '127.0.0.1')
    socket.write('POST /v1/responses HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\n\r\n{')
    await vi.waitFor(() => expect(stub.other).toEqual(['POST /v1/responses']))
    socket.destroy()
  })

  it.each(PATHS)('takes the access token given last alone, where one is needed: %s', async (path) => {
    const stub = await server({ needsToken: true })
    expect((await get(stub, path)).status).toBe(401)
    const { access_token: token } = (await (await refresh(stub, 'stub-refresh-0')).json()) as { access_token: string }
    expect((await get(stub, path, token)).status).toBe(200)
    stub.revoke()
    const answer = await get(stub, path, token)
    expect([answer.status, await answer.json()]).toEqual([401, { error: { message: 'unauthorized' } }])
  })

  it('the option off answers as before, byte for byte', async () => {
    const paths = [...PATHS, '/v1/models?client_version=0.180.0', '/nowhere']
    for (const o of [{}, { needsToken: true }]) {
      const stub = await stubOf(o)
      for (const path of paths) {
        expect(await wire(stub, 'GET', path)).toBe('HTTP/1.1 404 Not Found\r\ncontent-type: application/json\r\nDate: then\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n')
      }
      expect(stub.other).toEqual([...PATHS, '/v1/models?client_version=', '/nowhere'].map((path) => `GET ${path}`))
    }
  })

  it("changes no answer of the model's or of the login's", async () => {
    const body = JSON.stringify({ model: 'asked', input: [said('user', 'hello')] })
    for (const [path, sent, part] of [['/v1/responses', body, 'response.completed'], ['/v1/responses', '{}', ' 400 '], ['/oauth/token', '{}', 'refresh_token_reused']]) {
      const before = await wire(await stubOf({ served: 'told' }), 'POST', path, sent)
      expect(before).toContain(part)
      expect(await wire(await server({ served: 'told' }), 'POST', path, sent)).toBe(before)
    }
  })
})

describe("the stub keeps a login's tokens", () => {
  it('rotates the login\'s token once and refuses the old one with refresh_token_reused', async () => {
    const stub = await stubOf({ needsToken: true })
    const both = await Promise.all([refresh(stub, 'stub-refresh-0'), refresh(stub, 'stub-refresh-0')])
    const given = both.find((r) => r.status === 200)!, refused = both.find((r) => r.status === 401)!
    expect(((await given.json()) as { refresh_token: string }).refresh_token).toBe('stub-refresh-1')
    expect(await refused.json()).toEqual({ error: { code: 'refresh_token_reused' } })
    expect([stub.refreshes, stub.refused]).toEqual([1, 1])
    expect(((await (await refresh(stub, 'stub-refresh-1')).json()) as { refresh_token: string }).refresh_token).toBe('stub-refresh-2')
    expect((await post(stub, '/oauth/token', 'not json')).status).toBe(401)
    expect([stub.refreshes, stub.refused]).toEqual([2, 2])
    expect(stub.other).toEqual([])
  })

  it('refuses every refresh when told it was reused', async () => {
    const stub = await stubOf({ refresh: 'reused' })
    const answer = await refresh(stub, 'stub-refresh-0')
    expect([answer.status, await answer.json()]).toEqual([401, { error: { code: 'refresh_token_reused' } }])
    expect([stub.refreshes, stub.refused]).toEqual([0, 1])
  })

  it('takes only the token it gave last, and none once revoked; a refused request takes no step', async () => {
    const stub = await stubOf({ needsToken: true, script: [{ text: 'first' }, { text: 'second' }] })
    const token = async (n: number) => ((await (await refresh(stub, `stub-refresh-${n}`)).json()) as { access_token: string }).access_token
    expect((await ask(stub)).status).toBe(401)
    expect((await ask(stub, undefined, 'null')).status).toBe(401)
    const one = await token(0)
    expect(await item(ask(stub, undefined, one))).toMatchObject({ content: [{ text: 'first' }] })
    stub.revoke()
    expect((await ask(stub, undefined, one)).status).toBe(401)
    const two = await token(1)
    expect((await ask(stub, undefined, one)).status).toBe(401)
    expect(await item(ask(stub, undefined, two))).toMatchObject({ content: [{ text: 'second' }] })
    await token(2)
    expect((await ask(stub, undefined, two)).status).toBe(401)
    expect(stub.requests).toHaveLength(2)
  })

  it('tells of a refresh it gave, and of none it refused', async () => {
    const onRefresh = vi.fn()
    const stub = await stubOf({ needsToken: true, onRefresh })
    await (await refresh(stub, 'stub-refresh-9')).text()
    expect(onRefresh).not.toHaveBeenCalled()
    await (await refresh(stub, 'stub-refresh-0')).text()
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('says whether Codex brings it a login', async () => {
    const oauth = async (o?: StubOptions) => (await stubOf(o)).stub.oauth
    expect([await oauth(), await oauth({ needsToken: true }), await oauth({ refresh: 'reused' })]).toEqual([false, true, true])
  })
})

const sha = (word: string) => createHash('sha256').update(word).digest('hex')

describe('what the stub knows of the tokens it was brought', () => {
  const token = async (stub: CodexStub, n: number) => ((await (await refresh(stub, `stub-refresh-${n}`)).json()) as { access_token: string }).access_token
  const get = async (stub: CodexStub, path: string, authorization?: string) => (await fetch(stub.stub.base + path, authorization ? { headers: { authorization } } : {})).text()

  it("is the SHA-256 of each request's bearer token, in order, and no token", async () => {
    const stub = await stubOf({ needsToken: true })
    await (await ask(stub, undefined, 'another')).text()
    const one = await token(stub, 0)
    await get(stub, '/api/codex/accounts/check', `Bearer ${one}`)
    await (await ask(stub, undefined, one)).text()
    await (await ask(stub)).text()
    stub.revoke()
    await (await ask(stub, undefined, one)).text()
    const two = await token(stub, 1)
    await (await ask(stub, undefined, two)).text()
    await get(stub, '/v1/models', `Bearer ${one}`)
    expect(stub.tokens).toEqual({
      given: [sha(one), sha(two)],
      first: sha('stub-refresh-0'),
      asked: [
        { sha256: sha('another'), given: 0, model: true, taken: false },
        { sha256: sha(one), given: 1, model: false, taken: false },
        { sha256: sha(one), given: 1, model: true, taken: true },
        { sha256: null, given: 1, model: true, taken: false },
        { sha256: sha(one), given: 1, model: true, taken: false },
        { sha256: sha(two), given: 2, model: true, taken: true },
        { sha256: sha(one), given: 2, model: false, taken: false },
      ],
    })
    const all = JSON.stringify(stub)
    for (const word of ['another', one, two, one.split('.')[1]!]) expect(all).not.toContain(word)
    expect(all).toContain(sha(one))
  })

  it('is nothing of a request that brings none, but of the model\'s: no token of another kind is one', async () => {
    const stub = await stubOf()
    await get(stub, '/v1/models')
    await get(stub, '/v1/models', 'Basic abc')
    await get(stub, '/v1/models', 'AgentAssertion abc')
    await (await ask(stub)).text()
    await (await post(stub, '/v1/responses', 'not json', 'abc')).text()
    expect(stub.tokens).toEqual({ given: [], asked: [
      { sha256: null, given: 0, model: true, taken: true }, { sha256: sha('abc'), given: 0, model: true, taken: true },
    ] })
  })

  it('a start-up request it answers is taken as the model\'s is', async () => {
    const stub = await stubOf({ startup: 'as-server', needsToken: true })
    const one = await token(stub, 0)
    await get(stub, '/v1/models?client_version=0.180.0', `Bearer ${one}`)
    await get(stub, '/v1/models', 'Bearer another')
    expect(stub.tokens.asked).toEqual([{ sha256: sha(one), given: 1, model: false, taken: true }, { sha256: sha('another'), given: 1, model: false, taken: false }])
  })

  it('a refresh is no such request, and one that is refused gives none', async () => {
    const stub = await stubOf()
    for (const n of [0, 0, 1]) await (await post(stub, '/oauth/token', JSON.stringify({ refresh_token: `stub-refresh-${n}` }), 'abc')).text()
    expect(stub.tokens.asked).toEqual([])
    expect(stub.tokens.given).toHaveLength(2)
  })

  it('is the SHA-256 of the refresh token that came first, of one it took alone, and of no later one', async () => {
    const [file, other] = [join(dir, 'auth.json'), join(dir, 'other.json')]
    for (const path of [file, other]) dummyLogin(path)
    const stub = await stubOf()
    await (await refresh(stub, 'another-word')).text()
    expect(stub.tokens).not.toHaveProperty('first')
    const taken = await refresh(stub, dummyRefresh(file))
    expect(taken.status).toBe(200)
    for (const late of [dummyRefresh(file), dummyRefresh(other)]) expect((await refresh(stub, late)).status).toBe(401)
    expect((await refresh(stub, 'stub-refresh-1')).status).toBe(200)
    expect([stub.refreshes, stub.tokens.first, (await tokensOf(stub.stub.base))!.first]).toEqual([2, sha(dummyRefresh(file)), sha(dummyRefresh(file))])
    expect(JSON.stringify(stub)).not.toContain(dummyRefresh(file))
  })

  it.each<[string, StubOptions]>([['as it is', {}], ['as a server', { startup: 'as-server' }], ['as one that needs a token', { needsToken: true }]])(
    'is told to who asks the stub, which is no request of Codex: %s', async (_, o) => {
      const stub = await stubOf(o)
      await (await ask(stub, undefined, await token(stub, 0))).text()
      const before = [...stub.other]
      expect(await tokensOf(stub.stub.base)).toEqual(stub.tokens)
      expect(stub.tokens.asked).toHaveLength(1)
      expect(await tokensOf(stub.stub.base)).toEqual(stub.tokens)
      expect([stub.other, stub.tokens.asked.length, stub.requests.length]).toEqual([before, 1, 1])
    })

  it('is null where nobody answers, or no stub does, or none in time', async () => {
    const gone = await stubOf()
    await gone.close()
    expect(await tokensOf(gone.stub.base)).toBeNull()
    const whole = '{"asked":[],"given":[]}'
    const answers: [RequestListener, number?][] = [
      [(_, res) => res.end('{"tokens":[]}')], [(_, res) => res.end('{"asked":[]}')], [(_, res) => res.end('{"given":[]}')],
      [(_, res) => res.end('null')], [(_, res) => res.end('no json')], [(_, res) => res.writeHead(404).end(whole)],
      [() => {}, 50],
      // Cut after words that are whole by themselves, with a length and without one.
      [(_, res) => { res.writeHead(200, { 'content-length': 100 }).write(whole, () => res.destroy()) }],
      [(_, res) => { res.write(whole, () => res.destroy()) }],
      // Endless, and never still.
      [(_, res) => {
        const more = () => res.write(' ', (error) => { if (!error) setImmediate(more) })
        res.write(whole)
        more()
      }, 50],
    ]
    for (const [listener, ms] of answers) {
      const server = createServer(listener)
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
      try {
        expect(await tokensOf(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, ms)).toBeNull()
      } finally {
        server.closeAllConnections()
        server.close()
      }
    }
  })

  // A server closes a connection that is idle, and who asks again before its event loop has run has not heard of it.
  it.each<[string, 'asked again' | 'idle']>([['answers one request a connection', 'asked again'], ['closed the connection between the two', 'idle']])(
    'is told at every question, where a server %s', async (_, closes) => {
      const sockets: Socket[] = []
      const known: Tokens = { asked: [], given: ['x'] }
      const server = createServer((req, res) => {
        if (sockets.includes(req.socket)) return req.socket.destroy()
        sockets.push(req.socket)
        res.end(JSON.stringify(known))
      })
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      try {
        const first = await tokensOf(base)
        // Who asked has the connection back, if it keeps one.
        await new Promise((done) => setImmediate(done))
        if (closes === 'idle') sockets[0]!.destroy()
        expect([first, await tokensOf(base)]).toEqual([known, known])
      } finally {
        server.closeAllConnections()
        server.close()
      }
    })
})

describe('whether what was brought is what the file has', () => {
  const [A, B, C, X] = ['a', 'b', 'c', 'x'].map(sha) as [string, string, string, string]
  type Asked = Tokens['asked'][number]
  const took = (sha256: string | null, given = 0): Asked => ({ sha256, given, model: true, taken: true })
  const refused = (sha256: string | null, given = 0): Asked => ({ ...took(sha256, given), taken: false })
  const startup = (sha256: string, given = 0): Asked => ({ ...refused(sha256, given), model: false })
  const START: Since = { asked: 0, given: 0, token: A, refresh: null, login: true }
  const NONE: Since = { asked: 0, given: 0, token: null, refresh: null, login: false }

  it.each<[string, Asked[], string[], string | null, boolean | null, Since?]>([
    ['it is', [took(A)], [], A, true],
    ['another is brought', [took(X)], [], A, false],
    ['the file is another', [took(A)], [], X, false],
    ['one of two is another', [took(A), took(X)], [], A, false],
    ['the first of two is another', [took(X), took(A)], [], A, false],
    ['none is brought', [took(null)], [], A, false],
    ['the file is torn, or gone', [took(A)], [], null, false],
    ['a torn file and no token are not the same', [took(null)], [], null, false],
    ['another is brought to be refused', [refused(X), took(A)], [], A, false],
    ['none is brought to be refused', [refused(null), took(A)], [], A, false],
    ['another is brought as it starts', [startup(X), took(A)], [], A, false],
    ['nothing is asked', [], [], A, null],
    ['nothing of the model is asked', [startup(A)], [], A, null],
    ['it is refreshed first', [took(B, 1)], [B], B, true],
    ['it asks with the old, which is refused, and refreshes it', [refused(A), took(B, 1)], [B], B, true],
    ['it is refreshed, and what was given is not in the file', [took(B, 1)], [B], A, false],
    ['it is refreshed, and the old is taken for it still', [took(A, 1)], [B], B, false],
    ['it is refreshed by another while it asks with the old', [refused(A, 1), took(B, 1)], [B], B, true],
    ['another is brought before the refresh', [refused(X), took(B, 1)], [B], B, false],
    ['another is brought right after it', [refused(X, 1), took(B, 1)], [B], B, false],
    ['it is refreshed twice', [took(B, 1), refused(B, 1), took(C, 2)], [B, C], C, true],
    ['it is refreshed twice, and the first is taken for the second', [took(B, 1), took(B, 2)], [B, C], C, false],
    ['it is refreshed twice, and the one before the first is refused', [refused(A, 2), took(C, 2)], [B, C], C, false],
    ['a run before it brought another', [took(X), took(B, 1)], [B], B, true, { ...START, asked: 1, given: 1, token: B }],
    ['a run before it was given what it brings', [took(A), took(A, 1)], [B], B, false, { ...START, asked: 1, given: 1, token: B }],
    ['the old of a run before it is no old of its own', [took(A), refused(A, 1), took(B, 1)], [B], B, false, { ...START, asked: 1, given: 1, token: B }],
    ['nor is what the stub gave that run before', [took(B, 1), refused(B, 2), took(C, 2)], [B, C], C, false, { ...START, asked: 1, given: 2, token: C }],
    ['there is no login, and none is brought', [took(null)], [], null, true, NONE],
    ['there is no login, and none is brought to be refused', [refused(null), took(null)], [], null, true, NONE],
    ['there is no login, and one is brought', [took(X)], [], null, false, NONE],
    ['there is no login, and one of two brings one', [took(null), took(X)], [], null, false, NONE],
    ['there is no login, and one is brought to be refused', [refused(X), took(null)], [], null, false, NONE],
    ['there is no login, and one is brought as it starts', [startup(X), took(null)], [], null, false, NONE],
    ['there is no login, and what the stub gave is brought', [took(B, 1)], [B], null, false, NONE],
    ['there is no login, and nothing is asked', [], [], null, null, NONE],
    ['there is no login, and a run before it brought one', [took(X), took(null)], [], null, true, { ...NONE, asked: 1 }],
  ])('%s', (_, asked, given, after, says, since = START) => {
    expect(carried({ asked, given }, since, after)).toBe(says)
  })

  it.each<[string, Since, string | undefined, boolean]>([
    ['the one the file had', { ...START, refresh: X }, X, true],
    ["another login's", { ...START, refresh: X }, C, false],
    ['one, where the file had none', START, C, false],
    ["another login's, in a run before it", { ...START, refresh: X, asked: 1, given: 1, token: B }, C, true],
    ['none: it was not told', { ...START, refresh: X }, undefined, true],
  ])('what it was refreshed with first is %s', (_, since, first, says) => {
    expect(carried({ asked: [took(B, 1), took(B, 1)], given: [B], ...first !== undefined && { first } }, since, B)).toBe(says)
  })

  it('a pass with no login is refreshed with none', () => {
    expect(carried({ asked: [took(null, 1)], given: [B], first: X }, NONE, null)).toBe(false)
    expect(carried({ asked: [took(null, 1)], given: [B], first: X }, { ...NONE, given: 1 }, null)).toBe(true)
  })

  it('is asked from where the stub and the file are now', async () => {
    const file = join(dir, 'auth.json')
    dummyLogin(file)
    const stub = await stubOf()
    await (await ask(stub, undefined, 'another')).text()
    await (await refresh(stub, 'stub-refresh-0')).text()
    expect(sinceNow(stub.tokens, file)).toEqual({ asked: 1, given: 1, token: accessSha(file), refresh: sha(dummyRefresh(file)), login: true })
    expect(sinceNow(stub.tokens, join(dir, 'none'))).toEqual({ asked: 1, given: 1, token: null, refresh: null, login: true })
    expect(sinceNow(stub.tokens, null)).toEqual({ asked: 1, given: 1, token: null, refresh: null, login: false })
  })

  it('a pass with no login is answered by its stub as it is, and any token there is from elsewhere', async () => {
    const stub = await stubOf()
    const since = sinceNow(stub.tokens, null)
    expect(carried((await tokensOf(stub.stub.base))!, since, null)).toBeNull()
    await (await ask(stub)).text()
    expect(carried((await tokensOf(stub.stub.base))!, since, null)).toBe(true)
    await (await ask(stub, undefined, 'another')).text()
    expect(carried((await tokensOf(stub.stub.base))!, since, null)).toBe(false)
  })
})

describe('a dummy login', () => {
  const file = () => join(dir, 'auth.json')
  const OWN_REFRESH = /^stub-refresh-0-[0-9a-f-]{36}$/

  it("has the SHA-256 of its access token, each login another, and nothing that is no dummy's has one", () => {
    dummyLogin(file())
    const login = JSON.parse(readFileSync(file(), 'utf8')) as { tokens: Record<string, string> }
    expect(accessSha(file())).toBe(sha(login.tokens.access_token!))
    const other = join(dir, 'other.json')
    const put = (tokens: unknown) => writeFileSync(other, JSON.stringify({ ...login, tokens }))
    put({ ...login.tokens, access_token: 'another' })
    expect(accessSha(other)).toBe(sha('another'))
    for (const tokens of [{ ...login.tokens, refresh_token: 'another-word' }, { ...login.tokens, access_token: undefined }, { ...login.tokens, access_token: '' }, null]) {
      put(tokens)
      expect(accessSha(other)).toBeNull()
    }
    writeFileSync(other, readFileSync(file(), 'utf8').slice(0, -20))
    expect([accessSha(other), accessSha(join(dir, 'none'))]).toEqual([null, null])
  })

  it('has tokens of its own from the start, as has what each stub gives, whatever the clock says', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const files = [file(), join(dir, 'other.json')]
      for (const path of files) dummyLogin(path)
      const logins = files.map((path) => (JSON.parse(readFileSync(path, 'utf8')) as { tokens: Record<string, string> }).tokens)
      const given = await Promise.all([0, 1].map(async () => (await (await refresh(await stubOf(), 'stub-refresh-0')).json()) as Record<string, string>))
      expect(new Set([...logins, ...given].flatMap(({ id_token, access_token }) => [id_token, access_token])).size).toBe(8)
      expect(new Set(logins.map(({ refresh_token }) => refresh_token)).size).toBe(2)
      expect(accessSha(files[1]!)).not.toBe(accessSha(files[0]!))
    } finally {
      vi.useRealTimers()
    }
  })

  it('a dummy login holds no real-looking token', async () => {
    dummyLogin(file())
    const login = JSON.parse(readFileSync(file(), 'utf8'))
    expect(Object.keys(login).sort()).toEqual(['OPENAI_API_KEY', 'auth_mode', 'last_refresh', 'tokens'])
    expect(login).toMatchObject({ auth_mode: 'chatgpt', OPENAI_API_KEY: null })
    expect(Object.keys(login.tokens).sort()).toEqual(['access_token', 'account_id', 'id_token', 'refresh_token'])
    expect(login.tokens).toMatchObject({ refresh_token: expect.stringMatching(OWN_REFRESH), account_id: 'acct-fake' })
    const given = (await (await refresh(await stubOf(), 'stub-refresh-0')).json()) as Record<string, string>
    for (const token of [login.tokens.id_token, login.tokens.access_token, given.id_token, given.access_token]) {
      const [header, claims] = decode(token)
      expect(header).toEqual({ alg: 'none', typ: 'JWT' })
      expect(claims.email).toBe('fake@example.invalid')
      expect(claims['https://api.openai.com/auth']).toEqual({ chatgpt_plan_type: 'pro', chatgpt_user_id: 'user-fake', user_id: 'user-fake', chatgpt_account_id: 'acct-fake' })
    }
  })

  it('is due for a refresh, and what the stub gives is not', async () => {
    dummyLogin(file())
    const login = JSON.parse(readFileSync(file(), 'utf8'))
    const given = (await (await refresh(await stubOf(), 'stub-refresh-0')).json()) as Record<string, string>
    const now = Date.now() / 1000
    expect(decode(login.tokens.access_token)[1].exp).toBeLessThan(now)
    expect(Date.parse(login.last_refresh) / 1000).toBeLessThan(now - 28 * 24 * 3600)
    expect(decode(given.access_token)[1].exp).toBeGreaterThan(now + 60)
  })

  it('is written for its owner alone, and over nothing: not a file, not through a link', () => {
    dummyLogin(file())
    expect(statSync(file()).mode & 0o777).toBe(0o600)
    writeFileSync(join(dir, 'taken'), 'kept')
    symlinkSync(join(dir, 'taken'), join(dir, 'link'))
    for (const name of ['taken', 'link']) expect(() => dummyLogin(join(dir, name))).toThrow('EEXIST')
    expect(readFileSync(join(dir, 'taken'), 'utf8')).toBe('kept')
  })

  it('gives its refresh token back, and no token that is not a dummy', () => {
    dummyLogin(file())
    expect(dummyRefresh(file())).toMatch(OWN_REFRESH)
    writeFileSync(file(), JSON.stringify({ tokens: { refresh_token: 'another-word' } }))
    expect(() => dummyRefresh(file())).toThrow(/^not a dummy login$/)
    // A torn file is not a login, whatever is left in it.
    for (const left of ['another-word', 'stub-refresh-0']) {
      writeFileSync(file(), `{"tokens": {"refresh_token": "${left}"`)
      expect(() => dummyRefresh(file())).toThrow(/^not a dummy login$/)
    }
  })
})

describe("the free pass's agent", () => {
  const agents = said('user', '# AGENTS.md instructions for /run/eval\n\n<INSTRUCTIONS>', '<more>')
  const before = [{ type: 'additional_tools', role: 'developer', tools: [] }, said('developer', 'You are Codex'), said('developer', 'The person has a Harness dial.')]
  const call = { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: '' }
  const output = { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'Script completed' }] }
  const direct = { type: 'function_call_output', call_id: 'c2', output: 'Process exited with code 0' }

  it.each([['with AGENTS.md', [agents]], ['without', []]])("the free pass's agent rings in turn 1 and closes in turn 2, %s", async (_, instructions) => {
    const stub = await stubOf({ script: passScript })
    const turn1: object[] = [...before, ...instructions, said('user', 'Do the task')]
    const ring = await item(ask(stub, turn1))
    expect(ring).toMatchObject({ type: 'custom_tool_call', name: 'exec' })
    expect(ring!.input).toContain(`tools.exec_command({ cmd: ${JSON.stringify('harness device notify "Stub ask" --waiting')} })`)
    expect(await item(ask(stub, [...turn1, call, output]))).toMatchObject({ type: 'message', content: [{ text: 'Stub answer' }] })

    const turn2 = [...turn1, call, output, said('assistant', 'Stub answer'), said('developer', 'The person has a Harness dial.'), said('user', 'The answer')]
    const close = await item(ask(stub, turn2))
    expect(close).toMatchObject({ type: 'function_call', name: 'exec_command' })
    expect(JSON.parse(close!.arguments as string)).toMatchObject({ cmd: 'harness device notify --done all' })
    expect(await item(ask(stub, [...turn2, direct]))).toMatchObject({ type: 'message', content: [{ text: 'Stub answer' }] })
  })

  it('takes items it does not know for neither a turn nor an output', () => {
    const request: StubRequest = { input: [{}, { type: 'message', role: 'user', content: 'Do the task' }, { type: 'reasoning' }] }
    expect(passScript(request)).toHaveProperty('js')
  })
})
