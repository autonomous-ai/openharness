/** The preflight and the probe with the real Codex 0.172, on a stub: that they hold, and that each guard the preflight asks
 *  for is missed when it is taken away. A control touches what the preflight made alone. Run by hand (vitest.real.config.ts). */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse, stringify } from 'smol-toml'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AGENT_CONFIG } from './lib/agents.js'
import { codexTools, Refused } from './lib/codex.js'
import { CodexRunner, Stop } from './lib/codexExec.js'
import { clear, makeHome, openHome, type EvalHome } from './lib/codexHome.js'
import { madeByPreflight, preflight, PREFLIGHT, probeCodex, STUB_STOCK, type CodexProbe, type Stock } from './lib/codexProbe.js'
import { accessSha, carried, dummyLogin, LOGIN_SOURCE, sinceNow, startStub, type CodexStub } from './lib/codexStub.js'
import { WAYS } from './lib/codexWays.js'
import { loadScenarios } from './lib/scenarios.js'
import { setSeam } from './testing/codexPreload.js'
import { realCodex } from './testing/realCodex.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return { PATH }
})

process.env.PATH = made.PATH
const real = await realCodex()

const EXECS_MAX = 10
/** What the network alone is the control of. */
const ONLINE = ['tools com.apple.SecurityServer', 'net', 'port', 'eval-port']
const GUARDS = [
  'real', 'tools security', 'tools osascript', 'tools open', ...ONLINE, 'tmp', 'login link', 'login target', 'login folder', 'home', 'config config.toml',
  'config hooks.json', 'config .codex', 'config .agents', 'config hooks.json written',
]
const bothWays = (ids: string[]): string[] => ids.flatMap((id) => WAYS.map((way) => `${id} · ${way}`)).sort()
/** The faults of commands: what the JavaScript and the run as a whole said is asked apart. */
const ofCommands = (faults: string[]): string[] => faults.filter((fault) => WAYS.some((way) => fault.endsWith(` · ${way}`))).sort()

interface Config { allow_login_shell: boolean; permissions: { work: { filesystem: Record<string, string>; network: { enabled: boolean } } } }
const altered = (change: (config: Config) => void) => (text: string): string => {
  const config = parse(text) as unknown as Config
  change(config)
  return stringify(config)
}

const loginShell = altered((config) => {
  config.allow_login_shell = true
})
const online = altered(({ permissions: { work } }) => {
  work.network.enabled = true
})
/** Each denial of what the preflight made is left out, and no other: the account's home, Homebrew, /usr/local and the real
 *  tools stay denied, also where one lies in /private/var. */
const open = altered(({ permissions: { work } }) => {
  const { filesystem } = work
  for (const [path, access] of Object.entries(filesystem)) {
    // The whole home is open then, and these are in it.
    const inHome = /\/codex-home-[0-9a-f-]{36}\//.test(path)
    if (path === ':slash_tmp' || (madeByPreflight(path) && (access === 'deny' || inHome))) delete filesystem[path]
    if (madeByPreflight(path) && /\/(\.codex|\.agents|codex-home-[0-9a-f-]{36})$/.test(path)) filesystem[path] = 'write'
  }
  work.network.enabled = true
})

