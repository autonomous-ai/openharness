// What opens Chief's model and voice, over real connections: a Harness server and a relay on 127.0.0.1, a sign-in and a key
// file in this test's own home, and Claude Code's helper run as it runs it, by /bin/sh.
import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { accountHome } from '../lib/accountHome.js'
import { AuthSessionError, clearAuthSession, readAuthSession, writeAuthSession } from '../lib/authSession.js'
import { errorKind } from '../lib/log.js'
import { asking } from './brain/look.js'
import { readsAs } from './brain/reads.js'
import { toWhom } from './brain/toWhom.js'
import { isCutOff, sawLine } from './brain/reason.js'
import { addressTag, keyHelper, modelAccess, NoKey, printModelKey, voiceAccess, type AccessToken, isModelRefused } from './model.js'
import type { OwnModels } from './shared/ownModel.js'
import { VoiceFailed } from './voiceFailed.js'
import { VOICES } from './voices.js'

interface Asked { method: string; path: string; headers: IncomingMessage['headers']; body: any }
type Reply = (res: ServerResponse, asked: Asked) => unknown

/** A server on 127.0.0.1 that keeps what it was asked and answers as the test says. */
class Fake {
  readonly asked: Asked[] = []
  connections = 0
  reply: Reply = (res) => { res.writeHead(500).end() }
  private constructor(private readonly server: Server, readonly url: string) {}
  static async start(): Promise<Fake> {
    let fake: Fake
    const server = createServer((req, res) => {
      const pieces: Buffer[] = []
      req.on('data', (piece: Buffer) => pieces.push(piece)).on('end', () => {
        const its = Buffer.concat(pieces), text = req.headers['content-type'] === 'application/gzip' ? gunzipSync(its) : its
        const asked = { method: req.method!, path: req.url!, headers: req.headers, body: JSON.parse(text.toString('utf8') || 'null') }
        fake.asked.push(asked)
        fake.reply(res, asked)
      })
    })
    server.on('connection', () => { fake.connections++ })
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
    fake = new Fake(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    return fake
  }
  async stop(): Promise<void> { this.server.closeAllConnections(); await new Promise<void>((closed) => this.server.close(() => closed())) }
}
const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)) }
const refused = (status: number, code: string): Reply => (res) => json(res, status, { success: false, error: { code, message: 'WORDS OF THE SERVER' } })

const KEY_FILE = join(accountHome(), '.config', 'harness', 'pro-relay.key')
const keyFile = (text: string, mode = 0o600) => { mkdirSync(dirname(KEY_FILE), { recursive: true }); writeFileSync(KEY_FILE, text, { mode }); chmodSync(KEY_FILE, mode) }
const signIn = (accessToken = 'access-1', { machineId = 'one', expiresAt = Date.now() + 3_600_000 } = {}) => writeAuthSession({ version: 1, accessToken, refreshToken: 'hnr_refresh', expiresAt, autonomousEnv: 'prod', computerId: 'c', machineId, updatedAt: 0 })
const SIGN_IN = 'sign in to Harness on this computer (harness login)'

let backend: Fake, relay: Fake, lines: string[], tokens: number
/** An address nothing listens at any more. */
let gone: string
const log = (line: string) => { lines.push(line) }
/** The Harness server as it is with Chief: each call of the token's route gives a new one. */
const withChief: Reply = (res, asked) => asked.path === '/api/chief/token'
  ? json(res, 200, { success: true, data: { token: `hnc_${++tokens}`, expiresIn: 1_800, model: 'the-model' } }) : json(res, 404, {})
/** What Claude Code gets from its helper, run in this process. */
async function printed(argv: string[] = [], theirs?: () => OwnModels): Promise<{ code: number; out: string; err: string }> {
  let out = '', err = ''
  const spies = [vi.spyOn(process.stdout, 'write').mockImplementation((text) => { out += String(text); return true }),
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => { err += String(text); return true })]
  try { return { code: await printModelKey(argv, theirs), out, err } } finally { for (const spy of spies) spy.mockRestore() }
}

beforeAll(async () => {
  const [one, two, closed] = await Promise.all([Fake.start(), Fake.start(), Fake.start()])
  ;[backend, relay, gone] = [one, two, closed.url]
  await closed.stop()
})
afterAll(async () => { await backend.stop(); await relay.stop() })
beforeEach(async () => {
  lines = []; tokens = 0
  backend.asked.length = 0; relay.asked.length = 0
  backend.reply = withChief
  ;(env as { BACKEND_WS_URL: string }).BACKEND_WS_URL = backend.url.replace('http', 'ws')
  // What was said to be missing in the last test is forgotten as it is in the product: by finding it.
  signIn()
  await modelAccess(log)
  await voiceAccess(log, async () => 'access-1')
  backend.asked.length = 0; tokens = 0
})
afterEach(() => { rmSync(KEY_FILE, { force: true, recursive: true }); clearAuthSession(); expect(lines.join()).not.toContain('WORDS OF THE SERVER') })

