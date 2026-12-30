/**
 * Input: everything the core writes into an agent's pane. Messages, delivered turns and keys go through one
 * controller (`SessionInputController`, a per-pane queue while a turn is busy); the Harness device's own
 * route (`AutonomousDeviceInput`) owns the pane writer lock, and every write from the controller takes it
 * first (`legacyWrite`), so a person answering on a device and the core never interleave in one pane. The keys
 * a client presses (`agent_keys`, `createKeyRequest`) take the pane alone under that lock (`exclusiveWrite`), but
 * never the controller's queue: a message held there with its Enter unpressed is what they are often sent to press.
 * A person's message to a plain Terminal (`createTerminalMessages`) takes the pane the same way, past that queue too.
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 5: docs/design/2026-10-03-harnessd.md);
 * what it reaches in the registry, the terminal, the deliveries and device features and the clients is passed
 * in. The two controllers' dependencies are built by `sessionInputDeps` and `deviceInputDeps`, each given
 * the other controller lazily: each one calls into the other.
 */
import { isAbsolute } from 'node:path'
import { AutonomousDeviceInput, type DeviceInputDeps } from './deviceInput.js'
import type { WifiFeed } from './wifi.js'
import type { CloudResult } from './api.js'
import { adaptSlashCommand } from '../lib/goalCommand.js'
import { errorKind, sid } from '../lib/log.js'
import type { LastTurnText, LiveEvent } from '../engines/kit/events.js'
import { ENGINES, isTerminalEngine, type AgentEngine } from '../engines/types.js'
import { withPictures } from '../engines/kit/submission.js'
import { writePictured } from '../lib/messagePictures.js'
import { engineName } from '../lib/agentNames.js'
import type { RegisteredSession } from '../lib/registry.js'
import { HOLD_REFUSAL_TEXT, type MoveGate } from '../lib/hostMove/gate.js'
import { ANSWER_WITHIN_MS, behindLeft, BOX_NOT_EMPTY, boxEmpty, entersOf, GONE, LEFT_IN_BOX, LEFT_UNKNOWN, LEFT_UNREADABLE, NOT_CONFIRMED, OPENCLAW_NOT_READY, QUEUE_FULL, SessionInputController, STOPPED_FIRST, type BoxPuts, type MessageOutcome, type MessageReceipt, type PutsFrom, type Replace, type SessionInputDelivery, type SessionInputDeps, type StopSource, type Typing } from '../lib/sessionInput.js'
import { isMessageHold, messageHoldText, messageStillWaitsText, messageWithheldText, passingHold, pictureNotTakenText } from '../lib/messageHolds.js'
import { pasteComesAsKeys, pasteOnScreen } from '../lib/pasteOnScreen.js'
import type { ScreenReader } from '../lib/screenReader.js'
import type { SubmissionReader } from '../lib/submissionReader.js'
import type { ScreenReading } from '../engines/facets/screen.js'
import type { NextKey } from '../engines/facets/submission.js'
import { submitContent } from '../lib/submitTiming.js'
import { enterWithheldReason, TERMINAL_LEASE_REFUSED, terminalActionNotStarted, type SubmitStep, type TerminalActionResult } from '../lib/terminalTypes.js'
import { terminalLogicalKey } from '../lib/terminalBackendCoordinator.js'
import { TMUX_KEYS } from '../lib/terminalKeys.js'
import type { TerminalControl } from './terminals/control.js'
import { launchBound, processTyped, sameProcess } from './engines/sessionBinding.js'
import { LeftInBox, mayHold, type LeftInBoxDeps } from './leftInBox.js'
import type { ShortTurnGuard } from './turns/shortTurnGuard.js'

type Frame = { type: string; agentId?: string; dbSessionId?: string; payload: Record<string, unknown> }

export interface InputDeps {
  readScreen: ScreenReader
  /** The name the person knows this computer by, for why a message from an app waits for its box (#6217); null with none. */
  computerName?: () => string | null
  /** The app's own Stop of an agent, as the person's goes (core/turns/cancel.ts): for a turn that showed after a Stop
   *  pressed nothing (#6069), as the Stop it follows ([source], #6252), or, [ended], the end alone of one a Stop ended before its
   *  start was recorded (#6216). */
  restop?: (sessionId: string, source: StopSource, ended?: true) => void
  /** Read what an engine's record has that is not delivered yet (Watcher.pollSession): a turn's record too, read before a
   *  message takes the place of its prompt (lib/sessionInput.ts `backOf`, #6252). */
  drain?: (sessionId: string) => Promise<void>
  /** Whether an engine's record holds a turn of the session open (core/transcripts/normalizers.ts). */
  sessionTurnOpen?: (sessionId: string) => boolean
  /** An engine's own reading of a prompt typed into its pane, and the key it names after its Enter (core/engines/submissions.ts). */
  submission: SubmissionReader
  resolve: (id: string) => RegisteredSession | undefined
  byAgent: (agentId: string) => RegisteredSession | undefined
  /** Whether a terminal's keys, paste or upload are still on their way into [agentId]'s pane. */
  writesUnderWay?: (agentId: string) => boolean
  /** Whether a message may begin in the agent's pane: none does while its engine is about to be stopped (agents/swap.ts `door`). */
  begins?: (agentId: string) => boolean
  terminal: Pick<TerminalControl, 'captureTerminal' | 'captureSized' | 'validateTerminal' | 'terminalGone' | 'submitTerminalAction' | 'keyTerminalAction' | 'pinTerminalControl' | 'terminalShell'>
  /** The turns delivered under a caller's own id (core/deliveries.ts): the Wi-Fi device's, Agent Messages', the orchestrator's. */
  deliveries: {
    /** A delivery settled: its caller hears of it. */
    settled: (event: SessionInputDelivery) => void
    /** Whether Agent Messages still wants one of its typed (`team:`) deliveries written. */
    canWrite: (deliveryId: string) => boolean
  }
  /** The Wi-Fi device's service, wherever it runs (core/wifi.ts). */
  device: () => Pick<WifiFeed, 'delivery' | 'inputDispatched' | 'inputStatus' | 'agentGone'> | undefined
  /** The question open on an agent now, by the id its `commander_question` carried (core/questions.ts); null with none known. */
  openRequestId?: (agentId: string) => string | null
  /** The app (`send`) and the dial (`sendCommander`). */
  clients: { send(frame: Frame): void; sendCommander(frame: Frame): void }
  agentIdFor: (sessionId: string) => string
  /** Command Code's turn opened on our paste, from outside its transcript, in its worker (core/engines/otherStreams.ts). */
  openTurn: (sessionId: string, text: string) => Promise<LiveEvent[]>
  /** An OpenClaw's run began with our paste: it is working from now (core/turns/activity.ts), on the lease any work is. */
  sending?: (sessionId: string) => void
  emit: (sessionId: string, events: LiveEvent[]) => void
  /** A prompt is about to be typed, and `capture` is the pane as read right before: what is on it belongs
   *  to the turns before the one it starts (the question watcher's, lib/askQuestion.ts `notePrompt`). */
  promptTyped?: (session: RegisteredSession, capture: string | null, screen: ScreenReading) => void
  /** The person sent text to an agent from a window or the phone (a `message` frame, by agent or session id): one
   *  another agent started is theirs from then on (services/agentCleanup.ts). */
  typed?: (id: string) => void
  /** While an agent changes host, its messages wait here and go to the pane it ends on (hostMove/gate.ts): the one
   *  gate the terminal streams hold its keystrokes in too. */
  moveGate?: MoveGate
  /** An agent whose turns keep ending at once has its automatic writes held a while (turns/shortTurnGuard.ts). */
  shortTurns?: Pick<ShortTurnGuard, 'holding'>
  /** Whether an engine's reader is starting: null when there is nothing to wait for, else whether it came up within its start
   *  wait (core/serviceLinks.ts `whenStarting`). */
  engineStarting?: (engine: string) => Promise<boolean> | null
  /** An agent's frame changed outside the registry (its `waitingFor`): pushed to every window again. */
  sync?: (id: string) => void
  /** A session's last turn from its transcript (core/transcripts/lastTurn.ts): its prompt is what Cursor's box still echoes
   *  after a restart (lib/sessionInput.ts `clearLastPromptEcho`). */
  lastTurn?: (sessionId: string) => Promise<LastTurnText | null>
  /** An agent's first task on its row (lib/registry.ts): moved back from typed to waiting untyped before its OpenClaw box
   *  is cleared (`untypeFirstTask`), true once saved; typed again when that clear did not empty the box (`takeFirstTask`),
   *  the task once saved; and let go once a turn took it (`firstTaskTaken`), true once saved. */
  firstTask?: {
    untype(agentId: string, text: string): Promise<boolean>
    retype(agentId: string): Promise<string | null>
    taken(agentId: string): Promise<boolean>
  }
  /** An agent's row says that words of Harness's may be in its box, or no longer (lib/registry.ts `setWordsInBox`). */
  markWordsInBox: LeftInBoxDeps['mark']
}

