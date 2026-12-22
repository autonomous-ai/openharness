/**
 * What of the person's Claude Code setup comes to an account's folder (setup.ts). The sign-in is the account's own, so no
 * key, token or helper that gives one comes, wherever it stands in their settings. Their MCP servers come whole, also one
 * that holds a key: without them an agent loses its tools at a switch. Harness's hooks and permission rules don't: it
 * installs them in each folder itself.
 */
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { hooks } from '../engines/claude/hookContract.js'
import { harnessRules, writtenRuleFiles } from '../engines/kit/hookSettings.js'
import { isMessagesBlock } from '../engines/kit/messagesHook.js'
import { foreignHookBlocks, isOurs, type HookBlock } from '../engines/kit/notifyHooks.js'
import { CLAUDE_ENV } from '../lib/engineAccount.js'
import { launchHomeOf } from '../lib/engineHomes.js'
import { staysInside } from '../lib/pathContainment.js'
import { maskSecrets } from '../lib/secretMask.js'
import { jsonObject } from '../lib/secureState.js'
import type { EngineSetup, MergedFile, SetupFolders } from './setup.js'

type Json = Record<string, unknown>
/** Where a value stands in a file: a key, or a key of a key's. */
type Path = readonly string[]

/**
 * What Claude Code keeps of each folder's own, as it runs: the sign-in, the sessions and their history, its caches and
 * records. All else of System default's folder is the person's setup, and comes (#5844): their skills, agents, commands,
 * plugins, and any folder another tool keeps there.
 */
const RUNTIME = new Set(['active-time.json',
  'antproto.json', 'api-dumps', 'backups', 'bridge-spawn', 'cache', 'ccr', 'ccr-home-seed.json', 'chrome', 'computer-use.lock',
  'daemon', 'debug', 'downloads', 'dump-prompts', 'feedback', 'feedback-bundles', 'file-history', 'file-transfers',
  'gh-pr-status-cache.json', 'history.jsonl', 'ide', 'image-cache', 'jobs', 'local', 'local-settings', 'logs',
  'loop.md', 'mcp-discovery-cache', 'mcp-skill-archives', 'paste-cache', 'plans',
  'policy-limits.json', 'project-settings', 'projects', 'remote', 'remote-control', 'remote-settings.json', 'scratch',
  'seed-admin', 'server-sessions.json', 'server.lock', 'session-env', 'sessions', 'shares', 'shell-snapshots', 'startup-perf',
  'state', 'stats-cache.json', 'statsig', 'storage-v2', 'systemd', 'tasks', 'teams', 'telemetry', 'todos', 'traces', 'transcripts', 'uploads',
  'usage-data'])
/**
 * Claude Code's own too: hidden (the sign-in and its config among them), of its daemon, each folder's agent memory, and
 * anything named for a sign-in, so one a later Claude Code adds stays with its account without being listed here.
 */
const OWN_NAME = /^(?:\.|daemon|agent-memory)|auth|credential|token/i
/** A saved or half-written copy of a file, which can hold keys gone from the file itself. */
export const SAVED_COPY = /\.(?:bak|backup|orig|old)\d*(?:[-_ ~][^.]*)?(?:\.[\d\-_:tz]+)*$|\.tmp$|~$|\.tmp\.(?:[0-9a-f]{8}|\d+\.[0-9a-f]{12})$|\.json\.(?:bak|backup|orig|old)\d*(?:\.[^.]+)*$|\.(?:bak|backup|orig|old)\d*\.(?:json[5cl]?|ya?ml|toml|txt|ini|env|conf|cfg|xml|plist|db|sqlite3?)$| (?:- )?copy(?: \d+| \(\d+\))?\.(?:json[5cl]?|ya?ml|toml|txt|ini|env|conf|cfg|xml|plist|db|sqlite3?)$/
/** The person's own memory, read where it is, so it is theirs as it changes. */
const MEMORY = '@~/.claude/CLAUDE.md\n'
/** What an earlier release merged in `plugins/`, which is linked now. */
const PLUGIN_RECORDS = ['plugins/installed_plugins.json', 'plugins/known_marketplaces.json']

