/**
 * The one link the Windows walk follows (nativePaths.ts): an added Claude Code account's history folder, which is System
 * default's folder of the same name, linked by a junction (accounts/claudeHistory.ts, #5844). Every other reparse point
 * is still refused (docs/superpowers/specs/2026-10-16-windows-native-cli-design.md).
 */
import { join, win32 } from 'node:path'
import { harnessPath } from '../../config/harnessHome.js'
import { accountHome } from '../../lib/accountHome.js'

/** System default's folders an added account has as links, and nothing else of it: Claude Code's history at the top of
 *  its folder, not `sessions` (accounts/claudeHistory.ts links them). */
export const CLAUDE_HISTORY_FOLDERS = ['projects', 'session-env', 'file-history', 'shell-snapshots', 'todos', 'paste-cache', 'tasks', 'plans', 'transcripts'] as const

/** The folder that holds the accounts Harness made, and System default's Claude Code folder, as this daemon has them. */
export interface HistoryRoots { profiles: string; systemDefault: string }
export const historyRoots = (): HistoryRoots => ({
  profiles: harnessPath('claude-profiles'), systemDefault: process.env.CLAUDE_CONFIG_DIR || join(accountHome(), '.claude'),
})

/** A Windows path as written down to compare: no device prefix (`\\?\`, as a junction's target can be said), no separator
 *  at its end, in one case (NTFS's names ignore it). */
const plain = (path: string): string => win32.normalize(path.replace(/^\\\\\?\\/, '')).replace(/\\+$/, '').toLowerCase()

/** Where the link at [link], which says [target], may be followed to: System default's folder of its name, when [link] is
 *  that history folder of an account folder right under the accounts Harness made. Null for every other link. */
export function historyLinkTarget(link: string, target: string, roots: HistoryRoots): string | null {
  const name = win32.basename(link).toLowerCase(), account = win32.dirname(link)
  if (!(CLAUDE_HISTORY_FOLDERS as readonly string[]).includes(name)) return null
  if (plain(win32.dirname(account)) !== plain(roots.profiles)) return null
  const shared = win32.join(roots.systemDefault, name)
  return plain(target) === plain(shared) ? shared : null
}
