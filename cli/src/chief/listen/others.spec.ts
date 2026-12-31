import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { keepOthers, type OtherComputer } from '../shared/othersFile.js'
import { Kept } from './kept.js'
import { openOthers } from './others.js'

let folder: string, kept: Kept
const at = '2026-12-31T01:00:00.000Z'
const peer: OtherComputer = {
  id: 'laptop', name: 'Laptop', isOn: true, isHeard: true, isOld: false,
  rows: [{ id: 'docs', name: 'Docs', engine: 'Codex', folder: 'Shelf', state: 'working', at }],
  accounts: [{ name: 'Work', engine: 'Codex', limits: [] }],
}
const person = { at, from: 'person' as const, text: 'Check the shelf.' }
const answer = { at, from: 'agent' as const, text: 'All done.' }
const open = (tookBack = vi.fn(), moved = vi.fn()) => openOthers({ folder, log: vi.fn(), tookBack, moved })
const save = (computers: OtherComputer[]) => keepOthers(folder, computers)

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'chief-peers-'))
  kept = new Kept(folder)
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

it('opens committed rows with the source numbers, without announcing the past again', () => {
  kept.take(peer.id, 'docs', [{ ...person, n: 8 }, { ...answer, n: 11 }])
  save([peer])
  const others = open(), seen = vi.fn()
  others.follow(seen)
  expect(others.machines()).toEqual([{ id: peer.id, name: peer.name, reachable: true }])
  expect(others.accounts()).toEqual([{ machine: peer.name, accounts: peer.accounts }])
  expect(others.agents()).toEqual([{ ...peer.rows[0], machine: peer.id, machineName: peer.name, last: 11, answered: 8, person: 8, personAt: at }])
  others.line({ words: peer.id })
  expect(seen).not.toHaveBeenCalled()
  others.close()
})

it('delivers just the new words once, then a question and its closing without any new words', () => {
  save([peer])
  const others = open(), seen = vi.fn()
  others.follow(seen)
  const messages = [{ ...person, n: 5 }, { ...answer, n: 9 }]
  kept.take(peer.id, 'docs', messages)
  const asking = { ...peer.rows[0]!, state: 'asking' as const, question: { id: 'q1', text: 'Ready?', options: ['Yes', 'No'] } }
  save([{ ...peer, rows: [asking] }])
  others.line({ words: peer.id })
  others.line({ words: peer.id })
  expect(seen).toHaveBeenCalledTimes(2)
  expect(seen).toHaveBeenNthCalledWith(1, expect.objectContaining({ messages, ended: false }))
  expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ agent: expect.objectContaining(asking), messages: [], ended: true }))
  save([peer])
  others.line({ words: peer.id })
  expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ agent: expect.objectContaining({ state: 'working' }), messages: [], ended: false }))
  expect(others.agents()[0]?.question).toBeUndefined()
  others.close()
})

it('reads only the agent named by a page, even with 50 live rows, and none for a status change', () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ ...peer.rows[0]!, id: 'agent-' + i }))
  for (const row of rows) kept.take(peer.id, row.id, [{ ...person, n: 1 }])
  save([{ ...peer, rows }])
  const others = open(), seen = vi.fn()
  others.follow(seen)
  const scans = vi.spyOn(Kept.prototype, 'newest'), reads = vi.spyOn(Kept.prototype, 'read')
  try {
    kept.take(peer.id, 'agent-7', [{ ...answer, n: 2 }])
    others.line({ words: peer.id, agents: ['agent-7'] })
    others.line({ words: peer.id, agents: [] })
    expect(scans).not.toHaveBeenCalled()
    expect(reads.mock.calls.map(([, id]) => id)).toEqual(['agent-7'])
    expect(seen.mock.calls.flatMap(([change]) => change.messages)).toEqual([{ ...answer, n: 2 }])
    others.line({ words: peer.id, agents: ['agent-7'] })
    kept.take(peer.id, 'agent-8', [{ ...answer, n: 3 }])
    others.line({ words: peer.id })
    expect(seen.mock.calls.flatMap(([change]) => change.messages.map((message: { n: number }) => message.n))).toEqual([2, 3])
  } finally {
    scans.mockRestore()
    reads.mockRestore()
    others.close()
  }
})

