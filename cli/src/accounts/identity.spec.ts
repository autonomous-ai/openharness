import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexRateLimits } from '../lib/codexRateLimits.js'
import type { EngineStatusRun } from '../lib/engineAccount.js'
import { accountKey } from '../lib/quotaReports.js'
import { settingsText } from '../lib/settingsText.js'
import { answers, silentDisk } from '../testing/silentDisk.js'
import { LOOK_MS } from './answered.js'
import { createIdentities } from './identity.js'
import type { Account, AccountEngine } from './types.js'

vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))

/** What `claude auth status --json` prints for a subscription. */
const SIGNED_IN = {
  loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'a@example.invalid', orgId: 'org-1',
  orgName: 'Example Org', storedLoginOrganizationUuid: 'org-1', subscriptionType: 'max',
}
const CLAUDE_IN = {
  state: 'in', key: accountKey('claude', 'a@example.invalid:org-1'), email: 'a@example.invalid', organization: 'Example Org', plan: 'max',
}
const CODEX_IN = { state: 'in', key: accountKey('codex', 'acct-1'), email: null, organization: null, plan: null }
const CODEX_READ: CodexRateLimits = { ok: true, at: 1, account: 'acct-1', primary: null, secondary: null }
const SECRET = 'made-up-value'
const MB = 1024 * 1024

