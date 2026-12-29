/** Shared runtime value and formatting mechanics; no engine registry or profile manager. */
import { readFile } from 'node:fs/promises'
import { settingsText } from '../../lib/settingsText.js'
import type { ChosenEffort, EngineRuntime, ProfileEvidence, RuntimeControl, RuntimeField, RuntimeModelOption, RuntimeProfile, RuntimeSession, RuntimeState } from '../facets/runtime.js'

/**
 * One record's profile evidence (facets/runtime.ts `ProfileEvidence`), applied as the engine's own reader applied the
 * record when it ran in the core: the model and effort it names, the version, an effort shown until one is known, a
 * switch it confirms, and a configuration read again when the model changed.
 */
export function applyProfileEvidence(context: { session: { cliVersion: string | null }; state: RuntimeState; control?: RuntimeControl;
  refreshConfig(): void }, evidence: ProfileEvidence): void {
  const { session, state, control } = context
  if (evidence.cliVersion) { session.cliVersion = evidence.cliVersion; state.cliVersion = evidence.cliVersion }
  if (evidence.model) {
    const before = state.model
    state.model = evidence.model
    if (evidence.effortUnset) state.effort ??= evidence.effortUnset
    state.observedAt = Date.now()
    if (evidence.confirms && control?.target.model === evidence.model) control.modelConfirmed = true
    if (evidence.refresh && state.model !== before) context.refreshConfig()
  }
  if (evidence.effort) {
    state.effort = evidence.effort
    state.observedAt = Date.now()
    if (evidence.confirms && control?.target.effort === evidence.effort) control.effortConfirmed = true
  }
}

export const blankRuntimeState = (): RuntimeState => ({ model: null, effort: null, mode: 'unknown', cliVersion: null, observedAt: null })

/** Wire vocabulary only. Eligibility for a particular model belongs to its engine. */
export const RUNTIME_EFFORTS: ReadonlySet<string> = new Set([
  'auto', 'none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent', 'ultracode',
])

/** A model id a client may be shown: one plain word of bounded length. It comes from an engine's own record or screen. */
export const isModelId = (value: unknown): value is string => typeof value === 'string' && /^[!-~]{1,256}$/.test(value)

/** An effort that is a level, not the engine's choice of one. */
export const isKnownEffort = (value: unknown): value is string =>
  typeof value === 'string' && value !== 'auto' && RUNTIME_EFFORTS.has(value)

/** A level chosen while a turn ran at another, as a row and a worker's state keep it. */
export const isChosenEffort = (value: unknown): value is ChosenEffort => {
  const chosen = record(value)
  return !!chosen && Object.keys(chosen).length === 2 && Number.isSafeInteger(chosen.at)
    && (chosen.over === null || RUNTIME_EFFORTS.has(chosen.over as string))
}

