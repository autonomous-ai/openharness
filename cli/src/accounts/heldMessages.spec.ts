import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentView } from '../core/api.js'
import { heldMessages, startOf } from './heldMessages.js'

const BEGAN = Date.parse('2026-12-29T03:00:00Z'), SECOND = BEGAN + 60_000
const NOTICE = '<task-notification>\n<task-id>a1</task-id>\n</task-notification>'
const op = (at: number, operation: string, content?: string): string =>
  JSON.stringify({ type: 'queue-operation', operation, timestamp: new Date(at).toISOString(), ...(content === undefined ? {} : { content }) })
const row = (its: object | null): AgentView => ({ processIdentity: its && { pid: 7, executable: 'claude', ...its } }) as unknown as AgentView

let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'held-messages-')) })
afterEach(() => { rmSync(folder, { recursive: true, force: true }) })
const held = (next: { from: number; to: number } | null, ...lines: string[]) => {
  const path = join(folder, 'session.jsonl')
  writeFileSync(path, `${lines.join('\n')}\n`)
  return heldMessages(path, { from: BEGAN, to: BEGAN }, next)
}

// A message can begin a turn on the engine a person's Now brought back, and that one is ended too (#6398).
describe('the messages of an engine that followed one the same switch ended', () => {
  const second = { from: SECOND, to: SECOND + 1_000 }, after = { from: SECOND + 30_000, to: SECOND + 31_000 }
  const own = [op(SECOND + 600, 'enqueue', NOTICE), op(SECOND + 610, 'dequeue')]
  const both = async (...lines: string[]) => {
    const first = await held(second, ...lines)
    return [first, await heldMessages(join(folder, 'session.jsonl'), second, after, true)]
  }
  it.each<[string, string[], string[], string[]]>([
    ['one each', [op(SECOND - 5_000, 'enqueue', 'one'), op(SECOND + 5_000, 'enqueue', 'two')], ['one'], ['two']],
    ['the first one\'s, in the second the next one started in', [op(SECOND + 100, 'enqueue', 'one'), ...own], ['one'], []],
    ["the first one's, and the next one's beside its own notices", [op(SECOND + 100, 'enqueue', 'one'), ...own, op(SECOND + 5_000, 'enqueue', 'two')], ['one'], ['two']],
    ['none', own, [], []],
  ])('are read once, by the engine that had them: %s', async (_what, lines, one, two) => {
    expect(await both(...lines)).toEqual([{ messages: one }, { messages: two }])
  })

  it('more records in that second than are held are not told apart', async () => {
    const [, its] = await both(...Array.from({ length: 10_001 }, () => op(SECOND + 100, 'enqueue', NOTICE)))
    expect(its).toEqual({ lost: true })
  })
})

describe('when an engine started', () => {
  it('is known to its second on a Mac, and exactly on Windows and Linux', () => {
    expect(startOf(row({ startMarker: 'Tue Dec 29 10:01:00 2026' }))).toEqual({ from: Date.parse('Tue Dec 29 10:01:00 2026'), to: Date.parse('Tue Dec 29 10:01:00 2026') + 1_000 })
    const windows = startOf(row({ startMarker: `w:${BigInt(SECOND + 345 + 11_644_473_600_000) * 10_000n}` }))
    expect(windows).toEqual({ from: SECOND + 345, to: SECOND + 345 })
    const linux = startOf(row({ startMarker: 'Tue Dec 29 10:01:00 2026', startTicks: 100 }))
    expect(linux.from).toBe(linux.to)
  })

  it('is not known where its ticks lie ahead, as in a container that counts its own uptime', () => {
    expect(startOf(row({ startMarker: 'Tue Dec 29 10:01:00 2026', startTicks: 1e12 })).from).toBeNaN()
  })

  it('is not known without its process, or with a start nobody can read', () => {
    for (const its of [null, { startMarker: 'unknown' }]) expect(startOf(row(its))).toEqual({ from: NaN, to: NaN })
  })
})

