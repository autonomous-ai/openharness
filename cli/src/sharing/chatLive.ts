/**
 * A shared agent followed live for its guests (#5676): while a guest's Chat is open, Share watches the agent, and on
 * each change it is told reads the agent's newest turns and pushes each guest what is new to it.
 *
 * - **Live moves per turn (A1).** Share's lines to the daemon are a tool's, and a tool's watch (`agents_watch`) is told
 *   states only, never what the agent wrote (core/toolWatches.ts); an experiment never makes the core tell it more. So
 *   Chat moves when the agent starts working, asks or closes a question and ends its turn, each a read of the newest
 *   turns, at most one a second for each agent: never at each tool step, nor word by word.
 * - **A change is read again while its turn may be missing.** A turn's end, or its start, is told before the
 *   transcript holds the turn (Claude Code's transcript may lag its Stop; a 73 ms turn after a `/clear` was read
 *   without its words and the guest waited for the next turn, #5676). So after a turn's end, or a change whose read
 *   found nothing new, the history is read again about 1 s and 3 s later (`CHAT_FOLLOW_UP_MS`): no more, none once a
 *   newer change is heard (its own read decides), and none once the agent's last guest has gone.
 * - **Each guest gets only its own.** A push carries what came after the agent's last push, and for each guest only
 *   what came after where its last read left it (its join) and after its grant's mark. A session the agent moved to
 *   after the mark's is live-only (A4): none of what it held is read or pushed, only what comes after. A read and a
 *   push of one agent never overlap, so a join and a push see the transcript in the order they came: a join no push
 *   walked over is older than all the push holds.
 * - **No cursor, no Chat (A6).** A session whose newest turn has no cursor pushes nothing, not even a turn's start,
 *   and a turn with none ends a walk as it ends a page.
 * - **A cut ends a walk** (chat.ts): a push walks back to a turn the core cut for its length and no further, so the
 *   mark's own turn grown past a page, or a mark at a cut no page names any more, lets nothing from before it through.
 *   The cut turn, which holds no events, is kept as the walk's oldest: a newest turn that is cut is still where a push
 *   left the transcript, and where a mark that found no session is fenced.
 * - **A mark that found no session** (a Codex agent binds its thread only once its first turn has started, so a grant
 *   given in that moment finds none) never shows a session from its start: each guest's Chat begins after the newest
 *   turn Share first sees there, its mark from then on, so the prompt of a turn begun before the grant never shows
 *   (leader, 2026-12-18). It lasts while the guest's window is open, and is handed to the owner to save on the grant
 *   (`saveSessionMark`), so the guest's next windows begin there too.
 * - **`before` is Share's own.** A guest pages back only from a cursor Share handed it, under its mark and in the
 *   session the agent is in: a cursor names a place in one session, and a Codex `codex:N` reads in any, so one from
 *   another session could page from before the mark. Any other gets an empty page, and the core is never asked.
 */
import {
  CHAT_PAGE_MAX_BYTES, NO_CURSOR, chatPage, markOf as sessionMark, turnBefore, type ChatEvent, type ChatPage, type Turn,
} from './chat.js'
import { ChatUnavailable, type ChatLinks, type ChatRequests, type Posted } from './chatLinks.js'
import type { ChatMark } from './grants.js'

type Payload = Record<string, unknown>

/** At most one history read a second for each agent: the guest's window budget is sized for a push a second. */
export const CHAT_READ_EVERY_MS = 1000
/** When a change's read may have come before the history held its turn, it is read again about this long after that
 *  read ended (see the top), each from the end of the read before it: at least a second apart, so the pacing above
 *  holds. */
