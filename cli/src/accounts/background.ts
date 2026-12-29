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
    lines: commands.map(([shell]) => lineOf(shell!.args)),
    async left() {
      const now = await rows()
      if (!now) throw new Error('process table not read')
      return commands.map((tree) => tree.some((member) => now.some((each) => sameProcessIdentity(each, member))))
    },
  }
}

/** The most characters of a command the switch's message names. */
const LINE_MAX = 60
const EVAL = " eval '"

/** The command a Bash tool's shell runs, as the agent wrote it, on one short line (#5926): its first line, blanks squeezed.
 *  Null: its argv has no `eval '…'`. It goes only into that agent's own message, never a log. */
function lineOf(args: string): string | null {
  const from = args.indexOf(EVAL)
  if (from < 0) return null
  // The shell's single quotes undone: a quote inside is written '\'' or '"'"'.
  let text = '', at = from + EVAL.length
  for (;;) {
    const close = args.indexOf("'", at)
    if (close < 0) return null
    text += args.slice(at, close)
    const escaped = args.startsWith("\\''", close + 1) ? 3 : args.startsWith(`"'"'`, close + 1) ? 4 : 0
    if (!escaped) break
    text += "'"
    at = close + 1 + escaped
  }
  const [first = '', ...rest] = text.trim().split('\n')
  const line = first.replace(/\s+/g, ' ').trim() + (rest.some((each) => each.trim()) ? ' …' : '')
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line
}
