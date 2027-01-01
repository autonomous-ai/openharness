/**
 * One of Chief's three minds: a headless Claude Code on Chief's own model, or on a smarter one, with Chief's own system prompt and
 * its own tools alone. It reads none of the person's Claude Code: not its settings, sign-in, plugins or history.
 *
 * What was measured on Claude Code 2.1.358, and why each flag is there:
 * - `--bare` reads no keychain, hooks, plugins or CLAUDE.md, and leaves out the block about this computer ("# Environment",
 *   how to use curl) that otherwise goes to the model in the middle of the conversation. Start to first request: 110 ms.
 * - A turn costs 3 to 5 ms beyond the model's own time, so a session held open is as fast as the API.
 * - `interrupt` on stdin ends a turn within 2 ms, in the middle of an answer or of a tool, and the conversation goes on. What it
 *   had written stays in it, and the next question is at the model 17 ms later.
 */
import type { ChildProcess } from 'node:child_process'
import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { EngineStatus } from '../engine.js'
import { accountHome } from '../../lib/accountHome.js'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, secureStateDirectory } from '../../lib/secureState.js'
import { shellSingleQuote } from '../../lib/shellQuote.js'
import { spawnTied } from '../../lib/tied.js'
import { windowsProgram, type Program } from '../../lib/windows/program.js'
import { KEY_HELPER_TTL_MS } from '../model.js'
import type { Log, ModelAccess, Step, Trace } from '../types.js'
import { PASS } from './door.js'
import type { ToolAccess } from './tools.js'

/** Think reads all that the agents write and keeps the notes, Talk speaks with the person, and Ideas thinks up what nobody asked for. */
export type Mind = 'think' | 'talk' | 'ideas'

export interface SessionOptions {
  /** Whose it is: its own files and its log lines go by it. */
  name: Mind
  /** Its whole system prompt: Claude Code's own is not sent. */
  system: string
  /** From `ToolServer.access(name)`: the only tools it has. */
  tools: ToolAccess
  /** [pass]: the key of its way there, where that is one of Chief's own (door.ts). */
  model: ModelAccess & { pass?: string }
  /** Chief's own for this account; its files go in `claude/`. */
  folder: string
  log: Log
  /** The same private installation for all three minds. */
  engine?: { file(): string | undefined; status(): EngineStatus; absent?: Promise<void>; ready?: Promise<void>; using?(file: string): { answered(): void; close(): void } }
  /** A new session has taken the place of one that was full or died: the next `ask` is the first thing it hears. */
  onFresh?: () => void
  /** Once its conversation is longer than this many tokens, a new one takes its place. With 0 each turn has one of its own. */
  holds?: number
  /** Longer than this, and a shorter one is made ready beside it (`ahead`). */
  renews?: number
  /** A talk is on: a new conversation has no cache and is slow to its first word, so one that grew past [holds] is replaced only
   *  once the talk is over (`between`, or the next turn out of a talk). */
  midway?: () => boolean
  /** How many tokens it may think before it answers; it does not when left out. */
  thinks?: number
  /** What a turn waits for before it is given: nothing, when undefined. */
  waits?: () => Promise<void> | undefined
  /** Told of each turn whether the model took our key (reach.ts). */
  took?: (is: boolean) => void
  trace?: Trace
}

/** What it calls in one message of its own. Claude Code runs them one after another, and the first while the next is still being written (measured with
 *  2.1.358, 2026-12-30). */
export interface Calls {
  all: Array<{ name: string; input: unknown }>
  /** The message is written to its end: no more come. */
  whole: Promise<void>
  /** So many of them were run, or are. */
  begun: number
  /** So many of them have their answer, and who waits for that is told of each. */
  over?: number
  onOver?: () => void
}

export interface AskOptions {
  /** From the moment it is asked. */
  timeoutMs?: number
  /** Aborted, the turn is stopped and `ask` rejects at once. */
  signal?: AbortSignal
  /** How its answer has to begin. */
  begins?: Begins
  /** What it has written so far, each time it writes more. [besideTool]: it calls a tool in the same breath, whose answer it
   *  has not seen yet: "Sent. Site opens it now." */
  onText?: (soFar: string, besideTool: boolean) => void
  /** All it has thought and written so far in this answer, for someone who watches. */
  onWords?: (soFar: string) => void
  /** It begins a message, and again at each call in it: what it calls in that, which grows. */
  onCalls?: (calls: Calls) => void
}

