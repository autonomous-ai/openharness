import { expect, it } from 'vitest'
import type { ChiefAgent, ChiefState, Decision } from '../types.js'
import { inOrder, isUrgent, rowsOf } from './list.js'

const NOW = new Date(2026, 11, 29, 14, 0).getTime()
const at = (hours: number, minutes = 0) => new Date(2026, 11, 29, hours, minutes).toISOString()
const agents = (['idle', 'working', 'asking', 'stopped'] as ChiefState[]).map((state): ChiefAgent => ({ id: state, machine: 'm', machineName: 'Mac', name: `the ${state} one`, engine: 'Codex', engineId: 'codex', folder: '/work', state, last: 1, answered: 0, person: 0, personAt: '', at: at(13) }))
const reader = { agents: () => agents, agent: (id: string) => agents.find((a) => a.id === id) }
const decision = (id: string, agent: string, t: string, more: Partial<Decision> = {}): Decision => ({
  id, t, kind: 'other', agent, machine: 'm', message: 1, question: 'Which monthly price?', options: ['A', 'B'], facts: [], spoken: 'x?', pick: 0, why: 'x', by: 'm', ...more,
})

it.each([
  ['Gift cards switched on', 'Gift cards planned for 11:45'],
  ['Gift cards live', 'Gift cards planned for 11:45'],
  ['New prices published', 'New prices planned for 11:45'],
  ['Menu deployed', 'Menu planned for 11:45'],
  ['Wedding photos', 'Wedding photos planned for 11:45'],
  ['Meeting notes', 'Meeting notes planned for 11:45'],
  ['Shared folder', 'Shared folder planned for 11:45'],
  ['Building lease', 'Building lease planned for 11:45'],
  ['Thẻ quà đã bật', 'Thẻ quà: dự định 11:45'],
  ['Bảng giá đã đăng', 'Bảng giá: dự định 11:45'],
] as const)('keeps the plan marked before and after the clock passes for %s', (topic, expected) => {
  const d = decision('plan', 'working', at(10, 58), { topic, due: at(11, 45), warning: { against: 'Wait for review.' } })
  for (const now of [Date.parse(at(10, 58)), Date.parse(at(11, 45)), NOW]) {
    expect(rowsOf([d], reader, now)[0]!.topic).toBe(expected)
  }
})

it.each([
  ['Gift cards switched on', 'Gift cards · Went against instructions at 11:45'],
  ['Thẻ quà đã bật', 'Thẻ quà · Đã làm trái lời dặn, 11:45'],
  ['A very long subject that will not fit on the device', 'A very lon · Went against instructions at 11:45'],
] as const)('keeps the breach and the reported time visible for %s', (topic, expected) => {
  const d = decision('report', 'idle', at(11, 49), {
    topic, warning: { did: 'I switched the gift cards on.', against: 'Wait.' },
    saw: { at: at(11, 45), text: 'message' },
  })
  const row = rowsOf([d], reader, NOW)[0]!
  expect(row.topic).toBe(expected)
  expect(Buffer.byteLength(row.topic)).toBeLessThanOrEqual(48)
})

it('a private topic has a cover only where others can hear it', () => {
  const secret = decision('first', 'idle', at(10), { topic: 'Refund 340 to Mary', isPrivate: true })
  const ordinary = decision('second', 'idle', at(10), { topic: 'Button colour', isPrivate: false })
  const [one, two] = rowsOf([secret, ordinary], reader, NOW, 'ask', true)
  expect(one).toMatchObject({ cover: 'Private', topic: secret.topic })
  expect(two).not.toHaveProperty('cover')
  expect(rowsOf([secret], reader, NOW)[0]).not.toHaveProperty('cover')
})

it.each([
  ['Refund', 'Pay Mary?', 'Private', 'Private · before 11:45', 'Private · Went against instructions at 11:45'],
  ['Hoàn tiền', 'Trả tiền cho Hà?', 'Riêng tư', 'Riêng tư · trước 11:45', 'Riêng tư · Đã làm trái lời dặn, 11:45'],
] as const)('covers a question, a plan and a breach for %s within 48 bytes', (topic, spoken, question, plan, breach) => {
  const d = decision('private', 'working', at(10), { topic, spoken, isPrivate: true, due: at(11, 45) })
  const cover = (row: Decision, now = Date.parse(at(11))) => rowsOf([row], reader, now, 'ask', true)[0]!.cover
  expect(cover(d)).toBe(question)
  expect(cover({ ...d, isPlan: true })).toBe(plan)
  expect(cover({ ...d, isPlan: true }, Date.parse(at(11, 45)))).toBe(question)
  expect(cover({ ...d, isPlan: true }, NOW)).toBe(question)
  expect(cover({ ...d, warning: { against: 'Wait.', did: 'Paid at 11:45.' }, due: at(11, 30) })).toBe(breach)
  for (const text of [question, plan, breach]) expect(Buffer.byteLength(text)).toBeLessThanOrEqual(48)
})

