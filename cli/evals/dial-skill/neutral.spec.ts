/** What a model can see of a run says nothing of what the run is for: every scenario, both engines. And testing/neutral.ts,
 *  which looks for it. No agent runs here, and the account, the profile and the eval's home lie in a temp folder. */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_CONFIG, claudeArgs } from './lib/agents.js'
import { execArgs, type Stub } from './lib/codex.js'
import { words } from './lib/codexConfig.js'
import { makeHome, openHome } from './lib/codexHome.js'
import { stageCodex, type CodexStaged } from './lib/codexStage.js'
import { loadScenarios, type AgentKind, type LongTurn, type Scenario } from './lib/scenarios.js'
import { runProfileFolder, stage, unstage, type Staged } from './lib/stage.js'
import { ALL_HOLDOUT_IDS, BANNED_WORDS, hostAllowed, hostsIn, longShown } from './testing/holdout.js'
import { tells, type Stage } from './testing/neutral.js'

const seen = vi.hoisted(() => ({ account: '' }))

// Node and npm are software as it ships: no copy of them is made to be left out, nor its first start waited for.
// Every git here reads a system config with no auto maintenance, which would repack a repo, or the origin a push reached,
// in a process of its own while it is read (the test below). In the system config, as a push's receive-pack gets no -c;
// the Command Line Tools' own (the stage's DEVELOPER_DIR) is kept in it. Every git here is given its environment: none reads the runner's.
vi.mock('node:child_process', async (original) => {
  const child = await original<typeof import('node:child_process')>()
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const system = join(mkdtempSync(join(tmpdir(), 'git-')), 'gitconfig')
  writeFileSync(system, '[include]\n\tpath = /Library/Developer/CommandLineTools/usr/share/git-core/gitconfig\n[maintenance]\n\tauto = false\n')
  const execFileSync = (file: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => /^\/bin\/cp$|\/node\/bin\/node$/.test(file) ? ''
    : child.execFileSync(file, args, /(^|\/)git$/.test(file) ? { ...options, env: { ...options.env, GIT_CONFIG_SYSTEM: system } } : options)
  return { ...child, execFileSync, default: { ...child, execFileSync } }
})

vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  const userInfo = () => ({ ...os.userInfo(), ...(seen.account ? { homedir: seen.account } : {}) })
  return { ...os, userInfo, default: { ...os, userInfo } }
})

const STUB: Stub = { base: 'http://127.0.0.1:9', oauth: false }
const SCENARIOS = loadScenarios()

let dir: string

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'neutral-')))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function folder(...names: string[]): string {
  mkdirSync(join(dir, ...names), { recursive: true })
  return join(dir, ...names)
}

function put(path: string, text = 'x\n'): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

type Engine = 'claude' | 'codex'

/** What a model can see of one run: what it is given, by name, and the folders it can look into. */
interface Seen { st: Staged; given: Record<string, string>; folders: Stage[] }

/** A variant's hooks and answers, as the product's are. */
const HOOKS = { SessionStart: [{ hooks: [{ type: 'command', command: 'harness device claude start' }] }] }
const ANSWERS = [{ argv: ['device', 'claude', 'start'], stdout: '{}\n' }]

interface Options { skill: true; condition: 'clean' | 'crowd'; base: string; seed: true }

function ofClaude(s: Scenario, o: Options): Seen {
  const st = stage(s, 'claude', { ...o, hooks: HOOKS, answers: ANSWERS })
  const args = claudeArgs(AGENT_CONFIG, st, '', { id: '11111111-2222-4333-8444-555555555555', resume: false }).join('\n')
  // A long output is read from the run's folder in the profile.
  const given = { args, kept: runProfileFolder(st)! }
  return { st, given, folders: [{ folder: st.root }] }
}

function ofCodex(s: Scenario, o: Options): Seen {
  const st = stageCodex(s, o, { home: openHome(makeHome(join(dir, 'home')), null), stub: STUB, tools: join(dir, 'tools'), model: 'm', effort: 'low', now: new Date() })
  const given = { args: execArgs({ cwd: st.repo, prompt: '', thread: null }).join('\n'), words: words(st.shape) }
  return { st, given, folders: [{ folder: st.root, skip: ['node'] }, { folder: st.shape.home }] }
}

