import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Waiting } from '../kit/waitingMessages.js'
import { MessageQueue, typedIn, type Typed } from './messageQueue.js'

/**
 * What Codex still held in its memory as its engine ended (#6398): `typed`, what its history file had of that conversation, and
 * `conversation`, the records of its turns and of the messages they took. Real ones of Codex 0.180.0, with made-up words.
 */
const recorded: Record<string, { typed: string[]; conversation: string[] }> =
  JSON.parse(readFileSync(new URL('./__fixtures__/message-queue-0.180.0.json', import.meta.url), 'utf8'))

const ID = '01a20001-1111-7222-8333-444455556666', T = Date.parse('2026-12-29T03:00:00Z')
const typed = (at: number, text: string): string => JSON.stringify({ session_id: ID, ts: Math.floor(at / 1000), text })
const event = (at: number, payload: object): string => JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload })
const begins = (at: number): string => event(at, { type: 'task_started', turn_id: 't' })
const stops = (at: number): string => event(at, { type: 'turn_aborted', turn_id: 't' })
const took = (at: number, text: string): string => event(at, { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text }] } })
const tookOld = (at: number, message: string): string => event(at, { type: 'user_message', message })

function waitingOf(entries: readonly string[], records: readonly string[], session = ID): Waiting {
  const queue = new MessageQueue(entries.map((line) => typedIn(line, session)).filter((its): its is Typed => its !== null))
  for (const line of records) queue.add(line)
  return queue.waiting()
}