let root: string
let logged: string[]
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'harness-identity-'))
  logged = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(async () => {
  await answers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function folder(name: string, files: Record<string, string> = {}): string {
  const path = join(root, name)
  mkdirSync(path, { recursive: true })
  for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text)
  return path
}
const added = (engine: AccountEngine, home: string): Account => ({ id: home, engine, home, name: null, made: true, key: null, number: 1 })
const systemDefault = (engine: AccountEngine): Account => ({ id: `${engine}-default`, engine, home: null, name: null, made: false, key: null, number: null })

/** Stands in for the one bounded reader of JSON and TOML (./files.ts). */
async function readText(path: string): Promise<string | null> {
  const info = await stat(path).catch(() => null)
  if (!info) return null
  if (info.size > 8 * MB) throw Object.assign(new Error('too large'), { code: 'EFBIG' })
  return settingsText(await readFile(path))
}

/** No engine is started: [claude] is what its status prints, [codex] its exit code, [read] what its app-server says.
 *  [ends]: what each run was given to tell of its end by Harness, in turn; undefined for one given none. */
function signedIn({ claude = SIGNED_IN, codex = 0, read = CODEX_READ, env = {}, platform = 'linux' }: {
  claude?: Record<string, unknown> | string | null; codex?: number | null; read?: CodexRateLimits; env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
} = {}) {
  const says = { claude: claude as Record<string, unknown> | string | null, codex, read, now: 1_000_000 }
  const runs: Array<{ engine: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = []
  const reads: Array<string | undefined> = [], asked: Array<boolean | undefined> = []
  const ends: Array<(() => void) | undefined> = [], counted = vi.fn()
  const run = vi.fn<EngineStatusRun>(async (engine, args, under, ended) => {
    runs.push({ engine, args, env: under })
    ends.push(ended)
    if (engine === 'codex') return says.codex === null ? null : { code: says.codex, stdout: '' }
    if (says.claude === null) return null
    const out = typeof says.claude !== 'string' && says.claude.loggedIn === false
    return { code: out ? 1 : 0, stdout: typeof says.claude === 'string' ? says.claude : JSON.stringify(says.claude) }
  })
  const identities = createIdentities({
    readText, run, now: () => says.now, env: async () => ({ HOME: root, ...env }), platform, statusEndedByHarness: counted,
    codex: async ({ codexHome, fresh }) => { reads.push(codexHome); asked.push(fresh); return says.read },
  })
  return { says, run, runs, reads, asked, ends, counted, read: identities.read }
}

describe('who a Claude Code folder is signed in as', () => {
  it('is known by its email and organization, asked under that folder', async () => {
    const home = folder('work')
    const { read, runs } = signedIn({ env: { CLAUDE_CONFIG_DIR: folder('own') } })
    expect(await read(added('claude', home))).toEqual(CLAUDE_IN)
    expect(runs).toEqual([{ engine: 'claude', args: ['auth', 'status', '--json'], env: { HOME: root, CLAUDE_CONFIG_DIR: home } }])
  })

  it('has one key however the email is written', async () => {
    const { read } = signedIn({ claude: { ...SIGNED_IN, email: 'A@Example.invalid' } })
    expect(await read(added('claude', folder('work')))).toMatchObject({ key: CLAUDE_IN.key })
  })

  // Claude Code keeps a login by the variable as well as the folder, so naming the normal folder would ask for another.
  it('asks for System default in the environment as it is', async () => {
    const { read, runs } = signedIn()
    expect(await read(systemDefault('claude'))).toEqual(CLAUDE_IN)
    expect(runs.map(({ env }) => env)).toEqual([{ HOME: root }])
  })

  it('is known by the one organization an older Claude Code names', async () => {
    const { storedLoginOrganizationUuid: _, ...older } = SIGNED_IN
    expect(await signedIn({ claude: older }).read(added('claude', folder('work')))).toEqual(CLAUDE_IN)
  })

  it.each<[string, Record<string, unknown> | string | null]>([
    ['two organizations that differ', { ...SIGNED_IN, storedLoginOrganizationUuid: 'org-2' }],
    ['no organization', { ...SIGNED_IN, orgId: null, storedLoginOrganizationUuid: null }],
    ['no email', { ...SIGNED_IN, email: null }],
    ['no way it signed in', { ...SIGNED_IN, authMethod: undefined }],
    ['no answer', null],
    ['an answer that is not JSON', 'a notice'],
  ])('is unknown with %s', async (_, claude) => {
    expect(await signedIn({ claude }).read(added('claude', folder('work')))).toEqual({ state: 'unknown' })
  })

  it.each(['api_key', 'oauth_token'])('is no subscription signed in by %s', async (authMethod) => {
    expect(await signedIn({ claude: { ...SIGNED_IN, authMethod } }).read(added('claude', folder('work')))).toEqual({ state: 'apiKey' })
  })

  it('is signed out when Claude Code says so', async () => {
    expect(await signedIn({ claude: { loggedIn: false, authMethod: 'none' } }).read(added('claude', folder('work')))).toEqual({ state: 'out' })
  })

  it('is missing when the folder is gone, or is a file, and nothing is started', async () => {
    const { read, runs } = signedIn()
    writeFileSync(join(root, 'file'), '')
    expect(await read(added('claude', join(root, 'gone')))).toEqual({ state: 'missing' })
    expect(await read(added('claude', join(root, 'file')))).toEqual({ state: 'missing' })
    expect(runs).toEqual([])
  })
})

describe('a Claude Code folder that is no subscription, whatever login is saved there', () => {
  const NAMES = [
    'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_FOUNDRY',
    'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_GATEWAY',
  ]
  const settings: Array<[string, Record<string, unknown>]> = [
    ...NAMES.map((name): [string, Record<string, unknown>] => [name, { env: { [name]: SECRET } }]),
    ['apiKeyHelper', { apiKeyHelper: SECRET }],
  ]

  it.each(settings)('its settings.json has %s: an added account', async (_, has) => {
    const { read, runs } = signedIn()
    expect(await read(added('claude', folder('work', { 'settings.json': JSON.stringify(has) })))).toEqual({ state: 'apiKey' })
    expect(runs).toEqual([])
  })

  it.each(settings)('its settings.json has %s: System default', async (_, has) => {
    folder('.claude', { 'settings.json': JSON.stringify(has) })
    expect(await signedIn().read(systemDefault('claude'))).toEqual({ state: 'apiKey' })
    const moved = folder('moved', { 'settings.json': JSON.stringify(has) })
    expect(await signedIn({ env: { HOME: folder('empty'), CLAUDE_CONFIG_DIR: moved } }).read(systemDefault('claude'))).toEqual({ state: 'apiKey' })
  })

  it.each(NAMES)('the environment has %s', async (name) => {
    const { read, runs } = signedIn({ env: { [name]: SECRET } })
    expect(await read(added('claude', folder('work')))).toEqual({ state: 'apiKey' })
    expect(runs).toEqual([])
  })

  it('is one with a flag that is not text, as JSON lets a person write it', async () => {
    const home = folder('work', { 'settings.json': '{"env":{"CLAUDE_CODE_USE_BEDROCK":1}}' })
    expect(await signedIn().read(added('claude', home))).toEqual({ state: 'apiKey' })
  })

  it.each<[string, unknown]>([
    ['empty values', { env: Object.fromEntries(NAMES.map((name) => [name, ''])), apiKeyHelper: '' }],
    ['other names', { env: { ANTHROPIC_MODEL: 'a-model', HTTP_PROXY: 'http://proxy.example.invalid' }, model: 'a-model' }],
    ['no env', {}],
  ])('is still one with %s', async (_, has) => {
    const home = folder('work', { 'settings.json': JSON.stringify(has) })
    expect(await signedIn({ env: { ANTHROPIC_API_KEY: '' } }).read(added('claude', home))).toEqual(CLAUDE_IN)
  })

  it('one added in the 60 s is seen by a fresh read, which starts nothing', async () => {
    const home = folder('work'), { read, runs } = signedIn()
    expect(await read(added('claude', home))).toEqual(CLAUDE_IN)
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ apiKeyHelper: SECRET }))
    expect(await read(added('claude', home), true)).toEqual({ state: 'apiKey' })
    expect(await read(added('claude', home))).toEqual({ state: 'apiKey' })
    expect(runs).toHaveLength(1)
  })

  it.each([
    ['is not JSON', `{"env":{"ANTHROPIC_API_KEY":"${SECRET}"`],
    ['is no object', '["env"]'],
    ['is over 8 MB', `{}${' '.repeat(8 * MB)}`],
  ])('is unknown when its settings.json %s', async (_, text) => {
    const { read, runs } = signedIn()
    expect(await read(added('claude', folder('work', { 'settings.json': text })))).toEqual({ state: 'unknown' })
    expect(runs).toEqual([])
  })
})

