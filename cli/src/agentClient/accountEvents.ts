/**
 * What happens to the accounts of the harnesses that `harness wait` and `harness watch` follow: a stop at a limit, a switch and how
 * it ended (docs/plans/2026-12-18-account-switch-design.md, "Agents check quota and switch"). How it is heard, how it is said, and
 * what it makes of a look that found the harness idle, asking or gone. Each machine's service tells it by labels alone
 * (accounts/events.ts), read by agentAccounts.ts; where there is none, both verbs are as they were without it.
 */
import type { AccountEvent, LabelledAgent, LabelledLimit } from '../accounts/events.js'
import type { SwitchBy, SwitchWhy } from '../accounts/types.js'
import { accountsAnswer, accountsAsked, isOnAnother, limitSaid, nextAccountOf, timed, type AccountsAnswer } from './agentAccounts.js'
import type { WatchEvent } from './commands.js'
import type { Daemon } from './daemon.js'
import type { NextStep } from './next.js'
import { until } from './switch.js'

/** An event as it was heard. `next`: of a limit, the account with room then. */
export interface Happened extends AccountEvent { next: string | null }
/** A harness as both verbs have it (commands.ts `Target`). */
export interface Followed { daemon: Pick<Daemon, 'request' | 'features'>; frame: { id: string; location?: string | null }; remote: boolean }

/** How a harness stands, asked afresh. `unread`: its machine could not read what it did last, so with no limit it may stand at one. */
export interface Fresh extends LabelledAgent { unread?: true }

/** Higher than every number there is: answered at once, with all that is kept (accounts/events.ts). */
const ALL = Number.MAX_SAFE_INTEGER
/** As many harnesses as one ask can name. */
const AGENTS_MAX = 128
/** The service holds an ask for 25 s, and the core waits 30 s for it. */
const HELD_MS = 30_000
/** The next ask comes no sooner after the last one began: at once after one that was held, and not at each look after one that was
 *  refused, not held, or not understood. */
const AGAIN_MS = 25_000
/** The same after one that had something to tell: the rest of it comes in the next seconds. */
const MORE_MS = 3_000
/** How long `fresh` waits for its machine to say how an agent stands, however often it asks, then for the events, and before that
 *  for the first ask, while that is on its way: `fresh` is what ends a wait or says what a watch saw. Past the service's own wait for
 *  a stop being worked (accounts/events.ts FRESH_MS, 1.5 s) and its answer. The 2 s the verbs give it beside today's was too little
 *  for a Windows core that runs every service in its process on a busy computer: a wait read no answer as no limit and said idle
 *  (#5964). */
const FRESH_ANSWER_MS = 10_000
/** How long after an answer that its machine had not read the agent `fresh` asks again. One whose read failed comes at once, so with
 *  no pause the asks would follow each other for 10 s. With this they are 10 at most, and a limit is heard of within a second. */
const UNREAD_MS = 1_000
/** What a machine calls an account that was taken off since, or that nobody could tell (accounts/events.ts). */
const UNKNOWN = 'Unknown account'

const isKnown = (label: string | null | undefined): label is string => !!label && label !== UNKNOWN

// ── heard ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Follows [agentIds] on one machine's line, a live set, by one ask at a time that its service holds until something happens: then
 * [heard] is called. It keeps no timer but `fresh`'s, and what it asked ends with the line. An ask that fails is no news: the verb
 * asks again at a look, from the last number it was given.
 */
