import { type ChildProcess, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveBinaryOnPath } from '../lib/binaryOnPath.js'
import { readCodexRateLimits } from '../lib/codexRateLimits.js'
import { engineExecutable, EngineSignIns, loopbackRedirectOf, printedPage, printedPageIn, signInPage, startEngineLogin, type EngineLogin, type SignInEngine } from '../lib/engineSignIn.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

// The end-to-end harness is outside tsconfig's rootDir (src), so it is loaded untyped, as fakeEngineUntil.spec.ts
// loads it.
const { fakeEngineShim } = await import('../../e2e/harness/daemon.js' as string) as {
  fakeEngineShim: (name: 'claude' | 'codex', config: Record<string, unknown>) => string
}

const FIRST = 'first@example.invalid'
const SECOND = 'second@example.invalid'
const THIRD = 'third@example.invalid'
const SCREEN = 'This session belongs to another account'
const SKIP = { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' }
const WAIT = { timeout: 20_000, interval: 20 }

let root = ''
let engines: ChildProcess[] = []

beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'fake-accounts-'))) })

afterEach(() => {
  // Each in its own process group: the npm Codex wrapper's engine child goes with it.
  for (const engine of engines) try { if (engine.pid) process.kill(-engine.pid, 'SIGKILL') } catch { /* already gone */ }
  engines = []
  rmSync(root, { recursive: true, force: true })
})

/** A made-up home in the test's root, with [account] signed in there. */
function home(name: string, account?: string): string {
  const dir = join(root, name)
  mkdirSync(dir)
  if (account) writeFileSync(join(dir, 'fake-account.json'), JSON.stringify({ email: account }))
  return dir
}

interface Started {
  pid: number
  output(): string
  type(keys: string): void
  /** Until it is up: the id of its conversation. */
  session(): Promise<string>
  /** Until it drew the account screen. */
  asked(): Promise<void>
  /** Until it ended: its exit code. */
  ended(): Promise<number | null>
}

/** The fake engine's executable, its wrapper's config with [config] added. */
function install(name: 'claude' | 'codex', config: Record<string, unknown> = {}): string {
  const bin = join(root, 'bin', name)
  mkdirSync(dirname(bin), { recursive: true })
  writeFileSync(bin, fakeEngineShim(name, {
    port: 1, dataDir: join(root, 'data'), claudeProjectsDir: join(root, '.claude', 'projects'), codexHome: join(root, '.codex'), root,
    hookLog: join(root, 'hooks.log'), ...config,
  }), { mode: 0o755 })
  return bin
}

/** The fake engine run directly in [dir] as its home, with nothing else of this machine's. */
function start(name: 'claude' | 'codex', dir: string, args: string[] = [], env: Record<string, string> = {}, config: Record<string, unknown> = {}): Started {
  const engine = spawn(install(name, config), args, {
    cwd: root, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: root, [name === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: dir, ...env },
  })
  engines.push(engine)
  let output = ''
  let code: number | null | undefined
  engine.stdout!.on('data', (chunk: Buffer) => { output += chunk.toString() })
  engine.stderr!.on('data', (chunk: Buffer) => { output += chunk.toString() })
  engine.on('close', (exit) => { code = exit })
  return {
    pid: engine.pid!,
    output: () => output,
    type: (keys) => { engine.stdin!.write(keys) },
    session: () => vi.waitFor(() => {
      const id = /^ {2}session (\S+)/m.exec(output)?.[1]
      if (!id) throw new Error(`no session yet: ${output}`)
      return id
    }, WAIT),
    asked: () => vi.waitFor(() => { expect(output).toContain('enter to confirm · esc to exit') }, WAIT),
    ended: () => vi.waitFor(() => {
      if (code === undefined) throw new Error(`still running: ${output}`)
      return code
    }, WAIT),
  }
}

