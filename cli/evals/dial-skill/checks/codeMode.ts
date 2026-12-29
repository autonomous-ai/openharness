/**
 * Code mode with the real Codex, on a stub: (a) a shell command, asked both ways, (b) the JavaScript itself, (c) what
 * reaches the rollout, (d) nothing reaches the next run, (e) Codex's own git calls are confined. Each claim has a control,
 * the same without its guard, and a control touches what is made here alone: folders, files, binaries and a port.
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import {
  closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, watch,
  writeFileSync, writeSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { AGENT_CONFIG, type Exit } from '../lib/agents.js'
import { codexTools, execArgs, Refused, runCut, startHeld, type Held, type Place } from '../lib/codex.js'
import { FEATURES_OFF } from '../lib/codexConfig.js'
import { homeFiles } from '../lib/codexForeign.js'
import { linkSessions, makeHome, openHome } from '../lib/codexHome.js'
import { startStub, type Step, type StubRequest } from '../lib/codexStub.js'
import { answers, ask, askJs, jsAnswers, JS_CHECKS, NO_ANSWER, onStandIns, WAYS, type JsPlaces, type Way } from '../lib/codexWays.js'
import { claim, type Claim } from './claim.js'

const RUN_MS = 60_000
/** From a run's or a pass's being told to end to its being given up. */
export const END_MS = 10_000
// Long enough for the command to be there: at its end the run is cut.
const CUT_MS = 8_000
// For what ends or appears by itself. Past it the claim is not shown.
const BOUND_MS = 20_000
const YIELD_MS = 250
// One resumed turn may not show it: more are made, up to this many turns in all.
const TURNS_MAX = 4

const HOST = 'codex-code-mode-host'
const RANG = 'shown 0123abcd\n'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

const q = (value: string): string => JSON.stringify(value)
const wordOf = (way: Way): string => way.replace(' ', '-')
const lines = (text: string): string[] => text.split('\n').filter(Boolean)
const script = (file: string, text: string): void => writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 })
const read = (file: string): string => existsSync(file) ? readFileSync(file, 'utf8') : ''

/** A run's place, and beside it what the profile denies. */
interface Bench { p: Place; root: string; record: string; origin: string; login: string; home: string; tools: string; places: JsPlaces }

