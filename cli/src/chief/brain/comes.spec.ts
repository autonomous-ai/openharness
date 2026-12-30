import { describe, expect, it } from 'vitest'
import { comesText, lastingOption, readComes } from './comes.js'

const NOW = Date.parse('2026-12-30T12:00:00Z')
const GUIDE = 'The guide is finished. Once it is published, anyone can read it. Shall I publish it?'
const read = (from: string, comes: string, wrote = GUIDE, tongue: 'en' | 'vi' = 'en') => readComes(JSON.stringify({ from, comes }), { wrote, question: 'Publish the guide?', tongue, now: NOW })

// "Should I ask Docs to publish the guide? Anyone can read it then.": what comes of it is said only where the agent itself told it (2026-12-30).
describe('what comes of it', () => {
  it.each([
    ['anyone can read it', 'Anyone can read it then.', GUIDE],
    ['This removes 412 photos for good', 'This removes 412 photos for good.', 'I found the old ones. This removes 412 photos for good. Delete them?'],
    ['nobody can get them back', 'Nobody can get them back then.', 'There is no backup, so nobody can get them back. Delete the drafts?'],
    ['she can also delete photos', 'She can also delete photos then.', 'Mia asked for access. With it she can also delete photos. Give it to her?'],
    ['only members can read it', 'Only members can read it then.', 'It is behind the login, so only members can read it. Publish it?'],
    ['the card is charged 40 dollars', 'The card is charged 40 dollars then.', 'If you say yes, the card is charged 40 dollars. Order it?'],
  ])('its agent wrote "%s": "%s" is said, and no word of the model\'s', (from, comes, wrote) => {
    expect(read(from, 'Everybody gets a mail.', wrote)).toEqual({ comes, isOther: false })
  })
  it('ở tiếng Việt cũng vậy', () => {
    expect(read('ai cũng đọc được', 'Mất hết.', 'Hướng dẫn xong rồi. Đăng lên là ai cũng đọc được. Đăng nhé?', 'vi')).toEqual({ comes: 'Lúc đó ai cũng đọc được.', isOther: false })
  })
  it('in another tongue than its agent wrote no word can be looked for: that is told, and one more look has to bear it out', () => {
    expect(read('anyone can read it', 'Ai cũng đọc được.', GUIDE, 'vi')).toEqual({ comes: 'Ai cũng đọc được.', isOther: true })
    expect(read('It goes to all 1,200 of them', 'Lúc đó nó tới cả 1.200 người.', 'The letter is ready. It goes to all 1,200 of them. Send it?', 'vi')).toEqual({ comes: 'Lúc đó nó tới cả 1.200 người.', isOther: true })
  })
  it.each([
    ['what it leans on stands nowhere', 'everyone gets a mail about it', 'Everyone gets a mail about it.', GUIDE],
    ['half of it: who', 'members can read it', 'Members can read it.', 'After that only members can read it. Publish it?'],
    ['half of it: how many', 'the photos are gone', 'The photos are gone.', 'After that half the photos are gone. Delete them?'],
    ['half of it: on what terms', 'anyone can read it', 'Anyone can read it.', 'Then anyone can read it if they have the link. Publish it?'],
    ['half of it, behind a comma', 'anyone can read it', 'Anyone can read it.', 'Then anyone can read it, but only in Europe. Publish it?'],
    ['what the agent says of itself', 'I send it to all guests', 'I send it to all guests.', 'Then I send it to all guests. Publish it?'],
    ['as if it were so already', 'the card is charged 40 dollars', 'Thẻ bị trừ 40 đô rồi.', 'Then the card is charged 40 dollars. Order it?'],
    ['another number, in the other tongue', 'This removes 412 photos', 'Mất luôn 500 tấm hình.', 'This removes 412 photos. Delete them?'],
    ['turned round, in the other tongue', 'nobody can get them back', 'Vẫn lấy lại được.', 'After that nobody can get them back. Delete them?'],
    ['what comes of a no', 'the customers wait another week', 'The customers wait another week.', 'Otherwise the customers wait another week. Publish it?'],
    ['what comes of a no, too', 'the customers wait another week', 'The customers wait another week.', "If we don't publish it, the customers wait another week. Publish it?"],
    ['a guess said as if it were so', 'it might slow the shop down', 'It slows the shop down.', 'Heads up: it might slow the shop down. Publish it?'],
    ['a question of its own', 'does it delete the backups too', 'It deletes the backups too.', 'One thing is open: does it delete the backups too? Delete the photos?'],
    ['the question again', 'I would publish the guide', 'It publishes the guide.', 'I would publish the guide. Okay?'],
    ['nothing told', '', '', GUIDE],
    ['a question', 'anyone can read it', 'Ai cũng đọc được?', GUIDE],
    ['too long to follow by ear', 'anyone can read it', `Ai cũng đọc được ${'và đọc được '.repeat(9)}.`, GUIDE],
    ['two sentences', 'anyone can read it', 'Ai cũng đọc được. Ai cũng thấy.', GUIDE],
  ])('and never %s', (_what, from, comes, wrote) => {
    expect(read(from, comes, wrote, /[ăâđêôơưạảấầẫậắằẵặẹẻẽếềễệịỏốồổộớờởợụủứừữựỵỷỹ]/iu.test(comes) ? 'vi' : 'en')).toHaveProperty('bad')
  })
  it('nor what nobody can read', () => {
    for (const text of ['hm', '{}', '{"from": 3, "comes": 4}']) expect(readComes(text, { wrote: GUIDE, question: 'Publish the guide?', tongue: 'en', now: NOW })).toHaveProperty('bad')
  })
  it('is asked of the one option that cannot be taken back, and of none where two are', () => {
    const d = (question: string, options: string[], yes?: number) => ({ kind: 'ship' as const, question, spoken: question, options, ...(yes !== undefined && { yes }) })
    expect(lastingOption(d('Publish the guide?', ['Yes, publish it', 'No, hold it'], 0), [])).toBe(0)
    expect(lastingOption(d('Keep the old photos, or delete them?', ['Keep them', 'Delete them']), [])).toBe(1)
    expect(lastingOption(d('Publish it tonight, or on Monday?', ['Publish it tonight', 'Publish it on Monday']), [])).toBeUndefined()
    expect(lastingOption(d('Use blue?', ['Yes, blue', 'No, green'], 0), [])).toBeUndefined()
  })
  it('the call is told what its agent wrote, the question, the option and the tongue', () => {
    expect(comesText({ wrote: GUIDE, question: 'Publish the guide?', option: 'Yes, publish it', tongue: 'vi' })).toMatch(/What the agent wrote:\n[^]*anyone can read it[^]*The question: Publish the guide\?\nThey choose: Yes, publish it\n\nWrite "comes" in Vietnamese\.$/)
  })
})