/** Lowercase: on a disk that ignores case, `Settings.JSON` is settings.json. */
const isOwn = (name: string): boolean => RUNTIME.has(name.toLowerCase()) || OWN_NAME.test(name)

/** Settings that sign in, or print what does. */
const SIGN_IN = /^forceLogin|Helper$|AuthRefresh$|CredentialExport$/
/**
 * What the person chose in Claude Code, kept in `.claude.json`. A key not named here is the account's: the login, and
 * what Claude Code counts and records. `apiKeyHelper` is a sign-in, and `bypassPermissionsModeAccepted` a consent one
 * account gave, not every account's.
 */
const PREFERENCES = ['installMethod', 'autoUpdates', 'autoUpdatesProtectedForNative', 'theme', 'verbose', 'preferredNotifChannel',
  'shiftEnterKeyBindingInstalled', 'editorMode', 'hasUsedBackslashReturn', 'autoCompactEnabled', 'autoScrollEnabled',
  'showTurnDuration', 'externalEditorContext', 'showMessageTimestamps', 'diffTool', 'todoFeatureEnabled', 'showExpandedTodos',
  'briefTranscript', 'diffSidebarOpen', 'messageIdleNotifThresholdMs', 'autoConnectIde', 'autoInstallIdeExtension',
  'fileCheckpointingEnabled', 'terminalProgressBarEnabled', 'showStatusInTerminalTab', 'taskCompleteNotifEnabled',
  'inputNeededNotifEnabled', 'agentPushNotifEnabled', 'respectGitignore', 'claudeInChromeDefaultEnabled',
  'hasCompletedClaudeInChromeOnboarding', 'lspRecommendationDisabled', 'lspRecommendationNeverPlugins', 'copyFullResponse',
  'copyOnSelect', 'leftArrowOpensAgents', 'defaultToAgentsView', 'prStatusFooterEnabled', 'remoteControlAtStartup',
  'autoUploadSessions', 'autoAddRemoteControlDaemonWorker', 'remoteDialogSeen', 'workflowSizeGuideline', 'favoritePlugins',
  'preferTmuxOverIterm2', 'codeReviewLastEffort', 'codeReviewLastMaxFindings']
/** What the person allowed and trusted in each project. */
const PROJECT_CHOICES = ['allowedTools', 'mcpContextUris', 'mcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers',
  'hasClaudeMdExternalIncludesApproved', 'hasTrustDialogAccepted']
/** Settings whose own keys come one by one, so that one the account changed keeps only itself as it is. */
const BY_KEY = new Set(['env', 'hooks', 'permissions', 'enabledPlugins', 'extraKnownMarketplaces'])
/** What takes Claude Code off the account's subscription, or to another folder than the account's. */
const ELSEWHERE = new Set([...CLAUDE_ENV, 'CLAUDE_CONFIG_DIR'])

export const claudeSetup: EngineSetup = {
  copied: [],
  shared: {
    folder: (name) => !isOwn(name),
    // settings.json is merged by key: a sign-in of the person's in it must not come, nor Claude Code's own write break a
    // link by replacing the file.
    file: (name) => !isOwn(name) && name.toLowerCase() !== 'settings.json' && (name.toLowerCase() === 'settings.local.json' || !SAVED_COPY.test(name.toLowerCase())),
  },
  says: (path, { source }, personal) => path === 'CLAUDE.md' && resolve(source) === resolve(personal, '.claude') ? MEMORY : null,
  writtenInEach: (path) => PLUGIN_RECORDS.includes(path),
  stays: () => false,
  merged: [
    jsonFile('settings.json', function* (root) {
      for (const [path, value] of entries(root, (name) => BY_KEY.has(name))) {
        const [outer, inner] = path
        if (inner === undefined ? SIGN_IN.test(outer) : outer === 'env' && (namesKey(inner, String(value)) || ELSEWHERE.has(inner.toUpperCase()))) continue
        yield [path, harnessPart(path, value, false)]
      }
    }),
    // The person's choices alone: the rest of that file is the login's, and Claude Code's own counters and records.
    jsonFile('.claude.json', function* (root) {
      for (const [name, server] of Object.entries(isRecord(root.mcpServers) ? root.mcpServers : {})) {
        if (!isConnection(server)) yield [['mcpServers', name], server]
      }
      for (const key of PREFERENCES) if (own(root, key) !== undefined) yield [[key], root[key]]
      for (const [name, value] of Object.entries(isRecord(root.env) ? root.env : {})) {
        if (!namesKey(name, String(value)) && !ELSEWHERE.has(name.toUpperCase())) yield [['env', name], value]
      }
      // Done is news; not done is a fresh folder's own.
      if (root.hasCompletedOnboarding === true) yield [['hasCompletedOnboarding'], true]
      for (const [project, entry] of Object.entries(isRecord(root.projects) ? root.projects : {})) {
        if (isRecord(entry)) for (const key of PROJECT_CHOICES) if (own(entry, key) !== undefined) yield [['projects', project, key], entry[key]]
      }
    }, {
      from: (_source, env) => join(launchHomeOf({ variable: 'CLAUDE_CONFIG_DIR', otherwise: 'home' }, null, env), '.claude.json'),
      staysBehind: () => false,
    }),
  ],
}

