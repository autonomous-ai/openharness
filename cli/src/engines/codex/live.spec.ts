import { describe, expect, it } from 'vitest'
import { askingOver } from '../../lib/questionController.js'
import { live } from './live.js'

const line = (timestamp: string | undefined, payload: object) => JSON.stringify({ ...(timestamp ? { timestamp } : {}), type: 'event_msg', payload })
const time = (iso: string) => Date.parse(iso)

describe('the Codex live parser', () => {
  // A Stop or Interrupt Codex ran before the next turn's opening record is about the turn before it (kit/stopHook.ts).
  it('a read says when its record was written, and a turn when it opened', () => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    expect(parser.ingest(line('2026-11-17T01:02:03.000Z', { type: 'user_message', message: 'go' })).at).toBe(time('2026-11-17T01:02:03.000Z'))
    expect(parser.snapshot().openedAt).toBe(time('2026-11-17T01:02:03.000Z'))
    expect(parser.ingest(line('2026-11-17T01:02:09.000Z', { type: 'agent_message', message: 'working' })).at).toBe(time('2026-11-17T01:02:09.000Z'))
    expect(parser.snapshot().openedAt).toBe(time('2026-11-17T01:02:03.000Z'))
  })

  it('a record with no timestamp says none, and the turn it opens has no opening time', () => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    parser.ingest(line('2026-11-17T01:02:03.000Z', { type: 'user_message', message: 'one' }))
    expect(parser.ingest(line(undefined, { type: 'user_message', message: 'two' })).at).toBeUndefined()
    expect(parser.snapshot().openedAt).toBeUndefined()
    expect(parser.ingest(line('soon', { type: 'agent_message', message: 'x' })).at).toBeUndefined()
    expect(parser.ingest('not json').at).toBeUndefined()
  })

  // Codex runs its Stop and waits for it before it writes the end, and an errored or prompt-hook-stopped
  // turn ends the same with no Stop: the core must never hold a Codex end for one (facts-codex §5).
  // #6170: a turn the account's limit refused keeps its card but is not failed: the row's limit says Needs you.
  it('a turn its limit refused ends with no failure, by its kind or by its words', () => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    for (const [at, error] of [
      ['2026-11-17T01:02:04.000Z', { message: 'Usage limit reached', codex_error_info: 'usage_limit_exceeded' }],
      ['2026-11-17T01:02:06.000Z', { message: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Aug 5th, 2026 11:09 AM." }],
    ] as const) {
      parser.ingest(line(at, { type: 'user_message', message: 'go' }))
      const refused = parser.ingest(line(at, { type: 'task_complete', turn_id: at, error }))
      expect(refused.failure).toBe(error.message)
      expect(refused.events.at(-1)).toEqual({ type: 'turn_ended', payload: {} })
    }
  })

  it('every turn end is marked over: finished, errored, aborted, or closed by the next prompt', () => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    const opened = parser.ingest(line('2026-11-17T01:02:03.000Z', { type: 'user_message', message: 'go' }))
    expect(opened.over).toBeUndefined()
    expect(parser.ingest(line('2026-11-17T01:02:04.000Z', { type: 'agent_message', message: 'done' })).over).toBeUndefined()
    const finished = parser.ingest(line('2026-11-17T01:02:05.000Z', { type: 'task_complete', turn_id: 't1', last_agent_message: null }))
    expect(finished.events.at(-1)).toEqual({ type: 'turn_ended', payload: {} })
    expect(finished.over).toBe(true)

    parser.ingest(line('2026-11-17T01:02:06.000Z', { type: 'user_message', message: 'fail' }))
    const errored = parser.ingest(line('2026-11-17T01:02:07.000Z', { type: 'task_complete', turn_id: 't2', error: { message: 'stream disconnected before completion' } }))
    expect(errored.events.at(-1)).toEqual({ type: 'turn_ended', payload: { error: true } })
    expect(errored.over).toBe(true)

    parser.ingest(line('2026-11-17T01:02:08.000Z', { type: 'user_message', message: 'stop me' }))
    const aborted = parser.ingest(line('2026-11-17T01:02:09.000Z', { type: 'turn_aborted', reason: 'interrupted' }))
    expect(aborted.events.at(-1)).toEqual({ type: 'turn_ended', payload: { aborted: true } })
    expect(aborted.over).toBe(true)

    parser.ingest(line('2026-11-17T01:02:10.000Z', { type: 'user_message', message: 'left open' }))
    const next = parser.ingest(line('2026-11-17T01:02:11.000Z', { type: 'user_message', message: 'next' }))
    expect(next.events.map((event) => event.type)).toEqual(['turn_ended', 'turn_started'])
    expect(next.over).toBe(true)
  })

  it.each(['replaced', 'review_ended', 'budget_limited'])('a turn Codex ended for %s is a plain end, marked over', (reason) => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    parser.ingest(line('2026-11-17T01:02:03.000Z', { type: 'user_message', message: 'go' }))
    const ended = parser.ingest(line('2026-11-17T01:02:04.000Z', { type: 'turn_aborted', reason }))
    expect(ended.events.at(-1)).toEqual({ type: 'turn_ended', payload: {} })
    expect(ended.over).toBe(true)
  })

  it('an end read with no turn open ends nothing and is not marked', () => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    const stray = parser.ingest(line('2026-11-17T01:02:03.000Z', { type: 'task_complete', turn_id: 't0', last_agent_message: null }))
    expect(stray.events).toEqual([])
    expect(stray.over).toBeUndefined()
  })
})

