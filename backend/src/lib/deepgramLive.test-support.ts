// A local stand-in for Deepgram's live socket (a `ws` server on a free port), for the tests of deepgramLive.ts and
// voiceStreamWs.ts.
import net from 'node:net'
import type { IncomingMessage } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'

/** Resolves when [check] holds, re-checked each time `wake()` is called. Waits on events, never on time. */
export function waiter() {
  let waiting: Array<() => void> = []
  return {
    wake: () => { for (const w of waiting.splice(0)) w() },
    async until(check: () => boolean): Promise<void> {
      while (!check()) await new Promise<void>((resolve) => waiting.push(resolve))
    },
  }
}

interface Frame { binary: boolean; data: Buffer }

/** A Deepgram that answers what each test tells it to. */
export class FakeDeepgram {
  readonly frames: Frame[] = []
  peer: WebSocket | undefined
  request: IncomingMessage | undefined
  closed = false
  private readonly w = waiter()
  private constructor(readonly server: WebSocketServer, readonly url: string) {
    server.on('connection', (ws, req) => {
      this.peer = ws; this.request = req
      ws.on('message', (data, binary) => { this.frames.push({ binary, data: Buffer.from(data as Buffer) }); this.w.wake() })
      ws.on('close', () => { this.closed = true; this.w.wake() })
      this.w.wake()
    })
  }
  static async start(opts: { pauseReading?: boolean } = {}): Promise<FakeDeepgram> {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((resolve) => server.once('listening', resolve))
    if (opts.pauseReading) server.on('connection', (_ws, req) => req.socket.pause())
    return new FakeDeepgram(server, `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/v1/listen`)
  }
  until(check: () => boolean): Promise<void> { return this.w.until(check) }
  texts(): unknown[] { return this.frames.filter((f) => !f.binary).map((f) => JSON.parse(f.data.toString())) }
  results(fields: { text: string; isFinal?: boolean; fromFinalize?: boolean; start?: number; duration?: number }): void {
    this.peer!.send(JSON.stringify({
      type: 'Results', start: fields.start ?? 0, duration: fields.duration ?? 1, is_final: fields.isFinal ?? false,
      speech_final: false, from_finalize: fields.fromFinalize ?? false,
      channel: { alternatives: [{ transcript: fields.text, confidence: 0.9 }] },
    }))
  }
  async close(): Promise<void> {
    for (const c of this.server.clients) c.terminate()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }
}
