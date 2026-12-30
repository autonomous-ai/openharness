/**
 * Whether an agent's last turn ended at its account's limit, read from the last lines of its transcript: which window,
 * and when it resets. Pure. Only the engine's own record of a refused turn counts, so the same sentence in an answer, a
 * tool result, an earlier turn or a subagent's line is none. In doubt it is no stop: one that is missed rings as it
 * does today, and a false one would move an agent.
 */
import { createHash } from 'node:crypto'
import { QUOTA_LIMIT, quotaStop, type QuotaStop } from '../cable/quotaStop.js'
import { startsClaudeTurn } from '../engines/claude/normalize.js'
import { codexTaskBoundary, startsCodexTurn } from '../engines/codex/normalizer.js'
import { isName } from './shared.js'
import type { AccountEngine, LimitWindow, Stop } from './types.js'

type Json = Record<string, unknown>

/** The last turn's stop. `stop` null: one no switch answers (credits, spend, team), or, with the quota `usage`, a limit
 *  whose type isn't known here and whose words name neither a window nor the model. `model`: what that turn ran. Null when
 *  the turn began before the lines that were read, or they don't say: the caller then takes the row's.
 *
 *  Which account was signed in when the stop was written isn't in the lines. Before a caller cools one, it compares `at`
 *  with when that account signed in there. */
export interface FoundStop { quota: QuotaStop; at: number; stop: Stop | null; model: string | null }

/** Claude Code's names for the limits (2.1.351). Another one counts by the stop's words. */
const CLAUDE_LIMITS = new Map<unknown, QuotaStop>([
  ['five_hour', { kind: 'session' }],
  ['seven_day', { kind: 'weekly' }],
  ['seven_day_opus', { kind: 'model', limit: 'Opus' }],
  ['seven_day_sonnet', { kind: 'model', limit: 'Sonnet' }],
])
/** Codex's windows, by their minutes. */
const CODEX_WINDOWS = new Map<unknown, LimitWindow>([[300, 'five_hour'], [10_080, 'seven_day']])
/** What Codex calls the account's own limit beside its windows, if anything: its words for these name no model. */
const CODEX_OWN = /^(?:codex|gpt-reserve)?$/i
const FIVE_HOURS_MS = 5 * 60 * 60_000

/** The last turn's stop in [lines], oldest first. The first may be cut: a line that cannot be read is skipped. [rowModel]:
 *  what the agent's row says it runs. A Codex limit's name is compared with it when the lines don't say the turn's. */
export function stopIn(engine: AccountEngine, agentId: string, lines: readonly string[], rowModel: string | null): FoundStop | null {
  const read = engine === 'claude' ? claudeStop(lines) : codexStop(lines, rowModel)
  if (!read) return null
  const { quota, at, model } = read, window = windowOf(quota, read.usage)
  return {
    quota, at, model,
    stop: window && {
      id: createHash('sha256').update(`${agentId}\n${whichStop(engine, at)}`).digest('hex').slice(0, 16),
      agentId, engine, window, model: quota.limit ?? read.named ?? null, resetsAt: quota.resets ?? null, at,
    },
  }
}

/** Which of its agent's stops one at [at] is. Codex's goes by its second: a copy of the conversation keeps no more of it. */
export const whichStop = (engine: AccountEngine, at: number): number => engine === 'codex' ? Math.floor(at / 1000) : at

/** Whether the person has written since [at]: their message carries the work on. */
export const askedSince = (engine: AccountEngine, lines: readonly string[], at: number): boolean => lastAsked(engine, lines) > at

/** A teammate's message as Agent Messages types it, a long one in the tag Claude Code puts a paste in. */
const TEAMMATES = /"(?:content|text)":"(?:<pasted_content id=\\"[a-f0-9]+\\">\\n)?\[(?:[a-z0-9]{1,20} )?from (?:[^"\\]|\\"){1,200}? · /

