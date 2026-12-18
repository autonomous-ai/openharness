/**
 * A guest reads only what came after their grant began (#5676). Once a shared agent's current session is not the one
 * its grant's mark was taken in, that later session is live-only: the guest gets none of it but what comes live after
 * the window opens. Only the mark's own session, after the mark, is ever read as history (A4: the least data; leader,
 * 2026-12-18).
 *
 * Why every later session, even one that began empty (Claude Code's `/clear`, a Codex agent's first thread): the agent's
 * row cannot tell such a session from one that holds older turns. A SessionStart hook sets the row's `source`, and a hook
 * with none (UserPromptSubmit) leaves the source of the session before it (lib/registry.ts `register`). So a `/resume`
 * into an older conversation whose SessionStart was lost still says the `clear` it moved off, and would show turns from
 * before the grant. Telling them apart needs the core to record more, and Share may not change the core.
 */
import type { RegisteredSession } from '../lib/registry.js'

/** Asked only when [agent]'s current session is not the grant mark's. */
export function laterSessionShown(_agent: RegisteredSession): boolean {
  return false
}