export function followAccounts(daemon: Followed['daemon'], agentIds: ReadonlySet<string>, heard: () => void, now: () => number) {
  const standing = new Map<string, LabelledAgent>(), news = new Map<string, Happened[]>()
  /** Every event that was told, by what makes it itself: a machine that lost its file counts from the start again. */
  const told = new Set<string>()
  /** When each agent's last stop was. */
  const stops = new Map<string, number>()
  let cursor: number | null = null, asking: Promise<'answered' | 'unanswered' | 'down'> | null = null, againAt = -Infinity, isClosed = false

  const named = (): string[] => [...agentIds].slice(0, AGENTS_MAX)

  /** [ids]: those it was asked for. [since]: the last number as it was asked, null at the first: what is there by then is no news. */
  function take({ cursor: last, agents, events }: AccountsAnswer, ids: readonly string[], since: number | null): boolean {
    for (const id of ids) {
      const its = agents.get(id)
      if (its) standing.set(id, its)
      else standing.delete(id)
    }
    const isLost = since !== null && last < since
    let isNews = false
    for (const event of events) {
      const { agentId, kind, at, seq } = event, key = `${kind} ${at} ${agentId}`
      const isTold = told.has(key)
      told.add(key)
      if (kind === 'limit') stops.set(agentId, at)
      if (isTold || since === null || !isLost && seq <= since || !agentIds.has(agentId)) continue
      news.set(agentId, [...news.get(agentId) ?? [], { ...event, next: standing.get(agentId)?.limit?.next ?? null }])
      isNews = true
    }
    cursor = cursor === null || isLost ? last : Math.max(cursor, last)
    return isNews
  }

  /** `answered`: whatever it said. */
  async function ask(): Promise<'answered' | 'unanswered' | 'down'> {
    const at = now(), ids = named(), since = cursor
    const asked = await accountsAsked(daemon, { agents: ids, after: since ?? ALL }, since === null ? FRESH_ANSWER_MS : HELD_MS)
    const answer = typeof asked === 'string' ? null : asked, how = typeof asked === 'string' ? asked : 'answered'
    asking = null
    if (isClosed) return how
    const isNews = !!answer && take(answer, ids, since)
    againAt = answer && since === null ? at : at + (isNews ? MORE_MS : AGAIN_MS)
    if (isNews) heard()
    look()
    return how
  }

  /** [id] by itself, asked again while its machine has not read what it did last and so can't tell that it is at no limit (#6048).
   *  Once that was said, an answer without [id] doesn't take it back: its service has just started again. One that is down is asked
   *  again as well where [isWaited] (#6241). */
  async function askedAfresh(id: string, isWaited: boolean): Promise<AccountsAnswer | null | 'unanswered'> {
    const until = now() + FRESH_ANSWER_MS
    let isUnread = false
    for (let ms = FRESH_ANSWER_MS; ms > 0; ms = until - now()) {
      const asked = await accountsAsked(daemon, { agents: [id] }, ms)
      if (asked === 'unanswered') return asked
      if (asked === 'down') {
        if (!isWaited) return 'unanswered'
        isUnread = true
      } else {
        const its = asked?.agents.get(id)
        isUnread = !!asked?.unread || isUnread && !its
        if (!isUnread || its?.limit || its?.switching) return asked
      }
      await new Promise((done) => { setTimeout(done, Math.min(UNREAD_MS, until - now())) })
    }
    return 'unanswered'
  }

  /** Asks, unless an ask is on its way or it is too soon for another. */
  function look(): void {
    if (!asking && !isClosed && agentIds.size > 0 && now() >= againAt) asking = ask()
  }

  return {
    look,
    /** How it stood when it was last told. Null: not known. */
    now: (id: string): LabelledAgent | null => standing.get(id) ?? null,
    /** How it stands, asked afresh, with every event until then among its news. Null: nothing is known of it. `unanswered`: its
     *  machine gave no answer in time, or could not read the agent, so whether it stands at a limit isn't known either. One that is
     *  being switched is given with `unread` instead, as its switch is known. [isWaited]: its answer ends a wait, so a service that
     *  is down is given the time to come back. */
    async fresh(id: string, isWaited = true): Promise<Fresh | null | 'unanswered'> {
      if (cursor === null && asking) {
        const how = await asking
        // It had its time, and hasn't answered.
        if (how === 'unanswered') return how
        if (cursor === null && how === 'answered') return null
      }
      const asked = await askedAfresh(id, isWaited)
      if (asked === 'unanswered') { standing.delete(id); return asked }
      const answer = asked, its = answer?.agents.get(id)
      if (its) standing.set(id, its)
      else standing.delete(id)
      if (answer && answer.cursor !== cursor) {
        const since = cursor, all = await accountsAnswer(daemon, { agents: named(), after: ALL }, FRESH_ANSWER_MS)
        // It tells the events alone: a stop that is being worked as it answers isn't in it.
        if (all) take(all, [], since)
      }
      return its ? { ...its, ...(answer?.unread && !its.limit ? { unread: true } : {}) } : null
    },
    /** What happened to it since the last time it was asked here. */
    news(id: string): Happened[] {
      const its = news.get(id) ?? []
      news.delete(id)
      return its
    },
    stoppedAt: (id: string): number | null => stops.get(id) ?? null,
    close(): void { isClosed = true },
  }
}

