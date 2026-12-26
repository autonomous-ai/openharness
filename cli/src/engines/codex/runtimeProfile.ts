/** Codex runtime metadata and model policy. Model catalogs stay scoped to the bound engine home. */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { sessionCodexHome } from '../../lib/engineHomes.js'
import { CODEX_EFFORTS } from './launch.js'
import { parseCodexCatalog, type CodexCatalogModel } from './modelPicker.js'
import type { EngineRuntime, RuntimeContext, RuntimeModelOption, RuntimeRecord, RuntimeSession, RuntimeState } from '../facets/runtime.js'
import { addOption, currentPaneUi, encodeRuntimeProfile, isKnownEffort, isModelId, parseVersion, record, runtimeModelLabel, text, versionAtLeast } from '../kit/runtime.js'
import { stripAnsi } from '../kit/pane.js'

const CODEX_CONTROL_MIN_VERSION: [number, number, number] = [0, 144, 0]

interface CodexCacheModel {
  slug?: unknown
  display_name?: unknown
  description?: unknown
  visibility?: unknown
  supported_reasoning_levels?: Array<{ effort?: unknown }>
}

interface CodexCache {
  models?: CodexCacheModel[]
}

/** Max and Ultra follow the catalog; the historical slug rule is only the missing-catalog fallback. */
export function codexEffortAllowed(model: string, effort: string, listed: readonly string[] | null = null): boolean {
  if (!CODEX_EFFORTS.has(effort)) return false
  if (effort !== 'max' && effort !== 'ultra') return true
  if (listed) return listed.includes(effort)
  return /^gpt-5\.6(?:-|$)/i.test(model) || model.toLowerCase() === 'codex-auto-review'
}

function decode(raw: Record<string, unknown>): RuntimeRecord | null {
  const payload = record(raw.payload)
  const cliVersion = raw.type === 'session_meta' ? text(payload?.cli_version) : ''
  let source: Record<string, unknown> | null = null
  if (raw.type === 'event_msg' && payload?.type === 'thread_settings_applied') source = record(payload.thread_settings)
  else if (raw.type === 'turn_context') source = payload
  const version = parseVersion(cliVersion) ? cliVersion : null
  if (!source && !version) return null
  // A turn's context is the whole of what it runs: one naming a model and no effort runs that model at its own default, which
  // Codex writes as `reasoning_effort: null` (0.164 and 0.165, 2026-10-30). Read as auto, as the screen's "default" is, so
  // the agent's model is known from its first turn: without an effort it was never reported, and its turns were
  // recorded with no model (Scholes, 2026-10-30). A settings change names only what it changed, so it keeps the effort.
  const effort = text(source?.reasoning_effort) || text(source?.effort)
  const ownDefault = raw.type === 'turn_context' && !!text(source?.model) && !effort
  return { version, source: !!source, model: text(source?.model),
    effort: ownDefault ? 'auto' : effort, mode: text(record(source?.collaboration_mode)?.mode) }
}

function reduce({ session, state, control }: RuntimeContext, evidence: RuntimeRecord): void {
  const version = text(evidence.version)
  if (parseVersion(version)) { session.cliVersion = version; state.cliVersion = version }
  if (evidence.source !== true) return
  const model = text(evidence.model)
  const effort = text(evidence.effort)
  const mode = text(evidence.mode)
  if (model) state.model = model
  if (CODEX_EFFORTS.has(effort.toLowerCase())) state.effort = effort.toLowerCase()
  if (mode === 'plan' || mode === 'default') state.mode = mode
  if (model || effort || mode) state.observedAt = Date.now()
  if (control && state.model === control.target.model) {
    control.modelConfirmed = true
    if (control.target.effort === 'auto' || state.effort === control.target.effort) control.effortConfirmed = true
  }
}

function transcript(context: RuntimeContext, raw: Record<string, unknown>): void {
  const evidence = decode(raw)
  if (evidence) reduce(context, evidence)
}

function pane({ state }: RuntimeContext, paneText: string): void {
  paneText = stripAnsi(paneText)
  const currentUi = currentPaneUi(paneText)
  const matches = [...paneText.matchAll(/\b(gpt-[a-z0-9][a-z0-9._-]*)\s+(low|medium|high|xhigh|max|ultra|persistent|default)\s*[·│]/gi)]
  const latest = matches[matches.length - 1]
  if (latest) {
    state.model = latest[1].toLowerCase()
    state.effort = latest[2].toLowerCase() === 'default' ? 'auto' : latest[2].toLowerCase()
    state.observedAt = Date.now()
  }
  if (/\bplan mode\b/i.test(currentUi)) state.mode = 'plan'
  else if (/\b(?:default|work) mode\b/i.test(currentUi)) state.mode = 'default'
}

