import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { agentsHelp } from './agentClient/help.js'
import { STUCK_EXIT } from './lib/windows/__fixtures__/stuckExit.js'
import { SYSTEM_FOLDERS } from './testing/testPath.js'

const ENTRY = fileURLToPath(new URL('./entry.ts', import.meta.url))
const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))
const COMMAND_FAILURE = new URL('./lib/commandFailure.ts', import.meta.url).href
const LOADER = fileURLToPath(new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url))
/** What Node and the loader need on Windows to find its temporary folder; nothing on a Mac or Linux. */
const WINDOWS_ENV = Object.fromEntries(['TEMP', 'TMP', 'SystemRoot'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
/** Node and the system's folders, never the runner's own: a command finds no engine of the developer's. Windows keeps
 *  its PATH, which its system folders are on. */
const PATH = process.platform === 'win32' ? process.env.PATH : [dirname(process.execPath), ...SYSTEM_FOLDERS].join(delimiter)
const homes: string[] = []
/** A port nobody holds, so no command reaches a daemon. */
let port = 0
beforeAll(async () => {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  port = (server.address() as { port: number }).port
  await new Promise((done) => server.close(done))
})
afterAll(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

/**
 * Node with [argv] from the sources, in a throwaway home, with an environment built from scratch: no agent variable of
 * the runner's reaches helpFor, and no real ~/.harness, daemon or tmux server is touched. `stuck`: process.exit never
 * returns. A child still running at the bound is killed by its pid.
 */
function inChild(argv: string[], stuck: boolean, input?: string): { status: number | null; stdout: string; stderr: string } {
  const home = mkdtempSync(join(tmpdir(), 'cli-ends-')); homes.push(home)
  const run = spawnSync(process.execPath, ['--import', LOADER, ...(stuck ? ['--import', STUCK_EXIT] : []), ...argv], {
    input, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', windowsHide: true,
    env: {
      ...WINDOWS_ENV, PATH, HOME: home, USERPROFILE: home, TMUX_TMPDIR: home, PORT: String(port),
      ADAPTER_DATA_DIR: join(home, 'data'), HARNESS_AUTH_DIR: join(home, 'auth'),
    },
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

/** `harness <args>`, as [inChild] runs it. */
const harness = (args: string[], stuck: boolean, input?: string) => inChild([ENTRY, ...args], stuck, input)

// process.exit can hang for good (nodejs/node#54918, #5784): these commands end by themselves, with the same words and
// code as process.exit gave them, so they end under a process.exit that never returns.
it.each([['version'], ['version', '--json'], ['--version'], ['-v'], ['--help'], ['-h'], ['help'], [],
  ['help', 'agents'], ['nope'], ['auth', 'nope']])('harness %j ends by itself, as it ended with process.exit', (...args) => {
  const stuck = harness(args, true)
  expect(stuck).toEqual(harness(args, false))
  expect(stuck.status).toBe(['nope', 'auth'].includes(args[0] ?? '') ? 1 : 0)
}, 90_000)

it('says the same words', () => {
  expect(harness(['help', 'agents'], true).stdout).toBe(`${agentsHelp()}\n`)
  expect(harness(['version'], true).stdout).toBe(`${JSON.parse(harness(['version', '--json'], true).stdout).version}\n`)
  const unknown = harness(['nope'], true)
  expect(unknown.stderr).toBe('Unknown command: nope\n')
  // No agent's variable reaches it, so the usage opens with the one line for agents (agentClient/help.ts helpFor).
  expect(unknown.stdout).toMatch(/^An agent\? Run: harness help agents\nharness v\S+ — connect this computer/)
}, 150_000)

it('a failure that reaches onError ends by itself, saying why', () => {
  const script = `import { onError } from ${JSON.stringify(COMMAND_FAILURE)}; Promise.reject(new Error('could not reach the backend')).catch(onError)`
  const { status, stdout, stderr } = inChild(['--input-type=module', '--eval', script], true)
  expect({ status, stdout }).toEqual({ status: 1, stdout: '' })
  expect(stderr).toMatch(/^Failed to start adapter: Error: could not reach the backend\n/)
}, 60_000)

/** The commands agents run. onError ends by itself and waits on what a failing command still holds, with no backstop:
 *  each of these was read for it (#5784). People's commands keep process.exit, through onErrorExit. */
const AGENTS_RUN = ['close', 'delete', 'device', 'keys', 'mcp', 'ps', 'reply', 'resume', 'route', 'send', 'settings', 'show',
  'tell', 'wait', 'watch', 'whoami']

it('fails the commands agents run through onError, and people\'s through onErrorExit', () => {
  const source = ts.createSourceFile(CLI, readFileSync(CLI, 'utf8'), ts.ScriptTarget.Latest, true)
  const names = (node: ts.Node, name: string): boolean =>
    (ts.isIdentifier(node) && node.text === name) || !!ts.forEachChild(node, (child) => names(child, name) || undefined)
  const line = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const dispatch = source.statements.find((statement): statement is ts.SwitchStatement =>
    ts.isSwitchStatement(statement) && ts.isIdentifier(statement.expression) && statement.expression.text === 'cmd')!
  // A clause with no statements of its own runs the next one's.
  const clauses: { labels: string[]; body: ts.CaseOrDefaultClause }[] = []
  let labels: string[] = []
  for (const clause of dispatch.caseBlock.clauses) {
    if (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression)) labels.push(clause.expression.text)
    if (clause.statements.length) { clauses.push({ labels, body: clause }); labels = [] }
  }
  const failing = clauses.filter(({ body }) => names(body, 'onError'))
  expect(failing.flatMap(({ labels }) => labels).sort()).toEqual(AGENTS_RUN)

  const elsewhere: number[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || failing.some(({ body }) => body === node)) return
    if (ts.isIdentifier(node) && node.text === 'onError') elsewhere.push(line(node))
    ts.forEachChild(node, visit)
  }
  visit(source)
  expect(elsewhere, 'lines of cli.ts that name onError outside the commands agents run').toEqual([])
})

// Each of the commands agents run, on its ordinary failure here (no daemon, no pane, a session nobody has), returns its
// own code: under a process.exit that never returns it ends as it does with one, so nothing it holds keeps it.
it.each([['send', 'abc', 'hi'], ['keys', 'abc', 'Enter'], ['whoami'], ['ps'], ['settings'], ['mcp'], ['show', 'abc'],
  ['reply', 'abc', 'hi'], ['route', 'abc'], ['resume', 'abc'], ['tell', 'abc', 'hi'], ['wait', 'abc'], ['watch', 'abc'],
  ['close', 'abc'], ['delete', 'abc'], ['device', 'claude', 'asked']])('harness %j ends by itself on its failure', (...args) => {
  const stuck = harness(args, true, '')
  expect(stuck.status).not.toBeNull()
  expect(stuck).toEqual(harness(args, false, ''))
}, 90_000)
