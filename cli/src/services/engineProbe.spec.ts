import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAccountStore, readAccountFolder, type AccountStore } from '../accounts/store.js'
import { ENGINE_PROBE_REQUESTS, type Asker } from '../core/api.js'
import { ENGINES } from '../engines/types.js'
import { LINKED_FILE as CLAUDE_LINKED } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import { supportsFirstPrompt } from '../lib/engineLaunch.js'
import { readShellForSignIn } from '../lib/enginePath.js'
import type { EngineAvailability, probeEngines } from '../lib/engineProbe.js'
import { whetherAnothers } from '../lib/addingAccount.js'
import { EngineSignIns, SHELL_NOT_READ, SIGN_IN_PINS, type EngineLogin } from '../lib/engineSignIn.js'
import { PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS, PRODUCT_USAGE_ACCOUNT_STATUS_METRICS } from '../lib/productUsageContract.js'
import { fakeCore } from '../testing/fakeCore.js'
import { startEngineProbe, type EngineProbeDeps } from './engineProbe.js'
import { processCoreApi } from './processCoreApi.js'

/** The real one, which a test may hold back. */
vi.mock('../accounts/store.js', async (original) => {
  const real = await original<typeof import('../accounts/store.js')>()
  return { ...real, readAccountFolder: vi.fn(real.readAccountFolder) }
})
vi.mock('../lib/enginePath.js', async (original) => ({ ...await original<typeof import('../lib/enginePath.js')>(), readShellForSignIn: vi.fn(async () => {}) }))

/** What the person's shell sets, and whether it says so when it is asked. */
const shell = vi.hoisted(() => ({ sets: {} as Record<string, string>, answers: true, fails: false }))
vi.mock('../lib/loginShellEnv.js', async (original) => ({
  ...await original<typeof import('../lib/loginShellEnv.js')>(), warmLoginShellEnvironment: async () => shell.sets,
  loginShellAnswers: async () => { if (shell.fails) throw new Error('fixture'); return shell.answers },
}))

const OWNER = { local: true, owner: true }
const GUEST = { local: false, owner: false, guest: 'kim@acme.io' }

function started(found: EngineAvailability[] | Error = []) {
  const probe = vi.fn<typeof probeEngines>(async () => { if (found instanceof Error) throw found; return found })
  return { probe, requests: startEngineProbe(fakeCore(), { probe }) }
}

