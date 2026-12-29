/** Route profile interpretation to workers while keeping accepted state and control authority in core. */
import type { RuntimeProfileState } from '../../lib/runtimeProfileState.js'
import { errorKind, sid } from '../../lib/log.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { LiveFrame } from '../../engines/worker/liveProtocol.js'
import type { LevelSource, ProfileEvidence, RuntimeProfile, RuntimeRecord } from '../../engines/facets/runtime.js'
import { EngineReadError } from '../../engines/worker/protocol.js'
import { createRuntimeSessions, type Shown } from './runtimeSessions.js'
import type { RuntimeTransport } from './runtimeTransport.js'

export interface ProfileHydration {
  ingest(rawLine: string): void
  commit(): void
  ingestFrames?(frames: readonly LiveFrame[]): Promise<void>
  config?(): Promise<void>
  commitWith?(install: () => boolean): boolean
}

export interface RuntimeProfilesDeps {
  local: RuntimeProfileState
  handles(engine: string): boolean
  resolve(id: string): RegisteredSession | undefined
  transport: RuntimeTransport
  /** Stores a version or a shown model just written on its row (`Registry.saveProfile`). */
  saveProfile(): void
}

function evidence(frames: readonly LiveFrame[]): RuntimeRecord[] {
  const records: RuntimeRecord[] = []
  for (const frame of frames) {
    // A capable worker must explicitly distinguish no evidence from an old, unsupported frame.
    if (frame.runtime === undefined) throw new EngineReadError('ENGINE_INVALID_REPLY')
    if (frame.runtime !== null) records.push(frame.runtime)
  }
  return records
}

