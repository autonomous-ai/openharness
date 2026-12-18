/**
 * Share's chat lines (#5676): tool connections to this computer's daemon of their own, opened as write guests' line is
 * (toolLink.ts), that read a shared agent's history (`session_get`), follow the agents a guest has a Chat open for
 * (`agents_watch`) and send a control guest's message (`message`). They are apart from guestStreams.ts's line so that
 * services/sharing.ts and the terminal path do not change, and the core grows nothing for Share: these are what it
 * offers every tool.
 */
import { AgentClientError } from '../agentClient/daemon.js'
import type { ShareMeasure } from './guestStreams.js'
import type { ShareToolLink, ToolLinkHandlers } from './toolLink.js'

type Payload = Record<string, unknown>
type Conn = Pick<ShareToolLink, 'send' | 'close'>

/** What one tool's watch may name (core/toolWatches.ts `TOOL_WATCH_MAX_AGENTS`), copied: Share never imports the core. */
export const CHAT_WATCH_PER_LINK = 8
/** As long as the agent verbs wait on the daemon (agentClient/daemon.ts `DEFAULT_TIMEOUT_MS`). */
export const CHAT_REQUEST_TIMEOUT_MS = 20_000
/** A watch the daemon refused or did not answer, and agents whose new line did not open, are tried again 1 s later,
 *  then twice as long each time up to 30 s, this many times: about a minute, as long as a daemon takes to restart.
 *  After that they wait for their line's next change, or the pool's next use. */
export const CHAT_WATCH_RETRIES = 6
const retryIn = (tries: number) => Math.min(1000 * 2 ** tries, 30_000)
/** The daemon's code for a refusal is a fixed word; anything else is UNKNOWN, so none of its words reach the log. */
const codeOf = (error: unknown) => typeof error === 'string' && /^[A-Z_]{1,32}$/.test(error) ? error : 'UNKNOWN'

/** Share's measures, and Chat's own: a watch refused, by its code alone. */
export type ChatMeasure = ShareMeasure | `chat_watch_refused ${string}`

/** The daemon cannot be asked now: the guest is told its Chat is unavailable. Its words never name the data folder. */
export class ChatUnavailable extends Error {}

/** What became of a post: on a line; held back, its sender no longer allowed by the time the line opened; or no line. */
export type Posted = 'sent' | 'withdrawn' | 'unavailable'

export interface ChatRequests {
  /** [within]: the most the caller waits for the answer, in ms (a page's deadline); else CHAT_REQUEST_TIMEOUT_MS. */
  request(type: string, payload: Payload, within?: number): Promise<Payload>
}

export interface ChatLinksDeps {
  connect(handlers: ToolLinkHandlers): Promise<Conn>
  heard(agentId: string, type: string, payload: Payload): void
  measure(name: ChatMeasure): void
}

/** What a watch is told that moves a Chat (core/toolWatches.ts): names and states only, never what the agent wrote. A
 *  question's own `requestId` is the daemon's, so these are never taken for an answer. */
const PUSHED = new Set(['agent_activity', 'turn_ended', 'commander_question', 'commander_question_close'])

interface Link {
  agents: Set<string>
  /** The requests and posts that need the line kept open. */
  waiting: Set<string>
  /** Set once open; null again once closed, lost or never opened. */
  conn: Conn | null
  /** The line's open: its connection, or null when it failed or Share stopped meanwhile. */
  opened: Promise<Conn | null>
  /** A watch to be sent: the changes made before it goes are sent together, in one set. */
  telling: Promise<boolean> | null
  /** Its watches refused since the daemon last took one, and the next try. */
  tries: number
  retry: ReturnType<typeof setTimeout> | undefined
}

interface Pending { link: Link; resolve(payload: Payload): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }

export class ChatLinks implements ChatRequests {
  private links: Link[] = []
  /** Agents watched whose line was lost and whose new line did not open: they go at their next try (`rehome`), or on
   *  the pool's next use before it. */
  private readonly homeless = new Set<string>()
  private homeTries = 0
  private rehoming: ReturnType<typeof setTimeout> | undefined
  private readonly pending = new Map<string, Pending>()
  private ids = 0
  private stopped = false

