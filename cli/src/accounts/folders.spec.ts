import {
  chmodSync,
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { harnessPath } from '../config/harnessHome.js'
import type { AgentView } from '../core/api.js'
import { LINKED_FILE as CLAUDE_LINKED } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { HISTORY_FOLDERS } from './claudeHistory.js'
import { CODEX_HISTORY_FOLDERS } from './codexHistory.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import { CLAUDE_ENV } from '../lib/engineAccount.js'
import { startEngine, type EngineProcess, type EngineStart } from '../lib/engineProcess.js'
import { ADDING, isAdded } from '../lib/addingAccount.js'
import { EngineSignIns, startEngineLogin, type EngineLogin, type SignInStands } from '../lib/engineSignIn.js'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { answers, silentDisk, VOLUME } from '../testing/silentDisk.js'
import { readSettings } from './files.js'
import { createFolders, type FoldersDeps } from './folders.js'
import { createIdentities } from './identity.js'
import { createAccountStore, linkedFolders, readAccountFolder, type AccountStore } from './store.js'
import { claudeHomeListed } from '../lib/claudeHomes.js'
import type { Account, AccountEngine } from './types.js'
import type { Stays } from './stoppedToDefault.js'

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
  // The history steps' own lines are claudeHistory.spec's and codexHistory.spec's.
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => {
    const said = line.map(String).join(' ')
    if (!/^\[accounts\] (?:claude|codex) history ·/.test(said)) logged.push(said)
  })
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

/** How the last sign-in into an account's folder stands, as the probe service says it for the door. */
async function signInStands(id: string): Promise<SignInStands> {
  const account = await readAccountFolder(data, id, { home, env: async () => ({}) })
  return account ? (await signIns.read({ account: id }, account)).state as SignInStands : 'none'
}

/** Who a folder is signed in as, by the fake engine's own word, under [launch]. */
const identities = () => createIdentities({
  readText: (path) => readSettings(path).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error }),
  env: async () => launch,
  codex: async () => ({ ok: true, at: Date.now(), account: 'account-1', primary: null, secondary: null }),
})
/** The service as it starts, or starts again. */
const folders = (over: Partial<FoldersDeps> = {}) => createFolders({
  store, dataDir: data, home, env: async () => launch, identities: identities(), door: { link, endSignIn, signInStands },
  shellAnswers: async () => true, rows: async () => [],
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
/** What they say in an account: Claude Code's imports the person's own (#5844). */
const SAID = { claude: '@~/.claude/CLAUDE.md\n', codex: 'Be short.' }
function hasSetup(): void {
  for (const engine of ENGINES) {
    mkdirSync(join(home, `.${engine}`), { recursive: true })
    writeFileSync(join(home, `.${engine}`, INSTRUCTIONS[engine]), 'Be short.')
  }
}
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
const setupRecord = ({ id }: Account): string => join(data, 'accounts-setup', `${id}.json`)

/** An account Harness made, signed in. */
async function made(engine: AccountEngine = 'claude', creationId = 'made-1'): Promise<Account & { home: string }> {
  const answer = await folders().make(engine, creationId)
  if ('error' in answer) throw new Error(answer.error)
  signIn(answer.account.home!)
  return answer.account as Account & { home: string }
}
/** A folder of the person's on the list, as an earlier release took one (#5844): the core knows it. */
async function theirs(engine: AccountEngine, folder: string): Promise<Account & { home: string }> {
  const linked = await link(engine, folder)
  if ('error' in linked) throw new Error(String(linked.error))
  await store.look()
  const account = added(engine).find((each) => each.home !== null && realpathSync(each.home) === realpathSync(folder))
  if (!account) throw new Error('not on the list')
  return account as Account & { home: string }
}
/** One of the person's own folders, signed in, on the list. */
async function mine(engine: AccountEngine = 'claude', name = 'mine'): Promise<Account & { home: string }> {
  const folder = join(root, name)
  mkdirSync(folder)
  signIn(folder)
  return theirs(engine, folder)
}
const row = (over: Partial<AgentView>): AgentView => ({ agentId: 'agent-1', engine: 'claude', transcriptPath: null, ...over } as AgentView)
/** No agent, and none taken off an account: a removal as before #5895. */
const NONE = async (): Promise<AgentView[]> => []
const STAYS = async (): Promise<{ stays: Stays[] }> => ({ stays: [] })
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
    expect(readFileSync(join(folder, INSTRUCTIONS[engine]), 'utf8')).toBe(SAID[engine])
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
      ['before its link', (reached) => ({ door: { link: () => { reached(); return never() }, endSignIn, signInStands } })],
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
      expect(readFileSync(join(places('claude'), '1', 'CLAUDE.md'), 'utf8')).toBe(SAID.claude)
    })
  })

  it.each<[string, () => ReturnType<FoldersDeps['door']['link']>, string]>([
    ['refused', async () => ({ error: 'NOT_FOUND' }), 'NOT_FOUND'],
    ['not answered', async () => { throw Object.assign(new Error('late'), { code: 'TIMEOUT' }) }, 'TIMEOUT'],
  ])('a link %s leaves no folder', async (_, answer, code) => {
    expect(await folders({ door: { link: answer, endSignIn, signInStands } }).make('claude', 'one')).toEqual({ error: 'FAILED' })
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
    expect(await folders({ door: { link: put, endSignIn, signInStands } }).make('claude', 'one')).toEqual({ error: 'FAILED' })
    expect(readFileSync(join(places('claude'), '1', 'notes.md'), 'utf8')).toBe('mine')
    // One made before, whose link fails as it is asked for again, keeps its id too.
    const before = await made()
    store = newStore()
    expect(await folders({ door: { link: async () => ({ error: 'NOT_FOUND' }), endSignIn, signInStands } }).make('claude', 'made-1')).toEqual({ error: 'FAILED' })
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
  const service = folders()
  const answers = await Promise.all([service.make('claude', 'one'), service.make('claude', 'two')])
  expect(answers).toEqual([{ account: expect.anything() }, { error: 'TOO_MANY' }])
  await store.look()
  expect([added('claude').length, there('claude')]).toEqual([32, ['1']])
  // One that is there already is no 33rd, however it is asked for.
  expect(await service.make('claude', 'one')).toEqual(answers[0])
  expect(await service.make('codex', 'one')).toMatchObject({ account: { engine: 'codex' } })
}, SLOW)

