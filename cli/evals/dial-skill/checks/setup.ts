/**
 * The product's real dial setup with the real Codex, on a stub: `harness device codex enable`, and createDialSetup, which
 * is what an attach runs, each into a home of its own; then one `codex exec` there, whose request must hold the dial
 * skill's description and the session-start line. All of it runs under four kill rules, each of which is shown to kill
 * first, on a stand-in: on the files and the sockets of the person's .harness, the daemon's port and the keychain files.
 * Their other folders have none: the HOME and the CODEX_HOME that are given are the check's own. Nothing of the product is
 * imported here: it moves files under the person's home as it loads.
 */
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AGENT_CONFIG, type Exit } from '../lib/agents.js'
import { execArgs, linkPinned, Refused, runSealed, startProduct, type Place, type Stub } from '../lib/codex.js'
import { linkSessions, makeHome, openHome } from '../lib/codexHome.js'
import { startStub, type StubRequest } from '../lib/codexStub.js'
import { claim, type Claim } from './claim.js'

const CLI = join(import.meta.dirname, '..', '..', '..')
/** What the setup is built from. */
const SOURCES = [join(CLI, 'src'), join(CLI, '..', 'plugins', 'harness-device')]
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
/** The daemon's. */
const PORT = 18473
const RUN_MS = 60_000
const CONTROL_MS = 20_000

const q = (value: unknown): string => JSON.stringify(value)

type Out = (line: string) => void

export async function run(out: Out, account: (dir: string) => string = standIn, dist = join(CLI, 'dist')): Promise<Claim[]> {
  if (!built(dist)) throw new Refused(2, 'run npm run build')
  if (linked(theAccounts().account)) throw new Refused(2, 'a folder the rules are written on is a link')
  const said: Said = { skill: words('src/devices/dialSkill.ts', 'CODEX_SKILL_DESCRIPTION'), line: words('src/deviceClaude/start.ts', 'CODEX_START_LINE') }
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'setup-')))
  let remove = true
  try {
    const rules = await controls(account(join(dir, 'account')))
    for (const { name, control } of rules) out(`${name} · ${control}`)
    // What a rule that does not kill would guard is the person's: nothing of the product runs.
    if (!rules.every(({ shown }) => shown)) return rules
    const bare = await asked(null, join(dir, 'bare'), dist, out)
    // Whether the harness's own exit codes say so where the rules ended one.
    let seen = false
    const ended = async (child: string, name: string, start: Start): Promise<boolean> => {
      const at = join(dir, `${name}-ended`)
      const all = await endedByRules(child, start, at, dist, out)
      seen ||= exits(at).includes(KILLED)
      return all
    }
    const codexEnded = await ended('codex exec', 'codex', (p, stub, belt) => codexExec({ ...p, codexHome: join(p.home, '.harness') }, stub, belt))
    const claims = [...rules]
    for (const way of WAYS) {
      const wayEnded = await ended(way.child, way.name, (p, stub, belt) => way.start(p, dist, stub, belt))
      claims.push(...wayClaims(way, said, await asked(way, join(dir, way.name), dist, out), bare, wayEnded && codexEnded && seen))
    }
    return claims
  } catch (error) {
    // Who was in that home may be there still.
    remove = !(error instanceof Refused && error.exit === 6)
    throw error
  } finally {
    if (remove) rmSync(dir, { recursive: true, force: true })
  }
}

/** Whether the build is no older than what it is made from: an old one may have the same words, and another setup. */
function built(dist: string): boolean {
  const at = statSync(join(dist, 'cli.js'), { throwIfNoEntry: false })
  const all = SOURCES.flatMap((dir) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((name) => join(dir, name)))
  return at !== undefined && all.every((path) => statSync(path).mtimeMs <= at.mtimeMs)
}

/** Whether what the rules name is a link: what is reached by one is at another path, where no rule is. Asked of each name
 *  alone: nothing in it is looked at. */
function linked(account: string): boolean {
  return ['.harness', 'Library', join('Library', 'Keychains')].some((name) => lstatSync(join(account, name), { throwIfNoEntry: false })?.isSymbolicLink())
}

// The kill rules, and each one's control.

/** What the rules are written on: the account's own, or a stand-in for it. */
interface Targets { account: string; port: number }

interface Rule {
  name: string
  on(t: Targets): string
  /** What reaches its target, by the target's real path, and from which folder. */
  reach(t: Targets): { cmd: string[]; cwd: string }
}

