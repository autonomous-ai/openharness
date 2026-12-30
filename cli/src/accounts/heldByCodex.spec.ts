import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { heldByCodex } from './heldByCodex.js'

const ID = '01a20001-1111-7222-8333-444455556666', BEGAN = Date.parse('2026-12-29T03:00:00Z'), NEXT = BEGAN + 60_000
const typed = (at: number, text: string): string => JSON.stringify({ session_id: ID, ts: Math.floor(at / 1000), text })
const event = (at: number, payload: object): string => JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload })
const turn = (at: number, message: string): string[] => [event(at, { type: 'task_started', turn_id: 't' }), event(at + 50, { type: 'user_message', message })]

let home: string, path: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'held-codex-')); path = join(home, 'rollout.jsonl') })
afterEach(() => { rmSync(home, { recursive: true, force: true }) })
const write = (history: string[], conversation: string[]): void => {
  writeFileSync(join(home, 'history.jsonl'), history.map((each) => `${each}\n`).join(''))
  writeFileSync(path, conversation.map((each) => `${each}\n`).join(''))
}
const exact = (at: number) => ({ from: at, to: at }), onMac = (at: number) => ({ from: at, to: at + 1_000 })

// What an engine and the one after it were sent is told apart by the seconds they started in (#6398).
describe('the messages that a Codex still held', () => {
  it.each([['Mac', onMac], ['Linux or Windows', exact]])('are each read once, by the engine that had them: %s', async (_, start) => {
    write([typed(BEGAN - 5_000, 'before'), typed(BEGAN + 5_000, 'go on'), typed(BEGAN + 9_000, 'one'), typed(NEXT, 'in that second'),
      typed(NEXT + 4_000, 'and this'), typed(NEXT + 9_000, 'two'), typed(NEXT + 30_000, 'the next one has it')],
    [...turn(BEGAN + 5_000, 'go on'), ...turn(NEXT + 4_000, 'and this')])
    expect(await heldByCodex(home, { id: ID, path }, start(BEGAN), start(NEXT))).toEqual({ messages: ['one', 'in that second'] })
    expect(await heldByCodex(home, { id: ID, path }, start(NEXT), start(NEXT + 30_000 - 5_000), true)).toEqual({ messages: ['two'] })
  })

  // A message held through the restart is typed into the next engine at once, in the second it started, which is all that the
  // history says of it; its turn can begin in the one after (#6398).
  describe('typed in the second the next engine started', () => {
    const at = NEXT + 940, held = (options?: Parameters<typeof heldByCodex>[5]) => heldByCodex(home, { id: ID, path }, exact(BEGAN), exact(NEXT + 440), false, options)
    const old = [typed(BEGAN + 5_000, 'go on'), typed(BEGAN + 9_000, 'one')]

    it.each([['at once', NEXT + 1_280], ['a minute later', NEXT + 60_000]])('is not sent again where a turn took it %s', async (_, taken) => {
      write([...old, typed(at, 'pear')], [...turn(BEGAN + 5_000, 'go on'), ...turn(taken, 'pear')])
      expect(await held()).toEqual({ messages: ['one'] })
      expect(await held({ nextRuns: true })).toEqual({ messages: ['one'] })
    })

    it('is not sent again where it went with others', async () => {
      write([typed(at, 'pear'), typed(at, 'plum'), typed(NEXT + 9_000, 'fig'), typed(NEXT + 20_000, 'pear\nplum\nfig')], turn(NEXT + 20_000, 'pear\nplum\nfig'))
      expect(await held()).toEqual({ messages: [] })
    })

    it('waits still where the turns since took others, and twice where it was typed twice and taken once', async () => {
      write([...old, typed(at, 'pear'), typed(NEXT + 5_000, 'fig')], [...turn(BEGAN + 5_000, 'go on'), ...turn(NEXT + 5_000, 'fig')])
      expect(await held()).toEqual({ messages: ['one', 'pear'] })
      write([typed(at, 'pear'), typed(at, 'pear')], turn(NEXT + 1_280, 'pear'))
      expect(await held()).toEqual({ messages: ['pear'] })
    })

    it('is lost where the same was typed later, and taken: whose it was is not known', async () => {
      write([typed(at, 'pear'), typed(NEXT + 9_000, 'pear')], turn(NEXT + 9_000, 'pear'))
      expect(await held()).toEqual({ lost: true })
    })

    it('is lost where the next engine still runs and can hold it itself, and waits where that one has had no turn', async () => {
      write([typed(at, 'pear')], [event(NEXT + 5_000, { type: 'task_started', turn_id: 't' })])
      expect(await held({ nextRuns: true })).toEqual({ lost: true })
      expect(await held()).toEqual({ messages: ['pear'] })
      write([typed(at, 'pear')], [event(NEXT + 990, { type: 'task_started', turn_id: 't' })])
      expect(await held({ nextRuns: true })).toEqual({ lost: true })
      write([typed(at, 'pear')], turn(BEGAN + 5_000, 'go on'))
      expect(await held({ nextRuns: true })).toEqual({ messages: ['pear'] })
    })
  })

  it('are all those to the end where no engine followed', async () => {
    write([typed(BEGAN + 5_000, 'go on'), typed(NEXT + 90_000, 'one')], turn(BEGAN + 5_000, 'go on'))
    expect(await heldByCodex(home, { id: ID, path }, exact(BEGAN), null)).toEqual({ messages: ['one'] })
  })

  it.each([['its own start', exact(NaN), exact(NEXT)], ["the next one's start", exact(BEGAN), exact(NaN)]])('are lost where %s is not known, if one waits', async (_, start, next) => {
    write([typed(BEGAN + 5_000, 'go on'), typed(BEGAN + 9_000, 'one')], turn(BEGAN + 5_000, 'go on'))
    expect(await heldByCodex(home, { id: ID, path }, start, next)).toEqual({ lost: true })
    write([typed(BEGAN + 5_000, 'go on')], turn(BEGAN + 5_000, 'go on'))
    expect(await heldByCodex(home, { id: ID, path }, start, next)).toEqual({ messages: [] })
  })

  it('are none where Codex keeps no history, or none of this conversation', async () => {
    writeFileSync(path, turn(BEGAN + 5_000, 'go on').join('\n'))
    expect(await heldByCodex(home, { id: ID, path }, exact(BEGAN), exact(NEXT))).toEqual({ messages: [] })
    write([typed(BEGAN + 9_000, 'one').replace(ID, ID.replace('6666', '7777'))], turn(BEGAN + 5_000, 'go on'))
    expect(await heldByCodex(home, { id: ID, path }, exact(BEGAN), exact(NEXT))).toEqual({ messages: [] })
  })

  it('are lost where the conversation is gone, and more than are followed', async () => {
    write([typed(BEGAN + 9_000, 'one')], [])
    rmSync(path)
    expect(await heldByCodex(home, { id: ID, path }, exact(BEGAN), exact(NEXT))).toEqual({ lost: true })
    write(Array.from({ length: 1_001 }, () => typed(BEGAN + 9_000, 'x')), turn(BEGAN + 5_000, 'go on'))
    expect(await heldByCodex(home, { id: ID, path }, exact(BEGAN), exact(NEXT))).toEqual({ lost: true })
  })

  // 64 MiB of it are read, from its end: what began the turn can be further back.
  it('are lost where the conversation is not read back to them, and not where a turn began since', async () => {
    write([typed(BEGAN + 5_000, 'go on'), typed(BEGAN + 9_000, 'one')], turn(BEGAN + 5_000, 'go on'))
    const filler = `${JSON.stringify({ timestamp: new Date(BEGAN + 10_000).toISOString(), type: 'response_item', payload: { text: 'x'.repeat(1_000_000) } })}\n`
    for (let i = 0; i < 68; i++) appendFileSync(path, filler)
    expect(await heldByCodex(home, { id: ID, path }, exact(BEGAN), exact(NEXT))).toEqual({ lost: true })
    appendFileSync(path, `${turn(BEGAN + 20_000, 'one').join('\n')}\n`)
    appendFileSync(join(home, 'history.jsonl'), `${typed(BEGAN + 20_000, 'one')}\n${typed(BEGAN + 25_000, 'two')}\n`)
    expect(await heldByCodex(home, { id: ID, path }, exact(BEGAN), exact(NEXT))).toEqual({ messages: ['two'] })
  })

  it('rejects where the history can\'t be read', async () => {
    write([], [])
    rmSync(join(home, 'history.jsonl'))
    mkdirSync(join(home, 'history.jsonl'))
    await expect(heldByCodex(home, { id: ID, path }, exact(BEGAN), exact(NEXT))).rejects.toThrow()
  })
})
