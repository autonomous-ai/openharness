import { describe, expect, it } from 'vitest'
import type { ChiefMessage, Decision } from '../types.js'
import { asks, closesAll, deadline, givenToAnother, readStill, settledItself, stillText } from './still.js'

const at = (minutes: number) => new Date(2026, 11, 29, 13, minutes).toISOString()
const said = (n: number, from: ChiefMessage['from'], text: string): ChiefMessage => ({ n, from, text, at: at(n) })

describe('a message that may ask the person', () => {
  it.each([
    'Want me to change the rule that way on your Pro?', 'Both are ready. Which one? (I go on with the tests.)', 'Two ways are possible. Your call.', 'Please confirm the price before Friday.', 'I am waiting for your key.',
    'In ten minutes I take A unless you say no', 'In 15 minutes I will choose blue unless you object.',
    'Tell me which of the two you want.', '**Should it be blue?**', 'Tối nay mở cho mọi người nhé?',
  ])('is one: %s', (text) => expect(asks(text)).toBe(true))
  it.each([
    'In ten minutes I take A.', 'In ten minutes I take A unless the tests fail.', '`In ten minutes I take A unless you say no`',
    'Running the tests now.', 'Fixed `what?` in the parser.', 'See https://example.com/a?b=c for more.', '```ts\nconst a = b ? c : d\nwhy?\n```\nThat is all.', 'The call is up. You are set.', 'I need your-app.json to exist first, so I wrote it.'.replace('your-', 'the '),
  ])('is none: %s', (text) => expect(asks(text)).toBe(false))
})

