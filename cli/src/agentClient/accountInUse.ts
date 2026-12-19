/**
 * Which account `harness new` starts an agent on: the one in use on the machine it starts on, as the Desktop's do
 * (services/accounts.ts). Its folder goes from that machine into that machine's own `agent_create`, and in nothing said.
 */
import { isName } from '../accounts/shared.js'
import type { Daemon } from './daemon.js'

/** The field of `agent_create` that takes the folder of each engine's account. The other engines have no accounts. */
const HOME_FIELD = new Map([['claude', 'claudeHome'], ['codex', 'codexHome']] as const)
/** The service answers from its own store: one that takes longer is not waited for. */
const ANSWER_MS = 2_000

/** None for System default, and where no answer comes: an older Harness has no accounts, and a start never waits on them.
 *  Throws when the folder of the one in use is gone: the person chose that account, so none takes its place. */
export async function accountInUse(daemon: Pick<Daemon, 'request'>, engine: string): Promise<{ claudeHome?: string; codexHome?: string }> {
  const field = (HOME_FIELD as ReadonlyMap<string, 'claudeHome' | 'codexHome'>).get(engine)
  if (!field) return {}
  const answer = await daemon.request('accounts_list', { newAgents: true }, ANSWER_MS).catch(() => ({}) as Record<string, unknown>)
  const rows: Array<Record<string, unknown> | null> = Array.isArray(answer.engines) ? answer.engines : []
  const inUse = rows.find((row) => row?.engine === engine)
  if (inUse?.missing === true) throw new Error(`${labelOf(inUse)}'s folder is gone. Choose another account.`)
  return typeof inUse?.newAgentsHome === 'string' ? { [field]: inUse.newAgentsHome } : {}
}

/** The person's own name for it, or its number. A name may hold an email, which no agent is told. */
const labelOf = ({ name, number }: Record<string, unknown>): string =>
  typeof name === 'string' && isName(name) && !name.includes('@') ? name : `Account ${Number(number)}`
