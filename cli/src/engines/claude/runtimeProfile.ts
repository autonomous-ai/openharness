/** Claude Code runtime metadata and model policy, extracted without changing its observations. */
import { join } from 'node:path'
import { sessionClaudeHome } from '../../lib/engineHomes.js'
import { checkFolder, checkFolderAgain, type FolderAnswer } from '../../lib/folderCheck.js'
import type { EngineRuntime, LevelSource, RuntimeContext, RuntimeModelOption, RuntimeRecord, RuntimeSession, RuntimeState } from '../facets/runtime.js'
import { CLAUDE_EFFORTS } from './launch.js'
import { listClaudeModels, type ClaudeListedModel } from './lists.js'
import { addOption, currentPaneUi, encodeRuntimeProfile, isModelId, parseVersion, readJson, record, showEffort, text, versionAtLeast } from '../kit/runtime.js'
import { claudeBox, stripAnsi } from '../kit/pane.js'

const BASIC_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const CLAUDE_ALIASES = ['default', 'opus', 'fable', 'sonnet', 'haiku'] as const
export const CLAUDE_ULTRACODE_MIN_VERSION: [number, number, number] = [2, 1, 209]

function confirmsClaudeAutoEffort(content: string): boolean {
  return [
    /^(?:set|reset)\b.{0,40}\b(?:effort level|effort)\b.{0,40}\b(?:auto|model default)\b/i,
    /^(?:effort level|effort)\b.{0,40}\b(?:set|reset)\b.{0,40}\b(?:auto|model default)\b/i,
    /^using\b.{0,40}\bauto\b.{0,40}\beffort\b/i,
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

const PRINTED = /^<local-command-stdout>([^<]*)<\/local-command-stdout>\s*$/
/** What one of Claude Code's own commands printed, from the record it wrote for it; '' for any other record. A prompt, an
 *  answer, a tool's result and a subagent can hold the same words, and none is a change (#6412): a prompt says where it came
 *  from (`promptSource`, `origin`), and the others are no text of a `user` record of the session's own. */
function printed(raw: Record<string, unknown>): string {
  if (raw.isSidechain === true || raw.promptSource !== undefined || raw.origin !== undefined) return ''
  const content = raw.type === 'user' ? record(raw.message)?.content
    : raw.type === 'system' && raw.subtype === 'local_command' ? raw.content : null
  return typeof content === 'string' ? PRINTED.exec(stripAnsi(content))?.[1].trim() ?? '' : ''
}
const SET_MODEL = /^Set model to\s+(.+?)(?:\n|$)/i
/** The level a `/model` ends on when its list set one too: `… with high effort`. */
const SWITCH_EFFORT = / with `?(low|medium|high|xhigh|max|ultracode)`? effort$/
const SET_EFFORT = /^Set effort level to\s+(low|medium|high|xhigh|max|ultracode)\b/i
/** 2.1.358's words for ultracode, a mode over the level its replies go on naming. */
const ULTRACODE_ON = /^Ultracode on\b/
const ULTRACODE_OFF = /^Ultracode off\. Effort stays (low|medium|high|xhigh|max)\./

/** A prompt a typed skill or prompt command began: `<command-message>lowskill</command-message>\n<command-name>/lowskill…` */
export const SKILL_COMMAND = /^(?:<command-message>[^<\n]*<\/command-message>\n)?<command-name>\//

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
  const words = printed(raw)
  const switched = SET_MODEL.exec(words)
  const setModel = !!switched
  const nextModel = switched ? normalizeClaudeDisplay(switched[1]) : null
  // Each reply records the effort it ran with. A session launched with --effort, or adopted, prints no "Set effort
  // level" and its banner names none: without this it read as "opus unknown" (2026-10-28).
  const replyEffort = raw.type === 'assistant' && raw.isSidechain !== true ? text(raw.effort).toLowerCase() : ''
  const ran = CLAUDE_EFFORTS.has(replyEffort) ? replyEffort : null
  const effort = SET_EFFORT.exec(words)?.[1].toLowerCase()
    ?? (switched ? SWITCH_EFFORT.exec(words)?.[1] : null)
    ?? (ULTRACODE_ON.test(words) ? 'ultracode' : ULTRACODE_OFF.exec(words)?.[1])
    ?? (confirmsClaudeAutoEffort(words) ? 'auto' : null)
  const version = parseVersion(cliVersion) ? cliVersion : null
  const mode = raw.type === 'attachment' ? text(record(raw.attachment)?.type) : ''
  const ultra = mode === 'ultra_effort_enter' ? true : mode === 'ultra_effort_exit' ? false : null
  // A prompt of its own begins a turn, and says where it came from; one typed into a running turn is an attachment.
  const prompt = raw.type === 'user' && raw.isSidechain !== true && (raw.promptSource !== undefined || raw.origin !== undefined)
  const aside = mode === 'ultrathink_effort' || (prompt && SKILL_COMMAND.test(text(message?.content)))
  return version || model || setModel || effort || ran || ultra !== null || prompt || aside
    ? { version, model, setModel, nextModel, effort, ran, ultra, prompt, aside, at: text(raw.timestamp) || null } : null
}

/** [effort] as the person chose it, by the command's record or where only the screen or a Stop says so: the replies of the
 *  turn then running go on at its own level, and never take the header back (#6412). */
function choose(state: RuntimeState, effort: string, chosen?: RuntimeState['chosen']): void {
  showEffort(state, effort)
  state.ultra = effort === 'ultracode'
  if (chosen) state.chosen = chosen
  else delete state.chosen
}

/** Whether a Stop at [at] says that [effort] was chosen in its turn. */
function stopChose(state: RuntimeState, effort: string, at: number): boolean {
  // Heard late, it is older than what the session said since. In ultracode it names the level under it.
  if (at < Math.max(state.named ?? 0, state.chosen?.at ?? 0, state.repliedAt ?? 0) || state.effort === 'ultracode' || effort === state.effort) return false
  // Before a reply of its turn is read, nothing tells the turn's own level from a chosen one; one it replied at is none.
  return !!state.ran && !state.ran.includes(effort) && effort !== state.chosen?.over
}

function level({ state, control }: RuntimeContext, effort: string, at: number, by: LevelSource): void {
  dropAhead(state)
  if (control || (by === 'stop' && !stopChose(state, effort, at))) return
  choose(state, effort, { at, over: state.ran?.[0] ?? null })
}

/** A clock set back since, or a row written by hand: a level chosen later than now would stand over every later one. */
function dropAhead(state: RuntimeState): void {
  if (state.chosen && state.chosen.at > Date.now()) delete state.chosen
}

/** The level a reply ran at. */
function replied(state: RuntimeState, ran: string, at: number): void {
  const { chosen } = state, first = !state.ran
  if (!state.ran?.includes(ran)) state.ran = [...state.ran ?? [], ran]
  if (at <= Date.now()) state.repliedAt = Math.max(state.repliedAt ?? 0, at)
  if (state.ultra) return
  if (chosen) {
    // An older one, read again after a restart; or one of the turn the level was chosen in, whichever level it says.
    if (at <= chosen.at) return
    if (chosen.over !== state.effort) { if (chosen.over === null) state.chosen = { at: chosen.at, over: ran }; return }
    // An ultrathink's or a skill's says nothing of the session's own level, nor does one after a skill the model called, or
    // one whose prompt was not read.
    if (state.aside !== false || !first || ran === state.effort || state.effort === 'ultracode') return
    state.chosen = { at: Math.min(at, Date.now()), over: ran }
  }
  showEffort(state, ran)
}

function reduce({ session, state, control }: RuntimeContext, evidence: RuntimeRecord): void {
  dropAhead(state)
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
    state.modelId = versionedId(text(evidence.nextModel))
    const nextModel = control?.target.model ?? (text(evidence.nextModel) || state.model)
    state.model = nextModel
    if (!control && nextModel && state.effort && !claudeEfforts(nextModel, session.cliVersion).includes(state.effort)) choose(state, 'auto')
    state.observedAt = Date.now()
    if (control) control.modelConfirmed = true
  }
  const at = Date.parse(text(evidence.at)) || Infinity
  const later = !state.chosen || at > state.chosen.at
  if (evidence.prompt === true) {
    delete state.ran
    state.aside = false
    // The turn it was chosen in is over: this one runs at it.
    if (state.chosen && later && state.chosen.over !== state.effort) state.chosen = { at: Math.min(at, Date.now()), over: state.effort }
  }
  if (evidence.aside === true) state.aside = true
  const ran = text(evidence.ran)
  if (ran) replied(state, ran, at)
  const effort = text(evidence.effort)
  if (effort || typeof evidence.ultra === 'boolean') state.named = Math.max(state.named ?? 0, Math.min(at, Date.now()))
  if (evidence.ultra === true && later) choose(state, 'ultracode')
  // The level under it, which its turn's first reply says.
  if (evidence.ultra === false && later) {
    state.ultra = false
    if (state.effort === 'ultracode') delete state.chosen
  }
  // Harness's own switch types /effort after /model, and only that one's answer ends it.
  if (effort && later && !(control && evidence.setModel === true)) {
    choose(state, effort)
    if (control) control.effortConfirmed = control.target.effort === 'auto' || state.effort === control.target.effort
  }
}

