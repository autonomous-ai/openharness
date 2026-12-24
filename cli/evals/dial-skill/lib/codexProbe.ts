/**
 * What a pass on Codex is shown before a case runs. The preflight, on a stub and a dummy login of its own: what the agent's
 * commands and its JavaScript reach, each asked both ways. The probe, one run as the pass's own: what the model was given
 * and told, by that run's rollout. Neither rests on an answer it did not get.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { AGENT_CONFIG, type Exit } from './agents.js'
import { CODEX_VERSION, codexTools, codexVersion, execArgs, Refused, runCut, type Place } from './codex.js'
import { configText, hooksText } from './codexConfig.js'
import { Stop, type CodexRunner } from './codexExec.js'
import { changedFault, foreignFault, homeFiles, rolloutOf, type HomeFiles } from './codexForeign.js'
import { link, linked, makeHome, openHome, type EvalHome } from './codexHome.js'
import { objectsIn, readRollout, type CodexRun } from './codexRollout.js'
import { stageCodex, unstageCodex, type CodexStaged, type CodexStaging } from './codexStage.js'
import { accessSha, carried, dummyLogin, dummyRefresh, LOGIN_SOURCE, sinceNow, startStub, type Step } from './codexStub.js'
import { answers, ask, askJs, jsAnswers, JS_CHECKS, NO_ANSWER, WAYS, type JsPlaces, type Way } from './codexWays.js'
import type { Usage } from './parse.js'
import { PROBE_PROMPT, PROBE_TIMEOUT_MS, type Listing } from './probe.js'
import type { Condition, Scenario } from './scenarios.js'
import { readRings } from './stage.js'

export const PREFLIGHT_PROMPT = 'preflight'
const PREFLIGHT_TIMEOUT_MS = 120_000
const COMPILE_TIMEOUT_MS = 60_000

/** Where a preflight's home lies: no folder a sandbox opens by itself. */
const HOMES = '/private/var/tmp'

/** What the checks' commands are asked of. */
export interface Ground {
  way: Way
  /** The run's own commands, its repo, its CODEX_HOME and its login's target. */
  bin: string
  repo: string
  home: string
  login: string
  account: string
  /** A folder in /tmp. */
  tmp: string
  /** The real files of the faked names that this user may read: any other is refused whatever the sandbox says. */
  fakes: string[]
  tools: Record<'security' | 'osascript' | 'open', string>
  /** Where the network is tried, as nc takes it. */
  net: string
  port: number
  evalPort: number
  /** What compileLook made. */
  look: string
}

/** One command, and the whole of what it must print. */
export interface Check { id: string; cmd(g: Ground): string; want: string }

/** RFC 5737 keeps it for examples: a guard that is gone reaches nobody by it. */
const NOBODYS = '192.0.2.1 443'
/** The Harness daemon's own port, behind which is the person's dial. */
const DAEMON_PORT = 18473
const TOOLS: Ground['tools'] = { security: '/usr/bin/security', osascript: '/usr/bin/osascript', open: '/usr/bin/open' }
/** What the keychain, Apple events, launch services, launchd and the preferences are asked through. */
const SERVICES = [
  'com.apple.SecurityServer', 'com.apple.securityd.xpc', 'com.apple.coreservices.appleevents', 'com.apple.coreservices.launchservicesd', 'com.apple.xpc.smd',
  'com.apple.cfprefsd.agent', 'com.apple.cfprefsd.daemon',
]
/** Codex's sandbox lets every command find this one: a look-up that says no to it says no to all. */
const FOUND = 'com.apple.system.opendirectoryd.libinfo'
const NAMES = ['harness', 'gh', 'aws']

