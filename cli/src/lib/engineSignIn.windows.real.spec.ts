/**
 * Codex and Claude Code signed in from the phone on real Windows: each login starts from npm's own `.cmd` shim as a launch
 * of it does, its script under node, and its page reaches the phone (#5390). engineSignIn.windows.spec.ts has what each
 * install starts, on any OS; engineSignIn.real.spec.ts has real logins on macOS and Linux. Each engine is a fake, a Node
 * script behind npm's shim in a throwaway home, but for one case: today's Claude Code from npm, whose login is ended once
 * its pages are read (#5460). Windows only; it runs on Windows CI
 * (scripts/ci-plan.py WINDOWS_SPECS).
 *   cd cli && npx vitest run src/lib/engineSignIn.windows.real.spec.ts
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeRoot } from '../testing/removeRoot.js'
import { EngineSignIns, loopbackRedirectOf, signInPage, startEngineLogin, type EngineLogin, type SignInEngine } from './engineSignIn.js'
import { processExists } from './processLiveness.js'
import { windowsProcessRows } from './windows/processTable.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

/** What npm's shim runs, beside it: Codex's, and Claude Code's. */
const SCRIPT = 'node_modules\\@openai\\codex\\bin\\codex.js'
const CLAUDE_SCRIPT = 'node_modules\\@anthropic-ai\\claude-code\\cli.js'
/** The node the shim's script runs under: the one on the search path. */
const NODE = join(dirname(process.execPath), 'node.exe')

/** Codex rust-v0.177.4's `codex login`: it prints its page on stderr (codex-rs/cli/src/login.rs:124-126), for Codex's own
 *  client. It listens on PORT, where Codex's listens on 1455 or 1457, which another login on this computer may hold: the
 *  sign-in is told that port is Codex's. It notes its page and the callback it was given, in files named by its pid, and
 *  ends with 0 once its own `go` is there, by itself after 60 s. Asked by a `grandchild` file, it first starts what a
 *  wrapper may start outside Node's kill-on-close job, which holds only Node's own child (docs/windows-rules.md): cmd.exe,
 *  in this process's job, whose ping is in none, and notes cmd.exe's pid. */
const FAKE = String.raw`
const { spawn } = require('node:child_process')
const { appendFileSync, existsSync } = require('node:fs')
const { createServer } = require('node:http')
const { join } = require('node:path')
const dir = DIR
const at = (name) => join(dir, process.pid + '.' + name)
setTimeout(() => process.exit(1), 60000)
if (existsSync(join(dir, 'grandchild'))) {
  const cmd = spawn(join(process.env.SystemRoot, 'System32', 'cmd.exe'), ['/d', '/c', 'ping -n 120 127.0.0.1'], { stdio: 'ignore', windowsHide: true })
  appendFileSync(at('cmd'), String(cmd.pid))
}
const server = createServer((request, response) => {
  appendFileSync(at('callback'), request.url + '\n')
  response.end()
})
server.listen(PORT, '127.0.0.1', () => {
  const port = server.address().port
  const page = 'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_EMoamEEZ73f0CkXaXp7hrann&redirect_uri='
    + encodeURIComponent('http://localhost:' + port + '/auth/callback') + '&state=' + process.pid + '&originator=codex_cli_rs'
  appendFileSync(at('printed'), page)
  process.stderr.write('Starting local login server on http://localhost:' + port + '.\nIf your browser did not open, navigate to this URL to '
    + 'authenticate:\n\n' + page + '\n\nOn a remote or headless machine? Use \x60codex login --device-auth\x60 instead.\n')
  setInterval(() => { if (existsSync(at('go'))) process.exit(0) }, 20)
})
`

/** `codex login --device-auth` as Codex 0.178.0 prints it: on stdout, its page, its note and a made-up code each in a colour of
 *  its own. It ends as the fake above does. */
const DEVICE_FAKE = String.raw`
const { existsSync } = require('node:fs')
const { join } = require('node:path')
const dir = DIR
setTimeout(() => process.exit(1), 60000)
process.stdout.write('Follow these steps to sign in with ChatGPT using device code authorization:\n\n'
  + '1. Open this link in your browser and sign in to your account\n   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\n\n'
  + '2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m\n   \x1b[94mABCD-12345\x1b[0m\n\n'
  + '\x1b[90mContinue only if you started this login in Codex. If a website or another person gave you this code, cancel.\x1b[0m\n')
setInterval(() => { if (existsSync(join(dir, process.pid + '.go'))) process.exit(0) }, 20)
`

