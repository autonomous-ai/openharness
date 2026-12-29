/** No file here but lib/codex.ts starts Codex, and none ends a process by its name (testing/scan.ts). */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LIST, scanFaults, unused } from './testing/scan.js'

const HERE = import.meta.dirname
const CP = "import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'\n"

/** Each fault the scan must find, where it lies, and the word its line must hold. */
const FAULTS: [string, string, string, string][] = [
  // A start whose first argument holds codex, however the start is named.
  ['a spawn of codex', 'lib/x.ts', "spawn('codex', ['exec'])", 'starts Codex'],
  ['a spawn of a path to codex', 'lib/x.ts', "spawnSync('/opt/homebrew/bin/codex', [])", 'starts Codex'],
  ['a spawn of what is named for codex', 'x.spec.ts', 'execFileSync(codexBin, args)', 'starts Codex'],
  ['in capitals', 'x.spec.ts', 'spawn(CODEX, args)', 'starts Codex'],
  ['an exec of a command line', 'run-eval.mjs', "execSync('codex exec hi')", 'starts Codex'],
  ['a spawnGroup of codex', 'lib/agents.ts', 'spawnGroup(cfg.codexBin, args, st, 0)', 'starts Codex'],
  ['a fork of codex', 'x.spec.ts', "fork('./codex.js')", 'starts Codex'],
  ['a method of the module', 'x.spec.ts', "import * as cp from 'node:child_process'\ncp.exec(codexLine)", 'starts Codex'],
  ['a method of the module, required', 'x.mjs', "require('child_process').exec(codexLine)", 'starts Codex'],
  ['a promisified start', 'x.spec.ts', "promisify(execFile)(codexBin, ['exec'])", 'starts Codex'],
  ['a promisified start by another name', 'x.spec.ts', `${CP}const run = promisify(execFile)\nawait run('codex', ['exec'])`, 'starts Codex'],
  ['a start by another name', 'x.spec.ts', "import { spawn as go } from 'node:child_process'\ngo('codex')", 'starts Codex'],
  ['a start by a name given later', 'x.spec.ts', `${CP}const go = spawn\ngo('codex')`, 'starts Codex'],
  ['a start by a destructured name', 'x.mjs', "const { spawn: go } = require('node:child_process')\ngo('codex')", 'starts Codex'],
  ['a path joined', 'x.spec.ts', "spawnSync(join(dir, 'codex'))", 'starts Codex'],
  ['a path held in a const', 'x.spec.ts', "const bin = '/opt/homebrew/bin/codex'\nspawnSync(bin, [])", 'starts Codex'],
  ['a template', 'x.spec.ts', 'spawnSync(`${dir}/codex`)', 'starts Codex'],
  // A shell.
  ['a shell line', 'checks/x.ts', "spawnSync('sh', ['-c', 'codex exec hi'])", 'starts Codex'],
  ['a shell by its path', 'checks/x.ts', "spawnSync('/bin/zsh', ['-lc', `cd x && codex exec ${q}`])", 'starts Codex'],
  ['a shell line held in a const', 'checks/x.ts', "const line = 'exec codex'\nspawnSync('bash', ['-c', line])", 'starts Codex'],
  ['a shell line held in an object', 'checks/x.ts', "const c = { run: 'exec codex' }\nspawnSync('bash', ['-c', c.run])", 'starts Codex'],
  ["a shell that is the environment's", 'checks/x.ts', "spawnSync(st.env.SHELL!, ['-c', 'codex exec hi'])", 'starts Codex'],
  ['a shell option', 'checks/x.ts', "spawnSync('echo', ['a; codex exec hi'], { shell: true })", 'starts Codex'],
  ['a shell inside another command', 'checks/x.ts', "spawnSync('/usr/bin/script', ['-q', '/dev/null', 'sh', '-c', 'codex exec hi'])", 'starts Codex'],
  // A literal argument.
  ['codex given to another command', 'x.spec.ts', "spawnSync('/usr/bin/env', ['codex', 'exec'])", 'starts Codex'],
  ['a path to codex given to another command', 'x.spec.ts', "spawnSync('/usr/bin/nice', ['/opt/x/codex', 'exec'])", 'starts Codex'],
  ['a path joined, given to another command', 'x.spec.ts', "spawnSync('/usr/bin/nice', [join(dir, 'codex')])", 'starts Codex'],
  ['arguments held in a const', 'x.spec.ts', "const args = ['codex', 'exec']\nspawnSync('/usr/bin/env', [...args])", 'starts Codex'],
  ['codex after another word of the runner', 'x.spec.ts', "spawnSync('node', ['run-eval.mjs', '--condition', 'codex'])", 'starts Codex'],
  ['the pinned link', 'x.spec.ts', "spawnSync('/usr/bin/time', [`${bin}/codex`])", 'starts Codex'],
  ['codex among the rest a helper is given', 'x.ts', `${CP}const run = (bin: string, ...args: string[]) => spawnSync(bin, args)\nrun('/usr/bin/env', 'x', '/opt/x/codex')`, 'starts Codex'],
  // Code in a string, which a child runs.
  ['a start in a string', 'x.spec.ts', "fake(`require('node:child_process').execFileSync('codex', ['exec'])`)", 'starts Codex'],
  ['a start in a raw string', 'x.spec.ts', "const BODY = String.raw`const { spawn } = require('node:child_process'); spawn('codex')`", 'starts Codex'],
  // A look for it.
  ['a look by the shell', 'lib/x.ts', "spawnSync('sh', ['-c', 'command -v codex'])", 'looks for codex'],
  ['a look by which', 'x.mjs', "const line = 'which codex'", 'looks for codex'],
  ['a look where Homebrew keeps it', 'lib/codexExec.ts', "const bin = '/opt/homebrew/Caskroom/codex/0.172.0/bin'", 'looks for codex'],
  // An end by name, wherever it stands.
  ...['pkill', 'killall', 'pgrep'].flatMap((name): [string, string, string, string][] => [
    [`${name} in a shell line`, 'x.spec.ts', `spawnSync('sh', ['-c', '${name} -f x'])`, 'by its name'],
    [`${name} as a command`, 'lib/codex.ts', `execFileSync('/usr/bin/${name}', ['x'])`, 'by its name'],
    [`${name} in a check`, 'checks/stops.ts', `const line = "${name} x"`, 'by its name'],
  ]),
  // The module whose load touches the person's ~/.harness.
  ['an import of deviceClaude', 'lib/codexConfig.ts', "import { DIAL_START_LINE } from '../../../src/deviceClaude/start.js'", 'imports deviceClaude'],
  ['an export from it', 'lib/x.ts', "export * from '../../../src/deviceClaude/start.js'", 'imports deviceClaude'],
  ['a late import of it', 'x.spec.ts', "const { x } = await import('../../src/deviceClaude/start.js')", 'imports deviceClaude'],
  ['a require of it', 'x.mjs', "require('../../dist/deviceClaude/start.js')", 'imports deviceClaude'],
  ["vitest's import of it", 'x.spec.ts', "await vi.importActual('../../src/deviceClaude/start.js')", 'imports deviceClaude'],
  ['an import of it for its side effects', 'lib/codex.ts', "import '../../../src/deviceClaude/start.js'", 'imports deviceClaude'],
  // The test seam.
  ['the seam set', 'x.spec.ts', 'seam.stub = stub', 'sets the seam'],
  ['the seam set in the runner', 'run-eval.mjs', 'seam.table = () => []', 'sets the seam'],
  ['the seam set by a computed name', 'lib/codexExec.ts', "seam['waitMs'] = 1", 'sets the seam'],
  ['the seam set if it was not', 'lib/codexExec.ts', 'seam.stub ??= stub', 'sets the seam'],
  ['the seam set by a word not its own', 'lib/codexExec.ts', "import { seam as s } from './codexSeam.js'\ns.stub = stub", 'sets the seam'],
  ['the seam set through its module', 'lib/codexExec.ts', "import * as m from './codexSeam.js'\nm.seam.stub = stub", 'sets the seam'],
  ['the seam set whole', 'lib/codexExec.ts', 'Object.assign(seam, { stub })', 'sets the seam'],
  // The runner's environment.
  ['the environment spread', 'lib/codexStage.ts', 'const env = { ...process.env, HOME: home }', "the runner's environment"],
  ['the environment spread in the door', 'lib/codex.ts', 'const env = { ...process.env }', "the runner's environment"],
  ['the environment spread in a check', 'checks/login.ts', 'spawn(node, args, { env: { ...process.env } })', "the runner's environment"],
  ['the environment handed on', 'checks/login.ts', 'spawn(node, args, { env: process.env })', "the runner's environment"],
  ['the environment copied', 'lib/codexExec.ts', 'Object.assign(env, process.env)', "the runner's environment"],
  ['the environment under another name', 'lib/codexExec.ts', 'const env = process.env', "the runner's environment"],
  ['the environment taken from process', 'lib/codexExec.ts', 'const { env } = process', "the runner's environment"],
  ['the environment from its module', 'lib/codexExec.ts', "import { env } from 'node:process'", "the runner's environment"],
]

