/**
 * Two sign-ins of Claude Code at once, on real processes: each with a page, a port and a folder of its own. The real one is
 * never run: a fake is a Node script in a throwaway folder, that folder the whole search path and the home, which notes what
 * it is given and ends by itself. engineSignIn.spec.ts has the rest, on the clock.
 */
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive } from '../testing/spawnedRuns.js'
import { tiedScene } from '../testing/tiedStandIn.js'
import { resolveBinaryOnPath } from './binaryOnPath.js'
import { engineExecutable, EngineSignIns, loopbackRedirectOf, startEngineLogin, type EngineLogin } from './engineSignIn.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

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
const pageTo = (redirect) => 'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=' + encodeURIComponent(redirect) + '&state=' + process.pid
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

// Windows ends one through `child.kill` as anywhere, and starts one as it did.
describe.skipIf(process.platform === 'win32')('a sign-in beside another, on real processes', () => {
  interface Login { id: string; pid: number; folder: string; redirect: URL }
  let dir = ''
  let logins: EngineLogin[] = []
  let signIns: EngineSignIns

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

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-sign-in-')))
    for (const name of ['HOME', 'PATH', 'TMPDIR']) vi.stubEnv(name, dir)
    writeExecutable(join(dir, 'claude'), `#!${process.execPath}\n${FAKE.replace(/\bDIR\b/g, q(dir))}`)
    // Before any start: what would be started is the fake.
    expect(homedir()).toBe(dir)
    expect(resolveBinaryOnPath(engineExecutable('claude'))).toBe(join(dir, 'claude'))
    logins = []
    signIns = new EngineSignIns((engine) => {
      const login = startEngineLogin(engine)
      logins.push(login)
      return login
    }, undefined, undefined, () => {}, () => {})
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
