import { describe, expect, it } from 'vitest'
import { readSwitchAccounts } from './setting.js'

/** The daemon's local HTTP as the service meets it: its answer to `GET /api/experimental-settings`, and what was asked. */
function daemon(answer: () => { status: number; body: unknown } | Error) {
  const asked: { url: string; method: string; headers: Record<string, string> }[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    asked.push({ url, method: String(init.method), headers: init.headers as Record<string, string> })
    const reply = answer()
    if (reply instanceof Error) throw reply
    return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status: reply.status })
  }) as unknown as typeof globalThis.fetch
  return { asked, read: readSwitchAccounts({ fetch, port: 4321, headers: () => ({ 'X-Harness-Local': 'made-up' }) }) }
}
const account = (features: Record<string, unknown>) => ({ status: 200, body: { success: true, data: { accountId: 'acct', revision: 3, features } } })

describe('the automatic setting, as the daemon serves the account\'s experiments to its clients', () => {
  it('is on only where the account says switch_accounts is true', async () => {
    const on = daemon(() => account({ switch_accounts: true, agent_messages: false }))
    expect(await on.read()).toBe(true)
    expect(on.asked).toEqual([{ url: 'http://127.0.0.1:4321/api/experimental-settings', method: 'GET', headers: { 'x-adapter-local': '1', 'X-Harness-Local': 'made-up' } }])
    for (const features of [{ switch_accounts: false }, {}, { switch_accounts: 'true' }]) expect(await daemon(() => account(features)).read()).toBe(false)
  })

  it.each<[string, () => { status: number; body: unknown } | Error]>([
    ['a backend from before it', () => account({ agent_messages: true })],
    ['signed out', () => ({ status: 409, body: { error: { code: 'SIGNED_OUT' } } })],
    ['the account out of reach', () => ({ status: 502, body: { error: { code: 'UNAVAILABLE' } } })],
    ['a refusal of the account', () => ({ status: 200, body: { success: false } })],
    ['an answer that is no JSON', () => ({ status: 200, body: 'not json' })],
    ['no account in it', () => ({ status: 200, body: { success: true, data: null } })],
    ['no daemon', () => Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } })],
  ])('is off with %s', async (_, answer) => {
    expect(await daemon(answer).read()).toBe(false)
  })
})