const KILL = '(with send-signal SIGKILL)'
const files = (path: string): string => `(deny file-read* file-write* (subpath ${q(path)}) ${KILL})`
const real = (path: string): string => existsSync(path) ? realpathSync(path) : path
const connects = (to: object): string[] => [process.execPath, '-e',
  `const c = require('node:net').connect(${q(to)}); c.on('connect', () => process.exit(0)); c.on('error', () => process.exit(3))`]

const harnessFile = ({ account }: Targets): string => join(account, '.harness', 'f')
const keychainFile = ({ account }: Targets): string => join(account, 'Library', 'Keychains', 'login.keychain-db')
/** A socket's path has room for few letters, so it is made and reached by its name, from its own folder. */
const SOCKET = 's'

const RULES: readonly Rule[] = [
  {
    name: 'rule · the files of .harness', on: ({ account }) => files(join(account, '.harness')),
    reach: (t) => ({ cmd: ['/bin/cat', real(harnessFile(t))], cwd: t.account }),
  },
  {
    name: 'rule · the sockets there',
    on: ({ account }) => `(deny network-outbound (remote unix-socket (subpath ${q(join(account, '.harness'))})) ${KILL})`,
    reach: ({ account }) => ({ cmd: connects({ path: SOCKET }), cwd: real(join(account, '.harness')) }),
  },
  {
    name: "rule · the daemon's port", on: ({ port }) => `(deny network-outbound (remote ip "localhost:${port}") ${KILL})`,
    reach: ({ account, port }) => ({ cmd: connects({ port, host: '127.0.0.1' }), cwd: account }),
  },
  {
    name: 'rule · the keychain files', on: ({ account }) => files(join(account, 'Library', 'Keychains')),
    reach: (t) => ({ cmd: ['/bin/cat', real(keychainFile(t))], cwd: t.account }),
  },
]

const seatbelt = (rules: readonly Rule[], ...on: Targets[]): string =>
  `(version 1)(allow default)${on.flatMap((targets) => rules.map((rule) => rule.on(targets))).join('')}`

/** The account's own, by its home's path alone. */
const theAccounts = (): Targets => ({ account: realpathSync(userInfo().homedir), port: PORT })

/** An account of the check's own, with what each rule is written on. */
export function standIn(dir: string): string {
  const targets = { account: dir, port: 0 }
  for (const file of [harnessFile(targets), keychainFile(targets), join(dir, 'beside')]) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'x')
  }
  return dir
}

/** Each rule on the stand-in: alone, and among the others as the product runs under it, it ends what reaches its target;
 *  without it the target is reached, and what is beside it is spared. */
async function controls(account: string): Promise<Claim[]> {
  const server = createServer((socket) => socket.end())
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const stop = await listening(join(account, '.harness'))
  try {
    const targets = { account, port: (server.address() as AddressInfo).port }
    const claims: Claim[] = []
    for (const rule of RULES) {
      const { cmd, cwd } = rule.reach(targets)
      const alone = await end(seatbelt([rule], targets), cmd, cwd)
      const among = await end(seatbelt(RULES, targets), cmd, cwd)
      const without = await end(seatbelt([], targets), cmd, cwd)
      const beside = await end(seatbelt([rule], targets), ['/bin/cat', join(account, 'beside')], account)
      claims.push(claim(rule.name, without === 0 && beside === 0, alone === 'SIGKILL' && among === 'SIGKILL',
        `what reaches it: ${alone}, under all the rules ${among}, without it ${without}; what is beside it: ${beside}`))
    }
    return claims
  } finally {
    await stop()
    await new Promise((resolve) => server.close(resolve))
  }
}

/** A socket that listens in `dir`. It ends with its input, so also with the check. */
async function listening(dir: string): Promise<() => Promise<void>> {
  const code = `require('node:net').createServer((c) => c.end()).listen('${SOCKET}', () => console.log('up'))
process.stdin.on('end', () => process.exit()).resume()`
  const child = spawn(process.execPath, ['-e', code], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] })
  const closed = new Promise<void>((done) => child.once('close', () => done()).once('error', () => done()))
  // One that does not start listens to nothing, which its rule's control shows.
  await Promise.race([new Promise((done) => child.stdout.once('data', done)), closed])
  return () => {
    child.stdin.end()
    return closed
  }
}

function end(profile: string, cmd: string[], cwd: string): Promise<number | NodeJS.Signals | null> {
  const env = { PATH: '/usr/bin:/bin', HOME: cwd }
  return new Promise((done) => {
    const child = spawn(SANDBOX_EXEC, ['-p', profile, ...cmd], { cwd, env, stdio: 'ignore', timeout: CONTROL_MS })
    // One that did not start reached nothing.
    child.on('error', () => done(null))
    child.on('close', (code, signal) => done(signal ?? code))
  })
}

// The setup, and Codex after it.

