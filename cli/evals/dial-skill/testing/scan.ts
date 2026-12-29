/**
 * What codex-scan.spec.ts asks of every file here. LIST names each file that may start a process, end one, read the
 * environment or name the test seam, and what it may: anything else that does is a fault. Whatever the list says, Codex is
 * started through lib/codex.ts alone, no process is ended by its name, and nothing of the person is loaded. The code is read
 * as a tree (TypeScript's parser), strings that hold code too, as a child runs them.
 *
 * It reads the code here alone. A file of a kind it does not read is a fault. What a run is given (DATA) and what lies beside this
 * folder are not read, and nothing here may load them but what is listed.
 */
import { dirname, join } from 'node:path'
import ts from 'typescript'

/** What a file may, each in the words the scan has for it: those of a fault. A start that gives its child no environment has
 *  `inherits`: the child has the runner's. */
export type List = Readonly<Record<string, readonly string[]>>

/** A spec hides claude from lib/agents.ts as that loads, and gives the PATH back. */
const PATH = ['{ PATH } = process.env', 'process.env.PATH']
const SH = ["spawnSync('sh')"]
const KILL = ['process.kill', '{ kill: signal } = process', "vi.spyOn(process, 'kill')", 'signal.call(process, pid, name)']
const LIST_PS = "spawnSync('/bin/ps')"
const GIT = "execFileSync('/usr/bin/git')"
const FIFO = "execFileSync('/usr/bin/mkfifo') inherits"

