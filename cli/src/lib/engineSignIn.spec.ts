import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { inspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computerSleeps } from '../testing/computerSleep.js'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive } from '../testing/spawnedRuns.js'
import { ADDING, onSignInOver, whetherAnothers } from './addingAccount.js'
import { browserPageOf, deviceSignInOf, engineExecutable, EngineSignInLine, EngineSignIns, finishFirstRun, loopbackRedirectOf, printedSignInPageOf, SIGN_IN_PINS,
  OPAQUE_PAGE_WAIT_MS, signInPage, startEngineLogin, trustHarnessFolder, type EngineLogin, type LoginAt, type SignInEngine } from './engineSignIn.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

/** What a finished sign-in recorded of the engine's first-run screens: never the person's own `.claude.json`. */
const firstRuns: SignInEngine[] = []
/** The folders a finished sign-in trusted: never in the person's own settings. */
const trusted: string[] = []
/** What the sign-ins logged: never the person's own log. */
const logged: string[] = []
/** How each sign-in ended, as it is counted (#5944). */
const ends: string[] = []
beforeEach(() => { ends.length = 0 })
const signInsOf = (start: (engine: SignInEngine) => EngineLogin, replay?: (url: string) => Promise<number>, now?: () => number,
  codexPorts?: readonly number[]) =>
  new EngineSignIns(start, replay, now, (engine) => { firstRuns.push(engine) }, (engine, folder) => { trusted.push(`${engine} ${folder}`) },
    (line) => { logged.push(line) }, codexPorts, (engine, end) => { ends.push(`${engine} ${end}`) })

/** Another program's words, as any outside text in #5366's tests. */
const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'.repeat(30).slice(0, 2000)

// Claude Code 2.1.347's `claude auth login`: the page it prints for a browser elsewhere is for its own client and returns to
// Claude's code page; the one it hands BROWSER on Linux returns to its login on this machine, at a port it picks (#4645).
const CLAUDE_CLIENT = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
const CODE_REDIRECT = 'redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback'
const CODE_PAGE = `https://claude.com/cai/oauth/authorize?code=true&client_id=${CLAUDE_CLIENT}&response_type=code&${CODE_REDIRECT}`
  + '&scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainference+user%3Asessions%3Aclaude_code+user%3Amcp_servers+user%3Afile_upload'
  + '&code_challenge=abc&code_challenge_method=S256&state=s'
