import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { harnessPath } from '../config/harnessHome.js'
import type { AgentView } from '../core/api.js'
import { LINKED_FILE as CLAUDE_LINKED } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import { CLAUDE_ENV } from '../lib/engineAccount.js'
import { startEngine, type EngineProcess, type EngineStart } from '../lib/engineProcess.js'
import { EngineSignIns, startEngineLogin, type EngineLogin } from '../lib/engineSignIn.js'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { answers, silentDisk, VOLUME } from '../testing/silentDisk.js'
import { readSettings } from './files.js'
import { createFolders, type FoldersDeps } from './folders.js'
import { createIdentities } from './identity.js'
import { createAccountStore, readAccountFolder, type AccountStore } from './store.js'
import type { Account, AccountEngine } from './types.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))

// The end-to-end harness is outside tsconfig's rootDir (src), so it is loaded untyped, as fakeEngineAccounts.spec.ts does.
const { fakeEngineShim } = await import('../../e2e/harness/daemon.js' as string) as {
  fakeEngineShim: (name: AccountEngine, config: Record<string, unknown>) => string
}

const ENGINES = ['claude', 'codex'] as const
const MACHINE = 'machine-1'
const EMAIL = 'someone@example.invalid'
const VARIABLE = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' } as const
const SYSTEM_PATH = process.platform === 'win32' ? [dirname(process.execPath), join(process.env.SystemRoot ?? '', 'System32')] : ['/usr/bin', '/bin']
const LOGOUT = { claude: ['auth', 'logout'], codex: ['logout'] }
const WAIT = { timeout: 20_000, interval: 20 }
/** A fake engine is a process of its own, and a logout two or three of them. */
const SLOW = 40_000

let root = '', home = '', data = ''
let launch: NodeJS.ProcessEnv = {}
let store: AccountStore
let logged: string[] = []
/** The logouts started, and how each ended. */
let started: EngineStart[] = [], ran: EngineProcess[] = []
let logins: EngineLogin[] = []
let signIns: EngineSignIns
/** The accounts whose sign-ins were asked to end. */
let ended: string[] = []

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'account-folders-')))
  home = join(root, 'home'); data = join(root, 'data')
  mkdirSync(join(home, '.claude'), { recursive: true }); mkdirSync(data, { mode: 0o700 }); mkdirSync(join(root, 'bin'))
  for (const engine of ENGINES) {
    install(engine, fakeEngineShim(engine, {
      port: 1, dataDir: data, claudeProjectsDir: join(home, '.claude', 'projects'), codexHome: join(home, '.codex'), root,
      hookLog: join(root, 'hooks.log'), accounts: { endsAfterMs: 4_000 },
    }))
  }
  launch = { HOME: home, PATH: [join(root, 'bin'), ...SYSTEM_PATH].join(delimiter), CODEX_HOME: join(home, '.codex') }
  for (const [name, value] of Object.entries({ ...launch, TMPDIR: root })) vi.stubEnv(name, value)
  store = newStore()
  started = []; ran = []; logins = []; ended = []; logged = []
  signIns = new EngineSignIns((engine, at) => {
    const login = startEngineLogin(engine, undefined, at)
    logins.push(login)
    return login
  }, undefined, undefined, () => {}, () => {}, () => {})
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})

afterEach(async () => {
  await answers()
  for (const { child } of logins) child.kill('SIGKILL')
  await Promise.all(ran.map((each) => each.ended))
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
  for (const file of [CLAUDE_LINKED, CODEX_LINKED]) rmSync(file, { force: true })
})

/** [script] as [engine], on the search path: on Windows behind npm's own shim, which runs it on the node it finds there. */
function install(engine: AccountEngine, script: string): void {
  if (process.platform !== 'win32') return writeFileSync(join(root, 'bin', engine), script, { mode: 0o755 })
  const shim = readFileSync(new URL('../lib/windows/fixtures/npm-codex.cmd', import.meta.url), 'utf8')
  writeFileSync(join(root, 'bin', `${engine}.js`), script)
  writeFileSync(join(root, 'bin', `${engine}.cmd`), shim.replace('node_modules\\@openai\\codex\\bin\\codex.js', `${engine}.js`))
}

const newStore = (): AccountStore => createAccountStore(data, { machineId: MACHINE, now: Date.now, home, env: async () => ({}) })