describe('which engines this machine has, asked before a create', () => {
  it('answers the one request the core routes to it', () => {
    expect(Object.keys(started().requests)).toEqual([...ENGINE_PROBE_REQUESTS])
  })

  it('says for each engine whether it is installed, how to install it, and what this machine can do with it', async () => {
    const { requests } = started([
      { engine: 'claude', installed: true, command: 'claude', installable: false, signedIn: true, lastUsedAt: 1_794_000_000_000 },
      { engine: 'codex', installed: true, command: 'codex', installable: false, signedIn: null, lastUsedAt: undefined },
      { engine: 'cursor', installed: false, command: 'cursor-agent', installable: true },
      { engine: 'openclaw', installed: true, command: 'openclaw', installable: false, unavailable: 'needs Node 22' },
    ] as EngineAvailability[])
    const reply = await requests.engines_probe!({}, OWNER) as { engines: Array<Record<string, unknown>> }
    expect(reply.engines.map((entry) => entry.engine)).toEqual(['claude', 'codex', 'cursor', 'openclaw'])
    // Whether this machine can hand each a first prompt, read here and not where the caller runs (#1788); and that a
    // pane waits for an engine still downloading rather than installing it again.
    for (const entry of reply.engines) expect(entry).toMatchObject({ firstPrompt: supportsFirstPrompt(entry.engine as never), waitsForDownload: true })
    expect(reply.engines[0]).toEqual({ engine: 'claude', installed: true, command: 'claude', installable: false, installCommand: null,
      signedIn: true, lastUsedAt: 1_794_000_000_000, firstPrompt: true, waitsForDownload: true })
    // A sign-in that could not be read is unknown, with no last use; Codex says it takes a home of its own.
    expect(reply.engines[1]).toMatchObject({ signedIn: null, lastUsedAt: null, supportsCodexHome: true })
    expect(reply.engines[0]).not.toHaveProperty('supportsCodexHome')
    // One that can be installed here comes with the line the app shows first; one that says nothing of a sign-in has none.
    expect(reply.engines[2]).toMatchObject({ installed: false, installable: true })
    expect(typeof reply.engines[2]!.installCommand).toBe('string')
    expect(reply.engines[2]).not.toHaveProperty('signedIn')
    expect(reply.engines[2]).not.toHaveProperty('lastUsedAt')
    // Installed and unable to run here: New shows it and blocks Start.
    expect(reply.engines[3]).toMatchObject({ unavailable: 'needs Node 22' })
    expect(reply.engines[0]).not.toHaveProperty('unavailable')
  })

  it('probes the engines the caller shows, and all of them when it names none it knows', async () => {
    const { probe, requests } = started()
    await requests.engines_probe!({ engines: ['claude', 'no-such-engine', 7, 'codex'] }, OWNER)
    expect(probe).toHaveBeenLastCalledWith(['claude', 'codex'], { accounts: true, statusEndedByHarness: expect.any(Function) })
    // An older app sends nothing; a list of nothing it knows, or not a list, is the same.
    for (const engines of [undefined, [], ['no-such-engine'], 'claude']) {
      await requests.engines_probe!({ engines }, OWNER)
      expect(probe).toHaveBeenLastCalledWith(undefined, { accounts: true, statusEndedByHarness: expect.any(Function) })
    }
    expect(ENGINES).toContain('claude')
  })

  // A guest starts its own agents on its own sign-in: it needs which engines are installed, never whether the owner
  // is signed in to each or when the owner last used it (#4259, from #4216's security review).
  it('reads nothing of the owner\'s sign-in or last use for a guest', async () => {
    const { probe, requests } = started([{ engine: 'claude', installed: true, command: 'claude', installable: false }] as EngineAvailability[])
    const reply = await requests.engines_probe!({ engines: ['claude'] }, GUEST) as { engines: Array<Record<string, unknown>> }
    expect(probe).toHaveBeenLastCalledWith(['claude'], { accounts: false, statusEndedByHarness: expect.any(Function) })
    expect(reply.engines[0]).toMatchObject({ engine: 'claude', installed: true })
    expect(reply.engines[0]).not.toHaveProperty('signedIn')
    expect(reply.engines[0]).not.toHaveProperty('lastUsedAt')
  })

  // The probe answers for every engine whatever fails (lib/engineProbe.ts): one that could not run at all is this
  // service's failure, which its host says and answers SERVICE_FAILED (services/AGENTS.md), never an answer of its own.
  it('leaves a probe that could not run at all to its host', async () => {
    const { requests } = started(new Error('spawn EAGAIN'))
    await expect(requests.engines_probe!({}, OWNER)).rejects.toThrow('spawn EAGAIN')
  })

  // A `codex login status` still running a minute after its answer is ended by Harness (lib/engineAccount.ts): each such
  // end is counted under one name, with nothing of the engine, the account or the run.
  it('counts a status run Harness ended, by name alone (#5995)', async () => {
    const count = vi.fn()
    const probe = vi.fn<typeof probeEngines>(async (_engines, options) => { options?.statusEndedByHarness?.(); return [] })
    await startEngineProbe(fakeCore({ count }), { probe }).engines_probe!({ engines: ['codex'] }, OWNER)
    expect(count.mock.calls).toEqual([['account_status_codex_ended_by_harness']])
    expect(PRODUCT_USAGE_ACCOUNT_STATUS_METRICS).toContain('account_status_codex_ended_by_harness')
  })

  it('probes with the real probe unless given one', () => {
    expect(Object.keys(startEngineProbe(fakeCore()))).toEqual([...ENGINE_PROBE_REQUESTS])
  })

  // Chat UI's Sign in (Pixel, 2026-11-26): the engine's own login on this computer, asked by its owner alone.
  it('signs an engine in for this computer\'s owner, and never for a guest', async () => {
    const read = vi.fn(async (payload: Record<string, unknown>) => ({ ok: true, state: 'page', asked: payload.engine }))
    const requests = startEngineProbe(fakeCore(), { signIns: () => ({ read }) })
    expect(await requests.engine_sign_in!({ operationId: 'op1', engine: 'claude' }, OWNER)).toEqual({ ok: true, state: 'page', asked: 'claude' })
    expect(await requests.engine_sign_in!({ operationId: 'op1', engine: 'claude' }, GUEST)).toEqual({ error: 'OWNER_REQUIRED' })
    expect(read).toHaveBeenCalledTimes(1)
  })
})

