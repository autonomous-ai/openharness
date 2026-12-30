import { ENV_FIELD_NAMES } from '../config/env.js'
import { leaveOutAccountFolders, loadEnvFile } from '../config/loadEnv.js'
import { isAgentSessionVariable } from './agentSessionEnv.js'

/**
 * The environment a start gives the daemon: on macOS and Linux, only the shell's variables an explicit allowlist names
 * (docs/plans/2026-11-17-daemon-minimal-env-design.md).
 *
 * The daemon gives its environment to every process it starts: the core, the services, the tmux server (which copies
 * its own into every new pane), and every agent, terminal tile and hook. A start that handed on the whole environment
 * of whatever ran it handed on every other program's session secrets with it: a CI or IDE shell's GH_TOKEN, a VS Code
 * terminal's NODE_OPTIONS bootloader, a new Claude Code or Orca variable the agent-session denylist does not name yet
 * (agentSessionEnv.ts). The daemon needs none of them. Under `harness service install` it already runs from launchd's
 * or systemd's own environment, and every pane runs its engine through the person's login shell (engineLaunch.ts
 * `interactiveEngineShell`), so their rc files reach their agents anyway. Anything else the daemon or its agents should
 * have goes in the file HARNESS_ENV_FILE names.
 *
 * On Windows a start keeps the whole environment, as a copy (the design's decision 5): a pane there has no login shell
 * and starts from the core's environment (ptyHost/launch.ts), so it is the only way a person's own variables (JAVA_HOME,
 * GOPATH, …) reach an agent. Narrowing it waits for a start that reads the user's durable variables from the registry.
 *
 * `__harnessd` and `__run` are not narrowed: their caller chose the environment already (the launchd plist, the
 * systemd unit, a narrowed `harness start`, a master's re-exec, the end-to-end suite and its NODE_OPTIONS preloads).
 */

/** The names a start keeps as spelled, grouped as the design's table groups them. */
export const START_ENV_NAMES: readonly string[] = [
  // System. What launchd and systemd give a user agent; the locale (childLocale.ts); git over SSH in panes; a daemon
  // started over SSH asks for no password dialog nobody sees (agentBrowser/setup.ts); tmux's socket folder; the
  // person's zsh startup folder; WSL detection, the second of its two also how a pane runs Windows programs.
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TZ', 'LANG', 'LANGUAGE', 'SSH_AUTH_SOCK', 'SSH_CONNECTION',
  '__CF_USER_TEXT_ENCODING', 'TMUX_TMPDIR', 'ZDOTDIR', 'WSL_DISTRO_NAME', 'WSL_INTEROP',
  // Linux desktop. The clipboard (osClipboard.ts), X11's beside DISPLAY, and the guest helpers; sway's and Hyprland's
  // sockets, by which the dial's raise reaches the compositor of the session the daemon was started from.
  'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'SWAYSOCK', 'HYPRLAND_INSTANCE_SIGNATURE',
  // Network. A machine behind a proxy or a private CA reaches the backend, and its engines reach theirs.
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  // Harness. Its own settings; the rest of them are config/env.ts' fields, at the end.
  'DOTENV_CONFIG_PATH', 'NODE_ENV',
  // Harness OS. Its unit sets these for the daemon's own children.
  'npm_config_prefix', 'BROWSER',
  // Engine settings. Where each engine and runtime keeps its state, which the daemon reads to find sessions (the
  // design's decisions 3 and 9). Settings, not secrets.
  'CLAUDE_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR', 'OPENCLAW_HOME', 'CODEX_PATH',
  'CURSOR_CONFIG_DIR', 'CURSOR_DATA_DIR', 'OPENCODE_DB', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'KILO_DB',
  'GRID_HOME', 'GRID_CONTROL_PLANE_URL', 'LLAMA_SERVER', 'HC_SOCKET',
  // Provider credentials, for now: Claude Code on Vertex reads its region here (the prefixes hold the rest).
  'CLOUD_ML_REGION',
  // Every variable config/env.ts reads: Harness's settings, and the engine homes and paths.
  ...ENV_FIELD_NAMES,
]

/** The prefixes a start keeps, each with its underscore, as spelled. */
export const START_ENV_PREFIXES: readonly string[] = [
  // System: the locale's categories.
  'LC_',
  // Linux desktop: the config and runtime folders.
  'XDG_',
  // Harness's own settings. HARNESSD_* is still held by each process as harnessdEnv.ts says.
  'HARNESS_', 'HARNESSD_', 'ADAPTER_',
  // Provider credentials, kept for now so that nobody who exports an API key in the shell they start from loses
  // their agents (the design's decision 2): what the engines Harness launches read to reach their provider (Claude
  // Code on Bedrock or Vertex, Codex, Gemini, Grok). One provider at a time, never a pattern for whatever looks like a
  // secret. They move to HARNESS_ENV_FILE next.
  'ANTHROPIC_', 'OPENAI_', 'AWS_', 'GOOGLE_', 'GEMINI_', 'AZURE_', 'OPENROUTER_', 'XAI_', 'CLAUDE_CODE_USE_',
]

