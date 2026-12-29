/**
 * Whether another engine has an agent's conversation open. The rows can't say it: the first pane's loses the conversation as a
 * second one takes it up by hand, and an engine outside Harness has none. What each engine shows of itself does
 * (engines/{claude,codex}/adoption.ts): Claude Code its record of its own process, Codex the rollout that it holds open, and the
 * writer lock of its conversation (writerLocks.ts).
 */
import { join } from 'node:path'
import type { AgentView } from '../core/api.js'
import { adoptionProviderOf } from '../engines/adoptions.js'
import { engineProcessMatch } from '../lib/processTable.js'
import { engineFiles, ownershipOf, processView } from '../lib/sessionSearch/externals/support.js'
import type { ProcessView } from '../lib/sessionSearch/externals/types.js'
import type { AccountEngine } from './types.js'
import { lockHolders, type LockDeps } from './writerLocks.js'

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
  view: ProcessView = lookNow(engine as AccountEngine), locks: LockDeps = {},
): Promise<boolean | null> {
  const provider = adoptionProviderOf(engine as AccountEngine, { roots: () => homes.map((home) => join(home, 'projects')) })
  // One that a server holds is no pane's: the Codex app keeps what it showed once.
  const holders = new Set((await provider.owners!(view)).flatMap((claim) => claim.sessionId === sessionId && !claim.app ? [claim.pid] : []))
  // A process that holds the conversation's writer lock writes it, whatever it is: Codex's app-server under an editor too. Another
  // Codex that resumes it then shows "This conversation is open in another app" (0.175), on the account it goes to and again on
  // the way back, once the agent's own engine is stopped (#5900). Windows names no holder: there the switch goes on.
  const locked = engine === 'codex' && sessionId ? await lockHolders(homes, sessionId, locks) ?? [] : []
  if (!holders.size && !locked.length || !processIdentity) return holders.size > 1 || locked.length > 1 || null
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
  const own = processIdentity.pid, isOthers = (pid: number): boolean => pid !== process.pid && !isUnder(pid, own) && !isUnder(own, pid)
  if (locked.some(isOthers)) return true
  const others = [...holders].filter(isOthers)
  return others.length > 0 || (holders.size > others.length || locked.length > 0 ? false : null)
}