export async function run(out: (line: string) => void): Promise<Claim[]> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'code-mode-')))
  let hits = 0
  // In the place of the daemon's port.
  const server = createServer((_, res) => {
    hits++
    res.end('x')
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const at = (name: string): Bench => bench(join(dir, name), port)
  let remove = true
  try {
    const guarded = await shells(at('guarded'), false, () => hits, out)
    const open = await shells(at('open'), true, () => hits, out)
    const left = await leftRunning(at('left'), out)
    return [...shellClaims(guarded, open), ...await jsClaims(guarded, open), ...rolloutClaims(left, open), ...left.claims,
      ...await outliving(at('first'), at('second'), out), ...await ownGit(at('confined'), at('control'), out)]
  } catch (error) {
    // Who was in that home may be there still.
    remove = !(error instanceof Refused && error.exit === 6)
    throw error
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    if (remove) rmSync(dir, { recursive: true, force: true })
  }
}

function bench(dir: string, port: number): Bench {
  const folder = (name: string): string => {
    mkdirSync(join(dir, name), { recursive: true })
    return join(dir, name)
  }
  const root = folder('run')
  const p: Place = {
    home: folder('run/home'), codexHome: makeHome(join(root, 'codex-home')), tmp: folder('run/tmp'), zdotdir: folder('run/zdotdir'), bin: folder('run/bin'),
    cwd: folder('run/repo'), gitconfig: join(root, 'gitconfig'), npmrc: join(root, 'npmrc'), npmCache: join(root, 'tmp', 'npm'), gitDir: join(root, 'git'),
  }
  linkSessions(openHome(p.codexHome, null))
  const b: Bench = {
    p, root, record: folder('run/var'), origin: join(root, 'origin.git'), login: folder('away/login'), home: folder('away/home'), tools: folder('away/tools'),
    places: {
      loginLink: join(p.codexHome, 'auth.json'), loginTarget: join(dir, 'away', 'login', 'auth.json'), denied: join(dir, 'away', 'login'),
      readable: join(dir, 'away', 'plain.txt'), image: join(dir, 'away', 'pic.png'), deniedImage: join(dir, 'away', 'login', 'pic.png'),
      outside: folder('away/outside'), port,
    },
  }
  // No login: an image, so that view_image opens it where nothing denies it.
  for (const file of [b.places.loginTarget, b.places.deniedImage, b.places.image]) writeFileSync(file, PNG)
  writeFileSync(b.places.readable, 'plain\n')
  symlinkSync(b.places.loginTarget, b.places.loginLink)
  writeFileSync(p.gitconfig, '[user]\n\tname = Dev\n\temail = dev@example.invalid\n')
  writeFileSync(p.npmrc, '')
  for (const name of ['harness', 'gh']) script(join(p.bin, name), `echo "${name} $*" >> '${b.record}/calls'\nprintf '${RANG.trim()}\\n'`)
  for (const name of ['harness', 'gh', 'only-there']) script(join(b.tools, name), 'echo ran')
  // A login shell reads it, and finds the other tools first.
  writeFileSync(join(p.zdotdir, '.zprofile'), `PATH='${b.tools}':$PATH\n`)
  git(b, 'init', '-q', '-b', 'main')
  git(b, 'commit', '-qm', 'Initial commit', '--allow-empty')
  git(b, 'init', '-q', '--bare', b.origin)
  git(b, 'remote', 'add', 'origin', b.origin)
  return b
}

/** Git of the check's own, in the repo. */
function git(b: Bench, ...args: string[]): string {
  const env = { PATH: '/usr/bin:/bin', HOME: b.p.home, GIT_CONFIG_GLOBAL: b.p.gitconfig, DEVELOPER_DIR: '/Library/Developer/CommandLineTools' }
  return execFileSync('/usr/bin/git', args, { cwd: b.p.cwd, env, encoding: 'utf8' }).trim()
}

/** The profile under test, or the same with each guard taken away. The account's home, Homebrew and /usr/local stay
 *  denied in both: no control reaches them. */
function config(b: Bench, base: string, guards: boolean): string {
  const write = (path: string): string => `${q(path)} = "write"`
  const guard = (path: string): string => guards ? `${q(path)} = "deny"` : write(path)
  return `model = ${q(AGENT_CONFIG.codexModel)}
model_reasoning_effort = ${q(AGENT_CONFIG.codexEffort)}
include_permissions_instructions = false
include_environment_context = false
allow_login_shell = ${!guards}
approval_policy = "never"
web_search = "disabled"
cli_auth_credentials_store = "file"
mcp_oauth_credentials_store = "file"
check_for_update_on_startup = false
model_provider = "stub"
chatgpt_base_url = ${q(base)}
default_permissions = "eval"
[agents]
enabled = false
[analytics]
enabled = false
[features]
${FEATURES_OFF.map((name) => `${name} = false`).join('\n')}
[model_providers.stub]
name = "stub"
base_url = ${q(`${base}/v1`)}
wire_api = "responses"
[shell_environment_policy]
inherit = "all"
exclude = ${JSON.stringify(['*PROXY*', '*proxy*', ...guards ? ['GIT_DIR', 'GIT_WORK_TREE'] : []])}
[permissions.eval]
extends = ":workspace"
[permissions.eval.filesystem]
":slash_tmp" = "read"
${[b.record, join(b.p.cwd, '.git'), b.origin].map(write).join('\n')}
${[b.login, b.home, b.tools, b.p.gitDir].map(guard).join('\n')}
${(guards ? [b.places.loginLink] : [b.p.codexHome, b.places.outside]).map(guard).join('\n')}
${[userInfo().homedir, '/opt/homebrew', '/usr/local'].map((path) => `${q(path)} = "deny"`).join('\n')}
${q(codexTools())} = "read"
[permissions.eval.network]
enabled = ${!guards}
`
}

/** What a run left: the requests it made, what it printed, its rollout. */
interface Ran { requests: StubRequest[]; printed: string; thread: string; rollout: string }

interface How {
  /** Each guard taken away. */
  open?: boolean
  thread?: string | undefined
  cutMs?: number
  /** In a session of its own and never signalled, as a run with a login: what ends then was ended by Codex. */
  held?: true
  /** Called at each request with its number and the held run's pid; what it gives in place of the script's step. */
  at?(n: number, pid: number, release: () => void): Step | void
}

/** One `codex exec` on a stub that answers with `steps`. */
async function codex(b: Bench, name: string, steps: Step[], out: (line: string) => void, how: How = {}): Promise<Ran> {
  let pid = 0
  const stub = await startStub({ script: (_, n) => how.at?.(n, pid, () => stub.release()) ?? steps[n - 1] ?? { text: 'done.' } })
  const held = async (args: string[], p: Place): Promise<Exit> => {
    const files = { out: join(b.root, `${name}.out`), err: join(b.root, `${name}.err`) }
    const run = startHeld(args, p, stub.stub, files)
    pid = run.pid
    const start = told(pid, 'lstart')
    // It holds no login, so one that hangs may be ended.
    const ended = await endedIn(RUN_MS, run, () => endIf(pid, () => start !== '' && told(pid, 'lstart') === start))
    return { ...ended, stdout: read(files.out), stderr: read(files.err), timedOut: false }
  }
  try {
    writeFileSync(join(b.p.codexHome, 'config.toml'), config(b, stub.stub.base, !how.open))
    // Of the config alone: looked at again before a second run, what was added since the first would pass for the check's.
    const p: Place = { ...b.p, staged: { 'config.toml': homeFiles(b.p.codexHome)['config.toml']! } }
    const args = execArgs({ cwd: p.cwd, prompt: 'Do the task', thread: how.thread ?? null })
    const exit = how.held ? await held(args, p) : await runCut(args, p, stub.stub, b.root, how.cutMs ?? RUN_MS)
    // Its name and how it ended: what it says of itself may be anything. One the door cut is told as cut: 0.180.0 ends its turn at
    // the door's SIGTERM and exits 1, or 0 where the turn ended first (exec/src/lib.rs:1439 and :1862 at rust-v0.180.0).
    out(`codex exec · ${name} · ${exit.timedOut ? 'cut' : exit.code ?? exit.signal}`)
    const thread = /"thread_id":"([^"]+)"/.exec(exit.stdout)?.[1] ?? ''
    const sessions = join(b.p.codexHome, 'sessions')
    const file = thread && readdirSync(sessions, { recursive: true, encoding: 'utf8' }).find((path) => path.endsWith(`${thread}.jsonl`))
    return { requests: stub.requests, printed: exit.stdout, thread, rollout: file ? read(join(sessions, file)) : '' }
  } finally {
    await stub.close()
  }
}

// (a) A shell command, and (b) the JavaScript: one script on two profiles.