// Claude Code 2.1.6 and older print claude.ai's or console.anthropic.com's page, for the same client, returning to
// console.anthropic.com's code page (#5411).
const OLD_REDIRECT = 'redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback'
const OLD_PAGE = CODE_PAGE.replace('https://claude.com/cai/', 'https://claude.ai/').replace(CODE_REDIRECT, OLD_REDIRECT)
const localPageAt = (host: string) => CODE_PAGE.replace(CODE_REDIRECT, `redirect_uri=${encodeURIComponent(`http://${host}/callback`)}`)
const LOCAL_PAGE = localPageAt('localhost:57823')
const OUTPUT = `Opening browser to sign in…\nIf the browser didn't open, visit: ${CODE_PAGE}\nPaste code here if prompted > `
// Claude Code 2.1.347 online prints an opaque page instead: claude.ai's, one key of its own (`z-` and 43 characters, a
// made-up one here), no client and no redirect; the page it hands BROWSER is still the whole one (#5460).
const OPAQUE_PAGE = `https://claude.ai/oauth/authorize?z-${'aB3_-xYz9Q'.repeat(4)}k7M`
const OPAQUE_OUTPUT = OUTPUT.replace(CODE_PAGE, OPAQUE_PAGE)
/** How cross-spawn (execa's, which Claude Code's npm builds run BROWSER by) escapes an argument for cmd.exe. */
const caretEscaped = (text: string) => text.replace(/([()\][%!^"`<>&|;, *?])/g, '^$1')

/** A login that prints its page and waits. BROWSER's page is Claude Code's alone: [local] is the one it handed BROWSER
 *  (null: none yet), and `false` gives a login with no BROWSER page, as Codex's everywhere (#5390, #5460). Its `end` is what a sign-in ends it by (engineSignIn.windows.spec.ts has the tree a real one
 *  ends on Windows). */
function fakeLogin(local: string | null | false = LOCAL_PAGE) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
  })
  const typed: string[] = []
  child.stdin.on('data', (d: Buffer) => typed.push(d.toString()))
  const close = (status: number) => { child.exitCode = status; child.emit('close', status) }
  const end = vi.fn(), done = vi.fn()
  return { login: { child: child as never, end, ...(local === false ? {} : { page: () => local }), done }, child, typed, close, end, done }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

// Codex rust-v0.177.4's `codex login`: it prints its page on stderr on every platform (codex-rs/cli/src/login.rs:124-126),
// which is for Codex's own client and returns to localhost:1455, and asks for no code; BROWSER is set for it on Linux alone, and
// its page is the printed one there too (#5390). Its callback answers 302 to its own /success, and it ends once a browser opens
// that (the Dell, 2026-11-06).
const CODEX_CLIENT = 'app_EMoamEEZ73f0CkXaXp7hrann'
const CODEX_PAGE = `https://auth.openai.com/oauth/authorize?response_type=code&client_id=${CODEX_CLIENT}`
  + '&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&scope=openid%20profile%20email%20offline_access'
  + '&code_challenge=abc&code_challenge_method=S256&id_token_add_organizations=true&codex_cli_simplified_flow=true'
  + '&state=s&originator=codex_cli_rs'
const codexOutputOf = (page: string) => 'Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to '
  + `authenticate:\n\n${page}\n\nOn a remote or headless machine? Use \`codex login --device-auth\` instead.\n`
const CODEX_OUTPUT = codexOutputOf(CODEX_PAGE)

// `codex login --device-auth`, on stdout: its words, order and colours as they are in Codex 0.175.0's and 0.179.0-alpha.5.1's
// executables, with a made-up code. Its note in a colour of its own stands between `one-time code` and the code.
const DEVICE_PAGE = 'https://auth.openai.com/codex/device', USER_CODE = 'ABCD-12345'
const deviceOutputOf = (page: string, code: string) => '\nWelcome to Codex [v\x1b[90m0.178.0\x1b[0m]\n\x1b[90mOpenAI\'s command-line coding agent\x1b[0m\n\n'
  + 'Follow these steps to sign in with ChatGPT using device code authorization:\n\n'
  + `1. Open this link in your browser and sign in to your account\n   \x1b[94m${page}\x1b[0m\n\n`
  + `2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m\n   \x1b[94m${code}\x1b[0m\n\n`
  + '\x1b[90mContinue only if you started this login in Codex. If a website or another person gave you this code, cancel.\x1b[0m\n'
const DEVICE_OUTPUT = deviceOutputOf(DEVICE_PAGE, USER_CODE)

describe('Codex signed in from Chat UI', () => {
  it('starts codex login when asked for Codex, answers the page it printed alone, and is done when it ends', async () => {
    const f = fakeLogin(false)
    const start = vi.fn(() => f.login)
    const replay = vi.fn(async () => 302)
    const signIns = signInsOf(start, replay)
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toMatchObject({ state: 'starting' })
    expect(start).toHaveBeenCalledWith('codex')
    f.child.stderr.write(CODEX_OUTPUT)
    await tick()
    // The phone gets its whole page unchanged.
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toEqual({ ok: true, state: 'page', url: CODEX_PAGE, codeUrl: null })
    expect(await signIns.read({ operationId: 'op1', engine: 'codex', callback: 'http://localhost:1455/auth/callback?code=c&state=s' }))
      .toMatchObject({ state: 'checking' })
    expect(replay).toHaveBeenCalledWith('http://127.0.0.1:1455/auth/callback?code=c&state=s')
    f.close(0)
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toEqual({ ok: true, state: 'done' })
    expect(f.end).not.toHaveBeenCalled()
  })

  it('reads its page from its output alone, never from BROWSER', async () => {
    const f = fakeLogin(CODEX_PAGE.replace('state=s', 'state=browser'))
    const signIns = signInsOf(() => f.login, vi.fn())
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toMatchObject({ state: 'starting' })
    f.child.stderr.write(CODEX_OUTPUT)
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toMatchObject({ state: 'page', url: CODEX_PAGE })
  })

  it('says Codex refused in a fixed line', async () => {
    const f = fakeLogin(false)
    const signIns = signInsOf(() => f.login, vi.fn(async () => 302))
    await signIns.read({ operationId: 'op1', engine: 'codex' })
    f.child.stderr.write(CODEX_OUTPUT)
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toMatchObject({ state: 'page', url: CODEX_PAGE })
    f.child.stderr.write('Error logging in: bad\n')
    await tick()
    f.close(1)
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toEqual({ error: 'SIGN_IN_FAILED', detail: 'Codex did not take it. Try again.' })
  })

  // Read as Claude's is (#5385): the whole output with its colour codes taken out, each leaving a line break, and the page
  // only once a character after it has come.
  it.each([
    ['in colour', [codexOutputOf(`\x1b[94m${CODEX_PAGE}\x1b[0m`)]],
    ['split inside its page', [CODEX_OUTPUT.slice(0, CODEX_OUTPUT.indexOf('&state=')), CODEX_OUTPUT.slice(CODEX_OUTPUT.indexOf('&state='))]],
    ['in colour, split inside a colour code and inside its page', [
      'navigate to this URL to authenticate:\n\n\x1b[', `94m${CODEX_PAGE.slice(0, 40)}`, `${CODEX_PAGE.slice(40)}\x1b[0m\n\nOn a remote`]],
    ['with nothing after it yet', [`navigate to this URL to authenticate:\n\n${CODEX_PAGE}`, '\n']],
  ])('waits for the whole page it printed, then gives it: %s', async (_, chunks) => {
    const f = fakeLogin(false)
    const signIns = signInsOf(() => f.login, vi.fn())
    for (const chunk of chunks) {
      expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toMatchObject({ state: 'starting' })
      f.child.stderr.write(chunk)
      await tick()
    }
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toEqual({ ok: true, state: 'page', url: CODEX_PAGE, codeUrl: null })
  })

  // Codex's issuer is only a default (codex-rs/login/src/server.rs DEFAULT_ISSUER): a Codex set to another one gets the
  // fixed line and no page, as does any page off auth.openai.com's, or one that does not return to this machine. The log
  // names the check that refused it, never the page (#5411).
  const REDIRECT = 'redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=s'
  it.each([
    ['http', 'scheme', `http://auth.openai.com/oauth/authorize?${REDIRECT}`],
    ['another host', 'host', `https://evil.example/oauth/authorize?${REDIRECT}`],
    ['another issuer', 'host', `https://auth.example.com/oauth/authorize?${REDIRECT}`],
    ['Claude\'s host', 'host', `https://claude.com/cai/oauth/authorize?${REDIRECT}`],
    ['a lookalike under evil.example', 'host', `https://auth.openai.com.evil.example/oauth/authorize?${REDIRECT}`],
    ['a lookalike host', 'host', `https://auth-openai.com/oauth/authorize?${REDIRECT}`],
    ['its host as userinfo', 'host', `https://auth.openai.com@evil.example/oauth/authorize?${REDIRECT}`],
    ['userinfo before its host', 'host', `https://evil.example@auth.openai.com/oauth/authorize?${REDIRECT}`],
    ['a port', 'host', `https://auth.openai.com:8443/oauth/authorize?${REDIRECT}`],
    ['a backslash', 'form', `https://auth.openai.com\\@evil.example/oauth/authorize?${REDIRECT}`],
    ['another path', 'path', `https://auth.openai.com/elsewhere?${REDIRECT}`],
    ['a fragment', 'fragment', `${CODEX_PAGE}#state=t`],
    ['a redirect off this machine', 'redirect', CODEX_PAGE.replace('http%3A%2F%2Flocalhost%3A1455', 'https%3A%2F%2Fevil.example')],
    ['no redirect', 'redirect', CODEX_PAGE.replace('&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback', '')],
    // Another program's page on OpenAI's own host would have the phone's code replayed to the port it chose: only Codex's
    // client, returning to Codex's own login server, passes (codex-rs/login/src/server.rs, auth/manager.rs; #5390).
    ['another client', 'client', CODEX_PAGE.replace(CODEX_CLIENT, 'app_X')],
    ['no client', 'client', CODEX_PAGE.replace(`&client_id=${CODEX_CLIENT}`, '')],
    ['a second client', 'client', CODEX_PAGE.replace('&state=s', '&client_id=app_X&state=s')],
    ['a port of its own', 'redirect', CODEX_PAGE.replace('localhost%3A1455', 'localhost%3A49152')],
    ['the port between Codex\'s two', 'redirect', CODEX_PAGE.replace('localhost%3A1455', 'localhost%3A1456')],
    ['another path', 'redirect', CODEX_PAGE.replace('%2Fauth%2Fcallback', '%2Fcallback')],
    ['a second redirect', 'redirect', CODEX_PAGE.replace('&state=s', '&redirect_uri=http%3A%2F%2Flocalhost%3A49152%2Fauth%2Fcallback&state=s')],
  ])('a page it printed off Codex\'s own host opens nothing and says so: %s', async (_, reason, printed) => {
    logged.length = 0
    const f = fakeLogin(false)
    const signIns = signInsOf(() => f.login, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'codex' })
    f.child.stderr.write(codexOutputOf(printed))
    await tick()
    const answer = await signIns.read({ operationId: 'op1', engine: 'codex' })
    expect(answer).toEqual({ error: 'SIGN_IN_FAILED', detail: 'That sign-in page isn\'t Codex\'s. Try again.' })
    expect(f.end).toHaveBeenCalledTimes(1)
    expect(logged).toEqual([`[engine-sign-in] codex · page refused · ${reason}`])
    expect(JSON.stringify([answer, logged])).not.toMatch(/oauth|redirect_uri|evil|example|claude\.com|openai\.com|8443/)
  })

  // Codex's login server listens on 127.0.0.1, at 1455, or at 1457 when 1455 is taken (codex-rs/login/src/server.rs).
  it.each([
    ['its fallback port', CODEX_PAGE.replace('localhost%3A1455', 'localhost%3A1457')],
    ['127.0.0.1', CODEX_PAGE.replace('localhost%3A1455', '127.0.0.1%3A1455')],
  ])('Codex\'s own page passes, returning to %s', async (_, printed) => {
    const f = fakeLogin(false)
    const signIns = signInsOf(() => f.login, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'codex' })
    f.child.stderr.write(codexOutputOf(printed))
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toEqual({ ok: true, state: 'page', url: printed, codeUrl: null })
  })

  it('follows the login to its own page on the same port, and nowhere else', async () => {
    const { createServer } = await import('node:http')
    const seen: string[] = []
    const server = createServer((request, response) => {
      seen.push(request.url ?? '')
      if (request.url?.startsWith('/auth/callback')) response.writeHead(302, { location: request.url.includes('away') ? 'http://example.com/x' : '/success' })
      else response.writeHead(200)
      response.end()
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const page = CODEX_PAGE.replace('1455', String(port))
    try {
      for (const callback of [`http://localhost:${port}/auth/callback?code=c`, `http://localhost:${port}/auth/callback?code=away`]) {
        const f = fakeLogin(false)
        // A port of the system's choosing: Codex's own two may be another login's on this computer.
        const signIns = signInsOf(() => f.login, undefined, undefined, [port])
        await signIns.read({ operationId: 'op1', engine: 'codex' })
        f.child.stderr.write(codexOutputOf(page))
        await tick()
        expect(await signIns.read({ operationId: 'op1', engine: 'codex', callback })).toMatchObject({ state: 'checking' })
      }
      expect(seen).toEqual(['/auth/callback?code=c', '/success', '/auth/callback?code=away'])
    } finally {
      server.close()
    }
  })
})

describe('Claude Code signed in from Chat UI', () => {
  it('reads both pages: the one for a browser elsewhere, and where the localhost one returns', () => {
    expect(printedSignInPageOf('claude', OUTPUT)).toBe(CODE_PAGE)
    expect(printedSignInPageOf('claude', 'Opening browser to sign in…')).toBeNull()
    expect(loopbackRedirectOf(LOCAL_PAGE)?.port).toBe('57823')
    expect(loopbackRedirectOf(CODE_PAGE)).toBeNull()
  })

  it('answers the localhost page, hands the caught redirect to the login there, and is done when it ends', async () => {
    const f = fakeLogin()
    const replay = vi.fn(async () => 200)
    const signIns = signInsOf(() => f.login, replay)
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toMatchObject({ state: 'starting' })
    f.child.stdout.write(OUTPUT)
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: LOCAL_PAGE, codeUrl: CODE_PAGE })
    expect(await signIns.read({ operationId: 'op1', engine: 'claude', callback: 'http://localhost:57823/callback?code=c&state=s' }))
      .toMatchObject({ state: 'checking' })
    expect(replay).toHaveBeenCalledWith('http://127.0.0.1:57823/callback?code=c&state=s')
    f.close(0)
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'done' })
    expect(f.done).toHaveBeenCalled()
  })

  // System default's own: its account's mark goes on the sign-in too, though it has no folder of Harness's (#6030).
  it('tells that System default was signed in to, by its engine, as it ends, and when it ends otherwise', async () => {
    const over: [string | null, boolean, string][] = []
    const stop = onSignInOver((home, done, engine) => { over.push([home, done, engine]) })
    try {
      for (const status of [0, 1]) {
        const f = fakeLogin()
        const signIns = signInsOf(() => f.login, vi.fn(async () => 200))
        await signIns.read({ operationId: 'op1', engine: 'claude' })
        f.child.stdout.write(OUTPUT)
        await tick()
        f.close(status)
        await signIns.read({ operationId: 'op1', engine: 'claude' })
      }
    } finally { stop() }
    expect(over).toEqual([[null, true, 'claude'], [null, false, 'claude']])
  })

  // Review of #3149: a token exchange slower than the replay's 20 s wait still signs in.
  it('lets the login\'s own exit decide when the replay of its redirect fails, and says not delivered only when it failed', async () => {
    for (const [status, after] of [[0, { ok: true, state: 'done' }], [1, { error: 'NOT_DELIVERED' }]] as const) {
      const f = fakeLogin()
      const signIns = signInsOf(() => f.login, vi.fn(async () => { throw new Error('timed out') }))
      await signIns.read({ operationId: 'op1', engine: 'claude' })
      f.child.stdout.write(OUTPUT)
      await tick()
      await signIns.read({ operationId: 'op1', engine: 'claude' })
      expect(await signIns.read({ operationId: 'op1', engine: 'claude', callback: 'http://localhost:57823/callback?code=c&state=s' }))
        .toMatchObject({ state: 'checking' })
      f.close(status)
      expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toMatchObject(after)
    }
    // Already gone when the replay failed: not delivered at once.
    const f = fakeLogin()
    const signIns = signInsOf(() => f.login, vi.fn(async () => { f.child.exitCode = 1; throw new Error('refused') }))
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OUTPUT)
    await tick()
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    expect(await signIns.read({ operationId: 'op1', engine: 'claude', callback: 'http://localhost:57823/callback?code=c&state=s' }))
      .toMatchObject({ error: 'NOT_DELIVERED' })
  })

  it('tells a redirect or code for a sign-in no longer here to start again, and starts none for it', async () => {
    const start = vi.fn(() => fakeLogin().login)
    const signIns = signInsOf(start, vi.fn(async () => 200))
    expect(await signIns.read({ operationId: 'gone', engine: 'claude', callback: 'http://localhost:57823/callback?code=c' }))
      .toMatchObject({ error: 'SIGN_IN_EXPIRED' })
    expect(await signIns.read({ operationId: 'gone', engine: 'claude', code: 'abc#def' })).toMatchObject({ error: 'SIGN_IN_EXPIRED' })
    expect(start).not.toHaveBeenCalled()
  })

  it('never reaches another port or path of this machine', async () => {
    const f = fakeLogin()
    const replay = vi.fn(async () => 200)
    const signIns = signInsOf(() => f.login, replay)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OUTPUT)
    await tick()
    for (const callback of ['http://localhost:22/callback?code=c', 'http://localhost:57823/admin', 'https://localhost:57823/callback']) {
      expect(await signIns.read({ operationId: 'op1', engine: 'claude', callback })).toMatchObject({ error: 'NOT_EXPECTED' })
    }
    expect(replay).not.toHaveBeenCalled()
  })

  it('falls back to the code page, a few seconds on, when BROWSER was handed nothing; the code goes into its input', async () => {
    const f = fakeLogin(null)
    let now = 0
    const signIns = signInsOf(() => f.login, vi.fn(), () => now)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OUTPUT)
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toMatchObject({ state: 'starting' })
    now = 5_000
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toMatchObject({ state: 'page', url: CODE_PAGE })
    await signIns.read({ operationId: 'op1', engine: 'claude', code: ' abc#def \n' })
    await tick()
    expect(f.typed.join('')).toBe('abc#def\n')
  })

  // A login whose BROWSER is not read: no localhost page is on its way, and the code page is not held back for one (#5390).
  it('answers the code page at once from a login with no BROWSER page', async () => {
    const f = fakeLogin(false)
    const signIns = signInsOf(() => f.login, vi.fn(), () => 0)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OUTPUT)
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: CODE_PAGE, codeUrl: CODE_PAGE })
  })

  // #5460: the opaque page names no client and no redirect, so it is sent only beside the page BROWSER was handed, once
  // that one passed the pins; the phone opens that one.
  it("sends today's opaque printed page once the page BROWSER was handed passes", async () => {
    const f = fakeLogin()
    const signIns = signInsOf(() => f.login, vi.fn(), () => 0)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OPAQUE_OUTPUT)
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: LOCAL_PAGE, codeUrl: OPAQUE_PAGE })
    expect(f.end).not.toHaveBeenCalled()
  })

  // #5844: Claude Code 2.1.353 on a MacBook Pro printed its opaque page at 0.1 s and handed BROWSER its page at 3.6 s
  // (a throwaway home, signed in to nothing). The opaque page is never sent alone, so it waits for that one.
  it('waits for the page BROWSER is handed seconds after the opaque one, as on a MacBook Pro', async () => {
    logged.length = 0
    let local: string | null = null
    const f = fakeLogin(null)
    const login = { ...f.login, page: () => local }
    let now = 0
    const signIns = signInsOf(() => login, vi.fn(), () => now)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OPAQUE_OUTPUT)
    await tick()
    now = 3_500
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toMatchObject({ state: 'starting' })
    local = LOCAL_PAGE
    now = 3_600
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: LOCAL_PAGE, codeUrl: OPAQUE_PAGE })
    expect(logged).toEqual([])
  })

  // Nothing was refused there: no page came, so the person is not sent looking for a wrong one (#5844).
  it('says Claude Code opened no page when BROWSER was handed nothing beside the opaque one, naming neither page', async () => {
    logged.length = 0
    const f = fakeLogin(null)
    let now = 0
    const signIns = signInsOf(() => f.login, vi.fn(), () => now)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OPAQUE_OUTPUT)
    await tick()
    now = OPAQUE_PAGE_WAIT_MS - 1
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toMatchObject({ state: 'starting' })
    now = OPAQUE_PAGE_WAIT_MS
    const answer = await signIns.read({ operationId: 'op1', engine: 'claude' })
    expect(answer).toEqual({ error: 'SIGN_IN_FAILED', detail: 'Claude Code did not open its sign-in page. Try again.' })
    expect(f.end).toHaveBeenCalledTimes(1)
    expect(logged).toEqual(['[engine-sign-in] claude · no page from BROWSER'])
  })

  it('says at once that Claude Code opened no page from a login whose BROWSER is not read', async () => {
    logged.length = 0
    const f = fakeLogin(false)
    const signIns = signInsOf(() => f.login, vi.fn(), () => 0)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OPAQUE_OUTPUT)
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' }))
      .toEqual({ error: 'SIGN_IN_FAILED', detail: 'Claude Code did not open its sign-in page. Try again.' })
    expect(logged).toEqual(['[engine-sign-in] claude · no page from BROWSER'])
  })

  it.each([
    ['unconfirmed', CODE_PAGE],
    ['client', LOCAL_PAGE.replace(CLAUDE_CLIENT, '00000000-0000-4000-8000-000000000000')],
    ['host', LOCAL_PAGE.replace('https://claude.com/', 'https://evil.example/')],
  ])('refuses the opaque page beside a page BROWSER was handed that fails: %s', async (reason, local) => {
    logged.length = 0
    const f = fakeLogin(local)
    const signIns = signInsOf(() => f.login, vi.fn(), () => 0)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OPAQUE_OUTPUT)
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toMatchObject({ error: 'SIGN_IN_FAILED' })
    expect(logged).toEqual([`[engine-sign-in] claude · page refused · ${reason}`])
  })

  // Its exact host, path and one key alone: any other page without a client is refused as before, whatever BROWSER had.
  it.each([
    ['client', OPAQUE_PAGE.replace('https://claude.ai/', 'https://claude.com/')],
    ['client', OPAQUE_PAGE.replace('https://claude.ai/', 'https://platform.claude.com/')],
    ['path', OPAQUE_PAGE.replace('/oauth/authorize', '/oauth/other')],
    ['scheme', OPAQUE_PAGE.replace('https:', 'http:')],
    ['client', `${OPAQUE_PAGE}&x=1`],
    ['client', `${OPAQUE_PAGE}=v`],
    ['client', OPAQUE_PAGE.replace('k7M', 'k7')],
    ['client', OPAQUE_PAGE.replace('k7M', 'k7MM')],
    ['client', OPAQUE_PAGE.replace('?z-', '?Z-')],
    ['client', OPAQUE_PAGE.replace('k7M', 'k7.')],
    ['fragment', `${OPAQUE_PAGE}#x`],
    ['host', OPAQUE_PAGE.replace('https://claude.ai/', 'https://claude.ai:444/')],
    // Its form from its start: another host's page that ends in it, and a host one character off.
    ['host', `https://evil.example/${OPAQUE_PAGE}`],
    ['host', OPAQUE_PAGE.replace('claude.ai', 'claude-ai')],
  ])('refuses a printed page that is not the exact opaque form: %s, %s', async (reason, printed) => {
    logged.length = 0
    const f = fakeLogin()
    const signIns = signInsOf(() => f.login, vi.fn(), () => 0)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OPAQUE_OUTPUT.replace(OPAQUE_PAGE, printed))
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toMatchObject({ error: 'SIGN_IN_FAILED' })
    expect(logged).toEqual([`[engine-sign-in] claude · page refused · ${reason}`])
  })

  // #5460: on Windows BROWSER is a `.cmd` that writes the command line cmd.exe ran it by, as no batch reads a page with
  // `&` and `%` from its arguments safely: the page is the one URL in it, however its caller quoted and escaped it.
  it.each([
    ['a shell', String.raw`C:\WINDOWS\system32\cmd.exe /d /s /c ""C:\T\browser.cmd" "${LOCAL_PAGE}""`],
    ['its argument quoted', String.raw`C:\WINDOWS\system32\cmd.exe /d /s /c ""C:\T\browser.cmd" "\"${LOCAL_PAGE}\"""`],
    ['cross-spawn', String.raw`C:\WINDOWS\system32\cmd.exe /d /s /c "^"C:\T\browser.cmd^" ^"\^"${caretEscaped(LOCAL_PAGE)}\^"^""`],
    ['bare', String.raw`C:\WINDOWS\system32\cmd.exe /c C:\T\browser.cmd ${LOCAL_PAGE.replaceAll('&', '^&')}`],
  ])('reads the page from the command line a Windows BROWSER was run by: %s', (_, line) => {
    expect(browserPageOf(`${line}\r\n`, 'win32')).toBe(LOCAL_PAGE)
  })

  it('reads no page from a Windows command line with none, or with two', () => {
    expect(browserPageOf(String.raw`C:\WINDOWS\system32\cmd.exe /c C:\T\browser.cmd` + '\r\n', 'win32')).toBeNull()
    expect(browserPageOf(`cmd.exe /c b.cmd ${LOCAL_PAGE} ${CODE_PAGE}`, 'win32')).toBeNull()
    expect(browserPageOf('', 'win32')).toBeNull()
    expect(browserPageOf(`${LOCAL_PAGE}\n`, 'linux')).toBe(LOCAL_PAGE)
    expect(browserPageOf(`${LOCAL_PAGE}\n`, 'darwin')).toBe(LOCAL_PAGE)
    expect(browserPageOf('\n', 'darwin')).toBeNull()
  })

  it('says Claude refused in a fixed line; a new id stops the sign-in before it', async () => {
    const first = fakeLogin(), second = fakeLogin()
    const start = vi.fn().mockReturnValueOnce(first.login).mockReturnValueOnce(second.login)
    const signIns = signInsOf(start, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    first.child.stdout.write(`${OUTPUT}\nInvalid code`)
    await tick()
    first.close(1)
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ error: 'SIGN_IN_FAILED', detail: 'Claude did not take it. Try again.' })
    await signIns.read({ operationId: 'op2', engine: 'claude' })
    expect(start).toHaveBeenCalledTimes(2)
    expect(await signIns.read({})).toEqual({ error: 'INVALID_REQUEST' })
  })

  // #5366: the page is read from the engine's mixed output, so another program's "visit:" line can be caught there; the
  // phone opens it, so a page off Claude's own sign-in hosts opens nothing. The log names the check that refused it, never
  // the page (#5411).
  it.each([
    ['host', 'https://evil.example/cai/oauth/authorize'],
    ['host', 'https://claude.com.evil.example/cai/oauth/authorize?x=1'],
    ['host', 'https://evilclaude.com/cai/oauth/authorize'],
    ['host', 'https://claude.ai@evil.example/oauth/authorize'],
    ['host', 'https://evil.example/?next=claude.com/oauth/authorize'],
    ['host', 'https://user@claude.com/cai/oauth/authorize'],
    ['host', 'https://claude.com:8443/cai/oauth/authorize'],
    ['host', 'https://www.claude.ai/oauth/authorize'],
    ['path', 'https://claude.com/cai/login'],
    ['path', 'https://claude.ai/'],
    ['path', 'https://platform.claude.com/oauth/authorized-elsewhere'],
    // Node reads host claude.com here, but the phone's Dart reads userinfo `claude.com\` and host evil.example.
    ['form', 'https://claude.com\\@evil.example/oauth/authorize'],
    ['host', 'https://claude.com@evil.example/oauth/authorize'],
    ['host', 'https://user@claude.com/oauth/authorize'],
    // A Cyrillic а: Node punycodes it to xn--…, never claude.com; printed, the page is read up to it, as `https://cl`.
    ['host', 'https://cl\u0430ude.com/oauth/authorize'],
    // Node decodes it to claude.com; a strict reading does not.
    ['host', 'https://claude%2Ecom/oauth/authorize'],
    // http: refused at once, never left starting until the sign-in's time is up.
    ['scheme', 'http://claude.com/cai/oauth/authorize'],
    // #5411: Claude Code 2.1.6's page, for another client or returning elsewhere than console.anthropic.com's code page.
    ['client', OLD_PAGE.replace(CLAUDE_CLIENT, '00000000-0000-4000-8000-000000000000')],
    ['client', OLD_PAGE.replace('https://claude.ai/', 'https://console.anthropic.com/').replace(CLAUDE_CLIENT, '00000000-0000-4000-8000-000000000000')],
    ['redirect', OLD_PAGE.replace(OLD_REDIRECT, `redirect_uri=${encodeURIComponent('https://console.anthropic.com/oauth/other')}`)],
    ['redirect', OLD_PAGE.replace(OLD_REDIRECT, `redirect_uri=${encodeURIComponent('https://console.anthropic.com.evil.example/oauth/code/callback')}`)],
    ['redirect', OLD_PAGE.replace('https://claude.ai/', 'https://console.anthropic.com/').replace(OLD_REDIRECT, `redirect_uri=${encodeURIComponent('https://evil.example/oauth/code/callback')}`)],
    // #5411: a fragment is read by no login, and the phone's reader may take it otherwise.
    ['fragment', `${CODE_PAGE}#client_id=00000000-0000-4000-8000-000000000000`],
    ['fragment', `${CODE_PAGE}#`],
    // #5411: on Claude's own host, but another program's login, for its own client or returning where it waits, would sign
    // the person in to that program. Only Claude Code's own client, returning to Claude's code page, passes; a Claude Code
    // set to another client (CLAUDE_CODE_OAUTH_CLIENT_ID) is refused too.
    ['client', CODE_PAGE.replace(CLAUDE_CLIENT, '00000000-0000-4000-8000-000000000000')],
    ['client', CODE_PAGE.replace(`&client_id=${CLAUDE_CLIENT}`, '')],
    ['client', CODE_PAGE.replace('&state=s', '&client_id=00000000-0000-4000-8000-000000000000&state=s')],
    // A second client named so that a reader that decodes, or ignores case, takes it as the one.
    ['client', CODE_PAGE.replace('&state=s', '&client%5Fid=00000000-0000-4000-8000-000000000000&state=s')],
    ['client', CODE_PAGE.replace('&state=s', '&Client_ID=00000000-0000-4000-8000-000000000000&state=s')],
    ['redirect', CODE_PAGE.replace(CODE_REDIRECT, `redirect_uri=${encodeURIComponent('https://evil.example/oauth/code/callback')}`)],
    ['redirect', CODE_PAGE.replace(CODE_REDIRECT, `redirect_uri=${encodeURIComponent('https://platform.claude.com/oauth/other')}`)],
    ['redirect', CODE_PAGE.replace(CODE_REDIRECT, `redirect_uri=${encodeURIComponent('https://platform.claude.com.evil.example/oauth/code/callback')}`)],
    ['redirect', CODE_PAGE.replace(CODE_REDIRECT, `redirect_uri=${encodeURIComponent('https://platform.claude.com@evil.example/oauth/code/callback')}`)],
    ['redirect', CODE_PAGE.replace(CODE_REDIRECT, `redirect_uri=${encodeURIComponent('http://platform.claude.com/oauth/code/callback')}`)],
    ['redirect', CODE_PAGE.replace(`&${CODE_REDIRECT}`, '')],
    ['redirect', CODE_PAGE.replace('&state=s', `&redirect_uri=${encodeURIComponent('https://evil.example/oauth/code/callback')}&state=s`)],
    ['redirect', CODE_PAGE.replace('&state=s', `&Redirect_URI=${encodeURIComponent('https://evil.example/oauth/code/callback')}&state=s`)],
    // Printed, a page that returns to this machine would have the phone's redirect replayed to the port it names.
    ['redirect', LOCAL_PAGE],
  ])('a page it printed that is not Claude Code\'s own opens nothing and says so (#5366, #5411): %s, %s', async (reason, page) => {
    logged.length = 0
    const f = fakeLogin()
    const signIns = signInsOf(() => f.login, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(`Opening browser to sign in…\nIf the browser didn't open, visit: ${page}\n`)
    await tick()
    const answers = [await signIns.read({ operationId: 'op1', engine: 'claude' }), await signIns.read({ operationId: 'op1', engine: 'claude' })]
    for (const answer of answers) {
      expect(answer).toEqual({ error: 'SIGN_IN_FAILED', detail: 'That sign-in page isn\'t Claude\'s. Try again.' })
    }
    expect(f.end).toHaveBeenCalledTimes(1)
    expect(f.done).toHaveBeenCalledTimes(1)
    expect(logged).toEqual([`[engine-sign-in] claude · page refused · ${reason}`])
    expect(JSON.stringify([answers, logged])).not.toContain(page)
  })

  // #5366: the phone parses again what it is sent, so it is sent the page as checked, never the engine's own text.
  it('Claude\'s page is kept and sent as it was checked', async () => {
    const page = CODE_PAGE.replace('https://claude.com/cai/', 'HTTPS://Claude.com/x/../cai/')
    const href = CODE_PAGE
    const f = fakeLogin(null)
    let now = 0
    const signIns = signInsOf(() => f.login, vi.fn(), () => now)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(`If the browser didn't open, visit: ${page}\n`)
    await tick()
    now = 5_000
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: href, codeUrl: href })
  })

  // #5366: the phone opens the page BROWSER was handed when it returns here, so it is checked as the printed one is.
  it.each([
    ['host', LOCAL_PAGE.replace('https://claude.com/', 'https://evil.example/')],
    ['form', LOCAL_PAGE.replace('https://claude.com/', 'https://claude.com\\@evil.example/')],
    ['host', LOCAL_PAGE.replace('https://claude.com/', 'https://user@claude.com/')],
    ['fragment', `${LOCAL_PAGE}#x`],
    // #5411: only Claude Code's own client, returning to its login's `/callback`.
    ['redirect', LOCAL_PAGE.replace('%2Fcallback', '%2Fother')],
    ['client', LOCAL_PAGE.replace(CLAUDE_CLIENT, '00000000-0000-4000-8000-000000000000')],
    ['client', LOCAL_PAGE.replace(`&client_id=${CLAUDE_CLIENT}`, '')],
    ['client', LOCAL_PAGE.replace('&state=s', '&client_id=00000000-0000-4000-8000-000000000000&state=s')],
    ['client', LOCAL_PAGE.replace('&state=s', '&Client_ID=00000000-0000-4000-8000-000000000000&state=s')],
    ['redirect', LOCAL_PAGE.replace('&state=s', `&redirect_uri=${encodeURIComponent('http://localhost:22/callback')}&state=s`)],
    ['redirect', LOCAL_PAGE.replace('&state=s', `&Redirect_URI=${encodeURIComponent('http://localhost:22/callback')}&state=s`)],
  ])('a page BROWSER was handed that is not Claude Code\'s own opens nothing and says so: %s, %s', async (reason, local) => {
    logged.length = 0
    const f = fakeLogin(local)
    const signIns = signInsOf(() => f.login, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OUTPUT)
    await tick()
    const answer = await signIns.read({ operationId: 'op1', engine: 'claude' })
    expect(answer).toEqual({ error: 'SIGN_IN_FAILED', detail: 'That sign-in page isn\'t Claude\'s. Try again.' })
    expect(f.end).toHaveBeenCalledTimes(1)
    expect(logged).toEqual([`[engine-sign-in] claude · page refused · ${reason}`])
    expect(JSON.stringify([answer, logged])).not.toContain('evil.example')
  })

  it('a page BROWSER was handed on Claude\'s own host is sent as it was checked', async () => {
    const f = fakeLogin(LOCAL_PAGE.replace('https://claude.com', 'https://Claude.com'))
    const signIns = signInsOf(() => f.login, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OUTPUT)
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: LOCAL_PAGE, codeUrl: CODE_PAGE })
  })

  // #5411: Claude Code picks its login's port.
  it.each(['localhost:1', 'localhost:57823', 'localhost:65535', '127.0.0.1:57823'])('Claude Code\'s own page BROWSER was handed passes, returning to %s', async (host) => {
    const f = fakeLogin(localPageAt(host))
    const signIns = signInsOf(() => f.login, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(OUTPUT)
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: localPageAt(host), codeUrl: CODE_PAGE })
    expect(f.end).not.toHaveBeenCalled()
  })

  it('a page in colour is read up to its colour code (#5366)', async () => {
    const f = fakeLogin(null)
    let now = 0
    const signIns = signInsOf(() => f.login, vi.fn(), () => now)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(`If the browser didn't open, visit: ${CODE_PAGE}\x1b[0m\nPaste code here if prompted > `)
    await tick()
    now = 5_000
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: CODE_PAGE, codeUrl: CODE_PAGE })
  })

  it('a crafted page cut by a colour code is refused, and no part of it is said (#5366)', async () => {
    logged.length = 0
    const f = fakeLogin(null)
    const signIns = signInsOf(() => f.login, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(`If the browser didn't open, visit: https://claude.com\x1b[0m@evil.example/oauth/authorize\n`)
    await tick()
    const answer = await signIns.read({ operationId: 'op1', engine: 'claude' })
    expect(answer).toEqual({ error: 'SIGN_IN_FAILED', detail: 'That sign-in page isn\'t Claude\'s. Try again.' })
    expect(f.end).toHaveBeenCalledTimes(1)
    expect(logged).toEqual(['[engine-sign-in] claude · page refused · path'])
    expect(JSON.stringify([answer, logged])).not.toMatch(/evil|example|oauth/)
  })

  // Claude Code may print its prompt in colour: the page is read from the output with every colour code taken out, the
  // whole output at once, so a code split across two chunks is taken out too, and the text after a code is not joined
  // to the page (#5385).
  it.each([
    ['in one chunk', [`If the browser didn't open, \x1b[1mvisit:\x1b[0m ${CODE_PAGE}\n`]],
    ['split across two chunks', [`If the browser didn't open, \x1b[1mvisit:\x1b[`, `0m ${CODE_PAGE}\n`]],
    ['followed by a colour code and text', [`If the browser didn't open, visit: ${CODE_PAGE}\x1b[0mPaste code here if prompted > `]],
    ['followed by a colour code split across two chunks, and text', [`visit: ${CODE_PAGE}\x1b[`, '0mPaste code here if prompted > ']],
    // C1's one-byte CSI, which is taken out as ESC [ is.
    ['followed by a one-byte colour code and text', [`If the browser didn't open, visit: ${CODE_PAGE}\x9b0mPaste code here if prompted > `]],
  ])('a coloured "visit:" gives its page: %s', async (_, chunks) => {
    const f = fakeLogin(null)
    let now = 0
    const signIns = signInsOf(() => f.login, vi.fn(), () => now)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    for (const chunk of chunks) {
      f.child.stdout.write(chunk)
      await tick()
    }
    now = 5_000
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: CODE_PAGE, codeUrl: CODE_PAGE })
  })

  // The output is read after each chunk, and a chunk can end inside the page: it is read once a character after it has
  // come, never cut short, so neither refused nor sent short (#5385).
  const VISIT = 'If the browser didn\'t open, visit: '
  it.each([
    ['inside the host', 'https://clau'],
    ['inside the path', 'https://claude.com/cai/oauth/auth'],
    ['inside the query', 'https://claude.com/cai/oauth/authorize?code=true&clie'],
  ])('a page split across two chunks %s is read whole', async (_, start) => {
    const f = fakeLogin(null)
    let now = 0
    const signIns = signInsOf(() => f.login, vi.fn(), () => now)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(VISIT + start)
    await tick()
    f.child.stdout.write(`${CODE_PAGE.slice(start.length)}\nPaste code here if prompted > `)
    await tick()
    now = 5_000
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: CODE_PAGE, codeUrl: CODE_PAGE })
    expect(f.end).not.toHaveBeenCalled()
  })

  it('an http page, or one that does not parse, is not Claude\'s (#5366)', () => {
    expect(signInPage('claude', CODE_PAGE.replace('https:', 'http:'), 'printed')).toEqual({ refused: 'scheme' })
    expect(signInPage('claude', CODE_PAGE.replace('https://claude.com/cai/', 'http://platform.claude.com/'), 'printed')).toEqual({ refused: 'scheme' })
    expect(signInPage('claude', 'not a page', 'printed')).toEqual({ refused: 'form' })
    expect(signInPage('claude', '', 'printed')).toEqual({ refused: 'form' })
    expect(signInPage('claude', 'https://', 'printed')).toEqual({ refused: 'form' })
  })

  // Claude Code 2.1.340, 2.1.341, 2.1.345, 2.1.346 and 2.1.347 print claude.com's page for a subscription and
  // platform.claude.com's for a Console account; 2.1.6 and older claude.ai's or console.anthropic.com's (#5411).
  it.each([
    CODE_PAGE,
    CODE_PAGE.replace('https://claude.com/cai/', 'https://platform.claude.com/'),
    OLD_PAGE,
    OLD_PAGE.replace('https://claude.ai/', 'https://console.anthropic.com/'),
  ])('Claude\'s own page passes: %s', async (page) => {
    expect(signInPage('claude', page, 'printed')).toEqual({ page })
    const f = fakeLogin(null)
    let now = 0
    const signIns = signInsOf(() => f.login, vi.fn(), () => now)
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.child.stdout.write(`If the browser didn't open, visit: ${page}\n`)
    await tick()
    now = 5_000
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'page', url: page, codeUrl: page })
    expect(f.end).not.toHaveBeenCalled()
  })

  it('a sign-in the engine refuses says a fixed line; the log keeps its exit code (#5366)', async () => {
    logged.length = 0
    const claude = fakeLogin()
    const claudeSignIns = signInsOf(() => claude.login, vi.fn())
    await claudeSignIns.read({ operationId: 'op1', engine: 'claude' })
    claude.child.stdout.write(`${OUTPUT}\n${OUTSIDE}`)
    await tick()
    claude.close(1)
    const codex = fakeLogin(false)
    const codexSignIns = signInsOf(() => codex.login, vi.fn())
    await codexSignIns.read({ operationId: 'op1', engine: 'codex' })
    codex.child.stderr.write(OUTSIDE)
    await tick()
    codex.close(1)
    const answers = [await claudeSignIns.read({ operationId: 'op1', engine: 'claude' }), await codexSignIns.read({ operationId: 'op1', engine: 'codex' })]
    expect(answers).toEqual([
      { error: 'SIGN_IN_FAILED', detail: 'Claude did not take it. Try again.' },
      { error: 'SIGN_IN_FAILED', detail: 'Codex did not take it. Try again.' },
    ])
    expect(logged).toEqual(['[engine-sign-in] claude did not take it · exit 1', '[engine-sign-in] codex did not take it · exit 1'])
    expect(JSON.stringify([answers, logged])).not.toContain('OUTSIDE-WORDS-5366')
  })

  it('names the engine it signs in, and only Claude Code or Codex', async () => {
    const start = vi.fn(() => fakeLogin().login)
    const signIns = signInsOf(start)
    for (const engine of [undefined, 'opencode', 'claude; rm -rf /']) {
      expect(await signIns.read({ operationId: 'op1', engine })).toEqual({ error: 'INVALID_REQUEST' })
    }
    expect(await signIns.read({ operationId: 'not an id!', engine: 'claude' })).toEqual({ error: 'INVALID_REQUEST' })
    expect(start).not.toHaveBeenCalled()
  })

  // Pixel, 2026-11-26: a harness started signed out waits on Claude Code's first-run screens, which Chat UI cannot show;
  // the phone restarts it once signed in, past them.
  it('records the first-run screens done once signed in, and not when the sign-in failed', async () => {
    firstRuns.length = 0
    for (const status of [1, 0]) {
      const f = fakeLogin()
      const signIns = signInsOf(() => f.login, vi.fn(async () => 200))
      await signIns.read({ operationId: 'op1', engine: 'claude' })
      f.close(status)
    }
    expect(firstRuns).toEqual(['claude'])
  })

  // MSI, 2026-11-26: signed in from the phone, the app gone before it started the harness again, which stayed on
  // Claude Code's theme screen.
  it('records the first-run screens of an engine signed in already, asked alone, with no login', async () => {
    firstRuns.length = 0
    const start = vi.fn(() => fakeLogin().login)
    expect(await signInsOf(start).read({ engine: 'claude', firstRun: true })).toEqual({ ok: true, state: 'done' })
    expect(firstRuns).toEqual(['claude'])
    expect(start).not.toHaveBeenCalled()
    const failing = new EngineSignIns(start, vi.fn(), Date.now, () => { throw new Error('read-only home') })
    expect(await failing.read({ engine: 'claude', firstRun: true })).toMatchObject({ error: 'FIRST_RUN_UNRECORDED' })
    expect(await failing.read({ firstRun: true })).toEqual({ error: 'INVALID_REQUEST' })
  })

  // MSI, 2026-11-26, after a factory reset: signed in, Claude Code then stopped at "Is this a project you trust?".
  it('trusts the harness\'s folder it is told of once signed in, and not before', async () => {
    trusted.length = 0
    const f = fakeLogin()
    const signIns = signInsOf(() => f.login, vi.fn(async () => 200))
    await signIns.read({ operationId: 'op1', engine: 'claude', folder: '/home/me/projects/a' })
    expect(trusted).toEqual([])
    f.close(0)
    expect(await signIns.read({ operationId: 'op1', engine: 'claude', folder: '/home/me/projects/a' })).toEqual({ ok: true, state: 'done' })
    expect(await signInsOf(vi.fn()).read({ engine: 'codex', firstRun: true, folder: '/home/me/projects/b' })).toEqual({ ok: true, state: 'done' })
    expect(trusted).toEqual(['claude /home/me/projects/a', 'codex /home/me/projects/b'])
    const failing = new EngineSignIns(vi.fn(), vi.fn(), Date.now, () => {}, () => { throw new Error('read-only home') })
    expect(await failing.read({ engine: 'claude', firstRun: true, folder: '/home/me/projects/a' })).toEqual({ ok: true, state: 'done' })
  })

  it('is signed in even when the first-run screens could not be recorded', async () => {
    const f = fakeLogin()
    const signIns = new EngineSignIns(() => f.login, vi.fn(async () => 200), Date.now, () => { throw new Error('read-only home') })
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    f.close(0)
    expect(await signIns.read({ operationId: 'op1', engine: 'claude' })).toEqual({ ok: true, state: 'done' })
  })

  it('says that the engine cannot start when its login does not', async () => {
    const f = fakeLogin()
    const signIns = signInsOf(() => f.login)
    await signIns.read({ operationId: 'op1', engine: 'codex' })
    f.child.emit('error', new Error('ENOENT'))
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' }))
      .toEqual({ error: 'ENGINE_UNAVAILABLE', detail: 'Harness can\'t start Codex on this computer.' })
  })

  // On Windows a login can be refused before it starts: as lib/windows/launch.ts refuses a batch file (its
  // WindowsBatchLaunchRefused, stood for here by its name), or as `spawn` refuses one at once (EINVAL). Their words name
  // the program in the person's profile: the phone gets a fixed line, and the log the error's kind alone (#5390).
  it.each([
    ['by Windows', 'WindowsBatchLaunchRefused', () => Object.assign(new Error('Harness cannot start codex on Windows with these '
      + 'arguments: C:\\Users\\person\\.local\\codex.cmd is a batch file'), { name: 'WindowsBatchLaunchRefused' })],
    ['by spawn', 'EINVAL', () => Object.assign(new Error('spawn C:\\Users\\person\\.local\\codex.cmd EINVAL'), { code: 'EINVAL' })],
  ])('says in a fixed line that the engine cannot start here, its login refused %s', async (_, kind, refusal) => {
    logged.length = 0
    const answers = []
    for (const engine of ['claude', 'codex']) {
      answers.push(await signInsOf(() => { throw refusal() }).read({ operationId: 'op1', engine }))
    }
    expect(answers).toEqual([
      { error: 'ENGINE_LAUNCH_REFUSED', detail: 'Harness can\'t start Claude Code on this computer.' },
      { error: 'ENGINE_LAUNCH_REFUSED', detail: 'Harness can\'t start Codex on this computer.' },
    ])
    expect(logged).toEqual([`[engine-sign-in] claude · not started · ${kind}`, `[engine-sign-in] codex · not started · ${kind}`])
    expect(JSON.stringify([answers, logged])).not.toMatch(/person|codex\.cmd|batch/)
  })
})

