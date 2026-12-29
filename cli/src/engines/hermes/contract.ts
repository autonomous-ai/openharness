/**
 * What the core knows of Hermes without loading its code: declared data (docs/design/2026-10-08-other-engines-out-of-
 * core.md). It imports nothing of Hermes's code.
 */
import { join } from 'node:path'
import { env as hookEnvironment } from '../../config/env.js'
import type { TableRefusal } from '../../hookServer.js'
import type { ProcessRow } from '../../lib/processTable.js'
import type { StoreHomes } from '../kit/storeHomes.js'
import type { SqlBytes, StoreSourceRule } from '../kit/storeSource.js'

/** The store a Hermes home keeps its sessions in. */
export function hermesDbPath(home: string): string {
  return join(home, 'state.db')
}

/**
 * A session Hermes 0.23's unified runtime creates: `local-` and a sha256 hexdigest (`hermes_state_keys.py`
 * `local_identity()`), for every local surface alike, the CLI's, the TUI's, an editor's, the desktop's, Kanban's.
 */
const HERMES_LOCAL_ID = 'local-[0-9a-f]{64}'

/**
 * Every id a Hermes store keeps a conversation under: the CLI's and the gateway's (`YYYYMMDD_HHMMSS_<hex>`), the
 * unified runtime's (`local-<sha256>`), and an editor's. The ACP adapter names its sessions with a uuid4
 * (`acp_adapter/session.py`; all six ACP rows on the machine measured were uuids), so their history is readable too.
 * `hermesSessionSource` keeps the narrower shape: it decides whether a hook's session is a pane's own, and editors'
 * sessions never are.
 */
export const HERMES_HISTORY_ID_RE = new RegExp(
  `^(?:[0-9]{8}_[0-9]{6}_[0-9a-fA-F]{4,16}|${HERMES_LOCAL_ID}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$`,
)

/**
 * Hermes keeps one store per home: `hermes -p <name>` runs against `~/.hermes/profiles/<name>`, with its own
 * `state.db` (engines/hermes/home.ts). Session control verifies fresh pools in kit/storePool.ts;
 * optional readers may reuse the kit/storeHomes.ts listing for ttlMs.
 */
export const HERMES_HOMES: StoreHomes = { profiles: 'profiles', store: hermesDbPath, max: 64, ttlMs: 30_000 }

/**
 * [column] as stored when it is text of at most [maxBytes] bytes with no NUL, else NULL. The original bytes are
 * validated: SQLite text substr/length stop at NUL and would turn a malformed source such as "cli\0tool" into
 * interactive authority, or a malformed id into a valid prefix. `octet_length` reads the stored length, not the value
 * (a 256 MiB `cwd`: 47 ms and 48 MiB RSS against 112 ms and 304 MiB through `CAST`, #5291), so the NUL check only
 * loads a value already within the bound. SQLite skips the load only for a column without REAL affinity; the store
 * pool's value limit holds the rest, or its 64 MiB ceiling where no read can refuse a value (#5328).
 * [bytes] sizes the value as the reader can (`SqlBytes`): the sqlite3 CLI may be older than `octet_length` (3.43), so
 * there the guard sizes it through `CAST`, which loads it, bounded by the pool's ceiling, as before #5291.
 */
export function hermesTextSql(column: string, maxBytes: number, bytes: SqlBytes): string {
  return `CASE WHEN typeof(${column}) = 'text' AND ${bytes(column)} <= ${maxBytes}`
    + ` AND instr(CAST(${column} AS BLOB), x'00') = 0 THEN ${column} END`
}

export function hermesIdSql(bytes: SqlBytes): string { return hermesTextSql('id', 128, bytes) }
export function hermesSourceSql(bytes: SqlBytes): string { return hermesTextSql('source', 128, bytes) }
// The creator's column is nullable and NULL means "not stamped yet" (`hermes_state_compression.py`
// `_UNSET_CREATED_SOURCES`), so it reads as '' and only a malformed value reads as NULL.
export function hermesCreatedSourceSql(bytes: SqlBytes): string {
  return "CASE WHEN created_source IS NULL THEN '' ELSE " + hermesTextSql('created_source', 128, bytes) + ' END'
}

