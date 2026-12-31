/**
 * Chief for someone with no key file, whole: a computer signed in to a real Harness server, whose Chief asks a real Claude
 * Code, which asks the server, which asks the relay. Only the relay is a stand-in (harness/chiefRelay.ts), and it knows the
 * server's key alone. One conversation outlives its key, and ends with the sign-in.
 *
 * Needs Claude Code, and MongoDB and Redis from HARNESS_E2E_SERVICES_DIR, as every test on a real server does.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mostly, readsAs } from '../src/chief/brain/reads.js'
import { openSession, type Session } from '../src/chief/brain/session.js'
import { toWhom } from '../src/chief/brain/toWhom.js'
import { KEY_COMMAND, keyHelper, modelAccess, voiceAccess } from '../src/chief/model.js'
import { env } from '../src/config/env.js'
import { AuthSessionManager } from '../src/lib/authRefresh.js'
import { writeAuthSession } from '../src/lib/authSession.js'
import { engineNearby } from '../src/lib/engineBin.js'
import { ChiefRelay, KEY, wordsIn } from './harness/chiefRelay.js'
import { account, startRealBackend, type RealBackend } from './harness/realBackend.js'

const claude = process.env.HARNESSD_TEST_CHIEF_CLAUDE || engineNearby('claude')
const CLI = fileURLToPath(new URL('..', import.meta.url))
const PROMPT = 'Is the PINEAPPLE beta ready?', ANSWER = 'The PINEAPPLE beta is ready.', SPOKEN = 'Open the PINEAPPLE beta tonight?'

describe.skipIf(!process.env.HARNESS_E2E_SERVICES_DIR || !claude)('Chief behind the sign-in', () => {
  const dee = account('dee')
  const lines: string[] = []
  const log = (line: string) => { lines.push(line) }
  let relay: ChiefRelay, backend: RealBackend, session: Session | undefined, folder: string, refreshToken: string

  beforeAll(async () => {
    relay = await ChiefRelay.start()
    relay.mind = () => [ANSWER]
    Object.assign(process.env, { CHIEF_RELAY_URL: relay.url, CHIEF_RELAY_KEY: KEY })
    backend = await startRealBackend([dee], (line) => console.log(line))
    // This process is the computer; Claude Code's helper, a process of its own, finds the same server and sign-in.
    process.env.BACKEND_WS_URL = (env as { BACKEND_WS_URL: string }).BACKEND_WS_URL = backend.wsUrl
    const { code, pollToken } = (await backend.api({ ...dee, token: '' }, '/api/auth/qr/start', 'POST', { label: 'Mac', kind: 'computer' })).body.data
    expect((await backend.api(dee, '/api/auth/qr/approve', 'POST', { code })).status).toBe(200)
    const signedIn = (await backend.api({ ...dee, token: '' }, '/api/auth/qr/claim', 'POST', { pollToken })).body.data
    refreshToken = signedIn.refreshToken
    writeAuthSession({ version: 1, accessToken: signedIn.token, refreshToken, expiresAt: Date.now() + 3_600_000, autonomousEnv: 'prod', computerId: 'c', method: 'qr', updatedAt: 0 })
    folder = mkdtempSync(join(tmpdir(), 'chief-sign-in-'))
  })
  afterAll(async () => {
    await session?.close()
    await backend?.stop()
    await relay?.close()
    if (folder) rmSync(folder, { recursive: true, force: true })
    for (const name of ['CHIEF_RELAY_URL', 'CHIEF_RELAY_KEY', 'BACKEND_WS_URL']) delete process.env[name]
  })

  it('answers through the server, in one conversation that outlives its key, and stops at the sign-out', async () => {
    const access = (await modelAccess(log))!
    expect(access).toMatchObject({ baseUrl: `${backend.url}/api/chief`, model: 'qwen/qwen4-35b-a3b' })
    // This process is Vitest's, not the CLI: the helper is the CLI from its sources.
    const helper = keyHelper(process.platform, [process.execPath, '--import', join(CLI, 'node_modules/tsx/dist/loader.mjs'), join(CLI, 'src/entry.ts')])
    expect(access.keyHelper.endsWith(KEY_COMMAND)).toBe(true)
    session = openSession({ name: 'talk', system: 'You are Chief.', tools: { url: 'http://127.0.0.1:9/mcp', token: 'none' }, model: { ...access, keyHelper: helper }, folder, log })
    expect((await session.ask(PROMPT)).text).toBe(ANSWER)
    const keys = await backend.requests('POST /api/chief/token')

    // Half an hour later: the key it holds has run out.
    const { Redis } = createRequire(join(CLI, '../backend/package.json'))('ioredis')
    const redis = new Redis(backend.redisUrl)
    const held = await redis.keys('hnauth:chief:*')
    expect(held.length).toBeGreaterThan(0)
    await redis.del(...held)
    await redis.quit()
    expect((await session.ask('And now?')).text).toBe(ANSWER)
    expect(await backend.requests('POST /api/chief/token')).toBeGreaterThan(keys)
    // The same conversation: the relay was sent its first words again.
    expect(JSON.stringify(relay.looks.at(-1)!.request.messages)).toContain(PROMPT)
    expect(lines.filter((line) => /ended|started again|failed/.test(line))).toEqual([])

    // Whom words were for, and what a second reader takes them for: each one word, from the same model by the same way.
    const { signal } = new AbortController()
    relay.whom = () => 0.9
    relay.reads = () => '2'
    expect(await toWhom({ heard: 'And the PINEAPPLE one?', past: [] }, access, signal)).toBeGreaterThan(0)
    const d = { question: 'Which beta goes first?', options: ['The small one', 'The PINEAPPLE one'], spoken: 'The small one first, or PINEAPPLE?' }
    expect(mostly((await readsAs({ d, since: [{ who: 'Chief', words: d.spoken }], heard: 'PINEAPPLE.' }, access, signal))!)).toBe(1)
    expect(relay.judged).toEqual(['And the PINEAPPLE one?'])

    const signIn = new AuthSessionManager(backend.url)
    const voice = (await voiceAccess(log, (options) => signIn.accessToken(options)))!
    const heard: Buffer[] = []
    for await (const piece of voice.speak(SPOKEN, new AbortController().signal)) heard.push(piece)
    expect(wordsIn(Buffer.concat(heard))).toBe(SPOKEN)

    expect((await backend.api({ ...dee, token: '' }, '/api/auth/revoke', 'POST', { refreshToken })).status).toBe(200)
    const before = relay.sent.length
    await expect(session.ask('Still there?')).rejects.toMatchObject({ kind: 'refused' })
    expect(await modelAccess(log)).toBeNull()
    expect(lines.at(-1)).toBe('[chief] no model: sign in to Harness on this computer (harness login)')
    expect(relay.sent.length).toBe(before)

    // What was asked, answered and said is in no line of the server's, nor is the key it holds.
    const written = readFileSync(backend.logPath, 'utf8')
    for (const secret of ['PINEAPPLE', KEY, relay.url]) expect(written).not.toContain(secret)
    // And the relay was told nothing of who asks.
    expect(relay.sent.join('\n')).not.toMatch(new RegExp(`${dee.email}|${dee.id}|user_id|hnc_|hna_`))
  })
})