const WINDOWS_ONLY = 'read on Windows only, where a start keeps the whole environment'

/**
 * Names a start leaves out though Harness or a shell knows them, each with why. No group above names them, which is
 * what drops them; this list is the record that someone decided. An agent's session variables are not listed again:
 * `isAgentSessionVariable` drops them, under an allowed prefix too.
 */
export const DROPPED_ON_PURPOSE: Readonly<Record<string, string>> = {
  TERM: 'tmux sets a pane its own, and a daemon under launchd or systemd has none',
  COLORTERM: 'the terminal the start was typed in, as TERM: tmux sets a pane its own',
  NODE_OPTIONS: 'an IDE terminal\'s debugger bootloader would run in every daemon process',
  TMUX: 'the pane the start was typed in, never the daemon\'s',
  TMUX_PANE: 'the pane the start was typed in, as TMUX',
  HC_SESSION: 'the calling shell\'s Herdr session, not the daemon\'s; put it in HARNESS_ENV_FILE to keep it',
  TYPESAFE_CREDENTIALS: 'a credential; put it in HARNESS_ENV_FILE to keep it',
  CLAUDE_CODE_OAUTH_TOKEN: 'another tool, such as an account switcher, often injects it into the shell that ran the start, and it must not reach the daemon; put it in HARNESS_ENV_FILE to keep it',
  GIT_SSH_COMMAND: 'a command line every git in every pane would run; put it in HARNESS_ENV_FILE to keep it',
  GIT_CONFIG_GLOBAL: 'git\'s own move of its global config; without it the daemon watches ~/.gitconfig, as under launchd and systemd',
  GIT_CONFIG_SYSTEM: 'git\'s own move of its system config; without it the daemon watches /etc/gitconfig, as under launchd and systemd',
  UV_THREADPOOL_SIZE: 'Node\'s thread pool size; the daemon runs on Node\'s default of 4',
  VITEST: 'the test runner\'s mark, so a unit test never runs the real gh; no daemon is given it',
  CHIEF_SCORE_CALLS: 'read by a score of Chief\'s prompts that is run by hand (chief/brain/lookScore.ts), never by a daemon',
  ComSpec: WINDOWS_ONLY,
  LOCALAPPDATA: WINDOWS_ONLY,
  ProgramFiles: WINDOWS_ONLY,
  SystemRoot: WINDOWS_ONLY,
  USERPROFILE: WINDOWS_ONLY,
  windir: WINDOWS_ONLY,
}

const names: ReadonlySet<string> = new Set(START_ENV_NAMES)

/** Whether a start keeps [name]: an agent's session never, whatever an allowed prefix says. */
function isStartVariable(name: string): boolean {
  if (isAgentSessionVariable(name)) return false
  return names.has(name) || START_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))
}

/** What a start on [platform] gives the daemon of [env]: a new object, by name only, values as they are. */
export function startEnvironment(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (platform === 'win32') return { ...env }
  return Object.fromEntries(Object.entries(env).filter(([name]) => isStartVariable(name)))
}

/**
 * The daemon log's line on a start: how many variables the daemon has and how many of [given] it has not, never which
 * (code standard 7). Counted once HARNESS_ENV_FILE is read into [kept], as every daemon process reads it as it starts
 * (config/loadEnv.ts): a variable the file gives back is not missing, and counting it pointed a person at nothing.
 */
export function startEnvLine(given: NodeJS.ProcessEnv, kept: NodeJS.ProcessEnv): string {
  const daemon = { ...kept }
  loadEnvFile(daemon)
  const leftOut = Object.keys(given).filter((name) => !(name in daemon)).length
  return `[env] started with ${Object.keys(daemon).length} variables; ${leftOut} left out (docs/cli.md#the-daemons-environment)`
}

/**
 * Narrows [env] in place to what a start gives the daemon, and returns the log's line for it: for a start that becomes
 * the daemon (`-f`, a dev run), which runs the master or the core in its own process. [env] must be that process's
 * own, because the master's or core's children inherit it.
 *
 * The CLI read HARNESS_ENV_FILE into it as it loaded (config/loadEnv.ts), and the narrowing takes out whatever of the
 * file the allowlist does not name; reading the file again gives the daemon what the person put there, as a background
 * start's daemon has it (docs/plans/2026-11-17-daemon-minimal-env-design.md).
 */
export function narrowOwnEnvironment(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const kept = startEnvironment(env, platform)
  const line = startEnvLine(env, kept)
  for (const name of Object.keys(env)) if (!(name in kept)) delete env[name]
  loadEnvFile(env)
  // The file can name one again (config/loadEnv.ts).
  leaveOutAccountFolders(env)
  return line
}
