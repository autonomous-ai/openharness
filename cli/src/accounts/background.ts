/**
 * The background commands of an agent's engine, as the accounts service reads them in its own process: how many run, for a
 * switch's Now (#5869), and after its restart how many of those still run. The core counts them only for an idle agent, and a
 * Now is pressed while it works. Claude Code's rule for which children are its commands is the core's own reader's
 * (engines/claude/backgroundCommands.ts); this keeps each one with what runs below it, by pid and start alone, in memory.
 */
import type { AgentView } from '../core/api.js'
import { claudeBackgroundCommands } from '../engines/claude/backgroundCommands.js'
import { processStartTicks } from '../lib/processLiveness.js'
import { codexSharedServerProcess, hermesGatewayProcess, processRows, type ProcessRow } from '../lib/processTable.js'
import { readTable, runningRows, TREE_LIMIT } from '../lib/processTree.js'
import { sameProcessIdentity } from '../lib/terminalRuntime.js'
import type { Background, Started } from './switcher.js'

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

/** How long what an engine started has to end by itself, then once it was asked to, and how often that is looked at. */
const ENDS_MS = 1_000, LOOKS_EVERY_MS = 100
/** How often, and how many times at most, it is read until then: a restart waits for what is being typed, 3 s at most. */
const READS_EVERY_MS = 500, READS_MAX = 20

/** The running processes with their groups. Null on Windows too, where an engine's processes end with its pane. */
const groupedRows = async (): Promise<ProcessRow[] | null> => runningRows(await readTable(), process.platform, processStartTicks)

/** What the engine of [row] started, read before that engine ends and until `end` (#6398): a Codex's commands outlive it on a
 *  Mac, and nothing names them its own any more. `end` ends those alone, each by its pid and its start: what runs below the engine
 *  or below one of them, or is left in a group that one of them led. It says how many commands run still: the groups they run in. */
export async function startedBy({ processIdentity: engine }: Pick<AgentView, 'processIdentity'>, { table = groupedRows, rows = processRows, kill = process.kill, platform = process.platform }:
  { table?: () => Promise<ProcessRow[] | null>; rows?: () => Promise<ProcessRow[] | null>; kill?: (pid: number, signal: NodeJS.Signals) => unknown; platform?: NodeJS.Platform } = {}): Promise<Started> {
  const found = new Map<number, ProcessRow>(), isWatched = !!engine && platform !== 'win32'
  /** The groups they led that have had a member since: an empty one's number can be anybody's next. */
  const led = new Set<string>()
  let isRead = !isWatched, over = false
  /** Those that run, in one read; null: it can't be read. */
  const look = async (): Promise<ProcessRow[] | null> => {
    const now = isWatched ? await table().catch(() => null) : []
    if (!now) return null
    isRead = true
    const groups = new Set(now.map(({ executable }) => executable)), below = new Map<number, ProcessRow[]>()
    for (const group of led) {
      const leader = now.find(({ pid }) => `${pid}` === group)
      if (leader ? !sameProcessIdentity(found.get(leader.pid), leader) : !groups.has(group)) led.delete(group)
    }
    for (const each of now) below.set(each.parentPid, [...below.get(each.parentPid) ?? [], each])
    /** [from] and all that runs below them, but for [not]. */
    const treeOf = (from: ProcessRow[], not = new Set<number>()): ProcessRow[] => {
      const its = new Set(from.map(({ pid }) => pid))
      for (let next = 0; next < from.length && from.length < TREE_LIMIT; next++) {
        for (const each of below.get(from[next]!.pid) ?? []) if (!its.has(each.pid) && !not.has(each.pid)) { its.add(each.pid); from.push(each) }
      }
      return from
    }
    // Hermes' gateway and Codex's shared server serve every session of their engine (lib/processTree.ts), with what they run.
    const shared = new Set(treeOf(now.filter((each) => hermesGatewayProcess(each) || codexSharedServerProcess(each))).map(({ pid }) => pid))
    const run = treeOf(now.filter((each) => !shared.has(each.pid)
      && (sameProcessIdentity(each, engine) || sameProcessIdentity(found.get(each.pid), each) || led.has(each.executable))), shared)
      .filter((each) => !sameProcessIdentity(each, engine))
    for (const each of run) {
      found.set(each.pid, each)
      if (each.executable === `${each.pid}`) led.add(each.executable)
    }
    return run
  }
  await look()
  const reads = (async () => {
    for (let count = 0; isWatched && !over && count < READS_MAX; count++) {
      await new Promise((resolve) => { setTimeout(resolve, READS_EVERY_MS) })
      if (!over) await look()
    }
  })()
  const pause = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, LOOKS_EVERY_MS) })
  return {
    leave() { over = true },
    async isOver() {
      const runs = async (): Promise<boolean> => {
        const now = engine && await rows()
        if (!now) throw new Error('process table not read')
        return now.some((each) => sameProcessIdentity(each, engine))
      }
      // A read under way is shared (lib/processTable.ts), and one begun before it ended names it still.
      return !(await runs() && await runs())
    },
    async end() {
      over = true
      await reads
      if (!isRead) throw new Error('process table not read')
      let run: readonly ProcessRow[] = []
      for (const signal of [null, 'SIGTERM', 'SIGKILL'] as const) {
        if (signal) for (const { pid } of run) try { kill(pid, signal) } catch { /* It is gone. */ }
        let isSeen = false
        // By a clock that nobody sets: one read can take 3 s, and what is signalled was seen just before.
        const until = performance.now() + ENDS_MS
        if (signal) await pause()
        do {
          const now = await look()
          if (now) {
            isSeen = true
            run = now
            if (!run.length) return 0
          }
          await pause()
        } while (performance.now() <= until)
        // Nobody is signalled unseen.
        if (!isSeen) throw new Error('process table not read')
      }
      return new Set(run.map(({ executable }) => executable)).size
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
