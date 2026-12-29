import { describe, expect, it } from 'vitest'
import {
  CHAT_PAGE_MAX_BYTES, CHAT_PAGE_TURNS, CHAT_TEXT_MAX_BYTES, NO_CURSOR, chatEvent, chatPage, markOf, toolSummary, turnBefore,
  type ChatPage,
} from './chat.js'
import { ChatUnavailable, type ChatRequests } from './chatLinks.js'
import type { ChatMark } from './grants.js'

type Payload = Record<string, unknown>
interface Raw { type: string; payload: Payload }
interface FakeTurn { cursor: string | null; events: Raw[]; clipped?: true }

/** The replay's closing event (engines/claude/normalize.ts, codex/normalizer.ts): the core leaves it on the newest page
 *  alone, an empty session's too (engines/kit/history.ts `pagedHistory`). */
const DONE: Raw = { type: 'done', payload: { result: 'success' } }
const COMPACTED: Raw = { type: 'context_compact', payload: { message: 'Conversation compacted' } }

/**
 * The owner's daemon as Share's chat line asks it: `session_get {sessionId, limit: 1, before?}` answered as the core
 * pages a transcript (lib/transcriptPages.ts), one turn a page, newest first, the newest ending in `DONE`. Each request
 * moves [clock] on by [step].
 */
class FakeDaemon implements ChatRequests {
  asked: Payload[] = []
  /** The time each request was given to answer in. */
  within: Array<number | undefined> = []
  clock = 0
  /** The request, counted from 1, from which each fails as a lost line or a timeout does. */
  failFrom = Infinity
  constructor(readonly sessions: Record<string, FakeTurn[]>, private readonly step = 0) {}
  async request(type: string, payload: Payload, within?: number): Promise<Payload> {
    this.asked.push({ type, ...payload })
    this.within.push(within)
    this.clock += this.step
    if (this.asked.length >= this.failFrom) throw new ChatUnavailable('Harness did not answer in time.')
    const turns = this.sessions[payload.sessionId as string]
    if (!turns) return { error: 'NOT_FOUND' }
    const before = payload.before as string | undefined
    const end = before === undefined ? turns.length : turns.findIndex((held) => held.cursor === before)
    if (end < 0) return { events: [], hasMore: false, oldestCursor: null, staleCursor: true }
    const closing = before === undefined ? [DONE] : []
    // The core's empty window before a cursor still names that cursor (TranscriptPager.byRecord).
    if (end === 0) return { events: closing, hasMore: false, oldestCursor: before ?? null }
    const newest = turns[end - 1]
    return { events: [...newest.events, ...closing], hasMore: end > 1, oldestCursor: newest.cursor, ...(newest.clipped ? { clipped: true } : {}) }
  }
}

/** A daemon that answers every request with [reply]. */
const answering = (reply: Payload): ChatRequests => ({ request: async () => reply })

const said = (content: string): Raw => ({ type: 'text_delta', payload: { content } })
const turn = (cursor: string | null, ...answers: string[]): FakeTurn =>
  ({ cursor, events: [{ type: 'user_message', payload: { content: `ask ${cursor}` } }, ...answers.map(said)] })
/** The newer part of a turn too long for one page, as the core cuts it (lib/transcriptPages.ts `pageBefore`): its
 *  cursor is inside the turn, and the turn's older part, from its start, is the page before. */
const cutPage = (cursor: string, ...answers: string[]): FakeTurn => ({ cursor, events: answers.map(said), clipped: true })
/** Turns `<prefix>1`..`<prefix><count>`, oldest first, each a question and its answer. */
const turns = (prefix: string, count: number): FakeTurn[] =>
  [...Array(count).keys()].map((n) => turn(`${prefix}${n + 1}`, `answer ${prefix}${n + 1}`))
/** What the guest reads of [cursors]' turns, oldest first. */
const of = (...cursors: string[]) => cursors.flatMap((cursor) => [`ask ${cursor}`, `answer ${cursor}`])
const contents = (page: ChatPage) => page.events.map((event) => event.payload.content)
/** A page's words, each long one by its first letter. */
const heads = (page: ChatPage) => contents(page).map((content) => (content as string).length > 100 ? (content as string)[0] : content)
const mark = (sessionId: string | null, cursor: string | null): ChatMark => ({ sessionId, cursor })
const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const kib = (letter: string, size: number) => letter.repeat(size * 1024)