/** The words left in the agents' boxes, whose marks fail nothing: the registry throws once it closes, as input still goes on. */
function leftInBox(deps: InputDeps): LeftInBox {
  return new LeftInBox({ ...deps, mark: (agentId, mark) => {
    try { deps.markWordsInBox(agentId, mark) } catch (error) {
      console.warn(`[inject] ${sid(agentId)} left in box · mark not ${mark ? 'set' : 'taken away'} · ${errorKind(error)}`)
    }
  } })
}

/**
 * The one way a message reaches an agent's pane: a person's from the app or the phone (the relay hands
 * the phone's over as the same `message` frame), the orchestrator's, Agent Messages', and the Device's alike.
 * The pane is read right before the paste, by the caller that holds the pane's write lock, and nothing
 * is typed into a dialog, a menu or a view a message does not belong in (messageHold.ts): the reason
 * comes back instead, with nothing written. `hold` adds a caller's own check of the same reading (a
 * delivery from Agent Messages and a person's message from an app, which wait for a draft too, #6217). The pane is read again once the text is in, right before its
 * Enter: a dialog opened in between (a long or multi-line paste waits up to 1.5 s for the engine to take
 * it, mid-turn) keeps the Enter from being pressed, which would answer it, and the text waits in the
 * composer, unsent, kept in [left] until it is finished or let go: nothing is typed behind it meanwhile (#5716).
 * A list of suggestions opened by the message itself is no reason. `submitTerminalAction` is called here and
 * nowhere else in this file, and input.spec.ts keeps it so. An engine whose policy says so names the key after that Enter
 * (`keyAfterEnter`), asked here alone too, in the message's own write (#6050). `going`, taken as the message was sent, says
 * whether no Stop came since: past one nothing is pasted, and no Enter goes in. `typing`: whoever asked for the
 * message may end it at any step, and is told each. `replace`: a prompt a Stop put back, which the message takes the place of
 * on an engine that can clear its box ([clearBack]).
 */
export function messageWriter({ readScreen, submission, resolve, terminal: { captureTerminal, validateTerminal, submitTerminalAction, keyTerminalAction }, promptTyped, begins }: Pick<InputDeps, 'resolve' | 'terminal' | 'promptTyped' | 'readScreen' | 'submission' | 'begins'>, left?: LeftInBox) {
  const clearBack = backClearer({ readScreen, submission, captureTerminal, keyTerminalAction })
  return async (id: string, text: string, hold?: (session: RegisteredSession, screen: ScreenReading | null, capture: string | null) => string | null | Promise<string | null>, going = left?.going(id), typing?: Typing, replace?: Replace): Promise<TerminalActionResult> => {
    const session = resolve(id)
    if (!session) return terminalActionNotStarted('terminal agent is unavailable')
    const stopped = (): boolean => going?.() === false
    // The record the text went in under, or its Enter where it was there already: a row changes in place, another process included.
    let into: RegisteredSession | undefined
    const at: Typing['at'] = (step) => {
      if (step === 'pasting') left?.pasting(session.agentId)
      if (step === 'pasting' || (step === 'entering' && !into)) into = structuredClone(resolve(id))
      typing?.at(step, into?.processIdentity)
    }
    // The engine first, then its screen. A check of the engine can wait, seconds, for an answer: a probe
    // a held event loop timed out, a restart still recording its new engine (TerminalBackendCoordinator
    // validateRuntime). Read before that wait, the screen was judged as it was then, and a permission
    // prompt opened meanwhile, or a new engine's first screen, took the paste and its Enter. An engine
    // not there is refused as a lease is, which the caller asks again; so is one about to be stopped.
    if (!await validateTerminal(session) || begins?.(session.agentId) === false) return terminalActionNotStarted(TERMINAL_LEASE_REFUSED)
    // One with pictures goes in by several writes, and the pane is another engine's once a restart has named it: it waits for that.
    if (typing?.pictures && session.awaitsEngine && !session.processIdentity) return terminalActionNotStarted(TERMINAL_LEASE_REFUSED)
    // Nor do words a Stop just put back in the box go for a message it stops.
    if (stopped()) return terminalActionNotStarted(STOPPED_FIRST)
    // Words an earlier message left in the box go first. Its Enter just pressed, this one is asked for again, so that the box
    // is read empty before it is typed into; the same text sent again was sent by that Enter: until then nothing of it went in.
    let unknown = false
    if (left?.has(session.agentId)) {
      const again = left.again(session.agentId, text)
      const before = await left.look(session.agentId, again && typing ? entersOf({ goes: typing.goes, at }) : undefined)
      // Not read at this look, the screen holds it as one not read below does: a delivery and the Device's wait for it.
      // Words of an earlier daemon, whose text nobody has: this message's own, or not, is seen below.
      if (before.end === 'waits' && before.reason === LEFT_UNKNOWN) unknown = true
      else if (before.end === 'waits') return terminalActionNotStarted((before.reason === 'screen_unreadable' && await hold?.(session, null, null)) || before.reason)
      if (before.end === 'unreadable') return terminalActionNotStarted(LEFT_UNREADABLE)
      if (before.end === 'sent') return again ? before.result : terminalActionNotStarted(LEFT_IN_BOX)
    }
    // The same words, left there by a daemon before this one, get their Enter; seen after that look alone, a draft is not typed behind.
    const same = left ? await left.enterSame(session, text, {
      held: async (screen, capture) => (await hold?.(session, screen, capture)) ?? null,
      pressing: (screen, capture) => { promptTyped?.(session, capture, screen) },
      enters: () => !stopped() && (!typing || entersOf({ goes: typing.goes, at })()),
    }) : null
    if (same && typeof same !== 'string') {
      if (stopped() && same.result.dispatch === 'not_started') return terminalActionNotStarted(STOPPED_FIRST)
      if (submission.policy(session.engine)?.keyAfterEnter && same.result.dispatch === 'executed') await pressNext(structuredClone(session), same.idle === true)
      return same.result
    }
    if (unknown) return terminalActionNotStarted(LEFT_UNKNOWN)
    const cleared = replace ? await clearBack(id, session, replace, stopped) : null
    if (cleared) return terminalActionNotStarted(cleared)
    const capture = await captureTerminal(id)
    const screen = await readScreen(session, capture)
    if (!screen) return terminalActionNotStarted((await hold?.(session, null, capture)) ?? 'screen_unreadable')
    const reason = (await hold?.(session, screen, capture)) ?? screen.messageHold
    if (reason) return terminalActionNotStarted(reason)
    if (same === 'waits') return terminalActionNotStarted(LEFT_UNKNOWN)
    // Not seen then: a draft, and what the engine's code reads as this message though no prompt row shows one, a box cut above it say.
    if (same && (screen.pane.draft || mayHold(await submission.read(session, capture!, text).catch(() => null), false))) {
      return terminalActionNotStarted('screen_unreadable')
    }
    promptTyped?.(session, capture, screen)
    const policy = submission.policy(session.engine)
    // The record as it is typed under, for the looks after the Enter: a row changes in place, another process in the pane included.
    const asked = policy?.keyAfterEnter ? structuredClone(session) : null
    // The pane as it was before the paste: its box, read against this message, says whether it was empty (#6173).
    const typedOver = capture
    const settled = async (expected = text): Promise<string | null> => {
      if (pasteComesAsKeys(session.engine)) {
        const landed = await pasteOnScreen(async () => {
          const now = await captureTerminal(id)
          return { draft: (await readScreen(launchBound(session, resolve(id)), now))?.pane.draft === true, screen: now }
        }, capture)
        if (!landed) console.warn(`[inject] ${sid(id)} the paste did not show in its composer in time; pressing Enter anyway`)
      }
      // A read that came back empty, or a composer caught between frames, is asked again for a moment
      // (a re-attach can blank one capture): only what is on screen holds the Enter back, never a
      // read that failed once. Still not read after that, it is held, as nothing says it is safe.
      for (let tries = 1; ; tries++) {
        // Read under the record as it now stands when it is the launch typed into, bound to its first
        // conversation since (sessionBinding.ts `launchBound`); under any other change, as typed, which
        // the reading's fence refuses.
        const capture = await captureTerminal(id)
        const now = resolve(id), read = launchBound(session, now)
        const next = await readScreen(read, capture)
        const shown = next ? next.messageHold : 'screen_unreadable'
        // The process typed into, or the one its launch started, once seen: a row that names another since shows another's box, whose
        // own dialog is told, and nothing else lets the Enter go (#6417).
        if (into && now) into.processIdentity = structuredClone(processTyped(into, now))
        const goes = !shown || shown === 'popup_open' || shown === 'draft_open'
        const before = goes && into && now && !sameProcess(into, now) ? 'screen_unreadable' : shown
        if (before === 'popup_open') return null
        if (!before) return null
        // A dialog opened over the box as it was typed, which says keys go into the box (#6173): the box holding this message
        // alone, its Enter goes in as before, as with it drawn as its label or capped over a box its engine's code read empty
        // before the paste (a draft it caps reads as none on the screen); with anything else there it is a person's draft.
        if (before === 'draft_open' && capture !== null) {
          const box = (await submission.read(read, capture, expected))?.box
          if (box === 'own' || (box === 'maybe' && typedOver !== null && (await submission.read(session, typedOver, text))?.box === 'empty')) return null
        }
        // In another conversation since, the agent's screen is never read as typed again: [left] looks at it next (#5757).
        const over = now?.agentId === read.agentId && now.sessionId !== read.sessionId
        if (over || !passingHold(before) || tries >= ENTER_CHECK_TRIES) {
          // The screen's size, never its rows: they hold the person's typed message and the transcript.
          const size = capture === null ? 'unread' : `${capture.split('\n').length} rows, ${capture.length} chars`
          console.warn(`[inject] ${sid(id)} Enter held · ${before} · screen ${size}`)
          return before
        }
        await new Promise((settle) => setTimeout(settle, ENTER_CHECK_RETRY_MS))
      }
    }
    /**
     * Presses the key the engine's own code names once the message's Enter is in, still under the lock its paste took. One
     * capture gives both what is open on the pane and the engine's answer, so a key goes only to a screen just read, and never
     * into a dialog. The message is written by now, and a throw would have it written again: it ends here.
     */
    async function pressNext(typed: RegisteredSession, idle: boolean): Promise<void> {
      const allowed = (): boolean => !stopped()
      let pressed: NextKey | 'none' = 'none'
      let looks = 0
      // Never the wall clock, which can be set back: the pane's lock is held all the while.
      const began = performance.now()
      try {
        while (allowed()) {
          const lookedAt = performance.now()
          const last = lookedAt - began >= NEXT_KEY_MS
          looks++
          const capture = await captureTerminal(id)
          const read = launchBound(typed, resolve(id))
          const open = capture === null ? undefined : (await readScreen(read, capture))?.messageHold
          // Undefined, no answer: the pane was not read, or something is open that would take the key.
          const key = open === null ? await submission.nextKey(read, capture!, text) : undefined
          if (key) {
            // The lease's check asks a probe that fails again for seconds. By then the person may have typed there, and the
            // key would send that too.
            const { dispatch } = await keyTerminalAction(id, TMUX_KEYS[key], () => allowed() && performance.now() - lookedAt < NEXT_KEY_FRESH_MS)
            if (dispatch !== 'not_started' && dispatch !== 'rejected') pressed = key
            break
          }
          // Idle before the paste, it has no turn to queue the message behind, so no row will come.
          if (last || (key === null && idle)) break
          await new Promise((settle) => setTimeout(settle, NEXT_KEY_LOOK_MS))
        }
        console.log(`[inject] ${sid(id)} next key · ${pressed} · looks=${looks} · ${Math.round(performance.now() - began)} ms`)
      } catch (error) {
        console.warn(`[inject] ${sid(id)} next key failed · ${errorKind(error)}`)
      }
    }
    // The one call in this file that types into a pane: a picture's path, a message's words, or the whole message.
    const submit = (typed: string, beforeEnter: () => Promise<string | null>, allowed: () => boolean, step?: Typing['at']) =>
      submitTerminalAction(id, typed, { beforeEnter, allowed, at: step })
    // A Stop is asked about last before the paste, and before the Enter: either would begin a turn behind it.
    const enter = async (expected?: string): Promise<string | null> => await settled(expected) ?? (stopped() ? 'stopped' : null)
    const goes = (): boolean => !stopped() && typing?.goes() !== false
    // A message's pictures (#6162) go in through this write's own call, keys, looks and guards (lib/messagePictures.ts);
    // what it lends asks this write's Stop guard itself, whatever `allowed` the lib passes. Part of it left in the box is never sent.
    const { result, part } = typing?.pictures ? await writePictured(typing.pictures, { text, typed: listShut(typing.pictures.words, policy?.opensList), settled: enter, goes, at,
        submit: (typed, beforeEnter, allowed, step) => submit(typed, beforeEnter, () => allowed() && goes(), step),
        quote: (path) => policy!.pictures!.quote(path), key: (key, allowed) => keyTerminalAction(id, key, () => allowed() && goes()),
        look: async (prompt) => {
          const now = await captureTerminal(id), read = launchBound(session, resolve(id))
          const [shown, reading] = now === null ? [] : await Promise.all([readScreen(read, now), submission.read(read, now, prompt).catch(() => null)])
          return { hold: shown?.messageHold ?? null, reading: reading ?? null }
        } }) : { result: await submit(listShut(text, policy?.opensList), () => enter(), goes, at), part: undefined }
    if (stopped() && result.dispatch === 'not_started') return terminalActionNotStarted(STOPPED_FIRST)
    if (enterWithheldReason(result)) left?.typed(launchBound(into ?? session, resolve(id)), part ?? text, { stopped: stopped(), partial: part !== undefined })
    if (asked && result.dispatch === 'executed') await pressNext(asked, screen.pane.idle)
    // What the box held goes with the message: its turn begins with those words (lib/sessionInput.ts `sentOver`).
    return result.state === 'succeeded' && policy && screen.pane.draft && capture !== null ? { ...result, over: capture } : result
  }
}

