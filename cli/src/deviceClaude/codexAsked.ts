/**
 * `harness device codex asked`: the client Codex's PermissionRequest, PreToolUse (request_user_input) and PostToolUse
 * (request_user_input_async) hooks run (plugins/harness-device, hooks/codex.json). It tells the daemon that a turn waits
 * on the person, as `harness device claude asked` does, and decides nothing.
 *
 * No field of Codex's hook input says whether a dialog follows, and Codex runs the hook before its automatic review, so
 * the turn's own setting is read from the session's rollout (codexTurn.ts): a permission ask posts only when the person
 * reviews it, a question only in Plan mode. A question Codex queued and works on past (#5621) posts in any mode once its
 * response says Codex accepted it, as the pane's hook takes it (hook/notify.mjs codexAccepted, queuedQuestions). Anything
 * else posts nothing.
 *
 * What leaves this process is six typed fields: the engine, the session, the event, the tool's name, a one-line summary
 * and the cwd. Of the tool's input only the summary's line leaves (a command's first line, a patch's first file, a
 * question's text or title); the rest of it and of the rollout never reaches the daemon.
 */
import { askedLine, askedSummary } from '../lib/askedSummary.js'
import { MAX_TOOL_CHARS, cwdField, tellAsked, type AskedBody } from './asked.js'
import { readTurnSetting } from './codexTurn.js'

/** The first file a patch adds, updates or deletes. */
const PATCH_FILE = /^[ \t]*\*\*\* (?:Add|Update|Delete) File: (.*)$/m
/** Codex's own app tools: their reviewer comes from config.toml's [apps], over the turn's, so the rollout cannot say
 *  who reviews them. */
const APP_TOOL = 'mcp__codex_apps__'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value !== ''
const someOf = (value: unknown, each: (entry: unknown) => boolean): boolean =>
  Array.isArray(value) && value.length > 0 && value.every(each)
const isOption = (value: unknown): boolean =>
  isRecord(value) && typeof value.label === 'string' && typeof value.description === 'string'
const isQuestion = (value: unknown): boolean => isRecord(value) && typeof value.id === 'string' &&
  typeof value.header === 'string' && typeof value.question === 'string' && someOf(value.options, isOption)
/** Whether [input] asks something in a form Codex shows: Codex refuses, with no form, a call whose questions do not
 *  parse or lack options, and an empty list asks nothing. */
const showsForm = (input: unknown): boolean => isRecord(input) && someOf(input.questions, isQuestion)

/** The tool Codex queues a question with, and goes on working. */
const QUEUED_TOOL = 'request_user_input_async'
const isQueuedQuestion = (value: unknown): boolean =>
  isRecord(value) && typeof value.title === 'string' && someOf(value.options, (option) => typeof option === 'string')
const queuesQuestions = (input: unknown): boolean => isRecord(input) && someOf(input.questions, isQueuedQuestion)
/** Whether Codex queued the call: its response, JSON text, says `accepted: true`. */
const accepted = (response: unknown): boolean => {
  try {
    return typeof response === 'string' && (JSON.parse(response) as { accepted?: unknown } | null)?.accepted === true
  } catch {
    return false
  }
}

/** The ask's one line: what the tool acts on, or its name when its input does not say. */
export function codexAskedSummary(tool: string, input: unknown): string {
  // Codex's Bash takes Claude Code's input shape, so its line is Claude Code's.
  if (tool === 'Bash') return askedSummary(tool, input)
  const fields = isRecord(input) ? input : {}
  let shown = ''
  if (tool === 'apply_patch' && typeof fields.command === 'string') shown = PATCH_FILE.exec(fields.command)?.[1] ?? ''
  else if (tool === 'request_user_input' && Array.isArray(fields.questions)) {
    const first: unknown = fields.questions[0]
    if (isRecord(first) && typeof first.question === 'string') shown = first.question
  } else if (tool === QUEUED_TOOL && Array.isArray(fields.questions)) {
    const first: unknown = fields.questions[0]
    if (isRecord(first) && typeof first.title === 'string') shown = first.title
  }
  return askedLine(shown, tool)
}

/** Codex's hook input as the body to post, or null when no dialog follows or the input cannot say. */
export function codexAskedBody(input: Record<string, unknown>, codexHome: string): AskedBody | null {
  const { session_id: sessionId, turn_id: turnId, transcript_path: transcript, hook_event_name: event, tool_name: tool } = input
  if (!nonEmpty(sessionId) || !nonEmpty(turnId) || !nonEmpty(transcript) || !nonEmpty(tool)) return null
  if (event === 'PermissionRequest') {
    if (tool.startsWith(APP_TOOL) || readTurnSetting(transcript, turnId, codexHome)?.reviewer !== 'user') return null
  } else if (event === 'PreToolUse' && tool === 'request_user_input') {
    if (!showsForm(input.tool_input) || readTurnSetting(transcript, turnId, codexHome)?.mode !== 'plan') return null
  } else if (event === 'PostToolUse' && tool === QUEUED_TOOL) {
    if (!accepted(input.tool_response) || !queuesQuestions(input.tool_input)) return null
  } else return null
  return {
    engine: 'codex', sessionId, event: 'asked', tool: tool.slice(0, MAX_TOOL_CHARS),
    summary: codexAskedSummary(tool, input.tool_input), ...cwdField(input.cwd),
  }
}

/** Tells the daemon once and exits 0 whatever happens, with [codexHome] the session's Codex home. */
export function runCodexAsked(deps: {
  stdin: AsyncIterable<Buffer | string>
  post(body: AskedBody): Promise<void>
  codexHome: string
}): Promise<0> {
  return tellAsked(deps.stdin, deps.post, (input) => codexAskedBody(input, deps.codexHome))
}