describe('a shared agent\'s chat page', () => {
  it('holds only the turns after the grant\'s mark, oldest first', async () => {
    const daemon = new FakeDaemon({ s1: turns('c', 6) })
    const page = await chatPage(daemon, { sessionId: 's1', mark: mark('s1', 'c3') })
    expect(contents(page)).toEqual(of('c4', 'c5', 'c6'))
    expect(page).toMatchObject({ before: 'c4', more: false })
    expect(daemon.asked).toEqual([
      { type: 'session_get', sessionId: 's1', limit: 1 },
      { type: 'session_get', sessionId: 's1', limit: 1, before: 'c6' },
      { type: 'session_get', sessionId: 's1', limit: 1, before: 'c5' },
      { type: 'session_get', sessionId: 's1', limit: 1, before: 'c4' },
    ])
  })

  it('shows none of the turn that was running when the grant began, however it has grown', async () => {
    const daemon = new FakeDaemon({ s1: [...turns('c', 5), turn('c6', 'before the grant', 'after it', 'and more')] })
    const page = await chatPage(daemon, { sessionId: 's1', mark: mark('s1', 'c6') })
    expect(page).toEqual({ events: [], more: false })
    expect(daemon.asked).toHaveLength(1)
  })

  it('reads nothing of a later session, only sets where live begins', async () => {
    const daemon = new FakeDaemon({ s1: turns('c', 6), s2: turns('d', 3) })
    const liveOnly = await chatPage(daemon, { sessionId: 's2', mark: mark('s1', 'c3') })
    expect(liveOnly).toEqual({ events: [], more: false })
    expect(daemon.asked).toHaveLength(1)
    // A cursor of that session pages nothing either.
    expect(await chatPage(daemon, { sessionId: 's2', mark: mark('s1', 'c3'), before: 'd3' }))
      .toEqual({ events: [], more: false })
  })

  it('reads every turn of a session that was empty when the grant began', async () => {
    const daemon = new FakeDaemon({ s1: turns('c', 3) })
    const empty = await chatPage(daemon, { sessionId: 's1', mark: mark('s1', null) })
    expect(contents(empty)).toEqual(of('c1', 'c2', 'c3'))
    expect(empty.more).toBe(false)
  })

  it('reads every turn of a session that held none when the grant began, though its empty page named a cursor', async () => {
    // A Codex rollout before its first turn: lines that replay to nothing, its page named by its start.
    const s1: FakeTurn[] = [{ cursor: 'codex:0', events: [] }]
    const daemon = new FakeDaemon({ s1 })
    const at = await markOf(daemon, 's1')
    expect(at).toEqual(mark('s1', null))
    s1.push(turn('codex:2', 'answer codex:2'), turn('codex:5', 'answer codex:5'))
    const page = await chatPage(daemon, { sessionId: 's1', mark: at! })
    expect(contents(page)).toEqual(of('codex:2', 'codex:5'))
    expect(page).toMatchObject({ before: 'codex:2', more: false })
  })

  it('shows nothing of a session whose engine gives no cursor', async () => {
    const daemon = new FakeDaemon({ s1: [turn(null, 'hello')] })
    expect(await chatPage(daemon, { sessionId: 's1', mark: mark('s1', null) })).toEqual({ events: [], more: false })
    const long = new FakeDaemon({ s1: [turn('x'.repeat(257), 'hello')] })
    expect(await chatPage(long, { sessionId: 's1', mark: mark('s1', null) })).toEqual({ events: [], more: false })
  })

  it('ends a page where the cursors end', async () => {
    const daemon = new FakeDaemon({ s1: [turn('c1'), turn(null, 'no cursor'), turn('c3', 'three'), turn('c4', 'four')] })
    const page = await chatPage(daemon, { sessionId: 's1', mark: mark('s1', null) })
    expect(contents(page)).toEqual(['ask c3', 'three', 'ask c4', 'four'])
    expect(page).toMatchObject({ before: 'c3', more: false })
  })

  it('holds 40 turns a page, and the next page from its before holds the rest', async () => {
    const daemon = new FakeDaemon({ s1: turns('c', 50) })
    const at = { sessionId: 's1', mark: mark('s1', 'c5') }
    const first = await chatPage(daemon, at)
    expect(CHAT_PAGE_TURNS).toBe(40)
    expect(first.events).toHaveLength(80)
    expect(first).toMatchObject({ before: 'c11', more: true })
    expect(daemon.asked).toHaveLength(40)

    daemon.asked = []
    const next = await chatPage(daemon, { ...at, before: first.before })
    expect(contents(next)).toEqual(of('c6', 'c7', 'c8', 'c9', 'c10'))
    expect(next).toEqual({ events: next.events, before: 'c6', more: false })
    expect(daemon.asked).toHaveLength(6)
  })

  it('holds at most 256 KiB of events, keeping the newest of a turn too large alone', async () => {
    expect(CHAT_PAGE_MAX_BYTES).toBe(256 * 1024)
    const two = new FakeDaemon({ s1: [turn('c1', kib('a', 50), kib('b', 50), kib('c', 50)), turn('c2', kib('d', 50), kib('e', 50), kib('f', 50))] })
    const page = await chatPage(two, { sessionId: 's1', mark: mark('s1', null) })
    expect(heads(page)).toEqual(['ask c2', 'd', 'e', 'f'])
    expect(page).toMatchObject({ before: 'c2', more: true })

    const one = new FakeDaemon({ s1: [turn('c1', ...'uvwxyz'.split('').map((letter) => kib(letter, 50)))] })
    const alone = await chatPage(one, { sessionId: 's1', mark: mark('s1', null) })
    expect(heads(alone)).toEqual(['v', 'w', 'x', 'y', 'z'])
    expect(bytesOf(alone.events)).toBeLessThanOrEqual(CHAT_PAGE_MAX_BYTES)
    expect(alone).toMatchObject({ before: 'c1', more: true })
  })

  it('stops at its deadline with what it has', async () => {
    const daemon = new FakeDaemon({ s1: turns('c', 5) }, 6_000)
    const page = await chatPage(daemon, { sessionId: 's1', mark: mark('s1', null) }, () => daemon.clock)
    expect(contents(page)).toEqual(of('c4', 'c5'))
    expect(page).toMatchObject({ before: 'c4', more: true })
  })

  it('gives each read only what is left of its deadline', async () => {
    const daemon = new FakeDaemon({ s1: turns('c', 5) }, 3_000)
    const page = await chatPage(daemon, { sessionId: 's1', mark: mark('s1', null) }, () => daemon.clock)
    expect(daemon.within).toEqual([10_000, 7_000, 4_000, 1_000])
    expect(contents(page)).toEqual(of('c2', 'c3', 'c4', 'c5'))
    expect(page).toMatchObject({ before: 'c2', more: true })
  })

  it('keeps the turns it has when a later read fails or runs out of time, and fails with none', async () => {
    const daemon = new FakeDaemon({ s1: turns('c', 5) })
    daemon.failFrom = 3
    const page = await chatPage(daemon, { sessionId: 's1', mark: mark('s1', null) })
    expect(contents(page)).toEqual(of('c4', 'c5'))
    expect(page).toMatchObject({ before: 'c4', more: true })

    daemon.asked = []
    daemon.failFrom = 1
    await expect(chatPage(daemon, { sessionId: 's1', mark: mark('s1', null) })).rejects.toBeInstanceOf(ChatUnavailable)
  })

  it('pages nothing from a cursor the transcript no longer holds, and fails when the history cannot be read', async () => {
    const daemon = new FakeDaemon({ s1: turns('c', 3) })
    expect(await chatPage(daemon, { sessionId: 's1', mark: mark('s1', null), before: 'gone' }))
      .toEqual({ events: [], more: false })
    await expect(chatPage(daemon, { sessionId: 's9', mark: mark('s9', null) })).rejects.toBeInstanceOf(ChatUnavailable)
  })

  it('shows nothing when the walk reaches the session\'s start without meeting the mark', async () => {
    // The transcript was rewritten, or a cursor older than the mark was asked from: nothing read is after the grant.
    const daemon = new FakeDaemon({ s1: turns('c', 3) })
    expect(await chatPage(daemon, { sessionId: 's1', mark: mark('s1', 'c9') }))
      .toEqual({ events: [], more: false })
    expect(await chatPage(daemon, { sessionId: 's1', mark: mark('s1', 'c9'), before: 'c2' }))
      .toEqual({ events: [], more: false })
  })

  it('ends at a turn cut for its length: nothing of the mark\'s turn, nor of any turn before the grant', async () => {
    // The turn running when the grant began grew past a page: its newer part's cursor is not the mark.
    const grown = new FakeDaemon({ s1: [...turns('c', 4), turn('c5', 'before the grant'), cutPage('c5-cut', 'after the grant'), turn('c6', 'answer c6')] })
    expect(await chatPage(grown, { sessionId: 's1', mark: mark('s1', 'c5') }))
      .toEqual({ events: [{ type: 'user_message', payload: { content: 'ask c6' } }, said('answer c6')], before: 'c6', more: false })

    // A mark taken at a cut, where no page starts once its turn grew on: a walk that never meets it reads on into the
    // turns before the grant until the page is full.
    const passed = new FakeDaemon({ s1: [...turns('c', 50), turn('c51', 'before the grant'), cutPage('c51-now', 'still before it'), ...turns('c', 53).slice(51)] })
    const page = await chatPage(passed, { sessionId: 's1', mark: mark('s1', 'c51-then') })
    expect(contents(page)).toEqual(of('c52', 'c53'))
    expect(page).toMatchObject({ before: 'c52', more: false })
    expect(passed.asked).toHaveLength(3)
  })

  it('shows nothing while the newest turn is cut, and hands no cursor of it', async () => {
    const daemon = new FakeDaemon({ s1: [...turns('c', 3), turn('c4', 'its start'), cutPage('c4-cut', 'its newest words')] })
    expect(await chatPage(daemon, { sessionId: 's1', mark: mark('s1', 'c3') })).toEqual({ events: [], more: false })
    expect(await chatPage(daemon, { sessionId: 's1', mark: mark('s1', null) })).toEqual({ events: [], more: false })
    expect(daemon.asked).toHaveLength(2)
  })

  it('walks past a turn with nothing to show', async () => {
    const daemon = new FakeDaemon({ s1: [turn('c1'), turn('c2', 'two'), { cursor: 'c3', events: [] }, turn('c4', 'four')] })
    const page = await chatPage(daemon, { sessionId: 's1', mark: mark('s1', 'c1') })
    expect(contents(page)).toEqual(['ask c2', 'two', 'ask c4', 'four'])
    expect(page).toMatchObject({ before: 'c2', more: false })
  })
})

