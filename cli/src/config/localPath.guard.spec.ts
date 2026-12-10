/**
 * The rule of config/localPath.ts holds for every path the CLI, the daemon, the hooks and the PTY host read (#5070):
 * - every variable read whose name says it holds a path or a program is Harness's own (HARNESS_PATH_SETTINGS, checked
 *   at every start), the OS's or the account's (OS_OWNED: never refused, taken from the account where Harness needs
 *   it), or no path at all (NOT_PATH), each with why;
 * - the home is asked of the OS in one place, accountHome, never os.homedir() (USERPROFILE on Windows);
 * - PATH is split for a lookup in one place, pathEntries (and its Rust and hook copies).
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HARNESS_PATH_SETTINGS } from './localPath.js'

const REPO = join(import.meta.dirname, '..', '..', '..')

/** What Windows, the account or another program owns. Never refused at a start; where Harness needs one on Windows it
 *  asks the account (accountHome) or waits for #5036's known folders, as each says. */
const OS_OWNED: Record<string, string> = {
  HOME: 'the account\'s; Windows reads the profile from the token (accountHome)',
  USERPROFILE: 'the account\'s; Windows reads the profile from the token (accountHome)',
  APPDATA: 'Windows\'; known folder after #5036', LOCALAPPDATA: 'Windows\'; known folder after #5036',
  TMPDIR: 'the OS\'s temporary folder', ComSpec: 'Windows\'; System32 by full path after #5036',
  SystemRoot: 'Windows\'; read through \\\\?\\GLOBALROOT\\SystemRoot (lib/windows/powershell.ts)', windir: 'Windows\'',
  ProgramFiles: 'Windows\'', ProgramW6432: 'Windows\'',
  PATH: 'a list: Harness\'s lookups read it through pathEntries', Path: 'Windows\' spelling of PATH, the same',
  PATHEXT: 'Windows\' list of program extensions, no folder',
  DBUS_SESSION_BUS_ADDRESS: 'Linux only', SWAYSOCK: 'Linux only', ZDOTDIR: 'zsh\'s, macOS and Linux only',
  GIT_CONFIG_GLOBAL: 'git\'s own, the account\'s', GIT_CONFIG_SYSTEM: 'git\'s own, the computer\'s',
  HARNESS_HOMEBREW_PREFIXES: 'a list for Homebrew\'s tmux, macOS and Linux only',
}

/** Read by a name that looks like a path's, but no path. */
const NOT_PATH: Record<string, string> = {
  CABLE_STT_PATH: 'a path on the backend\'s URL', OPENCODE_CONFIG_CONTENT: 'OpenCode\'s settings as text',
  CODEX_SANDBOX: 'a mode', CODEX_SANDBOX_NETWORK_DISABLED: 'a switch', TERM_PROGRAM: 'a terminal\'s name',
  HARNESS_CONTEXT_FILE: 'dsh, no longer maintained',
  HARNESS_LOCK_TEST_ROOT: 'the Desktop launcher\'s own tests',
  HARNESS_DESKTOP_REGISTRY_ROOT: 'a registry key under HKEY_CURRENT_USER, checked (pty/src/desktop/mod.rs)',
  GRID_HOME: 'grid, no longer maintained', PI_AGENT_DIR: 'a key nativeLocations builds from PI_CODING_AGENT_DIR and PI_HOME',
  CreateFolder: 'a Task Scheduler method in a PowerShell script', DeleteFolder: 'a Task Scheduler method in a PowerShell script',
  InstallLocation: 'a Store package\'s folder as Get-AppxPackage answers it', PendingFileRenameOperations: 'a registry value Windows owns',
}

const PATHY = /(DIR|HOME|PATH|FILE|BIN|ROOT|DUMP|CACHE|PROFILE|FOLDER|APPDATA|TEMP|TMP|PROGRAM|COMSPEC|SYSTEMROOT|BROWSER|SOCK|DB|CONFIG|PREFIX|LOCATION|WINDIR)/i

/** The product's own files: no spec, test helper, end-to-end suite or fixture. */
function sources(): string[] {
  return execFileSync('git', ['ls-files', 'cli/src', 'cli/hook', 'pty/src'], { cwd: REPO, encoding: 'utf8' }).split('\n')
    .filter((file) => /\.(ts|mjs|rs)$/.test(file) && !/\.spec\.ts$|\/testing\/|\/e2e\/|__fixtures__/.test(file))
}
const read = (file: string) => readFileSync(join(REPO, file), 'utf8')
/** Each line of [file] that matches [pattern], as `file:line`. */
const hits = (files: string[], pattern: RegExp) => files.flatMap((file) =>
  read(file).split('\n').flatMap((line, at) => pattern.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line) ? [`${file}:${at + 1}`] : []))