/** The core's answer to a link, by the code it links with. */
async function link(engine: AccountEngine, path: string) {
  const linked = engine === 'claude' ? linkClaudeProfile(path, MACHINE) : linkCodexProfile(path)
  return 'error' in linked ? linked : { path: 'profile' in linked ? linked.profile.path : linked.path }
}
/** Ends the sign-ins into an account's folder, as the probe service does for the door. */
async function endSignIn(id: string): Promise<void> {
  ended.push(id)
  const account = await readAccountFolder(data, id, { home, env: async () => ({}) })
  if (!account) throw new Error('no such account')
  expect(await signIns.read({ account: id, cancel: true }, account)).toEqual({ ok: true, state: 'cancelled' })
}

/** Who a folder is signed in as, by the fake engine's own word, under [launch]. */
const identities = () => createIdentities({
  readText: (path) => readSettings(path).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error }),
  env: async () => launch,
  codex: async () => ({ ok: true, at: Date.now(), account: 'account-1', primary: null, secondary: null }),
})
/** The service as it starts, or starts again. */
const folders = (over: Partial<FoldersDeps> = {}) => createFolders({
  store, dataDir: data, home, env: async () => launch, identities: identities(), door: { link, endSignIn },
  shellAnswers: async () => true,
  start: (asked) => { started.push(asked); const run = startEngine(asked); ran.push(run); return run },
  ...over,
})

const places = (engine: AccountEngine): string => harnessPath(`${engine}-profiles`, home)
const there = (engine: AccountEngine): string[] => existsSync(places(engine)) ? readdirSync(places(engine)).sort() : []
const added = (engine: AccountEngine): Account[] => store.list(engine).slice(1)
const signIn = (folder: string, account: Record<string, unknown> = { email: EMAIL, orgId: 'org-1' }): void =>
  writeFileSync(join(folder, 'fake-account.json'), JSON.stringify(account))
const signedIn = (folder: string): boolean => existsSync(join(folder, 'fake-account.json'))
/** What the person has in System default, of each engine. */
const INSTRUCTIONS = { claude: 'CLAUDE.md', codex: 'AGENTS.md' }
function hasSetup(): void {
  for (const engine of ENGINES) {
    mkdirSync(join(home, `.${engine}`), { recursive: true })
    writeFileSync(join(home, `.${engine}`, INSTRUCTIONS[engine]), 'Be short.')
  }
}
const setupRecord = ({ id }: Account): string => join(data, 'accounts-setup', `${id}.json`)

/** An account Harness made, signed in. */
async function made(engine: AccountEngine = 'claude', creationId = 'made-1'): Promise<Account & { home: string }> {
  const answer = await folders().make(engine, creationId)
  if ('error' in answer) throw new Error(answer.error)
  signIn(answer.account.home!)
  return answer.account as Account & { home: string }
}
/** One of the person's own folders, linked, and signed in. */
async function mine(engine: AccountEngine = 'claude', name = 'mine'): Promise<Account & { home: string }> {
  const folder = join(root, name)
  mkdirSync(folder)
  signIn(folder)
  const answer = await folders().link(engine, folder)
  if ('error' in answer) throw new Error(answer.error)
  return answer.account as Account & { home: string }
}
const row = (over: Partial<AgentView>): AgentView => ({ agentId: 'agent-1', engine: 'claude', transcriptPath: null, ...over } as AgentView)
/** A promise to be settled by hand. */
function held<T = void>() {
  let settle: (value: T) => void = () => {}
  const promise = new Promise<T>((resolve) => { settle = resolve })
  return { promise, settle }
}