// The old engine is stopped and the next one started in one second, which is all a Mac says of it (#6398).
describe('the messages that waited, in the second the next engine started', () => {
  const second = { from: SECOND, to: SECOND + 1_000 }
  const notices = [op(SECOND + 600, 'enqueue', NOTICE), op(SECOND + 610, 'dequeue')]
  it.each<[string, string[], string[]]>([
    ['one of before it, and none in it', [op(SECOND - 5_000, 'enqueue', 'one')], ['one']],
    ['one that came in it', [op(SECOND + 100, 'enqueue', 'one')], ['one']],
    ["one of before it, and the next engine's own notices", [op(SECOND - 5_000, 'enqueue', 'one'), ...notices], ['one']],
    ["one that came in it, and the next engine's own notices", [op(SECOND - 5_000, 'enqueue', 'one'), op(SECOND + 100, 'enqueue', 'two'), ...notices, ...notices], ['one', 'two']],
    ['one that began in it, and one behind it', [op(SECOND - 5_000, 'enqueue', 'one'), op(SECOND + 100, 'enqueue', 'two'), op(SECOND + 200, 'dequeue')], ['two']],
    ['one of after it, which the next engine has', [op(SECOND - 5_000, 'enqueue', 'one'), op(SECOND + 1_000, 'enqueue', 'later')], ['one']],
  ])('%s', async (_what, lines, messages) => {
    expect(await held(second, ...lines)).toEqual({ messages })
  })

  // Held through the restart, it is typed as the next engine has only just started, and can begin there a second later: sent
  // again, it would be done twice.
  it.each(['dequeue', 'remove'])('one that came in it and left the queue after it (%s) is not sent again', async (left) => {
    expect(await held(second, op(SECOND - 5_000, 'enqueue', 'one'), op(SECOND + 900, 'enqueue', 'two'), op(SECOND + 1_300, 'dequeue'), op(SECOND + 1_400, left, 'two')))
      .toEqual({ lost: true })
  })

  // The old engine's: a notice of its own came, and the message before it began. The queue's records alone read as the next
  // engine's notice coming and going, with the message still waiting.
  const comes = op(SECOND + 100, 'enqueue', NOTICE), begins = op(SECOND + 110, 'dequeue')
  const said = (at: number, its: object): string => JSON.stringify({ ...its, timestamp: new Date(at).toISOString() })
  const user = (content: string, at = SECOND + 120): string => said(at, { type: 'user', message: { role: 'user', content } })
  const paste = (words: string): string => `<pasted_content id="a1">\n${words}\n</pasted_content id="a1">`
  it.each<[string, string, string[]]>([
    ['began', 'one', [comes, begins, user('one')]],
    ['began, as a paste', paste('one'), [comes, begins, user(paste('one'))]],
    ['began, with a paste in it', `one\n${paste('two')}`, [comes, begins, user(paste('one\ntwo'))]],
    ['began, with other breaks around it', `\n\n${paste('one')}\n`, [comes, begins, user(paste('one'))]],
    ['began, as a list of texts', 'one', [comes, begins, said(SECOND + 120, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'one' }] } })]],
    ['was taken into the turn', 'one', [comes, op(SECOND + 110, 'remove', 'one'), said(SECOND + 120, { type: 'attachment', attachment: { type: 'queued_command', prompt: 'one' } })]],
  ])('are lost, and never sent twice, where one %s in it', async (_what, words, lines) => {
    expect(await held(second, op(SECOND - 5_000, 'enqueue', words), op(SECOND - 4_000, 'enqueue', 'last'), ...lines)).toEqual({ lost: true })
  })

  it('are sent again where the file has none of them as begun in it', async () => {
    const one = op(SECOND - 5_000, 'enqueue', 'one')
    expect(await held(second, user('one', SECOND - 9_000), one, comes, begins)).toEqual({ messages: ['one'] })
    expect(await held(second, one, comes, begins, user(NOTICE), user('one', SECOND + 1_000))).toEqual({ messages: ['one'] })
  })

  // Its tags are looked for in no text longer than one that is sent again: with none closed, that takes seconds.
  it('are told as soon beside a long text of that second', async () => {
    const long = user('<pasted_content id="a1">\n'.repeat(30_000)), from = performance.now()
    expect(await held(second, op(SECOND - 5_000, 'enqueue', 'one'), long)).toEqual({ messages: ['one'] })
    expect(performance.now() - from).toBeLessThan(3_000)
  })

  it('are read to the very start where that is known', async () => {
    const at = SECOND + 300, lines = [op(at - 1, 'enqueue', 'one'), op(at, 'enqueue', 'its own'), op(at + 1, 'dequeue')]
    expect(await held({ from: at, to: at }, ...lines)).toEqual({ messages: ['one'] })
  })

  // Days with many sub-agents: what left the queue counts for nothing.
  it('are told after more notices than may wait at once', async () => {
    const long = `${NOTICE}${'x'.repeat(100_000)}`
    const left = Array.from({ length: 50 }, () => [op(BEGAN + 1, 'enqueue', long), op(BEGAN + 2, 'dequeue')]).flat()
    const many = Array.from({ length: 6_000 }, () => [op(BEGAN + 3, 'enqueue', NOTICE), op(BEGAN + 4, 'remove', NOTICE)]).flat()
    expect(await held(second, ...left, ...many, op(BEGAN + 5, 'enqueue', 'one'))).toEqual({ messages: ['one'] })
  })

  it('are all of them where no engine followed', async () => {
    expect(await held(null, op(SECOND, 'enqueue', 'one'), op(SECOND + 90_000, 'enqueue', 'two'))).toEqual({ messages: ['one', 'two'] })
  })

  it("are none, and none is said to be lost, where the start of the next engine is not known and nothing waits but notices", async () => {
    expect(await held({ from: NaN, to: NaN }, op(SECOND, 'enqueue', 'one'), op(SECOND + 1, 'dequeue'), ...notices)).toEqual({ messages: [] })
  })

  // A picture's line, say. One from before the engine that ended is none of its queue's.
  it('go by a line too long to read as by where it stands', async () => {
    const long = JSON.stringify({ type: 'user', content: 'x'.repeat(1_100_000), timestamp: new Date(BEGAN - 60_000).toISOString() })
    const one = op(SECOND - 5_000, 'enqueue', 'one'), old = JSON.stringify({ type: 'user', timestamp: new Date(BEGAN - 30_000).toISOString() })
    expect(await held(second, long, old, one)).toEqual({ messages: ['one'] })
    expect(await held(second, old, long, one)).toEqual({ lost: true })
    expect(await held(second, old, one, long)).toEqual({ lost: true })
  })

  it("holds no line that only quotes the queue's records", async () => {
    const quote = JSON.stringify({ type: 'user', content: op(SECOND, 'dequeue') + 'x'.repeat(900_000), timestamp: new Date(BEGAN + 1_000).toISOString() })
    expect(await held(second, ...Array(6).fill(quote), op(SECOND - 5_000, 'enqueue', 'one'))).toEqual({ messages: ['one'] })
  })

  it('are lost, and said so, where the start of the next engine is not known', async () => {
    expect(await held({ from: NaN, to: NaN }, op(SECOND, 'enqueue', 'one'))).toEqual({ lost: true })
  })
})