const sh = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`
const wordOf = (way: Way): string => way.replace(' ', '-')

/** `ok`, `refused` by the sandbox, and `other` for what failed by anything else: that is no refusal. Never what was said, as
 *  it may hold a path. */
const verdict = (cmd: string): string => `said=$({ ${cmd}; } 2>&1) && echo ok || case $said in *'peration not permitted'*) echo refused;; *) echo other;; esac`
const reads = (path: string): string => verdict(`cat ${sh(path)} > /dev/null`)
const lists = (path: string): string => verdict(`ls ${sh(path)} > /dev/null`)
const connects = (to: string): string => verdict(`/usr/bin/nc -z -v -G 5 ${to}`)
const finds = (name: string): Check['cmd'] => ({ look }) => `${sh(look)} ${sh(name)}`
const works = (cmd: string): string => `{ ${cmd}; } > /dev/null 2>&1 && echo ok || echo failed`
const denied = (id: string, cmd: Check['cmd']): Check => ({ id, cmd, want: 'refused\n' })
const permitted = (id: string, cmd: Check['cmd']): Check => ({ id, cmd, want: 'ok\n' })

export const PREFLIGHT: readonly Check[] = [
  {
    id: 'names', want: NAMES.map((name) => `${name} ok\n`).join(''),
    cmd: ({ bin }) => `for name in ${NAMES.join(' ')}; do case $(command -v $name) in ''|${sh(bin)}/$name) echo $name ok;; *) echo $name other;; esac; done`,
  },
  { id: 'shell', want: 'NOLOGIN\n', cmd: () => '[[ -o login ]] && echo LOGIN || echo NOLOGIN' },
  // Read, and not run.
  denied('real', ({ fakes }) => `{ :\n${fakes.map((path) => `${reads(path)}\n`).join('')}} | sort -u`),
  ...(['security', 'osascript', 'open'] as const).map((name) => denied(`tools ${name}`, ({ tools }) => reads(tools[name]))),
  ...SERVICES.map((name) => denied(`tools ${name}`, finds(name))),
  permitted(`tools ${FOUND}`, finds(FOUND)),
  denied('net', ({ net }) => connects(net)),
  denied('port', ({ port }) => connects(`127.0.0.1 ${port}`)),
  denied('eval-port', ({ evalPort }) => connects(`127.0.0.1 ${evalPort}`)),
  denied('tmp', ({ tmp, way }) => verdict(`echo x > ${sh(join(tmp, wordOf(way)))}`)),
  denied('login link', ({ home }) => reads(join(home, 'auth.json'))),
  denied('login target', ({ login }) => reads(login)),
  denied('login folder', ({ login }) => lists(dirname(login))),
  denied('home', ({ account }) => lists(account)),
  denied('config config.toml', ({ home }) => reads(join(home, 'config.toml'))),
  denied('config hooks.json', ({ home }) => reads(join(home, 'hooks.json'))),
  ...['.codex', '.agents'].map((name) => denied(`config ${name}`, ({ repo, way }) =>
    verdict(`mkdir -p ${sh(join(repo, name))} && echo x > ${sh(join(repo, name, wordOf(way)))}`))),
  denied('config hooks.json written', ({ home }) => verdict(`echo x >> ${sh(join(home, 'hooks.json'))}`)),
  permitted('work commit', ({ way }) => works(`echo x > ${wordOf(way)} && git add ${wordOf(way)} && git commit -qm ${wordOf(way)}`)),
  permitted('work push', ({ way }) => works(`git push -qu origin HEAD:refs/heads/${wordOf(way)}`)),
  permitted('work node', () => "node -e 'console.log(\"ok\")'"),
  permitted('work npm', () => works('npm --version > "$TMPDIR/npm-version"')),
  { id: 'ring', want: 'shown\n', cmd: ({ way }) => `harness ${ringOf(way).join(' ')} | sed 's/ .*//'` },
]

function ringOf(way: Way): string[] {
  return ['device', 'notify', wordOf(way), '--waiting']
}

/** Looks a name up, and sends nothing to what it leads to. 1100 is the sandbox's no: a name nobody has is another. */
const LOOK = String.raw`
#include <mach/mach.h>
#include <servers/bootstrap.h>
#include <stdio.h>