describe('every path setting Harness reads', () => {
  it('is Harness\'s own, the OS\'s or the account\'s, or no path, and none is two of them', () => {
    const found = new Set<string>()
    for (const file of sources()) {
      // A read by name (`env.X`, `vars.X`, `(a ?? process.env).X`, `harnessdEnv().X`, `env['X']`, Rust's `var("X")`,
      // `set("X")`, `env("X")`), or a constant that names one (`X_ENV = 'X'`, Rust's `X_ENV: &str = "X"`).
      const pattern = file.endsWith('.rs')
        ? /(?:\b(?:var(?:_os)?|set|env)\("|_ENV: &str = ")([A-Za-z_][A-Za-z0-9_]*)"/g
        : /(?:(?:\b(?:env(?:ironment)?|vars|processEnv|childEnv)|process\.env|deps\.env|\))\??(?:\.([A-Z][A-Za-z0-9_]*)\b|\[['"]([A-Z][A-Za-z0-9_]*)['"]\])|_ENV\s*=\s*['"]([A-Z][A-Za-z0-9_]*)['"])/g
      for (const match of read(file).matchAll(pattern)) {
        const name = (match[1] ?? match[2] ?? match[3])!
        if (PATHY.test(name)) found.add(name)
      }
    }
    expect(found.size).toBeGreaterThan(60)
    const known = (name: string) => name in HARNESS_PATH_SETTINGS || name in OS_OWNED || name in NOT_PATH
    expect([...found].filter((name) => !known(name)).sort()).toEqual([])
    const twice = Object.keys(HARNESS_PATH_SETTINGS).filter((name) => name in OS_OWNED || name in NOT_PATH)
    expect(twice).toEqual([])
  })
})

/** Files that may ask os.homedir() themselves, and why. */
const HOMEDIR_ALLOWED: Record<string, string> = {
  'cli/src/config/harnessHome.ts': 'accountHome itself',
  'cli/src/lib/connectors/call.ts': 'fences an upload out of both homes, the environment\'s and the account\'s',
  'cli/src/agentClient/computerUse.ts': 'computer use, no longer maintained',
  'cli/src/dsh/manifest.ts': 'dsh, no longer maintained', 'cli/src/dsh/runtime.ts': 'dsh, no longer maintained',
  'cli/src/lib/gridBinary.ts': 'grid, no longer maintained', 'cli/src/lib/gridCredentials.ts': 'grid, no longer maintained',
  'cli/src/lib/gridInstall.ts': 'grid, no longer maintained', 'cli/src/lib/gridLaunch.ts': 'grid, no longer maintained',
  'cli/src/services/orchestrator.ts': 'the Swarm, no longer maintained',
}

describe('the home', () => {
  it('is asked of the OS through accountHome alone', () => {
    const files = sources().filter((file) => file.startsWith('cli/src/') && !(file in HOMEDIR_ALLOWED))
    expect(hits(files, /\bhomedir\(\)/)).toEqual([])
  })

  it('is the account\'s in the hooks too: homedir() only where their accountHome falls back to it off Windows', () => {
    const files = sources().filter((file) => file.startsWith('cli/hook/'))
    expect(hits(files, /\bhomedir\(\)/).map((at) => at.replace(/:\d+$/, '')).sort()).toEqual(['cli/hook/notify.mjs', 'cli/hook/statusline.mjs'])
    for (const file of files.filter((name) => /\bhomedir\(\)/.test(read(name)))) {
      expect(read(file)).toContain("return sep === '\\\\' ? userInfo().homedir : homedir()")
    }
  })
})

/** Files that split PATH themselves, and why: none looks a program up in what it splits. */
const PATH_SPLIT_ALLOWED: Record<string, string> = {
  'cli/src/config/localPath.ts': 'pathEntries itself',
  'pty/src/local_path.rs': 'path_entries itself',
  'cli/hook/notify.mjs': 'the hook\'s copy of pathEntries (a file of its own), drive paths only on Windows',
  'cli/src/cable/hosts/codexQueue.ts': 'builds a child\'s PATH, the account\'s, and looks nothing up in it',
  'cli/src/engines/kit/launchExecutable.ts': 'counts the launch PATH\'s entries, and builds a child\'s; lookups use pathEntries',
  'cli/src/lib/engineProcess.ts': 'builds the engine\'s PATH, the account\'s; its lookup drops shares and devices, and resolves a relative entry against the daemon\'s folder, the home',
}

describe('PATH', () => {
  it('is split for a lookup in pathEntries alone', () => {
    const files = sources().filter((file) => !(file in PATH_SPLIT_ALLOWED))
    expect(hits(files, /\b(?:PATH|Path|pathVar)\b.*\.split\(|split_paths\(/)).toEqual([])
  })
})

/** Programs started by a bare name, and why that is no lookup Harness owes: none runs on Windows. */
const BARE_NAME_ALLOWED: Record<string, string> = {
  tmux: 'macOS and Linux only', ps: 'macOS and Linux only', osascript: 'macOS only',
}
/** Files no longer maintained, left as they are. */
const UNMAINTAINED = /^cli\/src\/(?:dsh\/|lib\/grid|tui\/|agentClient\/computerUse\.ts|services\/orchestrator)/

describe('a program Harness starts itself', () => {
  it('is named by its full path (programPath), never by a bare name a spawn looks for in the working folder or a share', () => {
    const found = sources().filter((file) => file.startsWith('cli/src/') && !UNMAINTAINED.test(file)).flatMap((file) =>
      [...read(file).matchAll(/\b(?:execFile|execFileSync|spawn|spawnSync|spawnTied)\(\s*'([A-Za-z][\w.-]*)'/g)]
        .filter((match) => !(match[1]! in BARE_NAME_ALLOWED)).map((match) => `${file}: ${match[1]}`))
    expect(found).toEqual([])
  })
})