/** Another form each, all of a file that is on no list, where nothing of it may be. */
const FORMS: [string, string, string][] = [
  ['a helper with a parameter', 'checks/x.ts', `${CP}const start = (bin: string, args: string[]) => spawnSync(bin, args)\nstart('codex', ['exec', 'hi'])`],
  ['a helper function', 'x.spec.ts', `${CP}function run(bin: string) { return spawnSync(bin, ['exec']) }\nrun('/opt/homebrew/bin/codex')`],
  ['a shell with its line on its input', 'x.spec.ts', `${CP}spawnSync('/bin/sh', { input: 'codex exec hi' })`],
  ['a shell with its line on its input, and arguments', 'x.spec.ts', `${CP}spawnSync('/bin/sh', ['-s'], { input: 'exec codex exec hi' })`],
  ['a script written and then run', 'x.spec.ts', `${CP}writeFileSync(bin, '#!/bin/sh\\nexec codex exec hi\\n')\nspawnSync(bin)`],
  ['the process replaced', 'x.spec.ts', "process.execve('/opt/homebrew/bin/codex', ['codex', 'exec'])"],
  ['a start bound', 'x.spec.ts', `${CP}const go = spawn.bind(null)\ngo('codex')`],
  ['a start called', 'x.spec.ts', `${CP}spawn.call(null, 'codex', ['exec'])`],
  ['a start applied', 'x.spec.ts', `${CP}spawn.apply(null, ['codex', ['exec']])`],
  ['a start applied by Reflect', 'x.spec.ts', `${CP}Reflect.apply(spawn, null, ['codex'])`],
  ['a start after a comma', 'x.spec.ts', `${CP}(0, spawn)('codex')`],
  ['a start in an object', 'x.spec.ts', `${CP}const h = { go: spawn }\nh.go('codex')`],
  ['a start in a late import, two deep', 'x.mjs', "const { default: { spawn: go } } = await import('node:child_process')\ngo('codex')"],
  ['a start of a module required in an import', 'x.ts', "import cp = require('node:child_process')\ncp.exec(codexLine)"],
  ['a start by a name that satisfies', 'x.ts', `${CP}const go = spawn satisfies object\ngo('codex')`],
  ['a start by a name that is cast', 'x.ts', `${CP}const go = <any>spawn\ngo('codex')`],
  ['a tagged template', 'x.ts', "import { $ } from 'zx'\nawait $`codex exec hi`"],
  ['a start exported again by another name', 'lib/x.ts', "export { spawn as go } from 'node:child_process'"],
  ['all of it exported again', 'lib/x.ts', "export * from 'node:child_process'"],
  ['a start that is imported, exported', 'x.ts', `${CP}export { spawn }`],
  ['a start that is imported, exported by another name', 'x.ts', `${CP}export { spawn as go }`],
  ['a start that is imported, exported as all there is', 'x.ts', `${CP}export default spawn`],
  ['a start that is given by a condition', 'x.ts', `${CP}const go = ok ? spawn : other`],
  ['a start that is given when there is none', 'x.ts', `${CP}const run = (go = spawn) => go('ls')`],
  ['a name given later', 'x.ts', `${CP}let bin\nbin = 'codex'\nspawnSync(bin)`],
  ['a path a function gave', 'x.ts', `${CP}const bin = pathOf('codex')\nspawnSync(bin)`],
  ['a property of an object', 'x.ts', `${CP}const o = { bin: '/opt/homebrew/bin/codex' }\nspawnSync(o.bin)`],
  ['a list of words, taken apart', 'x.ts', `${CP}const [bin, ...args] = ['codex', 'exec']\nspawnSync(bin, args)`],
  ['a loop over the words', 'x.ts', `${CP}for (const bin of ['codex']) spawnSync(bin)`],
  ['a map of the words', 'x.ts', `${CP};['codex'].map((bin) => spawnSync(bin))`],
  ['a map of the words, given the start', 'x.ts', `${CP};['codex'].map(spawnSync)`],
  ['the link read back', 'x.ts', `${CP}linkPinned(dir)\nspawnSync(readlinkSync(join(dir, 'codex')))`],
  ['the link, by its folder', 'x.ts', `${CP}linkPinned(dir)\nconst [only] = readdirSync(dir)\nspawnSync(join(dir, only))`],
  ['a login', 'x.ts', `${CP}spawnSync('/usr/bin/login', ['-f', 'me', '/opt/x/codex'])`],
  ['an app opened', 'x.ts', `${CP}spawnSync('/usr/bin/open', ['-a', 'Codex'])`],
  ['codex by its long name', 'x.ts', `${CP}spawnSync('/usr/bin/env', ['codex-aarch64-apple-darwin', 'exec'])`],
  ['its host', 'x.ts', `${CP}spawnSync('/usr/bin/env', ['/opt/x/codex-code-mode-host'])`],
  ['a worker', 'x.ts', "new Worker(`require('child_process').spawn('codex')`, { eval: true })"],
  ['a worker of a file', 'x.ts', "import { Worker } from 'node:worker_threads'\nnew Worker(file)"],
  ['codex after another word, of no harness', 'x.ts', `${CP}spawnSync('/usr/bin/env', ['device', 'codex', 'exec'])`],
  ["an export of the tree's own, by another name", 'x.ts', "import { spawnGroup as go } from './lib/agents.js'\ngo('codex', [], st, 0)"],
  ['a start in a class', 'x.ts', `${CP}class A { go = spawn; run() { this.go('codex') } }`],
  ['a shell line joined', 'x.ts', `${CP}spawnSync('sh', ['-c', ['codex', 'exec'].join(' ')])`],
  ['a find that starts it', 'x.ts', `${CP}spawnSync('/usr/bin/find', [dir, '-name', 'codex', '-exec', '{}', ';'])`],
  ['a start by what is on the input', 'x.ts', `${CP}spawnSync('/usr/bin/xargs', [], { input: '/opt/x/codex exec' })`],
  ["the tree's own terminal", 'x.spec.ts', "import { inTerminal } from './testing/codexFake.js'\ninTerminal(keys, '/opt/homebrew/bin/codex', ['exec', 'hi'], { cwd, env })"],
  ['a module got by its name', 'x.ts', "process.getBuiltinModule('child_process').spawnSync(bin)"],
  ['the seam set in a string, by its name alone', 'x.spec.ts', 'const body = `seam.stub = stub`'],
  ['the seam set in a string, through its module', 'x.spec.ts', 'const body = `m.seam.stub = stub`'],
  ['the seam set whole in a string', 'x.spec.ts', 'const body = `Object.assign(seam, { stub })`'],
  ['the seam cast', 'lib/codexExec.ts', "import { seam } from './codexSeam.js'\n;(seam as any).stub = stub"],
  ['the seam asserted', 'lib/codexExec.ts', "import { seam } from './codexSeam.js'\nseam!.stub = stub"],
  ['the seam by another name', 'lib/codexExec.ts', "import { seam } from './codexSeam.js'\nconst s = seam\ns.stub = stub"],
  ['the seam of a late import', 'run-eval.mjs', "const { seam: s } = await import('./lib/codexSeam.ts')\ns.stub = stub"],
  ["the seam by its module's element", 'lib/x.ts', "import * as m from './codexSeam.js'\nm['seam'].stub = stub"],
  ['the seam set as a list is taken apart', 'lib/codexExec.ts', "import { seam } from './codexSeam.js'\n;({ stub: seam.stub } = x)"],
  ['the seam set as another is', 'lib/codexExec.ts', "import { seam } from './codexSeam.js'\n;[seam.stub] = x\nfor (seam.stub of x) go()"],
  ['the seam set whole, cast', 'lib/x.ts', "import { seam } from './codexSeam.js'\nObject.assign(seam as any, { stub })"],
  ["the seam's stub removed", 'lib/codexExec.ts', "import { seam } from './codexSeam.js'\ndelete seam.stub"],
  ["the preload's own function", 'lib/codexExec.ts', "import { setSeam } from '../testing/codexPreload.js'\nsetSeam({ stub })"],
  ['the preload loaded by the runner', 'run-eval.mjs', "import './testing/codexPreload.ts'"],
  ['the seam made of the environment', 'lib/codexSeam.ts', 'export const seam = { stub: process.env.STUB ? { base: process.env.STUB, oauth: true } : null }'],
  ['the seam made with a stub', 'lib/codexSeam.ts', "export const seam = { stub: { base: 'http://127.0.0.1:1', oauth: true } }"],
  ['the environment of the global', 'lib/codex.ts', 'const e = { ...globalThis.process.env }'],
  ['the environment by its element', 'lib/codex.ts', "const e = { ...process['env'] }"],
  ['the environment of the module', 'lib/codex.ts', "import * as p from 'node:process'\nconst e = { ...p.env }"],
  ["the environment of the module's default", 'lib/codex.ts', "import p from 'node:process'\nconst e = { ...p.env }"],
  ['the environment by another name of process', 'lib/codex.ts', 'const p = process\nconst e = { ...p.env }'],
  ['the environment, if there is one', 'lib/codex.ts', 'const e = { ...process?.env }'],
  ['the environment left out of a start', 'lib/codexExec.ts', `${CP}execFileSync('/usr/bin/x', [], { cwd })`],
  ['the environment in the check', 'codex-check.ts', 'const e = { ...process.env }'],
  ['the environment in the runner', 'run-eval.mjs', 'const e = { ...process.env }'],
  ['the environment where agents are run', 'lib/agents.ts', 'const e = { ...process.env }'],
  ['the product\'s environment', 'lib/x.ts', "import { env } from '../../../src/config/env.js'"],
  ["the product's plugin", 'lib/x.ts', "import { x } from '../../../src/devices/claudePlugin.js'"],
  // The message words alone are let in (testing/relayed.ts); the service that sends them is the product's to run.
  ["the product's message service", 'testing/relayed.ts', "import { x } from '../../../src/messages/service.js'"],
  // The message words load config/env.ts, which moves files under the person's real home outside vitest's guard: only a
  // spec, or testing/relayed.ts, which a spec alone loads, may import them. A runner loads some files of testing/
  // (codex-check.ts, checks/), so no other of them may load either.
  ["the product's message words in a runner", 'lib/x.ts', "import { note } from '../../../src/messages/model.js'"],
  ["the product's message words in the runner", 'run-eval.mjs', "const { note } = await import('../../src/messages/model.js')"],
  ["the product's message words in another file of testing/", 'testing/x.ts', "import { note } from '../../../src/messages/model.js'"],
  ["the relayed frame in another file of testing/", 'testing/x.ts', "import { deliveryText } from './relayed.js'"],
  ["the relayed frame, loaded later, in another file of testing/", 'testing/x.mjs', "const { deliveryText } = await import('./relayed.js')"],
  ["the relayed frame passed on by another file of testing/", 'testing/x.ts', "export { deliveryText } from './relayed.js'"],
  ["the product's environment, by a path that begins here", 'lib/x.ts', "import { env } from './../../../src/config/env.js'"],
  ['a package by its path', 'lib/x.ts', "import { execa } from '../../../node_modules/execa/index.js'"],
  ['what lies beside this folder', 'x.ts', "const { x } = await import('../other/x.js')"],
  ["what the product's file is named for, elsewhere", 'x.ts', "import { x } from '../other/src/devices/dialSkill.js'"],
  ['what this process was started with, changed', 'x.ts', 'process.execArgv.push(PRELOAD)'],
  ['an end by its inner name', 'x.ts', "process._kill(pid, 9)"],
  ['a process ended in a string', 'x.spec.ts', "const RUNNER = `process.kill(pid, 'SIGTERM')`"],
  ['a name put together', 'x.ts', `${CP}spawnSync('/usr/bin/pk' + 'ill', ['x'])`],
  ['every process ended', 'x.ts', "process.kill(-1, 'SIGKILL')"],
  ['every process ended in a string', 'x.spec.ts', "const RUNNER = `process.kill(-1, 'SIGKILL')`"],
]

