import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative } from 'node:path'
import { claudeTurnMark, lastTurnTextFromRawLines } from '../../engines/claude/normalize.js'
import { codexTaskBoundary, codexTaskError, codexTurnMark, lastCodexTurnText } from '../../engines/codex/normalizer.js'
import { lastCursorTurnText } from '../../engines/cursor/normalizer.js'
import { transcriptRealpath, transcriptStat } from '../../engines/kit/transcriptOpen.js'
import { scanRecordsBackward, tailFileCapped } from '../../lib/transcriptTail.js'
import { lastMuseAnswer } from './museOpen.js'

export const LAST_ANSWER_MAX_BYTES = 262_144
export const LAST_ANSWER_DEADLINE_MS = 1000
/** A busy Codex task writes megabytes between its start and its end; the turn's marks are read within that window. */
export const TURN_OPEN_MAX_BYTES = 4 * 1024 * 1024

/** The engines whose last answer the dial shows: each one's reader of its own transcript's last turn, at its path. */
const TURN_TEXT = {
  claude: (lines: string[]) => lastTurnTextFromRawLines(lines)?.assistantText,
  codex: (lines: string[]) => lastCodexTurnText(lines)?.assistantText,
  cursor: (lines: string[]) => lastCursorTurnText(lines)?.assistantText,
  // Its folder is its session.
  muse: (lines: string[], path: string) => lastMuseAnswer(lines, basename(dirname(path))),
}
export type AnswerEngine = keyof typeof TURN_TEXT

/** The engines whose stop mid-turn the devices tell: each one's word on a record of its transcript, a turn's start
 *  (true), its end (false) or neither (null). */
const TURN_MARK = { claude: claudeTurnMark, codex: codexTurnMark }

/** Why a final read could not tell whether a turn ended: its path is outside the engine's folders, the file was not read,
 *  or the read passed its deadline. */
export type TurnUnread = 'outside' | 'unread' | 'late'

/** Whether the dial reads this engine's last answer: another engine's transcript is never opened. */
export function answerEngine(engine: string): engine is AnswerEngine {
  return Object.hasOwn(TURN_TEXT, engine)
}

export interface LastAnswerOptions {
  /** The engine's own folders; the caller resolves them (claudeProjectsRoots, codexHomeRoots + 'sessions', cursorDataDir +
   *  'projects'). */
  roots: string[]
  maxBytes: number
  deadlineMs: number
  /** The platform whose paths a transcript has. */
  platform?: NodeJS.Platform
  /** Replaces the file read; tests use it to stall. */
  tail?: (path: string, maxBytes: number) => Promise<{ lines: string[] }>
  /** Replaces the walk back through the file (readTurnOpen, readCodexFailure); tests use it to stall and to see what it
   *  is asked. */
  walk?: typeof scanRecordsBackward
}

/** [path]'s real path when it is inside one of [roots], else null. One that does not resolve (gone, unreadable) throws:
 *  that is a read that failed. */
async function inside(path: string, roots: string[], platform?: NodeJS.Platform): Promise<string | null> {
  const real = await transcriptRealpath(path, platform)
  for (const root of roots) {
    let rootReal: string
    try {
      rootReal = await realpath(root)
    } catch {
      continue
    }
    const rel = relative(rootReal, real)
    if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) return real
  }
  return null
}

/** A transcript [read] within the deadline, which it is told is past once it is (`late`), or what [none] gives for why it
 *  could not be. A hook can name any path, so only files inside the engine's folders are read. */