describe('at a start', () => {
  // One made by 0.7.78 or before keeps its history in its own folder: an agent moved there had none of the person's (#5832).
  it("a Claude account's history joins System default's, and is one with it from then on", async () => {
    const project = (folder: string): string => join(folder, 'projects', '-Users-person-app')
    const source = join(home, '.claude')
    mkdirSync(join(project(source), 'memory'), { recursive: true })
    writeFileSync(join(project(source), 'memory', 'user.md'), 'the person')
    const account = await made()
    // As an earlier release left it: its own folder, not a link.
    rmSync(join(account.home, 'projects'))
    mkdirSync(join(project(account.home), 'memory'), { recursive: true })
    writeFileSync(join(project(account.home), 'memory', 'since.md'), 'learned since the switch')
    writeFileSync(join(project(account.home), 'a-conversation.jsonl'), '{"uuid":"1"}\n')
    await folders().setUpAll()
    expect(readdirSync(join(project(source), 'memory')).sort()).toEqual(['since.md', 'user.md'])
    expect(readFileSync(join(project(source), 'a-conversation.jsonl'), 'utf8')).toBe('{"uuid":"1"}\n')
    expect(realpathSync(join(account.home, 'projects'))).toBe(realpathSync(join(source, 'projects')))
  }, SLOW)

  // One made before #5900 keeps its conversations in its own folder: they move once no agent runs on it.
  it("a Codex account's conversations join System default's once no agent that runs uses it", async () => {
    const rollout = 'sessions/2026/12/22/rollout-2026-12-22T10-00-00-019b0000-0000-7000-8000-000000000001.jsonl'
    const account = await made('codex')
    // As an earlier release left it: its own folder, not a link.
    rmSync(join(account.home, 'sessions'))
    mkdirSync(dirname(join(account.home, rollout)), { recursive: true })
    writeFileSync(join(account.home, rollout), '{"a":1}\n')
    const running = row({ engine: 'codex', agentId: 'running', active: true, codexHome: account.home })
    await folders({ rows: async () => [running] }).setUpAll()
    expect(lstatSync(join(account.home, 'sessions')).isSymbolicLink()).toBe(false)
    await folders({ rows: async () => [{ ...running, active: false }] }).setUpAll()
    expect(readFileSync(join(home, '.codex', rollout), 'utf8')).toBe('{"a":1}\n')
    expect(realpathSync(join(account.home, 'sessions'))).toBe(realpathSync(join(home, '.codex', 'sessions')))
  }, SLOW)
})

describe("a folder of the person's, which an earlier release took as an account", () => {
  it.each(ENGINES)('%s: leaves the list at a start, once, with nothing in it touched, and its agents still resume there', async (engine) => {
    const account = await mine(engine), before = readdirSync(account.home).sort()
    logged = []
    await folders().setUpAll()
    await store.look()
    expect(added(engine)).toEqual([])
    expect([readdirSync(account.home).sort(), signedIn(account.home), started]).toEqual([before, true, []])
    // The core still knows it: a conversation there resumes there (#5751).
    expect(linkedFolders(engine).has(account.home)).toBe(true)
    if (engine === 'claude') expect(claudeHomeListed(account.home, { home })).toBe(true)
    await folders().setUpAll()
    expect(logged.filter((line) => line.includes("folder of the person's"))).toEqual([`[accounts] ${engine} folder of the person's · off the list`])
  }, SLOW)
})