/** Whether the person's own words were taken since [at]: a teammate's carry no work on (#6398). */
export const personAskedSince = (engine: AccountEngine, lines: readonly string[], at: number): boolean =>
  askedSince(engine, lines.filter((line) => !TEAMMATES.test(line)), at)

/** When the newest of the person's messages in [lines] was written: a resumed conversation has its older ones again after
 *  it. One with no time is none. -Infinity: none. */
export function lastAsked(engine: AccountEngine, lines: readonly string[]): number {
  return lines.reduce((last, line) => {
    const at = asks(engine, line) ? timeOf(record(line)) : NaN
    return at > last ? at : last
  }, -Infinity)
}

/** Whether a limit's name is [model]'s: 'Opus' is every Opus, 'Opus 5.5' every 'claude-opus-5-5'. */
export function modelIs(limit: string, model: string): boolean {
  const named = nameOf(limit), ran = nameOf(model)
  return named.words === ran.words && (named.version === '' || named.version === ran.version)
}

/** Claude's id: its family, with the version before or after it. What else it ends with, as a date, `fast` or `preview`, is
 *  no other model's limit. Codex's names are whole: `gpt-5.3-codex` and `gpt-5.3-codex-spark` have one each. */
const CLAUDE_ID = /^claude((?:-\d{1,2})*)-([a-z]+)((?:-\d{1,2})*)(?!\w).*$/

/** A name's words, and its version's numbers: an id also carries `1m` for the long context. */
function nameOf(name: string): { words: string; version: string } {
  const parts = name.toLowerCase().replace(CLAUDE_ID, '$2$1$3').split(/[^a-z0-9]+/).filter((part) => part !== '' && part !== '1m')
  return {
    words: parts.filter((part) => !/^\d+$/.test(part)).join(' '),
    version: parts.filter((part) => /^\d{1,2}$/.test(part)).join('.'),
  }
}

/** A stop as its engine wrote it. `usage`: the window of a limit that its words call a usage limit and no more. `named`: the
 *  model whose limit that is, under a name a quota can't hold. */
interface Read { quota: QuotaStop; at: number; model: string | null; usage: LimitWindow | null; named?: string | null }

function windowOf({ kind }: QuotaStop, usage: LimitWindow | null): LimitWindow | null {
  switch (kind) {
    case 'session': return 'five_hour'
    case 'weekly': return 'seven_day'
    case 'model': return 'model'
    case 'usage': return usage
    default: return null
  }
}

/** A usage limit that names no window is the 5-hour one when it resets within 5 hours or says no reset. */
const byReset = ({ resets }: QuotaStop, at: number): LimitWindow =>
  resets === undefined || resets - at <= FIVE_HOURS_MS ? 'five_hour' : 'seven_day'

/** Whether the last turn in [lines] ended in an error, of whatever kind. */
export function endedInError(engine: AccountEngine, lines: readonly string[]): boolean {
  if (engine === 'claude') return record(lines[claudeEnd(lines)])?.isApiErrorMessage === true
  return object(object(record(lines.findLast((line) => codexTaskBoundary(line) === 'ends') ?? '')?.payload)?.error) !== null
}

/** Why a turn failed, where Harness has words for it (messages/lastTurn.ts). */
export type FailReason = 'signed_out' | 'overloaded'

/** Why the last turn in [lines] failed. Undefined where Harness has no words for it, and once it is no more the last, as after
 *  the person's next message. */
export function failReason(engine: AccountEngine, lines: readonly string[]): FailReason | undefined {
  if (engine === 'codex') return object(object(record(lines[codexEnd(lines)])?.payload)?.error)?.codex_error_info === 'unauthorized' ? 'signed_out' : undefined
  const row = record(lines[claudeEnd(lines)])
  if (row?.isApiErrorMessage !== true) return undefined
  // With the server's status the login is good, and its renewal failed for a moment ([isLoginExpired]).
  if (row.error === 'authentication_failed' && row.apiErrorStatus === undefined) return 'signed_out'
  return row.error === 'server_error' ? 'overloaded' : undefined
}