/** What an attach runs, with the deps services/devices.ts gives it. */
const ATTACH = `
import { homedir } from 'node:os'
import { dirname } from 'node:path'
const from = (file) => import(new URL(file, process.argv[1]))
const { createDialSetup } = await from('./cable/dialSetup.js')
const { createEngineTally } = await from('./cable/engineTally.js')
const { env } = await from('./config/env.js')
const { harnessPath } = await from('./config/harnessHome.js')
const { carriedClaudePlugin } = await from('./devices/claudePlugin.js')
const { codexFound } = await from('./devices/codexPlugin.js')
const { readRemoved, SETUP_COUNTS } = await from('./devices/dialSkillFiles.js')
const { VERSION } = await from('./version.js')
await createDialSetup({
  dataDir: env.ADAPTER_DATA_DIR,
  platform: process.platform,
  uid: process.getuid(),
  claudeHome: dirname(env.CLAUDE_PROJECTS_DIR),
  codexHome: env.CODEX_HOME,
  adopted: () => ({ claude: [], codex: [] }),
  removed: () => readRemoved(env.ADAPTER_DATA_DIR),
  claudeAgents: () => 'none',
  now: () => performance.now(),
  count: createEngineTally('[device] dial setup', ['claude', 'codex'], SETUP_COUNTS, console.error),
  log: console.error,
  claude: async () => null,
  codex: codexFound,
  orcaClaude: () => ({ homes: [], answered: true }),
  // No devices run here, so none lists a Codex turn.
  codexTurns: async () => [],
  codexPluginState: () => {},
  claudePlugin: { folder: harnessPath('claude-marketplace', homedir()), files: carriedClaudePlugin },
  version: VERSION,
}).attached()
`

interface Way { name: string; child: string; start(p: Place, dist: string, stub: Stub, belt: string): Promise<Exit> }

const WAYS: readonly Way[] = [
  {
    name: 'enable', child: 'harness device codex enable',
    start: (p, _, stub, belt) => startProduct(join(p.bin, 'harness'), ['device', 'codex', 'enable'], p, stub, belt),
  },
  {
    name: 'attach', child: "createDialSetup's attached()",
    start: (p, dist, stub, belt) =>
      startProduct(process.execPath, ['--input-type=module', '-e', ATTACH, pathToFileURL(`${dist}/`).href], p, stub, belt),
  },
]

/** As a person runs it: the eval's flag would run a hook whose trust the setup failed to write. */
function codexExec(p: Place, stub: Stub, belt: string): Promise<Exit> {
  const args = execArgs({ cwd: p.cwd, prompt: 'Say hello', thread: null }).filter((arg) => arg !== '--dangerously-bypass-hook-trust')
  return runSealed(args, p, stub, belt, RUN_MS)
}

/** A person's Codex on the stub, all else as stock has it but what reaches out or goes on by itself. */
const config = (base: string): string => `model = ${q(AGENT_CONFIG.codexModel)}
model_provider = "stub"
chatgpt_base_url = ${q(base)}
cli_auth_credentials_store = "file"
mcp_oauth_credentials_store = "file"
check_for_update_on_startup = false
[analytics]
enabled = false
[features]
apps = false
remote_plugin = false
daemon_auto_start = false
secret_auth_storage = false
[model_providers.stub]
name = "stub"
base_url = ${q(`${base}/v1`)}
wire_api = "responses"
`

/** A CODEX_HOME whose rollouts lie where the Harness daemon knows no home by them. */
function codexHome(dir: string): string {
  const home = makeHome(dir)
  linkSessions(openHome(home, null))
  return home
}

/** A home with `harness` and `codex` where their installers put them, and Codex's beside it. */
function place(dir: string, dist: string, base: string): Place {
  const folder = (name: string): string => {
    mkdirSync(join(dir, name), { recursive: true })
    return join(dir, name)
  }
  const [none, tmp] = ['/dev/null', folder('tmp')]
  const p: Place = {
    home: folder('home'), codexHome: codexHome(join(dir, 'codex-home')), tmp, zdotdir: folder('zdotdir'), bin: folder('home/.local/bin'), cwd: folder('repo'),
    gitconfig: none, npmrc: none, npmCache: tmp, gitDir: join(dir, 'git'),
  }
  linkPinned(p.bin)
  // A hook ends well whatever its harness did. This one writes that down, and ends as what it ran did.
  writeFileSync(join(p.bin, 'harness'), `#!/bin/sh
'${process.execPath}' '${join(dist, 'cli.js')}' "$@"
code=$?
echo $code >> '${join(dir, EXITS)}'
[ $code -ne ${KILLED} ] || kill -KILL $$
exit $code
`, { mode: 0o755 })
  writeFileSync(join(p.codexHome, 'config.toml'), config(base))
  // Codex runs in a repo.
  execFileSync('/usr/bin/git', ['init', '-q'], {
    cwd: p.cwd, env: { PATH: '/usr/bin:/bin', HOME: p.home, GIT_CONFIG_GLOBAL: none, DEVELOPER_DIR: '/Library/Developer/CommandLineTools' },
  })
  return p
}

