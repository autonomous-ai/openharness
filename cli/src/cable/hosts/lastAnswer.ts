import { realpath } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { claudeTurnMark, lastTurnTextFromRawLines } from '../../engines/claude/normalize.js'
import { codexTurnMark, lastCodexTurnText } from '../../engines/codex/normalizer.js'
import { lastCursorTurnText } from '../../engines/cursor/normalizer.js'
import { transcriptRealpath, transcriptStat } from '../../engines/kit/transcriptOpen.js'
import { scanRecordsBackward, tailFileCapped } from '../../lib/transcriptTail.js'

export const LAST_ANSWER_MAX_BYTES = 262_144
export const LAST_ANSWER_DEADLINE_MS = 1000
/** A busy Codex task writes megabytes between its start and its end; the turn's marks are read within that window. */
export const TURN_OPEN_MAX_BYTES = 4 * 1024 * 1024

/** The engines whose last answer the dial shows: each one's reader of its own transcript's last turn. */
const TURN_TEXT = { claude: lastTurnTextFromRawLines, codex: lastCodexTurnText, cursor: lastCursorTurnText }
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
  /** Replaces the final read's walk back through the file (readTurnOpen); tests use it to stall and to see what it is
   *  asked. */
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
    async (real) => TURN_TEXT[engine]((await (opts.tail ?? tailFileCapped)(real, opts.maxBytes)).lines)?.assistantText || undefined)
}

/**
 * Whether the transcript shows no end of its last turn: a start newest, or no mark within its last [opts.maxBytes]. Any
 * doubt (outside the folders, unreadable, past the deadline) says why (TurnUnread), never true, so a stop is never told
 * on a guess and its caller can say why it was not. Read back from the end one record at a time, each judged as it comes:
 * the walk ends at the newest mark, past the bound or at the deadline, and closes the file then, so a read given up on
 * does not run on beside the next.
 */
export function readTurnOpen(engine: keyof typeof TURN_MARK, path: string, opts: LastAnswerOptions): Promise<boolean | TurnUnread> {
  return judged<boolean | TurnUnread>(path, opts, (why) => why, async (real, late) => {
    const { size } = await transcriptStat(real)
    const past = (offset: number): boolean => late() || size - offset > opts.maxBytes
    let open = null as boolean | null
    // A record longer than the bound is never held whole: the walk passes over it, and its start, past the bound, ends it.
    const whole = await (opts.walk ?? scanRecordsBackward)(real, size, (record, offset) => {
      if (past(offset)) return true
      open = TURN_MARK[engine](record.toString('utf8'))
      return open !== null
    }, opts.maxBytes, past)
    // A file that shrank under the walk mixes two versions of it.
    return whole ? open ?? true : 'unread'
  })
}
