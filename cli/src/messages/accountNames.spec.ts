import { describe, expect, it } from 'vitest'
import { ambiguousText, matchNamed, nameAll, type NameEntry } from './accountNames.js'
import type { Member } from './directory.js'

const member = (agentId: string, machineId = 'm1'): Member => ({ machineId, agentId })
const entry = (name: string, agentId: string, account?: string): NameEntry => ({ member: member(agentId), name, ...(account ? { account } : {}) })
const named = (entries: NameEntry[]): string[] => {
  const names = nameAll(entries)
  return entries.map((e) => names.get(`${e.member.machineId}/${e.member.agentId}`)!)
}

describe('nameAll', () => {
  it('names each harness <name>-<first 4 of its id>', () => {
    expect(named([entry('api', '1a2b3c4d'), entry('web', '9f3c0000')])).toEqual(['api-1a2b', 'web-9f3c'])
  })

  it('extends both ids until they differ', () => {
    expect(named([entry('api', '1a2b3c4d'), entry('API', '1a2b9f00'), entry('api', '77aa0000')])).toEqual(['api-1a2b3', 'API-1a2b9', 'api-77aa'])
    expect(named([entry('api', '1a2b3c4d'), entry('api', '1a2b3c99')])).toEqual(['api-1a2b3c4', 'api-1a2b3c9'])
  })

  it('names the same agent id on two computers by its computer, each once', () => {
    const a = { member: member('1a2b3c4d', 'm1'), name: 'api' }
    const b = { member: member('1a2b3c4d', 'm2'), name: 'web' }
    const names = nameAll([a, b])
    expect([names.get('m1/1a2b3c4d'), names.get('m2/1a2b3c4d')]).toEqual(['api-1a2b', 'web-1a2b'])
  })

  it("names another account's harness <account>/<name>-<id4>", () => {
    expect(named([entry('web', 'b0b0aaaa', 'bob'), entry('web', 'b0b0cccc')])).toEqual(['bob/web-b0b0', 'web-b0b0'])
  })

  it('names a harness its computer has not told harness-<id4>', () => {
    expect(named([entry('', '1a2b3c4d')])).toEqual(['harness-1a2b'])
  })

  it('takes out what could redraw a terminal', () => {
    expect(named([entry('\x1b[2Japi', '\x1b[2J1a2b3c4d')])).toEqual(['api-1a2b'])
    expect(named([entry('‮​', '1a2b3c4d')])).toEqual(['harness-1a2b'])
  })
})

describe('matchNamed', () => {
  const mates = [
    { member: member('1a2b3c4d'), name: 'api-1a2b', bare: 'api' },
    { member: member('9f3c0011'), name: 'api-9f3c', bare: 'api' },
    { member: member('77aa0000'), name: 'web-77aa', bare: 'web' },
    { member: { ...member('b0b0aaaa', 'mB'), accountId: 'u-bob' }, name: 'bob/db-b0b0', bare: 'db', account: 'Bob' },
  ]
  const found = (wanted: string, list = mates): string[] => matchNamed(wanted, list).map((m) => m.name)

  it('takes the full name first, in any case', () => {
    expect(found('API-1A2B')).toEqual(['api-1a2b'])
  })

  it('takes a bare name only one harness has', () => {
    expect(found('web')).toEqual(['web-77aa'])
  })

  it('a bare name two harnesses have is both', () => {
    expect(found('api')).toEqual(['api-1a2b', 'api-9f3c'])
  })

  it('a bare name one of the account\'s own harnesses has is that one, whatever another account\'s harness is called', () => {
    const bobs = (name: string, agentId: string) => ({ member: { ...member(agentId, 'mB'), accountId: 'u-bob' }, name: `bob/${name}-${agentId.slice(0, 4)}`, bare: name, account: 'Bob' })
    expect(found('web', [...mates, bobs('web', 'b0b0cccc')])).toEqual(['web-77aa'])
    // No own harness has it: another account's, only while one has it.
    expect(found('db', [...mates, bobs('ops', 'b0b0dddd')])).toEqual(['bob/db-b0b0'])
    expect(found('ops', [...mates, bobs('ops', 'b0b0dddd'), bobs('ops', 'b0b0eeee')])).toEqual(['bob/ops-b0b0', 'bob/ops-b0b0'])
    // Two own harnesses have it: all who could be meant, Bob's included.
    expect(found('api', [...mates, bobs('api', 'b0b0ffff')])).toEqual(['api-1a2b', 'api-9f3c', 'bob/api-b0b0'])
  })

  it('takes the start of a name', () => {
    expect(found('api-9')).toEqual(['api-9f3c'])
    expect(found('bob/d')).toEqual(['bob/db-b0b0'])
  })

  it('takes an id prefix of 6 or more, never shorter', () => {
    expect(found('9f3c00')).toEqual(['api-9f3c'])
    expect(found('9f3c0')).toEqual([])
  })

  it('takes a name the engine cut short, written out in full', () => {
    const codex = [...mates, { member: member('c0de0000'), name: 'claude-code-2026-10-1...-c0de', bare: 'claude-code-2026-10-1...' }]
    expect(found('claude-code-2026-10-12', codex)).toEqual(['claude-code-2026-10-1...-c0de'])
  })
})

describe('ambiguousText', () => {
  const names = (...list: string[]): Array<{ name: string }> => list.map((name) => ({ name }))

  it('names two', () => {
    expect(ambiguousText('api', names('api-1a2b', 'api-9f3c'))).toBe('"api" could be api-1a2b or api-9f3c.')
  })

  it('names three', () => {
    expect(ambiguousText('a', names('a-1', 'a-2', 'a-3'))).toBe('"a" could be a-1, a-2 or a-3.')
  })

  it('names at most six, then how many more', () => {
    expect(ambiguousText('a', names('a-1', 'a-2', 'a-3', 'a-4', 'a-5', 'a-6', 'a-7', 'a-8'))).toBe('"a" could be a-1, a-2, a-3, a-4, a-5, a-6 or 2 more.')
  })

  it('shows what was asked without what could redraw a terminal', () => {
    expect(ambiguousText('\x1ba', names('a-1', 'a-2'))).toBe('"a" could be a-1 or a-2.')
  })
})