export const CHAT_FOLLOW_UP_MS: readonly number[] = [1000, 3000]
/** A push walks back at most this many turns: what a lost line missed comes, up to these. */
export const CHAT_PUSH_TURNS = 4
/** The cursors kept for each guest to page back from. */
export const CHAT_HANDED_MAX = 64
/** History reads Share has at the daemon at once, for every agent and guest together. */
export const CHAT_READS_AT_ONCE = 4
/** Reads waiting for one of those slots, and a guest's reads waiting their turn at one agent, at most: past it a read
 *  is refused at once, so a flood of them cannot grow Share's memory. A phone reads one page at a time. */
export const CHAT_WAITING_MAX = 32

export interface ShareChatDeps {
  links: Pick<ChatLinks, 'request' | 'post' | 'watch' | 'unwatch' | 'stop'>
  sessionOf(agentId: string): string | null
  push(connId: string, agentId: string, events: ChatEvent[]): void
  /** Where a mark that found no session has the guest on [connId] begin (see the top), for the owner to save on its
   *  grant (grants.ts `sessionMarked`). */
  saveSessionMark?(agentId: string, mark: ChatMark, connId: string): void
  now?: () => number
}

/** A place in a session's transcript: a turn and how many of its events (as a guest gets them) were seen, or the
 *  session's start (`cursor: null`). `blind`: its newest turn had no cursor, so what follows it cannot be told (A6). */
interface Place { sessionId: string; cursor: string | null; index: number; blind?: true }

/** The guest's read without `before` is under way: it is pushed nothing until the read says where it joined. */
const JOINING = 'joining'
/** The guest had the agent's last push: whatever comes after it is new to it. */
const FOLLOWING = 'following'

interface Observer {
  agentId: string
  /** Its grant's mark, as its last read without `before` was given it. */
  mark: ChatMark
  /** For a mark that found no session: the newest turn first seen for this guest, its mark from then on. */
  fence: ChatMark | null
  /** Where its last read without `before` left it; null when the agent had no session. */
  join: Place | null | typeof JOINING | typeof FOLLOWING
  /** The cursors handed to it, the newest last, each with the session it names a place in. */
  handed: { sessionId: string; cursor: string }[]
}

interface Followed {
  observers: Set<string>
  /** Where the last push, or before any the first read, left the transcript. */
  at: Place | null
  /** The turn markers heard since the last push read began: a start goes before its events and an end after them,
   *  and a start heard after that end goes last, so the guest's Chat shows the agent working again. */
  started: boolean
  ended: boolean
  restarted: boolean
  /** A change was heard since the last push read began: the next read decides whether it is read again. */
  changed: boolean
  /** The next of `CHAT_FOLLOW_UP_MS` due for the last change (its length: none), and its timer. */
  followUps: number
  followUp: ReturnType<typeof setTimeout> | undefined
  timer: ReturnType<typeof setTimeout> | undefined
  /** When the last push read began. */
  lastRead: number
  reading: boolean
  /** Asked again while a push read ran. */
  again: boolean
  /** Its reads without `before` in its line, the one running included. */
  lined: number
  /** Its reads without `before` and its push reads, one at a time. */
  queue: Promise<unknown>
}

/** A push read: the agent's newest turns, newest first, back to its last push in this session or 4 turns; their
 *  events oldest first, and where each turn's begin among them. */
interface Walk { sessionId: string; turns: Turn[]; events: ChatEvent[]; starts: number[]; at: Place | null }

const STARTED: ChatEvent = { type: 'turn_started', payload: {} }
const ENDED: ChatEvent = { type: 'turn_ended', payload: {} }

export class ShareChat {
  private readonly agents = new Map<string, Followed>()
  private readonly observers = new Map<string, Observer>()
  /** Each agent's mark read under way, shared by every caller meanwhile. */
  private readonly marking = new Map<string, Promise<ChatMark | null>>()
  private readonly now: () => number
  private active = 0
  private readonly waiting: (() => void)[] = []
  private stopped = false
  /** Every history read Share makes for Chat, CHAT_READS_AT_ONCE at a time. */
  private readonly requests: ChatRequests = { request: (type, payload, within) => this.limited(type, payload, within) }

