/**
 * The agent browser on the real daemon (services/agentBrowser.ts), with a fake `podman` first on the fixture's PATH and
 * in its login shell, checked to be the one the daemon finds before it starts, and run only where no Podman sits at an
 * installer's path, the daemon's fallback: the real Podman is never run here, another process may be using it.
 *
 * The person starts and stops an agent's browser from its chat (`agent_browser_start`, `_stop`), and the agent drives it
 * with `harness browser <command>` from its own pane (docs/superpowers/specs/2026-11-11-browser-from-chat-design.md).
 * The agent also starts and stops its own: any command starts it, `harness browser stop` stops it, and each reply while
 * it is not ready names the fix, which it runs from its pane, until its person's Stop holds it off
 * (docs/plans/2026-12-10-agent-browser-from-help-design.md). The fake's mode file puts Podman in each state the agent
 * fixes, and the agent's commands change it as they would the real one.
 * The command runs as an agent's shell tool runs it: a child of the engine in the agent's pane, so its parents prove the
 * pane. A browser left on follows its agent through a restart, a stop and a resume, and a daemon restart, and moves with
 * its pane to the agent typed there after it; its purge removes its container, volume, network and proxy secret; and
 * the service failing costs the agent nothing. A window watches it through a stream the browser's own process runs
 * (services/agentBrowser/streams.ts), which the core only passes on: its bytes both ways, its close, and what the
 * window is told when that process dies.
 */
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { notReadyLine } from '../src/agentClient/browser.js'
import { browserAssetsHash } from '../src/services/agentBrowser/assets.js'
import { imageTag } from '../src/services/agentBrowser/image.js'
import { READY_LINE } from '../src/services/agentBrowser/notices.js'
import { installedPaths } from '../src/services/agentBrowser/podman.js'
import { alive } from '../src/testing/spawnedRuns.js'
import { TerminalBinaryKind } from '../src/lib/terminalBinary.js'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, fakeEngineShim, IsolatedDaemon, until } from './harness/daemon.js'

const GiB = 1024 ** 3

/**
 * A `podman` that logs each argv as a line (the agent's own commands as `agent: <argv>`) and answers what a browser's
 * start asks, as Podman is in its mode file (`PodmanMode`, read at each call). Its machine commands change that file as
 * they would the real machine: `init` makes one, `start` runs a stopped one and gets Podman answering, `stop` stops
 * it, and `set --memory` gives it memory, on a stopped machine only. While Podman is down, or on macOS no machine runs,
 * every call but a machine command fails. `build` fails, waits for `<root>/build-release`, or builds; `ps` lists the
 * browsers of the daemon's other agents that the mode says run. `events` logs `events pid <pid>` before it waits, and streams
 * nothing. Its exec of the tool server (browser-tools.mjs) answers each line as the real one does: a snapshot with
 * [TREE], a screenshot with [SHOT], and the window with the size it was asked for. Its exec of the pipe to a browser's
 * screen (`socat`) logs which process started it, sends the server's banner, then sends back every byte it is sent, and
 * logs `pipe ended` when it ends.
 */
