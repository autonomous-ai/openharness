/**
 * The one kind of link the Windows walk follows (nativePaths.ts): an added account's history folder, which is System
 * default's folder of the same name, linked by a junction: Claude Code's (accounts/claudeHistory.ts, #5844) and Codex's
 * conversations and their writer locks (accounts/codexHistory.ts, #5900). Every other reparse point is still refused
 * (docs/superpowers/specs/2026-10-16-windows-native-cli-design.md).
 */
import { realpathSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { harnessPath } from '../../config/harnessHome.js'
import { accountHome } from '../../lib/accountHome.js'

/** System default's folders an added account has as links, and nothing else of it: Claude Code's history at the top of
 *  its folder, not `sessions` (accounts/claudeHistory.ts links them). */
export const CLAUDE_HISTORY_FOLDERS = ['projects', 'session-env', 'file-history', 'shell-snapshots', 'todos', 'paste-cache', 'tasks', 'plans', 'transcripts'] as const

/** Codex's, linked to System default's for every account it makes: its conversations, and the locks of their writers. */
export const CODEX_HISTORY_FOLDERS = ['sessions', 'archived_sessions', 'thread-writer-locks'] as const

/** An engine's: the folder that holds the accounts Harness made, System default's folder as this daemon has it, and the
 *  names of the folders of each account that are System default's. */
export interface HistoryRoot { profiles: string; systemDefault: string; folders: readonly string[] }
export type HistoryRoots = readonly HistoryRoot[]
export const historyRoots = (): HistoryRoots => [
  { profiles: harnessPath('claude-profiles'), systemDefault: process.env.CLAUDE_CONFIG_DIR || join(accountHome(), '.claude'), folders: CLAUDE_HISTORY_FOLDERS },
  { profiles: harnessPath('codex-profiles'), systemDefault: process.env.CODEX_HOME || join(accountHome(), '.codex'), folders: CODEX_HISTORY_FOLDERS },
]

/** A Windows path as written down to compare: no device prefix (`\\?\`, as a junction's target can be said), no separator
 *  at its end, in one case (NTFS's names ignore it). */
const plain = (path: string): string => win32.normalize(path.replace(/^\\\\\?\\/, '')).replace(/\\+$/, '').toLowerCase()

/** Whether [x] and [y] name one folder: as written, or else by Windows' own long name of each. A folder can have a short
 *  (8.3) name too, as a GitHub runner's home `C:\Users\RUNNER~1`, and the daemon's home, an agent's row and a junction's
 *  target each say whichever they were given. One not there is as written. Only a drive's path is asked its name: one on
 *  another computer (`\\server\…`, `\\?\UNC\…`) or a device (`\\.\…`) would hold the core's walk until Windows gives up,
 *  and the walk refuses it anyway. */
function isSame(x: string, y: string): boolean {
  if (plain(x) === plain(y)) return true
  if (![x, y].every((path) => /^[a-z]:\\/.test(plain(path)))) return false
  const long = (path: string): string => { try { return realpathSync.native(path) } catch { return path } }
  return plain(long(x)) === plain(long(y))
}

/** Where the link at [link], which says [target], may be followed to: System default's folder of its name, when [link] is
 *  one of those history folders of an account folder right under the accounts Harness made for that engine. Null for every
 *  other link. */
export function historyLinkTarget(link: string, target: string, roots: HistoryRoots): string | null {
  const name = win32.basename(link).toLowerCase(), account = win32.dirname(link)
  const root = roots.find(({ profiles, folders }) => folders.includes(name) && isSame(win32.dirname(account), profiles))
  if (!root) return null
  const shared = win32.join(root.systemDefault, name)
  return isSame(target, shared) ? shared : null
}
