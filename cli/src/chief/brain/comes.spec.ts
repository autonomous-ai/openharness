import { describe, expect, it } from 'vitest'
import { comesText, lastingOption, readComes } from './comes.js'

const NOW = Date.parse('2026-12-30T12:00:00Z')
const GUIDE = 'The guide is finished. Once it is published, anyone can read it. Shall I publish it?'
const read = (from: string, comes: string, wrote = GUIDE, tongue: 'en' | 'vi' = 'en') => readComes(JSON.stringify({ from, comes }), { wrote, question: 'Publish the guide?', tongue, now: NOW })

// "Should I ask Docs to publish the guide? Anyone can read it then.": what comes of it is said only where the agent itself told it (2026-12-30).
describe('what comes of it', () => {
  it.each([
    ['anyone can read it', 'Anyone can read it then.', GUIDE],
    ['This removes 412 photos for good', 'It removes 412 photos for good.', 'I found the old ones. This removes 412 photos for good. Delete them?'],
    ['nobody can get them back', 'Nobody can get them back.', 'There is no backup, so nobody can get them back. Delete the drafts?'],
    ['the card is charged 40 dollars', 'The card is charged 40 dollars.', 'If you say yes, the card is charged 40 dollars. Order it?'],
  ])('its agent wrote "%s": "%s" is said', (from, comes, wrote) => {
    expect(read(from, comes, wrote)).toEqual({ comes, isOther: false })
  })
  it('ở tiếng Việt cũng vậy', () => {
    expect(read('ai cũng đọc được', 'Ai cũng đọc được.', 'Hướng dẫn xong rồi. Đăng lên là ai cũng đọc được. Đăng nhé?', 'vi')).toEqual({ comes: 'Ai cũng đọc được.', isOther: false })
  })
  it('in another tongue than its agent wrote no word can be looked for: that is told, and one more look has to bear it out', () => {
    expect(read('anyone can read it', 'Ai cũng đọc được.', GUIDE, 'vi')).toEqual({ comes: 'Ai cũng đọc được.', isOther: true })
  })
  it.each([
    ['what it leans on stands nowhere', 'everyone gets a mail about it', 'Everyone gets a mail about it.', GUIDE],
    ['it says more than that', 'anyone can read it', 'Anyone can read it, and customers get a mail.', GUIDE],
    ['a number of its own', 'This removes the photos for good', 'It removes 412 photos for good.', 'This removes the photos for good. Delete them?'],
    ['another number, in the other tongue', 'This removes 412 photos', 'Mất luôn 500 tấm hình.', 'This removes 412 photos. Delete them?'],
    ['turned round', 'nobody can get them back', 'You can get them back.', 'After that nobody can get them back. Delete them?'],
    ['turned round, in the other tongue', 'nobody can get them back', 'Vẫn lấy lại được.', 'After that nobody can get them back. Delete them?'],
    ['what comes of a no', 'the customers wait another week', 'The customers wait another week.', 'Otherwise the customers wait another week. Publish it?'],
    ['what comes of a no, too', 'the customers wait another week', 'The customers wait another week.', "If we don't publish it, the customers wait another week. Publish it?"],
    ['a guess said as if it were so', 'it might slow the shop down', 'It slows the shop down.', 'Heads up: it might slow the shop down. Publish it?'],
    ['a question of its own', 'does it delete the backups too', 'It deletes the backups too.', 'One thing is open: does it delete the backups too? Delete the photos?'],
    ['the question again', 'I would publish the guide', 'It publishes the guide.', 'I would publish the guide. Okay?'],
    ['nothing told', '', '', GUIDE],
    ['a question', 'anyone can read it', 'Anyone can read it?', GUIDE],
    ['too long to follow by ear', 'anyone can read it', `Anyone can read it ${'and read it '.repeat(9)}then.`, GUIDE],
    ['two sentences', 'anyone can read it', 'Anyone can read it. Anyone can read it then.', GUIDE],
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
