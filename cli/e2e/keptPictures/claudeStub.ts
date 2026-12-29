/**
 * A stand-in for Claude Code's model, on 127.0.0.1 alone (keptPictures.e2e.ts): Anthropic's Messages API, streamed as
 * the real one streams it, answered from a script, so a real Claude Code runs with a made-up key, no account and no
 * network. Each request is kept in memory, and what the evidence may say of it is read off by `askOf`: the pictures of
 * the person's last message (kind, size, colour) and its words, never bytes or a path.
 *
 * The same reading for Codex's Responses API requests (the dial eval's stub, evals/dial-skill/lib/codexStub.ts, keeps
 * each request whole): `codexAskOf`.
 */
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fromDataUrl, seen, type SeenPicture } from './pictures.js'

/** A request's body, as Claude Code sends it. */
export interface MessagesBody { model?: string; stream?: boolean; tools?: unknown[]; messages: Array<{ role: string; content: unknown }>; [k: string]: unknown }

/** One answer: words, a tool the model asks to run, or nothing until `release()`, then the script's next step. */
export type ClaudeStep = { text: string } | { tool: string; input: object } | { hold: true }

export interface ClaudeStubOptions {
  /** The step for each turn request (one with tools: the conversation's own), from 1. Side requests (a title, a
   *  summary) get a short text and are not counted. */
  script?: (body: MessagesBody, n: number) => ClaudeStep
}

export interface ClaudeStub {
  base: string
  /** Every Messages request, in order. */
  requests: MessagesBody[]
  /** Those that carry tools: the conversation's turns. */
  turns: MessagesBody[]
  /** Any other path asked, as `METHOD path`, with no query. */
  other: string[]
  release(): void
  close(): Promise<void>
}

/** What a request asks: the person's last message, its pictures in order, and its texts. A tool's result is not the
 *  person's: `tool` says the last message carries one, and what it holds is apart (`toolTexts`, `toolImages`). Words and
 *  pictures beside it are the person's: Claude Code sends a message that waited through a No in the denied tool's
 *  result's message. */
export interface Ask { images: SeenPicture[]; texts: string[]; tool: boolean; toolTexts: string[]; toolImages: SeenPicture[] }

