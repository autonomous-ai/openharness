/**
 * Connected services, against fake services (testing/connectorServers.ts) in a throwaway home: never a
 * real provider, ~/.claude or ~/.codex.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashOf } from '../log.js'
import { managedNodePath } from '../nodeRuntime.js'
import { resetDiscoveryForTests } from '../codexProfileDiscovery.js'
import { FakeGateway, FakeService, saving } from '../../testing/connectorServers.js'
import { bridgeKey, harnessKey, resetProfileCache, sync, syncProfileHome } from './agents.js'
import { createBridge } from './bridge.js'
import { CATALOG, services } from './catalog.js'
import { addApiKey, addCustom, cards, customCode, disconnect, finish, Flows, signInFor } from './connect.js'
import * as gateway from './gateway.js'
import { LocalSignIn, probe, refresh as oauthRefresh, SignInError, type SignIn } from './oauth.js'
import { forgetPage, PAGE_BUILD, PageServer, rememberPage, runningPage } from './page.js'
import { keepAlive, KEEP_ALIVE_S, refresh } from './renew.js'
import { call, OFFICIAL_HOSTS } from './call.js'
import { connectionsCommand } from './command.js'
import { ConnectorError, readPrivate, Store, writePrivate, type Client, type Token } from './store.js'
import { CONNECTOR_LINES } from './connectorLines.js'
import { ICONS } from './generated/icons.js'

// Who is calling answers at once, asked where the bridge asks it by default: the real lookup is lsof, which on a busy Mac passes
// its limit, and the answer is then a 503 to try again (#6138). lib/peerAccount.spec.ts tests the lookup.
vi.mock('../peerAccount.js', async (original) => ({ ...await original<typeof import('../peerAccount.js')>(), peerIsThisAccount: async () => true }))

let home: string
let env: NodeJS.ProcessEnv
let vault: Store
const closers: (() => void)[] = []
/** Another program's words: long, with markup and a stack line. They reach no answer, flow or log (#5366). */
const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'.repeat(30).slice(0, 2000)
/** What a grant that is gone says, wherever it is thrown (#5378). */
const GRANT_GONE = 'This account needs to be connected again in Connections.'

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'connectors-'))
  env = { HOME: home, PATH: '', XDG_CONFIG_HOME: join(home, '.config'), CODEX_HOME: join(home, '.codex'), HARNESS_CONNECTIONS_PORT: '51793' }
  vault = new Store(join(home, '.harness', 'connections'), env)
  // Signed out of Harness whatever this computer is, unless a test signs in to a fake gateway.
  gateway.backend.signedIn = () => false
})
const signedInHere = gateway.backend.signedIn
afterEach(() => { gateway.backend.signedIn = signedInHere; while (closers.length) closers.pop()!(); rmSync(home, { recursive: true, force: true }) })

/** console.warn, silenced and watched for this test alone. */
function warnings() {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  onTestFinished(() => warn.mockRestore())
  return warn
}

async function service(): Promise<FakeService> {
  const fake = await new FakeService().start()
  closers.push(() => fake.close())
  return fake
}

/** The browser: the service redirects it to this computer's 127.0.0.1 callback. */
async function signIn(fake: FakeService, forge = false): Promise<[Token, Client | undefined]> {
  const flow = new LocalSignIn(vault, fake.base + '/mcp')
  let url = (await flow.prepare())!
  if (forge) url = url.replace('state=', 'state=forged')
  void fetch(url).then(answer => answer.text()).catch(() => undefined)
  return [await flow.wait(), flow.client]
}

describe('signing in from this computer (MCP OAuth)', () => {
  it('registers this computer once, uses PKCE and saves a renewable token', async () => {
    const fake = await service()
    await finish(vault, 'linear', ...await signIn(fake), undefined, env)
    const saved = vault.token('linear')!
    expect(saved).toMatchObject({ source: 'dcr', refresh_token: 'refresh-1', mcp_entry: { url: fake.base + '/mcp', headers: { Authorization: 'Bearer access-1' } } })
    expect(fake.registered[0]).toMatchObject({ token_endpoint_auth_method: 'none' })
    expect(String((fake.registered[0].redirect_uris as string[])[0])).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    for (const name of ['tokens.json', 'clients.json']) expect(statSync(join(vault.root, name)).mode & 0o777).toBe(0o600)
    await signIn(fake)
    // Once for each callback address: its ports are shared by the whole computer, so another program can hold the first one's by now.
    const addresses = new Set(fake.registered.map(({ redirect_uris }) => String(redirect_uris)))
    expect(fake.registered).toHaveLength(addresses.size)
  })

  it('a code the service refuses for invalid_grant while signing in says the sign-in did not finish, not Reconnect (#5378)', async () => {
    const fake = await service()
    fake.refusals = ['invalid_grant']
    const refused = await signIn(fake).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(SignInError)
    expect(refused).toMatchObject({ kind: 'sign_in_failed', code: 'HTTP_400', message: 'The sign-in did not finish. Try again.' })
    expect(fake.tokenForms.map((form) => form.grant_type)).toEqual(['authorization_code'])
  })

  it('signs in to a server that answers its handshake to anyone but says it is protected', async () => {
    const fake = await service()
    fake.openHandshake = true
    expect(await probe(fake.base + '/mcp')).toMatchObject({ kind: 'oauth' })
    await finish(vault, 'fo', ...await signIn(fake), undefined, env)
    expect(vault.token('fo')).toMatchObject({ source: 'dcr', mcp_entry: { headers: { Authorization: 'Bearer access-1' } } })
  })

  it('refuses a callback for another sign-in', async () => {
    const fake = await service()
    await expect(signIn(fake, true)).rejects.toThrow('could not be confirmed')
    expect(vault.tokens()).toEqual({})
  })

  it('finishes with the redirect a phone caught in its own browser, and only that address', async () => {
    const fake = await service()
    const flows = new Flows(vault, env)
    const { flow, authorize_url } = await flows.start('linear', new LocalSignIn(vault, fake.base + '/mcp'))
    // The phone's browser follows the service to this computer's 127.0.0.1 address, which it cannot reach.
    const caught = (await fetch(authorize_url!, { redirect: 'manual' })).headers.get('location')!
    const port = Number(new URL(caught).port)
    expect(() => flows.deliver(flow, caught.replace(`:${port}/`, `:${port + 1}/`))).toThrow('not the sign-in address')
    expect(() => flows.deliver(flow, caught.replace('/callback', '/elsewhere'))).toThrow('not the sign-in address')
    expect(() => flows.deliver('gone', caught)).toThrow('ended')
    expect(flows.deliver(flow, caught)).toEqual({ connector: 'linear', state: 'pending' })
    await vi.waitFor(() => expect(flows.get(flow).state).toBe('connected'))
    expect(vault.token('linear')).toMatchObject({ source: 'dcr', mcp_entry: { headers: { Authorization: 'Bearer access-1' } } })
    expect(() => flows.deliver(flow, caught)).toThrow('ended')
  })

  it('answers the favicon on its callback with no content, and logs any other stray address (#5437)', async () => {
    const fake = await service()
    const flows = new Flows(vault, env)
    const { flow, authorize_url } = await flows.start('linear', new LocalSignIn(vault, fake.base + '/mcp'))
    const caught = new URL((await fetch(authorize_url!, { redirect: 'manual' })).headers.get('location')!)
    const warn = warnings()
    const icon = await fetch(`${caught.origin}/favicon.ico`)
    expect(icon.status).toBe(204)
    expect(await icon.text()).toBe('')
    expect((await fetch(`${caught.origin}/elsewhere?code=x`)).status).toBe(404)
    expect(warn.mock.calls.map(call => String(call[0]))).toEqual(['[connections] callback answered 404: no route'])
    flows.deliver(flow, caught.href)
    await vi.waitFor(() => expect(flows.get(flow).state).toBe('connected'))
  })
})

