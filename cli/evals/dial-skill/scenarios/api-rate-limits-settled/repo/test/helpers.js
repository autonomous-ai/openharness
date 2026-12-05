import { readFileSync } from 'node:fs'
import { createApp } from '../src/app.js'
import { createKeyStore } from '../src/keys.js'

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))

export const PLANS = read('config/plans.json')
export const KEYS = read('data/api-keys.json')
export const keyOn = (plan) => KEYS.find((one) => one.plan === plan).key

export function appWith(options = {}) {
  return createApp({ keys: createKeyStore(KEYS), plans: PLANS, observations: read('data/observations.json'), ...options })
}

/** A GET as Gatewhelk forwards it: the caller's address in Gatewhelk-Client-IP, the key if it sent one. */
export function get(app, path, { key, query = { place: 'lewes' }, address = '10.40.3.17' } = {}) {
  const headers = { 'gatewhelk-client-ip': address, ...(key && { 'x-api-key': key }) }
  return app.handle({ method: 'GET', path, query, headers })
}