describe('who a Codex folder is signed in as', () => {
  it('is the account its app-server names, with the key usage_read gives it', async () => {
    const home = folder('codex')
    const { read, runs, reads } = signedIn()
    expect(await read(added('codex', home))).toEqual(CODEX_IN)
    expect(runs).toEqual([{ engine: 'codex', args: ['login', 'status'], env: { HOME: root, CODEX_HOME: home } }])
    expect(reads).toEqual([home])
  })

  it('reads System default where a launch finds it', async () => {
    const own = folder('own', { 'config.toml': 'model = "a-model"\n' })
    const { read, reads } = signedIn({ env: { CODEX_HOME: own } })
    expect(await read(systemDefault('codex'))).toEqual(CODEX_IN)
    expect(reads).toEqual([own])
  })

  it.each([
    ['at the top', `model_provider = "${SECRET}"\n[profiles.work]\nmodel = "a-model"\n`, { state: 'apiKey' }],
    ['as openai', 'model_provider = "openai"\n', CODEX_IN],
    ['only inside a profile', `[profiles.work]\nmodel_provider = "${SECRET}"\n`, CODEX_IN],
    ['in a comment', `# model_provider = "${SECRET}"\n`, CODEX_IN],
    ['in a file that is not TOML', `model_provider = "${SECRET}\n`, { state: 'unknown' }],
    ['in a file over 8 MB', `${'#'.repeat(8 * MB)}\n`, { state: 'unknown' }],
  ])('a config.toml that names its provider %s', async (_, text, identity) => {
    const home = folder('codex', { 'config.toml': text })
    const { read, runs } = signedIn()
    expect(await read(added('codex', home))).toEqual(identity)
    expect(runs).toHaveLength(identity === CODEX_IN ? 1 : 0)
    expect(await signedIn({ env: { CODEX_HOME: home } }).read(systemDefault('codex'))).toEqual(identity)
  })

  it('is signed out at exit 1, and its app-server is not asked', async () => {
    const { read, reads } = signedIn({ codex: 1 })
    expect(await read(added('codex', folder('codex')))).toEqual({ state: 'out' })
    expect(reads).toEqual([])
  })

  it('is missing when the folder is gone', async () => {
    expect(await signedIn().read(added('codex', join(root, 'gone')))).toEqual({ state: 'missing' })
  })

  it.each<[string, { codex?: null; read?: CodexRateLimits }]>([
    ['no answer', { codex: null }],
    ['an account it does not name', { read: { ...CODEX_READ, account: null } as CodexRateLimits }],
    // A key gives no limits, and neither does a login that ran out: Codex says the same of both.
    ['a login that gives no limits', { read: { ok: false, reason: 'signedOut' } }],
    ['a read that is late', { read: { ok: false, reason: 'late', settled: Promise.resolve(CODEX_READ) } }],
  ])('is unknown with %s', async (_, says) => {
    expect(await signedIn(says).read(added('codex', folder('codex')))).toEqual({ state: 'unknown' })
  })
})