describe('a folder made that nobody signed in to, taken away', () => {
  /** An account that is being added. */
  async function adding(engine: AccountEngine = 'claude', over: Partial<FoldersDeps> = {}): Promise<Account & { home: string }> {
    const answer = await folders(over).make(engine, 'made-1')
    if ('error' in answer) throw new Error(answer.error)
    expect(answer.account.adding).toBe(true)
    return answer.account as Account & { home: string }
  }
  const take = ({ id }: Account, rows: AgentView[] = [], over: Partial<FoldersDeps> = {}) => folders(over).takeUnused(id, rows)
  const stays = ({ home: folder, engine }: Account & { home: string }, isAdding = true): void => {
    expect([existsSync(folder), added(engine).map((account) => account.adding === true)]).toEqual([true, [isAdding]])
  }

  it('claude: the memory its agents wrote stays System default\'s (#5832)', async () => {
    const memory = (folder: string): string => join(folder, 'projects', '-Users-person-app', 'memory')
    mkdirSync(memory(join(home, '.claude')), { recursive: true })
    writeFileSync(join(memory(join(home, '.claude')), 'user.md'), 'the person')
    const account = await adding('claude')
    writeFileSync(join(memory(account.home), 'learned.md'), 'on the account')
    await take(account)
    expect(there('claude')).toEqual([])
    expect(readdirSync(memory(join(home, '.claude'))).sort()).toEqual(['learned.md', 'user.md'])
  }, SLOW)

  it('claude: no file behind its history links goes, each counted before and after (#5844)', async () => {
    const shared = join(home, '.claude')
    for (const part of HISTORY_FOLDERS) {
      mkdirSync(join(shared, part, 'deep', 'deeper'), { recursive: true })
      for (const at of ['a.json', 'deep/b.json', 'deep/deeper/c.json']) writeFileSync(join(shared, part, at), part)
    }
    writeFileSync(join(shared, 'history.jsonl'), '{"display":"x"}\n')
    const count = (): number => readdirSync(shared, { recursive: true }).length
    const before = count()
    const account = await adding('claude')
    for (const part of HISTORY_FOLDERS) expect(lstatSync(join(account.home, part)).isSymbolicLink()).toBe(true)
    writeFileSync(join(account.home, 'projects', 'by-the-account.json'), '{}')
    await take(account)
    expect([there('claude'), count()]).toEqual([[], before + 1])
    for (const part of HISTORY_FOLDERS) expect(readFileSync(join(shared, part, 'deep', 'deeper', 'c.json'), 'utf8')).toBe(part)
  }, SLOW)

  it.each(ENGINES)('%s: the folder, its setup and its record, and what its links lead to stays', async (engine) => {
    hasSetup()
    const mine = join(root, 'my skills')
    mkdirSync(mine)
    writeFileSync(join(mine, 'mine.md'), 'Mine.')
    mkdirSync(join(home, `.${engine}`, 'skills'), { recursive: true })
    symlinkSync(mine, join(home, `.${engine}`, 'skills', 'linked'), 'junction')
    const theirs = join(home, `.${engine}`)
    const before = readdirSync(theirs, { recursive: true }).sort()
    const account = await adding(engine)
    expect(readFileSync(join(account.home, 'skills', 'linked', 'mine.md'), 'utf8')).toBe('Mine.')
    // System default's own skills folder, linked whole (#5844, #5900).
    expect(lstatSync(join(account.home, 'skills')).isSymbolicLink()).toBe(true)
    expect(existsSync(setupRecord(account))).toBe(true)
    await take(account)
    expect([there(engine), added(engine), existsSync(setupRecord(account))]).toEqual([[], [], false])
    expect(readFileSync(join(mine, 'mine.md'), 'utf8')).toBe('Mine.')
    // What linking the history makes there (claudeHistory.ts, codexHistory.ts) is empty, and nothing else changed.
    const history = new Set<string>(engine === 'claude' ? [...HISTORY_FOLDERS, 'history.jsonl'] : CODEX_HISTORY_FOLDERS)
    expect(readdirSync(theirs, { recursive: true, encoding: 'utf8' }).filter((path) => !history.has(path)).sort()).toEqual(before)
    await store.look()
    expect([added(engine), newStore().list(engine).length]).toEqual([[], 1])
    // Nothing is known of it, so the next one starts as if it had never been.
    expect(await adding(engine)).toMatchObject({ number: account.number, name: null })
  }, SLOW)

  // The next one is given the same folder name, and no sign-in into it has been begun.
  it('one that was left: nothing of that is said of the next', async () => {
    const account = await adding()
    await begins(account)
    const over = new Promise((resolve) => { logins[0]!.child.once('close', resolve) })
    logins[0]!.child.kill('SIGKILL')
    await over
    await signIns.read({ operationId: 'op1', account: account.id, cancel: true, left: true }, { engine: 'claude', home: account.home })
    expect(await signInStands(account.id)).toBe('left')
    await take(account)
    expect(there('claude')).toEqual([])
    const next = await adding()
    expect([next.home, await signInStands(next.id)]).toEqual([account.home, 'none'])
  }, SLOW)

  it('cut short before its record went: the next one finishes it', async () => {
    const account = await adding()
    rmSync(account.home, { recursive: true })
    store = newStore()
    await take(account)
    expect(added('claude')).toEqual([])
  })

  // A folder that can't be written to stands in for a file that another program holds.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('cut short by a file that stays: it is being added still, and the next one finishes it', async () => {
    const account = await adding(), held = join(account.home, 'held')
    mkdirSync(held)
    writeFileSync(join(held, 'file'), '')
    chmodSync(held, 0o500)
    await take(account)
    stays(account)
    expect(existsSync(join(account.home, ADDING))).toBe(true)
    chmodSync(held, 0o700)
    await take(account)
    expect([there('claude'), added('claude')]).toEqual([[], []])
  }, SLOW)

  it('a folder that was being added as the service went is still that, and one somebody signed in to since is not', async () => {
    const account = await adding()
    store = newStore()
    await store.look()
    stays(account)
    rmSync(join(account.home, ADDING))
    await store.look()
    stays(account, false)
  })

  describe('never', () => {
    it('one somebody is signed in to', async () => {
      const account = await adding()
      signIn(account.home)
      await take(account)
      stays(account)
    }, SLOW)

    // As on a Mac whose login keychain is locked: Claude Code then says that nobody is signed in.
    it('one whose sign-in ended well, whatever its engine says of it since', async () => {
      const account = await adding()
      const finishes = await begins(account)
      await finishes()
      await vi.waitFor(async () => { expect(await signInStands(account.id)).toBe('done') }, WAIT)
      rmSync(join(account.home, 'fake-account.json'))
      expect(await identities().read(account, true)).toEqual({ state: 'out' })
      await take(account)
      stays(account, false)
      // Nor after a restart, when no sign-in is known of.
      signIns = new EngineSignIns()
      store = newStore()
      await take(account)
      stays(account, false)
    }, SLOW)

    it('one whose sign-in still runs', async () => {
      const account = await adding()
      await begins(account)
      await take(account)
      stays(account)
    }, SLOW)

    it('one whose engine does not say who is signed in', async () => {
      const account = await adding()
      install('claude', '#!/usr/bin/env node\nprocess.exit(3)\n')
      await take(account)
      stays(account)
      expect(logged).toContain('[accounts] claude folder not taken away · not known who is signed in')
    }, SLOW)

    it('one an agent uses, a stopped one too', async () => {
      const account = await adding()
      await take(account, [row({ claudeHome: account.home, active: false })])
      stays(account)
    })

    it('while the login shell says nothing', async () => {
      const account = await adding()
      await take(account, [], { shellAnswers: async () => false })
      stays(account)
    })

    it.each([['elsewhere', () => join(root, 'mine')], ['beside it', () => join(places('claude'), 'mine')]])(
      'another folder, %s, which its path leads to while it is looked at', async (_, at) => {
        const account = await adding(), mine = at()
        let before: string[] = []
        await take(account, [], { shellAnswers: async () => {
          renameSync(account.home, mine)
          writeFileSync(join(mine, 'mine.md'), 'Mine.')
          symlinkSync(mine, account.home, 'junction')
          before = readdirSync(mine)
          return true
        } })
        expect(before).toContain('mine.md')
        expect(readdirSync(mine)).toEqual(before)
        expect(logged.at(-1)).toBe('[accounts] claude folder not taken away · another folder')
      })

    it('one that the shell has as System default since', async () => {
      const account = await adding()
      await take(account, [], { env: async () => ({ ...launch, CLAUDE_CONFIG_DIR: account.home }) })
      stays(account)
    })

    it('one that somebody signed in to while it was looked at', async () => {
      const account = await adding()
      await take(account, [], { door: { link, signInStands, endSignIn: async () => { isAdded(account.home) } } })
      await store.look()
      stays(account, false)
    }, SLOW)

    // As one that Harness made and the person moved.
    it('one the person linked that nobody is signed in to, with the mark in it', async () => {
      const folder = join(root, 'moved')
      mkdirSync(folder)
      writeFileSync(join(folder, ADDING), '')
      const account = await theirs('claude', folder)
      expect(added('claude')[0]).not.toHaveProperty('adding')
      await take(account)
      expect(readdirSync(folder)).toEqual([ADDING])
    })

    it('one the person linked, one that was signed in to once, or System default', async () => {
      const linked = await mine()
      rmSync(join(linked.home, 'fake-account.json'))
      const was = await made()
      await store.setKey(was.id, 'a'.repeat(16))
      rmSync(join(was.home, 'fake-account.json'))
      for (const account of [linked, was, store.list('claude')[0]]) await take(account)
      expect([linked.home, was.home].map((folder) => existsSync(folder))).toEqual([true, true])
      expect(added('claude')).toHaveLength(2)
    }, SLOW)
  })
})

