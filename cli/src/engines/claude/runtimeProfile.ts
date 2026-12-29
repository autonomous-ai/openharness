/** Claude Code runtime metadata and model policy, extracted without changing its observations. */
import { join } from 'node:path'
import { sessionClaudeHome } from '../../lib/engineHomes.js'
import { checkFolder, checkFolderAgain, type FolderAnswer } from '../../lib/folderCheck.js'
import type { EngineRuntime, RuntimeContext, RuntimeModelOption, RuntimeRecord, RuntimeSession, RuntimeState } from '../facets/runtime.js'
import { CLAUDE_EFFORTS } from './launch.js'
import { listClaudeModels, type ClaudeListedModel } from './lists.js'
import { addOption, currentPaneUi, encodeRuntimeProfile, flattenContent, isModelId, parseVersion, readJson, record, showEffort, text, versionAtLeast } from '../kit/runtime.js'
import { stripAnsi } from '../kit/pane.js'

const BASIC_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const CLAUDE_ALIASES = ['default', 'opus', 'fable', 'sonnet', 'haiku'] as const
export const CLAUDE_ULTRACODE_MIN_VERSION: [number, number, number] = [2, 1, 209]

function confirmsClaudeAutoEffort(content: string): boolean {
  return [
    /\b(?:set|reset)\b.{0,40}\b(?:effort level|effort)\b.{0,40}\b(?:auto|model default)\b/i,
    /\b(?:effort level|effort)\b.{0,40}\b(?:set|reset)\b.{0,40}\b(?:auto|model default)\b/i,
    /\busing\b.{0,40}\bauto\b.{0,40}\beffort\b/i,
  ].some((pattern) => pattern.test(content))
}

/**
 * The model a `/model` reply names, from the words after `Set model to`, as an alias or a model id; null for any other.
 * 2.1.357 quotes it (``Set model to `Sonnet 5.6` and saved as your default for new sessions``, the #6038 kit): only what
 * the backticks hold is its name, and it counts only whole. Older ones bolded it, or left it bare, with words after it.
 */
