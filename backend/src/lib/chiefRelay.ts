import type { IncomingHttpHeaders, ServerResponse } from 'node:http'
import { StringDecoder } from 'node:string_decoder'
import { env } from '../config/env.js'

/**
 * Chief's relay (devices/harness-pro/docs/chief.md, "Behind the sign-in"): our own GPUs for its model, in Anthropic's
 * Messages format, and the one voice it speaks with. Only the server knows the relay's address and key.
 *
 * What is asked and what is answered pass through and are kept nowhere. A relay's error can quote what it was sent, so
 * its words go to nobody: a refusal here is one of `Refusal`, a failure is one of `Ended`.
 */

export const CHIEF_MODEL = 'qwen/qwen4-35b-a3b'
/** Will, one of ElevenLabs' voices (2026-12-30). Its model plays a tag in the text ("[cheerful]") and does not say it.
 *  The CLI's is the same (cli/src/chief/model.ts). */
const VOICE = 'bIHbv24MWmeRgasZH58o'
const VOICE_MODEL = 'eleven_v4_turbo'
const VOICE_SETTINGS = { speed: 1.04 }

export const chiefRelayConfigured = (): boolean => !!env.CHIEF_RELAY_URL && !!env.CHIEF_RELAY_KEY

const relay = (path: string): string => `${env.CHIEF_RELAY_URL.replace(/\/+$/, '')}${path}`

/**
 * What may go on, and nothing else. A relay may take a field as an order to itself (a server to call, an address to fetch or to send to), and a
 * picture or a document may be an address too, so every thing of a request is made anew from the fields that are named here, each of its own
 * kind: what a newer Claude Code adds stays here, and what is of another kind makes the request none that Chief makes.
 */
class NotOurs extends Error {}
type Check = (value: unknown) => unknown
const not = (): never => { throw new NotOurs() }
const words: Check = (value) => (typeof value === 'string' ? value : not())
const amount: Check = (value) => (Number.isFinite(value) ? value : not())
const count: Check = (value) => (Number.isSafeInteger(value) && (value as number) > 0 ? value : not())
const yesOrNo: Check = (value) => (typeof value === 'boolean' ? value : not())
const one = (...of: string[]): Check => (value) => (of.includes(value as string) ? value : not())
const each = (check: Check): Check => (value) => (Array.isArray(value) ? value.map((item) => check(item)) : not())
const wordsOr = (check: Check): Check => (value) => (typeof value === 'string' ? value : check(value))
/** What may be named as nothing, and stays so. */
const orNull = (check: Check): Check => (value) => (value === undefined || value === null ? null : check(value))
/** What is ours to say, whatever stands there. */
const always = (ours: unknown): Check => () => ours
const isThing = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
/** A thing with the fields it [must] have, and those it [may]. */
const thing = (must: Record<string, Check>, may: Record<string, Check> = {}): Check => (value) => {
  if (!isThing(value)) return not()
  const made: Record<string, unknown> = {}
  for (const name in must) made[name] = must[name]!(value[name])
  for (const name in may) if (value[name] !== undefined && value[name] !== null) made[name] = may[name]!(value[name])
  return made
}

/** Deeper than anything is nested that is said here, and far from where writing it as JSON runs out of stack. */
const DEEPEST = 100
/** Anything there is, nested no deeper than that, each of its names and what stands there as [field] has them. */
const anything = (field?: (name: string, inner: unknown) => void): Check => (value) => {
  const look = (at: unknown, left: number): void => {
    if (typeof at !== 'object' || at === null) return
    if (!left) not()
    if (Array.isArray(at)) for (const inner of at) look(inner, left - 1)
    else for (const name in at) {
      const inner = (at as Record<string, unknown>)[name]
      field?.(name, inner)
      look(inner, left - 1)
    }
  }
  if (value === undefined) not()
  look(value, DEEPEST)
  return value
}
/** What the model gave a tool: read by nobody but the tool, whatever it says, and at times no thing at all. */
const given = anything()
/** Whoever reads the form of what a tool takes follows what it points to, which may only be itself. `id` is `$id` in the older rules, and
 *  as good a name for a field of the tool's own. */