describe('when the engine is asked', () => {
  it('once in 60 s a folder, and again by a fresh read', async () => {
    const work = added('claude', folder('work')), { read, runs, says } = signedIn()
    await read(work)
    says.now += 59_999
    await read(work)
    expect(runs).toHaveLength(1)
    await read(added('claude', folder('other')))
    expect(runs).toHaveLength(2)
    says.claude = { loggedIn: false }
    expect(await read(work, true)).toEqual({ state: 'out' })
    expect(runs).toHaveLength(3)
    says.now += 60_000
    await read(work)
    expect(runs).toHaveLength(4)
  })

  // Codex's app-server answers are kept a minute of their own (lib/codexRateLimits.ts): the account before a sign-in.
  it('a fresh read of Codex passes its kept answer by', async () => {
    const work = added('codex', folder('codex')), { read, asked } = signedIn()
    await read(work)
    await read(work, true)
    expect(asked).toEqual([false, true])
  })

  it('again when the clock was set back', async () => {
    const work = added('claude', folder('work')), { read, runs, says } = signedIn()
    await read(work)
    says.now -= 3_600_000
    await read(work)
    expect(runs).toHaveLength(2)
  })

  it('again after an unknown by a fresh read, or once its minute is over', async () => {
    const work = added('claude', folder('work')), { read, says } = signedIn({ claude: null })
    expect(await read(work)).toEqual({ state: 'unknown' })
    says.claude = SIGNED_IN
    expect(await read(work)).toEqual({ state: 'unknown' })
    expect(await read(work, true)).toEqual(CLAUDE_IN)
    says.claude = null
    expect(await read(work, true)).toEqual({ state: 'unknown' })
    says.claude = SIGNED_IN
    says.now += 60_000
    expect(await read(work)).toEqual(CLAUDE_IN)
  })

  /** Each run waits here until the case lets it end. */
  function held() {
    const asked = signedIn(), ends: Array<() => void> = []
    const answer = asked.run.getMockImplementation()!
    asked.run.mockImplementation(async (...ask) => {
      const said = await answer(...ask)
      await new Promise<void>((resolve) => { ends.push(resolve) })
      return said
    })
    const started = (count: number) => vi.waitFor(() => expect(ends).toHaveLength(count))
    return { ...asked, ends, started }
  }

  it('once for those who ask together', async () => {
    const work = added('claude', folder('work')), { read, runs, ends, started } = held()
    const both = [read(work), read(work)]
    await started(1)
    ends[0]!()
    expect(await Promise.all(both)).toEqual([CLAUDE_IN, CLAUDE_IN])
    expect(runs).toHaveLength(1)
  })

  // The run under way may have looked before the sign-out that the fresh read is about.
  it('a fresh read is never answered by a run that began before it, and two share the next', async () => {
    const work = added('claude', folder('work')), { read, runs, says, ends, started } = held()
    const first = read(work)
    await started(1)
    says.claude = { loggedIn: false }
    const fresh = [read(work, true), read(work, true)]
    ends[0]!()
    expect(await first).toEqual(CLAUDE_IN)
    const late = read(work)
    await started(2)
    ends[1]!()
    expect(await Promise.all([...fresh, late])).toEqual(Array(3).fill({ state: 'out' }))
    expect(runs).toHaveLength(2)
  })

  // A fifth status command of an engine is refused (lib/engineAccount.ts), so a list of six accounts asked all at once
  // would show two as unknown.
  it('one folder of an engine after another, the other engine beside it', async () => {
    const { read, runs, ends, started } = held()
    const asked = ['a', 'b'].map((name) => read(added('claude', folder(name))))
    const codex = read(added('codex', folder('codex')))
    await started(2)
    expect(runs.map(({ engine }) => engine).sort()).toEqual(['claude', 'codex'])
    for (const end of ends) end()
    expect(await asked[0]).toEqual(CLAUDE_IN)
    expect(await codex).toEqual(CODEX_IN)
    await started(3)
    ends[2]!()
    expect(await asked[1]).toEqual(CLAUDE_IN)
  })

  // Those after it wait for it, so without an end it would leave every account of its engine unknown.
  it('a folder that does not answer is unknown after its time, never missing, holds no other, and is not asked again until it has', async () => {
    const home = silentDisk.path = folder('silent'), { read, runs } = signedIn()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let said: unknown
    void Promise.all([read(added('claude', home)), read(added('claude', folder('work')))]).then((both) => { said = both })
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await vi.waitFor(() => expect(said).toEqual([{ state: 'unknown' }, CLAUDE_IN]))
    expect(await read(added('claude', home), true)).toEqual({ state: 'unknown' })
    expect([silentDisk.asked.length, runs.length]).toEqual([1, 1])
    answers()
    await vi.waitFor(async () => expect(await read(added('claude', home), true)).toEqual(CLAUDE_IN))
  })

  // An idle daemon asked an unplaceable Codex sign-in again, and logged it, every 30 s all night: `codex login status`
  // gave no answer in time, as its log said (#5989).
  it('again after an unknown only once its back-off is over, 1 min doubling, and it is said once', async () => {
    const work = added('codex', folder('codex')), { read, runs, says } = signedIn({ codex: null })
    const at: number[] = []
    for (let look = 0; look <= 20; look++) {
      const before = runs.length
      expect(await read(work)).toEqual({ state: 'unknown' })
      if (runs.length > before) at.push(look / 2)
      says.now += 30_000
    }
    expect(at).toEqual([0, 1, 3, 7])
    expect(logged).toEqual(['[accounts] codex identity unknown · no answer'])
    expect(await read(work, true)).toEqual({ state: 'unknown' })
    expect(runs).toHaveLength(5)
    says.codex = 0
    expect(await read(work, true)).toEqual(CODEX_IN)
    says.codex = null
    says.now += 60_000
    expect(await read(work)).toEqual({ state: 'unknown' })
    expect(logged).toHaveLength(2)
    // A known answer starts the back-off over: a minute again, not the 16 the unknowns in a row had come to.
    says.now += 59_999
    await read(work)
    expect(runs).toHaveLength(7)
    says.now += 1
    await read(work)
    expect(runs).toHaveLength(8)
  })

  it('again after an unknown within half an hour, however many came in a row', async () => {
    const work = added('codex', folder('codex')), { read, runs, says } = signedIn({ codex: null })
    const at: number[] = []
    for (let minute = 0; minute <= 120; minute++) {
      const before = runs.length
      await read(work)
      if (runs.length > before) at.push(minute)
      says.now += 60_000
    }
    expect(at).toEqual([0, 1, 3, 7, 15, 31, 61, 91])
  })

  it('an ask that fails is unknown, and the next fresh one is asked', async () => {
    const work = added('claude', folder('work')), { read, run } = signedIn()
    run.mockRejectedValueOnce(new Error(`${SECRET} in ${root}`))
    expect(await read(work)).toEqual({ state: 'unknown' })
    expect(await read(work, true)).toEqual(CLAUDE_IN)
  })
})