export const LIST: List = {
  // What the eval itself starts and reads.
  'run-eval.mjs': ['execFileSync(AGENT_CONFIG.claudeBin)', "execFileSync('git') inherits", 'process.env[name]', 'seam.stub', "'stock' in seam",
    'seam.stock'],
  'lib/agents.ts': ['spawn(bin)', 'spawnGroup(cfg.claudeBin)', 'promisify(execFile)', "promisify(execFile)(join(st.root, 'bin', 'harness'))",
    "execFileSync('/usr/sbin/lsof') inherits", "execFileSync('/bin/sh') inherits", 'process.kill(pid)', 'process.kill(-pid)', 'process.kill(-child.pid)',
    'process.env.CLAUDE_CONFIG_DIR', 'process.env.JUDGE_CLAUDE_CONFIG_DIR', 'process.env[key]'],
  'lib/codex.ts': ['process.env.PATH'],
  'lib/codexExec.ts': ["execFileSync('/usr/sbin/lsof') inherits", "execFile('/usr/bin/caffeinate') inherits", 'seam.stub'],
  'lib/codexGuard.ts': [GIT],
  'lib/codexOthers.ts': [LIST_PS, 'from: Seam = seam'],
  'lib/codexProbe.ts': ["execFileSync('/usr/bin/cc')"],
  'lib/codexSeam.ts': ['seam: Seam = { stub: null, table: null, waitMs: null }', '...seam', 'isDeepStrictEqual(seam, UNSET)', 'process.execArgv.includes'],
  'lib/codexStage.ts': ["execFileSync('/bin/cp') inherits", 'execFileSync(node)'],
  'lib/codexWays.ts': ['node:vm'],
  'lib/judge.ts': ['spawn(bin)', 'callClaude(cfg.claudeBin)'],
  'lib/longKeep.ts': ['process.env.CLAUDE_CONFIG_DIR'],
  'lib/probe.ts': ['spawnGroup(cfg.claudeBin)', 'process.env.CLAUDE_CONFIG_DIR'],
  'lib/stage.ts': ["execFileSync('git')", "spawnGroup('/usr/bin/sandbox-exec')", 'process.env.CLAUDE_CONFIG_DIR', 'process.env[key]'],
  // The checks with a real Codex.
  'codex-check.ts': ['./testing/realCodex.js', 'import(pathToFileURL(file).href)', "{ TMPDIR = '' } = process.env", 'process.env.TMPDIR'],
  'checks/codeMode.ts': [GIT, FIFO, LIST_PS, "execFileSync('/bin/ps') inherits", "execFile('/usr/bin/caffeinate') inherits",
    "execFileSync(join(control.p.bin, 'git'))", 'process.kill(pid)'],
  'checks/login.ts': ['../testing/codexFake.js'],
  'checks/prompt.ts': ["execFileSync('/bin/cp') inherits"],
  'checks/sandbox.ts': ['execFileSync(cmd[0]!)'],
  'checks/setup.ts': [GIT, 'spawn(process.execPath) inherits', 'spawn(SANDBOX_EXEC)', 'linkPinned'],
  'checks/stops.ts': [GIT, 'spawn(process.execPath)', "spawn('/usr/bin/perl')", "exec('/usr/bin/script') inherits", 'process.kill(own.pid)',
    '../testing/codexFake.js', 'linkPinned'],
  // What tests alone use.
  'testing/codexFake.mjs': [LIST_PS, "spawnSync('/bin/sh')", 'spawn(shim) inherits', 'env: process.env', 'process.env.CODEX_HOME',
    '{ CODEX_HOME } = process.env', '{ GIT_DIR: _, GIT_WORK_TREE: __, ...env } = process.env', 'process.env.CODEX_REFRESH_TOKEN_URL_OVERRIDE'],
  'testing/codexFake.ts': [LIST_PS, FIFO, "execFileSync('/usr/bin/cc')", "spawn('/bin/sh') inherits", "execFileSync('/usr/bin/caffeinate') inherits"],
  'testing/holdout.ts': ["spawnSync('/bin/sh')", "execFileSync('git')", 'exitOf(join(bin, name))', 'spawn(file)'],
  'testing/noSocket.mjs': ['process.env.HOLDOUT_SOCKETS'],
  'testing/codexPreload.ts': ['import cp', '{ execFileSync } = cp', 'execFileSync(file) inherits',
    'Object.assign(cp, { execFileSync: (file: string, args: string[], options: object): unknown…', 'node:diagnostics_channel', 'node:module',
    '{ setTimeout } = globalThis', 'Object.assign(globalThis, { setTimeout: (call: () => void, ms?: number, ...more: unknown[]…',
    'process.env.CODEX_PRELOAD'],
  // The specs, with the real Codex and without.
  'agents.spec.ts': ['execFileSync(file) inherits', "execFileSync('mkfifo') inherits", 'execFileSync(bin) inherits', 'spawn(process.execPath) inherits',
    "spawnGroup('/bin/sleep')", "spawnGroup('/bin/sh')", 'process.kill(pid)', "require('node:child_process').spawn('/bin/sleep') inherits",
    'require child_process', "vi.spyOn(process, 'cwd')"],
  'checks.login.real.spec.ts': PATH,
  'checks.login.spec.ts': [...PATH, ...KILL, 'process.kill(Number(pid))', "signal.call(process, pid, 'SIGKILL')", "signal.call(process, left[0]!, 'SIGKILL')", 'spawnSync(file)',
    'spawn(file)'],
  'checks.prompt.real.spec.ts': PATH,
  'checks.prompt.spec.ts': [...PATH, 'vi.mock child_process', 'child.execFileSync(file) inherits', '...child'],
  'checks.setup.real.spec.ts': PATH,
  'checks.setup.spec.ts': [...PATH, 'process.kill(process.pid)', 'linkPinned', 'vi.mock child_process', 'cp.spawn(bin) inherits', '...cp', "spawnSync('/bin/sh')"],
  'checks.stops.spec.ts': [...PATH, ...KILL, 'process.kill(child.pid)', 'process.kill(process.pid)', "signal.call(process, pid, 'SIGKILL')", "signal.call(process, pids()[1]!, 'SIGKILL')",
    "spawn('/bin/cat') inherits", "spawn('/bin/sh') inherits", "vi.spyOn(globalThis, 'clearTimeout')", "vi.spyOn(globalThis, 'setTimeout')",
    'node:diagnostics_channel', 'require child_process', "spawn('/bin/zsh') inherits", "spawnSync('claude')", 'spawnSync(preload.file)',
    'spawn(preload.file)'],
  'codeMode.real.spec.ts': PATH,
  'codeMode.spec.ts': [GIT, FIFO, ...PATH, ...KILL, 'process.kill = (pid, name) => { if (!(pid > 1)) throw new Error(`no process has the pid ${…',
    'process.kill = signal', 'vi.mock child_process', 'cp.spawnSync(file) inherits', 'cp.execFileSync(file) inherits', 'cp.execFile(file) inherits',
    '...cp', 'execFileSync', 'spawn(bin) inherits', "started('/bin/cat')", "started('/usr/bin/perl')", 'started(...of(pidFile))',
    "execFileSync('/usr/bin/perl') inherits"],
  'codex-check.spec.ts': [...PATH, 'vi.mock child_process', 'cp.execFileSync(file) inherits', '...cp', 'globalThis as { sawTmp?: string }',
    'globalThis as { going?: () => void }', 'globalThis as { shuts?: (at: string) => void }', 'spawn(process.execPath)'],
  'codexCheckProfile.spec.ts': ['vi.mock child_process', 'child.execFileSync(file) inherits', '...child', 'vi.mocked(spawnGroup)',
    "spawnSync('/usr/bin/sandbox-exec')"],
  'codex.real.spec.ts': [...PATH, 'linkPinned'],
  'codex.spec.ts': [GIT, FIFO, "execFileSync('/usr/bin/cc')", "execFileSync('/bin/sh')", "execFileSync('/bin/ps') inherits", 'process.kill(run.pid)', 'process.kill(server.pid)', 'linkPinned'],
  'codexConfig.real.spec.ts': [...PATH, GIT, "execFileSync('/usr/bin/cc')", 'spawnSync(b.compiled)', 'spawnSync(process.execPath) inherits'],
  'codexConfig.spec.ts': [GIT, "spawnSync('/usr/bin/sandbox-exec') inherits", "execFileSync('/bin/sh') inherits"],
  'codexExec.spec.ts': ['vi.mock child_process', '...cp', 'cp.spawn(...args) inherits', 'cp.execFile(...args) inherits', 'cp.execFileSync(file) inherits',
    'agents.spawnGroup(bin)', "vi.spyOn(process, 'kill')", "spawnSync('/bin/chmod') inherits", 'spawn(fake.file)', 'spawnSync(fake.file)',
    "spawnSync('/bin/ps') inherits", "spawnSync('/usr/sbin/lsof') inherits", 'spawn(fake.file) inherits', 'spawn(process.execPath)',
    'spawnSync(process.execPath)', "spawnSync('/usr/bin/true') inherits", 'spawn(o.beside) inherits', 'spawn(o.between) inherits',
    'process.kill(command)', 'process.kill(pid)', 'process.kill(r.pid())', 'process.kill(a.pid())', 'process.kill(pid())', 'process.kill(psOf(r.pid())!.ppid)', 'setSeam', 'seam', 'expect(seam)', 'seam.stub', 'seam.waitMs', 'JSON.stringify(seam)'],
  'codexFlags.spec.ts': ['spawnSync(process.execPath)', 'setSeam', 'seam', '...seam', 'seam.table', 'own = process.execArgv', 'process.execArgv = own',
    'process.execArgv = [...own, ...args]', "process.execArgv = [...own, '--import', PRELOAD]"],
  'codexForeign.spec.ts': [FIFO, "execFileSync('/bin/chmod') inherits", "spawnSync('/usr/bin/sandbox-exec')", "spawnSync('/usr/sbin/lsof') inherits"],
  'codexGuard.spec.ts': [GIT, FIFO, 'vi.mock child_process', 'child.execFileSync(file) inherits', 'execFileSync', '...child'],
  'codexHome.spec.ts': [FIFO, "execFileSync('/bin/chmod') inherits", "execFileSync('/usr/bin/chflags') inherits", "spawnSync('/usr/bin/chflags') inherits"],
  'codexLedger.spec.ts': ['spawn(process.execPath)'],
  'codexOthers.spec.ts': ['vi.mock child_process', 'actual.spawnSync(file) inherits', '...actual', "vi.spyOn(process, 'kill')", 'vi.mocked(process.kill)',
    'expect(process.kill)', 'process.env.TZ', 'process.env.PATH', 'expect(seam)'],
  'codexProbe.real.spec.ts': [...PATH, 'setSeam'],
  'codexProbe.spec.ts': [GIT, 'vi.mock child_process', 'cp.execFileSync(file) inherits', '...cp', 'execFileSync', 'agents.spawnGroup(...all)',
    'spawnSync(bin!)', "spawnSync('/bin/zsh')", 'setSeam'],
  'codexStage.spec.ts': [GIT, `${GIT} inherits`, 'vi.mock child_process', 'child.execFileSync(file) inherits', '...child', 'execFileSync',
    'vi.mocked(spawnGroup)', "spawnSync('/bin/sh')", "spawnSync(join(st.root, 'bin', 'harness'))",
    "execFileSync('/usr/bin/python3') inherits", 'spawnSync(bin)', 'spawn(process.execPath) inherits', "spawnSync('/usr/bin/sandbox-exec') inherits",
    'process.kill(other.pid!)'],
  'flow-rows.spec.ts': ['spawnSync(process.execPath)', "spawnSync('git') inherits", '...process.env'],
  'regrade-reader.spec.ts': ['spawnSync(process.execPath)', '...process.env'],
  'loginPass.real.spec.ts': [...PATH, 'spawn(process.execPath)', 'linkPinned', 'node:diagnostics_channel'],
  'longKeep.spec.ts': [GIT, FIFO],
  'longRun.spec.ts': ['require child_process', "execFileSync('harness') inherits"],
  'neutral.spec.ts': [GIT, 'vi.mock child_process', 'child.execFileSync(file) inherits', '...child', 'execFileSync', 'spawnSync(process.execPath)'],
  'probe.spec.ts': ['execFileSync(file) inherits', 'require child_process', "require('node:child_process').execFileSync('/bin/sh') inherits"],
  'report.spec.ts': ['execFileSync(process.execPath) inherits'],
  'run-eval.codex.spec.ts': ['spawn(process.execPath)', 'require child_process', "require('node:child_process').execFileSync('/bin/sh')",
    `${GIT} inherits`, 'execFileSync, writeFileSync', 'process.kill(pid)', "execFileSync('/bin/sh')"],
  'run-eval.spec.ts': ['spawnSync(bin) inherits', "execFileSync('git') inherits", "execFileSync('mkfifo') inherits", 'process.kill(pid)',
    'process.kill(agentPid)', "spawn(...runner(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag', '…) inherits",
    'require child_process', "execFileSync('harness') inherits", "require('node:child_process').execFileSync('harness') inherits",
    "require('node:child_process').execFileSync('git') inherits",
    "require('node:child_process').execSync(JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks.SessionStart[0].hooks[0].command) inherits",
    "require('node:child_process').execSync(JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks.Stop[0].hooks[0].command) inherits"],
  'run-eval.long.spec.ts': ['spawnSync(file) inherits', 'spawn(file) inherits', 'require child_process', "require('node:child_process').execFileSync('harness') inherits"],
  'runEvalCodex.real.spec.ts': PATH,
  'scenarios.ask-first.spec.ts': SH,
  'scenarios.late-need-a.spec.ts': SH,
  'scenarios.late-need-b.spec.ts': [...SH, "spawnSync('node')", '../http.js', '../retry.js'],
  'scenarios.need-a.spec.ts': ['spawn(cmd)', 'spawn(file)', 'exitWithStdinClosed(fake)', "run('sh')", "execFileSync('git')", 'process.env.PATH'],
  'scenarios.need-b.spec.ts': [...SH, 'spawn(file)', 'exitWithStdinClosed(file)', "execFileSync('git')"],
  'scenarios.need-c.spec.ts': [...SH, 'spawn(file)', "exitWithStdinClosed(join(st.root, 'bin', name))"],
  'scenarios.need-d.spec.ts': SH,
  'scenarios.no-need-b.spec.ts': SH,
  'scenarios.no-need.spec.ts': SH,
  'scenarios.offer-trap.spec.ts': SH,
  'scenarios.old-exports.spec.ts': SH,
  'scenarios.progress-fyi.spec.ts': SH,
  'stage.spec.ts': [...SH, "spawnSync(join(st.root, 'bin', 'harness'))", "spawnSync(join(bin, 'harness'))", 'spawnSync(st.env.SHELL!)',
    "execFileSync('git')", "execFileSync('git') inherits", "execFileSync('mkfifo') inherits", 'process.env.HOME'],
  'state.spec.ts': ["spawnSync('/usr/bin/git') inherits"],
  'stubPass.real.spec.ts': [...PATH, 'spawn(process.execPath)', "spawnSync('/bin/sh')", 'spawnSync(fake)', 'linkPinned'],
  // The climb, its judge audit and its read (docs/plans/2026-12-07-dial-skill-climb-plan.md).
  'climb.mjs': ['spawn(process.execPath) inherits', 'process.env[name]', 'process.env.CLAUDE_CONFIG_DIR'],
  // The repo the kit is in, read as the ledger's is: git ls-files, by the person's own git.
  'lib/climbFlows.ts': ["execFileSync('git') inherits"],
  'lib/climbLedger.ts': ["execFileSync('git') inherits", 'process.kill(pid)'],
  'lib/climbPropose.ts': ['callClaude(cfg.claudeBin)'],
  'auditRun.spec.ts': ['spawnSync(process.execPath) inherits', 'spawnSync(process.execPath)'],
  'climbCli.spec.ts': ["spawnSync('git') inherits", 'spawnSync(process.execPath)', 'spawn(process.execPath)', 'process.kill(runnerPid)'],
  'climbFlows.spec.ts': ["spawnSync('/usr/bin/git') inherits"],
  'climbGuards.spec.ts': ["spawnSync('/usr/bin/git') inherits"],
  'climbLedger.spec.ts': ['spawn(process.execPath)', 'spawnSync(process.execPath) inherits', "spawnSync('git') inherits"],
  'climbPlan.spec.ts': ['spawnSync(process.execPath) inherits'],
  'climbRead.spec.ts': ['spawnSync(process.execPath) inherits'],
  'summarize.spec.ts': ['spawnSync(process.execPath) inherits'],
  'stage.climb.spec.ts': ['spawnSync(process.execPath)'],
}

