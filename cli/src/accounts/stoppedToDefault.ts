/**
 * An account's stopped agents, to System default (#5895): each record onto System default, in its own conversation, as a
 * switch would take it there. The one way that is done, for an account's Remove (services/accounts.ts) and for #5896's walk
 * before it deletes the folder of an account removed earlier.
 */
import type { AgentView } from '../core/api.js'
import type { CoreDoor } from './coreDoor.js'
import { rowsOn } from './folders.js'
import type { Account, SwitchWhy } from './types.js'

/** How many stopped agents one call takes to System default, and for how long: a Codex conversation is copied, which can
 *  take seconds. Those past either stay where they are. */
export const STOPPED_MOST = 64, STOPPED_MS = 2 * 60_000

export interface StoppedToDefaultDeps {
  /** The switcher's own (switcher.ts `carry`): a Codex rollout copied, in turn with the switches' copies. */
  carry(row: AgentView, from: Pick<Account, 'engine' | 'home'>, to: Pick<Account, 'engine' | 'home'>): Promise<{ path: string | null } | { why: SwitchWhy }>
  toDefault: CoreDoor['toDefault']
  now: () => number
  log: (line: string) => void
}

/** A stopped agent left on the account: its record names it still, and [files], its conversation's, are where they were.
 *  `running`: it was resumed meanwhile; `later`: past the call's 64 or 2 minutes; else why its conversation can't be
 *  carried, in a switch's words. */
export interface Stays { agentId: string; why: SwitchWhy | 'running' | 'later'; files: string[] }

/**
 * Takes the stopped agents of [rows] that are on [account] (its engine, and its home by the rule Remove counts by,
 * folders.ts `rowsOn`) to System default: the conversation carried there (Claude Code's is the one file already, Codex's
 * rollout is copied first; one never written has nothing to copy), then the record pointed at it by the core. Running
 * agents are not its to move. Asked again, it moves only what is still on the account.
 *
 * #5896's walk calls it before it deletes a removed account's folder, and deletes none of `stays[].files`: those
 * conversations are only there. `moved`: the agents now on System default.
 */
export async function moveStoppedToDefault(deps: StoppedToDefaultDeps, account: Pick<Account, 'engine' | 'home'> & { home: string },
  rows: readonly AgentView[]): Promise<{ moved: string[]; stays: Stays[] }> {
  const { engine } = account, standard = { engine, home: null }
  const stopped = await rowsOn(account, rows.filter(({ active }) => !active))
  const moved: string[] = [], stays: Stays[] = [], began = deps.now()
  for (const row of stopped) {
    const files = row.transcriptPath ? [row.transcriptPath] : []
    if (moved.length >= STOPPED_MOST || deps.now() - began > STOPPED_MS) { stays.push({ agentId: row.agentId, why: 'later', files }); continue }
    const carried = await deps.carry(row, account, standard)
    if ('why' in carried) { stays.push({ agentId: row.agentId, why: carried.why, files }); continue }
    const from = (engine === 'codex' ? row.codexHome : row.claudeHome) ?? account.home
    const done = await deps.toDefault(row.agentId, from, carried.path)
    if (done === 'done') moved.push(row.agentId)
    else if (done === 'running') stays.push({ agentId: row.agentId, why: 'running', files })
    // Gone, or on another home by now: it holds nothing here.
  }
  if (stopped.length) deps.log(`[accounts] ${engine} stopped agents to System default · ${moved.length}${stays.length ? ` · ${stays.length} stays` : ''}`)
  return { moved, stays }
}