describe('one turn of history', () => {
  it('is the newest page of one, projected for a guest', async () => {
    const daemon = new FakeDaemon({ s1: [turn('c1'), { cursor: 'c2', events: [{ type: 'thinking_delta', payload: { content: 'hm' } }, said('hi')] }] })
    expect(await turnBefore(daemon, 's1')).toEqual({ cursor: 'c2', events: [{ type: 'text_delta', payload: { content: 'hi' } }], hasMore: true })
    expect(await turnBefore(daemon, 's1', 'c2')).toEqual({ cursor: 'c1', events: [{ type: 'user_message', payload: { content: 'ask c1' } }], hasMore: false })
    expect(await turnBefore(daemon, 's1', 'c1')).toBeNull()
  })

  it('is none for a stale cursor, an empty session or a reply with no events', async () => {
    expect(await turnBefore(answering({ events: [], hasMore: false, oldestCursor: null, staleCursor: true }), 's1', 'c1')).toBeNull()
    expect(await turnBefore(answering({ events: [], hasMore: false, oldestCursor: 'codex:0' }), 's1')).toBeNull()
    expect(await turnBefore(answering({ hasMore: false, oldestCursor: null }), 's1')).toBeNull()
  })

  it('is none for a session that holds no turn yet: its newest page holds only what is outside any turn', async () => {
    // A Claude Code session just after `/clear`, as the owner's daemon answers it (#5676, end to end step 12).
    expect(await turnBefore(answering({ events: [DONE], oldestCursor: null, hasMore: false }), 's1')).toBeNull()
    expect(await turnBefore(answering({ events: [COMPACTED, DONE], oldestCursor: null, hasMore: false }), 's1')).toBeNull()
    // A Codex rollout before its first turn names its start.
    expect(await turnBefore(answering({ events: [DONE], oldestCursor: 'codex:0', hasMore: false }), 's1')).toBeNull()
  })

  it('is a turn while its page holds anything of one, or turns lie before it: one with no cursor stays without', async () => {
    // A turn a guest sees nothing of is a turn all the same: taken for the session's start, it would make a mark from
    // which the guest reads it once the engine gives cursors.
    for (const first of [{ type: 'user_message', payload: { content: 'hi' } }, { type: 'thinking_delta', payload: { content: 'hm' } },
      { type: 'subagent_finished', payload: { id: 't1', status: 'completed' } }]) {
      expect(await turnBefore(answering({ events: [first, DONE], hasMore: false, oldestCursor: null }), 's1')).toBe(NO_CURSOR)
    }
    expect(await turnBefore(answering({ events: [DONE], hasMore: true, oldestCursor: null }), 's1')).toBe(NO_CURSOR)
    expect(await turnBefore(answering({ events: [DONE], hasMore: true, oldestCursor: 'c4' }), 's1')).toEqual({ cursor: 'c4', events: [], hasMore: true })
    expect(await turnBefore(answering({ events: [COMPACTED], hasMore: true, oldestCursor: 'mid-turn', clipped: true }), 's1'))
      .toEqual({ cursor: 'mid-turn', events: [], hasMore: true, cut: true })
  })

  it('is a turn with no events when turns lie before it: never taken for the session\'s start', async () => {
    expect(await turnBefore(answering({ events: [], hasMore: true, oldestCursor: 'c4' }), 's1')).toEqual({ cursor: 'c4', events: [], hasMore: true })
    expect(await turnBefore(answering({ events: [], hasMore: true, oldestCursor: null }), 's1')).toBe(NO_CURSOR)
  })

  it('is cut, and shows nothing, when its page starts inside a turn too long for one', async () => {
    const reply = { events: [said('newest words')], hasMore: true, oldestCursor: 'mid-turn' }
    expect(await turnBefore(answering({ ...reply, clipped: true }), 's1')).toEqual({ cursor: 'mid-turn', events: [], hasMore: true, cut: true })
    expect(await turnBefore(answering(reply), 's1')).not.toHaveProperty('cut')
  })

  it('has no cursor unless it is 1-256 characters', async () => {
    const events = [said('hi')]
    for (const oldestCursor of [null, undefined, '', 5, 'x'.repeat(257)]) {
      expect(await turnBefore(answering({ events, hasMore: false, oldestCursor }), 's1')).toBe(NO_CURSOR)
    }
    expect(await turnBefore(answering({ events, hasMore: false, oldestCursor: 'x'.repeat(256) }), 's1')).toMatchObject({ cursor: 'x'.repeat(256) })
  })

  it('fails as unavailable on the daemon\'s error', async () => {
    await expect(turnBefore(answering({ error: 'ENGINE_UNAVAILABLE' }), 's1')).rejects.toBeInstanceOf(ChatUnavailable)
  })
})