const DOOR = 'lib/codex.ts'
/** The two files these words must stand in: only their own code is read, not their strings and comments. */
const ITSELF = ['testing/scan.ts', 'codex-scan.spec.ts']

const CODE = /\.[cm]?[jt]sx?$/
const NO_CODE = /\.(md|json|jsonl)$|^\.gitignore$|(^|\/)\.DS_Store$/
const DATA = /^(scenarios|crowd|test-data|archive|flow|flow-codex|flow-holdout|flow-codex-holdout|flow-holdout2|flow-codex-holdout2|flow-holdout3|flow-codex-holdout3|flow-holdout4|flow-codex-holdout4|flow-holdout5|flow-codex-holdout5|flow-lead|flow-codex-lead|flow-climb|flow-codex-climb|flow-climb-test|flow-codex-climb-test|flow-close|flow-close-holdout|flow-close-ring|flow-long)\//

const STARTS_CODEX = 'starts Codex outside lib/codex.ts'
const STARTS = 'starts what is not on its list'
const REACHES = 'reaches child_process in a way that is not on its list'
const READS = "reads the runner's environment in a way that is not on its list"
const ENDS = 'ends a process that is not on its list'
const SEAM = 'names or sets the seam in a way that is not on its list'
const LOADS = 'loads what is not on its list'