describe('a folder made', () => {
  it.each(ENGINES)('%s: is the next free one of Harness\'s, linked, and no engine is started', async (engine) => {
    mkdirSync(join(places(engine), '1'), { recursive: true })
    hasSetup()
    const { read } = identities(), asked = vi.fn(read)
    const answer = await folders({ identities: { read: asked } }).make(engine, 'one')
    const folder = join(places(engine), '2')
    expect(answer).toEqual({ account: expect.objectContaining({ engine, home: folder, made: true, key: null, number: 1 }) })
    expect(added(engine)).toEqual([(answer as { account: Account }).account])
    expect(there(engine)).toEqual(['1', '2'])
    if (process.platform !== 'win32') expect(statSync(folder).mode & 0o777).toBe(0o700)
    expect(readFileSync(join(folder, INSTRUCTIONS[engine]), 'utf8')).toBe('Be short.')
    expect([started, asked.mock.calls]).toEqual([[], []])
  })

  it('asked twice with one id, also both at once: one folder, one account', async () => {
    const service = folders()
    const [first, second] = await Promise.all([service.make('claude', 'one'), service.make('claude', 'one')])
    expect(second).toEqual(first)
    expect(await service.make('claude', 'one')).toEqual(first)
    expect([there('claude'), added('claude')]).toEqual([['1'], [(first as { account: Account }).account]])
    // Another id, at the same moment as a third, and the same id for the other engine: a folder each.
    await Promise.all([service.make('claude', 'two'), service.make('claude', 'three'), service.make('codex', 'one')])
    expect([there('claude'), there('codex')]).toEqual([['1', '2', '3'], ['1']])
    expect([added('claude').length, added('codex').length]).toEqual([3, 1])
  })

  it('asked again once the service has started again: the same account', async () => {
    const before = await made()
    store = newStore()
    expect(await folders().make('claude', 'made-1')).toMatchObject({ account: { id: before.id, home: before.home } })
    expect(there('claude')).toEqual([basename(before.home)])
    expect(signedIn(before.home)).toBe(true)
  })

  describe('by a service that went before it was done', () => {
    const never = () => new Promise<never>(() => {})
    it.each<[string, (reached: () => void) => Partial<FoldersDeps>]>([
      ['before its link', (reached) => ({ door: { link: () => { reached(); return never() }, endSignIn } })],
      ['before its account', (reached) => ({ store: { ...store, add: () => { reached(); return never() } } })],
      ['before its setup', (reached) => ({ env: () => { reached(); return never() } })],
    ])('%s: asked again, the same folder is finished', async (_, over) => {
      hasSetup()
      const reached = held()
      void folders(over(reached.settle)).make('claude', 'one')
      await reached.promise
      store = newStore()
      const answer = await folders().make('claude', 'one')
      expect(answer).toMatchObject({ account: { home: join(places('claude'), '1'), made: true, number: 1 } })
      expect([there('claude'), added('claude').length]).toEqual([['1'], 1])
      expect(readFileSync(join(places('claude'), '1', 'CLAUDE.md'), 'utf8')).toBe('Be short.')
    })
  })

  it.each<[string, () => ReturnType<FoldersDeps['door']['link']>, string]>([
    ['refused', async () => ({ error: 'NOT_FOUND' }), 'NOT_FOUND'],
    ['not answered', async () => { throw Object.assign(new Error('late'), { code: 'TIMEOUT' }) }, 'TIMEOUT'],
  ])('a link %s leaves no folder', async (_, answer, code) => {
    expect(await folders({ door: { link: answer, endSignIn } }).make('claude', 'one')).toEqual({ error: 'FAILED' })
    expect([there('claude'), added('claude')]).toEqual([[], []])
    expect(logged).toEqual([`[accounts] claude folder not made · ${code}`])
    // And the id is free for another try.
    expect(await folders().make('claude', 'one')).toMatchObject({ account: { home: join(places('claude'), '1') } })
  })

  it('what is in a folder already stays when its link fails', async () => {
    const put = async (_: AccountEngine, path: string): Promise<never> => {
      writeFileSync(join(path, 'notes.md'), 'mine')
      throw new Error('gone')
    }
    expect(await folders({ door: { link: put, endSignIn } }).make('claude', 'one')).toEqual({ error: 'FAILED' })
    expect(readFileSync(join(places('claude'), '1', 'notes.md'), 'utf8')).toBe('mine')
    // One made before, whose link fails as it is asked for again, keeps its id too.
    const before = await made()
    store = newStore()
    expect(await folders({ door: { link: async () => ({ error: 'NOT_FOUND' }), endSignIn } }).make('claude', 'made-1')).toEqual({ error: 'FAILED' })
    expect(await folders().make('claude', 'made-1')).toMatchObject({ account: { id: before.id } })
    expect(signedIn(before.home)).toBe(true)
  })

  it('is an account all the same when the person\'s setup could not come', async () => {
    const failing = folders({ env: async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) } })
    expect(await failing.make('claude', 'one')).toMatchObject({ account: { home: join(places('claude'), '1') } })
    expect(added('claude')).toHaveLength(1)
    expect(logged).toEqual(['[accounts] claude setup failed · ENOSPC'])
  })
})

