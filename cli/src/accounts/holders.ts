/**
 * Whether another engine has an agent's conversation open. The rows can't say it: the first pane's loses the conversation as a
 * second one takes it up by hand, and an engine outside Harness has none. What each engine shows of itself does
 * (engines/{claude,codex}/adoption.ts): Claude Code its record of its own process, Codex the rollout that it holds open.
 */
import { join } from 'node:path'
import type { AgentView } from '../core/api.js'
import { adoptionProviderOf } from '../engines/adoptions.js'
import { engineProcessMatch } from '../lib/processTable.js'
import { engineFiles, ownershipOf, processView } from '../lib/sessionSearch/externals/support.js'
import type { ProcessView } from '../lib/sessionSearch/externals/types.js'
import type { AccountEngine } from './types.js'

/** The processes as they are now. An engine's files are asked of its processes, as the process table knows them: asked by name,
 *  one that an interpreter runs has the interpreter's. Windows does the same by itself. */
export function lookNow(engine: AccountEngine, view: ProcessView = { ...processView(), ownership: engineFiles(process.platform) }): ProcessView {
  if (process.platform === 'win32') return view
  return { ...view, openFilesOf: async () => {
    const ownership = await ownershipOf(view), rows = await view.list()
    return view.openFiles(rows.filter((row) => engineProcessMatch(row, engine, ownership).score > 0).map(({ pid }) => pid))
  } }
}

/** [homes]: where its engine may keep its record. Null: not even the agent's own engine was seen to have it, so that no other
 *  was says nothing. */
export async function isHeldElsewhere(
  { engine, sessionId, processIdentity }: Pick<AgentView, 'engine' | 'sessionId' | 'processIdentity'>, homes: readonly string[],
  view: ProcessView = lookNow(engine as AccountEngine),
): Promise<boolean | null> {
  const provider = adoptionProviderOf(engine as AccountEngine, { roots: () => homes.map((home) => join(home, 'projects')) })
  // One that a server holds is no pane's: the Codex app keeps what it showed once.
  const holders = new Set((await provider.owners!(view)).flatMap((claim) => claim.sessionId === sessionId && !claim.app ? [claim.pid] : []))
  if (!holders.size || !processIdentity) return holders.size > 1 || null
  const parents = new Map((await view.list()).map(({ pid, ppid }) => [pid, ppid]))
  // The agent's own can be a launcher, and the engine its child, or the other way round.
  const isUnder = (pid: number, top: number): boolean => {
    const seen = new Set<number>()
    for (let at: number | undefined = pid; at && !seen.has(at); at = parents.get(at)) {
      if (at === top) return true
      seen.add(at)
    }
    return false
  }
  const own = processIdentity.pid, others = [...holders].filter((pid) => !isUnder(pid, own) && !isUnder(own, pid))
  return others.length > 0 || (holders.size > others.length ? false : null)
}