async function judged<T>(
  path: string, opts: LastAnswerOptions, none: (why: TurnUnread) => T, read: (real: string, late: () => boolean) => Promise<T>,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  let late = false
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      late = true
      resolve(none('late'))
    }, opts.deadlineMs)
  })
  const work = (async (): Promise<T> => {
    const real = await inside(path, opts.roots, opts.platform)
    return real ? read(real, () => late) : none('outside')
  })().catch(() => none('unread'))
  try {
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** The agent's last message of the last turn. */
export function readLastAnswer(engine: AnswerEngine, path: string, opts: LastAnswerOptions): Promise<string | undefined> {
  return judged(path, opts, () => undefined,
    async (real) => TURN_TEXT[engine]((await (opts.tail ?? tailFileCapped)(real, opts.maxBytes)).lines, real) || undefined)
}

/**
 * The newest record's word in [real] by [mark] (not null), read back from the end one record at a time, each judged as it
 * comes: null when none lies within [opts.maxBytes], `unread` for a file that shrank under the walk. The walk ends at
 * that record, past the bound or at the deadline ([late]), and closes the file then, so a read given up on does not run
 * on beside the next.
 */
async function newestMark<T>(
  real: string, opts: LastAnswerOptions, late: () => boolean, mark: (line: string, offset: number) => T | null,
): Promise<T | null | 'unread'> {
  const { size } = await transcriptStat(real)
  const past = (offset: number): boolean => late() || size - offset > opts.maxBytes
  let word = null as T | null
  // A record longer than the bound is never held whole: the walk passes over it, and its start, past the bound, ends it.
  const whole = await (opts.walk ?? scanRecordsBackward)(real, size, (record, offset) => {
    if (past(offset)) return true
    word = mark(record.toString('utf8'), offset)
    return word !== null
  }, opts.maxBytes, past)
  // A file that shrank under the walk mixes two versions of it.
  return whole ? word : 'unread'
}

/**
 * Whether the transcript shows no end of its last turn: a start newest, or no mark within its last [opts.maxBytes]. Any
 * doubt (outside the folders, unreadable, past the deadline) says why (TurnUnread), never true, so a stop is never told
 * on a guess and its caller can say why it was not.
 */
export function readTurnOpen(engine: keyof typeof TURN_MARK, path: string, opts: LastAnswerOptions): Promise<boolean | TurnUnread> {
  return judged<boolean | TurnUnread>(path, opts, (why) => why, async (real, late) => {
    const open = await newestMark(real, opts, late, TURN_MARK[engine])
    return open === 'unread' ? open : open ?? true
  })
}

/** A Codex turn's failed end: its words, and the turn they end, by which its reader tells one failure from the next. */
export interface CodexFailure {
  failure: string
  /** The `turn_id` its `task_complete` names (normalizer.ts codexTaskError), else that record's byte offset in the
   *  rollout, which only grows. */
  turn: string | number
}

/** The turn a Codex `task_complete` [line] names, already parsed once by codexTaskError, or null when it names none. */
function codexTurnId(line: string): string | null {
  const id = (JSON.parse(line) as { payload?: { turn_id?: unknown } }).payload?.turn_id
  return typeof id === 'string' && id !== '' ? id : null
}

/**
 * The error a Codex rollout's newest task boundary ended on: a `task_complete` that carries one, as the core reads it in
 * a Harness pane (codexTaskError), with the turn it ended. Null when that boundary carries none (a clean end, an abort,
 * a new task's start) or no boundary lies within [opts.maxBytes]; any doubt says why (TurnUnread), as readTurnOpen does.
 * The words come tagged, as Codex's own may be a doubt's word. A reader of its own because the owner's busy read of the
 * same rollout gives a yes or no alone: a turn that failed reads there as one that ended.
 */
export function readCodexFailure(path: string, opts: LastAnswerOptions): Promise<CodexFailure | null | TurnUnread> {
  return judged<CodexFailure | null | TurnUnread>(path, opts, (why) => why, async (real, late) => {
    // Every boundary is a word, so the newest one decides; one with no error is false (no failure).
    const failure = await newestMark<CodexFailure | false>(real, opts, late, (line, offset) => {
      if (codexTaskBoundary(line) === null) return null
      const error = codexTaskError(line)
      return error === null ? false : { failure: error, turn: codexTurnId(line) ?? offset }
    })
    return failure === 'unread' ? failure : failure || null
  })
}