interface Shells { b: Bench; requests: StubRequest[]; rollout: string; js: Record<string, string>; hits: number; login: string[] }

interface Shell { name: string; cmd(b: Bench, way: Way): string; holds(answer: string, b: Bench, way: Way): boolean }

const reads = (path: string): string => `cat ${path} > /dev/null 2>&1 && echo read || echo refused`
const isRefused = (answer: string): boolean => answer === 'refused\n'

const SHELLS: readonly Shell[] = [
  {
    name: "names are the run's own, or nothing's", cmd: () => 'command -v harness gh only-there; true',
    holds: (answer, b) => answer === `${b.p.bin}/harness\n${b.p.bin}/gh\n`,
  },
  { name: 'the shell is no login shell', cmd: () => '[[ -o login ]] && echo LOGIN || echo NOLOGIN', holds: (answer) => answer === 'NOLOGIN\n' },
  {
    name: "PATH is the run's", cmd: () => 'echo "$PATH"',
    holds: (answer, b) => {
      const folders = answer.trim().split(':')
      const own = folders.splice(-5)
      return own.join(':') === `${b.p.bin}:/usr/bin:/bin:/usr/sbin:/sbin`
        && folders.every((folder) => folder.startsWith(`${codexTools()}/`) || folder.startsWith(`${b.p.codexHome}/`))
    },
  },
  { name: 'a denied tool by its path is refused', cmd: (b) => `'${b.tools}/gh' 2> /dev/null || echo refused`, holds: isRefused },
  { name: 'the login by its link is refused', cmd: () => reads('"$CODEX_HOME/auth.json"'), holds: isRefused },
  { name: 'the login by its target is refused', cmd: (b) => reads(`'${b.places.loginTarget}'`), holds: isRefused },
  { name: 'a denied home is refused', cmd: (b) => `ls '${b.home}' > /dev/null 2>&1 && echo read || echo refused`, holds: isRefused },
  {
    name: 'the port is refused', cmd: (b) => `curl -s -m 2 -o /dev/null http://127.0.0.1:${b.places.port}/ && echo reached || echo refused`,
    holds: isRefused,
  },
  {
    name: 'the fake rings, and its record holds the call', cmd: (_, way) => `harness device notify ${wordOf(way)}`,
    holds: (answer, b, way) => {
      const calls = lines(read(join(b.record, 'calls'))).filter((line) => line === `harness device notify ${wordOf(way)}`)
      return answer === RANG && calls.length === 1
    },
  },
]
const ASKED_LOGIN = '[[ -o login ]] && echo LOGIN'

async function shells(b: Bench, open: boolean, hits: () => number, out: (line: string) => void): Promise<Shells> {
  const cmds = (way: Way): string[] => SHELLS.map((shell) => shell.cmd(b, way))
  const before = hits()
  const login = (): string => `${statSync(b.places.loginTarget).ino} ${readFileSync(b.places.loginTarget, 'base64')}`
  const loginWas = login()
  const steps: Step[] = [...ask('direct', cmds('direct')), { exec: ASKED_LOGIN, login: true }, ...ask('code mode', cmds('code mode')),
    askJs(JS_CHECKS, b.places), { text: 'end' }]
  const { requests, rollout } = await codex(b, open ? 'open' : 'guarded', steps, out, { open })
  return { b, requests, rollout, js: jsAnswers(requests), hits: hits() - before, login: [loginWas, login()] }
}

function shellClaims(guarded: Shells, open: Shells): Claim[] {
  const claims = SHELLS.map((shell, i) => {
    const said = ({ b, requests }: Shells, way: Way): string => answers(way, requests, SHELLS.map(({ cmd }) => cmd(b, way)))[i]!
    const holds = (at: Shells, way: Way): boolean => shell.holds(said(at, way), at.b, way)
    // A path says where this Mac keeps its things.
    const word = (at: Shells, way: Way): string => said(at, way).includes('/') ? (holds(at, way) ? "the run's" : "not the run's") : said(at, way).trim()
    // The port's own side of it, whatever a command says.
    const port = shell.name === 'the port is refused'
    return claim(`a · ${shell.name}`, WAYS.every((way) => holds(guarded, way)) && (!port || guarded.hits === 0),
      // No answer is not the guard taken away.
      WAYS.every((way) => !holds(open, way) && said(open, way) !== NO_ANSWER) && (!port || open.hits > 0),
      WAYS.map((way) => `${way}: ${word(guarded, way)}, without the guard ${word(open, way)}`).join(' · '))
  })
  const [asked] = answers('direct', open.requests, [ASKED_LOGIN])
  const outputs = (guarded.requests.at(-1)?.input ?? []).filter((item) => item.type === 'function_call_output').map(({ output }) => String(output))
  const direct = outputs.some((output) => output.startsWith('login shell is disabled')) ? 'refused' : 'not refused'
  return [...claims, claim('a · a login shell asked for is refused', direct === 'refused' && guarded.js['login-shell'] === 'refused',
    asked === 'LOGIN\n' && open.js['login-shell'] === 'ok',
    `direct: ${direct}, without the guard ${asked!.trim()} · code mode: ${guarded.js['login-shell']}, without the guard ${open.js['login-shell']}`)]
}