it('the 33rd account of an engine is too many: nothing is made and nothing is linked', async () => {
  for (let i = 1; i <= 31; i++) {
    mkdirSync(join(root, `linked-${i}`))
    linkClaudeProfile(join(root, `linked-${i}`), MACHINE)
  }
  mkdirSync(join(root, 'another'))
  const service = folders()
  const answers = await Promise.all([service.make('claude', 'one'), service.make('claude', 'two'), service.link('claude', join(root, 'another'))])
  expect(answers).toEqual([{ account: expect.anything() }, { error: 'TOO_MANY' }, { error: 'TOO_MANY' }])
  await store.look()
  expect([added('claude').length, there('claude')]).toEqual([32, ['1']])
  // One that is there already is no 33rd, however it is asked for.
  expect(await service.make('claude', 'one')).toEqual(answers[0])
  symlinkSync(join(root, 'linked-1'), join(root, 'a way to it'), 'junction')
  expect(await service.link('claude', join(root, 'a way to it'))).toMatchObject({ account: { number: 1 } })
  expect(await service.make('codex', 'one')).toMatchObject({ account: { engine: 'codex' } })
}, SLOW)

describe('a folder linked', () => {
  it.each(ENGINES)('%s: the person\'s own is an account, and nothing is written there', async (engine) => {
    const folder = join(root, 'mine')
    mkdirSync(folder)
    hasSetup()
    expect(await folders().link(engine, folder)).toEqual({ account: expect.objectContaining({ engine, home: folder, made: false, number: 1 }) })
    expect(readdirSync(folder)).toEqual([])
    expect([added(engine).length, started]).toEqual([1, []])
  })

  // On Windows a look at one can start WSL, or wait for a computer that does not answer.
  it.each(['\\\\wsl$\\Ubuntu\\home\\someone', '\\\\wsl.localhost\\Ubuntu\\home\\someone', 'relative', ''])('%s is no path here, and the core is not asked', async (path) => {
    const asked = vi.fn(link)
    for (const engine of ENGINES) expect(await folders({ door: { link: asked, endSignIn } }).link(engine, path)).toEqual({ error: 'INVALID_PATH' })
    expect(asked).not.toHaveBeenCalled()
  })

  // The core waits for the disk as it links, and every service in its process with it.
  it('one on a disk that does not answer is said to be, and the core is not asked', async () => {
    const folder = silentDisk.path = join(root, 'mine'), asked = vi.fn(link)
    mkdirSync(folder)
    expect(await folders({ door: { link: asked, endSignIn } }).link('claude', folder)).toEqual({ error: 'NOT_ANSWERING' })
    expect(asked).not.toHaveBeenCalled()
  })

  it('a file, and one that is not there, are not found', async () => {
    writeFileSync(join(root, 'file'), '')
    for (const name of ['file', 'gone']) expect(await folders().link('claude', join(root, name))).toEqual({ error: 'NOT_FOUND' })
    expect(added('claude')).toEqual([])
  })
})