  constructor(private readonly deps: ChatLinksDeps) {}

  /** Answered by the reply that carries its id, whatever the reply's type; ChatUnavailable on a timeout, a lost line,
   *  no line or a stop. */
  request(type: string, payload: Payload, within?: number): Promise<Payload> {
    if (this.stopped) return Promise.reject(new ChatUnavailable('Share stopped.'))
    return this.ask(this.anyLink(), type, payload, within)
  }

  /** A frame the daemon gives no answer to (`message`), sent once a line is open only if [still] says its sender may
   *  still send then: a revoke can land while the line opens. */
  async post(type: string, payload: Payload, still: () => boolean = () => true): Promise<Posted> {
    if (this.stopped) return 'unavailable'
    const link = this.anyLink()
    const id = this.nextId()
    link.waiting.add(id)
    await link.opened
    link.waiting.delete(id)
    const posted = !link.conn ? 'unavailable' : !still() ? 'withdrawn' : link.conn.send(type, payload) ? 'sent' : 'unavailable'
    this.idle(link)
    return posted
  }

  /** True once the daemon took a watch naming [agentId]. */
  watch(agentId: string): Promise<boolean> {
    if (this.stopped) return Promise.resolve(false)
    this.adopt()
    return this.tell(this.linkOf(agentId) ?? this.place(agentId))
  }

  unwatch(agentId: string): void {
    this.homeless.delete(agentId)
    const link = this.linkOf(agentId)
    if (!link) return
    link.agents.delete(agentId)
    // An empty set ends the line's watch while a request keeps it open; with none, the line closes instead.
    void this.tell(link)
    this.idle(link)
  }

  stop(): void {
    this.stopped = true
    for (const link of this.links) { link.conn?.close(); link.conn = null; clearTimeout(link.retry) }
    this.links = []
    this.homeless.clear()
    clearTimeout(this.rehoming)
    for (const requestId of [...this.pending.keys()]) this.settle(requestId)!.reject(new ChatUnavailable('Share stopped.'))
  }

  private nextId(): string { return `chat:${++this.ids}` }

  private linkOf(agentId: string): Link | undefined { return this.links.find((link) => link.agents.has(agentId)) }

  /** The first line with room, opening or open, else a new one. */
  private place(agentId: string): Link {
    const link = this.links.find((candidate) => candidate.agents.size < CHAT_WATCH_PER_LINK) ?? this.open()
    link.agents.add(agentId)
    return link
  }

  /** An open line, else one opening, else a new one; agents left without a line are placed first, so a request may
   *  carry them back. */
  private anyLink(): Link {
    this.adopt()
    return this.links.find((link) => link.conn) ?? this.links[0] ?? this.open()
  }

  /** Agents left without a line are watched again at their next try or the pool's next use, as new ones are: on a line
   *  with room, else on new lines, eight a line. Waiting only for a new line would strand them behind a line that stays
   *  open, and leave past eight of them behind when every line was lost at once. */
  private adopt(): void {
    clearTimeout(this.rehoming)
    this.rehoming = undefined
    for (const agentId of this.homeless) void this.tell(this.place(agentId))
    this.homeless.clear()
  }

  /** Agents left without a line are tried again later each time, while the daemon may be restarting: one timer for
   *  them all. */
  private rehome(): void {
    if (this.stopped || this.rehoming || !this.homeless.size || this.homeTries >= CHAT_WATCH_RETRIES) return
    this.rehoming = setTimeout(() => this.adopt(), retryIn(this.homeTries++))
  }

  private open(): Link {
    const link: Link = { agents: new Set(), waiting: new Set(), conn: null, telling: null, tries: 0, retry: undefined,
      opened: this.deps.connect({
        frame: (type, payload) => this.frame(link, type, payload),
        // Chat opens no terminal stream, so the daemon sends this line no bytes.
        binary: () => {},
        closed: () => this.lost(link),
      }).then((conn) => {
        if (this.stopped) { conn.close(); return null }
        link.conn = conn
        // The daemon is back: agents left without a line get their tries afresh.
        this.homeTries = 0
        this.idle(link)
        return conn
      }, (error: unknown) => {
        // Its words name the data folder: only the code is said, once for everything that waited on the line.
        this.deps.measure(`tool_link_failed ${error instanceof AgentClientError ? error.code : 'UNKNOWN'}`)
        this.drop(link)
        for (const agentId of link.agents) this.homeless.add(agentId)
        this.rehome()
        return null
      }) }
    this.links.push(link)
    return link
  }

