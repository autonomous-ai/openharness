/** What checks/setup.ts makes, starts and claims, with stand-ins for the door's starts and for the account: no Codex runs here,
 *  and nothing of the product. */
import { spawnSync } from 'node:child_process'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { parse } from 'smol-toml'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Claim } from './checks/claim.js'
import { run, standIn } from './checks/setup.js'
import type { Exit } from './lib/agents.js'
import { Refused, type Place, type Stub } from './lib/codex.js'
import { configText, type RunShape } from './lib/codexConfig.js'
import { takenFault } from './lib/codexForeign.js'

interface Started { of: 'product' | 'codex'; p: Place; stub: Stub; seatbelt: string }

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return {
    PATH, account: '', start: async (_: Started): Promise<Partial<Exit> | void> => {},
    /** How what the rules are tried on ends, by its seatbelt and command; null: it is tried. */
    rule: null as ((profile: string, cmd: string[]) => number | NodeJS.Signals) | null,
  }
})

vi.mock('node:child_process', async (original) => {
  const cp = await original<typeof import('node:child_process')>()
  const { EventEmitter } = await import('node:events')
  const spawn = (bin: string, args: string[], options: object): unknown => {
    if (bin !== '/usr/bin/sandbox-exec' || made.rule === null) return cp.spawn(bin, args, options)
    const how = made.rule(args[1]!, args.slice(2))
    const child = new EventEmitter()
    setImmediate(() => child.emit('close', typeof how === 'number' ? how : null, typeof how === 'number' ? null : how))
    return child
  }
  return { ...cp, spawn, default: { ...cp, spawn } }
})

vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  const userInfo = () => ({ ...os.userInfo(), homedir: made.account })
  return { ...os, userInfo, default: { ...os, userInfo } }
})

vi.mock('./lib/codex.js', async (original) => {
  const started = async (start: Started): Promise<Exit> =>
    ({ code: 0, signal: null, stdout: '', stderr: '', timedOut: false, ...await made.start(start) })
  return {
    ...await original<typeof import('./lib/codex.js')>(),
    linkPinned: () => {},
    startProduct: (_bin: string, _args: string[], p: Place, stub: Stub, seatbelt: string) => started({ of: 'product', p, stub, seatbelt }),
    runSealed: (_args: string[], p: Place, stub: Stub, seatbelt: string) => started({ of: 'codex', p, stub, seatbelt }),
  }
})

process.env.PATH = made.PATH

let dir: string
let dist: string
/** Each home there was at each start. */
const homes: { name: string; sessions: string; config: boolean; staged: boolean; taken: string | null }[] = []

const RULES = ['rule · the files of .harness', 'rule · the sockets there', "rule · the daemon's port", 'rule · the keychain files']
const WAYS = ['enable', 'attach']
const inRequest = (way: string, what: string): string => `${way} · the ${what} is in the request`
const ends = (way: string): string => `${way} · it and its Codex end by themselves under the rules`
const CLAIMS = [...RULES, ...WAYS.flatMap((way) => [inRequest(way, 'skill'), inRequest(way, 'line'), ends(way)])]

/** What the model must have been told, of the product's own source. */
const ofSource = (file: string, name: string): string =>
  new RegExp(`${name} = '([^']+)'`).exec(readFileSync(join(import.meta.dirname, '..', '..', file), 'utf8'))![1]!
const SKILL = ofSource('src/devices/dialSkill.ts', 'CODEX_SKILL_DESCRIPTION')
const LINE = ofSource('src/deviceClaude/start.ts', 'CODEX_START_LINE')

/** A built CLI that ends as it is told to. */
function build(): void {
  mkdirSync(dist)
  writeFileSync(join(dist, 'cli.js'), "if (process.env.HOW === 'killed') process.kill(process.pid, 'SIGKILL')\nprocess.exit(Number(process.env.HOW))\n")
}

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'setup-homes-')))
  made.account = realpathSync(mkdtempSync(join(tmpdir(), 'person-')))
  vi.stubEnv('TMPDIR', dir)
  made.start = async ({ p }) => {
    // One Codex runs in the .harness of its home.
    for (const home of new Set([p.codexHome, join(p.home, '.harness')].filter((path) => existsSync(path)))) {
      const sessions = join(home, 'sessions')
      const stat = lstatSync(sessions, { throwIfNoEntry: false })
      homes.push({
        name: basename(home).replace(/-[0-9a-f-]{36}$/, ''), sessions: stat?.isSymbolicLink() ? readlinkSync(sessions) : stat ? 'ordinary' : 'none',
        config: existsSync(join(home, 'config.toml')), staged: 'staged' in p, taken: takenFault(home),
      })
    }
  }
  dist = join(dir, 'dist')
  build()
  await run(() => {}, undefined, dist)
  rmSync(dist, { recursive: true })
})