/**
 * A Hermes sub-agent is a full Hermes session of its own and runs the same shell hooks, so it announces itself to
 * the adapter from the parent's pane. Measured live: dispatching two sub-agents fired `on_session_start` for
 * `20260805_111618_8e3027` / `…_0777bc` 0.2s after the parent's rows appeared, the pane re-bound to them, and the
 * parent was `forgotten` mid-turn — taking its delegation bookkeeping and its sub-agent list with it.
 * `sessions.source` separates them: 'cli'/'tui' for the real one, 'subagent'/'tool' for the children (`cwd` also
 * points into `/tmp`, but source is the explicit marker). Read by the kit (kit/storeSource.ts) in the hook server.
 *
 * The ids are the CLI's and the gateway's, `YYYYMMDD_HHMMSS_<hex>` (6 hex chars for the CLI and the TUI, 8 for the
 * gateway), and the unified runtime's `local-<sha256>`: an editor's (uuid) sessions, never a pane's own, read as one.
 *
 * Hermes 0.23's unified runtime stores a CLI or TUI session as `source='local'` and names the surface that created
 * it in `created_source`; its own CLI and TUI listings match a local row by that column (`hermes_state_common.py`
 * `_source_match_clause`). So a local row is a pane's own when its creator is 'cli' or 'tui', and any other creator
 * ('acp', 'gui', 'kanban', …) is not. Until the creator is stamped Hermes writes a placeholder ('unknown'; NULL, ''
 * and 'local' are unset too, `_UNSET_CREATED_SOURCES`): that reads as a row not there yet. Sub-agents stay
 * `source='subagent'`. A store from before the column (Hermes reconciles it onto older ones) reads as before.
 */
export const HERMES_SOURCE: StoreSourceRule = {
  id: new RegExp(`^(?:[0-9]{8}_[0-9]{6}_[0-9a-fA-F]{4,16}|${HERMES_LOCAL_ID})$`),
  query: bytes => `SELECT ${hermesSourceSql(bytes)} AS source FROM sessions WHERE id = ? LIMIT 2;`,
  column: 'source',
  interactive: ['', 'cli', 'tui'],
  maxBuffer: 1 << 20,
  surface: {
    source: 'local',
    column: 'created_source',
    query: bytes => `SELECT ${hermesSourceSql(bytes)} AS source, ${hermesCreatedSourceSql(bytes)} AS created_source FROM sessions WHERE id = ? LIMIT 2;`,
    probe: "SELECT 1 AS present FROM pragma_table_xinfo('sessions') WHERE name = 'created_source' AND hidden = 0 LIMIT 1;",
    pending: ['', 'unknown', 'local'],
  },
}

/**
 * The pane a Hermes 0.22+ session was opened from. Hermes now runs every session, and every shell hook, inside one shared
 * gateway with the gateway's own environment (agent/shell_hooks.py `_spawn`), so a hook names the gateway's pane, not
 * the session's. What does travel is the client's environment: names listed in `terminal.client_env_passthrough` are sent
 * with `session.create` and frozen with the session's policy in `state_meta` (gateway/session_policy.py,
 * hermes_state_local.py). Harness lists its pane names there (`HERMES_HOOK_SETTINGS.passthrough`) and reads them back here.
 * The join to the session's own row keeps the read to the home that holds that session; `state_meta` must be a plain table.
 */
// A frozen policy past the read's reply cap could never be answered: the guard reads it as no pane before
// `json_extract` loads it (#5291); on the sqlite3 CLI, after `CAST` loads it (`hermesTextSql` says why).
const HERMES_PANE_MAX_BYTES = 1 << 20
export const HERMES_SESSION_PANE = {
  names: ['HARNESS_PANE', 'TMUX_PANE'],
  key: (sessionId: string): string => `gateway.local_policy.v1:${sessionId}`,
  query: (bytes: SqlBytes): string => `SELECT ${hermesTextSql('s.id', 128, bytes)} AS id, CASE WHEN ${bytes('m.value')} <= ${HERMES_PANE_MAX_BYTES}`
    + " THEN json_extract(m.value, '$.policy.client_env_json') END AS client_env FROM sessions s JOIN state_meta m ON m.key = ?"
    + " WHERE s.id = ? AND (SELECT type FROM sqlite_schema WHERE name = 'state_meta') = 'table' LIMIT 2;",
  maxBuffer: HERMES_PANE_MAX_BYTES,
} as const

/** A profile needs its own command as soon as config exists, before its first history row (#191). */
export const HERMES_CONFIG_HOMES = { directory: 'profiles', file: 'config.yaml', max: 64 } as const

/** pre_llm_call registers resumed sessions too; on_session_start only fires for a new one. */
export const HERMES_HOOK_SETTINGS = {
  home: hookEnvironment.HERMES_HOME,
  homes: HERMES_CONFIG_HOMES,
  begin: '# machine-adapter: session discovery (managed block — safe to delete)',
  end: '# machine-adapter: end',
  events: ['on_session_start', 'pre_llm_call'],
  timeout: 10,
  allowlist: 'shell-hooks-allowlist.json',
  ownership: ['notify.mjs', '--engine hermes'],
  messages: {
    missing: '[hooks] no Hermes config at {file} — skipping (run hermes once first)',
    foreign: '[hooks] {file} has its own `hooks:` block — leaving it untouched.',
    manual: '[hooks] run `harness hooks hermes` for the entries to add under it to mirror Hermes sessions',
    current: '[hooks] Hermes session hooks already installed',
    installed: '[hooks] installed Hermes session hooks → {file}',
    collapsed: '[hooks] installed Hermes session hooks (collapsed {removed} stale blocks) → {file}',
    after: '[hooks] (takes effect on the next hermes session start)',
    failed: '[hooks] failed to write Hermes config.yaml:',
  },
  // Each session then carries the pane it was opened from (`HERMES_SESSION_PANE`). Hermes 0.21 ignores the key.
  passthrough: {
    section: 'terminal', key: 'client_env_passthrough', names: HERMES_SESSION_PANE.names,
    unlisted: '[hooks] {file} has no terminal.client_env_passthrough list to add Harness\'s pane names to:'
      + ' sessions from a shared Hermes gateway (Hermes 0.22+) will not bind to their harness',
  },
} as const satisfies import('../kit/nativeHookYaml.js').NativeYamlHooks