function transcript(context: RuntimeContext, raw: Record<string, unknown>): void {
  const evidence = decode(raw)
  if (evidence) reduce(context, evidence)
}

function pane({ state, control }: RuntimeContext, paneText: string): void {
  dropAhead(state)
  // A banner stays on the screen after a switch, and an answer can hold its words: it says what the session starts with,
  // until the session itself has said what it runs (#6412).
  const unnamed = state.modelId === undefined, unsaid = state.effort === null || state.effort === state.settingsEffort
  const drawn = (model: string): void => { if (unnamed) state.modelId = versionedId(model) }
  const rows = paneText.split('\n'), box = claudeBox(rows), edge = box && stripAnsi(rows[box.top]!).trimEnd()
  paneText = stripAnsi(paneText)
  const currentUi = currentPaneUi(paneText)
  const banner = !state.model || unnamed ? claudeStartupBanner(paneText) : null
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
    if (unnamed) {
      state.model = `claude-${latest[1].toLowerCase()}-${latest[2].replace(/\./g, '-')}${latest[3] ? '[1m]' : ''}`
      drawn(state.model)
    }
    if (unsaid) showEffort(state, latest[4].toLowerCase())
  }
  // Its box's own rule, at the edge. Claude Code marks ultracode in the conversation only as it begins and ends, which can be
  // before what Harness read of it: with no word of it read, the rule says it. A session's own name stands there too, and
  // hides it; a bare rule says that ultracode is over.
  if (/^─+ ultracode ─+$/i.test(edge || '')) {
    if (control?.target.effort === 'ultracode' || state.ultra === undefined) choose(state, 'ultracode')
  } else if (state.ultra && state.named === undefined && !state.chosen && edge && /^─+$/.test(edge)) {
    state.ultra = false
    if (state.ran) showEffort(state, state.ran[0]!)
  }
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
  decode, reduce, transcript, pane, level, models,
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