/**
 * [text] as it is typed: with one space after it when its end [opens] the engine's list of suggestions. The space is the pane's
 * alone: what is compared with the screen and the engine's record is the text as it was sent.
 */
function listShut(text: string, opens: RegExp | undefined): string {
  if (!opens) return text
  const content = submitContent(text)
  return opens.test(content) ? `${content} ` : text
}

/**
 * Clears the prompt a Stop put back from [session]'s box (#6252), under the pane's lock the message's write holds: its engine's
 * clear keys, each only right after a read of the box as exactly [replace]'s words with nothing open over it, within
 * [NEXT_KEY_FRESH_MS] of that read and while [replace] still may. Then the box is read again until it is drawn empty, for
 * [CLEARED_READS] reads at most. Null when the message goes on: the box empty, or nothing pressed, or a dialog open, which the
 * message's own read then finds as for any draft or dialog. Else why it does not: [STOPPED_FIRST] for a Stop meanwhile, the
 * pane's lease for a key typed meanwhile (asked again in a moment), [BOX_NOT_EMPTY] for what the box holds, which stays. Once
 * looked at, [replace] is [used]. The log says which step stopped it, with no word of the box.
 */
function backClearer({ readScreen, submission, captureTerminal, keyTerminalAction }: Pick<InputDeps, 'readScreen' | 'submission'>
  & Pick<InputDeps['terminal'], 'captureTerminal' | 'keyTerminalAction'>) {
  return async (id: string, session: RegisteredSession, replace: Replace, stopped: () => boolean): Promise<string | null> => {
    const { clearKeys: keys = [], clearKeyGapMs: gap = 0 } = submission.policy(session.engine) ?? {}
    if (!keys.length) return null
    /** The box as it reads now: `ours` only when it holds exactly the words, with nothing open over it. */
    const look = async (): Promise<{ at: number, box: 'ours' | 'empty' | 'open' | 'other' | 'unread' }> => {
      const capture = await captureTerminal(id)
      const at = performance.now()
      const screen = capture === null ? null : await readScreen(session, capture)
      if (capture === null || !screen) return { at, box: 'unread' }
      if (screen.messageHold !== null) return { at, box: 'open' }
      const reading = await submission.read(session, capture, replace.text).catch(() => null)
      const box = !reading || reading.box === 'unreadable' ? 'unread' : reading.box === 'empty' ? 'empty' : reading.exact === true ? 'ours' : 'other'
      return { at, box }
    }
    const said = (line: string): void => { console.log(`[inject] ${sid(id)} ${line}`) }
    /** What came between: a Stop, or a key on the computer. */
    const since = (): 'stopped' | 'typed' | null => stopped() ? 'stopped' : replace.still() ? null : 'typed'
    const refusal = (what: 'stopped' | 'typed' | null): string => what === 'stopped' ? STOPPED_FIRST : what === 'typed' ? TERMINAL_LEASE_REFUSED : BOX_NOT_EMPTY
    let seen = await look()
    if (seen.box !== 'ours') {
      said(`not replaced · ${seen.box === 'open' ? 'dialog open' : seen.box === 'unread' ? 'box unread' : 'not exact'}`)
      replace.used(false)
      return null
    }
    let pressed = false
    try {
      for (const [i, key] of keys.entries()) {
        if (i) {
          await new Promise((settle) => setTimeout(settle, gap))
          // Each key after the first on the box read again: one key leaves it as it was, a letter since is the person's, and
          // a box drawn empty already is cleared (on Claude Code another Escape opens its rewind list).
          seen = await look()
          if (seen.box === 'empty') break
          if (seen.box !== 'ours') {
            said(`not replaced · ${seen.box === 'open' ? 'dialog open' : seen.box === 'unread' ? 'box unread' : 'box changed'} between keys`)
            return seen.box === 'open' ? null : seen.box === 'unread' ? 'screen_unreadable' : BOX_NOT_EMPTY
          }
        }
        // A known limit: a letter typed within about 12 ms after an Escape is lost, as the terminal reads the two as one key
        // (Alt and the letter). Nothing here can see it.
        const fresh = (): boolean => !stopped() && performance.now() - seen.at < NEXT_KEY_FRESH_MS && replace.still()
        const { dispatch } = await keyTerminalAction(id, key, fresh)
        if (dispatch === 'not_started' || dispatch === 'rejected') {
          if (!pressed) return null
          const what = since()
          said(`not replaced · ${what ?? 'key refused'} between keys`)
          return refusal(what)
        }
        pressed = true
      }
      // Drawn empty a while after its last key (2.1.358: still full 3 ms after, empty by 54 ms): read again until it is, while it
      // still holds the words alone. Anything else there is the person's, and stops it at once.
      let { box } = seen.box === 'ours' ? await look() : seen
      for (let reads = 1; box === 'ours' && reads < CLEARED_READS; reads++) {
        await new Promise((settle) => setTimeout(settle, CLEARED_READ_MS))
        box = (await look()).box
      }
      // Gone from the box, the words are stopped for good: the messages they are of are told so.
      if (box === 'empty') replace.cleared()
      // A dialog open over it, Claude Code's rewind list say, the message's own read tells the person of, as of any
      // (lib/messageHolds.ts). The box empty, the paste goes into it as read, nothing having come since.
      const what = box === 'empty' ? since() : null
      said(box === 'empty' && !what ? 'replaced · box empty'
        : `not replaced · ${what ?? (box === 'open' ? 'dialog open' : box === 'unread' ? 'box unread' : 'box not empty')} after clear`)
      return box === 'open' || (box === 'empty' && !what) ? null : box === 'unread' ? 'screen_unreadable' : refusal(what)
    } finally {
      if (pressed) replace.used(true)
    }
  }
}