// A sign-in into a new account's folder whose login another added account has already (#5899).
describe('a folder made whose login is another added account\'s, taken away', () => {
  async function adding(engine: AccountEngine): Promise<Account & { home: string }> {
    const answer = await folders().make(engine, 'made-2')
    if ('error' in answer) throw new Error(answer.error)
    return answer.account as Account & { home: string }
  }
  /** One somebody signed in to, and kept. */
  async function kept(engine: AccountEngine): Promise<Account & { home: string }> {
    const account = await made(engine)
    isAdded(account.home)
    await store.look()
    return account
  }

  // Codex's own logout revokes that sign-in alone: a twin of one login stays in and works (Codex 0.175, 2026-12-22). Claude
  // Code's sign-in goes from this computer alone where that can be done: a file in its folder. On a Mac it is in the
  // keychain, which only its own logout clears.
  it.each<[AccountEngine, NodeJS.Platform, string[] | null]>([
    ['codex', 'darwin', LOGOUT.codex],
    ['codex', 'linux', LOGOUT.codex],
    ['claude', 'darwin', LOGOUT.claude],
    ['claude', 'linux', null],
    ['claude', 'win32', null],
  ])('%s on %s: its sign-in goes, its folder, setup and record go, and the account it is the same as stays', async (engine, platform, logout) => {
    hasSetup()
    const other = await kept(engine), account = await adding(engine)
    signIn(account.home)
    expect(await folders({ platform }).takeTwin(account.id)).toBe(true)
    expect(started.map(({ args }) => args)).toEqual(logout ? [logout] : [])
    if (logout) expect([started[0]!.env?.[VARIABLE[engine]], started[0]!.env?.CODEX_REVOKE_TOKEN_URL_OVERRIDE]).toEqual([account.home, undefined])
    expect([existsSync(account.home), existsSync(setupRecord(account)), signedIn(other.home)]).toEqual([false, false, true])
    await store.look()
    expect(added(engine).map(({ id }) => id)).toEqual([other.id])
  }, SLOW)

  it('claude: no file behind its history links goes, each counted before and after', async () => {
    const shared = join(home, '.claude')
    for (const part of HISTORY_FOLDERS) {
      mkdirSync(join(shared, part, 'deep'), { recursive: true })
      writeFileSync(join(shared, part, 'deep', 'c.json'), part)
    }
    const count = (): number => readdirSync(shared, { recursive: true }).length
    await kept('claude')
    const before = count(), account = await adding('claude')
    for (const part of HISTORY_FOLDERS) expect(lstatSync(join(account.home, part)).isSymbolicLink()).toBe(true)
    signIn(account.home)
    expect(await folders({ platform: 'darwin' }).takeTwin(account.id)).toBe(true)
    expect([existsSync(account.home), count()]).toEqual([false, before])
  }, SLOW)

  it.each<[string, () => Promise<Account>]>([
    ['one somebody kept', () => kept('claude')],
    ['one nobody has', async () => ({ id: 'nobody' }) as Account],
  ])('%s is never taken', async (_, which) => {
    const account = await which()
    expect(await folders().takeTwin(account.id)).toBe(false)
    expect(started).toEqual([])
  })

  it('one whose sign-out fails stays', async () => {
    await kept('claude')
    const account = await adding('claude')
    signIn(account.home)
    // The login shell says nothing, so no sign-out can run: no clock races the logout.
    expect(await folders({ shellAnswers: async () => false }).takeTwin(account.id)).toBe(false)
    expect([existsSync(account.home), signedIn(account.home)]).toEqual([true, true])
  })
})