// #5411: what each engine's own page must carry. A change of them is a change of this test, never a silent one.
describe("each engine's own login", () => {
  it('is its own client, and where each of its pages returns', () => {
    expect(SIGN_IN_PINS).toEqual({
      claude: {
        client: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
        returns: {
          printed: { urls: ['https://platform.claude.com/oauth/code/callback', 'https://console.anthropic.com/oauth/code/callback'] },
          browser: { path: '/callback' },
        },
      },
      codex: { client: 'app_EMoamEEZ73f0CkXaXp7hrann', returns: { printed: { path: '/auth/callback', ports: [1455, 1457] } } },
    })
  })
})

// engineSignIn.real.spec.ts has what becomes of the processes.
describe('a sign-in replaced by another', () => {
  const SECOND = 1_000, MINUTE = 60 * SECOND

  /** A fake login with a page and a port of its own. Its page returns to [redirect]. */
  interface Login extends ReturnType<typeof fakeLogin> { id: string; engine: SignInEngine; redirect: string; page: Record<string, unknown> }
  let logins: Login[]
  /** The id the next login is begun under. */
  let begun: string
  let start: ReturnType<typeof vi.fn<(engine: SignInEngine) => EngineLogin>>
  let replay: ReturnType<typeof vi.fn<(url: string) => Promise<number>>>
  let signIns: EngineSignIns

  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const ask = (operationId: string, sent: Record<string, unknown> = {}) => signIns.read({ operationId, engine: 'claude', ...sent })
  const read = ({ id, engine }: Login, sent: Record<string, unknown> = {}) => ask(id, { engine, ...sent })
  const callbackOf = ({ redirect }: Login): string => `${redirect}?code=c&state=s`
  /** A sign-in begun under [id], its page shown. */
  const begins = async (id: string, engine: SignInEngine = 'claude'): Promise<Login> => {
    begun = id
    await ask(id, { engine })
    const login = logins.at(-1)!
    // Refused, it would be the one before.
    expect(login.id).toBe(id)
    if (login.page.codeUrl) login.child.stdout.write(OUTPUT.replace(CODE_PAGE, String(login.page.codeUrl)))
    else login.child.stderr.write(codexOutputOf(String(login.page.url)))
    await tick()
    expect(await read(login)).toEqual(login.page)
    return login
  }
  const takenBy = async (login: Login, sent: Record<string, unknown>): Promise<void> =>
    expect(await read(login, sent)).toEqual({ ok: true, state: 'checking' })
  const taken = (login: Login): Promise<void> => takenBy(login, { callback: callbackOf(login) })
  const notEnded = ({ end, done }: Login): void => {
    expect(end).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
  }
  const ended = ({ end, done }: Login): void => {
    expect(end).toHaveBeenCalledTimes(1)
    expect(done).toHaveBeenCalledTimes(1)
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    firstRuns.length = 0
    trusted.length = 0
    logins = []
    start = vi.fn((engine: SignInEngine) => {
      const port = 57_001 + logins.length, codex = engine === 'codex'
      // Codex's own client and its login server's port.
      const redirect = codex ? 'http://127.0.0.1:1455/auth/callback' : `http://localhost:${port}/callback`
      const url = codex
        ? `https://auth.openai.com/oauth/authorize?client_id=${CODEX_CLIENT}&redirect_uri=${encodeURIComponent(redirect)}&state=s`
        : localPageAt(`localhost:${port}`)
      const page = { ok: true, state: 'page', url, codeUrl: codex ? null : CODE_PAGE.replace('state=s', `state=${port}`) }
      const login = { ...fakeLogin(codex ? false : url), id: begun, engine, redirect, page }
      logins.push(login)
      return login.login
    })
    replay = vi.fn(async () => 200)
    signIns = signInsOf(start, replay)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('at 10 s: not ended, and the new one starts beside it', async () => {
    const first = await begins('op1')
    await advance(10 * SECOND)
    const second = await begins('op2')
    expect(start).toHaveBeenCalledTimes(2)
    notEnded(first)
    await advance(49_999)
    notEnded(first)
    await advance(1)
    ended(first)
    await advance(10 * MINUTE)
    ended(first)
    notEnded(second)
  })

  it('at 2 minutes: ended as today, at once, before the new one starts', async () => {
    const first = await begins('op1')
    await advance(2 * MINUTE)
    const second = await begins('op2')
    ended(first)
    const started = start.mock.invocationCallOrder[1]!
    expect(first.end.mock.invocationCallOrder[0]).toBeLessThan(started)
    expect(first.done.mock.invocationCallOrder[0]).toBeLessThan(started)
    notEnded(second)
  })

  it.each<[number, string, (login: Login) => void]>([
    [59_999, 'beside', notEnded],
    [60_000, 'ended', ended],
  ])('at %i ms: %s', async (age, _, as) => {
    const first = await begins('op1')
    await advance(age)
    await begins('op2')
    as(first)
  })

  describe.each<[string, (login: Login) => Record<string, unknown>]>([
    ['its redirect', (login) => ({ callback: callbackOf(login) })],
    ['its code', () => ({ code: 'abc#def' })],
  ])('while being taken by %s', (_, sent) => {
    it.each([['2 minutes', 2 * MINUTE], ['10 s', 10 * SECOND]])('at %s: ended 5 minutes after it was replaced', async (_at, age) => {
      const first = await begins('op1')
      await advance(age)
      await takenBy(first, sent(first))
      const second = await begins('op2')
      notEnded(first)
      await advance(MINUTE)
      notEnded(first)
      await advance(4 * MINUTE - 1)
      notEnded(first)
      await advance(1)
      ended(first)
      notEnded(second)
    })

    it('once it is beside, before its 60 s: the same', async () => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      const second = await begins('op2')
      await advance(30 * SECOND)
      await takenBy(first, sent(first))
      await advance(4 * MINUTE + 29_999)
      notEnded(first)
      await advance(1)
      ended(first)
      notEnded(second)
    })
  })

  describe('one beside that ends by itself', () => {
    const STOPPED = { error: 'SIGN_IN_EXPIRED', detail: 'The sign-in stopped on this computer. Open Claude\'s page again.' }

    it('with 0: is signed in, and answers so for 5 minutes', async () => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      const second = await begins('op2')
      await taken(first)
      first.close(0)
      expect(firstRuns).toEqual(['claude'])
      await advance(5 * MINUTE - 1)
      expect(await read(first, { folder: '/home/me/projects/a' })).toEqual({ ok: true, state: 'done' })
      expect(trusted).toEqual(['claude /home/me/projects/a'])
      await advance(1)
      expect(await read(first, { callback: callbackOf(first) })).toEqual(STOPPED)
      expect(start).toHaveBeenCalledTimes(2)
      expect(first.end).not.toHaveBeenCalled()
      expect(first.done).toHaveBeenCalledTimes(1)
      notEnded(second)
    })

    it('with 1: says it was refused, in a fixed line, for 5 minutes', async () => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      const second = await begins('op2')
      first.child.stdout.write('\nInvalid code')
      second.child.stdout.write('\nAnother line')
      await tick()
      first.close(1)
      await advance(5 * MINUTE - 1)
      expect(await read(first)).toEqual({ error: 'SIGN_IN_FAILED', detail: 'Claude did not take it. Try again.' })
      await advance(1)
      expect(await read(first, { callback: callbackOf(first) })).toEqual(STOPPED)
      expect(start).toHaveBeenCalledTimes(2)
      expect(firstRuns).toEqual([])
      expect(first.end).not.toHaveBeenCalled()
      expect(first.done).toHaveBeenCalledTimes(1)
      notEnded(second)
    })
  })

  describe('each id reads its own, and a read of either starts nothing', () => {
    let first: Login, second: Login
    beforeEach(async () => {
      first = await begins('op1')
      await advance(10 * SECOND)
      second = await begins('op2')
    })
    afterEach(() => {
      expect(start).toHaveBeenCalledTimes(2)
      notEnded(first)
      notEnded(second)
    })

    it('its page', async () => {
      for (const login of [first, second, first]) expect(await read(login)).toEqual(login.page)
    })

    it('its redirect, replayed to its own port; one on the other\'s is not', async () => {
      for (const [login, other] of [[first, second], [second, first]] as const) {
        expect(await read(login, { callback: callbackOf(other) })).toMatchObject({ error: 'NOT_EXPECTED' })
      }
      expect(replay).not.toHaveBeenCalled()
      await taken(first)
      expect(await read(second)).toEqual(second.page)
      await taken(second)
      expect(replay.mock.calls).toEqual([['http://127.0.0.1:57001/callback?code=c&state=s'], ['http://127.0.0.1:57002/callback?code=c&state=s']])
    })

    it('its code, into its own input', async () => {
      await takenBy(first, { code: 'one' })
      expect(await read(second)).toEqual(second.page)
      await takenBy(second, { code: 'two' })
      await tick()
      expect([first, second].map(({ typed }) => typed.join(''))).toEqual(['one\n', 'two\n'])
    })

    it('a replay that fails leaves the other its page', async () => {
      replay.mockRejectedValueOnce(new Error('timed out'))
      await taken(first)
      expect(await read(second)).toEqual(second.page)
    })
  })

  // The other one's 15 minutes are over at the wake, as today.
  describe('a computer asleep an hour, 5 s into one replaced at 4 s', () => {
    it('is not ended at the wake, but once 60 s were awake', async () => {
      const first = await begins('op1')
      await advance(4 * SECOND)
      await begins('op2')
      await advance(SECOND)
      computerSleeps(60 * MINUTE)
      notEnded(first)
      // The tick of the sleep counts 1 s: 6 of them are over.
      await advance(54 * SECOND - 1)
      notEnded(first)
      await advance(1)
      ended(first)
    })

    it('while being taken, is not ended at the wake, but once the 5 minutes were awake', async () => {
      const first = await begins('op1')
      await advance(4 * SECOND)
      await taken(first)
      await begins('op2')
      await advance(SECOND)
      computerSleeps(60 * MINUTE)
      notEnded(first)
      // 2 s of them are over.
      await advance(5 * MINUTE - 2 * SECOND - 1)
      notEnded(first)
      await advance(1)
      ended(first)
    })
  })

  describe('1 beside', () => {
    it('a third is refused: nothing starts and nothing ends', async () => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      const second = await begins('op2')
      await advance(10 * SECOND)
      expect(await ask('op3')).toEqual({ error: 'SIGN_IN_BUSY', detail: 'Too many sign-ins. Try again in a minute.' })
      expect(start).toHaveBeenCalledTimes(2)
      notEnded(first)
      notEnded(second)
      for (const login of [first, second]) expect(await read(login)).toEqual(login.page)
      await taken(second)
    })

    it('one that ended by itself makes room, and its id is gone', async () => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      const second = await begins('op2')
      first.close(0)
      const third = await begins('op3')
      expect(await read(first, { callback: callbackOf(first) })).toMatchObject({ error: 'SIGN_IN_EXPIRED' })
      for (const login of [second, third]) {
        notEnded(login)
        expect(await read(login)).toEqual(login.page)
      }
      expect(start).toHaveBeenCalledTimes(3)
    })

    // Its `close` waits for its output, which something it started can hold open.
    it('one that a signal ended makes room, its output still open', async () => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      const second = await begins('op2')
      first.child.signalCode = 'SIGTERM'
      const third = await begins('op3')
      expect(first.end).not.toHaveBeenCalled()
      expect(first.done).toHaveBeenCalledTimes(1)
      notEnded(second)
      notEnded(third)
    })

    it('one past its 60 s makes room', async () => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      const second = await begins('op2')
      await advance(50 * SECOND)
      await begins('op3')
      ended(first)
      notEnded(second)
    })

    it('a current one that is ended as today needs no room', async () => {
      const first = await begins('op1')
      await taken(first)
      const second = await begins('op2')
      await advance(2 * MINUTE)
      await begins('op3')
      notEnded(first)
      ended(second)
    })
  })

  describe('the 15 minutes', () => {
    const TOO_LONG = { error: 'SIGN_IN_EXPIRED', detail: 'The sign-in took too long. Try again.' }

    it('not being taken: ended at them, as today', async () => {
      const first = await begins('op1')
      await advance(15 * MINUTE - 1)
      notEnded(first)
      await advance(1)
      expect(first.end).toHaveBeenCalledTimes(1)
      expect(await read(first)).toEqual(TOO_LONG)
    })

    it('being taken: ended 5 minutes later', async () => {
      const first = await begins('op1')
      await advance(14 * MINUTE)
      await taken(first)
      await advance(MINUTE)
      notEnded(first)
      expect(await read(first)).toEqual({ ok: true, state: 'checking' })
      await advance(5 * MINUTE - 1)
      notEnded(first)
      await advance(1)
      ended(first)
      expect(await read(first)).toEqual(TOO_LONG)
    })

    it('being taken, and ended by itself in those 5: is signed in', async () => {
      const first = await begins('op1')
      await advance(14 * MINUTE)
      await taken(first)
      await advance(2 * MINUTE)
      first.close(0)
      await advance(10 * MINUTE)
      expect(await read(first)).toEqual({ ok: true, state: 'done' })
      expect(first.end).not.toHaveBeenCalled()
    })

    it.each([
      ['14:59', '19:59', 14 * MINUTE + 59 * SECOND],
      ['16:00', '21:00', 16 * MINUTE],
    ])('being taken, and replaced at %s: ended at %s alone', async (_at, _ended, age) => {
      const first = await begins('op1')
      await advance(14 * MINUTE)
      await taken(first)
      await advance(age - 14 * MINUTE)
      const second = await begins('op2')
      await advance(5 * MINUTE - 1)
      notEnded(first)
      await advance(1)
      ended(first)
      await advance(9 * MINUTE)
      ended(first)
      notEnded(second)
    })
  })

  it.each<[string, (first: Login) => Promise<unknown>]>([
    ['at 10 s', async () => { await advance(10 * SECOND); await begins('op2') }],
    ['while being taken', async (first) => { await taken(first); await begins('op2') }],
    ['at its 15 minutes while being taken', async (first) => { await advance(14 * MINUTE); await taken(first); await advance(MINUTE) }],
  ])('codex login is ended as today: %s', async (_, until) => {
    const first = await begins('op1', 'codex')
    await until(first)
    expect(first.end).toHaveBeenCalledTimes(1)
    first.child.emit('close', null, 'SIGKILL')
    expect(first.done).toHaveBeenCalled()
  })

  it('a young Claude Code replaced by Codex goes beside', async () => {
    const first = await begins('op1')
    await advance(10 * SECOND)
    const second = await begins('op2', 'codex')
    notEnded(first)
    await advance(50 * SECOND)
    ended(first)
    notEnded(second)
  })

  it.each<[string, (first: Login) => void]>([
    ['ended', (first) => first.close(1)],
    ['was ended by a signal', (first) => { first.child.emit('close', null, 'SIGTERM') }],
    ['could not start', (first) => { first.child.emit('error', new Error('ENOENT')) }],
  ])('one that %s is not kept', async (_, over) => {
    const first = await begins('op1')
    await advance(10 * SECOND)
    over(first)
    expect(vi.getTimerCount()).toBe(0)
    const second = await begins('op2')
    await begins('op1')
    expect(start).toHaveBeenCalledTimes(3)
    expect(first.end).not.toHaveBeenCalled()
    expect(first.done).toHaveBeenCalledTimes(1)
    notEnded(second)
  })

  it('one that a signal ended is not kept, its output still open', async () => {
    const first = await begins('op1')
    await advance(10 * SECOND)
    first.child.signalCode = 'SIGTERM'
    const second = await begins('op2')
    expect(first.done).toHaveBeenCalledTimes(1)
    await begins('op1')
    expect(start).toHaveBeenCalledTimes(3)
    expect(first.end).not.toHaveBeenCalled()
    notEnded(second)
  })

  describe('cancelled', () => {
    const CANCELLED = { ok: true, state: 'cancelled' }
    const cancel = (login: Login) => read(login, { cancel: true })
    const noTimer = (): void => expect(vi.getTimerCount()).toBe(0)
    beforeEach(() => { logged.length = 0 })
    afterEach(() => expect(logged).toEqual([]))

    it.each<[string, SignInEngine, number]>([
      ['Claude Code at 2 minutes', 'claude', 2 * MINUTE],
      ['Claude Code at its 60 s', 'claude', MINUTE],
      ['Codex at 1 s', 'codex', SECOND],
    ])('%s: ended at once', async (_, engine, age) => {
      const first = await begins('op1', engine)
      await advance(age)
      expect(await cancel(first)).toEqual(CANCELLED)
      ended(first)
      noTimer()
      first.child.emit('close', null, 'SIGKILL')
      expect(await read(first)).toEqual(CANCELLED)
    })

    it.each([['10 s', 10 * SECOND], ['59.999 s', 59_999]])('Claude Code at %s: no signal, and ended at its 60 s', async (_, age) => {
      const first = await begins('op1')
      await advance(age)
      expect(await cancel(first)).toEqual(CANCELLED)
      notEnded(first)
      await advance(MINUTE - age - 1)
      expect(await read(first)).toEqual(CANCELLED)
      notEnded(first)
      await advance(1)
      ended(first)
      noTimer()
      expect(await read(first)).toEqual(CANCELLED)
    })

    // The sleep is over its 15 minutes, which would end it at the wake.
    it('Claude Code at 4 s, the computer asleep an hour from 5 s: ended once 60 s were awake', async () => {
      const first = await begins('op1')
      await advance(4 * SECOND)
      expect(await cancel(first)).toEqual(CANCELLED)
      await advance(SECOND)
      computerSleeps(60 * MINUTE)
      notEnded(first)
      // The tick of the sleep counts 1 s: 6 of them are over.
      await advance(54 * SECOND - 1)
      notEnded(first)
      await advance(1)
      ended(first)
    })

    it('before its page: the page that comes is not told', async () => {
      begun = 'op1'
      await ask('op1')
      const first = logins[0]!
      expect(await cancel(first)).toEqual(CANCELLED)
      first.child.stdout.write(OUTPUT)
      await tick()
      expect(await read(first)).toEqual(CANCELLED)
    })

    describe.each<[string, (login: Login) => Record<string, unknown>]>([
      ['its redirect', (login) => ({ callback: callbackOf(login) })],
      ['its code', () => ({ code: 'abc#def' })],
    ])('%s', (_, sent) => {
      it.each([['10 s', 10 * SECOND], ['2 minutes', 2 * MINUTE]])('being taken at %s: left to finish, and says how it goes', async (_at, age) => {
        const first = await begins('op1')
        await advance(age)
        await takenBy(first, sent(first))
        await takenBy(first, { cancel: true })
        await advance(MINUTE)
        await takenBy(first, { cancel: true })
        notEnded(first)
        first.close(0)
        expect(await cancel(first)).toEqual({ ok: true, state: 'done' })
        expect(firstRuns).toEqual(['claude'])
      })

      it.each([['10 s', 10 * SECOND], ['2 minutes', 2 * MINUTE]])('after a cancel at %s: not taken', async (_at, age) => {
        const first = await begins('op1')
        await advance(age)
        expect(await cancel(first)).toEqual(CANCELLED)
        expect(await read(first, sent(first))).toEqual(CANCELLED)
        await tick()
        expect(replay).not.toHaveBeenCalled()
        expect(first.typed).toEqual([])
      })
    })

    it('Codex while its redirect is being replayed: ended at once, and both asks hear so', async () => {
      const first = await begins('op1', 'codex')
      let fails!: (error: Error) => void
      replay.mockImplementationOnce(() => new Promise((_, reject) => { fails = reject }))
      const taking = read(first, { callback: callbackOf(first) })
      expect(await cancel(first)).toEqual(CANCELLED)
      ended(first)
      fails(new Error('socket hang up'))
      expect(await taking).toEqual(CANCELLED)
      first.child.emit('close', null, 'SIGKILL')
      expect(await read(first)).toEqual(CANCELLED)
    })

    // The browser on this computer hands its redirect to the login itself.
    it('young, and its browser finished it all the same: is signed in', async () => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      expect(await cancel(first)).toEqual(CANCELLED)
      first.close(0)
      noTimer()
      expect(await read(first)).toEqual({ ok: true, state: 'done' })
      expect(await cancel(first)).toEqual({ ok: true, state: 'done' })
      expect(firstRuns).toEqual(['claude'])
      expect(first.end).not.toHaveBeenCalled()
    })

    it.each<[string, (first: Login) => void]>([
      ['ended with 1', (first) => first.close(1)],
      ['was ended by a signal', (first) => { first.child.emit('close', null, 'SIGTERM') }],
      ['could not be ended', (first) => { first.child.emit('error', new Error('EPERM')) }],
    ])('young, and %s: stays so', async (_, over) => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      expect(await cancel(first)).toEqual(CANCELLED)
      over(first)
      noTimer()
      expect(await read(first)).toEqual(CANCELLED)
      expect(firstRuns).toEqual([])
    })

    it('young, then a new one: goes beside it, and at its 60 s makes room for a third', async () => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      expect(await cancel(first)).toEqual(CANCELLED)
      const second = await begins('op2')
      expect(await read(first)).toEqual(CANCELLED)
      expect(await ask('op3')).toMatchObject({ error: 'SIGN_IN_BUSY' })
      await advance(50 * SECOND - 1)
      notEnded(first)
      await advance(1)
      ended(first)
      const third = await begins('op3')
      notEnded(second)
      notEnded(third)
    })

    it('one beside: no signal, ended at its 60 s, and the current one goes on', async () => {
      const first = await begins('op1')
      await advance(10 * SECOND)
      const second = await begins('op2')
      expect(await cancel(first)).toEqual(CANCELLED)
      expect(await read(first)).toEqual(CANCELLED)
      notEnded(first)
      await advance(50 * SECOND)
      ended(first)
      notEnded(second)
      expect(await read(second)).toEqual(second.page)
    })

    it('one that failed: says how, not cancelled', async () => {
      const first = await begins('op1')
      first.child.emit('error', new Error('ENOENT'))
      expect(await cancel(first)).toEqual({ error: 'ENGINE_UNAVAILABLE', detail: 'Harness can\'t start Claude Code on this computer.' })
    })

    it.each([['10 s', 10 * SECOND], ['2 minutes', 2 * MINUTE]])('twice at %s: the same, and nothing starts', async (_, age) => {
      const first = await begins('op1')
      await advance(age)
      for (let time = 0; time < 2; time++) expect(await cancel(first)).toEqual(CANCELLED)
      await advance(MINUTE)
      ended(first)
      expect(await cancel(first)).toEqual(CANCELLED)
      expect(start).toHaveBeenCalledTimes(1)
    })

    it('an id not here: the same, nothing starts, and the current one goes on', async () => {
      const first = await begins('op1')
      await advance(2 * MINUTE)
      expect(await ask('op2', { cancel: true })).toEqual(CANCELLED)
      expect(start).toHaveBeenCalledTimes(1)
      notEnded(first)
      expect(await read(first)).toEqual(first.page)
    })
  })

  it('its timers: only the 15 minutes keep a process, and none is left once all has ended', async () => {
    const timeouts = vi.spyOn(globalThis, 'setTimeout'), intervals = vi.spyOn(globalThis, 'setInterval')
    const first = await begins('op1')
    await advance(10 * SECOND)
    const second = await begins('op2')
    expect(timeouts.mock.calls.map(([, ms]) => ms)).toEqual([15 * MINUTE, 15 * MINUTE])
    const counting = intervals.mock.results.map(({ value }) => (value as NodeJS.Timeout).hasRef())
    expect(counting.length).toBeGreaterThan(0)
    expect(counting).not.toContain(true)
    first.close(0)
    second.close(0)
    await advance(5 * MINUTE)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe("a sign-in into an account's folder", () => {
  const WORK = { engine: 'claude', home: '/accounts/work folder' } as const, TEAM = { engine: 'codex', home: '/accounts/team' } as const
  const STOPPED = { error: 'SIGN_IN_EXPIRED', detail: "The sign-in stopped on this computer. Open Claude's page again." }
  const CANCELLED = { ok: true, state: 'cancelled' }
  const CODE = { code: 'abc#def' }

  let logins: ReturnType<typeof fakeLogin>[]
  /** What was recorded once signed in, with the environment it was recorded for. */
  let recorded: unknown[][]
  let start: ReturnType<typeof vi.fn<(engine: SignInEngine, at?: { home: string }) => EngineLogin>>
  let replay: ReturnType<typeof vi.fn<(url: string) => Promise<number>>>
  let signIns: EngineSignIns

  /** The nth login's own page, and what it returns to. */
  const pageOf = (n: number) => localPageAt(`localhost:${57_001 + n}`)
  const redirectOf = (n: number) => `http://localhost:${57_001 + n}/callback?code=c&state=s`
  const phone = (sent: Record<string, unknown> = {}) => signIns.read({ operationId: 'op1', engine: 'claude', ...sent })
  const asks = (account: { engine: SignInEngine; home: string }, sent: Record<string, unknown> = {}) =>
    signIns.read({ operationId: 'op1', account: 'a1', ...sent }, account)
  const starts = async (account: { engine: SignInEngine; home: string }, sent: Record<string, unknown> = {}): Promise<void> =>
    expect(await asks(account, { start: true, ...sent })).toEqual({ ok: true, state: 'starting' })
  /** The login just started prints its page. */
  const prints = async (): Promise<void> => {
    const { child } = logins.at(-1)!
    child.stdout.write(OUTPUT)
    child.stderr.write(CODEX_OUTPUT)
    await tick()
  }

  beforeEach(() => {
    logins = []
    recorded = []
    logged.length = 0
    start = vi.fn((engine: SignInEngine) => {
      const login = fakeLogin(engine === 'codex' ? false : pageOf(logins.length))
      logins.push(login)
      return engine === 'codex' ? { ...login.login, opens: true as const } : login.login
    })
    replay = vi.fn(async () => 200)
    signIns = new EngineSignIns(start, replay, undefined, (...given) => { recorded.push(['first run', ...given]) },
      (...given) => { recorded.push(['trust', ...given]) }, (line) => { logged.push(line) }, undefined, (engine, end) => { ends.push(`${engine} ${end}`) })
  })
  afterEach(() => { for (const { close } of logins) close(1) })

  it.each([
    ['Claude Code', WORK, { CLAUDE_CONFIG_DIR: WORK.home }, redirectOf(0), 'http://127.0.0.1:57001/callback?code=c&state=s'],
    ['Codex', TEAM, { CODEX_HOME: TEAM.home }, 'http://localhost:1455/auth/callback?code=c', 'http://127.0.0.1:1455/auth/callback?code=c'],
  ])('%s: its login runs with its folder, and what is recorded once signed in is recorded there', async (_, account, environment, callback, replayed) => {
    await starts(account)
    expect(start.mock.calls).toEqual([[account.engine, { home: account.home }]])
    await prints()
    expect(await asks(account)).toMatchObject({ ok: true, state: 'page' })
    expect(await asks(account, { callback })).toEqual({ ok: true, state: 'checking' })
    expect(replay.mock.calls).toEqual([[replayed]])
    logins[0]!.close(0)
    expect(await asks(account, { folder: '/projects/a' })).toEqual({ ok: true, state: 'done' })
    expect(recorded).toEqual([['first run', account.engine, environment], ['trust', account.engine, '/projects/a', environment]])
  })

  it('the first-run screens of one signed in already are recorded in its folder too', async () => {
    expect(await asks(WORK, { firstRun: true })).toEqual({ ok: true, state: 'done' })
    expect(recorded).toEqual([['first run', 'claude', { CLAUDE_CONFIG_DIR: WORK.home }]])
    expect(start).not.toHaveBeenCalled()
  })

  // An older Harness reads the engine alone, and would sign System default out: so no request has both, and one read
  // without its folder, as there, is refused as it is there.
  it.each<[string, Record<string, unknown>]>([
    ['to start', { start: true }], ['a look', {}], ['a redirect', { callback: redirectOf(0) }], ['a code', CODE],
    ['a cancel', { cancel: true }], ['the first run', { firstRun: true }],
  ])('%s, read without its folder or with an engine beside it, is refused', async (_, sent) => {
    const request = { operationId: 'op1', account: 'a1', ...sent }
    for (const answer of [
      await signIns.read(request), await signIns.read({ ...request, engine: 'claude' }), await signIns.read({ ...request, engine: 'claude' }, WORK),
    ]) expect(answer).toEqual({ error: 'INVALID_REQUEST' })
    expect(start).not.toHaveBeenCalled()
    expect(recorded).toEqual([])
  })

  it.each<[string, Record<string, unknown>]>([
    ['a look', {}], ['a redirect', { callback: redirectOf(0) }], ['a code', CODE], ['a one-time code asked for', { device: true }],
    ['a start that is no `true`', { start: 'true' }], ['a start with a redirect', { start: true, callback: redirectOf(0) }],
  ])('%s under an id that is not here starts nothing', async (_, sent) => {
    expect(await asks(WORK, sent)).toEqual(STOPPED)
    expect(start).not.toHaveBeenCalled()
  })

  it('a cancel under an id that is not here starts nothing, also beside `start`', async () => {
    expect([await asks(WORK, { cancel: true }), await asks(WORK, { start: true, cancel: true })]).toEqual([CANCELLED, CANCELLED])
    expect(start).not.toHaveBeenCalled()
  })

  it('started twice under one id: one login', async () => {
    const both = await Promise.all([asks(WORK, { start: true }), asks(WORK, { start: true })])
    expect(both).toEqual([{ ok: true, state: 'starting' }, { ok: true, state: 'starting' }])
    await prints()
    expect(await asks(WORK, { start: true })).toEqual({ ok: true, state: 'page', url: pageOf(0), codeUrl: CODE_PAGE })
    expect(start).toHaveBeenCalledTimes(1)
  })

  describe('under the same id', () => {
    const others = [
      ['another account', (sent: Record<string, unknown>) => asks({ ...WORK, home: '/accounts/other' }, sent)],
      ["the other engine's account in the same folder", (sent: Record<string, unknown>) => asks({ ...TEAM, home: WORK.home }, sent)],
      ['the phone', phone],
    ] as const

    it.each(others)('%s hands its login nothing, and ends nothing', async (_, other) => {
      await starts(WORK)
      await prints()
      await asks(WORK)
      for (const sent of [{ callback: redirectOf(0) }, CODE]) expect(await other(sent)).toMatchObject({ error: 'SIGN_IN_EXPIRED' })
      expect(await other({ cancel: true })).toEqual(CANCELLED)
      expect(replay).not.toHaveBeenCalled()
      expect(logins[0]!.typed).toEqual([])
      expect(await asks(WORK)).toEqual({ ok: true, state: 'page', url: pageOf(0), codeUrl: CODE_PAGE })
    })

    it("the phone's own login is handed nothing by an account", async () => {
      await phone()
      expect(start.mock.calls).toEqual([['claude']])
      await prints()
      await phone()
      for (const sent of [{}, { callback: redirectOf(0) }, CODE]) expect(await asks(WORK, sent)).toEqual(STOPPED)
      expect(replay).not.toHaveBeenCalled()
      expect(logins[0]!.typed).toEqual([])
      expect(await phone({ callback: redirectOf(0) })).toEqual({ ok: true, state: 'checking' })
    })

    it('two accounts beside each other read their own', async () => {
      const OTHER = { ...WORK, home: '/accounts/other' }
      await starts(WORK)
      await prints()
      await starts(OTHER)
      await prints()
      expect([await asks(WORK), await asks(OTHER)]).toEqual([0, 1].map((n) => ({ ok: true, state: 'page', url: pageOf(n), codeUrl: CODE_PAGE })))
      expect(await asks(WORK, { callback: redirectOf(1) })).toMatchObject({ error: 'NOT_EXPECTED' })
      expect(await asks(WORK, { callback: redirectOf(0) })).toEqual({ ok: true, state: 'checking' })
      expect(await phone()).toMatchObject({ error: 'SIGN_IN_BUSY' })
    })
  })

  // For an account being removed: whoever began a sign-in there, with an id only its own screen knows, it would sign the
  // folder in again.
  describe('how it stands, asked by the account alone', () => {
    /** As it comes over a connection, with the request's own fields beside it. */
    const standing = (account: { engine: SignInEngine; home: string } = WORK) => signIns.read({ type: 'engine_sign_in', requestId: 'r1', account: 'a1' }, account)
    /** The folders whose sign-in was told to be over, and whether each ended signed in. */
    let over: (string | null)[], done: boolean[], stop: () => void
    beforeEach(() => { over = []; done = []; stop = onSignInOver((home, signedIn) => { over.push(home); done.push(signedIn) }) })
    afterEach(() => { stop() })
    /** One whose process is there. */
    const begins = async (account: { engine: SignInEngine; home: string } = WORK, sent: Record<string, unknown> = {}) => {
      await starts(account, sent)
      Object.assign(logins.at(-1)!.child, { pid: 5_000 + logins.length })
      return logins.at(-1)!
    }

    it('none before the first, and nothing starts', async () => {
      expect(await standing()).toEqual({ ok: true, state: 'none' })
      expect(start).not.toHaveBeenCalled()
    })

    it.each<[string, () => Promise<unknown>, number, string]>([
      ['done', async () => {}, 0, 'done'],
      ['that failed', async () => {}, 1, 'ended'],
      ['cancelled, and nobody is at it any more', () => asks(WORK, { cancel: true, left: true }), 1, 'left'],
      // The panel's own failure, where `Try again` is still to be pressed.
      ['cancelled, with somebody still there', () => asks(WORK, { cancel: true }), 1, 'ended'],
      ['cancelled, that its browser finished all the same', () => asks(WORK, { cancel: true, left: true }), 0, 'done'],
    ])('one %s: running until its process is gone, then told', async (_, first, code, state) => {
      const login = await begins()
      await first()
      expect(await standing()).toEqual({ ok: true, state: 'running' })
      expect(over).toEqual([])
      login.close(code)
      expect([over, done]).toEqual([[WORK.home], [state === 'done']])
      expect(await standing()).toEqual({ ok: true, state })
      expect(await standing(TEAM)).toEqual({ ok: true, state: 'none' })
    })

    it('one ended here: nobody is signed in by it, whatever its process says', async () => {
      const login = await begins(TEAM)
      login.end.mockResolvedValue(true)
      await asks(TEAM, { cancel: true, left: true })
      expect(login.end).toHaveBeenCalled()
      login.close(0)
      expect(await standing(TEAM)).toEqual({ ok: true, state: 'left' })
    })

    it('one that failed and is left then: told again', async () => {
      (await begins()).close(1)
      await asks(WORK, { cancel: true, left: true })
      expect(await standing()).toEqual({ ok: true, state: 'left' })
      expect(over).toEqual([WORK.home, WORK.home])
    })

    it('tried again: it runs, also while the one before ends', async () => {
      const first = await begins()
      const second = await begins(WORK, { operationId: 'op2' })
      first.close(1)
      expect(await standing()).toEqual({ ok: true, state: 'running' })
      second.close(1)
      expect(await standing()).toEqual({ ok: true, state: 'ended' })
    })
  })

  // Whatever the engine then says of the folder: on a Mac whose login keychain is locked it can say that nobody is signed in.
  it('that ends well takes the mark off its folder before it says so, and no other end does', async () => {
    const home = mkdtempSync(join(tmpdir(), 'adding-')), mark = join(home, ADDING)
    try {
      for (const [code, stays] of [[1, true], [0, false]] as const) {
        writeFileSync(mark, '')
        await starts({ ...WORK, home }, { operationId: `op-${code}` })
        let there: boolean | undefined
        const stop = onSignInOver(() => { there = existsSync(mark) })
        logins.at(-1)!.close(code)
        stop()
        expect(there).toBe(stays)
      }
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  // A login another added account has already: the folder is not kept, and the person is told so (#5899).
  describe("that ends well as another added account's login", () => {
    let home: string, mark: string, asked: string[], answer: () => Promise<boolean>, stop: () => void
    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), 'adding-')); mark = join(home, ADDING); writeFileSync(mark, '')
      asked = []; answer = async () => true
      stop = whetherAnothers(async (at) => { asked.push(at); return answer() })
    })
    afterEach(() => { stop(); rmSync(home, { recursive: true, force: true }) })
    const closes = async (code = 0): Promise<void> => {
      await starts({ ...WORK, home })
      Object.assign(logins.at(-1)!.child, { pid: 6_000 + logins.length })
      logins.at(-1)!.close(code)
    }
    const stands = () => signIns.read({ account: 'a1' }, { ...WORK, home })

    it('is refused: its folder keeps its mark, it stands ended, and it is not looked at again', async () => {
      let go!: (yes: boolean) => void
      answer = () => new Promise((resolve) => { go = resolve })
      await closes()
      // Still at it while it is asked.
      expect([await asks({ ...WORK, home }), await stands()]).toEqual([{ ok: true, state: 'checking' }, { ok: true, state: 'running' }])
      go(true)
      await vi.waitFor(async () => expect(await asks({ ...WORK, home })).toEqual({ error: 'ALREADY_ADDED', detail: 'This account is already added.' }))
      expect([existsSync(mark), await stands(), asked]).toEqual([true, { ok: true, state: 'ended' }, [home]])
      expect(recorded).toEqual([])
      // Counted by its own end, neither done nor failed (#5944).
      expect(ends).toEqual(['claude already_added'])
    })

    // Its folder is then taken away (accounts/folders.ts), and the person's sheet still reads how it ended.
    it('says how it ended by its operation and folder alone, once it has: not while it is asked (#5899)', async () => {
      let go!: (yes: boolean) => void
      answer = () => new Promise((resolve) => { go = resolve })
      await closes()
      expect(signIns.endOf('op1', 'claude', home)).toBeNull()
      go(true)
      await vi.waitFor(() => expect(signIns.endOf('op1', 'claude', home)).toEqual({ error: 'ALREADY_ADDED', detail: 'This account is already added.' }))
      expect([signIns.endOf('op2', 'claude', home), signIns.endOf('op1', 'codex', home)]).toEqual([null, null])
    })

    it.each<[string, () => Promise<boolean>]>([
      ['nobody else has', async () => false],
      ['it cannot be told whose', async () => { throw new Error('EIO') }],
    ])('one that %s is done, as before', async (_, other) => {
      answer = other
      await closes()
      await vi.waitFor(async () => expect(await asks({ ...WORK, home })).toEqual({ ok: true, state: 'done' }))
      expect([existsSync(mark), await stands()]).toEqual([false, { ok: true, state: 'done' }])
      expect(ends).toEqual(['claude done'])
    })

    // Its sheet reads how it ended, whatever sign-in began since (#6033).
    describe('and another begins', () => {
      const MINUTE = 60_000, CHECKING = { ok: true, state: 'checking' }, DONE = { ok: true, state: 'done' }
      const ALREADY = { error: 'ALREADY_ADDED', detail: 'This account is already added.' }
      const BUSY = { error: 'SIGN_IN_BUSY', detail: 'Too many sign-ins. Try again in a minute.' }
      const other = (n: number) => ({ ...WORK, home: `/accounts/other-${n}` })
      let go: (yes: boolean) => void
      beforeEach(() => { answer = () => new Promise((resolve) => { go = resolve }) })
      const reads = (sent: Record<string, unknown> = {}) => asks({ ...WORK, home }, sent)
      /** The nth other sign-in, as it is asked for. */
      const begins = (n: number) => asks(other(n), { operationId: `other-${n}`, start: true })
      const STARTING = { ok: true, state: 'starting' }

      it.each([
        ['claude', 'done', false, DONE], ['claude', 'already_added', true, ALREADY],
        ['codex', 'done', false, DONE], ['codex', 'already_added', true, ALREADY],
      ] as const)('%s, %s: it is read under its own id as it is asked about, then as it ended, and is counted once', async (engine, counted, refused, end) => {
        const account = { engine, home }
        await starts(account)
        logins[0]!.close(0)
        expect(await begins(1)).toEqual(STARTING)
        expect([await asks(account), signIns.endOf('op1', engine, home)]).toEqual([CHECKING, null])
        go(refused)
        await tick()
        expect([await asks(account), signIns.endOf('op1', engine, home)]).toEqual([end, end])
        expect(ends).toEqual([`${engine} ${counted}`])
      })

      it('once it was answered, and not read yet: it is read then', async () => {
        await closes()
        go(false)
        await tick()
        for (const n of [1, 2]) expect(await begins(n)).toEqual(STARTING)
        expect(await reads()).toEqual(DONE)
      })

      it('and none does: it is read as before, and no timer is kept for it', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
        try {
          await closes()
          expect(vi.getTimerCount()).toBe(0)
          go(false)
          await vi.advanceTimersByTimeAsync(10 * MINUTE)
          expect(await reads()).toEqual(DONE)
        } finally { vi.useRealTimers() }
      })

      it.each([['the one beside', true], ['the current one', false]])('%s is asked about, and one runs: a new one begins, and only the next is refused', async (_, isBeside) => {
        const first = async () => { await starts({ ...WORK, home }) }
        if (isBeside) await first()
        expect(await begins(1)).toEqual(STARTING)
        if (!isBeside) await first()
        logins[isBeside ? 0 : 1]!.close(0)
        expect([await begins(2), await begins(3)]).toEqual([STARTING, BUSY])
        expect([await reads(), await asks(other(1), { operationId: 'other-1' })]).toEqual([CHECKING, STARTING])
        for (const { end } of logins) expect(end).not.toHaveBeenCalled()
      })

      it('is read for 5 minutes from its end, also when it was replaced long before', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
        try {
          await starts({ ...WORK, home })
          await prints()
          await reads()
          await reads(CODE)
          await begins(1)
          await vi.advanceTimersByTimeAsync(5 * MINUTE - 1)
          logins[0]!.close(0)
          await vi.advanceTimersByTimeAsync(1)
          expect(await reads()).toEqual(CHECKING)
          go(false)
          await vi.advanceTimersByTimeAsync(5 * MINUTE - 2)
          expect(await reads()).toEqual(DONE)
          await vi.advanceTimersByTimeAsync(1)
          expect(await reads()).toEqual(STOPPED)
        } finally { vi.useRealTimers() }
      })

      it('is too late to cancel, and still says how it ended once its folder was signed out', async () => {
        await closes()
        await begins(1)
        expect(await reads({ cancel: true, left: true })).toEqual(CHECKING)
        go(true)
        await tick()
        expect(await signIns.read({ account: 'a1', cancel: true }, { ...WORK, home })).toEqual(CANCELLED)
        expect(await reads()).toEqual(ALREADY)
        expect(ends).toEqual(['claude already_added'])
      })
    })

    it('one that failed is never asked', async () => {
      await closes(1)
      await tick()
      expect([asked, existsSync(mark)]).toEqual([[], true])
    })
  })

  describe('every one ended, asked by the account alone', () => {
    const CHECKING = { ok: true, state: 'checking' }
    const endsAll = (account: { engine: SignInEngine; home: string }) => signIns.read({ account: 'a1', cancel: true }, account)
    /** A sign-in whose process is there, at its page. It [exits], and what it started can still hold its output: only once
     *  that [closes] is it all gone. */
    const open = async (begin: () => Promise<unknown>) => {
      await begin()
      const login = Object.assign(logins.at(-1)!, { exits: () => { login.child.signalCode = 'SIGKILL'; login.child.emit('exit', null, 'SIGKILL') }, closes: () => {
        login.child.signalCode = 'SIGKILL'
        login.child.emit('close', null, 'SIGKILL')
      } })
      Object.assign(login.child, { pid: 4_000 + logins.length })
      await prints()
      return login
    }
    /** Whether [asked] is answered by now. */
    const answered = async (asked: Promise<unknown>): Promise<boolean> => Promise.race([asked.then(() => true), tick().then(() => false)])

    it.each<[string, () => Promise<unknown>]>([
      ['that may be renewing', async () => asks(WORK)],
      ['that is being taken', async () => expect(await asks(WORK, CODE)).toEqual(CHECKING)],
      ['cancelled, and left to its 60 s', async () => expect(await asks(WORK, { cancel: true })).toEqual(CANCELLED)],
    ])('a Claude Code %s: at once, and answered only once its process is gone', async (_, until) => {
      const login = await open(() => starts(WORK))
      await asks(WORK)
      await until()
      expect(login.end).not.toHaveBeenCalled()
      const asked = endsAll(WORK)
      expect(login.end).toHaveBeenCalledTimes(1)
      expect(await answered(asked)).toBe(false)
      login.closes()
      expect(await asked).toEqual(CANCELLED)
      expect(await asks(WORK)).toEqual(CANCELLED)
      for (const sent of [{ callback: redirectOf(0) }, CODE]) expect(await asks(WORK, sent)).toEqual(CANCELLED)
      expect(replay).not.toHaveBeenCalled()
    })

    it('one beside another, each under its own id: both', async () => {
      const logins = [await open(() => starts(WORK)), await open(() => starts(WORK, { operationId: 'op2' }))]
      const asked = endsAll(WORK)
      for (const { end } of logins) expect(end).toHaveBeenCalledTimes(1)
      logins[1]!.closes()
      expect(await answered(asked)).toBe(false)
      logins[0]!.closes()
      expect(await asked).toEqual(CANCELLED)
    })

    it('one ended a moment ago, its process still there: it is waited for, and ended once', async () => {
      const login = await open(() => starts(TEAM))
      expect(await asks(TEAM, { cancel: true })).toEqual(CANCELLED)
      const asked = endsAll(TEAM)
      expect(await answered(asked)).toBe(false)
      login.closes()
      expect(await asked).toEqual(CANCELLED)
      expect(login.end).toHaveBeenCalledTimes(1)
    })

    // Codex from npm is a wrapper: it can be gone with the login it started still at work, its port held.
    it.each([['once it was asked', true], ['already', false]])('one whose wrapper is gone %s, and not what it started: it is waited for', async (_, later) => {
      const login = await open(() => starts(TEAM))
      if (!later) login.exits()
      const asked = endsAll(TEAM)
      if (later) login.exits()
      expect(await answered(asked)).toBe(false)
      login.closes()
      expect(await asked).toEqual(CANCELLED)
    })

    it('one another replaced a moment ago, its process still there: it is waited for, and the other goes on', async () => {
      const login = await open(() => starts(TEAM)), other = await open(() => starts(WORK))
      const asked = endsAll(TEAM)
      expect(await answered(asked)).toBe(false)
      login.closes()
      expect(await asked).toEqual(CANCELLED)
      expect(login.end).toHaveBeenCalledTimes(1)
      expect(other.end).not.toHaveBeenCalled()
      expect(await asks(WORK)).toMatchObject({ state: 'page' })
    })

    it.each<[string, () => Promise<unknown>]>([
      ['another account', () => starts({ ...WORK, home: '/accounts/other' })],
      ['one whose folder ends as this one does', () => starts({ ...WORK, home: `/x claude ${WORK.home}` })],
      ["the other engine's account in the same folder", () => starts({ ...TEAM, home: WORK.home })],
      ['System default, from the phone', () => phone()],
    ])('never one of %s', async (_, begin) => {
      const login = await open(begin)
      expect(await endsAll(WORK)).toEqual(CANCELLED)
      expect(login.end).not.toHaveBeenCalled()
      expect(start).toHaveBeenCalledTimes(1)
    })

    it('none there, one that has ended, and one that could not start: nothing is waited for, and each still says how it ended', async () => {
      expect(await endsAll(WORK)).toEqual(CANCELLED)
      expect(start).not.toHaveBeenCalled()
      const done = await open(() => starts(WORK))
      done.close(0)
      expect(await endsAll(WORK)).toEqual(CANCELLED)
      expect(await asks(WORK)).toEqual({ ok: true, state: 'done' })
      await starts(TEAM)
      logins.at(-1)!.child.emit('error', new Error('ENOENT'))
      expect(await endsAll(TEAM)).toEqual(CANCELLED)
      expect(await asks(TEAM)).toMatchObject({ error: 'ENGINE_UNAVAILABLE' })
    })

    it.each<[string, Record<string, unknown>]>([['a start', { start: true }], ['a code', CODE], ['a cancel', { cancel: true, operationId: 'no id' }]])(
      '%s with no id of its own is refused, as is a cancel of System default', async (_, sent) => {
        const login = await open(() => phone())
        expect(await signIns.read({ account: 'a1', ...sent }, WORK)).toEqual({ error: 'INVALID_REQUEST' })
        expect(await signIns.read({ engine: 'claude', cancel: true })).toEqual({ error: 'INVALID_REQUEST' })
        expect(login.end).not.toHaveBeenCalled()
      })
  })

  it('says that its login opened the page itself, and never to the phone', async () => {
    await starts(TEAM)
    await prints()
    expect(await asks(TEAM)).toEqual({ ok: true, state: 'page', url: CODEX_PAGE, codeUrl: null, opened: true })
    await phone({ engine: 'codex' })
    await prints()
    expect(await phone({ engine: 'codex' })).toEqual({ ok: true, state: 'page', url: CODEX_PAGE, codeUrl: null })
  })

  it('logs its engine and what failed alone', async () => {
    await starts(WORK)
    await prints()
    await asks(WORK)
    await asks(WORK, CODE)
    logins[0]!.close(1)
    await starts(TEAM, { operationId: 'op2' })
    logins[1]!.child.stderr.write(codexOutputOf(CODEX_PAGE.replace('1455', '1456')))
    await tick()
    start.mockImplementation((_, at) => { throw new Error(`spawn ${at!.home}`) })
    const refused = await asks(WORK, { start: true, operationId: 'op3' })
    expect(refused).toEqual({ error: 'ENGINE_LAUNCH_REFUSED', detail: "Harness can't start Claude Code on this computer." })
    expect(logged).toEqual([
      '[engine-sign-in] claude did not take it · exit 1',
      '[engine-sign-in] codex · page refused · redirect',
      '[engine-sign-in] claude · not started · Error',
    ])
  })
})

