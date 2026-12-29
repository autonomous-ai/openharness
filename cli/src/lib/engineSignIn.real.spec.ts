/**
 * Two sign-ins of Claude Code at once, on real processes: each with a page, a port and a folder of its own; and Codex's
 * printed page, and where BROWSER is set, as on each platform. The real one is never run: a fake is a Node script in a
 * throwaway folder, that folder the whole search path and the home, which notes what it is given and ends by itself.
 * engineSignIn.spec.ts has the rest, on the clock.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive } from '../testing/spawnedRuns.js'
import { tiedScene } from '../testing/tiedStandIn.js'
import { resolveBinaryOnPath } from './binaryOnPath.js'
import { engineExecutable, EngineSignIns, loopbackRedirectOf, startEngineLogin, type EngineLogin, type SignInEngine } from './engineSignIn.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

/** Set, the next tied start throws, as `spawn` does for what it refuses at once (lib/tied.ts); every other one is real. */
const refuseStart = vi.hoisted(() => ({ next: false }))
vi.mock('./tied.js', async (original) => {
  const real = await original<typeof import('./tied.js')>()
  return {
    ...real,
    spawnTied: (...args: Parameters<typeof real.spawnTied>) => {
      if (!refuseStart.next) return real.spawnTied(...args)
      refuseStart.next = false
      throw Object.assign(new TypeError('refused'), { code: 'ERR_INVALID_ARG_VALUE' })
    },
  }
})

const SECOND = 1_000
const q = JSON.stringify
const moduleOf = (name: string): string => q(new URL(name, import.meta.url).href)
/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

/** Each notes in files of its own, named by its pid, and ends with 0 once its own `go` is there, by itself after 60 s. */
const FAKE = String.raw`
const { spawnSync } = require('node:child_process')
const { appendFileSync, existsSync, linkSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const at = (name) => DIR + '/' + process.pid + '.' + name
const pageTo = (redirect) => 'https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&redirect_uri='
  + encodeURIComponent(redirect) + '&state=' + process.pid
process.on('exit', (code) => appendFileSync(at('exited'), 'code ' + code))
setTimeout(() => process.exit(1), 60000)
const server = createServer((request, response) => {
  appendFileSync(at('callback'), request.url + '\n')
  response.end()
})
server.listen(0, '127.0.0.1', () => {
  appendFileSync(at('page'), process.env.HARNESS_SIGN_IN_PAGE)
  // A page file there already, kept under a second name: BROWSER writing into it in place shows there too.
  writeFileSync(process.env.HARNESS_SIGN_IN_PAGE, '')
  linkSync(process.env.HARNESS_SIGN_IN_PAGE, at('before'))
  spawnSync(process.env.BROWSER, [pageTo('http://localhost:' + server.address().port + '/callback')])
  console.log("If the browser didn't open, visit: " + pageTo('https://platform.claude.com/oauth/code/callback'))
  setInterval(() => { if (existsSync(at('go'))) process.exit(0) }, 20)
})
`

/** Codex rust-v0.177.4's `codex login` as it is on every platform: it prints its page on stderr, in Codex's own words
 *  (codex-rs/cli/src/login.rs:124-126), for Codex's own client, and never runs BROWSER, which Harness sets for it on Linux
 *  alone (#5390). It listens on PORT, where Codex's listens on 1455 or 1457, which another login on this computer may hold: the
 *  sign-ins it starts for are told that port is Codex's. It notes its page and what it was given, and ends as the fake
 *  above does. */
