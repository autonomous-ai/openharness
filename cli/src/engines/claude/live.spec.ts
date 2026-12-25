import { describe, expect, it } from 'vitest'
import { askingOver } from '../../lib/questionController.js'
import { live } from './live.js'

const at = (record: object, timestamp?: string) => JSON.stringify({ ...record, ...(timestamp === undefined ? {} : { timestamp }) })
const prompt = (text: string) => ({ type: 'user', message: { role: 'user', content: text } })
const answer = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }
const continuation = { type: 'attachment', attachment: { type: 'goal_status', met: false, condition: 'finish' } }
const duration = { type: 'system', subtype: 'turn_duration', durationMs: 1 }
const time = (iso: string) => Date.parse(iso)

describe('the Claude Code live parser', () => {
  // The core's turn rules compare a read with the hooks' own times (core/turns/turnHooks.ts).
  it('a read says when its record was written', () => {
    const parser = live.create({ engine: 'claude' })
    expect(parser.ingest(at(prompt('go'), '2026-11-17T01:02:03.000Z')).at).toBe(time('2026-11-17T01:02:03.000Z'))
    expect(parser.ingest(at(answer)).at).toBeUndefined()
    expect(parser.ingest(at(answer, 'soon')).at).toBeUndefined()
    expect(parser.ingest('not json').at).toBeUndefined()
  })

  // A paused `/goal` pass ends with `turn_duration` and no Stop follows it: the core must not hold that end for one.
  it('turn_duration on a continued pass ends the turn and is marked over; an end_turn is not', () => {
    const parser = live.create({ engine: 'claude' })
    parser.ingest(at(prompt('go')))
    const ended = parser.ingest(at(answer))
    expect(ended.events).toContainEqual({ type: 'turn_ended', payload: {} })
    expect(ended.over).toBeUndefined()
    expect(parser.ingest(at(duration)).over).toBeUndefined()
    parser.ingest(at(continuation))
    const over = parser.ingest(at(duration))
    expect(over.events).toEqual([{ type: 'turn_ended', payload: {} }])
    expect(over.over).toBe(true)
    expect(parser.ingest(at(prompt('next'))).over).toBeUndefined()
  })

  it('a turn\'s opening time is still its opening record\'s', () => {
    const parser = live.create({ engine: 'claude' })
    parser.ingest(at(prompt('go'), '2026-11-17T01:00:00.000Z'))
    parser.ingest(at(answer, '2026-11-17T01:00:05.000Z'))
    expect(parser.snapshot().openedAt).toBe(time('2026-11-17T01:00:00.000Z'))
    parser.ingest(at(prompt('next')))
    expect(parser.snapshot().openedAt).toBeUndefined()
  })
})

