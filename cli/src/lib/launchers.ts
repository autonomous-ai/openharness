/**
 * The `harness` and `hn` launchers in the bin folder: repointing `harness` at the runtime it should run on, giving it
 * the line that starts Node on its own settings, and adding `hn` beside it on a machine installed before hn shipped.
 *
 * Its own module so the hn updater, which the core runs, can repair `hn` without loading the managed
 * runtimes' installer (runtimeInstall.ts), whose grid half is the models service's.
 */
import { accessSync, constants, lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { env } from '../config/env.js'
import { errorKind } from './log.js'
import { atomicWriteFile } from './secureState.js'

/** The trailing `exec …` line, which names the Node and the bundle. */
const EXEC_LINE = /^exec .*$/m

/**
 * The variables Node, its ICU, OpenSSL, libuv and undici read as Node starts, each a setting of Node's own (read from
 * Node 24's binary and its documentation). Every `harness` launcher starts the CLI without them, so the CLI runs on
 * the settings its release chose, whatever command runs it: the `unset` line below on macOS and Linux (install.sh,
 * install-cli.sh, `ensureLauncherLine`, `ensureLauncher`), and `pty/src/command.rs` on Windows, which
 * launchers.spec.ts holds to this list. Kept: NODE_EXTRA_CA_CERTS, SSL_CERT_FILE and SSL_CERT_DIR,
 * which load no code and which sign-in behind a corporate proxy needs, as the daemon's start keeps them
 * (startEnvironment.ts).
 */
export const NODE_START_VARIABLES: readonly string[] = [
  'NODE_OPTIONS', 'NODE_PATH', 'NODE_REPL_EXTERNAL_MODULE', 'NODE_ICU_DATA',
  'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE', 'NODE_UNIQUE_ID', 'NODE_CLUSTER_SCHED_POLICY',
  'NODE_COMPILE_CACHE', 'NODE_COMPILE_CACHE_PORTABLE', 'NODE_DISABLE_COMPILE_CACHE', 'NODE_V8_COVERAGE',
  'NODE_REDIRECT_WARNINGS', 'NODE_DEBUG', 'NODE_DEBUG_NATIVE', 'NODE_DISABLE_COLORS', 'NODE_NO_WARNINGS',
  'NODE_PENDING_DEPRECATION', 'NODE_PENDING_PIPE_INSTANCES', 'NODE_PRESERVE_SYMLINKS', 'NODE_PRESERVE_SYMLINKS_MAIN',
  'NODE_REPL_HISTORY', 'NODE_REPL_HISTORY_SIZE', 'NODE_REPL_MODE', 'NODE_NO_READLINE', 'NODE_INSPECT_RESUME_ON_START',
  'NODE_SKIP_PLATFORM_CHECK', 'NODE_TEST_CONTEXT', 'NODE_TEST_WORKER_ID', 'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_USE_ENV_PROXY', 'NODE_USE_SYSTEM_CA',
  'ICU_TIMEZONE_FILES_DIR', 'ICU_ENABLE_TENTATIVE_ERA',
  'OPENSSL_CONF', 'OPENSSL_CONF_INCLUDE', 'OPENSSL_ENGINES', 'OPENSSL_MODULES', 'OPENSSL_armcap', 'OPENSSL_ia32cap',
  'UV_THREADPOOL_SIZE', 'UV_USE_IO_URING', 'UNDICI_NO_WASM_SIMD',
]

/** The line every `harness` launcher carries just before its exec. */
export const LAUNCHER_UNSET_LINE = `unset ${NODE_START_VARIABLES.join(' ')}`

/** That line as any release wrote it, its list longer or shorter, with its newline. OpenSSL's names are part lower case. */
const UNSET_LINES = /^unset NODE_OPTIONS( [A-Za-z][A-Za-z0-9_]*)*\n/gm

/** [text] with the unset line just before [exec], which replaces its exec line, and an earlier list's line taken out. */
const withUnsetLine = (text: string, exec: string): string =>
  text.replace(UNSET_LINES, '').replace(EXEC_LINE, () => `${LAUNCHER_UNSET_LINE}\n${exec}`)

/** Whether [exec] runs the bundle at [cli], quoted or not. */
const runsCli = (exec: string, cli: string): boolean => exec.includes(cli) || exec.includes(shellQuote(cli))

/**
 * Gives the `harness` launcher that runs the installed bundle the unset line, its exec kept as it is. Run on every
 * start of the installed CLI (cli.ts), so a launcher an earlier release wrote gets it at the next `harness` command,
 * whatever Node it names and whether a master runs. A checkout or update canary never changes the real installation,
 * and a launcher that is a link, or runs another bundle, is somebody's. Says whether it rewrote it.
 */
export function ensureLauncherLine(scriptPath: string): boolean {
  // Windows' launcher is harness.exe, which clears them itself (pty/src/command.rs).
  if (process.platform === 'win32') return false
  try {
    const cli = join(env.ADAPTER_CLI_DIR, 'cli.js')
    if (realpathSync(scriptPath) !== realpathSync(cli)) return false
    const launcher = join(env.HARNESS_BIN_DIR, 'harness')
    if (!lstatSync(launcher).isFile()) return false
    const current = readFileSync(launcher, 'utf8')
    const exec = EXEC_LINE.exec(current)
    if (!exec || !runsCli(exec[0], cli)) return false
    const next = withUnsetLine(current, exec[0])
    if (next === current) return false
    // Flushed, as ensureLauncher's: a launcher a power cut emptied stops `harness` from starting until a reinstall.
    return atomicWriteFile(launcher, next, 'cache', { mode: 0o755, durable: true })
  } catch {
    // A read-only bin dir or a launcher owned by another user must not stop the command the person ran.
    return false
  }
}

/**
 * Repoints the `harness` launcher at [node].
 *
 * Three launcher shapes have shipped — the public installer's two-liner, `install-cli.sh`'s, and its
 * `--no-updates` variant carrying a comment block and `ADAPTER_UPDATE_DISABLE=true`. All three end in
 * a single `exec … cli.js "$@"` line with everything else preamble, so replacing only that line, and the
 * unset line before it, handles all three and preserves a developer's pin for free: the interpreter is
 * repaired, and the promise that no release reaches that computer on its own is untouched. Says whether
 * it rewrote it.
 */
export function ensureLauncher(node: string, log: (message: string) => void = () => {}): boolean {
  const launcher = join(env.HARNESS_BIN_DIR, 'harness')
  let current: string
  // A missing launcher means the CLI is being run some other way: writing one nobody asked for is a different feature.
  try { current = readFileSync(launcher, 'utf-8') } catch { return false }
  const cli = join(env.ADAPTER_CLI_DIR, 'cli.js')
  const exec = EXEC_LINE.exec(current)
  // Only ever rewrite a launcher that runs OUR bundle. Anything else at this path belongs to somebody else.
  if (!exec || !exec[0].includes(cli)) return false

  const next = withUnsetLine(current, `exec ${shellQuote(node)} ${shellQuote(cli)} "$@"`)
  if (next === current) return false

  try {
    // Flushed: a launcher a power cut emptied stops `harness` from starting until a reinstall.
    atomicWriteFile(launcher, next, 'cache', { mode: 0o755, durable: true })
  } catch (error) {
    // A read-only bin dir, a launcher owned by another user: said, and not worth failing a start over.
    log(`  ✗ could not repoint bin/harness at the new Node: ${errorKind(error)}`)
    return false
  }
  // Not the launcher's path nor the Node's: both are under the person's home, and the master logs this line.
  const sameNode = exec[0].startsWith(`exec ${shellQuote(node)} `) || exec[0].startsWith(`exec "${node}" `)
  log(sameNode ? '  ✓ updated bin/harness' : '  ✓ repointed bin/harness at the new Node')
  return true
}

/**
 * Add the short terminal command to an existing installation. Self-update replaces only the JS
 * bundles, so machines installed before hn shipped never re-run the installer's launcher step.
 * Run this on entry to the installed bundle, including daemon handoffs and an already-current
 * `harness update`. A checkout or update canary must never change the real installation.
 *
 * Delegate through the existing harness launcher so runtime repairs and --no-updates pins apply
 * equally to hn. Publish the complete script without replacing any existing file or symlink.
 */
export function ensureHnLauncher(scriptPath: string): boolean {
  try {
    const cli = join(env.ADAPTER_CLI_DIR, 'cli.js')
    if (realpathSync(scriptPath) !== realpathSync(cli)) return false
    const hn = join(env.HARNESS_BIN_DIR, 'hn')
    try { lstatSync(hn); return false } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
    }
    const launcher = join(env.HARNESS_BIN_DIR, 'harness')
    accessSync(launcher, constants.X_OK)
    const exec = EXEC_LINE.exec(readFileSync(launcher, 'utf8'))
    if (!exec || !runsCli(exec[0], cli)) return false

    // Exclusive: another process or the person may have made hn meanwhile, and theirs stays.
    return atomicWriteFile(hn, `#!/bin/sh\nexec ${shellQuote(launcher)} tui "$@"\n`, 'cache', { exclusive: true, mode: 0o755 })
  } catch {
    // A read-only bin dir or a racing install must not prevent the CLI or daemon from running.
    return false
  }
}