function writeFakePodman(daemon: IsolatedDaemon): string {
  const calls = join(daemon.root, 'podman-calls.log')
  const image = `localhost/${imageTag(browserAssetsHash(), new Date())}`
  const shot = join(daemon.root, 'shot.jpg')
  writeFileSync(shot, SHOT)
  const script = `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const line = args.join(' ')
fs.appendFileSync(${JSON.stringify(calls)}, (process.env.HARNESS_E2E_PODMAN_BY === 'agent' ? 'agent: ' : '') + line + '\\n')
const MODE = ${JSON.stringify(modeFile(daemon))}
const read = () => { try { return { ...${JSON.stringify(HEALTHY)}, ...JSON.parse(fs.readFileSync(MODE, 'utf8')) } } catch { return ${JSON.stringify(HEALTHY)} } }
// Whole, under a name of its own: the test and the daemon's other calls read it meanwhile.
const save = (changed) => { fs.writeFileSync(MODE + '.' + process.pid, JSON.stringify(changed)); fs.renameSync(MODE + '.' + process.pid, MODE) }
const fail = (why) => { process.stderr.write('Error: ' + why + '\\n'); process.exitCode = 125 }
const mode = read()
if (args[0] === 'machine') {
  const [verb, ...rest] = args.slice(1)
  const names = []
  let memory
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--memory') memory = Number(rest[++i])
    else if (rest[i].startsWith('--')) i++
    else names.push(rest[i])
  }
  // The one named, else the default, as Podman picks it.
  const machine = names[0] ? mode.machines.find((m) => m.Name === names[0])
    : mode.machines.find((m) => m.Default) ?? (mode.machines.length === 1 ? mode.machines[0] : undefined)
  if (verb === 'list') process.stdout.write(JSON.stringify(mode.machines))
  else if (verb === 'init') {
    const name = names[0] ?? ${JSON.stringify(MACHINE)}
    if (mode.machines.some((m) => m.Name === name)) return fail(name + ': VM already exists')
    mode.machines.push({ Name: name, Default: mode.machines.length === 0, Running: false })
    // Podman's own default is 2 GB.
    mode.memoryGiB = (memory ?? 2048) / 1024
    save(mode)
  } else if (!machine) return fail((names[0] ?? ${JSON.stringify(MACHINE)}) + ': VM does not exist')
  else if (verb === 'start') {
    // As Podman does (exit 125), so a running machine that stopped answering takes a stop first.
    if (machine.Running) return fail(machine.Name + ': VM already running or starting')
    machine.Running = true
    mode.down = false
    save(mode)
  } else if (verb === 'stop') {
    machine.Running = false
    save(mode)
  } else if (verb === 'set') {
    if (machine.Running) return fail('unable to change settings unless vm is stopped')
    if (memory) mode.memoryGiB = memory / 1024
    save(mode)
  } else return fail('machine ' + verb + ' is not faked')
  return
}
if (mode.down || (process.platform === 'darwin' && !mode.machines.some((m) => m.Running))) return fail('Cannot connect to Podman')
if (args[0] === 'events') {
  fs.appendFileSync(${JSON.stringify(calls)}, 'events pid ' + process.pid + '\\n')
  setInterval(() => {}, 1 << 30)
  return
}
if (args[0] === 'exec' && args.at(-1) === '/opt/harness-browser/browser-tools.mjs') {
  const answers = {
    browser_snapshot: () => ({ content: [{ type: 'text', text: ${JSON.stringify(TREE)} }] }),
    browser_screenshot: () => ({ content: [{ type: 'image', data: fs.readFileSync(${JSON.stringify(shot)}).toString('base64'), mimeType: 'image/jpeg' }] }),
  }
  require('node:readline').createInterface({ input: process.stdin }).on('line', (text) => {
    const { id, method, params } = JSON.parse(text)
    const result = method === 'window' ? { width: params.width, height: params.height }
      : method === 'tools/call' && answers[params.name] ? answers[params.name]() : null
    process.stdout.write(JSON.stringify(result ? { jsonrpc: '2.0', id, result } : { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }) + '\\n')
  })
  return
}
if (args[0] === 'exec' && args.at(-1) === 'TCP:127.0.0.1:5900') {
  fs.appendFileSync(${JSON.stringify(calls)}, 'pipe started by ' + process.ppid + '\\n')
  let ended = false
  const end = () => {
    if (!ended) fs.appendFileSync(${JSON.stringify(calls)}, 'pipe ended\\n')
    ended = true
    process.exit(0)
  }
  process.on('SIGTERM', end)
  process.stdin.on('end', end)
  process.stdin.on('data', (chunk) => process.stdout.write(chunk))
  process.stdout.write('RFB 003.008\\n')
  return
}
if (args[0] === 'info') process.stdout.write(JSON.stringify({ version: { Version: mode.version }, host: { memTotal: mode.memoryGiB * ${GiB} } }))
else if (args[0] === 'images') process.stdout.write(JSON.stringify(mode.image ? [{ Names: [${JSON.stringify(image)}], Created: 1, Containers: 0 }] : []))
else if (args[0] === 'build') {
  // Read again: the mode may have changed while it was held.
  const built = () => save({ ...read(), image: true })
  if (mode.build === 'fail') {
    process.stdout.write('E: Unable to locate package chromium\\n')
    process.stderr.write('Error: building at STEP "RUN apt-get install": exit status 100\\n')
    process.exitCode = 1
  } else if (mode.build === 'hold') {
    const held = setInterval(() => { if (fs.existsSync(${JSON.stringify(join(daemon.root, 'build-release'))})) { clearInterval(held); built() } }, 50)
  } else built()
} else if (args[0] === 'ps') {
  // Labelled with the daemon its filter names: the daemon's own listing reads them as its other agents' browsers.
  const filtered = args.find((arg) => arg.startsWith('label=harness.daemon='))?.slice('label=harness.daemon='.length)
  process.stdout.write(JSON.stringify(Array.from({ length: mode.others }, (_, n) => ({
    Names: ['harness-browser-other-' + n], Image: ${JSON.stringify(image)}, State: 'running', ExitCode: 0,
    Labels: { 'harness.agent': 'other-' + n, ...(filtered ? { 'harness.daemon': filtered } : {}) },
  }))))
}
`
  const bin = join(daemon.root, 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'podman'), script, { mode: 0o755 })
  // The daemon finds podman through the login shell (podman.ts), and on macOS that shell's /etc/zprofile puts
  // /etc/paths.d, with the real /opt/podman/bin, ahead of the daemon's PATH. The fixture's own rc files put the fake
  // first again, after every system file, for zsh and bash alike.
  for (const rc of ['.zshrc', '.bashrc']) appendFileSync(join(daemon.root, 'home', rc), `export PATH='${bin}':"$PATH"\n`)
  // The fixture links the worker's own podman into its tools (src/testing/testPath.ts): on a developer's Mac, the
  // person's, its machine running their containers. Gone, so no lookup finds it behind the fake, and the login shell is
  // asked as the daemon asks it, before the daemon starts.
  rmSync(join(daemon.root, 'tools', 'podman'), { force: true })
  const found = execFileSync(daemon.env.SHELL!, ['-lic', 'command -v podman'], { env: daemon.env, encoding: 'utf8' })
  expect(found.trim().split('\n').at(-1), 'the podman the daemon finds').toBe(join(bin, 'podman'))
  // The daemon's own ask gives up after 5 s (lib/tmuxOnPath.ts), as it may under load, and then runs the Podman at an
  // installer's path: here, the person's own. Refused rather than skipped, so a run that proves nothing is never green.
  const installed = installedPaths(process.platform).filter((path) => existsSync(path))
  expect(installed, 'a real Podman the daemon falls back to when its login shell is slow: this e2e does not run beside one').toEqual([])
  appendFileSync(calls, '')
  return calls
}

/**
 * What the fake `podman` answers, read from `<root>/podman-mode.json` at each call: Podman as a person's computer may have
 * it. The agent's fixes change it as they would the real one (`machine set`, `init`, `start`, `stop`), so does the image's
 * build, and the test changes it as the person would.
 */
interface PodmanMode {
  /** What `info` says the machine has, or on Linux the computer. */
  memoryGiB: number
  version: string
  /** Not answering: every call but `machine …` fails. */
  down: boolean
  /** macOS's machines, as `machine list` gives them: with none running, every call but `machine …` fails there. */
  machines: Array<{ Name: string; Default: boolean; Running: boolean }>
  /** Whether the browser's image is built. */
  image: boolean
  /** `build` fails, waits for `<root>/build-release`, or builds at once. */
  build: 'ok' | 'fail' | 'hold'
  /** How many browsers of this daemon's other agents run: `ps` lists them. */
  others: number
}

const MACHINE = 'podman-machine-default'
const HEALTHY: PodmanMode = { memoryGiB: 8, version: '5.8.1', down: false, machines: [{ Name: MACHINE, Default: true, Running: true }], image: true, build: 'ok', others: 0 }

const modeFile = (d: IsolatedDaemon) => join(d.root, 'podman-mode.json')