// An approval's id rests on it (lib/questionController.ts), so it has to read the same after a restart (#6147).
describe('which asking an approval of Claude Code is', () => {
  const START = '2026-12-24T01:00:00.000Z'
  const call = (id: string, name = 'Bash') => at({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input: { command: 'npm test' } }], stop_reason: 'tool_use' } }, START)
  const result = (id: string, more: object = {}) => at({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, ...more }, START)
  const go = (text = 'go', timestamp: string | undefined = START) => at(prompt(text), timestamp)
  const turnAfter = (...lines: string[]) => {
    const parser = live.create({ engine: 'claude' })
    for (const text of lines) parser.ingest(text)
    return parser.snapshot()
  }
  const asking = (...lines: string[]) => turnAfter(...lines).asking

  it('is its turn and the last call settled in it: a call that settles, yes or no, and a new turn make another', () => {
    const before = asking(go(), call('a'), result('a'))
    expect(before).toEqual(expect.any(String))
    expect(asking(go(), call('a'), result('a'), call('b'))).toBe(before)
    const settled = asking(go(), call('a'), result('a'), call('b'), result('b'))
    expect(settled).toEqual(expect.any(String))
    const others = [settled, asking(go()), asking(go('go', '2026-12-24T02:00:00.000Z')), asking(go(), call('c'), result('c'))]
    expect(new Set([before, ...others]).size).toBe(5)
  })

  it('is known in a turn read from its start with no call settled yet', () => {
    expect(asking(go())).toEqual(expect.any(String))
    expect(asking(go(), call('a'))).toBe(asking(go()))
  })

  // A fork's question is drawn word for word as its lead's, and its call is written in a transcript of its own (#6153).
  it('says whether that call is a question of the model\'s own', () => {
    const asks = (...lines: string[]) => turnAfter(...lines).question
    expect(asks(go(), call('q', 'AskUserQuestion'))).toBe(true)
    for (const lines of [[go()], [go(), call('a')], [go(), call('q', 'AskUserQuestion'), result('q')], [go(), call('q', 'AskUserQuestion'), result('q'), call('a')],
      [go(), call('q', 'AskUserQuestion'), call('a')]]) expect(asks(...lines)).toBeUndefined()
  })

  it('says the one call open in it, and none before it, past it, or beside another', () => {
    const open = (...lines: string[]) => turnAfter(...lines).call
    expect(open(go(), call('a'))).toBe('a')
    expect(open(go(), call('a'), result('a'), call('b'))).toBe('b')
    for (const lines of [[go()], [go(), call('a'), result('a')], [go(), call('a'), call('b')], [go(), call('a'), go('next')], [call('a')]]) expect(open(...lines)).toBeUndefined()
    const [asked, beside] = [turnAfter(go(), call('a'), result('a'), call('b')), turnAfter(go(), call('a'), result('a'), call('b'), call('c'), result('c'))]
    const over = (...lines: string[]) => askingOver(asked.asking!, asked.call, turnAfter(...lines).asking!)
    expect(askingOver(asked.asking!, asked.call, beside.asking!)).toBe(false)
    expect(over(go(), call('a'), result('a'), call('b'))).toBe(false)
    expect(over(go(), call('a'), result('a'), call('b'), result('b'))).toBe(true)
    expect(over(go('next', '2026-12-24T02:00:00.000Z'))).toBe(true)
    expect(askingOver(asked.asking!, undefined, beside.asking!)).toBe(false)
  })

  it('is not told before a turn opens, nor in one whose opening record says no time', () => {
    expect(asking()).toBeUndefined()
    expect(asking(result('a'))).toBeUndefined()
    expect(asking(at(prompt('go')))).toBeUndefined()
  })

  it('is not told once a record of the turn is cut, or a call or its result has no id or an endless one, until the next turn', () => {
    for (const line of ['{"type":"user","mess', '42', result(''), call(''), result('x'.repeat(200))]) {
      expect(asking(go(), line, call('a'), result('a')), line.slice(0, 20)).toBeUndefined()
      expect(asking(go(), line, go('next')), line.slice(0, 20)).toEqual(expect.any(String))
    }
    expect(asking(go(), '')).toBe(asking(go()))
  })

  it('is not told while two calls are open: the first one answered settles nothing before the second asks', () => {
    expect(asking(go(), call('a'), call('b'))).toBeUndefined()
    expect(asking(go(), call('a'), call('b'), result('a'))).toEqual(expect.any(String))
  })

  // What a subagent asks for says so on the screen (engines/claude/screen.ts), so the lead's records are the lead's alone.
  it.each(['Agent', 'Task'])('is told in a turn a subagent worked in, once its call settled (%s)', (tool) => {
    expect(turnAfter(go(), call('s', tool))).not.toHaveProperty('asking')
    expect(turnAfter(go(), call('s', tool))).not.toHaveProperty('call')
    const worked = asking(go(), call('s', tool), result('s', { toolUseResult: { status: 'completed', agentId: 'x' } }))
    expect(worked).toEqual(expect.any(String))
    expect(worked).not.toBe(asking(go()))
    // An error is told as text: it ended too.
    expect(asking(go(), call('s', tool), result('s', { toolUseResult: 'Error: refused' }))).toBe(worked)
  })

  it.each(['async_launched', 'teammate_spawned'])('is told while one runs on past its call (%s), with no end of it read', (status) => {
    const launched = [go(), call('s', 'Agent'), result('s', { toolUseResult: { status, agentId: 'x' } })]
    expect(turnAfter(...launched, call('a'))).toMatchObject({ asking: expect.any(String), call: 'a' })
    expect(turnAfter(...launched, go('next', '2026-12-24T02:00:00.000Z'), call('a'))).toMatchObject({ asking: expect.any(String), call: 'a' })
  })

  // A reader started again reads its turn from its start, and nothing of the turns before.
  it('is the same read from its own turn\'s start as from the launch\'s', () => {
    const next = [go('next', '2026-12-24T02:00:00.000Z'), call('a'), result('a'), call('b')]
    const again = turnAfter(...next)
    expect(again.asking).toEqual(expect.any(String))
    expect(turnAfter(go(), call('s', 'Agent'), result('s', { toolUseResult: { status: 'async_launched', agentId: 'x' } }), ...next))
      .toMatchObject({ asking: again.asking, call: 'b' })
  })
})
