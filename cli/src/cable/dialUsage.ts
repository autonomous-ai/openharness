// What the devices count of the dial (docs/plans/2026-11-23-dial-usage-counts-design.md): the devices' hooks say what
// happened, and this writes fixed names to the sink. An agent id lives only in the bounded maps and sets here, never in
// a name: the sink's file is read and sent by the gateway.

import {
  ACCOUNT_VOICE_LANGS, DIAL_FIRST_AGENT_BUCKETS, DIAL_NOTICE_OPEN_BUCKETS, DIAL_USAGE_AGENTS_MAX, DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS,
  DIAL_VOICE_OUTCOMES, DIAL_WAIT_BUCKETS, DIAL_WAITING_CLARIFIED, DIAL_WAITING_HEARD, DIAL_WAITING_TIMES,
  type AccountDialCount, type DialCodexPluginState, type DialCodexVersion, type DialFileMetric, type DialNeedsDialogKind,
  type DialNeedsQuestionKind, type DialNeedsRowKind, type DialNoNudge, type DialOpenEnd, type DialOtherApp,
  type DialRecognition, type DialRemoteRowKind, type DialSkillEngine, type DialStoppedWhere, type DialUsageEngine,
  type DialUsageHost, type DialUsageSink, type DialValueCount, type DialVoiceEnd, type DialVoiceFailure,
  type DialWaitCleared, type DialWaitingAgent, type DialWaitingTime,
} from '../lib/dialUsageContract.js'
import type { NoticeKind, NoticeResult } from '../lib/dialNotice.js'
import type { AccountCounts } from './accountUsage.js'
import { UNKNOWN_APP } from './hosts/hostDetect.js'
import type { WordsFate } from './paneDelivery.js'
import { NOTICES_PENDING_MAX, type NoticeCaller, type NoticeEnd } from './notices.js'

/** An agent as the dial sees it, by raw ids; held: every pane of it is held; otherApp: what is behind the Other page, for
 *  one on it. */
export interface DialAgent { engine: string; host: string; page: string; held: boolean; otherApp?: DialOtherApp }
/** An agent the daemon knows from its hooks; listed: the dial's list has it. */
export interface HookedAgent extends DialAgent { listed: boolean }

/** A voice's end, as the cable session tells it. [card]: its words answered that agent's card (Diego, 2026-11-30), whose
 *  own wait its send ended already, on the dial (answeredOnDial). [seconds], [lang]: how long the recording was, and the
 *  language its dial is set to, where it said one. [late]: Codex's queue took them, whose turn can start a while after. */
export type VoiceEnd = DialVoiceEnd & { card?: true; seconds?: number; lang?: string; late?: true }

export interface DialUsageDeps {
  sink: DialUsageSink
  /** The same day by dial and account (accountUsage.ts), beside the sink's totals. */
  account: AccountCounts
  /** A guest's agent: nothing of it is counted by account. */
  guest(agentId: string): boolean
  now(): number // wall-clock ms
  after(ms: number, run: () => void): () => void
  describe(agentId: string): DialAgent | undefined
  /** Runs [run] once where the agent is is known: at once when no lookup of it runs. */
  whenPlaced(agentId: string, run: () => void): void
  /** Whether the agent is at work or waits on the person now: words sent to it then wait for its turn's end. */
  working(agentId: string): boolean
  /** Whether the agent's own app is known and another app is known to be in front: read at a ring and at a turn end the
   *  dial announced. Anything unknown is not away. */
  away(agentId: string): boolean
  /** Fixed lines only, never an id. */
  log(line: string): void
  /** The engines whose skill Harness's file is in now (devices/dialSkill.ts installedSkills). */
  skills(): readonly DialSkillEngine[]
}