const isInside = (name: string, inner: unknown): boolean => {
  if (name === '$schema') return typeof inner === 'string' && /^https?:\/\/json-schema\.org\//.test(inner)
  if (!/^(?:\$(?:ref|dynamicRef|recursiveRef|id)|id)$/.test(name) || (name === 'id' && typeof inner !== 'string')) return true
  return typeof inner === 'string' && inner.startsWith('#')
}
const pointsInside = anything((name, inner) => { if (!isInside(name, inner)) not() })
const form: Check = (value) => (isThing(value) ? pointsInside(value) : not())

const CACHED = { cache_control: thing({ type: one('ephemeral') }, { ttl: words }) }
const TEXT = thing({ type: one('text'), text: words }, CACHED)
/** What Chief's conversations are made of. */
const PARTS: Record<string, Check> = {
  text: TEXT,
  // A relay's model need not sign what it thought.
  thinking: thing({ type: words, thinking: words }, { signature: words }),
  redacted_thinking: thing({ type: words, data: words }),
  tool_use: thing({ type: words, id: words, name: words, input: given }, CACHED),
  tool_result: thing({ type: words, tool_use_id: words }, { content: wordsOr(each(TEXT)), is_error: yesOrNo, ...CACHED }),
}
/** A thing of one of the [kinds], as its `type` names it. */
const kindOf = (kinds: Record<string, Check>): Check => (value) =>
  (isThing(value) && typeof value.type === 'string' && Object.hasOwn(kinds, value.type) ? kinds[value.type]!(value) : not())
const part = kindOf(PARTS)
const ROLE = one('user', 'assistant', 'system')

/** Of the format's fields those that say how to answer. In `metadata` Claude Code names the computer and the session. */
const REQUEST = thing({ messages: each(thing({ role: ROLE, content: wordsOr(each(part)) })) }, {
  system: wordsOr(each(TEXT)),
  max_tokens: count, temperature: amount, top_k: amount, top_p: amount, stop_sequences: each(words),
  thinking: thing({ type: one('enabled', 'disabled', 'adaptive') }, { budget_tokens: amount }),
  output_config: thing({}, { effort: words }),
  // One of the caller's own: any other kind is a thing the relay would do by itself.
  tools: each(thing({ name: words, input_schema: form }, { type: one('custom'), description: words, ...CACHED })),
  tool_choice: thing({ type: one('auto', 'any', 'none', 'tool') }, { name: words, disable_parallel_tool_use: yesOrNo }),
})
const WORD_REQUEST = thing({ messages: each(thing({ role: ROLE, content: words })) })

/** [body] as [check] makes it anew, with [ours] beside it, as it is sent. Null for one that Chief makes none of. */
function madeAnew(check: Check, body: unknown, ours: Record<string, unknown>): string | null {
  try {
    return JSON.stringify({ model: CHIEF_MODEL, ...check(body) as object, ...ours })
  } catch (error) {
    if (error instanceof NotOurs) return null
    throw error
  }
}

/** A request as the relay gets it, of the model that is ours to choose, whatever was named. Whether it is a stream is said in every one: what
 *  the relay makes of another value than true is its own affair, and a stream that was not expected is not counted. */
export const modelRequest = (body: Record<string, unknown>): string | null => madeAnew(REQUEST, body, { stream: body.stream === true })

/** The most the model holds, a question and its answer together. */
const MODEL_HOLDS = 262_144
/** What a question is taken for in tokens, until the relay says what it was: four bytes to a token, which holds for words in any script and
 *  is too few for a row of digits, and the longest answer it asks for. */
export const mostOf = (what: keyof typeof MODEL_PATHS, sent: Uint8Array, body: Record<string, unknown>): number =>
  Math.ceil(sent.length / 4) + (what === 'word' ? ONE_WORD.max_tokens : Math.min((body.max_tokens as number | null | undefined) ?? MODEL_HOLDS, MODEL_HOLDS))

/** How a question of one word is answered: with one token and no thought before it, and with it how likely each of the others was. Fixed here,
 *  whatever a caller names beside its words: `chat_template_kwargs` goes into a template that the relay runs. */
const ONE_WORD = { max_tokens: 1, temperature: 0, logprobs: true, top_logprobs: 12, chat_template_kwargs: { enable_thinking: false } }

/** A question of one word as the relay gets it (cli/src/chief/brain/reason.ts `chancesOf`). Null for one that is not of words alone. */
export const wordRequest = (body: Record<string, unknown>): string | null => madeAnew(WORD_REQUEST, body, ONE_WORD)

