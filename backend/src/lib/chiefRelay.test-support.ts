import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface Asked { method: string; url: string; headers: IncomingMessage['headers']; body: string }

/** Chief's relay on 127.0.0.1: what each test makes of it, and everything it was asked. */
export class FakeRelay {
  readonly asked: Asked[] = []
  /** How many left before they had their answer. */
  left = 0
  /** What it answers; a stream of two words unless a test says otherwise. */
  answer: (res: ServerResponse, asked: Asked) => unknown = (res) => { answerWords(res, ['Two ', 'words.']) }
  private constructor(private readonly server: Server, readonly url: string) {}

  static async start(): Promise<FakeRelay> {
    let relay: FakeRelay
    const server = createServer((req, res) => {
      void (async () => {
        const pieces: Buffer[] = []
        for await (const piece of req) pieces.push(piece as Buffer)
        const asked = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(pieces).toString('utf8') }
        relay.asked.push(asked)
        res.once('close', () => { if (!res.writableFinished) relay.left++ })
        await relay.answer(res, asked)
      })().catch(() => res.destroy())
    })
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
    relay = new FakeRelay(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}/root`)
    return relay
  }
  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>((closed) => this.server.close(() => closed()))
  }
}

export const event = (type: string, data: Record<string, unknown> = {}): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
export const startEvent = (usage: Record<string, unknown> = { input_tokens: 1_000, output_tokens: 1 }): string =>
  event('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'qwen/qwen4-35b-a3b', content: [], stop_reason: null, stop_sequence: null, usage } })
export const wordEvent = (text: string): string => event('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
export const endEvents = (usage: Record<string, unknown> = { output_tokens: 20 }): string =>
  event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage }) + event('message_stop')

/** A whole streamed answer of [words]. */
export function answerWords(res: ServerResponse, words: string[], start?: Record<string, unknown>, end?: Record<string, unknown>): void {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
  res.end(startEvent(start) + words.map(wordEvent).join('') + endEvents(end))
}