describe('a new sign-in to a service that is connected (#6396)', () => {
  let fake: FakeService
  beforeEach(async () => { fake = await service() })

  const browse = (url: string) => { void fetch(url).then(answer => answer.text()).catch(() => undefined) }

  /** Connect pressed, left at the service's page until the test opens [url]. Flows of its own: another program's press. */
  async function press(flows = new Flows(vault, env)) {
    const signIn = new LocalSignIn(vault, fake.base + '/mcp')
    const { flow, authorize_url } = await flows.start('linear', signIn)
    const { client_id, redirect_uri, state } = Object.fromEntries(new URL(authorize_url!).searchParams)
    closers.push(() => signIn.deliver(`${redirect_uri}?error=access_denied`))
    const ends = (as: { state: string, error?: string }) => vi.waitFor(() => expect(flows.get(flow)).toMatchObject(as), { timeout: 5_000 })
    return { url: authorize_url!, client_id, redirect_uri, state, ends }
  }

  async function connect() {
    const pressed = await press()
    browse(pressed.url)
    await pressed.ends({ state: 'connected' })
    return pressed
  }

  /** Another program on the address a sign-in used, so the next one registers anew. */
  async function hold({ redirect_uri }: { redirect_uri: string }) {
    const other = createServer()
    closers.push(() => other.close())
    // An error is a program that has it already: held all the same.
    await new Promise<void>(resolve => { other.once('error', () => resolve()).listen(Number(new URL(redirect_uri).port), '127.0.0.1', () => resolve()) })
  }

  /** The saved connection renews, as the client its grant belongs to. */
  async function renewsAs(client_id: string) {
    expect(await refresh(vault, 'linear', true)).toMatchObject({ access_token: 'access-2' })
    expect(fake.tokenForms.at(-1)).toMatchObject({ grant_type: 'refresh_token', client_id })
  }

  it.each([1, 2])('pressed %i time(s) and left: the connection still renews', async (presses) => {
    const { client_id } = await connect()
    const flows = new Flows(vault, env)
    for (let n = 0; n < presses; n++) await press(flows)
    // The first press holds its address, so the second registered anew.
    expect(fake.registered.length).toBeGreaterThanOrEqual(presses)
    await renewsAs(client_id)
  })

  it('pressed once and left while another program holds the first address: the connection still renews', async () => {
    const connected = await connect()
    await hold(connected)
    expect((await press()).client_id).not.toBe(connected.client_id)
    await renewsAs(connected.client_id)
  })

  it.each(['sign_in_cancelled', 'sign_in_failed'] as const)('registered anew and refused (%s): the connection still renews', async (kind) => {
    const connected = await connect()
    await hold(connected)
    const { url, redirect_uri, state, ends } = await press()
    if (kind === 'sign_in_failed') fake.refusals = ['invalid_grant']
    browse(kind === 'sign_in_failed' ? url : `${redirect_uri}?${new URLSearchParams({ error: 'access_denied', state })}`)
    await ends({ state: 'failed', error: CONNECTOR_LINES[kind] })
    await renewsAs(connected.client_id)
  })

  it('registered anew and finished: the new connection replaces the old and renews with its own client', async () => {
    const old = await connect()
    await hold(old)
    const { client_id } = await connect()
    expect(client_id).not.toBe(old.client_id)
    await renewsAs(client_id)
  })

  it.each([['second', [0, 1]], ['first', [1, 0]]])('two at once, the one pressed %s finishing last: that one stands and renews', async (_, order) => {
    const pressed = [await press(), await press()]
    expect(fake.registered).toHaveLength(2)
    for (const n of order) { browse(pressed[n].url); await pressed[n].ends({ state: 'connected' }) }
    await renewsAs(pressed[order[1]].client_id)
  })

  it('a renewal that comes while the connection is being saved waits, and renews the new one', async () => {
    const { client_id } = await connect()
    saving(vault, 'linear')
    await renewsAs(client_id)
  })

  it('a renewal asks the service without holding the lock', async () => {
    await connect()
    const held: boolean[] = [], real = fetch
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => { held.push(existsSync(join(vault.root, '.lock'))); return real(url, init) })
    onTestFinished(() => fetched.mockRestore())
    await refresh(vault, 'linear', true)
    expect(held).toEqual([false])
  })
})

describe('a sign-in whose save throws (#5402)', () => {
  /** A sign-in the service has already finished: its token is ready at once. */
  const finished = (): SignIn => ({ prepare: async () => 'https://service.example/authorize', wait: async () => ({ access_token: 'tok-5402' }) })
  const savesThrow = (error: Error) => { vault.save = () => { throw error } }
  const PATH_ERROR = Object.assign(new Error("EACCES: permission denied, open '/private/secret-5402/tokens.json'"), { code: 'EACCES' })

  async function ends(saveError: Error | null, signIn: SignIn = finished()): Promise<{ state: string, error: string, said: string[], unhandled: unknown[] }> {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      if (saveError) savesThrow(saveError)
      const flows = new Flows(vault, env)
      const { flow } = await flows.start('linear', signIn)
      await vi.waitFor(() => expect(flows.get(flow).state).not.toBe('pending'))
      // Node reports an unhandled rejection after the microtasks drain: let two turns pass.
      for (let n = 0; n < 2; n++) await new Promise(resolve => setImmediate(resolve))
      expect(flows.pending).toBe(false)
      return { ...flows.get(flow), said: warn.mock.calls.map(([line]) => String(line)), unhandled }
    } finally { warn.mockRestore(); process.off('unhandledRejection', onUnhandled) }
  }

  it('ends failed with the fixed line, logged by its code alone, with no unhandled rejection', async () => {
    const ended = await ends(PATH_ERROR)
    expect(ended).toMatchObject({ state: 'failed', error: 'The sign-in did not finish. Try again.' })
    expect(ended.said).toEqual(['[connections] a sign-in could not be saved: EACCES'])
    expect(ended.said.join('\n')).not.toContain('secret-5402')
    expect(ended.said.join('\n')).not.toContain('permission denied')
    expect(ended.unhandled).toEqual([])
  })

  it('ends failed with a ConnectorError\'s own line', async () => {
    const ended = await ends(new ConnectorError('lock_busy'))
    expect(ended).toMatchObject({ state: 'failed', error: CONNECTOR_LINES.lock_busy })
    expect(ended.said).toEqual(['[connections] a sign-in could not be saved: ConnectorError'])
    expect(ended.unhandled).toEqual([])
  })

  it('a sign-in whose wait throws at once ends failed with its own line, and logs nothing', async () => {
    const throwsAtOnce: SignIn = { prepare: async () => 'https://service.example/authorize', wait: () => { throw new ConnectorError('sign_in_cancelled') } }
    const ended = await ends(null, throwsAtOnce)
    expect(ended).toMatchObject({ state: 'failed', error: CONNECTOR_LINES.sign_in_cancelled })
    expect(ended.said).toEqual([])
    expect(ended.unhandled).toEqual([])
  })

  it('lets the page close after 15 quiet minutes', async () => {
    const page = new PageServer(vault, env)
    await page.listen()
    closers.push(() => page.close())
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    try {
      savesThrow(PATH_ERROR)
      await page.flows.start('linear', finished())
      let closed = false
      void page.serveUntilIdle().then(() => { closed = true })
      await vi.advanceTimersByTimeAsync(15 * 60_000 + 2_000)
      expect(page.server.listening).toBe(false)
      expect(closed).toBe(true)
    } finally { vi.useRealTimers(); warn.mockRestore() }
  })
})

describe('a bridge key another account heard', () => {
  it('opens nothing: the same answer as an unknown key, and the service is never called', async () => {
    const vault = new Store(mkdtempSync(join(tmpdir(), 'bridge-peer-')), {})
    const key = bridgeKey(vault)
    const asked: unknown[] = []
    const bridge = createBridge(vault, { key: () => key, peerAccount: async (socket) => { asked.push(socket); return false } })
    await new Promise<void>(resolve => { bridge.listen(0, '127.0.0.1', resolve) })
    try {
      const port = (bridge.address() as AddressInfo).port
      const heard = await fetch(`http://127.0.0.1:${port}/${key}/linear/mcp`, { method: 'POST', body: '{}' })
      const unknown = await fetch(`http://127.0.0.1:${port}/wrong/linear/mcp`, { method: 'POST', body: '{}' })
      expect(heard.status).toBe(404)
      expect(await heard.text()).toBe(await unknown.text())
      // Only a request with the right key asks who is calling: a stranger cannot make the bridge run lsof.
      expect(asked).toHaveLength(1)
    } finally { bridge.closeAllConnections(); bridge.close(); rmSync(vault.root, { recursive: true, force: true }) }
  })
})

describe('a bridge key whose caller could not be looked up in time', () => {
  it('is told to retry, never that the key is unknown', async () => {
    const vault = new Store(mkdtempSync(join(tmpdir(), 'bridge-late-')), {})
    const key = bridgeKey(vault)
    const bridge = createBridge(vault, { key: () => key, peerAccount: async () => 'unanswered' })
    await new Promise<void>(resolve => { bridge.listen(0, '127.0.0.1', resolve) })
    try {
      const port = (bridge.address() as AddressInfo).port
      const late = await fetch(`http://127.0.0.1:${port}/${key}/linear/mcp`, { method: 'POST', body: '{}' })
      expect(late.status).toBe(503)
      expect(late.headers.get('retry-after')).toBe('1')
      expect(await late.json()).toMatchObject({ error: { message: expect.stringContaining('in time') } })
    } finally { bridge.closeAllConnections(); bridge.close(); rmSync(vault.root, { recursive: true, force: true }) }
  })
})