describe('the grant\'s mark', () => {
  it('is the newest turn\'s cursor, or the session\'s start', async () => {
    const daemon = new FakeDaemon({ s1: turns('c', 6), empty: [] })
    expect(await markOf(daemon, null)).toEqual({ sessionId: null, cursor: null })
    expect(daemon.asked).toHaveLength(0)
    expect(await markOf(daemon, 'empty')).toEqual({ sessionId: 'empty', cursor: null })
    expect(await markOf(daemon, 's1')).toEqual({ sessionId: 's1', cursor: 'c6' })
    expect(daemon.asked.at(-1)).toEqual({ type: 'session_get', sessionId: 's1', limit: 1 })
  })

  it('is none while the newest turn has no cursor, never the session\'s start, and is taken once it has one', async () => {
    // Taken as the session's start, a mark would show the guest every turn before the grant once cursors come.
    const s1 = [turn('c1', 'old'), turn('x'.repeat(300), 'running')]
    const daemon = new FakeDaemon({ s1, s2: [turn(null, 'no cursor')] })
    expect(await markOf(daemon, 's1')).toBeNull()
    expect(await markOf(daemon, 's2')).toBeNull()
    s1.push(turn('c3', 'answer c3'))
    expect(await markOf(daemon, 's1')).toEqual({ sessionId: 's1', cursor: 'c3' })
  })

  it('is the session\'s start, for the owner to save, while the session holds no turn yet, cursor or none', async () => {
    // As a session just after `/clear` is answered (#5676). With no mark saved, the next pass would take the session's
    // first turn after the grant for the mark's own, which a guest never sees.
    expect(await markOf(answering({ events: [DONE], oldestCursor: null, hasMore: false }), 's1')).toEqual(mark('s1', null))
    expect(await markOf(answering({ events: [DONE], oldestCursor: 'codex:0', hasMore: false }), 's1')).toEqual(mark('s1', null))
  })

  it('is taken at a turn with nothing to show yet, not at the session\'s start', async () => {
    expect(await markOf(answering({ events: [], hasMore: true, oldestCursor: 'c4' }), 's1')).toEqual({ sessionId: 's1', cursor: 'c4' })
  })
})

