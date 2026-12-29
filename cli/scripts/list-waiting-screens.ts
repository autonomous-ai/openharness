// Writes the waiting-screen snapshot of Claude Code or Codex at one version (#5625): the vendor's own sources that can
// draw a screen waiting on the person, committed so the check reads them offline.
//
//   npx tsx scripts/list-waiting-screens.ts <claude|codex> <version>     (from cli/)
//
// It needs `git`, `npm`, `tar` and the network, on macOS or Linux. One shallow, sparse, blob-less clone per run, into
// a temporary folder of its own that is removed by its exact path, also on failure. For Claude Code it also downloads
// the binary of one fixed npm package, `@anthropic-ai/claude-code-linux-x64@<version>`, about 317 MB unpacked, into
// the same folder (#5640): its wait lines are the second source. The binary is read as bytes, never run. The parsing
// lives in src/engines/waitingScreens/; this script only fetches and writes.
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CLAUDE_SCREENS } from '../src/engines/waitingScreens/claude.js'
import { claudeSources } from '../src/engines/waitingScreens/claudeSources.js'
import { claudeBinarySources } from '../src/engines/waitingScreens/claudeWaitLines.js'
import { codexSources } from '../src/engines/waitingScreens/codexSources.js'
import type { Engine, Source } from '../src/engines/waitingScreens/ledger.js'
import { snapshotFile, snapshotOf, snapshotText } from '../src/engines/waitingScreens/snapshot.js'
import { rewordedScreens } from '../src/engines/waitingScreens/verify.js'

const USAGE = 'usage: npx tsx scripts/list-waiting-screens.ts <claude|codex> <version>'
const VERSION = /^\d+\.\d+\.\d+$/
const TEMP_PREFIX = join(tmpdir(), 'waiting-screens-')
// The one package the binary comes from, on every host: the lister reads the Linux x64 binary on macOS too (#5640).
const CLAUDE_BINARY_PACKAGE = '@anthropic-ai/claude-code-linux-x64'
// 2.1.351's binary is about 317 MB; a file far past that is not the binary this reads.
const MAX_BINARY_BYTES = 512 * 1024 * 1024

const VENDOR = {
  claude: { repo: 'anthropics/claude-code', tag: (v: string) => `v${v}`, sparse: ['--no-cone', '/CHANGELOG.md'] },
  codex: { repo: 'openai/codex', tag: (v: string) => `rust-v${v}`, sparse: ['codex-rs/tui/src'] },
} as const

/** Runs a program with no shell and returns its stdout; throws on a failure or past `timeoutMs`. */
export type Run = (command: string, args: readonly string[], timeoutMs: number) => string

// Every call is bounded, and a missing credential fails rather than waiting on a prompt no one sees. Stderr is piped
// so it shows once, inside the error this script prints. npm's audit, fund and update notices are off: they would
// reach the network for nothing (#5640). Each runs in the run's own folder, so no project's npm config applies.
export function runIn(dir: string): Run {
  return (command, args, timeoutMs) =>
    execFileSync(command, args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        npm_config_audit: 'false',
        npm_config_fund: 'false',
        npm_config_update_notifier: 'false',
      },
    })
}

// A step's failure names the step, so a part-way failure says where it stopped (#5640).
function step<T>(name: string, work: () => T): T {
  try {
    return work()
  } catch (error) {
    throw new Error(`${name}: ${(error as Error).message}`)
  }
}

/** The one `.tgz` npm's `pack --json` answer names, with its integrity; anything else throws. */
function packed(answer: string): { filename: string; integrity: string } {
  const list = JSON.parse(answer) as unknown
  const entry = Array.isArray(list) && list.length === 1 ? (list[0] as Record<string, unknown>) : undefined
  const filename = entry?.filename
  const integrity = entry?.integrity
  // A bare file name only: the tarball is opened inside the run's folder, never through a path npm gives.
  if (typeof filename !== 'string' || basename(filename) !== filename || !filename.endsWith('.tgz')) {
    throw new Error('its answer names no single .tgz')
  }
  if (typeof integrity !== 'string' || !/^sha\d+-[A-Za-z0-9+/=]+$/.test(integrity)) {
    throw new Error(`its answer gives ${filename} no integrity`)
  }
  return { filename, integrity }
}

