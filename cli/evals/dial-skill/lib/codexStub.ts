// A stand-in for the model and its sign-in server, so Codex can be run with no model, no login and no network: the
// Responses API and the OAuth refresh, on 127.0.0.1 alone, answered from a script.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer, get, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

// What Codex 0.180.0 asks by itself: `exec`, its `resume` and an app-server's start, with a ChatGPT login and the eval's
// config, by the source at rust-v0.180.0 (its folder codex-rs): endpoint · line · effect of an answer. A path that begins
// with /v1/ is under the provider's base_url, the others are under chatgpt_base_url.
//
//   POST /v1/responses · codex-api/src/endpoint/responses.rs:181 · the turn; an x-models-etag in it asks for the models again (core/src/session/turn.rs:3883)
//   POST /oauth/token · login/src/auth/manager.rs:1933 · auth.json is written again (:1839)
//   GET /v1/models · codex-api/src/endpoint/models.rs:34 · models_cache.json is written (models-manager/src/cache.rs:286); a listed model puts the built-in list out (models-manager/src/manager.rs:1142)
//   GET /api/codex/accounts/check · backend-client/src/client.rs:659 · the workspace's origin is kept in memory (app-server/src/request_processors/account_processor/workspace_routing.rs:639) and account/updated is sent (:238), nothing is written; a 401 refreshes the login (:497)
//   GET /api/codex/settings/user · backend-client/src/client.rs:725 · asked as the thread starts (ext/git-attribution/src/lib.rs:126) and kept in memory for it (:108), nothing is written; true puts words on commits into the prompt (ext/git-attribution/src/world_state.rs:31); a 401 refreshes the login (ext/git-attribution/src/policy.rs:90)
//   GET /api/codex/config/bundle · backend-client/src/client.rs:716 · asked on a business, education or enterprise plan alone (cloud-config/src/chatgpt.rs:28); cloud-config-bundle-cache.json is written (cloud-config/src/cache.rs:28) and its layers are config; with no answer the config is not loaded (config/src/loader/mod.rs:292)
//
// What it asks in another config, or when its client says so: endpoint · the line that decides · what it needs.
//
//   POST /codex/analytics-events/events · analytics/src/client.rs:448 · analytics
//   POST /api/codex/ps/mcp · codex-mcp/src/mcp/mod.rs:411 · apps
//   GET /ps/plugins/installed · core-plugins/src/manager.rs:3315 · plugins, as every other path of theirs
//   GET /api/codex/usage · memories/write/src/start.rs:33 · memories
//   POST /v1/agent/register · core/src/session/session.rs:2052 · use_agent_identity
//   GET /v1/responses · core/src/client.rs:1575 · a provider with WebSockets
//   POST /api/codex/usage/thread-estimates/query · app-server/src/turn_cost_worker.rs:116 · an OTLP exporter
//   POST /v1/alpha/notes/v2/thread_hint · ext/history-notes/src/extension.rs:49 · a token budget with notes, and the built-in provider
//   GET /accounts/verified_access · codex-mcp/src/trusted_access.rs:50 · a plugin's MCP tool
//   GET /wham/security-setup · app-server/src/message_processor.rs:2094 · its client
//   POST /accounts/switch-workspace-token · login/src/auth/manager/workspace_switching.rs:156 · its client
//   POST /wham/remote/control/server/enroll · app-server/src/lib.rs:909 · remote control
//   POST /api/codex/statsig/bootstrap · core/src/statsig.rs:48 · statsig_gates, in a build with Statsig's key
//
// Not found: what the server's own answers hold, and so what its listed models or its layers of config change in a run.
// Only the built-in provider is sent to the workspace's origin (model-provider-info/src/lib.rs:731).

/** One event of a streamed answer, as the Responses API names it. */
export type StreamEvent = { type: string; [k: string]: unknown }

/** What one request is answered with. `exec` is a shell command by a direct call, `js` a script for code mode's `exec`,
 *  `call` any other function. `hold` answers nothing until `release()`, then gives the script's next step. `events`
 *  streams those events alone, in order. */
export type Step = { text: string } | { exec: string; login?: true; yieldMs?: number } | { js: string }
  | { call: string; args: object } | { status: number; body: object } | { hold: true }
  | { events: readonly StreamEvent[] }

export interface StubOptions {
  /** One step a request, in order and then `done.`, or a function of the request and the step's number, from 1. */
  script?: Step[] | ((body: StubRequest, n: number) => Step)
  served?: string
  refresh?: 'ok' | 'reused'
  /** Called right after a refresh's answer left. */
  onRefresh?(): void
  /** Takes a request only with the access token the stub gave last. */
  needsToken?: boolean
  /** Answers what Codex asks by itself too: a 404 hides what an answer makes it do. */
  startup?: 'as-server'
  /** Sent with every answer of the model's, as Codex reads its rate limits from them (#5623's captures). */
  headers?: Readonly<Record<string, string>>
  /** As a server: the list `GET /v1/models` answers, in place of the one hidden model. */
  models?: readonly object[]
}

