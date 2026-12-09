/**
 * Where an OpenClaw session's agent database is on this machine.
 *
 * The state folder is not in the TUI's arguments (it renames its process to a bare `openclaw`) and not in the
 * transcript. What the TUI does show is the file it holds open: `<stateDir>/state/openclaw.sqlite` (`ps-*.txt`,
 * Linux `/proc/<pid>/fd`, macOS `lsof`, Windows `harness-pty files`, of the child its launcher respawned there). That is
 * the one exact answer, and it also covers
 * a `--profile` or `--dev` TUI, whose state folder is `~/.openclaw-<name>`. Once bound, the session is read from the
 * folder its TUI held then (`RegisteredSession.openclawStateDir`): a TUI keeps its folder for life, and its pid, once
 * it exits, can name another TUI with another store. Where neither is known, OpenClaw's own default is used:
 * `env.OPENCLAW_STATE_DIR`, resolved as OpenClaw resolves it (`OPENCLAW_STATE_DIR`, else
 * `<OPENCLAW_HOME or home>/.openclaw`).
 *
 * The agent's folder is `<stateDir>/agents/<agentId>/agent/` unless `openclaw.json` moves it
 * (`agents.entries.<id>.agentDir`). The config is read, never written.
 */
import { access, readFile } from 'node:fs/promises'
import { isAbsolute, join, posix, win32 } from 'node:path'
import { env } from '../config/env.js'
import { OPENCLAW_KEY, openclawAgentDb } from '../engines/openclaw/contract.js'
import { errorKind } from './log.js'
import { nativeOpenFiles } from './nativeConversation.js'
import { sqliteReadAll } from './sqliteRead.js'
import { accountHome } from '../config/harnessHome.js'

/** A TUI keeps its state folder for its whole life; a pid read again after this long may be another process. */
const CACHE_MS = 60_000
const CACHE_LIMIT = 64
const cache = new Map<number, { stateDir: string; at: number }>()
const said = new Set<string>()

function once(line: string): void {
  if (said.has(line)) return
  if (said.size >= CACHE_LIMIT) said.clear()
  said.add(line)
  console.warn(line)
}

/** The state folder from the files a TUI holds open, or null when it holds no state database. */
export function stateDirOfOpenFiles(files: readonly string[], platform: NodeJS.Platform = process.platform): string | null {
  const { basename, dirname } = platform === 'win32' ? win32 : posix
  const database = files.find((file) => basename(file) === 'openclaw.sqlite' && basename(dirname(file)) === 'state')
  return database ? dirname(dirname(database)) : null
}

/** The state folder the TUI with this pid holds open, or null when it holds none or its files cannot be read. */
export async function openclawStateDir(pid: number, openFiles: (pid: number) => Promise<string[]> = nativeOpenFiles): Promise<string | null> {
  const hit = cache.get(pid)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.stateDir
  if (pid <= 0) return null
  let held: string | null = null
  try {
    held = stateDirOfOpenFiles(await openFiles(pid))
  } catch (error) {
    // A TUI that exited has no files; harness-pty may be missing or fail on Windows.
    once(`[openclaw] open files of ${pid} unreadable · ${errorKind(error)}`)
  }
  if (!held) return null
  if (cache.size >= CACHE_LIMIT) cache.clear()
  cache.set(pid, { stateDir: held, at: Date.now() })
  return held
}

/** `agents.entries.<id>.agentDir` from the state folder's config, when the person moved the agent's folder. */
async function configuredAgentDir(stateDir: string, agentId: string): Promise<string | null> {
  const path = join(stateDir, 'openclaw.json')
  let text: string
  try { text = await readFile(path, 'utf8') } catch { return null }
  try {
    const config = JSON.parse(text) as { agents?: { entries?: Record<string, { agentDir?: unknown }> } }
    const dir = config.agents?.entries?.[agentId]?.agentDir
    if (typeof dir !== 'string' || !dir.trim()) return null
    const expanded = dir.startsWith('~/') ? join(accountHome(), dir.slice(2)) : dir
    return isAbsolute(expanded) ? expanded : join(stateDir, expanded)
  } catch (error) {
    once(`[openclaw] the agent folder's config is unreadable · ${errorKind(error)} · using the default agent folder`)
    return null
  }
}

/** The agent database for `key`, and whether its folder is the TUI's own (`fallback` false) or OpenClaw's default. */
async function sessionStore(
  key: string,
  pane: { pid: number; stateDir?: string | null },
  openFiles?: (pid: number) => Promise<string[]>,
): Promise<{ database: string; fallback: boolean } | null> {
  const agentId = OPENCLAW_KEY.exec(key)?.[1]
  if (!agentId) return null
  const held = pane.stateDir || await openclawStateDir(pane.pid, openFiles)
  const stateDir = held || env.OPENCLAW_STATE_DIR
  return { database: openclawAgentDb(stateDir, agentId, await configuredAgentDir(stateDir, agentId)), fallback: !held }
}

/**
 * The agent database that holds `key` (`agent:<agentId>:<key>`): in the state folder its TUI held when bound, else the
 * one the TUI with this pid holds open, else OpenClaw's default. Null for no key.
 */
export async function openclawSessionDb(
  key: string,
  pane: { pid: number; stateDir?: string | null },
  openFiles?: (pid: number) => Promise<string[]>,
): Promise<string | null> {
  return (await sessionStore(key, pane, openFiles))?.database ?? null
}

const USER_ROW_SINCE = `SELECT 1 FROM transcript_events WHERE message_role = 'user' AND created_at > ? AND created_at <= ?
  AND session_id IN (SELECT session_id FROM session_windows WHERE session_key = ?) LIMIT 1;`

/**
 * Whether `key`'s store holds a user message written after `since`, and at `until` or before when given, in any window
 * the key has had: OpenClaw took a task typed into its box. False when the TUI's own folder has no store yet (no message was ever taken); null for no
 * key, a read that fails, or a missing store in OpenClaw's default folder, used only because the TUI's folder is
 * unknown: its real store may be elsewhere.
 */
export async function openclawUserRowSince(
  key: string,
  pane: { pid: number; stateDir?: string | null },
  since: number,
  openFiles?: (pid: number) => Promise<string[]>,
  until = Number.MAX_SAFE_INTEGER,
): Promise<boolean | null> {
  const store = await sessionStore(key, pane, openFiles)
  if (!store) return null
  const { database, fallback } = store
  try { await access(database) } catch { return fallback ? null : false }
  const read = await sqliteReadAll(database, USER_ROW_SINCE, [since, until, key])
  return read.ok ? read.rows.length > 0 : null
}
