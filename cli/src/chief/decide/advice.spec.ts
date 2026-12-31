/** What Chief would do, behind the question, and the same on its row. Made-up questions only. */
import { describe, expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { adviceSaid, heedful, pickOf, rowPick, takes, tookSaid } from './advice.js'

const of = (spoken: string, options: string[], pick: number, more: Partial<Decision> = {}): Decision => ({ id: 'd1-abc', t: '2026-12-30T05:00:00.000Z', kind: 'other', agent: 'a', machine: 'm', message: 1, question: spoken, options, facts: [], spoken, pick, why: '', by: 'm', ...more })
const BETA = 'The beta is ready. Open it to everyone tonight?', NOW = Date.parse('2026-12-30T05:01:00Z')

describe('what it would do', () => {
  it.each<[string, string[], number, string, Partial<Decision>?]>([
    [BETA, ['Yes, open it', 'No, keep it closed'], 0, "I'd open it.", { yes: 0, no: 1 }],
    [BETA, ['Yes, open it', 'No, keep it closed'], 1, "I'd keep it closed.", { yes: 0, no: 1 }],
    // The question has the words for it where the option is no more than a yes.
    [BETA, ['Yes', 'Not yet'], 0, "I'd open it to everyone tonight.", { yes: 0, no: 1 }],
    [BETA, ['Yes', 'Not yet'], 1, "I'd say not yet.", { yes: 0, no: 1 }],
    ['Site is ready. Open it now, or on Monday?', ['Now', 'Monday'], 1, "I'd say Monday."],
    ['Topics, or dates?', ['Topics', 'Dates'], 0, "I'd say topics."],
    ['The wall is dry. Put a primer first, or skip it?', ['Put a primer on before the paint so that it lasts', 'Skip the primer and paint at once'], 0, "I'd put a primer first."],
    ['The wall is dry. Put a primer first, or skip it?', ['Put a primer on before the paint so that it lasts', 'Skip the primer and paint at once'], 1, "I'd skip it."],
    ['The machine is nearly full. Clear the old recordings too?', ['Yes, clear them', 'No, keep them'], 0, "I'd clear them.", { yes: 0, no: 1 }],
    ['The photos are bigger. Use them everywhere?', ['Yes, everywhere', 'Only the front page'], 1, "I'd say only the front page.", { yes: 0, no: 1 }],
    ['The button needs its key. Add it tonight?', ["I'll add the key tonight", 'Leave the button for now'], 0, "I'd add it tonight.", { yes: 0, no: 1 }],
    ['Cửa xong rồi. Mở tối nay nhé?', ['Ừ, mở', 'Không, để mai'], 0, 'Nên mở.', { yes: 0, no: 1 }],
    ['Cửa xong rồi. Mở tối nay nhé?', ['Ừ, mở', 'Không, để mai'], 1, 'Nên để mai.', { yes: 0, no: 1 }],
    ['Trang có rồi. Xếp theo chủ đề hay theo ngày?', ['Theo chủ đề', 'Theo ngày'], 1, 'Chief chọn theo ngày.'],
  ])('%s %j, the %ith: %s', (spoken, options, pick, said, more) => expect(adviceSaid(of(spoken, options, pick, more), pick)).toBe(said))
  it('with its reason where that is a few words, and for this very option', () => {
    const d = of(BETA, ['Yes, open it', 'No, keep it closed'], 1, { yes: 0, no: 1, why: 'Euros were never tested.' })
    expect(adviceSaid(d, 1)).toBe("I'd keep it closed: euros were never tested.")
    expect(adviceSaid(d, 0)).toBe("I'd open it.")
    expect(adviceSaid({ ...d, why: 'Prices in euros were never tested, and that is what most of them see first.' }, 1)).toBe("I'd keep it closed.")
    expect(adviceSaid({ ...d, why: 'Chưa thử giá euro.' }, 1)).toBe("I'd keep it closed.")
  })
  it('and goes without where nobody could follow it', () => {
    expect(adviceSaid(of('The plan has two ways. Which one?', ['Move the four pages of the shop over to the new layout before the photos', 'Dates'], 0), 0)).toBeUndefined()
    expect(adviceSaid(of(BETA, ['Mở cho mọi người', 'Để đó'], 0, { yes: 0, no: 1 }), 0)).toBe("I'd open it to everyone tonight.")
  })
})

it('which one went, where a bare yes took it: said once an agent has it', () => {
  for (const [spoken, options, pick, said] of [
    [BETA, ['Yes, open it', 'No, keep it closed'], 1, 'Keeping it closed.'], [BETA, ['Yes', 'No'], 1, "Then it's a no."], [BETA, ['Yes', 'Not yet'], 1, 'Then not yet.'], ['Open it now, or on Monday?', ['Now', 'Monday'], 1, 'Monday it is.'], ['Topics, or dates?', ['Topics', 'Dates'], 0, 'Topics it is.'],
    ['Put a primer first, or skip it?', ['Put a primer first', 'Skip it'], 1, 'Skipping it.'], ['Put a primer first, or skip it?', ['Put a primer first', 'Skip it'], 0, 'Putting a primer first.'], ['Use the old one, or make a new one?', ['Use the old one', 'Make a new one'], 1, 'Making a new one.'], ['Mở tối nay nhé?', ['Ừ, mở', 'Không, để mai'], 1, 'Vậy để mai nhé.'],
  ] as const) expect(tookSaid(of(spoken, [...options], pick), pick)).toBe(said)
})

describe('the pick on record', () => {
  const d = of(BETA, ['Yes, open it', 'No, keep it closed'], 1)
  it('is Chief\'s once their own model or recalling gave it, or neither did in time', () => {
    const at = Date.parse(d.t) + 3_000
    expect([pickOf(d, 'advice', at), pickOf({ ...d, by: 'own', sure: 0.9 }, 'advice', at), pickOf({ ...d, beside: 16 }, 'auto', at), pickOf(d, 'advice', NOW)]).toEqual([undefined, 1, 1, 1])
  })
  it('is told in none of these: with the question alone, for an idea of its own, and where there is nothing to choose', () => {
    expect([pickOf({ ...d, by: 'own' }, 'ask', NOW), pickOf({ ...d, order: 'Do it.' }, 'advice', NOW), pickOf({ ...d, options: ['Go on'], pick: 0 }, 'advice', NOW), pickOf({ ...d, pick: 7 }, 'advice', NOW)]).toEqual([undefined, undefined, undefined, undefined])
  })
  it('stands on its row in the option\'s own words, as many letters as its two lines have room for, and cut where it is whole', () => {
    expect(['Yes, open it', 'Monday', 'Put a primer on before the paint so that it lasts', 'Ừ, mở', `${'a'.repeat(60)}`].map(rowPick)).toEqual(['Open it', 'Monday', 'Put a primer on before the paint so that it lasts', 'Mở', `A${'a'.repeat(55)}`])
    expect(['One shared paint shelf for all the brushes and rollers on the external wall', 'Keep the short one for now, and the photo beside it until Friday', 'Đặt chung một kệ sơn lớn cạnh cửa sổ của căn phòng nhỏ ở bức tường phía ngoài'].map(rowPick))
      .toEqual(['One shared paint shelf for all the brushes', 'Keep the short one for now, and the photo', 'Đặt chung một kệ sơn lớn cạnh cửa sổ của căn phòng nhỏ'])
    // With nothing whole before it, as much as there is room for.
    expect(rowPick('Go with the unbelievably expensive colouring rather than plain white paint')).toBe('Go with the unbelievably expensive colouring rather')
  })
  it('may be what a bare yes to the question takes, or not', () => {
    expect([takes(of(BETA, ['Yes, open it', 'No, keep it closed'], 0, { yes: 0, no: 1 })), takes(of('Topics, or dates?', ['Topics', 'Dates'], 0))]).toEqual([0, undefined])
  })
})

it.each<[string, string[], number, string]>([
  // Neither what stands before a thing nor a letter is done, and "another" is a thing.
  ['Through it, or round it?', ['Through it', 'Round it'], 0, "I'd say through it."], ['Through it, or round it?', ['Through it', 'Round it'], 1, "I'd say round it."], ['Draft A, or draft B?', ['Draft A', 'Draft B'], 0, "I'd say draft A."],
  ['Get another box, or use this one?', ['Get another box', 'Use this one'], 0, "I'd get another box."], ['Draft the reply, or wait?', ['Draft the reply', 'Wait'], 0, "I'd draft the reply."],
])('"%s" of %j is said so that it can be followed', (spoken, options, pick, said) => {
  expect(adviceSaid({ spoken, options, pick, why: '' }, pick)).toBe(said)
})

describe('a deletion with no way back is never what Chief would do', () => {
  const drop = (spoken: string, options: string[], more: Partial<Decision> = {}): Decision => of(spoken, options, 0, { kind: 'delete', why: 'Nobody uses it.', ...more })
  it.each<[string, string[], Partial<Decision>, string]>([
    ['Nobody opened the old list, and there is no copy. Delete it?', ['Yes, delete it', 'No, keep it'], {}, 'No, keep it'],
    ['The photos of 2024 are the only copy. Delete them?', ['Delete them', 'Move them to a drive', 'Keep them'], {}, 'Move them to a drive'],
    ['The old list is in the way. Delete it?', ['Yes', 'No'], { facts: ['Can it be undone? No, there is no backup.'] }, 'No'],
    ['Danh sách cũ không ai dùng. Xóa nhé?', ['Có', 'Không'], { facts: ['Chưa sao lưu.'] }, 'Không'],
  ])('%s', (spoken, options, more, keeps) => {
    const d = drop(spoken, options, more), pick = pickOf(d, 'advice', NOW)
    expect(options[pick!]).toBe(keeps)
    expect(heedful(d).why).toMatch(/no copy|Không có bản sao/)
  })
  it.each<[string, string[], Partial<Decision>]>([
    ['The old list has a copy on the drive. Delete it?', ['Yes', 'No'], {}],
    ['The old list is in the way, and there is no copy. Delete it?', ['Yes', 'No, keep it'], { pick: 1 }],
    ['There is no copy of the plan yet. Make one tonight?', ['Yes', 'No'], { kind: 'design' as Decision['kind'] }],
  ])('and as it was picked otherwise: %s', (spoken, options, more) => {
    const d = drop(spoken, options, more)
    expect(heedful(d)).toBe(d)
  })
})
