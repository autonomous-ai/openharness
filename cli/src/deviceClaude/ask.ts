/**
 * `harness device claude ask` and `harness device claude answered`: the clients of the harness-device plugin's two hooks
 * for Claude Code's AskUserQuestion, through which a linked Harness Max answers a question asked in any app
 * (docs/superpowers/specs/2026-11-26-harness-max-notify-reply-design.md, Design §1).
 *
 * `ask` is the plugin's PermissionRequest hook for AskUserQuestion. It posts the questions to the daemon's
 * `/api/hook/question` and holds the request open while the terminal's own dialog is up beside it. The daemon answers 204
 * when no Max is linked or the question went another way, and 200 with one answer per question when the person answered
 * on the bar: only then does `ask` print Claude Code's decision, allow with those answers. This is the one place an
 * answer from the daemon becomes a decision, so it is kept narrow. It acts for AskUserQuestion alone (its matcher, and its
 * own check of the hook's event and tool here), so a permission prompt is never answered: `asked` (asked.ts) stays the
 * client that decides nothing for every tool. The questions it prints are the ones Claude Code wrote to its stdin, never
 * the daemon's. An answer is taken only as one non-empty string per question it posted. Anything else (no Max, a reply it
 * cannot read, an error, the daemon gone) prints nothing, and the terminal's dialog is all there is, as before.
 *
 * `answered` is the plugin's PostToolUse hook for AskUserQuestion. An answer typed in the terminal does not end the hook
 * holding the question (checked 26 Nov), so Claude Code's PostToolUse after every answer is what tells the daemon to take
 * the question off the bar and let the held `ask` go. As `asked`, it writes and never reads.
 *
 * As `asked`: the daemon's socket only, whose filesystem says the listener is this account's daemon (no TCP, so a folder
 * too long for a socket sends nothing), and no environment variable is sent: Orca puts ORCA_PAIRING_CODE and
 * ORCA_AGENT_SESSION_SPAWN_TOKEN in the same environment. Windows is out of this round: there both send nothing and the
 * dialog alone answers. Both exit 0 whatever happens: a PermissionRequest hook's exit 2 is a deny.
 */
import { request } from 'node:http'
import type { HeldQuestion } from '../core/deviceHookCalls.js'
import { localSocketRoute } from '../lib/localTransport.js'

/** A held question as the core takes it (core/deviceHookCalls.ts `QuestionHold`, less the id the core makes). */
export interface AskBody {
  engine: 'claude'
  sessionId: string
  cwd?: string
  questions: HeldQuestion[]
}

export interface AnsweredBody {
  engine: 'claude'
  sessionId: string
  answered: true
}

/** The daemon's reply to a hold, its status and its body as text; null for none (no socket, an error, the guard). */
export type HoldReply = { status: number; body: string } | null

export interface AskDeps {
  stdin: AsyncIterable<Buffer | string>
  /** Posts the body and holds the request until the daemon answers it or it ends. */
  hold(body: AskBody): Promise<HoldReply>
  /** One line on stdout: the decision, the only thing `ask` ever prints. */
  print(line: string): void
}

export interface AnsweredDeps {
  stdin: AsyncIterable<Buffer | string>
  /** Hands the body to the daemon, done once it is written or cannot be. */
  post(body: AnsweredBody): Promise<void>
}

/**
 * The core's bounds (core/deviceHookCalls.ts HELD_QUESTION_BOUNDS), kept here as asked.ts keeps observedHook's: the
 * hook's client loads nothing of the core, and a spec pins the two equal. Each text bound counts UTF-16 code units; a
 * body past any of them, or past bodyBytes of UTF-8, the core refuses whole.
 */
export const ASK_BOUNDS = {
  questions: 4, options: 4, question: 1024, header: 64, label: 200, description: 400, answer: 2000, sessionId: 128,
  cwd: 1024, bodyBytes: 16 * 1024,
} as const

/**
 * Claude Code ends the hook at its timeout, 600 s in hooks.json (the Max's recording cap), and the hook is this process
 * (hooks/ask execs it), so its socket closes and the daemon lets the question go. The guard only frees a client nothing
 * ended, as one whose Claude Code went without ending its hooks.
 */
export const ASK_HOLD_MS = 610_000
const MAX_STDIN_BYTES = 256 * 1024
/** Past every reply the core makes: four answers at their bound, each character escaped. */
const MAX_REPLY_BYTES = 64 * 1024
/** Claude Code goes on only once its PostToolUse hooks are done: the post never holds it longer. */
const WRITE_MS = 1_000
/** The shortest a question's text is cut to so the body fits: one character, a pair of code units at most. */
const MIN_QUESTION = 2
const TOOL = 'AskUserQuestion'
/** What the core refuses in a field (core/observedHook.ts `bounded`): every C0 control character, newlines too, and DEL. */
const CONTROL = /[\u0000-\u001f\u007f]/
const CONTROLS = /[\u0000-\u001f\u007f]/g

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** At most [max] code units, cut between characters: never between the two halves of one. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

