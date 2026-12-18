import type { Identity } from '../lib/e2ee/core.js'
import type { KnownLines } from '../lib/knownLine.js'
import { codeOrLength } from '../lib/log.js'
import { b64e } from '../lib/e2ee/core.js'
import { projectDisplayName, type RegisteredSession } from '../lib/registry.js'
import type { TerminalBackendCoordinator } from '../lib/terminalBackendCoordinator.js'
import { encodeTerminalLocal } from '../lib/terminalBinary.js'
import { TerminalStreamManager } from '../lib/terminalStreamManager.js'
import type { ChatEvent, ChatPage } from './chat.js'
import { ChatLinks } from './chatLinks.js'
import { ShareChat } from './chatLive.js'
import { HarnessGrantStore, inviteSchema, writable, type ChatMark, type HarnessGrant } from './grants.js'
import { ownerHandshake, signedOwnerHandshake, type ObserverCipher, type OwnerKey } from './crypto.js'
import { HarnessCollaborationStore, linkVisibility, type CommentAuthor } from './collaboration.js'
import type { ControlEnd, ControlHistoryStore } from './controlHistory.js'
import { GuestStreams, type ShareMeasure } from './guestStreams.js'
import { chatContentError, inputFrame } from './input.js'
import { laterSessionShown } from './laterSessions.js'
import { CHAT_EVENTS, CHAT_PAGE, CHAT_READ, CHAT_SEND, CHAT_SEND_RESULT } from './protocol.js'
import { rosterGrants } from './rosterGrants.js'
import type { ShareToolLink, ToolLinkHandlers } from './toolLink.js'
import type { Roster } from '../messages/roster.js'

type Payload = Record<string, unknown>
const DAY = 86400_000, HOUR = 3600_000
/** What a derivation or a publish that nobody waits on may fail with: it is tried again at the next nudge or tick. */
const ignore = (): void => {}
/** A derived grant's rolling expiry, and how close to it the next derivation publishes it again. */
export const DERIVED_DAYS = 30, RENEW_DAYS = 7
/** A grant a Swarm's roster made (`tab: super:<id>`) opens nothing since the Swarm was deleted (2026-11-14), whatever is left
 *  of it until a derive revokes it: that waits on the rosters, which may be unreadable for as long as the grant lasts. An
 *  observer exists only once opened, and a private link's invitations are never derived, so the open is the one door.
 *  Remove on or after 2026-12-14, when the last of them (DERIVED_DAYS) has expired. */
const swarmGrant = (grant: Pick<HarnessGrant, 'tab'>): boolean => grant.tab?.startsWith('super:') === true
/** `chatUnder`: the mark its Chat last read by (#5676), and its grant's expiry then, which every push to it is checked
 *  against (`chatGoesOn`). `chatReading`: while one of its Chat reads is under way. */
interface Observer { grant: HarnessGrant; cipher: ObserverCipher; linkId?: string; author: CommentAuthor | null
  chatUnder?: { mark: ChatMark; expiresAt: string }; chatReading?: true }
/** What any observer may send that is not input: it reads, acks or ends a stream, is its comments and viewers, or reads
 *  the agent's Chat. */
const OBSERVER_FRAMES = new Set(['terminal_capabilities', 'terminal_open', 'terminal_alive', 'terminal_ack',
  'terminal_resync', 'terminal_close', 'observer_viewer', 'observer_comments', 'observer_comment_post', 'observer_comment_remove',
  CHAT_READ])
/** The longest `before` a Chat read keeps: a cursor longer than a mark holds is none Share handed (chat.ts). */
const CHAT_BEFORE_MAX = 256
/** Whether a Chat read's `before` is one Share could have handed: none, or a cursor of 1-256 characters. */
const handable = (before: unknown): before is string | undefined =>
  before === undefined || typeof before === 'string' && before.length >= 1 && before.length <= CHAT_BEFORE_MAX
const sameMark = (a: ChatMark, b: ChatMark): boolean => a.sessionId === b.sessionId && a.cursor === b.cursor
/** Why a Chat request was refused, in the fixed words a guest's phone knows. */
type ChatRefusal = 'NOT_ALLOWED' | 'UNSUPPORTED' | 'VIEW_ONLY' | 'NOT_HELD' | 'INVALID' | 'TOO_LARGE' | 'UNAVAILABLE'
/** The engines whose agents have a Chat for guests: Claude Code and Codex alone (leader, D2a), whose transcripts give
 *  the cursors a guest's Chat is told by (chat.ts). */
const CHAT_ENGINES: ReadonlySet<string | undefined> = new Set(['claude', 'codex'])
/** What reads an observer's terminal: the owner's own read-only stream manager, or the core's (`streams`). */
export type ObserverStreams = Pick<TerminalStreamManager, 'handleFrame' | 'closeConnection' | 'stop'>

export interface ShareOwnerDeps {
  machineId: () => string
  /** This machine's E2EE identity, which the owner signs its welcome with, or the key where it is held
   *  (`key`): a Share in a process of its own holds no credential. One of the two. */
  identity?: Identity
  key?: OwnerKey
  grants: HarnessGrantStore
  collaboration?: HarnessCollaborationStore
  webOrigin?: string
  autonomousEnv?: string
  /** The terminals the owner's own read-only stream manager reads; or the core reads them (`streams`). */
  terminals?: TerminalBackendCoordinator
  streams?: (targets: { sendTarget(id: string, type: string, payload: Payload): boolean }) => ObserverStreams
  resolveAgent: (id: string) => RegisteredSession | undefined
  send: (connId: string, type: string, payload: Payload) => boolean
  publish: (method: 'PUT' | 'DELETE', path: string, body?: unknown) => Promise<{ status: number; body: unknown }>
  watchViewer?: (agentId: string, send: (payload: Payload) => void) => (() => void)
  /** The shared tabs' rosters this computer verified against their pins, and the account signed in here, which the
   *  observers each tab wants are derived from (`harness_share_rosters`); null when either cannot be read. */
  rosters?: () => Promise<{ accountId: string; rosters: Roster[]; consent: ReadonlySet<string> } | null>
  /** Opens a tool connection to this daemon, which write guests' streams ride (guestStreams.ts). Without one, every
   *  invitation is read. */
  toolLink?: (handlers: ToolLinkHandlers) => Promise<Pick<ShareToolLink, 'send' | 'sendBinary' | 'close'>>
  /** Who held control under each invitation, for its owner (`harness_share_list` with `history`). */
  history?: ControlHistoryStore
  measure?: (name: ShareMeasure) => void
  now?: () => number
}

