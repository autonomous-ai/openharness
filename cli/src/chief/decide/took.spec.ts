/** How they hear what Chief answered for them, how they ask for it, and which of it they want another way. Made-up work only. */
import { describe, expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { asksTook, changesTook, tookAll, tookOne, whyTook } from './took.js'

const of = (agent: string, spoken: string, options: string[], call: number, more: Partial<Decision> = {}): Decision => ({ id: agent, t: '2026-12-30T05:00:00.000Z', kind: 'other', agent, machine: 'm', message: 1, question: spoken, options, facts: [], spoken, pick: call, why: '', by: 'own', how: 'auto', call, ...more })
const YES = { yes: 0, no: 1 }
const page = of('Site', 'The page needs an order. Topics, or dates?', ['Topics', 'Dates'], 0), title = of('Docs', 'Keep the short title?', ['Yes, keep it', 'No, use the long one'], 0, YES), lamp = of('Shop', 'Hang the lamp now, or on Monday?', ['Hang it now', 'Hang it on Monday'], 1)
const name = (agent: string): string => agent

describe('one of them', () => {
  it.each<[Decision, string]>([
    [page, 'Site goes with topics'], [title, 'Docs keeps the short title'], [{ ...title, call: 1 }, 'Docs uses the long one'], [lamp, 'Shop hangs it on Monday'],
    [of('Bakery', 'The test needs two samples. Make both?', ['Make both', 'Just one'], 0, YES), 'Bakery makes both'], [of('Bakery', 'Make both?', ['Make both', 'Just one'], 1, YES), 'Bakery goes with just one'],
    [of('Mail', 'Try it with the new cable?', ['Yes', 'No'], 0, YES), 'Mail tries it with the new cable'], [of('Mail', 'Try it with the new cable?', ['Yes', 'No'], 1, YES), "Mail won't try it with the new cable"], [of('Mail', 'Test it again?', ['Yes', 'Not yet'], 1, YES), "Mail won't test it again yet"],
    [of('Mail', 'Go on with the lamp?', ['Go on', 'Wait for Tom'], 1, YES), 'Mail waits for Tom'], [of('Site', 'Carry on, or stop?', ['Carry on', 'Stop'], 0), 'Site carries on'], [of('Timer', 'Copy the four parts, or link them?', ['Copy the four parts', 'Link them'], 1), 'Timer links them'],
    [of('Shop', 'The sender first, or the receiver?', ['The sender first', 'The receiver first'], 1), 'Shop goes with the receiver first'], [of('Shop', 'Black on white, or white on black?', ['Black on white', 'White on black'], 0), 'Shop goes with black on white'],
  ])('%#: %s', (d, said) => expect(tookOne(d, d.agent, 'en')).toBe(said))
  it.each<[Decision, string]>([
    [of('Site', 'Xếp theo chủ đề hay theo ngày?', ['Theo chủ đề', 'Theo ngày'], 0), 'Site chọn theo chủ đề'], [of('Docs', 'Giữ tựa ngắn?', ['Ừ, giữ', 'Không, dùng tựa dài'], 1, YES), 'Docs dùng tựa dài'], [of('Docs', 'Giữ tựa ngắn?', ['Có', 'Không'], 1, YES), 'Docs chưa giữ tựa ngắn'],
  ])('%#, in Vietnamese: %s', (d, said) => expect(tookOne(d, d.agent, 'vi')).toBe(said))
  it('and nothing where nobody could follow it', () => {
    expect([tookOne(of('Site', 'Which one of the two?', ['Move the four pages of the shop over to the new layout before the photos', 'Dates'], 0), 'Site', 'en'), tookOne(page, 'Site', 'vi'), tookOne({ ...page, call: null }, 'Site', 'en')]).toEqual([undefined, undefined, undefined])
  })
})

it('all of them in one breath, by name up to three, and more as a number', () => {
  expect(tookAll([page], name, 'en')).toBe('I took one for you: Site goes with topics.')
  expect(tookAll([page, title], name, 'en')).toBe('I took two for you: Site goes with topics, and Docs keeps the short title.')
  expect(tookAll([page, title, lamp], name, 'en')).toBe('I took three for you: Site goes with topics, Docs keeps the short title, and Shop hangs it on Monday.')
  expect(tookAll([page, title, lamp, page, title, lamp, page], name, 'en')).toBe('I took seven for you, all as your agents proposed.')
  expect(tookAll([page, title], name, 'en', true)).toBe('I took two for you.')
  // One that cannot be said in the language they talk in.
  expect(tookAll([page, of('Docs', 'Giữ tựa ngắn?', ['Ừ, giữ', 'Không'], 0, YES)], name, 'en')).toBe('I took two for you, both as your agents proposed.')
  expect(tookAll([of('Site', 'Xếp theo chủ đề hay theo ngày?', ['Theo chủ đề', 'Theo ngày'], 0), of('Docs', 'Giữ tựa ngắn?', ['Ừ, giữ', 'Không'], 0, YES)], name, 'vi')).toBe('Chief lo giúp hai việc rồi: Site chọn theo chủ đề và Docs giữ tựa ngắn.')
})

describe('they ask for them', () => {
  it.each(['What did you decide?', 'What did you decide for me?', 'So what did you take?', 'What have you decided?', 'Did you decide anything for me?', 'Which ones did you take?', 'What did you answer for me today?', 'What have you handled while I was away?', 'Em quyết gì rồi?', 'Chief đã quyết những gì rồi?', 'Em trả lời giùm anh cái gì rồi?', 'Em tự chốt việc nào rồi?'])('%s', (words) => expect(asksTook(words)).toBe(true))
  it.each(['What did I decide?', 'What did you say?', 'What did Site decide?', 'You decide.', 'Decide for me.', 'What did you do yesterday evening with the kids?', 'What do you think?', 'Which ones?', 'Em quyết đi.', 'Anh quyết gì rồi?'])('not: %s', (words) => expect(asksTook(words)).toBe(false))
  it('and right after they heard of some "which ones?" is enough', () => { for (const words of ['Which ones?', 'Like what?', 'What were they?', 'Which?', 'Cái nào vậy?']) expect([words, asksTook(words, true)]).toEqual([words, true]) })
})

describe('one of them another way', () => {
  const isNamed = (d: Decision, words: string): boolean => words.toLowerCase().includes(d.agent.toLowerCase())
  const wants = (words: string, told: Decision[], asked?: Decision): string | undefined => { const one = changesTook(words, told, asked, isNamed, (d) => d.agent); return typeof one === 'object' ? `${one.d.agent}: ${one.option === undefined ? 'other' : one.d.options[one.option]}${one.sure ? '' : '?'}` : one }
  it('by the words of its option, or by its name with them', () => {
    expect([wants('No, dates.', [page]), wants('Dates.', [page, title]), wants('Use the long one.', [page, title]), wants('Hang it now.', [lamp]), wants('No, hang it now instead.', [lamp]), wants('Site should go by dates.', [page, title])]).toEqual(['Site: Dates', 'Site: Dates', 'Docs: No, use the long one', 'Shop: Hang it now', 'Shop: Hang it now', 'Site: Dates'])
  })
  it('a bare no, or "the other one", is said back, and asked of which where there are several', () => {
    expect([wants('No.', [page]), wants('The other one.', [page]), wants('Undo that.', [page]), wants('Đổi lại đi.', [page])]).toEqual(['Site: Dates?', 'Site: Dates?', 'Site: Dates?', 'Site: Dates?'])
    expect([wants('No.', [page, title]), wants('Undo that.', [page, title]), wants('Not that one.', [page, title])]).toEqual(['which', 'which', 'which'])
  })
  it('what was asked since comes first, but for one that they name', () => {
    const beta = of('Beta', 'Dark green, or light green?', ['Dark green', 'Light green'], 0, { how: undefined, call: undefined })
    expect([wants('No.', [page], beta), wants('Dark green.', [page], beta), wants('Yes.', [page], beta), wants('Dates.', [page], beta), wants('No, Site should go by dates.', [page], beta)]).toEqual([undefined, undefined, undefined, 'Site: Dates', 'Site: Dates'])
  })
  it('and the same as it was taken, a question, a thank you or anything else is none', () => {
    for (const words of ['Topics.', 'Good.', 'Okay.', 'Thanks.', 'Why dates?', 'How is Docs?', 'Great, topics it is.', 'What time is it']) expect([words, wants(words, [page])]).toEqual([words, undefined])
    expect(wants('No.', [])).toBeUndefined()
  })
})

describe('why Chief took it', () => {
  const one = { agent: 'docs', by: 'the-model' } as Decision, why = (tongue: 'en' | 'vi', ...told: Array<Partial<Decision>>): string => whyTook(told.map((more) => ({ ...one, ...more })), () => 'Docs', tongue)
  it('says that they chose like that before only where that was looked at', () => {
    for (const known of [{ by: 'own' }, { beside: 3 }]) {
      expect(why('en', known)).toBe('[calm] Docs proposed it, and you chose like that before.')
      expect(why('vi', known)).toBe('[calm] Docs đề xuất vậy, và lần trước cũng hay chọn như thế.')
    }
    for (const unknown of [{}, { beside: 0 }]) {
      expect(why('en', unknown)).toBe('[calm] Docs proposed it, and it can be changed any time.')
      expect(why('vi', unknown)).toBe('[calm] Docs đề xuất vậy, và lúc nào cũng đổi lại được.')
    }
    expect(why('en', { by: 'own' }, {})).toBe('[calm] Your agents proposed them, and they can be changed any time.')
  })
})