/** Claude Code's own texts beside the person's: its reminders, and the line it adds when a tool is denied. */
const ENGINE_OWN = /^(<system-reminder>|\[Request interrupted by user)/
export const personTexts = (ask: Ask): string[] => ask.texts.filter((text) => !ENGINE_OWN.test(text))

const USAGE = { input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }

/** The pictures and texts of the last user message, as Claude Code sends them (base64 image blocks, text blocks), those
 *  inside a tool's result apart. */
export function askOf(body: MessagesBody): Ask {
  const last = [...body.messages].reverse().find((message) => message.role === 'user')
  const parts = typeof last?.content === 'string' ? [{ type: 'text', text: last.content }] : Array.isArray(last?.content) ? last.content as Array<Record<string, any>> : []
  const ask: Ask = { images: [], texts: [], tool: false, toolTexts: [], toolImages: [] }
  const take = (part: Record<string, any>, texts: string[], images: SeenPicture[]) => {
    if (part.type === 'text' && typeof part.text === 'string') texts.push(part.text)
    else if (part.type === 'image' && part.source?.type === 'base64') images.push(seen(String(part.source.media_type), Buffer.from(String(part.source.data), 'base64')))
    else if (part.type === 'tool_result') {
      ask.tool = true
      // A Read's result comes as one string; others as blocks.
      if (typeof part.content === 'string') ask.toolTexts.push(part.content)
      for (const inner of Array.isArray(part.content) ? part.content : []) take(inner, ask.toolTexts, ask.toolImages)
    }
  }
  for (const part of parts) take(part, ask.texts, ask.images)
  return ask
}

/** The person's asks among Claude Code's turn requests, in order: each one with words or pictures of the person's, a
 *  tool's result beside them or not; a tool's result alone is none. */
export function claudeAsks(turns: MessagesBody[]): Ask[] {
  return turns.map(askOf).filter((ask) => !ask.tool || ask.images.length > 0 || personTexts(ask).length > 0)
}

/** The same of a Responses API request (Codex): the `input_text` and `input_image` parts of its last user messages, those
 *  after anything else (two messages that waited together come as two). */
export function codexAskOf(body: { input: Array<Record<string, any>> }): Ask {
  const isUser = (item: Record<string, any>) => item.type === 'message' && item.role === 'user'
  // Codex's own user messages (AGENTS.md, its environment) are not the person's.
  const own = (item: Record<string, any>) => Array.isArray(item.content) && item.content.length > 0
    && item.content.every((part: Record<string, any>) => part.type === 'input_text' && /^(<[a-z_]+>|# AGENTS\.md instructions)/.test(String(part.text)))
  const lastUser = body.input.findLastIndex(isUser)
  let first = lastUser
  while (first > 0 && isUser(body.input[first - 1]!)) first--
  const images: SeenPicture[] = [], texts: string[] = []
  const parts = lastUser < 0 ? [] : body.input.slice(first, lastUser + 1).filter((item) => !own(item))
    .flatMap((item) => Array.isArray(item.content) ? item.content as Array<Record<string, any>> : [])
  for (const part of parts) {
    if (part.type === 'input_text' && typeof part.text === 'string') texts.push(part.text)
    else if (part.type === 'input_image') {
      const url = typeof part.image_url === 'string' ? fromDataUrl(part.image_url) : null
      images.push(url ? seen(url.mediaType, url.bytes) : { mediaType: 'not a data URL', bytes: 0, kind: null, width: 0, height: 0, colour: null })
    }
  }
  const tail = body.input.at(-1)
  // A call's output is read apart (Model.toolResults).
  return { images, texts, tool: !!tail && String(tail.type).endsWith('_call_output'), toolTexts: [], toolImages: [] }
}

function stream(res: ServerResponse, model: string, step: Exclude<ClaudeStep, { hold: true }>, n: number): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  send('message_start', { message: { id: `msg_stub_${n}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: USAGE } })
  if ('text' in step) {
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: step.text } })
  } else {
    send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_stub_${n}`, name: step.tool, input: {} } })
    send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(step.input) } })
  }
  send('content_block_stop', { index: 0 })
  send('message_delta', { delta: { stop_reason: 'text' in step ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 10 } })
  send('message_stop', {})
  res.end()
}

function whole(res: ServerResponse, model: string, step: Exclude<ClaudeStep, { hold: true }>, n: number): void {
  const content = 'text' in step ? [{ type: 'text', text: step.text }] : [{ type: 'tool_use', id: `toolu_stub_${n}`, name: step.tool, input: step.input }]
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
    id: `msg_stub_${n}`, type: 'message', role: 'assistant', model, content, stop_reason: 'text' in step ? 'end_turn' : 'tool_use', stop_sequence: null, usage: USAGE,
  }))
}

export async function startClaudeStub(options: ClaudeStubOptions = {}): Promise<ClaudeStub> {
  let turnsSeen = 0, sideSeen = 0
  let held: Array<() => void> = []

  const answer = (body: MessagesBody, res: ServerResponse, next: () => ClaudeStep, n: number) => {
    const step = next()
    if ('hold' in step) { held.push(() => answer(body, res, next, n)); return }
    const model = body.model ?? 'claude-stub'
    if (body.stream) stream(res, model, step, n)
    else whole(res, model, step, n)
  }

  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      if (req.method === 'POST' && path === '/v1/messages/count_tokens') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ input_tokens: 100 }))
        return
      }
      if (req.method !== 'POST' || path !== '/v1/messages') {
        stub.other.push(`${req.method} ${path}`)
        res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'stub' } }))
        return
      }
      let body: MessagesBody
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as MessagesBody
        if (!Array.isArray(body.messages)) throw new Error('no messages')
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'stub' } }))
        return
      }
      stub.requests.push(body)
      if (Array.isArray(body.tools) && body.tools.length > 0) {
        stub.turns.push(body)
        const n = ++turnsSeen
        // A held step asks the script again once let go: its next step may differ.
        answer(body, res, () => options.script?.(body, n) ?? { text: 'Stub answer' }, n)
        return
      }
      answer(body, res, () => ({ text: 'Stub title' }), 1000 + ++sideSeen)
    })
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const stub: ClaudeStub = {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests: [], turns: [], other: [],
    release: () => {
      const now = held
      held = []
      for (const go of now) go()
    },
    close: () => new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
  return stub
}