/** What an owner reads when the backend refuses an invitation: today's words, chosen by the backend's code or status,
 *  never its message. The message is another program's text, and it was saved to grants.json and shown as it came
 *  (#5366). */
const SHARE_LINES: KnownLines<'self_invite' | 'exists' | 'unavailable' | 'refused'> = {
  self_invite: 'You already own this harness.',
  exists: 'This harness is already shared with that person.',
  unavailable: 'This machine is not available to share.',
  refused: 'This invitation could not be shared. Remove it or add the email again to retry.',
}
const SHARE_LINE_SET: ReadonlySet<string> = new Set(Object.values(SHARE_LINES))

/** The line for a refused invitation: by its code first, then by its status (#5366). */
function shareLine(status: number, code: unknown): string {
  return code === 'SELF_INVITE' ? SHARE_LINES.self_invite
    : code === 'SHARE_EXISTS' || status === 409 ? SHARE_LINES.exists
      : status === 403 ? SHARE_LINES.unavailable : SHARE_LINES.refused
}

/** This is the complete observer dispatch surface. It never calls the ordinary daemon RPC switch. */
export class HarnessShareOwner {
  private readonly observers = new Map<string, Observer>()
  private readonly viewers = new Map<string, () => void>()
  /** Invitations a revoke has taken Can control from ahead of its turn in the controls' queue, each with how many such
   *  revokes still wait (`manage`). */
  private readonly withdrawn = new Map<string, number>()
  private readonly streams: ObserverStreams
  /** Write guests' streams, on the tool connection; read guests never reach it. */
  private readonly guests: GuestStreams
  /** The shared agents' Chat Share follows for guests (#5676), on chat lines of its own: none without a tool connection. */
  private readonly chat: ShareChat | null
  /** The pass marking the grants still without a mark (`markMissing`), while it runs. */
  private marking: Promise<void> | null = null
  private readonly measure: (name: ShareMeasure) => void
  private readonly timer: ReturnType<typeof setInterval>
  private readonly now: () => number
  private syncing: Promise<void> | null = null
  private mutation: Promise<unknown> = Promise.resolve()
  /** Derivations run one after another, apart from the owner's own controls: each reads the rosters afresh, so a later
   *  one never applies what an earlier read saw over what a later read saw. */
  private deriving: Promise<unknown> = Promise.resolve()
  private derivesQueued = 0
  constructor(private readonly deps: ShareOwnerDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.streams = deps.streams?.({ sendTarget: (id, type, payload) => this.send(id, { type, payload }) }) ?? new TerminalStreamManager({ readOnly: true, terminals: deps.terminals!,
      resolveAgent: deps.resolveAgent, streamingAvailable: true,
      sendTarget: (id, type, payload) => this.send(id, { type, payload }),
      sendBinaryTarget: (id, frame) => {
        const bytes = encodeTerminalLocal(frame)
        return bytes !== null && this.send(id, { type: 'observer_binary',
          payload: { bytes: Buffer.from(bytes).toString('base64') } })
      },
    })
    this.measure = deps.measure ?? ignore
    const history = deps.history
    this.guests = new GuestStreams({
      // Only a guest who writes reaches the connection, and nobody writes without one (`writes`).
      connect: (handlers) => deps.toolLink!(handlers),
      toGuest: (id, type, payload) => { this.send(id, { type, payload }) },
      // A hold goes into the history of the guest's invitation. GuestStreams forgets a guest before its observer goes
      // (`close` calls `closeGuest` first), so each hold or end it tells comes while that observer is still here.
      control: history ? (event) => {
        const id = this.observers.get(event.connId)!.grant.id
        if (event.held) history.began(id)
        else history.ended(id, event.end, event.by)
      } : ignore,
      measure: this.measure,
    })
    // Tool connections of their own, opened as the write guests' is, so the terminal path does not change.
    const toolLink = deps.toolLink
    const chatLinks = toolLink ? new ChatLinks({ connect: (handlers) => toolLink(handlers),
      heard: (agentId, type, payload) => this.chat?.heard(agentId, type, payload), measure: this.measure }) : null
    this.chat = chatLinks && new ShareChat({ links: chatLinks, now: this.now,
      sessionOf: (agentId) => this.sessionOf(agentId),
      laterShown: (agentId) => { const agent = deps.resolveAgent(agentId); return !!agent && laterSessionShown(agent) },
      push: (connId, agentId, events) => this.pushChat(connId, agentId, events),
      // Where a window's Chat began under a mark that found no session, saved as its grant's mark so the guest's next
      // windows begin there too: only on the grant the window reads under (its expiry then: one removed and given again
      // has another, and a mark of its own), while it still found none (grants.ts `sessionMarked`). The window goes on
      // under it (`chatGoesOn`).
      saveSessionMark: (_agentId, mark, connId) => {
        const observer = this.observers.get(connId)
        if (observer?.chatUnder) this.deps.grants.sessionMarked(observer.grant.id, observer.chatUnder.expiresAt, mark)
      } })
    let ticks = 0
    this.timer = setInterval(() => {
      for (const [id, observer] of this.observers) {
        const grant = this.invitation(observer)
        if (!this.authorized(observer, grant)) this.close(id, 'Sharing ended or invitation expired', false, this.lapsed(observer))
        else if (!this.writes(observer, grant)) void this.guests.closeGuest(id, 'removed')
      }
      if (++ticks % 30 === 0) {
        if (history) this.keepHistory(history)
        // Derived again every 30 s: the renewals fall due, and a roster change whose nudge never came is caught here. A
        // refused grant is tried again at most hourly from here: up to 256 of them every 30 s would hammer the backend.
        // One already waiting to run makes another pointless; it publishes what waits as it ends.
        if (this.derivesQueued === 0) void this.derive(this.now() - HOUR).catch(ignore)
        this.markMissing()
      }
    }, 1000)
    this.timer.unref()
    // Once as it starts: a member removed while Share was off loses the view now, and a refused grant is tried again.
    void this.derive(this.now()).catch(ignore)
    // And the grants saved before Chat are marked: their guests read only what comes after.
    this.markMissing()
  }
  /** `grant`: its invitation as the store holds it (`invitation`), looked up once for both checks of a frame. */
  private authorized(observer: Observer, grant = this.invitation(observer)): boolean {
    if (observer.linkId) {
      const link = this.deps.collaboration?.active(observer.linkId, this.deps.machineId())
      // A session that turns confidential closes its links' viewers too, as it refuses them at open (`receive`).
      return !!link && !!this.deps.resolveAgent(link.agentId) && (link.visibility === 'public'
        || observer.author?.owner === true || this.invited(link.agentId, observer.grant.recipientEmail))
    }
    return !!grant && !!this.deps.resolveAgent(observer.grant.agentId)
  }
  /** Whether an observer still authorized may type: its own invitation, as the store holds it at this moment, is Can
   *  control, no revoke of it waits its turn (`withdrawn`), and there is a tool connection to type over. A link's
   *  viewer never may. Asked on every input frame, so a revoke applies to the next one. */
  private writes(observer: Observer, grant: HarnessGrant | null): boolean {
    return !observer.linkId && !!this.deps.toolLink && !this.withdrawn.has(observer.grant.id) && writable(grant!)
  }
  /** An observer's invitation as the store holds it at this moment; a link's viewer has none. */
  private invitation(observer: Observer): HarnessGrant | null {
    return observer.linkId ? null : this.deps.grants.active(observer.grant.id, observer.grant.recipientEmail, this.deps.machineId())
  }
  /** How the control of an observer no longer authorized ended: its invitation expired, its harness went, or it was
   *  taken away. */
  private lapsed(observer: Observer): ControlEnd {
    if (this.deps.grants.all().some(g => g.id === observer.grant.id && Date.parse(g.expiresAt) <= this.now())) return 'expired'
    return this.deps.resolveAgent(observer.grant.agentId) ? 'removed' : 'disconnected'
  }
  private invited(agentId: string, email: string): boolean {
    return this.deps.grants.list(this.deps.machineId(), agentId)
      .some(g => !!this.deps.grants.active(g.id, email, this.deps.machineId()))
  }
  private recheck(): void {
    for (const [id, observer] of this.observers) if (!this.authorized(observer)) this.close(id, 'Access removed', false, 'removed')
  }
  /** An invitation's history is kept 30 days from its end: its expiry, its revoke, or the tick that finds it missing
   *  from the grants file (a file lost or replaced), so every history leaves. The owner's controls end it as they revoke;
   *  this finds an expiry, a revoke whose end was never written (Share stopped between the two files), and a loss. */
  private keepHistory(history: ControlHistoryStore): void {
    const now = this.now(), grants = new Map(this.deps.grants.all().map(grant => [grant.id, grant]))
    for (const id of history.ids()) {
      const grant = grants.get(id)
      if (grant && Date.parse(grant.expiresAt) <= now) history.invitationEnded(id, Date.parse(grant.expiresAt))
      else if (!grant || grant.revoked) history.invitationEnded(id, now)
    }
    history.prune()
  }
  private send(connId: string, frame: Payload): boolean {
    const observer = this.observers.get(connId)
    if (!observer || !this.authorized(observer)) return false
    return this.deps.send(connId, 'observer_frame', observer.cipher.seal(frame) as unknown as Payload)
  }
  /** `end`: how a write guest's control ends with it. */
  close(connId: string, reason = 'Observation ended', retry = false, end: ControlEnd = 'disconnected'): void {
    if (!this.observers.has(connId)) return
    // Its Chat is let go first: no push reaches a guest once it is told.
    this.chat?.unfollow(connId)
    // The guest's tool streams go first, so nothing it sent lands in the owner's pane once it is told.
    void this.guests.closeGuest(connId, end)
    this.observers.delete(connId)
    this.viewers.get(connId)?.()
    this.viewers.delete(connId)
    void this.streams.closeConnection(connId)
    this.deps.send(connId, 'observer_closed', { reason, retry })
  }
  closeAll(): void { for (const id of this.observers.keys()) this.close(id, 'Owner disconnected', true, 'owner offline') }
  async stop(): Promise<void> {
    clearInterval(this.timer)
    this.closeAll()
    this.chat?.stop()
    await this.streams.stop()
    await this.guests.stop()
  }

