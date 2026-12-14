import { describe, expect, it } from 'vitest'
import { HourlyCounts } from './hourlyCounts.js'
import { REPLY_COUNTS, REPLY_RECORD_AGE_MS, REPLY_RECORDS_MAX, ReplyRoutes } from './replyRoutes.js'

const MIN = 60_000

// Reply types are literals here, not relayFrames.ts's helpers: importing a core file would make this a core spec.
function setup() {
  let t = 0
  const lines: string[] = []
  const counts = new HourlyCounts('[relay] replies hour', REPLY_COUNTS, () => t, (line) => lines.push(line))
  const routes = new ReplyRoutes<string>(counts, () => t)
  return { routes, lines, at: (ms: number) => { t = ms } }
}

describe('ReplyRoutes', () => {
  it('routes a reply to the client that asked, then forgets it', () => {
    const { routes } = setup()
    routes.record('a', 'agent_messages', 'r1')
    expect(routes.route('agent_messages_result', 'r1')).toEqual({ kind: 'to', clients: ['a'] })
    expect(routes.route('agent_messages_result', 'r1')).toEqual({ kind: 'all' })
    expect(routes.size).toBe(0)
  })

  it('answers a terminal open by terminal_ready or terminal_error, and the plate by pair_plate', () => {
    const { routes } = setup()
    routes.record('a', 'terminal_open', 't1')
    routes.record('a', 'terminal_open', 't2')
    routes.record('a', 'pair_plate_get', 'p')
    expect(routes.route('terminal_ready', 't1')).toEqual({ kind: 'to', clients: ['a'] })
    expect(routes.route('terminal_error', 't1')).toEqual({ kind: 'all' })
    expect(routes.route('terminal_error', 't2')).toEqual({ kind: 'to', clients: ['a'] })
    expect(routes.route('pair_plate_get_result', 'p')).toEqual({ kind: 'all' })
    expect(routes.route('pair_plate', 'p')).toEqual({ kind: 'to', clients: ['a'] })
    expect(routes.size).toBe(0)
  })

  it('a frame of another type with a recorded id goes to every client and keeps the record', () => {
    const { routes } = setup()
    routes.record('tui', 'question_response', 'q')
    expect(routes.route('commander_question_close', 'q')).toEqual({ kind: 'all' })
    expect(routes.route('question_response_result', 'q')).toEqual({ kind: 'to', clients: ['tui'] })
  })

  it('two clients that sent one id both get its reply', () => {
    const { routes } = setup()
    routes.record('a', 'agents_list', 'r')
    routes.record('b', 'agents_list', 'r')
    expect(routes.size).toBe(1)
    expect(routes.route('agents_list_result', 'r')).toEqual({ kind: 'to', clients: ['a', 'b'] })
  })

  it('a reply whose asker left is dropped; one another client also asked goes to that one', () => {
    const { routes } = setup()
    routes.record('a', 'agent_messages', 'only-a')
    routes.record('a', 'agent_messages', 'both')
    routes.record('b', 'agent_messages', 'both')
    routes.left('a')
    expect(routes.size).toBe(2)
    expect(routes.route('agent_messages_result', 'only-a')).toEqual({ kind: 'drop' })
    expect(routes.route('agent_messages_result', 'both')).toEqual({ kind: 'to', clients: ['b'] })
    expect(routes.size).toBe(0)
  })

  it('holds 1,024 records, the oldest dropped first', () => {
    const { routes, at } = setup()
    for (let i = 0; i <= REPLY_RECORDS_MAX; i++) routes.record('a', 'agents_list', `r${i}`)
    expect(routes.size).toBe(REPLY_RECORDS_MAX)
    expect(routes.route('agents_list_result', 'r0')).toEqual({ kind: 'all' })
    expect(routes.route('agents_list_result', 'r1')).toEqual({ kind: 'to', clients: ['a'] })

    // The same id again is the newest record, so the cap drops another first.
    routes.record('a', 'agents_list', 'r2')
    routes.record('a', 'agents_list', 'x1')
    routes.record('a', 'agents_list', 'x2')
    expect(routes.route('agents_list_result', 'r3')).toEqual({ kind: 'all' })
    expect(routes.route('agents_list_result', 'r2')).toEqual({ kind: 'to', clients: ['a'] })

    // At 10 minutes a record is dropped when the next is recorded, an asker-gone one too.
    const aged = setup()
    aged.routes.record('a', 'agent_messages', 'old')
    aged.routes.record('b', 'agent_messages', 'gone')
    aged.routes.left('b')
    aged.at(REPLY_RECORD_AGE_MS - 1)
    aged.routes.record('a', 'agent_messages', 'young')
    expect(aged.routes.size).toBe(3)
    aged.at(REPLY_RECORD_AGE_MS)
    aged.routes.record('a', 'agent_messages', 'next')
    expect(aged.routes.size).toBe(2)
    expect(aged.routes.route('agent_messages_result', 'old')).toEqual({ kind: 'all' })
    expect(aged.routes.route('agent_messages_result', 'gone')).toEqual({ kind: 'all' })
    expect(aged.routes.route('agent_messages_result', 'young')).toEqual({ kind: 'to', clients: ['a'] })
  })

  it('a client that floods the records pushes out only its own', () => {
    const { routes } = setup()
    routes.record('a', 'agent_messages', 'a1')
    for (let i = 0; i <= REPLY_RECORDS_MAX; i++) routes.record('b', 'agents_list', `b${i}`)
    expect(routes.size).toBe(REPLY_RECORDS_MAX)
    expect(routes.route('agents_list_result', 'b0')).toEqual({ kind: 'all' })
    expect(routes.route('agent_messages_result', 'a1')).toEqual({ kind: 'to', clients: ['a'] })

    // The records full of b's before a asks: a's own still records, and b's oldest goes.
    routes.record('b', 'agents_list', 'b-more')
    routes.record('a', 'agent_messages', 'a2')
    expect(routes.size).toBe(REPLY_RECORDS_MAX)
    expect(routes.route('agent_messages_result', 'a2')).toEqual({ kind: 'to', clients: ['a'] })

    // A flooder that left: its asker-gone records go before a's.
    const gone = setup()
    gone.routes.record('a', 'agent_messages', 'a1')
    for (let i = 0; i < REPLY_RECORDS_MAX; i++) gone.routes.record('b', 'agents_list', `b${i}`)
    gone.routes.left('b')
    gone.routes.record('a', 'agent_messages', 'a2')
    expect(gone.routes.size).toBe(REPLY_RECORDS_MAX)
    expect(gone.routes.route('agent_messages_result', 'a1')).toEqual({ kind: 'to', clients: ['a'] })
    expect(gone.routes.route('agent_messages_result', 'a2')).toEqual({ kind: 'to', clients: ['a'] })
  })

  it('records an id of at most 128 characters, and a type of at most 64', () => {
    const { routes } = setup()
    routes.record('a', 'agents_list', 'i'.repeat(129))
    routes.record('a', 't'.repeat(65), 'long-type')
    expect(routes.size).toBe(0)
    expect(routes.route('agents_list_result', 'i'.repeat(129))).toEqual({ kind: 'all' })

    routes.record('a', 'agents_list', 'i'.repeat(128))
    routes.record('a', 't'.repeat(64), 'type-64')
    expect(routes.route('agents_list_result', 'i'.repeat(128))).toEqual({ kind: 'to', clients: ['a'] })
    expect(routes.route(`${'t'.repeat(64)}_result`, 'type-64')).toEqual({ kind: 'to', clients: ['a'] })
  })

  it('a record holds at most the 3 reply types of a terminal open', () => {
    const { routes } = setup()
    for (let i = 0; i < 100; i++) routes.record('a', `kind${i}`, 'same')
    expect(routes.route('kind3_result', 'same')).toEqual({ kind: 'all' })
    expect(routes.route('kind99_result', 'same')).toEqual({ kind: 'all' })
    expect(routes.route('kind2_result', 'same')).toEqual({ kind: 'to', clients: ['a'] })
  })

  it('counts each outcome', () => {
    const { routes, lines, at } = setup()
    routes.record('a', 'agent_messages', 'routed')
    routes.route('agent_messages_result', 'routed')
    routes.record('a', 'agent_messages', 'gone')
    routes.left('a')
    routes.route('agent_messages_result', 'gone')
    routes.record('b', 'agents_list', 'evicted')
    at(10 * MIN)
    routes.record('b', 'agents_list', 'kept')
    routes.route('x_result', 'unknown')
    routes.route('agent_created', undefined)
    routes.route('commander_question_close', 'q')
    expect(lines).toEqual([])

    at(60 * MIN)
    routes.route('y_result', 'next-hour')
    expect(lines).toEqual(['[relay] replies hour · mins=60 · routed=1 unrecorded=1 gone=1 evicted=1'])
  })
})
