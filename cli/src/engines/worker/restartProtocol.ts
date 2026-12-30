/** What a restart asks an engine worker of the conversation it brings back, and the launch words it answers with (#6038). */
import { basename, isAbsolute } from 'node:path'
import { storedLaunchModel } from '../../lib/launchModel.js'
import { CLAUDE_EFFORTS } from '../claude/launch.js'
import { CODEX_EFFORTS } from '../codex/launch.js'
import { RUNTIME_EFFORTS } from '../kit/runtime.js'
import { record } from './protocol.js'
import { repairPath } from './resumeRepairProtocol.js'

export const RESTART_VERSION = 1
export const RESTART_CAPABILITIES = 'engine_restart_capabilities'
export const RESTART_READ = 'engine_restart_read'
/** The core's wait for an answer, from its ask, the worker's start included: a restart goes on without one after it. */
export const RESTART_WAIT_MS = 2_000
/** A read is CPU on the worker's one thread, so fewer at once means more finish within the wait. 64 in all is over 5 times
 *  this Mac's 11 Claude Code agents, for the restore after a reboot. */
export const RESTART_IN_FLIGHT = 4
export const RESTART_QUEUED = 60
export const RESTART_REPLY_BYTES = 1024

/** The conversation's own file, the version of the engine that wrote it, and whether its launch names a model setting no
 *  reply records (launchMode). A reader is handed with it its deadline, a performance.now() time: the monotonic clock, which
 *  a change of the wall clock does not move. */
export interface RestartAsk { sessionId: string; transcriptPath: string; cliVersion: string | null; launchMode: boolean
  /** A level chosen at [at] (ms) that no record says, kept on the agent's row: what the file says of later wins (#6412). */
  kept?: { effort: string; at: number } }
/** Finished launch words for the restart, and which rule found them, for its log line: never content. An answer wins
 *  whole: the restart drops the launch's own model and effort words, also when [args] holds no effort, as for a Claude
 *  Code `/effort auto` with no reply since (rule `auto`, which runs the model's default). But [keepModel]: the last reply
 *  ran a model of no Claude Code shape, a proxy's own id, which Claude Code would resume on, so the launch's own model
 *  stays unless [args] names one. Null is no answer: the launch stays as built. */
export interface RestartAnswer { args: string[]; rule: 'command' | 'auto' | 'replies' | 'thread' | 'kept'; keepModel?: true }
/** How far back from the end a restart read walks the conversation's file, on both engines. A file over the bound is
 *  decided by its newest part rather than passing nothing (leader, #6038: 64 MiB). So a Claude Code `/effort` record, or
 *  an ultracode set, further back than 64 MiB is not seen, and the level comes from the replies rule. Claude Code's walk
 *  of 64 MiB took 189-191 ms, four at once 633-643 ms (Mac Studio, warm, three runs, load average 8-15). */
export const READ_BYTES = 64 * 1024 * 1024
/** A record longer than this is passed over unread: a command's output, a reply or a turn's settings is a few KB, and a long
 *  tool result holds nothing a restart read needs. So a walk holds at most about 2 MiB. */
export const RECORD_BYTES = 1024 * 1024

const RULES: readonly unknown[] = ['command', 'auto', 'replies', 'thread', 'kept'] satisfies Array<RestartAnswer['rule']>
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/
/** An engine's version may carry a suffix (`0.181.0-alpha.2`, kit/runtime.ts parseVersion): the ask sends its leading
 *  x.y.z, which the worker's VERSION takes, or null. */
const LEADING = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?!\d)/
export const askedVersion = (version: string | null | undefined): string | null => LEADING.exec(version ?? '')?.[0] ?? null
const modelShaped = (value: string): boolean => storedLaunchModel({ model: value, effort: null }) !== undefined
const level = (efforts: ReadonlySet<string>) => (value: string): boolean => value !== 'auto' && efforts.has(value)
const codexLevel = level(CODEX_EFFORTS)
const CODEX_EFFORT = /^model_reasoning_effort="([a-z]+)"$/
/** The key a Codex `-c k=v` sets, read as lib/launchArgs.ts reads an owner's. */
const codexKey = (value: string): string => value.split('=')[0]!.trim()

interface EngineWords {
  /** Whether [name] is the session's own file: never a subagent's, which sits beside it. */
  own(name: string, sessionId: string): boolean
  /** The only flags an answer may hold, each once, with the check of its value. */
  flags: ReadonlyMap<string, (value: string) => boolean>
  required?: string
  /** Whether a launch's [flag] [value] pair sets the model or the effort, which an answer replaces. */
  replaced(flag: string, value: string): boolean
  /** Whether such a pair stays unless the answer names its flag: a model setting no reply can record, or with [keepModel]
   *  any model. */
  kept?(flag: string, value: string, keepModel?: boolean): boolean
}
/** Claude Code 2.1.357's model settings that run another model in plan mode (its binary lists these three), so no reply
 *  records them: under `opusplan` a reply names Opus or Sonnet, and resumed with no `--model` the session ran Sonnet 5.6
 *  (Builder07, #6038). The launch's own word stays until a `/model` pick, which the answer then names. */