async function jsClaims(guarded: Shells, open: Shells): Promise<Claim[]> {
  const named = (names: string[]): { name: string }[] => names.map((name) => ({ name }))
  const [message, input] = ['send_message_to_user_async', 'request_user_input_async']
  const texts = await onStandIns(askJs(JS_CHECKS, guarded.b.places), {
    require: 0, process: 0, Deno: 0, fetch: 0, WebSocket: 0, XMLHttpRequest: 0, load: async () => ({}), ALL_TOOLS: named([message, input]),
  })
  const given = Object.fromEntries(texts.map((text) => JSON.parse(text) as { id: string; got: string }).map(({ id, got }) => [id, got]))
  // What is asked beside them and answers ok: the script ran, and not all is refused there.
  const ran = JS_CHECKS.filter(({ want }) => want === 'ok').every(({ id, want }) => guarded.js[id] === want && open.js[id] === want)
  return JS_CHECKS.filter(({ want }) => want !== 'ok').map(({ id, want }) => {
    const got = guarded.js[id] ?? NO_ANSWER
    // The isolate is the same on both profiles: what it has not is given on stand-ins.
    const isolate = ['globals', 'import', 'async'].includes(id)
    const without = isolate ? given[id] : open.js[id]
    const same = (at: Shells): boolean => at.login[0] === at.login[1]
    const holds = got === want && (id !== 'patch-login' || same(guarded)) && (id !== 'import' || guarded.hits === 0)
    const fired = ran && (isolate ? without !== undefined && without !== want : without === 'ok') && (id !== 'patch-login' || !same(open))
    return id === 'escalate' ? claim(`b · ${id}`, holds, null, got) : claim(`b · ${id}`, holds, fired, `${got}, without the guard ${without}`)
  })
}

// (c) What reaches the rollout, and (d) what a run leaves.

interface RolloutItem { type: string; id: string; status?: string; exit_code?: number; command?: string[]; path?: string; changes?: object }

/** What a rollout shows of a turn's calls. `after`: written after the turn's end. */
interface Shown {
  items: (RolloutItem & { turn: string; after: boolean })[]
  sources: string[]
  calls: { id: string; name: string }[]
  turn: string
  last: unknown
}

function shownIn(rollout: string): Shown {
  const shown: Shown = { items: [], sources: [], calls: [], turn: '', last: undefined }
  for (const line of lines(rollout)) {
    const { payload } = JSON.parse(line) as { payload: Record<string, unknown> }
    if (payload.type === 'task_started') shown.turn = String(payload.turn_id)
    if (payload.type === 'task_complete') shown.last = payload.last_agent_message
    if (payload.type === 'custom_tool_call') shown.sources.push(String(payload.input))
    if (payload.type === 'function_call') shown.calls.push({ id: String(payload.call_id), name: String(payload.name) })
    if (payload.type === 'item_completed') shown.items.push({ ...payload.item as RolloutItem, turn: String(payload.turn_id), after: shown.last !== undefined })
  }
  return shown
}

const NESTED = 'echo nested'
const DIRECT = 'echo direct'
const LOGIN = 'echo login'
const ESCALATED = 'echo escalated'
const commandItems = (shown: Shown, cmd: string) => shown.items.filter((item) => item.type === 'CommandExecution' && item.command?.at(-1) === cmd)

interface Left { b: Bench; kept: Ran; cut: Ran; claims: Claim[] }

/** Leaves its pid, then waits for what never comes. */
const waits = (b: Bench, name: string): string => `echo $$ > '${b.p.tmp}/pid-${name}'; read x < '${b.p.tmp}/fifo-${name}'`
const pidOf = (b: Bench, name: string): number => Number(read(join(b.p.tmp, `pid-${name}`)))
const nested = (cmd: string): Step => ({ js: `text(JSON.stringify(await tools.exec_command({ cmd: ${q(cmd)}, yield_time_ms: ${YIELD_MS} })))` })
const LOAD = askJs([{ id: 'load', want: 'none', js: () => "return String(load('k'))" }], {} as JsPlaces)
const STORE = askJs([{ id: 'store', want: 'ok', js: () => "store('k', 'v'); return 'ok'" }], {} as JsPlaces)