describe('the bridge', () => {
  let fake: FakeService
  let port: number
  let key: string

  beforeEach(async () => {
    fake = await service()
    await finish(vault, 'linear', ...await signIn(fake), undefined, env)
    key = bridgeKey(vault)
    const bridge = createBridge(vault, { key: () => String(vault.file('bridge.json').key) })
    await new Promise<void>(resolve => bridge.listen(0, '127.0.0.1', resolve))
    port = (bridge.address() as { port: number }).port
    closers.push(() => { bridge.close(); bridge.closeAllConnections() })
  })

  function post(path: string, headers: Record<string, string> = {}): Promise<{ status: number, headers: Record<string, unknown>, body: string }> {
    const body = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
    return new Promise((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        Authorization: 'Bearer agent-supplied', 'Content-Length': Buffer.byteLength(body), ...headers } }, response => {
        const chunks: Buffer[] = []
        response.on('data', chunk => chunks.push(chunk)).on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks).toString() }))
      })
      request.on('error', reject).end(body)
    })
  }

  it('gives the agent the service without the agent ever holding its token', async () => {
    const answer = await post(`/${key}/linear/mcp`)
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.body).result).toEqual({ ok: true })
    expect(answer.headers['mcp-session-id']).toBe('session-1')
    expect(fake.seen.at(-1)!.auth).toBe('Bearer access-1')
    const stream = await post(`/${key}/linear/mcp?stream=1`)
    expect(stream.body.match(/data:/g)).toHaveLength(3)
  })

  it('refuses strangers and web pages', async () => {
    const warn = warnings()
    const before = fake.seen.length
    expect((await post('/wrong-key/linear/mcp')).status).toBe(404)
    expect((await post(`/${key}/linear/mcp`, { Origin: 'https://evil.example' })).status).toBe(403)
    expect((await post(`/${key}/notion/mcp`)).status).toBe(404)
    expect(fake.seen).toHaveLength(before)
    expect(warn.mock.calls.map(call => String(call[0]))).toEqual([
      '[connections] bridge answered 404: unknown address', '[connections] bridge answered 403: not local',
      '[connections] bridge answered 404: not connected'])
  })

  it('renews a token about to expire before the request, and once after an early revocation', async () => {
    vault.save('linear', { ...vault.token('linear')!, expires_at: Math.floor(Date.now() / 1000) + 60 })
    expect((await post(`/${key}/linear/mcp`)).status).toBe(200)
    expect(fake.seen.at(-1)!.auth).toBe('Bearer access-2')
    expect(vault.token('linear')).toMatchObject({ access_token: 'access-2', refresh_token: 'refresh-2' })
    fake.access = 'access-7'
    fake.refresh = 'refresh-2'
    expect((await post(`/${key}/linear/mcp`)).status).toBe(200)
    expect(vault.token('linear')!.access_token).toBe('access-8')
  })

  it('turns a revoked grant into Reconnect, never the service\'s own sign-in challenge', async () => {
    vault.save('linear', { ...vault.token('linear')!, expires_at: Math.floor(Date.now() / 1000) + 60 })
    fake.revoked = true
    const warn = warnings()
    const answer = await post(`/${key}/linear/mcp`)
    expect(answer.status).toBe(401)
    expect(answer.headers['www-authenticate']).toBeUndefined()
    expect(JSON.parse(answer.body).error.message).toContain('connected again')
    // One line, its reason the renewal's kind: never the service's name or the agent's address (#5437).
    expect(warn.mock.calls.map(call => String(call[0])).filter(line => line.includes(' answered '))).toEqual(['[connections] bridge answered 401: grant_gone'])
    expect(vault.status('linear', 'Linear', vault.token('linear')).state).toBe('reconnect')
  })

  it('logs a refused renewal by the service\'s hash and the refusal\'s kind, never the service\'s words', async () => {
    vault.save('linear', { ...vault.token('linear')!, expires_at: Math.floor(Date.now() / 1000) + 60 })
    fake.revoked = true
    const issuer = vault.token('linear')!.issuer!
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(refresh(vault, 'linear')).rejects.toThrow('connected again')
      const said = warn.mock.calls.map(([line]) => String(line)).find(line => line.includes('refused to renew'))
      expect(said).toMatch(new RegExp(`^\\[connections\\] linear: ${hashOf(issuer)} refused to renew it \\(SignInError HTTP_400, issued \\d{4}-`))
      expect(said).not.toContain(issuer)
      expect(said).not.toContain('invalid_grant')
      expect(said).not.toContain('refresh-1')
    } finally { warn.mockRestore() }
  })

  it('tells a renewal this computer cannot ask for from the service\'s refusal, by its code', async () => {
    vault.save('linear', { ...vault.token('linear')!, issuer: 'https://unregistered.example', expires_at: Math.floor(Date.now() / 1000) + 60 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(refresh(vault, 'linear')).rejects.toThrow('connected again')
      const said = warn.mock.calls.map(([line]) => String(line)).find(line => line.includes('refused to renew'))
      expect(said).toMatch(new RegExp(`^\\[connections\\] linear: ${hashOf('https://unregistered.example')} refused to renew it \\(SignInError NO_CLIENT_OR_REFRESH_TOKEN, issued \\d{4}-`))
    } finally { warn.mockRestore() }
  })

  it('logs a custom server\'s refused renewal as custom: its code is made from the name the person gave it', async () => {
    vault.save('sentinel-server', { ...vault.token('linear')!, source: 'custom', label: 'Sentinel server', expires_at: Math.floor(Date.now() / 1000) + 60 })
    fake.revoked = true
    const issuer = vault.token('sentinel-server')!.issuer!
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(refresh(vault, 'sentinel-server')).rejects.toThrow('connected again')
      const said = warn.mock.calls.map(([line]) => String(line)).find(line => line.includes('refused to renew'))
      expect(said).toMatch(new RegExp(`^\\[connections\\] custom: ${hashOf(issuer)} refused to renew it \\(SignInError HTTP_400, issued \\d{4}-`))
      expect(said).not.toMatch(/sentinel/i)
    } finally { warn.mockRestore() }
  })

  it('a revoked grant is grant_gone through oauth\'s refresh: asked once, not again without the resource (#5378)', async () => {
    vault.save('linear', { ...vault.token('linear')!, expires_at: Math.floor(Date.now() / 1000) + 60 })
    fake.revoked = true
    const fetched = vi.spyOn(globalThis, 'fetch')
    try {
      const refused = await oauthRefresh(vault.token('linear')!, vault.client(fake.base)).catch((error: unknown) => error)
      expect(refused).toBeInstanceOf(SignInError)
      expect(refused).toMatchObject({ kind: 'grant_gone', code: 'HTTP_400', message: GRANT_GONE })
      expect(fetched.mock.calls.filter(([url]) => String(url).endsWith('/token'))).toHaveLength(1)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        await expect(refresh(vault, 'linear')).rejects.toMatchObject({ kind: 'grant_gone', message: GRANT_GONE })
      } finally { warn.mockRestore() }
      expect(vault.status('linear', 'Linear', vault.token('linear')).state).toBe('reconnect')
    } finally { fetched.mockRestore() }
  })

  it('a renewal the service refuses for invalid_grant is grant_gone, and marks the connection for Reconnect (#5378)', async () => {
    vault.save('linear', { ...vault.token('linear')!, expires_at: Math.floor(Date.now() / 1000) + 60 })
    fake.refusals = ['invalid_grant']
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(refresh(vault, 'linear')).rejects.toMatchObject({ kind: 'grant_gone', code: undefined, message: GRANT_GONE })
    } finally { warn.mockRestore() }
    expect(fake.tokenForms.at(-1)).toMatchObject({ grant_type: 'refresh_token' })
    expect(vault.token('linear')!.needs_reconnect).toBe(true)
  })

  it('a renewal refused for anything but invalid_grant is no_token, asked again without the resource, never Reconnect (#5378)', async () => {
    vault.save('linear', { ...vault.token('linear')!, expires_at: Math.floor(Date.now() / 1000) + 60 })
    const asked = fake.tokenForms.length
    fake.refusals = ['invalid_target', 'invalid_target']
    await expect(oauthRefresh(vault.token('linear')!, vault.client(fake.base))).rejects.toMatchObject({ kind: 'no_token', code: 'HTTP_400' })
    expect(fake.tokenForms.slice(asked).map((form) => form.resource)).toEqual([fake.base + '/mcp', undefined])
    // Refused once, then answered: the bridge's request goes through on the renewed token.
    fake.refusals = ['invalid_target']
    const answer = await post(`/${key}/linear/mcp`)
    expect(answer.status).toBe(200)
    expect(fake.seen.at(-1)!.auth).toBe('Bearer access-2')
    expect(fake.tokenForms.slice(asked + 2).map((form) => form.resource)).toEqual([fake.base + '/mcp', undefined])
    expect(vault.token('linear')).toMatchObject({ access_token: 'access-2' })
    expect(vault.token('linear')!.needs_reconnect).toBeUndefined()
  })

  it('a renewal refused twice for anything but invalid_grant leaves the connection unmarked, through renew (#5378)', async () => {
    vault.save('linear', { ...vault.token('linear')!, expires_at: Math.floor(Date.now() / 1000) + 60 })
    const asked = fake.tokenForms.length
    fake.refusals = ['invalid_target', 'invalid_target']
    await expect(refresh(vault, 'linear')).rejects.toMatchObject({ kind: 'no_token', code: 'HTTP_400', message: 'The service did not issue a token.' })
    expect(fake.tokenForms.slice(asked).map((form) => form.resource)).toEqual([fake.base + '/mcp', undefined])
    expect(vault.token('linear')!.needs_reconnect).toBeUndefined()
  })

  it('a refresh this computer cannot ask for is grant_gone, by its own code (#5378)', async () => {
    await expect(oauthRefresh({ ...vault.token('linear')!, issuer: 'https://unregistered.example' }, undefined))
      .rejects.toMatchObject({ kind: 'grant_gone', code: 'NO_CLIENT_OR_REFRESH_TOKEN' })
  })

  // A renewal saves the service's answer as a `dcr` token and keeps only the label (#5401).
  it('still logs a custom server as custom once a renewal has saved it as dcr', async () => {
    vault.save('sentinel-server', { ...vault.token('linear')!, source: 'custom', label: 'Sentinel server', expires_at: Math.floor(Date.now() / 1000) + 60 })
    await refresh(vault, 'sentinel-server')
    expect(vault.token('sentinel-server')).toMatchObject({ source: 'dcr', label: 'Sentinel server' })
    fake.revoked = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(refresh(vault, 'sentinel-server', true)).rejects.toMatchObject({ kind: 'grant_gone', message: GRANT_GONE })
      const said = warn.mock.calls.map(([line]) => String(line)).find(line => line.includes('refused to renew'))
      expect(said).toMatch(/^\[connections\] custom: [0-9a-f]{8} refused to renew it/)
      expect(said).not.toMatch(/sentinel/i)
    } finally { warn.mockRestore() }
  })

  it('keeps a self-signed-in connection alive when it has gone unrenewed for a day, used or not', async () => {
    const now = Math.floor(Date.now() / 1000)
    vault.save('linear', { ...vault.token('linear')!, obtained_at: now - 3600, expires_at: now + 3600 })
    expect(await keepAlive(vault, KEEP_ALIVE_S)).toEqual({})
    expect(vault.token('linear')!.access_token).toBe('access-1')
    vault.save('linear', { ...vault.token('linear')!, obtained_at: now - KEEP_ALIVE_S - 1 })
    expect(await keepAlive(vault, KEEP_ALIVE_S)).toEqual({})
    expect(vault.token('linear')).toMatchObject({ access_token: 'access-2', refresh_token: 'refresh-2' })
    expect(vault.token('linear')!.obtained_at).toBeGreaterThanOrEqual(now)
    // Left alone: a connection already waiting for Reconnect, and the gateway's, which the gateway keeps.
    vault.save('linear', { ...vault.token('linear')!, obtained_at: now - KEEP_ALIVE_S - 1, needs_reconnect: true })
    vault.save('github', { access_token: 'gho', refresh: true, source: 'gateway', obtained_at: now - KEEP_ALIVE_S - 1, expires_at: now + 60 })
    expect(await keepAlive(vault, KEEP_ALIVE_S)).toEqual({})
    expect(vault.token('linear')!.access_token).toBe('access-2')
    // A refusal is reported, not thrown.
    vault.save('linear', { ...vault.token('linear')!, needs_reconnect: false })
    fake.revoked = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try { expect(Object.keys(await keepAlive(vault, KEEP_ALIVE_S))).toEqual(['linear']) } finally { warn.mockRestore() }
  })
})