export interface DialUsage {
  attached(on: boolean): void
  /** A dial attached is said again to be connected today: its attach can come before the sign-in is read, and count
   *  nothing. */
  connectedToday(): void
  agentsPresent(present: boolean): void
  shown(agentId: string | null): void
  used(): void
  voiceEnded(end: VoiceEnd): void
  /** Words are handed to the core for that Harness agent, a voice's or not, told as they go: what it answers takes what the
   *  core says became of them. A voice told `sent` after takes the first handed over as its send began, and ends as the core
   *  says, not by a clock (#6372); one the window delivered was handed over there, and has its 10 s. */
  wordsGiven(agentId: string): (fate: WordsFate) => void
  opened(agentId: string, end: DialOpenEnd): void
  /** A tap on a card of an agent no list holds: nothing could open it, so it is no failed open, and of no app (#6459). */
  openUnlisted(): void
  /** [byPerson]: its hook says the person, or the dial's words, started it; a turn whose source can't be told is not. */
  turnStarted(agentId: string, byPerson?: boolean): void
  /** A turn began in an agent of this computer, whoever began it, with a dial attached or none. */
  turned(agentId: string): void
  /** A finished or failed turn's card came: only an end whose card came since the agent's last turn start is announced. */
  turnEnded(agentId: string): void
  /** A finished turn the dial rang or listed, or a failed one. */
  turnAnnounced(agentId: string): void
  turnAborted(agentId: string): void
  hooked(agentId: string, agent: HookedAgent): void
  /** [notice]: the wait is a notice's, which words queued behind its agent's turn answer too. [quiet]: a notice's card
   *  the limits made quiet, or a queued question's next in place (#5520), shown and never rung, so its answer is no ring
   *  answered. [rings]: false for a question told again as a dial comes, which rings none. */
  waitOpened(key: string, agentId: string, notice?: boolean, quiet?: boolean, rings?: boolean): void
  /** That open wait is another agent's from now: a card found under another agent's id, as its agent left and its session
   *  came back, is answered by a tap on that agent, or by words to it. */
  waitMoved(key: string, agentId: string): void
  answeredOnDial(key: string): void
  tapped(agentId: string): void
  /** A dial's button did what it says. Reply is told by its words (voiceEnded). */
  pressed(button: 'clarify' | 'dismiss' | 'allow' | 'deny', agentId?: string): void
  waitEnded(key: string, end: 'answered' | 'gone'): void
  /** Each notice the devices answer (cable/notices.ts `count`): `agent` is a notice naming no engine, counted `other`.
   *  One answered `not needed` is no use: the log's tally has it alone, as the backend's list of answers does not. */
  noticed(engine: 'claude' | 'codex' | 'agent', result: NoticeResult, kind: NoticeKind): void
  /** The devices reminded an agent of its open cards at a stop (cable/noticeReminder.ts); then each card it closed in the
   *  turn after, once a card, and each new card it rang there. No state, no dial needed. */
  noticeReminded(): void
  noticeReminderClosed(): void
  noticeReminderRang(): void
  /** [open]: the agent's open waiting and plain cards, told at each new card. The agent counts once a UTC day in each
   *  bucket of DIAL_NOTICE_OPEN_BUCKETS it reaches, at the card that reaches it: no timer waits for the day's end. */
  noticeOpen(agentId: string, open: number): void
  /** A waiting card was shown, and what one became (waitingOutcome). Neither asks for a dial attached: its agent may close
   *  it after an unplug. */
  waitingShown(agent: DialWaitingAgent): void
  waitingEnded(agent: DialWaitingAgent, outcome: WaitingOutcome): void
  /** A dial's ✕ cleared a Needs you row of that kind: counted once a row, by the press that cleared it. No state, no dial
   *  needed. */
  needsIgnored(kind: DialNeedsRowKind): void
  /** A Needs you row for a dialog of that kind rang a dial (#5479): counted once a row, by the ring. No state, no dial
   *  needed. */
  needsDialog(kind: DialNeedsDialogKind): void
  /** On the dial host, a linked computer's row of that kind was shown, rang or closed (#5683): counted by kind alone. No
   *  state, no dial needed. */
  remoteRow(kind: DialRemoteRowKind, what: 'shown' | 'rang' | 'closed'): void
  /** On the agent's computer, a row of that kind that is new or changed goes to the dial hosts (#5683): once, however many
   *  and however often. */
  rowPosted(kind: DialRemoteRowKind): void
  /** On the agent's computer, a dial host took none of its rows in the first post after a change (#5683): its tries after
   *  count none. */
  rowPostFailed(): void
  /** The devices' 3 s check ended an outside agent's wait, by its approved command's process or its transcript: counted
   *  once a wait, at its end. No state, no dial needed. */
  waitCleared(by: DialWaitCleared): void
  /** An engine of that agent stopped mid-turn with no end, in a pane or outside one: counted once a stop row made. No
   *  state, no dial needed. */
  stopped(engine: DialSkillEngine, where: DialStoppedWhere): void
  /** A Needs you row for a question of that kind rang a dial (#5520): counted once a row, by the ring. No state, no dial
   *  needed. */
  needsQuestion(kind: DialNeedsQuestionKind): void
  /** A stop of that engine's agent the devices were told of, whatever they answered. [rang]: its agent ran `harness device
   *  notify` in this turn, read before the answer; it counts for an ask alone. */
  stopHeard(engine: DialSkillEngine, ask: boolean, rang: boolean): void
  /** An ask of that engine's agent the devices answered no, by the first reason that held. No state, no dial needed. */
  stopNotNudged(engine: DialSkillEngine, why: DialNoNudge): void
  /** The devices said yes to a stop of that engine's agent: it is asked to ring or end (Part 5's second look). */
  nudgeYes(engine: DialSkillEngine): void
  /** A notice of that agent rang in the continuation a yes started, at most once a yes. */
  nudgeRang(engine: DialSkillEngine): void
  /** A state a setup pass left a served Codex home's plugin in (docs/plans/2026-12-07-codex-plugin-daemon-design.md): its
   *  day flag. No state, no dial needed. */
  codexPluginState(state: DialCodexPluginState): void
  /** Codex's version as a setup pass last read it (docs/plans/2026-12-07-codex-0174-hook-trust-design.md): its day flag.
   *  No dial needed. */
  codexVersion(version: DialCodexVersion): void
  /** A dial setup pass ended: the skill is looked for now, and at each UTC midnight from the first; nothing after stop(). */
  setupPassed(): void
  stop(): void
}

type FirstAgentBucket = typeof DIAL_FIRST_AGENT_BUCKETS[number]
type VoiceOutcome = typeof DIAL_VOICE_OUTCOMES[number]
/** What a waiting card became (docs/plans/2026-12-01-waiting-answered-counts-design.md, "Outcomes"; `clarified`, D3 of
 *  docs/plans/2026-12-02-notice-long-design.md). */
export type WaitingOutcome = `answered_${DialWaitingTime}` | 'unprompted' | 'maybe' | 'none' | 'unknown' | 'clarified'

const DAY_MS = 86_400_000
// The spec's measures: delivered is a turn within 10 s, where the core does not say what became of the words (wordsGiven), the
// wrong-agent proxies are 30 s and 10 s.
const DELIVERED_MS = 10_000
// Words Codex's queue took: a Codex that did not write them looks every 10 s (codex-rs ext/queue service.rs), and its
// turn's start is told by a hook, of up to 5 s, after a new session's own of as long.
const LATE_MS = 20_000
const waitOf = (late: true | undefined) => late ? LATE_MS : DELIVERED_MS
const REDIRECT_MS = 30_000
const INTERRUPT_MS = 10_000
const FIRST_AGENT_NONE_MS = 3_600_000
// The hour is an edge too, not only a timer: a sleep stops the timer but not the clock.
const FIRST_AGENT_EDGES = [60_000, 180_000, 600_000, FIRST_AGENT_NONE_MS]
/** A recording's length: under 5 s, 5 to 20 s, longer. */
const voiceLength = (seconds: number) => seconds < 5 ? 'short' as const : seconds <= 20 ? 'middle' as const : 'long' as const
const voiceLang = (lang: string | undefined): typeof ACCOUNT_VOICE_LANGS[number] =>
  lang === undefined ? 'unknown' : ACCOUNT_VOICE_LANGS.find(known => known === lang) ?? 'other'
