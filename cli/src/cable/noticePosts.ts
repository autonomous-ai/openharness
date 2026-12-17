// The card's home: the computer where `harness device notify` ran keeps the card, and offers it to the account's dial
// hosts on other computers (docs/plans/2026-12-17-notify-across-machines-design.md §4). It posts each card to them,
// answers a host's sync with the cards it holds, and closes a card at every host that may hold it.

import { ACCOUNT_MACHINES_MAX, type AccountMachine } from '../lib/accountDial.js'
import { codeOrLength } from '../lib/log.js'
import {
  NOTICE_CARDS_MAX, parseNoticePostAnswer, type NoticePostAnswer, type NoticePostCard, type NoticeSync, type NoticeSyncAnswer,
} from './noticeFrames.js'

/** How long a notice waits for a dial elsewhere to take its card: `notify` answers within it. */
export const NOTICE_TAKE_MS = 3_000
/** How long a post or a close waits for its answer: the lane's own bound (deviceLink RPC_TIMEOUT_MS). A take that comes
 *  after NOTICE_TAKE_MS is still heard, so a card no dial took in time is closed at the host that took it late. */
export const NOTICE_POST_WAIT_MS = 15_000

export interface NoticePostsDeps {
  /** The account's dial hosts now (accountDialHosts), read fresh each time. */
  hosts(): readonly AccountMachine[]
  /** One request sealed for that machine; it rejects on the machine's error or at [timeoutMs]. */
  ask(machineId: string, type: 'notice_post' | 'notice_close', payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** The cards open here (Notices.open), as a post carries them. */
  open(): NoticePostCard[]
  /** This computer's machine id. */
  self(): string
  now(): number
  setTimer(ms: number, run: () => void): { cancel(): void }
  log(line: string): void
}

export interface PostResult {
  /** A host took the card. */
  taken: boolean
  /** No host took it, and one answered that it was past its limits (Q3). */
  limited: boolean
  /** The names of the hosts that neither took nor limited it when this was told: no answer, an error, an older CLI, or
   *  no dial attached there. */
  missed: string[]
  /** A host answered that it has no dial, though its row says it has one: the list is behind, as no change of a dial is
   *  pushed (Review Focus 4). */
  stale: boolean
}

/** One of this computer's cards at the hosts. Every card closes here (Notices: its 24 hours at most), and a gone card's
 *  entry goes with its last post's answer (NOTICE_POST_WAIT_MS), so the entries stay within the cards open here. */
interface Held {
  /** The hosts that hold it: each keeps it until it closes, whatever the list says of its dial since. */
  takers: Set<string>
  /** Its posts still waiting for an answer. */
  asks: number
  /** It closed here, or no dial took it in time: a host that takes it now is closed at once. */
  gone: boolean
}

/** A failed ask's kind for the log: its code (UNSUPPORTED from an older CLI, NOT_LINKED, …), never its words, which may
 *  quote what the other computer said. */
function failure(code: string): string {
  return code.startsWith('text(') ? 'error' : code
}

export class NoticePosts {
  private readonly cards = new Map<string, Held>()
  private lastTake: number | undefined

  constructor(private readonly deps: NoticePostsDeps) {}

  /** Offers a new card to every dial host, and tells at its first take, at NOTICE_TAKE_MS, or once every host answered,
   *  whichever comes first. Never retried. */
  post(card: NoticePostCard): Promise<PostResult> {
    const hosts = this.hosts()
    const log = this.logger('post')
    this.posting(card.id)
    return new Promise((resolve) => {
      const took = new Set<string>()
      const limited = new Set<string>()
      let stale = false
      let waiting = hosts.length
      let told = false
      const tell = (): void => {
        if (told) return
        told = true
        timer?.cancel()
        resolve({
          taken: took.size > 0,
          limited: took.size === 0 && limited.size > 0,
          missed: hosts.filter(({ machineId }) => !took.has(machineId) && !limited.has(machineId)).map(({ name }) => name),
          stale,
        })
      }
      const timer = hosts.length > 0 ? this.deps.setTimer(NOTICE_TAKE_MS, tell) : undefined
      for (const { machineId } of hosts) {
        this.send(card, machineId, false, log, (answer) => {
          if (answer?.taken.includes(card.id)) took.add(machineId)
          else if (answer?.limited.includes(card.id)) limited.add(machineId)
          if (answer?.dial === false) stale = true
          waiting -= 1
          if (took.size > 0 || waiting === 0) tell()
        })
      }
      if (hosts.length === 0) tell()
    })
  }

  /** A card whose agent was found again (Q8): posted once more as restored, so it shows and never rings. Its answers are
   *  read for takes alone. */
  repost(card: NoticePostCard): void {
    const log = this.logger('post')
    this.posting(card.id)
    for (const { machineId } of this.hosts()) this.send(card, machineId, true, log)
  }

