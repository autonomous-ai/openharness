import { describe, expect, it } from 'vitest'
import { createToolWatches, TOOL_WATCH_MAX_AGENTS, TOOL_WATCHES_MAX } from './toolWatches.js'

function setup() {
  const sent: Array<{ connId: string; frame: Record<string, unknown> }> = []
  let open = true
  const watches = createToolWatches({ sendTo: (connId, frame) => { sent.push({ connId, frame }); return open } })
  return { watches, sent, close: () => { open = false } }
}

const activity = (agentId: string, state: string, type = 'agent_activity') =>
  ({ type, agentId, dbSessionId: `s-${agentId}`, payload: { agentId, sessionId: `s-${agentId}`, activity: { state, epoch: 'e', revision: 1, validForMs: 0 } } })
/** A prompt as the daemon sends it to its windows (core/turns/funnel.ts), its words included. */
const prompt = (agentId: string) => ({ type: 'user_message', agentId, dbSessionId: `s-${agentId}`,
  payload: { agentId, sessionId: `s-${agentId}`, content: 'PRIVATE', images: [{ media_type: 'image/png', data: 'PRIVATE' }], activity: { state: 'working' } } })

describe('a tool\'s watch on the harnesses it named', () => {
  it('is told every turn\'s end alike, idle again included, and never whose turn it was', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    // A turn the daemon started with a line of its own is marked so for the windows (core/turns/funnel.ts `subagent`).
    const quiet = { type: 'turn_ended', agentId: 'a', subagent: true, payload: { agentId: 'a', activity: { state: 'idle' } } }
    watches.tell(quiet)
    watches.tell({ type: 'turn_ended', agentId: 'a', payload: { agentId: 'a', activity: { state: 'idle' } } })
    expect(sent.map(({ frame }) => frame.payload)).toEqual([{ agentId: 'a', state: 'idle' }, { agentId: 'a', state: 'idle' }])
  })

  it('gets the state events of the harnesses it named, and nothing of any other', () => {
    const { watches, sent } = setup()
    expect(watches.watch('local:t', true, ['a', 'b'])).toEqual({ ok: true })
    watches.tell(activity('a', 'idle'))
    watches.tell(activity('other', 'idle'))
    watches.tell({ type: 'turn_ended', agentId: 'b', payload: { agentId: 'b', activity: { state: 'idle' }, outputTail: 'secret' } })
    watches.tell({ type: 'commander_question', agentId: 'a', payload: { requestId: 'q1', questions: [{ q: 'Delete it?' }] } })
    watches.tell({ type: 'commander_question_close', agentId: 'a', payload: { requestId: 'q1' } })
    watches.tell({ type: 'agent_deleted', payload: { agentId: 'b', retained: false } })
    expect(sent).toEqual([
      { connId: 'local:t', frame: { type: 'agent_activity', agentId: 'a', payload: { agentId: 'a', state: 'idle' } } },
      { connId: 'local:t', frame: { type: 'turn_ended', agentId: 'b', payload: { agentId: 'b', state: 'idle' } } },
      { connId: 'local:t', frame: { type: 'commander_question', agentId: 'a', payload: { agentId: 'a', requestId: 'q1' } } },
      { connId: 'local:t', frame: { type: 'commander_question_close', agentId: 'a', payload: { agentId: 'a', requestId: 'q1' } } },
      { connId: 'local:t', frame: { type: 'agent_deleted', agentId: 'b', payload: { agentId: 'b' } } },
    ])
  })

  it('never gets a harness\'s words: no text, tool output or anything else a window streams', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    for (const type of ['text_delta', 'tool_start', 'tool_end', 'thinking_delta', 'agent_synced', 'turn_started', 'error']) {
      watches.tell({ type, agentId: 'a', payload: { agentId: 'a', content: 'PRIVATE' } })
    }
    expect(sent).toEqual([])
    // Who wants turns only is told that a prompt came, and still none of its words.
    watches.watch('local:turns', true, ['a'], true)
    watches.tell(prompt('a'))
    expect(sent.map(({ connId }) => connId)).toEqual(['local:turns'])
    expect(JSON.stringify(sent)).not.toContain('PRIVATE')
  })

  it('is told each prompt by its harness\'s id alone, when it wants turns only', () => {
    const { watches, sent } = setup()
    watches.watch('local:turns', true, ['a'], true)
    watches.watch('local:t', true, ['a'])
    const told = { connId: 'local:turns', frame: { type: 'user_message', agentId: 'a', payload: { agentId: 'a' } } }
    watches.tell(prompt('a'))
    watches.tell(prompt('other'))
    expect(sent).toEqual([told])
    // The same words again are another prompt.
    watches.tell(prompt('a'))
    expect(sent).toEqual([told, told])
  })

  it.each([['frame', { replay: true }, {}], ['payload', {}, { replay: true }]])('is told no prompt read again from a transcript, as its %s says', (_where, onFrame, inPayload) => {
    const { watches, sent } = setup()
    watches.watch('local:turns', true, ['a'], true)
    const live = prompt('a')
    watches.tell({ ...live, ...onFrame, payload: { ...live.payload, ...inPayload } })
    expect(sent).toEqual([])
    watches.tell(live)
    expect(sent).toHaveLength(1)
  })

  it('hears a harness start working from its heartbeat, once a change, as an agent_activity', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    // A working harness beats every 5 s as turn_heartbeat alone (core/turns/heartbeats.ts): one change, one frame.
    for (let i = 0; i < 5; i++) watches.tell(activity('a', 'working', 'turn_heartbeat'))
    watches.tell(activity('a', 'unknown'))
    watches.tell(activity('a', 'unknown'))
    watches.tell(activity('a', 'working', 'turn_heartbeat'))
    // A turn's end says idle itself: the agent_activity after it, idle too, is not news.
    watches.tell({ type: 'turn_ended', agentId: 'a', payload: { agentId: 'a', activity: { state: 'idle' } } })
    watches.tell(activity('a', 'idle'))
    // Without a reading, a turn's end is idle.
    watches.tell({ type: 'turn_ended', agentId: 'a', payload: { agentId: 'a' } })
    watches.tell({ type: 'turn_heartbeat', agentId: 'a', payload: { agentId: 'a' } })
    expect(sent.map((s) => `${String(s.frame.type)}:${String((s.frame.payload as { state?: string }).state)}`))
      .toEqual(['agent_activity:working', 'agent_activity:unknown', 'agent_activity:working', 'turn_ended:idle', 'turn_ended:idle'])
  })

  it('hears that a harness works as its turn starts, not at the first heartbeat 5 s after, and none of its words', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'], true)
    const starts = activity('a', 'working', 'turn_started')
    watches.tell({ ...starts, payload: { ...starts.payload, userMessage: 'PRIVATE' } })
    expect(sent.map(({ frame }) => frame)).toEqual([{ type: 'agent_activity', agentId: 'a', payload: { agentId: 'a', state: 'working' } }])
    watches.tell(activity('a', 'working', 'turn_heartbeat'))
    expect(sent).toHaveLength(1)
    // One that is taken up open: whether it works is looked at.
    watches.tell({ ...activity('a', 'unknown', 'turn_started'), replay: true })
    expect(sent.at(-1)!.frame.payload).toEqual({ agentId: 'a', state: 'unknown' })
  })

  it('hears a question and its close once, though the daemon sends each down several paths', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    const asked = { type: 'commander_question', agentId: 'a', payload: { requestId: 'q1' } }
    watches.tell(asked); watches.tell(asked)
    watches.tell({ type: 'commander_question', agentId: 'a', payload: { requestId: 'q2' } })
    watches.tell({ type: 'commander_question_close', agentId: 'a', payload: { requestId: 'q2' } })
    watches.tell({ type: 'commander_question_close', agentId: 'a', payload: { requestId: 'q2' } })
    watches.tell({ type: 'agent_deleted', payload: { agentId: 'a' } })
    watches.tell({ type: 'agent_deleted', payload: { agentId: 'a' } })
    expect(sent.map((s) => [s.frame.type, (s.frame.payload as { requestId?: string }).requestId]))
      .toEqual([['commander_question', 'q1'], ['commander_question', 'q2'], ['commander_question_close', 'q2'], ['agent_deleted', undefined]])
  })

  it('is for tools: a window already gets every event, and is refused', () => {
    const { watches, sent } = setup()
    expect(watches.watch('local:w', false, ['a'])).toMatchObject({ error: 'UNSUPPORTED' })
    watches.tell(activity('a', 'idle'))
    expect(sent).toEqual([])
  })

  it('is bounded: names, how many, one a connection, and each connection\'s ends with it', () => {
    const { watches, sent } = setup()
    expect(watches.watch('local:t', true, 'a')).toMatchObject({ error: 'BAD_REQUEST' })
    expect(watches.watch('local:t', true, ['a', 7])).toMatchObject({ error: 'BAD_REQUEST' })
    expect(watches.watch('local:t', true, ['a', ''])).toMatchObject({ error: 'BAD_REQUEST' })
    expect(watches.watch('local:t', true, ['x'.repeat(129)])).toMatchObject({ error: 'BAD_REQUEST' })
    const many = Array.from({ length: TOOL_WATCH_MAX_AGENTS + 1 }, (_, i) => `h${i}`)
    expect(watches.watch('local:t', true, many)).toMatchObject({ error: 'TOO_MANY' })
    // The same name twice is one.
    expect(watches.watch('local:t', true, [...many.slice(0, TOOL_WATCH_MAX_AGENTS), 'h0'])).toEqual({ ok: true })
    // Asked again, the new names replace the old.
    expect(watches.watch('local:t', true, ['b'])).toEqual({ ok: true })
    watches.tell(activity('h0', 'idle'))
    watches.tell(activity('b', 'idle'))
    expect(sent.map((s) => s.frame.agentId)).toEqual(['b'])
    // None: no watch at all.
    expect(watches.watch('local:t', true, [])).toEqual({ ok: true })
    watches.tell(activity('b', 'working'))
    expect(sent).toHaveLength(1)
    for (let i = 0; i < TOOL_WATCHES_MAX; i++) expect(watches.watch(`local:${i}`, true, ['a'])).toEqual({ ok: true })
    expect(watches.watch('local:more', true, ['a'])).toMatchObject({ error: 'TOO_MANY' })
    // One already watching may change what it watches at the bound.
    expect(watches.watch('local:0', true, ['b'])).toEqual({ ok: true })
    watches.closed('local:1')
    expect(watches.watch('local:more', true, ['a'])).toEqual({ ok: true })
  })

  it('lets every harness one watch can follow wait on its own (#5656)', () => {
    expect(TOOL_WATCHES_MAX).toBeGreaterThan(TOOL_WATCH_MAX_AGENTS)
  })

  it('forgets a connection that closed, or that a frame could not reach', () => {
    const { watches, sent, close } = setup()
    watches.watch('local:t', true, ['a'])
    watches.watch('local:u', true, ['a'])
    watches.closed('local:u')
    watches.closed('local:never')
    close()
    watches.tell(activity('a', 'idle'))
    watches.tell(activity('a', 'working', 'turn_heartbeat'))
    expect(sent.map((s) => s.connId)).toEqual(['local:t'])
  })

  it('says whether a tool follows a harness, so the daemon looks for its question (core/questions.ts)', () => {
    const { watches } = setup()
    expect(watches.follows('a')).toBe(false)
    watches.watch('local:t', true, ['a'])
    expect(watches.follows('a')).toBe(true)
    expect(watches.follows('b')).toBe(false)
    watches.closed('local:t')
    expect(watches.follows('a')).toBe(false)
  })

  it('is told a harness\'s turns and has no question of its looked for, when it wants turns only', () => {
    const { watches, sent } = setup()
    expect(watches.watch('local:t', true, ['a'], true)).toEqual({ ok: true })
    expect(watches.follows('a')).toBe(false)
    watches.tell(activity('a', 'working', 'turn_heartbeat'))
    watches.tell({ type: 'turn_ended', agentId: 'a', payload: { agentId: 'a', activity: { state: 'idle' } } })
    expect(sent.map(({ frame }) => [frame.type, frame.payload])).toEqual([
      ['agent_activity', { agentId: 'a', state: 'working' }], ['turn_ended', { agentId: 'a', state: 'idle' }]])
    // It is that watch's own choice: another on the same harness has its question looked for as ever, until it goes.
    watches.watch('local:u', true, ['a'])
    expect(watches.follows('a')).toBe(true)
    watches.closed('local:u')
    expect(watches.follows('a')).toBe(false)
    // Asked again without it, the watch is as any other.
    watches.watch('local:t', true, ['a'])
    expect(watches.follows('a')).toBe(true)
  })

  it.each([undefined, false, 'true', 1, null])('has questions looked for unless turns only is said as such (%j)', (turnsOnly) => {
    const { watches } = setup()
    watches.watch('local:t', true, ['a'], turnsOnly)
    expect(watches.follows('a')).toBe(true)
  })

  it('takes no frame that names no harness', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    watches.tell({ type: 'agent_deleted', payload: {} })
    watches.tell({ type: 'turn_ended' })
    expect(sent).toEqual([])
  })
})

