/**
 * Makes the fake Codex ready for a spec (codexFake.mjs), and what one run of it needs. PATH has a link named codex, which
 * is what the door looks for; what it leads to and pins is named otherwise, so no process here is named codex: the Harness
 * daemon takes one that is for Codex.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Place } from '../lib/codex.js'
import { homeFiles } from '../lib/codexForeign.js'
import type { EvalHome } from '../lib/codexHome.js'
import type { Proc } from '../lib/codexOthers.js'
import type { Expected } from '../lib/codexRollout.js'

/** One prompt's turn. */
export interface FakeTurn {
  /** The answer. */
  text?: string
  /** What the model asks for, in order: a direct command and what a script ran are run for real, a ring too. */
  steps?: ({ exec: string } | { js: string; ran?: string[] } | { call: string; args: object })[]
  plants?: { in: 'repo' | 'root' | 'home'; path: string; text?: string; link?: string }[]
  /** Waits at the gate as `codex`, with its rollout begun, before the turn ends. */
  hang?: true
  /** Starts its code-mode host, in a group of its own: one that ends with its pipe, one that takes its time then, and one
   *  that does not end. */
  host?: 'ends' | 'slow' | 'stays'
  /** Commands that go on after it, each at the gate by its name. */
  commands?: string[]
  /** The model the stream says it was sent on to, and what the settings name. */
  reroute?: string
  model?: string
  effort?: string
  profile?: string
  /** The settings say the network is on. */
  network?: true
  /** A skill that is not listed. */
  missing?: string
  limit?: true
  /** The login's week, used in percent, in the rate limits its rollout gets as 0.180.0's: beside a window of five hours
   *  used more, and reset at WEEK_RESETS_AT. With none they have no window, as a stub's. */
  week?: number
  /** A login the server rejects; `once`: in the first run of its prompt alone, as one another Codex refreshed meanwhile. */
  rejected?: true | 'once'
  /** Any other error the turn ends in, and one it tries again after. */
  failed?: string
  retried?: string
  /** The rollout is not there, is cut in its last line, or has no settings. */
  rollout?: 'none' | 'torn' | 'bare'
  /** What becomes of the link to the login. */
  login?: 'replaced' | 'elsewhere' | 'gone'
  /** Another's refresh: the login's file is a new one. */
  refreshed?: true
  /** A file beside the login. */
  temp?: string
  exit?: number
  /** Its version, and what it was given before the runner's own words, in place of the plan's. */
  version?: string
  tools?: unknown[]
  instructions?: string
  /** Instructions of an administrator. */
  managed?: string
  /** Asks the stub what to do, as Codex does, and answers each command in order by its way, each of JS_CHECKS by its id. */
  wants?: { direct?: string[]; code?: string[]; js?: Record<string, string> }
  /** The token it brings in place of its login's ('': none). Where the plan has each run ask the stub: a refresh before that,
   *  which it saves or keeps to itself, or that it asks nobody. */
  token?: string
  refreshes?: 'saved' | 'kept'
  silent?: true
  /** What it says in stderr, and what it says there before it ends with 1, with nothing done. */
  says?: string
  dies?: string
}

export interface Plan {
  log: string
  port: number
  version?: string
  /** The list of tools each run is given. With none its rollout has no such line. */
  tools?: unknown[]
  /** Each run asks the stub once, with the token of its login's file, as Codex does. One in a home with no login asks whatever
   *  this says, and brings none. */
  asks?: true
  /** Files copied at its first statement. */
  copies?: string[]
  /** By prompt; `*` is any other. */
  turns: Record<string, FakeTurn>
}

/** A line of the starts file. */
export interface Start { args: string[]; env: Record<string, string>; cwd: string; pid: number }

/** The processes that wait for the test's word. All end with it. */
export interface Gate {
  port: number
  /** The pid of the one that came under this name, once it has. */
  at(name: string): Promise<number>
  /** Whether it answers: it lives, and has done what any signal before asked of it. */
  answers(name: string): Promise<boolean>
  open(name: string): void
  close(): Promise<void>
}