/** Whether Claude Code was refused its last turn as the conversation is of an organization that lets no other account have it. */
export const isOrganizations = (lines: readonly string[]): boolean => record(lines[claudeEnd(lines)])?.error === 'oauth_org_not_allowed'

/** Whether Claude Code was refused its last turn as its login could not be renewed: it renews and tries again by itself, and
 *  says this only once the renewal itself was refused, so that login no longer works (#6030). Only that line as 2.1.357
 *  writes it counts. One with the server's status is a renewal that failed for a moment, as on a 500 or no connection, with
 *  a good login; any other shape, as a later Claude Code may write, is taken for that one. [since]: only one written from
 *  then on, as a conversation taken along to another account still ends in the refusal it stood at. */
export function isLoginExpired(lines: readonly string[], since?: number): boolean {
  const row = record(lines[claudeEnd(lines)])
  return row?.isApiErrorMessage === true && row.error === 'authentication_failed' && row.apiErrorStatus === undefined
    && object(row.apiErrorParams)?.login_expired === true && (since === undefined || Date.parse(String(row.timestamp)) >= since)
}

/** The line that a turn's end is told by: the last that is the agent's or the person's. */
const claudeEnd = (lines: readonly string[]): number =>
  lines.findLastIndex((line) => asks('claude', line) || ofAgent(record(line))?.type === 'assistant')

/** The same of Codex: its last task's beginning or end, or the person's message since. */
const codexEnd = (lines: readonly string[]): number =>
  lines.findLastIndex((line) => asks('codex', line) || codexTaskBoundary(line) !== null)

/** Claude Code ends a refused turn with a line of its own in the assistant's name, marked `isApiErrorMessage`. 2.1.351
 *  adds the limit's type and reset. */
function claudeStop(lines: readonly string[]): Read | null {
  const end = claudeEnd(lines)
  const row = record(lines[end])
  if (row?.isApiErrorMessage !== true) return null
  const at = timeOf(row)
  if (Number.isNaN(at)) return null
  // Its words give a time of day, so they are read as of the stop: read later, a reset that has passed would be ahead.
  const said = quotaStop(textOf(row), at)
  const info = row.apiError === 'usage_limit_reached' ? object(object(row.apiErrorParams)?.rate_limit_info) : null
  const limit = CLAUDE_LIMITS.get(info?.rateLimitType) ?? said ?? (info && { kind: 'usage' as const })
  if (!limit) return null
  const quota = until(limit, epochMs(info?.resetsAt) ?? said?.resets)
  // A type not known here is never taken for the whole account's.
  return { quota, at, model: claudeModel(lines.slice(0, end)), usage: info ? null : byReset(quota, at) }
}

/** The model of the turn that [lines] end in: its last request's, or in an older transcript its last answer's. */
function claudeModel(lines: readonly string[]): string | null {
  for (const line of lines.toReversed()) {
    if (asks('claude', line)) return null
    const row = ofAgent(record(line))
    const model = object(row?.type === 'api-request' ? row.params : row?.type === 'assistant' ? row.message : null)?.model
    // `<synthetic>`: a line Claude Code wrote itself, as an error before this one.
    if (typeof model === 'string' && model !== '<synthetic>') return model
  }
  return null
}