const CLAUDE_MODES: ReadonlySet<string> = new Set(['opusplan', 'opusplan[1m]', 'haiku'])
/** A Map, so a word like `constructor` finds nothing. */
const ENGINES: ReadonlyMap<string, EngineWords> = new Map([
  ['claude', {
    own: (name, sessionId) => name === `${sessionId}.jsonl`,
    flags: new Map([['--effort', level(CLAUDE_EFFORTS)], ['--model', modelShaped]]),
    replaced: (flag) => flag === '--effort' || flag === '--model',
    kept: (flag, value, keepModel) => flag === '--model' && (keepModel || CLAUDE_MODES.has(value)),
  }],
  ['codex', {
    own: (name, sessionId) => name.endsWith(`-${sessionId}.jsonl`),
    flags: new Map([['-m', modelShaped], ['-c', (value: string) => codexLevel(CODEX_EFFORT.exec(value)?.[1] ?? '')]]),
    required: '-m',
    replaced: (flag, value) => flag === '-m' || (flag === '-c' && codexKey(value) === 'model_reasoning_effort'),
  }],
])

/** How long the worker reads for: the ms the core had left as it sent the ask (its queue and the worker's start spent), at
 *  most RESTART_WAIT_MS, so a read never holds a slot past the core's wait. An ask with no whole number there is an
 *  older core's, which waits RESTART_WAIT_MS. None left, 0 or less, is refused unread. */
export const restartWait = (waitMs: unknown): number =>
  Number.isSafeInteger(waitMs) ? Math.min(RESTART_WAIT_MS, waitMs as number) : RESTART_WAIT_MS

/** The worker's check of the core's ask, before it reads: the session's own file, by an absolute, bounded path. */
export function restartAsk(engine: string, v: unknown): v is RestartAsk {
  const words = ENGINES.get(engine)
  if (!words || !record(v) || Object.keys(v).length !== ('kept' in v ? 5 : 4)) return false
  const { sessionId, transcriptPath, cliVersion, launchMode, kept } = v
  return typeof sessionId === 'string' && !!sessionId && sessionId.length <= 200 && !sessionId.includes('\0')
    && repairPath(transcriptPath) && isAbsolute(transcriptPath) && words.own(basename(transcriptPath), sessionId)
    && (cliVersion === null || (typeof cliVersion === 'string' && VERSION.test(cliVersion))) && typeof launchMode === 'boolean'
    && (kept === undefined || (record(kept) && Object.keys(kept).length === 2 && RUNTIME_EFFORTS.has(kept.effort as string) && Number.isSafeInteger(kept.at)))
}

/** The core's check of a worker's answer, whose words become argv (cli/AGENTS.md, Protect the core, rule 5): only pairs of
 *  the engine's flags, each once, with values of their shapes. Words only `/effort auto` with no reply since leaves empty. */
export function restartAnswer(engine: string, v: unknown): v is RestartAnswer | null {
  if (v === null) return true
  const words = ENGINES.get(engine)
  if (!words || !record(v) || Object.keys(v).length !== (v.keepModel === true ? 3 : 2) || !RULES.includes(v.rule) || !Array.isArray(v.args)) return false
  const args: unknown[] = v.args
  if (args.length % 2 !== 0 || args.length > 2 * words.flags.size || (!args.length && v.rule !== 'auto')) return false
  const seen = new Set<string>()
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i], value = args[i + 1]
    if (typeof flag !== 'string' || typeof value !== 'string' || seen.has(flag) || !words.flags.get(flag)?.(value)) return false
    seen.add(flag)
  }
  return !words.required || seen.has(words.required)
}

/** Whether a relaunch's [extraArgs] name a model setting no reply records: its reader then looks past the last reply for a
 *  `/model` pick (engines/claude/restartProfile.ts), which a read for any other launch is spared. Looking on every read
 *  walked a 64 MiB file with an `/effort` record in 368-422 ms instead of 1-2 ms (Mac Studio, load 27-31). */
export function launchMode(engine: string, extraArgs: readonly string[]): boolean {
  const kept = ENGINES.get(engine)?.kept
  return !!kept && extraArgs.some((word, at) => at + 1 < extraArgs.length && kept(word, extraArgs[at + 1]!))
}

/** A relaunch's [extraArgs] with [answer] in place of their model and effort pairs, but a mode's pair, or with keepModel
 *  the model's, when the answer names no model. Only whole pairs go: `--model=x`, which only a Store harness could carry,
 *  stays (a stated limit). With no answer, the words as they are. */
export function keptArgs(engine: string, extraArgs: readonly string[], answer: RestartAnswer | null): string[] {
  const words = ENGINES.get(engine)
  if (!answer || !words) return [...extraArgs]
  const named = new Set(answer.args.filter((_, at) => at % 2 === 0))
  const replaced = (flag: string, value: string) => words.replaced(flag, value) && (named.has(flag) || !words.kept?.(flag, value, answer.keepModel))
  const kept: string[] = []
  for (let i = 0; i < extraArgs.length; i++) {
    if (i + 1 < extraArgs.length && replaced(extraArgs[i]!, extraArgs[i + 1]!)) i++
    else kept.push(extraArgs[i]!)
  }
  return [...kept, ...answer.args]
}