const CODEX_FAKE = String.raw`
const { appendFileSync, existsSync } = require('node:fs')
const { createServer } = require('node:http')
const at = (name) => DIR + '/' + process.pid + '.' + name
process.on('exit', (code) => appendFileSync(at('exited'), 'code ' + code))
setTimeout(() => process.exit(1), 60000)
const server = createServer((request, response) => {
  appendFileSync(at('callback'), request.url + '\n')
  response.end()
})
server.listen(PORT, '127.0.0.1', () => {
  appendFileSync(at('env'), JSON.stringify({ BROWSER: process.env.BROWSER ?? null, HARNESS_SIGN_IN_PAGE: process.env.HARNESS_SIGN_IN_PAGE ?? null }))
  const port = server.address().port
  const page = 'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_EMoamEEZ73f0CkXaXp7hrann&redirect_uri='
    + encodeURIComponent('http://localhost:' + port + '/auth/callback') + '&scope=openid%20profile%20email%20offline_access'
    + '&code_challenge=abc&code_challenge_method=S256&id_token_add_organizations=true&codex_cli_simplified_flow=true'
    + '&state=' + process.pid + '&originator=codex_cli_rs'
  appendFileSync(at('printed'), page)
  process.stderr.write('Starting local login server on http://localhost:' + port + '.\nIf your browser did not open, navigate to this URL to '
    + 'authenticate:\n\n' + page + '\n\nOn a remote or headless machine? Use \x60codex login --device-auth\x60 instead.\n')
  setInterval(() => { if (existsSync(at('go'))) process.exit(0) }, 20)
})
`

/** A port nothing on this computer listens on now. */
async function freePort(): Promise<number> {
  const server: Server = createServer()
  await new Promise<void>((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve) })
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => { server.close(resolve) })
  return port
}

