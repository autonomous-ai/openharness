/**
 * What the accounts service asks of the daemon, as any tool of this computer's owner would: over its local line
 * (agentClient/daemon.ts), opened for one request and closed after it.
 */
import { AgentClientError, openDaemon, whereFor, type Daemon } from '../agentClient/daemon.js'
import type { AccountEngine, UsageWindow } from './types.js'

/** Each rejects when the daemon can't be asked. */
export interface CoreDoor {
  /** `path`: as it is linked now. */
  link(engine: AccountEngine, path: string): Promise<{ path: string } | { error: 'INVALID_PATH' | 'NOT_FOUND' }>
  /** The last report's windows, and whose they are: null when there is none, or nobody is known. It starts no Claude Code. */
  usage(engine: AccountEngine, id: string): Promise<{ key: string; windows: UsageWindow[] } | null>
  /** Ends every sign-in into an added account's folder, whoever began it. Once it resolves their processes are gone. */
  endSignIn(id: string): Promise<void>
}

/** How long after it was not up yet the usage service is asked again: at a start it is up a moment after this one. */
export const AGAIN_MS = 1_000

export function createCoreDoor(open: () => Promise<Daemon> = () => openDaemon(whereFor(undefined))): CoreDoor {
  async function ask(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const line = await open()
    try { return await line.request(type, payload) } finally { line.close() }
  }
  return {
    async link(engine, path) {
      const { error, profile } = await ask(`${engine}_profile_link`, { path })
      if (error === 'INVALID_PATH' || error === 'NOT_FOUND') return { error }
      const linked = (profile as { path?: unknown } | undefined)?.path
      if (typeof linked !== 'string') throw new AgentClientError(typeof error === 'string' ? error : 'INVALID_REPLY', `Harness did not link the ${engine} folder.`)
      return { path: linked }
    },
    async usage(engine, id) {
      const askUsage = () => ask('usage_read', { profile: { engine, id } })
      let answer = await askUsage()
      if (answer.error === 'SERVICE_UNAVAILABLE') {
        await new Promise((resolve) => { setTimeout(resolve, AGAIN_MS) })
        answer = await askUsage()
      }
      const { error, providers } = answer
      if (error === 'SERVICE_UNAVAILABLE') throw new AgentClientError(error, 'Harness did not read the usage.')
      const [read] = (providers ?? []) as Array<{ account: string | null; windows?: UsageWindow[] }>
      return read?.account && read.windows ? { key: read.account, windows: read.windows } : null
    },
    async endSignIn(id) {
      const { error, state } = await ask('engine_sign_in', { account: id, cancel: true })
      if (state !== 'cancelled') throw new AgentClientError(typeof error === 'string' ? error : 'INVALID_REPLY', 'Harness did not end the sign-in.')
    },
  }
}