/** A cloud harness is on no account here. This computer's Harness from before `restart-home` has no accounts; another machine's line
 *  doesn't say what it has, so that one is asked. */
const hasAccounts = ({ daemon, frame, remote }: Followed): boolean =>
  frame.location !== 'cloud' && (remote || daemon.features?.includes('restart-home') === true)

/** All the lines of one verb, each with an ask of its own. */
export function accountsFollowed(now: () => number, heard: () => void) {
  const lines = new Map<Followed['daemon'], { ids: Set<string>; its: ReturnType<typeof followAccounts> }>()
  return {
    /** At each round: follows [harnesses], those the verb is not done with. */
    look(harnesses: readonly Followed[]): void {
      for (const { ids } of lines.values()) ids.clear()
      for (const harness of harnesses) {
        if (!hasAccounts(harness)) continue
        const { daemon, frame } = harness
        let line = lines.get(daemon)
        if (!line) {
          const ids = new Set<string>()
          lines.set(daemon, line = { ids, its: followAccounts(daemon, ids, heard, now) })
        }
        line.ids.add(frame.id)
      }
      for (const { its } of lines.values()) its.look()
    },
    now: ({ daemon, frame }: Followed): LabelledAgent | null => lines.get(daemon)?.its.now(frame.id) ?? null,
    fresh: async ({ daemon, frame }: Followed, isWaited = true): Promise<Fresh | null | 'unanswered'> => await lines.get(daemon)?.its.fresh(frame.id, isWaited) ?? null,
    news: ({ daemon, frame }: Followed): Happened[] => lines.get(daemon)?.its.news(frame.id) ?? [],
    stoppedAt: ({ daemon, frame }: Followed): number | null => lines.get(daemon)?.its.stoppedAt(frame.id) ?? null,
    close(): void { for (const { its } of lines.values()) its.close() },
  }
}
export type Accounts = ReturnType<typeof accountsFollowed>

// ── said ───────────────────────────────────────────────────────────────────────────────────────────

const BY: Record<SwitchBy, string> = { tap: 'by a tap', agent: 'by an agent', auto: 'automatically' }

interface Switch { to: string | null; engine: string }
/** Why it didn't go over, as far as the switch's own answers say it (switch.ts). */
const WHY: Record<SwitchWhy, (its: Switch) => string> = {
  went_back: ({ to }) => `${to ?? 'the other account'} did not start`,
  no_room: ({ to }) => to ? `${to} is at its limit` : 'no account has room',
  signed_out: ({ to }) => `${to ?? 'the other account'} is signed out`,
  commands: () => 'background commands would stop',
  draft: () => 'it has unsent text',
  two_panes: () => 'it is open in another pane',
  busy: () => 'it was busy',
  asks: () => 'it waits on a choice in its terminal',
  waited: () => "its turn didn't end in 30 minutes",
  disk: () => 'not enough disk space',
  other_copy: ({ to }) => `${to ?? 'the other account'} already has another copy of this conversation`,
  lab_refused: ({ to, engine }) => `${engine} can't continue this conversation on ${to ?? 'the other account'}`,
  unsure: () => 'it is not known how it ended, check the agent',
  stopped: () => 'it stopped on the way',
  history_apart: ({ to }) => `${to ?? 'the other account'} keeps its history on another disk`,
  not_ready: () => "it couldn't be switched just now",
  home_unknown: () => "Harness can't tell which account it is on",
  paused: ({ to }) => `${to ?? 'the other account'} is paused`,
  login_expired: ({ to }) => `${to ?? 'the other account'} has to be signed in to again`,
}
/** After these it isn't where it was, or nobody can tell. */
const LEFT: ReadonlySet<SwitchWhy | undefined> = new Set(['lab_refused', 'unsure', 'stopped', 'login_expired'])

/** The account as far as a person with one account alone has one: that is always System default, with no other to go to. */
const placeOf = (account: string | null | undefined, next: string | null): string | undefined =>
  isKnown(account) && (isOnAnother({ account }) || isKnown(next)) ? account : undefined