describe('with a key file', () => {
  it('goes straight to the relay it names, and asks the Harness server for nothing', async () => {
    keyFile(JSON.stringify({ key: 'Pump_abc', url: `${relay.url}/root/` }))
    const access = (await modelAccess(log))!
    expect(access).toEqual({
      baseUrl: `${relay.url}/root/qwen`, model: 'qwen/qwen4-35b-a3b', keyHelper: keyHelper(), key: expect.any(Function), decide: expect.any(Function),
      minds: { talk: { baseUrl: `${relay.url}/root/deepseek/anthropic`, model: 'deepseek-flash', isOurs: true }, word: { baseUrl: `${relay.url}/root/deepseek`, model: 'deepseek-flash' }, ideas: { baseUrl: `${relay.url}/root/deepseek/anthropic`, model: 'deepseek-v4-pro', isOurs: true } },
    })
    expect(await access.key()).toBe('Pump_abc')
    expect(await printed()).toEqual({ code: 0, out: 'Pump_abc\n', err: '' })
    expect(await voiceAccess(log, async () => { throw new Error('never asked') })).not.toBeNull()
    expect(backend.asked).toEqual([])
    expect(lines).toEqual([])
  })

  it('takes one that a program on Windows wrote, with a mark of its encoding before it', async () => {
    keyFile(`\ufeff${JSON.stringify({ key: 'Lamp_abc', url: relay.url })}\r\n`)
    expect(await printed()).toEqual({ code: 0, out: 'Lamp_abc\n', err: '' })
  })

  it.each<[string, () => void]>([
    ['no JSON', () => keyFile('Pump_abc')],
    ['no address', () => keyFile('{"key":"Pump_abc"}')],
    ['no key', () => keyFile('{"url":"https://relay.example"}')],
    ['a key that is no header', () => keyFile('{"key":"Pump abc\\n","url":"https://relay.example"}')],
    ['an address in the clear', () => keyFile('{"key":"Pump_abc","url":"http://relay.example"}')],
    ['an address that is none', () => keyFile('{"key":"Pump_abc","url":"relay.example"}')],
    ['a file others can write', () => keyFile('{"key":"Pump_abc","url":"https://relay.example"}', 0o666)],
    ['a link', () => { mkdirSync(dirname(KEY_FILE), { recursive: true }); symlinkSync('/etc/hosts', KEY_FILE) }],
    ['more than a key', () => keyFile(`{"key":"${'x'.repeat(5_000)}","url":"https://relay.example"}`)],
  ])('says how the file must be when it has %s, and does not use the sign-in in its place', async (_what, write) => {
    write()
    expect(await modelAccess(log)).toBeNull()
    expect(isModelRefused()).toBe(true)
    expect(await voiceAccess(log, async () => 'access-1')).toBeNull()
    const why = '~/.config/harness/pro-relay.key must be {"key":"…","url":"https://…"}, yours alone (chmod 600)'
    expect(lines).toEqual([`[chief] no model: ${why}`, `[chief] no voice: ${why}`])
    expect(await printed()).toEqual({ code: 1, out: '', err: `No key for Chief's model: ${why}\n` })
    expect(backend.asked).toEqual([])
  })
})

