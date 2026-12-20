// The card's home: the computer where `harness device notify` ran keeps the card, and offers it to the account's dial
// hosts on other computers (docs/plans/2026-12-17-notify-across-machines-design.md §4). It posts each card to them,
// answers a host's sync with the cards it holds, and closes a card at every host that may hold it. Its own Needs you rows
// go to the same hosts by RowsOut (#5683, docs/plans/2026-12-18-remote-needs-rows-design.md).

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
/** The rows remembered of a host past their leaving, those it was told and those it may hold: the oldest go first. */
export const ROWS_TOLD_MAX = 64

/** What a host is owed of this computer's rows goes again after this long, twice as long each time, at most the second. */
const ROWS_RETRY_MS = 1_000
const ROWS_RETRY_MAX_MS = 60_000

/** The way to the account's dial hosts, the cards' and the rows'. */
export interface DialHostsDeps {
  /** The account's dial hosts now (accountDialHosts), read fresh each time. */
  hosts(): readonly AccountMachine[]
  /** One request sealed for that machine; it rejects on the machine's error or at [timeoutMs]. */
  ask(machineId: string, type: 'notice_post' | 'notice_close', payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** [machineId] answered that it has no dial: its own word, whatever its row says. */
  noDial(machineId: string): void
  /** This computer's machine id. */
  self(): string
  now(): number
  setTimer(ms: number, run: () => void): { cancel(): void }
  log(line: string): void
}

export interface NoticePostsDeps extends DialHostsDeps {
  /** The cards open here (Notices.open), as a post carries them. */
  open(): NoticePostCard[]
  /** A host's sync: this computer's rows as its answer carries them, and those it holds that are gone here
   *  (RowsOut.synced). */
  syncRows(sync: NoticeSync): { rows: NoticeRowCard[]; gone: string[] }
}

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

/** A failed ask's kind for the log, of its [code] (lib/log.ts codeOrLength): the refusal it was, else `error`, as a sync's
 *  is (noticeSyncs.ts): never its words, which the other computer may have written. */
function failure(code: string): string {
  return REFUSALS.has(code) ? code : 'error'
}

export class NoticePosts {
  private readonly cards = new Map<string, Held>()
  private lastTake: number | undefined

  constructor(private readonly deps: NoticePostsDeps) {}

  /** Offers a new card to every dial host, and tells at its first take, at NOTICE_TAKE_MS, or once every host answered,
   *  whichever comes first. Never retried. */
  post(card: NoticePostCard): Promise<PostResult> {
    const hosts = hostsOf(this.deps)
    const log = logger(this.deps, 'notice · post')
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
    const log = logger(this.deps, 'notice · post')
    this.posting(card.id)
    for (const { machineId } of hostsOf(this.deps)) this.send(card, machineId, true, log)
  }

  /** No dial took the card in time, and it was never made here: a host that took it, or takes it now, is closed. */
  withdrawn(id: string): void {
    this.end(id, [])
  }

  /** The card closed here: one close to every host the list names now and every host that holds it. This computer may
   *  have started again since it posted, so the takes it heard are not all the hosts that hold it; a host that holds
   *  none answers so. */
  closed(id: string): void {
    this.end(id, hostsOf(this.deps).map(({ machineId }) => machineId))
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
    const rows = this.deps.syncRows(sync)
    return {
      post: { kind: 'post', machineId: this.deps.self(), restored: true, cards, rows: rows.rows },
      gone: sync.held.filter((id) => !openIds.has(id)),
      goneRows: rows.gone,
    }
  }