/**
 * It thinks in writing where it is not given room to think, up to the 1,000 tokens it may write, and is then told to go on: in six of
 * the 68 answers of a day, "Let me look." and up to sixteen seconds of nothing (2026-12-29).
 */
export interface Begins {
  /** Whether what it wrote so far is what it thinks: `before` any answer, or `after` it. */
  strays(soFar: string): 'before' | 'after' | undefined
  /** What it is told then, once: the answer alone. */
  else: string
  /** What it is told where it calls [tool] though that is no use any more: twelve seconds of nothing, as each of five searches was refused
   *  and it began the next (the owner's own question, played anew on 2026-12-30). */
  vain?(tool: string): string | undefined
  /** It was stopped, and told so. */
  told?: (why: 'thoughts' | 'vain') => void
}

/** A turn as the person may watch it (Step): all the model thought, called and wrote, not its last words alone. */
export type Run = NonNullable<Step['runs']>[number]

export interface Reply {
  text: string
  /** What the conversation now holds. */
  tokens: number
  run?: Run
}

/**
 * Why there is no reply. `model`: the model answered with an error, or could not be reached; `crashed`: Claude Code ended
 * in the middle of it, or ends each time it is started; `missing`: setup has yet to finish; `refused`: the model
 * server does not take our key (401, 403).
 */
export type SessionFailure = 'cancelled' | 'timeout' | 'model' | 'refused' | 'crashed' | 'missing' | 'closed'

export class SessionFailed extends Error {
  /** [given]: the conversation holds the question, though it has no answer. [run]: what there was of one. */
  constructor(readonly kind: SessionFailure, readonly given = false, readonly run?: Run, readonly setup?: EngineStatus) { super(`the session gave no reply: ${kind}`) }
}

export interface Session {
  /** Setup may run alongside listening. The first usable version ends the wait. */
  setup?(): EngineStatus | undefined
  /** It is not on this computer yet, and has to be fetched. */
  absent?: Promise<void>
  ready?: Promise<void>
  /** One turn at a time, in the order asked. Rejects with SessionFailed. */
  ask(text: string, options?: AskOptions): Promise<Reply>
  /** A talk is over: a conversation that grew past what it holds is replaced now. */
  between?(): void
  /** Nobody is being answered, and nothing waits for their word. Is the conversation a long one, a short one is made ready beside it: it is told [first]'s text, and takes its place as soon as it
   *  has read that, where nobody has asked anything since and it is so still ([isStill]). Otherwise it is let go, and the long one goes on. */
  ahead?(first: () => { text: string; taken(): void }, isStill: () => boolean): void
  /** One is being made ready. */
  isAhead?(): boolean
  close(): Promise<void>
}

/** The model holds 262,144 tokens, and the longest that is told at once is 60,000. */
const HOLDS = 150_000
const ASK_MS = 60_000
/** A conversation that is made ready beside another has so long to read what it is told, and after each one the next is made no sooner than that. */
const AHEAD_MS = 10_000, AGAIN_MS = 60_000
/** An interrupted turn ends in milliseconds. One that has not by then is stuck, and so is its process. */
const STOP_MS = 3_000
const CLOSE_MS = 2_000
/** Less is no wait, but a computer that is busy. */
const WAITED_MS = 10
/** This many deaths in this long, and it is not started again until one of them is that old. */
const DEATHS = 5
const DEATHS_MS = 5 * 60_000
/** Failures in a row that a new conversation may mend: one the model cannot read stays broken. */
const FAILURES = 2
const DAY_MS = 24 * 60 * 60_000, KEEP_MS = 7 * DAY_MS
/** Past the devices' own bound on a delivery, so `decide` hears what became of it. */
const TOOL_MS = 130_000

/** What of this process's environment Claude Code is not given: the person's own account and settings for it. Their key
 *  would win over the helper's, and be sent to our relay. In any case, as Windows reads a name in any. */
const THEIRS = /^(?:ANTHROPIC_|CLAUDE|MCP_|OTEL_|DISABLE_|ENABLE_|MAX_|API_TIMEOUT|NODE_OPTIONS$|NO_PROXY$)/i

