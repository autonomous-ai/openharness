// The devices' three requests for the cards between computers of one account
// (docs/plans/2026-12-17-notify-across-machines-design.md §4): a post or a sync from another computer, a host's Reply or ✕
// on a card of this one, and a close from a card's home. Each is answered only to another computer of this account that
// is listed here and pinned (cable/noticeFrames.ts noticeSender), and read through cable/noticeFrames.ts before anything
// else sees it.

import type { Asker, ServiceRequest } from '../core/api.js'
import type { SendOutcome } from '../cable/cableSession.js'
import {
  NOTICE_CARDS_MAX, NOTICE_NAME_MAX, noticeSender, parseNoticeAnswer, parseNoticeClose, parseNoticePost, type NoticeAnswer,
  type NoticeAnswerOutcome, type NoticePost, type NoticePostAnswer, type NoticePostCard, type NoticeRefusal, type NoticeSync,
  type NoticeSyncAnswer,
} from '../cable/noticeFrames.js'
import { NOTICE_POST_WAIT_MS } from '../cable/noticePosts.js'
import type { NeedCard, Notices } from '../cable/notices.js'
import type { ReplySends } from '../cable/replySends.js'
import { roundDrawable } from '../cable/roundGlyphs.js'
import { FLEET_UNAVAILABLE, type Fleet, type LaneAskType } from './fleet.js'

export interface DeviceNoticesDeps {
  /** This computer's machine id. */
  self(): string
  /** An owner row of the devices' machine list. */
  listed(machineId: string): boolean
  /** Pinned here, and not as another account's share (lib/accountDial.ts linkedIn). */
  linked(machineId: string): boolean
  /** A dial host takes another computer's post (RemoteNotices.post). */
  posted(from: string, post: NoticePost): NoticePostAnswer
  /** The card's home answers a dial host's sync (NoticePosts.synced). */
  synced(from: string, sync: NoticeSync): NoticeSyncAnswer
  /** A dial host closes those of the sender's cards (RemoteNotices.close): how many it held. */
  closed(from: string, ids: string[]): number
  /** The card's home answers a host's Reply or ✕ (answerNotice). */
  answered(from: string, answer: NoticeAnswer): Promise<NoticeAnswerOutcome>
  /** Monotonic ms. */
  now(): number
  log(line: string): void
}

const NOT_ALLOWED = { error: 'NOT_ALLOWED' }
const BAD_REQUEST = { error: 'BAD_REQUEST' }
const ANSWERED_ELSEWHERE = 'Answered elsewhere.'

export function deviceNoticeRequests(deps: DeviceNoticesDeps): Record<'notice_post' | 'notice_answer' | 'notice_close', ServiceRequest> {
  const logged = new Set<NoticeRefusal>()
  /** Logged once for each kind: up to sixteen computers may be refused alike, again and again. */
  const refused = <T>(kind: NoticeRefusal, answer: T): T => {
    if (!logged.has(kind)) {
      logged.add(kind)
      deps.log(`[device] notice · refused · ${kind}`)
    }
    return answer
  }
  /** The computer that sent the frame, or null for one refused. */
  const senderOf = (asker: Asker): string | null => {
    const sender = noticeSender(asker, { self: deps.self(), listed: (id) => deps.listed(id), linked: (id) => deps.linked(id) })
    return 'refused' in sender ? refused(sender.refused, null) : sender.machineId
  }
  /** Each host's answers to the cards here, by host and card, oldest first, with when they came. */
  const answers = new Map<string, { at: number; outcome: Promise<NoticeAnswerOutcome> }>()
  /**
   * A host's answer to a card goes once. The lane asks again after a session refusal the relay could forge (fleet.ts
   * laneAsk), and the host reads that second answer: so the same host's answer to the same card, while the host still
   * waits for one, is answered as the first was, and its words are never sent twice. One not sent is forgotten as it is
   * told, so the person may try again; one that failed as it went is kept, as its words may have gone
   * (cable/replySends.ts). Another host's answer to the card is its own: the card's state answers it. So is a ✕ after a
   * Reply, or a Reply after a ✕: each kind is kept apart.
   */
  const answerOnce = (from: string, answer: NoticeAnswer): Promise<NoticeAnswerOutcome> => {
    const now = deps.now()
    for (const [key, { at }] of answers) if (now - at >= NOTICE_POST_WAIT_MS) answers.delete(key)
    const key = `${from} ${answer.id} ${'close' in answer ? 'close' : 'reply'}`
    const kept = answers.get(key)
    if (kept) return kept.outcome
    const outcome = deps.answered(from, answer)
    answers.set(key, { at: now, outcome })
    // As many as a computer's cards: the oldest goes first.
    if (answers.size > NOTICE_CARDS_MAX) answers.delete(answers.keys().next().value!)
    void outcome.then(({ outcome: told }) => {
      if (told === 'not sent' && answers.get(key)?.outcome === outcome) answers.delete(key)
    }, () => {})
    return outcome
  }

  return {
    notice_post: (payload, asker) => {
      const from = senderOf(asker)
      if (from === null) return NOT_ALLOWED
      const frame = parseNoticePost(payload, from)
      if ('refused' in frame) return refused(frame.refused, BAD_REQUEST)
      return frame.kind === 'sync' ? { ok: true, ...deps.synced(from, frame) } : { ...deps.posted(from, frame) }
    },
    notice_answer: async (payload, asker) => {
      const from = senderOf(asker)
      if (from === null) return NOT_ALLOWED
      const answer = parseNoticeAnswer(payload)
      if (!answer) return refused('malformed', BAD_REQUEST)
      return { ...await answerOnce(from, answer) }
    },
    notice_close: (payload, asker) => {
      const from = senderOf(asker)
      if (from === null) return NOT_ALLOWED
      const close = parseNoticeClose(payload, from)
      if ('refused' in close) return refused(close.refused, BAD_REQUEST)
      return { closed: deps.closed(from, close.ids) }
    },
  }
}

