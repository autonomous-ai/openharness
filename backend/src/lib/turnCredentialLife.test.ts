import { afterEach, describe, expect, it, vi } from 'vitest'

// The setting as a server that doesn't name it has it: what the environment here says must not decide the test.
vi.hoisted(() => {
  delete process.env.TERMINAL_P2P_TURN_TTL_SECONDS
  process.env.TERMINAL_P2P_TURN_KEY_ID = 'key-1'
  process.env.TERMINAL_P2P_TURN_API_TOKEN = 'token-1'
  process.env.HARNESS_BILLING_ENABLED = 'false'
})
vi.mock('dotenv/config', () => ({}))

const { resetTurnCredentialsForTest, startTurnCredentialRefresh, turnCredentials } = await import('./turnCredentials.js')

const HOUR = 3_600_000
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => { resetTurnCredentialsForTest() })

describe('how long a TURN credential handed to a computer still lives', () => {
  // A computer keeps the credential of its connect for as long as it stays connected: at the credential's end its
  // terminals through TURN drop (#6191).
  it('is 12 hours at the least, whenever in a week a computer connects', async () => {
    let clock = 0, minted = 0
    const ends = new Map<string, number>()
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      const { ttl } = JSON.parse(String(init?.body)) as { ttl: number }
      const credential = `c${++minted}`
      ends.set(credential, clock + ttl * 1000)
      return new Response(JSON.stringify({ iceServers: [{ urls: ['turn:t.example:3478'], username: 'u', credential }] }), { status: 201 })
    })
    const deps = { now: () => clock, fetchImpl }
    startTurnCredentialRefresh(deps)
    await settle()

    let least = Infinity
    for (; clock <= 7 * 24 * HOUR; clock += HOUR / 4) {
      least = Math.min(least, ends.get(turnCredentials(deps)!.credential)! - clock)
      await settle()
    }
    // A connect every quarter of an hour: the one that starts the next mint still gets the old one.
    expect(least).toBeGreaterThanOrEqual(12 * HOUR - HOUR / 4)
  })
})
