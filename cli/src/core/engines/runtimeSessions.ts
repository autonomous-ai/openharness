/** Core-owned profile snapshots and transactions. Vendor interpretation happens only in the worker. */
import { isDeepStrictEqual } from 'node:util'
import type { RuntimeAnswer, RuntimeOperation } from '../../engines/worker/runtimeProtocol.js'
import { RUNTIME_RECORDS, RUNTIME_REQUEST_BYTES, RUNTIME_WAIT_MS } from '../../engines/worker/runtimeProtocol.js'
import type { RuntimeContext, RuntimeControl, RuntimeNames, RuntimeProfile, RuntimeRecord, RuntimeSession, RuntimeState } from '../../engines/facets/runtime.js'
import { blankRuntimeState, encodeRuntimeProfile, RUNTIME_EFFORTS } from '../../engines/kit/runtime.js'
import { EngineReadError } from '../../engines/worker/protocol.js'
import { launchFlagsOf } from '../../lib/launchFlags.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { transcriptReadIdentity } from '../transcripts/readIdentity.js'
import { keptModel, onOwnLogin, parseRuntimeProfile, type ShownModel } from '../../lib/runtimeProfileWire.js'
import type { RuntimeTransport } from './runtimeTransport.js'

interface View {
  agentId: string
  sessionId: string
  identity: string
  revision: number
  state: RuntimeState
  control?: RuntimeControl
  selected: string | null
  names: RuntimeNames
  /** Its conversation's records were read. */
  read?: true
}
interface Waiter { check(): boolean; resolve(value: boolean): void; timer: ReturnType<typeof setTimeout> }
export interface RuntimeSessionDeps {
  resolve(id: string): RegisteredSession | undefined
  transport: RuntimeTransport
  changed?(sessionId: string): void
  /** An accepted answer changed a row's version or its shown model: written on the row, it is stored only once a save is
   *  asked for. */
  saveProfile(): void
}
export interface RuntimeStage {
  ingest(records: readonly RuntimeRecord[]): Promise<void>
  config(): Promise<void>
  /** Atomically install the associated live parser and its reported profile. */
  commit(install?: () => boolean): boolean
}

const binding = (s: RegisteredSession | undefined): string => s ? JSON.stringify([transcriptReadIdentity(s), s.cwd, !!s.gateway,
  s.active, s.tmuxPane, s.primaryRuntimeKey, s.runtimes]) : ''
// With the model and effort its process was launched with: an engine whose flags outrank its settings reads its configured
// effort from them (claude/runtimeProfile.ts).
const snapshot = (s: RegisteredSession): RuntimeSession => {
  const launched = launchFlagsOf(s)
  return { agentId: s.agentId, sessionId: s.sessionId, engine: s.engine, model: typeof s.model === 'string' ? s.model : null,
    cliVersion: s.cliVersion, cwd: s.cwd, transcriptPath: s.transcriptPath, codexHome: s.codexHome,
    ...(launched ? { launchModel: { model: launched.model, effort: launched.effort } } : {}) }
}
const controlCopy = (control: RuntimeControl | undefined): RuntimeControl | undefined => control && { ...control, target: { ...control.target } }
/** The model an agent's frame carries: null while nothing says. */
export type Shown = { selectedModel: string | null } & RuntimeNames
const namesOf = ({ modelId, modelEffort }: RuntimeNames): RuntimeNames => ({ ...(modelId ? { modelId } : {}), ...(modelEffort ? { modelEffort } : {}) })
const unavailable = (): never => { throw new EngineReadError('ENGINE_STALE_REPLY') }

