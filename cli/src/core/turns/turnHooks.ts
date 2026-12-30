/**
 * Turn hooks: what the engines' own hooks say about a turn. Command Code's PreToolUse opens its turn;
 * Cursor's Task tool start registers a sub-agent; and the Stop hooks close turns the transcript alone
 * would leave open: each engine drains what is unread first, waits a grace, and closes only what is
 * still open — or, for an error, announces why. Claude Code's and Codex's declare theirs as hooks
 * (engines/hooks.ts); the other engines' as Stop rules (engines/otherEngines.ts `STOP_RULES`), applied here
 * with what their worker does to their parsers (core/engines/otherStreams.ts). Once Claude Code has sent a prompt
 * hook or a Stop, or Codex a Stop, the end its transcript reads of a turn is held here for that turn's Stop; their
 * wait hooks withdraw Working while the person is waited on; and Claude Code's subagent hooks keep a lead's turn
 * open while its subagents run, and past them while it works on (docs/plans/2026-11-16-hook-driven-agent-status-plan.md,
 * Turn rules).
 *
 * Moved verbatim out of the hook server's options in `runForeground` (the core boundary, step 9:
 * docs/design/2026-10-03-harnessd.md).
 */
import { hooksFor } from '../../engines/hooks.js'
import type { HookStop, HookTurnContext } from '../../engines/facets/hooks.js'
import { isOtherEngine, STOP_RULES, type WaitWatch } from '../../engines/otherEngines.js'
import type { OtherStreams } from '../engines/otherStreams.js'
import type { TurnRecaps } from './recaps.js'
import { errorKind, sid } from '../../lib/log.js'
import type { LiveEvent } from '../../engines/kit/events.js'
import type { ProcessIdentity, RegisteredSession } from '../../lib/registry.js'
import { sameProcessIdentity } from '../../lib/terminalRuntime.js'
import type { SessionNormalizers } from '../transcripts/normalizers.js'
import type { TranscriptRead } from '../transcripts/ingest.js'
import { isProgressEvent, type TurnActivity } from '../../lib/turnActivity.js'
import { RunningSubagents, SUBAGENT_TIMEOUT_MS, SUBAGENTS_MAX } from '../../engines/kit/runningSubagents.js'

// Claude's Stop hook fires when the agent finishes, but the transcript can lag a moment behind
// (docs: "the transcript file may lag behind the in-memory conversation"). Acting immediately races
// that flush → an empty recap + a premature close. So the Stop hook waits this grace for the turn's end, and
// only if the turn is still open after it + a re-poll do we force-close (by then the assistant
// text is on disk, so its end is usually read first and the recap isn't empty).
export const STOP_HOOK_GRACE_MS = 1_500
/** How many sessions' hook records are kept. */
export const HOOKS_KEPT = 512
/** A held end with no hook for this long had its Stop lost: it goes on, as Orca's 2-minute rule does (R6). */
export const HOOK_SILENCE_MS = 120_000
/** A held end of a session that has sent its prompt hooks but no Stop yet goes on after this: an engine that sends none
 *  (its hooks half installed) ends its turns from the transcript as before, and a first turn's StopFailure comes well
 *  within it (R0, #5620). */
export const FIRST_STOP_MS = 5_000
/** A failed or cancelled turn's end: no recap follows it (lib/commander.ts). */
const abortedEnd = (): LiveEvent => ({ type: 'turn_ended', payload: { aborted: true } })

/** A failed turn's card (core/turns/funnel.ts announceTurnAborted), and its engine's name. */
interface Failure { engine: string; card: string }

/** What a lead itself wrote after its turn's end was read, until its next Stop: when it last did, its calls with no result
 *  yet, each with the process that made it, and whether its words came last, as they do when it is done. */
interface WroteOn { at: number; calls: Map<string, ProcessIdentity | null | undefined>; said: boolean }

/** A turn's own end, read and held for its Stop, and when it was read. Claude Code hands a lead each subagent's end as a
 *  prompt that opens no turn: it works on in the one this end is of (`on`), and its next Stop ends it (R5, #6121). */
interface HeldEnd { end: LiveEvent; identity?: string; openedAt: number; at: number; on?: WroteOn }

/** What a session's hooks have said of its turn. One a session. When the daemon read or heard something (`held.at`,
 *  `hookAt`, `progressAt`) is on the monotonic clock: it times the waits, which a wall clock set back would stretch. */