/** A JSON file whose values come each by its own path, as [wanted] gives them, but for one that [staysBehind]. */
function jsonFile(name: string, wanted: (root: Json, folders: SetupFolders) => Iterable<[Path, unknown]>,
  { from = (source) => join(source, name), staysBehind = holdsKey }: Partial<Pick<MergedFile, 'from'> & { staysBehind: typeof holdsKey }> = {}): MergedFile {
  return {
    name,
    from,
    theirs(text, folders) {
      const keys = new Map<string, string>()
      let withKey = 0
      for (const [path, value] of wanted(jsonObject(text), folders)) {
        const [key, name] = [JSON.stringify(path), path.at(-1)]
        if (Array.isArray(value)) {
          // Of a list, only the hook or the rule that holds one stays behind.
          const kept = value.filter((item) => !staysBehind(item, name))
          withKey += value.length - kept.length
          if (kept.length || !value.length) keys.set(key, JSON.stringify(kept))
        } else if (staysBehind(value, name)) withKey++
        else if (value !== undefined) keys.set(key, JSON.stringify(value))
      }
      return { keys, withKey }
    },
    open(text) {
      let root = text === null ? {} : jsonObject(text)
      return {
        at(key) {
          const path = JSON.parse(key) as Path
          let value: unknown = root
          for (const name of path) {
            if (value === undefined) break
            // Not what Claude Code has there, so the account's own: no text of a key is empty.
            if (!isRecord(value)) return ''
            value = own(value, name)
          }
          return JSON.stringify(harnessPart(path, value, false))
        },
        put(key, text) {
          const path = JSON.parse(key) as Path
          const value: unknown = JSON.parse(text)
          const harness = harnessPart(path, path.reduce<unknown>((at, name) => isRecord(at) ? own(at, name) : undefined, root), true)
          root = placed(root, path, Array.isArray(harness) ? [...value as unknown[], ...harness] : value)
        },
        text: () => `${JSON.stringify(root, null, 2)}\n`,
      }
    },
  }
}

/** [group] with [value] at [path], each object on the way a new one: to assign a key named `__proto__` would set none. */
function placed(group: Json, [name, ...rest]: Path, value: unknown): Json {
  const inner = own(group, name)
  return { ...group, [name]: rest.length ? placed(isRecord(inner) ? inner : {}, rest, value) : value }
}

/** Each value of [root] by its path, those of a key that [byKey] takes one by one. */
function* entries(root: Json, byKey: (name: string) => boolean = () => false): Iterable<[Path, unknown]> {
  for (const [outer, value] of Object.entries(root)) {
    if (!byKey(outer) || !isRecord(value)) yield [[outer], value]
    else for (const [inner, item] of Object.entries(value)) yield [[outer, inner], item]
  }
}