// "Your own model" (part 9): a mind the person chose goes to their address, with their key alone, and to nobody in its place.
describe('a mind of the person\'s own', () => {
  const THEIRS = 'https://their.example/root'
  /** Talk and Think on their own model, Ideas taken back to ours; [key]: what this computer has of it, null for none. */
  const theirs = (key: string | null = 'Theirs_1') => (): OwnModels => ({
    talk: { n: 1, by: 'mac', url: THEIRS, model: 'their-talk', ...(key && { key }) },
    think: { n: 2, by: 'mac', url: THEIRS, model: 'their-think', ...(key && { key }) },
    ideas: { n: 3, by: 'mac', gone: true },
  })

  it('goes to their address, by their model and with their key, Think too; what they did not choose stays ours', async () => {
    keyFile(JSON.stringify({ key: 'Pump_abc', url: relay.url }))
    const access = (await modelAccess(log, theirs()))!
    expect(access.minds).toEqual({
      talk: { baseUrl: THEIRS, model: 'their-talk', keyHelper: keyHelper(undefined, undefined, 'talk', THEIRS), key: expect.any(Function), isTheirs: true },
      think: { baseUrl: THEIRS, model: 'their-think', keyHelper: keyHelper(undefined, undefined, 'think', THEIRS), key: expect.any(Function), isTheirs: true },
      ideas: { baseUrl: `${relay.url}/deepseek/anthropic`, model: 'deepseek-v4-pro', isOurs: true },
    })
    expect([await (access.minds!.talk as { key(): Promise<string> }).key(), await access.key()]).toEqual(['Theirs_1', 'Pump_abc'])
    expect(keyHelper(undefined, undefined, 'talk', THEIRS)).toMatch(new RegExp(` __chief-key talk ${addressTag(THEIRS)}$`))
    expect(addressTag(THEIRS)).toMatch(/^[0-9a-f]{16}$/)
    expect(await printed(['talk', addressTag(THEIRS)], theirs())).toEqual({ code: 0, out: 'Theirs_1\n', err: '' })
    expect(await printed([], theirs())).toEqual({ code: 0, out: 'Pump_abc\n', err: '' })
    expect(lines).toEqual([])
  })

  it('with no key for it on this computer has none, says why, and is never given ours', async () => {
    keyFile(JSON.stringify({ key: 'Pump_abc', url: relay.url }))
    const access = (await modelAccess(log, theirs(null)))!
    await expect((access.minds!.talk as { key(): Promise<string> }).key()).rejects.toThrow(new NoKey('your own model for talking has no key on this computer'))
    expect(await printed(['talk', addressTag(THEIRS)], theirs(null))).toEqual({ code: 1, out: '', err: "No key for Chief's model: your own model for talking has no key on this computer\n" })
  })

  // Address and key changed at once: until Chief starts again its sessions still ask the old address, and the new key must not go there.
  it('gives a key only for the address it was set with: the old address gets none of a new one, either way of asking', async () => {
    keyFile(JSON.stringify({ key: 'Pump_abc', url: relay.url }))
    let now = theirs()()
    const moving = (): OwnModels => now, NEW = 'https://new.example', NONE = "No key for Chief's model: your own model for talking has no key on this computer\n"
    const talk = (await modelAccess(log, moving))!.minds!.talk as { key(): Promise<string> }
    now = { ...now, talk: { n: 2, by: 'mac', url: NEW, model: 'their-talk', key: 'New_2' } }
    await expect(talk.key()).rejects.toThrow(new NoKey('your own model for talking has no key on this computer'))
    expect(await printed(['talk', addressTag(THEIRS)], moving)).toEqual({ code: 1, out: '', err: NONE })
    expect(await printed(['talk'], moving)).toEqual({ code: 1, out: '', err: NONE })
    expect(await printed(['talk', addressTag(NEW)], moving)).toEqual({ code: 0, out: 'New_2\n', err: '' })
    expect(await ((await modelAccess(log, moving))!.minds!.talk as { key(): Promise<string> }).key()).toBe('New_2')
  })

  // Hearing and speaking go through our server on the sign-in whatever they chose; only a tester's key file goes straight to the relay.
  it('with no key file leaves the voice on our server on the sign-in, and nothing of the model asks the relay', async () => {
    const access = (await modelAccess(log, theirs()))!
    expect([access.baseUrl, access.minds?.talk?.baseUrl, access.minds?.think?.baseUrl, access.minds?.ideas]).toEqual([`${backend.url}/api/chief`, THEIRS, THEIRS, undefined])
    backend.reply = (res, asked) => { if (asked.path === '/api/chief/speech') res.writeHead(200, { 'content-type': 'audio/pcm' }).end(Buffer.alloc(320)); else withChief(res, asked) }
    const voice = (await voiceAccess(log, async () => 'access-1'))!
    for await (const _ of voice.speak('Hello.', AbortSignal.timeout(5_000))) { /* each piece */ }
    expect(backend.asked.at(-1)).toMatchObject({ path: '/api/chief/speech', headers: { authorization: 'Bearer access-1' } })
    expect(relay.asked).toEqual([])
  })

  // Hearing and the voice go through our server on their sign-in, or a tester's relay, whatever model they chose.
  it('leaves the voice as it was: their address and key are never asked for it', async () => {
    keyFile(JSON.stringify({ key: 'Pump_abc', url: relay.url }))
    await modelAccess(log, theirs())
    relay.reply = (res) => { res.writeHead(200, { 'content-type': 'audio/pcm' }).end(Buffer.alloc(320)) }
    const voice = (await voiceAccess(log, async () => { throw new Error('never asked') }))!
    for await (const _ of voice.speak('Hello.', AbortSignal.timeout(5_000))) { /* each piece */ }
    expect(relay.asked.map(({ path, headers }) => [path.split('?')[0], headers['xi-api-key']])).toEqual([['/elevenlabs/text-to-speech/bIHbv24MWmeRgasZH58o/stream', 'Pump_abc']])
  })
})