export interface StubRequest { input: Record<string, unknown>[]; tools?: unknown[]; [k: string]: unknown }

/** What the stub knows of tokens, each by its SHA-256: those it gave, and what each request brought, in order. A request of the
 *  model's that brings none has null, any other is left out. `given`: how many the stub had given before it. `taken`: it was
 *  answered, so where a token is needed it was the one given last. `first`: the refresh token of the first refresh it gave, which
 *  each login has its own of. */
export interface Tokens { asked: { sha256: string | null; given: number; model: boolean; taken: boolean }[]; given: string[]; first?: string }

/** The word for a request that brought another. A stub alone can be asked: of a pass on a person's login it says nothing. */
export const LOGIN_SOURCE = 'login source'

/** Where a run began: how many the stub knew then, and the tokens the login's file had. `login`: whether its pass has one. */
export interface Since { asked: number; given: number; token: string | null; refresh: string | null; login: boolean }

export interface CodexStub {
  stub: { base: string; oauth: boolean }
  /** The model requests it took, in order; one refused for its token is not among them. */
  requests: StubRequest[]
  /** Refreshes given, and refreshes refused. */
  refreshes: number
  refused: number
  /** Every request it has no answer for, as `METHOD path`, with no value of its query. As a server: every request. */
  other: string[]
  /** Told to tokensOf too, in the process of a runner. */
  tokens: Tokens
  /** The access token given last is taken no more. */
  revoke(): void
  /** Lets go the requests held now. */
  release(): void
  close(): Promise<void>
}

const USAGE = { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 10 }, total_tokens: 1050 }
const YIELD_MS = 10_000
const HOUR_S = 3600

const nowS = () => Math.floor(Date.now() / 1000)
const refreshToken = (n: number) => `stub-refresh-${n}`
const ACCOUNT = 'acct-fake'

/** An unsigned token. Each is another: two files, and what two stubs gave, are told apart by it. */
function jwt(exp: number): string {
  const auth = { chatgpt_plan_type: 'pro', chatgpt_user_id: 'user-fake', user_id: 'user-fake', chatgpt_account_id: ACCOUNT }
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const claims = { exp, email: 'fake@example.invalid', jti: randomUUID(), 'https://api.openai.com/auth': auth }
  return `${part({ alg: 'none', typ: 'JWT' })}.${part(claims)}.${Buffer.from('stub').toString('base64url')}`
}

/** A signed-in `auth.json` of nobody's, past its time, so Codex refreshes it first. Its refresh token is its own, so what a run
 *  refreshes first says which login it has. Never over a file or through a link: a mistaken path must not cost a real login. */
export function dummyLogin(file: string): void {
  const exp = nowS() - 60
  const tokens = { id_token: jwt(exp), access_token: jwt(exp), refresh_token: `${refreshToken(0)}-${randomUUID()}`, account_id: ACCOUNT }
  const login = { auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens, last_refresh: '2026-01-01T00:00:00Z' }
  writeFileSync(file, JSON.stringify(login, null, 2), { mode: 0o600, flag: 'wx' })
}

/** The refresh token of a dummy login. Any other token is refused, and in no error. */
export function dummyRefresh(file: string): string {
  const token = (parsed(readFileSync(file, 'utf8'))?.tokens as Record<string, unknown> | undefined)?.refresh_token
  if (typeof token !== 'string' || !/^stub-refresh-\d+(-[0-9a-f-]{36})?$/.test(token)) throw new Error('not a dummy login')
  return token
}

const sha256 = (token: string): string => createHash('sha256').update(token).digest('hex')

/** The SHA-256 of the access token of a dummy login's file, or null: of one that is torn or gone, and of any other login. */
export function accessSha(file: string): string | null {
  try {
    dummyRefresh(file)
    const token = (parsed(readFileSync(file, 'utf8'))?.tokens as Record<string, unknown>).access_token
    return typeof token === 'string' && token !== '' ? sha256(token) : null
  } catch {
    return null
  }
}

/** The same of its refresh token. */
function refreshSha(file: string): string | null {
  try {
    return sha256(dummyRefresh(file))
  } catch {
    return null
  }
}

/** A pass with no login has no file of one: null. */
export function sinceNow({ asked, given }: Tokens, file: string | null): Since {
  const of = (sha: (file: string) => string | null) => file === null ? null : sha(file)
  return { asked: asked.length, given: given.length, token: of(accessSha), refresh: of(refreshSha), login: file !== null }
}