/** Codex ends a refused turn with the error on its `task_complete`; the windows are in the `token_count` before it. */
function codexStop(lines: readonly string[], rowModel: string | null): Read | null {
  const end = codexEnd(lines)
  const row = record(lines[end]), ended = object(row?.payload), error = object(ended?.error)
  if (!error) return null
  // A fork that copies its history writes each line again, with the time of the copy. The turn keeps its own end, in seconds.
  const at = Math.min(timeOf(row), (epochMs(ended?.completed_at) ?? Infinity) + 999)
  if (Number.isNaN(at)) return null
  const words = String(error.message), said = quotaStop(words, at)
  const limit: QuotaStop | null = said ?? (error.codex_error_info === 'usage_limit_exceeded' ? { kind: 'usage' } : null)
  if (!limit) return null
  const turn = lines.slice(lines.slice(0, end).findLastIndex((line) => codexTaskBoundary(line) !== null) + 1, end).map(record)
  const ran = object(turn.findLast((each) => each?.type === 'turn_context')?.payload)?.model
  const model = typeof ran === 'string' ? ran : null, its = model ?? rowModel
  // Credits and spend are no window's, so a window's reset is not theirs.
  if (limit.kind !== 'usage' && limit.kind !== 'model') return { quota: limit, at, model, usage: null }
  const limits = object(turn.map((each) => object(each?.payload)).findLast((each) => each?.type === 'token_count')?.rate_limits)
  // Windows with room left aren't this stop's, nor is the name beside them.
  const spent = spentOf(limits), name = limit.limit ?? modelNamed(spent ? limits : null, words)
  // A name that isn't the model's which the turn ran may be the account's own, under a word not known here.
  const named = name && !(its && modelIs(name, its)) ? null : name
  const quota = until(named && QUOTA_LIMIT.test(named) ? { kind: 'model', limit: named } : { kind: 'usage' }, spent?.resets ?? limit.resets)
  if (named !== undefined) return { quota, at, model, usage: named === null ? null : 'model', named }
  return { quota, at, model, usage: spent?.window ?? (spent || said ? byReset(quota, at) : null) }
}

/** The model whose own limit it was, by its name beside the windows: a quota's words leave out one that the dial can't show,
 *  and words nobody has seen say none. Null: a model's, whose name isn't given or can't be kept. Undefined: the account's. */
function modelNamed(limits: Json | null, words: string): string | null | undefined {
  const name = typeof limits?.limit_name === 'string' ? limits.limit_name.trim() : ''
  if (!CODEX_OWN.test(name)) return isName(name) ? name : null
  return /^[^.]*\busage limit for\b/i.test(words) ? null : undefined
}

/** The spent one of Codex's two windows; of two, the one that resets last, as the account waits for both. */
function spentOf(limits: Json | null): { window?: LimitWindow; resets?: number } | undefined {
  return [object(limits?.primary), object(limits?.secondary)]
    .filter((each) => typeof each?.used_percent === 'number' && each.used_percent >= 100)
    .map((each) => ({ window: CODEX_WINDOWS.get(each?.window_minutes), resets: epochMs(each?.resets_at) }))
    .sort((a, b) => (a.resets ?? 0) - (b.resets ?? 0)).at(-1)
}

/** Whether [line] is the person's own, which begins a turn. A subagent's file opens with one too. */
const asks = (engine: AccountEngine, line: string): boolean =>
  engine === 'claude' ? startsClaudeTurn(line) && ofAgent(record(line)) !== null : startsCodexTurn(line)

/** A line of the agent itself, not of a subagent. */
const ofAgent = (row: Json | null): Json | null => row?.isSidechain === true ? null : row

const until = (limit: QuotaStop, resets: number | undefined): QuotaStop => resets === undefined ? limit : { ...limit, resets }

/** Both engines write a reset in seconds. */
const epochMs = (seconds: unknown): number | undefined =>
  typeof seconds === 'number' && seconds > 0 ? Math.round(seconds * 1000) : undefined

const timeOf = (row: Json | null): number => Date.parse(String(row?.timestamp))

const object = (value: unknown): Json | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : null

function record(line: string | undefined): Json | null {
  try { return object(JSON.parse(line ?? '')) } catch { return null }
}

function textOf(row: Json): string {
  const content = object(row.message)?.content
  return Array.isArray(content) ? content.map((part) => object(part)?.text).filter((text) => typeof text === 'string').join('\n') : ''
}