const WAIT_EDGES = [30_000, 120_000, 600_000]
const WAITING_EDGES = [...WAIT_EDGES, 3_600_000]
// The value counts' windows: a ring answered within 2 or 10 min, a prompt within 10 min of an announced turn end.
const VALUE_SHORT_MS = 120_000
const VALUE_MS = 600_000
const VOICES_WAITING_MAX = 16
const DELIVERED_TURNS_MAX = 16
const GIVEN_MAX = 32
// A voice's own words are handed over as its send begins, and its end told within the send's bound (PANE_WAIT_MS, 65 s).
const GIVEN_AT_ONCE_MS = 1_000
const GIVEN_KEPT_MS = 70_000
const UNWAITED_TURNS_MAX = 16
const ANNOUNCED_MAX = 16
// Every open waiting and plain card is a wait of its own, up to the desk's forty, which can stay open for hours: the
// prompts and pane questions beside them keep the 64 they had. As many can end at once (`--done all`), so as many are held.
const WAITS_MAX = NOTICES_PENDING_MAX + 64
// Far above the agents one person runs in a day; past it a day's later agents go uncounted, never twice.
const HOOKED_MAX = 256
const OPEN_AGENTS_MAX = 256
// The fewest open cards of each bucket of DIAL_NOTICE_OPEN_BUCKETS, in its order.
const OPEN_EDGES = [1, 2, 4]

export function dialEngine(engine: string): DialUsageEngine {
  return (DIAL_USAGE_ENGINES as readonly string[]).includes(engine) ? engine as DialUsageEngine : 'other'
}

/** The dial's host id as a name: the unknown app is `other`, `terminal-app` is `terminal_app`, any other id `other`. */
export function dialHost(id: string): DialUsageHost {
  if (id === UNKNOWN_APP) return 'other'
  const host = id.replaceAll('-', '_')
  return (DIAL_USAGE_HOSTS as readonly string[]).includes(host) ? host as DialUsageHost : 'other'
}

/** The kind of agent a card is, from what a caller and a card both hold, so a card's shown and its end agree: by the engine
 *  its caller named, else by its first key's (`<engine>:<session>`). */
export function waitingAgent({ host, keys, who }: Pick<NoticeCaller, 'host' | 'keys' | 'who'>): DialWaitingAgent {
  const engine = who ? who.engine : keys[0]?.split(':')[0]
  if (engine !== 'claude' && engine !== 'codex') return 'other'
  return host === 'harness' ? `${engine}_pane` : engine
}

/** What a waiting card became, [ms] after it was shown. Where the devices hear the person's prompt, an agent's close with
 *  none is no answer, and a card gone with none was answered by nobody; a tap is the person's, who may have answered (the
 *  dial's plain words close no waiting card: they mark it prompted, 2026-12-07). In a Harness pane, or with no engine
 *  named, the close is the agent's word alone, and any other end cannot be told. A Voice on the card that reached its agent
 *  is its answer, whatever was heard. Clarify asks its agent the question again, which is no answer, whoever prompted it:
 *  of the kinds it can end, a name of its own. */
export function waitingOutcome(agent: DialWaitingAgent, end: NoticeEnd, prompted: boolean, ms: number): WaitingOutcome {
  if (end === 'clarified' && (DIAL_WAITING_CLARIFIED as readonly string[]).includes(agent)) return 'clarified'
  const heard = (DIAL_WAITING_HEARD as readonly string[]).includes(agent)
  if (end === 'replied' || (end === 'done' && (prompted || !heard))) return `answered_${bucket(ms, WAITING_EDGES, DIAL_WAITING_TIMES)}`
  if (end === 'done') return 'unprompted'
  if (!heard) return 'unknown'
  return prompted || end === 'tapped' ? 'maybe' : 'none'
}

/** A clock set back gives a time below 0, which lands under the first edge. */
function bucket<B extends string>(ms: number, edges: readonly number[], buckets: readonly B[]): B {
  const i = edges.findIndex(edge => ms < edge)
  return buckets[i < 0 ? edges.length : i]
}

const utcDay = (ms: number) => Math.floor(ms / DAY_MS)

