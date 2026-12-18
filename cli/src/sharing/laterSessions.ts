/**
 * A guest reads only what came after their grant began (#5676). Once a shared agent's current session is not the one
 * its grant's mark was taken in, this says whether that later session is read from its start, or is live-only: the
 * guest gets none of it but what comes live after the window opens. Live-only unless the agent's row shows the session
 * began empty, by a path traced to write a new, empty transcript: any other path, or one not traced, may hold turns
 * from before the grant (A4: the least data).
 *
 * What the row says of a session: `source`, which a SessionStart hook sets and a hook with none (UserPromptSubmit)
 * leaves as the session before it had it (lib/registry.ts `register`), each session it moved off (`earlierSessionIds`),
 * and what it was made from (`forkedFrom`, `externalResume`, kept for the agent's life).
 *
 * Shown from the start:
 * - Claude Code's `/clear`. Harness's SessionStart hook has no matcher there, so each session Claude Code moves to says
 *   its own source, and `clear` is the one its contract names as starting with no history (engines/claude/hookContract.ts).
 * - A Codex agent's first thread (`startup`), or a `/clear` from a thread it never bound. Harness's Codex SessionStart
 *   matcher is `startup|resume|clear|compact` (engines/codex/hookContract.ts): a fork's `fork` runs no hook, its first
 *   UserPromptSubmit binds it, and the row keeps the source of the thread before it. So Codex's source is believed only
 *   while the agent has moved off no session: `/new` and `/clear` after another thread look like a fork, and are live-only.
 *
 * Live-only:
 * - The same session reopened by a restart (core/agents/restart.ts), a restore after a reboot (restoreLaunch.ts), a move
 *   to another terminal host (lib/hostMove/moveAgent.ts) or a stopped agent's resume: each resumes the session's own id,
 *   and its SessionStart then says `resume`, so a session shown before is live-only from then on.
 * - Claude Code's `/resume`, `--resume`, `--continue` and compaction (`resume`, `compact`); a long conversation rolled
 *   over to a new file, which discovery binds (`claude-continuation`, core/agents/bind.ts); and `startup`, a new process:
 *   a restart whose resume failed starts one fresh, and Claude's contract does not count it as empty.
 * - A session the agent moved off before and is back on: a resume whose SessionStart never landed still says the source
 *   of the session it left, `clear` included.
 * - Codex's `/resume`, compaction and fork: Harness's grid move between a grid and the own login forks
 *   (core/agents/retarget.ts `continueInFork`).
 * - A fork (`agent_fork`) or an existing conversation opened (`agent_create`'s `resumeSessionId`, Change agent's
 *   migrated session: externalResume.ts): the agent began from another conversation's turns, whatever source its
 *   engine gives.
 * - A session discovery bound (`terminal-resume`, `process-repair`), one with no source, and every other engine.
 */
import type { HookContract } from '../engines/facets/hooks.js'
import { hooks as claude } from '../engines/claude/hookContract.js'
import { hooks as codex } from '../engines/codex/hookContract.js'
import type { RegisteredSession } from '../lib/registry.js'

/** Whether [source] is the engine's own word for a session that starts with no history. */
const startsEmpty = (contract: HookContract, source: string | null): boolean =>
  !!source && !!contract.newConversation?.sources.includes(source)

/** Asked only when [agent]'s current session is not the grant mark's. */
export function laterSessionShown(agent: RegisteredSession): boolean {
  if (agent.forkedFrom || agent.externalResume) return false
  const earlier = agent.earlierSessionIds ?? []
  if (agent.engine === 'claude') return !earlier.includes(agent.sessionId) && startsEmpty(claude, agent.source)
  if (agent.engine === 'codex') return earlier.length === 0 && startsEmpty(codex, agent.source)
  return false
}
