import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_PAGE_MAX_BYTES, type ChatEvent, type ChatPage } from './chat.js'
import {
  CHAT_FOLLOW_UP_MS, CHAT_HANDED_MAX, CHAT_PUSH_TURNS, CHAT_READS_AT_ONCE, CHAT_READ_EVERY_MS, ShareChat, type ShareChatDeps,
} from './chatLive.js'
import { ChatUnavailable, type Posted } from './chatLinks.js'
import type { ChatMark } from './grants.js'

type Payload = Record<string, unknown>
interface Raw { type: string; payload: Payload }
interface FakeTurn { cursor: string | null; events: Raw[]; clipped?: true }

/** The replay's closing event (engines/claude/normalize.ts, codex/normalizer.ts): the core leaves it on the newest page
 *  alone, an empty session's too (engines/kit/history.ts `pagedHistory`). */
const DONE: Raw = { type: 'done', payload: { result: 'success' } }

/**
 * Share's chat lines to the owner's daemon: `session_get {limit: 1, before?}` answered as the core pages a transcript
 * (lib/transcriptPages.ts), one turn a page, newest first, the newest ending in `DONE`; a watch, an unwatch and a
 * message taken. A held daemon answers only when let go; a failing one as a lost line does.
 */
class FakeLinks {
  asked: Payload[] = []
  /** When each request came, in the fake clock. */
  times: number[] = []
  /** The time each request was given to answer in. */
  within: Array<number | undefined> = []
  watched: string[] = []
  unwatched: string[] = []
  posted: Array<[string, Payload]> = []
  postAnswer: Posted = 'sent'
  stopped = false
  failing = false
  outstanding = 0
  most = 0
  private held: Array<() => void> | null = null
  constructor(readonly sessions: Record<string, FakeTurn[]>) {}

  async request(type: string, payload: Payload, within?: number): Promise<Payload> {
    this.asked.push({ type, ...payload })
    this.times.push(Date.now())
    this.within.push(within)
    this.outstanding++
    this.most = Math.max(this.most, this.outstanding)
    if (this.held) await new Promise<void>((resolve) => this.held!.push(resolve))
    this.outstanding--
    if (this.failing) throw new ChatUnavailable('The connection to Harness closed.')
    const turns = this.sessions[payload.sessionId as string]
    const before = payload.before as string | undefined
    const end = before === undefined ? turns.length : turns.findIndex((held) => held.cursor === before)
    if (end < 0) return { events: [], hasMore: false, oldestCursor: null, staleCursor: true }
    const closing = before === undefined ? [DONE] : []
    if (end === 0) return { events: closing, hasMore: false, oldestCursor: before ?? null }
    const newest = turns[end - 1]
    return { events: [...newest.events, ...closing], hasMore: end > 1, oldestCursor: newest.cursor, ...(newest.clipped ? { clipped: true } : {}) }
  }
  /** A post's line opens at once, and asks [still] as the real one does. */
  async post(type: string, payload: Payload, still?: () => boolean): Promise<Posted> {
    if (still && !still()) return 'withdrawn'
    this.posted.push([type, payload])
    return this.postAnswer
  }
  async watch(agentId: string): Promise<boolean> { this.watched.push(agentId); return true }
  unwatch(agentId: string): void { this.unwatched.push(agentId) }
  stop(): void { this.stopped = true }
  hold(): void { this.held = [] }
  release(): void { const held = this.held ?? []; this.held = null; for (const go of held) go() }
}

const said = (content: string): Raw => ({ type: 'text_delta', payload: { content } })
const turn = (cursor: string | null, ...answers: string[]): FakeTurn =>
  ({ cursor, events: [{ type: 'user_message', payload: { content: `ask ${cursor}` } }, ...answers.map(said)] })
/** The newer part of a turn too long for one page, as the core cuts it (lib/transcriptPages.ts `pageBefore`): its
 *  cursor is inside the turn, and the turn's older part, from its start, is the page before. */
const cutPage = (cursor: string, ...answers: string[]): FakeTurn => ({ cursor, events: answers.map(said), clipped: true })
/** Turns `<prefix>1`..`<prefix><count>`, oldest first, each a question and its answer. */
const turns = (prefix: string, count: number): FakeTurn[] =>
  [...Array(count).keys()].map((n) => turn(`${prefix}${n + 1}`, `answer ${prefix}${n + 1}`))
/** The agent writes [texts] on to [held]. */
const say = (held: FakeTurn, ...texts: string[]) => { held.events.push(...texts.map(said)) }
/** [cursors]' turns as a guest reads them, oldest first. */
const of = (...cursors: string[]) => cursors.flatMap((cursor) => [`ask ${cursor}`, `answer ${cursor}`])
/** Events as words: what was said, or the marker's name. */
const words = (events: ChatEvent[]) =>
  events.map((event) => event.type === 'turn_started' || event.type === 'turn_ended' ? event.type : event.payload.content)
const contents = (page: ChatPage) => words(page.events)
const mark = (sessionId: string | null, cursor: string | null): ChatMark => ({ sessionId, cursor })
const working = { agentId: 'a1', state: 'working' }

