import type { AgentEngine } from '../engines/types.js'
import { inspectRuntimePane as inspectPane } from './legacyPane.js'
import { assembleScreen, uncapturedScreen } from '../engines/kit/screen.js'
import { parseEngineQuestionPane } from './questionPane.js'
import { maskPaneView } from './paneQuestionMask.js'
import { readOpenclawPane } from '../engines/openclaw/runtimeProfile.js'
/**
 * A pane of one of the engines besides Claude Code and Codex. The core loads this file, and the dialog and pane
 * readers it imports, only when one of their sessions needs them (engines/inProcess.ts `screens`).
 */
export function legacyScreen(engine: AgentEngine, capture: string | null) {
  if (capture === null) return uncapturedScreen()
  // OpenClaw's run draws no words the kit reads as busy, so its status line is read as the activity, off the same
  // reading of its screen as the pane.
  const openclaw = engine === 'openclaw' ? readOpenclawPane(capture) : null
  // Masked as Claude Code's and Codex's are (lib/paneQuestionMask.ts). A question is given no place, as Codex's is:
  // only Claude Code's tab bar is read for one (engines/claude/screen.ts).
  return assembleScreen(engine, capture, openclaw?.pane ?? inspectPane(engine, capture),
    maskPaneView(parseEngineQuestionPane(engine, capture)), null, undefined, openclaw?.activity ?? null)
}