/** Podman changed, by the test or the person: written whole, so the fake never reads half a file. */
function setMode(d: IsolatedDaemon, change: Partial<PodmanMode>): void {
  const mode = existsSync(modeFile(d)) ? JSON.parse(readFileSync(modeFile(d), 'utf8')) as PodmanMode : HEALTHY
  writeFileSync(`${modeFile(d)}.part`, JSON.stringify({ ...mode, ...change }))
  renameSync(`${modeFile(d)}.part`, modeFile(d))
}

const PLAIN_NAME = '[A-Za-z0-9][A-Za-z0-9_.-]{0,63}'

/** Every command a reply may name, the agent's to run or, with `sudo`, its person's: any other fails the test. */
const AGENT_COMMANDS = [
  'podman ps', 'podman info', `podman machine (stop|start)( ${PLAIN_NAME})?`,
  `podman machine set --memory 4096( ${PLAIN_NAME})?`, `podman machine init --memory 4096( ${PLAIN_NAME})?`,
  'brew install podman', 'brew upgrade podman', 'sudo (apt|dnf) install podman',
].map((command) => new RegExp(`^${command}$`))

/** The commands a reply names, as the agent reads them: each in backticks, split on ` && `. */
function agentFixes(reply: string): string[][] {
  const chains = [...reply.matchAll(/`([^`]+)`/g)].map(([, text]) => text!.split(' && '))
  for (const command of chains.flat()) expect(AGENT_COMMANDS.some((allowed) => allowed.test(command)), `a command the reply gave: ${command}`).toBe(true)
  return chains
}

const runFile = promisify(execFile)

/**
 * The agent runs each chain as its shell would, up to a command that fails. Podman's commands run the fake by its own
 * path, never through PATH, which finds the person's Podman on a developer's Mac, and the fake notes them as the agent's.
 * There is no "no Podman" mode (it is proved in the service's and Podman's specs), so `brew install podman` finds it
 * installed; `brew upgrade podman` brings it to the version a person's would. A `sudo` command is the person's, run in
 * their own terminal (PERSON_FIXES), never the agent's.
 */
async function runFixes(d: IsolatedDaemon, chains: string[][]): Promise<void> {
  for (const chain of chains) {
    for (const command of chain) {
      const [tool, ...args] = command.split(' ')
      if (tool === 'sudo') continue
      if (tool === 'brew') {
        if (args[0] === 'upgrade') setMode(d, { version: HEALTHY.version })
        continue
      }
      const ran = await runFile(join(d.root, 'bin', 'podman'), args, { env: { HARNESS_E2E_PODMAN_BY: 'agent' } }).then(() => true, () => false)
      if (!ran) break
    }
  }
}

/** Where the engine in [pane] takes the commands it runs (`writePaneRunner`). */
const commandsOf = (d: IsolatedDaemon, pane: string) => join(d.root, 'pane-commands', pane.replace(/\W/g, ''))

/**
 * The fake Claude Code, which also runs shell commands as an agent's shell tool does: a child of the engine, in its pane.
 * An agent's pane runs its engine, not a prompt, so a command is handed over as a file (`<id>.cmd`) in its pane's
 * folder, and its exit code and output come back as `<id>.json`. Only an engine in a pane takes them: the daemon's
 * probes of `claude` run in none.
 */
function writePaneRunner(d: IsolatedDaemon): void {
  const engine = fakeEngineShim('claude', { ...d.engineConfig })
  const runner = `
{
  const fs = require('node:fs')
  const { join } = require('node:path')
  const { spawn } = require('node:child_process')
  const pane = process.env.TMUX_PANE
  if (pane && process.stdin.isTTY) {
    const folder = join(${JSON.stringify(join(d.root, 'pane-commands'))}, pane.replace(/\\W/g, ''))
    fs.mkdirSync(folder, { recursive: true })
    const run = (id) => {
      const taken = join(folder, id + '.taken')
      const child = spawn('/bin/sh', ['-c', fs.readFileSync(taken, 'utf8')], { stdio: ['ignore', 'pipe', 'pipe'] })
      let out = '', err = ''
      child.stdout.on('data', (chunk) => { out += chunk })
      child.stderr.on('data', (chunk) => { err += chunk })
      child.on('close', (code) => {
        fs.writeFileSync(join(folder, id + '.part'), JSON.stringify({ code, out, err }))
        fs.renameSync(join(folder, id + '.part'), join(folder, id + '.json'))
      })
    }
    setInterval(() => {
      for (const name of fs.readdirSync(folder)) {
        if (!name.endsWith('.cmd')) continue
        const id = name.slice(0, -4)
        // Taken once: an engine that restarts in the same pane never runs a command twice.
        try { fs.renameSync(join(folder, name), join(folder, id + '.taken')) } catch { continue }
        run(id)
      }
    }, 100).unref()
  }
}
`
  const [shebang, ...rest] = engine.split('\n')
  writeFileSync(join(d.root, 'bin', 'claude'), [shebang, runner, ...rest].join('\n'), { mode: 0o755 })
}

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

/** `harness <args>` run by the agent in its own pane, from the run's bundle or the sources: its exit code and output. */
async function inPane(d: IsolatedDaemon, client: LocalClient, agentId: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  const pane = String((await row(client, agentId))?.tmuxPane ?? '')
  expect(pane, 'the agent\'s pane').toMatch(/^%\d+$/)
  const folder = commandsOf(d, pane)
  mkdirSync(folder, { recursive: true })
  const bundle = process.env.E2E_BUNDLE_PATH
  const harness = [process.execPath, ...(bundle ? [bundle] : ['--import', 'tsx', 'src/cli.ts']), ...args]
  const id = randomUUID()
  writeFileSync(join(folder, `${id}.part`), `cd ${quote(CLI_ROOT)} && exec ${harness.map(quote).join(' ')}`)
  renameSync(join(folder, `${id}.part`), join(folder, `${id}.cmd`))
  return until(`harness ${args.join(' ')} to end in the agent's pane`, () => {
    try { return JSON.parse(readFileSync(join(folder, `${id}.json`), 'utf8')) as { code: number; out: string; err: string } } catch { return null }
  }, 120_000, 100)
}