  async receive(connId: string, type: string, payload: Payload): Promise<void> {
    if (!connId.startsWith('observer:')) return
    if (type === 'observer_close') { this.close(connId); return }
    if (type === 'observer_open') {
      if (this.observers.has(connId)) { this.close(connId, 'Invalid observer handshake'); return }
      const link = typeof payload.linkId === 'string'
        ? this.deps.collaboration?.active(payload.linkId, this.deps.machineId()) : undefined
      const email = typeof payload.email === 'string' ? payload.email : ''
      // Identity comes from the authenticated observer relay, never from an encrypted client frame.
      const author = typeof payload.authorId === 'string' && payload.authorId.length > 0 ? {
        id: payload.owner === true ? `owner:${this.deps.machineId()}` : payload.authorId,
        name: payload.owner === true ? 'Owner' : String(payload.authorName || 'Harness user').slice(0, 80),
        owner: payload.owner === true,
      } : null
      const grant: HarnessGrant | null = link && (link.visibility === 'public' || author?.owner || this.invited(link.agentId, email))
        ? { ...link, recipientEmail: email, createdAt: '', expiresAt: '', revoked: false, publicationError: null, tab: null, failedAt: null,
          permission: 'read', mark: null }
        : payload.linkId ? null : this.deps.grants.active(String(payload.shareId), email, this.deps.machineId())
      if (!grant || swarmGrant(grant) || !this.deps.resolveAgent(grant.agentId) || this.observers.size >= 100) {
        this.deps.send(connId, 'observer_closed', { reason: 'Sharing ended or invitation expired', retry: false }); return
      }
      try {
        const { cipher, welcome } = this.deps.key
          ? await signedOwnerHandshake(this.deps.key, grant.machineId, grant.id, String(payload.ephemeral))
          : ownerHandshake(this.deps.identity!, grant.machineId, grant.id, String(payload.ephemeral))
        this.observers.set(connId, { grant, cipher, author, ...(link ? { linkId: link.id } : {}) })
        // `input`: this owner reads `observer_input`. A guest's relay sends input only to an owner that says so, as one
        // from before #5035 closes the guest at the first. `chat`: this owner answers a shared agent's Chat, which a
        // guest's relay asks of no other (#5676).
        if (!this.deps.send(connId, 'observer_welcome', { ...welcome, input: true, ...(this.chat ? { chat: true } : {}) })) this.close(connId)
      } catch { this.deps.send(connId, 'observer_closed', { reason: 'Invalid observer handshake' }) }
      return
    }
    const observer = this.observers.get(connId)
    if (!observer) return
    const grant = this.invitation(observer)
    if (!this.authorized(observer, grant)) {
      this.close(connId, 'Sharing ended or invitation expired', false, this.lapsed(observer)); return
    }
    // Input is sealed in `observer_input` exactly as the rest is in `observer_frame`.
    const frame = type === 'observer_frame' || type === 'observer_input' ? observer.cipher.open(payload) : null
    if (!frame || typeof frame.type !== 'string' || !frame.payload || typeof frame.payload !== 'object') {
      this.close(connId, 'Invalid observer message'); return
    }
    const p = frame.payload as Payload
    const input = inputFrame(frame.type, p)
    // The server passes `observer_input` for a live write share alone: input outside it, or anything else inside it,
    // came from a forged or broken guest.
    if (input !== (type === 'observer_input')) {
      this.measure('input_refused_outer')
      this.close(connId, 'Invalid observer message'); return
    }
    const write = this.writes(observer, grant)
    // A guest whose invitation no longer lets it type loses control before anything it sent is looked at.
    if (!write) void this.guests.closeGuest(connId, 'removed')
    // A Chat message is answered as a Chat request, whoever sent it and whatever agent it names: its refusal is a send
    // result too (`chatSend`), never a terminal's error.
    if (frame.type === CHAT_SEND) { await this.chatSend(connId, observer, grant, p); return }
    // A Chat read is answered with a page whatever agent it names: its refusal is a page too (`chatRead`).
    const otherAgent = frame.type !== CHAT_READ && p.agentId !== observer.grant.agentId
      && (p.agentId !== undefined || frame.type === 'terminal_open')
    if ((input ? !write : !OBSERVER_FRAMES.has(frame.type)) || otherAgent) {
      if (input) this.measure(write ? 'input_refused_agent' : 'input_refused_read')
      this.send(connId, { type: 'terminal_error', payload: { requestId: p.requestId, code: 'VIEW_ONLY' } })
      return
    }
    if (frame.type === CHAT_READ) {
      // One read at a time for each window: each waits on the daemon behind every other guest's, so a window sending
      // many would hold them all. One sent meanwhile is refused at once, and the daemon is not asked.
      if (observer.chatReading) { this.refuseChat(connId, CHAT_PAGE, p.requestId, 'UNAVAILABLE'); return }
      observer.chatReading = true
      void this.chatRead(connId, observer, p).finally(() => { delete observer.chatReading })
      return
    }
    if (frame.type.startsWith('observer_comment')) {
      const result = this.comments(frame.type.replace('observer_', ''), observer.grant.agentId, observer.author, p)
      this.send(connId, { type: 'observer_comments', payload: { ...result, requestId: p.requestId } })
      if (!result.error && frame.type !== 'observer_comments') this.broadcastComments(observer.grant.agentId)
      return
    }
    if (frame.type === 'observer_viewer') {
      if (!this.viewers.has(connId) && this.deps.watchViewer) {
        this.viewers.set(connId, this.deps.watchViewer(observer.grant.agentId,
          data => { this.send(connId, { type: 'observer_viewer', payload: data }) }))
      }
      return
    }
    if (write) {
      // Keystrokes, pastes and an upload's chunks, in pieces, reach only a stream this guest opened on the tool connection.
      if (frame.type === 'binary') { await this.guests.piece(connId, p); return }
      // Only an open that says whether it takes control is a write guest's, whatever else it names; one with no key is
      // every open an older Desktop sends, and stays read (#5035, answer 3). Any other frame goes by the stream it names.
      if (frame.type === 'terminal_open' ? typeof p.takeover === 'boolean'
        : frame.type === 'terminal_capabilities' || this.guests.owns(connId, p.streamId)) {
        await this.guests.frame(connId, { agentId: observer.grant.agentId, name: observer.author?.name ?? 'Harness user' },
          frame.type, p, p.takeover === true)
        return
      }
    }
    await this.streams.handleFrame(connId, frame.type, p)
  }