describe("the messages that wait in Codex's memory", () => {
  it.each<[string, string[] | null]>([
    ['silent', ['MSG one', 'MSG two\nsecond line\n\n  fourth `x`']],
    ['same', ['MSG same', 'MSG same']],
    ['file', ['MSG é你 tab\there "q" $HOME @a.txt']],
    ['think', []],
    ['six', []],
    // Esc sends those that wait at once, as one, which is typed down once more.
    ['esc', []],
    // Ctrl-C puts it back into the box: it waits no more, and is not sent for the person.
    ['ctrlc', null],
    ['pic', null],
    // A shell command runs at once, whatever the turn does.
    ['review', ['MSG one']],
    // Held to the end of a turn, one is typed down a second time as it is sent, and those held together as one.
    ['flush', ['MSG after']],
    ['flush2', ['MSG two']],
    ['tabflush', []],
    ['twomid', ['MSG later']],
  ])('as Codex 0.180.0 left them: %s', (name, messages) => {
    const { typed: entries, conversation } = recorded[name]!
    expect(waitingOf(entries, conversation, (JSON.parse(entries[0]!) as { session_id: string }).session_id)).toEqual(messages ? { messages } : { lost: true })
  })

  const START = [begins(T), took(T + 50, 'go on')], GO = typed(T, 'go on')
  it.each<[string, string[], string[], Waiting]>([
    ['none, of a turn at work', [GO], START, { messages: [] }],
    ['one of another conversation', [GO, typed(T + 5_000, 'one').replace(ID, ID.replace('6666', '7777'))], START, { messages: [] }],
    ['one that an older Codex took', [typed(T, 'go on'), typed(T + 5_000, 'one'), typed(T + 9_000, 'two')], [begins(T), tookOld(T + 50, 'go on'), tookOld(T + 6_000, 'one')], { messages: ['two'] }],
    ['one that was written down a second after its turn took it', [GO, typed(T + 6_000, 'one')], [...START, took(T + 5_990, 'one')], { messages: [] }],
    ['the second of two alike', [GO, typed(T + 5_000, 'one'), typed(T + 9_000, 'one')], [...START, took(T + 6_000, 'one')], { messages: ['one'] }],
    // It can be the one that was held: sent again it would be there twice.
    ['two alike as a turn begins with one of them', [GO, typed(T + 5_000, 'one'), typed(T + 5_900, 'one')], [...START, begins(T + 5_950), took(T + 5_960, 'one')], { lost: true }],
    ['one that a later one overtook in its turn', [GO, typed(T + 5_000, 'one'), typed(T + 6_000, 'two')], [...START, took(T + 7_000, 'two')], { lost: true }],
    ['one before the message that the turn began with', [typed(T - 9_000, 'one'), GO], START, { messages: [] }],
    ['one with the context of an editor around it', [GO, typed(T + 5_000, 'one')], [...START, took(T + 6_000, '# Context from my IDE setup:\n\n## Open tabs:\n- one.ts\n\n## My request for Codex:\none\n')], { messages: [] }],
    ['one with a mention, which the history has with its place', [GO, typed(T + 5_000, 'use [$fixture-skill](/w/skills/fixture/SKILL.md) here')], [...START, took(T + 6_000, 'use $fixture-skill here')], { messages: [] }],
    ['a mention that waits, as the person wrote it', [GO, typed(T + 5_000, 'use [$fixture-skill](/w/skills/fixture/SKILL.md) here')], START, { messages: ['use $fixture-skill here'] }],
    ['one beside a message that the history has not', [GO, typed(T + 5_000, 'one')], [...START, took(T + 6_000, 'from somewhere else')], { lost: true }],
    ['one after a message that the history has not', [GO, typed(T + 9_000, 'one')], [...START, took(T + 5_000, 'from somewhere else')], { messages: ['one'] }],
    ['one beside an answer to a question', [GO, typed(T + 5_000, '> Which?\n\nThis'), typed(T + 6_000, 'one')],
      [...START, took(T + 5_500, `<send_user_message_question_reply>\n${JSON.stringify([{ answer: 'This', question: 'Which?', questionItemId: 'q' }])}\n</send_user_message_question_reply>`)], { messages: ['one'] }],
    ['a goal and a shell command', [GO, typed(T + 5_000, '/goal all green'), typed(T + 6_000, '!ls')], START, { messages: [] }],
    ["one that reads as a command", [GO, typed(T + 5_000, '/compact')], START, { messages: [], command: true }],
    ['one after a stop', [GO, typed(T + 5_000, 'one')], [...START, stops(T + 2_000)], { messages: ['one'] }],
    ['a record cut off', [GO, typed(T + 5_000, 'one'), '{"session_id":"'], [...START, '{"timestamp":"2026-12-29T03:00:0'], { messages: ['one'] }],
    // Its line in the history is written once Codex is free to: on a busy computer that is after its turn took it.
    ['one whose own line came two seconds after its turn took it', [GO, typed(T + 7_000, 'one')], [...START, took(T + 5_000, 'one')], { lost: true }],
    ['one that a turn began with, whose own line came two seconds later', [GO, typed(T + 12_000, 'one')], [...START, begins(T + 10_800), took(T + 10_900, 'one')], { lost: true }],
    ['the same words again, long after one that the history has not', [GO, typed(T + 60_000, 'one')], [...START, took(T + 5_000, 'one')], { messages: ['one'] }],
    // Those held to a turn's end are sent as one up to an answer, which goes alone, and the rest after it.
    ['one held behind an answer to a question', [GO, typed(T + 5_000, 'one'), typed(T + 6_000, '> Which?\n\nThis'), typed(T + 7_000, 'two'), typed(T + 10_000, 'one')],
      [...START, begins(T + 10_000), took(T + 10_050, 'one')], { lost: true }],
    ['one held behind an answer whose own turn it is', [GO, typed(T + 6_000, '> Which?\n\nThis'), typed(T + 7_000, 'two'), typed(T + 10_000, '> Which?\n\nThis')],
      [...START, begins(T + 10_000), took(T + 10_050, '<send_user_message_question_reply>[{"answer":"This","question":"Which?"}]</send_user_message_question_reply>')], { lost: true }],
    ['none, once one that begins with a quote was sent as one with another', [GO, typed(T + 5_000, '> your words\n\nno'), typed(T + 6_000, 'two'), typed(T + 10_000, '> your words\n\nno\ntwo')],
      [...START, begins(T + 10_000), took(T + 10_050, '> your words\n\nno\ntwo')], { messages: [] }],
    ['none, once a turn began at rest after such a one was back in the box', [GO, typed(T + 5_000, '> your words\n\nno'), typed(T + 20_000, 'two')],
      [...START, stops(T + 9_000), begins(T + 20_000), took(T + 20_050, 'two')], { messages: [] }],
    ['one held to the end of a turn, whose second line came late', [GO, typed(T + 5_000, 'one'), typed(T + 12_000, 'one')], [...START, begins(T + 10_800), took(T + 10_900, 'one')], { lost: true }],
    ['one held beside that one, and not sent with it', [GO, typed(T + 5_000, 'one'), typed(T + 7_000, 'two')], [...START, begins(T + 10_800), took(T + 10_900, 'one')], { lost: true }],
    ['one that has the words of an answer in it', [GO, typed(T + 5_000, 'step 1 again'), typed(T + 6_000, '> Which?\n\n1')], [...START, took(T + 7_000, '<send_user_message_question_reply>[{"answer":"1","question":"Which?"}]</send_user_message_question_reply>')], { lost: true }],
    ['one that has the words of an answer in it, behind that answer', [GO, typed(T + 5_000, '> Which?\n\n1'), typed(T + 6_000, 'step 1 again'), typed(T + 10_000, '> Which?\n\n1')],
      [...START, begins(T + 10_000), took(T + 10_050, '<send_user_message_question_reply>[{"answer":"1","question":"Which?"}]</send_user_message_question_reply>')], { lost: true }],
    ['an answer behind another with the same words', [GO, typed(T + 5_000, '> A?\n\nyes'), typed(T + 6_000, '> B?\n\nyes'), typed(T + 10_000, '> A?\n\nyes')],
      [...START, begins(T + 10_000), took(T + 10_050, '<send_user_message_question_reply>[{"answer":"yes","question":"A?"}]</send_user_message_question_reply>')], { lost: true }],
    ['one behind an answer, with words the one sent has too', [GO, typed(T + 5_000, 'do\nok'), typed(T + 6_000, '> Which?\n\n1'), typed(T + 7_000, 'ok'), typed(T + 10_000, 'do\nok'), typed(T + 20_000, '> Which?\n\n1')],
      [...START, begins(T + 10_000), took(T + 10_050, 'do\nok'), begins(T + 20_000), took(T + 20_050, '<send_user_message_question_reply>[{"answer":"1","question":"Which?"}]</send_user_message_question_reply>')], { lost: true }],
    ['one behind an answer, those before it all with mentions', [GO, typed(T + 4_000, 'use [$s](/p) now'), typed(T + 5_000, 'then [$t](/p)'), typed(T + 6_000, '> Which?\n\n1'), typed(T + 7_000, 'two'),
      typed(T + 10_000, 'use [$s](/p) now\nthen [$t](/p)')], [...START, begins(T + 10_000), took(T + 10_050, 'use [$s](/p) now\nthen [$t](/p)')], { lost: true }],
    ['the same words twice, both lines late', [GO, typed(T + 3_000, 'one'), typed(T + 23_000, 'one')], [...START, took(T + 50, 'one'), begins(T + 20_000), took(T + 20_100, 'one')], { lost: true }],
    ['one sent by a stop within its second, whose second line came late', [GO, typed(T + 8_000, 'one'), typed(T + 11_000, 'one')], [...START, stops(T + 8_500), begins(T + 8_600), took(T + 8_700, 'one')], { lost: true }],
    ['one typed just before a turn ended, whose second line came late', [GO, typed(T + 9_000, 'one'), typed(T + 12_000, 'one')], [...START, begins(T + 10_000), took(T + 10_050, 'one')], { lost: true }],
    // Codex starts a turn, then its MCP servers, compacts or runs the hooks, and only then writes the message down.
    ['one typed while the first turn was starting', [typed(T, 'go'), typed(T + 3_000, 'one')], [begins(T + 100), took(T + 6_000, 'go')], { messages: ['one'] }],
    ['those typed while a turn compacted first', [GO, typed(T + 20_000, 'next'), typed(T + 40_000, 'one'), typed(T + 60_000, 'two')], [...START, begins(T + 20_000), took(T + 80_000, 'next')], { messages: ['one', 'two'] }],
    ['one typed while the turn of one that was held was starting', [GO, typed(T + 5_000, 'next'), typed(T + 10_000, 'next'), typed(T + 12_000, 'one')], [...START, begins(T + 10_000), took(T + 16_000, 'next')], { messages: ['one'] }],
    ['one sent by a stop, whose second line came late', [GO, typed(T + 5_000, 'one'), typed(T + 12_000, 'one')], [...START, stops(T + 9_000), begins(T + 9_100), took(T + 9_200, 'one')], { lost: true }],
    ['the same words twice, the first line late', [GO, typed(T + 8_000, 'one'), typed(T + 20_000, 'one')], [...START, took(T + 5_000, 'one'), took(T + 21_000, 'one')], { lost: true }],
    ['none, once that answer and the one behind it had turns of their own',
      [GO, typed(T + 5_000, '> Which?\n\nThis'), typed(T + 7_000, 'two'), typed(T + 10_000, '> Which?\n\nThis'), typed(T + 20_000, 'two')],
      [...START, begins(T + 10_000), took(T + 10_050, '<send_user_message_question_reply>[{"answer":"This","question":"Which?"}]</send_user_message_question_reply>'),
        begins(T + 20_000), took(T + 20_050, 'two')], { messages: [] }],
    ['one after more than a thousand that were taken', [...Array.from({ length: 1_200 }, (_, i) => typed(T + i * 10_000, `message ${i}`)), typed(T + 12_000_000, 'one')],
      Array.from({ length: 1_200 }, (_, i) => [begins(T + i * 10_000), took(T + i * 10_000 + 50, `message ${i}`)]).flat(), { messages: ['one'] }],
    ['more than are followed', [GO, ...Array.from({ length: 1_001 }, () => typed(T + 5_000, 'x'))], START, { lost: true }],
  ])('%s', (_, entries, records, waiting) => { expect(waitingOf(entries, records)).toEqual(waiting) })

  // The service does fifteen others' work beside this.
  it.each([['names', '[$'], ['places', '[$a](']])('takes no time over a message of many beginnings of %s', (_, part) => {
    const words = part.repeat(200_000), began = performance.now()
    expect(waitingOf([GO, typed(T + 5_000, words)], [...START, took(T + 6_000, words)])).toEqual({ messages: [] })
    expect(performance.now() - began).toBeLessThan(1_000)
  })

  it('is in doubt where the conversation is not read from before it, until a turn begins', () => {
    const entries = [GO, typed(T + 5_000, 'one')].map((line) => typedIn(line, ID)!)
    const unread = new MessageQueue(entries)
    unread.unreadUntil(T + 2_000)
    expect(unread.waiting()).toEqual({ lost: true })
    const read = new MessageQueue(entries)
    read.unreadUntil(T + 2_000)
    for (const line of [begins(T + 5_000), took(T + 5_050, 'one')]) read.add(line)
    expect(read.waiting()).toEqual({ messages: [] })
  })
})
