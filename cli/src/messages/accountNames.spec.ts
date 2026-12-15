import { describe, expect, it } from 'vitest'
import { SHOWN_LONG_MAX } from '../lib/knownLine.js'
import { ambiguousRecipient, ambiguousText, matchNamed, nameAll, type NameEntry } from './accountNames.js'
import type { Member } from './directory.js'
import { parseMessage } from './model.js'

const member = (agentId: string, machineId = 'm1'): Member => ({ machineId, agentId })
const entry = (name: string, agentId: string, account?: string): NameEntry => ({ member: member(agentId), name, ...(account ? { account } : {}) })
/** A message from `name`, as the receiving computer and the sender's own store read it back (model.ts `parseMessage`). */
const sent = (name: string): unknown => ({ id: 'm0000001', tabId: 't1', at: 1, text: 'hi',
  from: { machineId: 'm1', agentId: 'a1', name, engine: 'claude', machine: 'mac' }, to: [{ machineId: 'm2', agentId: 'a2', name }] })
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

  it("names another account's harness by its account whatever its label, never as one of the account's own", () => {
    // Another account's label left nothing (an email of control characters alone): still another account's.
    const theirs = { member: member('9f3c1234', 'mB'), name: 'api', account: '' }
    expect(named([entry('api', '9f3c1234'), theirs])).toEqual(['api-9f3c', '?/api-9f3c'])
  })

  it("never lengthens an own harness's name for another account's, which carries more of its id instead", () => {
    // An own harness titled as another account's would be named, and that account's harness with the same id.
    const own = entry('bob/api', '9f3c1234')
    const copied = { member: member('9f3c1234', 'mB'), name: 'api', account: 'bob' }
    const near = { member: member('9f3c5678', 'mC'), name: 'api', account: 'bob' }
    expect(named([own, copied, near])).toEqual(['bob/api-9f3c', 'bob/api-9f3c1234', 'bob/api-9f3c5'])
  })

  it("never gives another account's harness a name one of the account's own has", () => {
    // An own harness titled as another account's would be named, and that account's harness whose whole id is the start
    // of the own one's: no more of its id tells the two apart.
    const theirs = (agentId: string): NameEntry => ({ member: member(agentId, 'mB'), name: 'api', account: 'bob' })
    expect(named([entry('bob/api', '9f3c1234'), theirs('9f3c')])).toEqual(['bob/api-9f3c', 'bob/api-9f3c~'])
    // Nor the name of an own harness whose title is shaped as its name.
    expect(named([entry('bob/api-9f3c', 'zzzz1234'), theirs('9f3c-zzzz'), theirs('9f3c-zzzy')]))
      .toEqual(['bob/api-9f3c-zzzz', 'bob/api-9f3c-zzzz~', 'bob/api-9f3c-zzzy'])
  })

  it('names a harness its computer has not told harness-<id4>', () => {
    expect(named([entry('', '1a2b3c4d')])).toEqual(['harness-1a2b'])
  })

  it('cuts a long title so the whole name fits the 200 characters a message keeps, never its id', () => {
    const uuid = '1a2b3c4d-0000-4000-8000-000000000001'
    const [one] = named([entry('t'.repeat(200), uuid)])
    expect(one).toBe(`${'t'.repeat(200 - 1 - uuid.length)}-1a2b`)
    expect(parseMessage(sent(one))).not.toBeNull()
  })

  it('keeps two long titles that differ only past the cut apart by their ids, each within 200 characters', () => {
    const a = '1a2b3c4d-0000-4000-8000-00000000000a', b = '1a2b3c4d-0000-4000-8000-00000000000b'
    const names = named([entry(`${'t'.repeat(199)}x`, a), entry(`${'t'.repeat(199)}y`, b)])
    expect(names).toEqual([`${'t'.repeat(200 - 1 - a.length)}-${a}`, `${'t'.repeat(200 - 1 - b.length)}-${b}`])
    for (const name of names) expect(parseMessage(sent(name))).not.toBeNull()
  })

  it("cuts another account's long name the same way, its id whole", () => {
    const uuid = 'b0b0aaaa-0000-4000-8000-000000000001'
    const [one] = named([entry('w'.repeat(200), uuid, 'bob')])
    expect(one).toBe(`bob/${'w'.repeat(200 - 1 - uuid.length - 4)}-b0b0`)
  })

  it("keeps another account's label whatever the lengths of its name and id: only the name is cut", () => {
    // A roster's ids may be 160 characters, and an address's local part long: room kept for the whole id left none for
    // the `<label>/`, and another account's harness read as one of the account's own.
    const [one] = named([{ member: member('b'.repeat(160), 'mB'), name: 'api', account: 'l'.repeat(80) }])
    expect(one).toBe(`${'l'.repeat(64)}/api-bbbb`)
    expect(parseMessage(sent(one))).not.toBeNull()
  })

  it('carries at most a UUID\'s length of its id, so a name always fits the 200 characters a message keeps', () => {
    // Ids alike past that only another account's roster can make: the two read as one name, which is refused as ambiguous.
    const theirs = (id: string): NameEntry => ({ member: member(id, 'mB'), name: 'w'.repeat(200), account: 'bob' })
    const names = named([theirs(`${'b'.repeat(100)}1`), theirs(`${'b'.repeat(100)}2`)])
    expect(names).toEqual(Array(2).fill(`bob/${'w'.repeat(200 - 1 - 36 - 4)}-${'b'.repeat(36)}`))
    for (const name of names) expect(parseMessage(sent(name))).not.toBeNull()
  })

  it('never cuts a character in two', () => {
    const uuid = '1a2b3c4d-0000-4000-8000-000000000001'
    const [one] = named([entry(`${'t'.repeat(200 - 1 - uuid.length - 1)}😀`, uuid)])
    expect(one).toBe(`${'t'.repeat(200 - 1 - uuid.length - 1)}-1a2b`)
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

  it('a bare name that is also the start of another harness\'s name into its id, or of an own id, is each of them', () => {
    const bobs = (name: string, agentId: string) => ({ member: { ...member(agentId, 'mB'), accountId: 'u-bob' }, name: `bob/${name}-${agentId.slice(0, 4)}`, bare: name, account: 'Bob' })
    // Two own `api` whose ids share 9f3c, named past it, and a harness titled as the one before them was named.
    const extended = [{ member: member('9f3c1111'), name: 'api-9f3c1', bare: 'api' }, { member: member('9f3c2222'), name: 'api-9f3c2', bare: 'api' }]
    expect(found('api-9f3c', [...extended, bobs('api-9f3c', 'b0b0aaaa')])).toEqual(['api-9f3c1', 'api-9f3c2'])
    expect(found('api-9f3c', [...extended, { member: member('c0de0000'), name: 'api-9f3c-c0de', bare: 'api-9f3c' }])).toEqual(['api-9f3c-c0de', 'api-9f3c1', 'api-9f3c2'])
    // Another account's harness titled as the start of an own harness's id.
    expect(found('9f3c00', [...mates, bobs('9f3c00', 'b0b0bbbb')])).toEqual(['bob/9f3c00-b0b0', 'api-9f3c'])
    // The start of another name short of its id is no such name: `web` is still the one `web`, `api` the one `api`.
    expect(found('web', [...mates, { member: member('3c4d0000'), name: 'webapp-3c4d', bare: 'webapp' }])).toEqual(['web-77aa'])
    expect(found('db', [...mates, { member: member('3c4d0000'), name: 'dbadmin-3c4d', bare: 'dbadmin' }])).toEqual(['bob/db-b0b0'])
  })

  it('a name shaped <x>-<id> is each own harness whose id that starts, beside whatever else it matches: never another\'s by mistake', () => {
    const bobs = (name: string, agentId: string) => ({ member: { ...member(agentId, 'mB'), accountId: 'u-bob' }, name: `bob/${name}-${agentId.slice(0, 4)}`, bare: name, account: 'Bob' })
    // An own harness no one named, whose id starts 1a2b, and Bob's titled as it would be named had it a title.
    const unnamed = { member: member('1a2b3c4d'), name: 'harness-1a2b', bare: 'harness' }
    expect(found('api-1a2b', [unnamed, bobs('api-1a2b', 'b0b0aaaa')])).toEqual(['harness-1a2b'])
    // An own harness titled so is one it could be too.
    const titled = { member: member('c0de0000'), name: 'api-1a2b-c0de', bare: 'api-1a2b' }
    expect(found('api-1a2b', [unnamed, titled])).toEqual(['api-1a2b-c0de', 'harness-1a2b'])
    // Shaped so, it never takes another account's harness by its title, whole or begun: only by its full name.
    expect(found('api-1a2b', [mates[2]!, bobs('api-1a2b-x', 'b0b0aaaa')])).toEqual([])
    expect(found('bob/api-1a2b-x-b0b0', [mates[2]!, bobs('api-1a2b-x', 'b0b0aaaa')])).toEqual(['bob/api-1a2b-x-b0b0'])
  })

  it('a bare name only another account\'s harness has is also each own harness whose computer has not told its name', () => {
    // On a computer of the account that has not answered yet: it may be called `db` too.
    const quiet = { member: member('c0de0000', 'm2'), name: 'harness-c0de', bare: 'harness', unheard: true }
    expect(found('db', [...mates, quiet])).toEqual(['bob/db-b0b0', 'harness-c0de'])
    expect(found('d', [...mates, quiet])).toEqual(['bob/db-b0b0', 'harness-c0de'])
    // By its full name, or the start of it, it is Bob's alone; an own harness's bare name is that one, as before.
    expect(found('bob/db-b0b0', [...mates, quiet])).toEqual(['bob/db-b0b0'])
    expect(found('bob/d', [...mates, quiet])).toEqual(['bob/db-b0b0'])
    expect(found('web', [...mates, quiet])).toEqual(['web-77aa'])
  })

  it('never takes another account\'s harness by the start of its id', () => {
    expect(found('b0b0aa')).toEqual([])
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

describe('ambiguousRecipient', () => {
  const names = (...list: string[]): Array<{ name: string }> => list.map((name) => ({ name }))
  const told = (wanted: string, found: Array<{ name: string }>): string => ambiguousRecipient(wanted, found).message

  it('names two', () => {
    expect(told('api', names('api-1a2b', 'api-9f3c'))).toBe('"api" could be api-1a2b or api-9f3c.')
  })

  it('names three', () => {
    expect(told('a', names('a-1', 'a-2', 'a-3'))).toBe('"a" could be a-1, a-2 or a-3.')
  })

  it('an ambiguous name is told with its candidates, each part cleaned (#5378)', () => {
    expect(ambiguousRecipient('a\u202epi', names('api-1a2b', 'api-9f3c'))).toMatchObject({
      code: 'AMBIGUOUS_RECIPIENT', kind: 'ambiguous_recipient', message: '"api" could be api-1a2b or api-9f3c.' })
    expect(told('\x1ba', names('a-1', 'a-2'))).toBe('"a" could be a-1 or a-2.')
    // A candidate's name is another computer's word: it reaches the line without its bidi override.
    expect(told('a', names('a-1\u202eexe.txt', 'a-2'))).toBe('"a" could be a-1exe.txt or a-2.')
  })

  it('names at most ten, then how many more (#5378)', () => {
    const eleven = names(...Array.from({ length: 11 }, (_, i) => `a-${i + 1}`))
    expect(told('a', eleven)).toBe('"a" could be a-1, a-2, a-3, a-4, a-5, a-6, a-7, a-8, a-9, a-10 …and 1 more.')
    expect(told('a', names(...Array.from({ length: 10 }, (_, i) => `a-${i + 1}`))))
      .toBe('"a" could be a-1, a-2, a-3, a-4, a-5, a-6, a-7, a-8, a-9 or a-10.')
  })

  it('a candidate over 80 characters is cut to 80, so the list keeps its tail (#5378)', () => {
    expect(told('x', names('x'.repeat(81), 'x-2'))).toBe(`"x" could be ${'x'.repeat(79)}… or x-2.`)
    // Ten names at the most a name holds, and many more: the list is never cut at SHOWN_LONG_MAX, so its count stays.
    const many = names(...Array.from({ length: 1000 }, () => 'y'.repeat(200)))
    const list = told('y', many).slice('"y" could be '.length, -1)
    expect([...list].length).toBeLessThan(SHOWN_LONG_MAX)
    expect(list).toBe(`${Array(10).fill(`${'y'.repeat(79)}…`).join(', ')} …and 990 more`)
  })
})

describe('ambiguousText', () => {
  it('says what ambiguousRecipient says, until #5378 moves its last callers', () => {
    const found = [{ name: 'api-1a2b' }, { name: 'api-9f3c' }]
    expect(ambiguousText('api', found)).toBe(ambiguousRecipient('api', found).message)
  })
})