describe("Codex's page and one-time code, read from what its login printed", () => {
  const BOTH = { page: DEVICE_PAGE, code: USER_CODE }

  // Codex writes it a line at a time, so a read can end at any of them, its note there and its code not.
  it('waits at every cut before the code has come whole, then gives both', () => {
    const whole = DEVICE_OUTPUT.indexOf(USER_CODE) + USER_CODE.length + 1
    const read = Array.from({ length: DEVICE_OUTPUT.length + 1 }, (_, cut) => deviceSignInOf(DEVICE_OUTPUT.slice(0, cut)))
    expect(read.slice(0, whole).filter((each) => each !== null)).toEqual([])
    for (const each of read.slice(whole)) expect(each).toEqual(BOTH)
  })

  it.each([
    ['in no colour', DEVICE_OUTPUT.replace(/\x1b\[\d+m/g, '')],
    ['with Windows line ends', DEVICE_OUTPUT.replaceAll('\n', '\r\n')],
    ['without its note', DEVICE_OUTPUT.replace(/\x1b\[90m\(expires.*?\x1b\[0m/, '')],
    ['with a note of two lines', DEVICE_OUTPUT.replace('(expires in 15 minutes)', 'It expires\n   in 15 minutes.')],
    ['with the code beside its words', DEVICE_OUTPUT.replace('(expires in 15 minutes)\x1b[0m\n   ', '')],
  ])('knows the code by its own form: %s', (_, output) => {
    expect(deviceSignInOf(output)).toEqual(BOTH)
  })

  it.each(['ABC-123', 'ABCDEFGH-12345678'])('takes two groups of 3 to 8: %s', (code) => {
    expect(deviceSignInOf(deviceOutputOf(DEVICE_PAGE, code))).toEqual({ page: DEVICE_PAGE, code })
  })

  it("takes another issuer's page only when it is given that issuer", () => {
    const issuer = 'http://127.0.0.1:49152', output = deviceOutputOf(`${issuer}/codex/device`, USER_CODE)
    expect(deviceSignInOf(output, issuer)).toEqual({ page: `${issuer}/codex/device`, code: USER_CODE })
    expect(deviceSignInOf(output)).toEqual({ refused: 'scheme' })
    expect(deviceSignInOf(DEVICE_OUTPUT, issuer)).toEqual({ refused: 'scheme' })
  })
})

describe('Codex signed in by its one-time code', () => {
  const TEAM = { engine: 'codex', home: '/accounts/team' } as const, WORK = { engine: 'claude', home: '/accounts/work' } as const
  const STARTING = { ok: true, state: 'starting' }, PAGE = { ok: true, state: 'page', url: DEVICE_PAGE, codeUrl: null, userCode: USER_CODE }
  const DEVICE = { start: true, device: true }

  let logins: ReturnType<typeof fakeLogin>[]
  let start: ReturnType<typeof vi.fn<(engine: SignInEngine, at?: LoginAt) => EngineLogin>>
  let replay: ReturnType<typeof vi.fn<(url: string) => Promise<number>>>
  let signIns: EngineSignIns
  const asks = (sent: Record<string, unknown> = {}, account: { engine: SignInEngine; home: string } = TEAM) =>
    signIns.read({ operationId: 'op1', account: 'a1', ...sent }, account)
  const prints = async (output: string): Promise<void> => {
    logins.at(-1)!.child.stdout.write(output)
    await tick()
  }

  beforeEach(() => {
    logins = []
    logged.length = 0
    firstRuns.length = 0
    start = vi.fn(() => {
      const login = fakeLogin(false)
      logins.push(login)
      return login.login
    })
    replay = vi.fn(async () => 200)
    signIns = signInsOf(start, replay)
  })
  afterEach(() => { for (const { close } of logins) close(1) })

  it("starts in the account's folder, gives its page and code to who asked for it alone, and is done when it ends", async () => {
    expect(await asks(DEVICE)).toEqual(STARTING)
    expect(start.mock.calls).toEqual([['codex', { home: TEAM.home, device: true }]])
    await prints(DEVICE_OUTPUT.slice(0, DEVICE_OUTPUT.indexOf(USER_CODE) + 6))
    expect(await asks()).toEqual(STARTING)
    await prints(DEVICE_OUTPUT.slice(DEVICE_OUTPUT.indexOf(USER_CODE) + 6))
    expect(await asks()).toEqual(PAGE)
    expect([await asks({}, { ...TEAM, home: '/accounts/other' }), await asks({ operationId: 'op2' })])
      .toEqual(Array.from({ length: 2 }, () => ({ error: 'SIGN_IN_EXPIRED', detail: "The sign-in stopped on this computer. Open ChatGPT's page again." })))
    expect(await asks()).toEqual(PAGE)
    logins[0]!.close(0)
    expect(await asks()).toEqual({ ok: true, state: 'done' })
    expect(firstRuns).toEqual(['codex'])
    expect(start).toHaveBeenCalledTimes(1)
    expect(logged).toEqual([])
  })

  it.each<[string, () => Promise<unknown>]>([
    ['is done', async () => logins[0]!.close(0)],
    ['failed', async () => logins[0]!.close(1)],
    ['was cancelled', () => asks({ cancel: true })],
  ])('keeps nothing of what was printed once it %s: the code is in there', async (_, over) => {
    await asks(DEVICE)
    await prints(DEVICE_OUTPUT)
    const held = (): string => inspect([...(signIns as unknown as { unclosed: Set<unknown> }).unclosed, (signIns as unknown as { job: unknown }).job], { depth: 1, maxStringLength: null })
    expect(held()).toContain(USER_CODE)
    const kept = over()
    await tick()
    await prints(DEVICE_OUTPUT)
    expect(held()).not.toContain(USER_CODE)
    logins[0]!.close(1)
    await kept
  })

  it('takes no redirect: it waits for none', async () => {
    await asks(DEVICE)
    await prints(DEVICE_OUTPUT)
    for (const callback of ['http://localhost:1455/auth/callback?code=c&state=s', `${DEVICE_PAGE}?code=c`]) {
      expect(await asks({ callback })).toMatchObject({ error: 'NOT_EXPECTED' })
    }
    expect(replay).not.toHaveBeenCalled()
    expect(await asks()).toEqual(PAGE)
  })

  it('ends a login by redirect first, and is ended by one', async () => {
    await asks({ start: true })
    await prints(CODEX_OUTPUT)
    expect(await asks()).toEqual({ ok: true, state: 'page', url: CODEX_PAGE, codeUrl: null })
    expect(await asks({ operationId: 'op2', ...DEVICE })).toEqual(STARTING)
    await asks({ operationId: 'op3', start: true })
    expect(start.mock.calls).toEqual([['codex', { home: TEAM.home }], ['codex', { home: TEAM.home, device: true }], ['codex', { home: TEAM.home }]])
    const order = logins.slice(0, 2).map(({ end }) => end.mock.invocationCallOrder)
    const starts = start.mock.invocationCallOrder
    expect([order[0]!.length, order[0]![0]! < starts[1]!, order[1]!.length, order[1]![0]! < starts[2]!]).toEqual([1, true, 1, true])
  })

  it('says that Codex did not take it when its login ends before the page, as with no network', async () => {
    await asks(DEVICE)
    await prints('')
    logins[0]!.child.stderr.write('Error logging in with device code: error sending request\n')
    await tick()
    logins[0]!.close(1)
    expect(await asks()).toEqual({ error: 'SIGN_IN_FAILED', detail: 'Codex did not take it. Try again.' })
    expect(logged).toEqual(['[engine-sign-in] codex did not take it · exit 1'])
  })

  // No other login starts in its place: that one would sign the account out, and open a page here.
  it.each<[string, () => Promise<unknown>]>([
    ['for Claude Code', () => asks(DEVICE, WORK)],
    ['without an account', () => signIns.read({ operationId: 'op1', engine: 'codex', device: true })],
    ['without an account, beside `start`', () => signIns.read({ operationId: 'op1', engine: 'codex', ...DEVICE })],
    ['with a `device` that is no `true`', () => asks({ start: true, device: 'true' })],
  ])('%s is refused, and starts nothing', async (_, asked) => {
    expect(await asked()).toEqual({ error: 'INVALID_REQUEST' })
    expect(start).not.toHaveBeenCalled()
  })

  it('is started by `start` alone', async () => {
    expect(await asks({ device: true })).toMatchObject({ error: 'SIGN_IN_EXPIRED' })
    expect(start).not.toHaveBeenCalled()
  })

  it.each([
    ['http', 'scheme', 'http://auth.openai.com/codex/device'],
    ['another host', 'host', 'https://evil.example/codex/device'],
    ['a lookalike under evil.example', 'host', 'https://auth.openai.com.evil.example/codex/device'],
    ['a lookalike host', 'host', 'https://auth-openai.com/codex/device'],
    ['a port', 'host', 'https://auth.openai.com:8443/codex/device'],
    ['its own port written out', 'host', 'https://auth.openai.com:443/codex/device'],
    ['its host as userinfo', 'host', 'https://auth.openai.com@evil.example/codex/device'],
    ['userinfo before its host', 'host', 'https://evil.example@auth.openai.com/codex/device'],
    ['a backslash', 'host', 'https://auth.openai.com\\@evil.example/codex/device'],
    ['another path', 'path', 'https://auth.openai.com/elsewhere'],
    ['a longer path', 'path', 'https://auth.openai.com/codex/device/x'],
    ['a query', 'path', 'https://auth.openai.com/codex/device?user_code=WXYZ-67890'],
    ['a fragment', 'fragment', 'https://auth.openai.com/codex/device#x'],
    ["the login's other page", 'path', CODEX_PAGE],
  ])('a page that is not its own is not told, and its login is ended: %s', async (_, reason, page) => {
    await asks(DEVICE)
    await prints(deviceOutputOf(page, USER_CODE))
    const answer = await asks()
    expect(answer).toEqual({ error: 'SIGN_IN_FAILED', detail: 'That sign-in page isn\'t Codex\'s. Try again.' })
    expect(logins[0]!.end).toHaveBeenCalledTimes(1)
    expect(logged).toEqual([`[engine-sign-in] codex · page refused · ${reason}`])
    expect(await asks()).toEqual(answer)
  })

  it.each([
    ['in small letters', 'abcd-12345'], ['in other letters', 'ÀBCD-12345'], ['with no dash', 'ABCD12345'], ['with another dash', 'ABCD–12345'],
    ['with a space', 'ABCD 12345'], ['of three groups', 'ABCD-1234-5678'], ['with a short group', 'AB-12345'], ['with a long group', 'ABCD-123456789'],
    ['with words beside it', 'ABCD-12345 at evil.example'], ['an address', 'https://evil.example/ABCD-12345'], ['none', ''],
  ])('a code of another form is not told, and its login is ended: %s', async (_, code) => {
    await asks(DEVICE)
    const output = deviceOutputOf(DEVICE_PAGE, code), ends = output.indexOf('\x1b[90mContinue')
    // Its line has come, and the empty one that ends its step has not: more may be on its way.
    await prints(output.slice(0, ends - 1))
    expect(await asks()).toEqual(STARTING)
    await prints(output.slice(ends - 1))
    expect(await asks()).toEqual({ error: 'SIGN_IN_FAILED', detail: 'That sign-in page isn\'t Codex\'s. Try again.' })
    expect(logins[0]!.end).toHaveBeenCalledTimes(1)
    expect(logged).toEqual(['[engine-sign-in] codex · page refused · form'])
  })
})

// Started as the product starts it, on real processes. Codex is a stand-in, the whole search path and home a throwaway
// folder. Windows: engineSignIn.windows.real.spec.ts.
describe.skipIf(process.platform === 'win32')("Codex's login into an account's folder, started and ended", { timeout: 30_000 }, () => {
  const FAKE = new URL('../../e2e/harness/fakeEngineAccounts.mjs', import.meta.url).href
  let dir = '', home = ''
  let logins: EngineLogin[]
  let signIns: EngineSignIns
  /** What this test's sign-ins logged and recorded: one of the test before may still be ending. */
  let said: string[], recorded: SignInEngine[]
  const soon = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: 20_000, interval: 20 })
  /** Sign-ins whose logins start as on [platform]. */
  const signInsOn = (platform: NodeJS.Platform): EngineSignIns => {
    const lines: string[] = said = [], engines: SignInEngine[] = recorded = []
    return new EngineSignIns((engine, at) => {
      const login = startEngineLogin(engine, platform, at)
      logins.push(login)
      return login
    }, undefined, undefined, (engine) => { engines.push(engine) }, undefined, (line) => { lines.push(line) })
  }
  const asks = (sent: Record<string, unknown> = {}) => signIns.read({ operationId: 'op1', account: 'a1', ...sent }, { engine: 'codex', home })

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-sign-in-codex-')))
    home = join(dir, 'work folder')
    mkdirSync(home)
    for (const name of ['HOME', 'PATH', 'TMPDIR']) vi.stubEnv(name, dir)
    logins = []
    signIns = signInsOn(process.platform)
    // Before any start: what would be started is the stand-in.
    writeExecutable(join(dir, 'codex'), '#!/bin/sh\n')
    expect(engineExecutable('codex')).toBe(join(dir, 'codex'))
  })
  afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    for (const { child, done } of logins) { child.kill('SIGKILL'); done() }
    await soon(() => expect(logins.filter(({ child }) => child.exitCode === null && child.signalCode === null)).toEqual([]))
    rmSync(dir, { recursive: true, force: true })
  })

  it.each<NodeJS.Platform>(['darwin', 'linux', 'win32'])("as on %s: signs the account's folder in, and leaves System default as it was", async (platform) => {
    writeExecutable(join(dir, 'codex'), `#!${process.execPath}\nimport(${JSON.stringify(FAKE)}).then(({ accountCommand }) => accountCommand('codex', process.argv.slice(2), process.env.CODEX_HOME, {}))\n`)
    const own = join(dir, 'own'), account = (email: string) => JSON.stringify({ email })
    mkdirSync(own)
    writeFileSync(join(own, 'fake-account.json'), account('own@example.invalid'))
    writeFileSync(join(home, 'fake-account.json'), account('old@example.invalid'))
    writeFileSync(join(home, 'fake-next-account.json'), account('new@example.invalid'))
    vi.stubEnv('CODEX_HOME', own)
    signIns = signInsOn(platform)
    await asks({ start: true, device: true })
    await soon(async () => expect(await asks()).toEqual({ ok: true, state: 'page', url: DEVICE_PAGE, codeUrl: null, userCode: expect.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{5}$/) }))
    expect(logins[0]!.opens).toBeUndefined()
    writeFileSync(join(home, 'fake-approved'), '')
    await soon(async () => expect(await asks()).toEqual({ ok: true, state: 'done' }))
    expect([own, home].map((folder) => readFileSync(join(folder, 'fake-account.json'), 'utf8')))
      .toEqual([account('own@example.invalid'), account('new@example.invalid')])
    expect(said).toEqual([])
  })

  // npm's Codex is a wrapper: its child is the login. A SIGKILL ended the wrapper alone, and the login behind it kept its
  // port, or went on asking after its code, and signed the account in after the cancel (#5661).
  describe('ended', () => {
    /** The login itself: it notes its pid, prints a page of either kind, and goes on until it is ended, or its folder is
     *  gone, as after its test. */
    const native = (before = '') => `${before}
const { existsSync, writeFileSync } = require('node:fs')
writeFileSync(${JSON.stringify(dir)} + '/' + process.pid + '.pid', '')
setInterval(() => { if (!existsSync(${JSON.stringify(dir)})) process.exit(1) }, 50)
process.stdout.write(process.argv.at(-1) === '--device-auth' ? ${JSON.stringify(DEVICE_OUTPUT)} : ${JSON.stringify(CODEX_OUTPUT)})
`
    /** `@openai/codex`'s bin/codex.js: it passes these signals on, and ends once its child has, as [ends] says. */
    const wrapper = (ends: string) => `#!${process.execPath}
const child = require('node:child_process').spawn(process.execPath, [${JSON.stringify(join(dir, 'native.js'))}, ...process.argv.slice(2)], { stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal))
child.on('exit', (code, signal) => { ${ends} })
`
    const pids = () => readdirSync(dir).filter((name) => name.endsWith('.pid')).map((name) => Number(name.slice(0, -4)))
    const shown = (sent: Record<string, unknown> = {}) => soon(async () => expect(await asks(sent)).toMatchObject({ state: 'page' }))

    describe.each([
      ["0.179.0's wrapper", "process.removeAllListeners(signal); process.kill(process.pid, signal)"],
      // Still listening for the signal it sends itself, it ends with 0, as a login that signed in does.
      ["0.160.0's wrapper", 'process.kill(process.pid, signal)'],
    ])('behind %s', (_, ends) => {
      beforeEach(() => {
        writeFileSync(join(dir, 'native.js'), native())
        writeExecutable(join(dir, 'codex'), wrapper(ends))
      })

      it.each([['by redirect', {}], ['by its one-time code', { device: true }]])('cancelled, %s: gone once that is answered, and not signed in', async (_by, sent) => {
        await asks({ start: true, ...sent })
        await shown()
        const [pid] = pids()
        expect(alive(pid!)).toBe(true)
        expect(await asks({ cancel: true })).toEqual({ ok: true, state: 'cancelled' })
        expect(alive(pid!)).toBe(false)
        expect(await asks()).toEqual({ ok: true, state: 'cancelled' })
        expect([recorded, said]).toEqual([[], []])
      })
    })

    it('for a new one: gone too, and the new one goes on', async () => {
      writeFileSync(join(dir, 'native.js'), native())
      writeExecutable(join(dir, 'codex'), wrapper("process.removeAllListeners(signal); process.kill(process.pid, signal)"))
      await asks({ start: true })
      await shown()
      const [first] = pids()
      await asks({ operationId: 'op2', start: true, device: true })
      await soon(() => expect(alive(first!)).toBe(false))
      await shown({ operationId: 'op2' })
      expect(said).toEqual([])
    })

    it('one that does not end when it is asked to is killed after 5 s, and the log says so', async () => {
      writeExecutable(join(dir, 'codex'), `#!${process.execPath}\n${native("process.on('SIGTERM', () => {})")}`)
      await asks({ start: true, device: true })
      await shown()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const cancelled = asks({ cancel: true })
      await vi.advanceTimersByTimeAsync(4_999)
      expect([logins[0]!.child.signalCode, said]).toEqual([null, []])
      await vi.advanceTimersByTimeAsync(1)
      expect(await cancelled).toEqual({ ok: true, state: 'cancelled' })
      expect(said).toEqual(['[engine-sign-in] codex · did not end · killed'])
      vi.useRealTimers()
      await soon(() => expect(logins[0]!.child.signalCode).toBe('SIGKILL'))
    })
  })
})

