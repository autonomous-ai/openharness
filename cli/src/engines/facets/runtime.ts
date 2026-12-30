import type { AgentEngine } from '../types.js'
import type { RegisteredSession } from '../../lib/registry.js'

export interface RuntimeProfile {
  id: string
  sessionId: string
  engine: AgentEngine
  model: string
  effort: string
}

/** One model-and-effort choice. [description] is the engine's own line under the model ("For complex work and everyday
 * tasks"), where the engine gives one. */
export interface RuntimeModelOption { id: string; displayName: string; description?: string }

export interface RuntimeState {
  model: string | null
  effort: string | null
  mode: 'default' | 'plan' | 'unknown'
  cliVersion: string | null
  observedAt: number | null
  /** The effort a configuration read last filled in, the launch flag's or the settings'. While [effort] is still that one,
   * the session has shown none of its own, and a later read may change it; an effort the session showed is never replaced. */
  settingsEffort?: string
  /** The model id the session last named with its version; null once it switched to one it has not named. Absent, nothing
   * named one yet, and [model] may be only what its row remembered. Kept by an engine whose [model] can be an alias (Claude Code). */
  modelId?: string | null
  /** The levels the running turn's replies ran at, its own first: a skill the model calls can have another. */
  ran?: string[]
  /** [effort] was chosen at [at] (ms) in a turn, whose replies go on at [over] (null until one says it) and are not the
   *  session's level. [over] is [effort] itself from the next turn on. It stays until a record or a later turn names another. */
  chosen?: ChosenEffort
  /** A mode over the level, which a reply does not name (Claude Code's ultracode); false once it ended, absent while unsaid. */
  ultra?: boolean
  /** The turn runs at a level of its own (an ultrathink's, a typed skill's): its replies say nothing of the session's. */
  aside?: boolean
  /** When the session itself last named a level (ms), which an older word from outside never replaces. */
  named?: number
  /** When the latest reply read was given (ms). A Stop ends its turn, so one older than this is of an earlier turn. */
  repliedAt?: number
}
export interface ChosenEffort { at: number; over: string | null }
/** Who said a level that no record has: the engine's screen, or its Stop hook. */
export type LevelSource = 'screen' | 'stop'

/** What a client may show beside `selectedModel` (#6271), each absent while nothing is known: the model with its version,
 * and the level the session runs at where `selectedModel` says auto. Never a guess. */
export interface RuntimeNames { modelId?: string; modelEffort?: string }

export type RuntimeField = 'model' | 'effort' | 'mode'
export type RuntimeSession = Pick<RegisteredSession, 'agentId' | 'sessionId' | 'engine' | 'model'
  | 'cliVersion' | 'cwd' | 'transcriptPath' | 'codexHome' | 'launchModel'>

/** The transaction belongs to core. An engine interprets evidence against a supplied snapshot. */
export interface RuntimeControl {
  target: RuntimeProfile
  before: string | null
  modelConfirmed: boolean
  effortConfirmed: boolean
}

/** Plain values only: a worker can reduce a copy, and core can fence the result before committing. */
export interface RuntimeContext {
  session: RuntimeSession
  state: RuntimeState
  control?: RuntimeControl
}

/** Engine-private evidence. Core transports it but never interprets its keys. */
export type RuntimeRecord = Record<string, string | boolean | null>

/**
 * What one transcript record of another engine says of its session's profile, as that engine's reader reads it in their
 * worker (engines/others/streams.ts): plain values the core applies to the state it keeps (kit/runtime.ts
 * `applyProfileEvidence`), so no record of theirs is parsed in the core.
 */
export interface ProfileEvidence {
  cliVersion?: string
  model?: string
  effort?: string
  /** An effort to show while the session has shown none: Cursor names its effort only in its pane. */
  effortUnset?: string
  /** What this names confirms a switch in flight to it: Pi's and omp's records name what they switched to. */
  confirms?: true
  /** A model that changed reads the configuration again: Command Code keeps an effort per model. */
  refresh?: true
  /** The folder the engine's own tools run in (OpenClaw's session header), null when its header names none. */
  workspace?: string | null
}

export interface RuntimeCatalogModel {
  slug: string
  displayName: string
  listed: boolean
  defaultEffort: string
  efforts: string[]
}

export interface EngineRuntime {
  decode(record: Record<string, unknown>): RuntimeRecord | null
  reduce(context: RuntimeContext, record: RuntimeRecord): void
  transcript(context: RuntimeContext, record: Record<string, unknown>): void
  pane(context: RuntimeContext, text: string): void
  /** The level the session's next turn runs at, said at [at] (ms) where no record says it. */
  level?(context: RuntimeContext, effort: string, at: number, by: LevelSource): void
  /** The effort a session starts with: its launch flag's, else its engine's settings'. A default, which fills an effort the
   * session has not shown and never replaces one it has (a reply's, a pane's), as `fillConfiguredEffort` applies it. */
  configuredEffort?(session: RuntimeSession): Promise<string>
  selectedModel(session: RuntimeSession, state: RuntimeState): string | null
  names?(session: RuntimeSession, state: RuntimeState): RuntimeNames | Promise<RuntimeNames>
  models(session: RuntimeSession, state: RuntimeState | undefined): Promise<RuntimeModelOption[]>
  supportsControl(session: RuntimeSession): boolean
  catalog?(session: RuntimeSession): Promise<RuntimeCatalogModel[]>
  effortAllowed?(model: string, effort: string, listed: readonly string[] | null): boolean
}

export type RuntimeFor = (engine: string) => EngineRuntime | undefined