function setup(sessions: Record<string, FakeTurn[]>, current: Record<string, string | null> = { a1: 's1' }, now?: () => number,
  more: Partial<ShareChatDeps> = {}) {
  const links = new FakeLinks(sessions)
  const state = { current }
  const pushed: Array<{ connId: string; agentId: string; events: ChatEvent[] }> = []
  const chat = new ShareChat({
    links,
    sessionOf: (agentId) => state.current[agentId] ?? null,
    push: (connId, agentId, events) => { pushed.push({ connId, agentId, events }) },
    ...(now ? { now } : {}),
    ...more,
  })
  /** What [connId] was pushed, as words, a push at a time. */
  const pushes = (connId: string) => pushed.filter((push) => push.connId === connId).map((push) => words(push.events))
  /** Forget what was asked and pushed so far. */
  const clear = () => { links.asked = []; links.times = []; pushed.length = 0 }
  return { chat, links, state, pushed, pushes, clear }
}

/** Every promise queued so far has run. */
const settle = () => vi.advanceTimersByTimeAsync(0)
/** A second on, so the next push read is not held back by pacing. */
const nextSecond = () => vi.advanceTimersByTimeAsync(CHAT_READ_EVERY_MS)
/** The last change's reads again are done (`CHAT_FOLLOW_UP_MS`), and a second on from the last of them. */
const quiet = () => vi.advanceTimersByTimeAsync(CHAT_FOLLOW_UP_MS.at(-1)! + CHAT_READ_EVERY_MS)

beforeEach(() => { vi.useFakeTimers({ now: 0 }) })
afterEach(() => { vi.useRealTimers() })