/** What Claude Code names of the format's trials in Chief's sessions (2.1.358). Another may be an order as well. */
const BETAS = new Set(['claude-code-20250219', 'interleaved-thinking-2025-05-14', 'effort-2025-11-24'])
/** The format's own headers, which say how a request is to be read: nothing else of the caller's goes to the relay. */
export function formatHeaders({ 'anthropic-version': version, 'anthropic-beta': betas }: IncomingHttpHeaders): Record<string, string> {
  const known = String(betas ?? '').split(',').map((beta) => beta.trim()).filter((beta) => BETAS.has(beta)).join()
  return { ...(typeof version === 'string' && /^\d{4}-\d\d-\d\d$/.test(version) && { 'anthropic-version': version }), ...(known && { 'anthropic-beta': known }) }
}

/** What Chief asks the model for, by the path it has for that: an answer, or one word and how sure it is of it. */
export const MODEL_PATHS = { model: '/v1/messages', word: '/v1/chat/completions' } as const

/** [headers] are the format's own ([formatHeaders]). A redirect would carry the key elsewhere. */
export const askModel = (what: keyof typeof MODEL_PATHS, body: Uint8Array<ArrayBuffer>, headers: Record<string, string>, signal: AbortSignal): Promise<Response> =>
  fetch(relay(`/qwen${MODEL_PATHS[what]}`), {
    method: 'POST', redirect: 'error', signal, body,
    headers: { ...headers, 'content-type': 'application/json', authorization: `Bearer ${env.CHIEF_RELAY_KEY}` },
  })

/** [text] as 16 kHz mono PCM16. `enable_logging=false`: the voice's maker keeps neither the words nor the sound. */
export const askVoice = (text: string, signal: AbortSignal): Promise<Response> =>
  fetch(relay(`/elevenlabs/text-to-speech/${VOICE}/stream?output_format=pcm_16000&enable_logging=false`), {
    method: 'POST', redirect: 'error', signal,
    headers: { 'content-type': 'application/json', 'xi-api-key': env.CHIEF_RELAY_KEY },
    body: JSON.stringify({ text, model_id: VOICE_MODEL, voice_settings: VOICE_SETTINGS }),
  })

/** Why the relay said no: the request is too long or not one it takes, it is busy, it does not take our key, or it failed. */
export type Refusal = 'too_long' | 'invalid' | 'busy' | 'key' | 'down'

/** Its words are read for whether the request was too long, which Claude Code acts on, and go no further. */
export async function refusalOf(answer: Response): Promise<Refusal> {
  if (answer.status === 413) return drop(answer, 'too_long')
  if (answer.status === 400 || answer.status === 422) {
    return /too long|too large|context (?:length|window)|maximum (?:input|prompt|context)/i.test(await startOf(answer)) ? 'too_long' : 'invalid'
  }
  if ([408, 429, 503, 529].includes(answer.status)) return drop(answer, 'busy')
  if ([401, 402, 403, 404].includes(answer.status)) return drop(answer, 'key')
  return drop(answer, 'down')
}

/** The start of a refusal, as much as says why. */
async function startOf(answer: Response): Promise<string> {
  const decoder = new TextDecoder()
  let said = ''
  try {
    for await (const piece of answer.body ?? []) {
      said += decoder.decode(piece, { stream: true })
      if (said.length > 4_000) break
    }
  } catch { /* what came is what there is */ }
  return said
}

/** Lets go of an answer nobody reads, so its connection serves the next. */
export async function drop<T>(answer: Response, value: T): Promise<T> {
  await answer.body?.cancel().catch(() => { /* it was gone already */ })
  return value
}

/** Why a request to the relay ended before its answer did: its caller left, no byte came for too long, or it took too long. */
export type Ended = 'gone' | 'silent' | 'late'
export interface Wait {
  signal: AbortSignal
  /** A byte came: the silence starts again. */
  heard(): void
  ended(): Ended | undefined
  close(): void
}

/** One request's wait for the relay, over with [caller]'s connection or at whichever limit comes first. */
export function openWait(caller: ServerResponse, limits: { silenceMs: number; wholeMs: number }): Wait {
  const stop = new AbortController()
  let ended: Ended | undefined
  const end = (why: Ended) => { ended ??= why; stop.abort() }
  const closed = () => { if (!caller.writableFinished) end('gone') }
  const silence = setTimeout(() => end('silent'), limits.silenceMs)
  const whole = setTimeout(() => end('late'), limits.wholeMs)
  if (caller.destroyed) closed()
  else caller.once('close', closed)
  return {
    signal: stop.signal,
    heard: () => { silence.refresh() },
    ended: () => ended,
    close() {
      clearTimeout(silence)
      clearTimeout(whole)
      caller.off('close', closed)
    },
  }
}

