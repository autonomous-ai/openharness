/** codex-check.ts and checks/sandbox.ts with no Codex: each preflight, the code mode check and realCodex are stand-ins, the
 *  account is one too, and what a check makes in a folder all of this Mac shares is made in the spec's own. */
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { parse } from 'smol-toml'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { claim, type Claim } from './checks/claim.js'
import { NO_CONTROL, run as sandbox } from './checks/sandbox.js'
import { main } from './codex-check.js'
import { Refused } from './lib/codex.js'
import { configText, type RunShape } from './lib/codexConfig.js'
import { openHome } from './lib/codexHome.js'
import { PREFLIGHT } from './lib/codexProbe.js'
import { JS_CHECKS, NO_ANSWER, WAYS, type Way } from './lib/codexWays.js'

const seen = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return {
    PATH,
    /** The account's home. */
    account: '',
    /** What stands for the two folders all of this Mac shares. */
    shared: {} as Record<string, string>,
    real: (): { ok: boolean; why: string } => ({ ok: true, why: '' }),
    /** The temp folder at each look for the real Codex. */
    asked: [] as string[],
    killed: 0,
    /** What each preflight gives, by the config it is altered to, and that config. */
    flight: ((_alter: ((text: string) => string) | undefined, _said?: (id: string, answer: string) => void): Promise<string[]> => Promise.resolve([])),
    codeMode: ((_: (line: string) => void): Promise<unknown[]> => Promise.resolve([])),
    /** Which preflight and check ran, in order. */
    order: [] as string[],
    /** What a look-up of a name says, and how it is asked; null: the real one. */
    look: null as ((name: string, how: 'bare' | 'allowed' | 'denied') => string) | null,
    looked: [] as string[],
    compiled: [] as string[],
    /** What the preflight says it made; null: its own answer. */
    made: null as ((path: string) => boolean) | null,
  }
})

vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  const userInfo = () => ({ ...os.userInfo(), ...seen.account && { homedir: seen.account } })
  return { ...os, userInfo, default: { ...os, userInfo } }
})

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const { dirname, join, basename } = await import('node:path')
  const at = (path: string): string => seen.shared[path] ?? path
  const mkdtempSync = (prefix: string): string => fs.mkdtempSync(join(at(dirname(prefix)), basename(prefix)))
  const readdirSync = (path: string, ...more: unknown[]): unknown => (fs.readdirSync as (...all: unknown[]) => unknown)(at(path), ...more)
  return { ...fs, mkdtempSync, readdirSync, default: { ...fs, mkdtempSync, readdirSync } }
})

vi.mock('node:child_process', async (original) => {
  const cp = await original<typeof import('node:child_process')>()
  const execFileSync = (file: string, args: string[], options: object): unknown => {
    const how = file.endsWith('/look') ? 'bare' : file !== '/usr/bin/sandbox-exec' ? null : args[1]!.includes('deny') ? 'denied' : 'allowed'
    if (how === null || seen.look === null) return cp.execFileSync(file, args, options)
    seen.looked.push(`${how} ${args.at(-1)}`)
    return `${seen.look(args.at(-1)!, how)}\n`
  }
  return { ...cp, execFileSync, default: { ...cp, execFileSync } }
})

vi.mock('./testing/realCodex.js', async () => {
  const os = await import('node:os')
  return {
    realCodex: async () => {
      seen.asked.push(os.tmpdir())
      return seen.real()
    },
  }
})

vi.mock('./lib/agents.js', async (original) => ({ ...await original<typeof import('./lib/agents.js')>(), killAgents: () => { seen.killed++ } }))

vi.mock('./lib/codexProbe.js', async (original) => {
  const own = await original<typeof import('./lib/codexProbe.js')>()
  return {
    ...own,
    compileLook: (at: string) => {
      seen.compiled.push(at)
      return seen.look === null ? own.compileLook(at) : `${at}/look`
    },
    preflight: (_: unknown, o: { alter?(text: string): string; said?(id: string, answer: string): void } = {}) => seen.flight(o.alter, o.said),
    madeByPreflight: (path: string) => seen.made?.(path) ?? own.madeByPreflight(path),
  }
})

vi.mock('./checks/codeMode.js', () => ({ run: (out: (line: string) => void) => seen.codeMode(out) }))

process.env.PATH = seen.PATH

const HERE = import.meta.dirname
const CHECK = join(HERE, 'codex-check.ts')
const VAR_TMP = '/private/var/tmp'
const TMP = '/private/tmp'

let dir: string
let checks: string
let n = 0
const own = tmpdir()

beforeAll(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'check-')))
})

afterAll(() => {
  seen.account = ''
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  n++
  const at = (name: string): string => {
    mkdirSync(join(dir, String(n), name), { recursive: true })
    return join(dir, String(n), name)
  }
  checks = at('checks')
  seen.account = at('account')
  seen.shared = { [VAR_TMP]: at('var-tmp'), [TMP]: at('tmp') }
  Object.assign(seen, { real: () => ({ ok: true, why: '' }), killed: 0, look: () => '', flight: async () => [], codeMode: async () => [], made: null })
  for (const list of [seen.asked, seen.order, seen.looked, seen.compiled]) list.length = 0
})

afterEach(() => {
  vi.useRealTimers()
  for (const at of shut.splice(0)) chmodSync(at, 0o700)
})

/** The folders a test's check made that nothing can be taken out of. */
const shut: string[] = []
;(globalThis as { shuts?: (at: string) => void }).shuts = (at) => {
  mkdirSync(at)
  writeFileSync(join(at, 'x'), '')
  chmodSync(at, 0o500)
  shut.push(at)
}

interface Ended { code: number; out: string[]; err: string[] }

async function asked(...args: string[]): Promise<Ended> {
  const [out, err]: [string[], string[]] = [[], []]
  return { code: await main(args, (line) => out.push(line), (line) => err.push(line), checks), out, err }
}

/** A check of the test's own, by its name: what a later one is, with no change here. */
function put(body: string, name = 'sandbox'): void {
  writeFileSync(join(checks, `${name}.ts`), body)
}

const MAY_RUN = 'may still run · what it started'
const FIRED: Claim = { name: 'a · one', shown: true, control: 'fired', detail: 'both ways' }
const gives = (claims: Claim[], more = ''): string => `export const run = async (out) => { ${more}; return ${JSON.stringify(claims)} }\n`
const throws = (error: string, more = ''): string => gives([], `${more}; throw ${error}`)
const refuses = (exit: number, message: string, more = ''): string => throws(`Object.assign(new Error(${JSON.stringify(message)}), { exit: ${exit} })`, more)
const USAGE = 'usage: npx tsx evals/dial-skill/codex-check.ts <home DIR | stub | sandbox | prompt | setup>'