const row = async (client: LocalClient, agentId: string) =>
  ((await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true })).agents)
    .find((agent) => agent.id === agentId)

const ready = (client: LocalClient, agentId: string, what: string) =>
  until(what, async () => (await row(client, agentId))?.browser?.state === 'ready' || null, 60_000, 250)

async function newAgent(daemon: IsolatedDaemon, client: LocalClient, name: string, extra: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const cwd = join(daemon.projectsDir, name)
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true, ...extra }, 60_000)
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  return created.agent
}

/**
 * A daemon with the fake `podman` and the engine that runs commands in its pane, and a client of it. [onFailed] is handed
 * what a failed test prints: the test's own by default; a daemon several tests share hands it to each of them.
 */
async function started(onDaemon: (d: IsolatedDaemon) => void, options: Parameters<typeof IsolatedDaemon.create>[0] = {},
  onFailed: (print: () => void) => void = (print) => onTestFailed(print)) {
  const d = await IsolatedDaemon.create(options)
  onDaemon(d)
  const calls = writeFakePodman(d)
  // The last read of the calls, for a failed test whose root is gone by then.
  let read = ''
  const log = () => (read = readFileSync(calls, 'utf8')).split('\n').filter(Boolean)
  onFailed(() => {
    try { log() } catch { /* its root is gone: the last read */ }
    console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}\n---- podman calls\n${read}`)
  })
  writePaneRunner(d)
  await d.start()
  const client = await LocalClient.connect(d)
  return { d, client, log }
}

const HELD_LINE = 'Your person stopped your browser. Ask them to start it: Browser in your chat.'
/** How every reply while the browser readies ends: the agent runs its command again. */
const AGAIN = 'Run this command again.'
const darwin = process.platform === 'darwin'
/** What the agent reads for a `NOT_READY` reply: only this computer's fix, as the CLI prints it here. */
const lineOf = (reply: Record<string, unknown>) => notReadyLine(reply, process.platform)
/** The lines of a browser that readies: it starts, or its measure of Podman outlasted the command's wait. */
const READYING = [lineOf({ state: 'starting' }), lineOf({ state: 'starting', step: 'checking_podman' })]

/**
 * A reply whose fix is the person's, or that names no command that fixes it: the person fixes Podman, in the mode file.
 * On macOS the agent's own commands fix every state but the limit.
 */
const PERSON_FIXES: Array<[reply: Record<string, unknown>, fix: Partial<PodmanMode>]> = [
  [{ state: 'browser_limit' }, { others: 0 }],
  ...(darwin ? [] : [
    [{ state: 'podman_down' }, { down: false }],
    [{ state: 'podman_old' }, { version: HEALTHY.version }],
    [{ state: 'podman_memory' }, { memoryGiB: HEALTHY.memoryGiB }],
  ] satisfies Array<[Record<string, unknown>, Partial<PodmanMode>]>),
]

/** Once the browser's frame has moved on from readying, to ready or a failure: a command then reads what it is now. */
const movedOn = (client: LocalClient, agentId: string) => until('the browser to be ready or failed', async () => {
  const state = (await row(client, agentId))?.browser?.state
  return state === 'ready' || state === 'failed' || null
}, 60_000, 250)

/**
 * The agent's way to a ready browser, from the replies alone: its command; the fix the reply names, run by the agent or
 * made by its person; the command again, once the frame moved on when it said to (never a fixed sleep); at most 12 times.
 * What it read on the way, in order.
 */
async function readied(d: IsolatedDaemon, client: LocalClient, agentId: string): Promise<string[]> {
  const read: string[] = []
  for (let n = 0; n < 12; n++) {
    const reply = await inPane(d, client, agentId, ['browser', 'snapshot'])
    if (reply.code === 0) {
      expect(reply.out).toBe(`${TREE}\n`)
      return read
    }
    expect(reply, JSON.stringify(reply)).toMatchObject({ code: 1, out: '' })
    const line = reply.err.trimEnd()
    read.push(line)
    if (line.endsWith(AGAIN)) {
      await movedOn(client, agentId)
      continue
    }
    await runFixes(d, agentFixes(line))
    const person = PERSON_FIXES.find(([state]) => lineOf(state) === line)
    if (person) setMode(d, person[1])
  }
  throw new Error(`no ready browser after 12 commands; the agent read:\n${read.join('\n')}`)
}

/** The lines that name what is wrong, without those that only say it readies. */
const fixLines = (read: string[]) => read.filter((line) => !line.endsWith(AGAIN))

/** What the daemon itself ran of the machine commands Harness never runs; the agent's own are noted `agent: `. */
const machineChanges = (log: () => string[]) => log().filter((line) => /^machine (set|init|rm|stop)\b/.test(line))

/** This daemon's agent browser processes: started by its own master, by the pid it logged, and still its child. */
function browserPids(d: IsolatedDaemon): number[] {
  return d.servicePids('agentBrowser')
}

/** A stream's screen bytes, as the Desktop's page reads them: `take(n)` resolves with the next `n`, in order. */
function screenOf(client: LocalClient, streamId: string): (n: number) => Promise<Buffer> {
  let buffered = Buffer.alloc(0)
  let since = client.binaries.length
  return async (n) => {
    while (buffered.length < n) {
      const frame = await client.waitForBinary((f) => f.kind === TerminalBinaryKind.browser && f.streamId === streamId, 30_000, `${n} bytes of the stream`, since)
      since = client.binaries.indexOf(frame) + 1
      buffered = Buffer.concat([buffered, frame.bytes])
    }
    const taken = buffered.subarray(0, n)
    buffered = buffered.subarray(n)
    return taken
  }
}

/** What the fake tool server's snapshot answers. */
const TREE = '- main [ref=e1]:\n  - button "Sign in" [ref=e7]'

/** A JPEG of 1 MiB, its bytes not all the same, as the fake tool server's screenshot. */
const SHOT = (() => {
  const bytes = Buffer.alloc(1024 ** 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + (i >> 8)) & 0xff
  bytes.set([0xff, 0xd8, 0xff, 0xe0], 0)
  bytes.set([0xff, 0xd9], bytes.length - 2)
  return bytes
})()

describe('the agent browser on the real daemon', () => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })

  it('a plain agent: the app starts its browser, the agent drives it, the person stops it, and a delete removes it', async () => {
    const { d, client, log } = await started((created) => { daemon = created })
    const agent = await newAgent(d, client, 'plain')
    const name = `harness-browser-${agent.id}`
    const bound = await until('the agent to bind its conversation', async () => {
      const found = await row(client, agent.id)
      return found?.sessionId && found.tmuxPane ? found : null
    }, 45_000, 250)
    expect(bound.browser).toBeUndefined()

    // The person's Start, as the app sends it.
    expect(await client.request('agent_browser_start', { agentId: agent.id }, 60_000)).toMatchObject({ ok: true })
    await ready(client, agent.id, 'the browser to be ready in its frame')
    expect(log().some((line) => line.startsWith('create ') && line.includes(`--name ${name} `))).toBe(true)

    // The agent drives it from its own pane.
    const snapshot = await inPane(d, client, agent.id, ['browser', 'snapshot'])
    expect(snapshot, JSON.stringify(snapshot)).toMatchObject({ code: 0, out: `${TREE}\n` })
    // A screenshot past the local socket's 512 KiB request limit: the whole JPEG, byte for byte, in a file.
    const shot = await inPane(d, client, agent.id, ['browser', 'screenshot'])
    expect(shot.code, JSON.stringify({ ...shot, out: shot.out.slice(0, 400) })).toBe(0)
    const path = shot.out.trim()
    expect(path).toMatch(/\/browser\/shot-\d{8}-\d{6}-\d{3}\.jpg$/)
    expect(readFileSync(path).equals(SHOT)).toBe(true)
    // In the daemon's root, which goes with the test: the agent's TMPDIR is the daemon's, and none is left in the worker's.
    expect(path.startsWith(`${d.root}/`), path).toBe(true)
    expect(existsSync(join(tmpdir(), 'browser', basename(path)))).toBe(false)
    // The panel's size, at 1:1: Chrome's window is the panel's, held only to the browser's screen (#4141, which left
    // this line asking for the smallest window it took away; nightly e2e on main failed it since).
    expect(await client.request('agent_browser_window', { agentId: agent.id, width: 800, height: 500 }, 30_000)).toMatchObject({ width: 800, height: 500 })
    expect(await client.request('agent_browser_window', { agentId: agent.id, width: 4000, height: 500 }, 30_000)).toMatchObject({ width: 1080, height: 500 })

    // The person's Stop: the browser goes from the frame, and its login stays.
    expect(await client.request('agent_browser_stop', { agentId: agent.id }, 60_000)).toMatchObject({ ok: true })
    await until('the frame to have no browser', async () => (await row(client, agent.id))?.browser === undefined || null, 30_000, 250)
    await until('its container to be removed', () => log().includes(`rm --force --time 10 ${name}`) || null, 30_000, 250)
    expect(log().filter((line) => line.startsWith('volume rm'))).toEqual([])
    // It holds: the agent's command starts nothing until the person's Start (#5080).
    const off = await inPane(d, client, agent.id, ['browser', 'snapshot'])
    expect(off).toMatchObject({ code: 4, out: '', err: `${HELD_LINE}\n` })

    // Started again, with the backend unreachable.
    const before = log().length
    expect(await client.request('agent_browser_start', { agentId: agent.id }, 60_000)).toMatchObject({ ok: true })
    await ready(client, agent.id, 'the browser to be ready again')
    expect(log().slice(before).some((line) => line.startsWith(`create `) && line.includes(`--name ${name}`))).toBe(true)

    // A turn first, as agentBrowserPodman.e2e.ts takes before its stop: until one ends, the fake engine's conversation
    // has no opening, and a purge is held (IDENTITY_UNAVAILABLE, retryable).
    const createdAt = Date.parse(agent.createdAt)
    await client.turn(agent.id, 'One turn before the purge')
    const purging = log().length
    const review = await client.request('agent_purge', { agentId: agent.id, sessionId: bound.sessionId, createdAt, mode: 'inspect' }, 60_000)
    expect(review.error, JSON.stringify(review)).toBeUndefined()
    const deleted = await client.request('agent_purge', { agentId: agent.id, sessionId: bound.sessionId, createdAt, mode: 'delete', reviewId: review.reviewId }, 90_000)
    expect(deleted, JSON.stringify(deleted)).toMatchObject({ deleted: true })
    await until('its container, volume, network and secret to be removed', () => {
      const lines = log().slice(purging)
      return [`rm --force --time 10 ${name}`, `network rm ${name}`, `volume rm ${name}`, `secret rm harness-proxy-${agent.id}`]
        .every((line) => lines.includes(line)) || null
    }, 30_000, 250)
    client.close()
  })

  it('an older Desktop\'s browser:true still gives a browser', async () => {
    const { d, client, log } = await started((created) => { daemon = created })
    const agent = await newAgent(d, client, 'with-browser', { browser: true })
    await ready(client, agent.id, 'the browser to be ready in its frame')
    expect(log().some((line) => line.startsWith(`create --memory 2g --cpus 2 --pids-limit 512 --shm-size 1g --name harness-browser-${agent.id} `))).toBe(true)
    // Its settings never ride the frame.
    expect(JSON.stringify(await row(client, agent.id))).not.toContain('proxy')
    // The state file is the person's alone.
    expect(existsSync(join(d.dataDir, 'agent-browser.json'))).toBe(true)
    client.close()
  })

  it('a browser left on follows its agent', async () => {
    const { d, client: first, log } = await started((created) => { daemon = created })
    let client = first
    const agent = await newAgent(d, client, 'follows')
    const name = `harness-browser-${agent.id}`
    await until('the agent to bind its conversation', async () => (await row(client, agent.id))?.sessionId || null, 45_000, 250)
    expect(await client.request('agent_browser_start', { agentId: agent.id }, 60_000)).toMatchObject({ ok: true })
    await ready(client, agent.id, 'the browser to be ready')
    // A turn first: until one ends, the fake engine's conversation has no opening, and Stop Harness is held
    // (IDENTITY_UNAVAILABLE, retryable).
    await client.turn(agent.id, 'One turn before the stop')

    // The engine restarts: the browser stays as it is.
    let mark = log().length
    expect((await client.request('agent_restart', { agentId: agent.id }, 90_000)).error).toBeUndefined()
    await until('the agent to run again', async () => {
      const found = await row(client, agent.id)
      return found?.status === 'active' && found.sessionId && found.browser?.state === 'ready' ? found : null
    }, 60_000, 250)
    expect(log().slice(mark).filter((line) => line.startsWith('rm --force'))).toEqual([])

    // Stop Harness: its container goes, its login stays, and the agent is listed stopped.
    mark = log().length
    expect((await client.request('agent_delete', { agentId: agent.id }, 60_000)).error).toBeUndefined()
    await until('the agent to be stopped', async () => (await row(client, agent.id))?.status === 'stopped' || null, 60_000, 250)
    await until('its container to be removed', () => log().slice(mark).includes(`rm --force --time 10 ${name}`) || null, 30_000, 250)
    expect(log().filter((line) => line.startsWith('volume rm'))).toEqual([])

    // Resumed, its browser comes back with it, with no Start.
    mark = log().length
    expect((await client.request('agent_resume', { agentId: agent.id }, 90_000)).error).toBeUndefined()
    await ready(client, agent.id, 'the browser to come back with its agent')
    expect(log().slice(mark).some((line) => line.startsWith('create ') && line.includes(`--name ${name}`))).toBe(true)

    // The daemon restarts: the browser is attached again.
    client.close()
    mark = log().length
    await d.restart()
    client = await LocalClient.connect(d)
    await ready(client, agent.id, 'the browser to be ready after the daemon restarted')
    expect(log().slice(mark).some((line) => line.startsWith('create ') && line.includes(`--name ${name}`))).toBe(true)
    client.close()
  })

  // Decision 19: the person quits the engine and types it again in the same pane, a new agent there.
  it('the browser moves with its pane', async () => {
    const { d, client, log } = await started((created) => { daemon = created })
    const agent = await newAgent(d, client, 'moves')
    const name = `harness-browser-${agent.id}`
    const bound = await until('the agent to bind its conversation', async () => {
      const found = await row(client, agent.id)
      return found?.sessionId && found.tmuxPane ? found : null
    }, 45_000, 250)
    const pane = String(bound.tmuxPane)
    expect(await client.request('agent_browser_start', { agentId: agent.id }, 60_000)).toMatchObject({ ok: true })
    await ready(client, agent.id, 'the browser to be ready')
    // A turn first: until one ends, the fake engine's conversation has no opening, and its resume below is held.
    await client.turn(agent.id, 'One turn before the exit')

    // The engine quits in its pane: the pane is a shell under a new id, and its browser stops.
    const gone = client.next((frame) => frame.type === 'agent_deleted' && frame.payload?.agentId === agent.id, 45_000, 'agent_deleted (the engine)')
    await d.tmux.run('send-keys', '-t', pane, '-l', '!exit')
    await d.tmux.run('send-keys', '-t', pane, 'Enter')
    const successor = (await gone).payload?.successor as string | undefined
    expect(successor, 'the shell that keeps the pane').toBeTruthy()
    await until('its container to be removed', () => log().includes(`rm --force --time 10 ${name}`) || null, 30_000, 250)
    await until('the shell to be up', async () => (await d.capture(pane)).includes('This pane is a shell now') || null, 30_000, 250)

    // The engine typed again there: the pane's new agent has the browser, with no Start.
    const mark = log().length
    await d.tmux.run('send-keys', '-t', pane, '-l', 'claude')
    await d.tmux.run('send-keys', '-t', pane, 'Enter')
    await ready(client, successor!, 'the browser to come back on the pane\'s new agent')
    const lines = log().slice(mark)
    expect(lines.some((line) => line.startsWith('create ') && line.includes(`--name ${name} --label harness.agent=${successor} `)), lines.join('\n')).toBe(true)
    expect(log().filter((line) => line.startsWith('volume rm'))).toEqual([])
    const browsers = (JSON.parse(readFileSync(join(d.dataDir, 'agent-browser.json'), 'utf8')) as { browsers: Record<string, { profile?: string }> }).browsers
    expect(Object.keys(browsers)).toEqual([successor])
    expect(browsers[successor!]?.profile).toBe(agent.id)
    const snapshot = await inPane(d, client, successor!, ['browser', 'snapshot'])
    expect(snapshot, JSON.stringify(snapshot)).toMatchObject({ code: 0, out: `${TREE}\n` })
    await until('the ready line in the pane', async () => (await d.capture(pane)).includes(READY_LINE) || null, 45_000, 250)

    // The agent that ended keeps no browser: resumed, it has none, and the pane's agent keeps its own.
    expect((await row(client, agent.id))?.status).toBe('stopped')
    expect((await client.request('agent_resume', { agentId: agent.id }, 90_000)).error).toBeUndefined()
    const resumed = await until('the agent that ended to run again', async () => {
      const found = await row(client, agent.id)
      return found?.status === 'active' && found.sessionId ? found : null
    }, 60_000, 250)
    expect(resumed.browser).toBeUndefined()
    expect((await row(client, successor!))?.browser).toMatchObject({ state: 'ready' })
    client.close()
  })

  // The stream is the agent browser's own, in its process (services/agentBrowser/streams.ts): the core passes a
  // window's frames and bytes on, and holds each stream to the window that opened it (core/browserStreams.ts). Until
  // the audit of 2026-11-12 the core started the pipe itself and read the viewer's VNC bytes.
  it('a window watches the browser: its screen comes through, its keys go in, and the pipe ends with the panel, and with the browser\'s process', async () => {
    const { d, client, log } = await started((created) => { daemon = created })
    const agent = await newAgent(d, client, 'watched')
    expect(await client.request('agent_browser_start', { agentId: agent.id }, 60_000)).toMatchObject({ ok: true })
    await ready(client, agent.id, 'the browser to be ready in its frame')
    const pipe = `exec -i harness-browser-${agent.id} socat STDIO TCP:127.0.0.1:5900`
    const count = (line: string) => log().filter((logged) => logged === line).length
    const open = async () => {
      const opened = await client.request<{ streamId?: string; error?: string }>('agent_browser_open', { agentId: agent.id }, 30_000)
      expect(opened.error, JSON.stringify(opened)).toBeUndefined()
      return opened.streamId!
    }
    const closeOf = (streamId: string) => client.next((frame) => frame.type === 'agent_browser_close' && frame.payload?.streamId === streamId, 30_000, 'agent_browser_close')

    const streamId = await open()
    const screen = screenOf(client, streamId)
    // The banner is the pipe's own first word: by then it has run, and logged its start.
    expect((await screen(12)).toString('latin1')).toBe('RFB 003.008\n')
    expect(count(pipe)).toBe(1)
    // Started by the agent browser's process, never by the core: the core runs no command for a browser.
    const starters = log().filter((line) => line.startsWith('pipe started by ')).map((line) => Number(line.slice('pipe started by '.length)))
    expect(starters).toEqual(browserPids(d))
    expect(starters).not.toContain(d.corePid())
    // The panel's bytes reach the pipe, which sends them back: its version, None and a shared ClientInit, then a key
    // (RFC 6143 § 7.1-7.3, § 7.5.4). They are VNC's own, read in the browser's process and never in the core.
    const send = (...bytes: number[]) => client.sendBinary({ kind: TerminalBinaryKind.browser, streamId, seq: 0, bytes: Uint8Array.from(bytes), compressed: false })
    send(...Buffer.from('RFB 003.008\n', 'latin1'))
    expect((await screen(12)).toString('latin1')).toBe('RFB 003.008\n')
    send(1, 1)
    expect([...await screen(2)]).toEqual([1, 1])
    const key = [4, 1, 0, 0, 0, 0, 0, 0x61]
    send(...key)
    expect([...await screen(8)]).toEqual(key)
    // An ack is the stream's, and ends nothing.
    client.send('agent_browser_ack', { streamId, bytes: 34 })

    // The panel closes: it is told so, and the pipe ends.
    const closed = closeOf(streamId)
    client.send('agent_browser_close', { streamId })
    expect((await closed).payload).toMatchObject({ streamId, reason: 'closed' })
    await until('the pipe to end with its panel', () => count('pipe ended') === 1 || null, 15_000, 100)

    // The browser's process dies under a panel: the core tells the panel its stream is gone (`agent`), and the panel
    // opens again once the process is back, on a new pipe. The agent and the core go on.
    const second = await open()
    expect((await screenOf(client, second)(12)).toString('latin1')).toBe('RFB 003.008\n')
    const gone = closeOf(second)
    const before = browserPids(d)
    expect(before).toHaveLength(1)
    // The `podman events` of the process about to die, by the pid the fake logged: the shell that started it became it.
    const watching = log().filter((line) => line.startsWith('events pid ')).map((line) => Number(line.slice('events pid '.length)))
    expect(watching.length).toBeGreaterThan(0)
    for (const pid of before) process.kill(pid, 'SIGKILL')
    expect((await gone).payload).toMatchObject({ streamId: second, reason: 'agent' })
    // The pipe of the process that died ends with it: its stdin closed.
    await until('the dead process\'s pipe to end', () => count('pipe ended') === 2 || null, 15_000, 100)
    // Its `podman events` reads no stdin and ran on, one more after each crash. Checked here, before the daemon closes:
    // the close ends what is left under its root (#4287) and would hide it.
    await until('the dead process\'s podman events to end', () => watching.every((pid) => !alive(pid)) || null, 15_000, 100)
    const third = await until('the stream to open again', async () => {
      const opened = await client.request<{ streamId?: string; error?: string }>('agent_browser_open', { agentId: agent.id }, 30_000)
      return opened.streamId ?? null
    }, 60_000, 500)
    expect(third).not.toBe(second)
    expect((await screenOf(client, third)(12)).toString('latin1')).toBe('RFB 003.008\n')
    expect(count(pipe)).toBe(3)
    expect(d.coresStarted()).toBe(1)
    client.close()
  })

  it('HARNESSD_TEST_FAULTS=agentBrowser: the service crashes and the agent keeps working', async () => {
    const { d, client } = await started((created) => { daemon = created }, { env: { HARNESSD_TEST_FAULTS: 'agentBrowser' } })
    const agent = await newAgent(d, client, 'browser-down', { browser: true })
    // The agent starts and binds as any other, and its frame says nothing of a browser nobody serves.
    const bound = await until('the agent to bind its conversation', async () => {
      const found = await row(client, agent.id)
      return found?.sessionId ? found : null
    }, 45_000, 500)
    expect(bound.browser).toBeUndefined()
    expect(await client.request('agent_browser_available', {}, 60_000)).toMatchObject({ error: 'SERVICE_UNAVAILABLE', service: 'agentBrowser' })
    expect(d.coresStarted()).toBe(1)
    client.close()
  })
})

// One daemon and one agent, in order: the agent gets, stops and starts its own browser through each state Podman can be
// in, from `harness browser --help` and the replies alone (docs/plans/2026-12-10-agent-browser-from-help-design.md).
describe('an agent\'s own browser, from its help and its replies (#5080)', () => {
  let daemon: IsolatedDaemon | undefined
  let d: IsolatedDaemon
  let client: LocalClient | undefined
  let log: () => string[]
  let agentId = ''
  let print = () => {}
  beforeAll(async () => {
    const own = await started((created) => { daemon = created }, {}, (failed) => { print = failed })
    ;({ d, client, log } = own)
    agentId = (await newAgent(d, own.client, 'own')).id
    await until('the agent to bind its conversation', async () => {
      const found = await row(own.client, agentId)
      return found?.sessionId && found.tmuxPane ? found : null
    }, 45_000, 250)
  })
  afterAll(async () => {
    client?.close()
    await daemon?.close()
  })
  beforeEach(({ onTestFailed: failed }) => failed(() => print()))

  const snapshot = () => inPane(d, client!, agentId, ['browser', 'snapshot'])
  const said = (line: string, code = 1) => ({ code, out: '', err: `${line}\n` })
  /** A command that starts the browser says one of [READYING]: under load the measure may outlast its wait. */
  const readying = async () => expect(READYING.map((line) => said(line))).toContainEqual(await snapshot())

  /** The agent's own `harness browser stop`: its browser is off, and its container, network and secret are gone. */
  async function stoppedByAgent(): Promise<void> {
    const mark = log().length
    expect(await inPane(d, client!, agentId, ['browser', 'stop'])).toEqual({ code: 0, out: 'Browser stopped.\n', err: '' })
    await until('its container, network and secret to be removed', () => {
      const lines = log().slice(mark)
      return (lines.includes(`rm --force --time 10 harness-browser-${agentId}`) && lines.includes(`secret rm harness-proxy-${agentId}`)) || null
    }, 30_000, 250)
    await until('the frame to have no browser', async () => (await row(client!, agentId))?.browser === undefined || null, 30_000, 250)
  }

  it('an agent readies its own browser from its help and the replies alone', async () => {
    const help = await inPane(d, client!, agentId, ['browser', '--help'])
    expect(help.code, JSON.stringify(help)).toBe(0)
    expect(help.out).toContain('Before the first start:')
    // Podman's machine at its 2 GB default on macOS; on Linux a Podman older than 4.6, which its person updates.
    setMode(d, darwin ? { memoryGiB: 2 } : { version: '4.3.0' })
    const read = await readied(d, client!, agentId)
    // The first command measured Podman and named the fix in one call, unless under load the measure outlasted its wait.
    const fix = darwin ? lineOf({ state: 'podman_memory', machine: MACHINE }) : lineOf({ state: 'podman_old' })
    expect([fix, ...READYING]).toContain(read[0])
    expect(fixLines(read)).toEqual([fix])
    // The agent looked at what runs first, then gave the machine the browser's memory; Harness changed no machine.
    if (darwin) {
      expect(log().filter((line) => line.startsWith('agent: '))).toEqual(
        ['agent: ps', `agent: machine stop ${MACHINE}`, `agent: machine set --memory 4096 ${MACHINE}`, `agent: machine start ${MACHINE}`])
    }
    expect(machineChanges(log)).toEqual([])
  })

  it('stop turns it off, and the next command starts it again', async () => {
    await stoppedByAgent()
    // Its own stop holds nothing.
    await readying()
    expect(fixLines(await readied(d, client!, agentId))).toEqual([])
  })

  it('each not-ready state names a fix that readies it', async () => {
    // Each from a browser the agent stopped. Podman's answer from before, kept for a minute, may let the first command say
    // it starts; the start then fails on Podman as it is now, and the next command measures it again and names its fix.
    const steps: Array<[mode: Partial<PodmanMode>, lines: string[]]> = [
      // Podman stops answering. On Linux the person makes it answer, on a computer short of memory: measured again then,
      // since a failure came before, and named with no command (exit 1), so the person gives it more.
      darwin
        ? [{ down: true }, [lineOf({ state: 'podman_down', machine: MACHINE })]]
        : [{ down: true, memoryGiB: 2 }, [lineOf({ state: 'podman_down' }), lineOf({ state: 'podman_memory' })]],
      // macOS: Podman with no machine; the agent makes one with the browser's memory.
      ...(darwin ? [[{ machines: [] }, [lineOf({ state: 'needs_setup', cause: 'no_machine' })]] satisfies [Partial<PodmanMode>, string[]]] : []),
      // Another browser of this daemon runs on a machine with room for one: the person stops it.
      [{ memoryGiB: 4, others: 1 }, [lineOf({ state: 'browser_limit' })]],
    ]
    for (const [mode, lines] of steps) {
      await stoppedByAgent()
      setMode(d, mode)
      expect(fixLines(await readied(d, client!, agentId)), JSON.stringify(mode)).toEqual(lines)
    }
    expect(machineChanges(log)).toEqual([])
  })

  it('a failed build is answered, never built again by the agent, and the person\'s Retry builds it', async () => {
    await stoppedByAgent()
    const builds = () => log().filter((line) => line.startsWith('build ')).length
    const before = builds()
    setMode(d, { ...HEALTHY, image: false, build: 'fail' })
    // The command starts it, and the build fails after it answered.
    await readying()
    await movedOn(client!, agentId)
    // The agent's commands say so, and build nothing: only its person's Retry builds it again.
    for (let n = 0; n < 2; n++) expect(await snapshot()).toEqual(said(lineOf({ state: 'image_failed' })))
    expect(builds() - before).toBe(1)

    setMode(d, { build: 'hold' })
    expect(await client!.request('agent_browser_retry', { agentId }, 30_000)).toMatchObject({ ok: true })
    await until('the frame to show the build', async () => (await row(client!, agentId))?.browser?.step === 'building' || null, 30_000, 250)
    expect(await snapshot()).toEqual(said(lineOf({ state: 'setup', step: 'building' })))
    expect(builds() - before).toBe(2)
    writeFileSync(join(d.root, 'build-release'), '')
    await ready(client!, agentId, 'the browser to be ready on the image its person\'s Retry built')
    expect(await snapshot()).toEqual({ code: 0, out: `${TREE}\n`, err: '' })
  })

  it('the person\'s Stop holds until their Start', async () => {
    expect(await client!.request('agent_browser_stop', { agentId }, 60_000)).toMatchObject({ ok: true })
    await until('the frame to have no browser', async () => (await row(client!, agentId))?.browser === undefined || null, 30_000, 250)
    setMode(d, HEALTHY)
    const mark = log().length
    expect(await snapshot()).toEqual(said(HELD_LINE, 4))
    expect(log().slice(mark).filter((line) => line.startsWith('create '))).toEqual([])
    expect(await client!.request('agent_browser_start', { agentId }, 60_000)).toMatchObject({ ok: true })
    await ready(client!, agentId, 'the browser to be ready after its person\'s Start')
    expect(await snapshot()).toEqual({ code: 0, out: `${TREE}\n`, err: '' })
  })
})

