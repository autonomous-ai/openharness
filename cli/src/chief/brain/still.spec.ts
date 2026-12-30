import { describe, expect, it } from 'vitest'
import type { ChiefMessage } from '../types.js'
import { asks, readStill, settledItself, stillText } from './still.js'

const at = (minutes: number) => new Date(2026, 11, 29, 13, minutes).toISOString()
const said = (n: number, from: ChiefMessage['from'], text: string): ChiefMessage => ({ n, from, text, at: at(n) })

describe('a message that may ask the person', () => {
  it.each([
    'Want me to change the rule that way on your Pro?', 'Both are ready. Which one? (I go on with the tests.)', 'Two ways are possible. Your call.', 'Please confirm the price before Friday.', 'I am waiting for your key.',
    'Tell me which of the two you want.', '**Should it be blue?**', 'Tối nay mở cho mọi người nhé?',
  ])('is one: %s', (text) => expect(asks(text)).toBe(true))
  it.each([
    'Running the tests now.', 'Fixed `what?` in the parser.', 'See https://example.com/a?b=c for more.', '```ts\nconst a = b ? c : d\nwhy?\n```\nThat is all.', 'The call is up. You are set.', 'I need your-app.json to exist first, so I wrote it.'.replace('your-', 'the '),
  ])('is none: %s', (text) => expect(asks(text)).toBe(false))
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
