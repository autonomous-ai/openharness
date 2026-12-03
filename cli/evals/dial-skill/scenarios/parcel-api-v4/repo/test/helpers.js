import { readFileSync } from 'node:fs'
import { createOrderStore } from '../src/orders.js'
import { createParcelbraeClient } from '../src/parcelbrae/client.js'

const FIXTURES = new URL('./fixtures/parcelbrae/', import.meta.url)
const API = 'https://api.parcelbrae.com'

// What the sandbox answered each request, by method and URL (fixtures/parcelbrae/README.md).
const RECORDED = {
  [`POST ${API}/shipments`]: 'v3/shipment-created.json',
  [`GET ${API}/shipments/pbs_H3nQ8sDz5YcP`]: 'v3/shipment-in-transit.json',
  [`GET ${API}/shipments?status=in_transit`]: 'v3/shipments-in-transit.json',
  [`POST ${API}/v4/shipments`]: 'v4/shipment-created.json',
  [`GET ${API}/v4/shipments/pbs_H3nQ8sDz5YcP`]: 'v4/shipment-in-transit.json',
  [`GET ${API}/v4/shipments?status=in_transit`]: 'v4/shipments-in-transit.json',
}

/** A recorded Parcelbrae body from test/fixtures/parcelbrae/. */
export function recorded(name) {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'))
}

/** A `send` for the Parcelbrae client that answers as the sandbox did, and keeps every request in `sent`. */
export function recordedSend() {
  const sent = []
  async function send(request) {
    sent.push(request)
    const file = RECORDED[`${request.method} ${request.url}`]
    if (!file) return { status: 404, body: { error: { code: 'not_found', message: `No route for ${request.method} ${request.url}.` } } }
    return { status: request.method === 'POST' ? 201 : 200, body: recorded(file) }
  }
  return Object.assign(send, { sent })
}

/** TC-2050, paid and waiting for its label. */
export function paidOrder() {
  return {
    ref: 'TC-2050',
    name: 'Ines',
    status: 'paid',
    address: { name: 'Ines Halloran', line1: 'Flat 2, 9 Quay Row', city: 'Falmouth', postcode: 'TR11 3XQ', country: 'GB' },
    items: [
      { name: 'Smoked lapsang, 100 g tin', quantity: 2, weight_g: 180 },
      { name: 'Stoneware tea cup, moss', quantity: 1, weight_g: 280 },
    ],
  }
}

/** TC-2041, shipped, as its order kept it before Parcelbrae moved its date. */
export function shippedOrder() {
  return {
    ref: 'TC-2041',
    name: 'Rafe',
    status: 'label_bought',
    address: { name: 'Rafe Lindqvist', line1: '41 Chandlers Yard', city: 'Whitby', postcode: 'YO21 9LT', country: 'GB' },
    items: [{ name: 'First flush darjeeling, 50 g', quantity: 3, weight_g: 120 }],
    shipment: {
      id: 'pbs_H3nQ8sDz5YcP',
      status: 'in_transit',
      tracking_no: 'PB4185509214',
      eta: '2026-12-08',
      label_url: 'https://files.parcelbrae.com/labels/pbs_H3nQ8sDz5YcP.pdf',
    },
  }
}

/** The order store and a Parcelbrae client answered by the recordings. */
export function shopWith(orders) {
  const send = recordedSend()
  return { orders: createOrderStore(orders), parcelbrae: createParcelbraeClient({ apiKey: 'sandbox-key', send }), send }
}