describe('what a guest gets of an event', () => {
  it('drops what the phone does not draw', () => {
    for (const type of ['thinking_delta', 'thinking_title', 'context_compact', 'done', 'subagent_finished', 'turn_started', 'turn_ended']) {
      expect(chatEvent({ type, payload: { content: 'x', message: 'x', title: 'x', id: 't', status: 'ok' } })).toBeNull()
    }
    for (const garbage of [null, undefined, 'text_delta', 5, { type: 'text_delta' }, { type: 'user_message', payload: { content: 5 } }]) {
      expect(chatEvent(garbage)).toBeNull()
    }
  })

  it('keeps a message\'s words, never its images', () => {
    expect(chatEvent({ type: 'user_message', payload: { content: 'look', images: [{ media_type: 'image/png', data: 'AAAA' }] } }))
      .toEqual({ type: 'user_message', payload: { content: 'look' } })
  })

  it('keeps commentary only as the engine marks it', () => {
    expect(chatEvent({ type: 'text_delta', payload: { content: 'on the way', commentary: true } }))
      .toEqual({ type: 'text_delta', payload: { content: 'on the way', commentary: true } })
    expect(chatEvent({ type: 'text_delta', payload: { content: 'answer', commentary: 'yes' } }))
      .toEqual({ type: 'text_delta', payload: { content: 'answer' } })
  })

  it('sums up a tool\'s input, and never carries its output', () => {
    expect(chatEvent({ type: 'tool_start', payload: { id: 't1', tool: 'Bash', input: { command: 'npm test\nrm x' }, parentToolUseId: 'p' } }))
      .toEqual({ type: 'tool_start', payload: { id: 't1', tool: 'Bash', input: 'npm test' } })
    expect(chatEvent({ type: 'tool_end', payload: { id: 't1', tool: 'Bash', output: 'secret', outputTail: 'secret', summary: 'secret',
      isError: true, subagent: { agentId: 'a' }, durationSeconds: 3 } }))
      .toEqual({ type: 'tool_end', payload: { id: 't1', tool: 'Bash', isError: true } })
    expect(chatEvent({ type: 'tool_end', payload: { id: 't1', tool: 'Bash', isError: 'yes' } }))
      .toEqual({ type: 'tool_end', payload: { id: 't1', tool: 'Bash', isError: false } })
    expect(chatEvent({ type: 'tool_start', payload: { id: 5, tool: 'Bash', input: 'ls' } })).toBeNull()
    expect(chatEvent({ type: 'tool_end', payload: { id: 't1', isError: false } })).toBeNull()
  })

  it('cuts words to 64 KiB, never inside a character', () => {
    expect(CHAT_TEXT_MAX_BYTES).toBe(64 * 1024)
    const cut = chatEvent(said(kib('a', 70)))!.payload.content as string
    expect(Buffer.byteLength(cut)).toBe(CHAT_TEXT_MAX_BYTES)
    // Two bytes a character: the cut falls between two of them.
    const accents = chatEvent({ type: 'user_message', payload: { content: `a${'é'.repeat(40_000)}` } })!.payload.content as string
    expect(Buffer.byteLength(accents)).toBe(CHAT_TEXT_MAX_BYTES - 1)
    expect(accents).toBe(`a${'é'.repeat(32_767)}`)
    expect(chatEvent(said('short'))!.payload.content).toBe('short')
  })
})

describe('a tool\'s input in a line', () => {
  it('reads as the phone reads it (chat_transcript_test.dart)', () => {
    expect(toolSummary({ file_path: '/a/b.dart', old: 'x' })).toBe('/a/b.dart')
    expect(toolSummary({ command: 'ls\nrm -rf x' })).toBe('ls')
    expect(toolSummary('git status')).toBe('git status')
    expect(toolSummary(null)).toBe('')
  })

  it('takes the first key with words, a list joined, then any words, within 160 characters', () => {
    expect(toolSummary({ command: '  ', pattern: 'TODO' })).toBe('TODO')
    expect(toolSummary({ cmd: ['bash', '-lc', 'npm test'] })).toBe('bash -lc npm test')
    expect(toolSummary({ cmd: [], other: '  first\nsecond' })).toBe('first')
    expect(toolSummary({ count: 5, flag: true })).toBe('')
    expect(toolSummary(['ls'])).toBe('')
    expect(toolSummary(5)).toBe('')
    const long = toolSummary('y'.repeat(200))
    expect(long).toBe(`${'y'.repeat(159)}…`)
    expect(long).toHaveLength(160)
  })
})