/** What a file may start, reach and read: what is here is not what the forms of a start are found by. */
const MAY = ['bin', "'/bin/sh'", "'sh'", "'/usr/bin/env'", "'/usr/bin/xargs'", "'/usr/bin/find'", "'/usr/bin/login'", "'/usr/bin/open'", 'o.bin',
  'join(dir, only)', 'readlinkSync(join(dir, \'codex\'))', 'process.execPath'].flatMap((what) => [`spawnSync(${what}) inherits`, `spawnSync(${what})`])
const STARTS = FORMS.filter(([, path, text]) => /^(checks\/)?x\./.test(path) && text.startsWith(CP) && !text.includes('pk'))

/** What is no fault, and what its file's list must have for it. */
const FINE: [string, string, string, string[]?][] = [
  ['the door itself', 'lib/codex.ts', "const bin = find('codex')\nspawn(bin, args)\nspawnSync('/opt/x/codex')\nspawn(codexBin)"],
  ['the runner told to run Codex', 'run-eval.codex.spec.ts', "spawnSync(process.execPath, ['--import', 'tsx', RUNNER, '--agents', 'codex', '--reps', '1'])", MAY],
  ['the runner told so by a const', 'run-eval.codex.spec.ts', "const args = ['--agents', 'codex']\nspawnSync(process.execPath, [RUNNER, ...args])", MAY],
  ['the fake harness asked for its hook', 'codexStage.spec.ts', "spawnSync(join(st.root, 'bin', 'harness'), ['device', 'codex', 'start'])",
    ["spawnSync(join(st.root, 'bin', 'harness')) inherits"]],
  ['the check by its file', 'codex-check.spec.ts', "spawnSync(process.execPath, ['--import', 'tsx', join(HERE, 'codex-check.ts'), 'home', dir])", MAY],
  ['a Codex home among the flags', 'run-eval.codex.spec.ts', "spawnSync(process.execPath, [RUNNER, '--codex-home', home, '--codex-stub', stub.base])", MAY],
  ["a pattern's exec", 'lib/codexRollout.ts', 'const m = /^model rerouted/.exec(codexLine)\nconst n = REROUTE.exec(codexLine)'],
  ["the Codex runner's exec", 'run-eval.mjs', "const run = await runner.exec({ run: st, prompt, codexHome, turn: 1 })"],
  ['a shell line that is not about it', 'stage.spec.ts', "spawnSync('sh', ['-c', 'git status'], { env })", MAY],
  ['a fixed word', 'lib/agents.ts', "export type AgentKind = 'claude' | 'codex'\nconst kinds = ['claude', 'codex']"],
  ['a link made by the door', 'x.real.spec.ts', "linkPinned(bin)\nconst link = join(bin, 'codex')", ['linkPinned']],
  ["the product's message words", 'testing/relayed.ts', "import { note, rendered } from '../../../src/messages/model.js'"],
  ["the product's message words in a spec", 'stage.spec.ts', "import { isMessageId } from '../../src/messages/model.js'"],
  ["the relayed frame in a spec", 'relayed.spec.ts', "import { deliveryText } from './testing/relayed.js'"],
  ["the relayed frame's types in another file of testing/", 'testing/x.ts', "import type { Delivery } from './relayed.js'"],
  ['the line read as text', 'codexConfig.spec.ts', "readFileSync(join(CLI, 'src', 'deviceClaude', 'start.ts'), 'utf8')"],
  ['the path of the line', 'codexConfig.spec.ts', "readFileSync('../../src/deviceClaude/start.ts', 'utf8')"],
  ['the seam read', 'lib/codexExec.ts', "import { seam } from './codexSeam.js'\nif (seam.stub === null) go(seam.waitMs ?? 1)", ['seam.stub', 'seam.waitMs']],
  ['the seam made', 'lib/codexSeam.ts', 'export const seam: Seam = { stub: null, table: null, waitMs: null }', ['seam: Seam = { stub: null, table: null, waitMs: null }']],
  ['the seam set by a test preload', 'testing/codexPreload.ts', "import { seam } from '../lib/codexSeam.js'\nseam.stub = stub"],
  ['one name of the environment', 'lib/codex.ts', "const path = process.env.PATH ?? ''\nconst tmp = process.env['TMPDIR']", ['process.env.PATH', "process.env['TMPDIR']"]],
  ['the whole environment, where it is listed', 'flow-rows.spec.ts', 'const env = { ...process.env }', ['...process.env']],
  ['a process ended by its pid', 'lib/codexExec.ts', "process.kill(pid, 'SIGTERM')\nconst skill = 1", ['process.kill(pid)']],
  ['a helper given what is listed', 'x.spec.ts', `${CP}const run = (bin: string, args: string[]) => spawnSync(bin, args)\nrun('/bin/sh', ['-c', 'ls'])`,
    ['spawnSync(bin) inherits', "run('/bin/sh')"]],
  ['a start in its own words, listed', 'lib/agents.ts', `${CP}promisify(execFile)(bin, [], { env })`, ['promisify(execFile)', 'promisify(execFile)(bin)']],
]

