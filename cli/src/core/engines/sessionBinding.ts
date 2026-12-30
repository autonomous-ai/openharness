import type { RegisteredSession } from '../../lib/registry.js'
import { processIdentityKey, sameProcessIdentity } from '../../lib/terminalRuntime.js'
import type { ProcessIdentity } from '../../lib/terminalTypes.js'

/**
 * Registry records can change in place while an engine answers. Retain scalar identity, never an alias. The process by its key: its
 * start as `ps` tells it moves by a second as the clock does, and one process read as another held a message's Enter (#6417).
 */
export function sessionBinding(session: RegisteredSession | undefined): string {
  return session ? JSON.stringify([session.agentId, session.sessionId, session.engine, session.active,
    session.registeredAt, session.boundAt, session.transcriptPath, session.tmuxPane,
    session.primaryRuntimeKey, session.runtimes, session.processIdentity && processIdentityKey(session.engine, session.processIdentity)]) : ''
}

/** Whether [now] is [typed]'s agent in the same pane. */
const inPlace = (typed: RegisteredSession, now: RegisteredSession): boolean => now.agentId === typed.agentId && now.engine === typed.engine
  && now.registeredAt === typed.registeredAt && now.tmuxPane === typed.tmuxPane && now.primaryRuntimeKey === typed.primaryRuntimeKey

/** Whether [row] names no process yet and an engine is on its way in its pane: a first start, a restart (`awaitsEngine`), or an
 *  agent restored after its computer or terminal server went. */
const awaitsProcess = ({ processIdentity, awaitsEngine, launch, boundAt }: RegisteredSession): boolean =>
  !processIdentity && (awaitsEngine !== undefined || launch?.state === 'starting' || (launch !== undefined && boundAt === null))

/** The process words typed under [typed] went into: the one it named, or the one that was on its way and [now] names, whatever
 *  conversation it opened (#6417). Null: not known. */
export const processTyped = (typed: RegisteredSession, now: RegisteredSession): ProcessIdentity | null =>
  typed.processIdentity ?? (awaitsProcess(typed) && inPlace(typed, now) ? now.processIdentity : null)

/** Whether [now]'s process is the one words typed under [typed] went into, or neither is known. */
export const sameProcess = (typed: RegisteredSession, now: RegisteredSession): boolean => {
  const process = processTyped(typed, now)
  return (!process && !now.processIdentity) || sameProcessIdentity(process, now.processIdentity)
}

/**
 * The record a write begun under `typed` finishes under: `now` when it is `typed`'s launch, bound since,
 * otherwise `typed` itself, whose binding a fenced reading then refuses. An engine draws its composer
 * before its first hook binds the conversation, so a message typed in that gap sees its record rebuilt
 * before the Enter, the same agent in the same pane and process. A first startup can finish this
 * intent, and so can an engine that was on its way, in the same conversation; a rebind, a rotation, another
 * pane or another process cannot resume it.
 */
export function launchBound(typed: RegisteredSession, now: RegisteredSession | undefined): RegisteredSession {
  if (!now || !inPlace(typed, now) || !sameProcess(typed, now)) return typed
  const starting = typed.launch !== undefined && typed.boundAt === null
  return starting || (awaitsProcess(typed) && now.sessionId === typed.sessionId && now.boundAt === typed.boundAt) ? now : typed
}