/** The store a Hermes holds open for its whole run (docs/plans/2026-11-15-process-env-secrets-plan.md, "Spike result"): its first group is the home. */
export const HERMES_HELD_STORE = /^(.+)\/state\.db$/

/** `hermes --version` prints `Hermes Agent v<a>.<b>.<c> (<date>)` first (`hermes_cli/main.py` `cmd_version`). */
export const HERMES_VERSION = { output: /Hermes Agent v(\d+)\.(\d+)\.(\d+)/, args: ['--version'], timeoutMs: 5_000 } as const

/** The first release that keeps a terminal record (`hermes_cli/terminal_breadcrumbs.py`, tag v0.21.6). */
export const HERMES_RECORD_SINCE = [0, 21, 6] as const

/**
 * The record Hermes's CLI writes each time it sets a terminal's session (`hermes_cli/terminal_breadcrumbs.py`):
 * `<home>/terminal-sessions/<terminal id>` holding `{"session_id", "cwd", "ts"}`. The terminal id is
 * `tty-<sanitized tty path>`, else `tmux_pane-<sanitized TMUX_PANE>`; sanitizing maps every character outside
 * `[A-Za-z0-9._-]` to `-` and keeps 120.
 */
export const HERMES_TERMINAL_RECORD = {
  directory: 'terminal-sessions',
  maxBytes: 4096,
  id: HERMES_HISTORY_ID_RE,
  names: [{ of: 'tty', prefix: 'tty-' }, { of: 'tmuxPane', prefix: 'tmux_pane-' }],
  unsafe: /[^A-Za-z0-9._-]/gu,
  keep: 120,
  session: 'session_id',
  time: 'ts',
} as const

/** A home set to the TUI writes no terminal record (`hermes_cli/main.py` `_config_default_interface_early`). */
export const HERMES_INTERFACE = { file: 'config.yaml', section: 'display', key: 'interface', tui: 'tui', maxBytes: 1 << 20 } as const

export const HERMES_SANDBOX_HOLD = 'Hermes runs in a sandbox whose folder Harness cannot see'

export const HERMES_TERMINAL_SAID = {
  sandbox: 'hermes runs in a sandbox · followed from its terminal record',
  fallback: 'hermes keeps no terminal record · its session switches are not followed',
  ignored: (reason: string): string => `hermes terminal record ignored · ${reason}`,
} as const

export const HERMES_HOOKS_SAID = {
  removed: "[hooks] removed Harness's Hermes hooks → {file}",
  kept: "[hooks] could not remove Harness's Hermes hooks from {file} · {reason}",
  unknown: "[hooks] Hermes's version could not be read · its session hooks are kept",
} as const

/** The person's prompt is a row of the store before any answer, and the store is read each second (reader.ts). So the
 *  core surely sees its turns, and a Stop presses its key once a turn, never with none open (submissionPolicies.ts,
 *  #6216). */
export const TURNS_SEEN = true

/**
 * Whether the hook came through Hermes' shared gateway ([gateway]: lib/processTable.ts `hermesGatewayProcess`, passed in
 * because a contract loads no process-table code): Hermes 0.22+ runs every session's shell hooks there, with the
 * gateway's environment, so the pane and processes above it are the gateway's. The hook server then names the
 * session's own pane instead (hookServer.ts `hermesSessionHint`). A table that could not be read is passed on: taken as
 * not shared, the hook was judged by the gateway's pane (#6395).
 */
export async function hookViaSharedGateway(callerPid: number, readTable: () => Promise<ProcessRow[] | TableRefusal>,
  gateway: (row: ProcessRow) => boolean): Promise<boolean | TableRefusal> {
  const rows = await readTable()
  if (typeof rows === 'string') return rows
  const byPid = new Map(rows.map(row => [row.pid, row]))
  const seen = new Set<number>()
  for (let pid = callerPid; pid > 0 && !seen.has(pid);) {
    seen.add(pid)
    const row = byPid.get(pid)
    if (!row) return false
    if (gateway(row)) return true
    pid = row.parentPid
  }
  return false
}
