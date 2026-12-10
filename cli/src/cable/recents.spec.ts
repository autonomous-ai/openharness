import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import type { HostAgent } from './hosts/types.js'
import { RECENTS_MAX, TALKED_MAX, TalkedLog, recentItems, recentsKey, type RecentItem } from './recents.js'
import { jsonTokens } from '../testing/jsonTokens.js'

function agent(id: string, over: Partial<HostAgent> = {}): HostAgent {
  return { id, engine: 'claude', name: id, host: 'terminal', app: 'terminal', state: 'idle', lastActivityAt: 0,
    unseenDone: false, ...over }
}

const ids = (items: readonly RecentItem[]) => items.map((i) => i.id)
const NOW = 1_000_000_000

describe('TalkedLog', () => {
  it('a later stamp moves the agent to the front', () => {
    const log = new TalkedLog()
    expect(log.stamp('a', 1)).toBe(true)
    expect(log.stamp('b', 2)).toBe(true)
    expect(log.entries()).toEqual([{ agentId: 'b', at: 2 }, { agentId: 'a', at: 1 }])
    expect(log.stamp('a', 3)).toBe(true)
    expect(log.entries()).toEqual([{ agentId: 'a', at: 3 }, { agentId: 'b', at: 2 }])
    // Already the newest: the order holds.
    expect(log.stamp('a', 4)).toBe(false)
    expect(log.entries()[0]).toEqual({ agentId: 'a', at: 4 })
  })

  it('the 65th agent drops the oldest', () => {
    const log = new TalkedLog()
    for (let i = 0; i <= TALKED_MAX; i++) log.stamp(`a${i}`, i)
    expect(TALKED_MAX).toBe(64)
    expect(log.entries()).toHaveLength(64)
    expect(log.entries().map((e) => e.agentId)).not.toContain('a0')
    expect(log.entries()[0].agentId).toBe('a64')
  })

  it('forget removes the agent and reports a change', () => {
    const log = new TalkedLog()
    log.stamp('a', 1)
    log.stamp('b', 2)
    expect(log.forget('a')).toBe(true)
    expect(log.entries()).toEqual([{ agentId: 'b', at: 2 }])
    expect(log.forget('a')).toBe(false)
  })

  it('keep drops the agents the list no longer holds', () => {
    const log = new TalkedLog()
    log.stamp('a', 1)
    log.stamp('b', 2)
    log.stamp('c', 3)
    expect(log.keep(new Set(['a', 'c']))).toBe(true)
    expect(log.entries().map((e) => e.agentId)).toEqual(['c', 'a'])
    expect(log.keep(new Set(['a', 'c']))).toBe(false)
  })
})

