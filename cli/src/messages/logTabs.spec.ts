import { describe, expect, it } from 'vitest'
import type { Member } from './directory.js'
import { LOG_TABS_MAX, logTabsFor, parseLogTabs } from './logTabs.js'

/* The tabs a log entry is under (docs/plans/2026-12-10-account-agent-messages-design.md, section 3, "The log"). This
 * computer is m1; T1..T4 are the account's own tabs. */

const lead: Member = { machineId: 'm1', agentId: 'lead' }
const api: Member = { machineId: 'm1', agentId: 'api' }
const web: Member = { machineId: 'm2', agentId: 'web' }
const bob: Member = { machineId: 'mB', agentId: 'bob', accountId: 'u-bob' }

/** [tabs]: each harness's own tabs, by agent id; another account's harness has none. */
const logTabs = (tabs: Record<string, string[]>, from: Member, to: Member[], primary: string) =>
  logTabsFor({ from, to, primary, here: (m) => m.machineId === 'm1', tabsOf: (m) => tabs[m.agentId] ?? [] })

describe('logTabsFor', () => {
  it('a sender and recipient who share a tab: once there, and marked in the sender\'s other tab', () => {
    expect(logTabs({ lead: ['T1', 'T2'], api: ['T1'] }, lead, [api], 'T1'))
      .toEqual([{ tabId: 'T1' }, { tabId: 'T2', other: { way: 'to', tabIds: ['T1'] } }])
  })

  it('the sender\'s computer, recipient elsewhere in another tab', () => {
    expect(logTabs({ lead: ['T1'], web: ['T3'] }, lead, [web], 'T1')).toEqual([{ tabId: 'T1', other: { way: 'to', tabIds: ['T3'] } }])
  })

  it('the receiving computer: each of the recipient\'s tabs, from the sender\'s', () => {
    expect(logTabs({ web: ['T1'], api: ['T3', 'T4'] }, web, [api], 'T1'))
      .toEqual([{ tabId: 'T3', other: { way: 'from', tabIds: ['T1'] } }, { tabId: 'T4', other: { way: 'from', tabIds: ['T1'] } }])
    // A tab the sender is in too is that tab's entry, unmarked.
    expect(logTabs({ web: ['T1', 'T3'], api: ['T3', 'T4'] }, web, [api], 'T3'))
      .toEqual([{ tabId: 'T3' }, { tabId: 'T4', other: { way: 'from', tabIds: ['T3'] } }])
  })

  it('both ends here, two tabs, each once', () => {
    expect(logTabs({ lead: ['T1'], api: ['T3'] }, lead, [api], 'T1'))
      .toEqual([{ tabId: 'T1', other: { way: 'to', tabIds: ['T3'] } }, { tabId: 'T3', other: { way: 'from', tabIds: ['T1'] } }])
    // The sender's rule wins a tab both give: T1, where one recipient is not.
    expect(logTabs({ lead: ['T1'], api: ['T1'], web: ['T3'] }, lead, [api, web], 'T1'))
      .toEqual([{ tabId: 'T1', other: { way: 'to', tabIds: ['T3'] } }])
  })

  it('both ends here, one tab: as before', () => {
    expect(logTabs({ lead: ['T1'], api: ['T1'] }, lead, [api], 'T1')).toEqual([])
    // The receiving computer, the recipient in the sender's tab alone.
    expect(logTabs({ web: ['T1'], api: ['T1'] }, web, [api], 'T1')).toEqual([])
    // No end here is in an own tab any more (its recipient left every tab while the message waited).
    expect(logTabs({ web: ['T1'] }, web, [api], 'T1')).toEqual([])
  })

  it('a message in another account\'s tab: as before', () => {
    expect(logTabs({ lead: ['T1'] }, lead, [bob], 's2')).toEqual([])
    expect(logTabs({ lead: ['T1'] }, bob, [lead], 's2')).toEqual([])
    // Two of the account's own harnesses who also share an own tab, messaging in another account's.
    expect(logTabs({ lead: ['T1'], api: ['T1', 'T3'] }, lead, [api], 's2')).toEqual([])
  })

  it('several recipients: each one\'s first tab, once, at most 8', () => {
    const r = (n: number): Member => ({ machineId: 'm2', agentId: `r${n}` })
    expect(logTabs({ lead: ['T1'], r1: ['T3', 'T4'], r2: ['T3'], r3: ['T1', 'T2'], r4: ['T4'] }, lead, [r(1), r(2), r(3), r(4)], 'T1'))
      .toEqual([{ tabId: 'T1', other: { way: 'to', tabIds: ['T3', 'T4'] } }])
    const tabs: Record<string, string[]> = { lead: ['T1'] }
    for (let n = 0; n < 10; n++) tabs[`r${n}`] = [`X${n}`]
    expect(logTabs(tabs, lead, Array.from({ length: 10 }, (_, n) => r(n)), 'T1'))
      .toEqual([{ tabId: 'T1', other: { way: 'to', tabIds: ['X0', 'X1', 'X2', 'X3', 'X4', 'X5', 'X6', 'X7'] } }])
  })

  it('at most 64 tabs, the sender\'s first', () => {
    const many = Array.from({ length: LOG_TABS_MAX + 6 }, (_, n) => `T${n}`)
    const tabs = logTabs({ lead: many.slice(0, 40), api: many.slice(40) }, lead, [api], 'T0')
    expect(tabs).toHaveLength(LOG_TABS_MAX)
    expect(tabs[0]).toEqual({ tabId: 'T0', other: { way: 'to', tabIds: ['T40'] } })
    expect(tabs.at(-1)).toEqual({ tabId: `T${LOG_TABS_MAX - 1}`, other: { way: 'from', tabIds: ['T0'] } })
  })
})