  /** The line's whole set, sent once it is open; every change made until then goes in the same send. */
  private tell(link: Link): Promise<boolean> {
    return link.telling ??= link.opened.then(() => {
      link.telling = null
      if (!link.conn) return false
      return this.ask(link, 'agents_watch', { agentIds: [...link.agents] }).then(
        (reply) => reply.ok === true ? this.taken(link) : this.refused(link, codeOf(reply.error)),
        () => this.refused(link, 'UNANSWERED'))
    })
  }

  private taken(link: Link): true {
    link.tries = 0
    return true
  }

  /** A watch the daemon refused or did not answer, on a line still Share's: counted by its code alone, and the line's
   *  whole set told again later. A lost line's agents go on a new line instead (`lost`). */
  private refused(link: Link, code: string): false {
    if (!this.links.includes(link)) return false
    this.deps.measure(`chat_watch_refused ${code}`)
    if (link.tries < CHAT_WATCH_RETRIES) {
      clearTimeout(link.retry)
      link.retry = setTimeout(() => { void this.tell(link) }, retryIn(link.tries++))
    }
    return false
  }

  private ask(link: Link, type: string, payload: Payload, within = CHAT_REQUEST_TIMEOUT_MS): Promise<Payload> {
    return new Promise((resolve, reject) => {
      const requestId = this.nextId()
      // An answered request's timer is cleared (`settle`), so one that fires finds its request still waiting.
      const timer = setTimeout(() => this.settle(requestId)!.reject(new ChatUnavailable('Harness did not answer in time.')),
        within)
      this.pending.set(requestId, { link, resolve, reject, timer })
      link.waiting.add(requestId)
      void link.opened.then(() => {
        if (!this.pending.has(requestId)) return
        if (link.conn) link.conn.send(type, { ...payload, requestId })
        else this.settle(requestId)!.reject(new ChatUnavailable('Share could not reach Harness.'))
      })
    })
  }

  private frame(link: Link, type: string, payload: Payload): void {
    if (PUSHED.has(type)) {
      // Only an agent the line watches now: the daemon may have told one more before it took a smaller set.
      const agentId = payload.agentId as string
      if (link.agents.has(agentId)) this.deps.heard(agentId, type, payload)
      return
    }
    this.settle(payload.requestId as string)?.resolve(payload)
  }

  /** The request leaves its line, which closes if nothing else needs it. */
  private settle(requestId: string): Pending | undefined {
    const pending = this.pending.get(requestId)
    if (!pending) return undefined
    this.pending.delete(requestId)
    clearTimeout(pending.timer)
    pending.link.waiting.delete(requestId)
    this.idle(pending.link)
    return pending
  }

  /** An open line with no agent and nothing waiting closes: the next use opens another. */
  private idle(link: Link): void {
    if (!link.conn || link.agents.size || link.waiting.size) return
    link.conn.close()
    link.conn = null
    this.drop(link)
  }

  /** The daemon ended the line (it restarted): what waited on it fails, and its agents are watched again on one new
   *  line at once. If that fails too they are tried again later each time (`rehome`), as the daemon may be restarting. */
  private lost(link: Link): void {
    this.deps.measure('tool_link_lost')
    link.conn = null
    this.drop(link)
    for (const requestId of [...link.waiting]) this.settle(requestId)?.reject(new ChatUnavailable('The connection to Harness closed.'))
    if (!link.agents.size) return
    const again = this.open()
    for (const agentId of link.agents) again.agents.add(agentId)
    void this.tell(again)
  }

  private drop(link: Link): void {
    clearTimeout(link.retry)
    this.links = this.links.filter((other) => other !== link)
  }
}