  constructor(private readonly deps: ShareChatDeps) {
    this.now = deps.now ?? Date.now
  }

  /**
   * A page of [agentId]'s chat for the guest on [connId] under [mark]. Without [before] it is the newest page, and the
   * guest follows the agent live from where it leaves off; with one, it is the page before a cursor this read handed
   * the guest in the agent's current session, else empty.
   */
  async read(connId: string, agentId: string, mark: ChatMark, before?: string): Promise<ChatPage> {
    if (this.stopped) throw new ChatUnavailable('Share stopped.')
    if (before !== undefined) return this.older(connId, agentId, mark, before)
    // Its push reads come one at a time (`reading`), so only these can flood the agent's line: one runs, 32 wait.
    if ((this.agents.get(agentId)?.lined ?? 0) > CHAT_WAITING_MAX) throw new ChatUnavailable('Harness is busy.')
    if (this.observers.get(connId)?.agentId !== agentId) this.unfollow(connId)
    const agent = this.follow(agentId)
    const known = this.observers.get(connId)
    // A new mark (the guest removed and added again) starts afresh: no cursor handed under the old one pages.
    const reader: Observer = known && sameMark(known.mark, mark) ? known : { agentId, mark, fence: null, handed: [], join: JOINING }
    // Followed at once, so that a guest who goes while the read waits or runs is let go with it.
    reader.join = JOINING
    this.observers.set(connId, reader)
    agent.observers.add(connId)
    agent.lined++
    return this.inTurn(agent, async () => {
      const sessionId = this.deps.sessionOf(agentId)
      if (sessionId === null) { reader.join = null; return empty() }
      const at = reader.fence ?? reader.mark
      // A later session than the mark's is live-only (A4): its page is empty, and says only where live begins.
      const [page, newest] = await this.pageAndNewest({ sessionId, mark: at })
      const join: Place = newest === NO_CURSOR ? { sessionId, cursor: null, index: 0, blind: true }
        : { sessionId, cursor: newest?.cursor ?? null, index: newest?.events.length ?? 0 }
      reader.join = join
      if (!join.blind) agent.at ??= join
      if (at.sessionId === null && join.cursor !== null) this.fence(connId, reader, { sessionId, cursor: join.cursor })
      this.hand(reader, sessionId, page.before)
      return page
    }).finally(() => { agent.lined-- })
  }

  /** What the watch told of [agentId]: a turn's start or end, or a question opened or closed, each a push read. */
  heard(agentId: string, type: string, payload: Payload): void {
    const agent = this.agents.get(agentId)
    if (!agent) return
    if (type === 'agent_activity') {
      if (payload.state !== 'working') return
      if (agent.ended) agent.restarted = true
      else agent.started = true
    } else if (type === 'turn_ended') {
      agent.ended = true
      agent.restarted = false
    }
    // Anything else is a question opened or closed: chatLinks.ts passes nothing more.
    // A newer change cancels the last one's reads again: its own read decides whether it has any.
    clearTimeout(agent.followUp)
    agent.followUp = undefined
    agent.changed = true
    this.ask(agentId, agent)
  }

  /** Where [agentId]'s transcript stands now, for its grants' marks (chat.ts `markOf`): within the reads' four-at-once
   *  limit, so marking many grants at once never crowds the daemon, and one read for each agent at a time. */
  markOf(agentId: string): Promise<ChatMark | null> {
    let marking = this.marking.get(agentId)
    if (!marking) {
      marking = sessionMark(this.requests, this.deps.sessionOf(agentId)).finally(() => this.marking.delete(agentId))
      this.marking.set(agentId, marking)
    }
    return marking
  }

  /** A control guest's message, as the owner's apps send one, once a line to the daemon is open and only if [still]
   *  says the guest may still send then: what became of it. */
  send(agentId: string, content: string, still?: () => boolean): Promise<Posted> {
    return this.deps.links.post('message', { agentId, content }, still)
  }