  /** When a host last took a card: a dial elsewhere answered then (the second look). */
  lastTakenAt(): number | undefined {
    return this.lastTake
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
        log(failure(codeOrLength((error as Error | null)?.message)))
        return null
      })
      .then((answer) => {
        held.asks -= 1
        if (answer?.taken.includes(card.id)) {
          this.lastTake = this.deps.now()
          if (held.gone) this.close(machineId, card.id, logger(this.deps, 'notice · close'))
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
    const log = logger(this.deps, 'notice · close')
    for (const machineId of at) this.close(machineId, id, log)
  }

  private close(machineId: string, id: string, log: (kind: string) => void): void {
    void this.deps.ask(machineId, 'notice_close', { machineId: this.deps.self(), ids: [id] }, NOTICE_POST_WAIT_MS)
      .catch((error: unknown) => log(failure(codeOrLength((error as Error | null)?.message))))
  }

  /** A card no post waits on is forgotten once it is gone, or when no host holds it. */
  private prune(id: string, held: Held): void {
    if (held.asks === 0 && (held.gone || held.takers.size === 0)) this.cards.delete(id)
  }
}

/** The dial hosts to post to: never this computer, sixteen at most. */
function hostsOf({ hosts, self }: DialHostsDeps): AccountMachine[] {
  return hosts().filter(({ machineId }) => machineId !== self()).slice(0, ACCOUNT_MACHINES_MAX)
}

/** Says each outcome of [what] once: up to sixteen hosts fail alike, and up to forty rows of one post. */
function logger({ log }: DialHostsDeps, what: string): (kind: string) => void {
  const logged = new Set<string>()
  return (kind) => {
    if (logged.has(kind)) return
    logged.add(kind)
    log(`[device] ${what} · ${kind}`)
  }
}

/** What one host's answer, or its failure's kind, says of row [id], in fixed words. */
function rowOutcome(answer: NoticePostAnswer | string, id: string): string {
  if (typeof answer === 'string') return answer
  if (answer.taken.includes(id)) return 'taken'
  if (answer.limited.includes(id)) return 'limited'
  return answer.dial ? 'missed' : 'no dial'
}

/** Forgets the oldest rows of [kept] past ROWS_TOLD_MAX, but those still [needed]. */
function forget(kept: Map<string, unknown>, needed: (id: string) => boolean): void {
  for (const id of kept.keys()) {
    if (kept.size <= ROWS_TOLD_MAX) return
    if (!needed(id)) kept.delete(id)
  }
}

/** The wire kind of one of this computer's own rows; none for any other row (a card, another computer's). */
export function rowKindOf({ id, act }: NeedRow): RowKind | undefined {
  if (STOPPED_ROW_ID.test(id)) return 'stopped'
  if (QUOTA_ROW_ID.test(id)) return 'quota'
  if (QUESTION_ROW_ID.test(id)) return act === 'm' ? 'menu' : 'question'
  if (WAIT_ROW_ID.test(id)) return 'wait'
  return DIALOG_ROW_ID.test(id) ? 'dialog' : undefined
}

export interface RowsOutDeps extends DialHostsDeps {
  /** The agent a row card names, as a card's post names it. */
  agent(row: NeedRow): NoticePostCard['agent']
  /** A row of [kind] the wire would refuse (an agent id that is no UUID, a line past its bound) is left out: told once
   *  while it stays out, so the others still go (Review Focus 2). */
  refused(kind: RowKind): void
  /** A row of [kind] is new, or its card changed, and goes to the hosts: once, however many and however often. */
  rowPosted(kind: RowKind): void
  /** A host took none of the rows in its first post since the rows changed, or since it came: its tries after tell none. */
  postFailed(): void
  /** The live list shows that host offline. */
  offline(machineId: string): boolean
}

/** A row as each host is to hold it: its card, quiet; that card in one word; and when it became new (NeedRow.newAt).
 *  [stood]: the menu with no quota row that it took the place of, as the same need. */
interface OutRow { card: NoticeRowCard; key: string; newAt?: number; stood?: string }

/** How a host answered a close or a post: `refused`, by a code or with no dial, as it would the next; `lost`, not at all for
 *  what is known. */
type Said = 'taken' | 'refused' | 'lost'

/** What this computer knows of its rows at one dial host. */
interface RowHost {
  /** When it came here (monotonic): a row new from then may ring there, as at a dial here (NeedsDial.greeted). */
  since: number
  /** It may hold what this computer does not know of (as it comes, or asked for a sync): the next post names every row, so
   *  it closes the others. */
  all: boolean
  /** By id, the card it took last, or '' for a row it may hold or not, as a post or a close of it was lost. Gone once it
   *  answered a close of it. */
  took: Map<string, string>
  /** By id, the `newAt` it was last sent, and whether it surely heard: one whose answer never came is sent with its sound
   *  again, which the host rings once. Kept past the row's leaving, oldest first. */
  told: Map<string, { newAt: number; heard: boolean }>
  /** A close or a post of it is on its way, and whether the rows changed since it went. */
  asking: boolean
  changed: boolean
  /** No post went to it since a row was new or changed, or since it came (`postFailed`). */
  news: boolean
  /** The link to it is down (`link`). */
  down: boolean
  /** What it is owed goes again after [wait], by [timer]. */
  wait: number
  timer?: { cancel(): void }
}

/**
 * This computer's own Needs you rows at the account's dial hosts (#5683, Decision 5). Each host is to hold the newest
 * forty the wire takes. It is asked one thing at a time, worked out from what it answered to the last: a close of the rows
 * gone, then a post of those it has not taken as they are. So no answer, late copy or crossing of two posts has to be told
 * apart. A row sounds once at each host for each time it became new since that host came, as a dial attached here rings it
 * (NeedsDial), and a usage-limit menu in its quota row's place was told as that row was.
 *
 * What a host is still owed then (a post or a close whose answer never came, a row past its limits) goes again by itself,
 * as one post, by one timer a host while its link is up, and once as a link that was down is back. A host that refused or
 * has no dial is asked again only with the next change, its link's return or its sync.
 */
export class RowsOut {
  private readonly hosts = new Map<string, RowHost>()
  /** The rows as they are, by id, oldest first. */
  private target: ReadonlyMap<string, OutRow> = new Map()
  /** The rows the wire refused at the last look, each told once. */
  private refusedIds = new Set<string>()
  /** Says each outcome once until the rows or the hosts change, whatever is tried again meanwhile. */
  private log: (kind: string) => void

  constructor(private readonly deps: RowsOutDeps) {
    this.log = logger(deps, 'row')
  }

  /** This computer's rows ([rows], as Needs gives them) or its dial hosts may have changed. A host that left is told a last
   *  time what went; resolves once each such host answered, undefined with none. */
  changed(rows: readonly NeedRow[]): Promise<unknown> | undefined {
    const was = this.target
    this.target = this.targetOf(rows)
    const news = [...this.target.values()].filter(({ card, key }) => was.get(card.id)?.key !== key)
    const moved = news.length > 0 || was.size !== this.target.size || [...this.target].some(([id, { newAt }]) => was.get(id)!.newAt !== newAt)
    const listed = new Set(hostsOf(this.deps).map(({ machineId }) => machineId))
    if (moved || [...listed].some((machineId) => !this.hosts.has(machineId))) this.log = logger(this.deps, 'row')
    if (listed.size > 0) for (const { card } of news) this.deps.rowPosted(card.kind)
    const left: Array<Promise<unknown>> = []
    for (const [machineId, host] of this.hosts) {
      if (listed.has(machineId)) continue
      this.hosts.delete(machineId)
      host.timer?.cancel()
      const { close } = this.owed(host)
      if (close.length > 0) left.push(this.close(machineId, host, close))
    }
    for (const machineId of listed) {
      const held = this.hosts.get(machineId)
      const host = held ?? {
        since: this.deps.now(), all: true, took: new Map(), told: new Map(), asking: false, changed: false, news: true, down: false,
        wait: ROWS_RETRY_MS,
      }
      this.hosts.set(machineId, host)
      host.news ||= news.length > 0
      if (!held || moved) void this.bring(machineId, host)
    }
    return left.length > 0 ? Promise.all(left) : undefined
  }

  /** A host's sync: every row, quiet, and those of [held], the rows it holds, that are gone. The host leaves them out when
   *  a post or a close landed there since it asked (RemoteNotices.synced), and its answer may be lost, so it is posted every
   *  row once more; not one on a CLI older than rows, which names none held. A host syncs as a dial comes to it, which rings
   *  no row made before it: one whose post was lost is told by it. */
  synced(machineId: string, rows: readonly NeedRow[], held: readonly string[] | undefined): { rows: NoticeRowCard[]; gone: string[] } {
    const host = this.hosts.get(machineId)
    if (held && host) {
      host.all = true
      if (!host.asking) for (const told of host.told.values()) told.heard = true
    }
    void this.changed(rows)
    if (held && host) void this.bring(machineId, host)
    return { rows: [...this.target.values()].map(({ card }) => card), gone: (held ?? []).filter((id) => !this.target.has(id)) }
  }

  /** The link to [machineId] went down, or that machine was heard again: no timer runs meanwhile, and what it is owed goes
   *  once as it is back. */
  link(machineId: string, up: boolean): void {
    const host = this.hosts.get(machineId)
    if (!host || host.down !== up) return
    host.down = !up
    if (up) void this.bring(machineId, host)
    else host.timer?.cancel()
  }

  /** Asks [host] for what it is owed, and again for what changed meanwhile; what it is owed after that waits for its
   *  timer. */
  private async bring(machineId: string, host: RowHost): Promise<void> {
    host.changed = true
    if (host.asking) return
    host.timer?.cancel()
    host.asking = true
    let said: Said = 'taken'
    while (host.changed && this.hosts.get(machineId) === host) {
      host.changed = false
      const { close, post } = this.owed(host)
      if (close.length > 0) {
        said = await this.close(machineId, host, close)
        // What is to be posted is looked at again, as it may have changed.
        host.changed ||= said === 'taken'
      } else if (post.length > 0 || host.all) said = await this.post(machineId, host, post)
      else said = 'taken'
    }
    host.asking = false
    if (this.hosts.get(machineId) !== host) return
    const { close, post } = this.owed(host)
    if (!host.all && close.length + post.length === 0) {
      host.wait = ROWS_RETRY_MS
      return
    }
    // The lane tells only of a machine it had a session with.
    if (said === 'lost' && this.deps.offline(machineId)) host.down = true
    if (said === 'refused' || host.down) return
    host.timer = this.deps.setTimer(host.wait, () => {
      host.wait = Math.min(host.wait * 2, ROWS_RETRY_MAX_MS)
      void this.bring(machineId, host)
    })
  }

  /** What [host] is to close and to be posted: each row it has not taken as it is, or has not heard. One new again under
   *  its id (a prompt asked again in the same words) is closed first where the host may hold it, also from before it came
   *  here, as a host rings no row twice until it was closed. */
  private owed(host: RowHost): { close: string[]; post: Array<OutRow & { sound: boolean }> } {
    const { all, took } = host
    const post = [...this.target.values()].map((row) => ({ ...row, sound: this.sounds(host, row) }))
      .filter(({ card, key, sound }) => all || sound || took.get(card.id) !== key)
    const again = post.filter((row) => row.sound && took.has(row.card.id) && this.last(host, row)?.newAt !== row.newAt)
    const gone = all ? [] : [...took.keys()].filter((id) => !this.target.has(id))
    return { close: [...gone, ...again.map(({ card }) => card.id)].slice(0, NOTICE_CARDS_MAX), post }
  }

  /** Whether [row] is to sound at [host]: new since the host came, and not heard there. A menu beside its quota row is
   *  quiet, as that row sounds for both. */
  private sounds(host: RowHost, row: OutRow): boolean {
    const { card: { replaces }, newAt } = row
    if (newAt === undefined || newAt < host.since || (replaces !== undefined && this.target.has(replaces))) return false
    const last = this.last(host, row)
    return last?.newAt !== newAt || !last.heard
  }

  /** What [host] was last told of [row]'s need: a menu past its quota row was told as that row was. */
  private last({ told }: RowHost, { card: { id, replaces }, stood }: OutRow): { newAt: number; heard: boolean } | undefined {
    const before = replaces ?? stood
    return told.get(id) ?? (before === undefined ? undefined : told.get(before))
  }

  /** One close of [ids] at [host]. */
  private close(machineId: string, host: RowHost, ids: string[]): Promise<Said> {
    this.closing(host, ids)
    return this.deps.ask(machineId, 'notice_close', { machineId: this.deps.self(), ids }, NOTICE_POST_WAIT_MS).then(() => {
      for (const id of ids) host.took.delete(id)
      return 'taken'
    }, (error: unknown) => {
      const kind = failure(codeOrLength((error as Error | null)?.message))
      this.log(`close · ${kind}`)
      if (REFUSALS.has(kind)) return 'refused'
      // It may have closed them all the same: one that comes back as it was is posted again.
      for (const id of ids) host.took.set(id, '')
      return 'lost'
    })
  }

  /** One post of [rows] to [host], every row when it is owed them all. */
  private async post(machineId: string, host: RowHost, rows: ReadonlyArray<OutRow & { sound: boolean }>): Promise<Said> {
    const { all, news } = host
    const named = new Set(rows.map(({ card }) => card.id))
    if (all) this.closing(host, [...host.told.keys()].filter((id) => !named.has(id)))
    // A sync that comes meanwhile may owe it every row again.
    host.all = false
    host.news = false
    const payload = {
      kind: 'post', machineId: this.deps.self(), restored: false, cards: [], rows: rows.map(({ card, sound }) => ({ ...card, sound })),
      ...(all && { all: true }),
    }
    const answer = await this.deps.ask(machineId, 'notice_post', payload, NOTICE_POST_WAIT_MS)
      .then((reply) => parseNoticePostAnswer(reply) ?? 'malformed', (error: unknown) => failure(codeOrLength((error as Error | null)?.message)))
    // It may have taken them, its answer lost.
    const lost = typeof answer === 'string' && !REFUSALS.has(answer)
    const { taken, limited, dial } = typeof answer === 'string' ? { taken: [] as string[], limited: [] as string[], dial: undefined } : answer
    if (rows.length === 0) this.log(`post · all · ${typeof answer === 'string' ? answer : dial ? 'taken' : 'no dial'}`)
    for (const { card: { id, kind }, key, newAt, sound } of rows) {
      this.log(`post · ${kind} · ${rowOutcome(answer, id)}`)
      // One it left out, of a kind its CLI does not know, it would leave out of the next too: nothing more is owed of it.
      if (taken.includes(id) || (dial && !limited.includes(id))) {
        host.took.set(id, key)
        this.tell(host, id, newAt, true)
        continue
      }
      // A post of every row closes none it names, taken or not.
      if (lost || (all && dial)) host.took.set(id, '')
      if (lost && sound) this.tell(host, id, newAt, false)
    }
    if (news && rows.length > 0 && taken.length === 0) this.deps.postFailed()
    if (all && dial) for (const id of host.took.keys()) if (!named.has(id)) host.took.delete(id)
    if (all && !dial) host.all = true
    // Owed every row, it closes what is forgotten here as it takes them.
    if (host.all) forget(host.took, (id) => this.target.has(id))
    const stood = new Set([...this.target.values()].map((row) => row.stood))
    forget(host.told, (id) => host.took.has(id) || stood.has(id))
    if (dial === false) this.deps.noDial(machineId)
    return dial ? 'taken' : lost ? 'lost' : 'refused'
  }

  /** [host] is asked to close those rows, and forgets with each whether it rang: one that comes back as it was (a wait the
   *  person cleared) sounds no more. A quota row never does, and its menu may still sound for it (RemoteNotices.forgetRung). */
  private closing({ told }: RowHost, ids: readonly string[]): void {
    for (const id of ids) {
      const last = told.get(id)
      if (last && !QUOTA_ROW_ID.test(id)) last.heard = true
    }
  }

  private tell({ told }: RowHost, id: string, newAt: number | undefined, heard: boolean): void {
    if (newAt === undefined) return
    told.delete(id)
    told.set(id, { newAt, heard })
  }

  /** The rows to post, oldest first, each with its card, quiet: this computer's own that the wire takes, the newest
   *  forty by age. */
  private targetOf(rows: readonly NeedRow[]): Map<string, OutRow> {
    const refused = new Set<string>()
    const target: Array<{ at: number; row: OutRow }> = []
    for (const row of rows) {
      const kind = rowKindOf(row)
      if (kind === undefined) continue
      // Where it took the place of a menu with no quota row, no wire names that: the host rang for the menu.
      const stood = row.replaces !== undefined && !QUOTA_ROW_ID.test(row.replaces) ? row.replaces : undefined
      const card = parseRowCard({
        id: row.id, kind, line: row.text, where: row.where, act: row.act, opts: row.opts, pick: row.pick, times: row.times,
        ...(stood ? {} : { replaces: row.replaces }),
        sound: false, agent: this.deps.agent(row),
      })
      if (card) {
        target.push({ at: row.at, row: { card, key: JSON.stringify(card), newAt: row.newAt, stood } })
        continue
      }
      refused.add(row.id)
      if (!this.refusedIds.has(row.id)) this.deps.refused(kind)
    }
    this.refusedIds = refused
    return new Map(target.sort((a, b) => a.at - b.at).slice(-NOTICE_CARDS_MAX).map(({ row }) => [row.card.id, row]))
  }
}