describe('following a shared agent live', () => {
  it('watches an agent once, however many guests follow it, and lets it go with the last', async () => {
    const t = setup({ s1: turns('c', 2) }, { a1: 's1', a2: 's1' })
    await t.chat.read('g1', 'a1', mark('s1', null))
    await t.chat.read('g2', 'a1', mark('s1', null))
    expect(t.links.watched).toEqual(['a1'])
    expect(t.chat.followed()).toEqual(['a1'])

    // A window that reads another agent follows that one instead.
    await t.chat.read('g1', 'a2', mark('s1', null))
    expect(t.links.watched).toEqual(['a1', 'a2'])
    expect(t.chat.followed()).toEqual(['a1', 'a2'])
    expect(t.links.unwatched).toEqual([])

    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    t.chat.heard('a1', 'commander_question', { agentId: 'a1', requestId: 'q1' })
    expect(vi.getTimerCount()).toBe(1)
    t.chat.unfollow('g2')
    expect(t.links.unwatched).toEqual(['a1'])
    expect(t.chat.followed()).toEqual(['a2'])
    expect(vi.getTimerCount()).toBe(0)

    t.chat.unfollow('g1')
    t.chat.unfollow('nobody')
    expect(t.links.unwatched).toEqual(['a1', 'a2'])
    expect(t.chat.followed()).toEqual([])
  })

  it('follows nothing for a guest who went while its read waited or ran', async () => {
    const t = setup({ s1: turns('c', 2) })
    t.links.hold()
    const running = t.chat.read('g1', 'a1', mark('s1', null))
    const waiting = t.chat.read('g2', 'a1', mark('s1', null))
    await settle()
    t.chat.unfollow('g2')
    t.chat.unfollow('g1')
    expect(t.links.unwatched).toEqual(['a1'])
    t.links.release()
    await Promise.all([running, waiting])
    expect(t.chat.followed()).toEqual([])
    t.clear()
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.links.asked).toEqual([])
    expect(t.pushed).toEqual([])
  })

  it("pushes a turn's start with what is new, and its end after it, each from one read", async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    expect(contents(await t.chat.read('g1', 'a1', mark('s1', 'c1')))).toEqual(of('c2'))
    t.clear()

    say(s1[1], 'more')
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.links.asked).toEqual([{ type: 'session_get', sessionId: 's1', limit: 1 }])
    expect(t.pushes('g1')).toEqual([['turn_started', 'more']])

    // A state other than working is no turn's start; an agent nobody follows is not read.
    await nextSecond()
    t.clear()
    t.chat.heard('a1', 'agent_activity', { agentId: 'a1', state: 'idle' })
    t.chat.heard('a9', 'turn_ended', { agentId: 'a9' })
    await nextSecond()
    expect(t.links.asked).toEqual([])

    say(s1[1], 'done')
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.links.asked).toHaveLength(1)
    expect(t.pushes('g1')).toEqual([['done', 'turn_ended']])
  })

  it('keeps a start heard after an end last, so the next turn shows working', async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    t.chat.heard('a1', 'commander_question_close', { agentId: 'a1', requestId: 'q1' })
    await settle()
    expect(t.pushed).toEqual([])

    say(s1[1], 'done')
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    t.chat.heard('a1', 'agent_activity', working)
    await nextSecond()
    expect(t.pushes('g1')).toEqual([['done', 'turn_ended', 'turn_started']])
  })

  it('reads at most once a second for each agent, what it is told meanwhile read once at the second\'s end', async () => {
    const t = setup({ s1: turns('c', 2) })
    await t.chat.read('g1', 'a1', mark('s1', null))
    t.clear()

    t.chat.heard('a1', 'agent_activity', working)
    await vi.advanceTimersByTimeAsync(50)
    t.chat.heard('a1', 'commander_question', { agentId: 'a1', requestId: 'q1' })
    await vi.advanceTimersByTimeAsync(50)
    t.chat.heard('a1', 'commander_question_close', { agentId: 'a1', requestId: 'q1' })
    await vi.advanceTimersByTimeAsync(100)
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await vi.advanceTimersByTimeAsync(100)
    t.chat.heard('a1', 'agent_activity', working)
    await vi.advanceTimersByTimeAsync(699)
    expect(t.links.times).toEqual([0])
    await vi.advanceTimersByTimeAsync(1)
    expect(t.links.times).toEqual([0, 1000])

    await vi.advanceTimersByTimeAsync(200)
    t.chat.heard('a1', 'agent_activity', working)
    await vi.advanceTimersByTimeAsync(799)
    expect(t.links.times).toEqual([0, 1000])
    await vi.advanceTimersByTimeAsync(1)
    expect(t.links.times).toEqual([0, 1000, 2000])
  })

  it('reads once more after a read that was asked again while it ran', async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    t.clear()

    t.links.hold()
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    say(s1[1], 'done')
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await vi.advanceTimersByTimeAsync(1500)
    expect(t.links.times).toEqual([0])
    t.links.release()
    await settle()
    expect(t.links.times).toEqual([0, 1500])
    expect(t.pushes('g1')).toEqual([['turn_started', 'done'], ['turn_ended']])
  })

  it('pushes a turn the history held only after its end was told, read again at 1 s and 3 s, and reads no more', async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    t.clear()
    const readsAt = () => [...new Set(t.links.times)]

    // A short turn: its end is told before the transcript holds it (#5676, a 73 ms turn after a `/clear`).
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_ended']])
    await vi.advanceTimersByTimeAsync(400)
    s1.push(turn('c3'))
    await vi.advanceTimersByTimeAsync(600)
    expect(t.pushes('g1')).toEqual([['turn_ended'], ['ask c3']])
    // Its answer lands after that read: the next one takes it.
    await vi.advanceTimersByTimeAsync(1000)
    say(s1[2], 'answer c3')
    await vi.advanceTimersByTimeAsync(1000)
    expect(readsAt()).toEqual([0, 1000, 3000])
    expect(t.pushes('g1')).toEqual([['turn_ended'], ['ask c3'], ['answer c3']])

    await vi.advanceTimersByTimeAsync(10 * CHAT_READ_EVERY_MS)
    expect(readsAt()).toEqual([0, 1000, 3000])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reads again a change whose read found nothing new, until a newer change, which cancels it', async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    t.clear()
    const readsAt = () => [...new Set(t.links.times)]

    // A turn's start told before its prompt is written.
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    s1.push(turn('c3'))
    await nextSecond()
    expect(t.pushes('g1')).toEqual([['turn_started'], ['ask c3']])

    // A question opened, and the turn wrote on before it: found at once, so it is not read again, and the start's
    // read at 3 s is cancelled.
    await vi.advanceTimersByTimeAsync(500)
    say(s1[2], 'which one?')
    t.chat.heard('a1', 'commander_question', { agentId: 'a1', requestId: 'q1' })
    await vi.advanceTimersByTimeAsync(500)
    expect(t.pushes('g1')).toEqual([['turn_started'], ['ask c3'], ['which one?']])
    await vi.advanceTimersByTimeAsync(10 * CHAT_READ_EVERY_MS)
    expect(readsAt()).toEqual([0, 1000, 2000])
    expect(vi.getTimerCount()).toBe(0)

    // A newer change before the first read again: its read found the answer, so none follows, at 1 s or at 3 s.
    t.clear()
    t.chat.heard('a1', 'commander_question_close', { agentId: 'a1', requestId: 'q1' })
    await vi.advanceTimersByTimeAsync(500)
    say(s1[2], 'this one')
    t.chat.heard('a1', 'commander_question', { agentId: 'a1', requestId: 'q2' })
    await vi.advanceTimersByTimeAsync(10 * CHAT_READ_EVERY_MS)
    expect(readsAt()).toEqual([12_000, 13_000])
    expect(t.pushes('g1')).toEqual([['this one']])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("reads a turn's end again though its read found the turn: the answer may come after the end", async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    t.clear()

    s1.push(turn('c3'))
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    await vi.advanceTimersByTimeAsync(2000)
    say(s1[2], 'answer c3')
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.pushes('g1')).toEqual([['ask c3', 'turn_ended'], ['answer c3']])
  })

  it('reads a turn again for the windows still open, and for none once the last has closed', async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    await t.chat.read('g2', 'a1', mark('s1', 'c1'))
    t.clear()

    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    t.chat.unfollow('g2')
    s1.push(turn('c3', 'answer c3'))
    await nextSecond()
    expect(t.pushes('g1')).toEqual([['turn_ended'], of('c3')])
    expect(t.pushes('g2')).toEqual([['turn_ended']])

    // The last window closes before the read at 3 s.
    const asked = t.links.asked.length
    t.chat.unfollow('g1')
    say(s1[2], 'more')
    await vi.advanceTimersByTimeAsync(10 * CHAT_READ_EVERY_MS)
    expect(t.links.asked).toHaveLength(asked)
    expect(t.pushes('g1')).toEqual([['turn_ended'], of('c3')])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives each guest only what came after its own join and its own mark', async () => {
    const s1 = [turn('c1', 'answer c1'), turn('c2', 'a', 'b')]
    const t = setup({ s1 })
    expect(contents(await t.chat.read('g1', 'a1', mark('s1', 'c1')))).toEqual(['ask c2', 'a', 'b'])
    say(s1[1], 'c')
    s1.push(turn('c3', 'answer c3'), turn('c4'))
    expect(contents(await t.chat.read('g2', 'a1', mark('s1', 'c3')))).toEqual(['ask c4'])
    say(s1[3], 'd')
    s1.push(turn('c5', 'answer c5'))
    t.clear()

    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.links.asked).toHaveLength(4)
    expect(t.pushes('g1')).toEqual([['turn_started', 'c', ...of('c3'), 'ask c4', 'd', ...of('c5')]])
    expect(t.pushes('g2')).toEqual([['turn_started', 'd', ...of('c5')]])
  })

  it('shows none of the turn that was running when the grant began, live either', async () => {
    const s1 = [...turns('c', 5), turn('c6', 'before the grant')]
    const t = setup({ s1 })
    expect(await t.chat.read('g1', 'a1', mark('s1', 'c6'))).toMatchObject({ events: [], more: false })

    say(s1[5], 'after the grant')
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started']])

    s1.push(turn('c7', 'answer c7'))
    await nextSecond()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    // Once the mark's turn is behind the walk, all of it is after the mark.
    await quiet()
    s1.push(turn('c8', 'answer c8'))
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started'], [...of('c7'), 'turn_ended'], [...of('c8'), 'turn_ended']])
  })

  it('pushes nothing of the mark\'s turn grown past a page, and what comes after it', async () => {
    const s1 = [...turns('c', 5), turn('c6', 'before the grant')]
    const t = setup({ s1 })
    expect(await t.chat.read('g1', 'a1', mark('s1', 'c6'))).toMatchObject({ events: [], more: false })

    // The core cuts the turn once it outgrows a page: its newer part's cursor is not the mark.
    s1.push(cutPage('c6-cut', 'after the grant'))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started']])

    await quiet()
    s1.push(turn('c7', 'answer c7'))
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started'], [...of('c7'), 'turn_ended']])
  })

  it('pushes nothing from before a mark taken at a cut no page names any more', async () => {
    // The mark was taken while the running turn was already past a page, at a cut that moves on as the turn grows.
    const s1 = [...turns('c', 5), turn('c6', 'before the grant'), cutPage('c6-now', 'still before it')]
    const t = setup({ s1 })
    expect(await t.chat.read('g1', 'a1', mark('s1', 'c6-then'))).toMatchObject({ events: [], more: false })

    s1[6].cursor = 'c6-later'
    say(s1[6], 'after the grant')
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started']])

    await quiet()
    s1[6].cursor = 'c6-last'
    s1.push(turn('c7', 'answer c7'))
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started'], [...of('c7'), 'turn_ended']])
  })

  it('walks back at most four turns, pushing what it missed once', async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    t.clear()

    s1.push(...turns('c', 5).slice(2))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.links.asked).toHaveLength(4)
    expect(t.pushes('g1')).toEqual([['turn_started', ...of('c3', 'c4', 'c5')]])

    await nextSecond()
    t.chat.heard('a1', 'commander_question', { agentId: 'a1', requestId: 'q1' })
    await settle()
    expect(t.pushes('g1')).toHaveLength(1)

    await quiet()
    t.clear()
    s1.push(...turns('c', 11).slice(5))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(CHAT_PUSH_TURNS).toBe(4)
    expect(t.links.asked).toHaveLength(4)
    expect(t.pushes('g1')).toEqual([['turn_started', ...of('c8', 'c9', 'c10', 'c11')]])
  })

  it('pushes nothing from before a live-only session, the mark\'s own included, only what comes after', async () => {
    const s1 = turns('c', 3)
    const s2 = turns('o', 3)
    const t = setup({ s1, s2 })
    const m = mark('s1', 'c1')
    await t.chat.read('g1', 'a1', m)
    s1.push(turn('c4', 'answer c4'))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    await t.chat.read('g2', 'a1', m)
    t.clear()

    // The agent resumed an older conversation: its turns are from before the grant.
    t.state.current.a1 = 's2'
    await nextSecond()
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started']])
    expect(t.pushes('g2')).toEqual([['turn_started']])

    say(s2[2], 'late')
    expect(await t.chat.read('g3', 'a1', m)).toMatchObject({ events: [], more: false })
    s2.push(turn('d4', 'answer d4'))
    await nextSecond()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started'], ['late', ...of('d4'), 'turn_ended']])
    expect(t.pushes('g3')).toEqual([[...of('d4'), 'turn_ended']])

    // Back to the mark's session, resumed: what it holds is not pushed again, what comes after is.
    await quiet()
    t.clear()
    s1.push(turn('c5', 'answer c5'))
    t.state.current.a1 = 's1'
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    s1.push(turn('c6', 'answer c6'))
    await nextSecond()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    for (const guest of ['g1', 'g2', 'g3']) expect(t.pushes(guest)).toEqual([['turn_started'], [...of('c6'), 'turn_ended']])
  })

  it('pushes every turn of a session that was empty when its guest read it (A5)', async () => {
    const s1: FakeTurn[] = []
    const t = setup({ s1 })
    expect(await t.chat.read('g1', 'a1', mark('s1', null))).toEqual({ events: [], more: false })
    s1.push(turn('c1', 'answer c1'))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    s1.push(turn('c2', 'answer c2'))
    await nextSecond()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started', ...of('c1')], [...of('c2'), 'turn_ended']])
  })

  it('pushes the words of a later session\'s turn to a guest who opened Chat while it was empty, and reads it none', async () => {
    // After a `/clear`: the new session is live only, and the first read after its turn ended holds all of it (#5676,
    // end to end step 12, where the guest got the turn's end alone).
    const s1 = turns('c', 2)
    const s2: FakeTurn[] = []
    const t = setup({ s1, s2 }, { a1: 's2' })
    const m = mark('s1', 'c1')
    expect(await t.chat.read('g1', 'a1', m)).toEqual({ events: [], more: false })
    s2.push(turn('d1', 'answer d1'))
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    await quiet()
    expect(t.pushes('g1')).toEqual([[...of('d1'), 'turn_ended']])
    expect(await t.chat.read('g1', 'a1', m)).toEqual({ events: [], more: false })

    // It follows on from there: its next turn is pushed once.
    s2.push(turn('d2'))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    say(s2[1], 'answer d2')
    await nextSecond()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    await quiet()
    expect(t.pushes('g1')).toEqual([[...of('d1'), 'turn_ended'], ['turn_started', 'ask d2'], ['answer d2', 'turn_ended']])
  })

  it('pushes nothing, not even a turn\'s start, for a session whose newest turn has no cursor', async () => {
    const s1 = [turn(null, 'hello')]
    const t = setup({ s1 })
    expect(await t.chat.read('g1', 'a1', mark('s1', null))).toEqual({ events: [], more: false })
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.pushed).toEqual([])

    // A turn with no cursor ends a walk as it ends a page; what a read could not place is not pushed.
    await quiet()
    s1.push(turn('c2', 'answer c2'))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    s1.push(turn('c3', 'answer c3'))
    await nextSecond()
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started'], ['turn_started', ...of('c3')]])
  })

  it('pages back only from a cursor it handed this guest, under this mark, the last 64 of them', async () => {
    let clock = 0
    // Each history read takes the page's whole time: a page is one turn.
    const t = setup({ s1: turns('c', 70) }, { a1: 's1' }, () => (clock += 10_000))
    const m0 = mark('s1', null)
    const first = await t.chat.read('g1', 'a1', m0)
    expect(first).toMatchObject({ before: 'c70', more: true })
    expect(await t.chat.read('g1', 'a1', m0)).toMatchObject({ before: 'c70', more: true })
    t.clear()

    expect(await t.chat.read('g1', 'a1', m0, 'c50')).toEqual({ events: [], more: false })
    expect(await t.chat.read('g2', 'a1', m0, 'c70')).toEqual({ events: [], more: false })
    expect(await t.chat.read('g1', 'a2', m0, 'c70')).toEqual({ events: [], more: false })
    expect(await t.chat.read('g1', 'a1', mark('s2', null), 'c70')).toEqual({ events: [], more: false })
    expect(t.links.asked).toEqual([])

    let before = 'c70'
    for (let n = 0; n < CHAT_HANDED_MAX; n++) before = (await t.chat.read('g1', 'a1', m0, before)).before!
    expect(before).toBe('c6')
    t.clear()
    expect(await t.chat.read('g1', 'a1', m0, 'c70')).toEqual({ events: [], more: false })
    expect(t.links.asked).toEqual([])
    expect(contents(await t.chat.read('g1', 'a1', m0, 'c69'))).toEqual(of('c68'))

    // Added again, with a new mark: read under it, and no cursor handed under the old one pages.
    const m1 = mark('s1', 'c70')
    expect(await t.chat.read('g1', 'a1', m1)).toEqual({ events: [], more: false })
    t.clear()
    expect(await t.chat.read('g1', 'a1', m1, 'c69')).toEqual({ events: [], more: false })
    t.state.current.a1 = null
    expect(await t.chat.read('g1', 'a1', m1, 'c70')).toEqual({ events: [], more: false })
    expect(t.links.asked).toEqual([])
  })

  it('takes a cursor back only in the session it was handed in, back in the mark\'s session too', async () => {
    // A Codex cursor (`codex:N`) reads in any session.
    const t = setup({ s1: turns('codex:', 70), s2: turns('codex:', 90) })
    const m = mark('s1', 'codex:60')
    expect(await t.chat.read('g1', 'a1', m)).toMatchObject({ before: 'codex:61', more: false })
    t.state.current.a1 = 's2'
    // The session the agent moved to is live-only (A4): its page hands no cursor.
    expect(await t.chat.read('g1', 'a1', m)).toEqual({ events: [], more: false })
    t.clear()

    // In s2 it would read the turns before it there.
    expect(await t.chat.read('g1', 'a1', m, 'codex:61')).toEqual({ events: [], more: false })
    expect(t.links.asked).toEqual([])

    t.state.current.a1 = 's1'
    expect(await t.chat.read('g1', 'a1', m, 'codex:61')).toEqual({ events: [], more: false })
    expect(t.links.asked).toEqual([{ type: 'session_get', sessionId: 's1', limit: 1, before: 'codex:61' }])
  })

  it('shows a mark that found no session nothing of the session it first sees but its next turns', async () => {
    const s1 = [turn('c1')]
    const t = setup({ s1 })
    const m = mark(null, null)
    expect(await t.chat.read('g1', 'a1', m)).toMatchObject({ events: [], more: false })

    say(s1[0], 'reply to a prompt from before the grant')
    s1.push(turn('c2', 'answer c2'))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    s1.push(turn('c3', 'answer c3'))
    await nextSecond()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started', ...of('c2')], [...of('c3'), 'turn_ended']])
    // Read again on the same window: from where it began, not from the session's start.
    expect(contents(await t.chat.read('g1', 'a1', m))).toEqual(of('c2', 'c3'))
  })

  it("hands the owner, once, where a mark that found no session has its guest's Chat begin", async () => {
    const s1 = [turn('c1')]
    const s2: FakeTurn[] = []
    const fenced: Array<[string, ChatMark, string]> = []
    const t = setup({ s1, s2 }, { a1: 's1', a2: null }, undefined, { saveSessionMark: (...args) => { fenced.push(args) } })
    // Met in a read.
    await t.chat.read('g1', 'a1', mark(null, null))
    expect(fenced).toEqual([['a1', mark('s1', 'c1'), 'g1']])
    s1.push(turn('c2', 'answer c2'))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    await t.chat.read('g1', 'a1', mark(null, null))
    expect(fenced).toHaveLength(1)

    // Met in a push, by a first session bound after the read.
    await t.chat.read('g2', 'a2', mark(null, null))
    t.state.current.a2 = 's2'
    s2.push(turn('d1', 'answer d1'))
    t.chat.heard('a2', 'agent_activity', { agentId: 'a2', state: 'working' })
    await settle()
    s2.push(turn('d2', 'answer d2'))
    await nextSecond()
    t.chat.heard('a2', 'turn_ended', { agentId: 'a2', state: 'idle' })
    await settle()
    expect(fenced).toEqual([['a1', mark('s1', 'c1'), 'g1'], ['a2', mark('s2', 'd1'), 'g2']])
  })

  it('shows a mark that found no session nothing of a first session bound after the read, though empty at first', async () => {
    const s1: FakeTurn[] = []
    const t = setup({ s1 }, { a1: null })
    const m = mark(null, null)
    expect(await t.chat.read('g1', 'a1', m)).toEqual({ events: [], more: false })
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started']])

    // Codex binds its first thread once its first turn has started, and writes it after.
    t.state.current.a1 = 's1'
    await quiet()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    await quiet()
    s1.push(turn('c1', 'reply to a prompt from before the grant'))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    s1.push(turn('c2', 'answer c2'))
    await nextSecond()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started'], ['turn_ended'], ['turn_started'], [...of('c2'), 'turn_ended']])
  })

  it('shows a mark that found no session nothing of the first turn of a session bound but empty at its read', async () => {
    // Bound means Codex's first turn has started: what it writes may have begun before the grant, so the session's
    // start is never this mark, only the first turn written there (leader, 2026-12-18).
    const s1: FakeTurn[] = []
    const fenced: ChatMark[] = []
    const t = setup({ s1 }, { a1: 's1' }, undefined, { saveSessionMark: (_agentId, fence) => { fenced.push(fence) } })
    const m = mark(null, null)
    expect(await t.chat.read('g1', 'a1', m)).toEqual({ events: [], more: false })
    expect(fenced).toEqual([])
    s1.push(turn('c1', 'reply to a prompt from before the grant'))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    s1.push(turn('c2', 'answer c2'))
    await nextSecond()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started'], [...of('c2'), 'turn_ended']])
    expect(fenced).toEqual([mark('s1', 'c1')])
    expect(contents(await t.chat.read('g1', 'a1', m))).toEqual(of('c2'))
  })

  it('pushes a guest nothing until its read says where it joined, and only what came after', async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    t.clear()

    t.links.hold()
    const reading = t.chat.read('g2', 'a1', mark('s1', 'c1'))
    await settle()
    say(s1[1], 'more')
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    // The push read waits for the read under way.
    expect(t.links.asked).toHaveLength(1)
    t.links.release()
    expect(contents(await reading)).toEqual([...of('c2'), 'more'])
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started', 'more']])
    expect(t.pushes('g2')).toEqual([['turn_started']])
  })

  it('pushes a guest whose read failed nothing until it reads again', async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    t.links.failing = true
    await expect(t.chat.read('g1', 'a1', mark('s1', 'c1'))).rejects.toBeInstanceOf(ChatUnavailable)
    t.links.failing = false
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    expect(t.pushed).toEqual([])

    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    s1.push(turn('c3', 'answer c3'))
    await nextSecond()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    await settle()
    expect(t.pushes('g1')).toEqual([[...of('c3'), 'turn_ended']])
  })

  it('pushes the markers alone while the line is lost, and the missed turns once after', async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    t.links.failing = true
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    s1.push(turn('c3', 'answer c3'), turn('c4', 'answer c4'))
    // A read that failed is read again at 1 s and 3 s, which fail too.
    await quiet()
    expect([...new Set(t.links.times)]).toEqual([0, 1000, 3000])

    t.links.failing = false
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    await nextSecond()
    t.chat.heard('a1', 'commander_question', { agentId: 'a1', requestId: 'q1' })
    await settle()
    expect(t.pushes('g1')).toEqual([['turn_started'], ['turn_started', ...of('c3', 'c4')]])
  })

  it('reads nothing more for an agent its last guest left while a read ran', async () => {
    const t = setup({ s1: turns('c', 2) })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    t.clear()
    t.links.hold()
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    t.chat.unfollow('g1')
    t.links.release()
    await vi.advanceTimersByTimeAsync(5 * CHAT_READ_EVERY_MS)
    expect(t.links.asked).toHaveLength(1)
    expect(t.pushed).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a push within a page, its newest events', async () => {
    const s1 = turns('c', 2)
    const t = setup({ s1 })
    await t.chat.read('g1', 'a1', mark('s1', 'c1'))
    s1.push({ cursor: 'c3', events: [{ type: 'user_message', payload: { content: 'ask c3' } },
      ...['a', 'b', 'c', 'd', 'e'].map((letter) => said(letter.repeat(60 * 1024)))] })
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    const [push] = t.pushed
    expect(words(push.events).map((word) => (word as string)[0])).toEqual(['t', 'b', 'c', 'd', 'e'])
    expect(Buffer.byteLength(JSON.stringify(push.events.slice(1)))).toBeLessThanOrEqual(CHAT_PAGE_MAX_BYTES)
  })

  it('has at most four history reads at the daemon at once', async () => {
    const sessions = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`s${n}`, turns(`c${n}-`, 1)]))
    const t = setup(sessions, Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`a${n}`, `s${n}`])))
    t.links.hold()
    const pages = [1, 2, 3, 4, 5, 6].map((n) => t.chat.read(`g${n}`, `a${n}`, mark(`s${n}`, null)))
    await settle()
    expect(t.links.outstanding).toBe(CHAT_READS_AT_ONCE)
    t.links.release()
    expect((await Promise.all(pages)).map(contents)).toEqual([1, 2, 3, 4, 5, 6].map((n) => of(`c${n}-1`)))
    expect(t.links.most).toBe(4)
  })

  it("reads grants' marks four at once, one read for each agent's callers meanwhile", async () => {
    const ids = [1, 2, 3, 4, 5, 6]
    const sessions = Object.fromEntries(ids.map((n) => [`s${n}`, turns(`c${n}-`, 2)]))
    const t = setup(sessions, { ...Object.fromEntries(ids.map((n) => [`a${n}`, `s${n}`])), a7: null })
    t.links.hold()
    const marks = ids.map((n) => t.chat.markOf(`a${n}`))
    const again = t.chat.markOf('a1')
    await settle()
    expect(t.links.outstanding).toBe(CHAT_READS_AT_ONCE)
    t.links.release()
    expect(await Promise.all(marks)).toEqual(ids.map((n) => mark(`s${n}`, `c${n}-2`)))
    expect(await again).toEqual(mark('s1', 'c1-2'))
    expect(t.links.asked).toHaveLength(6)
    expect(t.links.most).toBe(CHAT_READS_AT_ONCE)

    // Once answered, the next caller reads afresh; an agent with no session is read nothing.
    sessions.s1.push(turn('c1-3', 'answer c1-3'))
    expect(await t.chat.markOf('a1')).toEqual(mark('s1', 'c1-3'))
    expect(await t.chat.markOf('a7')).toEqual(mark(null, null))
    expect(t.links.asked).toHaveLength(7)
  })

  it('refuses at once a read past 32 waiting for a read slot, so a flood grows nothing', async () => {
    const ids = [...Array(37).keys()].map((n) => n + 1)
    const sessions = Object.fromEntries(ids.map((n) => [`s${n}`, turns(`c${n}-`, 1)]))
    const t = setup(sessions, Object.fromEntries(ids.map((n) => [`a${n}`, `s${n}`])))
    t.links.hold()
    const pages = ids.slice(0, 36).map((n) => t.chat.read(`g${n}`, `a${n}`, mark(`s${n}`, null)))
    await settle()
    expect(t.links.outstanding).toBe(CHAT_READS_AT_ONCE)
    let refused: unknown
    void t.chat.read('g37', 'a37', mark('s37', null)).catch((error: unknown) => { refused = error })
    await settle()
    expect(refused).toBeInstanceOf(ChatUnavailable)
    t.links.release()
    expect((await Promise.all(pages)).map(contents)).toEqual(ids.slice(0, 36).map((n) => of(`c${n}-1`)))
    expect(t.links.asked).toHaveLength(36)
  })

  it("refuses at once a guest's read past 32 waiting their turn at one agent", async () => {
    const t = setup({ s1: turns('c', 1) })
    t.links.hold()
    // One read runs, and 32 wait their turn behind it.
    const reads = [...Array(33).keys()].map((n) => t.chat.read(`g${n + 1}`, 'a1', mark('s1', null)))
    await settle()
    let refused: unknown
    void t.chat.read('g34', 'a1', mark('s1', null)).catch((error: unknown) => { refused = error })
    await settle()
    expect(refused).toBeInstanceOf(ChatUnavailable)
    t.links.release()
    expect((await Promise.all(reads)).map(contents)).toEqual(Array(33).fill(of('c1')))
    expect(t.links.asked).toHaveLength(33)
    // Each read leaves the line as it ends.
    expect(contents(await t.chat.read('g34', 'a1', mark('s1', null)))).toEqual(of('c1'))
  })

  it("counts a page's wait for a read slot in its deadline", async () => {
    const sessions = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`s${n}`, turns(`c${n}-`, 1)]))
    const t = setup(sessions, Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`a${n}`, `s${n}`])))
    t.links.hold()
    const pages = [1, 2, 3, 4].map((n) => t.chat.read(`g${n}`, `a${n}`, mark(`s${n}`, null)))
    await settle()
    const late = t.chat.read('g5', 'a5', mark('s5', null))
    await vi.advanceTimersByTimeAsync(4_000)
    t.links.release()
    await Promise.all(pages)
    expect(contents(await late)).toEqual(of('c5-1'))
    expect(t.links.within).toEqual([10_000, 10_000, 10_000, 10_000, 6_000])
  })

  it('fails a page whose wait for a read slot outlasts its deadline, asking the daemon nothing', async () => {
    const sessions = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`s${n}`, turns(`c${n}-`, 1)]))
    const t = setup(sessions, Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`a${n}`, `s${n}`])))
    t.links.hold()
    const pages = [1, 2, 3, 4].map((n) => t.chat.read(`g${n}`, `a${n}`, mark(`s${n}`, null)))
    await settle()
    let failed: unknown
    const late = t.chat.read('g5', 'a5', mark('s5', null)).catch((error: unknown) => { failed = error })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(failed).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(failed).toBeInstanceOf(ChatUnavailable)
    t.links.release()
    await Promise.all([...pages, late])
    expect(t.links.asked).toHaveLength(4)
    expect(vi.getTimerCount()).toBe(0)

    // The page that left the line took no slot with it: four reads go at once again.
    t.links.hold()
    const again = [1, 2, 3, 4].map((n) => t.chat.read(`g${n}`, `a${n}`, mark(`s${n}`, null)))
    await settle()
    expect(t.links.outstanding).toBe(CHAT_READS_AT_ONCE)
    t.links.release()
    await Promise.all(again)
  })

  it('keeps a push read waiting for its slot however long the pages before it take: it has no deadline', async () => {
    const sessions = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`s${n}`, turns(`c${n}-`, 1)]))
    const t = setup(sessions, Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`a${n}`, `s${n}`])))
    await t.chat.read('g5', 'a5', mark('s5', null))
    t.clear()
    t.links.hold()
    const pages = [1, 2, 3, 4].map((n) => t.chat.read(`g${n}`, `a${n}`, mark(`s${n}`, null)))
    await settle()
    say(sessions.s5[0], 'more')
    t.chat.heard('a5', 'agent_activity', { agentId: 'a5', state: 'working' })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(t.links.asked).toHaveLength(4)
    t.links.release()
    await Promise.all(pages)
    await settle()
    expect(t.pushes('g5')).toEqual([['turn_started', 'more']])
    expect(t.links.within.at(-1)).toBeUndefined()
  })

  it('sends a message to the agent and says what became of it', async () => {
    const t = setup({ s1: [] })
    expect(await t.chat.send('a1', 'hello')).toBe('sent')
    t.links.postAnswer = 'unavailable'
    expect(await t.chat.send('a1', 'again')).toBe('unavailable')
    expect(t.links.posted).toEqual([['message', { agentId: 'a1', content: 'hello' }], ['message', { agentId: 'a1', content: 'again' }]])
    // The guest may no longer send by the time its line opens.
    expect(await t.chat.send('a1', 'late', () => false)).toBe('withdrawn')
    expect(t.links.posted).toHaveLength(2)
  })

  it('stops every timer and line, and reads nothing after', async () => {
    const t = setup({ s1: turns('c', 2) }, { a1: 's1', a2: 's1' })
    await t.chat.read('g1', 'a1', mark('s1', null))
    t.chat.heard('a1', 'agent_activity', working)
    await settle()
    t.chat.heard('a1', 'turn_ended', { agentId: 'a1', state: 'idle' })
    // Another agent's change, read again at 1 s.
    await t.chat.read('g2', 'a2', mark('s1', null))
    t.chat.heard('a2', 'turn_ended', { agentId: 'a2', state: 'idle' })
    await settle()
    expect(vi.getTimerCount()).toBe(2)
    t.chat.stop()
    expect(vi.getTimerCount()).toBe(0)
    expect(t.links.stopped).toBe(true)
    expect(t.chat.followed()).toEqual([])
    t.chat.heard('a1', 'agent_activity', working)
    expect(vi.getTimerCount()).toBe(0)
    await expect(t.chat.read('g1', 'a1', mark('s1', null))).rejects.toBeInstanceOf(ChatUnavailable)
  })
})