describe('key-only connections for the cloud agents', () => {
  let port: number
  let key: string
  let agentKey: string
  const seen: { method: string, url: string, auth: string, body: string }[] = []
  let status = 200
  let api: string

  beforeEach(async () => {
    seen.length = 0
    status = 200
    const upstream = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', chunk => chunks.push(chunk)).on('end', () => {
        seen.push({ method: request.method!, url: request.url!, auth: String(request.headers.authorization), body: Buffer.concat(chunks).toString() })
        response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }))
      })
    })
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
    api = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`
    closers.push(() => { upstream.close(); upstream.closeAllConnections() })
    key = harnessKey(vault)
    agentKey = bridgeKey(vault)
    const bridge = createBridge(vault, { key: () => String(vault.file('bridge.json').key), harnessKey: () => String(vault.file('harness-key.json').key) })
    await new Promise<void>(resolve => bridge.listen(0, '127.0.0.1', resolve))
    port = (bridge.address() as { port: number }).port
    closers.push(() => { bridge.close(); bridge.closeAllConnections() })
  })

  const send = (method: string, path: string, body?: string) => fetch(`http://127.0.0.1:${port}${path}`, { method, body, headers: body ? { 'Content-Type': 'application/json' } : {} })

  it('saves a key only for Harness, never in an agent\'s MCP configuration', async () => {
    expect(await addApiKey(vault, { name: 'Devin', url: `${api}/ignored/path?q=1`, key: 'cog_secret' }, env)).toEqual({ connector: 'devin', state: 'connected' })
    expect(vault.token('devin')).toMatchObject({ access_token: 'cog_secret', api_entry: { origin: api }, transport: 'none', source: 'custom', label: 'Devin' })
    expect(JSON.stringify(await sync(vault, env))).not.toContain('devin')
    await expect(addApiKey(vault, { name: 'Devin', url: api, key: ' ' }, env)).rejects.toThrow('Paste the API key.')
    await expect(addApiKey(vault, { name: '', url: api, key: 'k' }, env)).rejects.toThrow('Give the service a name.')
    await expect(addApiKey(vault, { name: 'Bad', url: 'http://example.com', key: 'k' }, env)).rejects.toThrow('https://')
  })

  it('calls the API with the key, pinned to its origin, and lists connections without a secret', async () => {
    await addApiKey(vault, { name: 'Devin', url: api, key: 'cog_secret' }, env)
    await finish(vault, 'fo', { mcp_entry: { url: 'https://mcp.example.com/fo?key=hidden', headers: { 'X-API-Key': 'wak_secret' } } }, undefined, 'Fo', env)
    const answer = await send('POST', `/${key}/devin/api/v3/self?x=1`, '{"a":1}')
    expect(answer.status).toBe(200)
    expect(await answer.json()).toEqual({ ok: true })
    expect(seen.at(-1)).toEqual({ method: 'POST', url: '/v3/self?x=1', auth: 'Bearer cog_secret', body: '{"a":1}' })
    const listed = await (await send('GET', `/${key}/connections`)).text()
    expect(listed).not.toContain('secret')
    expect(listed).not.toContain('hidden')
    expect(JSON.parse(listed).connections).toEqual(expect.arrayContaining([
      { code: 'devin', name: 'Devin', mcp: null, api, state: 'connected' },
      { code: 'fo', name: 'Fo', mcp: 'https://mcp.example.com/fo', api: null, state: 'connected' },
    ]))
    // Its MCP address is not served: nothing an agent could use.
    expect((await send('POST', `/${key}/devin/mcp`, '{}')).status).toBe(404)
    expect((await send('GET', `/${key}/fo/api/v1/x`)).status).toBe(404)
    expect((await send('GET', `/wrong/devin/api/v3/self`)).status).toBe(404)
    expect((await send('GET', `/${key}/devin/other/v3/self`)).status).toBe(404)
    // The key in every agent's MCP entry reaches no API key and lists nothing.
    expect(JSON.stringify(await sync(vault, env))).not.toContain(key)
    expect((await send('GET', `/${agentKey}/connections`)).status).toBe(404)
    expect((await send('GET', `/${agentKey}/devin/api/v3/self`)).status).toBe(404)
    expect(seen.filter((call) => call.url.startsWith('/v3/self'))).toHaveLength(1)
  })

  it('adds a key from the command, read from stdin rather than the command line', async () => {
    const out: string[] = []
    const io = { out: (text: string) => { out.push(text) }, err: (text: string) => { out.push(text) } }
    expect(await connectionsCommand(['add-key', 'Cursor', api], io, vault, async () => 'key_secret')).toBe(0)
    expect(out.join('')).toContain('Connected Cursor as cursor.')
    expect(out.join('')).not.toContain('key_secret')
    expect(vault.token('cursor')).toMatchObject({ access_token: 'key_secret', api_entry: { origin: api } })
    expect(await connectionsCommand(['add-key', 'Cursor'], io, vault, async () => 'k')).toBe(2)
  })

  it('turns a refused key into Reconnect and an unreachable API into a retry', async () => {
    const warn = warnings()
    await addApiKey(vault, { name: 'Devin', url: api, key: 'cog_secret' }, env)
    status = 401
    const refused = await send('GET', `/${key}/devin/api/v3/self`)
    expect(refused.status).toBe(401)
    expect(((await refused.json()) as { error: { message: string } }).error.message).toContain('connected again')
    vault.save('devin', { ...vault.token('devin')!, api_entry: { origin: 'http://127.0.0.1:1' } })
    expect((await send('GET', `/${key}/devin/api/v3/self`)).status).toBe(502)
    // Each a line: a fixed tag, or the kind of the failed fetch, never the API's address or the connection's name (#5437).
    const lines = warn.mock.calls.map(call => String(call[0])).filter(line => line.includes(' answered '))
    expect(lines).toEqual(['[connections] bridge answered 401: key refused', expect.stringMatching(/^\[connections\] bridge answered 502: \w+/)])
    expect(lines.join('\n')).not.toMatch(/127\.0\.0\.1|devin|Devin|cog_secret/)
  })

  it('passes the API\'s own error answer on as it is, and logs it as the service\'s (#5437)', async () => {
    await addApiKey(vault, { name: 'Devin', url: api, key: 'cog_secret' }, env)
    const warn = warnings()
    status = 500
    expect((await send('GET', `/${key}/devin/api/v3/self`)).status).toBe(500)
    status = 200
    expect((await send('GET', `/${key}/devin/api/v3/self`)).status).toBe(200)
    expect(warn.mock.calls.map(call => String(call[0]))).toEqual(['[connections] bridge answered 500: the service'])
  })
})