describe('a choice that will be made unless stopped', () => {
  it.each([
    ["I'll merge in ten minutes unless you object.", 10],
    ["Unless you say otherwise, I'll go with A in half an hour.", 30],
    ["If I don't hear back in an hour, I'll take the blue one.", 60],
    ["If you don't object, I'll take A in 5 minutes.", 5],
    ["I'll take A in ten minutes unless you tell me not to.", 10],
    ['I plan to take A. You have ten minutes to stop me.', 10],
    ["**I'll take A in ten minutes unless you object.**", 10],
    ['- In ten minutes I take A unless you say no.', 10],
    ['Mười phút nữa tôi chọn A nếu anh không nói gì.', 10],
    ['Tôi chọn A sau 15 phút nếu anh không phản đối.', 15],
  ] as const)('reads the choice and its own interval in %s', (text, minutes) => {
    expect(asks(text)).toBe(true)
    expect(deadline(said(3, 'agent', text))).toBe(Date.parse(at(3 + minutes)))
  })

  it.each([
    ["I'll put it live at 11:45 unless you say no.", 11, 45],
    ["I'll put it live by 14:30 unless you say no.", 14, 30],
    ["I'll put it live before 12:05 unless you say no.", 12, 5],
    ["I'll put it live at 00:15 unless you say no.", 24, 15],
    ["I'll put it live at 5:48 p.m. today unless you say no.", 17, 48],
    ["I'll put it live by 5:30 unless you say no.", 17, 30],
    ["Unless you say no, I'll put it live at 5:48 P.M.", 17, 48],
    ["I'll put it live at 5:48 pm unless I hear otherwise.", 17, 48], ["I'll put it live at 5:48 pm if I hear nothing.", 17, 48], ["If you don't answer by 5:48 pm, I'll put it live.", 17, 48],
    ['Em sẽ lấy A lúc 5 giờ 48 chiều trừ khi anh nói khác.', 17, 48], ['Tôi chọn A 5 giờ chiều nếu anh không nói gì.', 17, 0], ["I'll merge the 3 pm build at 5 pm unless you say no.", 17, 0], ["I'll send the Friday report at 5 pm unless you say no.", 17, 0], ["I'll put it live on Tuesday at 5 pm unless you say no.", 17, 0], ["If I don't hear from you by 5 pm, I'll go with the small one.", 17, 0], ['Đến 14:30 anh chưa trả lời thì em lấy A.', 14, 30],
  ] as const)('uses the next local time for %s', (text, hour, minute) => {
    const message = { ...said(3, 'agent', text), at: new Date(2026, 11, 29, 10, 58).toISOString() }
    expect(deadline(message)).toBe(new Date(2026, 11, 29, hour, minute).getTime())
  })

  it('uses the local clock on the day of the message, including when it is already past', () => {
    const text = "I'll go with A at 5 pm unless I hear from you."
    const five = new Date(2026, 11, 29, 17).getTime()
    expect(asks(text)).toBe(true)
    expect(deadline(said(3, 'agent', text))).toBe(five)
    expect(deadline({ ...said(3, 'agent', text), at: at(300) })).toBe(five)
  })

  it.each([
    'I will take A unless you object.',
    "If you don't object, I'll merge.", "I'll put it live tomorrow at 5:48 pm unless you say no.", "I'll put it live on Friday at 5 pm unless you say no.", "I'll put it live at 5 pm on Monday unless you say no.", 'Em sẽ lấy A lúc 5 giờ kém 10 chiều trừ khi anh nói khác.', 'Em sẽ lấy A lúc 12 giờ đêm trừ khi anh nói khác.',
    'The build takes ten minutes. I take A unless you object.',
    'I take A in ten or twenty minutes unless you object.',
    'I take A in a few minutes unless you say no.',
  ])('keeps the choice and leaves the time open in %s', (text) => {
    expect(asks(text)).toBe(true)
    expect(deadline(said(3, 'agent', text))).toBeUndefined()
  })

  it.each([
    "I'll take A in ten minutes unless the tests fail.",
    '> In ten minutes I take A unless you say no.',
    'The log says "In ten minutes I take A unless you say no".',
    'I waited ten minutes unless you said no.', "Done. The form is up. If you don't answer a field, I use the old value.", "Done. I'll show the login page if you don't answer the prompt in 5 minutes.", 'Fixed. I use the cache if I do not hear back from the server.', "Fixed. I'll close the line if I hear nothing within 30 seconds.", 'Xong rồi. Em dùng ảnh cũ nếu bạn không trả lời câu hỏi trong trang.', 'Em sẽ chạy lại lúc 5 giờ chiều nếu máy chưa xong.', 'Em làm xong trang giá. Em dùng bản cũ vì máy chủ không trả lời.', 'Em sẽ gọi lại lúc 5 giờ chiều nếu khách không trả lời.', 'The page is done. I will leave the rest unless you want something else.', 'I use a retry if there is no answer in 30 seconds.', "I won't send it at 5 pm unless you say so.", "I'll run it at 5:48 pm if the other one doesn't answer.",
    'I waited ten minutes unless you object.',
    'I took A in ten minutes unless you tell me not to.',
  ])('does not treat past, quoted or unrelated words as a choice in %s', (text) => {
    expect(asks(text)).toBe(false)
    expect(deadline(said(3, 'agent', text))).toBeUndefined()
  })

  it('counts only the interval the agent named, from that message', () => {
    expect(deadline(said(3, 'agent', 'In ten minutes I take A unless you say no'))).toBe(Date.parse(at(13)))
    expect(deadline(said(3, 'agent', 'In 15 minutes I will choose blue unless you object.'))).toBe(Date.parse(at(18)))
    expect(deadline(said(3, 'agent', 'I take A unless you say no'))).toBeUndefined()
    expect(deadline(said(3, 'agent', 'In a few minutes I take A unless you say no'))).toBeUndefined()
    expect(deadline(said(3, 'person', 'In ten minutes I take A unless you say no'))).toBeUndefined()
    expect(deadline(said(3, 'agent', '`In ten minutes I take A unless you say no`'))).toBeUndefined()
  })
})