/** An `agent_synced` as the daemon sends it (lib/sessionSync.ts): the agent's whole frame, which a tool never gets. */
const synced = (id: string, agent: Record<string, unknown> = {}) => ({ type: 'agent_synced', payload: { agent: {
  id, name: 'PRIVATE name', title: 'PRIVATE title', starting: false, launch: { state: 'ready' }, tokenUsage: null, ...agent } } })
/** All a watch is told of a sync: which harness, so its `wait` or `watch` looks now rather than at its backstop. */
const toldSync = (agentId: string) => ({ connId: 'local:t', frame: { type: 'agent_synced', agentId, payload: { agentId } } })
const GATEWAY = 'OpenClaw Gateway is not running. Start it with openclaw gateway.'
const APPROVAL = 'OpenClaw is waiting for this device to be approved. Run openclaw devices approve --latest.'

describe('a tool\'s watch told a harness\'s start, failed launch or hold changing', () => {
  it('is told a hold\'s end once: the first sync it sees of the harness, then the end', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    watches.tell(synced('a', { identityHold: GATEWAY, namedState: GATEWAY }))
    watches.tell(synced('a', { identityHold: GATEWAY, namedState: GATEWAY }))
    watches.tell(synced('a'))
    expect(sent).toEqual([toldSync('a'), toldSync('a')])
  })

  it('is told a new hold reason once', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    watches.tell(synced('a', { identityHold: GATEWAY }))
    watches.tell(synced('a', { identityHold: APPROVAL }))
    watches.tell(synced('a', { identityHold: APPROVAL }))
    expect(sent).toEqual([toldSync('a'), toldSync('a')])
  })

  it('is told a start\'s end once', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    watches.tell(synced('a', { starting: true }))
    watches.tell(synced('a', { starting: true }))
    watches.tell(synced('a', { starting: false }))
    watches.tell(synced('a'))
    expect(sent).toEqual([toldSync('a'), toldSync('a')])
  })

  it('is told a launch failing once, and a failure for another reason', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    watches.tell(synced('a', { launch: { state: 'starting' } }))
    // A launch that turned ready changes nothing `wait` or `watch` acts on.
    watches.tell(synced('a', { launch: { state: 'ready' } }))
    watches.tell(synced('a', { launch: { state: 'failed', error: 'FIRST_TASK_NOT_TAKEN' } }))
    watches.tell(synced('a', { launch: { state: 'failed', error: 'FIRST_TASK_NOT_TAKEN' } }))
    watches.tell(synced('a', { launch: { state: 'failed', error: 'ENGINE_DID_NOT_START' } }))
    expect(sent).toEqual([toldSync('a'), toldSync('a'), toldSync('a')])
  })

  it('is told nothing of a sync that changes only the name, the title or the token usage', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    watches.tell(synced('a'))
    watches.tell(synced('a', { name: 'Renamed', title: 'Another', tokenUsage: { input: 10, output: 2 } }))
    watches.tell(synced('a', { launch: undefined }))
    expect(sent).toEqual([toldSync('a')])
  })

  it('is told a sync sent down both paths once', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    // backendSocket.ts hands what `send` and `sendCommander` send to `tell` alike: lib/sessionSync.ts sends a sync down both.
    const frame = synced('a', { starting: true })
    watches.tell(frame)
    watches.tell(frame)
    expect(sent).toEqual([toldSync('a')])
  })

  it('is told nothing of another harness\'s sync, nor of one that names none', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    watches.tell(synced('b', { identityHold: GATEWAY }))
    watches.tell({ type: 'agent_synced', payload: { agent: { name: 'PRIVATE name' } } })
    watches.tell(synced('a'))
    expect(sent).toEqual([toldSync('a')])
  })

  it('never gets anything of the agent\'s frame: its name, its title or its hold\'s sentence', () => {
    const { watches, sent } = setup()
    watches.watch('local:t', true, ['a'])
    watches.tell(synced('a', { starting: true, identityHold: GATEWAY, namedState: GATEWAY }))
    watches.tell(synced('a', { launch: { state: 'failed', error: 'FIRST_TASK_NOT_TAKEN', detail: 'PRIVATE detail' } }))
    expect(sent).toHaveLength(2)
    const told = JSON.stringify(sent)
    for (const word of ['PRIVATE', GATEWAY, 'FIRST_TASK_NOT_TAKEN', 'launch', 'starting']) expect(told).not.toContain(word)
  })
})