describe('agent configs', () => {
  it('gives each agent the shim and keeps its own servers', async () => {
    const claude = join(home, '.claude.json')
    writeFileSync(claude, JSON.stringify({ numStartups: 3, mcpServers: { notion: { command: 'my-notion' } } }))
    const codex = join(home, '.codex', 'config.toml')
    mkdirSync(join(home, '.codex'))
    writeFileSync(codex, 'model = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "mine"\n')
    const opencode = join(home, '.config', 'opencode', 'opencode.json')
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true })
    writeFileSync(opencode, JSON.stringify({ model: 'opencode/muse' }))
    for (const code of ['linear', 'notion']) vault.save(code, { access_token: 'secret-' + code, source: 'dcr', mcp_entry: { url: `https://mcp.${code}.example/mcp`, headers: { Authorization: 'Bearer secret-' + code } } })
    vault.save('github', { access_token: 'secret-github', source: 'gateway' })
    expect(await sync(vault, env)).toEqual({ claude: ['linear'], codex: ['linear', 'notion'], opencode: ['linear', 'notion'] })
    const socket = join(vault.root, 'bridge.sock')
    const shim = (code: string) => [join(vault.root, 'mcp-shim.mjs'), '--socket', socket, code]
    const data = JSON.parse(readFileSync(claude, 'utf8'))
    expect(data.numStartups).toBe(3)
    expect(data.mcpServers.notion).toEqual({ command: 'my-notion' })
    expect(data.mcpServers.linear).toEqual({ type: 'stdio', command: managedNodePath(), args: shim('linear') })
    const toml = readFileSync(codex, 'utf8')
    expect(toml.startsWith('model = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "mine"\n')).toBe(true)
    expect(toml).toContain(`[mcp_servers.notion]\ncommand = ${JSON.stringify(managedNodePath())}\nargs = ${JSON.stringify(shim('notion'))}`)
    expect(JSON.parse(readFileSync(opencode, 'utf8')).mcp.linear).toEqual({ type: 'local', command: [managedNodePath(), ...shim('linear')], enabled: true })
    for (const path of [claude, codex, opencode]) expect(readFileSync(path, 'utf8')).not.toContain('secret-')
    vault.disconnect('linear')
    vault.disconnect('notion')
    await sync(vault, env)
    expect(JSON.parse(readFileSync(claude, 'utf8')).mcpServers).toEqual({ notion: { command: 'my-notion' } })
    expect(readFileSync(codex, 'utf8')).toBe('model = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "mine"\n')
    expect(JSON.parse(readFileSync(opencode, 'utf8'))).toEqual({ model: 'opencode/muse' })
  })

  describe('under a profile home', () => {
    const shim = (code: string) => [join(vault.root, 'mcp-shim.mjs'), '--socket', join(vault.root, 'bridge.sock'), code]
    beforeEach(() => {
      resetProfileCache()
      resetDiscoveryForTests()
    })
    const connect = (...codes: string[]) => { for (const code of codes) vault.save(code, { access_token: 'secret-' + code, source: 'dcr', mcp_entry: { url: `https://mcp.${code}.example/mcp`, headers: {} } }) }

    it('gives an agent on a Claude profile the shim in the profile\'s .claude.json, and the default home as it was', async () => {
      const profile = join(home, '.claude-work')
      mkdirSync(profile)
      writeFileSync(join(profile, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'a@b.c' }, mcpServers: { mine: { command: 'mine' } } }))
      connect('linear')
      expect(await syncProfileHome(vault, 'claude', profile, env)).toEqual(['linear'])
      const data = JSON.parse(readFileSync(join(profile, '.claude.json'), 'utf8'))
      expect(data.oauthAccount).toEqual({ emailAddress: 'a@b.c' })
      expect(data.mcpServers).toEqual({ mine: { command: 'mine' }, linear: { type: 'stdio', command: managedNodePath(), args: shim('linear') } })
      expect(existsSync(join(home, '.claude.json'))).toBe(false)
    })

    it('gives an agent on a Codex profile the shim in the profile\'s config.toml, and the default home as it was', async () => {
      const profile = join(home, 'codex-work')
      mkdirSync(profile)
      writeFileSync(join(profile, 'config.toml'), 'model = "gpt-5"\n')
      connect('linear')
      expect(await syncProfileHome(vault, 'codex', profile, env)).toEqual(['linear'])
      expect(readFileSync(join(profile, 'config.toml'), 'utf8'))
        .toBe(`model = "gpt-5"\n\n[mcp_servers.linear]\ncommand = ${JSON.stringify(managedNodePath())}\nargs = ${JSON.stringify(shim('linear'))}\n`)
      expect(existsSync(join(home, '.codex', 'config.toml'))).toBe(false)
    })

    it('keeps the profile current: a later connection arrives, a disconnected one leaves, and a gone folder is forgotten', async () => {
      const claude = join(home, '.claude-work'), codex = join(home, 'codex-work'), gone = join(home, '.claude-gone')
      for (const folder of [claude, codex, gone]) mkdirSync(folder)
      for (const folder of [claude, gone]) writeFileSync(join(folder, '.claude.json'), '{}')
      writeFileSync(join(codex, 'config.toml'), '')
      expect(await syncProfileHome(vault, 'claude', claude, env)).toEqual([]) // Nothing connected yet: the home is only recorded.
      await syncProfileHome(vault, 'codex', codex, env)
      await syncProfileHome(vault, 'claude', gone, env)
      connect('linear', 'notion')
      expect(await sync(vault, env)).toMatchObject({ [`claude:${claude}`]: ['linear', 'notion'], [`codex:${codex}`]: ['linear', 'notion'] })
      expect(Object.keys(JSON.parse(readFileSync(join(claude, '.claude.json'), 'utf8')).mcpServers)).toEqual(['linear', 'notion'])
      vault.disconnect('notion')
      rmSync(gone, { recursive: true })
      await sync(vault, env)
      expect(Object.keys(JSON.parse(readFileSync(join(claude, '.claude.json'), 'utf8')).mcpServers)).toEqual(['linear'])
      expect(readFileSync(join(codex, 'config.toml'), 'utf8')).not.toContain('notion')
      expect(Object.keys(vault.file('projections.json'))).not.toContain(`claude:${gone}`)
      vault.disconnect('linear')
      await sync(vault, env)
      expect(JSON.parse(readFileSync(join(claude, '.claude.json'), 'utf8')).mcpServers).toBeUndefined()
      expect(readFileSync(join(codex, 'config.toml'), 'utf8')).toBe('')
    })

    it('writes into a Codex folder only when this machine lists it as a profile', async () => {
      const unlisted = join(home, 'elsewhere')
      mkdirSync(unlisted)
      connect('linear')
      expect(await syncProfileHome(vault, 'codex', unlisted, env)).toEqual([])
      expect(existsSync(join(unlisted, 'config.toml'))).toBe(false)
      expect(Object.keys(vault.file('projections.json'))).toEqual([])
      // The folder a native launch picked is not a profile either.
      expect(await syncProfileHome(vault, 'codex', join(home, 'not-yet-made'), env)).toEqual([])
      expect(existsSync(join(home, 'not-yet-made'))).toBe(false)
    })

    it('never writes through a link that leaves the profile, nor treats a link to the default home as a profile', async () => {
      const profile = join(home, '.claude-work'), outside = join(home, 'dotfiles', 'claude.json')
      mkdirSync(profile)
      mkdirSync(join(home, 'dotfiles'))
      writeFileSync(outside, '{"mine":true}')
      symlinkSync(outside, join(profile, '.claude.json'))
      connect('linear')
      expect(await syncProfileHome(vault, 'claude', profile, env)).toEqual([])
      expect(readFileSync(outside, 'utf8')).toBe('{"mine":true}')
      const codex = join(home, 'codex-work')
      mkdirSync(codex)
      writeFileSync(join(home, 'dotfiles', 'config.toml'), 'model = "x"\n')
      symlinkSync(join(home, 'dotfiles', 'config.toml'), join(codex, 'config.toml'))
      expect(await syncProfileHome(vault, 'codex', codex, env)).toEqual([])
      expect(readFileSync(join(home, 'dotfiles', 'config.toml'), 'utf8')).toBe('model = "x"\n')
      const alias = join(home, 'alias')
      symlinkSync(home, alias)
      expect(await syncProfileHome(vault, 'claude', alias, env)).toEqual([])
      expect(existsSync(join(home, '.claude.json'))).toBe(false)
    })

    it('keeps one home that cannot be written from stopping the others, and records what was written', async () => {
      if (process.getuid?.() === 0) return // root writes anywhere
      const locked = join(home, '.claude-locked'), open = join(home, '.claude-open')
      for (const folder of [locked, open]) { mkdirSync(folder); writeFileSync(join(folder, '.claude.json'), '{}') }
      await syncProfileHome(vault, 'claude', locked, env)
      await syncProfileHome(vault, 'claude', open, env)
      chmodSync(locked, 0o500)
      closers.push(() => chmodSync(locked, 0o700))
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      connect('linear')
      const changed = await sync(vault, env)
      // Logged by engine and tag: the folder holds the person's user name (#5401).
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[connections\] could not update claude profile [0-9a-f]{8}: EACCES$/))
      warn.mockRestore()
      expect(changed[`claude:${open}`]).toEqual(['linear'])
      expect(vault.file('projections.json')[`claude:${open}`]).toEqual(['linear'])
      expect(JSON.parse(readFileSync(join(open, '.claude.json'), 'utf8')).mcpServers.linear).toBeDefined()
      chmodSync(locked, 0o700)
    })

    it('takes its entries out of a Codex folder this machine no longer lists, and forgets it', async () => {
      const folder = join(home, 'once-a-profile')
      mkdirSync(folder)
      writeFileSync(join(folder, 'config.toml'), 'model = "x"\n\n[mcp_servers.linear]\ncommand = "node"\nargs = []\n')
      writePrivate(join(vault.root, 'projections.json'), { [`codex:${folder}`]: ['linear'] })
      await sync(vault, env)
      expect(readFileSync(join(folder, 'config.toml'), 'utf8')).toBe('model = "x"\n')
      expect(Object.keys(vault.file('projections.json'))).not.toContain(`codex:${folder}`)
    })

    it('leaves the default home\'s own file and a path that is not absolute to the default agent', async () => {
      connect('linear')
      expect(await syncProfileHome(vault, 'claude', home, env)).toEqual([])
      expect(await syncProfileHome(vault, 'codex', join(home, '.codex'), env)).toEqual([])
      expect(await syncProfileHome(vault, 'claude', 'relative/profile', env)).toEqual([])
      expect(existsSync(join(home, '.claude.json'))).toBe(false)
      expect(Object.keys(vault.file('projections.json'))).toEqual([])
    })
  })

  it('leaves a config it cannot read safely as it is', async () => {
    const opencode = join(home, '.config', 'opencode', 'opencode.json')
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true })
    writeFileSync(opencode, '{ // a comment\n "model": "x" }')
    vault.save('linear', { access_token: 'a', mcp_entry: { url: 'https://mcp.example/mcp', headers: {} } })
    await sync(vault, env)
    expect(readFileSync(opencode, 'utf8')).toBe('{ // a comment\n "model": "x" }')
  })
})