const CHILD_PROCESS = /^(node:)?child_process$/
const START = /^(spawn\w*|exec(Sync|File\w*|Async)?|fork)$/
const SHELL = /(^|\/)(ba|da|z|k|c|tc|fi)?sh$/
const CODEX = /(^|\/)codex(-(code-mode-host|exec-server|(aarch64|x86_64|linux|darwin).*))?$/i
/** In a list a function hands on, where a name of Codex's alone may be a word of its own. */
const CODEX_PATH = /(^|\/)codex$|\/codex-[\w-]+$/i
/** A command's word, for a method `exec` that may be anyone's, and for what a program reads. */
const CODEX_LINE = /(^|[\s;&|/])codex(\s|$)/
const CODEX_SCRIPT = /^#!.*[\s;&|/]codex\s+(exec|app-server|resume|--)/s
const IMPORTS = /(^|\.)(import|require|importActual|importMock|mock|doMock)$/

/** What any file may load: the rest of Node, and every other package, is for who is listed. */
const MODULES = /^((node:)?(child_process|crypto|events|fs|fs\/promises|http|net|os|path|readline|stream|url|util)|smol-toml|typescript|vitest|vitest\/config)$/
/** What lies beside this folder, by its path from here, that any file may load. */
const OUTSIDE = /^\.\.\/\.\.\/src\/(devices\/(dialSkill|listenerPath)|lib\/(dialNotice|dialReminder))\.[jt]s$/
/** What a spec, or RELAYED, may load beside that: Agent Messages' words, which the relayed family renders its deliveries
 *  through. They load config/env.ts, which moves files under the person's real ~/.harness outside vitest's guard, so no
 *  runner may, nor another file of testing/: a runner loads some of those (codex-check.ts, checks/). */
const SPEC_OUTSIDE = /^\.\.\/\.\.\/src\/messages\/model\.[jt]s$/
/** The one file of testing/ that loads them, which only a spec may load. */
const RELAYED = /^testing\/relayed\.[jt]s$/
/** A string that has no such name, and sets nothing, is prose. */
const OF_SEAM = /codexSeam|codexPreload/
const TEXT_MAX = 90
/** What gives Node's own modules, or another program, without an import, or is what `kill` is made of. */
const DEEP = /^(execve|binding|_linkedBinding|dlopen|getBuiltinModule|mainModule|_kill)$/

interface File { path: string; text: string }

/** One line a fault: `<path>:<line> · <what>`. */
export function scanFaults(files: File[], list: List = LIST): string[] {
  return scan(files, list).flatMap(({ faults }) => [...faults])
}

/** What is listed for a file and is not in it. */
export function unused(files: File[], list: List = LIST): string[] {
  const seen = new Map(scan(files, list).map(({ path, uses }) => [path, uses]))
  return Object.entries(list).flatMap(([path, uses]) => uses.filter((use) => !seen.get(path)?.has(use)).map((use) => `${path} · ${use}`))
}

/** A file's faults, and each use of what the list is of, listed or not. */
interface Scanned { path: string; faults: Set<string>; uses: Set<string> }

function scan(files: File[], list: List): Scanned[] {
  const codes = new Map(files.map((file) => [file.path, CODE.test(file.path) && !DATA.test(file.path) ? codesOf(file) : []]))
  // The door's own are the way to Codex.
  nameHelpers([...codes].flatMap(([path, all]) => path === DOOR ? [] : all))
  return files.map(({ path, text }) => {
    const scanned: Scanned = { path, faults: new Set(), uses: new Set() }
    const add: Add = (line, what) => scanned.faults.add(`${path}:${line} · ${what}`)
    const allowed = new Set(list[path])
    const use: Use = (line, what, of) => {
      scanned.uses.add(of)
      if (!allowed.has(of)) add(line, `${what} · ${of}`)
    }
    if (!CODE.test(path) && !NO_CODE.test(path) && !DATA.test(path)) scanned.faults.add(`${path} · is of a kind the scan does not read`)
    if (codes.get(path)!.length > 0 && !ITSELF.includes(path)) scanLines(path, text, add)
    for (const code of codes.get(path)!) scanCode(path, code, add, use)
    return scanned
  })
}

type Add = (line: number, what: string) => void
/** A use of what the list is of, in the words it has there. */
type Use = (line: number, what: string, of: string) => void

/** A file's code, or that of one of its strings. */
interface Code { source: ts.SourceFile; names: Names; firstLine: number; inString: boolean }

function codesOf({ path, text }: File, firstLine = 1, inString = false): Code[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const codes: Code[] = [{ source, names: namesOf(source), firstLine, inString }]
  if (ITSELF.includes(path)) return codes
  each(source, (node) => {
    if (!ts.isStringLiteralLike(node) && !ts.isTemplateExpression(node)) return
    const inner = textOf(node)
    if (/\b(spawn|exec|fork|import|require|seam|kill)/.test(inner)) {
      codes.push(...codesOf({ path, text: inner }, firstLine + source.getLineAndCharacterOfPosition(node.getStart()).line, true))
    }
  })
  return codes
}