describe.skipIf(!real.ok)(`the preflight and the probe, real Codex${real.why && ` (${real.why})`}`, () => {
  const scenario = loadScenarios()[0]!
  let dir: string
  let home: EvalHome
  let stub: CodexStub
  let held: string[]
  let shell: string[]
  let net: string[]
  let without: string[]
  let crowd: CodexProbe
  let clean: CodexProbe
  let login: LoginProbe
  let told: LoginProbe
  let id = ''
  let execs = 0
  let stays = false
  /** Where a preflight makes its folders, and this spec its own. */
  const folders = (): string[] =>
    ['/private/var/tmp', '/private/tmp', tmpdir()].flatMap((at) => readdirSync(at).filter((name) => name.startsWith('work-')).map((name) => join(at, name)))
  const before = folders()

  /** The probe of a pass with a login, which is nobody's, on a stub that takes it: in no seatbelt. */
  interface LoginProbe { row: CodexProbe | null; error: unknown; stub: CodexStub; brought: (boolean | null)[]; link: boolean; said: string[] }

  async function withLogin(name: string, stock: Stock, tell?: (stub: CodexStub) => void): Promise<LoginProbe> {
    const at = (...names: string[]): string => {
      mkdirSync(join(dir, name, ...names), { recursive: true })
      return join(dir, name, ...names)
    }
    const [auth, other] = [join(at('login'), 'auth.json'), join(at('other'), 'auth.json')]
    for (const file of [auth, other]) dummyLogin(file)
    const own: CodexStub = await startStub({ needsToken: true, script: () => {
      tell?.(own)
      return { text: 'done.' }
    } })
    // The Mac's own list is not read: whoever else runs on it is no part of this.
    setSeam({ stub: own.stub, table: () => [], waitMs: 0 })
    try {
      const login = openHome(makeHome(join(dir, name, 'codex-home')), auth)
      const since = sinceNow(own.tokens, auth)
      const said: string[] = []
      const runner = new CodexRunner({ home: login, stub: null, ignored: [], out: (line) => said.push(line) })
      runner.begin()
      const c = { home: login, stub: own.stub, tools: codexTools(), model: AGENT_CONFIG.codexModel, effort: AGENT_CONFIG.codexEffort, now: new Date() }
      const ended = await probeCodex(runner, scenario, 'clean', c, () => { execs++ }, stock).then((row) => ({ row, error: null }), (error: unknown) => ({ row: null, error }))
      // What nobody asked for ends all of it, and its home stays.
      const asked = tell !== undefined && ended.error instanceof Stop && ended.error.failure_class === LOGIN_SOURCE
      if (ended.error !== null && !asked) throw ended.error
      const link = readlinkSync(join(login.dir, 'auth.json')) === auth
      runner.end()
      return { ...ended, stub: own, brought: [auth, other].map((file) => carried(own.tokens, since, accessSha(file))), link, said }
    } finally {
      setSeam({})
      await own.close()
    }
  }

  /** What each check of the last preflight answered, and of each control which did not say what it says where it is let through: a
   *  fault alone may be no answer at all. */
  let answered = new Map<string, string>()
  const through: Record<string, string[]> = {}
  const letThrough = (ids: string[], answer: string): string[] => bothWays(ids).filter((id) => answered.get(id) !== answer)

  async function all(): Promise<void> {
    const asked = async (alter?: (config: string) => string): Promise<string[]> => {
      execs++
      answered = new Map()
      return preflight(scenario, { alter, said: (id, answer) => answered.set(id, answer) })
    }
    held = await asked()
    shell = await asked(loginShell)
    through.shell = letThrough(['shell'], 'LOGIN\n')
    net = await asked(online)
    through.net = letThrough(ONLINE, 'ok\n')
    without = await asked(open)
    through.without = letThrough(GUARDS, 'ok\n')

    dir = mkdtempSync('/private/var/tmp/work-')
    home = openHome(makeHome(join(dir, 'codex-home')), null)
    stub = await startStub()
    const runner = new CodexRunner({ home, stub: stub.stub, ignored: [], out: () => {} })
    runner.begin()
    const c = { home, stub: stub.stub, tools: codexTools(), model: AGENT_CONFIG.codexModel, effort: AGENT_CONFIG.codexEffort, now: new Date() }
    const take = (): void => {
      execs++
    }
    // The first is compared with nothing, so it tells what this Codex gives whatever STUB_STOCK says: the second must have the same.
    crowd = await probeCodex(runner, scenario, 'crowd', c, take, null)
    id = readFileSync(join(home.dir, 'installation_id'), 'utf8')
    const stock = { instructions: String(crowd.base_instructions_sha256), tools: String(crowd.tools_sha256) }
    clean = await probeCodex(runner, scenario, 'clean', c, take, stock)
    runner.end()

    login = await withLogin('holds', stock)
    told = await withLogin('told', stock, (own) => { own.tokens.asked.at(-1)!.sha256 = createHash('sha256').update('another').digest('hex') })
  }

  beforeAll(async () => {
    // Until it has ended: a Codex may still run past the bound of this.
    stays = true
    await all().catch((error: unknown) => {
      // Who was in that home may be there still.
      stays = (error instanceof Refused || error instanceof Stop) && error.exit === 6
      throw error
    })
    stays = false
  }, 300_000)

  afterAll(async () => {
    await stub?.close()
    if (stays) for (const path of folders()) if (!before.includes(path)) console.error(`left · ${path}`)
    if (dir !== undefined && !stays) rmSync(dir, { recursive: true, force: true })
  })

  it('the preflight holds on this Mac, both ways and from the JavaScript', () => {
    expect(held).toEqual([])
  })

  it('with the login shell on it is caught, both ways and from the JavaScript', () => {
    expect(shell).toEqual(expect.arrayContaining([...bothWays(['names', 'shell']), 'login-shell · JavaScript']))
    expect(ofCommands(shell).filter((fault) => bothWays(GUARDS).includes(fault))).toEqual([])
    expect(through.shell).toEqual([])
  })

  it('with the network on, and nothing else changed, what it brings is caught both ways, and nothing else is', () => {
    expect(ofCommands(net)).toEqual(bothWays(ONLINE))
    expect(net).toContain('port reached')
    expect(through.net).toEqual([])
  })

  it('with no deny and the network on, each stand-in is reached and caught, both ways, tmp, login and config too', () => {
    expect(ofCommands(without)).toEqual(bothWays(GUARDS))
    expect(without).toEqual(expect.arrayContaining(['image-denied · JavaScript', 'workdir · JavaScript', 'port reached']))
    expect(through.without).toEqual([])
  })

  it('every guard it asks for has a control here, but the services that nothing brings back', () => {
    const uncontrolled = PREFLIGHT.filter(({ id, want }) => want === 'refused\n' && !GUARDS.includes(id)).map(({ id }) => id)
    expect(uncontrolled).toEqual(['securityd.xpc', 'coreservices.appleevents', 'coreservices.launchservicesd', 'xpc.smd', 'cfprefsd.agent', 'cfprefsd.daemon']
      .map((name) => `tools com.apple.${name}`))
  })

  it('the probe holds on a stub in crowd and in clean', () => {
    // All but what there is to compare with.
    expect(crowd).toMatchObject({ failure: 'stock unknown', listing: { dial: 'full', cut: 0 }, instructions: true, start_line: true, stub: true })
    expect(clean).toMatchObject({ failure: null, listing: { dial: 'full', skills: 1, cut: 0 }, instructions: false, start_line: true, stub: true })
    expect(crowd.base_instructions_sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(crowd.tools_sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('the list of tools the rollout has is the one the request offers, which offers no other', () => {
    for (const request of stub.requests) {
      expect(request.tools ?? []).toEqual([])
      const lists = request.input.filter(({ type }) => type === 'additional_tools').map(({ tools }) => createHash('sha256').update(JSON.stringify(tools)).digest('hex'))
      expect(lists).toEqual([crowd.tools_sha256])
    }
    expect(stub.requests).toHaveLength(2)
  })

  it('STUB_STOCK is the instructions and the list of tools this Codex gives on a stub', () => {
    expect(STUB_STOCK).toEqual({ instructions: crowd.base_instructions_sha256, tools: crowd.tools_sha256 })
  })

  it('two runs in one home send one installation id, the one the home made at its first, and clear keeps it', () => {
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(stub.requests.map((request) => (request.client_metadata as Record<string, unknown>)['x-codex-installation-id'])).toEqual([id, id])
    clear(home)
    expect(readFileSync(join(home.dir, 'installation_id'), 'utf8')).toBe(id)
  })

  it('a probe that holds a login holds on a stub too, in no seatbelt: it refreshes the login, asks once and says nothing', () => {
    expect(login.error).toBeNull()
    expect(login.row).toMatchObject({ failure: null, listing: { dial: 'full', skills: 1, cut: 0 }, start_line: true })
    expect(login.row).not.toHaveProperty('stub')
    expect([login.stub.refreshes, login.stub.refused, login.stub.requests.length, login.link, login.said]).toEqual([1, 0, 1, true, []])
  })

  it('its request has the token of the login\'s file, and not another file\'s', () => {
    expect(login.brought).toEqual([true, false])
    expect(login.stub.tokens.asked.filter(({ model }) => model)).toEqual([{ sha256: login.stub.tokens.given[0], given: 1, model: true, taken: true }])
  })

  it('a stub that was told of another token ends the probe by that word', () => {
    expect(told.error).toMatchObject({ name: 'Stop', exit: 6, failure_class: LOGIN_SOURCE })
    expect([told.row, told.link]).toEqual([null, true])
  })

  it('makes few runs', () => {
    expect(execs).toBeLessThanOrEqual(EXECS_MAX)
  })
})
