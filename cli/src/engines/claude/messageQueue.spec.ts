import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Waiting } from '../kit/waitingMessages.js'
import { justStartedAt, MessageQueue } from './messageQueue.js'

/**
 * What still waited in Claude Code's own queue as its engine ended (#6398), read from its conversation's file: a record as a
 * message joins the queue and one as it leaves. These are the queue's records of real conversations of Claude Code 2.1.358,
 * with made-up words, one for each way a message can leave.
 */
const recorded: Record<string, string[]> = JSON.parse(readFileSync(new URL('./__fixtures__/message-queue-2.1.358.json', import.meta.url), 'utf8'))
const ONE = 'PLAIN queued one', TWO = 'PLAIN queued two'
const op = (operation: string, content?: string) => JSON.stringify({ type: 'queue-operation', operation, ...(content === undefined ? {} : { content }) })

function waitingMessages(lines: readonly string[]): Waiting {
  const queue = new MessageQueue()
  for (const line of lines) queue.add(line)
  return queue.waiting()
}

describe("the messages that wait in Claude Code's queue", () => {
  it.each<[string, string[]]>([
    ['waits', [ONE, TWO]],
    ['nextturn', []],
    ['intoturn', []],
    ['takenback', []],
    ['backagain', [`${ONE}\n${TWO}`]],
    ['removed', []],
    ['twins', ['PLAIN same words', 'PLAIN same words']],
    ['sixlines', [Array.from({ length: 6 }, (_, i) => `PLAIN six line ${i}`).join('\n')]],
    ['esc', []],
    ['sendnow', []],
    ['quickterm', [ONE]],
    ['quickkill', []],
    ['kill1s', [ONE]],
    // The engine's own notices take their place in the queue, and are never sent again.
    ['notice', []],
    ['noticewaits', [ONE]],
    ['noticelast', [ONE]],
    ['mixed', []],
    ['mixedheld', []],
  ])('as recorded: %s', (name, messages) => {
    expect(waitingMessages(recorded[name]!)).toEqual({ messages })
  })

  // Sent again it could do its work at another moment than was meant (#6398): it is not run, which is no message lost.
  it.each<[string, string[], string[]]>([
    ['alone, as recorded', recorded.slash!, []],
    ['between two messages', [op('enqueue', ONE), op('enqueue', '/model opus'), op('enqueue', TWO)], [ONE, TWO]],
  ])("are those beside a command of the engine's own, which is told of without its words: %s", (_, lines, messages) => {
    expect(waitingMessages(lines)).toEqual({ messages, command: true })
  })

  it("are lost with a picture, and a command of the engine's own that waits as well is told of", () => {
    for (const lines of [['/compact', 'look [Image #1]'], ['look [Image #1]', '/compact']]) {
      expect(waitingMessages(lines.map((words) => op('enqueue', words)))).toEqual({ lost: true, command: true })
    }
  })

  it('are whole with one that begins with the place of a file, and with a command that began', () => {
    expect(waitingMessages([op('enqueue', '/compact'), op('dequeue'), op('enqueue', '/tmp/build.log has the error')])).toEqual({ messages: ['/tmp/build.log has the error'] })
  })

  // A paste that is a command once its tag is off, a shell's, one after a blank: typed again each would run (#6398).
  it.each(['!touch /tmp/x', ' /compact', '\n/clear', '<pasted_content id="a8e0">\n/clear\n</pasted_content id="a8e0">', '<pasted_content id="a8e0">\n!ls\n</pasted_content id="a8e0">'])(
    'are none where a command waits as %j', (words) => {
      expect(waitingMessages([op('enqueue', words), op('enqueue', ONE)])).toEqual({ messages: [ONE], command: true })
    })

  // Only the person's own are sent again.
  it.each(['<cross-session-message from="a">\ndo it\n</cross-session-message>', '<agent-message from="a">x</agent-message>', '[Cross-session idle notice] x',
    '<teammate-message teammate_id="a">x</teammate-message>', '<channel source="a">x</channel>', '<system-reminder>x</system-reminder>', '<wake>x</wake>', '<relay from="a">x</relay>', '[scout] <agent-message from="a">x</agent-message>',
    '<pasted_content id="a8e0">\n<agent-message from="a">x</agent-message>\n</pasted_content id="a8e0">'])(
    'are lost, not sent, where one is marked as %j', (words) => {
      expect(waitingMessages([op('enqueue', ONE), op('enqueue', words)])).toEqual({ lost: true })
    })

  it("are the person's own where they begin with a tag of a page, or a teammate's as Harness typed it", () => {
    const own = ['<div> is not centred', '<h1 class="a"> too', '# Title', '[ab12 from Leader · Claude Code · Mac] go on']
    expect(waitingMessages(own.map((words) => op('enqueue', words)))).toEqual({ messages: own })
  })

  it('are lost where more waits than is followed, and those that left count for nothing', () => {
    expect(waitingMessages(Array.from({ length: 1_001 }, () => op('enqueue', ONE)))).toEqual({ lost: true })
    expect(waitingMessages([...Array.from({ length: 3 }, () => [op('enqueue', 'x'.repeat(2_000_000)), op('dequeue')]).flat(), op('enqueue', ONE)])).toEqual({ messages: [ONE] })
    expect(waitingMessages(Array.from({ length: 3 }, () => op('enqueue', 'x'.repeat(2_000_000))))).toEqual({ lost: true })
  })

  it('are lost at once where they are long, whatever they are made of', () => {
    const began = performance.now()
    expect(waitingMessages([op('enqueue', '<pasted_content id="a">\n'.repeat(40_000))])).toEqual({ lost: true })
    expect(performance.now() - began).toBeLessThan(500)
  })

  it("finds where an engine's own first notices can begin, in one pass", () => {
    const notice = '<task-notification>\n<task-id>a1</task-id>\n</task-notification>'
    const its = [op('enqueue', notice), op('dequeue')]
    expect(justStartedAt([])).toBe(0)
    expect(justStartedAt(its)).toBe(0)
    expect(justStartedAt([op('enqueue', ONE), ...its, ...its])).toBe(1)
    expect(justStartedAt([op('enqueue', ONE), op('dequeue'), ...its])).toBe(2)
    expect(justStartedAt([op('dequeue'), op('enqueue', notice)])).toBe(1)
    expect(justStartedAt([...its, op('enqueue', ONE)])).toBe(3)
    const began = performance.now()
    expect(justStartedAt(Array.from({ length: 5_000 }, () => its).flat())).toBe(0)
    expect(performance.now() - began).toBeLessThan(500)
  })

  it('has the words of a shortened paste, without the tag around them', () => {
    const { messages } = waitingMessages(recorded.label!) as { messages: string[] }
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatch(/^PLAIN before \n\nPLAIN paste row 0\nPLAIN paste row 1\n/)
    expect(messages[0]).not.toContain('pasted_content')
  })

  it.each<[string, string[]]>([
    ['one with a picture, which the file has not', recorded.picture!],
    ['one that left and never joined', [op('enqueue', ONE), op('remove', TWO)]],
    ['a turn begun from an empty queue', [op('dequeue')]],
    ['a way to leave that is not known', [op('enqueue', ONE), op('promote', ONE)]],
    ['one without its words', [op('enqueue')]],
    ['a line cut off', [op('enqueue', ONE), op('enqueue', TWO).slice(0, -9)]],
  ])('are lost, all of them, with %s', (_what, lines) => {
    expect(waitingMessages(lines)).toEqual({ lost: true })
  })

  it('are none in a conversation with no queue, whatever its words say', () => {
    expect(waitingMessages([JSON.stringify({ type: 'user', message: { role: 'user', content: op('enqueue', ONE) } })])).toEqual({ messages: [] })
  })
})