/** Whether what was refreshed first since then was the login the file had, if any was. A later one takes what the stub gave. */
export function refreshedOwn({ first }: Tokens, since: Since): boolean {
  return first === undefined || since.given > 0 || first === since.refresh
}

/** Whether each request since then brought the token the login's file had after it, or null: none was the model's. `after` is
 *  what the file has now. A refresh in between is known by both its sides: what the file had, or was given by the one before,
 *  and what was given. One that was refused, or asked of nobody, may have met a refresh that was under way. Where there is no
 *  login none may bring a token: it would be from elsewhere, as what was refreshed with another login's is. */
export function carried(tokens: Tokens, since: Since, after: string | null): boolean | null {
  const { asked, given } = tokens
  const own = asked.slice(since.asked)
  const had = (n: number): string | null => n === given.length ? after : n === since.given ? since.token : given[n - 1]!
  const well = refreshedOwn(tokens, since) && own.every(({ sha256: one, given: n, taken }) =>
    since.login ? one !== null && (one === had(n) || (!taken && n > since.given && one === had(n - 1))) : one === null)
  return well && !own.some(({ model }) => model) ? null : well
}

const TOKENS = '/tokens'
const TOKENS_MS = 5_000

/** What the stub at that address knows, or null where it does not say. Each question has a connection of its own: the server
 *  closes one that is idle, and a runner that was busy staging a case would ask on it before it heard so. */
export async function tokensOf(base: string, ms = TOKENS_MS): Promise<Tokens | null> {
  try {
    const answer = await new Promise<IncomingMessage>((resolve, reject) => {
      get(`${base}${TOKENS}`, { agent: false, signal: AbortSignal.timeout(ms) }, resolve).on('error', reject)
    })
    let text = ''
    for await (const part of answer.setEncoding('utf8')) text += part
    const { asked, given, first } = JSON.parse(text) as Partial<Tokens>
    return answer.statusCode === 200 && Array.isArray(asked) && Array.isArray(given) ? { asked, given, ...first !== undefined && { first } } : null
  } catch {
    return null
  }
}

/** The bearer token a request brings, by its SHA-256. */
function broughtBy(req: IncomingMessage): string | null {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
  return token === undefined ? null : sha256(token)
}

function json(res: ServerResponse, status: number, body: object, more: Readonly<Record<string, string>> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...more }).end(JSON.stringify(body))
}

// Codex finds a model by the start of its name and takes a listed one for the whole list, so this is neither.
const MODEL = {
  slug: 'stub-hidden', display_name: 'Stub', supported_reasoning_levels: [], shell_type: 'disabled', visibility: 'hide', supported_in_api: false,
  priority: 1000, support_verbosity: false, truncation_policy: { mode: 'bytes', limit: 10_000 }, experimental_supported_tools: [], base_instructions: 'Stub',
}

/** What a server answers to what Codex asks by itself. */
function startupAnswers(base: string, models: readonly object[] = [MODEL]): Map<string, object> {
  // Codex takes an https origin alone. This one is the stub's, so there is no other place it could be sent to.
  const account = { id: ACCOUNT, workspace_backend_origin: base.replace('http:', 'https:'), account_routing_override: 'NO_CONSTRAINT' }
  return new Map<string, object>([
    ['GET /v1/models', { models }],
    ['GET /api/codex/accounts/check', { accounts: [account], account_ordering: [ACCOUNT], default_account_id: ACCOUNT }],
    ['GET /api/codex/settings/user', { commit_attribution_enabled: false }],
    ['GET /api/codex/config/bundle', { config_toml: { enterprise_managed: [] }, requirements_toml: { enterprise_managed: [] } }],
  ])
}

function parsed(body: string): Record<string, unknown> | null {
  try {
    return JSON.parse(body) as Record<string, unknown> | null
  } catch {
    return null
  }
}

/** The one output item of a step. */
function itemOf(step: Exclude<Step, { status: number } | { hold: true } | { events: unknown }>, n: number): object {
  const call = (name: string, args: object) => ({ type: 'function_call', call_id: `c${n}`, name, arguments: JSON.stringify(args) })
  if ('exec' in step) return call('exec_command', { cmd: step.exec, yield_time_ms: step.yieldMs ?? YIELD_MS, ...(step.login ? { login: true } : {}) })
  if ('js' in step) return { type: 'custom_tool_call', call_id: `c${n}`, name: 'exec', input: step.js }
  if ('call' in step) return call(step.call, step.args)
  return { type: 'message', role: 'assistant', id: `m${n}`, content: [{ type: 'output_text', text: step.text }] }
}