export function createRuntimeSessions(deps: RuntimeSessionDeps) {
  const views = new Map<string, View>()
  const queues = new Map<string, Promise<void>>()
  const pending = new Map<string, number>()
  const changes = new Map<string, ReturnType<typeof setTimeout>>()
  const waiters = new Map<string, Set<Waiter>>()
  let suppressed = 0
  let stopped = false

  const valid = (view: View): boolean => !stopped && views.get(view.agentId) === view && view.identity === binding(deps.resolve(view.agentId))
  const wake = (id: string): void => {
    for (const waiter of waiters.get(id) ?? []) if (waiter.check()) {
      clearTimeout(waiter.timer); waiters.get(id)!.delete(waiter); waiter.resolve(true)
    }
    if (!waiters.get(id)?.size) waiters.delete(id)
  }
  const forget = (id: string): void => {
    if (!id) return
    const view = [...views.values()].find(v => v.sessionId === id || v.agentId === id)
    if (view) { view.revision++; views.delete(view.agentId) }
    const sid = view?.sessionId ?? id
    const timer = changes.get(sid)
    if (timer) clearTimeout(timer)
    changes.delete(sid)
    for (const waiter of waiters.get(sid) ?? []) { clearTimeout(waiter.timer); waiter.resolve(false) }
    waiters.delete(sid)
  }
  /** What is read of the conversation may not say it: a level chosen in a turn, a mode over it. The row has it, as it stands now. */
  const heldOf = (s: RegisteredSession): Partial<RuntimeState> => {
    const { chosen, ultra, selectedModel } = keptModel(deps.resolve(s.agentId)) ?? {}
    return { ...(chosen && { chosen }), ...(ultra === undefined ? {} : { ultra }), ...(chosen || ultra ? { effort: parseRuntimeProfile(selectedModel)!.effort } : {}) }
  }
  const viewFor = (s: RegisteredSession): View => {
    const previous = views.get(s.agentId)
    const identity = binding(s)
    // A delayed caller holding the old binding must not evict a newer accepted view.
    if (stopped || identity !== binding(deps.resolve(s.agentId))) unavailable()
    if (previous?.identity === identity) return previous
    if (previous) forget(previous.agentId)
    const view: View = { agentId: s.agentId, sessionId: s.sessionId, identity, revision: 0, state: { ...blankRuntimeState(), ...heldOf(s) }, selected: null, names: {} }
    views.set(s.agentId, view)
    return view
  }
  const byId = (id: string): View | undefined => {
    if (!id) return undefined
    const session = deps.resolve(id)
    if (!session) return undefined
    const view = views.get(session.agentId)
    return view && valid(view) ? view : undefined
  }
  const notify = (view: View): void => {
    if (!view.sessionId) return
    const old = changes.get(view.sessionId)
    if (old) clearTimeout(old)
    changes.set(view.sessionId, setTimeout(() => {
      changes.delete(view.sessionId)
      if (valid(view) && !view.control) deps.changed?.(view.sessionId)
    }, 120))
  }
  const slot = async <T>(engine: string, run: () => Promise<T>): Promise<T> => {
    if ((pending.get(engine) ?? 0) >= 256) throw new EngineReadError('ENGINE_BUSY')
    const deadline = performance.now() + RUNTIME_WAIT_MS
    pending.set(engine, (pending.get(engine) ?? 0) + 1)
    const before = queues.get(engine) ?? Promise.resolve()
    let release!: () => void
    const tail = new Promise<void>(resolve => { release = resolve })
    queues.set(engine, tail)
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new EngineReadError('ENGINE_BUSY')), RUNTIME_WAIT_MS)
        void before.then(() => { clearTimeout(timer); resolve() })
      })
      if (performance.now() >= deadline) throw new EngineReadError('ENGINE_BUSY')
      return await run()
    } finally {
      // Expiry answers the caller immediately, but its successor still waits for the active call.
      // Keep that reservation in the cap until released so expired queue links cannot grow forever.
      void before.then(() => {
        pending.set(engine, pending.get(engine)! - 1); release()
        if (queues.get(engine) === tail) queues.delete(engine)
      })
    }
  }
  const contextFor = (s: RegisteredSession, view: View): RuntimeContext => ({ session: snapshot(s), state: { ...view.state },
    ...(view.control ? { control: controlCopy(view.control) } : {}) })
  /** What clients are told of [s]: its view's, else what its row kept, else a version alone, as a banner names one. */
  const shown = (s: RegisteredSession | undefined, view: View | undefined): Shown => {
    const kept = view?.selected ? undefined : keptModel(s)
    return kept ? { selectedModel: kept.selectedModel, ...namesOf(kept) } : { selectedModel: view?.selected ?? null, ...view?.names }
  }
  /** Keeps what [view] shows on its agent's row, for the next restart. */
  const keep = (view: View): void => {
    const s = deps.resolve(view.agentId)!
    if (!view.selected || !onOwnLogin(s)) return
    const now: ShownModel = { selectedModel: view.selected, ...view.names, ...(view.state.chosen ? { chosen: view.state.chosen } : {}),
      ...(view.state.ultra === undefined ? {} : { ultra: view.state.ultra }) }
    if (JSON.stringify(now) === JSON.stringify(s.shownModel)) return
    s.shownModel = now
    deps.saveProfile()
  }
  /** Any change is told, a restarted agent's first read too: a client was shown what the row kept, or nothing (#6412). */
  const accept = (view: View, answer: RuntimeAnswer, kind?: RuntimeOperation['kind']): void => {
    // One that changes nothing overtakes nothing: a page read meanwhile stands.
    if (kind === 'level' && isDeepStrictEqual(answer.state, view.state)) return
    const before = JSON.stringify(shown(deps.resolve(view.agentId), view))
    view.state = view.sessionId ? { ...answer.state } : blankRuntimeState()
    view.control = controlCopy(answer.control ?? undefined)
    view.selected = view.sessionId ? answer.selectedModel : null
    view.names = view.sessionId ? namesOf(answer) : {}
    view.revision++
    const current = deps.resolve(view.agentId)!
    if (current.cliVersion !== answer.cliVersion) {
      current.cliVersion = answer.cliVersion
      deps.saveProfile()
    }
    keep(view)
    wake(view.sessionId)
    if (!suppressed && before !== JSON.stringify(shown(current, view)) && !view.control) notify(view)
  }
  const read = (s: RegisteredSession, operation: RuntimeOperation, stillCurrent = () => true): Promise<RuntimeAnswer> => {
    const identity = binding(s), view = viewFor(s)
    return slot(s.engine, async () => {
      if (!valid(view) || view.identity !== identity || !stillCurrent()) unavailable()
      const current = deps.resolve(view.agentId)!, version = current.cliVersion, revision = view.revision
      const unheard = !view.read && !!current.transcriptPath
      // Nothing would keep it over what the conversation says first.
      if (operation.kind === 'level' && unheard) unavailable()
      const answer = await deps.transport.read(current.engine, contextFor(current, view), operation)
      if (!valid(view) || revision !== view.revision || deps.resolve(view.agentId)?.cliVersion !== version) unavailable()
      // What a restarted engine draws first, and its settings, are what it starts with, not what its conversation runs,
      // which the row kept.
      if ((operation.kind === 'pane' || operation.kind === 'config') && unheard && !view.selected && !view.control && keptModel(current)) return answer
      if (operation.kind === 'records') view.read = true
      if (operation.kind === 'records' || operation.kind === 'pane' || operation.kind === 'config' || operation.kind === 'level') accept(view, answer, operation.kind)
      return answer
    })
  }

  /** [hydrate]: from the conversation's own file, as an agent starts again. */
  const stage = (s: RegisteredSession, hydrate: boolean): RuntimeStage => {
    const view = viewFor(s), revision = view.revision
    // viewFor has just matched the live row's identity, so its version is the one to guard. A copy taken
    // before an accepted read learned the version (2026-10-19: 7 of 42 new Claude agents) is only older.
    s = { ...s, cliVersion: deps.resolve(s.agentId)!.cliVersion }
    const version = s.cliVersion
    const context = contextFor(s, view)
    if (hydrate) context.state = { ...blankRuntimeState(), model: typeof s.model === 'string' ? s.model : null, cliVersion: s.cliVersion, ...heldOf(s) }
    let answer: RuntimeAnswer | null = null
    let committed = false, failed = false
    const current = (): boolean => !committed && !failed && valid(view) && view.revision === revision && deps.resolve(view.agentId)?.cliVersion === version
    const reduce = (operation: RuntimeOperation): Promise<void> => slot(s.engine, async () => {
      if (!current()) unavailable()
      const next = await deps.transport.read(s.engine, context, operation)
      if (!current()) unavailable()
      context.state = { ...next.state }; context.session.cliVersion = next.cliVersion
      context.control = controlCopy(next.control ?? undefined); answer = next
    }).catch(error => { failed = true; throw error })
    return {
      async ingest(records) {
        let batch: RuntimeRecord[] = [], bytes = Buffer.byteLength(JSON.stringify(context)) + 256
        for (const evidence of records) {
          const size = Buffer.byteLength(JSON.stringify(evidence)) + 1
          if (batch.length && (batch.length >= RUNTIME_RECORDS || bytes + size > RUNTIME_REQUEST_BYTES - 1024)) {
            await reduce({ kind: 'records', records: batch }); batch = []; bytes = Buffer.byteLength(JSON.stringify(context)) + 256
          }
          if (bytes + size > RUNTIME_REQUEST_BYTES - 1024) { failed = true; throw new EngineReadError('ENGINE_REPLY_TOO_LARGE') }
          batch.push(evidence); bytes += size
        }
        if (batch.length) await reduce({ kind: 'records', records: batch })
      },
      config: () => reduce({ kind: 'config' }),
      commit(install = () => true) {
        if (!current() || !install()) return false
        committed = true
        view.read = true
        if (answer) accept(view, answer)
        return true
      },
    }
  }
  const waitFor = (id: string, check: () => boolean, timeout: number): Promise<boolean> => {
    id = deps.resolve(id)?.sessionId ?? id
    if (!id || stopped) return Promise.resolve(false)
    if (check()) return Promise.resolve(true)
    return new Promise(resolve => {
      const waiter: Waiter = { check, resolve, timer: setTimeout(() => {
        const set = waiters.get(id)
        set?.delete(waiter)
        if (!set?.size) waiters.delete(id)
        resolve(false)
      }, timeout) }
      const set = waiters.get(id) ?? new Set(); set.add(waiter); waiters.set(id, set)
    })
  }
  return {
    read,
    async capturePane(s: RegisteredSession, capture: (id: string, historyLines?: number) => Promise<string | null>,
      historyLines?: number): Promise<string | null> {
      const view = viewFor(s), revision = view.revision, version = deps.resolve(s.agentId)!.cliVersion
      const current = () => valid(view) && view.revision === revision && deps.resolve(view.agentId)?.cliVersion === version
      const text = await capture(s.agentId, historyLines)
      if (!text || !current()) return null
      try {
        // Authority can also change while this observation waits behind another worker request.
        await read(s, { kind: 'pane', text }, current)
        return text
      } catch (error) {
        if (error instanceof EngineReadError && error.code === 'ENGINE_STALE_REPLY') return null
        throw error
      }
    },
    stage,
    async prepare(s: RegisteredSession, records: readonly RuntimeRecord[]): Promise<() => boolean> {
      const pending = stage(s, false)
      await pending.ingest(records)
      return () => pending.commit()
    },
    selectedModel(s: RegisteredSession): string | null {
      return s.sessionId && binding(s) === binding(deps.resolve(s.agentId)) ? byId(s.agentId)?.selected ?? null : null
    },
    /** What clients are told [s] runs: what was read of it, else what its row kept until it is. Only to show: a change is
     *  made against what was read (`selectedModel`). */
    shownModel(s: RegisteredSession): Shown {
      return shown(s, s.sessionId && binding(s) === binding(deps.resolve(s.agentId)) ? byId(s.agentId) : undefined)
    },
    getState(id: string): RuntimeState { return { ...(byId(id)?.state ?? blankRuntimeState()) } },
    async withoutChangeEvents<T>(run: () => Promise<T>): Promise<T> { suppressed++; try { return await run() } finally { suppressed-- } },
    beginControl(s: RegisteredSession, target: RuntimeProfile): boolean {
      const view = viewFor(s)
      if (!s.sessionId || view.control || !valid(view)) return false
      const current = parseRuntimeProfile(view.selected)
      view.control = { target: { ...target }, before: view.selected,
        modelConfirmed: current?.model === target.model, effortConfirmed: current?.effort === target.effort }
      view.revision++
      return true
    },
    cancelControl(id: string): void {
      const view = byId(id)
      if (!view) return
      const previous = view.control
      view.control = undefined; view.revision++; wake(view.sessionId)
      if (previous) notify(view)
    },
    finishControl(s: RegisteredSession): void {
      const view = byId(s.agentId)
      if (!view || view.identity !== binding(s)) return
      view.control = undefined; view.revision++; wake(view.sessionId); notify(view)
    },
    confirmEffort(id: string, effort: string): void {
      const view = byId(id)
      if (!view?.sessionId || !RUNTIME_EFFORTS.has(effort)) return
      // Confirmation comes from core's checked control driver, never an arbitrary transcript field.
      // A confirmed effort is the session's, never the settings' (#1966 delta review).
      const { settingsEffort: _, ...state } = view.state
      view.state = { ...state, effort, observedAt: Date.now() }
      const selection = parseRuntimeProfile(view.selected)
      const s = deps.resolve(view.agentId)!
      if (selection) view.selected = encodeRuntimeProfile({ sessionId: s.agentId, engine: s.engine, model: selection.model, effort })
      view.names = namesOf({ modelId: view.names.modelId })
      if (view.control) view.control.effortConfirmed = view.control.target.effort === effort
      keep(view)
      view.revision++; wake(view.sessionId)
    },
    confirmControlProfile(target: RuntimeProfile): void {
      const view = byId(target.sessionId)
      if (!view) return
      const { settingsEffort: _, modelId: __, ...state } = view.state
      view.names = {}
      view.state = { ...state, model: target.model, effort: target.effort, observedAt: Date.now() }
      view.selected = encodeRuntimeProfile({ ...target, sessionId: view.agentId })
      if (view.control?.target.id === target.id) { view.control.modelConfirmed = true; view.control.effortConfirmed = true }
      keep(view)
      view.revision++; wake(view.sessionId)
    },
    waitForModel(id: string, timeout: number): Promise<boolean> { return waitFor(id, () => byId(id)?.control?.modelConfirmed === true, timeout) },
    waitForProfile(id: string, timeout: number): Promise<boolean> { return waitFor(id, () => {
      const control = byId(id)?.control; return control?.modelConfirmed === true && control.effortConfirmed === true
    }, timeout) },
    forget,
    stop(): void {
      stopped = true
      for (const id of views.keys()) forget(id)
      for (const set of waiters.values()) for (const waiter of set) { clearTimeout(waiter.timer); waiter.resolve(false) }
      waiters.clear()
    },
  }
}

export type RuntimeSessions = ReturnType<typeof createRuntimeSessions>