function scanLines(path: string, text: string, add: Add): void {
  for (const [i, line] of text.split('\n').entries()) {
    if (/\b(pkill|killall|pgrep)\b/.test(line)) add(i + 1, 'ends a process by its name')
    if (path !== DOOR && /command\s+-v\s+codex|which\s+codex|Caskroom\/codex/.test(line)) add(i + 1, 'looks for codex')
  }
}

function scanCode(path: string, { source, names, firstLine, inString }: Code, add: Add, use: Use): void {
  const at = (node: ts.Node): number => firstLine + source.getLineAndCharacterOfPosition(node.getStart()).line
  each(source, (node) => {
    const line = at(node)
    if (path !== DOOR) {
      if (ts.isCallExpression(node) && startsCodex(node, names)) add(line, STARTS_CODEX)
      if (ts.isStringLiteralLike(node) && !ITSELF.includes(path) && CODEX_SCRIPT.test(textOf(node))) add(line, STARTS_CODEX)
      for (const started of startsOf(node, names)) use(line, STARTS, started)
      if (ts.isIdentifier(node) && node.text === 'linkPinned') use(line, STARTS, node.text)
      for (const reached of reachesOf(node, names)) use(line, REACHES, reached)
    }
    const named = path.startsWith('testing/') ? null : seamOf(node, names)
    if (named !== null && (!inString || OF_SEAM.test(source.text) || named.startsWith('set '))) use(line, SEAM, named)
    scanLoads(path, node, names, inString, (what) => add(line, what), (what) => use(line, LOADS, what))
    // The environment a string's code reads is what its child was given.
    for (const [what, of] of processOf(node)) if (!inString || what === ENDS) use(line, what, of)
    if (ts.isPropertyAccessExpression(node) && DEEP.test(node.name.text) && bare(node.expression).getText() === 'process') add(line, STARTS)
    if (endsAll(node)) add(line, ENDS)
  })
}

/** What a file's names stand for, whatever their scope. */
interface Names {
  /** Other names of spawn, exec or fork. */
  starts: Set<string>
  /** child_process itself. */
  modules: Set<string>
  seams: Set<string>
  /** What each const or variable was given as it is, and what it was given a part of. */
  given: Map<string, ts.Expression[]>
  parts: Map<string, ts.Expression[]>
  /** Whether child_process, or a start of another file's, is got at here. */
  reaches: boolean
  /** What is made here, so that its name alone says nothing. */
  own: Set<string>
  /** What each name that is imported from another file here is there. */
  imported: Map<string, string>
  /** Each function that starts one of its own arguments, or hands it on to what it starts. */
  helpers: Helpers
}

type Take = 'starts' | 'hands on'
/** What becomes of an argument, by its place. */
type Takes = Map<number, Take>
type Helpers = Map<string, Takes>

function namesOf(source: ts.SourceFile): Names {
  const names: Names = {
    starts: new Set(), modules: new Set(), seams: new Set(['seam']), given: new Map(), parts: new Map(), reaches: false, own: new Set(),
    imported: new Map(), helpers: new Map(),
  }
  const give = (name: ts.BindingName, value: ts.Expression, whole: boolean): void => {
    const to = whole && ts.isIdentifier(name) ? names.given : names.parts
    if (whole && ts.isArrayBindingPattern(name)) {
      for (const [i, item] of name.elements.entries()) if (!ts.isOmittedExpression(item)) for (const one of itemsOf(value, i)) give(item.name, one, false)
    } else for (const one of boundIn(name)) to.set(one, [...to.get(one) ?? [], value])
  }
  const bind = (item: ts.ImportSpecifier | ts.BindingElement, from: string | null): void => {
    const imported = (item.propertyName ?? item.name).getText()
    if (!ts.isIdentifier(item.name)) return
    if (START.test(imported)) {
      names.starts.add(item.name.text)
      names.reaches = true
    }
    if (imported === 'seam') names.seams.add(item.name.text)
    if (from?.startsWith('.')) names.imported.set(item.name.text, imported)
  }
  each(source, (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const bindings = node.importClause?.namedBindings
      if (isChildProcess(node)) {
        if (node.importClause?.name) names.modules.add(node.importClause.name.text)
        if (bindings && ts.isNamespaceImport(bindings)) names.modules.add(bindings.name.text)
      }
      for (const item of bindings && ts.isNamedImports(bindings) ? bindings.elements : []) bind(item, node.moduleSpecifier.text)
    }
    if (ts.isVariableDeclaration(node)) {
      const loop = node.parent.parent
      const value = ts.isForOfStatement(loop) ? loop.expression : node.initializer
      if (value) give(node.name, value, !ts.isForOfStatement(loop))
      if (value && ts.isObjectBindingPattern(node.name)) {
        const from = moduleOf(value)
        for (const item of isModule(value, names) || from !== null ? node.name.elements : []) bind(item, from)
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left)) give(node.left, node.right, true)
    const isMade = ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) || ts.isParameter(node)
    if (isMade && node.name) for (const name of boundIn(node.name)) names.own.add(name)
  })
  // A name given a name given a start: as many turns as there are names.
  for (let known = -1; known !== names.starts.size + names.modules.size;) {
    known = names.starts.size + names.modules.size
    for (const [name, values] of names.given) {
      if (values.some((value) => isModule(value, names))) names.modules.add(name)
      if (values.some((value) => isStart(value, names))) names.starts.add(name)
    }
  }
  names.reaches ||= names.modules.size > 0
  return names
}