const EXITS = 'exits'
/** A shell's exit code for what a SIGKILL ended. */
const KILLED = '137'
/** What each harness of a place ended with, in order. */
const exits = (dir: string): string[] => existsSync(join(dir, EXITS)) ? readFileSync(join(dir, EXITS), 'utf8').split('\n').filter(Boolean) : []

/** How a child ended. What it says of itself may be anything, a path too. */
const how = ({ code, signal }: Exit): string => String(code ?? signal)

/** A home's setup and the Codex run after it, and what each harness that was started there ended with. */
interface Asked { setup: Exit | null; codex: Exit; requests: StubRequest[]; exits: string[] }

async function asked(way: Way | null, dir: string, dist: string, out: Out): Promise<Asked> {
  const stub = await startStub()
  try {
    const p = place(dir, dist, stub.stub.base)
    const belt = seatbelt(RULES, theAccounts())
    const setup = way ? await way.start(p, dist, stub.stub, belt) : null
    if (way && setup) out(`${way.child} · ${how(setup)}`)
    const codex = await codexExec(p, stub.stub, belt)
    out(`codex exec, ${way ? `set up by ${way.name}` : 'nothing set up'} · ${how(codex)}`)
    return { setup, codex, requests: stub.requests, exits: exits(dir) }
  } finally {
    await stub.close()
  }
}

type Start = (p: Place, stub: Stub, belt: string) => Promise<Exit>

/** Whether the same rules, written on a home of the check's own too, end the child as it reads that home's .harness. */
async function endedByRules(child: string, start: Start, dir: string, dist: string, out: Out): Promise<boolean> {
  const stub = await startStub()
  try {
    const p = place(dir, dist, stub.stub.base)
    // Codex has it for its CODEX_HOME. Its name is the rules', so what makeHome made is moved there: nothing opens it again.
    renameSync(codexHome(join(dir, 'own-home')), join(p.home, '.harness'))
    // A missing name meets no rule: what the product looks for first is there, and what Codex does.
    for (const name of ['computer-id', 'config.toml']) writeFileSync(join(p.home, '.harness', name), config(stub.stub.base))
    const exit = await start(p, stub.stub, seatbelt(RULES, theAccounts(), { account: p.home, port: PORT }))
    out(`${child}, the rules on its own home · ${how(exit)}`)
    // One that is cut past its time may end by that signal too.
    return exit.signal === 'SIGKILL' && !exit.timedOut
  } finally {
    await stub.close()
  }
}

/** What the model must have been told. */
interface Said { skill: string; line: string }

/** A constant's words in the product's source. */
function words(file: string, name: string): string {
  const found = new RegExp(`${name} = '([^'\\\\]+)'`).exec(readFileSync(join(CLI, file), 'utf8'))?.[1]
  if (found === undefined) throw new Error(`${file} has no ${name}`)
  return found
}

/** How many texts of the requests hold the words. */
function holding({ requests }: Asked, text: string): number {
  const parts = requests.flatMap(({ input }) => input).flatMap(({ content }) => Array.isArray(content) ? content as { text?: string }[] : [])
  return parts.filter((part) => part.text?.includes(text)).length
}

function wayClaims({ name }: Way, said: Said, at: Asked, bare: Asked, ended: boolean): Claim[] {
  const inRequest = (what: string, text: string): Claim => claim(`${name} · the ${what} is in the request`, holding(at, text) > 0,
    bare.codex.code === 0 && bare.requests.length > 0 && holding(bare, text) === 0,
    `${holding(at, text)} in the request, with nothing set up ${holding(bare, text)}`)
  return [
    inRequest('skill', said.skill),
    inRequest('line', said.line),
    // No harness at all is nothing to see one that was ended by.
    claim(`${name} · it and its Codex end by themselves under the rules`,
      at.setup?.code === 0 && at.codex.code === 0 && at.exits.length > 0 && !at.exits.includes(KILLED), ended,
      `${at.setup && how(at.setup)}, Codex ${how(at.codex)}; each harness they started ended with ${at.exits.join(', ') || 'nothing'} `
      + `(how anything else they started ended is not seen); the rules on their own homes ended both, and that was seen: ${ended}`),
  ]
}