/** A file of every list, with what is given here beside its own. */
const may = (path: string, uses: string[]): Record<string, string[]> => ({ [path]: uses })

describe('scanFaults', () => {
  it.each(FAULTS)('finds %s', (_, path, text, word) => {
    const faults = scanFaults([{ path, text: `const first = 1\n${text}\n` }])
    expect(faults.length).toBeGreaterThan(0)
    // The first line is none of the fault's.
    for (const fault of faults) expect(fault).toMatch(new RegExp(`^${path.replaceAll('.', '\\.')}:[2-9] · `))
    expect(faults.join('\n')).toContain(word)
  })

  it.each(FORMS)('finds %s', (_, path, text) => {
    // Beside the two that have a start others here may call.
    const others = ['testing/codexFake.ts', 'lib/agents.ts'].filter((other) => other !== path)
    const faults = scanFaults([{ path, text }, ...others.map((other) => ({ path: other, text: readFileSync(join(HERE, other), 'utf8') }))])
    expect(faults).not.toEqual([])
    for (const fault of faults) expect(fault).toMatch(new RegExp(`^${path.replaceAll('.', '\\.')}:`))
  })

  it.each(STARTS)('finds %s, in a file that may start what it names', (_, path, text) => {
    expect(scanFaults([{ path, text }], may(path, MAY))).not.toEqual([])
  })

  it.each(FINE)('takes %s', (_, path, text, uses = []) => {
    expect(scanFaults([{ path, text }], may(path, uses))).toEqual([])
  })

  it.each(FINE.filter(([, , , uses]) => uses !== undefined))('takes %s by its list alone', (_, path, text, uses) => {
    for (const other of [{}, may('other.ts', uses!)]) expect(scanFaults([{ path, text }], other)).not.toEqual([])
  })

  it("takes what is listed where it is, and tells of what is listed and is nowhere", () => {
    const files = [{ path: 'x.ts', text: 'const a = process.env.PATH\n' }]
    expect(scanFaults(files, { 'x.ts': ['process.env.PATH'] })).toEqual([])
    expect(unused(files, { 'x.ts': ['process.env.PATH'] })).toEqual([])
    expect(unused(files, { 'x.ts': ['process.env.PATH', 'process.env.HOME'], 'gone.ts': ['seam.stub'] })).toEqual(['x.ts · process.env.HOME', 'gone.ts · seam.stub'])
  })

  it.each(['x.sh', 'lib/x.py', 'bin/x', 'checks/x.swift', 'testing/x.wasm', 'x.node', 'Makefile', 'x.ts.bak', 'package.lock', '.env'])(
    'is told of %s, a kind of file it does not read', (path) => {
      expect(scanFaults([{ path, text: '' }])).toEqual([`${path} · is of a kind the scan does not read`])
    })

  it.each(['x.js', 'x.cjs', 'x.mts', 'x.cts', 'x.tsx', 'x.jsx', 'lib/x.mjs'])('reads %s', (path) => {
    expect(scanFaults([{ path, text: "spawn('codex')" }])).not.toEqual([])
  })

  it('takes what holds no code, and what the agent is given, which nothing here loads', () => {
    for (const path of ['README.md', '.gitignore', 'lib/x.json', 'test-data/x.jsonl', 'scenarios/a/bin/gh', 'scenarios/a/repo/x.js', 'crowd/x.sh', 'flow/v1/x.html',
      'flow-holdout/v1/x.html', 'flow-codex-holdout/x.html', 'flow-holdout2/v1/x.html', 'flow-codex-holdout2/x.html',
      'flow-holdout3/v1/x.html', 'flow-codex-holdout3/x.html', 'flow-holdout4/v1/x.html', 'flow-codex-holdout4/x.html',
      'flow-holdout5/v1/x.html', 'flow-codex-holdout5/x.html', 'flow-lead/v1/x.html', 'flow-codex-lead/x.html',
      // What a climb round writes beside its rows.
      'flow-climb/baseline/progress.txt', 'flow-codex-climb/baseline/report.html', 'flow-climb-test/v1/progress.txt', 'flow-codex-climb-test/v1/report.html',
      'flow-close/baseline/progress.txt', 'flow-close-holdout/baseline/progress.txt', 'flow-close-ring/v1/report.html',
      'flow-long/baseline/.kept/long-train-1.claude.crowd/10/root/bin/gh', 'flow-long/baseline/.kept/long-train-1.claude.crowd/10/root/repo/x.js']) {
      expect(scanFaults([{ path, text: "spawn('codex')" }]), path).toEqual([])
    }
    for (const from of ['./scenarios/a/repo/x.js', '../test-data/x.js', './flow/v1/x.mjs', './flow-holdout/v1/x.mjs', './flow-long/v1/x.mjs', './flow-holdout2/v1/x.mjs', './flow-holdout3/v1/x.mjs', './flow-holdout4/v1/x.mjs', './flow-holdout5/v1/x.mjs', './flow-lead/v1/x.mjs', './flow-climb/v1/x.mjs', './flow-codex-climb-test/v1/x.mjs', './flow-close/v1/x.mjs', './flow-close-holdout/v1/x.mjs', './flow-close-ring/v1/x.mjs']) {
      expect(scanFaults([{ path: 'x.ts', text: `import { x } from '${from}'` }]), from).not.toEqual([])
    }
    expect(scanFaults([{ path: 'x.ts', text: "import { x } from './lib/scenarios.js'" }])).toEqual([])
  })

  it('finds the fault in the file that has it, and each of several', () => {
    expect(scanFaults([
      { path: 'lib/a.ts', text: 'const a = 1\n' },
      { path: 'lib/b.ts', text: "spawn('codex')\nconst b = 1\nspawn('codex')\n" },
      { path: 'c.spec.ts', text: 'seam.stub = null\n' },
    ]).map((fault) => fault.split(' · ').slice(0, 2).join(' · '))).toEqual([
      'lib/b.ts:1 · starts Codex outside lib/codex.ts', 'lib/b.ts:1 · starts what is not on its list',
      'lib/b.ts:3 · starts Codex outside lib/codex.ts', 'lib/b.ts:3 · starts what is not on its list',
      'c.spec.ts:1 · names or sets the seam in a way that is not on its list',
    ])
  })

  it('takes the words the scan itself is written in, and no start of Codex there', () => {
    for (const path of ['testing/scan.ts', 'codex-scan.spec.ts']) {
      expect(scanFaults([{ path, text: "const planted = \"spawn('codex'); pkill; which codex\"" }])).toEqual([])
      expect(scanFaults([{ path, text: "spawn('codex')" }])).toContain(`${path}:1 · starts Codex outside lib/codex.ts`)
    }
  })
})