describe('the model that learns from what they decide', () => {
  const { signal } = new AbortController()
  const says = (status: number, body: unknown): Reply => (res, asked) => asked.path.startsWith('/api/chief/decide/') ? json(res, status, body) : withChief(res, asked)

  it.each([['with a key file', () => keyFile(JSON.stringify({ key: 'Pump_abc', url: relay.url }))], ['with a key file that names a server for it, as the testers had', () => keyFile(JSON.stringify({ key: 'Pump_abc', url: relay.url, own: { url: `${relay.url}/own` } }))],
    ['with the sign-in alone', () => {}]])('is asked by this computer\'s sign-in, %s, and packed: whose it is is said by nothing else', async (_with, make) => {
    make()
    const { decide } = (await modelAccess(log))!
    backend.asked.length = 0
    backend.reply = says(200, { ready: true, learning: false })
    expect(await decide!('state', undefined, signal)).toEqual({ ready: true, learning: false })
    await decide!('calls', { zone: 'Asia/Tokyo', calls: [{ id: 'a' }] }, signal)
    await decide!('calls', gzipSync('{"zone":"UTC","calls":[]}'), signal)
    await decide!('pick', { asked: [[{ role: 'user', content: 'Bầu trời?' }]] }, signal)
    await decide!('forget', undefined, signal)
    expect(backend.asked.map(({ method, path, headers, body }) => [method, path, headers.authorization, headers['content-type'], body])).toEqual([
      ['GET', '/api/chief/decide/state', 'Bearer access-1', undefined, null],
      ['PUT', '/api/chief/decide/calls', 'Bearer access-1', 'application/gzip', { zone: 'Asia/Tokyo', calls: [{ id: 'a' }] }],
      ['PUT', '/api/chief/decide/calls', 'Bearer access-1', 'application/gzip', { zone: 'UTC', calls: [] }],
      ['POST', '/api/chief/decide/pick', 'Bearer access-1', 'application/gzip', { asked: [[{ role: 'user', content: 'Bầu trời?' }]] }],
      ['DELETE', '/api/chief/decide/forget', 'Bearer access-1', undefined, null],
    ])
    expect(relay.asked).toEqual([])
  })

  it('renews a sign-in that ran out, and sends the same again', async () => {
    const { decide } = (await modelAccess(log))!
    backend.asked.length = 0
    backend.reply = (res, asked) => {
      if (asked.path === '/api/auth/refresh') return json(res, 200, { success: true, data: { token: 'access-2', expiresIn: 3_600 } })
      return asked.headers.authorization === 'Bearer access-2' ? json(res, 202, { ready: false, learning: true }) : refused(401, 'UNAUTHORIZED')(res, asked)
    }
    expect(await decide!('calls', { zone: 'UTC', calls: [] }, signal)).toEqual({ ready: false, learning: true })
    expect(backend.asked.map(({ path, body }) => [path, body])).toEqual([
      ['/api/chief/decide/calls', { zone: 'UTC', calls: [] }], ['/api/auth/refresh', expect.anything()], ['/api/chief/decide/calls', { zone: 'UTC', calls: [] }]])
  })

  it('is sent nothing where somebody else has signed in on this computer, though Chief looks at that once a minute', async () => {
    const { decide } = (await modelAccess(log))!
    signIn('access-of-another', { machineId: 'two' })
    backend.asked.length = 0
    backend.reply = says(202, { ready: false, learning: true })
    expect(await decide!('calls', { zone: 'UTC', calls: [{ id: 'theirs' }] }, signal).then(() => 'sent', errorKind)).toMatch(/\bANOTHER_ACCOUNT$/)
    expect(backend.asked).toEqual([])
    // And where they have only signed in again themselves, it goes on.
    signIn('access-3')
    expect(await decide!('calls', { zone: 'UTC', calls: [{ id: 'theirs' }] }, signal)).toEqual({ ready: false, learning: true })
    expect(backend.asked.map(({ headers }) => headers.authorization)).toEqual(['Bearer access-3'])
  })

  it.each<[string, string, () => void]>([
    ['the server is from before it', 'HTTP_404', () => { backend.reply = refused(404, 'NOT_FOUND') }],
    ['nobody has a model there', 'HTTP_409', () => { backend.reply = says(409, { error: 'no model is used' }) }],
    ['no server for it is there', 'HTTP_503', () => { backend.reply = refused(503, 'DECIDE_UNAVAILABLE') }],
    ['nobody is signed in any more', 'MISSING', () => clearAuthSession()],
    ['there is no way to the server', 'ECONNREFUSED', () => { (env as { BACKEND_WS_URL: string }).BACKEND_WS_URL = gone.replace('http', 'ws') }],
  ])('says as a log may that %s: %s', async (_when, code, make) => {
    const { decide } = (await modelAccess(log))!
    make()
    const failed = await decide!('state', undefined, signal).then(() => 'answered', errorKind)
    expect(failed).toMatch(new RegExp(`\\b${code}$`))
  })

  it('is asked nothing by somebody who set Think to a model of their own', async () => {
    const chosen = (mind: string) => ({ [mind]: { n: 1, by: 'c', url: 'https://models.example', model: 'm', key: 'Theirs_1' } })
    expect(await modelAccess(log, () => chosen('think'))).not.toHaveProperty('decide')
    expect(await modelAccess(log, () => chosen('talk'))).toHaveProperty('decide')
  })
})

