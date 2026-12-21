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
