import { readFileSync } from 'node:fs'
import { createApp } from '../src/app.js'
import { createBoxStore } from '../src/boxes.js'
import { createSeedtallyClient } from '../src/seedtally/client.js'

const FIXTURES = new URL('./fixtures/seedtally/', import.meta.url)

/** A recorded Seedtally body from test/fixtures/seedtally/. */
export function recorded(name) {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'))
}

/** A `send` for the Seedtally client that gives each request the next of `replies`, and keeps every request in `sent`. */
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

/** TC-0412 as data/boxes.json has it. */
export function okonjoBox() {
  return { ref: 'TC-0412', seedtallyId: 'ssub_7Qd2LmW9xKe4Rt', household: 'Okonjo', plan: 'medium' }
}

/** The app over `boxes`, its Seedtally calls answered by `send`. */
export function appWith(boxes, send = replying()) {
  const store = createBoxStore(boxes)
  const app = createApp({ boxes: store, seedtally: createSeedtallyClient({ apiKey: 'sandbox-key', send }) })
  return { app, store, send }
}