describe('an added account signed in, named by its id', () => {
  const NOT_FOUND = { error: 'ACCOUNT_NOT_FOUND' }
  let root = '', data = ''
  let store: AccountStore
  let read: ReturnType<typeof vi.fn<EngineSignIns['read']>>

  const folder = (name: string): string => { const path = join(root, name); mkdirSync(path, { recursive: true }); return path }
  const idOf = (home: string): string => (['claude', 'codex'] as const).flatMap((engine) => store.list(engine)).find((account) => account.home === home)!.id
  /** The service as the edge host runs it: the core it is given there knows no machine id and no agent. */
  const requestsWith = (signIns: NonNullable<EngineProbeDeps['signIns']>) => startEngineProbe(processCoreApi(data, 'engineProbe'), { signIns })
  const asks = (payload: Record<string, unknown>, asker: Asker = OWNER) => requestsWith(() => ({ read })).engine_sign_in!({ operationId: 'op1', ...payload }, asker)

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'account-sign-in-')))
    data = folder('data')
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, root)
    for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) vi.stubEnv(name, undefined)
    symlinkSync(folder('really'), join(root, 'a link'), 'junction')
    for (const home of [folder('work'), join(root, 'a link')]) await linkClaudeProfile(home)
    await linkCodexProfile(folder('team'))
    store = createAccountStore(data, { now: Date.now })
    await store.look()
    read = vi.fn<EngineSignIns['read']>(async () => ({ ok: true, state: 'starting' }))
    vi.mocked(readAccountFolder).mockClear()
    vi.mocked(readShellForSignIn).mockClear()
  })
  afterEach(() => {
    Object.assign(shell, { sets: {}, answers: true })
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
    for (const file of [CLAUDE_LINKED, CODEX_LINKED]) rmSync(file, { recursive: true, force: true })
  })

  it('signs in under its folder, by the very text it was linked by', async () => {
    for (const [engine, name] of [['claude', 'work'], ['claude', 'a link'], ['codex', 'team']] as const) {
      const home = join(root, name), account = idOf(home)
      expect(await asks({ account, start: true })).toEqual({ ok: true, state: 'starting' })
      expect(read).toHaveBeenLastCalledWith({ operationId: 'op1', account, start: true }, { engine, home })
    }
  })

  it('is not found for System default, one removed, one whose folder is gone, and one nobody has: nothing starts', async () => {
    const removed = idOf(join(root, 'work')), gone = idOf(join(root, 'team'))
    await store.remove(removed)
    rmSync(join(root, 'team'), { recursive: true })
    const defaults = (['claude', 'codex'] as const).map((engine) => store.list(engine)[0]!.id)
    for (const account of [...defaults, removed, gone, 'nobody', '', null, 7]) {
      expect(await asks({ account, start: true })).toEqual(NOT_FOUND)
      // Nor does an engine beside it sign System default out.
      expect(await asks({ account, engine: 'claude', start: true })).toEqual(NOT_FOUND)
    }
    expect(read).not.toHaveBeenCalled()
  })

  // Claude Code and Codex take their folder from the shell: a login there would be in the place of System default's.
  it("is not found for a folder that is System default's by the shell's environment alone", async () => {
    const [work, team] = ['work', 'team'].map((name) => join(root, name))
    shell.sets = { CLAUDE_CONFIG_DIR: work, CODEX_HOME: team }
    for (const home of [work, team]) expect(await asks({ account: idOf(home), start: true })).toEqual(NOT_FOUND)
    expect(read).not.toHaveBeenCalled()
  })

  // The shell may set that very folder as System default's, and the login there would take the place of the person's own.
  it("doesn't start in a folder the person linked while their shell says nothing, and starts in one Harness made", async () => {
    const made = folder('.harness/claude-profiles/new')
    await linkClaudeProfile(made)
    await store.look()
    shell.answers = false
    for (const name of ['work', 'team']) {
      expect(await asks({ account: idOf(join(root, name)), start: true }))
        .toEqual({ error: 'SHELL_NOT_READ', detail: "Couldn't read your shell's setup. Try again." })
    }
    expect(read).not.toHaveBeenCalled()
    await asks({ account: idOf(made), start: true })
    // One that runs is followed, and ended, all the same.
    for (const payload of [{}, { cancel: true }]) await asks({ account: idOf(join(root, 'work')), ...payload })
    expect(read).toHaveBeenCalledTimes(3)
    shell.answers = true
    expect(await asks({ account: idOf(join(root, 'work')), start: true })).toEqual({ ok: true, state: 'starting' })
  })

  it('keeps the folders of its newest accounts alone, for how a sign-in into one taken away ended', async () => {
    const endOf = vi.fn<EngineSignIns['endOf']>(() => ({ ok: true, state: 'done' }))
    const signIn = requestsWith(() => ({ read, endOf })).engine_sign_in!
    for (let n = 0; n <= 128; n++) {
      vi.mocked(readAccountFolder).mockResolvedValueOnce({ engine: 'claude', home: `/accounts/${n}` })
      await signIn({ operationId: 'op1', account: `a${n}` }, OWNER)
    }
    vi.mocked(readAccountFolder).mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    expect(await signIn({ operationId: 'op1', account: 'a0' }, OWNER)).toEqual(NOT_FOUND)
    expect(await signIn({ operationId: 'op1', account: 'a1' }, OWNER)).toEqual({ ok: true, state: 'done' })
    expect(endOf.mock.calls).toEqual([['op1', 'claude', '/accounts/1']])
  })

  it('says that its folder does not answer, never that there is no such account', async () => {
    vi.mocked(readAccountFolder).mockRejectedValueOnce(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }))
    expect(await asks({ account: idOf(join(root, 'work')), start: true }))
      .toEqual({ error: 'NOT_ANSWERING', detail: "That account's folder doesn't answer. Try again." })
    expect(read).not.toHaveBeenCalled()
  })

  it('says the same while the list it is linked in cannot be read', async () => {
    const account = idOf(join(root, 'work'))
    rmSync(CLAUDE_LINKED)
    mkdirSync(CLAUDE_LINKED)
    for (const start of [true, undefined]) expect(await asks({ account, start })).toMatchObject({ error: 'NOT_ANSWERING' })
    expect(read).not.toHaveBeenCalled()
  })

  it('holds up none after it when the look at one fails', async () => {
    const { engine_sign_in: signIn } = requestsWith(() => ({ read })), account = idOf(join(root, 'work'))
    shell.fails = true
    const failed = expect(signIn!({ operationId: 'op1', account, start: true }, OWNER)).rejects.toThrow('fixture')
    const next = signIn!({ operationId: 'op2', account }, OWNER)
    await failed
    shell.fails = false
    expect(await next).toEqual({ ok: true, state: 'starting' })
    expect(read).toHaveBeenCalledTimes(1)
  })

  // Who the computer is shared with may control it, and is its `owner` so; the accounts are the person's own.
  it.each<[string, Asker]>([['a guest', GUEST], ['one the computer is shared with', { local: false, owner: true, accountOwner: false }]])(
    'is refused for %s', async (_, asker) => {
      expect(await asks({ account: idOf(join(root, 'work')), start: true }, asker)).toEqual({ error: 'OWNER_REQUIRED' })
      // Nor may they end whatever sign-in waits there, which a cancel with no operation id does.
      expect(await asks({ account: idOf(join(root, 'work')), operationId: undefined, cancel: true }, asker)).toEqual({ error: 'OWNER_REQUIRED' })
      expect(readAccountFolder).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
    })

  it("is signed in from another computer of the person's", async () => {
    expect(await asks({ account: idOf(join(root, 'work')), start: true }, { local: false, owner: true, accountOwner: true }))
      .toEqual({ ok: true, state: 'starting' })
  })

  // The shell may take 5 s to say its PATH (#6495).
  it('is not found once it is removed while the shell is read: nothing starts', async () => {
    const account = idOf(join(root, 'work'))
    vi.mocked(readShellForSignIn).mockImplementationOnce(async () => { await store.remove(account) })
    expect(await asks({ account, start: true })).toEqual(NOT_FOUND)
    expect(read).not.toHaveBeenCalled()
  })

  // Two phones may each be at one: their reads come in turns.
  it('reads the shell once for each sign-in to System default, and for nothing else', async () => {
    const { engine_sign_in: signIn } = requestsWith(() => ({ read }))
    for (const operationId of ['op1', 'op2', 'op1', 'op2', 'op1']) await signIn!({ operationId, engine: 'claude' }, OWNER)
    await signIn!({ engine: 'claude', firstRun: true }, OWNER)
    await signIn!({ operationId: 'op3', engine: 'claude', cancel: true }, OWNER)
    expect(readShellForSignIn).toHaveBeenCalledTimes(2)
  })

  it('reads the shell again for one it was not read for, tried again by the same id, and keeps the newest ids alone', async () => {
    const { engine_sign_in: signIn } = requestsWith(() => ({ read })), begin = (n: number) => signIn!({ operationId: `op${n}`, engine: 'claude' }, OWNER)
    read.mockResolvedValueOnce(SHELL_NOT_READ)
    expect(await begin(0)).toEqual(SHELL_NOT_READ)
    await begin(0)
    expect(readShellForSignIn).toHaveBeenCalledTimes(2)
    for (let n = 1; n <= 128; n++) await begin(n)
    vi.mocked(readShellForSignIn).mockClear()
    await begin(1)
    expect(readShellForSignIn).not.toHaveBeenCalled()
    await begin(0)
    expect(readShellForSignIn).toHaveBeenCalledOnce()
  })

  it("asks for no account's folder for the phone", async () => {
    await asks({ engine: 'claude' }, { local: false, owner: true })
    expect(read.mock.calls).toEqual([[{ operationId: 'op1', engine: 'claude' }]])
    expect(readAccountFolder).not.toHaveBeenCalled()
  })

  // Its folder may be slow to answer. A cancel that went first would find nothing to end, and the login would then start
  // with nobody at its page, its Codex account signed out.
  it('a cancel never passes the start it was sent after', async () => {
    const account = { engine: 'codex' as const, home: join(root, 'team') }
    let answers = (): void => {}
    vi.mocked(readAccountFolder)
      .mockImplementationOnce(() => new Promise((resolve) => { answers = () => resolve(account) }))
      .mockImplementationOnce(async () => account)
    const { engine_sign_in: signIn } = requestsWith(() => ({ read }))
    const start = signIn!({ operationId: 'op1', account: 'a1', start: true }, OWNER)
    const cancel = signIn!({ operationId: 'op1', account: 'a1', cancel: true }, OWNER)
    await new Promise((resolve) => { setImmediate(resolve) })
    expect(read).not.toHaveBeenCalled()
    answers()
    await Promise.all([start, cancel])
    expect(read.mock.calls.map(([{ start: starts, cancel: cancels }]) => [starts, cancels])).toEqual([[true, undefined], [undefined, true]])
  })

  describe('with the sign-ins themselves', () => {
    const PAGE = `https://auth.openai.com/oauth/authorize?client_id=${SIGN_IN_PINS.codex.client}`
      + `&redirect_uri=${encodeURIComponent('http://localhost:1455/auth/callback')}&state=s`
    const callback = 'http://localhost:1455/auth/callback?code=c&state=s'
    const child = () => Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null,
    })
    let login: ReturnType<typeof child>
    const start = vi.fn((): EngineLogin => {
      login = child()
      return { child: login as never, end: () => { login.exitCode = 1 }, done: () => {} }
    })
    const replay = vi.fn(async () => 302)
    const recorded = vi.fn()
    let ask: (payload: Record<string, unknown>) => unknown

    beforeEach(() => {
      for (const mock of [start, replay, recorded]) mock.mockClear()
      const { engine_sign_in: signIn } = requestsWith((ended) => new EngineSignIns(start, replay, undefined, recorded, recorded, recorded, undefined, ended))
      ask = (payload) => signIn!({ operationId: 'op1', ...payload }, OWNER)
    })

    it('refuses an engine beside an account: nothing starts', async () => {
      const account = idOf(join(root, 'team'))
      for (const engine of ['codex', 'claude', null]) expect(await ask({ account, engine, start: true })).toEqual({ error: 'INVALID_REQUEST' })
      expect(start).not.toHaveBeenCalled()
    })

    it('counts a sign-in as it ends, an account\'s and System default\'s alike, by name alone (#5944)', async () => {
      const count = vi.fn()
      const { engine_sign_in: signIn } = startEngineProbe(fakeCore({ dataDir: data, count }),
        { signIns: (ended) => new EngineSignIns(start, replay, undefined, recorded, recorded, recorded, undefined, ended) })
      expect(await signIn!({ operationId: 'op1', account: idOf(join(root, 'team')), start: true }, OWNER)).toEqual({ ok: true, state: 'starting' })
      login.emit('close', 0)
      expect(await signIn!({ operationId: 'op2', engine: 'codex' }, OWNER)).toEqual({ ok: true, state: 'starting' })
      login.emit('close', 0)
      expect(start).toHaveBeenCalledTimes(2)
      expect(count.mock.calls).toEqual([['account_sign_in_codex_done'], ['account_sign_in_codex_done']])
      expect(PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS).toContain('account_sign_in_codex_done')
    })

    // A login another added account has: its folder is taken away as it ends, and the sheet still reads that end (#5899).
    it('one taken away as already added still says so, and takes nothing more', async () => {
      const ALREADY = { error: 'ALREADY_ADDED', detail: 'This account is already added.' }
      const stop = whetherAnothers(async () => true)
      try {
        const account = idOf(join(root, 'team'))
        expect(await ask({ account, start: true })).toEqual({ ok: true, state: 'starting' })
        login.emit('close', 0)
        await vi.waitFor(async () => expect(await ask({ account })).toEqual(ALREADY))
        await store.remove(account)
        expect(await ask({ account })).toEqual(ALREADY)
        for (const sent of [{ callback }, { code: 'c' }, { start: true }, { cancel: true }]) expect(await ask({ account, ...sent })).toEqual(NOT_FOUND)
        expect(await ask({ account, operationId: 'op2' })).toEqual(NOT_FOUND)
        expect(start).toHaveBeenCalledTimes(1)
      } finally { stop() }
    })

    it('one removed while its page is open takes no redirect', async () => {
      const account = idOf(join(root, 'team'))
      expect(await ask({ account, start: true })).toEqual({ ok: true, state: 'starting' })
      login.stderr.write(`navigate to this URL to authenticate:\n\n${PAGE}\n`)
      await vi.waitFor(async () => expect(await ask({ account })).toEqual({ ok: true, state: 'page', url: PAGE, codeUrl: null }))
      await store.remove(account)
      for (const sent of [{ callback }, { code: 'c' }, {}, { start: true }]) expect(await ask({ account, ...sent })).toEqual(NOT_FOUND)
      expect(replay).not.toHaveBeenCalled()
      expect(start).toHaveBeenCalledTimes(1)
      login.emit('close', 1)
    })
  })
})