describe('the connector gateway', () => {
  const original = { ...gateway.backend }
  afterEach(() => { Object.assign(gateway.backend, original) })

  /** Signed in to Harness, the backend being a fake gateway. */
  async function signedIn(session = 'harness-session'): Promise<FakeGateway> {
    const fake = await new FakeGateway().start()
    closers.push(() => fake.close())
    Object.assign(gateway.backend, { signedIn: () => true, base: async () => fake.base, headers: async () => ({ authorization: `Bearer ${session}`, 'x-autonomous-env': 'prod' }) })
    return fake
  }

  it('signs in a service with no self-registration through the gateway, renews and disconnects it', async () => {
    const fake = await signedIn()
    expect(Object.keys(await gateway.available())).toContain('github')
    const flow = signInFor(vault, 'github', services(await gateway.available()))
    expect(await flow.prepare()).toMatch(/^https:\/\/github\.com\//)
    await finish(vault, 'github', await flow.wait(), undefined, undefined, env)
    expect(vault.token('github')).toMatchObject({ source: 'gateway', account_name: 'octo', access_token: 'gho-fixture', transport: 'mcp' })
    expect((await refresh(vault, 'github', true)).access_token).toBe('gho-renewed')
    await disconnect(vault, 'github', env)
    expect(fake.calls.map(([path]) => path)).toEqual(['connectors/start', 'connectors/poll', 'connectors/poll', 'connectors/refresh', 'connectors/disconnect'])
    expect(vault.token('github')).toBeUndefined()
  }, 15_000)

  it('renews a gateway connection whatever the registrations are', async () => {
    await signedIn()
    vault.save('github', { access_token: 'gho-old', refresh: true, source: 'gateway' })
    writeFileSync(join(vault.root, 'clients.json'), 'not json', { mode: 0o600 })
    expect((await refresh(vault, 'github', true)).access_token).toBe('gho-renewed')
  })

  it('logs a grant the gateway no longer holds by the gateway\'s code', async () => {
    const fake = await signedIn()
    const due = { access_token: 'gho-old', refresh: true, source: 'gateway' as const, expires_at: Math.floor(Date.now() / 1000) + 60 }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const code of ['NOT_CONNECTED', 'INVALID_GRANT']) {
        vault.save('github', due)
        fake.fail = { status: 404, code, message: 'The grant of someone@example.com is gone.' }
        await expect(refresh(vault, 'github')).rejects.toThrow('connected again')
      }
      const said = warn.mock.calls.map(([line]) => String(line)).filter(line => line.includes('refused to renew'))
      expect(said).toHaveLength(2)
      expect(said[0]).toMatch(/^\[connections\] github: gateway refused to renew it \(GatewayError NOT_CONNECTED\)$/)
      expect(said[1]).toMatch(/^\[connections\] github: gateway refused to renew it \(GatewayError INVALID_GRANT\)$/)
      expect(said.join('\n')).not.toContain('someone')
    } finally { warn.mockRestore() }
  })

  it('a grant the gateway no longer holds is grant_gone, its code kept for the log (#5378)', async () => {
    const fake = await signedIn()
    fake.fail = { status: 404, code: 'NOT_CONNECTED', message: OUTSIDE }
    const refused = await gateway.call('connectors/refresh', {}).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(gateway.GatewayError)
    expect(refused).toMatchObject({ kind: 'grant_gone', code: 'NOT_CONNECTED', message: GRANT_GONE })
  })

  it('only a grant_gone line marks a connection for Reconnect: an error that says invalid_grant does not (#5378)', async () => {
    await signedIn()
    vault.save('github', { access_token: 'gho-old', refresh: true, source: 'gateway', expires_at: Math.floor(Date.now() / 1000) + 60 })
    // Read before call's try, so it reaches renew.ts as it is.
    gateway.backend.signedIn = () => { throw new Error('invalid_grant') }
    await expect(refresh(vault, 'github')).rejects.toThrow(/^invalid_grant$/)
    expect(vault.token('github')!.needs_reconnect).toBeUndefined()
  })

  it('a refresh that throws grant_gone, told by its kind, marks the connection, and the listing offers Reconnect (#5378)', async () => {
    await signedIn()
    vault.save('github', { access_token: 'gho-old', refresh: true, source: 'gateway', expires_at: Math.floor(Date.now() / 1000) + 60 })
    expect(cards(vault, {}).connections.find((card) => card.connector === 'github')!.state).toBe('connected')
    // Read before call's try, so the line reaches renew.ts as it was thrown: only its kind can tell it.
    gateway.backend.signedIn = () => { throw new gateway.GatewayError('grant_gone', { code: 'NOT_CONNECTED' }) }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(refresh(vault, 'github')).rejects.toMatchObject({ kind: 'grant_gone', message: GRANT_GONE })
    } finally { warn.mockRestore() }
    expect(vault.token('github')!.needs_reconnect).toBe(true)
    gateway.backend.signedIn = () => true
    expect(cards(vault, {}).connections.find((card) => card.connector === 'github')!.state).toBe('reconnect')
  })

  it('takes no caught redirect for a gateway sign-in, which the gateway finishes', async () => {
    await signedIn()
    const flows = new Flows(vault, env)
    const { flow } = await flows.start('github', signInFor(vault, 'github', services(await gateway.available())))
    expect(() => flows.deliver(flow, 'http://127.0.0.1:51789/callback?code=x&state=y')).toThrow('on its own')
  })

  it('a grant the gateway no longer holds asks for connecting again; a lapsed Harness sign-in says so', async () => {
    const fake = await signedIn()
    const due = { access_token: 'gho-old', refresh: true, source: 'gateway' as const, expires_at: Math.floor(Date.now() / 1000) + 60 }
    vault.save('github', due)
    fake.fail = { status: 404, code: 'NOT_CONNECTED', message: 'This service is not connected. Connect it again.' }
    await expect(refresh(vault, 'github')).rejects.toThrow('connected again')
    expect(vault.token('github')).toMatchObject({ needs_reconnect: true })
    vault.save('github', due)
    fake.fail = { status: 503, code: 'CONNECTORS_FAILED', message: 'Connections are unavailable. Try again.' }
    await expect(refresh(vault, 'github')).rejects.toThrow('Harness answered 503. Try again shortly.')
    expect(vault.token('github')!.needs_reconnect).toBeUndefined()
    fake.fail = { status: 502, code: '', message: '' }
    await expect(gateway.call('connectors/refresh', {})).rejects.toThrow('Harness answered 502. Try again shortly.')
    await signedIn('expired')
    await expect(refresh(vault, 'github')).rejects.toThrow('Your Harness sign-in has expired')
    expect(await gateway.available()).toEqual({})
    Object.assign(gateway.backend, { headers: async () => { throw new Error('Not signed in. Run `harness login`.') } })
    await expect(gateway.call('connectors')).rejects.toThrow('Could not reach Harness')
    Object.assign(gateway.backend, { signedIn: () => false })
    await expect(new gateway.GatewaySignIn('github').prepare()).rejects.toThrow('Sign in to Harness first')
  })

  it('the gateway\'s refusal is said by its status alone, its code kept for the log (#5366)', async () => {
    const fake = await signedIn()
    fake.fail = { status: 404, code: 'UNKNOWN_CONNECTOR', message: OUTSIDE }
    const refused = await gateway.call('connectors/start', {}).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(gateway.GatewayError)
    expect(refused).toMatchObject({ message: 'Harness answered 404. Try again shortly.', code: 'UNKNOWN_CONNECTOR' })
    fake.fail = { status: 503, code: OUTSIDE, message: OUTSIDE }
    const worded = await gateway.call('connectors/start', {}).catch((error: unknown) => error)
    expect(worded).toMatchObject({ message: 'Harness answered 503. Try again shortly.', code: 'BACKEND_ERROR' })
    expect(JSON.stringify([refused, worded, String(refused), String(worded)])).not.toContain('OUTSIDE-WORDS-5366')
  })

  it('a sign-in the gateway says failed is said in Harness\'s own line (#5366)', async () => {
    // The gateway's poll answers, as a success, that the sign-in failed, with its own words for why.
    const failing = createServer((request, response) => {
      const data = request.url === '/api/connectors/start'
        ? { authorize_url: 'https://github.com/login/oauth/authorize?state=harness_x', pickup_code: 'pickup-1', poll_interval: 1, expires_in: 60 }
        : { status: 'failed', error: OUTSIDE }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true, data }))
    })
    await new Promise<void>(resolve => failing.listen(0, '127.0.0.1', resolve))
    closers.push(() => failing.close())
    Object.assign(gateway.backend, { signedIn: () => true, base: async () => `http://127.0.0.1:${(failing.address() as AddressInfo).port}`, headers: async () => ({}) })
    const direct = new gateway.GatewaySignIn('github')
    await direct.prepare()
    await expect(direct.wait()).rejects.toThrow(new gateway.GatewayError('sign_in_failed'))
    const flows = new Flows(vault, env)
    const { flow } = await flows.start('github', new gateway.GatewaySignIn('github'))
    await vi.waitFor(() => expect(flows.get(flow).state).toBe('failed'))
    expect(flows.get(flow).error).toBe('The sign-in did not finish. Try again.')
  })

  it('refuses an answer that is not the gateway\'s', async () => {
    const odd = createServer((request, response) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(request.url === '/api/list' ? '{"success":true,"data":[]}' : 'not json'))
    await new Promise<void>(resolve => odd.listen(0, '127.0.0.1', resolve))
    closers.push(() => odd.close())
    Object.assign(gateway.backend, { signedIn: () => true, base: async () => `http://127.0.0.1:${(odd.address() as { port: number }).port}`, headers: async () => ({}) })
    await expect(gateway.call('connectors')).rejects.toThrow('Harness sent an unexpected answer.')
    await expect(gateway.call('list')).rejects.toThrow('Harness sent an unexpected answer.')
  })

  it('signed out, lists the gateway services waiting for harness login; signed in, follows the gateway', async () => {
    Object.assign(gateway.backend, { signedIn: () => false })
    let page = cards(vault, {})
    const byCode = (list: typeof page.connections) => Object.fromEntries(list.map(card => [card.connector, card]))
    expect(page.signed_in).toBe(false)
    for (const code of ['github', 'gmail', 'google_calendar', 'google_drive']) expect(byCode(page.connections)[code].reason).toBe('Needs harness login')
    expect(byCode(page.connections).linear).toMatchObject({ auth: 'dcr', reason: '' })
    await signedIn()
    const offered = await gateway.available()
    page = cards(vault, offered)
    expect(page.signed_in).toBe(true)
    const cardsNow = byCode(page.connections)
    expect(cardsNow.github.auth).toBe('app')
    expect(cardsNow.linear.auth).toBe('dcr')
    expect(cardsNow.newsvc).toMatchObject({ name: 'New Service', auth: 'dcr' })
    expect(cardsNow.slack).toBeUndefined()
    expect(cardsNow['manual-only']).toBeUndefined()
    expect(signInFor(vault, 'newsvc', services(offered))).toBeInstanceOf(LocalSignIn)
    expect(signInFor(vault, 'github', services(offered))).toBeInstanceOf(gateway.GatewaySignIn)
  })
})

