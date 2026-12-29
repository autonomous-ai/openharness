/**
 * What Chief reaches beyond this computer, faked on 127.0.0.1: the model, in Anthropic's streaming format, and the voice.
 *
 * The model is a function of the test's: it is given a request as Claude Code really sends it, and answers with words,
 * tool calls or a way of failing. Everything else is real: Claude Code runs the tools, over MCP, in Chief's process.
 * Every byte that left the computer is kept (`sent`), so a test can look for what must never be in it.
 *
 * The voice writes the words it was given into the sound (`wordsIn` reads them back), long enough to need many frames.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export interface ModelTool { name: string; input_schema?: Record<string, unknown> }
export interface ModelRequest {
  model: string
  system?: unknown
  tools?: ModelTool[]
  stream?: boolean
  messages: Array<{ role: string; content: string | Array<Record<string, any>> }>
}
/** `use` names a tool as chief.md does; Claude Code's own name for it is found among those it offered. */
export type Block = string | { use: string; input: Record<string, unknown> }
export type Answer = Block[] | { status: number } | { hang: true } | { raw: string }
export type Mind = (request: Look) => Answer | undefined | Promise<Answer | undefined>

/** `look`: a call of its own about one agent, with no tools (brain/look.ts). */
export type Session = 'think' | 'talk' | 'look' | 'none'

/** One request to the model, read as a test asks about it. */
export class Look {
  readonly session: Session
  constructor(readonly request: ModelRequest) {
    const has = (tool: string) => this.tool(tool) !== undefined
    this.session = has('open_decision') ? 'think' : has('decide') ? 'talk' : request.tools?.length ? 'none' : 'look'
  }
  /** Claude Code's name for one of Chief's tools, when it is offered. */
  tool(name: string): string | undefined { return this.request.tools?.map((tool) => tool.name).find((offered) => offered === name || offered.endsWith(`__${name}`)) }
  /** Every word it was given in this conversation. */
  get text(): string { return this.request.messages.filter(({ role }) => role === 'user').map(({ content }) => textOf(content)).join('\n') }
  /** The words of the newest message that is not a tool's answer. */
  get asked(): string {
    for (const message of [...this.request.messages].reverse()) {
      if (message.role !== 'user') continue
      const text = textOf(message.content)
      if (text) return text
    }
    return ''
  }
  /** Tool answers since the newest words, oldest first. */
  get results(): string[] {
    const out: string[] = []
    for (const message of [...this.request.messages].reverse()) {
      if (message.role !== 'user') continue
      if (textOf(message.content)) break
      if (Array.isArray(message.content)) for (const block of [...message.content].reverse()) if (block.type === 'tool_result') out.unshift(typeof block.content === 'string' ? block.content : textOf(block.content))
    }
    return out
  }
}
const textOf = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((block) => block?.type === 'text').map((block) => String(block.text)).filter((text) => !text.startsWith('<system-reminder>')).join('\n') : ''

export class ChiefRelay {
  /** Every request, whole: its path, headers and body, as text. */
  readonly sent: string[] = []
  /** The keys they came with. */
  readonly keys = new Set<string>()
  readonly looks: Look[] = []
  readonly spoken: string[] = []
  mind: Mind = () => undefined
  /** Every request is refused, as with a key that is good no more. */
  isKeyRefused = false
  /** The voice: how long it takes, and whether it works. */
  voice: { delayMs: number; status: number } = { delayMs: 0, status: 200 }
  private readonly open = new Set<ServerResponse>()
  private ids = 0
  private constructor(private readonly server: Server, readonly url: string) {}

  static async start(): Promise<ChiefRelay> {
    let relay: ChiefRelay
    const server = createServer((req, res) => { void relay.answer(req, res).catch(() => res.destroy()) })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    relay = new ChiefRelay(server, `http://127.0.0.1:${(server.address() as { port: number }).port}`)
    return relay
  }
  /** The key file of a tester whose relay is this one. The key is a shape, not a key. */
  get keyFile(): string { return JSON.stringify({ key: KEY, url: this.url }) }
  of(session: Session): Look[] { return this.looks.filter((look) => look.session === session) }