export function createRuntimeProfiles({ local, handles, resolve, transport, saveProfile }: RuntimeProfilesDeps) {
  let changed: ((id: string) => void) | null = null
  const remote = createRuntimeSessions({ resolve, transport, changed: id => changed?.(id), saveProfile })
  /** By its row, so a row that goes takes its own along. */
  const notices = new WeakMap<RegisteredSession, string | null>()
  local.onChanged = id => changed?.(id)
  local.onVersion = saveProfile
  const forId = (id: string) => handles(resolve(id)?.engine ?? '') ? remote : local
  const forSession = (session: RegisteredSession) => handles(session.engine) ? remote : local
  const rawUnavailable = (): never => { throw new EngineReadError('ENGINE_INVALID_REQUEST') }
  const observe = async (session: RegisteredSession, operation: { kind: 'config' } | { kind: 'pane'; text: string }): Promise<boolean> => {
    const before = remote.selectedModel(session)
    await remote.read(session, operation)
    return before !== remote.selectedModel(session)
  }
  return {
    handles,
    get onChanged() { return changed },
    set onChanged(value: ((id: string) => void) | null) { changed = value },
    selectedModel: (session: RegisteredSession) => forSession(session).selectedModel(session),
    /** What a client shows of [session]'s model, null while nothing says. Only a worker's engine names its version and level;
     *  an inline one's model is whole in `selectedModel`. */
    shownModel: (session: RegisteredSession): Shown =>
      handles(session.engine) ? remote.shownModel(session) : { selectedModel: local.selectedModel(session) },
    // Only an inline reader knows one (OpenClaw's); a worker's engine has none.
    workspace: (session: RegisteredSession): string | null => handles(session.engine) ? null : local.workspace(session),
    getState: (id: string) => forId(id).getState(id),
    beginControl: (session: RegisteredSession, target: RuntimeProfile) => forSession(session).beginControl(session, target),
    cancelControl: (id: string) => forId(id).cancelControl(id),
    finishControl: (session: RegisteredSession) => forSession(session).finishControl(session),
    confirmEffort: (id: string, effort: string) => forId(id).confirmEffort(id, effort),
    confirmControlProfile: (target: RuntimeProfile) => forId(target.sessionId).confirmControlProfile(target),
    waitForModel: (id: string, timeout: number) => forId(id).waitForModel(id, timeout),
    waitForProfile: (id: string, timeout: number) => forId(id).waitForProfile(id, timeout),
    forget(id: string): void { remote.forget(id); local.forget(id) },
    stop(): void { remote.stop(); changed = null },
    withoutChangeEvents<T>(run: () => Promise<T>): Promise<T> {
      return remote.withoutChangeEvents(() => local.withoutChangeEvents(run))
    },
    ingest(session: RegisteredSession, line: string, silent = false): boolean {
      return handles(session.engine) ? rawUnavailable() : local.ingest(session, line, silent)
    },
    /** The other engines' records' evidence, from their worker's frames and folds: theirs stays with the local state. */
    evidence: (session: RegisteredSession, evidence: readonly ProfileEvidence[]): boolean => local.evidence(session, evidence),
    hydrateEvidence: (session: RegisteredSession, evidence: readonly ProfileEvidence[]): void => local.hydrateEvidence(session, evidence),
    hydrate(session: RegisteredSession, lines: string[]): void {
      if (handles(session.engine)) rawUnavailable()
      local.hydrate(session, lines)
    },
    transcriptFields(session: RegisteredSession, line: string) {
      return handles(session.engine) ? rawUnavailable() : local.transcriptFields(session, line)
    },
    beginHydrate(session: RegisteredSession): ProfileHydration {
      if (!handles(session.engine)) return local.beginHydrate(session)
      const pending = remote.stage(session, true)
      return { ingest: rawUnavailable, commit: rawUnavailable,
        ingestFrames: frames => pending.ingest(evidence(frames)),
        config: () => pending.config(), commitWith: install => pending.commit(install) }
    },
    async prepareFrames(session: RegisteredSession, frames: readonly LiveFrame[]): Promise<() => boolean> {
      if (!handles(session.engine)) return () => true
      return remote.prepare(session, evidence(frames))
    },
    // `silent` is the inline readers' alone: a worker's engine tells every change once (runtimeSessions.ts `accept`).
    ingestPane(session: RegisteredSession, text: string, silent = false): boolean | Promise<boolean> {
      return handles(session.engine) ? observe(session, { kind: 'pane', text }) : local.ingestPane(session, text, silent)
    },
    capturePane: (session: RegisteredSession, capture: (id: string, historyLines?: number) => Promise<string | null>,
      historyLines?: number, silent = false) => handles(session.engine) ? remote.capturePane(session, capture, historyLines)
      : local.capturePane(session, capture, historyLines, silent),
    /** A level no record says (facets/runtime.ts `level`), for a worker's engine: its reader decides what it means. */
    async level(session: RegisteredSession, effort: string, by: LevelSource, at = Date.now()): Promise<boolean> {
      if (!handles(session.engine)) return false
      // A hook's own clock can run ahead.
      at = Math.min(at, Date.now())
      for (let tries = 3; ; tries--) {
        try { await remote.read(session, { kind: 'level', effort, at, by }); return true } catch (error) {
          // A record read at the same moment: asked again on what it left.
          if (tries > 1 && error instanceof EngineReadError && error.code === 'ENGINE_STALE_REPLY') continue
          console.warn(`[runtime-profile] ${sid(session.agentId)} level not read · ${errorKind(error)}`)
          return false
        }
      }
    },
    /** The level a Stop hook named at [at], once its turn's own records are [read], which say what the turn ran at: without
     *  them an ultrathink's or a skill's level would pass for one that was chosen. */
    async stopped(session: RegisteredSession, effort: string, at: number | undefined, read: Promise<boolean>): Promise<void> {
      if (await read.catch(() => false)) await this.level(session, effort, 'stop', at)
    },
    /** The level [session]'s screen says was just chosen, each notice once: it stands some seconds, over several reads. */
    async chosen(session: RegisteredSession, effort: string | null | undefined): Promise<void> {
      const row = resolve(session.agentId)
      if (!row) return
      if (effort === undefined) { notices.delete(row); return }
      if (effort === notices.get(row)) return
      notices.set(row, effort)
      if (effort === null) console.warn(`[runtime-profile] ${sid(session.agentId)} ${session.engine} says a level was chosen, in words not known`)
      // Not read, its next look asks again.
      else if (!await this.level(session, effort, 'screen')) notices.delete(row)
    },
    ingestConfig(session: RegisteredSession, silent = false): Promise<boolean> {
      return handles(session.engine) ? observe(session, { kind: 'config' }) : local.ingestConfig(session, silent)
    },
    async supportsControl(session: RegisteredSession): Promise<boolean> {
      if (session.gateway) return false
      return handles(session.engine) ? (await remote.read(session, { kind: 'describe' })).supportsControl : local.supportsControl(session)
    },
    async effortAllowed(session: RegisteredSession, model: string, effort: string, listed: readonly string[] | null): Promise<boolean> {
      return handles(session.engine)
        ? (await remote.read(session, { kind: 'effort', model, effort, listed: listed && [...listed] })).effortAllowed!
        : local.effortAllowed(session, model, effort, listed)
    },
    async codexCatalog(session: RegisteredSession) {
      return handles(session.engine) ? (await remote.read(session, { kind: 'catalog' })).catalog! : local.codexCatalog(session)
    },
    async modelsForSession(session: RegisteredSession) {
      if (session.gateway) return []
      return handles(session.engine) ? (await remote.read(session, { kind: 'models' })).models! : local.modelsForSession(session)
    },
    async modelsForSessions(sessions: RegisteredSession[]) {
      return (await Promise.all(sessions.map(session => this.modelsForSession(session)))).flat()
    },
    cursorTarget: local.cursorTarget.bind(local),
    devinTarget: local.devinTarget.bind(local),
    commandcodeTarget: local.commandcodeTarget.bind(local),
    hermesTarget: local.hermesTarget.bind(local),
    opencodeCatalog: local.opencodeCatalog.bind(local),
    kiloCatalog: local.kiloCatalog.bind(local),
  }
}

export type RuntimeProfiles = ReturnType<typeof createRuntimeProfiles>
