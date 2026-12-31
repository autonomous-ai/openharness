// An engine that only the person's shell finds (#6495): each way it is installed, by a real shell that reads a made-up home.
// Nothing here can reach an engine of this computer: the shell's startup file sets the whole PATH.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeExecutable } from '../testing/executableFixture.js'
import { CLAUDE_ENV } from './engineAccount.js'

vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = '' })

const SYSTEM = '/usr/bin:/bin', PASSWORD = 'made-up-password'
const NOT_READ = { error: 'SHELL_NOT_READ', detail: "Couldn't read your shell's setup. Try again." }
let root: string, home: string, said: string[]

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'engine-path-')))
  home = join(root, 'home')
  mkdirSync(home)
  said = []
  vi.resetModules()
  // As a daemon has it. With `test` no shell is asked.
  for (const [name, value] of Object.entries({ NODE_ENV: 'production', HOME: home, ZDOTDIR: home, PATH: SYSTEM, TMPDIR: root, SHELL: '/bin/bash' })) vi.stubEnv(name, value)
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { said.push(line.map(String).join(' ')) })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  // No line holds a PATH, any place on it, or a proxy's password.
  expect(said.filter((line) => line.includes(root) || line.includes(PASSWORD))).toEqual([])
  rmSync(root, { recursive: true, force: true })
})

const put = (path: string, text: string): string => { mkdirSync(dirname(path), { recursive: true }); writeExecutable(path, text); return path }
/** A `node` of the person's that says it ran, and runs its script on. */
const nodeIn = (folder: string): string => put(join(folder, 'node'), `#!/bin/sh\necho "node of $0"\nexec "${process.execPath}" "$@"\n`)
const SCRIPT = '#!/usr/bin/env node\nconsole.log("engine", process.argv.slice(2).join(" "))\n'

/** Each way [engine] is installed: its folders on the shell's PATH, and where its program is. */
const WAYS = {
  npm: (engine: string) => {
    nodeIn(join(root, 'node', 'bin'))
    put(join(home, '.npm-global', 'lib', engine, 'cli.js'), SCRIPT)
    mkdirSync(join(home, '.npm-global', 'bin'), { recursive: true })
    symlinkSync(join('..', 'lib', engine, 'cli.js'), join(home, '.npm-global', 'bin', engine))
    return { path: [join(home, '.npm-global', 'bin'), join(root, 'node', 'bin')], file: join(home, '.npm-global', 'bin', engine) }
  },
  nvm: (engine: string) => {
    const bin = join(home, '.nvm', 'versions', 'node', 'v22.21.0', 'bin')
    nodeIn(bin)
    return { path: [bin], file: put(join(bin, engine), SCRIPT) }
  },
  Homebrew: (engine: string) => {
    const brew = join(root, 'homebrew')
    put(join(brew, 'Cellar', engine, '2.1.0', 'bin', engine), '#!/bin/sh\necho engine "$@"\n')
    mkdirSync(join(brew, 'bin'))
    symlinkSync(join('..', 'Cellar', engine, '2.1.0', 'bin', engine), join(brew, 'bin', engine))
    return { path: [join(brew, 'bin')], file: join(brew, 'bin', engine) }
  },
} as const
/** The shell's startup file, of either shell. */
const startup = (text: string): void => {
  for (const name of ['.bashrc', '.zshrc']) writeFileSync(join(home, name), `${text}\n`)
  // As Linux distributions set it up: a login bash reads this one alone.
  writeFileSync(join(home, '.bash_profile'), '. "$HOME/.bashrc"\n')
}
const shellPath = (path: readonly string[], more = ''): void => startup(`export PATH="${[...path, SYSTEM].join(':')}"\n${more}`)
const SHELLS = ['/bin/bash', '/bin/zsh', '/usr/bin/zsh'].filter((path) => existsSync(path))

// An empty one stood before Windows' own spelling, and hid it.
it.each([[{ Path: '/theirs' }, { Path: '/theirs' }], [{ PATH: 'relative' }, {}], [{ PATH: '/theirs:relative' }, { PATH: '/theirs' }]])(
  'names no PATH where there is none: %j', async (given, expected) => {
    const { withEnginePath } = await import('./enginePath.js')
    expect(withEnginePath(given)).toStrictEqual(process.platform === 'win32' ? given : expected)
  })