/**
 * Fetches Claude Code's Linux x64 binary at `version` into `dir`, which the caller made and removes: npm's tarball and
 * its cache, then only `package/claude` out of it. `ref` names the package and the tarball's integrity.
 */
export function fetchClaudeBinary(
  version: string,
  dir: string,
  run: Run = runIn(dir),
  maxBytes = MAX_BINARY_BYTES,
): { ref: string; file: string } {
  const spec = `${CLAUDE_BINARY_PACKAGE}@${version}`
  // The cache is inside the run's folder, so nothing of the package stays behind.
  const answer = step('npm pack', () =>
    run('npm', ['pack', spec, '--json', '--ignore-scripts', '--pack-destination', dir, '--cache', join(dir, 'npm-cache')], 600_000))
  const { filename, integrity } = step('npm pack', () => packed(answer))
  step('tar', () => run('tar', ['-xzf', join(dir, filename), '-C', dir, 'package/claude'], 120_000))
  const file = join(dir, 'package', 'claude')
  step('package/claude', () => {
    const stat = lstatSync(file)
    if (!stat.isFile()) throw new Error('not a regular file')
    if (stat.size > maxBytes) throw new Error(`${stat.size} bytes, over ${maxBytes}`)
  })
  return { ref: `${spec} ${integrity}`, file }
}

function listSources(engine: Engine, version: string, dir: string, run: Run): { vendorRef: string; sources: Source[] } {
  const vendor = VENDOR[engine]
  const tag = vendor.tag(version)
  const repo = join(dir, 'repo')
  const git = (args: string[]) => run('git', args, 120_000)
  git(['-c', 'advice.detachedHead=false', 'clone', '--quiet', '--depth', '1', '--filter=blob:none', '--sparse',
    '--branch', tag, `https://github.com/${vendor.repo}`, repo])
  git(['-C', repo, 'sparse-checkout', 'set', ...vendor.sparse])
  const vendorRef = `${vendor.repo}@${tag} ${git(['-C', repo, 'rev-parse', 'HEAD']).trim()}`
  if (engine === 'claude') {
    const changelog = claudeSources(readFileSync(join(repo, 'CHANGELOG.md'), 'utf8'), version)
    const binary = fetchClaudeBinary(version, dir, run)
    const bytes = readFileSync(binary.file)
    const reworded = rewordedScreens(CLAUDE_SCREENS, bytes)
    if (reworded.length > 0) throw new Error(`drawn in other words now, to capture and read again: ${reworded.join(', ')}`)
    return {
      vendorRef: `${vendorRef} + ${binary.ref}`,
      sources: [...changelog, ...claudeBinarySources(bytes, version)],
    }
  }
  const root = join(repo, 'codex-rs', 'tui', 'src')
  // Sorted and `/`-separated, so the same tree lists the same sources on every machine.
  const paths = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.rs'))
    .map((path) => path.split(sep).join('/'))
    .sort()
  return { vendorRef, sources: codexSources(paths.map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }))) }
}

export function main(argv: string[], runFor: (dir: string) => Run = runIn): number {
  const [engine, version] = argv
  if (argv.length !== 2 || (engine !== 'claude' && engine !== 'codex') || !VERSION.test(version)) {
    console.error(USAGE)
    return 2
  }
  const dir = mkdtempSync(TEMP_PREFIX)
  try {
    const { vendorRef, sources } = listSources(engine, version, dir, runFor(dir))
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

// Only as the entry point, so lister.spec.ts can import the fetch (#5640).
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv.slice(2))