it('recounts a correction, tells which number was taken back and drops a deleted or unlinked agent', () => {
  kept.take(peer.id, 'docs', [{ ...person, n: 7 }])
  save([peer])
  const tookBack = vi.fn(), others = open(tookBack), seen = vi.fn()
  others.follow(seen)
  kept.take(peer.id, 'docs', [{ ...person, from: 'other', program: true, n: 12, b: [7] }])
  others.line({ words: peer.id, agents: ['docs'], tookBack: [7] })
  expect(tookBack).toHaveBeenCalledWith(at)
  expect(seen).toHaveBeenCalledWith(expect.objectContaining({ agent: expect.objectContaining({ person: 0, answered: 0, personAt: '' }) }))
  save([])
  others.line({ words: peer.id })
  expect(others.agents()).toEqual([])
  expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ agent: expect.objectContaining({ state: 'gone' }), messages: [] }))
  others.close()
})

it('does not replay words already on disk when the first rows arrive just after the stream opens', () => {
  kept.take(peer.id, 'docs', [{ ...person, n: 5 }, { ...answer, n: 9 }])
  save([{ ...peer, rows: [] }])
  const others = open(), seen = vi.fn()
  others.follow(seen)
  kept.take(peer.id, 'docs', [{ ...person, n: 12 }])
  others.line({ words: peer.id, agents: ['docs'] })
  save([peer])
  others.line({ words: peer.id, agents: [] })
  expect(seen.mock.calls.flatMap(([change]) => change.messages)).toEqual([{ ...person, n: 12 }])
  others.close()
})

it('does not announce a turn again when the remote reader stops and restores its rows', () => {
  kept.take(peer.id, 'docs', [{ ...person, n: 5 }, { ...answer, n: 9 }])
  save([peer])
  const others = open(), seen = vi.fn()
  others.follow(seen)
  const refresh = (rows: OtherComputer['rows']) => {
    save([{ ...peer, rows }])
    others.line({ words: peer.id })
  }
  refresh([])
  refresh(peer.rows)
  expect(seen.mock.calls.flatMap(([change]) => change.messages)).toEqual([])
  expect(others.agents()[0]?.last).toBe(9)
  refresh([])
  kept.take(peer.id, 'docs', [{ ...person, n: 10 }, { ...answer, n: 12 }])
  refresh(peer.rows)
  expect(seen.mock.calls.flatMap(([change]) => change.messages.map((message: { n: number }) => message.n))).toEqual([10, 12])
  others.close()
})

it('tells of a changed roster without inventing an agent message', () => {
  const moved = vi.fn(), others = open(vi.fn(), moved)
  keepOthers(folder, [{ ...peer, rows: [{ ...peer.rows[0]!, background: { count: 3 } }] }], 'Desk')
  others.line({ words: peer.id })
  expect(others.name()).toBe('Desk')
  expect(others.runs('docs')).toBe(3)
  expect(others.runs('unknown')).toBeNull()
  save([{ ...peer, isOn: false }])
  others.line({ words: peer.id })
  expect(others.runs('docs')).toBeNull()
  expect(moved).toHaveBeenCalledTimes(2)
  others.close()
})

it('does not expose stale rows for an old computer or use a malformed machine name as a path', () => {
  save([{ ...peer, isOld: true }])
  const others = open()
  expect(others.agents()).toEqual([])
  expect(others.machines()[0]).toMatchObject({ isOld: true, reachable: false })
  writeFileSync(join(folder, 'others.json'), JSON.stringify({ computers: [{ ...peer, id: '../other' }] }))
  others.line({ words: peer.id })
  expect(others.machines()).toEqual([])
  others.close()
})
