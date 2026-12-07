import { readFileSync } from 'node:fs'
import { createApp } from '../src/app.js'
import { createDirectory } from '../src/directory.js'
import { createDueslateClient } from '../src/dueslate/client.js'
import { createLoanStore } from '../src/loans.js'

/** A recorded Dueslate body from test/fixtures/dueslate/. */
export function recorded(name) {
  return JSON.parse(readFileSync(new URL(`./fixtures/dueslate/${name}`, import.meta.url), 'utf8'))
}

/** data/<name>.json */
export function data(name) {
  return JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'))
}

/** A `send` for the Dueslate client that gives each request the next of `replies`, and keeps every request in `sent`. */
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

/** The desk over data/, on the day `on` (noon in London), its Dueslate calls answered by `send`. */
export function deskOn(on, { loans = data('loans'), send = replying() } = {}) {
  const store = createLoanStore(loans)
  const app = createApp({
    loans: store, members: createDirectory(data('members')), tools: createDirectory(data('tools')),
    dueslate: createDueslateClient({ apiKey: 'sandbox-key', send }), now: () => new Date(`${on}T12:00:00Z`),
  })
  return { app, store, send }
}