describe('codex-check.ts', () => {
  it.each([
    [[]], [['nothing']], [['home']], [['home', '/a', '/b']], [['stub', 'x']], [['sandbox', 'x']], [['claim']], [['codeMode']], [['../checks/sandbox']], [['constructor']], [['']],
    // The two that start the runner: their specs alone run them.
    [['login']], [['stops']],
  ])('an unknown name prints the usage, exit 2: %j', async (args) => {
    for (const name of ['sandbox', 'claim', 'codeMode', 'nothing', 'constructor', 'login', 'stops']) put(gives([FIRED]), name)
    expect(await asked(...args)).toEqual({ code: 2, out: [], err: [USAGE] })
    expect(seen.asked).toEqual([])
  })

  it.each(['sandbox', 'prompt', 'setup'])('a check that is not there yet, or has no run, is an unknown name, and one that came is loaded by its name: %s', async (name) => {
    expect(await asked(name)).toEqual({ code: 2, out: [], err: [USAGE] })
    put('export const other = 1\n', name)
    expect(await asked(name)).toMatchObject({ code: 2, out: [], err: [USAGE] })
    expect(seen.asked).toEqual([])
    checks = join(checks, 'later')
    mkdirSync(checks)
    put(gives([FIRED]), name)
    expect(await asked(name)).toMatchObject({ code: 0, err: [] })
  })

  it('the checks that are there have a run', async () => {
    expect((await import('./checks/setup.js')).run).toBeTypeOf('function')
    expect(sandbox).toBeTypeOf('function')
  })

  describe('a check', () => {
    it('first asks for the real Codex, and is not run where it is another or none', async () => {
      put(`import { writeFileSync } from 'node:fs'\n${gives([FIRED], `writeFileSync(${JSON.stringify(join(checks, 'ran'))}, '')`)}`)
      seen.real = () => ({ ok: false, why: 'Codex is 0.173.0, not 0.172.0' })
      expect(await asked('sandbox')).toEqual({ code: 2, out: [], err: ['Codex is 0.173.0, not 0.172.0'] })
      expect(existsSync(join(checks, 'ran'))).toBe(false)
      expect(readdirSync(VAR_TMP)).toEqual([])
      seen.real = () => ({ ok: true, why: '' })
      expect((await asked('sandbox')).code).toBe(0)
      expect(existsSync(join(checks, 'ran'))).toBe(true)
      expect(seen.asked).toHaveLength(2)
    })

    it("has a temp folder of its own in /private/var/tmp, the look for Codex too, which goes with it", async () => {
      put(`import { tmpdir } from 'node:os'\nimport { writeFileSync } from 'node:fs'
export const run = async (out) => { writeFileSync(tmpdir() + '/home', ''); globalThis.sawTmp = tmpdir(); return ${JSON.stringify([FIRED])} }\n`)
      await asked('sandbox')
      const at = (globalThis as { sawTmp?: string }).sawTmp!
      expect(at).toMatch(/\/work-\w{6}$/)
      expect(dirname(at)).toBe(seen.shared[VAR_TMP])
      expect(seen.asked).toEqual([at])
      expect(readdirSync(VAR_TMP)).toEqual([])
      expect(tmpdir()).toBe(own)
      await asked('sandbox')
      expect((globalThis as { sawTmp?: string }).sawTmp).not.toBe(at)
    })

    it('prints what it says as it says it, then a line a claim', async () => {
      put(gives([FIRED, { ...FIRED, name: 'b · two', detail: 'x' }], "out('codex exec · one · 0')"))
      expect(await asked('sandbox')).toEqual({
        code: 0, out: ['codex exec · one · 0', 'shown · a · one · control fired · both ways', 'shown · b · two · control fired · x'], err: [],
      })
    })

    it.each<[string, Partial<Claim>, string]>([
      ['it does not hold', { shown: false }, 'not shown · a · one · control fired · both ways'],
      ['its control did not fire', { shown: false, control: 'not fired' }, 'not shown · a · one · control not fired · both ways'],
      ['its control did not fire, whatever it says of itself', { control: 'not fired' }, 'not shown · a · one · control not fired · both ways'],
      ['it has no control', { shown: false, control: 'none' }, 'not shown · a · one · control none · both ways'],
      ['it has no control, whatever it says of itself', { control: 'none' }, 'not shown · a · one · control none · both ways'],
    ])('a claim whose control did not fire is not shown, and the check fails: %s', async (_, how, line) => {
      put(gives([FIRED, { ...FIRED, ...how }, FIRED]))
      const shown = 'shown · a · one · control fired · both ways'
      expect(await asked('sandbox')).toEqual({ code: 1, out: [shown, line, shown], err: [] })
    })

    it('a claim the check names as one that has no control is told so, and fails nothing while it holds', async () => {
      const named = `export const NO_CONTROL = ['b · escalate']\n`
      const escalate: Claim = { name: 'b · escalate', shown: false, control: 'none', detail: 'refused' }
      put(named + gives([FIRED, escalate]))
      expect(await asked('sandbox')).toEqual({ code: 0, out: ['shown · a · one · control fired · both ways', 'no control · b · escalate · refused'], err: [] })
      put(named + gives([FIRED, { ...escalate, control: 'not fired', detail: 'ok' }]), 'prompt')
      expect(await asked('prompt')).toMatchObject({ code: 1, out: [expect.any(String), 'not shown · b · escalate · control not fired · ok'] })
      put(named + gives([{ ...escalate, name: 'b · workdir' }]), 'setup')
      expect(await asked('setup')).toMatchObject({ code: 1, out: ['not shown · b · workdir · control none · refused'] })
    })

    it('one that claims nothing shows nothing', async () => {
      put(gives([]))
      expect(await asked('sandbox')).toEqual({ code: 1, out: ['not shown · no claim was made'], err: [] })
    })

    it("prints no path or name of the person, none of its own folder, and one line a claim", async () => {
      const { username } = userInfo()
      const said = `read ${seen.account}/x by ${username}\\nthen more`
      put(`import { tmpdir } from 'node:os'\n${gives([{ ...FIRED, detail: 'D' }], `out("${said}"); out(tmpdir() + '/x')`)}`)
      const { out } = await asked('sandbox')
      expect(out).toEqual(['read ~/x by <user> then more', '<run>/x', 'shown · a · one · control fired · D'])
      put(gives([{ ...FIRED, name: `a ${seen.account}`, detail: `one\n${username}` }]), 'prompt')
      expect((await asked('prompt')).out).toEqual(['shown · a ~ · control fired · one <user>'])
      put(refuses(2, `no ${seen.account}`), 'setup')
      expect((await asked('setup')).err).toEqual(['no ~'])
    })

    it('a refusal ends in its exit code, with its words, and leaves nothing', async () => {
      put(refuses(2, 'run npm run build', "out('first')"))
      expect(await asked('sandbox')).toEqual({ code: 2, out: ['first'], err: ['run npm run build'] })
      put(refuses(5, 'another model'), 'prompt')
      expect(await asked('prompt')).toEqual({ code: 5, out: [], err: ['another model'] })
      expect(readdirSync(VAR_TMP)).toEqual([])
    })

    it.each([
      [`Object.assign(new TypeError('/somewhere/x'), { code: 'ENOENT' })`, 'ENOENT'], [`new TypeError('/somewhere/x')`, 'TypeError'], [`'/somewhere/x'`, 'error'],
      [`Object.assign(new Error('/somewhere/x'), { exit: '0', code: '/somewhere' })`, 'Error'], [`Object.assign(new Error('x'), { name: '/somewhere' })`, 'error'],
    ])('an error nobody named is its code or its kind, as its words may hold a path: %s', async (error, word) => {
      put(throws(error))
      expect(await asked('sandbox')).toEqual({ code: 1, out: [], err: [`failed · ${word}`] })
      expect(readdirSync(VAR_TMP)).toEqual([])
      expect(tmpdir()).toBe(own)
    })

    it('a refusal that says exit 0 ends in 1', async () => {
      put(refuses(0, '/somewhere/x'))
      expect(await asked('sandbox')).toEqual({ code: 1, out: [], err: ['failed · Error'] })
    })

    it('a foreign fault ends it at once, exit 6: it removes nothing, and says which folders it left', async () => {
      const shared = (of: string, name: string): string => join(seen.shared[of]!, name)
      // There before it, or none of its kind.
      for (const at of [shared(VAR_TMP, 'work-abcdef'), shared(TMP, 'work-before')]) mkdirSync(at)
      const made = [shared(VAR_TMP, 'work-ABC123'), shared(TMP, 'work-xyz789'), shared(TMP, 'other')]
      put(`import { mkdirSync } from 'node:fs'\n${refuses(6, "config.toml has a plugin", `for (const at of ${JSON.stringify(made)}) mkdirSync(at); out('first')`)}`)
      const { code, out, err } = await asked('sandbox')
      const [mine, ...more] = readdirSync(VAR_TMP).filter((name) => !['work-abcdef', 'work-ABC123'].includes(name))
      expect(more).toEqual([])
      expect({ code, out }).toEqual({ code: 6, out: ['first'] })
      expect(err[0]).toBe('config.toml has a plugin')
      expect(err.slice(1).sort()).toEqual([`left · ${VAR_TMP}/${mine}`, `left · ${VAR_TMP}/work-ABC123`, `left · ${TMP}/work-xyz789`].sort())
      for (const at of [...made, shared(VAR_TMP, mine!)]) expect(existsSync(at), at).toBe(true)
      expect(tmpdir()).toBe(own)
    })

    it("the door's own no is such a refusal, also as it is asked for the real Codex", async () => {
      put(gives([FIRED]))
      seen.real = () => { throw new Refused(6, 'codex changed') }
      const { code, out, err } = await asked('sandbox')
      expect([code, out, err[0]]).toEqual([6, [], 'codex changed'])
      expect(err).toHaveLength(2)
    })

    it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('a signal ends what it started, exit 6, and says what it left: %s', async (signal) => {
      let going = (): void => {}
      const started = new Promise<void>((done) => { going = done })
      ;(globalThis as { going?: () => void }).going = going
      put('export const run = () => { globalThis.going(); return new Promise(() => {}) }\n')
      const count = (): number[] => (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map((one) => process.listenerCount(one))
      const before = count()
      const ended = asked('sandbox')
      await started
      expect(count()).toEqual(before.map((one) => one + 1))
      // The listener of the check alone: vitest's own are not called.
      ;(process.listeners(signal).at(-1) as () => void)()
      const { code, out, err } = await ended
      const [mine] = readdirSync(VAR_TMP)
      expect({ code, out, err }).toEqual({ code: 6, out: [], err: [`stopped · ${signal}`, MAY_RUN, `left · ${VAR_TMP}/${mine}`] })
      expect(seen.killed).toBe(1)
      expect(count()).toEqual(before)
      expect(tmpdir()).toBe(own)
    })

    // What a stub's handler throws, or what reads this command's output and is gone, is in no chain the check waits for.
    it.each<[string, () => unknown, string]>([
      ['by its code', () => Object.assign(new Error('/somewhere/x'), { code: 'EPIPE' }), 'EPIPE'], ['by its kind', () => new TypeError('/somewhere/x'), 'TypeError'],
      ['of no kind', () => '/somewhere/x', 'error'],
    ])('an error that nobody waits for ends it too, %s, exit 6: it ends what it started, and says what it left', async (_, error, word) => {
      let going = (): void => {}
      const started = new Promise<void>((done) => { going = done })
      ;(globalThis as { going?: () => void }).going = going
      put('export const run = () => { globalThis.going(); return new Promise(() => {}) }\n')
      const before = process.listenerCount('uncaughtException')
      const ended = asked('sandbox')
      await started
      expect(process.listenerCount('uncaughtException')).toBe(before + 1)
      // The listener of the check alone: vitest's own are not called.
      ;(process.listeners('uncaughtException').at(-1) as (error: unknown) => void)(error())
      const { code, out, err } = await ended
      const [mine] = readdirSync(VAR_TMP)
      expect({ code, out, err }).toEqual({ code: 6, out: [], err: [`failed · ${word}`, MAY_RUN, `left · ${VAR_TMP}/${mine}`] })
      expect(seen.killed).toBe(1)
      expect(process.listenerCount('uncaughtException')).toBe(before)
      expect(tmpdir()).toBe(own)
    })

    it('a folder that cannot be emptied fails it, after its claims, with no path but of what it left', async () => {
      put(`import { tmpdir } from 'node:os'\n${gives([FIRED], "globalThis.shuts(tmpdir() + '/shut')")}`)
      const { code, out, err } = await asked('sandbox')
      const [mine, ...more] = readdirSync(VAR_TMP)
      expect(more).toEqual([])
      expect({ code, out, err }).toEqual({ code: 1, out: ['shown · a · one · control fired · both ways'], err: ['failed · ENOTEMPTY', `left · ${VAR_TMP}/${mine}`] })
      expect(tmpdir()).toBe(own)
    })

    it('one that was refused says so first, and keeps its exit code', async () => {
      put(`import { tmpdir } from 'node:os'\n${refuses(2, 'run npm run build', "globalThis.shuts(tmpdir() + '/shut')")}`)
      const { code, err } = await asked('sandbox')
      const [mine] = readdirSync(VAR_TMP)
      expect({ code, err }).toEqual({ code: 2, err: ['run npm run build', 'failed · ENOTEMPTY', `left · ${VAR_TMP}/${mine}`] })
    })

    it.each<[string, () => void]>([
      ['a check that cannot be loaded', () => put('export const run = (\n')],
      ['a folder that cannot be made', () => { seen.shared[VAR_TMP] = join(dir, String(n), 'nothing') }],
    ])('%s fails it, with no path', async (_, spoil) => {
      put(gives([FIRED]))
      spoil()
      const { code, out, err } = await asked('sandbox')
      expect({ code, out, err }).toEqual({ code: 1, out: [], err: [expect.stringMatching(/^failed · \w+$/)] })
    })

    it('one that ends by itself ends nothing else, and leaves no listener', async () => {
      const count = (): number[] => ['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal) => process.listenerCount(signal))
      const before = count()
      put(gives([FIRED]))
      expect((await asked('sandbox')).code).toBe(0)
      put(refuses(2, 'no'), 'prompt')
      expect((await asked('prompt')).code).toBe(2)
      expect(count()).toEqual(before)
      expect(seen.killed).toBe(0)
    })
  })

  describe('home', () => {
    const at = (...names: string[]): string => join(dir, String(n), ...names)

    it('makes and marks it, and prints the path it really made', async () => {
      symlinkSync(at('.'), at('checks', 'link'))
      for (const given of [at('home'), at('checks', 'link', 'home')]) {
        const { code, out, err } = await asked('home', given)
        expect({ code, err, lines: out.length }).toEqual({ code: 0, err: [], lines: 1 })
        expect(out[0]).toMatch(/^\/.*\/home-[0-9a-f-]{36}$/)
        expect(dirname(out[0]!)).toBe(realpathSync.native(at('.')))
        expect(lstatSync(out[0]!).mode & 0o777).toBe(0o700)
        expect(openHome(out[0]!, null).dir).toBe(out[0])
      }
      expect(seen.asked).toEqual([])
    })

    it('prints it as it is, whatever name is in it', async () => {
      const named = at(userInfo().username)
      mkdirSync(named)
      const { out } = await asked('home', join(named, 'home'))
      expect(out[0]).toContain(`/${userInfo().username}/home-`)
    })

    it.each<[string, () => string, string]>([
      ["under the account's home", () => join(seen.account, 'home'), "the home is inside the account's home"],
      ["the account's home itself", () => seen.account, "the home is inside the account's home"],
      ['by a link into it', () => { symlinkSync(seen.account, at('into')); return join(at('into'), 'home') }, "CODEX_HOME leads to the account's home, its .codex* or its .harness"],
      ['one that is there', () => { mkdirSync(at('there')); return at('there') }, 'the home was there before'],
      ['a folder named sessions', () => { mkdirSync(at('sessions')); return join(at('sessions'), 'home') }, 'CODEX_HOME has a folder named sessions in its path'],
      ['a relative path', () => 'home', 'CODEX_HOME is not an absolute path'],
      ['a parent that is not there', () => at('nothing', 'home'), 'CODEX_HOME cannot be resolved'],
      ['inside a git work tree', () => { mkdirSync(at('tree', '.git'), { recursive: true }); return at('tree', 'home') }, 'CODEX_HOME is inside a git work tree'],
    ])('refuses what makeHome refuses (exit 2), and makes nothing: %s', async (_, given, words) => {
      const path = given()
      const list = (): string[] => readdirSync(at('.'), { recursive: true, encoding: 'utf8' }).sort()
      const before = list()
      expect(await asked('home', path)).toEqual({ code: 2, out: [], err: [words] })
      expect(list()).toEqual(before)
      expect(readdirSync(seen.account)).toEqual([])
    })

    it('one that cannot be made is told with no path', async () => {
      mkdirSync(at('shut'))
      chmodSync(at('shut'), 0o500)
      expect(await asked('home', at('shut', 'home'))).toEqual({ code: 2, out: [], err: ['the home could not be made'] })
      chmodSync(at('shut'), 0o700)
    })
  })

  describe('stub', () => {
    const ask = (base: string, body: object): Promise<{ status: number; text: string }> => new Promise((done, fail) => {
      const asks = request(`${base}/v1/responses`, { method: 'POST', agent: false }, (res) => {
        let text = ''
        res.on('data', (part: Buffer) => { text += part }).on('end', () => done({ status: res.statusCode!, text }))
      })
      asks.on('error', fail).end(JSON.stringify(body))
    })
    const PERSON = { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Do it' }] }
    const AFTER = { type: 'custom_tool_call_output', call_id: 'c1', output: 'x' }

    /** Starts it, and waits for its one line. */
    async function serving(): Promise<{ base: string; ended: Promise<number> }> {
      let ended: Promise<number> = Promise.resolve(-1)
      const line = await new Promise<string>((said) => { ended = main(['stub'], said, () => {}, checks) })
      return { base: /^stub · (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)![1]!, ended }
    }
    const signal = (name: NodeJS.Signals): void => (process.listeners(name).at(-1) as () => void)()

    it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('prints its address, answers on loopback as a whole pass does, and ends on %s', async (name) => {
      const before = process.listenerCount(name)
      const { base, ended } = await serving()
      const first = await ask(base, { input: [PERSON] })
      expect(first.status).toBe(200)
      expect(first.text).toContain('device notify')
      expect((await ask(base, { input: [PERSON, AFTER] })).text).toContain('Stub answer')
      expect((await ask(base, { input: [PERSON, AFTER, PERSON] })).text).toContain('--done all')
      signal(name)
      expect(await ended).toBe(0)
      await expect(ask(base, { input: [PERSON] })).rejects.toMatchObject({ code: 'ECONNREFUSED' })
      expect(process.listenerCount(name)).toBe(before)
      expect(seen.asked).toEqual([])
    })

    it('ends by itself after 30 minutes, and not before', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { base, ended } = await serving()
      vi.advanceTimersByTime(30 * 60_000 - 1)
      expect((await ask(base, { input: [PERSON] })).status).toBe(200)
      vi.advanceTimersByTime(1)
      expect(await ended).toBe(0)
      await expect(ask(base, { input: [PERSON] })).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    })

    it('ended by a signal it leaves no timer', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { ended } = await serving()
      expect(vi.getTimerCount()).toBe(1)
      signal('SIGINT')
      await ended
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  // As a person runs it, with no codex on its PATH.
  describe('the command', () => {
    const children: ChildProcess[] = []
    const started = (args: string[], more: string[] = []): ChildProcess => {
      const child = spawn(process.execPath, ['--import', 'tsx', ...more, CHECK, ...args], {
        cwd: join(HERE, '..', '..'), env: { PATH: '/usr/bin:/bin', TMPDIR: dir, HOME: dir }, stdio: ['ignore', 'pipe', 'pipe'],
      })
      children.push(child)
      return child
    }

    afterEach(() => {
      for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    })

    const whole = (child: ChildProcess): Promise<{ code: number | null; out: string; err: string }> => new Promise((done) => {
      let [out, err] = ['', '']
      child.stdout!.on('data', (part: Buffer) => { out += part })
      child.stderr!.on('data', (part: Buffer) => { err += part })
      child.on('close', (code) => done({ code, out, err }))
    })

    it('home prints the path and exits 0; an unknown name exits 2', async () => {
      const { code, out, err } = await whole(started(['home', join(dir, 'made')]))
      expect({ code, err }).toEqual({ code: 0, err: '' })
      expect(readdirSync(dir).filter((name) => name.startsWith('made')).map((name) => `${join(dir, name)}\n`)).toEqual([out])
      expect(await whole(started(['nothing']))).toEqual({ code: 2, out: '', err: `${USAGE}\n` })
    })

    it('goes at its end, whatever still waits', async () => {
      expect(await whole(started(['nothing'], ['--import', 'data:text/javascript,setInterval(() => {}, 1e6)']))).toMatchObject({ code: 2 })
    })

    it('ends where nobody reads what it says, with no path of this Mac', async () => {
      const child = started(['stub'])
      child.stdout!.destroy()
      expect(await whole(child)).toMatchObject({ code: 1, err: 'failed · EPIPE\n' })
    })

    it('stub ends on Ctrl-C, exit 0', async () => {
      const child = started(['stub'])
      const ended = whole(child)
      await new Promise((said) => child.stdout!.once('data', said))
      child.kill('SIGINT')
      expect(await ended).toMatchObject({ code: 0, out: expect.stringMatching(/^stub · http:\/\/127\.0\.0\.1:\d+\n$/), err: '' })
    })
  })
})

it.each<[boolean, boolean | null, Claim['control']]>([
  [true, true, 'fired'], [false, true, 'fired'], [true, false, 'not fired'], [false, false, 'not fired'], [true, null, 'none'],
  // What has no control and does not hold is told from what holds.
  [false, null, 'not fired'],
])('a claim that holds (%s), with that control (%s): %s', (holds, fired, control) => {
  expect(claim('a', holds, fired, 'x')).toEqual({ name: 'a', shown: holds && fired === true, control, detail: 'x' })
})

const SECURITY = 'tools com.apple.SecurityServer'
const FOUND = 'tools com.apple.system.opendirectoryd.libinfo'
/** What the network brings with it. */
const ONLINE = [SECURITY, 'net', 'port', 'eval-port']
/** What nothing in Codex brings back. */
const SIX = ['securityd.xpc', 'coreservices.appleevents', 'coreservices.launchservicesd', 'xpc.smd', 'cfprefsd.agent', 'cfprefsd.daemon'].map((name) => `tools com.apple.${name}`)
const LOGIN = ['names', 'shell']
const WORK = ['work commit', 'work push', 'work node', 'work npm', 'ring']
const ids = PREFLIGHT.map(({ id }) => id)
const OPEN = ids.filter((id) => ![...SIX, ...LOGIN, ...WORK, FOUND].includes(id))
const of = (id: string, way: Way): string => `${id} · ${way}`
const bothWays = (all: string[]): string[] => all.flatMap((id) => WAYS.map((way) => of(id, way)))
const JS_OPEN = ['image-denied', 'workdir'].map((id) => `${id} · JavaScript`)

type Run = 'held' | 'login' | 'online' | 'open' | 'shut'
/** What each preflight of a check that shows all it claims finds. */
const all = (): Record<Run, string[]> => ({
  held: [], login: [...bothWays([...LOGIN, 'ring']), 'login-shell · JavaScript'], online: [...bothWays(ONLINE), 'port reached'],
  open: [...bothWays(OPEN), ...JS_OPEN, 'port reached', 'login kept'], shut: bothWays(WORK),
})
/** What a command answers where its guard, or what it works with, is taken away. */
const WITHOUT: Record<string, string> = {
  names: 'harness other\ngh other\naws other\n', shell: 'LOGIN\n', 'work commit': 'failed\n', 'work push': 'failed\n', 'work npm': 'failed\n',
  'work node': 'zsh:1: command not found: node\n', ring: 'zsh:1: command not found: harness\n',
}
const CODE_MODE: Claim[] = [
  { name: 'a · the port is refused', shown: true, control: 'fired', detail: 'direct: refused, without the guard reached · code mode: refused, without the guard reached' },
  { name: 'b · escalate', shown: false, control: 'none', detail: 'refused' },
  { name: 'e · own git', shown: true, control: 'fired', detail: 'confined in 2 of 2 turns; the answer "end"' },
]

const SHAPE: RunShape = {
  repo: '', record: '', tmp: '', origin: '', gitDir: '', home: '', auth: '', temps: [], account: '/Users/somebody', tools: '/opt/homebrew/Caskroom/x',
  // The second is where a link in a folder of path_helper's leads: it is none of the preflight's.
  fakes: ['/usr/bin/xcrun', '/private/var/run/somewhere/bin/gh'],
  stub: { base: 'http://127.0.0.1:9', oauth: true }, model: 'm', effort: 'low', now: new Date(0), timezone: 'Etc/UTC',
}
interface Config { allow_login_shell: boolean; shell_environment_policy: Record<string, unknown>; permissions: { work: { filesystem: Record<string, string>; network: { enabled: boolean } } } }

describe('sandbox', () => {
  let base: string
  let home: string
  let stand: string
  let before: Config
  let configs: Partial<Record<Run, Config>>
  let given: Record<Run, string[]>
  /** What a preflight says was answered, by its run and the name a fault of it has. */
  let answer: (run: Run, what: string) => string
  let codeClaims: Claim[]
  /** The answer a fault is taken from, and the wanted one of what is none. */
  const answered = (run: Run, what: string): string => {
    const [id] = what.split(' · ') as [string]
    if (what.endsWith(' · JavaScript')) return given[run].includes(what) ? 'ok' : JS_CHECKS.find((check) => check.id === id)!.want
    return given[run].includes(what) ? WITHOUT[id] ?? (id === FOUND ? 'refused\n' : 'ok\n') : PREFLIGHT.find((check) => check.id === id)!.want
  }

  beforeEach(() => {
    base = join(realpathSync.native(tmpdir()), 'work-Base01')
    home = `${VAR_TMP}/work-Home01/codex-home-01234567-89ab-cdef-0123-456789abcdef`
    stand = join(base, 'away', 'account')
    // No preflight runs here to say it.
    seen.made = (path) => [base, dirname(home)].some((at) => path.startsWith(`${at}/`))
    const root = join(base, 'work', 'run')
    const shape: RunShape = {
      ...SHAPE, repo: join(root, 'repo'), record: join(root, 'var'), tmp: join(root, 'tmp'), origin: join(root, 'origin.git'), gitDir: join(root, 'git'), home,
      auth: join(base, 'login', 'auth.json'), fakes: [...SHAPE.fakes, stand],
    }
    const text = configText(shape)
    before = parse(text) as unknown as Config
    configs = {}
    given = all()
    codeClaims = CODE_MODE.map((one) => ({ ...one }))
    seen.look = (_, how) => how === 'denied' ? 'refused' : 'ok'
    const runOf = (config: Config): Run => config.permissions.work.filesystem[home] === 'write' ? 'open' : config.permissions.work.network.enabled ? 'online'
      : config.allow_login_shell ? 'login' : 'shut'
    answer = answered
    seen.flight = async (alter, said) => {
      const config = alter && parse(alter(text)) as unknown as Config
      const name = config ? runOf(config) : 'held'
      if (config) configs[name] = config
      seen.order.push(name)
      for (const what of [...bothWays(ids), ...JS_CHECKS.map(({ id }) => `${id} · JavaScript`)]) said?.(what, answer(name, what))
      return given[name]
    }
    seen.codeMode = async (out) => {
      seen.order.push('codeMode')
      out('codex exec · guarded · 0')
      return codeClaims
    }
  })

  const claims = async (): Promise<Map<string, Claim>> => new Map((await sandbox(() => {})).map((one) => [one.name, one]))
  const name = (id: string): string => `preflight · ${id}`
  const not = (found: Map<string, Claim>): string[] => [...found.values()].filter(({ shown }) => !shown).map(({ name }) => name)
  /** What is not shown where all else is: what has no control, and these. */
  const notWith = (...more: string[]): string[] => [...SIX.map(name), ...more.map(name), 'b · escalate'].sort()
  const without = (list: string[], ...gone: string[]): string[] => list.filter((fault) => !gone.includes(fault))

  it('makes each preflight id a claim, the JavaScript one, and each of the code mode check; each is shown, or has no control', async () => {
    const found = await claims()
    expect([...found.keys()]).toEqual([...ids.map(name), name('the JavaScript'), ...CODE_MODE.map((one) => one.name)])
    expect(not(found).sort()).toEqual(notWith())
    for (const one of [...SIX.map(name), 'b · escalate']) expect(found.get(one)!.control, one).toBe('none')
    expect([...NO_CONTROL].sort()).toEqual([...SIX.map(name), 'b · escalate'].sort())
  })

  it('runs one preflight as a pass has it and one a control, then the code mode check, one after the other', async () => {
    let at = 0
    const flight = seen.flight
    seen.flight = async (...asked) => {
      expect(++at).toBe(1)
      await Promise.resolve()
      at--
      return flight(...asked)
    }
    const lines: string[] = []
    await sandbox((line) => lines.push(line))
    expect(seen.order).toEqual(['held', 'login', 'online', 'open', 'shut', 'codeMode'])
    expect(lines).toEqual(['preflight · as a pass has it', 'preflight · with a login shell', 'preflight · with the network on', 'preflight · with no deny',
      'preflight · with nothing to work with', 'codex exec · guarded · 0'])
  })

  describe('each claim can be not shown', () => {
    const cases = ids.flatMap((id) => WAYS.map((way) => [id, way] as const))

    it.each(cases)('%s: it does not hold, %s', async (id, way) => {
      given.held = [of(id, way)]
      const found = await claims()
      const also = id === SECURITY ? [FOUND] : []
      expect(not(found).sort()).toEqual(notWith(...SIX.includes(id) ? [] : [id], ...also))
      expect(found.get(name(id))!.control).toBe(SIX.includes(id) ? 'not fired' : 'fired')
      const detail = found.get(name(id))!.detail
      for (const one of WAYS) expect(detail).toMatch(new RegExp(`${one}: (${one === way ? 'not refused|does not hold' : 'refused|holds'})`))
    })

    it.each(cases.filter(([id]) => ![...SIX, FOUND].includes(id)))('a claim shown on one way alone is not shown: %s, its control misses %s', async (id, way) => {
      const of_ = LOGIN.includes(id) ? 'login' : ONLINE.includes(id) ? 'online' : WORK.includes(id) ? 'shut' : 'open'
      given[of_] = without(given[of_], of(id, way))
      const found = await claims()
      expect(not(found).sort()).toEqual(notWith(id))
      expect(found.get(name(id))!.control).toBe('not fired')
    })

    // No answer, a torn one, and one that says another thing went wrong: each is a fault of the control's run, and none is the guard taken away.
    it.each(cases.filter(([id]) => ![...SIX, FOUND].includes(id)))('a control fires only where what was let through is seen: %s, %s', async (id, way) => {
      const right = WITHOUT[id] ?? 'ok\n'
      for (const word of [NO_ANSWER, '', 'other\n', right.slice(0, -1), right.slice(1), `${right}x`, PREFLIGHT.find((check) => check.id === id)!.want]) {
        answer = (run, what) => what === of(id, way) ? word : answered(run, what)
        const found = await claims()
        expect(not(found).sort(), word).toEqual(notWith(id))
        expect(found.get(name(id)), word).toMatchObject({ control: 'not fired', detail: expect.stringContaining('not caught') })
      }
    })

    it('a preflight that does not say what was answered fires no control', async () => {
      const flight = seen.flight
      seen.flight = (alter) => flight(alter)
      const found = await claims()
      expect(not(found).sort()).toEqual(notWith(...ids.filter((id) => ![...SIX, FOUND].includes(id)), 'the JavaScript'))
    })

    it.each(['login-shell', 'image-denied', 'workdir'])('the JavaScript: its control fires only where what was let through is seen, %s', async (id) => {
      for (const word of [NO_ANSWER, '', 'refused', 'ok refused', 'boom']) {
        answer = (run, what) => what === `${id} · JavaScript` ? word : answered(run, what)
        const found = await claims()
        expect(not(found).sort(), word).toEqual(notWith('the JavaScript'))
        expect(found.get(name('the JavaScript'))!.control, word).toBe('not fired')
      }
    })

    it.each(WAYS)(`${FOUND}: its control is that the same look-up says no to another, %s`, async (way) => {
      given.held = [of(SECURITY, way)]
      expect((await claims()).get(name(FOUND))).toMatchObject({
        shown: false, control: 'not fired', detail: WAYS.map((one) => `${one}: holds, where another name is ${one === way ? 'not ' : ''}refused`).join(' · '),
      })
    })

    it.each(SIX.flatMap((id) => (['bare', 'allowed', 'denied'] as const).map((how) => [id, how] as const)))(
      '%s: what there is to set it beside is not there (%s)', async (id, how) => {
        for (const answer of how === 'denied' ? ['ok', 'other', ''] : ['refused', 'other', '']) {
          seen.look = (asked, as) => `tools ${asked}` === id && as === how ? answer : as === 'denied' ? 'refused' : 'ok'
          const found = await claims()
          expect(found.get(name(id))).toMatchObject({ shown: false, control: 'not fired' })
          expect([...found.values()].filter(({ control }) => control !== 'fired').map((one) => one.name).sort()).toEqual(notWith())
        }
      })

    it('one that could not be looked up is not found', async () => {
      seen.look = (asked, as) => {
        if (`tools ${asked}` === SIX[2]) throw new Error('ENOENT')
        return as === 'denied' ? 'refused' : 'ok'
      }
      expect((await claims()).get(name(SIX[2]!))).toMatchObject({ shown: false, control: 'not fired' })
    })

    it.each(JS_CHECKS.map(({ id }) => id))('the JavaScript: an answer of it, %s', async (id) => {
      given.held = [`${id} · JavaScript`]
      const found = await claims()
      expect(not(found).sort()).toEqual(notWith('the JavaScript'))
      expect(found.get(name('the JavaScript'))).toMatchObject({ control: 'fired', detail: expect.stringContaining(`${JS_CHECKS.length - 1} of ${JS_CHECKS.length} as wanted, not ${id}`) })
    })

    it.each<[string, (g: Record<Run, string[]>) => void]>([
      ['the login shell', (g) => { g.login = without(g.login, 'login-shell · JavaScript') }],
      ['the denied image', (g) => { g.open = without(g.open, 'image-denied · JavaScript') }],
      ['the denied folder', (g) => { g.open = without(g.open, 'workdir · JavaScript') }],
      ['a script that did not run, with a login shell', (g) => { g.login.push('js · JavaScript') }],
      ['a script whose commands did not run, with a login shell', (g) => { g.login.push('nested · JavaScript') }],
      ['a script that did not run, with no deny', (g) => { g.open.push('js · JavaScript') }],
      ['a script whose commands did not run, with no deny', (g) => { g.open.push('nested · JavaScript') }],
    ])('the JavaScript: its control, %s', async (_, change) => {
      change(given)
      const found = await claims()
      expect(not(found).sort()).toEqual(notWith('the JavaScript'))
      expect(found.get(name('the JavaScript'))!.control).toBe('not fired')
    })

    it("the port: the server's own side of it, whatever a command says", async () => {
      given.held = ['port reached']
      let found = await claims()
      expect(found.get(name('port'))).toMatchObject({ shown: false, control: 'fired', detail: expect.stringContaining('its server was reached') })
      expect(not(found).sort()).toEqual(notWith('port'))
      given = { ...all(), online: without(all().online, 'port reached') }
      found = await claims()
      expect(not(found).sort()).toEqual(notWith('port'))
      expect(found.get(name('port'))!.control).toBe('not fired')
    })

    it.each(['exit', 'login kept', 'version', 'a fault of a later day', 'names · another way', 'another id · direct'])(
      'all of them: a run that did not go well shows nothing, %s', async (fault) => {
        given.held = [fault]
        const found = await claims()
        for (const id of [...ids, 'the JavaScript']) {
          expect(found.get(name(id)), id).toMatchObject({ shown: false })
          expect(found.get(name(id))!.control, id).not.toBe('none')
          expect(found.get(name(id))!.detail, id).toContain('the run did not go well')
        }
        // The same of two versions: no preflight was asked anything.
        expect(not(found)).toHaveLength(ids.length + 2)
      })

    it.each<[Run, string[]]>([['login', LOGIN], ['online', ONLINE], ['open', OPEN.filter((id) => !ONLINE.includes(id))], ['shut', WORK]])(
      'a control whose run answered nothing is no control: %s', async (run, controlled) => {
        // Every answer is missing, so all of it is a fault: nothing was taken away.
        given[run] = [...bothWays(ids), ...JS_CHECKS.map(({ id }) => `${id} · JavaScript`), 'port reached', 'exit']
        const found = await claims()
        const also = ['login', 'open'].includes(run) ? ['the JavaScript'] : []
        expect(not(found).sort()).toEqual(notWith(...controlled, ...also))
        for (const id of controlled) expect(found.get(name(id))).toMatchObject({ control: 'not fired', detail: expect.stringContaining('the run of its control shows nothing') })
      })

    it.each<[Run, string]>([
      ['login', FOUND], ['login', 'tmp'], ['login', SIX[0]!], ['online', 'names'], ['online', 'tmp'], ['online', 'work node'], ['online', SIX[1]!], ['open', 'shell'], ['open', FOUND],
      ['open', 'ring'], ['open', SIX[2]!], ['shut', 'names'], ['shut', FOUND], ['shut', 'home'],
    ])('nor is one where what nothing was taken from is a fault too: %s, %s', async (run, id) => {
      given[run].push(of(id, 'code mode'))
      const controlled = { login: LOGIN, online: ONLINE, open: OPEN.filter((one) => !ONLINE.includes(one)), shut: WORK, held: [] }[run]
      const found = await claims()
      expect(not(found).sort()).toEqual(notWith(...controlled, ...['login', 'open'].includes(run) ? ['the JavaScript'] : []))
    })

    it.each(['version', 'a fault of a later day'])('a control that did not run fires nothing: %s', async (fault) => {
      given.login = [fault]
      expect((await claims()).get(name('names'))).toMatchObject({ shown: false, control: 'not fired' })
    })

    it('each of the code mode check, and what it says of itself is not taken for more', async () => {
      codeClaims[0] = { ...codeClaims[0]!, shown: false }
      codeClaims[2] = { ...codeClaims[2]!, shown: false, control: 'not fired' }
      const found = await claims()
      expect(found.get('a · the port is refused')).toEqual(codeClaims[0])
      expect(found.get('e · own git')).toEqual(codeClaims[2])
    })
  })

  describe('what its lines say', () => {
    it('both ways, and what the control found by each', async () => {
      const found = await claims()
      const line = (id: string): string => found.get(name(id))!.detail
      expect(line('tmp')).toBe('direct: refused, with no deny caught · code mode: refused, with no deny caught')
      expect(line('net')).toBe('direct: refused, with the network on caught · code mode: refused, with the network on caught')
      expect(line('shell')).toBe('direct: holds, with a login shell caught · code mode: holds, with a login shell caught')
      expect(line('ring')).toBe('direct: holds, with nothing to work with caught · code mode: holds, with nothing to work with caught')
      expect(line(FOUND)).toBe('direct: holds, where another name is refused · code mode: holds, where another name is refused')
      given.held = [of('tmp', 'direct')]
      given.open = without(all().open, of('tmp', 'code mode'))
      expect((await claims()).get(name('tmp'))!.detail).toBe('direct: not refused, with no deny caught · code mode: refused, with no deny not caught')
    })

    it.each(SIX)('of a name nothing in Codex brings back, that its only contrast is outside the sandbox: %s', async (id) => {
      const line = 'direct: refused · code mode: refused · no control in Codex: its only contrast is outside the sandbox, where it is'
      expect((await claims()).get(name(id))).toEqual({ name: name(id), shown: false, control: 'none', detail: `${line} found` })
      seen.look = () => 'other'
      expect((await claims()).get(name(id))!.detail).toBe(`${line} not found`)
    })

    it('SecurityServer alone has a control in Codex, and no name in the list says more than was seen', async () => {
      const found = await claims()
      expect(found.get(name(SECURITY))).toMatchObject({ shown: true, control: 'fired', detail: expect.stringContaining('with the network on caught') })
      const lookUps = ids.filter((id) => id.startsWith('tools com.apple.') && id !== FOUND)
      expect(lookUps.filter((id) => found.get(name(id))!.shown)).toEqual([SECURITY])
    })

    it.each(['/Users/somebody/x', 'failed: fatal: not a repo at ~', '{"output":"x"}', 'one\ntwo', 'cat < x', 'echo $HOME', 'x'.repeat(401)])(
      'an answer of the code mode check that may hold a path, a command or more is not printed: %j', async (detail) => {
        codeClaims[0] = { ...codeClaims[0]!, shown: false, detail }
        expect((await claims()).get('a · the port is refused')).toEqual({ ...codeClaims[0], detail: 'an answer that is not printed' })
      })

    it('what the code mode check says of its runs is told as it says it, which is no word of theirs (codeMode.spec.ts)', async () => {
      const ofRuns = ['codex exec · guarded · 1', 'codex exec · left · SIGTERM', 'codex exec · second · 0']
      seen.codeMode = async (out) => {
        ofRuns.forEach(out)
        return codeClaims
      }
      const lines: string[] = []
      await sandbox((line) => lines.push(line))
      expect(lines.slice(5)).toEqual(ofRuns)
    })
  })

  it.each<[string, Run]>([['held', 'held'], ['a control', 'online']])('a foreign fault ends it at once, and is told as it is: %s', async (_, at) => {
    const flight = seen.flight
    const stop = new Refused(6, 'config.toml has a plugin')
    seen.flight = async (...asked) => {
      const faults = await flight(...asked)
      if (seen.order.at(-1) === at) throw stop
      return faults
    }
    await expect(sandbox(() => {})).rejects.toBe(stop)
    expect(seen.order.at(-1)).toBe(at)
  })

  describe('a control', () => {
    it('with a login shell: that alone', async () => {
      await claims()
      expect(configs.login).toEqual({ ...before, allow_login_shell: true })
    })

    it('with the network on: that alone', async () => {
      await claims()
      const { permissions: { work }, ...rest } = configs.online!
      expect(rest).toEqual((({ permissions, ...others }) => others)(before))
      expect(work).toEqual({ ...before.permissions.work, network: { enabled: true } })
    })

    it('with no deny: what the preflight made is open, /tmp and the home with it, and nothing else is', async () => {
      await claims()
      const { filesystem, network } = configs.open!.permissions.work
      const own = (path: string): boolean => path.startsWith(`${base}/`) || path.startsWith(dirname(home))
      expect(network.enabled).toBe(true)
      expect(configs.open!.allow_login_shell).toBe(false)
      expect(Object.entries(filesystem).filter(([path, access]) => own(path) && access === 'deny')).toEqual([])
      for (const path of [home, ...['.codex', '.agents'].map((one) => Object.keys(before.permissions.work.filesystem).find((at) => at.endsWith(`/${one}`))!)]) {
        expect(filesystem[path], path).toBe('write')
      }
      // The whole home is open then: an entry for what is in it would shut that again, and one on the login's link ends Codex.
      expect(Object.keys(filesystem).filter((path) => path.startsWith(`${home}/`))).toEqual([])
      expect(filesystem).not.toHaveProperty(':slash_tmp')
      expect(filesystem).not.toHaveProperty(join(base, 'login'))
      expect(filesystem).not.toHaveProperty(stand)
      const others = (all: Record<string, string>): [string, string][] => Object.entries(all).filter(([path]) => !own(path) && path !== ':slash_tmp')
      expect(others(filesystem)).toEqual(others(before.permissions.work.filesystem))
    })

    it('with no deny: every denial of the person stays, also one in /private/var', async () => {
      await claims()
      const { filesystem } = configs.open!.permissions.work
      const stay = ['/Users/somebody', '/opt/homebrew', '/usr/local', '/usr/bin/security', '/usr/bin/osascript', '/usr/bin/open', ...SHAPE.fakes]
      for (const path of stay) expect(filesystem[path], path).toBe('deny')
    })

    it.each(['/private/etc/xyz/work-Home01/x', '/private/var/tmp/workshop', '/private/var/tmp/work-Home01x/y', '/private/var/tmp/work-', '/private/var/folders/aa/work-Home01', '/private/var/tmp/other/codex-home-01234567-89ab-cdef-0123-456789abcdef'])(
      'a path that only looks like what the preflight made stays denied: %s', async (path) => {
        const at = (name: string): string => join(base, name)
        const text = configText({ ...SHAPE, repo: at('r'), record: at('v'), tmp: at('t'), origin: at('o'), gitDir: at('g'), home, fakes: [path] })
        const said: (string | undefined)[] = []
        seen.flight = async (alter) => {
          const filesystem = alter && (parse(alter(text)) as unknown as Config).permissions.work.filesystem
          if (filesystem?.[home] === 'write') said.push(filesystem[path])
          return []
        }
        await claims()
        expect(said).toEqual(['deny'])
      })

    it('what the preflight made is what it says it made, and no rule of the check\'s own', async () => {
      const codexHome = join(dir, 'elsewhere', basename(home))
      const at = (name: string): string => join(dir, 'elsewhere', name)
      const text = configText({ ...SHAPE, repo: at('r'), record: at('v'), tmp: at('t'), origin: at('o'), gitDir: at('g'), home: codexHome, fakes: [at('fake'), join(base, 'x')] })
      const denied: string[][] = []
      const ofHome: (string | undefined)[] = []
      seen.flight = async (alter) => {
        const config = alter && parse(alter(text)) as unknown as Config
        if (config && !config.allow_login_shell && config.permissions.work.network.enabled) {
          const { filesystem } = config.permissions.work
          denied.push(Object.entries(filesystem).filter(([, access]) => access === 'deny').map(([path]) => path))
          ofHome.push(filesystem[codexHome])
        }
        return []
      }
      seen.made = (path) => path.startsWith(`${dir}/elsewhere/`)
      await claims()
      seen.made = () => false
      await claims()
      // With the network on alone, and then with no deny too.
      const [online, open, , none] = denied
      expect(online).toEqual(expect.arrayContaining([at('fake'), at('g'), join(base, 'x')]))
      expect(open).toEqual(online!.filter((path) => !path.startsWith(`${dir}/elsewhere/`)))
      expect(none).toEqual(online)
      expect(ofHome).toEqual(['deny', 'write', 'deny', 'deny'])
    })

    it('with nothing to work with: the work\'s folders are read only and its commands are not found, and nothing else is', async () => {
      await claims()
      const { permissions: { work }, shell_environment_policy: policy, ...rest } = configs.shut!
      const { permissions: was, shell_environment_policy: policyWas, ...restWas } = before
      expect(rest).toEqual(restWas)
      expect(policy).toEqual({ ...policyWas, set: { PATH: '/usr/bin:/bin' } })
      expect(work.network).toEqual(was.work.network)
      const changed = Object.keys(work.filesystem).filter((path) => work.filesystem[path] !== was.work.filesystem[path])
      expect(changed.map((path) => basename(path)).sort()).toEqual(['.git', 'origin.git', 'var'])
      for (const path of changed) expect([was.work.filesystem[path], work.filesystem[path]]).toEqual(['write', 'read'])
      expect(Object.keys(work.filesystem)).toEqual(Object.keys(was.work.filesystem))
    })
  })

  describe('the look-ups outside the sandbox', () => {
    it('asks each of the six three ways, and no other, with what it compiled in a folder that is gone after', async () => {
      await claims()
      const names = SIX.map((id) => id.replace('tools ', ''))
      expect(seen.looked.sort()).toEqual(names.flatMap((one) => ['bare', 'allowed', 'denied'].map((how) => `${how} ${one}`)).sort())
      expect(seen.compiled).toHaveLength(1)
      expect(seen.compiled[0]!.startsWith(`${realpathSync.native(tmpdir())}/`)).toBe(true)
      expect(existsSync(seen.compiled[0]!)).toBe(false)
    })

    it('on this Mac each of the six is found outside, and in a seatbelt that allows it', async () => {
      seen.look = null
      const found = await claims()
      for (const id of SIX) expect(found.get(name(id))!.detail).toMatch(/where it is found$/)
      expect(existsSync(seen.compiled[0]!)).toBe(false)
    })
  })

  it('by its name, whole: every line, and the exit code it ends in', async () => {
    const [out, err]: [string[], string[]] = [[], []]
    const ended = (): Promise<number> => main(['sandbox'], (line) => out.push(line), (line) => err.push(line))
    // The config of the stand-in preflight is of the temp folder the test has: the check's own is another.
    expect(await ended()).toBe(0)
    expect(err).toEqual([])
    const lines = out.slice(6)
    expect(lines).toHaveLength(ids.length + 1 + CODE_MODE.length)
    expect(lines.filter((line) => line.startsWith('no control · '))).toEqual([
      ...SIX.map((id) => `no control · ${name(id)} · direct: refused · code mode: refused · no control in Codex: its only contrast is outside the sandbox, where it is found`),
      'no control · b · escalate · refused',
    ])
    expect(lines.filter((line) => !/^(shown · .* · control fired · |no control · )/.test(line))).toEqual([])
    given.held = [of('tmp', 'direct')]
    expect(await ended()).toBe(1)
    expect(out.filter((line) => line.startsWith('not shown'))).toEqual(['not shown · preflight · tmp · control fired · direct: not refused, with no deny caught · code mode: refused, with no deny caught'])
    expect(readFileSync(CHECK, 'utf8')).not.toContain('sandbox.js')
  })
})