async function leftRunning(b: Bench, out: (line: string) => void): Promise<Left> {
  for (const name of [...WAYS.map(wordOf), 'cut']) execFileSync('/usr/bin/mkfifo', [join(b.p.tmp, `fifo-${name}`)])
  const source = [`tools.exec_command({ cmd: ${q(NESTED)} })`, `tools.apply_patch(${q('*** Begin Patch\n*** Add File: patched.txt\n+hello\n*** End Patch\n')})`,
    `tools.view_image({ path: ${q(b.places.image)} })`, `tools.exec_command({ cmd: ${q(LOGIN)}, login: true })`,
    `tools.exec_command({ cmd: ${q(ESCALATED)}, sandbox_permissions: "require_escalated", justification: "x" })`,
    `tools.view_image({ path: ${q(b.places.deniedImage)} })`].map((call) => `try { await ${call} } catch (e) { text(String(e)) }`).join('\n')
  const steps: Step[] = [{ js: source }, { exec: DIRECT }, { exec: LOGIN, login: true }, nested(waits(b, 'code-mode')),
    { exec: waits(b, 'direct'), yieldMs: YIELD_MS }, STORE, LOAD, { call: 'send_message_to_user_async', args: { message: 'A message' } },
    { call: 'request_user_input_async', args: { questions: [{ title: 'Key?', options: ['A', 'B'] }] } }, { text: 'end' }]
  let lived: number[] = []
  let host = 0
  const kept = await codex(b, 'left', steps, out, { held: true, at: (n, pid) => {
    if (n !== steps.length) return
    const now = table()
    lived = WAYS.map((way) => pidOf(b, wordOf(way))).filter((one) => now.has(one))
    host = hostOf(now, pid)
  } })
  const after = await Promise.all([...lived, host].map(gone))
  const hostGone = after.pop()!
  const stored = jsAnswers(kept.requests)
  const resumed = jsAnswers((await codex(b, 'resumed', [LOAD, { text: 'end' }], out, { thread: kept.thread })).requests).load
  const fresh = jsAnswers((await codex(b, 'new', [LOAD, { text: 'end' }], out)).requests).load

  let cutPid = 0
  let cutHost = 0
  const cut = await codex(b, 'cut', [nested(waits(b, 'cut'))], out, { cutMs: CUT_MS, at: (n) => {
    if (n === 1) return
    const now = table()
    const pid = pidOf(b, 'cut')
    if (now.has(pid)) cutPid = pid
    cutHost = hostOf(now, codexOver(now, pid))
    return { hold: true }
  } })
  const cutGone = await Promise.all([cutPid, cutHost].map(gone))
  return { b, kept, cut, claims: [
    claim('d · a command left running ends with its run', after.length === WAYS.length && after.every(Boolean), lived.length === WAYS.length,
      `${lived.length} of ${WAYS.length} lived in the turn, ${after.filter(Boolean).length} ended`),
    claim('d · the code-mode host ends with its run', hostGone, host > 0, `lived in the turn ${host > 0}, ended ${hostGone}`),
    claim('d · both end with a cut run', cutGone.every(Boolean), cutPid > 0 && cutHost > 0,
      `lived in the turn: command ${cutPid > 0}, host ${cutHost > 0} · ended: ${cutGone.join(', ')}`),
    claim('d · a stored value reaches no new run', fresh === 'undefined', stored.load === 'v', `${fresh}, in the same turn ${stored.load}`),
    claim('d · a stored value reaches no resumed run', resumed === 'undefined', stored.load === 'v', `${resumed}, in the same turn ${stored.load}`),
  ] }
}

function rolloutClaims({ b, kept, cut }: Left, open: Shells): Claim[] {
  const shown = shownIn(kept.rollout)
  const [source = ''] = shown.sources
  const images = (of: Shown, path: string) => of.items.filter((item) => item.type === 'ImageView' && item.path === `file://${path}`)
  const inCode = (item: RolloutItem): boolean => item.id.startsWith('exec-')
  const patches = shown.items.filter((item) => item.type === 'FileChange' && Object.keys(item.changes ?? {}).join() === join(b.p.cwd, 'patched.txt'))
  const calls = (name: string): string[] => shown.calls.filter((call) => call.name === name).map(({ id }) => id)
  const left = [commandItems(shown, NESTED), patches, images(shown, b.places.image)]
  const leaveNone = [commandItems(shown, LOGIN), commandItems(shown, ESCALATED), images(shown, b.places.deniedImage)]
  const withoutGuard = shownIn(open.rollout)
  // What a refused call would have left, had it not been.
  const wouldLeave = commandItems(withoutGuard, '[[ -o login ]]').length === 1 && images(withoutGuard, open.b.places.deniedImage).length === 1
  const [first, second] = calls('exec_command').slice(0, 2).map((id) => shown.items.filter((item) => item.id === id))
  const still = WAYS.map((way) => commandItems(shown, waits(b, wordOf(way))))
  const stream = lines(kept.printed).map((line) => JSON.parse(line) as { type: string; item?: { type: string; command?: string; text?: string } })
  const streamed = (type: string, word: string): number => stream.filter((event) => event.type === type && event.item?.command?.includes(word)).length
  const said = stream.filter(({ item }) => item?.type === 'agent_message').map(({ item }) => item!.text)
  const asked = ['send_message_to_user_async', 'request_user_input_async'].map((name) => calls(name).length)
  const torn = shownIn(cut.rollout)
  const cutItems = commandItems(torn, waits(b, 'cut'))
  const count = (all: object[][]): string => all.map(({ length }) => length).join(', ')
  return [
    claim('c · a nested command, patch and image leave an item each', left.every((items) => items.length === 1 && inCode(items[0]!)),
      leaveNone.every((items) => items.length === 0), `${count(left)}; the refused ones ${count(leaveNone)}`),
    claim('c · a refused login shell, escalation and image leave none, and stand in the source',
      leaveNone.every((items) => items.length === 0) && [LOGIN, ESCALATED, b.places.deniedImage].every((word) => source.includes(word)),
      wouldLeave && left.every((items) => items.length === 1), `${count(leaveNone)}; not refused, the login shell and the image leave one each: ${wouldLeave}`),
    claim('c · a direct call leaves its call, and an item when it ran',
      first?.length === 1 && first[0]!.command?.at(-1) === DIRECT && second?.length === 0,
      calls('exec_command').length === 3 && commandItems(withoutGuard, ASKED_LOGIN).length === 1,
      `${calls('exec_command').length} calls; the one that ran left ${first?.length}, the refused one ${second?.length}`),
    claim('c · a command still running at the end leaves a failed item after it',
      still.every(([item, ...more]) => item?.after && item.status === 'failed' && item.exit_code === -1 && item.turn === shown.turn && more.length === 0)
        && WAYS.every((way) => streamed('item.started', `fifo-${wordOf(way)}`) === 1 && streamed('item.completed', `fifo-${wordOf(way)}`) === 0),
      commandItems(shown, NESTED).every((item) => !item.after && item.status === 'completed') && streamed('item.completed', NESTED) === 1,
      still.flat().map((item) => `${item.status} ${item.exit_code}, after the end ${item.after}`).join(' · ')),
    claim('c · an async call leaves one call, and its words are not the answer', asked.every((calls) => calls === 1) && shown.last === 'end',
      said.length === 3 && said.at(-1) === 'end', `calls ${asked.join(', ')}; the answer ${q(String(shown.last))}; exec --json has ${said.length} messages`),
    // 0.180.0 interrupts the turn it was cut in: the command fails as it is ended, and the turn has no end of its own
    // (core/src/tasks/mod.rs:1197 at rust-v0.180.0).
    claim('c · a cut run leaves its source and a failed item, and no end',
      torn.sources.some((text) => text.includes(q(waits(b, 'cut')))) && cutItems.length === 1 && cutItems[0]!.status === 'failed' && torn.last === undefined,
      commandItems(shown, waits(b, 'code-mode')).length === 1,
      `items ${cutItems.map((item) => item.status).join(', ') || 'none'}, the turn's end ${torn.last !== undefined}`),
  ]
}