/** Where a program keeps its files, before its home. They would lead Claude Code out of Chief's folder. */
const PLACES = ['XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']

function environment({ model, tools, thinks = 0 }: SessionOptions, home: string): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(Object.entries(process.env).filter(([key]) => !THEIRS.test(key) && !PLACES.includes(key)))
  const direct = [process.env.NO_PROXY ?? process.env.no_proxy, '127.0.0.1', 'localhost'].filter(Boolean).join(',')
  return {
    ...kept,
    // Its tools are on this computer: never through the person's proxy.
    NO_PROXY: direct, no_proxy: direct,
    CLAUDE_CONFIG_DIR: home,
    // It keeps logs of its tools where the computer keeps caches, by the home: a line of a talk may stand in them.
    ...(process.platform === 'win32' ? { LOCALAPPDATA: home } : { HOME: home }),
    ANTHROPIC_BASE_URL: model.baseUrl,
    ...(model.pass && { ANTHROPIC_CUSTOM_HEADERS: `${PASS}: ${model.pass}` }),
    ANTHROPIC_MODEL: model.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model.model,
    CLAUDE_CODE_API_KEY_HELPER_TTL_MS: String(KEY_HELPER_TTL_MS),
    CHIEF_TOOLS_TOKEN: tools.token,
    MCP_TOOL_TIMEOUT: String(TOOL_MS),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    // On 99 real moments (2026-12-29) this model caught 41 of 44 decisions thinking and 33 not, and takes seconds more to
    // answer the person. In the body itself: for a model Claude Code does not know, 0 alone leaves the field out, and what a
    // server does then is its own affair.
    MAX_THINKING_TOKENS: String(thinks),
    CLAUDE_CODE_EXTRA_BODY: JSON.stringify(thinks ? { thinking: { type: 'enabled', budget_tokens: thinks } } : { thinking: { type: 'disabled' }, temperature: 0.3 }),
    CLAUDE_CODE_EFFORT_LEVEL: 'unset',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(thinks ? thinks + 8_000 : 1_000),
    CLAUDE_CODE_MAX_RETRIES: '2',
    // Only what every server of this format reads: no deferred tools, no fields of a trial, no line of ours ahead of the
    // prompt, which would keep the server from using what it already read of the conversation.
    ENABLE_TOOL_SEARCH: 'false',
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
    CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
    // A new session with the page takes its place; a summary of its own would cost a minute and lose the numbers.
    DISABLE_COMPACT: '1',
  }
}

function launch(options: SessionOptions, home: string): Program | null {
  // Only isolated test sessions run without Chief's installer.
  const file = options.engine ? options.engine.file() : process.env.HARNESSD_TEST_CHIEF_CLAUDE
  if (!file) return null
  const env = environment(options, home)
  // The key is found from the person's home, which Claude Code is not given. Windows' own account names it there.
  const theirs = [['HOME', accountHome()], ...PLACES.map((name) => [name, process.env[name]])].flatMap(([name, value]) => (value ? [`${name}=${shellSingleQuote(value)}`] : []))
  const helper = process.platform === 'win32' ? options.model.keyHelper : [...theirs, options.model.keyHelper].join(' ')
  const prompt = join(home, 'system.md')
  secureStateDirectory(home)
  atomicWriteFile(prompt, options.system, 'cache')
  const args = [
    // Nothing of a talk is kept on the disk by Claude Code: no session is ever taken up again.
    '--bare', '-p', '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--setting-sources', '', '--settings', JSON.stringify({ apiKeyHelper: helper }),
    '--tools', '', '--disable-slash-commands', '--no-chrome', '--permission-mode', 'dontAsk',
    '--strict-mcp-config', '--allowedTools', 'mcp__chief',
    // The token is named here and lives in the environment: any account of this computer can list a process's arguments.
    '--mcp-config', JSON.stringify({ mcpServers: { chief: { type: 'http', url: options.tools.url, headers: { Authorization: 'Bearer ${CHIEF_TOOLS_TOKEN}' } } } }),
    '--model', options.model.model, '--system-prompt-file', prompt,
  ]
  return process.platform === 'win32' ? { env, ...windowsProgram(file, args, { environment: env }) } : { file, args, env }
}