  async close(): Promise<void> {
    for (const res of this.open) res.destroy()
    this.server.closeAllConnections()
    await new Promise<void>((done) => this.server.close(() => done()))
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.open.add(res)
    res.once('close', () => this.open.delete(res))
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks).toString('utf8')
    this.sent.push(`${req.method} ${req.url}\n${JSON.stringify(req.headers)}\n${body}`)
    for (const key of [req.headers['x-api-key'], req.headers['xi-api-key'], req.headers.authorization?.replace(/^Bearer /, '')]) if (key) this.keys.add(String(key))
    const path = req.url!.split('?')[0]
    if (this.isKeyRefused) { res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })); return }
    if (path.includes('/text-to-speech/')) return this.speak(body, res)
    if (path.endsWith('/count_tokens')) { res.end('{"input_tokens":100}'); return }
    if (!path.endsWith('/messages')) { res.writeHead(404).end('{}'); return }
    const look = new Look(JSON.parse(body) as ModelRequest)
    this.looks.push(look)
    const answer = await this.mind(look) ?? ['Nothing to do.']
    if (res.destroyed) return
    if ('hang' in answer) return
    if ('status' in answer) { res.writeHead(answer.status, { 'content-type': 'application/json', 'retry-after': '1' }).end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })); return }
    res.writeHead(200, { 'content-type': look.request.stream ? 'text/event-stream' : 'application/json' })
    if ('raw' in answer) { res.end(answer.raw); return }
    if (look.request.stream) return this.stream(look, answer, res)
    res.end(JSON.stringify({
      id: `msg_${++this.ids}`, type: 'message', role: 'assistant', model: look.request.model, stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 },
      content: answer.map((block) => ({ type: 'text', text: typeof block === 'string' ? block : '' })),
    }))
  }

  private stream(look: Look, blocks: Block[], res: ServerResponse): void {
    const event = (type: string, data: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    event('message_start', { message: { id: `msg_${++this.ids}`, type: 'message', role: 'assistant', model: look.request.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } })
    let uses = false
    blocks.forEach((block, index) => {
      if (typeof block === 'string') {
        event('content_block_start', { index, content_block: { type: 'text', text: '' } })
        for (const part of block.match(/[^]{1,24}/g) ?? []) event('content_block_delta', { index, delta: { type: 'text_delta', text: part } })
      } else {
        uses = true
        event('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${++this.ids}`, name: look.tool(block.use) ?? block.use, input: {} } })
        event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
      }
      event('content_block_stop', { index })
    })
    event('message_delta', { delta: { stop_reason: uses ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } })
    event('message_stop', {})
    res.end()
  }

  private async speak(body: string, res: ServerResponse): Promise<void> {
    const text = String((JSON.parse(body) as { text?: unknown }).text ?? '')
    this.spoken.push(text)
    if (this.voice.delayMs) await new Promise((done) => setTimeout(done, this.voice.delayMs))
    if (this.voice.status !== 200) { res.writeHead(this.voice.status).end(); return }
    res.writeHead(200, { 'content-type': 'audio/pcm' }).end(soundOf(text))
  }
}

export const KEY = `Lamp_${'z'.repeat(32)}`

/** Samples to a bit: a millisecond. */
const BIT = 16

/** The words as sound, a tone for each bit, 2 kHz for a one and 4 kHz for a nought: what makes a voice louder, or takes out
 *  what a speaker does not play, changes no word. About as long as they take to say, 15 characters a second. */
function soundOf(text: string): Buffer {
  const words = Buffer.from(text, 'utf8'), size = Buffer.alloc(4)
  size.writeUInt32LE(words.length)
  const said = Buffer.concat([size, words])
  const pcm = Buffer.alloc(2 * Math.max(1_600, said.length * 8 * BIT, Math.ceil(text.length / 15 * 16_000)))
  for (let at = 0; at < said.length * 8 * BIT; at++) {
    const bit = Math.floor(at / BIT), cycle = (said[bit >> 3] >> (bit & 7)) & 1 ? 8 : 4
    pcm.writeInt16LE(Math.round(900 * Math.sin(2 * Math.PI * at / cycle + 0.4)), at * 2)
  }
  return pcm
}
/** The words `soundOf` wrote into a clip. */
export function wordsIn(pcm: Buffer): string {
  const strength = (from: number, cycle: number): number => {
    let cos = 0, sin = 0
    for (let i = 0; i < BIT; i++) {
      const sample = pcm.readInt16LE((from + i) * 2), turn = 2 * Math.PI * i / cycle
      cos += sample * Math.cos(turn)
      sin += sample * Math.sin(turn)
    }
    return cos * cos + sin * sin
  }
  const byte = (at: number): number => {
    let value = 0
    for (let bit = 0; bit < 8; bit++) {
      const from = (at * 8 + bit) * BIT
      if (strength(from, 8) > strength(from, 4)) value |= 1 << bit
    }
    return value
  }
  const room = Math.floor(pcm.length / 2 / 8 / BIT), bytes = (from: number, count: number) => Buffer.from(Array.from({ length: count }, (_, i) => byte(from + i)))
  const length = room >= 4 ? bytes(0, 4).readUInt32LE(0) : 0
  return length > 0 && length <= room - 4 ? bytes(4, length).toString('utf8') : `<${pcm.length} bytes of sound that are no words>`
}