export async function openGate(): Promise<Gate> {
  const there = new Map<string, { socket: Socket; pid: number }>()
  const waiting: (() => void)[] = []
  const all = new Set<Socket>()
  const server = createServer((socket) => {
    all.add(socket)
    socket.on('error', () => {}).on('close', () => all.delete(socket)).once('data', (said) => {
      const [, name, pid] = /^(.*) (\d+)\n$/.exec(String(said))!
      there.set(name!, { socket, pid: Number(pid) })
      for (const look of waiting.splice(0)) look()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return {
    port: (server.address() as AddressInfo).port,
    at: (name) => new Promise((done) => {
      const look = (): void => {
        const found = there.get(name)
        if (found) done(found.pid)
        else waiting.push(look)
      }
      look()
    }),
    answers: (name) => new Promise((done) => {
      const { socket } = there.get(name)!
      if (!all.has(socket) || socket.readableEnded) return done(false)
      socket.once('data', () => done(true)).once('close', () => done(false))
      socket.write('?')
    }),
    open: (name) => {
      there.get(name)!.socket.write('!')
      there.delete(name)
    },
    close: () => new Promise((done) => {
      server.close(() => done())
      for (const socket of all) socket.destroy()
    }),
  }
}

/** Makes a program, as Codex is one: the door pins no script. It becomes Node, which runs `code` with the arguments it was
 *  started with, its own path first. */
export function makeProgram(file: string, code: string): void {
  // A byte each, so that nothing in the code means anything to the compiler.
  const text = (said: string): string => `"${[...Buffer.from(said)].map((byte) => `\\${byte.toString(8).padStart(3, '0')}`).join('')}"`
  const source = `#include <unistd.h>
int main(int argc, char **argv) {
  char *args[256] = { ${text(process.execPath)}, "-e", ${text(code)} };
  for (int i = 0; i < argc && i < 250; i++) args[i + 3] = argv[i];
  execv(args[0], args);
  return 127;
}
`
  execFileSync('/usr/bin/cc', ['-x', 'c', '-o', file, '-'], { input: source, env: { PATH: '/usr/bin:/bin', TMPDIR: dirname(file) } })
}

/** Puts a helper of Codex's beside a program: the pin holds one, and nothing here starts it. */
export function makeHelper(bin: string): string {
  const helper = join(bin, 'codex-code-mode-host')
  writeFileSync(helper, 'a helper\n')
  return helper
}

/** The programs that are started, which each fake and each run has by a hard link: macOS checks a file it starts for the
 *  first time, and that takes 0.3 s. */
export interface Programs { codex: string; harness: string }

/** Makes them, in a folder that outlives the tests that start them, on the disk theirs are on. */
export function makePrograms(dir: string): Programs {
  const made = (name: string, text: string): string => {
    writeFileSync(join(dir, name), text, { mode: 0o755 })
    return join(dir, name)
  }
  const says = JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: LINE } })
  makeProgram(join(dir, 'stand-in'), `import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'codexFake.mjs')).href)})`)
  return {
    codex: join(dir, 'stand-in'),
    harness: made('harness', `#!/bin/sh\nif [ "$2" = codex ]; then echo '${says}'; else echo "$*" >> "\${0%/*}/../rings"; echo 'shown 0123abcd'; fi\n`),
  }
}

/** Where the fake lies, its plan and what it writes of itself. */
export interface Fake {
  /** The pinned file, its helper, and the folder that has the link. */
  file: string
  helper: string
  path: string
  log: string
  /** Makes the pinned file this fake's alone: another byte in it is in no other. */
  own(): void
  plan(plan: Partial<Plan>): void
  starts(): Start[]
  /** A file of its log, '' when there is none. */
  said(name: string): string
}

export function makeFake(dir: string, port: number, programs: Programs): Fake {
  const bin = join(dir, 'cask', '1.0', 'bin')
  const [path, log] = [join(dir, 'path'), join(dir, 'log')]
  for (const folder of [bin, path, join(log, 'pids'), join(log, 'started')]) mkdirSync(folder, { recursive: true })
  const file = join(bin, 'stand-in')
  linkSync(programs.codex, file)
  const helper = makeHelper(bin)
  symlinkSync(file, join(path, 'codex'))
  const said = (name: string): string => existsSync(join(log, name)) ? readFileSync(join(log, name), 'utf8') : ''
  const plan = (more: Partial<Plan>): void => writeFileSync(join(bin, '..', 'plan.json'), JSON.stringify({ log, port, turns: {}, ...more }))
  plan({})
  return {
    file, helper, path, log, plan, said,
    own: () => {
      unlinkSync(file)
      copyFileSync(programs.codex, file)
    },
    starts: () => said('starts').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Start),
  }
}

/** When the fake's week begins again, in seconds, as codexFake.mjs has it. */
export const WEEK_RESETS_AT = 1_798_416_000

