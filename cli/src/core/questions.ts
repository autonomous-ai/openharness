/**
 * Questions: an agent asking the person something (AskUserQuestion, a permission dialog). The watcher
 * spots a dialog in the pane and puts it in front of the dial and the window on this computer; an answer
 * from any of them is keyed back into the pane; a dialog answered anywhere, or by hand, is closed on
 * every client down the same paths it was opened on.
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 6: docs/design/2026-10-03-harnessd.md).
 * The socket's two handlers stay bound there: `answer` (question_response) and `monitorActivity`.
 */
import { AskQuestionController, CAPTURE_LINES, QuestionWatcher, type HookQuestion, type QuestionAnswerPayload, type QuestionAnswerResult, type QueuedQuestion } from '../lib/questionController.js'
import type { AutonomousDeviceInput } from './deviceInput.js'
import { sid } from '../lib/log.js'
import { DIALOG_LINES } from '../lib/dialogLines.js'
import type { RegisteredSession } from '../lib/registry.js'
import type { LiveState } from '../engines/facets/live.js'
import type { QuestionView } from '../engines/facets/screen.js'
import { besideRecord } from '../engines/kit/questionPane.js'
import { readerEngine } from '../engines/worker/protocol.js'
import type { TerminalControl } from './terminals/control.js'

type Frame = { type: string; agentId?: string; dbSessionId?: string; payload: Record<string, unknown> }

/** At most this long an answer, or a card not told yet, waits for its engine's record to be read to its end: its yes is the
 *  computer's after. */
const RECORD_MS = 1000

export interface QuestionDeps {
  questionControlFor: import('../lib/questionControl.js').QuestionControlFor
  /** One read of the pane: the answer drive takes its question, the watcher the dialog too (#5479). */
  readQuestion: import('../lib/questionController.js').QuestionWatcherDeps['readPane']
  resolve: (id: string) => RegisteredSession | undefined
  terminal: Pick<TerminalControl, 'captureSized' | 'submitTerminal' | 'keyTerminal'>
  /** Holds a pane, queue and terminal both, for the whole multi-step answer (Input.acquireTerminalControl). */
  acquireTerminalControl: (id: string, opts?: { forAnswer?: boolean }) => (() => void) | null
  /** The dial (`sendCommander`), the windows on this computer (`sendLocal`) and the owner's apps away from
   *  this desk, over the relay (`sendRemote`: every one, or the one named). */
  clients: { sendCommander(frame: Frame): void; sendLocal(frame: Frame): void; sendRemote(frame: Frame, connId?: string): void }
  agentIdFor: (sessionId: string) => string
  sessionTurnOpen: (sessionId: string) => boolean
  /** The live reader of a session's transcript, once it is attached (core/transcripts/normalizers.ts). */
  liveTurn: (sessionId: string) => Pick<LiveState, 'engine' | 'snapshot'> | undefined
  /** Reads a session's record, and says whether that is to its end (Watcher.caughtUp). */
  caughtUp: (sessionId: string) => Promise<boolean>
  /** Whether anyone could answer right now: a device watching, a window on this computer, or an app away. */
  someoneCanAnswer: () => boolean
  /** Whether an agent's `harness wait` or `watch` follows [agentId] by what is pushed it (core/toolWatches.ts). */
  followedByTool: (agentId: string) => boolean
  deviceInput: Pick<AutonomousDeviceInput, 'setUserAction'>
  /** The person is no longer waited on there: a question closed, or the pane read clear after a wait hook
   *  (core/turns/turnHooks.ts). */
  waitOver: (sessionId: string) => void
}

