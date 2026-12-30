/** Public profile ids and effort vocabulary, independent of engine implementations. */
import type { AgentEngine } from '../engines/types.js'
import type { ChosenEffort, RuntimeProfile } from '../engines/facets/runtime.js'
import { encodeRuntimeProfile, isChosenEffort, isKnownEffort, isModelId, isProfileOf, RUNTIME_EFFORTS } from '../engines/kit/runtime.js'
import type { RegisteredSession } from './registry.js'

const PROFILE_RE = /^runtime-v1:([^:]+):(claude|codex|cursor|commandcode|pi|devin|opencode|hermes|muse|amp|kilo|grok|agy|copilot|openclaw):([^@]+)@([a-z0-9_-]+)$/i

function decode(value: string): string | null {
  try {
    const out = decodeURIComponent(value)
    return out ? out : null
  } catch {
    return null
  }
}

export function parseRuntimeProfile(value: unknown): RuntimeProfile | null {
  if (typeof value !== 'string') return null
  const match = PROFILE_RE.exec(value)
  if (!match) return null
  const sessionId = decode(match[1])
  const model = decode(match[3])
  const effort = match[4].toLowerCase()
  if (!sessionId || !model || !RUNTIME_EFFORTS.has(effort)) return null
  return {
    id: value,
    sessionId,
    engine: match[2].toLowerCase() as AgentEngine,
    model,
    effort,
  }
}

/** What an agent was last shown running, as its frame names it (lib/agentFrame.ts), kept on its row (#6412): after a
 *  restart of its engine, of Harness or of the computer, its header, the phone and the dial say this until its
 *  conversation is read again. */
export interface ShownModel {
  selectedModel: string
  modelId?: string
  modelEffort?: string
  /** Its level was chosen in a turn, and no reply of a later one ran at another: this row alone says it (facets/runtime.ts). */
  chosen?: ChosenEffort
  /** Whether its level is a mode over the one its replies name, which what is read of its conversation may not say. */
  ultra?: boolean
}

/** [raw] as a row of [agentId] on [engine] keeps it; undefined for anything else, so a hand-edited row shows nothing made up. */
export function storedShownModel(raw: unknown, agentId: string, engine: string): ShownModel | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { selectedModel, modelId, modelEffort, chosen, ultra } = raw as Record<string, unknown>
  const profile = isProfileOf(selectedModel, agentId, engine) ? parseRuntimeProfile(selectedModel) : null
  if (!profile || (modelId !== undefined && !isModelId(modelId))
    || (modelEffort !== undefined && !isKnownEffort(modelEffort)) || (chosen !== undefined && !isChosenEffort(chosen))
    || (ultra !== undefined && typeof ultra !== 'boolean')) return undefined
  return { selectedModel: profile.id, ...(modelId ? { modelId } : {}), ...(modelEffort ? { modelEffort } : {}),
    ...(chosen ? { chosen } : {}), ...(ultra === undefined ? {} : { ultra }) }
}

/** What [session] shows while nothing has read it. Not on a grid, whose model is not the agent's own. */
export const keptModel = (session: RegisteredSession | undefined): ShownModel | undefined =>
  session && onOwnLogin(session) ? session.shownModel : undefined

/** [shown] on the row of another agent, which goes on from there. */
export const shownFor = (agentId: string, shown: ShownModel): ShownModel =>
  ({ ...shown, selectedModel: encodeRuntimeProfile({ ...parseRuntimeProfile(shown.selectedModel)!, sessionId: agentId }) })

/** Its level, for a restart, where the row alone has it. */
export function keptLevel(session: RegisteredSession): { kept?: { effort: string; at: number } } {
  const { chosen, selectedModel } = keptModel(session) ?? {}
  // One later than now is a clock's set back since, or a hand's: it would win over every record.
  return chosen && chosen.at <= Date.now() ? { kept: { effort: parseRuntimeProfile(selectedModel)!.effort, at: chosen.at } } : {}
}

export const onOwnLogin = (session: Pick<RegisteredSession, 'grid' | 'gridLaunch' | 'gateway'>): boolean =>
  !session.grid && !session.gridLaunch && !session.gateway