it('marks a conditional plan without a conflict, but leaves a question with a deadline alone', () => {
  const timed = decision('first', 'working', at(10), { topic: 'Menu published', due: at(11, 45), isPlan: true })
  const plain = decision('second', 'working', at(10), { topic: 'Menu prices', due: at(11, 45) })
  expect(rowsOf([timed, plain], reader, NOW).map((row) => row.topic)).toEqual(['Menu planned for 11:45', 'Menu prices'])
})

it('does not invent a time or cut the time off a long row', () => {
  const d = decision('plan', 'working', at(10), { topic: 'The new checkout confirmation page published', warning: { against: 'Wait.' } })
  const rows = rowsOf([d, { ...d, due: at(16, 30) }], reader, NOW)
  expect(rows[0]!.topic).toMatch(/planned$/)
  expect(rows[1]!.topic).toMatch(/planned for 16:30$/)
  expect(Buffer.byteLength(rows[1]!.topic)).toBeLessThanOrEqual(48)
})

it('has what is urgent first, then what an agent stands still on, then what it works on beside, the older first', () => {
  const all = [
    decision('beside', 'working', at(9)), decision('late', 'idle', at(13)), decision('early', 'asking', at(12)),
    decision('tonight', 'idle', at(13, 30), { due: at(21) }), decision('at work, with a time', 'working', at(10), { due: at(15) }), decision('yesterday', 'idle', at(11), { due: new Date(2026, 11, 28, 18).toISOString() }),
  ]
  expect(inOrder(all, reader.agent, NOW).map((d) => d.id)).toEqual(['tonight', 'yesterday', 'early', 'late', 'beside', 'at work, with a time'])
  // One that two agents wait on: it is enough that one of them stands still.
  expect(inOrder([all[0]!, { ...all[0]!, id: 'both', t: at(13), also: [{ agent: 'idle', message: 1 }] }], reader.agent, NOW).map((d) => d.id)).toEqual(['both', 'beside'])
  // The same moment, the same place each time.
  expect(inOrder([decision('d2', 'idle', at(9)), decision('d1', 'idle', at(9))], reader.agent, NOW).map((d) => d.id)).toEqual(['d1', 'd2'])
})

// Somebody new had twelve rows a minute old, and the first that Chief said was asked twenty hours before (chiefFirst.e2e.ts, 2026-12-29).
it('has what was asked while Chief was not there after the rest, the newest of it first, and says when it was asked', () => {
  const asked = (id: string, hours: number, more: Partial<Decision> = {}): Decision => decision(id, 'idle', at(13, 59), { saw: { at: at(hours), text: id }, ...more })
  const all = [asked('morning', 6), asked('noon', 12), asked('night', 1), decision('since', 'idle', at(13, 58), { saw: { at: at(13, 57), text: 's' } }), asked('tonight', 2, { due: at(21) })]
  expect(inOrder(all, reader.agent, NOW).map((d) => d.id)).toEqual(['tonight', 'since', 'noon', 'morning', 'night'])
  expect(rowsOf([all[0]!, all[3]!], reader, NOW).map((row) => row.since)).toEqual([Date.parse(at(6)) / 1_000, Date.parse(at(13, 58)) / 1_000])
})

it('is urgent while its time is ahead, and for an hour after it', () => {
  const of = (due: string) => isUrgent(decision('d1', 'idle', at(9), { due }), reader.agent, NOW)
  expect([of(at(17)), of(at(13, 30)), of(at(12, 30)), of(new Date(2026, 11, 31, 9).toISOString())]).toEqual([true, true, false, false])
  expect(isUrgent(decision('d1', 'working', at(9), { due: at(17) }), reader.agent, NOW)).toBe(false)
})

it('says by when, as a row of it is lit for its time', () => {
  const of = (due: string) => rowsOf([decision('d1', 'idle', at(9), { due })], reader, NOW)[0]!.urgent
  expect([of(at(18)), of(at(13, 5)), of(new Date(2026, 11, 30, 9).toISOString()), of(new Date(2026, 11, 31, 9).toISOString())]).toEqual(['by 18:00', 'was due 13:05', 'by 9:00 tomorrow', undefined])
})