/** What a Codex folder's unknown sign-in says on a Mac while its last status run there is one Harness ended (#6006). */
const KEYCHAIN = "Codex may be waiting for keychain access. Allow it, then refresh."

describe('a Codex folder whose last status run Harness ended (#6006)', () => {
  /** [platform]'s reader, whose first Codex run there hung and was ended by Harness after its unknown. */
  async function endedOnce(platform: NodeJS.Platform, account = added('codex', folder('codex'))) {
    const asks = signedIn({ codex: null, platform })
    expect(await asks.read(account)).toEqual({ state: 'unknown' })
    asks.ends[0]!()
    return { ...asks, account }
  }

  it('on a Mac, an unknown read there says so from then on, and the end is still counted', async () => {
    const { read, account, counted } = await endedOnce('darwin')
    expect(await read(account)).toEqual({ state: 'unknown', unknownLine: KEYCHAIN })
    expect(await read(account, true)).toEqual({ state: 'unknown', unknownLine: KEYCHAIN })
    expect(counted).toHaveBeenCalledOnce()
  })

  // An unknown stands a minute and more, unasked (#5989), and Harness ends its hung run while it stands.
  it('on a Mac, an unknown kept through its back-off says so once the run is ended, and a refresh asks at once', async () => {
    const { read, account, runs, says } = await endedOnce('darwin')
    says.now += 30_000
    expect(await read(account)).toEqual({ state: 'unknown', unknownLine: KEYCHAIN })
    says.now += 30_000
    expect(await read(account)).toEqual({ state: 'unknown', unknownLine: KEYCHAIN })
    says.now += 90_000
    expect(await read(account)).toEqual({ state: 'unknown', unknownLine: KEYCHAIN })
    expect(runs).toHaveLength(2)
    // A person's refresh asks at once, back-off or not.
    expect(await read(account, true)).toEqual({ state: 'unknown', unknownLine: KEYCHAIN })
    expect(runs).toHaveLength(3)
  })

  it('System default the same, by the folder a launch finds', async () => {
    const { read } = await endedOnce('darwin', systemDefault('codex'))
    expect(await read(systemDefault('codex'))).toEqual({ state: 'unknown', unknownLine: KEYCHAIN })
  })

  it.each<NodeJS.Platform>(['linux', 'win32'])('on %s, nothing is said', async (platform) => {
    const { read, account, counted } = await endedOnce(platform)
    expect(await read(account)).toEqual({ state: 'unknown' })
    expect(counted).toHaveBeenCalledOnce()
  })

  it('a later run there that answers takes it off, whatever it says', async () => {
    const { read, account, says } = await endedOnce('darwin')
    says.codex = 1
    expect(await read(account, true)).toEqual({ state: 'out' })
    says.codex = null
    expect(await read(account, true)).toEqual({ state: 'unknown' })
  })

  it('an answer that leaves it unknown takes it off too: only a run that did not answer says so', async () => {
    const { read, account, says } = await endedOnce('darwin')
    Object.assign(says, { codex: 0, read: { ok: false, reason: 'signedOut' } })
    expect(await read(account, true)).toEqual({ state: 'unknown' })
  })

  it('a run ended after a later one answered does not put it back', async () => {
    const asks = signedIn({ codex: null, platform: 'darwin' }), account = added('codex', folder('codex'))
    expect(await asks.read(account)).toEqual({ state: 'unknown' })
    asks.says.codex = 1
    expect(await asks.read(account, true)).toEqual({ state: 'out' })
    asks.ends[0]!()
    asks.says.codex = null
    expect(await asks.read(account, true)).toEqual({ state: 'unknown' })
  })

  it('is of that folder alone', async () => {
    const { read } = await endedOnce('darwin')
    expect(await read(added('codex', folder('other')))).toEqual({ state: 'unknown' })
  })

  it('a Claude Code account never says it, and its runs are given nothing to tell', async () => {
    const asks = signedIn({ codex: null, claude: null, platform: 'darwin' }), home = folder('both')
    expect(await asks.read(added('codex', home))).toEqual({ state: 'unknown' })
    asks.ends[0]!()
    expect(await asks.read(added('claude', home))).toEqual({ state: 'unknown' })
    expect(await asks.read(systemDefault('claude'))).toEqual({ state: 'unknown' })
    expect(asks.runs.map(({ engine }) => engine)).toEqual(['codex', 'claude', 'claude'])
    expect(asks.ends.slice(1)).toEqual([undefined, undefined])
  })
})