  /** Owner controls are serialized so a delayed publish cannot undo a subsequent removal. */
  manage(type: string, payload: Payload): Promise<Payload> {
    // Not behind the controls' queue: a removal from the tab must not wait for an invitation's publish to finish.
    // Every refused grant is tried again on a roster change.
    if (type === 'harness_share_rosters') return this.derive(this.now())
    // A revoke stops its guests' input now, though its turn may wait on an earlier change's publish: the revoke applies
    // at once, even mid-keystroke (#5035). Its turn writes the store; once that has run, the store answers alone, so a
    // revoke that failed there gives Can control back, unless another revoke of the same invitation still waits.
    const taken = this.withdrawing(type, payload)
    for (const id of taken) {
      this.withdrawn.set(id, (this.withdrawn.get(id) ?? 0) + 1)
      for (const [connId, observer] of this.observers) if (observer.grant.id === id) void this.guests.closeGuest(connId, 'removed')
    }
    const work = this.mutation.then(() => this.manageOne(type, payload)).finally(() => {
      for (const id of taken) {
        const waiting = this.withdrawn.get(id)! - 1
        if (waiting > 0) this.withdrawn.set(id, waiting)
        else this.withdrawn.delete(id)
      }
    })
    this.mutation = work.catch(() => {})
    return work
  }
  /** A switch to Can control the backend now lists (#5035): each open observer of those invitations that may type is
   *  told its share changed, and its relay reads the share again and has its window reopen as write. A switch to Can view
   *  reaches it at once (`WRITE_REMOVED`); this one reached it only through the account's notice, which the guest's
   *  daemon spreads over 10 s: 7 to 12 s in the by-hand check. Only to an observer already open here, and the frame says
   *  nothing of the share. */
  private tellWritable(ids: ReadonlySet<string>): void {
    for (const [connId, observer] of this.observers) {
      const grant = ids.has(observer.grant.id) ? this.invitation(observer) : null
      // Pending or refused, the backend does not list it: the relay would read Can view again.
      if (!grant || grant.pending || grant.publicationError !== null || !this.writes(observer, grant)) continue
      this.send(connId, { type: 'observer_share_changed', payload: {} })
      this.measure('write_granted_told')
    }
  }
  /** The invitations an owner's control takes Can control from: the one it removes, each it switches to Can view, or
   *  all of them, which turning the link off revokes. */
  private withdrawing(type: string, payload: Payload): string[] {
    const grants = () => this.deps.grants.list(this.deps.machineId(), String(payload.agentId))
    if (type === 'harness_share_remove') return grants().filter(g => g.id === payload.id).map(g => g.id)
    if (type === 'harness_share_link') return payload.visibility === 'off' ? grants().map(g => g.id) : []
    const invite = type === 'harness_share_invite' ? inviteSchema.safeParse(payload) : null
    if (!invite?.success || invite.data.permission !== 'read') return []
    return grants().filter(g => invite.data.emails.includes(g.recipientEmail)).map(g => g.id)
  }
  private async manageOne(type: string, payload: Payload): Promise<Payload> {
    const agentId = typeof payload.agentId === 'string' ? payload.agentId : ''
    const session = this.deps.resolveAgent(agentId)
    if (!session) return { error: 'HARNESS_NOT_FOUND', detail: 'This harness is no longer available.' }
    const machineId = this.deps.machineId()
    if (type.startsWith('harness_share_comment')) {
      const result = this.comments(type.replace('harness_share_', ''), agentId,
        { id: `owner:${machineId}`, name: 'Owner', owner: true }, payload)
      if (!result.error && type !== 'harness_share_comments') this.broadcastComments(agentId)
      return result
    }
    if (type === 'harness_share_link') {
      const visibility = linkVisibility.safeParse(payload.visibility)
      if (!this.deps.collaboration) return { error: 'UNSUPPORTED' }
      if (!visibility.success) return { error: 'INVALID_VISIBILITY', detail: 'Choose Public or Private.' }
      this.deps.collaboration.set({ machineId, agentId, visibility: visibility.data,
        name: projectDisplayName(session), engine: session.engine, ownerPublicKey: await this.ownerPublicKey() })
      if (visibility.data === 'off') {
        for (const grant of this.deps.grants.list(machineId, agentId)) {
          this.deps.grants.revoke(grant.id, machineId, agentId)
          this.deps.history?.invitationEnded(grant.id, this.now())
        }
      }
      this.recheck()
      await this.syncing
      await this.sync()
    } else if (type === 'harness_share_invite') {
      const parsed = inviteSchema.safeParse(payload)
      if (!parsed.success) return { error: 'INVALID_INVITATION', detail: 'Enter valid email addresses and choose an expiry.' }
      const { days, permission } = parsed.data
      const invited = new Set<string>()
      const fresh: HarnessGrant[] = []
      for (const email of new Set(parsed.data.emails)) {
        // A switch of permission is the invitation given again with no expiry: a live one keeps its own.
        const live = days === undefined ? this.deps.grants.list(machineId, agentId)
          .find(g => g.recipientEmail === email && Date.parse(g.expiresAt) > this.now()) : undefined
        const grant = this.deps.grants.invite({ machineId, agentId, recipientEmail: email,
          name: projectDisplayName(session), engine: session.engine,
          ownerPublicKey: await this.ownerPublicKey(), permission,
          expiresAt: live?.expiresAt ?? new Date(this.now() + (days ?? 30) * DAY).toISOString() })
        // The same email keeps its invitation's id, removed or expired: given again, its history goes on.
        this.deps.history?.invitationRenewed(grant.id)
        invited.add(grant.id)
        if (grant.mark === null) fresh.push(grant)
      }
      // Marked before it is published, so the guest's Chat begins where the transcript stood as they got access.
      await this.takeMarks(fresh).catch(ignore)
      await this.syncing
      await this.sync()
      if (permission === 'write') this.tellWritable(invited)
    } else if (type === 'harness_share_remove') {
      if (typeof payload.id !== 'string' || !this.deps.grants.revoke(payload.id, machineId, agentId)) {
        return { error: 'INVITATION_NOT_FOUND', detail: 'This invitation is no longer available.' }
      }
      this.deps.history?.invitationEnded(payload.id, this.now())
      for (const [id, observer] of this.observers) if (observer.grant.id === payload.id) this.close(id, 'Access removed', false, 'removed')
      this.recheck()
      await this.syncing
      await this.sync()
    } else if (type !== 'harness_share_list') return { error: 'UNSUPPORTED' }
    const link = this.deps.collaboration?.link(machineId, agentId)
    let url: string | null = null
    if (link && link.visibility !== 'off') {
      const address = new URL(`/s/${link.id}`, this.deps.webOrigin ?? 'https://harness.autonomous.ai')
      if (this.deps.autonomousEnv && this.deps.autonomousEnv !== 'prod') address.searchParams.set('env', this.deps.autonomousEnv)
      address.hash = new URLSearchParams({ key: link.ownerPublicKey }).toString()
      url = address.toString()
    }
    const history = this.deps.history
    const row = (grant: HarnessGrant) => ({ id: grant.id, email: grant.recipientEmail, expiresAt: grant.expiresAt,
      permission: grant.permission, expired: Date.parse(grant.expiresAt) <= this.now(), hasHistory: !!history?.has(grant.id) })
    const shares = [
      ...this.deps.grants.list(machineId, agentId).map(grant => ({ ...row(grant), pending: grant.pending,
        // A daemon from before #5366 saved the backend's own words: only a known line is shown, and the file stays.
        error: grant.publicationError === null || SHARE_LINE_SET.has(grant.publicationError) ? grant.publicationError
          : SHARE_LINES.refused,
        watching: [...this.observers.values()].filter(o => o.grant.agentId === agentId && o.grant.recipientEmail === grant.recipientEmail).length,
      })),
      // A removed invitation stays while its history is kept, so its owner can still read who held control under it.
      ...this.deps.grants.all().filter(g => g.revoked && g.tab === null && g.machineId === machineId && g.agentId === agentId
        && !!history?.has(g.id)).map(grant => ({ ...row(grant), pending: false, error: null, watching: 0, removed: true })),
    ]
    // Only an invitation on the list, this harness's on this machine, opens its history: never another's by its id.
    const shown = shares.find(share => share.id === payload.history)
    return { ...(this.deps.collaboration ? { link: link ? { id: link.id, visibility: link.visibility,
      pending: link.pending, error: link.error, url } : null, collaboration: true } : {}), shares,
      ...(payload.history === undefined ? {} : { history: shown ? { id: shown.id, spans: history?.spans(shown.id) ?? [] } : null }) }
  }
  /**
   * The observers the shared tabs want for this machine's harnesses, as ordinary grants tagged by tab: invited,
   * renewed, and revoked once a member leaves the roster, whose observer is closed at once (`recheck`). Asked by Agent
   * Messages as a roster changes (core/messagesLink.ts `observers`), as Share starts, and every 30 s here.
   */
  private derive(retryFailedBefore: number): Promise<Payload> {
    this.derivesQueued++
    const run = this.deriving.then(() => this.deriveRosters(retryFailedBefore)).finally(() => { this.derivesQueued-- })
    this.deriving = run.catch(() => {})
    return run
  }
  private async deriveRosters(retryFailedBefore: number): Promise<Payload> {
    try { return await this.deriveLocally(retryFailedBefore) } finally {
      // Published after, never waited on: what changed here, a revocation above all, is already in force locally.
      void (async () => { await this.syncing; await this.sync() })().catch(ignore)
    }
  }
  private async deriveLocally(retryFailedBefore: number): Promise<Payload> {
    // A roster file that cannot be read, or an account that cannot be said, revokes nothing: a passing read error
    // would otherwise take every member's view away and give it back a moment later.
    const source = await this.deps.rosters?.().catch(() => null)
    if (!source) return { invited: 0, revoked: 0 }
    const machineId = this.deps.machineId()
    // Every derived grant a roster does not want is revoked, a Swarm's from before it was deleted (2026-11-14) among them.
    const wanted = rosterGrants(source.rosters, { machineId, accountId: source.accountId }, source.consent)
    // Asked only when there is something to grant: in Share's own process each ask goes to the gateway.
    const key = wanted.length ? await this.ownerPublicKey().catch(() => null) : ''
    // Without this machine's key (its gateway is down) nothing new can be published, but a member who left must still
    // lose their view: the derived grants still wanted are kept exactly as they are, and every other one is revoked.
    const held = this.deps.grants.all().filter(g => g.machineId === machineId && g.tab !== null && !g.revoked)
    const want = key !== null ? wanted.map(w => ({ ...w, ownerPublicKey: key }))
      : held.filter(g => wanted.some(w => w.agentId === g.agentId && w.email.trim().toLowerCase() === g.recipientEmail))
        .map(g => ({ agentId: g.agentId, email: g.recipientEmail, tab: g.tab!, name: g.name, engine: g.engine, ownerPublicKey: g.ownerPublicKey }))
    const { invited, revoked } = this.deps.grants.derive(machineId, want,
      new Date(this.now() + DERIVED_DAYS * DAY).toISOString(), key !== null ? RENEW_DAYS * DAY : -Infinity,
      key !== null ? retryFailedBefore : -Infinity)
    this.recheck()
    // A grant a roster gives afresh is marked before it is published, as a person's invitation is.
    await this.takeMarks(invited.filter(grant => grant.mark === null)).catch(ignore)
    return { invited: invited.length, revoked: revoked.length }
  }
  /** The session an agent is bound to now, or null: one with none bound yet (a Codex agent before its first turn) has an
   *  empty one in its row (lib/registry.ts). */
  private sessionOf(agentId: string): string | null {
    return this.deps.resolveAgent(agentId)?.sessionId || null
  }
  /** Whether [agentId] is an agent here whose engine has a Chat for guests (`CHAT_ENGINES`). */
  private chats(agentId: string): boolean {
    return CHAT_ENGINES.has(this.deps.resolveAgent(agentId)?.engine)
  }
  /**
   * Marks each of [grants] whose mark is not taken yet, or found no session: one read of each agent's transcript as it
   * stands now, for all of that agent's grants, saved only while each grant is as it was given (grants.ts `marked`,
   * `sessionMarked`). An agent Share cannot resolve, or a read that fails, leaves them as they are, to be marked later;
   * one whose engine has no Chat is never read.
   * Every agent is asked at once: ShareChat reads four at a time, one read for each agent whoever waits on it.
   */
  private async takeMarks(grants: readonly HarnessGrant[]): Promise<void> {
    const chat = this.chat
    if (!chat) return
    const byAgent = new Map<string, HarnessGrant[]>()
    for (const grant of grants) byAgent.set(grant.agentId, [...byAgent.get(grant.agentId) ?? [], grant])
    await Promise.all([...byAgent].map(([agentId, theirs]) =>
      this.chats(agentId) ? this.markAgent(chat, agentId, theirs).catch(ignore) : undefined))
  }
  /** One read of where [agentId]'s transcript stands now, the mark of each of [theirs]; none while its newest turn has no
   *  cursor (A6), and a read that fails throws. */
  private async markAgent(chat: ShareChat, agentId: string, theirs: readonly HarnessGrant[]): Promise<void> {
    const mark = await chat.markOf(agentId)
    if (!mark) return
    for (const grant of theirs) {
      if (grant.mark === null) this.deps.grants.marked(grant.id, grant.expiresAt, mark)
      // Every other grant here found no session: sessionMarked checks it again.
      else this.deps.grants.sessionMarked(grant.id, grant.expiresAt, mark)
    }
  }
  /** The grants still to mark (saved before Chat, whose agent Share could not resolve, or whose mark found no session),
   *  one pass at a time: as Share starts, and every 30 s. A guest's open windows go on under the session it marks
   *  (`chatGoesOn`). */
  private markMissing(): void {
    if (this.marking || !this.chat) return
    this.marking = this.takeMarks(this.deps.grants.unmarked(this.deps.machineId())).catch(ignore)
      .finally(() => { this.marking = null })
  }
  /**
   * A guest's Chat read (#5676): a page of the turns after its grant's mark, or why not. The grant is the store's, and is
   * read again before the answer (`chatGoesOn`): a window closed meanwhile is answered nothing, and one whose grant was
   * removed or given afresh (a new mark) meanwhile is answered unavailable, its page read under a mark the grant no longer
   * has. `receive` does not wait on it: an observer's frames are handled one at a time
   * (services/sharingProcess.ts), and a read waits on the daemon, behind other guests' reads, which would hold this
   * guest's terminal acks and keys.
   */
  private async chatRead(connId: string, observer: Observer, p: Payload): Promise<void> {
    const grant = this.invitation(observer), chat = this.chat
    if (!grant || p.agentId !== grant.agentId) { this.refuseChat(connId, CHAT_PAGE, p.requestId, 'NOT_ALLOWED'); return }
    if (!this.chats(grant.agentId)) { this.refuseChat(connId, CHAT_PAGE, p.requestId, 'UNSUPPORTED'); return }
    if (!chat) { this.refuseChat(connId, CHAT_PAGE, p.requestId, 'UNAVAILABLE'); return }
    const before = p.before
    // Any other is answered as a cursor Share did not hand is (chatLive.ts): an empty page, the daemon not asked. Read
    // as no `before`, it would be a newest page, and move where the window's live begins.
    if (!handable(before)) { this.chatPage(connId, p.requestId, { events: [], more: false }); return }
    let page: ChatPage
    try {
      if (grant.mark === null || grant.mark.sessionId === null) await this.markAgent(chat, grant.agentId, [grant])
      const marked = this.invitation(observer)
      // No mark while the agent's newest turn has no cursor (A6): there is nothing to show yet, which is no failure.
      if (!marked?.mark) { this.chatPage(connId, p.requestId, { events: [], more: false }); return }
      observer.chatUnder = { mark: marked.mark, expiresAt: marked.expiresAt }
      page = await chat.read(connId, grant.agentId, marked.mark, before)
    } catch {
      // A newest page that failed leaves nothing followed; a page back that failed leaves the window's live as it was.
      if (before === undefined) chat.unfollow(connId)
      this.refuseChat(connId, CHAT_PAGE, p.requestId, 'UNAVAILABLE'); return
    }
    const open = this.observers.get(connId) === observer
    if (!open || !this.chatGoesOn(observer)) {
      chat.unfollow(connId)
      // A guest whose window is still open is told, rather than left waiting for a page that never comes.
      if (open) this.refuseChat(connId, CHAT_PAGE, p.requestId, 'UNAVAILABLE')
      return
    }
    this.chatPage(connId, p.requestId, page)
  }
  /**
   * Whether a window's Chat goes on under its grant as the store holds it now: under the mark it last read by, or under
   * the session that another of the guest's windows, or the 30 s pass (`markMissing`), met for a mark that found none
   * (grants.ts `sessionMarked`), which becomes this window's mark too. Only under the expiry it read by: a grant removed
   * and given again has another, and a mark of its own. What the window is pushed still begins where its own Chat did
   * (chatLive.ts, each window's fence), so it gets nothing from before what it saw.
   */
  private chatGoesOn(observer: Observer): boolean {
    const grant = this.invitation(observer), under = observer.chatUnder
    if (!grant?.mark || !under) return false
    if (sameMark(grant.mark, under.mark)) return true
    if (under.mark.sessionId !== null || grant.expiresAt !== under.expiresAt) return false
    observer.chatUnder = { mark: grant.mark, expiresAt: grant.expiresAt }
    return true
  }
  /** A page that answers a guest's Chat read, counted. */
  private chatPage(connId: string, requestId: unknown, page: ChatPage): void {
    this.send(connId, { type: CHAT_PAGE, payload: { requestId, events: page.events,
      ...(page.before === undefined ? {} : { before: page.before }), more: page.more } })
    this.measure('share_chat_read')
  }
  /**
   * A guest's message in a shared agent's Chat (#5676), sent to the agent as the owner's own apps send one: only to an
   * agent whose engine has a Chat (`CHAT_ENGINES`), while its invitation lets it type (`writes`, asked as for every input frame, so a revoke still waiting its turn refuses
   * it) and it holds control of the pane, as its keys reach the pane only then. Refused by the first of these it fails,
   * in this order, then for what it says. Asked again as the chat line opens: the owner may take any of them away
   * meanwhile.
   */
  private async chatSend(connId: string, observer: Observer, grant: HarnessGrant | null, p: Payload): Promise<void> {
    const refusal = this.sendRefusal(connId, observer, grant, p.agentId) ?? chatContentError(p.content)
    if (refusal) { this.refuseChat(connId, CHAT_SEND_RESULT, p.requestId, refusal); return }
    // Why the guest could no longer send as the line opened, if it could not (chatLinks.ts `post` asks once).
    let withdrawn: ChatRefusal | null = null
    // A guest who writes has a tool connection (`writes`), and so a Chat.
    const posted = await this.chat!.send(grant!.agentId, p.content as string, () => {
      withdrawn = this.sendRefusal(connId, observer, this.invitation(observer), p.agentId)
      return withdrawn === null
    })
    if (posted !== 'sent') { this.refuseChat(connId, CHAT_SEND_RESULT, p.requestId, withdrawn ?? 'UNAVAILABLE'); return }
    this.send(connId, { type: CHAT_SEND_RESULT, payload: { requestId: p.requestId, ok: true } })
    this.measure('share_chat_send')
  }
  /** Why the guest on [connId] may not send in [agentId]'s Chat under [grant], as the store holds it now: its window
   *  closed, not its agent's, an engine with no Chat, view only, or not holding control; null when it may. */
  private sendRefusal(connId: string, observer: Observer, grant: HarnessGrant | null, agentId: unknown): ChatRefusal | null {
    return this.observers.get(connId) !== observer || !grant || agentId !== grant.agentId ? 'NOT_ALLOWED'
      : !this.chats(grant.agentId) ? 'UNSUPPORTED' : !this.writes(observer, grant) ? 'VIEW_ONLY'
        : !this.guests.holds(connId) ? 'NOT_HELD' : null
  }
  /** A refused Chat request: its code to the guest in the answer its request takes, then a count and a line in fixed
   *  words, never what the guest sent. */
  private refuseChat(connId: string, answer: typeof CHAT_PAGE | typeof CHAT_SEND_RESULT, requestId: unknown, code: ChatRefusal): void {
    this.send(connId, { type: answer, payload: { requestId, error: code } })
    this.measure('share_chat_refused')
    console.log(`[share] chat ${code}`)
  }
  /** A live push to a guest's Chat, sent only while its Chat goes on under its grant (`chatGoesOn`): a window whose grant
   *  is gone, or was given afresh, is let go, so nothing under the old mark reaches it, and is followed again as it reads. */
  private pushChat(connId: string, agentId: string, events: ChatEvent[]): void {
    const observer = this.observers.get(connId)
    if (!observer || !this.chatGoesOn(observer)) { this.chat?.unfollow(connId); return }
    this.send(connId, { type: CHAT_EVENTS, payload: { agentId, events } })
  }
  private async ownerPublicKey(): Promise<string> {
    return b64e(this.deps.key ? await this.deps.key.publicKey() : this.deps.identity!.pub)
  }
  private comments(action: string, agentId: string, author: CommentAuthor | null, payload: Payload): Payload {
    const store = this.deps.collaboration
    if (!store) return { error: 'UNSUPPORTED', detail: 'Update Harness on the owner machine to use comments.' }
    const machineId = this.deps.machineId()
    const error = action === 'comment_post' ? store.post(machineId, agentId, author, payload)
      : action === 'comment_remove' ? store.remove(machineId, agentId, author, payload.id) : null
    return error ? { error: 'COMMENT_REJECTED', detail: error }
      : { comments: store.comments(machineId, agentId, author), canComment: author !== null }
  }
  private broadcastComments(agentId: string): void {
    for (const [id, observer] of this.observers) if (observer.grant.agentId === agentId) {
      this.send(id, { type: 'observer_comments', payload: this.comments('comments', agentId, observer.author, {}) })
    }
  }
  sync(): Promise<void> {
    if (this.syncing) return this.syncing
    const run = async () => {
      for (const grant of this.deps.grants.all().filter(g => g.pending && g.machineId === this.deps.machineId())) {
        try {
          const result = await this.deps.publish(grant.revoked ? 'DELETE' : 'PUT', `/api/harness-shares/${grant.id}`,
            grant.revoked ? undefined : { machineId: grant.machineId, agentId: grant.agentId,
              recipientEmail: grant.recipientEmail, name: grant.name, engine: grant.engine,
              ownerPublicKey: grant.ownerPublicKey, expiresAt: grant.expiresAt,
              // A read invitation's body stays as it was, so an older backend still takes it.
              ...(grant.permission === 'write' ? { permission: 'write' } : {}) })
          if (result.status >= 200 && result.status < 300 || grant.revoked && result.status === 404) {
            // A revoke, renewal or switch of permission may have happened while this network request was in flight.
            const current = this.deps.grants.all().find(g => g.id === grant.id)
            if (current?.revoked === grant.revoked && current.expiresAt === grant.expiresAt
              && current.permission === grant.permission) this.deps.grants.synced(grant.id)
          } else if (!grant.revoked && [400, 403, 409, 422].includes(result.status)) {
            // Only the code is read: the backend's message is its own text, never saved or shown (#5366).
            const code = (result.body as { error?: { code?: unknown } } | undefined)?.error?.code
            console.log(`[sharing] invitation refused · ${result.status} ${codeOrLength(code)}`)
            const current = this.deps.grants.all().find(g => g.id === grant.id)
            if (current && !current.revoked && current.expiresAt === grant.expiresAt && current.permission === grant.permission) {
              this.deps.grants.failed(grant.id, shareLine(result.status, code))
            }
          }
        } catch { /* Persisted pending change is retried, including after daemon restart. */ }
      }
      const store = this.deps.collaboration
      for (const link of store?.links().filter(l => l.pending && l.machineId === this.deps.machineId()) ?? []) {
        try {
          const result = await this.deps.publish(link.visibility === 'off' ? 'DELETE' : 'PUT', `/api/harness-links/${link.id}`,
            link.visibility === 'off' ? undefined : { machineId: link.machineId, agentId: link.agentId,
              name: link.name, engine: link.engine, ownerPublicKey: link.ownerPublicKey, visibility: link.visibility })
          if (result.status >= 200 && result.status < 300 || link.visibility === 'off' && result.status === 404) store!.published(link, null)
          else if (link.visibility !== 'off' && [400, 403, 409, 422].includes(result.status)) {
            store!.published(link, 'The link could not be published. Try saving its access setting again.')
            this.recheck()
          }
        } catch { /* Owner policy is already durable. Retry metadata publication after reconnect. */ }
      }
    }
    this.syncing = run().finally(() => { this.syncing = null })
    return this.syncing
  }
}