describe('recentItems', () => {
  it('the items list logged agents newest first, then the rest by lastActivityAt, at most 10 (#5122)', () => {
    const agents = Array.from({ length: 14 }, (_, i) => agent(`a${i}`, { lastActivityAt: NOW - 1000 + i }))
    const log = new TalkedLog()
    log.stamp('a2', NOW - 50)
    log.stamp('a0', NOW - 40)
    expect(RECENTS_MAX).toBe(10)
    expect(ids(recentItems(log, agents, NOW))).toEqual(['a0', 'a2', 'a13', 'a12', 'a11', 'a10', 'a9', 'a8', 'a7', 'a6'])
    // After a restart the log is empty: the 10 most recently active.
    expect(ids(recentItems(new TalkedLog(), agents, NOW)))
      .toEqual(['a13', 'a12', 'a11', 'a10', 'a9', 'a8', 'a7', 'a6', 'a5', 'a4'])
  })

  it('RECENTS_MAX is the Pro\'s POD_TALKED_MAX, 10 (#5122)', () => {
    const header = readFileSync(new URL('../../../devices/harness-pro/firmware/main/pod/pod_model.h', import.meta.url), 'utf8')
    const define = /^#define POD_TALKED_MAX (\d+)\b/m.exec(header)
    // A missing define fails here rather than passing on an undefined.
    expect(define, 'pod_model.h defines POD_TALKED_MAX').not.toBeNull()
    const podMax = Number(define![1])
    expect(podMax).toBe(10)
    expect(RECENTS_MAX).toBe(podMax)
  })

  it('an agent no longer listed, or ended, is left out', () => {
    const log = new TalkedLog()
    log.stamp('gone', 1)
    log.stamp('over', 2)
    log.stamp('live', 3)
    const agents = [agent('live'), agent('over', { ended: true }), agent('quiet', { ended: true })]
    expect(ids(recentItems(log, agents, NOW))).toEqual(['live'])
  })

  it('the state maps needs-you to needs, error to done, and idle to idle', () => {
    const agents = [
      agent('n', { state: 'needs-you', lastActivityAt: 5 }),
      agent('w', { state: 'working', lastActivityAt: 4 }),
      agent('d', { state: 'done', lastActivityAt: 3 }),
      agent('e', { state: 'error', lastActivityAt: 2 }),
      agent('i', { state: 'idle', lastActivityAt: 1 }),
    ]
    expect(recentItems(new TalkedLog(), agents, NOW).map((i) => i.state)).toEqual(['needs', 'working', 'done', 'done', 'idle'])
  })

  it('host is the agent\'s first page', () => {
    const agents = [agent('a', { host: 'tmux', app: 'iterm', nest: 'tmux' })]
    expect(recentItems(new TalkedLog(), agents, NOW)[0].host).toBe('iterm')
  })

  it('an id of 48 bytes is left out', () => {
    const agents = [agent('x'.repeat(48), { lastActivityAt: 2 }), agent('y'.repeat(47), { lastActivityAt: 1 })]
    expect(ids(recentItems(new TalkedLog(), agents, NOW))).toEqual(['y'.repeat(47)])
  })

  it('names are cut to 39 bytes', () => {
    const agents = [agent('a', { name: 'n'.repeat(60) })]
    expect(recentItems(new TalkedLog(), agents, NOW)[0].name).toBe('n'.repeat(39))
  })

  it('ageS is clamped to 0..86400', () => {
    const agents = [
      agent('old', { lastActivityAt: NOW - 2 * 86_400_000 }),
      agent('soon', { lastActivityAt: NOW + 5000 }),
      agent('mid', { lastActivityAt: NOW - 90_500 }),
    ]
    const log = new TalkedLog()
    log.stamp('old', 1)
    log.stamp('soon', 2)
    log.stamp('mid', 3)
    expect(recentItems(log, agents, NOW).map((i) => [i.id, i.ageS])).toEqual([['mid', 90], ['soon', 0], ['old', 86400]])
  })
})

describe('recentsKey', () => {
  it('recentsKey ignores ageS', () => {
    const item: RecentItem = { id: 'a', name: 'A', engine: 'claude', host: 'iterm', state: 'working', ageS: 1 }
    expect(recentsKey([item])).toBe(recentsKey([{ ...item, ageS: 500 }]))
    expect(recentsKey([item])).not.toBe(recentsKey([{ ...item, state: 'done' }]))
  })
})

describe('the recents frame', () => {
  it('RECENTS_MAX items with 47-byte ids, 39-byte names, 11-byte engines and 15-byte hosts: the frame is at most 2,048 B and at most 480 tokens', () => {
    const items: RecentItem[] = Array.from({ length: RECENTS_MAX }, (_, i) => ({
      id: String(i).padStart(47, 'x'), name: 'n'.repeat(39), engine: 'e'.repeat(11), host: 'h'.repeat(15),
      state: 'working', ageS: 86400,
    }))
    const frame = { t: 'recents', items }
    expect(Buffer.byteLength(JSON.stringify(frame), 'utf8')).toBeLessThanOrEqual(2048)
    expect(jsonTokens(frame)).toBeLessThanOrEqual(480)
  })
})
