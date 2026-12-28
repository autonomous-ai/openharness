/**
 * What went out on a peer link and is not confirmed yet (#6191). A live link is moved onto a second one, and the old
 * one is closed at once: what was still on its way there was on neither link after, a screen or a key. The mover sends
 * these again on the new link first, sealed as they were and in their order. One that had arrived after all is dropped
 * by its seal's number (e2ee/replayWindow.ts, as old as the link itself), so nothing is shown or typed twice.
 */

/** Held per link. A move finds a round trip's worth; only a link that stopped carrying comes near these. Well below
 *  the replay window (4,096), so whatever is sent again is still known there if it had arrived. */
export const SENT_FRAMES_MAX = 1_024
/** By what goes first ([SentFrames]'s `first`). All of it goes on the new link at once, which takes 2 MiB: the machine's
 *  leaves room for the screens that follow, the viewer's is a full link and its last message, so an upload stays whole. */
export const SENT_FRAMES_MAX_BYTES = { binary: 1024 * 1024, words: 2.5 * 1024 * 1024 }

export class SentFrames {
  /** One place for every message of the channel, oldest first: its frame, null where nothing is to be sent again, or
   *  undefined where a frame was left out for room. */
  private messages: Array<string | Buffer | null | undefined> = []
  private leftOut = 0
  held = 0
  bytes = 0

  /** [first] go first when it is full: the machine's screens (`binary`; a whole one follows a move), or the viewer's
   *  words about a terminal rather than its keys (`words`). */
  constructor(private readonly first: 'binary' | 'words') {}

  /** A message went out, [unconfirmed] of them now, this one included; null when that cannot be read. */
  add(data: string | Buffer, again: boolean, unconfirmed: number | null): void {
    if (unconfirmed === null) { this.clear(); return }
    this.messages.push(again ? data : null)
    if (again) { this.held++; this.bytes += data.length }
    this.trim(unconfirmed)
    while (this.held > SENT_FRAMES_MAX || this.bytes > SENT_FRAMES_MAX_BYTES[this.first]) this.leaveOneOut()
  }

  /** The frames still not confirmed, handed over once, and how many had to be left out for room. */
  take(unconfirmed: number | null): { frames: Array<string | Buffer>; leftOut: number } {
    if (unconfirmed === null) this.clear()
    else this.trim(unconfirmed)
    const taken = { frames: this.messages.filter((data) => data != null), leftOut: this.leftOut }
    this.clear()
    return taken
  }

  clear(): void {
    this.messages = []
    this.held = this.bytes = this.leftOut = 0
  }

  private trim(unconfirmed: number): void {
    const confirmed = this.messages.length - unconfirmed
    if (confirmed <= 0) return
    for (let i = 0; i < confirmed; i++) this.release(this.messages[i])
    this.messages.splice(0, confirmed)
  }

  private leaveOneOut(): void {
    let at = this.messages.findIndex((data) => data != null && (typeof data === 'string') === (this.first === 'words'))
    if (at < 0) at = this.messages.findIndex((data) => data != null)
    this.release(this.messages[at])
    this.messages[at] = undefined
    this.leftOut++
  }

  /** A place's frame is held no more. */
  private release(data: string | Buffer | null | undefined): void {
    if (data === undefined) this.leftOut--
    if (data == null) return
    this.held--
    this.bytes -= data.length
  }
}

/**
 * How many of a channel's messages the other side has not confirmed. Its public `bufferedAmount` is 0 as soon as they
 * leave this computer, so this reads the link library's own queue (werift, pinned; terminalP2pMove.spec.ts fails if it
 * moves): the channel's next message number less the oldest one still queued. Null when that is not there to read.
 */
export function unconfirmedMessages(pc: unknown, channelId: number | undefined): number | null {
  try {
    const transport = (pc as { sctpTransport: { dataChannelQueue: unknown; sctp: {
      sentQueue: Array<{ streamSeqNum: number }>; outboundQueue: Array<{ streamSeqNum: number }>; outboundStreamSeq: Record<number, number>
    } } }).sctpTransport
    const { sentQueue, outboundQueue, outboundStreamSeq } = transport.sctp
    const waiting = transport.dataChannelQueue
    if (!Array.isArray(sentQueue) || !Array.isArray(outboundQueue) || !Array.isArray(waiting)) return null
    const next = outboundStreamSeq[channelId!]
    const oldest = sentQueue[0] ?? outboundQueue[0]
    const count = (oldest ? (next! - oldest.streamSeqNum) & 0xffff : 0) + waiting.length
    return Number.isInteger(next) && (!oldest || Number.isInteger(oldest.streamSeqNum)) ? count : null
  } catch { return null }
}