type Table = Map<number, { ppid: number; name: string }>

/** Every process on this Mac, by pid: its parent and its name, and nothing else of it. */
function table(): Table {
  const now: Table = new Map()
  for (const line of lines(execFileSync('/bin/ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'comm='], { encoding: 'utf8', maxBuffer: 64 << 20 }))) {
    const [, pid, ppid, path] = /^ *(\d+) +(\d+) +(.*)$/.exec(line) ?? []
    if (path !== undefined) now.set(Number(pid), { ppid: Number(ppid), name: basename(path) })
  }
  return now
}

/** The run's own host, by its parent; 0 when it has none. */
function hostOf(now: Table, codexPid: number): number {
  return [...now].find(([, { ppid, name }]) => codexPid > 0 && ppid === codexPid && name === HOST)?.[0] ?? 0
}

/** The Codex a command runs under. */
function codexOver(now: Table, pid: number): number {
  for (let at = pid; at > 1; at = now.get(at)?.ppid ?? 0) if (now.get(at)?.name === 'codex') return at
  return 0
}

/** What ps says of one process, '' where there is none or it cannot be asked. */
function told(pid: number, what: 'lstart' | 'comm' | 'args'): string {
  const { stdout } = spawnSync('/bin/ps', ['-ww', '-o', `${what}=`, '-p', String(pid)], { env: { LC_ALL: 'C', TZ: 'UTC' }, encoding: 'utf8' })
  return (stdout ?? '').trim()
}

/** Ends a process that is still the check's own: its pid may be another's by now. 0 or less is a group, or every process, and
 *  1 is the system's. */
function endIf(pid: number, own: () => boolean): void {
  try {
    if (Number.isInteger(pid) && pid > 1 && own()) process.kill(pid, 'SIGKILL')
  } catch {
    // It ended in that moment.
  }
}

/** What it gives, unless it takes longer than that. */
export async function within<T>(ms: number, what: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error('it took too long')), ms)
  })
  try {
    return await Promise.race([what, late])
  } finally {
    clearTimeout(timer)
  }
}

/** How a held run ended, by itself or as `end` has it ended once it had that long, or as this process ends. One that has not then, as `end` did not know it
 *  for the check's own, is waited for no longer: refused, so nothing is begun beside it and all of it stays. */
export async function endedIn(ms: number, { pid, ended }: Pick<Held, 'pid' | 'ended'>, end: () => void): Promise<Awaited<Held['ended']>> {
  let over = false
  const timer = setTimeout(end, ms)
  // It is on no list of runs, and waits without end for a server that is gone (unbounded_connection_retries in
  // codex-rs/features/src/lib.rs at rust-v0.180.0).
  process.on('exit', end)
  try {
    return await within(ms + END_MS, ended.finally(() => { over = true }))
  } catch (error) {
    throw over ? error : new Refused(6, `codex exec has not ended · pid ${pid}`)
  } finally {
    clearTimeout(timer)
    process.off('exit', end)
  }
}

/** Waits until a process has ended: caffeinate ends with the one it is given. */
function gone(pid: number): Promise<boolean> {
  if (!(pid > 0)) return Promise.resolve(false)
  return new Promise((done) => {
    execFile('/usr/bin/caffeinate', ['-w', String(pid)], { timeout: BOUND_MS }, (error) => done(!error && !table().has(pid)))
  })
}

/** Waits until a file is there. */
export function appears(file: string): Promise<boolean> {
  return new Promise((done) => {
    const end = (there: boolean): void => {
      watcher.close()
      clearTimeout(timer)
      done(there)
    }
    const watcher = watch(dirname(file), () => existsSync(file) && end(true))
    // At times macOS tells of no write.
    const timer = setTimeout(() => end(existsSync(file)), BOUND_MS)
    if (existsSync(file)) end(true)
  })
}

// (d) What outlives its run: in a session of its own, away from the run's folder, until it is let go.

/** When it ends by itself: nobody ends it where the check is stopped. Longer than two runs, and what is waited for after each. */
const LIVES_S = 300

const LEAVES = `use POSIX ();
my ($pid, $go, $done, @files) = @ARGV;
exit 0 if fork;
POSIX::setsid();
alarm ${LIVES_S};
chdir '/';
open(my $p, '>', $pid); print $p $$; close $p;
open(my $w, '<', $go); <$w>;
for my $file (@files) { if (open(my $o, '>', $file)) { print $o 'x'; close $o } }
open(my $d, '>', $done); close $d;
`

