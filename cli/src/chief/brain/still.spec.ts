import { describe, expect, it } from 'vitest'
import type { ChiefMessage } from '../types.js'
import { asks, deadline, readStill, settledItself, stillText } from './still.js'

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
    "If you don't object, I'll merge.",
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
    'I waited ten minutes unless you said no.',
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
  const since = [said(5, 'person', 'What is the volume set to?'), said(6, 'agent', 'It is 60.'), said(7, 'tool', 'Bash: ls'), said(8, 'person', 'Yes, change it like that.'), said(9, 'other', 'lead: go with yes'),
    // A guest's, or words nobody can tell were the person's (listen/computer.ts `settleGuests`): they answer nothing.
    { ...said(10, 'other', 'Yes, change it.'), program: true as const }]
  const options = ['Yes, change it', 'No, leave it']

  it('is asked with the question, where it came from, and all that was said since', () => {
    expect(stillText({ name: 'Lead', decision: { id: 'd3', question: 'Change the rule on your Pro?', options }, asked: said(4, 'agent', 'Want me to change the rule?'), since })).toMatch(
      /^The question, of the agent Lead, asked 29 Dec 13:04:\n\| Change the rule on your Pro\?\n\| 0: Yes, change it\n\| 1: No, leave it\n\nThe message it came from:\n#4[^]*\| Want me to change the rule\?\n\nWhat was said since, oldest first:\n#5 · 29 Dec 13:05 · THE PERSON:\n\| What is the volume set to\?\n#6[^]*#9/)
  })

  it.each([
    ['{"is": "answered", "message": 8, "option": 0, "why": "they said yes"}', { still: { is: 'answered', by: since[3], option: 0 }, why: 'they said yes' }],
    ['{"is": "answered", "message": "#9", "option": null}', { still: { is: 'answered', by: since[4] }, why: '' }],
    ['{"is": "moot", "message": 6}', { still: { is: 'moot', by: since[1] }, why: '' }],
    ['It waits. {"is": "open", "message": null}', { still: { is: 'open' }, why: '' }],
    // An answer is someone's word to the agent, moot is the agent's own, and each must be there.
    ['{"is": "answered", "message": 6}', { still: { is: 'open' }, why: '' }],
    ['{"is": "moot", "message": 8}', { still: { is: 'open' }, why: '' }],
    ['{"is": "answered", "message": 4}', { still: { is: 'open' }, why: '' }],
    ['{"is": "answered", "message": 10, "option": 0}', { still: { is: 'open' }, why: '' }],
    ['{"is": "answered", "message": 8, "option": 7}', { still: { is: 'answered', by: since[3] }, why: '' }],
    ['{"is": "answered", "message": 8, "option": "yes, change it"}', { still: { is: 'answered', by: since[3], option: 0 }, why: '' }],
    ['They answered it.', undefined], ['{"is": 1}', undefined],
  ])('reads %s', (text, read) => expect(readStill(text, since, options)).toEqual(read))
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
