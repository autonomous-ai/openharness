/** The end of a test that made accounts (e2e/harness/accounts.ts `clear`, #6122): what it does of a Remove that is refused, over
 *  a client that answers for the daemon. A real switch that ends after its agent is accountMoveAll.e2e.ts's. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountsDaemon, type Json } from '../../e2e/harness/accounts.js'

const ACCOUNT = 'account-1', AGENT = 'agent-1'
const IN_USE = { error: 'IN_USE', agents: [AGENT] }

/** One agent and one account, whose Remove is given [answers] in turn, the last one from then on. `asked`: how often it was asked. */
function daemon(...answers: Json[]): { on: AccountsDaemon; asked(): number } {
  let agents = [{ id: AGENT, sessionId: 'session-1', createdAt: '2026-12-24T00:00:00.000Z' }], asked = 0
  const request = async (type: string, { mode }: Json): Promise<Json> => {
    if (type === 'agents_list') return { agents }
    if (type === 'agent_purge' && mode === 'inspect') return { reviewId: 'review-1' }
    if (type === 'agent_purge') {
      agents = []
      return { deleted: true }
    }
    if (type === 'accounts_remove') return answers[Math.min(asked++, answers.length - 1)]
    throw new Error(`not asked of a daemon by clear: ${type}`)
  }
  // Its constructor and its accounts are private: a real one is made by a daemon alone, and none runs here.
  const Made = AccountsDaemon as unknown as new (d: unknown, client: unknown) => AccountsDaemon
  const on = new Made({}, { request })
  ;(on as unknown as { accounts: Json[] }).accounts.push({ engine: 'claude', id: ACCOUNT, home: '/made-up' })
  return { on, asked: () => asked }
}

/** How [on]'s clear ends, and how long it took by the clock it waits by, which stands still but for it. */
async function cleared(on: AccountsDaemon): Promise<{ error?: string; ms: number }> {
  vi.useFakeTimers()
  const from = Date.now()
  let end: { error?: string; ms: number } | undefined
  void on.clear().then(() => { end = { ms: Date.now() - from } }, (error: Error) => { end = { error: error.message, ms: Date.now() - from } })
  for (let i = 0; !end && i < 200; i++) await vi.advanceTimersByTimeAsync(1_000)
  return end ?? { error: 'clear did not end', ms: Date.now() - from }
}

afterEach(() => { vi.useRealTimers() })

describe('the end of a test that made accounts', () => {
  it('asks again for an account that the switch of the agent it just deleted still goes to', async () => {
    const { on, asked } = daemon(IN_USE, { ok: true })
    expect((await cleared(on)).error).toBeUndefined()
    expect(asked()).toBe(2)
  })

  it('fails after a minute when that switch never ends, by the account and the agent', async () => {
    const { on, asked } = daemon(IN_USE), { error, ms } = await cleared(on)
    expect(error).toContain(ACCOUNT)
    expect(error).toContain(AGENT)
    expect(ms).toBeGreaterThanOrEqual(60_000)
    expect(ms).toBeLessThan(62_000)
    expect(asked()).toBeGreaterThan(1)
  })

  it.each<[string, Json]>([
    ['an agent it did not delete', { error: 'IN_USE', agents: ['agent-2'] }],
    ['an agent it did not delete beside the one it did', { error: 'IN_USE', agents: [AGENT, 'agent-2'] }],
    ['no agent by name', { error: 'IN_USE', agents: [] }],
    ['a sign-out that failed', { error: 'SIGN_OUT_FAILED' }],
    ['a service that is away for a moment', { error: 'SERVICE_UNAVAILABLE', service: 'accounts', retryable: true }],
  ])('fails at once for %s', async (_, answer) => {
    const { on, asked } = daemon(answer), { error, ms } = await cleared(on)
    expect(error).toContain(`accounts_remove: ${JSON.stringify(answer)}`)
    expect(ms).toBeLessThan(2_000)
    expect(asked()).toBe(1)
  })
})