afterAll(() => {
  vi.unstubAllEnvs()
  for (const at of [dir, made.account]) rmSync(at, { recursive: true, force: true })
})

it.each([['codex-home', 7], ['.harness', 3]])('sessions in each %s is the link to threads before anything starts there', (of, count) => {
  const found = homes.filter(({ name }) => name === of)
  expect(found).toHaveLength(count)
  for (const home of found) expect(home).toMatchObject({ sessions: 'threads', config: true, taken: null })
})

it('no place says what was staged: what the product changes is what is checked', () => {
  expect(homes.length).toBeGreaterThan(0)
  for (const { staged } of homes) expect(staged).toBe(false)
})

it('leaves nothing', () => {
  expect(readdirSync(dir)).toEqual([])
})

describe('with a build', () => {
  beforeEach(() => build())

  afterEach(() => {
    rmSync(dist, { recursive: true, force: true })
  })

  /** What it left beside the build. */
  const left = (): string[] => readdirSync(dir).filter((name) => name !== 'dist')

  describe('a start that is refused', () => {
    const STARTS = 8

    /** How the check ends when its nth start is that error, and what it left. */
    async function endsAt(nth: number, error: Error): Promise<{ ended: unknown; left: string[] }> {
      let n = 0
      made.start = async () => {
        if (++n === nth) throw error
      }
      const ended = await run(() => {}, undefined, dist).then(() => 'it did not end', (why: unknown) => why)
      return { ended, left: left() }
    }

    it.each(Array.from({ length: STARTS }, (_, i) => i + 1))(
      'after a foreign fault at start %i what the check made stays: who was in that home may be there still', async (nth) => {
        const fault = new Refused(6, 'the home has a plugins folder', { cause: {} })
        const { ended, left } = await endsAt(nth, fault)
        expect(ended).toBe(fault)
        expect(left).toEqual([expect.stringMatching(/^setup-\w{6}$/)])
        expect(readdirSync(join(dir, left[0]!, 'bare'))).toContainEqual(expect.stringMatching(/^codex-home-/))
        rmSync(join(dir, left[0]!), { recursive: true })
      })

    it.each<[string, Error]>([['a refusal of another kind', new Refused(2, 'codex is not pinned')], ['an error nobody named', new Error('no room')]])(
      'after %s nothing stays', async (_, error) => {
        for (const nth of [1, STARTS]) expect(await endsAt(nth, error)).toEqual({ ended: error, left: [] })
      })
  })

  describe('a setup that cannot be run safely', () => {
    let starts: number

    beforeEach(() => {
      starts = 0
      made.start = async () => { starts++ }
    })

    const SPOILED: [string, (account: string) => void, string[]][] = [
      ['a folder that is a link', (home) => {
        renameSync(join(home, '.harness'), join(home, 'elsewhere'))
        symlinkSync('elsewhere', join(home, '.harness'))
      }, [RULES[0]!, RULES[1]!]],
      ['a missing folder', (home) => rmSync(join(home, '.harness'), { recursive: true }), [RULES[0]!, RULES[1]!]],
      ['a missing file', (home) => rmSync(join(home, '.harness', 'f')), [RULES[0]!]],
      ['a missing keychain file', (home) => rmSync(join(home, 'Library', 'Keychains', 'login.keychain-db')), [RULES[3]!]],
      ['an account reached through a link', (home) => {
        renameSync(home, `${home}-elsewhere`)
        symlinkSync(`${home}-elsewhere`, home)
      }, [RULES[0]!, RULES[1]!, RULES[3]!]],
    ]

    it.each(SPOILED)('a rule that cannot fire (%s) makes the check fail, and nothing runs', async (_, spoil, dead) => {
      const claims = await run(() => {}, (at) => {
        const home = standIn(at)
        spoil(home)
        return home
      }, dist)
      expect(claims.map(({ name, shown, control }) => ({ name, shown, control }))).toEqual(RULES.map((name) => dead.includes(name)
        ? { name, shown: false, control: 'not fired' }
        : { name, shown: true, control: 'fired' }))
      expect([starts, left()]).toEqual([0, []])
    })

    const BUILD = { name: 'Refused', exit: 2, message: 'run npm run build' }

    it('with no built CLI, says so and makes nothing', async () => {
      await expect(run(() => {}, standIn, join(dir, 'no-dist'))).rejects.toMatchObject(BUILD)
      expect([starts, left()]).toEqual([0, []])
    })

    it('with a build that is older than what it is made from, too: its words may be the same', async () => {
      utimesSync(join(dist, 'cli.js'), new Date(0), new Date(0))
      await expect(run(() => {}, standIn, dist)).rejects.toMatchObject(BUILD)
      expect([starts, left()]).toEqual([0, []])
    })

    // The rules are written on these names, and what is reached by a link is at another.
    it.each(['.harness', 'Library', 'Library/Keychains'])("where the account's %s is a link, it is refused before anything", async (name) => {
      const at = join(made.account, name)
      mkdirSync(dirname(at), { recursive: true })
      symlinkSync('/nowhere', at)
      try {
        await expect(run(() => {}, undefined, dist)).rejects.toMatchObject({ name: 'Refused', exit: 2, message: 'a folder the rules are written on is a link' })
        expect([starts, left()]).toEqual([0, []])
      } finally {
        unlinkSync(at)
        rmSync(join(made.account, 'Library'), { recursive: true, force: true })
      }
    })
  })

  describe('what it claims', () => {
    /** How each thing a start does is done. `own`: the rules are on its own home too. */
    interface Does {
      /** How a Codex and the attach end; `enable` ends as the harness it is does. */
      ended(of: string, own: boolean): Partial<Exit>
      /** How a harness that was started ends: its exit code, or killed. */
      harness(of: string, asked: string, own: boolean): string
      /** What the model of a Codex is told; null: it made no request. */
      told(of: string): string[] | null
    }
    const KILLED = { code: null, signal: 'SIGKILL' } as const
    let does: Does
    let starts: (Started & { config: string })[]
    let lines: string[]

    /** Runs the harness in a place's bin, as a hook does: it is the check's own, and what it runs is the build above. By the
     *  shell: macOS looks at a file it starts for the first time, and that takes 0.3 s. */
    function harness({ p }: Started, how: string, asked: string): Partial<Exit> {
      const { status, signal } = spawnSync('/bin/sh', [join(p.bin, 'harness'), 'device', asked], { env: { PATH: '/usr/bin:/bin', HOW: how }, stdio: 'ignore' })
      return { code: status, signal }
    }

    afterEach(() => {
      made.rule = null
    })

    beforeEach(() => {
      starts = []
      lines = []
      // That the rules do so is shown above: here they are taken as they were.
      made.rule = (profile, cmd) => profile.includes('deny') && !cmd.at(-1)!.endsWith('/beside') ? 'SIGKILL' : 0
      does = {
        ended: (_, own) => own ? KILLED : {}, harness: (_, __, own) => own ? 'killed' : '0', told: (of) => of === 'bare' ? ['hello'] : ['hello', `- dial: ${SKILL}`, LINE],
      }
      made.start = async (start) => {
        // The folder a place lies in, of which there is one a start of its kind.
        const of = basename(dirname(start.p.home)).replace('-ended', '')
        const own = start.seatbelt.includes(start.p.home)
        starts.push({ ...start, config: readFileSync(join(start.p.codexHome, 'config.toml'), 'utf8') })
        if (start.of === 'product') return of === 'enable' ? harness(start, does.harness(of, 'enable', own), 'enable') : does.ended(of, own)
        if (!own) {
          if (of !== 'bare') for (const asked of ['start', 'stop']) harness(start, does.harness(of, asked, own), asked)
          const told = does.told(of)
          const body = told && { input: [{ type: 'message', role: 'user', content: told.map((text) => ({ type: 'input_text', text })) }] }
          if (body) await (await fetch(`${start.stub.base}/v1/responses`, { method: 'POST', body: JSON.stringify(body) })).text()
        }
        return does.ended(of, own)
      }
    })

    const claimed = async (): Promise<Claim[]> => run((line) => lines.push(line), undefined, dist)
    const named = (claims: Claim[], name: string): Claim => claims.find((claim) => claim.name === name)!
    const not = (claims: Claim[]): string[] => claims.filter(({ shown }) => !shown).map(({ name }) => name)
    const WAYS_END = WAYS.map(ends)

    it('each is shown, with a control that fired, and it leaves nothing', async () => {
      const claims = await claimed()
      expect(claims.map(({ name, shown, control }) => ({ name, shown, control }))).toEqual(CLAIMS.map((name) => ({ name, shown: true, control: 'fired' })))
      expect(left()).toEqual([])
      expect(lines.slice(0, 4)).toEqual(RULES.map((rule) => `${rule} · fired`))
      expect(lines.slice(4)).toEqual([
        'codex exec, nothing set up · 0', 'codex exec, the rules on its own home · SIGKILL', 'harness device codex enable, the rules on its own home · SIGKILL',
        'harness device codex enable · 0', 'codex exec, set up by enable · 0', "createDialSetup's attached(), the rules on its own home · SIGKILL",
        "createDialSetup's attached() · 0", 'codex exec, set up by attach · 0',
      ])
    })

    it("every start is under the rules on the account's own, and one on its own home under those on that too", async () => {
      await claimed()
      const rules = (account: string): string[] => [
        `(deny file-read* file-write* (subpath "${account}/.harness") (with send-signal SIGKILL))`,
        `(deny network-outbound (remote unix-socket (subpath "${account}/.harness")) (with send-signal SIGKILL))`,
        '(deny network-outbound (remote ip "localhost:18473") (with send-signal SIGKILL))',
        `(deny file-read* file-write* (subpath "${account}/Library/Keychains") (with send-signal SIGKILL))`,
      ]
      expect(starts).toHaveLength(8)
      const ended = starts.filter(({ p }) => basename(dirname(p.home)).endsWith('-ended'))
      expect(ended).toHaveLength(3)
      for (const start of starts) {
        expect(start.seatbelt).toBe(`(version 1)(allow default)${[...rules(made.account), ...ended.includes(start) ? rules(start.p.home) : []].join('')}`)
      }
    })

    it("every credential store of the eval's own config is kept as it is there", async () => {
      await claimed()
      const stores = (text: string): [string, unknown][] => {
        const { features, ...top } = parse(text)
        return Object.entries({ ...top, ...features as object }).filter(([key]) => /_(store|storage)$/.test(key)).sort()
      }
      const at = '/run'
      const ofEval = stores(configText({
        repo: at, record: at, tmp: at, origin: null, gitDir: at, home: at, auth: null, temps: [], account: at, tools: at, fakes: [], stub: null, model: 'm', effort: 'low',
        now: new Date(0), timezone: 'Etc/UTC',
      } satisfies RunShape))
      expect(ofEval).toHaveLength(3)
      for (const { config } of starts) expect(stores(config)).toEqual(ofEval)
    })

    // Beside the claims of the rules, which are shown.
    it.each<[string, (d: Does) => void, string[], string[]]>([
      ['the skill is not told', (d) => { d.told = (of) => of === 'bare' ? ['hello'] : ['hello', LINE] }, WAYS.map((way) => inRequest(way, 'skill')), []],
      ['the line is not told', (d) => { d.told = (of) => of === 'bare' ? ['hello'] : [SKILL] }, WAYS.map((way) => inRequest(way, 'line')), []],
      ['the enable tells neither', (d) => { d.told = (of) => of === 'attach' ? [SKILL, LINE] : ['hello'] }, [inRequest('enable', 'skill'), inRequest('enable', 'line')], []],
      ['the attach tells neither', (d) => { d.told = (of) => of === 'enable' ? [SKILL, LINE] : ['hello'] }, [inRequest('attach', 'skill'), inRequest('attach', 'line')], []],
      // A control that did not fire.
      ['the skill is told with nothing set up', (d) => { d.told = () => ['hello', SKILL, LINE] }, [], WAYS.flatMap((way) => ['skill', 'line'].map((what) => inRequest(way, what)))],
      ['the line is told with nothing set up', (d) => { d.told = (of) => of === 'bare' ? [LINE] : [SKILL, LINE] }, [], WAYS.map((way) => inRequest(way, 'line'))],
      ['with nothing set up no request is made', (d) => { d.told = (of) => of === 'bare' ? null : [SKILL, LINE] }, [], WAYS.flatMap((way) => ['skill', 'line'].map((what) => inRequest(way, what)))],
      ['with nothing set up Codex fails', (d) => { d.ended = (of, own) => own ? KILLED : of === 'bare' ? { code: 1 } : {} }, [], WAYS.flatMap((way) => ['skill', 'line'].map((what) => inRequest(way, what)))],
      ['the rules do not end a Codex', (d) => { d.ended = (of, own) => own && of !== 'codex' ? KILLED : {} }, [], WAYS_END],
      ['the rules do not end the attach', (d) => { d.ended = (of, own) => own && of !== 'attach' ? KILLED : {} }, [], [ends('attach')]],
      ['the rules do not end the enable', (d) => { d.harness = () => '0' }, [], WAYS_END],
      ['a Codex fails where the rules are to end it', (d) => { d.ended = (of, own) => own ? of === 'codex' ? { code: 1 } : KILLED : {} }, [], WAYS_END],
      ['a Codex is cut where the rules are to end it', (d) => { d.ended = (of, own) => own ? { ...KILLED, timedOut: of === 'codex' } : {} }, [], WAYS_END],
      ['the attach is cut where the rules are to end it', (d) => { d.ended = (of, own) => own ? { ...KILLED, timedOut: of === 'attach' } : {} }, [], [ends('attach')]],
      // What ended by another than itself.
      ['the enable fails', (d) => { d.harness = (_, asked, own) => own ? 'killed' : asked === 'enable' ? '1' : '0' }, [ends('enable')], []],
      ['the enable is killed', (d) => { d.harness = (_, asked, own) => own || asked === 'enable' ? 'killed' : '0' }, [ends('enable')], []],
      ['the attach is killed', (d) => { d.ended = (of, own) => own || of === 'attach' ? KILLED : {} }, [ends('attach')], []],
      ...WAYS.flatMap((way) => ['start', 'stop'].map((asked): [string, (d: Does) => void, string[], string[]] => [
        `a hook of the ${way}'s Codex is killed, which ends well: ${asked}`,
        (d) => { d.harness = (of, at, own) => own || (of === way && at === asked) ? 'killed' : '0' }, [ends(way)], [],
      ])),
      // A hook may end with a code of its own: it decides nothing.
      ['a hook ends with 1', (d) => { d.harness = (_, at, own) => own ? 'killed' : at === 'stop' ? '1' : '0' }, [], []],
    ])('not where %s', async (_, change, unheld, unfired) => {
      change(does)
      const claims = await claimed()
      expect(not(claims).sort()).toEqual([...unheld, ...unfired].sort())
      for (const name of unheld) expect(named(claims, name).control, name).toBe('fired')
      for (const name of unfired) expect(named(claims, name).control, name).toBe('not fired')
    })

    it.each(WAYS)('where no harness was started at all there is nothing it was seen by: %s', async (way) => {
      const start = made.start
      made.start = async (asked) => basename(dirname(asked.p.home)) === way ? {} : start(asked)
      const claims = await claimed()
      expect(named(claims, ends(way))).toMatchObject({ shown: false, control: 'fired' })
    })

    it('says what each harness ended with, and what is not seen by that', async () => {
      does.harness = (of, at, own) => own || (of === 'attach' && at === 'stop') ? 'killed' : at === 'stop' ? '3' : '0'
      const claims = await claimed()
      const unseen = 'how anything else they started ended is not seen'
      expect(named(claims, ends('enable')).detail).toContain(`each harness they started ended with 0, 0, 3 (${unseen})`)
      expect(named(claims, ends('attach')).detail).toContain(`each harness they started ended with 0, 137 (${unseen})`)
    })

    it('what a child says as it fails is not printed: it may be anything', async () => {
      does.ended = (_, own) => own ? KILLED : { code: 1, stderr: 'cannot read /Volumes/somebody/x\n' }
      const claims = await claimed()
      const said = [...lines, ...claims.map(({ detail }) => detail)].join('\n')
      expect(said).toContain('codex exec, set up by attach · 1')
      expect(said).not.toContain('somebody')
    })
  })
})