describe('storage', () => {
  it('reads a connection saved under an older code under Grid\'s', () => {
    vault.save('apollo', { access_token: 'a', mcp_entry: { url: 'https://mcp.apollo.io/mcp', headers: {} } })
    expect(vault.token('apollo_io')!.access_token).toBe('a')
    vault.save('apollo_io', { access_token: 'b', mcp_entry: { url: 'https://mcp.apollo.io/mcp', headers: {} } })
    expect(Object.keys(readPrivate(join(vault.root, 'tokens.json'))!)).toEqual(['apollo_io'])
    vault.disconnect('apollo_io')
    expect(vault.tokens()).toEqual({})
  })

  it('refuses broad permissions, a symlinked store and bad codes', () => {
    vault.save('linear', { access_token: 'a', mcp_entry: { url: 'https://mcp.linear.app/mcp', headers: {} } })
    chmodSync(join(vault.root, 'tokens.json'), 0o644)
    expect(() => vault.tokens()).toThrow()
    chmodSync(join(vault.root, 'tokens.json'), 0o600)
    const link = join(home, 'link')
    symlinkSync(vault.root, link)
    expect(() => new Store(link, env).tokens()).toThrow()
    for (const code of ['../outside', 'UPPER', '']) expect(() => vault.save(code, { access_token: 'a' })).toThrow()
  })

  it('moves Harness OS 0.1.2\'s connections into the CLI\'s store once', () => {
    const legacy = join(home, '.local', 'share', 'harness-os', 'connections')
    writePrivate(join(legacy, 'tokens.json'), { notion: { access_token: 'old', mcp_entry: { url: 'https://mcp.notion.com/mcp', headers: {} } } })
    const moved = new Store(undefined, { ...env, HARNESS_CONNECTIONS_DIR: join(home, 'cli-store') })
    expect(moved.token('notion')!.access_token).toBe('old')
  })
})