  /** No dial took the card in time, and it was never made here: a host that took it, or takes it now, is closed. */
  withdrawn(id: string): void {
    this.end(id, [])
  }

  /** The card closed here: one close to every host the list names now and every host that holds it. This computer may
   *  have started again since it posted, so the takes it heard are not all the hosts that hold it; a host that holds
   *  none answers so. */
  closed(id: string): void {
    this.end(id, this.hosts().map(({ machineId }) => machineId))
  }

  /** A host's sync: the cards open here that it lacks, restored so they never ring, and the ids it holds that are no
   *  longer open here. It sends nothing. */
  synced(sync: NoticeSync): NoticeSyncAnswer {
    const held = new Set(sync.held)
    const open = this.deps.open()
    // A host refuses a sync's answer of more than forty cards whole (noticeFrames.parseNoticeSyncAnswer).
    const cards = open.filter(({ id }) => !held.has(id)).slice(0, NOTICE_CARDS_MAX)
    const openIds = new Set(open.map(({ id }) => id))
    // The host holds what it named and what it gets now: a close reaches it, though its row may not say dial (an old
    // backend, a list behind) and its sync is no take.
    for (const id of [...sync.held.filter((id) => openIds.has(id)), ...cards.map(({ id }) => id)]) {
      this.held(id).takers.add(sync.machineId)
    }
    return {
      post: { kind: 'post', machineId: this.deps.self(), restored: true, cards },
      gone: sync.held.filter((id) => !openIds.has(id)),
    }
  }

  /** When a host last took a card: a dial elsewhere answered then (the second look). */
  lastTakenAt(): number | undefined {
    return this.lastTake
  }

  /** The dial hosts to post to: never this computer, sixteen at most. */
  private hosts(): AccountMachine[] {
    const self = this.deps.self()
    return this.deps.hosts().filter(({ machineId }) => machineId !== self).slice(0, ACCOUNT_MACHINES_MAX)
  }

  private held(id: string): Held {
    let held = this.cards.get(id)
    if (!held) this.cards.set(id, held = { takers: new Set(), asks: 0, gone: false })
    return held
  }

  /** The card is open here from now: a take of it is kept, one its earlier posts bring included. */
  private posting(id: string): void {
    const held = this.cards.get(id)
    if (held) held.gone = false
  }

  /** One post of [card] to [machineId], never retried. A take is kept, or closed at once when the card is gone here;
   *  [heard] gets the answer, or null for none it can read. */
  private send(card: NoticePostCard, machineId: string, restored: boolean, log: (kind: string) => void,
    heard?: (answer: NoticePostAnswer | null) => void): void {
    const held = this.held(card.id)
    held.asks += 1
    const payload = { kind: 'post', machineId: this.deps.self(), restored, cards: [card] }
    void this.deps.ask(machineId, 'notice_post', payload, NOTICE_POST_WAIT_MS)
      .then((reply) => {
        const answer = parseNoticePostAnswer(reply)
        if (!answer) log('malformed')
        return answer
      }, (error: unknown) => {
        log(failure(codeOrLength(error instanceof Error ? error.message : '')))
        return null
      })
      .then((answer) => {
        held.asks -= 1
        if (answer?.taken.includes(card.id)) {
          this.lastTake = this.deps.now()
          if (held.gone) this.close(machineId, card.id, this.logger('close'))
          else held.takers.add(machineId)
        }
        this.prune(card.id, held)
        heard?.(answer)
      })
  }

  /** The card is gone here: one close to each of [hosts] and each host that holds it. */
  private end(id: string, hosts: readonly string[]): void {
    const at = new Set(hosts)
    const held = this.cards.get(id)
    if (held) {
      for (const machineId of held.takers) at.add(machineId)
      held.takers.clear()
      held.gone = true
      this.prune(id, held)
    }
    const log = this.logger('close')
    for (const machineId of at) this.close(machineId, id, log)
  }

  private close(machineId: string, id: string, log: (kind: string) => void): void {
    void this.deps.ask(machineId, 'notice_close', { machineId: this.deps.self(), ids: [id] }, NOTICE_POST_WAIT_MS)
      .catch((error: unknown) => log(failure(codeOrLength(error instanceof Error ? error.message : ''))))
  }

  /** A card no post waits on is forgotten once it is gone, or when no host holds it. */
  private prune(id: string, held: Held): void {
    if (held.asks === 0 && (held.gone || held.takers.size === 0)) this.cards.delete(id)
  }

  /** Each kind of failure logged once for one post, repost or close to the hosts: up to sixteen of them fail alike. */
  private logger(what: 'post' | 'close'): (kind: string) => void {
    const logged = new Set<string>()
    return (kind) => {
      if (logged.has(kind)) return
      logged.add(kind)
      this.deps.log(`[device] notice · ${what} · ${kind}`)
    }
  }
}