/** [value] without the hooks and rules Harness put in it, or those alone. Undefined: none are left. */
function harnessPart(path: Path, value: unknown, harness: boolean): unknown {
  const [outer, inner] = path
  let list: unknown[]
  if (outer === 'hooks' && Array.isArray(value)) list = value.flatMap((block) => hooksOf(block as HookBlock, harness))
  else if (outer === 'permissions' && inner === 'allow' && Array.isArray(value)) {
    const { allow } = hooks.settings
    const rules = new Set<unknown>(allow && 'list' in allow ? harnessRules(allow.rules, writtenRuleFiles(process.platform)).flat() : [])
    list = value.filter((rule) => rules.has(rule) === harness)
  } else return harness ? undefined : value
  return list.length ? list : undefined
}

/** A block can hold Harness's hook beside another: this is the one's part of it, or the other's. */
function hooksOf(block: HookBlock, harness: boolean): HookBlock[] {
  const isHarness = (some: HookBlock) => isOurs(some) || isMessagesBlock(some)
  if (!isHarness(block)) return harness ? [] : [block]
  return foreignHookBlocks([block], harness ? ({ hooks }) => hooks.some((hook) => !isHarness({ hooks: [hook] })) : isHarness)
}

/** Harness's way to a connected service (lib/connectors/agents.ts), which it writes into each folder itself. */
export function isConnection(server: unknown): boolean {
  if (!isRecord(server)) return false
  const { args, url } = server
  return Array.isArray(args) && /(?:^|[\\/])mcp-shim\.mjs$/.test(String(args[0]))
    || /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32,}\/[^/]+\/mcp$/.test(String(url))
}

/** What a key, a token or a password is named, in a variable, a field, a header or an option. */
const KEY_NAME = /key|token|secret|passw|[_-]pwd|credential|cookie|headers|auth(?!or(?!iz))|(?:^|[_-])pat(?:[_-]|$)/i
/** A variable named in place of a value, with the scheme before it. One with a default in it is not. */
const REFERENCE = /(?:\b(?:bearer|basic|token)[ \t]+)?\$(?:\{\w+(?::-)?\}|\w+)/gi
// `NAME=value`, `name: value` and `--name value`. One that starts as a variable, a command or a wildcard does is no value.
// The value is looked at, not taken: in an address, the rest of it holds names of its own.
const NAMED = /(?<![\w-])([\w-]+)["']?(?:=|:[ \t]*)["']?(?=([^\s"'$`(<*&][^\s"'&]{0,63}))/g
const OPTION = /(?<![\w-])--?([\w-]+)[ \t]+["']?(?=([^\s"'$`(<*&-][^\s"'&]{0,63}))/g
const ADDRESS_SIGN_IN = /https?:\/\/[^\s/@:]+@/i

/**
 * Whether [value] holds a key, a token or a password itself, by the name it has or by its look. No rule sees every one,
 * so it leans to yes: what it takes for one stays behind and is counted.
 */
export function holdsKey(value: unknown, name = ''): boolean {
  if (typeof value === 'string') return isKey(name, value) || textHoldsKey(value)
  // An option and its value are two items of a command's arguments.
  if (Array.isArray(value)) return value.some((item) => holdsKey(item, name)) || textHoldsKey(value.filter((item) => typeof item === 'string').join(' '))
  return isRecord(value) && Object.entries(value).some(([inner, item]) => holdsKey(item, inner))
}

function textHoldsKey(text: string): boolean {
  const alone = text.replace(REFERENCE, '')
  if (ADDRESS_SIGN_IN.test(alone) || maskSecrets(alone).count) return true
  const named = text.replace(REFERENCE, '$$')
  for (const shape of [NAMED, OPTION]) for (const [, name, value] of named.matchAll(shape)) if (isKey(name, value)) return true
  return false
}

function isKey(name: string, value: string): boolean {
  // `USE_AUTH=true` is none, and `TOKEN_URL` is an address.
  return namesKey(name, value) && !/ur[il]$/i.test(name) && !/^(?:true|false)$/i.test(value) && /\w/.test(value.replace(REFERENCE, ''))
}

/** Whether [name] is a key's. `MAX_THINKING_TOKENS=31999` is a count. */
const namesKey = (name: string, value: string): boolean => KEY_NAME.test(name) && !(/tokens$/i.test(name) && /^\d+$/.test(value))

const own = (object: Json, key: string): unknown => Object.hasOwn(object, key) ? object[key] : undefined
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
