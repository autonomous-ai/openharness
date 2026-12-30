/**
 * `harness device claude stop` and `harness device codex stop`: the plugin's Stop hook. A turn that ends on a question
 * to the person, while a dial is attached and the agent rang nothing, whoever is with it, is sent on once and asked to
 * decide: ring the dial with `harness device notify`, or end (docs/plans/2026-11-26-needs-you-right-design.md, Part 5).
 * A stop of an agent with open dial cards that has neither rung nor closed one this turn is reminded of them, at most
 * once in 30 minutes, so it closes each whose need is gone (docs/plans/2026-12-08-dial-needs-list-design.md): the
 * devices decide that and pick the cards; this prints what they answer.
 *
 * It reads five fields of the hook's input: `session_id`, `cwd`, `hook_event_name`, `stop_hook_active` and
 * `last_assistant_message`, and for Codex `transcript_path`, whose first line alone it reads. The answer and that line
 * never leave this process: they are not sent, logged, printed or kept. The devices get the engine, the session id and
 * two bits, whether the answer's tail asks and whether this is the second look (`stop_hook_active`).
 *
 * A session in the data folder (Harness's own one-shots), a headless run (`claude -p`, `codex exec`, Codex run as
 * another agent's MCP tool: nobody is there to ring) and an engine whose skill is not on tell the devices nothing. Every
 * other stop is reported, an ask or not: the devices hold an outside session's turn end for its report, once it has
 * reported, so the end is never told before a yes could stop it. The input's own checks come before any file is read
 * (Codex's rollout head, the skill's files), so malformed input or a Harness one-shot costs no read, and the devices
 * are asked last. Codex's headless sign is its rollout's first line: nothing in the hook's input or the environment
 * says `exec` (`permission_mode` is `bypass` under `exec`, and likely under a `--yolo` TUI too).
 *
 * Claude Code's hook also runs on `StopFailure`, a turn ended by an API error, whose output Claude Code ignores. On it
 * and on `Stop`, a last message that is a quota stop (`quotaStop`: it starts with the quota sentence and is short) is
 * reported first: only its kind, model and reset, with the engine and the session id (#5343). A `StopFailure` then ends:
 * it sends no nudge. Codex's quota stop reaches the dial by its failed-turn card, so its hook reports none.
 *
 * Both engines read what this prints as the stop's decision, so it prints its engine's line (`stopOutput`) or nothing:
 * any failure prints nothing, and it always exits 0.
 */
import { closeSync, readSync } from 'node:fs'
import { quotaStop, type QuotaReport } from '../cable/quotaStop.js'
import { NOTICE_SESSION } from '../lib/dialNotice.js'
import { reminderCards, reminderLine } from '../lib/dialReminder.js'
import { within } from '../lib/sessionSearch/externals/support.js'
import { hookInput } from './asked.js'
import { openRollout } from './codexTurn.js'

/** The person reads this too, so it claims nothing Harness does not know. */
export const DIAL_STOP_REASON = 'Harness: if your question needs the person, ring their dial with harness device notify, then end your turn. If not, just end your turn.'

/**
 * [line] as what [engine] reads from a Stop hook to work on, on one line. Claude Code shows a block to the person as a
 * problem, and the hook's additional context as plain text, and goes on with either. Codex gets the block: its Stop
 * output schema allows no other property (codex-rs/hooks/schema/generated/stop.command.output.schema.json), so it would
 * reject hookSpecificOutput. Every non-ASCII code unit is a `\uXXXX` escape: a card head is the agent's own text, and
 * on Windows both engines take the hook's output through PowerShell (`[Console]::Out.Write("$o")`, the plugin's
 * hooks.json and codex.json), which decodes it in the console's code page, so a Vietnamese or Japanese head under CP932
 * or CP936 would reach the agent garbled.
 */