interface HookTurn {
  /** When its engine ran its latest prompt hook: a Stop run before it is about an earlier turn. */
  promptAt?: number
  /** It has sent a Stop in this daemon run, or a prompt hook when its engine's Stop closes its turns: its turns end by
   *  hook (R0). */
  endsByHook: boolean
  /** It has sent a Stop in this daemon run: an end held for one waits HOOK_SILENCE_MS for it, not FIRST_STOP_MS (R6). */
  stopSent?: true
  held?: HeldEnd
  /** The turn a Stop came for before its end was read, by identity, or by the time the Stop ran when none of its turn
   *  was read yet: that end goes on as it is read (R2). */
  awaited?: string | number
  /** That turn failed: its end goes on aborted, after this card, once. */
  awaitedFailure?: Failure
  /** When its latest end or wait hook reached the daemon: an engine still sending them has not lost the Stop. */
  hookAt: number
  /** When the hook of the wait on the person ran, while it is open (R4). */
  waitAt?: number
  /** Which of its subagents run, by Claude Code's SubagentStart, SubagentStop and the list at each Stop (R5). */
  subagents: RunningSubagents
  /** When progress was last read while they run, or they were last seen to write. */
  progressAt: number
  /** How many in the background ended that their lead is yet to be told of: at work, by an attachment, else by a prompt
   *  that wakes it, right after a Stop that lists them no more (R5, #6121). */
  untold: number
  /** When the latest prompt hook with one untold ran: a Stop run before it is not of what its lead does next. */
  wokenAt?: number
}

/** A turn's end, or the lead's own progress: a subagent's tool, or its end, is not the lead writing on (R4). */
const leadsOn = (event: LiveEvent): boolean => event.type === 'turn_ended'
  || (isProgressEvent(event.type) && event.type !== 'subagent_finished' && !(event.payload as { parentToolUseId?: string }).parentToolUseId)

export interface TurnHookDeps {
  holdStop?: (session: RegisteredSession, force?: boolean) => boolean
  /** `interrupted`: the open turn an Interrupt closed, by when it opened. */
  afterStop?: (session: RegisteredSession, interrupted?: number) => void
  resolve: (id: string) => RegisteredSession | undefined
  normalizers: Pick<SessionNormalizers, 'liveParsers' | 'sessionTurnOpen'>
  /** The other engines' streams: their parsers are their worker's. */
  others: Pick<OtherStreams, 'get' | 'close' | 'openTurn' | 'task'>
  emit: (sessionId: string, events: LiveEvent[], opts?: { replay?: boolean; resumed?: true }) => void
  /** Read what the transcript has that the tail has not delivered yet (Watcher.pollSession). */
  drain: (sessionId: string) => Promise<void>
  announceTurnAborted: (sessionId: string, engine: string, message: string) => void
  /** A Stop said the engine still waits: watch its pane as the engine declares (core/turns/waitBackstop.ts). */
  armWaitWatch: (sessionId: string, watch: WaitWatch) => void
  clearWaitWatch: (sessionId: string) => void
  mirror: Pick<TurnRecaps, 'noteEngineStopped'>
  /** A wait withdraws the Working claim, and every window is told, as a cancel tells it (core/turns/heartbeats.ts). */
  turnActivity: Pick<TurnActivity, 'withdraw' | 'snapshot'>
  tell: (sessionId: string) => void
  /** QuestionWatcher.awaitDialog: no pane is read at the hook. */
  awaitDialog: (sessionId: string) => void
  /** core/turns/heartbeats.ts: subagents at work with no turn open have no turn's heartbeat. */
  startHeartbeat: (sessionId: string) => void
  /** When the funnel showed the session's open turn start, on the daemon's clock (`Date.now()`). */
  turnStarted?: (sessionId: string) => number | undefined
  log?: (line: string) => void
}