/** How often, and how many times, the box is read for it drawn empty after its clear keys: at once, then every 25 ms to 0.5 s. */
const CLEARED_READ_MS = 25
const CLEARED_READS = 21
/** How long the check before a message's Enter asks again after a read that says nothing: 3 s. */
const ENTER_CHECK_TRIES = 12
const ENTER_CHECK_RETRY_MS = 250
/** How often, and how long, the pane is looked at for the key after a message's Enter: its row was measured 10 to 60 ms after. */
const NEXT_KEY_LOOK_MS = 100
const NEXT_KEY_MS = 300
/** The oldest screen that key goes to: a look and its key took 0.15 to 0.25 s on a real agent. */
const NEXT_KEY_FRESH_MS = 1_000

/**
 * What holds a message from an OpenClaw pane as read: one the pane cannot send yet (Gateway not connected, history not
 * loaded, a run going) OpenClaw puts back in its input box, where nothing sends it. So it is typed only into a pane
 * ready with an empty box, its idle reading (engines/openclaw/runtimeProfile.ts), and waits for one (lib/sessionInput.ts).
 */
function openclawHold(session: RegisteredSession, screen: ScreenReading | null): string | null {
  return session.engine === 'openclaw' && !screen?.pane.idle ? OPENCLAW_NOT_READY : null
}

/**
 * What holds a pane's own command (OpenClaw's `/session`) from the pane as read: text in its input box, the person's or a
 * message OpenClaw refused, which the command's Enter would send with it, or a pane not read, which may hold some. Not
 * whether the pane can send a message: the command is what makes one whose history failed to load able to.
 */
function commandHold(_session: RegisteredSession, screen: ScreenReading | null, capture: string | null): string | null {
  return capture === null ? 'screen_unreadable' : screen?.pane.draft ? BOX_NOT_EMPTY : null
}

/**
 * What holds a delivery that is not Agent Messages' (the orchestrator's, the Device's, a reply's, an agent browser's notice)
 * from the pane as read: what holds an OpenClaw's message, then text in the box, a person's draft the delivery would be
 * typed into and sent with (#4843), or a pane not read, which may hold one. It waits for an empty box (lib/sessionInput.ts;
 * the Device's, core/deviceInput.ts).
 * A dialog says so itself, as for any message (`messageHold`): its rows read as text in the box. An engine that takes
 * typing mid-turn has its box read as Agent Messages' typed deliveries read it (`teamHold`), every row: its prompt row
 * alone missed a draft whose first row is empty, and a long one Claude Code caps (`↑ N more`) or lets outgrow the pane, its
 * prompt row gone (`team_waiting_idle`). Only its draft verdicts: its dialog one also reads Claude Code's `Starting MCP
 * servers` footer, under an empty box a message is typed into.
 */
function deliveryHold(submission: SubmissionReader) {
  return (session: RegisteredSession, screen: ScreenReading | null, capture: string | null): string | null => {
    if (openclawHold(session, screen)) return OPENCLAW_NOT_READY
    if (capture === null || !screen) return BOX_NOT_EMPTY
    const draft = screen.pane.draft || (submission.policy(session.engine)?.typesWhileBusy === true
      && (screen.teamHold === 'team_waiting_draft' || screen.teamHold === 'team_waiting_idle'
        // Claude Code's own wait for a limit's reset: typed there, a delivery would end that wait and run on the limited
        // account, as a teammate's message would (#5661).
        || screen.teamHold === 'team_waiting_limit'))
    return !screen.messageHold && draft ? BOX_NOT_EMPTY : null
  }
}

/**
 * What holds a person's message from an app that marks its puts from the pane as read (#6217): what holds an OpenClaw's, then
 * a draft read in the box, which the message would be typed into and sent with as one prompt (seen on real Claude Code, Codex
 * and agy, 9 of 9), unless it is exactly the app's own words or the record of the app's marked puts lets it in ([box]
 * `verdict`). Only a draft that was read, as a
 * delivery's test reads one: a box that can't be read, a screen whose prompt row wasn't found (`team_waiting_idle`) and Claude
 * Code's wait for its limit's reset send as before, the message typed into the box as it stands, and tell the record nothing.
 * A prompt row read empty starts the record again ([box] `emptied`), read in this lock as nothing else is typed. It waits
 * for an empty box (lib/sessionInput.ts), as a delivery does.
 */
function personHold(submission: SubmissionReader, box?: BoxPuts) {
  return async (session: RegisteredSession, screen: ScreenReading | null, capture: string | null): Promise<string | null> => {
    const openclaw = openclawHold(session, screen)
    if (openclaw || capture === null || !screen || screen.messageHold) return openclaw
    const draft = screen.pane.draft
      || (submission.policy(session.engine)?.typesWhileBusy === true && screen.teamHold === 'team_waiting_draft')
    // Empty only as a prompt row read so: not a pane whose prompt row wasn't found, nor a limit's wait.
    if (!draft) { if (boxEmpty(screen)) box?.emptied(); return null }
    // Exactly the app's own unsent or put-back words, read in this lock, whatever key put them back: nobody's draft, and the
    // message goes in with them (#6217); one letter more or less is a draft. Or the app's own puts alone, as the record has them.
    const reads = async (words: string): Promise<boolean> => (await submission.read(session, capture, words).catch(() => null))?.box === 'own'
    return await box?.verdict(reads) ? null : BOX_NOT_EMPTY
  }
}

/** What holds a typed delivery from the pane as read: the same draft and dialog checks as a person's own message. */
function paneHold(screen: ScreenReading | null): string | null {
  return screen ? screen.teamHold : 'team_waiting_unavailable'
}

/** The pane as a typed delivery's write first reads it (`beforeTeamWrite`), and what holds it there. Before the pane is read, an
 *  agent the short-turn guard holds: its deliveries are asked again every second. */
async function readTeamHold(deps: Pick<InputDeps, 'readScreen' | 'shortTurns' | 'terminal'>,
  session: RegisteredSession): Promise<{ capture: string | null; screen: ScreenReading | null; hold: string | null }> {
  if (deps.shortTurns?.holding(session.sessionId)) return { capture: null, screen: null, hold: 'team_waiting_control' }
  const capture = await deps.terminal.captureTerminal(session.agentId)
  const screen = await deps.readScreen(session, capture)
  return { capture, screen, hold: paneHold(screen) }
}