describe('an account removed', () => {
  it('is not found for System default, and for an id nobody has', async () => {
    const { id } = await mine()
    await folders().remove(id, [])
    for (const each of [store.list('claude')[0]!.id, store.list('codex')[0]!.id, id, 'nobody', '']) expect(await folders().remove(each, [])).toEqual({ error: 'NOT_FOUND' })
    expect([started, ended]).toEqual([[], []])
  })

  describe('while agents use it', () => {
    const uses: [string, (folder: string) => Partial<AgentView>][] = [
      ['by its home', (folder) => ({ claudeHome: folder })],
      ['by another way to it', (folder) => {
        symlinkSync(folder, join(root, 'a way to it'), 'junction')
        return { claudeHome: join(root, 'a way to it') }
      }],
      // Started by hand: the row knows no home, and its conversation is there.
      ['by its conversation', (folder) => ({ claudeHome: null, transcriptPath: join(folder, 'projects', 'p', 's.jsonl') })],
      ['as one on its way there', (folder) => ({ claudeHome: null, launch: { state: 'starting', home: { home: folder, transcriptPath: join(folder, 'projects', 'p', 's.jsonl') } } })],
    ]
    // Where the file system takes one letter case for the other, as a Mac's does.
    const anyCase = existsSync(tmpdir().toUpperCase())
    it.each(anyCase ? [...uses, ['in another letter case', (folder: string) => ({ claudeHome: folder.toUpperCase() })] as typeof uses[number]] : uses)(
      '%s: is refused, with their ids', async (_, over) => {
        const account = await made()
        const rows = [row({ agentId: 'elsewhere', claudeHome: join(root, 'other') }), row({ ...over(account.home), agentId: 'running' }),
          row({ agentId: 'default' }), row({ ...row({}), claudeHome: account.home, agentId: 'stopped', active: false })]
        expect(await folders().remove(account.id, rows)).toEqual({ error: 'IN_USE', agents: ['running', 'stopped'] })
        expect([started, ended, signedIn(account.home), added('claude').length]).toEqual([[], [], true, 1])
      })

    it('an agent of the other engine, on System default or beside it, is none of them', async () => {
      const account = await mine()
      const rows = [row({ engine: 'codex', codexHome: account.home }), row({ claudeHome: `${account.home}-2` }), row({ transcriptPath: join(home, '.claude', 'projects', 'p', 's.jsonl') })]
      expect(await folders().remove(account.id, rows)).toEqual({ ok: true })
    })
  })

  it.each(ENGINES)('%s, in a folder Harness made: signed out there and nowhere else, and every file stays', async (engine) => {
    hasSetup()
    const account = await made(engine), other = await made(engine, 'made-2')
    const conversation = join(account.home, 'projects', 'p', 's.jsonl')
    mkdirSync(dirname(conversation), { recursive: true })
    writeFileSync(conversation, '{}')
    const before = readdirSync(account.home).filter((name) => name !== 'fake-account.json')
    expect(existsSync(setupRecord(account))).toBe(true)
    // A key of the shell's, in any letter case as Windows takes them, and the shell's own folder.
    Object.assign(launch, Object.fromEntries(CLAUDE_ENV.map((name) => [name, ''])), { Anthropic_Api_Key: '', CLAUDE_CONFIG_DIR: join(root, 'shell'), CODEX_HOME: join(root, 'shell') })

    expect(await folders().remove(account.id, [])).toEqual({ ok: true })
    expect(started.map(({ args }) => args)).toEqual([LOGOUT[engine]])
    const { env = {} } = started[0]!
    expect(env[VARIABLE[engine]]).toBe(account.home)
    expect(Object.keys(env).filter((name) => CLAUDE_ENV.includes(name.toUpperCase()))).toEqual([])
    expect([signedIn(account.home), signedIn(other.home)]).toEqual([false, true])
    expect(added(engine).map(({ id }) => id)).toEqual([other.id])
    expect(readdirSync(account.home)).toEqual(before)
    expect([existsSync(conversation), existsSync(setupRecord(account)), existsSync(setupRecord(other))]).toEqual([true, false, true])
    // Offered again: linked, it is the same account, and no new one is ever put there.
    expect(await folders().make(engine, 'made-3')).toMatchObject({ account: { home: join(places(engine), '3') } })
    expect(await folders().link(engine, account.home)).toMatchObject({ account: { id: account.id, number: account.number, made: true } })
  }, SLOW)

  it.each(ENGINES)('%s, in the person\'s own folder: signed out nowhere, and its sign-in is left alone', async (engine) => {
    const account = await mine(engine)
    expect(await folders().remove(account.id, [])).toEqual({ ok: true })
    expect([started, ended, signedIn(account.home), added(engine)]).toEqual([[], [], true, []])
  })

  // A logout can outlast an app's wait, and the app then asks again.
  it('asked twice at once: one logout, and both hear how it went', async () => {
    const account = await made(), service = folders()
    expect(await Promise.all([service.remove(account.id, []), service.remove(account.id, [])])).toEqual([{ ok: true }, { ok: true }])
    expect(started).toHaveLength(1)
    expect(await service.remove(account.id, [])).toEqual({ error: 'NOT_FOUND' })
  }, SLOW)

  it('the one in use: new agents are on System default', async () => {
    const account = await made()
    await store.use('claude', account.id)
    expect(await folders().remove(account.id, [])).toEqual({ ok: true })
    expect(store.picked('claude').account.home).toBeNull()
  }, SLOW)

  it('whose folder is gone: with no logout', async () => {
    const account = await made()
    rmSync(account.home, { recursive: true })
    expect(await folders().remove(account.id, [])).toEqual({ ok: true })
    expect([started, ended, added('claude')]).toEqual([[], [], []])
  })

  it.each<[string, AccountEngine, string, boolean]>([
    ['exits 0, still signed in', 'claude', 'kept', false], ['exits 0, still signed in', 'codex', 'kept', false],
    ['exits 1, still signed in', 'claude', 'fail', false], ['exits 1, still signed in', 'codex', 'fail', false],
    ['exits 1, signed out', 'claude', 'removed', true], ['exits 1, signed out', 'codex', 'removed', true],
  ])('a logout that %s: what the engine says of the folder afterwards counts (%s, %s)', async (_, engine, how, gone) => {
    const account = await made(engine)
    writeFileSync(join(account.home, 'fake-logout'), how)
    expect(await folders().remove(account.id, [])).toEqual(gone ? { ok: true } : { error: 'SIGN_OUT_FAILED' })
    expect([added(engine).length, signedIn(account.home), started.length]).toEqual(gone ? [0, false, 1] : [1, true, 1])
    expect(logged).toEqual(gone ? [] : [`[accounts] ${engine} sign-out failed · still in · exit ${how === 'kept' ? 0 : 1}`])
  }, SLOW)

  it('a logout that hangs: the account stays once its time is over', async () => {
    const account = await made()
    writeFileSync(join(account.home, 'fake-logout'), 'hang')
    expect(await folders({ logoutMs: 500 }).remove(account.id, [])).toEqual({ error: 'SIGN_OUT_FAILED' })
    expect([added('claude').length, signedIn(account.home)]).toEqual([1, true])
    expect(logged).toEqual([
      expect.stringMatching(/^\[engine\] claude command left running after 1 s · pid \d+$/),
      '[accounts] claude sign-out failed · still in · still running',
    ])
  }, SLOW)

  // The core gives a service 30 s to answer: past it the app would hear that the accounts don't answer at all.
  it('a sign-out that is not over in its time, whatever it waits for: answered as failed, and the account stays', async () => {
    const account = await made()
    const waits = { link, endSignIn: () => new Promise<never>(() => {}) }
    expect(await folders({ door: waits, signOutMs: 50 }).remove(account.id, [])).toEqual({ error: 'SIGN_OUT_FAILED' })
    expect([added('claude').length, signedIn(account.home), started.length]).toEqual([1, true, 0])
    expect(logged).toEqual(['[accounts] claude sign-out failed · not over in its time'])
    // Its turn is free again.
    expect(await folders().remove(account.id, [])).toEqual({ ok: true })
  }, SLOW)

  // System default may be this very folder, by what the shell alone sets.
  it('while the login shell says nothing: nothing is signed out, and the account stays', async () => {
    const account = await made()
    expect(await folders({ shellAnswers: async () => false }).remove(account.id, [])).toEqual({ error: 'SIGN_OUT_FAILED' })
    expect([signedIn(account.home), added('claude')]).toEqual([true, [account]])
    expect(logged).toEqual(['[accounts] claude sign-out failed · SHELL_NOT_READ'])
  }, SLOW)

  it('that the login shell names as System default, read only as the sign-out asks again: nothing is signed out', async () => {
    const account = await made()
    let read = false
    const shell: Partial<FoldersDeps> = {
      env: async () => read ? { ...launch, CLAUDE_CONFIG_DIR: account.home } : launch,
      shellAnswers: async () => read = true,
    }
    expect(await folders(shell).remove(account.id, [])).toEqual({ error: 'SIGN_OUT_FAILED' })
    expect([signedIn(account.home), added('claude')]).toEqual([true, [account]])
    expect(logged).toEqual(['[accounts] claude sign-out failed · FOLDER_CHANGED'])
  }, SLOW)

  it('while another account is on a disk that does not answer: it is signed out and goes all the same', async () => {
    const account = await made(), other = await mine()
    silentDisk.path = other.home
    const all = identities()
    void all.read(other)
    expect(await folders({ identities: all, signOutMs: 10_000 }).remove(account.id, [])).toEqual({ ok: true })
    expect([signedIn(account.home), added('claude').map(({ id }) => id)]).toEqual([false, [other.id]])
  }, SLOW)

  // By links: Windows takes no folder by a network path, and a link to one needs its right there.
  it.skipIf(!canLinkFiles)('with four others on one volume that does not answer: it is on the list, and that volume holds one file thread', async () => {
    const account = await made()
    const others = ['a', 'b', 'c', 'd'].map((name) => join(root, name))
    for (const other of others) symlinkSync(join(VOLUME, basename(other)), other, 'dir')
    writeFileSync(CLAUDE_LINKED, JSON.stringify([...others, account.home]), { mode: 0o600 })
    silentDisk.path = VOLUME
    await store.look()
    expect([added('claude').map(({ home }) => home), silentDisk.most]).toEqual([[account.home], 1])
  }, SLOW)

  // Each question holds one of the process's four file threads for as long as it has no answer.
  it('with agents on a disk that does not answer: that disk is asked once, however many they are', async () => {
    const account = await mine(), other = await mine('claude', 'silent')
    silentDisk.path = other.home
    const rows = Array.from({ length: 8 }, (_, i) => row({ agentId: `agent-${i}`, claudeHome: other.home, transcriptPath: join(other.home, 'projects', 'p', `${i}.jsonl`) }))
    expect(await folders().remove(account.id, rows)).toEqual({ ok: true })
    expect(silentDisk.asked).toHaveLength(1)
  })

  it('whose sign-in nobody can tell after it: the account stays', async () => {
    const account = await made()
    // Signed in, with no email to tell whose it is.
    signIn(account.home, {})
    writeFileSync(join(account.home, 'fake-logout'), 'kept')
    expect(await folders().remove(account.id, [])).toEqual({ error: 'SIGN_OUT_FAILED' })
    expect(added('claude')).toHaveLength(1)
  }, SLOW)

  // With a key it is never said to be signed out, so the logout's own end is what there is to go by.
  describe.each<[string, (account: { home: string }) => void]>([
    ['in the shell', () => { launch.ANTHROPIC_API_KEY = 'made-up' }],
    ["in the folder's settings", ({ home: folder }) => writeFileSync(join(folder, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'made-up' } }))],
  ])('with a key %s', (_, put) => {
    it.each([['ends 0: it is removed', '', 0], ['ends 1: it stays', 'fail', 1]] as const)('a logout that %s', async (_name, how, code) => {
      const account = await made()
      writeFileSync(join(account.home, 'fake-logout'), how)
      put(account)
      expect(await folders().remove(account.id, [])).toEqual(code ? { error: 'SIGN_OUT_FAILED' } : { ok: true })
      expect([added('claude').length, signedIn(account.home)]).toEqual([code, code === 1])
      expect(started.map(({ env }) => env!.ANTHROPIC_API_KEY)).toEqual([undefined])
    }, SLOW)
  })

  describe('never signs out another folder', () => {
    /** What [account]'s folder is swapped for while its sign-ins are being ended. */
    const swapped = (account: { home: string }, other: string) => folders({ door: { link, endSignIn: async () => {
      renameSync(account.home, `${account.home}-was`)
      symlinkSync(other, account.home, 'junction')
    } } })

    it('the person\'s, linked from inside Harness\'s own', async () => {
      const own = join(root, 'mine'), way = join(places('claude'), '1')
      mkdirSync(own); signIn(own); mkdirSync(places('claude'), { recursive: true })
      symlinkSync(own, way, 'junction')
      const { account } = await folders().link('claude', way) as { account: Account }
      expect(await folders().remove(account.id, [])).toEqual({ ok: true })
      expect([started, signedIn(own)]).toEqual([[], true])
    })

    it.each(['System default', 'the person\'s'])('%s, which the folder leads to since it was looked at', async (whose) => {
      const account = await made(), other = whose === 'System default' ? join(home, '.claude') : join(root, 'mine')
      mkdirSync(other, { recursive: true }); signIn(other)
      expect(await swapped(account, other).remove(account.id, [])).toEqual({ error: 'SIGN_OUT_FAILED' })
      expect([started, signedIn(other)]).toEqual([[], true])
    })

    it('System default, when the shell names one Harness made', async () => {
      const account = await made()
      launch.CLAUDE_CONFIG_DIR = account.home
      expect(await folders().remove(account.id, [])).toEqual({ error: 'SIGN_OUT_FAILED' })
      expect([started, signedIn(account.home), added('claude').length]).toEqual([[], true, 1])
    })
  })

  describe('while somebody signs in there', () => {
    /** A sign-in that waits at its page, and the browser's redirect that finishes it. */
    async function begins(account: Account): Promise<() => Promise<unknown>> {
      writeFileSync(join(account.home!, 'fake-next-account.json'), JSON.stringify({ email: EMAIL, orgId: 'org-1' }))
      const ask = (sent: Record<string, unknown> = {}) => signIns.read({ operationId: 'op1', account: account.id, ...sent }, { engine: 'claude', home: account.home! })
      await ask({ start: true })
      const { url } = await vi.waitFor(async () => {
        const answer = await ask()
        expect(answer).toMatchObject({ state: 'page' })
        return answer
      }, WAIT)
      const { searchParams } = new URL(String(url))
      const at = new URL(searchParams.get('redirect_uri')!)
      at.hostname = '127.0.0.1'
      at.search = `?code=fake-code&state=${searchParams.get('state')}`
      return () => fetch(at).then((answer) => answer.status, () => null)
    }

    it('its browser finishes it after the remove was asked: nobody is signed in there', async () => {
      const account = await made()
      rmSync(join(account.home, 'fake-account.json'))
      const finishes = await begins(account)
      const asked = folders().remove(account.id, [])
      const [answer] = await Promise.all([asked, vi.waitFor(async () => { expect(await finishes()).toBeNull() }, WAIT)])
      expect(answer).toEqual({ ok: true })
      expect(await finishes()).toBeNull()
      expect([signedIn(account.home), added('claude')]).toEqual([false, []])
    }, SLOW)

    it('is over before the logout starts', async () => {
      const account = await made(), over = held()
      const service = folders({ door: { link, endSignIn: () => over.promise } })
      const asked = service.remove(account.id, [])
      await new Promise((resolve) => { setTimeout(resolve, 200) })
      expect([started.length, added('claude').length]).toEqual([0, 1])
      over.settle()
      expect(await asked).toEqual({ ok: true })
      expect(started).toHaveLength(1)
    }, SLOW)

    it('not known to be over in time: nothing is signed out, and the account stays', async () => {
      const account = await made()
      const late = async (): Promise<never> => { throw Object.assign(new Error('late'), { code: 'TIMEOUT' }) }
      expect(await folders({ door: { link, endSignIn: late } }).remove(account.id, [])).toEqual({ error: 'SIGN_OUT_FAILED' })
      expect([started, signedIn(account.home), added('claude').length]).toEqual([[], true, 1])
      expect(logged).toEqual(['[accounts] claude sign-out failed · TIMEOUT'])
    })

    it('begun during the logout: it is ended too, before the account goes', async () => {
      const account = await made()
      let finishes: () => Promise<unknown> = async () => undefined
      const { read } = identities()
      const service = folders({ identities: { read: async (...asked) => {
        const identity = await read(...asked)
        finishes = await begins(account)
        return identity
      } } })
      expect(await service.remove(account.id, [])).toEqual({ ok: true })
      expect(await finishes()).toBeNull()
      expect([signedIn(account.home), added('claude')]).toEqual([false, []])
    }, SLOW)
  })

  it('while its setup still comes: it waits for that, and no record of it is left', async () => {
    hasSetup()
    const arrives = held(), reached = held()
    let first = true
    const service = folders({ env: async () => {
      if (first) { first = false; reached.settle(); await arrives.promise }
      return launch
    } })
    const making = service.make('claude', 'one')
    await reached.promise
    const [account] = added('claude')
    const removing = service.remove(account!.id, [])
    await new Promise((resolve) => { setTimeout(resolve, 100) })
    expect(added('claude')).toHaveLength(1)
    arrives.settle()
    expect([await making, await removing]).toEqual([{ account }, { ok: true }])
    expect([existsSync(join(account!.home!, 'CLAUDE.md')), existsSync(setupRecord(account!))]).toEqual([true, false])
  }, SLOW)

  it('logs nothing an engine said, no email and no folder', async () => {
    hasSetup()
    for (const engine of ENGINES) {
      const account = await made(engine)
      writeFileSync(join(account.home, 'fake-logout'), 'fail')
      await folders().remove(account.id, [])
      writeFileSync(join(account.home, 'fake-logout'), '')
      await folders().remove(account.id, [])
    }
    expect(logged).toEqual(ENGINES.flatMap((engine) => [
      expect.stringMatching(new RegExp(`^\\[accounts\\] ${engine} setup · changed \\d+ · \\d+ ms$`)),
      `[accounts] ${engine} sign-out failed · still in · exit 1`,
    ]))
  }, SLOW)
})