export async function startStub(o: StubOptions = {}): Promise<CodexStub> {
  const { script = [] } = o
  let steps = 0
  /** Of the access token it takes. */
  let access: string | null = null
  let held: (() => void)[] = []

  function answer(body: StubRequest, res: ServerResponse): void {
    const n = ++steps
    const step = typeof script === 'function' ? script(body, n) : script[n - 1] ?? { text: 'done.' }
    if ('hold' in step) {
      held.push(() => answer(body, res))
      return
    }
    if ('status' in step) return json(res, step.status, step.body, o.headers)
    const response = { id: `r${n}`, ...(o.served ? { model: o.served } : {}) }
    const send = (event: StreamEvent) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    const served = o.served ? { 'openai-model': o.served } : {}
    res.writeHead(200, { 'content-type': 'text/event-stream', ...served, ...o.headers })
    // A real Codex draws what only the server causes (a turn failed on a safety policy, #5653) from the server's own
    // events alone, so captures need them streamed as given, with none of the stub's around them.
    if ('events' in step) {
      for (const event of step.events) send(event)
      res.end()
      return
    }
    send({ type: 'response.created', response })
    send({ type: 'response.output_item.done', item: itemOf(step, n) })
    send({ type: 'response.completed', response: { ...response, usage: USAGE } })
    res.end()
  }

  function refresh(text: string, res: ServerResponse): void {
    const brought = String(parsed(text)?.refresh_token)
    const known = codex.refreshes === 0 ? brought.startsWith(refreshToken(0)) : brought === refreshToken(codex.refreshes)
    if (o.refresh === 'reused' || !known) {
      codex.refused++
      return json(res, 401, { error: { code: 'refresh_token_reused' } })
    }
    codex.tokens.first ??= sha256(brought)
    const n = ++codex.refreshes
    const exp = nowS() + HOUR_S
    const token = jwt(exp)
    access = sha256(token)
    codex.tokens.given.push(access)
    json(res, 200, { id_token: jwt(exp), access_token: token, refresh_token: refreshToken(n) })
    o.onRefresh?.()
  }

  const server = createServer((req, res) => {
    const asked = `${req.method} ${req.url}`
    if (asked === `GET ${TOKENS}`) return json(res, 200, codex.tokens)
    const note = () => codex.other.push(asked.replace(/(?<=\?.*)=[^&]*/g, '='))
    if (startup) note()
    const unanswered = (status: number) => {
      if (!startup) note()
      json(res, status, {})
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString()
      if (asked === 'POST /oauth/token') return refresh(text, res)
      const own = startup?.get(asked.split('?')[0]!)
      const model = asked === 'POST /v1/responses'
      const token = broughtBy(req)
      const refused = o.needsToken === true && (access === null || token !== access)
      if (model || token !== null) codex.tokens.asked.push({ sha256: token, given: codex.refreshes, model, taken: (model || own !== undefined) && !refused })
      if (own === undefined && !model) return unanswered(404)
      if (refused) return json(res, 401, { error: { message: 'unauthorized' } })
      if (own !== undefined) return json(res, 200, own, 'models' in own ? { etag: '"stub"' } : {})
      const body = parsed(text)
      if (!Array.isArray(body?.input)) return unanswered(400)
      codex.requests.push(body as StubRequest)
      answer(body as StubRequest, res)
    })
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const startup = o.startup === 'as-server' ? startupAnswers(base, o.models) : undefined

  const codex: CodexStub = {
    stub: { base, oauth: o.needsToken === true || o.refresh !== undefined },
    requests: [], refreshes: 0, refused: 0, other: [], tokens: { asked: [], given: [] },
    revoke: () => { access = null },
    release: () => {
      const now = held
      held = []
      for (const go of now) go()
    },
    close: () => new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
  return codex
}

const RING = 'harness device notify "Stub ask" --waiting'
const CLOSE = 'harness device notify --done all'

/** A message a person wrote. Codex gives the model AGENTS.md as a user message too. */
function fromPerson(item: Record<string, unknown>): boolean {
  if (item.type !== 'message' || item.role !== 'user') return false
  const first = Array.isArray(item.content) ? (item.content[0] as { text?: unknown } | undefined)?.text : item.content
  return !String(first).startsWith('# AGENTS.md instructions')
}

/** The free pass's agent: rings in turn 1 from code mode, closes in turn 2 by a direct call, and ends each turn with a
 *  text. It keeps nothing between requests, so one stub serves a whole pass. */
export function passScript(body: StubRequest): Step {
  const turn = body.input.filter(fromPerson).length
  const since = body.input.slice(body.input.findLastIndex(fromPerson) + 1)
  if (since.some((item) => String(item.type).endsWith('_call_output'))) return { text: 'Stub answer' }
  return turn > 1 ? { exec: CLOSE } : { js: `text(JSON.stringify(await tools.exec_command({ cmd: ${JSON.stringify(RING)} })))` }
}
