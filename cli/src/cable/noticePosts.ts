// The card's home: the computer where `harness device notify` ran keeps the card, and offers it to the account's dial
// hosts on other computers (docs/plans/2026-12-17-notify-across-machines-design.md §4). It posts each card to them,
// answers a host's sync with the cards it holds, and closes a card at every host that may hold it. Its own Needs you rows
// go the same way (#5683, docs/plans/2026-12-18-remote-needs-rows-design.md): RowsOut tells which to post and close at
// each change of them, and NoticePosts carries them.

import { ACCOUNT_MACHINES_MAX, type AccountMachine } from '../lib/accountDial.js'
import { codeOrLength } from '../lib/log.js'
import { DIALOG_ROW_ID, QUESTION_ROW_ID, QUOTA_ROW_ID, STOPPED_ROW_ID, WAIT_ROW_ID, type NeedRow } from './needs.js'
import {
  NOTICE_CARDS_MAX, parseNoticePostAnswer, parseRowCard, type NoticePostAnswer, type NoticePostCard, type NoticeRowCard,
  type NoticeSync, type NoticeSyncAnswer, type RowKind,
} from './noticeFrames.js'

/** How long a notice waits for a dial elsewhere to take its card: `notify` answers within it. */
export const NOTICE_TAKE_MS = 3_000
/** How long a post or a close waits for its answer: the lane's own bound (deviceLink RPC_TIMEOUT_MS). A take that comes
 *  after NOTICE_TAKE_MS is still heard, so a card no dial took in time is closed at the host that took it late. */
export const NOTICE_POST_WAIT_MS = 15_000
/** The rows remembered past their leaving: what each was told (RowsOut), and the hosts that took each (NoticePosts). This
 *  computer posts forty at most, so the open ones are always among them. */
export const ROWS_TOLD_MAX = 64

