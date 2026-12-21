/**
 * The background commands of an agent's engine, as the accounts service reads them in its own process: how many run, for a
 * switch's Now (#5869), and after its restart how many of those still run. The core counts them only for an idle agent, and a
 * Now is pressed while it works. Claude Code's rule for which children are its commands is the core's own reader's
 * (engines/claude/backgroundCommands.ts); this keeps each one with what runs below it, by pid and start alone, in memory.
 */
import type { AgentView } from '../core/api.js'
import { claudeBackgroundCommands } from '../engines/claude/backgroundCommands.js'
import { processRows, type ProcessRow } from '../lib/processTable.js'
import { sameProcessIdentity } from '../lib/terminalRuntime.js'
import type { Background } from './switcher.js'

/** The most processes one command is followed by: a command that forks without end must not hold the read. */
const TREE_MAX = 256

/** Null: Harness can't tell, as on Windows, whose table has no shell's argv in that shape, or for another engine. Never throws. */
export async function backgroundOf(row: Pick<AgentView, 'engine' | 'processIdentity'>, { platform = process.platform, rows = processRows }:
  { platform?: NodeJS.Platform; rows?: () => Promise<ProcessRow[] | null> } = {}): Promise<Background | null> {
  const engine = row.processIdentity
  if (row.engine !== 'claude' || platform === 'win32' || !engine) return null
  const table = await rows().catch(() => null), root = table?.find((each) => sameProcessIdentity(each, engine))
  if (!table || !root) return null
  const below = new Map<number, ProcessRow[]>()
  for (const each of table) below.set(each.parentPid, [...below.get(each.parentPid) ?? [], each])
  const commands = (below.get(root.pid) ?? []).filter((child) => claudeBackgroundCommands([child]) === 1).map((shell) => {
    const tree = [shell]
    for (let next = 0; next < tree.length && tree.length < TREE_MAX; next++) tree.push(...below.get(tree[next]!.pid) ?? [])
    return tree.slice(0, TREE_MAX)
  })
  return {
    count: commands.length,
    async left() {
      const now = await rows()
      if (!now) throw new Error('process table not read')
      return commands.filter((tree) => tree.some((member) => now.some((each) => sameProcessIdentity(each, member)))).length
    },
  }
}