/** A text as the core takes it: each control character a space, then cut to [max]. */
const clean = (text: string, max: number): string => cut(text.replace(CONTROLS, ' '), max)

/** A text the hook's input may leave out: a non-empty string, else nothing. */
const optional = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** The session's id as the core takes it whole: one cut would be another session's. */
const sessionOf = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' && value.length <= ASK_BOUNDS.sessionId && !CONTROL.test(value) ? value : null

/** The hook's input, or null for nothing to act on: too long, not JSON, not an object. */
async function readHookInput(stdin: AsyncIterable<Buffer | string>): Promise<Record<string, unknown> | null> {
  const parts: Buffer[] = []
  let bytes = 0
  for await (const chunk of stdin) {
    const part = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    bytes += part.length
    if (bytes > MAX_STDIN_BYTES) return null
    parts.push(part)
  }
  try {
    const input: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'))
    return isRecord(input) ? input : null
  } catch {
    return null
  }
}

/** One question of the tool's input as the core takes it, or null for one the bar could not ask. */
function heldQuestion(value: unknown): HeldQuestion | null {
  if (!isRecord(value) || !optional(value.question) || !Array.isArray(value.options)) return null
  const { options } = value
  if (options.length < 1 || options.length > ASK_BOUNDS.options) return null
  const held: HeldQuestion['options'] = []
  for (const option of options) {
    if (!isRecord(option) || !optional(option.label)) return null
    held.push({
      label: clean(option.label, ASK_BOUNDS.label),
      ...(optional(option.description) ? { description: clean(option.description, ASK_BOUNDS.description) } : {}),
    })
  }
  return {
    question: clean(value.question, ASK_BOUNDS.question),
    ...(optional(value.header) ? { header: clean(value.header, ASK_BOUNDS.header) } : {}),
    options: held,
    multiSelect: value.multiSelect === true,
  }
}

const fits = (body: AskBody): boolean => Buffer.byteLength(JSON.stringify(body)) <= ASK_BOUNDS.bodyBytes

/**
 * [body] within the core's bound in bytes, which the fields' bounds in code units do not keep: Vietnamese or CJK text at
 * them is some 40 KB. What the bar needs least goes first: the options' descriptions, then as little of each question's
 * text as fits, then the cwd (and the questions whole again); null when even that does not fit.
 */
function fitted(body: AskBody): AskBody | null {
  if (fits(body)) return body
  const bare: AskBody = { ...body, questions: body.questions.map((question) => ({ ...question, options: question.options.map(({ label }) => ({ label })) })) }
  const { cwd: _cwd, ...noCwd } = bare
  const cutTo = (from: AskBody, max: number): AskBody =>
    ({ ...from, questions: from.questions.map((question) => ({ ...question, question: cut(question.question, max) })) })
  for (const from of [bare, noCwd]) {
    if (fits(from)) return from
    if (!fits(cutTo(from, MIN_QUESTION))) continue
    // The body grows with the cut: the longest that fits lies between one that does and one that does not.
    let fit = MIN_QUESTION, over: number = ASK_BOUNDS.question
    while (over - fit > 1) {
      const mid = (fit + over) >> 1
      if (fits(cutTo(from, mid))) fit = mid
      else over = mid
    }
    return cutTo(from, fit)
  }
  return null
}

/**
 * What `ask` holds, and the tool's questions and their texts as stdin had them: those are what it prints, the body only
 * what the bar shows. Null for nothing to hold: another event or tool, or questions the bar could not ask.
 */
function askOf(input: Record<string, unknown>): { body: AskBody; questions: unknown[]; texts: string[] } | null {
  const { hook_event_name: event, tool_name: tool, tool_input: toolInput, cwd } = input
  const sessionId = sessionOf(input.session_id)
  if (event !== 'PermissionRequest' || tool !== TOOL || !sessionId || !isRecord(toolInput)) return null
  const { questions } = toolInput
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > ASK_BOUNDS.questions) return null
  const held = questions.map(heldQuestion)
  if (held.some((question) => question === null)) return null
  const texts = questions.map((question) => (question as { question: string }).question)
  // Each answer goes under its question's text: two of one text could not both be answered.
  if (new Set(texts).size !== texts.length) return null
  const body = fitted({
    engine: 'claude', sessionId,
    // The core refuses a held question with a cwd it cannot hold, and one cut would be another folder: left out.
    ...(typeof cwd === 'string' && cwd.length <= ASK_BOUNDS.cwd && !CONTROL.test(cwd) ? { cwd } : {}),
    questions: held as HeldQuestion[],
  })
  return body ? { body, questions, texts } : null
}