export function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** Puts [configured], the launch flag's or the settings' default, where the session has shown no effort: none yet, or the one
 * an earlier read put there, which follows the settings (moved homes, the project override last). Read after the
 * transcript on attach, it replaced the effort a reply recorded, so an adopted agent or a restarted daemon reported it
 * wrong (#1966 review). */
export function fillConfiguredEffort(state: RuntimeState, configured: string): void {
  if (state.effort !== null && state.effort !== state.settingsEffort) return
  state.effort = configured
  state.settingsEffort = configured
  state.observedAt = Date.now()
}

/** Records [effort] as one the session showed (a reply, the screen): the settings never replace it, even when it
 * equals what they filled. Kept as theirs, settings that filled high, then a reply showing high, then settings
 * changed to medium made the row say medium while the session ran high (#1966 delta review). */
export function showEffort(state: RuntimeState, effort: string): void {
  state.effort = effort
  delete state.settingsEffort
  state.observedAt = Date.now()
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function parseVersion(value: string | null): [number, number, number] | null {
  const match = /(?:^|\D)(\d+)\.(\d+)\.(\d+)(?:\D|$)/.exec(value ?? '')
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

export function versionAtLeast(value: string | null, wanted: [number, number, number]): boolean {
  const parsed = parseVersion(value)
  if (!parsed) return false
  for (let i = 0; i < wanted.length; i++) {
    if (parsed[i] !== wanted[i]) return parsed[i] > wanted[i]
  }
  return true
}

export function encodeRuntimeProfile(profile: Omit<RuntimeProfile, 'id'>): string {
  return `runtime-v1:${encodeURIComponent(profile.sessionId)}:${profile.engine}:${encodeURIComponent(profile.model)}@${profile.effort}`
}

/** Whether [id] is one `encodeRuntimeProfile` made for [agentId] on [engine]: bounded, and nothing beside it. */
export function isProfileOf(id: unknown, agentId: string, engine: string): id is string {
  const prefix = `runtime-v1:${encodeURIComponent(agentId)}:${engine}:`
  if (typeof id !== 'string' || id.length > 32_768 || !id.startsWith(prefix)) return false
  const split = id.lastIndexOf('@'), effort = id.slice(split + 1)
  if (split <= prefix.length || !/^[a-z0-9_-]+$/.test(effort)) return false
  try {
    const model = decodeURIComponent(id.slice(prefix.length, split))
    return id === encodeRuntimeProfile({ sessionId: agentId, engine: engine as RuntimeProfile['engine'], model, effort })
  } catch { return false }
}

export function runtimeModelLabel(model: string): string {
  const alias = /^(default|best|fable|opus|sonnet|haiku)(\[1m\])?$/i.exec(model)
  if (alias) return `${titlePart(alias[1].toLowerCase())}${alias[2] ?? ''}`
  return model.split(/[-_]/).filter(Boolean).map(titlePart).join(' ')
}

export function titlePart(value: string): string {
  if (/^gpt$/i.test(value)) return 'GPT'
  if (/^xhigh$/i.test(value)) return 'XHigh'
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export function effortLabel(effort: string): string {
  return effort === 'xhigh' ? 'XHigh' : titlePart(effort)
}

export function currentPaneUi(paneText: string): string {
  const lines = paneText.split('\n')
  const promptIndex = lines.findLastIndex((line) => {
    const marker = line.search(/[›❯→]/u)
    return marker >= 0 && !/^\s*\d+\.\s/.test(line.slice(marker + 1))
  })
  return (promptIndex >= 0 ? lines.slice(promptIndex) : lines).join('\n')
}

export async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try { return record(JSON.parse(settingsText(await readFile(file)))) } catch { return null }
}

export function addOption(
  output: RuntimeModelOption[],
  seen: Set<string>,
  session: RuntimeSession,
  model: string,
  effort: string,
  modelLabel = runtimeModelLabel(model),
  description?: string,
): void {
  // The id inside a `runtime-v1:` string is what the web/device echoes back on a pick, so it is the
  // AGENT id — the public one — not the engine session that happens to be bound right now.
  const id = encodeRuntimeProfile({ sessionId: session.agentId, engine: session.engine, model, effort })
  if (seen.has(id)) return
  seen.add(id)
  output.push({ id, displayName: `${modelLabel} / ${effortLabel(effort)}`, ...(description ? { description } : {}) })
}

/** Use the engine's actual reducer on an isolated value. No live session or control is mutated. */
export function transcriptFields(adapter: EngineRuntime | undefined, session: RuntimeSession, line: string): RuntimeField[] {
  if (!adapter) return []
  let raw: Record<string, unknown> | null
  try { raw = record(JSON.parse(line)) } catch { return [] }
  if (!raw) return []
  const state = blankRuntimeState()
  adapter.transcript({ session: { ...session }, state }, raw)
  const fields: RuntimeField[] = []
  if (state.model !== null) fields.push('model')
  if (state.effort !== null) fields.push('effort')
  if (state.mode !== 'unknown') fields.push('mode')
  return fields
}
