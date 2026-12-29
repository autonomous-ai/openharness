import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import * as childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { claudeStatus, engineAccount, type EngineStatusRun } from './engineAccount.js'
import type { EngineProcess, EngineStart } from './engineProcess.js'
import { resetLoginShellEnvironmentCache } from './loginShellEnv.js'
import { WindowsProgramRefused } from './windows/program.js'
import { writeExecutable } from '../testing/executableFixture.js'

// A person's own engine is named by neither. Empty, so no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, execFile: vi.fn(actual.execFile) }
})

const roots: string[] = []
afterEach(() => { vi.unstubAllEnvs(); vi.mocked(childProcess.execFile).mockClear(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function home() {
  const root = mkdtempSync(join(tmpdir(), 'harness-engine-account-'))
  roots.push(root)
  return root
}
const touch = (path: string, seconds: number) => utimesSync(path, seconds, seconds)

/** A fake `claude auth status --json` / `codex login status`, recording what it was asked. */
function cli(answer: { claude?: boolean | string | null; codex?: number | null } = {}) {
  const calls: Array<{ engine: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = []
  const run: EngineStatusRun = async (engine, args, env) => {
    calls.push({ engine, args, env })
    if (engine === 'claude') {
      const value = answer.claude === undefined ? false : answer.claude
      if (value === null) return null
      const stdout = typeof value === 'string' ? value : JSON.stringify({ loggedIn: value, authMethod: value ? 'claude.ai' : 'none', apiProvider: 'firstParty' })
      return { code: value === true ? 0 : 1, stdout }
    }
    const code = answer.codex === undefined ? 1 : answer.codex
    return code === null ? null : { code, stdout: '' }
  }
  return { run, calls }
}

/** Decoy sign-in files the CLIs once kept: their presence must never count. */
function decoys(root: string) {
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r' } }))
  mkdirSync(join(root, '.codex'), { recursive: true })
  writeFileSync(join(root, '.codex', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'k', tokens: { access_token: 'a', refresh_token: 'r' } }))
}

describe('engineAccount', () => {
  it('asks Claude Code itself, `claude auth status --json`, and reads its loggedIn', async () => {
    const yes = cli({ claude: true })
    expect(await engineAccount('claude', { home: home(), env: { PATH: '/bin' }, run: yes.run })).toEqual({ signedIn: true, lastUsedAt: null })
    expect(yes.calls).toEqual([{ engine: 'claude', args: ['auth', 'status', '--json'], env: { PATH: '/bin' } }])
    const custom = cli({ claude: true })
    await engineAccount('claude', { home: home(), env: { CLAUDE_CONFIG_DIR: '/profiles/w' }, run: custom.run })
    expect(custom.calls[0]!.env.CLAUDE_CONFIG_DIR).toBe('/profiles/w')
  })

  it('reads no credentials file and asks no Keychain: a signed-out Claude Code is signed out whatever files lie there', async () => {
    const root = home()
    decoys(root)
    const no = cli({ claude: false })
    expect(await engineAccount('claude', { home: root, env: {}, run: no.run })).toEqual({ signedIn: false, lastUsedAt: null })
    expect(await engineAccount('claude', { home: root, env: { CLAUDE_CONFIG_DIR: join(root, '.claude') }, run: no.run })).toEqual({ signedIn: false, lastUsedAt: null })
    expect(vi.mocked(childProcess.execFile).mock.calls.map(call => call[0])).not.toContain('security')
  })

  it('answers unknown when Claude Code cannot say: not there, timed out, or no answer it can read', async () => {
    expect((await engineAccount('claude', { home: home(), env: {}, run: cli({ claude: null }).run })).signedIn).toBeNull()
    expect((await engineAccount('claude', { home: home(), env: {}, run: cli({ claude: 'not json' }).run })).signedIn).toBeNull()
    expect((await engineAccount('claude', { home: home(), env: {}, run: cli({ claude: '{"authMethod":"none"}' }).run })).signedIn).toBeNull()
  })

  it('asks Codex itself, `codex login status`, by its exit code, and reads no auth.json', async () => {
    const root = home()
    decoys(root)
    const no = cli({ codex: 1 })
    expect((await engineAccount('codex', { home: root, env: {}, run: no.run })).signedIn).toBe(false)
    expect(no.calls).toEqual([{ engine: 'codex', args: ['login', 'status'], env: {} }])
    expect((await engineAccount('codex', { home: root, env: {}, run: cli({ codex: 0 }).run })).signedIn).toBe(true)
    expect((await engineAccount('codex', { home: root, env: {}, run: cli({ codex: null }).run })).signedIn).toBeNull()
    const custom = cli({ codex: 0 })
    await engineAccount('codex', { home: root, env: { CODEX_HOME: join(root, 'codex-home') }, run: custom.run })
    expect(custom.calls[0]!.env.CODEX_HOME).toBe(join(root, 'codex-home'))
  })

  it('takes a key in the environment, an apiKeyHelper or a saved model API without asking the CLI', async () => {
    const asked = cli({ claude: false })
    for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']) {
      expect((await engineAccount('claude', { home: home(), env: { [name]: '1' }, run: asked.run })).signedIn, name).toBe(true)
    }
    expect((await engineAccount('codex', { home: home(), env: { OPENAI_API_KEY: 'k' }, run: asked.run })).signedIn).toBe(true)
    const helper = home()
    mkdirSync(join(helper, '.claude'))
    writeFileSync(join(helper, '.claude', 'settings.json'), JSON.stringify({ apiKeyHelper: '~/bin/key' }))
    expect((await engineAccount('claude', { home: helper, env: {}, run: asked.run })).signedIn).toBe(true)
    expect(asked.calls).toEqual([])
  })

  // Each names another address or service for Claude Code and is no sign-in, so a person signed out is still told so.
  it.each(['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_FOUNDRY',
    'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_GATEWAY'])('leaves the answer to Claude Code with %s in the environment', async (name) => {
    for (const claude of [true, false, null]) {
      const asked = cli({ claude })
      expect((await engineAccount('claude', { home: home(), env: { [name]: '1' }, run: asked.run })).signedIn).toBe(claude)
      expect(asked.calls).toHaveLength(1)
    }
  })

  it('gives who Claude Code is signed in as by the fields it names, and no other', async () => {
    const said = { loggedIn: true, authMethod: 'claude.ai', email: 'a@example.invalid', orgId: 'org-1', orgName: 'Example Org',
      storedLoginOrganizationUuid: 'org-1', subscriptionType: 'max' }
    const asked = cli({ claude: JSON.stringify({ ...said, configDirectory: '/made/up', token: 'made-up' }) })
    expect(await claudeStatus({ PATH: '/bin' }, { run: asked.run })).toEqual(said)
    expect(asked.calls).toEqual([{ engine: 'claude', args: ['auth', 'status', '--json'], env: { PATH: '/bin' } }])
    const none = { authMethod: null, email: null, orgId: null, orgName: null, storedLoginOrganizationUuid: null, subscriptionType: null }
    expect(await claudeStatus({}, { run: cli({ claude: '{"loggedIn":false,"email":7,"orgId":""}' }).run })).toEqual({ loggedIn: false, ...none })
    for (const claude of [null, 'not json', 'null', '{"email":"a@example.invalid"}']) {
      expect(await claudeStatus({}, { run: cli({ claude }).run })).toBeNull()
    }
  })

  it('takes an apiKeyHelper from a settings.json saved with a BOM, as Windows PowerShell 5 writes it', async () => {
    const asked = cli({ claude: false })
    const helper = home()
    mkdirSync(join(helper, '.claude'))
    writeFileSync(join(helper, '.claude', 'settings.json'), `﻿${JSON.stringify({ apiKeyHelper: '~/bin/key' })}`)
    expect((await engineAccount('claude', { home: helper, env: {}, run: asked.run })).signedIn).toBe(true)
    expect(asked.calls).toEqual([])
  })

  it('counts a saved model API as a sign-in, so a machine with no subscription can start agents', async () => {
    // Headless run, 2026-11-03: a working OpenRouter key was saved for the team account, and the machine still read
    // "not signed in", so no start was admitted.
    const root = home()
    const data = join(root, '.harness', 'cli', 'data', 'api-connections')
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'connections.json'), JSON.stringify({ version: 1, recognizedBases: ['https://openrouter.ai/api/v1'],
      connections: [{ id: 'openrouter', provider: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1',
        keyEnv: 'OPENROUTER_API_KEY', authHeader: 'Authorization', authPrefix: 'Bearer', apiKey: 'sk-x' }] }))
    const signedOut = cli()
    expect((await engineAccount('claude', { home: root, env: {}, run: signedOut.run })).signedIn).toBe(true)
    // Codex's own launch needs its config, so a saved API alone does not sign it in.
    expect((await engineAccount('codex', { home: root, env: {}, run: signedOut.run })).signedIn).toBe(false)
  })

  it('reads the saved model API from a relative ADAPTER_DATA_DIR in the home, as config/env.ts reads it', async () => {
    const root = home()
    const data = join(root, 'own-data', 'api-connections')
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'connections.json'), JSON.stringify({ version: 1, connections: [{ id: 'openrouter', provider: 'openrouter',
      name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', authHeader: 'Authorization', authPrefix: 'Bearer', apiKey: 'sk-x' }] }))
    expect((await engineAccount('claude', { home: root, env: { ADAPTER_DATA_DIR: 'own-data' }, run: cli().run })).signedIn).toBe(true)
  })

  // The checked read every launch holds the file to decides, loaded only where an API was saved: a file it refuses
  // would not serve a launch, and a machine that said "signed in" on it was sent work it could not start.
  it('counts no saved API the launch could not use: another header, or a file the checked read refuses', async () => {
    const saved = (row: Record<string, unknown>) => {
      const root = home()
      const data = join(root, '.harness', 'cli', 'data', 'api-connections')
      mkdirSync(data, { recursive: true })
      writeFileSync(join(data, 'connections.json'), JSON.stringify({ version: 1, connections: [{ id: 'openrouter', provider: 'openrouter',
        name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', authHeader: 'Authorization', authPrefix: 'Bearer', apiKey: 'sk-x', ...row }] }))
      return root
    }
    const signedOut = cli()
    const account = async (root: string) => (await engineAccount('claude', { home: root, env: {}, run: signedOut.run })).signedIn
    expect(await account(saved({}))).toBe(true)
    // In any letter case, and with the space the checked read trims.
    expect(await account(saved({ authHeader: 'authorization', authPrefix: 'bearer ' }))).toBe(true)
    expect(await account(saved({ authHeader: 'x-api-key', authPrefix: '' }))).toBe(false)
    // A name a launch may not set in an agent's environment: the checked read refuses the whole file.
    expect(await account(saved({ keyEnv: 'NODE_OPTIONS' }))).toBe(false)
    expect(await account(saved({ apiKey: '' }))).toBe(false)
    // No file at all asks nothing of the checked read.
    expect(await account(home())).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('runs the CLI found on the given PATH, with the given environment', async () => {
    const root = home()
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeExecutable(join(bin, 'claude'), '#!/bin/sh\n[ "$1 $2 $3" = "auth status --json" ] || exit 2\n'
      + 'if [ "$CLAUDE_CONFIG_DIR" = /signed/in ]; then echo \'{"loggedIn": true}\'; else echo \'{"loggedIn": false}\'; exit 1; fi\n')
    writeExecutable(join(bin, 'codex'), '#!/bin/sh\n[ "$1 $2" = "login status" ] || exit 2\n[ "$CODEX_HOME" = /signed/in ]\n')
    const account = (engine: 'claude' | 'codex', env: NodeJS.ProcessEnv) => engineAccount(engine, { home: root, env: { PATH: bin, ...env }, lastUsed: false })
    expect((await account('claude', { CLAUDE_CONFIG_DIR: '/signed/in' })).signedIn).toBe(true)
    expect((await account('claude', {})).signedIn).toBe(false)
    expect((await account('codex', { CODEX_HOME: '/signed/in' })).signedIn).toBe(true)
    expect((await account('codex', {})).signedIn).toBe(false)
    // No CLI on the PATH: this machine cannot say.
    expect((await engineAccount('codex', { home: root, env: { PATH: join(root, 'none') }, lastUsed: false })).signedIn).toBeNull()
  })

  // ~/.claude.json is rewritten on every launch (and by Harness's folder trust), and Codex's
  // `sessions` folder changes once a year: neither says which engine the person works in.
  it('reads last use from the newest Claude Code project folder and the newest Codex day folder', async () => {
    const root = home()
    const { run } = cli()
    mkdirSync(join(root, '.claude', 'projects', 'old'), { recursive: true })
    mkdirSync(join(root, '.claude', 'projects', 'new'), { recursive: true })
    touch(join(root, '.claude', 'projects', 'old'), 1_600_000_000)
    touch(join(root, '.claude', 'projects', 'new'), 1_700_000_000)
    writeFileSync(join(root, '.claude.json'), '{}')
    touch(join(root, '.claude.json'), 1_900_000_000)
    expect((await engineAccount('claude', { home: root, env: {}, run })).lastUsedAt).toBe(1_700_000_000_000)

    for (const day of ['2026/09/30', '2026/10/08', '2025/12/31']) mkdirSync(join(root, '.codex', 'sessions', day), { recursive: true })
    touch(join(root, '.codex', 'sessions', '2026', '10', '08'), 1_800_000_000)
    touch(join(root, '.codex', 'sessions', '2026', '09', '30'), 1_850_000_000)
    expect((await engineAccount('codex', { home: root, env: {}, run })).lastUsedAt).toBe(1_800_000_000_000)
    expect((await engineAccount('codex', { home: home(), env: {}, run })).lastUsedAt).toBeNull()
    // Asked for the sign-in alone (the gateway's first-launch count): no folder is scanned.
    expect(await engineAccount('claude', { home: root, env: {}, run, lastUsed: false })).toEqual({ signedIn: false, lastUsedAt: null })
    expect(await engineAccount('codex', { home: root, env: {}, run, lastUsed: false })).toEqual({ signedIn: false, lastUsedAt: null })
  })

  it('follows CODEX_HOME and CLAUDE_CONFIG_DIR for last use, and answers unknown for other engines', async () => {
    const root = home()
    const { run, calls } = cli()
    mkdirSync(join(root, 'claude-dir', 'projects', 'p'), { recursive: true })
    touch(join(root, 'claude-dir', 'projects', 'p'), 1_700_000_000)
    expect((await engineAccount('claude', { home: root, env: { CLAUDE_CONFIG_DIR: join(root, 'claude-dir') }, run })).lastUsedAt).toBe(1_700_000_000_000)
    mkdirSync(join(root, 'codex-home', 'sessions', '2026', '10', '08'), { recursive: true })
    touch(join(root, 'codex-home', 'sessions', '2026', '10', '08'), 1_800_000_000)
    expect((await engineAccount('codex', { home: root, env: { CODEX_HOME: join(root, 'codex-home') }, run })).lastUsedAt).toBe(1_800_000_000_000)
    calls.length = 0
    expect(await engineAccount('opencode', { home: root, env: {}, run })).toEqual({ signedIn: null, lastUsedAt: null })
    expect(calls).toEqual([])
  })

  // A daemon the app started never sees what the person exports in ~/.zshrc.
  it('finds a credential the login shell exports, which the daemon itself never read', async () => {
    const root = home()
    const rc = 'export ANTHROPIC_API_KEY=sk-secret-value\n'
    // zsh where there is one (macOS), bash otherwise (the Linux CI runner has no zsh).
    for (const file of ['.zshrc', '.bashrc', '.bash_profile']) writeFileSync(join(root, file), rc)
    vi.stubEnv('HOME', root)
    vi.stubEnv('ZDOTDIR', root)
    vi.stubEnv('SHELL', existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash')
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    delete process.env.ANTHROPIC_API_KEY
    resetLoginShellEnvironmentCache()
    try {
      expect((await engineAccount('claude', { home: root, run: cli().run })).signedIn).toBe(true)
    } finally {
      resetLoginShellEnvironmentCache()
    }
  })
})

/**
 * A status command is never ended by Harness, but Codex's still running a minute after its answer (#5995). Each one here is
 * a fake whose output and end are in the case's hands, and no signal is sent: real processes are in
 * engineAccount.real.spec.ts. The clock is faked: 5 s and a minute are moved past.
 */
describe('the status command', () => {
  const YES = '{"loggedIn": true}', NO = '{"loggedIn": false}'
  const KIB = 1024
  let account: typeof engineAccount
  let log: string[]
  let kills: MockInstance<typeof process.kill>
  /** Where Codex's status run is signalled: its group, or on Windows its runner, whose job ends the engine with it. */
  const group = (pid: number) => process.platform === 'win32' ? pid : -pid
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  /** What [promise] has come to so far. */
  function outcome<T>(promise: Promise<T>): { value?: T } {
    const come: { value?: T } = {}
    void promise.then(value => { come.value = value })
    return come
  }

  /** It prints, exits and closes its output only when the case says so. */
  function fakeStart(pid = 4242) {
    const stdout = new PassThrough()
    const child = Object.assign(new EventEmitter(), { stdin: null, stdout, kill: vi.fn() })
    const starts: EngineStart[] = []
    let begun = () => {}, exited: (code: number | null) => void = () => {}
    const started = new Promise<void>(resolve => { begun = resolve })
    const ended = new Promise<number | null>(resolve => { exited = resolve })
    const exit = async (code: number | null): Promise<void> => {
      child.emit('exit', code, null)
      exited(code)
      await advance(0)
    }
    /** Node gives it after the exit, once what the process wrote has been read. */
    const close = async (): Promise<void> => {
      stdout.once('end', () => child.emit('close')).end()
      await advance(0)
    }
    return {
      child, stdout, starts, started, exit, close,
      start: (options: EngineStart): EngineProcess => {
        starts.push(options)
        begun()
        return { child: child as unknown as childProcess.ChildProcess, pid, ended }
      },
      say: async (output: string | Buffer): Promise<void> => {
        stdout.write(output)
        await advance(0)
      },
      end: async (code: number | null): Promise<void> => {
        await exit(code)
        await close()
      },
    }
  }
  type Fake = ReturnType<typeof fakeStart>

  /** Whether [engine] is signed in, asked of [fake]: what that has come to once the fake has started, or at once when it does
   *  not. The search path is an empty folder: nothing else can be started. */
  async function ask(engine: 'claude' | 'codex', fake: Pick<Fake, 'start'> & { started?: Promise<void> }, env: NodeJS.ProcessEnv = { PATH: home() }) {
    const asking = account(engine, { home: home(), env, lastUsed: false, start: fake.start }).then(({ signedIn }) => signedIn)
    const asked = outcome(asking)
    await Promise.race([fake.started ?? asking, asking])
    return asked
  }

  /** Claude's whole answer after spaces, [bytes] together, in two chunks. */
  async function padded({ say }: Fake, bytes: number): Promise<void> {
    await say(' '.repeat(32 * KIB))
    await say(YES.padStart(bytes - 32 * KIB))
  }
  /** Whatever it writes on is read, so its pipe is never full, and is not kept. */
  async function dropped({ stdout, say }: Fake): Promise<void> {
    expect(stdout.listenerCount('data')).toBe(0)
    await say('x'.repeat(KIB * KIB))
    expect(stdout.readableLength + stdout.writableLength).toBe(0)
  }

  beforeEach(async () => {
    // How many run is the module's own state, so each case has a module of its own.
    vi.resetModules()
    ;({ engineAccount: account } = await import('./engineAccount.js'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    log = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { log.push(String(line)) })
    kills = vi.spyOn(process, 'kill').mockImplementation(() => true)
  })
  afterEach(() => {
    // Before the clock: one case spies on the faked one.
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it.each([
    ['claude', ['auth', 'status', '--json']],
    ['codex', ['login', 'status']],
  ] as const)('starts each with startEngine: %s', async (engine, args) => {
    const fake = fakeStart(), env = { PATH: home() }
    await ask(engine, fake, env)
    expect(fake.starts).toEqual([{ file: engine, args, env, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' }])
    expect(fake.starts[0]!.env).toBe(env)
  })

  it.each([true, false])('takes Claude\'s answer once its JSON is whole, the process still running: %s', async (signedIn) => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    await claude.say('{"loggedIn": ')
    expect(asked.value).toBeUndefined()
    await claude.say(`${signedIn}}`)
    expect(asked.value).toBe(signedIn)
  })

  it('a chunk that ends inside a character', async () => {
    const whole = Buffer.from('{"loggedIn": true, "email": "é"}')
    const inside = whole.indexOf('é') + 1
    const claude = fakeStart(), asked = await ask('claude', claude)
    await claude.say(whole.subarray(0, inside))
    expect(asked.value).toBeUndefined()
    await claude.say(whole.subarray(inside))
    expect(asked.value).toBe(true)
  })

  it('what is read after a whole answer does not matter', async () => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    await claude.say(`${YES}\n`)
    await claude.say('a notice')
    await claude.end(0)
    expect(asked.value).toBe(true)
  })

  it('a line before the JSON is unknown', async () => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    await claude.say(`a notice\n${YES}`)
    expect(asked.value).toBeUndefined()
    await claude.end(0)
    expect(asked.value).toBeNull()
  })

  it.each(['{"authMethod":"none"}', '{"loggedIn":"yes"}', 'null', '[]', ''])('is no answer until it has a boolean loggedIn: %j', async (output) => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    await claude.say(output)
    expect(asked.value).toBeUndefined()
    await claude.end(1)
    expect(asked.value).toBeNull()
  })

  it('an answer written just before the exit, and read after it', async () => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    await claude.exit(0)
    expect(asked.value).toBeUndefined()
    await claude.say(YES)
    await claude.close()
    expect(asked.value).toBe(true)
  })

  it.each(['{"loggedIn": tr', ''])('at 5 s what is not whole is unknown: %j', async (output) => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    await claude.say(output)
    await advance(4_999)
    expect(asked.value).toBeUndefined()
    await advance(1)
    expect(asked.value).toBeNull()
    await claude.say('ue}')
    expect(asked.value).toBeNull()
    expect(claude.child.kill).not.toHaveBeenCalled()
  })

  it.each([[0, true], [1, false], [2, false], [null, null]])('Codex\'s answer is its exit code, at the close of its output: %s is %s', async (code, signedIn) => {
    const codex = fakeStart(), asked = await ask('codex', codex)
    await codex.exit(code)
    expect(asked.value).toBeUndefined()
    await codex.close()
    expect(asked.value).toBe(signedIn)
  })

  it('Codex still running at 5 s is unknown', async () => {
    const codex = fakeStart(), asked = await ask('codex', codex)
    await codex.say(YES)
    await advance(4_999)
    expect(asked.value).toBeUndefined()
    await advance(1)
    expect(asked.value).toBeNull()
    await codex.end(0)
    expect(asked.value).toBeNull()
    expect(codex.child.kill).not.toHaveBeenCalled()
  })

  it('Codex that ended, its output held open by what it started, is unknown at 5 s', async () => {
    const codex = fakeStart(), asked = await ask('codex', codex)
    await codex.exit(0)
    await advance(4_999)
    expect(asked.value).toBeUndefined()
    await advance(1)
    expect(asked.value).toBeNull()
  })

  it('64 KiB of output is read', async () => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    await padded(claude, 64 * KIB)
    expect(asked.value).toBe(true)
  })

  it('more is dropped', async () => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    await padded(claude, 64 * KIB + 1)
    expect(asked.value).toBeUndefined()
    await dropped(claude)
    await claude.end(0)
    expect(asked.value).toBeNull()
  })

  it('what it writes after its answer is dropped', async () => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    await claude.say(YES)
    await dropped(claude)
    await claude.end(0)
    expect(asked.value).toBe(true)
  })

  it('what it writes after 5 s is dropped', async () => {
    const codex = fakeStart(), asked = await ask('codex', codex)
    await advance(5_000)
    await dropped(codex)
    expect(asked.value).toBeNull()
  })

  it('Codex\'s exit code counts past 64 KiB', async () => {
    const codex = fakeStart(), asked = await ask('codex', codex)
    await codex.say('x'.repeat(64 * KIB + 1))
    await dropped(codex)
    await codex.end(0)
    expect(asked.value).toBe(true)
  })

  it.each<[string, () => EngineProcess]>([
    ['there is none', () => { throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }) }],
    ['it is none Harness starts', () => { throw new WindowsProgramRefused('claude.cmd') }],
    ['it may not be started', () => { throw Object.assign(new Error('spawn claude EACCES'), { code: 'EACCES' }) }],
    ['this process is out of fds', () => ({ child: new childProcess.ChildProcess(), pid: null, ended: Promise.resolve(null) })],
  ])('unknown when it cannot start: %s', async (_, start) => {
    for (let n = 0; n < 5; n++) expect((await ask('claude', { start })).value).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    // And nothing of them is in the way of the next.
    const claude = fakeStart()
    await ask('claude', claude)
    expect(claude.starts).toHaveLength(1)
  })

  it.each([true, null])('Claude\'s is left 60 s after its answer, never signalled, and said: told %s', async (told) => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    if (told) await claude.say(YES)
    else await advance(5_000)
    expect(asked.value).toBe(told)
    await advance(59_999)
    expect(log).toEqual([])
    await advance(1)
    const lines = ['[account] claude status left running · pid 4242']
    expect(log).toEqual(lines)
    await advance(60 * 60_000)
    await claude.end(0)
    lines.push('[account] claude status ended · pid 4242')
    expect(log).toEqual(lines)
    await advance(60 * 60_000)
    expect(log).toEqual(lines)
    expect(kills).not.toHaveBeenCalled()
    expect(claude.child.kill).not.toHaveBeenCalled()
  })

  it('Codex\'s still running 60 s after its answer is ended through its group, TERM then KILL 5 s on, and said once at its end', async () => {
    const codex = fakeStart(), asked = await ask('codex', codex)
    await advance(5_000)
    expect(asked.value).toBeNull()
    await advance(59_999)
    expect(kills).not.toHaveBeenCalled()
    await advance(1)
    expect(kills.mock.calls).toEqual([[group(4242), 'SIGTERM']])
    await advance(4_999)
    expect(kills).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(kills.mock.calls).toEqual([[group(4242), 'SIGTERM'], [group(4242), 'SIGKILL']])
    expect(log).toEqual([])
    await codex.end(null)
    const lines = ['[account] codex status ended by Harness · pid 4242']
    expect(log).toEqual(lines)
    await advance(60 * 60_000)
    expect(kills).toHaveBeenCalledTimes(2)
    expect(log).toEqual(lines)
    expect(codex.child.kill).not.toHaveBeenCalled()
  })

  it('Codex\'s that ends at the TERM gets no KILL', async () => {
    const codex = fakeStart()
    await ask('codex', codex)
    await advance(65_000)
    expect(kills.mock.calls).toEqual([[group(4242), 'SIGTERM']])
    await codex.end(null)
    await advance(60 * 60_000)
    expect(kills).toHaveBeenCalledTimes(1)
    expect(log).toEqual(['[account] codex status ended by Harness · pid 4242'])
  })

  it('Codex\'s that ends before then is never signalled', async () => {
    const codex = fakeStart()
    await ask('codex', codex)
    await advance(5_000 + 59_999)
    await codex.end(0)
    await advance(60 * 60_000)
    expect(kills).not.toHaveBeenCalled()
    expect(log).toEqual([])
  })

  it('a group gone before its end is seen is no error', async () => {
    kills.mockImplementation(() => { throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' }) })
    const codex = fakeStart()
    await ask('codex', codex)
    await advance(70_000)
    expect(kills).toHaveBeenCalledTimes(2)
    await codex.end(null)
    expect(log).toEqual(['[account] codex status ended by Harness · pid 4242'])
  })

  it('one Harness may not signal is left, and said as Claude\'s is', async () => {
    kills.mockImplementation(() => { throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' }) })
    const codex = fakeStart()
    await ask('codex', codex)
    await advance(65_000)
    const lines = ['[account] codex status left running · pid 4242']
    expect(log).toEqual(lines)
    await advance(60 * 60_000)
    expect(kills).toHaveBeenCalledTimes(1)
    await codex.end(0)
    expect(log).toEqual([...lines, '[account] codex status ended · pid 4242'])
  })

  it('one that ends 59 999 ms after its answer says nothing', async () => {
    const claude = fakeStart(), asked = await ask('claude', claude)
    await claude.say(YES)
    expect(asked.value).toBe(true)
    await advance(59_999)
    await claude.end(0)
    await advance(60_000)
    expect(log).toEqual([])
  })

  it.each([['claude', true], ['claude', null], ['codex', null]] as const)('one whose exit came while its output is held open says nothing: %s, told %s', async (engine, told) => {
    const fake = fakeStart(), asked = await ask(engine, fake)
    expect(fake.starts).toHaveLength(1)
    if (told) await fake.say(YES)
    await fake.exit(0)
    await advance(5_000)
    expect(asked.value).toBe(told)
    expect(vi.getTimerCount()).toBe(0)
    await advance(60_000)
    expect(log).toEqual([])
    expect(kills).not.toHaveBeenCalled()
  })

  it('at most 4 unfinished an engine', async () => {
    const four = Array.from({ length: 4 }, () => fakeStart())
    const told = []
    for (const claude of four) told.push(await ask('claude', claude))
    await four[0]!.say(YES)
    await four[1]!.say(NO)
    expect(told.map(({ value }) => value)).toEqual([true, false, undefined, undefined])
    const next = fakeStart(), codex = fakeStart()
    expect((await ask('claude', next, { PATH: home(), CLAUDE_CONFIG_DIR: home() })).value).toBeNull()
    expect(next.starts).toEqual([])
    await ask('codex', codex)
    expect(codex.starts).toHaveLength(1)
    // Its output still open: something it started may hold that.
    await four[2]!.exit(0)
    await ask('claude', next)
    expect(next.starts).toHaveLength(1)
    // That freed one place, and it is taken.
    const another = fakeStart()
    expect((await ask('claude', another)).value).toBeNull()
    expect(another.starts).toEqual([])
  })

  it('four hung Codex runs hold its places until they are ended; then a fifth is asked, and answered', async () => {
    const pids = [1, 2, 3, 4], four = pids.map(pid => fakeStart(pid))
    for (const codex of four) await ask('codex', codex)
    await advance(5_000)
    const fifth = fakeStart(5)
    expect((await ask('codex', fifth)).value).toBeNull()
    expect(fifth.starts).toEqual([])
    await advance(60_000)
    expect(kills.mock.calls).toEqual(pids.map(pid => [group(pid), 'SIGTERM']))
    await advance(5_000)
    expect(kills.mock.calls.slice(4)).toEqual(pids.map(pid => [group(pid), 'SIGKILL']))
    for (const codex of four) await codex.end(null)
    expect(log).toEqual(pids.map(pid => `[account] codex status ended by Harness · pid ${pid}`))
    const asked = await ask('codex', fifth)
    expect(fifth.starts).toHaveLength(1)
    await fifth.end(0)
    expect(asked.value).toBe(true)
  })

  it('four hung Claude runs are never signalled, and hold its places', async () => {
    const pids = [1, 2, 3, 4], four = pids.map(pid => fakeStart(pid))
    for (const claude of four) await ask('claude', claude)
    await four[0]!.say(YES)
    await advance(5_000 + 60 * 60_000)
    expect(kills).not.toHaveBeenCalled()
    expect(log).toEqual(pids.map(pid => `[account] claude status left running · pid ${pid}`))
    const fifth = fakeStart(5)
    expect((await ask('claude', fifth)).value).toBeNull()
    expect(fifth.starts).toEqual([])
  })

  it('each ask is its own process and its own answer', async () => {
    const first = fakeStart(), second = fakeStart()
    const asked = [await ask('claude', first), await ask('claude', second)]
    expect([first.starts.length, second.starts.length]).toEqual([1, 1])
    await second.say(NO)
    expect(asked.map(({ value }) => value)).toEqual([undefined, false])
    await first.say(YES)
    expect(asked.map(({ value }) => value)).toEqual([true, false])
  })

  it('its timers: the one before the answer keeps this process, the one after it does not', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const started = () => timers.mock.results.map(({ value }) => (value as NodeJS.Timeout).hasRef())
    const claude = fakeStart()
    await ask('claude', claude)
    expect([vi.getTimerCount(), started()]).toEqual([1, [true]])
    await claude.say(YES)
    expect([vi.getTimerCount(), started()]).toEqual([1, [true, false]])
    await claude.end(0)
    expect([vi.getTimerCount(), started()]).toEqual([0, [true, false]])
    // Answered by its end, it is not watched.
    const codex = fakeStart()
    await ask('codex', codex)
    await codex.end(0)
    expect([vi.getTimerCount(), started()]).toEqual([0, [true, false, true]])
    // Hung, it is watched, and its KILL waits keeping nothing running either; its end takes that wait with it.
    const hung = fakeStart()
    await ask('codex', hung)
    await advance(5_000 + 60_000)
    expect([vi.getTimerCount(), started().slice(3)]).toEqual([1, [true, false, false]])
    await hung.end(null)
    expect(vi.getTimerCount()).toBe(0)
  })

  describe('a run Harness ended is told to its caller, which counts it (#5995)', () => {
    /** As [ask], with what the caller is told of a run Harness ended. */
    async function askTelling(engine: 'claude' | 'codex', fake: Fake, ended: () => void): Promise<void> {
      const asking = account(engine, { home: home(), env: { PATH: home() }, lastUsed: false, start: fake.start, statusEndedByHarness: ended })
      await Promise.race([fake.started, asking])
    }

    it('Codex\'s ended past its bound: told once, at its end, not at its signals', async () => {
      const codex = fakeStart(), ended = vi.fn()
      await askTelling('codex', codex, ended)
      await advance(5_000 + 65_000)
      expect(kills.mock.calls).toEqual([[group(4242), 'SIGTERM'], [group(4242), 'SIGKILL']])
      expect(ended).not.toHaveBeenCalled()
      await codex.end(null)
      expect(ended).toHaveBeenCalledOnce()
      expect(ended.mock.calls[0]).toEqual([])
      await advance(60 * 60_000)
      expect(ended).toHaveBeenCalledOnce()
    })

    it.each<[string, 'claude' | 'codex', (fake: Fake) => Promise<void>]>([
      ['Codex\'s that answers and ends', 'codex', async (codex) => { await codex.end(0) }],
      ['Codex\'s that ends just before its bound', 'codex', async (codex) => { await advance(5_000 + 59_999); await codex.end(0) }],
      ['Codex\'s that Harness may not signal, left and ended later', 'codex', async (codex) => {
        kills.mockImplementation(() => { throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' }) })
        await advance(5_000 + 65_000)
        await codex.end(0)
      }],
      ['Claude\'s, left and ended later', 'claude', async (claude) => {
        await claude.say(YES)
        await advance(60 * 60_000)
        await claude.end(0)
      }],
    ])('%s: never told', async (_case, engine, runs) => {
      const fake = fakeStart(), ended = vi.fn()
      await askTelling(engine, fake, ended)
      await runs(fake)
      await advance(60 * 60_000)
      expect(ended).not.toHaveBeenCalled()
    })
  })
})
