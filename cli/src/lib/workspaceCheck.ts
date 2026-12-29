import { statSync } from 'node:fs'
import { checkFolderAgain, type FolderAnswer } from './folderCheck.js'

export interface WorkspaceMissing { ok: false; error: 'CWD_NOT_FOUND'; detail: string }

export const WORKSPACE_GONE = 'The saved project folder is no longer available.'
// A network error on a share is held as not answering, also when its computer answers and only the share is gone: the
// words are true either way.
export const FOLDER_NOT_ANSWERING = 'The network folder this agent works in is unavailable. Try again when it is back.'
export const FOLDER_HELD = 'The network folder this agent works in is unavailable. It starts by itself when the folder is back.'

/**
 * The refusal a relaunch gets when the row's working folder is gone.
 *
 * Every relaunch — resume, restart, retarget, a post-reboot restore — enters the row's `cwd` in the pane's
 * shell before exec'ing the engine (`buildEngineLaunchArgv`'s `cd -- "$1" || exit 1`). Discovering that
 * folder missing from inside the pane is the worst place to learn it: restart has already killed the
 * running process by then, and what the frame shows is a generic "did not come back up". Asked here, before
 * anything is signalled, it is a named refusal over an agent that is still running.
 *
 * `null` (no folder on record — a row written before create persisted one) is not a refusal: that row
 * launches without a `cd`, exactly as it has been.
 */
export function workspaceMissing(cwd: string | null | undefined): WorkspaceMissing | null {
  if (!cwd) return null
  try {
    if (statSync(cwd).isDirectory()) return null
  } catch { /* fall through */ }
  return { ok: false, error: 'CWD_NOT_FOUND', detail: WORKSPACE_GONE }
}

/**
 * A request's refusal when [cwd]'s computer does not answer, asked before any other call on the folder: a synchronous
 * call on a share whose computer does not answer holds the whole core for 43 s on Windows. Null for no folder (nothing
 * asked), `folder` and `missing`, after which the request's own checks run as today, on a root that just answered.
 * A person's request asks with a call, never from the 1-15 minutes a computer is remembered not to answer: it may answer
 * again within them. A retry loop, which asks every few seconds, gives [check] `checkFolder`, the memory's.
 */
export async function folderNotAnswering(
  cwd: string | null | undefined,
  check: (path: string) => Promise<FolderAnswer> = checkFolderAgain,
): Promise<WorkspaceMissing | null> {
  if (!cwd || await check(cwd) !== 'not-answering') return null
  return { ok: false, error: 'CWD_NOT_FOUND', detail: FOLDER_NOT_ANSWERING }
}