/** `watch`'s words. A limit is said as of [now]: of one that is told late, when it happened. */
export function eventSaid({ kind, at, account, limit, from, to, by, why, next }: Happened, engine: string, now = at): string {
  if (kind === 'limit') return `limit: ${limitSaid(limit!, now, placeOf(account, next))}`
  const left = isKnown(from) ? from : null, went = isKnown(to) ? to : null
  const parts = kind === 'switched'
    ? [left && went ? `${left} to ${went}` : went ? `to ${went}` : left && `from ${left}`, BY[by!], why === 'unsure' && 'check that it went on']
    : [why && WHY[why]({ to: went, engine }), !LEFT.has(why) && left && `still on ${left}`]
  return `${kind.replace('_', ' ')}: ${parts.filter(Boolean).join(', ') || 'it is not known why'}`
}

/** The same for a program: what isn't known is left out. */
export function eventFields({ kind, account, limit, from, to, by, why, next }: Happened): Record<string, unknown> {
  const its = (name: string, label: string | undefined) => isKnown(label) ? { [name]: label } : {}
  return kind === 'limit' ? { ...its('account', account), limit: { ...timed(limit!), next } } : { ...its('from', from), ...its('to', to), by, ...(why ? { why } : {}) }
}

/** What happened to a harness while `wait` waited for it, and how a switch just before that ended: for a program, and as lines under
 *  the harness's own. */
export function waitedSaid(its: LabelledAgent | null, news: readonly Happened[], engine: string):
  { fields: { accountEvents?: Record<string, unknown>[]; lastSwitch?: Record<string, unknown> }; lines: string[] } {
  const shown = (event: Happened) => ({ event: event.kind, at: new Date(event.at).toISOString(), ...eventFields(event) })
  const end = its?.lastSwitch, last = end && !news.some(({ kind, at }) => kind === end.kind && at === end.at) ? { ...end, next: null } : null
  return {
    fields: { ...(its || news.length ? { accountEvents: news.map(shown) } : {}), ...(last ? { lastSwitch: shown(last) } : {}) },
    lines: [...last ? [last] : [], ...news].map((event) => `  ${clockOf(event.at)} ${eventSaid(event, engine)}`),
  }
}
/** As every line of `watch` begins. */
export const clockOf = (at: number): string => `${new Date(at).toISOString().slice(11, 19)}Z`

// ── what a look means ──────────────────────────────────────────────────────────────────────────────

/** A harness that stopped at a limit: what `wait` says of it, and what to do. */
export interface LimitEnd { said: string; next: NextStep[] }

const hasReset = ({ resetsAt }: LabelledLimit, now: number): boolean => resetsAt !== null && resetsAt <= now

/** [found]: where a switch of it would go as its machine finds it now, asked only where the last readings had none; null where
 *  its machine didn't say. [go]: the step that has its work go on there. [askNext]: the command that asks its machine again. */
export function limitEnd({ account, limit }: Required<Pick<LabelledAgent, 'limit'>> & LabelledAgent, engine: string, now: number,
  found: Awaited<ReturnType<typeof nextAccountOf>>, go: (label: string) => NextStep, askNext: string): LimitEnd {
  const isOver = hasReset(limit, now), to = [limit.next, found?.to].find(isKnown), first = found?.firstReset ?? null
  return {
    said: `${isOver ? '' : 'at '}its ${limitSaid(limit, now, placeOf(account, limit.next))}`,
    next: to ? [go(to)]
      // A machine that took too long, or answered with nothing, said nothing of its other accounts: on a busy one they have room (#5964).
      : !isOver && limit.window !== 'other' && found === null ? [{ tell: `its machine did not say which account is next; read it: ${askNext}` }]
      : [{ tell: `tell the person: ${
      isOver ? 'a message has it go on'
      : limit.window === 'other' ? 'no switch helps with this limit'
      // As --next says it: not every account is at its limit.
      : `${found?.paused ? `the other ${engine} accounts are paused` : `every ${engine} account is at its limit`}${first === null ? '' : `, first reset ${until(first, now)}`}`}` }],
  }
}

/** Those that no reading has room for, and that a switch could help. */
export const asksForNext = ({ window, next, resetsAt }: LabelledLimit & { next: string | null }, now: number): boolean =>
  !isKnown(next) && window !== 'other' && !hasReset({ window, resetsAt }, now)

/** How a harness looks whose turn is over, and, where it stands at a limit, what else it can look like then: its limit's menu is a
 *  question too. */
const RESTS: ReadonlySet<string> = new Set(['idle', 'limit', 'done', 'background'])
const AT_LIMIT: ReadonlySet<string> = new Set(['needs-input', 'needs_person', 'working'])
/** Whether what a look found is nothing to say yet, as a switch is on its way. One that moves stops the harness and starts it again,
 *  so nothing it looks like counts. One that waits has done neither yet, so what isn't its rest or its limit is said. Its turn in the
 *  queue always comes; the end of the harness's turn may never be heard of, so one that waits for that and has been at rest for
 *  [restedMs] is what it looks like. */
