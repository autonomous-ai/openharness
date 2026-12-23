import { realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { env } from '../../config/env.js'
import { openTranscript } from '../kit/transcriptOpen.js'
import { agyTranscriptPath } from './contract.js'
import { agyStep, NON_RESULT_TYPES } from './normalizer.js'

/** What is read of a transcript, from its end. */
const TAIL_BYTES = 256 * 1024

/**
 * The commands agy's own transcript says are waiting for the person, or null when it can't say for sure: agy writes the step
 * that asks before it draws the dialog, and nothing after it until the person has answered (1.6.3, #6072).
 *
 * An agent's command can write in agy's folder too. So this is one source of two, the screen being the other
 * (askQuestion.ts), and it is in doubt over anything agy doesn't do: a link, another name of the file, a step added while an
 * earlier one waits. Not measured on Windows.
 */
export async function waitingCommands(path: string, conversationId: string,
  { home = env.AGY_HOME, platform = process.platform }: { home?: string; platform?: NodeJS.Platform } = {}): Promise<string[] | null> {
  if (platform === 'win32' || path !== agyTranscriptPath(home, conversationId)) return null
  try {
    if (await realpath(path) !== join(await realpath(home), relative(home, path))) return null
    const text = await tail(path)
    return text === null ? null : waitingIn(text)
  } catch { return null }
}

/** The whole lines at the file's end, or null for a file that isn't this user's alone, or isn't written to its end. */
async function tail(path: string): Promise<string | null> {
  const handle = await openTranscript(path)
  try {
    const info = await handle.stat()
    if (info.uid !== process.getuid?.() || info.nlink !== 1 || info.mode & 0o002) return null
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
      last = step.toolCalls.flatMap(({ name, args }) => name === 'run_command' && typeof args.CommandLine === 'string' ? [args.CommandLine] : [])
      continue
    }
    last = []
    // What a stop or a restart left without a result is over once the person writes again.
    if (step.type === 'USER_INPUT') unanswered = 0
    else if (!NON_RESULT_TYPES.has(step.type)) unanswered--
  }
  return last
}