async function readCodexCache(session: RuntimeSession): Promise<CodexCache> {
  try {
    const cache: unknown = JSON.parse(await readFile(join(sessionCodexHome(session), 'models_cache.json'), 'utf8'))
    return record(cache) ?? {}
  } catch {
    return {}
  }
}

export async function codexCatalog(session: RuntimeSession): Promise<CodexCatalogModel[]> {
  return parseCodexCatalog(await readCodexCache(session))
}

const MAX_CATALOGS = 32
const MAX_CATALOG_BYTES = 8 * 1024 * 1024
/** How long an answer waits for a home's catalog, below what its worker gives all the names. */
const CATALOG_WAIT_MS = 200
interface CatalogRead { done: Promise<void>; late: boolean }
/** The read under way for a home, one at a time: on a drive that is away each more would hold one more thread. */
const reading = new Map<string, CatalogRead>()
const defaults = new Map<string, { stamp: string; efforts: Map<string, string> }>()

/** The level Codex runs [model] at when none was chosen, as its catalog last said; null when it says none. Asked with
 * every record of a session at its default. A read that is late is waited for once: until it ends, the last levels stand. */
async function defaultEffort(session: RuntimeSession, model: string): Promise<string | null> {
  const home = sessionCodexHome(session)
  const read = reading.get(home) ?? { done: readDefaults(session, home).finally(() => { reading.delete(home) }), late: false }
  if (!read.late) {
    reading.set(home, read)
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([read.done, new Promise<void>(resolve => { timer = setTimeout(() => { read.late = true; resolve() }, CATALOG_WAIT_MS) })])
    clearTimeout(timer)
  }
  const effort = defaults.get(home)?.efforts.get(model)
  // The catalog's reader gives `none` for a model without a level.
  return effort !== 'none' && isKnownEffort(effort) ? effort : null
}

/** Keeps [home]'s levels. The catalog, hundreds of KB, is parsed again only once its file changed. */
async function readDefaults(session: RuntimeSession, home: string): Promise<void> {
  const file = await stat(join(home, 'models_cache.json')).catch(() => null)
  if (!file?.isFile() || file.size > MAX_CATALOG_BYTES) { defaults.delete(home); return }
  const stamp = `${file.mtimeMs}:${file.size}`
  if (defaults.get(home)?.stamp === stamp) return
  const efforts = new Map((await codexCatalog(session)).map(entry => [entry.slug, entry.defaultEffort]))
  defaults.delete(home)
  if (defaults.size >= MAX_CATALOGS) defaults.delete(defaults.keys().next().value!)
  defaults.set(home, { stamp, efforts })
}

async function models(session: RuntimeSession, state: RuntimeState | undefined): Promise<RuntimeModelOption[]> {
  const output: RuntimeModelOption[] = []
  const seen = new Set<string>()
  const cache = await readCodexCache(session)
  const catalog = parseCodexCatalog(cache)
  for (const item of Array.isArray(cache.models) ? cache.models : []) {
    const model = text(item.slug)
    if (!model || item.visibility === 'hide') continue
    const label = text(item.display_name) || runtimeModelLabel(model)
    // Codex's own line under the model in its picker ("Fast and affordable agentic coding model."), cut to what a row shows.
    const description = text(item.description).slice(0, 256) || undefined
    addOption(output, seen, session, model, 'auto', label, description)
    const listed = catalog.find((entry) => entry.slug === model)?.efforts ?? []
    for (const effort of listed) {
      if (effort !== 'auto' && codexEffortAllowed(model, effort, listed)) addOption(output, seen, session, model, effort, label, description)
    }
  }
  if (state?.model) {
    addOption(output, seen, session, state.model, 'auto')
    const listed = catalog.find((entry) => entry.slug === state.model)?.efforts ?? null
    if (state.effort && codexEffortAllowed(state.model, state.effort, listed)) {
      addOption(output, seen, session, state.model, state.effort)
    }
  }
  return output
}

export const runtime: EngineRuntime = {
  decode, reduce, transcript, pane, models, catalog: codexCatalog, effortAllowed: codexEffortAllowed,
  supportsControl: session => versionAtLeast(session.cliVersion, CODEX_CONTROL_MIN_VERSION),
  selectedModel(session, state) {
    return state.model && state.effort ? encodeRuntimeProfile({ sessionId: session.agentId, engine: session.engine, model: state.model, effort: state.effort }) : null
  },
  async names(session, state) {
    const effort = state.model && state.effort === 'auto' ? await defaultEffort(session, state.model) : null
    return { ...(isModelId(state.model) ? { modelId: state.model } : {}), ...(effort ? { modelEffort: effort } : {}) }
  },
}