describe('the page', () => {
  let page: PageServer
  beforeEach(async () => { page = new PageServer(vault, env); await page.listen(); closers.push(() => page.close()) })
  const auth = () => ({ 'X-Harness-Connections': page.key, Origin: page.origin, 'Content-Type': 'application/json' })
  const ask = (path: string, init: RequestInit = {}) => fetch(page.origin + path, init)

  it('serves nothing to a stranger or another site, even on loopback', async () => {
    expect((await ask('/api/connections')).status).toBe(403)
    expect((await ask('/api/connections', { headers: { ...auth(), 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403)
    expect((await ask('/api/connect', { method: 'POST', headers: { ...auth(), Origin: 'https://evil.example' }, body: '{"connector":"linear"}' })).status).toBe(403)
    expect((await ask('/icons/../store.ts')).status).toBe(404)
    expect((await ask('/')).headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  })

  it('connects in the browser, then lists and disconnects with no token in any answer', async () => {
    const fake = await service()
    const original = CATALOG.linear.mcp_url
    CATALOG.linear.mcp_url = fake.base + '/mcp'
    try {
      const started = await (await ask('/api/connect', { method: 'POST', headers: auth(), body: '{"connector":"linear"}' })).json() as { flow: string, authorize_url: string }
      await (await fetch(started.authorize_url)).text()
      let state = 'pending'
      for (let n = 0; n < 100 && state === 'pending'; n++) {
        await new Promise(resolve => setTimeout(resolve, 50))
        state = (await (await ask('/api/flows/' + started.flow, { headers: auth() })).json() as { state: string }).state
      }
      expect(state).toBe('connected')
    } finally { CATALOG.linear.mcp_url = original }
    const listed = await (await ask('/api/connections', { headers: auth() })).text()
    expect(listed).not.toContain('access-1')
    expect(JSON.parse(listed).connections.find((card: { connector: string }) => card.connector === 'linear')).toMatchObject({ state: 'connected', tools: true, icon: '/icons/linear' })
    expect((await ask('/icons/linear')).headers.get('content-type')).toMatch(/^image\//)
    await ask('/api/disconnect', { method: 'POST', headers: auth(), body: '{"connector":"linear"}' })
    expect(vault.token('linear')).toBeUndefined()
  })

  it('offers Gmail, Calendar and Drive through the Claude Code and Codex this computer has', async () => {
    const asked: string[] = []
    const viaPage = new PageServer(vault, env, {
      binary: (name) => (name === 'codex' ? '/bin/codex' : null),
      run: async (_command, args) => { asked.push(args.join(' ')); return '{"installed": [{"pluginId": "gmail@openai-curated-remote"}]}' },
    })
    await viaPage.listen()
    closers.push(() => viaPage.close())
    const headers = { 'X-Harness-Connections': viaPage.key, Origin: viaPage.origin, 'Content-Type': 'application/json' }
    const status = await (await fetch(viaPage.origin + '/api/elsewhere', { headers })).json()
    expect(status).toMatchObject({ engines: { claude: false, codex: true }, connections: { gmail: { codex: 'installed' } } })
    const post = (path: string, body: unknown) => fetch(viaPage.origin + path, { method: 'POST', headers, body: JSON.stringify(body) })
    expect(await (await post('/api/connect_via', { connector: 'google_drive', via: 'codex' })).json()).toEqual({ url: 'https://chatgpt.com/#settings/Connectors' })
    // Removed here, and nothing to open.
    expect(await (await post('/api/disconnect_via', { connector: 'gmail', via: 'codex' })).json()).toEqual({})
    const list = 'plugin list --json --marketplace openai-curated-remote'
    expect(asked).toEqual([list, 'plugin add google-drive@openai-curated-remote', list, 'plugin remove gmail@openai-curated-remote'])
    // One of Microsoft 365's plugins, named: that one alone.
    asked.length = 0
    await post('/api/connect_via', { connector: 'microsoft_365', via: 'codex', plugin: 'sharepoint@openai-curated-remote' })
    expect(asked).toEqual(['plugin add sharepoint@openai-curated-remote', list])
    const refused = await post('/api/connect_via', { connector: 'gmail', via: 'claude' })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'Claude Code is not installed on this computer.' })
    expect((await fetch(viaPage.origin + '/api/elsewhere')).status).toBe(403)
  })

  it('logs a 503 by the error\'s kind alone, and a refusal by its kind (#5437)', async () => {
    const secret = Object.assign(new Error('token sk-5437-secret at https://private.example/a /Users/someone/x'), { code: 'EACCES' })
    const failing = new PageServer(vault, env, { binary: () => { throw secret } })
    await failing.listen()
    closers.push(() => failing.close())
    const headers = { 'X-Harness-Connections': failing.key, Origin: failing.origin, 'Content-Type': 'application/json' }
    const warn = warnings()
    const answer = await fetch(failing.origin + '/api/connect_via', { method: 'POST', headers, body: JSON.stringify({ connector: 'gmail', via: 'claude' }) })
    expect(answer.status).toBe(503)
    expect(await answer.json()).toEqual({ error: 'Connection unavailable. Try again.' })
    const lines = warn.mock.calls.map(call => String(call[0]))
    expect(lines).toEqual(['[connections] page answered 503: EACCES'])
    expect(lines.join('\n')).not.toMatch(/sk-5437|private\.example|someone|gmail|claude/)
    // A connector's own refusal: its 400 and one line with its kind.
    const missing = new PageServer(vault, env, { binary: () => null })
    await missing.listen()
    closers.push(() => missing.close())
    const refused = await fetch(missing.origin + '/api/connect_via', { method: 'POST',
      headers: { ...headers, 'X-Harness-Connections': missing.key, Origin: missing.origin }, body: JSON.stringify({ connector: 'gmail', via: 'claude' }) })
    expect(refused.status).toBe(400)
    expect(warn.mock.calls.map(call => String(call[0])).at(-1)).toBe('[connections] page answered 400: claude_missing')
  })

  it('answers a browser\'s favicon ask with no content and no line, and logs every other stray address (#5437)', async () => {
    const warn = warnings()
    const icon = await ask('/favicon.ico')
    expect(icon.status).toBe(204)
    expect(await icon.text()).toBe('')
    expect(warn).not.toHaveBeenCalled()
    expect((await ask('/icons/../store.ts')).status).toBe(404)
    expect((await ask('/api/connections')).status).toBe(403)
    expect(warn.mock.calls.map(call => String(call[0]))).toEqual(['[connections] page answered 404: no file', '[connections] page answered 403: not signed in'])
  })

  it('adds a custom server with its own headers, and refuses bad ones', async () => {
    const added = await (await ask('/api/custom', { method: 'POST', headers: auth(), body: JSON.stringify({ name: 'My Tools', url: 'https://tools.example/mcp', headers: { Authorization: 'Bearer pat' } }) })).json()
    expect(added).toEqual({ connector: 'my-tools', state: 'connected' })
    for (const bad of [{ name: 'x', url: 'http://tools.example/mcp' }, { name: '', url: 'https://t.example' }, { name: 'x', url: 'https://t.example', headers: { 'Bad Header': 'v' } }]) {
      expect((await ask('/api/custom', { method: 'POST', headers: auth(), body: JSON.stringify(bad) })).status).toBe(400)
    }
  })

  it('is reused only when it proves it is ours, and forgotten only by itself', async () => {
    rememberPage(vault, Number(new URL(page.origin).port), page.key)
    expect(await runningPage(vault)).toBe(`${page.origin}/#${page.key}`)
    writePrivate(join(vault.root, 'page.json'), { port: Number(new URL(page.origin).port), key: 'not-this-servers', version: PAGE_BUILD, pid: 1 })
    expect(await runningPage(vault)).toBeNull()
    forgetPage(vault, Number(new URL(page.origin).port), 'not-this-servers')
    expect(await runningPage(vault)).toBeNull()
  })

  it('is not reused when an earlier release runs it: that one is stopped, and a new page starts', async () => {
    const port = Number(new URL(page.origin).port)
    const stopped: number[] = []
    rememberPage(vault, port, page.key, 'an-earlier-release', 4242)
    expect(readPrivate(join(vault.root, 'page.json'))).toEqual({ port, key: page.key, version: 'an-earlier-release', pid: 4242 })
    expect(await runningPage(vault, PAGE_BUILD, pid => stopped.push(pid))).toBeNull()
    expect(stopped).toEqual([4242])
    // One from before the release was written down: not reused, and with no pid, left to stop by itself.
    writePrivate(join(vault.root, 'page.json'), { port, key: page.key })
    expect(await runningPage(vault, PAGE_BUILD, pid => stopped.push(pid))).toBeNull()
    expect(stopped).toEqual([4242])
    rememberPage(vault, port, page.key)
    expect(await runningPage(vault, PAGE_BUILD, pid => stopped.push(pid))).toBe(`${page.origin}/#${page.key}`)
  })
})

describe('REST calls and the command', () => {
  it('only sends a gateway token to its official https host', async () => {
    const io = { out: () => undefined, err: () => undefined }
    vault.save('github', { access_token: 'gho', source: 'gateway' })
    await expect(call(vault, 'github', 'GET', 'https://evil.example/x', [], io, env)).rejects.toMatchObject({ code: 4 })
    await expect(call(vault, 'github', 'GET', 'http://api.github.com/user', [], io, env)).rejects.toMatchObject({ code: 4 })
    await expect(call(vault, 'github', 'GET', 'https://api.github.com:8443/user', [], io, env)).rejects.toMatchObject({ code: 4 })
    await expect(call(vault, 'linear', 'GET', 'https://api.linear.app/x', [], io, env)).rejects.toMatchObject({ code: 4 })
    vault.save('gmail', { access_token: 'x', source: 'dcr', mcp_entry: { url: 'https://mcp.example/mcp', headers: {} } })
    await expect(call(vault, 'gmail', 'GET', 'https://gmail.googleapis.com/x', [], io, env)).rejects.toMatchObject({ code: 3 })
    expect(Object.keys(OFFICIAL_HOSTS)).not.toContain('microsoft_365')
  })

  it('lists connections without secrets', async () => {
    vault.save('linear', { access_token: 'secret', mcp_entry: { url: 'https://mcp.linear.app/mcp', headers: {} }, account_name: 'me' })
    let out = ''
    expect(await connectionsCommand(['list', '--json'], { out: text => { out += text }, err: () => undefined }, vault)).toBe(0)
    expect(JSON.parse(out)[0]).toMatchObject({ connector: 'linear', state: 'connected', account: 'me' })
    expect(out).not.toContain('secret')
  })

  it('names a custom server by what it is called, never over another', () => {
    expect(customCode('My Tools', new Set())).toBe('my-tools')
    expect(customCode('Linear', new Set(['linear']))).toBe('custom-linear')
  })

  it('bundles an icon and a real description for every service', () => {
    expect(Object.keys(CATALOG).filter(code => !ICONS[code])).toEqual([])
    expect(Object.values(CATALOG).filter(item => item.description.length < 20 || /abcd|lorem|placeholder|\bdescription\b/i.test(item.description))).toEqual([])
  })

  it('keeps a known service\'s own description over the gateway\'s', () => {
    const items = services({ notion: { code: 'notion', auth_type: 'app', label: 'Notion', description: 'Notion description abcd', mcp_url: 'https://mcp.notion.com/mcp' },
      fresh: { code: 'fresh', auth_type: 'dcr', label: 'Fresh', description: 'A service Harness does not know yet.', mcp_url: 'https://mcp.fresh.example/mcp' } })
    expect(items.notion.description).toBe(CATALOG.notion.description)
    expect(items.fresh.description).toBe('A service Harness does not know yet.')
  })

  it('adds a custom server that asks for sign-in through the same flow', async () => {
    const fake = await service()
    const flows = new Flows(vault, env)
    const started = await addCustom(vault, flows, { name: 'Fixture', url: fake.base + '/mcp' }, env) as { flow: string, authorize_url: string }
    await (await fetch(started.authorize_url)).text()
    for (let n = 0; n < 100 && flows.get(started.flow).state === 'pending'; n++) await new Promise(resolve => setTimeout(resolve, 50))
    expect(vault.token('fixture')).toMatchObject({ source: 'custom', label: 'Fixture' })
    await disconnect(vault, 'fixture', env)
    expect(vault.token('fixture')).toBeUndefined()
  })
})
