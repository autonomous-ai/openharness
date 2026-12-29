import type { ServerResponse } from 'node:http'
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
/** One of ElevenLabs' voices, the owner's choice (2026-12-29). Its model plays a tag in the text ("[cheerful]") and does not say
 *  it. The CLI's is the same (cli/src/chief/model.ts). */
const VOICE = 'g7LVvkPWALzPxOQbF6OE'
const VOICE_MODEL = 'eleven_v4_turbo'
const VOICE_SETTINGS = { speed: 1.04 }

export const chiefRelayConfigured = (): boolean => !!env.CHIEF_RELAY_URL && !!env.CHIEF_RELAY_KEY

const relay = (path: string): string => `${env.CHIEF_RELAY_URL.replace(/\/+$/, '')}${path}`

/** The format's fields that say how to answer. Any other stays here: a relay may take one as an order to itself, such as a
 *  server to call or an address to send to, and in `metadata` Claude Code names the computer and the session. */
const FIELDS = ['max_tokens', 'messages', 'output_config', 'context_management', 'stop_sequences', 'stream', 'system', 'temperature', 'thinking', 'tool_choice', 'tools', 'top_k', 'top_p']
/** What Chief's conversations are made of. A picture or a document may be an address, which whoever answers would fetch. */
const CONTENT = new Set(['text', 'thinking', 'redacted_thinking', 'tool_use', 'tool_result'])

type Part = { type?: unknown; content?: unknown } | null | undefined
const isWords = (content: unknown): boolean => content === undefined || typeof content === 'string'
  || (Array.isArray(content) && content.every((part: Part) => CONTENT.has(part?.type as string) && isWords(part!.content)))
/** One of the caller's own: any other kind is a thing the relay would do by itself. */
const isTheirTool = (tool: Part): boolean => typeof tool === 'object' && tool !== null && (tool.type === undefined || tool.type === 'custom')

/** A request as the relay gets it, of the model that is ours to choose, whatever was named. Null for one that Chief makes none of. */
export function modelRequest(body: Record<string, unknown>): string | null {
  const { messages, system, tools } = body
  if (!Array.isArray(messages) || !messages.every((message: Part) => message && isWords(message.content)) || !isWords(system)) return null
  if (tools !== undefined && !(Array.isArray(tools) && tools.every(isTheirTool))) return null
  return JSON.stringify({ model: CHIEF_MODEL, ...Object.fromEntries(FIELDS.map((field) => [field, body[field]])) })
}

/** How a question of one word is answered: with one token and no thought before it, and with it how likely each of the others was. Fixed here,
 *  whatever a caller names beside its words: `chat_template_kwargs` goes into a template that the relay runs. */
const ONE_WORD = { max_tokens: 1, temperature: 0, logprobs: true, top_logprobs: 12, chat_template_kwargs: { enable_thinking: false } }

/** A question of one word as the relay gets it (cli/src/chief/brain/reason.ts `chancesOf`). Null for one that is not of words alone. */
export function wordRequest({ messages }: Record<string, unknown>): string | null {
  if (!Array.isArray(messages) || !messages.every((message: Part) => typeof message?.content === 'string')) return null
  return JSON.stringify({ model: CHIEF_MODEL, ...ONE_WORD, messages: messages.map(({ role, content }) => ({ role, content })) })
}

/** What Chief asks the model for, by the path it has for that: an answer, or one word and how sure it is of it. */
export const MODEL_PATHS = { model: '/v1/messages', word: '/v1/chat/completions' } as const

/** [headers] are the format's own (`anthropic-version`, `anthropic-beta`). A redirect would carry the key elsewhere. */
export const askModel = (what: keyof typeof MODEL_PATHS, body: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> =>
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

export interface Usage { input: number; cached: number; output: number }

/** A token the relay had read before costs it about a tenth of a new one. */
export const tokensOf = (usage: Usage): number => usage.input + Math.ceil(usage.cached / 10) + usage.output

/** The events that carry the counts are short; a line past this is an answer's words. */
const LINE_MAX = 64 * 1024
/** An answer that is not a stream is read whole for its counts: a model's longest is a few hundred thousand letters. */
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
