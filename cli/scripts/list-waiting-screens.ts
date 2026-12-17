// Writes the waiting-screen snapshot of Claude Code or Codex at one version (#5625): the vendor's own sources that can
// draw a screen waiting on the person, committed so the check reads them offline.
//
//   npx tsx scripts/list-waiting-screens.ts <claude|codex> <version>     (from cli/)
//
// It needs `git` and the network, on macOS or Linux. One shallow, sparse, blob-less clone per run, into a temporary
// folder of its own that is removed by its exact path, also on failure. The parsing lives in
// src/engines/waitingScreens/; this script only fetches and writes.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { claudeSources } from '../src/engines/waitingScreens/claudeSources.js'
import { codexSources } from '../src/engines/waitingScreens/codexSources.js'
import type { Engine, Source } from '../src/engines/waitingScreens/ledger.js'
import { snapshotFile, snapshotOf, snapshotText } from '../src/engines/waitingScreens/snapshot.js'

const USAGE = 'usage: npx tsx scripts/list-waiting-screens.ts <claude|codex> <version>'
const VERSION = /^\d+\.\d+\.\d+$/
const TEMP_PREFIX = join(tmpdir(), 'waiting-screens-')

const VENDOR = {
  claude: { repo: 'anthropics/claude-code', tag: (v: string) => `v${v}`, sparse: ['--no-cone', '/CHANGELOG.md'] },
  codex: { repo: 'openai/codex', tag: (v: string) => `rust-v${v}`, sparse: ['codex-rs/tui/src'] },
} as const

// Every call is bounded, and a missing credential fails rather than waiting on a prompt no one sees. Git's stderr is
// piped so it shows once, inside the error this script prints.
function git(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
}

function listSources(engine: Engine, version: string, dir: string): { vendorRef: string; sources: Source[] } {
  const vendor = VENDOR[engine]
  const tag = vendor.tag(version)
  const repo = join(dir, 'repo')
  git(['-c', 'advice.detachedHead=false', 'clone', '--quiet', '--depth', '1', '--filter=blob:none', '--sparse',
    '--branch', tag, `https://github.com/${vendor.repo}`, repo])
  git(['-C', repo, 'sparse-checkout', 'set', ...vendor.sparse])
  const vendorRef = `${vendor.repo}@${tag} ${git(['-C', repo, 'rev-parse', 'HEAD']).trim()}`
  if (engine === 'claude') return { vendorRef, sources: claudeSources(readFileSync(join(repo, 'CHANGELOG.md'), 'utf8'), version) }
  const root = join(repo, 'codex-rs', 'tui', 'src')
  // Sorted and `/`-separated, so the same tree lists the same sources on every machine.
  const paths = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.rs'))
    .map((path) => path.split(sep).join('/'))
    .sort()
  return { vendorRef, sources: codexSources(paths.map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }))) }
}

function main(argv: string[]): number {
  const [engine, version] = argv
  if (argv.length !== 2 || (engine !== 'claude' && engine !== 'codex') || !VERSION.test(version)) {
    console.error(USAGE)
    return 2
  }
  const dir = mkdtempSync(TEMP_PREFIX)
  try {
    const { vendorRef, sources } = listSources(engine, version, dir)
    const snapshot = snapshotOf(engine, version, vendorRef, sources)
    const file = snapshotFile(engine, version)
    writeFileSync(file, snapshotText(snapshot))
    console.log(`wrote ${file}: ${snapshot.sources.length} sources`)
    return 0
  } catch (error) {
    console.error(`list-waiting-screens: ${engine} ${version}: ${(error as Error).message}`)
    return 1
  } finally {
    // Only the folder this run made: never a blank path or one outside the temp folder.
    if (dir && dir.startsWith(TEMP_PREFIX)) rmSync(dir, { recursive: true, force: true })
  }
}

process.exitCode = main(process.argv.slice(2))