/** The daemon's answers when it gave one per question, each a non-empty string within the bound; else null. */
function answersOf(reply: HoldReply, count: number): string[] | null {
  if (!reply || reply.status !== 200) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(reply.body)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.answers) || parsed.answers.length !== count) return null
  const { answers } = parsed
  return answers.every((answer) => typeof answer === 'string' && answer !== '' && answer.length <= ASK_BOUNDS.answer)
    ? answers as string[] : null
}

/**
 * Holds the question and prints Claude Code's decision once, for the person's answer on the bar; exits 0 whatever
 * happens. The decision is allow with the questions as stdin had them and each answer under its question's own text,
 * uncut, as the hand check of 26 Nov showed Claude Code takes them (the spec's "Checked first").
 */
export async function runAsk(deps: AskDeps): Promise<0> {
  try {
    const input = await readHookInput(deps.stdin)
    const asked = input && askOf(input)
    if (!asked) return 0
    const answers = answersOf(await deps.hold(asked.body), asked.texts.length)
    if (!answers) return 0
    // From entries: a question whose text is __proto__ is a key of its own, never the object's prototype.
    const keyed = Object.fromEntries(asked.texts.map((text, i) => [text, answers[i]]))
    deps.print(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: { questions: asked.questions, answers: keyed } } },
    }))
  } catch {
    // Nothing printed: the terminal's dialog is still up.
  }
  return 0
}

/** Tells the daemon the session's question was answered, once, and exits 0 whatever happens. */
export async function runAnswered(deps: AnsweredDeps): Promise<0> {
  try {
    const input = await readHookInput(deps.stdin)
    const sessionId = input && input.tool_name === TOOL ? sessionOf(input.session_id) : null
    if (sessionId) await deps.post({ engine: 'claude', sessionId, answered: true })
  } catch {
    // The bar keeps the question until its hold ends: the answer in the app stands.
  }
  return 0
}

/**
 * The held post to the daemon's `/api/hook/question`, over its socket only: over the port anyone holding it while the
 * daemon restarts would hear the question and could answer it (audit H1). No write deadline, unlike `asked`: the hold is
 * the point, and it ends with the daemon's reply, the socket closing (the daemon gone, or this process ended by Claude
 * Code) or the guard.
 */
export function daemonHold(
  dataDir: string, port: number, platform: NodeJS.Platform = process.platform, guardMs = ASK_HOLD_MS,
): (body: AskBody) => Promise<HoldReply> {
  if (platform === 'win32') return async () => null
  return (body) => new Promise((resolve) => {
    const socketPath = localSocketRoute(dataDir, port, platform)
    if (!socketPath) { resolve(null); return }
    const payload = JSON.stringify(body)
    let open = true
    const done = (reply: HoldReply): void => {
      if (!open) return
      open = false
      clearTimeout(timer)
      req.destroy()
      resolve(reply)
    }
    const timer = setTimeout(() => done(null), guardMs)
    const req = request({
      socketPath, path: '/api/hook/question', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
    }, (res) => {
      const parts: Buffer[] = []
      let bytes = 0
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > MAX_REPLY_BYTES) done(null)
        else parts.push(chunk)
      })
      res.on('end', () => done({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8') }))
      // A reply cut short is no reply: after its end this does nothing.
      res.on('close', () => done(null))
      res.on('error', () => done(null))
    })
    req.on('error', () => done(null))
    req.end(payload)
  })
}

/**
 * The post that says the session's question was answered, as `asked` posts (asked.ts `daemonPost`): written, never
 * waited on past a second, and its answer never read.
 */
export function daemonAnswered(
  dataDir: string, port: number, platform: NodeJS.Platform = process.platform,
): (body: AnsweredBody) => Promise<void> {
  if (platform === 'win32') return async () => {}
  return (body) => new Promise((resolve) => {
    const socketPath = localSocketRoute(dataDir, port, platform)
    if (!socketPath) { resolve(); return }
    const payload = JSON.stringify(body)
    const req = request({
      socketPath, path: '/api/hook/question', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
    })
    // Written is done: the request is the kernel's, and the daemon reads it whole after this process has gone.
    const done = (): void => {
      clearTimeout(timer)
      req.destroy()
      resolve()
    }
    const timer = setTimeout(done, WRITE_MS)
    req.on('finish', done)
    req.on('error', done)
    req.end(payload)
  })
}