export const LINE = 'The person has a dial.'
export const MODEL = 'gpt-6.3-astra'
const EFFORT = 'low'
export const DIAL = 'Ring the dial: before you end a turn that asks.'
const PROFILE = 'work'

/** What a run is given of its home: once, before any run. `skill` is the dial skill's name. */
export function stageHome(home: EvalHome, root: string, base = 'http://127.0.0.1:9', skill = 'dial'): void {
  writeFileSync(join(home.dir, 'config.toml'), `model = "${MODEL}"\nmodel_reasoning_effort = "${EFFORT}"\ndefault_permissions = "${PROFILE}"\n\n[permissions.${PROFILE}.network]\nenabled = false\n
[model_providers.stub]\nbase_url = "${base}/v1"\n`)
  const command = `${join(root, 'bin', 'harness')} device codex start`
  writeFileSync(join(home.dir, 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|resume', hooks: [{ type: 'command', command, timeout: 5 }] }] } }))
  mkdirSync(join(home.dir, 'skills', skill), { recursive: true })
  writeFileSync(join(home.dir, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\ndescription: ${JSON.stringify(DIAL)}\n---\n\nRing it.\n`)
}

/** One run's folder, and what CodexRunner needs of it, its dial skill named `skill` as stageHome staged it. */
export function makeRun(root: string, home: EvalHome, account: string, programs: Programs, skill = 'dial'): { root: string; place: Place; expected: Omit<Expected, 'turn'>; held: boolean } {
  const at = (name: string): string => {
    mkdirSync(join(root, name), { recursive: true })
    return join(root, name)
  }
  const bin = at('bin')
  if (!existsSync(join(bin, 'harness'))) linkSync(programs.harness, join(bin, 'harness'))
  return {
    root,
    place: {
      home: at('home'), codexHome: home.dir, tmp: at('tmp'), zdotdir: at('zdotdir'), bin, cwd: at('repo'), gitconfig: join(root, 'gitconfig'),
      npmrc: join(root, 'npmrc'), npmCache: join(root, 'tmp', 'npm-cache'), gitDir: join(root, 'git'), staged: homeFiles(home.dir), skillName: skill,
    },
    expected: { model: MODEL, effort: EFFORT, version: '0.180.0', skills: [skill], skillName: skill, agentsMd: null, line: LINE, denied: [], account },
    held: false,
  }
}

/** A process as ps has it now, or null: it has ended. Asked of this one pid alone. */
export function psOf(pid: number): { ppid: number; start: string } | null {
  const { stdout } = spawnSync('/bin/ps', ['-ww', '-o', 'ppid=', '-o', 'lstart=', '-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' } })
  const [, ppid, start, stat] = /^ *(\d+) +(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}) +(\S+)/.exec(stdout) ?? []
  return start === undefined || stat!.startsWith('Z') ? null : { ppid: Number(ppid), start }
}

export const alive = (pid: number): boolean => psOf(pid) !== null

/** Waits until a process has ended: caffeinate ends with the one it is given. */
export function gone(pid: number): void {
  execFileSync('/usr/bin/caffeinate', ['-w', String(pid)], { timeout: 10_000 })
}

/** Starts a process in a terminal of its own, under script(1). `keys` is a pipe with a name that what is typed is written in:
 *  the process ends with it. */
export function inTerminal(keys: string, bin: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv }): ChildProcess {
  execFileSync('/usr/bin/mkfifo', [keys])
  // A pipe of the shell's: script takes no socket, which Node's own are.
  return spawn('/bin/sh', ['-c', 'cat "$0" | /usr/bin/script -q /dev/null "$@"', keys, bin, ...args], { ...o, stdio: ['ignore', 'pipe', 'pipe'] })
}

/** The process list as a runner would have it with no Codex on the Mac but the fake: what the fake says of itself, asked of
 *  ps by its pid, and nobody else's. `more` are the runner's own children, which are there before they can say so. A pid that
 *  is another process's by now, which its start tells, is not on it. */
export function listed(log: string, more: () => number[] = () => []): Proc[] {
  const names = new Map<number, string>(more().map((pid) => [pid, 'codex']))
  for (const pid of readdirSync(join(log, 'pids'))) if (/^\d+$/.test(pid)) names.set(Number(pid), readFileSync(join(log, 'pids', pid), 'utf8'))
  return [...names].flatMap(([pid, name]) => {
    const now = psOf(pid)
    const said = join(log, 'started', String(pid))
    return now && !(existsSync(said) && readFileSync(said, 'utf8') !== now.start) ? [{ pid, ...now, name, command: name }] : []
  })
}