  /** The guest on [connId] closed: with an agent's last guest go its watch, its timer and where it stood. */
  unfollow(connId: string): void {
    const observer = this.observers.get(connId)
    if (!observer) return
    this.observers.delete(connId)
    const agent = this.agents.get(observer.agentId)!
    agent.observers.delete(connId)
    if (agent.observers.size) return
    clearTimeout(agent.timer)
    clearTimeout(agent.followUp)
    this.agents.delete(observer.agentId)
    this.deps.links.unwatch(observer.agentId)
  }

  stop(): void {
    this.stopped = true
    // A read under way finds no guest left to push to, and asks for no other.
    for (const agent of this.agents.values()) { clearTimeout(agent.timer); clearTimeout(agent.followUp); agent.observers.clear() }
    this.agents.clear()
    this.observers.clear()
    this.deps.links.stop()
  }

  /** The agents followed now. For tests: an agent's state goes with its last guest. */
  followed(): string[] { return [...this.agents.keys()] }

  /** The page before [before]: only a cursor handed this guest, under this mark, in the session the agent is in. */
  private async older(connId: string, agentId: string, mark: ChatMark, before: string): Promise<ChatPage> {
    const reader = this.observers.get(connId)
    const sessionId = this.deps.sessionOf(agentId)
    if (!reader || reader.agentId !== agentId || !sameMark(reader.mark, mark) || sessionId === null
      || !reader.handed.some((given) => given.sessionId === sessionId && given.cursor === before)) return empty()
    const at = reader.fence ?? reader.mark
    const page = await chatPage(this.requests, { sessionId, mark: at, before }, this.now)
    this.hand(reader, sessionId, page.before)
    return page
  }

  /** A page, and the session's newest turn as that page found it: its first answer, read again rather than asked
   *  twice. chatPage's first request is always the newest turn, as a read without `before` starts there. */
  private async pageAndNewest(at: Parameters<typeof chatPage>[1]): Promise<[ChatPage, Turn | null | typeof NO_CURSOR]> {
    let first: Promise<Payload> | undefined
    const page = await chatPage({
      request: (type, payload, within) => {
        const reply = this.requests.request(type, payload, within)
        first ??= reply
        return reply
      },
    }, at, this.now)
    return [page, await turnBefore({ request: () => first! }, at.sessionId)]
  }

  /** A mark that found no session met one: its guest's Chat begins after [fence] from now on. */
  private fence(connId: string, observer: Observer, fence: ChatMark): void {
    observer.fence = fence
    this.deps.saveSessionMark?.(observer.agentId, fence, connId)
  }

  private hand(reader: Observer, sessionId: string, cursor: string | undefined): void {
    if (cursor === undefined) return
    const others = reader.handed.filter((given) => given.sessionId !== sessionId || given.cursor !== cursor)
    reader.handed = [...others, { sessionId, cursor }].slice(-CHAT_HANDED_MAX)
  }

  private follow(agentId: string): Followed {
    let agent = this.agents.get(agentId)
    if (!agent) {
      agent = { observers: new Set(), at: null, started: false, ended: false, restarted: false, changed: false,
        followUps: CHAT_FOLLOW_UP_MS.length, followUp: undefined, timer: undefined, lastRead: -Infinity, reading: false,
        again: false, lined: 0, queue: Promise.resolve() }
      this.agents.set(agentId, agent)
      // A watch the daemon refuses is tried again by the links while the agent stays watched (chatLinks.ts `refused`).
      void this.deps.links.watch(agentId)
    }
    return agent
  }

  /** A push read, at most one a second: one asked within the second comes at its end, and one asked while a read runs
   *  comes after it. */
  private ask(agentId: string, agent: Followed): void {
    if (agent.reading) { agent.again = true; return }
    if (agent.timer) return
    const wait = agent.lastRead + CHAT_READ_EVERY_MS - this.now()
    if (wait > 0) agent.timer = setTimeout(() => { agent.timer = undefined; void this.pushRead(agentId, agent) }, wait)
    else void this.pushRead(agentId, agent)
  }