// Windows ends one through `child.kill` as anywhere, and starts one as it did.
describe.skipIf(process.platform === 'win32')('a sign-in beside another, on real processes', () => {
  interface Login { id: string; pid: number; folder: string; redirect: URL }
  let dir = ''
  /** Where the fake Codex listens: Codex's login server port, for these sign-ins. */
  let codexPort = 0
  let logins: EngineLogin[] = []
  let signIns: EngineSignIns
  /** Sign-ins whose logins start as on [platform]. */
  const signInsOn = (platform: NodeJS.Platform): EngineSignIns => new EngineSignIns((engine) => {
    const login = startEngineLogin(engine, platform)
    logins.push(login)
    return login
  }, undefined, undefined, () => {}, () => {}, undefined, [codexPort])
  const codexFake = (): string => `#!${process.execPath}\n${CODEX_FAKE.replace(/\bDIR\b/g, q(dir)).replace(/\bPORT\b/, String(codexPort))}`

  const soon = async (check: () => unknown): Promise<void> => {
    for (const until = realNow() + 20_000; ;) {
      try { await check(); return } catch (error) { if (realNow() > until) throw error }
      await new Promise((resolve) => { realTimeout(resolve, 20) })
    }
  }
  const ask = (operationId: string, sent: Record<string, unknown> = {}) => signIns.read({ operationId, engine: 'claude', ...sent })
  const noted = ({ pid }: Pick<Login, 'pid'>, name: string): string | null => {
    try { return readFileSync(join(dir, `${pid}.${name}`), 'utf8') } catch { return null }
  }
  /** A sign-in begun under [id], its page shown. */
  const begins = async (id: string): Promise<Login> => {
    let url = ''
    await soon(async () => {
      const answer = await ask(id)
      expect(answer).toMatchObject({ state: 'page' })
      url = String(answer.url)
    })
    const pid = logins.at(-1)!.child.pid!
    return { id, pid, folder: dirname(noted({ pid }, 'page')!), redirect: loopbackRedirectOf(url)! }
  }
  /** Both run, and each has its folder. */
  const bothRun = (first: Login, second: Login): void => {
    expect([first, second].map(({ pid, folder }) => [alive(pid), existsSync(folder)])).toEqual([[true, true], [true, true]])
  }

  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-sign-in-')))
    codexPort = await freePort()
    for (const name of ['HOME', 'PATH', 'TMPDIR']) vi.stubEnv(name, dir)
    writeExecutable(join(dir, 'claude'), `#!${process.execPath}\n${FAKE.replace(/\bDIR\b/g, q(dir))}`)
    writeExecutable(join(dir, 'codex'), codexFake())
    // Before any start: what would be started is the fake.
    expect(homedir()).toBe(dir)
    expect(resolveBinaryOnPath(engineExecutable('claude'))).toBe(join(dir, 'claude'))
    expect(resolveBinaryOnPath(engineExecutable('codex'))).toBe(join(dir, 'codex'))
    logins = []
    // Claude Code's localhost page comes through BROWSER on every platform (#5460).
    signIns = signInsOn(process.platform)
  })
  afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    // By the handle of each, which signals none that has ended.
    for (const { child } of logins) child.kill('SIGKILL')
    await soon(() => expect(logins.filter(({ child }) => child.exitCode === null && child.signalCode === null)).toEqual([]))
    rmSync(dir, { recursive: true, force: true })
  }, 30_000)

  it('two run, each with its own page, port and folder', async () => {
    const first = await begins('op1'), second = await begins('op2')
    bothRun(first, second)
    expect(logins).toHaveLength(2)
    expect(second.redirect.port).not.toBe(first.redirect.port)
    expect(second.folder).not.toBe(first.folder)
    for (const { id, redirect } of [second, first]) {
      expect(await ask(id, { callback: `${redirect.href}?code=${id}` })).toEqual({ ok: true, state: 'checking' })
    }
    expect([first, second].map((login) => noted(login, 'callback'))).toEqual(['/callback?code=op1\n', '/callback?code=op2\n'])
    const goes = async (login: Login): Promise<void> => {
      appendFileSync(join(dir, `${login.pid}.go`), '')
      await soon(async () => expect(await ask(login.id)).toEqual({ ok: true, state: 'done' }))
      expect(noted(login, 'exited')).toBe('code 0')
      expect(existsSync(login.folder)).toBe(false)
    }
    await goes(first)
    expect([alive(second.pid), existsSync(second.folder)]).toEqual([true, true])
    await goes(second)
  })

  // The page is read while BROWSER may still be writing it: a page cut short would be refused, or one cut in its
  // redirect's port sent. BROWSER writes it whole under another name and renames it in (#5385).
  it('BROWSER puts its page in whole, never writing into the page file', async () => {
    const { folder, pid } = await begins('op1')
    expect(noted({ pid }, 'before')).toBe('')
    expect(readFileSync(join(folder, 'page'), 'utf8')).toMatch(/^https:\/\/claude\.com\/cai\/oauth\/authorize\?[^\n]*&state=\d+\n$/)
    expect(readdirSync(folder).sort()).toEqual(['browser', 'page'])
  })

  // Codex prints its page on every platform; BROWSER is set for it on Linux alone (#5390).
  it.each<NodeJS.Platform>(['darwin', 'linux', 'win32'])('Codex gives the page it printed, as on %s', async (platform) => {
    signIns = signInsOn(platform)
    let answer: Record<string, unknown> = {}
    await soon(async () => {
      answer = await signIns.read({ operationId: 'op1', engine: 'codex' })
      expect(answer).toMatchObject({ state: 'page' })
    })
    const pid = logins.at(-1)!.child.pid!
    expect(answer).toEqual({ ok: true, state: 'page', url: noted({ pid }, 'printed'), codeUrl: null })
    const redirect = loopbackRedirectOf(String(answer.url))!
    expect(redirect.href).toBe(`http://localhost:${codexPort}/auth/callback`)
    expect(await signIns.read({ operationId: 'op1', engine: 'codex', callback: `${redirect.href}?code=c` })).toEqual({ ok: true, state: 'checking' })
    expect(noted({ pid }, 'callback')).toBe('/auth/callback?code=c\n')
    appendFileSync(join(dir, `${pid}.go`), '')
    await soon(async () => expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toEqual({ ok: true, state: 'done' }))
  })

  // Claude Code reads BROWSER on every platform, its localhost page the one its opaque printed page is sent beside
  // (#5460); Codex on Linux alone, where it keeps a browser from opening (#5390). Where it is not read, none is written
  // or set. On Windows it is a `.cmd` (engineSignIn.windows.real.spec.ts runs it).
  it.each<[NodeJS.Platform, SignInEngine, boolean]>([
    ['darwin', 'claude', true], ['darwin', 'codex', false], ['win32', 'claude', true], ['win32', 'codex', false],
    ['linux', 'claude', true], ['linux', 'codex', true],
  ])('BROWSER as on %s, for %s: %s', async (platform, engine, set) => {
    // The fake notes what it was given; Codex's serves for both. This process's own BROWSER, which would pass through as a
    // person's does, is taken away.
    vi.stubEnv('BROWSER', undefined)
    writeExecutable(join(dir, 'claude'), codexFake())
    const login = startEngineLogin(engine, platform)
    logins.push(login)
    const pid = login.child.pid!
    // Parsed until whole: the note's file is there before its bytes, and one read in between was empty (#5411).
    let env: Record<string, string | null> = {}
    await soon(() => { env = JSON.parse(noted({ pid }, 'env') ?? '') as Record<string, string | null> })
    const folders = readdirSync(dir).filter((name) => name.startsWith(`harness-${engine}-sign-in-`))
    if (set) {
      const browser = platform === 'win32' ? 'browser.cmd' : 'browser'
      expect(folders.map((name) => readdirSync(join(dir, name)))).toEqual([[browser]])
      expect(env).toEqual({ BROWSER: join(dir, folders[0]!, browser), HARNESS_SIGN_IN_PAGE: join(dir, folders[0]!, 'page') })
    } else {
      expect(folders).toEqual([])
      expect(env).toEqual({ BROWSER: null, HARNESS_SIGN_IN_PAGE: null })
    }
    // Only Claude Code's localhost page is read from BROWSER.
    expect(typeof login.page).toBe(engine === 'claude' ? 'function' : 'undefined')
    login.done()
    expect(readdirSync(dir).filter((name) => name.startsWith('harness-'))).toEqual([])
  })

  // The folder BROWSER writes into is made before the login starts: a start refused at once takes it away too (#5390).
  it.each<SignInEngine>(['claude', 'codex'])('a login of %s refused as it starts leaves no folder, as on Linux', (engine) => {
    refuseStart.next = true
    expect(() => startEngineLogin(engine, 'linux')).toThrow('refused')
    expect(readdirSync(dir).filter((name) => name.startsWith('harness-'))).toEqual([])
  })

  // All as the product starts and ends it, but for Codex's port.
  it.each([['claude', 'CLAUDE_CONFIG_DIR'], ['codex', 'CODEX_HOME']] as const)(
    "an account's login of %s runs with its folder as it was linked, and System default's stays as it was", async (engine, variable) => {
      const folder = join(dir, 'really'), home = join(dir, 'a link'), own = join(dir, 'own')
      for (const path of [folder, own]) mkdirSync(path)
      symlinkSync(folder, home)
      // Short of the first run's marks, which one recorded here would add.
      const text = '{"theme":"light"}\n'
      for (const path of [dir, own]) writeFileSync(join(path, '.claude.json'), text)
      vi.stubEnv(variable, own)
      const fake = readFileSync(join(dir, engine), 'utf8')
      writeExecutable(join(dir, engine), fake.replace('\n', `\nrequire('node:fs').writeFileSync(${q(dir)} + '/' + process.pid + '.home', String(process.env.${variable}))\n`))
      signIns = new EngineSignIns(undefined, undefined, undefined, undefined, undefined, undefined, [codexPort])
      const asks = (sent: Record<string, unknown> = {}) => signIns.read({ operationId: 'op1', account: 'a1', ...sent }, { engine, home })
      const pids = () => readdirSync(dir).filter((name) => name.endsWith('.home')).map((name) => Number(name.split('.')[0]))
      try {
        let answer = await asks({ start: true })
        expect(answer).toEqual({ ok: true, state: 'starting' })
        await soon(async () => {
          answer = await asks()
          expect(answer).toMatchObject({ state: 'page' })
        })
        expect(answer.opened).toBe(engine === 'codex' && process.platform === 'darwin' ? true : undefined)
        expect(pids().map((pid) => noted({ pid }, 'home'))).toEqual([home])
      } finally {
        // Each ends with 0 on its `go`: no handle of it is here.
        for (const pid of pids()) appendFileSync(join(dir, `${pid}.go`), '')
      }
      await soon(async () => expect(await asks()).toEqual({ ok: true, state: 'done' }))
      expect(readdirSync(folder)).toEqual(engine === 'claude' ? ['.claude.json'] : [])
      if (engine === 'claude') expect(JSON.parse(readFileSync(join(folder, '.claude.json'), 'utf8'))).toMatchObject({ hasCompletedOnboarding: true })
      expect([dir, own].map((path) => readFileSync(join(path, '.claude.json'), 'utf8'))).toEqual([text, text])
    })

  it.each<[SignInEngine, NodeJS.Platform, true | undefined]>([
    ['codex', 'darwin', true], ['codex', 'win32', true], ['codex', 'linux', undefined],
    ['claude', 'darwin', undefined], ['claude', 'win32', undefined], ['claude', 'linux', undefined],
  ])('a login of %s on %s opens its own page: %s', (engine, platform, opens) => {
    const login = startEngineLogin(engine, platform)
    logins.push(login)
    expect(login.opens).toBe(opens)
  })

  it('the first is ended at 60 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    const first = await begins('op1')
    await vi.advanceTimersByTimeAsync(10 * SECOND)
    const second = await begins('op2')
    await vi.advanceTimersByTimeAsync(49 * SECOND)
    bothRun(first, second)
    await vi.advanceTimersByTimeAsync(SECOND)
    await soon(() => expect(logins[0]!.child.signalCode).toBe('SIGKILL'))
    expect([alive(first.pid), existsSync(first.folder)]).toEqual([false, false])
    expect([alive(second.pid), existsSync(second.folder)]).toEqual([true, true])
  })

  // Thrown from a timer it would end this process, and the other sign-in with it (the tie). Root removes it all the same.
  it('the first is ended at 60 s, its folder one that cannot be removed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    const first = await begins('op1'), second = await begins('op2')
    const closed = new Promise((resolve) => { logins[0]!.child.once('close', resolve) })
    chmodSync(first.folder, 0o500)
    try {
      await vi.advanceTimersByTimeAsync(60 * SECOND)
      await closed
      expect([alive(first.pid), alive(second.pid), existsSync(second.folder)]).toEqual([false, true, true])
    } finally {
      if (existsSync(first.folder)) chmodSync(first.folder, 0o700)
    }
  })
})

// It stays tied: on a restart both end, and a renewal of either can be cut.
describe.skipIf(process.platform === 'win32')('two sign-ins of a service', () => {
  it('end with it', async () => {
    const scene = tiedScene()
    const fake = scene.program('claude')
    await scene.endsWithItsProcess(`
      import { existsSync } from 'node:fs'
      import { homedir } from 'node:os'
      import { resolveBinaryOnPath } from ${moduleOf('./binaryOnPath.ts')}
      import { engineExecutable, EngineSignIns } from ${moduleOf('./engineSignIn.ts')}
      // Before any start: what would be started is the fake.
      if (homedir() !== ${q(scene.dir)} || resolveBinaryOnPath(engineExecutable('claude')) !== ${q(fake)}) process.exit(1)
      const signIns = new EngineSignIns(undefined, undefined, undefined, () => {}, () => {})
      await signIns.read({ operationId: 'op1', engine: 'claude' })
      while (!existsSync(${q(scene.log)})) await new Promise((resolve) => { setTimeout(resolve, 20) })
      await signIns.read({ operationId: 'op2', engine: 'claude' })
    `, { env: { HOME: scene.dir, PATH: scene.dir }, count: 2 })
  }, 90_000)
})
