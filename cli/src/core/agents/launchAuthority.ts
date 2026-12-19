/** Local launch writes belong to one binding and lifecycle revision, never just to a pane id. */
import type { RegisteredSession } from '../../lib/registry.js'
import { terminalRouteKey } from '../../lib/terminalRuntime.js'

const modeOf = (row: RegisteredSession) => [row.permissionMode, row.bypassPermission]

/**
 * The mode [row] is compared by: the one it had at [before] when it recorded none then and the same process has had its
 * mode read off its command line since (discovery.ts), which changes nothing about the agent. A restart asked for in that
 * moment was refused (#5716). Its yes/no comes from the same line, so it may turn on with it; any other change counts.
 */
function comparedMode(row: RegisteredSession, before: RegisteredSession | undefined): ReturnType<typeof modeOf> {
  const learned = !!before?.processIdentity && !before.permissionMode && !!row.permissionMode && (!before.bypassPermission || !!row.bypassPermission)
    && JSON.stringify(before.processIdentity) === JSON.stringify(row.processIdentity)
  return learned ? modeOf(before) : modeOf(row)
}

// `ready` reads as no launch, as in the registry's `launchIdentity`.
const identity = (row: RegisteredSession | undefined, mode = row && modeOf(row)) => row && JSON.stringify([
  row.registeredAt, row.boundAt, row.sessionId, row.engine, row.cwd, row.processIdentity,
  row.codexHome, row.claudeHome, row.dsh, row.dshRuntime, row.agent, row.gridLaunch, row.scmLaunch,
  row.subscriptionModel, mode, row.active,
  row.runtimes.map(terminalRouteKey).sort(), row.launch?.state === 'ready' ? undefined : row.launch, row.externalResume,
])

export function createLaunchAuthority(deps: {
  byAgent(id: string): RegisteredSession | undefined
  revision(id: string): number
  cancelled(id: string): boolean
}) {
  /** [learnsMode]: only for a launch built from the row's mode as it is then, as a restart's is: any other would lose it. */
  return (id: string, { learnsMode = false } = {}): (() => boolean) => {
    // The requested launch may be a stopped row or a projected terminal fallback. Its owner's
    // predicate grants that operation; this extra fence watches the live table as dispatch found it.
    const before = structuredClone(deps.byAgent(id)), target = identity(before), revision = deps.revision(id)
    return () => {
      const row = deps.byAgent(id)
      return !deps.cancelled(id) && deps.revision(id) === revision && identity(row, learnsMode && row ? comparedMode(row, before) : undefined) === target
    }
  }
}