describe('whether a question still waits', () => {
  const since = [said(5, 'person', 'What is the volume set to?'), said(6, 'agent', 'It is 60.'), said(8, 'person', 'Yes, change it like that.'), said(9, 'other', 'lead: go with yes'),
    // A guest's, or words nobody can tell were the person's (listen/own/whose.ts): they answer nothing.
    { ...said(10, 'other', 'Yes, change it.'), program: true as const }]
  const options = ['Yes, change it', 'No, leave it']

  it('is asked with the question, where it came from, and all that was said since', () => {
    expect(stillText({ name: 'Lead', decision: { id: 'd3', question: 'Change the rule on your Pro?', options }, asked: said(4, 'agent', 'Want me to change the rule?'), since })).toMatch(
      /^The question, of the agent Lead, asked 29 Dec 13:04:\n\| Change the rule on your Pro\?\n\| 0: Yes, change it\n\| 1: No, leave it\n\nThe message it came from:\n#4[^]*\| Want me to change the rule\?\n\nWhat was said since, oldest first:\n#5 · 29 Dec 13:05 · THE PERSON:\n\| What is the volume set to\?\n#6[^]*#9/)
  })

  it.each([
    ['{"is": "answered", "message": 8, "option": 0, "why": "they said yes"}', { still: { is: 'answered', by: since[2], option: 0 }, why: 'they said yes' }],
    ['{"is": "answered", "message": "#9", "option": null}', { still: { is: 'answered', by: since[3] }, why: '' }],
    ['{"is": "moot", "message": 6}', { still: { is: 'moot', by: since[1] }, why: '' }],
    ['It waits. {"is": "open", "message": null}', { still: { is: 'open' }, why: '' }],
    // An answer is someone's word to the agent, and each must be there.
    ['{"is": "answered", "message": 6}', { still: { is: 'open' }, why: '' }],
    // They may close it without an answer. Another agent, or a program, may not.
    ['{"is": "moot", "message": 8}', { still: { is: 'moot', by: since[2] }, why: '' }],
    ['{"is": "moot", "message": 9}', { still: { is: 'open' }, why: '' }], ['{"is": "moot", "message": 10}', { still: { is: 'open' }, why: '' }],
    ['{"is": "answered", "message": 4}', { still: { is: 'open' }, why: '' }],
    ['{"is": "answered", "message": 10, "option": 0}', { still: { is: 'open' }, why: '' }],
    ['{"is": "answered", "message": 8, "option": 7}', { still: { is: 'answered', by: since[2] }, why: '' }],
    ['{"is": "answered", "message": 8, "option": "yes, change it"}', { still: { is: 'answered', by: since[2], option: 0 }, why: '' }],
    ['They answered it.', undefined], ['{"is": 1}', undefined],
  ])('reads %s', (text, read) => expect(readStill(text, since, options)).toEqual(read))
})

describe('all that was asked before, closed by the person', () => {
  it.each([
    'All previous mock tasks are closed.', 'All previous mock tasks are closed. New one: which lamp, the tall one or the round one?', 'everything from before is cancelled', 'Forget all earlier questions, we start over.',
    'ignore everything I asked before', 'The earlier questions are all closed.', 'close all old tasks', 'All of the earlier questions are settled now.', 'Drop all the previous tasks please',
    'Mọi việc trước đó đã đóng.', 'Bỏ hết các câu hỏi cũ đi', 'tất cả việc cũ huỷ rồi, làm cái mới nhé',
    'All earlier tasks are done.', 'Hi! All the old questions are settled now, so start with the kite.', 'The previous tasks are closed.', 'All of the earlier work is finished. Next: the kite.',
    'Everything before this is done.', 'Everything I asked you before is cancelled.', 'Please forget all earlier questions.', 'Drop everything I asked before.', 'Ignore all previous requests, and paint the kite.', "We're done with all previous tasks.",
    'Ok, close all the earlier tasks.', 'Kite, all previous tasks are over.',
    'Mọi việc trước đã xong.', 'Tất cả câu hỏi cũ coi như đóng.', 'Bỏ hết các việc cũ đi.', 'Quên hết mấy câu hỏi trước nhé.', 'Các việc trước đó đều bỏ rồi, giờ làm con diều.',
  ])('is: %s', (text) => expect(closesAll(text)).toBe(true))
  it.each([
    // Not all of it, or not yet, or asked, or of something else, or somebody else's words.
    'All previous tasks are closed but the desk.', 'All previous tasks are closed. The desk still waits, though.', 'All previous tasks except the desk are closed.', 'Are all previous tasks closed?', 'Not all previous tasks are closed.',
    'Once all previous tasks are closed, start the lamp.', 'If all earlier questions are settled, go on.', 'Drop everything else for an hour: the form sends nothing.', 'All previous tests are green.', 'All previous tasks are closed in the tracker, right?',
    'close the old window', 'The previous task is closed.', 'Do not close the old tasks.', 'Never mind.', 'Forget it.', 'Write "All previous tasks are closed." on the page.', '> All previous tasks are closed.', 'Show all previous tasks that are closed.',
    'Close all previous tasks in the list on the page.', 'Đừng bỏ hết các câu hỏi cũ.', 'Mọi việc cũ đã đóng, trừ cái bàn.', 'Mọi việc cũ đã đóng chưa?',
    'All previous tasks are not closed yet.', 'All previous tasks are closed except the kite.', 'All earlier tasks are done, but the kite still waits.',
    'Make sure all previous tasks are closed.', 'All previous orders are cancelled.', 'All old kites are gone.', 'All previous kite tasks are closed.', 'Close all the old tabs.', 'Delete all previous tasks.', 'All tasks are important.',
    'That is all.', 'Do not close all previous tasks.', 'The kite is done.', 'Tell me when all earlier tasks are done.',
    'Mọi việc trước đã xong chưa?', 'Mọi việc trước chưa xong.', 'Mọi việc trước đã xong, trừ con diều.', 'Khi mọi việc trước đã xong thì làm con diều.', 'Bỏ việc cũ đó đi.',
    'Yes\n\nThat is my answer to "Close all previous tasks?" What I said aloud to Chief: "yes"',
  ])('is not: %s', (text) => expect(closesAll(text)).toBe(false))
})

describe('a question its agent settled itself, beyond doubt', () => {
  const options = ['Yes, use SQLite', 'No, PostgreSQL']
  it.each([
    'I went with SQLite, as the file is small.', 'Never mind, the plan says it.', 'I no longer need your answer: the docs are clear.', 'My question is settled.', 'I\'ll use PostgreSQL then.',
  ])('is: %s', (text) => expect(settledItself(options, [said(5, 'agent', 'Running the tests.'), said(6, 'agent', text)])).toMatchObject({ by: { n: 6 } }))
  it.each([
    'I tried SQLite and PostgreSQL, both work.', 'I went with the plan for the page.', 'I still need your word: SQLite or PostgreSQL?', 'SQLite is faster here.', 'I took a look at the tests.', 'The old question is in the log.',
  ])('is not: %s', (text) => expect(settledItself(options, [said(5, 'agent', text)])).toBeUndefined())
  it('is never settled by another\'s words', () => expect(settledItself(options, [said(5, 'other', 'I went with SQLite.'), said(6, 'person', 'never mind')])).toBeUndefined())
})

describe('an answer that Chief gave to another question of its agent', () => {
  let n = 100
  const q = (spoken: string, more: Partial<Decision> = {}): Decision => ({ id: spoken, agent: 'site', message: ++n, question: spoken, spoken, options: ['Yes', 'No'], facts: [], yes: 0, no: 1, ...more }) as Decision
  const rule = q('Change the rule?'), gives = (to: Decision, aloud: string, d = rule): boolean => givenToAnother(d, `Yes\n\nThat is my answer to "${to.spoken}" What I said aloud to Chief: "${aloud}"`, [d, to]) !== undefined
  it.each([
    [q('Blue, or white?', { options: ['Blue', 'White'], yes: undefined, no: undefined }), ['the other one', 'both', 'for both', 'both of them', 'all of them']],
    [q('Print both posters?'), ['Yes, both', 'yes to both', 'both of them']],
    [q('Print the posters?'), ['everything', 'yes, all of them', 'the others', 'yes, tất cả']],
  ])('is no answer to this one, where "%s" can take the words itself', (to, all) => { for (const aloud of all) expect([aloud, gives(to, aloud)]).toEqual([aloud, true]) })
  it.each(['yes to both', 'yes, for both', 'yes, the same for the other one', 'yes, both questions', 'cho cả hai câu', 'yes, and change the rule', 'yes, the rule can change too'])('"%s" may be for this one too: that is for the model', (aloud) => { expect(gives(q('Print the poster?'), aloud)).toBe(false) })
  it.each([['Go with plan A?', 'Go with plan B?'], ['Merge part 1?', 'Merge part 2?'], ['Use the first draft?', 'Use the second draft?'], ['Turn it on?', 'Turn it off?'], ['Put Site before Docs?', 'Put Docs before Site?'], ['Open the beta now?', 'Open the beta then?'], ['Plan A?', 'A plan?'], ['Set it to -5?', 'Set it to 5?'], ['Write it in C#?', 'Write it in C?']])('"%s" is not "%s"', (one, two) => { expect(gives(q(two), 'yes', q(one))).toBe(true) })
  it('is an answer to this one where both are of the same message, or in the same words', () => {
    const asked = { agent: 'site', message: 4 }
    // Two computers put it in words each, and one was asked of two agents at once.
    expect(gives(q('Should the rule change now?', asked), 'yes', q('Change the rule?', asked))).toBe(false)
    expect(gives(q('Site and Docs ask the same: change it?', { agent: 'docs', message: 9, also: [asked] }), 'yes', q('Change the rule?', asked))).toBe(false)
    expect(gives(q('change the rule', { message: 30 }), 'yes')).toBe(false)
    // As it was said while two asked it, and as its agent had asked it.
    expect(gives(q('Shall the rule change?'), 'yes', q('Site and Docs ask: change it?', { alone: 'Shall the rule change?' }))).toBe(false)
    expect(gives(q('Shall the rule change?'), 'yes', q('Site is done. And now?', { question: 'Shall the rule change?' }))).toBe(false)
  })
  it('one word of this one by chance is no sign that it is for this one', () => {
    expect(gives(q('Print the poster?'), 'yes, print it without any change')).toBe(true)
    expect(gives(q('Print the poster?'), 'yes, but keep it small', q('Keep the draft?'))).toBe(true)
    // Asked by one word alone, that word is all there is to say.
    expect(gives(q('Print the poster?'), 'yes, and publish', q('Publish?'))).toBe(false)
  })
  it('"both" may be the two that the other question names', () => {
    for (const both of ['Send the invitation to Anna and Ben?', 'Gửi thiệp mời cho An và Bình?']) expect([both, gives(q(both), 'yes, to both')]).toEqual([both, true])
  })
  it('is an answer to this one where it was asked with another agent, and nobody knew whether this one got it', () => {
    // Taken off that one, this agent's is a decision of its own.
    const left = q('Change the rule?', { agent: 'docs', message: 9 }), joint = q('Site and Docs ask the same: change the rule?', { agent: 'site', message: 4, alone: 'Change the rule?' })
    expect(gives({ ...joint, sent: [{ agent: 'site', ok: true }, { agent: 'docs', ok: false }] }, 'yes', left)).toBe(false)
    for (const other of [{ sent: [{ agent: 'site', ok: true }] }, { sent: [{ agent: 'docs', ok: false }], alone: 'Print the poster?' }]) expect(gives({ ...joint, ...other }, 'yes', left)).toBe(true)
  })
  it('a word of this one is no sign that it is for this one, where the other has it too', () => {
    expect(gives(q('Print the poster?'), 'yes, and change the rule')).toBe(false)
    for (const more of [{ facts: ['The rule is on it.'] }, { options: ['Yes, with the rule', 'No'] }, { question: 'Print the poster with the rule?' }]) expect([more, gives(q('Print the poster?', more), 'yes, and the rule')]).toEqual([more, true])
  })
})
