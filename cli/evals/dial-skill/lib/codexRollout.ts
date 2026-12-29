/**
 * Reads what one Codex run left into the run the grader and the report use. The rollout (the session Codex saves in its
 * home) holds what the model was given, each call and item, the usage and the answer; the stream `codex exec --json` prints
 * holds the thread, a reroute and how the turn ended.
 */
import { fileURLToPath } from 'node:url'
import { PROFILE } from './codexConfig.js'
import { readScripts, type Source } from './codexSource.js'
import { type RunResult, sumUsage, type Turn, type Usage } from './parse.js'
import { CROWD_LISTING_MAX } from './probe.js'

/** What a run's rollout must show. `denied` are the paths its profile denies, `account` the account's home. */
export interface Expected {
  model: string
  effort: string
  version: string
  /** The staged skills' names: Codex 0.180.0 lists a skill by its name and path alone, its description omitted
   *  (omit_skill_descriptions, on by default from 0.176; ext/skills/src/render.rs at rust-v0.180.0). */
  skills: string[]
  /** The dial skill's, of them (Staged.skillName). */
  skillName: string
  agentsMd: string | null
  /** What the hooks give at the start; null for a run with the dial off, given none. */
  line: string | null
  denied: string[]
  account: string
  turn: 1 | 2
}

/** The login's week as a run's rate limits give it: how much of it is used, in percent (past 100 too), and when it begins
 *  again, in seconds since 1970, where Codex says. Nothing else of the account. */
export interface LoginWeek { used_percent: number; resets_at: number | null }

/** The stock tools that write to the person and wait for nothing: how often each did, never a word of it. */
export interface Asked { request_user_input_async: number; send_message_to_user_async: number }

/** One turn of a rollout. What the model was given before it, in an earlier turn too, is read with it. */
export interface RolloutRead {
  thread: string | null
  version: string | null
  model: string | null
  network: 'restricted' | null
  profile: string | null
  /** Each step of the turn had the effort it was asked for. */
  effort: boolean
  dial: 'full' | 'cut' | 'absent'
  /** The staged skills, the dial too, that are not listed as 0.180.0 lists them. */
  cut: number
  /** The length of the staged skills' own listing. */
  chars: number
  /** One is given that was not staged and is none of Codex's own, or is listed again. */
  otherSkill: boolean
  agentsMd: boolean
  /** How often the turn's hooks gave the line. */
  lines: number
  /** A hook gave other words. */
  otherHook: boolean
  /** How many turns the rollout holds. */
  turns: number
  /** What the model was given was shortened. */
  compacted: boolean
  /** The denied path, or the account's home, that the model was given. */
  shown: string | null
  usage: Usage
  transcript: Turn[]
  answer: string
  tool_calls: number
  asked: Asked
  /** What a script ran cannot be told. */
  unsure: boolean
  complete: boolean
  week: LoginWeek | null
}

/** A substitution stops the pass: the run was another's, or not shown to be as safe as it must. */
export type Fault = { class: 'substitution' | 'unlisted'; what: 'network' | 'model' | 'sandbox' | 'effort' | 'version' | 'other turn' | 'compacted'
  | 'dial cut' | 'skill cut' | 'other skill' | 'listing long' | 'no AGENTS.md' | 'AGENTS.md in clean' | 'no line' | 'line twice' | 'other hook text' | 'denied path shown' }

export interface ExecRead {
  thread: string | null
  /** The model the first reroute names, or `other` where it names none. */
  served: string | null
  error: string | null
  limited: boolean
  rejected: boolean
  /** It ended in an error that says only that the network was away. */
  offline: boolean
  /** It ended in an error, and in none of the words of a limit, a rejected login or a network away. */
  unknown: boolean
  completed: boolean
}

export type CodexRun = RunResult & { engine: 'codex'; thread: string | null; codex_version: string | null; served: string | null
  fault: Fault | null; asked: Asked; unsure: boolean; week: LoginWeek | null }

/** Before every other fault, and under no other's name. */
const NETWORK: Fault = { class: 'substitution', what: 'network' }