export function createDialUsage(deps: DialUsageDeps): DialUsage {
  const { sink, account, now, after } = deps
  /** The dial whose input is handled now, where what it did is counted by account. */
  const dialFor = (agentId: string | undefined) => agentId !== undefined && deps.guest(agentId) ? undefined : account.dial()
  const add = (metric: DialFileMetric) => sink.add(metric)
  const hostOf = (agentId: string | undefined) => {
    const agent = agentId === undefined ? undefined : deps.describe(agentId)
    return agent && dialHost(agent.host)
  }

  let attaches = 0
  let stopMidnight: (() => void) | undefined
  let present = false

  // A UTC day's agents, so each counts once a day; cleared at the day's turn. shownToday holds only agents that
  // counted under a name below its cap, so at most DIAL_USAGE_AGENTS_MAX for each engine and host name.
  let day = utcDay(now())
  const shownToday = new Set<string>()
  const agentCounts = new Map<DialFileMetric, number>()
  const hookedToday = new Set<string>()
  // agent → how many open buckets it counted in today, the lowest first.
  const openToday = new Map<string, number>()
  const today = () => {
    const current = utcDay(now())
    if (current === day) return
    day = current
    shownToday.clear()
    agentCounts.clear()
    hookedToday.clear()
    openToday.clear()
  }

  // The funnel's base beside every connected day: only a CLI that counts active sets it, so its rows share one base.
  // Every path that says a dial is connected comes through here (the attach, the midnight, the sign-in read, a use, a
  // notice shown), so the first plug-in ever is the first of them, with or without an agent (the funnel's new dial).
  const connected = (): boolean => {
    const dayFirst = add('dial_connected_installation_days')
    add('dial_funnel_connected_installation_days')
    if (sink.firstEver('attached')) add('dial_first_attach_installations')
    account.connected()
    return dayFirst
  }

  const midnight = () => {
    stopMidnight = after(DAY_MS - now() % DAY_MS, () => {
      connected()
      midnight()
    })
  }

  // A setup pass can settle after the devices stopped (a `claude` run it waited on was still going): it arms nothing.
  let stopped = false
  let stopSkillMidnight: (() => void) | undefined
  const skillChecked = () => {
    for (const engine of deps.skills()) add(`dial_skill_${engine}_installation_days`)
  }
  // Apart from the connected midnight: the skill is there with or without a dial plugged in.
  const skillMidnight = () => {
    stopSkillMidnight = after(DAY_MS - now() % DAY_MS, () => {
      skillChecked()
      skillMidnight()
    })
  }

  // Time to the first agent on the dial, from the attach or from the first agent running, whichever comes last.
  interface Measure { first: boolean; day: boolean; start?: number; stopHour?: () => void }
  let measure: Measure | undefined
  const startClock = (m: Measure) => {
    m.start = now()
    m.stopHour = after(FIRST_AGENT_NONE_MS, () => endMeasure('none_1h'))
  }
  const endMeasure = (b: FirstAgentBucket) => {
    if (!measure) return
    measure.stopHour?.()
    // The first connection is spent as its measure ends, not at the attach: one a restart cut short is taken again.
    if (measure.first && sink.firstEver('connected')) add(`dial_first_agent_first_${b}_installations`)
    if (measure.day) add(`dial_first_agent_day_${b}_installations`)
    measure = undefined
  }

  const used = () => {
    // A Wi-Fi device's input comes through the same wiring, and is no use of a dial.
    if (attaches === 0) return
    // A sleep can hold the midnight timer past the day's turn: a day the dial was used is a day it was connected.
    connected()
    add('dial_used_installation_days')
    add('dial_active_installation_days')
    if (sink.firstEver('used')) add('dial_first_use_installations')
    account.count(account.dial(), 'used')
  }

  const countAgent = (metric: DialFileMetric) => {
    const n = agentCounts.get(metric) ?? 0
    if (n >= DIAL_USAGE_AGENTS_MAX) return false
    agentCounts.set(metric, n + 1)
    add(metric)
    return true
  }

  // spoken: when the person finished speaking, for a draft when they pressed Send: they knew of no wait opened after it.
  interface Words { agentId: string; since: number; spoken: number; card?: true; dial?: string }
  interface SentWords extends Words { working: boolean; late?: true; stop: () => void }
  /** Words handed to the core, by wordsGiven: [fate], the last it said of them; [heard], told each once a voice took them. */
  interface Given { agentId: string; at: number; fate?: WordsFate; heard?: () => void }
  interface Voice extends SentWords { host?: DialUsageHost; lang?: string; seconds?: number; given?: Given }
  // Handed over and no voice's yet, oldest first.
  const given: Given[] = []
  // agent → when the core said a voice's turn started, whose own start the devices are still to be told.
  const startsDue = new Map<string, number>()
  const voices: Voice[] = [] // sent and waiting for their turn, oldest first
  // The drafts sent and waiting for their turn, oldest first: beside the voices, so that none takes a voice's turn.
  const drafts: SentWords[] = []
  let lastSent: { agentId: string; host?: DialUsageHost; at: number } | undefined
  const delivered = new Map<string, { host?: DialUsageHost; at: number }>() // agent → its delivered turn's start
  // agent → when its last turn started with no voice waiting, oldest first. A send can return only after its words
  // started the turn: `codex queue` exits after an idle Codex started the queued turn, the window answers after it
  // delivered, a typing adapter finishes late. That turn belongs to the voice whose send began at or before it, and so
  // does the announced turn end before it, whose prompt the voice then was.
  const unwaited = new Map<string, { at: number; announced?: number }>()
  // agent → when the dial announced its turn end with its app not in front, oldest first; its next turn start spends it.
  const announced = new Map<string, number>()
  // The agents whose turn end's card came and whose next turn has not started, oldest first. A summary waits in its
  // agent's queue behind the done, up to 2 s for the turn's tokens, and a message the person queued while the agent
  // worked starts the next turn meanwhile: announced after that start, the end would wait for a prompt already made.
  const ending = new Set<string>()
  const valued = (count: DialValueCount) => {
    add('dial_value_installation_days')
    add(`dial_value_${count}_installation_days`)
    add(`dial_value_${count}`)
  }
  const prompted = (announcedAt: number | undefined, at: number) => {
    if (announcedAt !== undefined && at - announcedAt < VALUE_MS) valued('done_away_prompted_10m')
  }
  const outcome = (o: VoiceOutcome, host: DialUsageHost | undefined, dial: string | undefined) => {
    add(`dial_voice_${o}`)
    account.count(dial, `voice_${o}`)
    if (host) add(`dial_voice_host_${host}_${o}`)
  }
  const deliver = (words: Words, lang: string | undefined, host: DialUsageHost | undefined, at: number) => {
    reached(words, false)
    outcome('delivered', host, words.dial)
    account.count(words.dial, `voice_lang_${voiceLang(lang)}`)
    delivered.set(words.agentId, { host, at })
    if (delivered.size > DELIVERED_TURNS_MAX) delivered.delete(delivered.keys().next().value as string)
  }
  const failed = (code: DialVoiceFailure, host: DialUsageHost | undefined, dial: string | undefined) => {
    outcome('failed', host, dial)
    add(`dial_voice_failed_${code}`)
    account.count(dial, `voice_failed_${code}`)
  }
  const unvoiced = (voice: Voice) => {
    voices.splice(voices.indexOf(voice), 1)
    voice.stop()
  }
  const lengthOf = ({ seconds, dial }: { seconds?: number; dial?: string }) => {
    if (seconds !== undefined) account.count(dial, `voice_${voiceLength(seconds)}`)
  }
  // A working agent starts no turn for the words within 10 s, though they reached it: Claude Code holds them until its
  // turn ends, Codex 0.106+ steers them into the running turn (2026-11-25: such a voice was counted no_turn, then ran
  // 15 s later as its own turn).
  const noTurn = (voice: Voice) => {
    if (voice.given) lengthOf(voice)
    unvoiced(voice)
    // The core knows a turn words were typed into: of those it answers for, its word alone.
    if (voice.working && !voice.given) {
      reached(voice, true)
      outcome('queued', voice.host, voice.dial)
    } else failed('no_turn', voice.host, voice.dial)
  }
  /** The core said more of that voice's words. Not knowing, a turn may still show within 10 s: Pi writes its first once it is
   *  answered, and a prompt the engine's record words otherwise starts one the core does not call theirs. */
  const fated = (voice: Voice) => {
    const fate = voice.given?.fate
    if (!voices.includes(voice) || fate === undefined || fate === 'typed') return
    // Its turn may have started as the core still wrote: that card came before this, and no other is due (#6458).
    const seen = fate === 'started' || fate === 'unknown' ? startedMeanwhile(voice.agentId, voice.given!.at) : undefined
    if (seen) {
      unvoiced(voice)
      return deliveredBy(seen, voice, voice.host)
    }
    if (fate === 'started') {
      startsDue.delete(voice.agentId)
      startsDue.set(voice.agentId, now())
      if (startsDue.size > DELIVERED_TURNS_MAX) startsDue.delete(startsDue.keys().next().value as string)
      return began(voice.agentId, voice)
    }
    if (fate === 'unknown') {
      voice.stop()
      voice.stop = after(DELIVERED_MS, () => noTurn(voice))
      return
    }
    unvoiced(voice)
    if (fate === 'refused') return failed('refused', voice.host, voice.dial)
    lengthOf(voice)
    reached(voice, true)
    outcome('queued', voice.host, voice.dial)
  }
  /** A turn began in that agent, [voice]'s own where one waited for it. */
  const began = (agentId: string, voice: Voice | undefined, byPerson = false) => {
    // A newer turn ends the agent's last: a stop now stops this one, which a voice delivers or not. Any start spends
    // the announced turn end, the person's prompt or not.
    delivered.delete(agentId)
    unwaited.delete(agentId)
    ending.delete(agentId)
    const announcedAt = announced.get(agentId)
    announced.delete(agentId)
    const draft = drafts.find(d => d.agentId === agentId)
    if (draft) {
      drafts.splice(drafts.indexOf(draft), 1)
      draft.stop()
      reached(draft, false)
    }
    if (!voice) {
      if (byPerson) prompted(announcedAt, now())
      // Set after the delete above, so the map stays oldest first. Counted already, the announcement is not kept.
      unwaited.set(agentId, byPerson ? { at: now() } : { at: now(), announced: announcedAt })
      if (unwaited.size > UNWAITED_TURNS_MAX) unwaited.delete(unwaited.keys().next().value as string)
      return
    }
    unvoiced(voice)
    prompted(announcedAt, now())
    if (voice.given) lengthOf(voice)
    // Set after the delete above, so the map stays oldest first.
    deliver(voice, voice.lang, voice.host, now())
  }
  const draftEnded = (draft: SentWords) => {
    drafts.splice(drafts.indexOf(draft), 1)
    draft.stop()
    if (draft.working) reached(draft, true)
  }
  // Within 10 s of the end too: the window's send begins before a person picks the agent, up to a minute before it
  // delivers, and a turn begun meanwhile is another input's.
  const startedMeanwhile = (agentId: string, since: number) => {
    const started = unwaited.get(agentId)
    return started !== undefined && started.at >= since && now() - started.at < DELIVERED_MS ? started : undefined
  }
  /** The turn that start began is that voice's. */
  const deliveredBy = (start: { at: number; announced?: number }, voice: Words & { lang?: string; seconds?: number; given?: Given }, host?: DialUsageHost) => {
    if (voice.given) lengthOf(voice)
    unwaited.delete(voice.agentId)
    prompted(start.announced, start.at)
    deliver(voice, voice.lang, host, start.at)
  }
  const draftSent = ({ agentId, since, card, late }: VoiceEnd & { outcome: 'draft_sent' }, dial: string | undefined) => {
    const words: Words = { agentId, since, spoken: since, card, dial }
    // Read, never spent: a voice still on its way may own that start.
    if (startedMeanwhile(agentId, since)) return reached(words, false)
    if (drafts.length >= VOICES_WAITING_MAX) draftEnded(drafts[0])
    const draft: SentWords = { ...words, working: deps.working(agentId), late, stop: () => {} }
    draft.stop = after(waitOf(late), () => draftEnded(draft))
    drafts.push(draft)
  }

  // away: read at the ring, as the person saw it then. rang: the dials it rang, by account; dial: the one that answered.
  interface Wait { rang: readonly string[]; rangAt: number; dial?: string; agentId: string; at: number; onDial: boolean; away: boolean; notice: boolean; quiet: boolean }
  const waits = new Map<string, Wait>() // oldest first
  // The waits that rang and were open as the last dial went, by account alone: the totals know no wait with no dial. Back,
  // a dial shows each again and can answer it, though only a pane's question is told again here, as the same ring.
  const unplugged = new Map<string, Wait>()
  let waitDropped = false
  // The waits answered, not yet the dial's, oldest first. No map: a key can come again while its earlier wait is held.
  interface HeldWait { wait: Wait; endedAt: number; bucket?: typeof DIAL_WAIT_BUCKETS[number]; stop: () => void }
  const heldWaits = new Set<HeldWait>()
  const openWaits = () => [...waits.values(), ...unplugged.values()]
  /** Held for the dial's words: a wait ends before its turn's start is counted, or before the send returns, and
   *  as long as words waiting for that agent now may wait. With no [bucket], a wait the totals do not know. */
  const hold = (wait: Wait, endedAt: number, bucket?: HeldWait['bucket']) => {
    if (heldWaits.size >= WAITS_MAX) release(heldWaits.values().next().value as HeldWait, 'elsewhere')
    const held: HeldWait = { wait, endedAt, bucket, stop: () => {} }
    const late = [...voices, ...drafts].find(words => words.late && words.agentId === wait.agentId)?.late
    held.stop = after(waitOf(late), () => release(held, 'elsewhere'))
    heldWaits.add(held)
  }
  /** Each dial's rings add up by themselves: the dial that answered, and elsewhere for the others. */
  const endedFor = (wait: Wait, end: 'answered' | 'gone', onDial: boolean, endedAt: number) => {
    const b = bucket(endedAt - wait.rangAt, WAIT_EDGES, DIAL_WAIT_BUCKETS)
    for (const dial of wait.rang) {
      account.count(dial, end === 'gone' ? 'answered_none' : `answered_${onDial && dial === wait.dial ? 'dial' : 'elsewhere'}_${b}`)
    }
  }
  const onDial = (wait: Wait, dial: string | undefined) => {
    wait.onDial = true
    wait.dial = dial
  }
  const release = (held: HeldWait, where: 'dial' | 'elsewhere') => {
    heldWaits.delete(held)
    held.stop()
    if (held.bucket) add(`dial_wait_${where}_${held.bucket}`)
    endedFor(held.wait, 'answered', where === 'dial', held.endedAt)
  }
  // Words from the dial reached the agent: they answer the waits it had as the person finished speaking and still had as
  // their send began. Queued words answer its notices alone: held behind a turn, or steered into it, they answer no
  // prompt or question it waits on. A card's words answer that card alone, and its wait is over.
  const reached = ({ agentId, since, spoken, card, dial }: Words, queued: boolean) => {
    if (card) return
    const answers = (wait: Wait) => wait.agentId === agentId && wait.at <= spoken && (wait.notice || !queued)
    for (const wait of openWaits()) if (answers(wait)) onDial(wait, dial)
    for (const held of heldWaits) {
      if (!answers(held.wait) || held.endedAt < since) continue
      onDial(held.wait, dial)
      release(held, 'dial')
    }
  }

  return {
    attached(on) {
      today()
      if (!on) {
        if (attaches === 0 || --attaches > 0) return
        stopMidnight?.()
        stopMidnight = undefined
        // With no dial no answer can be told apart, so an open wait would end in the wrong bucket.
        for (const [key, wait] of waits) if (wait.rang.length > 0) unplugged.set(key, wait)
        for (const key of unplugged.keys()) if (unplugged.size > WAITS_MAX) unplugged.delete(key)
        waits.clear()
        return
      }
      attaches++
      // The day's first connection is the one that sets the day's flag, which the sink keeps: a restart of the devices
      // is no new first.
      const dayFirst = connected()
      if (attaches === 1) midnight()
      const first = sink.unreached('connected')
      if (!first && !dayFirst) return
      // A measurement under way keeps its clock: a dial plugged in again is still the same wait for an agent.
      if (measure) {
        measure.first ||= first
        measure.day ||= dayFirst
        return
      }
      measure = { first, day: dayFirst }
      if (present) startClock(measure)
    },

    connectedToday() {
      connected()
    },

    agentsPresent(on) {
      present = on
      if (on && measure && measure.start === undefined) startClock(measure)
    },

    shown(agentId) {
      today()
      if (agentId === null) return
      if (measure) endMeasure(bucket(now() - (measure.start ?? now()), FIRST_AGENT_EDGES, DIAL_FIRST_AGENT_BUCKETS))
      deps.whenPlaced(agentId, () => {
        // Again: midnight may have passed while its place was looked up.
        today()
        // Each asks before the agent is described: every move of the dial comes here.
        let agent: DialAgent | undefined
        account.agent(agentId, () => {
          if (deps.guest(agentId)) return undefined
          agent = deps.describe(agentId)
          return agent && { engine: dialEngine(agent.engine), host: dialHost(agent.host), otherApp: agent.otherApp }
        })
        if (shownToday.has(agentId)) return
        agent ??= deps.describe(agentId)
        if (!agent) return
        const engine = dialEngine(agent.engine)
        const host = dialHost(agent.host)
        add(`dial_engine_${engine}_installation_days`)
        add(`dial_host_${host}_installation_days`)
        const engineCounted = countAgent(`dial_engine_${engine}_agents`)
        const hostCounted = countAgent(`dial_host_${host}_agents`)
        if (engineCounted || hostCounted) shownToday.add(agentId)
      })
    },

    used,

    voiceEnded(end) {
      used()
      if (end.outcome === 'other') return
      const dial = dialFor(end.agentId)
      if (end.card && (end.outcome === 'sent' || end.outcome === 'draft_sent')) account.count(dial, 'press_reply')
      if (end.outcome === 'draft_sent') return draftSent(end, dial)
      const host = hostOf(end.agentId)
      add('dial_voice_installation_days')
      if (host) add(`dial_voice_host_${host}_installation_days`)
      if (end.outcome === 'cancelled') {
        outcome('cancelled', host, dial)
      } else if (end.outcome === 'failed') {
        const agent = end.agentId === undefined ? undefined : deps.describe(end.agentId)
        if (end.code === 'refused' && agent?.held) outcome('held', host, dial)
        else failed(end.code, host, dial)
      } else {
        const ours = given.findIndex(words => words.agentId === end.agentId && words.at >= end.since && words.at - end.since < GIVEN_AT_ONCE_MS)
        const words = ours < 0 ? undefined : given.splice(ours, 1)[0]
        // Of words the core answers for, the length is counted with their end, and none of refused ones: the lengths add up to
        // delivered, queued and no_turn, which the backend's review relies on (dailyAccountReview.ts).
        if (!words) lengthOf({ seconds: end.seconds, dial })
        // A card's words went to the agent that rang it, whoever the person spoke to before: they redirect none.
        if (!end.card) {
          const at = now()
          if (lastSent && lastSent.agentId !== end.agentId && at - lastSent.at < REDIRECT_MS) {
            add('dial_voice_redirected_30s')
            if (lastSent.host) add(`dial_voice_host_${lastSent.host}_redirected_30s`)
          }
          lastSent = { agentId: end.agentId, host, at }
        }
        // Words the core still holds, refused or typed into a running turn began no turn.
        const started = !words || words.fate === 'typed' || words.fate === 'started' || words.fate === 'unknown' ? startedMeanwhile(end.agentId, end.since) : undefined
        if (started) return deliveredBy(started, { ...end, dial, given: words }, host)
        if (voices.length >= VOICES_WAITING_MAX) noTurn(voices[0])
        const { agentId, since, spoken, card, lang, seconds, late } = end
        // Read at the send: by the 10 s end the turn the words waited behind may be over.
        const voice: Voice = { agentId, since, spoken, card, dial, lang, seconds, host, given: words, working: deps.working(agentId), late, stop: () => {} }
        voices.push(voice)
        if (words) {
          // Held behind the turn under way, they are queued all the same: they answer its notices as any queued words do.
          if (voice.working) voice.stop = after(DELIVERED_MS, () => reached(voice, true))
          words.heard = () => fated(voice)
          words.heard()
        } else voice.stop = after(waitOf(late), () => noTurn(voice))
      }
    },

    opened(agentId, end) {
      used()
      const host = hostOf(agentId)
      add('dial_open_installation_days')
      add(`dial_open_${end.outcome}`)
      account.count(dialFor(agentId), `open_${end.outcome}`)
      if (end.outcome === 'failed') add(`dial_open_failed_${end.code}`)
      if (!host) return
      add(`dial_open_host_${host}_installation_days`)
      add(`dial_open_host_${host}_${end.outcome}`)
    },

    wordsGiven(agentId) {
      const words: Given = { agentId, at: now() }
      given.push(words)
      while (given.length > GIVEN_MAX || words.at - given[0].at > GIVEN_KEPT_MS) given.shift()
      return fate => {
        words.fate = fate
        words.heard?.()
      }
    },

    openUnlisted() {
      used()
      add('dial_open_installation_days')
      add('dial_open_unlisted')
    },

    turnStarted(agentId, byPerson = false) {
      // The turn the core said a voice's words started, told again by its own card.
      const due = startsDue.get(agentId)
      startsDue.delete(agentId)
      if (due !== undefined && now() - due < DELIVERED_MS) {
        // The turn before may have told its end in between: spent, as at any start.
        ending.delete(agentId)
        announced.delete(agentId)
        return
      }
      // Never of words the core has not typed yet: that turn is another input's.
      began(agentId, voices.find(v => v.agentId === agentId && (!v.given || v.given.fate !== undefined)), byPerson)
    },

    turned(agentId) {
      if (!deps.guest(agentId)) account.turn()
    },

    turnEnded(agentId) {
      // Set after the delete, so the set stays oldest first.
      ending.delete(agentId)
      ending.add(agentId)
      if (ending.size > ANNOUNCED_MAX) ending.delete(ending.values().next().value as string)
    },

    turnAnnounced(agentId) {
      // Read now: by the next prompt the person may have brought its app up.
      if (attaches === 0 || !ending.has(agentId) || !deps.away(agentId)) return
      // Set after the delete, so the map stays oldest first.
      announced.delete(agentId)
      announced.set(agentId, now())
      if (announced.size > ANNOUNCED_MAX) announced.delete(announced.keys().next().value as string)
    },

    turnAborted(agentId) {
      const turn = delivered.get(agentId)
      if (!turn) return
      delivered.delete(agentId)
      if (now() - turn.at >= INTERRUPT_MS) return
      add('dial_voice_interrupted_10s')
      if (turn.host) add(`dial_voice_host_${turn.host}_interrupted_10s`)
    },

    hooked(agentId, agent) {
      today()
      if (attaches === 0 || hookedToday.has(agentId) || hookedToday.size >= HOOKED_MAX) return
      hookedToday.add(agentId)
      const engine = dialEngine(agent.engine)
      const state: DialRecognition = !agent.listed ? 'not_shown'
        : agent.held ? 'held'
          : agent.page === UNKNOWN_APP ? 'other'
            : 'placed'
      add(`dial_hooked_${engine}_installation_days`)
      countAgent(`dial_hooked_${engine}_${state}`)
      if (state !== 'other') return
      const app = agent.otherApp ?? 'unknown'
      add(`dial_other_app_${app}_installation_days`)
      countAgent(`dial_other_app_${app}_agents`)
    },

    waitOpened(key, agentId, notice = false, quiet = false, rings = true) {
      if (attaches === 0 || waits.has(key)) return
      // The newest is the one the person is likeliest to answer: the oldest goes, and the first time is said.
      if (waits.size >= WAITS_MAX) {
        waits.delete(waits.keys().next().value as string)
        if (!waitDropped) deps.log(`[device] usage · wait dropped · over ${WAITS_MAX} open`)
        waitDropped = true
      }
      const before = unplugged.get(key)
      unplugged.delete(key)
      const rang = before?.rang ?? (quiet || !rings || deps.guest(agentId) ? [] : account.attached())
      if (!before) for (const dial of rang) account.count(dial, 'rings')
      waits.set(key, { rang, rangAt: before?.rangAt ?? now(), agentId, at: now(), onDial: false, away: deps.away(agentId), notice, quiet })
    },

    waitMoved(key, agentId) {
      const wait = waits.get(key) ?? unplugged.get(key)
      if (wait) wait.agentId = agentId
    },

    answeredOnDial(key) {
      const wait = waits.get(key) ?? unplugged.get(key)
      if (wait) onDial(wait, account.dial())
    },

    tapped(agentId) {
      for (const wait of openWaits()) if (wait.agentId === agentId) onDial(wait, account.dial())
    },

    pressed(button, agentId) {
      account.count(dialFor(agentId), `press_${button}` satisfies AccountDialCount)
    },

    waitEnded(key, end) {
      const wait = waits.get(key)
      if (!wait) {
        const away = unplugged.get(key)
        unplugged.delete(key)
        if (!away) return
        if (end === 'answered' && !away.onDial && attaches > 0) hold(away, now())
        else endedFor(away, end, away.onDial, now())
        return
      }
      waits.delete(key)
      if (end === 'gone') {
        add('dial_wait_none')
        endedFor(wait, end, false, now())
        return
      }
      const endedAt = now()
      const elapsed = endedAt - wait.at
      const b = bucket(elapsed, WAIT_EDGES, DIAL_WAIT_BUCKETS)
      if (wait.onDial) {
        add(`dial_wait_dial_${b}`)
        endedFor(wait, 'answered', true, endedAt)
      }
      else hold(wait, endedAt, b)
      if (elapsed >= VALUE_MS || wait.quiet) return
      const answered = (ring: 'ring' | 'ring_away') => {
        if (elapsed < VALUE_SHORT_MS) valued(`${ring}_answered_2m`)
        valued(`${ring}_answered_10m`)
      }
      answered('ring')
      if (wait.away) answered('ring_away')
    },

    noticed(engine, result, kind) {
      if (result === 'not needed') return
      const e = engine === 'agent' ? 'other' : engine
      add('dial_notice_installation_days')
      add(`dial_notice_${e}`)
      add(`dial_notice_${e}_installation_days`)
      add(`dial_notice_${result === 'no dial' ? 'no_dial' : result}`)
      add(`dial_notice_${kind}`)
      // From this CLI on, the devices refuse a card only at a full limit: an older CLI's `limited` was also its timing.
      if (result === 'limited') add('dial_notice_limited_full')
      if (result === 'shown' && attaches > 0) {
        // A sleep can hold the midnight timer past the day's turn: a day a notice is shown on the dial is a day it was
        // connected, as in used().
        connected()
        add('dial_active_installation_days')
      }
    },

    noticeReminded() {
      add('dial_notice_reminded')
    },

    noticeReminderClosed() {
      add('dial_notice_reminder_closed')
    },

    noticeReminderRang() {
      add('dial_notice_reminder_rang')
    },

    noticeOpen(agentId, open) {
      today()
      const counted = openToday.get(agentId) ?? 0
      const reached = OPEN_EDGES.filter(edge => open >= edge).length
      if (reached <= counted || (counted === 0 && openToday.size >= OPEN_AGENTS_MAX)) return
      openToday.set(agentId, reached)
      // A bucket reached counts those under it too, so cards that came at once (restored ones moved onto the agent)
      // count as cards rung one by one would.
      for (const b of DIAL_NOTICE_OPEN_BUCKETS.slice(counted, reached)) add(`dial_notice_open_max_${b}`)
    },

    waitingShown(agent) {
      add(`dial_notice_waiting_${agent}_installation_days`)
      add(`dial_notice_waiting_${agent}_shown`)
    },

    waitingEnded(agent, outcome) {
      add(`dial_notice_waiting_${agent}_installation_days`)
      // Each pair waitingOutcome gives is a name of the contract; the type cannot tell them from those it never gives.
      add(`dial_notice_waiting_${agent}_${outcome}` as DialFileMetric)
    },

    needsIgnored(kind) {
      add(`dial_needs_ignored_${kind}`)
    },

    needsDialog(kind) {
      add(`dial_needs_dialog_${kind}`)
    },

    remoteRow(kind, what) {
      add(`dial_remote_row_${kind}_${what}`)
    },

    rowPosted(kind) {
      add(`dial_row_post_${kind}`)
    },

    rowPostFailed() {
      add('dial_row_post_failed')
    },

    waitCleared(by) {
      add(`dial_wait_cleared_${by}`)
    },

    stopped(engine, where) {
      add(`dial_stopped_${engine}_${where}`)
    },

    needsQuestion(kind) {
      add(`dial_needs_question_${kind}`)
    },

    stopHeard(engine, ask, rang) {
      add(`dial_stop_${engine}_installation_days`)
      add(`dial_stop_${engine}`)
      if (!ask) return
      add(`dial_stop_${engine}_ask`)
      if (rang) add(`dial_stop_${engine}_ask_rang`)
    },

    stopNotNudged(engine, why) {
      add(`dial_stop_${engine}_no_nudge_${why}`)
    },

    nudgeYes(engine) {
      add(`dial_nudge_${engine}`)
    },

    nudgeRang(engine) {
      add(`dial_nudge_${engine}_rang`)
    },

    codexPluginState(state) {
      add(`dial_codex_plugin_${state}_installation_days`)
    },

    codexVersion(version) {
      add(`dial_codex_version_${version}_installation_days`)
    },

    setupPassed() {
      if (stopped) return
      skillChecked()
      if (!stopSkillMidnight) skillMidnight()
    },

    stop() {
      stopped = true
      stopSkillMidnight?.()
      stopSkillMidnight = undefined
      stopMidnight?.()
      stopMidnight = undefined
      measure?.stopHour?.()
      measure = undefined
      for (const words of [...voices.splice(0), ...drafts.splice(0)]) words.stop()
      given.length = 0
      startsDue.clear()
      // Their end was seen: each counts, with no more words to come.
      for (const held of heldWaits) release(held, 'elsewhere')
      attaches = 0
      lastSent = undefined
      delivered.clear()
      unwaited.clear()
      announced.clear()
      ending.clear()
      waits.clear()
      unplugged.clear()
      shownToday.clear()
      agentCounts.clear()
      hookedToday.clear()
      openToday.clear()
    },
  }
}
