/**
 * The waiting prompt's one-line summary, as the permission hooks post it (deviceClaude/asked.ts, codexAsked.ts) and as
 * the devices compute it again to match an approved command's process to its prompt (cable/hosts/approvedCommand.ts).
 * Pure, so the devices load it without the hook client.
 */
import { maskSecrets } from './secretMask.js'

/** The core's bound (core/observedHook.ts): an event with a longer summary is refused whole. */
export const MAX_SUMMARY_BYTES = 200
/** A form with no words of its own still waits on the person, so it is told with these. */
const NO_QUESTION = 'A question'
/** A plan approval's line: the plan's text is the person's work in progress and never leaves this process. */
const PLAN_READY = 'Plan ready to approve'
const FILE_TOOLS = new Set(['Edit', 'Write', 'Read'])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/** At most [max] bytes of UTF-8, cut between characters, never inside one. */
function cutBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text
  let cut = '', bytes = 0
  for (const char of text) {
    bytes += Buffer.byteLength(char)
    if (bytes > max) break
    cut += char
  }
  return cut
}

/**
 * [text] as one line: each control character a space, since the core refuses one in any field (core/observedHook.ts),
 * which would lose the whole event. Trimmed after, so text of control characters alone says nothing.
 */
const oneLine = (text: string): string => text.replace(/\p{Cc}/gu, ' ').trim()

/**
 * The prompt's one line: what the tool acts on, a form's first question or a plan approval's fixed words, or the tool's
 * name when its input does not say.
 */
export function askedSummary(tool: string, input: unknown): string {
  if (tool === 'ExitPlanMode') return PLAN_READY
  const text = (record: unknown, name: string): string => {
    const value = isRecord(record) ? record[name] : undefined
    return typeof value === 'string' ? value : ''
  }
  const field = (name: string): string => text(input, name)
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  let shown = ''
  if (tool === 'AskUserQuestion') {
    // The dial has one line, so the first question stands for the whole form.
    const questions = isRecord(input) ? input.questions : undefined
    const first = Array.isArray(questions) ? questions[0] : undefined
    shown = oneLine(text(first, 'question')) || oneLine(text(first, 'header')) || NO_QUESTION
  } else if (tool === 'Bash') {
    // The first line with text: a command that opens with a blank line would otherwise show the tool's name.
    const lines = field('command').split(/[\r\n]/).map(oneLine).filter(Boolean)
    shown = lines.length > 1 ? `${lines[0]} …` : lines[0] ?? ''
  } else if (FILE_TOOLS.has(tool)) shown = field('file_path')
  else if (tool === 'NotebookEdit') shown = field('notebook_path')
  else if (tool === 'WebFetch') shown = hostOf(field('url'))
  else if (mcp) shown = `${mcp[1]}: ${mcp[2]}`
  return askedLine(shown, tool)
}

/** [shown] as the prompt's one line, its keys masked, or the tool's name when it says nothing, within the core's bounds. */
export function askedLine(shown: string, tool: string): string {
  return cutBytes(oneLine(maskSecrets(shown).text) || oneLine(tool), MAX_SUMMARY_BYTES)
}
