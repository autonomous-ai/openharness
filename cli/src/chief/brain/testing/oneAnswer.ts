/**
 * One real answer for a computer that has no key: a server at 127.0.0.1 of the one that has it, reached through the tester's own tunnel
 * (scripts/chief-one-answer.mts). It takes one made-up question, once, and puts the key on it here. What it says of itself names no
 * key and no address: a model server that refused reads otherwise than a second question that this one refused.
 */
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { errorKind } from '../../../lib/log.js'
import type { Log } from '../../types.js'

export const ONE_QUESTION = 'In one short sentence: what colour is a clear sky at noon?'
export const ONE_MODEL = 'deepseek-flash'
const WAY = '/chief-check', MOST_BYTES = 256 * 1024, MOST_TOKENS = 1_000, ANSWER_MS = 60_000

/** [ended]: the one question was asked, and its answer is over, whatever it was. */
export interface OneAnswer { url: string; ended: Promise<boolean>; close(): Promise<void> }

export async function openOneAnswer({ baseUrl, key, log }: { baseUrl: string; key: () => Promise<string>; log: Log }): Promise<OneAnswer> {
  let asked = false, end!: (isGood: boolean) => void
  const ended = new Promise<boolean>((done) => { end = done }), stop = new AbortController()
  const server = createServer((request, response) => {
    // 400 for all of them: Claude Code asks again after a 409, a 429 or a 500, and each try would be a question more.
    const no = (why: string, status = 400): void => {
      log(why)
      if (response.headersSent) return void response.destroy()
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: why } }))
    }
    void (async () => {
      if (request.headers.origin !== undefined) return no('refused here: a page in a browser asks', 403)
      const { pathname, search } = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method !== 'POST' || pathname !== `${WAY}/v1/messages` || (search && search !== '?beta=true')) return no('refused here: another request than the one question', 404)
      const came = await textOf(request), body = came === undefined ? undefined : theQuestion(came)
      if (body === undefined) return no('refused here: it is not the one question')
      if (asked) return no('refused here: the one question was asked already')
      asked = true
      let isGood = false
      try {
        const held = await key()
        const answer = await fetch(`${baseUrl}/v1/messages`, {
          method: 'POST', redirect: 'error', body, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(ANSWER_MS)]),
          headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': held, authorization: `Bearer ${held}` },
        })
        if (!answer.ok || !answer.body) {
          await answer.body?.cancel()
          return no(`the model server refused it: HTTP ${answer.status}`)
        }
        response.writeHead(200, { 'content-type': answer.headers.get('content-type') ?? 'text/event-stream' })
        let text = ''
        await pipeline(Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]), async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) { text += Buffer.from(chunk).toString('latin1'); yield chunk }
        }, response)
        // An error comes in a 200 too, once a stream has begun.
        isGood = /^event: ?message_stop\r?$/m.test(text)
        log(isGood ? 'answered: the model server gave one whole answer' : 'the model server took it, and gave no whole answer')
      } catch (error) {
        no(`no answer from the model server: ${errorKind(error)}`)
      } finally { end(isGood) }
    })().catch((error: unknown) => no(`no question came: ${errorKind(error)}`))
  })
  await new Promise<void>((done, failed) => { server.once('error', failed); server.listen(0, '127.0.0.1', done) })
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${WAY}`, ended,
    async close() {
      stop.abort()
      end(false)
      server.closeAllConnections()
      await new Promise<void>((done) => { server.close(() => done()) })
    },
  }
}

async function textOf(request: IncomingMessage): Promise<string | undefined> {
  const parts: Buffer[] = []
  let bytes = 0
  for await (const part of request as AsyncIterable<Buffer>) {
    bytes += part.length
    if (bytes > MOST_BYTES) return undefined
    parts.push(part)
  }
  return Buffer.concat(parts).toString('utf8')
}

/** What goes to the model where [body] asks the one question, made anew: whatever stood beside it, a prompt, tools or who asks, goes nowhere with our key. */
function theQuestion(body: string): string | undefined {
  try {
    const { model, max_tokens: tokens, stream, messages } = JSON.parse(body) as { model?: unknown; max_tokens?: unknown; stream?: unknown; messages?: Array<{ role?: unknown; content?: unknown }> }
    if (model !== ONE_MODEL || typeof tokens !== 'number' || tokens > MOST_TOKENS || messages?.length !== 1 || messages[0]!.role !== 'user') return undefined
    const { content } = messages[0]!
    const said = typeof content === 'string' ? [content] : Array.isArray(content) ? content.map((block: { type?: unknown; text?: unknown }) => (block.type === 'text' ? block.text : undefined)) : []
    if (said.length !== 1 || said[0] !== ONE_QUESTION) return undefined
    return JSON.stringify({ model: ONE_MODEL, max_tokens: tokens, stream: stream === true, thinking: { type: 'disabled' }, messages: [{ role: 'user', content: ONE_QUESTION }] })
  } catch { return undefined }
}
