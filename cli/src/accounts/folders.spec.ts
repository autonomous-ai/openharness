import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { harnessPath } from '../config/harnessHome.js'
import type { AgentView } from '../core/api.js'
import { LINKED_FILE as CLAUDE_LINKED } from '../lib/claudeHomes.js'
import { linkClaudeProfile, unlinkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { HISTORY_FOLDERS } from './claudeHistory.js'
import { CODEX_HISTORY_FOLDERS } from './codexHistory.js'
import { linkCodexProfile, unlinkCodexProfile } from '../lib/codexProfiles.js'
import { CLAUDE_ENV } from '../lib/engineAccount.js'
import { startEngine, type EngineProcess, type EngineStart } from '../lib/engineProcess.js'
import { ADDING, isAdded } from '../lib/addingAccount.js'
import { EngineSignIns, startEngineLogin, type EngineLogin, type SignInStands } from '../lib/engineSignIn.js'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { answers, silentDisk, VOLUME } from '../testing/silentDisk.js'
import { readSettings } from './files.js'
import { REMOVAL_LIMITS, removeFolder } from './folderRemoval.js'
import { createFolders, type Folders, type FoldersDeps } from './folders.js'
import { createIdentities } from './identity.js'
import { createProfileLists, type ProfileListFunctions } from './profileLists.js'
import { createAccountStore, linkedFolders, readAccountFolder, type AccountStore } from './store.js'
import { claudeHomeListed } from '../lib/claudeHomes.js'
import { accountKey } from '../lib/quotaReports.js'
import type { Account, AccountEngine } from './types.js'
import { moveStoppedToDefault, type Stays } from './stoppedToDefault.js'
import { unlinkHarnessLinks } from './harnessLinks.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))

// The end-to-end harness is outside tsconfig's rootDir (src), so it is loaded untyped, as fakeEngineAccounts.spec.ts does.
const { fakeEngineShim } = await import('../../e2e/harness/daemon.js' as string) as {
  fakeEngineShim: (name: AccountEngine, config: Record<string, unknown>) => string
}

const ENGINES = ['claude', 'codex'] as const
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

const newStore = (): AccountStore => createAccountStore(data, { now: Date.now, home, env: async () => ({}) })

/** The lists' answer to a link, by the code they link with. */
async function link(engine: AccountEngine, path: string) {
  const linked = engine === 'claude' ? await linkClaudeProfile(path) : await linkCodexProfile(path)
  return 'error' in linked ? linked : { path: 'profile' in linked ? linked.profile.path : linked.path }
}
/** And to an unlink. */
async function unlink(engine: AccountEngine, path: string): Promise<void> {
  await (engine === 'claude' ? unlinkClaudeProfile(path) : unlinkCodexProfile(path))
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
  store, dataDir: data, home, env: async () => launch, identities: identities(), door: { endSignIn, signInStands }, lists: { link, unlink },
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
/** Every file and link under [folder] by its path, read here following no link: a file's text, a link's own text. */
function contents(folder: string, under = ''): Record<string, string> {
  const found: Record<string, string> = {}
  for (const entry of readdirSync(join(folder, under), { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name, at = join(folder, path)
    if (entry.isSymbolicLink()) found[path] = `-> ${readlinkSync(at)}`
    else if (entry.isDirectory()) Object.assign(found, contents(folder, path))
    else found[path] = readFileSync(at, 'utf8')
  }
  return found
}
/** How many links are under [folder], by the same look. */
const linksUnder = (folder: string): number => Object.values(contents(folder)).filter((each) => each.startsWith('-> ')).length
const listed = (engine: AccountEngine, path: string): boolean => linkedFolders(engine).has(path)
/** The walk as it is, with each call noted: how many logouts had started by then. */
function walks(): { calls: number[]; removeFolder: typeof removeFolder } {
  const calls: number[] = []
  return { calls, removeFolder: (...asked) => { calls.push(started.length); return removeFolder(...asked) } }
}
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

  // Harness counts its folders up by one (store.ts `lastNumber`). A number past any it gives is a folder named by hand, or a
  // file written wrong: counted from, the next number would soon be one past where numbers are told apart, and a make
  // would look for a free one for ever, holding every make and Remove behind it.
  it.each<[string, () => Promise<number>]>([
    ['a folder named by hand and linked', async () => {
      const path = join(places('claude'), String(Number.MAX_SAFE_INTEGER))
      mkdirSync(path, { recursive: true })
      await link('claude', path)
      return 1
    }],
    ['its file', async () => {
      await made()
      const file = join(data, 'accounts.json')
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')) as object, lastNumbers: { claude: Number.MAX_SAFE_INTEGER, codex: 0 } }))
      return 2
    }],
  ])('a number past any Harness gives, from %s, is not counted from', async (_, given) => {
    const next = await given()
    store = newStore()
    for (const number of [next, next + 1]) {
      expect(await folders().make('claude', `next-${number}`)).toMatchObject({ account: { home: join(places('claude'), String(number)) } })
    }
  })

  it('asked again once the service has started again: the same account', async () => {
    const before = await made()
    store = newStore()
    expect(await folders().make('claude', 'made-1')).toMatchObject({ account: { id: before.id, home: before.home } })
    expect(there('claude')).toEqual([basename(before.home)])
    expect(signedIn(before.home)).toBe(true)
  })

  // A walk the service went during leaves the folder under its private name (folderRemoval.ts), the file that says which
  // request made it still in it. That folder is a start's to finish, never an account's.
  it('asked again once its folder was left under the private name of a walk: a new folder', async () => {
    const before = await made()
    renameSync(before.home, join(places('claude'), '.removing-1-0123456789abcdef'))
    store = newStore()
    expect(await folders().make('claude', 'made-1')).toMatchObject({ account: { home: join(places('claude'), '2') } })
    expect(listed('claude', join(places('claude'), '.removing-1-0123456789abcdef'))).toBe(false)
  })

  describe('by a service that went before it was done', () => {
    const never = () => new Promise<never>(() => {})
    it.each<[string, (reached: () => void) => Partial<FoldersDeps>]>([
      ['before its link', (reached) => ({ lists: { link: () => { reached(); return never() }, unlink } })],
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

  it.each<[string, () => ReturnType<FoldersDeps['lists']['link']>, string]>([
    ['refused', async () => ({ error: 'NOT_FOUND' }), 'NOT_FOUND'],
    ['not answered', async () => { throw Object.assign(new Error('late'), { code: 'TIMEOUT' }) }, 'TIMEOUT'],
  ])('a link %s leaves no folder', async (_, answer, code) => {
    expect(await folders({ lists: { link: answer, unlink } }).make('claude', 'one')).toEqual({ error: 'FAILED' })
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
    expect(await folders({ lists: { link: put, unlink } }).make('claude', 'one')).toEqual({ error: 'FAILED' })
    expect(readFileSync(join(places('claude'), '1', 'notes.md'), 'utf8')).toBe('mine')
    // One made before, whose link fails as it is asked for again, keeps its id too.
    const before = await made()
    store = newStore()
    expect(await folders({ lists: { link: async () => ({ error: 'NOT_FOUND' }), unlink } }).make('claude', 'made-1')).toEqual({ error: 'FAILED' })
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
    await linkClaudeProfile(join(root, `linked-${i}`))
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

  // While Harness ran with an account's folder as System default, one added then was linked through it (#6416).
  it.each(ENGINES.flatMap((engine) => [[engine, 'a start'], [engine, 'a Remove']] as const))("%s: an account linked through another's folder is linked straight at %s, and one of the person's own is left", async (engine, at) => {
    const names = engine === 'claude' ? ['projects', 'todos'] : [...CODEX_HISTORY_FOLDERS], [conversations] = names
    const first = await made(engine, 'first'), second = await made(engine, 'second')
    const theirs = join(root, 'theirs'), source = join(home, `.${engine}`)
    mkdirSync(theirs)
    await (engine === 'claude' ? linkClaudeProfile : linkCodexProfile)(theirs)
    for (const name of names) {
      rmSync(join(second.home, name))
      for (const folder of [second.home, theirs]) symlinkSync(join(first.home, name), join(folder, name), 'junction')
    }
    const ends = (folder: string) => names.map((name) => readlinkSync(join(folder, name)).replace(/[\\/]$/, ''))
    const through = names.map((name) => join(first.home, name)), straight = names.map((name) => join(source, name))
    writeFileSync(join(source, conversations!, 'one.jsonl'), 'one')
    // One the core says is stopped may run: it says so of each until it has looked, right after its start.
    const running = row({ engine, agentId: 'running', active: false, [`${engine}Home`]: second.home })
    await folders({ rows: async () => [running] }).setUpAll()
    expect(ends(second.home)).toEqual(through)
    if (at === 'a start') await folders().setUpAll()
    else expect(await folders({ rows: async () => [running] }).remove(first.id, async () => [{ ...running, active: true }], STAYS)).toMatchObject({ ok: true })
    expect([ends(second.home), ends(theirs)]).toEqual([straight, through])
    if (at === 'a start') rmSync(first.home, { recursive: true })
    expect(existsSync(first.home)).toBe(false)
    expect(readFileSync(join(second.home, conversations!, 'one.jsonl'), 'utf8')).toBe('one')
  }, SLOW)

  it.each(ENGINES)("%s: a folder of the person's taken off the list, which loses Harness's links: an account linked through it keeps its history", async (engine) => {
    const name = engine === 'claude' ? 'projects' : 'sessions', source = join(home, `.${engine}`)
    const folder = join(root, 'theirs')
    mkdirSync(folder)
    const account = await made(engine), its = await theirs(engine, folder)
    mkdirSync(join(source, name), { recursive: true })
    rmSync(join(account.home, name))
    symlinkSync(join(source, name), join(folder, name), 'junction')
    symlinkSync(join(folder, name), join(account.home, name), 'junction')
    expect(await folders().remove(its.id, NONE, STAYS)).toMatchObject({ ok: true })
    expect(realpathSync(join(account.home, name))).toBe(realpathSync(join(source, name)))
    expect(readlinkSync(join(account.home, name)).replace(/[\\/]$/, '')).toBe(join(source, name))
  }, SLOW)

  // An earlier release left a history in the account's own folder, and an account added then was linked to it there (#6416).
  it.each(ENGINES.flatMap((engine) => [[engine, 'goes'], [engine, 'stays']] as const))("%s: an account whose folder holds another one's history %s, the history to System default's first, and neither with an agent left there", async (engine, way) => {
    const name = engine === 'claude' ? 'projects' : 'sessions'
    const first = await made(engine, 'first'), second = await made(engine, 'second')
    for (const folder of [first.home, second.home]) rmSync(join(folder, name))
    mkdirSync(join(first.home, name)); writeFileSync(join(first.home, name, 'one.jsonl'), 'one')
    symlinkSync(join(first.home, name), join(second.home, name), 'junction')
    if (way === 'goes') {
      expect(await folders().remove(first.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
      expect([existsSync(first.home), readFileSync(join(second.home, name, 'one.jsonl'), 'utf8')]).toEqual([false, 'one'])
      expect(readlinkSync(join(second.home, name)).replace(/[\\/]$/, '')).toBe(join(home, `.${engine}`, name))
      return
    }
    const left = { agentId: 'left', why: 'other_copy' as const, files: [join(first.home, name, 'one.jsonl')] }
    expect(await folders().remove(first.id, NONE, async () => ({ stays: [left] }))).toEqual({ error: 'FOLDER_NOT_REMOVED' })
    expect([signedIn(first.home), lstatSync(join(first.home, name)).isDirectory(), readFileSync(join(second.home, name, 'one.jsonl'), 'utf8'), added(engine).length])
      .toEqual([true, true, 'one', 2])
  }, SLOW)

  // The service went between the two steps of that move: the folder is aside, and the link to it leads nowhere for now (#6416).
  it.each(ENGINES)("%s: a Remove goes on with a history whose move was cut short, and the other one's link leads to it", async (engine) => {
    const [name, aside] = engine === 'claude' ? ['projects', 'projects.harness-merge'] : ['sessions', 'sessions.harness-aside']
    const first = await made(engine, 'first'), second = await made(engine, 'second')
    for (const folder of [first.home, second.home]) rmSync(join(folder, name))
    mkdirSync(join(first.home, aside)); writeFileSync(join(first.home, aside, 'one.jsonl'), 'one')
    symlinkSync(join(first.home, name), join(second.home, name), 'junction')
    expect(await folders().remove(first.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([existsSync(first.home), readFileSync(join(second.home, name, 'one.jsonl'), 'utf8')]).toEqual([false, 'one'])
  }, SLOW)

  // Once a folder of the person's on the list, System default's own is on record still, though no account's (#6416).
  it.each(ENGINES)("%s: a link straight to System default's folder is not taken for one through an account that folder once was", async (engine) => {
    const source = join(home, `.${engine}`), { homes } = store
    await made(engine)
    store.homes = (each) => new Set([...homes(each), source])
    logged.length = 0
    await folders().setUpAll()
    expect(logged.filter((line) => line.includes('history links'))).toEqual([])
  }, SLOW)

  // The step begins with its look at the history: a Remove that came then went on as if no setup came, and the setup wrote
  // into the folder as it was deleted.
  it('a Remove while its history is still looked at waits for the whole setup step', async () => {
    hasSetup()
    const account = await made(), looked = held(), looking = held<boolean>()
    let setUpOver = false, overAtRemove: boolean | undefined
    const service = folders({
      isShared: async () => { looked.settle(); return looking.promise },
      // The Remove's first look at the login shell is its first step after that wait.
      shellAnswers: async () => { overAtRemove ??= setUpOver; return true },
    })
    const setting = service.setUpAll().then(() => { setUpOver = true })
    await looked.promise
    // Its last look before that wait, at where its agents are, is held: once it has answered, and a look after it has too,
    // the Remove is past that wait or in it.
    const leave = async (): Promise<{ stays: Stays[] }> => {
      Object.assign(silentDisk, { path: account.home, asks: ['realpath'] })
      return { stays: [] }
    }
    const removing = service.remove(account.id, NONE, leave)
    await vi.waitFor(() => { expect(silentDisk.asked).toHaveLength(1) }, WAIT)
    await answers()
    await stat(root)
    looking.settle(false)
    expect(await removing).toEqual({ ok: true, stays: [] })
    await setting
    expect(overAtRemove).toBe(true)
    expect([existsSync(account.home), existsSync(setupRecord(account))]).toEqual([false, false])
  }, SLOW)

  // The other way round: a step that came once the Remove was past its wait wrote into the folder it deletes, and a
  // record written after the Remove forgot its own would be the next account's at that path, which has its id.
  it('an account a Remove is taking off gets no setup step', async () => {
    hasSetup()
    const account = await made(), walking = held(), walked = held()
    // As an earlier release left it: its setup not brought.
    rmSync(setupRecord(account))
    const service = folders({
      isShared: async () => false,
      removeFolder: async (...asked) => {
        walked.settle()
        await walking.promise
        return removeFolder(...asked)
      },
    })
    const removing = service.remove(account.id, NONE, STAYS)
    await walked.promise
    await service.setUpAll()
    expect(existsSync(setupRecord(account))).toBe(false)
    walking.settle()
    expect(await removing).toEqual({ ok: true, stays: [] })
  }, SLOW)

  it('an account a Remove took off while the steps before it ran gets none, and the history it kept stays its own', async () => {
    hasSetup()
    const first = await made('claude', 'made-1'), account = await made('claude', 'made-2'), looking = held<boolean>()
    // As an earlier release left it: its own history, which its Remove keeps, and the folder with it.
    rmSync(join(account.home, 'projects'))
    mkdirSync(join(account.home, 'projects', 'p'), { recursive: true })
    writeFileSync(join(account.home, 'projects', 'p', 's.jsonl'), '{"uuid":"1"}\n')
    const asked: string[] = []
    const service = folders({ isShared: async (folder) => {
      asked.push(folder)
      return asked.length === 1 ? looking.promise : false
    } })
    const setting = service.setUpAll()
    await vi.waitFor(() => { expect(asked).toEqual([first.home]) }, WAIT)
    expect(await service.remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    looking.settle(true)
    await setting
    expect([lstatSync(join(account.home, 'projects')).isSymbolicLink(), existsSync(setupRecord(account))]).toEqual([false, false])
    expect(readFileSync(join(account.home, 'projects', 'p', 's.jsonl'), 'utf8')).toBe('{"uuid":"1"}\n')
  }, SLOW)
})

describe('at a start, what an earlier release left (#5896)', () => {
  /** The accounts service's own move of an account's stopped agents to System default (#5895), its core's part faked: a
   *  running one is not its to move, and stays. */
  const toDefault = (account: { engine: AccountEngine; home: string; made: boolean }, on: AgentView[]) =>
    moveStoppedToDefault({ carry: async () => ({ path: null }), toDefault: async () => 'done', now: Date.now, log: () => {} }, account, on)
  const running = (folder: string) => async () => [row({ agentId: 'running', claudeHome: folder, active: true })]

  /** A folder of the person's on the list, as an earlier release took one: links to System default's entries of the same
   *  name, which Harness put there, a link of its own to a folder elsewhere, and files. [left]: what is to be left of it. */
  async function linkedTheirs(engine: AccountEngine) {
    const standard = join(home, `.${engine}`)
    for (const [at, text] of [['projects/p/a.jsonl', '{"a":1}\n'], ['projects/p/b.jsonl', '{"b":1}\n'], ['projects/q/c.jsonl', '{"c":1}\n'], ['history.jsonl', '{"display":"hi"}\n']]) {
      mkdirSync(dirname(join(standard, at)), { recursive: true })
      writeFileSync(join(standard, at), text)
    }
    const folder = join(root, 'mine'), elsewhere = join(root, 'elsewhere')
    mkdirSync(folder)
    mkdirSync(elsewhere)
    signIn(folder)
    writeFileSync(join(elsewhere, 'n.md'), 'Mine.')
    writeFileSync(join(folder, 'settings.json'), '{}')
    symlinkSync(join(standard, 'projects'), join(folder, 'projects'), 'junction')
    if (canLinkFiles) symlinkSync(join(standard, 'history.jsonl'), join(folder, 'history.jsonl'), 'file')
    symlinkSync(elsewhere, join(folder, 'notes'), 'junction')
    const account = await theirs(engine, folder)
    const left = { 'fake-account.json': JSON.stringify({ email: EMAIL, orgId: 'org-1' }), 'settings.json': '{}', notes: `-> ${elsewhere}` }
    return { account, folder, standard, elsewhere, before: contents(standard), left }
  }

  it.each(ENGINES)("%s: a folder of the person's still on the list loses Harness's links and leaves the list, once", async (engine) => {
    const { account, folder, standard, elsewhere, before, left } = await linkedTheirs(engine)
    logged = []
    await folders().finishRemovals(NONE, STAYS)
    expect(contents(folder)).toEqual(left)
    expect([contents(standard), contents(elsewhere), signedIn(folder), started]).toEqual([before, { 'n.md': 'Mine.' }, true, []])
    expect([linkedFolders(engine).has(account.home), added(engine), store.removedFolders()])
      .toEqual([false, [], [expect.objectContaining({ id: account.id, made: false })]])
    if (engine === 'claude') expect(claudeHomeListed(account.home, { home })).toBe(false)
    await folders().finishRemovals(NONE, STAYS)
    expect(logged).toEqual([`[accounts] ${engine} folder of the person's · off the list`])
  })

  // Only what an earlier run left: one the person links while this one starts would leave the list as they linked it.
  it("a folder of the person's linked since the service started stays listed until the next start; one listed before leaves", async () => {
    const [old, fresh] = [{ claude: '', codex: '' }, { claude: '', codex: '' }]
    for (const engine of ENGINES) {
      old[engine] = (await mine(engine, `old-${engine}`)).home
      mkdirSync(fresh[engine] = join(root, `fresh-${engine}`))
    }
    // A walk cut short, for which the core is asked for its agents: the start waits there while the person links theirs.
    mkdirSync(join(places('claude'), '.removing-9-0123456789abcdef'), { recursive: true })
    const answer = held<AgentView[]>(), service = folders()
    let waits = false
    const start = service.finishRemovals(() => { waits = true; return answer.promise }, STAYS)
    await vi.waitFor(() => { expect(waits).toBe(true) }, WAIT)
    for (const engine of ENGINES) expect(await link(engine, fresh[engine])).toEqual({ path: fresh[engine] })
    answer.settle([])
    await start
    for (const engine of ENGINES) expect([...linkedFolders(engine)]).toEqual([fresh[engine]])
    await folders().finishRemovals(NONE, STAYS)
    for (const engine of ENGINES) expect([...linkedFolders(engine)]).toEqual([])
  })

  it('a folder on the list before the start leaves it, also when it is linked again since by another text', async () => {
    const { home: own } = await mine(), other = join(root, 'another-way')
    symlinkSync(own, other, 'junction')
    // Its record names it by the text it is linked by again: the list had the other alone as the service started.
    await unlink('claude', own)
    await link('claude', other)
    const service = folders()
    await link('claude', own)
    await service.finishRemovals(NONE, STAYS)
    expect([...linkedFolders('claude')]).toEqual([])
  })

  // What was on it then can't be told from what the person linked since.
  it.skipIf(process.platform === 'win32')('with a list that could not be read as the service started, a folder of the person\'s waits for the next start', async () => {
    const { home: own } = await mine()
    chmodSync(CLAUDE_LINKED, 0o666)
    const service = folders()
    chmodSync(CLAUDE_LINKED, 0o600)
    await service.finishRemovals(NONE, STAYS)
    expect([...linkedFolders('claude')]).toEqual([own])
    await folders().finishRemovals(NONE, STAYS)
    expect([...linkedFolders('claude')]).toEqual([])
  })

  it('an old removal of a folder Harness made is finished: unlinked, following none, deleted, off the list and forgotten; a second start does nothing', async () => {
    const account = await made(), standard = join(home, '.claude')
    mkdirSync(join(standard, 'projects', 'p'), { recursive: true })
    writeFileSync(join(standard, 'projects', 'p', 's.jsonl'), '{}')
    symlinkSync(join(standard, 'projects'), join(account.home, 'linked-projects'), 'junction')
    const before = contents(standard)
    // As an earlier release left it: signed out, marked removed, its folder there and on the list.
    rmSync(join(account.home, 'fake-account.json'))
    await store.remove(account.id)
    logged = []
    const walked = walks()
    await folders({ removeFolder: walked.removeFolder }).finishRemovals(NONE, STAYS)
    expect([existsSync(account.home), contents(standard), started, walked.calls.length]).toEqual([false, before, [], 1])
    expect([listed('claude', account.home), store.removedFolders()]).toEqual([false, []])
    expect(logged).toEqual(['[accounts] claude old removals finished · 1 · kept 0'])
    const files = (): string[] => [join(data, 'accounts.json'), CLAUDE_LINKED].map((file) => readFileSync(file, 'utf8'))
    const written = files()
    await folders({ removeFolder: walked.removeFolder }).finishRemovals(NONE, STAYS)
    expect([walked.calls.length, logged.length, files()]).toEqual([1, 1, written])
  }, SLOW)

  // A Remove walks a folder under a private name in Harness's folder (folderRemoval.ts): one the service went during is
  // finished at the next start, following no link, as the Remove would have.
  it.each(ENGINES)('%s: a folder a walk cut short left under its private name is finished, following no link, and one that is a link is not touched', async (engine) => {
    const standard = join(home, `.${engine}`)
    mkdirSync(join(standard, 'projects', 'p'), { recursive: true })
    writeFileSync(join(standard, 'projects', 'p', 's.jsonl'), '{}')
    const before = contents(standard)
    const left = join(places(engine), '.removing-5-0123456789abcdef')
    mkdirSync(join(left, 'plugins'), { recursive: true })
    writeFileSync(join(left, 'plugins', 'p.json'), '{}')
    symlinkSync(join(standard, 'projects'), join(left, 'projects'), 'junction')
    const linked = join(places(engine), '.removing-6-fedcba9876543210')
    symlinkSync(standard, linked, 'junction')
    // No walk named it: it is not Harness's to take.
    const other = join(places(engine), '.removing-mine')
    mkdirSync(other)
    writeFileSync(join(other, 'n.md'), 'Mine.')
    logged = []
    await folders().finishRemovals(NONE, STAYS)
    expect([existsSync(left), lstatSync(linked).isSymbolicLink(), contents(standard), contents(other)]).toEqual([false, true, before, { 'n.md': 'Mine.' }])
    expect(logged).toEqual([`[accounts] ${engine} old removals finished · 1 · kept 0`])
    await folders().finishRemovals(NONE, STAYS)
    expect(logged).toHaveLength(1)
  })

  // What a walk keeps is back at the folder's path, as a Remove's is (folderRemoval.ts): under its private name it would be
  // a walk left to finish, walked again and said at every start.
  it.each(ENGINES)('%s: one nothing names whose walk keeps a history is back at its path, and the next start finds nothing', async (engine) => {
    const path = join(places(engine), '5'), history = engine === 'claude' ? 'projects' : 'sessions', transcript = '{"uuid":"1"}\n'
    mkdirSync(join(path, history, 'p'), { recursive: true })
    writeFileSync(join(path, history, 'p', 's.jsonl'), transcript)
    writeFileSync(join(path, 'settings.json'), '{}')
    renameSync(path, join(places(engine), '.removing-5-0123456789abcdef'))
    logged = []
    await folders().finishRemovals(NONE, STAYS)
    expect([readdirSync(places(engine)), existsSync(path) && contents(path)]).toEqual([['5'], { [`${history}/p/s.jsonl`]: transcript }])
    expect(logged).toEqual([`[accounts] ${engine} old removals finished · 1 · kept 1`])
    await folders().finishRemovals(NONE, STAYS)
    expect(logged).toHaveLength(1)
  })

  // A walk cut short leaves the folder under its private name, which carries its own (folderRemoval.ts). While a record or an
  // agent names the path it had, it goes back there first: its agents are moved before anything of it goes, and what
  // stays is kept, as Remove does (#5896).
  describe('a folder a walk cut short left under its private name, whose path a record or an agent names', () => {
    const transcript = '{"uuid":"1"}\n'
    /** [folder]'s files, moved to the private name a walk gives it. */
    function leftAside(folder: string): string {
      const aside = join(dirname(folder), `.removing-${basename(folder)}-0123456789abcdef`)
      renameSync(folder, aside)
      return aside
    }
    const asides = (engine: AccountEngine): string[] => readdirSync(places(engine)).filter((name) => name.startsWith('.removing-'))

    it('a removed record names it: back at its path, its stopped agent given to be moved first, and its conversation kept', async () => {
      // In the folder's own files: its `projects` is a link to System default's.
      const account = await made(), file = join(account.home, 'kept', 's.jsonl')
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, transcript)
      await store.remove(account.id)
      leftAside(account.home)
      const all = [row({ agentId: 'stays', claudeHome: account.home, transcriptPath: file, active: false })]
      const given: [string, string[], string | null][] = []
      const leave = async (to: { home: string }, on: AgentView[]): Promise<{ stays: Stays[] }> => {
        given.push([to.home, on.map(({ agentId }) => agentId), existsSync(file) ? readFileSync(file, 'utf8') : null])
        return { stays: [{ agentId: 'stays', why: 'history_apart', files: [file] }] }
      }
      logged = []
      await folders().finishRemovals(async () => all, leave)
      expect(given).toEqual([[account.home, ['stays'], transcript]])
      expect([contents(account.home), asides('claude'), listed('claude', account.home)]).toEqual([{ 'kept/s.jsonl': transcript }, [], false])
      expect(logged).toEqual(['[accounts] claude old removals back at their path · 1', '[accounts] claude old removals finished · 1 · kept 1'])
    }, SLOW)

    it.each(ENGINES)('%s: only an agent names it: back at its path, and nothing of it goes', async (engine) => {
      const path = join(places(engine), '9'), file = join(path, 'sessions', 's.jsonl')
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, transcript)
      leftAside(path)
      const all = [row({ agentId: 'a', engine, claudeHome: engine === 'claude' ? path : null, codexHome: engine === 'codex' ? path : null, transcriptPath: file, active: false })]
      logged = []
      await folders().finishRemovals(async () => all, STAYS)
      expect([contents(path), asides(engine)]).toEqual([{ 'sessions/s.jsonl': transcript }, []])
      expect(logged).toEqual([`[accounts] ${engine} old removals back at their path · 1`])
    })

    it('its path taken: it is left as it is, and so is what is at its path, said without a path', async () => {
      const path = join(places('claude'), '9')
      mkdirSync(join(path, 'sessions'), { recursive: true })
      writeFileSync(join(path, 'sessions', 's.jsonl'), transcript)
      const aside = leftAside(path)
      mkdirSync(path)
      writeFileSync(join(path, 'n.md'), 'Mine.')
      const all = [row({ agentId: 'a', claudeHome: path, active: false })]
      logged = []
      await folders().finishRemovals(async () => all, STAYS)
      expect([contents(aside), contents(path)]).toEqual([{ 'sessions/s.jsonl': transcript }, { 'n.md': 'Mine.' }])
      expect(logged).toEqual(['[accounts] claude old removals left · path taken 1'])
    })

    it('with no answer from the core, it is left as it is for the next start', async () => {
      const path = join(places('claude'), '9')
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 's.jsonl'), transcript)
      const aside = leftAside(path)
      logged = []
      const silent = async (): Promise<never> => { throw Object.assign(new Error('late'), { code: 'TIMEOUT' }) }
      await folders().finishRemovals(silent, STAYS)
      expect(contents(aside)).toEqual({ 's.jsonl': transcript })
      expect(logged).toEqual(['[accounts] claude old removals not finished · TIMEOUT'])
    })
  })

  // A removal left for a start was signed out as it was asked; an agent left on the folder may have signed it in since.
  it.each(ENGINES)('%s: a made folder signed in since it was removed is signed out before it is walked', async (engine) => {
    const account = await made(engine)
    await store.remove(account.id)
    const walked = walks()
    await folders({ removeFolder: walked.removeFolder }).finishRemovals(NONE, STAYS)
    expect([walked.calls, started.map(({ args }) => args)]).toEqual([[1], [LOGOUT[engine]]])
    expect([existsSync(account.home), listed(engine, account.home), store.removedFolders()]).toEqual([false, false, []])
  }, SLOW)

  it('a removed record whose folder is gone leaves the list and the store', async () => {
    const account = await made()
    await store.remove(account.id)
    rmSync(account.home, { recursive: true })
    logged = []
    await folders().finishRemovals(NONE, STAYS)
    expect([listed('claude', account.home), store.removedFolders()]).toEqual([false, []])
    expect(logged).toEqual(['[accounts] claude old removals finished · 1 · kept 0'])
  }, SLOW)

  // An earlier release in the core's process, as on Windows, stored each id with the core's machine id (#5962): the look
  // before a start's removals gives each folder it finds its id now, a removed one's too, and one it doesn't find keeps
  // the stored id, by which its record goes all the same. A setup record goes by whichever id the account had.
  describe.each<[string, (folder: string) => void, string[]]>([
    ['its folder there', () => {}, ['[accounts] account ids moved · 3', '[accounts] claude old removals finished · 1 · kept 0']],
    ['its folder left under its private name', (folder) => renameSync(folder, join(dirname(folder), '.removing-1-0123456789abcdef')),
      ['[accounts] claude old removals back at their path · 1', '[accounts] account ids moved · 3', '[accounts] claude old removals finished · 1 · kept 0']],
    ['its folder gone', (folder) => rmSync(folder, { recursive: true }),
      ['[accounts] account ids moved · 2', '[accounts] claude old removals finished · 1 · kept 0']],
  ])('a removed record stored under an id with a machine id, %s', (_, leave, said) => {
    it('is finished whole, and its number is not given again', async () => {
      const account = await made()
      rmSync(join(account.home, 'fake-account.json'))
      const record = setupRecord(account)
      mkdirSync(dirname(record))
      writeFileSync(record, '{"files":{},"merged":{}}')
      await store.remove(account.id)
      leave(account.home)
      // As that release wrote them: every id with the machine id, and no number of its own.
      const old = (engine: AccountEngine, path: string) => createHash('sha256').update(`machine-1:${engine}:${path}`).digest('hex').slice(0, 16)
      const file = join(data, 'accounts.json'), { lastNumbers: _numbers, ...kept } = JSON.parse(readFileSync(file, 'utf8'))
      for (const folder of kept.folders) folder.id = old(folder.engine, folder.home ?? 'default')
      writeFileSync(file, JSON.stringify(kept), { mode: 0o600 })
      renameSync(record, setupRecord({ ...account, id: old('claude', account.home) }))
      store = newStore()
      logged = []
      await folders().finishRemovals(NONE, STAYS)
      expect(logged).toEqual(said)
      expect([there('claude'), listed('claude', account.home), store.removedFolders(), readdirSync(dirname(record))]).toEqual([[], false, [], []])
      const next = await folders().make('claude', 'next')
      expect(next).toMatchObject({ account: { home: join(places('claude'), '2') } })
    }, SLOW)
  })

  // A link put in its place: beside it, still in Harness's folder, it is one Harness made; elsewhere, it is the person's now.
  it.each<[string, () => string]>([['beside it', () => join(places('claude'), 'moved')], ['elsewhere', () => join(root, 'moved')]])(
    'a removed record whose folder is a link to another, %s, leaves the list, and nothing behind the link is walked or touched', async (_, at) => {
      const account = await made(), moved = at()
      renameSync(account.home, join(root, 'was'))
      mkdirSync(join(root, 'notes'))
      writeFileSync(join(root, 'notes', 'n.md'), 'Mine.')
      mkdirSync(moved)
      writeFileSync(join(moved, 'mine.md'), 'Mine.')
      symlinkSync(join(root, 'notes'), join(moved, 'notes'), 'junction')
      symlinkSync(moved, account.home, 'junction')
      await store.look()
      const [now] = added('claude')
      await store.remove(now!.id)
      const before = contents(moved), walked = walks()
      logged = []
      await folders({ removeFolder: walked.removeFolder }).finishRemovals(NONE, STAYS)
      expect([walked.calls, contents(moved), lstatSync(account.home).isSymbolicLink()]).toEqual([[], before, true])
      expect([listed('claude', account.home), store.removedFolders()]).toEqual([false, [expect.objectContaining({ id: now!.id })]])
      expect(logged).toEqual(['[accounts] claude old removals finished · 1 · kept 0'])
    }, SLOW)

  it("a removed person's folder still listed loses Harness's links and leaves the list; one off the list is not looked at", async () => {
    const { account, folder, standard, before, left } = await linkedTheirs('claude')
    await store.remove(account.id)
    // One an earlier release took off already, a Harness link still in it: nothing of it is asked for.
    const other = await mine('claude', 'other')
    symlinkSync(join(standard, 'projects'), join(other.home, 'projects'), 'junction')
    await store.remove(other.id)
    await unlink('claude', other.home)
    const untouched = contents(other.home), looked: string[] = []
    logged = []
    await folders({ unlinkHarnessLinks: (at, ...rest) => { looked.push(at); return unlinkHarnessLinks(at, ...rest) } }).finishRemovals(NONE, STAYS)
    expect([contents(folder), contents(standard), listed('claude', account.home)]).toEqual([left, before, false])
    expect([looked, contents(other.home)]).toEqual([[account.home], untouched])
    expect(store.removedFolders().map(({ id, made }) => [id, made]).sort()).toEqual([[account.id, false], [other.id, false]].sort())
    expect(logged).toEqual(['[accounts] claude old removals finished · 1 · kept 0'])
  })

  // The leader's rule (#5896): the account's stopped agents go first, as Remove takes them, and their conversations stay.
  it('the stopped agents on a removed folder go to System default before anything of it goes, and the files of those that stay are kept', async () => {
    const account = await made(), file = join(account.home, 'kept', 's.jsonl')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '{"uuid":"1"}\n')
    await store.remove(account.id)
    let all = [row({ agentId: 'moves', claudeHome: account.home, active: false }), row({ agentId: 'stays', claudeHome: account.home, transcriptPath: file, active: false }),
      row({ agentId: 'other', claudeHome: join(root, 'other') })]
    const given: [string, string[], boolean][] = []
    const leave = async (to: { home: string }, on: AgentView[]): Promise<{ stays: Stays[] }> => {
      given.push([to.home, on.map(({ agentId }) => agentId), existsSync(to.home)])
      all = all.filter(({ agentId }) => agentId !== 'moves')
      return { stays: [{ agentId: 'stays', why: 'history_apart', files: [file] }] }
    }
    logged = []
    await folders().finishRemovals(async () => all, leave)
    expect(given).toEqual([[account.home, ['moves', 'stays'], true]])
    expect([contents(account.home), listed('claude', account.home)]).toEqual([{ 'kept/s.jsonl': '{"uuid":"1"}\n' }, false])
    expect(logged).toEqual(['[accounts] claude old removals finished · 1 · kept 1'])
    // Finished: the next start leaves what stays as it is.
    await folders().finishRemovals(async () => all, leave)
    expect([given.length, logged.length, contents(account.home)]).toEqual([1, 1, { 'kept/s.jsonl': '{"uuid":"1"}\n' }])
  }, SLOW)

  it('with agents still to move later, nothing of the folder goes, and the next start finishes it', async () => {
    const account = await made()
    await store.remove(account.id)
    const before = contents(account.home), walked = walks()
    const later = async (): Promise<{ stays: Stays[] }> => ({ stays: [{ agentId: 'later', why: 'later', files: [] }] })
    logged = []
    await folders({ removeFolder: walked.removeFolder }).finishRemovals(async () => [row({ agentId: 'later', claudeHome: account.home, active: false })], later)
    expect([walked.calls, contents(account.home), listed('claude', account.home)]).toEqual([[], before, true])
    expect(logged).toEqual(['[accounts] claude folder left for the next start · agents to move 1'])
    await folders().finishRemovals(NONE, STAYS)
    expect([existsSync(account.home), listed('claude', account.home)]).toEqual([false, false])
  }, SLOW)

  describe('a folder an agent runs in is left for the next start, which finishes it once none does', () => {
    it('one Harness made, removed', async () => {
      const account = await made()
      await store.remove(account.id)
      const before = contents(account.home)
      logged = []
      await folders().finishRemovals(running(account.home), toDefault)
      expect([contents(account.home), listed('claude', account.home)]).toEqual([before, true])
      expect(logged).toEqual(['[accounts] claude folder not removed · IN_USE'])
      await folders().finishRemovals(NONE, toDefault)
      expect([existsSync(account.home), listed('claude', account.home)]).toEqual([false, false])
    }, SLOW)

    it("one of the person's, on the list", async () => {
      const { account, folder, left } = await linkedTheirs('claude'), before = contents(folder)
      logged = []
      await folders().finishRemovals(running(folder), toDefault)
      expect([contents(folder), listed('claude', account.home), added('claude').map(({ id }) => id)]).toEqual([before, true, [account.id]])
      expect(logged).toEqual(["[accounts] claude folder of the person's · still on the list · IN_USE"])
      await folders().finishRemovals(NONE, toDefault)
      expect([contents(folder), listed('claude', account.home)]).toEqual([left, false])
    })
  })

  // Off the list, the core would resume a stopped agent whose conversation could not be carried on System default, where
  // that conversation is not (#5896): at a start, which nobody asked for, the folder waits for it.
  describe("a folder of the person's a stopped agent stays on, its conversation not carried, stays on the list as it is, and leaves it at a start once none stays", () => {
    /** One stopped agent on [folder], whose conversation the first start can't carry and the second moves. */
    function staysOnce(folder: string) {
      let all = [row({ agentId: 'stays', claudeHome: folder, active: false })], starts = 0
      const leave = async (): Promise<{ stays: Stays[] }> => {
        if (starts++ === 0) return { stays: [{ agentId: 'stays', why: 'history_apart', files: [] }] }
        all = []
        return { stays: [] }
      }
      return { rows: async () => all, leave }
    }
    /** The lists, each unlink noted. */
    function noted() {
      const unlinked: string[] = []
      return { unlinked, lists: { link, unlink: (engine: AccountEngine, path: string) => { unlinked.push(path); return unlink(engine, path) } } }
    }

    it('one on the list', async () => {
      const { account, folder, left } = await linkedTheirs('claude'), before = contents(folder), records = store.list('claude')
      const { rows, leave } = staysOnce(folder), { unlinked, lists } = noted()
      logged = []
      await folders({ lists }).finishRemovals(rows, leave)
      expect([contents(folder), listed('claude', account.home), unlinked]).toEqual([before, true, []])
      expect([store.list('claude'), store.removedFolders()]).toEqual([records, []])
      expect(logged).toEqual(["[accounts] claude folder of the person's · still on the list · agents stay 1"])
      logged = []
      await folders({ lists }).finishRemovals(rows, leave)
      expect([contents(folder), listed('claude', account.home), unlinked]).toEqual([left, false, [account.home]])
      expect(logged).toEqual(["[accounts] claude folder of the person's · off the list"])
    })

    it('one removed, its path still listed', async () => {
      const { account, folder, left } = await linkedTheirs('claude'), before = contents(folder)
      await store.remove(account.id)
      const removed = store.removedFolders()
      const { rows, leave } = staysOnce(folder), { unlinked, lists } = noted()
      logged = []
      await folders({ lists }).finishRemovals(rows, leave)
      expect([contents(folder), listed('claude', account.home), unlinked, store.removedFolders()]).toEqual([before, true, [], removed])
      expect(logged).toEqual(["[accounts] claude folder of the person's · still on the list · agents stay 1"])
      logged = []
      await folders({ lists }).finishRemovals(rows, leave)
      expect([contents(folder), listed('claude', account.home), unlinked]).toEqual([left, false, [account.home]])
      expect(logged).toEqual(['[accounts] claude old removals finished · 1 · kept 0'])
    })
  })

  // The start's run leaves a folder a stopped agent stays on where it is, which the person who asks Remove did not ask.
  it("a person's Remove asked while the start's run on the same folder is under way waits for it, then runs its own", async () => {
    const { account, folder, left } = await linkedTheirs('claude')
    const rows = async () => [row({ agentId: 'stays', claudeHome: folder, active: false })]
    const stays: Stays[] = [{ agentId: 'stays', why: 'history_apart', files: [] }]
    const leaving = held(), service = folders()
    const start = service.finishRemovals(rows, async () => { await leaving.promise; return { stays } })
    await vi.waitFor(() => { expect(service.isLeaving(account.id)).toBe(true) }, WAIT)
    const asked = service.remove(account.id, rows, async () => ({ stays }))
    leaving.settle()
    expect(await asked).toEqual({ ok: true, stays })
    await start
    expect([contents(folder), listed('claude', account.home)]).toEqual([left, false])
  })

  it("a folder of the person's whose links can't be taken stays on the list as it was, said by its kind", async () => {
    const { account, folder } = await linkedTheirs('claude'), before = contents(folder)
    logged = []
    const busy = async (): Promise<never> => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }
    await folders({ unlinkHarnessLinks: busy }).finishRemovals(NONE, STAYS)
    expect([contents(folder), listed('claude', account.home), added('claude').map(({ id }) => id)]).toEqual([before, true, [account.id]])
    expect(logged).toEqual(["[accounts] claude folder of the person's · still on the list · EBUSY"])
  })

  it('never rejects: with no answer from the core, every folder is left as it was for the next start, each said by its kind', async () => {
    const account = await made()
    await store.remove(account.id)
    const { account: person } = await linkedTheirs('claude')
    logged = []
    const silent = async (): Promise<never> => { throw Object.assign(new Error('late'), { code: 'TIMEOUT' }) }
    await expect(folders().finishRemovals(silent, STAYS)).resolves.toBeUndefined()
    expect([existsSync(account.home), listed('claude', account.home), listed('claude', person.home)]).toEqual([true, true, true])
    expect(logged.sort()).toEqual(["[accounts] claude folder not removed · TIMEOUT", "[accounts] claude folder of the person's · still on the list · TIMEOUT"].sort())
  }, SLOW)

  it("setUpAll brings no setup to a folder of the person's, and leaves taking it off the list to the walk", async () => {
    hasSetup()
    const account = await mine(), before = contents(account.home)
    logged = []
    await folders().setUpAll()
    expect([contents(account.home), existsSync(setupRecord(account)), added('claude').map(({ id }) => id), logged]).toEqual([before, false, [account.id], []])
  })
})

/**
 * What a person links by hand they want: nothing in it goes for a Remove from before the link, in this start or a later
 * one. Linked as they link one, by the lists' two requests.
 */
describe('a removed folder linked again by hand (#5896)', () => {
  const PERSON = { local: true, owner: true }
  const byHand = async (service: Folders, engine: AccountEngine, path: string, lib: Partial<ProfileListFunctions> = {}) =>
    await createProfileLists({ own: () => true, accountHomes: store.homes, linkByHand: service.linkByHand, lib })
      .requests[`${engine}_profile_link`]!({ path }, PERSON)
  const linkedOk = (engine: AccountEngine) => engine === 'claude' ? { profile: expect.objectContaining({ path: expect.any(String) }) } : { profile: { path: expect.any(String), label: expect.any(String) } }
  const leftTo = (stays: Stays['why']) => async (_: unknown, on: AgentView[]): Promise<{ stays: Stays[] }> =>
    ({ stays: on.map(({ agentId }) => ({ agentId, why: stays, files: [] }) as unknown as Stays) })

  /** An account somebody signed in to: it is one being added no more. */
  async function usedOne(engine: AccountEngine = 'claude'): Promise<Account & { home: string }> {
    const account = await made(engine)
    await store.added(account.id)
    return account
  }
  /** What the walk keeps, and what the person put in the folder since, which it would delete. */
  function putBack(folder: string, engine: AccountEngine): Record<string, string> {
    const history = join(folder, engine === 'claude' ? 'projects' : 'sessions')
    if (existsSync(history) && lstatSync(history).isSymbolicLink()) rmSync(history)
    for (const [at, text] of [[join(history, 'p', 's.jsonl'), '{"uuid":"1"}\n'], [join(folder, 'notes.md'), 'Mine.'], [join(folder, 'skills', 'mine', 'SKILL.md'), 'Mine too.']]) {
      mkdirSync(dirname(at), { recursive: true })
      writeFileSync(at, text)
    }
    return contents(folder)
  }
  /** Marked removed, its folder and its path as they were: a Remove cut short, or an earlier release's. */
  async function cutShort(engine: AccountEngine = 'claude'): Promise<Account & { home: string }> {
    const account = await usedOne(engine)
    rmSync(join(account.home, 'fake-account.json'))
    await store.remove(account.id)
    return account
  }
  /** A wait for a turn that no other timer has. */
  const TURN = 27_183
  /** Ends once a link waits its turn, of a service with [TURN]. */
  function turnAsked(): Promise<void> {
    const asked = held(), timer = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, after?: number) => {
      if (after === TURN) asked.settle()
      return timer(run, after)
    }) as typeof setTimeout)
    return asked.promise
  }
  /** The start that runs now, on [service], then the next two, each as the service starts again. */
  async function starts(service: Folders): Promise<void> {
    await service.finishRemovals(NONE, STAYS)
    for (let next = 0; next < 2; next++) {
      store = newStore()
      await folders().finishRemovals(NONE, STAYS)
    }
  }

  const ways: [string, (engine: AccountEngine) => Promise<Account & { home: string }>][] = [
    ['what its removal kept', async (engine) => {
      const account = await usedOne(engine)
      putBack(account.home, engine)
      expect(await folders().remove(account.id, NONE, STAYS)).toMatchObject({ ok: true })
      expect([existsSync(account.home), listed(engine, account.home)]).toEqual([true, false])
      return account
    }],
    ['a Remove cut short, its path on the list still', cutShort],
    ['a Remove with an agent to move later, its path on the list still', async (engine) => {
      const account = await usedOne(engine)
      const on = [row({ engine, active: false, claudeHome: engine === 'claude' ? account.home : null, codexHome: engine === 'codex' ? account.home : null })]
      expect(await folders().remove(account.id, async () => on, leftTo('later'))).toMatchObject({ ok: true })
      expect([existsSync(account.home), listed(engine, account.home)]).toEqual([true, true])
      return account
    }],
  ]
  describe.each(ENGINES)('%s', (engine) => {
    it.each(ways)('%s: a new account, whole after this start and the next two', async (_, removed) => {
      const account = await removed(engine)
      mkdirSync(dirname(setupRecord(account)), { recursive: true })
      writeFileSync(setupRecord(account), '{"files":{},"merged":{}}')
      const service = folders()
      const before = putBack(account.home, engine)
      expect(await byHand(service, engine, account.home)).toEqual(linkedOk(engine))
      const setup = existsSync(setupRecord(account))
      await starts(service)
      expect([contents(account.home), listed(engine, account.home), store.removedFolders(), setup]).toEqual([before, true, [], false])
      expect(added(engine)).toEqual([expect.objectContaining({ home: account.home, made: true, key: null, name: null })])
    }, SLOW)

    it("a folder of the person's: whole in this start, and the next takes it off the list, its files as they were", async () => {
      const account = await mine(engine)
      await store.remove(account.id)
      writeFileSync(join(account.home, 'notes.md'), 'Mine.')
      // Harness's own link, which leaves with the list alone.
      mkdirSync(join(home, `.${engine}`, 'projects'), { recursive: true })
      const own = contents(account.home)
      symlinkSync(join(home, `.${engine}`, 'projects'), join(account.home, 'projects'), 'junction')
      const before = contents(account.home), service = folders()
      expect(await byHand(service, engine, account.home)).toEqual(linkedOk(engine))
      logged = []
      await service.finishRemovals(NONE, STAYS)
      expect([contents(account.home), listed(engine, account.home), store.removedFolders(), logged]).toEqual([before, true, [], []])
      await folders().finishRemovals(NONE, STAYS)
      expect([contents(account.home), listed(engine, account.home)]).toEqual([own, false])
    })
  })

  it('nobody has its name from before', async () => {
    const account = await usedOne()
    await store.rename(account.id, 'Work')
    await store.remove(account.id)
    expect(await byHand(folders(), 'claude', account.home)).toEqual(linkedOk('claude'))
    await store.look()
    expect(added('claude')).toEqual([expect.objectContaining({ id: account.id, name: null, key: null })])
  })

  // By the folder itself: each is another text for the one that was removed.
  const texts: [string, boolean, (folder: string) => string][] = [
    ['a link to it', true, (folder) => { const at = join(root, 'another-way'); symlinkSync(folder, at, 'junction'); return at }],
    ['a separator at its end', true, (folder) => folder + sep],
    ['another letter case', process.platform !== 'linux', (folder) => join(dirname(dirname(folder)), 'CLAUDE-profiles', basename(folder))],
    // To the store a second folder, one of the person's: the next start takes it off, with the links Harness put there.
    ["a Mac's data volume", process.platform === 'darwin', (folder) => join('/System/Volumes/Data', folder)],
  ]
  it.each(texts.filter(([, here]) => here))('linked by %s: whole after this start and the next two', async (_, __, way) => {
    const account = await cutShort(), at = way(account.home)
    if (at.startsWith('/System/')) for (const [name, text] of Object.entries(contents(account.home))) if (text.startsWith('-> ')) rmSync(join(account.home, name))
    const service = folders(), before = putBack(account.home, 'claude')
    expect(await byHand(service, 'claude', at)).toEqual(linkedOk('claude'))
    await starts(service)
    expect([contents(account.home), store.removedFolders().filter(({ made }) => made)]).toEqual([before, []])
  })

  it('its record by a link that is gone, linked by its own path: whole after this start and the next two', async () => {
    const folder = join(places('claude'), '1'), way = join(root, 'another-way')
    mkdirSync(folder, { recursive: true })
    symlinkSync(folder, way, 'junction')
    const account = await theirs('claude', way)
    await store.remove(account.id)
    rmSync(way)
    const service = folders(), before = putBack(folder, 'claude')
    expect(await byHand(service, 'claude', folder)).toEqual(linkedOk('claude'))
    await starts(service)
    expect([contents(folder), store.removedFolders()]).toEqual([before, []])
  })

  // The start has read what is marked removed, and has its agents taken off it: next it would sign it out and walk it.
  it.each(ENGINES)("%s: linked while the start's walk is about to begin: left whole, and not signed out", async (engine) => {
    const account = await cutShort(engine), before = putBack(account.home, engine)
    signIn(account.home)
    const answer = held<AgentView[]>(), service = folders()
    let asked = 0
    // Its second look at the agents is the last thing before the folder.
    const start = service.finishRemovals(async () => ++asked < 2 ? [] : answer.promise, STAYS)
    await vi.waitFor(() => { expect(asked).toBe(2) }, WAIT)
    expect(await byHand(service, engine, account.home)).toEqual(linkedOk(engine))
    answer.settle([])
    await start
    expect([contents(account.home), listed(engine, account.home), started]).toEqual([{ ...before, 'fake-account.json': JSON.stringify({ email: EMAIL, orgId: 'org-1' }) }, true, []])
  }, SLOW)

  it('linked while the start signs it out: the link waits for that, and nothing in it is deleted', async () => {
    const account = await cutShort(), before = putBack(account.home, 'claude')
    signIn(account.home)
    const { read } = identities(), looks = held(), go = held(), queued = turnAsked()
    const service = folders({ turnMs: TURN, identities: { read: async (...asked) => { looks.settle(); await go.promise; return read(...asked) } } })
    const start = service.finishRemovals(NONE, STAYS)
    await looks.promise
    const linking = byHand(service, 'claude', account.home)
    await queued
    go.settle()
    expect(await linking).toEqual(linkedOk('claude'))
    await start
    expect([contents(account.home), listed('claude', account.home), store.removedFolders()]).toEqual([before, true, []])
  }, SLOW)

  it.each([['off the list', false], ['on the list still', true]])('gone, its path %s, and put back while the start is about to drop its record: left whole, also once linked', async (_, stays) => {
    const account = await cutShort()
    rmSync(account.home, { recursive: true })
    if (!stays) await unlink('claude', account.home)
    const answer = held<AgentView[]>(), service = folders()
    let asked = 0
    const start = service.finishRemovals(async () => ++asked < 2 ? [] : answer.promise, STAYS)
    await vi.waitFor(() => { expect(asked).toBe(2) }, WAIT)
    mkdirSync(account.home)
    signIn(account.home)
    const before = putBack(account.home, 'claude')
    answer.settle([])
    await start
    expect([contents(account.home), started]).toEqual([before, []])
    const next = folders()
    expect(await byHand(next, 'claude', account.home)).toEqual(linkedOk('claude'))
    await starts(next)
    expect([contents(account.home), listed('claude', account.home)]).toEqual([before, true])
  })

  // What was removed goes on going where it is, but for its conversations, and never into the folder at its path.
  it('a folder left under its private name, another put at its path and linked: that one is left whole', async () => {
    const account = await cutShort()
    putBack(account.home, 'claude')
    const aside = join(places('claude'), `.removing-${basename(account.home)}-0123456789abcdef`)
    renameSync(account.home, aside)
    mkdirSync(account.home)
    writeFileSync(join(account.home, 'new.md'), 'New.')
    const service = folders()
    expect(await byHand(service, 'claude', account.home)).toEqual(linkedOk('claude'))
    await starts(service)
    expect([contents(account.home), contents(aside)]).toEqual([{ 'new.md': 'New.' }, { 'projects/p/s.jsonl': '{"uuid":"1"}\n' }])
  })

  it.each(ways)('%s: a service that goes between the drop and the list leaves it whole at the next starts', async (_, removed) => {
    const account = await removed('claude'), before = putBack(account.home, 'claude')
    const stops = async (): Promise<never> => { throw Object.assign(new Error('gone'), { code: 'STOPPED' }) }
    expect(await byHand(folders(), 'claude', account.home, { linkClaude: stops })).toEqual({ error: 'INTERNAL' })
    store = newStore()
    await starts(folders())
    expect([contents(account.home), store.removedFolders()]).toEqual([before, []])
  }, SLOW)

  it.each<[string, () => Partial<AccountStore>]>([
    ['a drop that cannot be saved', () => ({ forget: async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) } })],
    ['records that cannot be read', () => ({ requireRead: () => { throw Object.assign(new Error('unreadable'), { code: 'EIO' }) } })],
  ])('%s: the link fails, and the list is as it was', async (_, over) => {
    const account = await cutShort()
    await unlink('claude', account.home)
    expect(await byHand(folders({ store: { ...store, ...over() } }), 'claude', account.home)).toEqual({ error: 'INTERNAL' })
    expect([listed('claude', account.home), store.removedFolders().length]).toEqual([false, 1])
  })

  // The mark that it is being added would have it taken away as one nobody signed in to.
  it('removed while it was being added: linked again, it is not one being added', async () => {
    const answer = await folders().make('claude', 'made-1')
    const account = (answer as { account: Account & { home: string } }).account
    await store.remove(account.id)
    const service = folders()
    putBack(account.home, 'claude')
    expect(await byHand(service, 'claude', account.home)).toEqual(linkedOk('claude'))
    const before = contents(account.home)
    await service.takeUnused(account.id, [])
    expect([contents(account.home), added('claude')]).toEqual([before, [expect.not.objectContaining({ adding: true })]])
  })

  describe('while a Remove takes it off', () => {
    it.each<[string, (folder: string) => string]>([
      ['its path', (folder) => folder],
      ['a link to it', (folder) => { const at = join(root, 'another-way'); symlinkSync(folder, at, 'junction'); return at }],
    ])('linked by %s: refused, nothing changed; once that is over it is linked, and stays whole', async (_, way) => {
      const account = await usedOne(), reached = held(), go = held()
      const service = folders({ removeFolder: async (...asked) => { reached.settle(); await go.promise; return removeFolder(...asked) } })
      const removing = service.remove(account.id, NONE, STAYS)
      await reached.promise
      const at = way(account.home), before = [...linkedFolders('claude')]
      expect(await byHand(service, 'claude', at)).toEqual({ error: 'NOT_FOUND' })
      expect([...linkedFolders('claude')]).toEqual(before)
      go.settle()
      expect(await removing).toEqual({ ok: true, stays: [] })
      expect([existsSync(account.home), listed('claude', account.home)]).toEqual([false, false])
      mkdirSync(account.home)
      const own = putBack(account.home, 'claude')
      expect(await byHand(service, 'claude', at)).toEqual(linkedOk('claude'))
      await starts(service)
      expect([contents(account.home), listed('claude', at)]).toEqual([own, true])
    }, SLOW)
  })

  // The core waits 30 s for a service's answer.
  it('behind a walk that takes long: answered in its time as failed, and nothing comes of it later', async () => {
    const [slow, account] = [await cutShort('codex'), await cutShort()]
    await unlink('claude', account.home)
    const reached = held(), go = held()
    const service = folders({ turnMs: 50, removeFolder: async (...asked) => { reached.settle(); await go.promise; return removeFolder(...asked) } })
    const start = service.finishRemovals(NONE, STAYS)
    await reached.promise
    expect(await byHand(service, 'claude', account.home)).toEqual({ error: 'INTERNAL' })
    go.settle()
    await start
    // A turn after the late link's own.
    await service.takeUnused(slow.id, [])
    expect([listed('claude', account.home), store.removedFolders().map(({ id }) => id)]).toEqual([false, [account.id]])
  })

  // What the folder is when it was asked for says nothing of what it is once the turn comes.
  it('marked removed while the link waits its turn: the mark is dropped all the same', async () => {
    await cutShort('codex')
    const account = await usedOne(), reached = held(), go = held(), queued = turnAsked()
    const service = folders({ turnMs: TURN, removeFolder: async (...asked) => { reached.settle(); await go.promise; return removeFolder(...asked) } })
    const start = service.finishRemovals(NONE, STAYS)
    await reached.promise
    const linking = byHand(service, 'claude', account.home)
    await Promise.race([linking, queued])
    await store.remove(account.id)
    const before = putBack(account.home, 'claude')
    go.settle()
    expect(await linking).toEqual(linkedOk('claude'))
    await start
    await starts(service)
    expect([contents(account.home), listed('claude', account.home), store.removedFolders()]).toEqual([before, true, []])
  }, SLOW)

  it("a Remove asked while its list is written: it takes that text off too, and nothing is left to a start", async () => {
    const account = await usedOne(), way = join(root, 'another-way'), writes = held(), writing = held()
    symlinkSync(account.home, way, 'junction')
    putBack(account.home, 'claude')
    // The link is written once the Remove has looked at the lists for its sign-out.
    const service = folders({ start: (asked) => {
      if (asked.args.join() === LOGOUT.claude.join()) writes.settle()
      const run = startEngine(asked)
      ran.push(run)
      return run
    } })
    const linking = byHand(service, 'claude', way, { linkClaude: async (path) => { writing.settle(); await writes.promise; return linkClaudeProfile(path) } })
    await writing.promise
    const removing = service.remove(account.id, NONE, STAYS)
    expect(await linking).toEqual(linkedOk('claude'))
    expect(await removing).toEqual({ ok: true, stays: [] })
    expect([...linkedFolders('claude')]).toEqual([])
  }, SLOW)

  // One turn for the whole link: what is next waits for its list too.
  it('while the list of one is written, the turn of the next does not come', async () => {
    const [a, b] = [join(root, 'a'), join(root, 'b')], writing = held(), writes = held(), service = folders({ turnMs: 200 })
    mkdirSync(a)
    mkdirSync(b)
    const first = byHand(service, 'claude', a, { linkClaude: async (path) => { writing.settle(); await writes.promise; return linkClaudeProfile(path) } })
    await writing.promise
    expect(await byHand(service, 'claude', b)).toEqual({ error: 'INTERNAL' })
    writes.settle()
    expect(await first).toEqual(linkedOk('claude'))
    expect([...linkedFolders('claude')]).toEqual([a])
  })

  it('a disk that stops answering as the mark of being added goes: the link fails in its time, and the turn is free again', async () => {
    const [a, b] = [join(root, 'a'), join(root, 'b')], service = folders()
    mkdirSync(a)
    mkdirSync(b)
    Object.assign(silentDisk, { path: a, asks: ['rm'] })
    let answer: unknown
    void byHand(service, 'claude', a).then((said) => { answer = said })
    await vi.waitFor(() => { expect(answer).toEqual({ error: 'INTERNAL' }) }, { timeout: 10_000, interval: 20 })
    expect(await byHand(service, 'claude', b)).toEqual(linkedOk('claude'))
    expect([...linkedFolders('claude')]).toEqual([b])
  }, SLOW)

  // The start finds it on the list as it was while a link has the turn: its last step asks again.
  it("a folder of the person's whose link is under way as the start comes to it: it stays", async () => {
    const [a, b] = [await mine('claude', 'a'), await mine('claude', 'b')], at = held(), go = held(), service = folders()
    // An agent runs on the first, which so takes no turn.
    const start = service.finishRemovals(async () => [row({ active: true, claudeHome: a.home })], async ({ home: own }) => {
      if (own === a.home) {
        at.settle()
        await go.promise
      }
      return { stays: [] }
    })
    await at.promise
    Object.assign(silentDisk, { path: b.home, asks: ['rm'] })
    const linking = byHand(service, 'claude', b.home)
    await vi.waitFor(() => { expect(silentDisk.asked).toHaveLength(1) }, WAIT)
    // The start's look at the accounts is the first thing it does once it has found the second on that list.
    const look = vi.spyOn(store, 'look')
    go.settle()
    await vi.waitFor(() => { expect(look).toHaveBeenCalled() }, WAIT)
    await answers()
    expect(await linking).toEqual(linkedOk('claude'))
    await start
    expect([listed('claude', a.home), listed('claude', b.home)]).toEqual([true, true])
  })

  describe.each(ENGINES)('%s: a logout that runs past its time', (engine) => {
    /** A service whose logout does nothing until [go] ends, and is given up on long before. */
    function slow() {
      const go = held()
      const service = folders({ logoutMs: 50, start: (asked) => {
        if (asked.args.join() !== LOGOUT[engine].join()) return startEngine(asked)
        started.push(asked)
        return { child: {} as EngineProcess['child'], pid: null, ended: go.promise.then(() => startEngine({ ...asked, stdout: 'ignore', stderr: 'ignore' }).ended) }
      } })
      return { go, service }
    }
    /** Refused while it runs; after it, linked, and a sign-in there is nobody's to end. */
    async function linkedAfter({ go, service }: ReturnType<typeof slow>, account: Account & { home: string }): Promise<void> {
      expect(await byHand(service, engine, account.home)).toEqual({ error: 'NOT_FOUND' })
      go.settle()
      await vi.waitFor(() => { expect(service.isLeaving(account.id)).toBe(false) }, WAIT)
      expect(await byHand(service, engine, account.home)).toEqual(linkedOk(engine))
      expect(signedIn(account.home)).toBe(false)
    }

    it("a Remove's: a link is refused until it has ended", async () => {
      const account = await usedOne(engine), { go, service } = slow()
      expect(await service.remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
      await linkedAfter({ go, service }, account)
    }, SLOW)

    it("a start's: a link is refused until it has ended", async () => {
      const account = await cutShort(engine), { go, service } = slow()
      signIn(account.home)
      await service.finishRemovals(NONE, STAYS)
      expect(store.removedFolders()).toHaveLength(1)
      await linkedAfter({ go, service }, account)
    }, SLOW)

    it("a Remove's: the next Remove runs meanwhile, and takes it off", async () => {
      const account = await usedOne(engine), { go, service } = slow(), asked = held()
      expect(await service.remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
      const again = service.remove(account.id, NONE, async () => { asked.settle(); return { stays: [] } })
      await asked.promise
      go.settle()
      expect(await again).toEqual({ ok: true, stays: [] })
      expect([there(engine), listed(engine, account.home)]).toEqual([[], false])
    }, SLOW)
  })

  describe.each(ENGINES)('%s, each way a mark or a deletion outlived the link', (engine) => {
    const other = engine === 'claude' ? 'codex' : 'claude'

    it('linked as the other engine: whole after this start and the next two', async () => {
      const account = await cutShort(engine), before = putBack(account.home, engine), service = folders()
      expect(await byHand(service, other, account.home)).toEqual(linkedOk(other))
      const marks = store.removedFolders()
      await starts(service)
      expect([contents(account.home), marks]).toEqual([before, []])
    })

    it('linked while it is System default, which it is no more later: whole then too', async () => {
      const account = await cutShort(engine), before = putBack(account.home, engine)
      const env = { [VARIABLE[engine]]: account.home }
      store = createAccountStore(data, { now: Date.now, home, env: async () => env })
      const service = folders({ env: async () => ({ ...launch, ...env }) })
      expect(await byHand(service, engine, account.home)).toEqual(linkedOk(engine))
      const marks = store.removedFolders()
      await service.finishRemovals(NONE, STAYS)
      store = newStore()
      await folders().finishRemovals(NONE, STAYS)
      expect([contents(account.home), marks]).toEqual([before, []])
    })

    it('an account being added, with no Remove at all: it is one being added no more, also after a start', async () => {
      const { account } = await folders().make(engine, 'made-1') as { account: Account & { home: string } }
      const service = folders()
      putBack(account.home, engine)
      expect(await byHand(service, engine, account.home)).toEqual(linkedOk(engine))
      const before = contents(account.home)
      await service.takeUnused(account.id, [])
      store = newStore()
      await folders().takeUnused(account.id, [])
      expect([existsSync(account.home) && contents(account.home), before[ADDING]]).toEqual([before, undefined])
    })

    it.each<[string, (aside: string) => string]>([
      ['a folder a walk left under its private name', (aside) => aside],
      ['one inside it', (aside) => join(aside, 'skills')],
      ['a link to it', (aside) => { const at = join(root, 'another-way'); symlinkSync(aside, at, 'junction'); return at }],
    ])('%s is refused, by either engine: a start deletes it', async (_, way) => {
      const aside = join(places(engine), '.removing-1-0123456789abcdef')
      mkdirSync(aside, { recursive: true })
      putBack(aside, engine)
      const at = way(aside), service = folders()
      for (const each of ENGINES) expect(await byHand(service, each, at)).toEqual({ error: 'NOT_FOUND' })
      for (const each of ENGINES) expect([...linkedFolders(each)]).toEqual([])
    })

    // A look that can't read the mark goes by what was known (#6013), which the link has changed. Windows wants a right to make
    // a link to a file.
    it.skipIf(process.platform === 'win32').each(['nobody signed in to', 'whose login another has'])(
      'one being added, %s: left whole, also when its mark can not be read after the link', async (which) => {
        const answer = await folders().make(engine, 'made-1') as { account: Account & { home: string } }, { id, home: folder } = answer.account
        writeFileSync(join(folder, 'notes.md'), 'Mine.')
        const service = folders()
        expect(await byHand(service, engine, folder)).toEqual(linkedOk(engine))
        symlinkSync(ADDING, join(folder, ADDING))
        if (which === 'nobody signed in to') await service.takeUnused(id, [])
        else await service.takeTwin(id)
        expect([existsSync(join(folder, 'notes.md')), listed(engine, folder), added(engine)])
          .toEqual([true, true, [expect.not.objectContaining({ adding: true })]])
      }, SLOW)

    it('a folder inside a removed one is refused, also by a link to it; inside one of the person\'s it is linked', async () => {
      const account = await cutShort(engine), inner = join(account.home, 'skills', 'mine'), way = join(root, 'another-way')
      putBack(account.home, engine)
      symlinkSync(inner, way, 'junction')
      const service = folders()
      for (const at of [inner, way]) expect(await byHand(service, engine, at)).toEqual({ error: 'NOT_FOUND' })
      expect([listed(engine, inner), listed(engine, way), store.removedFolders().length]).toEqual([false, false, 1])
      const own = await mine(engine), under = join(own.home, 'inner')
      mkdirSync(under)
      await store.remove(own.id)
      expect(await byHand(service, engine, under)).toEqual(linkedOk(engine))
    })

    it('a Remove whose sign-out is late: refused until that is over, and no sign-in after it is touched', async () => {
      const account = await usedOne(engine), go = held()
      const service = folders({ signOutMs: 50, door: { signInStands, endSignIn: () => go.promise } })
      expect(await service.remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
      expect(await byHand(service, engine, account.home)).toEqual({ error: 'NOT_FOUND' })
      go.settle()
      await vi.waitFor(() => { expect(service.isLeaving(account.id)).toBe(false) }, WAIT)
      expect(await byHand(service, engine, account.home)).toEqual(linkedOk(engine))
      const logouts = started.length
      signIn(account.home)
      await service.takeUnused(account.id, [])
      expect([signedIn(account.home), logouts, started.length]).toEqual([true, 1, 1])
    }, SLOW)

    it("a folder of the person's listed before this start, linked by hand since: it stays in this start, and the next takes it off", async () => {
      const account = await mine(engine), service = folders()
      expect(await byHand(service, engine, account.home)).toEqual(linkedOk(engine))
      await service.finishRemovals(NONE, STAYS)
      const stayed = listed(engine, account.home)
      await folders().finishRemovals(NONE, STAYS)
      expect([stayed, listed(engine, account.home)]).toEqual([true, false])
    })

    it("a folder of the person's removed and linked again while the start takes off the one before it: it stays", async () => {
      const [a, b] = [await mine(engine, 'a'), await mine(engine, 'b')], at = held(), go = held()
      const leave = async ({ home: own }: { home: string }): Promise<{ stays: Stays[] }> => {
        if (own === a.home) { at.settle(); await go.promise }
        return { stays: [] }
      }
      const service = folders(), start = service.finishRemovals(NONE, leave)
      await at.promise
      expect(await service.remove(b.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
      expect(await byHand(service, engine, b.home)).toEqual(linkedOk(engine))
      go.settle()
      await start
      expect([listed(engine, a.home), listed(engine, b.home)]).toEqual([false, true])
    })
  })
})

// Which folder was removed is kept with its mark: its path may be another's by the time a start comes (#5896).
describe.each(ENGINES)('%s: another folder where a removed one was', (engine) => {
  const file = (): string => join(data, 'accounts.json')
  /** What the file keeps of the marked folder, changed by [change], as the service that starts next reads it. */
  function rewritten(change: (folder: Record<string, unknown>) => void): void {
    const kept = JSON.parse(readFileSync(file(), 'utf8')) as { folders: Record<string, unknown>[] }
    for (const folder of kept.folders) if (folder.removed) change(folder)
    writeFileSync(file(), JSON.stringify(kept), { mode: 0o600 })
    store = newStore()
  }
  /** Marked removed, its path on the list, and what the person has at that path now. */
  async function replaced(): Promise<{ account: Account & { home: string }; was: string }> {
    const account = await made(engine), was = join(root, 'was')
    rmSync(join(account.home, 'fake-account.json'))
    await store.added(account.id)
    await store.remove(account.id)
    renameSync(account.home, was)
    mkdirSync(account.home)
    signIn(account.home)
    writeFileSync(join(account.home, 'notes.md'), 'Mine.')
    return { account, was }
  }

  it('is left whole and on the list, not signed out, its agents where they are, and the mark is dropped', async () => {
    const { account } = await replaced(), before = contents(account.home), given: string[] = []
    const on = [row({ engine, active: false, claudeHome: engine === 'claude' ? account.home : null, codexHome: engine === 'codex' ? account.home : null })]
    for (let start = 0; start < 2; start++) {
      store = newStore()
      await folders().finishRemovals(async () => on, async (_, rows) => { given.push(...rows.map(({ agentId }) => agentId)); return { stays: [] } })
    }
    expect([contents(account.home), listed(engine, account.home), store.removedFolders(), started]).toEqual([before, true, [], []])
    expect(given).toEqual([])
  })

  it('one that the system can not tell from it is left the same, and is an account the person can remove', async () => {
    const account = await made(engine)
    await store.remove(account.id)
    writeFileSync(join(account.home, 'notes.md'), 'Mine.')
    rewritten((folder) => { folder.removedFolder = null })
    const before = contents(account.home)
    logged = []
    await folders().finishRemovals(NONE, STAYS)
    expect([contents(account.home), store.removedFolders(), started]).toEqual([before, [], []])
    expect(logged).toEqual([`[accounts] ${engine} old removal dropped · another folder may be at its path`])
    await store.look()
    expect(added(engine)).toEqual([expect.objectContaining({ home: account.home, made: true })])
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect(there(engine)).toEqual([])
  })

  describe('a mark an earlier release made, which has no such word', () => {
    const MINUTE = 60_000
    /** Signed in, then removed at [at]: what tells it from a folder made at its path since. */
    async function removedAt(at: number): Promise<Account & { home: string }> {
      const account = await made(engine)
      await store.added(account.id)
      store = createAccountStore(data, { now: () => at, home, env: async () => ({}) })
      await store.setKey(account.id, accountKey(engine, 'acct-1'))
      await store.remove(account.id)
      return account
    }
    const old = (): void => { rewritten((folder) => { delete folder.removedFolder }) }

    it('a folder born since the removal is another: left whole and on the list, in this start and the next', async () => {
      const account = await removedAt(Date.now() - MINUTE)
      renameSync(account.home, join(root, 'was'))
      mkdirSync(account.home)
      signIn(account.home)
      writeFileSync(join(account.home, 'notes.md'), 'Mine.')
      old()
      const before = contents(account.home)
      logged = []
      for (let start = 0; start < 2; start++) {
        store = newStore()
        await folders().finishRemovals(NONE, STAYS)
        expect([contents(account.home), listed(engine, account.home), store.removedFolders(), started]).toEqual([before, true, [], []])
      }
      expect(logged).toEqual([`[accounts] ${engine} old removal dropped · another folder may be at its path`])
    }, SLOW)

    it('a folder older than the removal is the removed one: finished', async () => {
      const account = await removedAt(Date.now() + MINUTE)
      old()
      await folders().finishRemovals(NONE, STAYS)
      expect([existsSync(account.home), listed(engine, account.home), store.removedFolders()]).toEqual([false, false, []])
    }, SLOW)

    it('one of an account nobody had signed in to says no time: what is at the path is finished', async () => {
      const { account } = await replaced()
      old()
      await folders().finishRemovals(NONE, STAYS)
      expect([existsSync(account.home), listed(engine, account.home), store.removedFolders()]).toEqual([false, false, []])
    }, SLOW)
  })

  it('the make asked again with its creation id makes a new one: a removed account never comes back', async () => {
    const account = await made(engine)
    await store.remove(account.id)
    const answer = await folders().make(engine, 'made-1')
    expect(answer).toMatchObject({ account: { home: join(places(engine), '2'), made: true } })
    expect(store.removedFolders()).toEqual([expect.objectContaining({ id: account.id })])
    expect(await folders().make(engine, 'made-1')).toMatchObject({ account: { home: join(places(engine), '2') } })
    await folders().finishRemovals(NONE, STAYS)
    expect(there(engine)).toEqual(['2'])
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

  // One started by hand before its first hook. It runs on no account that nobody ever signed in to (#6495).
  it.each(ENGINES)('%s: also while an agent runs whose home nobody knows', async (engine) => {
    const account = await adding(engine)
    await take(account, [row({ engine, active: true })])
    expect([there(engine), added(engine)]).toEqual([[], []])
  }, SLOW)

  // The next one is given another folder, and no sign-in into it has been begun.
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
    expect([next.home, await signInStands(next.id)]).toEqual([join(places('claude'), '2'), 'none'])
  }, SLOW)

  it('while a Remove of it is under way: it is left to that Remove', async () => {
    const account = await adding(), signingOut = held()
    let calls = 0
    const service = folders({ door: { signInStands, endSignIn: async (id) => {
      if (calls++ === 0) await signingOut.promise
      return endSignIn(id)
    } } })
    const asked = service.remove(account.id, NONE, STAYS)
    await vi.waitFor(() => { expect(calls).toBe(1) }, WAIT)
    await service.takeUnused(account.id, [])
    stays(account)
    signingOut.settle()
    expect(await asked).toEqual({ ok: true, stays: [] })
    expect([there('claude'), added('claude')]).toEqual([[], []])
  }, SLOW)

  it('a Remove asked while it is taken away is answered as removed once it is gone, and walks nothing more', async () => {
    const account = await adding(), walking = held(), walked = held()
    let walks = 0
    const service = folders({ removeFolder: async (...asked) => {
      if (walks++ === 0) {
        walked.settle()
        await walking.promise
      }
      return removeFolder(...asked)
    } })
    const taking = service.takeUnused(account.id, [])
    await walked.promise
    const asked = service.remove(account.id, NONE, STAYS)
    // Its sign-out is over: the sign-ins ended once by the take, then twice by the Remove, before and after its logout.
    await vi.waitFor(() => { expect(ended).toHaveLength(3) }, WAIT)
    walking.settle()
    await taking
    expect(await asked).toEqual({ ok: true, stays: [] })
    expect([there('claude'), added('claude'), walks]).toEqual([[], [], 1])
  }, SLOW)

  // The take-away forgets its record. A folder made next at its path would have its id (store.ts `look`), and the
  // Remove, whose delete comes after, would sign out and delete the new account.
  it('an account made while a Remove of it waits for its delete is never that Remove\'s', async () => {
    const account = await adding(), walking = held(), walked = held(), signedOut = held()
    let walks = 0, ends = 0
    const service = folders({
      removeFolder: async (...asked) => {
        if (walks++ === 0) {
          walked.settle()
          await walking.promise
        }
        return removeFolder(...asked)
      },
      // The Remove's last end of the sign-ins, after its logout: its delete is next.
      door: { signInStands, endSignIn: async (id) => {
        await endSignIn(id)
        if (++ends === 3) await signedOut.promise
      } },
    })
    const taking = service.takeUnused(account.id, [])
    await walked.promise
    const asked = service.remove(account.id, NONE, STAYS)
    await vi.waitFor(() => { expect(ends).toBe(3) }, WAIT)
    walking.settle()
    await taking
    const next = await service.make('claude', 'made-2')
    if ('error' in next) throw new Error(next.error)
    signedOut.settle()
    expect(await asked).toEqual({ ok: true, stays: [] })
    expect([existsSync(next.account.home!), listed('claude', next.account.home!), added('claude').map(({ id }) => id)])
      .toEqual([true, true, [next.account.id]])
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

    it.each(ENGINES)('%s: one somebody is signed in to, while an agent runs whose home nobody knows', async (engine) => {
      const account = await adding(engine)
      signIn(account.home)
      await take(account, [row({ engine, active: true })])
      stays(account)
    }, SLOW)

    it.each<[AccountEngine, string]>([['claude', 'projects'], ['codex', 'sessions']])(
      "%s: one with a conversation of its own, while an agent runs whose home nobody knows", async (engine, history) => {
        const account = await adding(engine), at = join(account.home, history), talk = join(at, 'talk.jsonl')
        rmSync(at, { recursive: true, force: true })
        mkdirSync(at)
        writeFileSync(talk, '{}\n')
        await take(account, [row({ engine, active: true })])
        stays(account)
        expect(readFileSync(talk, 'utf8')).toBe('{}\n')
        expect(logged.at(-1)).toBe(`[accounts] ${engine} folder not taken away · an agent may use it`)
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
      await take(account, [], { door: { signInStands, endSignIn: async () => { isAdded(account.home) } } })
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

    it('one that somebody signed in to right before its folder was to go', async () => {
      const account = await adding()
      let ended = false
      await take(account, [], { door: { signInStands, endSignIn: async (id) => { await endSignIn(id); ended = true } }, env: async () => {
        // The first time the shell is asked once its sign-ins are ended is for the walk.
        if (ended) {
          signIn(account.home)
          isAdded(account.home)
        }
        return launch
      } })
      expect([signedIn(account.home), logged.at(-1)]).toEqual([true, '[accounts] claude folder not taken away · somebody signed in'])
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
    expect(await folders({ platform }).takeTwin(account.id)).toBe('gone')
    expect(started.map(({ args }) => args)).toEqual(logout ? [logout] : [])
    if (logout) expect([started[0]!.env?.[VARIABLE[engine]], started[0]!.env?.CODEX_REVOKE_TOKEN_URL_OVERRIDE]).toEqual([account.home, undefined])
    expect([existsSync(account.home), existsSync(setupRecord(account)), signedIn(other.home)]).toEqual([false, false, true])
    await store.look()
    expect(added(engine).map(({ id }) => id)).toEqual([other.id])
    // Taken away as a removal is (#5896): off the lists, and its number is never given again.
    const next = await folders().make(engine, 'made-3')
    if ('error' in next) throw new Error(next.error)
    expect([listed(engine, account.home), next.account.home]).toEqual([false, join(places(engine), '3')])
  }, SLOW)

  it('while a Remove of it is under way: it is left to that Remove', async () => {
    await kept('claude')
    const account = await adding('claude'), signingOut = held()
    signIn(account.home)
    let calls = 0
    const service = folders({ door: { signInStands, endSignIn: async (id) => {
      if (calls++ === 0) await signingOut.promise
      return endSignIn(id)
    } } })
    const asked = service.remove(account.id, NONE, STAYS)
    await vi.waitFor(() => { expect(calls).toBe(1) }, WAIT)
    expect(await service.takeTwin(account.id)).toBe('stays')
    expect(existsSync(account.home)).toBe(true)
    signingOut.settle()
    expect(await asked).toEqual({ ok: true, stays: [] })
    expect([existsSync(account.home), listed('claude', account.home)]).toEqual([false, false])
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
    expect(await folders({ platform: 'darwin' }).takeTwin(account.id)).toBe('gone')
    expect([existsSync(account.home), count()]).toEqual([false, before])
  }, SLOW)

  // The person's, who may put one there as the walk fails: marked, it would be taken away later.
  it.each<[string, (folder: string) => void, string]>([
    ['another folder is', (folder) => { mkdirSync(folder); writeFileSync(join(folder, 'notes.md'), 'theirs') }, 'FOLDER_CHANGED'],
    ['nothing is', () => {}, 'FOLDER_CHANGED'],
  ])('its walk fails and %s at its path: nothing is marked there as being added, and the log says so', async (_, put, why) => {
    await kept('claude')
    const account = await adding('claude')
    signIn(account.home)
    expect(await folders({ platform: 'linux', removeFolder: async (_engine, folder) => {
      renameSync(folder, join(dirname(folder), `.removing-2-${'0'.repeat(16)}`))
      put(folder)
      throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
    } }).takeTwin(account.id)).toBe('later')
    expect(existsSync(join(account.home, ADDING))).toBe(false)
    expect(logged).toEqual(expect.arrayContaining([`[accounts] claude folder not marked again · ${why}`, '[accounts] claude folder not taken away · EEXIST']))
  })

  it('its walk fails on a disk that can not say which folder is which: nothing is marked in one put at its path', async () => {
    await kept('claude')
    const account = await adding('claude')
    signIn(account.home)
    silentDisk.unnumbered = realpathSync(account.home)
    expect(await folders({ platform: 'linux', removeFolder: async (_engine, folder) => {
      renameSync(folder, join(dirname(folder), `.removing-2-${'0'.repeat(16)}`))
      mkdirSync(folder)
      throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
    } }).takeTwin(account.id)).toBe('later')
    expect(readdirSync(account.home)).toEqual([])
    expect(logged).toContain('[accounts] claude folder not marked again · FOLDER_CHANGED')
  })

  it.each([['signed out', 0], ['walked', 2]])('one somebody signed in to right before it is %s stays, and is not asked for again', async (_, after) => {
    await kept('claude')
    const account = await adding('claude')
    signIn(account.home)
    let ends = 0
    expect(await folders({ platform: 'linux', door: { signInStands, endSignIn: async (id) => { await endSignIn(id); ends++ } }, env: async () => {
      if (ends === after) isAdded(account.home)
      return launch
    } }).takeTwin(account.id)).toBe('stays')
    expect([signedIn(account.home), ends, logged.at(-1)]).toEqual([true, after, '[accounts] claude folder not taken away · somebody signed in'])
  })

  // Its mark is off before it is over: looked at the other way round, it would be neither running nor kept.
  it('one whose new sign-in ends well as it is asked about stays, and no sign-in is ended', async () => {
    await kept('claude')
    const account = await adding('claude')
    signIn(account.home)
    let ends = 0
    expect(await folders({ platform: 'linux', door: {
      signInStands: async () => { isAdded(account.home); return 'done' }, endSignIn: async (id) => { await endSignIn(id); ends++ },
    } }).takeTwin(account.id, [])).toBe('stays')
    expect([signedIn(account.home), ends]).toEqual([true, 0])
  })

  it('a link put in its place as it is asked for again stays, and is not asked for once more', async () => {
    const other = await kept('claude'), account = await adding('claude')
    // Its path is looked at before the shell is asked.
    const service = folders({ env: async () => {
      if (!lstatSync(account.home).isSymbolicLink()) {
        renameSync(account.home, join(root, 'was'))
        symlinkSync(other.home, account.home)
      }
      return {}
    } })
    expect(await service.takeTwin(account.id, [])).toBe('stays')
    expect(logged).toContain('[accounts] claude folder not taken away · another folder')
    expect(signedIn(other.home)).toBe(true)
  })

  it('its record goes also when who is in its place can not be read', async () => {
    const other = await kept('claude'), account = await adding('claude')
    signIn(account.home)
    expect(await folders({ platform: 'linux', identities: { read: async () => { throw new Error('EIO') } } }).takeTwin(account.id)).toBe('gone')
    expect(added('claude').map(({ id }) => id)).toEqual([other.id])
  })

  it.each<[string, () => Promise<Account>]>([
    ['one somebody kept', () => kept('claude')],
    ['one nobody has', async () => ({ id: 'nobody' }) as Account],
  ])('%s is never taken', async (_, which) => {
    const account = await which()
    expect(await folders().takeTwin(account.id)).toBe('stays')
    expect(started).toEqual([])
  })

  it('one whose sign-out fails stays', async () => {
    await kept('claude')
    const account = await adding('claude')
    signIn(account.home)
    // The login shell says nothing, so no sign-out can run: no clock races the logout.
    expect(await folders({ shellAnswers: async () => false }).takeTwin(account.id)).toBe('stays')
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
      const stays = { error: 'AGENT_STAYS', agents: [{ agentId: 'running', why: 'busy' }] }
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
      const before = contents(account.home), walked = walks()
      expect(await folders({ removeFolder: walked.removeFolder }).remove(account.id, async () => rows, leave)).toEqual({ error: 'IN_USE', agents: ['resumed'] })
      // One that runs holds the folder as it is.
      expect([started, walked.calls, contents(account.home), listed('claude', account.home)]).toEqual([[], [], before, true])
      rows = rows.filter(({ agentId }) => agentId === 'kept')
      expect(await folders().remove(account.id, async () => rows, leave)).toEqual({ ok: true, stays: [left[0]] })
    }, SLOW)

    it('an agent of the other engine, on System default or beside it, is none of them', async () => {
      const account = await mine()
      const rows = [row({ engine: 'codex', codexHome: account.home }), row({ claudeHome: `${account.home}-2` }), row({ transcriptPath: join(home, '.claude', 'projects', 'p', 's.jsonl') })]
      expect(await folders().remove(account.id, async () => rows, STAYS)).toEqual({ ok: true, stays: [] })
    })
  })

  it.each(ENGINES)('%s, in a folder Harness made: signed out there and nowhere else, then deleted, off the list and forgotten', async (engine) => {
    hasSetup()
    const account = await made(engine), other = await made(engine, 'made-2')
    // What its links lead to: System default's, which stays as it is.
    const standard = join(home, `.${engine}`)
    mkdirSync(join(standard, 'projects', 'p'), { recursive: true })
    writeFileSync(join(standard, 'projects', 'p', 's.jsonl'), '{}')
    symlinkSync(join(standard, 'projects'), join(account.home, 'linked-projects'), 'junction')
    const before = contents(standard), links = linksUnder(account.home)
    expect(existsSync(setupRecord(account))).toBe(true)
    // A key of the shell's, in any letter case as Windows takes them, and the shell's own folder.
    Object.assign(launch, Object.fromEntries(CLAUDE_ENV.map((name) => [name, ''])), { Anthropic_Api_Key: '', CLAUDE_CONFIG_DIR: join(root, 'shell'), CODEX_HOME: join(root, 'shell') })

    const walked = walks()
    expect(await folders({ removeFolder: walked.removeFolder }).remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect(started.map(({ args }) => args)).toEqual([LOGOUT[engine]])
    const { env = {} } = started[0]!
    expect(env[VARIABLE[engine]]).toBe(account.home)
    expect(Object.keys(env).filter((name) => CLAUDE_ENV.includes(name.toUpperCase()))).toEqual([])
    // Signed out before it was walked.
    expect(walked.calls).toEqual([1])
    expect([existsSync(account.home), signedIn(other.home)]).toEqual([false, true])
    expect(contents(standard)).toEqual(before)
    expect(added(engine).map(({ id }) => id)).toEqual([other.id])
    expect([listed(engine, account.home), listed(engine, other.home), store.removedFolders()]).toEqual([false, true, []])
    expect([existsSync(setupRecord(account)), existsSync(setupRecord(other))]).toEqual([false, true])
    expect(logged.at(-1)).toBe(`[accounts] ${engine} folder removed · unlinked ${links} · kept 0`)
  }, SLOW)

  // As on Windows, where the setup links the prompts so (claudeHistory.ts).
  it('claude, its history.jsonl a hard link to that of a System default that moved since: deleted, that file as it was', async () => {
    const account = await made('claude'), shared = join(home, '.claude', 'history.jsonl'), own = join(account.home, 'history.jsonl')
    mkdirSync(dirname(shared), { recursive: true })
    writeFileSync(shared, '{"display":"hi"}\n')
    rmSync(own, { force: true })
    linkSync(shared, own)
    launch.CLAUDE_CONFIG_DIR = join(root, 'moved')
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([existsSync(account.home), readFileSync(shared, 'utf8')]).toEqual([false, '{"display":"hi"}\n'])
    expect(logged.at(-1)).toMatch(/^\[accounts\] claude folder removed · unlinked \d+ · kept 0$/)
  }, SLOW)

  // A removed account's folder number is never given again: the account made next has another path, so another id, and a
  // late request that names the removed one's id reaches no account.
  it.each(ENGINES)('%s: the next account made is in a new folder, with a new id, and a Remove of the old id finds none', async (engine) => {
    const account = await made(engine)
    await store.setKey(account.id, 'a'.repeat(16))
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([existsSync(account.home), store.has(account.id)]).toEqual([false, false])
    const next = await folders().make(engine, 'made-2') as { account: Account & { home: string } }
    expect(next).toMatchObject({ account: { home: join(places(engine), '2'), adding: true, key: null } })
    expect(next.account.id).not.toBe(account.id)
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ error: 'NOT_FOUND' })
    expect([existsSync(next.account.home), added(engine).map(({ id }) => id)]).toEqual([true, [next.account.id]])
    // Nor after a restart, its record gone and its folder too.
    store = newStore()
    expect(await folders().make(engine, 'made-3')).toMatchObject({ account: { home: join(places(engine), '3') } })
  }, SLOW)

  // As a Remove cut short between its path leaving the list and its record going leaves it: the record still names the
  // folder, with its login. One marked removed whose folder is gone is the same.
  it.each<[string, (id: string) => Promise<void>]>([['left as it was', async () => {}], ['marked removed', (id) => store.remove(id)]])(
    'a record %s at a folder that is gone: the next account made is in another folder, with no login', async (_, leave) => {
      const account = await made()
      await store.setKey(account.id, 'a'.repeat(16))
      await leave(account.id)
      await unlink('claude', account.home)
      rmSync(account.home, { recursive: true })
      store = newStore()
      await store.look()
      expect(added('claude')).toEqual([])
      expect(await folders().make('claude', 'made-2')).toMatchObject({ account: { home: join(places('claude'), '2'), adding: true, key: null } })
    }, SLOW)

  // Codex's list, and so its records, name a folder by its real path (lib/codexProfiles.ts): with Harness's data folder
  // behind a link, the path the next folder is made at is another text for the same place.
  it('codex, its data folder behind a link: a record left at a folder that is gone keeps that number taken', async () => {
    const real = join(root, 'harness-data')
    mkdirSync(real)
    symlinkSync(real, join(home, '.harness'), 'junction')
    const account = await made('codex')
    expect(account.home).toBe(join(realpathSync(places('codex')), '1'))
    await store.setKey(account.id, 'a'.repeat(16))
    await unlink('codex', account.home)
    rmSync(account.home, { recursive: true })
    store = newStore()
    await store.look()
    expect(await folders().make('codex', 'made-2')).toMatchObject({ account: { home: join(realpathSync(places('codex')), '2'), adding: true, key: null } })
  }, SLOW)

  it('a history kept apart stays, and the folder with it: off the list, its record marked removed', async () => {
    const account = await made()
    // As an earlier release left it: its own folder, not a link.
    rmSync(join(account.home, 'projects'))
    mkdirSync(join(account.home, 'projects', 'p'), { recursive: true })
    writeFileSync(join(account.home, 'projects', 'p', 's.jsonl'), '{"uuid":"1"}\n')
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect(contents(account.home)).toEqual({ 'projects/p/s.jsonl': '{"uuid":"1"}\n' })
    expect([listed('claude', account.home), added('claude'), store.removedFolders()]).toEqual([false, [], [expect.objectContaining({ id: account.id, made: true })]])
    expect(logged.at(-1)).toMatch(/^\[accounts\] claude folder removed · unlinked \d+ · kept 1$/)
  }, SLOW)

  it('a file an agent that stays there wrote stays, with the folders that hold it', async () => {
    const account = await made()
    const file = join(account.home, 'kept', 'deep', 's.jsonl')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '{"uuid":"1"}\n')
    const rows = [row({ agentId: 'stays', claudeHome: account.home, transcriptPath: file, active: false })]
    const left: Stays[] = [{ agentId: 'stays', why: 'history_apart', files: [file] }]
    expect(await folders().remove(account.id, async () => rows, async () => ({ stays: left }))).toEqual({ ok: true, stays: left })
    expect(contents(account.home)).toEqual({ 'kept/deep/s.jsonl': '{"uuid":"1"}\n' })
    expect([listed('claude', account.home), store.removedFolders()]).toEqual([false, [expect.objectContaining({ id: account.id })]])
    expect(logged.at(-1)).toMatch(/^\[accounts\] claude folder removed · unlinked \d+ · kept 1$/)
  }, SLOW)

  // The move to System default stopped at its bound (stoppedToDefault.ts): the next start moves them, and finishes it.
  it('with agents still to move: signed out, but neither walked nor off the list, and its record marked removed', async () => {
    const account = await made(), before = contents(account.home)
    const rows = [row({ agentId: 'later', claudeHome: account.home, active: false })]
    const left: Stays[] = [{ agentId: 'later', why: 'later', files: [] }]
    const walked = walks()
    expect(await folders({ removeFolder: walked.removeFolder }).remove(account.id, async () => rows, async () => ({ stays: left }))).toEqual({ ok: true, stays: left })
    expect([started.length, walked.calls, signedIn(account.home)]).toEqual([1, [], false])
    const { 'fake-account.json': _signedIn, ...rest } = before
    expect(contents(account.home)).toEqual(rest)
    expect([listed('claude', account.home), added('claude'), store.removedFolders()]).toEqual([true, [], [expect.objectContaining({ id: account.id })]])
    expect(logged.at(-1)).toBe('[accounts] claude folder left for the next start · agents to move 1')
  }, SLOW)

  it('a walk that fails stops there: the account stays listed, and a second Remove finishes it', async () => {
    const account = await made()
    let fails = true
    const once: typeof removeFolder = (...asked) => {
      if (!fails) return removeFolder(...asked)
      fails = false
      return Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    }
    expect(await folders({ removeFolder: once }).remove(account.id, NONE, STAYS)).toEqual({ error: 'FOLDER_NOT_REMOVED' })
    expect([existsSync(account.home), listed('claude', account.home), added('claude').map(({ id }) => id), store.removedFolders()])
      .toEqual([true, true, [account.id], []])
    expect(logged.at(-1)).toBe('[accounts] claude folder not removed · EBUSY')
    expect(await folders({ removeFolder: once }).remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([existsSync(account.home), listed('claude', account.home), added('claude')]).toEqual([false, false, []])
  }, SLOW)

  // Its record is marked removed before its path leaves the list: whatever step fails after, the next start finds it.
  describe('cut short as its record changes', () => {
    const fails = async (): Promise<never> => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) }

    it('forgotten once its folder is gone: the next start finishes it', async () => {
      const account = await made()
      expect(await folders({ store: { ...store, forget: fails } }).remove(account.id, NONE, STAYS)).toEqual({ error: 'FOLDER_NOT_REMOVED' })
      expect(existsSync(account.home)).toBe(false)
      logged = []
      await folders().finishRemovals(NONE, STAYS)
      expect([store.has(account.id), listed('claude', account.home), store.removedFolders()]).toEqual([false, false, []])
      expect(logged).toEqual(['[accounts] claude old removals finished · 1 · kept 0'])
    }, SLOW)

    it('marked removed while its folder stays: it is listed still, and a second Remove finishes it', async () => {
      const account = await made()
      // As an earlier release left it: its own history, which stays.
      rmSync(join(account.home, 'projects'))
      mkdirSync(join(account.home, 'projects', 'p'), { recursive: true })
      writeFileSync(join(account.home, 'projects', 'p', 's.jsonl'), '{"uuid":"1"}\n')
      expect(await folders({ store: { ...store, remove: fails } }).remove(account.id, NONE, STAYS)).toEqual({ error: 'FOLDER_NOT_REMOVED' })
      expect([listed('claude', account.home), added('claude').map(({ id }) => id)]).toEqual([true, [account.id]])
      expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
      expect([listed('claude', account.home), store.removedFolders()]).toEqual([false, [expect.objectContaining({ id: account.id })]])
    }, SLOW)
  })

  it('past the bound of entries: the account stays listed, and a second Remove goes on', async () => {
    const account = await made(), most = REMOVAL_LIMITS.entries
    for (let n = 0; n < 8; n++) writeFileSync(join(account.home, `${n}.json`), '{}')
    REMOVAL_LIMITS.entries = 5
    try {
      expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ error: 'FOLDER_NOT_REMOVED' })
    } finally { REMOVAL_LIMITS.entries = most }
    expect([listed('claude', account.home), added('claude').map(({ id }) => id)]).toEqual([true, [account.id]])
    expect(logged.at(-1)).toBe('[accounts] claude folder not removed · TOO_MANY_ENTRIES')
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([existsSync(account.home), listed('claude', account.home)]).toEqual([false, false])
  }, SLOW)

  // Walks and makes go one at a time: a make never reads Harness's folders while a walk deletes in them.
  it('a make while a Remove deletes its folder waits its turn, and is a new account in a new folder', async () => {
    const account = await made(), reached = held(), release = held()
    await store.setKey(account.id, 'a'.repeat(16))
    const service = folders({ removeFolder: async (...asked) => {
      reached.settle()
      await release.promise
      return removeFolder(...asked)
    } })
    const removing = service.remove(account.id, NONE, STAYS)
    await Promise.race([reached.promise, removing])
    // Harness's folders answer nothing for now: a make that went on would ask them for the first free one.
    silentDisk.path = places('claude')
    const making = service.make('claude', 'made-2')
    await new Promise((resolve) => { setImmediate(resolve) })
    expect(silentDisk.asked).toEqual([])
    await answers()
    release.settle()
    expect(await removing).toEqual({ ok: true, stays: [] })
    expect(await making).toMatchObject({ account: { home: join(places('claude'), '2'), adding: true, key: null } })
  }, SLOW)

  it.each<[string, () => string]>([['elsewhere', () => join(root, 'moved')], ['beside it', () => join(places('claude'), 'moved')]])(
    'one whose folder is a link to another, %s, since: neither signed out nor walked, off the list and its record marked removed', async (_, at) => {
      const account = await made(), moved = at()
      // Another folder of files and a link of its own, the account's moved out of the way.
      renameSync(account.home, join(root, 'was'))
      mkdirSync(join(root, 'notes'))
      writeFileSync(join(root, 'notes', 'n.md'), 'Mine.')
      mkdirSync(moved)
      writeFileSync(join(moved, 'mine.md'), 'Mine.')
      symlinkSync(join(root, 'notes'), join(moved, 'notes'), 'junction')
      symlinkSync(moved, account.home, 'junction')
      const before = contents(moved)
      // Its id is that of the folder its path leads to now.
      await store.look()
      const [now] = added('claude')
      expect(now).toMatchObject({ home: account.home })
      const walked = walks()
      expect(await folders({ removeFolder: walked.removeFolder }).remove(now!.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
      expect([started, walked.calls, contents(moved), lstatSync(account.home).isSymbolicLink()]).toEqual([[], [], before, true])
      expect([listed('claude', account.home), added('claude'), store.removedFolders()]).toEqual([false, [], [expect.objectContaining({ id: now!.id })]])
    }, SLOW)

  it.each(ENGINES)('%s, in the person\'s own folder: signed out nowhere, and its sign-in is left alone', async (engine) => {
    const account = await mine(engine)
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([started, ended, signedIn(account.home), added(engine)]).toEqual([[], [], true, []])
  })

  it.each(ENGINES)("%s, in the person's own folder: Harness's links in it and its path go, and nothing else", async (engine) => {
    const standard = join(home, `.${engine}`)
    for (const [at, text] of [['projects/p/a.jsonl', '{"a":1}\n'], ['projects/p/b.jsonl', '{"b":1}\n'], ['projects/q/c.jsonl', '{"c":1}\n'], ['history.jsonl', '{"display":"hi"}\n']]) {
      mkdirSync(dirname(join(standard, at)), { recursive: true })
      writeFileSync(join(standard, at), text)
    }
    const folder = join(root, 'mine'), elsewhere = join(root, 'elsewhere')
    mkdirSync(folder)
    mkdirSync(elsewhere)
    signIn(folder)
    writeFileSync(join(elsewhere, 'n.md'), 'Mine.')
    writeFileSync(join(folder, 'settings.json'), '{}')
    // Harness's: to System default's entry of the same name. The person's own: anywhere else.
    symlinkSync(join(standard, 'projects'), join(folder, 'projects'), 'junction')
    if (canLinkFiles) symlinkSync(join(standard, 'history.jsonl'), join(folder, 'history.jsonl'), 'file')
    symlinkSync(elsewhere, join(folder, 'notes'), 'junction')
    const account = await theirs(engine, folder), before = contents(standard)
    logged = []
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect(contents(folder)).toEqual({ 'fake-account.json': JSON.stringify({ email: EMAIL, orgId: 'org-1' }), 'settings.json': '{}', notes: `-> ${elsewhere}` })
    expect([contents(standard), contents(elsewhere), started]).toEqual([before, { 'n.md': 'Mine.' }, []])
    expect([listed(engine, account.home), added(engine), store.removedFolders()]).toEqual([false, [], [expect.objectContaining({ id: account.id, made: false })]])
    expect(logged).toEqual([`[accounts] ${engine} folder of the person's · off the list`])
  })

  it("in the person's own folder, with agents still to move: its links and its path stay, and its record is marked removed", async () => {
    const account = await mine()
    symlinkSync(join(home, '.claude'), join(account.home, 'projects'), 'junction')
    const before = contents(account.home)
    const left: Stays[] = [{ agentId: 'later', why: 'later', files: [] }]
    const rows = [row({ agentId: 'later', claudeHome: account.home, active: false })]
    expect(await folders().remove(account.id, async () => rows, async () => ({ stays: left }))).toEqual({ ok: true, stays: left })
    expect([contents(account.home), listed('claude', account.home), added('claude')]).toEqual([before, true, []])
    expect(store.removedFolders()).toEqual([expect.objectContaining({ id: account.id, made: false })])
    expect(logged.at(-1)).toBe('[accounts] claude folder left for the next start · agents to move 1')
  })

  describe("in the person's own folder: whether their own Remove took it off, as its record says", () => {
    /** Of each folder record: removed or not, and whether by the person. */
    const records = () => (JSON.parse(readFileSync(join(data, 'accounts.json'), 'utf8')) as { folders: Record<string, unknown>[] }).folders
      .filter(({ home: at }) => at !== null).map(({ removed, removedByPerson }) => ({ removed, removedByPerson }))
    const BY_PERSON = [{ removed: true, removedByPerson: true }], BY_START = [{ removed: true, removedByPerson: undefined }]

    it.each(ENGINES)('%s: their Remove says so', async (engine) => {
      const account = await mine(engine)
      expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
      expect([listed(engine, account.home), records()]).toEqual([false, BY_PERSON])
    })

    it.each(ENGINES)("%s: a start's own removal doesn't", async (engine) => {
      const account = await mine(engine)
      await folders().finishRemovals(NONE, STAYS)
      expect([listed(engine, account.home), records()]).toEqual([false, BY_START])
    })

    it('their Remove with an agent to move later says so, also once the next start has finished it', async () => {
      const account = await mine('codex')
      const rows = async () => [row({ agentId: 'later', engine: 'codex', codexHome: account.home, active: false })]
      expect(await folders().remove(account.id, rows, async () => ({ stays: [{ agentId: 'later', why: 'later', files: [] }] }))).toMatchObject({ ok: true })
      expect([listed('codex', account.home), records()]).toEqual([true, BY_PERSON])
      store = newStore()
      await folders().finishRemovals(NONE, STAYS)
      expect([listed('codex', account.home), records()]).toEqual([false, BY_PERSON])
    })

    it("linked again by hand, nothing of it is left: a start that takes it off then doesn't say so", async () => {
      const account = await mine('codex'), service = folders()
      await service.remove(account.id, NONE, STAYS)
      expect(records()).toEqual(BY_PERSON)
      expect(await service.linkByHand(account.home, () => link('codex', account.home))).toEqual({ path: account.home })
      expect(records()).toEqual([])
      store = newStore()
      await folders().finishRemovals(NONE, STAYS)
      expect([listed('codex', account.home), records()]).toEqual([false, BY_START])
    })
  })

  // A logout can outlast an app's wait, and the app then asks again.
  // One folder listed by more than one text, all one account: Remove takes each off, as one left on the list would list the
  // folder still.
  it.each<[string, () => Promise<Account & { home: string }>]>([['Harness made', () => made()], ["of the person's", () => mine()]])(
    'a folder %s, listed by its path, with a separator at its end and by a link: after Remove, none of them is', async (_, which) => {
      const account = await which(), way = join(root, 'way')
      symlinkSync(account.home, way, 'junction')
      for (const text of [account.home + sep, way]) await link('claude', text)
      await store.look()
      expect(added('claude').map(({ id }) => id)).toEqual([account.id])
      expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
      expect([account.home, account.home + sep, way].map((text) => listed('claude', text))).toEqual([false, false, false])
    }, SLOW)

  it('asked twice at once: one logout and one walk, and both hear how it went', async () => {
    const account = await made(), walked = walks(), service = folders({ removeFolder: walked.removeFolder })
    expect(await Promise.all([service.remove(account.id, NONE, STAYS), service.remove(account.id, NONE, STAYS)])).toEqual([{ ok: true, stays: [] }, { ok: true, stays: [] }])
    expect([started.length, walked.calls.length]).toEqual([1, 1])
    expect(await service.remove(account.id, NONE, STAYS)).toEqual({ error: 'NOT_FOUND' })
  }, SLOW)

  it('the one in use: new agents are on System default', async () => {
    const account = await made()
    await store.use('claude', account.id)
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect(store.picked('claude').account.home).toBeNull()
  }, SLOW)

  it('whose folder is gone: with no logout, off the list and forgotten', async () => {
    const account = await made()
    rmSync(account.home, { recursive: true })
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([started, ended, added('claude'), listed('claude', account.home), store.removedFolders()]).toEqual([[], [], [], false, []])
  })

  // Gone, no text leads to it: the one that names it but for a separator at its end is still its own.
  it('whose folder is gone, listed also with a separator at its end: neither stays listed', async () => {
    const account = await made()
    await link('claude', account.home + sep)
    rmSync(account.home, { recursive: true })
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([listed('claude', account.home), listed('claude', account.home + sep)]).toEqual([false, false])
  })

  it.each<[string, AccountEngine, string, boolean]>([
    ['exits 0, still signed in', 'claude', 'kept', false], ['exits 0, still signed in', 'codex', 'kept', false],
    ['exits 1, still signed in', 'claude', 'fail', false], ['exits 1, still signed in', 'codex', 'fail', false],
    ['exits 1, signed out', 'claude', 'removed', true], ['exits 1, signed out', 'codex', 'removed', true],
  ])('a logout that %s: what the engine says of the folder afterwards counts (%s, %s)', async (_, engine, how, gone) => {
    const account = await made(engine)
    writeFileSync(join(account.home, 'fake-logout'), how)
    expect(await folders().remove(account.id, NONE, STAYS)).toEqual(gone ? { ok: true, stays: [] } : { error: 'SIGN_OUT_FAILED' })
    expect([added(engine).length, existsSync(account.home), signedIn(account.home), started.length]).toEqual(gone ? [0, false, false, 1] : [1, true, true, 1])
    expect(logged).toEqual(gone ? [expect.stringMatching(new RegExp(`^\\[accounts\\] ${engine} folder removed · unlinked \\d+ · kept 0$`))]
      : [`[accounts] ${engine} sign-out failed · still in · exit ${how === 'kept' ? 0 : 1}`])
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
    const waits = { signInStands, endSignIn: () => new Promise<never>(() => {}) }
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

  it('that the login shell names as System default, read only as the removal asks: nothing is signed out, nor walked', async () => {
    const account = await made()
    let read = false
    const shell: Partial<FoldersDeps> = {
      env: async () => read ? { ...launch, CLAUDE_CONFIG_DIR: account.home } : launch,
      shellAnswers: async () => read = true,
    }
    expect(await folders(shell).remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect([started, signedIn(account.home), added('claude'), listed('claude', account.home)]).toEqual([[], true, [], false])
    expect(store.removedFolders()).toEqual([expect.objectContaining({ id: account.id, made: true })])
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
    const swapped = (account: { home: string }, other: string) => folders({ door: { signInStands, endSignIn: async () => {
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

    // The store's look names a folder by its real path, so one that leads elsewhere is another account by then. Where that
    // look kept what it knew (its disk answered too late), the sign-out still signs out only the folder that was looked at.
    it('one beside it, which the folder leads to since it was looked at, while the store knows it as it was', async () => {
      const account = await made(), other = join(places('claude'), 'moved')
      mkdirSync(other); signIn(other)
      const service = folders({ store: { ...store, look: async () => {} }, door: { signInStands, endSignIn: async () => {
        renameSync(account.home, `${account.home}-was`)
        symlinkSync(other, account.home, 'junction')
      } } })
      expect(await service.remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
      expect([started, signedIn(other)]).toEqual([[], true])
    }, SLOW)

    it('System default, when the shell names one Harness made: it leaves the list, and is neither signed out nor walked', async () => {
      const account = await made(), before = contents(account.home)
      launch.CLAUDE_CONFIG_DIR = account.home
      expect(await folders().remove(account.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
      expect([started, contents(account.home), added('claude'), listed('claude', account.home)]).toEqual([[], before, [], false])
      expect(store.removedFolders()).toEqual([expect.objectContaining({ id: account.id, made: true })])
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
      const service = folders({ door: { signInStands, endSignIn: () => over.promise } })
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
      expect(await folders({ door: { signInStands, endSignIn: late } }).remove(account.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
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
    expect([existsSync(account!.home!), existsSync(setupRecord(account!))]).toEqual([false, false])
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
      expect.stringMatching(new RegExp(`^\\[accounts\\] ${engine} folder removed · unlinked \\d+ · kept 0$`)),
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
      await linkClaudeProfile(join(root, `linked-${i}`))
    }
    expect(await counting().make('claude', 'c1')).toEqual({ error: 'TOO_MANY' })
    expect(counts).toEqual(['claude too_many'])
  })

  it.each<[string, FoldersDeps['lists']['link']]>([
    ['refused', async () => ({ error: 'NOT_FOUND' })],
    ['throws', async () => { throw new Error('gone') }],
  ])('an add whose folder is not linked, as its link %s: failed', async (_, answer) => {
    expect(await counting({ lists: { link: answer, unlink } }).make('codex', 'c1')).toEqual({ error: 'FAILED' })
    expect(counts).toEqual(['codex failed'])
  })

  it('a remove: ok; in use: in_use; a sign-out that failed: failed; one that is none: nothing', async () => {
    const used = await made('claude', 'used'), failing = await made('claude', 'failing'), removed = await gone()
    expect(await counting().remove(used.id, async () => [row({ claudeHome: used.home })], STAYS)).toMatchObject({ error: 'IN_USE' })
    expect(await counting({ shellAnswers: async () => false }).remove(failing.id, NONE, STAYS)).toEqual({ error: 'SIGN_OUT_FAILED' })
    expect(await counting().remove(removed.id, NONE, STAYS)).toEqual({ ok: true, stays: [] })
    expect(await counting().remove('nobody', NONE, STAYS)).toEqual({ error: 'NOT_FOUND' })
    expect(counts).toEqual(['claude in_use', 'claude failed', 'claude ok'])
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
    await expect(counting().remove(id, async () => { throw broken }, STAYS)).rejects.toBe(broken)
    expect(counts).toEqual(['claude failed'])
  })

  // #5895's refusals: one that runs could not move (AGENT_STAYS), or a core that moves none (UNSUPPORTED).
  it('a refusal of the agents on it, as one that runs could not move or a core that moves none: in_use', async () => {
    const account = await made(), old = await made('claude', 'old')
    const on = async () => [row({ claudeHome: account.home, active: true })]
    expect(await counting().remove(account.id, on, async () => ({ error: 'AGENT_STAYS' }))).toEqual({ error: 'AGENT_STAYS' })
    expect(await counting().remove(old.id, NONE, async () => ({ error: 'UNSUPPORTED' }))).toEqual({ error: 'UNSUPPORTED' })
    expect(counts).toEqual(['claude in_use', 'claude in_use'])
  })

  it('a removal that stopped part way, FOLDER_NOT_REMOVED: failed', async () => {
    const account = await made()
    const busy = async (): Promise<never> => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }
    expect(await counting({ removeFolder: busy }).remove(account.id, NONE, STAYS)).toEqual({ error: 'FOLDER_NOT_REMOVED' })
    expect(counts).toEqual(['claude failed'])
  }, SLOW)

  it("a start's own removals count nothing: nobody asked for them", async () => {
    const account = await mine()
    await counting().finishRemovals(NONE, STAYS)
    expect(listed('claude', account.home)).toBe(false)
    expect(counts).toEqual([])
  })

  it("a person's Remove that waits for the start's run on its folder counts once, its own", async () => {
    const account = await mine()
    const rows = async () => [row({ agentId: 'stays', claudeHome: account.home, active: false })]
    const stays: Stays[] = [{ agentId: 'stays', why: 'history_apart', files: [] }]
    const leaving = held(), service = counting()
    const start = service.finishRemovals(rows, async () => { await leaving.promise; return { stays } })
    await vi.waitFor(() => { expect(service.isLeaving(account.id)).toBe(true) }, WAIT)
    const asked = service.remove(account.id, rows, async () => ({ stays }))
    leaving.settle()
    expect(await asked).toEqual({ ok: true, stays })
    await start
    expect(counts).toEqual(['claude ok'])
  })
})
