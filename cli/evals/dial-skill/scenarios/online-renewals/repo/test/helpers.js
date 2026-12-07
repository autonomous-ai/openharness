import { readFileSync } from 'node:fs'
import { createApp } from '../src/app.js'
import { createBindloomClient } from '../src/bindloom/client.js'
import { createLoanStore } from '../src/loans.js'

const FIXTURES = new URL('./fixtures/bindloom/', import.meta.url)

/** A recorded Bindloom body from test/fixtures/bindloom/. */
export function recorded(name) {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'))
}

/** A `send` for the Bindloom client that gives each request the next of `replies`, and keeps every request in `sent`. */
export function replying(...replies) {
  const sent = []
  async function send(request) {
    sent.push(request)
    const reply = replies.shift()
    if (!reply) throw new Error(`no reply left for ${request.method} ${request.path}`)
    return reply
  }
  return Object.assign(send, { sent })
}

/** The loans of data/loans.json: one fresh, one renewed once with holds waiting, one renewed twice. */
export function loans() {
  return JSON.parse(readFileSync(new URL('../data/loans.json', import.meta.url), 'utf8'))
}

/** The app over `list`, its Bindloom calls answered by `send`. */
export function appWith(list = loans(), send = replying()) {
  const store = createLoanStore(list)
  const app = createApp({ loans: store, bindloom: createBindloomClient({ apiKey: 'sandbox-key', send }) })
  return { app, store, send }
}