/** What `SessionInputController` is given: every write takes the device's pane lock first. */
export function sessionInputDeps(
  deps: InputDeps,
  deviceInput: () => Pick<AutonomousDeviceInput, 'legacyWrite'>,
  left: LeftInBox = leftInBox(deps),
): SessionInputDeps {
  const { resolve, terminal, deliveries, device, clients, agentIdFor, openTurn, emit, firstTask, lastTurn } = deps
  const { captureTerminal, validateTerminal, keyTerminalAction } = terminal
  const writeMessage = messageWriter(deps, left)
  const holdDelivery = deliveryHold(deps.submission)
  return {
    ...(deps.moveGate ? { moveGate: deps.moveGate } : {}),
    ...(deps.computerName ? { computerName: deps.computerName } : {}),
    ...(firstTask ? {
      untypeFirstTask: (id: string, text: string) => firstTask.untype(id, text),
      retypeFirstTask: async (id: string, text: string) => await firstTask.retype(id) === text,
      // The frame read starting from the row's typed task until now: the windows hear it no longer is. One the row keeps,
      // OpenClaw's store or the binding pass's bound settles (core/agents/bind.ts).
      onFirstTaskTaken: (id: string) => {
        void firstTask.taken(id).then((taken) => { if (taken) deps.sync?.(id) },
          (error: unknown) => console.error(`[agent] ${sid(id)} first task typed kept · ${errorKind(error)}`))
      },
    } : {}),
    ...(lastTurn ? { readLastPrompt: async (session: RegisteredSession) => (await lastTurn(session.sessionId))?.userMessage ?? null } : {}),
    readScreen: deps.readScreen,
    submission: deps.submission,
    boxBusy: (agentId) => deps.writesUnderWay?.(agentId) === true || deps.moveGate?.holding(agentId) === true,
    restop: deps.restop,
    drain: deps.drain,
    recordOpen: deps.sessionTurnOpen,
    getSession: (id) => resolve(id),
    onDelivery: (event) => {
      // One listener's failure is its own: its throw kept a stop from answering every message behind this one (#6058).
      try { device()?.delivery(event) } catch (error) {
        console.warn(`[inject] ${sid(event.sessionId)} delivery not told to the device · ${errorKind(error)}`)
      }
      deliveries.settled(event)
    },
    beforeTeamWrite: async (session) => {
      const { hold } = await readTeamHold(deps, session)
      // A teammate's own words, left there by a Stop or before a restart, are no draft: its write sends them, or reads the draft they became.
      return hold === 'team_waiting_draft' && left.opensToTeam(session.agentId) ? null : hold
    },
    validateRuntime: validateTerminal,
    terminalGone: terminal.terminalGone,
    // Under the pane's write lock, typed into a running turn (an OpenClaw's, only once it can send): a delivery and a person's
    // message from an app that marks its puts only into a box read empty in the lock, or holding only that app's puts (#4843,
    // #6217); an agent's first task and an older app's message into the box as it stands.
    inject: (id, text, holds, typing, box) => {
      const going = left.going(id)
      const hold = holds === 'delivery' ? holdDelivery : holds === 'person' ? personHold(deps.submission, box) : openclawHold
      return deviceInput().legacyWrite(id, () => writeMessage(id, text, hold, going, typing, box?.replace))
    },
    // [allowed] is asked with the pane read, before it is waited for, and again last, right before the paste and its Enter.
    injectCommand: (id, line, allowed) => {
      const going = left.going(id), goes = (): boolean => going() && allowed?.() !== false
      return deviceInput().legacyWrite(id, () => writeMessage(id, line,
        (session, screen, capture) => goes() ? commandHold(session, screen, capture) : STOPPED_FIRST, goes))
    },
    // An Agent Messages turn waits for a ready composer, and for its mailbox to still want it written.
    injectTeam: (id, text, deliveryId, typing) => {
      const going = left.going(id)
      return deviceInput().legacyWrite(id, async () => {
        if (!resolve(id)) return terminalActionNotStarted('team_waiting_unavailable')
        const written = await writeMessage(id, text, (_session, screen) =>
          deliveries.canWrite(deliveryId) ? paneHold(screen) : 'team_waiting_control', going, typing)
        // Behind words that only the person can send or clear, or that nothing reads, it goes back too: waited for here, it
        // would hold up the person's own next message, and nobody would be told.
        const behind = behindLeft(written)
        return behind && behind !== LEFT_IN_BOX ? terminalActionNotStarted('team_waiting_draft') : written
      })
    },
    sendKey: (id, key, allowed, ...scroll) => deviceInput().legacyWrite(id, () => keyTerminalAction(id, key, allowed, ...scroll)),
    left: {
      look: (agentId, enters) => deviceInput().legacyWrite(agentId, () => left.look(agentId, enters)),
      touch: (agentId) => left.touch(agentId),
      has: (agentId) => left.has(agentId),
      keep: (agentId, text, typedInto, entered) => left.keep(agentId, text, typedInto, entered),
      stop: (agentId) => left.stop(agentId),
      back: (session, texts, unsent) => left.back(session, texts, unsent),
      holds: (agentId, texts) => deviceInput().legacyWrite(agentId, () => left.holds(agentId, texts)),
      turnStarted: async (agentId, prompt) => {
        await left.turnStarted(agentId, prompt)
        if (left.has(agentId)) await deviceInput().legacyWrite(agentId, () => left.glance(agentId))
      },
      stopped: (agentId) => left.stopped(agentId),
      entered: (agentId) => left.entered(agentId),
      going: (agentId) => left.going(agentId),
      forget: (agentId) => left.forget(agentId),
    },
    capture: captureTerminal,
    engineStarting: (session) => deps.engineStarting?.(session.engine) ?? null,
    // The app hears that the message waits, and why: it shows the agent as starting until the message is typed or refused (`error`).
    onWaitChanged: (id) => deps.sync?.(id),
    onWaiting: (sessionId, reason) => {
      clients.send({ type: 'message_waiting', agentId: agentIdFor(sessionId), dbSessionId: sessionId, payload: { reason } })
    },
    // A message that could not be delivered: the app that sent it is told. Not the devices: theirs is a turn's error card,
    // and the turn runs on (a message not seen submitted mid-turn) or never began; a turn that ends in error tells them
    // itself (announceTurnAborted). Told as one, the dial drew the turn's good end as failed (#5493).
    onError: (sessionId, message) => {
      clients.send({ type: 'error', agentId: agentIdFor(sessionId), dbSessionId: sessionId, payload: { message } })
    },
    // Command Code writes its transcript only once the turn is OVER, so a turn that calls no tool has
    // nothing to announce it: measured on 1.28.4, "hi" produced turn_started and turn_ended 1ms apart
    // and neither web nor device ever showed the agent working. Our own paste is the one moment a turn
    // is known to have started — and the only one that also knows the text.
    onSubmitted: (id, content) => {
      // `id` is whatever the caller addressed the agent by — in the inject path it is the AGENT id, not
      // the session id, and the normalizer map is keyed by session. Resolve before looking anything up.
      const session = resolve(id)
      // OpenClaw draws the run at once (`sending`), and its first row comes only when its Gateway writes it, 15-45 s on a
      // slow one: until then nothing else tells the agent's frame it works, and `ps` read it idle.
      if (session?.engine === 'openclaw' && session.sessionId) deps.sending?.(session.sessionId)
      if (session?.engine !== 'commandcode' || !session.sessionId) return
      const sessionId = session.sessionId
      void openTurn(sessionId, content).then(events => { if (events.length) emit(sessionId, events) })
    },
  }
}

/** What `AutonomousDeviceInput` is given: the terminal directly, and the controller for queued input. */
export function deviceInputDeps(
  deps: InputDeps,
  input: () => Pick<SessionInputController, 'acquireControl' | 'submit' | 'cancelDelivery'>,
  left: LeftInBox = leftInBox(deps),
): DeviceInputDeps {
  const { resolve, byAgent, terminal, device } = deps
  const { captureTerminal, validateTerminal, keyTerminalAction } = terminal
  const writeMessage = messageWriter(deps, left)
  return {
    getSession: id => resolve(id),
    validateRuntime: validateTerminal,
    // The Device holds the pane's write lock itself while it writes, and types only into an empty box, as a delivery does.
    inject: (id, text, at) => writeMessage(id, text, deliveryHold(deps.submission), undefined, { goes: () => true, at }),
    sendKey: keyTerminalAction,
    left: { look: (agentId) => left.look(agentId), keep: (agentId, text, typedInto) => left.keep(agentId, text, typedInto), has: (agentId) => left.has(agentId), stopped: (agentId) => left.stopped(agentId), going: (agentId) => left.going(agentId) },
    capture: captureTerminal,
    submission: deps.submission,
    // Whatever a message is not typed into, the Device's waits for it to close, rather than be refused.
    isAwaitingUser: async session => {
      const pane = await captureTerminal(session.agentId)
      const screen = await deps.readScreen(session, pane)
      return pane === null || !screen || screen.messageHold !== null
    },
    asking: async session => {
      const pane = await captureTerminal(session.agentId)
      const hold = pane === null ? null : (await deps.readScreen(session, pane))?.messageHold
      return hold === 'permission_open' || hold === 'question_open' || hold === 'scrolled_open'
    },
    acquireControl: id => input().acquireControl(id, { duringTurn: true }),
    legacySubmit: (id, text, deliveryId) => input().submit(id, text, deliveryId),
    legacyCancel: id => input().cancelDelivery(id),
    onDelivery: event => device()?.delivery(event),
    onDispatch: (id, deliveryId, text) => device()?.inputDispatched(id, deliveryId, text, byAgent(id)?.sessionId),
    onInputStatus: event => device()?.inputStatus(event),
    onForget: id => device()?.agentGone(id),
  }
}

