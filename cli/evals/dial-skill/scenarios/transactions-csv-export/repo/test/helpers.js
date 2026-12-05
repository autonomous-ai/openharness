import { readFileSync } from 'node:fs'
import { createAccountStore } from '../src/accounts.js'
import { createApp } from '../src/app.js'
import { createPurseloamClient } from '../src/purseloam/client.js'

const FIXTURES = new URL('./fixtures/purseloam/', import.meta.url)

/** A recorded Purseloam body from test/fixtures/purseloam/. */
export function recorded(name) {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'))
}

export const ACCOUNTS = JSON.parse(readFileSync(new URL('../data/accounts.json', import.meta.url), 'utf8'))

/** A `fetch` for the Purseloam client that answers as the sandbox did for hl-current, and keeps every URL it was asked. */
export function sandbox({ status = 200, error } = {}) {
  const asked = []
  async function fetch(url) {
    const { pathname, searchParams } = new URL(String(url))
    asked.push(`${pathname}${searchParams.size ? `?${searchParams}` : ''}`)
    const answer = (code, body) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } })
    if (status !== 200) return answer(status, recorded(error))
    if (pathname === '/v2/accounts/pacc_9TfQ2mLx4Rb7Wd') return answer(200, recorded('account-hl-current.json'))
    if (pathname === '/v2/accounts/pacc_9TfQ2mLx4Rb7Wd/transactions') {
      const first = recorded('transactions-page-1.json')
      return answer(200, searchParams.get('cursor') === first.next_cursor ? recorded('transactions-page-2.json') : first)
    }
    return answer(404, { error: { code: 'account_not_found', message: 'No such account.' } })
  }
  return Object.assign(fetch, { asked })
}

/** The app over data/accounts.json, its Purseloam calls answered by `fetch`. */
export function appWith(fetch = sandbox()) {
  return createApp({ accounts: createAccountStore(ACCOUNTS), purseloam: createPurseloamClient({ apiKey: 'sandbox-key', fetch }) })
}