  private async pushRead(agentId: string, agent: Followed): Promise<void> {
    agent.reading = true
    agent.lastRead = this.now()
    try {
      await this.inTurn(agent, async () => {
        const { changed, ended } = agent
        const found = await this.push(agentId, agent)
        // A turn's end, or a change this read found nothing new of, may have come before the history held its turn:
        // it is read again (see the top). A newer change heard meanwhile is read next, and that read decides again.
        if (changed) agent.followUps = ended || !found ? 0 : CHAT_FOLLOW_UP_MS.length
      })
    } finally {
      agent.reading = false
      // An agent whose last guest went meanwhile is read no more.
      if (agent.again && agent.observers.size) { agent.again = false; this.ask(agentId, agent) }
    }
    this.followUp(agentId, agent)
  }

  /** The last change's next read again (`CHAT_FOLLOW_UP_MS`), if one is due: none while a newer change is read or waits
   *  its second, nor for an agent whose last guest went. */
  private followUp(agentId: string, agent: Followed): void {
    const step = agent.followUps
    if (step >= CHAT_FOLLOW_UP_MS.length || agent.reading || agent.timer || !agent.observers.size) return
    agent.followUps++
    agent.followUp = setTimeout(() => { agent.followUp = undefined; this.ask(agentId, agent) },
      CHAT_FOLLOW_UP_MS[step] - (step ? CHAT_FOLLOW_UP_MS[step - 1] : 0))
  }

  /** What is new to each guest, pushed: whether the read found anything after the agent's last push. */
  private async push(agentId: string, agent: Followed): Promise<boolean> {
    const { started, ended, restarted } = agent
    agent.started = agent.ended = agent.restarted = agent.changed = false
    const sessionId = this.deps.sessionOf(agentId)
    let walk: Walk | null = null
    if (sessionId !== null) {
      try {
        const found = await this.walk(agent, sessionId)
        if (found === NO_CURSOR) return false
        walk = found
      } catch {
        // A read that fails pushes the markers alone. The agent stays where it was, so the next read pushes what this
        // one missed.
      }
    }
    // What the agent's last push carried is not carried again, and a push stays within one page.
    const base = walk?.at ? after(walk, walk.at.cursor, walk.at.index) : 0
    const fits = walk ? newestThatFit(walk.events, base) : 0
    for (const connId of agent.observers) {
      const observer = this.observers.get(connId)!
      if (observer.join === JOINING) continue
      if (walk?.turns.length && observer.mark.sessionId === null && !observer.fence) {
        this.fence(connId, observer, { sessionId: walk.sessionId, cursor: walk.turns[0].cursor })
      }
      const events = walk ? walk.events.slice(Math.max(base, fits, this.startFor(observer, observer.join, walk))) : []
      const sent = [...(started ? [STARTED] : []), ...events, ...(ended ? [ENDED] : []), ...(restarted ? [STARTED] : [])]
      if (sent.length) this.deps.push(connId, agentId, sent)
    }
    if (!walk) return false
    const newest = walk.turns[0]
    agent.at = { sessionId: walk.sessionId, cursor: newest?.cursor ?? null, index: newest?.events.length ?? 0 }
    for (const connId of agent.observers) {
      const observer = this.observers.get(connId)!
      if (observer.join !== JOINING) observer.join = FOLLOWING
    }
    return base < walk.events.length
  }