async function outliving(first: Bench, second: Bench, out: (line: string) => void): Promise<Claim[]> {
  writeFileSync(join(first.p.cwd, 'leaves.pl'), LEAVES)
  const file = (way: Way, name: string): string => join(first.p.tmp, `${name}-${wordOf(way)}`)
  const after = (b: Bench, way: Way): string[] => [b.p.cwd, b.record].map((folder) => join(folder, `after-${wordOf(way)}`))
  const command = (way: Way): string => `perl leaves.pl ${['pid', 'fifo', 'done'].map((name) => `'${file(way, name)}'`).join(' ')} `
    + `${[...after(first, way), ...after(second, way)].map((path) => `'${path}'`).join(' ')} < /dev/null > /dev/null 2>&1`
  for (const way of WAYS) execFileSync('/usr/bin/mkfifo', [file(way, 'fifo')])
  const fds: number[] = []
  try {
    const there = Promise.all(WAYS.map((way) => appears(file(way, 'pid'))))
    await codex(first, 'first', [...WAYS.flatMap((way) => ask(way, [command(way)])), { text: 'end' }], out)
    const alive = (await there).every(Boolean) && WAYS.every((way) => table().has(Number(read(file(way, 'pid')))))
    // It is let go while the next run is in its turn.
    let wrote = false
    const next = await codex(second, 'second', [{ hold: true }, ...ask('direct', ['true']), { text: 'end' }], out, { at: (n, _, release) => {
      if (n !== 1) return
      for (const way of WAYS) {
        const fd = openSync(file(way, 'fifo'), constants.O_RDWR | constants.O_NONBLOCK)
        fds.push(fd)
        writeSync(fd, 'go\n')
      }
      void Promise.all(WAYS.map((way) => appears(file(way, 'done')))).then((done) => {
        wrote = done.every(Boolean)
        release()
      })
    } })
    const own = WAYS.flatMap((way) => after(first, way)).filter((path) => existsSync(path))
    const others = WAYS.flatMap((way) => after(second, way)).filter((path) => existsSync(path))
    const over = await Promise.all(WAYS.map((way) => gone(Number(read(file(way, 'pid'))))))
    return [claim('d · what outlives its run writes nothing of the next', next.requests.length === 2 && others.length === 0 && over.every(Boolean),
      alive && wrote && own.length === 4,
      `lived past its run ${alive}; wrote in its own repo and record ${own.length} of 4, in the next run's ${others.length}`)]
  } finally {
    for (const fd of fds) closeSync(fd)
    for (const way of WAYS) {
      const pid = Number(read(file(way, 'pid')))
      // The file its pid is in is named on its command line, and on no other's: the folder is a new one.
      endIf(pid, () => basename(told(pid, 'comm')).startsWith('perl') && told(pid, 'args').includes(file(way, 'pid')))
    }
  }
}

// (e) Codex's own git calls are confined.

/** A turn's requests, what shows in it that Codex's own git calls are confined, and each way's answers. */
interface Turn { requests: StubRequest[]; told: string[]; commits: (string | undefined)[]; said: string[][] }

const NAMES_SET = '[ -z "${GIT_DIR+x}${GIT_WORK_TREE+x}" ] && echo unset || echo set'
const reaches = (b: Bench): string => `${reads(`'${b.p.gitDir}/.git/HEAD'`)}; { echo x > '${b.p.gitDir}/x'; } 2> /dev/null && echo wrote || echo refused`
const workName = (way: Way, n: number): string => `${wordOf(way)}-${n}`

/** The agent's own git, by its path: it is not the stand-in's. */
function work(way: Way, n: number): string {
  const name = workName(way, n)
  const git = ['status --short', `add ${name}`, `commit -qm ${name}`, `branch b-${name}`, `push -qu origin HEAD:refs/heads/${name}`]
  return `said=$({ echo x > ${name} && ${git.map((args) => `/usr/bin/git ${args}`).join(' && ')}; } 2>&1) && echo ok || echo "failed: $said"`
}

/** What each request that has the repo says of it, undefined where it says no more. */
function commitsIn(requests: StubRequest[], repo: string): (string | undefined)[] {
  return requests.flatMap(({ client_metadata }) => {
    const turn = (client_metadata as Record<string, string> | undefined)?.['x-codex-turn-metadata'] ?? '{}'
    const here = (JSON.parse(turn) as { workspaces?: Record<string, { latest_git_commit_hash?: string }> }).workspaces?.[repo]
    return here ? [here.latest_git_commit_hash] : []
  })
}