export interface NoticePostsDeps {
  /** The account's dial hosts now (accountDialHosts), read fresh each time. */
  hosts(): readonly AccountMachine[]
  /** One request sealed for that machine; it rejects on the machine's error or at [timeoutMs]. */
  ask(machineId: string, type: 'notice_post' | 'notice_close', payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** [machineId] answered that it has no dial: its own word, whatever its row says. */
  noDial(machineId: string): void
  /** The cards open here (Notices.open), as a post carries them. */
  open(): NoticePostCard[]
  /** This computer's machine id. */
  self(): string
  now(): number
  setTimer(ms: number, run: () => void): { cancel(): void }
  log(line: string): void
  /** A host's sync: this computer's rows as its answer carries them, and those of [held] gone here (RowsOut.synced). */
  syncRows(held: readonly string[]): { rows: NoticeRowCard[]; gone: string[] }
  /** Once a post with rows, after every host answered or failed: a kind per row card in it, and whether any host took
   *  one of them (the leader's answer 2). */
  rowsPosted(kinds: readonly RowKind[], taken: boolean): void
}

/** What a post of rows came to, for RowsOut.answered: [untaken], its rows no host took (a limit, no dial, a failure);
 *  [applied], a host with a dial answered it, so an `all` post closed this computer's other rows there; [lost], it failed
 *  on the way to a host, which may hold its rows all the same. */
export interface RowsPosted { untaken: string[]; applied: boolean; lost: boolean }

export interface PostResult {
  /** A host took the card. */
  taken: boolean
  /** No host took it, and one answered that it was past its limits (Q3). */
  limited: boolean
  /** The names of the hosts that neither took nor limited it when this was told: no answer, an error, an older CLI, or
   *  no dial attached there. */
  missed: string[]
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

/** The failures that say a host took nothing: it refused the post, its CLI is older, or it was never sent one. After any
 *  other (a timeout, the lane or its session gone, an answer it cannot read) the host may hold what it was sent. */
const REFUSALS: ReadonlySet<string> = new Set(['BAD_REQUEST', 'NOT_ALLOWED', 'NOT_READY', 'NOT_LINKED', 'UNSUPPORTED'])

/** A failed ask's kind for the log: its code (UNSUPPORTED from an older CLI, NOT_LINKED, …), never its words, which may
 *  quote what the other computer said. */
function failure(code: string): string {
  return code.startsWith('text(') ? 'error' : code
}

export class NoticePosts {
  private readonly cards = new Map<string, Held>()
  /** This computer's rows at the hosts, as its cards are, the one posted last the newest. RowsOut's `end` forgets what
   *  it posted, so a row taken before it may never be closed through here: the oldest no post waits on go past
   *  ROWS_TOLD_MAX. */
  private readonly rows = new Map<string, Held>()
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
        })
      }
      const timer = hosts.length > 0 ? this.deps.setTimer(NOTICE_TAKE_MS, tell) : undefined
      for (const { machineId } of hosts) {
        this.send(card, machineId, false, log, (answer) => {
          if (answer?.taken.includes(card.id)) took.add(machineId)
          else if (answer?.limited.includes(card.id)) limited.add(machineId)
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
    // Every row open here goes in the answer (Decision 6): a held one a lost post left stale is refreshed in place.
    const rows = this.deps.syncRows(sync.heldRows)
    for (const { id } of rows.rows) this.rowPosting(id, 0).takers.add(sync.machineId)
    this.trimRows()
    return {
      post: { kind: 'post', machineId: this.deps.self(), restored: true, cards, rows: rows.rows },
      gone: sync.held.filter((id) => !openIds.has(id)),
      goneRows: rows.gone,
    }
  }

  /** One post of this computer's rows to every dial host, `all` when it names every row here, never retried. It resolves
   *  once every host answered or failed. Each host's outcome is logged once a kind, an empty `all` post's as `all`. */
  postRows(rows: readonly NoticeRowCard[], all: boolean): Promise<RowsPosted> {
    const hosts = this.hosts()
    const log = this.logger('post', 'row')
    const payload = { kind: 'post', machineId: this.deps.self(), restored: false, cards: [], rows, ...(all && { all: true }) }
    const held = rows.map(({ id }) => this.rowPosting(id, hosts.length))
    this.trimRows()
    const taken = new Set<string>()
    let applied = false
    let lost = false
    return Promise.all(hosts.map(({ machineId }) => this.deps.ask(machineId, 'notice_post', payload, NOTICE_POST_WAIT_MS)
      .then((reply) => parseNoticePostAnswer(reply) ?? 'malformed',
        (error: unknown) => failure(codeOrLength(error instanceof Error ? error.message : '')))
      .then((answer) => {
        if (typeof answer === 'string') lost ||= !REFUSALS.has(answer)
        else if (answer.dial) applied = true
        else this.deps.noDial(machineId)
        if (rows.length === 0) log(`all · ${typeof answer === 'string' ? answer : answer.dial ? 'taken' : 'no dial'}`)
        const late: string[] = []
        rows.forEach(({ id, kind }, k) => {
          const outcome = rowOutcome(answer, id)
          log(`${kind} · ${outcome}`)
          held[k].asks -= 1
          if (outcome !== 'taken') return
          taken.add(id)
          // Closed here while this post was on its way: that host is closed at once, as a card's late taker is.
          if (held[k].gone) late.push(id)
          else held[k].takers.add(machineId)
        })
        if (late.length > 0) void this.close(machineId, late, this.logger('close', 'row'))
      })))
      .then(() => {
        rows.forEach(({ id }, k) => this.prune(id, held[k], this.rows))
        if (rows.length > 0) this.deps.rowsPosted(rows.map(({ kind }) => kind), taken.size > 0)
        return { untaken: rows.filter(({ id }) => !taken.has(id)).map(({ id }) => id), applied, lost }
      })
  }

  /** Those rows went here: one close to every host the list names now and every host that took one of them. This
   *  computer may have started again since it posted them, so the takes it heard are not all the hosts that hold them. It
   *  resolves once each host answered or failed. */
  rowsClosed(ids: readonly string[]): Promise<void> {
    const at = new Set(this.hosts().map(({ machineId }) => machineId))
    for (const id of ids) {
      const held = this.rows.get(id)
      if (!held) continue
      for (const machineId of held.takers) at.add(machineId)
      held.takers.clear()
      held.gone = true
      this.prune(id, held, this.rows)
    }
    const log = this.logger('close', 'row')
    return Promise.all([...at].map((machineId) => this.close(machineId, ids, log))).then(() => {})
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

  /** That row is open here and goes out now, to [asks] hosts: kept as the newest. */
  private rowPosting(id: string, asks: number): Held {
    const held = this.rows.get(id) ?? { takers: new Set<string>(), asks: 0, gone: false }
    held.gone = false
    held.asks += asks
    this.rows.delete(id)
    this.rows.set(id, held)
    return held
  }

  /** The oldest rows no post waits on go past ROWS_TOLD_MAX, with the hosts that took them. */
  private trimRows(): void {
    for (const [id, held] of this.rows) {
      if (this.rows.size <= ROWS_TOLD_MAX) return
      if (held.asks === 0) this.rows.delete(id)
    }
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
          if (held.gone) void this.close(machineId, [card.id], this.logger('close'))
          else held.takers.add(machineId)
        }
        this.prune(card.id, held)
        if (answer?.dial === false) this.deps.noDial(machineId)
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
    for (const machineId of at) void this.close(machineId, [id], log)
  }

  private close(machineId: string, ids: readonly string[], log: (kind: string) => void): Promise<unknown> {
    return this.deps.ask(machineId, 'notice_close', { machineId: this.deps.self(), ids: [...ids] }, NOTICE_POST_WAIT_MS)
      .catch((error: unknown) => log(failure(codeOrLength(error instanceof Error ? error.message : ''))))
  }

  /** A card or row no post waits on is forgotten once it is gone, or when no host holds it. */
  private prune(id: string, held: Held, from = this.cards): void {
    if (held.asks === 0 && (held.gone || held.takers.size === 0)) from.delete(id)
  }

  /** Each kind of failure logged once for one post, repost or close to the hosts: up to sixteen of them fail alike. */
  private logger(what: 'post' | 'close', of: 'notice' | 'row' = 'notice'): (kind: string) => void {
    const logged = new Set<string>()
    return (kind) => {
      if (logged.has(kind)) return
      logged.add(kind)
      this.deps.log(`[device] ${of} · ${what} · ${kind}`)
    }
  }
}

/** What one host's answer, or its failure's kind, says of row [id], in fixed words. */
function rowOutcome(answer: NoticePostAnswer | string, id: string): string {
  if (typeof answer === 'string') return answer
  if (answer.taken.includes(id)) return 'taken'
  if (answer.limited.includes(id)) return 'limited'
  return answer.dial ? 'missed' : 'no dial'
}

/** The wire kind of one of this computer's own rows; none for any other row (a card, another computer's). Each kind is
 *  added as its parity test passes (#5683). */
export function rowKindOf({ id, act }: NeedRow): RowKind | undefined {
  if (STOPPED_ROW_ID.test(id)) return 'stopped'
  if (QUOTA_ROW_ID.test(id)) return 'quota'
  if (QUESTION_ROW_ID.test(id) && act === 'm') return 'menu'
  if (WAIT_ROW_ID.test(id)) return 'wait'
  return DIALOG_ROW_ID.test(id) ? 'dialog' : undefined
}

export interface RowsOutDeps {
  /** The agent a row card names, as a card's post names it. */
  agent(row: NeedRow): NoticePostCard['agent']
  /** A row of [kind] the wire would refuse (an agent id that is no UUID, a line past its bound) is left out: told once
   *  while it stays out, so the others still go (Review Focus 2). */
  refused(kind: RowKind): void
}

/** One change of this computer's rows: [post] the rows new or changed, [close] the ids posted that went. [all]: [post] is
 *  every row here, and the hosts close the others. [seq] names it to `answered`. */
export interface RowsChange { seq: number; post: NoticeRowCard[]; close: string[]; all: boolean }

/** A row as last posted: its card but for its sound, the change that carried it, and the card a host last took, UNSURE once
 *  a host may hold another. A row whose card is not the one taken waits for its post's answer. */
interface Posted { key: string; seq: number; took: string | undefined }

/** What a host holds of a row whose post had no answer: no card's key, so the next change posts the row, and it is closed
 *  when it goes, which is harmless at a host that never had it. */
const UNSURE = ''

/** A row card but for its sound, which a change of the row alone never sets again. */
const keyOf = (card: NoticeRowCard): string => JSON.stringify({ ...card, sound: false })

/**
 * Which of this computer's own Needs you rows to post to the dial hosts, and which to close (#5683, Decision 5). Its
 * target is the newest forty the wire takes. A row sounds once for each time it became new since posting began, as a
 * dial attached here rings it (NeedsDial): what each was told is kept past its leaving, and a usage-limit menu in its
 * quota row's place was told as that row was. One posting's first change names every row, until a host with a dial
 * applied it, as this computer may have started again and a host holds rows it forgot (the leader's answer 3). A row no
 * host took is posted again with its sound (answer 4), and closed if it goes first when a host may hold it all the same.
 */
export class RowsOut {
  private since: number | undefined
  private seq = 0
  private allOwed = false
  /** The change of the last `all` post: only its answer pays what is owed. */
  private lastAll: number | undefined
  private readonly posted = new Map<string, Posted>()
  /** By row: the `newAt` it was posted with a sound for, oldest first. */
  private readonly told = new Map<string, number>()
  /** The rows the wire refused at the last look, each told once. */
  private refusedIds = new Set<string>()

  constructor(private readonly deps: RowsOutDeps) {}

  /** Posting starts at [since] (monotonic ms): a row new from then may sound. */
  begin(since: number): void {
    this.since = since
    this.allOwed = true
    this.lastAll = undefined
  }

  /** No dial host: what was posted is forgotten, as the next begin's `all` post closes every row it does not name. */
  end(): void {
    this.posted.clear()
  }

  /** At each change of this computer's rows ([rows], as Needs gives them): what to post and what to close. */
  changed(rows: readonly NeedRow[]): RowsChange {
    const seq = ++this.seq
    const all = this.allOwed
    const target = this.target(rows)
    const ids = new Set(target.map(({ card }) => card.id))
    const close = [...this.posted.keys()].filter((id) => !ids.has(id))
    for (const id of close) this.posted.delete(id)
    const post: NoticeRowCard[] = []
    for (const { row, card } of target) {
      const key = keyOf(card)
      const was = this.posted.get(card.id)
      if (!all && was?.key === key) continue
      const replaced = row.replaces === undefined ? undefined : this.told.get(row.replaces)
      if (replaced !== undefined && !this.told.has(card.id)) this.tell(card.id, replaced)
      const newAt = this.soundFor(row)
      if (newAt !== undefined) this.tell(card.id, newAt)
      post.push({ ...card, sound: newAt !== undefined })
      // Its last post still waits for an answer, which says nothing once this one carries the row: a host may hold that card.
      this.posted.set(card.id, { key, seq, took: was && was.key !== was.took ? UNSURE : was?.took })
    }
    if (all) this.lastAll = seq
    return { seq, post, close, all }
  }

  /** The answer to change [seq]'s post. A row of it no host took goes back to the card a host took before, or out of the
   *  posted set, and its sound is forgotten, so the next change posts it and it rings at its first dial. [lost]: a host may
   *  hold it all the same, so it stays in the set, to be posted again or closed. A row a later change carried is left as
   *  that one left it. */
  answered(seq: number, untaken: readonly string[], applied: boolean, lost = false): void {
    const missed = new Set(untaken)
    for (const [id, posted] of this.posted) {
      if (posted.seq !== seq) continue
      if (!missed.has(id)) {
        posted.took = posted.key
        continue
      }
      this.told.delete(id)
      if (lost) posted.took = UNSURE
      if (posted.took === undefined) this.posted.delete(id)
      else posted.key = posted.took
    }
    if (applied && seq === this.lastAll) this.allOwed = false
  }

  /** A host's sync: every row of the target, quiet, and those of [held] not among them. The host holds the target now, and
   *  each row was told there: a host syncs as a dial comes to it, which rings no row made before it, as a dial attached here
   *  rings none (NeedsDial.greeted). */
  synced(rows: readonly NeedRow[], held: readonly string[]): { rows: NoticeRowCard[]; gone: string[] } {
    const seq = ++this.seq
    const target = this.target(rows)
    for (const { row, card } of target) {
      const key = keyOf(card)
      this.posted.set(card.id, { key, seq, took: key })
      if (row.newAt !== undefined) this.tell(card.id, row.newAt)
    }
    const ids = new Set(target.map(({ card }) => card.id))
    return { rows: target.map(({ card }) => card), gone: held.filter((id) => !ids.has(id)) }
  }

  /** The rows to post, oldest first, each with its card, quiet: this computer's own that the wire takes, the newest
   *  forty by age. */
  private target(rows: readonly NeedRow[]): Array<{ row: NeedRow; card: NoticeRowCard }> {
    const refused = new Set<string>()
    const target: Array<{ row: NeedRow; card: NoticeRowCard }> = []
    for (const row of rows) {
      const kind = rowKindOf(row)
      if (kind === undefined) continue
      const card = parseRowCard({
        id: row.id, kind, line: row.text, where: row.where, act: row.act, opts: row.opts, pick: row.pick, replaces: row.replaces,
        sound: false, agent: this.deps.agent(row),
      })
      if (card) {
        target.push({ row, card })
        continue
      }
      refused.add(row.id)
      if (!this.refusedIds.has(row.id)) this.deps.refused(kind)
    }
    this.refusedIds = refused
    return target.sort((a, b) => a.row.at - b.row.at).slice(-NOTICE_CARDS_MAX)
  }

  /** The `newAt` [row] sounds for: new since posting began, and not posted with a sound for it before. */
  private soundFor({ id, newAt }: NeedRow): number | undefined {
    const sounds = newAt !== undefined && this.since !== undefined && newAt >= this.since && this.told.get(id) !== newAt
    return sounds ? newAt : undefined
  }

  private tell(id: string, newAt: number): void {
    this.told.delete(id)
    this.told.set(id, newAt)
    for (const old of this.told.keys()) {
      if (this.told.size <= ROWS_TOLD_MAX) break
      this.told.delete(old)
    }
  }
}
