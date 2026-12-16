import { realpath } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { claudeTurnOpenFromRawLines, lastTurnTextFromRawLines } from '../../engines/claude/normalize.js'
import { codexTurnOpenFromLines, lastCodexTurnText } from '../../engines/codex/normalizer.js'
import { lastCursorTurnText } from '../../engines/cursor/normalizer.js'
import { transcriptRealpath } from '../../engines/kit/transcriptOpen.js'
import { tailFileCapped } from '../../lib/transcriptTail.js'

export const LAST_ANSWER_MAX_BYTES = 262_144
export const LAST_ANSWER_DEADLINE_MS = 1000
/** A busy Codex task writes megabytes between its start and its end; the turn's marks are read within that window. */
export const TURN_OPEN_MAX_BYTES = 4 * 1024 * 1024

/** The engines whose last answer the dial shows: each one's reader of its own transcript's last turn. */
const TURN_TEXT = { claude: lastTurnTextFromRawLines, codex: lastCodexTurnText, cursor: lastCursorTurnText }
export type AnswerEngine = keyof typeof TURN_TEXT

/** The engines whose stop mid-turn the devices tell: each one's read of whether its transcript's last turn ended. */
const TURN_OPEN = { claude: claudeTurnOpenFromRawLines, codex: codexTurnOpenFromLines }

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
}

async function inside(path: string, roots: string[], platform?: NodeJS.Platform): Promise<string | null> {
  let real: string
  try {
    real = await transcriptRealpath(path, platform)
  } catch {
    return null
  }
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

/** The tail of a transcript judged within the deadline, or `none`. A hook can name any path, so only files inside the
 *  engine's folders are read. */
async function judgeTail<T>(path: string, opts: LastAnswerOptions, none: T, judge: (lines: string[]) => T): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(none), opts.deadlineMs)
  })
  const work = (async (): Promise<T> => {
    const real = await inside(path, opts.roots, opts.platform)
    if (!real) return none
    const { lines } = await (opts.tail ?? tailFileCapped)(real, opts.maxBytes)
    return judge(lines)
  })().catch(() => none)
  try {
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** The agent's last message of the last turn. */
export function readLastAnswer(engine: AnswerEngine, path: string, opts: LastAnswerOptions): Promise<string | undefined> {
  return judgeTail(path, opts, undefined, (lines) => TURN_TEXT[engine](lines)?.assistantText || undefined)
}

/** Whether the transcript shows no end of its last turn: a start latest, or no mark in the tail. Any doubt (outside
 *  the folders, unreadable, past the deadline) reads as ended, so a stop is never told on a guess. */
export function readTurnOpen(engine: keyof typeof TURN_OPEN, path: string, opts: LastAnswerOptions): Promise<boolean> {
  return judgeTail(path, opts, false, (lines) => TURN_OPEN[engine](lines) ?? true)
}
