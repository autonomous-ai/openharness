/**
 * Why a `New agent` whose engine started and exited before discovery saw it became a terminal, said once in the
 * daemon log (core/agents/newPane.ts) before the pane becomes an ordinary terminal and nothing else records that an
 * engine was meant to be there.
 */

import type { AgentEngine } from '../engines/types.js'

/** `"codex" started and exited with status 3 after 1.4s`: the engine by its name and how it ended, never its words. */
export function describeAgentCreateFailure(engine: AgentEngine, exitStatus: number, elapsedMs: number): string {
  return `"${engine}" started and exited with status ${exitStatus} after ${(elapsedMs / 1000).toFixed(1)}s`
}