// An approval's id rests on it (lib/questionController.ts), so it has to read the same after a restart (#6147).
describe('which asking an approval of Codex is', () => {
  const START = '2026-12-24T01:00:00.000Z'
  const item = (payload: object) => JSON.stringify({ timestamp: START, type: 'response_item', payload })
  const go = (message = 'go', timestamp: string | undefined = START) => line(timestamp, { type: 'user_message', message })
  const call = (id: string, name = 'exec_command') => item({ type: 'function_call', call_id: id, name, arguments: '{"cmd":"npm test"}' })
  const script = (id: string, input: string) => item({ type: 'custom_tool_call', call_id: id, name: 'exec', input })
  const output = (id: string, type = 'function_call_output') => item({ type, call_id: id, output: 'ok' })
  const turnAfter = (...lines: string[]) => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    for (const text of lines) parser.ingest(text)
    return parser.snapshot()
  }
  const asking = (...lines: string[]) => turnAfter(...lines).asking

  it('is its turn and the last call settled in it, one Codex shows nobody too', () => {
    const before = asking(go(), call('a'), output('a'))
    expect(before).toEqual(expect.any(String))
    expect(asking(go(), call('a'), output('a'), call('b'))).toBe(before)
    const settled = asking(go(), call('a'), output('a'), call('b'), output('b'))
    const hidden = asking(go(), call('a'), output('a'), script('h', 'text(ALL_TOOLS.length)'), output('h', 'custom_tool_call_output'))
    expect(hidden).toEqual(expect.any(String))
    expect(new Set([before, settled, hidden, asking(go()), asking(go('go', '2026-12-24T02:00:00.000Z'))]).size).toBe(5)
  })

  it('says the one call open in it, and none before it, past it, or beside another', () => {
    const open = (...lines: string[]) => turnAfter(...lines).call
    expect(open(go(), call('a'))).toBe('a')
    expect(open(go(), call('a'), output('a'), call('b'))).toBe('b')
    for (const lines of [[go()], [go(), call('a'), output('a')], [go(), call('a'), call('b')], [go(), call('a'), go('next')], [call('a')]]) expect(open(...lines)).toBeUndefined()
    const [asked, beside] = [turnAfter(go(), call('a'), output('a'), call('b')), turnAfter(go(), call('a'), output('a'), call('b'), call('c'), output('c'))]
    const over = (...lines: string[]) => askingOver(asked.asking!, asked.call, turnAfter(...lines).asking!)
    expect(askingOver(asked.asking!, asked.call, beside.asking!)).toBe(false)
    expect(over(go(), call('a'), output('a'), call('b'))).toBe(false)
    expect(over(go(), call('a'), output('a'), call('b'), output('b'))).toBe(true)
    expect(over(go('next', '2026-12-24T02:00:00.000Z'))).toBe(true)
    expect(askingOver(asked.asking!, undefined, beside.asking!)).toBe(false)
  })

  it('is not told before a turn opens, with no opening time, past a cut record or a call with no id, nor while two calls are open', () => {
    expect(asking()).toBeUndefined()
    expect(asking(call('a'), output('a'))).toBeUndefined()
    expect(asking(line(undefined, { type: 'user_message', message: 'go' }))).toBeUndefined()
    expect(asking(go(), '{"type":"respo')).toBeUndefined()
    expect(asking(go(), output(''))).toBeUndefined()
    expect(asking(go(), call(''))).toBeUndefined()
    expect(asking(go(), call('a'), call('b'))).toBeUndefined()
    expect(asking(go(), '', call('a'))).toBe(asking(go()))
  })

  it('is not told while a script runs that can ask more than once; one that is a single call asks once', () => {
    const once = 'text(await tools.exec_command({cmd: "npm test"}))'
    expect(asking(go(), script('s', once))).toBe(asking(go()))
    const loop = 'for (const n of [1, 2]) await tools.exec_command({cmd: "npm test"})'
    expect(asking(go(), script('s', loop))).toBeUndefined()
    expect(asking(go(), script('s', loop), output('s', 'custom_tool_call_output'))).toEqual(expect.any(String))
  })

  it.each(['spawn_agent', 'send_message', 'wait_agent'])('is not told once a child is at work (%s), in later turns too: one outlives its turn', (tool) => {
    expect(asking(go(), call('s', tool))).toBeUndefined()
    expect(asking(go(), call('s', tool), output('s'), line(START, { type: 'task_complete', turn_id: 't' }), go('next'))).toBeUndefined()
  })
})