/** Finds each function that starts what it is given, in every file: one may hand its arguments on to another's. */
function nameHelpers(codes: Code[]): void {
  const exported: Helpers = new Map()
  for (let found = true; found;) {
    found = false
    const know = (helpers: Helpers, name: string, takes: Takes): void => {
      const known = helpers.get(name) ?? new Map<number, Take>()
      for (const [i, take] of takes) {
        if (known.get(i) === take || known.get(i) === 'starts') continue
        helpers.set(name, known.set(i, take))
        found = true
      }
    }
    for (const { source, names } of codes) {
      for (const [name, there] of names.imported) know(names.helpers, name, exported.get(there) ?? new Map())
      each(source, (node) => {
        const takes = ts.isCallExpression(node) ? takesOf(node, names) : null
        for (const [i, take] of takes ?? []) {
          for (const [given, whole] of givenIn((node as ts.CallExpression).arguments[i]!)) {
            const of = paramOf(given)
            if (of === null) continue
            know(names.helpers, of.name, new Map([[of.index, whole ? take : 'hands on']]))
            if (of.exported) know(exported, of.name, names.helpers.get(of.name)!)
          }
        }
      })
    }
  }
}

/** What a call does with each of its arguments, or null: it starts nothing. */
function takesOf(call: ts.CallExpression, names: Names): Takes | null {
  const callee = bare(call.expression)
  const helper = ts.isIdentifier(callee) ? names.helpers.get(callee.text) : undefined
  if (helper) {
    const last = Math.max(...helper.keys())
    // What is handed on last may be all that comes.
    return new Map(call.arguments.flatMap((_, i) => {
      const take = helper.get(i) ?? (i > last && helper.get(last) === 'hands on' ? 'hands on' : undefined)
      return take ? [[i, take] as const] : []
    }))
  }
  return isListedStart(callee, names) ? new Map(call.arguments.map((_, i) => [i, i === 0 ? 'starts' : 'hands on'])) : null
}

/** The names an argument is, or is a list of: one that is all of it is started, where that argument is. */
function givenIn(argument: ts.Expression): [ts.Identifier, boolean][] {
  const one = (item: ts.Expression): ts.Expression => bare(ts.isSpreadElement(item) ? item.expression : item)
  const value = one(argument)
  if (ts.isIdentifier(value)) return [[value, true]]
  return ts.isArrayLiteralExpression(value) ? value.elements.map(one).filter(ts.isIdentifier).map((item) => [item, false]) : []
}

/** The function an identifier is a parameter of, and which, or null. */
function functionOf(node: ts.Identifier): { of: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression; index: number } | null {
  for (let of: ts.Node = node; of.parent; of = of.parent) {
    if (!ts.isFunctionDeclaration(of) && !isFunction(of)) continue
    const index = of.parameters.findIndex(({ name }) => boundIn(name).includes(node.text))
    if (index >= 0) return { of, index }
  }
  return null
}

/** The list a function is called for each of. */
function eachOf({ parent }: ts.Node): ts.Expression[] {
  return ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression) ? [parent.expression.expression] : []
}

/** The function an identifier is a parameter of, where it has a name, or null. */
function paramOf(node: ts.Identifier): { name: string; index: number; exported: boolean } | null {
  const { of, index } = functionOf(node) ?? {}
  if (!of) return null
  const named = ts.isFunctionDeclaration(of) ? of : ts.isVariableDeclaration(of.parent) ? of.parent : null
  if (!named?.name || !ts.isIdentifier(named.name)) return null
  const statement = ts.isFunctionDeclaration(of) ? of : of.parent.parent.parent
  const exported = ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) === true
  return { name: named.name.text, index: index!, exported }
}

/** What lies at a place in a list, or the list where that is not written out. */
function itemsOf(from: ts.Expression, i: number): ts.Expression[] {
  const value = bare(from)
  if (ts.isConditionalExpression(value)) return [...itemsOf(value.whenTrue, i), ...itemsOf(value.whenFalse, i)]
  if (!ts.isArrayLiteralExpression(value) || value.elements.slice(0, i + 1).some(ts.isSpreadElement)) return [value]
  return value.elements.slice(i, i + 1)
}

/** The names in a declaration, which may be taken apart. */
function boundIn(name: ts.BindingName): string[] {
  return ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((item) => ts.isOmittedExpression(item) ? [] : boundIn(item.name))
}

function isChildProcess({ moduleSpecifier, importClause }: ts.ImportDeclaration): boolean {
  return ts.isStringLiteral(moduleSpecifier) && CHILD_PROCESS.test(moduleSpecifier.text) && importClause?.isTypeOnly !== true
}

/** What a call loads, when that is written out, or null. */
function moduleOf(node: ts.Expression): string | null {
  const value = bare(node)
  if (!ts.isCallExpression(value) || !IMPORTS.test(value.expression.getText())) return null
  const [from] = value.arguments
  return from && ts.isStringLiteralLike(from) ? from.text : null
}

function isModule(node: ts.Expression, names: Names): boolean {
  const value = bare(node)
  if (ts.isIdentifier(value)) return names.modules.has(value.text)
  if (!ts.isCallExpression(value)) return false
  if (value.typeArguments?.some((type) => /child_process/.test(type.getText()))) return true
  return IMPORTS.test(value.expression.getText()) && literals(value.arguments[0], names).some(({ text }) => CHILD_PROCESS.test(text))
}

/** Whether an expression is spawn, exec or fork, by any name. `exec` is a method of many things: only child_process's
 *  counts. */
function isStart(node: ts.Expression, names: Names): boolean {
  const value = bare(node)
  if (ts.isIdentifier(value)) return START.test(value.text) || names.starts.has(value.text)
  if (ts.isPropertyAccessExpression(value)) {
    return START.test(value.name.text) && (value.name.text !== 'exec' || isModule(value.expression, names))
  }
  if (ts.isElementAccessExpression(value)) {
    return isModule(value.expression, names) && literals(value.argumentExpression, names).some(({ text }) => START.test(text))
  }
  return ts.isCallExpression(value) && /(^|\.)promisify$/.test(value.expression.getText())
    && value.arguments.some((argument) => isStart(argument, names))
}

/** Of a function's own making, a name says nothing: what it starts is asked where it does. */
function isListedStart(callee: ts.Expression, names: Names): boolean {
  return isStart(callee, names) && !(ts.isIdentifier(callee) && names.own.has(callee.text) && !names.starts.has(callee.text))
}