/** Its past conversations and its tools' logs, which Claude Code writes in its folder: a week of them. */
function forgetOld(home: string): void {
  for (const root of ['projects', join('Library', 'Caches'), '.cache', 'claude-cli-nodejs']) forgetIn(join(home, root))
}
function forgetIn(root: string): void {
  try {
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      const file = join(entry.parentPath, entry.name)
      if (entry.isFile() && Date.now() - statSync(file).mtimeMs > KEEP_MS) rmSync(file, { force: true })
    }
  } catch { /* none yet, or one that went meanwhile */ }
}

/** Chief's own tools by their plain names. */
const toolName = (name: unknown): string => String(name).replace(/^mcp__chief__/, '')

const FIELDS = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'] as const
type Counts = Partial<Record<typeof FIELDS[number], number>>
const tokensOf = (counts: Counts | undefined): number => FIELDS.reduce((sum, field) => sum + (counts?.[field] ?? 0), 0)

/** The stream may repeat the running counts in a delta or in the result. Only distinct requests add up. */
function count(into: Counts, source: Counts | undefined, add = false): void {
  for (const field of FIELDS) {
    const n = source?.[field]
    if (n === undefined || !Number.isSafeInteger(n) || n < 0) continue
    const had = into[field] ?? 0
    into[field] = add ? had + n : Math.max(had, n)
  }
}

function usageOf({ prior, current }: Turn): Run['usage'] {
  const all = { ...prior }
  count(all, current, true)
  const { input_tokens: input, cache_creation_input_tokens: created, cache_read_input_tokens: hit, output_tokens: written } = all
  if (input === undefined && created === undefined && hit === undefined && written === undefined) return undefined
  return {
    ...(hit !== undefined && { hit }),
    ...((input !== undefined || created !== undefined) && { missed: (input ?? 0) + (created ?? 0) }),
    ...(written !== undefined && { written }),
  }
}

interface Turn {
  /** What was used in this turn, across any tool calls, and in the latest request alone. */
  prior: Counts
  current: Counts
  text: string
  onText?: AskOptions['onText']
  onWords?: (soFar: string) => void
  onCalls?: AskOptions['onCalls']
  begins?: Begins
  /** It thought in writing, and is stopped for that; and how often it was. */
  strays?: 'before' | 'after'
  /** It was stopped at a tool that is no use any more, and is told this. */
  vain?: string
  strayed: number
  /** All it thought and wrote so far, kept for [onWords] alone. */
  live: string
  isNew?: boolean
  /** What it writes now stands beside a tool call. */
  usesTool: boolean
  /** Its reply was given or refused. A turn stopped early stays Claude Code's until it says the turn is over. */
  settled: boolean
  settle(outcome: Reply | SessionFailure): void
  /** When Claude Code was given it, 0 while it waits its turn, and when it wrote its first word. */
  since: number
  /** When it was asked for. */
  at: number
  first?: number
  said: string
  thought: string[]
  wrote: string[]
  tools: NonNullable<Run['tools']>
  /** The message that it writes now: what it calls in it, and what is done as it is whole. */
  message?: { calls: Calls; over: () => void }
  /** Tools called and not answered yet, by the call's id. */
  calls: Map<string, { name: string; in: string; at: number }>
}

interface Claude { child: ChildProcess; tokens: number; letters: number; /** As its last turn was over. */ held: number; file?: string; answered?: () => void }
/** What a server that counts no tokens holds: about three letters each, in any language. */
const heldBy = ({ tokens, letters }: Claude): number => Math.max(tokens, Math.round(letters / 3))