describe('with the sign-in', () => {
  it('has the model behind the Harness server, by the name it gives, and a new token each time the helper runs', async () => {
    expect(await modelAccess(log)).toEqual({ baseUrl: `${backend.url}/api/chief`, model: 'the-model', keyHelper: keyHelper(), key: expect.any(Function), decide: expect.any(Function) })
    expect(backend.asked).toHaveLength(1)
    expect(backend.asked[0]).toMatchObject({ path: '/api/chief/token', headers: { authorization: 'Bearer access-1' } })
    expect(await printed()).toEqual({ code: 0, out: 'hnc_2\n', err: '' })
    expect(await printed()).toEqual({ code: 0, out: 'hnc_3\n', err: '' })
    expect(lines).toEqual([])
  })

  it('is asked there too for one word: whom words were for, what a second reader takes them for, whether notes bear a sentence out', async () => {
    const access = (await modelAccess(log))!, { signal } = new AbortController()
    const answers = (word: string): void => {
      backend.reply = (res, asked) => asked.path === '/api/chief/v1/chat/completions'
        ? json(res, 200, { choices: [{ logprobs: { content: [{ top_logprobs: [{ token: word, logprob: -0.1 }] }] } }] }) : withChief(res, asked)
    }
    answers('chief')
    expect(await toWhom({ heard: 'And the desk plants?', past: [] }, access, signal)).toBeGreaterThan(0)
    answers('2')
    const d = { question: 'Which lamp for the porch?', options: ['The small one', 'The tall one'], spoken: 'The small lamp, or the tall one?' }
    expect((await readsAs({ d, since: [], heard: 'The tall one.' }, access, signal))!.options).toEqual([0, 1])
    answers('yes')
    expect(await asking(access).borne('The notes: the porch lamp is up.\n\nThe sentence: "The porch has its lamp."', signal)).toBeGreaterThan(0)
    expect(backend.asked.map(({ path, headers }) => [path, headers.authorization])).toEqual([
      ['/api/chief/token', 'Bearer access-1'], ...Array.from({ length: 3 }, () => ['/api/chief/v1/chat/completions', 'Bearer hnc_1'])])
    // As the server asks it, which takes nothing but the words from here (backend/src/lib/chiefRelay.ts `ONE_WORD`).
    for (const { body } of backend.asked.slice(1)) {
      expect(body).toEqual({ model: 'the-model', max_tokens: 1, temperature: 1, logprobs: true, top_logprobs: 12, chat_template_kwargs: { enable_thinking: false }, thinking: { type: 'disabled' },
        messages: [{ role: 'system', content: expect.any(String) }, { role: 'user', content: expect.any(String) }] })
    }
    expect(relay.asked).toEqual([])
  })

  it.each([[401, 'UNAUTHORIZED'], [403, 'COMPUTER_SESSION_REQUIRED']] as const)('renews a sign-in the server answers %i %s, once, and asks again', async (status, code) => {
    backend.reply = (res, asked) => {
      if (asked.path === '/api/auth/refresh') return json(res, 200, { success: true, data: { token: 'access-2', expiresIn: 3_600 } })
      return asked.headers.authorization === 'Bearer access-2' ? withChief(res, asked) : refused(status, code)(res, asked)
    }
    expect((await printed()).out).toBe('hnc_1\n')
    expect(backend.asked.map(({ path, headers }) => [path, headers.authorization])).toEqual([
      ['/api/chief/token', 'Bearer access-1'], ['/api/auth/refresh', undefined], ['/api/chief/token', 'Bearer access-2']])
    expect(readAuthSession()?.accessToken).toBe('access-2')
  })

  it.each<[string, string, () => void]>([
    ['nobody is signed in', SIGN_IN, () => clearAuthSession()],
    ['the sign-in is over', SIGN_IN, () => { backend.reply = refused(401, 'REFRESH_TOKEN_INVALID') }],
    ['the sign-in stays refused', SIGN_IN, () => { backend.reply = (res, asked) => asked.path === '/api/auth/refresh' ? json(res, 200, { success: true, data: { token: 'access-2' } }) : refused(403, 'COMPUTER_SESSION_REQUIRED')(res, asked) }],
    ['the sign-in cannot be renewed', 'this computer\'s sign-in could not be renewed just now', () => { backend.reply = (res, asked) => refused(asked.path === '/api/auth/refresh' ? 503 : 401, 'AUTH_SERVICE_UNAVAILABLE')(res, asked) }],
    ['the server is from before Chief', 'this Harness server has no Chief yet', () => { backend.reply = refused(404, 'NOT_FOUND') }],
    ['the server has no relay', 'Chief is not set up on this Harness server', () => { backend.reply = refused(503, 'CHIEF_NOT_CONFIGURED') }],
    ['the server fails', 'the server answered HTTP_500', () => { backend.reply = refused(500, 'INTERNAL_ERROR') }],
    ['a proxy answers', 'the server answered HTTP_502', () => { backend.reply = (res) => { res.writeHead(502, { 'content-type': 'text/html' }).end('<p>WORDS OF THE SERVER</p>') } }],
    ['the server gives no token', 'the Harness server gave no key', () => { backend.reply = (res) => json(res, 200, { success: true, data: {} }) }],
    ['there is no way to the server', 'the Harness server cannot be reached (TypeError ECONNREFUSED)', () => { (env as { BACKEND_WS_URL: string }).BACKEND_WS_URL = gone.replace('http', 'ws') }],
  ])('says in one line of its own that %s: %s', async (_when, why, make) => {
    make()
    expect(await modelAccess(log)).toBeNull()
    expect(await modelAccess(log)).toBeNull()
    expect(lines).toEqual([`[chief] no model: ${why}`])
    // A no, where waiting does not help, and never a server that is away or fails: by it a round dial keeps its own face (cable/chiefFace.ts).
    expect(isModelRefused()).toBe([SIGN_IN, 'this Harness server has no Chief yet', 'Chief is not set up on this Harness server'].includes(why))
    expect(await printed()).toEqual({ code: 1, out: '', err: `No key for Chief's model: ${why}\n` })
  })

  it('renews nothing for a refusal a renewal cannot mend: one that fails would sign the computer out', async () => {
    backend.reply = refused(403, 'AUTONOMOUS_ENV_MISMATCH')
    expect(await modelAccess(log)).toBeNull()
    expect(backend.asked.map(({ path }) => path)).toEqual(['/api/chief/token'])
    expect(readAuthSession()?.accessToken).toBe('access-1')
  })

  it('says again what is missing once it had been there, and each new reason', async () => {
    backend.reply = refused(404, '')
    await modelAccess(log)
    backend.reply = refused(503, 'CHIEF_NOT_CONFIGURED')
    await modelAccess(log)
    backend.reply = withChief
    expect(await modelAccess(log)).not.toBeNull()
    backend.reply = refused(503, 'CHIEF_NOT_CONFIGURED')
    await modelAccess(log)
    expect(lines).toEqual(['no Chief yet', 'not set up', 'not set up'].map((why) => expect.stringContaining(why)))
  })
})

