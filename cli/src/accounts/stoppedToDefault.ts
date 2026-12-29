/**
 * An account's stopped agents, to System default (#5895): each record onto System default, in its own conversation, as a
 * switch would take it there. The one way that is done, for an account's Remove (services/accounts.ts) and for #5896's walk
 * before it deletes the folder of an account removed earlier.
 */
import type { AgentView } from '../core/api.js'
import { errorKind } from '../lib/log.js'
import type { CoreDoor } from './coreDoor.js'
import { rowsOn } from './folders.js'
import type { Account, SwitchWhy } from './types.js'

/** How many stopped agents one call takes to System default, and for how long: each conversation is looked at on a disk
 *  that may answer slowly. Those past either stay where they are. */
export const STOPPED_MOST = 64, STOPPED_MS = 2 * 60_000

export interface StoppedToDefaultDeps {
  /** The switcher's own (switcher.ts `carry`): the conversation found on System default, as a switch finds it. */
  carry(row: AgentView, from: Pick<Account, 'engine' | 'home' | 'made'>, to: Pick<Account, 'engine' | 'home' | 'made'>): Promise<{ path: string | null } | { why: SwitchWhy }>
  toDefault: CoreDoor['toDefault']
  now: () => number
  log: (line: string) => void
}

/** An agent left on the account: its record names it still, and [files], its conversation's, are where they were.
 *  `running`: it runs, or was resumed meanwhile; `later`: past the call's 64 or 2 minutes; else why its conversation can't be
 *  carried, in a switch's words, `unsure` too where the core did not move its record. */
export interface Stays { agentId: string; why: SwitchWhy | 'running' | 'later'; files: string[] }

/**
 * Takes the stopped agents of [rows] that are on [account] (its engine, and its home by the rule Remove counts by,
 * folders.ts `rowsOn`) to System default: the conversation carried there (each engine's is the one file already, by the
 * account's links, #5844 and #5900; one never written has nothing to carry), then the record pointed at it by the core. Running
 * agents are not its to move: they stay, `running`. Asked again, it moves only what is still on the account.
 *
 * #5896's walk calls it before it deletes a removed account's folder, and deletes none of `stays[].files`: those
 * conversations are only there. `moved`: the agents now on System default.
 */
export async function moveStoppedToDefault(deps: StoppedToDefaultDeps, account: Pick<Account, 'engine' | 'home' | 'made'> & { home: string },
  rows: readonly AgentView[]): Promise<{ moved: string[]; stays: Stays[] }> {
  const { engine } = account, standard = { engine, home: null, made: false }
  const on = await rowsOn(account, rows)
  const moved: string[] = [], stays: Stays[] = [], began = deps.now()
  const stay = (row: AgentView, why: Stays['why']) => { stays.push({ agentId: row.agentId, why, files: row.transcriptPath ? [row.transcriptPath] : [] }) }
  for (const row of on.filter(({ active }) => active)) stay(row, 'running')
  const stopped = on.filter(({ active }) => !active)
  for (const row of stopped) {
    if (moved.length >= STOPPED_MOST || deps.now() - began > STOPPED_MS) { stay(row, 'later'); continue }
    const carried = await deps.carry(row, account, standard)
    if ('why' in carried) { stay(row, carried.why); continue }
    const from = (engine === 'codex' ? row.codexHome : row.claudeHome) ?? account.home
    // The core says where its conversation is there: the place the carry found it.
    const done = await deps.toDefault(row.agentId, from).catch((error: unknown) => {
      deps.log(`[accounts] ${engine} stopped agent not moved · ${errorKind(error)}`)
      return 'refused' as const
    })
    if (done === 'done') moved.push(row.agentId)
    else if (done === 'running') stay(row, 'running')
    // Its files are here by the rule Remove counts by, whatever the core says of its record.
    else if (done !== 'gone') stay(row, 'unsure')
  }
  if (stopped.length) deps.log(`[accounts] ${engine} stopped agents to System default · ${moved.length}${stays.length ? ` · ${stays.length} stays` : ''}`)
  return { moved, stays }
}
