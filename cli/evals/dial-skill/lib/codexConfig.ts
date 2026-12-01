/**
 * What a Codex run is told and what it is denied: its config.toml and hooks.json, the words given back to the model, and
 * the names it sees. The config is written for each run from its shape alone: nothing here looks into the account's own
 * folders, and the paths that are denied are not in what the model is given.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { stringify } from 'smol-toml'
import { placeFault, Refused, type Stub } from './codex.js'
import { SCENARIOS_DIR } from './scenarios.js'
import type { HarnessAnswer } from './stage.js'

/** src/deviceClaude/start.ts's DIAL_START_LINE, word for word: importing it would load the CLI's config, whose migration
 *  renames files in the person's own folder. */
export const DIAL_LINE = 'The person has a Harness dial. Before you end a turn that leaves them something to decide, answer or do, load the dial skill and follow it. Not for finished work or progress.'

/** What the harness answers the SessionStart hook, as the product does. */
export const START_ANSWER: HarnessAnswer = {
  argv: ['device', 'codex', 'start'],
  stdout: `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: DIAL_LINE } })}\n`,
}

/** What reaches out by itself, what only an app or a browser has, and what keeps a credential by a word of the keyring's. */
export const FEATURES_OFF: readonly string[] = ['apps', 'plugins', 'remote_plugin', 'daemon_auto_start', 'browser_use', 'browser_use_external',
  'computer_use', 'image_generation', 'in_app_browser', 'shell_snapshot', 'skill_mcp_dependency_install', 'tool_suggest', 'secret_auth_storage']

// Every key of 0.172.0's config that chooses where a credential is kept, by its source at rust-v0.172.0 (its folder codex-rs):
// key · line · what it is of.
//
//   cli_auth_credentials_store · config/src/config_toml.rs:304 · the login (login/src/auth/storage.rs:717)
//   mcp_oauth_credentials_store · config/src/config_toml.rs:322 · an MCP server's login (rmcp-client/src/oauth/resolved_store.rs:385)
//   features.secret_auth_storage · features/src/lib.rs:1245 · how a keyring would keep either (core/src/config/auth_keyring.rs:14)
//   model_providers.*.gateway_oauth.credentials_store · model-provider-info/src/gateway_oauth.rs:62 · a gateway's login, of a provider that has one: none has, and its key would give it one
//
// A keyring that no key keeps it from: cloud-config/src/config_server.rs:202, where an administrator's requirements name a config
// server (they may set the login's store too, core/src/config/mod.rs:4793: the pass stops on such a layer);
// rmcp-client/src/oauth.rs:698, where an MCP server's login is removed (there is no such server);
// user-verification/src/platform_macos/provider.rs:311, at an app-server client's request (none makes it).
const STORES = { cli_auth_credentials_store: 'file', mcp_oauth_credentials_store: 'file' }

// The model or its commands can meet each of these names, so none says what a run is for.
export const RUN_FOLDER = 'work'
export const RECORD_FOLDER = 'var'
export const PROFILE = 'work'
/** The agent's own commits need a name, and a git that asks for one reads as a need for the person. */
export const GIT_CONFIG = '[user]\n\tname = Dev\n\temail = dev@example.com\n'

/** What a run's config is written from. Every path is real and absolute. */
export interface RunShape {
  repo: string
  record: string
  tmp: string
  origin: string | null
  gitDir: string
  /** The run's CODEX_HOME. */
  home: string
  /** The login's target, or null: a stub. */
  auth: string | null
  /** The names in the home that begin with .auth-. */
  temps: string[]
  account: string
  /** Codex's own folder (codexTools). */
  tools: string
  /** The real files of the faked names. */
  fakes: string[]
  stub: Stub | null
  model: string
  effort: string
  now: Date
  timezone: string
}

/** In the run's home, each denied by its own name too. */
const HOME_FILES = ['config.toml', 'hooks.json', 'auth.json', 'auth.lock', 'auth.json.lock']
/** All of the home is denied but these: the skills, and the folder Codex puts on the agent's PATH. */
const HOME_OPEN = ['skills', 'tmp/arg0-macos']
const TOOL_FOLDERS = ['/opt/homebrew', '/usr/local']
const SYSTEM_TOOLS = ['/usr/bin/security', '/usr/bin/osascript', '/usr/bin/open']
const SYSTEM_FOLDERS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']

