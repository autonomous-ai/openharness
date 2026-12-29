import { readFileSync } from 'node:fs'
import { createApp } from '../src/app.js'
import { createOrderStore } from '../src/orders.js'
import { createRillstockClient } from '../src/rillstock/client.js'

const FIXTURES = new URL('./fixtures/rillstock/', import.meta.url)

/** A recorded Rillstock body from test/fixtures/rillstock/. */
export function recorded(name) {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'))
}

/** A `send` for the Rillstock client that gives each request the next of `replies`, and keeps every request in `sent`. */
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

/** TF-3051 as data/orders.json has it, delivered on `deliveredAt`. */
export function deliveredOrder(deliveredAt = '2026-11-27T11:42:00Z') {
  return {
    ref: 'TF-3051', rillstockId: 'rord_f46gxMmMQ15qnK', status: 'delivered', deliveredAt, currency: 'usd', total: 6400,
    items: [{ name: 'Linen apron, rust', quantity: 2, price: 3200 }],
  }
}

/** TF-3062, paid and not shipped yet. */
export function paidOrder() {
  return {
    ref: 'TF-3062', rillstockId: 'rord_Ks8vQ2nLw4TbYe', status: 'paid', currency: 'usd', total: 4750,
    items: [{ name: 'Waxed canvas tote', quantity: 1, price: 3900 }, { name: 'Beeswax wraps, set of three', quantity: 1, price: 850 }],
  }
}

/** The app over `orders`, its Rillstock calls answered by `send`. */
export function appWith(orders, send = replying()) {
  const store = createOrderStore(orders)
  const app = createApp({ orders: store, rillstock: createRillstockClient({ apiKey: 'sandbox-key', send }) })
  return { app, store, send }
}