const conversations = (dir: string): string => join(dir, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'))
const transcript = (dir: string, id: string): string => join(conversations(dir), `${id}.jsonl`)
/** The accounts a conversation's transcript names as its owner. */
const owners = (dir: string, id: string): unknown[] => readFileSync(transcript(dir, id), 'utf8').split('\n').filter(Boolean)
  .map((line) => JSON.parse(line) as Record<string, unknown>).filter((record) => record.type === 'fake-owner').map((record) => record.account)
/** A conversation's file copied from one home to another, as a move does. */
function carry(from: string, to: string, id: string): void {
  mkdirSync(conversations(to), { recursive: true })
  copyFileSync(transcript(from, id), transcript(to, id))
}

/** A conversation begun under the first account, and its copy in a home where the second is signed in. */
async function moved(): Promise<{ a: string; b: string; id: string }> {
  const a = home('a', FIRST)
  const b = home('b', SECOND)
  const id = await start('claude', a).session()
  carry(a, b, id)
  return { a, b, id }
}

describe('the fake Claude Code\'s `fake-account.json`', () => {
  it('names who is signed in as the owner of a conversation begun there', async () => {
    const a = home('a', FIRST)
    const id = await start('claude', a).session()
    expect(owners(a, id)).toEqual([FIRST])
  }, 30_000)

  it('asks nothing when its own account resumes a conversation', async () => {
    const a = home('a', FIRST)
    const id = await start('claude', a).session()
    const again = start('claude', a, ['--resume', id])
    expect(await again.session()).toBe(id)
    expect(again.output()).not.toContain(SCREEN)
    expect(owners(a, id)).toEqual([FIRST])
  }, 30_000)

  it.each([['Enter on its first row', '\r'], ['Esc', '\x1b']])('draws the account screen at a resume under another account, and ends on %s', async (_, key) => {
    const { b, id } = await moved()
    const resumed = start('claude', b, ['--resume', id])
    await resumed.asked()
    expect(resumed.output()).toContain(SCREEN)
    expect(resumed.output()).toContain(`Started as ${FIRST}`)
    expect(resumed.output()).toContain(`Logged in as ${SECOND}`)
    resumed.type(key)
    expect(await resumed.ended()).toBe(0)
    // It asked before the conversation was opened.
    expect(resumed.output()).not.toContain(`session ${id}`)
    expect(owners(b, id)).toEqual([FIRST])
  }, 30_000)

  it('skips the screen with CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1, and the owner stays the first account', async () => {
    const { b, id } = await moved()
    const resumed = start('claude', b, ['--resume', id], SKIP)
    expect(await resumed.session()).toBe(id)
    expect(resumed.output()).not.toContain(SCREEN)
    expect(owners(b, id)).toEqual([FIRST])
    // So the next resume without it asks.
    await start('claude', b, ['--resume', id]).asked()
  }, 40_000)

  it('names the first account in a fork, and in a fork of that fork', async () => {
    const { b, id } = await moved()
    const fork = await start('claude', b, ['--resume', id, '--fork-session'], SKIP).session()
    expect(fork).not.toBe(id)
    expect(owners(b, fork)).toEqual([FIRST])
    const second = await start('claude', b, ['--resume', fork, '--fork-session'], SKIP).session()
    expect(owners(b, second)).toEqual([FIRST])
    // A fork of it without the setting asks, as a resume does.
    await start('claude', b, ['--resume', fork, '--fork-session']).asked()
  }, 60_000)

  it('names who is signed in as the owner of a `!clear`\'s conversation', async () => {
    const { b, id } = await moved()
    const resumed = start('claude', b, ['--resume', id], SKIP)
    await resumed.session()
    resumed.type('!clear\r')
    const cleared = await vi.waitFor(() => {
      const found = readdirSync(conversations(b)).map((file) => file.replace(/\.jsonl$/, '')).find((name) => name !== id)
      if (!found || !owners(b, found).length) throw new Error('no new conversation yet')
      return found
    }, WAIT)
    expect(owners(b, cleared)).toEqual([SECOND])
  }, 30_000)

  it('reads who is signed in at each start', async () => {
    const a = home('a', FIRST)
    const id = await start('claude', a).session()
    writeFileSync(join(a, 'fake-account.json'), JSON.stringify({ email: THIRD }))
    const resumed = start('claude', a, ['--resume', id])
    await resumed.asked()
    expect(resumed.output()).toContain(`Logged in as ${THIRD}`)
  }, 30_000)
})

describe.each(['claude', 'codex'] as const)('the fake %s\'s `refuse-resume`', (name) => {
  const resume = (id: string): string[] => name === 'claude' ? ['--resume', id] : ['resume', id]

  it('ends a resume at once, and starts a new conversation as ever', async () => {
    const dir = home('a')
    const id = await start(name, dir).session()
    writeFileSync(join(dir, 'refuse-resume'), '')
    const refused = start(name, dir, resume(id))
    expect(await refused.ended()).toBe(1)
    expect(refused.output()).toContain(`cannot resume ${id}`)
    expect(refused.output()).not.toContain(`session ${id}`)
    expect(await start(name, dir).session()).not.toBe(id)
  }, 40_000)
})

describe.each(['claude', 'codex'] as const)('the fake %s\'s `!resume`', (name) => {
  const file = (dir: string, id: string): string => name === 'claude' ? transcript(dir, id)
    : join(dir, 'sessions', '2026', '10', '03', `rollout-2026-10-03T00-00-00-${id}.jsonl`)

  it('leaves its conversation for another of its home, and writes on in that one', async () => {
    const dir = home('a')
    const first = await start(name, dir).session()
    const engine = start(name, dir)
    const second = await engine.session()
    const left = readFileSync(file(dir, second), 'utf8')
    engine.type(`!resume ${first}\r`)
    await vi.waitFor(() => { expect(engine.output()).toContain(`(resumed ${first})`) }, WAIT)
    engine.type('after the resume\r')
    await vi.waitFor(() => { expect(readFileSync(file(dir, first), 'utf8')).toContain('after the resume') }, WAIT)
    expect(readFileSync(file(dir, second), 'utf8')).toBe(left)
  }, 30_000)

  it('stays in its conversation when its home has no other by that id', async () => {
    const dir = home('a')
    const engine = start(name, dir)
    const id = await engine.session()
    const unknown = '00000000-0000-4000-8000-000000000000'
    engine.type(`!resume ${unknown}\r`)
    await vi.waitFor(() => { expect(engine.output()).toContain(`(no conversation ${unknown})`) }, WAIT)
    expect(existsSync(file(dir, unknown))).toBe(false)
    engine.type('still here\r')
    await vi.waitFor(() => { expect(readFileSync(file(dir, id), 'utf8')).toContain('still here') }, WAIT)
  }, 30_000)
})

describe('the fake Codex in a home named through a link', () => {
  it('names its rollout by the home\'s real path, as Codex does', async () => {
    const dir = home('a')
    const link = join(root, 'link')
    symlinkSync(dir, link)
    const note = join(root, 'announced')
    writeFileSync(join(dir, 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `cat > '${note}.tmp' && mv '${note}.tmp' '${note}'` }] }] } }))
    const id = await start('codex', link).session()
    const said = await vi.waitFor(() => JSON.parse(readFileSync(note, 'utf8')) as Record<string, unknown>, WAIT)
    expect(said.session_id).toBe(id)
    expect(String(said.transcript_path).startsWith(`${dir}/`)).toBe(true)
  }, 30_000)
})