export function createQuestions({
  questionControlFor, readQuestion, resolve, terminal, acquireTerminalControl, clients, agentIdFor, sessionTurnOpen, liveTurn, caughtUp, someoneCanAnswer, followedByTool, deviceInput,
  waitOver,
}: QuestionDeps) {
  const { captureSized, submitTerminal, keyTerminal } = terminal
  // Which asking a dialog on [id]'s pane is, by its engine's own records (#6147): null when they can't tell, undefined
  // while its transcript is not attached yet. Only the engines with a reader of their own say it. They say it of the lead:
  // whether a dialog is a subagent's, asked in its lead's pane, is the screen's to say (lib/questionController.ts inDoubt).
  const askingOf = (id: string): string | null | undefined => {
    const session = resolve(id)
    if (!session || session.boundAt === null || !readerEngine(session.engine)) return null
    const live = liveTurn(session.sessionId)
    if (live?.engine !== session.engine) return undefined
    const turn = live.snapshot()
    return turn.turnOpen ? turn.asking ?? null : null
  }
  // The turn of the lead's whose asking is told.
  const askingTurn = (id: string) => {
    const session = resolve(id)
    return session && askingOf(id) ? liveTurn(session.sessionId)?.snapshot() : undefined
  }
  // The call it asks for, where that is told: open in the turn's own records.
  const openCallOf = (id: string): string | undefined => askingTurn(id)?.call
  // Whether that call is a question of the model's own: with none open, a question of Claude Code's on the pane is a fork's.
  const questionOpenOf = (id: string): boolean => askingTurn(id)?.question === true
  const openCommandsOf = (session: RegisteredSession): readonly string[] | null | undefined => {
    const live = session.boundAt === null ? undefined : liveTurn(session.sessionId)
    const turn = live?.engine === session.engine ? live.snapshot() : undefined
    return turn?.turnOpen ? turn.commands : null
  }
  // A pane's question beside its engine's record, as far as that is read: the watcher looks again, and tells it once it is.
  const readPane: QuestionDeps['readQuestion'] = async (session, capture, cols) => {
    const read = await readQuestion(session, capture, cols)
    const question = besideRecord(session.engine, read.question, openCommandsOf(session))
    return question === read.question || question?.kind !== 'question' ? read : { ...read, question: { ...question, unrecorded: true } }
  }
  /** Reads a session's record to its end, within RECORD_MS, and says whether it is. */
  const readRecord = async (sessionId: string): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<boolean>((resolve) => { timer = setTimeout(resolve, RECORD_MS, false) })
    return Promise.race([caughtUp(sessionId).catch(() => false), late]).finally(() => clearTimeout(timer))
  }
  // An answer's, by the record read to its end. The pane is read again after that wait: the key goes to the dialog that
  // stands then.
  const readToAnswer: QuestionDeps['readQuestion'] = async (session, capture, cols) => {
    const read = await readQuestion(session, capture, cols)
    // At another width than its card was told at, a request is known by its call, so by the record too.
    const moved = questionWatcher.toldWiderOrNarrower(session.sessionId, read.question)
    if (!moved && besideRecord(session.engine, read.question, null) === read.question) return read
    const current = await readRecord(session.sessionId)
    const after = await captureSized(session.agentId, CAPTURE_LINES)
    // Unread is not an empty pane, which would say that the dialog went. One of another width is told by its own read.
    if (after === null || after.pane?.cols !== cols) throw new Error('PANE_UNREAD')
    const now = await readQuestion(session, after.text, cols)
    const question = besideRecord(session.engine, now.question, current ? openCommandsOf(session) : null)
    return { ...now, question: moved && !current && question?.kind === 'question' ? { ...question, unrecorded: true } : question }
  }
  // AskUserQuestion bridge: mirrors the question to the device's question screen, and keys the device's
  // answer back into the CLI's own terminal dialog.
  const questions = new AskQuestionController({
    questionControlFor,
    getSession: (id) => resolve(id),
    capture: captureSized,
    readQuestion: async (session, capture, cols) => {
      const read = await readToAnswer(session, capture, cols)
      return read.dialog === 'scrolled' || read.dialog === 'draft' ? read.dialog : read.question
    },
    sendText: submitTerminal,
    sendKey: keyTerminal,
    acquireControl: acquireTerminalControl,
    asking: askingOf,
    openCall: openCallOf,
    questionOpen: questionOpenOf,
    // The watcher keeps a question's id while its words stay, so an answer is checked against that id too.
    // Read when an answer comes, by when the watcher exists.
    heldRequestId: (sessionId, view): string | undefined => questionWatcher.heldRequestId(sessionId, view),
    wasLetGo: (sessionId, view): boolean => questionWatcher.wasLetGo(sessionId, view),
    // A permission drawn at another width since is answered by the words its card has. Read as heldRequestId is.
    heldQuestion: (sessionId, requestId, view): QuestionView | undefined => questionWatcher.heldQuestion(sessionId, requestId, view),
    toldChoices: (sessionId, requestId, options): boolean => questionWatcher.toldChoices(sessionId, requestId, options),
    // The watcher's own rule for a pane not drawn anew yet, read as heldRequestId is.
    isDrawn: (sessionId, read, view): boolean => questionWatcher.isDrawn(sessionId, read, view),
    // A cut Claude Code dialog is answered with the words its hook sent, which the watcher keeps (#4874). Read as
    // heldRequestId is.
    hookQuestions: (sessionId): readonly HookQuestion[] | undefined => questionWatcher.hookQuestions(sessionId),
    // The same words drawn after an answer's key are told by which asking they are.
    onKeyed: (sessionId, requestId) => questionWatcher.noteKeyed(sessionId, requestId),
    // What lets a turn's end close a dialog answered here but still drawn, and leave one still waiting open.
    onAnswered: (sessionId, requestId) => questionWatcher.noteAnswered(sessionId, requestId),
    // A question queued while the turn goes on (#5520) is typed behind the pane's queued part, for the question the
    // watcher holds, which the drive's answer then drops. Read as heldRequestId is.
    readPane: readQuestion,
    queuedQuestion: (sessionId, requestId): QueuedQuestion | undefined => questionWatcher.queuedQuestion(sessionId, requestId),
    queuedAnswered: (sessionId, requestId): void => questionWatcher.queuedAnswered(sessionId, requestId),
  })
  // Command Code ENDS its turn in order to ask (its Stop hook fires, the dialog goes up, and the answer
  // opens a NEW turn). With the turn closed the device tile falls back to the PREVIOUS task's recap — so
  // mid-question the screen showed a finished summary while the user was still being asked. Keep the tile
  // visibly working for as long as the exchange lasts. The device's own busy-timeout watchdog bounds this,
  // so an abandoned question cannot pin the tile forever.
  const showAwaitingAnswer = (sessionId: string): void => {
    clients.sendCommander({
      type: 'commander_event',
      agentId: agentIdFor(sessionId),
      dbSessionId: sessionId,
      payload: { kind: 'processing', text: 'Waiting for your answer' },
    })
  }
  const answer = (payload: QuestionAnswerPayload): Promise<QuestionAnswerResult> => {
    // Hold the working state across the gap too: the CLI needs a moment to move to the next question, and
    // that gap is exactly where the stale recap used to flash back.
    const target = payload.sessionId || payload.agentId
    if (typeof target === 'string' && target) showAwaitingAnswer(target)
    // Returned so the client that answered hears a refusal — STALE_QUESTION when the dialog changed
    // before its answer arrived — as `question_response_result`.
    return questions.answer(payload)
  }
  // What is still being asked, by session — handed to a window that connects later (openQuestions below).
  const openQuestions = new Map<string, Record<string, unknown>>()
  // The AskUserQuestions open by session, and when each was seen open: what lets the input close one for a person's message
  // (core/input.ts `beforeTeamWrite`). A permission prompt is not one.
  const pending = new Map<string, { openedAt: number; text: string }>()
  const pendingQuestion = (sessionId: string): { openedAt: number; text: string } | null => pending.get(sessionId) ?? null
  // The same, of the questions this module asked, for an app away from this desk that connects later: the
  // cloud agents' questions share `openQuestions` (core/agents/cloud.ts) and never go over the relay.
  const askedRemotely = new Map<string, Frame>()
  /** The id of the question [agentId] has open, by its session, or by its agent id before its conversation is bound. */
  const openRequestId = (agentId: string): string | null => {
    const asked = openQuestions.get(resolve(agentId)?.sessionId || agentId)
    return (asked?.payload as { requestId: string } | undefined)?.requestId ?? null
  }
  const monitorActivity = (sessionId: string): 'needsInput' | 'working' | 'idle' => openQuestions.has(sessionId)
    ? 'needsInput' : sessionTurnOpen(sessionId) ? 'working' : 'idle'
  // Who hears that a question was asked or answered: the recaps, which do not announce a turn waiting on
  // the person as done (services/recaps.ts). Told once they exist; a question before then is nobody's news.
  let heard: ((kind: 'asked' | 'answered', sessionId: string, requestId: string) => void) | null = null
  const hearQuestions = (listener: typeof heard): void => { heard = listener }
  const questionWatcher = new QuestionWatcher({
    getSession: (id) => resolve(id),
    capture: captureSized,
    readPane,
    readRecord,
    // A tool cannot answer, but the agent waiting on this harness tells the person: with no window, dial or app here
    // the question was never looked for, and `harness wait` read the screen itself every 3 s to find it.
    hasDevice: (sessionId) => someoneCanAnswer() || followedByTool(agentIdFor(sessionId)),
    isDriving: (sessionId) => questions.isDriving(sessionId),
    asking: askingOf,
    openCall: openCallOf,
    questionOpen: questionOpenOf,
    onQuestion: (sessionId, requestId, shaped, detail) => {
      deviceInput.setUserAction(agentIdFor(sessionId), true)
      questions.remember(requestId, sessionId)
      // A queued question (#5520) is asked while the turn goes on: it does not stop the agent, so no message of the
      // person's waits behind it.
      if (!detail?.permission && !detail?.queued) pending.set(sessionId, { openedAt: Date.now(), text: shaped[0]?.q ?? '' })
      showAwaitingAnswer(sessionId)
      const asked = {
        type: 'commander_question',
        agentId: agentIdFor(sessionId),
        dbSessionId: sessionId,
        // A question is always news: the person is needed (lib/agentNotifications.ts `asked`, which the
        // recaps keep to hold back the turn's own "done").
        payload: { requestId, questions: shaped, notification: { id: requestId, kind: 'needsYou' },
          // Robot clients need to distinguish a permission notice from an answerable question.
          ...(detail?.permission ? { permission: { dialog: detail.dialog, resolution: 'desktop',
            // A command's card (#6063): the command, masked as the card is, and whether the card is sure it is whole.
            ...(detail.command !== undefined ? { command: detail.command, whole: detail.whole === true } : {}) } } : {}),
          // Clients answer it as any question; the dial rings once for the agent's row, not for each next one (#5520).
          ...(detail?.queued ? { queued: true } : {}),
        },
      }
      heard?.('asked', sessionId, requestId)
      clients.sendCommander(asked)
      // ...and to the window on this computer. `sendCommander` is `webEligible: false`, so until this
      // second call the app could not learn that an agent was blocked even though the question had
      // already been shaped for the dial. Loopback needs no envelope. `sendLocal`, not `send`: the tool
      // connections (`hn`, scripts) were never sent a question, and still are not.
      clients.sendLocal(asked)
      // ...and to the owner's apps away from this desk, over the relay (2026-10-21), so a phone hears an
      // agent waiting on it. Sealed all the same: the gateway seals `commander_question` for the web
      // audience as it does for the devices (lib/e2ee/manager.ts `SEALED_FOR_WEB`), without core.ts and
      // its pinned hash, since every app opens by the envelope. Only the owner's apps, and a guest's for the
      // guest's own harness (gateway.ts `broadcast`), can open it.
      clients.sendRemote(asked)
      openQuestions.set(sessionId, asked)
      askedRemotely.set(sessionId, asked)
      console.log(`[question] ${sid(sessionId)} asking the user · ${detail?.queued ? 'queued question' : 'question'} ${(shaped[0]?.q ?? '').length} chars · req=${requestId}`)
    },
    // A dialog only the person answers, in the terminal (#5479): said as a question with none to answer, by its kind,
    // a code, and Harness's own fixed line for it (#5694), so an app shows a kind it has never heard of; never the
    // screen's words, which can name the person's accounts. The log names the kind alone. Nothing is
    // remembered to answer, it is no AskUserQuestion to hold a message behind, and the dial is not told the agent
    // works: a dialog at a resume has no turn. It closes as a question does (onQuestionGone).
    onDialog: (sessionId, requestId, dialog) => {
      deviceInput.setUserAction(agentIdFor(sessionId), true)
      const asked = {
        type: 'commander_question',
        agentId: agentIdFor(sessionId),
        dbSessionId: sessionId,
        payload: { requestId, questions: [], dialog, line: DIALOG_LINES[dialog], notification: { id: requestId, kind: 'needsYou' } },
      }
      heard?.('asked', sessionId, requestId)
      clients.sendCommander(asked)
      clients.sendLocal(asked)
      clients.sendRemote(asked)
      openQuestions.set(sessionId, asked)
      askedRemotely.set(sessionId, asked)
      console.log(`[question] ${sid(sessionId)} asking the user · dialog ${dialog} · req=${requestId}`)
    },
    onQuestionGone: (sessionId, requestId) => questionGone(sessionId, requestId),
    onClear: waitOver,
    // A pane read from its launch rang under its agent id, and its conversation bound (#5650): what is held of its
    // question is the session's now, so it reads open there and closes once, under the id it rang with. No frame goes:
    // every client keys it by its agent id and request id, which stay. The recaps hear it move, so the session's first
    // turn is not told done while it still waits (lib/agentNotifications.ts).
    onRekey: (from, to) => {
      const asked = openQuestions.get(from)
      for (const held of [openQuestions, askedRemotely, pending] as Map<string, unknown>[]) {
        const value = held.get(from)
        held.delete(from)
        if (value !== undefined) held.set(to, value)
      }
      const requestId = (asked?.payload as { requestId?: string } | undefined)?.requestId
      if (requestId) { heard?.('answered', from, requestId); heard?.('asked', to, requestId) }
    },
  })
  // Answered somewhere else — the app, or the pane by hand. Every client drawing it is told to stop
  // waiting, down the SAME path the question itself took, so the dial and the WiFi device cannot
  // disagree about whether a question is still open.
  const questionGone = (sessionId: string, requestId: string): void => {
    heard?.('answered', sessionId, requestId)
    pending.delete(sessionId)
    waitOver(sessionId)
    // Under the agent it was asked of, which every client finds it by: moved to another conversation since (/clear), the
    // old session names no agent (#6141).
    const agentId = (openQuestions.get(sessionId)?.agentId as string | undefined) ?? agentIdFor(sessionId)
    deviceInput.setUserAction(agentId, false)
    const closed = {
      type: 'commander_question_close',
      agentId,
      dbSessionId: sessionId,
      payload: { requestId },
    }
    clients.sendCommander(closed)
    // Down the SAME two paths the question took, so no client is left drawing a dialog that another
    // one already answered. This is the mechanism behind "answer anywhere": the dial is cabled to
    // this very computer, so the dial and this window are always the same machine's audience.
    clients.sendLocal(closed)
    clients.sendRemote(closed)
    openQuestions.delete(sessionId)
    askedRemotely.delete(sessionId)
    console.log(`[question] ${sid(sessionId)} answered elsewhere · closing on every client · req=${requestId}`)
  }
  /**
   * An app away from this desk gained a session: it alone is told every question still open, then which are
   * open at all, so one that was here before lets go of a question answered while it was away — as a window on
   * this computer is when it attaches (localWsServer.ts). The apps already here were told each question as it
   * opened and closed; telling them again at every join cost every app a list each time any session opened
   * here, a machine's trust-group sync every 10 min among them (#5300).
   *
   * It is a client come, too (clientCame): what no client was there to be told is read again, and told as any question is
   * once a read finds it. With a client here already nothing is unread, and a join reads only a launch screen held past
   * its cap, once: one skipped in the terminal closes, where the app would show it until the bind.
   */
  const reannounceRemote = (connId: string): void => {
    forgetGone()
    for (const asked of askedRemotely.values()) clients.sendRemote(asked, connId)
    const requestIds = [...askedRemotely.values()].map((asked) => (asked.payload as { requestId: string }).requestId)
    clients.sendRemote({ type: 'commander_questions_open', payload: { requestIds } }, connId)
    questionWatcher.clientCame()
  }
  /**
   * A question this module asked whose agent the registry no longer finds is never answered, and nothing
   * else may close it: a `reset()` (a device joined) before the agent went left the watcher no id to close.
   * Forgotten before a dial, a window or an app that attaches is handed it. A cloud agent's question, which
   * the registry never knows, is not one of these: core/agents/cloud.ts closes it when its harness leaves.
   *
   * Closed, not only forgotten: a client that already shows it (a session that took a new id under a question
   * kept past its turn, which no poll reads any more) would show it until it restarts. The watcher lets go of
   * the session too, and closes it itself when it still held it.
   */
  const forgetGone = (): void => {
    for (const [sessionId, asked] of askedRemotely) {
      if (resolve(sessionId)) continue
      const requestId = (asked.payload as { requestId: string }).requestId
      questionWatcher.stop(sessionId)
      if (askedRemotely.has(sessionId)) questionGone(sessionId, requestId)
      console.log(`[question] ${sid(sessionId)} forgotten · its agent is gone · req=${requestId}`)
    }
  }
  /**
   * A window on this computer attached, `windows` with it (BackendSocket.onLocalClient). The first, from none, is a
   * client come where none was, and the watcher reads again what no client was there to be told (clientCame). Another
   * window, or a command on the local socket that is not a tool, finds one here already: nothing to read again.
   */
  const windowAttached = (windows: number): void => {
    if (windows === 1) questionWatcher.clientCame()
  }
  /** The questions still open, to hand a dial or a window on this computer that attaches. */
  const openQuestionFrames = (): Record<string, unknown>[] => {
    forgetGone()
    return [...openQuestions.values()]
  }
  const questionResponse = createQuestionResponse(answer)
  return { questions, showAwaitingAnswer, answer, questionResponse, openQuestions, openQuestionFrames, openRequestId, pendingQuestion, monitorActivity, hearQuestions, questionWatcher, reannounceRemote, windowAttached }
}

/**
 * Answers `question_response`: a person answered an agent's question on a device or in a window. There
 * is no control channel into an interactive CLI, so `answer` keys it straight into that session's tmux
 * dialog, and what became of it goes back through `reply`.
 *
 * Moved verbatim out of the socket's request switch (docs/design/2026-10-03-harnessd.md).
 */
export function createQuestionResponse(answer: (payload: QuestionAnswerPayload) => Promise<QuestionAnswerResult> | void) {
  return (payload: Record<string, unknown>, reply: (result: Record<string, unknown>) => void): void => {
    const p = payload as { requestId?: string; sessionId?: string; agentId?: string; answers?: Record<string, string> }
    const answered = answer(p)
    // Detached: driving a dialog takes seconds of keystrokes and repaints. The outcome goes back
    // under the QUESTION's requestId, so the client that answered can say why nothing happened —
    // STALE_QUESTION when the dialog changed before the answer arrived and nothing was typed.
    if (answered) {
      void answered
        .then((result) => reply(result.ok ? { ok: true } : { error: result.error, detail: result.detail }))
        .catch(() => reply({ error: 'ANSWER_FAILED', detail: 'The answer could not be entered.' }))
    }
  }
}

export type Questions = ReturnType<typeof createQuestions>