describe('an account removed', () => {
  it('is not found for System default, and for an id nobody has', async () => {
    const { id } = await mine()
    await folders().remove(id, NONE, STAYS)
    for (const each of [store.list('claude')[0]!.id, store.list('codex')[0]!.id, id, 'nobody', '']) expect(await folders().remove(each, NONE, STAYS)).toEqual({ error: 'NOT_FOUND' })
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
        expect(await folders().remove(account.id, async () => rows, STAYS)).toEqual({ error: 'IN_USE', agents: ['running', 'stopped'] })
        expect([started, ended, signedIn(account.home), added('claude').length]).toEqual([[], [], true, 1])
      })

    // Its conversation's file is System default's, by the link: the home its path names is the one it runs in (#5900).
    it.each(ENGINES)('%s: by the home its conversation\'s path names, where that conversation is System default\'s', async (engine) => {
      const account = await made(engine)
      const [folder, file] = engine === 'codex' ? ['sessions', 'sessions/2026/12/22/r.jsonl'] : ['projects', 'projects/p/s.jsonl']
      mkdirSync(join(root, 'shared', folder), { recursive: true })
      rmSync(join(account.home, folder), { recursive: true, force: true })
      symlinkSync(join(root, 'shared', folder), join(account.home, folder), 'junction')
      mkdirSync(dirname(join(account.home, file)), { recursive: true })
      writeFileSync(join(account.home, file), '{}')
      const rows = [row({ engine, agentId: 'running', active: true, transcriptPath: join(account.home, file) })]
      expect(await folders().remove(account.id, async () => rows, STAYS)).toEqual({ error: 'IN_USE', agents: ['running'] })
    })

    it.each(ENGINES)('%s: one that runs and says no home at all may be on it', async (engine) => {
      const account = await made(engine)
      expect(await folders().remove(account.id, async () => [row({ engine, agentId: 'running', active: true })], STAYS)).toEqual({ error: 'IN_USE', agents: ['running'] })
    })

    // The accounts service moves them to System default first (services/accounts.ts, #5895).
    it('they are taken off it first, and those still on it then hold it', async () => {
      const account = await made()
      let rows = [row({ agentId: 'running', claudeHome: account.home, active: true }), row({ agentId: 'stopped', claudeHome: account.home, active: false }), row({ agentId: 'other' })]
      const given: string[][] = []
      const leave = async (to: { id: string }, on: readonly AgentView[]) => {
        expect(to.id).toBe(account.id)
        given.push(on.map(({ agentId }) => agentId))
        rows = rows.map((each) => each.agentId === 'stopped' ? { ...each, claudeHome: null } : each)
        return { stays: [] }
      }
      expect(await folders().remove(account.id, async () => rows, leave)).toEqual({ error: 'IN_USE', agents: ['running'] })
      expect(given).toEqual([['running', 'stopped']])
      expect([started, signedIn(account.home)]).toEqual([[], true])
      // What it answers stops the removal there.
      const stays = { error: 'AGENT_STAYS', agents: [{ agentId: 'running', why: 'working' }] }
      expect(await folders().remove(account.id, async () => rows, async () => stays)).toEqual(stays)
      expect([started, added('claude').length]).toEqual([[], 1])
      rows = []
      expect(await folders().remove(account.id, async () => rows, leave)).toEqual({ ok: true, stays: [] })
      expect(given.at(-1)).toEqual([])
    }, SLOW)

    // A stopped one it leaves where it is never holds it, nor one that runs by then, which does (#5895).
    it('the stopped ones it leaves where they are do not hold it, and are said with ok', async () => {
      const account = await made()
      let rows = [row({ agentId: 'kept', claudeHome: account.home, active: false }), row({ agentId: 'resumed', claudeHome: account.home, active: false })]
      const left: Stays[] = [{ agentId: 'kept', why: 'history_apart', files: ['/f.jsonl'] }, { agentId: 'resumed', why: 'running', files: [] }]
      const leave = async () => { rows = rows.map((each) => each.agentId === 'resumed' ? { ...each, active: true } : each); return { stays: left } }
      expect(await folders().remove(account.id, async () => rows, leave)).toEqual({ error: 'IN_USE', agents: ['resumed'] })
      rows = rows.filter(({ agentId }) => agentId === 'kept')
      expect(await folders().remove(account.id, async () => rows, leave)).toEqual({ ok: true, stays: [left[0]] })
    }, SLOW)

    it('an agent of the other engine, on System default or beside it, is none of them', async () => {
      const account = await mine()
      const rows = [row({ engine: 'codex', codexHome: account.home }), row({ claudeHome: `${account.home}-2` }), row({ transcriptPath: join(home, '.claude', 'projects', 'p', 's.jsonl') })]
      expect(await folders().remove(account.id, async () => rows, STAYS)).toEqual({ ok: true, stays: [] })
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

    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect(started.map(({ args }) => args)).toEqual([LOGOUT[engine]])
    const { env = {} } = started[0]!
    expect(env[VARIABLE[engine]]).toBe(account.home)
    expect(Object.keys(env).filter((name) => CLAUDE_ENV.includes(name.toUpperCase()))).toEqual([])
    expect([signedIn(account.home), signedIn(other.home)]).toEqual([false, true])
    expect(added(engine).map(({ id }) => id)).toEqual([other.id])
    expect(readdirSync(account.home)).toEqual(before)
    expect([existsSync(conversation), existsSync(setupRecord(account)), existsSync(setupRecord(other))]).toEqual([true, false, true])
    // No new one is ever put there.
    expect(await folders().make(engine, 'made-3')).toMatchObject({ account: { home: join(places(engine), '3') } })
  }, SLOW)

  it.each(ENGINES)('%s, in the person\'s own folder: signed out nowhere, and its sign-in is left alone', async (engine) => {
    const account = await mine(engine)
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([started, ended, signedIn(account.home), added(engine)]).toEqual([[], [], true, []])
  })

  // A logout can outlast an app's wait, and the app then asks again.
  it('asked twice at once: one logout, and both hear how it went', async () => {
    const account = await made(), service = folders()
    expect(await Promise.all([service.remove(account.id, NONE, STAYS), service.remove(account.id, NONE, STAYS)])).toEqual([{ ok: true, stays: [] }, { ok: true, stays: [] }])
    expect(started).toHaveLength(1)
    expect(await service.remove(account.id, NONE, STAYS)).toEqual({ error: 'NOT_FOUND' })
  }, SLOW)

  it('the one in use: new agents are on System default', async () => {
    const account = await made()
    await store.use('claude', account.id)
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect(store.picked('claude').account.home).toBeNull()
  }, SLOW)

  it('whose folder is gone: with no logout', async () => {
    const account = await made()
    rmSync(account.home, { recursive: true })
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([started, ended, added('claude')]).toEqual([[], [], []])
  })

  it.each<[string, AccountEngine, string, boolean]>([
    ['exits 0, still signed in', 'claude', 'kept', false], ['exits 0, still signed in', 'codex', 'kept', false],
    ['exits 1, still signed in', 'claude', 'fail', false], ['exits 1, still signed in', 'codex', 'fail', false],
    ['exits 1, signed out', 'claude', 'removed', true], ['exits 1, signed out', 'codex', 'removed', true],
  ])('a logout that %s: what the engine says of the folder afterwards counts (%s, %s)', async (_, engine, how, gone) => {
    const account = await made(engine)
    writeFileSync(join(account.home, 'fake-logout'), how)
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual(gone ? { ok: true, stays: [] } : { error: 'SIGN_OUT_FAILED' })
    expect([added(engine).length, signedIn(account.home), started.length]).toEqual(gone ? [0, false, 1] : [1, true, 1])
    expect(logged).toEqual(gone ? [] : [`[accounts] ${engine} sign-out failed · still in · exit ${how === 'kept' ? 0 : 1}`])
  }, SLOW)

  it('a logout that hangs: the account stays once its time is over', async () => {
    const account = await made()
    writeFileSync(join(account.home, 'fake-logout'), 'hang')
    expect(await folders({ logoutMs: 500 }).remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
    expect([added('claude').length, signedIn(account.home)]).toEqual([1, true])
    expect(logged).toEqual([
      expect.stringMatching(/^\[engine\] claude command left running after 1 s · pid \d+$/),
      '[accounts] claude sign-out failed · still in · still running',
    ])
  }, SLOW)

  // The core gives a service 30 s to answer: past it the app would hear that the accounts don't answer at all.
  it('a sign-out that is not over in its time, whatever it waits for: answered as failed, and the account stays', async () => {
    const account = await made()
    const waits = { link, signInStands, endSignIn: () => new Promise<never>(() => {}) }
    expect(await folders({ door: waits, signOutMs: 50 }).remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
    expect([added('claude').length, signedIn(account.home), started.length]).toEqual([1, true, 0])
    expect(logged).toEqual(['[accounts] claude sign-out failed · not over in its time'])
    // Its turn is free again.
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
  }, SLOW)

  // System default may be this very folder, by what the shell alone sets.
  it('while the login shell says nothing: nothing is signed out, and the account stays', async () => {
    const account = await made()
    expect(await folders({ shellAnswers: async () => false }).remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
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
    expect(await folders(shell).remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
    expect([signedIn(account.home), added('claude')]).toEqual([true, [account]])
    expect(logged).toEqual(['[accounts] claude sign-out failed · FOLDER_CHANGED'])
  }, SLOW)

  it('while another account is on a disk that does not answer: it is signed out and goes all the same', async () => {
    const account = await made(), other = await mine()
    silentDisk.path = other.home
    const all = identities()
    void all.read(other)
    expect(await folders({ identities: all, signOutMs: 10_000 }).remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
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
    expect(await folders().remove(account.id, async () => rows, STAYS)).toEqual({ ok: true, stays: [] })
    expect(silentDisk.asked).toHaveLength(1)
  })

  it('whose sign-in nobody can tell after it: the account stays', async () => {
    const account = await made()
    // Signed in, with no email to tell whose it is.
    signIn(account.home, {})
    writeFileSync(join(account.home, 'fake-logout'), 'kept')
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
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
      expect(await folders().remove(account.id, NONE, STAYS)).toEqual(code ? { error: 'SIGN_OUT_FAILED' } : { ok: true, stays: [] })
      expect([added('claude').length, signedIn(account.home)]).toEqual([code, code === 1])
      expect(started.map(({ env }) => env!.ANTHROPIC_API_KEY)).toEqual([undefined])
    }, SLOW)
  })

  describe('never signs out another folder', () => {
    /** What [account]'s folder is swapped for while its sign-ins are being ended. */
    const swapped = (account: { home: string }, other: string) => folders({ door: { link, signInStands, endSignIn: async () => {
      renameSync(account.home, `${account.home}-was`)
      symlinkSync(other, account.home, 'junction')
    } } })

    it('the person\'s, linked from inside Harness\'s own', async () => {
      const own = join(root, 'mine'), way = join(places('claude'), '1')
      mkdirSync(own); signIn(own); mkdirSync(places('claude'), { recursive: true })
      symlinkSync(own, way, 'junction')
      const account = await theirs('claude', way)
      expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
      expect([started, signedIn(own)]).toEqual([[], true])
    })

    it.each(['System default', 'the person\'s'])('%s, which the folder leads to since it was looked at', async (whose) => {
      const account = await made(), other = whose === 'System default' ? join(home, '.claude') : join(root, 'mine')
      mkdirSync(other, { recursive: true }); signIn(other)
      expect(await swapped(account, other).remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
      expect([started, signedIn(other)]).toEqual([[], true])
    })

    it('System default, when the shell names one Harness made', async () => {
      const account = await made()
      launch.CLAUDE_CONFIG_DIR = account.home
      expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
      expect([started, signedIn(account.home), added('claude').length]).toEqual([[], true, 1])
    })
  })

  describe('while somebody signs in there', () => {
    it('its browser finishes it after the remove was asked: nobody is signed in there', async () => {
      const account = await made()
      rmSync(join(account.home, 'fake-account.json'))
      const finishes = await begins(account)
      const asked = folders().remove(account.id, NONE, STAYS)
      const [answer] = await Promise.all([asked, vi.waitFor(async () => { expect(await finishes()).toBeNull() }, WAIT)])
      expect(answer).toEqual({ ok: true, stays: [] })
      expect(await finishes()).toBeNull()
      expect([signedIn(account.home), added('claude')]).toEqual([false, []])
    }, SLOW)

    it('is over before the logout starts', async () => {
      const account = await made(), over = held()
      const service = folders({ door: { link, signInStands, endSignIn: () => over.promise } })
      const asked = service.remove(account.id, NONE, STAYS)
      await new Promise((resolve) => { setTimeout(resolve, 200) })
      expect([started.length, added('claude').length]).toEqual([0, 1])
      over.settle()
      expect(await asked).toEqual({ ok: true, stays: [] })
      expect(started).toHaveLength(1)
    }, SLOW)

    it('not known to be over in time: nothing is signed out, and the account stays', async () => {
      const account = await made()
      const late = async (): Promise<never> => { throw Object.assign(new Error('late'), { code: 'TIMEOUT' }) }
      expect(await folders({ door: { link, signInStands, endSignIn: late } }).remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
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
      expect(await service.remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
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
    const removing = service.remove(account!.id, NONE, STAYS)
    await new Promise((resolve) => { setTimeout(resolve, 100) })
    expect(added('claude')).toHaveLength(1)
    arrives.settle()
    expect([await making, await removing]).toEqual([{ account }, { ok: true, stays: [] }])
    expect([existsSync(join(account!.home!, 'CLAUDE.md')), existsSync(setupRecord(account!))]).toEqual([true, false])
  }, SLOW)

  it('logs nothing an engine said, no email and no folder', async () => {
    hasSetup()
    for (const engine of ENGINES) {
      const account = await made(engine)
      writeFileSync(join(account.home, 'fake-logout'), 'fail')
      await folders().remove(account.id, NONE, STAYS)
      writeFileSync(join(account.home, 'fake-logout'), '')
      await folders().remove(account.id, NONE, STAYS)
    }
    expect(logged).toEqual(ENGINES.flatMap((engine) => [
      expect.stringMatching(new RegExp(`^\\[accounts\\] ${engine} setup · changed \\d+ · \\d+ ms$`)),
      `[accounts] ${engine} sign-out failed · still in · exit 1`,
    ]))
  }, SLOW)
})

describe('is counted as it ends (#5944)', () => {
  let counts: string[] = []
  beforeEach(() => { counts = [] })
  const counting = (over: Partial<FoldersDeps> = {}) => folders({
    addEnded: (engine, end) => { counts.push(`${engine} ${end}`) },
    removeEnded: (engine, end) => { counts.push(`${engine} ${end}`) },
    ...over,
  })
  /** An account Harness made whose folder is gone, so that a remove wants no logout. */
  async function gone(): Promise<Account & { home: string }> {
    const account = await made()
    rmSync(account.home, { recursive: true })
    return account
  }

  it('an add made once: ok, and the same creationId again counts nothing', async () => {
    const service = counting()
    await service.make('claude', 'c1')
    await service.make('claude', 'c1')
    expect(counts).toEqual(['claude ok'])
  })

  it('the same add asked twice at once counts once', async () => {
    const service = counting()
    await Promise.all([service.make('claude', 'c1'), service.make('claude', 'c1')])
    expect(counts).toEqual(['claude ok'])
  })

  it('an add with 32 already: too_many', async () => {
    for (let i = 1; i <= 32; i++) {
      mkdirSync(join(root, `linked-${i}`))
      linkClaudeProfile(join(root, `linked-${i}`), MACHINE)
    }
    expect(await counting().make('claude', 'c1')).toEqual({ error: 'TOO_MANY' })
    expect(counts).toEqual(['claude too_many'])
  })

  it.each<[string, FoldersDeps['door']['link']]>([
    ['refused', async () => ({ error: 'NOT_FOUND' })],
    ['throws', async () => { throw new Error('gone') }],
  ])('an add whose folder is not linked, as its link %s: failed', async (_, answer) => {
    expect(await counting({ door: { link: answer, endSignIn, signInStands } }).make('codex', 'c1')).toEqual({ error: 'FAILED' })
    expect(counts).toEqual(['codex failed'])
  })

  it('a remove: ok; in use: in_use; a sign-out that failed: failed; one that is none: nothing', async () => {
    const used = await made('claude', 'used'), failing = await made('claude', 'failing'), removed = await gone()
    const on = [row({ claudeHome: used.home })]
    expect(await counting().remove(used.id, async () => on, STAYS)).toMatchObject({ error: 'IN_USE' })
    expect(await counting({ shellAnswers: async () => false }).remove(failing.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
    expect(await counting().remove(removed.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect(await counting().remove('nobody', NONE, STAYS)).toEqual({ error: 'NOT_FOUND' })
    expect(counts).toEqual(['claude in_use', 'claude failed', 'claude ok'])
  })

  // #5895: a running agent that can't leave it now holds it as one on it does; a refusal of another kind is failed.
  it('a remove its agents can\'t leave now: in_use; one its leave refuses otherwise: failed', async () => {
    const held = await made('claude', 'held'), refused = await made('claude', 'refused')
    const staying = { error: 'AGENT_STAYS', agents: [{ agentId: 'a1', why: 'working' }] }
    expect(await counting().remove(held.id, NONE, async () => staying)).toEqual(staying)
    expect(await counting().remove(refused.id, NONE, async () => ({ error: 'UNSUPPORTED' }))).toEqual({ error: 'UNSUPPORTED' })
    expect(counts).toEqual(['claude in_use', 'claude failed'])
  })

  it('the same remove asked twice at once counts once', async () => {
    const { id } = await gone(), service = counting()
    expect(await Promise.all([service.remove(id, NONE, STAYS), service.remove(id, NONE, STAYS)])).toEqual([{ ok: true, stays: [] }, { ok: true, stays: [] }])
    expect(counts).toEqual(['claude ok'])
  })

  it('a remove that throws once its account is found: failed, and it still throws; one that throws before: nothing', async () => {
    const { id } = await gone()
    const broken = Object.assign(new Error('full'), { code: 'ENOSPC' })
    await expect(counting({ store: { ...store, look: async () => { throw broken } } }).remove(id, NONE, STAYS)).rejects.toBe(broken)
    expect(counts).toEqual([])
    await expect(counting({ store: { ...store, remove: async () => { throw broken } } }).remove(id, NONE, STAYS)).rejects.toBe(broken)
    expect(counts).toEqual(['claude failed'])
  })
})