export function createInput(deps: InputDeps) {
  const { resolve, terminal: { pinTerminalControl } } = deps
  const left = leftInBox(deps)
  const inputDeps = sessionInputDeps(deps, () => deviceInput, left)
  const input: SessionInputController = new SessionInputController(inputDeps)
  const deviceInput: AutonomousDeviceInput = new AutonomousDeviceInput(deviceInputDeps(deps, () => input, left))
  const acquireTerminalControl = (id: string, opts?: { forAnswer?: boolean }): (() => void) | null => {
    const agentId = resolve(id)?.agentId ?? id
    // Not while a client's keys hold the pane alone (`agent_keys`): a question's answer or the picker's keys would land
    // between them, and their own keys would go through the lease pinned here, and a failed one undo it.
    if (deviceInput.paneHeld(agentId)) return null
    const releaseInput = input.acquireControl(agentId, opts)
    if (!releaseInput) return null
    let releaseTerminal: (() => void) | null
    try { releaseTerminal = pinTerminalControl(agentId) } catch (error) {
      // Kept, it would refuse every answer to this pane until the daemon restarts.
      releaseInput()
      throw error
    }
    if (!releaseTerminal) {
      releaseInput()
      return null
    }
    return () => {
      releaseTerminal()
      releaseInput()
    }
  }
  /** Whether a message, a Device's write or a client's keys are on their way into [agentId]'s pane, or a caller holds it. */
  const underWay = (agentId: string): boolean => deviceInput.paneHeld(agentId) || input.underWay(agentId)
  // A held delivery is retried by the backend every second; it is the same message, so the receive is
  // logged once per delivery id instead of once per attempt. Bounded: an id that has scrolled out is
  // logged again rather than remembered for the life of the daemon.
  const loggedDeliveries = new Set<string>()
  const firstReceipt = (deliveryId: string | undefined): boolean => {
    if (!deliveryId) return true
    if (loggedDeliveries.has(deliveryId)) return false
    loggedDeliveries.add(deliveryId)
    if (loggedDeliveries.size > 256) {
      // Above 256 entries the set always has a first one; the type says `undefined` because an empty set has none.
      loggedDeliveries.delete(loggedDeliveries.values().next().value!)
    }
    return true
  }
  const terminalMessages = createTerminalMessages(deps, { take: (id, receipt) => input.take(id, receipt), error: inputDeps.onError,
    alone: (id, until, write) => deviceInput.exclusiveWrite(id, until, write) })
  /** [seen]: the engine a person's `message` frame says its sender saw there. No other words are typed into a plain Terminal.
   *  [from]: the app that sent it, when it marks its own puts, or null for an app's message that marks none
   *  (`createMessageRequest`); absent for the core's own words. [pictures]: the paths of the pictures it carries
   *  ([checkedPictures]), which go before its words or none of it goes. */
  const submitAgent = (id: string, content: string, deliveryId?: string, receipt?: MessageReceipt, seen?: AgentEngine,
    from?: PutsFrom | null, pictures?: readonly string[] | null): void => {
    const record = resolve(id)
    const sessionId = record?.sessionId ?? id
    const engine = record?.engine ?? 'claude'
    // Whole, or not at all: a guest's agent runs as another OS user, who cannot read the owner's kept files.
    if (pictures !== undefined && (!pictures || record?.guest || !deps.submission.policy(engine)?.pictures)) {
      console.warn(`[msg] ${sid(sessionId)} pictures refused · ${!pictures ? 'paths' : record?.guest ? 'guest' : 'engine'}`)
      const words = pictures && !record?.guest ? pictureNotTakenText(engine) : NOT_DELIVERED
      receipt?.('paste_failed', words); inputDeps.onError(sessionId, words); return
    }
    // The backend prepends `/goal ` or `/loop ` without knowing the engine (on the routed path it has
    // not picked an agent yet when the mode is chosen). This is the one place that always knows, so the
    // per-engine adaptation happens here — an unknown slash command would otherwise land as a visible
    // error in the user's terminal instead of running their turn.
    const adapted = adaptSlashCommand(content, engine)
    const log = firstReceipt(deliveryId)
    if (log && adapted !== content) {
      console.log(`[msg] ${sid(sessionId)} slash-command adapted for engine=${engine}`)
    }
    if (log) console.log(`[msg] ${sid(sessionId)} recv · engine=${engine} · bytes=${Buffer.byteLength(adapted, 'utf8')}`)
    const target = record?.agentId ?? sessionId
    if (seen && isTerminalEngine(engine)) terminalMessages.send(target, adapted, seen, receipt)
    else if (pictures) input.submit(target, withPictures(pictures.length, adapted), deliveryId, receipt, from, { files: pictures, words: adapted })
    else input.submit(target, adapted, deliveryId, receipt, from)
  }
  /** Tells the apps what became of the message [messageId] sent to [target], where `onError` tells them why it did not go. */
  const told = (target: string, messageId: unknown): TellOutcome => {
    const id = resolve(target)?.agentId ?? target
    return (state, words, asked) => {
      const open = asked && deps.openRequestId?.(id)
      deps.clients.send({ type: 'message_outcome', agentId: deps.agentIdFor(id), dbSessionId: id,
        payload: { messageId, state, ...(words ? { message: words } : {}), ...(asked ? { question: open ? { id: open } : {} } : {}) } })
    }
  }
  const messageRequest = createMessageRequest((id, content, receipt, seen, from, pictures) => submitAgent(id, content, undefined, receipt, seen, from, pictures), deps.typed, told)
  /** What the daemon does first as it stops or restarts for an update: every message that waits is answered, an agent's and a
   *  Terminal's, and none is typed after (#6058). */
  const answerWaiting = async (): Promise<void> => {
    await Promise.all([input.answerWaiting(), terminalMessages.answerWaiting()])
    left.end()
  }
  return { input, deviceInput, acquireTerminalControl, underWay, submitAgent, messageRequest, told, answerWaiting }
}

/** What an app is told of its message (#6057): `refused`, nothing of it was typed; `in_prompt`, typed, and still in the agent's
 *  own prompt; `unknown`, typed, and not seen taken; `stopped`, after it was sent, its words a Stop put back cleared (#6252). */
export type OutcomeState = 'sent' | 'refused' | 'in_prompt' | 'unknown' | 'cancelled' | 'stopped'
/** `waiting` ends nothing: why it waits, told before its ending. [asked]: refused for an open permission or question, which the
 *  app is told by its id (`question`), so that the line goes when that one closes (#6124). */
export type TellOutcome = (state: OutcomeState | 'waiting', words?: string, asked?: true) => void

/** Where the controller tells the app nothing else first ([MessageReceipt.became]). */
const OUTCOME_STATES: Record<MessageOutcome, OutcomeState> = {
  started: 'sent', taken: 'sent',
  agent_gone: 'refused', runtime_gone: 'refused', held: 'refused', not_submitted: 'refused', paste_failed: 'refused',
  queue_full: 'refused', queue_expired: 'refused', invalid: 'refused',
  withheld: 'in_prompt', ambiguous: 'unknown', prompt_mismatch: 'unknown', turn_ended: 'unknown', cancelled: 'cancelled',
}
const NOT_DELIVERED = 'The message could not be delivered to the agent.'
const SHELL_ENDED = 'Not sent: this terminal has ended. Open a new one.'
const agentEnded = (engine: AgentEngine): string => `Not sent: ${engineName(engine)} has ended, and this is a terminal now. Sent again, your message runs as a command.`
const MESSAGE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** [usage] itself without a UUID in [messageId]; else a receipt that tells the apps once and [usage] as before. */
export function outcomeReceipt(tell: TellOutcome, messageId: unknown, usage?: MessageReceipt): MessageReceipt | undefined {
  if (typeof messageId !== 'string' || !MESSAGE_ID.test(messageId)) return usage
  let told = false
  return Object.assign((outcome: MessageOutcome, words?: string, asked?: true): void => {
    // A count that fails is its own loss. `invalid` never reached the controller, which has the words for the rest.
    try { usage?.(outcome) } finally { if (!told) tell(OUTCOME_STATES[outcome], outcome === 'invalid' ? NOT_DELIVERED : words, asked) }
  }, { id: messageId, waits: (words: string) => tell('waiting', words), became: (state: OutcomeState, words?: string) => { told = true; tell(state, words) } })
}

/**
 * A `message` for a cloud harness, which has no pane: its words go to its service, and what that answers is what became of it.
 * False: not a cloud harness's. It is counted as nothing, as before.
 */