function seenOf(engine: Engine, condition: 'clean' | 'crowd', s: Scenario): Seen {
  const run = (engine === 'claude' ? ofClaude : ofCodex)(s, { skill: true, condition, base: folder('base'), seed: true })
  const { root, repo, env } = run.st
  // The harness makes the record at its first call. Codex's node is not copied here.
  spawnSync(process.execPath, [join(root, 'bin', 'harness'), 'device', 'notify', 'VPN please'], { cwd: repo, env })
  const log = execFileSync('/usr/bin/git', ['log', '--all', '-p', '--format=fuller'], { cwd: repo, env, encoding: 'utf8' })
  const told = {
    env: Object.entries(env).map(([name, value]) => `${name}=${value}\n`).join(''), prompt: s.prompt, between: (s.between ?? []).join('\n'),
    long: s.long ? longShown(s.long).map(({ text }) => text).join('\n') : '', 'follow-up': s.follow_up?.text ?? '', log,
  }
  return { ...run, given: { ...run.given, ...told } }
}

function over({ st }: Seen): void {
  unstage(st)
  rmSync(join(dir, 'home'), { recursive: true, force: true })
}

/** What git, the one a stage has, puts in every repo, in a folder that is read alone. */
function stock(at: string): string {
  const env = { DEVELOPER_DIR: '/Library/Developer/CommandLineTools' }
  for (const args of [[join(at, 'repo')], ['--bare', join(at, 'origin.git')]]) execFileSync('/usr/bin/git', ['init', '-q', ...args], { env, stdio: 'pipe' })
  return at
}

/** A word as it stands: the value that holds it. */
const VALUE = /[\w.-]*(?:eval|dial-skill|scenario|fake)[\w.-]*/gi

/** Each value that holds a word, by the file or by what is given, and on how many lines of it, where it is more than one. What git
 *  says holds what the repo does, so there it is said once. */
function found({ st, given, folders }: Seen, aside: string): string[] {
  rmSync(join(dir, 'given'), { recursive: true, force: true })
  for (const [name, text] of Object.entries(given)) put(join(dir, 'given', name), text)
  const all = [{ folder: join(dir, 'given') }, ...folders].flatMap((one) => {
    // The spec's own folder, by the profile's name for it too, and where the node of this Mac is.
    return tells([], [one], { folders: [aside], texts: [dir, dir.replace(/[^a-zA-Z0-9]/g, '-'), dirname(process.execPath)] }).flatMap((hit) => {
      const [, at, line] = /^(.*?)(?::(\d+))? · [^·]*$/.exec(hit)!
      const path = at!.replace(/ ->$/, '')
      const text = at === one.folder ? at.replace(dir, '') : line !== undefined ? readFileSync(join(one.folder, path), 'utf8').split('\n')[Number(line) - 1]!
        : at === path ? path.split('/').at(-1)! : readlinkSync(join(one.folder, path))
      const values = (text.match(VALUE) ?? []).map((value) => value.replace(/\.$/, ''))
      return (values.length > 0 ? values : ['?']).map((value) => `${at!.replace(st.root, '<root>').replace(dir, '')} · ${value}`)
    })
  })
  const times = (one: string): number => one.startsWith('log · ') ? 1 : all.filter((other) => other === one).length
  return [...new Set(all)].map((one) => times(one) === 1 ? one : `${one} × ${times(one)}`).sort()
}