const isHeldBack = (its: LabelledAgent | null, looked: string, restedMs: number): boolean => !!its?.switching
  && (!its.switching.waits || (its.switching.waits === 'queue' || restedMs < REST_MS) && (RESTS.has(looked) || !!its.limit && AT_LIMIT.has(looked)))
/** Long enough for the machine to hear of the turn's end, from where on the switch stands in the queue. */
const REST_MS = 2 * 60_000

/** How long a harness has been at rest while its switch waits for its turn to end. */
export function restOf(now: () => number) {
  let since: number | null = null
  return {
    /** It is looked at, and stands as [its]. */
    for(its: LabelledAgent | null): number {
      since = its?.switching?.waits === 'turn' ? since ?? now() : null
      return since === null ? 0 : now() - since
    },
    /** It works. */
    over(): void { since = null },
  }
}

/** How a look that would end a wait is meant: one that is held back for a switch ends none, and a harness that stopped at a limit
 *  has not finished. [looked] `limit`: it ends by that alone. [restedMs]: as `restOf` has it. */
export function waitEnds<T extends string>(looked: T | 'limit', its: LabelledAgent | null, restedMs = 0): T | 'limit' | null {
  if (isHeldBack(its, looked, restedMs)) return null
  if (its?.limit && (looked === 'idle' || looked === 'needs-input' || looked === 'limit')) return 'limit'
  return looked === 'limit' ? null : looked
}

/** How a harness that stands at a limit can look; `limit`: idle, and at one when that was last told. */
const STANDS: ReadonlySet<WatchEvent | 'limit'> = new Set(['limit', 'needs_person', 'done', 'idle', 'background'])

/** One harness's account in `watch`: [say] is told each limit and each switch once, before what the harness is after it. */
export function watchedAccount(accounts: Accounts, harness: Followed, say: (event: Happened, now?: number) => void, now: () => number) {
  /** Its limit was said, by its event or, where that was not there yet, as it stood. */
  let said: 'event' | 'standing' | null = null
  let isNeeded = false, isHeld = false
  const rest = restOf(now)
  /** Says what it has heard. True: one was a limit, so what the harness is is to be said again. */
  function tell(): boolean {
    let isLimit = false
    for (const event of accounts.news(harness)) {
      if (event.kind === 'limit') {
        const isTwice = said === 'standing'
        said = 'event'
        if (isTwice) continue
        isNeeded = false
        isLimit = true
      }
      say(event)
    }
    return isLimit
  }
  return {
    /** At each look that found [event]. True: what the harness is is to be said again. */
    looked(event: WatchEvent | 'limit' | null): boolean {
      if (event === 'working') rest.over()
      return tell()
    },
    /** What [event], which a look found and which is news, is said as. Null: not now, as it is on its way to another account, or
     *  looked at as if it stood at a limit that it has left. `said`: it was. */
    async saidAs(event: WatchEvent | 'limit'): Promise<WatchEvent | 'said' | null> {
      // A watch says what it saw as it was, with no answer as with nothing known: its next look asks again.
      const fresh = await accounts.fresh(harness, false), its = fresh === 'unanswered' ? null : fresh
      tell()
      const isThere = STANDS.has(event), restedMs = isHeldBack(its, event, 0) ? rest.for(its) : 0
      if (its?.limit && !said && (isThere || its.switching)) {
        const at = accounts.stoppedAt(harness)
        said = at === null ? 'standing' : 'event'
        const { account, limit: { next, ...limit } } = its
        say({ seq: 0, agentId: its.id, at: at ?? now(), kind: 'limit', account: account ?? UNKNOWN, limit, next }, now())
      }
      // In a long turn before its switch it works on, and says so.
      if (isHeldBack(its, event, restedMs) && (event !== 'working' || isHeld || its?.limit)) {
        isHeld = true
        return null
      }
      isHeld = false
      if (event === 'working' || its && !its.limit) {
        said = null
        isNeeded = false
      }
      if (!its?.limit || !isThere) return event === 'limit' ? null : event
      if (isNeeded) return 'said'
      isNeeded = true
      return 'needs_person'
    },
  }
}
