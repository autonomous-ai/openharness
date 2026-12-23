import { realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { env } from '../../config/env.js'
import { openTranscript } from '../kit/transcriptOpen.js'
import { errorKind } from '../../lib/log.js'
import { agyTranscriptPath } from './contract.js'
import { agyStep, NON_RESULT_TYPES } from './normalizer.js'

/** What is read of a transcript, from its end. */
const TAIL_BYTES = 256 * 1024
/** The conversations whose record was said to be unreadable, a bounded number of them. */
const said = new Set<string>()
const SAID_MAX = 512
/** The lowest pane where agy's dialog is known to be on the screen from its top: in a lower one its first rows can be gone. */
const LEAST_ROWS = 15

/**
 * The commands agy's own transcript says are waiting for the person, or null when it can't say for sure: agy writes the step
 * that asks before it draws the dialog, and nothing after it until the person has answered (1.6.3, #6072).
 *
 * This is one source of two, the screen being the other (askQuestion.ts): never a yes by itself. It is in doubt over
 * anything agy doesn't do: a link, another name of the file, a step added while an earlier one waits; and not asked for in a
 * pane of few [rows], or of a height not known. Not measured on Windows, nor how agy draws another tool's dialog.
 */
export async function waitingCommands(path: string, conversationId: string, rows: number | null,
  { home = env.AGY_HOME, platform = process.platform }: { home?: string; platform?: NodeJS.Platform } = {}): Promise<string[] | null> {
  if (platform === 'win32' || !(Number(rows) >= LEAST_ROWS) || path !== agyTranscriptPath(home, conversationId)) return null
  try {
    if (await realpath(path) !== join(await realpath(home), relative(home, path))) return null
    const text = await tail(path)
    return text === null ? null : waitingIn(text)
  } catch (error) {
    if (!said.has(conversationId)) {
      if (said.size >= SAID_MAX) said.clear()
      said.add(conversationId)
      console.warn(`[engine agy] a command's record can't be read · ${errorKind(error)}`)
    }
    return null
  }
}

/** The whole lines at the file's end, or null for a file that isn't this user's alone, or isn't written to its end. */
async function tail(path: string): Promise<string | null> {
  const handle = await openTranscript(path)
  try {
    const info = await handle.stat()
    if (info.uid !== process.getuid?.() || info.nlink !== 1 || info.mode & 0o022) return null
    const start = Math.max(0, info.size - TAIL_BYTES)
    const buffer = Buffer.alloc(info.size - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    if (bytesRead !== buffer.length || buffer.at(-1) !== 10) return null
    return buffer.subarray(start ? buffer.indexOf(10) + 1 : 0).toString('utf8')
  } finally { await handle.close() }
}

function waitingIn(text: string): string[] | null {
  let last: string[] | null = null
  let unanswered = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const step = agyStep(line)
    if (!step) return null
    if (step.toolCalls.length) {
      if (unanswered > 0) return null
      unanswered = step.toolCalls.length
      const commands = step.toolCalls.flatMap(({ name, args }) => name === 'run_command' && typeof args.CommandLine === 'string' ? [args.CommandLine] : [])
      last = commands.length === unanswered ? commands : []
      continue
    }
    last = []
    // What a stop or a restart left without a result is over once the person writes again.
    if (step.type === 'USER_INPUT') unanswered = 0
    else if (!NON_RESULT_TYPES.has(step.type)) unanswered--
  }
  return last
}