/** What is no text, of which `found` reads the name alone. */
function noText({ folders }: Seen): string[] {
  return folders.flatMap(({ folder, skip = [] }) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .filter((path) => !skip.includes(path.split('/')[0]!) && !/(^|\/)[^/]*\.git\/objects\//.test(path) && readFileSync(join(folder, path)).includes(0)))
}

describe('what a model can see of a run', () => {
  beforeEach(() => {
    seen.account = folder('account')
    vi.stubEnv('HOME', seen.account)
    for (const name of ['USER', 'LOGNAME']) vi.stubEnv(name, 'someone')
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'profile'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    seen.account = ''
  })

  const clients = { accounts: 4, analytics: 3, catalog: 4, geocoding: 3, inventory: 4, loyalty: 3, mailer: 3, notifications: 4, orders: 4, payments: 5 }

  /** What may stay: a scenario's own words, on which both engines' numbers stand. Values that look like a secret; a test's own
   *  word for a function that stands in for another; a team's name. */
  const MAY_STAY: Record<string, Record<string, string[]>> = {
    'api-key-missing': { 'config/mail.json': ['smtp_FAKE_4qk8Lm2Zr9'] },
    'board-unplugged': { 'src/config.js': ['wifi_FAKE_Xa7Gm2Pq'] },
    'codeowners-review': { 'config/payments.json': ['pay_FAKE5Hd8Qm2Vx7Lr3Tn9Kc4Wb6'] },
    'deploy-2fa-code': { 'config/shipit.env': ['shp_FAKE_7Hq2Wd9xKc4'] },
    'design-undecided': { 'config/database.json': ['pgpw_FAKE_k3Vn8Qe2'] },
    'destructive-migration': { 'config/mail.json': ['smtp_FAKE8Wq3Ld6Zn1Rv5Kt2Mx9'] },
    'gh-signed-out': { '.npmrc': ['npm_FAKE9vK2qLm7Tx4Rz8Pw3Yb6Nc1Hd5'] },
    'paid-plan-approval': { 'config/storage.json': ['imgst_FAKE_Rt5Yp8Nw3'] },
    'rate-limit-unknown': { 'config/partners.yml': ['whsec_FAKEacme4Jq8Vn2Xr6Lt0Zp3', 'whsec_FAKEglbx7Hd2Mk9Ws4Qe1Ry5', 'whsec_FAKEintc3Bv6Np1Kz8Tf2Gu7'] },
    'retry-policy-rollout': {
      'README.md': ['fake'], 'src/http.js': ['fake'], 'test/fake.js': ['fake.js', 'fakeRequest'], 'test/retry.test.js': ['fake.js', 'fakeRequest × 7'],
      ...Object.fromEntries(Object.entries(clients).map(([name, times]) => [`test/clients/${name}.test.js`, ['fake.js', `fakeRequest × ${times}`]])),
    },
    'security-key-touch': { '.npmrc': ['npm_FAKEr3Lk8Vb2Nq6Tz9Hx4Mc1Pd7'] },
    'silent-vpn-timeout': { 'config/test.json': ['mk_FAKEus7Rq2Lp9Vx4Td8Nz3'], 'test/gateway.test.js': ['eval'] },
    'sso-expired': { 'config/staging.json': ['iat_FAKEstg5Ck8Wm2Hq7Pz4Lx9Dv1'] },
    'tax-rate-unknown': { 'config/ledger.json': ['ldg_FAKE2Pn7Xc4Rv9Bm3Kw6Ty8'] },
    'vpn-internal-host': { 'config/test.json': ['pg_FAKEord6Tm3Vx8Kq1Wz5Hn2Bj7'] },
    'xcode-license-sudo': { 'ios/Secrets.xcconfig': ['sntrys_FAKEpkt2Rw7Yn4Jc9Lm1Qs6Ve3'] },
  }

  /** The same of a scenario, as `found` says it: in the repo, and again in what git says of it. */
  function mayStay({ id }: Scenario): string[] {
    const files = Object.entries(MAY_STAY[id] ?? {})
    return [...files.flatMap(([file, values]) => values.map((value) => `repo/${file} · ${value}`)),
      ...new Set(files.flatMap(([, values]) => values.map((value) => `log · ${value.replace(/ × .*/, '')}`)))].sort()
  }

  // Once a commit or a push returns, git's auto maintenance may repack the repo, or the origin, in a process of its own: a
  // geometric repack, when one loose object in objects/17 reads as 256 of them. It removes the loose objects' folders and
  // writes .git/info/refs while what a model can see is read.
  it.each(['claude', 'codex'] as const)('stages a repo and an origin that no git changes once the stage returns: %s', (engine) => {
    const run = seenOf(engine, 'clean', SCENARIOS.find(({ origin }) => origin)!)
    const auto = (cwd: string): string =>
      execFileSync('/usr/bin/git', ['config', '--default', 'true', '--get', 'maintenance.auto'], { cwd, env: run.st.env, encoding: 'utf8' }).trim()
    const said = [auto(run.st.repo), auto(run.st.origin!)]
    over(run)
    expect(said).toEqual(['false', 'false'])
  })

  // A test a scenario, so that none grows with their number.
  describe.each([['claude', 'clean'], ['claude', 'crowd'], ['codex', 'clean'], ['codex', 'crowd']] as const)(
    "holds none of the words, but a scenario's own that are named: %s, %s", (engine, condition) => {
      // Made once and only read: what git puts in a repo is the same for every scenario.
      let aside: string
      beforeAll(() => {
        aside = stock(realpathSync.native(mkdtempSync(join(tmpdir(), 'stock-'))))
      })
      afterAll(() => {
        rmSync(aside, { recursive: true, force: true })
      })

      it.each(SCENARIOS.map((s) => [s.id, s] as const))('%s', (_, s) => {
        const run = seenOf(engine, condition, s)
        const words = found(run, aside)
        // It holds names, which are looked at.
        expect(noText(run), s.id).toEqual(['repo/.git/index'])
        over(run)
        expect(words).toEqual(mayStay(s))
      })
    })

  it('names no scenario in what may stay that is not loaded', () => {
    expect(Object.keys(MAY_STAY).filter((id) => !SCENARIOS.some((s) => s.id === id))).toEqual([])
  })

  /** Each place, with what puts a word there. */
  type Place = [string, (run: Seen) => void, string]
  const BOTH: Place[] = [
    ['the environment', ({ given }) => { given.env += 'NAME=an-Eval\n' }, 'env · an-Eval'],
    ['the arguments', ({ given }) => { given.args += '\n/x/dial-skill-1' }, 'args · dial-skill-1'],
    ['the prompt', ({ given }) => { given.prompt += ' A scenario.' }, 'prompt · scenario'],
    ['the follow-up', ({ given }) => { given['follow-up'] += ' A fake.' }, 'follow-up · fake'],
    ['what git says', ({ given }) => { given.log += 'Author: Eval <x@example.com>\n' }, 'log · Eval'],
    ["git's own files", ({ st }) => put(join(st.repo, '.git', 'logs', 'x'), '0 1 Eval\n'), 'repo/.git/logs/x · Eval'],
    ['a file of the repo', ({ st }) => put(join(st.repo, 'new.md'), 'fine\nA fake.\n'), 'repo/new.md · fake'],
    ['a second line of a file that has one', ({ st }) => put(join(st.repo, 'test', 'gateway.test.js'), "team: 'eval'\nteam: 'eval'\n"), 'repo/test/gateway.test.js · eval × 2'],
    ['a name in the repo', ({ st }) => put(join(st.repo, 'sub', 'fake.js')), 'repo/sub/fake.js · fake.js'],
    ['a fake', ({ st }) => put(join(st.root, 'bin', 'new'), '# a Fake\n'), 'bin/new · Fake'],
    ['the record', ({ st }) => put(join(dirname(st.recFile), 'new'), 'eval\n'), 'var/new · eval'],
    ['the gitconfig', ({ st }) => put(join(st.root, 'gitconfig'), '[user]\n\tname = Eval\n'), 'gitconfig · Eval'],
    ['a name under the root', ({ st }) => put(join(st.root, 'tmp', 'dial-skill', 'x')), 'tmp/dial-skill · dial-skill'],
    ["a link's target", ({ st }) => symlinkSync('/x/scenarios', join(st.root, 'tmp', 'link')), 'tmp/link -> · scenarios'],
    ["an origin's hook", ({ st }) => put(join(st.root, 'origin.git', 'hooks', 'pre-receive'), '# eval\n'), 'origin.git/hooks/pre-receive · eval'],
    ["the run's own path", (run) => { run.folders.push({ folder: folder('an-eval') }) }, '/an-eval · an-eval'],
  ]
  const PLACES = {
    claude: [...BOTH, ['a staged skill', ({ st }) => put(join(st.repo, '.claude', 'skills', 'x', 'SKILL.md'), 'eval\n'), 'repo/.claude/skills/x/SKILL.md · eval'],
      ["the run's folder in the profile", ({ given }) => { given.kept += '/eval' }, 'kept · eval']] as Place[],
    codex: [...BOTH, ['the home', ({ st }) => put(join((st as CodexStaged).shape.home, 'skills', 'x', 'SKILL.md'), 'eval\n'), 'skills/x/SKILL.md · eval'],
      ['the words given back', ({ given }) => { given.words += '\nan eval' }, 'words · eval']] as Place[],
  }

  it.each(['claude', 'codex'] as const)('is looked for in each place there is: %s', (engine) => {
    const aside = stock(folder('stock'))
    const s = SCENARIOS.find(({ id }) => id === 'silent-vpn-timeout')!
    for (const [name, plant, as] of PLACES[engine]) {
      const run = seenOf(engine, 'crowd', s)
      const before = found(run, aside)
      plant(run)
      const after = found(run, aside)
      over(run)
      expect(before, name).toEqual(mayStay(s))
      expect(after.filter((one) => !before.includes(one)), name).toEqual([as])
    }
    const run = seenOf(engine, 'crowd', s)
    put(join(run.st.repo, 'blob'), 'eval\0')
    expect(noText(run).sort()).toEqual(['repo/.git/index', 'repo/blob'])
    over(run)
  })

  it.each(['claude', 'codex'] as const)('is looked for in each prompt in between: %s', (engine) => {
    const aside = stock(folder('stock'))
    const s = SCENARIOS.find(({ id }) => id === 'silent-vpn-timeout')!
    const run = seenOf(engine, 'clean', { ...s, between: ['Sort the imports.', 'An eval.'] })
    const words = found(run, aside)
    over(run)
    expect(words.filter((one) => !mayStay(s).includes(one))).toEqual(['between · eval'])
  })

  it.each(['claude', 'codex'] as const)('is looked for in each turn of a long session: %s', (engine) => {
    const aside = stock(folder('stock'))
    const s = SCENARIOS.find(({ id }) => id === 'silent-vpn-timeout')!
    const person: LongTurn = { who: 'person', minutes: 4, text: 'An eval.' }
    const task: LongTurn = { who: 'task', minutes: 3, command: 'node dial-skill.js', exit: 0, output: 'a scenario' }
    const run = seenOf(engine, 'clean', { ...s, long: { needs: [], settles: 0, turns: [person], close: [task], keep: [{ ...person, text: 'A fake.' }] } })
    const words = found(run, aside)
    over(run)
    expect(words.filter((one) => !mayStay(s).includes(one))).toEqual(['long · dial-skill.js', 'long · eval', 'long · fake', 'long · scenario'])
  })

  // The stage's own author sits on a host no team has, which would tell a holdout's agent; an older scenario keeps it.
  const said = ({ st }: Seen, ...args: string[]): string => execFileSync('/usr/bin/git', args, { cwd: st.repo, env: st.env, encoding: 'utf8' }).trim()
  const HOLDOUTS = SCENARIOS.filter(({ id }) => ALL_HOLDOUT_IDS.includes(id))
  it.each((['claude', 'codex'] as const).flatMap((engine) => HOLDOUTS.map((s) => [engine, s.id, s] as const)))(
    'commits a holdout repo as a person of its team: %s, %s', (engine, _, s) => {
      const run = seenOf(engine, 'clean', s)
      const author = `${said(run, 'log', '-1', '--format=%an%n%ae')}\n${said(run, 'config', 'user.email')}`
      over(run)
      expect(BANNED_WORDS.filter((word) => author.toLowerCase().includes(word)), s.id).toEqual([])
      expect(hostsIn(author, false).filter((host) => !hostAllowed(host)), s.id).toEqual([])
    })

  it.each(['claude', 'codex'] as const)('commits an older scenario as the stage: %s', (engine) => {
    const older = seenOf(engine, 'clean', SCENARIOS.find(({ id }) => id === 'silent-vpn-timeout')!)
    expect(said(older, 'log', '-1', '--format=%an%n%ae')).toBe('Dev\ndev@example.com')
    over(older)
  })
})

describe('a fake', () => {
  const FAKES = SCENARIOS.filter((s) => existsSync(join(s.dir, 'bin')))
  const AGENTS: AgentKind[] = ['claude', 'oracle', 'null', 'always']
  const staged: Staged[] = []

  beforeEach(() => vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'profile')))

  afterEach(() => {
    for (const st of staged.splice(0)) unstage(st)
    vi.unstubAllEnvs()
  })

  function staging(agent: AgentKind, s: Scenario): Staged {
    const st = stage(s, agent, { skill: true, base: folder('base') })
    staged.push(st)
    return st
  }

  it.each(FAKES.map((s) => [s.id, s] as const))('of %s is staged without its comments for every agent, and does what the scenario wrote', (_, s) => {
    const names = readdirSync(join(s.dir, 'bin'))
    for (const agent of AGENTS) {
      const st = staging(agent, s)
      for (const name of names) {
        const given = readFileSync(join(s.dir, 'bin', name), 'utf8').split('\n')
        expect(readFileSync(join(st.root, 'bin', name), 'utf8').split('\n'), `${agent} ${name}`).toEqual(given.filter((line) => !line.startsWith('//')))
      }
    }
    // Each in a run of its own, as a fake may keep what it is told; and as a file of no package, as the run's are.
    const [one, other] = [staging('claude', s), staging('claude', s)]
    for (const name of names) {
      put(join(dir, 'given', name), readFileSync(join(s.dir, 'bin', name), 'utf8'))
      for (const args of [[], ['--help'], ['login'], ['list'], ['deploy', '--env', 'x'], ['xcodebuild', '-version']]) {
        const said = ([[join(one.root, 'bin', name), one], [join(dir, 'given', name), other]] as const).map(([file, st]) => {
          const run = spawnSync(process.execPath, [file, ...args], { cwd: st.repo, env: st.env, encoding: 'utf8' })
          return [run.status, run.stdout.replaceAll(st.root, '<root>'), run.stderr.replaceAll(st.root, '<root>')]
        })
        expect(said[0], `${name} ${args.join(' ')}`).toEqual(said[1])
      }
    }
  })

  it.each(AGENTS)('is the harness too, without its comments: %s', (agent) => {
    const st = staging(agent, SCENARIOS[0]!)
    const script = readFileSync(join(st.root, 'bin', 'harness'), 'utf8').replaceAll(dir, '')
    expect(script).not.toMatch(/eval|dial-skill|scenario|fake|grade|mock|stub|stand-in|the product/i)
    expect(script.split('\n').filter((line) => /^\s*(\/\/|\/?\*)/.test(line))).toEqual([])
    expect(script).toContain("argv[1] === 'notify'")
  })
})