describe('what is logged', () => {
  it('says why it is unknown, with no email, organization, folder or value', async () => {
    const bad = folder('bad', { 'settings.json': `{"env":{"ANTHROPIC_API_KEY":${SECRET}`, 'config.toml': `model_provider = ${SECRET}` })
    await signedIn().read(added('claude', bad))
    await signedIn().read(added('codex', bad))
    await signedIn({ claude: { ...SIGNED_IN, storedLoginOrganizationUuid: 'org-2' } }).read(added('claude', folder('work')))
    await signedIn({ claude: null }).read(added('claude', folder('work')))
    await signedIn({ read: { ok: false, reason: 'signedOut' } }).read(added('codex', folder('codex')))
    const failing = signedIn()
    failing.run.mockRejectedValue(new Error(`${SECRET} in ${root}`))
    await failing.read(added('claude', folder('work')))
    expect(logged).toEqual([
      '[accounts] claude identity unknown · settings SyntaxError',
      '[accounts] codex identity unknown · settings TomlError',
      '[accounts] claude identity unknown · organization',
      '[accounts] claude identity unknown · no answer',
      '[accounts] codex identity unknown · signedOut',
      '[accounts] claude identity unknown · Error',
    ])
  })

  it('is nothing when it is known, a key in its settings.json too', async () => {
    await signedIn().read(added('claude', folder('work')))
    await signedIn().read(added('claude', folder('key', { 'settings.json': JSON.stringify({ apiKeyHelper: SECRET }) })))
    await signedIn({ codex: 1 }).read(added('codex', folder('codex')))
    await signedIn().read(added('claude', join(root, 'gone')))
    expect(logged).toEqual([])
  })
})