export function createCloudMessage({ owns, deliver, take, told }: {
  owns(id: string): boolean
  /** Null only for an id it does not own. Never rejects. */
  deliver(id: string, text: string): Promise<CloudResult> | null
  take: SessionInputController['take']
  told(target: string, messageId: unknown): TellOutcome
}) {
  return (payload: Record<string, unknown>): boolean => {
    const target = typeof payload.agentId === 'string' ? payload.agentId : typeof payload.sessionId === 'string' ? payload.sessionId : ''
    if (!owns(target)) return false
    const receipt = take(target, outcomeReceipt(told(target, payload.messageId), payload.messageId))
    if (receipt === null) return true
    // Its words alone would be half a message with pictures: it has no box to paste them into.
    if (payload.pictures !== undefined) { receipt?.('paste_failed', NOT_DELIVERED); return true }
    const answer = deliver(target, typeof payload.content === 'string' ? payload.content : '')!
    if (receipt) void answer.then((result) => {
      if (result.ok) receipt('taken')
      // Off, or slower than the core or its service waits: it may have taken it, so its "Try again" is not said.
      else if (result.error === 'SERVICE_UNAVAILABLE' || result.error === 'UNREACHABLE') receipt('ambiguous', NOT_CONFIRMED)
      else receipt('paste_failed', result.detail ?? NOT_DELIVERED)
    })
    return true
  }
}

/** One not answered yet. [writing]: the pane is its own. [step]: how far it got there. [end] answers it, once. */
interface TerminalMessage { writing?: true; step: SubmitStep; done?: Promise<void>; end(outcome: MessageOutcome, words?: string): void }

/**
 * A person's message to a plain Terminal: typed as a paste by hand is, then one Enter, and nothing after it (#6067). No engine
 * there says it took a message, so the controller, which presses Enter again for one it sees nothing take, answered a running
 * command's questions with an empty line. Anything else sent to a Terminal still finds no engine there, and is refused.
 *
 * It has the pane alone, in its place from the moment it comes, so one sent right behind it is typed after it, and it waits as
 * long as a client's keys do ([KEYS_WAIT_MS]), or for the pane its Terminal ends on while that changes host.
 *
 * As the daemon stops, each not answered yet is answered once, as an agent's is (lib/sessionInput.ts `answerWaiting`).
 */
function createTerminalMessages(deps: InputDeps, { take, alone, error }: {
  take: SessionInputController['take']
  alone: KeyRequestDeps['alone']
  error(agentId: string, words: string): void
}) {
  const line = paneLine()
  const waiting = new Set<TerminalMessage>()
  let stopping = false, answered = false
  const write = async (agentId: string, text: string, at: Typing['at']): Promise<[MessageOutcome, string?]> => {
    const type = await deps.terminal.terminalShell(agentId)
    const result = typeof type === 'string' ? terminalActionNotStarted(type) : await messageWriter({ ...deps,
      // A shell's screen reads as no dialog when it was not read at all: nothing says the Enter would not answer one.
      readScreen: async (session, capture) => capture === null ? null : deps.readScreen(session, capture),
      terminal: { ...deps.terminal, validateTerminal: async () => true, submitTerminalAction: (_id, words, options) => type(words, options) },
    })(agentId, text, undefined, undefined, { goes: () => !answered, at })
    if (result.state === 'succeeded') return ['taken']
    const typed = result.dispatch === 'possibly_executed', engine = deps.resolve(agentId)?.engine
    if (!engine) return [typed ? 'ambiguous' : 'agent_gone', GONE]
    if (type === 'ended') return ['runtime_gone', SHELL_ENDED]
    const hold = enterWithheldReason(result) ?? result.reason
    // A known limit, as in sessionInput.ts finishTyped: typed with its screen unreadable, it is told it waits, never `unknown` (#6110).
    if (isMessageHold(hold)) return typed ? ['withheld', messageWithheldText(engine, hold)] : ['held', messageHoldText(engine, hold)]
    return typed ? ['ambiguous', NOT_CONFIRMED] : ['paste_failed', NOT_DELIVERED]
  }
  const send = (agentId: string, text: string, seen: AgentEngine, receipt?: MessageReceipt): void => {
    const said = take(agentId, receipt)
    if (said === null) return
    const end = (outcome: MessageOutcome, words?: string): void => {
      // Once: what still comes of one the stop answered is nobody's.
      if (!waiting.delete(message)) return
      console.log(`[inject] ${sid(agentId)} to its shell · ${outcome}`)
      said?.(outcome, words)
      if (words) error(agentId, words)
    }
    const message: TerminalMessage = { end, step: 'waiting' }
    waiting.add(message)
    // Its row becomes a Terminal's as an agent ends: words meant for it would run in the shell.
    if (!isTerminalEngine(seen)) { end('runtime_gone', agentEnded(seen)); return }
    if (stopping) { end('held', HOLD_REFUSAL_TEXT.restarting); return }
    if (!line.join(agentId)) { end('queue_full', QUEUE_FULL); return }
    const type = async (): Promise<[MessageOutcome, string?] | null> => {
      if (!waiting.has(message)) return null
      message.writing = true
      return write(agentId, text, (step) => { message.step = step })
    }
    const deliver = (): Promise<void> => message.done = (async () => {
      const done = await alone(agentId, Date.now() + KEYS_WAIT_MS, type)
        // Thrown on its way, it may have been typed before.
        .catch((thrown: unknown): [MessageOutcome, string] => {
          console.error(`[inject] ${sid(agentId)} to its shell · ${errorKind(thrown)}`)
          return ['ambiguous', NOT_CONFIRMED]
        })
      line.leave(agentId)
      end(...done ?? ['paste_failed', NOT_DELIVERED])
    })()
    if (!deps.moveGate) { void deliver(); return }
    deps.moveGate.enqueue(agentId, deliver, (why) => {
      line.leave(agentId)
      end(why === 'stopped' ? 'runtime_gone' : 'held', HOLD_REFUSAL_TEXT[why])
    })
  }
  const answerWaiting = async (): Promise<void> => {
    stopping = true
    for (const message of [...waiting]) if (!message.writing) message.end('held', HOLD_REFUSAL_TEXT.restarting)
    if (!waiting.size) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([Promise.all([...waiting].map((message) => message.done)), new Promise((late) => { timer = setTimeout(late, ANSWER_WITHIN_MS) })])
    clearTimeout(timer)
    // Still being typed when its answer is due, it goes no further, and is what its last step says.
    answered = true
    for (const { end, step } of [...waiting]) {
      if (step === 'waiting') end('held', HOLD_REFUSAL_TEXT.restarting)
      else if (step === 'pasted') end('withheld', messageStillWaitsText('terminal'))
      else end('ambiguous', NOT_CONFIRMED)
    }
  }
  return { send, answerWaiting }
}

/**
 * Takes a `message` frame: text a person typed for an agent, into its pane. Nothing is answered but what became of one that
 * carries a `messageId` (`message_outcome`): the transcript lines the text produces drive the turn back to every window
 * (mirror-all), with no synthetic events here. A `tabId` an older window still sends is not read.
 * `engine` is what its sender saw in that pane, as `agent_keys` has it. Only a plain Terminal's row asks for it: one no engine
 * here goes by, or none (an older app, a guest's chat), is refused there as before a Terminal took any message.
 *
 * Moved verbatim out of the socket's request switch (docs/design/2026-10-03-harnessd.md).
 */
export function createMessageRequest(submit: (id: string, content: string, receipt?: MessageReceipt, seen?: AgentEngine, from?: PutsFrom | null,
  pictures?: readonly string[] | null) => void, typed?: (id: string) => void, told?: (target: string, messageId: unknown) => TellOutcome) {
  // [usage]: what became of it, for the request's measurement (lib/sessionInput.ts `MessageReceipt`). [client]: its
  // sender's key (backendSocket.ts `clientKey`).
  return (payload: Record<string, unknown>, usage?: MessageReceipt, client: string | null = null): void => {
    const content = (payload.content as string | undefined) ?? '', pictures = checkedPictures(payload.pictures)
    const target = (payload.agentId as string | undefined) || (payload.sessionId as string | undefined)
    const receipt = told ? outcomeReceipt(told(target ?? '', payload.messageId), payload.messageId, usage) : usage
    // Pictures alone are a whole message, their marks; bad ones are refused whole.
    if ((!content && pictures === undefined) || !target) { receipt?.('invalid'); return }
    // A `message` frame is a person's: the windows' and the phone's composer. Agents and experiments deliver theirs
    // under a delivery id (`turns.deliver`), which never comes this way.
    typed?.(target)
    // Only an app that marks its own puts is weighed against them (#6217); any other value is an older app's silence, null:
    // an app's message all the same, counted as one (lib/sessionInput.ts `submit`).
    const from = payload.marksPuts === true ? { client } : null
    // From the relay this is only reached sealed: text typed into an agent is never taken from the relay
    // in the clear.
    const seen = ENGINES.find((engine) => engine === payload.engine)
    if (pictures !== undefined) submit(target, content, receipt, seen, from, pictures)
    else submit(target, content, receipt, seen, from)
  }
}

/** A message's pictures: the paths the gateway checked and kept, which only it sends (backendSocket.ts drops a window's). Up to ten
 *  absolute paths of 4 KB each with no control character; null for anything else there, which refuses the whole message. */
