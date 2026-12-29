/**
 * `harness start` from the pane of an agent on a folder the person linked (#6416). That folder is in the pane's
 * environment as the agent's, and a daemon that got it took it for System default: the account left the list, and no
 * switch to it worked. Harness's own account folders the daemon leaves out by their place (config/loadEnv.ts); a linked
 * one can lie anywhere and can be the person's real System default too, set in their own shell. So it goes only when it is
 * the one Harness's record says this very pane's agent runs on, or ran on before it ended and left its shell there.
 */
import { readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ACCOUNT_FOLDERS } from '../config/loadEnv.js'
import { linkedPathsToChange as linkedClaude } from './claudeHomes.js'
import { linkedPathsToChange as linkedCodex } from './codexProfiles.js'
import { PTY_HOST_PANE } from './ptyHost/instance.js'

type Engine = (typeof ACCOUNT_FOLDERS)[number]['engine']

export interface StartPane {
  /** The pane this start runs in (messages/command.ts `sendPane`). */
  pane: string | undefined
  /** The daemon a tmux pane is of, asked of the server it is in (messages/command.ts `paneOwner`). */
  owner: (pane: string) => { dataDir: string } | null
  dataDir: string
  linked?: (engine: Engine) => ReadonlySet<string>
}

const real = (path: string): string => { try { return realpathSync.native(path) } catch { return resolve(path) } }

/** Whether [row]'s agent runs in [pane], or ran there last: once it has ended, the pane is a shell with its environment, and
 *  the row a Terminal's that keeps its folder. */
function runsIn(row: Record<string, unknown>, pane: string): boolean {
  const pty = PTY_HOST_PANE.exec(pane)
  const runtimes = Array.isArray(row.runtimes) ? row.runtimes as Record<string, unknown>[] : []
  return runtimes.some((at) => pty
    ? at?.backend === 'ptyhost' && at.instance === pty[1] && at.paneId === pty[2]
    : at?.backend === 'tmux' && at.paneId === pane)
}

/** Takes the pane's account folder out of [env], and returns the log's line for it; null where there is nothing to say. */
export function leaveOutPaneFolder(env: NodeJS.ProcessEnv,
  { pane, owner, dataDir, linked = (engine) => engine === 'claude' ? linkedClaude() : linkedCodex() }: StartPane): string | null {
  const set = ACCOUNT_FOLDERS.filter(({ variable }) => env[variable])
  if (!pane || !set.length) return null
  // Another tmux server's pane can have the same number; a pty host pane names its host itself.
  if (pane.startsWith('%')) {
    const its = owner(pane)
    if (!its || real(its.dataDir) !== real(dataDir)) return null
  }
  try {
    const rows = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')) as Record<string, unknown>[]
    const here = rows.filter((row) => row && typeof row === 'object' && runsIn(row, pane))
    const left = set.filter(({ engine, variable }) => {
      const folder = real(env[variable]!)
      const isIts = here.some((row) => {
        const home = row[`${engine}Home`]
        return typeof home === 'string' && real(home) === folder
      })
      return isIts && [...linked(engine)].some((path) => real(path) === folder)
    })
    for (const { variable } of left) delete env[variable]
    return left.length ? `[env] ${left.map(({ engine }) => engine).join(', ')} · an added account's folder is not System default's · left out` : null
  } catch {
    return "[env] this pane's account folder stays · its agent not read"
  }
}