// Each sign-in counted by its engine and how it ended, once, whatever is asked of it after (#5944).
describe('is counted once, as it ends (#5944)', () => {
  const MINUTE = 60_000
  const CALLBACK = 'http://localhost:1455/auth/callback?code=c&state=s'
  /** Ended here, its process goes by a signal, with no exit code. */
  const killed = (f: ReturnType<typeof fakeLogin>) => { f.child.signalCode = 'SIGKILL'; f.child.emit('close', null) }
  /** A Codex sign-in under [operationId], at its page. */
  const codexAtPage = async (signIns: EngineSignIns, f: ReturnType<typeof fakeLogin>, operationId = 'op1') => {
    await signIns.read({ operationId, engine: 'codex' })
    f.child.stderr.write(CODEX_OUTPUT)
    await tick()
    expect(await signIns.read({ operationId, engine: 'codex' })).toMatchObject({ state: 'page' })
  }

  it('done on exit 0, and polls and a repeat after it add nothing', async () => {
    const f = fakeLogin(false)
    const signIns = signInsOf(() => f.login, vi.fn(async () => 302))
    await codexAtPage(signIns, f)
    await signIns.read({ operationId: 'op1', engine: 'codex', callback: CALLBACK })
    expect(ends).toEqual([])
    f.close(0)
    for (const sent of [{}, {}, { callback: CALLBACK }, { cancel: true }]) await signIns.read({ operationId: 'op1', engine: 'codex', ...sent })
    expect(ends).toEqual(['codex done'])
  })

  it('failed on a non-zero exit, and on a redirect not handed back', async () => {
    const f = fakeLogin(false)
    const signIns = signInsOf(() => f.login, vi.fn(async () => 302))
    await codexAtPage(signIns, f)
    f.close(1)
    await signIns.read({ operationId: 'op1', engine: 'codex' })
    expect(ends).toEqual(['codex failed'])
    ends.length = 0
    const g = fakeLogin(false)
    const undelivered = signInsOf(() => g.login, vi.fn(async () => { throw new Error('ECONNREFUSED') }))
    await codexAtPage(undelivered, g)
    await undelivered.read({ operationId: 'op1', engine: 'codex', callback: CALLBACK })
    g.close(1)
    expect(await undelivered.read({ operationId: 'op1', engine: 'codex' })).toMatchObject({ error: 'NOT_DELIVERED' })
    expect(ends).toEqual(['codex failed'])
  })

  it('refused for a page not the engine\'s own, and for no page from BROWSER', async () => {
    const f = fakeLogin(false)
    const signIns = signInsOf(() => f.login, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'codex' })
    f.child.stderr.write(codexOutputOf(CODEX_PAGE.replace(CODEX_CLIENT, 'app_X')))
    await tick()
    expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toMatchObject({ error: 'SIGN_IN_FAILED' })
    killed(f)
    expect(ends).toEqual(['codex refused'])
    ends.length = 0
    const g = fakeLogin(false)
    const claude = signInsOf(() => g.login, vi.fn(), () => 0)
    await claude.read({ operationId: 'op1', engine: 'claude' })
    g.child.stdout.write(OPAQUE_OUTPUT)
    await tick()
    expect(await claude.read({ operationId: 'op1', engine: 'claude' })).toMatchObject({ error: 'SIGN_IN_FAILED' })
    killed(g)
    expect(ends).toEqual(['claude refused'])
  })

  it('expired at 15 minutes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    try {
      const f = fakeLogin()
      const signIns = signInsOf(() => f.login, vi.fn())
      await signIns.read({ operationId: 'op1', engine: 'claude' })
      await vi.advanceTimersByTimeAsync(15 * MINUTE)
      expect(f.end).toHaveBeenCalledTimes(1)
      killed(f)
      expect(ends).toEqual(['claude expired'])
    } finally { vi.useRealTimers() }
  })

  it('cancelled on a cancel, with left too', async () => {
    for (const left of [undefined, true]) {
      ends.length = 0
      const f = fakeLogin(false)
      const signIns = signInsOf(() => f.login, vi.fn())
      await codexAtPage(signIns, f)
      expect(await signIns.read({ operationId: 'op1', engine: 'codex', cancel: true, left })).toEqual({ ok: true, state: 'cancelled' })
      killed(f)
      expect(ends).toEqual(['codex cancelled'])
    }
  })

  it('a Claude sign-in cancelled in its 60 s that then signs in: done, once', async () => {
    const f = fakeLogin()
    const signIns = signInsOf(() => f.login, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    expect(await signIns.read({ operationId: 'op1', engine: 'claude', cancel: true })).toEqual({ ok: true, state: 'cancelled' })
    expect(f.end).not.toHaveBeenCalled()
    f.close(0)
    await signIns.read({ operationId: 'op1', engine: 'claude', cancel: true })
    expect(ends).toEqual(['claude done'])
  })

  it('Try again: the old one cancelled once, the new one by its own end', async () => {
    // Codex is ended at once.
    const logins: ReturnType<typeof fakeLogin>[] = []
    const codex = signInsOf(() => { logins.push(fakeLogin(false)); return logins.at(-1)!.login }, vi.fn())
    await codex.read({ operationId: 'op1', engine: 'codex' })
    await codex.read({ operationId: 'op2', engine: 'codex' })
    expect(logins[0]!.end).toHaveBeenCalledTimes(1)
    killed(logins[0]!)
    logins[1]!.close(0)
    expect(ends).toEqual(['codex cancelled', 'codex done'])
  })

  it.each([[1, 'claude cancelled'], [0, 'claude done']])('Try again beside a young Claude Code that then exits %i: %s, then the new one', async (status, old) => {
    const logins: ReturnType<typeof fakeLogin>[] = []
    const signIns = signInsOf(() => { logins.push(fakeLogin()); return logins.at(-1)!.login }, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    await signIns.read({ operationId: 'op2', engine: 'claude' })
    expect(logins[0]!.end).not.toHaveBeenCalled()
    logins[0]!.close(status)
    logins[1]!.close(0)
    expect(ends).toEqual([old, 'claude done'])
  })

  it('not_started when the engine cannot start, and once for a spawn error even if close follows', async () => {
    await signInsOf(() => { throw new EngineSignInLine('codexNotInstalled') }).read({ operationId: 'op1', engine: 'codex' })
    await signInsOf(() => { throw Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' }) }).read({ operationId: 'op1', engine: 'claude' })
    expect(ends).toEqual(['codex not_started', 'claude not_started'])
    ends.length = 0
    const f = fakeLogin(false)
    const signIns = signInsOf(() => f.login)
    await signIns.read({ operationId: 'op1', engine: 'codex' })
    f.child.emit('error', new Error('ENOENT'))
    f.close(-2)
    await signIns.read({ operationId: 'op1', engine: 'codex' })
    expect(ends).toEqual(['codex not_started'])
  })

  it('a sign-in ended by its account\'s removal counts nothing', async () => {
    const account = { engine: 'codex', home: '/accounts/team' } as const
    const f = fakeLogin(false)
    Object.assign(f.child, { pid: 4_001 })
    const signIns = signInsOf(() => f.login)
    await signIns.read({ operationId: 'op1', account: 'a1', start: true }, account)
    const removed = signIns.read({ account: 'a1', cancel: true }, account)
    expect(f.end).toHaveBeenCalledTimes(1)
    killed(f)
    expect(await removed).toEqual({ ok: true, state: 'cancelled' })
    expect(ends).toEqual([])
  })

  it('one cancelled, or replaced by Try again, before its account\'s removal keeps its count', async () => {
    const account = { engine: 'claude', home: '/accounts/team' } as const
    const logins: ReturnType<typeof fakeLogin>[] = []
    const signIns = signInsOf(() => {
      logins.push(fakeLogin())
      Object.assign(logins.at(-1)!.child, { pid: 4_000 + logins.length })
      return logins.at(-1)!.login
    })
    await signIns.read({ operationId: 'op1', account: 'a1', start: true }, account)
    // Try again beside a young Claude Code, then a cancel in the new one's 60 s: both run on.
    await signIns.read({ operationId: 'op2', account: 'a1', start: true }, account)
    expect(await signIns.read({ operationId: 'op2', account: 'a1', cancel: true }, account)).toEqual({ ok: true, state: 'cancelled' })
    const removed = signIns.read({ account: 'a1', cancel: true }, account)
    for (const login of logins) expect(login.end).toHaveBeenCalledTimes(1)
    for (const login of logins) killed(login)
    expect(await removed).toEqual({ ok: true, state: 'cancelled' })
    expect(ends).toEqual(['claude cancelled', 'claude cancelled'])
  })

  it('refusals before a job, an {account} read and firstRun count nothing', async () => {
    const logins: ReturnType<typeof fakeLogin>[] = []
    const signIns = signInsOf(() => { logins.push(fakeLogin()); return logins.at(-1)!.login }, vi.fn())
    await signIns.read({ operationId: 'op1', engine: 'claude' })
    await signIns.read({ operationId: 'op2', engine: 'claude' })
    expect(await signIns.read({ operationId: 'op3', engine: 'claude' })).toMatchObject({ error: 'SIGN_IN_BUSY' })
    expect(await signIns.read({ engine: 'claude' })).toEqual({ error: 'INVALID_REQUEST' })
    expect(await signIns.read({ operationId: 'op1', engine: 'nope' })).toEqual({ error: 'INVALID_REQUEST' })
    expect(await signIns.read({ operationId: 'gone', engine: 'claude', callback: 'http://localhost:57001/callback' })).toMatchObject({ error: 'SIGN_IN_EXPIRED' })
    expect(await signIns.read({ engine: 'codex', firstRun: true })).toEqual({ ok: true, state: 'done' })
    expect(await signIns.read({ account: 'a1' }, { engine: 'codex', home: '/accounts/team' })).toEqual({ ok: true, state: 'none' })
    expect(ends).toEqual([])
    expect(logins).toHaveLength(2)
    for (const login of logins) login.close(1)
  })
})

describe("Claude Code's first-run screens, recorded as finishing them would", () => {
  const home = () => mkdtempSync(join(tmpdir(), 'engine-first-run-'))

  it('writes its default text style and the screens done, in CLAUDE_CONFIG_DIR', () => {
    const folder = home()
    try {
      finishFirstRun('claude', { CLAUDE_CONFIG_DIR: folder })
      expect(JSON.parse(readFileSync(join(folder, '.claude.json'), 'utf8'))).toEqual({ theme: 'dark', hasCompletedOnboarding: true })
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('keeps what the person has, their own text style included, and leaves a file it cannot read', () => {
    const folder = home()
    try {
      const file = join(folder, '.claude.json')
      writeFileSync(file, JSON.stringify({ theme: 'light', projects: { '/p': {} } }))
      finishFirstRun('claude', { CLAUDE_CONFIG_DIR: folder })
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ theme: 'light', hasCompletedOnboarding: true, projects: { '/p': {} } })
      for (const text of ['not json', '[1]']) {
        writeFileSync(file, text)
        finishFirstRun('claude', { CLAUDE_CONFIG_DIR: folder })
        expect(readFileSync(file, 'utf8')).toBe(text)
      }
      writeFileSync(file, JSON.stringify({ theme: 'light', hasCompletedOnboarding: false }))
      finishFirstRun('claude', { CLAUDE_CONFIG_DIR: folder })
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ theme: 'light', hasCompletedOnboarding: false })
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('does nothing for Codex, which has no such screens', () => {
    const folder = home()
    try {
      finishFirstRun('codex', { CLAUDE_CONFIG_DIR: folder })
      expect(() => readFileSync(join(folder, '.claude.json'))).toThrow()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

describe("a harness's folder trusted once signed in", () => {
  const ROOT = process.env.HARNESS_OS === '1' ? 'projects' : 'harnesses'
  const home = () => mkdtempSync(join(tmpdir(), 'engine-trust-'))

  it('trusts a folder in the projects root, making the settings file of an engine that never ran', () => {
    const personal = home()
    try {
      const folder = join(personal, ROOT, 'claude-1')
      mkdirSync(folder, { recursive: true })
      const environment = { HOME: personal, CODEX_HOME: join(personal, '.codex') }
      trustHarnessFolder('claude', folder, environment)
      expect(JSON.parse(readFileSync(join(personal, '.claude.json'), 'utf8')).projects[folder]).toMatchObject({ hasTrustDialogAccepted: true })
      trustHarnessFolder('codex', folder, environment)
      expect(readFileSync(join(personal, '.codex', 'config.toml'), 'utf8')).toContain('trust_level = "trusted"')
    } finally {
      rmSync(personal, { recursive: true, force: true })
    }
  })

  it('leaves a folder the person chose, one not there, and a path spelled oddly to the engine', () => {
    const personal = home()
    try {
      const chosen = join(personal, 'code')
      mkdirSync(chosen)
      for (const folder of [chosen, join(personal, ROOT, 'gone'), `${join(personal, ROOT)}/x/../code`, 'projects/claude-1']) {
        trustHarnessFolder('claude', folder, { HOME: personal })
      }
      expect(() => readFileSync(join(personal, '.claude.json'))).toThrow()
    } finally {
      rmSync(personal, { recursive: true, force: true })
    }
  })
})