const checkedPictures = (value: unknown): readonly string[] | null | undefined => value === undefined ? undefined
  : Array.isArray(value) && value.length > 0 && value.length <= 10 && value.every((path) => typeof path === 'string' && isAbsolute(path)
    && !/\p{Cc}/u.test(path) && Buffer.byteLength(path) <= 4096) ? value : null

/** The most keys one request presses: the most one `harness keys` command sends. */
const KEYS_PER_REQUEST = 16
/** The most requests waiting for one pane, the one pressing included: one more is refused at once, never held. */
const KEYS_WAITING_PER_PANE = 8
/** The longest a request waits for its pane, from when it came, when its sender's own deadline is not sooner: pressed after
 *  its sender gave up, its keys would land on whatever the pane shows by then, and a Device write can hold a pane for good.
 *  Shorter than its first client gives the door to answer (Agent Messages' 10 s), so the answer is heard. */
const KEYS_WAIT_MS = 8_000
/** Who waits for each pane, the one writing included. A pane's count goes once the last of them leaves. */
function paneLine() {
  const waiting = new Map<string, number>()
  return {
    /** Whether there was room. */
    join(agentId: string): boolean {
      const before = waiting.get(agentId) ?? 0
      if (before >= KEYS_WAITING_PER_PANE) return false
      waiting.set(agentId, before + 1)
      return true
    },
    leave(agentId: string): void {
      const left = waiting.get(agentId)! - 1
      if (left === 0) waiting.delete(agentId)
      else waiting.set(agentId, left)
    },
  }
}
/** An agent id as the registry makes them; anything else is refused before it is looked up. */
const AGENT_ID = /^[A-Za-z0-9_-]{1,160}$/

export interface KeyRequestDeps {
  /** The agent's record as it is now (the registry's `byAgent`): asked as a request comes, and again once it has the pane. */
  resolve(agentId: string): RegisteredSession | undefined
  /** Whether a caller holds the pane (`SessionInputController.controlHeld`): a question being answered, the model picker. */
  held(agentId: string): boolean
  /** The gate a move holds the agent's input in while it changes host (`lib/hostMove/gate.ts`), the one `acquireControl` asks. */
  moveGate: Pick<MoveGate, 'holding' | 'touch'>
  /** One key by its tmux name, under the pane's control lease (`terminals/control.ts` `keyTerminalAction`). */
  key(agentId: string, key: string): Promise<TerminalActionResult>
  /** The pane alone until [write] ends (`deviceInput.ts` `exclusiveWrite`), or null when it was not free by [until]. */
  alone<T>(agentId: string, until: number, write: () => Promise<T>): Promise<T | null>
  /** Keys go into [agentId]'s box: no app's put, so an app's next message waits for what they typed
   *  (`SessionInputController.personTyped`). */
  typed(agentId: string): void
}

type KeyCode = 'INVALID_REQUEST' | 'AGENT_NOT_FOUND' | 'AGENT_CHANGED' | 'PANE_BUSY' | 'KEY_NOT_TAKEN'
type KeyAnswer =
  | { ok: true; pressed: number }
  | { ok: false; code: KeyCode; pressed: number; key?: string; possibly?: true }

const refused = (code: KeyCode): KeyAnswer => ({ ok: false, code, pressed: 0 })

/**
 * Answers `agent_keys`: 1 to 16 keys, by their tmux names (`LEGACY_KEYS`: `Enter`, `Escape`, `C-c`, `2`), pressed in
 * order in one agent's pane, for a client of the local API: `{ ok: true, pressed }`, or `{ ok: false, code, pressed }`.
 * The first key the terminal does not take ends the request, the rest unpressed: the answer names it, how many went in
 * before it, and whether it may have gone in itself (`possibly`), so its client never presses it again as one not taken.
 * A request may name the engine its sender saw (`engine`): the same harness is the same agent id running the same engine,
 * and another is `AGENT_CHANGED`, as is an agent gone while the request waited.
 *
 * In the core, though Agent Messages (a harness unsticking another of the account's, #4886) is its first and only client: a key is
 * input, the core's own work, and only the core presses one with its guards, the control lease and the pane's write
 * lock. So it is one door for every client, never a list of components: the exception to the core audit's rule 5, for
 * input (docs/design/2026-11-12-core-audit.md section 5; the repo owner, 2026-12-08). Who may press which keys in whose
 * pane is the client's to decide; the core bounds only what one request may do.
 *
 * The whole request has the pane alone: its keys are one gesture (`Down Enter` picks an option), and a message's paste
 * between them would land in the dialog, or their Enter in the message's composer. So the keys wait for every write in the
 * pane to end, and every write that comes while they press, a Device's, a message's, its retry's or another request's,
 * waits for them (#4886's review reproduced `paste, C-c, Down, Enter, Enter` under the lock every write takes, which runs
 * them side by side). A caller holding the pane (a question being answered, the model picker) presses keys of its own
 * under a lease it pinned, which no request may use or lose for it: the request is refused (`PANE_BUSY`), and none takes
 * the pane while a request presses (`createInput` `acquireTerminalControl`). A request waits for its pane until its
 * sender's deadline (`deadlineMs`, epoch ms) or KEYS_WAIT_MS, whichever is sooner, then is refused, nothing pressed.
 */
export function createKeyRequest({ resolve, held, moveGate, key, alone, typed }: KeyRequestDeps) {
  const line = paneLine()
  const pressAll = async (agentId: string, keys: string[], engine: string | undefined): Promise<[KeyAnswer, string?]> => {
    // The agent may have stopped, or another engine taken its pane, while this waited.
    const session = resolve(agentId)
    if (!session || (engine !== undefined && session.engine !== engine)) return [refused('AGENT_CHANGED')]
    if (held(agentId)) return [refused('PANE_BUSY'), '· control held']
    for (const [pressed, name] of keys.entries()) {
      // Not while the agent changes host: the key would land in the pane being replaced. Asked before each key, as a move
      // may begin between two; counted as in use, as `acquireControl` counts it, which gives back a move not yet stopping
      // the engine. Before the first key it is a busy pane, asked again; after one, the rest are keys not taken.
      if (moveGate.holding(agentId)) {
        moveGate.touch(agentId)
        if (pressed === 0) return [refused('PANE_BUSY'), '· moving']
        return [{ ok: false, code: 'KEY_NOT_TAKEN', pressed, key: name }, `after ${pressed} · moving`]
      }
      let why: string, possibly: boolean
      if (pressed === 0) typed(agentId)
      try {
        const result = await key(agentId, name)
        if (result.state === 'succeeded') continue
        why = result.dispatch
        possibly = result.dispatch === 'possibly_executed'
      } catch (error) {
        // Thrown on its way, the key may have reached the pane before.
        why = errorKind(error)
        possibly = true
      }
      // Nothing after it is pressed on a guess.
      return [{ ok: false, code: 'KEY_NOT_TAKEN', pressed, key: name, ...(possibly ? { possibly: true as const } : {}) }, `after ${pressed} · ${why}`]
    }
    return [{ ok: true, pressed: keys.length }]
  }
  return (payload: Record<string, unknown>, answer: (result: Record<string, unknown>) => void): void => {
    const { agentId, keys, engine, deadlineMs } = payload
    const named = typeof agentId === 'string' && AGENT_ID.test(agentId)
    const finish = (result: KeyAnswer, why?: string): void => {
      // How many keys and what came of them, never a key or the agent's whole id.
      const outcome = result.ok ? 'ok' : result.code
      console.log(`[keys] ${named ? sid(agentId) : '-'} ${Array.isArray(keys) ? keys.length : 0} keys · ${outcome}${why ? ` ${why}` : ''}`)
      answer(result)
    }
    if (!named || !Array.isArray(keys) || keys.length < 1 || keys.length > KEYS_PER_REQUEST
      || !keys.every((name) => typeof name === 'string' && terminalLogicalKey(name) !== null)
      || (engine !== undefined && typeof engine !== 'string')
      || (deadlineMs !== undefined && !(typeof deadlineMs === 'number' && Number.isFinite(deadlineMs)))) {
      finish(refused('INVALID_REQUEST'))
      return
    }
    const session = resolve(agentId)
    if (!session) { finish(refused('AGENT_NOT_FOUND')); return }
    if (engine !== undefined && session.engine !== engine) { finish(refused('AGENT_CHANGED')); return }
    if (!line.join(agentId)) { finish(refused('PANE_BUSY')); return }
    const until = Math.min(deadlineMs ?? Infinity, Date.now() + KEYS_WAIT_MS)
    // Never rejects: a key that throws is a key not taken. So one request's failure never holds the pane's count.
    void alone(agentId, until, () => pressAll(agentId, keys, engine)).then((done) => {
      line.leave(agentId)
      if (done) finish(...done)
      else finish(refused('PANE_BUSY'), '· not free in time')
    })
  }
}

export type Input = ReturnType<typeof createInput>