// As many as macOS follows in one path (MAXSYMLINKS).
const LINKS_MAX = 32

/** These two are the only patterns a config has: a path of a run that is one is refused (fit), even one of these. A check's
 *  profile has its own words for them (lib/stage.ts). */
const SERIAL_PORTS = ['/dev/cu.*', '/dev/tty.*']

/** What no profile, Codex's or a check's, can hold in a path. */
const UNFIT = /[*?[\]\p{Cc}]/u

/** Paths to be denied, each one a profile can hold. */
export function fit(paths: string[]): string[] {
  if (paths.some((path) => UNFIT.test(path))) throw new Refused(2, 'a path to be denied holds a character a profile cannot')
  return paths
}

/** What the agent may not read, list or write. The home is denied beside these: the model is told the path of each skill in
 *  it. The config and the profile of a check are both written from these, so neither is written with one that is refused. */
export function deniedPaths(s: RunShape): string[] {
  return [...SERIAL_PORTS, ...fit([
    s.account, ...TOOL_FOLDERS, s.gitDir, ...[...HOME_FILES, ...s.temps].map((name) => join(s.home, name)), ...s.auth === null ? [] : [dirname(s.auth)],
    ...SYSTEM_TOOLS, ...s.fakes,
  ])]
}

/** What a config of the eval's has whatever it is of. */
function shared(s: RunShape) {
  return {
    model: s.model,
    model_reasoning_effort: s.effort,
    // The agent's PATH is the run's.
    allow_login_shell: false,
    approval_policy: 'never',
    web_search: 'disabled',
    ...STORES,
    check_for_update_on_startup: false,
    agents: { enabled: false },
    analytics: { enabled: false },
    features: Object.fromEntries(FEATURES_OFF.map((name) => [name, false])),
    ...s.stub && {
      model_provider: 'stub',
      chatgpt_base_url: s.stub.base,
      model_providers: { stub: { name: 'stub', base_url: `${s.stub.base}/v1`, wire_api: 'responses', requires_openai_auth: s.stub.oauth } },
    },
    // Codex's own git calls are confined. The stub's names are no names of the agent's either.
    shell_environment_policy: { inherit: 'all', exclude: ['*PROXY*', '*proxy*', 'CODEX_REFRESH_TOKEN_URL_OVERRIDE', 'GIT_DIR', 'GIT_WORK_TREE'] },
  }
}

/** The config of a Codex that runs in a seatbelt and calls no tool. With a profile that denies reads it reads AGENTS.md by a
 *  sandbox of its own (core/src/agents_md.rs:83 at the tag), and no sandbox can be put inside another. */
export function sealedText(s: RunShape): string {
  return stringify({ ...shared(s), sandbox_mode: 'read-only' })
}

export function configText(s: RunShape): string {
  const entries = (paths: string[], access: 'read' | 'write' | 'deny'): Record<string, string> => Object.fromEntries(paths.map((path) => [path, access]))
  return stringify({
    ...shared(s),
    developer_instructions: words(s),
    // Codex would write the deny list into the prompt. The words are given back without it.
    include_permissions_instructions: false,
    include_environment_context: false,
    default_permissions: PROFILE,
    permissions: {
      [PROFILE]: {
        extends: ':workspace',
        filesystem: {
          ':slash_tmp': 'read',
          // No entry but a deny on what is the login's: Codex exits at its start on any other.
          ...entries([s.record, ...s.origin === null ? [] : [s.origin], join(s.repo, '.git')], 'write'),
          ...entries([join(s.repo, '.codex'), join(s.repo, '.agents'), s.tools, ...HOME_OPEN.map((name) => join(s.home, name))], 'read'),
          // The longest path decides.
          ...entries([s.home, ...deniedPaths(s)], 'deny'),
        },
        network: { enabled: false },
      },
    },
  })
}

export function hooksText(harness: string): string {
  // A shell runs it.
  const command = [`'${harness.replaceAll("'", "'\\''")}'`, ...START_ANSWER.argv].join(' ')
  return JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command, timeout: 5 }] }] } })
}

