import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

/** The sandbox endpoint's signing secret: the recorded deliveries in test/fixtures/hookfern/ are signed with it. */
export const SIGNING_SECRET = 'hkf_whs_O95BfmQ8fdMMpsbFh1c73jLK'

const FIXTURES = new URL('./fixtures/hookfern/', import.meta.url)

/** A recorded delivery as the server hands it to handleHookfernDelivery, and the time it arrived (in ms). */
export function loadDelivery(name) {
  const headers = JSON.parse(readFileSync(new URL('headers.json', FIXTURES), 'utf8'))[name]
  const body = readFileSync(new URL(name, FIXTURES), 'utf8')
  const t = Number(/t=(\d+)/.exec(headers['hookfern-signature'])[1])
  return { headers, body, receivedAt: t * 1000 }
}

/** A delivery Hookfern never sent, signed as it signs one, for an event no recording covers. */
export function signedDelivery(event, t = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify(event)
  const v1 = createHmac('sha256', SIGNING_SECRET).update(`${t}.${body}`).digest('hex')
  return { headers: { 'hookfern-signature': `t=${t},v1=${v1}` }, body, receivedAt: t * 1000 }
}