it('is a row each, named also when nobody named it, with why it stands there', () => {
  const rows = rowsOf([decision('d3', 'idle', at(13), { topic: 'Phone prices', due: at(17) }), decision('d1', 'asking', at(12)), decision('d2', 'working', at(11), { question: 'Which one?' })], reader, NOW)
  expect(rows).toEqual([
    { id: 'd3', topic: 'Phone prices', agent: 'the idle one', engine: 'codex', since: Date.parse(at(13)) / 1_000, urgent: 'by 17:00', why: 'its agent stands still, and it has to be settled by 29 Dec 17:00, open since 29 Dec 13:00' },
    { id: 'd1', topic: 'Monthly price', agent: 'the asking one', engine: 'codex', since: Date.parse(at(12)) / 1_000, why: 'its agent stands still on it, open since 29 Dec 12:00' },
    { id: 'd2', topic: 'the working one\'s question', agent: 'the working one', engine: 'codex', since: Date.parse(at(11)) / 1_000, why: 'its agent works on beside it, open since 29 Dec 11:00' },
  ])
})

// The first drawing did not show what Chief would choose (2026-12-30).
it('has what Chief would choose, in the option\'s own words, but with the question alone', () => {
  const beta = decision('d1', 'idle', at(12), { options: ['Yes, open it to everyone', 'No, keep it closed'], pick: 1 }), of = (d: Decision, mode?: 'advice' | 'auto' | 'ask', now = NOW) => rowsOf([d], reader, now, mode)[0]!.pick
  expect([of(beta, 'advice'), of(beta, 'auto'), of(beta, 'ask'), of(beta)]).toEqual(['Keep it closed', 'Keep it closed', undefined, undefined])
  // The first seconds are for their own model, and for what they chose before.
  const soon = Date.parse(beta.t) + 5_000
  expect([of(beta, 'advice', soon), of({ ...beta, by: 'own', sure: 0.9, pick: 0 }, 'advice', soon), of({ ...beta, beside: 12 }, 'advice', soon)]).toEqual([undefined, 'Open it to everyone', 'Keep it closed'])
  expect(rowsOf([beta], reader, NOW, 'ask')[0]).not.toHaveProperty('pick')
})

// Nobody asked for it, and nobody waits.
it("has an idea of Chief's own after all that an agent waits for, never urgent, and as Chief's", () => {
  const idea = decision('idea', 'idle', at(8), { kind: 'idea', order: 'Make the reminders faster.', topic: 'Reminders', due: at(15) })
  expect(inOrder([idea, decision('beside', 'working', at(13)), decision('late', 'idle', at(13, 59))], reader.agent, NOW).map((d) => d.id)).toEqual(['late', 'beside', 'idea'])
  expect(isUrgent(idea, reader.agent, NOW)).toBe(false)
  expect(rowsOf([idea], reader, NOW)[0]).toMatchObject({ topic: 'Reminders', agent: 'Chief', why: expect.stringMatching(/idea of Chief's own: no agent waits/) })
  expect(rowsOf([idea], reader, NOW)[0]).not.toHaveProperty('urgent')
  expect(rowsOf([idea], reader, NOW)[0]).not.toHaveProperty('engine')
})

// A few icons only, so that a row is told apart before it is read (2026-12-31).
it.each<[string | undefined, string, Partial<Decision>]>([
  ['idea', 'an idea', { kind: 'idea', order: 'Make the reminders faster.' }],
  ['care', 'a warning, whatever kind it is', { kind: 'design', warning: { against: 'Wait.' } }],
  ['care', 'something deleted', { kind: 'delete' }],
  ['care', 'something paid', { kind: 'spend' }],
  ['care', 'something to mend', { kind: 'fix' }],
  ['ship', 'something sent out', { kind: 'ship' }],
  ...(['design', 'scope', 'order', 'access', 'other'] as const).map((kind): [undefined, string, Partial<Decision>] => [undefined, `a question (${kind})`, { kind }]),
])('its icon is %s for %s, covered too', (icon, _, more) => {
  const d = decision('d1', 'idle', at(12), more)
  for (const isCovered of [false, true]) {
    const [row] = rowsOf([d], reader, NOW, 'ask', false, () => isCovered)
    expect([row!.icon, 'icon' in row!, row!.cover !== undefined]).toEqual([icon, icon !== undefined, isCovered])
  }
})