export function stopOutput(engine: 'claude' | 'codex', line: string): string {
  const output = engine === 'claude'
    ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: line } })
    : JSON.stringify({ decision: 'block', reason: line })
  return output.replace(/[^\x00-\x7f]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/** Code points of the answer's end looked at: a question asked earlier in a long answer is not the turn's ask. */
export const ASK_TAIL_CHARS = 400

/** Whether the last ASK_TAIL_CHARS code points of [message] hold a question mark, ASCII or full-width. */
export function endsOnAsk(message: string): boolean {
  const tail = [...message].slice(-ASK_TAIL_CHARS).join('')
  return tail.includes('?') || tail.includes('？')
}

/** Whether this stop asks the person something: not the second look already, and an answer whose tail asks. */
export function asksOf(input: Record<string, unknown>): boolean {
  const message = input.last_assistant_message
  return input.stop_hook_active !== true && typeof message === 'string' && endsOnAsk(message)
}

/**
 * The devices' answer is waited for this long, its request included: past it the stop goes on. On Windows it starts
 * after the pipe's proof, which reads the process table first (bounded at WINDOWS_PS_TIMEOUT_MS).
 */
export const NUDGE_ANSWER_MS = 300

/**
 * Codex's first rollout line is about 22 KB (Codex 0.172.0), most of it its instructions: it is read within the bound
 * the session store reads that record in (engines/codex/sessionStore.ts).
 */
const ROLLOUT_HEAD_MAX_BYTES = 128 * 1024
const HEAD_CHUNK_BYTES = 16_384

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** The `source` of a Codex session nobody is at: `codex exec`, and Codex run as another agent's MCP tool. */
export const HEADLESS_SOURCES = new Set(['exec', 'mcp'])

/**
 * Whether the Codex rollout at [transcriptPath], a file of [codexHome]'s, is a headless run's: its first line is the
 * session's `session_meta`, whose `source` is one of HEADLESS_SOURCES. The path is the hook's input, so it is opened as
 * `codex asked` opens one (codexTurn.ts): a regular file inside the Codex home, never a link or a FIFO. False for
 * anything that cannot be read or does not say so, so a session is never taken for headless by mistake.
 */
export function codexHeadless(transcriptPath: unknown, codexHome: string): boolean {
  if (typeof transcriptPath !== 'string') return false
  const rollout = openRollout(transcriptPath, codexHome)
  if (!rollout) return false
  try {
    const head = Buffer.alloc(ROLLOUT_HEAD_MAX_BYTES)
    let length = 0
    let newline = -1
    while (newline < 0 && length < ROLLOUT_HEAD_MAX_BYTES) {
      const read = readSync(rollout.fd, head, length, Math.min(HEAD_CHUNK_BYTES, ROLLOUT_HEAD_MAX_BYTES - length), length)
      if (read === 0) break
      const found = head.subarray(length, length + read).indexOf(0x0a)
      if (found >= 0) newline = length + found
      length += read
    }
    if (newline < 0) return false
    const line: unknown = JSON.parse(head.subarray(0, newline).toString('utf8'))
    const source = isRecord(line) && line.type === 'session_meta' && isRecord(line.payload) ? line.payload.source : undefined
    return typeof source === 'string' && HEADLESS_SOURCES.has(source)
  } catch {
    return false
  } finally {
    closeSync(rollout.fd)
  }
}

export interface StopDeps {
  stdin: AsyncIterable<Buffer | string>
  dataDir: string
  engine: 'claude' | 'codex'
  /** Whether the session is a headless run, from the engine's own sign. */
  headless(input: Record<string, unknown>): boolean
  /** Whether the dial is set up for this engine: its plugin on, not removed, and Harness's skill in its home. */
  acts(): boolean
  /** The devices' answer to the report, or a status or null for none: bounded by NUDGE_ANSWER_MS. */
  ask(message: { type: 'nudge'; engine: 'claude' | 'codex'; sessionId: string; ask: boolean; again: boolean }): Promise<Record<string, unknown> | number | null>
  /** Claude Code's alone: a quota stop told to the devices, bounded by NUDGE_ANSWER_MS; its answer is not read. */
  report?(message: QuotaReport): Promise<unknown>
  /** The clock a reset is read against, Claude Code's alone with `report`. */
  now?(): number
  out(line: string): void
}

const ANSWER_KEYS = new Set(['nudge', 'cards'])

/**
 * What this stop works on, from the devices' answer: DIAL_STOP_REASON on [ask] and a yes, the reminder on cards, both
 * joined by one space, or '' to let the stop go on. The answer is another process's, maybe of another version: anything
 * but `{ nudge }` or `{ nudge, cards }` whose cards read (a key it does not know, a card it cannot check), a status or
 * none gives '', so a version apart prints at worst nothing, never a wrong line.
 */
export function stopLine(answer: Record<string, unknown> | number | null, ask: boolean): string {
  if (!isRecord(answer) || typeof answer.nudge !== 'boolean' || !Object.keys(answer).every((key) => ANSWER_KEYS.has(key))) return ''
  const cards = 'cards' in answer ? reminderCards(answer.cards) : null
  if ('cards' in answer && !cards) return ''
  const parts = ask && answer.nudge ? [DIAL_STOP_REASON] : []
  if (cards) parts.push(reminderLine(cards))
  return parts.join(' ')
}

export async function runStop(deps: StopDeps): Promise<0> {
  try {
    const input = await hookInput(deps.stdin)
    const sessionId = input?.session_id
    const cwd = input?.cwd
    if (!input || typeof sessionId !== 'string' || !NOTICE_SESSION.test(sessionId)) return 0
    if (typeof cwd !== 'string' || within(deps.dataDir, cwd)) return 0
    if (deps.headless(input) || !deps.acts()) return 0
    await reportQuota(input, sessionId, deps)
    if (input.hook_event_name === 'StopFailure') return 0
    const ask = asksOf(input)
    const answer = await deps.ask({ type: 'nudge', engine: deps.engine, sessionId, ask, again: input.stop_hook_active === true })
    const line = stopLine(answer, ask)
    if (line) deps.out(stopOutput(deps.engine, line))
  } catch {
    // Nothing printed: the turn ends as it would without Harness.
  }
  return 0
}

/** Tells the devices of a Claude Code quota stop: the recognizer's fields alone, never the message. A report that fails
 *  is dropped, so the stop's nudge still goes. */
async function reportQuota(input: Record<string, unknown>, sessionId: string, deps: StopDeps): Promise<void> {
  const message = input.last_assistant_message
  if (deps.engine !== 'claude' || !deps.report || !deps.now || typeof message !== 'string') return
  const stop = quotaStop(message, deps.now())
  if (!stop) return
  try {
    await deps.report({ type: 'quota', engine: 'claude', sessionId, ...stop })
  } catch {
    // The devices hear no row; the stop goes on as it would without one.
  }
}
