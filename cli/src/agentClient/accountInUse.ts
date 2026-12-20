/**
 * Which account `harness new` starts an agent on: the one in use on the machine it starts on, as the Desktop's do
 * (services/accounts.ts), or the one its caller names by a label. Its folder goes from that machine into that machine's own
 * `agent_create`, and in nothing said.
 */
import { labelOf } from '../accounts/labels.js'
import { engineName } from '../messages/model.js'
import { AgentClientError, type Daemon } from './daemon.js'
import { ANSWER_MS as LABEL_MS, LABEL_REFUSALS, labelIn, SAID_AS } from './switch.js'

/** The field of `agent_create` that takes the folder of each engine's account. The other engines have no accounts. */
const HOME_FIELD: ReadonlyMap<string, 'claudeHome' | 'codexHome'> = new Map([['claude', 'claudeHome'], ['codex', 'codexHome']] as const)
/** As the Desktop waits for the same (accounts_controller.dart `startWait`): a service that has just started takes 6 s. */
const ANSWER_MS = 10_000

/** Where an agent starts. None for System default. */
export interface StartHome { claudeHome?: string; codexHome?: string }

/** What a machine answers where nobody can have picked an account for the caller: a Harness from before accounts, the second where its
 *  line takes no such request, or somebody else's machine. */
const NONE_TO_TELL: ReadonlySet<unknown> = new Set(['UNSUPPORTED', 'E2EE_REQUIRED', 'OWNER_REQUIRED'])

/** Null where the machine has accounts and didn't say: a start goes on, on System default, and says so (`unreadLine`).
 *  Throws when the folder of the one in use is gone: the person chose that account, so none takes its place. */
export async function accountInUse(daemon: Pick<Daemon, 'request'>, engine: string): Promise<StartHome | null> {
  const field = HOME_FIELD.get(engine)
  if (!field) return {}
  const answer = await daemon.request('accounts_list', { newAgents: true }, ANSWER_MS).catch(() => ({}) as Record<string, unknown>)
  if (NONE_TO_TELL.has(answer.error)) return {}
  const rows: Array<Record<string, unknown> | null> = Array.isArray(answer.engines) ? answer.engines : []
  const inUse = rows.find((row) => row?.engine === engine)
  if (inUse?.missing === true) {
    const { name, number } = inUse
    // Only an added one has a folder to lose.
    const label = labelOf({ home: '', name: typeof name === 'string' ? name : null, number: Number(number) })
    throw new Error(`${label}'s folder is gone. Choose another account.`)
  }
  if (inUse?.newAgentsHome === null) return {}
  return typeof inUse?.newAgentsHome === 'string' ? { [field]: inUse.newAgentsHome } : null
}

export const unreadLine = (machine: string, name: string): string => `Couldn't read the accounts on ${machine}, so ${name} starts on System default.`

/** What says that an account could not be read now, which another ask may. */
const UNREAD: ReadonlySet<string> = new Set(['BUSY', 'SERVICE_UNAVAILABLE', 'SERVICE_FAILED', 'INTERNAL'])

/**
 * The account of [engine] that is called [label] on [machine], read as it is now. Where it can't be that one it throws, with
 * why, whatever came back: no other account takes its place, nor does System default, so nothing starts. [not]: why that
 * machine isn't to be asked at all.
 */
export async function accountByLabel(daemon: Pick<Daemon, 'request'>, engine: string, label: string,
  { machine, not, now, env }: { machine: string; not?: 'NOT_YOURS' | 'UNSUPPORTED'; now: () => number; env: NodeJS.ProcessEnv }): Promise<StartHome> {
  const field = HOME_FIELD.get(engine)
  const answer: Record<string, unknown> = !field ? { error: 'NO_ACCOUNTS' } : not ? { error: not }
    : await daemon.request('accounts_list', { labels: true, engine, start: label }, LABEL_MS).catch((error: unknown) => {
      if (error instanceof AgentClientError && error.code === 'TIMEOUT') return { error: 'SERVICE_UNAVAILABLE' }
      throw error
    })
  const to = labelIn(answer.account), home = field && answer[field]
  // A Harness that knows no start by a label answers with a list: the label told back says that it is that account's.
  if (field && answer.error === undefined && answer.labels === true && to?.toLowerCase() === label.toLowerCase()) {
    if (to === 'System default' && home === undefined) return {}
    if (to !== 'System default' && typeof home === 'string' && home) return { [field]: home }
  }
  const code = SAID_AS.get(String(answer.error)) ?? String(answer.error)
  if (code === 'NOT_YOURS') throw new AgentClientError(code, `Only ${machine}'s owner can choose its accounts. Leave the account out.`)
  if (UNREAD.has(code)) throw new AgentClientError(code, `Couldn't read the accounts on ${machine}. Try again.`)
  const facts = { name: engineName(engine), engine: engineName(engine), machine, to, answer, now: now(), env }
  const line = isRefusal(code) ? LABEL_REFUSALS[code](facts) : null
  throw line ? new AgentClientError(code, line) : new AgentClientError('UNSUPPORTED', LABEL_REFUSALS.UNSUPPORTED(facts)!)
}

const isRefusal = (code: string): code is keyof typeof LABEL_REFUSALS => Object.hasOwn(LABEL_REFUSALS, code)
