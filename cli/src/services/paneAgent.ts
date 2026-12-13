/**
 * Whose agent a pane is, asked of the core from a service's own process (`agent_of_pane`, core/agentQueries.ts): the
 * agent browser's (`harness browser`) and the devices' (`harness eye`). The core holds the pane's own process to the
 * parents of the command that names it, so a copied `TMUX_PANE` names no agent.
 */

/** The core reads the pane's process within 2 s. An agent's command waits on this answer: a core that does not give it
 *  in time names no agent, and the command is refused rather than left hanging. */
export const PANE_TIMEOUT_MS = 10_000

type Ask = (query: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>

/** The pane's agent and whether it is a guest's, or null: never rejects. */
export async function askPaneAgent(ask: Ask, pane: string, ancestors?: number[]): Promise<{ agentId: string; guest: boolean } | null> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PANE_TIMEOUT_MS) })
  const answer = await Promise.race([ask('agent_of_pane', { pane, ...(ancestors ? { ancestors } : {}) }).catch(() => null), late])
    .finally(() => clearTimeout(timer))
  // An answer that does not say whose the agent is names none: a command is never run for a guest's on a guess.
  return typeof answer?.agentId === 'string' && typeof answer.guest === 'boolean' ? { agentId: answer.agentId, guest: answer.guest } : null
}