describe.skipIf(process.platform === 'win32')("an engine on the PATH of the person's shell alone", () => {
  describe.each(SHELLS)('%s', (shell) => {
    it.each((['claude', 'codex'] as const).flatMap((engine) => (Object.keys(WAYS) as Array<keyof typeof WAYS>).map((way) => [engine, way] as const)))(
      '%s installed by %s: found by its full path, and it runs', async (engine, way) => {
        vi.stubEnv('SHELL', shell)
        const { path, file } = WAYS[way](engine)
        shellPath(path)
        const { engineEnvironment, engineProgram, readShellPath } = await import('./enginePath.js')
        expect(engineProgram(engine)).toBeNull()
        await readShellPath()
        expect(engineProgram(engine)).toBe(file)
        // A script by the node the shell has for it.
        const ran = spawnSync(file, ['--version'], { env: engineEnvironment(file, { PATH: SYSTEM }), encoding: 'utf8' })
        expect(ran.stdout.trim().split('\n').at(-1)).toBe('engine --version')
        if (way !== 'Homebrew') expect(ran.stdout).toContain(`node of ${path.at(-1)}/node`)
      })
  })

  it('the first in order, as the shell finds it, and the daemon\'s own folders after the shell\'s', async () => {
    const [first, second, daemon] = ['first', 'second', 'daemon'].map((name) => join(root, name)) as [string, string, string]
    for (const folder of [first, second, daemon]) put(join(folder, 'claude'), '#!/bin/sh\n')
    put(join(daemon, 'codex'), '#!/bin/sh\n')
    vi.stubEnv('PATH', `${daemon}:${SYSTEM}`)
    shellPath([first, second])
    const { engineProgram, readShellPath } = await import('./enginePath.js')
    expect(engineProgram('claude')).toBe(join(daemon, 'claude'))
    await readShellPath()
    expect([engineProgram('claude'), engineProgram('codex')]).toEqual([join(first, 'claude'), join(daemon, 'codex')])
  })

  it('never from an empty or relative entry, nor a folder by its name', async () => {
    const work = join(root, 'work')
    put(join(work, 'claude'), '#!/bin/sh\n')
    put(join(work, 'bin', 'claude'), '#!/bin/sh\n')
    mkdirSync(join(root, 'has', 'claude'), { recursive: true })
    startup(`export PATH=":.:bin:${join(root, 'has')}:${SYSTEM}:"`)
    vi.stubEnv('PATH', `:.:bin:${SYSTEM}`)
    vi.spyOn(process, 'cwd').mockReturnValue(work)
    const { engineEnvironment, engineProgram, readShellPath } = await import('./enginePath.js')
    await readShellPath()
    expect(engineProgram('claude')).toBeNull()
    expect(engineEnvironment('/none', process.env).PATH!.split(':')).toEqual([join(root, 'has'), '/usr/bin', '/bin'])
  })

  it('takes nothing but the PATH from the shell', async () => {
    shellPath([], 'export MADE_UP_KEY=secret CLAUDE_CONFIG_DIR=/elsewhere')
    const { engineEnvironment, readShellPath } = await import('./enginePath.js')
    await readShellPath()
    expect(engineEnvironment('/none', { HOME: home })).toEqual({ HOME: home, PATH: SYSTEM })
  })

  it('a path the person set for it is that one or none', async () => {
    const { path, file } = WAYS.npm('codex')
    shellPath(path)
    vi.stubEnv('CODEX_PATH', join(root, 'gone', 'codex'))
    const { engineProgram, readShellPath } = await import('./enginePath.js')
    await readShellPath()
    expect(engineProgram('codex')).toBeNull()
    vi.stubEnv('CODEX_PATH', file)
    expect(engineProgram('codex')).toBe(file)
  })

  it('is read once for many, kept for 5 minutes, and read again behind a run that does not wait', async () => {
    const count = join(root, 'count'), read = (): number => existsSync(count) ? spawnSync('/usr/bin/wc', ['-l', count], { encoding: 'utf8' }).stdout.trim().split(/\s+/).map(Number)[0]! : 0
    shellPath([join(root, 'one')], `echo x >> "${count}"`)
    let time = 1_000_000
    vi.spyOn(performance, 'now').mockImplementation(() => time)
    vi.spyOn(Date, 'now').mockImplementation(() => time)
    const { engineEnvironment, shellPathSoon } = await import('./enginePath.js')
    const first = (): string => engineEnvironment('/none', {}).PATH!.split(':')[0]!
    await Promise.all([shellPathSoon(), shellPathSoon(), shellPathSoon()])
    time += 299_000
    await shellPathSoon()
    expect([read(), first()]).toEqual([1, join(root, 'one')])
    shellPath([join(root, 'two')], `echo x >> "${count}"`)
    time += 2_000
    await shellPathSoon()
    expect(first()).toBe(join(root, 'one'))
    await vi.waitFor(() => expect(first()).toBe(join(root, 'two')), { timeout: 10_000 })
    expect(read()).toBe(2)
  })

  it('a shell that fails says so, holds nobody a second time, and is asked again', async () => {
    put(join(root, 'broken'), `#!/bin/sh\necho x >> "${join(root, 'asked')}"\nexit 3\n`)
    vi.stubEnv('SHELL', join(root, 'broken'))
    let time = 1_000_000
    vi.spyOn(performance, 'now').mockImplementation(() => time)
    const { isShellUnread, readShellPath, shellPathSoon } = await import('./enginePath.js')
    const asked = (): number => spawnSync('/usr/bin/wc', ['-l', join(root, 'asked')], { encoding: 'utf8' }).stdout.trim().split(/\s+/).map(Number)[0]!
    expect(isShellUnread()).toBe(false)
    await shellPathSoon()
    await shellPathSoon()
    expect([isShellUnread(), asked()]).toEqual([true, 1])
    time += 60_000
    await shellPathSoon()
    await vi.waitFor(() => expect(asked()).toBe(2), { timeout: 10_000 })
    // That one's end first, which a read asked for before it is over shares.
    await readShellPath()
    // A person who tries again waits for it.
    shellPath([])
    vi.stubEnv('SHELL', '/bin/bash')
    await readShellPath()
    expect(isShellUnread()).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('what is started with it', () => {
  const PAGE = 'https://claude.ai/oauth/authorize?made=up'
  /** The sign-in's service, as the edge host has it. */
  const service = async () => {
    const [{ startEngineProbe }, { fakeCore }] = await Promise.all([import('../services/engineProbe.js'), import('../testing/fakeCore.js')])
    return startEngineProbe(fakeCore()).engine_sign_in!
  }
  const OWNER = { local: true, owner: true }
  const ask = async (signIn: Awaited<ReturnType<typeof service>>, engine: string, more = {}) => await signIn({ operationId: 'op1', engine, ...more }, OWNER) as Record<string, unknown>

  it.each(['claude', 'codex'])('%s signs in, on the first try', async (engine) => {
    const { path } = WAYS.nvm(engine), ran = join(root, 'ran')
    put(join(path[0]!, engine), `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(' '))\nsetTimeout(() => {}, 20000)\n// ${PAGE}\n`)
    shellPath(path)
    const signIn = await service()
    expect(await ask(signIn, engine)).toEqual({ ok: true, state: 'starting' })
    await vi.waitFor(() => expect(existsSync(ran)).toBe(true), { timeout: 10_000 })
    expect(await ask(signIn, engine, { cancel: true })).toMatchObject({ state: 'cancelled' })
  })

  it.each(['claude', 'codex'])("%s signs in with the shell's PATH, and with no key of anybody's", async (engine) => {
    const { path } = WAYS.nvm(engine), ran = join(root, 'ran')
    put(join(path[0]!, engine), `#!/bin/sh\n/usr/bin/env > "${ran}.tmp"\nmv "${ran}.tmp" "${ran}"\nexec sleep 20\n`)
    shellPath(path, 'export MADE_UP_KEY=shell ANTHROPIC_AUTH_TOKEN=shell OPENAI_API_KEY=shell')
    // Windows takes a name in any letter case.
    for (const name of [...CLAUDE_ENV, 'Anthropic_Api_Key', 'DISPLAY', 'WAYLAND_DISPLAY']) vi.stubEnv(name, 'daemon')
    const signIn = await service()
    expect(await ask(signIn, engine)).toEqual({ ok: true, state: 'starting' })
    await vi.waitFor(() => expect(existsSync(ran)).toBe(true), { timeout: 10_000 })
    const has = Object.fromEntries(readFileSync(ran, 'utf8').split('\n').map((line) => [line.split('=', 1)[0]!, line.slice(line.indexOf('=') + 1)]))
    await ask(signIn, engine, { cancel: true })
    expect(has.PATH).toBe([...path, SYSTEM].join(':'))
    for (const name of [...CLAUDE_ENV, 'Anthropic_Api_Key', 'DISPLAY', 'WAYLAND_DISPLAY', 'MADE_UP_KEY', 'OPENAI_API_KEY']) expect(has).not.toHaveProperty(name)
  })

  // A company's proxy and its own certificate, set in the shell alone. What the daemon has itself stays, in either spelling.
  it.each(['claude', 'codex'])("%s signs in through the shell's proxy, where the daemon has none", async (engine) => {
    const { path } = WAYS.nvm(engine), ran = join(root, 'ran'), proxy = `http://me:${PASSWORD}@127.0.0.1:9`
    put(join(path[0]!, engine), `#!/bin/sh\n/usr/bin/env > "${ran}.tmp"\nmv "${ran}.tmp" "${ran}"\nexec sleep 20\n`)
    const from = { HTTPS_PROXY: proxy, https_proxy: proxy, ALL_PROXY: proxy, all_proxy: proxy, NO_PROXY: 'a.example', no_proxy: 'a.example',
      NODE_EXTRA_CA_CERTS: '/made/up/ca.pem', SSL_CERT_FILE: '/made/up/cert.pem', SSL_CERT_DIR: '/made/up' }
    shellPath(path, `export http_proxy=${proxy} HTTP_PROXY=${proxy} ${Object.entries(from).map(([name, value]) => `${name}=${value}`).join(' ')}`)
    for (const name of ['http_proxy', ...Object.keys(from)]) vi.stubEnv(name, undefined)
    vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:10')
    const signIn = await service()
    expect(await ask(signIn, engine)).toEqual({ ok: true, state: 'starting' })
    await vi.waitFor(() => expect(existsSync(ran)).toBe(true), { timeout: 10_000 })
    const has = Object.fromEntries(readFileSync(ran, 'utf8').split('\n').map((line) => [line.split('=', 1)[0]!, line.slice(line.indexOf('=') + 1)]))
    await ask(signIn, engine, { cancel: true })
    expect(has).toMatchObject({ ...from, HTTP_PROXY: 'http://127.0.0.1:10' })
    expect(has).not.toHaveProperty('http_proxy')
  })

  // Not tried with a real one: Codex is said not to sign in through such a proxy, so it goes on as it does today.
  it.each([['claude', true], ['codex', false]] as const)("%s and a SOCKS proxy of the shell's: passed on, %s", async (engine, isPassed) => {
    const { path } = WAYS.nvm(engine), ran = join(root, 'ran'), proxy = 'socks5://127.0.0.1:9'
    put(join(path[0]!, engine), `#!/bin/sh\n/usr/bin/env > "${ran}.tmp"\nmv "${ran}.tmp" "${ran}"\nexec sleep 20\n`)
    shellPath(path, `export ALL_PROXY=${proxy} HTTPS_PROXY=http://127.0.0.1:9`)
    for (const name of ['ALL_PROXY', 'all_proxy', 'HTTPS_PROXY', 'https_proxy']) vi.stubEnv(name, undefined)
    const signIn = await service()
    expect(await ask(signIn, engine)).toEqual({ ok: true, state: 'starting' })
    await vi.waitFor(() => expect(existsSync(ran)).toBe(true), { timeout: 10_000 })
    const has = readFileSync(ran, 'utf8').split('\n')
    await ask(signIn, engine, { cancel: true })
    expect([has.includes(`ALL_PROXY=${proxy}`), has.includes('HTTPS_PROXY=http://127.0.0.1:9')]).toEqual([isPassed, true])
  })

  it("a run of another engine: the shell's PATH first, and every other variable the daemon's own where it has one", async () => {
    const own = join(root, 'own')
    mkdirSync(own)
    vi.stubEnv('PATH', `${own}:${SYSTEM}`)
    vi.stubEnv('BOTH', 'daemon')
    const { path } = WAYS.nvm('codex')
    shellPath(path, 'export BOTH=shell ONLY_SHELL=shell')
    const [{ engineEnvironment, engineProgram, shellPathSoon }, { oneShotParentEnv, warmLoginShellEnvironment }, { managedNodePath }] =
      await Promise.all([import('./enginePath.js'), import('./loginShellEnv.js'), import('./nodeRuntime.js')])
    const node = managedNodePath()
    await Promise.all([shellPathSoon(), warmLoginShellEnvironment()])
    const program = engineProgram('codex')!
    expect(engineEnvironment(program, oneShotParentEnv())).toMatchObject({ PATH: [...path, '/usr/bin', '/bin', own].join(':'), BOTH: 'daemon', ONLY_SHELL: 'shell' })
    // What the daemon starts by itself has its own PATH and its own Node, not the shell's.
    expect([process.env.PATH, managedNodePath()]).toEqual([`${own}:${SYSTEM}`, node])
    expect(node).not.toBe(join(path[0]!, 'node'))
  })

  it('the background job that holds a conversation is stopped before it is resumed', async () => {
    const { path } = WAYS.npm('claude'), held = put(join(root, 'held'), '')
    const real = realpathSync(join(path[0]!, 'claude'))
    rmSync(real)
    put(real, `#!/usr/bin/env node
const { existsSync, rmSync } = require('node:fs'), held = ${JSON.stringify(held)}
if (process.argv[2] === 'stop') rmSync(held)
else console.log(JSON.stringify(existsSync(held) ? [{ id: 'j1', sessionId: 's1', kind: 'background' }] : []))
`)
    // This one says nothing of its own beside the answer.
    put(join(path[1]!, 'node'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`)
    shellPath(path)
    const { stopConflictingBackgroundJob } = await import('../engines/claude/backgroundJob.js')
    expect(await stopConflictingBackgroundJob({ bin: 'claude', sessionId: 's1', env: { PATH: SYSTEM, HOME: home } })).toEqual({ job: 'j1', stopped: true })
  })

  it.each([['claude', 'Claude Code'], ['codex', 'Codex']])("%s nowhere: isn't installed, once the shell was read", async (engine, name) => {
    shellPath([])
    expect(await ask(await service(), engine)).toEqual({ error: 'ENGINE_UNAVAILABLE', detail: `${name} isn't installed on this computer.` })
  })

  it.each(['claude', 'codex'])("%s, by a shell that can't be read: says that, and goes on once it can", async (engine) => {
    put(join(root, 'broken'), '#!/bin/sh\nexit 3\n')
    vi.stubEnv('SHELL', join(root, 'broken'))
    const signIn = await service()
    expect(await ask(signIn, engine)).toEqual(NOT_READ)
    shellPath(WAYS.nvm(engine).path)
    vi.stubEnv('SHELL', '/bin/bash')
    // By the same id, as a person who tries again.
    expect(await ask(signIn, engine)).toEqual({ ok: true, state: 'starting' })
    await ask(signIn, engine, { cancel: true })
  })

  it('a cancel that comes as the shell is still read leaves no sign-in behind', async () => {
    const { path } = WAYS.nvm('claude'), ran = join(root, 'ran')
    put(join(path[0]!, 'claude'), `#!/bin/sh\necho $$ > "${ran}"\nexec sleep 20\n`)
    shellPath(path, 'sleep 0.3')
    const signIn = await service()
    const [, cancelled] = await Promise.all([ask(signIn, 'claude'), ask(signIn, 'claude', { cancel: true })])
    expect(cancelled).toMatchObject({ state: 'cancelled' })
    expect(await ask(signIn, 'claude', { cancel: true })).toMatchObject({ state: 'cancelled' })
  })

  it.each(Object.keys(WAYS) as Array<keyof typeof WAYS>)('a run of Claude Code for a few words, installed by %s, answers', async (way) => {
    const { path, file } = WAYS[way]('claude')
    const real = realpathSync(file)
    rmSync(real)
    put(real, `#!${process.execPath}\nprocess.stdin.once('data', () => { console.log(JSON.stringify({ type: 'result', result: process.env.MADE_UP_KEY ?? 'The shed is blue.' })); process.exit(0) })\n`)
    shellPath(path, 'export MADE_UP_KEY=secret')
    const { runRouterOneShot } = await import('./oneshot.js')
    expect(await runRouterOneShot('claude', { prompt: 'Which colour?', cwd: root })).toMatchObject({ text: 'The shed is blue.' })
  })

  it('a run that is no longer wanted once the shell was read never starts', async () => {
    const ran = join(root, 'ran'), bin = join(root, 'bin'), asked = join(root, 'asked')
    put(join(bin, 'grok'), `#!/bin/sh\necho ran > "${ran}"\necho '{"text":"late"}'\n`)
    shellPath([bin], `echo asked > "${asked}"; sleep 0.5`)
    const { runGrokOneShot } = await import('./oneshot.js')
    const dropped = new AbortController()
    const run = expect(runGrokOneShot({ prompt: 'Which colour?', cwd: root, signal: dropped.signal })).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(existsSync(asked)).toBe(true), { timeout: 10_000 })
    dropped.abort()
    await run
    expect(existsSync(ran)).toBe(false)
  })

  // Grok takes its words as it starts, and nothing ends one whose cancel came before that.
  it('a run that is cancelled while its home is made never starts', async () => {
    const ran = join(root, 'ran'), bin = join(root, 'bin'), grok = join(root, 'grok')
    put(join(bin, 'grok'), `#!/bin/sh\necho ran > "${ran}"\necho '{"text":"late"}'\n`)
    for (const name of ['auth.json', 'config.toml']) put(join(grok, name), '')
    vi.stubEnv('GROK_HOME', grok)
    shellPath([bin])
    const { runGrokOneShot } = await import('./oneshot.js')
    const dropped = new AbortController(), cwd = join(root, 'work')
    const run = expect(runGrokOneShot({ prompt: 'Which colour?', cwd, signal: dropped.signal })).rejects.toMatchObject({ name: 'AbortError' })
    while (!existsSync(cwd) || !readdirSync(cwd).length) await new Promise((resolve) => { setImmediate(resolve) })
    dropped.abort()
    await run
    expect([existsSync(ran), readdirSync(cwd)]).toEqual([false, []])
  })

  // Nobody signed in or asked for a usage since the daemon started: the accounts' list is what comes first.
  it('what an account is read with has the PATH of .bashrc alone too, whatever was asked before it', async () => {
    const { path } = WAYS.nvm('claude')
    shellPath(path)
    writeFileSync(join(home, '.bash_profile'), `export PATH="${SYSTEM}"\n`)
    const { launchEnv } = await import('../accounts/store.js')
    expect((await launchEnv()).PATH).toBe([...path, SYSTEM].join(':'))
  })

  // The shell's variables are read once and its PATH again at a sign-in: installed meanwhile, the engine signed in, and then
  // nobody could say who is on that account.
  it('what an account is read with has the PATH its engine was found on', async () => {
    shellPath([])
    const [{ launchEnv }, { readShellPath }] = await Promise.all([import('../accounts/store.js'), import('./enginePath.js')])
    expect((await launchEnv()).PATH).toBe(SYSTEM)
    const { path } = WAYS.nvm('claude'), later = Date.now() + 11_000
    shellPath(path)
    // Past the 10 s in which a launch's own read of the shell is answered again.
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await readShellPath()
    expect((await launchEnv()).PATH).toBe([...path, SYSTEM].join(':'))
  })

  // A bash that is no login shell, as a pane's, reads .bashrc; one that is reads .bash_profile alone.
  it("an account's usage is asked of a Claude Code that .bashrc alone finds", async () => {
    const ran = join(root, 'ran'), bin = join(root, 'bin')
    put(join(bin, 'claude'), `#!/bin/sh\necho ran > "${ran}"\n`)
    shellPath([bin])
    writeFileSync(join(home, '.bash_profile'), `export PATH="${SYSTEM}"\n`)
    const [{ startUsage }, { fakeCore }, { profileId }] = await Promise.all([import('../services/usage.js'), import('../testing/fakeCore.js'), import('./claudeHomes.js')])
    await startUsage(fakeCore({ dataDir: join(root, 'data') })).usage_read!({ profile: { engine: 'claude', id: profileId('claude', 'default') } }, OWNER)
    expect(existsSync(ran)).toBe(true)
  })
})