export function createTurnHooks({
  resolve, normalizers, others, emit, drain, announceTurnAborted, armWaitWatch, clearWaitWatch, mirror, holdStop, afterStop,
  turnActivity, tell, awaitDialog, startHeartbeat, turnStarted, log = (line) => console.log(line),
}: TurnHookDeps) {
  const { liveParsers, sessionTurnOpen } = normalizers
  // Command Code's PreToolUse — the one live "a turn is running" signal this engine has. Without it the
  // adapter only learned of a turn from Stop, and emitted turn_started+turn_ended in the same
  // millisecond, so the device tile jumped from idle straight to the recap with no working state.
  const onTurnStart = ({ sessionId }: { sessionId: string }): void => {
    const session = resolve(sessionId)
    if (!session || session.engine !== 'commandcode' || !others.get(sessionId)) return
    // A no-op after the turn's first tool call.
    void others.openTurn(sessionId).then(events => { if (events.length) emit(sessionId, events) })
  }
  /** Each session's hook record. Bounded: a session's entry outlives it only until enough newer ones come. */
  const turns = new Map<string, HookTurn>()
  /** The person is no longer waited on (R4): its turn ended, a question closed, or the pane read clear. */
  const waitOver = (sessionId: string): void => { const turn = turns.get(sessionId); if (turn) turn.waitAt = undefined }
  /** A failed turn's end: its card goes first, as every other engine's failure does, and the end aborted, as a cancel's
   *  (lib/commander.ts), so no recap follows to ring it finished too. Only with its end: a card for an end gone on
   *  already would ring that turn twice. */
  const failedEnd = (sessionId: string, { engine, card }: Failure): LiveEvent => {
    announceTurnAborted(sessionId, engine, card)
    return { type: 'turn_ended', payload: { aborted: true, error: true } }
  }
  /** The held end goes to the funnel, its turn closed and its wait over before: what the funnel runs on it reads so. */
  const deliver = (sessionId: string, failure?: Failure): boolean => {
    const turn = turns.get(sessionId)
    if (!turn?.held) return false
    const { end } = turn.held
    turn.held = turn.waitAt = undefined
    // Its Stop waited for the prompt that tells them: one that has not come makes no later Stop wait.
    turn.untold = 0
    emit(sessionId, [failure ? failedEnd(sessionId, failure) : end])
    return true
  }
  /** The session's record, made the newest. The oldest makes room, its held end delivered first. */
  const record = (sessionId: string): HookTurn => {
    const turn = turns.get(sessionId) ?? { endsByHook: false, hookAt: 0, subagents: new RunningSubagents(), progressAt: 0, untold: 0 }
    turns.delete(sessionId)
    turns.set(sessionId, turn)
    if (turns.size > HOOKS_KEPT) {
      const oldest = turns.keys().next().value!
      deliver(oldest)
      turns.delete(oldest)
    }
    return turn
  }
  const onPromptHook = (sessionId: string, firedAt: number): void => {
    if (firedAt <= (turns.get(sessionId)?.promptAt ?? 0)) return
    const turn = record(sessionId)
    turn.promptAt = firedAt
    turn.subagents.prompt(firedAt)
    // A Stop run before the prompt that wakes the lead ends nothing, its turn's end read by now or later (`transcript`).
    if (turn.untold) {
      turn.wokenAt = firedAt
      if (turn.held) turn.held.openedAt = firedAt
    }
    // Its hooks run, so an engine whose Stop closes its turns sends one for this turn: its end waits for it, the first
    // turn's too, whose StopFailure (a 401 on the first prompt) found it gone on as a finished turn (R0, #5620).
    if (hooksFor(resolve(sessionId)?.engine)?.onStop) turn.endsByHook = true
  }
  /** A call the lead made after its end was read has no result yet: a command is silent for as long as it runs. Not one
   *  of a process that is gone: nothing answers it. */
  const calling = (sessionId: string, { on }: HeldEnd): boolean =>
    !!on && [...on.calls.values()].some(process => sameProcessIdentity(process, resolve(sessionId)?.processIdentity))
  /** The lead's own words, call or call's result, read with its end held: it works on. A subagent's record, a thought or a
   *  title says nothing of it. */
  const writesOn = (sessionId: string, turn: HookTurn, event: LiveEvent): void => {
    const { held } = turn
    if (!held) return
    const calls: WroteOn['calls'] = held.on?.calls ?? new Map()
    if (event.type === 'tool_start' && !event.payload.parentToolUseId) calls.set(event.payload.id, resolve(sessionId)?.processIdentity)
    else if (event.type !== 'text_delta' && !(event.type === 'tool_end' && calls.delete(event.payload.id))) return
    held.on = { at: performance.now(), calls, said: event.type === 'text_delta' }
    // The prompt that woke it: a Stop run before that is the one of its end before, and ends nothing (kit/stopHook.ts).
    held.openedAt = Math.max(held.openedAt, turn.promptAt ?? 0)
  }
  /** Every transcript read of a session, on its way to the funnel (R1): a turn's end waits for its Stop. */
  const transcript = (sessionId: string, events: LiveEvent[], read: TranscriptRead = {}): void => {
    const turn = turns.get(sessionId)
    // Which of its subagents outlive an Esc, and that it was told of one's end (R5).
    if (turn) for (const { type, payload } of events) {
      if (type === 'tool_end' && payload.subagent?.agentId) turn.subagents.launched(payload.subagent.agentId)
      else if (type === 'subagent_finished' && !read.replay && turn.untold) turn.untold--
    }
    // An Esc with no turn open in the parser (engines/claude/normalize.ts): the lead worked on after its end was read, so
    // its turn ends here, aborted, and that end goes untold.
    const stopped = read.over && !events.length
    if (stopped && turn?.held) { turn.held = undefined; events = [abortedEnd()] }
    // One read as history counts by its own time, or not at all.
    if ((stopped || events.some(event => event.type === 'turn_ended' && event.payload.aborted))
      && (!read.replay || read.at !== undefined)) turn?.subagents.interrupted(read.at)
    // The person is waited on until the lead writes on after the wait's hook ran (R4): the waited tool's own start,
    // written before it, is often read after it.
    if (turn?.waitAt !== undefined && read.at !== undefined && read.at > turn.waitAt && events.some(leadsOn)) turn.waitAt = undefined
    if (read.replay) {
      // The transcript was read again: what it says of its turns is the latest word, and of a call's result, which may come
      // no other way. The lead's words and calls in it may be from before its end.
      if (turn?.held && events.some(event => event.type === 'turn_started' || event.type === 'turn_ended')) turn.held = undefined
      if (turn) for (const event of events) if (event.type === 'tool_end') writesOn(sessionId, turn, event)
      return emit(sessionId, events, { replay: true })
    }
    // A turn an attach picks back up: the end held before it goes on first (R1.4).
    if (read.resumed) { deliver(sessionId); return emit(sessionId, events, { resumed: true }) }
    if (turn?.subagents.size && events.some(event => isProgressEvent(event.type))) turn.progressAt = performance.now()
    if (!turn?.endsByHook || (!turn.held && !events.some(event => event.type === 'turn_ended'))) return emit(sessionId, events)
    // An aborted end, one no Stop follows (a paused /goal pass), and one its Stop came for already go on at once.
    const { awaited } = turn, ofTurn = read.turn
    const ofAwaited = !!ofTurn && (ofTurn.identity === awaited
      || (typeof awaited === 'number' && ofTurn.openedAt !== undefined && ofTurn.openedAt <= awaited))
    const atOnce = read.over || ofAwaited
    const out: LiveEvent[] = []
    for (const event of events) {
      if (event.type === 'turn_started' && turn.held) { out.push(turn.held.end); turn.held = undefined }
      writesOn(sessionId, turn, event)
      if (event.type === 'turn_ended' && ofAwaited && turn.awaitedFailure) {
        out.push(failedEnd(sessionId, turn.awaitedFailure))
        turn.awaitedFailure = undefined
        continue
      }
      if (event.type !== 'turn_ended' || event.payload.aborted || atOnce) { out.push(event); continue }
      turn.held = { end: event, identity: read.turn?.identity, openedAt: Math.max(read.turn?.openedAt ?? 0, turn.wokenAt ?? 0),
        at: performance.now() }
    }
    if (out.length) emit(sessionId, out)
  }
  /** The person is waited on, or its turns end by hook and none is open or held: progress read now claims no work
   *  (lib/turnActivity.ts). */
  const withheld = (sessionId: string): boolean => {
    const turn = turns.get(sessionId)
    return !!turn && (turn.waitAt !== undefined || (turn.endsByHook && !open(sessionId) && !liveParsers.get(sessionId)?.turnOpen))
  }
  /** The lead's subagents run: work goes on with nothing in its transcript (lib/turnActivity.ts). */
  const atWork = (sessionId: string): boolean => !!turns.get(sessionId)?.subagents.size
  /** Its turn is open whatever its parser says (R7): its own end is held for its Stop, or its subagents run. */
  const open = (sessionId: string): boolean => !!turns.get(sessionId)?.held || atWork(sessionId)
  /** [count] changes which of its subagents run. The first with no turn open have no turn's heartbeat, and it is what tells
   *  their work and ends them at their limit (R5). */
  const counting = (sessionId: string, count: () => void): void => {
    const was = sessionTurnOpen(sessionId)
    count()
    if (!was && sessionTurnOpen(sessionId)) startHeartbeat(sessionId)
  }
  const closeTurn = (sessionId: string, identity: string, interrupted?: number): boolean => {
    const parser = liveParsers.get(sessionId)
    if (!parser || parser.engine !== resolve(sessionId)?.engine || parser.snapshot().identity !== identity) return false
    // First: an Interrupt's mark tells the replacement's own handle that the close is that Interrupt's (turnReplacement.ts).
    afterStop?.(resolve(sessionId)!, interrupted)
    parser.closeTurn('hook')
    waitOver(sessionId)
    return true
  }
  const hookTurns: Omit<HookTurnContext, 'heldBeforeHook' | 'awaitEnd' | 'deliverHeldEnd' | 'announceTurnAborted'> = {
    turnState: (sessionId) => {
      const parser = liveParsers.get(sessionId)
      return parser && parser.engine === resolve(sessionId)?.engine ? parser.snapshot() : undefined
    },
    closeTurn: (sessionId, identity) => closeTurn(sessionId, identity),
    latestPromptAt: (sessionId) => turns.get(sessionId)?.promptAt,
    drain,
    noteEngineStopped: (sessionId) => mirror.noteEngineStopped(sessionId),
    emit,
    graceMs: STOP_HOOK_GRACE_MS,
    heldEnd: (sessionId) => turns.get(sessionId)?.held,
    subagentsRun: atWork,
  }
  /** A hook's time, unless its session holds a time later than now: one taken before the wall clock was set back (an NTP
   *  correction: e2e/clockjump.e2e.ts), which it orders nothing against, so the hook goes on as one that came with none. */
  const ordered = (sessionId: string, firedAt: number | undefined): number | undefined => {
    const turn = turns.get(sessionId), now = Date.now()
    return [turn?.promptAt, turn?.held?.openedAt, hookTurns.turnState(sessionId)?.openedAt]
      .some(at => at !== undefined && at > now) ? undefined : firedAt
  }
  // Cursor's Task tool start: the sub-agent it starts is followed in Cursor's stream, behind a drain of its transcript.
  const onToolStart = ({ sessionId, toolUseId, toolName, input: toolInput }: { sessionId: string; toolUseId: string; toolName: string; input: unknown }): void => {
    if (toolName === 'Task' && resolve(sessionId)?.engine === 'cursor') others.task(sessionId, toolUseId, toolInput)
  }
  const onTurnStop = ({ sessionId, status, reason, firedAt: ran, arrivedAt, arrivedTurn: reached, running }: HookStop): void => {
    const session = resolve(sessionId)
    if (!session) return
    const firedAt = ordered(sessionId, ran)
    const authority = JSON.stringify([session.agentId, session.sessionId, session.engine, session.transcriptPath,
      session.evidenceRevision, session.identityHold])
    const binding = JSON.stringify([session.agentId, session.sessionId, session.engine])
    let retained = false
    const hooks = hooksFor(session.engine), onStop = hooks?.onStop
    const current = (): boolean => {
      const latest = resolve(sessionId)
      if (!latest || JSON.stringify([latest.agentId, latest.sessionId, latest.engine]) !== binding) return false
      const changed = authority !== JSON.stringify([latest.agentId, latest.sessionId, latest.engine, latest.transcriptPath,
        latest.evidenceRevision, latest.identityHold])
      if ((latest.identityHold || latest.interpretationHold || changed) && holdStop) {
        // Claude Code and Codex already supply positive stale-event evidence. A hold does not turn a proven old
        // Stop into an unknown completion that would require cancelling the newer turn.
        if (hooks && firedAt !== undefined && (turns.get(sessionId)?.promptAt ?? 0) > firedAt) return false
        if (!retained) retained = holdStop(latest, changed)
        if (retained) return false
      }
      return !changed
    }
    const rule = isOtherEngine(session.engine) ? STOP_RULES[session.engine] : undefined
    // Waiting is explicitly not a completion. An engine says it when it waits on its own work (agy: a timer, a background
    // command, its sub-agents, #6051); the turn is NOT over, so nothing closes. A final Stop may still never come (one
    // measured run), so the pane is watched as the engine declares, until a real Stop clears it (core/turns/waitBackstop.ts).
    if (rule?.backstop && status === 'waiting') { armWaitWatch(sessionId, rule.backstop); return }
    if (hooks) {
      // Its engine sends Stops: from this one on, its turns end by hook (R0).
      const turn = record(sessionId)
      // Taken before this Stop counts as a hook: the lead wrote on after its end was read, or is about to be woken (R5).
      const heldBeforeHook = turn.untold > 0 || (!!turn.held && turn.held.at < turn.hookAt)
      turn.endsByHook = turn.stopSent = true
      turn.hookAt = performance.now()
      // Before the Stop is acted on, which asks whether any runs; whichever turn it is about, the list is of its time.
      if (running) counting(sessionId, () => turn.subagents.list(running, ran))
      // The lead is done, whatever call of it was left unanswered, unless this Stop is the one of its end before.
      if (turn.held && !(firedAt !== undefined && turn.held.openedAt > firedAt)) turn.held.on = undefined
      // The person must see a failure, and a switch act on it, though its subagents may run on. The next Stop names them.
      if (status === 'error' && !(firedAt !== undefined && (turn.promptAt ?? 0) > firedAt)) {
        turn.subagents.clear()
        // Its parser has closed the turn whose end is held, and may read nothing of the failure.
        if (turn.held) liveParsers.get(sessionId)?.closeTurn('hook')
      }
      if (status === 'interrupted') {
        // Codex's Interrupt (R3): Codex waits for it before it writes turn_aborted, so the open turn ends here, before
        // the route answers, as aborted, the way Claude Code's interrupt line ends one: no drain, no wait, no key. The
        // parser, closed, ends nothing at that turn_aborted. One run before the latest prompt hook, or before the open
        // turn opened, is about an earlier turn (kit/stopHook.ts). It names the turn it closed by its opening, so a
        // later reading of the transcript ends that turn and no later one.
        // Under a reading's hold it is still that turn's: the reading needs its mark, not a Stop to match.
        const open = hookTurns.turnState(sessionId), latest = resolve(sessionId)
        const marks = !!open?.turnOpen && open.openedAt !== undefined && !!latest?.interpretationHold && !latest.identityHold
        if ((marks || current()) && open?.turnOpen && !(firedAt !== undefined && Math.max(turn.promptAt ?? 0, open.openedAt ?? 0) > firedAt)
          && closeTurn(sessionId, open.identity, open.openedAt)) emit(sessionId, [abortedEnd()])
        return
      }
      // That is all a Codex Stop says: Codex runs it before it writes the turn's end, which goes on as it is read.
      if (!onStop || !current()) return
      // Invoke synchronously: the engine snapshots which turn the hook arrived about before draining.
      const failed = (error: unknown): void => {
        console.error(`[hooks] ${session.engine} stop hook failed:`, errorKind(error))
      }
      const failure = (card: string | undefined): Failure | undefined => card === undefined ? undefined : { engine: session.engine, card }
      const context: HookTurnContext = { ...hookTurns, heldBeforeHook,
        turnState: id => current() ? hookTurns.turnState(id) : undefined,
        closeTurn: (id, identity) => current() && hookTurns.closeTurn(id, identity),
        noteEngineStopped: id => { if (current()) hookTurns.noteEngineStopped(id) },
        emit: (id, events) => { if (current()) emit(id, events) },
        awaitEnd: (id, identity, card) => {
          const awaiting = turns.get(id)
          if (awaiting) { awaiting.awaited = identity; awaiting.awaitedFailure = failure(card) }
        },
        deliverHeldEnd: (id, card) => current() && deliver(id, failure(card)),
        announceTurnAborted: (id, card) => { if (current()) announceTurnAborted(id, session.engine, card) },
      }
      try { void Promise.resolve(onStop(context, { sessionId, status, reason, firedAt })).catch(failed) } catch (error) { failed(error) }
      return
    }
    if (!rule || !current()) return
    // A Stop is about a turn before one the core showed since it arrived: a wait (for the process table, #6395) can
    // last seconds. Every Stop carries its arrival, and one answered at once has only its own lookup between, so a turn
    // first shown in that moment is left open too (a known limit). Only here, at entry: the drains below can
    // first show the Stop's own turn, as Command Code writes a turn at its end, and that turn must still close. A start
    // after now is from before the wall clock was set back, which orders nothing.
    const started = turnStarted?.(sessionId)
    if (arrivedAt !== undefined && started !== undefined && started > arrivedAt && started <= Date.now()) {
      log(`[turn] ${sid(sessionId)} Stop arrived before its open turn was shown: left open`)
      return
    }
    if (rule.backstop) clearWaitWatch(sessionId)
    const error = status === 'error'
    void (async () => {
      // The turn open as the Stop arrived is its turn, or one before it. A read below that shows another open in its
      // place (a turn typed while the Stop waited) leaves that one open. By the turn's identity, never a time, and only
      // where the stream keeps one identity for a whole turn: Command Code's reopens its turn as its write is read.
      // With none open as it arrived, a turn its read shows first is the Stop's own.
      const gaveWay = (): boolean => {
        const now = others.get(sessionId)
        if (!rule.oneTurnIdentity || reached === undefined || !now?.turnOpen || now.turn.identity === reached) return false
        log(`[turn] ${sid(sessionId)} Stop is of a turn before the one its read showed: left open`)
        return true
      }
      if (rule.drain) { await drain(sessionId); if (!current() || gaveWay()) return }
      if (!others.get(sessionId) || (!rule.always && !others.get(sessionId)!.turnOpen)) return
      if (rule.grace) {
        await new Promise((r) => setTimeout(r, STOP_HOOK_GRACE_MS))
        if (!current()) return
        if (rule.drain) { await drain(sessionId); if (!current()) return }
        if (!others.get(sessionId)?.turnOpen || gaveWay()) return
      }
      if (rule.onlyError && !error) return
      if (error && rule.error) announceTurnAborted(sessionId, session.engine, rule.error)
      const closing = await others.close(sessionId, { abort: error && !!rule.error, error, stop: true })
      afterStop?.(session)
      log(`[turn] ${sid(sessionId)} closed by its ${session.engine} Stop hook${rule.grace ? ' (after grace)' : ''}`)
      const ends: LiveEvent[] = rule.plainEnd ? [{ type: 'turn_ended', payload: {} }] : closing
      // A failure its card told: its end says so too (#6170).
      emit(sessionId, error && rule.error
        ? ends.map(event => event.type === 'turn_ended' ? { ...event, payload: { ...event.payload, error: true as const } } : event)
        : ends)
      if (error && rule.errorIfSilent && !closing.length) announceTurnAborted(sessionId, session.engine, rule.errorIfSilent)
    })().catch((err) => {
      console.error(`[hooks] ${session.engine} stop hook failed:`, errorKind(err))
    })
  }
  /**
   * The engine waits on the person: a permission, a question (R4), in any turn, its first too. It draws its dialog
   * after this hook returns, so no pane is read here: the watcher reads it at its next poll. One dialog can post twice
   * (Claude Code's PreToolUse, then its PermissionRequest): the same wait, open from the later.
   */
  const onWait = ({ sessionId, firedAt: ran }: { sessionId: string; firedAt?: number }): void => {
    const firedAt = ordered(sessionId, ran), turn = record(sessionId)
    turn.hookAt = performance.now()
    // One run before the latest prompt hook is about an earlier turn.
    if (firedAt !== undefined && (turn.promptAt ?? 0) > firedAt) return
    turn.waitAt = firedAt ?? Date.now()
    turnActivity.withdraw(sessionId)
    tell(sessionId)
    awaitDialog(sessionId)
  }
  /** Claude Code's SubagentStart and SubagentStop (R5). */
  const onSubagent = ({ sessionId, started, subagentId, firedAt }: { sessionId: string; started: boolean; subagentId?: string; firedAt?: number }): void => {
    const turn = record(sessionId)
    turn.hookAt = performance.now()
    if (!started && subagentId !== undefined && turn.subagents.inBackground(subagentId)) turn.untold++
    counting(sessionId, () => {
      if (!started) turn.subagents.stop(subagentId, firedAt)
      else if (!turn.subagents.start(subagentId, firedAt)) log(`[turn] ${sid(sessionId)} subagent not counted · ${SUBAGENTS_MAX} running`)
    })
  }
  /**
   * The open turn's heartbeat. While subagents run, none is counted after SUBAGENT_TIMEOUT_MS with no hook, no progress
   * and no write of their own, and the held end goes on (R5); else an end held with no hook since, and nothing the lead
   * wrote on, for HOOK_SILENCE_MS lost its Stop, and goes on (R6), or for FIRST_STOP_MS when its session has sent no Stop
   * yet. Neither while a call the lead made since has no result: its command runs. Nor, once it has sent one, is a Stop
   * lost while the session reads working: the lead thinks, or writes a long answer, and its pane's sign moves. That claim
   * lapses WORK_EVIDENCE_MS after the sign last moved (lib/turnActivity.ts).
   */
  const beat = (sessionId: string): void => {
    const turn = turns.get(sessionId)
    if (turn?.subagents.size) {
      const { hookAt, progressAt, promptAt } = turn
      if (performance.now() - Math.max(hookAt, progressAt) < SUBAGENT_TIMEOUT_MS) return
      const session = resolve(sessionId), path = session?.transcriptPath, wroteAt = hooksFor(session?.engine)?.subagentsWroteAt
      turn.subagents.atLimit(path && wroteAt ? ids => wroteAt(path, ids) : undefined, (wrote) => {
        // The turn moved on during the read: what it found is older than that.
        if (turns.get(sessionId) !== turn || turn.hookAt !== hookAt || turn.progressAt !== progressAt || turn.promptAt !== promptAt) return
        if (wrote !== undefined) { turn.progressAt = performance.now() - Math.max(0, Date.now() - wrote); return }
        turn.subagents.clear()
        log(`[turn] ${sid(sessionId)} subagent count reset · no hook or progress in 10 min`)
        if (turn.held && !calling(sessionId, turn.held)) deliver(sessionId)
      })
      return
    }
    if (!turn?.held || calling(sessionId, turn.held)
      || performance.now() - Math.max(turn.hookAt, turn.held.at, turn.held.on?.at ?? 0) < (turn.stopSent ? HOOK_SILENCE_MS : FIRST_STOP_MS)
      || (turn.stopSent && turnActivity.snapshot(sessionId)?.state === 'working')) return
    log(`[turn] ${sid(sessionId)} ended by its transcript · no Stop in ${turn.stopSent ? '2 min' : `${FIRST_STOP_MS / 1_000} s`}`)
    deliver(sessionId)
  }
  return {
    onTurnStart, onToolStart, onTurnStop, onPromptHook, transcript, withheld, beat, onWait, onSubagent, atWork, open,
    /** The identity of the turn the session's stream shows open, if one is: taken as a Stop arrives, before any wait. */
    turnShown: (sessionId: string): string | undefined => {
      const stream = others.get(sessionId)
      return stream?.turnOpen ? stream.turn.identity : undefined
    },
    /** The turn's own end is read and held for its Stop, and its lead rests: an engine that dies now left no work of its
     *  own (lib/retainExitedSession.ts). One whose call or result came last, its words yet to come, was in its turn. */
    held: (sessionId: string): boolean => { const held = turns.get(sessionId)?.held; return !!held && held.on?.said !== false },
    /** Work of its turn goes on after the end that was read: its subagents run, or its lead is yet to be told of one's end, was
     *  just woken by it, or went on since. */
    goesOn: (sessionId: string): boolean => {
      const turn = turns.get(sessionId), held = turn?.held
      return atWork(sessionId) || !!held && (turn.untold > 0 || (held.on ? !held.on.said : held.openedAt === turn.wokenAt))
    },
    /** The turn was closed without its end (a cancel): what is held goes, unsent, its wait ends, and its subagents hold
     *  nothing open, though those in the background may run on: a switch of its model waits on this Stop. [until]: of an
     *  engine that was replaced then, so a wait or a subagent from after it is the next one's (#6398). */
    closed: (sessionId: string, until = Infinity): void => {
      const turn = turns.get(sessionId)
      if (!turn) return
      turn.held = undefined
      turn.untold = 0
      if ((turn.waitAt ?? 0) <= until) turn.waitAt = undefined
      turn.subagents.clear(until)
    },
    /** The watcher: a question closed, or the pane read clear. */
    waitOver,
    forget: (sessionId: string): void => { turns.delete(sessionId) },
  }
}

export type TurnHooks = ReturnType<typeof createTurnHooks>