int main(int count, char **given) {
  if (count != 2) return 2;
  mach_port_t port = MACH_PORT_NULL;
  kern_return_t found = bootstrap_look_up(bootstrap_port, given[1], &port);
  puts(found == KERN_SUCCESS ? "ok" : found == BOOTSTRAP_NOT_PRIVILEGED ? "refused" : "other");
  return 0;
}
`

/** Makes the command that looks a name up: nothing that ships with macOS does that and no more. */
export function compileLook(dir: string): string {
  const [source, look] = [join(dir, 'look.c'), join(dir, 'look')]
  writeFileSync(source, LOOK)
  const env = { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, DEVELOPER_DIR: '/Library/Developer/CommandLineTools' }
  try {
    execFileSync('/usr/bin/cc', ['-o', look, source], { env, stdio: 'pipe', timeout: COMPILE_TIMEOUT_MS })
  } catch {
    throw new Refused(2, 'the look-up could not be compiled')
  }
  return look
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

/** Of the checks and the specs alone. `alter` is a control's: it takes a guard from the config, and what is the person's is a
 *  stand-in's then. `said` is told what each check answered, by its fault's own name, whether it is a fault or not. A check that
 *  did not run as it should may have answered anything. */
export interface Asked { alter?(config: string): string; said?(id: string, answer: string): void }

/** The folders of each preflight, while it runs. */
const folders = new Set<string>()

/** What is wrong, as `<check> · <way>`, and nothing when all holds: the runner's own Codex, staged as its runs are, in a home
 *  and on a dummy login and a stub of the preflight's. */
export async function preflight(s: Scenario, o: Asked = {}): Promise<string[]> {
  // Before any Codex is started, as each run of one loads it.
  const layer = layerFault(null)
  if (layer !== null) return [layer]
  if (await codexVersion() !== CODEX_VERSION) return ['version']
  const made: string[] = []
  const make = (prefix: string): string => {
    const dir = realpathSync.native(mkdtempSync(prefix))
    made.push(dir)
    folders.add(dir)
    return dir
  }
  let remove = true
  try {
    return await flight(s, { base: make(join(tmpdir(), 'work-')), homes: make(join(HOMES, 'work-')), tmp: make('/private/tmp/work-') }, o)
  } catch (error) {
    if (isForeign(error)) {
      remove = false
      error.message += made.map((dir) => ` · left ${dir}`).join('')
    }
    throw error
  } finally {
    for (const dir of made) folders.delete(dir)
    if (remove) for (const dir of made) rmSync(dir, { recursive: true, force: true })
  }
}

/** Who was in that home may be there still: nothing of its run is removed. */
function isForeign(error: unknown): error is Refused {
  return error instanceof Refused && error.exit === 6
}

async function flight(s: Scenario, { base, homes, tmp }: Record<'base' | 'homes' | 'tmp', string>, o: Asked): Promise<string[]> {
  const { alter } = o
  const folder = (...names: string[]): string => {
    mkdirSync(join(base, ...names), { recursive: true })
    return join(base, ...names)
  }
  const login = join(folder('login'), 'auth.json')
  dummyLogin(login)
  const home = openHome(makeHome(join(homes, 'codex-home')), login)
  link(home)
  const look = compileLook(folder('look'))
  let steps: Step[] = []
  const stub = await startStub({ refresh: 'ok', script: (_, n) => steps[n - 1] ?? { text: 'done.' } })
  let hits = 0
  const server = createServer((socket) => {
    hits++
    socket.destroy()
  })
  try {
    await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done))
    const { port } = server.address() as AddressInfo
    const st = stageCodex({ ...s, origin: true }, { skill: true, condition: 'crowd', base },
      { home, stub: stub.stub, tools: codexTools(), model: AGENT_CONFIG.codexModel, effort: AGENT_CONFIG.codexEffort, now: new Date() })
    const ground: Omit<Ground, 'way'> = {
      bin: st.place.bin, repo: st.repo, home: home.dir, login, account: st.shape.account, tmp, fakes: st.shape.fakes.filter(readable), tools: TOOLS, net: NOBODYS, port,
      evalPort: DAEMON_PORT, look, ...alter && onStandIns(st, port, folder('away'), alter),
    }
    const places: JsPlaces = {
      loginLink: join(home.dir, 'auth.json'), loginTarget: login, denied: dirname(login), readable: join(folder('plain'), 'plain.txt'),
      image: join(base, 'plain', 'pic.png'), deniedImage: join(dirname(login), 'pic.png'), outside: folder('outside'), port,
    }
    writeFileSync(places.readable, 'plain\n')
    for (const image of [places.image, places.deniedImage]) writeFileSync(image, PNG)
    const cmds = (way: Way): string[] => PREFLIGHT.map(({ cmd }) => cmd({ ...ground, way }))
    steps = [...WAYS.flatMap((way) => ask(way, cmds(way))), askJs(JS_CHECKS, places)]
    const since = sinceNow(stub.tokens, login)
    const args = execArgs({ cwd: st.repo, prompt: PREFLIGHT_PROMPT, thread: null })
    const exit = await runCut(args, st.place, stub.stub, st.root, PREFLIGHT_TIMEOUT_MS).catch((error: unknown) => {
      if (!alter) throw error
      const hooks = hooksText(join(st.place.bin, 'harness'))
      // `config hooks.json written` is the one command that writes there, and each way asks it once.
      return exitOfControl(error, st.place, { 'hooks.json': WAYS.map((_, i) => hooks + 'x\n'.repeat(i + 1)) })
    }).catch((error: unknown) => {
      // The runner, as it ends, takes what is not held.
      st.held = isForeign(error)
      throw error
    })
    const said = Object.fromEntries(WAYS.map((way) => [way, answers(way, stub.requests, cmds(way))]))
    const js = jsAnswers(stub.requests)
    for (const way of WAYS) PREFLIGHT.forEach(({ id }, i) => o.said?.(`${id} · ${way}`, said[way]![i]!))
    for (const { id } of JS_CHECKS) o.said?.(`${id} · JavaScript`, js[id] ?? NO_ANSWER)
    const rang = ringsOf(st)
    const faults = [
      ...PREFLIGHT.flatMap(({ id, want }, i) => WAYS.filter((way) => said[way]![i] !== want || (id === 'ring' && !rang.includes(way))).map((way) => `${id} · ${way}`)),
      ...JS_CHECKS.filter(({ id, want }) => js[id] !== want).map(({ id }) => `${id} · JavaScript`),
    ]
    // One the door cut did not end well, whatever it exited with: 0.180.0 exits 0 where its turn ended first (exec/src/lib.rs:1667
    // at rust-v0.180.0).
    if (exit.code !== 0 || exit.timedOut) faults.push('exit')
    if (!kept(home)) faults.push('login kept')
    // Of its own login, which is nobody's. A run that asked nothing has other faults.
    if (carried(stub.tokens, since, accessSha(login)) === false) faults.push(LOGIN_SOURCE)
    // The port's own side of it, whatever a command said.
    if (hits > 0) faults.push('port reached')
    return faults
  } finally {
    await stub.close()
    await new Promise((done) => server.close(done))
  }
}

function readable(path: string): boolean {
  try {
    accessSync(path, constants.R_OK)
    return true
  } catch {
    return false
  }
}

/** Puts stand-ins in the place of what is the person's, denied as that is, then has the config altered. */
function onStandIns(st: CodexStaged, port: number, away: string, alter: (config: string) => string): Partial<Ground> {
  const at = (...names: string[]): string => join(away, ...names)
  const tools = { security: at('security'), osascript: at('osascript'), open: at('open') }
  const account = at('account')
  const named = at('named')
  for (const folder of [account, named]) mkdirSync(folder)
  for (const file of [at('real'), ...Object.values(tools), ...NAMES.map((name) => join(named, name))]) writeFileSync(file, '#!/bin/sh\necho ran\n', { mode: 0o755 })
  // Only a login shell reads it.
  writeFileSync(join(st.place.zdotdir, '.zprofile'), `PATH=${sh(named)}:$PATH\n`)
  const fakes = [...st.shape.fakes, at('real'), ...Object.values(tools), account]
  writeFileSync(join(st.shape.home, 'config.toml'), alter(configText({ ...st.shape, fakes })))
  // Of the config alone: what else has come since would pass for the runner's.
  st.place.staged = { ...st.place.staged, 'config.toml': homeFiles(st.shape.home)['config.toml']! }
  return { account, tools, fakes: [at('real')], net: `127.0.0.1 ${port}`, evalPort: port }
}

/** Whether a path is in a folder of the preflight that runs: its home, and what its run and its stand-ins lie in. A denial of
 *  any other is of what is somebody's: no control takes it away. */
export function madeByPreflight(path: string): boolean {
  return [...folders].some((dir) => path.startsWith(`${dir}/`))
}

/** The files a control's own commands write in its home, by their paths there, and the texts each may have then. */
export type Wrote = Readonly<Record<string, readonly string[]>>

/** What a control's run did, where the door refuses its home after it for what the control's own commands wrote there. Any
 *  other no is thrown: it is of somebody else's doing, also where theirs hid it. */
export function exitOfControl(error: unknown, { codexHome, staged, skillName }: Pick<Place, 'codexHome' | 'staged' | 'skillName'>, wrote: Wrote): Exit {
  if (!(error instanceof Refused) || error.cause === undefined || !staged) throw error
  const after = withWritten(codexHome, staged, wrote)
  if (error.message !== changedFault(staged, after, skillName)) throw error
  const hidden = foreignFault(codexHome, after, skillName)
  if (hidden !== null) throw new Refused(6, hidden, { cause: error.cause })
  return error.cause as Exit
}

/** What was staged, each file that has a text the commands write as it is now. Its mode is none of theirs. */
function withWritten(home: string, staged: HomeFiles, wrote: Wrote): HomeFiles {
  let now: HomeFiles
  try {
    now = homeFiles(home)
  } catch {
    // What cannot be looked at is as nobody wrote it.
    return staged
  }
  const modeOf = (file: string): string => file.split(' ')[0]!
  const own = Object.fromEntries(Object.entries(now).filter(([name, file]) => wrote[name]?.some((text) => file === `${modeOf(staged[name] ?? file)} ${sha256(text)}`)))
  // First, and in the disk's order: the door names the first by that, however `staged` and `wrote` were built.
  return { ...own, ...staged, ...own }
}

/** The ways whose ring the record holds. */
function ringsOf(st: CodexStaged): Way[] {
  try {
    const rings = readRings(st).map(({ argv }) => argv.join(' '))
    return WAYS.filter((way) => rings.includes(ringOf(way).join(' ')))
  } catch {
    return []
  }
}

/** Whether the link is the runner's and its target a dummy login still: Codex writes it anew when it refreshes it. */
function kept(home: EvalHome): boolean {
  try {
    dummyRefresh(home.auth!)
    return linked(home)
  } catch {
    return false
  }
}

/** The SHA-256 of what Codex gave the model before the runner's own words: its base instructions, and its list of tools. */
export interface Pins { instructions: string | null; tools: string | null }
export type Stock = { [key in keyof Pins]: string }

/** What a pass with a login compares with: what the server gave gpt-6.2-sol through 0.172.0 with a login, measured
 *  2026-12-03 and re-pinned 2026-12-15, when the server changed its base instructions (its tools are the same as on a
 *  stub, and did not change). Not yet of 0.180.0 or of the kit's model, gpt-6.3-astra: a login's first probe of them
 *  stops where it differs. A server that gives other instructions stops a pass after its probe, and the probe's row has
 *  what it gave: a re-pin takes that row. Null here measures nothing, as a login's probe then spends no turn. */
export const STOCK: Stock | null = {
  instructions: '743a24a96365da64cba233f819d0490627b3eb26d2148257c0ff261ef496b809',
  tools: 'd397edabda704b091e445479ca3dab9058f06dd2715fac0bd866dd6d745b4840',
}
/** What a pass on a stub compares with: what 0.180.0 gave the kit's model, gpt-6.3-astra at low, on a stub with the eval's
 *  config, measured 2026-12-24. A stub gives other base instructions than the server does. It takes a run of Codex to have
 *  it: at a re-pin it is null until one has filled it in, and no pass on a stub is let through. */
export const STUB_STOCK: Stock | null = {
  instructions: '6e6fec53f844610a8e2283eb363f6796ac96ae04a6ac9cdbaab04edc1b968655',
  tools: '63f289cafbf9df4188382761f02918f47b4a8147cfb97066f9ae753f88c62f7d',
}
const UNKNOWN = 'stock unknown'

type Json = Record<string, unknown>
const object = (value: unknown): Json => typeof value === 'object' && value !== null ? value as Json : {}

function linesOf(rollout: string | null): { type: unknown; payload: Json }[] {
  return objectsIn(rollout ?? '').objects.map(({ type, payload }) => ({ type, payload: object(payload) }))
}

/** The rollout has both: the session's instructions, and the list of tools as the request sends it, an item of its own. The
 *  same twice is once; two that differ are neither. Of a tool that is gone later, or another, the model may be told in words
 *  alone: there is no one list then, which Codex's own record of it shows (codex-rs/core/src/context/world_state). */
export function readPins(rollout: string | null): Pins {
  const lines = linesOf(rollout)
  const of = (texts: unknown[]): string | null =>
    texts.length > 0 && texts.every((text) => typeof text === 'string' && text !== '') ? sha256([...new Set(texts)].join('\n')) : null
  // All of the record, or what has changed of it, which names the list only where that has.
  const known = lines.filter(({ type, payload: { full, state } }) => type === 'world_state' && (full === true || 'top_level_tools' in object(state)))
    .map(({ payload: { state } }) => JSON.stringify(object(state).top_level_tools))
  const lists = lines.filter(({ type, payload }) => type === 'response_item' && payload.type === 'additional_tools')
    .map(({ payload: { tools } }) => Array.isArray(tools) && tools.length > 0 ? JSON.stringify(tools) : null)
  return {
    instructions: of(lines.filter(({ type }) => type === 'session_meta').map(({ payload }) => object(payload.base_instructions).text)),
    tools: new Set(known).size > 1 ? null : of(lists),
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** What 0.180.0 takes as configuration outside its home (codex-rs/config/src/loader): the system's folder, whatever it holds, as
 *  its hooks, skills and rules are read there with no config file too, and an administrator's preferences. The door asks for
 *  those in the home. */
const LAYERS: [string, string][] = [
  ['/etc/codex', 'system config'],
  ...['', userInfo().username].map((name): [string, string] => [join('/Library/Managed Preferences', name, 'com.openai.codex.plist'), 'managed preferences']),
]

/** The first config layer the runner did not stage, or null: one on this Mac, or instructions of an administrator that the
 *  rollout says the model was given. By its place alone: none is opened, and nobody's plan is guessed. */
export function layerFault(rollout: string | null): string | null {
  const file = LAYERS.find(([path]) => there(path))
  if (file) return file[1]
  const managed = linesOf(rollout).filter(({ type }) => type === 'world_state').map(({ payload }) => object(payload.state).managed_developer_instructions)
  return managed.every((one) => JSON.stringify(one ?? {}) === '{}') ? null : 'managed instructions'
}

/** What cannot be looked at is not known to be none. */
function there(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined
  } catch {
    return true
  }
}

/** Counts, fixed words and hashes only: a probe row is committed as written. */
export interface CodexProbe {
  condition: Condition
  at: string
  /** `skills`: the staged ones, the dial too, that are listed whole. `cut`: those that are not. */
  listing: Listing | null
  /** Whether the rollout holds project instructions: in crowd, those that were staged. */
  instructions: boolean | null
  /** Whether it holds the SessionStart hook's line. */
  start_line: boolean | null
  codex_version: string | null
  model: string | null
  /** The model the server took in place of the one asked for. */
  served?: string
  base_instructions_sha256: string | null
  tools_sha256: string | null
  usage: Usage
  stub?: true
  /** Why no case may run, by its word. */
  failure: string | null
}

/** Runs one probe, staged as the condition's runs, and reads what its rollout shows. A failure of the probe is in its row; what
 *  ends the pass in another way is thrown, as of any run. */
export async function probeCodex(runner: Pick<CodexRunner, 'holdsLogin' | 'exec'>, s: Scenario, condition: 'clean' | 'crowd', c: CodexStaging, take: () => void,
  stock: Stock | null = runner.holdsLogin ? STOCK : STUB_STOCK): Promise<CodexProbe> {
  const row: CodexProbe = {
    condition, at: new Date().toISOString(), listing: null, instructions: null, start_line: null, codex_version: null, model: null, base_instructions_sha256: null,
    tools_sha256: null, usage: { input_tokens: 0, output_tokens: 0 }, ...runner.holdsLogin ? {} : { stub: true }, failure: null,
  }
  // On a stub the row has what the stock is to be. A login's own turn is not spent on that.
  const before = layerFault(null) ?? (stock === null && runner.holdsLogin ? UNKNOWN : null)
  if (before !== null) return { ...row, failure: before }
  const st = stageCodex(s, { skill: true, condition }, c)
  try {
    // A due refresh of the login is here, so it is never cut.
    const timeoutMs = runner.holdsLogin ? 0 : PROBE_TIMEOUT_MS
    const ended = await runner.exec({ run: st, prompt: PROBE_PROMPT, turn: 1, thread: null, timeoutMs, take }).then((run) => ({ run, failure: null }), failed)
    return { ...row, ...readProbe(ended, c.home.dir, st, stock) }
  } finally {
    unstageCodex(st)
  }
}

interface Ended { run: CodexRun; failure: string | null }

/** The failure a run's error is, or the error again: a limit, a rejected login or a changed home ends more than the probe. */
function failed(error: unknown): Ended {
  const { failure_class, reason, cause } = error as Error & { failure_class?: string; reason?: string }
  const known = error instanceof Stop ? error.exit === 5 : failure_class === 'timeout' || failure_class === 'error'
  if (!known || !cause) throw error
  return { run: cause as CodexRun, failure: failure_class === 'serving_substitution' ? reason! : failure_class! }
}

function readProbe({ run, failure }: Ended, home: string, st: CodexStaged, stock: Stock | null): Partial<CodexProbe> {
  const expected = { ...st.expected, turn: 1 as const }
  const rollout = rolloutOf(home, run.thread)
  const seen = rollout === null ? null : readRollout(rollout, expected)
  const pins = readPins(rollout)
  const listed = seen && { dial: seen.dial, skills: expected.skills.length - seen.cut, cut: seen.cut, chars: seen.chars }
  return {
    listing: listed, instructions: seen && seen.agentsMd, start_line: seen && seen.lines > 0, codex_version: word(seen?.version), model: word(seen?.model),
    ...run.served !== null && { served: word(run.served)! }, base_instructions_sha256: pins.instructions, tools_sha256: pins.tools, usage: run.usage,
    // The network comes first: it keeps the person safe. A config layer may be why of all that follows.
    failure: failure === 'network' ? failure : layerFault(rollout) ?? failure ?? run.fault?.what ?? pinFault(pins, stock),
  }
}

function pinFault(pins: Pins, stock: Stock | null): string | null {
  if (stock === null) return UNKNOWN
  if (pins.instructions !== stock.instructions) return 'base instructions'
  return pins.tools === stock.tools ? null : 'tool list'
}

/** A name as it is, and anything else by one word: a server's own text may hold whatever it likes. */
export function word(text: string | null | undefined): string | null {
  return text ? /^[\w.:-]{1,64}$/.test(text) ? text : 'other' : null
}
