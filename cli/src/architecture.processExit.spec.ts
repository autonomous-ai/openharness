/**
 * `process.exit` can hang Node for good: the exit waits on a garbage collection the dying process never finishes
 * (nodejs/node#54918). It hung hooks and commands agents run, and the agent waiting on them, for good (#5784). So a
 * hook and a command agents run end by themselves (set process.exitCode and return, or lib/processEnd.ts endHere), and
 * this lists each file that still calls `process.exit`, with its count and why. The list only shrinks: a new call, or a
 * count left above what a file now calls, fails.
 *
 * Every .ts, .mjs and .cjs under cli/src and cli/hook is read as code, comments aside, but specs, tests, fixtures and
 * the test helpers. A call and the function handed on (`.on('x', process.exit)`) both count, and so does a script kept
 * as text in a file (an engine's hook, the MCP shim): it counts as that file's.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { sourceFiles, withoutComments } from './testing/sourceFiles.js'

const CLI = join(__dirname, '..')

/** Each file of [folder] (a folder of cli/) this reads, as a path from cli/. */
const read = (folder: string): string[] => sourceFiles(join(CLI, folder))
  .filter((file) => /\.(ts|mjs|cjs)$/.test(file) && !/\.(spec|test)\.ts$/.test(file) && !/(^|\/)(__fixtures__|testing)\//.test(file))
  .map((file) => `${folder}/${file}`)

const codeOf = (file: string): string => withoutComments(readFileSync(join(CLI, file), 'utf8').split('\n'), false).join('\n')

/** Each file that calls `process.exit`, with how many times. */
function exitCounts(): Map<string, number> {
  const counts = new Map<string, number>()
  for (const file of [...read('src'), ...read('hook')]) {
    const count = codeOf(file).match(/\bprocess\s*\.\s*exit\b/g)?.length ?? 0
    if (count) counts.set(file, count)
  }
  return counts
}

const ENGINE_READER = { count: 1, why: 'an engine reader process, recycled' }

/** Each file of cli/ that still calls `process.exit`, as a path from cli/, with how many times and why. */
const EXITS: Readonly<Record<string, { count: number; why: string }>> = {
  'src/cli.ts': { count: 126, why: "people's commands (#5784, scope A)" },
  'src/config/env.ts': { count: 2, why: 'start-time refusals of an invalid environment' },
  'src/core/main.ts': { count: 7, why: 'the core' },
  'src/e2e/runGridSwitchTrace.ts': { count: 1, why: '`harness e2e`' },
  'src/e2e/runMatrix.ts': { count: 1, why: '`harness e2e`' },
  'src/engines/kit/launchStartup.ts': { count: 5, why: 'launch probes, scripts kept as text' },
  'src/engines/kit/windowsInstall.ts': { count: 2, why: 'the Windows install wrapper, a script kept as text' },
  'src/engines/others/readerRequests.ts': ENGINE_READER,
  'src/engines/worker/backgroundJobRequests.ts': ENGINE_READER,
  'src/engines/worker/liveRequests.ts': ENGINE_READER,
  'src/engines/worker/modelControlRequests.ts': ENGINE_READER,
  'src/engines/worker/nativeControlRequests.ts': ENGINE_READER,
  'src/engines/worker/process.ts': ENGINE_READER,
  'src/engines/worker/providerMoveRequests.ts': ENGINE_READER,
  'src/engines/worker/questionControlRequests.ts': ENGINE_READER,
  'src/engines/worker/restartRequests.ts': ENGINE_READER,
  'src/engines/worker/resumeRepairRequests.ts': ENGINE_READER,
  'src/engines/worker/runtimeRequests.ts': ENGINE_READER,
  'src/engines/worker/screenRequests.ts': ENGINE_READER,
  'src/engines/worker/submissionRequests.ts': ENGINE_READER,
  'src/entry.ts': { count: 1, why: "an old Team account's boot job" },
  'src/harnessd/master.ts': { count: 1, why: 'harnessd' },
  'src/homeMove/start.ts': { count: 1, why: "the daemon's start" },
  'src/lib/connectors/mcpShimSource.ts': { count: 2, why: 'the MCP shim, a script kept as text' },
  'src/lib/daemonState.ts': { count: 1, why: "failForegroundStart, and people's commands through onErrorExit" },
  'src/lib/daemonStop.ts': { count: 1, why: "the daemon's stop" },
  'src/lib/engineProcess.ts': { count: 1, why: 'launch probes, a script kept as text' },
  'src/lib/log.ts': { count: 1, why: "harnessd and the services' processes, on a fatal error" },
  'src/masterProcess.ts': { count: 1, why: 'harnessd' },
  'src/serviceProcess.ts': { count: 1, why: "the services' processes" },
  'src/services/agentBrowser/fakePodman.ts': { count: 1, why: 'a stand-in podman' },
  'src/services/process.ts': { count: 1, why: "the services' processes" },
  'src/services/updaterProcess.ts': { count: 1, why: 'the updater' },
}

/** One line per problem of [counts] (each file's `process.exit`s) against [table]. */
function exitsAgainst(table: Readonly<Record<string, { count: number; why: string }>>, counts: ReadonlyMap<string, number>): string[] {
  const problems: string[] = []
  for (const [file, count] of counts) {
    const row = table[file]
    const times = `${count} time${count === 1 ? '' : 's'}`
    if (!row) problems.push(`${file} calls process.exit ${times} and has no row: end it by itself (set process.exitCode and return, or lib/processEnd.ts endHere) (#5784)`)
    else if (count > row.count) problems.push(`${file} calls process.exit ${times}, its row allows ${row.count}: end the new one by itself (#5784)`)
    else if (count < row.count) problems.push(`lower ${file}'s row to ${count}: the list only shrinks`)
  }
  for (const file of Object.keys(table)) if (!counts.has(file)) problems.push(`remove ${file}'s row: it no longer calls process.exit`)
  return problems
}

const ROW = { count: 1, why: 'a fixture' }

it('a file that calls process.exit with no row is a problem', () => {
  expect(exitsAgainst({}, new Map([['src/new.ts', 1]]))).toEqual([
    'src/new.ts calls process.exit 1 time and has no row: end it by itself (set process.exitCode and return, or lib/processEnd.ts endHere) (#5784)',
  ])
})

it('a count above its row names both counts', () => {
  const [problem] = exitsAgainst({ 'src/a.ts': ROW }, new Map([['src/a.ts', 3]]))
  expect(problem).toContain('src/a.ts')
  expect(problem).toContain('3 times')
  expect(problem).toContain('its row allows 1')
})

it('a count below its row asks to lower it', () => {
  expect(exitsAgainst({ 'src/a.ts': { count: 4, why: 'a fixture' } }, new Map([['src/a.ts', 2]])))
    .toEqual(["lower src/a.ts's row to 2: the list only shrinks"])
})

it('a row for a file that no longer calls it asks to remove the row', () => {
  expect(exitsAgainst({ 'src/a.ts': ROW }, new Map())).toEqual(["remove src/a.ts's row: it no longer calls process.exit"])
})

it('a count at its row is no problem', () => {
  expect(exitsAgainst({ 'src/a.ts': ROW }, new Map([['src/a.ts', 1]]))).toEqual([])
})

it('every file that calls process.exit has its row, at its count', () => {
  expect(exitsAgainst(EXITS, exitCounts())).toEqual([])
})

it('the hooks and what ends by itself keep no row', () => {
  const ended = ['hook/notify.mjs', 'hook/statusline.mjs', 'src/engines/kit/messagesHook.ts', 'src/lib/commandFailure.ts',
    'src/lib/processEnd.ts', 'src/config/loadEnv.ts']
  expect(ended.filter((file) => file in EXITS)).toEqual([])
})

it('only cli.ts, config/loadEnv.ts and lib/commandFailure.ts end through endHere', () => {
  // An `Ended` that meets an unhandledRejection listener (the core's fatal guard) is a fault there, so endHere stays
  // with what runs before any such listener (#5784). A local function of the same name (core/browserStreams.ts) is not it.
  const callers = [...read('src'), ...read('hook')]
    .filter((file) => file !== 'src/lib/processEnd.ts'
      && /\bimport\s*\{[^}]*\bendHere\b[^}]*\}\s*from\s*['"][^'"]*\/processEnd\.js['"]/.test(codeOf(file)))
  expect(callers.sort()).toEqual(['src/cli.ts', 'src/config/loadEnv.ts', 'src/lib/commandFailure.ts'])
})
