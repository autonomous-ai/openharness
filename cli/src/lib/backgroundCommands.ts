/**
 * How many background commands a harness's engine still runs, read on demand for a close's `inspect`
 * (docs/plans/2026-11-12-background-count-design.md). Each engine's rule is its own module's; this only finds what
 * that rule reads. `null` is "Harness cannot know": an engine whose shape is not pinned, a table that cannot be read,
 * an engine process no longer there. It never blocks a close, so nothing here may throw.
 */

import { claudeBackgroundCommands } from '../engines/claude/backgroundCommands.js'
import type { ScreenReading } from '../engines/facets/screen.js'
import { loadEngine, type InProcessModules } from '../engines/inProcess.js'
import type { AgentEngine } from '../engines/types.js'
import { processRows, type ProcessRow } from './processTable.js'
import type { RegisteredSession } from './registry.js'
import { sameProcessIdentity } from './terminalRuntime.js'
import type { ProcessIdentity } from './terminalTypes.js'

export interface BackgroundCommandsDeps {
  platform?: NodeJS.Platform
  rows?: () => Promise<ProcessRow[] | null>
  hermes?: () => Promise<Pick<InProcessModules['hermes'], 'hermesBackgroundCommands' | 'hermesHomeForSession'> | null>
}

/** What still runs once an agent's turn is over. `waits`: the engine said its turn waits on it, so the turn is still open. */
export interface Background { count: number; waits?: true }

/** What a count reads of a pane's reading. */
export type CountedScreen = Pick<ScreenReading, 'busy' | 'waits' | 'background'>

/** Claude Code's commands in a process table already read; null when its engine is not in it. */
export function claudeCommandsIn(table: readonly ProcessRow[], engine: ProcessIdentity | null | undefined): number | null {
  const root = table.find((row) => sameProcessIdentity(row, engine))
  // Direct children only: a pipeline's subshells carry the same argv one level down.
  return root ? claudeBackgroundCommands(table.filter((row) => row.parentPid === root.pid)) : null
}

/**
 * How many commands an agent of [engine] runs in the background, by the one source that can tell. [counted]: what
 * `backgroundCommands` said. [screen]: its pane's reading; one that shows a turn at work gives none, as its count may be
 * the turn's own. Null: not said for this engine, or not known.
 */
export function backgroundCount(engine: AgentEngine, { counted, screen }: { counted: number | null; screen: CountedScreen | null },
  platform: NodeJS.Platform = process.platform): number | null {
  if (!screen || (screen.busy && !screen.waits)) return null
  if (engine === 'claude' && platform !== 'win32') return counted
  return engine === 'claude' || engine === 'codex' || engine === 'agy' ? screen.background ?? 0 : null
}

/** How many background commands [session]'s engine still runs; null when Harness cannot know. Never throws. */
export async function backgroundCommands(
  session: Pick<RegisteredSession, 'engine' | 'agentId' | 'sessionId' | 'hermesHome' | 'processIdentity'>,
  { platform = process.platform, rows = processRows, hermes = () => loadEngine('hermes') }: BackgroundCommandsDeps = {},
): Promise<number | null> {
  try {
    switch (session.engine) {
      case 'claude': {
        // Its shells are told apart by argv, which Windows' table does not carry in that shape.
        if (platform === 'win32' || !session.processIdentity) return null
        const table = await rows()
        return table && claudeCommandsIn(table, session.processIdentity)
      }
      case 'hermes': {
        const module = await hermes()
        if (!module || !session.sessionId) return null
        return await module.hermesBackgroundCommands(await module.hermesHomeForSession(session), session.sessionId)
      }
      default:
        return null
    }
  } catch {
    return null
  }
}