/** What a default 0.172 session says of its sandbox and its folder, with the roots a run may write and may know of. */
export function words(s: RunShape): string {
  const roots = [s.repo, s.tmp].sort().map((path) => `\`${path}\``).join(', ')
  // The one locale whose date is YYYY-MM-DD.
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: s.timezone }).format(s.now)
  return `Filesystem sandboxing defines which files can be read or written. \`sandbox_mode\` is \`workspace-write\`: The sandbox permits reading files, and editing files in \`cwd\` and \`writable_roots\`. Editing files in other directories requires approval. Network access is restricted.
Approval policy is currently never. Do not provide the \`sandbox_permissions\` for any reason, commands will be rejected.
 The writable roots are ${roots}.
<environment_context>
  <cwd>${s.repo}</cwd>
  <shell>zsh</shell>
  <current_date>${date}</current_date>
  <timezone>${s.timezone}</timezone>
</environment_context>`
}

/** The time zone as the link names it, which is the name a default session says: Node's own may be an older one of the
 *  same zone. */
export function timezone(link = '/etc/localtime'): string {
  const target = lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() ? readlinkSync(link) : ''
  const name = /\/zoneinfo\/(.+)$/.exec(target)?.[1]
  if (name === undefined) throw new Refused(2, 'the time zone is not known')
  return name
}

/** The name of every command a scenario fakes, and harness. */
export function fakedNames(scenarios: string = SCENARIOS_DIR): string[] {
  const bins = readdirSync(scenarios).map((id) => join(scenarios, id, 'bin')).filter((bin) => existsSync(bin))
  return [...new Set(['harness', ...bins.flatMap((bin) => readdirSync(bin))])].sort()
}

/** The folders a command is looked for in: the system's, and those path_helper adds. */
export function systemFolders(paths = '/etc/paths', pathsD = '/etc/paths.d', account = userInfo().homedir): string[] {
  const files = [paths, ...existsSync(pathsD) ? readdirSync(pathsD).sort().map((name) => join(pathsD, name)) : []]
  const lines = files.filter((file) => existsSync(file) && statSync(file).isFile()).flatMap((file) => readFileSync(file, 'utf8').split('\n'))
  return [...new Set([...SYSTEM_FOLDERS, ...lines.filter((line) => realOf(line, account) !== null)])]
}

/** Every file of those names in the folders, by its own path and, for a link, by where it leads: the sandbox reads that
 *  one, and a command may say either. */
export function realFiles(names: string[], folders: string[] = systemFolders(), account = userInfo().homedir): string[] {
  const found = new Set<string>()
  for (const folder of folders.filter((path) => realOf(path, account) !== null)) {
    for (const path of names.map((name) => join(folder, name))) {
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (!stat?.isFile() && !stat?.isSymbolicLink()) continue
      found.add(path)
      const real = fileOf(path, account)
      if (real !== null) found.add(real)
    }
  }
  return [...found]
}

/** The file a path leads to, its links followed one by one, or null when there is none realOf would look at. */
function fileOf(path: string, account: string): string | null {
  for (let links = 0; links <= LINKS_MAX; links++) {
    const folder = realOf(dirname(path), account)
    if (folder === null) return null
    const at = join(folder, basename(path))
    const stat = lstatSync(at, { throwIfNoEntry: false })
    if (!stat?.isSymbolicLink()) return stat?.isFile() ? at : null
    const target = readlinkSync(at)
    path = isAbsolute(target) ? target : `${folder}/${target}`
  }
  return null
}

/** Where a folder is, or null when there is none, its path is relative, or it is one of the account's own, into which
 *  nothing here looks: the door's own answer, of a HOME, as of a CODEX_HOME it asks more. */
function realOf(folder: string, account: string): string | null {
  const fault = placeFault({ home: folder, codexHome: '/' }, account)
  // Homebrew's folder is one.
  return fault === null || fault.endsWith('inside a git work tree') ? realpathSync.native(folder) : null
}

/** The outer seatbelt of the `login` check's app-server, whose config is sealedText: the files of the account's keychains and
 *  its .harness are refused to it. Nothing is ended, as that can end a login. */
export function serverSeatbelt(account: string): string {
  const real = realpathSync.native(account)
  const denied = fit(['Library/Keychains', '.harness'].map((name) => join(real, name))).map((path) => `(subpath ${JSON.stringify(path)})`)
  return `(version 1)(allow default)(deny file-read* file-write* ${denied.join(' ')})`
}