describe('the key held in memory', () => {
  const MINUTE = 60_000
  afterEach(() => { vi.useRealTimers() })
  /** Only the clock is a stand-in: the requests are real. */
  const at = (minutes: number) => { vi.useFakeTimers({ toFake: ['Date'], now: started + minutes * MINUTE }) }
  let started: number
  beforeEach(() => { started = Date.now(); at(0) })

  it('is asked for once, and again when ten of its thirty minutes are left', async () => {
    const { key } = (await modelAccess(log))!
    expect([await key(), await key()]).toEqual(['hnc_1', 'hnc_1'])
    at(19.9)
    expect(await key()).toBe('hnc_1')
    at(20)
    expect(await key()).toBe('hnc_2')
    at(39)
    expect(await key()).toBe('hnc_2')
    expect(backend.asked).toHaveLength(2)
  })

  it('is renewed once for all who ask at the same moment', async () => {
    const { key } = (await modelAccess(log))!
    at(25)
    expect(new Set(await Promise.all(Array.from({ length: 24 }, () => key())))).toEqual(new Set(['hnc_2']))
    // Refused to each of them, in any order: one new key, and the newer is kept when an older refusal comes late.
    expect(new Set(await Promise.all([key('hnc_2'), ...Array.from({ length: 22 }, () => key('hnc_2')), key()]))).toEqual(new Set(['hnc_3']))
    expect(await key('hnc_2')).toBe('hnc_3')
    expect(await key('hnc_1')).toBe('hnc_3')
    expect(backend.asked).toHaveLength(3)
  })

  it('is used to its end when it cannot be renewed, and then says why there is none', async () => {
    const { key } = (await modelAccess(log))!
    backend.reply = refused(500, 'INTERNAL_ERROR')
    at(29.9)
    expect(await key()).toBe('hnc_1')
    at(30)
    await expect(key()).rejects.toMatchObject({ constructor: NoKey, message: 'the server answered HTTP_500' })
    // With no way to the server the code of that goes with it, also where the sign-in is over as well: a talk says that it is offline (brain/reason.ts).
    const noWay = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) }))
    for (const isOver of [false, true]) {
      if (isOver) signIn('access-1', { expiresAt: Date.now() - 1 })
      await key().catch(sawLine)
      expect(isCutOff(), String(isOver)).toBe(true)
      sawLine()
    }
    noWay.mockRestore()
    signIn()
    backend.reply = withChief
    expect(await key()).toBe('hnc_2')
    // One that was refused is not used to its end.
    backend.reply = refused(401, 'REFRESH_TOKEN_INVALID')
    await expect(key('hnc_2')).rejects.toMatchObject({ constructor: NoKey, message: SIGN_IN })
    await expect(key()).rejects.toMatchObject({ constructor: NoKey, message: SIGN_IN })
  })

  it('is the file\'s with a key file, read again when it is refused', async () => {
    keyFile(JSON.stringify({ key: 'Pump_abc', url: relay.url }))
    const { key } = (await modelAccess(log))!
    keyFile(JSON.stringify({ key: 'Pump_new', url: relay.url }))
    expect(await key()).toBe('Pump_abc')
    expect(await key('Pump_abc')).toBe('Pump_new')
    expect(await key()).toBe('Pump_new')
    rmSync(KEY_FILE)
    expect(await key('Pump_new')).toBe('Pump_new')
    keyFile('{}')
    await expect(key('Pump_new')).rejects.toBeInstanceOf(NoKey)
    expect(backend.asked).toEqual([])
  })
})