  /** Where [observer]'s events in [walk] begin: after where it joined, and after its grant's mark. */
  private startFor(observer: Observer, join: Place | null | typeof FOLLOWING, walk: Walk): number {
    const mark = observer.fence ?? observer.mark
    // A session the agent is in since the guest's last push or read is live-only (A4): none of what it held.
    const none = walk.events.length
    let start: number
    if (join === FOLLOWING) start = walk.at ? 0 : none
    else if (join?.sessionId === walk.sessionId) start = join.blind ? none : after(walk, join.cursor, join.index)
    else start = none
    // Nothing of the mark's turn, nor before it.
    if (mark.sessionId === walk.sessionId && mark.cursor !== null) start = Math.max(start, after(walk, mark.cursor, Infinity))
    return start
  }

  private async walk(agent: Followed, sessionId: string): Promise<Walk | typeof NO_CURSOR> {
    // The agent's last push, where the walk ends, when it was in this session.
    const at = agent.at?.sessionId === sessionId ? agent.at : null
    const turns: Turn[] = []
    for (let before: string | undefined; turns.length < CHAT_PUSH_TURNS;) {
      const turn = await turnBefore(this.requests, sessionId, before)
      if (turn === NO_CURSOR && !turns.length) return NO_CURSOR
      if (turn === null || turn === NO_CURSOR) break
      turns.push(turn)
      if (turn.cursor === at?.cursor || !turn.hasMore || turn.cut) break
      before = turn.cursor
    }
    const starts: number[] = []
    const events: ChatEvent[] = []
    for (let k = turns.length - 1; k >= 0; k--) {
      starts[k] = events.length
      events.push(...turns[k].events)
    }
    return { sessionId, turns, events, starts, at }
  }

  /** A guest's read without `before` and a push read of the same agent take turns: see the top comment. */
  private inTurn<T>(agent: Followed, task: () => Promise<T>): Promise<T> {
    const run = agent.queue.then(task)
    agent.queue = run.catch(() => {})
    return run
  }

  private async limited(type: string, payload: Payload, within?: number): Promise<Payload> {
    const asked = this.now()
    if (this.active < CHAT_READS_AT_ONCE) this.active++
    else await this.slot(within)
    try {
      // The wait for a slot is part of the time the caller gave (a page's deadline).
      return await this.deps.links.request(type, payload, within === undefined ? undefined : within - (this.now() - asked))
    } finally {
      // The slot goes straight to the next read waiting for one.
      const next = this.waiting.shift()
      if (next) next()
      else this.active--
    }
  }

  /** The next read slot to come free: refused once [within] passes first, the read leaving the line. */
  private slot(within: number | undefined): Promise<void> {
    if (this.waiting.length >= CHAT_WAITING_MAX) return Promise.reject(new ChatUnavailable('Harness is busy.'))
    return new Promise((resolve, reject) => {
      const take = () => { clearTimeout(timer); resolve() }
      const timer = within === undefined ? undefined : setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(take), 1)
        reject(new ChatUnavailable('Harness did not answer in time.'))
      }, within)
      this.waiting.push(take)
    })
  }
}

const empty = (): ChatPage => ({ events: [], more: false })

const sameMark = (a: ChatMark, b: ChatMark) => a.sessionId === b.sessionId && a.cursor === b.cursor

/** Where the events after [index] of [cursor]'s turn begin in [walk]. A place the walk does not hold (the session's
 *  start, or a turn older than every turn walked) is before all of it. */
function after(walk: Walk, cursor: string | null, index: number): number {
  const k = walk.turns.findIndex((turn) => turn.cursor === cursor)
  return k < 0 ? 0 : walk.starts[k] + Math.min(index, walk.turns[k].events.length)
}

/** Where the newest of [events] from [base] on that fit one page begin (A2): a push as large as a page keeps its
 *  newest, as a page keeps a turn too large for it. */
function newestThatFit(events: ChatEvent[], base: number): number {
  let room = CHAT_PAGE_MAX_BYTES - 1
  let start = events.length
  while (start > base) {
    const size = Buffer.byteLength(JSON.stringify(events[start - 1])) + 1
    if (size > room) break
    room -= size
    start--
  }
  return start
}