describe('the tree', () => {
  const files = readdirSync(HERE, { recursive: true, withFileTypes: true })
    .filter((one) => !one.isDirectory())
    .map((one) => relative(HERE, join(one.parentPath, one.name)))
    .map((path) => ({ path, text: readFileSync(join(HERE, path), 'utf8') }))

  it('has the door', () => {
    expect(existsSync(join(HERE, 'lib', 'codex.ts'))).toBe(true)
  })

  it('starts Codex only there, ends nothing by its name, loads nothing of the person, and does nothing else that is not on the list', () => {
    // The scan looked at something: the runner, the stage and the door are in it.
    for (const path of ['run-eval.mjs', 'lib/stage.ts', 'lib/codex.ts', 'run-eval.spec.ts']) expect(files.map((file) => file.path)).toContain(path)
    expect(scanFaults(files)).toEqual([])
  })

  it('has all that is on the list', () => {
    expect(unused(files)).toEqual([])
  })

  it.each(Object.keys(LIST))('a start, an end and a read that are not on its list are found in %s', (path) => {
    const { text } = files.find((file) => file.path === path)!
    const planted = [
      ["spawnSync('/usr/bin/other', [])", 'starts what is'], ["process.kill(otherPid, 'SIGTERM')", 'ends a process that is'],
      ['go(process.env.OTHER)', "reads the runner's environment"], ['go(seam.other)', 'names or sets the seam'],
    ]
    const lines = text.split('\n').length
    const faults = scanFaults([{ path, text: [text, ...planted.map(([code]) => code)].join('\n') }])
    for (const [i, [, what]] of planted.entries()) {
      // The door's own starts are not asked, and a test's own files may set the seam.
      const asked = !(path === 'lib/codex.ts' && i === 0) && !(path.startsWith('testing/') && i === 3)
      expect(faults.some((fault) => fault.startsWith(`${path}:${lines + i + 1} · ${what}`)), what).toBe(asked)
    }
  })

  it('lists no start of what is named for Codex', () => {
    expect(Object.values(LIST).flat().filter((use) => /\((.*\bcodex|.*CODEX)/i.test(use))).toEqual([])
  })
})