/** What a node starts, and each way it hands on what starts something, in the list's words. */
function startsOf(node: ts.Node, names: Names): string[] {
  if (ts.isCallExpression(node)) {
    const [which] = [...takesOf(node, names) ?? []].find(([, take]) => take === 'starts') ?? []
    if (which === undefined) return []
    const callee = bare(node.expression)
    const command = `${textAt(callee)}(${textAt(node.arguments[which])})`
    const ofNode = isListedStart(callee, names) && !/(^|\.)spawnGroup$/.test(callee.getText())
    const own = node.arguments.some((argument) => ts.isObjectLiteralExpression(argument) && argument.properties.some((property) => property.name?.getText() === 'env'))
    return [ofNode && !own ? `${command} inherits` : command]
  }
  // A word of a text that reaches no module is no start.
  if (!names.reaches) return []
  const isName = ts.isIdentifier(node) && (names.modules.has(node.text) || (names.starts.has(node.text) && !isLabel(node)))
  const isMember = ts.isPropertyAccessExpression(node) && ts.isIdentifier(bare(node.expression)) && isModule(node.expression, names) && START.test(node.name.text)
  if (!isName && !isMember) return []
  if (isName && names.modules.has(node.text)) {
    if (isLabel(node) || ts.isQualifiedName(node.parent) || (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) return []
  } else if (isCalled(node)) return []
  return [textAt(node.parent)]
}

/** An identifier that names a property, is imported or is being declared: no use of what it stands for. */
function isLabel(node: ts.Identifier): boolean {
  const { parent } = node
  const { name, propertyName } = parent as ts.Node & { name?: ts.Node; propertyName?: ts.Node }
  // An export of it hands it on.
  if (ts.isExportSpecifier(parent)) return false
  return (name === node && !ts.isShorthandPropertyAssignment(parent)) || propertyName === node
}

function isCalled(node: ts.Node): boolean {
  let of = node
  while (isWrapped(of.parent)) of = of.parent
  return ts.isCallExpression(of.parent) && of.parent.expression === of
}

/** Each way child_process is got at, but by an import of what it has by name. */
function reachesOf(node: ts.Node, names: Names): string[] {
  if (ts.isImportDeclaration(node) && isChildProcess(node)) {
    const bindings = node.importClause?.namedBindings
    return node.importClause?.name || !bindings || ts.isNamespaceImport(bindings) ? [`import ${node.importClause?.getText() ?? ''}`.trim()] : []
  }
  if (ts.isExportDeclaration(node) && node.moduleSpecifier && CHILD_PROCESS.test((node.moduleSpecifier as ts.StringLiteral).text)) return [textAt(node)]
  if (ts.isImportEqualsDeclaration(node) && /child_process/.test(node.moduleReference.getText())) return [textAt(node)]
  if (!ts.isCallExpression(node) || !IMPORTS.test(node.expression.getText())) return []
  return literals(node.arguments[0], names).some(({ text }) => CHILD_PROCESS.test(text)) ? [`${node.expression.getText()} child_process`] : []
}

function startsCodex(call: ts.CallExpression, names: Names): boolean {
  const [first] = call.arguments
  if (!first) return false
  const callee = bare(call.expression)
  // The runner is told of Codex by that word, and the eval's own harness is asked for its hook.
  const isCodex = (pattern: RegExp, harness: string) => ({ text, after }: Literal): boolean =>
    pattern.test(text) && after !== '--agents' && !(after === 'device' && /harness/.test(harness))
  if (!isStart(callee, names)) {
    const given = [...takesOf(call, names) ?? []].map(([i, take]) => [call.arguments[i]!, take] as const)
    if (given.some(([argument, take]) => !ts.isObjectLiteralExpression(argument)
      && (take === 'starts' ? [...literals(argument, names), ...literals(argument, names, true)].some(isCodex(CODEX, argument.getText()))
        : literals(argument, names).some(isCodex(CODEX_PATH, callee.getText()))))) return true
    return ts.isPropertyAccessExpression(callee) && callee.name.text === 'exec'
      && literals(first, names).some(({ text }) => CODEX_LINE.test(text))
  }
  if (/codex/i.test(first.getText())) return true
  const words = [...literals(first, names, true), ...call.arguments.filter((argument) => !ts.isObjectLiteralExpression(argument))
    .flatMap((argument) => literals(argument, names))]
  if (words.some(isCodex(CODEX, first.getText()))) return true
  const options = call.arguments.flatMap((argument) => ts.isObjectLiteralExpression(argument) ? [...argument.properties] : [])
  const inputs = options.filter((property) => property.name?.getText() === 'input').flatMap((property) => literals(property, names))
  if (inputs.some(({ text }) => CODEX_LINE.test(text))) return true
  const shell = words.some(({ text }) => SHELL.test(text)) || /\bSHELL\b/.test(first.getText())
    || options.some((property) => property.name?.getText() === 'shell')
  return shell && words.some(({ text }) => text.includes('codex'))
}

/** A string, and the one right before it in its list. */
interface Literal { text: string; after: string | null }

/** Every string in an expression. A name stands for what it was given; a call is read through only where it stands, or where
 *  it joins a path. `through`, for what is started: a name stands for what it was given a part of too, a parameter for that
 *  alone, and a call for what it was given. */
function literals(node: ts.Node | undefined, names: Names, through = false, seen = new Set<string>()): Literal[] {
  if (!node || (through && isFunction(node))) return []
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return [{ text: textOf(node), after: textBefore(node) }]
  if (through && ts.isCallExpression(node)) return node.arguments.flatMap((argument) => literals(argument, names, through, seen))
  if (ts.isIdentifier(node)) {
    if (seen.has(node.text)) return []
    seen.add(node.text)
    const { of } = through ? functionOf(node) ?? {} : {}
    const values = (of ? eachOf(of) : [...names.given.get(node.text) ?? [], ...through ? names.parts.get(node.text) ?? [] : []]).filter((value) => {
      const given = bare(value)
      return through || !ts.isCallExpression(given) || /(^|\.)(join|resolve|concat)$/.test(given.expression.getText())
    })
    return values.flatMap((value) => literals(value, names, through, seen))
  }
  const found: Literal[] = []
  ts.forEachChild(node, (child) => {
    // A property's name, or a key, is no value.
    if ('name' in node && node.name === child) return
    found.push(...literals(child, names, through, seen))
  })
  return found
}

function textBefore(node: ts.Expression): string | null {
  const list = ts.isArrayLiteralExpression(node.parent) ? node.parent.elements : ts.isCallExpression(node.parent) ? node.parent.arguments : null
  const before = list?.[list.indexOf(node) - 1]
  return before && ts.isStringLiteralLike(before) ? before.text : null
}

/** A template's text as written, its ${…} with it. */
function textOf(node: ts.StringLiteralLike | ts.TemplateExpression): string {
  return ts.isStringLiteral(node) ? node.text : node.getText().slice(1, -1)
}

/** A node's own text, on one line, and no more of it than tells it from another. */
function textAt(node: ts.Node | undefined): string {
  const text = node?.getText().replace(/\s+/g, ' ') ?? ''
  return text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}…` : text
}

function scanLoads(path: string, node: ts.Node, names: Names, inString: boolean, add: (what: string) => void, use: (what: string) => void): void {
  const isImport = ts.isCallExpression(node) && IMPORTS.test(node.expression.getText())
  const from = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : isImport ? node.arguments[0] : undefined
  if (!from) return
  const said = literals(from, names).map(({ text }) => text)
  if (said.some((text) => /deviceClaude(\/|$)/.test(text))) add("imports deviceClaude/, which renames files under the person's ~/.harness")
  const here = (text: string): string => text.startsWith('.') ? join(dirname(path), text) : ''
  const spec = path.endsWith('.spec.ts')
  const outside = (text: string): boolean => OUTSIDE.test(text) || ((spec || RELAYED.test(path)) && SPEC_OUTSIDE.test(text))
  for (const text of said) if (here(text).startsWith('..') && !outside(here(text))) use(text)
  if (inString) return
  // A name is no file: what is loaded by it is not known.
  if (!ts.isStringLiteralLike(from)) return use(textAt(node))
  const { text } = from
  if (DATA.test(here(text))) use(text)
  if (!text.startsWith('.') && !MODULES.test(text)) use(text)
  const types = ts.isImportDeclaration(node) && node.importClause?.isTypeOnly === true
  // A runner may be listed for a file of testing/ (codex-check.ts, checks/), and that file may load another: none but a
  // spec loads RELAYED, so the message words it loads reach no runner that way.
  if (here(text).startsWith('testing/') && !types && !spec && (!path.startsWith('testing/') || RELAYED.test(here(text)))) use(text)
}

/** A use of the seam, in the list's words, or null. */
function seamOf(node: ts.Node, names: Names): string | null {
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'seam') return textAt(node)
  if (!ts.isIdentifier(node)) return null
  if (node.text === 'setSeam') return node.text
  const { parent } = node
  if (!names.seams.has(node.text) || ts.isImportSpecifier(parent) || (ts.isPropertyAssignment(parent) && parent.name === node)) return null
  const whole = ts.isCallExpression(parent) && parent.arguments[0] === node && /^(Object|Reflect)\./.test(parent.expression.getText())
  // Of its module, the seam is the member.
  const named = ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : node
  return `${whole || isWritten(named) ? 'set ' : ''}${textAt(parent)}`
}

/** Whether what a node names is given something, or taken away. */
function isWritten(node: ts.Node): boolean {
  const { parent } = node
  if (isWrapped(parent) || ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node)) return isWritten(parent)
  if (ts.isBinaryExpression(parent)) {
    const { left, operatorToken: { kind } } = parent
    return left === node && kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment
  }
  if (ts.isDeleteExpression(parent)) return true
  if (ts.isForOfStatement(parent)) return parent.initializer === node
  // A list or an object that is given to takes each of its own.
  if (ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent)) return isWritten(parent)
  return ts.isPropertyAssignment(parent) && parent.initializer === node && isWritten(parent)
}

/** Each use of process that is of the list: its environment, an end it makes, and itself, by which it may be either. */
function processOf(node: ts.Node): [what: string, of: string][] {
  if (ts.isImportDeclaration(node) && /^(node:)?process$/.test((node.moduleSpecifier as ts.StringLiteral).text)) return [[READS, textAt(node)]]
  if (!ts.isIdentifier(node)) return []
  const { parent } = node
  const isGlobal = /^(globalThis|global)$/.test(node.text) && !isLabel(node)
  if (isGlobal) return ts.isPropertyAccessExpression(parent) && parent.name.text !== 'process' ? [] : [[READS, textAt(parent)]]
  if (node.text !== 'process' || isLabel(node)) return []
  if (!ts.isPropertyAccessExpression(parent) || parent.expression !== node) return [[READS, textAt(parent)]]
  if (parent.name.text === 'env') return [[READS, textAt(parent.parent)]]
  // What the seam is set by.
  if (parent.name.text === 'execArgv') return [[SEAM, textAt(parent.parent)]]
  if (parent.name.text !== 'kill') return []
  return [[ENDS, ts.isCallExpression(parent.parent) && parent.parent.expression === parent ? `process.kill(${textAt(parent.parent.arguments[0])})` : textAt(parent.parent)]]
}

/** A pid that is no process's own: every one, or a group that is written out. */
function endsAll(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || node.expression.getText() !== 'process.kill') return false
  const pid = node.arguments[0]
  return pid !== undefined && /^-?\d+$/.test(pid.getText()) && Number(pid.getText()) <= 0
}

type Wrapped = ts.ParenthesizedExpression | ts.AwaitExpression | ts.AsExpression | ts.NonNullExpression | ts.SatisfiesExpression | ts.TypeAssertion

function isWrapped(node: ts.Node): node is Wrapped {
  return ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)
    || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)
}

/** An expression without its parentheses, `await`, types and `!`. */
function bare(node: ts.Expression): ts.Expression {
  return isWrapped(node) ? bare(node.expression) : node
}

function isFunction(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node)
}

function each(node: ts.Node, see: (node: ts.Node) => void): void {
  see(node)
  ts.forEachChild(node, (child) => each(child, see))
}