/** `claude auth login --claudeai` on Windows as Claude Code 2.1.347 is online (#5460): it hands BROWSER its localhost page
 *  as its npm builds do on win32, one argument, the page in quotes of its own, run by execa's cross-spawn (cmd.exe, each
 *  part caret-escaped), and prints its opaque page for a browser elsewhere; it takes the code that page shows on its input.
 *  It notes its pages and the code, in files named by its pid, and ends with 0 once it has the code, by itself after 60 s. */
const CLAUDE_FAKE = String.raw`
const { spawnSync } = require('node:child_process')
const { appendFileSync } = require('node:fs')
const { join } = require('node:path')
const dir = DIR
const at = (name) => join(dir, process.pid + '.' + name)
setTimeout(() => process.exit(1), 60000)
const local = 'https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code'
  + '&redirect_uri=' + encodeURIComponent('http://localhost:57823/callback') + '&scope=user%3Aprofile&state=' + process.pid
appendFileSync(at('local'), local)
// cross-spawn's escaping for cmd.exe (lib/parse.js, lib/util/escape.js), of Claude Code's '"' + page + '"'.
const meta = /([()\][%!^"\x60<>&|;, *?])/g
const argument = ('"' + ('"' + local + '"').replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1') + '"').replace(meta, '^$1')
spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + process.env.BROWSER.replace(meta, '^$1') + ' ' + argument + '"'],
  { windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore' })
const page = 'https://claude.ai/oauth/authorize?z-' + 'aB3_-xYz9Q'.repeat(4) + 'k7M'
appendFileSync(at('printed'), page)
process.stdout.write("Opening browser to sign in...\nIf the browser didn't open, visit: " + page + '\nPaste code here if prompted > ')
let typed = ''
process.stdin.on('data', (chunk) => {
  typed += chunk
  if (!typed.includes('\n')) return
  appendFileSync(at('code'), typed)
  process.exit(0)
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

describe.runIf(process.platform === 'win32')('Codex and Claude Code signed in on real Windows', { timeout: 60_000 }, () => {
  let dir = ''
  /** Where the fake Codex listens: Codex's login server port, for these sign-ins. */
  let codexPort = 0
  let logins: EngineLogin[] = []
  /** What a fake started, by pid: ended after its test if it still runs. */
  let started: number[] = []
  const at = (...names: string[]): string => join(dir, ...names)
  const noted = (pid: number, name: string): string | null => {
    try { return readFileSync(at(`${pid}.${name}`), 'utf8') } catch { return null }
  }
  const soon = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: 20_000, interval: 20 })
  const running = ({ child }: EngineLogin): boolean => child.exitCode === null && child.signalCode === null

  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-sign-in-windows-')))
    codexPort = await freePort()
    // The home, where Harness installs Codex with npm (lib/engineInstall.ts): its sh script, which nothing on Windows runs,
    // its `.cmd` shim, and the script the shim runs.
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, dir)
    mkdirSync(dirname(at('.local', SCRIPT)), { recursive: true })
    writeFileSync(at('.local', 'codex'), '#!/bin/sh\nexit 9\n')
    writeFileSync(at('.local', 'codex.cmd'), readFileSync(join(import.meta.dirname, 'windows', 'fixtures', 'npm-codex.cmd'), 'utf8'))
    writeFileSync(at('.local', SCRIPT), FAKE.replace('DIR', () => JSON.stringify(dir)).replace('PORT', String(codexPort)))
    // Node's folder and System32 the search path, however its name is spelled.
    const path = [dirname(process.execPath), join(process.env.SystemRoot ?? '', 'System32')].join(';')
    for (const name of Object.keys(process.env)) if (name.toLowerCase() === 'path') vi.stubEnv(name, path)
    logins = []
    started = []
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    // By the handle of each, which ends none that has ended.
    for (const { child } of logins.filter(running)) child.kill()
    await soon(() => expect(logins.filter(running)).toEqual([]))
    for (const pid of started.filter(processExists)) { try { process.kill(pid) } catch { /* gone */ } }
    await removeRoot(dir)
  }, 30_000)

  it("Codex starts its login from npm's shim, its script under node, and gives the page it printed", async () => {
    const signIns = new EngineSignIns((engine) => {
      const login = startEngineLogin(engine)
      logins.push(login)
      return login
    }, undefined, undefined, () => {}, () => {}, undefined, [codexPort])
    const ask = (sent: Record<string, unknown> = {}) => signIns.read({ operationId: 'op1', engine: 'codex', ...sent })
    const answer = await soon(async () => {
      const answer = await ask()
      expect(answer).toMatchObject({ state: 'page' })
      return answer
    })
    const { child } = logins[0]!
    expect([child.spawnfile.toLowerCase(), ...child.spawnargs.slice(1)]).toEqual([NODE.toLowerCase(), at('.local', SCRIPT), 'login'])
    expect(answer).toEqual({ ok: true, state: 'page', url: noted(child.pid!, 'printed'), codeUrl: null })
    const redirect = loopbackRedirectOf(String(answer.url))!
    expect(await ask({ callback: `${redirect.href}?code=c` })).toEqual({ ok: true, state: 'checking' })
    expect(noted(child.pid!, 'callback')).toBe('/auth/callback?code=c\n')
    writeFileSync(at(`${child.pid}.go`), '')
    await soon(async () => expect(await ask()).toEqual({ ok: true, state: 'done' }))
    expect(logins).toHaveLength(1)
  })

  it("Claude Code starts its login from npm's shim, its script under node, gives the page it handed BROWSER beside the opaque one it printed, and takes its code",
    async () => {
      // Installed with npm for Harness (lib/engineInstall.ts), as Codex is above: npm's shim, its form for this package.
      mkdirSync(dirname(at('.local', CLAUDE_SCRIPT)), { recursive: true })
      writeFileSync(at('.local', 'claude.cmd'), readFileSync(at('.local', 'codex.cmd'), 'utf8').replace(SCRIPT, CLAUDE_SCRIPT))
      writeFileSync(at('.local', CLAUDE_SCRIPT), CLAUDE_FAKE.replace('DIR', () => JSON.stringify(dir)))
      const signIns = new EngineSignIns((engine) => {
        const login = startEngineLogin(engine)
        logins.push(login)
        return login
      }, undefined, undefined, () => {}, () => {})
      const ask = (sent: Record<string, unknown> = {}) => signIns.read({ operationId: 'op1', engine: 'claude', ...sent })
      const answer = await soon(async () => {
        const answer = await ask()
        expect(answer).toMatchObject({ state: 'page' })
        return answer
      })
      const { child } = logins[0]!
      expect([child.spawnfile.toLowerCase(), ...child.spawnargs.slice(1)])
        .toEqual([NODE.toLowerCase(), at('.local', CLAUDE_SCRIPT), 'auth', 'login', '--claudeai'])
      // BROWSER, a `.cmd` run by cmd.exe with the page caret-escaped, wrote its command line; the page in it passed (#5460).
      expect(answer).toEqual({ ok: true, state: 'page', url: noted(child.pid!, 'local'), codeUrl: noted(child.pid!, 'printed') })
      expect(await ask({ code: 'abc#def' })).toEqual({ ok: true, state: 'checking' })
      await soon(async () => expect(await ask()).toEqual({ ok: true, state: 'done' }))
      expect(noted(child.pid!, 'code')).toBe('abc#def\n')
      expect(logins).toHaveLength(1)
    })

  // Each under a folder named as a person may name one, which the shim's script is given whole.
  describe("into an account's folder", () => {
    /** [script], which first notes the folder [variable] names it. */
    const notesFolder = (script: string, variable: string): string =>
      `require('node:fs').writeFileSync(${JSON.stringify(dir)} + '\\\\' + process.pid + '.home', String(process.env.${variable}))\n${script}`
    const accountSignIns = (): EngineSignIns => new EngineSignIns((engine, at) => {
      const login = startEngineLogin(engine, undefined, at)
      logins.push(login)
      return login
    }, undefined, undefined, undefined, undefined, undefined, [codexPort])
    const asksFor = (signIns: EngineSignIns, engine: SignInEngine, home: string) => (sent: Record<string, unknown> = {}) =>
      signIns.read({ operationId: 'op1', account: 'a1', ...sent }, { engine, home })
    const page = (ask: () => Promise<Record<string, unknown>>) => soon(async () => {
      const answer = await ask()
      expect(answer).toMatchObject({ state: 'page' })
      return answer
    })

    it("Codex starts its login from npm's shim, and says that it opened the page itself", async () => {
      const home = at('work folder')
      mkdirSync(home)
      vi.stubEnv('CODEX_HOME', at('own'))
      writeFileSync(at('.local', SCRIPT), notesFolder(readFileSync(at('.local', SCRIPT), 'utf8'), 'CODEX_HOME'))
      const ask = asksFor(accountSignIns(), 'codex', home)
      expect(await ask({ start: true })).toEqual({ ok: true, state: 'starting' })
      const answer = await page(ask)
      const pid = logins[0]!.child.pid!
      expect(answer).toEqual({ ok: true, state: 'page', url: noted(pid, 'printed'), codeUrl: null, opened: true })
      expect(noted(pid, 'home')).toBe(home)
      writeFileSync(at(`${pid}.go`), '')
      await soon(async () => expect(await ask()).toEqual({ ok: true, state: 'done' }))
    })

    it("Codex starts its login by a one-time code from npm's shim, and gives its page and code", async () => {
      const home = at('work folder')
      mkdirSync(home)
      vi.stubEnv('CODEX_HOME', at('own'))
      writeFileSync(at('.local', SCRIPT), notesFolder(DEVICE_FAKE.replace('DIR', () => JSON.stringify(dir)), 'CODEX_HOME'))
      const ask = asksFor(accountSignIns(), 'codex', home)
      expect(await ask({ start: true, device: true })).toEqual({ ok: true, state: 'starting' })
      expect(await page(ask)).toEqual({ ok: true, state: 'page', url: 'https://auth.openai.com/codex/device', codeUrl: null, userCode: 'ABCD-12345' })
      const { child } = logins[0]!
      expect([child.spawnfile.toLowerCase(), ...child.spawnargs.slice(1)]).toEqual([NODE.toLowerCase(), at('.local', SCRIPT), 'login', '--device-auth'])
      expect(noted(child.pid!, 'home')).toBe(home)
      writeFileSync(at(`${child.pid}.go`), '')
      await soon(async () => expect(await ask()).toEqual({ ok: true, state: 'done' }))
    })

    it("Claude Code starts its login from npm's shim, and its first run is recorded there alone", async () => {
      const home = at('work folder'), own = at('own')
      for (const folder of [home, own]) mkdirSync(folder)
      vi.stubEnv('CLAUDE_CONFIG_DIR', own)
      mkdirSync(dirname(at('.local', CLAUDE_SCRIPT)), { recursive: true })
      writeFileSync(at('.local', 'claude.cmd'), readFileSync(at('.local', 'codex.cmd'), 'utf8').replace(SCRIPT, CLAUDE_SCRIPT))
      writeFileSync(at('.local', CLAUDE_SCRIPT), notesFolder(CLAUDE_FAKE.replace('DIR', () => JSON.stringify(dir)), 'CLAUDE_CONFIG_DIR'))
      const ask = asksFor(accountSignIns(), 'claude', home)
      expect(await ask({ start: true })).toEqual({ ok: true, state: 'starting' })
      expect(await page(ask)).not.toHaveProperty('opened')
      expect(noted(logins[0]!.child.pid!, 'home')).toBe(home)
      expect(await ask({ code: 'abc#def' })).toEqual({ ok: true, state: 'checking' })
      await soon(async () => expect(await ask()).toEqual({ ok: true, state: 'done' }))
      expect(JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'))).toMatchObject({ hasCompletedOnboarding: true })
      expect([existsSync(join(own, '.claude.json')), existsSync(at('.claude.json'))]).toEqual([false, false])
    })
  })

  // #5460: today's Claude Code itself, taken as the weekly guard takes it (#5454): its own Windows package from npm, with
  // no install script (the main package's only places this same claude.exe), on the search path where Harness finds it
  // on Windows. Its login runs in this throwaway home and is ended once its pages are read. They reach the phone only
  // through the daemon's check, so a Claude Code that stops handing BROWSER its page, or hands it one the pins refuse,
  // fails here. Needs npm's registry, as Windows CI has; prints the pages' shapes, never a value.
  it("today's Claude Code from npm hands BROWSER a page that passes the pins, beside the page it prints", async () => {
    const name = `@anthropic-ai/claude-code-win32-${process.arch}`
    const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    execFileSync(process.execPath, [npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock',
      '--prefix', at('engines'), `${name}@latest`], { encoding: 'utf8', timeout: 240_000, windowsHide: true })
    const folder = at('engines', 'node_modules', ...name.split('/'))
    const { version } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { version: string }
    expect(existsSync(join(folder, 'claude.exe'))).toBe(true)
    // Its folder first, then Node's, System32 and Git's, as on a computer it runs on.
    const git = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'cmd')
    const path = [folder, dirname(process.execPath), join(process.env.SystemRoot ?? '', 'System32'), ...existsSync(git) ? [git] : []]
    for (const key of Object.keys(process.env)) if (key.toLowerCase() === 'path') vi.stubEnv(key, path.join(';'))
    const said: string[] = []
    const signIns = new EngineSignIns((engine) => {
      const login = startEngineLogin(engine)
      logins.push(login)
      return login
    }, undefined, undefined, () => {}, () => {}, (line) => { said.push(line) })
    const ask = () => signIns.read({ operationId: 'op1', engine: 'claude' })
    const answer = await vi.waitFor(async () => {
      const answer = await ask()
      expect(answer.state).not.toBe('starting')
      return answer
    }, { timeout: 60_000, interval: 100 })
    const shape = (page: unknown): string => {
      const url = new URL(String(page))
      return `${url.host}${url.pathname} ${[...url.searchParams.keys()].map((key) => key.startsWith('z-') ? 'z-…' : key).join(',')}`
    }
    console.log(`[#5460] Claude Code ${version}, Windows ${process.arch}: ${answer.state === 'page'
      ? `BROWSER ${shape(answer.url)}; printed ${shape(answer.codeUrl)}` : said.join(' | ')}`)
    expect(answer, said.join(' | ')).toMatchObject({ ok: true, state: 'page' })
    // A failure names the refusal alone, never the page, whose query this run's CI log would keep.
    expect(signInPage('claude', String(answer.url), 'browser')).not.toHaveProperty('refused')
    expect(loopbackRedirectOf(String(answer.url))).not.toBeNull()
    expect(typeof answer.codeUrl).toBe('string')
  }, 300_000)

  // Ending node.exe alone, cmd.exe ends with its job and ping runs on. The tree is read from the host's table, as a
  // launch's is (`harness-pty ps`): Windows CI builds it (HARNESS_PTY_BIN).
  it.skipIf(!process.env.HARNESS_PTY_BIN)('a sign-in that is ended ends what its engine started', async () => {
    writeFileSync(at('grandchild'), '')
    const signIns = new EngineSignIns((engine) => {
      const login = startEngineLogin(engine)
      logins.push(login)
      return login
    }, undefined, undefined, () => {}, () => {}, undefined, [codexPort])
    await soon(async () => expect(await signIns.read({ operationId: 'op1', engine: 'codex' })).toMatchObject({ state: 'page' }))
    const { child } = logins[0]!
    const cmd = Number(noted(child.pid!, 'cmd'))
    started.push(cmd)
    const ping = await soon(async () => {
      const pid = (await windowsProcessRows(null))?.find((row) => row.parentPid === cmd && /ping\.exe$/i.test(row.executable))?.pid
      expect(pid).toBeDefined()
      return pid!
    })
    started.push(ping)
    // Claude Code's sign-in under a new id ends Codex's at once.
    await signIns.read({ operationId: 'op2', engine: 'claude' })
    await soon(() => expect([child.pid!, cmd, ping].filter(processExists)).toEqual([]))
  })
})