/** Lines a shipped `harness` launcher may carry before its exec: the shebang, comments, blanks, the `--no-updates`
 *  pin, and the unset line of any release. */
const LAUNCHER_PREAMBLE = /^(#.*|ADAPTER_UPDATE_DISABLE=true(; export ADAPTER_UPDATE_DISABLE)?|export ADAPTER_UPDATE_DISABLE|unset NODE_OPTIONS( [A-Za-z][A-Za-z0-9_]*)*|\s*)$/

/** A node word as the installers write it: bare `node` (the first dev installer), single-quoted, or double-quoted
 *  with nothing the shell would expand. */
const NODE_WORD = `(?:node|'(?:[^']|'\\\\'')*'|"[^"$\`\\\\]*")`
const CLI_WORD = `('(?:[^']|'\\\\'')*'|"[^"]*")`

/** Whether [content] is a launcher that runs a node on exactly [cliJs] (quoted as install.sh or install-cli.sh
 *  write it), then [extra] if given, then passes the arguments through. Only the shipped preamble may come before
 *  the exec, and nothing after it. Anything else, a different bundle, a longer path or extra lines, is somebody's. */
function runsBundle(content: string, cliJs: string, extra?: string): boolean {
  const lines = content.replace(/\n$/, '').split('\n')
  const exec = lines.pop() ?? ''
  if (!lines.every((line) => LAUNCHER_PREAMBLE.test(line))) return false
  const tail = extra ? ` ${extra}` : ''
  const matched = new RegExp(`^exec ${NODE_WORD} ${CLI_WORD}${tail} "\\$@"$`).exec(exec)
  return !!matched && (matched[1] === shellQuote(cliJs) || (matched[1] === `"${cliJs}"` && !/["$`\\]/.test(cliJs)))
}

/** Whether [content] is a `harness` launcher of ours. */
export function isOwnHarnessLauncher(content: string, cliJs: string): boolean {
  return runsBundle(content, cliJs)
}

/** Whether [content] is the `hn` that the installer or ensureHnLauncher wrote, which hands everything to [launcher]. */
export function isOwnHnLauncher(content: string, launcher: string): boolean {
  return content === `#!/bin/sh\nexec ${shellQuote(launcher)} tui "$@"\n`
}

/**
 * The entries of the bin folder that are Harness's, for `harness uninstall`: the `harness` launcher that runs this
 * install's bundle, the `hn` that hands to it, and the `tmux` link install.sh points at the managed tmux under [root].
 * Anything else there, a `harness` or `hn` somebody else wrote included, is not ours to remove: the folder is shared
 * with Claude Code's installer, uv, pipx and the person's own scripts. The `hn` of releases #365 to #500 ran the
 * bundle directly (`exec <node> <cli.js> tui "$@"`); that form is ours too.
 *
 * The path checks are lexical: pass [binDir] and [root] in the unresolved form the installer used (`$HOME/.harness`,
 * not a realpath). Callers must unlink these entries, never follow them.
 */
export function ownedBinEntries(binDir: string, cliJs: string, root: string): string[] {
  const owned: string[] = []
  const regular = (path: string): string | null => {
    try { return lstatSync(path).isFile() ? readFileSync(path, 'utf8') : null } catch { return null }
  }
  const launcher = join(binDir, 'harness')
  const harness = regular(launcher)
  if (harness !== null && isOwnHarnessLauncher(harness, cliJs)) owned.push(launcher)
  const hn = regular(join(binDir, 'hn'))
  if (hn !== null && (isOwnHnLauncher(hn, launcher) || runsBundle(hn, cliJs, 'tui'))) owned.push(join(binDir, 'hn'))
  try {
    const tmux = join(binDir, 'tmux')
    if (lstatSync(tmux).isSymbolicLink()) {
      const target = relative(root, resolve(binDir, readlinkSync(tmux)))
      const [top, ...more] = target.split(sep)
      // Only something inside the runtime folder: a managed tmux, not the folder itself or a path out of it.
      if (top === 'runtime' && more.length > 0 && !more.includes('..') && !isAbsolute(target)) owned.push(tmux)
    }
  } catch { /* no tmux link */ }
  return owned
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}
