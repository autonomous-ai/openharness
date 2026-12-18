import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Ledger, ledgerPath } from '../agentClient/ledger.js'
import { joinedPath, latestByChild, readJoined, startedByOneOf } from './startedChildren.js'

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'started-children-')) })
afterEach(() => {
  vi.restoreAllMocks()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

/** [by] on [byMachine] started [child] on [machineId] at [at]. */
const started = (at: number, by: string, child: string, machineId = 'm-a', byMachine = 'm-a') =>
  new Ledger(ledgerPath(dir)).append({ at, depth: 1, by: { machineId: byMachine, agentId: by, name: by, engine: 'claude' },
    child: { machineId, agentId: child, name: child } })
const latest = () => latestByChild(new Ledger(ledgerPath(dir)))
const parents = new Set(['lead', 'other-lead'])

describe('the harnesses a parent started here (#5704)', () => {
  it('a harness its row names, or whose latest line names, one of the parents here', () => {
    started(1, 'someone', 'by-tab')
    started(2, 'lead', 'by-tab')
    const lines = latest()
    expect(startedByOneOf({ agentId: 'by-row', startedBy: 'agent', parentAgentId: 'other-lead' }, parents, lines)).toBe(true)
    expect(startedByOneOf({ agentId: 'by-tab', startedBy: 'agent' }, parents, lines)).toBe(true)
  })

  it('never one the person started, one whose latest line names another starter, or a starter on another computer', () => {
    started(1, 'lead', 'moved-on')
    started(2, 'someone', 'moved-on')
    started(3, 'lead', 'from-away', 'm-a', 'm-b')
    started(4, 'lead', 'persons')
    const lines = latest()
    expect(startedByOneOf({ agentId: 'persons' }, parents, lines)).toBe(false)
    expect(startedByOneOf({ agentId: 'by-row', startedBy: 'agent', parentAgentId: 'someone' }, parents, lines)).toBe(false)
    expect(startedByOneOf({ agentId: 'moved-on', startedBy: 'agent' }, parents, lines)).toBe(false)
    expect(startedByOneOf({ agentId: 'from-away', startedBy: 'agent' }, parents, lines)).toBe(false)
    expect(startedByOneOf({ agentId: 'no-line', startedBy: 'agent' }, parents, lines)).toBe(false)
  })

  it('reads the joined harnesses: none when absent, null when unreadable', () => {
    const file = joinedPath(dir)
    expect(readJoined(file)).toEqual(new Map())
    writeFileSync(file, JSON.stringify({ version: 1, joined: { kid: 5, bad: 'x' } }))
    expect(readJoined(file)).toEqual(new Map([['kid', 5]]))
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    chmodSync(file, 0o000)
    try { expect(readJoined(file)).toBeNull() } finally { chmodSync(file, 0o600) }
  })
})