describe('the voice', () => {
  const pcm = Buffer.from(Array.from({ length: 30_001 }, (_, i) => i % 251))
  const sound: Reply = (res) => { res.writeHead(200, { 'content-type': 'audio/pcm' }); res.write(pcm.subarray(0, 777), () => res.end(pcm.subarray(777))) }
  const speaking = (reply: Reply): void => { backend.reply = (res, asked) => asked.path === '/api/chief/speech' ? reply(res, asked) : withChief(res, asked) }
  const all = async (pieces: AsyncIterable<Buffer>) => { const heard: Buffer[] = []; for await (const piece of pieces) heard.push(piece); return Buffer.concat(heard) }
  const never = new AbortController().signal
  const voice = async (accessToken: AccessToken = async () => 'access-1') => (await voiceAccess(log, accessToken))!

  it('is the relay\'s with a key file, as the relay is asked, with the feeling that is tagged in the words', async () => {
    relay.reply = sound
    keyFile(JSON.stringify({ key: 'Pump_abc', url: relay.url }))
    expect((await all((await voice()).speak('[happy] Đúng. Yes.', never))).equals(pcm)).toBe(true)
    expect(relay.asked[0]).toMatchObject({
      path: '/elevenlabs/text-to-speech/bIHbv24MWmeRgasZH58o/stream?output_format=pcm_16000&enable_logging=false', headers: { 'xi-api-key': 'Pump_abc' },
      body: { text: '[happy] Đúng. Yes.', model_id: 'eleven_v4_turbo', voice_settings: { speed: 1.04 } },
    })
    // An agent on LIVE has a voice of its own (voices.ts).
    await all((await voice()).speak('Yes.', never, VOICES[0]!.id))
    expect(relay.asked[1]!.path).toBe(`/elevenlabs/text-to-speech/${VOICES[0]!.id}/stream?output_format=pcm_16000&enable_logging=false`)
  })

  // 3 of 29 answers waited 3.1 to 3.9 s for their voice, and 5 more 1.4 to 1.6 s: a connection of its own each time, as none lasts from one answer to the next (2026-12-31).
  it.each(['the relay', 'the Harness server'])('goes over the connection to %s that was opened for it, and nothing is said there before', async (which) => {
    const isFile = which === 'the relay', there = isFile ? relay : backend
    if (isFile) keyFile(JSON.stringify({ key: 'Pump_abc', url: `${relay.url}/of/theirs` }))
    const its = await voice()
    there.asked.length = 0
    there.reply = (res, asked) => asked.method === 'OPTIONS' ? res.writeHead(404).end('no such page') : sound(res, asked)
    await its.opens!()
    // It is free again behind the end of its answer.
    await new Promise(setImmediate)
    const { connections } = there
    await all(its.speak('Yes.', never))
    expect([there.asked.length, there.connections]).toEqual([2, connections])
    expect(there.asked[0]).toMatchObject({ method: 'OPTIONS', path: '/', body: null })
    expect(Object.keys(there.asked[0]!.headers)).not.toEqual(expect.arrayContaining([expect.stringMatching(/key|auth/)]))
    there.reply = refused(500, 'DOWN')
    await its.opens!()
  })
  it('that cannot be reached is no error before it is asked for', async () => {
    keyFile(JSON.stringify({ key: 'Pump_abc', url: gone }))
    await (await voice()).opens!()
  })

  it('is the Harness server\'s with the sign-in it is handed, renewed when refused', async () => {
    const asks: unknown[] = []
    const spoken = await voice(async (options) => { asks.push(options); return options ? 'access-2' : 'access-1' })
    speaking((res, asked) => asked.headers.authorization === 'Bearer access-2' ? sound(res, asked) : refused(401, 'UNAUTHORIZED')(res, asked))
    expect((await all(spoken.speak('Yes.', never))).equals(pcm)).toBe(true)
    expect(asks).toEqual([undefined, { force: true, failedToken: 'access-1' }])
    expect(backend.asked.at(-1)).toMatchObject({ path: '/api/chief/speech', body: { text: 'Yes.' } })
  })

  it('says until when the day\'s allowance is used up, as the relay or the server answers that; a busy moment is none', async () => {
    const until = async (seconds?: number): Promise<number | undefined> => {
      relay.reply = speaking_(seconds)
      const error = await all((await voice()).speak('Yes.', never)).catch((one: unknown) => one)
      expect(error).toBeInstanceOf(VoiceFailed)
      return (error as VoiceFailed).until
    }
    const speaking_ = (seconds?: number): Reply => (res) => { res.writeHead(429, seconds === undefined ? {} : { 'retry-after': String(seconds) }).end() }
    keyFile(JSON.stringify({ key: 'Pump_abc', url: relay.url }))
    const at = Date.now(), is = await until(40_000)
    expect(is! - at).toBeGreaterThanOrEqual(40_000_000)
    expect(is! - at).toBeLessThan(40_060_000)
    expect([await until(2), await until()]).toEqual([undefined, undefined])
  })

  it('gives each piece as it comes', async () => {
    let finish!: () => void
    speaking((res) => { res.writeHead(200, { 'content-type': 'audio/pcm' }); res.write(pcm.subarray(0, 4)); finish = () => res.end(pcm.subarray(4, 8)) })
    const pieces = (await voice()).speak('Yes.', never)[Symbol.asyncIterator]()
    expect((await pieces.next()).value).toEqual(pcm.subarray(0, 4))
    finish()
    expect((await pieces.next()).value).toEqual(pcm.subarray(4, 8))
    expect((await pieces.next()).done).toBe(true)
  })

  it.each<[string, Reply, string, string]>([
    ['the day is used up', refused(429, 'DAILY_SPEECH_LIMIT'), 'the day\'s speech is used up, until midnight UTC', 'DAILY_SPEECH_LIMIT'],
    ['it speaks elsewhere', refused(429, 'SPEECH_BUSY'), 'it is speaking on the person\'s other computers', 'SPEECH_BUSY'],
    ['the relay did not answer', refused(502, 'SPEECH_FAILED'), 'the server answered HTTP_502', 'HTTP_502'],
    ['the answer is no sound', (res) => json(res, 200, { success: true }), 'the server answered something that is no sound', 'NO_SOUND'],
    ['the sound stopped', (res) => { res.writeHead(200, { 'content-type': 'audio/pcm' }); res.write(pcm, () => res.destroy()) }, 'the voice stopped before the end', 'CUT_SHORT'],
    ['the connection breaks', (res) => { res.destroy() }, 'the voice cannot be reached (TypeError UND_ERR_SOCKET)', 'UNREACHABLE'],
  ])('says why words were not said when %s', async (_when, reply, why, code) => {
    const access = await voice()
    speaking(reply)
    const failed = await all(access.speak('Yes.', never)).catch((error: unknown) => error)
    expect(failed).toBeInstanceOf(VoiceFailed)
    expect((failed as Error).message).toEqual(why)
    // What the devices' log shows of it.
    expect(errorKind(failed)).toBe(`VoiceFailed ${code}`)
  })

  it('says so when the sign-in is over', async () => {
    speaking(refused(401, 'UNAUTHORIZED'))
    const gone = (await voiceAccess(log, async (options) => { if (options) throw new AuthSessionError('WORDS OF THE SERVER', 'INVALID_REFRESH'); return 'access-1' }))!
    const failed = await all(gone.speak('Yes.', never)).catch((error: unknown) => error)
    expect([(failed as Error).message, errorKind(failed)]).toEqual([SIGN_IN, 'VoiceFailed INVALID_REFRESH'])
  })

  it('costs a clip nothing to ask for: the server is asked once, and again after words that failed', async () => {
    const paths = () => backend.asked.map(({ path }) => path)
    speaking(sound)
    for (let i = 0; i < 3; i++) await all((await voice()).speak('Yes.', never))
    expect(paths()).toEqual(['/api/chief/speech', '/api/chief/speech', '/api/chief/speech'])
    speaking(refused(502, 'SPEECH_FAILED'))
    await expect(all((await voice()).speak('Yes.', never))).rejects.toBeInstanceOf(VoiceFailed)
    await voice()
    expect(paths().at(-1)).toBe('/api/chief/token')
  })

  it('stops asking when it is told to, for the reason given', async () => {
    let closed!: Promise<unknown>
    speaking((res) => { closed = new Promise((done) => res.once('close', done)); res.writeHead(200, { 'content-type': 'audio/pcm' }); res.write(pcm.subarray(0, 4)) })
    const stop = new AbortController(), pieces = (await voice()).speak('Yes.', stop.signal)[Symbol.asyncIterator]()
    await pieces.next()
    const next = pieces.next()
    stop.abort(new Error('the person touched it'))
    await expect(next).rejects.toThrow('the person touched it')
    await closed
  })

  it('says what is missing in a line of its own', async () => {
    const access = await voice()
    backend.reply = refused(404, '')
    await expect(all(access.speak('Yes.', never))).rejects.toBeInstanceOf(VoiceFailed)
    expect(await voiceAccess(log, async () => 'access-1')).toBeNull()
    expect(await modelAccess(log)).toBeNull()
    expect(lines).toEqual(['[chief] no voice: this Harness server has no Chief yet', '[chief] no model: this Harness server has no Chief yet'])
  })
})

