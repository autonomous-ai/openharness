import { describe, expect, it, vi } from 'vitest'
import { readTeam, reportFor, liveQuestion, type TeamRead } from './chiefLive.js'
import type { PlayerSession } from './playerLibrary.js'
const at = Date.now()
const hour = 3600000
const date = (delta = 0) => new Date(at + delta).toISOString()
const worker: PlayerSession = {
  id: 'a',
  name: 'private worker',
  engine: 'codex',
  status: 'working',
  machineId: 'here',
  lastActivityAt: at,
}
const url = 'https://github.com/team/repo/pull/1'
const profile = {
  state: 'ready',
  label: 'private account',
  agents: ['private worker'],
  readAt: at,
  week: { usedPercent: 51, resetsAt: at + hour },
}
const cap = {
  ...profile,
  state: 'limited',
  limited: { by: 'week', until: at + hour },
  week: { usedPercent: 100, resetsAt: at + hour },
}
const quota = {
  labels: true,
  engines: [
    { engine: 'claude', accounts: [cap] },
    { engine: 'codex', accounts: [profile] },
  ],
}
const row = { url, status: 'found', state: 'Open', ci: 'failing', title: 'private PR' }
const data: TeamRead = { accounts: [quota], rows: [row], partial: false }
describe('live team evidence', () => {
  it('reads accounts beyond the three CI computers with at most three simultaneous connections', async () => {
    let active = 0, high = 0, checks = 0
    const agents = Array.from({ length: 5 }, (_, i) => ({ ...worker, machineId: String(i) }))
    const data = await readTeam(agents, new AbortController().signal, {
      local: '0',
      open: async () => {
        high = Math.max(high, ++active)
        return {
          close: () => { active-- },
          request: vi.fn(async (op: string) => {
            if (op === 'accounts_list') return quota
            if (op === 'agents_list') checks++
            return { agents: [] }
          }),
        }
      },
    })
    expect(data.accounts).toHaveLength(5)
    expect(high).toBeLessThanOrEqual(3)
    expect(active).toBe(0)
    expect(checks).toBe(3)
  })
  it('shows the real number of accounts and never counts two limits as two accounts', () => {
    const both = { ...profile, fiveHour: { usedPercent: 97, resetsAt: at + hour } }
    const users = [cap, both, profile, profile, { ...profile, readAt: at - 3 * hour }]
    const r = reportFor({
      accounts: [{ labels: true, engines: [
        { engine: 'claude', accounts: [...users, { ...cap, paused: true }] },
        { engine: 'codex', accounts: Array.from({ length: 10 }, () => profile) },
      ] }],
      rows: [], partial: false,
    }, at)
    expect(r.frame).toMatchObject({
      claudePool: { total: 5, ready: 3, low: 1, limited: 1, reset: expect.any(String) },
      codexPool: { total: 10, ready: 10, low: 0, limited: 0 },
    })
    expect(r.quota).toMatch(/3 of 5 Claude.*10 of 10 Codex/)
    expect(r.frame.claudePool?.left).toEqual([0, 3, 49, 49, -1])
    expect(r.frame.codexPool?.left).toEqual(Array(10).fill(49))
    expect(JSON.stringify(r)).not.toMatch(/private|label|worker|readAt/)
  })
  it('keeps entries with no reading separate and never combines two computers by account label', () => {
    const r = reportFor({ accounts: [quota, quota, { labels: true, engines: [
      { engine: 'codex', accounts: [{ ...profile, readAt: null }] },
    ] }], rows: [], partial: false }, at)
    expect(r.frame).toMatchObject({ claudePool: { total: 2, limited: 2, ready: 0 },
      codexPool: { total: 3, ready: 2, limited: 0 } })
  })
  it('counts each URL once, treats closed passing work as unmerged and excludes yesterday', () => {
    const r = reportFor(
      {
        ...data,
        rows: [
          row,
          row,
          { ...row, url: url + '1', state: 'Closed', ci: 'passing' },
          { ...row, url: url + '2', state: 'Merged', mergedAt: date() },
          { ...row, url: url + '3', state: 'Merged', mergedAt: date(-48 * hour) },
          { ...row, url: url + '4', ci: 'pending' },
        ],
      },
      at,
    )
    expect(r.frame).toMatchObject({ t: 'chief.live', claudeLeft: 0, codexLeft: 49, merged: 1, failing: 1, pending: 1 })
    expect(JSON.stringify(r)).not.toMatch(/private|github|team\/repo/)
    expect(r.flags.map((x) => x.kind)).toEqual(['limit', 'ci'])
    expect(r.quota).toMatch(/Claude.*(used|left|exhausted|limit).*Codex.*49%/)
    expect(r.ci).toMatch(/1 merged today/)
  })
  it('omits stale reports, past resets, spoofed URLs and missing checks', () => {
    const r = reportFor(
      {
        accounts: [
          {
            ...quota,
            engines: [
              { engine: 'claude', accounts: [{ ...profile, readAt: at - 6 * hour }] },
              {
                engine: 'codex',
                accounts: [{ ...cap, limited: null, week: { usedPercent: 100, resetsAt: at - 300 } }],
              },
            ],
          },
        ],
        rows: [
          { ...row, url: 'https://invalid.test/pull/1' },
          { ...row, status: 'unavailable' },
        ],
        partial: true,
      },
      at,
    )
    expect(r.frame.claudeLeft).toBeUndefined()
    expect(r.frame.codexLeft).toBeUndefined()
    expect(r.frame.merged).toBeUndefined()
    expect(r.flags).toEqual([])
    expect(r.ci).toMatch(/couldn’t verify/i)
  })
  it('warns for the tightest active window and never tells the model which account', () => {
    const r = reportFor(
      {
        ...data,
        rows: [],
        accounts: [
          {
            labels: true,
            engines: [
              {
                engine: 'codex',
                accounts: [
                  { ...profile, fiveHour: { usedPercent: 94, resetsAt: at + hour } },
                  { ...cap, agents: [] },
                ],
              },
            ],
          },
        ],
      },
      at,
    )
    expect(r.frame.codexLeft).toBe(6)
    expect(r.flags[0]?.line).toMatch(/6%/)
    expect(JSON.stringify(r)).not.toContain('private')
  })
  it('keeps work instructions out of the read-only voice path', () => {
    expect(liveQuestion('What did we ship today?')).toBe('ci')
    expect(liveQuestion('How much Claude do I have left?')).toBe('quota')
    expect(liveQuestion('How is CI doing?')).toBe('ci')
    expect(liveQuestion('Tell Delta to fix CI.')).toBeUndefined()
  })
  it('bounds fanout, validates links from the owner, and closes the line', async () => {
    const close = vi.fn()
    const agents = Array.from({ length: 100 }, (_, i) => ({ ...worker, id: 'a' + i }))
    const request = vi.fn(async (type: string, payload: any) => {
      if (type === 'agents_list')
        return {
          agents: agents.map((a, i) => ({
            ...a,
            gitContext: {
              history: {
                pullRequests: [
                  { url: url + i, at: date() },
                  { url: 'file:///foo', at: date() },
                ],
              },
            },
          })),
        }
      if (type === 'accounts_list') return quota
      if (type === 'git_pull_requests_status')
        return { rows: payload.urls.map((url: string) => ({ ...row, url })).concat([{ ...row, url: url + '90999' }]) }
      throw Error('unexpected read')
    })
    const r = await readTeam(agents, new AbortController().signal, {
      local: 'here',
      open: async () => ({ request, close }),
    })
    expect(r.rows.length).toBeGreaterThan(0)
    expect(r.rows.length).toBeLessThanOrEqual(12)
    expect(r.partial).toBe(true)
    expect(r.rows.some((p) => p.url === url + '90999')).toBe(false)
    expect(JSON.stringify(request.mock.calls)).not.toContain('file:')
    expect(close).toHaveBeenCalledOnce()
  })
})