/** What goes on of an answer, as it comes, made anew as a question is: a 200 may hold an error in any shape, and its words, which can quote
 *  what the relay was sent, reach nobody. */
export interface Passing {
  /** It holds an error, or is no answer of the format: nothing more goes on. */
  readonly failed: boolean
  /** It came to its end. */
  readonly whole: boolean
  read(piece: Uint8Array): Uint8Array
  /** What is left of it once nothing more comes. */
  end(): Uint8Array
}
const NOTHING = new Uint8Array()

/** One name of the relay's, and no sentence. */
const mark: Check = (value) => (typeof value === 'string' && /^[\w.:-]{1,100}$/.test(value) ? value : not())
const COUNTS = thing({}, { input_tokens: amount, cache_creation_input_tokens: amount, cache_read_input_tokens: amount, output_tokens: amount })
const ENDED = { stop_reason: orNull(mark), stop_sequence: orNull(words) }
const { tool_result: _asked, ...SAID } = PARTS
const MESSAGE = thing({ id: orNull(mark), type: always('message'), role: always('assistant'), model: always(CHIEF_MODEL), content: each(kindOf(SAID)), ...ENDED }, { usage: COUNTS })
/** The events of an answer in the format, each with what it says beside its kind. */
const EVENTS: Record<string, Check> = {
  message_start: thing({ message: MESSAGE }),
  content_block_start: thing({ index: amount, content_block: kindOf(SAID) }),
  content_block_delta: thing({ index: amount, delta: kindOf({
    text_delta: thing({ type: words, text: words }), thinking_delta: thing({ type: words, thinking: words }),
    signature_delta: thing({ type: words, signature: words }), input_json_delta: thing({ type: words, partial_json: words }),
  }) }),
  content_block_stop: thing({ index: amount }),
  message_delta: thing({ delta: thing(ENDED) }, { usage: COUNTS }),
  message_stop: thing({}),
  ping: thing({}),
}
const LIKELY = { token: words, logprob: amount }
/** An answer of one word, of which Chief reads how likely each was (cli/src/chief/brain/reason.ts `chancesOf`). */
const WORD = thing({ choices: each(thing({}, {
  message: thing({ role: always('assistant'), content: orNull(words) }),
  logprobs: thing({}, { content: each(thing(LIKELY, { top_logprobs: each(thing(LIKELY)) })) }),
})) }, { usage: thing({}, { prompt_tokens: amount, completion_tokens: amount, prompt_tokens_details: thing({}, { cached_tokens: amount }) }) })

const isError = (said: unknown): boolean => isThing(said) && (said.type === 'error' || !!said.error)

/** Far more than one event has: an answer comes a few letters at a time. */
const EVENT_MAX = 2 * 1024 * 1024

/** A stream, each event once it is whole. What else a relay writes there is its own words: one of an unknown kind is passed over, as a
 *  caller would, and of a comment, which keeps a quiet connection open, only that there was one goes on. */
export function eventsOf(): Passing {
  const decoder = new StringDecoder('utf8')
  let rest = '', name: string | undefined, data = '', failed = false, whole = false
  /** What an event says that is over, as it goes on. */
  const over = (): string => {
    const said = { name, data }
    name = undefined
    data = ''
    if (said.name === undefined && !said.data) return ''
    let its: unknown
    try { its = JSON.parse(said.data) } catch { /* no event of the format */ }
    if (said.name === 'error' || isError(its)) { failed = true; return '' }
    if (!isThing(its) || typeof its.type !== 'string' || !Object.hasOwn(EVENTS, its.type) || (said.name ?? its.type) !== its.type) return ''
    try {
      const event = `event: ${its.type}\ndata: ${JSON.stringify({ type: its.type, ...EVENTS[its.type]!(its) as object })}\n\n`
      whole ||= its.type === 'message_stop'
      return event
    } catch (error) {
      if (!(error instanceof NotOurs)) throw error
      failed = true
      return ''
    }
  }
  const line = (text: string): string => {
    if (!text) return over()
    if (text.startsWith(':')) return ':\n\n'
    if (text.startsWith('event:')) name = text.slice(6).trim()
    else if (text.startsWith('data:')) data += text.slice(5).trimStart()
    return ''
  }
  const read = (text: string): Uint8Array => {
    rest += text
    let out = ''
    // Looked through only when there is a line in it: a long one may come in many pieces.
    if (text.includes('\n')) {
      const lines = rest.split('\n')
      rest = lines.pop()!
      for (const one of lines) if (!failed) out += line(one.endsWith('\r') ? one.slice(0, -1) : one)
    }
    if (rest.length + data.length > EVENT_MAX) failed = true
    return out ? Buffer.from(out) : NOTHING
  }
  return {
    get failed() { return failed },
    get whole() { return whole },
    read: (piece) => read(decoder.write(Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength))),
    end: () => read(`${decoder.end()}\n\n`),
  }
}