export function normalizeClaudeDisplay(value: string): string | null {
  const plain = value.replace(/\u001b\[[0-9;]*m/g, '')
  const quoted = /^\s*`([^`\n]*)`/.exec(plain)
  const cleaned = (quoted ? quoted[1] : plain
    .replace(/\s+\(default\).*$/i, '')
    .replace(/\s+and saved.*$/i, '')
    .replace(/\s+for (?:the )?current session.*$/i, ''))
    .trim()
  if (!cleaned) return null
  const alias = /^(default|best|fable|opus|sonnet|haiku)(\[1m\])?$/i.exec(cleaned)
  if (alias) return `${alias[1].toLowerCase()}${alias[2]?.toLowerCase() ?? ''}`
  const family = /^(Fable|Opus|Sonnet|Haiku)\s+(\d+(?:\.\d+)*)(?:\s+\(1M context\))?/i.exec(cleaned)
  if (family && (!quoted || family[0] === cleaned)) return `claude-${family[1].toLowerCase()}-${family[2].replace(/\./g, '-')}${/1M context/i.test(cleaned) ? '[1m]' : ''}`
  if (/^claude-[a-z0-9._:-]+(?:\[1m\])?$/i.test(cleaned)) return cleaned.toLowerCase()
  return null
}

function claudeAliasForModel(model: string): string | null {
  const normalized = model.toLowerCase()
  if ((CLAUDE_ALIASES as readonly string[]).includes(normalized)) return normalized
  return /^claude-(opus|fable|sonnet|haiku)(?:-|$)/.exec(normalized)?.[1] ?? null
}

/** [model] with its version, as people know it: no date, no context size, so a reply and a banner name one model alike.
 * Null for an alias ("opus", "default"), which names no version. */
function versionedId(model: string | null): string | null {
  const id = model?.replace(/\[1m\]$/i, '').replace(/^(claude-.+)[-@]\d{8}$/i, '$1')
  return isModelId(id) && /\d/.test(id) ? id : null
}

/** What a `/model` prints in its own record, never a tool's result or a prompt that quotes the words. */
const isSwitch = (content: unknown): boolean => typeof content === 'string' && content.startsWith('<local-command-stdout>Set model to ')
/** The level it ends on when its list set one too: `… with high effort`. */
const SWITCH_EFFORT = / with `?(low|medium|high|xhigh|max|ultracode)`? effort\s*<\/local-command-stdout>\s*$/

function claudeEfforts(model: string, cliVersion: string | null = null): string[] {
  // `[1m]` marks the 1M-context variant, not a different model — strip it so `claude-opus-5[1m]` gets
  // the same efforts as `claude-opus-5` (otherwise a 1M model looked effort-less and a /model switch
  // reset the observed effort to `auto`). The version match is open-ended (4.7/4.8, then 5+) so a new
  // release like Opus 5 works without a code change.
  const normalized = model.toLowerCase().replace(/\[1m\]$/, '')
  let efforts: string[] = []
  if (/^claude-(?:opus|fable|sonnet)-(?:4-[78]|[5-9]|\d{2,})(?:-|$)/.test(normalized)) efforts = [...BASIC_EFFORTS]
  else if (/^claude-(?:opus|sonnet)-4-6(?:-|$)/.test(normalized)) efforts = ['low', 'medium', 'high', 'max']
  else if (/^(?:fable|opus|sonnet)$/.test(normalized)) efforts = [...BASIC_EFFORTS]
  if (efforts.length > 0 && versionAtLeast(cliVersion, CLAUDE_ULTRACODE_MIN_VERSION)) efforts.push('ultracode')
  return efforts
}

function availableModelMatches(model: string, allowed: string[]): boolean {
  if (model === 'default') return true
  if (allowed.length === 0) return true
  const lower = model.toLowerCase()
  const family = lower.replace(/\[1m\]$/, '')
  const wantsLongContext = lower.endsWith('[1m]')
  return allowed.some((item) => {
    const candidate = item.toLowerCase()
    const sameFamily = candidate.includes(`-${family}-`) || candidate.endsWith(`-${family}`)
    const contextMatches = wantsLongContext === /(?:\[1m\]|1m.context)/i.test(candidate)
    return lower === candidate || lower.startsWith(`${candidate}-`) || lower.startsWith(`${candidate}[`) || (sameFamily && contextMatches)
  })
}

/** [check]: the folder check a person's picker asks with a call (`checkFolderAgain`), an attach's from memory. */
async function claudeSettingsFiles(session: RuntimeSession, check: (path: string) => Promise<FolderAnswer>): Promise<string[]> {
  const root = sessionClaudeHome(session)
  const files = [join(root, 'settings.json')]
  // The project's own only while its folder answers: read at every transcript's attach, on Windows in the core's
  // process, where a read of a share whose computer does not answer holds a pool thread for 43 s (lib/folderCheck.ts).
  // The home's settings stand alone meanwhile.
  if (session.cwd && await check(session.cwd) !== 'not-answering') {
    files.push(join(session.cwd, '.claude', 'settings.json'))
    files.push(join(session.cwd, '.claude', 'settings.local.json'))
  }
  return files
}

async function claudeAvailableModels(session: RuntimeSession): Promise<string[]> {
  const merged: string[] = []
  for (const file of await claudeSettingsFiles(session, checkFolderAgain)) {
    const config = await readJson(file)
    const values = config?.availableModels
    if (!Array.isArray(values)) continue
    for (const value of values) if (typeof value === 'string' && !merged.includes(value)) merged.push(value)
  }
  return merged
}

async function claudeConfiguredEffort(session: RuntimeSession): Promise<string> {
  // A session launched with --effort starts at it: the flag outranks the settings' effortLevel, though Claude Code may still
  // cap it (maxEffortLevel, its organization's), override it (CLAUDE_CODE_EFFORT_LEVEL) or step it down on a model without it. Read as the settings' effortLevel
  // until its first reply recorded its own, an agent of the 2026-11-11 rehearsal, launched at xhigh, was announced to its
  // project as running at high, and Desktop showed high. Only an
  // effort its launch model takes: haiku has none, and a launch flag is never auto (review of #4090).
  const launch = session.launchModel, launched = launch?.effort
  if (launched && (launch.model ? claudeEfforts(launch.model, session.cliVersion) : [...BASIC_EFFORTS]).includes(launched)) return launched
  let configured: string | null = null
  for (const file of await claudeSettingsFiles(session, checkFolder)) {
    const config = await readJson(file)
    const raw = text(config?.effortLevel) || text(config?.effort)
    const normalized = raw.toLowerCase() === 'default' ? 'auto' : raw.toLowerCase()
    if (CLAUDE_EFFORTS.has(normalized)) configured = normalized
  }
  return configured ?? 'auto'
}

function claudeStartupBanner(pane: string): { model: string; effort?: string } | null {
  const lines = pane.split('\n')
  const start = lines.findLastIndex(line => /\bClaude Code v\d+\.\d+/.test(line))
  if (start < 0) return null
  const banner = lines.slice(start, start + 4).join('\n')
  const match = /\b(Fable|Opus|Sonnet|Haiku)\s+(\d+(?:\.\d+)*)(\s+\(1M context\))?(?:\s+with\s+(low|medium|high|xhigh|max|ultracode)\s+effort)?\s*·\s*Claude\s+(?:Max|Pro|Team|Enterprise)\b/i.exec(banner)
  if (!match) return null
  return {
    model: `claude-${match[1].toLowerCase()}-${match[2].replace(/\./g, '-')}${match[3] ? '[1m]' : ''}`,
    ...(match[4] ? { effort: match[4].toLowerCase() } : {}),
  }
}

function decode(raw: Record<string, unknown>): RuntimeRecord | null {
  const cliVersion = text(raw.version)
  const message = record(raw.message)
  const assistantModel = raw.type === 'assistant' ? text(message?.model) : ''
  // Claude uses this marker for local errors such as exhausted quota.
  // It is not a model change; keep the last real observation.
  const model = assistantModel && assistantModel !== '<synthetic>' ? assistantModel : null
  const content = `${flattenContent(message?.content)}\n${flattenContent(raw.content)}`
  const modelMatch = /Set model to\s+(.+?)(?:\n|$)/i.exec(content)
  const setModel = !!modelMatch
  const nextModel = modelMatch ? normalizeClaudeDisplay(modelMatch[1]) : null
  const effortMatch = /Set effort level to\s+(low|medium|high|xhigh|max|ultracode)/i.exec(content)
  // Each reply records the effort it ran with. A session launched with --effort, or adopted, prints no "Set effort
  // level" and its banner names none: without this it read as "opus unknown" (2026-10-28).
  const replyEffort = raw.type === 'assistant' ? text(raw.effort).toLowerCase() : ''
  const switched = [message?.content, raw.content].find(isSwitch) as string | undefined
  const effort = effortMatch?.[1].toLowerCase()
    ?? (switched ? SWITCH_EFFORT.exec(stripAnsi(switched))?.[1] : null)
    ?? (CLAUDE_EFFORTS.has(replyEffort) ? replyEffort : null)
    ?? (confirmsClaudeAutoEffort(content) ? 'auto' : null)
  const version = parseVersion(cliVersion) ? cliVersion : null
  return version || model || setModel || effort ? { version, model, setModel, nextModel, effort, ...(switched ? { switched: true } : {}) } : null
}

function reduce({ session, state, control }: RuntimeContext, evidence: RuntimeRecord): void {
  const version = text(evidence.version)
  if (parseVersion(version)) { session.cliVersion = version; state.cliVersion = version }
  const model = text(evidence.model)
  if (model) {
    state.model = model
    state.modelId = versionedId(model)
    state.observedAt = Date.now()
  }
  if (evidence.setModel === true) {
    // The version goes with the model it belonged to, also when the words name a model this does not know.
    if (evidence.switched === true) state.modelId = versionedId(text(evidence.nextModel))
    const nextModel = control?.target.model ?? (text(evidence.nextModel) || state.model)
    state.model = nextModel
    if (!control && nextModel && state.effort && !claudeEfforts(nextModel, session.cliVersion).includes(state.effort)) {
      showEffort(state, 'auto')
    }
    state.observedAt = Date.now()
    if (control) control.modelConfirmed = true
  }
  const effort = text(evidence.effort)
  // Harness's own switch types /effort after /model, and only that one's answer ends it.
  if (effort && !(control && evidence.switched === true)) {
    showEffort(state, effort)
    if (control) control.effortConfirmed = control.target.effort === 'auto' || state.effort === control.target.effort
  }
}

function transcript(context: RuntimeContext, raw: Record<string, unknown>): void {
  const evidence = decode(raw)
  if (evidence) reduce(context, evidence)
}

function pane({ state }: RuntimeContext, paneText: string): void {
  // A banner stays on the screen after a switch, so it names the version only until the session itself has.
  const drawn = (model: string): void => { if (state.modelId === undefined) state.modelId = versionedId(model) }
  paneText = stripAnsi(paneText)
  const currentUi = currentPaneUi(paneText)
  const banner = !state.model || state.modelId === undefined ? claudeStartupBanner(paneText) : null
  if (banner) drawn(banner.model)
  if (banner && !state.model) {
    state.model = banner.model
    if (banner.effort) showEffort(state, banner.effort)
    state.observedAt = Date.now()
  }
  const header = /(Fable|Opus|Sonnet|Haiku)\s+(\d+(?:\.\d+)*)(\s+\(1M context\))?\s+with\s+(low|medium|high|xhigh|max|ultracode)\s+effort/gi
  const matches = [...paneText.matchAll(header)]
  const latest = matches[matches.length - 1]
  if (latest) {
    state.model = `claude-${latest[1].toLowerCase()}-${latest[2].replace(/\./g, '-')}${latest[3] ? '[1m]' : ''}`
    drawn(state.model)
    showEffort(state, latest[4].toLowerCase())
  }
  const footer = paneText.split('\n').slice(-8).join('\n')
  if (/─+\s*ultracode\s*─+/i.test(footer)) showEffort(state, 'ultracode')
  if (/\bplan mode on\b/i.test(currentUi)) state.mode = 'plan'
  else if (/\b(?:auto|default) mode on\b/i.test(currentUi)) state.mode = 'default'
}

// #4413 made models() wait up to 15 s for Claude Code's answer, but the core waits 5 s for this worker
// (RUNTIME_WAIT_MS): a miss failed models_list and restarted engine-claude, which killed the read with it. The engine's
// reads also queue one at a time (core/engines/runtimeSessions.ts), so the wait must be short. A list that comes is
// cached for 30 min, so only a first ask waits.
const LISTED_WAIT_MS = 1_000

/** Claude Code's list if it comes within [ms], else null; the read runs on past that to fill lists.ts's cache. */
function listedWithin(session: RuntimeSession, ms: number): Promise<ClaudeListedModel[] | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    // Caught here so a read that fails after the answer was sent is not an unhandled rejection, which kills the worker.
    listClaudeModels(session).catch(() => null).then((listed) => {
      clearTimeout(timer)
      resolve(listed)
    })
  })
}

async function models(session: RuntimeSession, state: RuntimeState | undefined): Promise<RuntimeModelOption[]> {
  // Started before the first await, so the second counts from the request's start.
  const listing = listedWithin(session, LISTED_WAIT_MS)
  const output: RuntimeModelOption[] = []
  const seen = new Set<string>()
  const allowed = await claudeAvailableModels(session)
  // Claude Code's own `/model` list, names and lines included; the aliases below when it could not be asked or has not
  // listed within the second.
  const listed = await listing
  for (const entry of listed ?? []) {
    if (!availableModelMatches(entry.value, allowed)) continue
    addOption(output, seen, session, entry.value, 'auto', entry.displayName, entry.description)
    const efforts = entry.efforts.length && versionAtLeast(session.cliVersion, CLAUDE_ULTRACODE_MIN_VERSION)
      ? [...entry.efforts, 'ultracode'] : entry.efforts
    for (const effort of efforts) addOption(output, seen, session, entry.value, effort, entry.displayName, entry.description)
  }
  for (const model of listed ? [] : CLAUDE_ALIASES) {
    if (model === 'fable' && !versionAtLeast(session.cliVersion, [2, 1, 170])) continue
    if (!availableModelMatches(model, allowed)) continue
    addOption(output, seen, session, model, 'auto')
    for (const effort of claudeEfforts(model, session.cliVersion)) addOption(output, seen, session, model, effort)
  }
  if (state?.model) {
    const model = claudeAliasForModel(state.model) ?? state.model
    addOption(output, seen, session, model, 'auto')
    for (const effort of claudeEfforts(model, session.cliVersion)) addOption(output, seen, session, model, effort)
    if (state.effort) addOption(output, seen, session, model, state.effort)
  }
  return output
}

export const runtime: EngineRuntime = {
  decode, reduce, transcript, pane, models,
  configuredEffort: claudeConfiguredEffort,
  supportsControl: session => versionAtLeast(session.cliVersion, [2, 1, 153]),
  selectedModel(session, state) {
    if (!state.model) return null
    const model = claudeAliasForModel(state.model) ?? state.model
    const effort = state.effort ?? (claudeEfforts(model).length === 0 ? 'auto' : null)
    return effort ? encodeRuntimeProfile({ sessionId: session.agentId, engine: session.engine, model, effort }) : null
  },
  // No effort of its own: a reply records the level it ran at, and `selectedModel` then says it.
  names(_session, state) {
    // Never a version beside another model: a relaunch's banner can name one before its first reply does.
    const family = (model: string) => claudeAliasForModel(model) ?? versionedId(model)
    return state.model && state.modelId && family(state.model) === family(state.modelId) ? { modelId: state.modelId } : {}
  },
}