describe('parseLogTabs', () => {
  const ids = (n: number, prefix = 'T') => Array.from({ length: n }, (_, i) => `${prefix}${i}`)

  it('reads back what it wrote, and only its fields', () => {
    const saved = [{ tabId: 'T1' }, { tabId: 'T2', other: { way: 'to', tabIds: ['T1'] } }, { tabId: 'T3', other: { way: 'from', tabIds: ['T1'] } }]
    expect(parseLogTabs(saved)).toEqual(saved)
    expect(parseLogTabs([{ tabId: 'T1', name: 'app', other: { way: 'to', tabIds: ['T2'], at: 1 } }]))
      .toStrictEqual([{ tabId: 'T1', other: { way: 'to', tabIds: ['T2'] } }])
    expect(parseLogTabs([])).toEqual([])
    expect(parseLogTabs(ids(LOG_TABS_MAX).map((tabId) => ({ tabId })))).toHaveLength(LOG_TABS_MAX)
    expect(parseLogTabs([{ tabId: 'x'.repeat(64), other: { way: 'from', tabIds: ids(8, 'y'.repeat(63)) } }])).toHaveLength(1)
  })

  it('refuses a non-array, more than 64, a tab id over 64 characters, a way other than to/from, more than 8 tabIds', () => {
    for (const bad of [
      null, 'T1', { tabId: 'T1' }, [null], ['T1'], [{}], [{ tabId: 7 }], [{ tabId: '' }],
      ids(LOG_TABS_MAX + 1).map((tabId) => ({ tabId })),
      [{ tabId: 'x'.repeat(65) }],
      [{ tabId: 'T1', other: { way: 'via', tabIds: ['T2'] } }],
      [{ tabId: 'T1', other: { tabIds: ['T2'] } }],
      [{ tabId: 'T1', other: { way: 'to', tabIds: ids(9) } }],
      [{ tabId: 'T1', other: { way: 'to', tabIds: [] } }],
      [{ tabId: 'T1', other: { way: 'to', tabIds: 'T2' } }],
      [{ tabId: 'T1', other: { way: 'to', tabIds: ['x'.repeat(65)] } }],
      [{ tabId: 'T1', other: { way: 'to', tabIds: [''] } }],
      [{ tabId: 'T1', other: null }],
      // Never twice in one tab.
      [{ tabId: 'T1' }, { tabId: 'T1', other: { way: 'from', tabIds: ['T2'] } }],
    ]) expect(parseLogTabs(bad), JSON.stringify(bad)).toBeNull()
  })
})