/** A host's Reply or ✕ on a card open here, from any computer noticeSender accepts: a card's home that started again
 *  keeps no record of the hosts it posted to. A Reply is pinned and sent as a press on a dial here is
 *  (cable/cableHost.ts replyPin, sendReply). A card no longer held here is answered closed, so the host drops its row;
 *  one held that takes no Reply now (still being sent, a proceeding one) is not sent, and stays there. */
export async function answerNotice(notices: Pick<Notices, 'open' | 'pin' | 'ignored'>, replies: Pick<ReplySends, 'voice'>,
  answer: NoticeAnswer): Promise<NoticeAnswerOutcome> {
  const card = notices.open().find(({ id }) => id === answer.id)
  if (!card) return { outcome: 'closed' }
  if ('close' in answer) {
    notices.ignored(answer.id)
    return { outcome: 'closed' }
  }
  const pinned = notices.pin(answer.id, card.agentId)
  if (!pinned.ok) return { outcome: 'not sent', message: pinned.why === 'sending' ? 'Still sending.' : ANSWERED_ELSEWHERE }
  return outcomeOf(await replies.voice(pinned.pin, answer.reply))
}

function outcomeOf(sent: SendOutcome): NoticeAnswerOutcome {
  if (sent.ok) return { outcome: sent.queued ? 'held' : 'sent' }
  return { outcome: 'not sent', ...(sent.message !== undefined && { message: sent.message }) }
}

/** The requests NoticePosts, NoticeSyncs and a dial host's Reply or ✕ send another computer, sealed on the fleet's lane. The lane answers a refusal
 *  (fleet.ts LaneAnswer), as sixteen computers refusing alike must not switch the fleet off; for them it is a failure,
 *  read by its code. */
export function laneAsks(fleet: Pick<Fleet, 'laneAsk'> | null):
  (machineId: string, type: LaneAskType, payload: Record<string, unknown>, timeoutMs: number) => Promise<Record<string, unknown>> {
  return async (machineId, type, payload, timeoutMs) => {
    if (!fleet) throw new Error(FLEET_UNAVAILABLE)
    const asked = await fleet.laneAsk(machineId, type, payload, timeoutMs)
    if (asked.ok) return asked.answer
    throw new Error(asked.error)
  }
}

/** A card open here as a post carries it, its agent [name] cut to what a host takes: a longer one refuses the whole post
 *  there (cable/noticeFrames.ts). [sound]: whether it may ring there. */
export function postCard(card: NeedCard, name: string | undefined, sound: boolean): NoticePostCard {
  const { id, kind, line, full, agentId, engine, host } = card
  return {
    id, kind, line, ...(full !== undefined && { full }), sound,
    agent: { id: agentId, name: [...roundDrawable(name ?? 'An agent')].slice(0, NOTICE_NAME_MAX).join(''), ...(engine && { engine }),
      pane: host === 'harness' },
  }
}