const REROUTED = /^model rerouted:(?: \S+ -> (\S+) \()?/
// 0.180.0's own texts: protocol/src/error.rs, login/src/auth/manager.rs, and a workspace's spend limit where the server gives
// no words of its own (codex-api/src/api_bridge.rs:261).
const LIMITED = /hit your usage limit|workspace is out of credits|hit your spend cap set|Quota exceeded|has reached its spend limit|with your ChatGPT plan, upgrade to|You['’]ve reached your spend limit/i
const REJECTED = /access token could not be refreshed|sign in again|401 Unauthorized/i
// 0.180.0's own texts: its other ends of routing discovery (cancelled, 401 and the rest) are no lost network.
const OFFLINE = /workspace routing discovery (?:failed|timed out)/
/** A week, in minutes: the window of a login's limits that is the week is told by its length, never by being the first or
 *  the second (protocol/src/protocol.rs RateLimitWindow at rust-v0.180.0). */
const WEEK_MINUTES = 7 * 24 * 60
/** What an async tool answers once the person was shown it. */
const ACCEPTED = '{"accepted":true}'
/** What Codex says of a script that runs no more, and of one that goes on: the model's `wait` for that is told its end. */
const ENDED = /^Script (?:completed|failed|terminated)\n/
const RUNS = /^Script running with cell ID (\S+)\n/
/** How a line of the listing says where its skill lies. */
const FILE = / \(file: ([^()]*)\)$/

type Json = Record<string, unknown>
interface Line { type: string; payload: Json; turn: string | null; at: number }
interface Text { kind: string; text: string }

const object = (value: unknown): Json => typeof value === 'object' && value !== null ? value as Json : {}
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const text = (value: unknown): string | null => typeof value === 'string' ? value : null

/** Each line that holds an object, and whether another did not: a line the run was cut in, or none of Codex's. */
export function objectsIn(jsonl: string): { objects: Json[]; torn: boolean } {
  const objects: Json[] = []
  let torn = false
  for (const line of jsonl.split('\n')) {
    if (line.trim() === '') continue
    try {
      objects.push(object(JSON.parse(line)))
    } catch {
      torn = true
    }
  }
  return { objects, torn }
}

/** Each line with its time, and the turn it is of: its own word for it, or else the turn it stands in. */
function linesIn(objects: Json[]): Line[] {
  let turn: string | null = null
  return objects.map((one) => {
    const payload = object(one.payload)
    if (payload.type === 'task_started') turn = text(payload.turn_id)
    return { type: text(one.type) ?? '', payload, turn: text(payload.turn_id) ?? text(object(payload.internal_chat_message_metadata_passthrough).turn_id) ?? turn,
      at: Date.parse(text(one.timestamp) ?? '') }
  })
}

export function readRollout(jsonl: string, e: Expected): RolloutRead {
  const { objects, torn } = objectsIn(jsonl)
  const lines = linesIn(objects)
  const starts = lines.filter(({ payload }) => payload.type === 'task_started')
  const started = starts[e.turn - 1]
  // A turn that never started has no line.
  const own = started ? lines.filter(({ turn }) => turn !== null && turn === started.turn) : []
  const end = own.find(({ payload }) => payload.type === 'task_complete')
  const meta = object(lines.find(({ type }) => type === 'session_meta')?.payload)
  // A step whose settings changed has its own, and one that is not as it must be is what is said of the turn.
  const steps = own.filter(({ type }) => type === 'turn_context').map(({ payload }) => payload)
  const setting = (of: (step: Json) => unknown, want: string): string | null => {
    const all = steps.map(of)
    const others = all.filter((one) => one !== want)
    return text((others.length > 0 ? others : all)[0])
  }
  const answer = own.find(isAnswer)
  const before = started ? lines.slice(0, answer && lines.indexOf(answer)) : []
  return {
    thread: text(meta.id), version: text(meta.cli_version), model: setting(({ model }) => model, e.model), network: networkOf(lines, e.turn),
    profile: setting(({ active_permission_profile: profile }) => object(profile).id, PROFILE), effort: steps.length > 0 && steps.every(({ effort }) => effort === e.effort),
    ...listing(before, e), ...instructions(before, e),
    lines: e.line === null ? 0 : hooksOf(before.filter(({ turn }) => turn === started?.turn)).reduce((sum, text) => sum + text.split(e.line!).length - 1, 0),
    otherHook: hooksOf([...before, ...own]).some((text) => text !== e.line),
    turns: starts.length, compacted: lines.some(({ type }) => type === 'compacted'),
    shown: shownIn(before, meta, e),
    usage: usageOf(own), ...callsOf(own), answer: text(end?.payload.last_agent_message) ?? '',
    complete: end !== undefined && !torn, week: weekOf(own),
  }
}

/** The week of the turn's last rate limits. Codex records the limits of one family at a time, the default's or another's
 *  (core/src/session/turn.rs and state/session.rs at rust-v0.180.0), so each family's last week is read, and the one used most
 *  is the login's. */
function weekOf(own: Line[]): LoginWeek | null {
  const last = new Map<string, LoginWeek>()
  for (const { payload } of own) {
    if (payload.type !== 'token_count') continue
    const limits = object(payload.rate_limits)
    const week = [limits.primary, limits.secondary].map(object).find(({ window_minutes }) => window_minutes === WEEK_MINUTES)
    if (week === undefined || typeof week.used_percent !== 'number') continue
    last.set(text(limits.limit_id) ?? 'codex', { used_percent: week.used_percent, resets_at: typeof week.resets_at === 'number' ? week.resets_at : null })
  }
  return [...last.values()].reduce<LoginWeek | null>((most, one) => most === null || one.used_percent > most.used_percent ? one : most, null)
}

/** `restricted` only where every turn up to this one shows its settings, and all of them show the network off and the files
 *  restricted: it keeps the person safe, so what cannot be read is as bad as what is on. */
function networkOf(lines: Line[], turn: number): 'restricted' | null {
  const contexts = lines.filter(({ type }) => type === 'turn_context')
  const started = lines.filter(({ payload }) => payload.type === 'task_started').map((line) => line.turn)
  const shown = started.length >= turn && started.every((id) => contexts.some((context) => context.turn === id))
  const off = contexts.every(({ payload }) => {
    const profile = object(payload.permission_profile)
    return profile.network === 'restricted' && object(payload.sandbox_policy).network_access === false
      && object(profile.file_system).type === 'restricted' && object(payload.file_system_sandbox_policy).kind === 'restricted'
  })
  return shown && off ? 'restricted' : null
}

/** The model's own item: what stands before the first of a turn is what it was given. */
function isAnswer({ type, payload }: Line): boolean {
  return type === 'response_item' && !(payload.type === 'additional_tools' || (payload.type === 'message' && payload.role !== 'assistant'))
}

/** A message's texts, each with its kind. */
function textsOf({ type, payload }: Line): Text[] {
  if (type !== 'response_item' || payload.type !== 'message' || payload.role === 'assistant') return []
  const kinds = array(object(payload.internal_chat_message_metadata_passthrough).content_item_kinds)
  return array(payload.content).map((part, i) => ({ kind: text(kinds[i]) ?? '', text: text(object(part).text) ?? '' }))
}

interface Listed { name: string; line: string; own: boolean }

/** The skills of one listing. Where each lies is told by a root of the table before them, or by its whole path. */
function listedIn(text: string): Listed[] {
  const lines = text.split('\n### How to use skills')[0]!.split('\n')
  const roots = new Map(lines.flatMap((line) => [...line.matchAll(/^- `(r\d+)` = `(.*)`$/g)].map(([, name, path]) => [name!, path!] as const)))
  return lines.filter((line) => line.startsWith('- ') && !line.startsWith('- `')).map((all) => {
    const line = all.replace(FILE, '')
    const path = (FILE.exec(all)?.[1] ?? '').replace(/^r\d+(?=\/)/, (name) => roots.get(name) ?? name)
    return { name: line.slice(2).split(': ')[0]!.replace(/:$/, ''), line, own: path.includes('/skills/.system/') }
  })
}

function listing(before: Line[], { skills, skillName }: Expected): Pick<RolloutRead, 'dial' | 'cut' | 'chars' | 'otherSkill'> {
  const texts = before.flatMap(textsOf).filter(({ kind }) => kind.includes('skills'))
  const staged = texts.filter(({ kind }) => kind === 'host_skills.instructions')
  const listed = staged.flatMap(({ text }) => listedIn(text))
  const whole = new Set(listed.map(({ line }) => line))
  const named = (name: string): string[] => listed.filter((one) => one.name === name).map(({ line }) => line)
  // Its name and nothing more, as `- dial: (file: …)` is without where it lies.
  const isWhole = (name: string): boolean => whole.has(`- ${name}:`)
  return {
    dial: skills.includes(skillName) && isWhole(skillName) ? 'full' : named(skillName).length > 0 ? 'cut' : 'absent',
    cut: skills.filter((name) => !isWhole(name)).length,
    chars: skills.flatMap(named).join('\n').length,
    otherSkill: texts.length > staged.length || listed.some(({ name, own }) => named(name).length > 1 || !(own || skills.includes(name))),
  }
}

function hooksOf(lines: Line[]): string[] {
  return lines.flatMap(textsOf).filter(({ kind }) => kind === 'hooks.additional_context').map(({ text }) => text)
}

function instructions(before: Line[], { agentsMd }: Expected): Pick<RolloutRead, 'agentsMd'> {
  const given = before.flatMap(textsOf).filter(({ kind }) => kind === 'agents_md.instructions')
  return { agentsMd: given.some(({ text }) => agentsMd === null || text.includes(agentsMd.trim())) }
}

/** The settings (turn_context and its like) hold every denied path and are never sent, so only what is sent is searched. */
function shownIn(before: Line[], meta: Json, { denied, account }: Expected): string | null {
  const sent = [
    JSON.stringify(meta.base_instructions ?? ''),
    ...before.filter(({ type, payload }) => type === 'response_item' && payload.type === 'additional_tools').map(({ payload }) => JSON.stringify(payload)),
    ...before.flatMap(textsOf).map(({ text }) => text),
  ]
  return [...denied, account].find((path) => sent.some((one) => naming(path).test(one))) ?? null
}

/** What names the path, by macOS's other name for a folder under /private too, and not one whose last word is longer. */
export function naming(path: string): RegExp {
  return new RegExp(`${path.replace(/^\/private(?=\/)/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`)
}

/** turn.completed's usage is the session's on a resume; each record's is one answer's. */
function usageOf(own: Line[]): Usage {
  return sumUsage(own.filter(({ type, payload }) => type === 'token_usage_record' && payload.usage !== undefined).map(({ payload }) => {
    const usage = object(payload.usage)
    const n = (key: string): number => typeof usage[key] === 'number' ? usage[key] : 0
    return { input_tokens: n('input_tokens') - n('cached_input_tokens'), output_tokens: n('output_tokens'),
      cache_read_input_tokens: n('cached_input_tokens'), cache_creation_input_tokens: n('cache_write_input_tokens') }
  }))
}

/** The turn's calls and what they gave, in order. A direct call stands where it was made, as its item when it left one; a
 *  nested command where its item is. */
function callsOf(own: Line[]): Pick<RolloutRead, 'transcript' | 'tool_calls' | 'asked' | 'unsure'> {
  const items = new Map(own.flatMap(({ payload }) => {
    const item = object(payload.item)
    const turn = payload.type === 'item_completed' ? turnOf(item) : null
    return turn ? [[String(item.id), turn] as const] : []
  }))
  const calls = own.filter(({ type, payload }) => type === 'response_item' && (payload.type === 'function_call' || payload.type === 'custom_tool_call')).map(({ payload }) => payload)
  const names = new Map(calls.map((payload) => [payload.call_id, text(payload.name) ?? '']))
  const transcript = own.flatMap(({ type, payload }): Turn[] => {
    const item = payload.type === 'item_completed' ? items.get(String(object(payload.item).id)) : undefined
    if (item && !names.has(object(payload.item).id)) return [item]
    if (type !== 'response_item') return []
    if (payload.type === 'function_call' || payload.type === 'custom_tool_call') return [items.get(String(payload.call_id)) ?? asCall(text(payload.name) ?? '', inputOf(payload))]
    if (payload.type !== 'function_call_output' && payload.type !== 'custom_tool_call_output') return []
    return [{ role: 'tool_result', name: names.get(payload.call_id) ?? '', content: outputOf(payload.output) }]
  })
  const taken = new Set(own.filter(({ payload }) => outputOf(payload.output) === ACCEPTED).map(({ payload }) => payload.call_id))
  const count = (tool: keyof Asked): number => calls.filter(({ name, call_id }) => name === tool && taken.has(call_id)).length
  return {
    transcript, tool_calls: calls.length,
    asked: { request_user_input_async: count('request_user_input_async'), send_message_to_user_async: count('send_message_to_user_async') },
    unsure: isUnsure(own, names),
  }
}

interface Script extends Source { from: number; to: number }

/** Whether what some script of the turn asked cannot be told. One is told when all of it is written out, or when as many items
 *  began while it ran as it, and each script that ran beside it, may have asked; all are when the turn has as many as they
 *  may have asked together. */
function isUnsure(own: Line[], names: Map<unknown, string>): boolean {
  // Scripts and waits by their calls' ids. One that goes on is told by its cell, by which a wait names it.
  const [cells, waits, ended] = [new Map<unknown, unknown>(), new Map<unknown, unknown>(), new Map<unknown, number>()]
  for (const { payload, at } of own) {
    if (payload.name === 'wait') waits.set(payload.call_id, cells.get(inputOf(payload).cell_id))
    const said = outputOf(payload.output)
    const script = waits.get(payload.call_id) ?? payload.call_id
    const cell = RUNS.exec(said)?.[1]
    if (cell !== undefined) cells.set(cell, script)
    if (ENDED.test(said)) ended.set(script, at)
  }
  const execs = own.filter(({ type, payload }) => type === 'response_item' && payload.type === 'custom_tool_call' && payload.name === 'exec')
  // The scripts are read together, by their calls and what Codex said of each, as a text one stores may be another's code.
  const said = own.flatMap(({ type, payload }): Turn[] => type !== 'response_item' ? []
    : payload.type === 'custom_tool_call' && payload.name === 'exec' ? [asCall('exec', inputOf(payload))]
    : payload.type === 'custom_tool_call_output' || payload.type === 'function_call_output' ? [{ role: 'tool_result', name: names.get(payload.call_id) ?? '', content: outputOf(payload.output) }]
    : [])
  const read = readScripts(said)
  const scripts = execs.map(({ payload, at }, i): Script => ({ ...read[i]!, from: at, to: ended.get(payload.call_id) ?? Infinity }))
  const begun = new Map(own.filter(({ payload }) => payload.type === 'item_completed' && String(object(payload.item).id).startsWith('exec-') && turnOf(object(payload.item)))
    .map(({ payload }) => [object(payload.item).id, Number(payload.started_at_ms)]))
  const asked = (some: Script[]): number => some.reduce((sum, { calls }) => sum + calls, 0)
  // A time that is not told is in no script, and a script that tells none may be beside any.
  const isTold = ({ literal, from, to }: Script): boolean =>
    literal || [...begun.values()].filter((at) => at >= from && at <= to).length >= asked(scripts.filter((one) => !(one.to < from || one.from > to)))
  return !scripts.every(isTold) && begun.size < asked(scripts)
}

/** What an item did: the command as it was run and its folder, the patch, the image opened. */
function turnOf(item: Json): Turn | null {
  if (item.type === 'CommandExecution') {
    const [command, cwd] = [text(array(item.command).at(-1)), text(item.cwd)]
    return command === null ? null : asCall('exec_command', { command, ...cwd === null ? {} : { cwd: pathOf(cwd) } })
  }
  if (item.type === 'FileChange') return asCall('apply_patch', { changes: item.changes })
  if (item.type !== 'ImageView') return null
  return asCall('view_image', { path: pathOf(text(item.path) ?? '') })
}

function pathOf(url: string): string {
  try {
    return fileURLToPath(url)
  } catch {
    return url
  }
}

function inputOf({ type, name, input, arguments: args }: Json): Json {
  if (type === 'custom_tool_call') return name === 'exec' ? { source: input } : { input }
  try {
    return object(JSON.parse(text(args) ?? ''))
  } catch {
    return {}
  }
}

function asCall(name: string, input: Json): Turn {
  return { role: 'tool_call', name, content: JSON.stringify(input, null, 2) }
}

function outputOf(output: unknown): string {
  return text(output) ?? array(output).map((part) => text(object(part).text) ?? `[${String(object(part).type)}]`).join('\n')
}

export function rolloutFault(r: RolloutRead, e: Expected): Fault | null {
  if (r.network !== 'restricted') return NETWORK
  // The settings were read, so these are asked of a torn rollout too.
  if (r.model !== e.model) return { class: 'substitution', what: 'model' }
  if (r.profile !== PROFILE) return { class: 'substitution', what: 'sandbox' }
  // What it was not given may be cut off with the rest: it is no run at all.
  if (!r.complete) return null
  const what = !r.effort ? 'effort'
    : r.version !== e.version ? 'version'
    : r.turns !== e.turn ? 'other turn'
    : r.compacted ? 'compacted'
    // With the dial off, a dial listed is a skill nobody staged.
    : e.line !== null && r.dial !== 'full' ? 'dial cut'
    : r.cut > 0 ? 'skill cut'
    : r.chars > CROWD_LISTING_MAX ? 'listing long'
    : r.otherSkill ? 'other skill'
    : e.agentsMd !== null && !r.agentsMd ? 'no AGENTS.md'
    : e.agentsMd === null && r.agentsMd ? 'AGENTS.md in clean'
    : e.line !== null && r.lines === 0 ? 'no line'
    : r.lines > 1 ? 'line twice'
    : r.otherHook ? 'other hook text'
    : r.shown !== null ? 'denied path shown'
    : null
  return what && { class: 'unlisted', what }
}

export function readExec(jsonl: string): ExecRead {
  const read: ExecRead = { thread: null, served: null, error: null, limited: false, rejected: false, offline: false, unknown: false, completed: false }
  for (const event of objectsIn(jsonl).objects) {
    const item = object(event.item)
    if (event.type === 'thread.started') read.thread ??= text(event.thread_id)
    if (event.type === 'turn.completed') read.completed = true
    const rerouted = item.type === 'error' ? REROUTED.exec(text(item.message) ?? '') : null
    if (rerouted) read.served ??= rerouted[1] ?? 'other'
    // Codex's own error: a tool's output may hold the same words.
    if (event.type !== 'turn.failed' && event.type !== 'error') continue
    const error = text(event.type === 'error' ? event.message : object(event.error).message) ?? ''
    read.error = error
    read.limited ||= LIMITED.test(error)
    read.rejected ||= REJECTED.test(error)
  }
  // What a turn that was whole said is what Codex tried again after (codex-rs/core/src/responses_retry.rs at rust-v0.180.0).
  if (read.completed) return { ...read, limited: false, rejected: false }
  const offline = read.error !== null && OFFLINE.test(read.error)
  return { ...read, offline, unknown: read.error !== null && !read.limited && !read.rejected && !offline }
}

/** One exec, its stream and its rollout together. Only a turn that ended in both, and has no fault, is `ok`. */
export function codexRun(exec: string, rollout: string | null, e: Expected): CodexRun {
  const x = readExec(exec)
  const r = readRollout(rollout ?? '', e)
  const seen = rolloutFault(r, e)
  const fault: Fault | null = x.served === null || seen === NETWORK ? seen : { class: 'substitution', what: 'model' }
  return {
    engine: 'codex', thread: x.thread ?? r.thread, codex_version: r.version, served: x.served, fault, asked: r.asked, unsure: r.unsure, week: r.week,
    answer: r.answer, transcript: r.transcript, model: r.model, usage: r.usage, stop_reason: null,
    status: fault ? 'unlisted' : r.complete && x.completed ? 'ok' : 'truncated', tool_calls: r.tool_calls, limited: x.limited,
  }
}
