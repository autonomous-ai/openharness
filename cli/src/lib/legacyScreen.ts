import type { AgentEngine } from '../engines/types.js'
import { inspectRuntimePane as inspectPane } from './legacyPane.js'
import { assembleScreen, uncapturedScreen } from '../engines/kit/screen.js'
import { parseEngineQuestionPane, questionText } from './questionPane.js'
import { maskPaneView, questionCounter } from './paneQuestionMask.js'
import { footerTurn } from '../engines/kit/footerTurn.js'
import { readAgyPane } from '../engines/agy/pane.js'
import { kiloTurn } from '../engines/kilo/pane.js'
import { readOpenclawPane } from '../engines/openclaw/runtimeProfile.js'
/**
 * A pane of one of the engines besides Claude Code and Codex. The core loads this file, and the dialog and pane
 * readers it imports, only when one of their sessions needs them (engines/inProcess.ts `screens`).
 * [waiting]: the commands the engine's own record says wait for the person, once it was asked (core/engines/screens.ts).
 */
export function legacyScreen(engine: AgentEngine, capture: string | null, waiting?: readonly string[] | null, cols?: number) {
  // A pane that was not read may show agy's permission prompt, where a message's Enter runs the command: it holds the message,
  // as Claude Code's and Codex's do.
  if (capture === null) return engine === 'agy' ? { ...uncapturedScreen(), messageHold: 'screen_unreadable' as const } : uncapturedScreen()
  // OpenClaw's run draws no words the kit reads as busy, so its status line is read as the activity, off the same
  // reading of its screen as the pane.
  const openclaw = engine === 'openclaw' ? readOpenclawPane(capture) : null
  // agy's too, whose background task shows only in its tray. Its composer is read as well: a dialog no reader knows, the
  // trust question among them, takes the place of its box, and Enter would answer it.
  const agy = engine === 'agy' ? readAgyPane(capture) : null
  const turn = engine === 'opencode' ? footerTurn(capture, true) : engine === 'kilo' ? kiloTurn(capture) : agy?.turn
  // Masked as Claude Code's and Codex's are (lib/paneQuestionMask.ts). A question gains its place from a `Question n/m`
  // counter, as Codex's does (agy heads each question so). Other tabbed dialogs are not read for one (Command Code's
  // `● … | ◯ …` bar), so two of their questions alike once masked still read as one.
  // agy's reader drops a key broken over two rows itself: it knows how agy wraps, and a choice is not cut for ending at the edge.
  // A boxed dialog is masked off the text it was read from, its border peeled, as its rows' lines are there.
  const view = parseEngineQuestionPane(engine, capture, waiting)
  const reading = {
    ...assembleScreen(engine, capture, (openclaw ?? agy)?.pane ?? inspectPane(engine, capture),
      maskPaneView(view, agy ? '' : questionText(engine, capture), questionCounter(capture, view), undefined, cols), null, agy?.composer, (openclaw ?? agy)?.activity ?? null),
    ...(agy?.background && { background: agy.background, waits: true as const }),
    ...(agy?.waiting && { waiting: true as const }),
    ...(turn && { turn }),
  }
  // agy takes typing whenever its box is there: at work, or where its idle hint can't be read. A dialog, a question and a
  // draft have holds of their own, so they still hold. That it works is then said by `busy`.
  if (agy?.composer !== 'ready' || reading.teamHold !== 'team_waiting_idle') return reading
  return { ...reading, teamHold: null, busy: reading.busy || agy.working }
}