describe.each(['claude', 'codex'] as const)('the fake %s in a home with neither file', (name) => {
  it('names no owner, asks nothing and resumes', async () => {
    const dir = home('a')
    const id = await start(name, dir).session()
    const resumed = start(name, dir, name === 'claude' ? ['--resume', id] : ['resume', id])
    expect(await resumed.session()).toBe(id)
    expect(resumed.output()).not.toContain(SCREEN)
    if (name === 'claude') expect(readFileSync(transcript(dir, id), 'utf8')).toBe('')
  }, 30_000)
})

/** Who is signed in to a home, its `fake-account.json`; null when nobody is. */
const signedIn = (dir: string): unknown => {
  try { return JSON.parse(readFileSync(join(dir, 'fake-account.json'), 'utf8')) } catch { return null }
}
/** Who the next sign-in in a home signs in. */
const nextIs = (dir: string, email: string): void => writeFileSync(join(dir, 'fake-next-account.json'), JSON.stringify({ email }))

// `accounts` in the wrapper's config: a home with no `fake-account.json` is signed out, and the logins and logouts work.
describe('the fake engines\' sign-ins, with `accounts` in their config', () => {
  const ACCOUNTS = { accounts: {} }
  /** An account's command, run in [dir]. */
  const run = (name: 'claude' | 'codex', dir: string, args: string[], accounts: Record<string, unknown> = {}, env: Record<string, string> = {}): Started =>
    start(name, dir, args, env, { accounts })
  const STATUS = { claude: ['auth', 'status', '--json'], codex: ['login', 'status'] }
  const LOGOUT = { claude: ['auth', 'logout'], codex: ['logout'] }
  /** What the engine itself says of [dir]: its exit code, and its words. */
  const status = async (name: 'claude' | 'codex', dir: string): Promise<[number | null, string]> => {
    const asked = run(name, dir, STATUS[name])
    return [await asked.ended(), asked.output()]
  }
  /** A port of 127.0.0.1 that is held, until its server closes. */
  const held = async (port = 0): Promise<Server | null> => {
    const server = createServer()
    return new Promise((resolve) => { server.once('error', () => resolve(null)).listen(port, '127.0.0.1', () => resolve(server)) })
  }
  const portOf = (server: Server): number => (server.address() as { port: number }).port
  const get = async (url: string): Promise<{ status: number; location: string | null }> => {
    // As the product hands a redirect over: to 127.0.0.1, whatever the page calls it.
    const at = new URL(url)
    at.hostname = '127.0.0.1'
    const response = await fetch(at, { redirect: 'manual' })
    return { status: response.status, location: response.headers.get('location') }
  }
  /** The redirect a browser makes once the person signed in on [page]. */
  const redirectOf = (page: string, code = 'fake-code', state = new URL(page).searchParams.get('state')!): string =>
    `${loopbackRedirectOf(page)!.href}?code=${code}&state=${state}`

  afterEach(() => {
    vi.unstubAllEnvs()
    // None is a launch: the tests that read launch-argv see agents only, and no hook runs.
    expect([existsSync(join(root, 'launch-argv')), existsSync(join(root, 'hooks.log'))]).toEqual([false, false])
  })

  describe('who is signed in', () => {
    it('Claude Code says the account, its organization twice and its plan, in its own names', async () => {
      const dir = home('a')
      writeFileSync(join(dir, 'fake-account.json'), JSON.stringify({ email: FIRST, orgId: 'org-1', orgName: 'Org 1', subscriptionType: 'max' }))
      const [code, said] = await status('claude', dir)
      expect(code).toBe(0)
      expect(JSON.parse(said)).toEqual({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty',
        email: FIRST, orgId: 'org-1', orgName: 'Org 1', subscriptionType: 'max', storedLoginOrganizationUuid: 'org-1' })
    }, 30_000)

    it('Claude Code says what the file says in place of what it would: another login, another stored organization', async () => {
      const dir = home('a')
      writeFileSync(join(dir, 'fake-account.json'), JSON.stringify({ email: FIRST, orgId: 'org-1', storedLoginOrganizationUuid: 'org-2', authMethod: 'api_key' }))
      expect(JSON.parse((await status('claude', dir))[1])).toEqual({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty',
        email: FIRST, orgId: 'org-1', storedLoginOrganizationUuid: 'org-2' })
    }, 30_000)

    it('a home with no account is signed out', async () => {
      const [code, said] = await status('claude', home('a'))
      expect([code, JSON.parse(said)]).toEqual([1, { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }])
      expect(await status('codex', home('b'))).toEqual([1, 'Not logged in\n'])
      expect(await status('codex', home('c', FIRST))).toEqual([0, 'Logged in using ChatGPT\n'])
    }, 30_000)

    it('Codex\'s app-server gives the account and its limits, and asks for a login where there is none', async () => {
      const dir = home('a'), bare = home('b', FIRST), out = home('c')
      const primary = { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_762_500_000 }
      const secondary = { usedPercent: 7, windowDurationMins: 10_080, resetsAt: 1_763_000_000 }
      writeFileSync(join(dir, 'fake-account.json'), JSON.stringify({ email: FIRST, accountId: 'acct-1', rateLimits: { primary, secondary } }))
      // Read as the product reads it, the home the only one of this process's it is given.
      vi.stubEnv('HOME', root)
      const read = (codexHome: string) => readCodexRateLimits({ codexHome, codexPath: install('codex', ACCOUNTS) })
      expect(await read(dir)).toEqual({ ok: true, at: expect.any(Number), account: `${FIRST}:acct-1`, primary, secondary })
      expect(await read(bare)).toEqual({ ok: true, at: expect.any(Number), account: null, primary: null, secondary: null })
      expect(await read(out)).toEqual({ ok: false, reason: 'signedOut' })
    }, 30_000)
  })

  describe.each(['claude', 'codex'] as const)('%s\'s logout', (name) => {
    it('signs the home out, and no other', async () => {
      const dir = home('a', FIRST), other = home('b', SECOND)
      expect(await run(name, dir, LOGOUT[name]).ended()).toBe(0)
      expect([signedIn(dir), signedIn(other)]).toEqual([null, { email: SECOND }])
      expect((await status(name, dir))[0]).toBe(1)
      // Signed out already, it has nothing to do.
      expect(await run(name, dir, LOGOUT[name]).ended()).toBe(0)
    }, 40_000)

    it.each([
      ['fail', 1, { email: FIRST }], ['kept', 0, { email: FIRST }], ['removed', 1, null],
    ])('as `fake-logout` says, %s: exit %i', async (how, code, left) => {
      const dir = home('a', FIRST)
      writeFileSync(join(dir, 'fake-logout'), `${how}\n`)
      expect(await run(name, dir, LOGOUT[name]).ended()).toBe(code)
      expect(signedIn(dir)).toEqual(left)
    }, 30_000)

    it('hangs, still signed in, and ends by itself', async () => {
      const dir = home('a', FIRST)
      writeFileSync(join(dir, 'fake-logout'), 'hang')
      const asked = performance.now()
      expect(await run(name, dir, LOGOUT[name], { endsAfterMs: 1_500 }).ended()).toBe(1)
      expect(performance.now() - asked).toBeGreaterThan(1_500)
      expect(signedIn(dir)).toEqual({ email: FIRST })
    }, 30_000)

    // Signed out by a wrapper that does not say so, the home would read as signed in again.
    it('without `accounts`, is refused where there is an account', async () => {
      const dir = home('a', FIRST)
      const refused = start(name, dir, LOGOUT[name])
      expect(await refused.ended()).not.toBe(0)
      expect(refused.output()).toContain('no `accounts`')
      expect(signedIn(dir)).toEqual({ email: FIRST })
    }, 30_000)
  })

  describe('`claude auth login --claudeai`', () => {
    const LOGIN = ['auth', 'login', '--claudeai']
    /** One under way in [dir]: the page it handed BROWSER, and the one it printed. */
    const login = async (dir: string, accounts: Record<string, unknown> = {}) => {
      const handed = join(root, 'handed'), browser = join(root, 'browser')
      rmSync(handed, { force: true })
      writeFileSync(browser, `#!/bin/sh\nprintf '%s' "$1" > '${handed}.tmp' && mv '${handed}.tmp' '${handed}'\n`, { mode: 0o755 })
      const engine = run('claude', dir, LOGIN, accounts, { BROWSER: browser })
      const page = await vi.waitFor(() => readFileSync(handed, 'utf8'), WAIT)
      const printed = await vi.waitFor(() => {
        const found = printedPageIn('claude', engine.output())
        if (!found) throw new Error(`no page yet: ${engine.output()}`)
        return found
      }, WAIT)
      return { engine, page, printed }
    }

    it('prints the opaque page, hands BROWSER the `localhost` one, and takes its redirect', async () => {
      const dir = home('a', FIRST)
      nextIs(dir, SECOND)
      const { engine, page, printed } = await login(dir)
      expect(printedPage('claude', printed)).toEqual({ page: printed, opaque: true })
      expect(signInPage('claude', page, 'browser')).toEqual({ page })
      // The login there is is kept until the new one is taken.
      expect(signedIn(dir)).toEqual({ email: FIRST })
      expect((await get(redirectOf(page))).status).toBe(200)
      expect(await engine.ended()).toBe(0)
      expect(signedIn(dir)).toEqual({ email: SECOND })
      expect((await status('claude', dir))[0]).toBe(0)
    }, 30_000)

    it('takes the code on its input', async () => {
      const dir = home('a')
      nextIs(dir, FIRST)
      const { engine, page } = await login(dir)
      engine.type(`fake-code#${new URL(page).searchParams.get('state')}\n`)
      expect(await engine.ended()).toBe(0)
      expect(signedIn(dir)).toEqual({ email: FIRST })
    }, 30_000)

    it.each(['another code', 'another login\'s code', 'a redirect with another state', 'a redirect with another code'])('%s ends it with 1, the home as it was', async (what) => {
      const dir = home('a', FIRST)
      nextIs(dir, SECOND)
      const { engine, page } = await login(dir)
      if (what === 'another code') engine.type(`other#${new URL(page).searchParams.get('state')}\n`)
      else if (what === 'another login\'s code') engine.type('fake-code#other\n')
      else expect((await get(what.endsWith('state') ? redirectOf(page, 'fake-code', 'other') : redirectOf(page, 'other'))).status).toBe(400)
      expect(await engine.ended()).toBe(1)
      expect(signedIn(dir)).toEqual({ email: FIRST })
    }, 30_000)

    it('answers another page without ending', async () => {
      const dir = home('a')
      nextIs(dir, FIRST)
      const { engine, page } = await login(dir)
      expect((await get(new URL('/favicon.ico', loopbackRedirectOf(page)!).href)).status).toBe(404)
      expect((await get(redirectOf(page))).status).toBe(200)
      expect(await engine.ended()).toBe(0)
    }, 30_000)

    it('ends by itself, with 1', async () => {
      const dir = home('a')
      const { engine } = await login(dir, { endsAfterMs: 1_500 })
      expect(await engine.ended()).toBe(1)
      expect(signedIn(dir)).toBeNull()
    }, 30_000)

    it('with no `fake-next-account.json`, says so and signs nobody in', async () => {
      const dir = home('a')
      const { engine, page } = await login(dir)
      engine.type(`fake-code#${new URL(page).searchParams.get('state')}\n`)
      expect(await engine.ended()).not.toBe(0)
      expect(engine.output()).toContain('no fake-next-account.json')
      expect(signedIn(dir)).toBeNull()
    }, 30_000)
  })

  describe('`codex login`', () => {
    /** One under way in [dir], on any free port, and its page. */
    const login = async (dir: string, accounts: Record<string, unknown> = { ports: [0] }) => {
      const engine = run('codex', dir, ['login'], accounts)
      const page = await vi.waitFor(() => {
        const found = printedPageIn('codex', engine.output())
        if (!found) throw new Error(`no page yet: ${engine.output()}`)
        return found
      }, WAIT)
      return { engine, page, port: Number(loopbackRedirectOf(page)!.port) }
    }

    it('signs the home out before its page, takes the redirect, and ends once its own page is opened', async () => {
      const dir = home('a', FIRST)
      nextIs(dir, SECOND)
      const { engine, page, port } = await login(dir)
      expect(signInPage('codex', page, 'printed', [port])).toEqual({ page })
      expect(signedIn(dir)).toBeNull()
      expect((await status('codex', dir))[0]).toBe(1)
      const taken = await get(redirectOf(page))
      expect([taken.status, taken.location]).toEqual([302, `http://localhost:${port}/success`])
      expect((await get(taken.location!)).status).toBe(200)
      expect(await engine.ended()).toBe(0)
      expect(engine.output()).toContain('Successfully logged in')
      expect(signedIn(dir)).toEqual({ email: SECOND })
    }, 30_000)

    it('refuses a redirect with another state and waits on, and ends with 1 on another code', async () => {
      const dir = home('a', FIRST)
      nextIs(dir, SECOND)
      const { engine, page } = await login(dir)
      expect((await get(redirectOf(page, 'fake-code', 'other'))).status).toBe(400)
      expect((await get(redirectOf(page, 'other'))).status).toBe(400)
      expect(await engine.ended()).toBe(1)
      // Signed out as it started, and so it stays.
      expect(signedIn(dir)).toBeNull()
    }, 30_000)

    it('goes to its second port when the first is taken, and ends with 1 when both are', async () => {
      const dir = home('a', FIRST)
      const first = (await held())!, second = (await held())!
      try {
        const { port } = await login(dir, { ports: [portOf(first), 0] })
        expect(port).not.toBe(portOf(first))
        const refused = run('codex', dir, ['login'], { ports: [portOf(first), portOf(second)] })
        expect(await refused.ended()).toBe(1)
        expect(refused.output()).toContain('is already in use')
      } finally {
        first.close()
        second.close()
      }
    }, 30_000)

    it('ends by itself, with 1', async () => {
      const { engine } = await login(home('a'), { ports: [0], endsAfterMs: 1_500 })
      expect(await engine.ended()).toBe(1)
    }, 30_000)

    // npm's wrapper alone is ended, by the product as by a test: its child would hold the port for the next one.
    it('lets its port go once its wrapper is ended', async () => {
      const { engine, port } = await login(home('a'))
      process.kill(engine.pid, 'SIGKILL')
      await vi.waitFor(async () => {
        const free = await held(port)
        expect(free).not.toBeNull()
        free!.close()
      }, WAIT)
    }, 30_000)
  })

  describe('`codex login --device-auth`', () => {
    const DEVICE = ['login', '--device-auth']
    /** What it printed, read as #5661's one-time code is: its colour codes out, each leaving a line break. */
    const shown = (output: string): { page?: string; code?: string } => {
      const text = stripVTControlCharacters(output.replace(/\x1b/g, '\n$&'))
      return { page: /Open this link[^\n]*\s+(\S+)/.exec(text)?.[1], code: /one-time code[\s\S]*?\n\s*([A-Z0-9]{4}-[A-Z0-9]{5})\s*\n/.exec(text)?.[1] }
    }

    it('signs the home out, prints the page and a code in colour, and ends once it is approved', async () => {
      const dir = home('a', FIRST)
      nextIs(dir, SECOND)
      const engine = run('codex', dir, DEVICE)
      await vi.waitFor(() => { expect(shown(engine.output()).code).toBeDefined() }, WAIT)
      const { page, code } = shown(engine.output())
      expect(page).toBe('https://auth.openai.com/codex/device')
      expect(engine.output()).toContain(`\x1b[94m${page}\x1b[0m`)
      expect(engine.output()).toContain(`\x1b[94m${code}\x1b[0m`)
      expect(signedIn(dir)).toBeNull()
      writeFileSync(join(dir, 'fake-approved'), '')
      expect(await engine.ended()).toBe(0)
      expect(signedIn(dir)).toEqual({ email: SECOND })
      // One approval is for one code.
      expect(existsSync(join(dir, 'fake-approved'))).toBe(false)
    }, 30_000)

    it('ends by itself, with 1, the home signed out', async () => {
      const dir = home('a', FIRST)
      expect(await run('codex', dir, DEVICE, { endsAfterMs: 1_500 }).ended()).toBe(1)
      expect(signedIn(dir)).toBeNull()
    }, 30_000)
  })

  // The whole way of `engine_sign_in`: the login started as the product starts it, its pages through the product's checks.
  describe('as the product signs in', () => {
    let logins: EngineLogin[] = []
    const signIns = (): EngineSignIns => new EngineSignIns((engine) => {
      const login = startEngineLogin(engine)
      logins.push(login)
      return login
    }, undefined, undefined, () => {}, () => {}, () => {})
    const prepared = (engine: SignInEngine): string => {
      const dir = home('a')
      nextIs(dir, FIRST)
      install(engine, ACCOUNTS)
      vi.stubEnv('HOME', root)
      vi.stubEnv('TMPDIR', root)
      vi.stubEnv('PATH', join(root, 'bin'))
      vi.stubEnv(engine === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME', dir)
      // Before any start: what would be started is the fake.
      expect(homedir()).toBe(root)
      expect(resolveBinaryOnPath(engineExecutable(engine))).toBe(join(root, 'bin', engine))
      return dir
    }
    const until = (state: string, ask: () => Promise<Record<string, unknown>>) => vi.waitFor(async () => {
      const answer = await ask()
      expect(answer).toMatchObject({ state })
      return answer
    }, WAIT)

    afterEach(() => {
      for (const { child, done } of logins) { child.kill('SIGKILL'); done() }
      logins = []
    })

    it.each(['callback', 'code'] as const)('Claude Code, by its %s', async (by) => {
      const dir = prepared('claude'), running = signIns()
      const ask = (sent: Record<string, unknown> = {}) => running.read({ operationId: 'op1', engine: 'claude', ...sent })
      const { url } = await until('page', ask)
      const redirect = redirectOf(String(url))
      const state = new URL(redirect).searchParams.get('state')
      await ask(by === 'callback' ? { callback: redirect } : { code: `fake-code#${state}` })
      await until('done', ask)
      expect(signedIn(dir)).toEqual({ email: FIRST })
    }, 40_000)

    // Codex's own two ports, the only ones the product takes. A login on this computer may hold both: then there is
    // nothing this can show.
    it('Codex, by its callback, on one of its own ports', async (context) => {
      const free = [await held(1455), await held(1457)].filter((server) => server !== null)
      for (const server of free) await new Promise((closed) => { server.close(closed) })
      if (!free.length) return context.skip('1455 and 1457 are both taken on this computer')
      const dir = prepared('codex'), running = signIns()
      const ask = (sent: Record<string, unknown> = {}) => running.read({ operationId: 'op1', engine: 'codex', ...sent })
      const { url } = await until('page', ask)
      await ask({ callback: redirectOf(String(url)) })
      await until('done', ask)
      expect(signedIn(dir)).toEqual({ email: FIRST })
    }, 40_000)
  })
})