/** An answer that is not a stream: it goes on once it has come whole. */
export function wholeOf(what: keyof typeof MODEL_PATHS): Passing {
  let pieces: Uint8Array[] = [], size = 0, failed = false, whole = false
  return {
    get failed() { return failed },
    get whole() { return whole },
    read(piece) {
      pieces.push(piece)
      if ((size += piece.length) > WHOLE_MAX) { failed = true; pieces = [] }
      return NOTHING
    },
    end() {
      try {
        const said: unknown = JSON.parse(Buffer.concat(pieces).toString('utf8'))
        if (isError(said)) not()
        const answer = Buffer.from(JSON.stringify((what === 'word' ? WORD : MESSAGE)(said)))
        whole = true
        return answer
      } catch {
        failed = true
        return NOTHING
      }
    },
  }
}

export interface Usage { input: number; cached: number; output: number }

/** A token the relay had read before costs it about a tenth of a new one. */
export const tokensOf = (usage: Usage): number => usage.input + Math.ceil(usage.cached / 10) + usage.output

/** The events that carry the counts are short; a line past this is an answer's words. */
const LINE_MAX = 64 * 1024
/** An answer that is not a stream is held whole: a model's longest is a few hundred thousand letters. */
const WHOLE_MAX = 2 * 1024 * 1024

/**
 * Reads what an answer used as it passes: `usage` of a stream's `message_start` and `message_delta`, or of the one message.
 * Only a line that names `usage` is parsed, and nothing but the numbers is kept. Null when the relay did not say what it
 * read. A stream's events are counted too, about one for each token out: hanging up before the last one, which has the
 * count, makes no answer free.
 */
export function usageReader(stream: boolean): { read(piece: Uint8Array): void; used(): Usage | null } {
  const decoder = new StringDecoder('utf8')
  let text = ''
  let skipping = false
  let events = 0
  let usage: Usage | null = null
  const count = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0)
  const take = (json: string): void => {
    let event: { message?: { usage?: unknown }; usage?: unknown } | null
    try { event = JSON.parse(json) } catch { return }
    const said = (event?.message?.usage ?? event?.usage) as Record<string, unknown> | null | undefined
    if (!said || typeof said !== 'object') return
    // An answer of one word has names of its own for them, and what the relay had read before is among its `prompt_tokens`.
    const had = count((said.prompt_tokens_details as Record<string, unknown> | null | undefined)?.cached_tokens)
    // A stream says its counts twice, the later as large or larger.
    usage = {
      input: Math.max(usage?.input ?? 0, count(said.input_tokens) + count(said.cache_creation_input_tokens) + count(said.prompt_tokens) - had),
      cached: Math.max(usage?.cached ?? 0, count(said.cache_read_input_tokens) + had),
      output: Math.max(usage?.output ?? 0, count(said.output_tokens) + count(said.completion_tokens)),
    }
  }
  return {
    read(piece) {
      text += decoder.write(piece)
      if (!stream) {
        if (text.length > WHOLE_MAX) { text = ''; skipping = true }
        return
      }
      const lines = text.split('\n')
      text = lines.pop()!
      for (const line of lines) {
        if (!skipping && line.startsWith('data:')) {
          events++
          if (line.includes('"usage"')) take(line.slice(5))
        }
        skipping = false
      }
      if (text.length > LINE_MAX) { text = ''; skipping = true }
    },
    used() {
      if (!stream && !skipping) take(text)
      return usage && usage.input + usage.cached > 0 ? { ...usage, output: Math.max(usage.output, events) } : null
    },
  }
}