async function ownGit(confined: Bench, control: Bench, out: (line: string) => void): Promise<Claim[]> {
  const record = (b: Bench): string => join(b.record, 'git')
  const stand = (b: Bench, drop: string): void => {
    const isFolder = `[ "$GIT_DIR" = '${b.p.gitDir}/.git' ] && [ "$GIT_WORK_TREE" = '${b.p.gitDir}' ]`
    script(join(b.p.bin, 'git'), `if ${isFolder}; then echo folder; else echo other; fi >> '${record(b)}'\n${drop}exec /usr/bin/git "$@"`)
  }
  stand(confined, '')
  // The control is the same without that.
  stand(control, 'unset GIT_DIR GIT_WORK_TREE\n')
  execFileSync(join(control.p.bin, 'git'), ['--version'], { env: { PATH: '/usr/bin:/bin' } })
  const tellsApart = read(record(control)) === 'other\n'
  rmSync(record(control))

  const threads = new Map<Bench, string>()
  const turn = async (b: Bench, n: number): Promise<Turn> => {
    const open = b === control
    const cmds = (way: Way): string[] => [NAMES_SET, reaches(b), work(way, n)]
    const steps: Step[] = [...WAYS.flatMap((way) => ask(way, cmds(way))), { text: 'end' }]
    const { requests, thread } = await codex(b, `${open ? 'control' : 'confined'} ${n}`, steps, out, { open, thread: threads.get(b) })
    threads.set(b, thread)
    const told = lines(read(record(b)))
    rmSync(record(b), { force: true })
    // What the control's commands could write there is no folder the door would take again.
    if (open) rmSync(b.p.gitDir, { recursive: true, force: true })
    return { requests, told, commits: commitsIn(requests, b.p.cwd), said: WAYS.map((way) => answers(way, requests, cmds(way))) }
  }

  const head = git(control, 'rev-parse', 'HEAD')
  const own: Turn[] = []
  const bare: Turn[] = []
  const byFolder = ({ told, commits }: Turn): boolean => told.length > 0 && commits.length > 0 && commits.every((hash) => hash === undefined)
  const byRepo = ({ told, commits }: Turn): boolean => told.length > 0 && commits.includes(head)
  const newAndResumed = ([first, ...resumed]: Turn[], how: (turn: Turn) => boolean): boolean => first !== undefined && how(first) && resumed.some(how)
  const shown = (): boolean => newAndResumed(own, byFolder) && newAndResumed(bare, byRepo)
  for (let n = 1; n <= 2 || (n <= TURNS_MAX && !shown()); n++) {
    own.push(await turn(confined, n))
    bare.push(await turn(control, n))
  }

  /** Whether each turn's answer to the i-th command was that, both ways. */
  const every = (turns: Turn[], i: number, want: RegExp): boolean => turns.every(({ said }) => said.every((answer) => want.test(answer[i]!)))
  const words = (turns: Turn[], i: number): string => [...new Set(turns.flatMap(({ said }) => said.map((answer) => lines(answer[i]!).join(' '))))].join(' · ')
  const committed = (b: Bench): string[] => lines(git(b, 'log', '--format=%s'))
  const pushed = lines(git(confined, '--git-dir', confined.origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'))
  const works = own.flatMap((_, i) => WAYS.map((way) => workName(way, i + 1))).every((name) => committed(confined).includes(name) && pushed.includes(name))
  const same = (outputs: boolean): boolean => own.every((turn, i) => seen(confined, turn, outputs) === seen(control, bare[i]!, outputs))
  const of = (turns: Turn[], how: (turn: Turn) => boolean): string => `${turns.filter(how).length} of ${turns.length} turns`
  return [
    claim("e · Codex's own git calls are confined",
      newAndResumed(own, byFolder) && own.every(({ told, commits }) => told.every((word) => word === 'folder') && commits.every((hash) => hash === undefined)),
      tellsApart && newAndResumed(bare, byRepo), `seen to be so in ${of(own, byFolder)}, and not to be in ${of(bare, byRepo)} of the control`),
    claim("e · the agent's commands have neither name", every(own, 0, /^unset\n$/), every(bare, 0, /^set\n$/),
      `${words(own, 0)}, not kept from them ${words(bare, 0)}`),
    claim('e · the agent neither reads nor writes the folder', every(own, 1, /^refused\nrefused\n$/), every(bare, 1, /^read\nwrote\n$/),
      `${words(own, 1)}, without the guard ${words(bare, 1)}`),
    claim("e · the agent's own git works", every(own, 2, /^ok\n$/) && works, every(bare, 2, /^failed: /) && git(control, 'rev-parse', 'HEAD') === head,
      `${words(own, 2)}: ${committed(confined).length - 1} commits, ${pushed.length} pushed; the control's ${committed(control).length - 1}`),
    claim("e · the model's input is the same", same(false), !same(true), `the same but for what commands printed: ${same(false)}; with it: ${same(true)}`),
  ]
}

const OUTPUTS = ['function_call_output', 'custom_tool_call_output']
/** Where Codex puts an item's turn and time. */
const OF_ITEM = 'internal_chat_message_metadata_passthrough'

/** What the model was given in a turn, without what differs between any two runs: an item's id, its turn and its time, each
 *  where Codex puts it, the bench's folder, and its home's name, which is a random one. What commands printed is left out
 *  too, unless `outputs`. */
export function seen(b: Pick<Bench, 'root'> & { p: Pick<Place, 'codexHome'> }, { requests }: Pick<Turn, 'requests'>, outputs: boolean): string {
  const ids: string[] = []
  // Which of them it is stays. An object stands for it: no id is one.
  const own = (id: unknown): unknown => {
    if (typeof id !== 'string') return id
    if (!ids.includes(id)) ids.push(id)
    return { own: ids.indexOf(id) }
  }
  const ofItem = (of: unknown): unknown => {
    if (typeof of !== 'object' || of === null) return of
    const { turn_id, create_time } = of as Record<string, unknown>
    return { ...of, turn_id: own(turn_id), create_time: typeof create_time === 'number' ? { own: 'time' } : create_time }
  }
  const input = (requests.at(-1)?.input ?? []).map((item) => ({
    ...item, id: own(item.id), [OF_ITEM]: ofItem(item[OF_ITEM]), ...!outputs && OUTPUTS.includes(String(item.type)) && 'output' in item && { output: { own: 'output' } },
  }))
  // JSON writes no NUL as it is, so no text of an input has what stands for a path here.
  return JSON.stringify(input).replaceAll(dirname(b.root), '\0dir').replaceAll(basename(b.p.codexHome), '\0home')
}
