import { describe, expect, it } from 'vitest'
import type { LabelledAccount } from '../../accounts/labels.js'
import { accountsIn, accountsOf } from './accounts.js'

const NOW = Date.parse('2026-12-29T09:00:00.000Z'), HOUR = 3_600_000
const at = (hours: number): string => new Date(NOW + hours * HOUR).toISOString()
/** An account as a computer's accounts service answers it. */
const account = (more: Partial<LabelledAccount> = {}): LabelledAccount => ({
  label: 'System default', state: 'ready', fiveHour: null, week: { usedPercent: 56, resetsAt: NOW + 100 * HOUR }, readAt: NOW - 60_000,
  limited: null, limitedModels: [], agents: ['api'], moreAgents: 0, newAgents: true, yours: false, ...more,
})
const reply = (claude: unknown[], codex: unknown[] = []): Record<string, unknown> => ({ labels: true, engines: [{ engine: 'claude', accounts: claude }, { engine: 'codex', accounts: codex }] })
const of = (...there: Array<[machine: string, reply: Record<string, unknown>]>): ReturnType<typeof accountsOf> =>
  accountsOf(there.map(([machine, answer]) => ({ machine, accounts: accountsIn(answer, NOW)! })), NOW)

describe('the person\'s accounts', () => {
  it('are what each computer\'s service tells, by the name they gave it, and nothing else of it', () => {
    const spent = account({ label: 'Work', state: 'limited', fiveHour: { usedPercent: 100, resetsAt: NOW + 2 * HOUR }, limited: { by: '5h', until: NOW + 2 * HOUR }, limitedModels: [{ model: 'Opus', until: NOW + 90 * HOUR }] })
    expect(of(['Desk', { ...reply([{ ...spent, email: 'a@b.c', key: '0123456789abcdef' }], [account({ week: { usedPercent: 8.4, resetsAt: null } })]) }])).toEqual([
      { name: 'Work', engine: 'Claude Code', machines: ['Desk'], atLimit: at(2), limits: [
        { window: 'session', used: 100, resetsAt: at(2), at: at(-1 / 60) },
        { window: 'week', used: 56, resetsAt: at(100), at: at(-1 / 60) },
        { window: 'week', model: 'Opus', used: 100, resetsAt: at(90), at: at(-1 / 60) },
      ] },
      { name: 'System default', engine: 'Codex', machines: ['Desk'], limits: [{ window: 'week', used: 8.4, at: at(-1 / 60) }] },
    ])
  })

  it('are one where several computers are signed in to it, though each calls its own login the same', () => {
    const other = account({ week: { usedPercent: 80, resetsAt: NOW + 91 * HOUR } })
    const all = of(
      ['Desk', reply([account()])], ['Laptop', reply([account({ week: { usedPercent: 57, resetsAt: NOW + 100 * HOUR }, readAt: NOW - 1_000 })])],
      ['Mini', reply([other])], ['Tower', reply([{ ...account(), label: 'Home' }])])
    expect(all).toMatchObject([
      // By its newest reading, and by the name it was given on one of them.
      { name: 'Home', machines: ['Desk', 'Laptop', 'Tower'], limits: [{ used: 57 }] },
      { name: 'System default', machines: ['Mini'], limits: [{ used: 80 }] },
    ])
    expect(all).toHaveLength(2)
  })

  it('are two where only the hour of their reset is the same, or only the engine\'s name', () => {
    expect(of(['Desk', reply([account()])], ['Laptop', reply([account({ week: { usedPercent: 12, resetsAt: NOW + 100 * HOUR } })])])).toHaveLength(2)
    expect(of(['Desk', reply([account({ week: null, readAt: null })])], ['Laptop', reply([account({ week: null, readAt: null })])])).toHaveLength(2)
    expect(of(['Desk', reply([account()], [account()])])).toHaveLength(2)
  })

  it('are one by a name they gave it, also where one computer could not read its use', () => {
    expect(of(['Desk', reply([account({ label: 'Work', state: 'unknown', week: null, readAt: null })])], ['Laptop', reply([account({ label: 'Work' })])]))
      .toMatchObject([{ name: 'Work', machines: ['Desk', 'Laptop'], limits: [{ used: 56 }] }])
  })

  it('have no window that has reset since, and are at no limit that is over', () => {
    const spent = account({ state: 'limited', week: { usedPercent: 100, resetsAt: NOW - 1 }, limited: { by: 'week', until: NOW - 1 } })
    expect(of(['Desk', reply([spent])])).toEqual([{ name: 'System default', engine: 'Claude Code', machines: ['Desk'], limits: [] }])
  })

  it('leave out one that is signed out or has no subscription, and what can be no name of one', () => {
    expect(of(['Desk', reply([account({ state: 'signed_out' }), account({ state: 'no_subscription' }), account({ state: 'missing' }), account({ label: 'a@b.c' }), account({ label: 'two\nlines' }), null, { label: 7 }])])).toEqual([])
    expect(of(['Desk', reply([account({ state: 'unknown', week: null, readAt: null })])])).toMatchObject([{ limits: [] }])
  })

  it('are no answer from a Harness that knows no names, or could not read them', () => {
    expect(accountsIn({ engines: [{ engine: 'claude', accounts: [{ email: 'a@b.c' }] }] }, NOW)).toBeNull()
    expect(accountsIn({ error: 'SERVICE_UNAVAILABLE' }, NOW)).toBeNull()
  })
})