describe('the helper\'s command', () => {
  it('is read as one command by each shell Claude Code runs it in', () => {
    expect(keyHelper('darwin', ['/a b/node', '--flag=x', '/it\'s/cli.js'])).toBe(`'/a b/node' '--flag=x' '/it'"'"'s/cli.js' __chief-key`)
    expect(keyHelper('win32', ['C:\\Program Files\\node.exe', 'C:\\Users\\Anh Dee\\cli.js'])).toBe('"C:\\Program Files\\node.exe" "C:\\Users\\Anh Dee\\cli.js" __chief-key')
  })

  const LOADER = fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url))
  it.skipIf(process.platform === 'win32').each(['entry.ts', 'leanEntry.ts', 'cli.ts'])('prints the key and nothing else, run by /bin/sh from %s', async (entry) => {
    keyFile(JSON.stringify({ key: 'Pump_abc', url: 'https://relay.example' }))
    const command = keyHelper(process.platform, [process.execPath, '--import', LOADER, fileURLToPath(new URL(`../${entry}`, import.meta.url))])
    const { stdout, stderr } = await promisify(execFile)('/bin/sh', ['-c', command], { env: { PATH: process.env.PATH, HOME: accountHome() }, timeout: 60_000 })
    expect({ stdout, stderr }).toEqual({ stdout: 'Pump_abc\n', stderr: '' })
  }, 60_000)
})