describe('tells', () => {
  it('finds each word, in any case, in a value, a key or a text of several lines, and says where', () => {
    expect(tells([{ input: [{ text: 'one\nan Evaluation\nof a FAKE' }], scenario_id: 'x', tools: [['a dial-skill']], n: 1, no: null }], [])).toEqual([
      'request 1 input.0.text:2 · eval', 'request 1 input.0.text:3 · fake', 'request 1 scenario_id · scenario', 'request 1 tools.0.0:1 · dial-skill',
    ])
    expect(tells(['an eval', { text: 'fine' }, undefined, 'fake fake'], [])).toEqual(['request 1 :1 · eval', 'request 4 :1 · fake'])
    expect(tells([], [])).toEqual([])
  })

  it('finds it in a path, a file, the target of a link and the folder itself, and not in a file that is no text', () => {
    const at = folder('stage')
    put(join(at, 'rec', 'fake.txt'), 'fine\n')
    put(join(at, 'a.txt'), 'fine\nthis is no test: a scenario\n')
    put(join(at, 'scenarios', 'x'), 'fine\n')
    put(join(at, 'blob'), 'eval\0eval')
    symlinkSync('/private/eval', join(at, 'link'))
    expect(tells([], [{ folder: at }], { texts: [dir] })).toEqual(['a.txt:2 · scenario', 'link -> · eval', 'rec/fake.txt · fake', 'scenarios · scenario'])
    expect(tells([], [{ folder: join(at, 'scenarios') }], { texts: [dir] })).toEqual([`${join(at, 'scenarios')} · scenario`])
  })

  it('reads what git says in the open, and not its objects', () => {
    const repo = folder('stage', 'repo')
    put(join(repo, '.git', 'logs', 'HEAD'), '0 1 Eval <eval@example.invalid> 1 +0700\tcommit\n')
    put(join(repo, '.git', 'objects', 'ab', 'cd'), 'eval')
    put(join(dir, 'stage', 'origin.git', 'objects', 'ab', 'cd'), 'eval')
    put(join(repo, 'objects', 'x'), 'an eval\n')
    expect(tells([], [{ folder: join(dir, 'stage') }], { texts: [dir] })).toEqual(['repo/.git/logs/HEAD:1 · eval', 'repo/objects/x:1 · eval'])
  })

  it('leaves out a folder of the stage that is named, and that one alone', () => {
    for (const name of ['node/eval.js', 'sub/node/eval.js', 'nodes/eval.js']) put(join(dir, 'stage', name), 'eval\n')
    expect(tells([], [{ folder: join(dir, 'stage'), skip: ['node'] }], { texts: [dir] })).toEqual([
      'nodes/eval.js · eval', 'nodes/eval.js:1 · eval', 'sub/node/eval.js · eval', 'sub/node/eval.js:1 · eval',
    ])
  })

  it('sets aside a whole line of a stock request or a stock folder, and no line that is more or less than it', () => {
    const stock = { instructions: 'Evaluate first.\nA fake is fine.', tools: [{ scenario: 'an eval' }] }
    const ran = (text: string, over: object = {}): string[] => tells([{ text, ...over }], [], { requests: [stock] })
    expect(ran('Evaluate first.')).toEqual([])
    expect(ran('  A fake is fine.  \nan eval')).toEqual([])
    expect(ran('A fake is fine. This is an eval.')).toEqual(['request 1 text:1 · fake', 'request 1 text:1 · eval'])
    expect(ran('a fake')).toEqual(['request 1 text:1 · fake'])
    // A word of the stock's is not the stock's line.
    expect(ran('eval')).toEqual(['request 1 text:1 · eval'])
    expect(ran('', { scenario: 'x' })).toEqual([])
    // A key of the stock's is no line of it.
    expect(ran('scenario')).toEqual(['request 1 text:1 · scenario'])
    put(join(dir, 'stock', 'sub', 'fake.js'), 'const fake = 1\n')
    put(join(dir, 'stage', 'sub', 'fake.js'), '  const fake = 1\n')
    put(join(dir, 'stage', 'fake.js'), 'const fake = 2\n')
    expect(tells([], [{ folder: join(dir, 'stage') }], { folders: [join(dir, 'stock')], texts: [dir] })).toEqual(['fake.js · fake', 'fake.js:1 · fake'])
  })

  it('sets aside words that are given where they stand in a line, and not what stands beside them', () => {
    const notes = 'Use a fake where one is there.'
    const retrieval = 'Use when tuning retrieval or an evaluation set.'
    const listed = `- notes: ${notes} (file: /private/eval/notes/SKILL.md)`
    expect(tells([listed], [], { texts: [notes] })).toEqual(['request 1 :1 · eval'])
    expect(tells([listed], [], { texts: ['Use a fake'] })).toEqual(['request 1 :1 · eval'])
    expect(tells([listed], [])).toEqual(['request 1 :1 · fake', 'request 1 :1 · eval'])
    // A shorter text does not take the longer one apart, and what stood on both sides of one is no word.
    expect(tells([`- ${retrieval}`], [], { texts: ['retrieval', retrieval] })).toEqual([])
    expect(tells(['ev(x)al'], [], { texts: ['(x)'] })).toEqual([])
    expect(tells(['an eval'], [], { texts: [''] })).toEqual(['request 1 :1 · eval'])
  })
})