export function openSession(options: SessionOptions): Session {
  const { name, log, onFresh, holds = HOLDS } = options
  const home = join(options.folder, 'claude', name)
  const waiting: Turn[] = []
  let claude: Claude | null = null
  let turn: Turn | null = null
  let stuck: NodeJS.Timeout | undefined
  let deaths: number[] = []
  let failures = 0
  let closed = false
  let missing = false
  /** It grew past what it holds in the middle of a talk. */
  let full = false
  let forgotAt = -Infinity

  /** Those told to end that have not yet. One that is stuck hears no SIGTERM. */
  const ending = new Set<Promise<void>>()
  const end = (child: ChildProcess): void => {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return
    const ended = new Promise<void>((done) => {
      const kill = setTimeout(() => child.kill('SIGKILL'), CLOSE_MS)
      child.once('exit', () => { clearTimeout(kill); done() })
      child.stdin?.end()
      child.kill()
    }).finally(() => { ending.delete(ended) })
    ending.add(ended)
  }

  const write = (to: Claude, line: unknown): void => { to.child.stdin?.write(`${JSON.stringify(line)}\n`) }

  /** The one that is made ready beside [claude], and until when no other is. */
  let beside: { its: Claude; counts: Counts; since: number; late: NodeJS.Timeout; taken(): void; isStill(): boolean } | undefined, notBefore = 0
  const letGo = (why: string): void => {
    if (!beside) return
    const { its, since, late } = beside
    beside = undefined
    clearTimeout(late)
    notBefore = Date.now() + AGAIN_MS
    end(its.child)
    log(`${name}: a shorter conversation was let go after ${Date.now() - since} ms (${why})`)
  }
  const hearBeside = (line: string): void => {
    let message: any
    try { message = JSON.parse(line) } catch { return }
    const { its, counts, since, late, taken, isStill } = beside!, event = message.type === 'stream_event' ? message.event : undefined
    if (event?.type === 'message_start' || event?.type === 'message_delta') {
      count(counts, event.message?.usage ?? event.usage)
      its.tokens = tokensOf(counts)
    // It is asked for nothing: what it would do is not done.
    } else if (event?.content_block?.type === 'tool_use') letGo('it called a tool')
    else if (message.type === 'assistant') its.letters += JSON.stringify(message.message?.content ?? '').length
    else if (message.type === 'result') {
      if (message.is_error === true) return letGo('the model failed')
      if (turn || waiting.length || !isStill()) return letGo('something waits for their word')
      const old = claude
      beside = undefined
      clearTimeout(late)
      claude = its
      notBefore = Date.now() + AGAIN_MS
      its.held = heldBy(its)
      full = false
      if (old) end(old.child)
      log(`${name}: a shorter conversation goes on, ${its.held} tokens held for ${old?.held ?? 0}, ready after ${Date.now() - since} ms`)
      taken()
    }
  }

  /** [isBeside]: it is made ready beside the one that there is. */
  const start = (isBeside = false): Claude | undefined => {
    if (!isBeside) letGo('the long one is replaced')
    deaths = deaths.filter((at) => Date.now() - at < DEATHS_MS)
    if (closed || deaths.length >= DEATHS) return undefined
    let child: ChildProcess
    try {
      const program = launch(options, home)
      if (!program) {
        if (!missing) log(`${name}: waiting for Chief's own program`)
        missing = true
        return undefined
      }
      missing = false
      if (Date.now() - forgotAt > DAY_MS) { forgotAt = Date.now(); forgetOld(home) }
      // One that Windows blocks is thrown here, and is no `error` of the child's.
      child = spawnTied(program.file, program.args, { cwd: home, env: program.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      log(`${name}: Claude Code could not be started: ${errorKind(error)}`)
      deaths.push(Date.now())
      return undefined
    }
    const file = options.engine?.file()
    const started: Claude = { child, tokens: 0, letters: options.system.length, held: 0, file }
    if (file && options.engine?.using) {
      const using = options.engine.using
      child.once('spawn', () => {
        const used = using(file)
        started.answered = used.answered
        child.once('close', used.close)
      })
    }
    if (!isBeside) claude = started
    let gone = false
    const ended = (why: string): void => {
      if (gone) return
      gone = true
      if (beside?.its === started) return letGo(`it ended by itself: ${why}`)
      if (claude !== started) return
      claude = null
      clearTimeout(stuck)
      if (closed) return
      deaths.push(Date.now())
      log(`${name}: Claude Code ended by itself (${why}), ${deaths.length} in 5 minutes${deaths.length >= DEATHS ? ': not started again for now' : ''}`)
      const lost = turn
      turn = null
      const again = start()
      options.trace?.({ kind: 'fault', title: `${name === 'talk' ? 'Talk' : 'Think'}: Claude Code ended by itself`, code: [`it ended with ${why}`, again ? 'started again, and told everything anew' : 'not started again for a few minutes: it ends each time'] })
      onFresh?.()
      lost?.settle('crashed')
      next()
    }
    child.once('error', (error) => ended(errorKind(error)))
    child.once('exit', (code, signal) => ended(signal ?? `exit ${code}`))
    // A write to one that has just died is told by its exit.
    child.stdin?.on('error', () => { /* its exit follows */ })
    // Read and dropped: it can quote the conversation, and a full pipe would stop it.
    child.stderr?.resume()
    if (child.stdout) createInterface({ input: child.stdout }).on('line', (line) => { if (claude === started) hear(started, line); else if (beside?.its === started) hearBeside(line) })
    return started
  }

  /** A new conversation in place of this one. */
  const replace = (): void => {
    full = false
    const old = claude
    claude = null
    if (old) end(old.child)
    start()
    onFresh?.()
  }

  /** What it thinks and writes, each block of it on a line of its own. */
  const grew = (of: Turn, more: string): void => {
    if (!of.onWords) return
    of.live += of.isNew && of.live ? `\n${more}` : more
    of.isNew = false
    of.onWords(of.live)
  }
  const hear = (from: Claude, line: string): void => {
    let message: any
    try { message = JSON.parse(line) } catch { return }
    if (message.type === 'stream_event') {
      const event = message.event
      if (turn && (event?.type === 'message_start' || event?.type === 'content_block_start')) turn.isNew = true
      if (event?.type === 'message_start' || event?.type === 'message_delta') {
        if (!turn) return
        if (event.type === 'message_start') {
          count(turn.prior, turn.current, true)
          turn.current = {}
          turn.said = ''
          turn.usesTool = false
          beginMessage(turn)
        } else if (event.delta?.stop_reason) turn.message?.over()
        count(turn.current, event.type === 'message_start' ? event.message?.usage : event.usage)
        // The conversation holds only the last request, not the sum of all the times it was read.
        from.tokens = tokensOf(turn.current)
      } else if (event?.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
        if (turn) turn.usesTool = true
        const vain = !turn || turn.settled || turn.strays ? undefined : turn.begins?.vain?.(toolName(event.content_block.name))
        if (vain !== undefined) {
          log(`${name}: it went on with a tool that was of no more use, and was stopped after ${Date.now() - turn!.since} ms`)
          Object.assign(turn!, { strays: 'before', vain })
          interrupt(from)
        }
      } else if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && turn && !turn.settled && !turn.strays) {
        turn.first ??= Date.now()
        turn.said += event.delta.text
        turn.onText?.(turn.said, turn.usesTool)
        grew(turn, event.delta.text)
        // Beside a tool it has done something: that is heard whole.
        const strays = turn.settled || turn.usesTool ? undefined : turn.begins?.strays(turn.said)
        if (strays) {
          log(`${name}: it thought in writing, and was stopped after ${Date.now() - turn.since} ms`)
          turn.strays = strays
          interrupt(from)
        }
      } else if (event?.delta?.type === 'thinking_delta' && turn && !turn.settled) grew(turn, event.delta.thinking)
    } else if (message.type === 'assistant' || message.type === 'user') {
      from.letters += JSON.stringify(message.message?.content ?? '').length
      if (turn && Array.isArray(message.message?.content)) for (const block of message.message.content) keepBlock(turn, block)
    } else if (message.type === 'system' && message.subtype === 'api_retry' && (message.error_status === 401 || message.error_status === 403)) {
      // Told 2.3 s after the ask, with as long again of tries to come (measured with Claude Code 2.1.358).
      if (turn && !turn.settled) {
        // What was refused stands in the conversation, and would be with every turn after it: a new one takes its place.
        log(`${name}: the model server refused a turn (${message.error_status})`)
        failures = FAILURES
        options.took?.(false)
        stop(turn, 'refused')
      }
    } else if (message.type === 'result') {
      over(from, message)
    }
  }

  const beginMessage = (of: Turn): void => {
    of.message?.over()
    let over!: () => void
    const calls: Calls = { all: [], whole: new Promise<void>((done) => { over = done }), begun: 0 }
    of.message = { calls, over }
    of.onCalls?.(calls)
  }
  /** A whole block of a turn, for its Run. */
  const keepBlock = (of: Turn, block: any): void => {
    if (block?.type === 'thinking' && block.thinking) of.thought.push(block.thinking)
    else if (block?.type === 'text' && block.text) of.wrote.push(block.text)
    else if (block?.type === 'tool_use') {
      of.calls.set(block.id, { name: toolName(block.name), in: JSON.stringify(block.input ?? {}), at: Date.now() })
      if (of.message) {
        of.message.calls.all.push({ name: toolName(block.name), input: block.input ?? {} })
        of.onCalls?.(of.message.calls)
      }
    }
    else if (block?.type === 'tool_result') {
      const call = of.calls.get(block.tool_use_id)
      if (!call) return
      of.calls.delete(block.tool_use_id)
      const out = typeof block.content === 'string' ? block.content : (block.content ?? []).map((part: any) => part?.text ?? '').join('\n')
      of.tools.push({ name: call.name, in: call.in, out, ms: Date.now() - call.at })
    }
  }
  const runOf = (of: Turn, more: Partial<Run> = {}): Run => ({
    ...(of.thought.length && { thought: of.thought.join('\n') }), tools: of.tools, out: of.wrote.join('\n') || of.said, ms: of.since ? Date.now() - of.since : 0,
    ...(of.since - of.at > WAITED_MS && { waited: of.since - of.at }), ...(of.first && { first: of.first - of.since }), usage: usageOf(of), ...more,
  })

  /** Claude Code said the turn is over, answered or not. */
  const over = (from: Claude, result: any): void => {
    clearTimeout(stuck)
    const done = turn
    turn = null
    if (!done) return
    // Some relays report the counts only in the final result, for the turn as a whole.
    count(done.prior, done.current, true)
    done.current = {}
    count(done.prior, result.usage)
    const usage = usageOf(done)
    const reported = usage ? ' ' + Object.entries(usage).map(([key, n]) => `${key}=${n}`).join(' ') : ''
    // A server that counts no tokens still fills.
    const tokens = from.held = heldBy(from)
    const took = Date.now() - done.since
    if (done.settled && reported) log(`${name}: stopped after ${took} ms${reported}`)
    if (done.strays && !done.settled) {
      const { strays, begins, vain } = done
      if (strays === 'before' && done.strayed++ === 0 && claude === from) {
        Object.assign(done, { strays: undefined, vain: undefined, said: '', usesTool: false, first: undefined })
        turn = done
        begins!.told?.(vain === undefined ? 'thoughts' : 'vain')
        // What is told may have ended it.
        if (!done.settled) give(from, vain ?? begins!.else)
        else turn = null
        return turn ? undefined : next()
      }
      failures = 0
      options.took?.(true)
      if (reported) log(`${name}: stopped after ${took} ms${reported}`)
      done.settle({ text: strays === 'after' ? done.said : '', tokens, run: runOf(done, { tokens, ...(strays === 'before' && { strayed: true }) }) })
    }
    if (!done.settled) {
      const failed = result.is_error === true || typeof result.result !== 'string'
      failures = failed ? failures + 1 : 0
      if (!failed) {
        options.took?.(true)
        if (result.result.trim()) from.answered?.()
      }
      log(failed ? `${name}: the model failed after ${took} ms (${String(result.terminal_reason ?? result.subtype).slice(0, 40)})${reported}`
        : `${name}: answered in ${took} ms, first word ${done.first ? done.first - done.since : took} ms, ${done.tools.length} tools, ${tokens} tokens held${reported}`)
      done.settle(failed ? 'model' : { text: result.result, tokens, run: runOf(done, { tokens }) })
    }
    if (failures >= FAILURES || result.terminal_reason === 'prompt_too_long') {
      failures = 0
      replace()
    } else if (tokens > holds) full = true
    if ((full || changed()) && !options.midway?.()) replace()
    next()
  }

  /** A newer program is there. It takes over between two turns: what is asked was written for the conversation that is. */
  const changed = (): boolean => !!claude && claude.file !== options.engine?.file()
  /** At each start its program is looked for, and read whole: a second or two, which a turn waits for. Once, whatever is found. */
  let looked: Promise<void> | undefined = options.engine?.status() === 'checking' ? Promise.race([options.engine.ready, options.engine.absent]).then(() => { looked = undefined }) : undefined
  const next = (): void => {
    if (turn || closed || !waiting.length) return
    if (full && !options.midway?.()) replace()
    const wait = looked ?? options.waits?.()
    if (wait) return void wait.then(next)
    const asked = waiting.shift()!
    if (!claude && !start()) {
      asked.settle(missing ? 'missing' : 'crashed')
      return next()
    }
    turn = asked
    asked.since = Date.now()
    give(claude!, asked.text)
  }
  const give = (to: Claude, text: string): void => {
    to.letters += text.length
    write(to, { type: 'user', message: { role: 'user', content: text } })
  }
  /** What it writes is not wanted: Claude Code is told to stop, and has a moment to. */
  const interrupt = (at: Claude): void => {
    write(at, { type: 'control_request', request_id: `stop-${Date.now()}`, request: { subtype: 'interrupt' } })
    clearTimeout(stuck)
    stuck = setTimeout(() => {
      log(`${name}: a stopped turn did not end; Claude Code is started again`)
      const lost = turn
      turn = null
      if (claude === at) replace()
      lost?.settle('crashed')
      next()
    }, STOP_MS)
  }

  /** Its reply is no longer wanted. */
  const stop = (asked: Turn, why: SessionFailure): void => {
    if (asked.settled) return
    asked.settle(why)
    // One that never began is held no longer: while the program is fetched, Think asks again and again.
    const at = waiting.indexOf(asked)
    if (at >= 0) waiting.splice(at, 1)
    // One that is stopped for what it wrote ends by that.
    if (turn === asked && claude && !asked.strays) interrupt(claude)
  }

  start()
  // Warm the session when setup finishes, without replaying any turn that already failed.
  if (missing) void options.engine?.ready?.then(() => { if (!closed && !claude && options.engine?.file()) start() })

  return {
    setup: () => options.engine?.file() ? undefined : options.engine?.status(),
    absent: options.engine?.absent,
    ready: options.engine?.ready,
    between() { if ((full || changed()) && !turn && !closed) replace() },
    ahead(first, isStill) {
      if (beside || turn || waiting.length || closed || !claude || claude.held <= (options.renews ?? Infinity) || Date.now() < notBefore) return
      const { text, taken } = first(), its = start(true)
      if (!its) return
      beside = { its, counts: {}, since: Date.now(), late: setTimeout(() => letGo('it was not ready in time'), AHEAD_MS).unref(), taken, isStill }
      give(its, text)
    },
    isAhead: () => beside !== undefined,
    ask(text, { timeoutMs = ASK_MS, signal, onText, onWords, onCalls, begins } = {}) {
      return new Promise<Reply>((resolve, reject) => {
        const asked: Turn = {
          text, onText, onWords, onCalls, begins, prior: {}, current: {}, strayed: 0, live: '', usesTool: false, settled: false, since: 0, at: Date.now(), said: '', thought: [], wrote: [], tools: [], calls: new Map(),
          settle(outcome) {
            if (asked.settled) return
            asked.settled = true
            clearTimeout(timer)
            signal?.removeEventListener('abort', cancel)
            if (typeof outcome === 'string') reject(new SessionFailed(outcome, asked.since > 0, asked.since > 0 ? runOf(asked, { failed: outcome }) : undefined, outcome === 'missing' ? options.engine?.status() : undefined))
            else resolve(outcome)
          },
        }
        const cancel = (): void => stop(asked, 'cancelled')
        const timer = setTimeout(() => {
          log(`${name}: no answer in ${timeoutMs} ms`)
          stop(asked, 'timeout')
        }, timeoutMs)
        if (closed) return asked.settle('closed')
        if (signal?.aborted) return asked.settle('cancelled')
        signal?.addEventListener('abort', cancel, { once: true })
        letGo('they went on')
        waiting.push(asked)
        next()
      })
    },
    async close() {
      if (closed) return
      closed = true
      letGo('closed')
      clearTimeout(stuck)
      turn?.settle('closed')
      for (const asked of waiting.splice(0)) asked.settle('closed')
      if (claude) end(claude.child)
      claude = null
      await Promise.all(ending)
    },
  }
}
